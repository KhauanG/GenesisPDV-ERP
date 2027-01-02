import { describe, expect, it } from 'vitest';
import { dec } from '@genesis/shared';
import {
  encargosDivergem,
  planejarRecebimento,
  type ItemRecebimento,
  type PagamentoDoRecebimento,
  type ParcelaNaNuvem,
} from './recebimento-crediario.js';

// Os vetores do planejamento puro do recebimento de crediário (F4-B25; PDV 16.13, SYNC 9.25). Ids inventados.
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const P1 = id(1);
const P2 = id(2);
const P3 = id(3);

const pagamento = (n: number, valor: string, tipoForma = 'dinheiro'): PagamentoDoRecebimento => ({
  id: id(100 + n),
  sequencia: n,
  formaPagamentoId: id(200 + n),
  descricaoForma: tipoForma,
  tipoForma,
  valor,
  parcelas: 1,
  taxaPct: '0',
});
const item = (parcelaId: string, principal: string, juros = '0.00', multa = '0.00'): ItemRecebimento => ({
  parcelaId,
  principal,
  juros,
  multa,
});
const nuvem = (linhas: [string, ParcelaNaNuvem][]) => new Map(linhas);
const aberta = (saldo: string): ParcelaNaNuvem => ({ baixavel: true, saldo });

describe('planejarRecebimento', () => {
  it('o critério do PDV 16.13: R$ 150 em 3 × R$ 100 quita a 1ª e deixa R$ 50 na 2ª', () => {
    // O caixa aloca (alocarRecebimento) só o que recebeu: a 1ª inteira e R$ 50 da 2ª.
    const p = planejarRecebimento(
      [item(P1, '100.00'), item(P2, '50.00')],
      '0',
      [pagamento(1, '150.00')],
      nuvem([
        [P1, aberta('100.00')],
        [P2, aberta('100.00')],
        [P3, aberta('100.00')],
      ]),
    );
    expect(p.baixas).toEqual([
      expect.objectContaining({ parcelaId: P1, valorPago: '100.00', juros: '0.00', multa: '0.00' }),
      expect.objectContaining({ parcelaId: P2, valorPago: '50.00' }),
    ]);
    expect(p.excedente).toBe('0.00');
  });

  it('os juros e a multa saem primeiro, e o desconto do recebimento abate os encargos', () => {
    const p = planejarRecebimento(
      [item(P1, '100.00', '5.00', '2.00')],
      '3.00',
      [pagamento(1, '104.00')],
      nuvem([[P1, aberta('100.00')]]),
    );
    expect(p.baixas).toEqual([
      expect.objectContaining({ valorPago: '104.00', juros: '5.00', multa: '2.00', desconto: '3.00' }),
    ]);
    expect(p.excedente).toBe('0.00');
  });

  it('dois pagamentos no mesmo item: os encargos no primeiro pedaço, o principal no resto', () => {
    const p = planejarRecebimento(
      [item(P1, '100.00', '4.00', '0.00')],
      '0',
      [pagamento(1, '30.00'), pagamento(2, '74.00', 'pix')],
      nuvem([[P1, aberta('100.00')]]),
    );
    expect(p.baixas).toEqual([
      expect.objectContaining({ pagamentoId: id(101), valorPago: '30.00', juros: '4.00' }),
      expect.objectContaining({ pagamentoId: id(102), valorPago: '74.00', juros: '0.00' }),
    ]);
  });

  it('a parcela paga em parte no escritório: a baixa até o saldo, o resto no excedente', () => {
    const p = planejarRecebimento(
      [item(P1, '100.00', '2.00')],
      '0',
      [pagamento(1, '102.00')],
      nuvem([[P1, aberta('60.00')]]),
    );
    expect(p.baixas).toEqual([expect.objectContaining({ valorPago: '62.00', juros: '2.00' })]);
    expect(p.excedente).toBe('40.00');
    expect(p.excedentes).toEqual([{ pagamentoId: id(101), valor: '40.00' }]);
    expect(p.itens[0]).toMatchObject({ baixado: '62.00', excedente: '40.00', motivo: 'acima_do_saldo' });
  });

  it('a parcela já quitada (outro caixa offline) e a desconhecida vão inteiras para o excedente', () => {
    const p = planejarRecebimento(
      [item(P1, '100.00', '1.00'), item(P2, '50.00'), item(P3, '30.00')],
      '0',
      [pagamento(1, '181.00')],
      nuvem([
        [P1, aberta('0.00')],
        [P2, aberta('50.00')],
      ]),
    );
    expect(p.baixas).toEqual([expect.objectContaining({ parcelaId: P2, valorPago: '50.00' })]);
    expect(p.excedente).toBe('131.00');
    expect(p.itens.map((i) => i.motivo)).toEqual(['parcela_quitada', null, 'parcela_desconhecida']);
  });

  it('a parcela não baixável e a de outra pessoa guardam o motivo', () => {
    const p = planejarRecebimento(
      [item(P1, '10.00'), item(P2, '20.00')],
      '0',
      [pagamento(1, '30.00')],
      nuvem([
        [P1, { baixavel: false, motivo: 'parcela_nao_baixavel' }],
        [P2, { baixavel: false, motivo: 'parcela_de_outra_pessoa' }],
      ]),
    );
    expect(p.baixas).toEqual([]);
    expect(p.excedente).toBe('30.00');
    expect(p.itens.map((i) => i.motivo)).toEqual(['parcela_nao_baixavel', 'parcela_de_outra_pessoa']);
  });

  it('o excedente fica no pagamento que trouxe o dinheiro, na ordem da sequência', () => {
    const p = planejarRecebimento(
      [item(P1, '50.00'), item(P2, '50.00')],
      '0',
      [pagamento(1, '50.00'), pagamento(2, '50.00', 'cartao_debito')],
      nuvem([
        [P1, aberta('50.00')],
        [P2, aberta('20.00')],
      ]),
    );
    expect(p.excedentes).toEqual([{ pagamentoId: id(102), valor: '30.00' }]);
  });

  it('o dinheiro acima da soma dos itens também vai para o excedente', () => {
    const p = planejarRecebimento(
      [item(P1, '10.00')],
      '0',
      [pagamento(1, '15.00')],
      nuvem([[P1, aberta('10.00')]]),
    );
    expect(p.excedente).toBe('5.00');
    expect(p.acimaDosItens).toBe('5.00');
  });

  it('o desconto com o item pago em dois pagamentos: entra só no primeiro pedaço, sem abater acima do saldo', () => {
    // O primeiro pagamento (R$ 1,00) cobre só parte dos juros: com o desconto de R$ 3,00, abate R$ 4,00 de juros e
    // nada do principal; o segundo paga o R$ 1,00 de juros que falta e o principal inteiro.
    const saldo = '100.00';
    const p = planejarRecebimento(
      [item(P1, '100.00', '5.00')],
      '3.00',
      [pagamento(1, '1.00'), pagamento(2, '101.00', 'pix')],
      nuvem([[P1, aberta(saldo)]]),
    );
    expect(p.baixas).toEqual([
      expect.objectContaining({
        pagamentoId: id(101),
        valorPago: '1.00',
        juros: '4.00',
        multa: '0.00',
        desconto: '3.00',
      }),
      expect.objectContaining({
        pagamentoId: id(102),
        valorPago: '101.00',
        juros: '1.00',
        multa: '0.00',
        desconto: '0.00',
      }),
    ]);
    const abatidos = p.baixas.map((b) =>
      dec(b.valorPago).minus(dec(b.juros)).minus(dec(b.multa)).plus(dec(b.desconto)),
    );
    expect(abatidos.every((a) => !a.lt(0) && !a.gt(dec(saldo)))).toBe(true);
    expect(abatidos.reduce((t, a) => t.plus(a), dec(0)).toFixed(2)).toBe(saldo);
    expect(p.baixas.every((b) => dec(b.valorPago).gt(0))).toBe(true);
    expect(p.excedente).toBe('0.00');
  });
});

