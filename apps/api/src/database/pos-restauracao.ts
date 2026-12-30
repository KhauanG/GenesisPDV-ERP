/**
 * Banco da nuvem restaurado de um backup (Fase 3, F3-B71; SYNC 6.3, 22.5; README da API › decisão 295). O backup volta
 * a `seq_versao` e as linhas a um ponto anterior ao que os caixas já puxaram: o teto da nuvem fica abaixo do cursor do
 * caixa, e a linha local com `versao` maior que a da nuvem nunca seria trocada (o espelho só aceita `versao` maior).
 * O `db:pos-restauracao`, com a API parada e a role dona, acerta a empresa nesta ordem:
 *
 * 1. `seq_versao` para o maior entre o valor dela, o piso das execuções anteriores (`historico.piso`, gravado no
 *    `genesis_control`, fora do banco restaurado) e os cursores de `terminais.cursor_pull` (só dos terminais `ativo`/
 *    `desativando` e só os plausíveis, até o maior dos outros dois mais o salto), mais `SALTO_SEQ_VERSAO`; recusa antes
 *    de mudar qualquer coisa se o resultado passar de `TETO_SEQ_VERSAO`;
 * 2. o **toque** em todas as linhas das tabelas que descem (`TABELAS_DOS_FLUXOS`), em lotes de `LINHAS_POR_LOTE` por
 *    transação com `genesis.forcar_versao` (migração 0008): cada linha ganha `versao` acima de qualquer uma que um caixa
 *    guarde, e o PDV instalado (0.13.0 em diante) a aceita sem atualização. Em `vales` e `vendas_status_pdv` só as da
 *    janela de 90 dias (D90): o toque muda o `atualizado_em`, e a linha antiga voltaria a descer;
 * 3. `numeracoes` de venda e vale de cada caixa = o maior entre o valor restaurado, o maior número gravado nos
 *    documentos e o último informado pelos terminais, os dois dentro da margem da decisão 212 (o heartbeat e o push
 *    seguintes completam o que o backup perdeu); no caixa de sistema (`00`, numerado pela própria nuvem, sem terminal
 *    que informe), mais `SALTO_NUMERACAO_NUVEM` em toda execução (a marca `numeracoes` vai ao controle antes da
 *    gravação);
 * 4. `ressincronizar` a todos os terminais `ativo`/`desativando`, que também limpa a marca de erro do caixa.
 *
 * Repetir é seguro: só salta a sequência e toca de novo (o caixa `00` ganha mais uma folga: uma lacuna de números não
 * fiscais, nunca um número repetido). O resultado são contagens, nunca linhas. `aoRegistrar` recebe as marcas de cada
 * execução (depois do passo 1, antes de gravar o passo 3 e no fim) para a CLI gravar no `genesis_control`
 * (`registrarPosRestauracao`). Antes de cada passo (e de cada tabela do toque) `antesDoPasso` pode recusar: a CLI
 * confere ali, de novo, que a API não se conectou (`exigirApiParada`).
 */
import { VALE_NUMERO_MAXIMO } from '@genesis/shared';
import { sql, type SQL } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type pg from 'pg';
import type { DbControle } from './controle/conexao.js';
import { registrarAuditoriaPlataforma } from '../plataforma/auditoria-plataforma.js';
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

/**
 * Folga do caixa de sistema (`00`) acima do maior número conhecido: a nuvem numera ali os vales e as vendas do ERP
 * (`proximoCodigoNuvem`, `criarRascunhoErp`), e nenhum terminal informa o último usado. O que o ERP emitiu depois do
 * backup some do banco, mas o papel e os espelhos dos caixas continuam: sem a folga, o próximo documento repetiria o
 * número. Dez mil por loja cobrem os dias entre o backup e o desastre; bem abaixo do `VALE_NUMERO_MAXIMO` (9.999.999)
 * e da faixa de renumeração das vendas (`INICIO_FAIXA_RENUMERACAO`), que o salto nunca passa.
 */
export const SALTO_NUMERACAO_NUVEM = 10_000;

/** A ação das marcas no `auditoria_plataforma` do `genesis_control` (o banco restaurado não as guarda). */
export const ACAO_POS_RESTAURACAO = 'pos_restauracao';

