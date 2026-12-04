/**
 * Peças comuns dos relatórios de venda do PR "Relatórios do dia a dia" (REL-B1; ERP 3.5, 16; MD 3.11; README da API ›
 * decisão 243): cada relatório (Vendas geral, Produtos vendidos, Fechamento de caixa…) é só a sua consulta e a sua
 * tela, com as mesmas regras de venda, dia, loja e lucro em todos.
 *
 * - **Venda que conta** (`VENDA_CONTA`): `finalizada` com o dia operacional gravado. `pedido_pendente`, `rascunho` e
 *   `cancelada` ficam fora (a listagem de Vendas conta as canceladas na quantidade e soma o `pedido_pendente`: a
 *   comparação dos testes usa a `GET /vendas?situacao=finalizada`). **Item que conta** (`ITEM_CONTA`): o não cancelado,
 *   com a quantidade inteira (a `quantidade_devolvida` é do F3-B43). **Pagamento que conta** (`PAGAMENTO_CONTA`): o
 *   aprovado (o estorno do cancelamento fica `estornado`).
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
 */
import { CONFIGURACOES_POR_CHAVE, type FiltroTreino } from '@genesis/shared';
import { sql, type SQL } from 'drizzle-orm';
import type { SessaoErp } from '../auth/auth.service.js';
import { erroCampo } from '../comum/cadastro.js';
import { ErroApi } from '../comum/erros.js';
import type { ColunaExportacao } from '../comum/exportacao.js';
import { lerConfiguracao } from '../configuracoes/valores.js';
import type { DbEmpresa } from '../tenancy/tenancy.js';
import { intervaloDia, lojaVisivel } from '../vendas/consultas.js';

/** Venda que conta nos relatórios (alias `v` = `vendas`). */
export const VENDA_CONTA = sql`(v.status = 'finalizada' and v.dia_operacional is not null)`;
/** Item que conta (alias `i` = `itens_venda`): o não cancelado, com a quantidade inteira. */
export const ITEM_CONTA = sql`(not i.cancelado)`;
/** Pagamento que conta (alias `pv` = `pagamentos_venda`): o aprovado. */
export const PAGAMENTO_CONTA = sql`(pv.status = 'aprovado')`;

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
