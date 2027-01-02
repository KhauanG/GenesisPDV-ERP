/**
 * O estorno da venda cancelada: o **gerador puro** (Fase 4, F4-B17; ERP 14.10; SYNC 10.4; PDV 13.3; D113, D115, D248;
 * plano da Fase 4 › F4-B17 e Padrões; README da API › decisão 325). Recebe a venda, os pagamentos com o efeito de cada
 * um (o `estorno` do caixa ou a forma de devolução do ERP), as contas que a venda gerou (as parcelas com as baixas
 * válidas) e o contexto, e devolve as operações **esperadas** para o núcleo (F4-B3): as baixas a estornar, as contas a
 * cancelar e os documentos novos (`estorno_venda`, `devolucao`) já quitados. Não lê nem grava o banco: o handler do
 * `venda.cancelada`, o cancelamento pelo ERP e o reprocessamento retroativo (F4-B19) chamam o mesmo gerador.
 *
 * O financeiro segue o dinheiro, como a gaveta (PDV 21.2): o que voltou ao cliente sai de onde saiu, e o que ficou fica.
 * - **Desfeito** (`dinheiro_devolvido`, o estorno no meio original `tef_*`, `pos_*`, `pix_*`, inclusive os pendentes, e o
 *   `credito_cancelado` da forma não quitada): as contas a receber do pagamento (a principal e a da gorjeta) têm cada
 *   baixa válida estornada (um estorno integral por baixa, `estorno_de_id` único; o núcleo grava o movimento inverso) e
 *   as parcelas canceladas; o crédito da pessoa é recalculado pelo núcleo. O pagamento **quitado da venda consolidada**
 *   (`por_sessao`, sem conta própria) vira o documento `estorno_venda` da venda × forma (`origem_item` = a forma), uma
 *   conta a pagar quitada na "Caixa – loja" (o dinheiro) ou na conta corrente da forma, em "Devoluções de vendas", pelo
 *   **recebido** (o `valor` mais o troco da forma quitada, o que entrou na conta dela, D312), sem tocar na conta da
 *   sessão; a gorjeta volta do passivo "Gorjetas a repassar" (`<forma>:gorjeta`).
 * - **O troco dado em dinheiro por outra forma** (o vale de papel ou o cheque com "Dá troco") **não volta**: saiu da
 *   gaveta e não voltou, como o caixa conta (PDV 21.2: a venda cancelada continua descontando o troco, e a linha
 *   `estorno_venda` vai pelo aplicado, sem ele). A conta a pagar `<pagamento>:troco` da `por_venda` fica, e a consolidada
 *   não lança nada pelo troco.
 * - **Devolvido em dinheiro** (O22, `devolvido_em_dinheiro` numa forma que não é o dinheiro): a conta da forma fica (a
 *   adquirente ou o PSP ainda paga), e o dinheiro que saiu da gaveta é o `estorno_venda` `<forma>:gaveta`, uma saída da
 *   "Caixa – loja" em "Devoluções de vendas" (F4-Q9).
 * - **Mantido** (`dinheiro_nao_devolvido`, o cancelamento técnico, e o `credito_cancelado` de forma quitada): o dinheiro
 *   ou o documento ficou na gaveta, então nada se desfaz (a venda cancelada continua somando na sessão, PDV 21.2).
 * - **Nada**: o pagamento `transferido` ("Cancelar e refazer": a conta passou para a venda nova, F4-B15) ou refeito por
 *   outra venda (`pagamentosTransferidos`, as duas ordens de chegada), o vale (`vale_restituido`: o saldo volta ao vale,
 *   F4-Q9) e a baixa interna (`consumo_interno`: nenhum cliente pagou e a conta da sessão nunca a incluiu, D236; a
 *   despesa se desfaz pelas contas `baixa_interna`).
 * - **Sem original** (Padrões, "Estorno sem original"): o pagamento sem conta (a venda de antes da integração; na
 *   consolidada, a sessão fechada sem conta da sessão nem `FINANCEIRO_PENDENTE` dela) não estorna nada, sem erro; o
 *   retroativo gera os dois juntos. A sessão fechada com o financeiro pendente **vai ter** a conta (a aplicação seguinte
 *   consolida também a venda cancelada), então o estorno sai agora; a venda com o `FINANCEIRO_PENDENTE` dela aberto e
 *   sem a conta deixa o estorno que depende da conta pendente (`original_pendente`), para não se perder em silêncio.
 * - **Cancelamento pelo ERP** (a sessão já fechou, ou a venda do ERP; também o retroativo dele, com ou sem a forma de
 *   devolução gravada): o que o cliente pagou e levou de volta sai da conta da forma de devolução, no `estorno_venda`
 *   `<forma>` em "Devoluções de vendas" (o `dinheiro_cofre` da conta escolhida no modal, por padrão a de destino da
 *   sangria da loja, senão a "Caixa – loja"; o `estorno_pix` da conta do PIX da loja; o `estorno_cartao`, no pagamento
 *   quitado, da conta da própria forma), e a conta quitada da venda fica (o dinheiro entrou de verdade na "Caixa – loja"
 *   e foi ao cofre; estornar a baixa o tiraria de onde ele já não está). O cartão com `estorno_cartao`: as parcelas em
 *   aberto das contas a receber canceladas e as já pagas pela adquirente numa conta a pagar (`devolucao`, sem pessoa,
 *   com a conta corrente da adquirente prevista, `cancelamento:<conta da venda>`, a da gorjeta em "Gorjetas a
 *   repassar"), que a adquirente desconta; com outra forma de devolução o cartão fica, como o O22. A forma de crédito (a
 *   prazo, crédito do funcionário, boleto) é desfeita: o cancelamento não devolve nada dela. O `vale` não lança (o vale
 *   novo carrega o valor, F4-Q9).
 * - **O crédito já recebido** (a parcela a prazo, do crédito do funcionário ou do boleto com baixa válida: o cliente
 *   pagou por outro caminho, no ERP ou no caixa): pendente (`credito_recebido`), sem estornar o recebimento sozinho (o
 *   cancelamento não devolve esse dinheiro): quem confere estorna a baixa no financeiro, se o valor voltou ao cliente, e
 *   lança o estorno de novo (no ERP, o 422 pede isso antes de cancelar). A baixa do recebimento de crediário no caixa
 *   (`crediario_caixa`, F4-B25) o financeiro não estorna (`ORIGEM_AUTOMATICA`): com a sessão do recebimento ainda
 *   aberta, a mensagem manda cancelar o recebimento no caixa (F4-B25b).
 * - **O crédito pago no caixa com a sessão do recebimento fechada** (o portão do F4-B29; D315, padrão (A) até a
 *   confirmação do dono; README da API › decisão 339): quando **todas** as baixas válidas das parcelas pagas do
 *   pagamento são do recebimento de crediário no caixa e a sessão de cada recebimento já fechou (o caixa não cancela
 *   mais o recebimento), o valor que o cliente já pagou **vira crédito do cliente**, em vez da pendência: cada baixa é
 *   estornada (o núcleo tira o dinheiro da conta corrente da baixa), o dinheiro volta à mesma conta corrente numa conta a
 *   receber já quitada no plano "Créditos de clientes" (`recebimento_crediario`, do recebimento, `<baixa>:credito`; o
 *   cartão fica na conta da adquirente, sem ela) e a conta a pagar do crédito do cliente (`credito_cliente`, do
 *   recebimento, `venda:<baixa>`, com a pessoa da conta) guarda o valor, que a compensação abate depois (F4-B8); as
 *   contas do pagamento se cancelam como no desfeito. A baixa do escritório misturada mantém a pendência.
 * - **Baixa interna** (D236): a despesa tem a baixa (sem dinheiro) estornada e a parcela cancelada.
 */
