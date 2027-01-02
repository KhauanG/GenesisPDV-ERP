/**
 * O financeiro do **recebimento de crediário no caixa** (Fase 4, F4-B25; SYNC 9.25, 10.1; PDV 16.13; MD 3.12.5; F4-Q10 =
 * D303; README da API › decisão 336): as baixas das parcelas que o caixa recebeu, o dinheiro nas contas correntes, a conta
 * da adquirente do cartão e o excedente no crédito do cliente. Um caminho só para o handler do `crediario.recebido` e o
 * reprocessamento retroativo (F4-B19, a fase `recebimentos`), que dão o mesmo financeiro para o mesmo recebimento.
 *
 * - **Sem recalcular** (SYNC 9.25; D314, padrão até a confirmação do dono): as parcelas, a ordem e os juros e a multa são
 *   os que o caixa calculou e imprimiu no recibo (`recebimentos_crediario.parcelas`). O `planejarRecebimento` (puro)
 *   percorre os itens na ordem do evento: cada item paga, com o dinheiro dos pagamentos na ordem da `sequencia`, os juros
 *   e a multa dele (menos o desconto de juros do recebimento, repartido pelos itens na ordem, até os encargos de cada
 *   um) e depois o principal **até o saldo da parcela na nuvem agora**. O que passa do saldo (a parcela já paga no
 *   escritório ou por outro caixa offline) e o item inteiro da parcela desconhecida, cancelada, renegociada, de outra
 *   pessoa ou já quitada vão para o **excedente**, que vira o crédito do cliente (a conta a pagar `credito_cliente`,
 *   que a compensação abate depois, F4-B8) com o `RECEBIMENTO_CREDIARIO_A_MAIOR`. Nunca recusa (P6).
 * - **O dinheiro** (F4-Q3 = D296): a parte em **dinheiro** baixa com a "Caixa – loja" (o núcleo grava o movimento de
 *   entrada com a baixa); o **PIX**, com a conta corrente da forma; o **cartão** gera uma conta a receber da adquirente
 *   por pagamento (origem `recebimento_crediario`, `origem_item` = o pagamento, sem pessoa, no plano e na conta prevista
 *   da forma, com as parcelas do cartão e a taxa como na venda, F4-B15) e baixa a parcela do cliente **sem conta
 *   corrente** (a dívida passa para a adquirente; o dinheiro entra na baixa da conta dela). O excedente que veio em
 *   dinheiro ou PIX também entra na conta corrente: uma conta a receber já quitada por pagamento (`origem_item` =
 *   `<pagamento>:excedente`, no plano `creditos_clientes`), para a gaveta e o extrato baterem; o do cartão já está na
 *   conta da adquirente.
 * - **O crédito**: o núcleo guarda as pessoas das parcelas baixadas (`creditoAdiado`) e o recálculo roda uma vez no fim
 *   (ou no fim do lote, no retroativo), com a 7300001 já presa (o push e o lote a pegam antes).
 * - **Idempotente**: a aplicação fica marcada na auditoria do recebimento (`depois.financeiro.baixas`, a lista das
 *   baixas gravadas: o `criar` do handler ou o `editar` do retroativo), que o cancelamento (F4-B25b) também lê para
 *   estornar; o recebimento já aplicado volta `em_dia`. As contas têm a chave de origem do núcleo.
 * - **Pendente**: o cadastro que falta (a "Caixa – loja", a conta corrente do PIX ou do cartão, o plano da forma do
 *   cartão ou o `creditos_clientes`) ou a recusa do núcleo no meio (o savepoint `financeiro_recebimento` desfaz só o
 *   financeiro) abrem o `FINANCEIRO_PENDENTE` do recebimento (`financeiro_pendente_recebimento:<id>`, `entidade =
 *   'recebimentos_crediario'`); o recebimento e os pagamentos ficam gravados, e o retroativo completa depois de corrigido
 *   o cadastro (e fecha o alerta).
 * - **O alerta de divergência** (`RECEBIMENTO_CREDIARIO_DIVERGENTE`, informativo, só no push): os juros ou a multa do
 *   caixa diferentes da sugestão da nuvem no mesmo dia (`sugestaoBaixa`, com as baixas de agora, limitada ao dinheiro do
 *   item como o `alocarRecebimento` do caixa: o pagamento menor que os encargos não diverge), ou o
 *   `saldo_local_antes` diferente do `saldos_credito_pessoas.saldo_aberto` de antes das baixas. Não muda nada.
 * - **O cancelamento** (F4-B25b; `cancelarFinanceiroDoRecebimento`; README da API › decisão 338): o mesmo caminho para o
 *   handler do `crediario.recebimento_cancelado` e o retroativo. Desfaz o que a aplicação gravou (a lista do marcador e
 *   as contas do recebimento pela origem): as baixas estornadas (o núcleo grava o movimento inverso na conta corrente de
 *   cada uma), a conta da adquirente cancelada (as parcelas que a adquirente já pagou ficam, com o aviso `cartao_recebido`:
 *   ela desconta o estorno no repasse), a conta quitada do excedente estornada e cancelada, e o crédito do cliente
 *   cancelado se ainda não foi usado (usado numa compensação: fica, com o aviso `credito_usado`). Fecha o a maior e o
 *   divergente do recebimento; o recebimento que nunca teve o financeiro (a pendência, a integração desligada na hora)
 *   só fecha o `FINANCEIRO_PENDENTE` dele. Idempotente pelo estado (o estornado e o cancelado não se repetem) e marcado
 *   na auditoria (`depois.financeiro_cancelamento`: o `cancelar` do handler ou o `editar` do retroativo). A recusa do
 *   núcleo (a parcela renegociada depois do recebimento) desfaz só o financeiro e abre o `FINANCEIRO_PENDENTE` com a
 *   mesma chave, que o retroativo fecha depois.
 */
import {
  ALERTA_FINANCEIRO_PENDENTE,
  ALERTA_RECEBIMENTO_CREDIARIO_A_MAIOR,
  ALERTA_RECEBIMENTO_CREDIARIO_CANCELADO_CONFERIR,
  ALERTA_RECEBIMENTO_CREDIARIO_DIVERGENTE,
  CHAVE_INTEGRACAO_LIGADA,
  chaveRecebimentoAMaior,
  chaveRecebimentoCanceladoConferir,
  chaveRecebimentoDivergente,
  Dec,
  dec,
  decTexto,
  dividirEmParcelas,
  PARCELAS_MAXIMO_CONTA,
  somarDias,
  taxaAdquirente,
} from '@genesis/shared';
import { sql } from 'drizzle-orm';
import { AuditoriaService, type OrigemAcao } from '../../auditoria/auditoria.service.js';
import { lerConfiguracao } from '../../configuracoes/valores.js';
import { gravarAlerta } from '../../sync/handlers/comum.js';
import type { DbEmpresa } from '../../tenancy/tenancy.js';
import {
  baixarParcela,
  estornarBaixa,
  saldoDaParcela,
  sugestaoBaixa,
  travarParcelasEmOrdem,
} from '../baixas.js';
import { TIPOS_FORMA_COM_TAXA_ADQUIRENTE } from '../classificacao.js';
import { cortar, INTEGRACAO_FINANCEIRA, reais, type DepsFinanceiro } from '../comum.js';
import { recalcularCreditoPessoas } from '../credito-pessoas.js';
import { cancelarConta, cancelarParcela, criarConta, type NovaParcela } from '../lancamentos.js';
import { fecharPendente } from './aplicar-caixa.js';
import { lerCaixaLoja, lerFormas, recusaDeDado } from './aplicar.js';
import type { FormaDoFinanceiro, PlanoDoFinanceiro } from './venda.js';

const minusculo = (v: string) => v.toLowerCase();
const listaUuid = (ids: readonly string[]) => `{${[...new Set(ids.map(minusculo))].join(',')}}`;
const d2 = (v: Dec | string) => decTexto(v, 2);
const ZERO = dec(0);
const LOCALIZACAO = 'PDV › Recebimento de crediário';

// ---------------------------------------------------------------------------------------------------------------
// O planejamento (puro)

/** Um item do `recebimentos_crediario.parcelas`, na ordem do caixa (o `ParcelaAlocada` do `alocarRecebimento`). */
export interface ItemRecebimento {
  parcelaId: string;
  principal: string;
  juros: string;
  multa: string;
}

/** Um pagamento aprovado do recebimento, na ordem da `sequencia` (o `valor` já vem sem o troco). */
export interface PagamentoDoRecebimento {
  id: string;
  sequencia: number;
  formaPagamentoId: string;
  descricaoForma: string;
  tipoForma: string;
  valor: string;
  parcelas: number;
  taxaPct: string;
}

