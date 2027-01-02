import { dec } from '@genesis/shared';
import { describe, expect, it } from 'vitest';
import {
  financeiroDaVenda,
  type ContaEsperada,
  type ContextoFinanceiroVenda,
  type FinanceiroDaVenda,
  type FormaDoFinanceiro,
  type PagamentoDoFinanceiro,
  type ParcelaVendaDoFinanceiro,
  type VendaDoFinanceiro,
} from './venda.js';

// Os vetores do gerador puro do financeiro da venda (F4-B15; plano da Fase 4 › F4-B15). Ids inventados.
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const VENDA = id(1);
const LOJA = id(2);
const CLIENTE = id(3);
const CAIXA_LOJA = id(10);
const CONTA_ADQUIRENTE = id(11);
const CAIXA_INTERNO = id(12);
const PLANO_VENDAS = id(20);
const PLANO_CONSUMO = id(21);
const PLANO_GORJETAS = id(22);

const venda = (extra: Partial<VendaDoFinanceiro> = {}): VendaDoFinanceiro => ({
  id: VENDA,
  numeroExibicao: 'L01-C02-000123',
  lojaId: LOJA,
  diaOperacional: '2027-01-31',
  status: 'finalizada',
  clienteId: null,
  custoTotal: '40.00',
  inconsistente: false,
  ...extra,
});

const plano = (pid: string, extra: Partial<{ ativo: boolean; analitica: boolean }> = {}) => ({
  id: pid,
  ativo: true,
  analitica: true,
  ...extra,
});
const conta = (cid: string, ativa = true) => ({ id: cid, ativa });

const FORMAS = {
  dinheiro: id(100),
  pix: id(101),
  debito: id(102),
  credito: id(103),
  va: id(104),
  caderneta: id(105),
  funcionario: id(106),
  boleto: id(107),
  vale: id(108),
  consumo: id(109),
  cheque: id(110),
  vr: id(111),
};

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
  contaCorrente: conta(CAIXA_INTERNO),
  plano: plano(PLANO_VENDAS),
  ...extra,
});

const cadastro = (...lista: FormaDoFinanceiro[]) => new Map(lista.map((f) => [f.id, f]));
const TODAS = cadastro(
  forma(FORMAS.dinheiro, 'dinheiro'),
  forma(FORMAS.pix, 'pix'),
  forma(FORMAS.debito, 'cartao_debito', { diasRecebimento: 1, contaCorrente: conta(CONTA_ADQUIRENTE) }),
  forma(FORMAS.credito, 'cartao_credito', { diasRecebimento: 30, contaCorrente: conta(CONTA_ADQUIRENTE) }),
  forma(FORMAS.va, 'vale_alimentacao', { diasRecebimento: 15, contaCorrente: conta(CONTA_ADQUIRENTE) }),
  forma(FORMAS.caderneta, 'crediario', { aPrazo: true, diasRecebimento: 30, contaCorrente: null }),
  forma(FORMAS.funcionario, 'credito_funcionario', { creditoFuncionario: true, diasRecebimento: 30 }),
  forma(FORMAS.boleto, 'boleto', { eBoleto: true, diasRecebimento: 28, contaCorrente: null }),
  forma(FORMAS.vale, 'vale', { contaCorrente: null }),
  forma(FORMAS.consumo, 'consumo_interno', { contaCorrente: null, plano: plano(PLANO_CONSUMO) }),
  forma(FORMAS.cheque, 'cheque', { diasRecebimento: 5 }),
  forma(FORMAS.vr, 'vale_refeicao', { diasRecebimento: 30, contaCorrente: conta(CONTA_ADQUIRENTE) }),
);

const TIPO_DA_FORMA = Object.fromEntries([...TODAS].map(([k, f]) => [k, f.tipoForma]));
const DESCRICAO: Record<string, string> = {
  dinheiro: 'Dinheiro',
  cartao_debito: 'Cartão de débito',
  cartao_credito: 'Cartão de crédito',
  vale_alimentacao: 'Vale-alimentação',
  vale_refeicao: 'Vale-refeição',
  crediario: 'Caderneta',
  credito_funcionario: 'Crédito do funcionário',
  boleto: 'Boleto',
  vale: 'Vale-compra',
  consumo_interno: 'Consumo interno',
  pix: 'PIX',
  cheque: 'Cheque',
};

let seq = 0;
const pagamento = (
  formaId: string,
  valor: string,
  extra: Partial<PagamentoDoFinanceiro> = {},
): PagamentoDoFinanceiro => {
  seq += 1;
  const tipoForma = TIPO_DA_FORMA[formaId]!;
  return {
    id: id(1000 + seq),
    sequencia: seq,
    formaPagamentoId: formaId,
    descricaoForma: DESCRICAO[tipoForma]!,
    tipoForma,
    valor,
    troco: '0.00',
    valorTaxaServico: '0.00',
    parcelas: 1,
    status: 'aprovado',
    lancaQuitada: ['dinheiro', 'pix'].includes(tipoForma),
    taxaPct: '0',
    pessoaId: null,
    transferidoDeId: null,
    ...extra,
  };
};

const contexto = (extra: Partial<ContextoFinanceiroVenda> = {}): ContextoFinanceiroVenda => ({
  consolidarVendasQuitadas: 'por_venda',
  caixaLoja: conta(CAIXA_LOJA),
  planoGorjetas: plano(PLANO_GORJETAS),
  aliasesPessoas: new Map(),
  contasDosOriginais: new Map(),
  pagamentosTransferidos: new Set(),
  ...extra,
});

const gerar = (
  pagamentos: PagamentoDoFinanceiro[],
  opcoes: {
    venda?: Partial<VendaDoFinanceiro>;
    parcelas?: ParcelaVendaDoFinanceiro[];
    formas?: Map<string, FormaDoFinanceiro>;
    contexto?: Partial<ContextoFinanceiroVenda>;
  } = {},
) =>
  financeiroDaVenda(
    venda(opcoes.venda),
    pagamentos,
    opcoes.parcelas ?? [],
    opcoes.formas ?? TODAS,
    contexto(opcoes.contexto),
  );

