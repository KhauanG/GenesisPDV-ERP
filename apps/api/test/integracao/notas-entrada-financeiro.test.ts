/**
 * A aba Financeiro da NF-e de fornecedor (Fase 4, F4-B14; ERP 13.4; MD 3.8.2; F4-Q7 = D300 (A); F4-Q8 = D301 (A);
 * README da API › decisão 321), com o S3 em memória e os XMLs inventados (`variarFixtureNfe`). Critério de pronto: "NF-e
 * de fornecedor com duplicatas gera contas a pagar com os vencimentos do XML" (uma conta com três parcelas). Também: a
 * grade que nasce das duplicatas e a editada gravada antes do Movimentar (as duplicatas intactas), a duplicata sem
 * `dVenc` (o Movimentar recusa até a data ser informada, e o estoquista a completa sem `contas_pagar.criar`), a
 * duplicata zerada fora da grade, a nota sem `cobr` (a condição manual), a soma diferente do líquido da fatura e, sem
 * `fat`, do total da nota (a confirmação e a conta com a soma das parcelas), o estorno que cancela as parcelas e o
 * recusado com parcela paga, o "Gerar financeiro" da nota movimentada sem conta (com a repetição e o pedido divergente)
 * e no lugar da conta toda cancelada, a nota movimentada antes do F4-B14 sem nada sozinha, o XML guardado lido fora da
 * trava da empresa e o armazenamento fora do ar, a permissão `contas_pagar.criar` para mexer na aba e as recusas da
 * gravação. No fim o razão refaz as projeções do estoque idênticas (`conferirRazaoDoBanco`): o financeiro não mexe no
 * estoque.
 */
import type { ContaFinanceiraDetalhe, NotaEntradaDetalhe } from '@genesis/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { variarFixtureNfe } from '../fixtures/nfe/gerar.js';
import { CNPJ_LOJA_1, fixtureNfe } from '../fixtures/nfe/fixtures.js';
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
import { iniciarS3Falso, type S3Falso } from './s3-falso.js';

process.env.NFE_IMPORTACOES_POR_MINUTO = '1000';

let amb: Ambiente;
let emp: EmpresaTeste;
let s3: S3Falso | null = null;
let admin: string;
/** Estoquista do seed: importa, movimenta e estorna a NF-e, sem `contas_pagar.criar`. */
let estoquista: string;
let un: string;
let loja: string;
let caixa: string;
let compraMercadorias: string;
let receita: string;
let pix: string;
let ipa: string;
let stout: string;
let sequencia = 0;

const bearer = (tk = admin) => ({ Authorization: `Bearer ${tk}` });
const codigoErro = (body: { codigo?: string; detalhes?: { codigo?: string } }) =>
  body.detalhes?.codigo ?? body.codigo;

/** O XML da fixture 03 (vNF R$ 735,09, três duplicatas de R$ 245,03) com outro número e as trocas do caso. */
function nota03(alteracoes: Omit<Parameters<typeof variarFixtureNfe>[1], 'nNF' | 'cNF' | 'nProt'> = {}) {
  sequencia++;
  const n = String(460000 + sequencia);
  return variarFixtureNfe('03-ipi-industria.xml', {
    nNF: n,
    cNF: `1${n.padStart(7, '0')}`,
    nProt: `1352600${n.padStart(8, '0')}`,
    ...alteracoes,
  }).xml;
}

async function importar(conteudo: string): Promise<string> {
  const r = await amb
    .http()
    .post('/api/notas-entrada/importar')
    .set(bearer())
    .attach('arquivos', Buffer.from(conteudo), 'nota.xml');
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  expect(r.body.resultados[0].situacao, JSON.stringify(r.body)).toBe('importada');
  return r.body.resultados[0].notaId as string;
}

async function nota(id: string): Promise<NotaEntradaDetalhe> {
  const r = await amb.http().get(`/api/notas-entrada/${id}`).set(bearer());
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body as NotaEntradaDetalhe;
}

/** Importa e vincula os dois itens (a nota fica "pronta"). */
async function pronta(conteudo: string): Promise<NotaEntradaDetalhe> {
  const id = await importar(conteudo);
  const d = await nota(id);
  const r = await amb
    .http()
    .put(`/api/notas-entrada/${id}/itens`)
    .set(bearer())
    .send({
      versao: d.versao,
      itens: [
        { id: d.itens[0]!.id, produtoId: ipa, fator: '12', fatorConfirmado: true },
        { id: d.itens[1]!.id, produtoId: stout, fator: '24', fatorConfirmado: true },
      ],
    });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  expect(r.body.status).toBe('pronta');
  return r.body as NotaEntradaDetalhe;
}

const movimentar = (id: string, extra: Record<string, unknown> = {}, token = admin) =>
  amb
    .http()
    .post(`/api/notas-entrada/${id}/movimentar`)
    .set(bearer(token))
    .send({ atualizarPrecoCusto: false, ...extra });

