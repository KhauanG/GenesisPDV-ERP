import { describe, expect, it } from 'vitest';
import { consultaMovimentacaoEstoqueSchema } from './relatorios.js';
import {
  camposLojasRelatorio,
  camposPaginaRelatorio,
  camposPeriodoVendas,
  consultaFechamentoCaixaSchema,
  consultaProdutosVendidosSchema,
  consultaSangriaReforcoSchema,
  consultaVendasGeralSchema,
  custoProdutoRelatorio,
  filtrosFechamentoCaixaSchema,
  filtrosVendasComunsSchema,
  filtrosProdutosVendidosSchema,
  filtrosSangriaReforcoSchema,
  filtrosVendasFormaPagamentoSchema,
  GRUPO_SUBTIPO_SANGRIA_REFORCO,
  filtrosVendasGeralSchema,
  lucroPct,
  markupLucroPct,
  MAXIMO_DIAS_RELATORIO_VENDAS,
  MAXIMO_LOJAS_FILTRO,
  ORDENACOES_FECHAMENTO_CAIXA,
  ORDENACOES_FECHAMENTO_CAIXA_CEGO,
  percentual,
  regrasFiltrosVendas,
  RELATORIO_VENDAS_FORMA_PAGAMENTO,
  SUBTIPOS_SANGRIA_REFORCO,
  ticketMedio,
  variacaoPct,
  visaoSemPaginacao,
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

describe('filtros do Vendas geral (REL-B2)', () => {
  const base = { dataInicial: '2026-11-10', dataFinal: '2026-11-10' };
  const erros = (v: Record<string, unknown>) => {
    const r = filtrosVendasGeralSchema.safeParse({ ...base, ...v });
    return r.success ? [] : r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`);
  };

  it('os padrões: Tipo Vendas, sem agrupamento, sem os "sem" e sem a forma exclusiva; vazio = ausente', () => {
    expect(filtrosVendasGeralSchema.parse(base)).toEqual({
      ...base,
      treino: 'excluir',
      semVendedor: false,
      semCliente: false,
      somenteForma: false,
      tipo: 'vendas',
      agruparPor: 'nenhum',
    });
    expect(
      filtrosVendasGeralSchema.parse({
        ...base,
        clienteId: '',
        hora: '',
        tipo: '',
        agruparPor: '',
        ordenar: '',
        semCliente: '',
      }),
    ).toMatchObject({ tipo: 'vendas', agruparPor: 'nenhum', semCliente: false });
    expect(consultaVendasGeralSchema.parse(base)).toMatchObject({ pagina: 1, tamanho: 50 });
  });

  it('os booleanos da query, a hora de 0 a 23 e o Tipo sem "Trocas" (D131)', () => {
    expect(
      filtrosVendasGeralSchema.parse({ ...base, semCliente: 'true', semVendedor: '1', hora: '2' }),
    ).toMatchObject({ semCliente: true, semVendedor: true, hora: 2 });
    expect(filtrosVendasGeralSchema.parse({ ...base, hora: '0' }).hora).toBe(0);
    expect(erros({ hora: '24' })).toEqual(['hora: Hora inválida']);
    expect(erros({ hora: '-1' })).toEqual(['hora: Hora inválida']);
    expect(erros({ hora: '2.5' })).toEqual(['hora: Hora inválida']);
    expect(erros({ tipo: 'trocas' })).toHaveLength(1);
    expect(erros({ agruparPor: 'produto' })).toHaveLength(1);
    expect(erros({ semCliente: 'talvez' })).toEqual(['semCliente: Use true ou false']);
  });

  it('os pares que se excluem e a forma exigida pelo "Somente a forma selecionada"', () => {
    expect(erros({ clienteId: id(1), semCliente: 'true' })).toEqual([
      'semCliente: Escolha um cliente ou "Sem cliente"',
    ]);
    expect(erros({ vendedorId: id(2), semVendedor: 'true' })).toEqual([
      'semVendedor: Escolha um vendedor ou "Sem vendedor"',
    ]);
    expect(erros({ somenteForma: 'true' })).toEqual([
      'somenteForma: Escolha a forma de pagamento para "Somente a forma selecionada"',
    ]);
    expect(erros({ somenteForma: 'true', formaPagamentoId: id(3) })).toEqual([]);
  });

  it('a ordenação é a da visão: por venda sem agrupamento, pelo grupo com ele', () => {
    expect(erros({ ordenar: 'lucro:desc' })).toEqual([]);
    expect(erros({ ordenar: 'numero:asc' })).toEqual([]);
    expect(erros({ ordenar: 'grupo:asc' })).toEqual([
      'ordenar: Use um de: data, numero, loja, cliente, usuario, itens, subtotal, desconto, acrescimo, custo, total, lucro, lucro_pct',
    ]);
    expect(erros({ agruparPor: 'hora', ordenar: 'grupo:desc' })).toEqual([]);
    expect(erros({ agruparPor: 'hora', ordenar: 'quantidade:asc' })).toEqual([]);
    expect(erros({ agruparPor: 'hora', ordenar: 'numero:asc' })).toHaveLength(1);
    expect(erros({ ordenar: 'total' })).toEqual(['ordenar: Use campo:asc ou campo:desc']);
    expect(erros({ ordenar: 'total:asc; drop table vendas' })).toHaveLength(1);
  });

  it('as regras comuns continuam: o período até 366 dias e o caixa com uma loja só', () => {
    expect(erros({ dataInicial: '2025-11-09' })).toEqual(['dataFinal: O período vai até 366 dias']);
    expect(erros({ numeroCaixa: '1' })).toEqual([
      'numeroCaixa: Escolha uma loja só para filtrar pelo caixa (o número se repete entre as lojas)',
    ]);
    expect(erros({ numeroCaixa: '1', lojaIds: id(4) })).toEqual([]);
  });
});

describe('filtros dos Produtos vendidos (REL-B3)', () => {
  const base = { dataInicial: '2026-11-10', dataFinal: '2026-11-10' };
  const erros = (v: Record<string, unknown>) => {
    const r = filtrosProdutosVendidosSchema.safeParse(v);
    return r.success ? [] : r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`);
  };

  it('os padrões: considerar descontos (Sim), a visão dos mais vendidos e a loja de treino fora', () => {
    expect(filtrosProdutosVendidosSchema.parse(base)).toEqual({
      ...base,
      treino: 'excluir',
      considerarDescontos: true,
      visao: 'mais_vendidos',
    });
    expect(filtrosProdutosVendidosSchema.parse({ ...base, considerarDescontos: 'false' })).toMatchObject({
      considerarDescontos: false,
    });
    expect(filtrosProdutosVendidosSchema.parse({ ...base, considerarDescontos: '' })).toMatchObject({
      considerarDescontos: true,
    });
    expect(erros({ ...base, considerarDescontos: 'talvez' })).toHaveLength(1);
    expect(erros({ ...base, visao: 'tres_tabelas' })).toHaveLength(1);
    expect(erros({ ...base, marcaId: 'x' })).toHaveLength(1);
  });

  it('as regras comuns valem (período, caixa com uma loja só)', () => {
    expect(erros({ dataInicial: '2025-11-09', dataFinal: '2026-11-10' })).toEqual([
      'dataFinal: O período vai até 366 dias',
    ]);
    expect(erros({ ...base, numeroCaixa: '1', lojaIds: `${id(1)},${id(2)}` })).toEqual([
      'numeroCaixa: Escolha uma loja só para filtrar pelo caixa (o número se repete entre as lojas)',
    ]);
  });

  it('a ordenação pela visão: os mais e os menos vendidos por um número; os não vendidos pelo nome', () => {
    for (const c of ['quantidade', 'valor_total', 'lucro', 'margem', 'custo_total', 'num_vendas'])
      expect(erros({ ...base, ordenar: `${c}:desc` })).toEqual([]);
    expect(erros({ ...base, ordenar: 'preco:desc' })).toEqual([
      'ordenar: Use um de: quantidade, valor_total, nome, lucro, margem, custo_total, num_vendas',
    ]);
    expect(erros({ ...base, ordenar: 'quantidade' })).toEqual(['ordenar: Use campo:asc ou campo:desc']);
    expect(erros({ ...base, ordenar: 'nome:asc' })).toHaveLength(1);
    expect(erros({ ...base, visao: 'menos_vendidos', ordenar: 'nome:asc' })).toHaveLength(1);
    expect(erros({ ...base, visao: 'todos', ordenar: 'nome:desc' })).toEqual([]);
    expect(erros({ ...base, visao: 'nao_vendidos', ordenar: 'nome:asc' })).toEqual([]);
    expect(erros({ ...base, visao: 'nao_vendidos', ordenar: 'quantidade:desc' })).toEqual([
      'ordenar: Os produtos não vendidos saem em ordem de nome',
    ]);
  });

  it('a consulta com a página; só os mais e os menos vendidos ficam sem paginação', () => {
    expect(consultaProdutosVendidosSchema.parse({ ...base, visao: 'todos' })).toMatchObject({
      pagina: 1,
      tamanho: 50,
    });
    expect(visaoSemPaginacao('mais_vendidos')).toBe(true);
    expect(visaoSemPaginacao('menos_vendidos')).toBe(true);
    expect(visaoSemPaginacao('todos')).toBe(false);
    expect(visaoSemPaginacao('nao_vendidos')).toBe(false);
  });
});

