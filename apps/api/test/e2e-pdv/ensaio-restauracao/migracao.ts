/**
 * Ensaio da ressincronização publicada pela migração da nuvem com o PDV das tags (Fase 3, F3-B67; SYNC 17.6; README da
 * API › decisão 302): as operações do controle (`controle.ts`) que o `EnsaioMigracaoTests.cs` pede. A preparação da
 * pessoa (`/migracao-preparar`) roda com a API no ar; as três que migram (`/migracao-a`, `-b1` e `-b2`), cada uma com a
 * **API parada** (o `migrar-empresas` antes de a API subir, como no `implantar.sh`). As migrações são de teste, num
 * journal à parte (a cópia da pasta `drizzle/empresa` com as tags `TAGS_ENSAIO_MIGRACAO` acrescentadas, uma por
 * operação, pelo `journal-teste.ts` da integração), com o registro de teste no lugar do `RESSINCRONIZAR_POR_MIGRACAO`.
 * O `servidor.ts` põe as tags do ensaio nas que o heartbeat conhece (`tagsMigracaoEmpresa`): a API do e2e é a "nova",
 * que já tem a migração no journal.
 *
 * - `POST /migracao-preparar`: a pessoa do caso (a), sem relevância nenhuma (fora do fluxo `pessoas`), antes da carga
 *   inicial do caixa; devolve o id;
 * - `POST /migracao-a`: caso (a), linhas que **passam a entrar** no filtro: a migração dá à pessoa a relevância de
 *   todas as lojas (a `versao` da pessoa fica a antiga, abaixo do cursor do caixa) e é marcada com `['pessoas']`;
 * - `POST /migracao-b1`: caso (b) do jeito errado: a migração muda o preço do produto do estado sem mudar a `versao`
 *   (o gatilho da versão desligado na transação, como uma projeção nova faria) e é marcada com `['catalogo']`: o
 *   comando chega e o caixa puxa tudo de novo, mas ignora a linha com a mesma `versao`;
 * - `POST /migracao-b2`: caso (b) do jeito certo: uma migração sem esquema com a preparação `tocarNaPreparacao` do
 *   produto (versão nova, sem comando), num "merge depois" da projeção.
 *
 * O resultado vai no `{ ok, ... }` do controle: `aplicadas` (as tags) e `avisos` do `MigradorEmpresas`.
 */
import { rmSync } from 'node:fs';
import type { Fluxo } from '@genesis/shared';
import { sql } from 'drizzle-orm';
import type { PreparacaoMigracao } from '../../../src/database/migracoes/executor.js';
import { tocarNaPreparacao } from '../../../src/database/migracoes/ressincronizar-empresa.js';
import { posMigracaoSemAdmin } from '../../../src/plataforma/provisionamento.js';
import type { Servicos } from '../../../src/servicos.js';
import { consultar } from '../../integracao/ambiente.js';
import { acrescentarMigracao, copiarPastaMigracoes } from '../../integracao/journal-teste.js';

/** As tags de teste do ensaio, na ordem em que entram no journal (o heartbeat do `servidor.ts` as conhece). */
export const TAGS_ENSAIO_MIGRACAO = {
  a: '9001_e2e_ressinc_pessoa_relevante',
  b1: '9002_e2e_ressinc_preco_sem_versao',
  b2: '9003_e2e_ressinc_preco_tocado',
} as const;

/** O registro de teste (tag → fluxos): só as duas que mandam o comando; a `b2` desce pela versão nova. */
const REGISTRO_ENSAIO: Readonly<Record<string, readonly Fluxo[]>> = {
  [TAGS_ENSAIO_MIGRACAO.a]: ['pessoas'],
  [TAGS_ENSAIO_MIGRACAO.b1]: ['catalogo'],
};

/** Nome inventado da pessoa do caso (a). */
export const NOME_PESSOA_ENSAIO_MIGRACAO = 'CLIENTE MIGRACAO E2E';
/** O preço que a migração do caso (b) grava no produto do estado. */
const PRECO_MIGRACAO = '5.20';

export interface OpcoesEnsaioMigracao {
  codigoEmpresa: number;
  nomeBanco: string;
  servicos: Servicos;
  /** O produto do estado (o do preço). */
  produtoId: string;
}

export interface EnsaioMigracao {
  operacoes: Record<string, () => Promise<Record<string, unknown>>>;
  /** Apaga o journal de teste (idempotente). */
  limpar(): void;
}

const literal = (v: string) => `'${v.replace(/'/g, "''")}'`;

/**
 * As operações do ensaio; o `controle.ts` as roda (as que migram, com a API parada, pelo `comApiParada`). Cada tag
 * entra no journal uma vez: a operação repetida falha (a migração já aplicada não roda de novo).
 */
export function ensaioMigracao(o: OpcoesEnsaioMigracao): EnsaioMigracao {
  let pasta: string | null = null;
  let pessoaId: string | null = null;

  function acrescentar(tag: string, comandos: string): string {
    pasta ??= copiarPastaMigracoes('genesis-e2e-ressinc-');
    acrescentarMigracao(pasta, tag, comandos);
    return pasta;
  }

  async function migrar(tag: string, comandos: string, preparacao?: PreparacaoMigracao) {
    const r = await o.servicos.migrador.migrarTodas({
      pasta: acrescentar(tag, comandos),
      codigos: [o.codigoEmpresa],
      ressincronizar: REGISTRO_ENSAIO,
      ...(preparacao ? { preparacoes: { [tag]: preparacao } } : {}),
      posMigracao: posMigracaoSemAdmin(o.servicos.controle),
    });
    const empresa = r.canarios[0] ?? r.demais[0];
    if (r.falhas || !empresa) throw new Error(`migrar-empresas falhou: ${JSON.stringify(r)}`);
    return { aplicadas: empresa.aplicadas, avisos: empresa.avisos ?? [] };
  }

  return {
    operacoes: {
      '/migracao-preparar': async () => {
        [{ id: pessoaId }] = (await consultar<{ id: string }>(
          o.nomeBanco,
          `insert into pessoas (tipo, nome, busca) values ('PF', $1, $2) returning id`,
          [NOME_PESSOA_ENSAIO_MIGRACAO, NOME_PESSOA_ENSAIO_MIGRACAO.toLowerCase()],
        )) as [{ id: string }];
        return { pessoa_id: pessoaId };
      },
      '/migracao-a': async () => {
        if (!pessoaId) throw new Error('peça /migracao-preparar antes do caso (a)');
        return migrar(
          TAGS_ENSAIO_MIGRACAO.a,
          `insert into pessoas_relevancia_loja (pessoa_id, loja_id, motivo, ultima_ocorrencia_em)
             values (${literal(pessoaId)}, null, 'manual', now());`,
        );
      },
      '/migracao-b1': () =>
        migrar(
          TAGS_ENSAIO_MIGRACAO.b1,
          `alter table produtos disable trigger tg_produtos_versao;
--> statement-breakpoint
update produtos set preco_venda = ${PRECO_MIGRACAO} where id = ${literal(o.produtoId)};
--> statement-breakpoint
alter table produtos enable trigger tg_produtos_versao;`,
        ),
      '/migracao-b2': () =>
        migrar(
          TAGS_ENSAIO_MIGRACAO.b2,
          'select 1;',
          tocarNaPreparacao([{ tabela: 'produtos', filtro: () => sql`t.id = ${o.produtoId}` }]),
        ),
    },
    limpar() {
      if (pasta) rmSync(pasta, { recursive: true, force: true });
      pasta = null;
    },
  };
}
