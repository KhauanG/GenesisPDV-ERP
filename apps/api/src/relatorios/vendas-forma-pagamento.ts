/**
 * Relatório **Vendas por forma de pagamento** (ERP 16.16; PR "Relatórios do dia a dia", REL-B6; README da API ›
 * decisão 248): quanto entrou em cada forma no período, a parte de cada uma no total, o ticket por forma e a taxa
 * estimada das maquininhas, com a linha de Total geral.
 *
 * - **O que conta:** os pagamentos **aprovados** (`PAGAMENTO_CONTA`) das vendas que contam (`VENDA_CONTA`): o pagamento
 *   estornado pelo cancelamento fica fora junto com a venda, e o cancelado ou pendente de uma venda finalizada (a
 *   tentativa recusada antes do aprovado, que o push aceita porque confere só os aprovados) também.
 * - **Total** = Σ `pagamentos_venda.valor`, que já vem **sem o troco** (o "troco abatido do dinheiro" da 16.16) e **com**
 *   a parte da taxa de serviço, quando houver; pela conferência do push (aprovados = total), o Total geral é o Σ
 *   `vendas.total` das vendas que contam, igual ao Total do Vendas geral.
 * - **Quantidade** = vendas **distintas** com a forma (a venda paga em Dinheiro + PIX conta nas duas); na linha de Total
 *   geral, as vendas distintas do período (conta uma vez). **Ticket médio** = Total ÷ Quantidade, em cada linha.
 * - **% do total** = Total da forma ÷ Total geral × 100, com 2 casas em `numeric` (a soma das linhas pode diferir de
 *   100,00 por centavos de arredondamento; a linha de Total geral mostra 100,00).
 * - **Taxa estimada** = Σ `round(valor × taxa_pct ÷ 100, 2)`, pagamento a pagamento, pelo percentual **gravado** no
 *   pagamento (o da forma na hora da venda, não o de hoje); **Líquido estimado** = Total − Taxa.
 * - **O rótulo** é a descrição **atual** da forma (a renomeada aparece com o nome novo; a excluída logicamente também
 *   existe e mantém o nome); o `descricao_forma` gravado no pagamento só vale se a forma não existir mais (defensiva: a
 *   FK impede hoje).
 * - **As lojas** pelas regras comuns (`condicoesLojas`: as permitidas, a de treino fora por padrão, 403 fora delas, 422
 *   inexistente; o caixa só com uma loja).
 *
 * Sem paginação (as formas são poucas: a resposta vem inteira, do maior total para o menor). Uma consulta
 * (`sqlVendasFormaPagamento`) serve à tela e à exportação (o provedor da rota comum). Só leitura.
 */
import {
  RELATORIO_VENDAS_FORMA_PAGAMENTO,
  filtrosVendasFormaPagamentoSchema,
  type FiltrosVendasFormaPagamento,
  type LinhaVendaFormaPagamento,
  type RespostaVendasFormaPagamento,
} from '@genesis/shared';
import { sql, type SQL } from 'drizzle-orm';
import type { SessaoErp } from '../auth/auth.service.js';
import type { ColunaExportacao } from '../comum/exportacao.js';
import type { ProvedorRelatorio } from '../tarefas/exportar-relatorio.js';
import type { DbEmpresa } from '../tenancy/tenancy.js';
import {
  condicoesLojas,
  garantirCaixaComUmaLoja,
  garantirLojasExistem,
  PAGAMENTO_CONTA,
  periodoVendas,
  VENDA_CONTA,
} from './comum-vendas.js';

/** Localização da auditoria da exportação. */
export const LOCALIZACAO_VENDAS_FORMA_PAGAMENTO = 'Relatórios › Vendas por forma de pagamento';

type Sessao = Pick<SessaoErp, 'lojas'>;

/**
 * Confere as lojas (entre as permitidas, 403; existentes, 422) e o caixa com uma loja só (422). Roda no pedido e de novo
 * na execução da tarefa (o `preparar` do provedor), com o acesso de agora.
 */
