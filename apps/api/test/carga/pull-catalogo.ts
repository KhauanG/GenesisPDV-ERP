/**
 * Carga do pull com catálogo grande (Fase 3, F3-B66; SYNC 6.13, 19.3; README da API › decisão 301). Fora do CI e do
 * `verificar-local.sh`: `pnpm --filter api carga:pull-catalogo`. Num ambiente descartável (`criarAmbiente`, no
 * PostgreSQL de `DATABASE_URL`), gera por SQL (`generate_series`, dados inventados) `--lojas` lojas com `--produtos`
 * produtos (um código de barras cada, a linha de `produtos_lojas` de cada loja e o saldo de cada estoque no tipo
 * padrão; 2% com lote e o saldo do lote) e `--orcamentos-dia` orçamentos por loja por dia em `--dias` dias, com 3
 * itens (a D261: o `operacao` manda todos os orçamentos da loja, sem janela). Ativa um terminal na loja 1 e mede pela
 * rota de verdade (`GET /sync/pull`, a API no mesmo processo, `limite` 500 como o PDV):
 *
 * 1. a carga inicial dos fluxos `catalogo`, `estoque` e `operacao` (páginas, linhas, bytes, tempo total e por página);
 * 2. a **troca de preço de `--troca-preco` produtos** (o `update` e o pull incremental do catálogo);
 * 3. o caso que o índice composto ajuda: a troca de preço **na loja 2** (`produtos_lojas` dela) e as vendas da loja 2
 *    (`saldos_estoque` e `saldos_lote` do estoque dela) — o pull da loja 1 desce pelo `ix_<tabela>_versao` e descarta
 *    as linhas de outra loja uma a uma — com o `EXPLAIN (ANALYZE, BUFFERS)` da consulta de cada tabela;
 * 4. a **gravação**: `--gravacoes` atualizações de saldo (5 por transação, como a venda de 5 itens), que pagam cada
 *    índice da tabela (o `versao` muda a cada venda, então nenhuma atualização é HOT).
 *
 * Depois cria os candidatos (`CANDIDATOS`, por `garantirIndices`, com `concurrently`: o tempo e o tamanho de cada um),
 * roda o `analyze` e repete 3 e 4. O critério (F2-B28, D265): só entra o índice que melhora o pull o bastante para
 * pagar o custo na gravação. Imprime o resumo em JSON (`--saida=resultado.json` grava também) e apaga os bancos no
 * fim.
 *
 * No limite da produção (D161, D165): rode com o `DATABASE_URL` de um container `postgres:18` com a memória e os
 * parâmetros do `genesis-postgres` (`infra/homologacao/carga-no-limite.sh` monta e remove o container).
 *
 * Opções: `--produtos=50000`, `--lojas=3`, `--troca-preco=10000`, `--orcamentos-dia=20`, `--dias=365`,
 * `--gravacoes=10000`, `--saida=resultado.json`.
 */
import { writeFileSync } from 'node:fs';
import { PgDialect } from 'drizzle-orm/pg-core';
import type pg from 'pg';
import { garantirIndices } from '../../src/database/migracoes/indices-concorrentes.js';
import { REGISTRO_FLUXOS, nomeTabela, type EscopoTerminal, type Fluxo } from '../../src/sync/fluxos.js';
import { consultaTabela } from '../../src/sync/pull.js';
import { conectar, consultar, criarAmbiente, criarLoja } from '../integracao/ambiente.js';
import { CANDIDATOS } from './candidatos-pull.js';
import {
  ativarTerminal,
  cabecalhos,
  lerArgumentos,
  resumoTempos,
  type TerminalCarga,
} from './terminal-carga.js';

const arg = lerArgumentos();
const PRODUTOS = arg.numero('produtos', 50_000);
const LOJAS = Math.max(2, arg.numero('lojas', 3));
const TROCA_PRECO = Math.min(PRODUTOS, arg.numero('troca-preco', 10_000));
const ORCAMENTOS_DIA = arg.numero('orcamentos-dia', 20);
const DIAS = arg.numero('dias', 365);
const GRAVACOES = arg.numero('gravacoes', 10_000);
const SAIDA = arg.texto('saida');
/** O `limite` do PDV (`ServicoSincronizacao.LimitePull`). */
const LIMITE = 500;
/** Itens por transação na medida da gravação (a venda de 5 itens: 5 linhas de saldo). */
const SALDOS_POR_TRANSACAO = 5;