/** Por que o dinheiro de um item (ou parte dele) foi para o excedente. */
export type MotivoExcedente =
  | 'parcela_desconhecida'
  | 'parcela_de_outra_pessoa'
  | 'parcela_nao_baixavel'
  | 'parcela_quitada'
  | 'acima_do_saldo';

/** A parcela na nuvem agora: baixável (a receber, da pessoa, em aberto) com o saldo, ou o motivo de não ser. */
export type ParcelaNaNuvem = { baixavel: true; saldo: string } | { baixavel: false; motivo: MotivoExcedente };

export interface BaixaPlanejada {
  /** O índice do item (a ordem do caixa). */
  item: number;
  parcelaId: string;
  pagamentoId: string;
  valorPago: string;
  juros: string;
  multa: string;
  desconto: string;
}

export interface ItemPlanejado {
  parcelaId: string;
  /** O dinheiro que chegou a este item (o valor dele, ou o que restava dos pagamentos). */
  recebido: string;
  /** Σ valor pago das baixas do item. */
  baixado: string;
  excedente: string;
  motivo: MotivoExcedente | null;
}

export interface PlanoRecebimento {
  baixas: BaixaPlanejada[];
  /** O excedente por pagamento (o dinheiro que ele trouxe acima do que as parcelas deviam), na ordem dos pagamentos. */
  excedentes: { pagamentoId: string; valor: string }[];
  excedente: string;
  itens: ItemPlanejado[];
  /** O dinheiro acima da soma dos itens (o caixa nunca manda; vai para o excedente também). */
  acimaDosItens: string;
}

/**
 * Aplica, no papel, o recebimento nas parcelas (ver o cabeçalho): o dinheiro dos pagamentos, na ordem, corre os itens na
 * ordem do caixa; em cada pedaço (um pagamento num item), os juros e a multa que restam do item, depois o principal até
 * o saldo da parcela na nuvem; o resto do pedaço vai para o excedente daquele pagamento. O desconto de juros do
 * recebimento entra no primeiro pedaço de cada item (a baixa com `desconto`, o abatido continua `pago − juros − multa +
 * desconto`, nunca acima do saldo). Nenhum valor negativo; tudo em centavos.
 */
export function planejarRecebimento(
  itens: readonly ItemRecebimento[],
  valorDesconto: string,
  pagamentos: readonly PagamentoDoRecebimento[],
  nuvem: ReadonlyMap<string, ParcelaNaNuvem>,
): PlanoRecebimento {
  const fila = pagamentos.map((p) => ({ id: p.id, resta: dec(p.valor) }));
  let atual = 0;
  const excedentes = new Map<string, Dec>();
  const somarExcedente = (id: string, v: Dec) => excedentes.set(id, (excedentes.get(id) ?? ZERO).plus(v));
  /** Até `quanto` do dinheiro, na ordem dos pagamentos: os pedaços (o pagamento e o valor). */
  const tirar = (quanto: Dec): { id: string; valor: Dec }[] => {
    const pedacos: { id: string; valor: Dec }[] = [];
    let falta = quanto;
    while (falta.gt(0) && atual < fila.length) {
      const f = fila[atual]!;
      const v = Dec.min(f.resta, falta);
      if (v.gt(0)) {
        pedacos.push({ id: f.id, valor: v });
        f.resta = f.resta.minus(v);
        falta = falta.minus(v);
      }
      if (!f.resta.gt(0)) atual++;
    }
    return pedacos;
  };

  const baixas: BaixaPlanejada[] = [];
  const planejados: ItemPlanejado[] = [];
  let descontoResta = dec(valorDesconto);
  itens.forEach((it, k) => {
    const juros = dec(it.juros);
    const multa = dec(it.multa);
    const desconto = Dec.min(descontoResta, juros.plus(multa));
    descontoResta = descontoResta.minus(desconto);
    const pedacos = tirar(dec(it.principal).plus(juros).plus(multa).minus(desconto));
    const n = nuvem.get(minusculo(it.parcelaId));
    let saldo = n?.baixavel ? dec(n.saldo) : ZERO;
    const motivoInicial: MotivoExcedente | null = !n
      ? 'parcela_desconhecida'
      : !n.baixavel
        ? n.motivo
        : !saldo.gt(0)
          ? 'parcela_quitada'
          : null;
    let jr = juros;
    let mr = multa;
    let dr = desconto;
    let recebido = ZERO;
    let baixado = ZERO;
    let excedente = ZERO;
    for (const pd of pedacos) {
      recebido = recebido.plus(pd.valor);
      if (motivoInicial || !saldo.gt(0)) {
        somarExcedente(pd.id, pd.valor);
        excedente = excedente.plus(pd.valor);
        continue;
      }
      // Os encargos primeiro (os juros, depois a multa), com o desconto somado ao que o pedaço cobre.
      const livre = pd.valor.plus(dr);
      const j = Dec.min(jr, livre);
      const m = Dec.min(mr, livre.minus(j));
      const abatidoDesejado = pd.valor.minus(j).minus(m).plus(dr);
      const abatido = Dec.min(abatidoDesejado, saldo);
      const sobra = abatidoDesejado.minus(abatido);
      const pago = pd.valor.minus(sobra);
      if (pago.gt(0)) {
        baixas.push({
          item: k,
          parcelaId: minusculo(it.parcelaId),
          pagamentoId: pd.id,
          valorPago: d2(pago),
          juros: d2(j),
          multa: d2(m),
          desconto: d2(dr),
        });
        jr = jr.minus(j);
        mr = mr.minus(m);
        dr = ZERO;
        saldo = saldo.minus(abatido);
        baixado = baixado.plus(pago);
      }
      if (sobra.gt(0)) {
        somarExcedente(pd.id, sobra);
        excedente = excedente.plus(sobra);
      }
    }
    planejados.push({
      parcelaId: minusculo(it.parcelaId),
      recebido: d2(recebido),
      baixado: d2(baixado),
      excedente: d2(excedente),
      motivo: motivoInicial ?? (excedente.gt(0) ? 'acima_do_saldo' : null),
    });
  });
  // O dinheiro que sobrou depois dos itens (a soma dos pagamentos acima do valor do recebimento).
  let acimaDosItens = ZERO;
  for (const f of fila) {
    if (!f.resta.gt(0)) continue;
    somarExcedente(f.id, f.resta);
    acimaDosItens = acimaDosItens.plus(f.resta);
  }
  const porPagamento = pagamentos.flatMap((p) => {
    const v = excedentes.get(p.id);
    return v && v.gt(0) ? [{ pagamentoId: p.id, valor: d2(v) }] : [];
  });
  return {
    baixas,
    excedentes: porPagamento,
    excedente: d2(porPagamento.reduce((s, e) => s.plus(dec(e.valor)), ZERO)),
    itens: planejados,
    acimaDosItens: d2(acimaDosItens),
  };
}

// ---------------------------------------------------------------------------------------------------------------
// A aplicação

/** Quem chama: o push do caixa ou o reprocessamento retroativo (F4-B19). */
export type CanalFinanceiroRecebimento = 'pdv' | 'retroativo';

export interface OpcoesFinanceiroRecebimento {
  canal: CanalFinanceiroRecebimento;
  /** A origem das linhas gravadas (o operador do recebimento no push; quem pediu, no retroativo). */
  origem: OrigemAcao;
  /** Abre o `FINANCEIRO_PENDENTE` na pendência e os alertas do recebimento. */
  alertar: boolean;
  /** O crédito refeito uma vez no fim do lote (o retroativo); ausente, no fim desta aplicação. */
  creditoAdiado?: Set<string>;
}

export interface PendenciaRecebimento {
  motivo:
    | 'caixa_loja_ausente'
    | 'caixa_loja_inativa'
    | 'forma_ausente'
    | 'conta_corrente_ausente'
    | 'conta_corrente_inativa'
    | 'plano_ausente'
    | 'plano_inativo'
    | 'plano_creditos_ausente'
    | 'parcelas_invalidas'
    | 'taxa_maior_que_parcela'
    | 'nucleo_recusou';
  mensagem: string;
  pagamentoId: string | null;
  codigo?: string;
}

/** Uma conta gravada (ou que já existia com o mesmo conteúdo) pelo financeiro do recebimento. */
export interface ContaDoRecebimento {
  id: string;
  codigo: number;
  criada: boolean;
  papel: 'cartao' | 'excedente' | 'credito';
}

export type ResultadoFinanceiroRecebimento =
  | { situacao: 'desligada' }
  /** Cancelado antes de o financeiro sair: nada a gerar (o cancelamento é do F4-B25b). */
  | { situacao: 'nada' }
  /** Já aplicado (o marcador da auditoria). */
  | { situacao: 'em_dia' }
  | {
      situacao: 'gerado';
      /** As baixas das parcelas do cliente (as do evento, na ordem do caixa). */
      baixas: string[];
      /** As baixas que quitam a conta do dinheiro que entrou a mais (o excedente em dinheiro ou PIX). */
      baixasExcedente: string[];
      contas: ContaDoRecebimento[];
      excedente: string;
      itens: ItemPlanejado[];
      /** Os alertas novos (o a maior, o divergente, no push). */
      alertas: string[];
      pendenteFechado: boolean;
    }
  | {
      situacao: 'pendente';
      pendencias: PendenciaRecebimento[];
      alertaNovo: boolean;
      /** Os alertas novos além do pendente (o divergente, no push). */
      alertas: string[];
    };

