/**
 * Vendas › Orçamentos no ERP (Fase 3, F3-B61; ERP 15.1; MD 3.11.1; D116, D252, D256; README da API › decisão 290): o
 * cadastro pela API com `orcamentos.*` e a loja não permitida; o limite de desconto do usuário (pelo % efetivo contra o
 * gravado: revisar o texto passa, reduzir a base com o mesmo R$ não); o "Alterar preço" (que conta no limite) e o genérico; o combo numa linha; os totais iguais aos do `calcularOrcamento` do
 * shared; a situação derivada no fuso da loja (a virada do dia) e o filtro; os dias de validade 0–365; o convertido
 * que não se exclui, não se edita nem se cancela; os itens casados pelo `id` (remover e incluir de novo, reordenar, a
 * sequência acima da maior usada, os excluídos ficando); o preço mantido na revisão; Marcar resposta, Duplicar e a
 * versão (409); o Liberar reserva só com `vendas.cancelar`; a prévia com o erro do item; e a auditoria de cada ação.
 * A reserva de um caixa de verdade (as quatro recusas, a liberação e o tombstone no pull) fica no
 * `orcamentos-eventos-online.test.ts`, onde há terminais ativados.
 */
import { calcularOrcamento, situacaoOrcamento, type OrcamentoDetalhe } from '@genesis/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  consultar,
  criarAmbiente,
  criarLoja,
  criarUsuario,
  SENHA_TESTE,
  type Ambiente,
  type EmpresaTeste,
} from './ambiente.js';

let amb: Ambiente;
let emp: EmpresaTeste;
let admin: string;
let gerente: string;
let vendedor: string;
/** O usuário com `vendas.alterar_preco`, o limite de 5% e sem `vendas.desconto_acima_limite`. */
let vendedorPreco: string;
let estoquista: string;
let loja1: string;
let loja2: string;
let un: string;
let vendedorId: string;
/** Um segundo vendedor, que um teste deixa inativo. */
let outroVendedorId: string;
const p = { cerveja: '', refri: '', vinho: '', kit: '', generico: '', inativo: '' };
let vinhoTinto = '';

const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });

async function inserir(sql: string, params: unknown[] = []): Promise<string> {
  const [r] = await consultar<{ id: string }>(emp.nomeBanco, `${sql} returning id`, params);
  return r!.id;
}

const produto = (nome: string, preco: string, extras: Record<string, unknown> = {}) => {
  const colunas = ['nome', 'unidade_id', 'preco_venda', ...Object.keys(extras)];
  return inserir(
    `insert into produtos (${colunas.join(', ')}) values (${colunas.map((_, i) => `$${i + 1}`).join(', ')})`,
    [nome, un, preco, ...Object.values(extras)],
  );
};

/** O "hoje" da loja (no fuso dela), com o deslocamento em dias. */
const hojeDaLoja = async (lojaId: string, dias = 0) =>
  (
    await consultar<{ d: string }>(
      emp.nomeBanco,
      `select ((now() at time zone fuso_horario)::date + $2::int)::text as d from lojas where id = $1`,
      [lojaId, dias],
    )
  )[0]!.d;

const base = (extras: Record<string, unknown> = {}) => ({
  lojaId: loja1,
  nome: 'CLIENTE ORCAMENTO',
  data: new Date().toISOString().slice(0, 10),
  diasValidade: 15,
  itens: [{ produtoId: p.cerveja, quantidade: '2' }],
  ...extras,
});

const criar = (token: string, corpo: Record<string, unknown>) =>
  amb.http().post('/api/orcamentos').set(bearer(token)).send(corpo);
const gravar = (token: string, id: string, corpo: Record<string, unknown>) =>
  amb.http().put(`/api/orcamentos/${id}`).set(bearer(token)).send(corpo);
const detalhe = async (token: string, id: string) => {
  const r = await amb.http().get(`/api/orcamentos/${id}`).set(bearer(token));
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body as OrcamentoDetalhe;
};

async function criarOk(token: string, corpo: Record<string, unknown>): Promise<OrcamentoDetalhe> {
  const r = await criar(token, corpo);
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body as OrcamentoDetalhe;
}

/** O corpo do PUT a partir do detalhe (os itens como estão), com o que o teste muda. */
const revisao = (o: OrcamentoDetalhe, extras: Record<string, unknown> = {}) => ({
  versao: o.versao,
  nome: o.nome,
  data: o.data,
  diasValidade: o.diasValidade,
  itens: o.itens.map((i) => ({
    id: i.id,
    produtoId: i.produtoId,
    variacaoId: i.variacaoId,
    quantidade: i.quantidade,
  })),
  ...extras,
});

const auditorias = (id: string) =>
  consultar<{ acao: string; descricao: string }>(
    emp.nomeBanco,
    "select acao, descricao from auditoria where entidade = 'orcamentos' and registro_id = $1 order by criado_em",
    [id],
  );

