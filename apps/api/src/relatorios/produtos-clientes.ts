/**
 * Relatório **Produtos x Clientes** (ERP 16.11; PR "Relatórios do dia a dia", REL-B8; README da API › decisão 250): o
 * que cada cliente comprou no período, item a item, com a loja, a data e a hora, a quantidade e o valor, e o link para
 * a venda.
 *
 * - **Quais vendas entram (REL-Q5 ★(A), padrão até a confirmação do dono, D150):** só as vendas que contam
 *   (`VENDA_CONTA`) **com cliente cadastrado** (`vendas.cliente_id`). A venda só com o CPF ou o nome digitado na nota
 *   fica fora (dado pessoal sem cadastro). O cliente é o `cliente_id` **gravado**, que o push já resolveu para o
 *   definitivo pelos `pessoas_aliases` (MD 3.5.2): o cadastro rápido do caixa mesclado aparece como o cliente em que
 *   foi mesclado. O cliente excluído depois continua aparecendo nas vendas dele (relatório de histórico).
 * - **Uma linha por item que conta** (`ITEM_CONTA`): o componente de combo é o produto da linha, com o nome do combo
 *   gravado na venda ao lado (`kit_descricao`; REL-Q1 ★(A), padrão até a confirmação do dono). O filtro Produto com um
 *   combo traz os componentes vendidos por ele (`i.produto_id = X or i.kit_produto_id = X`), como nos Produtos vendidos.
 * - **Valor** = o `valor_liquido` do item (com o desconto do item, o da promoção e o rateio do desconto e do acréscimo
 *   da venda); **Quantidade** = a quantidade inteira do item, na unidade gravada nele. O produto é o do cadastro (código
 *   e nome, os do filtro).
 * - **Sem CPF/CNPJ:** do cliente saem só o código e o nome, na tela e no arquivo (a consulta não lê o documento).
 * - **As lojas** pelas regras comuns (`condicoesLojas`: as permitidas, a de treino fora por padrão, 403 fora delas, 422
 *   inexistente; o caixa só com uma loja).
 * - **A ordem:** o cliente (nome, depois código), a venda mais recente primeiro (dia operacional, hora e id) e o item na
 *   sequência da venda; estável para a paginação.
 * - **Devolução (F3-B50A; D221; README da API › decisão 275):** o item devolvido numa troca do período entra em linha
 *   própria (`tipo` = `devolucao`), no **dia operacional da troca** (a regra comum do `comum-vendas.ts`), com a
 *   quantidade e o valor **negativos** (`itens_troca.valor_total`), o cliente da venda de origem (senão o da troca; sem
 *   nenhum dos dois, fica fora, como a venda sem cliente), o número da troca e o da venda de origem (vazio na troca sem
 *   venda de origem). A loja e o caixa são os da troca. O dia da venda original não muda.
 * - **Os totais** (`resumo`) do relatório inteiro: quantos clientes, quantas vendas, Σ valor (o líquido: as devoluções
 *   entram negativas) e o devolvido. Sem total de quantidade (UN × KG).
 *
 * A mesma base (`comBase`, a ordem estável pela posição do cliente) serve à exportação (`sqlProdutosClientes`, o
 * provedor da rota comum) e à tela, que lê a página, o total e os totais numa ida só (`sqlPagina`). Só leitura.
 */
import {
  RELATORIO_PRODUTOS_CLIENTES,
  filtrosProdutosClientesSchema,
  type ConsultaProdutosClientes,
  type FiltrosProdutosClientes,
  type LinhaProdutoCliente,
  type RespostaProdutosClientes,
} from '@genesis/shared';
import { sql, type SQL } from 'drizzle-orm';
import type { SessaoErp } from '../auth/auth.service.js';
import { naHoraDoFuso, type ColunaExportacao } from '../comum/exportacao.js';
import type { ProvedorRelatorio } from '../tarefas/exportar-relatorio.js';
import type { DbEmpresa } from '../tenancy/tenancy.js';
import {
  CLIENTE_TROCA,
  condicoesLojas,
  garantirCaixaComUmaLoja,
  garantirLojasExistem,
  ITEM_CONTA,
  periodoVendas,
  produtoDevolvido,
  sqlItensDevolvidos,
  VENDA_CONTA,
} from './comum-vendas.js';

