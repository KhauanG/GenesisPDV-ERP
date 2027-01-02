/** Formas de pagamento (ERP 10.2; MD 3.10.1). As regras abaixo repetem os CHECKs da tabela com mensagem por campo. */
import { z } from 'zod';
import {
  dinheiroOpcional,
  percentualCampo,
  textoObrigatorio,
  textoOpcional,
  uuidOpcional,
  vazioParaNulo,
  type MetadadosRegistro,
} from './campos.js';
import { SITUACOES_ATIVO } from './estrutura.js';
import { paginacaoQuerySchema } from './paginacao.js';

export const TIPOS_FORMA_PAGAMENTO = [
  'dinheiro',
  'cartao_credito',
  'cartao_debito',
  'pix',
  'crediario',
  'credito_funcionario',
  'vale',
  'vale_alimentacao',
  'vale_refeicao',
  'boleto',
  'cheque',
  'consumo_interno',
  'outros',
] as const;
export type TipoFormaPagamento = (typeof TIPOS_FORMA_PAGAMENTO)[number];

export const ROTULOS_TIPO_FORMA: Record<TipoFormaPagamento, string> = {
  dinheiro: 'Dinheiro',
  cartao_credito: 'Cartão de crédito',
  cartao_debito: 'Cartão de débito',
  pix: 'PIX',
  crediario: 'Crediário / caderneta',
  credito_funcionario: 'Crédito funcionário',
  vale: 'Vale compra',
  vale_alimentacao: 'Vale alimentação',
  vale_refeicao: 'Vale refeição',
  boleto: 'Boleto',
  cheque: 'Cheque',
  consumo_interno: 'Consumo interno / avaria',
  outros: 'Outros',
};

export const INTEGRACOES_FORMA = ['nenhuma', 'tef', 'pos_externo', 'pix_dinamico', 'pix_estatico'] as const;
export const ROTULOS_INTEGRACAO_FORMA: Record<(typeof INTEGRACOES_FORMA)[number], string> = {
  nenhuma: 'Nenhuma',
  tef: 'TEF',
  pos_externo: 'Maquininha (POS)',
  pix_dinamico: 'PIX dinâmico (PSP)',
  pix_estatico: 'PIX estático (chave da loja)',
};

export const USOS_FORMA = ['pdv', 'totem', 'menu_digital'] as const;

export const ORDENACOES_FORMAS_PAGAMENTO = ['descricao', 'ordem', 'tipo_forma', 'ativa'] as const;

export const filtroFormasPagamentoSchema = paginacaoQuerySchema.extend({
  descricao: z.string().trim().max(40).optional(),
  uso: z.enum(USOS_FORMA).optional(),
  situacao: z.enum(SITUACOES_ATIVO).default('ativos'),
  lojaId: z.uuid().optional(),
});
export type FiltroFormasPagamento = z.infer<typeof filtroFormasPagamentoSchema>;

const camposForma = z.object({
  descricao: textoObrigatorio(40, 'Informe a descrição'),
  ordem: z.coerce.number().int().min(0).max(9999).default(0),
  tipoForma: z.enum(TIPOS_FORMA_PAGAMENTO).default('outros'),
  meioPagamentoFiscal: z.string().regex(/^\d{2}$/, 'Escolha o meio de pagamento fiscal'),
  descricaoFiscal: textoOpcional(60),
  integracao: z.enum(INTEGRACOES_FORMA).default('nenhuma'),
  tipoPinpad: z.preprocess(vazioParaNulo, z.enum(['virtual', 'fisico']).nullable().default(null)),
  /**
   * Lojas em que a forma vale (C8b, O9a/D25; MD 3.10.1 `formas_pagamento_lojas`). Vazio = todas as lojas, inclusive
   * as que forem criadas depois. Desce só ao caixa dessas lojas; tirar uma loja tira a forma do caixa dela.
   */
  lojaIds: z
    .array(z.uuid())
    .max(500)
    .default([])
    .transform((l) => [...new Set(l)]),
  taxaPct: percentualCampo.default('0.0000'),
  diasRecebimento: z.coerce.number().int().min(0).max(3650).default(0),
  contaCorrenteId: uuidOpcional,
  planoContasId: uuidOpcional,
  /** Nova senha de liberação (texto, vira hash argon2id); vazio = mantém a atual. */
  senhaLiberacao: z.preprocess(
    vazioParaNulo,
    z.string().min(4, 'Use ao menos 4 caracteres').max(60).nullable().default(null),
  ),
  removerSenhaLiberacao: z.boolean().default(false),
  sempreZeradoPdv: z.boolean().default(false),
  lancaQuitada: z.boolean().default(true),
  permiteTroco: z.boolean().default(false),
  eBoleto: z.boolean().default(false),
  exigePessoa: z.boolean().default(false),
  ativa: z.boolean().default(true),
  abrirGaveta: z.boolean().default(false),
  usaPdv: z.boolean().default(true),
  usaTotem: z.boolean().default(false),
  usaMenuDigital: z.boolean().default(false),
  creditoFuncionario: z.boolean().default(false),
  permiteParcelar: z.boolean().default(false),
  parcelasMaximo: z.coerce.number().int().min(1, 'De 1 a 48').max(48, 'De 1 a 48').default(1),
  parcelaValorMinimo: dinheiroOpcional,
  geraQrcodePix: z.boolean().default(false),
  aPrazo: z.boolean().default(false),
  valeCompra: z.boolean().default(false),
  exigeDadosPos: z.boolean().default(false),
  restringeIdadeMinima: z.boolean().default(false),
  /** O caixa pede a liberação de um supervisor (PIN) para lançar a forma (C8b, O9a; PDV 16 e 31.3). */
  exigeSupervisor: z.boolean().default(false),
});