const itensNoBanco = (id: string) =>
  consultar<{ id: string; sequencia: number; quantidade: string; excluido: boolean }>(
    emp.nomeBanco,
    `select id, sequencia, quantidade::text as quantidade, excluido_em is not null as excluido
       from itens_orcamento where orcamento_id = $1 order by sequencia`,
    [id],
  );

beforeAll(async () => {
  amb = await criarAmbiente();
  emp = await amb.criarEmpresa();
  loja1 = await criarLoja(emp.nomeBanco, 1, 'Loja 1 - Centro');
  loja2 = await criarLoja(emp.nomeBanco, 2, 'Loja 2 - Bairro');
  admin = await amb.entrar(emp.codigo, 'admin', emp.senha);
  await criarUsuario(emp.nomeBanco, { login: 'gerente_b61', perfil: 'gerente', lojas: [loja1] });
  vendedorId = await criarUsuario(emp.nomeBanco, {
    login: 'vendedor_b61',
    perfil: 'vendedor',
    lojas: [loja1],
  });
  await criarUsuario(emp.nomeBanco, { login: 'estoquista_b61', perfil: 'estoquista', lojas: [loja1] });
  const precoId = await criarUsuario(emp.nomeBanco, {
    login: 'vendedor_preco_b61',
    perfil: 'vendedor',
    lojas: [loja1],
  });
  await consultar(
    emp.nomeBanco,
    "insert into usuarios_permissoes (usuario_id, permissao, efeito) values ($1, 'vendas.alterar_preco', 'conceder')",
    [precoId],
  );
  outroVendedorId = await criarUsuario(emp.nomeBanco, {
    login: 'outro_vendedor_b61',
    perfil: 'vendedor',
    lojas: [loja1],
  });
  await consultar(
    emp.nomeBanco,
    "update usuarios set limite_desconto_pct = 5, vendedor = true where login in ('vendedor_b61', 'vendedor_preco_b61', 'outro_vendedor_b61')",
  );
  await consultar(emp.nomeBanco, "update usuarios set limite_desconto_pct = 50 where login = 'gerente_b61'");
  gerente = await amb.entrar(emp.codigo, 'gerente_b61', SENHA_TESTE);
  vendedor = await amb.entrar(emp.codigo, 'vendedor_b61', SENHA_TESTE);
  estoquista = await amb.entrar(emp.codigo, 'estoquista_b61', SENHA_TESTE);
  vendedorPreco = await amb.entrar(emp.codigo, 'vendedor_preco_b61', SENHA_TESTE);
  [{ id: un }] = (await consultar<{ id: string }>(
    emp.nomeBanco,
    "select id from unidades_medida where sigla = 'UN' and excluido_em is null",
  )) as [{ id: string }];
  p.cerveja = await produto('CERVEJA LATA B61', '5.00', { preco_atacado: '4.50', qtd_minima_atacado: '12' });
  p.refri = await produto('REFRI LATA B61', '4.00');
  p.vinho = await produto('VINHO B61', '30.00', { tipo: 'com_variacoes' });
  vinhoTinto = await inserir("insert into produtos_variacoes (produto_id, nome) values ($1, 'TINTO')", [
    p.vinho,
  ]);
  p.kit = await produto('COMBO B61', '20.00', { tipo: 'kit' });
  await consultar(
    emp.nomeBanco,
    `insert into produtos_componentes (produto_id, tipo, componente_id, quantidade, ordem) values ($1, 'kit', $2, 2, 1)`,
    [p.kit, p.cerveja],
  );
  p.generico = await produto('DIVERSOS B61', '0', { generico: true });
  p.inativo = await produto('INATIVO B61', '3.00', { ativo: false });
}, 120_000);

afterAll(async () => {
  await amb?.fechar();
});

describe('permissões e loja (F3-B61)', () => {
  it('sem orcamentos.ver é 403; o Vendedor cria e edita, mas não exclui; a loja fora das permitidas é 403/404', async () => {
    expect((await amb.http().get('/api/orcamentos').set(bearer(estoquista))).status).toBe(403);
    const o = await criarOk(vendedor, base());
    expect(o).toMatchObject({ origem: 'erp', status: 'aberto', respondido: 'nao', situacao: 'aberto' });
    expect((await amb.http().delete(`/api/orcamentos/${o.id}`).set(bearer(vendedor))).status).toBe(403);
    expect((await criar(vendedor, base({ lojaId: loja2 }))).status).toBe(403);
    const deOutra = await criarOk(admin, base({ lojaId: loja2 }));
    expect((await amb.http().get(`/api/orcamentos/${deOutra.id}`).set(bearer(vendedor))).status).toBe(404);
    expect((await gravar(vendedor, deOutra.id, revisao(deOutra))).status).toBe(404);
    const lista = await amb.http().get('/api/orcamentos').set(bearer(vendedor));
    expect(lista.status).toBe(200);
    expect(lista.body.itens.map((x: { id: string }) => x.id)).not.toContain(deOutra.id);
    expect((await amb.http().get(`/api/orcamentos?lojaId=${loja2}`).set(bearer(vendedor))).status).toBe(403);
  });

  it('Liberar reserva exige vendas.cancelar: 403 para quem só tem orcamentos.editar', async () => {
    const o = await criarOk(vendedor, base());
    const r = await amb
      .http()
      .post(`/api/orcamentos/${o.id}/liberar-reserva`)
      .set(bearer(vendedor))
      .send({ motivo: 'Tentativa sem a permissão' });
    expect(r.status).toBe(403);
    // Quem pode e não há reserva vigente: 409.
    const g = await amb
      .http()
      .post(`/api/orcamentos/${o.id}/liberar-reserva`)
      .set(bearer(gerente))
      .send({ motivo: 'Sem reserva nenhuma aqui' });
    expect(g.status).toBe(409);
    expect(g.body.detalhes).toMatchObject({ motivo: 'sem_reserva' });
  });

  it('as opções trazem os vendedores e o limite do usuário', async () => {
    const r = await amb.http().get(`/api/orcamentos/opcoes?lojaId=${loja1}`).set(bearer(vendedor));
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.limiteDescontoPct).toBe('5.0000');
    expect(r.body.vendedores.map((v: { id: string }) => v.id)).toContain(vendedorId);
    expect(r.body.hoje).toBe(await hojeDaLoja(loja1));
  });
});

