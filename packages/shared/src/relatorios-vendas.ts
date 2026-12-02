/**
 * Base dos relatórios de venda do PR "Relatórios do dia a dia" (REL-B1; ERP 3.5, 16; MD 3.11; D10, D131): os campos
 * comuns dos filtros — o **período** pelo dia operacional (`dataInicial`..`dataFinal`, obrigatório, até 366 dias), as
 * **lojas** em multisseleção (`lojaIds`; vazio = todas as permitidas), a **loja de treino** (fora por padrão, O10) e o
 * **número do caixa** (só com uma loja escolhida: o número se repete entre lojas) —, a página comum e as regras puras em
 * decimal das contas derivadas (percentual, lucro %, markup %, ticket médio e variação %).
 *
 * A API calcula em SQL (`numeric`, `round(…, 2)`); as funções daqui são a conta de referência dos testes e a do ERP
 * quando ele precisa mostrar uma conta derivada. Todas devolvem o texto com 2 casas ("meio para longe do zero",
 * ADR-05) e `null` na divisão por zero ou com um dos lados nulo (o "—" da tela): sem custo gravado não há lucro.
 */
import { z } from 'zod';
import { dec, decTexto, type Valor } from './decimal.js';
import { camposPagina } from './relatorios-produtos.js';
import { conferirPeriodo, listaDaQuery, MAXIMO_DIAS_MOVIMENTACAO } from './relatorios.js';
import {
  FILTROS_TREINO,
  SITUACOES_MOVIMENTO_CAIXA,
  TIPOS_MOVIMENTO_REFORCO,
  TIPOS_MOVIMENTO_SANGRIA,
} from './vendas.js';

const vazioIndefinido = (v: unknown) => (v === '' || v === null ? undefined : v);

/** Maior período dos relatórios de venda (o mesmo da Movimentação: 366 dias contando as pontas). */
export const MAXIMO_DIAS_RELATORIO_VENDAS = MAXIMO_DIAS_MOVIMENTACAO;

/** No máximo tantas lojas no filtro (folga sobre as lojas de uma empresa; protege a query de uma lista enorme). */
export const MAXIMO_LOJAS_FILTRO = 200;

/**
 * O período dos relatórios de venda, sobre o **dia operacional** gravado (D7: a venda das 02:30 de 11/11 conta em
 * 10/11). Os dois obrigatórios (`AAAA-MM-DD`); a regra do tamanho e da ordem fica no `regrasFiltrosVendas`.
 */
export const camposPeriodoVendas = {
  dataInicial: z.preprocess(vazioIndefinido, z.iso.date('Informe a data inicial')),
  dataFinal: z.preprocess(vazioIndefinido, z.iso.date('Informe a data final')),
};

/**
 * Os ids das lojas da query em minúsculas, antes de tirar os repetidos: o Postgres devolve o uuid sempre em minúsculas,
 * e a API compara os ids como texto (as lojas permitidas da sessão, as encontradas no banco). Um link colado com o id em
 * maiúsculas (`3F25…`) é a mesma loja, não uma recusada, nem uma segunda cópia na lista.
 */
const lojaIdsDaQuery = (v: unknown) =>
  listaDaQuery(
    Array.isArray(v) ? v.map((s) => String(s).toLowerCase()) : typeof v === 'string' ? v.toLowerCase() : v,
  );

/**
 * As lojas do relatório: `lojaIds` (`a,b` ou `?lojaIds=a&lojaIds=b`, em minúsculas, sem repetidos; vazio = todas as
 * permitidas), o filtro da loja de treino (`excluir` por padrão, mesmo quando a 16.x não diz; O10) e o número do caixa
 * (`numeroCaixa`, o de `caixas.numero`, 0 = o ERP), que só vale com **exatamente uma** loja.
 */
export const camposLojasRelatorio = {
  lojaIds: z.preprocess(
    lojaIdsDaQuery,
    z
      .array(z.uuid('Loja inválida'))
      .max(MAXIMO_LOJAS_FILTRO, `No máximo ${MAXIMO_LOJAS_FILTRO} lojas`)
      .optional(),
  ),
  treino: z.preprocess(vazioIndefinido, z.enum(FILTROS_TREINO).default('excluir')),
  numeroCaixa: z.preprocess(vazioIndefinido, z.coerce.number().int().min(0).max(999).optional()),
};

/** A página comum dos relatórios de venda (`pagina` e `tamanho` de `TAMANHOS_PAGINA`, padrão 50). */
export const camposPaginaRelatorio = camposPagina;

/**
 * Regras comuns dos filtros de venda: o período (final ≥ inicial, até `MAXIMO_DIAS_RELATORIO_VENDAS` dias) e o caixa
 * com uma loja só. Cada relatório chama no `superRefine` dele, junto com as próprias.
 */
export function regrasFiltrosVendas(
  v: { dataInicial?: string; dataFinal?: string; lojaIds?: string[] | undefined; numeroCaixa?: number },
  ctx: z.RefinementCtx,
): void {
  conferirPeriodo(v, ctx, MAXIMO_DIAS_RELATORIO_VENDAS);
  if (v.numeroCaixa !== undefined && v.lojaIds?.length !== 1)
    ctx.addIssue({
      code: 'custom',
      path: ['numeroCaixa'],
      message: 'Escolha uma loja só para filtrar pelo caixa (o número se repete entre as lojas)',
    });
}

/** Os filtros comuns sozinhos (período, lojas, treino e caixa): a base que cada relatório estende. */
export const filtrosVendasComunsSchema = z
  .object({ ...camposPeriodoVendas, ...camposLojasRelatorio })
  .superRefine(regrasFiltrosVendas);
export type FiltrosVendasComuns = z.output<typeof filtrosVendasComunsSchema>;

// ---------------------------------------------------------------- Regras puras (decimal, 2 casas, nulo na divisão por 0)

/** `a ÷ b × fator` em decimal, com 2 casas no fim; nulo com um lado nulo ou `b` = 0. */
function razao(a: Valor | null | undefined, b: Valor | null | undefined, fator = 100): string | null {
  if (a === null || a === undefined || a === '' || b === null || b === undefined || b === '') return null;
  const divisor = dec(b);
  if (divisor.isZero()) return null;
  return decTexto(dec(a).div(divisor).times(fator), 2);
}