import { dec, decTexto, type Dec, type FormaDevolucaoCancelamento } from '@genesis/shared';
import type { NovaBaixa } from '../baixas.js';
import { agruparEm } from '../../comum/colecoes.js';
import { cortar } from '../comum.js';
import type { NovaConta } from '../lancamentos.js';
import {
  SUFIXO_ORIGEM_GORJETA,
  SUFIXO_ORIGEM_TROCO,
  type ConsolidacaoVendasQuitadas,
  type ContaCorrenteDoFinanceiro,
  type FormaDoFinanceiro,
  type MotivoPendenciaVenda,
  type PendenciaVenda,
  type PlanoDoFinanceiro,
} from './venda.js';

/** A venda cancelada como o gerador a lê. */
export interface VendaDoEstorno {
  id: string;
  numeroExibicao: string;
  lojaId: string;
}

/** O pagamento da venda cancelada (os snapshots de `pagamentos_venda`) e o que o caixa fez com ele. */
export interface PagamentoDoEstorno {
  id: string;
  formaPagamentoId: string;
  descricaoForma: string;
  /** O `tipo_forma` do snapshot. */
  tipoForma: string;
  /** O aplicado à venda, sem o troco. */
  valor: string;
  troco: string;
  valorTaxaServico: string;
  lancaQuitada: boolean;
  /**
   * O `estorno` do `venda.cancelada` (só do payload e da auditoria do cancelamento, SYNC 9.9); `null` no cancelamento
   * pelo ERP e no retroativo sem o registro (o caixa desconhecido desfaz, como o estorno no meio original).
   */
  estorno: string | null;
  /** O pagamento em vale de um vale já cancelado (F3-B50): no ERP entra na devolução, como o dinheiro. */
  valeCancelado: boolean;
}

/** Uma parcela viva de uma conta da venda, com as baixas válidas (nem estornadas nem de estorno). */
export interface ParcelaDoEstorno {
  id: string;
  situacao: string;
  valor: string;
  baixasValidas: readonly string[];
  /**
   * As baixas válidas gravadas pelo recebimento de crediário no caixa (origem `crediario_caixa`, F4-B25), um
   * subconjunto de `baixasValidas`: o ERP não as estorna (`ORIGEM_AUTOMATICA`); só o cancelamento do recebimento no
   * caixa as desfaz (F4-B25b). Ausente = nenhuma.
   */
  baixasDoCaixa?: readonly string[];
  /**
   * As baixas do caixa (um subconjunto de `baixasDoCaixa`) cujo recebimento está com a sessão **fechada** (o caixa não o
   * cancela mais): o portão do F4-B29 (D315) as converte em crédito do cliente. Ausente = nenhuma.
   */
  baixasDoCaixaFechadas?: readonly BaixaDoCaixaFechada[];
}

/** Uma baixa do recebimento de crediário no caixa com a sessão do recebimento fechada (o portão do F4-B29, D315). */
export interface BaixaDoCaixaFechada {
  id: string;
  recebimentoId: string;
  valorPago: string;
  /** A conta corrente em que o dinheiro entrou (a "Caixa – loja", a do PIX); `null` no cartão (a dívida foi à adquirente). */
  contaCorrenteId: string | null;
  formaPagamentoId: string | null;
}

/** Uma conta que a venda gerou (`origem` `venda` pelo pagamento, ou a `baixa_interna` da venda). */
export interface ContaDoEstorno {
  id: string;
  codigo: number;
  origem: string;
  /** `<pagamento>`, `<pagamento>:gorjeta` ou `<pagamento>:troco` (a conta a pagar do troco da `por_venda`). */
  origemItem: string;
  /** `receber` (a principal e a gorjeta) ou `pagar` (o troco de outra forma e a despesa da baixa interna). */
  tipo: string;
  /** O pagamento desta venda que a conta cobra (pelas parcelas); `null` na baixa interna. */
  pagamentoVendaId: string | null;
  contaCorrentePrevistaId: string | null;
  /** A pessoa canônica da conta (a do crédito a prazo; o crédito do cliente do portão do F4-B29 vai para ela). */
  pessoaId?: string | null;
  parcelas: readonly ParcelaDoEstorno[];
}

