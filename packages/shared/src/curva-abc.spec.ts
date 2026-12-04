import { describe, expect, it } from 'vitest';
import { classificarCurvaAbc, type ItemCurvaAbc } from './curva-abc.js';
import { consultaCurvaAbcSchema, filtrosCurvaAbcSchema } from './relatorios-vendas.js';

/** As linhas na ordem da curva: `chave classe % acumulado`. */
const resumo = (itens: ItemCurvaAbc[], cortes?: { corteA: number; corteB: number }) =>
  classificarCurvaAbc(itens, cortes).itens.map(
    (i) => `${i.posicao} ${i.chave} ${i.classe ?? '—'} ${i.percentual ?? '—'} ${i.acumulado ?? '—'}`,
  );

// Os produtos da massa dos relatórios de venda (Loja Centro, 10/11/2026): Lata (código 1), Fardo (2) e Gelo (3).
const faturamento: ItemCurvaAbc[] = [
  { chave: 'lata', codigo: 1, valor: '26.00' },
  { chave: 'fardo', codigo: 2, valor: '50.00' },
  { chave: 'gelo', codigo: 3, valor: '10.00' },
];
const quantidade: ItemCurvaAbc[] = [
  { chave: 'gelo', codigo: 3, valor: '1.000' },
  { chave: 'fardo', codigo: 2, valor: '1.000' },
  { chave: 'lata', codigo: 1, valor: '5.000' },
];
const lucro: ItemCurvaAbc[] = [
  { chave: 'lata', codigo: 1, valor: '11.00' },
  { chave: 'fardo', codigo: 2, valor: '10.00' },
  { chave: 'gelo', codigo: 3, valor: '6.00' },
];

describe('classificarCurvaAbc — os vetores da massa (cortes 80/95)', () => {
  it('faturamento 50/26/10: Fardo A, Lata A (o anterior 58,14% < 80), Gelo B (o anterior 88,37% ≥ 80)', () => {
    expect(resumo(faturamento)).toEqual([
      '1 fardo A 58.14 58.14',
      '2 lata A 30.23 88.37',
      '3 gelo B 11.63 100.00',
    ]);
  });

  it('quantidade 5/1/1: o empate decidido pelo código (Fardo antes do Gelo); Gelo B (o anterior 85,71%)', () => {
    expect(resumo(quantidade)).toEqual([
      '1 lata A 71.43 71.43',
      '2 fardo A 14.29 85.71',
      '3 gelo B 14.29 100.00',
    ]);
  });

  it('lucro 11/10/6: os anteriores 0 / 40,74 / 77,78 deixam os três em A', () => {
    expect(resumo(lucro)).toEqual(['1 lata A 40.74 40.74', '2 fardo A 37.04 77.78', '3 gelo A 22.22 100.00']);
    const r = classificarCurvaAbc(lucro);
    expect(r.base).toBe('27');
    expect(r.classes).toEqual([
      { classe: 'A', produtos: 3, percentual: '100.00' },
      { classe: 'B', produtos: 0, percentual: '0.00' },
      { classe: 'C', produtos: 0, percentual: '0.00' },
    ]);
  });
});

describe('classificarCurvaAbc — cortes 50/85', () => {
  it('faturamento: Fardo A, Lata B (o anterior 58,14 ≥ 50), Gelo C (o anterior 88,37 ≥ 85)', () => {
    expect(resumo(faturamento, { corteA: 50, corteB: 85 })).toEqual([
      '1 fardo A 58.14 58.14',
      '2 lata B 30.23 88.37',
      '3 gelo C 11.63 100.00',
    ]);
    expect(classificarCurvaAbc(faturamento, { corteA: 50, corteB: 85 }).classes).toEqual([
      { classe: 'A', produtos: 1, percentual: '58.14' },
      { classe: 'B', produtos: 1, percentual: '30.23' },
      { classe: 'C', produtos: 1, percentual: '11.63' },
    ]);
  });

  it('quantidade: Lata A, Fardo B (o anterior 71,43 ≥ 50), Gelo C (o anterior 85,71 ≥ 85)', () => {
    expect(resumo(quantidade, { corteA: 50, corteB: 85 }).map((l) => l.split(' ')[2])).toEqual([
      'A',
      'B',
      'C',
    ]);
  });

  it('lucro: Lata A, Fardo A (o anterior 40,74 < 50), Gelo B (o anterior 77,78 < 85)', () => {
    expect(resumo(lucro, { corteA: 50, corteB: 85 }).map((l) => l.split(' ')[2])).toEqual(['A', 'A', 'B']);
  });
});

