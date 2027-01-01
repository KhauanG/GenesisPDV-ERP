/**
 * O financeiro da venda: o **gerador puro** (Fase 4, F4-B15; ERP 14.10; SYNC 10.1, 10.2; PDV 16.14; D236; plano da
 * Fase 4 › F4-B15 e Padrões; README da API › decisão 322). Recebe a venda já gravada e o que quem chama já leu (os
 * pagamentos, as `parcelas_venda`, o cadastro das formas e o contexto: a consolidação, a "Caixa – loja", o plano das
 * gorjetas, os aliases das pessoas e as contas dos pagamentos originais do "Cancelar e refazer") e devolve as contas,
 * as parcelas e as baixas **esperadas**, com as chaves de origem, prontas para o núcleo (`criarConta` e
 * `baixarParcela`, F4-B3). Não lê nem grava o banco: o handler do `venda.finalizada`, a venda do ERP (F4-B15b) e o
 * reprocessamento retroativo (F4-B19) chamam o mesmo gerador, e o que ele devolve é o que a integração online teria
 * gravado (plano › "Um gerador puro por documento").
 *
 * - **O que conta**: o pagamento aprovado (o `status` ausente é aprovado, como no push) e o estornado de uma venda
 *   cancelada (a venda que chega ao retroativo já cancelada: o original e o estorno nascem juntos, F4-B17), a mesma
 *   regra dos relatórios (`PAGAMENTO_CONTA`). O cancelado e o pendente não geram nada, nem o pagamento que outra venda
 *   refez (`pagamentosTransferidos`, o "Cancelar e refazer" abaixo).
 * - **Quitada** (`lanca_quitada` do snapshot do pagamento): com `por_venda`, uma conta a receber com uma parcela no dia
 *   operacional e a baixa dela na conta corrente da forma, ou na "Caixa – loja" da loja no **dinheiro** (F4-Q3 =
 *   D296); o núcleo grava o movimento junto com a baixa. Com `por_sessao` (o padrão, F4-Q1 = D8), nada aqui: a sessão
 *   consolida no fechamento (F4-B16).
 * - **Não quitada** (cartão, vale-alimentação e refeição, caderneta, crédito do funcionário, boleto, cheque, outros):
 *   **uma conta por pagamento**, com as parcelas de `parcelas_venda` do pagamento ou, sem elas, `parcelas` parcelas de
 *   centavos iguais (a sobra na primeira, `dividirEmParcelas`) com o vencimento `dia_operacional + dias_recebimento ×
 *   n`; no **cartão** e no **vale-alimentação e refeição** (`TIPOS_FORMA_COM_TAXA_ADQUIRENTE`: a adquirente ou o emissor
 *   do vale paga o líquido), a taxa `round(valor × taxa_pct / 100, 2)` (a `taxa_pct` do **snapshot do pagamento**, SYNC
 *   10.2) repartida pelas parcelas do mesmo jeito e gravada como o `desconto` de cada uma (o `valor_liquido` é o líquido
 *   previsto; a classificação a põe em `taxas_cartao`, `classificacaoDescontoParcela`); as outras não quitadas não têm
 *   taxa (o dinheiro vem do cliente). A conta guarda o snapshot da forma (conta corrente prevista, plano, prazo e, na
 *   forma com taxa, a taxa do pagamento; F4-Q5 = D298).
 * - **A pessoa**: na forma de crédito (`a_prazo`, `credito_funcionario`, `e_boleto`) a do pagamento, obrigatória; na
 *   quitada, a do pagamento ou o cliente da venda (SYNC 10.2); nas outras não quitadas, a do pagamento quando veio (o
 *   cheque de quem se identificou), nenhuma no cartão. Sempre a **canônica** (`pessoas_aliases`: a pessoa criada no
 *   caixa que virou alias de outra).
 * - **Gorjeta** (`valor_taxa_servico`, dentro do `valor`; PDV 25.3): fora da receita, numa **segunda conta** do mesmo
 *   pagamento no passivo `gorjetas_a_repassar` (`origem_item` = `<pagamento>:gorjeta`), com os mesmos vencimentos e a
 *   gorjeta repartida pelas parcelas como a taxa; a conta principal fica com `valor − gorjeta`. A taxa do cartão fica
 *   toda na principal (a loja paga a taxa; a gorjeta a repassar é a cheia). A parcela que ficaria zerada numa das duas
 *   (a gorjeta de poucos centavos em muitas parcelas, o pagamento que é só gorjeta) não entra nela.
 * - **Troco**: o `valor` do pagamento já vem **sem o troco** (MD 3.11.4, PDV 16.4: `valor = recebido − troco`, e Σ
 *   `valor` dos aprovados = total da venda), então a base de tudo é o `valor`. O troco dado numa forma que não é o
 *   dinheiro (o vale de papel com "Dá troco") saiu da gaveta em dinheiro: o resultado o anota (`troco_outra_forma`) e,
 *   com `por_venda`, o tira da "Caixa – loja" numa conta a **pagar** quitada (`origem_item` = `<pagamento>:troco`, no
 *   plano da forma; F4-B16); com `por_sessao`, a sessão junta os trocos da forma no fechamento (`financeiroDaSessao`).
 *   Na conta da forma **em aberto** (o VA/VR) a conta fica com o `valor`, e o que o emissor pagar a mais entra na baixa
 *   como acréscimo; na forma **quitada** (o cheque ou "outros" com "Dá troco" e "Lança quitada") não há baixa depois,
 *   então a conta da forma nasce pelo **recebido** (`valor` + troco, o que entrou na conta corrente dela) e a conta a
 *   pagar do troco tira da "Caixa – loja" o que voltou em dinheiro: o plano da forma fica com o `valor` (padrão até a
 *   confirmação do dono, D312; README da API › decisão 324).
 * - **Vale** (F4-Q9 = D302): a parte paga com vale não gera conta (o dinheiro entrou na venda original).
 * - **Cancelar e refazer** (`transferido_de_id`, PDV 18.3; SYNC 10.4): com a conta do pagamento original já gravada
 *   (`contasDosOriginais`), o pagamento novo **não cria conta**: religa a que existe (o `conta_financeira_id` do novo
 *   aponta ela, e as parcelas levam o `pagamento_venda_id` novo). Sem ela (a original chegou antes de ligar a integração,
 *   ou ainda não foi gerada), o novo gera como um comum. Do outro lado, o pagamento original que outra venda já refez
 *   (`pagamentosTransferidos`: o `pagamentos_venda` não guarda o tipo do estorno, e o `transferido` fica igual a um
 *   estornado comum) **não gera conta** quando a venda dele passa pelo gerador depois (o retroativo da venda cancelada,
 *   F4-B19): só a anotação `transferido_para_outra_venda`, e o dinheiro fica na conta do pagamento novo. Assim as duas
 *   ordens dão uma conta só, e o estorno da original não tem o que desfazer (F4-B17, "sem estorno financeiro"). A conta
 *   do troco do original (`<original>:troco`, por venda) é religada junto, e o pagamento novo não gera outra: o troco sai
 *   da "Caixa – loja" uma vez só. A original com valor diferente do novo (na principal, na gorjeta ou no troco) é
 *   pendência (não religa uma conta que não é a deste pagamento).
 * - **Baixa interna** (D236; a condição única `classificarBaixaInterna`): nenhuma conta a receber; uma **despesa
 *   quitada** de `vendas.custo_total` no plano da forma `consumo_interno`, sem movimento de dinheiro (a baixa sem conta
 *   corrente), origem `baixa_interna`, uma por venda (`origem_item = ''`). Sem custo (nulo ou zero), pendência. A
 *   **misturada** (D233) gera as outras formas como venda comum, sem a parte `consumo_interno`, e o resultado anota o caso
 *   (o `BAIXA_INTERNA_MISTURADA` continua o caminho do acerto).
 * - **Venda inconsistente** (`VENDA_INCONSISTENTE`: as somas do `conferirSomasVenda` não fecham): gera pelos valores dos
 *   pagamentos assim mesmo, e o resultado anota o caso.
 * - **Nunca lança erro de regra**: o cadastro que falta (forma sem conta corrente ou sem plano, o plano inativo, a
 *   "Caixa – loja" ausente), o valor que não dá uma parcela e as parcelas que não somam o pagamento voltam como
 *   **pendências** (todas as que a venda tem, com o motivo e a mensagem), e então nenhum lançamento: o handler desfaz só
 *   o financeiro e abre o `FINANCEIRO_PENDENTE` (F4-B15b), e o retroativo completa depois de corrigido o cadastro
 *   (F4-B19). Só o erro de programação (uma data inválida do banco) propaga.
 */
