/**
 * Relatório **Produtos vendidos, considerando os descontos** (ERP 16.13; PR "Relatórios do dia a dia", REL-B3; README
 * da API › decisão 245): os produtos vendidos no período, com a quantidade, o número de vendas, o valor (com ou sem os
 * descontos), o valor unitário médio, o custo gravado, o lucro e a margem, e os produtos ativos que não venderam. Uma
 * tabela com a escolha "Visão" (REL-Q2 ★(A), padrão até a confirmação do dono): os 30 **mais vendidos** e os 10
 * **menos vendidos** pelo critério do "Ordenado por" (sem paginação), **todos os vendidos** e os **não vendidos**
 * (paginados). O Excel leva sempre a lista completa (dos vendidos ou, nessa visão, dos não vendidos).
 *
 * As regras são as comuns (`comum-vendas.ts`, decisão 243): a venda e o item que contam (`VENDA_CONTA`, `ITEM_CONTA`),
 * o período pelo dia operacional, as lojas permitidas (a de treino fora por padrão), o caixa com uma loja só e o lucro
 * pelo custo **gravado**, só com `vendas.ver_lucro` (sem ela, o custo, o lucro e a margem saem nulos, inclusive do SQL e
 * do arquivo, e ordenar por eles é 403). Por produto:
 *
 * - **Combo** (REL-Q1 ★(A), padrão até a confirmação do dono): o combo nunca é linha própria (MD 3.11.3); o componente
 *   vendido por ele é o produto da linha. O filtro Produto com um combo traz os componentes vendidos por ele
 *   (`i.produto_id = X or i.kit_produto_id = X`).
 * - **Valor:** "Considerar descontos" Sim = Σ `valor_liquido` (o desconto do item, o da promoção e o rateio do desconto e
 *   do acréscimo da venda); Não = Σ `round(quantidade × preco_tabela, 2)`, o preço que a **regra** escolheu no momento
 *   da venda (o atacado, a faixa, o mix ou o promocional, quando valeram; na linha com o preço alterado no caixa, o de
 *   tabela que ela levou, que sobre o atacado, a faixa, o mix ou a embalagem é o varejo). Confere com o SubTotal do
 *   Vendas geral só sem preço alterado no caixa e sem etiqueta de balança por valor (README › decisão 245). No
 *   componente de combo (`origem_preco = 'kit_rateio'`), o caixa grava como preço de tabela a parte do preço do combo
 *   rateada para ele (`Venda.cs`, a inclusão do combo: `precoTabela = precoUnitario` do rateio), não o preço avulso.
 * - **Custo** = Σ `custo_unitario × quantidade` dos itens com custo gravado, arredondado só na soma; **lucro** = Σ valor
 *   desses itens − o custo; **margem** = lucro ÷ esse mesmo valor × 100. O custo por produto pode diferir do
 *   `vendas.custo_total` em centavos (o `custo_unitario` é o custo do item ÷ a quantidade, com 4 casas;
 *   `custoProdutoRelatorio` do shared tem o vetor). O item sem custo (defensivo: o push sempre grava o do item vivo) fica fora
 *   do custo e do lucro e é contado (`itensSemCusto`); o de custo zero conta como zero (`itensCustoZero`).
 * - **Unidade** = a sigla do cadastro do produto (não o snapshot do item). **Sem total de quantidade** (UN × KG).
 * - **Não vendidos** = os produtos ativos, não excluídos, que não são combo nem matéria-prima (insumo), com os filtros
 *   de produto, marca e departamento, sem item que conta no período, nas lojas, no caixa e do operador e do vendedor
 *   escolhidos. O filtro Produto, aqui, é o próprio produto.
 *
 * - **Devolução (F3-B50A; D221; README da API › decisão 275):** as trocas do período (pelo dia operacional da troca, na
 *   loja, no caixa e com o operador da troca e o vendedor da venda de origem; a regra comum do `comum-vendas.ts`) entram
 *   na coluna "Devolvido" do produto (`quantidade_devolvida`, `valor_devolvido`), e a quantidade, o valor, o custo e o
 *   lucro saem **líquidos** dela (`sqlItensLiquidos`): o custo devolvido é o da entrada no estoque (o produzido e o
 *   complemento não devolvem os insumos: o custo da venda fica inteiro). O produto devolvido e não vendido no período
 *   aparece com o valor negativo (e sai dos "Não vendidos"). O valor unitário médio continua o da venda (o vendido ÷ a
 *   quantidade vendida). Com "Considerar descontos" Não, o devolvido é a quantidade × o preço de tabela do item de origem.
 *
 * `sqlItensLiquidos` (a agregação por produto, líquida da devolução, sem arredondar) fica exportado: a Curva ABC (REL-B10)
 * a reaproveita.
 * Uma consulta por visão serve à exportação (o provedor da rota comum) e à tela, que lê a página e os totais do relatório
 * inteiro (todos os vendidos com os filtros) numa ida só (`sqlPaginaVendidos`, `sqlPaginaNaoVendidos`: a agregação é a
 * parte cara, e uma segunda ida para os totais dobrava o tempo). Só leitura.
 */
