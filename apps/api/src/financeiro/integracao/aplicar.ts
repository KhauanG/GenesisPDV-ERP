/**
 * O financeiro da venda **gravado** (Fase 4, F4-B15b; ERP 14.10; SYNC 10.1, 10.2; plano da Fase 4 › F4-B15b; README
 * da API › decisão 323): lê do banco o que o gerador puro (`financeiroDaVenda`, F4-B15) pede, chama o gerador e aplica
 * o resultado pelo núcleo (`criarConta` e `baixarParcela`, F4-B3, com a marca da integração). Um caminho só para os três
 * que chamam: o handler do `venda.finalizada` (o push, v1, v2 e v3), a finalização da venda do ERP e o reprocessamento
 * retroativo (F4-B19), que dão o mesmo financeiro para a mesma venda.
 *
 * - **A chave** `financeiro.integracao_ligada` desligada (o padrão): nada, nem leitura do resto.
 * - **O contexto** (o 5º argumento do gerador) vem daqui: a consolidação (`financeiro.consolidar_vendas_quitadas` da
 *   loja; a venda do ERP sempre `por_venda`), a "Caixa – loja" da loja (`chave_sistema = caixa_loja:<loja>`), o plano
 *   `gorjetas_a_repassar`, os aliases das pessoas citadas, as **contas dos pagamentos originais** dos
 *   `transferido_de_id` desta venda (`contasDosOriginais`, pela chave de origem `venda`/`<venda original>`/
 *   `<pagamento original>[:gorjeta|:troco]`) e os **pagamentos desta venda que outra venda refez** (`pagamentosTransferidos`:
 *   os ids, em minúsculas, citados pelo `transferido_de_id` de um pagamento de outra venda). As duas leituras fazem o
 *   "Cancelar e refazer" dar uma conta só nas duas ordens.
 * - **O savepoint** (`financeiro_venda`): a recusa do núcleo no meio (uma conta que já existe com outro conteúdo, a
 *   `FINANCEIRO_DIVERGENTE`; um gatilho do banco; a conta corrente que ficou inativa) desfaz **só o financeiro**, e a
 *   venda e o estoque ficam; o resultado vira pendência (`nucleo_recusou`). O erro que não é de dado (o deadlock, a
 *   serialização, a conexão, o de programação) propaga, e a transação inteira do evento é refeita ou vai à fila.
 * - **Pendente**: nenhum lançamento, o `FINANCEIRO_PENDENTE` (crítico, um por venda, `financeiro_pendente:<venda>`,
 *   `entidade = 'vendas'`) aberto com as pendências, salvo na venda do ERP, que devolve 422 antes de finalizar (quem
 *   chama decide: `alertar`). **Gerado**: o `FINANCEIRO_PENDENTE` aberto da venda fecha (o retroativo completou).
 * - **Idempotente** pela chave de origem do núcleo: a conta que já existe com o mesmo conteúdo volta `criada: false`, e
 *   as baixas dela não se repetem (nasceram com ela). O `pagamentos_venda.conta_financeira_id` e o
 *   `parcelas_financeiras.pagamento_venda_id` da conta religada gravam o mesmo valor de novo, sem efeito.
 * - **O crédito do cliente** (a prazo, crédito do funcionário, boleto): o núcleo trava a pessoa e recalcula a projeção
 *   (`refazerCredito`), que desce ao caixa no fluxo `pessoas`; exige a 7300001 já presa (o push e o ERP a pegam antes).
 */