async function movimentarOk(id: string, extra: Record<string, unknown> = {}): Promise<NotaEntradaDetalhe> {
  const r = await movimentar(id, extra);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  expect(r.body.status).toBe('movimentada');
  return r.body as NotaEntradaDetalhe;
}

const estornar = (id: string, motivo = 'Mercadoria devolvida ao fornecedor') =>
  amb.http().post(`/api/notas-entrada/${id}/estornar`).set(bearer()).send({ motivo });

async function gravarFinanceiro(d: NotaEntradaDetalhe, corpo: Record<string, unknown>, token = admin) {
  return amb
    .http()
    .put(`/api/notas-entrada/${d.id}/financeiro`)
    .set(bearer(token))
    .send({ versao: d.versao, ...corpo });
}

const gerarDepois = (id: string, corpo: Record<string, unknown>, token = admin) =>
  amb.http().post(`/api/notas-entrada/${id}/gerar-financeiro`).set(bearer(token)).send(corpo);

async function contaPagar(id: string): Promise<ContaFinanceiraDetalhe> {
  const r = await amb.http().get(`/api/contas-pagar/${id}`).set(bearer());
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body as ContaFinanceiraDetalhe;
}

const contasDaNota = (id: string) =>
  consultar<{ id: string; origem_item: string }>(
    emp.nomeBanco,
    "select id, origem_item from contas_financeiras where origem = 'nota_entrada' and origem_id = $1 and excluido_em is null",
    [id],
  );

const movimentosDa = (id: string) =>
  consultar<{ tipo_movimento: string }>(
    emp.nomeBanco,
    "select tipo_movimento from movimentos_estoque where documento_tipo = 'nota_entrada' and documento_id = $1 order by seq_lancamento",
    [id],
  );

const auditoriasDa = (id: string, acao: string) =>
  consultar<{ descricao: string }>(
    emp.nomeBanco,
    "select descricao from auditoria where entidade = 'notas_entrada' and registro_id = $1 and acao = $2 order by ocorrido_em",
    [id, acao],
  );

const duplicatasGravadas = (id: string) =>
  consultar<{ numero: string | null; vencimento: string | null; valor: string }>(
    emp.nomeBanco,
    `select numero, vencimento::text, valor::text from notas_entrada_duplicatas
      where nota_entrada_id = $1 order by sequencia`,
    [id],
  );

beforeAll(async () => {
  const s3Real = process.env.ARMAZENAMENTO_TESTE_URL;
  if (!s3Real) s3 = await iniciarS3Falso();
  amb = await criarAmbiente({
    env: {
      ARMAZENAMENTO_ENDPOINT: s3Real ?? s3!.url,
      ARMAZENAMENTO_BUCKET: `genesis-teste-financeiro-nfe-${Date.now()}`,
    },
  });
  await amb.servicos.armazenamento.garantirBucket();
  emp = await amb.criarEmpresa();
  admin = await amb.entrar(emp.codigo, 'admin', emp.senha);
  loja = await criarLoja(emp.nomeBanco, 1, 'Loja 1');
  await consultar(emp.nomeBanco, 'update lojas set cnpj = $1 where id = $2', [CNPJ_LOJA_1, loja]);
  const [l] = await consultar<{ estoque_id: string }>(
    emp.nomeBanco,
    'select estoque_id from lojas where id = $1',
    [loja],
  );
  const [cx] = await consultar<{ id: string }>(
    emp.nomeBanco,
    `insert into contas_correntes (descricao, tipo, loja_id, data_saldo, chave_sistema)
       values ('Caixa – Loja 1', 'caixa', $1::uuid, '2020-01-01', 'caixa_loja:' || $1::text) returning id`,
    [loja],
  );
  caixa = cx!.id;
  const umId = async (sql: string) => (await consultar<{ id: string }>(emp.nomeBanco, sql))[0]!.id;
  compraMercadorias = await umId("select id from planos_contas where chave_sistema = 'compra_mercadorias'");
  receita = await umId("select id from planos_contas where chave_sistema = 'vendas_erp'");
  pix = await umId(
    "select id from formas_pagamento where tipo_forma = 'pix' and excluido_em is null order by ordem limit 1",
  );
  un = await umId("select id from unidades_medida where sigla = 'UN'");
  await criarUsuario(emp.nomeBanco, {
    login: 'estoquista',
    perfil: 'estoquista',
    lojas: [loja],
    estoques: [l!.estoque_id],
  });
  estoquista = await amb.entrar(emp.codigo, 'estoquista', SENHA_TESTE);
  const produto = async (nome: string) => {
    const r = await amb
      .http()
      .post('/api/produtos')
      .set(bearer())
      .send({ nome, unidadeId: un, precoVenda: '15', precoCusto: '4' });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    return r.body.id as string;
  };
  ipa = await produto('CERVEJA IPA 600ML');
  stout = await produto('CERVEJA STOUT 355ML');
}, 180_000);