/** Participação de `parte` em `todo`, em % (o "% do total" das linhas). */
export const percentual = (parte: Valor | null | undefined, todo: Valor | null | undefined) =>
  razao(parte, todo);

/** Lucro % = lucro ÷ venda × 100 (o "Margem %" da 16.13 é o mesmo; ERP 16.1). */
export const lucroPct = (lucro: Valor | null | undefined, venda: Valor | null | undefined) =>
  razao(lucro, venda);

/**
 * Markup % = lucro ÷ custo × 100 (ERP 16.1), sobre o lucro já apurado. O nome evita o `markupPct(custo, venda)` de
 * `precos.ts` (o do cadastro, em `number`, com os dois preços).
 */
export const markupLucroPct = (lucro: Valor | null | undefined, custo: Valor | null | undefined) =>
  razao(lucro, custo);

/** Ticket médio = total ÷ quantidade de vendas, em R$. */
export const ticketMedio = (total: Valor | null | undefined, quantidade: Valor | null | undefined) =>
  razao(total, quantidade, 1);

/** Variação % de `anterior` para `atual` = (atual − anterior) ÷ anterior × 100 (a Evolução, Ano 1 × Ano 2). */
export function variacaoPct(
  anterior: Valor | null | undefined,
  atual: Valor | null | undefined,
): string | null {
  if (anterior === null || anterior === undefined || anterior === '') return null;
  if (atual === null || atual === undefined || atual === '') return null;
  return razao(dec(atual).minus(dec(anterior)), anterior);
}

// ---------------------------------------------------------------- Vendas geral (ERP 16.15; REL-B2)

/** Chave do relatório (rota `GET /relatorios/vendas-geral` e a da exportação, `…/exportar`). */
export const RELATORIO_VENDAS_GERAL = 'vendas-geral';

/**
 * "Agrupado por" (ERP 16.15): `nenhum` = uma linha por venda (o analítico); os demais, uma linha por grupo com as somas
 * e os filtros que o "Ver vendas" aplica (REL-Q3 ★(A), padrão até a confirmação do dono).
 */
export const AGRUPAMENTOS_VENDAS_GERAL = [
  'nenhum',
  'cliente',
  'data',
  'hora',
  'loja',
  'caixa',
  'vendedor',
  'forma_pagamento',
] as const;
export type AgrupamentoVendasGeral = (typeof AGRUPAMENTOS_VENDAS_GERAL)[number];
export const ROTULOS_AGRUPAMENTO_VENDAS_GERAL: Record<AgrupamentoVendasGeral, string> = {
  nenhum: 'Nenhum',
  cliente: 'Cliente',
  data: 'Data',
  hora: 'Hora',
  loja: 'Loja',
  caixa: 'Caixa',
  vendedor: 'Vendedor',
  forma_pagamento: 'Forma de pagamento',
};

/** Tipo (ERP 16.15): as vendas que contam ou só as canceladas. Sem "Trocas" (D131: as trocas são do F3-B43). */
export const TIPOS_VENDAS_GERAL = ['vendas', 'canceladas'] as const;
export type TipoVendasGeral = (typeof TIPOS_VENDAS_GERAL)[number];
export const ROTULOS_TIPO_VENDAS_GERAL: Record<TipoVendasGeral, string> = {
  vendas: 'Vendas',
  canceladas: 'Canceladas',
};

/** Ordenações da visão por venda (`agruparPor=nenhum`); o desempate é sempre a data, a hora e o id. */
export const ORDENACOES_VENDAS_GERAL = [
  'data',
  'numero',
  'loja',
  'cliente',
  'usuario',
  'itens',
  'subtotal',
  'desconto',
  'acrescimo',
  'custo',
  'total',
  'lucro',
  'lucro_pct',
] as const;
/** Ordenações da visão agrupada; `grupo` é a ordem natural do grupo (a data, a hora a partir do corte, o código…). */
export const ORDENACOES_VENDAS_GERAL_AGRUPADO = [
  'grupo',
  'quantidade',
  'subtotal',
  'desconto',
  'acrescimo',
  'custo',
  'total',
  'lucro',
  'lucro_pct',
] as const;
/** As ordenações que leem o custo da venda (exigem `vendas.ver_lucro`: 403 sem ela). */
export const ORDENACOES_VENDAS_GERAL_LUCRO: readonly string[] = ['custo', 'lucro', 'lucro_pct'];

const uuidOpcionalVendas = z.preprocess(vazioIndefinido, z.uuid().optional());

/** Booleano da query (`true`/`1`/`on` e `false`/`0`); vazio = `false`. */
const booleanoQueryVendas = z.preprocess(
  (v) =>
    v === 'true' || v === 'on' || v === '1' || v === true
      ? true
      : v === 'false' || v === '0' || v === false
        ? false
        : v === '' || v === null || v === undefined
          ? undefined
          : v,
  z.boolean('Use true ou false').default(false),
);

const camposVendasGeral = {
  ...camposPeriodoVendas,
  ...camposLojasRelatorio,
  /** O operador do caixa (Usuário PDV). */
  operadorId: uuidOpcionalVendas,
  /** O vendedor **da venda** (`vendas.vendedor_id`); `semVendedor` = as vendas sem vendedor. */
  vendedorId: uuidOpcionalVendas,
  semVendedor: booleanoQueryVendas,
  /** O cliente cadastrado da venda; `semCliente` = as vendas sem cliente cadastrado (o CPF da nota não conta). */
  clienteId: uuidOpcionalVendas,
  semCliente: booleanoQueryVendas,
  /** As vendas com o produto (um item que conta; o combo casa pelos componentes vendidos por ele), com o total inteiro. */
  produtoId: uuidOpcionalVendas,
  /** As vendas que usaram a forma; com `somenteForma`, só as pagas exclusivamente com ela. */
  formaPagamentoId: uuidOpcionalVendas,
  somenteForma: booleanoQueryVendas,
  /** A hora local da venda (0–23, no fuso da loja): o filtro do "Ver vendas" do agrupado por Hora. */
  hora: z.preprocess(
    vazioIndefinido,
    z.coerce
      .number('Hora inválida')
      .int('Hora inválida')
      .min(0, 'Hora inválida')
      .max(23, 'Hora inválida')
      .optional(),
  ),
  tipo: z.preprocess(vazioIndefinido, z.enum(TIPOS_VENDAS_GERAL).default('vendas')),
  agruparPor: z.preprocess(vazioIndefinido, z.enum(AGRUPAMENTOS_VENDAS_GERAL).default('nenhum')),
  /**
   * `campo:asc|desc`: de `ORDENACOES_VENDAS_GERAL` sem agrupamento (padrão `data:asc`) ou de
   * `ORDENACOES_VENDAS_GERAL_AGRUPADO` com ele (padrão `grupo:asc`).
   */
  ordenar: z.preprocess(
    vazioIndefinido,
    z
      .string()
      .regex(/^[a-z_]+:(asc|desc)$/, 'Use campo:asc ou campo:desc')
      .optional(),
  ),
};