/** A chave de deduplicação do `FINANCEIRO_PENDENTE` do recebimento. */
export const chaveFinanceiroPendenteRecebimento = (recebimentoId: string) =>
  `financeiro_pendente_recebimento:${minusculo(recebimentoId)}`;

/** O sufixo do `origem_item` da conta quitada do excedente em dinheiro ou PIX. */
export const SUFIXO_ORIGEM_EXCEDENTE = ':excedente';

interface RecebimentoLido {
  id: string;
  lojaId: string;
  sessaoCaixaId: string;
  numeroCaixa: number;
  dia: string;
  pessoaId: string;
  pessoaNome: string | null;
  valorDesconto: string;
  saldoLocalAntes: string | null;
  itens: ItemRecebimento[];
  cancelado: boolean;
  aplicado: boolean;
}

/** O resumo para a auditoria e o resultado do evento (o marcador da aplicação é a lista `baixas`). */
export function resumoFinanceiroDoRecebimento(r: ResultadoFinanceiroRecebimento): {
  financeiro?: Record<string, unknown>;
} {
  if (r.situacao === 'desligada' || r.situacao === 'nada' || r.situacao === 'em_dia') return {};
  if (r.situacao === 'pendente')
    return { financeiro: { pendente: true, motivos: [...new Set(r.pendencias.map((p) => p.motivo))] } };
  return {
    financeiro: {
      baixas: r.baixas,
      ...(r.baixasExcedente.length ? { baixas_excedente: r.baixasExcedente } : {}),
      contas: r.contas.map((c) => ({ id: c.id, papel: c.papel })),
      excedente: r.excedente,
      ...(r.pendenteFechado ? { pendente_fechado: true } : {}),
    },
  };
}

/**
 * Gera e grava o financeiro de um recebimento já gravado (ver o cabeçalho). Exige a 7300001 presa (o crédito do
 * cliente muda). Nunca lança a pendência: devolve-a.
 */
export async function aplicarFinanceiroDoRecebimento(
  tx: DbEmpresa,
  recebimentoId: string,
  opcoes: OpcoesFinanceiroRecebimento,
): Promise<ResultadoFinanceiroRecebimento> {
  if ((await lerConfiguracao<boolean>(tx, CHAVE_INTEGRACAO_LIGADA)) !== true)
    return { situacao: 'desligada' };
  const r = await lerRecebimento(tx, minusculo(recebimentoId));
  if (r.aplicado) return { situacao: 'em_dia' };
  if (r.cancelado) return { situacao: 'nada' };

  const pagamentos = await lerPagamentos(tx, r.id);
  const formas = await lerFormas(
    tx,
    pagamentos.map((p) => p.formaPagamentoId),
  );
  // As parcelas que existem travadas em ordem de id (a 7300001 já presa), o saldo e o que ainda dá para baixar.
  const nuvem = await lerParcelasNaNuvem(tx, r);
  // O divergente compara com o que a nuvem sugeriria **antes** destas baixas (só no push: no retroativo, as baixas de
  // depois do recebimento já mudaram a sugestão).
  const divergencias = opcoes.canal === 'pdv' ? await lerDivergencias(tx, r, nuvem) : null;
  const alertas: string[] = [];
  if (divergencias && opcoes.alertar && (await alertarDivergente(tx, r, divergencias)))
    alertas.push(ALERTA_RECEBIMENTO_CREDIARIO_DIVERGENTE);

  const plano = planejarRecebimento(r.itens, r.valorDesconto, pagamentos, nuvem);
  const porId = new Map(pagamentos.map((p) => [p.id, p]));
  const caixaLoja = await lerCaixaLoja(tx, r.lojaId);
  const planoCreditos = dec(plano.excedente).gt(0) ? await lerPlanoCreditos(tx) : null;
  const pendencias = conferirCadastro(r, plano, pagamentos, formas, caixaLoja, planoCreditos);
  if (pendencias.length) return pendente(tx, r, pendencias, alertas, opcoes);

  const localAdiado = new Set<string>();
  const deps: DepsFinanceiro = {
    auditoria: new AuditoriaService(),
    origem: opcoes.origem,
    integracao: INTEGRACAO_FINANCEIRA,
    creditoAdiado: opcoes.creditoAdiado ?? localAdiado,
  };
  const caixa = String(r.numeroCaixa).padStart(2, '0');
  const competencia = `${r.dia.slice(0, 7)}-01`;
  const contas: ContaDoRecebimento[] = [];
  const baixas: string[] = [];
  const baixasExcedente: string[] = [];
  await tx.execute(sql.raw('savepoint financeiro_recebimento'));
  try {
    // O cartão primeiro: a conta da adquirente de cada pagamento, com as parcelas e a taxa como na venda.
    for (const pg of pagamentos) {
      if (!ehCartao(pg.tipoForma)) continue;
      const forma = formas.get(minusculo(pg.formaPagamentoId))!;
      const criada = await criarConta(tx, deps, {
        tipo: 'receber',
        origem: 'recebimento_crediario',
        origemId: r.id,
        origemItem: minusculo(pg.id),
        pessoaId: null,
        descricao: cortar(`Recebimento de crediário no caixa ${caixa}: ${pg.descricaoForma}`, 150),
        lojaId: r.lojaId,
        planoContasId: forma.plano!.id,
        dataLancamento: r.dia,
        competencia,
        formaPagamentoId: pg.formaPagamentoId,
        contaCorrentePrevistaId: forma.contaCorrente!.id,
        taxaPct: decTexto(pg.taxaPct, 4),
        diasRecebimento: forma.diasRecebimento,
        parcelas: parcelasDoCartao(pg, forma, r.dia)!,
      });
      contas.push({ id: criada.id, codigo: criada.codigo, criada: criada.criada, papel: 'cartao' });
      await tx.execute(sql`
        update pagamentos_recebimento_crediario set conta_financeira_id = ${criada.id}
         where id = ${minusculo(pg.id)} and conta_financeira_id is distinct from ${criada.id}`);
    }
    // As baixas na ordem do caixa: a conta corrente pelo tipo do pagamento (o cartão sem ela, a dívida na adquirente).
    for (const b of plano.baixas) {
      const pg = porId.get(b.pagamentoId)!;
      const gravada = await baixarParcela(tx, deps, b.parcelaId, {
        dataPagamento: r.dia,
        valorPago: b.valorPago,
        juros: b.juros,
        multa: b.multa,
        desconto: b.desconto,
        contaCorrenteId: contaCorrenteDoPagamento(pg, formas, caixaLoja),
        formaPagamentoId: pg.formaPagamentoId,
        origem: 'crediario_caixa',
        observacao: cortar(`Recebimento de crediário no caixa ${caixa} (${pg.descricaoForma})`, 255),
      });
      baixas.push(gravada.baixaId);
    }
    if (dec(plano.excedente).gt(0)) {
      // O excedente em dinheiro ou PIX entra na conta corrente (o do cartão já está na conta da adquirente).
      for (const e of plano.excedentes) {
        const pg = porId.get(e.pagamentoId)!;
        if (ehCartao(pg.tipoForma)) continue;
        const criada = await criarConta(tx, deps, {
          tipo: 'receber',
          origem: 'recebimento_crediario',
          origemId: r.id,
          origemItem: `${minusculo(pg.id)}${SUFIXO_ORIGEM_EXCEDENTE}`,
          pessoaId: null,
          descricao: cortar(`Recebimento de crediário a maior no caixa ${caixa}: ${pg.descricaoForma}`, 150),
          lojaId: r.lojaId,
          planoContasId: planoCreditos!.id,
          dataLancamento: r.dia,
          competencia,
          formaPagamentoId: pg.formaPagamentoId,
          parcelas: [{ vencimento: r.dia, valor: e.valor, formaPagamentoId: pg.formaPagamentoId }],
        });
        contas.push({ id: criada.id, codigo: criada.codigo, criada: criada.criada, papel: 'excedente' });
        if (criada.criada) {
          const gravada = await baixarParcela(tx, deps, criada.parcelaIds[0]!, {
            dataPagamento: r.dia,
            valorPago: e.valor,
            juros: '0',
            multa: '0',
            contaCorrenteId: contaCorrenteDoPagamento(pg, formas, caixaLoja),
            formaPagamentoId: pg.formaPagamentoId,
            origem: 'crediario_caixa',
            observacao: cortar(`Recebimento de crediário a maior no caixa ${caixa}`, 255),
          });
          baixasExcedente.push(gravada.baixaId);
        }
      }
      // O crédito do cliente (F4-Q10 = D303): a conta a pagar em aberto, que a compensação abate depois.
      const credito = await criarConta(tx, deps, {
        tipo: 'pagar',
        origem: 'credito_cliente',
        origemId: r.id,
        origemItem: '',
        pessoaId: r.pessoaId,
        descricao: cortar(`Crédito do cliente: recebimento de crediário a maior no caixa ${caixa}`, 150),
        lojaId: r.lojaId,
        planoContasId: planoCreditos!.id,
        dataLancamento: r.dia,
        competencia,
        parcelas: [{ vencimento: r.dia, valor: plano.excedente }],
      });
      contas.push({ id: credito.id, codigo: credito.codigo, criada: credito.criada, papel: 'credito' });
    }
    await tx.execute(sql`
      update recebimentos_crediario set excedente = ${plano.excedente}
       where id = ${r.id} and excedente is distinct from ${plano.excedente}::numeric`);
    if (!opcoes.creditoAdiado) await recalcularCreditoPessoas(tx, [...localAdiado]);
    await tx.execute(sql.raw('release savepoint financeiro_recebimento'));
  } catch (e) {
    const recusa = recusaDeDado(e);
    if (!recusa) throw e;
    await tx.execute(sql.raw('rollback to savepoint financeiro_recebimento'));
    return pendente(
      tx,
      r,
      [
        {
          motivo: 'nucleo_recusou',
          mensagem: `O financeiro recusou o lançamento do recebimento no caixa ${caixa}: ${recusa.mensagem}`,
          pagamentoId: null,
          codigo: recusa.codigo,
        },
      ],
      alertas,
      opcoes,
    );
  }

  if (dec(plano.excedente).gt(0) && opcoes.alertar && (await alertarAMaior(tx, r, plano, contas)))
    alertas.push(ALERTA_RECEBIMENTO_CREDIARIO_A_MAIOR);
  const pendenteFechado = await fecharPendente(
    tx,
    chaveFinanceiroPendenteRecebimento(r.id),
    'O financeiro do recebimento de crediário foi gerado.',
  );
  const resultado: Extract<ResultadoFinanceiroRecebimento, { situacao: 'gerado' }> = {
    situacao: 'gerado',
    baixas,
    baixasExcedente,
    contas,
    excedente: plano.excedente,
    itens: plano.itens,
    alertas,
    pendenteFechado,
  };
  // O marcador do retroativo (o push grava o dele no `criar` do handler, com o recebimento).
  if (opcoes.canal === 'retroativo')
    await deps.auditoria.registrar(tx, opcoes.origem, {
      acao: 'editar',
      entidade: 'recebimentos_crediario',
      registroId: r.id,
      localizacao: LOCALIZACAO,
      lojaId: r.lojaId,
      descricao: cortar(
        `Recebimento de crediário no caixa ${caixa}: o financeiro lançado pelo reprocessamento`,
        255,
      ),
      depois: { retroativo: true, ...resumoFinanceiroDoRecebimento(resultado) },
    });
  return resultado;
}

