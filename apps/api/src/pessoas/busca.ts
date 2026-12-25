import { sql } from 'drizzle-orm';

/**
 * Texto de busca (MD 3.5.1 `busca`): nome + apelido + documento, sem acento e em minúsculas. O cadastro do ERP
 * (`pessoas.controller.ts`) e o cadastro rápido do caixa (F3-B37, `sync/handlers/pessoas.ts`) gravam o mesmo.
 */
export const textoBusca = (d: { nome: string; apelido: string | null; cpfCnpj: string | null }) =>
  sql`lower(fn_unaccent(${[d.nome, d.apelido, d.cpfCnpj].filter(Boolean).join(' ')}))`;