type EntradaRegrasVendasGeral = Parameters<typeof regrasFiltrosVendas>[0] & {
  vendedorId?: string | undefined;
  semVendedor?: boolean;
  clienteId?: string | undefined;
  semCliente?: boolean;
  formaPagamentoId?: string | undefined;
  somenteForma?: boolean;
  agruparPor?: AgrupamentoVendasGeral;
  ordenar?: string | undefined;
};

/** As regras comuns mais as do Vendas geral: os pares que se excluem, a forma exigida e a ordenação da visão. */
function regrasVendasGeral(v: EntradaRegrasVendasGeral, ctx: z.RefinementCtx): void {
  regrasFiltrosVendas(v, ctx);
  if (v.vendedorId && v.semVendedor)
    ctx.addIssue({ code: 'custom', path: ['semVendedor'], message: 'Escolha um vendedor ou "Sem vendedor"' });
  if (v.clienteId && v.semCliente)
    ctx.addIssue({ code: 'custom', path: ['semCliente'], message: 'Escolha um cliente ou "Sem cliente"' });
  if (v.somenteForma && !v.formaPagamentoId)
    ctx.addIssue({
      code: 'custom',
      path: ['somenteForma'],
      message: 'Escolha a forma de pagamento para "Somente a forma selecionada"',
    });
  if (v.ordenar) {
    const campo = v.ordenar.split(':')[0]!;
    const validos: readonly string[] =
      (v.agruparPor ?? 'nenhum') === 'nenhum' ? ORDENACOES_VENDAS_GERAL : ORDENACOES_VENDAS_GERAL_AGRUPADO;
    if (!validos.includes(campo))
      ctx.addIssue({ code: 'custom', path: ['ordenar'], message: `Use um de: ${validos.join(', ')}` });
  }
}

/** Os filtros sem a página: os da exportação (`tarefas.parametros` guarda a entrada crua, validada de novo). */
export const filtrosVendasGeralSchema = z.object(camposVendasGeral).superRefine(regrasVendasGeral);
export type FiltrosVendasGeral = z.output<typeof filtrosVendasGeralSchema>;

/** `GET /relatorios/vendas-geral`: os filtros e a página. */
export const consultaVendasGeralSchema = z
  .object({ ...camposVendasGeral, ...camposPaginaRelatorio })
  .superRefine(regrasVendasGeral);
export type ConsultaVendasGeral = z.output<typeof consultaVendasGeralSchema>;

/**
 * Uma venda do Vendas geral (o analítico). Valores em decimal (texto, 2 casas): SubTotal = `subtotal_bruto`, Desconto =
 * `desconto_itens + desconto_total`, Acréscimo = `acrescimo_total`, Total = `total`, Custo = o `custo_total` gravado,
 * Lucro = total − custo, Lucro % = lucro ÷ total × 100. Sem `vendas.ver_lucro`, o custo, o lucro e o lucro % vêm nulos;
 * sem custo gravado também (o "—").
 */
export interface LinhaVendaGeral {
  id: string;
  numeroExibicao: string;
  lojaId: string;
  lojaCodigo: number;
  lojaNome: string;
  lojaTreino: boolean;
  /**
   * O fuso da loja (`lojas.fuso_horario`): a Data/Hora e o "Cancelada em" saem nele, como a Hora do filtro e do agrupado
   * (a venda das 02:10 de Manaus aparece às 02:10 e cai no grupo "02h").
   */
  lojaFuso: string;
  numeroCaixa: number;
  clienteId: string | null;
  /** O cliente cadastrado, ou o nome digitado na nota, ou "Consumidor". */
  clienteNome: string;
  diaOperacional: string;
  /** `finalizada_em` (ISO, UTC); a tela e o arquivo mostram no fuso da loja (`lojaFuso`). */
  finalizadaEm: string | null;
  operadorNome: string | null;
  vendedorNome: string | null;
  /** Os itens vivos da venda (`qtd_itens`). */
  itens: number;
  subtotal: string;
  desconto: string;
  acrescimo: string;
  total: string;
  custo: string | null;
  lucro: string | null;
  lucroPct: string | null;
  /** As formas dos pagamentos que contam, na ordem, separadas por " + " (ex.: "Dinheiro + PIX"). */
  formas: string;
  /** Só no Tipo "Canceladas". */
  canceladaEm: string | null;
  motivoCancelamento: string | null;
}

/**
 * Uma linha do agrupado: o grupo (`chave` estável e `rotulo` para mostrar), as somas e os `filtros` que o "Ver vendas"
 * acrescenta aos da tela (com `agruparPor=nenhum`) para listar as vendas do grupo. No agrupado por **Forma de
 * pagamento**, a venda entra em cada forma que usou com o valor pago nela (`total` = Σ dos pagamentos da forma), e as
 * demais somas vêm nulas (para não contar a venda duas vezes).
 */
export interface LinhaGrupoVendaGeral {
  chave: string;
  rotulo: string;
  quantidade: number;
  subtotal: string | null;
  desconto: string | null;
  acrescimo: string | null;
  total: string;
  custo: string | null;
  lucro: string | null;
  lucroPct: string | null;
  filtros: Record<string, string>;
}

/** Os cards do período inteiro (não da página). */
export interface ResumoVendasGeral {
  quantidade: number;
  subtotal: string;
  acrescimos: string;
  descontos: string;
  total: string;
  /** Custo e lucro só das vendas com custo gravado; o lucro % e o markup % sobre essa mesma base. Nulos sem `vendas.ver_lucro`. */
  custo: string | null;
  lucro: string | null;
  lucroPct: string | null;
  markupPct: string | null;
  ticketMedio: string | null;
  /** Vendas sem custo gravado (fora do custo e do lucro); nulo sem `vendas.ver_lucro`. */
  semCusto: number | null;
  /** Vendas com custo gravado zero (o lucro delas está inflado); nulo sem `vendas.ver_lucro`. */
  custoZero: number | null;
}