type CamposForma = z.output<typeof camposForma>;

/** Tipos que nunca dão troco (O23; `ck_formas_pagamento_troco`). */
export const TIPOS_SEM_TROCO = ['cartao_credito', 'cartao_debito', 'pix'] as const;

export function regrasFormaPagamento(v: CamposForma, ctx: z.RefinementCtx): void {
  const erro = (campo: keyof CamposForma, message: string) =>
    ctx.addIssue({ code: 'custom', path: [campo], message });
  if (v.meioPagamentoFiscal === '99' && !v.descricaoFiscal) {
    erro('descricaoFiscal', 'Obrigatória com o meio 99 (Outros)');
  }
  if (v.integracao === 'tef' && !v.tipoPinpad) erro('tipoPinpad', 'Escolha o tipo de pinpad do TEF');
  if (v.integracao !== 'tef' && v.tipoPinpad) erro('tipoPinpad', 'Só para formas com TEF');
  if (v.exigeDadosPos && v.integracao !== 'pos_externo')
    erro('exigeDadosPos', 'Só com integração Maquininha (POS)');
  if (!v.permiteParcelar && v.parcelasMaximo !== 1) erro('parcelasMaximo', 'Sem parcelamento, use 1');
  if (v.aPrazo && (!v.exigePessoa || v.lancaQuitada)) {
    erro('aPrazo', 'Venda a prazo exige pessoa e não pode lançar quitada');
  }
  if (v.creditoFuncionario && (!v.exigePessoa || v.lancaQuitada)) {
    erro('creditoFuncionario', 'Crédito funcionário exige pessoa e não pode lançar quitada');
  }
  if (v.eBoleto && !v.exigePessoa) erro('eBoleto', 'Boleto exige pessoa');
  if (v.tipoForma === 'consumo_interno') {
    if (v.meioPagamentoFiscal !== '90')
      erro('meioPagamentoFiscal', 'Consumo interno usa o meio 90 (Sem pagamento)');
    if (!v.lancaQuitada) erro('lancaQuitada', 'Consumo interno lança quitada');
    if (!v.planoContasId) erro('planoContasId', 'Escolha a conta de despesa');
    if (v.permiteTroco) erro('permiteTroco', 'Consumo interno não dá troco');
    if (v.abrirGaveta) erro('abrirGaveta', 'Consumo interno não abre a gaveta');
    if (v.exigePessoa) erro('exigePessoa', 'Consumo interno não exige pessoa');
  }
  // O23 (dono, 1C): troco só no dinheiro; cartão e PIX, e o que passa pela maquininha, TEF ou PIX, não passam do total
  // (`ck_formas_pagamento_troco`). Forma personalizada sem integração segue a flag (padrão desligada).
  if (
    v.permiteTroco &&
    (v.integracao !== 'nenhuma' || TIPOS_SEM_TROCO.includes(v.tipoForma as (typeof TIPOS_SEM_TROCO)[number]))
  ) {
    erro('permiteTroco', 'Cartão, PIX e formas pela maquininha não dão troco');
  }
  if (v.senhaLiberacao && v.removerSenhaLiberacao)
    erro('senhaLiberacao', 'Informe a senha ou remova, não os dois');
}

/**
 * Os tipos em que a forma pode ser **a prazo** (F4-B15b; F4-Q5 = D298): o crediário (a caderneta), o crédito do
 * funcionário e o boleto, que geram a conta a receber da pessoa. Nas outras (`outros` inclusive), a venda a prazo
 * geraria a conta com a regra de outro tipo (o prazo, a taxa e o crédito do cliente).
 */
export const TIPOS_FORMA_A_PRAZO = ['crediario', 'credito_funcionario', 'boleto'] as const;

