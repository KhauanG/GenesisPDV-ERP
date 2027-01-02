/**
 * Handlers do `crediario.recebido` e do `crediario.recebimento_cancelado` (SYNC 9.25, 10.1; PDV 16.13; MD 3.12.5; Fase
 * 4, F4-B25 e F4-B25b; README da API › decisões 336 e 338):
 * o recebimento de crediário feito no caixa. Grava o `recebimentos_crediario` (com o `saldo_local_antes` da raiz do
 * payload e as parcelas na ordem do caixa) e os `pagamentos_recebimento_crediario`, e aplica o financeiro pela mesma
 * função do reprocessamento retroativo (`aplicarFinanceiroDoRecebimento`, em `financeiro/integracao/
 * recebimento-crediario.ts`): as baixas **na ordem do evento, sem recalcular** (D314, padrão até a confirmação do dono:
 * os juros e a multa do caixa valem, a nuvem só avisa com o `RECEBIMENTO_CREDIARIO_DIVERGENTE`), o que passa do saldo
 * de agora no crédito do cliente com o `RECEBIMENTO_CREDIARIO_A_MAIOR` (F4-Q10 = D303), e nunca recusa por soma (P6).
 * Sem a chave `financeiro.integracao_ligada`, só grava (o retroativo aplica depois, na fase `recebimentos`).
 *
 * - **Versão**: v1, **fora do `versoes_schema`** (`anunciada: false`): o caixa instalado não grava o tipo, e o anúncio
 *   é do F4-B29 (release do crediário no caixa), junto com o do cancelamento.
 * - **Conferências (só leem, antes da 7300001)**: o escopo da linha (loja, caixa e terminal do dono), a sessão (do
 *   terminal; a fechada aceita: o caixa offline sobe depois), a pessoa pelos aliases (MD 3.5.2; a inexistente fica para
 *   o `REFERENCIA_INEXISTENTE` da FK). A parcela desconhecida **não** recusa: vai inteira para o excedente.
 * - **Idempotência (SYNC 8.4)**: o reenvio com o mesmo conteúdo volta `ja_existia` sem efeito (fora da comparação o
 *   `excedente` e o cancelamento, que a nuvem grava depois, e o `status` e a `conta_financeira_id` do pagamento); outro
 *   conteúdo no mesmo id → `AGREGADO_DIVERGENTE`.
 *
 * O **cancelamento** (`crediario.recebimento_cancelado` v1, também `anunciada: false` até o F4-B29): grava as colunas de
 * cancelamento no recebimento (com a sessão do cancelamento, do mesmo terminal) e o `status = 'estornado'` de cada
 * pagamento, confere o `estorno` pela forma gravada (`ESTORNOS_RECEBIMENTO_CREDIARIO` do shared; o que não casa é
 * `PAYLOAD_INVALIDO`) e desfaz o financeiro pela função do retroativo (`cancelarFinanceiroDoRecebimento`): as baixas, a
 * conta da adquirente, a do excedente e o crédito do cliente ainda não usado. A nuvem **aceita** o cancelamento com a
 * sessão já fechada (o fechamento normal que chegou antes, o forçado pela substituição do terminal), como o movimento de
 * caixa tardio: grava, volta `sessao_fechada` e avisa o escritório com o `RECEBIMENTO_CREDIARIO_CANCELADO_CONFERIR` (o
 * fechamento e a conferência daquela sessão não o contaram); só o caixa recusa cancelar com a sessão fechada (PDV 16.13
 * item 10). O recebimento que a nuvem não tem é `TRANSICAO_INVALIDA` (a dependência segura o evento até ele chegar); o
 * de outro terminal, `ESCOPO_INVALIDO`; os pagamentos do evento têm de ser todos os do recebimento (`PAYLOAD_INVALIDO`).
 * O reenvio com o mesmo cancelamento volta `ja_existia`; outro cancelamento do mesmo recebimento, `AGREGADO_DIVERGENTE`.
 */
