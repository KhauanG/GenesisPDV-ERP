/**
 * Peças comuns dos relatórios de venda do PR "Relatórios do dia a dia" (REL-B1; ERP 3.5, 16; MD 3.11; README da API ›
 * decisão 243): cada relatório (Vendas geral, Produtos vendidos, Fechamento de caixa…) é só a sua consulta e a sua
 * tela, com as mesmas regras de venda, dia, loja e lucro em todos.
 *
 * - **Venda que conta** (`VENDA_CONTA`): `finalizada` com o dia operacional gravado, sem a baixa interna (abaixo).
 *   `pedido_pendente`, `rascunho` e `cancelada` ficam fora (a listagem de Vendas conta as canceladas na quantidade e
 *   soma o `pedido_pendente`: a comparação dos testes usa a `GET /vendas?situacao=finalizada`). **Item que conta** (`ITEM_CONTA`): o não cancelado,
 *   com a quantidade inteira (a `quantidade_devolvida` é do F3-B43). **Pagamento que conta** (`PAGAMENTO_CONTA`): o
 *   aprovado (o estorno do cancelamento fica `estornado`). Os dois só com a linha viva (`excluido_em is null`).
 * - **A venda do ERP** (caixa 0, `canal = 'erp'`; F3-B57, README da API › decisão 284) conta como a do caixa, pela mesma
 *   `VENDA_CONTA`: o operador é quem lançou no ERP, sem vendedor ela cai em "Sem vendedor", o filtro de caixa aceita o 0
 *   e a coluna Caixa mostra "ERP" (`rotuloCaixa`). Fica fora do Fechamento de caixa, que é por sessão.
 * - **Período** (`periodoVendas`): sempre sobre o `dia_operacional` gravado (D7), que cada loja já grava no próprio fuso
 *   e com o próprio corte; "Todas as lojas" não converte nada.
 * - **Lojas** (`condicoesLojas`): a variante de `condicoesLoja` com uma lista; só monta SQL (alias `l` = `lojas`). Loja
 *   fora das permitidas = 403; inexistente = 422 pelo `garantirLojasExistem`, que lê o banco e roda no `preparar` de
 *   cada provedor (no pedido e de novo na tarefa) e na rota da tela. A loja **excluída** (exclusão lógica) continua
 *   valendo dos dois lados: as vendas dela contam em "Todas as lojas" e escolher só ela mostra o histórico dela.
 * - **Lucro** (`semLucro`, `semColunasLucro`): custo, lucro, lucro % e markup de venda exigem `vendas.ver_lucro` (a 16.15
 *   e o detalhe da venda). Na exportação, as colunas marcadas `lucro: true` saem pelo `semColunasLucro` dentro do
 *   `colunas(sessao, …)` de cada provedor, **sem** mudar a infraestrutura comum (`colunasVisiveis` continua cortando só
 *   o `custo: true` do custo de cadastro, por `produtos.ver_custo`, que estes relatórios não mostram).
 * - **Hora de corte** (`horaDeCorte`): a ordem das horas do agrupado por Hora e da Evolução começa no corte em vigor: o
 *   da loja com **uma** loja escolhida; o da empresa com nenhuma ou várias.
 * - **A devolução** (F3-B50A; D221; README da API › decisão 275): a troca registrada (`TROCA_CONTA`; a cancelada fica
 *   fora) abate no **dia operacional da troca** (`DIA_TROCA`: o da sessão do caixa; na feita no ERP, sem sessão, o de
 *   `ocorrida_em` pelo fuso e pelo corte da loja), em linha própria: o dia da venda original, talvez já fechado e
 *   conferido, **nunca muda**. O valor devolvido = Σ `itens_troca.valor_total` (o líquido pago); a quantidade = a do item
 *   da troca; o custo devolvido = o da **entrada** no estoque (`CUSTO_DEVOLVIDO`, inclusive a da avaria; o produzido e
 *   o complemento não devolvem os insumos, então o custo deles fica inteiro na venda). A loja é a que recebeu a troca
 *   (D94), o caixa e o operador são os da troca, o cliente é o da venda de origem (senão o da troca) e o vendedor, o da
 *   venda de origem (`sqlItensDevolvidos`). A troca de venda já cancelada também conta: o dinheiro ou o vale saiu.
 * - **A baixa interna** (F3-B52b; PDV 16.14; ERP 10.2, 15.4, 16; D102, D232; README da API › decisão 278): a avaria e o
 *   consumo lançados no caixa pela forma `consumo_interno` não são venda. `baixaInterna` é a condição única (a regra do
 *   F3-B51, `classificarBaixaInterna`): a venda tem pagamento que conta e **todos** os que contam (os aprovados; na
 *   cancelada, também os estornados pelo cancelamento) são `consumo_interno` no pagamento **e** no cadastro da forma.
 *   O pagamento guarda o `tipo_forma` da venda, e o do cadastro não muda depois de usado (D238), então o resultado de um
 *   período fechado não muda. Fica fora do `VENDA_CONTA` (e do Tipo "Canceladas" do Vendas geral, do Dashboard, do
 *   resumo da sessão e dos totais da listagem de Vendas); a misturada (com forma comum, ou com o tipo do pagamento
 *   diferente do cadastro) conta como venda, como a nuvem a aplicou (com o alerta). A troca forjada de uma baixa interna
 *   (o caixa não a oferece, F3-B52) continua abatendo a devolução: o dinheiro ou o vale saiu.
 */