const ehCartao = (tipoForma: string) => tipoForma === 'cartao_credito' || tipoForma === 'cartao_debito';

/** A conta corrente da baixa: a "Caixa – loja" no dinheiro, a da forma no PIX, nenhuma no cartão. */
function contaCorrenteDoPagamento(
  pg: PagamentoDoRecebimento,
  formas: ReadonlyMap<string, FormaDoFinanceiro>,
  caixaLoja: { id: string } | null,
): string | null {
  if (pg.tipoForma === 'dinheiro') return caixaLoja!.id;
  if (ehCartao(pg.tipoForma)) return null;
  return formas.get(minusculo(pg.formaPagamentoId))!.contaCorrente!.id;
}

/**
 * As parcelas da conta da adquirente (como a venda, F4-B15): `parcelas` de centavos iguais (a sobra na primeira), o
 * vencimento `dia + dias_recebimento × n` e a taxa `round(valor × taxa_pct / 100, 2)` repartida do mesmo jeito como o
 * `desconto` de cada uma. `null` quando não dá (a quantidade fora do limite, a taxa maior que uma parcela).
 */
function parcelasDoCartao(
  pg: PagamentoDoRecebimento,
  forma: FormaDoFinanceiro,
  dia: string,
): NovaParcela[] | null {
  const n = pg.parcelas;
  if (!Number.isInteger(n) || n < 1 || n > PARCELAS_MAXIMO_CONTA) return null;
  const valores = dividirEmParcelas(pg.valor, n);
  const taxa = TIPOS_FORMA_COM_TAXA_ADQUIRENTE.has(pg.tipoForma)
    ? dec(taxaAdquirente(pg.valor, pg.taxaPct))
    : ZERO;
  const taxas = taxa.gt(0) ? dividirEmParcelas(taxa, n) : valores.map(() => '0.00');
  if (valores.some((v, i) => dec(taxas[i]!).gt(dec(v)))) return null;
  return valores.map((valor, i) => ({
    vencimento: somarDias(dia, forma.diasRecebimento * (i + 1)),
    valor,
    ...(dec(taxas[i]!).gt(0) ? { desconto: taxas[i]! } : {}),
    formaPagamentoId: pg.formaPagamentoId,
  }));
}

/** O que o cadastro precisa ter para gravar (ver o cabeçalho): cada falta vira uma pendência. */
function conferirCadastro(
  r: RecebimentoLido,
  plano: PlanoRecebimento,
  pagamentos: readonly PagamentoDoRecebimento[],
  formas: ReadonlyMap<string, FormaDoFinanceiro>,
  caixaLoja: { id: string; ativa: boolean } | null,
  planoCreditos: PlanoDoFinanceiro | null,
): PendenciaRecebimento[] {
  const pendencias: PendenciaRecebimento[] = [];
  // Os pagamentos que movem dinheiro nesta aplicação (numa baixa ou no excedente); o cartão sempre gera a conta dele.
  const usados = new Set([
    ...plano.baixas.map((b) => b.pagamentoId),
    ...plano.excedentes.map((e) => e.pagamentoId),
  ]);
  for (const pg of pagamentos) {
    if (!usados.has(pg.id) && !ehCartao(pg.tipoForma)) continue;
    const forma = formas.get(minusculo(pg.formaPagamentoId));
    const de = `do pagamento em ${pg.descricaoForma}`;
    if (pg.tipoForma === 'dinheiro') {
      if (!caixaLoja)
        pendencias.push({
          motivo: 'caixa_loja_ausente',
          mensagem: `A loja não tem a conta corrente "Caixa – loja", onde entra o dinheiro ${de}.`,
          pagamentoId: pg.id,
        });
      else if (!caixaLoja.ativa)
        pendencias.push({
          motivo: 'caixa_loja_inativa',
          mensagem: `A conta corrente "Caixa – loja" está inativa: o dinheiro ${de} não tem onde entrar.`,
          pagamentoId: pg.id,
        });
      continue;
    }
    if (!forma) {
      pendencias.push({
        motivo: 'forma_ausente',
        mensagem: `A forma ${de} foi excluída do cadastro.`,
        pagamentoId: pg.id,
      });
      continue;
    }
    if (!forma.contaCorrente)
      pendencias.push({
        motivo: 'conta_corrente_ausente',
        mensagem: `A forma ${pg.descricaoForma} não tem a conta corrente em que o dinheiro entra.`,
        pagamentoId: pg.id,
      });
    else if (!forma.contaCorrente.ativa)
      pendencias.push({
        motivo: 'conta_corrente_inativa',
        mensagem: `A conta corrente da forma ${pg.descricaoForma} está inativa.`,
        pagamentoId: pg.id,
      });
    if (!ehCartao(pg.tipoForma)) continue;
    if (!forma.plano || !forma.plano.analitica)
      pendencias.push({
        motivo: 'plano_ausente',
        mensagem: `A forma ${pg.descricaoForma} não tem um plano de contas analítico para a conta da adquirente.`,
        pagamentoId: pg.id,
      });
    else if (!forma.plano.ativo)
      pendencias.push({
        motivo: 'plano_inativo',
        mensagem: `O plano de contas da forma ${pg.descricaoForma} está inativo.`,
        pagamentoId: pg.id,
      });
    if (!parcelasDoCartao(pg, forma, r.dia))
      pendencias.push({
        motivo:
          Number.isInteger(pg.parcelas) && pg.parcelas >= 1 && pg.parcelas <= PARCELAS_MAXIMO_CONTA
            ? 'taxa_maior_que_parcela'
            : 'parcelas_invalidas',
        mensagem: `As parcelas ${de} (${pg.parcelas}) não cabem na conta da adquirente com a taxa da forma.`,
        pagamentoId: pg.id,
      });
  }
  if (dec(plano.excedente).gt(0) && (!planoCreditos || !planoCreditos.analitica || !planoCreditos.ativo))
    pendencias.push({
      motivo: 'plano_creditos_ausente',
      mensagem:
        `O recebimento pagou ${reais(plano.excedente)} a mais, e o plano de contas "Créditos de clientes" ` +
        '(creditos_clientes) está ausente, inativo ou não é analítico.',
      pagamentoId: null,
    });
  return pendencias;
}