import {
  ALERTA_FINANCEIRO_PENDENTE,
  ALERTA_RECEBIMENTO_CREDIARIO_CANCELADO_CONFERIR,
  ESTORNOS_RECEBIMENTO_CREDIARIO,
  payloadCrediarioRecebidoSchema,
  payloadCrediarioRecebimentoCanceladoSchema,
  type PayloadCrediarioRecebido,
  type PayloadCrediarioRecebimentoCancelado,
} from '@genesis/shared';
import { eq, sql } from 'drizzle-orm';
import {
  pagamentosRecebimentoCrediario,
  recebimentosCrediario,
} from '../../database/empresa/schema/index.js';
import {
  alertarCanceladoConferir,
  aplicarFinanceiroDoRecebimento,
  cancelarFinanceiroDoRecebimento,
  resumoCancelamentoDoRecebimento,
  resumoFinanceiroDoRecebimento,
  type ItemConferirCancelamento,
} from '../../financeiro/integracao/recebimento-crediario.js';
import { ErroRegraEvento } from '../erros.js';
import {
  agregadoDivergente,
  colunasDivergentes,
  conferirEscopoLinha,
  registrarAuditoriaPdv,
  type CatalogoHandlers,
  type ContextoHandler,
  type DependenciaEvento,
} from './comum.js';
import { conferirSessaoDoDocumento, paraColunas, resolverAliases, resolverPessoa } from './vendas.js';