interface RespostaVendasGeralBase {
  /** O total de linhas (vendas ou grupos) com os filtros. */
  total: number;
  pagina: number;
  tamanho: number;
  resumo: ResumoVendasGeral;
  /** Os nomes do cliente e do produto filtrados (o seletor reaberto pelo link mostra o nome). */
  referencias: {
    cliente: { id: string; codigo: number; nome: string } | null;
    produto: { id: string; codigo: number; nome: string } | null;
  };
}

export type RespostaVendasGeral =
  | (RespostaVendasGeralBase & { agruparPor: 'nenhum'; itens: LinhaVendaGeral[] })
  | (RespostaVendasGeralBase & {
      agruparPor: Exclude<AgrupamentoVendasGeral, 'nenhum'>;
      itens: LinhaGrupoVendaGeral[];
    });

// ---------------------------------------------------------------- Produtos vendidos (ERP 16.13; REL-B3)

/** Chave do relatório (rota `GET /relatorios/produtos-vendidos` e a da exportação, `…/exportar`). */
export const RELATORIO_PRODUTOS_VENDIDOS = 'produtos-vendidos';

/**
 * A "Visão" dos Produtos vendidos (REL-Q2 ★(A), padrão até a confirmação do dono: uma tabela com a escolha, no lugar
 * das três tabelas do Nuvem3): os 30 mais vendidos, os 10 menos vendidos (entre os vendidos), os produtos ativos que
 * não venderam no período e todos os vendidos. As duas primeiras sem paginação; as outras paginadas. O Excel leva
 * sempre a lista completa (dos vendidos ou, nessa visão, dos não vendidos).
 */
export const VISOES_PRODUTOS_VENDIDOS = ['mais_vendidos', 'menos_vendidos', 'nao_vendidos', 'todos'] as const;
export type VisaoProdutosVendidos = (typeof VISOES_PRODUTOS_VENDIDOS)[number];
export const ROTULOS_VISAO_PRODUTOS_VENDIDOS: Record<VisaoProdutosVendidos, string> = {
  mais_vendidos: 'Mais vendidos (30)',
  menos_vendidos: 'Menos vendidos (10)',
  nao_vendidos: 'Não vendidos',
  todos: 'Todos os vendidos',
};
/** Quantos produtos cada visão sem paginação mostra (ERP 16.13: os 30 mais e os 10 menos vendidos). */
export const LIMITE_VISAO_PRODUTOS_VENDIDOS: Readonly<Partial<Record<VisaoProdutosVendidos, number>>> = {
  mais_vendidos: 30,
  menos_vendidos: 10,
};
/** As visões sem paginação (o ERP não manda a página; a API devolve só os primeiros do critério). */
export const visaoSemPaginacao = (v: VisaoProdutosVendidos): boolean =>
  LIMITE_VISAO_PRODUTOS_VENDIDOS[v] !== undefined;

/**
 * "Ordenado por" (ERP 16.13, as 7 opções): `campo:asc|desc`. Nas visões **Mais** e **Menos vendidos** o campo é o
 * critério do corte e a direção vem da visão (decrescente nos mais, crescente nos menos), e o nome não serve de
 * critério; em **Todos os vendidos** vale como pedido (padrão `quantidade:desc`); nos **Não vendidos** só o nome (a
 * lista não tem números de venda).
 */
export const ORDENACOES_PRODUTOS_VENDIDOS = [
  'quantidade',
  'valor_total',
  'nome',
  'lucro',
  'margem',
  'custo_total',
  'num_vendas',
] as const;
export type OrdenacaoProdutosVendidos = (typeof ORDENACOES_PRODUTOS_VENDIDOS)[number];
export const ROTULOS_ORDENACAO_PRODUTOS_VENDIDOS: Record<OrdenacaoProdutosVendidos, string> = {
  quantidade: 'Quantidade',
  valor_total: 'Valor total',
  nome: 'Nome',
  lucro: 'Lucro R$',
  margem: 'Margem %',
  custo_total: 'Custo total',
  num_vendas: 'Nº de vendas',
};
/** As ordenações que leem o custo gravado (exigem `vendas.ver_lucro`: 403 sem ela). */
export const ORDENACOES_PRODUTOS_VENDIDOS_LUCRO: readonly string[] = ['lucro', 'margem', 'custo_total'];

/** Booleano da query com padrão `true` (`considerarDescontos`): vazio = Sim. */
const booleanoQuerySim = z.preprocess(
  (v) =>
    v === 'true' || v === 'on' || v === '1' || v === true
      ? true
      : v === 'false' || v === '0' || v === false
        ? false
        : v === '' || v === null || v === undefined
          ? undefined
          : v,
  z.boolean('Use true ou false').default(true),
);

const camposProdutosVendidos = {
  ...camposPeriodoVendas,
  ...camposLojasRelatorio,
  /** O operador do caixa (Usuário PDV), pela venda. */
  operadorId: uuidOpcionalVendas,
  /** O vendedor **da venda** (`vendas.vendedor_id`, não o do item). */
  vendedorId: uuidOpcionalVendas,
  /**
   * Um produto, ou um combo: o combo escolhido traz os componentes vendidos por ele (REL-Q1 ★(A): o combo nunca é
   * linha própria). Nos "Não vendidos", o próprio produto.
   */
  produtoId: uuidOpcionalVendas,
  marcaId: uuidOpcionalVendas,
  /** Departamento: a categoria e as filhas (árvore), como no Produtos geral. */
  categoriaId: uuidOpcionalVendas,
  /**
   * Sim (padrão) = o valor com os descontos (`valor_liquido` do item, com o rateio do desconto e do acréscimo da
   * venda); Não = quantidade × o preço de tabela da regra no momento da venda (`preco_tabela`, não o varejo).
   */
  considerarDescontos: booleanoQuerySim,
  visao: z.preprocess(vazioIndefinido, z.enum(VISOES_PRODUTOS_VENDIDOS).default('mais_vendidos')),
  /** `campo:asc|desc` de `ORDENACOES_PRODUTOS_VENDIDOS` (padrão `quantidade:desc`; nos não vendidos, `nome:asc`). */
  ordenar: z.preprocess(
    vazioIndefinido,
    z
      .string()
      .regex(/^[a-z_]+:(asc|desc)$/, 'Use campo:asc ou campo:desc')
      .optional(),
  ),
};

