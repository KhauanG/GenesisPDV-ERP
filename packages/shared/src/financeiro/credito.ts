/**
 * O atraso do crédito do cliente e o bloqueio por atraso (SYNC 14.1 item 5; PDV 16.8 item 4; Fase 4, F4-B2; plano da
 * Fase 4 › Padrões, "Atraso e bloqueio derivados, sem coluna nova"; README da API › decisão 308). O
 * `saldos_credito_pessoas.maior_atraso_dias` vale no `calculado_em` e não é regravado todo dia (senão todo devedor
 * ganharia versão nova todo dia); o atraso de hoje é estimado a partir dele, igual na API (a consulta de crédito, a
 * reserva) e no caixa (pelos vetores `credito.vetores.json`). O `pessoas.bloqueada_credito` manual é outra regra (SYNC
 * 14.1 item 2), à parte.
 */
import { dec, type Valor } from '../decimal.js';
import { diasEntre } from './datas.js';

/**
 * O atraso estimado hoje (SYNC 14.1 item 5): `maior_atraso_dias + dias desde o calculado_em` quando há saldo vencido;
 * sem saldo vencido, zero. `calculadoEm` e `hoje` são dias no fuso da loja (o dia do `calculado_em` convertido por quem
 * chama). O `calculado_em` no futuro (relógio do caixa atrasado) não diminui o atraso gravado.
 */
export function atrasoCredito(
  maiorAtrasoDias: number | null,
  saldoVencido: Valor,
  calculadoEm: string,
  hoje: string,
): number {
  if (!dec(saldoVencido).gt(0)) return 0;
  return Math.max(0, maiorAtrasoDias ?? 0) + Math.max(0, diasEntre(calculadoEm, hoje));
}

/** Os dias de atraso de uma parcela em aberto hoje (o caixa calcula pela data, PDV 16.13 item 2): zero até o vencimento. */
export function atrasoParcela(vencimento: string, hoje: string): number {
  return Math.max(0, diasEntre(vencimento, hoje));
}

/**
 * O bloqueio por atraso (PDV 16.8 item 4, "vencida há mais de N dias"): atraso **maior que**
 * `financeiro.dias_bloqueio_atraso`. No limite exato (atraso = N) ainda compra; com N = 0, qualquer dia de atraso
 * bloqueia. A liberação é a `pdv.pagamento.exceder_limite_credito`, como a do limite.
 */
export function bloqueadoPorAtraso(atraso: number, diasBloqueio: number): boolean {
  return atraso > diasBloqueio;
}