import {
  dec,
  decTexto,
  dividirEmParcelas,
  PARCELAS_MAXIMO_CONTA,
  somarDias,
  taxaAdquirente,
  type Dec,
} from '@genesis/shared';
import { classificarBaixaInterna, TIPO_FORMA_BAIXA_INTERNA } from '../../vendas/baixa-interna.js';
import type { NovaBaixa } from '../baixas.js';
import { TIPOS_FORMA_COM_TAXA_ADQUIRENTE } from '../classificacao.js';
import { cortar } from '../comum.js';
import type { NovaConta, NovaParcela } from '../lancamentos.js';

/** A consolidação das formas quitadas (`financeiro.consolidar_vendas_quitadas`, F4-Q1 = D8). */
export type ConsolidacaoVendasQuitadas = 'por_sessao' | 'por_venda';

/** A venda como o gerador a lê (`vendas`, já gravada). */
export interface VendaDoFinanceiro {
  id: string;
  /** `L01-C02-000123`: a descrição e o documento das contas. */
  numeroExibicao: string;
  lojaId: string;
  /** O dia operacional (`aaaa-mm-dd`): o lançamento, a competência, o vencimento da quitada e a base dos prazos. */
  diaOperacional: string;
  /** `finalizada` ou `cancelada` (a cancelada só chega pelo retroativo). */
  status: string;
  clienteId: string | null;
  /** O custo da venda (`vendas.custo_total`): a despesa da baixa interna. */
  custoTotal: string | null;
  /** As somas da venda não fecham (o `VENDA_INCONSISTENTE` do push): gera assim mesmo e anota. */
  inconsistente: boolean;
}

/** O pagamento como o gerador o lê (`pagamentos_venda`, com os snapshots da forma). */
export interface PagamentoDoFinanceiro {
  id: string;
  sequencia: number;
  formaPagamentoId: string;
  descricaoForma: string;
  /** O `tipo_forma` do snapshot. */
  tipoForma: string;
  /** O aplicado à venda, já sem o troco. */
  valor: string;
  troco: string;
  /** A gorjeta (a taxa de serviço fora do documento fiscal), dentro do `valor`. */
  valorTaxaServico: string;
  parcelas: number;
  /** Ausente = aprovado. */
  status: string | null;
  lancaQuitada: boolean;
  /** A taxa do snapshot (a da forma na hora da venda). */
  taxaPct: string;
  pessoaId: string | null;
  transferidoDeId: string | null;
}

/** Uma linha de `parcelas_venda`. */
export interface ParcelaVendaDoFinanceiro {
  pagamentoVendaId: string;
  numero: number;
  vencimento: string;
  valor: string;
}

/** Um plano de contas lido (o excluído não vem: quem chama passa `null`). */
export interface PlanoDoFinanceiro {
  id: string;
  ativo: boolean;
  analitica: boolean;
}

/** Uma conta corrente lida (a excluída não vem). */
export interface ContaCorrenteDoFinanceiro {
  id: string;
  ativa: boolean;
}

/** O cadastro **atual** da forma (as marcas não mudam depois de usada, F4-Q5; o prazo, a conta e o plano, sim). */
export interface FormaDoFinanceiro {
  id: string;
  tipoForma: string;
  aPrazo: boolean;
  creditoFuncionario: boolean;
  eBoleto: boolean;
  diasRecebimento: number;
  contaCorrente: ContaCorrenteDoFinanceiro | null;
  plano: PlanoDoFinanceiro | null;
}

