/**
 * As cobranças mensais do receber ("Criar cobranças mensais") e o "Repetir mensalmente" do pagar (Fase 4, F4-B10; ERP
 * 14.2, 14.3.1; MD 3.9.7; README da API › decisão 317): a recorrência (`cobrancas_recorrentes`) e as contas que ela gera.
 *
 * - **Uma conta por mês** (origem `recorrencia`, uma parcela, `cobranca_recorrente_id` apontando para a recorrência), com
 *   a chave de idempotência do núcleo pela competência: (`recorrencia`, id da cobrança, `aaaa-mm-01`). O mesmo mês
 *   gerado duas vezes (a tarefa que roda de novo, duas instâncias) cai na conta que já existe (`criarConta` devolve
 *   `criada: false`), e a `ultima_competencia_gerada` diz de onde a próxima geração continua.
 * - **Com término** (após N meses, em data), todas as contas nascem na criação; **indeterminada**, as contas até o mês
 *   de hoje (no fuso da loja) + 3, e a tarefa diária (`cobrancas-recorrentes.tarefa.ts`) gera o mês que entra no
 *   horizonte. O dia 31 vence no último dia do mês que não o tem (`vencimentoNaCompetencia`).
 * - **Alterar o valor a partir de um mês**: o valor da recorrência muda (as próximas contas nascem com ele) e o das contas
 *   do mês escolhido em diante que estão em aberto, sem baixa e com uma parcela só (o UPDATE do valor que o trigger da
 *   0036 deixa na origem `recorrencia`). A paga, a parcial, a cancelada, a renegociada e a dividida à mão ficam.
 * - **Encerrar**: a recorrência para (`encerrada`, não gera nem muda mais) e as contas do mês escolhido em diante que
 *   estão em aberto e sem baixa são canceladas com o motivo (`cancelarConta`); a paga e a parcial ficam.
 * - **O mês escolhido** no alterar e no encerrar não fica antes do mês de hoje na loja (422 `COBRANCA_MES_PASSADO`: as
 *   "futuras" do ERP 14.3.1; a conta vencida em aberto muda pela tela dela). Na indeterminada, os meses que ainda não
 *   nasceram antes dele (o mês escolhido depois do horizonte da tarefa) são gerados primeiro, com o valor de antes
 *   (`gerarAntesDe`): o reajuste "a partir de julho" não chega a maio e junho, e o encerramento "a partir de julho" não
 *   some com eles.
 * - **A loja de cada conta**: a conta gerada pode ter trocado de loja (a origem `recorrencia` deixa mudar). A de uma loja
 *   fora das permitidas da sessão não aparece no detalhe e fica como está no alterar e no encerrar (`ignoradas`), a
 *   mesma regra da rota da conta (`lerConta` › `garantirLojaDaConta`).
 *
 * O "Enviar cobrança automaticamente" fica desligado até a Fase 7 (F4-Q15 = D308): o contrato não o recebe. Nada daqui
 * desce ao PDV (`fn_versao_local`); a conta a receber de forma de crédito refaz o crédito do cliente no núcleo, com a
 * 7300001 presa por quem chama (`travaVersao`).
 */