function lancado(r: FinanceiroDaVenda) {
  if (r.situacao !== 'lancar') throw new Error(`esperava lançar: ${JSON.stringify(r.pendencias)}`);
  return r;
}
function contas(r: FinanceiroDaVenda): ContaEsperada[] {
  return lancado(r).lancamentos.filter((l): l is ContaEsperada => l.tipo === 'conta');
}
function pendencias(r: FinanceiroDaVenda) {
  if (r.situacao !== 'pendente') throw new Error('esperava pendência');
  return r.pendencias;
}
const soma = (vs: string[]) => vs.reduce((s, v) => s.plus(dec(v)), dec(0)).toFixed(2);

describe('financeiroDaVenda: as quitadas (dinheiro e PIX)', () => {
  it('por_venda: o dinheiro vira uma conta quitada com a baixa na "Caixa – loja" (F4-Q3)', () => {
    const pg = pagamento(FORMAS.dinheiro, '50.00', { troco: '10.00' });
    const r = gerar([pg], { venda: { clienteId: CLIENTE } });
    const [c] = contas(r);
    expect(c!.vinculaPagamento).toBe(true);
    expect(c!.conta).toMatchObject({
      tipo: 'receber',
      origem: 'venda',
      origemId: VENDA,
      origemItem: pg.id,
      pessoaId: CLIENTE,
      planoContasId: PLANO_VENDAS,
      dataLancamento: '2027-01-31',
      competencia: '2027-01-01',
      contaCorrentePrevistaId: CAIXA_LOJA,
      taxaPct: null,
      diasRecebimento: null,
      vendaId: VENDA,
      documento: 'L01-C02-000123',
      descricao: 'Venda L01-C02-000123 – Dinheiro',
    });
    // O troco não sai do valor: o `valor` do pagamento já é o aplicado (recebido − troco).
    expect(c!.conta.parcelas).toEqual([
      {
        vencimento: '2027-01-31',
        valor: '50.00',
        desconto: '0.00',
        formaPagamentoId: FORMAS.dinheiro,
        pagamentoVendaId: pg.id,
      },
    ]);
    expect(c!.baixas).toEqual([
      {
        parcela: 0,
        baixa: {
          dataPagamento: '2027-01-31',
          valorPago: '50.00',
          juros: '0.00',
          multa: '0.00',
          desconto: '0.00',
          contaCorrenteId: CAIXA_LOJA,
          formaPagamentoId: FORMAS.dinheiro,
          origem: 'venda',
        },
      },
    ]);
    expect(lancado(r).anotacoes).toEqual([]);
  });

  it('o PIX quitado baixa na conta corrente da forma; a pessoa do pagamento vence o cliente', () => {
    const pessoa = id(30);
    const pg = pagamento(FORMAS.pix, '20.00', { pessoaId: pessoa });
    const [c] = contas(gerar([pg], { venda: { clienteId: CLIENTE } }));
    expect(c!.conta.pessoaId).toBe(pessoa);
    expect(c!.baixas[0]!.baixa.contaCorrenteId).toBe(CAIXA_INTERNO);
  });

  it('por_sessao (o padrão, F4-Q1): a quitada não gera nada aqui e o resultado anota', () => {
    const pg = pagamento(FORMAS.dinheiro, '30.00');
    const r = lancado(gerar([pg], { contexto: { consolidarVendasQuitadas: 'por_sessao' } }));
    expect(r.lancamentos).toEqual([]);
    expect(r.anotacoes).toEqual([
      expect.objectContaining({ tipo: 'quitada_na_sessao', pagamentoVendaId: pg.id }),
    ]);
  });

  it('sem "Caixa – loja", ou com ela inativa, o dinheiro fica pendente', () => {
    const pg = pagamento(FORMAS.dinheiro, '30.00');
    expect(pendencias(gerar([pg], { contexto: { caixaLoja: null } }))).toEqual([
      expect.objectContaining({
        motivo: 'conta_corrente_ausente',
        pagamentoVendaId: pg.id,
        formaPagamentoId: FORMAS.dinheiro,
      }),
    ]);
    expect(pendencias(gerar([pg], { contexto: { caixaLoja: conta(CAIXA_LOJA, false) } }))[0]!.motivo).toBe(
      'conta_corrente_inativa',
    );
  });

  it('o PIX com a forma sem conta corrente, ou com ela inativa, fica pendente', () => {
    const formas = cadastro(forma(FORMAS.pix, 'pix', { contaCorrente: null }));
    const r = gerar([pagamento(FORMAS.pix, '20.00')], { formas });
    expect(pendencias(r)[0]!.motivo).toBe('conta_corrente_ausente');
    const inativa = cadastro(forma(FORMAS.pix, 'pix', { contaCorrente: conta(CAIXA_INTERNO, false) }));
    expect(pendencias(gerar([pagamento(FORMAS.pix, '20.00')], { formas: inativa }))).toEqual([
      expect.objectContaining({ motivo: 'conta_corrente_inativa', formaPagamentoId: FORMAS.pix }),
    ]);
  });
});

