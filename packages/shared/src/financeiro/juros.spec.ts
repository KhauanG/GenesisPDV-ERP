import { describe, expect, it } from 'vitest';
import { dec } from '../decimal.js';
import { gerador } from '../gerador.teste.js';
import {
  baixaValida,
  jurosMulta,
  limitarJurosMulta,
  maximoValorPago,
  resumoBaixas,
  valorAbatido,
  type BaixaResumo,
  type EntradaJurosMulta,
} from './juros.js';
import { lerVetor } from './vetores.teste.js';

interface CasoJuros extends EntradaJurosMulta {
  nome: string;
  esperado: { juros: string; multa: string; diasJuros: number };
}
interface CasoLimitar {
  nome: string;
  sugerido: { juros: string; multa: string };
  valorPago: string;
  desconto: string;
  esperado: { juros: string; multa: string; valorAbatido: string };
}
type Passo =
  | {
      tipo: 'baixa';
      dataPagamento: string;
      valorPago: string;
      desconto: string;
      esperado: {
        jurosSugerido: string;
        multaSugerida: string;
        juros: string;
        multa: string;
        valorAbatido: string;
        saldoDepois: string;
      };
    }
  | { tipo: 'estorno'; baixa: number; esperado: { saldoDepois: string } };
interface Sequencia {
  nome: string;
  valorLiquido: string;
  vencimento: string;
  jurosMesPct: string;
  multaPct: string;
  passos: Passo[];
}

const VETORES = lerVetor<{ jurosMulta: CasoJuros[]; limitar: CasoLimitar[]; sequencias: Sequencia[] }>(
  'juros-multa.vetores.json',
);

/** A sugestão pelo resumo das baixas, como a API e o caixa farão. */
const sugestao = (
  resumo: ReturnType<typeof resumoBaixas>,
  vencimento: string,
  dataPagamento: string,
  jurosMesPct: string,
  multaPct: string,
) =>
  jurosMulta({
    saldoPrincipal: resumo.saldo,
    vencimento,
    inicioJuros: resumo.inicioJuros,
    jurosPagosPeriodo: resumo.jurosPagosPeriodo,
    multaJaPaga: resumo.multaPaga,
    dataPagamento,
    jurosMesPct,
    multaPct,
  });

/**
 * Uma sugestão e uma baixa sobre a parcela, como o F4-B8 e o recebimento de crediário farão: o resumo das baixas
 * válidas, os juros e a multa do dia e o que a baixa grava.
 */
function baixar(
  liquido: string,
  vencimento: string,
  baixas: readonly BaixaResumo[],
  dataPagamento: string,
  valorPago: string,
  desconto: string,
  jurosMesPct: string,
  multaPct: string,
) {
  const resumo = resumoBaixas(liquido, baixas);
  const sugerido = sugestao(resumo, vencimento, dataPagamento, jurosMesPct, multaPct);
  const gravado = limitarJurosMulta(sugerido, valorPago, desconto);
  return { resumo, sugerido, gravado };
}

describe('juros-multa.vetores.json (o caixa confere os mesmos no F4-B26)', () => {
  it.each(VETORES.jurosMulta)('sugestão: $nome', ({ nome: _nome, esperado, ...entrada }) => {
    expect(jurosMulta(entrada)).toEqual(esperado);
  });

  it.each(VETORES.limitar)('gravado: $nome', (c) => {
    expect(limitarJurosMulta(c.sugerido, c.valorPago, c.desconto)).toEqual(c.esperado);
  });

  it.each(VETORES.sequencias)('sequência: $nome', (s) => {
    const baixas: BaixaResumo[] = [];
    for (const passo of s.passos) {
      if (passo.tipo === 'estorno') {
        baixas[passo.baixa]!.estornada = true;
        expect(resumoBaixas(s.valorLiquido, baixas).saldo).toBe(passo.esperado.saldoDepois);
        continue;
      }
      const { sugerido, gravado } = baixar(
        s.valorLiquido,
        s.vencimento,
        baixas,
        passo.dataPagamento,
        passo.valorPago,
        passo.desconto,
        s.jurosMesPct,
        s.multaPct,
      );
      expect(sugerido.juros).toBe(passo.esperado.jurosSugerido);
      expect(sugerido.multa).toBe(passo.esperado.multaSugerida);
      expect(gravado).toEqual({
        juros: passo.esperado.juros,
        multa: passo.esperado.multa,
        valorAbatido: passo.esperado.valorAbatido,
      });
      baixas.push({
        dataPagamento: passo.dataPagamento,
        valorPago: passo.valorPago,
        juros: gravado.juros,
        multa: gravado.multa,
        desconto: passo.desconto,
      });
      expect(resumoBaixas(s.valorLiquido, baixas).saldo).toBe(passo.esperado.saldoDepois);
    }
  });
});