const dialeto = new PgDialect();

interface Loja {
  id: string;
  codigo: number;
  estoque: string;
}

/** A massa inteira por SQL: produtos, códigos, preços por loja, saldos, lotes e orçamentos (dados inventados). */
async function gerarMassa(c: pg.Client, lojas: Loja[]): Promise<void> {
  const t0 = performance.now();
  await c.query(
    `insert into produtos (nome, unidade_id, preco_venda)
     select 'PRODUTO CARGA ' || lpad(g::text, 6, '0'), (select id from unidades_medida where sigla = 'UN'),
            (2 + (g % 300) * 0.25)::numeric(15, 4)
       from generate_series(1, $1::int) g`,
    [PRODUTOS],
  );
  await c.query(
    `insert into produtos_codigos_barras (produto_id, codigo, principal)
     select id, '2' || lpad(row_number() over (order by id)::text, 12, '0'), true from produtos`,
  );
  for (const l of lojas) {
    await c.query(
      `insert into produtos_lojas (produto_id, loja_id, preco_venda, estoque_minimo)
       select id, $1, null, 6 from produtos`,
      [l.id],
    );
    await c.query(
      `insert into saldos_estoque (estoque_id, produto_id, tipo_estoque_id, quantidade, custo_medio)
       select $1, id, (select id from tipos_estoque where padrao), 100, 2 from produtos`,
      [l.estoque],
    );
  }
  // 2% dos produtos com um lote por estoque e o saldo dele.
  await c.query(
    `insert into produtos_lotes (produto_id, lote, validade)
     select id, 'L' || lpad(row_number() over (order by id)::text, 6, '0'), date '2027-06-30'
       from (select id, row_number() over (order by id) as n from produtos) p where n % 50 = 0`,
  );
  for (const l of lojas) {
    await c.query(
      `insert into saldos_lote (estoque_id, produto_id, lote_id, tipo_estoque_id, quantidade)
       select $1, pl.produto_id, pl.id, (select id from tipos_estoque where padrao), 20 from produtos_lotes pl`,
      [l.estoque],
    );
  }
  // Orçamentos (D261): `--orcamentos-dia` por loja por dia nos últimos `--dias`; os de mais de 15 dias convertidos
  // (7 em 10) ou cancelados (3 em 10), os recentes abertos. 3 itens cada.
  for (const l of lojas) {
    await c.query(
      `insert into orcamentos (loja_id, nome, data, status, convertido_em, subtotal_bruto, total)
       select $1, 'CLIENTE ORCAMENTO ' || g, current_date - (g / $2::int),
              case when g / $2::int < 15 then 'aberto' when g % 10 < 7 then 'convertido' else 'cancelado' end,
              case when g / $2::int >= 15 and g % 10 < 7 then now() - make_interval(days => g / $2::int) end,
              30, 30
         from generate_series(0, $2::int * $3::int - 1) g`,
      [l.id, ORCAMENTOS_DIA, DIAS],
    );
  }
  await c.query(
    `insert into itens_orcamento (orcamento_id, sequencia, produto_id, descricao, unidade, quantidade, preco_unitario,
                                  valor_total)
     select o.id, s, ps.ids[k.n], ps.nomes[k.n], 'UN', 1, 10, 10
       from orcamentos o cross join generate_series(1, 3) s
       cross join (select array_agg(id order by nome) as ids, array_agg(nome order by nome) as nomes
                     from (select id, nome from produtos order by nome limit 1000) x) ps
       cross join lateral (select 1 + ((o.codigo * 7 + s) % cardinality(ps.ids))::int as n) k`,
  );
  await c.query('analyze');
  console.info(`massa gerada em ${((performance.now() - t0) / 1000).toFixed(1)} s`);
}

interface MedidaPull {
  fluxo: Fluxo;
  desde: number;
  paginas: number;
  linhas: number;
  bytes: number;
  totalMs: number;
  paginaMs: ReturnType<typeof resumoTempos>;
  porTabela: Record<string, number>;
  cursor: number;
}

