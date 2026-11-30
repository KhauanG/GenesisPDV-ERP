import { describe, expect, it } from 'vitest';
import { layoutBalancaCabe, motivoPluForaDoTamanho, pluMaximo } from './balanca.js';
import { faixaConfiguracao } from './configuracoes.js';

describe('etiqueta de balança (PDV 10.6; 10.10, regra 4; F3-B21)', () => {
  it('o layout cabe em 13 dígitos, salvo código 6 + valor 6', () => {
    const codigos = faixaConfiguracao('geral.balanca_tamanho_codigo')!;
    const valores = faixaConfiguracao('geral.balanca_tamanho_valor')!;
    expect([codigos, valores]).toEqual([
      { min: 4, max: 6 },
      { min: 5, max: 6 },
    ]);
    const naoCabem: Array<[number, number]> = [];
    for (let c = codigos.min; c <= codigos.max; c++)
      for (let v = valores.min; v <= valores.max; v++) if (!layoutBalancaCabe(c, v)) naoCabem.push([c, v]);
    expect(naoCabem).toEqual([[6, 6]]);
  });

  it('o PLU cabe no tamanho do código', () => {
    expect([pluMaximo(4), pluMaximo(5), pluMaximo(6)]).toEqual([9_999, 99_999, 999_999]);
    expect(motivoPluForaDoTamanho(null, 4)).toBeNull();
    expect(motivoPluForaDoTamanho(99_999, 5)).toBeNull();
    expect(motivoPluForaDoTamanho(123_456, 5)).toMatch(/no máximo 5 dígitos/);
    expect(motivoPluForaDoTamanho(123_456, 6)).toBeNull();
  });
});