/** Uma conta que já existe do pagamento original de um "Cancelar e refazer" (pela chave de origem dele). */
export interface ContaDoOriginal {
  id: string;
  /** `<pagamento original>` (a principal), `<pagamento original>:gorjeta` ou `<pagamento original>:troco`. */
  origemItem: string;
  valorTotal: string;
  /** As parcelas vivas, na ordem do número. */
  parcelaIds: readonly string[];
}

/** As chaves e os cadastros que o gerador usa além da venda (o 5º argumento). */
export interface ContextoFinanceiroVenda {
  /** A venda do ERP passa sempre `por_venda` (não tem sessão). */
  consolidarVendasQuitadas: ConsolidacaoVendasQuitadas;
  /** A "Caixa – loja" da loja da venda (`chave_sistema = caixa_loja:<loja>`), onde entra o dinheiro; `null` = a loja não tem. */
  caixaLoja: ContaCorrenteDoFinanceiro | null;
  /** O plano `gorjetas_a_repassar` (passivo); `null` = excluído. */
  planoGorjetas: PlanoDoFinanceiro | null;
  /** `pessoas_aliases`: o id que virou alias → a pessoa canônica. */
  aliasesPessoas: ReadonlyMap<string, string>;
  /** As contas vivas dos pagamentos originais dos `transferido_de_id` desta venda, pelo id do original. */
  contasDosOriginais: ReadonlyMap<string, readonly ContaDoOriginal[]>;
  /**
   * Os pagamentos **desta** venda que outra venda refez (os ids, em minúsculas, citados pelo `transferido_de_id` de algum
   * `pagamentos_venda` de outra venda; quem chama lê pelos ids dos pagamentos desta): não geram conta, o dinheiro é do
   * pagamento novo. É o sentido inverso de `contasDosOriginais`.
   */
  pagamentosTransferidos: ReadonlySet<string>;
}

/** Uma conta a gravar pelo núcleo, com as baixas das parcelas que já nascem pagas. */
export interface ContaEsperada {
  tipo: 'conta';
  /** O pagamento da conta (`null` na despesa da baixa interna, que é da venda). */
  pagamentoVendaId: string | null;
  /** Esta é a conta que o `pagamentos_venda.conta_financeira_id` do pagamento aponta (a principal, ou a da gorjeta). */
  vinculaPagamento: boolean;
  conta: NovaConta;
  /** A baixa de cada parcela quitada, pela posição (0 = a primeira) em `conta.parcelas`. */
  baixas: { parcela: number; baixa: NovaBaixa }[];
}

/** A conta do pagamento original que passa para o pagamento novo do "Cancelar e refazer", sem criar nada. */
export interface ContaReligada {
  tipo: 'religar';
  pagamentoVendaId: string;
  contaId: string;
  parcelaIds: readonly string[];
  vinculaPagamento: boolean;
}

export type LancamentoVenda = ContaEsperada | ContaReligada;

/** Por que o financeiro da venda ficou pendente (o `FINANCEIRO_PENDENTE`, F4-B15b). */
export type MotivoPendenciaVenda =
  | 'forma_desconhecida'
  | 'conta_corrente_ausente'
  | 'conta_corrente_inativa'
  | 'plano_ausente'
  | 'plano_inativo'
  | 'plano_gorjeta_ausente'
  | 'pessoa_ausente'
  | 'valor_invalido'
  | 'parcelas_divergentes'
  | 'taxa_maior_que_parcela'
  | 'transferido_divergente'
  | 'baixa_interna_sem_custo'
  | 'baixa_interna_planos_diferentes';

export interface PendenciaVenda {
  motivo: MotivoPendenciaVenda;
  /** A frase do alerta (o que corrigir no cadastro). */
  mensagem: string;
  pagamentoVendaId: string | null;
  formaPagamentoId: string | null;
}

/** O que o gerador fez de diferente do caminho comum, para o handler e o retroativo registrarem (não impede nada). */
export type TipoAnotacaoVenda =
  | 'venda_inconsistente'
  | 'baixa_interna_misturada'
  | 'quitada_na_sessao'
  | 'vale'
  | 'troco_outra_forma'
  | 'transferido_sem_original'
  | 'transferido_para_outra_venda';

export interface AnotacaoVenda {
  tipo: TipoAnotacaoVenda;
  pagamentoVendaId: string | null;
  mensagem: string;
}

export type FinanceiroDaVenda =
  | { situacao: 'lancar'; lancamentos: LancamentoVenda[]; anotacoes: AnotacaoVenda[] }
  | { situacao: 'pendente'; pendencias: PendenciaVenda[]; anotacoes: AnotacaoVenda[] };

/** O sufixo do `origem_item` da conta da gorjeta (o pagamento tem 36 caracteres; a coluna, 60). */
export const SUFIXO_ORIGEM_GORJETA = ':gorjeta';

const minusculo = (v: string) => v.toLowerCase();
const d2 = (x: Dec) => decTexto(x, 2);
const ZERO = '0.00';

/** O pagamento entra no financeiro: o aprovado, e o estornado da venda cancelada (a mesma regra dos relatórios). */
function pagamentoConta(pg: PagamentoDoFinanceiro, venda: VendaDoFinanceiro): boolean {
  const status = pg.status ?? 'aprovado';
  return status === 'aprovado' || (status === 'estornado' && venda.status === 'cancelada');
}

const ehFormaDeCredito = (f: FormaDoFinanceiro) => f.aPrazo || f.creditoFuncionario || f.eBoleto;
const ehCartao = (tipoForma: string) => tipoForma === 'cartao_credito' || tipoForma === 'cartao_debito';
/** A forma cuja parcela nasce com a taxa no desconto (o cartão e o vale-alimentação e refeição; o `tipo_forma` do snapshot). */
const temTaxaAdquirente = (tipoForma: string) => TIPOS_FORMA_COM_TAXA_ADQUIRENTE.has(tipoForma);

