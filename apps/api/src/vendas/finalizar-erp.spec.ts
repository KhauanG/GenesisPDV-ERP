/**
 * As parcelas mensais que o Finalizar da venda do ERP completa (F3-B57; ERP 15.4.2; `vendas.gera_datas_parcelamento`;
 * README › decisão 284), com datas fixas: a primeira um mês depois do dia da venda, o dia que não existe no mês cai no
 * último (fevereiro comum e bissexto, os meses de 30 dias), a virada do ano e os centavos com a sobra na primeira. A
 * gravação, a chave desligada e os vencimentos vindos da tela estão em `test/integracao/finalizar-venda-erp.test.ts`.
 */
import { describe, expect, it } from 'vitest';
import { parcelasMensais } from './finalizar-erp.js';

const datas = (dia: string, parcelas: number) =>
  parcelasMensais(dia, '100.00', parcelas).map((p) => p.vencimento);

describe('parcelasMensais: os vencimentos', () => {
  it('um mês depois do dia da venda, mês a mês', () => {
    expect(datas('2027-03-10', 3)).toEqual(['2027-04-10', '2027-05-10', '2027-06-10']);
  });

  it('o dia que não existe no mês cai no último, e o mês seguinte volta ao dia da venda', () => {
    expect(datas('2027-01-31', 3)).toEqual(['2027-02-28', '2027-03-31', '2027-04-30']);
    // 2028 é bissexto.
    expect(datas('2028-01-31', 2)).toEqual(['2028-02-29', '2028-03-31']);
    expect(datas('2027-01-29', 1)).toEqual(['2027-02-28']);
    expect(datas('2027-08-31', 2)).toEqual(['2027-09-30', '2027-10-31']);
  });

  it('a virada do ano', () => {
    expect(datas('2027-11-30', 3)).toEqual(['2027-12-30', '2028-01-30', '2028-02-29']);
  });
});

describe('parcelasMensais: os valores', () => {
  it('em centavos, com a sobra na primeira; a soma é o valor do pagamento', () => {
    expect(parcelasMensais('2027-03-10', '100.00', 3).map((p) => [p.numero, p.valor])).toEqual([
      [1, '33.34'],
      [2, '33.33'],
      [3, '33.33'],
    ]);
    expect(parcelasMensais('2027-03-10', '0.05', 2).map((p) => p.valor)).toEqual(['0.03', '0.02']);
    const p = parcelasMensais('2027-03-10', '1234.57', 7);
    expect(p.reduce((s, x) => s + Math.round(Number(x.valor) * 100), 0)).toBe(123457);
    expect(new Set(p.slice(1).map((x) => x.valor)).size).toBe(1);
  });

  it('parcelas abaixo de 1 viram uma só, com o valor inteiro', () => {
    expect(parcelasMensais('2027-03-10', '50.00', 0)).toEqual([
      { numero: 1, vencimento: '2027-04-10', valor: '50.00' },
    ]);
  });
});