type EntradaRegrasProdutosVendidos = Parameters<typeof regrasFiltrosVendas>[0] & {
  visao?: VisaoProdutosVendidos;
  ordenar?: string | undefined;
};

/** As regras comuns mais a ordenação pela visão. */
function regrasProdutosVendidos(v: EntradaRegrasProdutosVendidos, ctx: z.RefinementCtx): void {
  regrasFiltrosVendas(v, ctx);
  if (!v.ordenar) return;
  const campo = v.ordenar.split(':')[0]!;
  if (!(ORDENACOES_PRODUTOS_VENDIDOS as readonly string[]).includes(campo)) {
    ctx.addIssue({
      code: 'custom',
      path: ['ordenar'],
      message: `Use um de: ${ORDENACOES_PRODUTOS_VENDIDOS.join(', ')}`,
    });
    return;
  }
  const visao = v.visao ?? 'mais_vendidos';
  if (visao === 'nao_vendidos' && campo !== 'nome')
    ctx.addIssue({
      code: 'custom',
      path: ['ordenar'],
      message: 'Os produtos não vendidos saem em ordem de nome',
    });
  if (visaoSemPaginacao(visao) && campo === 'nome')
    ctx.addIssue({
      code: 'custom',
      path: ['ordenar'],
      message: 'Os mais e os menos vendidos usam um critério com número (quantidade, valor, lucro…)',
    });
}

/** Os filtros sem a página: os da exportação (`tarefas.parametros` guarda a entrada crua, validada de novo). */
export const filtrosProdutosVendidosSchema = z
  .object(camposProdutosVendidos)
  .superRefine(regrasProdutosVendidos);
export type FiltrosProdutosVendidos = z.output<typeof filtrosProdutosVendidosSchema>;

/** `GET /relatorios/produtos-vendidos`: os filtros e a página (ignorada nas visões sem paginação). */
export const consultaProdutosVendidosSchema = z
  .object({ ...camposProdutosVendidos, ...camposPaginaRelatorio })
  .superRefine(regrasProdutosVendidos);
export type ConsultaProdutosVendidos = z.output<typeof consultaProdutosVendidosSchema>;

/**
 * Um produto vendido no período (a soma dos itens que contam; o componente do combo é o produto da linha, REL-Q1
 * ★(A)). Valores em decimal (texto, 2 casas; a quantidade com 3): `valorTotal` pela escolha "Considerar descontos";
 * custo = Σ `custo_unitario × quantidade` dos itens com custo gravado, arredondado só na soma; lucro = Σ valor dos itens
 * com custo − o custo; margem = lucro ÷ esse mesmo valor × 100. Sem `vendas.ver_lucro`, o custo, o lucro e a margem vêm
 * nulos; sem item com custo gravado também (o "—").
 */
export interface LinhaProdutoVendido {
  produtoId: string;
  produtoCodigo: number;
  produtoNome: string;
  /** A sigla da unidade do cadastro do produto (não o snapshot do item). */
  unidade: string;
  quantidade: string;
  /** Nº de vendas com o produto. */
  numVendas: number;
  /** Valor ÷ quantidade, 2 casas (nulo com quantidade zero). */
  valorUnitarioMedio: string | null;
  valorTotal: string;
  custo: string | null;
  lucro: string | null;
  margem: string | null;
  /** Itens do produto sem custo gravado (fora do custo e do lucro); nulo sem `vendas.ver_lucro`. */
  itensSemCusto: number | null;
  /** Itens do produto com custo gravado zero (o lucro deles está inflado); nulo sem `vendas.ver_lucro`. */
  itensCustoZero: number | null;
}

/** Um produto ativo sem venda no período (com os mesmos filtros de loja, caixa, operador e vendedor). */
export interface LinhaProdutoNaoVendido {
  produtoId: string;
  produtoCodigo: number;
  produtoNome: string;
  unidade: string;
  marcaNome: string | null;
  /** O preço de venda do cadastro (o do produto, sem o de loja). */
  precoVenda: string;
}

/** Os totais do relatório inteiro (todos os vendidos com os filtros, não só a página ou a visão). Sem total de quantidade (unidades misturadas). */
export interface ResumoProdutosVendidos {
  /** Quantos produtos venderam. */
  produtos: number;
  valorTotal: string;
  custo: string | null;
  lucro: string | null;
  margem: string | null;
  /** Produtos com algum item sem custo gravado; nulo sem `vendas.ver_lucro`. */
  semCusto: number | null;
  /** Produtos com algum item de custo zero; nulo sem `vendas.ver_lucro`. */
  custoZero: number | null;
}

interface RespostaProdutosVendidosBase {
  /** O total de linhas da visão (nas sem paginação, as devolvidas). */
  total: number;
  pagina: number;
  tamanho: number;
  considerarDescontos: boolean;
  /** O nome do produto filtrado (o seletor reaberto pelo link mostra o nome). */
  referencias: { produto: { id: string; codigo: number; nome: string } | null };
}

export type RespostaProdutosVendidos =
  | (RespostaProdutosVendidosBase & {
      visao: Exclude<VisaoProdutosVendidos, 'nao_vendidos'>;
      /** Os totais do relatório inteiro (todos os vendidos com os filtros). */
      resumo: ResumoProdutosVendidos;
      itens: LinhaProdutoVendido[];
    })
  | (RespostaProdutosVendidosBase & {
      visao: 'nao_vendidos';
      /** Sem os totais dos vendidos (a lista dos não vendidos não tem números de venda). */
      resumo: null;
      itens: LinhaProdutoNaoVendido[];
    });

/**
 * O custo de um produto pela regra única dos relatórios por produto, a mesma conta do `sqlItensVendidos` da API (o
 * teste de integração dos Produtos vendidos confere os dois num caso em que arredondar por item daria outro número): Σ
 * `custo_unitario × quantidade` dos itens **com** custo gravado, arredondado só no fim (2 casas); nulo sem item com
 * custo. Como o `custo_unitario` é o custo do item ÷ a quantidade com 4 casas, pode diferir do `vendas.custo_total` em
 * centavos (custo 1,00 em 300 unidades → 0,0033 × 300 = 0,99): a diferença registrada com o Vendas geral. Não é o
 * `custoDosItens` do push (`sync/handlers/vendas.ts`), que calcula o custo gravado em cada item.
 */
