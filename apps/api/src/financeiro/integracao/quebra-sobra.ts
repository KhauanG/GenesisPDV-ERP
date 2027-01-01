/**
 * A **quebra e a sobra de caixa**: o gerador puro (Fase 4, F4-B18; ERP 14.9; SYNC 10.3 item 6; F4-Q4 = D297; plano da
 * Fase 4 › F4-B18; README da API › decisão 326). Não lê nem grava o banco: quem chama (`aplicarQuebraSobra`, na
 * conferência do gerente, no `caixa.fechado` com a quebra automática e no retroativo do F4-B19) passa o fechamento com
 * as formas, a conferência atual, as contas do fechamento **já gravadas** e o cadastro, e o gerador devolve o que falta
 * para o financeiro ficar como a revisão de agora manda: os estornos das contas que não valem mais e a conta nova.
 *
 * - **Só o dinheiro** (D297): a diferença das formas `dinheiro` do fechamento; a do cartão e a do PIX fica só na
 *   conferência (a adquirente e o banco pagam o que foi aprovado). Falta (diferença negativa) = "Quebra de caixa", uma
 *   conta a **pagar** no plano `quebra_caixa`; sobra (positiva) = "Sobra de caixa", uma conta a **receber** no plano
 *   `sobra_caixa`; as duas nascem quitadas na "Caixa – loja" da loja, no dia operacional do fechamento (o lançamento, a
 *   competência e a baixa: nunca o "hoje" de quem reprocessa). A diferença zero não lança.
 * - **A revisão que vale**: com a conferência, a dela (`conferencia:<conferido_em>`), pelo valor gravado em
 *   `conferencias_caixa_formas.diferenca` (conferido − calculado, o `diferencaConferencia` do shared: o mesmo número
 *   que a tela mostra), somado entre as formas de dinheiro (uma conta por conferência: a chave não cabe a forma). Sem
 *   a conferência e com `financeiro.lanca_quebra_automatica`, a do fechamento, pelo que o operador contou
 *   (`fechamentos_caixa_formas.diferenca` = digitado − calculado), uma conta por forma de dinheiro
 *   (`automatica:<forma>`). Sem as duas, nada.
 * - **Substituir e refazer**: toda conta viva do fechamento que não é a da revisão que vale (a automática depois da
 *   primeira conferência, a conferência anterior depois de refeita) é **estornada**: a baixa estornada (o dinheiro volta
 *   à "Caixa – loja" pelo movimento inverso) e a parcela cancelada, e a conta continua na lista, como o histórico. A
 *   conta da revisão que vale nasce uma vez (a chave de origem); refazer a conferência atualiza a mesma linha de
 *   `conferencias_caixa`, e por isso a revisão vai no `origem_item` (o `conferido_em` muda a cada vez): três
 *   conferências seguidas são três contas e dois estornos, sem colidir na chave.
 * - **Nunca lança erro de regra**: o cadastro que falta para a conta nova (a "Caixa – loja" ausente ou inativa, o plano
 *   excluído ou inativo) volta como **pendência**, e então nada (nem os estornos): quem chama recusa com 422 no ERP ou
 *   abre o `FINANCEIRO_PENDENTE` da sessão. O estorno sozinho não depende do cadastro (o núcleo estorna até na conta
 *   corrente inativa).
 */
import { dec, decTexto, type Dec } from '@genesis/shared';
import type { NovaBaixa } from '../baixas.js';
import { cortar } from '../comum.js';
import type { NovaConta } from '../lancamentos.js';
import type { ContaCorrenteDoFinanceiro, PlanoDoFinanceiro } from './venda.js';

/** Uma forma do fechamento do caixa (`fechamentos_caixa_formas`). */
export interface FormaDoFechamento {
  formaPagamentoId: string;
  descricaoForma: string;
  /** O `tipo_forma` do snapshot do fechamento. */
  tipoForma: string;
  /** Digitado − calculado (a coluna gerada). */
  diferenca: string;
}

/** O fechamento como o gerador o lê (`fechamentos_caixa` com a loja e o caixa). */
export interface FechamentoDoFinanceiro {
  id: string;
  sessaoCaixaId: string;
  lojaId: string;
  /** O código da loja (o `L01` do documento da conta). */
  lojaCodigo: number;
  numeroCaixa: number;
  /** O dia operacional (`aaaa-mm-dd`): o lançamento, a competência e a baixa. */
  diaOperacional: string;
  formas: readonly FormaDoFechamento[];
}

/** A conferência atual do fechamento (`conferencias_caixa`, a linha que o refazer atualiza). */
export interface ConferenciaDoFinanceiro {
  /** O `conferido_em` em UTC com os microssegundos (`2027-01-01T12:00:00.123456Z`): a revisão. */
  conferidoEm: string;
  /** Conferido − calculado por forma (`conferencias_caixa_formas.diferenca`). */
  formas: readonly { formaPagamentoId: string; diferenca: string }[];
}