import { CONFIGURACOES_POR_CHAVE, type FiltroTreino } from '@genesis/shared';
import { sql, type SQL } from 'drizzle-orm';
import type { SessaoErp } from '../auth/auth.service.js';
import { erroCampo } from '../comum/cadastro.js';
import { ErroApi } from '../comum/erros.js';
import type { ColunaExportacao } from '../comum/exportacao.js';
import { lerConfiguracao } from '../configuracoes/valores.js';
import type { DbEmpresa } from '../tenancy/tenancy.js';
import { diaOperacionalDe, intervaloDia, lojaVisivel } from '../vendas/consultas.js';

/** O `tipo_forma` da baixa interna (o mesmo de `vendas/baixa-interna.ts`). */
const CONSUMO_INTERNO = sql.raw(`'consumo_interno'`);

const contaNaBaixa = (pg: string) =>
  sql`(${sql.raw(pg)}.excluido_em is null
        and (${sql.raw(pg)}.status = 'aprovado' or (${sql.raw(pg)}.status = 'estornado' and va.status = 'cancelada')))`;

/**
 * As vendas de baixa interna (os ids; F3-B52b, a regra do F3-B51): há um pagamento `consumo_interno` que conta e nenhum
 * que conta fora dela, no pagamento ou no cadastro da forma. O pagamento que conta é o aprovado; na venda cancelada,
 * também o estornado (o cancelamento estorna todos). Não cita a venda de fora (a situação vem da própria venda relida,
 * `va`): o conjunto é pequeno (só as vendas com pagamento `consumo_interno`) e serve às duas formas abaixo. Aliases `bi`,
 * `va`, `bo`, `fo` e `bx`.
 */
const VENDAS_BAIXA_INTERNA = sql`select bi.venda_id from pagamentos_venda bi join vendas va on va.id = bi.venda_id
   where bi.tipo_forma = ${CONSUMO_INTERNO} and ${contaNaBaixa('bi')}
     and not exists (select 1 from pagamentos_venda bo join formas_pagamento fo on fo.id = bo.forma_pagamento_id
                      where bo.venda_id = bi.venda_id and ${contaNaBaixa('bo')}
                        and (bo.tipo_forma <> ${CONSUMO_INTERNO} or fo.tipo_forma <> ${CONSUMO_INTERNO}))`;

/**
 * A venda é baixa interna (alias da venda = `venda`, padrão `v`): a condição única da marca na listagem e no detalhe de
 * Vendas, do resumo da sessão de caixa, do cancelamento pelo ERP e da busca da venda para a troca (F3-B52b). Correlata,
 * pelo `uq_pagamentos_venda_sequencia` (`venda_id` na frente): barata venda a venda.
 */
