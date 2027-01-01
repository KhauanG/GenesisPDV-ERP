/**
 * Handlers dos vales avulsos (SYNC 9.17, 10.2, 14.4; MD 3.13.2; F3-B41; D212, D213), agregado `vale`, na v1 e
 * anunciados em `versoes_schema` desde o F3-B53 (release R4, PDV 0.15.0; antes, `anunciada: false`):
 *
 * - `vale.emitido`: a emissão avulsa no caixa (`origem_tipo = 'manual'`). Grava o vale e o movimento de emissão e
 *   lança as utilizações que chegaram antes dele (`lancarUtilizacoesPendentes`). O código tem de ser do terminal (loja
 *   e caixa, dígito verificador) — senão `PAYLOAD_INVALIDO` — e não pode ser de outro vale: `VALE_CODIGO_DUPLICADO`
 *   (o caixa restaurado de um backup, com a sequência dos vales atrasada), que a fila resolve com "Aplicar com novo
 *   código" (o mesmo id, o próximo código do caixa `00` da loja, sem a conferência);
 * - `vale.utilizado`: o resgate do saldo em dinheiro (a saída `devolucao_troca` da gaveta, sem troca). Com o vale
 *   desconhecido (o evento dele ainda não chegou, ou se perdeu numa restauração), o fato fica gravado sem o movimento
 *   do vale (`vale_id` tem FK) e abre o `VALE_DESCONHECIDO`, um por resgate, com o que falta para lançá-lo depois;
 * - `vale.cancelado`: o cancelamento do vale emitido neste terminal: as colunas de cancelamento e o movimento que zera
 *   o saldo que o caixa enxergava.
 *
 * O saldo do vale é sempre a soma dos movimentos (`recalcularSaldoVale`) e o status, derivado dele (F3-Q17: a nuvem
 * nunca vence nem zera um vale sozinha). Toda gravação trava antes a linha do vale (`travarVales`, `for update`, por
 * id), a mesma trava da reserva do caixa online (14.4, F3-B45): o saldo e o status só são lidos aqui no `aplicar`,
 * nunca no `preparar`, e a ordem é sempre o vale antes da reserva. Alertas gravados aqui: `VALE_SALDO_NEGATIVO` e
 * `VALE_INVALIDO_UTILIZADO` (críticos) e `VALE_DESCONHECIDO` (aviso); o painel, o link, a permissão e o "Ciente" pela tela
 * são do F3-B50 (`src/vendas/vales-erp.ts`), e o saldo negativo fecha sozinho com o saldo de volta a ≥ 0. README da API ›
 * decisões 267 e 274.
 */
import {
  ALERTA_FINANCEIRO_PENDENTE,
  ALERTA_VALE_DESCONHECIDO,
  ALERTA_VALE_INVALIDO_UTILIZADO,
  ALERTA_VALE_SALDO_NEGATIVO,
  CAIXA_ERP,
  centavosVale,
  conferirCodigoVale,
  montarCodigoVale,
  payloadValeCanceladoSchema,
  payloadValeEmitidoSchema,
  payloadValeUtilizadoSchema,
  VALE_NUMERO_MAXIMO,
  type LinhaMovimentoVale,
  type LinhaVale,
  type PayloadValeCancelado,
  type PayloadValeEmitido,
  type PayloadValeUtilizado,
} from '@genesis/shared';
import { and, asc, eq, inArray, isNull, sql, type SQL } from 'drizzle-orm';
import { uuidv7 } from 'uuidv7';
import {
  alertas,
  caixas,
  lojas,
  movimentosVale,
  numeracoes,
  terminais,
  vales,
} from '../../database/empresa/schema/index.js';
import {
  aplicarDevolucaoDaGaveta,
  resumoSaidaDeDevolucao,
} from '../../financeiro/integracao/aplicar-estornos.js';
import { garantirNumeracoesLoja } from '../../lojas/numeracoes.js';
import type { DbEmpresa } from '../../tenancy/tenancy.js';
import { ErroRegraEvento } from '../erros.js';
import { dentroDaMargem, ultimoNumeroConhecido } from '../numeracao.js';
import { gravarMovimentos } from './caixa.js';
import {
  agregadoDivergente,
  colunasDivergentes,
  conferirEscopoLinha,
  gravarAlerta,
  registrarAuditoriaPdv,
  type CatalogoHandlers,
  type ContextoHandler,
  type DependenciaEvento,
} from './comum.js';
import { conferirSessaoDoDocumento, resolverAliases, resolverPessoa } from './vendas.js';

