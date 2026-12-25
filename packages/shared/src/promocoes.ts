/**
 * Promoções (Fase 3, F3-B34; ERP 8.8; MD 3.6.11; PDV 11.4): o contrato do cadastro e o formato de `parametros` por tipo,
 * que é o que desce ao caixa no fluxo `catalogo` e o motor do PDV lê (F3-B35). Dinheiro e percentual vão em **texto**
 * decimal com as casas fixas (`"29.90"`, `"10.0000"`), nunca em número do JSON; `leve` e `pague` são inteiros.
 *
 * O ERP só aceita o que o caixa aplica: a quantidade do item e o papel `brinde` só têm conta no combo (PDV 11.4), e o
 * combo promocional ficou para depois (D78), então hoje as promoções gravam só gatilhos com quantidade 1.
 */
import { z } from 'zod';
import { decimal, textoObrigatorio, uuidOpcional, vazioParaNulo, type MetadadosRegistro } from './campos.js';
import { dec } from './decimal.js';
import { paginacaoQuerySchema } from './paginacao.js';
import {
  dataHoraOpcional,
  DIAS_SEMANA,
  diasSemanaCampo,
  horaCampo,
  quantidadePositiva,
  type ProdutoOpcao,
  type TipoProduto,
} from './produtos.js';

/** Liga as promoções no caixa (ERP 9.3): nasce desligada e com a trava dura do F3-B12 (só com todos os caixas na R4). */
export const CHAVE_PROMOCOES = 'pdv.promocoes';

/** Os tipos do `ck_promocoes_tipo`. */
export const TIPOS_PROMOCAO = [
  'leve_pague',
  'desconto_pct_item',
  'preco_fixo',
  'forma_pagamento',
  'combo',
] as const;
export type TipoPromocao = (typeof TIPOS_PROMOCAO)[number];

export const ROTULOS_TIPO_PROMOCAO: Record<TipoPromocao, string> = {
  leve_pague: 'Leve e pague',
  desconto_pct_item: 'Desconto % no item',
  preco_fixo: 'Preço fixo',
  forma_pagamento: 'Desconto por forma de pagamento',
  combo: 'Combo promocional',
};

/** Os tipos que o ERP grava hoje (D78): o combo promocional tem o contrato pronto, mas nenhum caixa o aplica ainda. */
export const TIPOS_PROMOCAO_DISPONIVEIS: readonly TipoPromocao[] = TIPOS_PROMOCAO.filter(
  (t) => t !== 'combo',
);

/**
 * Tipos que mudam o preço cobrado: criar, editar ou excluir uma promoção deles segue a trava
 * `geral.altera_preco_produto_erp` (README da API › decisões 222 e 262). Hoje são todos; um tipo novo que não mude o
 * preço sai desta lista, e não o contrário.
 */
export const TIPOS_PROMOCAO_MUDAM_PRECO: readonly TipoPromocao[] = TIPOS_PROMOCAO;

export const PAPEIS_ITEM_PROMOCAO = ['gatilho', 'brinde'] as const;
export type PapelItemPromocao = (typeof PAPEIS_ITEM_PROMOCAO)[number];
export const ROTULOS_PAPEL_PROMOCAO: Record<PapelItemPromocao, string> = {
  gatilho: 'Gatilho',
  brinde: 'Brinde',
};

/**
 * Tipos de produto que não entram numa promoção (plano da Fase 3 › Padrões): o combo é vendido pelos componentes, que
 * a promoção não alcança, o casco nunca tem desconto de promoção e a matéria-prima não é vendida.
 */
export const TIPOS_PRODUTO_SEM_PROMOCAO: readonly TipoProduto[] = ['kit', 'vasilhame', 'materia_prima'];

/** Teto de itens por promoção (a categoria cobre os casos maiores). */
export const MAXIMO_ITENS_PROMOCAO = 500;
export const MAXIMO_FAIXAS_PROMOCAO = 20;

// ---------------------------------------------------------------- Parâmetros por tipo (`promocoes.parametros`)

