/**
 * A baixa pelo ERP (Fase 4, F4-B8; ERP 14.4; MD 3.9.6; README da API › decisão 315): o que as rotas de baixa devolvem
 * e o que o modal Baixar, o Estornar e o recibo leem. Os corpos (`baixaParcelaSchema`, `baixaLoteSchema`,
 * `compensacaoSchema`, `estornoBaixaSchema`) ficam em `contratos.ts`, ao lado das regras do dinheiro; as contas de
 * dinheiro (`jurosMulta`, `limitarJurosMulta`, `maximoValorPago`), em `juros.ts`. Dinheiro em texto decimal (ADR-05).
 */
import { formatarCpfCnpj } from '../pessoas.js';
import { reaisTemplate, type ValoresTemplate } from '../templates.js';
import type { OrigemBaixaFinanceira, SituacaoParcelaFinanceira, TipoContaFinanceira } from './contratos.js';

/** ERP 14.4 (a coluna Origem das baixas da parcela). */
export const ROTULOS_ORIGEM_BAIXA: Record<OrigemBaixaFinanceira, string> = {
  manual: 'Baixa',
  lote: 'Quitar selecionadas',
  venda: 'Venda',
  fechamento: 'Fechamento do caixa',
  crediario_caixa: 'Recebimento no caixa',
  compensacao: 'Compensação com crédito',
  importacao: 'Importação',
};

/** Uma conta corrente que a baixa aceita (ativa, visível ao usuário); a tela oferece as da loja da conta e as sem loja. */
export interface ContaCorrenteBaixa {
  id: string;
  descricao: string;
  /** `null` = da empresa (sem loja): vale para a conta de qualquer loja. */
  lojaId: string | null;
}

export interface FormaBaixa {
  id: string;
  descricao: string;
}

/** `GET /contas-*\/opcoes-baixa`: as contas correntes e as formas do modal (a uma e a em lote). */
export interface OpcoesBaixa {
  contasCorrentes: ContaCorrenteBaixa[];
  formas: FormaBaixa[];
}

/**
 * A conta corrente aceita na baixa da conta de uma loja (F4-B8): a da mesma loja ou a da empresa (sem loja). O dinheiro
 * da Loja Centro não entra no caixa da Loja Bairro (o extrato e o saldo de cada loja fechariam errados).
 */
export function contaCorrenteValeNaLoja(contaCorrente: { lojaId: string | null }, lojaId: string): boolean {
  return contaCorrente.lojaId === null || contaCorrente.lojaId === lojaId;
}

/** Um crédito do cliente em aberto (a conta a pagar `credito_cliente` da mesma pessoa), para a compensação. */
export interface CreditoClienteAberto {
  parcelaId: string;
  contaId: string;
  contaCodigo: number;
  descricao: string;
  numero: number;
  quantidadeParcelas: number;
  saldo: string;
  lojaId: string;
  lojaNome: string;
  versao: number;
}

/**
 * `GET /contas-*\/parcelas/:id/sugestao-baixa?data=`: o que o modal Baixar mostra antes de gravar (ERP 14.4): a parcela,
 * o saldo, os juros e a multa sugeridos para a data (no receber, `financeiro.juros_mes_pct` e `multa_pct` da loja; no
 * pagar, zero), o valor que quita sem desconto e os padrões da conta corrente (a prevista na conta, senão a "Caixa –
 * loja" da loja) e da forma (a da parcela, senão a da conta).
 */
export interface SugestaoBaixaParcela {
  parcelaId: string;
  contaId: string;
  contaCodigo: number;
  tipo: TipoContaFinanceira;
  descricao: string;
  pessoaId: string | null;
  pessoaNome: string | null;
  lojaId: string;
  numero: number;
  quantidadeParcelas: number;
  vencimento: string;
  valorLiquido: string;
  valorPago: string;
  saldo: string;
  situacao: SituacaoParcelaFinanceira;
  versao: number;
  dataPagamento: string;
  juros: string;
  multa: string;
  diasJuros: number;
  /** `maximoValorPago(saldo, juros, multa, 0)`: o padrão do Valor pago. */
  valorQuitacao: string;
  contaCorrentePadraoId: string | null;
  formaPagamentoPadraoId: string | null;
  /** No receber, os créditos em aberto da pessoa (a compensação; só para quem baixa também no pagar). */
  creditos: CreditoClienteAberto[];
}

