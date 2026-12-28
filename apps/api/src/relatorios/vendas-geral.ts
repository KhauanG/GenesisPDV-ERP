/**
 * Relatório **Vendas geral** (ERP 16.15; PR "Relatórios do dia a dia", REL-B2; README da API › decisão 244): as vendas
 * do período com o subtotal, o desconto, o acréscimo, o total, o custo gravado e o lucro, os cards do período inteiro e,
 * com "Agrupado por", uma linha por cliente, dia, hora, loja, caixa, vendedor ou forma de pagamento com as somas e os
 * filtros que o "Ver vendas" aplica (REL-Q3 ★(A), padrão até a confirmação do dono: a tela troca para a lista das vendas
 * do grupo com os filtros dele na URL; o "Voltar" do navegador volta ao agrupado).
 *
 * As regras são as comuns (`comum-vendas.ts`, decisão 243): a venda que conta (`VENDA_CONTA`; o Tipo "Canceladas" lista
 * só as canceladas, com os totais delas; a baixa interna, finalizada ou cancelada, fica fora dos dois, F3-B52b), o período pelo dia operacional, as lojas permitidas (a de treino fora por
 * padrão), o caixa com uma loja só e o lucro pelo custo **gravado** (`vendas.custo_total`), só com `vendas.ver_lucro`
 * (sem ela, o custo, o lucro e as porcentagens saem nulos, inclusive do SQL e do arquivo, e ordenar por eles é 403). A
 * venda sem custo gravado fica fora do custo e do lucro (o lucro % e o markup % sobre a mesma base) e é contada em
 * `semCusto`; a de custo zero conta como zero e é contada em `custoZero` (o lucro dela está inflado).
 *
 * - **Hora** (o filtro do "Ver vendas" e o agrupado): a hora local de `finalizada_em` no fuso da loja; o agrupado começa
 *   na hora de corte em vigor (`horaDeCorte`: a da loja com uma loja escolhida, a da empresa com nenhuma ou várias). A
 *   Data/Hora e o "Cancelada em" da linha saem no mesmo fuso (`lojaFuso` na tela, `naHoraDoFuso` no arquivo).
 * - **Produto:** a venda com um item que conta do produto, ou um componente vendido por um combo escolhido
 *   (`kit_produto_id`), com os totais da venda inteira.
 * - **Forma de pagamento:** a venda que usou a forma (um pagamento que conta); "Somente a forma" = sem pagamento de outra.
 *   No agrupado por forma, a venda entra em cada forma que usou com o valor pago nela, e as demais somas vêm nulas; com
 *   a forma filtrada, só ela vira grupo (o "Ver vendas" de outra forma perderia o filtro da tela e não somaria a linha).
 * - **Pagamento que conta:** o aprovado nas vendas; nas canceladas, também o estornado pelo cancelamento (senão a venda
 *   cancelada não teria forma nenhuma).
 *
 * - **Trocas (F3-B50A; D221; README da API › decisão 275):** o Tipo "Trocas" lista uma linha por troca registrada (a
 *   cancelada fica fora), do caixa ou do ERP, pelo dia operacional da troca (`DIA_TROCA`), com a loja, o caixa, o
 *   cliente (o da venda de origem, senão o da troca), a venda de origem (ou "sem venda de origem" na registrada sem
 *   origem, e "venda ainda não sincronizada" na que cita uma venda que a nuvem ainda não recebeu: o id vem da troca, o
 *   número da venda, quando chega), a resolução e o valor devolvido (a regra da devolução do `comum-vendas.ts`), com os totais à parte, como as canceladas; só na visão por
 *   linha e sem a forma de pagamento (o zod recusa). No Tipo "Vendas", cada venda continua com o total cobrado e os
 *   cards do período ganham o "Devolvido" das trocas do período (com os mesmos filtros de loja, caixa, operador,
 *   vendedor, cliente, hora e produto, aplicados à troca) e o total líquido = total − devolvido: sem isso, a troca
 *   imediata contaria a mercadoria duas vezes (na venda original e na venda nova paga com o vale). Com o filtro de forma
 *   de pagamento, o devolvido não se aplica (nulo; a troca não tem forma).
 *
 * Uma consulta por visão (`sqlVendasGeral`, a ordem estável) serve à exportação (o provedor da rota comum) e à tela, que
 * lê a página, o total e, numa segunda ida, os cards. Só leitura.
 */
import {
  ORDENACOES_VENDAS_GERAL_LUCRO,
  RELATORIO_VENDAS_GERAL,
  textoResolucaoTroca,
  textoVendaOrigemTroca,
  dec,
  decTexto,
  filtrosVendasGeralSchema,
  type AgrupamentoVendasGeral,
  type ConsultaVendasGeral,
  type FiltrosVendasGeral,
  type LinhaGrupoVendaGeral,
  type LinhaTrocaVendaGeral,
  type LinhaVendaGeral,
  type RespostaVendasGeral,
  type ResumoVendasGeral,
} from '@genesis/shared';
import { sql, type SQL } from 'drizzle-orm';
import type { SessaoErp } from '../auth/auth.service.js';
import { erroCampo } from '../comum/cadastro.js';
import { ErroApi } from '../comum/erros.js';
import { naHoraDoFuso, type ColunaExportacao } from '../comum/exportacao.js';
import type { ProvedorRelatorio } from '../tarefas/exportar-relatorio.js';
import type { DbEmpresa } from '../tenancy/tenancy.js';
import {
  CLIENTE_TROCA,
  condicoesLojas,
  condicoesTrocas,
  CUSTO_DEVOLVIDO,
  DE_TROCAS,
  DIA_TROCA,
  garantirCaixaComUmaLoja,
  garantirLojasExistem,
  horaDeCorte,
  ITEM_CONTA,
  NAO_BAIXA_INTERNA,
  ordemDaHora,
  PAGAMENTO_CONTA,
  periodoVendas,
  produtoDevolvido,
  semColunasLucro,
  semLucro,
  VENDA_CONTA,
  type ColunaVenda,
} from './comum-vendas.js';

/** Localização da auditoria da exportação. */
export const LOCALIZACAO_VENDAS_GERAL = 'Relatórios › Vendas geral';

/** Os filtros com a hora de corte lida no `preparar` (a ordem das horas do agrupado por Hora). */
export type FiltrosVendasGeralPreparados = FiltrosVendasGeral & { corte: string };

type Sessao = Pick<SessaoErp, 'lojas' | 'permissoes'>;