describe('financeiroDaVenda: as não quitadas', () => {
  it('o débito: uma parcela no dia + dias_recebimento, a taxa do snapshot no desconto', () => {
    const pg = pagamento(FORMAS.debito, '100.00', { taxaPct: '1.99' });
    const [c] = contas(gerar([pg]));
    expect(c!.baixas).toEqual([]);
    expect(c!.conta).toMatchObject({
      pessoaId: null,
      contaCorrentePrevistaId: CONTA_ADQUIRENTE,
      taxaPct: '1.9900',
      diasRecebimento: 1,
      formaPagamentoId: FORMAS.debito,
    });
    expect(c!.conta.parcelas).toEqual([
      expect.objectContaining({ vencimento: '2027-02-01', valor: '100.00', desconto: '1.99' }),
    ]);
  });

  it('o crédito parcelado: n vencimentos de 30 em 30 dias; valor e taxa com a sobra na primeira, somando o total', () => {
    const pg = pagamento(FORMAS.credito, '100.00', { parcelas: 3, taxaPct: '3.5' });
    const [c] = contas(gerar([pg]));
    const parcelas = c!.conta.parcelas;
    expect(parcelas.map((p) => p.vencimento)).toEqual(['2027-03-02', '2027-04-01', '2027-05-01']);
    expect(parcelas.map((p) => p.valor)).toEqual(['33.34', '33.33', '33.33']);
    // round(100 × 3,5 / 100, 2) = 3,50 → 1,18 + 1,16 + 1,16
    expect(parcelas.map((p) => p.desconto)).toEqual(['1.18', '1.16', '1.16']);
    expect(soma(parcelas.map((p) => p.valor))).toBe('100.00');
    expect(soma(parcelas.map((p) => p.desconto!))).toBe('3.50');
  });

  it('as parcelas_venda do pagamento mandam no vencimento e no valor (na ordem do número)', () => {
    const pg = pagamento(FORMAS.credito, '90.00', { parcelas: 2, taxaPct: '2' });
    const parcelas: ParcelaVendaDoFinanceiro[] = [
      { pagamentoVendaId: pg.id, numero: 2, vencimento: '2027-03-15', valor: '40.00' },
      { pagamentoVendaId: pg.id, numero: 1, vencimento: '2027-02-15', valor: '50.00' },
    ];
    const [c] = contas(gerar([pg], { parcelas }));
    expect(c!.conta.parcelas.map((p) => [p.vencimento, p.valor, p.desconto])).toEqual([
      ['2027-02-15', '50.00', '0.90'],
      ['2027-03-15', '40.00', '0.90'],
    ]);
  });

  it('as parcelas_venda que não somam o pagamento ficam pendentes', () => {
    const pg = pagamento(FORMAS.credito, '90.00', { parcelas: 2 });
    const parcelas = [
      { pagamentoVendaId: pg.id, numero: 1, vencimento: '2027-02-15', valor: '50.00' },
      { pagamentoVendaId: pg.id, numero: 2, vencimento: '2027-03-15', valor: '30.00' },
    ];
    expect(pendencias(gerar([pg], { parcelas }))[0]!.motivo).toBe('parcelas_divergentes');
  });

  it('o vale-alimentação e o vale-refeição: conta na conta do emissor, com a taxa do snapshot no desconto', () => {
    const va = pagamento(FORMAS.va, '45.00', { taxaPct: '5' });
    const vr = pagamento(FORMAS.vr, '100.00', { taxaPct: '6' });
    const [cVa, cVr] = contas(gerar([va, vr]));
    // round(45 × 5 / 100, 2) = 2,25; round(100 × 6 / 100, 2) = 6,00: o líquido previsto é o que o emissor paga.
    expect(cVa!.conta.parcelas).toEqual([
      expect.objectContaining({ vencimento: '2027-02-15', valor: '45.00', desconto: '2.25' }),
    ]);
    expect(cVa!.conta).toMatchObject({ contaCorrentePrevistaId: CONTA_ADQUIRENTE, taxaPct: '5.0000' });
    expect(cVr!.conta.parcelas).toEqual([
      expect.objectContaining({ vencimento: '2027-03-02', valor: '100.00', desconto: '6.00' }),
    ]);
    expect(cVr!.conta.taxaPct).toBe('6.0000');
  });

  it('as outras não quitadas não têm taxa: nem no desconto, nem no snapshot da conta', () => {
    const pessoa = id(61);
    const [cheque, caderneta] = contas(
      gerar([
        pagamento(FORMAS.cheque, '10.00', { taxaPct: '3' }),
        pagamento(FORMAS.caderneta, '20.00', { taxaPct: '3', pessoaId: pessoa }),
      ]),
    );
    for (const c of [cheque!, caderneta!]) {
      expect(c.conta.taxaPct).toBeNull();
      expect(c.conta.parcelas.map((p) => p.desconto)).toEqual(['0.00']);
    }
  });

  it('a caderneta: a pessoa canônica do pagamento (pelo alias), sem conta corrente obrigatória', () => {
    const alias = id(40);
    const canonica = id(41);
    const pg = pagamento(FORMAS.caderneta, '80.00', { pessoaId: alias.toUpperCase() });
    const [c] = contas(gerar([pg], { contexto: { aliasesPessoas: new Map([[alias, canonica]]) } }));
    expect(c!.conta).toMatchObject({
      pessoaId: canonica,
      contaCorrentePrevistaId: null,
      diasRecebimento: 30,
    });
    expect(c!.conta.parcelas[0]!.vencimento).toBe('2027-03-02');
  });

  it('a caderneta sem a pessoa fica pendente', () => {
    const r = gerar([pagamento(FORMAS.caderneta, '80.00')]);
    expect(pendencias(r)[0]!.motivo).toBe('pessoa_ausente');
  });

  it('o crédito do funcionário e o boleto: a pessoa do pagamento e o prazo da forma', () => {
    const func = id(50);
    const cli = id(51);
    const r = contas(
      gerar([
        pagamento(FORMAS.funcionario, '25.00', { pessoaId: func }),
        pagamento(FORMAS.boleto, '75.00', { pessoaId: cli, parcelas: 2 }),
      ]),
    );
    expect(r.map((c) => c.conta.pessoaId)).toEqual([func, cli]);
    expect(r[0]!.conta.contaCorrentePrevistaId).toBe(CAIXA_INTERNO);
    expect(r[1]!.conta.parcelas.map((p) => [p.vencimento, p.valor])).toEqual([
      ['2027-02-28', '37.50'],
      ['2027-03-28', '37.50'],
    ]);
  });

  it('o cheque leva a pessoa quando veio e nenhuma quando não', () => {
    const pessoa = id(60);
    const [com, sem] = contas(
      gerar([pagamento(FORMAS.cheque, '10.00', { pessoaId: pessoa }), pagamento(FORMAS.cheque, '10.00')], {
        venda: { clienteId: CLIENTE },
      }),
    );
    expect(com!.conta.pessoaId).toBe(pessoa);
    expect(sem!.conta.pessoaId).toBeNull();
  });

  it('o cartão não leva a pessoa, nem a do pagamento nem o cliente (quem deve é a adquirente)', () => {
    const pg = pagamento(FORMAS.credito, '30.00', { pessoaId: id(62), parcelas: 2 });
    const [c] = contas(gerar([pg], { venda: { clienteId: CLIENTE } }));
    expect(c!.conta.pessoaId).toBeNull();
  });

  it('a conta corrente prevista inativa não impede a não quitada (só não recebe baixa até ser reativada)', () => {
    const formas = cadastro(
      forma(FORMAS.debito, 'cartao_debito', {
        diasRecebimento: 1,
        contaCorrente: conta(CONTA_ADQUIRENTE, false),
      }),
    );
    const [c] = contas(gerar([pagamento(FORMAS.debito, '10.00')], { formas }));
    expect(c!.conta.contaCorrentePrevistaId).toBe(CONTA_ADQUIRENTE);
    expect(c!.baixas).toEqual([]);
  });

  it('o cartão sem conta corrente na forma fica pendente (o dinheiro da adquirente não tem onde cair)', () => {
    const formas = cadastro(forma(FORMAS.debito, 'cartao_debito', { contaCorrente: null }));
    expect(pendencias(gerar([pagamento(FORMAS.debito, '10.00')], { formas }))[0]!.motivo).toBe(
      'conta_corrente_ausente',
    );
  });

  it('a taxa que passa do valor de uma parcela fica pendente', () => {
    const pg = pagamento(FORMAS.credito, '0.03', { parcelas: 3, taxaPct: '100' });
    const parcelas = [
      { pagamentoVendaId: pg.id, numero: 1, vencimento: '2027-02-15', valor: '0.01' },
      { pagamentoVendaId: pg.id, numero: 2, vencimento: '2027-03-15', valor: '0.01' },
      { pagamentoVendaId: pg.id, numero: 3, vencimento: '2027-04-15', valor: '0.01' },
    ];
    // 0,03 de taxa → 0,01 em cada: cabe; com 0,02 de taxa numa parcela de 0,01, não.
    expect(contas(gerar([pg], { parcelas }))[0]!.conta.parcelas.map((p) => p.desconto)).toEqual([
      '0.01',
      '0.01',
      '0.01',
    ]);
    const torta = [
      { pagamentoVendaId: pg.id, numero: 1, vencimento: '2027-02-15', valor: '0.01' },
      { pagamentoVendaId: pg.id, numero: 2, vencimento: '2027-03-15', valor: '0.02' },
    ];
    const pg2 = { ...pg, parcelas: 2 };
    expect(
      pendencias(gerar([pg2], { parcelas: torta.map((p) => ({ ...p, pagamentoVendaId: pg2.id })) }))[0]!
        .motivo,
    ).toBe('taxa_maior_que_parcela');
  });

  it('mais de 120 parcelas ficam pendentes', () => {
    const r = gerar([pagamento(FORMAS.credito, '500.00', { parcelas: 121 })]);
    expect(pendencias(r)[0]!.motivo).toBe('parcelas_divergentes');
  });

  it('mais de 120 linhas em parcelas_venda ficam pendentes, mesmo somando o pagamento', () => {
    const pg = pagamento(FORMAS.caderneta, '121.00', { parcelas: 121, pessoaId: id(63) });
    const parcelas = Array.from({ length: 121 }, (_, i) => ({
      pagamentoVendaId: pg.id,
      numero: i + 1,
      vencimento: '2027-02-15',
      valor: '1.00',
    }));
    expect(pendencias(gerar([pg], { parcelas }))[0]!.motivo).toBe('parcelas_divergentes');
  });

  it('a taxa do cartão no pagamento que é só gorjeta fica pendente (não há parcela principal para descontar)', () => {
    const pg = pagamento(FORMAS.credito, '5.00', { taxaPct: '2', valorTaxaServico: '5.00' });
    expect(pendencias(gerar([pg]))[0]!.motivo).toBe('taxa_maior_que_parcela');
  });
});