import {
  LIMITE_VISAO_PRODUTOS_VENDIDOS,
  ORDENACOES_PRODUTOS_VENDIDOS_LUCRO,
  RELATORIO_PRODUTOS_VENDIDOS,
  filtrosProdutosVendidosSchema,
  type ConsultaProdutosVendidos,
  type FiltrosProdutosVendidos,
  type LinhaProdutoNaoVendido,
  type LinhaProdutoVendido,
  type RespostaProdutosVendidos,
  type ResumoProdutosVendidos,
} from '@genesis/shared';
import { sql, type SQL } from 'drizzle-orm';
import type { SessaoErp } from '../auth/auth.service.js';
import { erroCampo } from '../comum/cadastro.js';
import { ErroApi } from '../comum/erros.js';
import type { ColunaExportacao } from '../comum/exportacao.js';
import type { ProvedorRelatorio } from '../tarefas/exportar-relatorio.js';
import type { DbEmpresa } from '../tenancy/tenancy.js';
import {
  condicoesLojas,
  condicoesTrocas,
  garantirCaixaComUmaLoja,
  garantirLojasExistem,
  ITEM_CONTA,
  periodoVendas,
  produtoDevolvido,
  sqlItensDevolvidos,
  semColunasLucro,
  semLucro,
  VENDA_CONTA,
  type ColunaVenda,
} from './comum-vendas.js';

/** Localização da auditoria da exportação. */
export const LOCALIZACAO_PRODUTOS_VENDIDOS = 'Relatórios › Produtos vendidos';

type Sessao = Pick<SessaoErp, 'lojas' | 'permissoes'>;

/** Os filtros da agregação por produto (os comuns e os de produto; a Curva ABC usa os mesmos). */
export type FiltrosItensVendidos = Pick<
  FiltrosProdutosVendidos,
  | 'dataInicial'
  | 'dataFinal'
  | 'lojaIds'
  | 'treino'
  | 'numeroCaixa'
  | 'operadorId'
  | 'vendedorId'
  | 'produtoId'
  | 'marcaId'
  | 'categoriaId'
  | 'considerarDescontos'
>;

/**
 * Confere a ordenação por custo, lucro e margem (`vendas.ver_lucro`, 403), as lojas (entre as permitidas, 403;
 * existentes, 422) e o caixa com uma loja só (422). Roda no pedido e de novo na execução da tarefa (o `preparar` do
 * provedor), com o acesso de agora.
 */
export async function prepararProdutosVendidos<F extends FiltrosProdutosVendidos>(
  db: DbEmpresa,
  sessao: Sessao,
  f: F,
): Promise<F> {
  const campo = f.ordenar?.split(':')[0];
  if (campo && ORDENACOES_PRODUTOS_VENDIDOS_LUCRO.includes(campo) && semLucro(sessao))
    throw new ErroApi('SEM_PERMISSAO', 'Ordenar por custo, lucro ou margem exige "Vendas: ver lucro".', {
      campos: { ordenar: ['Ordenar por custo, lucro ou margem exige "Vendas: ver lucro"'] },
    });
  condicoesLojas(sessao, f);
  garantirCaixaComUmaLoja(f);
  await garantirLojasExistem(db, f.lojaIds);
  return f;
}

/** O departamento com as filhas (árvore pelo `caminho`), como no Produtos geral (alias `p` = `produtos`). */
const naCategoria = (categoriaId: string): SQL =>
  sql`exists (select 1 from produtos_categorias pc join categorias c on c.id = pc.categoria_id
                join categorias alvo on alvo.id = ${categoriaId}
               where pc.produto_id = p.id and pc.excluido_em is null and c.excluido_em is null
                 and (c.caminho = alvo.caminho or c.caminho like alvo.caminho || '/%'))`;