/**
 * A venda cancelada (o Tipo "Canceladas"), com o dia operacional, como a que conta: sem a baixa interna cancelada
 * (F3-B52b), que não foi venda (o pagamento estornado de baixa interna a marca, `baixaInterna`).
 */
const VENDA_CANCELADA = sql`(v.status = 'cancelada' and v.dia_operacional is not null and ${NAO_BAIXA_INTERNA})`;

/** A hora local da venda (0–23) no fuso da loja (alias `l`); a cancelada sem finalização usa o início. */
const HORA_LOCAL = sql`extract(hour from coalesce(v.finalizada_em, v.iniciada_em) at time zone l.fuso_horario)::int`;

/** O pagamento que conta no Tipo (alias `pv`): o aprovado; nas canceladas, também o estornado pelo cancelamento. */
const pagamentoDoTipo = (f: Pick<FiltrosVendasGeral, 'tipo'>): SQL =>
  f.tipo === 'canceladas'
    ? sql`(pv.status in ('aprovado', 'estornado') and pv.excluido_em is null)`
    : PAGAMENTO_CONTA;

/**
 * Confere a ordenação por custo e lucro (`vendas.ver_lucro`, 403), as lojas (entre as permitidas, 403; existentes,
 * 422) e o caixa com uma loja só (422), e lê a hora de corte do agrupado por Hora. Roda no pedido e de novo na
 * execução da tarefa (o `preparar` do provedor), com o acesso de agora.
 */
export async function prepararVendasGeral<F extends FiltrosVendasGeral>(
  db: DbEmpresa,
  sessao: Sessao,
  f: F,
): Promise<F & { corte: string }> {
  const campo = f.ordenar?.split(':')[0];
  if (campo && ORDENACOES_VENDAS_GERAL_LUCRO.includes(campo) && semLucro(sessao))
    throw new ErroApi('SEM_PERMISSAO', 'Ordenar por custo ou lucro exige "Vendas: ver lucro".', {
      campos: { ordenar: ['Ordenar por custo ou lucro exige "Vendas: ver lucro"'] },
    });
  condicoesLojas(sessao, f);
  garantirCaixaComUmaLoja(f);
  await garantirLojasExistem(db, f.lojaIds);
  const corte = f.agruparPor === 'hora' ? await horaDeCorte(db, f.lojaIds) : '05:00';
  return { ...f, corte };
}

/** As condições da venda (alias `v` = `vendas`, `l` = `lojas`), com o escopo das lojas da sessão. */
function condicoes(sessao: Sessao, f: FiltrosVendasGeral): SQL[] {
  const c: SQL[] = [f.tipo === 'canceladas' ? VENDA_CANCELADA : VENDA_CONTA, ...periodoVendas(f)];
  c.push(...condicoesLojas(sessao, f));
  if (f.numeroCaixa !== undefined) c.push(sql`v.numero_caixa = ${f.numeroCaixa}`);
  if (f.operadorId) c.push(sql`v.operador_id = ${f.operadorId}`);
  if (f.vendedorId) c.push(sql`v.vendedor_id = ${f.vendedorId}`);
  if (f.semVendedor) c.push(sql`v.vendedor_id is null`);
  if (f.clienteId) c.push(sql`v.cliente_id = ${f.clienteId}`);
  if (f.semCliente) c.push(sql`v.cliente_id is null`);
  if (f.hora !== undefined) c.push(sql`${HORA_LOCAL} = ${f.hora}`);
  if (f.produtoId)
    c.push(sql`exists (select 1 from itens_venda i where i.venda_id = v.id and ${ITEM_CONTA}
                         and (i.produto_id = ${f.produtoId} or i.kit_produto_id = ${f.produtoId}))`);
  if (f.formaPagamentoId) {
    const pagamento = pagamentoDoTipo(f);
    c.push(sql`exists (select 1 from pagamentos_venda pv where pv.venda_id = v.id and ${pagamento}
                         and pv.forma_pagamento_id = ${f.formaPagamentoId})`);
    if (f.somenteForma)
      c.push(sql`not exists (select 1 from pagamentos_venda pv where pv.venda_id = v.id and ${pagamento}
                               and pv.forma_pagamento_id <> ${f.formaPagamentoId})`);
  }
  return c;
}

const DE = sql`from vendas v join lojas l on l.id = v.loja_id`;

/** O custo gravado da venda, ou nulo sem `vendas.ver_lucro` (o dado não sai do banco). */
const custoVisivel = (sessao: Sessao): SQL => (semLucro(sessao) ? sql`null::numeric` : sql`v.custo_total`);

/**
 * Colunas da ordenação da visão por venda; o desempate é sempre a data, a hora e o id, em ordem crescente (na ordem
 * pela data, na direção pedida).
 */
const ORDEM_VENDA: Record<string, SQL> = {
  data: sql`v.dia_operacional`,
  numero: sql`v.numero_exibicao`,
  loja: sql`l.codigo * 1000 + v.numero_caixa`,
  cliente: sql`lower(fn_unaccent(coalesce(p.nome, v.nome_nota, 'Consumidor')))`,
  usuario: sql`lower(fn_unaccent(u.nome))`,
  itens: sql`v.qtd_itens`,
  subtotal: sql`v.subtotal_bruto`,
  desconto: sql`(v.desconto_itens + v.desconto_total)`,
  acrescimo: sql`v.acrescimo_total`,
  custo: sql`v.custo_total`,
  total: sql`v.total`,
  lucro: sql`(v.total - v.custo_total)`,
  lucro_pct: sql`((v.total - v.custo_total) / nullif(v.total, 0))`,
};

/** Colunas da ordenação do agrupado (`g` = o grupo já somado); o desempate é a ordem natural do grupo. */
const ORDEM_GRUPO: Record<string, SQL> = {
  grupo: sql`g.ordem`,
  quantidade: sql`g.quantidade`,
  subtotal: sql`g.subtotal`,
  desconto: sql`g.desconto`,
  acrescimo: sql`g.acrescimo`,
  custo: sql`g.custo`,
  total: sql`g.total`,
  lucro: sql`g.lucro`,
  lucro_pct: sql`(g.lucro / nullif(g.base_lucro, 0))`,
};