/** A forma de devolução do cancelamento pelo ERP e a conta de onde o dinheiro sai (`null` = a loja não tem). */
export interface DevolucaoDoErp {
  forma: FormaDevolucaoCancelamento;
  /**
   * A do `dinheiro_cofre` (a escolhida no modal; por padrão a de destino da sangria, senão a "Caixa – loja") ou a do
   * PIX da loja no `estorno_pix`.
   */
  conta: ContaCorrenteDoFinanceiro | null;
}

export interface ContextoEstornoVenda {
  consolidacao: ConsolidacaoVendasQuitadas;
  /**
   * Na consolidada: a sessão da venda tem (ou vai ter) a conta da sessão: aberta, fechada com conta, ou fechada com o
   * `FINANCEIRO_PENDENTE` dela aberto (a aplicação seguinte consolida também a venda cancelada). A fechada sem conta e
   * sem pendência (antes da integração) não tem o que estornar: o retroativo gera os dois juntos.
   */
  sessaoComFinanceiro: boolean;
  /**
   * A venda tem o `FINANCEIRO_PENDENTE` dela aberto (o original não foi lançado por pendência): o estorno que depende da
   * conta que falta fica pendente, em vez de "sem original".
   */
  vendaComFinanceiroPendente: boolean;
  caixaLoja: ContaCorrenteDoFinanceiro | null;
  /** O plano "Devoluções de vendas" (`devolucoes_vendas`, 1.01.004). */
  planoDevolucoes: PlanoDoFinanceiro | null;
  planoGorjetas: PlanoDoFinanceiro | null;
  /** O plano "Créditos de clientes" (`creditos_clientes`): o portão do F4-B29 (D315). Ausente = não lido (nulo). */
  planoCreditos?: PlanoDoFinanceiro | null;
  /** Os pagamentos desta venda que outra venda refez (os ids em minúsculas; `lerContexto` do `aplicar.ts`). */
  pagamentosTransferidos: ReadonlySet<string>;
  /**
   * O cancelamento pelo ERP (e o retroativo dele): as regras do ERP, com ou sem a forma de devolução (a baixa interna, a
   * venda só com vale ou só a prazo não pedem forma). Falso no do caixa (o efeito vem do `estorno` de cada pagamento).
   */
  erp: boolean;
  /** A forma de devolução do ERP; `null` no caixa e no ERP sem valor a devolver. */
  devolucao: DevolucaoDoErp | null;
  /** A data do estorno (`aaaa-mm-dd`): o dia operacional da sessão do cancelamento no caixa, ou hoje na loja. */
  dia: string;
}

/** Uma operação do núcleo, na ordem: os estornos de baixa, os cancelamentos, os documentos novos. */
export type OperacaoEstorno =
  | { tipo: 'estornar_baixa'; contaId: string; baixaId: string }
  /** `parcelaIds` nulo = a conta inteira (`cancelarConta`); senão, só estas (`cancelarParcela`). */
  | { tipo: 'cancelar'; contaId: string; parcelaIds: readonly string[] | null }
  | { tipo: 'conta'; conta: NovaConta; baixa: NovaBaixa | null };

export type TipoAnotacaoEstorno =
  | 'transferido'
  | 'vale'
  | 'baixa_interna'
  | 'mantido'
  | 'devolvido_em_dinheiro'
  | 'troco_fica'
  | 'sem_original'
  | 'renegociada'
  | 'devolucao_em_vale'
  | 'credito_do_cliente';

export interface AnotacaoEstorno {
  tipo: TipoAnotacaoEstorno;
  pagamentoVendaId: string | null;
  mensagem: string;
}

export type MotivoPendenciaEstorno =
  | MotivoPendenciaVenda
  | 'plano_devolucoes_ausente'
  | 'plano_creditos_ausente'
  | 'credito_recebido'
  | 'original_pendente';

export interface PendenciaEstorno extends Omit<PendenciaVenda, 'motivo'> {
  motivo: MotivoPendenciaEstorno;
}

export type EstornoDaVenda =
  | { situacao: 'gerado'; operacoes: OperacaoEstorno[]; anotacoes: AnotacaoEstorno[] }
  | { situacao: 'pendente'; pendencias: PendenciaEstorno[]; anotacoes: AnotacaoEstorno[] };

/** Os sufixos do `origem_item` do `estorno_venda` (a forma sozinha é o recebido da forma quitada). */
export const SUFIXO_ESTORNO_GAVETA = ':gaveta';
export const SUFIXO_ESTORNO_GORJETA = ':gorjeta';
/**
 * O prefixo do `origem_item` da conta a pagar à adquirente do cartão já pago (`devolucao`, cancelamento pelo ERP): com
 * o id da conta da venda que a adquirente pagou (`cancelamento:<conta da venda>`).
 */
export const PREFIXO_DEVOLUCAO_CARTAO = 'cancelamento:';
/**
 * O portão do F4-B29 (D315): o sufixo do `origem_item` da conta a receber quitada do dinheiro que volta à conta corrente
 * (`<baixa>:credito`) e o prefixo do da conta do crédito do cliente (`venda:<baixa>`), as duas do recebimento.
 */
export const SUFIXO_CREDITO_DA_VENDA = ':credito';
export const PREFIXO_CREDITO_DA_VENDA = 'venda:';