/**
 * O que as execuções anteriores deixaram no `genesis_control` (`lerHistoricoPosRestauracao`): `piso` = a maior
 * `seq_versao` a que alguma levou a empresa (os caixas podem ter puxado até ela, e um backup de antes a esquece).
 */
export interface HistoricoPosRestauracao {
  piso: number;
  /**
   * O maior número de cada numeração do caixa `00` (`<caixa_id>:<tipo>`) das execuções anteriores (de qualquer marca:
   * a `numeracoes`, gravada antes do passo 3 mudar o banco, e a `concluida`): o backup restaurado de novo volta a
   * numeração para antes delas, e o ERP já usou os números da folga.
   */
  numeracoesNuvem?: Readonly<Record<string, number>>;
}

/**
 * A marca de uma execução: depois do salto (`fase: 'salto'`), antes de gravar as numerações (`fase: 'numeracoes'`, com
 * o alvo do caixa `00`: a folga vale mesmo se o resto falhar) e no fim (`fase: 'concluida'`, com `seq_fim`).
 */
export interface MarcaPosRestauracao {
  fase: 'salto' | 'numeracoes' | 'concluida';
  seq_antes: number;
  seq_depois: number;
  seq_fim?: number;
  /** Nas marcas `numeracoes` e `concluida`: o `ultimo_numero` de cada numeração do caixa `00` (`<caixa_id>:<tipo>`). */
  numeracoes_nuvem?: Record<string, number>;
}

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
  /** A `seq_versao` no fim (depois do toque): o piso da execução seguinte. */
  seqFim: number;
  /** O piso das execuções anteriores usado no salto (0 sem histórico). */
  piso: number;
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
  /** Documentos (vendas, códigos de vale) com o número acima da margem do restaurado, fora da conta. */
  documentosForaDaMargem: number;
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
  cliente: pg.ClientBase,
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
 * Passo 1: a sequência acima do maior entre ela, o piso das execuções anteriores e os cursores informados. O piso vem
 * do `genesis_control`: o mesmo backup restaurado de novo (ou um mais antigo) volta a sequência e os cursores para
 * antes de uma execução anterior, cujas versões os caixas já puxaram, e só o controle se lembra delas. Só contam os
 * terminais que ainda falam com a nuvem (o revogado e o excluído não puxam mais) e só o cursor plausível: o caixa
 * informa o cursor no heartbeat sem limite de cima no contrato, e um valor absurdo (terminal com defeito ou adulterado)
 * levaria a sequência da empresa inteira para além de 2^53. Um cursor legítimo não passa do valor real da sequência na
 * hora do desastre, e o salto cobre isso. Recusa sem mudar nada se o resultado passar de `TETO_SEQ_VERSAO`. Devolve o
 * antes, o depois e o cursor.
 */