import { ALERTA_FINANCEIRO_PENDENTE, CHAVE_INTEGRACAO_LIGADA, dec } from '@genesis/shared';
import { sql } from 'drizzle-orm';
import { AuditoriaService, type OrigemAcao } from '../../auditoria/auditoria.service.js';
import { ErroApi } from '../../comum/erros.js';
import { lerConfiguracao } from '../../configuracoes/valores.js';
import type { DbEmpresa } from '../../tenancy/tenancy.js';
import { gravarAlerta } from '../../sync/handlers/comum.js';
import { baixarParcela } from '../baixas.js';
import { INTEGRACAO_FINANCEIRA, type DepsFinanceiro } from '../comum.js';
import { criarConta } from '../lancamentos.js';
import {
  aplicarFinanceiroDaSessao,
  resumoFinanceiroDaSessao,
  travarSessaoDoFinanceiro,
  type ResultadoFinanceiroSessao,
} from './aplicar-caixa.js';
import {
  financeiroDaVenda,
  SUFIXO_ORIGEM_GORJETA,
  SUFIXO_ORIGEM_TROCO,
  type AnotacaoVenda,
  type ConsolidacaoVendasQuitadas,
  type ContaCorrenteDoFinanceiro,
  type ContaDoOriginal,
  type ContextoFinanceiroVenda,
  type FormaDoFinanceiro,
  type PagamentoDoFinanceiro,
  type ParcelaVendaDoFinanceiro,
  type PendenciaVenda,
  type PlanoDoFinanceiro,
  type VendaDoFinanceiro,
} from './venda.js';

const minusculo = (v: string) => v.toLowerCase();
const listaUuid = (ids: readonly string[]) => `{${[...new Set(ids.map(minusculo))].join(',')}}`;

/** Quem chama: o push do caixa, a finalização do ERP ou o reprocessamento retroativo (F4-B19). */
export type CanalFinanceiroVenda = 'pdv' | 'erp' | 'retroativo';

export interface OpcoesFinanceiroVenda {
  canal: CanalFinanceiroVenda;
  /** A origem das linhas gravadas (o operador da venda no push, o usuário no ERP). */
  origem: OrigemAcao;
  /**
   * As somas da venda não fecham (o `VENDA_INCONSISTENTE`): o push passa o que acabou de conferir; ausente, lê o alerta
   * da venda (o retroativo).
   */
  inconsistente?: boolean;
  /** Abre o `FINANCEIRO_PENDENTE` na pendência (o push e o retroativo); a venda do ERP recusa com 422 no lugar. */
  alertar: boolean;
  /**
   * O crédito das pessoas refeito uma vez no fim do lote (o retroativo, F4-B19, como a importação das contas): o núcleo
   * só guarda a pessoa aqui, e quem chama roda o `recalcularCreditoPessoas` ainda com a 7300001.
   */
  creditoAdiado?: Set<string>;
}

/** Uma conta gravada (ou já existente com o mesmo conteúdo) pelo financeiro da venda. */
export interface ContaDaVenda {
  id: string;
  codigo: number;
  criada: boolean;
}

export type ResultadoFinanceiroVenda =
  | { situacao: 'desligada' }
  | {
      situacao: 'gerado';
      contas: ContaDaVenda[];
      /** As contas do pagamento original do "Cancelar e refazer" religadas ao pagamento novo. */
      religadas: number;
      baixas: number;
      anotacoes: AnotacaoVenda[];
      /** O `FINANCEIRO_PENDENTE` aberto que esta geração fechou. */
      pendenteFechado: boolean;
      /** A conta complementar da sessão já fechada (F4-B16), na venda do caixa que chegou depois do fechamento. */
      sessao?: ResultadoFinanceiroSessao;
    }
  | {
      situacao: 'pendente';
      pendencias: PendenciaFinanceiroVenda[];
      anotacoes: AnotacaoVenda[];
      /** O `FINANCEIRO_PENDENTE` é novo (o aberto com a mesma chave fica). */
      alertaNovo: boolean;
      sessao?: ResultadoFinanceiroSessao;
    };

/** A pendência do gerador ou a recusa do núcleo no meio da gravação (`nucleo_recusou`). */
export type PendenciaFinanceiroVenda =
  | PendenciaVenda
  | {
      motivo: 'nucleo_recusou';
      mensagem: string;
      pagamentoVendaId: null;
      formaPagamentoId: null;
      /** O código da recusa (`FINANCEIRO_DIVERGENTE`, `CONTA_CORRENTE_INATIVA`, o do banco…). */
      codigo: string;
    };