describe('classificarCurvaAbc — os casos de borda', () => {
  it('o anterior igual ao corte já vai para a classe de baixo; o item que cruza o corte fica na de cima', () => {
    // 80 + 15 + 5: o 2º tem o anterior 80 (= corte A) → B; o 3º, o anterior 95 (= corte B) → C.
    const r = resumo([
      { chave: 'x', codigo: 1, valor: 80 },
      { chave: 'y', codigo: 2, valor: 15 },
      { chave: 'z', codigo: 3, valor: 5 },
    ]);
    expect(r).toEqual(['1 x A 80.00 80.00', '2 y B 15.00 95.00', '3 z C 5.00 100.00']);
    // 79 + 21: o 2º tem o anterior 79 < 80 e cruza o corte: fica em A.
    expect(
      resumo([
        { chave: 'x', codigo: 1, valor: 79 },
        { chave: 'y', codigo: 2, valor: 21 },
      ]),
    ).toEqual(['1 x A 79.00 79.00', '2 y A 21.00 100.00']);
  });

  it('a comparação é exata (sem o arredondamento do %): o anterior 79,996% continua menor que 80', () => {
    // 19.999 ÷ 25.000 = 79,996%: o % mostrado arredonda para 80,00, mas o próximo ainda é A.
    const r = classificarCurvaAbc([
      { chave: 'x', codigo: 1, valor: '19999' },
      { chave: 'y', codigo: 2, valor: '5001' },
    ]);
    expect(r.itens.map((i) => [i.acumulado, i.classe])).toEqual([
      ['80.00', 'A'],
      ['100.00', 'A'],
    ]);
  });

  it('um produto só: A com 100%', () => {
    expect(resumo([{ chave: 'x', codigo: 7, valor: '3.50' }])).toEqual(['1 x A 100.00 100.00']);
  });

  it('o empate de valor vai pelo código, não pela ordem recebida', () => {
    expect(
      resumo([
        { chave: 'c', codigo: 30, valor: 10 },
        { chave: 'a', codigo: 10, valor: 10 },
        { chave: 'b', codigo: 20, valor: 10 },
      ]).map((l) => l.split(' ')[1]),
    ).toEqual(['a', 'b', 'c']);
  });

  it('zero e negativo: C, fora da base e sem %; os positivos fecham em 100%', () => {
    const r = classificarCurvaAbc([
      { chave: 'carvao', codigo: 5, valor: '-4.00' },
      { chave: 'fardo', codigo: 2, valor: '20.00' },
      { chave: 'zero', codigo: 4, valor: '0' },
      { chave: 'brinde', codigo: 3, valor: '2.00' },
    ]);
    expect(r.base).toBe('22');
    expect(r.itens.map((i) => `${i.posicao} ${i.chave} ${i.classe} ${i.percentual} ${i.acumulado}`)).toEqual([
      '1 fardo A 90.91 90.91',
      '2 brinde B 9.09 100.00',
      '3 zero C null null',
      '4 carvao C null null',
    ]);
    expect(r.classes).toEqual([
      { classe: 'A', produtos: 1, percentual: '90.91' },
      { classe: 'B', produtos: 1, percentual: '9.09' },
      { classe: 'C', produtos: 2, percentual: '0.00' },
    ]);
  });

  it('tudo zero (ou negativo): todos em C, sem base e sem % (a divisão por zero é nula)', () => {
    const r = classificarCurvaAbc([
      { chave: 'x', codigo: 1, valor: 0 },
      { chave: 'y', codigo: 2, valor: '-1' },
    ]);
    expect(r.base).toBe('0');
    expect(r.itens.map((i) => [i.chave, i.classe, i.percentual])).toEqual([
      ['x', 'C', null],
      ['y', 'C', null],
    ]);
    expect(r.classes.map((c) => c.percentual)).toEqual([null, null, null]);
  });

  it('sem valor (o produto sem nenhum item com custo, no critério lucro): sem classe, no fim, pelo código', () => {
    const r = classificarCurvaAbc([
      { chave: 'sem2', codigo: 9, valor: null },
      { chave: 'x', codigo: 1, valor: '5' },
      { chave: 'sem1', codigo: 8, valor: undefined },
    ]);
    expect(r.itens.map((i) => [i.posicao, i.chave, i.classe, i.percentual])).toEqual([
      [1, 'x', 'A', '100.00'],
      [2, 'sem1', null, null],
      [3, 'sem2', null, null],
    ]);
    expect(r.semClasse).toBe(2);
    expect(r.classes.reduce((t, c) => t + c.produtos, 0)).toBe(1);
  });

  it('a lista vazia não quebra', () => {
    expect(classificarCurvaAbc([])).toEqual({
      itens: [],
      base: '0',
      classes: [
        { classe: 'A', produtos: 0, percentual: null },
        { classe: 'B', produtos: 0, percentual: null },
        { classe: 'C', produtos: 0, percentual: null },
      ],
      semClasse: 0,
    });
  });

  it('não muda a lista recebida', () => {
    const itens = [...faturamento];
    classificarCurvaAbc(itens);
    expect(itens).toEqual(faturamento);
  });

  it('recusa os cortes fora da regra (a defensiva fora do zod)', () => {
    expect(() => classificarCurvaAbc(faturamento, { corteA: 80, corteB: 80 })).toThrow(RangeError);
    expect(() => classificarCurvaAbc(faturamento, { corteA: 0, corteB: 50 })).toThrow(RangeError);
    expect(() => classificarCurvaAbc(faturamento, { corteA: 50, corteB: 100 })).toThrow(RangeError);
    expect(() => classificarCurvaAbc(faturamento, { corteA: 50.5, corteB: 90 })).toThrow(RangeError);
  });
});