describe('financeiroDaVenda: a gorjeta', () => {
  it('no cartão parcelado: a gorjeta numa conta do passivo, repartida como a taxa, e a principal sem ela', () => {
    const pg = pagamento(FORMAS.credito, '110.00', {
      parcelas: 3,
      taxaPct: '2',
      valorTaxaServico: '10.00',
    });
    const [principal, gorjeta] = contas(gerar([pg]));
    expect(principal!.vinculaPagamento).toBe(true);
    expect(gorjeta!.vinculaPagamento).toBe(false);
    expect(principal!.conta.parcelas.map((p) => [p.valor, p.desconto])).toEqual([
      ['33.34', '0.74'],
      ['33.33', '0.73'],
      ['33.33', '0.73'],
    ]);
    // A taxa é sobre o pagamento inteiro (2 % de 110 = 2,20), toda na principal.
    expect(soma(principal!.conta.parcelas.map((p) => p.desconto!))).toBe('2.20');
    expect(gorjeta!.conta).toMatchObject({
      origemItem: `${pg.id}:gorjeta`,
      planoContasId: PLANO_GORJETAS,
      taxaPct: null,
      descricao: 'Gorjeta da venda L01-C02-000123 – Cartão de crédito',
    });
    expect(gorjeta!.conta.parcelas.map((p) => [p.vencimento, p.valor, p.desconto])).toEqual([
      ['2027-03-02', '3.34', '0.00'],
      ['2027-04-01', '3.33', '0.00'],
      ['2027-05-01', '3.33', '0.00'],
    ]);
    const tudo = [...principal!.conta.parcelas, ...gorjeta!.conta.parcelas].map((p) => p.valor);
    expect(soma(tudo)).toBe('110.00');
  });

  it('na quitada: a gorjeta também nasce paga, na mesma conta corrente', () => {
    const pg = pagamento(FORMAS.dinheiro, '55.00', { valorTaxaServico: '5.00' });
    const [principal, gorjeta] = contas(gerar([pg]));
    expect(principal!.baixas[0]!.baixa.valorPago).toBe('50.00');
    expect(gorjeta!.baixas[0]!.baixa).toMatchObject({ valorPago: '5.00', contaCorrenteId: CAIXA_LOJA });
  });

  it('a gorjeta de poucos centavos em muitas parcelas não cria parcela zerada', () => {
    const pg = pagamento(FORMAS.credito, '30.02', { parcelas: 3, valorTaxaServico: '0.02' });
    const [, gorjeta] = contas(gerar([pg]));
    expect(gorjeta!.conta.parcelas.map((p) => p.valor)).toEqual(['0.02']);
  });

  it('o pagamento que é só gorjeta gera só a conta da gorjeta, e ela é a do pagamento', () => {
    const pg = pagamento(FORMAS.pix, '5.00', { valorTaxaServico: '5.00' });
    const r = contas(gerar([pg], { formas: cadastro(forma(FORMAS.pix, 'pix', { plano: null })) }));
    expect(r).toHaveLength(1);
    expect(r[0]!).toMatchObject({ vinculaPagamento: true, conta: { planoContasId: PLANO_GORJETAS } });
  });

  it('sem o plano "Gorjetas a repassar" a gorjeta fica pendente', () => {
    const pg = pagamento(FORMAS.dinheiro, '55.00', { valorTaxaServico: '5.00' });
    expect(pendencias(gerar([pg], { contexto: { planoGorjetas: null } }))[0]!.motivo).toBe(
      'plano_gorjeta_ausente',
    );
  });

  it('a gorjeta maior que uma das parcelas_venda fica pendente', () => {
    const pg = pagamento(FORMAS.credito, '20.00', { parcelas: 2, valorTaxaServico: '12.00' });
    const parcelas = [
      { pagamentoVendaId: pg.id, numero: 1, vencimento: '2027-02-15', valor: '15.00' },
      { pagamentoVendaId: pg.id, numero: 2, vencimento: '2027-03-15', valor: '5.00' },
    ];
    expect(pendencias(gerar([pg], { parcelas }))[0]!.motivo).toBe('valor_invalido');
  });
});