import {
  competenciaDoDia,
  competenciasAGerar,
  dec,
  decTexto,
  descricaoDaCompetencia,
  horizonteCobranca,
  MESES_MAXIMO_COBRANCA,
  rotuloCompetencia,
  situacaoParcela,
  somarMesesCompetencia,
  vencimentoNaCompetencia,
  type AlteracaoValorCobranca,
  type CobrancaRecorrenteDetalhe,
  type CobrancaRecorrenteGravacao,
  type ContaDaCobranca,
  type EncerramentoCobranca,
  type PrazoCobranca,
  type SituacaoParcelaFinanceira,
  type StatusCobrancaRecorrente,
  type TerminoCobrancaRecorrente,
  type TipoContaFinanceira,
} from '@genesis/shared';
import { and, eq, isNull, sql } from 'drizzle-orm';
import type { SessaoErp } from '../auth/auth.service.js';
import { lojaPermitida } from '../autorizacao/lojas.js';
import { garantirVersao, metadados, nomeUsuario } from '../comum/cadastro.js';
import { ErroApi } from '../comum/erros.js';
import { lerHojeNaLoja } from '../comum/fuso.js';
import {
  cobrancasRecorrentes,
  contasFinanceiras,
  parcelasFinanceiras,
} from '../database/empresa/schema/index.js';
import type { DbEmpresa } from '../tenancy/tenancy.js';
import {
  cortar,
  exigirTravaVersao,
  LOCALIZACAO_CONTAS,
  reais,
  regraFinanceira,
  usuarioDe,
  type DepsFinanceiro,
} from './comum.js';
import { conferirLoja, conferirPessoa, garantirLojaDaConta, snapshotDaForma } from './contas-servico.js';
import { pessoaDoCreditoDaConta, recalcularCreditoPessoas } from './credito-pessoas.js';
import { cancelarConta, conferirPlanoConta, criarConta } from './lancamentos.js';

export type LinhaCobranca = typeof cobrancasRecorrentes.$inferSelect;

/** Onde a recorrência aparece na auditoria. */
export const LOCALIZACAO_COBRANCAS: Record<TipoContaFinanceira, string> = {
  pagar: 'Financeiro › Contas a pagar › Repetir mensalmente',
  receber: 'Financeiro › Contas a receber › Cobranças mensais',
};

const prazoDa = (c: LinhaCobranca): PrazoCobranca => ({
  primeiroMes: c.primeiroMes,
  diaVencimento: c.diaVencimento,
  terminoTipo: c.terminoTipo as TerminoCobrancaRecorrente,
  terminoMeses: c.terminoMeses,
  terminoData: c.terminoData,
});

/** O horizonte da geração: o mês de hoje + 3 na indeterminada; as outras vão até o término. */
const horizonteDa = (c: LinhaCobranca, hoje: string): string | null =>
  c.terminoTipo === 'indeterminado' ? horizonteCobranca(hoje) : null;

/** 422 da recorrência encerrada (não gera, não muda o valor, não encerra de novo). */
const recusaEncerrada = () =>
  regraFinanceira('COBRANCA_ENCERRADA', 'A recorrência já foi encerrada: ela não gera nem muda mais.');

/**
 * A recorrência viva do tipo da rota (404: a do pagar não abre pela rota do receber) e da loja permitida (403). Com
 * `travar`, `for update` (a geração, a alteração do valor, o encerramento: uma espera a outra).
 */
export async function lerCobranca(
  db: DbEmpresa,
  id: string,
  tipo: TipoContaFinanceira,
  sessao: SessaoErp | null,
  travar = false,
): Promise<LinhaCobranca> {
  const consulta = db
    .select()
    .from(cobrancasRecorrentes)
    .where(and(eq(cobrancasRecorrentes.id, id), isNull(cobrancasRecorrentes.excluidoEm)));
  const [c] = travar ? await consulta.for('update') : await consulta;
  if (!c || c.tipo !== tipo) throw ErroApi.naoEncontrado('Recorrência não encontrada.');
  if (sessao) garantirLojaDaConta(sessao, c.lojaId);
  return c;
}

/**
 * Gera as contas que faltam da recorrência (travada por quem chama), do mês depois da `ultima_competencia_gerada` (ou
 * do primeiro) até o término ou o horizonte, no máximo 120 de uma vez, e avança a `ultima_competencia_gerada`. `hoje` é
 * o dia na loja da recorrência (a data de lançamento das contas e a base do horizonte); `horizonte` troca o da
 * indeterminada (o `gerarAntesDe`). A pessoa excluída e a forma inativada recusam (422, a tarefa conta em `recusadas`):
 * a recorrência não lança conta para quem saiu do cadastro. Devolve as contas criadas agora.
 */