describe('resumo das baixas', () => {
  it('só as válidas contam: a estornada e o estorno saem juntos', () => {
    const original: BaixaResumo = {
      dataPagamento: '2026-03-30',
      valorPago: '50.00',
      juros: '1.33',
      multa: '2.00',
      desconto: '0',
      estornada: true,
    };
    const estorno: BaixaResumo = {
      dataPagamento: '2026-04-02',
      valorPago: '-50.00',
      juros: '-1.33',
      multa: '-2.00',
      desconto: '0',
      estornoDeId: 'baixa-original',
    };
    const outra: BaixaResumo = {
      dataPagamento: '2026-04-05',
      valorPago: '10.00',
      juros: '0',
      multa: '0',
      desconto: '0',
    };
    expect(baixaValida(original)).toBe(false);
    expect(baixaValida(estorno)).toBe(false);
    expect(baixaValida(outra)).toBe(true);
    expect(resumoBaixas('100.00', [original, estorno, outra])).toEqual({
      saldo: '90.00',
      valorPago: '10.00',
      baixasValidas: 1,
      inicioJuros: '2026-04-05',
      jurosPagosPeriodo: '0.00',
      multaPaga: '0.00',
    });
    expect(resumoBaixas('100.00', [])).toEqual({
      saldo: '100.00',
      valorPago: '0.00',
      baixasValidas: 0,
      inicioJuros: null,
      jurosPagosPeriodo: '0.00',
      multaPaga: '0.00',
    });
  });

  it('a baixa sem principal não abre período: os juros dela contam só se forem depois da última com principal', () => {
    const baixa = (dataPagamento: string, valorPago: string, juros: string, multa = '0'): BaixaResumo => ({
      dataPagamento,
      valorPago,
      juros,
      multa,
      desconto: '0',
    });
    // Só juros em 10/04 e 20/04, principal em 15/04: o período começa em 15/04, e só os juros de 20/04 contam.
    const r = resumoBaixas('100.00', [
      baixa('2026-04-10', '1.00', '1.00'),
      baixa('2026-04-15', '50.00', '0.50', '2.00'),
      baixa('2026-04-20', '0.30', '0.30'),
    ]);
    expect(r).toEqual({
      saldo: '52.50',
      valorPago: '47.50',
      baixasValidas: 3,
      inicioJuros: '2026-04-15',
      jurosPagosPeriodo: '0.30',
      multaPaga: '2.00',
    });
    // A do mesmo dia da que abriu o período fica no período anterior (já encerrado por ela).
    expect(
      resumoBaixas('100.00', [baixa('2026-04-15', '50.00', '0.50'), baixa('2026-04-15', '0.10', '0.10')])
        .jurosPagosPeriodo,
    ).toBe('0.00');
  });

  it('o abatido é pago − juros − multa + desconto (a coluna gerada)', () => {
    expect(valorAbatido({ valorPago: '100.00', juros: '1.33', multa: '2.00', desconto: '3.33' })).toBe(
      '100.00',
    );
  });

  it('o valor pago máximo é saldo + juros + multa − desconto, nunca negativo', () => {
    expect(maximoValorPago('100.00', '1.33', '2.00', '0')).toBe('103.33');
    expect(maximoValorPago('100.00', '1.33', '2.00', '3.33')).toBe('100.00');
    expect(maximoValorPago('1.00', '0', '0', '5.00')).toBe('0.00');
  });
});

