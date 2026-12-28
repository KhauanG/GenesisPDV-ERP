import { createHmac } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';

/**
 * A venda do ERP de ponta a ponta (Fase 3, F3-B58; ERP 15.4): empresa nova → pela API, a Loja 2 (o caixa 0 do ERP
 * nasce com ela), a cerveja a R$ 7,99 e 50 unidades no estoque da loja → no ERP, Vendas › Nova venda, a loja, o item com
 * 6 unidades (o total ao vivo pelo shared: R$ 47,94), Gravar (a tela passa a ser a do rascunho, `/vendas/:id`), o
 * pagamento em Dinheiro no Financeiro, Finalizar → "Finalizada", com o aviso fixo de "sem documento fiscal". Os
 * complementos seguem editáveis depois de finalizada, e a listagem mostra o Caixa "ERP". A venda passa toda pelo ERP; a
 * API só prepara a massa e, no fim, confere o saldo da loja em 44 (`GET /produtos/:id/saldos`). As telas vão para
 * `E2E_TELAS` (padrão `test-results/telas-venda-erp`).
 */
interface Estado {
  email: string;
  senha: string;
  totp: string;
}

const estado = (): Estado => JSON.parse(readFileSync(process.env.E2E_ESTADO!, 'utf8')) as Estado;
const API = `http://127.0.0.1:${process.env.E2E_PORTA_API}`;
const TELAS = process.env.E2E_TELAS ?? join(process.cwd(), 'test-results', 'telas-venda-erp');
const SENHA = 'SenhaNova123';

