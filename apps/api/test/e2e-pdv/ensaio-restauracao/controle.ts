/**
 * Controle do ensaio do banco restaurado com o PDV das tags (Fase 3, F3-B71, F3-Q50 = D292; README da API › decisão
 * 297): um servidor HTTP à parte, só do e2e (nunca no app de produção), que o `servidor.ts` liga com
 * `E2E_PORTA_CONTROLE` e que escuta só em 127.0.0.1. O `EnsaioRestauracaoTests.cs` (ao lado deste arquivo, injetado
 * pelo `compatibilidade.sh` no projeto E2E da tag extraída) pede, nesta ordem, cada passo do roteiro de restauração do
 * `infra/producao/README.md` › Restaurar, sempre com a **API parada** (a aplicação Nest fechada: o caixa vê a conexão
 * recusada, como no `docker stop genesis-api`) e de volta no fim:
 *
 * - `POST /backup`: a cópia do banco da empresa (`create database ... template`, a mesma "foto" do
 *   `pos-restauracao.test.ts`); devolve a `seq_versao` da cópia;
 * - `POST /restaurar`: o desastre e a restauração: o banco da empresa trocado por uma cópia do backup (o `rename` do
 *   roteiro; o backup fica, para repetir) e o `migrar-empresas`; devolve a `seq_versao` restaurada. A API volta **sem**
 *   o comando: é a nuvem já restaurada antes do F3-B71 (o "roteiro de uma vez só" do PR), em que o caixa da tag já viu o
 *   teto abaixo do cursor e gravou a marca `ressincronizar`;
 * - `POST /pos-restauracao`: o `db:pos-restauracao --empresa <código>` de verdade (a CLI, num processo à parte, como na
 *   VPS e no `pos-restauracao.test.ts`), com a API parada; devolve a saída dela (só contagens).
 *
 * Desde o F3-B67 (README da API › decisão 302), o mesmo controle tem as operações do ensaio da ressincronização
 * publicada pela migração (`migracao.ts`, pedidas pelo `EnsaioMigracaoTests.cs`): `/migracao-preparar` com a API no
 * ar, e `/migracao-a`, `/migracao-b1` e `/migracao-b2` com a API parada (o `migrar-empresas` antes de a API subir).
 *
 * O resultado é JSON (`{ ok, seq_versao?, saida? }`); erro é 500 com a mensagem. Uma operação por vez (a segunda
 * recebe 409). Os bancos de cópia (`<controle>_bkp` e `<controle>_rst`, do mesmo prefixo do banco de controle do
 * processo) saem na limpeza do `servidor.ts` (`RecursosE2ePdv.limpar`) e, depois de um `kill -9`, no
 * `pnpm --filter api test:limpar`. Enquanto o controle está no ar, uma conexão sentinela fica aberta no banco de
 * controle: o backup fica parado de propósito entre o `/backup` e o `/restaurar`, sem conexão nenhuma, e é por ela que
 * o `test:limpar` sabe que o processo dono das cópias está vivo (`limpar-bancos.ts`).
 *
 * A porta ocupada recusa a partida (a promessa de `iniciarControleRestauracao` rejeita, e o `servidor.ts` desfaz o
 * preparo antes de gravar o estado), em vez de derrubar o processo depois com o `'error'` sem tratamento. Na limpeza do
 * `servidor.ts`, `encerrar()` fecha o controle e espera a operação em andamento: ela para no próximo passo (a CLI do
 * `db:pos-restauracao` é interrompida), não sobe a API de novo nem desliga a manutenção, e nenhuma cópia nasce depois
 * de a limpeza apagar as cópias.
 */
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { posMigracaoSemAdmin } from '../../../src/plataforma/provisionamento.js';
import type { Servicos } from '../../../src/servicos.js';
import { conectar, consultar, urlDoBanco } from '../../integracao/ambiente.js';
import { ensaioMigracao } from './migracao.js';

const PASTA_API = fileURLToPath(new URL('../../..', import.meta.url));
const executar = promisify(execFile);

