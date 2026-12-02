import { describe, expect, it } from 'vitest';
import { comissaoPrevista } from './comissao.js';

describe('comissaoPrevista (F3-B28; MD 3.11.3)', () => {
  it('o % do produto prevalece sobre o do vendedor', () => {
    expect(comissaoPrevista({ valorLiquido: '100.00', pctProduto: '7.5', pctVendedor: '2' })).toEqual({
      comissaoPct: '7.5000',
      valorComissao: '7.50',
    });
  });

  it('o % do produto zero também prevalece (zero é um %, não a falta dele)', () => {
    expect(comissaoPrevista({ valorLiquido: '100.00', pctProduto: '0', pctVendedor: '3' })).toEqual({
      comissaoPct: '0.0000',
      valorComissao: '0.00',
    });
  });

  it('sem o % do produto, o do vendedor', () => {
    expect(comissaoPrevista({ valorLiquido: '50.00', pctProduto: null, pctVendedor: '3.0000' })).toEqual({
      comissaoPct: '3.0000',
      valorComissao: '1.50',
    });
  });

  it('arredonda meio para longe do zero, nas 2 casas', () => {
    // 10,15 × 5 % = 0,5075 → 0,51; 0,10 × 5 % = 0,005 → 0,01 (o bancário daria 0,00).
    expect(comissaoPrevista({ valorLiquido: '10.15', pctProduto: '5', pctVendedor: '0' }).valorComissao).toBe(
      '0.51',
    );
    expect(comissaoPrevista({ valorLiquido: '0.10', pctProduto: null, pctVendedor: '5' }).valorComissao).toBe(
      '0.01',
    );
    expect(comissaoPrevista({ valorLiquido: '0.09', pctProduto: null, pctVendedor: '5' }).valorComissao).toBe(
      '0.00',
    );
  });

  it('sem vendedor, item cancelado ou baixa interna: nada', () => {
    const nada = { comissaoPct: null, valorComissao: null };
    expect(comissaoPrevista({ valorLiquido: '10', pctProduto: '5', pctVendedor: null })).toEqual(nada);
    expect(
      comissaoPrevista({ valorLiquido: '10', pctProduto: '5', pctVendedor: '1', cancelado: true }),
    ).toEqual(nada);
    expect(
      comissaoPrevista({ valorLiquido: '10', pctProduto: '5', pctVendedor: '1', consumoInterno: true }),
    ).toEqual(nada);
  });
});