export async function gerarContasDaCobranca(
  tx: DbEmpresa,
  deps: DepsFinanceiro,
  c: LinhaCobranca,
  hoje: string,
  horizonte: string | null = horizonteDa(c, hoje),
): Promise<number> {
  if (c.status !== 'ativa') return 0;
  const meses = competenciasAGerar(prazoDa(c), c.ultimaCompetenciaGerada, horizonte);
  if (!meses.length) return 0;
  await conferirPessoa(tx, c.pessoaId);
  const snapshot = await snapshotDaForma(tx, c.formaPagamentoId);
  let criadas = 0;
  for (const competencia of meses) {
    const conta = await criarConta(tx, deps, {
      tipo: c.tipo as TipoContaFinanceira,
      origem: 'recorrencia',
      origemId: c.id,
      origemItem: competencia,
      pessoaId: c.pessoaId,
      descricao: descricaoDaCompetencia(c.descricaoModelo, competencia),
      lojaId: c.lojaId,
      planoContasId: c.planoContasId,
      dataLancamento: hoje,
      competencia,
      formaPagamentoId: c.formaPagamentoId,
      ...snapshot,
      cobrancaRecorrenteId: c.id,
      parcelas: [{ vencimento: vencimentoNaCompetencia(competencia, c.diaVencimento), valor: c.valor }],
    });
    if (conta.criada) criadas++;
  }
  const ultima = meses[meses.length - 1]!;
  await tx
    .update(cobrancasRecorrentes)
    .set({ ultimaCompetenciaGerada: ultima, atualizadoEm: new Date(), atualizadoPorId: usuarioDe(deps) })
    .where(eq(cobrancasRecorrentes.id, c.id));
  c.ultimaCompetenciaGerada = ultima;
  return criadas;
}

export interface CobrancaGravada {
  id: string;
  /** As contas geradas, alteradas ou canceladas. */
  contas: number;
  /**
   * As contas do período que ficaram como estavam (pagas, parciais, canceladas, renegociadas, divididas, de uma loja
   * fora das permitidas).
   */
  ignoradas: number;
  /** No alterar e no encerrar: os meses da indeterminada gerados antes do mês escolhido, com o valor de antes. */
  geradas: number;
}

/**
 * Cria a recorrência e as contas (ERP 14.3.1): a loja permitida, a pessoa viva, a forma ativa (o snapshot vai em cada
 * conta), o plano analítico, ativo, do tipo e permitido na loja. A indeterminada que começa tão atrás que passaria de
 * 120 meses até o horizonte recusa (422 `COBRANCA_MESES_DEMAIS`). Auditoria `criar` da recorrência e de cada conta.
 */
