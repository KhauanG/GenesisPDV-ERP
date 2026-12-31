/**
 * Contratos do financeiro (ERP 14.1 a 14.4; MD 3.9.3 a 3.9.6; Fase 4, F4-B2; README da API › decisão 308): as listas
 * das colunas com CHECK (o esquema Drizzle da API as lê daqui, `financeiro-lancamentos.ts`, para o CHECK e o contrato
 * não divergirem) e os corpos que os blocos seguintes recebem: a conta com as parcelas (F4-B7), a baixa de uma parcela,
 * a baixa em lote, a compensação e o estorno (F4-B8) e o cancelamento da parcela. Dinheiro sempre em **texto
 * decimal** (nunca `number`: ADR-05), normalizado para 2 casas pelo `dec`; as datas são o dia `aaaa-mm-dd` no fuso da
 * loja.
 */
import { z } from 'zod';
import { dataCampo, textoObrigatorio, textoOpcional, uuidOpcional } from '../campos.js';
import { dec, decTexto } from '../decimal.js';

export const TIPOS_CONTA_FINANCEIRA = ['pagar', 'receber'] as const;
export type TipoContaFinanceira = (typeof TIPOS_CONTA_FINANCEIRA)[number];

/**
 * De onde a conta vem (a lista completa do plano da Fase 4 › Padrões, que corrige a ERP 14.1): o lançamento manual, os
 * documentos do ERP (recebimento, NF-e de fornecedor), a integração das vendas e do caixa (venda, sessão, quebra e
 * sobra do fechamento, baixa interna, o estorno da venda consolidada, a devolução, a adquirente no recebimento de
 * crediário com cartão), a recorrência, a renegociação, a importação das contas em aberto, o crédito do cliente que
 * pagou a mais (F4-Q10) e as integrações externas.
 */
export const ORIGENS_CONTA_FINANCEIRA = [
  'manual',
  'recebimento',
  'nota_entrada',
  'venda',
  'sessao_caixa',
  'fechamento_caixa',
  'baixa_interna',
  'estorno_venda',
  'devolucao',
  'recebimento_crediario',
  'recorrencia',
  'renegociacao',
  'importacao',
  'credito_cliente',
  'integracao',
] as const;
export type OrigemContaFinanceira = (typeof ORIGENS_CONTA_FINANCEIRA)[number];

/**
 * Origens em que a conta dispensa a pessoa (`ck_contas_financeiras_pessoa`): o cartão não tem pessoa (a adquirente é
 * uma conta corrente, `conta_corrente_prevista_id`), a sessão, a quebra e a sobra do caixa, a baixa interna, o estorno
 * consolidado, a devolução ao consumidor final e a adquirente do recebimento de crediário. Nas outras, a pessoa é
 * obrigatória.
 */
export const ORIGENS_CONTA_SEM_PESSOA = [
  'venda',
  'sessao_caixa',
  'fechamento_caixa',
  'baixa_interna',
  'estorno_venda',
  'devolucao',
  'recebimento_crediario',
] as const satisfies readonly OrigemContaFinanceira[];

/**
 * Origens em que o `valor` da parcela em aberto e sem baixa muda (`tg_parcelas_financeiras_edicao`, MD 3.9.5; README da
 * API › decisão 306): as contas lançadas pela mão, isto é, a manual, a recorrência ("Alterar valor a partir de <mês>",
 * F4-B10) e a renegociação. O valor das outras é o do documento ou da integração que as gerou (o recebimento e a NF-e,
 * ERP 14.2; as do caixa e a importação, plano da Fase 4 › "O que a mão não desfaz"; o crédito do cliente, que é o
 * excedente da baixa; as integrações externas): muda-se o documento ou estorna-se. O SQL do trigger repete a lista
 * (o teste de integração percorre as origens contra ela).
 */
export const ORIGENS_CONTA_VALOR_EDITAVEL = [
  'manual',
  'recorrencia',
  'renegociacao',
] as const satisfies readonly OrigemContaFinanceira[];

