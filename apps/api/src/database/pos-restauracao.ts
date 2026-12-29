/**
 * Banco da nuvem restaurado de um backup (Fase 3, F3-B71; SYNC 6.3, 22.5; README da API › decisão 295). O backup volta
 * a `seq_versao` e as linhas a um ponto anterior ao que os caixas já puxaram: o teto da nuvem fica abaixo do cursor do
 * caixa, e a linha local com `versao` maior que a da nuvem nunca seria trocada (o espelho só aceita `versao` maior).
 * O `db:pos-restauracao`, com a API parada e a role dona, acerta a empresa nesta ordem:
 *
 * 1. `seq_versao` para o maior entre o valor dela e os cursores de `terminais.cursor_pull` (só dos terminais `ativo`/
 *    `desativando` e só os plausíveis, até o valor dela mais o salto), mais `SALTO_SEQ_VERSAO`; recusa antes de mudar
 *    qualquer coisa se o resultado passar de `TETO_SEQ_VERSAO`;
 * 2. o **toque** em todas as linhas das tabelas que descem (`TABELAS_DOS_FLUXOS`), em lotes de `LINHAS_POR_LOTE` por
 *    transação com `genesis.forcar_versao` (migração 0008): cada linha ganha `versao` acima de qualquer uma que um caixa
 *    guarde, e o PDV instalado (0.13.0 em diante) a aceita sem atualização. Em `vales` e `vendas_status_pdv` só as da
 *    janela de 90 dias (D90): o toque muda o `atualizado_em`, e a linha antiga voltaria a descer;
 * 3. `numeracoes` de venda e vale de cada caixa = o maior entre o valor restaurado, o maior número gravado nos
 *    documentos e o último informado pelos terminais, este dentro da margem da decisão 212 (o heartbeat e o push
 *    seguintes completam o que o backup perdeu);
 * 4. `ressincronizar` a todos os terminais `ativo`/`desativando`, que também limpa a marca de erro do caixa.
 *
 * Repetir é seguro: só salta a sequência e toca de novo. O resultado são contagens, nunca linhas. Antes de cada passo
 * (e de cada tabela do toque) `antesDoPasso` pode recusar: a CLI confere ali, de novo, que a API não se conectou
 * (`exigirApiParada`).
 */
import { sql, type SQL } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type pg from 'pg';
import { nomeRoleAplicacao } from './roles-empresa.js';
import { enfileirarComandos } from '../sync/comandos.js';
import { statusVendaNaJanela, TABELAS_DOS_FLUXOS, valeNaJanela } from '../sync/fluxos.js';
import { INICIO_FAIXA_RENUMERACAO } from '../sync/handlers/vendas.js';
import { dentroDaMargem, margemNumeracaoCaixa } from '../sync/numeracao.js';

/**
 * Quanto a `seq_versao` salta acima do maior valor conhecido: o caixa pode ter puxado versões que o backup não tem e
 * que nenhum cursor restaurado mostra (o heartbeat da hora do backup). Um bilhão cobre décadas de escrita entre o
 * backup e o desastre; o `bigint` aguenta bilhões de saltos.
 */
export const SALTO_SEQ_VERSAO = 1_000_000_000;

/**
 * O maior valor a que o salto pode levar a `seq_versao`: a API lê `versao`, o teto e o cursor como `number` do JS (e o
 * zod do `desde` só aceita inteiro seguro), e acima de 2^53 dois vizinhos viram o mesmo. A folga (mil saltos) deixa
 * escrita para décadas acima do resultado.
 */
export const TETO_SEQ_VERSAO = Number.MAX_SAFE_INTEGER - 1_000 * SALTO_SEQ_VERSAO;

/** Linhas tocadas por transação: a trava de ordenação (7300001) fica presa pouco tempo e o WAL não incha. */
export const LINHAS_POR_LOTE = 500;

/**
 * Tabelas que descem com janela por tempo (D90): só as linhas dentro dela são tocadas. O predicado é o mesmo do fluxo
 * (exportado de `fluxos.ts`, alias `t`), sem a parte do terminal.
 */
const JANELAS: Readonly<Record<string, () => SQL>> = {
  vales: valeNaJanela,
  vendas_status_pdv: statusVendaNaJanela,
};

export interface ResultadoPosRestauracao {
  seqAntes: number;
  seqDepois: number;
  maiorCursor: number;
  /** Cursores de terminais ativos acima do plausível (a sequência restaurada mais o salto), ignorados. */
  cursoresIgnorados: number;
  /** Linhas tocadas por tabela (só as que têm alguma). */
  tocadas: Record<string, number>;
  totalTocadas: number;
  lotes: number;
  /** Numerações de venda e vale avançadas (inclusive as criadas). */
  numeracoesAvancadas: number;
  /** Números informados pelos terminais acima da margem, ignorados (o push e o heartbeat seguintes acertam). */
  informadosForaDaMargem: number;
  terminaisRessincronizados: number;
}