/** 100% ficaria de graça: nenhuma promoção zera o item (líquido mínimo de R$ 0,01, plano › Padrões). */
const pctPromocao = decimal({
  min: 0.0001,
  max: 99.9999,
  casas: 4,
  mensagem: 'Informe um percentual maior que 0 e menor que 100',
});
const precoPromocao = decimal({
  min: 0.01,
  max: 9_999_999_999_999,
  casas: 2,
  mensagem: 'Informe um preço a partir de R$ 0,01',
});
/** Inteiro do formulário (texto) ou da API (número); vazio não vira zero. */
const inteiroPromocao = (min: number, mensagem: string) =>
  z.preprocess(
    (v) => (typeof v === 'string' && /^\s*\d+\s*$/.test(v) ? Number(v) : v),
    z.number(mensagem).int(mensagem).min(min, mensagem).max(999, 'Máximo de 999'),
  );

/** `{leve: 3, pague: 2}`: a cada 3 unidades dos gatilhos, paga 2. */
export const parametrosLevePagueSchema = z
  .object({
    leve: inteiroPromocao(2, 'Informe quantos leva (2 ou mais)'),
    pague: inteiroPromocao(1, 'Informe quantos paga (1 ou mais)'),
  })
  .superRefine((p, ctx) => {
    if (p.pague >= p.leve)
      ctx.addIssue({ code: 'custom', path: ['pague'], message: 'Paga menos do que leva' });
  });

/** `{pct}` = o mesmo % para qualquer quantidade, ou `{faixas: [{qtd, pct}]}` = o % a partir de cada quantidade. */
export const parametrosDescontoPctSchema = z
  .object({
    pct: pctPromocao.optional(),
    faixas: z
      .array(z.object({ qtd: quantidadePositiva, pct: pctPromocao }))
      .min(1, 'Informe ao menos uma faixa')
      .max(MAXIMO_FAIXAS_PROMOCAO, `Máximo de ${MAXIMO_FAIXAS_PROMOCAO} faixas`)
      .optional(),
  })
  .superRefine((p, ctx) => {
    if ((p.pct === undefined) === (p.faixas === undefined))
      ctx.addIssue({
        code: 'custom',
        path: ['pct'],
        message: 'Informe o percentual ou as faixas por quantidade (um dos dois)',
      });
    const vistas = new Set<string>();
    p.faixas?.forEach((f, i) => {
      if (vistas.has(f.qtd))
        ctx.addIssue({ code: 'custom', path: ['faixas', i, 'qtd'], message: 'Quantidade repetida' });
      vistas.add(f.qtd);
    });
  })
  .transform((p) =>
    p.faixas
      ? { faixas: [...p.faixas].sort((a, b) => dec(a.qtd).comparedTo(dec(b.qtd))) }
      : { pct: p.pct as string },
  );

/** `{preco: "9.90"}`: o preço de cada unidade enquanto a promoção vale. */
export const parametrosPrecoFixoSchema = z.object({ preco: precoPromocao });

/** `{forma_pagamento_id, pct}`: uma forma por promoção (PIX e dinheiro são duas promoções). */
export const parametrosFormaPagamentoSchema = z.object({
  forma_pagamento_id: z.uuid('Escolha a forma de pagamento'),
  pct: pctPromocao,
});

/** `{preco}` do conjunto **ou** `{desconto}` em R$ (o combo promocional, D78: ainda não gravável). */
export const parametrosComboSchema = z
  .object({ preco: precoPromocao.optional(), desconto: precoPromocao.optional() })
  .superRefine((p, ctx) => {
    if ((p.preco === undefined) === (p.desconto === undefined))
      ctx.addIssue({
        code: 'custom',
        path: ['preco'],
        message: 'Informe o preço do combo ou o desconto (um dos dois)',
      });
  });

export const PARAMETROS_PROMOCAO = {
  leve_pague: parametrosLevePagueSchema,
  desconto_pct_item: parametrosDescontoPctSchema,
  preco_fixo: parametrosPrecoFixoSchema,
  forma_pagamento: parametrosFormaPagamentoSchema,
  combo: parametrosComboSchema,
} as const satisfies Record<TipoPromocao, z.ZodType>;

export type ParametrosPromocao<T extends TipoPromocao = TipoPromocao> = z.output<
  (typeof PARAMETROS_PROMOCAO)[T]
>;

// ---------------------------------------------------------------- Cadastro (ERP 8.8)