/** As condições da venda que valem para os vendidos e os não vendidos (alias `v`, `l`): período, lojas, caixa, operador e vendedor. */
function condicoesVenda(sessao: Sessao, f: FiltrosItensVendidos): SQL[] {
  const c: SQL[] = [VENDA_CONTA, ...periodoVendas(f), ...condicoesLojas(sessao, f)];
  if (f.numeroCaixa !== undefined) c.push(sql`v.numero_caixa = ${f.numeroCaixa}`);
  if (f.operadorId) c.push(sql`v.operador_id = ${f.operadorId}`);
  if (f.vendedorId) c.push(sql`v.vendedor_id = ${f.vendedorId}`);
  return c;
}

/** As condições de produto dos vendidos (alias `p` = o produto do item, `i` = o item). */
function condicoesProduto(f: FiltrosItensVendidos): SQL[] {
  const c: SQL[] = [];
  if (f.produtoId) c.push(sql`(i.produto_id = ${f.produtoId} or i.kit_produto_id = ${f.produtoId})`);
  if (f.marcaId) c.push(sql`p.marca_id = ${f.marcaId}`);
  if (f.categoriaId) c.push(naCategoria(f.categoriaId));
  return c;
}

/** O valor do item pela escolha "Considerar descontos" (alias `i`). */
const valorItem = (f: Pick<FiltrosItensVendidos, 'considerarDescontos'>): SQL =>
  f.considerarDescontos ? sql`i.valor_liquido` : sql`round(i.quantidade * i.preco_tabela, 2)`;

/**
 * A agregação por produto dos itens que contam (sem arredondar), uma linha por `produto_id`: `quantidade`,
 * `num_vendas`, `valor` (pela escolha "Considerar descontos"), `custo` (Σ `custo_unitario × quantidade` dos itens com
 * custo; nulo sem `vendas.ver_lucro` ou sem item com custo), `base_lucro` (Σ valor dos itens com custo, a base do lucro
 * e da margem), `itens_sem_custo` e `itens_custo_zero`. Reaproveitada pela Curva ABC (REL-B10).
 */
export function sqlItensVendidos(sessao: Sessao, f: FiltrosItensVendidos): SQL {
  const valor = valorItem(f);
  // Sem `vendas.ver_lucro`, o custo não sai do banco (e a base do lucro, que depende dele, também não).
  const custo = semLucro(sessao) ? sql`null::numeric` : sql`(i.custo_unitario * i.quantidade)`;
  const onde = sql.join([ITEM_CONTA, ...condicoesVenda(sessao, f), ...condicoesProduto(f)], sql` and `);
  return sql`
    select i.produto_id, sum(i.quantidade) as quantidade, count(distinct v.id)::int as num_vendas,
           sum(${valor}) as valor, sum(${custo}) as custo,
           sum(${valor}) filter (where ${custo} is not null) as base_lucro,
           count(*) filter (where i.custo_unitario is null)::int as itens_sem_custo,
           count(*) filter (where i.custo_unitario = 0)::int as itens_custo_zero
      from itens_venda i
      join vendas v on v.id = i.venda_id
      join lojas l on l.id = v.loja_id
      join produtos p on p.id = i.produto_id
     where ${onde}
     group by i.produto_id`;
}

/** As condições de produto dos devolvidos (alias `p` = o produto devolvido, `it` = o item da troca, `io` = o de origem). */
function condicoesProdutoDevolvido(f: FiltrosItensVendidos): SQL[] {
  const c: SQL[] = [];
  if (f.produtoId) c.push(produtoDevolvido(f.produtoId));
  if (f.marcaId) c.push(sql`p.marca_id = ${f.marcaId}`);
  if (f.categoriaId) c.push(naCategoria(f.categoriaId));
  return c;
}

/**
 * A agregação por produto **líquida da devolução** (F3-B50A; D221), sem arredondar: os vendidos (`sqlItensVendidos`) e
 * os devolvidos do período (`sqlItensDevolvidos`, com os mesmos filtros de produto) juntos pelo produto. As colunas do
 * `sqlItensVendidos` saem líquidas (`quantidade`, `valor`, `custo`, `base_lucro`), mais `quantidade_vendida`,
 * `valor_vendido` (o preço médio de venda), `quantidade_devolvida` e `valor_devolvido`. O custo devolvido é o da entrada
 * no estoque; o produto vendido sem nenhum custo gravado continua sem custo e sem lucro (o "—"), e o só devolvido entra
 * com o custo da entrada. Sem `vendas.ver_lucro`, o custo e a base do lucro saem nulos. Sem troca, os números são os de
 * antes. Reaproveitada pela Curva ABC (REL-B10).
 */