/**
 * Origens que a **integração** gera e que a mão não desfaz (plano da Fase 4 › Padrões, "O que a mão não desfaz"; F4-B3;
 * README da API › decisão 310): a conta não se exclui nem se cancela pelo ERP (422 com o código `ORIGEM_AUTOMATICA`);
 * desfaz-se pelo documento de origem (cancelar a venda, refazer a conferência, cancelar o recebimento no caixa). Só o
 * gerador da origem, com a marca interna do núcleo (`INTEGRACAO_FINANCEIRA`, na API), passa. A parcela a prazo de uma
 * venda recebe e estorna **baixas manuais** normalmente: a trava da baixa é a `ORIGENS_BAIXA_INTEGRACAO`.
 */
export const ORIGENS_CONTA_INTEGRACAO = [
  'venda',
  'sessao_caixa',
  'estorno_venda',
  'fechamento_caixa',
  'baixa_interna',
  'devolucao',
  'recebimento_crediario',
  'importacao',
] as const satisfies readonly OrigemContaFinanceira[];

/**
 * Origens que a **Exclusão** do ERP aceita (ERP 14.2, "Exclusão: só sem baixas válidas; contas de origem automática não
 * são excluídas por aqui"; F4-B3): as lançadas pela mão sem documento por trás, a manual e a da recorrência. A
 * renegociação desfaz-se pelo fluxo dela (F4-B10), que devolve as parcelas renegociadas; o recebimento e a NF-e, pelo
 * estorno do documento; o crédito do cliente e as integrações, pela origem.
 */
export const ORIGENS_CONTA_EXCLUIVEL = [
  'manual',
  'recorrencia',
] as const satisfies readonly OrigemContaFinanceira[];

/** Gravadas (MD 3.9.5); a Atrasada é derivada (`situacaoParcela`). `boleto_enviado` fica para a Fase 7, sem uso. */
export const SITUACOES_PARCELA_FINANCEIRA = [
  'em_aberto',
  'parcial',
  'quitada',
  'boleto_enviado',
  'renegociada',
  'cancelada',
] as const;
export type SituacaoParcelaFinanceira = (typeof SITUACOES_PARCELA_FINANCEIRA)[number];

/** O que as listagens mostram: as gravadas e a **Atrasada**, derivada no lugar de Em aberto, Parcial e Boleto enviado. */
export const SITUACOES_PARCELA_EXIBIDAS = [...SITUACOES_PARCELA_FINANCEIRA, 'atrasada'] as const;
export type SituacaoParcelaExibida = (typeof SITUACOES_PARCELA_EXIBIDAS)[number];

/** ERP 14.1 (o filtro Situação da ERP 14.2 usa estes rótulos). */
export const ROTULOS_SITUACAO_PARCELA: Record<SituacaoParcelaExibida, string> = {
  em_aberto: 'Em aberto',
  parcial: 'Parcialmente paga',
  quitada: 'Quitada',
  boleto_enviado: 'Boleto enviado',
  renegociada: 'Renegociada',
  cancelada: 'Cancelada',
  atrasada: 'Atrasada',
};

/** Quem gravou a baixa: as telas (uma e em lote), a integração (venda, fechamento, crediário do caixa) e as outras. */
export const ORIGENS_BAIXA_FINANCEIRA = [
  'manual',
  'lote',
  'venda',
  'fechamento',
  'crediario_caixa',
  'compensacao',
  'importacao',
] as const;
export type OrigemBaixaFinanceira = (typeof ORIGENS_BAIXA_FINANCEIRA)[number];

/**
 * Baixas que a integração grava (F4-B3; plano › "O que a mão não desfaz"): a da venda com forma quitada, a do fechamento,
 * a do recebimento de crediário no caixa e a da importação das contas já pagas. Nenhuma tem o estorno manual pelo ERP
 * (422 `ORIGEM_AUTOMATICA`): desfaz-se pelo documento de origem. A da tela (`manual`, `lote`) e a compensação com o
 * crédito do cliente (feita no escritório) estornam-se normalmente.
 */
export const ORIGENS_BAIXA_INTEGRACAO = [
  'venda',
  'fechamento',
  'crediario_caixa',
  'importacao',
] as const satisfies readonly OrigemBaixaFinanceira[];

