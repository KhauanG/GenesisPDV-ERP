import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { decimal, milharAmbiguo, validarDigitado } from './campos.js';

const schema = z.object({ quantidade: decimal({ min: 0, casas: 3 }) });

describe('validarDigitado (D194)', () => {
  it('recusa o milhar com ponto e sem vírgula no campo; a API (safeParse) continua lendo o ponto como decimal', () => {
    const r = validarDigitado(schema, { quantidade: '1.500' });
    expect(r.success).toBe(false);
    expect(r.error!.issues[0]).toMatchObject({
      path: ['quantidade'],
      message: 'Escreva 1500 (sem o ponto de milhar) ou 1,500 (com casas decimais)',
    });
    // A marca é só daquela validação (inclusive depois de uma recusa).
    expect(schema.parse({ quantidade: '1.500' })).toEqual({ quantidade: '1.500' });
  });

  it('aceita o que não é ambíguo', () => {
    for (const [digitado, lido] of [
      ['1.500,00', '1500.000'],
      ['1500', '1500.000'],
      ['1,5', '1.500'],
      ['1.5', '1.500'],
      ['0.500', '0.500'],
      ['12.3456', '12.346'],
    ] as const)
      expect(validarDigitado(schema, { quantidade: digitado }).data, digitado).toEqual({ quantidade: lido });
    expect(milharAmbiguo('1.500.000')).toBe(true);
    expect(milharAmbiguo('1234.500')).toBe(false);
  });
});