function ordenacao(f: FiltrosVendasGeral, sessao: Sessao, colunas: Record<string, SQL>, padrao: string) {
  const [campo, direcao] = (f.ordenar ?? padrao).split(':') as [string, 'asc' | 'desc'];
  const coluna = colunas[campo];
  if (!coluna) throw erroCampo('ordenar', `Use um de: ${Object.keys(colunas).join(', ')}`);
  // Defensiva: a tela e a tarefa passam antes pelo `prepararVendasGeral`, que já recusa.
  if (ORDENACOES_VENDAS_GERAL_LUCRO.includes(campo) && semLucro(sessao))
    throw ErroApi.semPermissao('Ordenar por custo ou lucro exige "Vendas: ver lucro".');
  return { coluna, direcao: sql.raw(direcao === 'desc' ? 'desc' : 'asc') };
}

type Pagina = { limite: number; deslocamento: number } | null;

/**
 * A visão por venda: uma linha por venda, na ordem pedida com o desempate estável.
 *
 * Paginada, a ordem e o `offset` rodam primeiro só sobre o id da venda (a CTE `pagina`, com as mesmas condições e as
 * junções que a ordenação usa) e as colunas da tela (as formas de pagamento por subconsulta, os nomes, as datas
 * formatadas) se montam só nas linhas da página. Montadas antes do `offset`, elas rodavam em cada venda pulada: a
 * última página de 1 ano de uma loja passava de 1 s com 3 lojas no banco (`carga:relatorios-vendas --lojas=3`).
 * A ordem de fora repete a de dentro sobre as mesmas junções, com o desempate pelo id, então sai igual.
 */
function sqlAnalitico(sessao: Sessao, f: FiltrosVendasGeral, pagina: Pagina): SQL {
  const { coluna, direcao } = ordenacao(f, sessao, ORDEM_VENDA, 'data:asc');
  const instante = sql`coalesce(v.finalizada_em, v.iniciada_em)`;
  const ordem =
    coluna === ORDEM_VENDA.data
      ? sql`v.dia_operacional ${direcao}, ${instante} ${direcao}, v.id`
      : sql`${coluna} ${direcao} nulls last, v.dia_operacional, ${instante}, v.id`;
  const onde = sql.join(condicoes(sessao, f), sql` and `);
  // As junções que a ordenação pode usar (`p` no cliente, `u` no usuário, `l` na loja); `uv` só aparece na coluna.
  const juncoesOrdem = sql`
      left join pessoas p on p.id = v.cliente_id
      left join usuarios u on u.id = v.operador_id`;
  const origem = pagina
    ? sql`
      with pagina as materialized (
        select v.id ${DE} ${juncoesOrdem}
         where ${onde}
         order by ${ordem}
         limit ${pagina.limite} offset ${pagina.deslocamento}
      )`
    : sql``;
  const custo = custoVisivel(sessao);
  return sql`${origem}
    select v.id, v.numero_exibicao, l.id as loja_id, l.codigo as loja_codigo, l.nome as loja_nome, l.treino,
           l.fuso_horario as loja_fuso, v.numero_caixa, v.cliente_id, coalesce(p.nome, v.nome_nota, 'Consumidor') as cliente_nome,
           v.dia_operacional::text as dia,
           to_char(v.finalizada_em at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as finalizada_em,
           u.nome as operador_nome, uv.nome as vendedor_nome, v.qtd_itens,
           v.subtotal_bruto::text as subtotal, (v.desconto_itens + v.desconto_total)::text as desconto,
           v.acrescimo_total::text as acrescimo, v.total::text as total, ${custo}::text as custo,
           (v.total - ${custo})::text as lucro,
           round((v.total - ${custo}) / nullif(v.total, 0) * 100, 2)::text as lucro_pct,
           coalesce((select string_agg(pv.descricao_forma, ' + ' order by pv.sequencia)
                       from pagamentos_venda pv where pv.venda_id = v.id and ${pagamentoDoTipo(f)}), '') as formas,
           to_char(v.cancelada_em at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as cancelada_em,
           v.motivo_cancelamento
      ${pagina ? sql`from pagina pg join vendas v on v.id = pg.id join lojas l on l.id = v.loja_id` : DE}
      ${juncoesOrdem}
      left join usuarios uv on uv.id = v.vendedor_id
     ${pagina ? sql`` : sql`where ${onde}`}
     order by ${ordem}`;
}

/**
 * O grupo de cada agrupamento. As vendas se somam primeiro pela `bruta` (a chave crua: o id, o dia, a hora em inteiro,
 * sem texto), na consulta de dentro (alias `v`, `l` e, na forma, `pv`); o cadastro do grupo (`junta`, alias `a` = a
 * soma de dentro, com `k1` e `k2`) entra depois, só nas linhas já somadas, e dá a `chave` estável (da qual saem os
 * filtros do "Ver vendas"), o `rotulo` e a `ordem` natural. Somar pelo texto (o nome, o `fn_unaccent`, a hora
 * formatada) ordenava por ele cada venda do período: o agrupado por forma de 1 ano de uma loja passava de 1 s com 3
 * lojas no banco (`carga:relatorios-vendas --lojas=3`). Cliente e vendedor sem cadastro ficam por último ("Sem
 * cliente", "Sem vendedor").
 */
function grupo(agruparPor: Exclude<AgrupamentoVendasGeral, 'nenhum'>, corte: string) {
  switch (agruparPor) {
    case 'cliente':
      return {
        bruta: [sql`v.cliente_id`],
        junta: sql`left join pessoas p on p.id = a.k1`,
        chave: sql`coalesce(a.k1::text, '')`,
        rotulo: sql`coalesce(p.nome, 'Sem cliente')`,
        ordem: sql`(case when a.k1 is null then '2' else '1' || lower(fn_unaccent(p.nome)) || ' ' || a.k1::text end)`,
      };
    case 'vendedor':
      return {
        bruta: [sql`v.vendedor_id`],
        junta: sql`left join usuarios uv on uv.id = a.k1`,
        chave: sql`coalesce(a.k1::text, '')`,
        rotulo: sql`coalesce(uv.nome, 'Sem vendedor')`,
        ordem: sql`(case when a.k1 is null then '2' else '1' || lower(fn_unaccent(uv.nome)) || ' ' || a.k1::text end)`,
      };
    case 'data':
      return {
        bruta: [sql`v.dia_operacional`],
        junta: sql``,
        chave: sql`a.k1::text`,
        rotulo: sql`to_char(a.k1, 'DD/MM/YYYY')`,
        ordem: sql`a.k1::text`,
      };
    case 'hora':
      return {
        bruta: [HORA_LOCAL],
        junta: sql``,
        chave: sql`a.k1::text`,
        rotulo: sql`lpad(a.k1::text, 2, '0') || 'h'`,
        ordem: sql`lpad(${ordemDaHora(sql`a.k1`, corte)}::text, 2, '0')`,
      };
    case 'loja':
      return {
        bruta: [sql`v.loja_id`],
        junta: sql`join lojas lg on lg.id = a.k1`,
        chave: sql`lg.id::text`,
        rotulo: sql`lg.codigo || ' - ' || lg.nome`,
        ordem: sql`lpad(lg.codigo::text, 6, '0')`,
      };
    case 'caixa':
      return {
        bruta: [sql`v.loja_id`, sql`v.numero_caixa`],
        junta: sql`join lojas lg on lg.id = a.k1`,
        chave: sql`lg.id::text || ':' || a.k2`,
        // F3-B57: o caixa 0 é o da venda feita no ERP.
        rotulo: sql`case when a.k2 = 0 then 'ERP' else 'Caixa ' || lpad(a.k2::text, 2, '0') end
                    || ' · ' || lg.codigo || ' - ' || lg.nome`,
        ordem: sql`lpad(lg.codigo::text, 6, '0') || lpad(a.k2::text, 3, '0')`,
      };
    case 'forma_pagamento':
      return {
        bruta: [sql`pv.forma_pagamento_id`],
        junta: sql`join formas_pagamento fp on fp.id = a.k1`,
        chave: sql`fp.id::text`,
        rotulo: sql`fp.descricao`,
        ordem: sql`lower(fn_unaccent(fp.descricao)) || ' ' || fp.id::text`,
      };
  }
}

