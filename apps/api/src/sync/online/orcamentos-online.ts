/**
 * Consulta e reserva online do orçamento (Fase 3, F3-B60; SYNC 1.4, 9.20, 16.2, 20.4; PDV 24.1, 24.3; D255; README da
 * API › decisão 289). O caixa com internet confirma na nuvem que o orçamento ainda pode ser importado e o reserva por
 * 2 h antes de abrir a venda, para outro caixa online não convertê-lo e o ERP não o editar, cancelar, excluir ou
 * converter enquanto isso (a regra de canal único da SYNC 9.20, aplicada ao orçamento pela PDV 24.1):
 *
 * - `GET /sync/consultas/orcamentos/:codigo`: o orçamento **da loja do terminal** pelo código (`ORC00321`, `321`), com o
 *   status, `ativo`, `excluido`, a validade (`vencido` no fuso da loja), a conversão, a reserva vigente e a `versao`. Os
 *   itens o caixa lê do espelho (fluxo `operacao`); a `versao` diz se o espelho está atrasado;
 * - `POST /sync/consultas/orcamentos/:id/reservar`: `reservado_terminal_id` = o terminal e `reservado_ate = now() + 2 h`.
 *   Outro terminal com a reserva vigente, ou o orçamento convertido, cancelado, inativo ou excluído → `409
 *   ORCAMENTO_INDISPONIVEL` com `detalhes.motivo`. O vencido reserva (importa recalculando, PDV 24.1). O **mesmo
 *   terminal** renova (outro `X-Requisicao-Id`), sem 409;
 * - `DELETE /sync/consultas/orcamentos/:id/reservar`: solta a reserva **do próprio terminal** (vigente ou vencida);
 *   idempotente, e a de outro terminal fica como está (a resposta mostra a reserva de quem segura).
 *
 * O fim por tempo não tem tarefa: a reserva vale enquanto `reservado_ate > now()` (a vencida fica na linha até a próxima
 * reserva, a liberação ou a conversão, e todo leitor a trata como sem reserva, `reservaVigenteOrcamento`). As duas que
 * gravam passam pela idempotência do F3-B6 (`atenderOnline`) **com** `travaVersao`: `orcamentos` desce (a reserva vai aos
 * caixas da loja), então a 7300001 vem antes da linha de `requisicoes_terminal` e da linha do orçamento, na mesma ordem
 * do push (`orcamento.convertido` trava o orçamento depois da 7300001; decisão 225). Fora do T13: a API antiga responde
 * 404 sem `detalhes` e o caixa segue pelo espelho; os 404 daqui trazem `detalhes`.
 */
import {
  RESERVA_ORCAMENTO_TTL_HORAS,
  type MotivoOrcamentoIndisponivel,
  type RespostaOrcamentoOnline,
} from '@genesis/shared';
import { sql, type SQL } from 'drizzle-orm';
import type { DbEmpresa, Tenancy } from '../../tenancy/tenancy.js';
import type { ContextoOnline } from '../atendimento.js';
import { ErroSync } from '../erros.js';
import type { TerminalAutenticado } from '../terminal.js';

/** As operações das rotas que gravam (vão para `requisicoes_terminal.endpoint`). */
export const OPERACOES_RESERVA_ORCAMENTO = {
  reservar: 'POST /sync/consultas/orcamentos/:id/reservar',
  liberar: 'DELETE /sync/consultas/orcamentos/:id/reservar',
} as const;

interface LinhaOrcamentoOnline extends Record<string, unknown> {
  id: string;
  codigo: number;
  status: RespostaOrcamentoOnline['status'];
  ativo: boolean;
  excluido: boolean;
  data: string;
  dias_validade: number;
  valido_ate: string;
  vencido: boolean;
  venda_id: string | null;
  convertido_em: Date | string | null;
  reservado_terminal_id: string | null;
  reservado_ate: Date | string | null;
  reserva_vigente: boolean;
  reserva_numero_caixa: number | null;
  versao: string;
}

/** O orçamento da loja do terminal como as três rotas o mostram; `travar` prende a linha do orçamento. */
async function lerOrcamento(
  db: DbEmpresa,
  lojaId: string,
  filtro: SQL,
  travar = false,
): Promise<LinhaOrcamentoOnline | undefined> {
  const { rows } = await db.execute<LinhaOrcamentoOnline>(sql`
    select o.id::text as id, o.codigo, o.status, o.ativo, o.excluido_em is not null as excluido,
           o.data::text as data, o.dias_validade, o.valido_ate::text as valido_ate,
           o.valido_ate < (now() at time zone l.fuso_horario)::date as vencido,
           o.venda_id::text as venda_id, o.convertido_em,
           o.reservado_terminal_id::text as reservado_terminal_id, o.reservado_ate,
           coalesce(o.reservado_ate > now(), false) as reserva_vigente,
           c.numero as reserva_numero_caixa, o.versao::text as versao
      from orcamentos o
      join lojas l on l.id = o.loja_id
      left join terminais t on t.id = o.reservado_terminal_id
      left join caixas c on c.id = t.caixa_id
     where ${filtro} and o.loja_id = ${lojaId}
     ${travar ? sql`for update of o` : sql``}`);
  return rows[0];
}

/** O instante como o caixa lê (o `execute` do Drizzle devolve `timestamptz` como texto do Postgres). */
const iso = (v: Date | string) => new Date(v).toISOString();