describe('custo por produto (REL-B3): Σ custo_unitario × quantidade, arredondado só na soma', () => {
  it('os itens com custo somam; o sem custo fica fora; sem nenhum, nulo', () => {
    expect(
      custoProdutoRelatorio([
        { quantidade: '2.000', custoUnitario: '3.0000' },
        { quantidade: '3.000', custoUnitario: '3.0000' },
      ]),
    ).toBe('15.00');
    // O item sem custo gravado (o caso defensivo) fica fora do custo (e do lucro, pela mesma base).
    expect(
      custoProdutoRelatorio([
        { quantidade: '1.000', custoUnitario: '4.0000' },
        { quantidade: '1.000', custoUnitario: null },
      ]),
    ).toBe('4.00');
    expect(custoProdutoRelatorio([{ quantidade: '1.000', custoUnitario: null }])).toBeNull();
    expect(custoProdutoRelatorio([])).toBeNull();
    // Custo zero conta como zero (o lucro sai cheio).
    expect(custoProdutoRelatorio([{ quantidade: '1.000', custoUnitario: '0.0000' }])).toBe('0.00');
  });

  it('arredonda só no fim: 3 × 0,3333 + 3 × 0,3333 = 1,9998 → 2,00', () => {
    expect(
      custoProdutoRelatorio([
        { quantidade: '3.000', custoUnitario: '0.3333' },
        { quantidade: '3.000', custoUnitario: '0.3333' },
      ]),
    ).toBe('2.00');
    // Arredondar por item (ou o custo unitário antes de somar) daria 0,00: 3 × round(0,004, 2) = 0.
    const tresLinhas = [1, 2, 3].map(() => ({ quantidade: '1.000', custoUnitario: '0.0040' }));
    expect(custoProdutoRelatorio(tresLinhas)).toBe('0.01');
  });

  it('a diferença registrada com o custo da venda: 1,00 em 300 unidades → 0,0033 × 300 = 0,99 (1 centavo)', () => {
    // O push grava o custo da venda (1,00) e o do item dividido pela quantidade com 4 casas (0,0033).
    expect(custoProdutoRelatorio([{ quantidade: '300.000', custoUnitario: '0.0033' }])).toBe('0.99');
  });
});

