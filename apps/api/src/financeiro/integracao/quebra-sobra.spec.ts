import { describe, expect, it } from 'vitest';
import {
  itemAutomatica,
  itemConferencia,
  quebraSobraDoFechamento,
  type ContaGravadaDoFechamento,
  type ContextoQuebraSobra,
  type FechamentoDoFinanceiro,
  type OperacaoQuebraSobra,
} from './quebra-sobra.js';

// Os vetores do gerador puro da quebra e da sobra de caixa (F4-B18; plano da Fase 4 › F4-B18; D297). Ids inventados.
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const FECHAMENTO = id(1);
const SESSAO = id(2);
const LOJA = id(3);
const CAIXA_LOJA = id(10);
const PLANO_QUEBRA = id(20);
const PLANO_SOBRA = id(21);
const DINHEIRO = id(100);
const DINHEIRO_2 = id(101);
const DEBITO = id(102);
const CONFERIDO_EM = '2027-01-02T13:45:10.123456Z';

const fechamento = (formas: FechamentoDoFinanceiro['formas']): FechamentoDoFinanceiro => ({
  id: FECHAMENTO,
  sessaoCaixaId: SESSAO,
  lojaId: LOJA,
  lojaCodigo: 1,
  numeroCaixa: 2,
  diaOperacional: '2027-01-01',
  formas,
});
const forma = (formaPagamentoId: string, tipoForma: string, diferenca: string) => ({
  formaPagamentoId,
  descricaoForma: tipoForma,
  tipoForma,
  diferenca,
});
const contexto = (extra: Partial<ContextoQuebraSobra> = {}): ContextoQuebraSobra => ({
  automatica: false,
  caixaLoja: { id: CAIXA_LOJA, ativa: true },
  planoQuebra: { id: PLANO_QUEBRA, ativo: true, analitica: true },
  planoSobra: { id: PLANO_SOBRA, ativo: true, analitica: true },
  contasGravadas: [],
  ...extra,
});
const gravada = (
  n: number,
  origemItem: string,
  viva = true,
  baixas = [id(900 + n)],
): ContaGravadaDoFechamento => ({
  id: id(500 + n),
  codigo: n,
  origemItem,
  viva,
  baixasValidas: viva ? baixas : [],
});
const conferencia = (...formas: [string, string][]) => ({
  conferidoEm: CONFERIDO_EM,
  formas: formas.map(([formaPagamentoId, diferenca]) => ({ formaPagamentoId, diferenca })),
});
const operacoes = (r: ReturnType<typeof quebraSobraDoFechamento>): OperacaoQuebraSobra[] => {
  if (r.situacao !== 'lancar') throw new Error(`esperava lancar, veio ${r.situacao}`);
  return r.operacoes;
};
const criada = (ops: OperacaoQuebraSobra[]) => {
  const c = ops.filter((o) => o.tipo === 'criar');
  expect(c).toHaveLength(1);
  return c[0] as Extract<OperacaoQuebraSobra, { tipo: 'criar' }>;
};