/** Os estornos do caixa que deixam o pagamento como estava (o dinheiro ou o documento ficou na gaveta). */
const ESTORNOS_MANTIDOS: readonly string[] = ['dinheiro_nao_devolvido'];
const FORMAS_CARTAO: readonly string[] = [
  'cartao_credito',
  'cartao_debito',
  'vale_alimentacao',
  'vale_refeicao',
];

const minusculo = (v: string) => v.toLowerCase();
const d2 = (x: Dec) => decTexto(x, 2);
const ZERO = '0.00';
const competenciaDe = (dia: string) => `${dia.slice(0, 7)}-01`;
const SITUACOES_VIVAS = (s: string) => s !== 'cancelada' && s !== 'renegociada';
const ehTroco = (k: ContaDoEstorno) => k.origemItem.endsWith(SUFIXO_ORIGEM_TROCO);
const ehGorjeta = (k: ContaDoEstorno) => k.origemItem.endsWith(SUFIXO_ORIGEM_GORJETA);

function problemaPlano(plano: PlanoDoFinanceiro | null): 'plano_ausente' | 'plano_inativo' | null {
  if (!plano) return 'plano_ausente';
  return plano.ativo && plano.analitica ? null : 'plano_inativo';
}

const ehFormaDeCredito = (f: FormaDoFinanceiro | undefined) =>
  !!f && (f.aPrazo || f.creditoFuncionario || f.eBoleto);
const ehVale = (pg: PagamentoDoEstorno, forma: FormaDoFinanceiro | undefined) =>
  pg.tipoForma === 'vale' || forma?.tipoForma === 'vale';
const ehBaixaInterna = (pg: PagamentoDoEstorno, forma: FormaDoFinanceiro | undefined) =>
  pg.tipoForma === 'consumo_interno' || forma?.tipoForma === 'consumo_interno';

/** O efeito do cancelamento no pagamento (ver o cabeçalho). */
type Efeito = 'desfaz' | 'gaveta' | 'mantem' | 'devolve' | 'desfaz_cartao' | 'nada';

function efeitoDoPagamento(
  pg: PagamentoDoEstorno,
  forma: FormaDoFinanceiro | undefined,
  ctx: ContextoEstornoVenda,
): Efeito {
  if (pg.estorno === 'transferido' || ctx.pagamentosTransferidos.has(minusculo(pg.id))) return 'nada';
  // A baixa interna: nenhum cliente pagou e a sessão nunca a contou; a despesa se desfaz pela conta `baixa_interna`.
  if (ehBaixaInterna(pg, forma)) return 'nada';
  const vale = ehVale(pg, forma);
  if (!ctx.erp) {
    if (vale) return 'nada';
    if (pg.estorno && ESTORNOS_MANTIDOS.includes(pg.estorno)) return 'mantem';
    if (pg.estorno === 'devolvido_em_dinheiro') return 'gaveta';
    if (pg.estorno === 'credito_cancelado' && pg.lancaQuitada) return 'mantem';
    return 'desfaz';
  }
  // ERP: o vale volta ao vale (o do vale já cancelado entra na devolução); o crédito não se devolve.
  if (vale) return pg.valeCancelado ? 'devolve' : 'nada';
  if (ehFormaDeCredito(forma)) return 'desfaz';
  if (!pg.lancaQuitada && FORMAS_CARTAO.includes(pg.tipoForma) && ctx.devolucao?.forma === 'estorno_cartao')
    return 'desfaz_cartao';
  return 'devolve';
}

class Coleta {
  readonly pendencias: PendenciaEstorno[] = [];
  readonly anotacoes: AnotacaoEstorno[] = [];
  readonly baixas: OperacaoEstorno[] = [];
  readonly cancelamentos: OperacaoEstorno[] = [];
  readonly contas: OperacaoEstorno[] = [];

  pendente(motivo: MotivoPendenciaEstorno, mensagem: string, pg: PagamentoDoEstorno | null): void {
    this.pendencias.push({
      motivo,
      mensagem,
      pagamentoVendaId: pg ? minusculo(pg.id) : null,
      formaPagamentoId: pg ? minusculo(pg.formaPagamentoId) : null,
    });
  }

  anota(tipo: TipoAnotacaoEstorno, mensagem: string, pg: PagamentoDoEstorno | null = null): void {
    this.anotacoes.push({ tipo, pagamentoVendaId: pg ? minusculo(pg.id) : null, mensagem });
  }

  /** Confere o plano (existe, ativo e analítico); devolve se dá para lançar. */
  conferePlano(
    plano: PlanoDoFinanceiro | null,
    pg: PagamentoDoEstorno,
    planoAusente: MotivoPendenciaEstorno = 'plano_devolucoes_ausente',
  ): boolean {
    if (!problemaPlano(plano)) return true;
    this.pendente(
      planoAusente,
      planoAusente === 'plano_gorjeta_ausente'
        ? 'O plano "Gorjetas a repassar" não existe ou está inativo: a gorjeta devolvida não tem onde cair.'
        : planoAusente === 'plano_creditos_ausente'
          ? 'O plano "Créditos de clientes" (creditos_clientes) não existe, está inativo ou não é analítico: o valor ' +
            'já pago no caixa não tem onde virar crédito do cliente.'
          : 'O plano "Devoluções de vendas" não existe, está inativo ou não é analítico: o estorno não tem onde cair.',
      pg,
    );
    return false;
  }

  /** Confere a conta corrente (existe e ativa) e o plano; devolve se dá para lançar. */
  confere(
    conta: ContaCorrenteDoFinanceiro | null,
    plano: PlanoDoFinanceiro | null,
    pg: PagamentoDoEstorno,
    ondeSai: string,
    planoAusente: MotivoPendenciaEstorno = 'plano_devolucoes_ausente',
  ): boolean {
    const antes = this.pendencias.length;
    this.conferePlano(plano, pg, planoAusente);
    if (!conta) this.pendente('conta_corrente_ausente', `Não há ${ondeSai}.`, pg);
    else if (!conta.ativa) this.pendente('conta_corrente_inativa', `A ${ondeSai} está inativa.`, pg);
    return this.pendencias.length === antes;
  }