describe('Fechamento de caixa (REL-B4)', () => {
  const base = { dataInicial: '2026-11-01', dataFinal: '2026-11-30' };
  const erros = (v: Record<string, unknown>) => {
    const r = filtrosFechamentoCaixaSchema.safeParse(v);
    return r.success ? {} : z.flattenError(r.error).fieldErrors;
  };

  it('os padrões: a loja de treino fora, sem situação, sem ordenação', () => {
    expect(filtrosFechamentoCaixaSchema.parse(base)).toEqual({ ...base, treino: 'excluir' });
  });

  it('a situação é uma das três do fechamento (a sessão aberta não entra no relatório)', () => {
    for (const situacao of ['fechada', 'conferida', 'divergente'])
      expect(filtrosFechamentoCaixaSchema.parse({ ...base, situacao }).situacao).toBe(situacao);
    expect(erros({ ...base, situacao: 'aberta' }).situacao).toBeDefined();
    expect(filtrosFechamentoCaixaSchema.parse({ ...base, situacao: '' }).situacao).toBeUndefined();
  });

  it('as regras comuns: o período até 366 dias e o caixa só com uma loja', () => {
    expect(erros({ dataInicial: '2026-01-01', dataFinal: '2027-01-02' }).dataFinal).toBeDefined();
    expect(erros({ ...base, numeroCaixa: '2' }).numeroCaixa).toBeDefined();
    expect(erros({ ...base, numeroCaixa: '2', lojaIds: `${id(1)},${id(2)}` }).numeroCaixa).toBeDefined();
    expect(filtrosFechamentoCaixaSchema.parse({ ...base, numeroCaixa: '2', lojaIds: id(1) })).toMatchObject({
      numeroCaixa: 2,
      lojaIds: [id(1)],
    });
    expect(erros({ ...base, operadorId: 'nao-e-uuid' }).operadorId).toBeDefined();
  });

  it('a ordenação: os campos conhecidos; o calculado e a diferença são os do fechamento cego', () => {
    for (const campo of ORDENACOES_FECHAMENTO_CAIXA)
      expect(filtrosFechamentoCaixaSchema.parse({ ...base, ordenar: `${campo}:desc` }).ordenar).toBe(
        `${campo}:desc`,
      );
    expect(erros({ ...base, ordenar: 'conferido:asc' }).ordenar).toBeDefined();
    expect(erros({ ...base, ordenar: 'data' }).ordenar).toBeDefined();
    expect(erros({ ...base, ordenar: 'data:asc;drop' }).ordenar).toBeDefined();
    expect(ORDENACOES_FECHAMENTO_CAIXA_CEGO).toEqual(['calculado', 'diferenca']);
  });

  it('a consulta com a página', () => {
    expect(consultaFechamentoCaixaSchema.parse(base)).toMatchObject({ pagina: 1, tamanho: 50 });
    expect(consultaFechamentoCaixaSchema.safeParse({ ...base, tamanho: '1000' }).success).toBe(false);
  });
});