/** A chave de deduplicação do `FINANCEIRO_PENDENTE` da venda. */
export const chaveFinanceiroPendente = (vendaId: string) => `financeiro_pendente:${minusculo(vendaId)}`;

/** A resolução automática do `FINANCEIRO_PENDENTE` quando o financeiro da venda foi gerado. */
const RESOLUCAO_FINANCEIRO_GERADO = 'O financeiro da venda foi gerado.';

/** A recusa do núcleo que vira pendência (desfeita no savepoint); o resto propaga. Também a da sessão (F4-B16). */
export function recusaDeDado(e: unknown): { codigo: string; mensagem: string } | null {
  // O código estável da regra fica em `detalhes.codigo` (`FINANCEIRO_DIVERGENTE`, `CONTA_CORRENTE_INATIVA`…); o
  // `codigo` do envelope (`CONFLITO`, `REGRA_NEGOCIO`) só quando a recusa não traz um.
  if (e instanceof ErroApi) {
    if (e.status >= 500) return null;
    const estavel = e.extras.detalhes?.codigo;
    return { codigo: typeof estavel === 'string' ? estavel : e.codigo, mensagem: e.message };
  }
  const bruto = e as { code?: string; message?: string; cause?: { code?: string; message?: string } } | null;
  const pg = bruto?.code ? bruto : bruto?.cause;
  const codigo = typeof pg?.code === 'string' ? pg.code : '';
  // 22 (dado inválido), 23 (integridade) e P0001 (o `raise exception` dos gatilhos): o dado, não a transação.
  if (codigo.startsWith('22') || codigo.startsWith('23') || codigo === 'P0001')
    return { codigo, mensagem: pg?.message ?? 'O banco recusou o lançamento.' };
  return null;
}

/**
 * Gera e grava o financeiro de uma venda já gravada (ver o cabeçalho). Exige a 7300001 presa quando há crédito de
 * cliente (o núcleo confere). Nunca lança a pendência: devolve-a, e quem chama decide (o ERP recusa com 422).
 */
export async function aplicarFinanceiroDaVenda(
  tx: DbEmpresa,
  vendaId: string,
  opcoes: OpcoesFinanceiroVenda,
): Promise<ResultadoFinanceiroVenda> {
  if ((await lerConfiguracao<boolean>(tx, CHAVE_INTEGRACAO_LIGADA)) !== true)
    return { situacao: 'desligada' };
  const id = minusculo(vendaId);
  const lido = await lerVendaDoFinanceiro(tx, id, opcoes);
  const r = await aplicarLido(tx, id, lido, opcoes);
  // F4-B16: a venda do caixa que chega com a sessão dela já fechada (o evento atrasado, o reprocessado do erro) gera a
  // conta complementar da sessão pelo que falta; com a sessão aberta, a consolidação do fechamento a inclui. A trava da
  // sessão enfileira esta venda com o fechamento forçado do mesmo turno (`aplicarFinanceiroDaSessao`).
  const daSessao =
    opcoes.canal === 'pdv' &&
    lido.sessaoCaixaId !== null &&
    lido.contexto.consolidarVendasQuitadas === 'por_sessao' &&
    lido.pagamentos.some((p) => p.lancaQuitada || (dec(p.troco || 0).gt(0) && p.tipoForma !== 'dinheiro'));
  if (!daSessao) return r;
  const sessao = await travarSessaoDoFinanceiro(tx, lido.sessaoCaixaId!);
  if (sessao?.status !== 'fechada') return r;
  return { ...r, sessao: await aplicarFinanceiroDaSessao(tx, sessao.id, { origem: opcoes.origem }) };
}

/**
 * O financeiro esperado da venda (a leitura e o gerador), sem gravar nem travar: o conferir do F4-B19b (README da API ›
 * decisão 328). `semOriginais` = como o retroativo o gera num financeiro vazio: sem as contas dos pagamentos originais do
 * "Cancelar e refazer", a venda refeita dá a conta dela (a do original não nasce, pelo `pagamentosTransferidos`).
 */