describe('financeiroDaVenda: o troco, o vale e a venda inconsistente', () => {
  it('o troco numa forma que não é o dinheiro é anotado, e a conta fica com o valor', () => {
    const formas = cadastro(forma(FORMAS.va, 'vale_alimentacao', { diasRecebimento: 15 }));
    const pg = pagamento(FORMAS.va, '40.00', { troco: '2.00' });
    const r = lancado(gerar([pg], { formas }));
    const daForma = contas(r).find((c) => c.conta.origemItem === pg.id)!;
    expect(daForma.conta.parcelas[0]!.valor).toBe('40.00');
    expect(r.anotacoes).toEqual([
      expect.objectContaining({ tipo: 'troco_outra_forma', pagamentoVendaId: pg.id }),
    ]);
  });

  it('por venda, o troco de outra forma sai da "Caixa – loja" numa conta a pagar quitada (F4-B16)', () => {
    const formas = cadastro(forma(FORMAS.va, 'vale_alimentacao', { diasRecebimento: 15 }));
    const pg = pagamento(FORMAS.va, '40.00', { troco: '2.00' });
    const troco = contas(lancado(gerar([pg], { formas }))).find(
      (c) => c.conta.origemItem === `${pg.id}:troco`,
    )!;
    expect(troco.vinculaPagamento).toBe(false);
    expect(troco.conta).toMatchObject({
      tipo: 'pagar',
      origem: 'venda',
      planoContasId: PLANO_VENDAS,
      contaCorrentePrevistaId: CAIXA_LOJA,
    });
    expect(troco.conta.parcelas.map((p) => p.valor)).toEqual(['2.00']);
    expect(troco.baixas).toEqual([
      {
        parcela: 0,
        baixa: expect.objectContaining({ contaCorrenteId: CAIXA_LOJA, valorPago: '2.00', origem: 'venda' }),
      },
    ]);
  });

  it('por venda, a forma quitada que dá troco (o cheque): a conta pelo recebido, e o plano fica com a venda (D312)', () => {
    // A venda de 70,00 paga com um cheque de 100,00 e 30,00 de troco em dinheiro: o banco recebe os 100,00, a "Caixa –
    // loja" perde os 30,00, e o plano da forma fica com 100,00 − 30,00 = 70,00.
    const pg = pagamento(FORMAS.cheque, '70.00', { troco: '30.00', lancaQuitada: true });
    const cs = contas(lancado(gerar([pg])));
    expect(
      cs.map((c) => [
        c.conta.origemItem,
        c.conta.tipo,
        c.conta.parcelas[0]!.valor,
        c.baixas[0]!.baixa.contaCorrenteId,
        c.conta.planoContasId,
      ]),
    ).toEqual([
      [`${pg.id}:troco`, 'pagar', '30.00', CAIXA_LOJA, PLANO_VENDAS],
      [pg.id, 'receber', '100.00', CAIXA_INTERNO, PLANO_VENDAS],
    ]);
    // A forma em aberto com troco (o VA) continua com o `valor`: o emissor paga o resto como acréscimo na baixa.
    const va = pagamento(FORMAS.va, '40.00', { troco: '2.00' });
    const daForma = contas(lancado(gerar([va]))).find((c) => c.conta.origemItem === va.id)!;
    expect(daForma.conta.parcelas[0]!.valor).toBe('40.00');
  });

  it('por sessão, o troco de outra forma fica para a sessão (só a anotação)', () => {
    const formas = cadastro(forma(FORMAS.va, 'vale_alimentacao', { diasRecebimento: 15 }));
    const pg = pagamento(FORMAS.va, '40.00', { troco: '2.00' });
    const r = lancado(gerar([pg], { formas, contexto: { consolidarVendasQuitadas: 'por_sessao' } }));
    expect(contas(r).some((c) => c.conta.origemItem?.endsWith(':troco'))).toBe(false);
    expect(r.anotacoes.map((a) => a.tipo)).toContain('troco_outra_forma');
  });

  it('por venda, sem a "Caixa – loja", o troco de outra forma deixa a venda pendente', () => {
    const formas = cadastro(forma(FORMAS.va, 'vale_alimentacao', { diasRecebimento: 15 }));
    const pg = pagamento(FORMAS.va, '40.00', { troco: '2.00' });
    expect(pendencias(gerar([pg], { formas, contexto: { caixaLoja: null } }))[0]!.motivo).toBe(
      'conta_corrente_ausente',
    );
  });

  it('o vale-compra não gera conta (F4-Q9), pelo snapshot ou pelo cadastro', () => {
    const pgVale = pagamento(FORMAS.vale, '15.00');
    const pgDinheiro = pagamento(FORMAS.dinheiro, '5.00');
    const r = lancado(gerar([pgVale, pgDinheiro]));
    expect(contas(r).map((c) => c.pagamentoVendaId)).toEqual([pgDinheiro.id]);
    expect(r.anotacoes.map((a) => a.tipo)).toEqual(['vale']);
    const outro = { ...pagamento(FORMAS.vale, '15.00'), tipoForma: 'outros' };
    expect(contas(gerar([outro]))).toEqual([]);
  });

  it('a venda inconsistente gera pelos valores dos pagamentos e anota', () => {
    const r = lancado(gerar([pagamento(FORMAS.debito, '70.00')], { venda: { inconsistente: true } }));
    expect(contas(r)[0]!.conta.parcelas[0]!.valor).toBe('70.00');
    expect(r.anotacoes.map((a) => a.tipo)).toEqual(['venda_inconsistente']);
  });

  it('só o pagamento aprovado conta; o estornado conta na venda cancelada (o retroativo)', () => {
    const aprovado = pagamento(FORMAS.debito, '10.00');
    const cancelado = pagamento(FORMAS.debito, '20.00', { status: 'cancelado' });
    const estornado = pagamento(FORMAS.debito, '30.00', { status: 'estornado' });
    const semStatus = pagamento(FORMAS.debito, '40.00', { status: null });
    const finalizada = contas(gerar([aprovado, cancelado, estornado, semStatus]));
    expect(finalizada.map((c) => c.conta.parcelas[0]!.valor)).toEqual(['10.00', '40.00']);
    const cancelada = contas(gerar([aprovado, cancelado, estornado], { venda: { status: 'cancelada' } }));
    expect(cancelada.map((c) => c.conta.parcelas[0]!.valor)).toEqual(['10.00', '30.00']);
  });

  it('a venda com várias formas: uma conta por pagamento, na ordem da sequência', () => {
    const p1 = pagamento(FORMAS.debito, '10.00');
    const p2 = pagamento(FORMAS.dinheiro, '5.00');
    const r = contas(gerar([p2, p1]));
    expect(r.map((c) => c.pagamentoVendaId)).toEqual([p1.id, p2.id]);
  });
});