const ident = (nome: string) => `"${nome.replace(/"/g, '""')}"`;

/**
 * A API precisa estar parada: uma escrita dela no meio do toque teria `versao` abaixo do salto e um heartbeat poderia
 * gravar um cursor acima do teto. Recusa com a role de runtime da empresa conectada ao banco. **Não prova a API
 * parada**: ela não mantém conexão fixa com o banco da empresa (o pool fecha as ociosas em até 30 s), e a API no ar
 * sem tráfego passa por aqui; a trava de verdade é o `implantar.sh tarefa pos-restauracao`, que recusa com o container
 * `genesis-api` rodando. Esta conferência pega a API que está atendendo, e a CLI a repete antes de cada passo.
 */
export async function conferirApiParada(cliente: pg.Client, nomeBanco: string): Promise<string | null> {
  const { rows } = await cliente.query<{ n: number }>(
    `select count(*)::int as n from pg_stat_activity
      where datname = current_database() and pid <> pg_backend_pid() and usename = $1`,
    [nomeRoleAplicacao(nomeBanco)],
  );
  const n = rows[0]?.n ?? 0;
  return n
    ? `a API ainda está conectada ao banco (${n} conexão(ões) da role de runtime): pare a API antes ` +
        '(docker stop genesis-api) e rode de novo'
    : null;
}

/** Colunas da chave primária da tabela, na ordem da chave, com o tipo para os parâmetros. */
async function chavePrimaria(
  cliente: pg.Client,
  tabela: string,
): Promise<{ coluna: string; tipo: string }[]> {
  const { rows } = await cliente.query<{ coluna: string; tipo: string }>(
    `select a.attname as coluna, format_type(a.atttypid, a.atttypmod) as tipo
       from pg_index i
       join unnest(i.indkey) with ordinality as k(attnum, ordem) on true
       join pg_attribute a on a.attrelid = i.indrelid and a.attnum = k.attnum
      where i.indrelid = to_regclass($1) and i.indisprimary
      order by k.ordem`,
    [`public.${tabela}`],
  );
  if (!rows.length) throw new Error(`a tabela ${tabela} não tem chave primária (ou não existe)`);
  return rows;
}

/** `conferirApiParada` em forma de erro (o `antesDoPasso` da CLI). */
export async function exigirApiParada(cliente: pg.Client, nomeBanco: string): Promise<void> {
  const impedimento = await conferirApiParada(cliente, nomeBanco);
  if (impedimento) throw new Error(impedimento);
}

/**
 * Passo 1: a sequência acima do maior entre ela e os cursores informados. Só contam os terminais que ainda falam com a
 * nuvem (o revogado e o excluído não puxam mais) e só o cursor plausível: o caixa informa o cursor no heartbeat sem
 * limite de cima no contrato, e um valor absurdo (terminal com defeito ou adulterado) levaria a sequência da empresa
 * inteira para além de 2^53. Um cursor legítimo não passa do valor real da sequência na hora do desastre, e o salto
 * cobre isso. Recusa sem mudar nada se o resultado passar de `TETO_SEQ_VERSAO`. Devolve o antes, o depois e o cursor.
 */
async function saltarSeqVersao(
  cliente: pg.Client,
): Promise<{ seqAntes: number; seqDepois: number; maiorCursor: number; cursoresIgnorados: number }> {
  const { rows } = await cliente.query<{ antes: string; cursor: string; ignorados: number; alvo: string }>(
    `with base as (select last_value as antes from seq_versao),
          cursores as (
            select c.value::bigint as v
              from terminais t, jsonb_each_text(t.cursor_pull) c
             where t.status in ('ativo', 'desativando') and t.excluido_em is null
               and jsonb_typeof(t.cursor_pull) = 'object' and c.value ~ '^[0-9]{1,18}$')
     select antes::text,
            coalesce((select max(v) from cursores where v <= antes + $1::bigint), 0)::text as cursor,
            (select count(*)::int from cursores where v > antes + $1::bigint) as ignorados,
            (greatest(antes, coalesce((select max(v) from cursores where v <= antes + $1::bigint), 0))
              + $1::bigint)::text as alvo
       from base`,
    [SALTO_SEQ_VERSAO],
  );
  const r = rows[0]!;
  if (BigInt(r.alvo) > BigInt(TETO_SEQ_VERSAO)) {
    throw new Error(
      `a seq_versao iria a ${r.alvo}, acima do maior valor seguro (${TETO_SEQ_VERSAO}); nada foi feito: ` +
        'chame a sessão antes de mexer',
    );
  }
  const { rows: depois } = await cliente.query<{ depois: string }>(
    `select setval('seq_versao', $1::bigint)::text as depois`,
    [r.alvo],
  );
  return {
    seqAntes: Number(r.antes),
    maiorCursor: Number(r.cursor),
    cursoresIgnorados: r.ignorados,
    seqDepois: Number(depois[0]!.depois),
  };
}