/** O troco que a forma que não é o dinheiro deu em dinheiro da gaveta (o vale de papel com "Dá troco"); 0 no dinheiro. */
const trocoEmDinheiro = (pg: PagamentoDoFinanceiro): Dec =>
  pg.tipoForma !== 'dinheiro' && dec(pg.troco || 0).gt(0) ? dec(pg.troco) : dec(0);

/**
 * O principal da conta da forma: `valor − gorjeta` e, na quitada que deu troco em dinheiro, mais o troco (a conta
 * nasce pelo recebido, que entrou na conta corrente da forma; a conta a pagar do troco tira o que voltou da "Caixa –
 * loja", e o plano da forma fica com o `valor`; D312).
 */
const principalDoPagamento = (pg: PagamentoDoFinanceiro): Dec =>
  dec(pg.valor)
    .minus(dec(pg.valorTaxaServico || 0))
    .plus(pg.lancaQuitada ? trocoEmDinheiro(pg) : dec(0));

/** Junta as pendências e os lançamentos de cada pagamento. */
class Coleta {
  readonly pendencias: PendenciaVenda[] = [];
  readonly anotacoes: AnotacaoVenda[] = [];
  readonly lancamentos: LancamentoVenda[] = [];

  pendente(
    motivo: MotivoPendenciaVenda,
    mensagem: string,
    pg: Pick<PagamentoDoFinanceiro, 'id' | 'formaPagamentoId'> | null,
  ): void {
    this.pendencias.push({
      motivo,
      mensagem,
      pagamentoVendaId: pg ? minusculo(pg.id) : null,
      formaPagamentoId: pg ? minusculo(pg.formaPagamentoId) : null,
    });
  }

  anota(tipo: TipoAnotacaoVenda, mensagem: string, pagamentoVendaId: string | null = null): void {
    this.anotacoes.push({
      tipo,
      pagamentoVendaId: pagamentoVendaId && minusculo(pagamentoVendaId),
      mensagem,
    });
  }

  resultado(): FinanceiroDaVenda {
    return this.pendencias.length
      ? { situacao: 'pendente', pendencias: this.pendencias, anotacoes: this.anotacoes }
      : { situacao: 'lancar', lancamentos: this.lancamentos, anotacoes: this.anotacoes };
  }
}

/** O plano utilizável pela integração: existe, ativo e analítico; senão, o motivo. */
function problemaPlano(plano: PlanoDoFinanceiro | null): 'plano_ausente' | 'plano_inativo' | null {
  if (!plano) return 'plano_ausente';
  return plano.ativo && plano.analitica ? null : 'plano_inativo';
}

/** A competência (o dia 1 do mês) do dia operacional. */
const competenciaDe = (dia: string) => `${dia.slice(0, 7)}-01`;

/** Os dados comuns das contas de um pagamento (a principal e a da gorjeta). */
interface BaseConta {
  venda: VendaDoFinanceiro;
  pg: PagamentoDoFinanceiro;
  forma: FormaDoFinanceiro;
  pessoaId: string | null;
  contaCorrentePrevistaId: string | null;
  quitada: boolean;
  /** A conta corrente da baixa da quitada. */
  contaCorrenteBaixa: string | null;
}

/** Uma parcela do cronograma do pagamento: o vencimento, o principal, a gorjeta e a taxa (o desconto da principal). */
interface ParcelaCronograma {
  vencimento: string;
  principal: string;
  gorjeta: string;
  taxa: string;
}

/** Monta a conta (principal ou gorjeta) e as baixas da quitada; `null` quando nenhuma parcela tem valor. */
function montarConta(
  b: BaseConta,
  gorjeta: boolean,
  planoContasId: string,
  cronograma: readonly ParcelaCronograma[],
): ContaEsperada | null {
  const { venda, pg, forma } = b;
  const pagamentoId = minusculo(pg.id);
  const parcelas: NovaParcela[] = cronograma
    .filter((c) => dec(gorjeta ? c.gorjeta : c.principal).gt(0))
    .map((c) => ({
      vencimento: c.vencimento,
      valor: gorjeta ? c.gorjeta : c.principal,
      desconto: gorjeta ? ZERO : c.taxa,
      formaPagamentoId: minusculo(forma.id),
      pagamentoVendaId: pagamentoId,
    }));
  if (!parcelas.length) return null;
  const rotulo = gorjeta ? `Gorjeta da venda ${venda.numeroExibicao}` : `Venda ${venda.numeroExibicao}`;
  const conta: NovaConta = {
    tipo: 'receber',
    origem: 'venda',
    origemId: minusculo(venda.id),
    origemItem: gorjeta ? `${pagamentoId}${SUFIXO_ORIGEM_GORJETA}` : pagamentoId,
    pessoaId: b.pessoaId,
    descricao: cortar(`${rotulo} – ${pg.descricaoForma}`, 150),
    documento: cortar(venda.numeroExibicao, 40),
    lojaId: minusculo(venda.lojaId),
    planoContasId: minusculo(planoContasId),
    dataLancamento: venda.diaOperacional,
    competencia: competenciaDe(venda.diaOperacional),
    formaPagamentoId: minusculo(forma.id),
    contaCorrentePrevistaId: b.contaCorrentePrevistaId,
    // O snapshot do prazo e da taxa só na conta que espera o dinheiro de alguém (a quitada já nasce paga); a taxa é a do
    // pagamento (a da forma na hora da venda), só na principal (a gorjeta não tem taxa) e só na forma que a desconta das
    // parcelas (o cartão e o VA/VR): nas outras, a `taxa_pct` da conta diria uma taxa que a parcela não tem.
    taxaPct: b.quitada || gorjeta || !temTaxaAdquirente(pg.tipoForma) ? null : decTexto(pg.taxaPct, 4),
    diasRecebimento: b.quitada ? null : forma.diasRecebimento,
    vendaId: minusculo(venda.id),
    parcelas,
  };
  const baixas = b.quitada
    ? parcelas.map((p, i) => ({
        parcela: i,
        baixa: {
          dataPagamento: venda.diaOperacional,
          valorPago: p.valor,
          juros: ZERO,
          multa: ZERO,
          desconto: ZERO,
          contaCorrenteId: b.contaCorrenteBaixa,
          formaPagamentoId: minusculo(forma.id),
          origem: 'venda' as const,
        },
      }))
    : [];
  return { tipo: 'conta', pagamentoVendaId: pagamentoId, vinculaPagamento: false, conta, baixas };
}

