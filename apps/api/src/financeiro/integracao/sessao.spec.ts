import { describe, expect, it } from 'vitest';
import {
  financeiroDaSessao,
  itemContaSessao,
  lerItemContaSessao,
  type ContaEsperadaDaSessao,
  type ContextoFinanceiroSessao,
  type FinanceiroDaSessao,
  type PagamentoDaSessao,
  type SessaoDoFinanceiro,
} from './sessao.js';
import type { FormaDoFinanceiro } from './venda.js';

// Os vetores do gerador puro da consolidação por sessão (F4-B16; plano da Fase 4 › F4-B16). Ids inventados.
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const SESSAO = id(1);
const LOJA = id(2);
const CAIXA_LOJA = id(10);
const CONTA_BANCO = id(11);
const CONTA_ADQUIRENTE = id(12);
const PLANO_VENDAS = id(20);
const PLANO_GORJETAS = id(22);
const FORMAS = {
  dinheiro: id(100),
  pix: id(101),
  debito: id(102),
  va: id(104),
  vale: id(108),
  consumo: id(109),
  cheque: id(110),
};

const sessao: SessaoDoFinanceiro = {
  id: SESSAO,
  lojaId: LOJA,
  lojaCodigo: 1,
  numeroCaixa: 2,
  diaOperacional: '2027-01-31',
};
const plano = (pid: string, ativo = true) => ({ id: pid, ativo, analitica: true });
const conta = (cid: string, ativa = true) => ({ id: cid, ativa });
const forma = (
  fid: string,
  tipoForma: string,
  extra: Partial<FormaDoFinanceiro> = {},
): FormaDoFinanceiro => ({
  id: fid,
  tipoForma,
  aPrazo: false,
  creditoFuncionario: false,
  eBoleto: false,
  diasRecebimento: 0,
  contaCorrente: conta(CONTA_BANCO),
  plano: plano(PLANO_VENDAS),
  ...extra,
});
const cadastro = (...lista: FormaDoFinanceiro[]) => new Map(lista.map((f) => [f.id, f]));
const TODAS = cadastro(
  forma(FORMAS.dinheiro, 'dinheiro', { contaCorrente: null }),
  forma(FORMAS.pix, 'pix'),
  forma(FORMAS.debito, 'cartao_debito', { diasRecebimento: 1, contaCorrente: conta(CONTA_ADQUIRENTE) }),
  forma(FORMAS.va, 'vale_alimentacao', { diasRecebimento: 15, contaCorrente: conta(CONTA_ADQUIRENTE) }),
  forma(FORMAS.vale, 'vale', { contaCorrente: null }),
  forma(FORMAS.consumo, 'consumo_interno', { contaCorrente: null }),
  forma(FORMAS.cheque, 'cheque'),
);
const TIPO = Object.fromEntries([...TODAS].map(([k, f]) => [k, f.tipoForma]));

let seq = 0;
const pagamento = (
  formaId: string,
  valor: string,
  extra: Partial<PagamentoDaSessao> = {},
): PagamentoDaSessao => {
  seq += 1;
  const tipoForma = TIPO[formaId]!;
  return {
    id: id(1000 + seq),
    vendaId: id(5000 + seq),
    vendaStatus: 'finalizada',
    formaPagamentoId: formaId,
    descricaoForma: tipoForma === 'dinheiro' ? 'Dinheiro' : tipoForma.toUpperCase(),
    tipoForma,
    valor,
    troco: '0.00',
    valorTaxaServico: '0.00',
    status: 'aprovado',
    lancaQuitada: ['dinheiro', 'pix'].includes(tipoForma),
    ...extra,
  };
};
const contexto = (extra: Partial<ContextoFinanceiroSessao> = {}): ContextoFinanceiroSessao => ({
  caixaLoja: conta(CAIXA_LOJA),
  planoGorjetas: plano(PLANO_GORJETAS),
  pagamentosTransferidos: new Set(),
  contasGravadas: [],
  ...extra,
});
const gerar = (
  pagamentos: PagamentoDaSessao[],
  extra: Partial<ContextoFinanceiroSessao> = {},
  formas = TODAS,
) => financeiroDaSessao(sessao, pagamentos, formas, contexto(extra));
function contas(r: FinanceiroDaSessao): ContaEsperadaDaSessao[] {
  if (r.situacao !== 'lancar') throw new Error(`esperava lançar: ${JSON.stringify(r.pendencias)}`);
  return r.contas;
}
function pendencias(r: FinanceiroDaSessao) {
  if (r.situacao !== 'pendente') throw new Error('esperava pendência');
  return r.pendencias;
}
const resumo = (cs: ContaEsperadaDaSessao[]) =>
  cs.map((c) => ({ item: c.conta.origemItem, tipo: c.conta.tipo, valor: c.conta.parcelas[0]!.valor }));