export async function prepararVendasFormaPagamento<F extends FiltrosVendasFormaPagamento>(
  db: DbEmpresa,
  sessao: Sessao,
  f: F,
): Promise<F> {
  condicoesLojas(sessao, f);
  garantirCaixaComUmaLoja(f);
  await garantirLojasExistem(db, f.lojaIds);
  return f;
}

/**
 * Os pagamentos que contam (alias `pv`), um por linha, com a taxa estimada de cada um já arredondada: a venda que conta,
 * o pagamento aprovado, o período pelo dia operacional, as lojas e o caixa.
 */
function sqlPagamentos(sessao: Sessao, f: FiltrosVendasFormaPagamento): SQL {
  const c: SQL[] = [VENDA_CONTA, PAGAMENTO_CONTA, ...periodoVendas(f), ...condicoesLojas(sessao, f)];
  if (f.numeroCaixa !== undefined) c.push(sql`v.numero_caixa = ${f.numeroCaixa}`);
  return sql`
    select pv.forma_pagamento_id as forma_id, pv.venda_id, pv.valor, pv.descricao_forma, pv.tipo_forma,
           round(pv.valor * pv.taxa_pct / 100, 2) as taxa
      from pagamentos_venda pv join vendas v on v.id = pv.venda_id join lojas l on l.id = v.loja_id
     where ${sql.join(c, sql` and `)}`;
}

/**
 * As formas com os pagamentos do período, do maior total para o menor (o desempate é a descrição e o id: a ordem do
 * gráfico, da tela e do arquivo). O percentual é sobre o Σ das formas (`sum(...) over ()`), em `numeric` antes do
 * arredondamento.
 */
export function sqlVendasFormaPagamento(sessao: Sessao, f: FiltrosVendasFormaPagamento): SQL {
  return sql`
    with p as (${sqlPagamentos(sessao, f)}),
    g as (
      select forma_id, count(distinct venda_id)::int as quantidade, sum(valor) as total, sum(taxa) as taxa,
             max(descricao_forma) as descricao_gravada, max(tipo_forma) as tipo_gravado
        from p group by forma_id
    )
    select g.forma_id::text as forma_id, coalesce(fp.descricao, g.descricao_gravada) as descricao,
           coalesce(fp.tipo_forma, g.tipo_gravado) as tipo_forma, g.quantidade,
           round(g.total, 2)::text as total,
           round(g.total / nullif(sum(g.total) over (), 0) * 100, 2)::text as percentual,
           round(g.total / nullif(g.quantidade, 0), 2)::text as ticket_medio,
           round(g.taxa, 2)::text as taxa_estimada, round(g.total - g.taxa, 2)::text as liquido_estimado
      from g left join formas_pagamento fp on fp.id = g.forma_id
     order by g.total desc, lower(fn_unaccent(coalesce(fp.descricao, g.descricao_gravada))), g.forma_id`;
}

/** A linha de Total geral: Σ das formas, com as vendas distintas do período (a paga em duas formas conta uma vez). */
function sqlTotalGeral(sessao: Sessao, f: FiltrosVendasFormaPagamento): SQL {
  return sql`
    with p as (${sqlPagamentos(sessao, f)})
    select count(distinct venda_id)::int as quantidade, coalesce(sum(valor), 0)::numeric(15, 2)::text as total,
           case when coalesce(sum(valor), 0) <> 0 then '100.00' end as percentual,
           round(sum(valor) / nullif(count(distinct venda_id), 0), 2)::text as ticket_medio,
           coalesce(sum(taxa), 0)::numeric(15, 2)::text as taxa_estimada,
           coalesce(sum(valor) - sum(taxa), 0)::numeric(15, 2)::text as liquido_estimado
      from p`;
}

interface TotaisBanco {
  quantidade: number;
  total: string;
  percentual: string | null;
  ticket_medio: string | null;
  taxa_estimada: string;
  liquido_estimado: string;
  [k: string]: unknown;
}

