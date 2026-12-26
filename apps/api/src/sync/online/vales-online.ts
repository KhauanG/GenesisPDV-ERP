/**
 * Consulta e reservas online do vale (Fase 3, F3-B45; SYNC 14.4, 20.3, 20.4, 21.1; MD 3.13.2; D96, D214; README da
 * API › decisão 271). O caixa com internet confirma o saldo na nuvem e reserva o valor antes de lançar o pagamento, para
 * outro caixa online não usar o mesmo saldo:
 *
 * - `GET /sync/consultas/vales/:codigo`: o vale (de qualquer loja da empresa), o saldo, o reservado e o disponível, a
 *   validade, a `versao` e o `exige_conferencia`; **nunca** o `conferencia_hash` (D214);
 * - `POST /sync/consultas/vales/:id/reservar`: confere os 4 dígitos (quando a loja exige e o vale tem o resumo) **antes**
 *   de travar o vale, trava o vale (`travarVales`, a mesma trava do push) e grava a reserva `ativa` por 10 min, se o
 *   disponível (o saldo menos as reservas ativas dos **outros** pagamentos) cobre o valor; senão `409
 *   SALDO_INSUFICIENTE`. O mesmo pagamento do mesmo terminal refaz a reserva com o valor novo;
 * - `PUT …/reservas/:pagamento_venda_id/em-uso`: o pagamento foi gravado no caixa; a reserva vale até
 *   `pdv.dias_max_offline` dias (7 com a chave nula, D35), para o caixa que cai offline não perder o saldo;
 * - `DELETE …/reservas/:pagamento_venda_id`: o pagamento removido no caixa; a reserva ativa passa a `liberada`.
 *
 * As três que gravam passam pela idempotência do F3-B6 (`atenderOnline`) e **não** declaram `travaVersao`: só gravam
 * `reservas_vale`, que não desce (a rota futura que gravar tabela que desce declara, e a 7300001 vem antes da linha de
 * `requisicoes_terminal`, decisão 225). A ordem das travas é sempre o vale antes da reserva (SYNC 14.4, F3-B41).
 *
 * A conferência recusada (ausente, errada ou acima do limite de erros) desfaz a transação da idempotência; por isso o
 * contador de erros (na memória da instância, `limites-online.ts`) e a auditoria `vale_conferencia_recusada` são
 * gravados **fora** dela, pelo `registrarRecusaConferencia` que o controller chama no erro (`RotaOnline.aoFalhar`).
 *
 * A expiração (`expirarReservasVencidas`) roda na tarefa por minuto (`manutencao-online.ts`); o `reservas_vale_em_uso`
 * do heartbeat (`estenderReservasEmUso`) faz o mesmo que o `em-uso`, numa transação à parte.
 */
import {
  conferirCodigoConferenciaVale,
  DIAS_RESERVA_EM_USO_PADRAO,
  RESERVA_VALE_TTL_MINUTOS,
  type ReservarVale,
  type RespostaConsultaVale,
  type RespostaReservaVale,
} from '@genesis/shared';
import { sql } from 'drizzle-orm';
import { uuidv7 } from 'uuidv7';
import type { AuditoriaService } from '../../auditoria/auditoria.service.js';
import { lerConfiguracao } from '../../configuracoes/valores.js';
import type { DbEmpresa, Tenancy } from '../../tenancy/tenancy.js';
import type { ContextoOnline } from '../atendimento.js';
import { ErroSync } from '../erros.js';
import { travarVales } from '../handlers/vales.js';
import type { TerminalAutenticado } from '../terminal.js';
import {
  bloqueioConferencia,
  chaveErrosTerminal,
  chaveErrosVale,
  errosConferenciaVale,
} from './limites-online.js';

/** A chave da loja que exige os 4 dígitos (D96; catálogo `configuracoes.ts`). */
export const CHAVE_VALE_EXIGE_CONFERENCIA = 'pdv.vale_exige_conferencia';
/** Os dias da reserva em uso (D35; nula = `DIAS_RESERVA_EM_USO_PADRAO`). */
export const CHAVE_DIAS_MAX_OFFLINE = 'pdv.dias_max_offline';

