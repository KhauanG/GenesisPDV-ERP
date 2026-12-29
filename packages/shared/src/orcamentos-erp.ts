/**
 * Orçamentos no ERP (ERP 15.1; MD 3.11.1; Fase 3, F3-B61; D116, D252, D255, D256; README da API › decisão 290, do ERP
 * › decisão 131): a situação derivada no fuso da loja, os contratos do cadastro (`/orcamentos`) e a conta dos totais.
 *
 * - **Situação (derivada, nunca gravada):** `cancelado` → Cancelado; `convertido` → Convertido; `aberto` com
 *   `valido_ate` antes de hoje **no fuso da loja** → Expirado; `aberto` com `respondido` `aprovado`/`recusado` →
 *   Respondido – aprovado/recusado; senão → Aberto. A virada do dia é a da loja, não a do servidor (sem tarefa).
 * - **Totais (uma conta só):** `subtotal_bruto`, `desconto_valor` e `total` saem do `calcularVenda` do F3-B54, na tela e
 *   no servidor ({@link calcularOrcamento}), sobre as linhas que o servidor precificou pelo cadastro (a regra de preço do
 *   caixa). O orçamento não tem frete, acréscimo nem o desconto padrão do cliente: o desconto do orçamento é o do
 *   usuário, no total (R$ ou %) e por item (R$ ou %, gravado em R$).
 * - **Itens:** casam pelo `id` na edição (o removido recebe `excluido_em`); a sequência do item novo e a do reordenado
 *   ficam acima da maior já usada (os excluídos contam), e a tela numera na exibição (a `sequencia` não é 1..N).
 */
import { z } from 'zod';
import {
  dataCampo,
  emailOpcional,
  textoObrigatorio,
  textoOpcional,
  vazioParaNulo,
  type MetadadosRegistro,
} from './campos.js';
import { dec, decTexto, type Valor } from './decimal.js';
import { paginacaoQuerySchema } from './paginacao.js';
import {
  cabeNoLimiteDesconto,
  calcularVenda,
  motivoQuantidadeInvalida,
  type DescontoInformado,
  type MedidaDescontoVenda,
  type OrigemPrecoItem,
  type VendaCalculada,
} from './venda-calculo.js';
import { descontoInformadoSchema, numeroDecimalVenda, PRECOS_CONVERSAO_ORCAMENTO } from './vendas.js';

// ---------------------------------------------------------------------------------------------------------------
// Situação

/** `orcamentos.status` (`ck_orcamentos_status`): "expirado" não é status (MD 3.11.1). */
export const STATUS_ORCAMENTO_ERP = ['aberto', 'convertido', 'cancelado'] as const;
export type StatusOrcamento = (typeof STATUS_ORCAMENTO_ERP)[number];

/** `orcamentos.respondido` (`ck_orcamentos_respondido`): marcado à mão no ERP (o link público fica para depois, D116). */
export const RESPOSTAS_ORCAMENTO_ERP = ['nao', 'aprovado', 'recusado'] as const;
export type RespostaOrcamento = (typeof RESPOSTAS_ORCAMENTO_ERP)[number];

export const ROTULOS_RESPOSTA_ORCAMENTO: Record<RespostaOrcamento, string> = {
  nao: 'Sem resposta',
  aprovado: 'Aprovado',
  recusado: 'Recusado',
};

/** A situação exibida (ERP 15.1), na ordem do filtro da listagem. */
export const SITUACOES_ORCAMENTO = [
  'aberto',
  'aprovado',
  'recusado',
  'expirado',
  'convertido',
  'cancelado',
] as const;
export type SituacaoOrcamento = (typeof SITUACOES_ORCAMENTO)[number];

export const ROTULOS_SITUACAO_ORCAMENTO: Record<SituacaoOrcamento, string> = {
  aberto: 'Aberto',
  aprovado: 'Respondido – aprovado',
  recusado: 'Respondido – recusado',
  expirado: 'Expirado',
  convertido: 'Convertido',
  cancelado: 'Cancelado',
};