  resultado(): EstornoDaVenda {
    return this.pendencias.length
      ? { situacao: 'pendente', pendencias: this.pendencias, anotacoes: this.anotacoes }
      : {
          situacao: 'gerado',
          operacoes: [...this.baixas, ...this.cancelamentos, ...this.contas],
          anotacoes: this.anotacoes,
        };
  }
}

/** Um documento quitado de uma parcela (o `estorno_venda` ou a devolução), com a baixa na conta corrente dada. */
function documentoQuitado(
  venda: VendaDoEstorno,
  ctx: ContextoEstornoVenda,
  d: {
    tipo: 'pagar' | 'receber';
    origemItem: string;
    descricao: string;
    planoId: string;
    formaId: string;
    contaCorrenteId: string;
    valor: Dec;
  },
): OperacaoEstorno {
  const valor = d2(d.valor);
  return {
    tipo: 'conta',
    conta: {
      tipo: d.tipo,
      origem: 'estorno_venda',
      origemId: minusculo(venda.id),
      origemItem: d.origemItem,
      pessoaId: null,
      descricao: cortar(d.descricao, 150),
      documento: cortar(venda.numeroExibicao, 40),
      lojaId: minusculo(venda.lojaId),
      planoContasId: minusculo(d.planoId),
      dataLancamento: ctx.dia,
      competencia: competenciaDe(ctx.dia),
      formaPagamentoId: minusculo(d.formaId),
      contaCorrentePrevistaId: minusculo(d.contaCorrenteId),
      vendaId: minusculo(venda.id),
      parcelas: [{ vencimento: ctx.dia, valor, formaPagamentoId: minusculo(d.formaId) }],
    },
    baixa: {
      dataPagamento: ctx.dia,
      valorPago: valor,
      juros: ZERO,
      multa: ZERO,
      desconto: ZERO,
      contaCorrenteId: minusculo(d.contaCorrenteId),
      formaPagamentoId: minusculo(d.formaId),
      origem: 'venda',
    },
  };
}

/** Soma por forma (o `estorno_venda` é um por venda × forma: dois pagamentos da mesma forma dão um documento). */
interface SomaEstorno {
  pg: PagamentoDoEstorno;
  conta: ContaCorrenteDoFinanceiro | null;
  ondeSai: string;
  recebido: Dec;
  gorjeta: Dec;
  gaveta: Dec;
}

/**
 * Desfaz as contas do pagamento: as baixas válidas estornadas, as parcelas vivas canceladas. A conta a pagar do troco
 * (`<pagamento>:troco`) fica: o troco saiu da gaveta em dinheiro e não voltou (PDV 21.2).
 */
function desfazerContas(c: Coleta, contas: readonly ContaDoEstorno[], pg: PagamentoDoEstorno | null): void {
  for (const k of contas) {
    if (pg && ehTroco(k)) continue;
    const vivas = k.parcelas.filter((p) => SITUACOES_VIVAS(p.situacao));
    if (k.parcelas.some((p) => p.situacao === 'renegociada'))
      c.anota(
        'renegociada',
        `A conta ${k.codigo} tem parcela renegociada: a renegociação fica (desfaça-a no financeiro, se for o caso).`,
        pg,
      );
    for (const p of vivas)
      for (const b of p.baixasValidas) c.baixas.push({ tipo: 'estornar_baixa', contaId: k.id, baixaId: b });
    if (vivas.length) c.cancelamentos.push({ tipo: 'cancelar', contaId: k.id, parcelaIds: null });
  }
}

/**
 * O crédito (a prazo, crédito do funcionário, boleto) que o cliente já pagou em parte: as parcelas vivas com baixa
 * válida. O cancelamento não devolve esse dinheiro, então não se estorna sozinho (ver o cabeçalho).
 */
function creditoRecebido(contas: readonly ContaDoEstorno[]): {
  conta: number;
  valor: Dec;
  noCaixa: boolean;
  /** Todas as baixas válidas do pagamento são do caixa com a sessão do recebimento fechada: o portão (D315). */
  paraCredito: { conta: ContaDoEstorno; baixa: BaixaDoCaixaFechada }[] | null;
} | null {
  const pagasDe = (k: ContaDoEstorno) =>
    k.parcelas.filter((p) => SITUACOES_VIVAS(p.situacao) && p.baixasValidas.length > 0);
  const primeira = contas.find((k) => pagasDe(k).length > 0);
  if (!primeira) return null;
  const pagas = pagasDe(primeira);
  // O portão olha todas as contas do pagamento (a principal e a da gorjeta): uma baixa de fora dele mantém a pendência.
  const paraCredito: { conta: ContaDoEstorno; baixa: BaixaDoCaixaFechada }[] = [];
  let todasDoCaixaFechado = true;
  for (const k of contas)
    for (const p of pagasDe(k)) {
      const fechadas = new Map((p.baixasDoCaixaFechadas ?? []).map((b) => [b.id, b]));
      for (const id of p.baixasValidas) {
        const b = fechadas.get(id);
        if (b) paraCredito.push({ conta: k, baixa: b });
        else todasDoCaixaFechado = false;
      }
    }
  return {
    conta: primeira.codigo,
    valor: pagas.reduce((t, p) => t.plus(dec(p.valor)), dec(0)),
    noCaixa: pagas.some((p) => (p.baixasDoCaixa?.length ?? 0) > (p.baixasDoCaixaFechadas?.length ?? 0)),
    paraCredito: todasDoCaixaFechado && paraCredito.length ? paraCredito : null,
  };
}

