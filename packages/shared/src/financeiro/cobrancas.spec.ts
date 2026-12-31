import { describe, expect, it } from 'vitest';
import {
  alteracaoValorCobrancaSchema,
  cobrancaRecorrenteSchema,
  competenciasAGerar,
  descricaoDaCompetencia,
  encerramentoCobrancaSchema,
  horizonteCobranca,
  mesesDaCobranca,
  type PrazoCobranca,
  TERMINO_MESES_PADRAO,
  ultimaCompetenciaDaCobranca,
  vencimentoNaCompetencia,
} from './cobrancas.js';

const UUID = '0190a0b0-0000-7000-8000-000000000001';
const base = {
  pessoaId: UUID,
  descricaoModelo: 'Mensalidade {{mes}}/{{ano}}',
  valor: '150,00',
  diaVencimento: 10,
  primeiroMes: '2027-01',
  planoContasId: UUID,
  lojaId: UUID,
};

describe('vencimento e descrição do mês (ERP 14.3.1)', () => {
  it('o dia que o mês não tem cai no último dia dele (31 → 28/02, 29/02 no bissexto, 30/04)', () => {
    expect(vencimentoNaCompetencia('2027-01-01', 31)).toBe('2027-01-31');
    expect(vencimentoNaCompetencia('2027-02-01', 31)).toBe('2027-02-28');
    expect(vencimentoNaCompetencia('2028-02-01', 30)).toBe('2028-02-29');
    expect(vencimentoNaCompetencia('2027-04-01', 31)).toBe('2027-04-30');
    expect(vencimentoNaCompetencia('2027-03-01', 5)).toBe('2027-03-05');
  });

  it('{{mes}} com 2 dígitos e {{ano}} com 4, quantas vezes aparecerem', () => {
    expect(descricaoDaCompetencia('Mensalidade {{mes}}/{{ano}}', '2027-01-01')).toBe('Mensalidade 01/2027');
    expect(descricaoDaCompetencia('Aluguel {{ mes }} de {{ANO}} ({{mes}})', '2027-11-01')).toBe(
      'Aluguel 11 de 2027 (11)',
    );
    expect(descricaoDaCompetencia('Internet', '2027-11-01')).toBe('Internet');
  });
});

describe('os meses da recorrência', () => {
  const apos12: PrazoCobranca = {
    primeiroMes: '2027-01-01',
    diaVencimento: 31,
    terminoTipo: 'apos_n_meses',
    terminoMeses: 12,
  };

  it('após N meses: o primeiro mês e os N − 1 seguintes, de uma vez', () => {
    const meses = competenciasAGerar(apos12, null, null);
    expect(meses).toHaveLength(12);
    expect(meses[0]).toBe('2027-01-01');
    expect(meses[1]).toBe('2027-02-01');
    expect(meses[11]).toBe('2027-12-01');
    expect(mesesDaCobranca(apos12)).toBe(12);
    // O que já foi gerado não volta.
    expect(competenciasAGerar(apos12, '2027-12-01', null)).toEqual([]);
  });

  it('em data: os meses com o vencimento até a data de término (o do mês da data só se não passa dela)', () => {
    const emData: PrazoCobranca = {
      primeiroMes: '2027-01-01',
      diaVencimento: 15,
      terminoTipo: 'em_data',
      terminoData: '2027-06-14',
    };
    expect(ultimaCompetenciaDaCobranca(emData, null)).toBe('2027-05-01');
    expect(mesesDaCobranca(emData)).toBe(5);
    expect(mesesDaCobranca({ ...emData, terminoData: '2027-06-15' })).toBe(6);
    // A data antes do primeiro vencimento: nenhum mês.
    expect(mesesDaCobranca({ ...emData, terminoData: '2027-01-10' })).toBe(0);
    // O dia 31 em fevereiro vence no dia 28: a data 28/02 inclui fevereiro.
    expect(
      competenciasAGerar(
        { primeiroMes: '2027-01-01', diaVencimento: 31, terminoTipo: 'em_data', terminoData: '2027-02-28' },
        null,
        null,
      ),
    ).toEqual(['2027-01-01', '2027-02-01']);
  });

  it('indeterminado: até o mês de hoje + 3, contando da última gerada', () => {
    const ind: PrazoCobranca = { primeiroMes: '2027-01-01', diaVencimento: 5, terminoTipo: 'indeterminado' };
    expect(horizonteCobranca('2026-12-20')).toBe('2027-03-01');
    expect(competenciasAGerar(ind, null, horizonteCobranca('2026-12-20'))).toEqual([
      '2027-01-01',
      '2027-02-01',
      '2027-03-01',
    ]);
    // No dia 1º de janeiro: só abril.
    expect(competenciasAGerar(ind, '2027-03-01', horizonteCobranca('2027-01-01'))).toEqual(['2027-04-01']);
    // No mesmo mês, de novo: nada.
    expect(competenciasAGerar(ind, '2027-04-01', horizonteCobranca('2027-01-31'))).toEqual([]);
    // A última gerada antes do primeiro mês (o primeiro mês mudou para a frente): começa no primeiro, não antes.
    expect(competenciasAGerar(ind, '2026-06-01', '2027-03-01')).toEqual([
      '2027-01-01',
      '2027-02-01',
      '2027-03-01',
    ]);
    // Começando no futuro distante: nada até o horizonte chegar.
    expect(competenciasAGerar({ ...ind, primeiroMes: '2028-01-01' }, null, '2027-03-01')).toEqual([]);
    // O limite de uma vez.
    expect(competenciasAGerar({ ...ind, primeiroMes: '2010-01-01' }, null, '2027-03-01', 120)).toHaveLength(
      120,
    );
    expect(mesesDaCobranca(ind)).toBeNull();
  });
});