export function sqlItensLiquidos(sessao: Sessao, f: FiltrosItensVendidos): SQL {
  const devolvidos = sqlItensDevolvidos(sessao, f, condicoesProdutoDevolvido(f), {
    considerarDescontos: f.considerarDescontos,
    custo: !semLucro(sessao),
  });
  // O vendido sem custo gravado (ou sem `vendas.ver_lucro`) fica sem custo; o só devolvido, com o custo da entrada.
  const semCustoVendido = sql`(v.produto_id is not null and v.custo is null)`;
  const custo = semLucro(sessao)
    ? sql`null::numeric`
    : sql`case when ${semCustoVendido} then null else coalesce(v.custo, 0) - coalesce(d.custo, 0) end`;
  const baseLucro = semLucro(sessao)
    ? sql`null::numeric`
    : sql`case when ${semCustoVendido} then null else coalesce(v.base_lucro, 0) - coalesce(d.valor, 0) end`;
  return sql`
    select coalesce(v.produto_id, d.produto_id) as produto_id,
           coalesce(v.quantidade, 0) - coalesce(d.quantidade, 0) as quantidade,
           coalesce(v.quantidade, 0) as quantidade_vendida, coalesce(d.quantidade, 0) as quantidade_devolvida,
           coalesce(v.num_vendas, 0) as num_vendas,
           coalesce(v.valor, 0) - coalesce(d.valor, 0) as valor,
           v.valor as valor_vendido, coalesce(d.valor, 0) as valor_devolvido,
           ${custo} as custo, ${baseLucro} as base_lucro,
           coalesce(v.itens_sem_custo, 0) as itens_sem_custo, coalesce(v.itens_custo_zero, 0) as itens_custo_zero
      from (${sqlItensVendidos(sessao, f)}) v
      full join (
        select x.produto_id, sum(x.quantidade) as quantidade, sum(x.valor) as valor, sum(x.custo) as custo
          from (${devolvidos}) x
         group by x.produto_id) d on d.produto_id = v.produto_id`;
}

/** Colunas da ordenação dos vendidos (`g` = a agregação, `p` = o produto); o desempate é o nome e o código. */
const ORDEM_VENDIDOS: Record<string, SQL> = {
  quantidade: sql`g.quantidade`,
  valor_total: sql`g.valor`,
  nome: sql`lower(fn_unaccent(p.nome))`,
  lucro: sql`(g.base_lucro - g.custo)`,
  margem: sql`((g.base_lucro - g.custo) / nullif(g.base_lucro, 0))`,
  custo_total: sql`g.custo`,
  num_vendas: sql`g.num_vendas`,
};

/**
 * A coluna e a direção da ordenação dos vendidos: nas visões Mais e Menos vendidos, o campo do `ordenar` é o critério
 * e a direção vem da visão (decrescente nos mais, crescente nos menos); em Todos, vale como pedido.
 */
function ordenacaoVendidos(f: FiltrosProdutosVendidos, sessao: Sessao) {
  const [campo, direcaoPedida] = (f.ordenar ?? 'quantidade:desc').split(':') as [string, 'asc' | 'desc'];
  const coluna = ORDEM_VENDIDOS[campo];
  if (!coluna) throw erroCampo('ordenar', `Use um de: ${Object.keys(ORDEM_VENDIDOS).join(', ')}`);
  // Defensiva: a tela e a tarefa passam antes pelo `prepararProdutosVendidos`, que já recusa.
  if (ORDENACOES_PRODUTOS_VENDIDOS_LUCRO.includes(campo) && semLucro(sessao))
    throw ErroApi.semPermissao('Ordenar por custo, lucro ou margem exige "Vendas: ver lucro".');
  const direcao = f.visao === 'mais_vendidos' ? 'desc' : f.visao === 'menos_vendidos' ? 'asc' : direcaoPedida;
  return { coluna, direcao: sql.raw(direcao === 'desc' ? 'desc' : 'asc') };
}

type Pagina = { limite: number; deslocamento: number };