/**
 * O cronograma do pagamento não quitado: as `parcelas_venda` dele (o vencimento e o valor do caixa ou do ERP) ou, sem
 * elas, `parcelas` vencimentos a cada `dias_recebimento` a partir do dia operacional; a gorjeta e a taxa repartidas pelas
 * parcelas com a sobra na primeira. `null` com a pendência anotada.
 */
function cronogramaAPrazo(
  c: Coleta,
  venda: VendaDoFinanceiro,
  pg: PagamentoDoFinanceiro,
  forma: FormaDoFinanceiro,
  parcelasDoPagamento: readonly ParcelaVendaDoFinanceiro[],
  gorjeta: Dec,
): ParcelaCronograma[] | null {
  const base = dec(pg.valor);
  let linhas: { vencimento: string; valor: string }[];
  if (parcelasDoPagamento.length) {
    const ordenadas = [...parcelasDoPagamento].sort((a, b) => a.numero - b.numero);
    const soma = ordenadas.reduce((s, p) => s.plus(dec(p.valor)), dec(0));
    if (ordenadas.length > PARCELAS_MAXIMO_CONTA || !soma.eq(base)) {
      c.pendente(
        'parcelas_divergentes',
        `As ${ordenadas.length} parcela(s) do pagamento em ${pg.descricaoForma} somam ${d2(soma)} e o pagamento é ${d2(base)}` +
          (ordenadas.length > PARCELAS_MAXIMO_CONTA
            ? ` (o máximo é ${PARCELAS_MAXIMO_CONTA} parcelas)`
            : '') +
          '.',
        pg,
      );
      return null;
    }
    linhas = ordenadas.map((p) => ({ vencimento: p.vencimento, valor: d2(dec(p.valor)) }));
  } else {
    const n = pg.parcelas;
    if (!Number.isInteger(n) || n < 1 || n > PARCELAS_MAXIMO_CONTA) {
      c.pendente(
        'parcelas_divergentes',
        `O pagamento em ${pg.descricaoForma} tem ${n} parcela(s): o máximo é ${PARCELAS_MAXIMO_CONTA}.`,
        pg,
      );
      return null;
    }
    const valores = dividirEmParcelas(base, n);
    linhas = valores.map((valor, i) => ({
      vencimento: somarDias(venda.diaOperacional, forma.diasRecebimento * (i + 1)),
      valor,
    }));
  }
  const n = linhas.length;
  const gorjetas = dividirEmParcelas(gorjeta, n);
  const principais = linhas.map((l, i) => dec(l.valor).minus(dec(gorjetas[i]!)));
  if (principais.some((p) => p.isNeg())) {
    c.pendente(
      'valor_invalido',
      `A gorjeta de ${d2(gorjeta)} do pagamento em ${pg.descricaoForma} passa do valor de uma das parcelas.`,
      pg,
    );
    return null;
  }
  // A taxa do cartão e do VA/VR sobre o pagamento inteiro (SYNC 10.2), repartida só pelas parcelas da conta principal.
  const comPrincipal = principais.map((p, i) => ({ p, i })).filter(({ p }) => p.gt(0));
  const taxas = new Map<number, string>();
  const taxaTotal = temTaxaAdquirente(pg.tipoForma) ? dec(taxaAdquirente(pg.valor, pg.taxaPct)) : dec(0);
  if (taxaTotal.gt(0)) {
    if (!comPrincipal.length) {
      c.pendente(
        'taxa_maior_que_parcela',
        `A taxa de ${d2(taxaTotal)} da forma não cabe no pagamento em ${pg.descricaoForma}, que é só gorjeta.`,
        pg,
      );
      return null;
    }
    const partes = dividirEmParcelas(taxaTotal, comPrincipal.length);
    comPrincipal.forEach(({ i }, k) => taxas.set(i, partes[k]!));
    if (comPrincipal.some(({ p, i }) => dec(taxas.get(i)!).gt(p))) {
      c.pendente(
        'taxa_maior_que_parcela',
        `A taxa de ${d2(taxaTotal)} da forma passa do valor de uma das parcelas do pagamento em ${pg.descricaoForma}.`,
        pg,
      );
      return null;
    }
  }
  return linhas.map((l, i) => ({
    vencimento: l.vencimento,
    principal: d2(principais[i]!),
    gorjeta: gorjetas[i]!,
    taxa: taxas.get(i) ?? ZERO,
  }));
}