describe('filtros da Curva ABC', () => {
  const base = { dataInicial: '2026-11-01', dataFinal: '2026-11-30' };

  it('os padrões: faturamento, cortes 80/95, a loja de treino fora', () => {
    expect(filtrosCurvaAbcSchema.parse(base)).toMatchObject({
      criterio: 'faturamento',
      corteA: 80,
      corteB: 95,
      treino: 'excluir',
    });
    expect(consultaCurvaAbcSchema.parse({ ...base, corteA: '', corteB: '' })).toMatchObject({
      corteA: 80,
      corteB: 95,
      pagina: 1,
    });
  });

  it('os cortes da query (texto) viram inteiros; A < B, de 1 a 99', () => {
    expect(
      filtrosCurvaAbcSchema.parse({ ...base, corteA: '50', corteB: '85', criterio: 'lucro' }),
    ).toMatchObject({
      corteA: 50,
      corteB: 85,
      criterio: 'lucro',
    });
    for (const [corteA, corteB] of [
      ['80', '80'],
      ['90', '85'],
      ['0', '50'],
      ['50', '100'],
      ['50.5', '90'],
      ['x', '90'],
    ]) {
      const r = filtrosCurvaAbcSchema.safeParse({ ...base, corteA, corteB });
      expect(r.success, `${corteA}/${corteB}`).toBe(false);
    }
    const r = filtrosCurvaAbcSchema.safeParse({ ...base, corteA: '90', corteB: '85' });
    expect(r.error?.issues.map((i) => i.path.join('.'))).toEqual(['corteB']);
  });

  it('o critério fora da lista é recusado; o período e o caixa seguem as regras comuns', () => {
    expect(filtrosCurvaAbcSchema.safeParse({ ...base, criterio: 'margem' }).success).toBe(false);
    expect(
      filtrosCurvaAbcSchema.safeParse({ dataInicial: '2025-01-01', dataFinal: '2026-12-31' }).success,
    ).toBe(false);
    expect(filtrosCurvaAbcSchema.safeParse({ ...base, numeroCaixa: '1' }).success).toBe(false);
  });
});