export const NATUREZAS_MOVIMENTO_CONTA_CORRENTE = ['entrada', 'saida'] as const;
export type NaturezaMovimentoContaCorrente = (typeof NATUREZAS_MOVIMENTO_CONTA_CORRENTE)[number];

/** De onde o movimento vem; o `origem_id` é sempre o documento que move o dinheiro (a baixa, o `movimento_caixa`…). */
export const ORIGENS_MOVIMENTO_CONTA_CORRENTE = [
  'baixa',
  'manual',
  'transferencia',
  'sangria',
  'reforco',
  'abertura',
  'estorno',
  'devolucao',
] as const;
export type OrigemMovimentoContaCorrente = (typeof ORIGENS_MOVIMENTO_CONTA_CORRENTE)[number];

/**
 * Parcelas por conta lançada no ERP (1 a 120: a parcela única e as "múltiplas" da ERP 14.2, que fala em 2 a 120;
 * `ck_parcelas_financeiras_numero`). O recebimento e a NF-e ficam em 60 (ERP 13.3), no contrato deles (F4-B13, F4-B14).
 */
export const PARCELAS_MAXIMO_CONTA = 120;
/** Parcelas por baixa em lote (**Quitar selecionadas**, ERP 14.2): uma transação só, com as travas em ordem de id. */
export const PARCELAS_MAXIMO_LOTE = 200;
/** O código de barras ou o PIX copia e cola guardado na parcela (`codigo_barras_pix text`). */
export const CODIGO_BARRAS_PIX_MAX = 512;
/**
 * Dinheiro em texto (`'1234.5'`, `'1234,50'`), sem sinal, até 13 inteiros e 2 casas, normalizado para `'1234.50'`. Sem
 * milhar e sem `number`: o que a tela manda já é o texto do campo de dinheiro. A regex já é o teto do `numeric(15,2)`
 * (o maior aceito é `9999999999999.99`, e com até 2 casas o `decTexto` não arredonda para cima): não há outra trava.
 */
function dinheiroTexto(mensagem: string) {
  return z
    .string(mensagem)
    .trim()
    .regex(/^\d{1,13}([.,]\d{1,2})?$/, 'Valor inválido: use até 2 casas decimais, sem sinal')
    .transform((v) => decTexto(v.replace(',', '.'), 2));
}

/** Dinheiro > 0 (o valor da parcela, o valor pago, o valor da cobrança recorrente). */
export const dinheiroPositivo = (mensagem: string) =>
  dinheiroTexto(mensagem).refine((v) => dec(v).gt(0), 'O valor precisa ser maior que zero');

/** Dinheiro ≥ 0 com o padrão `'0.00'` (acréscimo, desconto, juros, multa). */
const dinheiroZero = z.preprocess(
  (v) => (v === undefined || v === null || v === '' ? '0' : v),
  dinheiroTexto('Valor inválido'),
);

/**
 * Dinheiro ≥ 0 opcional: ausente, nulo ou vazio fica `undefined` (os juros e a multa da baixa: sem eles, a API grava a
 * sugestão do `jurosMulta` no receber e zero no pagar; o zero informado dispensa de propósito, F4-Q16 = D309).
 */
const dinheiroOpcional = z.preprocess(
  (v) => (v === undefined || v === null || v === '' ? undefined : v),
  dinheiroTexto('Valor inválido').optional(),
);

/** A competência (ERP 14.2): o mês `aaaa-mm` ou o dia 1 `aaaa-mm-01`, gravada como o dia 1 (`ck_*_competencia`). */
export const competenciaCampo = z
  .string('Informe a competência')
  .trim()
  .regex(/^\d{4}-(0[1-9]|1[0-2])(-01)?$/, 'Competência inválida: use o mês (aaaa-mm)')
  .transform((v) => `${v.slice(0, 7)}-01`);

/** O motivo do cancelamento e do estorno (`varchar(255)`, obrigatório). */
const motivo = z
  .string('Informe o motivo')
  .trim()
  .min(3, 'Informe o motivo (pelo menos 3 letras)')
  .max(255, 'Motivo com até 255 caracteres');