/** As contas de um pagamento comum (sem o "Cancelar e refazer"); nenhuma com as pendências anotadas. */
function contasDoPagamento(
  c: Coleta,
  venda: VendaDoFinanceiro,
  pg: PagamentoDoFinanceiro,
  forma: FormaDoFinanceiro,
  parcelasDoPagamento: readonly ParcelaVendaDoFinanceiro[],
  ctx: ContextoFinanceiroVenda,
): ContaEsperada[] {
  const antes = c.pendencias.length;
  const base = dec(pg.valor);
  const gorjeta = dec(pg.valorTaxaServico || 0);
  if (!base.gt(0) || gorjeta.isNeg() || gorjeta.gt(base)) {
    c.pendente(
      'valor_invalido',
      `O pagamento em ${pg.descricaoForma} tem o valor ${d2(base)} e a gorjeta ${d2(gorjeta)}: nada a lançar.`,
      pg,
    );
    return [];
  }
  const quitada = pg.lancaQuitada;
  const credito = ehFormaDeCredito(forma);

  // A pessoa canônica (a criada no caixa que virou alias de outra responde pela outra). No cartão, nenhuma: quem deve é a
  // adquirente, não o cliente (a forma de cartão com `exige_pessoa` levaria o cliente às contas em aberto dele).
  const bruta = credito
    ? pg.pessoaId
    : quitada
      ? (pg.pessoaId ?? venda.clienteId)
      : ehCartao(pg.tipoForma)
        ? null
        : pg.pessoaId;
  const pessoaId = bruta
    ? (ctx.aliasesPessoas.get(minusculo(bruta)) ?? minusculo(bruta)).toLowerCase()
    : null;
  if (credito && !pessoaId)
    c.pendente(
      'pessoa_ausente',
      `O pagamento a prazo em ${pg.descricaoForma} não tem a pessoa (cliente ou funcionário).`,
      pg,
    );

  const principal = principalDoPagamento(pg);
  const problema = principal.gt(0) ? problemaPlano(forma.plano) : null;
  if (problema)
    c.pendente(
      problema,
      problema === 'plano_ausente'
        ? `A forma ${pg.descricaoForma} não tem plano de contas: escolha o plano no cadastro da forma.`
        : `O plano de contas da forma ${pg.descricaoForma} está inativo ou não é analítico.`,
      pg,
    );
  if (gorjeta.gt(0) && problemaPlano(ctx.planoGorjetas))
    c.pendente(
      'plano_gorjeta_ausente',
      'O plano "Gorjetas a repassar" não existe ou está inativo: a gorjeta do pagamento não tem onde cair.',
      pg,
    );

  // A conta corrente: a da baixa na quitada (a "Caixa – loja" no dinheiro), a prevista nas outras; a forma de crédito
  // dispensa (a parcela a prazo é baixada na conta que o escritório escolher).
  const dinheiro = pg.tipoForma === 'dinheiro';
  const contaCorrente = dinheiro && quitada ? ctx.caixaLoja : forma.contaCorrente;
  if (!credito || quitada) {
    if (!contaCorrente)
      c.pendente(
        'conta_corrente_ausente',
        dinheiro && quitada
          ? 'A loja da venda não tem a conta "Caixa – loja", onde entra o dinheiro.'
          : `A forma ${pg.descricaoForma} não tem conta corrente: escolha a conta no cadastro da forma.`,
        pg,
      );
    else if (quitada && !contaCorrente.ativa)
      c.pendente(
        'conta_corrente_inativa',
        dinheiro
          ? 'A conta "Caixa – loja" da loja da venda está inativa.'
          : `A conta corrente da forma ${pg.descricaoForma} está inativa.`,
        pg,
      );
  }
  if (c.pendencias.length > antes) return [];

  let cronograma: ParcelaCronograma[] | null;
  if (quitada) {
    cronograma = [
      { vencimento: venda.diaOperacional, principal: d2(principal), gorjeta: d2(gorjeta), taxa: ZERO },
    ];
  } else {
    cronograma = cronogramaAPrazo(c, venda, pg, forma, parcelasDoPagamento, gorjeta);
    if (!cronograma) return [];
  }
  const b: BaseConta = {
    venda,
    pg,
    forma,
    pessoaId,
    contaCorrentePrevistaId: contaCorrente ? minusculo(contaCorrente.id) : null,
    quitada,
    contaCorrenteBaixa: quitada && contaCorrente ? minusculo(contaCorrente.id) : null,
  };
  const contas = [
    montarConta(b, false, forma.plano?.id ?? '', cronograma),
    gorjeta.gt(0) ? montarConta(b, true, ctx.planoGorjetas!.id, cronograma) : null,
  ].filter((x): x is ContaEsperada => x !== null);
  if (contas[0]) contas[0].vinculaPagamento = true;
  return contas;
}

/** O sufixo do `origem_item` da conta do troco dado em dinheiro por outra forma (F4-B16, por venda). */
export const SUFIXO_ORIGEM_TROCO = ':troco';

/**
 * O troco de outra forma (o vale de papel com "Dá troco") saiu da gaveta em dinheiro (F4-B16, por venda): uma conta a
 * **pagar** quitada na "Caixa – loja", no plano da forma que deu o troco (na conta em aberto, o que o emissor pagar a
 * mais entra na baixa dela como acréscimo e compensa; na quitada, a conta da forma já nasce pelo recebido,
 * `principalDoPagamento`; padrão até a confirmação do dono, README da API › decisão 324).
 */
function contaDoTroco(
  c: Coleta,
  venda: VendaDoFinanceiro,
  pg: PagamentoDoFinanceiro,
  forma: FormaDoFinanceiro,
  ctx: ContextoFinanceiroVenda,
): void {
  const antes = c.pendencias.length;
  const problema = problemaPlano(forma.plano);
  if (problema)
    c.pendente(
      problema,
      problema === 'plano_ausente'
        ? `A forma ${pg.descricaoForma} não tem plano de contas: o troco dado em dinheiro não tem onde cair.`
        : `O plano de contas da forma ${pg.descricaoForma} está inativo ou não é analítico.`,
      pg,
    );
  if (!ctx.caixaLoja)
    c.pendente(
      'conta_corrente_ausente',
      'A loja da venda não tem a conta "Caixa – loja", de onde saiu o troco em dinheiro.',
      pg,
    );
  else if (!ctx.caixaLoja.ativa)
    c.pendente('conta_corrente_inativa', 'A conta "Caixa – loja" da loja da venda está inativa.', pg);
  if (c.pendencias.length > antes) return;
  const pagamentoId = minusculo(pg.id);
  const formaId = minusculo(forma.id);
  const caixa = minusculo(ctx.caixaLoja!.id);
  const valor = d2(dec(pg.troco));
  c.lancamentos.push({
    tipo: 'conta',
    pagamentoVendaId: pagamentoId,
    vinculaPagamento: false,
    conta: {
      tipo: 'pagar',
      origem: 'venda',
      origemId: minusculo(venda.id),
      origemItem: `${pagamentoId}${SUFIXO_ORIGEM_TROCO}`,
      pessoaId: null,
      descricao: cortar(`Troco em dinheiro da venda ${venda.numeroExibicao} – ${pg.descricaoForma}`, 150),
      documento: cortar(venda.numeroExibicao, 40),
      lojaId: minusculo(venda.lojaId),
      planoContasId: minusculo(forma.plano!.id),
      dataLancamento: venda.diaOperacional,
      competencia: competenciaDe(venda.diaOperacional),
      formaPagamentoId: formaId,
      contaCorrentePrevistaId: caixa,
      vendaId: minusculo(venda.id),
      parcelas: [
        { vencimento: venda.diaOperacional, valor, formaPagamentoId: formaId, pagamentoVendaId: pagamentoId },
      ],
    },
    baixas: [
      {
        parcela: 0,
        baixa: {
          dataPagamento: venda.diaOperacional,
          valorPago: valor,
          juros: ZERO,
          multa: ZERO,
          desconto: ZERO,
          contaCorrenteId: caixa,
          formaPagamentoId: formaId,
          origem: 'venda',
        },
      },
    ],
  });
}