async function saltarSeqVersao(
  cliente: pg.Client,
  piso: number,
): Promise<{ seqAntes: number; seqDepois: number; maiorCursor: number; cursoresIgnorados: number }> {
  const { rows } = await cliente.query<{ antes: string; cursor: string; ignorados: number; alvo: string }>(
    `with base as (select last_value as antes, greatest(last_value, $2::bigint) as conhecido from seq_versao),
          cursores as (
            select c.value::bigint as v
              from terminais t, jsonb_each_text(t.cursor_pull) c
             where t.status in ('ativo', 'desativando') and t.excluido_em is null
               and jsonb_typeof(t.cursor_pull) = 'object' and c.value ~ '^[0-9]{1,18}$')
     select antes::text,
            coalesce((select max(v) from cursores where v <= conhecido + $1::bigint), 0)::text as cursor,
            (select count(*)::int from cursores where v > conhecido + $1::bigint) as ignorados,
            (greatest(conhecido, coalesce((select max(v) from cursores where v <= conhecido + $1::bigint), 0))
              + $1::bigint)::text as alvo
       from base`,
    [SALTO_SEQ_VERSAO, piso],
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
 * Devolve as linhas tocadas e os lotes. Também é o toque da preparação de uma migração do caso (b) da regra de quando
 * declarar a ressincronização (F3-B67, `tocarNaPreparacao`; README da API › decisão 302), com `filtro` (alias `t`)
 * para tocar só as linhas cuja projeção mudou; a janela por tempo (D90) vale junto.
 */
export async function tocarTabela(
  cliente: pg.ClientBase,
  tabela: string,
  porLote: number,
  filtro?: () => SQL,
): Promise<{ tocadas: number; lotes: number }> {
  // O `drizzle` do node-postgres aceita o `Client` e o `PoolClient`; o executor das migrações entrega o `ClientBase`.
  const db = drizzle(cliente as pg.Client);
  const chave = await chavePrimaria(cliente, tabela);
  const colunas = chave.map((c) => `t.${ident(c.coluna)}`).join(', ');
  const daJanela = JANELAS[tabela];
  const janela = daJanela && filtro ? () => sql`(${daJanela()}) and (${filtro()})` : (daJanela ?? filtro);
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
  documentos_fora: number;
  informados: string[];
}

/**
 * Passo 3: por caixa e tipo, o maior entre o contador restaurado, o maior número nos documentos (a venda fora da faixa
 * de renumeração, T27; o sequencial do código do vale, MD 3.13.2) e o maior informado pelos terminais do caixa (cada
 * terminal por si). O documento só conta dentro da margem acima do restaurado, como o informado acima dos outros dois
 * (decisão 212): o vale de um caixa com o sequencial fora da margem entra na nuvem sem mover a numeração
 * (`avancarNumeracaoVale`), e um `VC…9999998…` gravado por um terminal com defeito levaria a numeração ao fim da faixa
 * (a ativação seguinte passaria do `VALE_NUMERO_MAXIMO`). No caixa de sistema (`00`), a nuvem numera sozinha e o que ela
 * emitiu depois do backup não deixou rastro no banco: sempre o maior entre esse e o das execuções anteriores
 * (`anterioresNuvem`, o mesmo backup restaurado de novo) mais `SALTO_NUMERACAO_NUVEM` (até o maior número que o tipo
 * aceita). Nem a `seq_versao` igual à do fim da execução anterior prova que nada foi emitido: o backup tirado logo
 * depois dela tem a mesma, e o ERP pode ter numerado depois do backup. Só sobe (o `where` do upsert); a linha que falta
 * nasce com o dono do caixa. `antesDeGravar` recebe o alvo do caixa `00` antes de qualquer gravação (a marca
 * `numeracoes` no controle: a folga aplicada vale mesmo se o resto falhar; se ela falha, nada foi gravado aqui).
 */
async function acertarNumeracoes(
  cliente: pg.Client,
  anterioresNuvem: Readonly<Record<string, number>>,
  antesDeGravar: (nuvem: Record<string, number>) => Promise<void>,
): Promise<{ avancadas: number; foraDaMargem: number; documentosForaDaMargem: number }> {
  const margem = margemNumeracaoCaixa();
  const { rows } = await cliente.query<LinhaNumeracao>(
    `select c.id as caixa_id, c.loja_id, c.sistema, x.tipo, r.restaurado::text,
            case x.tipo
              when 'venda' then (select max(v.numero)::text from vendas v
                                  where v.loja_id = c.loja_id and v.numero_caixa = c.numero
                                    and v.numero <= least($1::bigint, coalesce(r.restaurado, 0) + $2::bigint))
              else (select max(substr(va.codigo, 7, 7)::bigint)::text from vales va
                     where va.loja_emissao_id = c.loja_id and va.codigo ~ '^VC[0-9]{12}$'
                       and substr(va.codigo, 5, 2)::int = c.numero
                       and substr(va.codigo, 7, 7)::bigint <= coalesce(r.restaurado, 0) + $2::bigint)
            end as documentos,
            case x.tipo
              when 'venda' then (select count(*)::int from vendas v
                                  where v.loja_id = c.loja_id and v.numero_caixa = c.numero and v.numero <= $1::bigint
                                    and v.numero > coalesce(r.restaurado, 0) + $2::bigint)
              else (select count(*)::int from vales va
                     where va.loja_emissao_id = c.loja_id and va.codigo ~ '^VC[0-9]{12}$'
                       and substr(va.codigo, 5, 2)::int = c.numero
                       and substr(va.codigo, 7, 7)::bigint > coalesce(r.restaurado, 0) + $2::bigint)
            end as documentos_fora,
            array(select (case x.tipo when 'venda' then t.venda_ultimo_numero else t.vale_ultimo_numero end)::text
                    from terminais t
                   where t.caixa_id = c.id and t.excluido_em is null
                     and case x.tipo when 'venda' then t.venda_ultimo_numero else t.vale_ultimo_numero end > 0)
              as informados
       from caixas c cross join (values ('venda'), ('vale')) as x(tipo)
       cross join lateral (select max(n.ultimo_numero) as restaurado from numeracoes n
                            where n.tipo = x.tipo and n.caixa_id = c.id and n.excluido_em is null) r
      where c.excluido_em is null
      order by c.loja_id, c.numero, x.tipo`,
    [INICIO_FAIXA_RENUMERACAO, margem],
  );
  let foraDaMargem = 0;
  let documentosForaDaMargem = 0;
  const gravar: { linha: LinhaNumeracao; alvo: number }[] = [];
  const nuvem: Record<string, number> = {};
  for (const l of rows) {
    const restaurado = Number(l.restaurado ?? 0);
    const conhecido = Math.max(restaurado, Number(l.documentos ?? 0));
    documentosForaDaMargem += l.documentos_fora;
    // Cada terminal conferido por si: um número absurdo de um (revogado, adulterado) não esconde o certo de outro.
    let alvo = conhecido;
    for (const informado of l.informados.map(Number)) {
      if (informado <= conhecido) continue;
      if (dentroDaMargem(informado, conhecido, margem)) alvo = Math.max(alvo, informado);
      else foraDaMargem++;
    }
    if (l.sistema) {
      const maximo = l.tipo === 'vale' ? VALE_NUMERO_MAXIMO : INICIO_FAIXA_RENUMERACAO - 1;
      const base = Math.max(alvo, Math.min(anterioresNuvem[`${l.caixa_id}:${l.tipo}`] ?? 0, maximo));
      alvo = Math.max(alvo, Math.min(base + SALTO_NUMERACAO_NUVEM, maximo));
      const chave = `${l.caixa_id}:${l.tipo}`;
      nuvem[chave] = Math.max(nuvem[chave] ?? 0, alvo, restaurado);
    }
    if (alvo <= restaurado || alvo <= 0) continue;
    gravar.push({ linha: l, alvo });
  }
  await antesDeGravar(nuvem);
  let avancadas = 0;
  for (const { linha: l, alvo } of gravar) {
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
  return { avancadas, foraDaMargem, documentosForaDaMargem };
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

/** O `ultimo_numero` de cada numeração viva do caixa `00` (`<caixa_id>:<tipo>`), para a marca do fim. */
async function numeracoesNuvem(cliente: pg.Client): Promise<Record<string, number>> {
  const { rows } = await cliente.query<{ chave: string; n: string }>(
    `select n.caixa_id || ':' || n.tipo as chave, max(n.ultimo_numero)::text as n
       from numeracoes n join caixas c on c.id = n.caixa_id
      where c.sistema and c.excluido_em is null and n.excluido_em is null and n.tipo in ('venda', 'vale')
      group by n.caixa_id, n.tipo`,
  );
  return Object.fromEntries(rows.map((r) => [r.chave, Number(r.n)]));
}

/**
 * O histórico das execuções na empresa, do `genesis_control` (as marcas de `aoRegistrar`, gravadas pela CLI com
 * `registrarPosRestauracao`): o banco restaurado não guarda nada do que veio depois do backup, inclusive uma execução
 * anterior deste comando. Só os números com cara de número contam (o `depois` é jsonb). O `genesis_control`
 * restaurado junto (o roteiro "Tudo", a VPS perdida) volta sem as marcas de depois do backup dele.
 */
export async function lerHistoricoPosRestauracao(
  controle: DbControle,
  empresaId: string,
): Promise<HistoricoPosRestauracao> {
  const numero = (campo: string) =>
    sql.raw(`case when depois->>'${campo}' ~ '^[0-9]{1,18}$' then (depois->>'${campo}')::bigint end`);
  const { rows } = await controle.execute<{ piso: string | null }>(sql`
    select max(greatest(${numero('seq_depois')}, ${numero('seq_fim')}))::text as piso
      from auditoria_plataforma where empresa_id = ${empresaId} and acao = ${ACAO_POS_RESTAURACAO}`);
  const r = rows[0];
  const { rows: nuvem } = await controle.execute<{ chave: string; n: string }>(sql`
    select n.key as chave, max(n.value::bigint)::text as n
      from auditoria_plataforma a,
           jsonb_each_text(case when jsonb_typeof(a.depois->'numeracoes_nuvem') = 'object'
                                then a.depois->'numeracoes_nuvem' else '{}'::jsonb end) n
     where a.empresa_id = ${empresaId} and a.acao = ${ACAO_POS_RESTAURACAO} and n.value ~ '^[0-9]{1,18}$'
     group by n.key`);
  return {
    piso: Number(r?.piso ?? 0),
    numeracoesNuvem: Object.fromEntries(nuvem.map((l) => [l.chave, Number(l.n)])),
  };
}

/** Grava a marca da execução no `genesis_control` (`auditoria_plataforma`, ação `pos_restauracao`). */
export async function registrarPosRestauracao(
  controle: DbControle,
  empresaId: string,
  marca: MarcaPosRestauracao,
): Promise<void> {
  await registrarAuditoriaPlataforma(controle, {
    empresaId,
    acao: ACAO_POS_RESTAURACAO,
    entidade: 'empresas',
    registroId: empresaId,
    depois: marca,
  });
}

/**
 * Os quatro passos, cada um nas próprias transações: uma falha no meio deixa o que já foi feito (repetir o comando
 * salta e toca de novo, sem estrago). `tabelas` troca a lista dos fluxos (testes). `antesDoPasso` roda antes de cada
 * passo e de cada tabela do toque (`seq_versao`, `toque:<tabela>`, `numeracoes`, `ressincronizar`); o erro dele para
 * o comando ali. `historico` é o das execuções anteriores (`lerHistoricoPosRestauracao`; sem ele, nenhuma): o piso do
 * salto e a base da folga do caixa `00`. `aoRegistrar` recebe a marca logo depois do salto (o piso já vale se o resto
 * falhar), antes de gravar as numerações (a folga do `00` já vale) e no fim.
 */
export async function posRestauracao(
  cliente: pg.Client,
  opcoes: {
    porLote?: number;
    tabelas?: readonly string[];
    aoTocar?: (tabela: string, n: number) => void;
    antesDoPasso?: (passo: string) => Promise<void>;
    historico?: HistoricoPosRestauracao | null;
    aoRegistrar?: (marca: MarcaPosRestauracao) => Promise<void>;
  } = {},
): Promise<ResultadoPosRestauracao> {
  const porLote = opcoes.porLote ?? LINHAS_POR_LOTE;
  const antes = opcoes.antesDoPasso ?? (async () => {});
  const registrar = opcoes.aoRegistrar ?? (async () => {});
  const piso = opcoes.historico?.piso ?? 0;
  await antes('seq_versao');
  const seq = await saltarSeqVersao(cliente, piso);
  const marca = { seq_antes: seq.seqAntes, seq_depois: seq.seqDepois };
  await registrar({ fase: 'salto', ...marca });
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
  const numeracoes = await acertarNumeracoes(cliente, opcoes.historico?.numeracoesNuvem ?? {}, (nuvem) =>
    registrar({ fase: 'numeracoes', ...marca, numeracoes_nuvem: nuvem }),
  );
  await antes('ressincronizar');
  const terminaisRessincronizados = await ressincronizarTerminais(cliente);
  const { rows } = await cliente.query<{ fim: string }>('select last_value::text as fim from seq_versao');
  const seqFim = Number(rows[0]!.fim);
  await registrar({
    fase: 'concluida',
    ...marca,
    seq_fim: seqFim,
    numeracoes_nuvem: await numeracoesNuvem(cliente),
  });
  return {
    ...seq,
    seqFim,
    piso,
    tocadas,
    totalTocadas,
    lotes,
    numeracoesAvancadas: numeracoes.avancadas,
    informadosForaDaMargem: numeracoes.foraDaMargem,
    documentosForaDaMargem: numeracoes.documentosForaDaMargem,
    terminaisRessincronizados,
  };
}