/** As colunas de um produto vendido em texto (`g` = a agregação, `p` = o produto, `u` = a unidade). */
const COLUNAS_VENDIDO = sql`p.id, p.codigo, p.nome, u.sigla, round(g.quantidade, 3)::text as quantidade,
           round(g.quantidade_devolvida, 3)::text as quantidade_devolvida, g.num_vendas,
           round(g.valor_vendido / nullif(g.quantidade_vendida, 0), 2)::text as valor_unitario_medio,
           round(g.valor, 2)::text as valor_total, round(g.valor_devolvido, 2)::text as valor_devolvido,
           round(g.custo, 2)::text as custo,
           (g.base_lucro - round(g.custo, 2))::numeric(15, 2)::text as lucro,
           round((g.base_lucro - round(g.custo, 2)) / nullif(g.base_lucro, 0) * 100, 2)::text as margem,
           g.itens_sem_custo, g.itens_custo_zero`;

const DE_VENDIDOS = sql`join produtos p on p.id = g.produto_id join unidades_medida u on u.id = p.unidade_id`;

/** A ordem dos vendidos na visão, com o desempate estável pelo nome e pelo código. */
function ordemVendidos(f: FiltrosProdutosVendidos, sessao: Sessao): SQL {
  const { coluna, direcao } = ordenacaoVendidos(f, sessao);
  return sql`${coluna} ${direcao} nulls last, lower(fn_unaccent(p.nome)), p.codigo`;
}

/**
 * Todos os vendidos com os números da linha em texto, na ordem da visão (a exportação: nas visões Mais e Menos
 * vendidos, a lista inteira, na ordem do critério).
 */
export function sqlVendidos(sessao: Sessao, f: FiltrosProdutosVendidos): SQL {
  return sql`
    select ${COLUNAS_VENDIDO}
      from (${sqlItensLiquidos(sessao, f)}) g
      ${DE_VENDIDOS}
     order by ${ordemVendidos(f, sessao)}`;
}

/**
 * Os totais do relatório inteiro sobre a agregação `g` (todos os vendidos com os filtros), com o prefixo `r_`: o número
 * de produtos, Σ valor, Σ custo (arredondado só no fim), Σ lucro e a margem sobre a base dos itens com custo, e quantos
 * produtos têm item sem custo ou de custo zero. Sem venda, valor, custo e lucro zerados; com vendas e nenhum custo
 * gravado, custo e lucro nulos.
 */
const COLUNAS_RESUMO = sql`count(*)::int as r_produtos, coalesce(sum(g.valor), 0)::numeric(15, 2)::text as r_valor_total,
           coalesce(sum(g.valor_devolvido), 0)::numeric(15, 2)::text as r_valor_devolvido,
           case when count(*) > 0 and count(g.custo) = 0 then null
                else round(coalesce(sum(g.custo), 0), 2) end::text as r_custo,
           case when count(*) > 0 and count(g.custo) = 0 then null
                else (coalesce(sum(g.base_lucro), 0) - round(coalesce(sum(g.custo), 0), 2))::numeric(15, 2) end::text as r_lucro,
           round((sum(g.base_lucro) - round(sum(g.custo), 2)) / nullif(sum(g.base_lucro), 0) * 100, 2)::text as r_margem,
           count(*) filter (where g.itens_sem_custo > 0)::int as r_sem_custo,
           count(*) filter (where g.itens_custo_zero > 0)::int as r_custo_zero`;

/**
 * A página da tela dos vendidos numa ida só: a agregação por produto uma vez (`g`), os totais do relatório inteiro
 * (`r`, sempre uma linha) e, ao lado, as linhas da página na ordem da visão (`x`, nulas quando a página está vazia).
 * Numa ida só porque a agregação (o `count(distinct venda)`) é a parte cara: lida duas vezes, dobraria o tempo.
 */
function sqlPaginaVendidos(sessao: Sessao, f: FiltrosProdutosVendidos, pagina: Pagina): SQL {
  const ordem = ordemVendidos(f, sessao);
  return sql`
    with g as materialized (${sqlItensLiquidos(sessao, f)}),
         r as (select ${COLUNAS_RESUMO} from g)
    select r.*, x.*
      from r
      left join lateral (
        select ${COLUNAS_VENDIDO}, row_number() over (order by ${ordem}) as ordem
          from g ${DE_VENDIDOS}
         order by ${ordem}
         limit ${pagina.limite} offset ${pagina.deslocamento}) x on true
     order by x.ordem`;
}