describe('Sangria/Reforço (REL-B5)', () => {
  const base = { dataInicial: '2026-11-01', dataFinal: '2026-11-30' };
  const erros = (v: Record<string, unknown>) => {
    const r = filtrosSangriaReforcoSchema.safeParse(v);
    return r.success ? {} : z.flattenError(r.error).fieldErrors;
  };

  it('os padrões: todos os tipos, todas as situações, a loja de treino fora', () => {
    expect(filtrosSangriaReforcoSchema.parse(base)).toEqual({
      ...base,
      treino: 'excluir',
      tipo: 'todos',
      situacao: 'todos',
    });
    expect(filtrosSangriaReforcoSchema.parse({ ...base, tipo: '', situacao: '', subtipo: '' })).toEqual({
      ...base,
      treino: 'excluir',
      tipo: 'todos',
      situacao: 'todos',
    });
  });

  it('REL-Q4 ★(A): a abertura é reforço e a sangria do fechamento é sangria; estorno e troca ficam fora', () => {
    expect(SUBTIPOS_SANGRIA_REFORCO).toEqual(['abertura', 'reforco', 'sangria', 'sangria_fechamento']);
    expect(GRUPO_SUBTIPO_SANGRIA_REFORCO).toEqual({
      abertura: 'reforco',
      reforco: 'reforco',
      sangria: 'sangria',
      sangria_fechamento: 'sangria',
    });
    expect(erros({ ...base, subtipo: 'estorno_venda' }).subtipo).toBeDefined();
    expect(erros({ ...base, subtipo: 'devolucao_troca' }).subtipo).toBeDefined();
  });

  it('o tipo, a situação e o subtipo dentro do tipo escolhido', () => {
    expect(filtrosSangriaReforcoSchema.parse({ ...base, tipo: 'sangria' }).tipo).toBe('sangria');
    expect(filtrosSangriaReforcoSchema.parse({ ...base, situacao: 'cancelados' }).situacao).toBe(
      'cancelados',
    );
    expect(erros({ ...base, tipo: 'estorno' }).tipo).toBeDefined();
    expect(erros({ ...base, situacao: 'somente' }).situacao).toBeDefined();
    expect(filtrosSangriaReforcoSchema.parse({ ...base, subtipo: 'abertura' }).subtipo).toBe('abertura');
    expect(filtrosSangriaReforcoSchema.parse({ ...base, tipo: 'reforco', subtipo: 'abertura' }).subtipo).toBe(
      'abertura',
    );
    expect(erros({ ...base, tipo: 'sangria', subtipo: 'abertura' }).subtipo).toBeDefined();
    expect(erros({ ...base, tipo: 'reforco', subtipo: 'sangria_fechamento' }).subtipo).toBeDefined();
  });

  it('as regras comuns: o período até 366 dias, o caixa só com uma loja e o operador', () => {
    expect(erros({ dataInicial: '2026-01-01', dataFinal: '2027-01-02' }).dataFinal).toBeDefined();
    expect(erros({ dataFinal: '2026-11-30' }).dataInicial).toBeDefined();
    expect(erros({ ...base, numeroCaixa: '2' }).numeroCaixa).toBeDefined();
    expect(filtrosSangriaReforcoSchema.parse({ ...base, numeroCaixa: '2', lojaIds: id(1) })).toMatchObject({
      numeroCaixa: 2,
      lojaIds: [id(1)],
    });
    expect(erros({ ...base, operadorId: 'nao-e-uuid' }).operadorId).toBeDefined();
  });

  it('a consulta com a página', () => {
    expect(consultaSangriaReforcoSchema.parse(base)).toMatchObject({ pagina: 1, tamanho: 50 });
    expect(consultaSangriaReforcoSchema.safeParse({ ...base, tamanho: '1000' }).success).toBe(false);
    expect(
      consultaSangriaReforcoSchema.safeParse({ ...base, tipo: 'sangria', subtipo: 'reforco' }).success,
    ).toBe(false);
  });
});

