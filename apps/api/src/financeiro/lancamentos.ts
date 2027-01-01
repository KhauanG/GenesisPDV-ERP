/**
 * A conta e as parcelas (ERP 14.2, 14.3; MD 3.9.4, 3.9.5; Fase 4, F4-B3; README da API › decisão 310): criar, excluir
 * e cancelar. A baixa e o estorno ficam em `baixas.ts`; o dinheiro na conta corrente, em `contas-correntes.ts`.
 *
 * - **Idempotência** (plano da Fase 4 › Padrões): a conta da integração tem a chave (`origem`, `origem_id`,
 *   `origem_item`), única entre as não excluídas; criar de novo com a mesma chave e o mesmo conteúdo devolve a que existe
 *   (`criada: false`, quem chama não grava a baixa outra vez), e com outro conteúdo recusa com `FINANCEIRO_DIVERGENTE`.
 *   A conta manual não tem `origem_id` e não tem chave.
 * - **O que a mão não desfaz**: a conta das origens da integração (`ORIGENS_CONTA_INTEGRACAO`) só nasce, só é excluída e
 *   só é cancelada pelo gerador (com `INTEGRACAO_FINANCEIRA`); pelo ERP, 422 `ORIGEM_AUTOMATICA`. A exclusão pelo ERP é só
 *   das origens manuais (`ORIGENS_CONTA_EXCLUIVEL`); as do ERP com documento por trás (recebimento, NF-e, crédito do
 *   cliente, renegociação, integrações) desfazem-se pelo documento.
 * - **Só sem baixa válida**: excluir e cancelar não apagam dinheiro; a parcela com baixa precisa do estorno antes.
 * - **Crédito do cliente**: a conta a receber de forma de crédito (a prazo, crédito de funcionário, boleto) muda o que
 *   desce ao caixa, e cada função aqui refaz o crédito da pessoa na mesma transação (a 7300001 já presa por quem chama:
 *   `travaVersao`).
 */
import {
  dec,
  decTexto,
  ORIGENS_CONTA_EXCLUIVEL,
  ORIGENS_CONTA_INTEGRACAO,
  ORIGENS_CONTA_SEM_PESSOA,
  PARCELAS_MAXIMO_CONTA,
  totalParcelas,
  type OrigemContaFinanceira,
  type TipoContaFinanceira,
} from '@genesis/shared';
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { garantirVersao } from '../comum/cadastro.js';
import { ErroApi } from '../comum/erros.js';
import {
  contasCorrentes,
  contasFinanceiras,
  parcelasFinanceiras,
  planosContas,
} from '../database/empresa/schema/index.js';
import type { DbEmpresa } from '../tenancy/tenancy.js';
import {
  ehIntegracao,
  exigirTravaVersao,
  financeiroDivergente,
  LOCALIZACAO_CONTAS,
  origemAutomatica,
  reais,
  regraFinanceira,
  usuarioDe,
  type DepsFinanceiro,
} from './comum.js';
import { conferirPlanoNaLoja } from './contas-correntes.js';
import {
  FORMA_DE_CREDITO,
  pessoaDoCreditoDaConta,
  recalcularCreditoPessoas,
  refazerCredito,
} from './credito-pessoas.js';

const ehDaIntegracao = (origem: string): boolean =>
  (ORIGENS_CONTA_INTEGRACAO as readonly string[]).includes(origem);

/** As origens dos documentos de entrada (o recebimento e a NF-e, F4-B13/B14): só o documento exclui a sua conta. */
const ORIGENS_DOCUMENTO_ENTRADA = [
  'recebimento',
  'nota_entrada',
] as const satisfies readonly OrigemContaFinanceira[];

/** Uma parcela da conta nova (MD 3.9.5; os valores em texto, já normalizados pelo zod ou pelo gerador). */
export interface NovaParcela {
  vencimento: string;
  valor: string;
  acrescimo?: string;
  desconto?: string;
  /** A forma da parcela, quando difere da conta (a venda com duas formas a prazo). */
  formaPagamentoId?: string | null;
  pagamentoVendaId?: string | null;
  codigoBarrasPix?: string | null;
  observacao?: string | null;
}