/** Os grupos já somados em `g` (sem arredondar): a soma pela chave crua e, por fora, o cadastro do grupo. */
function sqlGrupos(sessao: Sessao, f: FiltrosVendasGeralPreparados): SQL {
  const agruparPor = f.agruparPor as Exclude<AgrupamentoVendasGeral, 'nenhum'>;
  const g = grupo(agruparPor, f.corte);
  const onde = sql.join(condicoes(sessao, f), sql` and `);
  const chaves = sql.join(
    g.bruta.map((k, i) => sql`${k} as ${sql.raw(`k${i + 1}`)}`),
    sql`, `,
  );
  const porChave = sql.raw(g.bruta.map((_, i) => String(i + 1)).join(', '));
  let somas: SQL;
  if (agruparPor === 'forma_pagamento') {
    // A venda entra em cada forma que usou, com o valor pago nela; as demais somas não se aplicam. Com a forma
    // filtrada, só ela vira grupo: a venda paga em Dinheiro + PIX daria também o grupo PIX, e o "Ver vendas" dele (que
    // troca a forma da tela pela do grupo) listaria todas as vendas com PIX, não as da linha.
    const soAForma = f.formaPagamentoId ? sql` and pv.forma_pagamento_id = ${f.formaPagamentoId}` : sql``;
    somas = sql`
      select ${chaves}, count(distinct v.id)::int as quantidade, null::numeric as subtotal,
             null::numeric as desconto, null::numeric as acrescimo, sum(pv.valor) as total, null::numeric as custo,
             null::numeric as lucro, null::numeric as base_lucro
        ${DE}
        join pagamentos_venda pv on pv.venda_id = v.id and ${pagamentoDoTipo(f)}${soAForma}
       where ${onde}
       group by ${porChave}`;
  } else {
    const custo = custoVisivel(sessao);
    somas = sql`
      select ${chaves}, count(*)::int as quantidade, sum(v.subtotal_bruto) as subtotal,
             sum(v.desconto_itens + v.desconto_total) as desconto, sum(v.acrescimo_total) as acrescimo,
             sum(v.total) as total, sum(${custo}) as custo, sum(v.total - ${custo}) as lucro,
             sum(v.total) filter (where ${custo} is not null) as base_lucro
        ${DE}
       where ${onde}
       group by ${porChave}`;
  }
  return sql`
    select ${g.chave} as chave, ${g.rotulo} as rotulo, ${g.ordem} as ordem, a.quantidade, a.subtotal, a.desconto,
           a.acrescimo, a.total, a.custo, a.lucro, a.base_lucro
      from (${somas}) a
      ${g.junta}`;
}

/**
 * A visão agrupada: uma linha por grupo, com as somas em texto (2 casas), na ordem pedida. Paginada, traz também o
 * total de grupos (`total_linhas`, a janela sobre todos os grupos, antes do `limit`): a tela não soma tudo de novo só
 * para contar.
 */
function sqlAgrupado(sessao: Sessao, f: FiltrosVendasGeralPreparados, pagina: Pagina): SQL {
  const { coluna, direcao } = ordenacao(f, sessao, ORDEM_GRUPO, 'grupo:asc');
  return sql`
    select g.chave, g.rotulo, g.quantidade, round(g.subtotal, 2)::text as subtotal,
           round(g.desconto, 2)::text as desconto, round(g.acrescimo, 2)::text as acrescimo,
           round(g.total, 2)::text as total, round(g.custo, 2)::text as custo, round(g.lucro, 2)::text as lucro,
           round(g.lucro / nullif(g.base_lucro, 0) * 100, 2)::text as lucro_pct
           ${pagina ? sql`, count(*) over ()::int as total_linhas` : sql``}
      from (${sqlGrupos(sessao, f)}) g
     order by ${coluna} ${direcao} nulls last, g.ordem, g.chave
     ${pagina ? sql`limit ${pagina.limite} offset ${pagina.deslocamento}` : sql``}`;
}

// ---------------------------------------------------------------- O Tipo "Trocas" e o devolvido (F3-B50A; D221)

/**
 * As condições da troca (alias `tr`, `l`, `vo`): as comuns da devolução (`condicoesTrocas`: o período pelo dia da
 * troca, as lojas, o caixa, o operador e o cliente da troca, o vendedor da venda de origem e a hora local da troca) e o
 * produto (a troca com um item dele, ou de um componente vendido pelo combo escolhido), como na venda.
 */
function condicoesTroca(sessao: Sessao, f: FiltrosVendasGeral): SQL[] {
  const c = condicoesTrocas(sessao, f);
  if (f.produtoId)
    c.push(sql`exists (select 1 from itens_troca it left join itens_venda io on io.id = it.item_venda_origem_id
                         where it.troca_id = tr.id and ${produtoDevolvido(f.produtoId)})`);
  return c;
}