export async function criarCobranca(
  tx: DbEmpresa,
  deps: DepsFinanceiro,
  sessao: SessaoErp,
  tipo: TipoContaFinanceira,
  dados: CobrancaRecorrenteGravacao,
): Promise<CobrancaGravada> {
  const lojaId = dados.lojaId.toLowerCase();
  const pessoaId = dados.pessoaId.toLowerCase();
  const planoContasId = dados.planoContasId.toLowerCase();
  const formaPagamentoId = dados.formaPagamentoId?.toLowerCase() ?? null;
  await conferirLoja(tx, sessao, lojaId);
  await conferirPessoa(tx, pessoaId);
  await snapshotDaForma(tx, formaPagamentoId);
  await conferirPlanoConta(tx, { tipo, planoContasId, lojaId }, false);
  const hoje = await lerHojeNaLoja(tx, lojaId);
  if (dados.terminoTipo === 'indeterminado') {
    const meses = competenciasAGerar(dados, null, horizonteCobranca(hoje), MESES_MAXIMO_COBRANCA + 1);
    if (meses.length > MESES_MAXIMO_COBRANCA)
      throw regraFinanceira(
        'COBRANCA_MESES_DEMAIS',
        `O primeiro mês é tão antigo que passaria de ${MESES_MAXIMO_COBRANCA} contas de uma vez: escolha um primeiro mês mais perto.`,
      );
  }
  const usuario = usuarioDe(deps);
  const [linha] = await tx
    .insert(cobrancasRecorrentes)
    .values({
      tipo,
      pessoaId,
      descricaoModelo: dados.descricaoModelo,
      valor: dados.valor,
      diaVencimento: dados.diaVencimento,
      primeiroMes: dados.primeiroMes,
      terminoTipo: dados.terminoTipo,
      terminoMeses: dados.terminoMeses,
      terminoData: dados.terminoData,
      planoContasId,
      lojaId,
      formaPagamentoId,
      enviarCobrancaAuto: false,
      status: 'ativa',
      criadoPorId: usuario,
      atualizadoPorId: usuario,
    })
    .returning();
  const c = linha!;
  await deps.auditoria.registrar(tx, deps.origem, {
    acao: 'criar',
    entidade: 'cobrancas_recorrentes',
    registroId: c.id,
    localizacao: LOCALIZACAO_COBRANCAS[tipo],
    lojaId,
    descricao: `Recorrência mensal de ${reais(c.valor)} (dia ${c.diaVencimento}, a partir de ${rotuloCompetencia(c.primeiroMes)}): ${c.descricaoModelo}`,
    depois: {
      tipo,
      pessoa_id: pessoaId,
      valor: decTexto(c.valor, 2),
      dia_vencimento: c.diaVencimento,
      primeiro_mes: c.primeiroMes,
      termino_tipo: c.terminoTipo,
      termino_meses: c.terminoMeses,
      termino_data: c.terminoData,
      plano_contas_id: planoContasId,
      forma_pagamento_id: formaPagamentoId,
    },
  });
  const contas = await gerarContasDaCobranca(tx, deps, c, hoje);
  return { id: c.id, contas, ignoradas: 0, geradas: 0 };
}

/**
 * O mês escolhido no alterar e no encerrar (ERP 14.3.1, "afeta só as futuras"): não antes do mês de hoje na loja da
 * recorrência (422 `COBRANCA_MES_PASSADO`). Devolve o hoje da loja.
 */
async function conferirAPartirDe(tx: DbEmpresa, c: LinhaCobranca, aPartirDe: string): Promise<string> {
  const hoje = await lerHojeNaLoja(tx, c.lojaId);
  const mesAtual = competenciaDoDia(hoje);
  if (aPartirDe < mesAtual)
    throw regraFinanceira(
      'COBRANCA_MES_PASSADO',
      `Escolha um mês de ${rotuloCompetencia(mesAtual)} em diante: a recorrência muda só as contas futuras, e a vencida em aberto muda pela tela da própria conta.`,
    );
  return hoje;
}

/**
 * Na indeterminada, os meses entre a `ultima_competencia_gerada` e o mês escolhido ainda não nasceram (a tarefa gera só
 * até o mês de hoje + 3): eles são gerados agora, até o mês anterior ao escolhido, com o valor e o cadastro de antes
 * (ERP 14.3.1: o valor muda e a cobrança para **a partir de** <mês>, não antes). Mais de 120 de uma vez recusa (422
 * `COBRANCA_MESES_DEMAIS`); o cadastro que impede a geração (a pessoa excluída, a forma ou o plano inativados) recusa
 * com o mês até onde dá para escolher sem gerar (422 `COBRANCA_GERACAO_RECUSADA`). Devolve as contas criadas.
 */