/** A conta nova (MD 3.9.4). */
export interface NovaConta {
  tipo: TipoContaFinanceira;
  origem: OrigemContaFinanceira;
  /** O documento de origem (a venda, a sessão, o recebimento…): com ele, a chave de idempotência. */
  origemId?: string | null;
  /** O pedaço do documento (o pagamento da venda, a forma da sessão); `''` quando a origem gera uma conta só. */
  origemItem?: string;
  pessoaId: string | null;
  descricao: string;
  documento?: string | null;
  lojaId: string;
  planoContasId: string;
  dataLancamento: string;
  /** O dia 1 do mês (`aaaa-mm-01`). */
  competencia: string;
  formaPagamentoId?: string | null;
  contaCorrentePrevistaId?: string | null;
  taxaPct?: string | null;
  diasRecebimento?: number | null;
  cobrancaRecorrenteId?: string | null;
  vendaId?: string | null;
  observacoes?: string | null;
  parcelas: readonly NovaParcela[];
}

export interface ContaCriada {
  id: string;
  codigo: number;
  /** Falso quando a chave de idempotência já existia com o mesmo conteúdo (nada foi gravado). */
  criada: boolean;
  parcelaIds: string[];
}

/**
 * O plano da conta: analítico e não excluído; pela mão, também ativo, do tipo da conta (receita no receber, despesa no
 * pagar, ou o passivo de valores a repassar) e permitido na loja (`planos_contas_lojas`, ERP 14.2; F4-B7: sem vínculo
 * vale em todas). A alteração da conta (F4-B7) confere de novo quando o plano ou a loja mudam.
 */
export async function conferirPlanoConta(
  tx: DbEmpresa,
  conta: { tipo: TipoContaFinanceira; planoContasId: string; lojaId: string },
  integracao: boolean,
): Promise<void> {
  const [p] = await tx
    .select({ tipo: planosContas.tipo, natureza: planosContas.natureza, ativo: planosContas.ativo })
    .from(planosContas)
    .where(and(eq(planosContas.id, conta.planoContasId), isNull(planosContas.excluidoEm)));
  const esperado = conta.tipo === 'receber' ? 'receita' : 'despesa';
  const ok =
    !!p &&
    p.natureza === 'analitica' &&
    (integracao || (p.ativo && (p.tipo === esperado || p.tipo === 'passivo')));
  if (!ok)
    throw new ErroApi(
      'VALIDACAO',
      conta.tipo === 'receber'
        ? 'Escolha um plano de contas de receita, analítico e ativo.'
        : 'Escolha um plano de contas de despesa, analítico e ativo.',
      { campos: { planoContasId: ['Plano de contas analítico, ativo e do tipo da conta'] } },
    );
  if (!integracao)
    await conferirPlanoNaLoja(
      tx,
      conta.planoContasId,
      conta.lojaId,
      'Este plano de contas não vale na loja da conta.',
    );
}

/** As formas de crédito entre a da conta e as das parcelas (quem decide se o crédito da pessoa muda). */
async function temFormaDeCredito(
  tx: DbEmpresa,
  formaIds: readonly (string | null | undefined)[],
): Promise<boolean> {
  const ids = [...new Set(formaIds.filter((id): id is string => !!id))];
  if (!ids.length) return false;
  const { rows } = await tx.execute<{ credito: boolean }>(sql`
    select exists (select 1 from formas_pagamento f
                    where f.id in (${sql.join(
                      ids.map((id) => sql`${id}`),
                      sql`, `,
                    )}) and ${FORMA_DE_CREDITO}) as credito`);
  return rows[0]?.credito ?? false;
}