/** As operações das rotas que gravam (vão para `requisicoes_terminal.endpoint`). */
export const OPERACOES_RESERVA_VALE = {
  reservar: 'POST /sync/consultas/vales/:id/reservar',
  emUso: 'PUT /sync/consultas/vales/:id/reservas/:pagamento_venda_id/em-uso',
  liberar: 'DELETE /sync/consultas/vales/:id/reservas/:pagamento_venda_id',
} as const;

/**
 * O corpo da reserva como entra no resumo da idempotência (`RotaOnline.resumo`): **sem** a `conferencia`. O resumo
 * (`requisicoes_terminal.corpo_sha256`) é um SHA-256 simples, gravado na mesma linha da resposta, que traz todos os
 * outros campos do corpo: com os 4 dígitos dentro, 10.000 SHA-256 os achariam em milissegundos na cópia do banco ou do
 * backup, sem o custo do PBKDF2 do `conferencia_hash` (D96; README da API › decisão 224). Os dígitos não mudam o efeito gravado: a
 * repetição com o mesmo id e outro código devolve a mesma reserva, o efeito já feito pelo próprio terminal.
 */
export function corpoReservaNoResumo(corpo: unknown): unknown {
  if (corpo === null || typeof corpo !== 'object' || Array.isArray(corpo)) return corpo;
  const { conferencia: _conferencia, ...resto } = corpo as Record<string, unknown>;
  return resto;
}

/** Linhas apagadas por transação na expiração (as reservas vencidas mais antigas primeiro). */
export const LOTE_EXPIRACAO_RESERVAS = 5_000;

export type MotivoRecusaConferencia = 'ausente' | 'errada' | 'limite';

/**
 * A conferência recusada na reserva (D214): o `ErroSync` que vai ao caixa (422 `CONFERENCIA_INVALIDA` ou 429
 * `LIMITE_TAXA`), com o que o `registrarRecusaConferencia` grava fora da transação desfeita. Nunca os dígitos.
 */
export class ErroConferenciaVale extends ErroSync {
  constructor(
    readonly valeId: string,
    readonly codigoVale: string,
    readonly motivo: MotivoRecusaConferencia,
    retryAfter?: { segundos: number; escopo: 'vale' | 'terminal' },
  ) {
    super(
      motivo === 'limite' ? 'LIMITE_TAXA' : 'CONFERENCIA_INVALIDA',
      motivo === 'limite'
        ? retryAfter?.escopo === 'terminal'
          ? 'Muitos códigos de conferência errados neste caixa. Aguarde e tente de novo.'
          : 'Muitos códigos de conferência errados neste vale. Aguarde e tente de novo.'
        : motivo === 'ausente'
          ? 'Este vale exige o código de conferência de 4 dígitos.'
          : 'Código de conferência do vale não confere.',
      motivo === 'limite' ? { vale_id: valeId, escopo: retryAfter?.escopo } : { vale_id: valeId },
      motivo === 'limite' ? { 'Retry-After': String(retryAfter?.segundos ?? 60) } : {},
    );
  }
}

interface LinhaReserva extends Record<string, unknown> {
  id: string;
  vale_id: string;
  terminal_id: string;
  venda_id: string;
  pagamento_venda_id: string;
  valor: string;
  status: 'ativa' | 'consumida' | 'liberada' | 'expirada';
  expira_em: Date;
  em_uso_desde: Date | null;
  viva: boolean;
}

const COLUNAS_RESERVA = sql`id, vale_id, terminal_id, venda_id, pagamento_venda_id, valor::text as valor, status,
  expira_em, em_uso_desde, (status = 'ativa' and expira_em > now()) as viva`;

/**
 * O saldo do vale e o disponível para um pagamento: o saldo menos as reservas ativas e não vencidas dos **outros**
 * pagamentos (MD 3.13.2). Chamar com o vale travado. `cabe` diz se `valor` cabe nele.
 */
async function disponivelPara(
  tx: DbEmpresa,
  valeId: string,
  pagamentoId: string,
  valor: string,
): Promise<{ saldo: string; disponivel: string; cabe: boolean }> {
  const { rows } = await tx.execute<{ saldo: string; disponivel: string; cabe: boolean }>(sql`
    select v.saldo::text as saldo,
           (v.saldo - o.reservado)::numeric(15,2)::text as disponivel,
           (${valor}::numeric <= v.saldo - o.reservado) as cabe
      from vales v
      cross join lateral (
        select coalesce(sum(r.valor), 0) as reservado
          from reservas_vale r
         where r.vale_id = v.id and r.status = 'ativa' and r.expira_em > now()
           and r.pagamento_venda_id <> ${pagamentoId}) o
     where v.id = ${valeId}`);
  return rows[0]!;
}