afterAll(async () => {
  await amb?.fechar();
  await s3?.fechar();
});

describe('critério de pronto: as duplicatas viram a conta a pagar com os vencimentos do XML', () => {
  it('a grade nasce das três duplicatas e o Movimentar gera uma conta com três parcelas; o estorno cancela', async () => {
    const d = await pronta(fixtureNfe('03-ipi-industria.xml'));
    expect(d.financeiro).toMatchObject({
      sugerido: true,
      gerar: true,
      planoContasId: compraMercadorias,
      formaPagamentoId: null,
      conta: null,
      faturaLida: true,
      fatura: { numero: '450021', valorOriginal: '735.09', valorDesconto: '0.00', valorLiquido: '735.09' },
      referencia: { valor: '735.09', origem: 'fatura' },
      // A emissão (22/10/2026 no fuso da loja) + 30 dias.
      vencimentoSugerido: '2026-11-21',
    });
    expect(d.financeiro.parcelas).toEqual([
      { numero: 1, vencimento: '2026-11-21', valor: '245.03', codigoBarrasPix: null, documento: '001' },
      { numero: 2, vencimento: '2026-12-21', valor: '245.03', codigoBarrasPix: null, documento: '002' },
      { numero: 3, vencimento: '2027-01-20', valor: '245.03', codigoBarrasPix: null, documento: '003' },
    ]);

    const m = await movimentarOk(d.id);
    expect(m.financeiro).toMatchObject({ sugerido: false, gerar: true });
    expect(m.financeiro.conta).not.toBeNull();
    const conta = await contaPagar(m.financeiro.conta!.id);
    expect(conta).toMatchObject({
      tipo: 'pagar',
      origem: 'nota_entrada',
      origemId: d.id,
      pessoaId: d.fornecedorId,
      lojaId: loja,
      planoContasId: compraMercadorias,
      documento: '450021',
      descricao: 'NF-e Nº 450021',
      dataLancamento: '2026-10-22',
      competencia: '2026-10-01',
      valorTotal: '735.09',
    });
    expect(conta.parcelas.map((p) => [p.numero, p.vencimento, p.valor, p.situacao, p.observacao])).toEqual([
      [1, '2026-11-21', '245.03', 'em_aberto', 'Duplicata 001'],
      [2, '2026-12-21', '245.03', 'em_aberto', 'Duplicata 002'],
      [3, '2027-01-20', '245.03', 'em_aberto', 'Duplicata 003'],
    ]);
    // Uma conta por nota (`origem_item` vazio); o bloco usado fica gravado na nota, com a conta.
    expect(await contasDaNota(d.id)).toEqual([{ id: conta.id, origem_item: '' }]);
    const [gravada] = await consultar<{ gerar_financeiro: boolean; n: number; conta_financeira_id: string }>(
      emp.nomeBanco,
      `select gerar_financeiro, jsonb_array_length(financeiro_parcelas) as n, conta_financeira_id
         from notas_entrada where id = $1`,
      [d.id],
    );
    expect(gravada).toEqual({ gerar_financeiro: true, n: 3, conta_financeira_id: conta.id });
    const [audMov] = await auditoriasDa(d.id, 'movimentar');
    expect(audMov!.descricao).toMatch(new RegExp(`conta a pagar ${conta.codigo} gerada`));

    // O movimentar repetido não gera uma segunda conta.
    const repetido = await movimentarOk(d.id);
    expect(repetido.financeiro.conta?.id).toBe(conta.id);
    expect(await contasDaNota(d.id)).toHaveLength(1);

    const e = await estornar(d.id);
    expect(e.status, JSON.stringify(e.body)).toBe(200);
    expect((await contaPagar(conta.id)).parcelas.map((p) => p.situacao)).toEqual([
      'cancelada',
      'cancelada',
      'cancelada',
    ]);
    const [motivo] = await consultar<{ motivo_cancelamento: string }>(
      emp.nomeBanco,
      'select motivo_cancelamento from parcelas_financeiras where conta_id = $1 order by numero limit 1',
      [conta.id],
    );
    expect(motivo!.motivo_cancelamento).toBe('Estorno da NF-e Nº 450021: Mercadoria devolvida ao fornecedor');
    const [audEst] = await auditoriasDa(d.id, 'estornar');
    expect(audEst!.descricao).toMatch(/3 parcela\(s\) da conta a pagar cancelada\(s\)/);
  });
});