/** O conteúdo que a chave de idempotência compara (o que muda o dinheiro, a pessoa e onde cai). */
function mesmoConteudo(
  atual: {
    conta: typeof contasFinanceiras.$inferSelect;
    parcelas: (typeof parcelasFinanceiras.$inferSelect)[];
  },
  nova: NovaConta,
): boolean {
  const c = atual.conta;
  if (
    c.tipo !== nova.tipo ||
    (c.pessoaId ?? null) !== (nova.pessoaId ?? null) ||
    c.lojaId !== nova.lojaId ||
    c.planoContasId !== nova.planoContasId ||
    (c.formaPagamentoId ?? null) !== (nova.formaPagamentoId ?? null) ||
    !dec(c.valorTotal).eq(dec(totalParcelas(nova.parcelas))) ||
    atual.parcelas.length !== nova.parcelas.length
  )
    return false;
  return nova.parcelas.every((p, i) => {
    const a = atual.parcelas[i]!;
    return (
      a.vencimento === p.vencimento &&
      dec(a.valor).eq(dec(p.valor)) &&
      dec(a.acrescimo).eq(dec(p.acrescimo ?? 0)) &&
      dec(a.desconto).eq(dec(p.desconto ?? 0)) &&
      (a.formaPagamentoId ?? null) === (p.formaPagamentoId ?? null)
    );
  });
}

/**
 * A conta corrente prevista viva, lida com `for key share`: a exclusão da conta corrente (F4-B5) trava a linha com
 * `for update` e só então confere as contas previstas nela; sem a trava, a conta gravada no meio ficaria prevista numa
 * conta corrente excluída (a exclusão é lógica: a FK não impede). Com ela, uma espera a outra. A da integração vem da
 * forma de pagamento (que não aponta para conta excluída) e não é recusada aqui: a idempotência repete o que já gravou.
 */
async function conferirContaPrevista(
  tx: DbEmpresa,
  contaCorrenteId: string,
  integracao: boolean,
): Promise<void> {
  const [c] = await tx
    .select({ id: contasCorrentes.id })
    .from(contasCorrentes)
    .where(and(eq(contasCorrentes.id, contaCorrenteId), isNull(contasCorrentes.excluidoEm)))
    .for('key share');
  if (!c && !integracao)
    throw new ErroApi('VALIDACAO', 'A conta corrente prevista não existe.', {
      campos: { contaCorrentePrevistaId: ['Conta corrente inexistente'] },
    });
}

/**
 * Cria a conta e as parcelas (MD 3.9.4, 3.9.5). O código vem da sequência; a quantidade de parcelas é a da lista (1 a
 * 120); o `valor_total` é a soma dos valores (`totalParcelas`). A conta das origens da integração só com a marca. Com
 * `origemId`, idempotente pela chave de origem. Auditoria `criar` (a da integração é do documento de origem, que o
 * gerador audita).
 */