/**
 * O "Cancelar e refazer": religa as contas do pagamento original ao novo quando elas existem e são deste dinheiro (o
 * total da principal, o da gorjeta e o do troco iguais aos do pagamento novo; o troco só quando a venda o lança,
 * `trocoNaVenda`). Devolve `false` quando não há original (o novo gera como um comum, com o troco dele).
 */
function religarTransferido(
  c: Coleta,
  pg: PagamentoDoFinanceiro,
  ctx: ContextoFinanceiroVenda,
  trocoNaVenda: boolean,
): boolean {
  const original = minusculo(pg.transferidoDeId!);
  const contas = ctx.contasDosOriginais.get(original) ?? [];
  if (!contas.length) return false;
  const esperado = new Map<string, Dec>([
    [original, principalDoPagamento(pg)],
    [`${original}${SUFIXO_ORIGEM_GORJETA}`, dec(pg.valorTaxaServico || 0)],
    [`${original}${SUFIXO_ORIGEM_TROCO}`, trocoNaVenda ? trocoEmDinheiro(pg) : dec(0)],
  ]);
  const existentes = new Map(contas.map((k) => [minusculo(k.origemItem), k]));
  const confere = [...esperado].every(([item, valor]) => {
    const k = existentes.get(item);
    return valor.gt(0) ? !!k && dec(k.valorTotal).eq(valor) : !k;
  });
  if (!confere || existentes.size !== [...esperado.values()].filter((v) => v.gt(0)).length) {
    c.pendente(
      'transferido_divergente',
      `O pagamento em ${pg.descricaoForma} refaz o pagamento ${original} com outro valor (ou outro troco): a conta dele não é deste pagamento.`,
      pg,
    );
    return true;
  }
  const principal = existentes.get(original);
  const daGorjeta = existentes.get(`${original}${SUFIXO_ORIGEM_GORJETA}`);
  // A do troco vai junto (o troco já saiu da "Caixa – loja" na venda original; não sai de novo), sem vincular.
  const doTroco = existentes.get(`${original}${SUFIXO_ORIGEM_TROCO}`);
  for (const k of [principal, daGorjeta, doTroco]) {
    if (!k) continue;
    c.lancamentos.push({
      tipo: 'religar',
      pagamentoVendaId: minusculo(pg.id),
      contaId: minusculo(k.id),
      parcelaIds: k.parcelaIds.map(minusculo),
      vinculaPagamento: k === (principal ?? daGorjeta),
    });
  }
  return true;
}

/** A despesa da baixa interna (D236): uma conta a pagar quitada do custo da venda, no plano da forma, sem dinheiro. */
function financeiroDaBaixaInterna(
  c: Coleta,
  venda: VendaDoFinanceiro,
  pagamentos: readonly PagamentoDoFinanceiro[],
  formas: ReadonlyMap<string, FormaDoFinanceiro>,
): FinanceiroDaVenda {
  const planos = new Set<string>();
  for (const pg of pagamentos) {
    const forma = formas.get(minusculo(pg.formaPagamentoId));
    const problema = problemaPlano(forma?.plano ?? null);
    if (problema)
      c.pendente(
        problema,
        problema === 'plano_ausente'
          ? `A forma ${pg.descricaoForma} não tem plano de contas: a despesa da baixa interna não tem onde cair.`
          : `O plano de contas da forma ${pg.descricaoForma} está inativo ou não é analítico.`,
        pg,
      );
    else planos.add(minusculo(forma!.plano!.id));
  }
  if (planos.size > 1)
    c.pendente(
      'baixa_interna_planos_diferentes',
      'A baixa interna foi paga com formas de planos de contas diferentes: a despesa não tem um plano só.',
      null,
    );
  const custo = dec(venda.custoTotal ?? 0);
  if (!custo.gt(0))
    c.pendente(
      'baixa_interna_sem_custo',
      `A venda ${venda.numeroExibicao} é baixa interna sem o custo: a despesa fica para quando o custo for conhecido.`,
      null,
    );
  if (c.pendencias.length) return c.resultado();
  const pg = pagamentos[0]!;
  const formaId = minusculo(pg.formaPagamentoId);
  const valor = d2(custo);
  c.lancamentos.push({
    tipo: 'conta',
    pagamentoVendaId: null,
    vinculaPagamento: false,
    conta: {
      tipo: 'pagar',
      origem: 'baixa_interna',
      origemId: minusculo(venda.id),
      origemItem: '',
      pessoaId: null,
      descricao: cortar(`Baixa interna da venda ${venda.numeroExibicao} – ${pg.descricaoForma}`, 150),
      documento: cortar(venda.numeroExibicao, 40),
      lojaId: minusculo(venda.lojaId),
      planoContasId: [...planos][0]!,
      dataLancamento: venda.diaOperacional,
      competencia: competenciaDe(venda.diaOperacional),
      formaPagamentoId: formaId,
      contaCorrentePrevistaId: null,
      vendaId: minusculo(venda.id),
      parcelas: [{ vencimento: venda.diaOperacional, valor, formaPagamentoId: formaId }],
    },
    baixas: [
      {
        parcela: 0,
        baixa: {
          dataPagamento: venda.diaOperacional,
          valorPago: valor,
          juros: ZERO,
          multa: ZERO,
          desconto: ZERO,
          contaCorrenteId: null,
          formaPagamentoId: formaId,
          origem: 'venda',
        },
      },
    ],
  });
  return c.resultado();
}

