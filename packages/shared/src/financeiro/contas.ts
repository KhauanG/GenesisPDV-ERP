/**
 * Contas a pagar e a receber (Fase 4, F4-B7; ERP 14.1 a 14.3 e 14.5; MD 3.9.4, 3.9.5; README da API › decisão 314): os
 * contratos das rotas `/contas-pagar` e `/contas-receber` (a listagem por parcela com os filtros e os totais, o detalhe
 * da conta, a gravação com as parcelas e os anexos, a renegociação e o aviso do código de barras), usados pela API e
 * pelo ERP. Dinheiro sempre em **texto decimal** (ADR-05); as datas são o dia `aaaa-mm-dd` no fuso da loja da conta.
 */
import { z } from 'zod';
import {
  dataCampo,
  textoObrigatorio,
  textoOpcional,
  uuidOpcional,
  type MetadadosRegistro,
} from '../campos.js';
import { dec, decTexto } from '../decimal.js';
import { paginacaoQuerySchema } from '../paginacao.js';
import { FILTROS_TREINO } from '../vendas.js';
import type { BaixaParcelaDetalhe } from './baixas.js';
import { lerCodigoPagamento } from './codigo-pagamento.js';
import type { NaturezaPlanoContas, TipoPlanoContas } from './planos-contas.js';
import {
  competenciaCampo,
  contaFinanceiraSchema,
  ORIGENS_CONTA_EXCLUIVEL,
  ORIGENS_CONTA_INTEGRACAO,
  ORIGENS_CONTA_VALOR_EDITAVEL,
  parcelaContaSchema,
  PARCELAS_MAXIMO_CONTA,
  PARCELAS_MAXIMO_LOTE,
  SITUACOES_PARCELA_EXIBIDAS,
  type OrigemContaFinanceira,
  type SituacaoParcelaExibida,
  type SituacaoParcelaFinanceira,
  type TipoContaFinanceira,
} from './contratos.js';

/** A chave da exportação de cada listagem (`GET /contas-pagar/exportacao`, `GET /contas-receber/exportacao`). */
export const EXPORTACAO_CONTAS: Record<TipoContaFinanceira, string> = {
  pagar: 'contas-pagar',
  receber: 'contas-receber',
};

/** O recurso das permissões de cada tipo (`contas_pagar.ver`, `contas_receber.baixar`…; F4-Q13 = D306). */
export const RECURSO_CONTAS: Record<TipoContaFinanceira, 'contas_pagar' | 'contas_receber'> = {
  pagar: 'contas_pagar',
  receber: 'contas_receber',
};

/**
 * O filtro **Origem** (ERP 14.2 e 14.3, que corrige a lista do Nuvem3): o pagar tem Manual, Recebimento, NF-e e
 * Recorrência; o receber, Venda PDV e Venda ERP (a venda pelo número do caixa: o 0 é o ERP), Recorrência, Manual e
 * Integração. A renegociação e a importação das contas em aberto entram nos dois. **Integração** junta as outras origens
 * automáticas (o caixa, a baixa interna, o estorno, a devolução, o crédito do cliente e as integrações externas).
 */
export const ORIGENS_FILTRO_CONTA = [
  'manual',
  'recebimento',
  'nota_entrada',
  'venda_pdv',
  'venda_erp',
  'recorrencia',
  'renegociacao',
  'importacao',
  'integracao',
] as const;
export type OrigemFiltroConta = (typeof ORIGENS_FILTRO_CONTA)[number];

export const ORIGENS_FILTRO_POR_TIPO: Record<TipoContaFinanceira, readonly OrigemFiltroConta[]> = {
  pagar: ['manual', 'recebimento', 'nota_entrada', 'recorrencia', 'renegociacao', 'importacao', 'integracao'],
  receber: ['venda_pdv', 'venda_erp', 'recorrencia', 'manual', 'renegociacao', 'importacao', 'integracao'],
};

export const ROTULOS_ORIGEM_FILTRO_CONTA: Record<OrigemFiltroConta, string> = {
  manual: 'Manual',
  recebimento: 'Recebimento',
  nota_entrada: 'NF-e',
  venda_pdv: 'Venda PDV',
  venda_erp: 'Venda ERP',
  recorrencia: 'Recorrência',
  renegociacao: 'Renegociação',
  importacao: 'Importação',
  integracao: 'Integração',
};