/**
 * Uma parcela da conta lançada no ERP (MD 3.9.5): o número é a posição na lista. O desconto não passa do valor mais o
 * acréscimo (`ck_parcelas_financeiras_valores`), e o código de barras ou PIX é guardado como veio (a leitura é do
 * `lerCodigoPagamento`).
 */
export const parcelaContaSchema = z
  .object({
    vencimento: dataCampo,
    valor: dinheiroPositivo('Informe o valor da parcela'),
    acrescimo: dinheiroZero,
    desconto: dinheiroZero,
    codigoBarrasPix: textoOpcional(CODIGO_BARRAS_PIX_MAX),
    observacao: textoOpcional(255),
  })
  .refine((p) => dec(p.desconto).lte(dec(p.valor).plus(dec(p.acrescimo))), {
    message: 'O desconto passa do valor da parcela',
    path: ['desconto'],
  });
export type ParcelaConta = z.infer<typeof parcelaContaSchema>;
export type ParcelaContaEntrada = z.input<typeof parcelaContaSchema>;

/**
 * A conta lançada no ERP (ERP 14.2, 14.3; MD 3.9.4): o cabeçalho e de 1 a 120 parcelas (a grade que o
 * `dividirParcelas` gera e o usuário edita). O tipo (pagar ou receber) é o da rota; a origem é `manual`; o
 * `valor_total` é a soma das parcelas (`totalParcelas`). `versao` é a lida, na alteração (409 se outra gravação passou
 * no meio).
 */
export const contaFinanceiraSchema = z.object({
  versao: z.number().int().min(0).optional(),
  pessoaId: z.uuid('Escolha a pessoa'),
  descricao: textoObrigatorio(150, 'Informe a descrição'),
  documento: textoOpcional(40),
  lojaId: z.uuid('Escolha a loja'),
  planoContasId: z.uuid('Escolha o plano de contas'),
  dataLancamento: dataCampo,
  competencia: competenciaCampo,
  formaPagamentoId: uuidOpcional,
  observacoes: textoOpcional(2000),
  parcelas: z
    .array(parcelaContaSchema)
    .min(1, 'Informe pelo menos uma parcela')
    .max(PARCELAS_MAXIMO_CONTA, `Até ${PARCELAS_MAXIMO_CONTA} parcelas`),
});
export type ContaFinanceira = z.infer<typeof contaFinanceiraSchema>;
export type ContaFinanceiraEntrada = z.input<typeof contaFinanceiraSchema>;

/** O `valor_total` da conta: Σ `valor` das parcelas, sem acréscimo nem desconto (MD 3.9.4). */
export function totalParcelas(parcelas: readonly { valor: string }[]): string {
  return decTexto(
    parcelas.reduce((soma, p) => soma.plus(dec(p.valor)), dec(0)),
    2,
  );
}

/** Os juros e a multa não passam do valor pago mais o desconto (o abatido nunca negativo; os ausentes contam zero). */
const abatidoNaoNegativo = (b: { valorPago: string; juros?: string; multa?: string; desconto: string }) =>
  dec(b.valorPago)
    .minus(dec(b.juros ?? 0))
    .minus(dec(b.multa ?? 0))
    .plus(dec(b.desconto))
    .gte(0);

/**
 * A baixa de uma parcela (ERP 14.4; MD 3.9.6): o valor pago menor que o saldo é a baixa parcial. Aqui só o que não
 * depende da parcela: os juros e a multa não passam do valor pago mais o desconto (`ck_baixas_financeiras_abatido`,
 * o abatido nunca negativo), o mesmo limite do `limitarJurosMulta` (com os juros e a multa sugeridos, o corpo aceito
 * aqui grava os mesmos valores lá). Juros e multa ausentes = a sugestão da API (F4-B8: o modal do ERP sempre manda o
 * que mostrou, editado ou não). O teto pelo saldo (`maximoValorPago`) e a data não futura no fuso da loja são da API,
 * que conhece a parcela.
 */