/** As condições dos não vendidos (alias `p` = `produtos`): ativos, não excluídos, sem combo e sem matéria-prima. */
function condicoesNaoVendidos(sessao: Sessao, f: FiltrosProdutosVendidos): SQL[] {
  const c: SQL[] = [sql`p.excluido_em is null`, sql`p.ativo`, sql`p.tipo not in ('kit', 'materia_prima')`];
  if (f.produtoId) c.push(sql`p.id = ${f.produtoId}`);
  if (f.marcaId) c.push(sql`p.marca_id = ${f.marcaId}`);
  if (f.categoriaId) c.push(naCategoria(f.categoriaId));
  const venda = sql.join([ITEM_CONTA, ...condicoesVenda(sessao, f)], sql` and `);
  c.push(sql`not exists (select 1 from itens_venda i join vendas v on v.id = i.venda_id join lojas l on l.id = v.loja_id
                          where i.produto_id = p.id and ${venda})`);
  // O devolvido no período (sem venda) já é uma linha dos vendidos, com o valor negativo (F3-B50A).
  const troca = sql.join(condicoesTrocas(sessao, f), sql` and `);
  c.push(sql`not exists (select 1 from itens_troca it join trocas tr on tr.id = it.troca_id
                          join lojas l on l.id = tr.loja_id left join vendas vo on vo.id = tr.venda_origem_id
                          where it.produto_id = p.id and ${troca})`);
  return c;
}

/** Os não vendidos (sem ordem), com o nome para ordenar (`chave`). */
const sqlBaseNaoVendidos = (sessao: Sessao, f: FiltrosProdutosVendidos): SQL => sql`
    select p.id, p.codigo, p.nome, u.sigla, m.descricao as marca_nome,
           p.preco_venda::numeric(15, 2)::text as preco_venda, lower(fn_unaccent(p.nome)) as chave
      from produtos p
      join unidades_medida u on u.id = p.unidade_id
      left join marcas m on m.id = p.marca_id
     where ${sql.join(condicoesNaoVendidos(sessao, f), sql` and `)}`;

/** A ordem dos não vendidos: o nome (na direção do `ordenar=nome:…`) e o código (alias `n`). */
const ordemNaoVendidos = (f: FiltrosProdutosVendidos): SQL =>
  sql`n.chave ${sql.raw(f.ordenar?.endsWith(':desc') ? 'desc' : 'asc')}, n.codigo`;

/** Todos os não vendidos, pelo nome (a exportação). */
export function sqlNaoVendidos(sessao: Sessao, f: FiltrosProdutosVendidos): SQL {
  return sql`select n.* from (${sqlBaseNaoVendidos(sessao, f)}) n order by ${ordemNaoVendidos(f)}`;
}

/** A página da tela dos não vendidos numa ida só: o total (`c`, sempre uma linha) e as linhas da página ao lado. */
function sqlPaginaNaoVendidos(sessao: Sessao, f: FiltrosProdutosVendidos, pagina: Pagina): SQL {
  const ordem = ordemNaoVendidos(f);
  return sql`
    with n as materialized (${sqlBaseNaoVendidos(sessao, f)})
    select c.r_total, x.*
      from (select count(*)::int as r_total from n) c
      left join lateral (
        select n.*, row_number() over (order by ${ordem}) as ordem
          from n
         order by ${ordem}
         limit ${pagina.limite} offset ${pagina.deslocamento}) x on true
     order by x.ordem`;
}

interface LinhaBancoVendido {
  id: string;
  codigo: number | string;
  nome: string;
  sigla: string;
  quantidade: string;
  quantidade_devolvida: string;
  num_vendas: number;
  valor_unitario_medio: string | null;
  valor_total: string;
  valor_devolvido: string;
  custo: string | null;
  lucro: string | null;
  margem: string | null;
  itens_sem_custo: number;
  itens_custo_zero: number;
  [k: string]: unknown;
}

interface LinhaBancoNaoVendido {
  id: string;
  codigo: number | string;
  nome: string;
  sigla: string;
  marca_nome: string | null;
  preco_venda: string;
  [k: string]: unknown;
}

type LinhaBanco = LinhaBancoVendido | LinhaBancoNaoVendido;

const linhaVendido = (r: LinhaBancoVendido, lucro: boolean): LinhaProdutoVendido => ({
  produtoId: r.id,
  produtoCodigo: Number(r.codigo),
  produtoNome: r.nome,
  unidade: r.sigla,
  quantidade: r.quantidade,
  quantidadeDevolvida: r.quantidade_devolvida,
  numVendas: Number(r.num_vendas),
  valorUnitarioMedio: r.valor_unitario_medio,
  valorTotal: r.valor_total,
  valorDevolvido: r.valor_devolvido,
  custo: lucro ? r.custo : null,
  lucro: lucro ? r.lucro : null,
  margem: lucro ? r.margem : null,
  itensSemCusto: lucro ? Number(r.itens_sem_custo) : null,
  itensCustoZero: lucro ? Number(r.itens_custo_zero) : null,
});