/** As origens gravadas que cada opção "Integração" do filtro junta (as que não têm opção própria). */
export const ORIGENS_INTEGRACAO_FILTRO = [
  'sessao_caixa',
  'fechamento_caixa',
  'baixa_interna',
  'estorno_venda',
  'devolucao',
  'recebimento_crediario',
  'credito_cliente',
  'integracao',
] as const satisfies readonly OrigemContaFinanceira[];

/** A situação padrão do filtro (ERP 14.2): Em aberto, Atrasada e Parcialmente paga. */
export const SITUACOES_FILTRO_PADRAO = [
  'em_aberto',
  'atrasada',
  'parcial',
] as const satisfies readonly SituacaoParcelaExibida[];

const vazioIndefinido = (v: unknown) => (v === '' || v === null ? undefined : v);
const uuidFiltro = z.preprocess(vazioIndefinido, z.uuid().optional());
const dataFiltro = z.preprocess(vazioIndefinido, dataCampo.optional());
const booleanoFiltro = z
  .preprocess(vazioIndefinido, z.enum(['true', 'false']).default('false'))
  .transform((v) => v === 'true');

/**
 * Os filtros da listagem (ERP 14.2 e 14.3; uma linha por parcela). A **Situação** é a multisseleção em texto separado
 * por vírgula (`situacoes=em_aberto,atrasada`): ausente é o padrão (`SITUACOES_FILTRO_PADRAO`) e `todas` tira o filtro.
 * O **Vencimento** sem as duas datas é o mês atual no fuso da empresa (a API completa; `todosVencimentos=true` tira o
 * filtro). A loja de treino fica de fora por padrão (`treino`), e a loja escolhida aparece mesmo sendo de treino.
 */
export const filtroContasSchema = paginacaoQuerySchema
  .extend({
    /** Favorecido (pagar) ou cliente (receber) e descrição: nome, documento da pessoa, descrição ou nº do documento. */
    busca: z.preprocess(vazioIndefinido, z.string().trim().max(150).optional()),
    pessoaId: uuidFiltro,
    /** Inclui os filhos (o plano sintético filtra as analíticas abaixo dele). */
    planoContasId: uuidFiltro,
    situacoes: z
      .preprocess(vazioIndefinido, z.string().trim().max(200).optional())
      .transform((t) =>
        t === undefined ? [...SITUACOES_FILTRO_PADRAO] : t === 'todas' ? [] : [...new Set(t.split(','))],
      )
      .pipe(z.array(z.enum(SITUACOES_PARCELA_EXIBIDAS, 'Situação inválida'))),
    vencimentoInicial: dataFiltro,
    vencimentoFinal: dataFiltro,
    todosVencimentos: booleanoFiltro,
    pagamentoInicial: dataFiltro,
    pagamentoFinal: dataFiltro,
    lojaId: uuidFiltro,
    treino: z.preprocess(vazioIndefinido, z.enum(FILTROS_TREINO).default('excluir')),
    origem: z.preprocess(vazioIndefinido, z.enum(ORIGENS_FILTRO_CONTA, 'Origem inválida').optional()),
    /** A conta corrente das baixas válidas da parcela. */
    contaCorrenteId: uuidFiltro,
    /** A forma da parcela (ou a da conta). */
    formaPagamentoId: uuidFiltro,
  })
  .refine((f) => !f.vencimentoInicial || !f.vencimentoFinal || f.vencimentoInicial <= f.vencimentoFinal, {
    message: 'O vencimento inicial é depois do final',
    path: ['vencimentoInicial'],
  })
  .refine((f) => !f.pagamentoInicial || !f.pagamentoFinal || f.pagamentoInicial <= f.pagamentoFinal, {
    message: 'A data de pagamento inicial é depois da final',
    path: ['pagamentoInicial'],
  });
export type FiltroContas = z.infer<typeof filtroContasSchema>;

/** O mês de uma data (`aaaa-mm-dd`): o primeiro e o último dia (o padrão do Vencimento na listagem). */
export function mesDaData(dia: string): { inicio: string; fim: string } {
  const [ano, mes] = dia.split('-').map(Number) as [number, number];
  const ultimo = new Date(Date.UTC(ano, mes, 0)).getUTCDate();
  const mm = String(mes).padStart(2, '0');
  return { inicio: `${ano}-${mm}-01`, fim: `${ano}-${mm}-${String(ultimo).padStart(2, '0')}` };
}