describe('preço, desconto e totais (F3-B61; F3-B54)', () => {
  it('os totais gravados são os do calcularOrcamento do shared sobre as mesmas linhas', async () => {
    const o = await criarOk(gerente, {
      ...base(),
      descontoTotal: { percentual: '5' },
      itens: [
        { produtoId: p.cerveja, quantidade: '12', descontoItem: { percentual: '10' } },
        { produtoId: p.refri, quantidade: '3' },
        { produtoId: p.vinho, variacaoId: vinhoTinto, quantidade: '1', descontoItem: { valor: '2' } },
      ],
    });
    // A cerveja ×12 pega o atacado (4,50); o refri e o vinho no varejo.
    expect(o.itens.map((i) => [i.descricao, i.precoUnitario])).toEqual([
      ['CERVEJA LATA B61', '4.5000'],
      ['REFRI LATA B61', '4.0000'],
      ['VINHO B61 TINTO', '30.0000'],
    ]);
    const calc = calcularOrcamento(
      o.itens.map((i, k) => ({
        sequencia: k + 1,
        quantidade: i.quantidade,
        precoTabela: i.precoUnitario,
        valorBruto: (Number(i.quantidade) * Number(i.precoUnitario)).toFixed(2),
        origemPreco: 'varejo',
        descontoItem: Number(i.descontoItem) > 0 ? { valor: i.descontoItem } : null,
      })),
      { percentual: '5' },
    );
    expect({
      subtotal: o.subtotalBruto,
      desconto: o.descontoValor,
      total: o.total,
      itens: o.itens.map((i) => i.valorTotal),
    }).toEqual({
      subtotal: calc.subtotalBruto,
      desconto: calc.descontoValor,
      total: calc.total,
      itens: calc.itens.map((i) => i.valorTotal),
    });
    expect(o).toMatchObject({ descontoTipo: 'percentual', descontoPct: '5.0000', subtotalBruto: '96.00' });
    expect(o.itens[0]!.descontoItem).toBe('5.40');
  });

  it('o limite do usuário: acima é 403 sem vendas.desconto_acima_limite; revisar sem mudar o desconto passa', async () => {
    const acima = await criar(vendedor, base({ descontoTotal: { percentual: '10' } }));
    expect(acima.status).toBe(403);
    expect(acima.body.mensagem).toContain('limite (5%)');
    expect((await criar(vendedor, base({ descontoTotal: { percentual: '5' } }))).status).toBe(201);
    // O gerente deu 10%; o vendedor revisa só o texto (o desconto é o mesmo) e passa; aumentar o desconto, não.
    const g = await criarOk(gerente, base({ descontoTotal: { percentual: '10' } }));
    const ok = await gravar(
      vendedor,
      g.id,
      revisao(g, { descontoTotal: { percentual: '10' }, observacoes: 'Entregar na portaria' }),
    );
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    const mais = await gravar(vendedor, g.id, revisao(ok.body, { descontoTotal: { percentual: '12' } }));
    expect(mais.status).toBe(403);
  });

  it('o limite vale pelo % efetivo: reduzir a quantidade ou tirar um item com o mesmo desconto em R$ é 403', async () => {
    // 10 refris (R$ 40,00) com R$ 2,00 no total: 5%, no limite do Vendedor.
    const o = await criarOk(
      vendedor,
      base({ descontoTotal: { valor: '2' }, itens: [{ produtoId: p.refri, quantidade: '10' }] }),
    );
    const id = o.itens[0]!.id;
    // A quantidade cai para 1 (R$ 4,00) e o desconto fica em R$ 2,00: 50%.
    const menos = await gravar(
      vendedor,
      o.id,
      revisao(o, {
        descontoTotal: { valor: '2' },
        itens: [{ id, produtoId: p.refri, quantidade: '1' }],
      }),
    );
    expect(menos.status, JSON.stringify(menos.body)).toBe(403);
    expect(menos.body.mensagem).toContain('limite (5%)');
    // Revisar só o texto com o mesmo desconto passa.
    expect(
      (await gravar(vendedor, o.id, revisao(o, { descontoTotal: { valor: '2' }, observacoes: 'Portaria' })))
        .status,
    ).toBe(200);

    // Dois itens (R$ 20,00 + R$ 20,00) com R$ 2,00 no total; tirar a cerveja deixa 10%.
    const dois = await criarOk(
      vendedor,
      base({
        descontoTotal: { valor: '2' },
        itens: [
          { produtoId: p.refri, quantidade: '5' },
          { produtoId: p.cerveja, quantidade: '4' },
        ],
      }),
    );
    const sem = await gravar(
      vendedor,
      dois.id,
      revisao(dois, {
        descontoTotal: { valor: '2' },
        itens: [{ id: dois.itens[0]!.id, produtoId: p.refri, quantidade: '5' }],
      }),
    );
    expect(sem.status, JSON.stringify(sem.body)).toBe(403);

    // O desconto do item: R$ 2,00 em 10 refris (5%) passa; em 1 refri (50%), não.
    const comItem = await criarOk(
      vendedor,
      base({ itens: [{ produtoId: p.refri, quantidade: '10', descontoItem: { valor: '2' } }] }),
    );
    const itemMenos = await gravar(
      vendedor,
      comItem.id,
      revisao(comItem, {
        itens: [
          { id: comItem.itens[0]!.id, produtoId: p.refri, quantidade: '1', descontoItem: { valor: '2' } },
        ],
      }),
    );
    expect(itemMenos.status, JSON.stringify(itemMenos.body)).toBe(403);
    // O gerente (com vendas.desconto_acima_limite) grava a mesma revisão.
    expect(
      (
        await gravar(
          gerente,
          comItem.id,
          revisao(comItem, {
            itens: [
              { id: comItem.itens[0]!.id, produtoId: p.refri, quantidade: '1', descontoItem: { valor: '2' } },
            ],
          }),
        )
      ).status,
    ).toBe(200);
  });

  it('o "Alterar preço" conta no limite: a redução acima do limite, sem desconto nenhum, é 403', async () => {
    // Tabela R$ 5,00; R$ 4,00 é 20% abaixo (acima dos 5%); R$ 4,80 é 4%.
    const acima = await criar(
      vendedorPreco,
      base({ itens: [{ produtoId: p.cerveja, quantidade: '1', precoManual: '4,00' }] }),
    );
    expect(acima.status, JSON.stringify(acima.body)).toBe(403);
    expect(acima.body.mensagem).toContain('limite (5%)');
    const ok = await criarOk(
      vendedorPreco,
      base({ itens: [{ produtoId: p.cerveja, quantidade: '1', precoManual: '4,80' }] }),
    );
    expect(ok.total).toBe('4.80');
    // Na revisão: um item novo com o preço reduzido também é conferido.
    const novo = await gravar(
      vendedorPreco,
      ok.id,
      revisao(ok, {
        itens: [...revisao(ok).itens, { produtoId: p.refri, quantidade: '1', precoManual: '2,00' }],
      }),
    );
    expect(novo.status, JSON.stringify(novo.body)).toBe(403);
  });

  it('o mesmo item duas vezes no PUT é 422 (com o item)', async () => {
    const o = await criarOk(gerente, base({ itens: [{ produtoId: p.refri, quantidade: '1' }] }));
    const id = o.itens[0]!.id;
    const r = await gravar(
      gerente,
      o.id,
      revisao(o, {
        itens: [
          { id, produtoId: p.refri, quantidade: '1' },
          { id, produtoId: p.cerveja, quantidade: '2' },
        ],
      }),
    );
    expect(r.status, JSON.stringify(r.body)).toBe(422);
    expect(r.body.detalhes).toMatchObject({ item: 2 });
    expect(r.body.mensagem).toContain('repetido');
    expect((await detalhe(gerente, o.id)).versao).toBe(o.versao);
  });

  it('o vendedor inativo é recusado na criação; o já gravado continua na revisão', async () => {
    const o = await criarOk(gerente, base({ vendedorId: outroVendedorId }));
    await consultar(emp.nomeBanco, 'update usuarios set ativo = false where id = $1', [outroVendedorId]);
    try {
      const novo = await criar(gerente, base({ vendedorId: outroVendedorId }));
      expect(novo.status, JSON.stringify(novo.body)).toBe(422);
      expect(novo.body.mensagem).toContain('Vendedor inativo');
      const rev = await gravar(
        gerente,
        o.id,
        revisao(o, { vendedorId: outroVendedorId, observacoes: 'Texto revisado' }),
      );
      expect(rev.status, JSON.stringify(rev.body)).toBe(200);
      expect(rev.body.vendedorId).toBe(outroVendedorId);
      const opcoes = await amb.http().get(`/api/orcamentos/opcoes?lojaId=${loja1}`).set(bearer(gerente));
      expect(opcoes.body.vendedores.map((v: { id: string }) => v.id)).not.toContain(outroVendedorId);
    } finally {
      await consultar(emp.nomeBanco, 'update usuarios set ativo = true where id = $1', [outroVendedorId]);
    }
  });

  it('o genérico pede o preço; o "Alterar preço" exige vendas.alterar_preco; o inativo e a variação são conferidos', async () => {
    const sem = await criar(gerente, base({ itens: [{ produtoId: p.generico, quantidade: '1' }] }));
    expect(sem.status).toBe(422);
    expect(sem.body.detalhes).toMatchObject({ item: 1 });
    const gen = await criarOk(
      vendedor,
      base({ itens: [{ produtoId: p.generico, quantidade: '1', precoManual: '7,90' }] }),
    );
    expect(gen.itens[0]).toMatchObject({ precoUnitario: '7.9000', valorTotal: '7.90' });
    const alterado = base({ itens: [{ produtoId: p.cerveja, quantidade: '1', precoManual: '4,00' }] });
    expect((await criar(vendedor, alterado)).status).toBe(403);
    expect((await criarOk(gerente, alterado)).total).toBe('4.00');
    const inativo = await criar(
      gerente,
      base({
        itens: [
          { produtoId: p.refri, quantidade: '1' },
          { produtoId: p.inativo, quantidade: '1' },
        ],
      }),
    );
    expect(inativo.status).toBe(422);
    expect(inativo.body).toMatchObject({ detalhes: { item: 2 } });
    expect((await criar(gerente, base({ itens: [{ produtoId: p.vinho, quantidade: '1' }] }))).status).toBe(
      422,
    );
  });

  it('o combo entra numa linha com o preço do kit; quantidade inteira e sem desconto do item', async () => {
    const o = await criarOk(
      gerente,
      base({ itens: [{ produtoId: p.kit, quantidade: '2' }], descontoTotal: { valor: '5' } }),
    );
    expect(o.itens).toHaveLength(1);
    expect(o.itens[0]).toMatchObject({ produtoTipo: 'kit', precoUnitario: '20.0000', valorTotal: '40.00' });
    expect(o.total).toBe('35.00');
    expect((await criar(gerente, base({ itens: [{ produtoId: p.kit, quantidade: '1.5' }] }))).status).toBe(
      422,
    );
    expect(
      (
        await criar(
          gerente,
          base({ itens: [{ produtoId: p.kit, quantidade: '1', descontoItem: { valor: '1' } }] }),
        )
      ).status,
    ).toBe(422);
  });

  it('a prévia devolve as linhas, ou o erro com o item, sem gravar', async () => {
    const ok = await amb
      .http()
      .post('/api/orcamentos/previa')
      .set(bearer(vendedor))
      .send({ lojaId: loja1, itens: [{ produtoId: p.cerveja, quantidade: '12' }] });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.itens[0]).toMatchObject({
      precoUnitario: '4.5000',
      origemPreco: 'atacado',
      valorBruto: '54.00',
    });
    expect(ok.body.produtos[0]).toMatchObject({ nome: 'CERVEJA LATA B61', pedePreco: false });
    const erro = await amb
      .http()
      .post('/api/orcamentos/previa')
      .set(bearer(vendedor))
      .send({
        lojaId: loja1,
        itens: [
          { produtoId: p.refri, quantidade: '1' },
          { produtoId: p.generico, quantidade: '1' },
        ],
      });
    expect(erro.status).toBe(200);
    expect(erro.body).toMatchObject({ itens: null, erro: { item: 2 } });
  });

  it('revisar mantém o preço do item que não mudou; mudar a quantidade refaz pelo cadastro', async () => {
    const o = await criarOk(
      gerente,
      base({
        itens: [
          { produtoId: p.refri, quantidade: '2' },
          { produtoId: p.cerveja, quantidade: '1' },
        ],
      }),
    );
    await consultar(emp.nomeBanco, 'update produtos set preco_venda = 6.00 where id = any($1::uuid[])', [
      [p.refri, p.cerveja],
    ]);
    try {
      const r = await gravar(gerente, o.id, {
        ...revisao(o),
        itens: [
          { id: o.itens[0]!.id, produtoId: p.refri, quantidade: '2' },
          { id: o.itens[1]!.id, produtoId: p.cerveja, quantidade: '3' },
        ],
      });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      expect((r.body as OrcamentoDetalhe).itens.map((i) => i.precoUnitario)).toEqual(['4.0000', '6.0000']);
    } finally {
      await consultar(emp.nomeBanco, 'update produtos set preco_venda = 4.00 where id = $1', [p.refri]);
      await consultar(emp.nomeBanco, 'update produtos set preco_venda = 5.00 where id = $1', [p.cerveja]);
    }
  });
});