/** A pendência: o `FINANCEIRO_PENDENTE` do recebimento (quando `alertar`) e o resultado. */
async function pendente(
  tx: DbEmpresa,
  r: RecebimentoLido,
  pendencias: PendenciaRecebimento[],
  alertas: string[],
  opcoes: OpcoesFinanceiroRecebimento,
): Promise<Extract<ResultadoFinanceiroRecebimento, { situacao: 'pendente' }>> {
  let alertaNovo = false;
  if (opcoes.alertar) {
    const caixa = String(r.numeroCaixa).padStart(2, '0');
    const motivos = [...new Set(pendencias.map((p) => p.mensagem))];
    alertaNovo = await gravarAlerta(tx, {
      tipo: ALERTA_FINANCEIRO_PENDENTE,
      severidade: 'critico',
      titulo: cortar(
        `Recebimento de crediário no caixa ${caixa}: o financeiro não foi gerado. Corrija o cadastro indicado.`,
        150,
      ),
      mensagem:
        `O recebimento${r.pessoaNome ? ` de ${r.pessoaNome}` : ''} foi aceito, mas as baixas das parcelas não foram ` +
        `lançadas: ${motivos.join(' ')} Corrija o cadastro indicado: o reprocessamento do financeiro lança as baixas ` +
        'depois.',
      lojaId: r.lojaId,
      entidade: 'recebimentos_crediario',
      registroId: r.id,
      dados: {
        recebimento_id: r.id,
        sessao_caixa_id: r.sessaoCaixaId,
        pessoa_id: r.pessoaId,
        pessoa_nome: r.pessoaNome,
        canal: opcoes.canal,
        pendencias,
      },
      chaveDeduplicacao: chaveFinanceiroPendenteRecebimento(r.id),
    });
  }
  return { situacao: 'pendente', pendencias, alertaNovo, alertas };
}

/** O `RECEBIMENTO_CREDIARIO_A_MAIOR` (aviso): o excedente virou o crédito do cliente. Devolve se é novo. */
async function alertarAMaior(
  tx: DbEmpresa,
  r: RecebimentoLido,
  plano: PlanoRecebimento,
  contas: readonly ContaDoRecebimento[],
): Promise<boolean> {
  const caixa = String(r.numeroCaixa).padStart(2, '0');
  const nome = r.pessoaNome ?? 'o cliente';
  return gravarAlerta(tx, {
    tipo: ALERTA_RECEBIMENTO_CREDIARIO_A_MAIOR,
    severidade: 'aviso',
    titulo: cortar(
      `Recebimento de crediário a maior no caixa ${caixa}: ${reais(plano.excedente)} viraram crédito de ${nome}`,
      150,
    ),
    mensagem:
      `O caixa recebeu ${reais(plano.excedente)} acima do que as parcelas ainda deviam na nuvem (a parcela paga no ` +
      'escritório ou por outro caixa, ou desconhecida, cancelada ou de outra pessoa). As baixas foram até o saldo de ' +
      'cada parcela, e o excedente ficou como crédito do cliente (conta a pagar "Crédito do cliente"): devolva ao ' +
      'cliente ou compense numa próxima parcela.',
    lojaId: r.lojaId,
    entidade: 'recebimentos_crediario',
    registroId: r.id,
    dados: {
      recebimento_id: r.id,
      sessao_caixa_id: r.sessaoCaixaId,
      numero_caixa: r.numeroCaixa,
      pessoa_id: r.pessoaId,
      pessoa_nome: r.pessoaNome,
      excedente: plano.excedente,
      conta_credito_id: contas.find((c) => c.papel === 'credito')?.id ?? null,
      parcelas: plano.itens
        .filter((i) => dec(i.excedente).gt(0))
        .map((i) => ({
          parcela_financeira_id: i.parcelaId,
          recebido: i.recebido,
          baixado: i.baixado,
          excedente: i.excedente,
          motivo: i.motivo,
        })),
      ...(dec(plano.acimaDosItens).gt(0) ? { acima_dos_itens: plano.acimaDosItens } : {}),
    },
    chaveDeduplicacao: chaveRecebimentoAMaior(r.id),
  });
}

interface Divergencias {
  saldoLocalAntes: string | null;
  saldoNuvem: string;
  saldoDiferente: boolean;
  parcelas: {
    parcela_financeira_id: string;
    juros_caixa: string;
    multa_caixa: string;
    juros_nuvem: string;
    multa_nuvem: string;
  }[];
}

/**
 * Os juros e a multa do caixa contra a sugestão da nuvem no dia do recebimento (as parcelas baixáveis com saldo), e o
 * `saldo_local_antes` contra o saldo em aberto da pessoa na projeção de agora. `null` = nada diferente.
 */
async function lerDivergencias(
  tx: DbEmpresa,
  r: RecebimentoLido,
  nuvem: ReadonlyMap<string, ParcelaNaNuvem>,
): Promise<Divergencias | null> {
  const parcelas: Divergencias['parcelas'] = [];
  for (const it of r.itens) {
    const n = nuvem.get(minusculo(it.parcelaId));
    if (!n?.baixavel || !dec(n.saldo).gt(0)) continue;
    const s = await sugestaoBaixa(tx, it.parcelaId, r.dia);
    if (!encargosDivergem(it, s)) continue;
    parcelas.push({
      parcela_financeira_id: minusculo(it.parcelaId),
      juros_caixa: d2(it.juros),
      multa_caixa: d2(it.multa),
      juros_nuvem: s.juros,
      multa_nuvem: s.multa,
    });
  }
  const { rows } = await tx.execute<{ saldo: string }>(sql`
    select saldo_aberto::text as saldo from saldos_credito_pessoas where pessoa_id = ${r.pessoaId}`);
  const saldoNuvem = d2(rows[0]?.saldo ?? '0');
  const saldoDiferente = r.saldoLocalAntes !== null && !dec(r.saldoLocalAntes).eq(dec(saldoNuvem));
  if (!saldoDiferente && !parcelas.length) return null;
  return { saldoLocalAntes: r.saldoLocalAntes, saldoNuvem, saldoDiferente, parcelas };
}

/**
 * Os juros e a multa do item diferem dos que a nuvem sugere (`s`)? A sugestão é limitada ao dinheiro do item na mesma
 * ordem do `alocarRecebimento` do caixa (os juros, depois a multa, depois o principal): quem paga só parte dos encargos
 * de uma parcela atrasada (D309) manda o item com os juros ou a multa cortados pelo valor, sem divergência de verdade.
 */
export function encargosDivergem(
  it: Pick<ItemRecebimento, 'principal' | 'juros' | 'multa'>,
  s: { juros: string; multa: string },
): boolean {
  const total = dec(it.principal).plus(dec(it.juros)).plus(dec(it.multa));
  const jurosEsperados = Dec.min(dec(s.juros), total);
  const multaEsperada = Dec.min(dec(s.multa), total.minus(jurosEsperados));
  return !jurosEsperados.eq(dec(it.juros)) || !multaEsperada.eq(dec(it.multa));
}

/** O `RECEBIMENTO_CREDIARIO_DIVERGENTE` (info): só registra; as baixas seguem o caixa (D314). */
async function alertarDivergente(tx: DbEmpresa, r: RecebimentoLido, d: Divergencias): Promise<boolean> {
  const caixa = String(r.numeroCaixa).padStart(2, '0');
  const partes = [
    ...(d.parcelas.length ? [`os juros ou a multa de ${d.parcelas.length} parcela(s)`] : []),
    ...(d.saldoDiferente
      ? [
          `o saldo em aberto que o caixa via (${reais(d.saldoLocalAntes!)} contra ${reais(d.saldoNuvem)} na nuvem)`,
        ]
      : []),
  ];
  return gravarAlerta(tx, {
    tipo: ALERTA_RECEBIMENTO_CREDIARIO_DIVERGENTE,
    severidade: 'info',
    titulo: cortar(
      `Recebimento de crediário no caixa ${caixa}${r.pessoaNome ? ` de ${r.pessoaNome}` : ''}: ` +
        'juros ou saldo diferentes dos da nuvem',
      150,
    ),
    mensagem:
      `No recebimento, ${partes.join(' e ')} diferem do que a nuvem calcula. As baixas seguiram o que o caixa ` +
      'cobrou e imprimiu no recibo; confira o espelho do crédito no caixa (a última sincronização) e as chaves de juros ' +
      'e multa da loja.',
    lojaId: r.lojaId,
    entidade: 'recebimentos_crediario',
    registroId: r.id,
    dados: {
      recebimento_id: r.id,
      sessao_caixa_id: r.sessaoCaixaId,
      numero_caixa: r.numeroCaixa,
      pessoa_id: r.pessoaId,
      pessoa_nome: r.pessoaNome,
      saldo_local_antes: d.saldoLocalAntes,
      saldo_nuvem: d.saldoNuvem,
      parcelas: d.parcelas,
    },
    chaveDeduplicacao: chaveRecebimentoDivergente(r.id),
  });
}