describe('quebraSobraDoFechamento (F4-B18)', () => {
  it('a conferência com R$ 5,00 a menos no dinheiro: a quebra a pagar, quitada na "Caixa – loja" no dia operacional', () => {
    const r = quebraSobraDoFechamento(
      fechamento([forma(DINHEIRO, 'dinheiro', '-1.50'), forma(DEBITO, 'debito', '0.00')]),
      conferencia([DINHEIRO, '-5.00'], [DEBITO, '0.00']),
      contexto(),
    );
    const c = criada(operacoes(r));
    expect(c).toMatchObject({ origemItem: `conferencia:${CONFERIDO_EM}`, natureza: 'quebra', valor: '5.00' });
    expect(c.conta).toMatchObject({
      tipo: 'pagar',
      origem: 'fechamento_caixa',
      origemId: FECHAMENTO,
      origemItem: `conferencia:${CONFERIDO_EM}`,
      pessoaId: null,
      descricao: 'Quebra de caixa – caixa 02 – 01/01 (conferência)',
      documento: 'L01-C02 2027-01-01',
      lojaId: LOJA,
      planoContasId: PLANO_QUEBRA,
      dataLancamento: '2027-01-01',
      competencia: '2027-01-01',
      formaPagamentoId: DINHEIRO,
      contaCorrentePrevistaId: CAIXA_LOJA,
      parcelas: [{ vencimento: '2027-01-01', valor: '5.00', formaPagamentoId: DINHEIRO }],
    });
    expect(c.baixa).toEqual({
      dataPagamento: '2027-01-01',
      valorPago: '5.00',
      juros: '0.00',
      multa: '0.00',
      desconto: '0.00',
      contaCorrenteId: CAIXA_LOJA,
      formaPagamentoId: DINHEIRO,
      origem: 'fechamento',
    });
    expect(r).toMatchObject({ vigentes: [`conferencia:${CONFERIDO_EM}`] });
  });

  it('a sobra: a receber no plano sobra_caixa; a diferença vem da conferência, não do que o operador contou', () => {
    const c = criada(
      operacoes(
        quebraSobraDoFechamento(
          fechamento([forma(DINHEIRO, 'dinheiro', '-3.00')]),
          conferencia([DINHEIRO, '2.35']),
          contexto(),
        ),
      ),
    );
    expect(c).toMatchObject({ natureza: 'sobra', valor: '2.35' });
    expect(c.conta).toMatchObject({
      tipo: 'receber',
      planoContasId: PLANO_SOBRA,
      descricao: 'Sobra de caixa – caixa 02 – 01/01 (conferência)',
    });
  });

  it('diferença zero no dinheiro não lança; a do cartão nunca lança (D297)', () => {
    const r = quebraSobraDoFechamento(
      fechamento([forma(DINHEIRO, 'dinheiro', '0.00'), forma(DEBITO, 'debito', '-10.00')]),
      conferencia([DINHEIRO, '0.00'], [DEBITO, '-10.00']),
      contexto(),
    );
    expect(r).toEqual({ situacao: 'lancar', operacoes: [], vigentes: [] });
  });

  it('duas formas de dinheiro: a conferência lança uma conta pela soma, sem forma', () => {
    const c = criada(
      operacoes(
        quebraSobraDoFechamento(
          fechamento([forma(DINHEIRO, 'dinheiro', '0.00'), forma(DINHEIRO_2, 'dinheiro', '0.00')]),
          conferencia([DINHEIRO, '-4.00'], [DINHEIRO_2, '1.50']),
          contexto(),
        ),
      ),
    );
    expect(c).toMatchObject({ natureza: 'quebra', valor: '2.50' });
    expect(c.conta.formaPagamentoId).toBeNull();
    expect(c.baixa.formaPagamentoId).toBeNull();
  });

  it('refazer: a conta da conferência anterior é estornada e a nova lançada; a já estornada fica como está', () => {
    const r = quebraSobraDoFechamento(
      fechamento([forma(DINHEIRO, 'dinheiro', '0.00')]),
      conferencia([DINHEIRO, '-1.00']),
      contexto({
        contasGravadas: [
          gravada(1, 'conferencia:2027-01-02T10:00:00.000000Z', false),
          gravada(2, 'conferencia:2027-01-02T11:00:00.000000Z'),
        ],
      }),
    );
    const ops = operacoes(r);
    expect(ops.map((o) => o.tipo)).toEqual(['estornar', 'criar']);
    expect(ops[0]).toEqual({
      tipo: 'estornar',
      contaId: id(502),
      codigo: 2,
      origemItem: 'conferencia:2027-01-02T11:00:00.000000Z',
      baixaIds: [id(902)],
    });
  });

  it('refazer com o valor certo: só o estorno (a quebra some)', () => {
    const ops = operacoes(
      quebraSobraDoFechamento(
        fechamento([forma(DINHEIRO, 'dinheiro', '0.00')]),
        conferencia([DINHEIRO, '0.00']),
        contexto({ contasGravadas: [gravada(1, 'conferencia:2027-01-02T11:00:00.000000Z')] }),
      ),
    );
    expect(ops.map((o) => o.tipo)).toEqual(['estornar']);
  });

  it('reaplicar a mesma revisão não faz nada (a conta já existe pela chave)', () => {
    const r = quebraSobraDoFechamento(
      fechamento([forma(DINHEIRO, 'dinheiro', '0.00')]),
      conferencia([DINHEIRO, '-5.00']),
      contexto({ contasGravadas: [gravada(3, itemConferencia(CONFERIDO_EM))] }),
    );
    expect(r).toEqual({ situacao: 'lancar', operacoes: [], vigentes: [itemConferencia(CONFERIDO_EM)] });
  });

  it('a automática (sem conferência): uma conta por forma de dinheiro pelo contado no fechamento', () => {
    const ops = operacoes(
      quebraSobraDoFechamento(
        fechamento([
          forma(DINHEIRO, 'dinheiro', '-1.50'),
          forma(DINHEIRO_2, 'dinheiro', '0.00'),
          forma(DEBITO, 'debito', '3.00'),
        ]),
        null,
        contexto({ automatica: true }),
      ),
    );
    const c = criada(ops);
    expect(c).toMatchObject({ origemItem: `automatica:${DINHEIRO}`, natureza: 'quebra', valor: '1.50' });
    expect(c.conta.descricao).toBe('Quebra de caixa – caixa 02 – 01/01 (contado no fechamento)');
    expect(c.conta.formaPagamentoId).toBe(DINHEIRO);
  });

  it('a automática com as duas formas de dinheiro com diferença: duas contas, cada uma com a sua forma e o seu sinal', () => {
    const ops = operacoes(
      quebraSobraDoFechamento(
        fechamento([
          forma(DINHEIRO, 'dinheiro', '-1.50'),
          forma(DINHEIRO_2, 'dinheiro', '0.75'),
          forma(DEBITO, 'debito', '3.00'),
        ]),
        null,
        contexto({ automatica: true }),
      ),
    );
    const criadas = ops.filter(
      (o): o is Extract<OperacaoQuebraSobra, { tipo: 'criar' }> => o.tipo === 'criar',
    );
    expect(ops).toHaveLength(2);
    expect(
      criadas.map((o) => ({
        origemItem: o.origemItem,
        natureza: o.natureza,
        valor: o.valor,
        tipo: o.conta.tipo,
        plano: o.conta.planoContasId,
        forma: o.conta.formaPagamentoId,
      })),
    ).toEqual([
      {
        origemItem: `automatica:${DINHEIRO}`,
        natureza: 'quebra',
        valor: '1.50',
        tipo: 'pagar',
        plano: PLANO_QUEBRA,
        forma: DINHEIRO,
      },
      {
        origemItem: `automatica:${DINHEIRO_2}`,
        natureza: 'sobra',
        valor: '0.75',
        tipo: 'receber',
        plano: PLANO_SOBRA,
        forma: DINHEIRO_2,
      },
    ]);
  });

  it('sem conferência e sem a automática: nada', () => {
    expect(
      quebraSobraDoFechamento(fechamento([forma(DINHEIRO, 'dinheiro', '-1.50')]), null, contexto()),
    ).toEqual({ situacao: 'lancar', operacoes: [], vigentes: [] });
  });

  it('a primeira conferência substitui a automática (estorna e lança a sua)', () => {
    const ops = operacoes(
      quebraSobraDoFechamento(
        fechamento([forma(DINHEIRO, 'dinheiro', '-1.50')]),
        conferencia([DINHEIRO, '-1.00']),
        contexto({ automatica: true, contasGravadas: [gravada(1, itemAutomatica(DINHEIRO))] }),
      ),
    );
    expect(
      ops.map((o) => (o.tipo === 'estornar' ? `estornar ${o.origemItem}` : `criar ${o.origemItem}`)),
    ).toEqual([`estornar automatica:${DINHEIRO}`, `criar conferencia:${CONFERIDO_EM}`]);
  });

  it('o cadastro que falta para a conta nova é pendência, e nada (nem o estorno) acontece', () => {
    const f = fechamento([forma(DINHEIRO, 'dinheiro', '0.00')]);
    const anterior = [gravada(1, 'conferencia:2027-01-02T11:00:00.000000Z')];
    expect(
      quebraSobraDoFechamento(
        f,
        conferencia([DINHEIRO, '-1.00']),
        contexto({ caixaLoja: null, contasGravadas: anterior }),
      ),
    ).toMatchObject({ situacao: 'pendente', pendencias: [{ motivo: 'conta_corrente_ausente' }] });
    expect(
      quebraSobraDoFechamento(
        f,
        conferencia([DINHEIRO, '-1.00']),
        contexto({ caixaLoja: { id: CAIXA_LOJA, ativa: false } }),
      ),
    ).toMatchObject({ situacao: 'pendente', pendencias: [{ motivo: 'conta_corrente_inativa' }] });
    expect(
      quebraSobraDoFechamento(f, conferencia([DINHEIRO, '-1.00']), contexto({ planoQuebra: null })),
    ).toMatchObject({ situacao: 'pendente', pendencias: [{ motivo: 'plano_ausente' }] });
    expect(
      quebraSobraDoFechamento(
        f,
        conferencia([DINHEIRO, '1.00']),
        contexto({ planoSobra: { id: PLANO_SOBRA, ativo: false, analitica: true } }),
      ),
    ).toMatchObject({ situacao: 'pendente', pendencias: [{ motivo: 'plano_inativo' }] });
    // O plano da quebra inativo não impede a sobra.
    expect(
      quebraSobraDoFechamento(
        f,
        conferencia([DINHEIRO, '1.00']),
        contexto({ planoQuebra: { id: PLANO_QUEBRA, ativo: false, analitica: true } }),
      ).situacao,
    ).toBe('lancar');
  });

  it('só o estorno (a diferença zerou) não depende do cadastro', () => {
    const ops = operacoes(
      quebraSobraDoFechamento(
        fechamento([forma(DINHEIRO, 'dinheiro', '0.00')]),
        conferencia([DINHEIRO, '0.00']),
        contexto({ caixaLoja: null, planoQuebra: null, contasGravadas: [gravada(1, itemConferencia('x'))] }),
      ),
    );
    expect(ops.map((o) => o.tipo)).toEqual(['estornar']);
  });
});