export async function criarConta(tx: DbEmpresa, deps: DepsFinanceiro, nova: NovaConta): Promise<ContaCriada> {
  const integracao = ehIntegracao(deps);
  if (ehDaIntegracao(nova.origem) && !integracao)
    throw origemAutomatica('A conta desta origem é gerada pela integração das vendas e do caixa.');
  if (nova.origem !== 'manual' && nova.origem !== 'recorrencia' && !nova.origemId)
    throw new Error(`Conta de origem ${nova.origem} sem origem_id`);
  if (!nova.parcelas.length || nova.parcelas.length > PARCELAS_MAXIMO_CONTA)
    throw new ErroApi('VALIDACAO', `Informe de 1 a ${PARCELAS_MAXIMO_CONTA} parcelas.`, {
      campos: { parcelas: [`De 1 a ${PARCELAS_MAXIMO_CONTA} parcelas`] },
    });
  if (!nova.pessoaId && !(ORIGENS_CONTA_SEM_PESSOA as readonly string[]).includes(nova.origem))
    throw new ErroApi('VALIDACAO', 'Escolha a pessoa.', { campos: { pessoaId: ['Escolha a pessoa'] } });
  const valorTotal = totalParcelas(nova.parcelas);
  if (!dec(valorTotal).gt(0)) throw new ErroApi('VALIDACAO', 'O valor da conta precisa ser maior que zero.');
  await conferirPlanoConta(tx, nova, integracao);

  // O crédito muda: a 7300001 antes de qualquer trava de linha (Padrões, "Ordem das travas").
  const credito =
    nova.tipo === 'receber' &&
    !!nova.pessoaId &&
    (await temFormaDeCredito(tx, [nova.formaPagamentoId, ...nova.parcelas.map((p) => p.formaPagamentoId)]));
  if (credito) await exigirTravaVersao(tx);
  if (nova.contaCorrentePrevistaId) await conferirContaPrevista(tx, nova.contaCorrentePrevistaId, integracao);

  const usuario = usuarioDe(deps);
  const origemId = nova.origemId ?? null;
  const origemItem = nova.origemItem ?? '';
  const inseridas = await tx
    .insert(contasFinanceiras)
    .values({
      tipo: nova.tipo,
      origem: nova.origem,
      origemId,
      origemItem,
      pessoaId: nova.pessoaId,
      descricao: nova.descricao,
      documento: nova.documento ?? null,
      lojaId: nova.lojaId,
      planoContasId: nova.planoContasId,
      dataLancamento: nova.dataLancamento,
      competencia: nova.competencia,
      formaPagamentoId: nova.formaPagamentoId ?? null,
      contaCorrentePrevistaId: nova.contaCorrentePrevistaId ?? null,
      taxaPct: nova.taxaPct ?? null,
      diasRecebimento: nova.diasRecebimento ?? null,
      valorTotal,
      cobrancaRecorrenteId: nova.cobrancaRecorrenteId ?? null,
      vendaId: nova.vendaId ?? null,
      observacoes: nova.observacoes ?? null,
      criadoPorId: usuario,
      atualizadoPorId: usuario,
    })
    // A corrida de dois eventos com a mesma chave: o segundo espera o primeiro e cai aqui, sem erro de unicidade.
    .onConflictDoNothing({
      target: [contasFinanceiras.origem, contasFinanceiras.origemId, contasFinanceiras.origemItem],
      where: sql`excluido_em is null`,
    })
    .returning({ id: contasFinanceiras.id, codigo: contasFinanceiras.codigo });

  const inserida = inseridas[0];
  if (!inserida) {
    const [conta] = await tx
      .select()
      .from(contasFinanceiras)
      .where(
        and(
          eq(contasFinanceiras.origem, nova.origem),
          eq(contasFinanceiras.origemId, origemId!),
          eq(contasFinanceiras.origemItem, origemItem),
          isNull(contasFinanceiras.excluidoEm),
        ),
      );
    const parcelas = await tx
      .select()
      .from(parcelasFinanceiras)
      .where(and(eq(parcelasFinanceiras.contaId, conta!.id), isNull(parcelasFinanceiras.excluidoEm)))
      .orderBy(asc(parcelasFinanceiras.numero));
    if (!mesmoConteudo({ conta: conta!, parcelas }, nova))
      throw financeiroDivergente(
        `A conta de ${nova.origem} ${origemId}${origemItem ? ` (${origemItem})` : ''} já existe com outro conteúdo.`,
        { conta_id: conta!.id, conta_codigo: conta!.codigo },
      );
    return { id: conta!.id, codigo: conta!.codigo, criada: false, parcelaIds: parcelas.map((p) => p.id) };
  }

  const n = nova.parcelas.length;
  const parcelas = await tx
    .insert(parcelasFinanceiras)
    .values(
      nova.parcelas.map((p, i) => ({
        contaId: inserida.id,
        numero: i + 1,
        quantidadeParcelas: n,
        vencimento: p.vencimento,
        valor: decTexto(p.valor, 2),
        acrescimo: decTexto(p.acrescimo ?? 0, 2),
        desconto: decTexto(p.desconto ?? 0, 2),
        formaPagamentoId: p.formaPagamentoId ?? null,
        pagamentoVendaId: p.pagamentoVendaId ?? null,
        codigoBarrasPix: p.codigoBarrasPix ?? null,
        observacao: p.observacao ?? null,
        criadoPorId: usuario,
        atualizadoPorId: usuario,
      })),
    )
    .returning({ id: parcelasFinanceiras.id });

  if (!integracao)
    await deps.auditoria.registrar(tx, deps.origem, {
      acao: 'criar',
      entidade: 'contas_financeiras',
      registroId: inserida.id,
      localizacao: LOCALIZACAO_CONTAS[nova.tipo],
      lojaId: nova.lojaId,
      descricao: `Conta ${inserida.codigo} a ${nova.tipo} de ${reais(valorTotal)} em ${n} parcela(s): ${nova.descricao}`,
      depois: {
        codigo: inserida.codigo,
        tipo: nova.tipo,
        origem: nova.origem,
        pessoa_id: nova.pessoaId,
        plano_contas_id: nova.planoContasId,
        valor_total: valorTotal,
        parcelas: nova.parcelas.map((p) => ({
          vencimento: p.vencimento,
          valor: decTexto(p.valor, 2),
          acrescimo: decTexto(p.acrescimo ?? 0, 2),
          desconto: decTexto(p.desconto ?? 0, 2),
        })),
      },
    });
  if (credito) await refazerCredito(tx, deps, [nova.pessoaId]);
  return { id: inserida.id, codigo: inserida.codigo, criada: true, parcelaIds: parcelas.map((p) => p.id) };
}