export function custoProdutoRelatorio(
  itens: ReadonlyArray<{ quantidade: Valor; custoUnitario: Valor | null | undefined }>,
): string | null {
  const comCusto = itens.filter(
    (i) => i.custoUnitario !== null && i.custoUnitario !== undefined && i.custoUnitario !== '',
  );
  if (!comCusto.length) return null;
  return decTexto(
    comCusto.reduce((t, i) => t.plus(dec(i.custoUnitario).times(dec(i.quantidade))), dec(0)),
    2,
  );
}

// ---------------------------------------------------------------- Fechamento de caixa (ERP 16.7; MD 3.12.4; REL-B4)

/** Chave do relatório (rota `GET /relatorios/fechamento-caixa` e a da exportação, `…/exportar`). */
export const RELATORIO_FECHAMENTO_CAIXA = 'fechamento-caixa';

/**
 * A situação do fechamento (MD 3.12.4; F3-B9): `fechada` = sem a conferência do gerente; `conferida` e `divergente`
 * vêm de `conferencias_caixa`. O relatório só tem sessões **com** o fechamento do caixa (a aberta e a fechada pela nuvem
 * sem o `caixa.fechado` ficam na nota, `sessoesSemFechamento`).
 */
export const SITUACOES_FECHAMENTO_CAIXA = ['fechada', 'conferida', 'divergente'] as const;
export type SituacaoFechamentoCaixa = (typeof SITUACOES_FECHAMENTO_CAIXA)[number];
export const ROTULOS_SITUACAO_FECHAMENTO_CAIXA: Record<SituacaoFechamentoCaixa, string> = {
  fechada: 'Não conferida',
  conferida: 'Conferida',
  divergente: 'Divergente',
};

/**
 * Ordenações (`campo:asc|desc`); o desempate é sempre o dia, a hora do fechamento e a sessão. `diferenca` ordena pelo
 * valor absoluto (as maiores faltas e sobras juntas).
 */
export const ORDENACOES_FECHAMENTO_CAIXA = [
  'data',
  'loja',
  'operador',
  'calculado',
  'digitado',
  'diferenca',
] as const;
export type OrdenacaoFechamentoCaixa = (typeof ORDENACOES_FECHAMENTO_CAIXA)[number];
export const ROTULOS_ORDENACAO_FECHAMENTO_CAIXA: Record<OrdenacaoFechamentoCaixa, string> = {
  data: 'Data',
  loja: 'Loja e caixa',
  operador: 'Operador',
  calculado: 'Valor calculado',
  digitado: 'Valor digitado',
  diferenca: 'Diferença',
};
/**
 * As ordenações que leem o esperado do fechamento cego (O3): exigem `fechamentos_caixa.ver` além do relatório (403 sem
 * ela), como o valor calculado e as diferenças, que vêm nulos.
 */
export const ORDENACOES_FECHAMENTO_CAIXA_CEGO: readonly string[] = ['calculado', 'diferenca'];

const camposFechamentoCaixa = {
  ...camposPeriodoVendas,
  ...camposLojasRelatorio,
  /** Quem abriu a sessão (`sessoes_caixa.operador_id`). */
  operadorId: uuidOpcionalVendas,
  situacao: z.preprocess(vazioIndefinido, z.enum(SITUACOES_FECHAMENTO_CAIXA).optional()),
  /** `campo:asc|desc` de `ORDENACOES_FECHAMENTO_CAIXA` (padrão `data:asc`). */
  ordenar: z.preprocess(
    vazioIndefinido,
    z
      .string()
      .regex(/^[a-z_]+:(asc|desc)$/, 'Use campo:asc ou campo:desc')
      .optional(),
  ),
};

type EntradaRegrasFechamentoCaixa = Parameters<typeof regrasFiltrosVendas>[0] & {
  ordenar?: string | undefined;
};

/** As regras comuns mais a ordenação conhecida. */
function regrasFechamentoCaixa(v: EntradaRegrasFechamentoCaixa, ctx: z.RefinementCtx): void {
  regrasFiltrosVendas(v, ctx);
  const campo = v.ordenar?.split(':')[0];
  if (campo && !(ORDENACOES_FECHAMENTO_CAIXA as readonly string[]).includes(campo))
    ctx.addIssue({
      code: 'custom',
      path: ['ordenar'],
      message: `Use um de: ${ORDENACOES_FECHAMENTO_CAIXA.join(', ')}`,
    });
}

/** Os filtros sem a página: os da exportação (`tarefas.parametros` guarda a entrada crua, validada de novo). */
export const filtrosFechamentoCaixaSchema = z
  .object(camposFechamentoCaixa)
  .superRefine(regrasFechamentoCaixa);
export type FiltrosFechamentoCaixa = z.output<typeof filtrosFechamentoCaixaSchema>;

/** `GET /relatorios/fechamento-caixa`: os filtros e a página. */
export const consultaFechamentoCaixaSchema = z
  .object({ ...camposFechamentoCaixa, ...camposPaginaRelatorio })
  .superRefine(regrasFechamentoCaixa);
export type ConsultaFechamentoCaixa = z.output<typeof consultaFechamentoCaixaSchema>;

/**
 * Um fechamento ou troca de turno (uma sessão com `fechamentos_caixa`). Valores em decimal (texto, 2 casas): `diferenca`
 * = digitado − calculado, **com sinal** (negativo = falta; a tela mostra o valor absoluto com a cor);
 * `diferencaFormas` = Σ |diferença| das formas, só quando passa da do total (−5 no dinheiro e +5 no PIX somam zero,
 * mas estão errados). **Fechamento cego (O3):** sem `fechamentos_caixa.ver`, o calculado, as diferenças e o conferido
 * vêm nulos (o conferido, com a situação, contaria o esperado).
 */
