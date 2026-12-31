/**
 * A baixa pelo ERP (Fase 4, F4-B8; ERP 14.4; MD 3.9.6; README da API › decisão 315): a sugestão (juros pró-rata no
 * atraso e multa), a baixa parcial e a total, o desconto, o teto, dois pagamentos parciais seguidos sem a multa duas
 * vezes, o pago menor que os juros (abatido zero), o estorno e a situação de volta, o lote com uma parcela já quitada no
 * meio (recusa o lote inteiro com a parcela apontada), duas baixas concorrentes, a compensação com o crédito do cliente
 * (sem dinheiro, estornada em par), o estorno da baixa automática recusado e o da baixa manual na caderneta aceito, a
 * conta corrente de outra loja (422) e a não visível (403), o recibo. Critério de pronto: "o escritório recebe uma
 * parcela de R$ 100,00 com 20 dias de atraso, com juros e multa sugeridos, imprime o recibo e estorna".
 */
import {
  renderizarTemplate,
  valoresDoRecibo,
  type BaixaGravadaResposta,
  type CompensacaoResposta,
  type ContaFinanceiraDetalhe,
  type EstornoResposta,
  type LoteBaixadoResposta,
  type OpcoesBaixa,
  type ReciboBaixa,
  type SugestaoBaixaParcela,
} from '@genesis/shared';
import { uuidv7 } from 'uuidv7';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { lerHojeNaEmpresa } from '../../src/comum/fuso.js';
import { baixarParcela } from '../../src/financeiro/baixas.js';
import { INTEGRACAO_FINANCEIRA, type DepsFinanceiro } from '../../src/financeiro/comum.js';
import { criarConta } from '../../src/financeiro/lancamentos.js';
import type { ContextoEmpresa } from '../../src/tenancy/contexto.js';
import type { DbEmpresa } from '../../src/tenancy/tenancy.js';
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
let contexto: ContextoEmpresa;
let admin: string;
let adminId: string;
let restrito: string;
let soReceber: string;
let semBaixar: string;
let loja1: string;
let loja2: string;
let caixa1: string;
let caixa2: string;
let banco: string;
let receita: string;
let despesa: string;
let creditos: string;
let caderneta: string;
let pix: string;
let hoje: string;
let pessoaPadrao: string;

const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });

const dia = (n: number, base = hoje) =>
  new Date(Date.parse(`${base}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

const umaLinha = async <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) =>
  (await consultar<T>(emp.nomeBanco, sql, params))[0]!;

/** A pessoa inserida direto (o CPF, inventado, só na do recibo: é único). */
const novaPessoa = async (nome: string, cpf: string | null = null) =>
  (
    await umaLinha<{ id: string }>(
      "insert into pessoas (nome, tipo, busca, cpf_cnpj) values ($1::text, 'PF', lower(fn_unaccent($1::text)), $2) returning id",
      [nome, cpf],
    )
  ).id;

const erp = (): DepsFinanceiro => ({
  auditoria: amb.servicos.auditoria,
  origem: { origem: 'erp', usuarioId: adminId },
});
const gerador = (): DepsFinanceiro => ({ ...erp(), integracao: INTEGRACAO_FINANCEIRA });

const tx = <T>(fn: (tx: DbEmpresa) => Promise<T>) =>
  amb.servicos.tenancy.executarNaEmpresa(contexto, () =>
    amb.servicos.tenancy.cx().transacao(fn, { travaVersao: true }),
  );

type Tipo = 'pagar' | 'receber';
const rota = (tipo: Tipo) => (tipo === 'pagar' ? '/api/contas-pagar' : '/api/contas-receber');

const codigoErro = (body: { codigo?: string; detalhes?: { codigo?: string } }) =>
  body.detalhes?.codigo ?? body.codigo;

/** Uma conta pela rota (a parcela única de R$ 100,00 por padrão). */
async function novaConta(
  tipo: Tipo,
  mudar: Record<string, unknown> = {},
  token = admin,
): Promise<ContaFinanceiraDetalhe> {
  const r = await amb
    .http()
    .post(rota(tipo))
    .set(bearer(token))
    .send({
      pessoaId: pessoaPadrao,
      descricao: tipo === 'pagar' ? 'Fornecedor de teste' : 'Cliente de teste',
      lojaId: loja1,
      planoContasId: tipo === 'pagar' ? despesa : receita,
      dataLancamento: dia(-30),
      competencia: `${hoje.slice(0, 7)}-01`,
      parcelas: [{ vencimento: hoje, valor: '100,00' }],
      ...mudar,
    });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body as ContaFinanceiraDetalhe;
}

const sugestao = (tipo: Tipo, parcelaId: string, data?: string, token = admin) =>
  amb
    .http()
    .get(`${rota(tipo)}/parcelas/${parcelaId}/sugestao-baixa`)
    .query(data ? { data } : {})
    .set(bearer(token));

async function sugestaoOk(tipo: Tipo, parcelaId: string, data?: string, token = admin) {
  const r = await sugestao(tipo, parcelaId, data, token);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body as SugestaoBaixaParcela;
}

const baixar = (tipo: Tipo, parcelaId: string, corpo: Record<string, unknown>, token = admin) =>
  amb
    .http()
    .post(`${rota(tipo)}/parcelas/${parcelaId}/baixar`)
    .set(bearer(token))
    .send({ dataPagamento: hoje, contaCorrenteId: caixa1, ...corpo });

async function baixarOk(tipo: Tipo, parcelaId: string, corpo: Record<string, unknown>, token = admin) {
  const r = await baixar(tipo, parcelaId, corpo, token);
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body as BaixaGravadaResposta;
}

const estornar = (tipo: Tipo, baixaId: string, motivo = 'Lançada por engano', token = admin) =>
  amb
    .http()
    .post(`${rota(tipo)}/baixas/${baixaId}/estornar`)
    .set(bearer(token))
    .send({ motivo });

const lote = (tipo: Tipo, parcelaIds: string[], token = admin) =>
  amb
    .http()
    .post(`${rota(tipo)}/baixar-lote`)
    .set(bearer(token))
    .send({ parcelaIds, dataPagamento: hoje, contaCorrenteId: caixa1, formaPagamentoId: pix });

const detalhe = async (tipo: Tipo, contaId: string, token = admin) => {
  const r = await amb
    .http()
    .get(`${rota(tipo)}/${contaId}`)
    .set(bearer(token));
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body as ContaFinanceiraDetalhe;
};

const recibo = async (tipo: Tipo, baixaId: string) => {
  const r = await amb
    .http()
    .get(`${rota(tipo)}/baixas/${baixaId}/recibo`)
    .set(bearer(admin));
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body as ReciboBaixa;
};

const parcela = async (id: string) =>
  umaLinha<{ situacao: string; valor_pago: string }>(
    'select situacao, valor_pago::text from parcelas_financeiras where id = $1',
    [id],
  );

const movimentosDaBaixa = async (baixaId: string) =>
  consultar<{ natureza: string; valor: string; conta_corrente_id: string }>(
    emp.nomeBanco,
    `select natureza, valor::text, conta_corrente_id from movimentos_conta_corrente
      where (origem = 'baixa' and origem_id = $1)
         or (origem = 'estorno' and origem_id in (select id from baixas_financeiras where estorno_de_id = $1))
      order by id`,
    [baixaId],
  );

async function configurar(chave: string, valor: string): Promise<void> {
  const r = await consultar(
    emp.nomeBanco,
    `update configuracoes set valor = to_jsonb($2::text) where escopo = 'empresa' and loja_id is null and chave = $1
     returning id`,
    [chave, valor],
  );
  if (!r.length)
    await consultar(
      emp.nomeBanco,
      "insert into configuracoes (escopo, chave, valor) values ('empresa', $1, to_jsonb($2::text))",
      [chave, valor],
    );
}

async function perfil(chave: string, permissoes: string[]): Promise<void> {
  const { id } = await umaLinha<{ id: string }>(
    'insert into perfis (nome, descricao, chave_sistema) values ($1, $2, $1) returning id',
    [chave, 'teste'],
  );
  for (const p of permissoes)
    await consultar(emp.nomeBanco, 'insert into perfis_permissoes (perfil_id, permissao) values ($1, $2)', [
      id,
      p,
    ]);
}

/** A "Caixa – loja" (as lojas de teste entram direto no banco, sem ela; a pós-migração a cria, F4-B5). */
const caixaDaLoja = async (lojaId: string, nome: string) =>
  (
    await umaLinha<{ id: string }>(
      `insert into contas_correntes (descricao, tipo, loja_id, data_saldo, chave_sistema)
         values ($2, 'caixa', $1::uuid, '2020-01-01', 'caixa_loja:' || $1::text) returning id`,
      [lojaId, `Caixa – ${nome}`],
    )
  ).id;

/** O crédito do cliente (a conta a pagar `credito_cliente`, o que o F4-B25 gera do recebimento a maior). */
async function creditoDoCliente(pessoaId: string, valor: string): Promise<string> {
  const c = await tx((t) =>
    criarConta(t, erp(), {
      tipo: 'pagar',
      origem: 'credito_cliente',
      origemId: uuidv7(),
      pessoaId,
      descricao: 'Crédito do cliente',
      lojaId: loja1,
      planoContasId: creditos,
      dataLancamento: hoje,
      competencia: `${hoje.slice(0, 7)}-01`,
      parcelas: [{ vencimento: hoje, valor }],
    }),
  );
  return c.parcelaIds[0]!;
}

beforeAll(async () => {
  amb = await criarAmbiente();
  emp = await amb.criarEmpresa();
  contexto = amb.servicos.resolvedor.contexto((await amb.servicos.resolvedor.porCodigo(emp.codigo))!);
  loja1 = await criarLoja(emp.nomeBanco, 1, 'Loja Centro');
  loja2 = await criarLoja(emp.nomeBanco, 2, 'Loja Bairro');
  caixa1 = await caixaDaLoja(loja1, 'Loja Centro');
  caixa2 = await caixaDaLoja(loja2, 'Loja Bairro');
  banco = (
    await umaLinha<{ id: string }>(
      "insert into contas_correntes (tipo, descricao, data_saldo) values ('caixa', 'Cofre da empresa', '2020-01-01') returning id",
    )
  ).id;
  admin = await amb.entrar(emp.codigo, 'admin', emp.senha);
  adminId = (await umaLinha<{ id: string }>("select id from usuarios where login = 'admin'")).id;
  await criarUsuario(emp.nomeBanco, { login: 'financeiro1', perfil: 'financeiro', lojas: [loja1] });
  restrito = await amb.entrar(emp.codigo, 'financeiro1', SENHA_TESTE);
  await perfil('so_receber', [
    'contas_receber.ver',
    'contas_receber.criar',
    'contas_receber.baixar',
    'contas_receber.estornar',
  ]);
  await criarUsuario(emp.nomeBanco, { login: 'soreceber', perfil: 'so_receber', lojas: [loja1] });
  soReceber = await amb.entrar(emp.codigo, 'soreceber', SENHA_TESTE);
  await perfil('sem_baixar', ['contas_receber.ver', 'contas_pagar.ver']);
  await criarUsuario(emp.nomeBanco, { login: 'sembaixar', perfil: 'sem_baixar', lojas: [loja1] });
  semBaixar = await amb.entrar(emp.codigo, 'sembaixar', SENHA_TESTE);
  receita = (
    await umaLinha<{ id: string }>("select id from planos_contas where chave_sistema = 'vendas_erp'")
  ).id;
  despesa = (
    await umaLinha<{ id: string }>(
      "select id from planos_contas where natureza = 'analitica' and tipo = 'despesa' and ativo order by codigo limit 1",
    )
  ).id;
  creditos = (
    await umaLinha<{ id: string }>("select id from planos_contas where chave_sistema = 'creditos_clientes'")
  ).id;
  caderneta = (
    await umaLinha<{ id: string }>(
      "select id from formas_pagamento where tipo_forma = 'crediario' and a_prazo",
    )
  ).id;
  pix = (await umaLinha<{ id: string }>("select id from formas_pagamento where tipo_forma = 'pix'")).id;
  hoje = await amb.servicos.tenancy.executarNaEmpresa(contexto, () =>
    amb.servicos.tenancy.cx().consulta((db) => lerHojeNaEmpresa(db)),
  );
  pessoaPadrao = await novaPessoa('Pessoa de Teste');
  // 3 % ao mês e multa de 2 %: R$ 100,00 com 20 dias de atraso = R$ 2,00 de juros e R$ 2,00 de multa.
  await configurar('financeiro.juros_mes_pct', '3');
  await configurar('financeiro.multa_pct', '2');
});

afterAll(async () => {
  await amb?.fechar();
});

describe('critério de pronto: a parcela com 20 dias de atraso, o recibo e o estorno', () => {
  it('sugere juros e multa, recusa acima do teto, quita, imprime o recibo e estorna', async () => {
    const cliente = await novaPessoa('Cliente Atrasado', '12345678909');
    const conta = await novaConta(
      'receber',
      {
        pessoaId: cliente,
        formaPagamentoId: pix,
        parcelas: [{ vencimento: dia(-20), valor: '100,00' }],
      },
      restrito,
    );
    const p = conta.parcelas[0]!;
    // A data explícita, como o modal manda (`?data=`): a rodada que passa da meia-noite não muda os dias de atraso.
    const s = await sugestaoOk('receber', p.id, hoje, restrito);
    expect(s).toMatchObject({
      saldo: '100.00',
      juros: '2.00',
      multa: '2.00',
      diasJuros: 20,
      valorQuitacao: '104.00',
      dataPagamento: hoje,
      contaCorrentePadraoId: caixa1,
      formaPagamentoPadraoId: pix,
      pessoaNome: 'Cliente Atrasado',
    });

    // R$ 150,00 passa do saldo com juros e multa: a recusa diz o máximo.
    const acima = await baixar(
      'receber',
      p.id,
      { valorPago: '150,00', juros: s.juros, multa: s.multa },
      restrito,
    );
    expect(acima.status).toBe(422);
    expect(codigoErro(acima.body)).toBe('VALOR_ACIMA_DO_SALDO');
    expect(acima.body.detalhes.maximo).toBe('104.00');

    const b = await baixarOk(
      'receber',
      p.id,
      { valorPago: '104,00', juros: s.juros, multa: s.multa, formaPagamentoId: pix, versao: s.versao },
      restrito,
    );
    expect(b).toMatchObject({
      valorPago: '104.00',
      juros: '2.00',
      multa: '2.00',
      valorAbatido: '100.00',
      situacao: 'quitada',
      saldo: '0.00',
    });
    expect(await movimentosDaBaixa(b.baixaId)).toEqual([
      { natureza: 'entrada', valor: '104.00', conta_corrente_id: caixa1 },
    ]);

    // O recibo pelo template da loja (quem vê a conta lê o padrão em vigor, sem `configuracoes.ver`).
    const r = await amb.http().get(`/api/contas-receber/baixas/${b.baixaId}/recibo`).set(bearer(restrito));
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const recibo = r.body as ReciboBaixa;
    expect(recibo).toMatchObject({
      pessoaNome: 'Cliente Atrasado',
      parcelaNumero: 1,
      quantidadeParcelas: 1,
      valorParcela: '100.00',
      saldoRestante: '0.00',
      valorPago: '104.00',
      formaDescricao: expect.any(String),
      contaCorrenteDescricao: 'Caixa – Loja Centro',
      estornada: false,
    });
    const padrao = await amb
      .http()
      .get('/api/templates-documentos/padrao')
      .query({ tipo: 'recibo_receber', lojaId: loja1 })
      .set(bearer(restrito));
    expect(padrao.status, JSON.stringify(padrao.body)).toBe(200);
    const html = renderizarTemplate(
      'recibo_receber',
      padrao.body.template.conteudo,
      valoresDoRecibo(recibo, padrao.body.valoresBase),
    );
    expect(html).toContain('R$ 104,00');
    expect(html).toContain('Cliente Atrasado');
    expect(valoresDoRecibo(recibo).valores['pessoa.documento']).toBe('123.456.789-09');

    // O estorno volta a parcela e devolve o dinheiro na mesma conta corrente.
    const e = await estornar('receber', b.baixaId, 'Cliente pagou na outra loja', restrito);
    expect(e.status, JSON.stringify(e.body)).toBe(200);
    expect(e.body as EstornoResposta).toMatchObject({
      parcelaId: p.id,
      situacao: 'em_aberto',
      saldo: '100.00',
      baixasEstornadas: [b.baixaId],
    });
    expect(await movimentosDaBaixa(b.baixaId)).toEqual([
      { natureza: 'entrada', valor: '104.00', conta_corrente_id: caixa1 },
      { natureza: 'saida', valor: '104.00', conta_corrente_id: caixa1 },
    ]);
    const d = await detalhe('receber', conta.id);
    expect(d.parcelas[0]!.baixas.map((x) => [x.valorPago, x.estornada, x.estornoDeId !== null])).toEqual([
      ['104.00', true, false],
      ['-104.00', false, true],
    ]);
    expect(d.parcelas[0]!.baixas[0]).toMatchObject({
      origem: 'manual',
      automatica: false,
      motivoEstorno: 'Cliente pagou na outra loja',
      contaCorrenteDescricao: 'Caixa – Loja Centro',
    });
    // O recibo da baixa estornada sai marcado; o do estorno não existe.
    const marcado = await amb
      .http()
      .get(`/api/contas-receber/baixas/${b.baixaId}/recibo`)
      .set(bearer(restrito));
    expect(marcado.body.estornada).toBe(true);
    const doEstorno = await amb
      .http()
      .get(`/api/contas-receber/baixas/${e.body.estornoId}/recibo`)
      .set(bearer(restrito));
    expect(codigoErro(doEstorno.body)).toBe('BAIXA_DE_ESTORNO');
    // Estornar de novo, ou o estorno, é recusado; sem motivo, 422 no campo.
    expect(codigoErro((await estornar('receber', b.baixaId)).body)).toBe('BAIXA_JA_ESTORNADA');
    expect(codigoErro((await estornar('receber', e.body.estornoId)).body)).toBe('BAIXA_DE_ESTORNO');
    const semMotivo = await estornar('receber', b.baixaId, '');
    expect(semMotivo.status).toBe(422);
    expect(semMotivo.body.campos).toHaveProperty('motivo');
  });
});

describe('a baixa de uma parcela', () => {
  it('parcial com a sugestão, depois a segunda sem cobrar a multa de novo, e quitada', async () => {
    const conta = await novaConta('receber', { parcelas: [{ vencimento: dia(-20), valor: '100,00' }] });
    const p = conta.parcelas[0]!.id;
    // Sem juros nem multa no corpo: a API grava a sugestão.
    const b1 = await baixarOk('receber', p, { valorPago: '50,00' });
    expect(b1).toMatchObject({
      juros: '2.00',
      multa: '2.00',
      valorAbatido: '46.00',
      situacao: 'parcial',
      saldo: '54.00',
    });
    // No mesmo dia: o período dos juros recomeçou hoje e a multa já foi paga.
    const s = await sugestaoOk('receber', p, hoje);
    expect(s).toMatchObject({
      saldo: '54.00',
      juros: '0.00',
      multa: '0.00',
      diasJuros: 0,
      valorQuitacao: '54.00',
    });
    const b2 = await baixarOk('receber', p, { valorPago: '54,00', juros: s.juros, multa: s.multa });
    expect(b2).toMatchObject({ multa: '0.00', situacao: 'quitada', saldo: '0.00' });
    expect(await parcela(p)).toEqual({ situacao: 'quitada', valor_pago: '100.00' });
    // O recibo reimpresso traz o saldo logo depois daquela baixa, não o de hoje.
    expect((await recibo('receber', b1.baixaId)).saldoRestante).toBe('54.00');
    expect((await recibo('receber', b2.baixaId)).saldoRestante).toBe('0.00');
    // Quitada: uma nova baixa é recusada.
    expect(codigoErro((await baixar('receber', p, { valorPago: '1' })).body)).toBe('PARCELA_QUITADA');
    // O estorno da primeira volta a Parcialmente paga (fica a segunda).
    const e = await estornar('receber', b1.baixaId);
    expect(e.body).toMatchObject({ situacao: 'parcial', saldo: '46.00' });
    // O estorno (gravado depois) não muda o saldo dos recibos já emitidos.
    expect(await recibo('receber', b1.baixaId)).toMatchObject({ saldoRestante: '54.00', estornada: true });
    expect((await recibo('receber', b2.baixaId)).saldoRestante).toBe('0.00');
  });

  it('a sugestão pela data escolhida: 10 dias de atraso dão R$ 1,00 de juros; a data inválida, 422 no campo', async () => {
    const conta = await novaConta('receber', { parcelas: [{ vencimento: dia(-20), valor: '100,00' }] });
    const p = conta.parcelas[0]!.id;
    expect(await sugestaoOk('receber', p, dia(-10))).toMatchObject({
      dataPagamento: dia(-10),
      diasJuros: 10,
      juros: '1.00',
      multa: '2.00',
      valorQuitacao: '103.00',
    });
    const invalida = await sugestao('receber', p, '2026-13-40');
    expect(invalida.status).toBe(422);
    expect(invalida.body.campos).toHaveProperty('data');
  });

  it('o pago menor que os juros abate zero e deixa o resto dos juros para a próxima', async () => {
    const conta = await novaConta('receber', { parcelas: [{ vencimento: dia(-20), valor: '100,00' }] });
    const p = conta.parcelas[0]!.id;
    const b = await baixarOk('receber', p, { valorPago: '1,50' });
    expect(b).toMatchObject({
      juros: '1.50',
      multa: '0.00',
      valorAbatido: '0.00',
      situacao: 'parcial',
      saldo: '100.00',
    });
    const s = await sugestaoOk('receber', p, hoje);
    // F4-Q16 = D309: o que faltou dos juros continua (2,00 − 1,50), e a multa não foi paga.
    expect(s).toMatchObject({ juros: '0.50', multa: '2.00', valorQuitacao: '102.50' });
  });

  it('o desconto entra no teto e quita; no pagar a sugestão é zero; a data futura e a forma inativa são recusadas', async () => {
    const receber = await novaConta('receber', { parcelas: [{ vencimento: dia(-20), valor: '100,00' }] });
    const p = receber.parcelas[0]!.id;
    const comDesconto = await baixarOk('receber', p, {
      valorPago: '90,00',
      juros: '0',
      multa: '0',
      desconto: '10,00',
    });
    expect(comDesconto).toMatchObject({ desconto: '10.00', valorAbatido: '100.00', situacao: 'quitada' });

    const pagar = await novaConta('pagar', { parcelas: [{ vencimento: dia(-20), valor: '100,00' }] });
    const q = pagar.parcelas[0]!.id;
    expect(await sugestaoOk('pagar', q)).toMatchObject({
      juros: '0.00',
      multa: '0.00',
      valorQuitacao: '100.00',
    });
    const futura = await baixar('pagar', q, { valorPago: '10', dataPagamento: dia(2) });
    expect(futura.status).toBe(422);
    expect(futura.body.campos).toHaveProperty('dataPagamento');
    const { id: inativa } = await umaLinha<{ id: string }>(
      `insert into formas_pagamento (descricao, tipo_forma, meio_pagamento_fiscal, ativa)
       select 'Forma velha', tipo_forma, meio_pagamento_fiscal, false from formas_pagamento
        where tipo_forma = 'dinheiro' limit 1 returning id`,
    );
    const forma = await baixar('pagar', q, { valorPago: '10', formaPagamentoId: inativa });
    expect(forma.status).toBe(422);
    expect(forma.body.campos).toHaveProperty('formaPagamentoId');
    // O pagar tira dinheiro da conta corrente.
    const b = await baixarOk('pagar', q, { valorPago: '100' });
    expect(await movimentosDaBaixa(b.baixaId)).toEqual([
      { natureza: 'saida', valor: '100.00', conta_corrente_id: caixa1 },
    ]);
  });

  it('duas baixas da mesma parcela ao mesmo tempo: uma quita, a outra vê a parcela quitada', async () => {
    const conta = await novaConta('pagar');
    const p = conta.parcelas[0]!.id;
    const [a, b] = await Promise.all([
      baixar('pagar', p, { valorPago: '100' }),
      baixar('pagar', p, { valorPago: '100' }),
    ]);
    const status = [a.status, b.status].sort();
    expect(status).toEqual([201, 422]);
    const recusa = a.status === 422 ? a : b;
    expect(codigoErro(recusa.body)).toBe('PARCELA_QUITADA');
    expect(await parcela(p)).toEqual({ situacao: 'quitada', valor_pago: '100.00' });
  });
});

describe('visibilidade e permissões', () => {
  it('a conta corrente de outra loja é recusada (422); a não visível dá 403; as opções só trazem as visíveis', async () => {
    const conta = await novaConta('receber');
    const p = conta.parcelas[0]!.id;
    const outraLoja = await baixar('receber', p, { valorPago: '10', contaCorrenteId: caixa2 });
    expect(outraLoja.status).toBe(422);
    expect(codigoErro(outraLoja.body)).toBe('CONTA_CORRENTE_OUTRA_LOJA');
    // No campo, para o modal marcar a Conta corrente.
    expect(outraLoja.body.campos).toHaveProperty('contaCorrenteId');
    // A da empresa (sem loja) vale para a conta de qualquer loja.
    await baixarOk('receber', p, { valorPago: '10', contaCorrenteId: banco });
    // O restrito à Loja Centro não vê a da Loja Bairro nem a da empresa.
    expect((await baixar('receber', p, { valorPago: '10', contaCorrenteId: caixa2 }, restrito)).status).toBe(
      403,
    );
    expect((await baixar('receber', p, { valorPago: '10', contaCorrenteId: banco }, restrito)).status).toBe(
      403,
    );
    const op = await amb.http().get('/api/contas-receber/opcoes-baixa').set(bearer(restrito));
    expect(op.status, JSON.stringify(op.body)).toBe(200);
    const ids = (op.body as OpcoesBaixa).contasCorrentes.map((c) => c.id);
    expect(ids).toContain(caixa1);
    expect(ids).not.toContain(caixa2);
    expect(ids).not.toContain(banco);
    expect((op.body as OpcoesBaixa).formas.map((f) => f.id)).toContain(pix);
    // O estorno da baixa na conta corrente da empresa, pelo restrito: 403.
    const daEmpresa = (await detalhe('receber', conta.id)).parcelas[0]!.baixas[0]!;
    expect(daEmpresa).toMatchObject({ contaCorrenteId: banco, contaCorrenteDescricao: 'Cofre da empresa' });
    expect((await estornar('receber', daEmpresa.id, 'Teste', restrito)).status).toBe(403);
    // No detalhe da conta, o restrito vê a baixa, mas nem o id nem a descrição da conta corrente da empresa.
    expect((await detalhe('receber', conta.id, restrito)).parcelas[0]!.baixas[0]).toMatchObject({
      id: daEmpresa.id,
      contaCorrenteId: null,
      contaCorrenteDescricao: 'outra conta corrente',
    });
  });

  it('a parcela de outra loja dá 403; a do outro tipo, 404; sem `*.baixar`, 403', async () => {
    const daLoja2 = await novaConta('pagar', { lojaId: loja2 });
    const p2 = daLoja2.parcelas[0]!.id;
    expect((await sugestao('pagar', p2, undefined, restrito)).status).toBe(403);
    expect((await baixar('pagar', p2, { valorPago: '10' }, restrito)).status).toBe(403);
    expect((await baixar('receber', p2, { valorPago: '10' })).status).toBe(404);
    const conta = await novaConta('receber');
    expect((await baixar('receber', conta.parcelas[0]!.id, { valorPago: '10' }, semBaixar)).status).toBe(403);
    expect((await amb.http().get('/api/contas-receber/opcoes-baixa').set(bearer(semBaixar))).status).toBe(
      403,
    );
    // O recibo pede só `*.ver`; o template do recibo a pagar, `contas_pagar.ver`.
    const b = await baixarOk('receber', conta.parcelas[0]!.id, { valorPago: '10' });
    expect(
      (await amb.http().get(`/api/contas-receber/baixas/${b.baixaId}/recibo`).set(bearer(semBaixar))).status,
    ).toBe(200);
    expect(
      (await amb.http().get(`/api/contas-pagar/baixas/${b.baixaId}/recibo`).set(bearer(admin))).status,
    ).toBe(404);
    const tpl = (tipo: string, token: string) =>
      amb.http().get('/api/templates-documentos/padrao').query({ tipo, lojaId: loja1 }).set(bearer(token));
    expect((await tpl('recibo_receber', soReceber)).status).toBe(200);
    expect((await tpl('recibo_pagar', soReceber)).status).toBe(403);
  });
});

describe('Quitar selecionadas (lote)', () => {
  it('uma parcela já quitada no meio recusa o lote inteiro e é apontada; sem ela, quita as outras pelo saldo', async () => {
    const a = await novaConta('pagar', { parcelas: [{ vencimento: dia(-20), valor: '100,00' }] });
    const b = await novaConta('pagar', { parcelas: [{ vencimento: hoje, valor: '30,00' }] });
    const c = await novaConta('pagar', {
      parcelas: [
        { vencimento: hoje, valor: '40,00' },
        { vencimento: dia(30), valor: '40,00' },
      ],
    });
    const pa = a.parcelas[0]!.id;
    const pb = b.parcelas[0]!.id;
    const pc = c.parcelas[1]!.id;
    await baixarOk('pagar', pb, { valorPago: '30' });
    const recusa = await lote('pagar', [pa, pb, pc]);
    expect(recusa.status).toBe(422);
    expect(codigoErro(recusa.body)).toBe('PARCELA_QUITADA');
    expect(recusa.body.detalhes.parcelaId).toBe(pb);
    expect(recusa.body.mensagem).toContain(`Parcela 1/1 da conta ${b.codigo}`);
    // Nada do lote ficou: a primeira continua em aberto, sem baixa nem movimento.
    expect(await parcela(pa)).toEqual({ situacao: 'em_aberto', valor_pago: '0.00' });
    expect(
      await consultar(emp.nomeBanco, 'select 1 from baixas_financeiras where parcela_id = $1', [pa]),
    ).toHaveLength(0);

    const ok = await lote('pagar', [pc, pa]);
    expect(ok.status, JSON.stringify(ok.body)).toBe(201);
    const r = ok.body as LoteBaixadoResposta;
    expect(r.total).toBe('140.00');
    // Na ordem do pedido, pelo saldo e sem juros (o pagar e o lote não cobram).
    expect(r.baixas.map((x) => [x.parcelaId, x.valorPago, x.juros, x.situacao])).toEqual([
      [pc, '40.00', '0.00', 'quitada'],
      [pa, '100.00', '0.00', 'quitada'],
    ]);
    const { origem } = await umaLinha<{ origem: string }>(
      'select origem from baixas_financeiras where parcela_id = $1',
      [pa],
    );
    expect(origem).toBe('lote');
    // A conta corrente de outra loja aponta a primeira parcela em que não vale.
    const d = await novaConta('pagar');
    const outra = await amb
      .http()
      .post('/api/contas-pagar/baixar-lote')
      .set(bearer(admin))
      .send({ parcelaIds: [d.parcelas[0]!.id], dataPagamento: hoje, contaCorrenteId: caixa2 });
    expect(codigoErro(outra.body)).toBe('CONTA_CORRENTE_OUTRA_LOJA');
    expect(outra.body.detalhes.parcelaId).toBe(d.parcelas[0]!.id);
    // A parcela que não existe também é apontada (404).
    const sumida = uuidv7();
    const nao = await lote('pagar', [d.parcelas[0]!.id, sumida]);
    expect(nao.status).toBe(404);
    expect(nao.body.detalhes.parcelaId).toBe(sumida);
  });

  it('os ids em maiúsculas (um cliente direto da API) baixam como os em minúsculas', async () => {
    const a = await novaConta('pagar', { parcelas: [{ vencimento: hoje, valor: '10,00' }] });
    const b = await novaConta('pagar', { parcelas: [{ vencimento: hoje, valor: '20,00' }] });
    const pa = a.parcelas[0]!.id;
    const pb = b.parcelas[0]!.id;
    const r = await lote('pagar', [pb.toUpperCase(), pa.toUpperCase()]);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect((r.body as LoteBaixadoResposta).baixas.map((x) => [x.parcelaId, x.situacao])).toEqual([
      [pb, 'quitada'],
      [pa, 'quitada'],
    ]);
    // A mesma parcela em maiúsculas e em minúsculas é repetida.
    const c = await novaConta('pagar');
    const pc = c.parcelas[0]!.id;
    const repetida = await lote('pagar', [pc, pc.toUpperCase()]);
    expect(repetida.status).toBe(422);
    expect(Object.keys(repetida.body.campos ?? {}).some((k) => k.startsWith('parcelaIds'))).toBe(true);
  });
});

describe('compensação com o crédito do cliente', () => {
  it('abate a parcela sem dinheiro, confere o saldo do crédito e a pessoa, e o estorno desfaz o par', async () => {
    const cliente = await novaPessoa('Cliente com Crédito');
    const outro = await novaPessoa('Outro Cliente');
    const credito = await creditoDoCliente(cliente, '50.00');
    const creditoAlheio = await creditoDoCliente(outro, '50.00');
    const conta = await novaConta('receber', { pessoaId: cliente });
    const p = conta.parcelas[0]!.id;
    const s = await sugestaoOk('receber', p);
    expect(s.creditos.map((c) => [c.parcelaId, c.saldo])).toEqual([[credito, '50.00']]);
    // Quem não baixa no pagar não vê os créditos nem compensa.
    expect((await sugestaoOk('receber', p, undefined, soReceber)).creditos).toEqual([]);
    const compensar = (corpo: Record<string, unknown>, token = admin) =>
      amb
        .http()
        .post(`/api/contas-receber/parcelas/${p}/compensar`)
        .set(bearer(token))
        .send({ dataPagamento: hoje, creditoParcelaId: credito, ...corpo });
    expect((await compensar({ valor: '10' }, soReceber)).status).toBe(403);

    const r = await compensar({ valor: '30,00' });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const c = r.body as CompensacaoResposta;
    expect(c.baixa).toMatchObject({
      parcelaId: p,
      valorAbatido: '30.00',
      situacao: 'parcial',
      saldo: '70.00',
    });
    expect(c.baixaCredito).toMatchObject({ parcelaId: credito, situacao: 'parcial', saldo: '20.00' });
    const gravadas = await consultar<{
      id: string;
      origem: string;
      conta_corrente_id: string | null;
      compensacao_de_id: string | null;
    }>(
      emp.nomeBanco,
      'select id, origem, conta_corrente_id, compensacao_de_id from baixas_financeiras where id in ($1, $2) order by id',
      [c.baixa.baixaId, c.baixaCredito.baixaId],
    );
    expect(gravadas).toEqual([
      { id: c.baixa.baixaId, origem: 'compensacao', conta_corrente_id: null, compensacao_de_id: null },
      {
        id: c.baixaCredito.baixaId,
        origem: 'compensacao',
        conta_corrente_id: null,
        compensacao_de_id: c.baixa.baixaId,
      },
    ]);
    expect(await movimentosDaBaixa(c.baixa.baixaId)).toEqual([]);
    // No banco (migração 0037): só a baixa de compensação aponta outra, e o vínculo não muda depois de gravado.
    await expect(
      consultar(
        emp.nomeBanco,
        `insert into baixas_financeiras (parcela_id, data_pagamento, valor_pago, conta_corrente_id, origem, compensacao_de_id)
         values ($1, $2, 1, $3, 'manual', $4)`,
        [credito, hoje, caixa1, c.baixa.baixaId],
      ),
    ).rejects.toThrow(/ck_baixas_financeiras_compensacao/);
    await expect(
      consultar(emp.nomeBanco, 'update baixas_financeiras set compensacao_de_id = null where id = $1', [
        c.baixaCredito.baixaId,
      ]),
    ).rejects.toThrow();
    // O crédito tem só R$ 20,00; o de outra pessoa não serve.
    const insuficiente = await compensar({ valor: '30' });
    expect(codigoErro(insuficiente.body)).toBe('CREDITO_INSUFICIENTE');
    expect(insuficiente.body.detalhes.maximo).toBe('20.00');
    const alheio = await compensar({ valor: '10', creditoParcelaId: creditoAlheio });
    expect(alheio.status).toBe(422);
    expect(alheio.body.campos).toHaveProperty('creditoParcelaId');

    // O estorno pelo lado do crédito (a rota do pagar) desfaz as duas baixas.
    const e = await estornar('pagar', c.baixaCredito.baixaId, 'Compensação errada');
    expect(e.status, JSON.stringify(e.body)).toBe(200);
    expect((e.body as EstornoResposta).baixasEstornadas).toEqual([c.baixaCredito.baixaId, c.baixa.baixaId]);
    expect(await parcela(p)).toEqual({ situacao: 'em_aberto', valor_pago: '0.00' });
    expect(await parcela(credito)).toEqual({ situacao: 'em_aberto', valor_pago: '0.00' });
    // Quem estorna só no receber não desfaz a compensação.
    const de2 = await compensar({ valor: '5' });
    expect(de2.status).toBe(201);
    const c2 = de2.body as CompensacaoResposta;
    expect((await estornar('receber', c2.baixa.baixaId, 'Sem a permissão', soReceber)).status).toBe(403);
    // O estorno pelo lado da parcela a receber (o vínculo ao contrário) também desfaz o par.
    const e2 = await estornar('receber', c2.baixa.baixaId, 'Compensação errada');
    expect(e2.status, JSON.stringify(e2.body)).toBe(200);
    expect((e2.body as EstornoResposta).baixasEstornadas).toEqual([
      c2.baixa.baixaId,
      c2.baixaCredito.baixaId,
    ]);
    expect(await parcela(p)).toEqual({ situacao: 'em_aberto', valor_pago: '0.00' });
    expect(await parcela(credito)).toEqual({ situacao: 'em_aberto', valor_pago: '0.00' });
    expect((await sugestaoOk('receber', p)).creditos.map((x) => [x.parcelaId, x.saldo])).toEqual([
      [credito, '50.00'],
    ]);
  });
});

describe('o que a integração gravou', () => {
  it('a baixa automática não se estorna pela tela; a baixa manual na parcela da caderneta, sim', async () => {
    const cliente = await novaPessoa('Cliente da Caderneta');
    const venda = await tx((t) =>
      criarConta(t, gerador(), {
        tipo: 'receber',
        origem: 'venda',
        origemId: uuidv7(),
        origemItem: 'pagamento-1',
        pessoaId: cliente,
        descricao: 'Venda a prazo',
        lojaId: loja1,
        planoContasId: receita,
        dataLancamento: hoje,
        competencia: `${hoje.slice(0, 7)}-01`,
        formaPagamentoId: caderneta,
        parcelas: [
          { vencimento: dia(30), valor: '60.00' },
          { vencimento: dia(60), valor: '60.00' },
        ],
      }),
    );
    const automatica = await tx((t) =>
      baixarParcela(t, gerador(), venda.parcelaIds[0]!, {
        dataPagamento: hoje,
        valorPago: '60.00',
        contaCorrenteId: caixa1,
        origem: 'venda',
      }),
    );
    const recusa = await estornar('receber', automatica.baixaId);
    expect(recusa.status).toBe(422);
    expect(codigoErro(recusa.body)).toBe('ORIGEM_AUTOMATICA');
    const d = await detalhe('receber', venda.id);
    expect(d.parcelas[0]!.baixas[0]!.automatica).toBe(true);

    const manual = await baixarOk('receber', venda.parcelaIds[1]!, { valorPago: '60' });
    expect(manual.situacao).toBe('quitada');
    const credito = () =>
      umaLinha<{ s: string }>(
        "select coalesce((select saldo_aberto::text from saldos_credito_pessoas where pessoa_id = $1), '0.00') as s",
        [cliente],
      );
    expect((await credito()).s).toBe('0.00');
    const e = await estornar('receber', manual.baixaId);
    expect(e.status, JSON.stringify(e.body)).toBe(200);
    // O crédito do cliente volta a contar a parcela em aberto.
    expect((await credito()).s).toBe('60.00');
  });
});