/** As somas de cada troca (alias `x`): os itens, o valor devolvido e o custo da entrada (nulo sem `vendas.ver_lucro`). */
const somasTroca = (sessao: Sessao): SQL => sql`cross join lateral (
      select count(*)::int as itens, sum(it.valor_total) as valor,
             ${semLucro(sessao) ? sql`null::numeric` : sql`sum(${CUSTO_DEVOLVIDO})`} as custo
        from itens_troca it where it.troca_id = tr.id) x`;

/** Colunas da ordenação do Tipo "Trocas"; o desempate é sempre a data, a hora e o id. */
const ORDEM_TROCA: Record<string, SQL> = {
  data: DIA_TROCA,
  numero: sql`tr.codigo`,
  loja: sql`l.codigo * 1000 + tr.numero_caixa`,
  cliente: sql`lower(fn_unaccent(coalesce(p.nome, 'Consumidor')))`,
  usuario: sql`lower(fn_unaccent(u.nome))`,
  total: sql`x.valor`,
};

/** O Tipo "Trocas": uma linha por troca que conta, na ordem pedida com o desempate estável (poucas: sem a CTE da página). */
function sqlTrocas(sessao: Sessao, f: FiltrosVendasGeral, pagina: Pagina): SQL {
  const { coluna, direcao } = ordenacao(f, sessao, ORDEM_TROCA, 'data:asc');
  const ordem =
    coluna === ORDEM_TROCA.data
      ? sql`${DIA_TROCA} ${direcao}, tr.ocorrida_em ${direcao}, tr.id`
      : sql`${coluna} ${direcao} nulls last, ${DIA_TROCA}, tr.ocorrida_em, tr.id`;
  return sql`
    select tr.id, tr.codigo, tr.origem, l.id as loja_id, l.codigo as loja_codigo, l.nome as loja_nome, l.treino,
           l.fuso_horario as loja_fuso, tr.numero_caixa, ${CLIENTE_TROCA} as cliente_id,
           coalesce(p.nome, 'Consumidor') as cliente_nome, tr.venda_origem_id, tr.sem_venda_origem,
           vo.numero_exibicao as venda_origem_numero, ${DIA_TROCA}::text as dia,
           to_char(tr.ocorrida_em at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as ocorrida_em,
           u.nome as operador_nome, tr.resolucao, tr.motivo, x.itens,
           coalesce(x.valor, 0)::numeric(15, 2)::text as valor, round(x.custo, 2)::text as custo, ab.abatido
      ${DE_TROCAS}
      left join pessoas p on p.id = ${CLIENTE_TROCA}
      left join usuarios u on u.id = tr.operador_id
      ${somasTroca(sessao)}
      -- Decisão 287: o que a devolução do ERP abateu do a prazo (a auditoria da gravação, como no lerTrocas).
      left join lateral (
        select au.depois ->> 'valor_a_prazo_abatido' as abatido from auditoria au
         where tr.origem = 'erp' and au.entidade = 'trocas' and au.registro_id = tr.id and au.acao = 'criar'
         order by au.ocorrido_em, au.id
         limit 1) ab on true
     where ${sql.join(condicoesTroca(sessao, f), sql` and `)}
     order by ${ordem}
     ${pagina ? sql`limit ${pagina.limite} offset ${pagina.deslocamento}` : sql``}`;
}

/** Os cards do Tipo "Trocas": as trocas, o valor devolvido e o custo da entrada (com `vendas.ver_lucro`). */
function sqlResumoTrocas(sessao: Sessao, f: FiltrosVendasGeral): SQL {
  return sql`
    select count(*)::int as quantidade, coalesce(sum(x.valor), 0)::numeric(15, 2)::text as total,
           round(coalesce(sum(x.custo), 0), 2)::text as custo
      ${DE_TROCAS}
      ${somasTroca(sessao)}
     where ${sql.join(condicoesTroca(sessao, f), sql` and `)}`;
}

/** O devolvido do período no Tipo "Vendas" (os cards): as trocas e o Σ valor devolvido, com os filtros da troca. */
function sqlDevolvido(sessao: Sessao, f: FiltrosVendasGeral): SQL {
  return sql`
    select count(*)::int as trocas,
           coalesce(sum((select sum(it.valor_total) from itens_troca it where it.troca_id = tr.id)), 0)::numeric(15, 2)::text as devolvido
      ${DE_TROCAS}
     where ${sql.join(condicoesTroca(sessao, f), sql` and `)}`;
}

/** A consulta inteira da visão escolhida (a exportação lê tudo pelo cursor; a tela, a página). */
export function sqlVendasGeral(sessao: Sessao, f: FiltrosVendasGeralPreparados, pagina: Pagina = null): SQL {
  if (f.tipo === 'trocas') return sqlTrocas(sessao, f, pagina);
  return f.agruparPor === 'nenhum' ? sqlAnalitico(sessao, f, pagina) : sqlAgrupado(sessao, f, pagina);
}

/** Os cards do período inteiro (não da página), pelas mesmas condições. */
function sqlResumo(sessao: Sessao, f: FiltrosVendasGeral): SQL {
  const custo = custoVisivel(sessao);
  // Sem venda, custo e lucro zerados; com vendas e nenhuma com custo gravado, nulos ("—").
  const somaCusto = (expr: SQL) =>
    sql`case when count(*) > 0 and count(${custo}) = 0 then null else coalesce(sum(${expr}), 0) end`;
  return sql`
    select count(*)::int as quantidade,
           coalesce(sum(v.subtotal_bruto), 0)::numeric(15, 2)::text as subtotal,
           coalesce(sum(v.acrescimo_total), 0)::numeric(15, 2)::text as acrescimos,
           coalesce(sum(v.desconto_itens + v.desconto_total), 0)::numeric(15, 2)::text as descontos,
           coalesce(sum(v.total), 0)::numeric(15, 2)::text as total,
           round(${somaCusto(custo)}, 2)::text as custo,
           round(${somaCusto(sql`v.total - ${custo}`)}, 2)::text as lucro,
           round(sum(v.total - ${custo}) / nullif(sum(v.total) filter (where ${custo} is not null), 0) * 100, 2)::text as lucro_pct,
           round(sum(v.total - ${custo}) / nullif(sum(${custo}), 0) * 100, 2)::text as markup_pct,
           round(sum(v.total) / nullif(count(*), 0), 2)::text as ticket,
           count(*) filter (where v.custo_total is null)::int as sem_custo,
           count(*) filter (where v.custo_total = 0)::int as custo_zero
      ${DE}
     where ${sql.join(condicoes(sessao, f), sql` and `)}`;
}