/**
 * Passo 2 numa tabela: lotes pela chave primária (keyset, sem `ctid`), cada um na própria transação com o toque.
 * Devolve as linhas tocadas e os lotes.
 */
async function tocarTabela(
  cliente: pg.Client,
  tabela: string,
  porLote: number,
): Promise<{ tocadas: number; lotes: number }> {
  const db = drizzle(cliente);
  const chave = await chavePrimaria(cliente, tabela);
  const colunas = chave.map((c) => `t.${ident(c.coluna)}`).join(', ');
  const janela = JANELAS[tabela];
  let ultima: string[] | null = null;
  let tocadas = 0;
  let lotes = 0;
  for (;;) {
    const depois: SQL = ultima
      ? sql`(${sql.raw(colunas)}) > (${sql.join(
          ultima.map((v, i) => sql`${v}::${sql.raw(chave[i]!.tipo)}`),
          sql`, `,
        )})`
      : sql`true`;
    const r = await db.transaction(async (tx) => {
      await tx.execute(sql`select fn_trava_versao()`);
      const { rows } = await tx.execute<Record<string, string>>(sql`
        select ${sql.raw(chave.map((c, i) => `t.${ident(c.coluna)}::text as k${i}`).join(', '))}
          from ${sql.raw(ident(tabela))} t
         where ${depois}${janela ? sql` and (${janela()})` : sql``}
         order by ${sql.raw(colunas)}
         limit ${porLote}`);
      if (!rows.length) return null;
      await tx.execute(sql`select set_config('genesis.forcar_versao', 'on', true)`);
      const lote = sql.join(
        chave.map((c, i) => sql`${sql.param(rows.map((l) => l[`k${i}`]!))}::${sql.raw(c.tipo)}[]`),
        sql`, `,
      );
      const atualizadas = await tx.execute(sql`
        update ${sql.raw(ident(tabela))} t set atualizado_em = now()
         where (${sql.raw(colunas)}) in (select * from unnest(${lote}))`);
      await tx.execute(sql`select set_config('genesis.forcar_versao', 'off', true)`);
      const fim = rows[rows.length - 1]!;
      return {
        n: atualizadas.rowCount ?? 0,
        ultima: chave.map((_, i) => fim[`k${i}`]!),
        cheio: rows.length === porLote,
      };
    });
    if (!r) break;
    tocadas += r.n;
    lotes++;
    ultima = r.ultima;
    if (!r.cheio) break;
  }
  return { tocadas, lotes };
}

interface LinhaNumeracao {
  caixa_id: string;
  loja_id: string;
  sistema: boolean;
  tipo: 'venda' | 'vale';
  restaurado: string | null;
  documentos: string | null;
  informados: string[];
}

/**
 * Passo 3: por caixa e tipo, o maior entre o contador restaurado, o maior número nos documentos (a venda fora da faixa
 * de renumeração, T27; o sequencial do código do vale, MD 3.13.2) e o maior informado pelos terminais do caixa dentro
 * da margem acima dos outros dois (cada terminal por si). Só sobe (o `where` do upsert); a linha que falta nasce com o dono do caixa.
 */