describe('situação, validade e status (F3-B61; MD 3.11.1)', () => {
  it('dias de validade de 0 a 365; a situação vira Expirado na virada do dia da loja', async () => {
    expect((await criar(gerente, base({ diasValidade: 366 }))).status).toBe(422);
    expect((await criar(gerente, base({ diasValidade: -1 }))).status).toBe(422);
    const hoje = await hojeDaLoja(loja1);
    const ontem = await hojeDaLoja(loja1, -1);
    const vale = await criarOk(gerente, base({ data: hoje, diasValidade: 0 }));
    expect(vale).toMatchObject({ validoAte: hoje, situacao: 'aberto' });
    const venceu = await criarOk(gerente, base({ data: ontem, diasValidade: 0 }));
    expect(venceu).toMatchObject({ validoAte: ontem, situacao: 'expirado' });
    const lista = await amb
      .http()
      .get(`/api/orcamentos?situacoes=expirado&lojaId=${loja1}`)
      .set(bearer(gerente));
    const ids = lista.body.itens.map((x: { id: string }) => x.id);
    expect(ids).toContain(venceu.id);
    expect(ids).not.toContain(vale.id);
    // O respondido que venceu continua expirado.
    const r = await amb
      .http()
      .post(`/api/orcamentos/${venceu.id}/resposta`)
      .set(bearer(gerente))
      .send({ versao: venceu.versao, respondido: 'aprovado' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ respondido: 'aprovado', situacao: 'expirado' });
  });

  it('a situação no fuso da loja longe do UTC (+14 e −11): a mesma do situacaoOrcamento do shared', async () => {
    // Em qualquer hora do dia, a data de pelo menos uma das duas lojas difere da data UTC do servidor (−11 e +14 dão
    // 25 horas de diferença): trocar o "hoje" da loja pelo `current_date` reprova este teste.
    const kiritimati = await criarLoja(emp.nomeBanco, 3, 'Loja 3 - Kiritimati');
    const pagoPago = await criarLoja(emp.nomeBanco, 4, 'Loja 4 - Pago Pago');
    await consultar(emp.nomeBanco, "update lojas set fuso_horario = 'Pacific/Kiritimati' where id = $1", [
      kiritimati,
    ]);
    await consultar(emp.nomeBanco, "update lojas set fuso_horario = 'Pacific/Pago_Pago' where id = $1", [
      pagoPago,
    ]);
    const [{ utc }] = (await consultar<{ utc: string }>(
      emp.nomeBanco,
      "select (now() at time zone 'UTC')::date::text as utc",
    )) as [{ utc: string }];
    const hojes = [await hojeDaLoja(kiritimati), await hojeDaLoja(pagoPago)];
    expect(hojes.some((h) => h !== utc)).toBe(true);
    for (const loja of [kiritimati, pagoPago]) {
      const hoje = await hojeDaLoja(loja);
      for (const [dias, esperada] of [
        [0, 'aberto'],
        [-1, 'expirado'],
      ] as const) {
        const data = await hojeDaLoja(loja, dias);
        const o = await criarOk(admin, base({ lojaId: loja, data, diasValidade: 0 }));
        expect(o.situacao).toBe(esperada);
        expect(situacaoOrcamento(o, hoje)).toBe(o.situacao);
        const lista = await amb
          .http()
          .get(`/api/orcamentos?situacoes=${esperada}&lojaId=${loja}`)
          .set(bearer(admin));
        expect(lista.body.itens.map((x: { id: string }) => x.id)).toContain(o.id);
      }
    }
    // O hoje das opções é o da loja (a data padrão do orçamento novo na tela).
    const opcoes = await amb.http().get(`/api/orcamentos/opcoes?lojaId=${kiritimati}`).set(bearer(admin));
    expect(opcoes.body.hoje).toBe(hojes[0]);
  });

  it('Marcar resposta: aprovado/recusado e de volta; a versão velha é 409; revisar volta a "sem resposta"', async () => {
    const o = await criarOk(gerente, base());
    const resp = (versao: number, respondido: string, observacao?: string) =>
      amb
        .http()
        .post(`/api/orcamentos/${o.id}/resposta`)
        .set(bearer(vendedor))
        .send({ versao, respondido, observacao });
    const rec = await resp(o.versao, 'recusado', 'Achou caro');
    expect(rec.status, JSON.stringify(rec.body)).toBe(200);
    expect(rec.body).toMatchObject({ situacao: 'recusado', respostaObservacao: 'Achou caro' });
    expect(rec.body.respondidoEm).not.toBeNull();
    expect((await resp(o.versao, 'aprovado')).status).toBe(409);
    const rev = await gravar(vendedor, o.id, revisao(rec.body, { descontoTotal: { valor: '0,40' } }));
    expect(rev.status, JSON.stringify(rev.body)).toBe(200);
    expect(rev.body).toMatchObject({
      respondido: 'nao',
      respondidoEm: null,
      respostaObservacao: null,
      total: '9.60',
    });
    expect((await gravar(vendedor, o.id, revisao(rec.body))).status).toBe(409);
  });

  it('cancelar o aberto; o convertido não se exclui, não se edita nem se cancela (D252); excluir é lógico', async () => {
    const c = await criarOk(gerente, base());
    const can = await amb.http().post(`/api/orcamentos/${c.id}/cancelar`).set(bearer(vendedor));
    expect(can.status, JSON.stringify(can.body)).toBe(200);
    expect(can.body).toMatchObject({ status: 'cancelado', situacao: 'cancelado' });
    expect((await gravar(gerente, c.id, revisao(can.body))).status).toBe(422);

    const conv = await criarOk(gerente, base());
    await consultar(
      emp.nomeBanco,
      "update orcamentos set status = 'convertido', convertido_em = now() where id = $1",
      [conv.id],
    );
    const det = await detalhe(gerente, conv.id);
    for (const r of [
      await amb.http().delete(`/api/orcamentos/${conv.id}`).set(bearer(gerente)),
      await gravar(gerente, conv.id, revisao(det)),
      await amb.http().post(`/api/orcamentos/${conv.id}/cancelar`).set(bearer(gerente)),
    ]) {
      expect(r.status, JSON.stringify(r.body)).toBe(422);
      expect(r.body.detalhes).toMatchObject({ motivo: 'orcamento_convertido' });
    }

    const ex = await criarOk(gerente, base());
    expect((await amb.http().delete(`/api/orcamentos/${ex.id}`).set(bearer(gerente))).status).toBe(204);
    expect((await amb.http().get(`/api/orcamentos/${ex.id}`).set(bearer(gerente))).status).toBe(404);
    const [linha] = await consultar<{ excluido: boolean }>(
      emp.nomeBanco,
      'select excluido_em is not null as excluido from orcamentos where id = $1',
      [ex.id],
    );
    expect(linha?.excluido).toBe(true);
    expect((await itensNoBanco(ex.id)).every((i) => i.excluido)).toBe(true);
    expect((await auditorias(ex.id)).map((a) => a.acao)).toEqual(['criar', 'excluir']);
  });
});