const itemPromocaoSchema = z.object({
  produtoId: uuidOpcional,
  categoriaId: uuidOpcional,
  quantidade: quantidadePositiva.default('1.000'),
  papel: z.enum(PAPEIS_ITEM_PROMOCAO).default('gatilho'),
});
export type ItemPromocao = z.output<typeof itemPromocaoSchema>;

const horaOpcional = z.preprocess(vazioParaNulo, horaCampo.nullable().default(null));

const camposPromocao = z.object({
  nome: textoObrigatorio(60, 'Informe o nome'),
  inicio: dataHoraOpcional,
  fim: dataHoraOpcional,
  diasSemana: diasSemanaCampo,
  horaInicio: horaOpcional,
  horaFim: horaOpcional,
  /**
   * `null` = todas as lojas. A lista vazia é recusada, e não lida como "todas": quem desmarca a última loja (ou edita a
   * promoção de uma loja já excluída) não passa a valer na empresa inteira sem querer.
   */
  lojas: z
    .array(z.uuid())
    .min(1, 'Escolha ao menos uma loja ou marque "Todas as lojas"')
    .max(500)
    .transform((l) => [...new Set(l.map((x) => x.toLowerCase()))])
    .nullable()
    .default(null),
  prioridade: z.coerce
    .number('Informe um número inteiro')
    .int('Informe um número inteiro')
    .min(-9999, 'De -9999 a 9999')
    .max(9999, 'De -9999 a 9999')
    .default(0),
  acumulativa: z.boolean().default(false),
  ativo: z.boolean().default(true),
  itens: z
    .array(itemPromocaoSchema)
    .max(MAXIMO_ITENS_PROMOCAO, `Máximo de ${MAXIMO_ITENS_PROMOCAO} itens; use a categoria`)
    .default([]),
});

/** Um esquema por tipo, com os `parametros` dele. */
const porTipo = <T extends TipoPromocao, E extends z.ZodRawShape>(tipo: T, extra: E) =>
  camposPromocao.extend({ tipo: z.literal(tipo), parametros: PARAMETROS_PROMOCAO[tipo], ...extra });

const uniaoPorTipo = <E extends z.ZodRawShape>(extra: E) =>
  z.discriminatedUnion('tipo', [
    porTipo('leve_pague', extra),
    porTipo('desconto_pct_item', extra),
    porTipo('preco_fixo', extra),
    porTipo('forma_pagamento', extra),
    porTipo('combo', extra),
  ]);

/** O papel e a quantidade do item só entram na conta do combo (PDV 11.4). */
export const usaPapelEQuantidade = (tipo: TipoPromocao): boolean => tipo === 'combo';

/** Sem itens, só o desconto por forma de pagamento vale: é a venda inteira (os itens elegíveis dela). */
export const promocaoSemItensVale = (tipo: TipoPromocao): boolean => tipo === 'forma_pagamento';

function regrasPromocao(
  p: z.output<typeof camposPromocao> & { tipo: TipoPromocao },
  ctx: z.RefinementCtx,
): void {
  const erro = (path: Array<string | number>, message: string) =>
    ctx.addIssue({ code: 'custom', path, message });
  if (!TIPOS_PROMOCAO_DISPONIVEIS.includes(p.tipo))
    erro(['tipo'], 'O combo promocional ainda não está disponível no caixa');
  if (p.inicio && p.fim && Date.parse(p.fim) <= Date.parse(p.inicio))
    erro(['fim'], 'O fim deve ser depois do início');
  if ((p.horaInicio === null) !== (p.horaFim === null))
    erro(
      [p.horaInicio === null ? 'horaInicio' : 'horaFim'],
      'Informe o início e o fim do horário, ou nenhum',
    );
  else if (p.horaInicio !== null && p.horaInicio === p.horaFim)
    erro(['horaFim'], 'O fim deve ser diferente do início');
  if (!p.itens.some((i) => i.papel === 'gatilho') && !promocaoSemItensVale(p.tipo))
    erro(['itens'], 'Informe ao menos um produto ou categoria');
  const vistos = new Set<string>();
  p.itens.forEach((i, n) => {
    if ((i.produtoId === null) === (i.categoriaId === null)) {
      erro(['itens', n, 'produtoId'], 'Informe o produto ou a categoria (um dos dois)');
      return;
    }
    const chave = chaveItemPromocao(i);
    if (vistos.has(chave)) erro(['itens', n, 'produtoId'], 'Item repetido na promoção');
    vistos.add(chave);
    if (usaPapelEQuantidade(p.tipo)) return;
    if (i.papel !== 'gatilho') erro(['itens', n, 'papel'], 'Brinde só no combo promocional');
    if (!dec(i.quantidade).eq(1))
      erro(['itens', n, 'quantidade'], 'A quantidade por item só vale no combo promocional');
  });
}