const linhaNaoVendido = (r: LinhaBancoNaoVendido): LinhaProdutoNaoVendido => ({
  produtoId: r.id,
  produtoCodigo: Number(r.codigo),
  produtoNome: r.nome,
  unidade: r.sigla,
  marcaNome: r.marca_nome,
  precoVenda: r.preco_venda,
});

/** O nome do produto filtrado (para o seletor reaberto pelo link). */
async function referencias(
  db: DbEmpresa,
  f: FiltrosProdutosVendidos,
): Promise<RespostaProdutosVendidos['referencias']> {
  if (!f.produtoId) return { produto: null };
  const { rows } = await db.execute<{ id: string; codigo: number | string; nome: string }>(
    sql`select id, codigo, nome from produtos where id = ${f.produtoId}`,
  );
  const r = rows[0];
  return { produto: r ? { id: r.id, codigo: Number(r.codigo), nome: r.nome } : null };
}

/** Os totais da linha `r_*` da página dos vendidos; custo, lucro e as contagens nulos sem `vendas.ver_lucro`. */
function resumoDe(r: Record<string, unknown>, lucro: boolean): ResumoProdutosVendidos {
  return {
    produtos: Number(r.r_produtos),
    valorTotal: r.r_valor_total as string,
    valorDevolvido: r.r_valor_devolvido as string,
    custo: lucro ? (r.r_custo as string | null) : null,
    lucro: lucro ? (r.r_lucro as string | null) : null,
    margem: lucro ? (r.r_margem as string | null) : null,
    semCusto: lucro ? Number(r.r_sem_custo) : null,
    custoZero: lucro ? Number(r.r_custo_zero) : null,
  };
}

/**
 * A página da tela (nas visões Mais e Menos vendidos, os primeiros do critério, sem paginação), o total de linhas da
 * visão e, nos vendidos, os totais do relatório inteiro, cada visão numa ida só ao banco (`sqlPaginaVendidos`,
 * `sqlPaginaNaoVendidos`). `limites` = quantos produtos as visões sem paginação mostram (os 30 e os 10 da 16.13; o
 * teste de integração passa um limite pequeno para o corte agir sobre a massa, que tem poucos produtos por dia).
 */
export async function paginaProdutosVendidos(
  db: DbEmpresa,
  sessao: Sessao,
  q: ConsultaProdutosVendidos,
  limites: typeof LIMITE_VISAO_PRODUTOS_VENDIDOS = LIMITE_VISAO_PRODUTOS_VENDIDOS,
): Promise<RespostaProdutosVendidos> {
  const f = await prepararProdutosVendidos(db, sessao, q);
  const limiteVisao = limites[f.visao];
  const pagina = limiteVisao
    ? { limite: limiteVisao, deslocamento: 0 }
    : { limite: q.tamanho, deslocamento: (q.pagina - 1) * q.tamanho };
  const lucro = !semLucro(sessao);
  // Em sequência: a consulta tem uma conexão só, e o `pg` deixa de aceitar consultas paralelas no mesmo cliente.
  const base = {
    pagina: limiteVisao ? 1 : q.pagina,
    tamanho: limiteVisao ?? q.tamanho,
    considerarDescontos: f.considerarDescontos,
    referencias: await referencias(db, f),
  };
  if (f.visao === 'nao_vendidos') {
    const { rows } = await db.execute<LinhaBancoNaoVendido & { r_total: number }>(
      sqlPaginaNaoVendidos(sessao, f, pagina),
    );
    return {
      ...base,
      visao: 'nao_vendidos',
      resumo: null,
      total: Number(rows[0]!.r_total),
      // A página vazia volta uma linha só com o total (o `left join lateral` sem linha).
      itens: rows.filter((l) => l.id !== null).map(linhaNaoVendido),
    };
  }
  const { rows } = await db.execute<LinhaBancoVendido>(sqlPaginaVendidos(sessao, f, pagina));
  const resumo = resumoDe(rows[0]!, lucro);
  const itens = rows.filter((l) => l.id !== null).map((l) => linhaVendido(l, lucro));
  return {
    ...base,
    visao: f.visao,
    resumo,
    // Nas visões sem paginação, as linhas devolvidas; em Todos, todos os vendidos (o número dos totais).
    total: limiteVisao ? itens.length : resumo.produtos,
    itens,
  };
}