/** A data de calendário (`aaaa-mm-dd`) do instante no fuso (o da loja: `lojas.fuso_horario`). */
export function dataNoFuso(agora: Date, fuso = 'America/Sao_Paulo'): string {
  const partes = new Intl.DateTimeFormat('en-CA', {
    timeZone: fuso,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(agora);
  const p = (t: string) => partes.find((x) => x.type === t)!.value;
  return `${p('year')}-${p('month')}-${p('day')}`;
}

/** `valido_ate` (a coluna gerada `data + dias_validade`): a validade que a tela mostra antes de gravar. */
export function validadeOrcamento(data: string, diasValidade: number): string {
  const d = new Date(`${data}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + diasValidade);
  return d.toISOString().slice(0, 10);
}

/**
 * A situação do orçamento (ERP 15.1; MD 3.11.1), com `hoje` = a data de hoje no fuso da loja ({@link dataNoFuso}).
 * Vale `valido_ate` = hoje (0 dia de validade = válido só no dia); expira na virada para o dia seguinte da loja.
 */
export function situacaoOrcamento(
  o: { status: string; respondido: string; validoAte: string },
  hoje: string,
): SituacaoOrcamento {
  if (o.status === 'cancelado') return 'cancelado';
  if (o.status === 'convertido') return 'convertido';
  if (o.validoAte < hoje) return 'expirado';
  if (o.respondido === 'aprovado') return 'aprovado';
  if (o.respondido === 'recusado') return 'recusado';
  return 'aberto';
}

// ---------------------------------------------------------------------------------------------------------------
// A conta (uma só: o `calcularVenda` do F3-B54)

/** Uma linha precificada pelo cadastro (a prévia do servidor), o que a conta do orçamento lê. */
export interface LinhaCalculoOrcamento {
  sequencia: number;
  quantidade: Valor;
  precoTabela: Valor;
  valorBruto: Valor;
  origemPreco: OrigemPrecoItem;
  /** O desconto do item (R$ ou % do bruto); gravado em R$ (`itens_orcamento.desconto_item`). */
  descontoItem?: DescontoInformado | null;
  /** O combo (kit) entra como uma linha só: o desconto do item é recusado nele, como na venda (dê-o no total). */
  combo?: boolean;
}

export interface OrcamentoCalculado {
  /** A conta inteira (o limite de desconto do usuário é conferido nela, `vendaCabeNoLimite`). */
  calculo: VendaCalculada;
  /** `subtotal_bruto` ("Total bruto"): Σ valor bruto. */
  subtotalBruto: string;
  /** Σ desconto dos itens (fica em cada `desconto_item`). */
  descontoItens: string;
  /** `desconto_valor`: o desconto no total, em R$ (calculado quando em %). */
  descontoValor: string;
  /** `desconto_tipo` e `desconto_pct` do desconto no total (nulos sem desconto). */
  descontoTipo: 'valor' | 'percentual' | null;
  descontoPct: string | null;
  /** `total` ("Total líquido") = subtotal − descontos dos itens − desconto no total. */
  total: string;
  /** Por linha, na ordem: o `desconto_item` em R$ e o `valor_total` (bruto − desconto do item). */
  itens: { sequencia: number; descontoItem: string; valorTotal: string }[];
}

/**
 * Os totais do orçamento pelo `calcularVenda` (F3-B54): sem frete, acréscimo nem desconto do cliente; o desconto no
 * total é o do operador (conta no limite do usuário). Recusa com `ErroCalculoVenda` o que a venda recusaria (o desconto
 * que zera um item, o desconto no combo, o desconto no total acima do máximo).
 */
export function calcularOrcamento(
  linhas: readonly LinhaCalculoOrcamento[],
  descontoTotal: DescontoInformado | null,
): OrcamentoCalculado {
  // O desconto zerado ("0" na tela, 0,00 no banco) é "sem desconto": o `calcularVenda` recusaria o zero informado.
  const informado = (d: DescontoInformado | null | undefined): DescontoInformado | null =>
    d && dec('valor' in d ? d.valor : d.percentual).gt(0) ? d : null;
  descontoTotal = informado(descontoTotal);
  const calculo = calcularVenda({
    itens: linhas.map((l) => ({
      sequencia: l.sequencia,
      quantidade: l.quantidade,
      precoTabela: l.precoTabela,
      valorBruto: l.valorBruto,
      origemPreco: l.origemPreco,
      descontoItem: informado(l.descontoItem),
      kitGrupoId: l.combo ? `combo-${l.sequencia}` : null,
    })),
    descontoTotal,
  });
  const tipo = descontoTotal === null ? null : 'percentual' in descontoTotal ? 'percentual' : 'valor';
  return {
    calculo,
    subtotalBruto: calculo.subtotalBruto,
    descontoItens: calculo.descontoItens,
    descontoValor: calculo.descontoTotal,
    descontoTipo: tipo,
    descontoPct:
      tipo === 'percentual' ? decTexto((descontoTotal as { percentual: Valor }).percentual, 4) : null,
    total: calculo.total,
    itens: calculo.itens.map((i) => ({
      sequencia: i.sequencia,
      descontoItem: i.descontoItem,
      valorTotal: decTexto(dec(i.valorBruto).minus(dec(i.descontoItem)), 2),
    })),
  };
}

/**
 * O valor bruto da linha do combo no orçamento: `arred2(combos × preço do kit)`, o `valor` do `expandirCombo` com as
 * posições no padrão (o orçamento não guarda a troca de componente; o caixa expande o combo ao importar). A quantidade
 * de combos é inteira.
 */
export function valorBrutoComboOrcamento(precoKit: Valor, quantidade: Valor): string | { motivo: string } {
  const motivo = motivoQuantidadeInvalida(quantidade, false);
  if (motivo) return { motivo };
  const bruto = dec(quantidade).times(dec(precoKit)).toDecimalPlaces(2);
  if (bruto.lt(dec('0.01'))) return { motivo: 'Quantidade × preço resulta em R$ 0,00.' };
  return decTexto(bruto, 2);
}

// ---------------------------------------------------------------------------------------------------------------
// O limite de desconto do usuário (ERP 15.1 › Limite de desconto; README da API › decisão 290)

/** O desconto que já estava no orçamento gravado sobre a base dele (o % efetivo = desconto ÷ base). */
export interface MedidaDescontoGravada {
  desconto: Valor;
  base: Valor;
}

/**
 * A referência do limite na revisão e no Duplicar: o desconto do orçamento gravado (o R$ e o % efetivo), no total e por linha da conta
 * nova (na mesma ordem dela). A linha sem item gravado correspondente (item novo, ou o produto ou a variação trocados)
 * fica nula: o desconto dela é novo.
 */
export interface ReferenciaLimiteOrcamento {
  /** (Σ desconto dos itens + desconto no total) ÷ total bruto do orçamento gravado. */
  total: MedidaDescontoGravada;
  itens: readonly (MedidaDescontoGravada | null)[];
}

/**
 * Monta a {@link ReferenciaLimiteOrcamento} do orçamento gravado para as linhas da conta nova (`id` = o item gravado que
 * a linha continua; nulo = item novo). A base do item gravado é o bruto dele (`valor_total + desconto_item`).
 */
export function referenciaLimiteOrcamento(
  gravado: {
    subtotalBruto: Valor;
    descontoValor: Valor;
    itens: ReadonlyArray<{
      id: string;
      produtoId: string;
      variacaoId: string | null;
      descontoItem: Valor;
      valorTotal: Valor;
    }>;
  },
  linhas: ReadonlyArray<{ id: string | null; produtoId: string; variacaoId: string | null }>,
): ReferenciaLimiteOrcamento {
  const porId = new Map(gravado.itens.map((i) => [i.id, i]));
  const descontoItens = gravado.itens.reduce((t, i) => t.plus(dec(i.descontoItem)), dec(0));
  return {
    total: {
      desconto: decTexto(descontoItens.plus(dec(gravado.descontoValor)), 2),
      base: decTexto(gravado.subtotalBruto, 2),
    },
    itens: linhas.map((l) => {
      const g = l.id === null ? undefined : porId.get(l.id);
      if (!g || g.produtoId !== l.produtoId || (g.variacaoId ?? null) !== (l.variacaoId ?? null)) return null;
      return {
        desconto: decTexto(g.descontoItem, 2),
        base: decTexto(dec(g.valorTotal).plus(dec(g.descontoItem)), 2),
      };
    }),
  };
}

const MEIO_CENTAVO = dec('0.005');

/**
 * A medida nova não passa do desconto gravado, **no % efetivo e no valor**: `desconto ÷ base ≤ desconto gravado ÷ base
 * gravada` (em produto cruzado, sem dízima) e `desconto ≤ desconto gravado` (o R$ que quem gravou liberou), os dois com
 * a mesma folga de meio centavo por arredondamento do {@link cabeNoLimiteDesconto}. Só o % deixava o mesmo 30% valer
 * para o item novo ou a quantidade a mais (R$ 30 liberados viravam R$ 630; README da API › decisão 294).
 */
function naoPassaDaGravada(m: MedidaDescontoVenda, g: MedidaDescontoGravada): boolean {
  const desconto = dec(m.desconto);
  if (!desconto.gt(0)) return true;
  const baseGravada = dec(g.base);
  if (!baseGravada.gt(0)) return false;
  const folga = MEIO_CENTAVO.times(m.arredondamentos);
  return (
    desconto.lte(dec(g.desconto).plus(folga)) &&
    desconto.times(baseGravada).lte(dec(g.desconto).times(dec(m.base)).plus(folga.times(baseGravada)))
  );
}

/**
 * O orçamento cabe no limite do usuário sem `vendas.desconto_acima_limite` (ERP 15.1; README da API › decisão 290): cada
 * medida do `vendaCabeNoLimite` (cada item e o total, com a redução do "Alterar preço") cabe no limite do usuário **ou**
 * não passa do desconto que o orçamento gravado já tinha, no % efetivo e no R$ (`referencia`; nula no orçamento novo).
 * Revisar o texto do orçamento em que o gerente deu 12% não pede a liberação de novo; reduzir a quantidade, tirar um
 * item ou baixar o preço com o mesmo desconto em R$ aumenta o % efetivo e pede; acrescentar um item ou aumentar a
 * quantidade com o mesmo % aumenta o R$ e pede. A tela e o servidor usam esta mesma regra.
 */
export function orcamentoCabeNoLimite(
  calc: OrcamentoCalculado,
  limitePct: Valor,
  referencia: ReferenciaLimiteOrcamento | null,
): boolean {
  const cabe = (m: MedidaDescontoVenda, g: MedidaDescontoGravada | null | undefined) =>
    cabeNoLimiteDesconto(m, limitePct) || (!!g && naoPassaDaGravada(m, g));
  return (
    cabe(calc.calculo.limite, referencia?.total) &&
    calc.calculo.itens.every((i, k) => i.limite === null || cabe(i.limite, referencia?.itens[k]))
  );
}

// ---------------------------------------------------------------------------------------------------------------
// Contratos do cadastro (`/orcamentos`)

export const ITENS_ORCAMENTO_MAXIMO = 500;
export const DIAS_VALIDADE_ORCAMENTO_PADRAO = 15;
export const DIAS_VALIDADE_ORCAMENTO_MAX = 365;
export const RESPOSTA_OBSERVACAO_ORCAMENTO_MAX = 500;
export const CONDICOES_PAGAMENTO_ORCAMENTO_MAX = 500;
export const OBSERVACOES_ORCAMENTO_MAX = 2000;

const uuidNulo = z.preprocess(vazioParaNulo, z.uuid().nullable().default(null));

/**
 * Um item como a tela o manda: o servidor precifica pelo cadastro (a regra do caixa, F3-B54) e não aceita conta pronta.
 * - `id`: o item já gravado neste orçamento (a edição casa por ele); nulo = item novo;
 * - `precoManual`: o preço digitado do genérico ou do "Solicita preço" (obrigatório neles) ou, nos demais, o "Alterar
 *   preço" (exige `vendas.alterar_preco`, salvo quando repete o preço gravado do item);
 * - o item gravado que volta com o mesmo produto, a mesma variação e a mesma quantidade **mantém o preço do orçamento**
 *   (revisar não reprecifica o que não mudou; `origem_preco = 'orcamento'`); mudar um deles refaz o preço pelo cadastro;
 * - `descontoItem`: R$ ou % do bruto (gravado em R$); recusado no combo.
 */
export const itemOrcamentoSchema = z.object({
  id: uuidNulo,
  produtoId: z.uuid(),
  variacaoId: uuidNulo,
  quantidade: numeroDecimalVenda,
  precoManual: numeroDecimalVenda.nullable().default(null),
  descontoItem: descontoInformadoSchema.nullable().default(null),
  observacao: textoOpcional(255),
});
export type ItemOrcamento = z.infer<typeof itemOrcamentoSchema>;
export type ItemOrcamentoEntrada = z.input<typeof itemOrcamentoSchema>;

const camposOrcamento = {
  pessoaId: uuidNulo,
  nome: textoObrigatorio(150, 'Informe o nome do cliente'),
  email: emailOpcional,
  telefone: textoOpcional(20),
  data: dataCampo,
  diasValidade: z.coerce
    .number('Informe os dias de validade')
    .int('Dias de validade inteiros')
    .min(0, `Dias de validade de 0 a ${DIAS_VALIDADE_ORCAMENTO_MAX}`)
    .max(DIAS_VALIDADE_ORCAMENTO_MAX, `Dias de validade de 0 a ${DIAS_VALIDADE_ORCAMENTO_MAX}`),
  ativo: z.boolean().default(true),
  vendedorId: uuidNulo,
  descontoTotal: descontoInformadoSchema.nullable().default(null),
  condicoesPagamento: textoOpcional(CONDICOES_PAGAMENTO_ORCAMENTO_MAX),
  observacoes: textoOpcional(OBSERVACOES_ORCAMENTO_MAX),
  itens: z
    .array(itemOrcamentoSchema)
    .min(1, 'Inclua ao menos um item')
    .max(ITENS_ORCAMENTO_MAXIMO, `No máximo ${ITENS_ORCAMENTO_MAXIMO} itens`),
};

/** `POST /orcamentos`: a loja só se escolhe na criação (`tg_orcamentos_filtro_imutavel`). */
export const criarOrcamentoSchema = z.object({ lojaId: z.uuid(), ...camposOrcamento });
export type CriarOrcamento = z.infer<typeof criarOrcamentoSchema>;
export type CriarOrcamentoEntrada = z.input<typeof criarOrcamentoSchema>;

/** `PUT /orcamentos/:id`: o orçamento inteiro, com a `versao` lida pela tela (409 se mudou). */
export const alterarOrcamentoSchema = z.object({
  versao: z.coerce.number().int().min(0),
  ...camposOrcamento,
});
export type AlterarOrcamento = z.infer<typeof alterarOrcamentoSchema>;
export type AlterarOrcamentoEntrada = z.input<typeof alterarOrcamentoSchema>;

/**
 * `POST /orcamentos/previa`: a loja e os itens (com o desconto no total), sem gravar. Com `orcamentoId` (a edição), o
 * item gravado que não mudou de produto, variação nem quantidade mantém o preço do orçamento, como na gravação.
 */
export const previaOrcamentoSchema = z.object({
  lojaId: z.uuid(),
  orcamentoId: uuidNulo,
  descontoTotal: descontoInformadoSchema.nullable().default(null),
  itens: z.array(itemOrcamentoSchema).max(ITENS_ORCAMENTO_MAXIMO).default([]),
});
export type PreviaOrcamentoEntrada = z.input<typeof previaOrcamentoSchema>;

/** `POST /orcamentos/:id/resposta` ("Marcar resposta"): `nao` desfaz a resposta. */
export const marcarRespostaOrcamentoSchema = z.object({
  versao: z.coerce.number().int().min(0),
  respondido: z.enum(RESPOSTAS_ORCAMENTO_ERP),
  observacao: textoOpcional(RESPOSTA_OBSERVACAO_ORCAMENTO_MAX),
});
export type MarcarRespostaOrcamentoEntrada = z.input<typeof marcarRespostaOrcamentoSchema>;

export const MOTIVO_LIBERAR_RESERVA_ORCAMENTO_MIN = 15;
export const MOTIVO_LIBERAR_RESERVA_ORCAMENTO_MAX = 255;

/** `POST /orcamentos/:id/liberar-reserva` (`vendas.cancelar`, D256): o motivo de 15 a 255, como o do vale. */
export const liberarReservaOrcamentoSchema = z.object({
  motivo: z
    .string('Informe o motivo')
    .trim()
    .min(
      MOTIVO_LIBERAR_RESERVA_ORCAMENTO_MIN,
      `Informe o motivo com ${MOTIVO_LIBERAR_RESERVA_ORCAMENTO_MIN} a ${MOTIVO_LIBERAR_RESERVA_ORCAMENTO_MAX} caracteres`,
    )
    .max(
      MOTIVO_LIBERAR_RESERVA_ORCAMENTO_MAX,
      `Informe o motivo com ${MOTIVO_LIBERAR_RESERVA_ORCAMENTO_MIN} a ${MOTIVO_LIBERAR_RESERVA_ORCAMENTO_MAX} caracteres`,
    ),
});
export type LiberarReservaOrcamentoEntrada = z.input<typeof liberarReservaOrcamentoSchema>;

/**
 * `POST /orcamentos/:id/converter` (`orcamentos.converter` e `vendas.criar`; ERP 15.1 › Converter no ERP; F3-B62;
 * D257, D258; README da API › decisão 291): cria o rascunho da venda do ERP com o cliente, os itens, os descontos e as
 * observações, e o orçamento vira Convertido na mesma transação. `precos` é a pergunta "Manter preços do orçamento" ou
 * "Atualizar para os preços atuais" (ausente: manter no válido, atualizar no expirado, que recalcula por padrão); o
 * expirado só converte com `confirmarExpirado`. A `versao` é a lida pela tela (409 se mudou).
 */
export const converterOrcamentoSchema = z.object({
  versao: z.coerce.number().int().min(0),
  precos: z.enum(PRECOS_CONVERSAO_ORCAMENTO).nullable().default(null),
  confirmarExpirado: z.boolean().default(false),
});
export type ConverterOrcamentoEntrada = z.input<typeof converterOrcamentoSchema>;

/** A resposta da conversão: o rascunho criado, que a tela abre. */
export interface ConversaoOrcamento {
  vendaId: string;
  vendaNumeroExibicao: string;
  precos: (typeof PRECOS_CONVERSAO_ORCAMENTO)[number];
}

const vazioIndefinido = (v: unknown) => (v === '' ? undefined : v);
const uuidFiltro = z.preprocess(vazioIndefinido, z.uuid().optional());
const dataFiltro = z.preprocess(vazioIndefinido, z.iso.date('Data inválida').optional());

export const ORDENACOES_ORCAMENTOS = ['codigo', 'nome', 'data', 'total_bruto', 'validade', 'total'] as const;

/**
 * A listagem (ERP 15.1): Nome (do cliente ou o digitado), Data inicial/final (a data do orçamento), Situação (uma ou
 * mais, separadas por vírgula; vazio = todas), Loja e Vendedor. O padrão da tela (últimos 30 dias, Aberto, a loja de
 * contexto) fica na tela: a API sem filtro traz tudo o que a sessão vê.
 */
export const filtroOrcamentosSchema = paginacaoQuerySchema.extend({
  nome: z.string().trim().max(150).optional(),
  codigo: z.preprocess(vazioIndefinido, z.coerce.number().int().min(1).optional()),
  dataInicial: dataFiltro,
  dataFinal: dataFiltro,
  situacoes: z
    .string()
    .optional()
    .transform((t) => (t ? t.split(',').filter(Boolean) : []))
    .pipe(z.array(z.enum(SITUACOES_ORCAMENTO))),
  lojaId: uuidFiltro,
  vendedorId: uuidFiltro,
});
export type FiltroOrcamentos = z.infer<typeof filtroOrcamentosSchema>;

// ---------------------------------------------------------------------------------------------------------------
// Respostas

/** A reserva vigente de um caixa (F3-B60, PDV 24.1): o número do caixa e até quando. */
export interface ReservaOrcamentoErp {
  numeroCaixa: number | null;
  reservadoAte: string;
}

export interface OrcamentoResumo {
  id: string;
  codigo: number;
  lojaId: string;
  lojaNome: string;
  nome: string;
  pessoaId: string | null;
  data: string;
  validoAte: string;
  /** "Total bruto". */
  subtotalBruto: string;
  /** "Total líquido". */
  total: string;
  /** "Respondido?" = `respondido <> 'nao'`. */
  respondido: RespostaOrcamento;
  situacao: SituacaoOrcamento;
  status: StatusOrcamento;
  vendedorId: string | null;
  vendedorNome: string | null;
  origem: 'erp' | 'pdv';
  ativo: boolean;
}

export interface PaginaOrcamentos {
  itens: OrcamentoResumo[];
  total: number;
  pagina: number;
  tamanho: number | 'todos';
}

export interface ItemOrcamentoDetalhe {
  id: string;
  /** A ordem gravada (não é 1..N: a tela numera na exibição). */
  sequencia: number;
  produtoId: string;
  produtoCodigo: number | null;
  produtoTipo: string | null;
  variacaoId: string | null;
  descricao: string;
  unidade: string;
  quantidade: string;
  precoUnitario: string;
  descontoItem: string;
  valorTotal: string;
  observacao: string | null;
}

export interface OrcamentoDetalhe extends OrcamentoResumo, MetadadosRegistro {
  /** O CPF/CNPJ da pessoa do cadastro (só os caracteres), para o documento impresso; nulo sem pessoa. */
  pessoaDocumento: string | null;
  email: string | null;
  telefone: string | null;
  diasValidade: number;
  descontoTipo: 'valor' | 'percentual' | null;
  descontoValor: string;
  descontoPct: string | null;
  condicoesPagamento: string | null;
  observacoes: string | null;
  respondidoEm: string | null;
  respostaObservacao: string | null;
  /** O caixa que criou o orçamento (`origem = 'pdv'`). */
  origemNumeroCaixa: number | null;
  vendaId: string | null;
  vendaNumeroExibicao: string | null;
  convertidoEm: string | null;
  /** A reserva vigente de um caixa (enquanto houver, editar, cancelar, excluir e converter são recusados). */
  reserva: ReservaOrcamentoErp | null;
  /** O fuso da loja (a data e a hora do documento impresso). */
  fuso: string;
  itens: ItemOrcamentoDetalhe[];
}

/** Uma linha precificada pela prévia (o combo é uma linha só, com o preço do kit). */
export interface LinhaPreviaOrcamento {
  descricao: string;
  unidade: string;
  quantidade: string;
  precoTabela: string;
  precoUnitario: string;
  origemPreco: OrigemPrecoItem;
  valorBruto: string;
  combo: boolean;
}

/** O cadastro do produto do item, para as escolhas da linha. */
export interface ProdutoPreviaOrcamento {
  id: string;
  codigo: number;
  nome: string;
  tipo: string;
  unidade: string;
  fracionavel: boolean;
  /** O genérico e o "Solicita preço" exigem o preço digitado. */
  pedePreco: boolean;
  variacoes: { id: string; nome: string }[];
}

/**
 * `POST /orcamentos/previa`: as linhas pelo cadastro (uma por item, na ordem), sem gravar. `itens` nulo quando a
 * precificação recusa (`erro`, com o item da tela quando é dele); o cadastro volta mesmo assim. Os totais a tela
 * calcula ao vivo por {@link calcularOrcamento}, sobre estas linhas.
 */
export interface PreviaOrcamento {
  itens: LinhaPreviaOrcamento[] | null;
  erro: { mensagem: string; item: number | null } | null;
  produtos: ProdutoPreviaOrcamento[];
}

/** `GET /orcamentos/opcoes`: os vendedores (o perfil Vendedor não tem `usuarios.ver`) e o limite de desconto. */
export interface OpcoesOrcamento {
  vendedores: { id: string; codigo: number; nome: string }[];
  limiteDescontoPct: string;
  /** O "hoje" da loja (a data padrão do orçamento novo). */
  hoje: string | null;
}

/**
 * O texto do "Copiar texto" (D116: sem envio por e-mail nem link público; o usuário cola no WhatsApp à mão): o número,
 * a loja, o cliente, os itens, os totais, a validade e as condições. Sem dado do cadastro da pessoa além do nome.
 */
export function textoOrcamento(
  o: Pick<
    OrcamentoDetalhe,
    | 'codigo'
    | 'lojaNome'
    | 'nome'
    | 'data'
    | 'validoAte'
    | 'subtotalBruto'
    | 'descontoValor'
    | 'total'
    | 'condicoesPagamento'
    | 'observacoes'
  > & {
    itens: ReadonlyArray<
      Pick<ItemOrcamentoDetalhe, 'descricao' | 'quantidade' | 'unidade' | 'valorTotal' | 'descontoItem'>
    >;
  },
): string {
  const reais = (v: Valor) => {
    const [inteiro, centavos] = dec(v).abs().toFixed(2).split('.') as [string, string];
    return `R$ ${inteiro.replace(/\B(?=(\d{3})+(?!\d))/g, '.')},${centavos}`;
  };
  const data = (d: string) => d.slice(0, 10).split('-').reverse().join('/');
  const qtd = (q: string) => dec(q).toString().replace('.', ',');
  const descontoItens = o.itens.reduce((t, i) => t.plus(dec(i.descontoItem)), dec(0));
  const linhas = [
    `*Orçamento ${o.codigo}* - ${o.lojaNome}`,
    `Cliente: ${o.nome}`,
    `Data: ${data(o.data)} - válido até ${data(o.validoAte)}`,
    '',
    ...o.itens.map((i) => `${qtd(i.quantidade)} ${i.unidade} ${i.descricao} = ${reais(i.valorTotal)}`),
    '',
    `Subtotal: ${reais(dec(o.subtotalBruto).minus(descontoItens))}`,
    ...(dec(o.descontoValor).gt(0) ? [`Desconto: ${reais(o.descontoValor)}`] : []),
    `*Total: ${reais(o.total)}*`,
    ...(o.condicoesPagamento ? ['', `Condições: ${o.condicoesPagamento}`] : []),
    ...(o.observacoes ? ['', o.observacoes] : []),
  ];
  return linhas.join('\n');
}