/**
 * O portão do F4-B29 (D315): o valor que o cliente já pagou no caixa, com a sessão do recebimento fechada, vira crédito
 * do cliente. Por baixa: a conta a receber quitada que devolve o dinheiro à conta corrente em que ele entrou (o estorno
 * da baixa o tirou de lá; o cartão fica na conta da adquirente) e a conta a pagar do crédito do cliente, as duas do
 * recebimento (o cancelamento dele, F4-B25b, as acha pela origem). As baixas e o cancelamento das contas vêm do
 * `desfazerContas`.
 */
function creditoDoRecebido(
  c: Coleta,
  venda: VendaDoEstorno,
  ctx: ContextoEstornoVenda,
  plano: PlanoDoFinanceiro,
  itens: readonly { conta: ContaDoEstorno; baixa: BaixaDoCaixaFechada }[],
  pg: PagamentoDoEstorno,
): void {
  let total = dec(0);
  for (const { conta, baixa } of itens) {
    const valor = d2(dec(baixa.valorPago));
    total = total.plus(dec(baixa.valorPago));
    const recebimento = minusculo(baixa.recebimentoId);
    if (baixa.contaCorrenteId)
      c.contas.push({
        tipo: 'conta',
        conta: {
          tipo: 'receber',
          origem: 'recebimento_crediario',
          origemId: recebimento,
          origemItem: `${minusculo(baixa.id)}${SUFIXO_CREDITO_DA_VENDA}`,
          pessoaId: null,
          descricao: cortar(
            `Crédito do cliente: recebimento de crediário da venda ${venda.numeroExibicao} cancelada`,
            150,
          ),
          documento: cortar(venda.numeroExibicao, 40),
          lojaId: minusculo(venda.lojaId),
          planoContasId: minusculo(plano.id),
          dataLancamento: ctx.dia,
          competencia: competenciaDe(ctx.dia),
          formaPagamentoId: baixa.formaPagamentoId ? minusculo(baixa.formaPagamentoId) : null,
          parcelas: [
            {
              vencimento: ctx.dia,
              valor,
              ...(baixa.formaPagamentoId ? { formaPagamentoId: minusculo(baixa.formaPagamentoId) } : {}),
            },
          ],
        },
        baixa: {
          dataPagamento: ctx.dia,
          valorPago: valor,
          juros: ZERO,
          multa: ZERO,
          desconto: ZERO,
          contaCorrenteId: minusculo(baixa.contaCorrenteId),
          formaPagamentoId: baixa.formaPagamentoId ? minusculo(baixa.formaPagamentoId) : null,
          origem: 'crediario_caixa',
        },
      });
    c.contas.push({
      tipo: 'conta',
      conta: {
        tipo: 'pagar',
        origem: 'credito_cliente',
        origemId: recebimento,
        origemItem: `${PREFIXO_CREDITO_DA_VENDA}${minusculo(baixa.id)}`,
        pessoaId: conta.pessoaId ? minusculo(conta.pessoaId) : null,
        descricao: cortar(
          `Crédito do cliente: parcela paga no caixa da venda ${venda.numeroExibicao} cancelada`,
          150,
        ),
        documento: cortar(venda.numeroExibicao, 40),
        lojaId: minusculo(venda.lojaId),
        planoContasId: minusculo(plano.id),
        dataLancamento: ctx.dia,
        competencia: competenciaDe(ctx.dia),
        parcelas: [{ vencimento: ctx.dia, valor }],
      },
      baixa: null,
    });
  }
  c.anota(
    'credito_do_cliente',
    `O cliente já tinha pago ${d2(total)} da conta em ${pg.descricaoForma} no caixa, com a sessão do recebimento ` +
      'fechada: o valor virou crédito do cliente (conta a pagar "Crédito do cliente"), para devolver ou compensar.',
    pg,
  );
}

/**
 * O estorno esperado da venda cancelada (o gerador puro; ver o cabeçalho). `contas` são as contas que a venda gerou;
 * `formas`, o cadastro atual das formas dos pagamentos (pelo id em minúsculas).
 */
