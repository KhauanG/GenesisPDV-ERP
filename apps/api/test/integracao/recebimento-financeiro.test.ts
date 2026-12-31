/**
 * O "Gerar financeiro?" do recebimento manual (Fase 4, F4-B13; ERP 13.3; MD 3.8.1; plano da Fase 4 › F4-B13; README
 * da API › decisão 320). Critério de pronto: "um recebimento de R$ 1.200,00 em 3 parcelas gera três parcelas em Contas a
 * pagar, e estornar cancela". Também: o movimentar sem financeiro, o plano padrão ("Compra de mercadorias"), a soma
 * divergente recusada sem lançar o estoque, o estorno com parcela paga recusado (e aceito depois do estorno da baixa),
 * o "Gerar financeiro" depois de movimentado (F4-Q7 = D300 (A)) com a repetição idempotente e o pedido divergente
 * (409), o movimentar repetido sem segunda conta, a permissão `contas_pagar.criar` para mexer no bloco, o plano e a
 * forma recusados nos campos do bloco. No fim o razão refaz as projeções do estoque idênticas (`conferirRazaoDoBanco`,
 * o núcleo do `db:recalcular-saldos`): o financeiro não mexe no estoque.
 */
import { completarCnpj, type ContaFinanceiraDetalhe, type RecebimentoDetalhe } from '@genesis/shared';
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
import { conferirRazaoDoBanco } from './razao.js';

let amb: Ambiente;
let emp: EmpresaTeste;
let admin: string;
/** Estoquista do seed: recebe, movimenta e estorna, sem `contas_pagar.criar`. */
let estoquista: string;
let un: string;
let loja: string;
let estoqueLoja: string;
let fornecedor: string;
let caixa: string;
let compraMercadorias: string;
let receita: string;
/** "Gorjetas a repassar": analítico, ativo, de passivo (o lançamento manual aceita; o bloco da entrada não). */
let passivo: string;
/** "Energia": de despesa, analítico, sem `chave_sistema` (o teste o inativa). */
let energia: string;
let avarias: string;
let pix: string;
let hoje: string;