/** Puxa o fluxo do cursor até o fim (`tem_mais = false`), como o PDV, e mede. */
async function puxar(
  amb: Awaited<ReturnType<typeof criarAmbiente>>,
  t: TerminalCarga,
  fluxo: Fluxo,
  desde: number,
): Promise<MedidaPull> {
  let cursor = desde;
  const tempos: number[] = [];
  const porTabela: Record<string, number> = {};
  let linhas = 0;
  let bytes = 0;
  const t0 = performance.now();
  for (;;) {
    const ti = performance.now();
    const r = await amb
      .http()
      .get(`/sync/pull?fluxo=${fluxo}&desde=${cursor}&limite=${LIMITE}`)
      .set(cabecalhos(t.token));
    tempos.push(performance.now() - ti);
    if (r.status !== 200) throw new Error(`pull ${fluxo}: ${r.status} ${r.text.slice(0, 300)}`);
    bytes += Buffer.byteLength(r.text);
    const corpo = r.body as {
      novo_cursor: number;
      tem_mais: boolean;
      alteracoes: Array<{ tabela: string }>;
    };
    linhas += corpo.alteracoes.length;
    for (const a of corpo.alteracoes) porTabela[a.tabela] = (porTabela[a.tabela] ?? 0) + 1;
    cursor = corpo.novo_cursor;
    if (!corpo.tem_mais) break;
  }
  return {
    fluxo,
    desde,
    paginas: tempos.length,
    linhas,
    bytes,
    totalMs: Math.round(performance.now() - t0),
    paginaMs: resumoTempos(tempos),
    porTabela,
    cursor,
  };
}

interface NoPlano {
  'Node Type': string;
  'Index Name'?: string;
  'Relation Name'?: string;
  'Actual Rows'?: number;
  'Actual Loops'?: number;
  'Rows Removed by Filter'?: number;
  'Shared Hit Blocks'?: number;
  'Shared Read Blocks'?: number;
  Plans?: NoPlano[];
}

/** Os nós que leem a tabela (o caminho de leitura) com as linhas e as descartadas pelo filtro. */
function caminhos(no: NoPlano, tabela: string): string[] {
  const alvo = no['Index Name'] ?? no['Relation Name'] ?? '';
  const proprio = alvo.includes(tabela)
    ? [
        `${no['Node Type']} ${alvo} linhas=${((no['Actual Rows'] ?? 0) * (no['Actual Loops'] ?? 1)).toFixed(0)}` +
          (no['Rows Removed by Filter'] ? ` descartadas=${no['Rows Removed by Filter']}` : ''),
      ]
    : [];
  return [...proprio, ...(no.Plans ?? []).flatMap((p) => caminhos(p, tabela))];
}

/** `EXPLAIN (ANALYZE, BUFFERS)` da consulta de uma tabela do fluxo na página do cursor dado. */
async function explicar(
  c: pg.Client,
  fluxo: Fluxo,
  tabela: string,
  escopo: EscopoTerminal,
  desde: number,
): Promise<{ ms: number; paginas8k: number; plano: string[] }> {
  const def = REGISTRO_FLUXOS[fluxo].find((d) => nomeTabela(d.tabela) === tabela)!;
  const { rows: teto } = await c.query<{ v: string }>(
    `select coalesce(max(versao), 0)::text as v from ${tabela}`,
  );
  const q = dialeto.sqlToQuery(consultaTabela(def, escopo, desde, Number(teto[0]!.v), LIMITE));
  const { rows } = await c.query<{ 'QUERY PLAN': Array<{ Plan: NoPlano; 'Execution Time': number }> }>(
    `explain (analyze, buffers, format json) ${q.sql}`,
    q.params,
  );
  const [{ Plan: plano, 'Execution Time': ms }] = rows[0]!['QUERY PLAN'] as [
    { Plan: NoPlano; 'Execution Time': number },
  ];
  return {
    ms: Math.round(ms * 10) / 10,
    paginas8k: (plano['Shared Hit Blocks'] ?? 0) + (plano['Shared Read Blocks'] ?? 0),
    plano: caminhos(plano, tabela),
  };
}