describe('financeiroDaVenda: a baixa interna (D236)', () => {
  it('a baixa interna: uma despesa quitada do custo no plano da forma, sem dinheiro e sem conta a receber', () => {
    const pg = pagamento(FORMAS.consumo, '60.00');
    const r = lancado(gerar([pg], { venda: { custoTotal: '40.00', clienteId: CLIENTE } }));
    expect(r.lancamentos).toEqual([
      {
        tipo: 'conta',
        pagamentoVendaId: null,
        vinculaPagamento: false,
        conta: expect.objectContaining({
          tipo: 'pagar',
          origem: 'baixa_interna',
          origemId: VENDA,
          origemItem: '',
          pessoaId: null,
          planoContasId: PLANO_CONSUMO,
          contaCorrentePrevistaId: null,
          competencia: '2027-01-01',
          parcelas: [{ vencimento: '2027-01-31', valor: '40.00', formaPagamentoId: FORMAS.consumo }],
        }),
        baixas: [
          {
            parcela: 0,
            baixa: expect.objectContaining({ valorPago: '40.00', contaCorrenteId: null, origem: 'venda' }),
          },
        ],
      },
    ]);
  });

  it('a baixa interna sem custo (nulo ou zero) fica pendente', () => {
    for (const custoTotal of [null, '0.00']) {
      const r = gerar([pagamento(FORMAS.consumo, '60.00')], { venda: { custoTotal } });
      expect(pendencias(r)[0]!.motivo).toBe('baixa_interna_sem_custo');
    }
  });

  it('a baixa interna com a forma sem plano, ou de planos diferentes, fica pendente', () => {
    const outra = id(120);
    const formas = cadastro(
      forma(FORMAS.consumo, 'consumo_interno', { plano: plano(PLANO_CONSUMO) }),
      forma(outra, 'consumo_interno', { plano: plano(id(23)) }),
    );
    const p1 = pagamento(FORMAS.consumo, '30.00');
    const p2 = { ...pagamento(FORMAS.consumo, '30.00'), formaPagamentoId: outra };
    expect(pendencias(gerar([p1, p2], { formas })).map((p) => p.motivo)).toEqual([
      'baixa_interna_planos_diferentes',
    ]);
    const semPlano = cadastro(forma(FORMAS.consumo, 'consumo_interno', { plano: null }));
    expect(pendencias(gerar([p1], { formas: semPlano }))[0]!.motivo).toBe('plano_ausente');
  });

  it('a misturada (D233): as outras formas como venda comum, sem a parte consumo_interno, e anota', () => {
    const consumo = pagamento(FORMAS.consumo, '30.00');
    const debito = pagamento(FORMAS.debito, '20.00');
    const r = lancado(gerar([consumo, debito]));
    expect(contas(r).map((c) => [c.pagamentoVendaId, c.conta.origem])).toEqual([[debito.id, 'venda']]);
    expect(r.anotacoes.map((a) => a.tipo)).toEqual(['baixa_interna_misturada']);
  });
});