export function baixaInterna(venda = 'v'): SQL {
  return sql`exists (select 1 from (${VENDAS_BAIXA_INTERNA}) bx where bx.venda_id = ${sql.raw(venda)}.id)`;
}

/**
 * A venda não é baixa interna (alias `v`): entra nas somas de venda (`VENDA_CONTA`, o Tipo "Canceladas" do Vendas geral,
 * o Dashboard). O mesmo conjunto, montado **uma vez** por consulta num objeto JSON com os ids das baixas (uma subconsulta
 * sem correlação vira InitPlan) e conferido em cada venda pelo `?` (a busca da chave no objeto). Medido na carga do
 * F3-B52b (README da API › decisão 278): o `not exists` correlato vira um anti join que o Postgres executa com o hash
 * das vendas e solta as linhas num processo só, e o `not in` vira um SubPlan com Gather dentro, que tira o paralelismo
 * da consulta de fora; os dois dobravam o tempo dos Produtos vendidos e da Curva ABC. O InitPlan roda antes do Gather e
 * a consulta continua paralela, no tempo de antes.
 */
export const NAO_BAIXA_INTERNA = sql`not coalesce((select jsonb_object_agg(bx.venda_id::text, true)
                                                     from (${VENDAS_BAIXA_INTERNA}) bx) ? v.id::text, false)`;

/** Venda que conta nos relatórios (alias `v` = `vendas`): a finalizada com o dia gravado, sem a baixa interna. */
export const VENDA_CONTA = sql`(v.status = 'finalizada' and v.dia_operacional is not null and ${NAO_BAIXA_INTERNA})`;
/**
 * Item que conta (alias `i` = `itens_venda`): o não cancelado e vivo, com a quantidade inteira. A venda do ERP
 * (F3-B56/F3-B57) guarda as linhas que o rascunho tirou com `excluido_em` (a posição é reaproveitada, não apagada); a do
 * caixa nunca tem linha excluída.
 */
export const ITEM_CONTA = sql`(not i.cancelado and i.excluido_em is null)`;
/** Pagamento que conta (alias `pv` = `pagamentos_venda`): o aprovado e vivo (a linha tirada do rascunho fica `pendente`). */
export const PAGAMENTO_CONTA = sql`(pv.status = 'aprovado' and pv.excluido_em is null)`;

/** Os filtros de loja comuns (`camposLojasRelatorio` do shared). */
export interface FiltroLojasRelatorio {
  lojaIds?: readonly string[] | undefined;
  treino: FiltroTreino;
}

/**
 * Condições das lojas (alias `l` = `lojas`): só as permitidas ao usuário; as lojas escolhidas valem mesmo sendo de
 * treino (quem escolhe a loja Treino quer ver a loja Treino, como em `condicoesLoja`); sem loja escolhida, `treino`
 * decide (O10: fora por padrão). Alguma loja escolhida fora das permitidas = 403, antes de qualquer leitura. Só monta
 * SQL: a loja inexistente é do `garantirLojasExistem`.
 */
export function condicoesLojas(sessao: Pick<SessaoErp, 'lojas'>, filtro: FiltroLojasRelatorio): SQL[] {
  const c: SQL[] = [];
  const lojaIds = filtro.lojaIds ?? [];
  if (lojaIds.length) {
    // O uuid volta do banco em minúsculas (o shared já normaliza; esta é a defensiva de quem montar fora dele).
    if (sessao.lojas !== null && lojaIds.some((id) => !sessao.lojas!.includes(id.toLowerCase())))
      throw new ErroApi('SEM_PERMISSAO', 'A loja está fora das suas lojas permitidas.', {
        campos: { lojaIds: ['Fora das suas lojas permitidas'] },
      });
    c.push(sql`l.id = any(${`{${lojaIds.join(',')}}`}::uuid[])`);
  } else if (filtro.treino === 'excluir') c.push(sql`not l.treino`);
  else if (filtro.treino === 'somente') c.push(sql`l.treino`);
  const visivel = lojaVisivel(sessao as SessaoErp);
  if (visivel) c.push(visivel);
  return c;
}