function codigoTotp(segredoBase32: string, agora = Date.now()): string {
  const alfabeto = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const c of segredoBase32.replace(/=+$/, '').toUpperCase())
    bits += alfabeto.indexOf(c).toString(2).padStart(5, '0');
  const chave = Buffer.from(bits.match(/.{8}/g)!.map((b) => parseInt(b, 2)));
  const contador = Buffer.alloc(8);
  contador.writeBigUInt64BE(BigInt(Math.floor(agora / 30_000)));
  const h = createHmac('sha1', chave).update(contador).digest();
  const d = h[h.length - 1]! & 0xf;
  return String((h.readUInt32BE(d) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

test.use({ actionTimeout: 20_000 });

async function tela(page: Page, nome: string) {
  mkdirSync(TELAS, { recursive: true });
  await page.waitForLoadState('networkidle').catch(() => undefined);
  await page.screenshot({ path: join(TELAS, `${nome}.png`), fullPage: true });
}

async function apiLogin(request: APIRequestContext, codigo: string): Promise<string> {
  const r = await request.post(`${API}/api/auth/login`, {
    data: { codigoEmpresa: codigo, login: 'admin', senha: SENHA },
  });
  expect(r.ok()).toBe(true);
  return ((await r.json()) as { tokenAcesso: string }).tokenAcesso;
}

test('venda do ERP: nova, gravar o rascunho, pagar em dinheiro e finalizar', async ({
  page,
  browser,
  request,
}) => {
  test.setTimeout(300_000);
  const admin = estado();
  let codigo = '';
  let senhaProvisoria = '';

  await test.step('painel: cria a empresa', async () => {
    await page.goto('/plataforma/login');
    await page.getByLabel('E-mail').fill(admin.email);
    await page.getByLabel('Senha').fill(admin.senha);
    // O painel recusa o código já usado (sem reuso de TOTP): se outro e2e entrou nesta janela de 30 s, espera a
    // próxima.
    await page.waitForTimeout(30_000 - (Date.now() % 30_000) + 500);
    await page.getByRole('group', { name: 'Código do autenticador' }).getByRole('textbox').first().click();
    await page.keyboard.type(codigoTotp(admin.totp));
    await page.getByRole('button', { name: 'Entrar' }).click();
    await expect(page.getByRole('heading', { name: 'Empresas' })).toBeVisible();
    await page.getByRole('link', { name: 'Nova empresa' }).click();
    await page.getByLabel('Razão social').fill('Ice Beer Comércio de Bebidas Ltda');
    await page.getByLabel('Nome fantasia').fill('Ice Beer');
    await page.getByLabel('CNPJ').fill('11.222.333/0001-81');
    await page.getByRole('button', { name: 'Salvar' }).click();
    const titulo = page.getByRole('heading', { name: /^Empresa \d+ criada$/ });
    await expect(titulo).toBeVisible();
    codigo = (await titulo.textContent())!.match(/\d+/)![0];
    senhaProvisoria = (await page.getByTestId('senha-provisoria-admin').textContent())!.trim();
  });

  const erp = await browser.newPage({ viewport: { width: 1600, height: 900 } });
  await test.step('ERP: primeiro acesso', async () => {
    await erp.goto('/login');
    await erp.getByRole('textbox', { name: 'Código da empresa' }).fill(codigo);
    await erp.getByRole('textbox', { name: 'Usuário' }).fill('admin');
    await erp.getByLabel(/^Senha/).fill(senhaProvisoria);
    await erp.getByRole('button', { name: 'Entrar' }).click();
    await erp.getByLabel(/^Senha provisória/).fill(senhaProvisoria);
    await erp.getByLabel(/^Nova senha/).fill(SENHA);
    await erp.getByLabel(/^Confirmar nova senha/).fill(SENHA);
    await erp.getByRole('button', { name: 'Trocar senha' }).click();
    await expect(erp.getByText(/Olá, Administrador/)).toBeVisible();
  });

  let h: Record<string, string> = {};
  let estoque = '';
  let pilsen = '';
  await test.step('API: a Loja 2, a cerveja a R$ 7,99 e 50 unidades no estoque da loja', async () => {
    h = { Authorization: `Bearer ${await apiLogin(request, codigo)}` };
    const loja = await request.post(`${API}/api/lojas`, {
      headers: h,
      data: {
        nome: 'Loja 2 - Bairro',
        razaoSocial: 'Ice Beer Comércio de Bebidas Ltda',
        nomeFantasia: 'Ice Beer Bairro',
        cnpj: '11.222.333/0002-62',
        cep: '86020-000',
        logradouro: 'Rua das Flores',
        numero: '10',
        bairro: 'Centro',
        municipioIbge: 4113700,
        uf: 'PR',
        nomeEstoque: 'Estoque Loja 2',
      },
    });
    expect(loja.status(), await loja.text()).toBe(201);
    estoque = ((await loja.json()) as { estoqueId: string }).estoqueId;
    const unidades = (await (
      await request.get(`${API}/api/referencias/unidades`, { headers: h })
    ).json()) as Array<{ id: string; sigla: string }>;
    const p = await request.post(`${API}/api/produtos`, {
      headers: h,
      data: {
        nome: 'CERV PILSEN LATA 350ML',
        unidadeId: unidades.find((u) => u.sigla === 'UN')!.id,
        precoCusto: '4',
        precoVenda: '7,99',
        codigosBarras: [{ codigo: '7894900011517', principal: true }],
      },
    });
    expect(p.status(), await p.text()).toBe(201);
    pilsen = ((await p.json()) as { id: string }).id;
    const a = await request.post(`${API}/api/acertos`, {
      headers: h,
      data: {
        estoqueId: estoque,
        motivo: 'Saldo inicial da loja',
        dataContagem: new Date().toISOString(),
        tipoAjuste: 'entrada',
        itens: [{ produtoId: pilsen, quantidade: '50', custoUnitario: '4' }],
      },
    });
    expect(a.status(), await a.text()).toBe(201);
    const acerto = (await a.json()) as { id: string; versao: number };
    const ef = await request.post(`${API}/api/acertos/${acerto.id}/efetivar`, {
      headers: h,
      data: { versao: acerto.versao },
    });
    expect(ef.status(), await ef.text()).toBe(200);
  });

  await test.step('Vendas › Nova venda: a loja, 6 cervejas e o total ao vivo; Gravar o rascunho', async () => {
    await erp.goto('/vendas');
    await erp.getByRole('link', { name: 'Nova venda' }).click();
    await expect(erp.getByRole('heading', { name: 'Nova venda' })).toBeVisible();
    await expect(erp.getByTestId('aviso-sem-documento')).toContainText('emita a nota no Nuvem3');
    await erp.getByRole('combobox', { name: /^Loja\s*\*?$/ }).click();
    await erp.getByRole('option', { name: /Loja 2 - Bairro/ }).click();
    const produto = erp.getByRole('combobox', { name: 'Produto da linha 1', exact: true });
    await produto.click();
    await produto.fill('pilsen');
    await erp.getByRole('option', { name: /\d+ - CERV PILSEN LATA 350ML$/ }).click();
    await erp.getByRole('textbox', { name: 'Qtd da linha 1', exact: true }).fill('6');
    await expect(erp.getByTestId('total-venda').first()).toContainText('R$ 47,94');
    await expect(erp.getByTestId('saldo-linha')).toContainText('50');
    await tela(erp, '01-nova-venda');
    await erp.getByRole('button', { name: 'Gravar', exact: true }).click();
    await expect(erp).toHaveURL(/\/vendas\/[0-9a-f-]{36}$/);
    await expect(erp.getByRole('heading', { name: /^Venda L\d+-C00-\d+$/ })).toBeVisible();
  });

  await test.step('Financeiro: Dinheiro no valor do total, Finalizar → Finalizada', async () => {
    await erp.getByRole('tab', { name: 'Financeiro' }).click();
    await expect(erp.getByTestId('total-venda').first()).toContainText('R$ 47,94');
    await erp.getByRole('combobox', { name: 'Forma do pagamento 1' }).selectOption({ label: 'Dinheiro' });
    await erp.getByRole('textbox', { name: 'Valor do pagamento 1' }).fill('47,94');
    await expect(erp.getByTestId('falta-pagar')).toContainText('Pagamentos conferem com o total.');
    await tela(erp, '02-financeiro');
    await erp.getByRole('button', { name: 'Finalizar', exact: true }).click();
    await erp.getByRole('button', { name: 'Confirmar e finalizar' }).click();
    await expect(erp.getByText('Finalizada', { exact: true }).first()).toBeVisible();
    await expect(erp.getByTestId('aviso-sem-documento')).toBeVisible();
    await expect(erp.getByRole('table', { name: 'Itens da venda' })).toContainText('CERV PILSEN LATA 350ML');
    await tela(erp, '03-finalizada');
  });

  await test.step('os complementos seguem editáveis depois de finalizada', async () => {
    await erp.getByRole('tab', { name: 'Complementos' }).click();
    await erp.getByRole('textbox', { name: 'Observação', exact: true }).fill('Cliente retira no balcão');
    await erp.getByRole('button', { name: 'Gravar complementos' }).click();
    await expect(erp.getByText(/Complementos gravados/)).toBeVisible();
    await tela(erp, '04-complementos');
  });

  await test.step('o saldo da loja baixou para 44 e a listagem mostra a venda do caixa ERP', async () => {
    const r = await request.get(`${API}/api/produtos/${pilsen}/saldos`, { headers: h });
    expect(r.ok()).toBe(true);
    const saldos = ((await r.json()) as { saldos: Array<{ estoqueId: string; quantidade: string }> }).saldos;
    expect(saldos.find((s) => s.estoqueId === estoque)).toMatchObject({ quantidade: '44.000' });
    await erp.goto('/vendas');
    await expect(erp.getByText(/Cx ERP/).first()).toBeVisible();
    await tela(erp, '05-listagem');
  });

  await erp.close();
});