/** O disponível sem sinal (o saldo negativo, ou já todo reservado, não tem disponível). */
const semSinal = (v: string) => (v.startsWith('-') ? '0.00' : v);

/** A resposta das rotas que gravam: a reserva como ficou e o vale depois dela. */
async function resposta(tx: DbEmpresa, r: LinhaReserva): Promise<RespostaReservaVale> {
  const { rows } = await tx.execute<{ saldo: string; disponivel: string }>(sql`
    select v.saldo::text as saldo,
           (v.saldo - coalesce((select sum(x.valor) from reservas_vale x
                                 where x.vale_id = v.id and x.status = 'ativa' and x.expira_em > now()), 0)
           )::numeric(15,2)::text as disponivel
      from vales v where v.id = ${r.vale_id}`);
  return {
    reserva_id: r.id,
    vale_id: r.vale_id,
    venda_id: r.venda_id,
    pagamento_venda_id: r.pagamento_venda_id,
    valor: r.valor,
    status: r.status,
    expira_em: new Date(r.expira_em).toISOString(),
    em_uso_desde: r.em_uso_desde ? new Date(r.em_uso_desde).toISOString() : null,
    saldo: rows[0]!.saldo,
    disponivel: semSinal(rows[0]!.disponivel),
  };
}

/** Os dias da reserva em uso na loja do terminal (D35). */
async function diasEmUso(tx: DbEmpresa, lojaId: string): Promise<number> {
  const dias = await lerConfiguracao<number | null>(tx, CHAVE_DIAS_MAX_OFFLINE, lojaId);
  return typeof dias === 'number' && dias > 0 ? dias : DIAS_RESERVA_EM_USO_PADRAO;
}

const naoEncontrado = (mensagem: string, detalhes: Record<string, unknown>) =>
  new ErroSync('NAO_ENCONTRADO', mensagem, detalhes);

const divergente = (mensagem: string, detalhes: Record<string, unknown>) =>
  new ErroSync('RESERVA_DIVERGENTE', mensagem, detalhes);

export class ValesOnline {
  constructor(
    private readonly tenancy: Tenancy,
    private readonly auditoria: AuditoriaService,
  ) {}

  /** `GET /sync/consultas/vales/:codigo` (só leitura, fora da idempotência). */
  async consultar(terminal: TerminalAutenticado, codigo: string): Promise<RespostaConsultaVale> {
    return this.tenancy.cx().consulta(async (db) => {
      const { rows } = await db.execute<{
        id: string;
        codigo: string;
        tipo: RespostaConsultaVale['tipo'];
        status: RespostaConsultaVale['status'];
        saldo: string;
        reservado: string;
        disponivel: string;
        validade: string;
        versao: string;
        tem_conferencia: boolean;
      }>(sql`
        select v.id, v.codigo, v.tipo, v.status, v.saldo::text as saldo, v.validade::text as validade,
               v.versao::text as versao, v.conferencia_hash is not null as tem_conferencia,
               r.reservado::numeric(15,2)::text as reservado,
               greatest(v.saldo - r.reservado, 0)::numeric(15,2)::text as disponivel
          from vales v
          cross join lateral (
            select coalesce(sum(x.valor), 0) as reservado from reservas_vale x
             where x.vale_id = v.id and x.status = 'ativa' and x.expira_em > now()) r
         where v.codigo = ${codigo} and v.excluido_em is null`);
      const v = rows[0];
      // `detalhes.codigo` separa este 404 do da rota que a API antiga não tem (o caixa segue pelo espelho).
      if (!v) throw naoEncontrado('Vale não encontrado na nuvem.', { codigo });
      const exige =
        v.tem_conferencia &&
        (await lerConfiguracao<boolean>(db, CHAVE_VALE_EXIGE_CONFERENCIA, terminal.lojaId)) !== false;
      return {
        agora_servidor: new Date().toISOString(),
        id: v.id,
        codigo: v.codigo,
        tipo: v.tipo,
        status: v.status,
        saldo: v.saldo,
        reservado: v.reservado,
        disponivel: v.disponivel,
        validade: v.validade,
        versao: Number(v.versao),
        exige_conferencia: exige,
      };
    });
  }

