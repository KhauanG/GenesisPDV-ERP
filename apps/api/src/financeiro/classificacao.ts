/**
 * Onde cada parte do dinheiro de uma baixa cai no plano de contas (Fase 4, F4-B3; plano da Fase 4 › Padrões,
 * "Classificação para a DRE da Fase 5"; D145; README da API › decisão 310): a regra fixa que a DRE da Fase 5 lê. O
 * movimento da conta corrente leva o plano da conta (o principal), e a baixa guarda juros, multa e desconto em colunas
 * próprias; aqui se diz para onde vai cada uma:
 *
 * - **principal** (o `valor_abatido`, o que saiu do saldo): o plano da conta;
 * - **juros** e **multa**: `juros_recebidos` (receber) ou `juros_pagos` (pagar);
 * - **desconto** da baixa: `descontos_concedidos` (receber, despesa) ou `descontos_obtidos` (pagar, receita), as subcontas
 *   que o seed acrescenta no F4-B4.
 *
 * A soma das partes, com o desconto negativo, é o `valor_pago` (o dinheiro do movimento): `abatido + juros + multa −
 * desconto`. A baixa de estorno tem tudo negativo e dá as mesmas partes com o sinal trocado.
 *
 * A **taxa do cartão** fica na parcela, não na baixa: a parcela a receber da adquirente nasce com o `valor` bruto e o
 * `desconto` igual à taxa (o `valor_liquido` é o líquido previsto), então o principal da baixa já é o líquido.
 * `classificacaoDescontoParcela` diz onde cai esse desconto: `taxas_cartao` na parcela de cartão ou de vale-alimentação e
 * refeição (o `tipo_forma` da forma da parcela, ou da conta; a taxa do emissor do vale é como a da adquirente, F4-B15) das
 * contas da venda e do recebimento de crediário; nas outras, o desconto da parcela é um desconto como o da baixa.
 * Pura: sem banco (a DRE resolve a `chave_sistema` no plano dela).
 */
import { dec, decTexto, type TipoContaFinanceira, type Valor } from '@genesis/shared';

/** As subcontas de sistema (`planos_contas.chave_sistema`) que a classificação usa. */
export type ChaveClassificacao =
  'juros_recebidos' | 'juros_pagos' | 'descontos_concedidos' | 'descontos_obtidos' | 'taxas_cartao';

/** O plano de uma parte: o da conta ou uma subconta de sistema. */
export type PlanoParte = { planoContasId: string } | { chaveSistema: ChaveClassificacao };

export interface ParteClassificada {
  parte: 'principal' | 'juros' | 'multa' | 'desconto' | 'taxa';
  /** Com o sinal do efeito no dinheiro: o desconto e a taxa entram negativos; no estorno, tudo troca de sinal. */
  valor: string;
  plano: PlanoParte;
}

/** O que a classificação lê da baixa (MD 3.9.6). */
export interface BaixaClassificada {
  valorPago: Valor;
  juros: Valor;
  multa: Valor;
  desconto: Valor;
}

/** O que a classificação lê da conta (MD 3.9.4). */
export interface ContaClassificada {
  tipo: TipoContaFinanceira;
  origem: string;
  planoContasId: string;
}

/** As origens em que o desconto da parcela do cartão é a taxa da adquirente (a venda e o recebimento de crediário). */
const ORIGENS_COM_TAXA_ADQUIRENTE = new Set(['venda', 'recebimento_crediario']);
/**
 * Os `formas_pagamento.tipo_forma` em que a parcela a receber nasce com a taxa da adquirente ou do emissor no `desconto`:
 * o cartão e o vale-alimentação e refeição (o emissor do vale cobra a taxa como a adquirente; F4-B15, README da API ›
 * decisão 322). O gerador do financeiro da venda usa o mesmo conjunto.
 */
export const TIPOS_FORMA_COM_TAXA_ADQUIRENTE: ReadonlySet<string> = new Set([
  'cartao_credito',
  'cartao_debito',
  'vale_alimentacao',
  'vale_refeicao',
]);

const chaveJuros = (tipo: TipoContaFinanceira): ChaveClassificacao =>
  tipo === 'receber' ? 'juros_recebidos' : 'juros_pagos';
const chaveDesconto = (tipo: TipoContaFinanceira): ChaveClassificacao =>
  tipo === 'receber' ? 'descontos_concedidos' : 'descontos_obtidos';

/**
 * As partes de uma baixa (ou de um estorno), na ordem principal, juros, multa e desconto; a parte zero não aparece. A
 * soma é sempre o `valor_pago`.
 */
export function classificacaoBaixa(baixa: BaixaClassificada, conta: ContaClassificada): ParteClassificada[] {
  const juros = dec(baixa.juros);
  const multa = dec(baixa.multa);
  const desconto = dec(baixa.desconto);
  const principal = dec(baixa.valorPago).minus(juros).minus(multa).plus(desconto);
  const partes: ParteClassificada[] = [
    { parte: 'principal', valor: decTexto(principal, 2), plano: { planoContasId: conta.planoContasId } },
    { parte: 'juros', valor: decTexto(juros, 2), plano: { chaveSistema: chaveJuros(conta.tipo) } },
    { parte: 'multa', valor: decTexto(multa, 2), plano: { chaveSistema: chaveJuros(conta.tipo) } },
    {
      parte: 'desconto',
      valor: decTexto(desconto.neg(), 2),
      plano: { chaveSistema: chaveDesconto(conta.tipo) },
    },
  ];
  return partes.filter((p) => !dec(p.valor).isZero());
}

/**
 * Onde cai o `desconto` gravado na **parcela** (não na baixa): a taxa da adquirente ou do emissor (`taxas_cartao`) na
 * parcela de cartão ou de vale-alimentação e refeição da conta da venda ou do recebimento de crediário (`tipoForma`: o da
 * forma da parcela, senão o da conta); senão, o desconto concedido ou obtido. Negativo (sai do valor
 * bruto); zero não dá parte. O acréscimo da parcela é parte do valor do documento e fica no plano da conta.
 */
export function classificacaoDescontoParcela(
  parcela: { desconto: Valor; tipoForma: string | null },
  conta: ContaClassificada,
): ParteClassificada | null {
  const desconto = dec(parcela.desconto);
  if (desconto.isZero()) return null;
  const taxa =
    conta.tipo === 'receber' &&
    ORIGENS_COM_TAXA_ADQUIRENTE.has(conta.origem) &&
    parcela.tipoForma !== null &&
    TIPOS_FORMA_COM_TAXA_ADQUIRENTE.has(parcela.tipoForma);
  return taxa
    ? { parte: 'taxa', valor: decTexto(desconto.neg(), 2), plano: { chaveSistema: 'taxas_cartao' } }
    : {
        parte: 'desconto',
        valor: decTexto(desconto.neg(), 2),
        plano: { chaveSistema: chaveDesconto(conta.tipo) },
      };
}
