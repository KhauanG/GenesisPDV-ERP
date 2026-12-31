import { readFileSync } from 'node:fs';

/**
 * Lê um vetor de `packages/shared/testes/financeiro/` (F4-B2): os mesmos arquivos que o caixa confere no F4-B26. Fora
 * do build (`*.teste.ts`).
 */
export const lerVetor = <T>(arquivo: string): T =>
  JSON.parse(readFileSync(new URL(`../../testes/financeiro/${arquivo}`, import.meta.url), 'utf8')) as T;