/**
 * Confere que as lojas escolhidas existem: 422 no campo `lojaIds` com a primeira que não existe. A loja **excluída**
 * (exclusão lógica, `excluido_em`) existe e tem histórico: vale no filtro, como vale em "Todas as lojas" do
 * `condicoesLojas` e no `lojaId` da listagem de Vendas (relatório de histórico, não retrato do cadastro como o Produtos
 * geral). Chamado no `preparar` de cada provedor (no pedido e de novo na execução da tarefa) e na rota da tela, depois
 * do escopo (`condicoesLojas`, 403), para não dizer a quem não pode ver se uma loja de outro existe.
 */
export async function garantirLojasExistem(
  db: DbEmpresa,
  lojaIds: readonly string[] | undefined,
): Promise<void> {
  if (!lojaIds?.length) return;
  const { rows } = await db.execute<{ id: string }>(
    sql`select id from lojas where id = any(${`{${lojaIds.join(',')}}`}::uuid[])`,
  );
  // O banco devolve o uuid em minúsculas: compara na mesma forma.
  const existentes = new Set(rows.map((r) => r.id.toLowerCase()));
  const faltando = lojaIds.find((id) => !existentes.has(id.toLowerCase()));
  if (faltando) throw erroCampo('lojaIds', `Loja não encontrada (${faltando})`);
}

/**
 * O caixa só com exatamente uma loja (o número se repete entre as lojas): 422. O zod do shared já recusa; esta é a
 * defensiva de quem montar os filtros fora dele.
 */
export function garantirCaixaComUmaLoja(f: {
  lojaIds?: readonly string[] | undefined;
  numeroCaixa?: number | undefined;
}): void {
  if (f.numeroCaixa !== undefined && f.lojaIds?.length !== 1)
    throw erroCampo('numeroCaixa', 'Escolha uma loja só para filtrar pelo caixa');
}

/** O período pelo dia operacional gravado da venda (D7), as pontas incluídas. */
export function periodoVendas(f: { dataInicial: string; dataFinal: string }): SQL[] {
  return intervaloDia(sql`v.dia_operacional`, f.dataInicial, f.dataFinal);
}

/** Sem `vendas.ver_lucro`: o custo, o lucro, o lucro % e o markup de venda saem nulos (e ordenar por eles é 403). */
export const semLucro = (sessao: Pick<SessaoErp, 'permissoes'>): boolean =>
  !sessao.permissoes.has('vendas.ver_lucro');

/**
 * Coluna de exportação de um relatório de venda: `lucro: true` marca o custo, o lucro, o lucro % e o markup da venda,
 * que saem sem `vendas.ver_lucro` (`semColunasLucro`). Não use `custo: true` nelas: esse corta por
 * `produtos.ver_custo`, a permissão do custo de cadastro.
 */
export type ColunaVenda<L> = ColunaExportacao<L> & { lucro?: boolean };

/**
 * Tira as colunas `lucro: true` de quem não tem `vendas.ver_lucro`, no `colunas(sessao, …)` do provedor (a
 * infraestrutura da exportação não muda). Devolve as colunas comuns, sem a marca.
 */
export function semColunasLucro<L>(
  colunas: readonly ColunaVenda<L>[],
  sessao: Pick<SessaoErp, 'permissoes'>,
): ColunaExportacao<L>[] {
  const ocultar = semLucro(sessao);
  return colunas.filter((c) => !(ocultar && c.lucro)).map(({ lucro: _lucro, ...coluna }) => coluna);
}

const HORA_CORTE = 'geral.dia_operacional_hora_corte';

/**
 * A hora de corte do dia operacional em vigor (`HH:MM`, D7; 05:00 de padrão) para a ordem das horas: com **uma** loja
 * escolhida, a dela (loja ?? empresa ?? padrão); com nenhuma ou várias, a da empresa.
 */