/** Uma linha da listagem: a parcela com o cabeçalho da conta (ERP 14.2, 14.3). */
export interface ParcelaContaLinha {
  parcelaId: string;
  contaId: string;
  contaCodigo: number;
  origem: OrigemContaFinanceira;
  pessoaId: string | null;
  pessoaNome: string | null;
  descricao: string;
  documento: string | null;
  planoContasId: string;
  planoContasCodigo: string;
  planoContasNome: string;
  numero: number;
  quantidadeParcelas: number;
  vencimento: string;
  /** O Total da coluna: o valor líquido (valor + acréscimo − desconto). */
  valorLiquido: string;
  valorPago: string;
  saldo: string;
  /** A gravada. */
  situacao: SituacaoParcelaFinanceira;
  /** A exibida: a Atrasada no lugar de Em aberto, Parcial e Boleto enviado vencidas (no fuso da loja). */
  situacaoExibida: SituacaoParcelaExibida;
  dataPagamento: string | null;
  lojaId: string;
  lojaNome: string;
  formaPagamentoId: string | null;
  formaPagamentoDescricao: string | null;
  vendaId: string | null;
  vendaNumeroExibicao: string | null;
  codigoBarrasPix: string | null;
  /** A versão da parcela (o cancelamento e a baixa conferem). */
  versao: number;
}

/** O rodapé: as somas das linhas filtradas (todas as páginas). */
export interface TotaisContas {
  quantidade: number;
  total: string;
  pago: string;
  saldo: string;
}

export interface ListagemContas {
  itens: ParcelaContaLinha[];
  total: number;
  pagina: number;
  tamanho: number | 'todos';
  totais: TotaisContas;
  /** O período de vencimento aplicado (o mês atual quando a tela não mandou as datas); nulo sem filtro. */
  vencimento: { inicio: string | null; fim: string | null } | null;
}

/** Uma parcela no detalhe da conta (o formulário da ERP 14.2). */
export interface ParcelaContaDetalhe {
  id: string;
  versao: number;
  numero: number;
  quantidadeParcelas: number;
  vencimento: string;
  valor: string;
  acrescimo: string;
  desconto: string;
  valorLiquido: string;
  valorPago: string;
  saldo: string;
  situacao: SituacaoParcelaFinanceira;
  situacaoExibida: SituacaoParcelaExibida;
  dataPagamento: string | null;
  formaPagamentoId: string | null;
  codigoBarrasPix: string | null;
  observacao: string | null;
  canceladaEm: string | null;
  motivoCancelamento: string | null;
  renegociadaEmContaId: string | null;
  renegociadaEmContaCodigo: number | null;
  /** Tem baixa válida: não muda, não se cancela, não se exclui (estorne antes). */
  comBaixa: boolean;
  /** As baixas da parcela, na ordem em que foram gravadas (as estornadas e os estornos inclusive; F4-B8). */
  baixas: BaixaParcelaDetalhe[];
}

/** Uma parcela que a renegociação substituiu (no detalhe da conta de origem `renegociacao`). */
export interface ParcelaRenegociada {
  parcelaId: string;
  contaId: string;
  contaCodigo: number;
  numero: number;
  quantidadeParcelas: number;
  vencimento: string;
  valorLiquido: string;
  valorPago: string;
  /** O saldo que entrou na renegociação (o valor líquido menos o já pago). */
  saldo: string;
}

/** Um anexo da conta (boleto, nota, comprovante: PDF ou imagem até 10 MB; o conteúdo pelo `GET /arquivos/:id/conteudo`). */
export interface AnexoConta {
  id: string;
  nomeOriginal: string;
  tipoMime: string;
  tamanhoBytes: number;
  criadoEm: string;
}

/** O que a tela pode mudar na conta (as regras da ERP 14.2 pela origem). */
export interface EdicaoConta {
  /** Valor, quantidade, acréscimo e desconto das parcelas (a manual, a recorrência e a renegociação). */
  valores: boolean;
  /** A pessoa e a loja (as mesmas origens). */
  pessoaLoja: boolean;
  /** A exclusão (só a manual e a recorrência, sem baixa válida). */
  excluir: boolean;
  /** O cancelamento de parcela (nunca a origem automática da integração). */
  cancelar: boolean;
}