/**
 * O financeiro esperado da venda (o gerador puro; ver o cabeçalho): as contas, as parcelas e as baixas com as chaves de
 * origem, ou as pendências que impedem gerar. `formas` é o cadastro atual das formas da venda, pelo id em minúsculas.
 */
export function financeiroDaVenda(
  venda: VendaDoFinanceiro,
  pagamentos: readonly PagamentoDoFinanceiro[],
  parcelasVenda: readonly ParcelaVendaDoFinanceiro[],
  formas: ReadonlyMap<string, FormaDoFinanceiro>,
  contexto: ContextoFinanceiroVenda,
): FinanceiroDaVenda {
  const c = new Coleta();
  if (venda.inconsistente)
    c.anota(
      'venda_inconsistente',
      `As somas da venda ${venda.numeroExibicao} não fecham: o financeiro segue os valores dos pagamentos.`,
    );
  const contam = pagamentos
    .filter((pg) => pagamentoConta(pg, venda))
    .sort((a, b) => a.sequencia - b.sequencia);

  // A condição única da baixa interna (F3-B51), com o estornado da venda cancelada contando como o aprovado que era.
  const cadastro = new Map([...formas].map(([id, f]) => [minusculo(id), f.tipoForma]));
  const baixa = classificarBaixaInterna(
    contam.map((pg) => ({ id: pg.id, forma_pagamento_id: pg.formaPagamentoId, tipo_forma: pg.tipoForma })),
    cadastro,
  );
  if (baixa.situacao === 'baixa_interna') return financeiroDaBaixaInterna(c, venda, contam, formas);
  const tocaBaixaInterna = (pg: PagamentoDoFinanceiro) =>
    pg.tipoForma === TIPO_FORMA_BAIXA_INTERNA ||
    cadastro.get(minusculo(pg.formaPagamentoId)) === TIPO_FORMA_BAIXA_INTERNA;
  if (baixa.situacao === 'misturada')
    c.anota(
      'baixa_interna_misturada',
      `A venda ${venda.numeroExibicao} mistura a baixa interna com outras formas: só as outras geram o financeiro.`,
    );

  const parcelasPorPagamento = new Map<string, ParcelaVendaDoFinanceiro[]>();
  for (const p of parcelasVenda) {
    const id = minusculo(p.pagamentoVendaId);
    const lista = parcelasPorPagamento.get(id);
    if (lista) lista.push(p);
    else parcelasPorPagamento.set(id, [p]);
  }

  for (const pg of contam) {
    if (baixa.situacao === 'misturada' && tocaBaixaInterna(pg)) continue;
    if (contexto.pagamentosTransferidos.has(minusculo(pg.id))) {
      c.anota(
        'transferido_para_outra_venda',
        `O pagamento em ${pg.descricaoForma} foi refeito em outra venda ("Cancelar e refazer"): a conta é a do pagamento novo.`,
        pg.id,
      );
      continue;
    }
    if (pg.tipoForma === 'vale') {
      c.anota('vale', `A parte paga com vale (${pg.descricaoForma}) não gera conta a receber.`, pg.id);
      continue;
    }
    const forma = formas.get(minusculo(pg.formaPagamentoId));
    if (!forma) {
      c.pendente('forma_desconhecida', `A forma ${pg.descricaoForma} do pagamento não está no cadastro.`, pg);
      continue;
    }
    if (forma.tipoForma === 'vale') {
      c.anota('vale', `A parte paga com vale (${pg.descricaoForma}) não gera conta a receber.`, pg.id);
      continue;
    }
    const naSessao = contexto.consolidarVendasQuitadas === 'por_sessao';
    // F4-B16: por venda, o troco de outra forma sai da "Caixa – loja" numa conta a pagar quitada da própria venda (a do
    // original, no "Cancelar e refazer", religada e não gerada de novo); por sessão, a sessão junta os trocos da forma
    // no fechamento (`financeiroDaSessao`).
    const trocoNaVenda = !naSessao && trocoEmDinheiro(pg).gt(0);
    if (trocoEmDinheiro(pg).gt(0))
      c.anota(
        'troco_outra_forma',
        `O troco de ${d2(dec(pg.troco))} do pagamento em ${pg.descricaoForma} saiu da gaveta em dinheiro` +
          (naSessao ? ': sai da "Caixa – loja" na conta da sessão de caixa.' : '.'),
        pg.id,
      );
    if (pg.lancaQuitada && naSessao) {
      c.anota(
        'quitada_na_sessao',
        `O pagamento em ${pg.descricaoForma} entra na conta da sessão de caixa, no fechamento.`,
        pg.id,
      );
      continue;
    }
    if (pg.transferidoDeId) {
      if (religarTransferido(c, pg, contexto, trocoNaVenda)) continue;
      c.anota(
        'transferido_sem_original',
        `O pagamento em ${pg.descricaoForma} refaz um pagamento que ainda não tem conta: gera a conta dele.`,
        pg.id,
      );
    }
    if (trocoNaVenda) contaDoTroco(c, venda, pg, forma, contexto);
    c.lancamentos.push(
      ...contasDoPagamento(c, venda, pg, forma, parcelasPorPagamento.get(minusculo(pg.id)) ?? [], contexto),
    );
  }
  return c.resultado();
}