describe('itemContaSessao e lerItemContaSessao', () => {
  it('ida e volta das três partes, e o item estranho não é lido', () => {
    for (const parte of ['forma', 'gorjeta', 'troco'] as const) {
      const item = itemContaSessao(parte, FORMAS.pix.toUpperCase(), 3);
      expect(lerItemContaSessao(item)).toEqual({ parte, formaId: FORMAS.pix, sequencia: 3 });
    }
    expect(itemContaSessao('forma', FORMAS.pix, 1)).toBe(`${FORMAS.pix}:1`);
    expect(lerItemContaSessao('qualquer')).toBeNull();
    expect(lerItemContaSessao(`outra:${FORMAS.pix}:1`)).toBeNull();
    expect(lerItemContaSessao(`${FORMAS.pix}:0`)).toBeNull();
    expect(lerItemContaSessao(`troco:${FORMAS.pix}:1:x`)).toBeNull();
  });
});

describe('financeiroDaSessao: uma conta por forma', () => {
  it('soma o dinheiro e o PIX das vendas; o cartão (a receber) não entra', () => {
    const cs = contas(
      gerar([
        pagamento(FORMAS.dinheiro, '30.00'),
        pagamento(FORMAS.dinheiro, '12.50'),
        pagamento(FORMAS.pix, '20.00'),
        pagamento(FORMAS.debito, '55.00'),
      ]),
    );
    expect(resumo(cs)).toEqual([
      { item: `${FORMAS.dinheiro}:1`, tipo: 'receber', valor: '42.50' },
      { item: `${FORMAS.pix}:1`, tipo: 'receber', valor: '20.00' },
    ]);
    const dinheiro = cs[0]!;
    expect(dinheiro.conta).toMatchObject({
      origem: 'sessao_caixa',
      origemId: SESSAO,
      pessoaId: null,
      documento: 'L01-C02 2027-01-31',
      descricao: 'Dinheiro – caixa 02 – 31/01',
      contaCorrentePrevistaId: CAIXA_LOJA,
      planoContasId: PLANO_VENDAS,
      dataLancamento: '2027-01-31',
      competencia: '2027-01-01',
    });
    expect(dinheiro.baixa).toMatchObject({
      dataPagamento: '2027-01-31',
      valorPago: '42.50',
      contaCorrenteId: CAIXA_LOJA,
      origem: 'fechamento',
    });
    expect(cs[1]!.baixa.contaCorrenteId).toBe(CONTA_BANCO);
  });

  it('a gorjeta vai numa segunda conta no plano "Gorjetas a repassar"', () => {
    const cs = contas(gerar([pagamento(FORMAS.pix, '110.00', { valorTaxaServico: '10.00' })]));
    expect(resumo(cs)).toEqual([
      { item: `${FORMAS.pix}:1`, tipo: 'receber', valor: '100.00' },
      { item: `gorjeta:${FORMAS.pix}:1`, tipo: 'receber', valor: '10.00' },
    ]);
    expect(cs[1]!.conta.planoContasId).toBe(PLANO_GORJETAS);
    expect(cs[1]!.conta.descricao).toBe('Gorjeta – PIX – caixa 02 – 31/01');
  });

  it('a venda cancelada conta (o estorno é outro documento); o pagamento refeito, o vale e a baixa interna não', () => {
    const refeito = pagamento(FORMAS.pix, '9.00', { status: 'estornado', vendaStatus: 'cancelada' });
    const cs = contas(
      gerar(
        [
          pagamento(FORMAS.dinheiro, '10.00', { status: 'estornado', vendaStatus: 'cancelada' }),
          pagamento(FORMAS.dinheiro, '5.00'),
          pagamento(FORMAS.dinheiro, '7.00', { status: 'recusado' }),
          refeito,
          pagamento(FORMAS.vale, '4.00', { lancaQuitada: true }),
          pagamento(FORMAS.consumo, '3.00', { lancaQuitada: true }),
          { ...pagamento(FORMAS.pix, '2.00'), tipoForma: 'vale' },
        ],
        { pagamentosTransferidos: new Set([refeito.id]) },
      ),
    );
    expect(resumo(cs)).toEqual([{ item: `${FORMAS.dinheiro}:1`, tipo: 'receber', valor: '15.00' }]);
  });

  it('o troco dado em dinheiro por outra forma sai da "Caixa – loja" numa conta a pagar da forma', () => {
    const cs = contas(
      gerar([
        pagamento(FORMAS.va, '40.00', { troco: '2.00' }),
        pagamento(FORMAS.va, '20.00', { troco: '0.50' }),
        pagamento(FORMAS.dinheiro, '10.00', { troco: '5.00' }),
      ]),
    );
    expect(resumo(cs)).toEqual([
      { item: `${FORMAS.dinheiro}:1`, tipo: 'receber', valor: '10.00' },
      { item: `troco:${FORMAS.va}:1`, tipo: 'pagar', valor: '2.50' },
    ]);
    expect(cs[1]!.conta).toMatchObject({
      contaCorrentePrevistaId: CAIXA_LOJA,
      planoContasId: PLANO_VENDAS,
      descricao: 'Troco em dinheiro de VALE_ALIMENTACAO – caixa 02 – 31/01',
    });
    expect(cs[1]!.baixa.contaCorrenteId).toBe(CAIXA_LOJA);
  });

  it('a forma quitada que dá troco (o cheque): a conta da forma pelo recebido, e o plano fica com a venda (D312)', () => {
    // A venda de 70,00 paga com um cheque de 100,00 e 30,00 de troco em dinheiro: o banco recebe os 100,00, a "Caixa –
    // loja" perde os 30,00, e o plano da forma fica com 100,00 − 30,00 = 70,00 (o troco não sai duas vezes).
    const cs = contas(gerar([pagamento(FORMAS.cheque, '70.00', { troco: '30.00', lancaQuitada: true })]));
    expect(resumo(cs)).toEqual([
      { item: `${FORMAS.cheque}:1`, tipo: 'receber', valor: '100.00' },
      { item: `troco:${FORMAS.cheque}:1`, tipo: 'pagar', valor: '30.00' },
    ]);
    expect(cs.map((c) => [c.baixa.contaCorrenteId, c.baixa.valorPago, c.conta.planoContasId])).toEqual([
      [CONTA_BANCO, '100.00', PLANO_VENDAS],
      [CAIXA_LOJA, '30.00', PLANO_VENDAS],
    ]);
    // A venda atrasada com outro cheque com troco: a complementar só pelo que falta, nas duas partes.
    const gravadas = cs.map((c) => ({
      origemItem: c.conta.origemItem!,
      valorTotal: c.conta.parcelas[0]!.valor,
    }));
    const complemento = contas(
      gerar(
        [
          pagamento(FORMAS.cheque, '70.00', { troco: '30.00', lancaQuitada: true }),
          pagamento(FORMAS.cheque, '45.00', { troco: '5.00', lancaQuitada: true }),
        ],
        { contasGravadas: gravadas },
      ),
    );
    expect(resumo(complemento)).toEqual([
      { item: `${FORMAS.cheque}:2`, tipo: 'receber', valor: '50.00' },
      { item: `troco:${FORMAS.cheque}:2`, tipo: 'pagar', valor: '5.00' },
    ]);
  });

  it('sem pagamento quitado, nada', () => {
    expect(contas(gerar([pagamento(FORMAS.debito, '10.00')]))).toEqual([]);
    expect(contas(gerar([]))).toEqual([]);
  });
});