async function acertarNumeracoes(cliente: pg.Client): Promise<{ avancadas: number; foraDaMargem: number }> {
  const { rows } = await cliente.query<LinhaNumeracao>(
    `select c.id as caixa_id, c.loja_id, c.sistema, x.tipo,
            (select max(n.ultimo_numero)::text from numeracoes n
              where n.tipo = x.tipo and n.caixa_id = c.id and n.excluido_em is null) as restaurado,
            case x.tipo
              when 'venda' then (select max(v.numero)::text from vendas v
                                  where v.loja_id = c.loja_id and v.numero_caixa = c.numero and v.numero <= $1)
              else (select max(substr(va.codigo, 7, 7)::bigint)::text from vales va
                     where va.loja_emissao_id = c.loja_id and va.codigo ~ '^VC[0-9]{12}$'
                       and substr(va.codigo, 5, 2)::int = c.numero)
            end as documentos,
            array(select (case x.tipo when 'venda' then t.venda_ultimo_numero else t.vale_ultimo_numero end)::text
                    from terminais t
                   where t.caixa_id = c.id and t.excluido_em is null
                     and case x.tipo when 'venda' then t.venda_ultimo_numero else t.vale_ultimo_numero end > 0)
              as informados
       from caixas c cross join (values ('venda'), ('vale')) as x(tipo)
      where c.excluido_em is null
      order by c.loja_id, c.numero, x.tipo`,
    [INICIO_FAIXA_RENUMERACAO],
  );
  const margem = margemNumeracaoCaixa();
  let avancadas = 0;
  let foraDaMargem = 0;
  for (const l of rows) {
    const restaurado = Number(l.restaurado ?? 0);
    const conhecido = Math.max(restaurado, Number(l.documentos ?? 0));
    // Cada terminal conferido por si: um número absurdo de um (revogado, adulterado) não esconde o certo de outro.
    let alvo = conhecido;
    for (const informado of l.informados.map(Number)) {
      if (informado <= conhecido) continue;
      if (dentroDaMargem(informado, conhecido, margem)) alvo = Math.max(alvo, informado);
      else foraDaMargem++;
    }
    if (alvo <= restaurado || alvo <= 0) continue;
    const r = await cliente.query(
      `insert into numeracoes (tipo, loja_id, caixa_id, ultimo_numero, dono)
       values ($1, $2, $3, $4, $5)
       on conflict (tipo, loja_id, caixa_id, modelo, serie, ambiente) where excluido_em is null
       do update set ultimo_numero = excluded.ultimo_numero
        where numeracoes.ultimo_numero < excluded.ultimo_numero`,
      [l.tipo, l.loja_id, l.caixa_id, alvo, l.sistema ? 'nuvem' : 'terminal'],
    );
    avancadas += r.rowCount ?? 0;
  }
  return { avancadas, foraDaMargem };
}

/** Passo 4: `ressincronizar` a quem ainda fala com a nuvem (o idempotente não repete o pendente igual). */
async function ressincronizarTerminais(cliente: pg.Client): Promise<number> {
  const db = drizzle(cliente);
  return db.transaction(async (tx) => {
    const { rows } = await tx.execute<{ id: string }>(sql`
      select id from terminais where status in ('ativo', 'desativando') and excluido_em is null order by id`);
    const ids = rows.map((t) => t.id);
    await enfileirarComandos(tx, ids, { tipo: 'ressincronizar', parametros: {} });
    return ids.length;
  });
}

/**
 * Os quatro passos, cada um nas próprias transações: uma falha no meio deixa o que já foi feito (repetir o comando
 * salta e toca de novo, sem estrago). `tabelas` troca a lista dos fluxos (testes). `antesDoPasso` roda antes de cada
 * passo e de cada tabela do toque (`seq_versao`, `toque:<tabela>`, `numeracoes`, `ressincronizar`); o erro dele para
 * o comando ali.
 */
export async function posRestauracao(
  cliente: pg.Client,
  opcoes: {
    porLote?: number;
    tabelas?: readonly string[];
    aoTocar?: (tabela: string, n: number) => void;
    antesDoPasso?: (passo: string) => Promise<void>;
  } = {},
): Promise<ResultadoPosRestauracao> {
  const porLote = opcoes.porLote ?? LINHAS_POR_LOTE;
  const antes = opcoes.antesDoPasso ?? (async () => {});
  await antes('seq_versao');
  const seq = await saltarSeqVersao(cliente);
  const tocadas: Record<string, number> = {};
  let totalTocadas = 0;
  let lotes = 0;
  for (const tabela of [...(opcoes.tabelas ?? TABELAS_DOS_FLUXOS)].sort()) {
    await antes(`toque:${tabela}`);
    const r = await tocarTabela(cliente, tabela, porLote);
    if (r.tocadas) tocadas[tabela] = r.tocadas;
    totalTocadas += r.tocadas;
    lotes += r.lotes;
    opcoes.aoTocar?.(tabela, r.tocadas);
  }
  await antes('numeracoes');
  const numeracoes = await acertarNumeracoes(cliente);
  await antes('ressincronizar');
  const terminaisRessincronizados = await ressincronizarTerminais(cliente);
  return {
    ...seq,
    tocadas,
    totalTocadas,
    lotes,
    numeracoesAvancadas: numeracoes.avancadas,
    informadosForaDaMargem: numeracoes.foraDaMargem,
    terminaisRessincronizados,
  };
}