/** O item da promoção é o alvo e o papel: é por esta chave que a gravação casa o enviado com o gravado. */
export const chaveItemPromocao = (i: {
  produtoId: string | null;
  categoriaId: string | null;
  papel: string;
}): string => `${i.papel}:${i.produtoId ? 'p' : 'c'}:${(i.produtoId ?? i.categoriaId ?? '').toLowerCase()}`;

export const criarPromocaoSchema = uniaoPorTipo({}).superRefine(regrasPromocao);
export type CriarPromocao = z.output<typeof criarPromocaoSchema>;
export type CriarPromocaoEntrada = z.input<typeof criarPromocaoSchema>;
export const alterarPromocaoSchema = uniaoPorTipo({ versao: z.number().int() }).superRefine(regrasPromocao);

// ---------------------------------------------------------------- Situação e textos

export const SITUACOES_PROMOCAO = ['vigente', 'futura', 'encerrada', 'inativa'] as const;
export type SituacaoPromocao = (typeof SITUACOES_PROMOCAO)[number];
export const ROTULOS_SITUACAO_PROMOCAO: Record<SituacaoPromocao, string> = {
  vigente: 'Vigente',
  futura: 'Futura',
  encerrada: 'Encerrada',
  inativa: 'Inativa',
};

/**
 * Situação pelo `ativo` e pela vigência (início e fim, inclusive nas pontas, como o promocional do produto); os dias da
 * semana e o horário não contam: o happy hour de sexta está vigente na segunda. A listagem filtra pela mesma regra em
 * SQL (`promocoes.controller.ts`).
 */
export function situacaoPromocao(
  p: { ativo: boolean; inicio: string | null; fim: string | null },
  agora: Date = new Date(),
): SituacaoPromocao {
  if (!p.ativo) return 'inativa';
  if (p.fim && agora > new Date(p.fim)) return 'encerrada';
  if (p.inicio && agora < new Date(p.inicio)) return 'futura';
  return 'vigente';
}

const numeroBr = (v: string, minimo: number, maximo: number) => {
  const [inteiro = '0', fracao = ''] = dec(v).toFixed(maximo).split('.');
  let casas = fracao;
  while (casas.length > minimo && casas.endsWith('0')) casas = casas.slice(0, -1);
  return `${inteiro.replace(/\B(?=(\d{3})+(?!\d))/g, '.')}${casas ? `,${casas}` : ''}`;
};
const pctBr = (v: string) => `${numeroBr(v, 0, 4)}%`;

/**
 * O que a promoção faz, numa frase ("Leve 3, pague 2"; "A partir de 6: 10%"; "5% em PIX"): listagem, produto e
 * auditoria. `forma` = a descrição da forma de pagamento. Os parâmetros vêm do banco: um que não esteja no formato
 * (gravado por SQL) vira "—" em vez de quebrar a tela.
 */
export function resumoPromocao(tipo: string, parametros: unknown, forma?: string | null): string {
  if (!(TIPOS_PROMOCAO as readonly string[]).includes(tipo)) return '—';
  const lido = PARAMETROS_PROMOCAO[tipo as TipoPromocao].safeParse(parametros);
  if (!lido.success) return '—';
  const p = lido.data;
  if ('leve' in p) return `Leve ${p.leve}, pague ${p.pague}`;
  if ('forma_pagamento_id' in p) return `${pctBr(p.pct)} em ${forma ?? 'forma de pagamento'}`;
  if ('faixas' in p && p.faixas)
    return `A partir de ${p.faixas.map((f) => `${numeroBr(f.qtd, 0, 3)}: ${pctBr(f.pct)}`).join('; de ')}`;
  if ('pct' in p) return pctBr(p.pct);
  if ('desconto' in p && p.desconto !== undefined)
    return `Conjunto com R$ ${numeroBr(p.desconto, 2, 2)} a menos`;
  return `R$ ${numeroBr(p.preco as string, 2, 2)}${tipo === 'combo' ? ' o conjunto' : ''}`;
}