/** O total de linhas da visão (vendas, grupos ou trocas). */
function sqlContar(sessao: Sessao, f: FiltrosVendasGeralPreparados): SQL {
  if (f.tipo === 'trocas')
    return sql`select count(*)::int as n ${DE_TROCAS} where ${sql.join(condicoesTroca(sessao, f), sql` and `)}`;
  if (f.agruparPor === 'nenhum')
    return sql`select count(*)::int as n ${DE} where ${sql.join(condicoes(sessao, f), sql` and `)}`;
  return sql`select count(*)::int as n from (${sqlGrupos(sessao, f)}) g`;
}

interface LinhaBancoVenda {
  id: string;
  numero_exibicao: string;
  loja_id: string;
  loja_codigo: number;
  loja_nome: string;
  treino: boolean;
  loja_fuso: string;
  numero_caixa: number;
  cliente_id: string | null;
  cliente_nome: string;
  dia: string;
  finalizada_em: string | null;
  operador_nome: string | null;
  vendedor_nome: string | null;
  qtd_itens: number;
  subtotal: string;
  desconto: string;
  acrescimo: string;
  total: string;
  custo: string | null;
  lucro: string | null;
  lucro_pct: string | null;
  formas: string;
  cancelada_em: string | null;
  motivo_cancelamento: string | null;
  [k: string]: unknown;
}

interface LinhaBancoGrupo {
  chave: string;
  rotulo: string;
  quantidade: number;
  subtotal: string | null;
  desconto: string | null;
  acrescimo: string | null;
  total: string;
  custo: string | null;
  lucro: string | null;
  lucro_pct: string | null;
  /** Só na página da tela: o total de grupos (a janela antes do `limit`). */
  total_linhas?: number;
  [k: string]: unknown;
}

interface LinhaBancoTroca {
  id: string;
  codigo: number | string;
  origem: 'pdv' | 'erp';
  loja_id: string;
  loja_codigo: number;
  loja_nome: string;
  treino: boolean;
  loja_fuso: string;
  numero_caixa: number;
  cliente_id: string | null;
  cliente_nome: string;
  /** `trocas.venda_origem_id`: a venda citada, mesmo a que ainda não chegou (o número, do `vo`, fica nulo). */
  venda_origem_id: string | null;
  sem_venda_origem: boolean;
  venda_origem_numero: string | null;
  dia: string;
  ocorrida_em: string;
  operador_nome: string | null;
  resolucao: 'vale_troca' | 'troca_imediata' | 'dinheiro';
  motivo: string;
  itens: number;
  valor: string;
  custo: string | null;
  abatido: string | null;
  [k: string]: unknown;
}

type LinhaBanco = LinhaBancoVenda | LinhaBancoGrupo | LinhaBancoTroca;

const linhaTroca = (r: LinhaBancoTroca): LinhaTrocaVendaGeral => ({
  id: r.id,
  codigo: Number(r.codigo),
  origem: r.origem,
  lojaId: r.loja_id,
  lojaCodigo: Number(r.loja_codigo),
  lojaNome: r.loja_nome,
  lojaTreino: r.treino,
  lojaFuso: r.loja_fuso,
  numeroCaixa: Number(r.numero_caixa),
  clienteId: r.cliente_id,
  clienteNome: r.cliente_nome,
  vendaOrigemId: r.venda_origem_id,
  vendaOrigemNumero: r.venda_origem_numero,
  semVendaOrigem: r.sem_venda_origem,
  diaOperacional: r.dia,
  ocorridaEm: r.ocorrida_em,
  operadorNome: r.operador_nome,
  resolucao: r.resolucao,
  motivo: r.motivo,
  itens: Number(r.itens),
  valorDevolvido: r.valor,
  valorAPrazoAbatido: r.abatido ?? null,
  custo: r.custo,
});

const linhaVenda = (r: LinhaBancoVenda): LinhaVendaGeral => ({
  id: r.id,
  numeroExibicao: r.numero_exibicao,
  lojaId: r.loja_id,
  lojaCodigo: Number(r.loja_codigo),
  lojaNome: r.loja_nome,
  lojaTreino: r.treino,
  lojaFuso: r.loja_fuso,
  numeroCaixa: Number(r.numero_caixa),
  clienteId: r.cliente_id,
  clienteNome: r.cliente_nome,
  diaOperacional: r.dia,
  finalizadaEm: r.finalizada_em,
  operadorNome: r.operador_nome,
  vendedorNome: r.vendedor_nome,
  itens: Number(r.qtd_itens),
  subtotal: r.subtotal,
  desconto: r.desconto,
  acrescimo: r.acrescimo,
  total: r.total,
  custo: r.custo,
  lucro: r.lucro,
  lucroPct: r.lucro_pct,
  formas: r.formas,
  canceladaEm: r.cancelada_em,
  motivoCancelamento: r.motivo_cancelamento,
});

/**
 * Os filtros que o "Ver vendas" acrescenta aos da tela para listar as vendas do grupo (com `agruparPor=nenhum`). A
 * soma das vendas listadas é a da linha do grupo (no agrupado por forma, o total da lista é o da venda inteira).
 */
export function filtrosDoGrupo(
  agruparPor: Exclude<AgrupamentoVendasGeral, 'nenhum'>,
  chave: string,
): Record<string, string> {
  switch (agruparPor) {
    case 'cliente':
      return chave ? { clienteId: chave } : { semCliente: 'true' };
    case 'vendedor':
      return chave ? { vendedorId: chave } : { semVendedor: 'true' };
    case 'data':
      return { dataInicial: chave, dataFinal: chave };
    case 'hora':
      return { hora: chave };
    case 'loja':
      return { lojaIds: chave };
    case 'caixa': {
      const [lojaId, numero] = chave.split(':') as [string, string];
      return { lojaIds: lojaId, numeroCaixa: numero };
    }
    case 'forma_pagamento':
      return { formaPagamentoId: chave };
  }
}

const linhaGrupo = (
  r: LinhaBancoGrupo,
  agruparPor: Exclude<AgrupamentoVendasGeral, 'nenhum'>,
): LinhaGrupoVendaGeral => ({
  chave: r.chave,
  rotulo: r.rotulo,
  quantidade: Number(r.quantidade),
  subtotal: r.subtotal,
  desconto: r.desconto,
  acrescimo: r.acrescimo,
  total: r.total,
  custo: r.custo,
  lucro: r.lucro,
  lucroPct: r.lucro_pct,
  filtros: filtrosDoGrupo(agruparPor, r.chave),
});