export interface OpcoesControleRestauracao {
  porta: number;
  codigoEmpresa: number;
  nomeBanco: string;
  bancoControle: string;
  servicos: Servicos;
  /** O produto do estado (o do preço do ensaio da migração, F3-B67). */
  produtoId: string;
  /** Fecha a aplicação Nest (a API parada). */
  pararApi: () => Promise<void>;
  /** Cria e escuta de novo a aplicação, na mesma porta e com os mesmos serviços (a API de volta). */
  subirApi: () => Promise<void>;
  /** Ligado durante cada operação: o vigia dos orçamentos da R5 não abre conexão com o banco no meio da cópia. */
  emManutencao: (sim: boolean) => void;
}

export interface ControleRestauracao {
  /**
   * Fecha o controle (idempotente): recusa operação nova, interrompe a que está em andamento no próximo passo, espera
   * ela terminar (sem subir a API de novo) e fecha a conexão sentinela. Chamar antes de apagar os bancos.
   */
  encerrar(): Promise<void>;
}

/** A operação parou porque a limpeza do `servidor.ts` começou. */
class ControleEncerrado extends Error {
  constructor() {
    super('o servidor do e2e está encerrando');
  }
}

/** Nomes dos bancos de cópia, derivados do banco de controle do processo (`genesis_e2epdv_<id>_ctl`). */
export function bancosDoEnsaio(bancoControle: string): { backup: string; restaurado: string } {
  const prefixo = bancoControle.replace(/_ctl$/, '');
  return { backup: `${prefixo}_bkp`, restaurado: `${prefixo}_rst` };
}

const ident = (nome: string) => `"${nome.replace(/"/g, '""')}"`;

/** Derruba toda conexão com o banco (o pool da API reabre sob demanda), como no `pos-restauracao.test.ts`. */
async function derrubarConexoes(banco: string): Promise<void> {
  await consultar(
    'postgres',
    'select pg_terminate_backend(pid) from pg_stat_activity where datname = $1 and pid <> pg_backend_pid()',
    [banco],
  );
}

/**
 * `create database <destino> template <origem>`: recusado se alguém estiver conectado à origem; derruba as conexões e
 * tenta de novo (até 5 vezes, com 200 ms entre elas), para uma conexão que chegue entre a derrubada e a cópia.
 */
async function copiarBanco(origem: string, destino: string): Promise<void> {
  await consultar('postgres', `drop database if exists ${ident(destino)} with (force)`);
  for (let tentativa = 1; ; tentativa++) {
    await derrubarConexoes(origem);
    try {
      await consultar('postgres', `create database ${ident(destino)} template ${ident(origem)}`);
      return;
    } catch (e) {
      if (tentativa >= 5 || !/being accessed by other users/.test(String(e))) throw e;
      await new Promise((r) => setTimeout(r, 200));
    }
  }
}

async function seqVersao(banco: string): Promise<number> {
  const [linha] = await consultar<{ v: string }>(banco, 'select last_value::text as v from seq_versao');
  return Number(linha!.v);
}