export interface ContaFinanceiraDetalhe extends MetadadosRegistro {
  codigo: number;
  tipo: TipoContaFinanceira;
  origem: OrigemContaFinanceira;
  origemId: string | null;
  pessoaId: string | null;
  pessoaNome: string | null;
  descricao: string;
  documento: string | null;
  lojaId: string;
  lojaNome: string;
  planoContasId: string;
  planoContasCodigo: string;
  planoContasNome: string;
  dataLancamento: string;
  /** O dia 1 do mês (`aaaa-mm-01`). */
  competencia: string;
  formaPagamentoId: string | null;
  formaPagamentoDescricao: string | null;
  /** O snapshot da forma quando a conta nasceu (F4-Q5 = D298). */
  contaCorrentePrevistaId: string | null;
  taxaPct: string | null;
  diasRecebimento: number | null;
  valorTotal: string;
  vendaId: string | null;
  vendaNumeroExibicao: string | null;
  cobrancaRecorrenteId: string | null;
  observacoes: string | null;
  parcelas: ParcelaContaDetalhe[];
  renegociadas: ParcelaRenegociada[];
  anexos: AnexoConta[];
  edicao: EdicaoConta;
  /** Os avisos da gravação (o código de barras/PIX divergente); só na resposta do POST e do PUT. */
  avisos?: string[];
}

/** O que cada origem deixa a tela mudar (ERP 14.2, "Origem automática"; o trigger da 0036 confere o valor de novo). */
export function edicaoDaOrigem(origem: OrigemContaFinanceira): EdicaoConta {
  const valores = (ORIGENS_CONTA_VALOR_EDITAVEL as readonly string[]).includes(origem);
  return {
    valores,
    pessoaLoja: valores,
    excluir: (ORIGENS_CONTA_EXCLUIVEL as readonly string[]).includes(origem),
    cancelar: !(ORIGENS_CONTA_INTEGRACAO as readonly string[]).includes(origem),
  };
}

/** Anexos por conta (o formulário tem a lista; cada um até 10 MB). */
export const ANEXOS_MAXIMO_CONTA = 20;

/**
 * A gravação da conta pelo ERP (ERP 14.2, 14.3): o `contaFinanceiraSchema` com os anexos (ids de envios do
 * `POST /arquivos` com o destino do tipo; a lista inteira: o que sai é desvinculado) e a confirmação da duplicidade
 * provável (409 `DUPLICIDADE_PROVAVEL` sem ela).
 */
export const gravacaoContaSchema = contaFinanceiraSchema.extend({
  anexoIds: z
    .array(z.uuid('Anexo inválido'))
    .max(ANEXOS_MAXIMO_CONTA, `Até ${ANEXOS_MAXIMO_CONTA} anexos`)
    .default([])
    .refine((ids) => new Set(ids.map((id) => id.toLowerCase())).size === ids.length, {
      message: 'Anexo repetido',
    }),
  confirmarDuplicidade: z.boolean().default(false),
});
export type GravacaoConta = z.infer<typeof gravacaoContaSchema>;
export type GravacaoContaEntrada = z.input<typeof gravacaoContaSchema>;

/**
 * A alteração (`PUT`): a versão lida é obrigatória (409 se outra gravação passou) e a pessoa pode ser nula (a conta da
 * integração sem pessoa, que só muda vencimento, código, plano e observações). As parcelas são as da conta **na mesma
 * ordem** (a posição é o número): a de baixa válida, a cancelada e a renegociada voltam como estão.
 */
export const alteracaoContaSchema = gravacaoContaSchema.extend({
  versao: z.number().int().min(0),
  pessoaId: z.uuid('Escolha a pessoa').nullable(),
});
export type AlteracaoConta = z.infer<typeof alteracaoContaSchema>;
export type AlteracaoContaEntrada = z.input<typeof alteracaoContaSchema>;

/** Dinheiro ≥ 0 em texto (os juros e o desconto da renegociação). */
const dinheiroZero = z.preprocess(
  (v) => (v === undefined || v === null || v === '' ? '0' : v),
  z
    .string('Valor inválido')
    .trim()
    .regex(/^\d{1,13}([.,]\d{1,2})?$/, 'Valor inválido: use até 2 casas decimais, sem sinal')
    .transform((v) => decTexto(v.replace(',', '.'), 2)),
);