export async function horaDeCorte(db: DbEmpresa, lojaIds: readonly string[] | undefined): Promise<string> {
  const valor = await lerConfiguracao<unknown>(db, HORA_CORTE, lojaIds?.length === 1 ? lojaIds[0]! : null);
  const corte = typeof valor === 'string' ? valor : String(CONFIGURACOES_POR_CHAVE.get(HORA_CORTE)?.padrao);
  return /^\d{2}:\d{2}/.test(corte) ? corte.slice(0, 5) : '05:00';
}

/**
 * A posição da hora `hora` (0–23, SQL) no dia operacional que começa em `corte` (`HH:MM`): 0 para a hora do corte, 23
 * para a hora antes dele. Com o corte 06:00, a ordem é 06, 07, …, 23, 00, …, 05.
 */
export function ordemDaHora(hora: SQL, corte: string): SQL {
  const inicio = Number(corte.slice(0, 2));
  if (!Number.isInteger(inicio) || inicio < 0 || inicio > 23)
    throw new Error(`Hora de corte inválida: ${corte}`);
  return sql`((${hora} - ${sql.raw(String(inicio))} + 24) % 24)`;
}

// ---------------------------------------------------------------- A devolução (F3-B50A; D221)

/** Troca que conta (alias `tr` = `trocas`): a registrada; a cancelada fica fora. */
export const TROCA_CONTA = sql`(tr.status = 'registrada')`;

/**
 * O dia operacional da troca (alias `tr` e `l` = a loja da troca): o da sessão do caixa em que foi feita (a troca das
 * 02:30 numa sessão de 10/11 conta em 10/11, como a venda); na feita no ERP, sem sessão, o de `ocorrida_em` pelo fuso
 * e pelo corte da loja (D7).
 */
export const DIA_TROCA = sql`coalesce((select sc.dia_operacional from sessoes_caixa sc where sc.id = tr.sessao_caixa_id),
    ${diaOperacionalDe(sql`tr.ocorrida_em`)})`;

/** A hora local da troca (0–23) no fuso da loja (alias `tr`, `l`), como a `HORA_LOCAL` da venda. */
export const HORA_TROCA = sql`extract(hour from tr.ocorrida_em at time zone l.fuso_horario)::int`;

/** O cliente da troca (alias `vo` = a venda de origem, `tr`): o da venda de origem, senão o da troca. */
export const CLIENTE_TROCA = sql`coalesce(vo.cliente_id, tr.cliente_id)`;

/** A troca com a loja dela e a venda de origem (alias `tr`, `l`, `vo`; a venda de origem pode não ter chegado). */
export const DE_TROCAS = sql`from trocas tr join lojas l on l.id = tr.loja_id left join vendas vo on vo.id = tr.venda_origem_id`;

/**
 * O custo devolvido de um item da troca (alias `it` = `itens_troca`): o da entrada no estoque que a troca lançou
 * (`documento_tipo = 'troca'`, a linha da troca como item; a do vendável, a da avaria e a do vazio do casco), sem os
 * estornos e as compensações. Zero no item que não volta ao estoque (o produzido, o complemento, o produto que não
 * controla estoque e o da venda já cancelada, que o estorno devolveu).
 */
export const CUSTO_DEVOLVIDO = sql`(select coalesce(sum(m.custo_total), 0) from movimentos_estoque m
     where m.documento_tipo = 'troca' and m.documento_id = it.troca_id and m.documento_item_id = it.id
       and m.estorno_de_id is null and m.compensa_movimento_id is null)`;

/** O período pelo dia operacional da troca, as pontas incluídas. */
export function periodoTrocas(f: { dataInicial: string; dataFinal: string }): SQL[] {
  return intervaloDia(DIA_TROCA, f.dataInicial, f.dataFinal);
}