// ---------------------------------------------------------------------------------------------------------------
// O cancelamento (F4-B25b)

/** Um item do `RECEBIMENTO_CREDIARIO_CANCELADO_CONFERIR` (o que o escritório confere depois do cancelamento). */
export interface ItemConferirCancelamento {
  motivo: 'sessao_fechada' | 'credito_usado' | 'cartao_recebido';
  mensagem: string;
  conta_financeira_id?: string;
}

export type ResultadoCancelamentoRecebimento =
  | { situacao: 'desligada' }
  /** O recebimento nunca teve o financeiro (a pendência, a integração desligada na hora): nada a desfazer. */
  | { situacao: 'nada'; pendenteFechado: boolean }
  /** O cancelamento já foi desfeito no financeiro (o marcador da auditoria). */
  | { situacao: 'em_dia' }
  | {
      situacao: 'gerado';
      baixasEstornadas: string[];
      contasCanceladas: string[];
      /** O que fica para o escritório conferir (sem a sessão fechada, que o handler acrescenta). */
      conferir: ItemConferirCancelamento[];
      pendenteFechado: boolean;
    }
  | { situacao: 'pendente'; mensagem: string; codigo?: string; alertaNovo: boolean };

/** O resumo do cancelamento para a auditoria (o marcador é a lista `baixas_estornadas`). */
export function resumoCancelamentoDoRecebimento(r: ResultadoCancelamentoRecebimento): {
  financeiro_cancelamento?: Record<string, unknown>;
} {
  if (r.situacao === 'desligada' || r.situacao === 'em_dia') return {};
  if (r.situacao === 'nada')
    return {
      financeiro_cancelamento: {
        sem_financeiro: true,
        ...(r.pendenteFechado ? { pendente_fechado: true } : {}),
      },
    };
  if (r.situacao === 'pendente')
    return { financeiro_cancelamento: { pendente: true, codigo: r.codigo ?? null } };
  return {
    financeiro_cancelamento: {
      baixas_estornadas: r.baixasEstornadas,
      contas_canceladas: r.contasCanceladas,
      ...(r.conferir.length ? { conferir: r.conferir.map((i) => i.motivo) } : {}),
      ...(r.pendenteFechado ? { pendente_fechado: true } : {}),
    },
  };
}

interface ParcelaDaConta {
  id: string;
  situacao: string;
  baixas: string[];
}

interface ContaGravadaDoRecebimento {
  id: string;
  codigo: number;
  tipo: string;
  origem: string;
  origemItem: string;
  parcelas: ParcelaDaConta[];
}

/**
 * Desfaz o financeiro de um recebimento de crediário cancelado (ver o cabeçalho). Exige a 7300001 presa (o crédito do
 * cliente muda) e o recebimento já com `cancelado = true`. Nunca lança a pendência: devolve-a (e abre o alerta quando
 * `alertar`).
 */
export async function cancelarFinanceiroDoRecebimento(
  tx: DbEmpresa,
  recebimentoId: string,
  opcoes: OpcoesFinanceiroRecebimento,
): Promise<ResultadoCancelamentoRecebimento> {
  if ((await lerConfiguracao<boolean>(tx, CHAVE_INTEGRACAO_LIGADA)) !== true)
    return { situacao: 'desligada' };
  const r = await lerRecebimento(tx, minusculo(recebimentoId));
  if (!r.cancelado) throw new Error(`Cancelamento do recebimento ${r.id}: o recebimento não está cancelado`);
  const caixa = String(r.numeroCaixa).padStart(2, '0');
  const chave = chaveFinanceiroPendenteRecebimento(r.id);
  const contasGravadas = await lerContasDoRecebimento(tx, r.id);
  // Sem o financeiro da aplicação (nem as contas do portão do F4-B29): nada a desfazer; a pendência dele fecha.
  if (!r.aplicado && !contasGravadas.length)
    return {
      situacao: 'nada',
      pendenteFechado: await fecharPendente(
        tx,
        chave,
        'O recebimento de crediário foi cancelado no caixa: não há financeiro a lançar.',
      ),
    };
  if (await cancelamentoMarcado(tx, r.id)) return { situacao: 'em_dia' };

  const localAdiado = new Set<string>();
  const deps: DepsFinanceiro = {
    auditoria: new AuditoriaService(),
    origem: opcoes.origem,
    integracao: INTEGRACAO_FINANCEIRA,
    creditoAdiado: opcoes.creditoAdiado ?? localAdiado,
  };
  const motivo = cortar(`Cancelamento do recebimento de crediário no caixa ${caixa}`, 255);
  const estornadas = new Set<string>();
  const baixasEstornadas: string[] = [];
  const contasCanceladas: string[] = [];
  const conferir: ItemConferirCancelamento[] = [];
  const estornar = async (baixaId: string) => {
    if (estornadas.has(baixaId)) return;
    const e = await estornarBaixa(tx, deps, baixaId, motivo);
    for (const b of e.estornadas) estornadas.add(b);
    baixasEstornadas.push(baixaId);
  };
  await tx.execute(sql.raw('savepoint financeiro_recebimento'));
  try {
    // As baixas das parcelas do cliente e as do excedente que a aplicação gravou (as já estornadas ficam de fora).
    const validas = await baixasValidas(tx, await baixasDoMarcador(tx, r.id));
    for (const b of validas) await estornar(b);
    for (const k of contasGravadas) {
      const vivas = k.parcelas.filter((p) => p.situacao !== 'cancelada' && p.situacao !== 'renegociada');
      if (!vivas.length) continue;
      const ehCartaoDaConta = k.origem === 'recebimento_crediario' && !k.origemItem.includes(':');
      if (k.origem === 'credito_cliente') {
        // O crédito do cliente: cancela se ninguém o usou; usado (a compensação, a devolução), fica com o aviso.
        if (vivas.some((p) => p.baixas.length)) {
          conferir.push({
            motivo: 'credito_usado',
            mensagem:
              `O crédito do cliente da conta ${k.codigo} já foi usado (compensado ou devolvido): a nuvem não o ` +
              'cancela. Confira com o cliente o valor que ele recebeu de volta no caixa.',
            conta_financeira_id: k.id,
          });
          continue;
        }
        await cancelarConta(tx, deps, k.id, motivo);
        contasCanceladas.push(k.id);
        continue;
      }
      if (ehCartaoDaConta) {
        // A conta da adquirente: as parcelas que ela já pagou ficam (ela desconta o estorno do repasse).
        const pagas = vivas.filter((p) => p.baixas.length);
        if (pagas.length) {
          for (const p of vivas.filter(
            (x) => !x.baixas.length && SITUACOES_CANCELAVEIS_CARTAO.has(x.situacao),
          ))
            await cancelarParcela(tx, deps, p.id, motivo);
          conferir.push({
            motivo: 'cartao_recebido',
            mensagem:
              `A adquirente já pagou ${pagas.length} parcela(s) da conta ${k.codigo} do cartão: elas ficam, e a ` +
              'adquirente desconta o cancelamento no repasse. Confira o extrato dela.',
            conta_financeira_id: k.id,
          });
          continue;
        }
        await cancelarConta(tx, deps, k.id, motivo);
        contasCanceladas.push(k.id);
        continue;
      }
      // A conta quitada do excedente e a do portão do F4-B29: o dinheiro sai da conta corrente (o estorno) e ela cancela.
      for (const p of vivas) for (const b of p.baixas) await estornar(b);
      await cancelarConta(tx, deps, k.id, motivo);
      contasCanceladas.push(k.id);
    }
    if (!opcoes.creditoAdiado) await recalcularCreditoPessoas(tx, [...localAdiado, r.pessoaId]);
    else opcoes.creditoAdiado.add(r.pessoaId);
    await tx.execute(sql.raw('release savepoint financeiro_recebimento'));
  } catch (e) {
    const recusa = recusaDeDado(e);
    if (!recusa) throw e;
    await tx.execute(sql.raw('rollback to savepoint financeiro_recebimento'));
    const mensagem = `O financeiro recusou o cancelamento do recebimento no caixa ${caixa}: ${recusa.mensagem}`;
    let alertaNovo = false;
    if (opcoes.alertar)
      alertaNovo = await gravarAlerta(tx, {
        tipo: ALERTA_FINANCEIRO_PENDENTE,
        severidade: 'critico',
        titulo: cortar(
          `Recebimento de crediário cancelado no caixa ${caixa}: o estorno financeiro não foi lançado.`,
          150,
        ),
        mensagem:
          `O recebimento${r.pessoaNome ? ` de ${r.pessoaNome}` : ''} foi cancelado no caixa, mas as baixas das ` +
          `parcelas não foram estornadas: ${mensagem} Corrija o indicado: o reprocessamento do financeiro lança o ` +
          'estorno depois.',
        lojaId: r.lojaId,
        entidade: 'recebimentos_crediario',
        registroId: r.id,
        dados: {
          recebimento_id: r.id,
          sessao_caixa_id: r.sessaoCaixaId,
          pessoa_id: r.pessoaId,
          pessoa_nome: r.pessoaNome,
          canal: opcoes.canal,
          cancelamento: true,
          pendencias: [{ motivo: 'nucleo_recusou', mensagem, pagamentoId: null, codigo: recusa.codigo }],
        },
        chaveDeduplicacao: chave,
      });
    return { situacao: 'pendente', mensagem, codigo: recusa.codigo, alertaNovo };
  }

  // O a maior e o divergente perdem o objeto (o recebimento não vale mais); a pendência do cancelamento, se havia, fecha.
  await fecharAlertasDoRecebimento(tx, r.id, 'O recebimento de crediário foi cancelado no caixa.');
  const pendenteFechado = await fecharPendente(
    tx,
    chave,
    'O estorno financeiro do recebimento de crediário cancelado foi lançado.',
  );
  const resultado: Extract<ResultadoCancelamentoRecebimento, { situacao: 'gerado' }> = {
    situacao: 'gerado',
    baixasEstornadas,
    contasCanceladas,
    conferir,
    pendenteFechado,
  };
  // O marcador do retroativo (o push grava o dele no `cancelar` do handler).
  if (opcoes.canal === 'retroativo') {
    if (opcoes.alertar && conferir.length) await alertarCanceladoConferir(tx, r.id, conferir);
    await deps.auditoria.registrar(tx, opcoes.origem, {
      acao: 'editar',
      entidade: 'recebimentos_crediario',
      registroId: r.id,
      localizacao: LOCALIZACAO,
      lojaId: r.lojaId,
      descricao: cortar(
        `Recebimento de crediário no caixa ${caixa}: o estorno do cancelamento lançado pelo reprocessamento`,
        255,
      ),
      depois: { retroativo: true, ...resumoCancelamentoDoRecebimento(resultado) },
    });
  }
  return resultado;
}

