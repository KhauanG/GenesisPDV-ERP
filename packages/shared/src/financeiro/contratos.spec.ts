import { describe, expect, it } from 'vitest';
import {
  baixaLoteSchema,
  baixaParcelaSchema,
  cancelamentoParcelaSchema,
  compensacaoSchema,
  competenciaCampo,
  contaFinanceiraSchema,
  estornoBaixaSchema,
  ORIGENS_CONTA_FINANCEIRA,
  ORIGENS_CONTA_SEM_PESSOA,
  ORIGENS_CONTA_VALOR_EDITAVEL,
  PARCELAS_MAXIMO_CONTA,
  PARCELAS_MAXIMO_LOTE,
  parcelaContaSchema,
  ROTULOS_SITUACAO_PARCELA,
  SITUACOES_PARCELA_EXIBIDAS,
  totalParcelas,
} from './contratos.js';
import { limitarJurosMulta } from './juros.js';

const ID = '01a1f400-0000-7000-8000-000000000001';
const ID2 = '01a1f400-0000-7000-8000-000000000002';

const conta = (parcelas: unknown[]) => ({
  pessoaId: ID,
  descricao: 'Aluguel da loja',
  lojaId: ID,
  planoContasId: ID,
  dataLancamento: '2026-12-30',
  competencia: '2026-12',
  parcelas,
});

