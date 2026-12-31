import { createHmac } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';

/**
 * As contas a pagar de ponta a ponta (Fase 4, F4-B9; ERP 14.2, 14.4): empresa nova → pela API, a loja e um fornecedor →
 * no ERP, Financeiro › Contas a pagar › Nova conta, o fornecedor, o plano, o gerador com 3 parcelas de um total de
 * R$ 300,00 (a soma confere), Gravar → a aba Parcelas e baixas, Baixar a parcela 1 pela sugestão (a "Caixa – loja"),
 * Imprimir recibo (abre a janela do recibo), Estornar a baixa com o motivo → a parcela volta a Em aberto. A listagem
 * mostra a conta em "1/3". As telas vão para `E2E_TELAS` (padrão `test-results/telas-contas`). Fora do CI (roda com os
 * outros e2e do ERP, `pnpm --filter erp-web test:e2e`).
 */
interface Estado {
  email: string;
  senha: string;
  totp: string;
}

const estado = (): Estado => JSON.parse(readFileSync(process.env.E2E_ESTADO!, 'utf8')) as Estado;
const API = `http://127.0.0.1:${process.env.E2E_PORTA_API}`;
const TELAS = process.env.E2E_TELAS ?? join(process.cwd(), 'test-results', 'telas-contas');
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

test('contas a pagar: lançar parceladas, baixar, imprimir o recibo e estornar', async ({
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
    // O painel recusa o código já usado (sem reuso de TOTP): espera a próxima janela de 30 s.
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

  let plano = '';
  await test.step('API: a loja, o fornecedor e o plano de despesa analítico do plano padrão', async () => {
    const h = { Authorization: `Bearer ${await apiLogin(request, codigo)}` };
    // A empresa nova não tem loja: a conta pede uma (e a loja traz a conta corrente "Caixa – loja" da baixa).
    const loja = await request.post(`${API}/api/lojas`, {
      headers: h,
      data: {
        nome: 'Loja 1 - Centro',
        razaoSocial: 'Ice Beer Comércio de Bebidas Ltda',
        nomeFantasia: 'Ice Beer Centro',
        cnpj: '11.222.333/0001-81',
        cep: '86020-000',
        logradouro: 'Rua das Flores',
        numero: '10',
        bairro: 'Centro',
        municipioIbge: 4113700,
        uf: 'PR',
        nomeEstoque: 'Estoque Loja 1',
      },
    });
    expect(loja.status(), await loja.text()).toBe(201);
    const f = await request.post(`${API}/api/pessoas/fornecedor-rapido`, {
      headers: h,
      data: { cpfCnpj: '44.555.666/0001-81', nome: 'Distribuidora Norte Ltda' },
    });
    expect(f.status(), await f.text()).toBe(200);
    const o = (await (await request.get(`${API}/api/contas-pagar/opcoes`, { headers: h })).json()) as {
      planos: Array<{ codigo: string; nome: string; tipo: string; natureza: string; ativo: boolean }>;
    };
    const p = o.planos.find((x) => x.tipo === 'despesa' && x.natureza === 'analitica' && x.ativo)!;
    plano = `${p.codigo} - ${p.nome}`;
  });

  await test.step('Nova conta: o fornecedor, o plano e 3 parcelas de R$ 300,00; Gravar', async () => {
    await erp.goto('/financeiro/contas-pagar');
    await erp.getByRole('link', { name: 'Nova conta' }).click();
    const pessoa = erp.getByRole('combobox', { name: /^Fornecedor/ });
    await pessoa.click();
    await pessoa.fill('Norte');
    await erp.getByRole('option', { name: /Distribuidora Norte Ltda/ }).click();
    await erp.getByRole('textbox', { name: /^Descrição/ }).fill('Compra de copos');
    await erp.getByRole('combobox', { name: /^Plano de contas/ }).click();
    await erp.getByRole('option', { name: plano }).click();
    await erp.getByRole('checkbox', { name: 'Lançar múltiplas parcelas' }).check();
    await erp.getByRole('textbox', { name: 'Quantidade' }).fill('3');
    await erp.getByRole('textbox', { name: 'Valor total' }).fill('300,00');
    await erp.getByRole('button', { name: 'Gerar parcelas' }).click();
    await expect(erp.getByRole('textbox', { name: 'Valor da linha 3', exact: true })).toHaveValue('100,00');
    await expect(erp.getByTestId('soma-parcelas')).toContainText('R$ 300,00');
    await tela(erp, '01-nova-conta');
    await erp.getByRole('button', { name: /Salvar/ }).click();
    await expect(erp).toHaveURL(/\/financeiro\/contas-pagar\/[0-9a-f-]{36}$/);
  });

  await test.step('Parcelas e baixas: Baixar a parcela 1 pela sugestão e imprimir o recibo', async () => {
    await erp.getByRole('tab', { name: 'Parcelas e baixas' }).click();
    const tabela = erp.getByTestId('parcelas-conta');
    await tabela.getByRole('button', { name: 'Baixar' }).first().click();
    await expect(erp.getByRole('textbox', { name: 'Valor pago' })).toHaveValue(/100,00/);
    await erp.getByRole('button', { name: 'Pagar', exact: true }).click();
    await expect(tabela.getByText('Quitada').first()).toBeVisible();
    const recibo = erp.waitForEvent('popup');
    await tabela.getByRole('button', { name: 'Imprimir recibo' }).first().click();
    await (await recibo).close();
    await tela(erp, '02-baixada');
  });

  await test.step('Estornar a baixa com o motivo: a parcela volta a Em aberto', async () => {
    const tabela = erp.getByTestId('parcelas-conta');
    await tabela.getByRole('button', { name: 'Estornar baixa' }).first().click();
    await erp.getByRole('textbox', { name: /^Motivo do estorno/ }).fill('Pagamento lançado na conta errada');
    await erp.getByRole('dialog').getByRole('button', { name: 'Estornar', exact: true }).click();
    await expect(tabela.getByText('estornada').first()).toBeVisible();
    await expect(tabela.getByText('Quitada')).toHaveCount(0);
    await tela(erp, '03-estornada');
  });

  await test.step('a listagem mostra a conta em 1/3', async () => {
    await erp.goto('/financeiro/contas-pagar?vencimentoInicial=&vencimentoFinal=');
    await expect(erp.getByRole('row', { name: /Distribuidora Norte Ltda.*1\/3/ })).toBeVisible();
    await tela(erp, '04-listagem');
  });

  await erp.close();
});
