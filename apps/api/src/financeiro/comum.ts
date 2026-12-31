/**
 * O que os arquivos do núcleo do financeiro (Fase 4, F4-B3; README da API › decisão 310) dividem: as dependências de
 * quem chama (auditoria e origem da ação), a **marca interna** da integração, as recusas com código estável e a
 * assertiva da trava de ordenação.
 *
 * O núcleo não abre transação: cada função recebe a de quem chama (`DbEmpresa`), para a tela (F4-B7 em diante) e o
 * gerador da integração (F4-B15 em diante, num savepoint dentro da transação do evento) gravarem juntos o documento e
 * o financeiro, ou nada. O que muda o crédito do cliente (as projeções `saldos_credito_pessoas` e
 * `parcelas_credito_pessoas`, que descem ao caixa) exige a 7300001 já presa **antes** da trava da parcela (plano da
 * Fase 4 › Padrões, "Ordem das travas"): a transação de quem chama usa `travaVersao`.
 */
import { reaisTemplate } from '@genesis/shared';
import { sql } from 'drizzle-orm';
import type { AuditoriaService, OrigemAcao } from '../auditoria/auditoria.service.js';
import { ErroApi } from '../comum/erros.js';
import type { DbEmpresa } from '../tenancy/tenancy.js';

/**
 * A marca do gerador da integração (plano › "O que a mão não desfaz"): só quem importa este símbolo (os geradores das
 * origens automáticas, F4-B13 em diante) cria a conta, a baixa e o movimento das origens da integração, exclui ou
 * cancela a conta delas e estorna a baixa automática. As rotas do ERP nunca o passam: o mesmo pedido vindo da tela
 * recebe 422 `ORIGEM_AUTOMATICA`.
 */
export const INTEGRACAO_FINANCEIRA: unique symbol = Symbol('genesis.integracao-financeira');

/** O que cada função do núcleo recebe além da transação. */
export interface DepsFinanceiro {
  auditoria: AuditoriaService;
  /** Quem fez (o usuário do ERP, o sistema na integração): vai na auditoria e na autoria das linhas. */
  origem: OrigemAcao;
  /** A marca do gerador da integração; ausente nas rotas do ERP. */
  integracao?: typeof INTEGRACAO_FINANCEIRA;
  /**
   * O recálculo do crédito adiado (a importação das contas em aberto, F4-B11): a conta e a baixa só juntam aqui as
   * pessoas cujo crédito mudou, e quem chama refaz todas de uma vez no fim do lote (`recalcularCreditoPessoas`), na
   * mesma transação e com a 7300001 ainda presa. Ausente = o crédito é refeito na hora, como sempre.
   */
  creditoAdiado?: Set<string>;
}

export const ehIntegracao = (deps: DepsFinanceiro): boolean => deps.integracao === INTEGRACAO_FINANCEIRA;

/** O usuário da autoria (`criado_por_id`, `atualizado_por_id`, `usuario_id` do movimento). */
export const usuarioDe = (deps: DepsFinanceiro): string | null => deps.origem.usuarioId ?? null;

/** 422 de regra do financeiro, com o código estável em `detalhes.codigo` (a tela e o gerador leem o código). */
export const regraFinanceira = (codigo: string, mensagem: string, detalhes: Record<string, unknown> = {}) =>
  new ErroApi('REGRA_NEGOCIO', mensagem, { detalhes: { ...detalhes, codigo } });

/** 422 `ORIGEM_AUTOMATICA`: o que a integração gerou desfaz-se pelo documento de origem, não pelo ERP. */
export const origemAutomatica = (mensagem: string) => regraFinanceira('ORIGEM_AUTOMATICA', mensagem);

/**
 * 409 `FINANCEIRO_DIVERGENTE`: a chave de idempotência (`origem`, `origem_id`, `origem_item` da conta; `origem`,
 * `origem_id`, `natureza` do movimento) já existe com outro conteúdo. O gerador o trata como regra quebrada (desfaz só o
 * financeiro e abre o `FINANCEIRO_PENDENTE`, F4-B15); nunca sobrescreve o que já foi gravado.
 */
export const financeiroDivergente = (mensagem: string, detalhes: Record<string, unknown> = {}) =>
  new ErroApi('CONFLITO', mensagem, { detalhes: { ...detalhes, codigo: 'FINANCEIRO_DIVERGENTE' } });

/**
 * A 7300001 (`fn_trava_versao`, MD 1.5) já presa nesta transação: a assertiva de quem grava as projeções que descem
 * (o crédito do cliente). Sem ela, a trava da parcela pegada antes da 7300001 do trigger `fn_versao` faria o ciclo com
 * o push (que pega a 7300001 e depois as linhas). Erro de programação, não do usuário: `Error` comum (500).
 */
export async function exigirTravaVersao(tx: DbEmpresa): Promise<void> {
  // O `pg_advisory_xact_lock(bigint)` aparece no `pg_locks` com os 32 bits altos em `classid`, os baixos em `objid` e
  // `objsubid = 1`.
  const { rows } = await tx.execute<{ presa: boolean }>(sql`
    select exists (select 1 from pg_locks
                    where locktype = 'advisory' and pid = pg_backend_pid() and granted
                      and classid = 0 and objid = 7300001 and objsubid = 1) as presa`);
  if (!rows[0]?.presa)
    throw new Error('Financeiro: o crédito do cliente muda só com a trava de ordenação (7300001) já presa');
}

/** `R$ 1.234,56` para as descrições da auditoria e das recusas (a mesma formatação do recibo). */
export const reais = (valor: string): string => reaisTemplate(valor);

/** Corta o texto no tamanho da coluna (`varchar(n)`). */
export const cortar = (texto: string, max: number): string =>
  texto.length > max ? texto.slice(0, max) : texto;

/** Localização do registro de auditoria (as telas da ERP 14.2 e 14.7; o ERP abre o registro pelo id). */
export const LOCALIZACAO_CONTAS = {
  pagar: 'Financeiro › Contas a pagar',
  receber: 'Financeiro › Contas a receber',
};
export const LOCALIZACAO_CONTAS_CORRENTES = 'Financeiro › Contas correntes';