describe('financeiroDaSessao: a complementar e a idempotência', () => {
  const vendas = () => [pagamento(FORMAS.dinheiro, '30.00'), pagamento(FORMAS.pix, '20.00')];

  it('com as contas já gravadas batendo, nada de novo', () => {
    const r = gerar(vendas(), {
      contasGravadas: [
        { origemItem: `${FORMAS.dinheiro}:1`, valorTotal: '30.00' },
        { origemItem: `${FORMAS.pix}:1`, valorTotal: '20.00' },
      ],
    });
    expect(contas(r)).toEqual([]);
    expect(r.anotacoes).toEqual([]);
  });

  it('a venda que chegou depois gera a complementar pelo que falta, com a sequência seguinte', () => {
    const cs = contas(
      gerar([...vendas(), pagamento(FORMAS.dinheiro, '8.00')], {
        contasGravadas: [
          { origemItem: `${FORMAS.dinheiro}:1`, valorTotal: '30.00' },
          { origemItem: `${FORMAS.pix}:1`, valorTotal: '20.00' },
        ],
      }),
    );
    expect(resumo(cs)).toEqual([{ item: `${FORMAS.dinheiro}:2`, tipo: 'receber', valor: '8.00' }]);
    expect(cs[0]!.sequencia).toBe(2);
    expect(cs[0]!.conta.descricao).toBe('Dinheiro – caixa 02 – 31/01 (complemento 2)');
  });

  it('o gravado acima das vendas não desfaz nada: anota para a conferência', () => {
    const r = gerar([pagamento(FORMAS.dinheiro, '10.00')], {
      contasGravadas: [
        { origemItem: `${FORMAS.dinheiro}:1`, valorTotal: '30.00' },
        { origemItem: `${FORMAS.pix}:1`, valorTotal: '20.00' },
        { origemItem: 'item-de-outro-gerador', valorTotal: '99.00' },
      ],
    });
    expect(contas(r)).toEqual([]);
    expect(r.anotacoes.map((a) => [a.tipo, a.formaPagamentoId])).toEqual([
      ['sessao_acima_das_vendas', FORMAS.dinheiro],
      ['sessao_acima_das_vendas', FORMAS.pix],
    ]);
  });
});