/** A conta travada com as parcelas (para excluir e cancelar): a conta primeiro, as parcelas em ordem de id. */
async function travarConta(tx: DbEmpresa, contaId: string) {
  const [conta] = await tx
    .select()
    .from(contasFinanceiras)
    .where(and(eq(contasFinanceiras.id, contaId), isNull(contasFinanceiras.excluidoEm)))
    .for('update');
  if (!conta) throw ErroApi.naoEncontrado('Conta não encontrada.');
  const parcelas = await tx
    .select()
    .from(parcelasFinanceiras)
    .where(and(eq(parcelasFinanceiras.contaId, contaId), isNull(parcelasFinanceiras.excluidoEm)))
    .orderBy(asc(parcelasFinanceiras.id))
    .for('update');
  return { conta, parcelas };
}

/** As parcelas com baixa válida (a original não estornada que não é estorno). */
async function parcelasComBaixaValida(tx: DbEmpresa, parcelaIds: readonly string[]): Promise<Set<string>> {
  if (!parcelaIds.length) return new Set();
  const { rows } = await tx.execute<{ parcela_id: string }>(sql`
    select distinct parcela_id from baixas_financeiras
     where parcela_id in (${sql.join(
       parcelaIds.map((id) => sql`${id}`),
       sql`, `,
     )}) and estorno_de_id is null and not estornada`);
  return new Set(rows.map((r) => r.parcela_id));
}

/** A 7300001, quando a conta mexe no crédito de alguém (antes das travas das linhas); devolve a pessoa. */
async function travaDoCredito(tx: DbEmpresa, contaId: string): Promise<string | null> {
  const pessoaId = await pessoaDoCreditoDaConta(tx, contaId);
  if (pessoaId) await exigirTravaVersao(tx);
  return pessoaId;
}

/**
 * Exclui a conta (ERP 14.2, "Exclusão": só sem baixas válidas; contas de origem automática não são excluídas por aqui):
 * exclusão lógica da conta e das parcelas. Pelo ERP, só as origens manuais; o gerador exclui a sua (o rascunho que volta,
 * o documento desfeito). Libera a chave de idempotência (a origem pode gerar a conta de novo). Auditoria `excluir`. Com
 * `recusarRenegociada` (a exclusão pelo ERP), a conta com parcela Renegociada é 422 `PARCELA_RENEGOCIADA`. Com
 * `peloDocumento`, o documento de entrada exclui a sua (a conta toda cancelada do recebimento ou da NF-e, antes do
 * "Gerar financeiro" de novo, F4-B13).
 */