export async function iniciarControleRestauracao(o: OpcoesControleRestauracao): Promise<ControleRestauracao> {
  const { backup, restaurado } = bancosDoEnsaio(o.bancoControle);
  let encerrando = false;
  const abortar = new AbortController();
  /** Entre os passos de uma operação: a limpeza começou, nada mais é criado nem trocado. */
  const seguir = () => {
    if (encerrando) throw new ControleEncerrado();
  };

  /** Um passo com a API parada: fecha a aplicação, derruba as conexões, faz e sobe de novo (mesmo se o passo falhar). */
  async function comApiParada<T>(passo: () => Promise<T>): Promise<T> {
    o.emManutencao(true);
    try {
      await o.pararApi();
      await derrubarConexoes(o.nomeBanco);
      try {
        seguir();
        return await passo();
      } finally {
        // Na limpeza, a API fica parada (a aplicação já saiu e os bancos vão sair).
        if (!encerrando) await o.subirApi();
      }
    } finally {
      // A manutenção, a limpeza a ligou e ela continua ligada até o fim do processo.
      if (!encerrando) o.emManutencao(false);
    }
  }

  const migracao = ensaioMigracao(o);
  const operacoes: Record<string, () => Promise<Record<string, unknown>>> = {
    '/migracao-preparar': migracao.operacoes['/migracao-preparar']!,
    ...Object.fromEntries(
      ['/migracao-a', '/migracao-b1', '/migracao-b2'].map((op) => [
        op,
        () => comApiParada(migracao.operacoes[op]!),
      ]),
    ),
    '/backup': () =>
      comApiParada(async () => {
        await copiarBanco(o.nomeBanco, backup);
        return { seq_versao: await seqVersao(backup) };
      }),
    '/restaurar': () =>
      comApiParada(async () => {
        await copiarBanco(backup, restaurado);
        seguir();
        await consultar('postgres', `drop database ${ident(o.nomeBanco)} with (force)`);
        await consultar('postgres', `alter database ${ident(restaurado)} rename to ${ident(o.nomeBanco)}`);
        seguir();
        const m = await o.servicos.migrador.migrarTodas({
          codigos: [o.codigoEmpresa],
          posMigracao: posMigracaoSemAdmin(o.servicos.controle),
        });
        if (m.falhas) throw new Error(`migrar-empresas falhou em ${m.falhas} empresa(s)`);
        return { seq_versao: await seqVersao(o.nomeBanco) };
      }),
    '/pos-restauracao': () =>
      comApiParada(async () => {
        const { stdout } = await executar(
          'pnpm',
          ['exec', 'tsx', 'src/cli/pos-restauracao.ts', '--empresa', String(o.codigoEmpresa)],
          {
            cwd: PASTA_API,
            env: {
              ...process.env,
              AMBIENTE: 'teste',
              DATABASE_URL: urlDoBanco(o.bancoControle),
              LOG_NIVEL: 'silent',
              FILA_TRABALHADOR: 'false',
            },
            timeout: 180_000,
            signal: abortar.signal,
          },
        );
        return { saida: stdout.trim().split('\n'), seq_versao: await seqVersao(o.nomeBanco) };
      }),
  };

  // A sentinela antes de escutar: sem ela o `test:limpar` apagaria o backup parado de uma execução viva.
  const sentinela = await conectar(o.bancoControle);
  sentinela.on('error', (e) =>
    console.error('e2e PDV: ensaio do banco restaurado: a conexão sentinela caiu', e),
  );

  let emAndamento: Promise<unknown> | null = null;
  const servidor = createServer((req, res) => {
    const responder = (status: number, corpo: Record<string, unknown>) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(corpo));
    };
    const operacao = req.method === 'POST' ? operacoes[req.url ?? ''] : undefined;
    req.resume();
    if (!operacao) return responder(404, { ok: false, erro: 'operação desconhecida' });
    if (encerrando) return responder(503, { ok: false, erro: new ControleEncerrado().message });
    if (emAndamento) return responder(409, { ok: false, erro: 'outra operação em andamento' });
    console.log(`e2e PDV: controle dos ensaios: ${req.url}`);
    emAndamento = operacao()
      .then((r) => responder(200, { ok: true, ...r }))
      .catch((e: unknown) => {
        console.error(`e2e PDV: controle dos ensaios: ${req.url} falhou`, e);
        responder(500, { ok: false, erro: e instanceof Error ? e.message : String(e) });
      })
      .finally(() => {
        emAndamento = null;
      });
  });
  try {
    await new Promise<void>((resolve, reject) => {
      servidor.once('error', reject);
      servidor.listen(o.porta, '127.0.0.1', () => {
        servidor.off('error', reject);
        resolve();
      });
    });
  } catch (e) {
    await sentinela.end().catch(() => undefined);
    throw new Error(
      `o controle do ensaio do banco restaurado não escutou em 127.0.0.1:${o.porta} (E2E_PORTA_CONTROLE): ` +
        (e instanceof Error ? e.message : String(e)),
      { cause: e },
    );
  }
  // Depois de escutar: um erro do servidor fica no log, sem derrubar o processo (a API e a limpeza continuam).
  servidor.on('error', (e) => console.error('e2e PDV: ensaio do banco restaurado: erro no controle', e));

  let encerrado: Promise<void> | null = null;
  return {
    encerrar() {
      encerrado ??= (async () => {
        encerrando = true;
        abortar.abort();
        servidor.close();
        servidor.closeAllConnections();
        await emAndamento?.catch(() => undefined);
        await sentinela.end().catch(() => undefined);
        migracao.limpar();
      })();
      return encerrado;
    },
  };
}