/** As situações da parcela do cartão que o cancelamento cancela (a quitada e a parcial ficam com a adquirente). */
const SITUACOES_CANCELAVEIS_CARTAO: ReadonlySet<string> = new Set(['em_aberto', 'boleto_enviado']);

/**
 * O `RECEBIMENTO_CREDIARIO_CANCELADO_CONFERIR` (aviso) com os itens (ver o `vales-erp.ts` do shared). Um por
 * recebimento: o aviso aberto **recebe** os itens novos (o retroativo que acha o crédito usado ou o cartão repassado
 * depois de o handler o abrir só com a sessão fechada, quando o núcleo recusou ou a integração estava desligada), sem
 * repetir o mesmo motivo da mesma conta, e a mensagem se refaz com todos. `dados.sessao_caixa_cancelamento_id` é a
 * sessão do cancelamento (a do dinheiro que saiu da gaveta e do motivo `sessao_fechada`: o link da tela);
 * `dados.sessao_caixa_id`, a do recebimento. Devolve se o aviso é novo ou ganhou itens.
 */
export async function alertarCanceladoConferir(
  tx: DbEmpresa,
  recebimentoId: string,
  itens: readonly ItemConferirCancelamento[],
): Promise<boolean> {
  if (!itens.length) return false;
  const r = await lerRecebimento(tx, minusculo(recebimentoId));
  const caixa = String(r.numeroCaixa).padStart(2, '0');
  const chave = chaveRecebimentoCanceladoConferir(r.id);
  const { rows: cancelamento } = await tx.execute<{ sessao: string | null }>(sql`
    select sessao_caixa_cancelamento_id as sessao from recebimentos_crediario where id = ${r.id}`);
  // O aberto com a mesma chave (o índice único dos abertos): trancado, a junção dos itens não perde uma gravação.
  const { rows: abertos } = await tx.execute<{ id: string; dados: { itens?: unknown } | null }>(sql`
    select id, dados from alertas
     where chave_deduplicacao = ${chave} and resolvido_em is null and excluido_em is null
     for update`);
  const aberto = abertos[0];
  const mesmo = (a: ItemConferirCancelamento, b: ItemConferirCancelamento) =>
    a.motivo === b.motivo && (a.conta_financeira_id ?? null) === (b.conta_financeira_id ?? null);
  const todos: ItemConferirCancelamento[] = Array.isArray(aberto?.dados?.itens)
    ? [...(aberto.dados.itens as ItemConferirCancelamento[])]
    : [];
  const antes = todos.length;
  for (const i of itens) if (!todos.some((t) => mesmo(t, i))) todos.push(i);
  if (aberto && todos.length === antes) return false;
  const mensagem = cortar(`O cancelamento foi aceito. ${todos.map((i) => i.mensagem).join(' ')}`, 1000);
  const dados = {
    recebimento_id: r.id,
    sessao_caixa_id: r.sessaoCaixaId,
    sessao_caixa_cancelamento_id: cancelamento[0]?.sessao ?? null,
    numero_caixa: r.numeroCaixa,
    pessoa_id: r.pessoaId,
    pessoa_nome: r.pessoaNome,
    itens: todos,
  };
  if (aberto) {
    await tx.execute(sql`
      update alertas set mensagem = ${mensagem}, dados = ${JSON.stringify(dados)}::jsonb, atualizado_em = now()
       where id = ${aberto.id}`);
    return true;
  }
  return gravarAlerta(tx, {
    tipo: ALERTA_RECEBIMENTO_CREDIARIO_CANCELADO_CONFERIR,
    severidade: 'aviso',
    titulo: cortar(
      `Recebimento de crediário cancelado no caixa ${caixa}${r.pessoaNome ? ` de ${r.pessoaNome}` : ''}: confira`,
      150,
    ),
    mensagem,
    lojaId: r.lojaId,
    entidade: 'recebimentos_crediario',
    registroId: r.id,
    dados,
    chaveDeduplicacao: chave,
  });
}

/** Fecha o a maior e o divergente do recebimento (o "Ciente" do escritório deixa de ter objeto). */
async function fecharAlertasDoRecebimento(
  tx: DbEmpresa,
  recebimentoId: string,
  resolucao: string,
): Promise<void> {
  await tx.execute(sql`
    update alertas
       set resolvido_em = now(), resolucao = ${resolucao}, atualizado_em = now()
     where chave_deduplicacao in (${chaveRecebimentoAMaior(recebimentoId)}, ${chaveRecebimentoDivergente(recebimentoId)})
       and resolvido_em is null and excluido_em is null`);
}

/** O cancelamento já desfeito no financeiro: o marcador do handler (`cancelar`) ou do retroativo (`editar`). */
async function cancelamentoMarcado(tx: DbEmpresa, recebimentoId: string): Promise<boolean> {
  const { rows } = await tx.execute<{ marcado: boolean }>(sql`
    select exists (select 1 from auditoria a
                    where a.entidade = 'recebimentos_crediario' and a.registro_id = ${recebimentoId}
                      and a.acao in ('cancelar', 'editar')
                      and jsonb_typeof(a.depois -> 'financeiro_cancelamento' -> 'baixas_estornadas') = 'array')
           as marcado`);
  return rows[0]?.marcado === true;
}

/** As baixas que a aplicação gravou (o marcador: as das parcelas e as do excedente), na ordem em que entraram. */
async function baixasDoMarcador(tx: DbEmpresa, recebimentoId: string): Promise<string[]> {
  const { rows } = await tx.execute<{ baixas: unknown; excedente: unknown }>(sql`
    select a.depois -> 'financeiro' -> 'baixas' as baixas, a.depois -> 'financeiro' -> 'baixas_excedente' as excedente
      from auditoria a
     where a.entidade = 'recebimentos_crediario' and a.registro_id = ${recebimentoId}
       and a.acao in ('criar', 'editar')
       and jsonb_typeof(a.depois -> 'financeiro' -> 'baixas') = 'array'
     order by a.ocorrido_em`);
  const ids: string[] = [];
  for (const l of rows)
    for (const lista of [l.baixas, l.excedente])
      if (Array.isArray(lista)) for (const id of lista) if (typeof id === 'string') ids.push(minusculo(id));
  return [...new Set(ids)];
}

