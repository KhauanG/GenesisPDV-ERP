import { describe, expect, it } from 'vitest';
import {
  cancelarDevolucaoSchema,
  devolverVendaSchema,
  devolvivelDoItem,
  gruposDeKitIncompletos,
  valorDevolvidoDoItem,
  valorUnitarioDevolvido,
} from './devolucao-erp.js';

const ID = '0193f0a0-0000-7000-8000-000000000001';
const ITEM_A = '0193f0a0-0000-7000-8000-00000000000a';
const ITEM_B = '0193f0a0-0000-7000-8000-00000000000b';
const ITEM_C = '0193f0a0-0000-7000-8000-00000000000c';
const ITEM_D = '0193f0a0-0000-7000-8000-00000000000d';
const MOTIVO = 'Cliente devolveu na loja';

describe('contratos da devolução no ERP (F3-B59)', () => {
  it('devolver: motivo de 15 a 255, quantidade > 0 com até 3 casas, destino padrão estoque', () => {
    const d = devolverVendaSchema.parse({
      id: ID,
      motivo: `  ${MOTIVO}  `,
      resolucao: 'dinheiro',
      itens: [{ itemVendaId: ITEM_A, quantidade: '1,5' }],
    });
    expect(d).toMatchObject({
      motivo: MOTIVO,
      confirmarAvisos: false,
      clienteValeId: null,
      itens: [{ itemVendaId: ITEM_A, quantidade: '1.500', destino: 'estoque', motivo: null }],
    });
    for (const quantidade of ['0', '-1', '1.2345', 'abc', ''])
      expect(
        devolverVendaSchema.safeParse({
          id: ID,
          motivo: MOTIVO,
          resolucao: 'dinheiro',
          itens: [{ itemVendaId: ITEM_A, quantidade }],
        }).success,
        quantidade,
      ).toBe(false);
    for (const motivo of ['curto demais', 'x'.repeat(256)])
      expect(
        devolverVendaSchema.safeParse({
          id: ID,
          motivo,
          resolucao: 'dinheiro',
          itens: [{ itemVendaId: ITEM_A, quantidade: '1' }],
        }).success,
      ).toBe(false);
  });

  it('devolver: a troca imediata não existe no ERP, o item repetido e a lista vazia são recusados', () => {
    const base = { id: ID, motivo: MOTIVO, itens: [{ itemVendaId: ITEM_A, quantidade: '1' }] };
    expect(devolverVendaSchema.safeParse({ ...base, resolucao: 'troca_imediata' }).success).toBe(false);
    expect(devolverVendaSchema.safeParse({ ...base, resolucao: 'vale_troca' }).success).toBe(true);
    expect(devolverVendaSchema.safeParse({ ...base, resolucao: 'dinheiro', itens: [] }).success).toBe(false);
    const repetido = devolverVendaSchema.safeParse({
      ...base,
      resolucao: 'dinheiro',
      itens: [
        { itemVendaId: ITEM_A, quantidade: '1' },
        { itemVendaId: ITEM_A.toUpperCase(), quantidade: '1' },
      ],
    });
    expect(repetido.success).toBe(false);
    expect(repetido.error?.issues[0]?.path).toEqual(['itens', 1, 'itemVendaId']);
  });

  it('cancelar a devolução: motivo de 15 a 255', () => {
    expect(cancelarDevolucaoSchema.safeParse({ motivo: MOTIVO }).success).toBe(true);
    expect(cancelarDevolucaoSchema.safeParse({ motivo: 'curto' }).success).toBe(false);
  });
});

describe('regra do restante (RegrasTroca.ValorDevolvido do caixa)', () => {
  const item = { quantidade: '3', quantidadeDevolvida: '0', valorLiquido: '10.00' };

  it('a última unidade leva o resto dos centavos e a soma fecha no líquido', () => {
    expect(valorDevolvidoDoItem(item, '1')).toBe('3.33');
    expect(valorDevolvidoDoItem({ ...item, quantidadeDevolvida: '1' }, '1')).toBe('3.34');
    expect(valorDevolvidoDoItem({ ...item, quantidadeDevolvida: '2' }, '1')).toBe('3.33');
    expect(valorDevolvidoDoItem(item, '3')).toBe('10.00');
  });

  it('limita ao vendido e zera sem quantidade', () => {
    expect(valorDevolvidoDoItem({ ...item, quantidadeDevolvida: '2' }, '5')).toBe('3.33');
    expect(valorDevolvidoDoItem({ ...item, quantidadeDevolvida: '3' }, '1')).toBe('0.00');
    expect(valorDevolvidoDoItem(item, '0')).toBe('0.00');
    expect(valorDevolvidoDoItem({ ...item, quantidade: '0' }, '1')).toBe('0.00');
  });

  it('o devolvível e o unitário em 4 casas', () => {
    expect(devolvivelDoItem({ quantidade: '3', quantidadeDevolvida: '1.5' })).toBe('1.500');
    expect(devolvivelDoItem({ quantidade: '3', quantidadeDevolvida: '4' })).toBe('0.000');
    expect(valorUnitarioDevolvido('10.00', '3')).toBe('3.3333');
    expect(valorUnitarioDevolvido('1.00', '0')).toBe('0.0000');
  });
});

describe('combo inteiro (RegrasTroca.KitsInteiros do caixa)', () => {
  const GRUPO = 'grupo-1';
  const linhas = [
    { itemVendaId: ITEM_A, kitGrupoId: GRUPO, quantidade: '2', oferecida: true },
    { itemVendaId: ITEM_B, kitGrupoId: GRUPO, quantidade: '4', oferecida: true },
    { itemVendaId: ITEM_C, kitGrupoId: null, quantidade: '1', oferecida: true },
  ];

  it('o grupo inteiro na mesma proporção passa; metade do combo também', () => {
    expect(
      gruposDeKitIncompletos(linhas, [
        { itemVendaId: ITEM_A, quantidade: '2' },
        { itemVendaId: ITEM_B, quantidade: '4' },
      ]),
    ).toEqual([]);
    expect(
      gruposDeKitIncompletos(linhas, [
        { itemVendaId: ITEM_A, quantidade: '1' },
        { itemVendaId: ITEM_B, quantidade: '2' },
      ]),
    ).toEqual([]);
    expect(gruposDeKitIncompletos(linhas, [{ itemVendaId: ITEM_C, quantidade: '1' }])).toEqual([]);
  });

  it('a linha faltando ou fora da proporção recusa o grupo', () => {
    expect(gruposDeKitIncompletos(linhas, [{ itemVendaId: ITEM_A, quantidade: '2' }])).toEqual([GRUPO]);
    expect(
      gruposDeKitIncompletos(linhas, [
        { itemVendaId: ITEM_A, quantidade: '1' },
        { itemVendaId: ITEM_B, quantidade: '4' },
      ]),
    ).toEqual([GRUPO]);
  });

  it('a linha não oferecida (cancelada, casco) não entra na conta', () => {
    const comCancelada = [
      ...linhas,
      { itemVendaId: ITEM_D, kitGrupoId: GRUPO, quantidade: '1', oferecida: false },
    ];
    expect(
      gruposDeKitIncompletos(comCancelada, [
        { itemVendaId: ITEM_A, quantidade: '2' },
        { itemVendaId: ITEM_B, quantidade: '4' },
      ]),
    ).toEqual([]);
  });
});