const minusculo = (v: string) => v.toLowerCase();
const reais = (v: string) =>
  `R$ ${Number(v).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** O que a nuvem grava depois do evento (o excedente ao aplicar; o cancelamento no F4-B25b): fora do reenvio. */
const IGNORAR_RECEBIMENTO = [
  'excedente',
  'cancelado',
  'canceladoEm',
  'canceladoPorId',
  'motivoCancelamento',
  'sessaoCaixaCancelamentoId',
];
/** O `status` (o estorno do cancelamento) e a conta da adquirente, gravada pela nuvem. */
const IGNORAR_PAGAMENTO = ['status', 'contaFinanceiraId'];

interface RecebimentoPreparado {
  pessoas: Map<string, string>;
}

/** Só lendo, antes da trava 7300001 (T21): escopo, sessão e os aliases das pessoas. */
async function prepararRecebimento(
  ctx: ContextoHandler,
  p: PayloadCrediarioRecebido,
): Promise<RecebimentoPreparado> {
  const r = p.recebimentos_crediario;
  conferirEscopoLinha(r, ctx.terminal, 'recebimentos_crediario');
  await conferirSessaoDoDocumento(ctx, minusculo(r.sessao_caixa_id), 'do recebimento de crediário');
  const pessoas = await resolverAliases(ctx.tx, [
    r.pessoa_id,
    ...p.pagamentos_recebimento_crediario.flatMap((pg) => (pg.pessoa_id ? [pg.pessoa_id] : [])),
  ]);
  return { pessoas };
}

/** As linhas como a nuvem grava (o `INSERT` e a conferência do reenvio usam estas). */
function montarLinhas(ctx: ContextoHandler, p: PayloadCrediarioRecebido, prep: RecebimentoPreparado) {
  const r = p.recebimentos_crediario;
  return {
    recebimento: {
      ...paraColunas(recebimentosCrediario, r),
      terminalId: ctx.terminal.terminalId,
      pessoaId: resolverPessoa(prep, r.pessoa_id)!,
      // As parcelas em minúsculas (o `z.uuid()` aceita as duas caixas): a aplicação e o reenvio comparam pelo id.
      parcelas: r.parcelas.map((l) => ({ ...l, parcela_financeira_id: minusculo(l.parcela_financeira_id) })),
      saldoLocalAntes: p.saldo_local_antes,
    },
    pagamentos: p.pagamentos_recebimento_crediario.map((pg) => ({
      ...paraColunas(pagamentosRecebimentoCrediario, pg),
      id: minusculo(pg.id),
      pessoaId: resolverPessoa(prep, pg.pessoa_id),
    })),
  };
}

async function aplicarRecebimento(
  ctx: ContextoHandler,
  p: PayloadCrediarioRecebido,
  prep: RecebimentoPreparado,
) {
  const { tx, terminal } = ctx;
  const r = p.recebimentos_crediario;
  const id = minusculo(r.id);
  const linhas = montarLinhas(ctx, p, prep);
  const [gravado] = await tx.select().from(recebimentosCrediario).where(eq(recebimentosCrediario.id, id));
  if (gravado) {
    const divergentes = colunasDivergentes(gravado, linhas.recebimento, IGNORAR_RECEBIMENTO);
    if (divergentes.length) throw agregadoDivergente('recebimentos_crediario', id, divergentes);
    const pagamentos = await tx
      .select()
      .from(pagamentosRecebimentoCrediario)
      .where(eq(pagamentosRecebimentoCrediario.recebimentoCrediarioId, id));
    const porId = new Map(pagamentos.map((pg) => [pg.id, pg]));
    for (const n of linhas.pagamentos) {
      const g = porId.get(n.id);
      const diferentes = g ? colunasDivergentes(g, n, IGNORAR_PAGAMENTO) : ['id'];
      if (diferentes.length) throw agregadoDivergente('pagamentos_recebimento_crediario', n.id, diferentes);
    }
    const sobra = pagamentos.find((g) => !linhas.pagamentos.some((n) => n.id === g.id));
    if (sobra) throw agregadoDivergente('pagamentos_recebimento_crediario', sobra.id, ['id']);
    return { recebimento_crediario_id: id, ja_existia: true };
  }

  await tx
    .insert(recebimentosCrediario)
    .values(linhas.recebimento as typeof recebimentosCrediario.$inferInsert);
  await tx
    .insert(pagamentosRecebimentoCrediario)
    .values(linhas.pagamentos as (typeof pagamentosRecebimentoCrediario.$inferInsert)[]);

  // O financeiro por último (SYNC 10.1): a recusa dele desfaz só ele (o savepoint), e o recebimento fica gravado com o
  // `FINANCEIRO_PENDENTE`, que o retroativo fecha depois.
  const financeiro = await aplicarFinanceiroDoRecebimento(tx, id, {
    canal: 'pdv',
    origem: {
      origem: 'pdv',
      usuarioId: minusculo(r.operador_id),
      terminalId: terminal.terminalId,
      lojaId: terminal.lojaId,
    },
    alertar: true,
  });
  const alertas = [
    ...(financeiro.situacao === 'pendente' && financeiro.alertaNovo ? [ALERTA_FINANCEIRO_PENDENTE] : []),
    ...(financeiro.situacao === 'gerado' || financeiro.situacao === 'pendente' ? financeiro.alertas : []),
  ];
  const caixa = String(terminal.numeroCaixa).padStart(2, '0');
  const resumo = resumoFinanceiroDoRecebimento(financeiro);
  await registrarAuditoriaPdv(ctx, {
    entidade: 'recebimentos_crediario',
    registroId: id,
    acao: 'criar',
    localizacao: 'PDV › Recebimento de crediário',
    descricao:
      `Recebimento de crediário de ${reais(r.valor_total)} em ${r.parcelas.length} parcela(s) no caixa ${caixa}` +
      (financeiro.situacao === 'gerado' && Number(financeiro.excedente) > 0
        ? `: ${reais(financeiro.excedente)} a mais, no crédito do cliente`
        : ''),
    usuarioId: minusculo(r.operador_id),
    ocorridoEm: new Date(r.ocorrido_em),
    depois: {
      pessoa_id: linhas.recebimento.pessoaId,
      valor_total: r.valor_total,
      parcelas: linhas.recebimento.parcelas,
      pagamentos: p.pagamentos_recebimento_crediario.map((pg) => ({
        id: minusculo(pg.id),
        tipo_forma: pg.tipo_forma,
        valor: pg.valor,
      })),
      saldo_local_antes: p.saldo_local_antes,
      ...resumo,
    },
  });
  return {
    recebimento_crediario_id: id,
    ...(financeiro.situacao === 'gerado'
      ? { baixas: financeiro.baixas.length, excedente: financeiro.excedente }
      : {}),
    ...(financeiro.situacao === 'pendente' ? { financeiro_pendente: true } : {}),
    ...(alertas.length ? { alertas } : {}),
  };
}

// ---------------------------------------------------------------------------------------------------------------
// O cancelamento (F4-B25b)

/** Só lendo, antes da trava 7300001: a sessão do cancelamento é do terminal (a fechada aceita). */
async function prepararCancelamento(
  ctx: ContextoHandler,
  p: PayloadCrediarioRecebimentoCancelado,
): Promise<null> {
  await conferirSessaoDoDocumento(
    ctx,
    minusculo(p.sessao_caixa_cancelamento_id),
    'do cancelamento do recebimento de crediário',
  );
  return null;
}

async function aplicarCancelamento(ctx: ContextoHandler, p: PayloadCrediarioRecebimentoCancelado) {
  const { tx, terminal } = ctx;
  const c = p.recebimentos_crediario;
  const id = minusculo(c.id);
  const sessaoCancelamento = minusculo(p.sessao_caixa_cancelamento_id);
  const [gravado] = await tx
    .select()
    .from(recebimentosCrediario)
    .where(eq(recebimentosCrediario.id, id))
    .for('update');
  if (!gravado)
    throw new ErroRegraEvento(
      'TRANSICAO_INVALIDA',
      'Cancelamento de um recebimento de crediário que a nuvem não recebeu.',
      { recebimento_crediario_id: id },
    );
  if (gravado.terminalId !== terminal.terminalId)
    throw new ErroRegraEvento('ESCOPO_INVALIDO', 'Recebimento de crediário de outro terminal.');
  const pagamentos = await tx
    .select()
    .from(pagamentosRecebimentoCrediario)
    .where(eq(pagamentosRecebimentoCrediario.recebimentoCrediarioId, id));
  const doEvento = new Map(p.pagamentos_recebimento_crediario.map((pg) => [minusculo(pg.id), pg]));
  const faltam = pagamentos.filter((g) => !doEvento.has(g.id)).map((g) => g.id);
  const sobram = [...doEvento.keys()].filter((pid) => !pagamentos.some((g) => g.id === pid));
  if (faltam.length || sobram.length)
    throw new ErroRegraEvento(
      'PAYLOAD_INVALIDO',
      'O cancelamento do recebimento de crediário tem de estornar todos os pagamentos dele, e só eles.',
      { faltam, sobram },
    );
  for (const g of pagamentos) {
    const estorno = doEvento.get(g.id)!.estorno;
    const aceitos = ESTORNOS_RECEBIMENTO_CREDIARIO[
      g.tipoForma as keyof typeof ESTORNOS_RECEBIMENTO_CREDIARIO
    ] as readonly string[] | undefined;
    // O estorno pelo TEF integrado só no pagamento que passou por ele (como o `estornoCombina` da venda, SYNC 9.9).
    const semTef = (estorno === 'tef_cancelado' || estorno === 'tef_estorno_pendente') && !g.tefTransacaoId;
    if (!aceitos?.includes(estorno) || semTef)
      throw new ErroRegraEvento(
        'PAYLOAD_INVALIDO',
        `O estorno ${estorno} não vale para o pagamento em ${g.descricaoForma} do recebimento de crediário.`,
        { pagamento_recebimento_crediario_id: g.id, tipo_forma: g.tipoForma, estorno },
      );
  }
  const valores = {
    cancelado: true,
    canceladoEm: new Date(c.cancelado_em),
    canceladoPorId: minusculo(c.cancelado_por_id),
    motivoCancelamento: c.motivo_cancelamento,
    sessaoCaixaCancelamentoId: sessaoCancelamento,
  };
  if (gravado.cancelado) {
    // SYNC 9.5: o mesmo cancelamento de novo não tem efeito; outro cancelamento do mesmo recebimento é divergência.
    const divergentes = colunasDivergentes(gravado, valores);
    if (divergentes.length) throw agregadoDivergente('recebimentos_crediario', id, divergentes);
    return { recebimento_crediario_id: id, ja_existia: true };
  }
  await tx.update(recebimentosCrediario).set(valores).where(eq(recebimentosCrediario.id, id));
  await tx
    .update(pagamentosRecebimentoCrediario)
    .set({ status: 'estornado' })
    .where(eq(pagamentosRecebimentoCrediario.recebimentoCrediarioId, id));

  const { rows } = await tx.execute<{ status: string; fechamento_forcado: boolean; dia: string | null }>(sql`
    select status, fechamento_forcado, dia_operacional::text as dia from sessoes_caixa where id = ${sessaoCancelamento}`);
  const sessaoFechada = rows[0]?.status === 'fechada';
  const financeiro = await cancelarFinanceiroDoRecebimento(tx, id, {
    canal: 'pdv',
    origem: {
      origem: 'pdv',
      usuarioId: minusculo(c.cancelado_por_id),
      terminalId: terminal.terminalId,
      lojaId: terminal.lojaId,
    },
    alertar: true,
  });
  const caixa = String(terminal.numeroCaixa).padStart(2, '0');
  const conferir: ItemConferirCancelamento[] = [
    ...(sessaoFechada
      ? [
          {
            motivo: 'sessao_fechada' as const,
            mensagem:
              `A sessão do caixa ${caixa}${rows[0]?.dia ? ` do dia ${rows[0].dia.split('-').reverse().join('/')}` : ''} ` +
              'em que o recebimento foi cancelado já estava fechada na nuvem' +
              (rows[0]?.fechamento_forcado ? ' (fechada à força)' : '') +
              ': o fechamento e a conferência dela não contaram o dinheiro devolvido ao cliente.',
          },
        ]
      : []),
    ...(financeiro.situacao === 'gerado' ? financeiro.conferir : []),
  ];
  const avisou = await alertarCanceladoConferir(tx, id, conferir);
  const alertas = [
    ...(financeiro.situacao === 'pendente' && financeiro.alertaNovo ? [ALERTA_FINANCEIRO_PENDENTE] : []),
    ...(avisou ? [ALERTA_RECEBIMENTO_CREDIARIO_CANCELADO_CONFERIR] : []),
  ];
  await registrarAuditoriaPdv(ctx, {
    entidade: 'recebimentos_crediario',
    registroId: id,
    acao: 'cancelar',
    localizacao: 'PDV › Recebimento de crediário',
    descricao:
      `Recebimento de crediário de ${reais(gravado.valorTotal)} cancelado no caixa ${caixa}. ` +
      `Motivo: ${c.motivo_cancelamento}`,
    usuarioId: minusculo(c.cancelado_por_id),
    ocorridoEm: new Date(c.cancelado_em),
    antes: { cancelado: false },
    depois: {
      cancelado: true,
      motivo_cancelamento: c.motivo_cancelamento,
      sessao_caixa_cancelamento_id: sessaoCancelamento,
      pagamentos: p.pagamentos_recebimento_crediario.map((pg) => ({
        id: minusculo(pg.id),
        estorno: pg.estorno,
      })),
      ...(sessaoFechada ? { sessao_fechada: true } : {}),
      ...resumoCancelamentoDoRecebimento(financeiro),
    },
  });
  return {
    recebimento_crediario_id: id,
    ...(sessaoFechada ? { sessao_fechada: true } : {}),
    ...(financeiro.situacao === 'gerado'
      ? {
          baixas_estornadas: financeiro.baixasEstornadas.length,
          contas_canceladas: financeiro.contasCanceladas.length,
        }
      : {}),
    ...(financeiro.situacao === 'pendente' ? { financeiro_pendente: true } : {}),
    ...(alertas.length ? { alertas } : {}),
  };
}

/** SYNC 9.25, 8.5: a sessão e a pessoa (a local, criada no caixa, chega antes pelo `pessoa.criada`). */
function dependenciasRecebimento(p: PayloadCrediarioRecebido): DependenciaEvento[] {
  const r = p.recebimentos_crediario;
  return [
    { agregado_tipo: 'sessao_caixa', agregado_id: r.sessao_caixa_id },
    { agregado_tipo: 'pessoa', agregado_id: r.pessoa_id },
  ];
}

export const HANDLERS_CREDIARIO: CatalogoHandlers = {
  'crediario.recebido': {
    /**
     * v1 (F4-B25): fora do `versoes_schema` até o F4-B29 (o caixa com o recebimento no F3 › Receber crediário). O
     * reprocessamento e o e2e aplicam normalmente.
     */
    1: {
      schema: payloadCrediarioRecebidoSchema,
      anunciada: false,
      async dependencias(_ctx, p: PayloadCrediarioRecebido): Promise<DependenciaEvento[]> {
        return dependenciasRecebimento(p);
      },
      preparar: prepararRecebimento,
      aplicar: aplicarRecebimento,
    },
  },
  'crediario.recebimento_cancelado': {
    /**
     * v1 (F4-B25b): fora do `versoes_schema` até o F4-B29, como o `crediario.recebido`. Depende do recebimento (o
     * cancelamento espera ele chegar) e da sessão do cancelamento.
     */
    1: {
      schema: payloadCrediarioRecebimentoCanceladoSchema,
      anunciada: false,
      async dependencias(_ctx, p: PayloadCrediarioRecebimentoCancelado): Promise<DependenciaEvento[]> {
        return [
          { agregado_tipo: 'recebimento_crediario', agregado_id: p.recebimentos_crediario.id },
          { agregado_tipo: 'sessao_caixa', agregado_id: p.sessao_caixa_cancelamento_id },
        ];
      },
      preparar: prepararCancelamento,
      aplicar: aplicarCancelamento,
    },
  },
};