describe('contratos do financeiro', () => {
  it('as listas: a pessoa dispensada e o valor editável são subconjuntos das origens; Atrasada só exibida', () => {
    for (const o of [...ORIGENS_CONTA_SEM_PESSOA, ...ORIGENS_CONTA_VALOR_EDITAVEL]) {
      expect(ORIGENS_CONTA_FINANCEIRA).toContain(o);
    }
    expect(new Set(ORIGENS_CONTA_FINANCEIRA).size).toBe(ORIGENS_CONTA_FINANCEIRA.length);
    expect(Object.keys(ROTULOS_SITUACAO_PARCELA).sort()).toEqual([...SITUACOES_PARCELA_EXIBIDAS].sort());
    // `varchar(30)` da origem da conta (README da API › decisão 304).
    expect(Math.max(...ORIGENS_CONTA_FINANCEIRA.map((o) => o.length))).toBeLessThanOrEqual(30);
  });

  it('o dinheiro trafega em texto, normalizado para 2 casas, sem number', () => {
    const p = parcelaContaSchema.parse({ vencimento: '2027-01-10', valor: '1234,5' });
    expect(p).toEqual({
      vencimento: '2027-01-10',
      valor: '1234.50',
      acrescimo: '0.00',
      desconto: '0.00',
      codigoBarrasPix: null,
      observacao: null,
    });
    expect(parcelaContaSchema.safeParse({ vencimento: '2027-01-10', valor: 10 }).success).toBe(false);
    expect(parcelaContaSchema.safeParse({ vencimento: '2027-01-10', valor: '1.234,50' }).success).toBe(false);
    expect(parcelaContaSchema.safeParse({ vencimento: '2027-01-10', valor: '10.005' }).success).toBe(false);
    expect(parcelaContaSchema.safeParse({ vencimento: '2027-01-10', valor: '-1' }).success).toBe(false);
    expect(parcelaContaSchema.safeParse({ vencimento: '2027-01-10', valor: '0.00' }).success).toBe(false);
    expect(parcelaContaSchema.safeParse({ vencimento: '2027-02-30', valor: '1.00' }).success).toBe(false);
  });

  it('o desconto da parcela não passa do valor mais o acréscimo', () => {
    expect(
      parcelaContaSchema.safeParse({
        vencimento: '2027-01-10',
        valor: '10.00',
        acrescimo: '1.00',
        desconto: '11.00',
      }).success,
    ).toBe(true);
    const r = parcelaContaSchema.safeParse({ vencimento: '2027-01-10', valor: '10.00', desconto: '10.01' });
    expect(r.success).toBe(false);
    expect(r.error?.issues[0]?.path).toEqual(['desconto']);
  });

  it('a conta: de 1 a 120 parcelas, a competência no dia 1, o total pela soma das parcelas', () => {
    const uma = { vencimento: '2027-01-10', valor: '33.34' };
    const c = contaFinanceiraSchema.parse(conta([uma, { vencimento: '2027-02-10', valor: '33.33' }]));
    expect(c.competencia).toBe('2026-12-01');
    expect(c.formaPagamentoId).toBeNull();
    expect(totalParcelas(c.parcelas)).toBe('66.67');
    expect(contaFinanceiraSchema.safeParse(conta([])).success).toBe(false);
    expect(contaFinanceiraSchema.safeParse(conta(Array(PARCELAS_MAXIMO_CONTA).fill(uma))).success).toBe(true);
    expect(contaFinanceiraSchema.safeParse(conta(Array(PARCELAS_MAXIMO_CONTA + 1).fill(uma))).success).toBe(
      false,
    );
  });

  it('a competência aceita o mês ou o dia 1 e recusa outro dia', () => {
    expect(competenciaCampo.parse('2026-12-01')).toBe('2026-12-01');
    expect(competenciaCampo.safeParse('2026-12-15').success).toBe(false);
    expect(competenciaCampo.safeParse('2026-13').success).toBe(false);
  });

  it('a baixa: juros e multa não passam do valor pago mais o desconto (o abatido nunca negativo)', () => {
    const base = { dataPagamento: '2026-12-30', contaCorrenteId: ID };
    const lida = baixaParcelaSchema.parse({ ...base, valorPago: '5.00', juros: '5.00' });
    expect(lida).toMatchObject({ valorPago: '5.00', juros: '5.00', desconto: '0.00', imprimirRecibo: false });
    // A multa ausente fica ausente: a API grava a sugestão (o zero informado dispensa de propósito).
    expect(lida.multa).toBeUndefined();
    expect(baixaParcelaSchema.parse({ ...base, valorPago: '5.00', multa: '' }).multa).toBeUndefined();
    expect(baixaParcelaSchema.parse({ ...base, valorPago: '5.00', multa: '0' }).multa).toBe('0.00');
    expect(
      baixaParcelaSchema.safeParse({ ...base, valorPago: '5.00', juros: '4.00', multa: '1.01' }).success,
    ).toBe(false);
    expect(
      baixaParcelaSchema.safeParse({
        ...base,
        valorPago: '5.00',
        juros: '4.00',
        multa: '2.00',
        desconto: '1.00',
      }).success,
    ).toBe(true);
    expect(baixaParcelaSchema.safeParse({ ...base, valorPago: '0.00' }).success).toBe(false);
  });

  it('a baixa com desconto: o zod e o limitarJurosMulta usam o mesmo limite (pago + desconto)', () => {
    const base = { dataPagamento: '2026-12-30', contaCorrenteId: ID };
    // Pago 5,00, juros 8,00 e desconto 3,00: o abatido é zero, o zod aceita e o gravado com os mesmos sugeridos é igual.
    const casos = [
      { valorPago: '5.00', juros: '8.00', multa: '0.00', desconto: '3.00', aceita: true },
      { valorPago: '5.00', juros: '6.00', multa: '2.00', desconto: '3.00', aceita: true },
      { valorPago: '10.00', juros: '8.00', multa: '0.00', desconto: '8.00', aceita: true },
      { valorPago: '5.00', juros: '8.00', multa: '0.01', desconto: '3.00', aceita: false },
    ];
    for (const c of casos) {
      const r = baixaParcelaSchema.safeParse({ ...base, ...c });
      expect(r.success).toBe(c.aceita);
      const gravado = limitarJurosMulta({ juros: c.juros, multa: c.multa }, c.valorPago, c.desconto);
      // O que o zod aceita, o limitarJurosMulta grava sem cortar; o que ele recusa, o limitarJurosMulta corta.
      const iguais = gravado.juros === c.juros && gravado.multa === c.multa;
      expect(iguais).toBe(c.aceita);
    }
  });

  it('o lote: parcelas sem repetir (nem por maiúsculas), de 1 a 200', () => {
    const base = { dataPagamento: '2026-12-30', contaCorrenteId: ID };
    expect(baixaLoteSchema.safeParse({ ...base, parcelaIds: [ID, ID2] }).success).toBe(true);
    expect(baixaLoteSchema.safeParse({ ...base, parcelaIds: [ID, ID.toUpperCase()] }).success).toBe(false);
    // Os ids saem em minúsculas (a API casa com o id do banco e trava na mesma ordem).
    expect(baixaLoteSchema.parse({ ...base, parcelaIds: [ID2.toUpperCase(), ID] }).parcelaIds).toEqual([
      ID2,
      ID,
    ]);
    expect(baixaLoteSchema.safeParse({ ...base, parcelaIds: [] }).success).toBe(false);
    const ids = (n: number) =>
      Array.from({ length: n }, (_, i) => `01a1f400-0000-7000-8000-${String(i + 1).padStart(12, '0')}`);
    expect(baixaLoteSchema.safeParse({ ...base, parcelaIds: ids(PARCELAS_MAXIMO_LOTE) }).success).toBe(true);
    expect(baixaLoteSchema.safeParse({ ...base, parcelaIds: ids(PARCELAS_MAXIMO_LOTE + 1) }).success).toBe(
      false,
    );
  });

  it('o teto do dinheiro é a regex de 13 inteiros (o do numeric(15,2))', () => {
    const p = (valor: string) => parcelaContaSchema.safeParse({ vencimento: '2027-01-10', valor });
    expect(p('9999999999999.99').success).toBe(true);
    expect(p('10000000000000.00').success).toBe(false);
  });

  it('a compensação: o valor > 0, o crédito obrigatório e os juros dentro do valor compensado', () => {
    const base = { dataPagamento: '2026-12-30', creditoParcelaId: ID };
    expect(compensacaoSchema.parse({ ...base, valor: '30,00' })).toMatchObject({
      valor: '30.00',
      desconto: '0.00',
    });
    expect(compensacaoSchema.safeParse({ ...base, valor: '0' }).success).toBe(false);
    expect(compensacaoSchema.safeParse({ dataPagamento: '2026-12-30', valor: '10' }).success).toBe(false);
    expect(
      compensacaoSchema.safeParse({ ...base, valor: '5.00', juros: '4.00', multa: '1.01' }).success,
    ).toBe(false);
  });

  it('estorno e cancelamento pedem o motivo', () => {
    expect(estornoBaixaSchema.safeParse({ motivo: '  ' }).success).toBe(false);
    expect(estornoBaixaSchema.parse({ motivo: ' Pago em duplicidade ' })).toEqual({
      motivo: 'Pago em duplicidade',
    });
    expect(cancelamentoParcelaSchema.safeParse({ motivo: 'x'.repeat(256) }).success).toBe(false);
  });
});