function resposta(o: LinhaOrcamentoOnline, terminal: TerminalAutenticado): RespostaOrcamentoOnline {
  return {
    agora_servidor: new Date().toISOString(),
    id: o.id,
    codigo: o.codigo,
    status: o.status,
    ativo: o.ativo,
    excluido: o.excluido,
    data: o.data,
    dias_validade: o.dias_validade,
    valido_ate: o.valido_ate,
    vencido: o.vencido,
    venda_id: o.venda_id,
    convertido_em: o.convertido_em ? iso(o.convertido_em) : null,
    reserva:
      o.reserva_vigente && o.reservado_ate
        ? {
            propria: o.reservado_terminal_id === terminal.terminalId,
            numero_caixa: o.reserva_numero_caixa ?? 0,
            reservado_ate: iso(o.reservado_ate),
          }
        : null,
    versao: Number(o.versao),
  };
}

/** Por que o orçamento não pode ser reservado por este terminal (nulo: pode; o vencido pode). */
function motivoIndisponivel(o: LinhaOrcamentoOnline, terminalId: string): MotivoOrcamentoIndisponivel | null {
  if (o.excluido) return 'excluido';
  if (o.status === 'convertido') return 'convertido';
  if (o.status === 'cancelado') return 'cancelado';
  if (!o.ativo) return 'inativo';
  if (o.reserva_vigente && o.reservado_terminal_id !== terminalId) return 'reservado';
  return null;
}

const MENSAGENS_INDISPONIVEL: Record<MotivoOrcamentoIndisponivel, string> = {
  reservado: 'Orçamento em uso em outro caixa.',
  convertido: 'Orçamento já convertido em venda.',
  cancelado: 'Orçamento cancelado.',
  inativo: 'Orçamento inativo.',
  excluido: 'Orçamento excluído.',
};

const naoEncontrado = (mensagem: string, detalhes: Record<string, unknown>) =>
  new ErroSync('NAO_ENCONTRADO', mensagem, detalhes);

export class OrcamentosOnline {
  constructor(private readonly tenancy: Tenancy) {}

  /** `GET /sync/consultas/orcamentos/:codigo` (só leitura, fora da idempotência). */
  async consultar(terminal: TerminalAutenticado, codigo: number): Promise<RespostaOrcamentoOnline> {
    return this.tenancy.cx().consulta(async (db) => {
      const o = await lerOrcamento(db, terminal.lojaId, sql`o.codigo = ${codigo}`);
      // `detalhes.codigo` separa este 404 do da rota que a API antiga não tem (o caixa segue pelo espelho).
      if (!o) throw naoEncontrado('Orçamento não encontrado nesta loja.', { codigo });
      return resposta(o, terminal);
    });
  }

  /**
   * `POST …/:id/reservar`, dentro da transação da idempotência (já com a 7300001): a linha travada, a recusa pelo
   * motivo, a reserva de 2 h (o mesmo terminal renova) e o orçamento relido (a `versao` nova).
   */
  async reservar(
    { terminal, tx }: ContextoOnline<unknown>,
    orcamentoId: string,
  ): Promise<RespostaOrcamentoOnline> {
    const o = await lerOrcamento(tx, terminal.lojaId, sql`o.id = ${orcamentoId}`, true);
    if (!o) throw naoEncontrado('Orçamento não encontrado nesta loja.', { orcamento_id: orcamentoId });
    const motivo = motivoIndisponivel(o, terminal.terminalId);
    if (motivo) {
      throw new ErroSync('ORCAMENTO_INDISPONIVEL', MENSAGENS_INDISPONIVEL[motivo], {
        orcamento_id: orcamentoId,
        motivo,
        ...(motivo === 'reservado'
          ? { numero_caixa: o.reserva_numero_caixa ?? 0, reservado_ate: iso(o.reservado_ate!) }
          : {}),
      });
    }
    await tx.execute(sql`
      update orcamentos
         set reservado_terminal_id = ${terminal.terminalId},
             reservado_ate = now() + make_interval(hours => ${RESERVA_ORCAMENTO_TTL_HORAS})
       where id = ${orcamentoId}`);
    return resposta((await lerOrcamento(tx, terminal.lojaId, sql`o.id = ${orcamentoId}`))!, terminal);
  }

  /**
   * `DELETE …/:id/reservar`: solta a reserva do próprio terminal (vigente ou vencida). A de outro terminal, ou nenhuma,
   * fica como está (idempotente; não grava, a `versao` não muda).
   */
  async liberar(
    { terminal, tx }: ContextoOnline<unknown>,
    orcamentoId: string,
  ): Promise<RespostaOrcamentoOnline> {
    const o = await lerOrcamento(tx, terminal.lojaId, sql`o.id = ${orcamentoId}`, true);
    if (!o) throw naoEncontrado('Orçamento não encontrado nesta loja.', { orcamento_id: orcamentoId });
    if (o.reservado_terminal_id !== terminal.terminalId) return resposta(o, terminal);
    await tx.execute(sql`
      update orcamentos set reservado_terminal_id = null, reservado_ate = null where id = ${orcamentoId}`);
    return resposta((await lerOrcamento(tx, terminal.lojaId, sql`o.id = ${orcamentoId}`))!, terminal);
  }
}
