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
import { CORTES_CURVA_ABC_PADRAO, type ClasseCurvaAbc, type ClasseResumoCurvaAbc } from './curva-abc.js';
import { dec, decTexto, type Valor } from './decimal.js';
import { camposPagina } from './relatorios-produtos.js';
import { conferirPeriodo, listaDaQuery, MAXIMO_DIAS_MOVIMENTACAO } from './relatorios.js';
import { reaisTemplate } from './templates.js';
import { ROTULOS_RESOLUCAO_TROCA } from './vales-erp.js';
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

/**
 * O caixa como a tela dos relatórios de venda o mostra (F3-B57): o 0 é o da venda feita no ERP, `"ERP"`; os demais, o
 * número (`"2"`). No arquivo, só o 0 vira texto: o caixa do PDV continua número na planilha (ordenar e filtrar).
 */
export const rotuloCaixaVenda = (numeroCaixa: number): string =>
  numeroCaixa === 0 ? 'ERP' : String(numeroCaixa);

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
  regraCaixaComUmaLoja(v, ctx);
}

/**
 * O caixa só com exatamente uma loja (o número se repete entre as lojas). Parte do `regrasFiltrosVendas`; sozinha no
 * relatório sem o período comum (a Evolução, que tem os anos no lugar das datas; REL-B7).
 */