/**
 * A renegociação (ERP 14.2, "Renegociação"; `contas_*.criar` e `contas_*.editar`): parcelas em aberto ou parcialmente
 * pagas **da mesma pessoa** viram uma conta nova (origem `renegociacao`) com as parcelas novas. O total é a soma dos
 * saldos mais os juros, menos o desconto, e a soma dos valores das parcelas novas tem de bater com ele. As antigas
 * ficam Renegociadas, com o vínculo (a parcial guarda as baixas, só o saldo entra).
 */
export const renegociacaoSchema = z
  .object({
    parcelaIds: z
      .array(z.uuid('Parcela inválida'))
      .min(1, 'Selecione pelo menos uma parcela')
      .max(PARCELAS_MAXIMO_LOTE, `Até ${PARCELAS_MAXIMO_LOTE} parcelas por vez`)
      .refine((ids) => new Set(ids.map((id) => id.toLowerCase())).size === ids.length, {
        message: 'Parcela repetida',
      }),
    descricao: textoObrigatorio(150, 'Informe a descrição'),
    documento: textoOpcional(40),
    lojaId: z.uuid('Escolha a loja'),
    planoContasId: z.uuid('Escolha o plano de contas'),
    dataLancamento: dataCampo,
    competencia: competenciaCampo,
    formaPagamentoId: uuidOpcional,
    observacoes: textoOpcional(2000),
    juros: dinheiroZero,
    desconto: dinheiroZero,
    parcelas: z
      .array(parcelaContaSchema)
      .min(1, 'Informe pelo menos uma parcela')
      .max(PARCELAS_MAXIMO_CONTA, `Até ${PARCELAS_MAXIMO_CONTA} parcelas`),
  })
  .refine((r) => !(dec(r.juros).gt(0) && dec(r.desconto).gt(0)), {
    message: 'Informe os juros ou o desconto, não os dois',
    path: ['desconto'],
  });
export type Renegociacao = z.infer<typeof renegociacaoSchema>;
export type RenegociacaoEntrada = z.input<typeof renegociacaoSchema>;

/** O total da renegociação: Σ saldos + juros − desconto (o que as parcelas novas somam). */
export function totalRenegociacao(saldos: readonly string[], juros: string, desconto: string): string {
  return decTexto(
    saldos
      .reduce((s, v) => s.plus(dec(v)), dec(0))
      .plus(dec(juros))
      .minus(dec(desconto)),
    2,
  );
}

/**
 * O aviso do código de barras/PIX da parcela (ERP 14.5: "preenche a parcela se vazia, ou alerta se divergir"): o
 * código guardado como veio; aqui só o que a tela e a API avisam. O código que não se lê (o texto livre) também é
 * avisado, mas não recusa a gravação. `hoje` é o dia na loja da conta (o ciclo do fator de vencimento).
 */
export function avisoCodigoPagamento(
  parcela: { numero: number; vencimento: string; valor: string; acrescimo?: string; desconto?: string },
  codigo: string | null | undefined,
  hoje: string,
): string | null {
  if (!codigo?.trim()) return null;
  const lido = lerCodigoPagamento(codigo, hoje);
  const onde = `Parcela ${parcela.numero}`;
  if (lido.tipo === 'invalido') return `${onde}: código de barras/PIX não reconhecido (${lido.motivo}).`;
  const liquido = dec(parcela.valor)
    .plus(dec(parcela.acrescimo ?? 0))
    .minus(dec(parcela.desconto ?? 0));
  const divergencias: string[] = [];
  if (lido.valor !== null && !dec(lido.valor).eq(liquido))
    divergencias.push(
      `o valor do código é ${decTexto(lido.valor, 2)} e o da parcela, ${decTexto(liquido, 2)}`,
    );
  if (lido.tipo === 'boleto' && lido.vencimento !== null && lido.vencimento !== parcela.vencimento)
    divergencias.push(`o vencimento do boleto é ${lido.vencimento} e o da parcela, ${parcela.vencimento}`);
  return divergencias.length ? `${onde}: ${divergencias.join('; ')}.` : null;
}

/** Os rótulos de cada tipo (a pessoa da conta e o título da tela). */
export const ROTULO_TIPO_CONTA: Record<TipoContaFinanceira, { pessoa: string; titulo: string }> = {
  pagar: { pessoa: 'Fornecedor', titulo: 'Contas a pagar' },
  receber: { pessoa: 'Cliente', titulo: 'Contas a receber' },
};