const numero = (v: unknown) => (v === null || v === undefined ? null : Number(v));

/** As colunas do arquivo dos vendidos: as da tela, com o custo, o lucro e a margem marcados (`vendas.ver_lucro`). */
function colunasVendidos(f: FiltrosProdutosVendidos): ColunaVenda<LinhaBancoVendido>[] {
  return [
    { rotulo: 'Código', valor: (r) => Number(r.codigo) },
    { rotulo: 'Produto', valor: (r) => r.nome, largura: 40 },
    { rotulo: 'Unidade', valor: (r) => r.sigla },
    { rotulo: 'Quantidade', valor: (r) => numero(r.quantidade) },
    { rotulo: 'Nº vendas', valor: (r) => Number(r.num_vendas) },
    { rotulo: 'Valor unitário médio', valor: (r) => numero(r.valor_unitario_medio) },
    {
      rotulo: f.considerarDescontos ? 'Total' : 'Total sem descontos (preço de tabela)',
      valor: (r) => numero(r.valor_total),
    },
    // F3-B50A: a quantidade e o total acima já saem líquidos da devolução.
    { rotulo: 'Quantidade devolvida', valor: (r) => numero(r.quantidade_devolvida) },
    { rotulo: 'Devolvido', valor: (r) => numero(r.valor_devolvido) },
    { rotulo: 'Custo', valor: (r) => numero(r.custo), lucro: true },
    { rotulo: 'Lucro R$', valor: (r) => numero(r.lucro), lucro: true },
    { rotulo: 'Margem %', valor: (r) => numero(r.margem), lucro: true },
  ];
}

/** As colunas do arquivo dos não vendidos. */
const COLUNAS_NAO_VENDIDOS: ColunaExportacao<LinhaBancoNaoVendido>[] = [
  { rotulo: 'Código', valor: (r) => Number(r.codigo) },
  { rotulo: 'Produto', valor: (r) => r.nome, largura: 40 },
  { rotulo: 'Unidade', valor: (r) => r.sigla },
  { rotulo: 'Marca', valor: (r) => r.marca_nome, largura: 24 },
  { rotulo: 'Preço de venda', valor: (r) => numero(r.preco_venda) },
];

/**
 * Provedor da exportação (`GET /relatorios/produtos-vendidos/exportar`, decisão 177): a lista completa dos vendidos
 * (nas visões Mais e Menos vendidos, todos, na ordem do critério) ou, na visão Não vendidos, a dos não vendidos, com as
 * colunas de custo, lucro e margem fora sem `vendas.ver_lucro` (`semColunasLucro`, decisão 243) e as lojas, o caixa e a
 * ordenação conferidos de novo na execução da tarefa (`preparar`).
 */
export function provedorProdutosVendidos(): ProvedorRelatorio<
  FiltrosProdutosVendidos,
  LinhaBanco,
  FiltrosProdutosVendidos
> {
  return {
    chave: RELATORIO_PRODUTOS_VENDIDOS,
    nomeArquivo: 'Relatorio_Produtos_Vendidos',
    permissao: 'relatorios.produtos_vendidos',
    entidade: 'itens_venda',
    localizacao: LOCALIZACAO_PRODUTOS_VENDIDOS,
    filtros: filtrosProdutosVendidosSchema,
    preparar: (db, sessao, f) => prepararProdutosVendidos(db, sessao, f),
    colunas: (sessao, f) =>
      (f.visao === 'nao_vendidos'
        ? COLUNAS_NAO_VENDIDOS
        : semColunasLucro(colunasVendidos(f), sessao)) as ColunaExportacao<LinhaBanco>[],
    consulta: (sessao, f) =>
      f.visao === 'nao_vendidos' ? sqlNaoVendidos(sessao, f) : sqlVendidos(sessao, f),
    contar: async (db, sessao, f) => {
      const consulta =
        f.visao === 'nao_vendidos'
          ? sql`select count(*)::int as n from (${sqlBaseNaoVendidos(sessao, f)}) n`
          : sql`select count(*)::int as n from (${sqlItensLiquidos(sessao, f)}) g`;
      const { rows } = await db.execute<{ n: number }>(consulta);
      return Number(rows[0]!.n);
    },
  };
}
