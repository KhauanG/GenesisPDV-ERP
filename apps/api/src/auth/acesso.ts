/**
 * Quem pode entrar no ERP (ERP 4.1), escrito uma vez: o login, cada requisição, a renovação da sessão, o "esqueci minha
 * senha" e a conferência do último Master (README da API › decisão 258).
 */
import type { usuarios } from '../database/empresa/schema/index.js';
import { lerHojeNaEmpresa } from '../comum/fuso.js';
import type { DbEmpresa } from '../tenancy/tenancy.js';

type LinhaUsuario = typeof usuarios.$inferSelect;

/**
 * A demissão já vale: a data dela chegou **no fuso da empresa**, o mesmo dia do caixa (o fluxo `acesso`) e da manutenção.
 * Em UTC a pessoa perdia o ERP às 21:00 da véspera. Só consulta o banco para quem tem a data preenchida.
 */
export async function demitido(db: DbEmpresa, u: Pick<LinhaUsuario, 'demissao'>): Promise<boolean> {
  return u.demissao !== null && u.demissao <= (await lerHojeNaEmpresa(db));
}

/** Ativo, não excluído, não totem e não demitido. */
export async function usuarioPodeEntrar(
  db: DbEmpresa,
  u: Pick<LinhaUsuario, 'ativo' | 'excluidoEm' | 'totem' | 'demissao'>,
): Promise<boolean> {
  if (!u.ativo || u.excluidoEm || u.totem) return false;
  return !(await demitido(db, u));
}