export const baixaParcelaSchema = z
  .object({
    versao: z.number().int().min(0).optional(),
    dataPagamento: dataCampo,
    valorPago: dinheiroPositivo('Informe o valor pago'),
    juros: dinheiroOpcional,
    multa: dinheiroOpcional,
    desconto: dinheiroZero,
    contaCorrenteId: z.uuid('Escolha a conta corrente'),
    formaPagamentoId: uuidOpcional,
    observacao: textoOpcional(255),
    imprimirRecibo: z.boolean().default(false),
  })
  .refine(abatidoNaoNegativo, { message: 'Os juros e a multa passam do valor pago', path: ['valorPago'] });
export type BaixaParcela = z.infer<typeof baixaParcelaSchema>;
export type BaixaParcelaEntrada = z.input<typeof baixaParcelaSchema>;

/**
 * **Quitar selecionadas** (ERP 14.2): a mesma data e a mesma conta corrente, uma baixa por parcela pelo **saldo** de
 * cada uma, sem juros, multa nem desconto (quem quer cobrar juros baixa a parcela sozinha, com o modal). As parcelas
 * não se repetem; uma já quitada ou cancelada no meio recusa o lote inteiro (F4-B8).
 */
export const baixaLoteSchema = z.object({
  // Em minúsculas, como o banco devolve: a API casa o id do corpo com o da parcela lida e trava pela ordem do texto.
  parcelaIds: z
    .array(z.uuid('Parcela inválida').transform((id) => id.toLowerCase()))
    .min(1, 'Selecione pelo menos uma parcela')
    .max(PARCELAS_MAXIMO_LOTE, `Até ${PARCELAS_MAXIMO_LOTE} parcelas por vez`)
    .refine((ids) => new Set(ids).size === ids.length, {
      message: 'Parcela repetida',
    }),
  dataPagamento: dataCampo,
  contaCorrenteId: z.uuid('Escolha a conta corrente'),
  formaPagamentoId: uuidOpcional,
  observacao: textoOpcional(255),
});
export type BaixaLote = z.infer<typeof baixaLoteSchema>;
export type BaixaLoteEntrada = z.input<typeof baixaLoteSchema>;

/**
 * A **baixa por compensação** (`origem = compensacao`; F4-B8, F4-Q10 = D303): o crédito do cliente (a conta a pagar de
 * origem `credito_cliente`, o excedente que ele pagou a mais) abate uma parcela a receber **da mesma pessoa**, sem
 * dinheiro na conta corrente. O `valor` sai do crédito e paga a parcela como um valor pago (os juros e a multa antes do
 * principal, como na baixa); não passa do saldo do crédito nem do teto da parcela (a API confere). As duas baixas nascem
 * juntas e se estornam juntas.
 */
export const compensacaoSchema = z
  .object({
    versao: z.number().int().min(0).optional(),
    creditoParcelaId: z.uuid('Escolha o crédito do cliente'),
    dataPagamento: dataCampo,
    valor: dinheiroPositivo('Informe o valor a compensar'),
    juros: dinheiroOpcional,
    multa: dinheiroOpcional,
    desconto: dinheiroZero,
    observacao: textoOpcional(255),
  })
  .refine((c) => abatidoNaoNegativo({ ...c, valorPago: c.valor }), {
    message: 'Os juros e a multa passam do valor compensado',
    path: ['valor'],
  });
export type Compensacao = z.infer<typeof compensacaoSchema>;
export type CompensacaoEntrada = z.input<typeof compensacaoSchema>;

/** Estornar a baixa (ERP 14.4, `*.estornar`): o motivo é obrigatório e fica na original (`motivo_estorno`). */
export const estornoBaixaSchema = z.object({ motivo });
export type EstornoBaixa = z.infer<typeof estornoBaixaSchema>;

/** Cancelar a parcela sem baixa válida (ERP 14.2, `*.excluir`): o motivo vai para `motivo_cancelamento`. */
export const cancelamentoParcelaSchema = z.object({ versao: z.number().int().min(0).optional(), motivo });
export type CancelamentoParcela = z.infer<typeof cancelamentoParcelaSchema>;