  /**
   * `POST …/:id/reservar`, dentro da transação da idempotência. Ordem: o vale lido sem trava; a conferência (o limite
   * de erros antes do resumo, D214); o vale travado; a reserva do mesmo pagamento (travada); o disponível; a gravação.
   */
  async reservar(
    { terminal, corpo, tx }: ContextoOnline<ReservarVale>,
    valeId: string,
  ): Promise<RespostaReservaVale> {
    const { rows: lidos } = await tx.execute<{ codigo: string; conferencia_hash: string | null }>(sql`
      select codigo, conferencia_hash from vales where id = ${valeId} and excluido_em is null`);
    const lido = lidos[0];
    if (!lido) throw naoEncontrado('Vale não encontrado na nuvem.', { vale_id: valeId });

    // D96/D214: os 4 dígitos conferidos na nuvem, antes da trava do vale (o PBKDF2 não segura a linha travada).
    if (
      lido.conferencia_hash &&
      (await lerConfiguracao<boolean>(tx, CHAVE_VALE_EXIGE_CONFERENCIA, terminal.lojaId)) !== false
    ) {
      const bloqueio = bloqueioConferencia(valeId, terminal.terminalId);
      if (bloqueio) throw new ErroConferenciaVale(valeId, lido.codigo, 'limite', bloqueio);
      if (!corpo.conferencia) throw new ErroConferenciaVale(valeId, lido.codigo, 'ausente');
      if (!(await conferirCodigoConferenciaVale(lido.codigo, corpo.conferencia, lido.conferencia_hash))) {
        throw new ErroConferenciaVale(valeId, lido.codigo, 'errada');
      }
    }

    const travados = await travarVales(tx, [valeId]);
    const vale = travados.get(valeId)!;

    const { rows: existentes } = await tx.execute<LinhaReserva>(sql`
      select ${COLUNAS_RESERVA} from reservas_vale where pagamento_venda_id = ${corpo.pagamento_venda_id} for update`);
    const existente = existentes[0];
    if (
      existente &&
      (existente.terminal_id !== terminal.terminalId ||
        existente.vale_id !== valeId ||
        existente.venda_id !== corpo.venda_id)
    ) {
      throw divergente('O pagamento já tem a reserva de outro caixa, vale ou venda.', {
        pagamento_venda_id: corpo.pagamento_venda_id,
        motivo: 'outra_reserva',
      });
    }
    if (existente?.status === 'consumida') {
      throw divergente('A venda deste pagamento já chegou à nuvem e baixou o vale.', {
        pagamento_venda_id: corpo.pagamento_venda_id,
        motivo: 'consumida',
      });
    }
    const { rows: baixados } = await tx.execute(sql`
      select 1 from movimentos_vale where pagamento_venda_id = ${corpo.pagamento_venda_id} and tipo = 'utilizacao'
       limit 1`);
    if (baixados.length) {
      throw divergente('A venda deste pagamento já chegou à nuvem e baixou o vale.', {
        pagamento_venda_id: corpo.pagamento_venda_id,
        motivo: 'consumida',
      });
    }

    const d = await disponivelPara(tx, valeId, corpo.pagamento_venda_id, corpo.valor);
    if (vale.status === 'cancelado' || !d.cabe) {
      throw new ErroSync(
        'SALDO_INSUFICIENTE',
        vale.status === 'cancelado' ? 'Vale cancelado.' : 'Saldo do vale insuficiente para este valor.',
        {
          vale_id: valeId,
          status: vale.status,
          saldo: d.saldo,
          disponivel: vale.status === 'cancelado' ? '0.00' : semSinal(d.disponivel),
        },
      );
    }

    const ttl = sql`now() + make_interval(mins => ${RESERVA_VALE_TTL_MINUTOS})`;
    const { rows } = existente
      ? await tx.execute<LinhaReserva>(sql`
          update reservas_vale
             set valor = ${corpo.valor}, status = 'ativa', expira_em = ${ttl}, em_uso_desde = null,
                 liberada_em = null, atualizado_em = now()
           where id = ${existente.id}
          returning ${COLUNAS_RESERVA}`)
      : await tx.execute<LinhaReserva>(sql`
          insert into reservas_vale (id, vale_id, terminal_id, venda_id, pagamento_venda_id, valor, status, expira_em)
          values (${uuidv7()}, ${valeId}, ${terminal.terminalId}, ${corpo.venda_id}, ${corpo.pagamento_venda_id},
                  ${corpo.valor}, 'ativa', ${ttl})
          returning ${COLUNAS_RESERVA}`);
    return resposta(tx, rows[0]!);
  }