/** Das baixas dadas, as válidas (nem estornadas nem de estorno), na mesma ordem. */
async function baixasValidas(tx: DbEmpresa, ids: readonly string[]): Promise<string[]> {
  if (!ids.length) return [];
  const { rows } = await tx.execute<{ id: string }>(sql`
    select id from baixas_financeiras
     where id = any(${listaUuid(ids)}::uuid[]) and estorno_de_id is null and not estornada`);
  const validas = new Set(rows.map((l) => minusculo(l.id)));
  return ids.filter((id) => validas.has(id));
}

/**
 * As contas do recebimento pela origem: a da adquirente (`recebimento_crediario`, o pagamento), a quitada do excedente
 * (`<pagamento>:excedente`), a do portão do F4-B29 (`<baixa>:credito`) e o crédito do cliente (`credito_cliente`), com
 * as parcelas e as baixas válidas de cada uma.
 */
async function lerContasDoRecebimento(
  tx: DbEmpresa,
  recebimentoId: string,
): Promise<ContaGravadaDoRecebimento[]> {
  const { rows } = await tx.execute<{
    id: string;
    codigo: number;
    tipo: string;
    origem: string;
    origem_item: string;
    parcela_id: string;
    situacao: string;
    baixas: string[] | null;
  }>(sql`
    select c.id, c.codigo, c.tipo, c.origem, c.origem_item, p.id as parcela_id, p.situacao,
           array(select b.id::text from baixas_financeiras b
                  where b.parcela_id = p.id and b.estorno_de_id is null and not b.estornada
                  order by b.criado_em, b.id) as baixas
      from contas_financeiras c join parcelas_financeiras p on p.conta_id = c.id and p.excluido_em is null
     where c.origem in ('recebimento_crediario', 'credito_cliente') and c.origem_id = ${recebimentoId}
       and c.excluido_em is null
     order by c.codigo, p.numero`);
  const porId = new Map<string, ContaGravadaDoRecebimento>();
  for (const l of rows) {
    let k = porId.get(l.id);
    if (!k) {
      k = {
        id: l.id,
        codigo: Number(l.codigo),
        tipo: l.tipo,
        origem: l.origem,
        origemItem: l.origem_item,
        parcelas: [],
      };
      porId.set(l.id, k);
    }
    k.parcelas.push({ id: l.parcela_id, situacao: l.situacao, baixas: (l.baixas ?? []).map(minusculo) });
  }
  return [...porId.values()];
}

// ---------------------------------------------------------------------------------------------------------------
// As leituras

/** O recebimento, a sessão (o dia operacional e o caixa), a pessoa canônica e o marcador da aplicação. */
async function lerRecebimento(tx: DbEmpresa, id: string): Promise<RecebimentoLido> {
  const { rows } = await tx.execute<{
    id: string;
    loja_id: string;
    sessao_caixa_id: string;
    numero_caixa: number;
    dia: string;
    pessoa_id: string;
    pessoa_nome: string | null;
    valor_desconto: string;
    saldo_local_antes: string | null;
    parcelas: unknown;
    cancelado: boolean;
    aplicado: boolean;
  }>(sql`
    select r.id, r.loja_id, r.sessao_caixa_id, s.numero_caixa, s.dia_operacional::text as dia,
           coalesce(al.pessoa_id, r.pessoa_id) as pessoa_id, pe.nome as pessoa_nome,
           r.valor_desconto::text as valor_desconto, r.saldo_local_antes::text as saldo_local_antes, r.parcelas,
           r.cancelado,
           exists (select 1 from auditoria a
                    where a.entidade = 'recebimentos_crediario' and a.registro_id = r.id
                      and a.acao in ('criar', 'editar')
                      and jsonb_typeof(a.depois -> 'financeiro' -> 'baixas') = 'array') as aplicado
      from recebimentos_crediario r
      join sessoes_caixa s on s.id = r.sessao_caixa_id
      left join pessoas_aliases al on al.alias_id = r.pessoa_id and al.excluido_em is null
      left join pessoas pe on pe.id = coalesce(al.pessoa_id, r.pessoa_id)
     where r.id = ${id}`);
  const l = rows[0];
  if (!l) throw new Error(`Financeiro do recebimento: recebimento ${id} inexistente`);
  const itens = (Array.isArray(l.parcelas) ? l.parcelas : []) as {
    parcela_financeira_id: string;
    valor_principal: string;
    juros: string;
    multa: string;
  }[];
  return {
    id: l.id,
    lojaId: l.loja_id,
    sessaoCaixaId: l.sessao_caixa_id,
    numeroCaixa: l.numero_caixa,
    dia: l.dia,
    pessoaId: l.pessoa_id,
    pessoaNome: l.pessoa_nome,
    valorDesconto: l.valor_desconto,
    saldoLocalAntes: l.saldo_local_antes,
    itens: itens.map((i) => ({
      parcelaId: minusculo(i.parcela_financeira_id),
      principal: String(i.valor_principal),
      juros: String(i.juros),
      multa: String(i.multa),
    })),
    cancelado: l.cancelado,
    aplicado: l.aplicado,
  };
}

/** Os pagamentos que movem dinheiro (o aprovado; o pendente não), na ordem da `sequencia`. */
async function lerPagamentos(tx: DbEmpresa, recebimentoId: string): Promise<PagamentoDoRecebimento[]> {
  const { rows } = await tx.execute<{
    id: string;
    sequencia: number;
    forma_pagamento_id: string;
    descricao_forma: string;
    tipo_forma: string;
    valor: string;
    parcelas: number;
    taxa_pct: string;
  }>(sql`
    select id, sequencia, forma_pagamento_id, descricao_forma, tipo_forma, valor::text as valor, parcelas,
           taxa_pct::text as taxa_pct
      from pagamentos_recebimento_crediario
     where recebimento_crediario_id = ${recebimentoId} and status = 'aprovado'
     order by sequencia`);
  return rows.map((p) => ({
    id: minusculo(p.id),
    sequencia: p.sequencia,
    formaPagamentoId: p.forma_pagamento_id,
    descricaoForma: p.descricao_forma,
    tipoForma: p.tipo_forma,
    valor: p.valor,
    parcelas: p.parcelas,
    taxaPct: p.taxa_pct,
  }));
}

/**
 * As parcelas dos itens na nuvem: as que existem são travadas em ordem de id (a 7300001 já presa) e dão o saldo de
 * agora, se baixáveis (a receber, da mesma pessoa canônica, nem cancelada nem renegociada); as outras ficam com o motivo.
 * A que não existe (ou foi excluída) fica fora do mapa: desconhecida.
 */
async function lerParcelasNaNuvem(tx: DbEmpresa, r: RecebimentoLido): Promise<Map<string, ParcelaNaNuvem>> {
  const nuvem = new Map<string, ParcelaNaNuvem>();
  const ids = r.itens.map((i) => i.parcelaId);
  if (!ids.length) return nuvem;
  const { rows } = await tx.execute<{ id: string; tipo: string; pessoa_id: string | null }>(sql`
    select p.id, c.tipo, coalesce(al.pessoa_id, c.pessoa_id) as pessoa_id
      from parcelas_financeiras p
      join contas_financeiras c on c.id = p.conta_id
      left join pessoas_aliases al on al.alias_id = c.pessoa_id and al.excluido_em is null
     where p.id = any(${listaUuid(ids)}::uuid[]) and p.excluido_em is null and c.excluido_em is null`);
  const daPessoa = rows.filter((l) => l.tipo === 'receber' && l.pessoa_id === r.pessoaId);
  for (const l of rows)
    if (!daPessoa.includes(l))
      nuvem.set(minusculo(l.id), { baixavel: false, motivo: 'parcela_de_outra_pessoa' });
  const travadas = await travarParcelasEmOrdem(
    tx,
    daPessoa.map((l) => l.id),
  );
  for (const [id, p] of travadas) {
    if (p.situacao === 'cancelada' || p.situacao === 'renegociada') {
      nuvem.set(id, { baixavel: false, motivo: 'parcela_nao_baixavel' });
      continue;
    }
    nuvem.set(id, { baixavel: true, saldo: await saldoDaParcela(tx, p) });
  }
  return nuvem;
}

/** O plano `creditos_clientes` (passivo); `null` = excluído. Também o do portão do F4-B29 no estorno da venda (D315). */
export async function lerPlanoCreditos(tx: DbEmpresa): Promise<PlanoDoFinanceiro | null> {
  const { rows } = await tx.execute<{ id: string; ativo: boolean; natureza: string }>(sql`
    select id, ativo, natureza from planos_contas
     where chave_sistema = 'creditos_clientes' and excluido_em is null`);
  const p = rows[0];
  return p ? { id: p.id, ativo: p.ativo, analitica: p.natureza === 'analitica' } : null;
}