export interface LinhaFechamentoCaixa {
  sessaoId: string;
  fechamentoId: string;
  lojaId: string;
  lojaCodigo: number;
  lojaNome: string;
  lojaTreino: boolean;
  /** O fuso da loja (`lojas.fuso_horario`): o "Fechado em" sai nele, na tela e no arquivo. */
  lojaFuso: string;
  numeroCaixa: number;
  /** Quem abriu a sessão. */
  operadorNome: string | null;
  /** Quem estava no caixa no fechamento (`usuario_anterior_id`). */
  fechadoPorNome: string | null;
  /** O dia operacional da sessão. */
  diaOperacional: string;
  /** `fechamentos_caixa.ocorrido_em` (ISO, UTC). */
  fechadoEm: string;
  tipo: 'fechamento' | 'troca_turno';
  /** Sim = fechamento; Não = troca de turno (a gaveta passa adiante). */
  zeraCaixa: boolean;
  valorCalculado: string | null;
  valorDigitado: string;
  diferenca: string | null;
  diferencaFormas: string | null;
  situacao: SituacaoFechamentoCaixa;
  /** Σ conferido pelo gerente (F3-B9); nulo sem conferência ou sem `fechamentos_caixa.ver`. */
  valorConferido: string | null;
}

/**
 * Os totais do relatório inteiro (todos os fechamentos com os filtros). `diferencaAbsoluta` = Σ |diferença| das sessões
 * (a linha de totais, sob a coluna Diferença); `diferencaFormas` = Σ |diferença| de cada forma de cada sessão (as formas
 * não se compensam, F3-B9); `saldo` = Σ diferença, com sinal (a falta e a sobra se compensam). Sem
 * `fechamentos_caixa.ver`, os que leem o calculado vêm nulos.
 */
export interface ResumoFechamentoCaixa {
  sessoes: number;
  calculado: string | null;
  digitado: string;
  diferencaAbsoluta: string | null;
  diferencaFormas: string | null;
  saldo: string | null;
}

export interface RespostaFechamentoCaixa {
  itens: LinhaFechamentoCaixa[];
  /** O total de fechamentos com os filtros. */
  total: number;
  pagina: number;
  tamanho: number;
  resumo: ResumoFechamentoCaixa;
  /**
   * As sessões do período (com as mesmas lojas, caixa e operador) **sem** o fechamento do caixa: abertas ou fechadas
   * pela nuvem sem o `caixa.fechado` (para a nota).
   */
  sessoesSemFechamento: number;
  /** Se quem consulta vê o esperado (`fechamentos_caixa.ver`): sem ela, o calculado e as diferenças vêm nulos. */
  verEsperado: boolean;
}

// ---------------------------------------------------------------- Sangria/Reforço (ERP 16.8; MD 3.12.2; REL-B5)

/** Chave do relatório (rota `GET /relatorios/sangria-reforco` e a da exportação, `…/exportar`). */
export const RELATORIO_SANGRIA_REFORCO = 'sangria-reforco';

/**
 * O filtro "Tipo" (ERP 16.8): `todos` (padrão), `sangria` ou `reforco`. Pela REL-Q4 ★(A) (padrão até a confirmação do
 * dono, D149), a **Sangria** é a sangria avulsa e a do fechamento (`TIPOS_MOVIMENTO_SANGRIA`) e o **Reforço** é o reforço
 * avulso e o fundo de troco da abertura (`TIPOS_MOVIMENTO_REFORCO`), como nas telas Reforços e Sangrias (15.2, 15.3); o
 * estorno de venda e a devolução de troca não são sangria nem reforço e ficam fora.
 */
export const TIPOS_SANGRIA_REFORCO = ['todos', 'sangria', 'reforco'] as const;
export type TipoSangriaReforco = (typeof TIPOS_SANGRIA_REFORCO)[number];
export const ROTULOS_TIPO_SANGRIA_REFORCO: Record<TipoSangriaReforco, string> = {
  todos: 'Todos',
  sangria: 'Sangria',
  reforco: 'Reforço',
};

/** O grupo do relatório: Sangria ou Reforço. */
export type GrupoSangriaReforco = Exclude<TipoSangriaReforco, 'todos'>;

/** Os tipos de `movimentos_caixa` do relatório (o "Subtipo"): os das telas Reforços e Sangrias. */
export const SUBTIPOS_SANGRIA_REFORCO = [...TIPOS_MOVIMENTO_REFORCO, ...TIPOS_MOVIMENTO_SANGRIA] as const;
export type SubtipoSangriaReforco = (typeof SUBTIPOS_SANGRIA_REFORCO)[number];

/** O grupo de cada subtipo (a abertura é reforço; a sangria do fechamento é sangria). */
export const GRUPO_SUBTIPO_SANGRIA_REFORCO: Record<SubtipoSangriaReforco, GrupoSangriaReforco> = {
  abertura: 'reforco',
  reforco: 'reforco',
  sangria: 'sangria',
  sangria_fechamento: 'sangria',
};

/**
 * "Situação": `todos` (padrão), `ativos` ou `cancelados` (o "Somente cancelados" do Nuvem3). Os valores das telas
 * Reforços e Sangrias (`SITUACOES_MOVIMENTO_CAIXA`), mas na ordem da 16.8, com o padrão primeiro (a das opções).
 */
export const SITUACOES_SANGRIA_REFORCO = [
  'todos',
  'ativos',
  'cancelados',
] as const satisfies readonly (typeof SITUACOES_MOVIMENTO_CAIXA)[number][];
export type SituacaoSangriaReforco = (typeof SITUACOES_SANGRIA_REFORCO)[number];
export const ROTULOS_SITUACAO_SANGRIA_REFORCO: Record<SituacaoSangriaReforco, string> = {
  todos: 'Todos',
  ativos: 'Não cancelados',
  cancelados: 'Somente cancelados',
};

const camposSangriaReforco = {
  ...camposPeriodoVendas,
  ...camposLojasRelatorio,
  /** O operador do caixa no movimento (`movimentos_caixa.operador_id`). */
  operadorId: uuidOpcionalVendas,
  tipo: z.preprocess(vazioIndefinido, z.enum(TIPOS_SANGRIA_REFORCO).default('todos')),
  subtipo: z.preprocess(vazioIndefinido, z.enum(SUBTIPOS_SANGRIA_REFORCO).optional()),
  situacao: z.preprocess(vazioIndefinido, z.enum(SITUACOES_SANGRIA_REFORCO).default('todos')),
};

type EntradaRegrasSangriaReforco = Parameters<typeof regrasFiltrosVendas>[0] & {
  tipo?: TipoSangriaReforco;
  subtipo?: SubtipoSangriaReforco | undefined;
};