async function gerarAntesDe(
  tx: DbEmpresa,
  deps: DepsFinanceiro,
  c: LinhaCobranca,
  hoje: string,
  aPartirDe: string,
  acao: string,
): Promise<number> {
  if (c.terminoTipo !== 'indeterminado') return 0;
  const ate = somarMesesCompetencia(aPartirDe, -1);
  const meses = competenciasAGerar(prazoDa(c), c.ultimaCompetenciaGerada, ate, MESES_MAXIMO_COBRANCA + 1);
  if (!meses.length) return 0;
  const proximo = meses[0]!;
  if (meses.length > MESES_MAXIMO_COBRANCA)
    throw regraFinanceira(
      'COBRANCA_MESES_DEMAIS',
      `O mês escolhido é tão distante que passaria de ${MESES_MAXIMO_COBRANCA} contas geradas antes dele: escolha um mês mais perto.`,
    );
  try {
    return await gerarContasDaCobranca(tx, deps, c, hoje, ate);
  } catch (e) {
    if (!(e instanceof ErroApi) || e.status !== 422) throw e;
    throw regraFinanceira(
      'COBRANCA_GERACAO_RECUSADA',
      `Para ${acao} a partir de ${rotuloCompetencia(aPartirDe)}, os meses de ${rotuloCompetencia(proximo)} a ${rotuloCompetencia(ate)} precisam ser lançados antes, com o valor de agora, e o cadastro impede: ${e.message} Acerte o cadastro ou escolha um mês até ${rotuloCompetencia(proximo)}.`,
    );
  }
}

/**
 * As contas vivas da recorrência do mês em diante, pela competência, e se a loja de cada uma está entre as permitidas
 * da sessão (a conta gerada pode ter mudado de loja: a de fora não muda por aqui).
 */
async function contasDoPeriodo(tx: DbEmpresa, sessao: SessaoErp, cobrancaId: string, aPartirDe: string) {
  const linhas = await tx
    .select({
      id: contasFinanceiras.id,
      codigo: contasFinanceiras.codigo,
      competencia: contasFinanceiras.competencia,
      lojaId: contasFinanceiras.lojaId,
    })
    .from(contasFinanceiras)
    .where(
      and(
        eq(contasFinanceiras.cobrancaRecorrenteId, cobrancaId),
        isNull(contasFinanceiras.excluidoEm),
        sql`${contasFinanceiras.competencia} >= ${aPartirDe}`,
      ),
    )
    .orderBy(contasFinanceiras.competencia, contasFinanceiras.id);
  return linhas.map((l) => ({ ...l, permitida: lojaPermitida(sessao, l.lojaId) }));
}

/**
 * A conta e as parcelas vivas dela travadas (a conta primeiro, as parcelas em ordem de id: a ordem do núcleo e da
 * alteração da conta), com a marca da baixa válida de cada parcela.
 */
async function travarContaDaCobranca(tx: DbEmpresa, contaId: string) {
  const [conta] = await tx
    .select({ valorTotal: contasFinanceiras.valorTotal })
    .from(contasFinanceiras)
    .where(eq(contasFinanceiras.id, contaId))
    .for('update');
  const { rows: parcelas } = await tx.execute<{
    id: string;
    situacao: SituacaoParcelaFinanceira;
    valor: string;
    acrescimo: string;
    desconto: string;
    valor_pago: string;
    com_baixa: boolean;
  }>(sql`
    select p.id, p.situacao, p.valor::text, p.acrescimo::text, p.desconto::text, p.valor_pago::text,
           exists (select 1 from baixas_financeiras b
                    where b.parcela_id = p.id and b.estorno_de_id is null and not b.estornada) as com_baixa
      from parcelas_financeiras p
     where p.conta_id = ${contaId} and p.excluido_em is null
     order by p.id
       for update of p`);
  return { valorTotal: conta!.valorTotal, parcelas };
}

/**
 * Muda o valor da recorrência e das contas do mês em diante que ainda estão em aberto, sem baixa e com uma parcela só
 * (ERP 14.3.1, "Alterar valor a partir de <mês>"). A conta cujo desconto passaria do valor novo fica. Auditoria `editar`
 * da recorrência e de cada conta alterada; o crédito do cliente refeito quando a conta é de forma de crédito.
 */