describe('a aba Financeiro antes do Movimentar', () => {
  it('a grade editada é gravada e usada no Movimentar; as duplicatas do XML ficam intactas', async () => {
    const d = await pronta(nota03());
    const corpo = {
      gerar: true,
      formaPagamentoId: pix,
      parcelas: [
        {
          vencimento: '2026-11-30',
          valor: '490,06',
          documento: '001',
          codigoBarrasPix: '23790001000000000000000000000000000000000001',
        },
        { vencimento: '2027-01-20', valor: '245.03', documento: '003' },
      ],
    };
    // Mexer na grade pede `contas_pagar.criar`; mandar o mesmo bloco de volta, não.
    const semPermissao = await gravarFinanceiro(d, corpo, estoquista);
    expect(semPermissao.status, JSON.stringify(semPermissao.body)).toBe(403);
    expect(semPermissao.body.campos).toHaveProperty('financeiro');
    const r = await gravarFinanceiro(d, corpo);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const g = r.body as NotaEntradaDetalhe;
    expect(g.financeiro).toMatchObject({ sugerido: false, gerar: true, formaPagamentoId: pix });
    expect(g.financeiro.parcelas.map((p) => [p.vencimento, p.valor, p.documento])).toEqual([
      ['2026-11-30', '490.06', '001'],
      ['2027-01-20', '245.03', '003'],
    ]);
    expect(g.duplicatas.map((x) => x.valor)).toEqual(['245.03', '245.03', '245.03']);
    const mesmo = await gravarFinanceiro(
      g,
      {
        gerar: true,
        planoContasId: g.financeiro.planoContasId,
        formaPagamentoId: pix,
        parcelas: g.financeiro.parcelas.map((p) => ({
          vencimento: p.vencimento,
          valor: p.valor,
          documento: p.documento,
          codigoBarrasPix: p.codigoBarrasPix,
        })),
      },
      estoquista,
    );
    expect(mesmo.status, JSON.stringify(mesmo.body)).toBe(200);
    // Uma auditoria só: o bloco igual de volta não grava nada.
    const auds = (await auditoriasDa(d.id, 'editar')).filter((a) => a.descricao.startsWith('Financeiro'));
    expect(auds.map((a) => a.descricao)).toEqual([
      expect.stringMatching(/^Financeiro da NF-e Nº \d+ gravado: 2 parcela\(s\)/),
    ]);

    const m = await movimentarOk(d.id);
    const conta = await contaPagar(m.financeiro.conta!.id);
    expect(conta).toMatchObject({ formaPagamentoId: pix, valorTotal: '735.09' });
    expect(conta.parcelas.map((p) => [p.vencimento, p.valor])).toEqual([
      ['2026-11-30', '490.06'],
      ['2027-01-20', '245.03'],
    ]);
    expect(conta.parcelas[0]!.codigoBarrasPix).toBe('23790001000000000000000000000000000000000001');
    // Os vencimentos do XML (a grade trocou o da 1ª para 30/11): a cópia não muda.
    expect(await duplicatasGravadas(d.id)).toEqual([
      { numero: '001', vencimento: '2026-11-21', valor: '245.03' },
      { numero: '002', vencimento: '2026-12-21', valor: '245.03' },
      { numero: '003', vencimento: '2027-01-20', valor: '245.03' },
    ]);
  });

  it('a duplicata sem dVenc: a grade a mostra sem data e o Movimentar recusa até ela ser informada', async () => {
    const d = await pronta(
      nota03({
        dup: [
          ['001', '2026-11-21', '0'],
          ['002', null, '0'],
        ],
      }),
    );
    expect(d.financeiro.parcelas.map((p) => p.vencimento)).toEqual(['2026-11-21', null]);
    const recusa = await movimentar(d.id);
    expect(recusa.status, JSON.stringify(recusa.body)).toBe(422);
    expect(codigoErro(recusa.body)).toBe('PARCELA_SEM_VENCIMENTO');
    expect(recusa.body.mensagem).toMatch(/Informe o vencimento da parcela 2/);
    expect(await movimentosDa(d.id)).toEqual([]);
    expect(await contasDaNota(d.id)).toEqual([]);

    // O estoquista (sem `contas_pagar.criar`) completa a data que falta (D301 (A): ele confere o boleto), mas não
    // mexe no resto da grade nem desmarca.
    const parcelas = (vencimento: string, valor?: string) =>
      d.financeiro.parcelas.map((p) => ({
        vencimento: p.vencimento ?? vencimento,
        valor: p.vencimento ? p.valor : (valor ?? p.valor),
        documento: p.documento,
      }));
    const comValor = await gravarFinanceiro(
      d,
      { gerar: true, parcelas: parcelas('2026-12-05', '1.00') },
      estoquista,
    );
    expect(comValor.status, JSON.stringify(comValor.body)).toBe(403);
    const desmarcado = await gravarFinanceiro(d, { gerar: false }, estoquista);
    expect(desmarcado.status, JSON.stringify(desmarcado.body)).toBe(403);
    const r = await gravarFinanceiro(d, { gerar: true, parcelas: parcelas('2026-12-05') }, estoquista);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect((r.body as NotaEntradaDetalhe).financeiro.parcelas.map((p) => p.vencimento)).toEqual([
      '2026-11-21',
      '2026-12-05',
    ]);
    // Com a data, quem faz a entrada movimenta (o bloco em vigor, sem pedir a permissão de novo).
    const mov = await movimentar(d.id, {}, estoquista);
    expect(mov.status, JSON.stringify(mov.body)).toBe(200);
    const m = mov.body as NotaEntradaDetalhe;
    const conta = await contaPagar(m.financeiro.conta!.id);
    expect(conta.parcelas.map((p) => [p.vencimento, p.valor])).toEqual([
      ['2026-11-21', '367.54'],
      ['2026-12-05', '367.55'],
    ]);
  });

  it('a duplicata de valor zero não vira parcela: o Movimentar com a grade sugerida gera a conta sem ela', async () => {
    // A 002 com R$ 0,00 (o XML aceita); a 001 fica com o vNF inteiro.
    const d = await pronta(
      nota03({
        dup: [
          ['001', '2026-11-21', '0'],
          ['002', '2026-12-21', '0.00'],
        ],
      }),
    );
    expect(d.duplicatas.map((x) => x.valor)).toEqual(['735.09', '0.00']);
    expect(d.financeiro).toMatchObject({ sugerido: true, gerar: true });
    expect(d.financeiro.parcelas.map((p) => [p.documento, p.vencimento, p.valor])).toEqual([
      ['001', '2026-11-21', '735.09'],
    ]);
    const m = await movimentarOk(d.id);
    const conta = await contaPagar(m.financeiro.conta!.id);
    expect(conta.parcelas.map((p) => [p.vencimento, p.valor, p.observacao])).toEqual([
      ['2026-11-21', '735.09', 'Duplicata 001'],
    ]);
  });

  it('a nota sem cobrança não gera nada sozinha; a condição manual (F4-B13) gera', async () => {
    const semNada = await pronta(nota03({ dup: [] }));
    expect(semNada.duplicatas).toEqual([]);
    expect(semNada.financeiro).toMatchObject({
      sugerido: true,
      gerar: false,
      parcelas: [],
      fatura: null,
      referencia: { valor: '735.09', origem: 'nota' },
    });
    const m = await movimentarOk(semNada.id);
    expect(m.financeiro).toMatchObject({ gerar: false, conta: null });
    expect(await contasDaNota(semNada.id)).toEqual([]);

    const manual = await pronta(nota03({ dup: [] }));
    const r = await gravarFinanceiro(manual, {
      gerar: true,
      parcelas: [
        { vencimento: '2026-11-21', valor: '367.55' },
        { vencimento: '2026-12-21', valor: '367.54' },
      ],
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const mm = await movimentarOk(manual.id);
    const conta = await contaPagar(mm.financeiro.conta!.id);
    expect(conta.valorTotal).toBe('735.09');
    expect(conta.parcelas.map((p) => p.observacao)).toEqual([null, null]);
  });
});

describe('a soma das parcelas (F4-Q8 = D301 (A))', () => {
  it('diferente do líquido da fatura: o Movimentar pergunta e, confirmado, a conta fica com a soma', async () => {
    // A fatura com desconto: o líquido é R$ 700,00, e as duplicatas somam o vNF (R$ 735,09).
    const d = await pronta(nota03({ fat: { vOrig: '735.09', vDesc: '35.09', vLiq: '700.00' } }));
    expect(d.financeiro.referencia).toMatchObject({ valor: '700.00', origem: 'fatura' });
    const pergunta = await movimentar(d.id);
    expect(pergunta.status, JSON.stringify(pergunta.body)).toBe(422);
    expect(codigoErro(pergunta.body)).toBe('SOMA_PARCELAS_DIVERGENTE');
    expect(pergunta.body.detalhes).toMatchObject({
      soma: '735.09',
      referencia: '700.00',
      origem_referencia: 'fatura',
      diferenca: '-35.09',
    });
    expect(pergunta.body.campos).toHaveProperty('confirmarDivergencia');
    expect(pergunta.body.mensagem).toMatch(/diferente do líquido da fatura.*sobram/);
    expect(await movimentosDa(d.id)).toEqual([]);

    const m = await movimentarOk(d.id, { confirmarDivergencia: true });
    expect((await contaPagar(m.financeiro.conta!.id)).valorTotal).toBe('735.09');
    const [aud] = await auditoriasDa(d.id, 'movimentar');
    expect(aud!.descricao).toMatch(/diferente do líquido da fatura \(R\$\s?700,00\), confirmada/);
  });

  it('igual ao líquido da fatura com desconto: não pergunta', async () => {
    const d = await pronta(
      nota03({
        dup: [
          ['001', '2026-11-21', '350.00'],
          ['002', '2026-12-21', '350.00'],
        ],
        fat: { vOrig: '735.09', vDesc: '35.09', vLiq: '700.00' },
      }),
    );
    const m = await movimentarOk(d.id);
    expect((await contaPagar(m.financeiro.conta!.id)).valorTotal).toBe('700.00');
  });

  it('sem a fatura, confere com o total da nota', async () => {
    const d = await pronta(nota03({ fat: null, dup: [['001', '2026-11-21', '300.00']] }));
    expect(d.financeiro).toMatchObject({ fatura: null, referencia: { valor: '735.09', origem: 'nota' } });
    const pergunta = await movimentar(d.id);
    expect(pergunta.status, JSON.stringify(pergunta.body)).toBe(422);
    expect(codigoErro(pergunta.body)).toBe('SOMA_PARCELAS_DIVERGENTE');
    expect(pergunta.body.detalhes).toMatchObject({ origem_referencia: 'nota', diferenca: '435.09' });
    expect(pergunta.body.mensagem).toMatch(/diferente do total da nota.*faltam/);
    const m = await movimentarOk(d.id, { confirmarDivergencia: true });
    expect((await contaPagar(m.financeiro.conta!.id)).valorTotal).toBe('300.00');
  });
});

describe('o estorno com a conta paga', () => {
  it('recusa com parcela paga ("estorne a baixa antes") sem estornar o estoque', async () => {
    const d = await pronta(nota03());
    const m = await movimentarOk(d.id);
    const conta = await contaPagar(m.financeiro.conta!.id);
    const baixa = await amb
      .http()
      .post(`/api/contas-pagar/parcelas/${conta.parcelas[0]!.id}/baixar`)
      .set(bearer())
      .send({ dataPagamento: '2026-11-21', contaCorrenteId: caixa, valorPago: '245.03' });
    expect(baixa.status, JSON.stringify(baixa.body)).toBe(201);
    const recusa = await estornar(d.id);
    expect(recusa.status, JSON.stringify(recusa.body)).toBe(422);
    expect(codigoErro(recusa.body)).toBe('FINANCEIRO_COM_BAIXA');
    expect(recusa.body.mensagem).toMatch(/da NF-e Nº \d+ tem parcela paga: estorne a baixa antes/);
    expect((await movimentosDa(d.id)).map((x) => x.tipo_movimento)).toEqual(['RECEB_NFE', 'RECEB_NFE']);
  });
});

describe('"Gerar financeiro" da nota já movimentada (F4-Q7 = D300 (A))', () => {
  it('a nota movimentada sem conta gera depois, com a repetição idempotente e o pedido divergente recusado', async () => {
    const d = await pronta(nota03());
    // Desmarcada na aba: movimenta sem conta (a lista vazia gravada, a grade não nasce mais das duplicatas).
    const r = await gravarFinanceiro(d, { gerar: false });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.financeiro).toMatchObject({ sugerido: false, gerar: false, parcelas: [] });
    const aberta = await gerarDepois(d.id, { parcelas: [{ vencimento: '2026-11-21', valor: '735.09' }] });
    expect(aberta.status, JSON.stringify(aberta.body)).toBe(422);
    expect(aberta.body.mensagem).toMatch(/ainda não foi movimentada/);
    const m = await movimentarOk(d.id);
    expect(m.financeiro).toMatchObject({ gerar: false, conta: null });

    const corpo = {
      parcelas: m.duplicatas.map((x) => ({ vencimento: x.vencimento, valor: x.valor, documento: x.numero })),
    };
    expect((await gerarDepois(d.id, corpo, estoquista)).status).toBe(403);
    const g = await gerarDepois(d.id, corpo);
    expect(g.status, JSON.stringify(g.body)).toBe(200);
    const contaId = (g.body as NotaEntradaDetalhe).financeiro.conta!.id;
    const conta = await contaPagar(contaId);
    expect(conta.parcelas.map((p) => p.observacao)).toEqual([
      'Duplicata 001',
      'Duplicata 002',
      'Duplicata 003',
    ]);
    const repetido = await gerarDepois(d.id, corpo);
    expect(repetido.status, JSON.stringify(repetido.body)).toBe(200);
    expect(repetido.body.financeiro.conta.id).toBe(contaId);
    const outro = await gerarDepois(d.id, { parcelas: [{ vencimento: '2026-11-21', valor: '735.09' }] });
    expect(outro.status, JSON.stringify(outro.body)).toBe(409);
    expect(codigoErro(outro.body)).toBe('FINANCEIRO_DIVERGENTE');
    expect(await contasDaNota(d.id)).toHaveLength(1);
    const [aud] = await auditoriasDa(d.id, 'editar').then((l) => l.slice(-1));
    expect(aud!.descricao).toMatch(/conta a pagar \d+ gerada depois de movimentada \(3 parcela\(s\)\)/);
  });

  it('a soma diferente também pergunta no "Gerar financeiro", e a nota de antes do F4-B14 não ganha nada sozinha', async () => {
    const d = await pronta(nota03());
    await gravarFinanceiro(d, { gerar: false });
    await movimentarOk(d.id);
    // Como a nota movimentada antes do F4-B14: nada gravado na aba.
    await consultar(
      emp.nomeBanco,
      'update notas_entrada set gerar_financeiro = false, financeiro_parcelas = null where id = $1',
      [d.id],
    );
    const antiga = await nota(d.id);
    expect(antiga.financeiro).toMatchObject({ sugerido: false, gerar: false, parcelas: [], conta: null });
    const corpo = { parcelas: [{ vencimento: '2026-11-21', valor: '700.00' }] };
    const pergunta = await gerarDepois(d.id, corpo);
    expect(pergunta.status, JSON.stringify(pergunta.body)).toBe(422);
    expect(codigoErro(pergunta.body)).toBe('SOMA_PARCELAS_DIVERGENTE');
    const g = await gerarDepois(d.id, { ...corpo, confirmarDivergencia: true });
    expect(g.status, JSON.stringify(g.body)).toBe(200);
    expect((await contaPagar(g.body.financeiro.conta.id)).valorTotal).toBe('700.00');
    const [aud] = await auditoriasDa(d.id, 'editar').then((l) => l.slice(-1));
    expect(aud!.descricao).toMatch(/confirmada/);
  });
});

describe('a conta toda cancelada à mão em Contas a pagar (o "Gerar financeiro" da NF-e)', () => {
  it('a cancelada é excluída e a nova toma o lugar, com a auditoria', async () => {
    const d = await pronta(nota03());
    const m = await movimentarOk(d.id);
    const antiga = await contaPagar(m.financeiro.conta!.id);
    const cancelar = (parcelaId: string) =>
      amb
        .http()
        .post(`/api/contas-pagar/${antiga.id}/parcelas/${parcelaId}/cancelar`)
        .set(bearer())
        .send({ motivo: 'Duplicatas renegociadas com o fornecedor' });
    const outra = { parcelas: [{ vencimento: '2026-12-10', valor: '735.09', documento: 'UNICA' }] };
    // Com uma parcela cancelada a conta segue de pé: o pedido diferente é 409.
    expect((await cancelar(antiga.parcelas[0]!.id)).status).toBe(200);
    const parcial = await gerarDepois(d.id, outra);
    expect(parcial.status, JSON.stringify(parcial.body)).toBe(409);
    expect(codigoErro(parcial.body)).toBe('FINANCEIRO_DIVERGENTE');
    for (const x of antiga.parcelas.slice(1)) expect((await cancelar(x.id)).status).toBe(200);
    expect((await nota(d.id)).financeiro.conta).toEqual({
      id: antiga.id,
      codigo: antiga.codigo,
      cancelada: true,
    });
    expect((await gerarDepois(d.id, outra, estoquista)).status).toBe(403);

    const g = await gerarDepois(d.id, outra);
    expect(g.status, JSON.stringify(g.body)).toBe(200);
    const nova = (g.body as NotaEntradaDetalhe).financeiro;
    expect(nova.conta).toMatchObject({ cancelada: false });
    expect(nova.conta!.id).not.toBe(antiga.id);
    expect(nova.parcelas.map((p) => [p.vencimento, p.valor, p.documento])).toEqual([
      ['2026-12-10', '735.09', 'UNICA'],
    ]);
    // Uma conta só da nota (a cancelada saiu, exclusão lógica) e a coluna aponta a nova.
    expect(await contasDaNota(d.id)).toEqual([{ id: nova.conta!.id, origem_item: '' }]);
    expect((await amb.http().get(`/api/contas-pagar/${antiga.id}`).set(bearer())).status).toBe(404);
    const [coluna] = await consultar<{ conta_financeira_id: string }>(
      emp.nomeBanco,
      'select conta_financeira_id from notas_entrada where id = $1',
      [d.id],
    );
    expect(coluna!.conta_financeira_id).toBe(nova.conta!.id);
    const [aud] = await auditoriasDa(d.id, 'editar').then((l) => l.slice(-1));
    expect(aud!.descricao).toMatch(
      /conta a pagar \d+ gerada depois de movimentada \(1 parcela\(s\)\), no lugar da conta toda cancelada/,
    );
    const conta = await contaPagar(nova.conta!.id);
    expect(conta.parcelas.map((p) => [p.situacao, p.observacao])).toEqual([['em_aberto', 'Duplicata UNICA']]);
    // A repetição devolve a mesma nova.
    const repetido = await gerarDepois(d.id, outra);
    expect(repetido.status, JSON.stringify(repetido.body)).toBe(200);
    expect((repetido.body as NotaEntradaDetalhe).financeiro.conta?.id).toBe(nova.conta!.id);
  });
});

describe('o XML guardado e a trava da empresa', () => {
  it('a fatura é lida antes da transação: nenhuma trava 7300001 presa durante a leitura', async () => {
    const d = await pronta(nota03());
    const armazenamento = amb.servicos.armazenamento;
    const original = armazenamento.ler.bind(armazenamento);
    const travasNaLeitura: number[] = [];
    armazenamento.ler = async (chave: string) => {
      const [{ n }] = (await consultar<{ n: number }>(
        emp.nomeBanco,
        `select count(*)::int as n from pg_locks
          where locktype = 'advisory' and objid = 7300001 and granted
            and database = (select oid from pg_database where datname = current_database())`,
      )) as [{ n: number }];
      travasNaLeitura.push(n);
      return original(chave);
    };
    try {
      const m = await movimentarOk(d.id);
      expect(m.financeiro.conta).not.toBeNull();
    } finally {
      armazenamento.ler = original;
    }
    // O detalhe depois do Movimentar também lê (fora de transação); a leitura do Movimentar foi uma delas.
    expect(travasNaLeitura.length).toBeGreaterThanOrEqual(1);
    expect(
      travasNaLeitura.every((n) => n === 0),
      JSON.stringify(travasNaLeitura),
    ).toBe(true);
  });

  it('o armazenamento fora do ar: o detalhe abre pelo total da nota, e o Movimentar recusa sem lançar nada', async () => {
    const d = await pronta(nota03({ fat: { vOrig: '735.09', vDesc: '35.09', vLiq: '700.00' } }));
    const armazenamento = amb.servicos.armazenamento;
    const original = armazenamento.ler.bind(armazenamento);
    armazenamento.ler = () => Promise.reject(new Error('armazenamento fora do ar (teste)'));
    try {
      const fora = await nota(d.id);
      expect(fora.financeiro).toMatchObject({
        faturaLida: false,
        fatura: null,
        referencia: { valor: '735.09', origem: 'nota' },
      });
      const recusa = await movimentar(d.id);
      expect(recusa.status, JSON.stringify(recusa.body)).toBe(503);
      expect(codigoErro(recusa.body)).toBe('XML_INDISPONIVEL');
      expect(recusa.body.mensagem).toMatch(/XML guardado da NF-e não pôde ser lido/);
      expect(await movimentosDa(d.id)).toEqual([]);
      expect(await contasDaNota(d.id)).toEqual([]);
      expect((await nota(d.id)).status).toBe('pronta');
    } finally {
      armazenamento.ler = original;
    }
    // De volta, a referência é a fatura (R$ 700,00) e o Movimentar pergunta a soma, como sempre.
    expect((await nota(d.id)).financeiro).toMatchObject({
      faturaLida: true,
      referencia: { valor: '700.00', origem: 'fatura' },
    });
    const pergunta = await movimentar(d.id);
    expect(codigoErro(pergunta.body)).toBe('SOMA_PARCELAS_DIVERGENTE');
  });
});

describe('as recusas da gravação da aba', () => {
  it('plano que não é de despesa, nota movimentada ou ignorada e mais de 120 parcelas', async () => {
    const d = await pronta(nota03());
    const receitaRecusada = await gravarFinanceiro(d, {
      gerar: true,
      planoContasId: receita,
      parcelas: [{ vencimento: '2026-11-21', valor: '735.09' }],
    });
    expect(receitaRecusada.status, JSON.stringify(receitaRecusada.body)).toBe(422);
    expect(receitaRecusada.body.campos).toHaveProperty(['financeiro.planoContasId']);
    const muitas = await gravarFinanceiro(d, {
      gerar: true,
      parcelas: Array.from({ length: 121 }, () => ({ vencimento: '2026-11-21', valor: '1' })),
    });
    expect(muitas.status, JSON.stringify(muitas.body)).toBe(422);
    // Marcado sem parcela nenhuma: recusado na gravação (não no Movimentar, com o código de outro motivo).
    const vazia = await gravarFinanceiro(d, { gerar: true, parcelas: [] });
    expect(vazia.status, JSON.stringify(vazia.body)).toBe(422);
    expect(vazia.body.campos).toHaveProperty('parcelas');
    expect((await nota(d.id)).financeiro).toMatchObject({ sugerido: true, gerar: true });
    const ign = await amb
      .http()
      .post(`/api/notas-entrada/${d.id}/ignorar`)
      .set(bearer())
      .send({ versao: d.versao, motivo: 'Nota em duplicidade' });
    expect(ign.status, JSON.stringify(ign.body)).toBe(200);
    const ignorada = await gravarFinanceiro(ign.body as NotaEntradaDetalhe, { gerar: false });
    expect(ignorada.status).toBe(422);
    expect(ignorada.body.mensagem).toMatch(/reabra a nota/);

    const outra = await pronta(nota03());
    const m = await movimentarOk(outra.id);
    const movimentada = await gravarFinanceiro(m, { gerar: false });
    expect(movimentada.status).toBe(422);
    expect(movimentada.body.mensagem).toMatch(/Gerar financeiro/);
  });
});

describe('o estoque não muda pelo financeiro', () => {
  it('o razão refaz as projeções idênticas (db:recalcular-saldos)', async () => {
    await conferirRazaoDoBanco(emp.nomeBanco);
  });
});
