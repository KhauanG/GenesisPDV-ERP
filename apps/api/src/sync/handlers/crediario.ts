/**
 * Handler do `crediario.recebido` (SYNC 9.25, 10.1; PDV 16.13; MD 3.12.5; Fase 4, F4-B25; README da API › decisão 336):
 * o recebimento de crediário feito no caixa. Grava o `recebimentos_crediario` (com o `saldo_local_antes` da raiz do
 * payload e as parcelas na ordem do caixa) e os `pagamentos_recebimento_crediario`, e aplica o financeiro pela mesma
 * função do reprocessamento retroativo (`aplicarFinanceiroDoRecebimento`, em `financeiro/integracao/
 * recebimento-crediario.ts`): as baixas **na ordem do evento, sem recalcular** (D314, padrão até a confirmação do dono:
 * os juros e a multa do caixa valem, a nuvem só avisa com o `RECEBIMENTO_CREDIARIO_DIVERGENTE`), o que passa do saldo
 * de agora no crédito do cliente com o `RECEBIMENTO_CREDIARIO_A_MAIOR` (F4-Q10 = D303), e nunca recusa por soma (P6).
 * Sem a chave `financeiro.integracao_ligada`, só grava (o retroativo aplica depois, na fase `recebimentos`).
 *
 * - **Versão**: v1, **fora do `versoes_schema`** (`anunciada: false`): o caixa instalado não grava o tipo, e o anúncio
 *   é do F4-B29 (release do crediário no caixa). O cancelamento (`crediario.recebimento_cancelado`) é do F4-B25b.
 * - **Conferências (só leem, antes da 7300001)**: o escopo da linha (loja, caixa e terminal do dono), a sessão (do
 *   terminal; a fechada aceita: o caixa offline sobe depois), a pessoa pelos aliases (MD 3.5.2; a inexistente fica para
 *   o `REFERENCIA_INEXISTENTE` da FK). A parcela desconhecida **não** recusa: vai inteira para o excedente.
 * - **Idempotência (SYNC 8.4)**: o reenvio com o mesmo conteúdo volta `ja_existia` sem efeito (fora da comparação o
 *   `excedente` e o cancelamento, que a nuvem grava depois, e o `status` e a `conta_financeira_id` do pagamento); outro
 *   conteúdo no mesmo id → `AGREGADO_DIVERGENTE`.
 */
import {
  ALERTA_FINANCEIRO_PENDENTE,
  payloadCrediarioRecebidoSchema,
  type PayloadCrediarioRecebido,
} from '@genesis/shared';
import { eq } from 'drizzle-orm';
import {
  pagamentosRecebimentoCrediario,
  recebimentosCrediario,
} from '../../database/empresa/schema/index.js';
import {
  aplicarFinanceiroDoRecebimento,
  resumoFinanceiroDoRecebimento,
} from '../../financeiro/integracao/recebimento-crediario.js';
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
};
