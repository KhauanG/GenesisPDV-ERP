/**
 * Contas correntes (Fase 4, F4-B5; ERP 14.7; MD 3.9.2, 3.9.3; README da API › decisão 312): os contratos das rotas
 * `/contas-correntes` (o cadastro, o extrato, o lançamento manual e a transferência) usados pela API e pelo ERP.
 * Dinheiro sempre em **texto decimal** (nunca `number`: ADR-05), normalizado para 2 casas; as datas são o dia
 * `aaaa-mm-dd` (a data não futura conta no fuso da loja da conta, na API).
 */
import { z } from 'zod';
import { dataCampo, textoObrigatorio, textoOpcional, uuidOpcional, vazioParaNulo } from '../campos.js';
import type { MetadadosRegistro } from '../campos.js';
import { dec, decTexto } from '../decimal.js';
import { SITUACOES_ATIVO } from '../estrutura.js';
import { paginacaoQuerySchema } from '../paginacao.js';
import { FILTROS_TREINO } from '../vendas.js';
import type { TipoPlanoContas } from './planos-contas.js';
import {
  NATUREZAS_MOVIMENTO_CONTA_CORRENTE,
  type NaturezaMovimentoContaCorrente,
  type OrigemMovimentoContaCorrente,
} from './contratos.js';

/** Os tipos de conta corrente (`ck_contas_correntes_tipo`); só o `caixa` dispensa o banco (`ck_contas_correntes_banco`). */
export const TIPOS_CONTA_CORRENTE = [
  'caixa',
  'conta_corrente',
  'poupanca',
  'aplicacao',
  'carteira_digital',
  'adquirente',
] as const;
export type TipoContaCorrente = (typeof TIPOS_CONTA_CORRENTE)[number];

export const ROTULOS_TIPO_CONTA_CORRENTE: Record<TipoContaCorrente, string> = {
  caixa: 'Caixa / cofre',
  conta_corrente: 'Conta corrente',
  poupanca: 'Poupança',
  aplicacao: 'Aplicação',
  carteira_digital: 'Carteira digital',
  adquirente: 'Adquirente (maquininha)',
};

export const ROTULOS_ORIGEM_MOVIMENTO_CONTA_CORRENTE: Record<OrigemMovimentoContaCorrente, string> = {
  baixa: 'Baixa de conta',
  manual: 'Lançamento manual',
  transferencia: 'Transferência',
  sangria: 'Sangria do caixa',
  reforco: 'Reforço do caixa',
  abertura: 'Abertura do caixa',
  estorno: 'Estorno de baixa',
  devolucao: 'Devolução',
};

/** A chave da conta "Caixa – loja" de cada loja (MD 3.9.2; F4-Q3 = D296): o dinheiro do caixa da loja entra nela. */
export const chaveCaixaLoja = (lojaId: string): string => `caixa_loja:${lojaId}`;

/** O período máximo de um extrato (o ERP pede mês a mês; um ano inteiro ainda cabe numa resposta). */
export const EXTRATO_DIAS_MAXIMO = 366;

/**
 * Dinheiro com sinal em texto (`'-150,00'`, `'1234.5'`), até 13 inteiros e 2 casas, normalizado para `'-150.00'`: o
 * saldo inicial pode ser negativo (a conta que começa no cheque especial, ERP 14.7).
 */
const dinheiroComSinal = z
  .string('Informe o saldo')
  .trim()
  .regex(/^-?\d{1,13}([.,]\d{1,2})?$/, 'Valor inválido: use até 2 casas decimais')
  .transform((v) => decTexto(v.replace(',', '.'), 2));

/** Dinheiro > 0 (o valor do lançamento e da transferência). */
const dinheiroPositivo = z
  .string('Informe o valor')
  .trim()
  .regex(/^\d{1,13}([.,]\d{1,2})?$/, 'Valor inválido: use até 2 casas decimais, sem sinal')
  .transform((v) => decTexto(v.replace(',', '.'), 2))
  .refine((v) => dec(v).gt(0), 'O valor precisa ser maior que zero');

/** O código COMPE do banco (`bancos.codigo`, 3 dígitos); vazio → `null`. */
const bancoCodigo = z.preprocess(
  vazioParaNulo,
  z
    .string()
    .trim()
    .regex(/^\d{3}$/, 'Escolha o banco')
    .nullable()
    .default(null),
);

const camposContaCorrente = z.object({
  tipo: z.enum(TIPOS_CONTA_CORRENTE, 'Escolha o tipo').default('conta_corrente'),
  bancoCodigo,
  descricao: textoObrigatorio(60, 'Informe a descrição'),
  agencia: textoOpcional(10),
  agenciaDigito: textoOpcional(2),
  conta: textoOpcional(20),
  contaDigito: textoOpcional(2),
  carteira: textoOpcional(5),
  convenioBoleto: textoOpcional(30),
  chavePix: textoOpcional(77),
  saldoInicial: z.preprocess((v) => (v === undefined || v === null || v === '' ? '0' : v), dinheiroComSinal),
  dataSaldo: dataCampo,
  lojaId: uuidOpcional,
  ativa: z.boolean().default(true),
});

