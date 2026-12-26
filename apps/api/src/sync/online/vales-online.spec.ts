import { describe, expect, it } from 'vitest';
import { resumoPedidoOnline } from './idempotencia.js';
import { corpoReservaNoResumo } from './vales-online.js';

describe('corpoReservaNoResumo (F3-B45; D96, README da API › decisão 271)', () => {
  const corpo = { venda_id: 'v', pagamento_venda_id: 'p', valor: '3.00' };

  it('tira os 4 dígitos do corpo que entra no resumo, sem mexer no resto nem no original', () => {
    const original = { ...corpo, conferencia: '0427' };
    expect(corpoReservaNoResumo(original)).toEqual(corpo);
    expect(original.conferencia).toBe('0427');
    // O resumo não depende do código: o mesmo pedido com outros dígitos é a mesma repetição.
    const resumo = (c: unknown) =>
      resumoPedidoOnline({ parametros: { id: 'a' }, corpo: corpoReservaNoResumo(c) });
    expect(resumo({ ...corpo, conferencia: '0427' })).toBe(resumo({ ...corpo, conferencia: '1111' }));
    expect(resumo({ ...corpo, conferencia: null })).toBe(resumo(corpo));
    expect(resumo({ ...corpo, valor: '3.01', conferencia: '0427' })).not.toBe(resumo(corpo));
  });

  it('devolve como veio o que não é objeto (a validação recusa depois)', () => {
    expect(corpoReservaNoResumo(null)).toBeNull();
    expect(corpoReservaNoResumo(undefined)).toBeUndefined();
    expect(corpoReservaNoResumo('0427')).toBe('0427');
    expect(corpoReservaNoResumo([{ conferencia: '0427' }])).toEqual([{ conferencia: '0427' }]);
  });
});