/** Um plano de contas das opções das contas (a árvore do tipo da conta e a de passivo). */
export interface PlanoOpcaoConta {
  id: string;
  codigo: string;
  nome: string;
  tipo: TipoPlanoContas;
  natureza: NaturezaPlanoContas;
  /** Nulo só nas raízes. */
  paiId: string | null;
  ativo: boolean;
  /** As lojas em que vale (`planos_contas_lojas`); vazio = todas. */
  lojaIds: string[];
}

/** Uma forma de pagamento das opções das contas. */
export interface FormaOpcaoConta {
  id: string;
  descricao: string;
  tipoForma: string;
  ativa: boolean;
}

/** Uma conta corrente das opções das contas (o filtro Conta corrente, das baixas). */
export interface ContaCorrenteOpcaoConta {
  id: string;
  descricao: string;
  /** `null` = da empresa (sem loja). */
  lojaId: string | null;
  ativa: boolean;
}

/**
 * `GET /contas-pagar/opcoes` e `GET /contas-receber/opcoes` (F4-B9; `contas_*.ver`): o que os filtros e o formulário
 * das contas leem, sem pedir `plano_contas.ver`, `formas_pagamento.ver` nem `contas_correntes.ver`. Os planos são a
 * árvore do tipo da conta (receita no receber, despesa no pagar) e a de passivo (Valores a repassar), com as sintéticas
 * (o filtro inclui os filhos) e as inativas (o filtro de um título antigo); o formulário oferece só o
 * `planoAceitoNaConta`. As formas são todas as da empresa (o filtro do receber mostra até as de consumo interno, dos
 * títulos migrados, ERP 14.3); o formulário oferece só a `formaAceitaNaConta`. As contas correntes são as que o usuário
 * vê (a da empresa só para quem vê todas as lojas).
 */
export interface OpcoesContas {
  planos: PlanoOpcaoConta[];
  formas: FormaOpcaoConta[];
  contasCorrentes: ContaCorrenteOpcaoConta[];
}

/** O tipo do plano de cada tipo de conta (o passivo, Valores a repassar, vale nos dois). */
export const TIPO_PLANO_DA_CONTA: Record<TipoContaFinanceira, TipoPlanoContas> = {
  pagar: 'despesa',
  receber: 'receita',
};

/**
 * O plano que o lançamento aceita (ERP 14.2; a mesma regra do `conferirPlanoConta` da API): analítico, ativo, do tipo
 * da conta ou de passivo, e permitido na loja (`planos_contas_lojas` vazio ou com a loja).
 */
export function planoAceitoNaConta(
  plano: Pick<PlanoOpcaoConta, 'tipo' | 'natureza' | 'ativo' | 'lojaIds'>,
  tipo: TipoContaFinanceira,
  lojaId: string | null,
): boolean {
  return (
    plano.natureza === 'analitica' &&
    plano.ativo &&
    (plano.tipo === TIPO_PLANO_DA_CONTA[tipo] || plano.tipo === 'passivo') &&
    (!plano.lojaIds.length || (!!lojaId && plano.lojaIds.includes(lojaId)))
  );
}

/** A forma que o lançamento aceita como prevista: ativa e fora do consumo interno (ERP 10.2, 14.3). */
export const formaAceitaNaConta = (forma: Pick<FormaOpcaoConta, 'tipoForma' | 'ativa'>): boolean =>
  forma.ativa && forma.tipoForma !== 'consumo_interno';

/**
 * O que o código de barras/PIX preenche na parcela (ERP 14.5: "preenche a parcela se vazia, ou alerta se divergir"):
 * o valor e o vencimento lidos, só nos campos vazios da parcela (o divergente fica como está e o
 * `avisoCodigoPagamento` avisa). O código que não se lê não preenche nada.
 */
export function preenchimentoPeloCodigo(
  parcela: { vencimento: string; valor: string },
  codigo: string | null | undefined,
  hoje: string,
): { vencimento?: string; valor?: string } {
  if (!codigo?.trim()) return {};
  const lido = lerCodigoPagamento(codigo, hoje);
  if (lido.tipo === 'invalido') return {};
  const r: { vencimento?: string; valor?: string } = {};
  // Vazio ou zero (o texto do campo, com a vírgula: sem dígito de 1 a 9).
  if (!/[1-9]/.test(parcela.valor) && lido.valor !== null) r.valor = decTexto(lido.valor, 2);
  if (!parcela.vencimento.trim() && lido.tipo === 'boleto' && lido.vencimento !== null)
    r.vencimento = lido.vencimento;
  return r;
}