/** Uma conta do fechamento já gravada (origem `fechamento_caixa`, não excluída). */
export interface ContaGravadaDoFechamento {
  id: string;
  codigo: number;
  origemItem: string;
  /** Alguma parcela não cancelada: a conta ainda vale (a estornada tem a parcela cancelada). */
  viva: boolean;
  /** As baixas válidas (não estornadas e que não são estorno), em ordem de id. */
  baixasValidas: readonly string[];
}

export interface ContextoQuebraSobra {
  /** `financeiro.lanca_quebra_automatica` (empresa; fixa depois de ligada a integração). */
  automatica: boolean;
  /** A "Caixa – loja" da loja; `null` = a loja não tem. */
  caixaLoja: ContaCorrenteDoFinanceiro | null;
  /** O plano `quebra_caixa` (despesa); `null` = excluído. */
  planoQuebra: PlanoDoFinanceiro | null;
  /** O plano `sobra_caixa` (receita); `null` = excluído. */
  planoSobra: PlanoDoFinanceiro | null;
  contasGravadas: readonly ContaGravadaDoFechamento[];
}

export type NaturezaQuebraSobra = 'quebra' | 'sobra';

/** Por que a quebra/sobra ficou pendente (o `FINANCEIRO_PENDENTE` da sessão, ou o 422 no ERP). */
export type MotivoPendenciaQuebraSobra =
  'conta_corrente_ausente' | 'conta_corrente_inativa' | 'plano_ausente' | 'plano_inativo';

export interface PendenciaQuebraSobra {
  motivo: MotivoPendenciaQuebraSobra;
  mensagem: string;
}

export type OperacaoQuebraSobra =
  /** A conta que não vale mais: as baixas estornadas e a parcela cancelada (a conta fica, estornada). */
  | { tipo: 'estornar'; contaId: string; codigo: number; origemItem: string; baixaIds: readonly string[] }
  /** A conta da revisão que vale, quitada na "Caixa – loja". */
  | {
      tipo: 'criar';
      origemItem: string;
      natureza: NaturezaQuebraSobra;
      valor: string;
      conta: NovaConta;
      baixa: NovaBaixa;
    };

export type QuebraSobraDoFechamento =
  | {
      situacao: 'lancar';
      /** Primeiro os estornos, depois a conta nova. Vazio quando o financeiro já está como a revisão manda. */
      operacoes: OperacaoQuebraSobra[];
      /** Os `origem_item` que valem agora (vazio: nenhuma diferença a lançar). */
      vigentes: string[];
    }
  | { situacao: 'pendente'; pendencias: PendenciaQuebraSobra[] };

const minusculo = (v: string) => v.toLowerCase();
const d2 = (x: Dec) => decTexto(x, 2);
const dois = (n: number) => String(n).padStart(2, '0');
/** `27/12` do dia operacional. */
const diaMes = (dia: string) => `${dia.slice(8, 10)}/${dia.slice(5, 7)}`;
const ZERO = '0.00';

/** O prefixo do `origem_item` da conta da conferência. */
export const PREFIXO_ITEM_CONFERENCIA = 'conferencia:';
/** O prefixo do `origem_item` da conta automática do fechamento. */
export const PREFIXO_ITEM_AUTOMATICA = 'automatica:';

/** O `origem_item` da conta da conferência: `conferencia:<conferido_em>`. */
export const itemConferencia = (conferidoEm: string) => `${PREFIXO_ITEM_CONFERENCIA}${conferidoEm}`;
/** O `origem_item` da conta automática de uma forma: `automatica:<forma>`. */
export const itemAutomatica = (formaId: string) => `${PREFIXO_ITEM_AUTOMATICA}${minusculo(formaId)}`;

/** O plano utilizável pela integração: existe, ativo e analítico; senão, o motivo. */
function problemaPlano(plano: PlanoDoFinanceiro | null): 'plano_ausente' | 'plano_inativo' | null {
  if (!plano) return 'plano_ausente';
  return plano.ativo && plano.analitica ? null : 'plano_inativo';
}

interface Esperada {
  item: string;
  diferenca: Dec;
  /** A forma da conta: a da automática, ou a única forma de dinheiro da conferência. */
  formaId: string | null;
  automatica: boolean;
}

/** O que vale agora (ver o cabeçalho): a conferência, senão a automática, senão nada. */
function esperadas(
  fechamento: FechamentoDoFinanceiro,
  conferencia: ConferenciaDoFinanceiro | null,
  automatica: boolean,
): Esperada[] {
  const dinheiro = [...fechamento.formas]
    .filter((f) => f.tipoForma === 'dinheiro')
    .sort((a, b) => (minusculo(a.formaPagamentoId) < minusculo(b.formaPagamentoId) ? -1 : 1));
  if (conferencia) {
    const ids = new Set(dinheiro.map((f) => minusculo(f.formaPagamentoId)));
    const diferenca = conferencia.formas
      .filter((f) => ids.has(minusculo(f.formaPagamentoId)))
      .reduce((s, f) => s.plus(dec(f.diferenca)), dec(0));
    return [
      {
        item: itemConferencia(conferencia.conferidoEm),
        diferenca,
        formaId: dinheiro.length === 1 ? minusculo(dinheiro[0]!.formaPagamentoId) : null,
        automatica: false,
      },
    ];
  }
  if (!automatica) return [];
  return dinheiro.map((f) => ({
    item: itemAutomatica(f.formaPagamentoId),
    diferenca: dec(f.diferenca),
    formaId: minusculo(f.formaPagamentoId),
    automatica: true,
  }));
}