/** Uma baixa da parcela no detalhe da conta (o histórico do formulário; o Estornar e o Imprimir recibo partem dela). */
export interface BaixaParcelaDetalhe {
  id: string;
  dataPagamento: string;
  valorPago: string;
  juros: string;
  multa: string;
  desconto: string;
  valorAbatido: string;
  contaCorrenteId: string | null;
  contaCorrenteDescricao: string | null;
  formaPagamentoId: string | null;
  formaPagamentoDescricao: string | null;
  origem: OrigemBaixaFinanceira;
  observacao: string | null;
  /** A baixa de estorno (os valores negativos) aponta a original. */
  estornoDeId: string | null;
  estornada: boolean;
  estornadaEm: string | null;
  motivoEstorno: string | null;
  /** A baixa automática da integração não se estorna pela tela (422 `ORIGEM_AUTOMATICA`). */
  automatica: boolean;
  criadoEm: string;
  usuarioNome: string | null;
}

/** A resposta de uma baixa gravada (a uma, cada uma do lote, cada lado da compensação). */
export interface BaixaGravadaResposta {
  baixaId: string;
  parcelaId: string;
  contaId: string;
  valorPago: string;
  juros: string;
  multa: string;
  desconto: string;
  valorAbatido: string;
  situacao: SituacaoParcelaFinanceira;
  saldo: string;
}

/** `POST /contas-*\/baixar-lote` (**Quitar selecionadas**): uma baixa por parcela, na ordem do pedido. */
export interface LoteBaixadoResposta {
  baixas: BaixaGravadaResposta[];
  /** Σ valor pago (o saldo de cada parcela). */
  total: string;
}

/** `POST /contas-receber/parcelas/:id/compensar`: a baixa da parcela e a do crédito do cliente. */
export interface CompensacaoResposta {
  baixa: BaixaGravadaResposta;
  baixaCredito: BaixaGravadaResposta;
}

/** `POST /contas-*\/baixas/:id/estornar`: as baixas de estorno (a compensação estorna as duas) e a parcela da rota. */
export interface EstornoResposta {
  estornoId: string;
  parcelaId: string;
  situacao: SituacaoParcelaFinanceira;
  saldo: string;
  /** As originais estornadas nesta operação (uma; duas na compensação). */
  baixasEstornadas: string[];
}

/** `GET /contas-*\/baixas/:id/recibo`: os dados do recibo da baixa (o template `recibo_receber`/`recibo_pagar`). */
export interface ReciboBaixa {
  baixaId: string;
  tipo: TipoContaFinanceira;
  lojaId: string;
  pessoaNome: string | null;
  /** Só os dígitos (sai formatado no recibo). */
  pessoaDocumento: string | null;
  contaCodigo: number;
  contaDescricao: string;
  parcelaNumero: number;
  quantidadeParcelas: number;
  vencimento: string;
  /** O valor líquido da parcela. */
  valorParcela: string;
  /** O saldo da parcela logo depois desta baixa (as baixas e os estornos gravados até ela). */
  saldoRestante: string;
  dataPagamento: string;
  valorPago: string;
  juros: string;
  multa: string;
  desconto: string;
  formaDescricao: string | null;
  contaCorrenteDescricao: string | null;
  /** A baixa já foi estornada: o recibo sai marcado. */
  estornada: boolean;
}

const dataBr = (d: string) => d.slice(0, 10).split('-').reverse().join('/');

/**
 * Os valores do recibo para o `recibo_receber` e o `recibo_pagar` (o catálogo `FINANCEIRO` do `templates.ts`): a pessoa,
 * a conta, a parcela ("1/3", o vencimento, o valor e o saldo depois da baixa) e a baixa (valor, data, juros, multa,
 * desconto, forma e conta corrente), formatados em `R$` e `dd/mm/aaaa`. A empresa e a loja vêm de `valoresBase` (o
 * `GET /templates-documentos/padrao`). O recibo da baixa estornada leva "(ESTORNADA)" na descrição da conta.
 */
export function valoresDoRecibo(
  r: ReciboBaixa,
  valoresBase: ValoresTemplate['valores'] = {},
): ValoresTemplate {
  return {
    valores: {
      ...valoresBase,
      'pessoa.nome': r.pessoaNome,
      'pessoa.documento': r.pessoaDocumento ? formatarCpfCnpj(r.pessoaDocumento) : null,
      'conta.descricao': r.estornada ? `${r.contaDescricao} (ESTORNADA)` : r.contaDescricao,
      'parcela.numero': `${r.parcelaNumero}/${r.quantidadeParcelas}`,
      'parcela.vencimento': dataBr(r.vencimento),
      'parcela.valor': reaisTemplate(r.valorParcela),
      'parcela.saldo_restante': reaisTemplate(r.saldoRestante),
      'baixa.valor': reaisTemplate(r.valorPago),
      'baixa.data': dataBr(r.dataPagamento),
      'baixa.juros': reaisTemplate(r.juros),
      'baixa.multa': reaisTemplate(r.multa),
      'baixa.desconto': reaisTemplate(r.desconto),
      'baixa.forma': r.formaDescricao,
      'baixa.conta_corrente': r.contaCorrenteDescricao,
    },
  };
}