describe('itens casados pelo id (F3-B61; MD 3.11.1)', () => {
  it('remover e incluir de novo: o removido fica excluído e o novo vai acima da maior sequência usada', async () => {
    const o = await criarOk(
      gerente,
      base({
        itens: [
          { produtoId: p.cerveja, quantidade: '1' },
          { produtoId: p.refri, quantidade: '1' },
        ],
      }),
    );
    expect(o.itens.map((i) => i.sequencia)).toEqual([1, 2]);
    const r1 = await gravar(
      gerente,
      o.id,
      revisao(o, { itens: [{ id: o.itens[0]!.id, produtoId: p.cerveja, quantidade: '1' }] }),
    );
    expect(r1.status, JSON.stringify(r1.body)).toBe(200);
    // O refri volta como item novo: sequência 3 (a 2 é do excluído, que fica).
    const r2 = await gravar(gerente, o.id, {
      ...revisao(r1.body),
      itens: [
        { id: o.itens[0]!.id, produtoId: p.cerveja, quantidade: '1' },
        { produtoId: p.refri, quantidade: '1' },
      ],
    });
    expect(r2.status, JSON.stringify(r2.body)).toBe(200);
    expect((r2.body as OrcamentoDetalhe).itens.map((i) => i.sequencia)).toEqual([1, 3]);
    expect((await itensNoBanco(o.id)).map((i) => [i.sequencia, i.excluido])).toEqual([
      [1, false],
      [2, true],
      [3, false],
    ]);
    // O item de outro orçamento (ou inventado) é recusado.
    const outro = await criarOk(gerente, base());
    const r3 = await gravar(gerente, o.id, {
      ...revisao(r2.body),
      itens: [{ id: outro.itens[0]!.id, produtoId: p.cerveja, quantidade: '1' }],
    });
    expect(r3.status).toBe(422);
  });

  it('reordenar: todos os vivos ganham sequências novas acima da maior, na ordem da tela', async () => {
    const o = await criarOk(
      gerente,
      base({
        itens: [
          { produtoId: p.cerveja, quantidade: '1' },
          { produtoId: p.refri, quantidade: '1' },
          { produtoId: p.vinho, variacaoId: vinhoTinto, quantidade: '1' },
        ],
      }),
    );
    const [a, b, c] = o.itens;
    const r = await gravar(gerente, o.id, {
      ...revisao(o),
      itens: [c, a, b].map((i) => ({
        id: i!.id,
        produtoId: i!.produtoId,
        variacaoId: i!.variacaoId,
        quantidade: i!.quantidade,
      })),
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const d = r.body as OrcamentoDetalhe;
    expect(d.itens.map((i) => i.id)).toEqual([c!.id, a!.id, b!.id]);
    expect(d.itens.map((i) => i.sequencia)).toEqual([4, 5, 6]);
    // Um item novo no começo também reordena.
    const r2 = await gravar(gerente, o.id, {
      ...revisao(d),
      itens: [{ produtoId: p.refri, quantidade: '2' }, ...revisao(d).itens],
    });
    expect((r2.body as OrcamentoDetalhe).itens.map((i) => i.sequencia)).toEqual([7, 8, 9, 10]);
    expect((await auditorias(o.id)).map((x) => x.acao)).toEqual(['criar', 'editar', 'editar']);
  });

  it('Duplicar: código novo, hoje da loja, sem resposta, preços atuais e o mesmo desconto; sem a pessoa e o vendedor inativos', async () => {
    const [{ id: pessoa }] = (await consultar<{ id: string }>(
      emp.nomeBanco,
      "insert into pessoas (nome, tipo) values ('CLIENTE DUPLICAR B61', 'PF') returning id",
    )) as [{ id: string }];
    const o = await criarOk(
      gerente,
      base({
        data: await hojeDaLoja(loja1, -3),
        diasValidade: 7,
        pessoaId: pessoa,
        vendedorId: outroVendedorId,
        descontoTotal: { percentual: '5' },
        condicoesPagamento: 'PIX',
        itens: [
          { produtoId: p.refri, quantidade: '2' },
          { produtoId: p.generico, quantidade: '1', precoManual: '3' },
        ],
      }),
    );
    expect(o).toMatchObject({ pessoaId: pessoa, vendedorId: outroVendedorId, total: '10.45' });
    await amb.http().post(`/api/orcamentos/${o.id}/cancelar`).set(bearer(gerente));
    // Desde o original: o refri subiu, a pessoa e o vendedor ficaram inativos.
    await consultar(emp.nomeBanco, 'update produtos set preco_venda = 4.50 where id = $1', [p.refri]);
    await consultar(emp.nomeBanco, 'update pessoas set ativa = false where id = $1', [pessoa]);
    await consultar(emp.nomeBanco, 'update usuarios set ativo = false where id = $1', [outroVendedorId]);
    try {
      const r = await amb.http().post(`/api/orcamentos/${o.id}/duplicar`).set(bearer(vendedor));
      expect(r.status, JSON.stringify(r.body)).toBe(201);
      const d = r.body as OrcamentoDetalhe;
      expect(d.codigo).toBeGreaterThan(o.codigo);
      expect(d).toMatchObject({
        status: 'aberto',
        respondido: 'nao',
        data: await hojeDaLoja(loja1),
        diasValidade: 7,
        condicoesPagamento: 'PIX',
        descontoTipo: 'percentual',
        pessoaId: null,
        vendedorId: null,
        nome: o.nome,
        // (9,00 + 3,00) − 5% = 11,40: o preço atual do refri; o genérico mantém os 3,00 digitados.
        total: '11.40',
      });
      expect(d.total).not.toBe(o.total);
      expect(d.itens.map((i) => i.precoUnitario)).toEqual(['4.5000', '3.0000']);
      expect((await auditorias(d.id))[0]?.descricao).toContain(`cópia do ${o.codigo}`);
    } finally {
      await consultar(emp.nomeBanco, 'update produtos set preco_venda = 4.00 where id = $1', [p.refri]);
      await consultar(emp.nomeBanco, 'update usuarios set ativo = true where id = $1', [outroVendedorId]);
    }
  });

  it('Duplicar e o limite: o mesmo % do orçamento de origem passa para o Vendedor; o preço que caiu com o mesmo R$, não', async () => {
    // O gerente deu 12% no total e 10% no item (R$ 0,80 de R$ 8,00): acima do limite de 5% do Vendedor.
    const o = await criarOk(
      gerente,
      base({
        descontoTotal: { percentual: '12' },
        itens: [{ produtoId: p.refri, quantidade: '2', descontoItem: { valor: '0,80' } }],
      }),
    );
    await amb.http().post(`/api/orcamentos/${o.id}/cancelar`).set(bearer(gerente));
    const ok = await amb.http().post(`/api/orcamentos/${o.id}/duplicar`).set(bearer(vendedor));
    expect(ok.status, JSON.stringify(ok.body)).toBe(201);
    expect(ok.body).toMatchObject({ descontoPct: '12.0000', total: o.total });
    // O refri caiu para R$ 2,00: os R$ 0,80 do item viram 20% (o gravado era 10%) e pedem a liberação.
    await consultar(emp.nomeBanco, 'update produtos set preco_venda = 2.00 where id = $1', [p.refri]);
    try {
      const caiu = await amb.http().post(`/api/orcamentos/${o.id}/duplicar`).set(bearer(vendedor));
      expect(caiu.status, JSON.stringify(caiu.body)).toBe(403);
      expect(caiu.body.mensagem).toContain('limite (5%)');
      expect((await amb.http().post(`/api/orcamentos/${o.id}/duplicar`).set(bearer(gerente))).status).toBe(
        201,
      );
    } finally {
      await consultar(emp.nomeBanco, 'update produtos set preco_venda = 4.00 where id = $1', [p.refri]);
    }
  });
});