export async function planejarFinanceiroDaVenda(
  tx: DbEmpresa,
  vendaId: string,
  opcoes: OpcoesFinanceiroVenda & { semOriginais?: boolean },
): Promise<{ lido: VendaLida; resultado: ReturnType<typeof financeiroDaVenda> }> {
  const lido = await lerVendaDoFinanceiro(tx, minusculo(vendaId), opcoes);
  if (opcoes.semOriginais) lido.contexto = { ...lido.contexto, contasDosOriginais: new Map() };
  return {
    lido,
    resultado: financeiroDaVenda(lido.venda, lido.pagamentos, lido.parcelas, lido.formas, lido.contexto),
  };
}

/** O financeiro da própria venda (o gerador e o núcleo, no savepoint). */
async function aplicarLido(
  tx: DbEmpresa,
  id: string,
  lido: VendaLida,
  opcoes: OpcoesFinanceiroVenda,
): Promise<Exclude<ResultadoFinanceiroVenda, { situacao: 'desligada' }>> {
  const resultado = financeiroDaVenda(lido.venda, lido.pagamentos, lido.parcelas, lido.formas, lido.contexto);
  if (resultado.situacao === 'pendente')
    return pendente(tx, lido.venda, resultado.pendencias, resultado, opcoes);

  const deps: DepsFinanceiro = {
    auditoria: new AuditoriaService(),
    origem: opcoes.origem,
    integracao: INTEGRACAO_FINANCEIRA,
    ...(opcoes.creditoAdiado ? { creditoAdiado: opcoes.creditoAdiado } : {}),
  };
  const contas: ContaDaVenda[] = [];
  let religadas = 0;
  let baixas = 0;
  await tx.execute(sql.raw('savepoint financeiro_venda'));
  try {
    for (const l of resultado.lancamentos) {
      if (l.tipo === 'religar') {
        await tx.execute(sql`
          update parcelas_financeiras set pagamento_venda_id = ${l.pagamentoVendaId}
           where id = any(${listaUuid(l.parcelaIds)}::uuid[])
             and pagamento_venda_id is distinct from ${l.pagamentoVendaId}`);
        if (l.vinculaPagamento) await vincularPagamento(tx, l.pagamentoVendaId, l.contaId);
        religadas++;
        continue;
      }
      const criada = await criarConta(tx, deps, l.conta);
      contas.push({ id: criada.id, codigo: criada.codigo, criada: criada.criada });
      // A conta que já existia (o reenvio, o retroativo de novo) nasceu com as baixas dela.
      if (criada.criada)
        for (const b of l.baixas) {
          await baixarParcela(tx, deps, criada.parcelaIds[b.parcela]!, b.baixa);
          baixas++;
        }
      if (l.vinculaPagamento && l.pagamentoVendaId)
        await vincularPagamento(tx, l.pagamentoVendaId, criada.id);
    }
    await tx.execute(sql.raw('release savepoint financeiro_venda'));
  } catch (e) {
    const recusa = recusaDeDado(e);
    if (!recusa) throw e;
    await tx.execute(sql.raw('rollback to savepoint financeiro_venda'));
    const pendencia: PendenciaFinanceiroVenda = {
      motivo: 'nucleo_recusou',
      mensagem: `O financeiro recusou o lançamento da venda ${lido.venda.numeroExibicao}: ${recusa.mensagem}`,
      pagamentoVendaId: null,
      formaPagamentoId: null,
      codigo: recusa.codigo,
    };
    return pendente(tx, lido.venda, [pendencia], resultado, opcoes);
  }
  const pendenteFechado = await fecharFinanceiroPendente(tx, id);
  return {
    situacao: 'gerado',
    contas,
    religadas,
    baixas,
    anotacoes: resultado.anotacoes,
    pendenteFechado,
  };
}