export async function excluirConta(
  tx: DbEmpresa,
  deps: DepsFinanceiro,
  contaId: string,
  opcoes: { recusarRenegociada?: boolean; peloDocumento?: boolean } = {},
): Promise<void> {
  const pessoaCredito = await travaDoCredito(tx, contaId);
  const { conta, parcelas } = await travarConta(tx, contaId);
  const doDocumento =
    opcoes.peloDocumento === true && (ORIGENS_DOCUMENTO_ENTRADA as readonly string[]).includes(conta.origem);
  if (
    !ehIntegracao(deps) &&
    !doDocumento &&
    !(ORIGENS_CONTA_EXCLUIVEL as readonly string[]).includes(conta.origem)
  )
    throw ehDaIntegracao(conta.origem)
      ? origemAutomatica('A conta gerada pela integração é desfeita pelo documento de origem, não excluída.')
      : regraFinanceira(
          'ORIGEM_COM_DOCUMENTO',
          'A conta gerada por um documento do ERP é desfeita pelo documento (recebimento, nota, renegociação).',
        );
  // A exclusão pelo ERP (F4-B7): a parcela renegociada levaria o vínculo junto; conferida nas linhas já travadas.
  if (opcoes.recusarRenegociada && parcelas.some((p) => p.situacao === 'renegociada'))
    throw regraFinanceira(
      'PARCELA_RENEGOCIADA',
      'A conta tem parcela renegociada: desfaça a renegociação antes de excluir.',
    );
  const comBaixa = await parcelasComBaixaValida(
    tx,
    parcelas.map((p) => p.id),
  );
  if (comBaixa.size)
    throw regraFinanceira('CONTA_COM_BAIXA', 'A conta tem baixa válida: estorne as baixas antes de excluir.');
  const agora = new Date();
  const usuario = usuarioDe(deps);
  if (parcelas.length)
    await tx
      .update(parcelasFinanceiras)
      .set({ excluidoEm: agora, atualizadoEm: agora, atualizadoPorId: usuario })
      .where(
        inArray(
          parcelasFinanceiras.id,
          parcelas.map((p) => p.id),
        ),
      );
  await tx
    .update(contasFinanceiras)
    .set({ excluidoEm: agora, atualizadoEm: agora, atualizadoPorId: usuario })
    .where(eq(contasFinanceiras.id, contaId));
  if (!ehIntegracao(deps))
    await deps.auditoria.registrar(tx, deps.origem, {
      acao: 'excluir',
      entidade: 'contas_financeiras',
      registroId: contaId,
      localizacao: LOCALIZACAO_CONTAS[conta.tipo as TipoContaFinanceira],
      lojaId: conta.lojaId,
      descricao: `Conta ${conta.codigo} excluída: ${conta.descricao}`,
      antes: { codigo: conta.codigo, valor_total: decTexto(conta.valorTotal, 2), parcelas: parcelas.length },
    });
  if (pessoaCredito) await recalcularCreditoPessoas(tx, [pessoaCredito]);
}

/** As situações que o cancelamento aceita: a parcela que ainda deve e não tem baixa. */
const SITUACOES_CANCELAVEIS = new Set(['em_aberto', 'boleto_enviado']);

/**
 * Cancela parcelas sem baixa válida (ERP 14.2, "Cancelamento por parcela com motivo"): situação `cancelada`, com a data
 * e o motivo. A parcela já cancelada fica como está; a quitada, a parcial, a renegociada e a com baixa válida recusam
 * (`PARCELA_COM_BAIXA`, `PARCELA_NAO_CANCELAVEL`). Na conta da integração, só o gerador. A versão lida pela tela (a da
 * parcela, ou a da conta no cancelamento inteiro) é conferida sob a trava, como na baixa: 409 `CONFLITO_VERSAO` se outra
 * gravação passou no meio.
 */