export async function alterarValorCobranca(
  tx: DbEmpresa,
  deps: DepsFinanceiro,
  sessao: SessaoErp,
  tipo: TipoContaFinanceira,
  id: string,
  dados: AlteracaoValorCobranca,
): Promise<CobrancaGravada> {
  const c = await lerCobranca(tx, id, tipo, sessao, true);
  await garantirVersao(tx, c, dados.versao);
  if (c.status !== 'ativa') throw recusaEncerrada();
  const hoje = await conferirAPartirDe(tx, c, dados.aPartirDe);
  // Os meses antes do escolhido nascem com o valor de antes (`c.valor` ainda é o velho).
  const geradas = await gerarAntesDe(tx, deps, c, hoje, dados.aPartirDe, 'alterar o valor');
  const usuario = usuarioDe(deps);
  const agora = new Date();
  await tx
    .update(cobrancasRecorrentes)
    .set({ valor: dados.valor, atualizadoEm: agora, atualizadoPorId: usuario })
    .where(eq(cobrancasRecorrentes.id, id));

  const pessoasCredito: (string | null)[] = [];
  const alteradas: number[] = [];
  let ignoradas = 0;
  for (const conta of await contasDoPeriodo(tx, sessao, id, dados.aPartirDe)) {
    if (!conta.permitida) {
      ignoradas++;
      continue;
    }
    const pessoaCredito = tipo === 'receber' ? await pessoaDoCreditoDaConta(tx, conta.id) : null;
    if (pessoaCredito) await exigirTravaVersao(tx);
    const { valorTotal, parcelas } = await travarContaDaCobranca(tx, conta.id);
    const p = parcelas[0];
    const alteravel =
      parcelas.length === 1 &&
      !!p &&
      p.situacao === 'em_aberto' &&
      !p.com_baixa &&
      dec(p.valor_pago).isZero() &&
      dec(p.desconto).lte(dec(dados.valor).plus(dec(p.acrescimo)));
    if (!alteravel) {
      ignoradas++;
      continue;
    }
    if (dec(p.valor).eq(dec(dados.valor))) continue;
    await tx
      .update(parcelasFinanceiras)
      .set({ valor: dados.valor, atualizadoEm: agora, atualizadoPorId: usuario })
      .where(eq(parcelasFinanceiras.id, p.id));
    await tx
      .update(contasFinanceiras)
      .set({ valorTotal: dados.valor, atualizadoEm: agora, atualizadoPorId: usuario })
      .where(eq(contasFinanceiras.id, conta.id));
    await deps.auditoria.registrar(tx, deps.origem, {
      acao: 'editar',
      entidade: 'contas_financeiras',
      registroId: conta.id,
      localizacao: LOCALIZACAO_CONTAS[tipo],
      lojaId: conta.lojaId,
      descricao: `Conta ${conta.codigo}: valor da recorrência de ${reais(p.valor)} para ${reais(dados.valor)}`,
      antes: { valor_total: decTexto(valorTotal, 2), parcelas: [{ id: p.id, valor: decTexto(p.valor, 2) }] },
      depois: { valor_total: dados.valor, parcelas: [{ id: p.id, valor: dados.valor }] },
    });
    alteradas.push(conta.codigo);
    pessoasCredito.push(pessoaCredito);
  }
  await deps.auditoria.registrar(tx, deps.origem, {
    acao: 'editar',
    entidade: 'cobrancas_recorrentes',
    registroId: id,
    localizacao: LOCALIZACAO_COBRANCAS[tipo],
    lojaId: c.lojaId,
    descricao: `Valor da recorrência de ${reais(c.valor)} para ${reais(dados.valor)} a partir de ${rotuloCompetencia(dados.aPartirDe)} (${alteradas.length} conta(s) alterada(s), ${ignoradas} mantida(s)${geradas ? `, ${geradas} gerada(s) antes com o valor de antes` : ''})`,
    antes: { valor: decTexto(c.valor, 2) },
    depois: {
      valor: dados.valor,
      a_partir_de: dados.aPartirDe,
      contas_alteradas: alteradas,
      ...(geradas ? { contas_geradas_antes: geradas } : {}),
    },
  });
  await recalcularCreditoPessoas(tx, pessoasCredito);
  return { id, contas: alteradas.length, ignoradas, geradas };
}