/**
 * As marcas do financeiro que não mudam depois que a forma foi usada em venda (F4-B15b; F4-Q5 = D298): o gerador do
 * financeiro (F4-B15) lê o cadastro atual para decidir se a venda gera crédito do cliente, boleto ou conta quitada, e o
 * retroativo (F4-B19) tem de dar o mesmo resultado que a integração online deu. O `lanca_quitada` é também o snapshot do
 * pagamento (as vendas antigas seguem o dele), mas a troca no meio deixaria vendas do mesmo cadastro em regras opostas.
 */
export const MARCAS_FORMA_USADA = ['aPrazo', 'creditoFuncionario', 'eBoleto', 'lancaQuitada'] as const;
export type MarcaFormaUsada = (typeof MARCAS_FORMA_USADA)[number];

/** A mensagem das marcas travadas da forma já usada em venda (F4-B15b), na API e na tela. */
export const MENSAGEM_MARCA_FORMA_USADA =
  'A forma já foi usada em venda: esta marca não muda mais. Para outra regra, crie uma forma nova e inative esta.';

/**
 * As marcas incoerentes com o tipo (F4-B15b; F4-Q5 = D298), pelo campo: a prazo só nos `TIPOS_FORMA_A_PRAZO`; o
 * crédito do funcionário só no tipo dele; o boleto só no boleto. Na criação, pelo zod; na alteração, a API confere só o
 * que mudou (o tipo ou a marca), para a forma antiga incoerente e já usada (as duas travadas) continuar editável.
 */
export function incoerenciasMarcasForma(
  v: Pick<CamposForma, 'tipoForma' | 'aPrazo' | 'creditoFuncionario' | 'eBoleto'>,
): Partial<Record<'aPrazo' | 'creditoFuncionario' | 'eBoleto', string>> {
  const r: Partial<Record<'aPrazo' | 'creditoFuncionario' | 'eBoleto', string>> = {};
  if (v.aPrazo && !(TIPOS_FORMA_A_PRAZO as readonly string[]).includes(v.tipoForma))
    r.aPrazo = 'A prazo só nos tipos crediário, crédito do funcionário e boleto';
  if (v.creditoFuncionario && v.tipoForma !== 'credito_funcionario')
    r.creditoFuncionario = 'Crédito funcionário só no tipo crédito do funcionário';
  if (v.eBoleto && v.tipoForma !== 'boleto') r.eBoleto = 'Boleto só no tipo boleto';
  return r;
}

export const criarFormaPagamentoSchema = camposForma.superRefine((v, ctx) => {
  regrasFormaPagamento(v, ctx);
  for (const [campo, message] of Object.entries(incoerenciasMarcasForma(v)))
    ctx.addIssue({ code: 'custom', path: [campo], message });
});
export type CriarFormaPagamentoEntrada = z.input<typeof criarFormaPagamentoSchema>;
export const alterarFormaPagamentoSchema = camposForma
  .extend({ versao: z.number().int() })
  .superRefine(regrasFormaPagamento);
export type AlterarFormaPagamentoEntrada = z.input<typeof alterarFormaPagamentoSchema>;

export interface FormaPagamentoResumo {
  id: string;
  descricao: string;
  ordem: number;
  tipoForma: TipoFormaPagamento;
  usaPdv: boolean;
  usaTotem: boolean;
  usaMenuDigital: boolean;
  /** Lojas em que a forma vale (C8b); vazio = todas. */
  lojas: Array<{ id: string; codigo: number; nome: string }>;
  ativa: boolean;
  versao: number;
}

export interface FormaPagamentoDetalhe
  extends MetadadosRegistro, Omit<CamposForma, 'senhaLiberacao' | 'removerSenhaLiberacao'> {
  senhaLiberacaoDefinida: boolean;
  /**
   * A forma já foi usada em algum pagamento de venda (F3-B51; D238): o `tipo_forma` não muda mais (a comissão, o tipo
   * do movimento de estoque e os relatórios leem o tipo do cadastro, e o Reprocessar tem de dar o mesmo resultado). A
   * tela desabilita o campo com a explicação; a API recusa com 422 no campo `tipoForma`. Desde o F4-B15b, também as
   * marcas do financeiro (`MARCAS_FORMA_USADA`).
   */
  usadaEmVenda: boolean;
}

/** A mensagem do campo `tipoForma` da forma já usada em venda (F3-B51; D238), na API e na tela. */
export const MENSAGEM_TIPO_FORMA_USADA =
  'A forma já foi usada em venda: o tipo não muda mais. Para outro tipo, crie uma forma nova e inative esta.';

/** Opções dos seletores do formulário (`GET /formas-pagamento/opcoes`). */
export interface OpcoesFormaPagamento {
  meiosFiscais: Array<{ codigo: string; descricao: string; ativo: boolean }>;
  contasCorrentes: Array<{ id: string; descricao: string; lojaId: string | null }>;
  planosContas: Array<{ id: string; codigo: string; nome: string; tipo: string }>;
}