describe('financeiroDaVenda: o "Cancelar e refazer" (transferido_de_id)', () => {
  const original = id(900);

  it('com a conta do original: religa, sem criar outra', () => {
    const pg = pagamento(FORMAS.debito, '50.00', { transferidoDeId: original });
    const r = lancado(
      gerar([pg], {
        contexto: {
          contasDosOriginais: new Map([
            [original, [{ id: id(901), origemItem: original, valorTotal: '50.00', parcelaIds: [id(902)] }]],
          ]),
        },
      }),
    );
    expect(r.lancamentos).toEqual([
      {
        tipo: 'religar',
        pagamentoVendaId: pg.id,
        contaId: id(901),
        parcelaIds: [id(902)],
        vinculaPagamento: true,
      },
    ]);
  });

  it('religa também a conta da gorjeta do original', () => {
    const pg = pagamento(FORMAS.credito, '55.00', { transferidoDeId: original, valorTaxaServico: '5.00' });
    const r = lancado(
      gerar([pg], {
        contexto: {
          contasDosOriginais: new Map([
            [
              original,
              [
                { id: id(905), origemItem: `${original}:gorjeta`, valorTotal: '5.00', parcelaIds: [id(906)] },
                { id: id(903), origemItem: original, valorTotal: '50.00', parcelaIds: [id(904)] },
              ],
            ],
          ]),
        },
      }),
    );
    expect(r.lancamentos.map((l) => l.tipo === 'religar' && [l.contaId, l.vinculaPagamento])).toEqual([
      [id(903), true],
      [id(905), false],
    ]);
  });

  it('sem a conta do original: o resultado é o de um pagamento comum, e anota', () => {
    const pg = pagamento(FORMAS.debito, '50.00', { transferidoDeId: original });
    const r = lancado(gerar([pg]));
    const comum = lancado(gerar([{ ...pg, transferidoDeId: null }]));
    expect(r.lancamentos).toEqual(comum.lancamentos);
    expect(r.anotacoes.map((a) => a.tipo)).toEqual(['transferido_sem_original']);
  });

  it('a conta do original com outro valor fica pendente', () => {
    const pg = pagamento(FORMAS.debito, '50.00', { transferidoDeId: original });
    const r = gerar([pg], {
      contexto: {
        contasDosOriginais: new Map([
          [original, [{ id: id(901), origemItem: original, valorTotal: '45.00', parcelaIds: [id(902)] }]],
        ]),
      },
    });
    expect(pendencias(r)[0]!.motivo).toBe('transferido_divergente');
  });

  it('a gorjeta divergente: a conta da gorjeta do original com outro valor, ou sobrando no refeito sem gorjeta', () => {
    const principal = { id: id(903), origemItem: original, valorTotal: '50.00', parcelaIds: [id(904)] };
    const daGorjeta = (valorTotal: string) => ({
      id: id(905),
      origemItem: `${original}:gorjeta`,
      valorTotal,
      parcelaIds: [id(906)],
    });
    const comGorjeta = pagamento(FORMAS.credito, '55.00', {
      transferidoDeId: original,
      valorTaxaServico: '5.00',
    });
    const outroValor = gerar([comGorjeta], {
      contexto: { contasDosOriginais: new Map([[original, [principal, daGorjeta('4.00')]]]) },
    });
    expect(pendencias(outroValor)[0]!.motivo).toBe('transferido_divergente');
    const semGorjeta = pagamento(FORMAS.credito, '50.00', { transferidoDeId: original });
    const sobrando = gerar([semGorjeta], {
      contexto: { contasDosOriginais: new Map([[original, [principal, daGorjeta('5.00')]]]) },
    });
    expect(pendencias(sobrando)[0]!.motivo).toBe('transferido_divergente');
    // A conta do original com uma chave que não é a principal nem a da gorjeta também não é deste pagamento.
    const estranha = { ...principal, id: id(907), origemItem: `${original}:outra` };
    const comEstranha = gerar([semGorjeta], {
      contexto: { contasDosOriginais: new Map([[original, [principal, estranha]]]) },
    });
    expect(pendencias(comEstranha)[0]!.motivo).toBe('transferido_divergente');
  });

  it('por venda, religa também a conta do troco do original, e o refeito não tira o troco da "Caixa – loja" de novo', () => {
    const pg = pagamento(FORMAS.va, '70.00', { troco: '30.00', transferidoDeId: original });
    const principal = { id: id(903), origemItem: original, valorTotal: '70.00', parcelaIds: [id(904)] };
    const doTroco = {
      id: id(905),
      origemItem: `${original}:troco`,
      valorTotal: '30.00',
      parcelaIds: [id(906)],
    };
    const r = lancado(
      gerar([pg], { contexto: { contasDosOriginais: new Map([[original, [principal, doTroco]]]) } }),
    );
    expect(r.lancamentos.map((l) => l.tipo === 'religar' && [l.contaId, l.vinculaPagamento])).toEqual([
      [id(903), true],
      [id(905), false],
    ]);
    // O original sem a conta do troco (gerado com outra consolidação), ou com outro troco: não é deste pagamento.
    const semTroco = gerar([pg], { contexto: { contasDosOriginais: new Map([[original, [principal]]]) } });
    expect(pendencias(semTroco)[0]!.motivo).toBe('transferido_divergente');
    const outroTroco = gerar([pg], {
      contexto: {
        contasDosOriginais: new Map([[original, [principal, { ...doTroco, valorTotal: '20.00' }]]]),
      },
    });
    expect(pendencias(outroTroco)[0]!.motivo).toBe('transferido_divergente');
    // Por sessão o troco é da sessão: o original com a conta do troco da venda também diverge.
    const naSessao = gerar([pg], {
      contexto: {
        consolidarVendasQuitadas: 'por_sessao',
        contasDosOriginais: new Map([[original, [principal, doTroco]]]),
      },
    });
    expect(pendencias(naSessao)[0]!.motivo).toBe('transferido_divergente');
  });

  it('por venda, o cheque quitado com troco refeito: as duas ordens tiram o troco uma vez só', () => {
    // A venda A (70,00 num cheque de 100,00, troco de 30,00) refeita como a venda B (P2 com transferido_de_id = P1).
    const vendaB = id(951);
    const p1 = pagamento(FORMAS.cheque, '70.00', { troco: '30.00', lancaQuitada: true });
    const p2 = pagamento(FORMAS.cheque, '70.00', {
      troco: '30.00',
      lancaQuitada: true,
      transferidoDeId: p1.id,
    });
    const doP1 = (ks: ContaEsperada[]) =>
      new Map([
        [
          p1.id,
          ks.map((k, i) => ({
            id: id(980 + i),
            origemItem: k.conta.origemItem ?? '',
            valorTotal: soma(k.conta.parcelas.map((p) => p.valor)),
            parcelaIds: [id(990 + i)],
          })),
        ],
      ]);
    const trocos = (ks: ContaEsperada[]) => ks.filter((k) => k.conta.tipo === 'pagar').length;

    // 1) A aplicada antes (finalizada): a conta do cheque e a do troco; B religa as duas e não cria nada.
    const aPrimeiro = contas(gerar([p1]));
    expect(trocos(aPrimeiro)).toBe(1);
    const bDepois = lancado(
      gerar([p2], { venda: { id: vendaB }, contexto: { contasDosOriginais: doP1(aPrimeiro) } }),
    );
    expect(bDepois.lancamentos.map((l) => l.tipo)).toEqual(['religar', 'religar']);

    // 2) B antes (sem a conta de A): B gera as duas, e A, refeita por B, não gera nada.
    const bPrimeiro = contas(gerar([p2], { venda: { id: vendaB } }));
    expect(trocos(bPrimeiro)).toBe(1);
    const aDepois = lancado(
      gerar([{ ...p1, status: 'estornado' }], {
        venda: { status: 'cancelada' },
        contexto: { pagamentosTransferidos: new Set([p1.id]) },
      }),
    );
    expect(contas(aDepois)).toEqual([]);
  });

  it('o pagamento original que outra venda refez não gera conta na venda cancelada (o retroativo)', () => {
    const base = pagamento(FORMAS.credito, '50.00', { status: 'estornado', parcelas: 3, taxaPct: '2' });
    // O id do pagamento em maiúsculas (como pode vir do caixa): o conjunto é em minúsculas.
    const p1 = { ...base, id: base.id.toUpperCase() };
    const dinheiro = pagamento(FORMAS.dinheiro, '10.00', { status: 'estornado' });
    const r = lancado(
      gerar([p1, dinheiro], {
        venda: { status: 'cancelada' },
        contexto: { pagamentosTransferidos: new Set([base.id]) },
      }),
    );
    // Só o pagamento que não foi refeito gera (o dinheiro estornado da cancelada, como qualquer estornado).
    expect(contas(r).map((c) => c.pagamentoVendaId)).toEqual([dinheiro.id]);
    expect(r.anotacoes).toEqual([
      expect.objectContaining({ tipo: 'transferido_para_outra_venda', pagamentoVendaId: base.id }),
    ]);
  });

  it('as duas ordens de chegada dão uma conta só do mesmo dinheiro', () => {
    // A venda A (cancelada, P1 estornado) foi refeita como a venda B (P2 com transferido_de_id = P1).
    const vendaB = id(950);
    const p1 = pagamento(FORMAS.credito, '50.00', { status: 'estornado', parcelas: 2, taxaPct: '2' });
    const p2 = pagamento(FORMAS.credito, '50.00', { parcelas: 2, taxaPct: '2', transferidoDeId: p1.id });
    const gerarA = (transferidos: Set<string>) =>
      gerar([p1], { venda: { status: 'cancelada' }, contexto: { pagamentosTransferidos: transferidos } });
    const gerarB = (contasDoP1: ContaEsperada[]) =>
      gerar([p2], {
        venda: { id: vendaB },
        contexto: {
          contasDosOriginais: new Map(
            contasDoP1.length
              ? [
                  [
                    p1.id,
                    contasDoP1.map((k, i) => ({
                      id: id(960 + i),
                      origemItem: k.conta.origemItem ?? '',
                      valorTotal: soma(k.conta.parcelas.map((p) => p.valor)),
                      parcelaIds: k.conta.parcelas.map((_, j) => id(970 + j)),
                    })),
                  ],
                ]
              : [],
          ),
        },
      });

    // 1) A antes de B (B ainda não existe quando A passa): A gera a conta de P1 e B a religa.
    const aPrimeiro = contas(gerarA(new Set()));
    const bDepois = lancado(gerarB(aPrimeiro));
    expect(aPrimeiro).toHaveLength(1);
    expect(bDepois.lancamentos).toEqual([expect.objectContaining({ tipo: 'religar', contaId: id(960) })]);

    // 2) B antes de A (a conta de A não existia: antes de ligar a integração): B gera a conta de P2, e A, que passa
    // pelo retroativo depois, já cancelada e com P1 refeito por B, não gera nada.
    const bPrimeiro = contas(gerarB([]));
    const aDepois = lancado(gerarA(new Set([p1.id])));
    expect(bPrimeiro).toHaveLength(1);
    expect(contas(aDepois)).toEqual([]);

    // O mesmo dinheiro nas duas: as mesmas parcelas (valor, vencimento e taxa), só a chave do pagamento muda.
    const semChave = (k: ContaEsperada) => k.conta.parcelas.map((p) => [p.vencimento, p.valor, p.desconto]);
    expect(semChave(bPrimeiro[0]!)).toEqual(semChave(aPrimeiro[0]!));
  });
});