/** Localização da auditoria da exportação. */
export const LOCALIZACAO_PRODUTOS_CLIENTES = 'Relatórios › Produtos x Clientes';

type Sessao = Pick<SessaoErp, 'lojas'>;

/**
 * Confere as lojas (entre as permitidas, 403; existentes, 422) e o caixa com uma loja só (422). Roda no pedido e de novo
 * na execução da tarefa (o `preparar` do provedor), com o acesso de agora.
 */
export async function prepararProdutosClientes<F extends FiltrosProdutosClientes>(
  db: DbEmpresa,
  sessao: Sessao,
  f: F,
): Promise<F> {
  condicoesLojas(sessao, f);
  garantirCaixaComUmaLoja(f);
  await garantirLojasExistem(db, f.lojaIds);
  return f;
}

/** As condições: a venda e o item que contam, com cliente cadastrado, no período, nas lojas, no caixa e os filtros. */
function condicoes(sessao: Sessao, f: FiltrosProdutosClientes): SQL[] {
  const c: SQL[] = [
    VENDA_CONTA,
    ITEM_CONTA,
    sql`v.cliente_id is not null`,
    ...periodoVendas(f),
    ...condicoesLojas(sessao, f),
  ];
  if (f.numeroCaixa !== undefined) c.push(sql`v.numero_caixa = ${f.numeroCaixa}`);
  if (f.clienteId) c.push(sql`v.cliente_id = ${f.clienteId}`);
  if (f.produtoId) c.push(sql`(i.produto_id = ${f.produtoId} or i.kit_produto_id = ${f.produtoId})`);
  return c;
}

/**
 * Os itens devolvidos que contam (F3-B50A): os das trocas do período com cliente (o da venda de origem, senão o da
 * troca), nas lojas e no caixa da troca, com o cliente e o produto filtrados.
 */
function sqlDevolucoes(sessao: Sessao, f: FiltrosProdutosClientes): SQL {
  const extras: SQL[] = [sql`${CLIENTE_TROCA} is not null`];
  if (f.produtoId) extras.push(produtoDevolvido(f.produtoId));
  return sqlItensDevolvidos(sessao, f, extras);
}

/**
 * As CTEs comuns: `b` = os itens que contam com os filtros, os vendidos e os devolvidos (F3-B50A, com o valor negativo;
 * só as colunas da ordem e dos totais, lidos uma vez) e `k` = a posição de cada cliente deles pelo nome (sem acento nem
 * caixa) e pelo código. A ordem das linhas usa a posição (um inteiro) no lugar do nome: o `fn_unaccent` roda uma vez por
 * cliente, não por item, e a ordenação das linhas fica só com números e datas (a última página de 1 ano de uma loja
 * caía de 1,4 s para a meta de 1 s; README › decisão 250). `doc_id` = a venda, ou a troca na devolução.
 */
function comBase(sessao: Sessao, f: FiltrosProdutosClientes): SQL {
  return sql`
    with b as materialized (
           select 'venda'::text as tipo, i.id as item_id, i.venda_id, i.venda_id as doc_id, v.cliente_id,
                  v.dia_operacional, v.finalizada_em, i.sequencia, i.valor_liquido
             from itens_venda i
             join vendas v on v.id = i.venda_id
             join lojas l on l.id = v.loja_id
            where ${sql.join(condicoes(sessao, f), sql` and `)}
           union all
           select 'devolucao', d.item_id, null, d.troca_id, d.cliente_id, d.dia, d.ocorrida_em, d.sequencia, -d.valor
             from (${sqlDevolucoes(sessao, f)}) d),
         k as materialized (
           select c.id, row_number() over (order by lower(fn_unaccent(c.nome)), c.codigo) as posicao
             from pessoas c
            where c.id in (select distinct b.cliente_id from b))`;
}

