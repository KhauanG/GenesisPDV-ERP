/**
 * Juros e multa do atraso (ERP 14.4; PDV 16.13 item 2; Fase 4, F4-B2; plano da Fase 4 › Padrões; README da API ›
 * decisão 308). Uma função só, aqui, que a API (a sugestão da baixa no ERP, F4-B8; o recebimento de crediário do caixa,
 * F4-B25) e o caixa (pelos vetores `juros-multa.vetores.json`, F4-B26) usam:
 *
 * - **juros** simples pró-rata dia sobre o **saldo do principal** da parcela: `saldo × juros_mes_pct × dias / 3000`
 *   (o `/ 100 / 30` numa divisão só, depois das multiplicações, para o `decimal` do C# dar o mesmo centavo), com os
 *   dias corridos desde o **início do período**: a maior data entre o vencimento e a última baixa válida que **abateu
 *   principal** (o pagamento parcial não volta a cobrar o período já pago), menos os juros já pagos no período pelas
 *   baixas que ficaram só nos juros e na multa (a baixa menor que os juros não encerra o período, e o que ela não pagou
 *   continua devido: F4-Q16 = D309, (A) decidida pelo dono em 31/12/2026); zero no dia do vencimento;
 * - **multa** uma vez por parcela: `saldo × multa_pct / 100` quando há atraso, menos a multa já paga nas baixas válidas
 *   (zero quando já paga; volta com o estorno);
 * - arredondamento a centavo, meio para longe do zero (`dec`; `Arredondamento` no caixa).
 */
import { Dec, dec, decTexto, type Valor } from '../decimal.js';
import { diasEntre, maiorDia } from './datas.js';

/** O que a baixa guarda e o resumo lê (MD 3.9.6). */
export interface BaixaResumo {
  dataPagamento: string;
  valorPago: Valor;
  juros: Valor;
  multa: Valor;
  desconto: Valor;
  /** A original já estornada (`estornada`). */
  estornada?: boolean;
  /** A baixa de estorno aponta a original (`estorno_de_id`): não é válida, e a original já está `estornada`. */
  estornoDeId?: string | null;
}

/** A baixa válida: não estornada e que não é o próprio estorno. */
export function baixaValida(b: Pick<BaixaResumo, 'estornada' | 'estornoDeId'>): boolean {
  return !b.estornada && (b.estornoDeId ?? null) === null;
}

/** `valor_abatido = valor_pago − juros − multa + desconto` (a coluna gerada, MD 3.9.6). */
export function valorAbatido(b: Pick<BaixaResumo, 'valorPago' | 'juros' | 'multa' | 'desconto'>): string {
  return decTexto(dec(b.valorPago).minus(dec(b.juros)).minus(dec(b.multa)).plus(dec(b.desconto)), 2);
}

/** O que os juros e a multa da próxima baixa (e a situação da parcela) precisam saber das baixas da parcela. */
export interface ResumoBaixas {
  /** `valor_liquido − Σ valor_abatido` das baixas válidas. */
  saldo: string;
  /** Σ `valor_abatido` das válidas (o `valor_pago` da parcela). */
  valorPago: string;
  /** Quantas baixas válidas a parcela tem (a que só pagou juros e multa também conta: `situacaoPelasBaixas`). */
  baixasValidas: number;
  /**
   * O início do período dos juros: a maior `data_pagamento` das válidas que **abateram principal** (`valor_abatido >
   * 0`), ou nulo sem nenhuma (os juros contam do vencimento). A baixa que ficou só nos juros e na multa não muda o saldo
   * nem encerra o período.
   */
  inicioJuros: string | null;
  /** Σ `juros` das válidas sem principal datadas **depois** do `inicioJuros` (todas, com ele nulo): o já pago do período. */
  jurosPagosPeriodo: string;
  /** Σ `multa` das válidas. */
  multaPaga: string;
}

/**
 * O resumo das baixas da parcela: só as válidas contam (a estornada e o estorno saem juntos, então o pagamento depois
 * de um estorno volta a cobrar os juros do período dela e a multa inteira).
 */
export function resumoBaixas(valorLiquido: Valor, baixas: readonly BaixaResumo[]): ResumoBaixas {
  const validas = baixas.filter(baixaValida);
  let pago = dec(0);
  let multa = dec(0);
  let inicio: string | null = null;
  for (const b of validas) {
    const abatido = dec(valorAbatido(b));
    pago = pago.plus(abatido);
    multa = multa.plus(dec(b.multa));
    if (abatido.gt(0)) inicio = inicio === null ? b.dataPagamento : maiorDia(inicio, b.dataPagamento);
  }
  let jurosPeriodo = dec(0);
  for (const b of validas) {
    if (dec(valorAbatido(b)).gt(0)) continue;
    if (inicio === null || b.dataPagamento > inicio) jurosPeriodo = jurosPeriodo.plus(dec(b.juros));
  }
  return {
    saldo: decTexto(dec(valorLiquido).minus(pago), 2),
    valorPago: decTexto(pago, 2),
    baixasValidas: validas.length,
    inicioJuros: inicio,
    jurosPagosPeriodo: decTexto(jurosPeriodo, 2),
    multaPaga: decTexto(multa, 2),
  };
}