/** O que o financeiro fez, para o resultado do evento e a auditoria da venda (vazio com a chave desligada). */
export function resumoFinanceiroDaVenda(r: ResultadoFinanceiroVenda): {
  financeiro?: Record<string, unknown>;
} {
  if (r.situacao === 'desligada') return {};
  const sessao = r.sessao ? resumoFinanceiroDaSessao(r.sessao) : undefined;
  if (r.situacao === 'pendente')
    return {
      financeiro: {
        pendente: true,
        motivos: [...new Set(r.pendencias.map((p) => p.motivo))],
        ...(sessao ? { sessao } : {}),
      },
    };
  return {
    financeiro: {
      contas: r.contas.map((c) => c.id),
      criadas: r.contas.filter((c) => c.criada).length,
      ...(r.baixas ? { baixas: r.baixas } : {}),
      ...(r.religadas ? { religadas: r.religadas } : {}),
      ...(r.pendenteFechado ? { pendente_fechado: true } : {}),
      ...(sessao ? { sessao } : {}),
    },
  };
}

/** O pagamento aponta a conta dele (a principal; a da gorjeta quando o pagamento é só gorjeta). */
async function vincularPagamento(tx: DbEmpresa, pagamentoId: string, contaId: string): Promise<void> {
  await tx.execute(sql`
    update pagamentos_venda set conta_financeira_id = ${contaId}
     where id = ${pagamentoId} and conta_financeira_id is distinct from ${contaId}`);
}

/** A pendência: o `FINANCEIRO_PENDENTE` da venda (quando `alertar`) e o resultado. */
async function pendente(
  tx: DbEmpresa,
  venda: VendaDoFinanceiro,
  pendencias: PendenciaFinanceiroVenda[],
  resultado: { anotacoes: AnotacaoVenda[] },
  opcoes: OpcoesFinanceiroVenda,
): Promise<Extract<ResultadoFinanceiroVenda, { situacao: 'pendente' }>> {
  let alertaNovo = false;
  if (opcoes.alertar) {
    const motivos = [...new Set(pendencias.map((p) => p.mensagem))];
    alertaNovo = await gravarAlerta(tx, {
      tipo: ALERTA_FINANCEIRO_PENDENTE,
      severidade: 'critico',
      titulo:
        `Venda ${venda.numeroExibicao}: o financeiro não foi gerado. Corrija o cadastro indicado.`.slice(
          0,
          150,
        ),
      mensagem:
        `A venda foi aceita e o estoque saiu, mas as contas dela não foram lançadas: ${motivos.join(' ')} ` +
        'Corrija o cadastro indicado: o reprocessamento do financeiro gera as contas da venda depois.',
      lojaId: venda.lojaId,
      entidade: 'vendas',
      registroId: minusculo(venda.id),
      dados: {
        venda_id: minusculo(venda.id),
        numero_exibicao: venda.numeroExibicao,
        canal: opcoes.canal,
        pendencias,
      },
      chaveDeduplicacao: chaveFinanceiroPendente(venda.id),
    });
  }
  return { situacao: 'pendente', pendencias, anotacoes: resultado.anotacoes, alertaNovo };
}

/** Fecha o `FINANCEIRO_PENDENTE` aberto da venda (o retroativo gerou). Devolve se fechou algum. */
export async function fecharFinanceiroPendente(tx: DbEmpresa, vendaId: string): Promise<boolean> {
  const { rows } = await tx.execute<{ id: string }>(sql`
    update alertas
       set resolvido_em = now(), resolucao = ${RESOLUCAO_FINANCEIRO_GERADO}, atualizado_em = now()
     where tipo = ${ALERTA_FINANCEIRO_PENDENTE}
       and chave_deduplicacao = ${chaveFinanceiroPendente(vendaId)}
       and resolvido_em is null and excluido_em is null
    returning id`);
  return rows.length > 0;
}

export interface VendaLida {
  venda: VendaDoFinanceiro;
  /** A sessão de caixa da venda do caixa (`null` na do ERP). */
  sessaoCaixaId: string | null;
  pagamentos: PagamentoDoFinanceiro[];
  parcelas: ParcelaVendaDoFinanceiro[];
  formas: Map<string, FormaDoFinanceiro>;
  contexto: ContextoFinanceiroVenda;
}

