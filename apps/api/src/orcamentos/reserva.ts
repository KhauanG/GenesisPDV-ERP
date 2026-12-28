/**
 * A guarda única da reserva online do orçamento para o ERP (F3-B60; PDV 24.1; SYNC 9.20; README da API › decisão 289):
 * enquanto um caixa segura o orçamento (`reservado_ate > now()`), o ERP não o edita, cancela, exclui nem converte. A
 * tela do orçamento (F3-B61) e a conversão no ERP (F3-B62) chamam `exigirSemReservaVigente` com a linha travada, na
 * mesma transação da gravação, para a reserva e a gravação não se cruzarem. A reserva vencida não conta e fica na linha
 * até a próxima reserva, a liberação ou a conversão (não há tarefa que a apague).
 */
import { sql } from 'drizzle-orm';
import { ErroApi } from '../comum/erros.js';
import type { DbEmpresa } from '../tenancy/tenancy.js';

/** A reserva vigente do orçamento: o caixa (número) e até quando. */
export interface ReservaVigenteOrcamento {
  terminalId: string;
  numeroCaixa: number | null;
  reservadoAte: Date;
}

/**
 * A reserva vigente do orçamento, ou nula (sem reserva, vencida, ou orçamento que não existe). `travar` prende a linha
 * do orçamento (`for update`) até o fim da transação: use na gravação, depois da 7300001.
 */
export async function reservaVigenteOrcamento(
  tx: DbEmpresa,
  orcamentoId: string,
  { travar = false }: { travar?: boolean } = {},
): Promise<ReservaVigenteOrcamento | null> {
  const { rows } = await tx.execute<{
    reservado_terminal_id: string | null;
    reservado_ate: Date | string | null;
    vigente: boolean;
    numero_caixa: number | null;
  }>(sql`
    select o.reservado_terminal_id::text as reservado_terminal_id, o.reservado_ate,
           coalesce(o.reservado_ate > now(), false) as vigente, c.numero as numero_caixa
      from orcamentos o
      left join terminais t on t.id = o.reservado_terminal_id
      left join caixas c on c.id = t.caixa_id
     where o.id = ${orcamentoId}
     ${travar ? sql`for update of o` : sql``}`);
  const r = rows[0];
  if (!r?.vigente || !r.reservado_terminal_id || !r.reservado_ate) return null;
  // O `execute` do Drizzle devolve o `timestamptz` como texto do Postgres.
  return {
    terminalId: r.reservado_terminal_id,
    numeroCaixa: r.numero_caixa,
    reservadoAte: new Date(r.reservado_ate),
  };
}

/**
 * Recusa a gravação do ERP no orçamento com a reserva vigente de um caixa: `409 CONFLITO` com
 * `detalhes.motivo = 'orcamento_reservado'`, o número do caixa e até quando (a tela diz "em uso no caixa 02 até 15:40").
 * Trava a linha do orçamento (chamar dentro da transação da gravação, depois da 7300001).
 */
export async function exigirSemReservaVigente(tx: DbEmpresa, orcamentoId: string): Promise<void> {
  const reserva = await reservaVigenteOrcamento(tx, orcamentoId, { travar: true });
  if (!reserva) return;
  const caixa =
    reserva.numeroCaixa === null ? 'um caixa' : `o caixa ${String(reserva.numeroCaixa).padStart(2, '0')}`;
  throw new ErroApi(
    'CONFLITO',
    `Orçamento em uso: ${caixa} o importou e o reservou. Aguarde a venda ou a liberação.`,
    {
      detalhes: {
        motivo: 'orcamento_reservado',
        numero_caixa: reserva.numeroCaixa,
        reservado_ate: reserva.reservadoAte.toISOString(),
      },
    },
  );
}