/** O banco é obrigatório fora do `caixa` (`ck_contas_correntes_banco`; ERP 14.7, "caixa dispensa banco"). */
const exigeBanco = <T extends { tipo: TipoContaCorrente; bancoCodigo: string | null }>(c: T) =>
  c.tipo === 'caixa' || c.bancoCodigo !== null;

export const criarContaCorrenteSchema = camposContaCorrente.refine(exigeBanco, {
  message: 'Escolha o banco (só o caixa dispensa)',
  path: ['bancoCodigo'],
});
export type CriarContaCorrente = z.infer<typeof criarContaCorrenteSchema>;
export type CriarContaCorrenteEntrada = z.input<typeof criarContaCorrenteSchema>;

/**
 * A alteração leva a `versao` lida (409 se outra gravação passou no meio) e, para inativar a conta com saldo diferente
 * de zero, `confirmarInativacao: true` (ERP 14.7, "inativar com saldo ≠ 0 pede confirmação"): sem ela a API recusa com
 * 422 `CONFIRMAR_INATIVACAO` e o saldo, e a tela pergunta.
 */
export const alterarContaCorrenteSchema = camposContaCorrente
  .extend({
    versao: z.number().int().min(0),
    confirmarInativacao: z.boolean().default(false),
  })
  .refine(exigeBanco, { message: 'Escolha o banco (só o caixa dispensa)', path: ['bancoCodigo'] });
export type AlterarContaCorrente = z.infer<typeof alterarContaCorrenteSchema>;
export type AlterarContaCorrenteEntrada = z.input<typeof alterarContaCorrenteSchema>;

/**
 * A listagem (ERP 14.7): Descrição, Tipo, Loja e Situação; a loja de treino fica de fora por padrão (plano da Fase 4 ›
 * Padrões, `treino=excluir`), e a loja escolhida aparece mesmo sendo de treino.
 */
export const filtroContasCorrentesSchema = paginacaoQuerySchema.extend({
  descricao: z.string().trim().max(60).optional(),
  tipo: z.preprocess(vazioParaNulo, z.enum(TIPOS_CONTA_CORRENTE).nullish()),
  lojaId: z.preprocess(vazioParaNulo, z.uuid().nullish()),
  situacao: z.preprocess(vazioParaNulo, z.enum(SITUACOES_ATIVO).default('ativos')),
  treino: z.preprocess(vazioParaNulo, z.enum(FILTROS_TREINO).default('excluir')),
});
export type FiltroContasCorrentes = z.infer<typeof filtroContasCorrentesSchema>;

export interface ContaCorrenteResumo {
  id: string;
  descricao: string;
  tipo: TipoContaCorrente;
  bancoCodigo: string | null;
  bancoNome: string | null;
  saldoAtual: string;
  lojaId: string | null;
  lojaNome: string | null;
  ativa: boolean;
  /** A conta das automações (`caixa_interno`, `caixa_loja:<loja>`): não se exclui, não se inativa, não muda de loja. */
  chaveSistema: string | null;
  versao: number;
}

export interface ContaCorrenteDetalhe extends ContaCorrenteResumo, MetadadosRegistro {
  agencia: string | null;
  agenciaDigito: string | null;
  conta: string | null;
  contaDigito: string | null;
  carteira: string | null;
  convenioBoleto: string | null;
  chavePix: string | null;
  saldoInicial: string;
  dataSaldo: string;
  /** Há movimento (então não se exclui, só se inativa). */
  comMovimento: boolean;
}

/** Um banco do seletor (a tabela FEBRABAN/COMPE, os de destaque primeiro). */
export interface BancoOpcao {
  codigo: string;
  nome: string;
  nomeCurto: string | null;
  destaque: number | null;
}

/**
 * As opções do formulário e dos modais: os bancos, as contas correntes ativas que o usuário vê (o destino da
 * transferência) e os planos analíticos ativos do lançamento manual (receita no crédito, despesa no débito, passivo nos
 * dois; quem lança não precisa de `plano_contas.ver`), com as lojas em que valem (`lojaIds`, vazio = todas; MD 3.9.1):
 * a conta de uma loja aceita o plano sem restrição e o da loja dela, e a sem loja só o sem restrição.
 */
export interface OpcoesContaCorrente {
  bancos: BancoOpcao[];
  contas: Array<{ id: string; descricao: string; lojaId: string | null; tipo: TipoContaCorrente }>;
  planos: Array<{ id: string; codigo: string; nome: string; tipo: TipoPlanoContas; lojaIds: string[] }>;
}

