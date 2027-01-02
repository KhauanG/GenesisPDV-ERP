/**
 * A alocação do recebimento de crediário (PDV 16.13 itens 2, 3 e 6; SYNC 9.25; Fase 4, F4-B2; README da API › decisão
 * 308): o valor que o cliente paga no balcão (ou no escritório) vira, parcela a parcela, o principal, os juros e a multa,
 * no formato do `recebimentos_crediario.parcelas jsonb` (`{parcela_financeira_id, valor_principal, juros, multa}`). O
 * caixa (pelos vetores `recebimento.vetores.json`, F4-B26) e a nuvem (F4-B25) alocam igual.
 *
 * - **Por valor:** FIFO, o vencimento mais antigo primeiro (no empate, o número e o id da parcela).
 * - **Por seleção:** só as parcelas que o operador marcou, **na ordem em que marcou**; sem valor, cada uma é paga
 *   inteira (com os juros e a multa); com valor, ele corre a seleção na mesma ordem.
 * - Em cada parcela, os juros e a multa (`jurosMulta`, no dia do recebimento) antes do principal, os juros primeiro.
 * - O valor acima do total devido é **recusado** ("Valor acima do saldo devedor R$ X"); nada deixa saldo negativo.
 */
import { Dec, dec, decTexto, type Valor } from '../decimal.js';
import { jurosMulta } from './juros.js';

/** Uma parcela em aberto que o recebimento pode pagar (`parcelas_credito_pessoas` no caixa; a parcela na nuvem). */
export interface ParcelaRecebivel {
  parcelaFinanceiraId: string;
  vencimento: string;
  /** O saldo do principal da parcela (> 0). */
  saldo: Valor;
  numero?: number;
  /**
   * O início do período dos juros, os juros já pagos nele e a multa já paga (`resumoBaixas`: `inicioJuros`,
   * `jurosPagosPeriodo`, `multaPaga`). Obrigatórios: sem eles a parcela que já teve baixa parcial cobraria de novo os
   * juros desde o vencimento e a multa. A nuvem os tira das baixas; o caixa, do espelho `parcelas_credito_pessoas`
   * (as colunas `inicio_juros`, `juros_pagos_periodo` e `multa_paga`, da 0038, F4-B21, calculadas pela nuvem no
   * F4-B22; README da API › decisões 308 e 331).
   */
  inicioJuros: string | null;
  jurosPagosPeriodo: Valor;
  multaPaga: Valor;
}

/** O que pagar: um valor (FIFO), a seleção inteira, ou um valor corrido pela seleção. */
export type PedidoRecebimento = { valor: Valor } | { selecionadas: readonly string[]; valor?: Valor };

/** As chaves `financeiro.juros_mes_pct` e `financeiro.multa_pct` (em %). */
export interface ChavesJurosMulta {
  jurosMesPct: Valor;
  multaPct: Valor;
}

/** Uma linha do `parcelas jsonb` do recebimento (SYNC 9.25; PDV 16.13 item 6). */
export interface ParcelaAlocada {
  parcela_financeira_id: string;
  valor_principal: string;
  juros: string;
  multa: string;
}

export type CodigoRecusaRecebimento =
  'valor_invalido' | 'valor_acima_do_devido' | 'parcela_desconhecida' | 'parcela_repetida' | 'sem_parcelas';

export type ResultadoAlocacao =
  | {
      ok: true;
      parcelas: ParcelaAlocada[];
      valorTotal: string;
      valorPrincipal: string;
      valorJuros: string;
      valorMulta: string;
      /** O total devido das parcelas consideradas (a seleção, ou todas), com juros e multa do dia. */
      devido: string;
    }
  | { ok: false; codigo: CodigoRecusaRecebimento; mensagem: string; devido: string | null };

const reais = (v: Dec) =>
  `R$ ${v
    .toFixed(2)
    .replace('.', ',')
    .replace(/\B(?=(\d{3})+(?!\d))/g, '.')}`;

interface Devido {
  parcela: ParcelaRecebivel;
  saldo: Dec;
  juros: Dec;
  multa: Dec;
}

function devidoDaParcela(p: ParcelaRecebivel, hoje: string, chaves: ChavesJurosMulta): Devido {
  const saldo = dec(p.saldo);
  const jm = jurosMulta({
    saldoPrincipal: saldo,
    vencimento: p.vencimento,
    inicioJuros: p.inicioJuros,
    jurosPagosPeriodo: p.jurosPagosPeriodo,
    multaJaPaga: p.multaPaga,
    dataPagamento: hoje,
    jurosMesPct: chaves.jurosMesPct,
    multaPct: chaves.multaPct,
  });
  return { parcela: p, saldo, juros: dec(jm.juros), multa: dec(jm.multa) };
}

