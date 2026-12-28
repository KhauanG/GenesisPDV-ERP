import { describe, expect, it } from 'vitest';
import { TIPOS_MOVIMENTO_ESTOQUE } from '../../database/seed/dados/tabelas-md.js';
import type { NovoMovimento } from '../../estoques/movimentos.js';
import { quantidadesAEstornar } from '../../vendas/estorno-venda.js';
import { entradasDoItem, juntarEntradas, MOVIMENTOS_DEVOLVIDOS, type MovimentoDeOrigem } from './trocas.js';

const ITEM = '0190a1b2-0000-7000-8000-0000000000a1';
const PRODUTO = '0190a1b2-0000-7000-8000-0000000000b1';

/** Os movimentos de uma saída dividida em FEFO: um por lote, na ordem do id, com o mesmo custo. */
const fefo = (...partes: Array<[string, string | null]>): MovimentoDeOrigem[] =>
  partes.map(([quantidade, lote], i) => ({
    id: `0190a1b2-0000-7000-8000-00000000010${i}`,
    documento_item_id: ITEM,
    tipo_movimento: 'VENDA_PDV',
    produto_id: PRODUTO,
    variacao_id: null,
    lote_id: lote,
    quantidade: `-${quantidade}`,
    custo_unitario: '2.5000',
  }));

describe('entrada da troca no lote e ao custo da saída (F3-B43; F3-B10)', () => {
  it('troca total sem lote: tudo volta ao custo da saída', () => {
    const r = entradasDoItem(fefo(['3.000', null]), '3.000', '0.000', '3.000');
    expect(r).toEqual({
      partes: [{ quantidade: '3.000', loteId: null, custoUnitario: '2.5000' }],
      devolvidaAntes: '0.000',
      devolvidaDepois: '3.000',
      excedente: '0.000',
    });
  });

  it('FEFO em dois lotes: as trocas parciais ocupam os lotes na ordem do id, e o cancelamento estorna o resto', () => {
    const movs = fefo(['2.000', 'lote-a'], ['3.000', 'lote-b']);
    const primeira = entradasDoItem(movs, '5.000', '0.000', '3.000');
    expect(primeira.partes).toEqual([
      { quantidade: '2.000', loteId: 'lote-a', custoUnitario: '2.5000' },
      { quantidade: '1.000', loteId: 'lote-b', custoUnitario: '2.5000' },
    ]);
    const segunda = entradasDoItem(movs, '5.000', primeira.devolvidaDepois, '1.000');
    expect(segunda.partes).toEqual([{ quantidade: '1.000', loteId: 'lote-b', custoUnitario: '2.5000' }]);
    // O cancelamento depois das duas estorna só o 1 que sobrou, no lote B: nenhum lote entra duas vezes.
    const devolvidos = new Map([[ITEM, { quantidade: '5.000', devolvida: segunda.devolvidaDepois }]]);
    expect(quantidadesAEstornar(movs, devolvidos)).toEqual(['0.000', '1.000']);
  });

  it('acima do vendido: o devolvido para no vendido e o que passou entra sem lote, ao custo da saída', () => {
    const r = entradasDoItem(fefo(['2.000', 'lote-a']), '2.000', '1.000', '3.000');
    expect(r.devolvidaDepois).toBe('2.000');
    expect(r.excedente).toBe('2.000');
    expect(r.partes).toEqual([
      { quantidade: '1.000', loteId: 'lote-a', custoUnitario: '2.5000' },
      { quantidade: '2.000', loteId: null, custoUnitario: '2.5000' },
    ]);
  });

  it('sem movimento de saída (produzido, serviço, sem controle de estoque, item cancelado): só o valor volta', () => {
    expect(entradasDoItem([], '2.000', '0.000', '1.000')).toEqual({
      partes: [],
      devolvidaAntes: '0.000',
      devolvidaDepois: '1.000',
      excedente: '0.000',
    });
    // O item cancelado vendeu 0: tudo é excedente, e o devolvido não sai do zero.
    expect(entradasDoItem([], '0.000', '0.000', '1.000')).toMatchObject({
      devolvidaDepois: '0.000',
      excedente: '1.000',
    });
  });

  it('quantidade fracionada (granel): a conta do grupo, sem estoque a mais por arredondamento', () => {
    const movs = fefo(['0.500', 'lote-a'], ['0.250', 'lote-b']);
    const r = entradasDoItem(movs, '0.750', '0.000', '0.600');
    const soma = r.partes.reduce((s, p) => s + Number(p.quantidade), 0);
    expect(soma.toFixed(3)).toBe('0.600');
    expect(r.partes).toEqual([
      { quantidade: '0.500', loteId: 'lote-a', custoUnitario: '2.5000' },
      { quantidade: '0.100', loteId: 'lote-b', custoUnitario: '2.5000' },
    ]);
  });
});

describe('juntarEntradas', () => {
  const linha = (extra: Partial<NovoMovimento>): NovoMovimento => ({
    estoqueId: 'e',
    produtoId: PRODUTO,
    variacaoId: null,
    tipoEstoqueId: 't',
    tipoMovimento: 'TROCA_PDV',
    quantidade: '1.000',
    custoUnitario: '2.0000',
    custoReferencia: '2',
    precoVenda: null,
    dataMovimento: new Date(0),
    lojaId: null,
    usuarioId: null,
    documentoTipo: 'troca',
    documentoId: 'd',
    documentoItemId: 'i1',
    loteId: null,
    ...extra,
  });

  it('a mesma chave soma com o custo médio ponderado; chaves diferentes ficam', () => {
    const r = juntarEntradas([
      linha({ quantidade: '1.000', custoUnitario: '2.0000' }),
      linha({ quantidade: '3.000', custoUnitario: '3.0000' }),
      linha({ loteId: 'lote-a' }),
      linha({ documentoItemId: 'i2' }),
    ]);
    expect(r).toHaveLength(3);
    expect(r[0]).toMatchObject({ quantidade: '4.000', custoUnitario: '2.7500' });
  });

  it('com uma parte sem custo (o casco, o sem origem), o custo fica para o motor (o médio da linha)', () => {
    const r = juntarEntradas([linha({ custoUnitario: null }), linha({ custoUnitario: '3.0000' })]);
    expect(r).toEqual([expect.objectContaining({ quantidade: '2.000', custoUnitario: null })]);
  });
});

describe('as saídas da venda que a troca e a devolução no ERP devolvem (F3-B59)', () => {
  it('as três saídas de venda do seed (o caixa, o ERP e a integração) e nenhuma outra', () => {
    const saidasDeVenda = TIPOS_MOVIMENTO_ESTOQUE.filter(
      (t) => t.documentoTipo === 'venda' && t.sinal === -1 && t.codigo.startsWith('VENDA_'),
    ).map((t) => t.codigo);
    expect([...MOVIMENTOS_DEVOLVIDOS].sort()).toEqual(['VENDA_ERP', 'VENDA_INTEGRACAO', 'VENDA_PDV']);
    expect([...MOVIMENTOS_DEVOLVIDOS].sort()).toEqual([...saidasDeVenda].sort());
  });
});