export function regraCaixaComUmaLoja(
  v: { lojaIds?: string[] | undefined; numeroCaixa?: number | undefined },
  ctx: z.RefinementCtx,
): void {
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

/**
 * Tipo (ERP 16.15): as vendas que contam, só as canceladas ou as **trocas** (F3-B50A; D221): uma linha por troca
 * registrada (não cancelada), do caixa ou do ERP, pelo dia operacional da troca, com os totais à parte, como as
 * canceladas. As trocas só na visão por linha (sem "Agrupado por") e sem o filtro de forma de pagamento.
 */
export const TIPOS_VENDAS_GERAL = ['vendas', 'canceladas', 'trocas'] as const;
export type TipoVendasGeral = (typeof TIPOS_VENDAS_GERAL)[number];
export const ROTULOS_TIPO_VENDAS_GERAL: Record<TipoVendasGeral, string> = {
  vendas: 'Vendas',
  canceladas: 'Canceladas',
  trocas: 'Trocas',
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
/**
 * Ordenações do Tipo "Trocas" (F3-B50A): a data (o dia operacional da troca e a hora), o número da troca, a loja e o
 * caixa, o cliente, o operador e o valor devolvido (`total`); o desempate é sempre a data, a hora e o id.
 */
export const ORDENACOES_VENDAS_GERAL_TROCAS = [
  'data',
  'numero',
  'loja',
  'cliente',
  'usuario',
  'total',
] as const;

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
  tipo?: TipoVendasGeral;
  ordenar?: string | undefined;
};

/**
 * As regras comuns mais as do Vendas geral: os pares que se excluem, a forma exigida, a ordenação da visão e, no Tipo
 * "Trocas", a visão por linha sem a forma de pagamento.
 */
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
  const trocas = v.tipo === 'trocas';
  if (trocas && (v.agruparPor ?? 'nenhum') !== 'nenhum')
    ctx.addIssue({
      code: 'custom',
      path: ['agruparPor'],
      message: 'As trocas saem uma por linha, sem "Agrupado por"',
    });
  if (trocas && v.formaPagamentoId)
    ctx.addIssue({
      code: 'custom',
      path: ['formaPagamentoId'],
      message: 'A forma de pagamento não se aplica às trocas',
    });
  if (v.ordenar) {
    const campo = v.ordenar.split(':')[0]!;
    const validos: readonly string[] = trocas
      ? ORDENACOES_VENDAS_GERAL_TROCAS
      : (v.agruparPor ?? 'nenhum') === 'nenhum'
        ? ORDENACOES_VENDAS_GERAL
        : ORDENACOES_VENDAS_GERAL_AGRUPADO;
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
 * Uma troca do Tipo "Trocas" do Vendas geral (F3-B50A; D221): a troca registrada (não cancelada), do caixa ou do ERP,
 * no **dia operacional da troca** (o da sessão do caixa; na feita no ERP, o de `ocorrida_em` pelo corte da loja). O
 * valor devolvido é a regra da devolução (Σ `itens_troca.valor_total`); o custo é o da entrada no estoque (o produzido e
 * o complemento não devolvem os insumos: custo zero), nulo sem `vendas.ver_lucro`.
 */
export interface LinhaTrocaVendaGeral {
  id: string;
  /** O número da troca na nuvem (`trocas.codigo`). */
  codigo: number;
  origem: 'pdv' | 'erp';
  lojaId: string;
  lojaCodigo: number;
  lojaNome: string;
  lojaTreino: boolean;
  /** O fuso da loja: a Data/Hora sai nele. */
  lojaFuso: string;
  numeroCaixa: number;
  /** O cliente da venda de origem, senão o da troca; nulo sem cliente cadastrado. */
  clienteId: string | null;
  /** O nome do cliente, ou "Consumidor". */
  clienteNome: string;
  /**
   * A venda de origem (`trocas.venda_origem_id`): nula só na troca registrada sem venda de origem (`semVendaOrigem`).
   * O número fica nulo também enquanto a venda, de outro terminal, ainda não chegou à nuvem (F3-B44): a tela e o arquivo
   * mostram então "Venda ainda não sincronizada" (`textoVendaOrigemTroca`), sem link.
   */
  vendaOrigemId: string | null;
  vendaOrigemNumero: string | null;
  /** A troca registrada sem venda de origem (`trocas.sem_venda_origem`, D92): "Sem venda de origem". */
  semVendaOrigem: boolean;
  diaOperacional: string;
  /** `ocorrida_em` (ISO, UTC). */
  ocorridaEm: string;
  operadorNome: string | null;
  resolucao: 'vale_troca' | 'troca_imediata' | 'dinheiro';
  motivo: string;
  /** Os itens devolvidos (linhas de `itens_troca`). */
  itens: number;
  /** Σ `itens_troca.valor_total`, 2 casas. */
  valorDevolvido: string;
  /**
   * Na devolução da venda do ERP com parte a prazo (README da API › decisão 287), o que o valor devolvido abateu do a
   * prazo e não voltou ao cliente (a auditoria da gravação); nulo na troca do caixa e na devolução sem o abatimento.
   */
  valorAPrazoAbatido: string | null;
  /** O custo da entrada no estoque (2 casas); nulo sem `vendas.ver_lucro`. */
  custo: string | null;
}

/**
 * O texto da "Resolução" do Tipo "Trocas" (tela e arquivo iguais). A devolução do ERP que o a prazo cobriu inteira grava
 * `dinheiro` (a coluna não aceita nulo) sem nenhum dinheiro sair: o relatório diz "Abatido do a prazo"; a que abateu
 * uma parte diz quanto (decisão 287 da API). O valor devolvido continua o da mercadoria.
 */
export function textoResolucaoTroca(t: {
  resolucao: string;
  valorDevolvido: Valor;
  valorAPrazoAbatido: Valor | null;
}): string {
  const rotulo = ROTULOS_RESOLUCAO_TROCA[t.resolucao] ?? t.resolucao;
  if (t.valorAPrazoAbatido === null || !dec(t.valorAPrazoAbatido).gt(0)) return rotulo;
  if (!dec(t.valorDevolvido).gt(t.valorAPrazoAbatido)) return 'Abatido do a prazo (nada voltou ao cliente)';
  return `${rotulo} (${reaisTemplate(t.valorAPrazoAbatido)} abatidos do a prazo)`;
}

export const TEXTO_SEM_VENDA_ORIGEM = 'Sem venda de origem';
export const TEXTO_VENDA_ORIGEM_NAO_SINCRONIZADA = 'Venda ainda não sincronizada';

/**
 * O texto da "Venda de origem" do Tipo "Trocas" (tela e arquivo iguais): o número da venda; "Sem venda de origem" só na
 * troca registrada sem origem (F3-Q21, ERP 16.15); "Venda ainda não sincronizada" na troca que cita uma venda que a
 * nuvem ainda não recebeu (de outro terminal, F3-B44), para o relatório não afirmar que a troca não tem origem.
 */
export function textoVendaOrigemTroca(t: {
  semVendaOrigem: boolean;
  vendaOrigemNumero: string | null;
}): string {
  if (t.vendaOrigemNumero !== null) return t.vendaOrigemNumero;
  return t.semVendaOrigem ? TEXTO_SEM_VENDA_ORIGEM : TEXTO_VENDA_ORIGEM_NAO_SINCRONIZADA;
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

/**
 * Os cards do período inteiro (não da página). No Tipo "Trocas" (F3-B50A), `quantidade` = as trocas, `total` = o valor
 * devolvido e `custo` = o custo da entrada; o subtotal, os acréscimos e os descontos ficam zerados e o resto nulo.
 */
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
  /**
   * F3-B50A (D221): no Tipo "Vendas", o valor devolvido pelas trocas do período (pelo dia operacional da troca, com os
   * filtros que se aplicam a ela), as trocas e o total líquido = total − devolvido (a venda continua com o total
   * cobrado). Nulos no Tipo "Canceladas", com o filtro de forma de pagamento (a troca não tem forma) e no Tipo "Trocas".
   */
  devolvido: string | null;
  trocas: number | null;
  liquido: string | null;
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
  | (RespostaVendasGeralBase & {
      tipo: Exclude<TipoVendasGeral, 'trocas'>;
      agruparPor: 'nenhum';
      itens: LinhaVendaGeral[];
    })
  | (RespostaVendasGeralBase & {
      tipo: Exclude<TipoVendasGeral, 'trocas'>;
      agruparPor: Exclude<AgrupamentoVendasGeral, 'nenhum'>;
      itens: LinhaGrupoVendaGeral[];
    })
  | (RespostaVendasGeralBase & { tipo: 'trocas'; agruparPor: 'nenhum'; itens: LinhaTrocaVendaGeral[] });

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
 *
 * **Devolução (F3-B50A; D221):** as trocas do período (pelo dia operacional da troca) entram na coluna "Devolvido"
 * (`quantidadeDevolvida`, `valorDevolvido`) e a quantidade, o valor, o custo e o lucro saem **líquidos** dela: o custo
 * devolvido é o da entrada no estoque (o produzido e o complemento não devolvem os insumos, e o custo fica inteiro). O
 * produto devolvido e não vendido no período aparece com o valor negativo (`numVendas` 0).
 */
export interface LinhaProdutoVendido {
  produtoId: string;
  produtoCodigo: number;
  produtoNome: string;
  /** A sigla da unidade do cadastro do produto (não o snapshot do item). */
  unidade: string;
  /** A quantidade líquida: a vendida menos a devolvida no período. */
  quantidade: string;
  /** A quantidade devolvida pelas trocas do período (3 casas; `0.000` sem troca). */
  quantidadeDevolvida: string;
  /** Nº de vendas com o produto. */
  numVendas: number;
  /** O valor vendido ÷ a quantidade vendida (o preço médio de venda), 2 casas; nulo sem venda. */
  valorUnitarioMedio: string | null;
  /** O valor líquido: o vendido menos o devolvido. */
  valorTotal: string;
  /** O valor devolvido pelas trocas do período (`0.00` sem troca). */
  valorDevolvido: string;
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
  /** Quantos produtos venderam (ou foram devolvidos) no período: as linhas. */
  produtos: number;
  /** Σ valor líquido (o vendido menos o devolvido). */
  valorTotal: string;
  /** Σ valor devolvido pelas trocas do período (F3-B50A). */
  valorDevolvido: string;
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
 * mas estão errados). `recebimentosCrediarioDinheiro` = o termo do crediário recebido em dinheiro no calculado da
 * gaveta (PDV 20.4; os recebimentos da sessão menos os cancelados nela; F4-B25b). **Fechamento cego (O3):** sem
 * `fechamentos_caixa.ver`, o calculado, as diferenças, o termo do crediário e o conferido vêm nulos (o conferido, com
 * a situação, contaria o esperado).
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
  /** Σ crediário recebido em dinheiro na sessão − o cancelado nela (F4-B25b); nulo sem `fechamentos_caixa.ver`. */
  recebimentosCrediarioDinheiro: string | null;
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
  /** Σ do crediário recebido em dinheiro (F4-B25b); nulo sem `fechamentos_caixa.ver`. */
  recebimentosCrediarioDinheiro: string | null;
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

// ---------------------------------------------------------------- Evolução de vendas (ERP 16.10; REL-B7)

/** Chave do relatório (rota `GET /relatorios/evolucao-vendas` e a da exportação, `…/exportar`). */
export const RELATORIO_EVOLUCAO_VENDAS = 'evolucao-vendas';

/**
 * O "Tipo" (ERP 16.10): como as vendas dos dois anos se alinham numa linha — **dia** (o dia do mês com um mês escolhido;
 * `dd/mm` no ano inteiro), **semana** (a semana ISO, de segunda a domingo), **mês** e **hora** (a hora local da venda).
 */
export const TIPOS_EVOLUCAO_VENDAS = ['dia', 'semana', 'mes', 'hora'] as const;
export type TipoEvolucaoVendas = (typeof TIPOS_EVOLUCAO_VENDAS)[number];

/** Os anos aceitos (folga larga para os dois lados; protege a conta das datas de um ano absurdo). */
export const ANO_MINIMO_EVOLUCAO = 2000;
export const ANO_MAXIMO_EVOLUCAO = 2100;

/** Os meses (1 = janeiro) e os dias da semana (1 = segunda, ISO) como aparecem na tela e no arquivo. */
export const MESES_CURTOS = [
  'jan',
  'fev',
  'mar',
  'abr',
  'mai',
  'jun',
  'jul',
  'ago',
  'set',
  'out',
  'nov',
  'dez',
] as const;
export const DIAS_SEMANA_CURTOS = ['seg', 'ter', 'qua', 'qui', 'sex', 'sáb', 'dom'] as const;

const anoEvolucao = (rotulo: string) =>
  z.preprocess(
    vazioIndefinido,
    z.coerce
      .number({ error: `Informe o ${rotulo}` })
      .int(`${rotulo} inválido`)
      .min(ANO_MINIMO_EVOLUCAO, `${rotulo} a partir de ${ANO_MINIMO_EVOLUCAO}`)
      .max(ANO_MAXIMO_EVOLUCAO, `${rotulo} até ${ANO_MAXIMO_EVOLUCAO}`),
  );

/**
 * Os filtros (ERP 16.10): `ano1` e `ano2` obrigatórios (2000–2100), o `mes` (1–12; vazio = "Ano inteiro"), o `tipo`
 * (`dia` de padrão), as lojas, a loja de treino e o caixa (só com uma loja), os comuns sem o período: os anos e o mês
 * são o período. Sem página: no máximo 366 linhas (o dia no ano inteiro), e a resposta vem inteira.
 */
export const filtrosEvolucaoVendasSchema = z
  .object({
    ano1: anoEvolucao('Ano 1'),
    ano2: anoEvolucao('Ano 2'),
    mes: z.preprocess(
      vazioIndefinido,
      z.coerce.number().int('Mês inválido').min(1, 'Mês inválido').max(12, 'Mês inválido').optional(),
    ),
    tipo: z.preprocess(vazioIndefinido, z.enum(TIPOS_EVOLUCAO_VENDAS).default('dia')),
    ...camposLojasRelatorio,
  })
  .superRefine(regraCaixaComUmaLoja);
export type FiltrosEvolucaoVendas = z.output<typeof filtrosEvolucaoVendasSchema>;

/** O pedaço de um ano numa linha da Evolução: os dias operacionais (as pontas incluídas) e o dia da semana. */
export interface IntervaloEvolucao {
  /** `AAAA-MM-DD`. */
  inicio: string;
  fim: string;
  /** Só por dia: 1 = segunda … 7 = domingo (ISO); nulo nos outros tipos. */
  diaSemana: number | null;
}

/**
 * Uma linha da Evolução antes da soma: a chave, o rótulo, a hora (só por hora) e o pedaço de cada ano. O ano em que a
 * linha **não existe** fica nulo (o 29/02 do ano não bissexto, o dia 31 de um mês de 30, a semana 53 do ano de 52 ou a
 * semana que não toca o mês escolhido naquele ano): a tela mostra "—", não zero.
 */
export interface PeriodoEvolucao {
  /** A posição da linha (1, 2, …), a ordem da tela, do gráfico e do arquivo. */
  ordem: number;
  /**
   * `MM-DD` (dia no ano inteiro), o dia do mês, a semana (com o mês, a posição: `00` e `53` nas pontas), o mês ou a
   * hora, com 2 dígitos.
   */
  chave: string;
  /** O que a tela mostra: `10/11`, `10`, `46` (ou `01/53` na ponta), `nov` ou `02h`. */
  rotulo: string;
  /** Só por hora: a hora local da venda (0–23); nulo nos outros tipos. */
  hora: number | null;
  ano1: IntervaloEvolucao | null;
  ano2: IntervaloEvolucao | null;
}

const DIA_MS = 86_400_000;
const dois = (n: number) => String(n).padStart(2, '0');
/** O dia (UTC, sem hora) como `AAAA-MM-DD`. */
const textoDia = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const diaUtc = (ano: number, mes: number, dia: number) => Date.UTC(ano, mes - 1, dia);
/** Dias do mês (fevereiro com 29 no ano bissexto). */
const diasNoMes = (ano: number, mes: number) => new Date(Date.UTC(ano, mes, 0)).getUTCDate();
/** 1 = segunda … 7 = domingo. */
const diaSemanaIso = (ms: number) => ((new Date(ms).getUTCDay() + 6) % 7) + 1;
/** A segunda-feira da semana ISO 1 do ano: a semana que contém o 04/01. */
const segundaSemana1 = (ano: number) => {
  const quatro = diaUtc(ano, 1, 4);
  return quatro - (diaSemanaIso(quatro) - 1) * DIA_MS;
};
/** Semanas do ano ISO (52 ou 53): a do 28/12 é sempre a última. */
const semanasNoAnoIso = (ano: number) =>
  Math.floor((diaUtc(ano, 12, 28) - segundaSemana1(ano)) / (7 * DIA_MS)) + 1;

/** O intervalo de um ano para o dia, o mês e a hora: o mês escolhido, ou o ano inteiro. */
function periodoDoAno(ano: number, mes: number | undefined): IntervaloEvolucao {
  return mes === undefined
    ? { inicio: `${ano}-01-01`, fim: `${ano}-12-31`, diaSemana: null }
    : {
        inicio: `${ano}-${dois(mes)}-01`,
        fim: `${ano}-${dois(mes)}-${dois(diasNoMes(ano, mes))}`,
        diaSemana: null,
      };
}

/** O dia `mes`/`dia` no ano, ou nulo quando ele não existe (29/02 do ano não bissexto, 31 de um mês de 30). */
function diaDoAno(ano: number, mes: number, dia: number): IntervaloEvolucao | null {
  if (dia > diasNoMes(ano, mes)) return null;
  const ms = diaUtc(ano, mes, dia);
  return { inicio: textoDia(ms), fim: textoDia(ms), diaSemana: diaSemanaIso(ms) };
}

/** A semana de um ano numa linha da Evolução: o pedaço e o número ISO dela (o do ano ISO a que ela pertence). */
interface SemanaEvolucao {
  intervalo: IntervaloEvolucao;
  numero: number;
}

/**
 * As semanas do ano, cada uma na sua linha (segunda a domingo, inteiras):
 * - **no ano inteiro**, as semanas do **ano ISO** (1 a 52 ou 53): as do começo de janeiro que caem na última semana do
 *   ano anterior ficam com ele, e as do fim de dezembro na semana 1 do seguinte também — o total é o do ano ISO;
 * - **com o mês**, **todas** as semanas que tocam o mês pelo calendário (da semana do dia 1 à do último dia), inteiras:
 *   as das pontas trazem dias do mês vizinho, e nenhum dia do mês fica fora. A semana do ano ISO vizinho entra na
 *   ponta: em janeiro, a do 01/01 que é a última (52 ou 53) do ano anterior fica na linha 0, antes da semana 1; em
 *   dezembro, a do 31/12 que é a semana 1 do ano seguinte fica na linha 53, depois da 52 (o ano que a tem não tem a
 *   53: a 53 sempre contém o 31/12). A linha é a posição; o `numero` é o da semana ISO (o rótulo).
 */
function semanasDoAno(ano: number, mes: number | undefined): Map<number, SemanaEvolucao> {
  const semanas = new Map<number, SemanaEvolucao>();
  const intervalo = (inicio: number): IntervaloEvolucao => ({
    inicio: textoDia(inicio),
    fim: textoDia(inicio + 6 * DIA_MS),
    diaSemana: null,
  });
  if (mes === undefined) {
    const primeira = segundaSemana1(ano);
    for (let s = 1; s <= semanasNoAnoIso(ano); s++)
      semanas.set(s, { intervalo: intervalo(primeira + (s - 1) * 7 * DIA_MS), numero: s });
    return semanas;
  }
  const dia1 = diaUtc(ano, mes, 1);
  const ultimo = diaUtc(ano, mes, diasNoMes(ano, mes));
  for (let inicio = dia1 - (diaSemanaIso(dia1) - 1) * DIA_MS; inicio <= ultimo; inicio += 7 * DIA_MS) {
    // O ano ISO da semana é o da quinta-feira dela.
    const anoIso = new Date(inicio + 3 * DIA_MS).getUTCFullYear();
    const numero = Math.floor((inicio - segundaSemana1(anoIso)) / (7 * DIA_MS)) + 1;
    const linha = anoIso < ano ? 0 : anoIso > ano ? semanasNoAnoIso(ano) + 1 : numero;
    semanas.set(linha, { intervalo: intervalo(inicio), numero });
  }
  return semanas;
}

/**
 * As linhas da Evolução (ERP 16.10; REL-B7), na ordem, com o pedaço de cada ano — a regra pura que a API usa para
 * montar a consulta (e os testes, para conferir). `corte` é a hora de corte em vigor (`HH:MM`, D7): por hora, a
 * primeira linha é a hora do corte.
 * - **dia**: com mês, os dias 1 até o maior dos dois anos (o 29 de fevereiro no ano não bissexto fica nulo); no ano
 *   inteiro, os 366 `dd/mm` de 01/01 a 31/12 (o 29/02 é uma linha própria, nula no ano não bissexto). O dia da semana
 *   de cada ano vai junto.
 * - **semana**: no ano inteiro, as semanas do ano ISO de cada ano (1–53; a linha é o número); com o mês, todas as que
 *   tocam o mês pelo calendário, a do ano ISO vizinho nas pontas (a linha `00` em janeiro, a `53` em dezembro; o
 *   rótulo é o número ISO, "01/53" quando os dois anos diferem). Cada ano tem a sua semana inteira (a semana que não
 *   existe ou não toca o mês naquele ano fica nula).
 * - **mes**: os 12 meses, ou o mês escolhido.
 * - **hora**: as 24 horas a partir do corte, cada uma com o período inteiro (o mês ou o ano) dos dois anos.
 */
export function periodosEvolucao(
  f: Pick<FiltrosEvolucaoVendas, 'ano1' | 'ano2' | 'mes' | 'tipo'>,
  corte = '05:00',
): PeriodoEvolucao[] {
  const linhas: Omit<PeriodoEvolucao, 'ordem'>[] = [];
  if (f.tipo === 'dia' && f.mes !== undefined) {
    const mes = f.mes;
    const ultimo = Math.max(diasNoMes(f.ano1, mes), diasNoMes(f.ano2, mes));
    for (let d = 1; d <= ultimo; d++)
      linhas.push({
        chave: dois(d),
        rotulo: dois(d),
        hora: null,
        ano1: diaDoAno(f.ano1, mes, d),
        ano2: diaDoAno(f.ano2, mes, d),
      });
  } else if (f.tipo === 'dia') {
    for (let mes = 1; mes <= 12; mes++)
      for (let d = 1; d <= diasNoMes(2000, mes); d++)
        linhas.push({
          chave: `${dois(mes)}-${dois(d)}`,
          rotulo: `${dois(d)}/${dois(mes)}`,
          hora: null,
          ano1: diaDoAno(f.ano1, mes, d),
          ano2: diaDoAno(f.ano2, mes, d),
        });
  } else if (f.tipo === 'semana') {
    const s1 = semanasDoAno(f.ano1, f.mes);
    const s2 = semanasDoAno(f.ano2, f.mes);
    const posicoes = [...new Set([...s1.keys(), ...s2.keys()])].sort((a, b) => a - b);
    for (const s of posicoes) {
      const a1 = s1.get(s);
      const a2 = s2.get(s);
      // O número ISO de cada ano: um só quando iguais; "01/53" quando a linha da ponta junta semanas de números
      // diferentes (a semana 1 do ano seguinte de um × a 53 do outro).
      const numeros = [...new Set([a1?.numero, a2?.numero].filter((n) => n !== undefined))];
      linhas.push({
        chave: dois(s),
        rotulo: numeros.map(dois).join('/'),
        hora: null,
        ano1: a1?.intervalo ?? null,
        ano2: a2?.intervalo ?? null,
      });
    }
  } else if (f.tipo === 'mes') {
    const meses = f.mes === undefined ? [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12] : [f.mes];
    for (const mes of meses)
      linhas.push({
        chave: dois(mes),
        rotulo: MESES_CURTOS[mes - 1]!,
        hora: null,
        ano1: periodoDoAno(f.ano1, mes),
        ano2: periodoDoAno(f.ano2, mes),
      });
  } else {
    const inicio = Number(corte.slice(0, 2));
    const primeira = Number.isInteger(inicio) && inicio >= 0 && inicio <= 23 ? inicio : 5;
    for (let n = 0; n < 24; n++) {
      const hora = (primeira + n) % 24;
      linhas.push({
        chave: dois(hora),
        rotulo: `${dois(hora)}h`,
        hora,
        ano1: periodoDoAno(f.ano1, f.mes),
        ano2: periodoDoAno(f.ano2, f.mes),
      });
    }
  }
  return linhas.map((l, i) => ({ ordem: i + 1, ...l }));
}

/**
 * Uma linha da Evolução: o Σ `vendas.total` das vendas que contam no pedaço de cada ano (decimal em texto, 2 casas) e
 * a variação. O total do ano em que a linha não existe (o 29/02 do ano não bissexto…) é nulo ("—"); o pedaço sem venda
 * é `'0.00'`.
 */
export interface LinhaEvolucaoVendas {
  chave: string;
  rotulo: string;
  /** Só por dia: o dia da semana de cada ano (1 = segunda … 7 = domingo, `DIAS_SEMANA_CURTOS`). */
  diaSemanaAno1: number | null;
  diaSemanaAno2: number | null;
  totalAno1: string | null;
  totalAno2: string | null;
  /** (Ano 2 − Ano 1) ÷ Ano 1 × 100, com 2 casas; nula com o Ano 1 zero ou um dos dois nulo. */
  variacao: string | null;
  /**
   * F3-B50A (D221): o valor devolvido pelas trocas no pedaço de cada ano (pelo dia operacional da troca; por hora, a hora
   * local de `ocorrida_em`) e o líquido = total − devolvido. A venda continua com o total cobrado; a variação é a do
   * total. Nulos onde o total é nulo (a linha não existe naquele ano).
   */
  devolvidoAno1: string | null;
  devolvidoAno2: string | null;
  liquidoAno1: string | null;
  liquidoAno2: string | null;
}

/** Os totais de cada ano (o Σ das linhas: cada venda cai numa linha só) e a variação entre eles. */
export interface TotaisEvolucaoVendas {
  totalAno1: string;
  totalAno2: string;
  variacao: string | null;
  /** Σ devolvido e Σ líquido das linhas de cada ano (F3-B50A). */
  devolvidoAno1: string;
  devolvidoAno2: string;
  liquidoAno1: string;
  liquidoAno2: string;
}

export interface RespostaEvolucaoVendas {
  /** Todas as linhas do tipo, na ordem (com as de valor zero e as nulas: o gráfico e a tabela mostram o período todo). */
  itens: LinhaEvolucaoVendas[];
  totais: TotaisEvolucaoVendas;
  /**
   * A hora de corte em vigor (`HH:MM`; a da loja com uma loja, a da empresa com nenhuma ou várias), em todos os tipos;
   * por hora, é a 1ª linha.
   */
  horaCorte: string;
}

// ---------------------------------------------------------------- Produtos x Clientes (ERP 16.11; REL-B8)

/** Chave do relatório (rota `GET /relatorios/produtos-clientes` e a da exportação, `…/exportar`). */
export const RELATORIO_PRODUTOS_CLIENTES = 'produtos-clientes';

const camposProdutosClientes = {
  ...camposPeriodoVendas,
  ...camposLojasRelatorio,
  /** O cliente cadastrado da venda (`vendas.cliente_id`, o definitivo que o push gravou: o mesclado vem por ele). */
  clienteId: uuidOpcionalVendas,
  /** Um produto, ou um combo: o combo escolhido traz os componentes vendidos por ele (REL-Q1 ★(A)). */
  produtoId: uuidOpcionalVendas,
};

/** Os filtros sem a página: os da exportação (`tarefas.parametros` guarda a entrada crua, validada de novo). */
export const filtrosProdutosClientesSchema = z
  .object(camposProdutosClientes)
  .superRefine(regrasFiltrosVendas);
export type FiltrosProdutosClientes = z.output<typeof filtrosProdutosClientesSchema>;

/** `GET /relatorios/produtos-clientes`: os filtros e a página. */
export const consultaProdutosClientesSchema = z
  .object({ ...camposProdutosClientes, ...camposPaginaRelatorio })
  .superRefine(regrasFiltrosVendas);
export type ConsultaProdutosClientes = z.output<typeof consultaProdutosClientesSchema>;

/**
 * Um item que conta de uma venda que conta **com cliente cadastrado** (REL-Q5 ★(A), padrão até a confirmação do dono: a
 * venda só com o CPF ou o nome digitado na nota fica fora). O componente de combo é o produto da linha, com o nome do
 * combo ao lado (`kitDescricao`, o gravado na venda; REL-Q1 ★(A)). **Sem o CPF/CNPJ** do cliente (só o código e o
 * nome). `valor` = o `valor_liquido` do item (com o desconto do item, o da promoção e o rateio do desconto e do
 * acréscimo da venda), decimal em texto com 2 casas; `quantidade` com 3.
 */
export interface LinhaProdutoCliente {
  /**
   * `venda` = o item vendido; `devolucao` = o item devolvido numa troca do período (F3-B50A; D221), no dia operacional
   * da troca, com a quantidade e o valor **negativos**, o cliente da venda de origem (senão o da troca).
   */
  tipo: 'venda' | 'devolucao';
  /** O item (`itens_venda.id` ou, na devolução, `itens_troca.id`): a chave da linha. */
  itemId: string;
  /** A venda (na devolução, a de origem; nula na troca sem venda de origem). */
  vendaId: string | null;
  numeroExibicao: string | null;
  /** A troca e o número dela (só na devolução). */
  trocaId: string | null;
  trocaCodigo: number | null;
  clienteId: string;
  clienteCodigo: number;
  clienteNome: string;
  lojaId: string;
  lojaCodigo: number;
  lojaNome: string;
  lojaTreino: boolean;
  /** O fuso da loja (`lojas.fuso_horario`): a Data/Hora sai nele, na tela e no arquivo. */
  lojaFuso: string;
  diaOperacional: string;
  /** `finalizada_em` (na devolução, `ocorrida_em` da troca; ISO, UTC); a tela e o arquivo mostram no fuso da loja. */
  finalizadaEm: string | null;
  produtoId: string;
  produtoCodigo: number;
  /** O nome do cadastro do produto (o mesmo do filtro e dos outros relatórios). */
  produtoNome: string;
  /** A unidade gravada no item (a da venda). */
  unidade: string;
  /** O nome do combo gravado no item (`kit_descricao`), no componente de combo; nulo no item avulso. */
  kitDescricao: string | null;
  quantidade: string;
  valor: string;
}

/** Os totais do relatório inteiro (todas as linhas com os filtros, não só a página). Sem total de quantidade (unidades misturadas). */
export interface ResumoProdutosClientes {
  /** Quantos clientes distintos. */
  clientes: number;
  /** Quantas vendas distintas (só as linhas de venda). */
  vendas: number;
  /** Σ valor das linhas: o líquido (as devoluções entram negativas). */
  valor: string;
  /** Σ valor devolvido (positivo) das linhas de devolução (F3-B50A). */
  devolvido: string;
}

export interface RespostaProdutosClientes {
  itens: LinhaProdutoCliente[];
  /** O total de linhas (itens) com os filtros. */
  total: number;
  pagina: number;
  tamanho: number;
  resumo: ResumoProdutosClientes;
  /** Os nomes do cliente e do produto filtrados (o seletor reaberto pelo link mostra o nome). */
  referencias: {
    cliente: { id: string; codigo: number; nome: string } | null;
    produto: { id: string; codigo: number; nome: string } | null;
  };
}

// ---------------------------------------------------------------- Curva ABC (ERP 16.17; REL-B10; D10-2)

/** Chave do relatório (rota `GET /relatorios/curva-abc` e a da exportação, `…/exportar`). */
export const RELATORIO_CURVA_ABC = 'curva-abc';

/**
 * O critério da curva: o **faturamento** (padrão; Σ do valor dos itens com os descontos e os acréscimos rateados, o
 * "considerando descontos" dos Produtos vendidos), a **quantidade** (a curva dentro de cada unidade: UN com UN, KG com
 * KG) ou o **lucro bruto** (pelo custo gravado; exige `vendas.ver_lucro`).
 */
export const CRITERIOS_CURVA_ABC = ['faturamento', 'quantidade', 'lucro'] as const;
export type CriterioCurvaAbc = (typeof CRITERIOS_CURVA_ABC)[number];
export const ROTULOS_CRITERIO_CURVA_ABC: Record<CriterioCurvaAbc, string> = {
  faturamento: 'Faturamento',
  quantidade: 'Quantidade',
  lucro: 'Lucro bruto',
};

/**
 * No máximo tantos produtos vendidos (a classificação é feita na memória da API, com a regra do shared; os produtos
 * vendidos de um ano de uma loja ficam bem abaixo): acima, 422 "refine os filtros".
 */
export const LIMITE_PRODUTOS_CURVA_ABC = 20_000;

/** Um corte em % inteiro da query (vazio = o padrão). */
const corteCurvaAbc = (padrao: number) =>
  z.preprocess(
    vazioIndefinido,
    z.coerce
      .number('Use um número inteiro de 1 a 99')
      .int('Use um número inteiro de 1 a 99')
      .min(1, 'Use um número inteiro de 1 a 99')
      .max(99, 'Use um número inteiro de 1 a 99')
      .default(padrao),
  );

const camposCurvaAbc = {
  ...camposPeriodoVendas,
  ...camposLojasRelatorio,
  /** Um produto, ou um combo: o combo escolhido traz os componentes vendidos por ele (REL-Q1 ★(A)). */
  produtoId: uuidOpcionalVendas,
  marcaId: uuidOpcionalVendas,
  /** Departamento: a categoria e as filhas (árvore), como nos Produtos vendidos. */
  categoriaId: uuidOpcionalVendas,
  criterio: z.preprocess(vazioIndefinido, z.enum(CRITERIOS_CURVA_ABC).default('faturamento')),
  /** O fim da classe A, em % do acumulado (padrão 80). */
  corteA: corteCurvaAbc(CORTES_CURVA_ABC_PADRAO.corteA),
  /** O fim da classe B, em % do acumulado (padrão 95); maior que o corte A. */
  corteB: corteCurvaAbc(CORTES_CURVA_ABC_PADRAO.corteB),
};

/** As regras comuns mais os cortes em ordem (A < B). */
function regrasCurvaAbc(
  v: Parameters<typeof regrasFiltrosVendas>[0] & { corteA?: number; corteB?: number },
  ctx: z.RefinementCtx,
): void {
  regrasFiltrosVendas(v, ctx);
  if (v.corteA !== undefined && v.corteB !== undefined && v.corteA >= v.corteB)
    ctx.addIssue({
      code: 'custom',
      path: ['corteB'],
      message: 'O corte da classe B tem de ser maior que o da classe A',
    });
}

/** Os filtros sem a página: os da exportação (`tarefas.parametros` guarda a entrada crua, validada de novo). */
export const filtrosCurvaAbcSchema = z.object(camposCurvaAbc).superRefine(regrasCurvaAbc);
export type FiltrosCurvaAbc = z.output<typeof filtrosCurvaAbcSchema>;

/** `GET /relatorios/curva-abc`: os filtros e a página (a lista é classificada inteira e paginada na API). */
export const consultaCurvaAbcSchema = z
  .object({ ...camposCurvaAbc, ...camposPaginaRelatorio })
  .superRefine(regrasCurvaAbc);
export type ConsultaCurvaAbc = z.output<typeof consultaCurvaAbcSchema>;

/**
 * Um produto vendido no período com a classe nos três critérios (`classificarCurvaAbc`, as regras no `curva-abc.ts`).
 * O componente do combo é o produto da linha (REL-Q1 ★(A)). `faturamento` = Σ `valor_liquido` dos itens que contam;
 * `lucro` = Σ valor dos itens com custo gravado − o custo deles (o custo arredondado só na soma, a regra dos Produtos
 * vendidos), nulo sem `vendas.ver_lucro` ou sem item com custo. `posicao`, `percentual`, `acumulado` e `classe` são do
 * **critério escolhido** (na quantidade, dentro da unidade do produto); `classeFaturamento`, `classeQuantidade` e
 * `classeLucro` são as três classes lado a lado (a de lucro nula sem `vendas.ver_lucro`).
 */
export interface LinhaCurvaAbc {
  produtoId: string;
  produtoCodigo: number;
  produtoNome: string;
  /** A sigla da unidade do cadastro do produto. */
  unidade: string;
  /** A posição na curva do critério (na quantidade, dentro da unidade). */
  posicao: number;
  /** A quantidade líquida (a vendida menos a devolvida no período; F3-B50A). */
  quantidade: string;
  /** O faturamento líquido (o vendido menos o devolvido; o produto só devolvido fica negativo, em C). */
  faturamento: string;
  /** O valor devolvido pelas trocas do período (`0.00` sem troca; F3-B50A, D221). */
  devolvido: string;
  /** O lucro líquido (o custo devolvido é o da entrada no estoque). */
  lucro: string | null;
  /** % do critério (2 casas); nulo no valor zero ou negativo e sem valor. */
  percentual: string | null;
  /** % acumulado até o produto, inclusive (2 casas); nulo no valor zero ou negativo e sem valor. */
  acumulado: string | null;
  /** A classe no critério escolhido; nula sem valor (o "—"). */
  classe: ClasseCurvaAbc | null;
  classeFaturamento: ClasseCurvaAbc | null;
  classeQuantidade: ClasseCurvaAbc | null;
  classeLucro: ClasseCurvaAbc | null;
}

/**
 * Os cards (16.17): por classe do critério escolhido, quantos produtos e, no faturamento e no lucro, o % do critério
 * (na quantidade, nulo: as unidades não se somam). Mais os totais e as contagens da `nota`.
 */
export interface ResumoCurvaAbc {
  /** Quantos produtos venderam. */
  produtos: number;
  /** Σ faturamento (líquido). */
  faturamento: string;
  /** Σ valor devolvido pelas trocas do período (F3-B50A). */
  devolvido: string;
  /** Σ lucro dos produtos com custo; nulo sem `vendas.ver_lucro` (ou sem nenhum custo gravado). */
  lucro: string | null;
  classes: ClasseResumoCurvaAbc[];
  /** Produtos sem classe no critério (no lucro, sem nenhum item com custo gravado). */
  semClasse: number;
  /** Produtos com algum item sem custo gravado; nulo sem `vendas.ver_lucro`. */
  semCusto: number | null;
  /** Produtos com algum item de custo zero (o lucro deles sai cheio e os empurra para A); nulo sem `vendas.ver_lucro`. */
  custoZero: number | null;
  /** Produtos com lucro zero ou negativo (C, fora da base do lucro); nulo sem `vendas.ver_lucro`. */
  lucroNaoPositivo: number | null;
  /** As unidades da curva por quantidade (uma curva por unidade), em ordem alfabética. */
  unidades: string[];
}

export interface RespostaCurvaAbc {
  itens: LinhaCurvaAbc[];
  /** O total de produtos (todas as linhas). */
  total: number;
  pagina: number;
  tamanho: number;
  criterio: CriterioCurvaAbc;
  corteA: number;
  corteB: number;
  resumo: ResumoCurvaAbc;
  /** O nome do produto filtrado (o seletor reaberto pelo link mostra o nome). */
  referencias: { produto: { id: string; codigo: number; nome: string } | null };
}