/** Os nomes do cliente e do produto filtrados (para o seletor reaberto pelo link). */
async function referencias(
  db: DbEmpresa,
  f: FiltrosVendasGeral,
): Promise<RespostaVendasGeral['referencias']> {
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

/** A página da tela, o total de linhas e os cards do período inteiro. */
export async function paginaVendasGeral(
  db: DbEmpresa,
  sessao: Sessao,
  q: ConsultaVendasGeral,
): Promise<RespostaVendasGeral> {
  const f = await prepararVendasGeral(db, sessao, q);
  const pagina = { limite: q.tamanho, deslocamento: (q.pagina - 1) * q.tamanho };
  if (f.tipo === 'trocas') return paginaTrocas(db, sessao, f, q, pagina);
  // Em sequência: a consulta tem uma conexão só, e o `pg` deixa de aceitar consultas paralelas no mesmo cliente.
  const { rows } = await db.execute<LinhaBanco>(sqlVendasGeral(sessao, f, pagina));
  // O agrupado traz o total de grupos na própria página (`total_linhas`); a visão por venda e a página além do fim
  // (sem linhas, sem a janela) contam à parte.
  const total =
    f.agruparPor !== 'nenhum' && (rows.length || pagina.deslocamento === 0)
      ? Number((rows[0] as LinhaBancoGrupo | undefined)?.total_linhas ?? 0)
      : Number((await db.execute<{ n: number }>(sqlContar(sessao, f))).rows[0]!.n);
  const { rows: resumo } = await db.execute<Record<string, string | number | null>>(sqlResumo(sessao, f));
  // O devolvido do período só no Tipo "Vendas" e sem a forma de pagamento (a troca não tem forma).
  const devolvido =
    f.tipo === 'vendas' && !f.formaPagamentoId
      ? (await db.execute<{ trocas: number; devolvido: string }>(sqlDevolvido(sessao, f))).rows[0]!
      : null;
  const refs = await referencias(db, f);
  const r = resumo[0]!;
  const lucro = !semLucro(sessao);
  const tipo = f.tipo as Exclude<typeof f.tipo, 'trocas'>;
  const base = {
    tipo,
    total,
    pagina: q.pagina,
    tamanho: q.tamanho,
    referencias: refs,
    resumo: {
      quantidade: Number(r.quantidade),
      subtotal: r.subtotal as string,
      acrescimos: r.acrescimos as string,
      descontos: r.descontos as string,
      total: r.total as string,
      custo: lucro ? (r.custo as string | null) : null,
      lucro: lucro ? (r.lucro as string | null) : null,
      lucroPct: lucro ? (r.lucro_pct as string | null) : null,
      markupPct: lucro ? (r.markup_pct as string | null) : null,
      ticketMedio: r.ticket as string | null,
      semCusto: lucro ? Number(r.sem_custo) : null,
      custoZero: lucro ? Number(r.custo_zero) : null,
      devolvido: devolvido?.devolvido ?? null,
      trocas: devolvido ? Number(devolvido.trocas) : null,
      liquido: devolvido ? decTexto(dec(r.total as string).minus(dec(devolvido.devolvido)), 2) : null,
    } satisfies ResumoVendasGeral,
  };
  if (f.agruparPor === 'nenhum')
    return { ...base, agruparPor: 'nenhum', itens: (rows as LinhaBancoVenda[]).map(linhaVenda) };
  const agruparPor = f.agruparPor;
  return {
    ...base,
    agruparPor,
    itens: (rows as LinhaBancoGrupo[]).map((g) => linhaGrupo(g, agruparPor)),
  };
}

/** A página do Tipo "Trocas", o total de trocas e os cards (as trocas, o devolvido e o custo da entrada). */
async function paginaTrocas(
  db: DbEmpresa,
  sessao: Sessao,
  f: FiltrosVendasGeralPreparados,
  q: ConsultaVendasGeral,
  pagina: { limite: number; deslocamento: number },
): Promise<RespostaVendasGeral> {
  const { rows } = await db.execute<LinhaBancoTroca>(sqlTrocas(sessao, f, pagina));
  const total = Number((await db.execute<{ n: number }>(sqlContar(sessao, f))).rows[0]!.n);
  const r = (
    await db.execute<{ quantidade: number; total: string; custo: string }>(sqlResumoTrocas(sessao, f))
  ).rows[0]!;
  const lucro = !semLucro(sessao);
  return {
    tipo: 'trocas',
    agruparPor: 'nenhum',
    total,
    pagina: q.pagina,
    tamanho: q.tamanho,
    referencias: await referencias(db, f),
    resumo: {
      quantidade: Number(r.quantidade),
      subtotal: '0.00',
      acrescimos: '0.00',
      descontos: '0.00',
      total: r.total,
      custo: lucro ? r.custo : null,
      lucro: null,
      lucroPct: null,
      markupPct: null,
      ticketMedio: null,
      semCusto: null,
      custoZero: null,
      devolvido: null,
      trocas: null,
      liquido: null,
    },
    itens: rows.map(linhaTroca),
  };
}

const numero = (v: unknown) => (v === null || v === undefined ? null : Number(v));
/**
 * A coluna Caixa do arquivo (F3-B57): o caixa 0 (a venda feita no ERP) sai como "ERP"; o do PDV continua número, para
 * a planilha ordenar e filtrar como antes (a tela usa o `rotuloCaixaVenda` do shared).
 */
const caixaDoArquivo = (v: unknown): number | string => (Number(v) === 0 ? 'ERP' : Number(v));
/** O instante na hora de parede do fuso da loja (a exportação mostra a hora de Brasília; `naHoraDoFuso`). */
const instante = (v: unknown, fuso: string) => (v ? naHoraDoFuso(new Date(v as string), fuso) : null);

/** As colunas do arquivo na visão por venda: as da tela, com o custo e o lucro marcados (`vendas.ver_lucro`). */
function colunasAnalitico(f: FiltrosVendasGeral): ColunaVenda<LinhaBancoVenda>[] {
  const colunas: ColunaVenda<LinhaBancoVenda>[] = [
    { rotulo: 'Loja', valor: (r) => `${r.loja_codigo} - ${r.loja_nome}`, largura: 24 },
    { rotulo: 'Caixa', valor: (r) => caixaDoArquivo(r.numero_caixa) },
    { rotulo: 'Venda', valor: (r) => r.numero_exibicao, largura: 18 },
    { rotulo: 'Cliente', valor: (r) => r.cliente_nome, largura: 30 },
    { rotulo: 'Dia operacional', valor: (r) => r.dia },
    { rotulo: 'Data/hora', valor: (r) => instante(r.finalizada_em, r.loja_fuso) },
    { rotulo: 'Usuário', valor: (r) => r.operador_nome },
    { rotulo: 'Vendedor', valor: (r) => r.vendedor_nome },
    { rotulo: 'Itens', valor: (r) => Number(r.qtd_itens) },
    { rotulo: 'SubTotal', valor: (r) => numero(r.subtotal) },
    { rotulo: 'Desconto', valor: (r) => numero(r.desconto) },
    { rotulo: 'Acréscimo', valor: (r) => numero(r.acrescimo) },
    { rotulo: 'Custo', valor: (r) => numero(r.custo), lucro: true },
    { rotulo: 'Total', valor: (r) => numero(r.total) },
    { rotulo: 'Lucro R$', valor: (r) => numero(r.lucro), lucro: true },
    { rotulo: 'Lucro %', valor: (r) => numero(r.lucro_pct), lucro: true },
    { rotulo: 'Formas de pagamento', valor: (r) => r.formas, largura: 30 },
  ];
  if (f.tipo === 'canceladas')
    colunas.push(
      { rotulo: 'Cancelada em', valor: (r) => instante(r.cancelada_em, r.loja_fuso) },
      { rotulo: 'Motivo do cancelamento', valor: (r) => r.motivo_cancelamento, largura: 40 },
    );
  return colunas;
}

/** As colunas do arquivo no Tipo "Trocas" (F3-B50A): as da tela, com o custo da entrada marcado (`vendas.ver_lucro`). */
const COLUNAS_TROCAS: ColunaVenda<LinhaBancoTroca>[] = [
  { rotulo: 'Loja', valor: (r) => `${r.loja_codigo} - ${r.loja_nome}`, largura: 24 },
  { rotulo: 'Caixa', valor: (r) => caixaDoArquivo(r.numero_caixa) },
  { rotulo: 'Troca', valor: (r) => Number(r.codigo) },
  { rotulo: 'Origem', valor: (r) => (r.origem === 'erp' ? 'ERP' : 'Caixa') },
  { rotulo: 'Cliente', valor: (r) => r.cliente_nome, largura: 30 },
  { rotulo: 'Dia operacional', valor: (r) => r.dia },
  { rotulo: 'Data/hora', valor: (r) => instante(r.ocorrida_em, r.loja_fuso) },
  { rotulo: 'Usuário', valor: (r) => r.operador_nome },
  {
    rotulo: 'Venda de origem',
    valor: (r) =>
      textoVendaOrigemTroca({ semVendaOrigem: r.sem_venda_origem, vendaOrigemNumero: r.venda_origem_numero }),
    largura: 28,
  },
  {
    rotulo: 'Resolução',
    valor: (r) =>
      textoResolucaoTroca({ resolucao: r.resolucao, valorDevolvido: r.valor, valorAPrazoAbatido: r.abatido }),
    largura: 20,
  },
  { rotulo: 'Motivo', valor: (r) => r.motivo, largura: 30 },
  { rotulo: 'Itens', valor: (r) => Number(r.itens) },
  { rotulo: 'Custo da entrada', valor: (r) => numero(r.custo), lucro: true },
  { rotulo: 'Valor devolvido', valor: (r) => numero(r.valor) },
];

/** As colunas do arquivo na visão agrupada. */
function colunasAgrupado(f: FiltrosVendasGeral): ColunaVenda<LinhaBancoGrupo>[] {
  const agruparPor = f.agruparPor as Exclude<AgrupamentoVendasGeral, 'nenhum'>;
  const rotulos: Record<typeof agruparPor, string> = {
    cliente: 'Cliente',
    data: 'Data (dia operacional)',
    hora: 'Hora',
    loja: 'Loja',
    caixa: 'Caixa',
    vendedor: 'Vendedor',
    forma_pagamento: 'Forma de pagamento',
  };
  return [
    { rotulo: rotulos[agruparPor], valor: (r) => r.rotulo, largura: 30 },
    { rotulo: 'Qtd vendas', valor: (r) => Number(r.quantidade) },
    { rotulo: 'SubTotal', valor: (r) => numero(r.subtotal) },
    { rotulo: 'Desconto', valor: (r) => numero(r.desconto) },
    { rotulo: 'Acréscimo', valor: (r) => numero(r.acrescimo) },
    { rotulo: 'Custo', valor: (r) => numero(r.custo), lucro: true },
    {
      rotulo: agruparPor === 'forma_pagamento' ? 'Total pago na forma' : 'Total',
      valor: (r) => numero(r.total),
    },
    { rotulo: 'Lucro R$', valor: (r) => numero(r.lucro), lucro: true },
    { rotulo: 'Lucro %', valor: (r) => numero(r.lucro_pct), lucro: true },
  ];
}

/**
 * Provedor da exportação (`GET /relatorios/vendas-geral/exportar`, decisão 177): a visão escolhida (por venda ou
 * agrupada), com as colunas de custo e lucro fora sem `vendas.ver_lucro` (`semColunasLucro`, decisão 243) e as lojas,
 * o caixa e a ordenação conferidos de novo na execução da tarefa (`preparar`).
 */
export function provedorVendasGeral(): ProvedorRelatorio<
  FiltrosVendasGeralPreparados,
  LinhaBanco,
  FiltrosVendasGeral
> {
  return {
    chave: RELATORIO_VENDAS_GERAL,
    nomeArquivo: 'Relatorio_Vendas_Geral',
    permissao: 'relatorios.vendas_geral',
    entidade: 'vendas',
    localizacao: LOCALIZACAO_VENDAS_GERAL,
    filtros: filtrosVendasGeralSchema,
    preparar: (db, sessao, f) => prepararVendasGeral(db, sessao, f),
    colunas: (sessao, f) =>
      (f.tipo === 'trocas'
        ? semColunasLucro(COLUNAS_TROCAS, sessao)
        : f.agruparPor === 'nenhum'
          ? semColunasLucro(colunasAnalitico(f), sessao)
          : semColunasLucro(colunasAgrupado(f), sessao)) as ColunaExportacao<LinhaBanco>[],
    consulta: (sessao, f) => sqlVendasGeral(sessao, f),
    contar: async (db, sessao, f) => {
      const { rows } = await db.execute<{ n: number }>(sqlContar(sessao, f));
      return Number(rows[0]!.n);
    },
  };
}