/**
 * Encerra a recorrência (ERP 14.3.1, "Encerrar recorrência"): `encerrada`, e as contas do mês em diante com todas as
 * parcelas em aberto (ou já canceladas) e sem baixa são canceladas com o motivo; a paga, a parcial e a renegociada
 * ficam. Auditoria `cancelar` da recorrência (e a do cancelamento de cada conta, no núcleo).
 */
export async function encerrarCobranca(
  tx: DbEmpresa,
  deps: DepsFinanceiro,
  sessao: SessaoErp,
  tipo: TipoContaFinanceira,
  id: string,
  dados: EncerramentoCobranca,
): Promise<CobrancaGravada> {
  const c = await lerCobranca(tx, id, tipo, sessao, true);
  await garantirVersao(tx, c, dados.versao);
  if (c.status !== 'ativa') throw recusaEncerrada();
  const hoje = await conferirAPartirDe(tx, c, dados.aPartirDe);
  // Encerrar "a partir de julho" com a indeterminada gerada até abril: maio e junho nascem antes de parar.
  const geradas = await gerarAntesDe(tx, deps, c, hoje, dados.aPartirDe, 'encerrar');
  await tx
    .update(cobrancasRecorrentes)
    .set({ status: 'encerrada', atualizadoEm: new Date(), atualizadoPorId: usuarioDe(deps) })
    .where(eq(cobrancasRecorrentes.id, id));
  const motivo = cortar(`Recorrência encerrada: ${dados.motivo}`, 255);
  const canceladas: number[] = [];
  let ignoradas = 0;
  for (const conta of await contasDoPeriodo(tx, sessao, id, dados.aPartirDe)) {
    if (!conta.permitida) {
      ignoradas++;
      continue;
    }
    const { parcelas } = await travarContaDaCobranca(tx, conta.id);
    const vivas = parcelas.filter((p) => p.situacao !== 'cancelada');
    if (!vivas.length) continue;
    const cancelavel = vivas.every(
      (p) => (p.situacao === 'em_aberto' || p.situacao === 'boleto_enviado') && !p.com_baixa,
    );
    if (!cancelavel) {
      ignoradas++;
      continue;
    }
    await cancelarConta(tx, deps, conta.id, motivo);
    canceladas.push(conta.codigo);
  }
  await deps.auditoria.registrar(tx, deps.origem, {
    acao: 'cancelar',
    entidade: 'cobrancas_recorrentes',
    registroId: id,
    localizacao: LOCALIZACAO_COBRANCAS[tipo],
    lojaId: c.lojaId,
    descricao: `Recorrência encerrada a partir de ${rotuloCompetencia(dados.aPartirDe)} (${canceladas.length} conta(s) cancelada(s), ${ignoradas} mantida(s)${geradas ? `, ${geradas} gerada(s) antes` : ''}). Motivo: ${dados.motivo}`,
    antes: { status: c.status },
    depois: {
      status: 'encerrada',
      a_partir_de: dados.aPartirDe,
      contas_canceladas: canceladas,
      ...(geradas ? { contas_geradas_antes: geradas } : {}),
      motivo: dados.motivo,
    },
  });
  return { id, contas: canceladas.length, ignoradas, geradas };
}

/**
 * A recorrência com os nomes e as contas vivas geradas (a primeira parcela viva de cada uma), só as das lojas
 * permitidas da sessão (a conta que mudou para outra loja não aparece a quem não vê aquela loja).
 */