  /**
   * `PUT …/reservas/:pagamento_venda_id/em-uso`: a reserva viva passa a valer `pdv.dias_max_offline` dias; a vencida
   * (ou já expirada pela tarefa) volta, se o disponível ainda a cobre; a consumida fica como está (a venda já chegou).
   */
  async emUso(
    { terminal, tx }: ContextoOnline<unknown>,
    valeId: string,
    pagamentoId: string,
  ): Promise<RespostaReservaVale> {
    const r = await this.reservaTravada(tx, terminal, valeId, pagamentoId);
    if (r.status === 'consumida') return resposta(tx, r);
    if (r.status === 'liberada') {
      throw divergente('A reserva deste pagamento foi liberada.', {
        pagamento_venda_id: pagamentoId,
        motivo: 'liberada',
      });
    }
    if (!r.viva) {
      const d = await disponivelPara(tx, valeId, pagamentoId, r.valor);
      if (!d.cabe) {
        throw new ErroSync('SALDO_INSUFICIENTE', 'A reserva venceu e o saldo do vale já não cobre o valor.', {
          vale_id: valeId,
          saldo: d.saldo,
          disponivel: semSinal(d.disponivel),
        });
      }
    }
    const dias = await diasEmUso(tx, terminal.lojaId);
    const { rows } = await tx.execute<LinhaReserva>(sql`
      update reservas_vale
         set status = 'ativa', em_uso_desde = coalesce(em_uso_desde, now()),
             expira_em = greatest(case when status = 'ativa' then expira_em end, now() + make_interval(days => ${dias})),
             atualizado_em = now()
       where id = ${r.id}
      returning ${COLUNAS_RESERVA}`);
    return resposta(tx, rows[0]!);
  }

  /** `DELETE …/reservas/:pagamento_venda_id`: a ativa passa a `liberada`; as outras ficam como estão. */
  async liberar(
    { terminal, tx }: ContextoOnline<unknown>,
    valeId: string,
    pagamentoId: string,
  ): Promise<RespostaReservaVale> {
    const r = await this.reservaTravada(tx, terminal, valeId, pagamentoId);
    if (r.status !== 'ativa') return resposta(tx, r);
    const { rows } = await tx.execute<LinhaReserva>(sql`
      update reservas_vale set status = 'liberada', liberada_em = now(), atualizado_em = now()
       where id = ${r.id}
      returning ${COLUNAS_RESERVA}`);
    return resposta(tx, rows[0]!);
  }

  /**
   * O vale travado e a reserva do pagamento **deste terminal** nele, travada (o vale antes da reserva). A de outro
   * terminal é a mesma 404 da que não existe: um caixa não mexe na reserva do outro.
   */
  private async reservaTravada(
    tx: DbEmpresa,
    terminal: TerminalAutenticado,
    valeId: string,
    pagamentoId: string,
  ): Promise<LinhaReserva> {
    const travados = await travarVales(tx, [valeId]);
    if (!travados.has(valeId)) throw naoEncontrado('Vale não encontrado na nuvem.', { vale_id: valeId });
    const { rows } = await tx.execute<LinhaReserva>(sql`
      select ${COLUNAS_RESERVA} from reservas_vale
       where pagamento_venda_id = ${pagamentoId} and vale_id = ${valeId} and terminal_id = ${terminal.terminalId}
       for update`);
    if (!rows[0]) {
      throw naoEncontrado('Reserva não encontrada para este pagamento.', { pagamento_venda_id: pagamentoId });
    }
    return rows[0];
  }

