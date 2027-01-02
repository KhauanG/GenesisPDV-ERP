/**
 * Dia civil no fuso da empresa (ERP 1.5; `empresa.fuso_horario`) dentro do SQL. A sessão do Postgres não tem fuso
 * configurado (UTC no servidor local e nos gerenciados): `current_date` e `data::timestamptz` virariam o dia às 21:00
 * de Brasília. Uma regra só por empresa: a manutenção que toca e a projeção que desce precisam virar o dia juntas.
 */
import { sql, type SQL } from 'drizzle-orm';
import type { DbEmpresa } from '../tenancy/tenancy.js';

/** O fuso da empresa (`empresa.fuso_horario`; sem a linha, o de Brasília), para o `at time zone` de quem formata. */
export const fusoDaEmpresa: SQL = sql`coalesce((select e.fuso_horario from empresa e limit 1), 'America/Sao_Paulo')`;

/** Hoje (`date`) no fuso da empresa. */
export const hojeNaEmpresa: SQL = sql`(now() at time zone ${fusoDaEmpresa})::date`;

/** Meia-noite da data (`date`) no fuso da empresa, como instante (`timestamptz`). */
export const inicioDoDiaNaEmpresa = (data: SQL): SQL =>
  sql`(${data}::timestamp at time zone ${fusoDaEmpresa})`;

/** Hoje (`AAAA-MM-DD`) no fuso da empresa, para a comparação feita fora do SQL. */
export async function lerHojeNaEmpresa(db: DbEmpresa): Promise<string> {
  const { rows } = await db.execute<{ hoje: string }>(sql`select ${hojeNaEmpresa}::text as hoje`);
  return rows[0]!.hoje;
}

/**
 * O fuso da loja (`lojas.fuso_horario`), para o dia do financeiro (Fase 4, F4-B3; plano da Fase 4 › Padrões, "Atrasada
 * é derivada"): a Atrasada, o vencimento, a data da baixa e o atraso do crédito contam no fuso da loja da conta. Sem
 * loja (`null`) ou com a loja que não existe, o da empresa. `lojaId` é o parâmetro ou uma expressão SQL (a coluna de
 * quem consulta, `c.loja_id`).
 */
export const fusoDaLoja = (lojaId: string | SQL | null): SQL =>
  lojaId === null
    ? fusoDaEmpresa
    : sql`coalesce((select l.fuso_horario from lojas l where l.id = ${lojaId}), ${fusoDaEmpresa})`;

/** Hoje (`date`) no fuso da loja (o da empresa sem loja). */
export const hojeNaLoja = (lojaId: string | SQL | null): SQL =>
  sql`(now() at time zone ${fusoDaLoja(lojaId)})::date`;

/** O dia (`date`) de um instante (`timestamptz`) no fuso da loja (o da empresa sem loja). */
export const diaNaLoja = (instante: SQL, lojaId: string | SQL | null): SQL =>
  sql`(${instante} at time zone ${fusoDaLoja(lojaId)})::date`;

/** Hoje (`AAAA-MM-DD`) no fuso da loja, para a comparação feita fora do SQL (o `situacaoParcela` do shared). */
export async function lerHojeNaLoja(db: DbEmpresa, lojaId: string | null): Promise<string> {
  const { rows } = await db.execute<{ hoje: string }>(sql`select ${hojeNaLoja(lojaId)}::text as hoje`);
  return rows[0]!.hoje;
}

/**
 * O dia (`AAAA-MM-DD`) de um instante no fuso da loja, lido do banco (o fuso é o da loja gravada): o dia do documento
 * que o retroativo tem de repetir igual (a devolução pelo ERP, F4-B19), nunca o "hoje" de quem reprocessa.
 */
export async function lerDiaNaLoja(db: DbEmpresa, instante: Date, lojaId: string | null): Promise<string> {
  const { rows } = await db.execute<{ dia: string }>(
    sql`select ${diaNaLoja(sql`${instante.toISOString()}::timestamptz`, lojaId)}::text as dia`,
  );
  return rows[0]!.dia;
}