/**
 * A ordem estável das linhas (alias `b` e `k`): o cliente, o documento mais recente primeiro (a venda ou a troca) e o
 * item na sequência.
 */
const ORDEM = sql`k.posicao, b.dia_operacional desc, b.finalizada_em desc nulls last, b.doc_id desc, b.sequencia`;

/** A linha ordenada (o que os detalhes leem): o tipo, o item, o cliente, o dia, o instante, o valor e a ordem. */
const LINHA_ORDENADA = sql`b.tipo, b.item_id, b.cliente_id, b.dia_operacional, b.finalizada_em, b.valor_liquido`;

/**
 * As colunas de uma linha (alias `o` = a linha ordenada). Na devolução: a venda é a de origem (nula sem ela), a troca e
 * o número dela, a quantidade negativa e a unidade e o combo do item de origem (sem ele, a unidade do cadastro).
 */
const COLUNAS = sql`o.tipo, o.item_id, v.id as venda_id, v.numero_exibicao, tr.id as troca_id,
           tr.codigo as troca_codigo, c.id as cliente_id,
           c.codigo as cliente_codigo, c.nome as cliente_nome, l.id as loja_id, l.codigo as loja_codigo,
           l.nome as loja_nome, l.treino, l.fuso_horario as loja_fuso, o.dia_operacional::text as dia,
           to_char(o.finalizada_em at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as finalizada_em,
           p.id as produto_id, p.codigo as produto_codigo, p.nome as produto_nome,
           coalesce(i.unidade, io.unidade, u.sigla) as unidade,
           case when coalesce(i.kit_produto_id, io.kit_produto_id) is not null
                then coalesce(i.kit_descricao, io.kit_descricao) end as kit_descricao,
           round(coalesce(i.quantidade, -it.quantidade), 3)::text as quantidade,
           o.valor_liquido::numeric(15, 2)::text as valor, o.ordem`;

/**
 * Os detalhes da linha ordenada `o`: o item (o vendido ou o devolvido, com a troca e o item de origem), a venda (a de
 * origem na devolução), a loja (a da troca na devolução), o cliente (só o código e o nome) e o produto.
 */
const DETALHES = sql`left join itens_venda i on o.tipo = 'venda' and i.id = o.item_id
  left join itens_troca it on o.tipo = 'devolucao' and it.id = o.item_id
  left join trocas tr on tr.id = it.troca_id
  left join itens_venda io on io.id = it.item_venda_origem_id
  left join vendas v on v.id = coalesce(i.venda_id, tr.venda_origem_id)
  join lojas l on l.id = coalesce(tr.loja_id, v.loja_id)
  join pessoas c on c.id = o.cliente_id
  join produtos p on p.id = coalesce(i.produto_id, it.produto_id)
  join unidades_medida u on u.id = p.unidade_id`;

/** Todos os itens com os filtros, na ordem estável (a exportação). */
export function sqlProdutosClientes(sessao: Sessao, f: FiltrosProdutosClientes): SQL {
  return sql`
    ${comBase(sessao, f)}
    select ${COLUNAS}
      from (select ${LINHA_ORDENADA}, row_number() over (order by ${ORDEM}) as ordem
              from b join k on k.id = b.cliente_id) o
      ${DETALHES}
     order by o.ordem`;
}

type Pagina = { limite: number; deslocamento: number };

/**
 * A página da tela numa ida só: os itens que contam lidos uma vez (`b`), o total de linhas e os totais do relatório
 * inteiro (`r`, sempre uma linha: clientes, vendas e Σ valor) e, ao lado, as linhas da página na ordem estável (`x`,
 * nulas quando a página está vazia).
 */