describe('Vendas por forma de pagamento (REL-B6)', () => {
  const base = { dataInicial: '2026-11-01', dataFinal: '2026-11-30' };
  const erros = (v: Record<string, unknown>) => {
    const r = filtrosVendasFormaPagamentoSchema.safeParse(v);
    return r.success ? {} : z.flattenError(r.error).fieldErrors;
  };

  it('os filtros comuns: a loja de treino fora por padrão; sem página (a resposta vem inteira)', () => {
    expect(RELATORIO_VENDAS_FORMA_PAGAMENTO).toBe('vendas-forma-pagamento');
    expect(filtrosVendasFormaPagamentoSchema.parse(base)).toEqual({ ...base, treino: 'excluir' });
    expect(filtrosVendasFormaPagamentoSchema.parse({ ...base, pagina: '2', tamanho: '20' })).toEqual({
      ...base,
      treino: 'excluir',
    });
  });

  it('as regras comuns: o período até 366 dias, o caixa só com uma loja e as lojas em uuid', () => {
    expect(erros({ dataInicial: '2026-01-01', dataFinal: '2027-01-02' }).dataFinal).toBeDefined();
    expect(erros({ dataInicial: '2026-11-30', dataFinal: '2026-11-01' }).dataFinal).toBeDefined();
    expect(erros({ dataFinal: '2026-11-30' }).dataInicial).toBeDefined();
    expect(erros({ ...base, numeroCaixa: '2' }).numeroCaixa).toBeDefined();
    expect(erros({ ...base, lojaIds: 'nao-e-uuid' }).lojaIds).toBeDefined();
    expect(
      filtrosVendasFormaPagamentoSchema.parse({ ...base, numeroCaixa: '2', lojaIds: id(1) }),
    ).toMatchObject({ numeroCaixa: 2, lojaIds: [id(1)] });
  });
});