/** O período do extrato (`inicio` ≤ `fim`, no máximo `EXTRATO_DIAS_MAXIMO` dias). */
export const extratoContaCorrenteQuerySchema = z
  .object({ inicio: dataCampo, fim: dataCampo })
  .refine((q) => q.inicio <= q.fim, { message: 'O início é depois do fim', path: ['inicio'] })
  .refine(
    (q) =>
      (Date.parse(`${q.fim}T00:00:00Z`) - Date.parse(`${q.inicio}T00:00:00Z`)) / 86_400_000 <
      EXTRATO_DIAS_MAXIMO,
    { message: `Período de até ${EXTRATO_DIAS_MAXIMO} dias`, path: ['fim'] },
  );
export type ExtratoContaCorrenteQuery = z.infer<typeof extratoContaCorrenteQuerySchema>;

/** Uma linha do extrato (ERP 14.7, aba Extrato). */
export interface LinhaExtratoContaCorrente {
  id: string;
  data: string;
  descricao: string;
  natureza: NaturezaMovimentoContaCorrente;
  /** O valor com sinal: positivo na entrada, negativo na saída. */
  valor: string;
  origem: OrigemMovimentoContaCorrente;
  origemId: string | null;
  planoContasId: string | null;
  planoContasCodigo: string | null;
  planoContasNome: string | null;
  /**
   * Anterior à data do saldo: aparece, mas não entra no saldo (`saldo_atual = saldo_inicial + Σ movimentos com data ≥
   * data_saldo`); o `saldo` dela é `null`.
   */
  foraDoSaldo: boolean;
  /** O saldo depois desta linha (o anterior somado às linhas que contam, na ordem do extrato). */
  saldo: string | null;
  /**
   * A outra conta da transferência (a de destino na saída, a de origem na entrada), também a da sangria, do reforço e
   * da abertura lançados pela integração (F4-B16: o cofre e a "Caixa – loja"; F4-B17). A que o usuário não vê (de outra
   * loja, ou sem loja para quem não tem todas) vem sem o id e com a descrição genérica "outra conta corrente".
   */
  contaParId: string | null;
  contaParDescricao: string | null;
  /** O documento da baixa e do estorno: a conta a pagar ou a receber. */
  contaFinanceiraId: string | null;
  contaFinanceiraTipo: 'pagar' | 'receber' | null;
  /**
   * O documento da sangria, do reforço e da abertura: a sessão de caixa; também a da baixa (e do estorno dela) da conta
   * da sessão (F4-B17: dois turnos do mesmo caixa no mesmo dia têm a mesma descrição, e o link os separa) e da quebra
   * e da sobra do fechamento (F4-B18, a sessão do fechamento).
   */
  sessaoCaixaId: string | null;
  usuarioNome: string | null;
}

export interface ExtratoContaCorrente {
  contaCorrenteId: string;
  inicio: string;
  fim: string;
  saldoInicial: string;
  dataSaldo: string;
  /**
   * O saldo antes do `inicio` (sem os movimentos do próprio dia do início): o saldo inicial mais os movimentos de
   * `data_saldo` até a véspera do início.
   */
  saldoAnterior: string;
  totalEntradas: string;
  totalSaidas: string;
  /** O saldo depois da última linha que conta (`saldoAnterior + Σ` das linhas que entram no saldo). */
  saldoFinal: string;
  /** O saldo gravado da conta agora (`saldo_atual`), para comparar com o `saldoFinal` do extrato até hoje. */
  saldoAtual: string;
  linhas: LinhaExtratoContaCorrente[];
}

/** O lançamento manual (ERP 14.7): crédito (entrada) ou débito (saída) com plano analítico e data não futura. */
export const lancamentoContaCorrenteSchema = z.object({
  natureza: z.enum(NATUREZAS_MOVIMENTO_CONTA_CORRENTE, 'Escolha crédito ou débito'),
  valor: dinheiroPositivo,
  data: dataCampo,
  descricao: textoObrigatorio(150, 'Informe a descrição'),
  planoContasId: z.uuid('Escolha o plano de contas'),
});
export type LancamentoContaCorrente = z.infer<typeof lancamentoContaCorrenteSchema>;
export type LancamentoContaCorrenteEntrada = z.input<typeof lancamentoContaCorrenteSchema>;

/** A transferência entre contas (ERP 14.7): dois movimentos ligados, sem plano de contas. */
export const transferenciaContaCorrenteSchema = z
  .object({
    origemContaId: z.uuid('Escolha a conta de origem'),
    destinoContaId: z.uuid('Escolha a conta de destino'),
    valor: dinheiroPositivo,
    data: dataCampo,
    descricao: textoObrigatorio(150, 'Informe a descrição'),
  })
  .refine((t) => t.origemContaId.toLowerCase() !== t.destinoContaId.toLowerCase(), {
    message: 'A conta de destino é a mesma da origem',
    path: ['destinoContaId'],
  });
export type TransferenciaContaCorrente = z.infer<typeof transferenciaContaCorrenteSchema>;
export type TransferenciaContaCorrenteEntrada = z.input<typeof transferenciaContaCorrenteSchema>;

/** A resposta do lançamento e da transferência: o movimento (ou os dois) e o saldo novo da conta da rota. */
export interface ResultadoMovimentoContaCorrente {
  movimentoIds: string[];
  saldoAtual: string;
}