describe('cobrancaRecorrenteSchema (ERP 14.3.1)', () => {
  it('o término que não é o escolhido sai nulo; a competência aaaa-mm vira o dia 1; o padrão do modal é 12', () => {
    // O "após 12" do ERP 14.3.1 (o modal abre com ele).
    expect(TERMINO_MESES_PADRAO).toBe(12);
    const r = cobrancaRecorrenteSchema.parse({
      ...base,
      terminoTipo: 'apos_n_meses',
      terminoMeses: 12,
      terminoData: '2027-12-31',
    });
    expect(r).toMatchObject({
      valor: '150.00',
      primeiroMes: '2027-01-01',
      terminoMeses: 12,
      terminoData: null,
      formaPagamentoId: null,
    });
    const ind = cobrancaRecorrenteSchema.parse({ ...base, terminoTipo: 'indeterminado', terminoMeses: 5 });
    expect(ind.terminoMeses).toBeNull();
  });

  it('recusa o dia fora de 1–31, o valor zero, o N fora de 1–120 e o término sem o seu campo', () => {
    const erro = (c: Record<string, unknown>) =>
      cobrancaRecorrenteSchema.safeParse({ ...base, terminoTipo: 'apos_n_meses', terminoMeses: 12, ...c })
        .error?.issues[0]?.message;
    expect(erro({ diaVencimento: 0 })).toBe('O dia do vencimento vai de 1 a 31');
    expect(erro({ diaVencimento: 32 })).toBe('O dia do vencimento vai de 1 a 31');
    expect(erro({ valor: '0' })).toBeDefined();
    expect(erro({ terminoMeses: 121 })).toBe('De 1 a 120 meses');
    expect(erro({ terminoMeses: null })).toBe('Informe a quantidade de meses');
    expect(erro({ terminoTipo: 'em_data', terminoMeses: null })).toBe('Informe a data de término');
    expect(erro({ terminoTipo: 'em_data', terminoData: '2026-12-31' })).toBe(
      'A data de término é antes do primeiro vencimento',
    );
    expect(erro({ terminoTipo: 'em_data', terminoData: '2040-01-31' })).toMatch(/Até 120 meses/);
  });

  it('alterar o valor e encerrar: a versão, a competência e o motivo', () => {
    expect(alteracaoValorCobrancaSchema.parse({ versao: 1, valor: '99,90', aPartirDe: '2027-03' })).toEqual({
      versao: 1,
      valor: '99.90',
      aPartirDe: '2027-03-01',
    });
    expect(
      encerramentoCobrancaSchema.safeParse({ versao: 1, aPartirDe: '2027-03', motivo: 'x' }).success,
    ).toBe(false);
    expect(
      encerramentoCobrancaSchema.parse({ versao: 1, aPartirDe: '2027-03-01', motivo: '  Cliente saiu ' })
        .motivo,
    ).toBe('Cliente saiu');
  });
});