const minusculo = (v: string) => v.toLowerCase();
const reais = (v: string) =>
  `R$ ${Number(v).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const caixa2 = (n: number) => String(n).padStart(2, '0');

type LinhaValeGravada = typeof vales.$inferSelect;

/** Resolução do `VALE_SALDO_NEGATIVO` que fecha sozinho quando o saldo volta a zero ou mais (F3-B50; D231). */
export const RESOLUCAO_SALDO_VOLTOU = 'O saldo do vale voltou a zero ou mais.';

/** Resolução dos `VALE_DESCONHECIDO` fechados quando o vale chega (`lancarUtilizacoesPendentes`). */
const RESOLUCAO_VALE_RECEBIDO = 'Vale recebido: a utilização foi lançada no saldo.';

// ---------------------------------------------------------------------------------------------------------------
// Núcleo do vale (também do `troca.registrada`, F3-B43, e do `vasilhame.movimentado` v2 com destino `vale`, F3-B49)

/**
 * Trava as linhas dos vales (`select … for update`), **em ordem de id**: dois eventos com os mesmos vales nunca se
 * travam em ordem trocada (deadlock), e a reserva do caixa online (14.4, F3-B45) pega a mesma trava antes da dela.
 * Devolve as linhas que existem; o vale que a nuvem não tem fica fora do mapa (nada a travar: a trava 7300001 do
 * evento já serializa quem o insere).
 */
export async function travarVales(
  tx: DbEmpresa,
  ids: readonly string[],
): Promise<Map<string, LinhaValeGravada>> {
  const unicos = [...new Set(ids.map(minusculo))].sort();
  if (!unicos.length) return new Map();
  const linhas = await tx
    .select()
    .from(vales)
    .where(inArray(vales.id, unicos))
    .orderBy(asc(vales.id))
    .for('update');
  return new Map(linhas.map((v) => [v.id, v]));
}

/** O saldo e o status recalculados de um vale (`recalcularSaldoVale`). */
export interface SaldoVale {
  saldo: string;
  status: string;
  /** Tipos dos alertas abertos agora (vão no resultado do evento). */
  alertas: string[];
}

/**
 * O movimento do caixa que levou ao recálculo, com o saldo que o caixa enxergava (`saldo_local_antes`, SYNC 9.17) e o
 * da nuvem antes dele: vai para o `VALE_SALDO_NEGATIVO` (`dados.ultimo_movimento`), para o painel mostrar a diferença.
 */
export interface MovimentoComSaldoLocal {
  movimentoValeId: string | null;
  tipo: 'utilizacao' | 'cancelamento';
  terminalId: string;
  saldoLocalAntes: string;
  saldoNuvemAntes: string;
}

/**
 * `vales.saldo` = Σ `movimentos_vale.valor` e o status derivado (F3-Q17): cancelado com `cancelado_em`; saldo zero ou
 * negativo → `utilizado`; senão `ativo` (o `expirado` gravado por outro caminho fica enquanto houver saldo: a nuvem não
 * vence vale sozinha). Saldo negativo abre ou atualiza o `VALE_SALDO_NEGATIVO` (crítico, um por vale), com as
 * utilizações em `dados` e, quando vem (`ultimo`), o movimento do caixa que recalculou com o saldo que o caixa via
 * (`ultimo_movimento`; a atualização sem ele mantém o anterior); quando o saldo volta a zero ou mais, o alerta aberto
 * fecha sozinho (F3-B50; D231). Chamar com a linha do vale já travada (`travarVales`).
 */
export async function recalcularSaldoVale(
  ctx: Pick<ContextoHandler, 'tx'>,
  valeId: string,
  ultimo?: MovimentoComSaldoLocal,
): Promise<SaldoVale> {
  const { tx } = ctx;
  const { rows } = await tx.execute<{
    saldo: string;
    status: string;
    codigo: string;
    loja_emissao_id: string;
    negativo: boolean;
  }>(sql`
    with soma as (select coalesce(sum(valor), 0)::numeric(15,2) as s from movimentos_vale where vale_id = ${valeId})
    update vales v
       set saldo = soma.s,
           status = case when v.cancelado_em is not null then 'cancelado'
                         when soma.s <= 0 then 'utilizado'
                         when v.status = 'expirado' then 'expirado'
                         else 'ativo' end,
           atualizado_em = now()
      from soma
     where v.id = ${valeId}
    returning v.saldo::text as saldo, v.status, v.codigo, v.loja_emissao_id, v.saldo < 0 as negativo`);
  const r = rows[0];
  if (!r) throw new Error(`Vale ${valeId} sumiu durante o recálculo`);
  if (!r.negativo) {
    // F3-B50 (D231): o saldo voltou a zero ou mais (o estorno de uma utilização, o cancelamento do vale pelo ERP ou
    // pelo caixa): o `VALE_SALDO_NEGATIVO` aberto fecha sozinho.
    await tx
      .update(alertas)
      .set({ resolvidoEm: new Date(), resolucao: RESOLUCAO_SALDO_VOLTOU })
      .where(
        and(
          eq(alertas.chaveDeduplicacao, `vale_saldo_negativo:${valeId}`),
          isNull(alertas.resolvidoEm),
          isNull(alertas.excluidoEm),
        ),
      );
    return { saldo: r.saldo, status: r.status, alertas: [] };
  }
  const { rows: usos } = await tx.execute<{
    movimento_vale_id: string;
    venda_id: string | null;
    pagamento_venda_id: string | null;
    troca_id: string | null;
    valor: string;
    terminal_id: string | null;
    ocorrido_em: string;
  }>(sql`
    select id as movimento_vale_id, venda_id, pagamento_venda_id, troca_id, valor::text as valor, terminal_id,
           to_char(ocorrido_em at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as ocorrido_em
      from movimentos_vale
     where vale_id = ${valeId} and tipo = 'utilizacao'
     order by ocorrido_em, id
     limit 50`);
  const mensagem =
    `O saldo do vale ${r.codigo} ficou em ${reais(r.saldo)}: ele foi usado em mais de um caixa sem internet (ou ` +
    'depois de a reserva expirar) acima do que valia. Confira as utilizações nos dados do alerta e combine com o ' +
    'cliente a diferença.';
  const dados = {
    vale_id: valeId,
    codigo: r.codigo,
    saldo: r.saldo,
    utilizacoes: usos,
    ...(ultimo
      ? {
          ultimo_movimento: {
            movimento_vale_id: ultimo.movimentoValeId,
            tipo: ultimo.tipo,
            terminal_id: ultimo.terminalId,
            saldo_local_antes: ultimo.saldoLocalAntes,
            saldo_nuvem_antes: ultimo.saldoNuvemAntes,
          },
        }
      : {}),
  };
  await tx
    .insert(alertas)
    .values({
      tipo: ALERTA_VALE_SALDO_NEGATIVO,
      severidade: 'critico',
      titulo: `Vale ${r.codigo} com saldo negativo`.slice(0, 150),
      mensagem,
      lojaId: r.loja_emissao_id,
      entidade: 'vales',
      registroId: valeId,
      dados,
      chaveDeduplicacao: `vale_saldo_negativo:${valeId}`,
    })
    .onConflictDoUpdate({
      target: alertas.chaveDeduplicacao,
      targetWhere: sql`resolvido_em is null and excluido_em is null`,
      // As chaves novas por cima das do alerta aberto: o `ultimo_movimento` anterior fica quando este não traz outro.
      set: {
        mensagem,
        dados: sql`coalesce(${alertas.dados}, '{}'::jsonb) || ${JSON.stringify(dados)}::jsonb`,
      },
    });
  return { saldo: r.saldo, status: r.status, alertas: [ALERTA_VALE_SALDO_NEGATIVO] };
}

/** Uma utilização a conferir contra o vale (cancelado ou vencido quando foi usada). */
interface UtilizacaoConferida {
  movimentoValeId: string;
  valor: string;
  ocorridoEm: Date;
  /** O terminal que usou o vale: o do evento no resgate direto, o da venda ou do resgate na utilização pendente. */
  terminalId: string | null;
  usuarioId: string | null;
  vendaId?: string | null;
  pagamentoVendaId?: string | null;
  /** O evento que registrou o uso (a venda ou o resgate) na utilização pendente; senão, o evento em aplicação. */
  eventoId?: string | null;
}

/**
 * A loja e o número do caixa de quem usou o vale: o terminal do evento quando é ele (o resgate direto), senão o da
 * utilização (a pendente, lançada pelo evento do emissor: outro caixa, talvez de outra loja). Sem a linha do terminal
 * (não acontece: o terminal do evento aplicado não é apagado), fica o do evento.
 */
async function caixaDaUtilizacao(
  ctx: ContextoHandler,
  terminalId: string | null,
): Promise<{ lojaId: string; numeroCaixa: number }> {
  const { tx, terminal } = ctx;
  if (terminalId && terminalId !== terminal.terminalId) {
    const [t] = await tx
      .select({ lojaId: terminais.lojaId, numeroCaixa: caixas.numero })
      .from(terminais)
      .innerJoin(caixas, eq(caixas.id, terminais.caixaId))
      .where(eq(terminais.id, terminalId));
    if (t) return t;
  }
  return { lojaId: terminal.lojaId, numeroCaixa: terminal.numeroCaixa };
}

/**
 * `VALE_INVALIDO_UTILIZADO` (crítico, SYNC 10.2): a utilização de um vale já cancelado naquela hora, ou vencido pela
 * data local da loja do terminal que o usou (`lojas.fuso_horario`; `caixaDaUtilizacao`). O caixa offline não sabia (ou
 * o supervisor liberou o vencido, F3-Q17): o fato fica, e o alerta mostra o motivo, na loja e com o caixa de quem usou.
 * Um por utilização. Devolve se abriu.
 */
async function alertarValeInvalido(
  ctx: ContextoHandler,
  vale: LinhaValeGravada,
  u: UtilizacaoConferida,
): Promise<boolean> {
  const { tx } = ctx;
  const cancelado = vale.canceladoEm !== null && vale.canceladoEm.getTime() <= u.ocorridoEm.getTime();
  const onde = await caixaDaUtilizacao(ctx, u.terminalId);
  let vencido = false;
  if (!cancelado) {
    const { rows } = await tx.execute<{ vencido: boolean }>(sql`
      select ${vale.validade}::date < (${u.ocorridoEm.toISOString()}::timestamptz at time zone l.fuso_horario)::date
             as vencido
        from lojas l where l.id = ${onde.lojaId}`);
    vencido = rows[0]?.vencido === true;
  }
  if (!cancelado && !vencido) return false;
  const motivo = cancelado ? 'cancelado' : 'vencido';
  return gravarAlerta(tx, {
    tipo: ALERTA_VALE_INVALIDO_UTILIZADO,
    severidade: 'critico',
    titulo: `Vale ${vale.codigo} ${motivo} usado no caixa ${caixa2(onde.numeroCaixa)}`.slice(0, 150),
    mensagem:
      `O vale ${vale.codigo} foi usado (${reais(u.valor.replace('-', ''))}) quando já estava ${motivo}` +
      (cancelado ? '' : ` (validade ${vale.validade})`) +
      ': o caixa estava sem internet ou o supervisor liberou. O valor foi descontado do saldo; confira com o ' +
      'operador e o cliente.',
    lojaId: onde.lojaId,
    entidade: 'vales',
    registroId: vale.id,
    dados: {
      vale_id: vale.id,
      codigo: vale.codigo,
      motivo,
      movimento_vale_id: u.movimentoValeId,
      valor: u.valor,
      ocorrido_em: u.ocorridoEm.toISOString(),
      validade: vale.validade,
      cancelado_em: vale.canceladoEm?.toISOString() ?? null,
      terminal_id: u.terminalId,
      usuario_id: u.usuarioId,
      venda_id: u.vendaId ?? null,
      pagamento_venda_id: u.pagamentoVendaId ?? null,
      evento_id: u.eventoId ?? ctx.evento.evento_id,
      // O evento que lançou a utilização pendente (o do vale), quando não é o do uso.
      ...(u.eventoId && u.eventoId !== ctx.evento.evento_id
        ? { evento_lancamento_id: ctx.evento.evento_id }
        : {}),
    },
    chaveDeduplicacao: `vale_invalido_utilizado:${u.movimentoValeId}`,
  });
}

/** O que `lancarUtilizacoesPendentes` lançou e fechou. */
export interface UtilizacoesLancadas {
  lancadas: number;
  alertasFechados: number;
  alertas: string[];
}

/**
 * As utilizações que chegaram antes do vale (D212): quem insere o vale chama aqui, **na mesma transação** e com a linha
 * do vale travada, e depois recalcula o saldo. Duas fontes:
 *
 * - os pagamentos aprovados com o `vale_id` (`ix_pagamentos_venda_vale_id`, migração 0033) das vendas não canceladas que
 *   nasceram na v3 do `venda.finalizada` (`eventos_recebidos.versao_schema` do evento da finalização; a v1 e a v2 não
 *   tinham o vale como pagamento de saldo) e que ainda não têm a utilização (`uq_movimentos_vale_pagamento`);
 * - os resgates guardados em `dados` dos `VALE_DESCONHECIDO` de origem `resgate`, também os fechados à mão (o
 *   supervisor marcou "ciente" antes de o vale chegar: o dinheiro saiu da gaveta do mesmo jeito), com o id do
 *   movimento que o caixa gerou (o reenvio não lança duas vezes).
 *
 * Fecha os `VALE_DESCONHECIDO` ainda abertos do vale. Uma utilização de vale cancelado ou vencido abre o
 * `VALE_INVALIDO_UTILIZADO`.
 */
export async function lancarUtilizacoesPendentes(
  ctx: ContextoHandler,
  vale: LinhaValeGravada,
): Promise<UtilizacoesLancadas> {
  const { tx } = ctx;
  const valeId = vale.id;
  const { rows: pagamentos } = await tx.execute<{
    pagamento_venda_id: string;
    venda_id: string;
    valor: string;
    terminal_id: string | null;
    operador_id: string;
    ocorrido_em: string;
    evento_id: string | null;
  }>(sql`
    select pv.id as pagamento_venda_id, v.id as venda_id, pv.valor::text as valor, v.terminal_id, v.operador_id,
           coalesce(v.finalizada_em, v.iniciada_em) as ocorrido_em, er.evento_id
      from pagamentos_venda pv
      join vendas v on v.id = pv.venda_id
      -- O evento que gravou a venda: o venda.finalizada aplicado do terminal dela (ix_eventos_recebidos_agregado).
      join lateral (select e.evento_id, e.versao_schema from eventos_recebidos e
                     where e.terminal_id = v.terminal_id and e.agregado_tipo = 'venda' and e.agregado_id = v.id
                       and e.tipo = 'venda.finalizada' and e.status = 'aplicado'
                     order by e.sequencia_terminal limit 1) er on true
     where pv.vale_id = ${valeId}
       and pv.tipo_forma = 'vale'
       and pv.status = 'aprovado'
       and pv.excluido_em is null and v.excluido_em is null
       and v.status <> 'cancelada'
       and er.versao_schema >= 3
       and not exists (select 1 from movimentos_vale mv
                        where mv.pagamento_venda_id = pv.id and mv.tipo = 'utilizacao')
     order by coalesce(v.finalizada_em, v.iniciada_em), pv.id`);
  const { rows: resgates } = await tx.execute<{ dados: Record<string, unknown> }>(sql`
    select a.dados from alertas a
     where a.tipo = ${ALERTA_VALE_DESCONHECIDO}
       and a.excluido_em is null
       and a.dados ->> 'origem' = 'resgate'
       and a.dados ->> 'vale_id' = ${valeId}
       and not exists (select 1 from movimentos_vale mv where mv.id = (a.dados ->> 'movimento_vale_id')::uuid)
     order by a.dados ->> 'ocorrido_em', a.dados ->> 'movimento_vale_id'`);
  const utilizacoes: UtilizacaoConferida[] = [
    ...pagamentos.map((p) => ({
      movimentoValeId: uuidv7(),
      valor: `-${p.valor}`,
      ocorridoEm: new Date(p.ocorrido_em),
      terminalId: p.terminal_id,
      usuarioId: p.operador_id,
      vendaId: p.venda_id,
      pagamentoVendaId: p.pagamento_venda_id,
      eventoId: p.evento_id,
    })),
    ...resgates.map(({ dados: d }) => ({
      movimentoValeId: String(d.movimento_vale_id),
      valor: String(d.valor),
      ocorridoEm: new Date(String(d.ocorrido_em)),
      terminalId: typeof d.terminal_id === 'string' ? d.terminal_id : null,
      usuarioId: typeof d.usuario_id === 'string' ? d.usuario_id : null,
      eventoId: typeof d.evento_id === 'string' ? d.evento_id : null,
    })),
  ];
  const tipos = new Set<string>();
  let lancadas = 0;
  for (const u of utilizacoes) {
    const r = await tx
      .insert(movimentosVale)
      .values({
        id: u.movimentoValeId,
        valeId,
        tipo: 'utilizacao',
        valor: u.valor,
        vendaId: u.vendaId ?? null,
        pagamentoVendaId: u.pagamentoVendaId ?? null,
        trocaId: null,
        terminalId: u.terminalId,
        usuarioId: u.usuarioId,
        ocorridoEm: u.ocorridoEm,
        eventoId: u.eventoId ?? null,
      })
      .onConflictDoNothing()
      .returning({ id: movimentosVale.id });
    if (!r.length) continue;
    lancadas++;
    if (await alertarValeInvalido(ctx, vale, u)) tipos.add(ALERTA_VALE_INVALIDO_UTILIZADO);
  }
  const { rows: fechados } = await tx.execute<{ id: string }>(sql`
    update alertas
       set resolvido_em = now(), resolucao = ${RESOLUCAO_VALE_RECEBIDO}
     where tipo = ${ALERTA_VALE_DESCONHECIDO}
       and dados ->> 'vale_id' = ${valeId}
       and resolvido_em is null and excluido_em is null
    returning id`);
  return { lancadas, alertasFechados: fechados.length, alertas: [...tipos] };
}

// ---------------------------------------------------------------------------------------------------------------
// O vale como pagamento da venda v3 e o estorno no cancelamento (SYNC 10.1, 10.4, 14.4; F3-B42; D212, D215)

/** Resolução do `VALE_DESCONHECIDO` da venda cancelada antes de o vale chegar (`estornarValesDaVenda`). */
const RESOLUCAO_VENDA_CANCELADA = 'Venda cancelada antes de o vale chegar: nenhuma utilização a lançar.';

/**
 * A versão do `venda.finalizada` que gravou a venda `v` (o primeiro aplicado do terminal dela, pelo
 * `ix_eventos_recebidos_agregado`), como subconsulta: nula na venda do ERP. A baixa do vale é só da venda que nasceu na
 * v3 (a v1 e a v2 gravam o pagamento em vale sem baixar nada, F3-B42), também no Reprocessar e nas utilizações
 * pendentes (`lancarUtilizacoesPendentes`, a mesma regra).
 */
export const versaoDaVendaSql = (v: SQL) => sql`(
  select e.versao_schema from eventos_recebidos e
   where e.terminal_id = ${v}.terminal_id and e.agregado_tipo = 'venda' and e.agregado_id = ${v}.id
     and e.tipo = 'venda.finalizada' and e.status = 'aplicado'
   order by e.sequencia_terminal limit 1)`;

/** A venda nasceu na v3 do `venda.finalizada` (`versaoDaVendaSql`): o pagamento em vale dela baixou (ou baixará) o vale. */
export async function vendaNasceuNaV3(tx: DbEmpresa, vendaId: string): Promise<boolean> {
  const { rows } = await tx.execute<{ v3: boolean }>(sql`
    select coalesce(${versaoDaVendaSql(sql.raw('v'))} >= 3, false) as v3 from vendas v where v.id = ${vendaId}`);
  return rows[0]?.v3 === true;
}

/** Um pagamento em vale da venda v3 (`venda.finalizada`, F3-B42). */
export interface PagamentoComVale {
  pagamentoVendaId: string;
  valeId: string;
  valor: string;
  /** "Cancelar e refazer" (PDV 18.3): o pagamento da venda cancelada cuja baixa passa para este. */
  transferidoDeId: string | null;
}

/** Os pagamentos aprovados em vale (`tipo_forma = 'vale'` com o `vale_id`) do payload, só na venda que nasceu na v3. */
export function pagamentosComVale(
  ctx: Pick<ContextoHandler, 'versaoOrigem'>,
  pagamentos: ReadonlyArray<{
    id: string;
    tipo_forma: string;
    valor: string;
    status?: string;
    vale_id?: string | null;
    transferido_de_id?: string | null;
  }>,
): PagamentoComVale[] {
  if (ctx.versaoOrigem < 3) return [];
  return pagamentos
    .filter((pg) => pg.tipo_forma === 'vale' && pg.vale_id && (pg.status ?? 'aprovado') === 'aprovado')
    .map((pg) => ({
      pagamentoVendaId: minusculo(pg.id),
      valeId: minusculo(pg.vale_id!),
      valor: pg.valor,
      transferidoDeId: pg.transferido_de_id ? minusculo(pg.transferido_de_id) : null,
    }));
}

/**
 * Conferência dos pagamentos da venda v3 (F3-B42; SYNC 9.7, 10.4; D215), só leitura, no `preparar` (a v1 e a v2 não
 * baixam vale e continuam como estão):
 *
 * - um critério só para o pagamento que baixa o vale, o de `pagamentosComVale`, do estorno e do ERP: `tipo_forma =
 *   'vale'` com o `vale_id`. O aprovado em vale sem o `vale_id` (não baixaria nada e, no cancelamento, sairia da
 *   gaveta em dinheiro) e o `vale_id` em pagamento de outra forma (baixaria o vale quando ele chegasse, e o
 *   cancelamento devolveria ao vale e em dinheiro) são `PAYLOAD_INVALIDO`;
 * - o `transferido_de_id` ("Cancelar e refazer", PDV 18.3): o pagamento citado é de uma venda **cancelada** do mesmo
 *   caixa, da mesma forma e, no vale, com o mesmo `vale_id` e o mesmo valor, e nenhum outro pagamento (deste payload
 *   ou de outra venda) o cita. Sem isso, a utilização de um pagamento qualquer (de outra loja, de uma venda que
 *   continua finalizada) voltaria ao vale sem cancelamento nenhum. Quem cancelou com `vale_restituido` já devolveu:
 *   a transferência não acha utilização a estornar (`utilizacoesSemEstorno`) e o vale não volta duas vezes.
 */
export async function conferirPagamentosV3(
  { tx, terminal }: Pick<ContextoHandler, 'tx' | 'terminal'>,
  vendaId: string,
  pagamentos: ReadonlyArray<{
    id: string;
    tipo_forma: string;
    valor: string;
    status?: string;
    vale_id?: string | null;
    transferido_de_id?: string | null;
  }>,
): Promise<void> {
  const semVale = pagamentos.filter(
    (pg) => pg.tipo_forma === 'vale' && !pg.vale_id && (pg.status ?? 'aprovado') === 'aprovado',
  );
  if (semVale.length) {
    throw new ErroRegraEvento('PAYLOAD_INVALIDO', 'Pagamento em vale sem o vale_id no venda.finalizada v3.', {
      pagamentos: semVale.map((pg) => minusculo(pg.id)),
    });
  }
  const foraDoVale = pagamentos.filter((pg) => pg.vale_id && pg.tipo_forma !== 'vale');
  if (foraDoVale.length) {
    throw new ErroRegraEvento('PAYLOAD_INVALIDO', 'vale_id em pagamento que não é da forma vale.', {
      pagamentos: foraDoVale.map((pg) => ({ id: minusculo(pg.id), tipo_forma: pg.tipo_forma })),
    });
  }
  const transferidos = pagamentos.filter((pg) => pg.transferido_de_id);
  if (!transferidos.length) return;
  const origens = transferidos.map((pg) => minusculo(pg.transferido_de_id!));
  const { rows } = await tx.execute<{
    id: string;
    tipo_forma: string;
    valor: string;
    vale_id: string | null;
    venda_status: string;
    caixa_id: string | null;
    citado_por_outra: boolean;
  }>(sql`
    select pv.id, pv.tipo_forma, pv.valor::text as valor, pv.vale_id, v.status as venda_status, v.caixa_id,
           exists (select 1 from pagamentos_venda o
                    where o.transferido_de_id = pv.id and o.venda_id <> ${minusculo(vendaId)}) as citado_por_outra
      from pagamentos_venda pv
      join vendas v on v.id = pv.venda_id
     where pv.id = any(${`{${origens.join(',')}}`}::uuid[])`);
  const gravados = new Map(rows.map((r) => [r.id, r]));
  const vistos = new Set<string>();
  const invalidos: Array<{ pagamento_venda_id: string; transferido_de_id: string; motivo: string }> = [];
  for (const pg of transferidos) {
    const origem = minusculo(pg.transferido_de_id!);
    const g = gravados.get(origem);
    const motivo = vistos.has(origem)
      ? 'pagamento de origem citado duas vezes'
      : !g
        ? 'pagamento de origem inexistente'
        : g.caixa_id !== terminal.caixaId
          ? 'pagamento de origem de outro caixa'
          : g.venda_status !== 'cancelada'
            ? 'a venda do pagamento de origem não está cancelada'
            : g.tipo_forma !== pg.tipo_forma
              ? 'pagamento de origem de outra forma'
              : g.citado_por_outra
                ? 'pagamento de origem já transferido para outra venda'
                : pg.tipo_forma === 'vale' && g.vale_id !== minusculo(pg.vale_id ?? '')
                  ? 'pagamento de origem de outro vale'
                  : pg.tipo_forma === 'vale' && centavosVale(g.valor) !== centavosVale(pg.valor)
                    ? 'pagamento de origem com outro valor'
                    : null;
    vistos.add(origem);
    if (motivo) invalidos.push({ pagamento_venda_id: minusculo(pg.id), transferido_de_id: origem, motivo });
  }
  if (invalidos.length) {
    throw new ErroRegraEvento('PAYLOAD_INVALIDO', 'Pagamento transferido de um pagamento que não pode ser.', {
      pagamentos: invalidos,
    });
  }
}

/** As utilizações ainda não estornadas dos pagamentos dados (o estorno do cancelamento e da transferência). */
async function utilizacoesSemEstorno(
  tx: DbEmpresa,
  pagamentoIds: readonly string[],
): Promise<Array<{ valeId: string; pagamentoVendaId: string; vendaId: string | null; valor: string }>> {
  if (!pagamentoIds.length) return [];
  const { rows } = await tx.execute<{
    vale_id: string;
    pagamento_venda_id: string;
    venda_id: string | null;
    valor: string;
  }>(sql`
    select mv.vale_id, mv.pagamento_venda_id, mv.venda_id, mv.valor::text as valor
      from movimentos_vale mv
     where mv.tipo = 'utilizacao'
       and mv.pagamento_venda_id = any(${`{${pagamentoIds.join(',')}}`}::uuid[])
       and not exists (select 1 from movimentos_vale e
                        where e.pagamento_venda_id = mv.pagamento_venda_id and e.tipo = 'estorno_utilizacao')
     order by mv.vale_id, mv.pagamento_venda_id`);
  return rows.map((r) => ({
    valeId: r.vale_id,
    pagamentoVendaId: r.pagamento_venda_id,
    vendaId: r.venda_id,
    valor: r.valor,
  }));
}

/** Quem estorna o vale: a data, o usuário, o terminal e o evento (nulos no cancelamento pelo ERP). */
export interface OrigemEstornoVale {
  ocorridoEm: Date;
  usuarioId: string | null;
  terminalId: string | null;
  eventoId: string | null;
}

/** O que `estornarValesDaVenda` fez. */
export interface ValesEstornados {
  /** Estornos lançados agora (`estorno_utilizacao`), e a soma deles. */
  estornados: number;
  valor: string;
  /** `VALE_DESCONHECIDO` da venda fechados (a utilização pendente que não será lançada). */
  pendentesFechados: number;
  alertas: string[];
}

/**
 * O valor pago em vale volta ao vale (SYNC 10.4; D215): um `estorno_utilizacao` (+valor) por pagamento que baixou o
 * vale e ainda não tem estorno (`uq_movimentos_vale_pagamento`, com o mesmo `pagamento_venda_id`: o cancelamento do
 * caixa, o do ERP e o `CANCELAMENTO_DUPLO` nunca devolvem duas vezes), com o saldo recalculado pela soma. O pagamento
 * cuja utilização ainda está pendente (o vale não chegou) não lança nada: o `VALE_DESCONHECIDO` dos pagamentos de
 * `fecharPendentes` (por padrão, os mesmos) fecha, e `lancarUtilizacoesPendentes` pula a venda cancelada. Trava os vales
 * (por id) antes de gravar: chamar antes das outras escritas do cancelamento (a ordem das travas, 14.4). Também é o
 * estorno da baixa que passa para a venda refeita ("Cancelar e refazer", `transferido_de_id`, sem fechar alerta).
 */
export async function estornarValesDaVenda(
  tx: DbEmpresa,
  pagamentoIds: readonly string[],
  origem: OrigemEstornoVale,
  fecharPendentes: readonly string[] = pagamentoIds,
): Promise<ValesEstornados> {
  const ids = [...new Set(pagamentoIds.map(minusculo))];
  const pendentes = [...new Set(fecharPendentes.map(minusculo))];
  const usos = await utilizacoesSemEstorno(tx, ids);
  await travarVales(
    tx,
    usos.map((u) => u.valeId),
  );
  let estornados = 0;
  let centavos = BigInt(0);
  const recalcular = new Set<string>();
  for (const u of usos) {
    const valor = u.valor.replace('-', '');
    const r = await tx
      .insert(movimentosVale)
      .values({
        valeId: u.valeId,
        tipo: 'estorno_utilizacao',
        valor,
        vendaId: u.vendaId,
        pagamentoVendaId: u.pagamentoVendaId,
        trocaId: null,
        terminalId: origem.terminalId,
        usuarioId: origem.usuarioId,
        ocorridoEm: origem.ocorridoEm,
        eventoId: origem.eventoId,
      })
      .onConflictDoNothing()
      .returning({ id: movimentosVale.id });
    if (!r.length) continue;
    estornados++;
    centavos += centavosVale(valor);
    recalcular.add(u.valeId);
  }
  const tipos = new Set<string>();
  for (const valeId of [...recalcular].sort()) {
    for (const t of (await recalcularSaldoVale({ tx }, valeId)).alertas) tipos.add(t);
  }
  const { rows: fechados } = pendentes.length
    ? await tx.execute<{ id: string }>(sql`
        update alertas
           set resolvido_em = now(), resolucao = ${RESOLUCAO_VENDA_CANCELADA}
         where tipo = ${ALERTA_VALE_DESCONHECIDO}
           and chave_deduplicacao = any(${`{${pendentes.map((id) => `vale_desconhecido:${id}`).join(',')}}`}::text[])
           and resolvido_em is null and excluido_em is null
        returning id`)
    : { rows: [] };
  return {
    estornados,
    valor: centavosParaTexto(centavos),
    pendentesFechados: fechados.length,
    alertas: [...tipos],
  };
}

const centavosParaTexto = (c: bigint) => {
  const negativo = c < BigInt(0);
  const abs = (negativo ? -c : c).toString().padStart(3, '0');
  return `${negativo ? '-' : ''}${abs.slice(0, -2)}.${abs.slice(-2)}`;
};

/** O que `lancarValesDaVenda` fez. */
export interface ValesDaVenda {
  /** Utilizações lançadas agora. */
  utilizacoes: number;
  /** Pagamentos de vale que a nuvem ainda não tem (cada um com o seu `VALE_DESCONHECIDO`). */
  pendentes: number;
  reservasConsumidas: number;
  /** Baixas que passaram da venda cancelada para esta ("Cancelar e refazer"). */
  transferidas: number;
  alertas: string[];
}

/**
 * Os vales que o `lancarValesDaVenda` vai mexer, travados em ordem de id **antes** das outras escritas da venda (o
 * estoque; a ordem das travas, 14.4): o de cada pagamento e o da baixa que passa para ele (`transferido_de_id`).
 */
export async function travarValesDaVenda(
  tx: DbEmpresa,
  pagamentos: readonly PagamentoComVale[],
): Promise<Map<string, LinhaValeGravada>> {
  if (!pagamentos.length) return new Map();
  const transferidos = await utilizacoesSemEstorno(
    tx,
    pagamentos.flatMap((pg) => (pg.transferidoDeId ? [pg.transferidoDeId] : [])),
  );
  return travarVales(tx, [...pagamentos.map((pg) => pg.valeId), ...transferidos.map((u) => u.valeId)]);
}

/**
 * A venda v3 paga com vale (SYNC 10.2, 14.4; F3-B42), com os vales já travados (`travarValesDaVenda`):
 *
 * - vale conhecido: a `utilizacao` (−valor) pelo `uq_movimentos_vale_pagamento` (o reenvio e o Reprocessar não baixam
 *   duas vezes), com o `VALE_INVALIDO_UTILIZADO` do vale cancelado ou vencido e o saldo pela soma (o
 *   `VALE_SALDO_NEGATIVO` do vale usado em dois caixas offline); a reserva do mesmo pagamento passa a `consumida`;
 * - vale desconhecido (D212): o pagamento fica gravado sem o movimento e abre o `VALE_DESCONHECIDO` dele
 *   (`vale_desconhecido:<pagamento_venda_id>`, com o vale, o valor, a hora, o usuário e o evento); quem inserir o vale
 *   lança a utilização (`lancarUtilizacoesPendentes`);
 * - `transferido_de_id` ("Cancelar e refazer", PDV 18.3; SYNC 10.4): a baixa do pagamento da venda cancelada passa para
 *   este (o estorno dela e a utilização deste), sem baixar duas vezes.
 */
export async function lancarValesDaVenda(
  ctx: ContextoHandler,
  venda: { id: string; numeroExibicao: string; operadorId: string; ocorridoEm: Date },
  pagamentos: readonly PagamentoComVale[],
  travados: ReadonlyMap<string, LinhaValeGravada>,
): Promise<ValesDaVenda> {
  const { tx, terminal } = ctx;
  const vendaId = minusculo(venda.id);
  const tipos = new Set<string>();
  const recalcular = new Set<string>();
  let utilizacoes = 0;
  let pendentes = 0;
  let reservasConsumidas = 0;
  let transferidas = 0;
  const caixa = caixa2(terminal.numeroCaixa);
  for (const pg of pagamentos) {
    if (pg.transferidoDeId) {
      const t = await estornarValesDaVenda(
        tx,
        [pg.transferidoDeId],
        {
          ocorridoEm: venda.ocorridoEm,
          usuarioId: venda.operadorId,
          terminalId: terminal.terminalId,
          eventoId: ctx.evento.evento_id,
        },
        [],
      );
      transferidas += t.estornados;
    }
    const vale = travados.get(pg.valeId);
    if (!vale) {
      const novo = await gravarAlerta(tx, {
        tipo: ALERTA_VALE_DESCONHECIDO,
        severidade: 'aviso',
        titulo: `Venda paga com vale desconhecido no caixa ${caixa}`.slice(0, 150),
        mensagem:
          `A venda ${venda.numeroExibicao} do caixa ${caixa} foi paga (${reais(pg.valor)}) com um vale que a nuvem ` +
          'ainda não tem: o evento do vale não chegou (outro caixa sem internet) ou se perdeu numa restauração do ' +
          'caixa. Quando o vale chegar, o valor entra no saldo e o alerta se fecha sozinho.',
        lojaId: terminal.lojaId,
        entidade: 'vendas',
        registroId: vendaId,
        dados: {
          origem: 'venda',
          vale_id: pg.valeId,
          venda_id: vendaId,
          pagamento_venda_id: pg.pagamentoVendaId,
          valor: pg.valor,
          ocorrido_em: venda.ocorridoEm.toISOString(),
          usuario_id: minusculo(venda.operadorId),
          terminal_id: terminal.terminalId,
          evento_id: ctx.evento.evento_id,
        },
        chaveDeduplicacao: `vale_desconhecido:${pg.pagamentoVendaId}`,
      });
      pendentes++;
      if (novo) tipos.add(ALERTA_VALE_DESCONHECIDO);
      continue;
    }
    const u: UtilizacaoConferida = {
      movimentoValeId: uuidv7(),
      valor: `-${pg.valor}`,
      ocorridoEm: venda.ocorridoEm,
      terminalId: terminal.terminalId,
      usuarioId: minusculo(venda.operadorId),
      vendaId,
      pagamentoVendaId: pg.pagamentoVendaId,
    };
    const r = await tx
      .insert(movimentosVale)
      .values({
        id: u.movimentoValeId,
        valeId: pg.valeId,
        tipo: 'utilizacao',
        valor: u.valor,
        vendaId,
        pagamentoVendaId: pg.pagamentoVendaId,
        trocaId: null,
        terminalId: terminal.terminalId,
        usuarioId: u.usuarioId,
        ocorridoEm: venda.ocorridoEm,
        eventoId: ctx.evento.evento_id,
      })
      .onConflictDoNothing()
      .returning({ id: movimentosVale.id });
    if (r.length) {
      utilizacoes++;
      recalcular.add(pg.valeId);
      if (await alertarValeInvalido(ctx, vale, u)) tipos.add(ALERTA_VALE_INVALIDO_UTILIZADO);
    }
    // 14.4: a reserva do caixa online para este pagamento (também a vencida, que deixou de segurar o saldo) é
    // consumida pela venda; o vale já está travado (o vale antes da reserva).
    const { rows: consumidas } = await tx.execute<{ id: string }>(sql`
      update reservas_vale set status = 'consumida', consumida_em = now(), atualizado_em = now()
       where pagamento_venda_id = ${pg.pagamentoVendaId} and status in ('ativa', 'expirada')
      returning id`);
    reservasConsumidas += consumidas.length;
  }
  for (const valeId of [...recalcular].sort()) {
    for (const t of (await recalcularSaldoVale(ctx, valeId)).alertas) tipos.add(t);
  }
  return { utilizacoes, pendentes, reservasConsumidas, transferidas, alertas: [...tipos] };
}

/**
 * A venda nova da troca imediata (SYNC 9.16; F3-B43): a primeira venda não cancelada, nascida na v3, com um pagamento
 * aprovado no vale dado (o vale da troca). Nula se ela ainda não chegou: o `venda.finalizada` dela preenche a
 * `trocas.venda_nova_id` quando chegar (`vincularTrocasImediatas`).
 */
export async function vendaNovaDoVale(tx: DbEmpresa, valeId: string): Promise<string | null> {
  const { rows } = await tx.execute<{ venda_id: string }>(sql`
    select v.id as venda_id
      from pagamentos_venda pv
      join vendas v on v.id = pv.venda_id
     where pv.vale_id = ${minusculo(valeId)} and pv.tipo_forma = 'vale' and pv.status = 'aprovado'
       and pv.excluido_em is null and v.excluido_em is null and v.status <> 'cancelada'
       and ${versaoDaVendaSql(sql.raw('v'))} >= 3
     order by coalesce(v.finalizada_em, v.iniciada_em), v.id
     limit 1`);
  return rows[0]?.venda_id ?? null;
}

/**
 * A venda v3 que paga com o vale de uma troca imediata (SYNC 9.16; F3-B43) é a venda nova dela: preenche
 * `trocas.venda_nova_id` das trocas imediatas cujo vale está entre os pagamentos e que ainda não têm a venda nova, ou
 * cuja venda nova ligada foi cancelada depois ("Cancelar e refazer": a venda refeita paga com o mesmo vale; decisão 269).
 * A `venda_nova_id` só troca de uma venda cancelada para outra (`tg_trocas_transicao`, migração 0034): a regra é a
 * primeira venda v3 **não cancelada** que paga com o vale, qualquer que seja a ordem de chegada. Devolve quantas trocas
 * ligou.
 */
export async function vincularTrocasImediatas(
  tx: DbEmpresa,
  vendaId: string,
  pagamentos: readonly PagamentoComVale[],
): Promise<number> {
  const vales = [...new Set(pagamentos.map((pg) => pg.valeId))];
  if (!vales.length) return 0;
  const { rows } = await tx.execute<{ id: string }>(sql`
    update trocas set venda_nova_id = ${minusculo(vendaId)}
     where vale_id = any(${`{${vales.join(',')}}`}::uuid[]) and resolucao = 'troca_imediata'
       and status = 'registrada' and venda_nova_id is distinct from ${minusculo(vendaId)}
       and (venda_nova_id is null
            or exists (select 1 from vendas v where v.id = trocas.venda_nova_id and v.status = 'cancelada'))
    returning id`);
  return rows.length;
}

/**
 * A venda em andamento cancelada (`venda.cancelada` forma B; SYNC 10.1, 14.4): as reservas ativas dela (pela venda e
 * pelos pagamentos do payload) passam a `liberada`, com os vales travados antes (a ordem das travas).
 */
export async function liberarReservasDaVenda(
  tx: DbEmpresa,
  vendaId: string,
  pagamentoIds: readonly string[],
): Promise<number> {
  const ids = `{${pagamentoIds.map(minusculo).join(',')}}`;
  const filtro = sql`status = 'ativa' and (venda_id = ${minusculo(vendaId)} or pagamento_venda_id = any(${ids}::uuid[]))`;
  const { rows: reservas } = await tx.execute<{ vale_id: string }>(
    sql`select distinct vale_id from reservas_vale where ${filtro}`,
  );
  if (!reservas.length) return 0;
  await travarVales(
    tx,
    reservas.map((r) => r.vale_id),
  );
  const { rows } = await tx.execute<{ id: string }>(sql`
    update reservas_vale set status = 'liberada', liberada_em = now(), atualizado_em = now()
     where ${filtro}
    returning id`);
  return rows.length;
}

/**
 * O próximo código do caixa `00` da loja ("Aplicar com novo código", D213; e o vale emitido pelo ERP, F3-B50): a
 * numeração `vale` do caixa do sistema (dono `nuvem`, `numeracoes`), travada até o fim da transação, que pula os
 * sequenciais cujo código já existe (um vale do ERP gravado por outro caminho). Sem número que caiba no sequencial (7
 * dígitos) → `VALE_CODIGO_DUPLICADO` de novo, com o motivo (a ação nunca daria certo; o ERP o traduz em 422).
 */
export async function proximoCodigoNuvem(tx: DbEmpresa, lojaId: string, lojaCodigo: number): Promise<string> {
  const [caixa0] = await tx
    .select({ id: caixas.id })
    .from(caixas)
    .where(and(eq(caixas.lojaId, lojaId), eq(caixas.sistema, true), isNull(caixas.excluidoEm)));
  if (!caixa0) {
    throw new ErroRegraEvento('VALE_CODIGO_DUPLICADO', 'A loja não tem o caixa 00 para numerar o vale.', {
      motivo: 'sem_caixa_00',
    });
  }
  const buscar = async () => {
    const [n] = await tx
      .select({ id: numeracoes.id, ultimoNumero: numeracoes.ultimoNumero })
      .from(numeracoes)
      .where(
        and(eq(numeracoes.tipo, 'vale'), eq(numeracoes.caixaId, caixa0.id), isNull(numeracoes.excluidoEm)),
      )
      .for('update');
    return n;
  };
  let n = await buscar();
  if (!n) {
    await garantirNumeracoesLoja(tx, lojaId);
    n = await buscar();
  }
  if (!n) throw new Error('Numeração de vale do caixa 00 não criada');
  let sequencial = n.ultimoNumero;
  for (;;) {
    sequencial++;
    if (sequencial > VALE_NUMERO_MAXIMO) {
      throw new ErroRegraEvento('VALE_CODIGO_DUPLICADO', 'A numeração de vales do caixa 00 se esgotou.', {
        motivo: 'numeracao_esgotada',
      });
    }
    const codigo = montarCodigoVale(lojaCodigo, CAIXA_ERP, sequencial);
    const [existe] = await tx.select({ id: vales.id }).from(vales).where(eq(vales.codigo, codigo));
    if (existe) continue;
    await tx.update(numeracoes).set({ ultimoNumero: sequencial }).where(eq(numeracoes.id, n.id));
    return codigo;
  }
}

/**
 * MD 3.1.4, SYNC 13.4: o sequencial do vale emitido no caixa move a numeração `vale` do caixa do terminal para o maior
 * já visto (`greatest`; cria a linha se faltar), como o número da venda (`avancarNumeracao`), e é a base da ativação
 * seguinte e da margem do heartbeat. Só dentro da margem acima do último conhecido (decisão 212): o código fora dela
 * entra do mesmo jeito (a unicidade é do `uq_vales_codigo`), mas não leva a base junto. Chamar depois das travas dos
 * vales (a ordem da SYNC 14.4: `numeracoes` por último).
 */
async function avancarNumeracaoVale({ tx, terminal }: ContextoHandler, codigo: string): Promise<void> {
  const lido = conferirCodigoVale(codigo);
  if (!lido.valido || lido.numeroCaixa !== terminal.numeroCaixa) return;
  const conhecido = await ultimoNumeroConhecido(tx, terminal.caixaId, 'vale');
  if (lido.sequencial <= conhecido || !dentroDaMargem(lido.sequencial, conhecido)) return;
  await tx.execute(sql`
    insert into numeracoes (tipo, loja_id, caixa_id, ultimo_numero, dono, ultimo_atualizado_por_terminal_id)
    values ('vale', ${terminal.lojaId}, ${terminal.caixaId}, ${lido.sequencial}, 'terminal', ${terminal.terminalId})
    on conflict (tipo, loja_id, caixa_id, modelo, serie, ambiente) where excluido_em is null
    do update set ultimo_numero = excluded.ultimo_numero,
                  ultimo_atualizado_por_terminal_id = excluded.ultimo_atualizado_por_terminal_id
     where numeracoes.ultimo_numero < excluded.ultimo_numero`);
}

/** As colunas que o vale emitido grava (o saldo e o status são do recálculo, a conferência pode ser descartada). */
function valoresVale(v: LinhaVale, pessoaId: string | null) {
  return {
    id: minusculo(v.id),
    codigo: v.codigo,
    tipo: v.tipo,
    pessoaId,
    lojaEmissaoId: minusculo(v.loja_emissao_id),
    terminalEmissaoId: v.terminal_emissao_id ? minusculo(v.terminal_emissao_id) : null,
    valorOriginal: v.valor_original,
    validade: v.validade,
    origemTipo: v.origem_tipo,
    origemId: v.origem_id ? minusculo(v.origem_id) : null,
    conferenciaHash: v.conferencia_hash ?? null,
    emitidoEm: new Date(v.emitido_em),
    emitidoPorId: minusculo(v.emitido_por_id),
  };
}

/** As colunas de um movimento do vale vindo do caixa (o `evento_id` é da nuvem). */
function valoresMovimentoVale(m: LinhaMovimentoVale, eventoId: string) {
  return {
    id: minusculo(m.id),
    valeId: minusculo(m.vale_id),
    tipo: m.tipo,
    valor: m.valor,
    vendaId: m.venda_id ? minusculo(m.venda_id) : null,
    pagamentoVendaId: m.pagamento_venda_id ? minusculo(m.pagamento_venda_id) : null,
    trocaId: m.troca_id ? minusculo(m.troca_id) : null,
    terminalId: m.terminal_id ? minusculo(m.terminal_id) : null,
    usuarioId: m.usuario_id ? minusculo(m.usuario_id) : null,
    ocorridoEm: new Date(m.ocorrido_em),
    eventoId,
  };
}

/**
 * Grava os movimentos do vale que ainda não existem; o que já existe com o mesmo conteúdo fica (camada 2 da
 * idempotência, SYNC 8.4), com outro → `AGREGADO_DIVERGENTE`. O `evento_id` fica fora da comparação (o reenvio é
 * outro evento). Devolve os gravados agora.
 */
async function gravarMovimentosVale(
  ctx: ContextoHandler,
  movimentos: readonly LinhaMovimentoVale[],
): Promise<Array<ReturnType<typeof valoresMovimentoVale>>> {
  const gravados: Array<ReturnType<typeof valoresMovimentoVale>> = [];
  for (const m of movimentos) {
    const valores = valoresMovimentoVale(m, ctx.evento.evento_id);
    const [existente] = await ctx.tx.select().from(movimentosVale).where(eq(movimentosVale.id, valores.id));
    if (existente) {
      const divergentes = colunasDivergentes(existente, valores, ['eventoId']);
      if (divergentes.length) throw agregadoDivergente('movimentos_vale', valores.id, divergentes);
      continue;
    }
    await ctx.tx.insert(movimentosVale).values(valores);
    gravados.push(valores);
  }
  return gravados;
}

/** Conferências do vale emitido no caixa que só leem (antes da trava 7300001). */
export interface ValeConferido {
  lojaCodigo: number;
  pessoaId: string | null;
}

/**
 * O vale emitido no caixa é deste terminal (SYNC 9.3, 13.4): a loja e o terminal da emissão, e o código com o dígito
 * verificador certo, a loja (`lojas.codigo`) e o número do caixa do terminal — o resto é defeito do caixa
 * (`PAYLOAD_INVALIDO`). O cliente, pelos aliases. Só lê.
 */
export async function conferirValeEmitido(ctx: ContextoHandler, v: LinhaVale): Promise<ValeConferido> {
  const { tx, terminal } = ctx;
  conferirEscopoLinha(
    { loja_id: v.loja_emissao_id, terminal_id: v.terminal_emissao_id ?? undefined },
    terminal,
    'vales',
  );
  const [loja] = await tx.select({ codigo: lojas.codigo }).from(lojas).where(eq(lojas.id, terminal.lojaId));
  if (!loja) throw new Error('Loja do terminal não encontrada');
  const lido = conferirCodigoVale(v.codigo);
  const motivo = !lido.valido
    ? lido.motivo
    : lido.codigo !== v.codigo
      ? 'FORMATO'
      : lido.lojaCodigo !== loja.codigo
        ? 'LOJA'
        : lido.numeroCaixa !== terminal.numeroCaixa
          ? 'CAIXA'
          : null;
  if (motivo) {
    throw new ErroRegraEvento(
      'PAYLOAD_INVALIDO',
      `Código do vale ${v.codigo} fora do terminal ou inválido.`,
      {
        codigo: v.codigo,
        motivo,
      },
    );
  }
  const pessoas = await resolverAliases(tx, v.pessoa_id ? [v.pessoa_id] : []);
  return { lojaCodigo: loja.codigo, pessoaId: resolverPessoa({ pessoas }, v.pessoa_id) };
}

/** O que `gravarValeEmitido` gravou. */
export interface ValeEmitidoGravado {
  valeId: string;
  codigo: string;
  /** O código do caixa, quando a nuvem gravou outro ("Aplicar com novo código"). */
  codigoOriginal: string | null;
  jaExistia: boolean;
  saldo: string;
  status: string;
  pendentes: UtilizacoesLancadas | null;
  alertas: string[];
}

/** Código gravado pelo "Aplicar com novo código": o do caixa `00`, num vale que o caixa emitiu em outro número. */
const renumerado = (gravado: string, recebido: string) => {
  const g = conferirCodigoVale(gravado);
  const r = conferirCodigoVale(recebido);
  return g.valido && r.valido && g.numeroCaixa === CAIXA_ERP && r.numeroCaixa !== CAIXA_ERP;
};

/**
 * Grava o vale emitido no caixa e os movimentos dele (D212, D213), com a linha do vale travada:
 *
 * - o mesmo id já gravado com o mesmo conteúdo (fora o saldo, o status, o cancelamento e, no vale renumerado pelo
 *   "Aplicar com novo código", o código e a conferência) → `jaExistia`; com outro → `AGREGADO_DIVERGENTE`;
 * - o código já é de outro vale → `VALE_CODIGO_DUPLICADO` (nunca `AGREGADO_DIVERGENTE`), menos no "Aplicar com novo
 *   código" (`ctx.novoCodigo`): o próximo código do caixa `00` da loja, sem `conferencia_hash` (os 4 dígitos impressos
 *   eram do código antigo);
 * - depois do insert, as utilizações que chegaram antes (`lancarUtilizacoesPendentes`), o saldo pela soma e a
 *   numeração `vale` do caixa (`avancarNumeracaoVale`, dentro da margem).
 */
export async function gravarValeEmitido(
  ctx: ContextoHandler,
  v: LinhaVale,
  movimentos: readonly LinhaMovimentoVale[],
  conferido: ValeConferido,
): Promise<ValeEmitidoGravado> {
  const { tx } = ctx;
  const valores = valoresVale(v, conferido.pessoaId);
  const travados = await travarVales(tx, [valores.id]);
  const gravado = travados.get(valores.id);
  if (gravado) {
    const ignorar = renumerado(gravado.codigo, valores.codigo) ? ['codigo', 'conferenciaHash'] : [];
    const divergentes = colunasDivergentes(gravado, valores, ignorar);
    if (divergentes.length) throw agregadoDivergente('vales', valores.id, divergentes);
    const novos = await gravarMovimentosVale(ctx, movimentos);
    const saldo = novos.length
      ? await recalcularSaldoVale(ctx, valores.id)
      : { saldo: gravado.saldo, status: gravado.status, alertas: [] };
    return {
      valeId: valores.id,
      codigo: gravado.codigo,
      codigoOriginal: gravado.codigo !== valores.codigo ? valores.codigo : null,
      jaExistia: novos.length === 0,
      saldo: saldo.saldo,
      status: saldo.status,
      pendentes: null,
      alertas: saldo.alertas,
    };
  }
  const [outro] = await tx.select({ id: vales.id }).from(vales).where(eq(vales.codigo, valores.codigo));
  let codigoOriginal: string | null = null;
  if (outro) {
    if (!ctx.novoCodigo) {
      throw new ErroRegraEvento(
        'VALE_CODIGO_DUPLICADO',
        `Código de vale ${valores.codigo} já usado por outro vale: o caixa pode ter sido restaurado de um backup. ` +
          'Use "Aplicar com novo código" na fila de decisão.',
        { codigo: valores.codigo },
      );
    }
    codigoOriginal = valores.codigo;
    valores.codigo = await proximoCodigoNuvem(tx, ctx.terminal.lojaId, conferido.lojaCodigo);
    valores.conferenciaHash = null;
  }
  // O saldo nasce zerado e vem da soma logo abaixo; o status, do recálculo.
  await tx.insert(vales).values({ ...valores, saldo: '0', status: 'ativo' });
  await gravarMovimentosVale(ctx, movimentos);
  const [linha] = await tx.select().from(vales).where(eq(vales.id, valores.id));
  const pendentes = await lancarUtilizacoesPendentes(ctx, linha!);
  const saldo = await recalcularSaldoVale(ctx, valores.id);
  // O código renumerado é do caixa 00 (a numeração dele já andou em `proximoCodigoNuvem`); o do caixa move a dele.
  if (!codigoOriginal) await avancarNumeracaoVale(ctx, valores.codigo);
  return {
    valeId: valores.id,
    codigo: valores.codigo,
    codigoOriginal,
    jaExistia: false,
    saldo: saldo.saldo,
    status: saldo.status,
    pendentes,
    alertas: [...new Set([...pendentes.alertas, ...saldo.alertas])],
  };
}

// ---------------------------------------------------------------------------------------------------------------
// vale.emitido

async function prepararEmitido(ctx: ContextoHandler, p: PayloadValeEmitido): Promise<ValeConferido> {
  const v = p.vales[0]!;
  for (const m of p.movimentos_vale) {
    conferirEscopoLinha({ terminal_id: m.terminal_id ?? undefined }, ctx.terminal, 'movimentos_vale');
  }
  return conferirValeEmitido(ctx, v);
}

async function aplicarEmitido(ctx: ContextoHandler, p: PayloadValeEmitido, prep: ValeConferido) {
  const v = p.vales[0]!;
  const g = await gravarValeEmitido(ctx, v, p.movimentos_vale, prep);
  const resultado = {
    vale_id: g.valeId,
    codigo_vale: g.codigo,
    ...(g.codigoOriginal ? { codigo_vale_original: g.codigoOriginal } : {}),
    saldo: g.saldo,
    status: g.status,
    ...(g.pendentes?.lancadas ? { utilizacoes_pendentes: g.pendentes.lancadas } : {}),
    ...(g.alertas.length ? { alertas: g.alertas } : {}),
  };
  if (g.jaExistia) return { ...resultado, ja_existia: true };
  const caixa = caixa2(ctx.terminal.numeroCaixa);
  await registrarAuditoriaPdv(ctx, {
    entidade: 'vales',
    registroId: g.valeId,
    acao: 'emitir',
    localizacao: 'PDV › Vales',
    descricao: g.codigoOriginal
      ? `Vale ${g.codigo} de ${reais(v.valor_original)} emitido no caixa ${caixa} (impresso como ${g.codigoOriginal}; ` +
        'código trocado pela nuvem: entregue o código novo ao cliente)'
      : `Vale ${g.codigo} de ${reais(v.valor_original)} emitido no caixa ${caixa}`,
    usuarioId: minusculo(v.emitido_por_id),
    ocorridoEm: new Date(v.emitido_em),
    depois: {
      codigo: g.codigo,
      ...(g.codigoOriginal ? { codigo_original: g.codigoOriginal } : {}),
      tipo: v.tipo,
      valor_original: v.valor_original,
      validade: v.validade,
      pessoa_id: prep.pessoaId,
      saldo: g.saldo,
      com_conferencia: !g.codigoOriginal && v.conferencia_hash !== null,
      ...(g.pendentes?.lancadas ? { utilizacoes_pendentes: g.pendentes.lancadas } : {}),
    },
  });
  return resultado;
}

// ---------------------------------------------------------------------------------------------------------------
// vale.utilizado

async function prepararUtilizado(ctx: ContextoHandler, p: PayloadValeUtilizado): Promise<null> {
  const m = p.movimentos_vale[0]!;
  const c = p.movimentos_caixa[0]!;
  conferirEscopoLinha(c, ctx.terminal, 'movimentos_caixa');
  conferirEscopoLinha({ terminal_id: m.terminal_id ?? undefined }, ctx.terminal, 'movimentos_vale');
  await conferirSessaoDoDocumento(ctx, c.sessao_caixa_id, 'do resgate do vale');
  return null;
}

async function aplicarUtilizado(ctx: ContextoHandler, p: PayloadValeUtilizado) {
  const { tx, terminal } = ctx;
  const m = p.movimentos_vale[0]!;
  const c = p.movimentos_caixa[0]!;
  const valeId = minusculo(m.vale_id);
  const movimentoId = minusculo(m.id);
  // O vale antes de tudo (a ordem das travas, 14.4); a saída da gaveta é idempotente pelo id.
  const travados = await travarVales(tx, [valeId]);
  const vale = travados.get(valeId);
  const caixaNovo = (await gravarMovimentos(tx, [c])) > 0;
  const caixa = caixa2(terminal.numeroCaixa);
  const valor = reais(c.valor);
  // F4-B17 (SYNC 10.4), com `financeiro.integracao_ligada`: o dinheiro saiu da gaveta (mesmo do vale ainda
  // desconhecido), então sai da "Caixa – loja" em "Devoluções de vendas", com o `movimento_vale` como documento
  // (idempotente: o reenvio não lança de novo). A recusa desfaz só o financeiro, com o `FINANCEIRO_PENDENTE` na sessão.
  const financeiro = await aplicarDevolucaoDaGaveta(
    tx,
    minusculo(c.id),
    movimentoId,
    `Resgate de vale em dinheiro no caixa ${caixa}`,
    {
      origem: {
        origem: 'pdv',
        usuarioId: m.usuario_id ? minusculo(m.usuario_id) : null,
        terminalId: terminal.terminalId,
        lojaId: terminal.lojaId,
      },
    },
  );
  const alertaFinanceiro =
    financeiro.situacao === 'pendente' && financeiro.alertaNovo ? [ALERTA_FINANCEIRO_PENDENTE] : [];
  if (!vale) {
    // D212: o vale que a nuvem não tem. O dinheiro saiu da gaveta (gravado acima); o movimento do vale espera o vale
    // chegar (`lancarUtilizacoesPendentes`), com o que falta em `dados`.
    if (!caixaNovo)
      return { vale_id: valeId, movimento_vale_id: movimentoId, pendente: true, ja_existia: true };
    const novo = await gravarAlerta(tx, {
      tipo: ALERTA_VALE_DESCONHECIDO,
      severidade: 'aviso',
      titulo: `Resgate de vale desconhecido no caixa ${caixa}`.slice(0, 150),
      mensagem:
        `O caixa ${caixa} devolveu ${valor} em dinheiro de um vale que a nuvem ainda não tem: o evento do vale não ` +
        'chegou (outro caixa sem internet) ou se perdeu numa restauração do caixa. Quando o vale chegar, o resgate ' +
        'entra no saldo e o alerta se fecha sozinho.',
      lojaId: terminal.lojaId,
      entidade: 'movimentos_caixa',
      registroId: minusculo(c.id),
      dados: {
        origem: 'resgate',
        vale_id: valeId,
        movimento_vale_id: movimentoId,
        valor: m.valor,
        ocorrido_em: new Date(m.ocorrido_em).toISOString(),
        usuario_id: m.usuario_id ? minusculo(m.usuario_id) : null,
        terminal_id: terminal.terminalId,
        movimento_caixa_id: minusculo(c.id),
        saldo_local_antes: p.saldo_local_antes,
        evento_id: ctx.evento.evento_id,
      },
      chaveDeduplicacao: `vale_desconhecido:${movimentoId}`,
    });
    await registrarAuditoriaPdv(ctx, {
      entidade: 'movimentos_caixa',
      registroId: minusculo(c.id),
      acao: 'resgatar',
      localizacao: 'PDV › Vales',
      descricao: `Resgate de ${valor} em dinheiro de um vale ainda desconhecido no caixa ${caixa}`,
      usuarioId: m.usuario_id ? minusculo(m.usuario_id) : undefined,
      autorizadoPorId: c.autorizado_por_id ? minusculo(c.autorizado_por_id) : null,
      ocorridoEm: new Date(m.ocorrido_em),
      depois: {
        vale_id: valeId,
        valor: c.valor,
        saldo_local_antes: p.saldo_local_antes,
        pendente: true,
        ...resumoSaidaDeDevolucao(financeiro),
      },
    });
    const alertas = [...(novo ? [ALERTA_VALE_DESCONHECIDO] : []), ...alertaFinanceiro];
    return {
      vale_id: valeId,
      movimento_vale_id: movimentoId,
      pendente: true,
      ...resumoSaidaDeDevolucao(financeiro),
      ...(alertas.length ? { alertas } : {}),
    };
  }
  const saldoAntes = vale.saldo;
  const novos = await gravarMovimentosVale(ctx, p.movimentos_vale);
  if (!novos.length) {
    return { vale_id: valeId, movimento_vale_id: movimentoId, saldo: vale.saldo, ja_existia: true };
  }
  const tipos = new Set<string>();
  const invalido = await alertarValeInvalido(ctx, vale, {
    movimentoValeId: movimentoId,
    valor: m.valor,
    ocorridoEm: new Date(m.ocorrido_em),
    terminalId: terminal.terminalId,
    usuarioId: m.usuario_id ? minusculo(m.usuario_id) : null,
  });
  if (invalido) tipos.add(ALERTA_VALE_INVALIDO_UTILIZADO);
  const saldo = await recalcularSaldoVale(ctx, valeId, {
    movimentoValeId: movimentoId,
    tipo: 'utilizacao',
    terminalId: terminal.terminalId,
    saldoLocalAntes: p.saldo_local_antes,
    saldoNuvemAntes: saldoAntes,
  });
  for (const t of saldo.alertas) tipos.add(t);
  await registrarAuditoriaPdv(ctx, {
    entidade: 'vales',
    registroId: valeId,
    acao: 'resgatar',
    localizacao: 'PDV › Vales',
    descricao: `Resgate de ${valor} em dinheiro do vale ${vale.codigo} no caixa ${caixa}`,
    usuarioId: m.usuario_id ? minusculo(m.usuario_id) : undefined,
    autorizadoPorId: c.autorizado_por_id ? minusculo(c.autorizado_por_id) : null,
    ocorridoEm: new Date(m.ocorrido_em),
    antes: { saldo: saldoAntes, saldo_local: p.saldo_local_antes },
    depois: {
      saldo: saldo.saldo,
      status: saldo.status,
      valor: c.valor,
      ...resumoSaidaDeDevolucao(financeiro),
    },
  });
  for (const t of alertaFinanceiro) tipos.add(t);
  return {
    vale_id: valeId,
    movimento_vale_id: movimentoId,
    saldo: saldo.saldo,
    status: saldo.status,
    saldo_nuvem_antes: saldoAntes,
    saldo_local_antes: p.saldo_local_antes,
    ...resumoSaidaDeDevolucao(financeiro),
    ...(tipos.size ? { alertas: [...tipos] } : {}),
  };
}

// ---------------------------------------------------------------------------------------------------------------
// vale.cancelado

async function prepararCancelado(ctx: ContextoHandler, p: PayloadValeCancelado): Promise<null> {
  for (const m of p.movimentos_vale) {
    conferirEscopoLinha({ terminal_id: m.terminal_id ?? undefined }, ctx.terminal, 'movimentos_vale');
  }
  return null;
}

/** O vale foi cancelado pelo ERP (`POST /vales/:id/cancelar`, F3-B50): a auditoria `cancelar` de origem `erp` dele. */
async function canceladoPeloErp(tx: DbEmpresa, valeId: string): Promise<boolean> {
  const { rows } = await tx.execute<{ existe: boolean }>(sql`
    select exists (select 1 from auditoria a
                    where a.entidade = 'vales' and a.registro_id = ${valeId} and a.acao = 'cancelar'
                      and a.origem = 'erp') as existe`);
  return rows[0]?.existe === true;
}

async function aplicarCancelado(ctx: ContextoHandler, p: PayloadValeCancelado) {
  const { tx, terminal } = ctx;
  const c = p.vales;
  const valeId = minusculo(c.id);
  const travados = await travarVales(tx, [valeId]);
  const vale = travados.get(valeId);
  if (!vale) {
    throw new ErroRegraEvento('REFERENCIA_INEXISTENTE', 'Vale cancelado nunca recebido pela nuvem.', {
      vale_id: valeId,
    });
  }
  // Só o terminal que emitiu cancela (SYNC 9.17); o vale do ERP ou de outro caixa nunca.
  if (vale.terminalEmissaoId !== terminal.terminalId) {
    throw new ErroRegraEvento('ESCOPO_INVALIDO', 'Vale emitido em outro terminal.', { vale_id: valeId });
  }
  const cancelamento = {
    canceladoEm: new Date(c.cancelado_em),
    canceladoPorId: minusculo(c.cancelado_por_id),
    motivoCancelamento: c.motivo_cancelamento,
  };
  if (vale.canceladoEm) {
    const divergentes = colunasDivergentes(vale, cancelamento);
    if (divergentes.length) {
      // F3-B50 (README da API › decisão 274): o vale cancelado pelo ERP enquanto o caixa emissor, sem internet, também
      // o cancelava. Os dois cancelamentos são legítimos e o do ERP chegou primeiro: o do caixa fica como já existente
      // (sem o movimento dele, que levaria o saldo zerado pelo ERP abaixo de zero), com a auditoria do caixa. Outra
      // divergência (o mesmo caixa reenviando outro cancelamento) continua `AGREGADO_DIVERGENTE`.
      if (!(await canceladoPeloErp(tx, valeId))) throw agregadoDivergente('vales', valeId, divergentes);
      await registrarAuditoriaPdv(ctx, {
        entidade: 'vales',
        registroId: valeId,
        acao: 'cancelar',
        localizacao: 'PDV › Vales',
        descricao:
          `Vale ${vale.codigo} cancelado no caixa ${caixa2(terminal.numeroCaixa)} depois de já cancelado no ERP ` +
          `(sem novo movimento): ${c.motivo_cancelamento}`,
        usuarioId: cancelamento.canceladoPorId,
        ocorridoEm: cancelamento.canceladoEm,
        antes: { status: vale.status, saldo: vale.saldo, saldo_local: p.saldo_local_antes },
        depois: {
          status: vale.status,
          saldo: vale.saldo,
          motivo: c.motivo_cancelamento,
          cancelado_no_erp_em: vale.canceladoEm.toISOString(),
        },
      });
      return {
        vale_id: valeId,
        saldo: vale.saldo,
        status: vale.status,
        ja_existia: true,
        cancelado_no_erp: true,
      };
    }
  }
  const saldoAntes = vale.saldo;
  if (!vale.canceladoEm) {
    await tx
      .update(vales)
      .set({ ...cancelamento, status: 'cancelado', atualizadoEm: new Date() })
      .where(eq(vales.id, valeId));
  }
  const novos = await gravarMovimentosVale(ctx, p.movimentos_vale);
  if (vale.canceladoEm && !novos.length) {
    return { vale_id: valeId, saldo: vale.saldo, status: vale.status, ja_existia: true };
  }
  const saldo = await recalcularSaldoVale(ctx, valeId, {
    movimentoValeId: p.movimentos_vale[0] ? minusculo(p.movimentos_vale[0].id) : null,
    tipo: 'cancelamento',
    terminalId: terminal.terminalId,
    saldoLocalAntes: p.saldo_local_antes,
    saldoNuvemAntes: saldoAntes,
  });
  await registrarAuditoriaPdv(ctx, {
    entidade: 'vales',
    registroId: valeId,
    acao: 'cancelar',
    localizacao: 'PDV › Vales',
    descricao: `Vale ${vale.codigo} cancelado no caixa ${caixa2(terminal.numeroCaixa)}: ${c.motivo_cancelamento}`,
    usuarioId: cancelamento.canceladoPorId,
    ocorridoEm: cancelamento.canceladoEm,
    antes: { status: vale.status, saldo: saldoAntes, saldo_local: p.saldo_local_antes },
    depois: { status: saldo.status, saldo: saldo.saldo, motivo: c.motivo_cancelamento },
  });
  return {
    vale_id: valeId,
    saldo: saldo.saldo,
    status: saldo.status,
    saldo_nuvem_antes: saldoAntes,
    saldo_local_antes: p.saldo_local_antes,
    ...(saldo.alertas.length ? { alertas: saldo.alertas } : {}),
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Catálogo

const dependenciaVale = (id: string): DependenciaEvento => ({ agregado_tipo: 'vale', agregado_id: id });

export const HANDLERS_VALE: CatalogoHandlers = {
  'vale.emitido': {
    1: {
      schema: payloadValeEmitidoSchema,
      entidades: (p) => [{ tipo: 'vale', id: minusculo((p as PayloadValeEmitido).vales[0]!.id) }],
      async dependencias(_ctx, p: PayloadValeEmitido): Promise<DependenciaEvento[]> {
        const pessoa = p.vales[0]!.pessoa_id;
        return pessoa ? [{ agregado_tipo: 'pessoa', agregado_id: pessoa }] : [];
      },
      preparar: prepararEmitido,
      aplicar: aplicarEmitido,
    },
  },
  'vale.utilizado': {
    1: {
      schema: payloadValeUtilizadoSchema,
      async dependencias(_ctx, p: PayloadValeUtilizado): Promise<DependenciaEvento[]> {
        return [
          { agregado_tipo: 'sessao_caixa', agregado_id: p.movimentos_caixa[0]!.sessao_caixa_id },
          dependenciaVale(p.movimentos_vale[0]!.vale_id),
        ];
      },
      preparar: prepararUtilizado,
      aplicar: aplicarUtilizado,
    },
  },
  'vale.cancelado': {
    1: {
      schema: payloadValeCanceladoSchema,
      async dependencias(_ctx, p: PayloadValeCancelado): Promise<DependenciaEvento[]> {
        return [dependenciaVale(p.vales.id)];
      },
      preparar: prepararCancelado,
      aplicar: aplicarCancelado,
    },
  },
};
