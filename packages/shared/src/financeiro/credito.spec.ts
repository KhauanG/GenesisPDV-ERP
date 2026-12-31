import { describe, expect, it } from 'vitest';
import { atrasoCredito, atrasoParcela, bloqueadoPorAtraso } from './credito.js';
import { lerVetor } from './vetores.teste.js';

const VETORES = lerVetor<{
  atraso: {
    nome: string;
    maiorAtrasoDias: number | null;
    saldoVencido: string;
    calculadoEm: string;
    hoje: string;
    diasBloqueio: number;
    esperado: { atraso: number; bloqueado: boolean };
  }[];
  parcela: { nome: string; vencimento: string; hoje: string; esperado: number }[];
}>('credito.vetores.json');

describe('credito.vetores.json (o caixa confere os mesmos no F4-B26)', () => {
  it.each(VETORES.atraso)('atraso e bloqueio: $nome', (c) => {
    const atraso = atrasoCredito(c.maiorAtrasoDias, c.saldoVencido, c.calculadoEm, c.hoje);
    expect(atraso).toBe(c.esperado.atraso);
    expect(bloqueadoPorAtraso(atraso, c.diasBloqueio)).toBe(c.esperado.bloqueado);
  });

  it.each(VETORES.parcela)('atraso da parcela: $nome', (c) => {
    expect(atrasoParcela(c.vencimento, c.hoje)).toBe(c.esperado);
  });
});

describe('bloqueio no limite exato', () => {
  it('atraso igual ao limite compra; um dia a mais bloqueia', () => {
    for (const n of [0, 1, 30, 3650]) {
      expect(bloqueadoPorAtraso(n, n)).toBe(false);
      expect(bloqueadoPorAtraso(n + 1, n)).toBe(true);
    }
  });

  it('data inválida não vira atraso silencioso', () => {
    expect(() => atrasoCredito(1, '10.00', '2026-02-30', '2026-03-01')).toThrow(RangeError);
  });
});