interface LinhaBanco extends TotaisBanco {
  forma_id: string;
  descricao: string;
  tipo_forma: string;
}

const linha = (r: LinhaBanco): LinhaVendaFormaPagamento => ({
  formaPagamentoId: r.forma_id,
  descricao: r.descricao,
  tipoForma: r.tipo_forma,
  quantidade: Number(r.quantidade),
  total: r.total,
  percentual: r.percentual,
  ticketMedio: r.ticket_medio,
  taxaEstimada: r.taxa_estimada,
  liquidoEstimado: r.liquido_estimado,
});

/** O relatório inteiro: as formas e a linha de Total geral. */
export async function consultarVendasFormaPagamento(
  db: DbEmpresa,
  sessao: Sessao,
  filtros: FiltrosVendasFormaPagamento,
): Promise<RespostaVendasFormaPagamento> {
  const f = await prepararVendasFormaPagamento(db, sessao, filtros);
  // Em sequência: a consulta tem uma conexão só, e o `pg` deixa de aceitar consultas paralelas no mesmo cliente.
  const { rows } = await db.execute<LinhaBanco>(sqlVendasFormaPagamento(sessao, f));
  const { rows: total } = await db.execute<TotaisBanco>(sqlTotalGeral(sessao, f));
  const t = total[0]!;
  return {
    itens: rows.map(linha),
    totalGeral: {
      quantidade: Number(t.quantidade),
      total: t.total,
      percentual: t.percentual,
      ticketMedio: t.ticket_medio,
      taxaEstimada: t.taxa_estimada,
      liquidoEstimado: t.liquido_estimado,
    },
  };
}

const numero = (v: string | null) => (v === null ? null : Number(v));

/**
 * As colunas do arquivo, na ordem da tela (16.16 com as Novas). Sem a linha de Total geral, como os outros relatórios
 * (a planilha soma; a quantidade do Total geral, de vendas distintas, é a do card da tela).
 */
export const COLUNAS_VENDAS_FORMA_PAGAMENTO: readonly ColunaExportacao<LinhaBanco>[] = [
  { rotulo: 'Forma de pagamento', valor: (r) => r.descricao, largura: 24 },
  { rotulo: 'Quantidade de vendas', valor: (r) => Number(r.quantidade) },
  { rotulo: 'Total', valor: (r) => Number(r.total) },
  { rotulo: '% do total geral', valor: (r) => numero(r.percentual) },
  { rotulo: 'Ticket médio', valor: (r) => numero(r.ticket_medio) },
  { rotulo: 'Taxa estimada', valor: (r) => Number(r.taxa_estimada) },
  { rotulo: 'Líquido estimado', valor: (r) => Number(r.liquido_estimado) },
];

/**
 * Provedor da exportação (`GET /relatorios/vendas-forma-pagamento/exportar`, decisão 177): as formas com os filtros, na
 * ordem da tela, e as lojas e o caixa conferidos de novo na execução da tarefa (`preparar`).
 */
export function provedorVendasFormaPagamento(): ProvedorRelatorio<
  FiltrosVendasFormaPagamento,
  LinhaBanco,
  FiltrosVendasFormaPagamento
> {
  return {
    chave: RELATORIO_VENDAS_FORMA_PAGAMENTO,
    nomeArquivo: 'Relatorio_Vendas_Forma_Pagamento',
    permissao: 'relatorios.vendas_forma_pagamento',
    entidade: 'pagamentos_venda',
    localizacao: LOCALIZACAO_VENDAS_FORMA_PAGAMENTO,
    filtros: filtrosVendasFormaPagamentoSchema,
    preparar: (db, sessao, f) => prepararVendasFormaPagamento(db, sessao, f),
    colunas: () => [...COLUNAS_VENDAS_FORMA_PAGAMENTO],
    consulta: (sessao, f) => sqlVendasFormaPagamento(sessao, f),
  };
}