function sqlPagina(sessao: Sessao, f: FiltrosProdutosClientes, pagina: Pagina): SQL {
  return sql`
    ${comBase(sessao, f)},
         r as (select count(*)::int as r_total, count(distinct b.cliente_id)::int as r_clientes,
                      count(distinct b.venda_id)::int as r_vendas,
                      coalesce(sum(b.valor_liquido), 0)::numeric(15, 2)::text as r_valor,
                      coalesce(-sum(b.valor_liquido) filter (where b.tipo = 'devolucao'), 0)::numeric(15, 2)::text
                        as r_devolvido
                 from b)
    select r.*, x.*
      from r
      left join lateral (
        select ${COLUNAS}
          from (select ${LINHA_ORDENADA}, row_number() over (order by ${ORDEM}) as ordem
                  from b join k on k.id = b.cliente_id
                 order by ${ORDEM}
                 limit ${pagina.limite} offset ${pagina.deslocamento}) o
          ${DETALHES}) x on true
     order by x.ordem`;
}

interface LinhaBanco {
  tipo: 'venda' | 'devolucao';
  item_id: string;
  venda_id: string | null;
  numero_exibicao: string | null;
  troca_id: string | null;
  troca_codigo: number | string | null;
  cliente_id: string;
  cliente_codigo: number | string;
  cliente_nome: string;
  loja_id: string;
  loja_codigo: number | string;
  loja_nome: string;
  treino: boolean;
  loja_fuso: string;
  dia: string;
  finalizada_em: string | null;
  produto_id: string;
  produto_codigo: number | string;
  produto_nome: string;
  unidade: string;
  kit_descricao: string | null;
  quantidade: string;
  valor: string;
  [k: string]: unknown;
}

const linha = (r: LinhaBanco): LinhaProdutoCliente => ({
  tipo: r.tipo,
  itemId: r.item_id,
  vendaId: r.venda_id,
  numeroExibicao: r.numero_exibicao,
  trocaId: r.troca_id,
  trocaCodigo: r.troca_codigo === null ? null : Number(r.troca_codigo),
  clienteId: r.cliente_id,
  clienteCodigo: Number(r.cliente_codigo),
  clienteNome: r.cliente_nome,
  lojaId: r.loja_id,
  lojaCodigo: Number(r.loja_codigo),
  lojaNome: r.loja_nome,
  lojaTreino: r.treino,
  lojaFuso: r.loja_fuso,
  diaOperacional: r.dia,
  finalizadaEm: r.finalizada_em,
  produtoId: r.produto_id,
  produtoCodigo: Number(r.produto_codigo),
  produtoNome: r.produto_nome,
  unidade: r.unidade,
  kitDescricao: r.kit_descricao,
  quantidade: r.quantidade,
  valor: r.valor,
});

/** Os nomes do cliente e do produto filtrados (para o seletor reaberto pelo link); só o código e o nome. */
async function referencias(
  db: DbEmpresa,
  f: FiltrosProdutosClientes,
): Promise<RespostaProdutosClientes['referencias']> {
  const ler = async (tabela: 'pessoas' | 'produtos', id: string | undefined) => {
    if (!id) return null;
    const { rows } = await db.execute<{ id: string; codigo: number | string; nome: string }>(
      sql`select id, codigo, nome from ${sql.identifier(tabela)} where id = ${id}`,
    );
    const r = rows[0];
    return r ? { id: r.id, codigo: Number(r.codigo), nome: r.nome } : null;
  };
  const cliente = await ler('pessoas', f.clienteId);
  const produto = await ler('produtos', f.produtoId);
  return { cliente, produto };
}

/** A página da tela, o total de linhas, os totais do relatório inteiro e os nomes do cliente e do produto filtrados. */
export async function paginaProdutosClientes(
  db: DbEmpresa,
  sessao: Sessao,
  q: ConsultaProdutosClientes,
): Promise<RespostaProdutosClientes> {
  const f = await prepararProdutosClientes(db, sessao, q);
  const pagina = { limite: q.tamanho, deslocamento: (q.pagina - 1) * q.tamanho };
  // Em sequência: a consulta tem uma conexão só, e o `pg` deixa de aceitar consultas paralelas no mesmo cliente.
  const { rows } = await db.execute<LinhaBanco & Record<`r_${string}`, unknown>>(
    sqlPagina(sessao, f, pagina),
  );
  const r = rows[0]!;
  return {
    // A página vazia volta uma linha só com os totais (o `left join lateral` sem linha).
    itens: rows.filter((l) => l.item_id !== null).map(linha),
    total: Number(r.r_total),
    pagina: q.pagina,
    tamanho: q.tamanho,
    resumo: {
      clientes: Number(r.r_clientes),
      vendas: Number(r.r_vendas),
      valor: r.r_valor as string,
      devolvido: r.r_devolvido as string,
    },
    referencias: await referencias(db, f),
  };
}