/** Lê a venda, os pagamentos, as parcelas, o cadastro das formas e o contexto do gerador. */
async function lerVendaDoFinanceiro(
  tx: DbEmpresa,
  vendaId: string,
  opcoes: OpcoesFinanceiroVenda,
): Promise<VendaLida> {
  const { rows: vendasLidas } = await tx.execute<{
    id: string;
    numero_exibicao: string;
    loja_id: string;
    dia_operacional: string | null;
    status: string;
    canal: string;
    cliente_id: string | null;
    custo_total: string | null;
    sessao_caixa_id: string | null;
    inconsistente: boolean;
  }>(sql`
    select v.id, v.numero_exibicao, v.loja_id, v.dia_operacional::text as dia_operacional, v.status, v.canal,
           v.cliente_id, v.custo_total::text as custo_total, v.sessao_caixa_id,
           exists (select 1 from alertas a
                    where a.tipo = 'VENDA_INCONSISTENTE' and a.chave_deduplicacao = 'venda_inconsistente:' || v.id::text
                      and a.excluido_em is null) as inconsistente
      from vendas v
     where v.id = ${vendaId}`);
  const v = vendasLidas[0];
  if (!v || !v.dia_operacional) throw new Error(`Financeiro da venda: venda ${vendaId} sem dia operacional`);
  const venda: VendaDoFinanceiro = {
    id: v.id,
    numeroExibicao: v.numero_exibicao,
    lojaId: v.loja_id,
    diaOperacional: v.dia_operacional,
    status: v.status,
    clienteId: v.cliente_id,
    custoTotal: v.custo_total,
    inconsistente: opcoes.inconsistente ?? v.inconsistente,
  };

  const { rows: pagamentosLidos } = await tx.execute<{
    id: string;
    sequencia: number;
    forma_pagamento_id: string;
    descricao_forma: string;
    tipo_forma: string;
    valor: string;
    troco: string;
    valor_taxa_servico: string;
    parcelas: number;
    status: string | null;
    lanca_quitada: boolean;
    taxa_pct: string;
    pessoa_id: string | null;
    transferido_de_id: string | null;
  }>(sql`
    select id, sequencia, forma_pagamento_id, descricao_forma, tipo_forma, valor::text as valor,
           troco::text as troco, valor_taxa_servico::text as valor_taxa_servico, parcelas, status, lanca_quitada,
           taxa_pct::text as taxa_pct, pessoa_id, transferido_de_id
      from pagamentos_venda
     where venda_id = ${vendaId} and excluido_em is null
     order by sequencia`);
  const pagamentos: PagamentoDoFinanceiro[] = pagamentosLidos.map((r) => ({
    id: r.id,
    sequencia: r.sequencia,
    formaPagamentoId: r.forma_pagamento_id,
    descricaoForma: r.descricao_forma,
    tipoForma: r.tipo_forma,
    valor: r.valor,
    troco: r.troco,
    valorTaxaServico: r.valor_taxa_servico,
    parcelas: r.parcelas,
    status: r.status,
    lancaQuitada: r.lanca_quitada,
    taxaPct: r.taxa_pct,
    pessoaId: r.pessoa_id,
    transferidoDeId: r.transferido_de_id,
  }));
  const idsPagamentos = pagamentos.map((p) => p.id);

  const { rows: parcelasLidas } = idsPagamentos.length
    ? await tx.execute<{ pagamento_venda_id: string; numero: number; vencimento: string; valor: string }>(sql`
        select pagamento_venda_id, numero, vencimento::text as vencimento, valor::text as valor
          from parcelas_venda
         where pagamento_venda_id = any(${listaUuid(idsPagamentos)}::uuid[]) and excluido_em is null
         order by pagamento_venda_id, numero`)
    : { rows: [] };
  const parcelas: ParcelaVendaDoFinanceiro[] = parcelasLidas.map((r) => ({
    pagamentoVendaId: r.pagamento_venda_id,
    numero: r.numero,
    vencimento: r.vencimento,
    valor: r.valor,
  }));

  const formas = await lerFormas(
    tx,
    pagamentos.map((p) => p.formaPagamentoId),
  );
  const contexto = await lerContexto(tx, venda, v.canal, pagamentos, opcoes);
  return { venda, sessaoCaixaId: v.sessao_caixa_id, pagamentos, parcelas, formas, contexto };
}