describe('propriedades dos juros e da multa', () => {
  const dia = (base: string, n: number) => {
    const d = new Date(`${base}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
  };

  it('juros e multa zero no dia do vencimento e antes dele', () => {
    const g = gerador(11);
    for (let i = 0; i < 500; i++) {
      const vencimento = dia('2026-01-01', g.inteiro(0, 700));
      const antes = dia(vencimento, -g.inteiro(0, 60));
      const r = jurosMulta({
        saldoPrincipal: g.decimal(10_000, 2),
        vencimento,
        inicioJuros: null,
        jurosPagosPeriodo: '0',
        multaJaPaga: '0',
        dataPagamento: antes,
        jurosMesPct: g.decimal(10, 4),
        multaPct: '2',
      });
      expect(r).toEqual({ juros: '0.00', multa: '0.00', diasJuros: 0 });
    }
  });

  it('a multa nunca é cobrada duas vezes na mesma parcela, em qualquer sequência de baixas parciais', () => {
    const g = gerador(2027);
    for (let i = 0; i < 300; i++) {
      const liquido = g.decimal(5_000, 2);
      const vencimento = '2026-03-10';
      const multaPct = g.decimal(2, 4, true);
      const multaCheia = dec(liquido).times(dec(multaPct)).div(100).toDecimalPlaces(2);
      const baixas: BaixaResumo[] = [];
      let data = vencimento;
      for (let k = 0; k < 6; k++) {
        data = dia(data, g.inteiro(0, 20));
        const resumo = resumoBaixas(liquido, baixas);
        if (dec(resumo.saldo).lte(0)) break;
        const sugerido = sugestao(resumo, vencimento, data, '2', multaPct);
        const teto = maximoValorPago(resumo.saldo, sugerido.juros, sugerido.multa, '0');
        const pago = dec(teto).times(g.inteiro(1, 100)).div(100).toDecimalPlaces(2);
        if (pago.lte(0)) continue;
        const gravado = limitarJurosMulta(sugerido, pago, '0');
        // O abatido nunca é negativo, e a baixa nunca deixa o saldo negativo.
        expect(dec(gravado.valorAbatido).gte(0)).toBe(true);
        expect(dec(gravado.valorAbatido).lte(dec(resumo.saldo))).toBe(true);
        baixas.push({ dataPagamento: data, valorPago: pago, ...gravado, desconto: '0' });
        // A multa paga somada nunca passa da multa sobre o líquido do primeiro atraso.
        expect(dec(resumoBaixas(liquido, baixas).multaPaga).lte(multaCheia)).toBe(true);
      }
    }
  });

  it('baixas que não chegam ao principal não mudam os juros e a multa: o total é o de pagar tudo no último dia', () => {
    // A baixa de um centavo (ou qualquer uma que fique só nos juros e na multa) não apaga os juros do período
    // (F4-Q16 = D309): a soma dos juros e da multa gravados é igual à de quitar de uma vez no mesmo dia.
    const g = gerador(1616);
    for (let i = 0; i < 300; i++) {
      const liquido = g.decimal(5_000, 2);
      const vencimento = '2026-01-10';
      const jurosMesPct = g.decimal(5, 4, true);
      const multaPct = g.decimal(2, 4, true);
      const baixas: BaixaResumo[] = [];
      let data = vencimento;
      const quantas = g.inteiro(0, 5);
      for (let k = 0; k < quantas; k++) {
        data = dia(data, g.inteiro(1, 40));
        const sugerido = sugestao(resumoBaixas(liquido, baixas), vencimento, data, jurosMesPct, multaPct);
        const teto = dec(sugerido.juros).plus(dec(sugerido.multa));
        const pago = teto.times(g.inteiro(0, 100)).div(100).toDecimalPlaces(2);
        if (pago.lte(0)) continue;
        const gravado = limitarJurosMulta(sugerido, pago, '0');
        expect(gravado.valorAbatido).toBe('0.00');
        baixas.push({ dataPagamento: data, valorPago: pago, ...gravado, desconto: '0' });
      }
      const fim = dia(data, g.inteiro(0, 40));
      const resumo = resumoBaixas(liquido, baixas);
      expect(resumo.saldo).toBe(dec(liquido).toFixed(2));
      const ultima = sugestao(resumo, vencimento, fim, jurosMesPct, multaPct);
      const deUmaVez = sugestao(resumoBaixas(liquido, []), vencimento, fim, jurosMesPct, multaPct);
      const soma = (campo: 'juros' | 'multa') =>
        baixas.reduce((s, b) => s.plus(dec(b[campo])), dec(ultima[campo])).toFixed(2);
      expect(soma('juros')).toBe(deUmaVez.juros);
      expect(soma('multa')).toBe(deUmaVez.multa);
    }
  });

  it('o gravado com desconto nunca abate mais que o saldo quando o pago respeita o teto', () => {
    const g = gerador(4242);
    for (let i = 0; i < 2000; i++) {
      const saldo = g.decimal(1_000, 2);
      const sugerido = { juros: g.decimal(100, 2, true), multa: g.decimal(20, 2, true) };
      const desconto = g.decimal(200, 2, true);
      const teto = dec(maximoValorPago(saldo, sugerido.juros, sugerido.multa, desconto));
      const pago = teto.times(g.inteiro(1, 100)).div(100).toDecimalPlaces(2);
      if (pago.lte(0)) continue;
      const r = limitarJurosMulta(sugerido, pago, desconto);
      expect(dec(r.valorAbatido).gte(0)).toBe(true);
      expect(dec(r.valorAbatido).lte(dec(saldo))).toBe(true);
    }
  });

  it('o abatido nunca é negativo, com qualquer pago, desconto e sugestão', () => {
    const g = gerador(99);
    for (let i = 0; i < 2000; i++) {
      const r = limitarJurosMulta(
        { juros: g.decimal(500, 2, true), multa: g.decimal(100, 2, true) },
        g.decimal(1_000, 2),
        g.decimal(200, 2, true),
      );
      expect(dec(r.valorAbatido).gte(0)).toBe(true);
      expect(dec(r.juros).gte(0) && dec(r.multa).gte(0)).toBe(true);
    }
  });
});