const totalDevido = (lista: readonly Devido[]) =>
  lista.reduce((s, d) => s.plus(d.saldo).plus(d.juros).plus(d.multa), dec(0));

/** FIFO: vencimento, depois o número e o id (a ordem é estável e igual no caixa e na nuvem). */
function ordemFifo(a: ParcelaRecebivel, b: ParcelaRecebivel): number {
  if (a.vencimento !== b.vencimento) return a.vencimento < b.vencimento ? -1 : 1;
  const na = a.numero ?? 0;
  const nb = b.numero ?? 0;
  if (na !== nb) return na - nb;
  return a.parcelaFinanceiraId < b.parcelaFinanceiraId
    ? -1
    : a.parcelaFinanceiraId > b.parcelaFinanceiraId
      ? 1
      : 0;
}

/**
 * Aloca o recebimento nas parcelas (veja o cabeçalho do arquivo). `hoje` é o dia do recebimento no fuso da loja;
 * parcelas com saldo zero ou negativo ficam de fora. Devolve as linhas do `parcelas jsonb` (só as que recebem algo) e
 * os totais, ou a recusa com o código e a mensagem do caixa.
 */
export function alocarRecebimento(
  parcelas: readonly ParcelaRecebivel[],
  pedido: PedidoRecebimento,
  hoje: string,
  chaves: ChavesJurosMulta,
): ResultadoAlocacao {
  const abertas = parcelas.filter((p) => dec(p.saldo).gt(0));
  let ordem: ParcelaRecebivel[];
  if ('selecionadas' in pedido) {
    const porId = new Map(abertas.map((p) => [p.parcelaFinanceiraId.toLowerCase(), p]));
    const vistos = new Set<string>();
    ordem = [];
    for (const id of pedido.selecionadas) {
      const chave = id.toLowerCase();
      if (vistos.has(chave)) {
        return {
          ok: false,
          codigo: 'parcela_repetida',
          mensagem: 'Parcela selecionada duas vezes',
          devido: null,
        };
      }
      vistos.add(chave);
      const p = porId.get(chave);
      if (!p) {
        return {
          ok: false,
          codigo: 'parcela_desconhecida',
          mensagem: 'Parcela selecionada não está em aberto',
          devido: null,
        };
      }
      ordem.push(p);
    }
  } else {
    ordem = [...abertas].sort(ordemFifo);
  }
  if (ordem.length === 0) {
    return { ok: false, codigo: 'sem_parcelas', mensagem: 'Nenhuma parcela em aberto', devido: null };
  }

  const devidos = ordem.map((p) => devidoDaParcela(p, hoje, chaves));
  const devido = totalDevido(devidos);
  const informado = pedido.valor === undefined ? null : dec(pedido.valor);
  if (informado !== null && (!informado.gt(0) || informado.decimalPlaces() > 2)) {
    return {
      ok: false,
      codigo: 'valor_invalido',
      mensagem: 'Informe um valor maior que zero, com até 2 casas',
      devido: decTexto(devido, 2),
    };
  }
  if (informado !== null && informado.gt(devido)) {
    return {
      ok: false,
      codigo: 'valor_acima_do_devido',
      mensagem: `Valor acima do saldo devedor ${reais(devido)}`,
      devido: decTexto(devido, 2),
    };
  }

  let restante = informado ?? devido;
  const linhas: ParcelaAlocada[] = [];
  let somaPrincipal = dec(0);
  let somaJuros = dec(0);
  let somaMulta = dec(0);
  for (const d of devidos) {
    if (restante.lte(0)) break;
    const juros = Dec.min(d.juros, restante);
    restante = restante.minus(juros);
    const multa = Dec.min(d.multa, restante);
    restante = restante.minus(multa);
    const principal = Dec.min(d.saldo, restante);
    restante = restante.minus(principal);
    linhas.push({
      parcela_financeira_id: d.parcela.parcelaFinanceiraId,
      valor_principal: decTexto(principal, 2),
      juros: decTexto(juros, 2),
      multa: decTexto(multa, 2),
    });
    somaPrincipal = somaPrincipal.plus(principal);
    somaJuros = somaJuros.plus(juros);
    somaMulta = somaMulta.plus(multa);
  }
  return {
    ok: true,
    parcelas: linhas,
    valorTotal: decTexto(somaPrincipal.plus(somaJuros).plus(somaMulta), 2),
    valorPrincipal: decTexto(somaPrincipal, 2),
    valorJuros: decTexto(somaJuros, 2),
    valorMulta: decTexto(somaMulta, 2),
    devido: decTexto(devido, 2),
  };
}