const numero = (v: unknown) => (v === null || v === undefined ? null : Number(v));

/**
 * As colunas do arquivo, na ordem da 16.11 (Cliente, Data/Hora, Produto, Quantidade, Valor), mais o código do cliente,
 * a loja, o dia operacional, o número da venda, o código do produto, o combo, a unidade e, desde o F3-B50A, o tipo
 * (Venda ou Devolução) e o número da troca. **Sem CPF/CNPJ.**
 */
export const COLUNAS_PRODUTOS_CLIENTES: readonly ColunaExportacao<LinhaBanco>[] = [
  { rotulo: 'Código do cliente', valor: (r) => Number(r.cliente_codigo) },
  { rotulo: 'Cliente', valor: (r) => r.cliente_nome, largura: 30 },
  { rotulo: 'Loja', valor: (r) => `${r.loja_codigo} - ${r.loja_nome}`, largura: 24 },
  { rotulo: 'Dia operacional', valor: (r) => r.dia },
  {
    rotulo: 'Data/Hora',
    valor: (r) => (r.finalizada_em ? naHoraDoFuso(new Date(r.finalizada_em), r.loja_fuso) : null),
  },
  { rotulo: 'Venda', valor: (r) => r.numero_exibicao, largura: 20 },
  { rotulo: 'Código do produto', valor: (r) => Number(r.produto_codigo) },
  { rotulo: 'Produto', valor: (r) => r.produto_nome, largura: 40 },
  { rotulo: 'Combo', valor: (r) => r.kit_descricao, largura: 30 },
  { rotulo: 'Unidade', valor: (r) => r.unidade },
  { rotulo: 'Quantidade', valor: (r) => numero(r.quantidade) },
  { rotulo: 'Valor', valor: (r) => numero(r.valor) },
  // F3-B50A: a devolução (a quantidade e o valor negativos) e o número da troca.
  { rotulo: 'Tipo', valor: (r) => (r.tipo === 'devolucao' ? 'Devolução' : 'Venda') },
  { rotulo: 'Troca', valor: (r) => numero(r.troca_codigo) },
];

/**
 * Provedor da exportação (`GET /relatorios/produtos-clientes/exportar`, decisão 177): os itens com os filtros, na ordem
 * da tela, e as lojas e o caixa conferidos de novo na execução da tarefa (`preparar`).
 */
export function provedorProdutosClientes(): ProvedorRelatorio<
  FiltrosProdutosClientes,
  LinhaBanco,
  FiltrosProdutosClientes
> {
  return {
    chave: RELATORIO_PRODUTOS_CLIENTES,
    nomeArquivo: 'Relatorio_Produtos_Clientes',
    permissao: 'relatorios.produtos_clientes',
    entidade: 'itens_venda',
    localizacao: LOCALIZACAO_PRODUTOS_CLIENTES,
    filtros: filtrosProdutosClientesSchema,
    preparar: (db, sessao, f) => prepararProdutosClientes(db, sessao, f),
    colunas: () => [...COLUNAS_PRODUTOS_CLIENTES],
    consulta: (sessao, f) => sqlProdutosClientes(sessao, f),
    contar: async (db, sessao, f) => {
      const { rows } = await db.execute<{ n: number }>(
        sql`select (select count(*)
                      from itens_venda i join vendas v on v.id = i.venda_id join lojas l on l.id = v.loja_id
                     where ${sql.join(condicoes(sessao, f), sql` and `)})::int
                 + (select count(*) from (${sqlDevolucoes(sessao, f)}) d)::int as n`,
      );
      return Number(rows[0]!.n);
    },
  };
}