export async function detalheCobranca(
  db: DbEmpresa,
  id: string,
  tipo: TipoContaFinanceira,
  sessao: SessaoErp,
): Promise<CobrancaRecorrenteDetalhe> {
  const c = await lerCobranca(db, id, tipo, sessao);
  const { rows: nomes } = await db.execute<{
    pessoa_nome: string;
    plano_codigo: string;
    plano_nome: string;
    loja_nome: string;
    forma_descricao: string | null;
  }>(sql`
    select pe.nome as pessoa_nome, pc.codigo as plano_codigo, pc.nome as plano_nome, l.nome as loja_nome,
           f.descricao as forma_descricao
      from cobrancas_recorrentes r
      join pessoas pe on pe.id = r.pessoa_id
      join planos_contas pc on pc.id = r.plano_contas_id
      join lojas l on l.id = r.loja_id
      left join formas_pagamento f on f.id = r.forma_pagamento_id
     where r.id = ${id}`);
  const n = nomes[0]!;
  const hoje = await lerHojeNaLoja(db, c.lojaId);
  const { rows } = await db.execute<{
    conta_id: string;
    conta_codigo: number;
    loja_id: string;
    competencia: string;
    descricao: string;
    parcela_id: string | null;
    vencimento: string | null;
    valor_liquido: string | null;
    valor_pago: string | null;
    situacao: SituacaoParcelaFinanceira | null;
    valor_total: string;
  }>(sql`
    select c.id as conta_id, c.codigo as conta_codigo, c.loja_id, c.competencia::text, c.descricao,
           c.valor_total::text, p.id as parcela_id, p.vencimento::text, p.valor_liquido::text, p.valor_pago::text, p.situacao
      from contas_financeiras c
      left join lateral (select * from parcelas_financeiras x
                          where x.conta_id = c.id and x.excluido_em is null
                          order by x.numero limit 1) p on true
     where c.cobranca_recorrente_id = ${id} and c.excluido_em is null
     order by c.competencia, c.codigo`);
  const contas: ContaDaCobranca[] = rows
    .filter((r) => lojaPermitida(sessao, r.loja_id))
    .map((r) => ({
      contaId: r.conta_id,
      contaCodigo: r.conta_codigo,
      competencia: r.competencia,
      descricao: r.descricao,
      parcelaId: r.parcela_id,
      vencimento: r.vencimento,
      valorLiquido: decTexto(r.valor_liquido ?? r.valor_total, 2),
      valorPago: decTexto(r.valor_pago ?? 0, 2),
      situacao: r.situacao,
      situacaoExibida:
        r.situacao && r.vencimento
          ? situacaoParcela(
              {
                situacao: r.situacao,
                vencimento: r.vencimento,
                valorLiquido: r.valor_liquido ?? '0',
                valorPago: r.valor_pago ?? '0',
              },
              hoje,
            )
          : null,
    }));
  return {
    ...metadados(c, await nomeUsuario(db, c.atualizadoPorId)),
    tipo: c.tipo as TipoContaFinanceira,
    pessoaId: c.pessoaId,
    pessoaNome: n.pessoa_nome,
    descricaoModelo: c.descricaoModelo,
    valor: decTexto(c.valor, 2),
    diaVencimento: c.diaVencimento,
    primeiroMes: c.primeiroMes,
    terminoTipo: c.terminoTipo as TerminoCobrancaRecorrente,
    terminoMeses: c.terminoMeses,
    terminoData: c.terminoData,
    planoContasId: c.planoContasId,
    planoContasCodigo: n.plano_codigo,
    planoContasNome: n.plano_nome,
    lojaId: c.lojaId,
    lojaNome: n.loja_nome,
    formaPagamentoId: c.formaPagamentoId,
    formaPagamentoDescricao: n.forma_descricao,
    status: c.status as StatusCobrancaRecorrente,
    ultimaCompetenciaGerada: c.ultimaCompetenciaGerada,
    contas,
  };
}
