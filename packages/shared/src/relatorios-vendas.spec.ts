import { describe, expect, it } from 'vitest';
import { consultaMovimentacaoEstoqueSchema } from './relatorios.js';
import {
  camposLojasRelatorio,
  camposPaginaRelatorio,
  camposPeriodoVendas,
  filtrosVendasComunsSchema,
  lucroPct,
  markupLucroPct,
  MAXIMO_DIAS_RELATORIO_VENDAS,
  MAXIMO_LOJAS_FILTRO,
  percentual,
  regrasFiltrosVendas,
  ticketMedio,
  variacaoPct,
} from './relatorios-vendas.js';
import { z } from 'zod';

const id = (n: number) => `0190a000-0000-7000-8000-0000000005${String(n).padStart(2, '0')}`;

describe('filtros comuns dos relatórios de venda (REL-B1)', () => {
  const base = { dataInicial: '2026-11-01', dataFinal: '2026-11-30' };
  const erros = (v: Record<string, unknown>) => {
    const r = filtrosVendasComunsSchema.safeParse(v);
    return r.success ? [] : r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`);
  };

  it('período obrigatório; sem loja = todas as permitidas; a loja de treino fora por padrão', () => {
    expect(filtrosVendasComunsSchema.parse(base)).toEqual({ ...base, treino: 'excluir' });
    expect(filtrosVendasComunsSchema.parse({ ...base, lojaIds: '', numeroCaixa: '', treino: '' })).toEqual({
      ...base,
      treino: 'excluir',
    });
    expect(erros({ dataFinal: '2026-11-30' })).toEqual(['dataInicial: Informe a data inicial']);
    expect(erros({ dataInicial: '2026-11-01', dataFinal: '' })).toEqual(['dataFinal: Informe a data final']);
    expect(erros({ ...base, dataInicial: '01/11/2026' })).toHaveLength(1);
    expect(erros({ ...base, treino: 'talvez' })).toHaveLength(1);
  });

  it('o período invertido e o maior que 366 dias (contando as pontas) são recusados no dataFinal', () => {
    expect(MAXIMO_DIAS_RELATORIO_VENDAS).toBe(366);
    expect(erros({ dataInicial: '2026-11-10', dataFinal: '2026-11-09' })).toEqual([
      'dataFinal: A data final é anterior à inicial',
    ]);
    expect(erros({ dataInicial: '2025-11-30', dataFinal: '2026-11-30' })).toEqual([]);
    expect(erros({ dataInicial: '2025-11-29', dataFinal: '2026-11-30' })).toEqual([
      'dataFinal: O período vai até 366 dias',
    ]);
    // 2028 é bissexto: de 01/01 a 31/12 são 366 dias.
    expect(erros({ dataInicial: '2028-01-01', dataFinal: '2028-12-31' })).toEqual([]);
    expect(erros({ dataInicial: '2026-11-10', dataFinal: '2026-11-10' })).toEqual([]);
  });

  it('a Movimentação continua recusando 367 dias com a mesma mensagem (a regra extraída)', () => {
    const r = consultaMovimentacaoEstoqueSchema.safeParse({
      estoqueId: id(1),
      dataInicial: '2025-11-06',
      dataFinal: '2026-11-07',
    });
    expect(r.success).toBe(false);
    expect(r.error?.issues.map((i) => [i.path.join('.'), i.message])).toEqual([
      ['dataFinal', 'O período vai até 366 dias'],
    ]);
  });

  it('lojas em vírgulas ou repetidas, sem vazios nem repetição; só uuid; até o máximo', () => {
    expect(
      filtrosVendasComunsSchema.parse({ ...base, lojaIds: `${id(1)}, ${id(2)},,${id(1)}` }).lojaIds,
    ).toEqual([id(1), id(2)]);
    expect(filtrosVendasComunsSchema.parse({ ...base, lojaIds: [id(2), id(2)] }).lojaIds).toEqual([id(2)]);
    // O id em maiúsculas é a mesma loja: vira minúsculas (a forma que o Postgres devolve) e não se repete.
    const maiusculas = '3F2504E0-4F89-41D3-9A0C-0305E82C3301';
    expect(
      filtrosVendasComunsSchema.parse({ ...base, lojaIds: `${maiusculas},${maiusculas.toLowerCase()}` })
        .lojaIds,
    ).toEqual([maiusculas.toLowerCase()]);
    expect(filtrosVendasComunsSchema.parse({ ...base, lojaIds: [maiusculas] }).lojaIds).toEqual([
      maiusculas.toLowerCase(),
    ]);
    expect(erros({ ...base, lojaIds: "x'; drop" })).toEqual(['lojaIds.0: Loja inválida']);
    const muitas = Array.from(
      { length: MAXIMO_LOJAS_FILTRO + 1 },
      (_, n) => `0190a000-0000-7000-8000-${String(n).padStart(12, '0')}`,
    );
    expect(erros({ ...base, lojaIds: muitas })).toEqual([`lojaIds: No máximo ${MAXIMO_LOJAS_FILTRO} lojas`]);
  });

  it('o número do caixa exige exatamente uma loja (o repetido conta uma vez)', () => {
    expect(filtrosVendasComunsSchema.parse({ ...base, lojaIds: id(1), numeroCaixa: '2' })).toMatchObject({
      lojaIds: [id(1)],
      numeroCaixa: 2,
    });
    expect(
      filtrosVendasComunsSchema.parse({ ...base, lojaIds: [id(1), id(1)], numeroCaixa: '0' }).numeroCaixa,
    ).toBe(0);
    const umaLoja =
      'numeroCaixa: Escolha uma loja só para filtrar pelo caixa (o número se repete entre as lojas)';
    expect(erros({ ...base, numeroCaixa: '2' })).toEqual([umaLoja]);
    expect(erros({ ...base, lojaIds: [id(1), id(2)], numeroCaixa: '2' })).toEqual([umaLoja]);
    expect(erros({ ...base, lojaIds: id(1), numeroCaixa: '1000' })).toHaveLength(1);
    expect(erros({ ...base, lojaIds: id(1), numeroCaixa: '-1' })).toHaveLength(1);
  });

  it('cada relatório estende os campos e as regras comuns, com a página comum', () => {
    const schema = z
      .object({ ...camposPeriodoVendas, ...camposLojasRelatorio, ...camposPaginaRelatorio })
      .superRefine(regrasFiltrosVendas);
    expect(schema.parse(base)).toEqual({ ...base, treino: 'excluir', pagina: 1, tamanho: 50 });
    expect(schema.safeParse({ ...base, tamanho: '1000' }).success).toBe(false);
    expect(schema.safeParse({ ...base, tamanho: '20', pagina: '3' }).data).toMatchObject({
      pagina: 3,
      tamanho: 20,
    });
  });
});

describe('regras puras das contas derivadas (REL-B1)', () => {
  it('2 casas, meio para longe do zero (31,395 → 31,40; meio centavo sobe)', () => {
    expect(percentual('31.395', '100')).toBe('31.40');
    expect(percentual('31.394', '100')).toBe('31.39');
    expect(ticketMedio('0.01', 2)).toBe('0.01'); // 0,005
    expect(ticketMedio('-0.01', 2)).toBe('-0.01'); // −0,005: para longe do zero
    expect(ticketMedio('86.00', 4)).toBe('21.50');
    expect(ticketMedio('100', 3)).toBe('33.33');
  });

  it('a massa comum: lucro % e markup % do dia 10/11 da Loja Centro', () => {
    // Total 86,00; custo 6 + 40 + 9 + 4 = 59,00; lucro 27,00.
    expect(lucroPct('27.00', '86.00')).toBe('31.40'); // 31,3953…
    expect(markupLucroPct('27.00', '59.00')).toBe('45.76'); // 45,7627…
    expect(percentual('50.00', '86.00')).toBe('58.14');
  });

  it('negativos (lucro negativo, queda na variação)', () => {
    expect(lucroPct('-5', '50')).toBe('-10.00');
    expect(markupLucroPct('-5', '55')).toBe('-9.09');
    expect(variacaoPct('100', '80')).toBe('-20.00');
    expect(variacaoPct('80', '100')).toBe('25.00');
    expect(variacaoPct('-50', '50')).toBe('-200.00');
  });

  it('divisão por zero e lado nulo dão nulo ("—"): 0 ÷ 0, sem venda, sem custo gravado', () => {
    expect(percentual('0', '0')).toBeNull();
    expect(percentual('10', 0)).toBeNull();
    expect(lucroPct('0', '0.00')).toBeNull();
    expect(markupLucroPct('10', '0')).toBeNull();
    expect(ticketMedio('0.00', 0)).toBeNull();
    expect(variacaoPct('0', '100')).toBeNull();
    expect(variacaoPct('0', '0')).toBeNull();
    // O item sem custo gravado (nulo): não há lucro nem markup.
    expect(markupLucroPct('10', null)).toBeNull();
    expect(lucroPct(null, '10')).toBeNull();
    expect(variacaoPct(null, '10')).toBeNull();
    expect(variacaoPct('10', undefined)).toBeNull();
    expect(percentual('', '10')).toBeNull();
    // Zero sobre um valor não é nulo.
    expect(percentual('0', '86')).toBe('0.00');
    expect(variacaoPct('10', '10')).toBe('0.00');
  });

  it('aceita número e texto do banco (vírgula do formulário inclusive), sem float', () => {
    expect(percentual(0.1, 0.3)).toBe('33.33');
    expect(lucroPct('0,1', '0,3')).toBe('33.33');
    expect(ticketMedio('1000000000000.03', 3)).toBe('333333333333.34');
  });
});
