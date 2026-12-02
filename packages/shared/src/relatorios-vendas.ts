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
import { FILTROS_TREINO } from './vendas.js';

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
