/**
 * O journal de teste das migrações da empresa: uma cópia da pasta `drizzle/empresa` com migrações acrescentadas, para
 * o `MigradorEmpresas` rodar sem tocar na pasta real. Usado pelos testes de integração das migrações
 * (`migracoes.test.ts`, `ressincronizacao-migracao.test.ts`) e pelo ensaio da migração do e2e do PDV
 * (`e2e-pdv/ensaio-restauracao/migracao.ts`).
 */
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PASTA_MIGRACOES_EMPRESA } from '../../src/database/migracoes/journal.js';

/** Copia a pasta `drizzle/empresa` para uma pasta temporária nova (quem chama a apaga no fim). */
export function copiarPastaMigracoes(prefixo: string): string {
  const pasta = mkdtempSync(join(tmpdir(), prefixo));
  cpSync(PASTA_MIGRACOES_EMPRESA, pasta, { recursive: true });
  return pasta;
}

/**
 * Acrescenta uma migração ao journal da cópia (`idx` e `when` depois da última) e grava o `.sql` dela. A tag que já
 * está no journal é recusada: a migração aplicada não roda de novo, e o teste que a repetisse não testaria nada.
 */
export function acrescentarMigracao(pasta: string, tag: string, sql: string): void {
  const caminho = join(pasta, 'meta', '_journal.json');
  const journal = JSON.parse(readFileSync(caminho, 'utf8')) as {
    entries: Array<{ idx: number; when: number; tag: string }>;
  };
  if (journal.entries.some((e) => e.tag === tag))
    throw new Error(`a migração ${tag} já está no journal de teste`);
  const ultima = journal.entries.at(-1)!;
  journal.entries.push({ ...ultima, idx: ultima.idx + 1, when: ultima.when + 1000, tag });
  writeFileSync(caminho, JSON.stringify(journal, null, 2));
  writeFileSync(join(pasta, `${tag}.sql`), sql);
}