/** Os filtros da devolução que os relatórios de venda têm em comum (o vendedor é o da venda de origem). */
export interface FiltrosDevolucao extends FiltroLojasRelatorio {
  dataInicial: string;
  dataFinal: string;
  numeroCaixa?: number | undefined;
  operadorId?: string | undefined;
  vendedorId?: string | undefined;
  semVendedor?: boolean | undefined;
  clienteId?: string | undefined;
  semCliente?: boolean | undefined;
  hora?: number | undefined;
}

/**
 * As condições da troca (alias `tr`, `l`, `vo`): a que conta, no período pelo dia da troca, nas lojas permitidas (a de
 * treino fora por padrão) e com os filtros que se aplicam a ela: o caixa e o operador da troca, o vendedor da venda de
 * origem (a troca sem venda de origem não tem vendedor), o cliente (`CLIENTE_TROCA`) e a hora local da troca.
 */
export function condicoesTrocas(sessao: Pick<SessaoErp, 'lojas'>, f: FiltrosDevolucao): SQL[] {
  const c: SQL[] = [TROCA_CONTA, ...periodoTrocas(f), ...condicoesLojas(sessao, f)];
  if (f.numeroCaixa !== undefined) c.push(sql`tr.numero_caixa = ${f.numeroCaixa}`);
  if (f.operadorId) c.push(sql`tr.operador_id = ${f.operadorId}`);
  if (f.vendedorId) c.push(sql`vo.vendedor_id = ${f.vendedorId}`);
  if (f.semVendedor) c.push(sql`vo.vendedor_id is null`);
  if (f.clienteId) c.push(sql`${CLIENTE_TROCA} = ${f.clienteId}`);
  if (f.semCliente) c.push(sql`${CLIENTE_TROCA} is null`);
  if (f.hora !== undefined) c.push(sql`${HORA_TROCA} = ${f.hora}`);
  return c;
}

/**
 * Os itens devolvidos que contam, um por linha de `itens_troca` (alias de fora livre): o produto, a quantidade, o valor
 * (`valor_total`, o líquido pago; com `considerarDescontos` falso, quantidade × o preço de tabela do item de origem,
 * como o "Não" dos Produtos vendidos, e o valor pago na troca sem venda de origem), o custo da entrada (só com `custo`;
 * quem chama confere o `vendas.ver_lucro`), o cliente, a troca, a venda de origem, a loja, o dia e o instante da troca.
 * `extras` = condições a mais sobre o item (alias `it`, `io` = o item de origem, `p` = o produto devolvido).
 */
export function sqlItensDevolvidos(
  sessao: Pick<SessaoErp, 'lojas'>,
  f: FiltrosDevolucao,
  extras: SQL[] = [],
  opcoes: { considerarDescontos?: boolean; custo?: boolean } = {},
): SQL {
  const valor =
    opcoes.considerarDescontos === false
      ? sql`coalesce(round(it.quantidade * io.preco_tabela, 2), it.valor_total)`
      : sql`it.valor_total`;
  const custo = opcoes.custo ? CUSTO_DEVOLVIDO : sql`null::numeric`;
  const onde = sql.join([...condicoesTrocas(sessao, f), ...extras], sql` and `);
  return sql`
    select it.id as item_id, it.troca_id, tr.codigo as troca_codigo, it.produto_id, it.quantidade,
           ${valor} as valor, ${custo} as custo, ${CLIENTE_TROCA} as cliente_id, tr.venda_origem_id,
           tr.loja_id, ${DIA_TROCA} as dia, tr.ocorrida_em, it.sequencia, it.item_venda_origem_id
      from itens_troca it
      join trocas tr on tr.id = it.troca_id
      join lojas l on l.id = tr.loja_id
      join produtos p on p.id = it.produto_id
      left join vendas vo on vo.id = tr.venda_origem_id
      left join itens_venda io on io.id = it.item_venda_origem_id
     where ${onde}`;
}

/** O filtro do produto no item devolvido (alias `it`, `io`): o produto, ou o combo pelo componente vendido por ele. */
export const produtoDevolvido = (produtoId: string): SQL =>
  sql`(it.produto_id = ${produtoId} or io.kit_produto_id = ${produtoId})`;
