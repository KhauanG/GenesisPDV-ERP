/**
 * Parcelas do financeiro (ERP 14.1, 14.2; PDV 16.8; Fase 4, F4-B2; README da API › decisão 308): a divisão de um
 * valor em partes de centavos iguais com a sobra na **primeira** (a mesma regra do `parcelasMensaisVenda` das vendas),
 * usada pelas parcelas, pela taxa da adquirente e pela gorjeta de cada parcela do cartão; os vencimentos (mensal no
 * mesmo dia, a cada N dias, quinzenal) e a caderneta do caixa; o saldo e a situação exibida da parcela, com a Atrasada
 * derivada. Tudo em `dec`: a soma das partes é sempre o total.
 */
import { dec, decTexto, type Valor } from '../decimal.js';
import { somarMesesVenda } from '../vendas.js';
import { diaValido, somarDias } from './datas.js';
import {
  PARCELAS_MAXIMO_CONTA,
  type SituacaoParcelaExibida,
  type SituacaoParcelaFinanceira,
} from './contratos.js';

/** Recusa de uma regra do financeiro, com o código estável (as telas e os vetores comparam o código). */
export class ErroRegraFinanceira extends Error {
  constructor(
    readonly codigo: string,
    mensagem: string,
  ) {
    super(mensagem);
    this.name = 'ErroRegraFinanceira';
  }
}

function conferirQuantidade(n: number, maximo: number): void {
  if (!Number.isInteger(n) || n < 1 || n > maximo) {
    throw new ErroRegraFinanceira('quantidade_invalida', `Quantidade de parcelas inválida: de 1 a ${maximo}`);
  }
}

/**
 * Divide `total` em `n` partes de centavos iguais, com a sobra (os centavos que não dividem) na **primeira**: R$ 100,00
 * em 3 → 33,34 + 33,33 + 33,33. O total com mais de 2 casas é arredondado antes (meio para longe do zero); o negativo
 * divide o valor absoluto e devolve as partes negativas (o estorno). A soma das partes é sempre o total arredondado.
 * Serve às parcelas, à taxa da adquirente (`round(valor × taxa_pct / 100, 2)`, SYNC 10.2) e à gorjeta de cada parcela
 * do cartão (plano da Fase 4 › Padrões).
 */
export function dividirEmParcelas(total: Valor, n: number): string[] {
  conferirQuantidade(n, Number.MAX_SAFE_INTEGER);
  const centavos = dec(total).times(100).toDecimalPlaces(0);
  const sinal = centavos.isNeg() ? -1 : 1;
  const absoluto = centavos.abs();
  const base = absoluto.div(n).floor();
  const sobra = absoluto.minus(base.times(n));
  return Array.from({ length: n }, (_, i) =>
    decTexto((i === 0 ? base.plus(sobra) : base).times(sinal).div(100), 2),
  );
}

/**
 * A taxa da adquirente de um pagamento com cartão (SYNC 10.2): `round(valor × taxa_pct / 100, 2)`, meio para longe do
 * zero. O gerador da venda (F4-B15) a reparte pelas parcelas com o `dividirEmParcelas`, no `desconto` de cada uma.
 */
export function taxaAdquirente(valor: Valor, taxaPct: Valor): string {
  return decTexto(dec(valor).times(dec(taxaPct)).div(100), 2);
}

/** Intervalo entre os vencimentos (ERP 14.2, "Lançar múltiplas parcelas"). */
export type IntervaloParcelas = { tipo: 'mensal' } | { tipo: 'quinzenal' } | { tipo: 'dias'; dias: number };

/** A quinzena é de 15 dias corridos (não o dia 1 e o 16): o "a cada N dias" com N = 15. */
export const DIAS_QUINZENA = 15;

/** Uma parcela gerada: número (1..n), vencimento `aaaa-mm-dd` e valor em texto. */
export interface ParcelaGerada {
  numero: number;
  vencimento: string;
  valor: string;
}

/** O vencimento da parcela `i` (0 é a primeira), contado sempre a partir do primeiro (o mensal não arrasta o dia). */
function vencimentoDaParcela(primeiro: string, i: number, intervalo: IntervaloParcelas): string {
  switch (intervalo.tipo) {
    case 'mensal':
      return somarMesesVenda(primeiro, i);
    case 'quinzenal':
      return somarDias(primeiro, i * DIAS_QUINZENA);
    case 'dias':
      return somarDias(primeiro, i * intervalo.dias);
  }
}

/**
 * As parcelas de uma conta (ERP 14.2): `total` dividido em `n` (1 a 120) pelo `dividirEmParcelas` e os vencimentos a
 * partir do `primeiroVencimento`: **mensal no mesmo dia** (o dia do primeiro; o mês que não o tem cai no último dia
 * dele e o seguinte volta ao dia: 31/01 → 28/02 → 31/03, o `somarMesesVenda`), **quinzenal** (15 em 15 dias) ou **a
 * cada N dias** (1 a 365). Recusa (`ErroRegraFinanceira`) o total que não dá um centavo por parcela (o
 * `ck_parcelas_financeiras_valores` exige `valor > 0`), a data inválida e o intervalo fora da faixa.
 */