/** As regras comuns mais o subtipo dentro do tipo escolhido (a abertura não é sangria). */
function regrasSangriaReforco(v: EntradaRegrasSangriaReforco, ctx: z.RefinementCtx): void {
  regrasFiltrosVendas(v, ctx);
  if (v.subtipo && v.tipo && v.tipo !== 'todos' && GRUPO_SUBTIPO_SANGRIA_REFORCO[v.subtipo] !== v.tipo)
    ctx.addIssue({
      code: 'custom',
      path: ['subtipo'],
      message: `O subtipo não é do tipo ${ROTULOS_TIPO_SANGRIA_REFORCO[v.tipo]}`,
    });
}

/** Os filtros sem a página: os da exportação (`tarefas.parametros` guarda a entrada crua, validada de novo). */
export const filtrosSangriaReforcoSchema = z.object(camposSangriaReforco).superRefine(regrasSangriaReforco);
export type FiltrosSangriaReforco = z.output<typeof filtrosSangriaReforcoSchema>;

/** `GET /relatorios/sangria-reforco`: os filtros e a página. */
export const consultaSangriaReforcoSchema = z
  .object({ ...camposSangriaReforco, ...camposPaginaRelatorio })
  .superRefine(regrasSangriaReforco);
export type ConsultaSangriaReforco = z.output<typeof consultaSangriaReforcoSchema>;

/**
 * Um movimento de sangria ou de reforço (`movimentos_caixa`), pelo dia operacional **da sessão** (D7). `valor` em
 * decimal (texto, 2 casas), sempre positivo (o `grupo` diz se entrou ou saiu da gaveta).
 */
export interface LinhaSangriaReforco {
  id: string;
  grupo: GrupoSangriaReforco;
  tipo: SubtipoSangriaReforco;
  lojaId: string;
  lojaCodigo: number;
  lojaNome: string;
  lojaTreino: boolean;
  /** O fuso da loja (`lojas.fuso_horario`): a Data/Hora e a do cancelamento saem nele, na tela e no arquivo. */
  lojaFuso: string;
  numeroCaixa: number;
  /** O operador do caixa no movimento. */
  operadorNome: string | null;
  /** Quem retirou (sangria) ou entregou (reforço): o usuário ou o nome digitado. */
  quemRetira: string | null;
  observacao: string | null;
  infAdicionais: string | null;
  /** O dia operacional da sessão (o do filtro). */
  diaOperacional: string;
  /** `movimentos_caixa.ocorrido_em` (ISO, UTC). */
  ocorridoEm: string;
  cancelado: boolean;
  /** ISO, UTC; nulo no não cancelado. */
  canceladoEm: string | null;
  motivoCancelamento: string | null;
  valor: string;
}

/** Quantidade e soma (decimal, texto). */
export interface SomaSangriaReforco {
  quantidade: number;
  valor: string;
}

/**
 * Os quadros do relatório (16.8): as **Sangrias** e os **Reforços** não cancelados e os **Cancelados** (dos dois
 * grupos), com todos os filtros **menos** a situação: escolher "Somente cancelados" muda a lista, não os quadros.
 */
export interface ResumoSangriaReforco {
  sangrias: SomaSangriaReforco;
  reforcos: SomaSangriaReforco;
  cancelados: SomaSangriaReforco;
}

export interface RespostaSangriaReforco {
  itens: LinhaSangriaReforco[];
  /** O total de movimentos com os filtros (com a situação). */
  total: number;
  pagina: number;
  tamanho: number;
  resumo: ResumoSangriaReforco;
}

// ---------------------------------------------------------------- Vendas por forma de pagamento (ERP 16.16; REL-B6)

/** Chave do relatório (rota `GET /relatorios/vendas-forma-pagamento` e a da exportação, `…/exportar`). */
export const RELATORIO_VENDAS_FORMA_PAGAMENTO = 'vendas-forma-pagamento';

/**
 * Os filtros (ERP 16.16): o período, as lojas, a loja de treino e o caixa, os comuns (`filtrosVendasComunsSchema`).
 * Sem página: as formas são poucas e a resposta vem inteira (a tela e o arquivo leem os mesmos filtros).
 */
export const filtrosVendasFormaPagamentoSchema = filtrosVendasComunsSchema;
export type FiltrosVendasFormaPagamento = z.output<typeof filtrosVendasFormaPagamentoSchema>;

/**
 * Uma forma de pagamento no período: os pagamentos **aprovados** das vendas que contam (o estornado do cancelamento
 * fica fora). Os valores em decimal (texto, 2 casas); os percentuais com 2 casas, nulos na divisão por zero.
 */
export interface LinhaVendaFormaPagamento {
  formaPagamentoId: string;
  /** A descrição **atual** da forma (`formas_pagamento.descricao`); a do pagamento (`descricao_forma`) sem a forma. */
  descricao: string;
  /** O tipo da forma (`dinheiro`, `pix`, `cartao_debito`…): o atual, ou o do pagamento sem a forma. */
  tipoForma: string;
  /** Vendas distintas com a forma (a venda paga em duas formas conta nas duas). */
  quantidade: number;
  /** Σ `pagamentos_venda.valor` (já sem o troco; com a parte da taxa de serviço, quando houver). */
  total: string;
  /** Total ÷ Total geral × 100. */
  percentual: string | null;
  /** Total ÷ Quantidade. */
  ticketMedio: string | null;
  /** Σ `round(valor × taxa_pct ÷ 100, 2)`, pelo percentual gravado em cada pagamento (o da maquininha na venda). */
  taxaEstimada: string;
  /** Total − Taxa estimada. */
  liquidoEstimado: string;
}

/**
 * A linha de **Total geral**: Σ das formas (= Σ `vendas.total` das vendas que contam, pela conferência do push); a
 * quantidade é de vendas **distintas** (a paga em duas formas conta uma vez), e o ticket médio é sobre ela. O
 * percentual é 100,00 com algum valor e nulo no período sem vendas.
 */
export type TotalVendasFormaPagamento = Omit<
  LinhaVendaFormaPagamento,
  'formaPagamentoId' | 'descricao' | 'tipoForma'
>;

export interface RespostaVendasFormaPagamento {
  /** As formas, do maior total para o menor (o desempate é a descrição). */
  itens: LinhaVendaFormaPagamento[];
  totalGeral: TotalVendasFormaPagamento;
}