describe('financeiroDaSessao: as pendências', () => {
  it('sem a "Caixa – loja", o dinheiro e o troco ficam pendentes; o PIX também espera (todas de uma vez)', () => {
    const r = gerar(
      [
        pagamento(FORMAS.dinheiro, '10.00'),
        pagamento(FORMAS.va, '40.00', { troco: '1.00' }),
        pagamento(FORMAS.pix, '5.00'),
      ],
      { caixaLoja: null },
    );
    expect(pendencias(r).map((p) => [p.motivo, p.formaPagamentoId])).toEqual([
      ['conta_corrente_ausente', FORMAS.dinheiro],
      ['conta_corrente_ausente', FORMAS.va],
    ]);
  });

  it('a forma sem conta corrente, sem plano ou desconhecida; a gorjeta sem o plano dela', () => {
    const formas = cadastro(
      forma(FORMAS.dinheiro, 'dinheiro'),
      forma(FORMAS.pix, 'pix', { contaCorrente: conta(CONTA_BANCO, false), plano: null }),
    );
    const r = gerar(
      [
        pagamento(FORMAS.pix, '11.00', { valorTaxaServico: '1.00' }),
        pagamento(FORMAS.debito, '5.00', { lancaQuitada: true }),
      ],
      { planoGorjetas: plano(PLANO_GORJETAS, false) },
      formas,
    );
    expect(
      pendencias(r)
        .map((p) => p.motivo)
        .sort(),
    ).toEqual(['conta_corrente_inativa', 'forma_desconhecida', 'plano_ausente', 'plano_gorjeta_ausente']);
  });
});