  /**
   * A conferência recusada (D214), fora da transação desfeita: o erro dos dígitos conta no vale e no terminal (o
   * ausente e o do limite não contam), e a auditoria `vale_conferencia_recusada` com o vale e o motivo — nunca os
   * dígitos. Chamado no contexto da empresa do terminal (`RotaOnline.aoFalhar`).
   */
  async registrarRecusaConferencia(terminal: TerminalAutenticado, e: ErroConferenciaVale): Promise<void> {
    if (e.motivo === 'errada') {
      errosConferenciaVale.registrar(chaveErrosVale(e.valeId));
      errosConferenciaVale.registrar(chaveErrosTerminal(terminal.terminalId));
    }
    const errosVale = errosConferenciaVale.quantos(chaveErrosVale(e.valeId));
    const errosTerminal = errosConferenciaVale.quantos(chaveErrosTerminal(terminal.terminalId));
    const motivo = { ausente: 'sem o código', errada: 'código errado', limite: 'limite de erros' }[e.motivo];
    await this.tenancy.cx().transacao(async (tx) => {
      await this.auditoria.registrar(
        tx,
        {
          origem: 'pdv',
          terminalId: terminal.terminalId,
          lojaId: terminal.lojaId,
          ip: terminal.ip,
          requisicaoId: terminal.cabecalhos.requisicaoId,
        },
        {
          acao: 'vale_conferencia_recusada',
          entidade: 'vales',
          registroId: e.valeId,
          localizacao: 'PDV › Pagamento com vale (online)',
          descricao: `Conferência do vale ${e.codigoVale} recusada na reserva online (${motivo})`,
          depois: {
            vale_id: e.valeId,
            codigo_vale: e.codigoVale,
            motivo: e.motivo,
            erros_vale: errosVale,
            erros_terminal: errosTerminal,
          },
        },
      );
    });
  }
}

/**
 * A tarefa por minuto (SYNC 14.4, 20.4): as reservas `ativa` vencidas passam a `expirada`, em lotes. Pega só as linhas
 * livres (`skip locked`): não espera a reserva que uma rota ou um push travou (o vale antes da reserva) e nunca entra
 * num ciclo de travas com eles; a pulada vence no minuto seguinte. A soma do disponível já ignora a vencida
 * (`expira_em > now()`), então o atraso não muda nenhum saldo. `agora` só nos testes (o relógio injetado).
 */
export async function expirarReservasVencidas(
  db: DbEmpresa,
  agora?: Date,
  lote = LOTE_EXPIRACAO_RESERVAS,
): Promise<number> {
  const limite = agora ? sql`${agora.toISOString()}::timestamptz` : sql`now()`;
  const r = await db.execute(sql`
    update reservas_vale r set status = 'expirada', atualizado_em = now()
      from (select id from reservas_vale
             where status = 'ativa' and expira_em <= ${limite}
             order by expira_em
             limit ${lote}
             for update skip locked) v
     where r.id = v.id`);
  return r.rowCount ?? 0;
}

/**
 * `reservas_vale_em_uso` do heartbeat (SYNC 21.1): as reservas **vivas** deste terminal com esses pagamentos passam a
 * valer `pdv.dias_max_offline` dias, como o `em-uso` que falhou. A vencida não volta por aqui (sem o disponível na
 * hora, quem decide é o `PUT …/em-uso`). Numa transação à parte, depois da do heartbeat (que trava a linha do
 * terminal): os vales são travados antes das reservas, em ordem de id.
 */
export async function estenderReservasEmUso(
  tenancy: Tenancy,
  terminal: TerminalAutenticado,
  pagamentoIds: readonly string[],
): Promise<number> {
  const ids = [...new Set(pagamentoIds.map((i) => i.toLowerCase()))];
  if (!ids.length) return 0;
  return tenancy.cx().transacao(async (tx) => {
    const lista = `{${ids.join(',')}}`;
    const filtro = sql`terminal_id = ${terminal.terminalId} and pagamento_venda_id = any(${lista}::uuid[])
      and status = 'ativa' and expira_em > now()`;
    const { rows: reservas } = await tx.execute<{ vale_id: string }>(
      sql`select distinct vale_id from reservas_vale where ${filtro}`,
    );
    if (!reservas.length) return 0;
    await travarVales(
      tx,
      reservas.map((r) => r.vale_id),
    );
    const dias = await diasEmUso(tx, terminal.lojaId);
    const r = await tx.execute(sql`
      update reservas_vale
         set em_uso_desde = coalesce(em_uso_desde, now()),
             expira_em = greatest(expira_em, now() + make_interval(days => ${dias})), atualizado_em = now()
       where ${filtro}`);
    return r.rowCount ?? 0;
  });
}