/** O cadastro atual das formas dos pagamentos, com a conta corrente e o plano (os excluídos não vêm). */
export async function lerFormas(
  tx: DbEmpresa,
  ids: readonly string[],
): Promise<Map<string, FormaDoFinanceiro>> {
  const formas = new Map<string, FormaDoFinanceiro>();
  if (!ids.length) return formas;
  const { rows } = await tx.execute<{
    id: string;
    tipo_forma: string;
    a_prazo: boolean;
    credito_funcionario: boolean;
    e_boleto: boolean;
    dias_recebimento: number;
    conta_id: string | null;
    conta_ativa: boolean | null;
    plano_id: string | null;
    plano_ativo: boolean | null;
    plano_natureza: string | null;
  }>(sql`
    select f.id, f.tipo_forma, f.a_prazo, f.credito_funcionario, f.e_boleto, f.dias_recebimento,
           cc.id as conta_id, cc.ativa as conta_ativa, pc.id as plano_id, pc.ativo as plano_ativo,
           pc.natureza as plano_natureza
      from formas_pagamento f
      left join contas_correntes cc on cc.id = f.conta_corrente_id and cc.excluido_em is null
      left join planos_contas pc on pc.id = f.plano_contas_id and pc.excluido_em is null
     where f.id = any(${listaUuid(ids)}::uuid[]) and f.excluido_em is null`);
  for (const r of rows)
    formas.set(minusculo(r.id), {
      id: r.id,
      tipoForma: r.tipo_forma,
      aPrazo: r.a_prazo,
      creditoFuncionario: r.credito_funcionario,
      eBoleto: r.e_boleto,
      diasRecebimento: r.dias_recebimento,
      contaCorrente: r.conta_id ? { id: r.conta_id, ativa: r.conta_ativa === true } : null,
      plano: r.plano_id
        ? { id: r.plano_id, ativo: r.plano_ativo === true, analitica: r.plano_natureza === 'analitica' }
        : null,
    });
  return formas;
}