const bearer = (tk = admin) => ({ Authorization: `Bearer ${tk}` });
const dia = (n: number) => {
  const d = new Date(`${hoje}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const codigoErro = (body: { codigo?: string; detalhes?: { codigo?: string } }) =>
  body.detalhes?.codigo ?? body.codigo;

async function umaLinha<T extends Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T> {
  const [l] = await consultar<T>(emp.nomeBanco, sql, params);
  return l!;
}

async function produto(nome: string): Promise<string> {
  const r = await amb
    .http()
    .post('/api/produtos')
    .set(bearer())
    .send({ nome, unidadeId: un, precoVenda: '150', precoCusto: '100' });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body.id as string;
}

/** 10 unidades a R$ 120,00: R$ 1.200,00 de total geral. */
const itemDe1200 = (produtoId: string) => ({ produtoId, quantidade: '10', precoCompra: '120' });

const tresParcelas = () => [
  { vencimento: dia(30), valor: '400,00', codigoBarrasPix: '23790001000000000000000000000000000000000001' },
  { vencimento: dia(60), valor: '400,00' },
  { vencimento: dia(90), valor: '400,00' },
];

async function rascunho(corpo: Record<string, unknown>, token = admin) {
  return amb
    .http()
    .post('/api/recebimentos')
    .set(bearer(token))
    .send({ lojaId: loja, fornecedorId: fornecedor, dataRecebimento: hoje, ...corpo });
}

async function rascunhoOk(corpo: Record<string, unknown>, token = admin): Promise<RecebimentoDetalhe> {
  const r = await rascunho(corpo, token);
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body as RecebimentoDetalhe;
}

const movimentar = (id: string, token = admin) =>
  amb
    .http()
    .post(`/api/recebimentos/${id}/movimentar`)
    .set(bearer(token))
    .send({ atualizarPrecoCusto: false });

async function movimentarOk(id: string, token = admin): Promise<RecebimentoDetalhe> {
  const r = await movimentar(id, token);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body as RecebimentoDetalhe;
}

const estornar = (id: string, motivo = 'Mercadoria devolvida ao fornecedor', token = admin) =>
  amb.http().post(`/api/recebimentos/${id}/estornar`).set(bearer(token)).send({ motivo });

const gerarDepois = (id: string, corpo: Record<string, unknown>, token = admin) =>
  amb.http().post(`/api/recebimentos/${id}/gerar-financeiro`).set(bearer(token)).send(corpo);

async function contaPagar(id: string): Promise<ContaFinanceiraDetalhe> {
  const r = await amb.http().get(`/api/contas-pagar/${id}`).set(bearer());
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body as ContaFinanceiraDetalhe;
}

const contasDoRecebimento = (id: string) =>
  consultar<{ id: string; codigo: number }>(
    emp.nomeBanco,
    "select id, codigo from contas_financeiras where origem = 'recebimento' and origem_id = $1 and excluido_em is null",
    [id],
  );

const auditoriasDo = (id: string, acao: string) =>
  consultar<{ descricao: string | null }>(
    emp.nomeBanco,
    "select descricao from auditoria where entidade = 'recebimentos' and registro_id = $1 and acao = $2 order by ocorrido_em",
    [id, acao],
  );

const movimentosDo = (id: string) =>
  consultar<{ tipo_movimento: string }>(
    emp.nomeBanco,
    "select tipo_movimento from movimentos_estoque where documento_tipo = 'recebimento' and documento_id = $1",
    [id],
  );

beforeAll(async () => {
  amb = await criarAmbiente();
  emp = await amb.criarEmpresa();
  loja = await criarLoja(emp.nomeBanco, 1, 'Loja 1 - Centro');
  estoqueLoja = (await umaLinha<{ estoque_id: string }>('select estoque_id from lojas where id = $1', [loja]))
    .estoque_id;
  hoje = (
    await umaLinha<{ hoje: string }>("select (now() at time zone 'America/Sao_Paulo')::date::text as hoje")
  ).hoje;
  // A "Caixa – loja" (as lojas de teste entram direto no banco, sem ela; a pós-migração a cria, F4-B5).
  caixa = (
    await umaLinha<{ id: string }>(
      `insert into contas_correntes (descricao, tipo, loja_id, data_saldo, chave_sistema)
         values ('Caixa – Loja 1', 'caixa', $1::uuid, '2020-01-01', 'caixa_loja:' || $1::text) returning id`,
      [loja],
    )
  ).id;
  compraMercadorias = (
    await umaLinha<{ id: string }>("select id from planos_contas where chave_sistema = 'compra_mercadorias'")
  ).id;
  receita = (
    await umaLinha<{ id: string }>("select id from planos_contas where chave_sistema = 'vendas_erp'")
  ).id;
  passivo = (
    await umaLinha<{ id: string }>("select id from planos_contas where chave_sistema = 'gorjetas_a_repassar'")
  ).id;
  energia = (
    await umaLinha<{ id: string }>(
      "select id from planos_contas where nome = 'Energia' and natureza = 'analitica' and excluido_em is null",
    )
  ).id;
  avarias = (
    await umaLinha<{ id: string }>(
      "select id from formas_pagamento where tipo_forma = 'consumo_interno' and excluido_em is null order by ordem limit 1",
    )
  ).id;
  pix = (
    await umaLinha<{ id: string }>(
      "select id from formas_pagamento where tipo_forma = 'pix' and excluido_em is null order by ordem limit 1",
    )
  ).id;
  admin = await amb.entrar(emp.codigo, 'admin', emp.senha);
  await criarUsuario(emp.nomeBanco, {
    login: 'estoquista',
    perfil: 'estoquista',
    lojas: [loja],
    estoques: [estoqueLoja],
  });
  estoquista = await amb.entrar(emp.codigo, 'estoquista', SENHA_TESTE);
  const unidades = (await amb.http().get('/api/referencias/unidades').set(bearer())).body as Array<{
    id: string;
    sigla: string;
  }>;
  un = unidades.find((u) => u.sigla === 'UN')!.id;
  const f = await amb
    .http()
    .post('/api/pessoas/fornecedor-rapido')
    .set(bearer())
    .send({ cpfCnpj: completarCnpj('556667770001'), nome: 'Atacadista de Teste Ltda' });
  expect(f.status, JSON.stringify(f.body)).toBe(200);
  fornecedor = f.body.pessoa.id as string;
}, 180_000);

afterAll(async () => {
  await amb?.fechar();
});

describe('critério de pronto: R$ 1.200,00 em 3 parcelas', () => {
  it('gera três parcelas em Contas a pagar ao movimentar e o estorno as cancela', async () => {
    const p = await produto('Whisky 1 L');
    // Sem plano no corpo: o padrão "Compra de mercadorias".
    const r = await rascunhoOk({
      codigoRemessa: 'NF 1200',
      itens: [itemDe1200(p)],
      financeiro: { gerar: true, formaPagamentoId: pix, parcelas: tresParcelas() },
    });
    expect(r.valorTotal).toBe('1200.00');
    expect(r.financeiro).toMatchObject({
      gerar: true,
      planoContasId: compraMercadorias,
      formaPagamentoId: pix,
      conta: null,
    });
    expect(r.financeiro.planoContasNome).toMatch(/Compra de mercadorias/i);
    expect(r.financeiro.parcelas).toEqual([
      {
        numero: 1,
        vencimento: dia(30),
        valor: '400.00',
        codigoBarrasPix: '23790001000000000000000000000000000000000001',
      },
      { numero: 2, vencimento: dia(60), valor: '400.00', codigoBarrasPix: null },
      { numero: 3, vencimento: dia(90), valor: '400.00', codigoBarrasPix: null },
    ]);

    const m = await movimentarOk(r.id);
    expect(m.status).toBe('movimentado');
    expect(m.financeiro.conta).not.toBeNull();
    const conta = await contaPagar(m.financeiro.conta!.id);
    expect(conta).toMatchObject({
      tipo: 'pagar',
      origem: 'recebimento',
      origemId: r.id,
      pessoaId: fornecedor,
      lojaId: loja,
      planoContasId: compraMercadorias,
      formaPagamentoId: pix,
      documento: 'NF 1200',
      descricao: `Recebimento Nº ${r.codigo}`,
      dataLancamento: hoje,
      competencia: `${hoje.slice(0, 7)}-01`,
      valorTotal: '1200.00',
    });
    expect(conta.parcelas.map((x) => [x.numero, x.vencimento, x.valor, x.situacao])).toEqual([
      [1, dia(30), '400.00', 'em_aberto'],
      [2, dia(60), '400.00', 'em_aberto'],
      [3, dia(90), '400.00', 'em_aberto'],
    ]);
    expect(conta.parcelas[0]!.codigoBarrasPix).toBe('23790001000000000000000000000000000000000001');
    const [gravado] = await consultar<{ conta_financeira_id: string }>(
      emp.nomeBanco,
      'select conta_financeira_id from recebimentos where id = $1',
      [r.id],
    );
    expect(gravado!.conta_financeira_id).toBe(conta.id);
    // A auditoria do movimentar diz a conta gerada; a conta tem a sua `criar`.
    const [audMov] = await auditoriasDo(r.id, 'movimentar');
    expect(audMov!.descricao).toMatch(new RegExp(`conta a pagar ${conta.codigo} gerada`));

    // O movimentar repetido devolve o detalhe sem lançar nada (nem uma segunda conta).
    const repetido = await movimentarOk(r.id);
    expect(repetido.financeiro.conta?.id).toBe(conta.id);
    expect(await contasDoRecebimento(r.id)).toHaveLength(1);

    const e = await estornar(r.id);
    expect(e.status, JSON.stringify(e.body)).toBe(200);
    expect(e.body.status).toBe('estornado');
    const depois = await contaPagar(conta.id);
    expect(depois.parcelas.map((x) => x.situacao)).toEqual(['cancelada', 'cancelada', 'cancelada']);
    const [motivo] = await consultar<{ motivo_cancelamento: string }>(
      emp.nomeBanco,
      'select motivo_cancelamento from parcelas_financeiras where conta_id = $1 order by numero limit 1',
      [conta.id],
    );
    expect(motivo!.motivo_cancelamento).toBe(
      `Estorno do recebimento Nº ${r.codigo}: Mercadoria devolvida ao fornecedor`,
    );
    const [aud] = await consultar<{ descricao: string }>(
      emp.nomeBanco,
      "select descricao from auditoria where entidade = 'recebimentos' and registro_id = $1 and acao = 'estornar'",
      [r.id],
    );
    expect(aud!.descricao).toMatch(/3 parcela\(s\) da conta a pagar cancelada\(s\)/);
  });
});

describe('movimentar e a grade', () => {
  it('sem "Gerar financeiro?" não gera conta', async () => {
    const r = await rascunhoOk({ itens: [itemDe1200(await produto('Vodka 1 L'))] });
    expect(r.financeiro).toMatchObject({ gerar: false, planoContasId: null, parcelas: [], conta: null });
    const m = await movimentarOk(r.id);
    expect(m.financeiro.conta).toBeNull();
    expect(await contasDoRecebimento(r.id)).toEqual([]);
  });

  it('a soma diferente do total geral salva o rascunho mas recusa o movimentar sem lançar o estoque', async () => {
    const r = await rascunhoOk({
      itens: [itemDe1200(await produto('Gin 1 L'))],
      financeiro: {
        gerar: true,
        planoContasId: compraMercadorias,
        parcelas: [
          { vencimento: dia(30), valor: '500' },
          { vencimento: dia(60), valor: '500' },
        ],
      },
    });
    const recusa = await movimentar(r.id);
    expect(recusa.status, JSON.stringify(recusa.body)).toBe(422);
    expect(codigoErro(recusa.body)).toBe('SOMA_PARCELAS_DIVERGENTE');
    expect(recusa.body.campos['financeiro.parcelas'][0]).toMatch(/R\$ 1\.000,00.*R\$ 1\.200,00/);
    expect(await movimentosDo(r.id)).toEqual([]);
    expect(await contasDoRecebimento(r.id)).toEqual([]);
    const [s] = await consultar<{ status: string }>(
      emp.nomeBanco,
      'select status from recebimentos where id = $1',
      [r.id],
    );
    expect(s!.status).toBe('rascunho');
  });

  it('marcado sem parcelas recusa o movimentar', async () => {
    const r = await rascunhoOk({
      itens: [itemDe1200(await produto('Rum 1 L'))],
      financeiro: { gerar: true },
    });
    const recusa = await movimentar(r.id);
    expect(recusa.status, JSON.stringify(recusa.body)).toBe(422);
    expect(recusa.body.campos['financeiro.parcelas'][0]).toMatch(/Informe as parcelas/);
  });

  it('o plano de receita, o de passivo e a forma de consumo interno recusam nos campos do bloco', async () => {
    const p = await produto('Licor 750 ml');
    const plano = await rascunho({
      itens: [itemDe1200(p)],
      financeiro: { gerar: true, planoContasId: receita, parcelas: tresParcelas() },
    });
    expect(plano.status, JSON.stringify(plano.body)).toBe(422);
    expect(plano.body.campos['financeiro.planoContasId']).toBeDefined();
    // O passivo que o lançamento manual a pagar aceita fica fora do bloco: a compra de mercadoria é despesa (ERP 13.3).
    const doPassivo = await rascunho({
      itens: [itemDe1200(p)],
      financeiro: { gerar: true, planoContasId: passivo, parcelas: tresParcelas() },
    });
    expect(doPassivo.status, JSON.stringify(doPassivo.body)).toBe(422);
    expect(doPassivo.body.campos['financeiro.planoContasId']).toBeDefined();
    expect(doPassivo.body.mensagem).toMatch(/de despesa/);
    // Nem pelo "Gerar financeiro" depois de movimentado.
    const sem = await rascunhoOk({ itens: [itemDe1200(p)] });
    await movimentarOk(sem.id);
    const depois = await gerarDepois(sem.id, { planoContasId: passivo, parcelas: tresParcelas() });
    expect(depois.status, JSON.stringify(depois.body)).toBe(422);
    expect(depois.body.campos['financeiro.planoContasId']).toBeDefined();
    expect(await contasDoRecebimento(sem.id)).toEqual([]);
    const forma = await rascunho({
      itens: [itemDe1200(p)],
      financeiro: { gerar: true, formaPagamentoId: avarias, parcelas: tresParcelas() },
    });
    expect(forma.status, JSON.stringify(forma.body)).toBe(422);
    expect(forma.body.campos['financeiro.formaPagamentoId']).toBeDefined();
    // Mais de 60 parcelas: o contrato recusa.
    const muitas = await rascunho({
      itens: [itemDe1200(p)],
      financeiro: {
        gerar: true,
        parcelas: Array.from({ length: 61 }, (_, i) => ({ vencimento: dia(i + 1), valor: '1' })),
      },
    });
    expect(muitas.status, JSON.stringify(muitas.body)).toBe(422);
    expect(muitas.body.campos['financeiro.parcelas']).toBeDefined();
  });
});

describe('estorno com a conta paga', () => {
  it('recusa com parcela paga ("estorne a baixa antes") e estorna depois do estorno da baixa', async () => {
    const r = await rascunhoOk({
      itens: [itemDe1200(await produto('Conhaque 1 L'))],
      financeiro: {
        gerar: true,
        parcelas: [
          { vencimento: hoje, valor: '600' },
          { vencimento: dia(30), valor: '600' },
        ],
      },
    });
    const m = await movimentarOk(r.id);
    const conta = await contaPagar(m.financeiro.conta!.id);
    const baixa = await amb
      .http()
      .post(`/api/contas-pagar/parcelas/${conta.parcelas[0]!.id}/baixar`)
      .set(bearer())
      .send({ dataPagamento: hoje, contaCorrenteId: caixa, valorPago: '600' });
    expect(baixa.status, JSON.stringify(baixa.body)).toBe(201);

    const recusa = await estornar(r.id);
    expect(recusa.status, JSON.stringify(recusa.body)).toBe(422);
    expect(codigoErro(recusa.body)).toBe('FINANCEIRO_COM_BAIXA');
    expect(recusa.body.mensagem).toMatch(/estorne a baixa antes/);
    // Nada foi estornado: nem o estoque nem as parcelas.
    expect((await movimentosDo(r.id)).map((x) => x.tipo_movimento)).toEqual(['RECEB_MANUAL']);
    expect((await contaPagar(conta.id)).parcelas.map((x) => x.situacao)).toEqual(['quitada', 'em_aberto']);

    const eb = await amb
      .http()
      .post(`/api/contas-pagar/baixas/${baixa.body.baixaId as string}/estornar`)
      .set(bearer())
      .send({ motivo: 'Pago por engano' });
    expect(eb.status, JSON.stringify(eb.body)).toBe(200);
    const e = await estornar(r.id);
    expect(e.status, JSON.stringify(e.body)).toBe(200);
    expect((await contaPagar(conta.id)).parcelas.map((x) => x.situacao)).toEqual(['cancelada', 'cancelada']);
  });
});

describe('estorno com a conta paga em parte ou renegociada', () => {
  const duasParcelas = () => [
    { vencimento: hoje, valor: '600' },
    { vencimento: dia(30), valor: '600' },
  ];

  it('a baixa parcial também recusa com FINANCEIRO_COM_BAIXA', async () => {
    const r = await rascunhoOk({
      itens: [itemDe1200(await produto('Cachaça 1 L'))],
      financeiro: { gerar: true, parcelas: duasParcelas() },
    });
    const m = await movimentarOk(r.id);
    const conta = await contaPagar(m.financeiro.conta!.id);
    const baixa = await amb
      .http()
      .post(`/api/contas-pagar/parcelas/${conta.parcelas[0]!.id}/baixar`)
      .set(bearer())
      .send({ dataPagamento: hoje, contaCorrenteId: caixa, valorPago: '100' });
    expect(baixa.status, JSON.stringify(baixa.body)).toBe(201);
    expect((await contaPagar(conta.id)).parcelas[0]!.situacao).toBe('parcial');

    const recusa = await estornar(r.id);
    expect(recusa.status, JSON.stringify(recusa.body)).toBe(422);
    expect(codigoErro(recusa.body)).toBe('FINANCEIRO_COM_BAIXA');
    expect((await movimentosDo(r.id)).map((x) => x.tipo_movimento)).toEqual(['RECEB_MANUAL']);
    expect((await contaPagar(conta.id)).parcelas.map((x) => x.situacao)).toEqual(['parcial', 'em_aberto']);
  });

  it('a parcela renegociada recusa com PARCELA_RENEGOCIADA e estorna depois de desfeita a renegociação', async () => {
    const r = await rascunhoOk({
      itens: [itemDe1200(await produto('Aperol 750 ml'))],
      financeiro: { gerar: true, parcelas: duasParcelas() },
    });
    const m = await movimentarOk(r.id);
    const conta = await contaPagar(m.financeiro.conta!.id);
    const reneg = await amb
      .http()
      .post('/api/contas-pagar/renegociacoes')
      .set(bearer())
      .send({
        parcelaIds: [conta.parcelas[1]!.id],
        descricao: 'Acordo com o atacadista',
        lojaId: loja,
        planoContasId: compraMercadorias,
        dataLancamento: hoje,
        competencia: `${hoje.slice(0, 7)}-01`,
        parcelas: [
          { vencimento: dia(45), valor: '300' },
          { vencimento: dia(75), valor: '300' },
        ],
      });
    expect(reneg.status, JSON.stringify(reneg.body)).toBe(201);
    expect((await contaPagar(conta.id)).parcelas.map((x) => x.situacao)).toEqual([
      'em_aberto',
      'renegociada',
    ]);

    const recusa = await estornar(r.id);
    expect(recusa.status, JSON.stringify(recusa.body)).toBe(422);
    expect(codigoErro(recusa.body)).toBe('PARCELA_RENEGOCIADA');
    expect(recusa.body.mensagem).toMatch(/desfaça a renegociação antes/);
    // Nada mudou: nem o estoque, nem a conta, nem as parcelas novas da renegociação.
    expect((await movimentosDo(r.id)).map((x) => x.tipo_movimento)).toEqual(['RECEB_MANUAL']);
    expect((await contaPagar(conta.id)).parcelas.map((x) => x.situacao)).toEqual([
      'em_aberto',
      'renegociada',
    ]);
    expect((await contaPagar(reneg.body.id as string)).parcelas.map((x) => x.situacao)).toEqual([
      'em_aberto',
      'em_aberto',
    ]);

    const desfeita = await amb
      .http()
      .post(`/api/contas-pagar/${reneg.body.id as string}/desfazer-renegociacao`)
      .set(bearer());
    expect(desfeita.status, JSON.stringify(desfeita.body)).toBe(204);
    const e = await estornar(r.id);
    expect(e.status, JSON.stringify(e.body)).toBe(200);
    expect((await contaPagar(conta.id)).parcelas.map((x) => x.situacao)).toEqual(['cancelada', 'cancelada']);
  });
});

describe('"Gerar financeiro" depois de movimentado (F4-Q7 = D300 (A))', () => {
  it('gera a conta, repete sem duplicar, recusa o pedido diferente e o rascunho', async () => {
    const r = await rascunhoOk({ codigoRemessa: 'NF 55', itens: [itemDe1200(await produto('Tequila 1 L'))] });
    // Rascunho: o caminho é o bloco e o Movimentar.
    const rasc = await gerarDepois(r.id, { parcelas: tresParcelas() });
    expect(rasc.status, JSON.stringify(rasc.body)).toBe(422);
    await movimentarOk(r.id);

    const divergente = await gerarDepois(r.id, { parcelas: [{ vencimento: dia(30), valor: '100' }] });
    expect(divergente.status, JSON.stringify(divergente.body)).toBe(422);
    expect(codigoErro(divergente.body)).toBe('SOMA_PARCELAS_DIVERGENTE');
    // Sem `contas_pagar.criar`: 403.
    const semPermissao = await gerarDepois(r.id, { parcelas: tresParcelas() }, estoquista);
    expect(semPermissao.status, JSON.stringify(semPermissao.body)).toBe(403);

    const g = await gerarDepois(r.id, { parcelas: tresParcelas() });
    expect(g.status, JSON.stringify(g.body)).toBe(200);
    const detalhe = g.body as RecebimentoDetalhe;
    expect(detalhe.financeiro).toMatchObject({ gerar: true, planoContasId: compraMercadorias });
    expect(detalhe.financeiro.conta).not.toBeNull();
    const conta = await contaPagar(detalhe.financeiro.conta!.id);
    expect(conta).toMatchObject({
      origem: 'recebimento',
      origemId: r.id,
      documento: 'NF 55',
      valorTotal: '1200.00',
    });
    expect(conta.parcelas).toHaveLength(3);
    const [audGerar] = await auditoriasDo(r.id, 'editar');
    expect(audGerar!.descricao).toBe(
      `Recebimento Nº ${r.codigo}: conta a pagar ${conta.codigo} gerada depois de movimentado (3 parcela(s))`,
    );

    // A reaplicação idempotente: o mesmo pedido devolve a mesma conta; outro é 409.
    const de_novo = await gerarDepois(r.id, { parcelas: tresParcelas() });
    expect(de_novo.status, JSON.stringify(de_novo.body)).toBe(200);
    expect((de_novo.body as RecebimentoDetalhe).financeiro.conta?.id).toBe(conta.id);
    expect(await contasDoRecebimento(r.id)).toHaveLength(1);
    const outro = await gerarDepois(r.id, {
      parcelas: [
        { vencimento: dia(30), valor: '600' },
        { vencimento: dia(60), valor: '600' },
      ],
    });
    expect(outro.status, JSON.stringify(outro.body)).toBe(409);
    expect(codigoErro(outro.body)).toBe('FINANCEIRO_DIVERGENTE');

    // A conta gerada depois também é desfeita pelo estorno; o estornado não gera de novo.
    expect((await estornar(r.id)).status).toBe(200);
    expect((await contaPagar(conta.id)).parcelas.every((x) => x.situacao === 'cancelada')).toBe(true);
    const estornado = await gerarDepois(r.id, { parcelas: tresParcelas() });
    expect(estornado.status, JSON.stringify(estornado.body)).toBe(422);
  });
});

describe('a repetição e o rascunho com o plano inativado depois', () => {
  const inativar = (ativo: boolean) =>
    consultar(emp.nomeBanco, 'update planos_contas set ativo = $2 where id = $1', [energia, ativo]);

  it('o "Gerar financeiro" repetido com o mesmo corpo devolve 200 com o plano já inativado', async () => {
    const r = await rascunhoOk({ itens: [itemDe1200(await produto('Saquê 750 ml'))] });
    await movimentarOk(r.id);
    const corpo = { planoContasId: energia, parcelas: tresParcelas() };
    const g = await gerarDepois(r.id, corpo);
    expect(g.status, JSON.stringify(g.body)).toBe(200);
    const contaId = (g.body as RecebimentoDetalhe).financeiro.conta!.id;
    await inativar(false);
    try {
      // A resposta perdida: o mesmo pedido de novo não é 422 pelo plano inativado.
      const repetido = await gerarDepois(r.id, corpo);
      expect(repetido.status, JSON.stringify(repetido.body)).toBe(200);
      expect((repetido.body as RecebimentoDetalhe).financeiro.conta?.id).toBe(contaId);
      // Outro pedido continua 409 (a conta existe), antes de olhar o plano.
      const outro = await gerarDepois(r.id, { ...corpo, parcelas: [{ vencimento: dia(30), valor: '1200' }] });
      expect(outro.status, JSON.stringify(outro.body)).toBe(409);
    } finally {
      await inativar(true);
    }
  });

  it('quem não tem contas_pagar.criar salva o rascunho com o bloco gravado num plano inativado depois', async () => {
    const p = await produto('Vermute 1 L');
    const r = await rascunhoOk({
      itens: [itemDe1200(p)],
      financeiro: { gerar: true, planoContasId: energia, parcelas: tresParcelas() },
    });
    const bloco = {
      gerar: true,
      planoContasId: r.financeiro.planoContasId,
      formaPagamentoId: r.financeiro.formaPagamentoId,
      parcelas: r.financeiro.parcelas.map((x) => ({
        vencimento: x.vencimento,
        valor: x.valor,
        codigoBarrasPix: x.codigoBarrasPix,
      })),
    };
    await inativar(false);
    try {
      const alterado = await amb
        .http()
        .put(`/api/recebimentos/${r.id}`)
        .set(bearer(estoquista))
        .send({
          lojaId: loja,
          fornecedorId: fornecedor,
          dataRecebimento: hoje,
          itens: [{ ...itemDe1200(p), quantidade: '5', precoCompra: '240' }],
          financeiro: bloco,
          versao: r.versao,
        });
      expect(alterado.status, JSON.stringify(alterado.body)).toBe(200);
      // O Movimentar confere o plano de novo: inativado, recusa no campo do bloco e nada se move.
      const recusa = await movimentar(r.id, estoquista);
      expect(recusa.status, JSON.stringify(recusa.body)).toBe(422);
      expect(recusa.body.campos['financeiro.planoContasId']).toBeDefined();
      expect(await movimentosDo(r.id)).toEqual([]);
    } finally {
      await inativar(true);
    }
  });
});

describe('a conta toda cancelada à mão em Contas a pagar', () => {
  it('o documento volta a gerar a conta: a cancelada é excluída e a nova toma o lugar', async () => {
    const r = await rascunhoOk({
      itens: [itemDe1200(await produto('Sidra 750 ml'))],
      financeiro: { gerar: true, parcelas: tresParcelas() },
    });
    const m = await movimentarOk(r.id);
    const antiga = await contaPagar(m.financeiro.conta!.id);
    expect(m.financeiro.conta?.cancelada).toBe(false);
    // Cancelar uma parcela não basta: a conta segue de pé e o pedido diferente é 409.
    const cancelar = (parcelaId: string) =>
      amb
        .http()
        .post(`/api/contas-pagar/${antiga.id}/parcelas/${parcelaId}/cancelar`)
        .set(bearer())
        .send({ motivo: 'Grade lançada errada pelo comprador' });
    expect((await cancelar(antiga.parcelas[0]!.id)).status).toBe(200);
    const duas = [
      { vencimento: dia(30), valor: '600' },
      { vencimento: dia(60), valor: '600' },
    ];
    const parcial = await gerarDepois(r.id, { parcelas: duas });
    expect(parcial.status, JSON.stringify(parcial.body)).toBe(409);
    for (const x of antiga.parcelas.slice(1)) expect((await cancelar(x.id)).status).toBe(200);

    const detalhe = (await amb.http().get(`/api/recebimentos/${r.id}`).set(bearer()))
      .body as RecebimentoDetalhe;
    expect(detalhe.financeiro.conta).toEqual({ id: antiga.id, codigo: antiga.codigo, cancelada: true });
    // Sem contas_pagar.criar continua 403.
    expect((await gerarDepois(r.id, { parcelas: duas }, estoquista)).status).toBe(403);

    const g = await gerarDepois(r.id, { parcelas: duas });
    expect(g.status, JSON.stringify(g.body)).toBe(200);
    const nova = (g.body as RecebimentoDetalhe).financeiro;
    expect(nova.conta).not.toBeNull();
    expect(nova.conta!.id).not.toBe(antiga.id);
    expect(nova.conta!.cancelada).toBe(false);
    expect(nova.parcelas.map((x) => x.valor)).toEqual(['600.00', '600.00']);
    expect(await contasDoRecebimento(r.id)).toEqual([{ id: nova.conta!.id, codigo: nova.conta!.codigo }]);
    // A cancelada saiu (exclusão lógica, com a auditoria `excluir`); a nova tem as duas parcelas.
    expect((await amb.http().get(`/api/contas-pagar/${antiga.id}`).set(bearer())).status).toBe(404);
    const [audExcluir] = await consultar<{ descricao: string }>(
      emp.nomeBanco,
      "select descricao from auditoria where entidade = 'contas_financeiras' and registro_id = $1 and acao = 'excluir'",
      [antiga.id],
    );
    expect(audExcluir!.descricao).toMatch(new RegExp(`Conta ${antiga.codigo} excluída`));
    const auds = await auditoriasDo(r.id, 'editar');
    expect(auds.at(-1)!.descricao).toMatch(/no lugar da conta toda cancelada/);
    expect((await contaPagar(nova.conta!.id)).parcelas.map((x) => x.situacao)).toEqual([
      'em_aberto',
      'em_aberto',
    ]);
    // A repetição devolve a mesma nova, e o estorno do documento a desfaz.
    const repetido = await gerarDepois(r.id, { parcelas: duas });
    expect(repetido.status, JSON.stringify(repetido.body)).toBe(200);
    expect((repetido.body as RecebimentoDetalhe).financeiro.conta?.id).toBe(nova.conta!.id);
    const e = await estornar(r.id);
    expect(e.status, JSON.stringify(e.body)).toBe(200);
    expect((e.body as RecebimentoDetalhe).financeiro.conta).toEqual({
      id: nova.conta!.id,
      codigo: nova.conta!.codigo,
      cancelada: true,
    });
  });

  it('a conta do recebimento não se exclui pelo ERP (só pelo documento)', async () => {
    const r = await rascunhoOk({
      itens: [itemDe1200(await produto('Bitter 1 L'))],
      financeiro: { gerar: true, parcelas: tresParcelas() },
    });
    const m = await movimentarOk(r.id);
    const ex = await amb.http().delete(`/api/contas-pagar/${m.financeiro.conta!.id}`).set(bearer());
    expect(ex.status, JSON.stringify(ex.body)).toBe(422);
    expect(codigoErro(ex.body)).toBe('ORIGEM_COM_DOCUMENTO');
  });
});

describe('permissão: mexer no bloco pede contas_pagar.criar', () => {
  it('o estoquista não marca o bloco, grava o rascunho com o bloco como está e movimenta o que está gravado', async () => {
    const p = await produto('Espumante 750 ml');
    const negado = await rascunho(
      { itens: [itemDe1200(p)], financeiro: { gerar: true, parcelas: tresParcelas() } },
      estoquista,
    );
    expect(negado.status, JSON.stringify(negado.body)).toBe(403);
    expect(negado.body.campos.financeiro).toBeDefined();

    // O admin marca o bloco; o estoquista altera os itens e manda o bloco de volta igual.
    const r = await rascunhoOk({
      itens: [itemDe1200(p)],
      financeiro: { gerar: true, parcelas: tresParcelas() },
    });
    const bloco = {
      gerar: r.financeiro.gerar,
      planoContasId: r.financeiro.planoContasId,
      formaPagamentoId: r.financeiro.formaPagamentoId,
      parcelas: r.financeiro.parcelas.map((x) => ({
        vencimento: x.vencimento,
        valor: x.valor,
        codigoBarrasPix: x.codigoBarrasPix,
      })),
    };
    const alterar = (financeiro: Record<string, unknown>, versao: number) =>
      amb
        .http()
        .put(`/api/recebimentos/${r.id}`)
        .set(bearer(estoquista))
        .send({
          lojaId: loja,
          fornecedorId: fornecedor,
          dataRecebimento: hoje,
          observacoes: 'Conferido na doca',
          itens: [itemDe1200(p)],
          financeiro,
          versao,
        });
    const igual = await alterar(bloco, r.versao);
    expect(igual.status, JSON.stringify(igual.body)).toBe(200);
    const mudou = await alterar({ ...bloco, gerar: false }, (igual.body as RecebimentoDetalhe).versao);
    expect(mudou.status, JSON.stringify(mudou.body)).toBe(403);

    const m = await movimentarOk(r.id, estoquista);
    expect(m.financeiro.conta).not.toBeNull();
    expect((await contaPagar(m.financeiro.conta!.id)).parcelas).toHaveLength(3);
  });
});

describe('o estoque não muda pelo financeiro', () => {
  it('o razão refaz as projeções idênticas (db:recalcular-saldos)', async () => {
    await conferirRazaoDoBanco(emp.nomeBanco);
  });
});