export function dividirParcelas(
  total: Valor,
  n: number,
  primeiroVencimento: string,
  intervalo: IntervaloParcelas,
): ParcelaGerada[] {
  conferirQuantidade(n, PARCELAS_MAXIMO_CONTA);
  if (!diaValido(primeiroVencimento)) {
    throw new ErroRegraFinanceira('data_invalida', 'Primeiro vencimento inválido');
  }
  if (
    intervalo.tipo === 'dias' &&
    (!Number.isInteger(intervalo.dias) || intervalo.dias < 1 || intervalo.dias > 365)
  ) {
    throw new ErroRegraFinanceira('intervalo_invalido', 'O intervalo entre as parcelas vai de 1 a 365 dias');
  }
  const centavos = dec(total).times(100).toDecimalPlaces(0);
  if (centavos.lt(n)) {
    throw new ErroRegraFinanceira(
      'valor_insuficiente',
      `O valor não dá R$ 0,01 para cada uma das ${n} parcelas`,
    );
  }
  return dividirEmParcelas(total, n).map((valor, i) => ({
    numero: i + 1,
    vencimento: vencimentoDaParcela(primeiroVencimento, i, intervalo),
    valor,
  }));
}

/** A caderneta do caixa vence de 30 em 30 dias depois da primeira (PDV 16.8 item 6). */
export const INTERVALO_CREDIARIO_CAIXA_DIAS = 30;

/**
 * As parcelas da caderneta no caixa (PDV 16.8 item 6, com "Gera datas de parcelamento" ligado): a primeira
 * `primeiroVencimentoDias` depois do dia da venda (`pdv.primeiro_vencimento_dias`, padrão 30) e as seguintes a cada 30
 * dias; os valores pelo `dividirEmParcelas`. É o `dividirParcelas` com o intervalo de 30 dias, para o caixa e a nuvem
 * gerarem as mesmas datas (os vetores `parcelas.vetores.json` conferem os dois).
 */
export function parcelasCrediarioCaixa(
  diaVenda: string,
  valor: Valor,
  n: number,
  primeiroVencimentoDias: number,
): ParcelaGerada[] {
  if (!diaValido(diaVenda)) throw new ErroRegraFinanceira('data_invalida', 'Dia da venda inválido');
  if (
    !Number.isInteger(primeiroVencimentoDias) ||
    primeiroVencimentoDias < 1 ||
    primeiroVencimentoDias > 365
  ) {
    throw new ErroRegraFinanceira('intervalo_invalido', 'O primeiro vencimento vai de 1 a 365 dias');
  }
  return dividirParcelas(valor, n, somarDias(diaVenda, primeiroVencimentoDias), {
    tipo: 'dias',
    dias: INTERVALO_CREDIARIO_CAIXA_DIAS,
  });
}

/** O que a situação e o saldo da parcela leem (MD 3.9.5). */
export interface ParcelaSituacao {
  situacao: SituacaoParcelaFinanceira;
  vencimento: string;
  /** `valor + acrescimo − desconto` (coluna gerada). */
  valorLiquido: Valor;
  /** Σ `valor_abatido` das baixas válidas (a projeção da parcela). */
  valorPago: Valor;
}

/** Saldo da parcela: `valor_liquido − valor_pago` (ERP 14.1), em texto. */
export function saldoParcela(parcela: Pick<ParcelaSituacao, 'valorLiquido' | 'valorPago'>): string {
  return decTexto(dec(parcela.valorLiquido).minus(dec(parcela.valorPago)), 2);
}

/**
 * As situações em que a parcela ainda deve e pode ficar Atrasada (a mesma lista na Atrasada do SQL da listagem e do
 * detalhe das contas e na renegociação da API).
 */
export const SITUACOES_EM_ABERTO: readonly SituacaoParcelaFinanceira[] = [
  'em_aberto',
  'parcial',
  'boleto_enviado',
];

/**
 * A situação **exibida** (ERP 14.1): a Atrasada é derivada, nunca gravada — saldo > 0 e vencimento antes de
 * `hojeNaLoja` (o dia de hoje no fuso da loja da conta; a conta sem loja usa o da empresa), no lugar de Em aberto,
 * Parcial e Boleto enviado. No dia do vencimento ainda não está atrasada. As outras ficam como gravadas.
 */
export function situacaoParcela(parcela: ParcelaSituacao, hojeNaLoja: string): SituacaoParcelaExibida {
  if (
    SITUACOES_EM_ABERTO.includes(parcela.situacao) &&
    dec(saldoParcela(parcela)).gt(0) &&
    parcela.vencimento < hojeNaLoja
  ) {
    return 'atrasada';
  }
  return parcela.situacao;
}

/**
 * A situação **gravada** depois de uma baixa ou de um estorno (ERP 14.1, com os estados que faltavam no diagrama):
 * saldo zero → Quitada; com baixa válida → Parcial, mesmo a que só pagou juros e multa (o abatido zero: a parcela tem
 * baixa e recibo, e a ERP 14.1 diz Em aberto "sem baixa"); sem nenhuma → Em aberto (Quitada → Em aberto no estorno da
 * única baixa, Parcial → Em aberto no de todas), ou Boleto enviado se já era. Cancelada e Renegociada não mudam por
 * baixa. `valorPago` é o Σ `valor_abatido` e `baixasValidas` a contagem das válidas (`resumoBaixas`).
 */
export function situacaoPelasBaixas(
  situacaoAtual: SituacaoParcelaFinanceira,
  valorLiquido: Valor,
  valorPago: Valor,
  baixasValidas: number,
): SituacaoParcelaFinanceira {
  if (situacaoAtual === 'cancelada' || situacaoAtual === 'renegociada') return situacaoAtual;
  if (dec(valorLiquido).minus(dec(valorPago)).lte(0)) return 'quitada';
  if (dec(valorPago).gt(0) || baixasValidas > 0) return 'parcial';
  return situacaoAtual === 'boleto_enviado' ? 'boleto_enviado' : 'em_aberto';
}