/** "Sex, Sáb · 17:00–19:00"; sem dias nem horário, "Sempre". */
export function quandoPromocao(p: {
  diasSemana: readonly number[] | null;
  horaInicio: string | null;
  horaFim: string | null;
}): string {
  const partes: string[] = [];
  if (p.diasSemana?.length) partes.push(p.diasSemana.map((d) => DIAS_SEMANA[d]).join(', '));
  if (p.horaInicio && p.horaFim) partes.push(`${p.horaInicio.slice(0, 5)}–${p.horaFim.slice(0, 5)}`);
  return partes.join(' · ') || 'Sempre';
}

// ---------------------------------------------------------------- API

export const FILTROS_SITUACAO_PROMOCAO = ['vigentes', 'futuras', 'encerradas', 'inativas', 'todas'] as const;

export const filtroPromocoesSchema = paginacaoQuerySchema.extend({
  nome: z.string().trim().max(60).optional(),
  tipo: z.enum(TIPOS_PROMOCAO).optional(),
  situacao: z.enum(FILTROS_SITUACAO_PROMOCAO).default('todas'),
  /** As que valem na loja: as dela e as de todas as lojas. */
  lojaId: z.uuid().optional(),
});

export interface PromocaoResumo {
  id: string;
  nome: string;
  tipo: TipoPromocao;
  /** `resumoPromocao`, com o nome da forma. */
  resumo: string;
  situacao: SituacaoPromocao;
  inicio: string | null;
  fim: string | null;
  diasSemana: number[] | null;
  /** `HH:MM`. */
  horaInicio: string | null;
  horaFim: string | null;
  /** `null` = todas; senão só as visíveis ao usuário (sem as excluídas). */
  lojas: Array<{ id: string; nome: string }> | null;
  /** Quantas lojas da promoção ficam fora do acesso do usuário. */
  outrasLojas: number;
  prioridade: number;
  acumulativa: boolean;
  ativo: boolean;
  versao: number;
}

export interface ItemPromocaoDetalhe {
  produtoId: string | null;
  categoriaId: string | null;
  /** O produto (para o seletor); `null` na categoria. */
  produto: ProdutoOpcao | null;
  /** "12 - CERV LATA" ou o caminho da categoria. */
  nome: string;
  /** O produto ou a categoria foi excluído depois: não vale mais no caixa (e não impede gravar o resto). */
  excluido: boolean;
  quantidade: string;
  papel: PapelItemPromocao;
}

export type PromocaoDetalhe = PromocaoResumo &
  MetadadosRegistro & { parametros: Record<string, unknown>; itens: ItemPromocaoDetalhe[] };

/** `GET /promocoes/opcoes`: o que o formulário e a listagem precisam sem exigir outras permissões. */
export interface OpcoesPromocao {
  /**
   * Formas de pagamento do caixa (as inativas também, marcadas: a promoção gravada pode usar uma) e as que uma promoção
   * gravada cita e saíram do caixa ou foram excluídas depois (`noCaixa` falso): a tela mostra qual é, sem oferecê-la.
   */
  formas: Array<{ id: string; descricao: string; ativa: boolean; noCaixa: boolean }>;
  /** Lojas ativas, das permitidas, com `pdv.promocoes` desligada: lá os caixas não dão o desconto. */
  lojasDesligadas: Array<{ id: string; nome: string }>;
  /** Falso com a trava de preço ligada e sem `produtos.alterar_preco`: a sessão só consulta. */
  alteraPreco: boolean;
}

/** `GET /promocoes/do-produto/:id`: a promoção vigente e por que ela atinge o produto. */
export interface PromocaoDoProduto extends PromocaoResumo {
  alcance: 'produto' | 'categoria' | 'todos';
  /** O caminho da categoria, no alcance `categoria`. */
  categoriaNome: string | null;
}