/** O que a sugestão dos juros e da multa lê (os três do meio saem do `resumoBaixas`). */
export interface EntradaJurosMulta {
  /** O saldo da parcela (`valor_liquido − Σ abatido`). */
  saldoPrincipal: Valor;
  vencimento: string;
  /** `ResumoBaixas.inicioJuros`: a última baixa válida que abateu principal, ou nulo. */
  inicioJuros: string | null;
  /** `ResumoBaixas.jurosPagosPeriodo`: os juros já pagos no período, que saem da sugestão. */
  jurosPagosPeriodo: Valor;
  /** `ResumoBaixas.multaPaga`: a multa já paga nas válidas. */
  multaJaPaga: Valor;
  dataPagamento: string;
  /** A chave `financeiro.juros_mes_pct` (em %). */
  jurosMesPct: Valor;
  /** A chave `financeiro.multa_pct` (em %; até 2 %, CDC). */
  multaPct: Valor;
}

/** Juros e multa sugeridos para pagar a parcela num dia. */
export interface JurosMulta {
  juros: string;
  multa: string;
  /** Os dias corridos do período dos juros (zero sem atraso ou quando o período começou no próprio dia). */
  diasJuros: number;
}

/**
 * Os juros e a multa sugeridos para pagar a parcela em `dataPagamento` (plano da Fase 4 › Padrões; F4-Q16 = D309): os
 * juros do período (`saldo × juros_mes_pct × dias / 3000`, os dias desde a maior data entre o vencimento e o
 * `inicioJuros`) menos o já pago nele, nunca negativos; a multa uma vez por parcela, menos a já paga. Há atraso quando
 * o pagamento é depois do vencimento; o saldo zero ou negativo não tem juros nem multa. O saldo não muda dentro do
 * período (só a baixa que abate principal o muda, e ela abre o seguinte), então os juros do período são uma conta só.
 */
export function jurosMulta(e: EntradaJurosMulta): JurosMulta {
  const saldo = dec(e.saldoPrincipal);
  const atrasoDias = diasEntre(e.vencimento, e.dataPagamento);
  if (saldo.lte(0) || atrasoDias <= 0) return { juros: '0.00', multa: '0.00', diasJuros: 0 };
  const desde = e.inicioJuros === null ? e.vencimento : maiorDia(e.vencimento, e.inicioJuros);
  const diasJuros = Math.max(0, diasEntre(desde, e.dataPagamento));
  const jurosPeriodo = saldo.times(dec(e.jurosMesPct)).times(diasJuros).div(3000).toDecimalPlaces(2);
  const juros = jurosPeriodo.minus(dec(e.jurosPagosPeriodo));
  const multaDevida = saldo.times(dec(e.multaPct)).div(100).toDecimalPlaces(2).minus(dec(e.multaJaPaga));
  return {
    juros: decTexto(juros.gt(0) ? juros : 0, 2),
    multa: decTexto(multaDevida.gt(0) ? multaDevida : 0, 2),
    diasJuros,
  };
}

/** Juros e multa que a baixa grava e o quanto ela abate do saldo. */
export interface JurosMultaLimitados {
  juros: string;
  multa: string;
  valorAbatido: string;
}

/**
 * Os juros e a multa que a baixa **grava** (plano da Fase 4 › Padrões; PDV 16.13 item 3): na baixa parcial, os juros e
 * a multa são pagos antes do principal, então cada um é `min(sugerido, o que sobra de valor_pago + desconto)`, os
 * juros primeiro e a multa com o resto. O limite é o do `ck_baixas_financeiras_abatido` e do `refine` do
 * `baixaParcelaSchema` (`juros + multa ≤ valor_pago + desconto`, o abatido nunca negativo), então o corpo que o zod
 * aceita com os sugeridos grava os mesmos juros e multa: pago R$ 5,00 com R$ 8,00 de juros sugeridos grava R$ 5,00 de
 * juros e abate zero. O que não foi pago fica devendo: a baixa sem principal não encerra o período dos juros
 * (`resumoBaixas`, D309), e a multa que faltou volta na próxima (`multaJaPaga`).
 */
export function limitarJurosMulta(
  sugerido: { juros: Valor; multa: Valor },
  valorPago: Valor,
  desconto: Valor,
): JurosMultaLimitados {
  const livre = dec(valorPago).plus(dec(desconto));
  let disponivel = livre.gt(0) ? livre : dec(0);
  const juros = Dec.min(dec(sugerido.juros), disponivel);
  disponivel = disponivel.minus(juros);
  const multa = Dec.min(dec(sugerido.multa), disponivel);
  return {
    juros: decTexto(juros, 2),
    multa: decTexto(multa, 2),
    valorAbatido: valorAbatido({ valorPago, juros, multa, desconto }),
  };
}

/**
 * O maior valor pago aceito numa baixa (ERP 14.4): `saldo + juros + multa − desconto` (menor que isso é a baixa
 * parcial). O modal mostra este teto, e a API recusa o que passa dele.
 */
export function maximoValorPago(saldo: Valor, juros: Valor, multa: Valor, desconto: Valor): string {
  const maximo = dec(saldo).plus(dec(juros)).plus(dec(multa)).minus(dec(desconto));
  return decTexto(maximo.gt(0) ? maximo : 0, 2);
}