/**
 * A quebra/sobra esperada do fechamento (ver o cabeçalho): os estornos e a conta nova, ou as pendências do cadastro que
 * impedem a conta nova.
 */
export function quebraSobraDoFechamento(
  fechamento: FechamentoDoFinanceiro,
  conferencia: ConferenciaDoFinanceiro | null,
  contexto: ContextoQuebraSobra,
): QuebraSobraDoFechamento {
  const vale = esperadas(fechamento, conferencia, contexto.automatica).filter((e) => !e.diferenca.isZero());
  const vigentes = new Set(vale.map((e) => e.item));
  const gravadas = new Map(contexto.contasGravadas.map((c) => [c.origemItem, c]));

  // A conta que falta: a revisão que vale sem conta gravada (a que já existe, viva ou estornada, não se repete).
  const faltam = vale.filter((e) => !gravadas.has(e.item));
  const pendencias: PendenciaQuebraSobra[] = [];
  if (faltam.length) {
    if (!contexto.caixaLoja)
      pendencias.push({
        motivo: 'conta_corrente_ausente',
        mensagem:
          'A loja do caixa não tem a conta "Caixa – loja", onde a quebra e a sobra do dinheiro são lançadas.',
      });
    else if (!contexto.caixaLoja.ativa)
      pendencias.push({
        motivo: 'conta_corrente_inativa',
        mensagem: 'A conta "Caixa – loja" da loja do caixa está inativa.',
      });
    const naturezas = new Set(faltam.map((e) => (e.diferenca.isNeg() ? 'quebra' : 'sobra')));
    for (const natureza of [...naturezas].sort()) {
      const problema = problemaPlano(natureza === 'quebra' ? contexto.planoQuebra : contexto.planoSobra);
      const nome = natureza === 'quebra' ? 'Quebra de caixa' : 'Sobra de caixa';
      if (problema)
        pendencias.push({
          motivo: problema,
          mensagem:
            problema === 'plano_ausente'
              ? `O plano de contas "${nome}" não existe: a diferença do dinheiro não tem onde cair.`
              : `O plano de contas "${nome}" está inativo ou não é analítico.`,
        });
    }
  }
  if (pendencias.length) return { situacao: 'pendente', pendencias };

  const operacoes: OperacaoQuebraSobra[] = [];
  for (const c of [...contexto.contasGravadas].sort((a, b) => a.codigo - b.codigo))
    if (c.viva && !vigentes.has(c.origemItem))
      operacoes.push({
        tipo: 'estornar',
        contaId: c.id,
        codigo: c.codigo,
        origemItem: c.origemItem,
        baixaIds: c.baixasValidas,
      });

  const rotuloCaixa = `caixa ${dois(fechamento.numeroCaixa)} – ${diaMes(fechamento.diaOperacional)}`;
  const documento = cortar(
    `L${dois(fechamento.lojaCodigo)}-C${dois(fechamento.numeroCaixa)} ${fechamento.diaOperacional}`,
    40,
  );
  for (const e of faltam) {
    const natureza: NaturezaQuebraSobra = e.diferenca.isNeg() ? 'quebra' : 'sobra';
    const plano = (natureza === 'quebra' ? contexto.planoQuebra : contexto.planoSobra)!;
    const valor = d2(e.diferenca.abs());
    const caixaLoja = minusculo(contexto.caixaLoja!.id);
    const descricao =
      `${natureza === 'quebra' ? 'Quebra' : 'Sobra'} de caixa – ${rotuloCaixa}` +
      (e.automatica ? ' (contado no fechamento)' : ' (conferência)');
    operacoes.push({
      tipo: 'criar',
      origemItem: e.item,
      natureza,
      valor,
      conta: {
        tipo: natureza === 'quebra' ? 'pagar' : 'receber',
        origem: 'fechamento_caixa',
        origemId: minusculo(fechamento.id),
        origemItem: e.item,
        pessoaId: null,
        descricao: cortar(descricao, 150),
        documento,
        lojaId: minusculo(fechamento.lojaId),
        planoContasId: minusculo(plano.id),
        dataLancamento: fechamento.diaOperacional,
        competencia: `${fechamento.diaOperacional.slice(0, 7)}-01`,
        formaPagamentoId: e.formaId,
        contaCorrentePrevistaId: caixaLoja,
        taxaPct: null,
        diasRecebimento: null,
        vendaId: null,
        parcelas: [{ vencimento: fechamento.diaOperacional, valor, formaPagamentoId: e.formaId }],
      },
      baixa: {
        dataPagamento: fechamento.diaOperacional,
        valorPago: valor,
        juros: ZERO,
        multa: ZERO,
        desconto: ZERO,
        contaCorrenteId: caixaLoja,
        formaPagamentoId: e.formaId,
        origem: 'fechamento',
      },
    });
  }
  return { situacao: 'lancar', operacoes, vigentes: [...vigentes] };
}