describe('financeiroDaVenda: as pendências do cadastro', () => {
  it('a forma fora do cadastro, o plano ausente e o plano inativo ou sintético', () => {
    const pg = pagamento(FORMAS.debito, '10.00');
    expect(pendencias(gerar([pg], { formas: new Map() }))[0]!.motivo).toBe('forma_desconhecida');
    const semPlano = cadastro(forma(FORMAS.debito, 'cartao_debito', { plano: null }));
    expect(pendencias(gerar([pg], { formas: semPlano }))[0]!.motivo).toBe('plano_ausente');
    for (const p of [plano(PLANO_VENDAS, { ativo: false }), plano(PLANO_VENDAS, { analitica: false })]) {
      const formas = cadastro(forma(FORMAS.debito, 'cartao_debito', { plano: p }));
      expect(pendencias(gerar([pg], { formas }))[0]!.motivo).toBe('plano_inativo');
    }
  });

  it('o valor zero ou a gorjeta maior que o pagamento', () => {
    expect(pendencias(gerar([pagamento(FORMAS.debito, '0.00')]))[0]!.motivo).toBe('valor_invalido');
    expect(
      pendencias(gerar([pagamento(FORMAS.debito, '5.00', { valorTaxaServico: '6.00' })]))[0]!.motivo,
    ).toBe('valor_invalido');
  });

  it('junta as pendências de todos os pagamentos e não lança nenhum', () => {
    const formas = cadastro(
      forma(FORMAS.debito, 'cartao_debito', { contaCorrente: null }),
      forma(FORMAS.caderneta, 'crediario', { aPrazo: true }),
      forma(FORMAS.dinheiro, 'dinheiro'),
    );
    const r = gerar(
      [
        pagamento(FORMAS.debito, '10.00'),
        pagamento(FORMAS.caderneta, '10.00'),
        pagamento(FORMAS.dinheiro, '1.00'),
      ],
      { formas },
    );
    expect(r.situacao).toBe('pendente');
    expect(pendencias(r).map((p) => p.motivo)).toEqual(['conta_corrente_ausente', 'pessoa_ausente']);
  });

  it('nunca lança: o gerador devolve o resultado mesmo com o cadastro vazio', () => {
    expect(() =>
      gerar([pagamento(FORMAS.credito, '1.00', { parcelas: 0 })], { formas: TODAS }),
    ).not.toThrow();
  });
});