export function estornoDaVenda(
  venda: VendaDoEstorno,
  pagamentos: readonly PagamentoDoEstorno[],
  contas: readonly ContaDoEstorno[],
  formas: ReadonlyMap<string, FormaDoFinanceiro>,
  ctx: ContextoEstornoVenda,
): EstornoDaVenda {
  const c = new Coleta();
  const porPagamento = new Map<string, ContaDoEstorno[]>();
  for (const k of contas) {
    if (!k.pagamentoVendaId) continue;
    const id = minusculo(k.pagamentoVendaId);
    agruparEm(porPagamento, id, k);
  }
  // A baixa interna: a despesa estornada (sem dinheiro) e cancelada, com qualquer forma.
  desfazerContas(
    c,
    contas.filter((k) => k.origem === 'baixa_interna'),
    null,
  );

  const somas = new Map<string, SomaEstorno>();
  const somaDa = (
    pg: PagamentoDoEstorno,
    chave: string,
    conta: ContaCorrenteDoFinanceiro | null,
    ondeSai: string,
  ) => {
    let s = somas.get(chave);
    if (!s) {
      s = { pg, conta, ondeSai, recebido: dec(0), gorjeta: dec(0), gaveta: dec(0) };
      somas.set(chave, s);
    }
    return s;
  };
  const porSessao = ctx.consolidacao === 'por_sessao' && !ctx.erp;

  const ordenados = [...pagamentos].sort((a, b) =>
    minusculo(a.id) < minusculo(b.id) ? -1 : minusculo(a.id) > minusculo(b.id) ? 1 : 0,
  );
  for (const pg of ordenados) {
    const formaId = minusculo(pg.formaPagamentoId);
    const forma = formas.get(formaId);
    const efeito = efeitoDoPagamento(pg, forma, ctx);
    const doPagamento = porPagamento.get(minusculo(pg.id)) ?? [];
    const gorjeta = dec(pg.valorTaxaServico || 0);
    const troco = pg.tipoForma !== 'dinheiro' ? dec(pg.troco || 0) : dec(0);
    if (efeito === 'nada') {
      if (ehBaixaInterna(pg, forma))
        c.anota(
          'baixa_interna',
          `A parte em ${pg.descricaoForma} é baixa interna (nenhum cliente pagou): só a despesa se desfaz.`,
          pg,
        );
      else if (ehVale(pg, forma))
        c.anota('vale', `A parte paga com vale (${pg.descricaoForma}) volta ao vale: nada a estornar.`, pg);
      else
        c.anota(
          'transferido',
          `O pagamento em ${pg.descricaoForma} passou para a venda refeita ("Cancelar e refazer"): a conta fica com ela.`,
          pg,
        );
      continue;
    }
    if (efeito === 'mantem') {
      c.anota(
        'mantido',
        `O pagamento em ${pg.descricaoForma} ficou na gaveta (não devolvido): a conta dele fica.`,
        pg,
      );
      continue;
    }
    // A consolidada sem conta própria: a sessão é o original (aberta, fechada com a conta dela ou pendente).
    const consolidada = porSessao && pg.lancaQuitada;
    const temOriginal = ctx.erp
      ? doPagamento.length > 0 ||
        (ctx.consolidacao === 'por_sessao' && pg.lancaQuitada && ctx.sessaoComFinanceiro) ||
        (pg.valeCancelado && ehVale(pg, forma))
      : doPagamento.length > 0 || (consolidada && ctx.sessaoComFinanceiro);
    // O dinheiro que sai agora (a devolução do ERP, o O22) não depende da conta original: com ela pendente, o retroativo
    // a grava depois sem tocar neste documento. O que desfaz a conta (ou a cancela) espera por ela.
    const saiAgora = efeito === 'devolve' || efeito === 'gaveta';
    if (!temOriginal && ctx.vendaComFinanceiroPendente && !saiAgora) {
      c.pendente(
        'original_pendente',
        `O financeiro da venda ainda está pendente (a conta do pagamento em ${pg.descricaoForma} não foi lançada): ` +
          'o estorno dela espera o reprocessamento.',
        pg,
      );
      continue;
    }
    if (!temOriginal && !(ctx.vendaComFinanceiroPendente && saiAgora)) {
      c.anota(
        'sem_original',
        `O pagamento em ${pg.descricaoForma} não tem conta (a venda é de antes da integração): nada a estornar.`,
        pg,
      );
      continue;
    }

    if (efeito === 'desfaz') {
      if (ehFormaDeCredito(forma)) {
        const recebido = creditoRecebido(doPagamento);
        if (recebido?.paraCredito) {
          // O portão do F4-B29 (D315): o que foi pago no caixa, com a sessão do recebimento fechada, vira crédito.
          if (!c.conferePlano(ctx.planoCreditos ?? null, pg, 'plano_creditos_ausente')) continue;
          desfazerContas(c, doPagamento, pg);
          creditoDoRecebido(c, venda, ctx, ctx.planoCreditos!, recebido.paraCredito, pg);
          continue;
        }
        if (recebido) {
          c.pendente(
            'credito_recebido',
            `A conta ${recebido.conta} (${pg.descricaoForma}) já recebeu ${d2(recebido.valor)} do cliente em parcelas ` +
              'pagas: o cancelamento não devolve esse valor. ' +
              (recebido.noCaixa
                ? 'Parte foi paga no recebimento de crediário do caixa, que o financeiro não estorna: cancele o ' +
                  'recebimento no próprio caixa, com a sessão dele aberta (o que foi pago no escritório se estorna no ' +
                  'financeiro), e lance o estorno de novo. Com a sessão do recebimento já fechada, o que foi pago no ' +
                  'caixa vira crédito do cliente.'
                : 'Estorne o recebimento no financeiro (se o valor voltou ao cliente) e lance o estorno de novo. O ' +
                  'que foi pago no caixa, com a sessão do recebimento já fechada, vira crédito do cliente.'),
            pg,
          );
          continue;
        }
      }
      desfazerContas(c, doPagamento, pg);
      if (troco.gt(0))
        c.anota(
          'troco_fica',
          `O troco de ${d2(troco)} dado em dinheiro no pagamento em ${pg.descricaoForma} não volta à gaveta.`,
          pg,
        );
      // A consolidada: o documento do recebido e da gorjeta, sem tocar na conta da sessão.
      if (consolidada) {
        const dinheiro = pg.tipoForma === 'dinheiro';
        const s = somaDa(
          pg,
          formaId,
          dinheiro ? ctx.caixaLoja : (forma?.contaCorrente ?? null),
          dinheiro ? 'conta "Caixa – loja" na loja da venda' : `conta corrente na forma ${pg.descricaoForma}`,
        );
        s.recebido = s.recebido.plus(dec(pg.valor).minus(gorjeta)).plus(troco);
        s.gorjeta = s.gorjeta.plus(gorjeta);
      }
      continue;
    }
    if (efeito === 'gaveta') {
      const s = somaDa(pg, formaId, ctx.caixaLoja, 'conta "Caixa – loja" na loja da venda');
      s.gaveta = s.gaveta.plus(dec(pg.valor));
      continue;
    }
    if (efeito === 'desfaz_cartao') {
      // Só as contas a receber (a principal e a gorjeta): a do troco é o dinheiro que saiu da gaveta, e fica.
      for (const k of doPagamento.filter((x) => x.tipo === 'receber')) {
        const vivas = k.parcelas.filter((p) => SITUACOES_VIVAS(p.situacao));
        const pagas = vivas.filter((p) => p.baixasValidas.length > 0);
        const abertas = vivas.filter((p) => !p.baixasValidas.length);
        if (abertas.length)
          c.cancelamentos.push({
            tipo: 'cancelar',
            contaId: k.id,
            parcelaIds: pagas.length ? abertas.map((p) => p.id) : null,
          });
        const devido = pagas.reduce((t, p) => t.plus(dec(p.valor)), dec(0));
        if (!devido.gt(0)) continue;
        // A gorjeta já paga volta do passivo "Gorjetas a repassar"; a principal, de "Devoluções de vendas".
        const gorjetaDaConta = ehGorjeta(k);
        const plano = gorjetaDaConta ? ctx.planoGorjetas : ctx.planoDevolucoes;
        if (!c.conferePlano(plano, pg, gorjetaDaConta ? 'plano_gorjeta_ausente' : 'plano_devolucoes_ausente'))
          continue;
        // A conta a pagar à adquirente: ela desconta do próximo repasse (a conta corrente dela prevista), sem pessoa.
        c.contas.push({
          tipo: 'conta',
          conta: {
            tipo: 'pagar',
            origem: 'devolucao',
            origemId: minusculo(venda.id),
            origemItem: `${PREFIXO_DEVOLUCAO_CARTAO}${minusculo(k.id)}`,
            pessoaId: null,
            descricao: cortar(
              `Estorno ${gorjetaDaConta ? 'da gorjeta ' : ''}do cartão da venda ${venda.numeroExibicao} – ` +
                `${pg.descricaoForma} (já pago pela adquirente)`,
              150,
            ),
            documento: cortar(venda.numeroExibicao, 40),
            lojaId: minusculo(venda.lojaId),
            planoContasId: minusculo(plano!.id),
            dataLancamento: ctx.dia,
            competencia: competenciaDe(ctx.dia),
            formaPagamentoId: formaId,
            contaCorrentePrevistaId: k.contaCorrentePrevistaId && minusculo(k.contaCorrentePrevistaId),
            vendaId: minusculo(venda.id),
            parcelas: [{ vencimento: ctx.dia, valor: d2(devido), formaPagamentoId: formaId }],
          },
          baixa: null,
        });
      }
      continue;
    }
    // `devolve` (o ERP): o que o cliente pagou sai da conta da forma de devolução; o vale não lança.
    const dev = ctx.devolucao;
    if (!dev) {
      // Sem forma de devolução, nada voltou ao cliente (o ERP só não pede a forma sem valor a devolver).
      c.anota(
        'mantido',
        `O cancelamento não teve forma de devolução: o pagamento em ${pg.descricaoForma} fica como está.`,
        pg,
      );
      continue;
    }
    if (dev.forma === 'vale') {
      c.anota(
        'devolucao_em_vale',
        `O pagamento em ${pg.descricaoForma} voltou ao cliente num vale: nada sai do caixa.`,
        pg,
      );
      continue;
    }
    const dinheiro = pg.tipoForma === 'dinheiro';
    const { conta, ondeSai } =
      dev.forma === 'estorno_cartao'
        ? dinheiro
          ? { conta: ctx.caixaLoja, ondeSai: 'conta "Caixa – loja" na loja da venda' }
          : {
              conta: forma?.contaCorrente ?? null,
              ondeSai: `conta corrente na forma ${pg.descricaoForma}`,
            }
        : {
            conta: dev.conta,
            ondeSai:
              dev.forma === 'estorno_pix'
                ? 'conta corrente do PIX na loja da venda (a de uma forma PIX)'
                : 'conta de onde sai o dinheiro do cofre (a escolhida, o destino da sangria da loja ou a "Caixa – loja")',
          };
    const s = somaDa(pg, formaId, conta, ondeSai);
    s.recebido = s.recebido.plus(dec(pg.valor).minus(gorjeta));
    s.gorjeta = s.gorjeta.plus(gorjeta);
  }

  for (const [formaId, s] of somas) {
    const { pg } = s;
    const rotulo = `da venda ${venda.numeroExibicao} – ${pg.descricaoForma}`;
    if (s.recebido.gt(0) && c.confere(s.conta, ctx.planoDevolucoes, pg, s.ondeSai))
      c.contas.push(
        documentoQuitado(venda, ctx, {
          tipo: 'pagar',
          origemItem: formaId,
          descricao: `Estorno ${rotulo}`,
          planoId: ctx.planoDevolucoes!.id,
          formaId,
          contaCorrenteId: s.conta!.id,
          valor: s.recebido,
        }),
      );
    if (s.gorjeta.gt(0) && c.confere(s.conta, ctx.planoGorjetas, pg, s.ondeSai, 'plano_gorjeta_ausente'))
      c.contas.push(
        documentoQuitado(venda, ctx, {
          tipo: 'pagar',
          origemItem: `${formaId}${SUFIXO_ESTORNO_GORJETA}`,
          descricao: `Estorno da gorjeta ${rotulo}`,
          planoId: ctx.planoGorjetas!.id,
          formaId,
          contaCorrenteId: s.conta!.id,
          valor: s.gorjeta,
        }),
      );
    if (s.gaveta.gt(0) && c.confere(s.conta, ctx.planoDevolucoes, pg, s.ondeSai)) {
      c.anota(
        'devolvido_em_dinheiro',
        `O pagamento em ${pg.descricaoForma} foi devolvido em dinheiro da gaveta: a conta da forma fica (a adquirente ainda paga).`,
        pg,
      );
      c.contas.push(
        documentoQuitado(venda, ctx, {
          tipo: 'pagar',
          origemItem: `${formaId}${SUFIXO_ESTORNO_GAVETA}`,
          descricao: `Devolução em dinheiro ${rotulo}`,
          planoId: ctx.planoDevolucoes!.id,
          formaId,
          contaCorrenteId: s.conta!.id,
          valor: s.gaveta,
        }),
      );
    }
  }
  return c.resultado();
}