async function cancelarParcelasDaConta(
  tx: DbEmpresa,
  deps: DepsFinanceiro,
  contaId: string,
  filtro: ((p: typeof parcelasFinanceiras.$inferSelect) => boolean) | null,
  motivo: string,
  versao?: number,
): Promise<{ conta: typeof contasFinanceiras.$inferSelect; canceladas: string[] }> {
  const pessoaCredito = await travaDoCredito(tx, contaId);
  const { conta, parcelas } = await travarConta(tx, contaId);
  if (versao !== undefined) {
    // A parcela pedida (no cancelamento de uma) ou a conta (no da conta inteira).
    const lida = filtro ? parcelas.find((p) => filtro(p)) : conta;
    if (lida) await garantirVersao(tx, lida, versao);
  }
  if (ehDaIntegracao(conta.origem) && !ehIntegracao(deps))
    throw origemAutomatica(
      'A conta gerada pela integração é desfeita pelo documento de origem, não cancelada.',
    );
  // A conta inteira deixa de fora a parcela já cancelada e a renegociada (que já saiu do saldo pela renegociação).
  const alvo = parcelas.filter((p) =>
    filtro
      ? filtro(p) && p.situacao !== 'cancelada'
      : p.situacao !== 'cancelada' && p.situacao !== 'renegociada',
  );
  if (filtro && !parcelas.some((p) => filtro(p))) throw ErroApi.naoEncontrado('Parcela não encontrada.');
  const comBaixa = await parcelasComBaixaValida(
    tx,
    alvo.map((p) => p.id),
  );
  if (comBaixa.size)
    throw regraFinanceira(
      'PARCELA_COM_BAIXA',
      'A parcela tem baixa válida: estorne as baixas antes de cancelar.',
    );
  const naoCancelavel = alvo.find((p) => !SITUACOES_CANCELAVEIS.has(p.situacao));
  if (naoCancelavel)
    throw regraFinanceira(
      'PARCELA_NAO_CANCELAVEL',
      `A parcela ${naoCancelavel.numero}/${naoCancelavel.quantidadeParcelas} está ${naoCancelavel.situacao} e não pode ser cancelada.`,
    );
  if (alvo.length) {
    const agora = new Date();
    await tx
      .update(parcelasFinanceiras)
      .set({
        situacao: 'cancelada',
        canceladaEm: agora,
        motivoCancelamento: motivo,
        atualizadoEm: agora,
        atualizadoPorId: usuarioDe(deps),
      })
      .where(
        inArray(
          parcelasFinanceiras.id,
          alvo.map((p) => p.id),
        ),
      );
    if (!ehIntegracao(deps))
      await deps.auditoria.registrar(tx, deps.origem, {
        acao: 'cancelar',
        entidade: 'contas_financeiras',
        registroId: contaId,
        localizacao: LOCALIZACAO_CONTAS[conta.tipo as TipoContaFinanceira],
        lojaId: conta.lojaId,
        descricao: `Conta ${conta.codigo}: ${alvo.length} parcela(s) cancelada(s). Motivo: ${motivo}`,
        antes: { parcelas: alvo.map((p) => ({ id: p.id, numero: p.numero, situacao: p.situacao })) },
        depois: { situacao: 'cancelada', motivo },
      });
  }
  if (pessoaCredito) await recalcularCreditoPessoas(tx, [pessoaCredito]);
  return { conta, canceladas: alvo.map((p) => p.id) };
}

/**
 * Cancela uma parcela sem baixa válida, com o motivo (ERP 14.2; o corpo do `cancelamentoParcelaSchema`). `versao` é a da
 * parcela lida pela tela. Auditoria `cancelar` na conta.
 */
export async function cancelarParcela(
  tx: DbEmpresa,
  deps: DepsFinanceiro,
  parcelaId: string,
  motivo: string,
  versao?: number,
): Promise<void> {
  const [p] = await tx
    .select({ contaId: parcelasFinanceiras.contaId })
    .from(parcelasFinanceiras)
    .where(and(eq(parcelasFinanceiras.id, parcelaId), isNull(parcelasFinanceiras.excluidoEm)));
  if (!p) throw ErroApi.naoEncontrado('Parcela não encontrada.');
  await cancelarParcelasDaConta(tx, deps, p.contaId, (x) => x.id === parcelaId, motivo, versao);
}

/**
 * Cancela a conta inteira: todas as parcelas que não estão canceladas, só se nenhuma tem baixa válida (ERP 14.2). A
 * conta continua na lista, com as parcelas Canceladas (a exclusão é outra ação). `versao` é a da conta lida pela tela.
 * Auditoria `cancelar`.
 */
export async function cancelarConta(
  tx: DbEmpresa,
  deps: DepsFinanceiro,
  contaId: string,
  motivo: string,
  versao?: number,
): Promise<string[]> {
  return (await cancelarParcelasDaConta(tx, deps, contaId, null, motivo, versao)).canceladas;
}