/**
 * `GRAVACOES` atualizações de saldo da loja 2 (5 por transação), como as vendas: o custo de cada índice. Três rodadas,
 * vale a melhor (a medida é ruidosa: o cache e o autovacuum mudam de uma rodada para outra).
 */
async function medirGravacao(
  c: pg.Client,
  loja: Loja,
): Promise<{ totalMs: number; rodadasMs: number[]; porTransacaoMs: ReturnType<typeof resumoTempos> }> {
  const { rows } = await c.query<{ id: string }>(
    `select id from saldos_estoque where estoque_id = $1 order by produto_id limit $2`,
    [loja.estoque, GRAVACOES],
  );
  const rodadas: Array<{ total: number; tempos: number[] }> = [];
  for (let rodada = 0; rodada < 3; rodada++) {
    const tempos: number[] = [];
    const t0 = performance.now();
    for (let i = 0; i < rows.length; i += SALDOS_POR_TRANSACAO) {
      const ti = performance.now();
      await c.query('begin');
      for (const r of rows.slice(i, i + SALDOS_POR_TRANSACAO))
        await c.query('update saldos_estoque set quantidade = quantidade - 1 where id = $1', [r.id]);
      await c.query('commit');
      tempos.push(performance.now() - ti);
    }
    rodadas.push({ total: performance.now() - t0, tempos });
  }
  const melhor = rodadas.reduce((a, b) => (b.total < a.total ? b : a));
  return {
    totalMs: Math.round(melhor.total),
    rodadasMs: rodadas.map((r) => Math.round(r.total)),
    porTransacaoMs: resumoTempos(melhor.tempos),
  };
}

/** A troca na loja 2 que o terminal da loja 1 não recebe: o preço por loja e as vendas (saldos e lotes). */
async function mexerNaLoja2(c: pg.Client, loja2: Loja): Promise<void> {
  await c.query(
    `update produtos_lojas set preco_venda = coalesce(preco_venda, 9.00) + 0.01
      where id in (select id from produtos_lojas where loja_id = $1 order by produto_id limit $2)`,
    [loja2.id, TROCA_PRECO],
  );
  await c.query(
    `update saldos_estoque set quantidade = quantidade - 1
      where id in (select id from saldos_estoque where estoque_id = $1 order by produto_id limit $2)`,
    [loja2.estoque, TROCA_PRECO],
  );
  await c.query('update saldos_lote set quantidade = quantidade - 1 where estoque_id = $1', [loja2.estoque]);
}