describe('encargosDivergem', () => {
  const sugestao = { juros: '8.00', multa: '2.00' };

  it('os encargos iguais aos da nuvem não divergem', () => {
    expect(encargosDivergem(item(P1, '100.00', '8.00', '2.00'), sugestao)).toBe(false);
  });

  it('o pagamento menor que os juros da parcela atrasada não diverge (o caixa corta os encargos pelo valor)', () => {
    // R$ 5,00 contra R$ 8,00 de juros e R$ 2,00 de multa: o alocarRecebimento manda juros 5,00 e multa 0,00.
    expect(encargosDivergem(item(P1, '0.00', '5.00', '0.00'), sugestao)).toBe(false);
  });

  it('o dinheiro que acaba entre os juros e a multa não diverge', () => {
    expect(encargosDivergem(item(P1, '0.00', '8.00', '1.00'), sugestao)).toBe(false);
  });

  it('os juros do caixa diferentes dos da nuvem divergem, com ou sem o valor cortado', () => {
    expect(encargosDivergem(item(P1, '100.00', '2.00', '2.00'), sugestao)).toBe(true);
    expect(encargosDivergem(item(P1, '100.00', '8.00', '0.00'), sugestao)).toBe(true);
    // R$ 5,00 pagos, mas o caixa pôs R$ 3,00 nos juros: a nuvem poria os R$ 5,00 nos juros.
    expect(encargosDivergem(item(P1, '2.00', '3.00', '0.00'), sugestao)).toBe(true);
    expect(encargosDivergem(item(P1, '0.00', '0.00', '0.00'), { juros: '0.00', multa: '0.00' })).toBe(false);
    expect(encargosDivergem(item(P1, '100.00', '2.00'), { juros: '0.00', multa: '0.00' })).toBe(true);
  });
});