/** O 5º argumento do gerador (ver o cabeçalho). */
async function lerContexto(
  tx: DbEmpresa,
  venda: VendaDoFinanceiro,
  canal: string,
  pagamentos: readonly PagamentoDoFinanceiro[],
  opcoes: OpcoesFinanceiroVenda,
): Promise<ContextoFinanceiroVenda> {
  // A venda do ERP não tem sessão de caixa: sempre por venda (ERP 14.10).
  const consolidarVendasQuitadas: ConsolidacaoVendasQuitadas =
    opcoes.canal === 'erp' || canal === 'erp'
      ? 'por_venda'
      : ((await lerConfiguracao<ConsolidacaoVendasQuitadas>(
          tx,
          'financeiro.consolidar_vendas_quitadas',
          venda.lojaId,
        )) ?? 'por_sessao');

  const caixaLoja = await lerCaixaLoja(tx, venda.lojaId);
  const planoGorjetas = await lerPlanoGorjetas(tx);

  const pessoas = [
    ...pagamentos.flatMap((p) => (p.pessoaId ? [p.pessoaId] : [])),
    ...(venda.clienteId ? [venda.clienteId] : []),
  ];
  const aliasesPessoas = new Map<string, string>();
  if (pessoas.length) {
    const { rows } = await tx.execute<{ alias_id: string; pessoa_id: string }>(sql`
      select alias_id, pessoa_id from pessoas_aliases
       where alias_id = any(${listaUuid(pessoas)}::uuid[]) and excluido_em is null`);
    for (const r of rows) aliasesPessoas.set(minusculo(r.alias_id), minusculo(r.pessoa_id));
  }

  // "Cancelar e refazer", de um lado: as contas vivas dos pagamentos originais que esta venda refez.
  const originais = pagamentos.flatMap((p) => (p.transferidoDeId ? [minusculo(p.transferidoDeId)] : []));
  const contasDosOriginais = new Map<string, ContaDoOriginal[]>();
  if (originais.length) {
    const itens = originais.flatMap((o) => [o, `${o}${SUFIXO_ORIGEM_GORJETA}`, `${o}${SUFIXO_ORIGEM_TROCO}`]);
    const { rows } = await tx.execute<{
      id: string;
      origem_item: string;
      valor_total: string;
      parcela_ids: string[] | null;
    }>(sql`
      select c.id, c.origem_item, c.valor_total::text as valor_total,
             array(select p.id::text from parcelas_financeiras p
                    where p.conta_id = c.id and p.excluido_em is null and p.situacao <> 'cancelada'
                    order by p.numero) as parcela_ids
        from contas_financeiras c
       where c.origem = 'venda' and c.excluido_em is null
         and c.origem_item = any(${`{${itens.join(',')}}`}::text[])
         -- Sem o cast do origem_item (o de outra origem não é uuid, e o Postgres não garante a ordem dos filtros).
         and c.origem_id = (select pv.venda_id from pagamentos_venda pv
                             where pv.id = any(${listaUuid(originais)}::uuid[])
                               and pv.id::text = split_part(c.origem_item, ':', 1))`);
    for (const r of rows) {
      const original = minusculo(r.origem_item.split(':')[0]!);
      const lista = contasDosOriginais.get(original) ?? [];
      lista.push({
        id: r.id,
        origemItem: r.origem_item,
        valorTotal: r.valor_total,
        parcelaIds: r.parcela_ids ?? [],
      });
      contasDosOriginais.set(original, lista);
    }
  }

  // Do outro lado: os pagamentos desta venda citados pelo `transferido_de_id` de um pagamento de outra venda.
  const pagamentosTransferidos = new Set<string>();
  if (pagamentos.length) {
    const { rows } = await tx.execute<{ transferido_de_id: string }>(sql`
      select distinct transferido_de_id from pagamentos_venda
       where transferido_de_id = any(${listaUuid(pagamentos.map((p) => p.id))}::uuid[])
         and venda_id <> ${minusculo(venda.id)} and excluido_em is null`);
    for (const r of rows) pagamentosTransferidos.add(minusculo(r.transferido_de_id));
  }

  return {
    consolidarVendasQuitadas,
    caixaLoja,
    planoGorjetas,
    aliasesPessoas,
    contasDosOriginais,
    pagamentosTransferidos,
  };
}

/** A "Caixa – loja" da loja (`chave_sistema = caixa_loja:<loja>`), onde entra o dinheiro; `null` = a loja não tem. */
export async function lerCaixaLoja(tx: DbEmpresa, lojaId: string): Promise<ContaCorrenteDoFinanceiro | null> {
  const { rows } = await tx.execute<{ id: string; ativa: boolean }>(sql`
    select id, ativa from contas_correntes
     where chave_sistema = ${`caixa_loja:${minusculo(lojaId)}`} and excluido_em is null`);
  const caixa = rows[0];
  return caixa ? { id: caixa.id, ativa: caixa.ativa } : null;
}

/** O plano `gorjetas_a_repassar` (passivo); `null` = excluído. */
export async function lerPlanoGorjetas(tx: DbEmpresa): Promise<PlanoDoFinanceiro | null> {
  const { rows } = await tx.execute<{ id: string; ativo: boolean; natureza: string }>(sql`
    select id, ativo, natureza from planos_contas
     where chave_sistema = 'gorjetas_a_repassar' and excluido_em is null`);
  const plano = rows[0];
  return plano ? { id: plano.id, ativo: plano.ativo, analitica: plano.natureza === 'analitica' } : null;
}