async function principal(): Promise<void> {
  const amb = await criarAmbiente();
  const resultado: Record<string, unknown> = {
    carga: 'F3-B66 pull com catálogo grande',
    quando: new Date().toISOString(),
    produtos: PRODUTOS,
    lojas: LOJAS,
    trocaPreco: TROCA_PRECO,
    orcamentosPorLoja: ORCAMENTOS_DIA * DIAS,
  };
  try {
    const emp = await amb.criarEmpresa();
    await consultar(amb.bancoControle, 'update empresas set limite_terminais = 60 where codigo = $1', [
      emp.codigo,
    ]);
    const lojas: Loja[] = [];
    for (let i = 1; i <= LOJAS; i++) {
      const id = await criarLoja(emp.nomeBanco, i, `Loja ${i}`);
      const [{ estoque_id }] = (await consultar<{ estoque_id: string }>(
        emp.nomeBanco,
        'select estoque_id from lojas where id = $1',
        [id],
      )) as [{ estoque_id: string }];
      lojas.push({ id, codigo: i, estoque: estoque_id });
    }
    const [loja1, loja2] = lojas as [Loja, Loja];
    const c = await conectar(emp.nomeBanco);
    try {
      const { rows: versao } = await c.query<{ v: string }>('show server_version');
      const { rows: memoria } = await c.query<{ sb: string; wm: string; mwm: string }>(
        `select current_setting('shared_buffers') as sb, current_setting('work_mem') as wm,
                current_setting('maintenance_work_mem') as mwm`,
      );
      resultado.postgres = { versao: versao[0]!.v, ...memoria[0] };
      await gerarMassa(c, lojas);
      const tokenAdmin = await amb.entrar(emp.codigo, 'admin', emp.senha);
      const t = await ativarTerminal(amb, emp, tokenAdmin, loja1, 1);
      const escopo: EscopoTerminal = {
        terminalId: t.terminal,
        lojaId: loja1.id,
        estoqueId: loja1.estoque,
        caixaId: t.caixa,
      };

      // 1. Carga inicial.
      const inicial: Record<string, MedidaPull> = {};
      for (const fluxo of ['catalogo', 'estoque', 'operacao'] as const)
        inicial[fluxo] = await puxar(amb, t, fluxo, 0);
      resultado.cargaInicial = inicial;
      console.info(`carga inicial: ${JSON.stringify(inicial)}`);

      // 2. Troca de preço de TROCA_PRECO produtos (todas as lojas): o update e o pull incremental.
      const tp = performance.now();
      await c.query(
        `update produtos set preco_venda = preco_venda + 0.10
          where id in (select id from produtos order by nome limit $1)`,
        [TROCA_PRECO],
      );
      resultado.trocaPreco = {
        updateMs: Math.round(performance.now() - tp),
        pull: await puxar(amb, t, 'catalogo', inicial.catalogo!.cursor),
      };
      const cursores = {
        catalogo: (resultado.trocaPreco as { pull: MedidaPull }).pull.cursor,
        estoque: inicial.estoque!.cursor,
      };

      // 3 e 4 sem e com os candidatos.
      const rodada = async () => {
        await mexerNaLoja2(c, loja2);
        await c.query('analyze produtos_lojas; analyze saldos_estoque; analyze saldos_lote');
        const explains: Record<string, unknown> = {};
        explains.produtos_lojas = await explicar(c, 'catalogo', 'produtos_lojas', escopo, cursores.catalogo);
        explains.saldos_estoque = await explicar(c, 'estoque', 'saldos_estoque', escopo, cursores.estoque);
        explains.saldos_lote = await explicar(c, 'estoque', 'saldos_lote', escopo, cursores.estoque);
        const pullCatalogo = await puxar(amb, t, 'catalogo', cursores.catalogo);
        const pullEstoque = await puxar(amb, t, 'estoque', cursores.estoque);
        cursores.catalogo = pullCatalogo.cursor;
        cursores.estoque = pullEstoque.cursor;
        return { explains, pullCatalogo, pullEstoque, gravacao: await medirGravacao(c, loja2) };
      };
      resultado.semCandidatos = await rodada();
      console.info(`sem os candidatos: ${JSON.stringify(resultado.semCandidatos)}`);

      const criados: Array<{ nome: string; ms: number; tamanho: string }> = [];
      for (const { tabela, indice } of CANDIDATOS) {
        const [g] = await garantirIndices(c, tabela, [indice]);
        const { rows } = await c.query<{ t: string }>('select pg_size_pretty(pg_relation_size($1)) as t', [
          indice.nome,
        ]);
        criados.push({ nome: indice.nome, ms: g!.duracaoMs, tamanho: rows[0]!.t });
      }
      resultado.candidatos = criados;
      resultado.comCandidatos = await rodada();
      console.info(`com os candidatos: ${JSON.stringify(resultado.comCandidatos)}`);

      const { rows: tamanhos } = await c.query<{ tabela: string; tabela_mb: string; indices_mb: string }>(
        `select relname as tabela, pg_size_pretty(pg_relation_size(oid)) as tabela_mb,
                pg_size_pretty(pg_indexes_size(oid)) as indices_mb
           from pg_class where relname in ('produtos', 'produtos_lojas', 'saldos_estoque', 'saldos_lote', 'orcamentos',
                                           'itens_orcamento') order by relname`,
      );
      resultado.tamanhos = tamanhos;
    } finally {
      await c.end();
    }
    console.info(`resultado: ${JSON.stringify(resultado)}`);
    if (SAIDA) writeFileSync(SAIDA, JSON.stringify(resultado, null, 2));
  } finally {
    await amb.fechar();
  }
}

principal().then(
  () => process.exit(0),
  (e: unknown) => {
    console.error(e);
    process.exit(1);
  },
);
