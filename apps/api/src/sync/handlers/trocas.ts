/**
 * Handler do `troca.registrada` v1 (SYNC 9.16, 10.1; PDV 23; MD 3.13.1; F3-B43; D93, D213, D218, D219), agregado
 * `troca`, anunciado em `versoes_schema` desde o F3-B53 (release R4, PDV 0.15.0; o caixa instalado antes dela não grava a
 * troca).
 * Cobre a troca com a venda de origem conhecida da nuvem (F3-B43), a sem venda de origem (D92, pelo custo médio; em
 * dinheiro, `TROCA_SEM_ORIGEM_EM_DINHEIRO`, D220) e, desde o F3-B44 (README da API › decisão 270), a troca fora da ordem,
 * que a nuvem sempre aplica (fato consumado, P6):
 * - **venda de origem ainda desconhecida** (de outro terminal, que a SYNC 8.5 não retém): a mercadoria entra pelo custo
 *   médio atual, sem lote, como a troca sem venda de origem, e abre `TROCA_ORIGEM_DESCONHECIDA`; a venda, quando chega,
 *   acerta a `quantidade_devolvida` e o `vendas.devolucao` (`acertarTrocasDaVenda`, `trocas-acerto.ts`). A diferença
 *   por lote é aceita (D217). A venda que chega entre o `preparar` e a trava é lida de novo no `aplicar` e segue a
 *   regra da conhecida;
 * - **venda de origem já cancelada** (pelo ERP ou pelo caixa): a parte financeira (o vale ou o dinheiro) e o devolvido
 *   do item, **sem** a entrada da quantidade que o estorno do cancelamento já devolveu (só a que passa do vendido, a
 *   regra da D283, entra), e abre `TROCA_DE_VENDA_CANCELADA` (as linhas sem entrada com o `destino`: a avariada que o
 *   estorno devolveu ao vendável pede a mudança de tipo no ERP).
 *
 * O que grava, numa transação, com as travas na ordem da SYNC 14.4 (o vale, a venda de origem, as linhas de saldo):
 * - o vale da troca (vale-troca e troca imediata) **dentro** do evento, pela mesma função do `vale.emitido`
 *   (`gravarValeEmitido`: o código do terminal, a conferência, o `VALE_CODIGO_DUPLICADO` com "Aplicar com novo código",
 *   as utilizações pendentes e a numeração `vale`), ou a saída `devolucao_troca` da gaveta (dinheiro);
 * - `trocas` e `itens_troca` (o lote desconhecido fica nulo, com o `LOTE_DESCONHECIDO`; o de outro produto, variação
 *   ou estoque, nulo sem alerta, como na venda), com a `venda_nova_id` da troca imediata quando a venda que paga com o
 *   vale já chegou (senão o handler da venda a preenche; a cancelada dá lugar à refeita, `vincularTrocasImediatas`);
 * - a entrada `TROCA_PDV` (`lancarDocumento`, documento `troca`, item = a linha da troca) no tipo vendável (o padrão) ou
 *   direto no `avaria` (D93, sem entrada seguida de saída), no estoque da loja que recebeu a troca (D94), **ao custo e no
 *   lote da saída original** (`entradasDoItem`: a parte que o `partesDevolvidas` do F3-B10 dá a mais com o devolvido
 *   acumulado, a mesma conta do cancelamento, que assim estorna só os lotes que a troca não devolveu). Só voltam os
 *   movimentos `VENDA_PDV` do próprio item (na baixa interna da v3, a `BAIXA_INTERNA` do produto do item, F3-B51): o
 *   produzido (ficha técnica) e o complemento devolvem só o valor (D93, D218); a linha do casco cobrado, que o caixa não
 *   oferece (D219), entra como vazio (`vasilhame_vazio`, ao custo médio) e abre `TROCA_COM_CASCO`;
 * - `itens_venda.quantidade_devolvida` (limitada ao vendido; acima dele, ou acima do líquido do item, `TROCA_ACIMA_DO_
 *   VENDIDO`, e a entrada do que passou, sem lote, ao custo da saída: D283), `vendas.devolucao` e a projeção
 *   `vendas_status_pdv` quando a venda é de outro terminal (`registrarStatusPdv`).
 * Os relatórios só leem estes dados no F3-B50A (D221). README da API › decisão 269. O financeiro (F4-B17, decisão 325):
 * com `financeiro.integracao_ligada`, a troca em dinheiro sai da "Caixa – loja" em "Devoluções de vendas"
 * (`aplicarDevolucaoDaGaveta`, `origem_id` = a troca); a troca por vale não lança.
 */
import {
  ALERTA_FINANCEIRO_PENDENTE,
  ALERTA_TROCA_ACIMA_DO_VENDIDO,
  ALERTA_TROCA_COM_CASCO,
  ALERTA_TROCA_DE_VENDA_CANCELADA,
  ALERTA_TROCA_ORIGEM_DESCONHECIDA,
  ALERTA_TROCA_SEM_ORIGEM_EM_DINHEIRO,
  dec,
  decTexto,
  payloadTrocaRegistradaSchema,
  type PayloadTrocaRegistrada,
} from '@genesis/shared';
import { eq, sql } from 'drizzle-orm';
import { agruparEm } from '../../comum/colecoes.js';
import { compensarDefinir } from '../../estoques/compensacao.js';
import {
  lancarDocumento,
  lerCadastrosEstoque,
  type CadastrosEstoque,
  type NovoMovimento,
} from '../../estoques/movimentos.js';
import { itensTroca, trocas, vales, vendas } from '../../database/empresa/schema/index.js';
import {
  aplicarDevolucaoDaGaveta,
  resumoSaidaDeDevolucao,
} from '../../financeiro/integracao/aplicar-estornos.js';
import { partesDevolvidas } from '../../vendas/estorno-venda.js';
import { ErroRegraEvento } from '../erros.js';
import { registrarStatusPdv } from '../status-pdv.js';
import type { DbEmpresa } from '../../tenancy/tenancy.js';
import { gravarMovimentos } from './caixa.js';
import {
  agregadoDivergente,
  colunasDivergentes,
  conferirEscopoLinha,
  gravarAlerta,
  registrarAuditoriaPdv,
  type CatalogoHandlers,
  type ContextoHandler,
  type DependenciaEvento,
} from './comum.js';
import { atualizarDevolucaoDaVenda } from './trocas-acerto.js';
import {
  conferirValeEmitido,
  gravarValeEmitido,
  travarVales,
  vendaNovaDoVale,
  type ValeConferido,
} from './vales.js';
import {
  ALERTA_ESTOQUE_CONTEXTO_INVALIDO,
  ALERTA_LOTE_DESCONHECIDO,
  alertarEstoqueContexto,
  conferirSessaoDoDocumento,
  escolherEstoque,
  estoqueDoContexto,
  loteDoItem,
  lotesConhecidos,
  resolverAliases,
  resolverPessoa,
  type EstoqueEscolhido,
  type LoteNuvem,
} from './vendas.js';

const minusculo = (v: string) => v.toLowerCase();
const minusculoNulo = (v: string | null | undefined) => (v ? v.toLowerCase() : null);
const reais = (v: string) =>
  `R$ ${Number(v).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const caixa2 = (n: number) => String(n).padStart(2, '0');

type ItemTroca = PayloadTrocaRegistrada['itens_troca'][number];

/**
 * Os tipos de movimento da venda que a troca devolve: só a mercadoria do próprio item. O `VASILHAME_VENDIDO` (a linha do
 * casco cobrado) fica de fora: o casco que vier na troca entra como vazio, ao custo médio, e nunca no lote e no custo da
 * saída (D219; o ramo `origem.casco` do `aplicar`).
 *
 * A venda de baixa interna da v3 (F3-B51) grava a saída do item como `BAIXA_INTERNA`, o mesmo tipo do insumo da ficha e
 * do componente do combo (com o mesmo `documento_item_id`): dela só volta o movimento do **próprio produto e variação do
 * item** (`lerOrigem`), o equivalente do `VENDA_PDV`. Sem isso a troca subia a `quantidade_devolvida` sem entrada, e o
 * cancelamento seguinte estornava só o vendido menos o devolvido: a mercadoria que voltou nunca entrava no saldo. O caixa
 * não oferece a troca de uma baixa interna (F3-B52); se o evento chegar, a nuvem aplica (P6) e o estoque fecha.
 */
// F3-B57: a venda do ERP (caixa 0), que o caixa acha pelo código (`L01-C00-…`, a busca da troca), sai como `VENDA_ERP`.
// F3-B59: a venda de integração (Fase 7) sai como `VENDA_INTEGRACAO` (o seed) e se devolve no ERP (README da API ›
// decisão 286): a saída dela já fica na lista, para a mercadoria voltar ao estoque e ao lote quando a integração gravar.
// A integração que gravar a saída com outro tipo revisa esta lista.
export const MOVIMENTOS_DEVOLVIDOS = ['VENDA_PDV', 'VENDA_ERP', 'VENDA_INTEGRACAO'] as const;
const MOVIMENTO_BAIXA_INTERNA = 'BAIXA_INTERNA';

/** Um item da venda de origem, como a troca o lê (MD 3.11.3). */
interface ItemOrigem {
  id: string;
  vendaId: string;
  produtoId: string;
  variacaoId: string | null;
  quantidade: string;
  valorLiquido: string;
  cancelado: boolean;
  /** O casco cobrado (`vasilhame_item_origem_id`): não entra na troca (D219). */
  casco: boolean;
}

/** Movimento de saída do item de origem que a troca devolve (imutável: lido no `preparar`). */
export type MovimentoDeOrigem = {
  id: string;
  documento_item_id: string;
  tipo_movimento: string;
  produto_id: string;
  variacao_id: string | null;
  lote_id: string | null;
  quantidade: string;
  custo_unitario: string;
};

/** A venda de origem como a troca a lê: a linha, os itens citados e os movimentos de saída deles. */
interface OrigemLida {
  /** Nula quando a nuvem ainda não tem a venda (F3-B44, `TROCA_ORIGEM_DESCONHECIDA`). */
  vendaOrigem: { id: string; numeroExibicao: string; status: 'finalizada' | 'cancelada' } | null;
  itensOrigem: Map<string, ItemOrigem>;
  /** Os movimentos `VENDA_PDV` (ou a `BAIXA_INTERNA` do produto do item) de cada item de origem, em ordem de id. */
  movimentos: Map<string, MovimentoDeOrigem[]>;
}

interface TrocaPreparada extends EstoqueEscolhido, OrigemLida {
  vale: ValeConferido | null;
  clienteId: string | null;
  cadastros: CadastrosEstoque;
  tipoAvariaId: string | null;
  /**
   * Os `lote_id` dos itens da troca que a nuvem conhece, com o produto, a variação e o estoque de cada um: o que não
   * existe fica nulo, com o `LOTE_DESCONHECIDO`; o de outro produto, variação ou estoque, nulo como na venda
   * (`loteDoItem`, F3-B20).
   */
  lotes: Map<string, LoteNuvem>;
}

// ---------------------------------------------------------------------------------------------------------------
// A conta da entrada (pura; `trocas.spec.ts`)

/** Uma parte da entrada de um item da troca: o lote e o custo da saída original (ou sem lote, o excedente). */
export interface ParteEntrada {
  quantidade: string;
  loteId: string | null;
  custoUnitario: string | null;
}

/** O que um item da troca devolve: as partes da entrada, o devolvido antes e depois e o que passou do vendido. */
export interface EntradaDoItem {
  partes: ParteEntrada[];
  /** O devolvido do item de origem antes e depois desta linha (limitado ao vendido). */
  devolvidaAntes: string;
  devolvidaDepois: string;
  /** O que passou do que a venda ainda tinha (0 = dentro do vendido). */
  excedente: string;
}

/**
 * A entrada de uma linha da troca a partir dos movimentos de saída do item de origem (Padrões da Fase 3: "o custo do
 * item de origem" e "o lote dos movimentos da venda de origem"; F3-B10, `partesDevolvidas`). O devolvido acumulado do
 * item (`devolvidaAntes`, as trocas anteriores e as linhas anteriores desta) vai a `depois` = antes + a quantidade,
 * limitado ao vendido (o item cancelado vendeu 0); cada movimento entra com a parte que `partesDevolvidas` dá a mais
 * com `depois` do que com `antes`, no lote e ao `custo_unitario` dele (T20: como o estorno). Assim o cancelamento
 * posterior, que estorna o vendido menos o devolvido pela mesma conta, estorna exatamente os lotes que a troca não
 * devolveu. O que passou do vendido (duas trocas do mesmo item em caixas sem internet) entra sem lote, ao custo do
 * primeiro movimento: a mercadoria está na loja. Sem movimento de saída (o produzido, o serviço, o produto que não
 * controlava estoque, o item cancelado), nada entra: só o valor volta.
 */
export function entradasDoItem(
  movimentos: readonly MovimentoDeOrigem[],
  vendido: string,
  devolvidaAntes: string,
  quantidade: string,
): EntradaDoItem {
  const total = dec(vendido);
  const antes = dec(devolvidaAntes);
  const cabe = total.minus(antes).lt(0) ? dec(0) : total.minus(antes);
  const efetiva = dec(quantidade).lt(cabe) ? dec(quantidade) : cabe;
  const depois = antes.plus(efetiva);
  const excedente = dec(quantidade).minus(efetiva);
  const partes: ParteEntrada[] = [];
  if (movimentos.length) {
    const itemId = movimentos[0]!.documento_item_id;
    const mapa = (devolvida: string) => new Map([[minusculo(itemId), { quantidade: vendido, devolvida }]]);
    const pAntes = partesDevolvidas(movimentos, mapa(decTexto(antes, 3)));
    const pDepois = partesDevolvidas(movimentos, mapa(decTexto(depois, 3)));
    movimentos.forEach((m, i) => {
      const parte = dec(pDepois[i]).minus(dec(pAntes[i]));
      if (parte.gt(0))
        partes.push({ quantidade: decTexto(parte, 3), loteId: m.lote_id, custoUnitario: m.custo_unitario });
    });
    if (excedente.gt(0))
      partes.push({
        quantidade: decTexto(excedente, 3),
        loteId: null,
        custoUnitario: movimentos[0]!.custo_unitario,
      });
  }
  return {
    partes,
    devolvidaAntes: decTexto(antes, 3),
    devolvidaDepois: decTexto(depois, 3),
    excedente: decTexto(excedente, 3),
  };
}

/**
 * Junta as partes da entrada de mesma chave (o item da troca, o lote e o tipo de estoque), com o custo médio
 * ponderado pela quantidade (4 casas): o motor não soma duas linhas da mesma chave com custos diferentes, e o lote que
 * não vale no estoque da troca (a venda de outra loja, D94) já chega nulo (o `aplicar` o anula antes). Função pura.
 */
export function juntarEntradas(linhas: readonly NovoMovimento[]): NovoMovimento[] {
  const porChave = new Map<string, { linha: NovoMovimento; custo: ReturnType<typeof dec> }>();
  const saida: NovoMovimento[] = [];
  for (const l of linhas) {
    const chave = [l.documentoItemId, l.loteId ?? '', l.tipoEstoqueId, l.produtoId, l.variacaoId ?? ''].join(
      '|',
    );
    const q = dec(l.quantidade);
    const ja = porChave.get(chave);
    if (!ja) {
      const nova = { ...l };
      porChave.set(chave, { linha: nova, custo: dec(l.custoUnitario ?? 0).times(q) });
      saida.push(nova);
      continue;
    }
    const soma = dec(ja.linha.quantidade).plus(q);
    if (ja.linha.custoUnitario === null || ja.linha.custoUnitario === undefined || l.custoUnitario == null) {
      ja.linha.custoUnitario = null;
    } else {
      ja.custo = ja.custo.plus(dec(l.custoUnitario).times(q));
      ja.linha.custoUnitario = decTexto(ja.custo.div(soma), 4);
    }
    ja.linha.quantidade = decTexto(soma, 3);
  }
  return saida;
}

/**
 * A venda de origem, os itens citados e as saídas deles que a troca devolve (`MOVIMENTOS_DEVOLVIDOS`; o movimento de
 * estoque é imutável: pode ser lido fora da 7300001). A venda que a nuvem ainda não tem volta nula (F3-B44: a troca
 * entra pelo custo médio, com o alerta); a cancelada volta com os itens e os movimentos (a conta do excedente, D283). O
 * item que não é da venda de origem, ou de outro produto ou variação, é defeito do caixa (`PAYLOAD_INVALIDO`); a venda
 * em outro estado, `TRANSICAO_INVALIDA`.
 */
async function lerOrigem(tx: DbEmpresa, vendaId: string, p: PayloadTrocaRegistrada): Promise<OrigemLida> {
  const itensOrigem = new Map<string, ItemOrigem>();
  const movimentos = new Map<string, MovimentoDeOrigem[]>();
  const { rows } = await tx.execute<{ id: string; numero_exibicao: string; status: string }>(sql`
    select id, numero_exibicao, status from vendas where id = ${vendaId} and excluido_em is null`);
  const v = rows[0];
  if (!v) return { vendaOrigem: null, itensOrigem, movimentos };
  if (v.status !== 'finalizada' && v.status !== 'cancelada') {
    throw new ErroRegraEvento('TRANSICAO_INVALIDA', `Venda ${v.numero_exibicao} não está finalizada.`, {
      venda_origem_id: vendaId,
      status: v.status,
    });
  }
  const citados = [...new Set(p.itens_troca.map((i) => minusculo(i.item_venda_origem_id!)))];
  const { rows: itens } = await tx.execute<{
    id: string;
    venda_id: string;
    produto_id: string;
    variacao_id: string | null;
    quantidade: string;
    valor_liquido: string;
    cancelado: boolean;
    casco: boolean;
  }>(sql`
    select id, venda_id, produto_id, variacao_id, quantidade::text, valor_liquido::text, cancelado,
           vasilhame_item_origem_id is not null as casco
      from itens_venda where id = any(${`{${citados.join(',')}}`}::uuid[]) and excluido_em is null`);
  for (const i of itens) {
    itensOrigem.set(i.id, {
      id: i.id,
      vendaId: i.venda_id,
      produtoId: i.produto_id,
      variacaoId: i.variacao_id,
      quantidade: i.quantidade,
      valorLiquido: i.valor_liquido,
      cancelado: i.cancelado,
      casco: i.casco,
    });
  }
  // O item de origem é da venda de origem e do mesmo produto e variação: o contrário é defeito do caixa.
  const invalidos = p.itens_troca.flatMap((i) => {
    const o = itensOrigem.get(minusculo(i.item_venda_origem_id!));
    const motivo = !o
      ? 'item de origem inexistente'
      : o.vendaId !== vendaId
        ? 'item de outra venda'
        : o.produtoId !== minusculo(i.produto_id) || o.variacaoId !== minusculoNulo(i.variacao_id)
          ? 'outro produto ou variação'
          : null;
    return motivo ? [{ item_troca_id: minusculo(i.id), motivo }] : [];
  });
  if (invalidos.length) {
    throw new ErroRegraEvento('PAYLOAD_INVALIDO', 'Item da troca que não é da venda de origem.', {
      itens: invalidos,
    });
  }
  for (const [id, lista] of await movimentosDevolvidosDosItens(tx, vendaId, citados))
    movimentos.set(id, lista);
  return {
    vendaOrigem: {
      id: v.id,
      numeroExibicao: v.numero_exibicao,
      status: v.status as 'finalizada' | 'cancelada',
    },
    itensOrigem,
    movimentos,
  };
}

/**
 * As saídas da venda que a troca devolve, por item de origem e em ordem de id (`MOVIMENTOS_DEVOLVIDOS`, ou a
 * `BAIXA_INTERNA` do próprio produto e variação do item: o insumo e o componente do combo, no mesmo tipo e item, não
 * voltam, como o `BAIXA_INSUMO` da venda comum; D93, D218). O movimento de estoque é imutável: pode ser lido fora da
 * 7300001. Também da devolução no ERP (F3-B59, `vendas/devolucao-erp.ts`).
 */
export async function movimentosDevolvidosDosItens(
  tx: DbEmpresa,
  vendaId: string,
  itemIds: readonly string[],
): Promise<Map<string, MovimentoDeOrigem[]>> {
  const movimentos = new Map<string, MovimentoDeOrigem[]>();
  if (!itemIds.length) return movimentos;
  const { rows: movs } = await tx.execute<MovimentoDeOrigem>(sql`
    select m.id, m.documento_item_id, m.tipo_movimento, m.produto_id, m.variacao_id, m.lote_id,
           m.quantidade::text, m.custo_unitario::text
      from movimentos_estoque m
      join itens_venda iv on iv.id = m.documento_item_id
     where m.documento_tipo = 'venda' and m.documento_id = ${vendaId}
       and m.documento_item_id = any(${`{${itemIds.join(',')}}`}::uuid[])
       and (m.tipo_movimento = any(${`{${MOVIMENTOS_DEVOLVIDOS.join(',')}}`}::text[])
            or (m.tipo_movimento = ${MOVIMENTO_BAIXA_INTERNA} and m.produto_id = iv.produto_id
                and m.variacao_id is not distinct from iv.variacao_id))
       and m.estorno_de_id is null
     order by m.id`);
  for (const m of movs) agruparEm(movimentos, minusculo(m.documento_item_id), m);
  return movimentos;
}

/**
 * O lote que não vale no estoque da entrada (a venda de outra loja, D94) fica sem lote antes do motor, para o
 * `juntarEntradas` somar as partes que viram a mesma chave (o `conferirLotes` do motor também anula, mas lá duas linhas
 * da mesma chave com custos diferentes são recusadas pelo `somarLinhasIguais`). Muda as linhas no lugar. Também da
 * devolução no ERP (F3-B59).
 */
export async function anularLotesForaDoEstoque(tx: DbEmpresa, linhas: NovoMovimento[]): Promise<void> {
  const lotesDaEntrada = [...new Set(linhas.flatMap((l) => (l.loteId ? [l.loteId] : [])))];
  if (!lotesDaEntrada.length) return;
  const { rows } = await tx.execute<{
    id: string;
    produto_id: string;
    variacao_id: string | null;
    estoque_id: string | null;
  }>(sql`
    select id, produto_id, variacao_id, estoque_id from produtos_lotes
     where id = any(${`{${lotesDaEntrada.join(',')}}`}::uuid[])`);
  const validos = new Map(rows.map((r) => [r.id, r]));
  for (const l of linhas) {
    const lote = l.loteId ? validos.get(l.loteId) : undefined;
    if (
      l.loteId &&
      (!lote ||
        lote.produto_id !== l.produtoId ||
        lote.variacao_id !== l.variacaoId ||
        (lote.estoque_id !== null && lote.estoque_id !== l.estoqueId))
    )
      l.loteId = null;
  }
}

// ---------------------------------------------------------------------------------------------------------------
// preparar

async function prepararTroca(ctx: ContextoHandler, p: PayloadTrocaRegistrada): Promise<TrocaPreparada> {
  const { tx, terminal } = ctx;
  const t = p.trocas;
  conferirEscopoLinha(t, terminal, 'trocas');
  for (const c of p.movimentos_caixa) conferirEscopoLinha(c, terminal, 'movimentos_caixa');
  for (const m of p.movimentos_vale) {
    conferirEscopoLinha({ terminal_id: m.terminal_id ?? undefined }, terminal, 'movimentos_vale');
  }
  await conferirSessaoDoDocumento(ctx, t.sessao_caixa_id, 'da troca');
  const vale = p.vales[0] ? await conferirValeEmitido(ctx, p.vales[0]) : null;
  const pessoas = await resolverAliases(tx, t.cliente_id ? [t.cliente_id] : []);

  const origem = t.venda_origem_id
    ? await lerOrigem(tx, minusculo(t.venda_origem_id), p)
    : { vendaOrigem: null, itensOrigem: new Map(), movimentos: new Map() };

  const estoqueContexto = estoqueDoContexto(ctx);
  const produtoIds = [...new Set(p.itens_troca.map((i) => minusculo(i.produto_id)))];
  const cadastros = await lerCadastrosEstoque(tx, {
    produtoIds,
    estoqueIds: estoqueContexto ? [estoqueContexto] : [],
  });
  const faltam = produtoIds.filter((id) => !cadastros.produtos.has(id));
  if (faltam.length) {
    throw new ErroRegraEvento('REFERENCIA_INEXISTENTE', 'Produto da troca inexistente na empresa.', {
      produtos: faltam,
    });
  }
  const estoque = await escolherEstoque(ctx, cadastros);
  const { rows: avaria } = await tx.execute<{ id: string }>(sql`
    select id from tipos_estoque where chave_sistema = 'avaria' and ativo and excluido_em is null limit 1`);
  const lotes = await lotesConhecidos(
    tx,
    p.itens_troca.flatMap((i) => (i.lote_id ? [i.lote_id] : [])),
  );
  return {
    ...estoque,
    vale,
    clienteId: resolverPessoa({ pessoas }, t.cliente_id),
    ...origem,
    cadastros,
    tipoAvariaId: avaria[0]?.id ?? null,
    lotes,
  };
}

// ---------------------------------------------------------------------------------------------------------------
// aplicar

/** As colunas da troca que o caixa grava (a `venda_nova_id`, o código e o cancelamento são da nuvem). */
function valoresTroca(p: PayloadTrocaRegistrada, prep: TrocaPreparada) {
  const t = p.trocas;
  return {
    id: minusculo(t.id),
    origem: 'pdv',
    lojaId: minusculo(t.loja_id),
    caixaId: minusculo(t.caixa_id),
    terminalId: minusculo(t.terminal_id),
    sessaoCaixaId: minusculo(t.sessao_caixa_id),
    numeroCaixa: t.numero_caixa,
    vendaOrigemId: minusculoNulo(t.venda_origem_id),
    semVendaOrigem: t.sem_venda_origem,
    clienteId: prep.clienteId,
    operadorId: minusculo(t.operador_id),
    autorizadoPorId: minusculoNulo(t.autorizado_por_id),
    motivo: t.motivo,
    resolucao: t.resolucao,
    valorTotal: t.valor_total,
    valeId: minusculoNulo(t.vale_id),
    movimentoCaixaId: minusculoNulo(t.movimento_caixa_id),
    documentoFiscalId: null,
    ocorridaEm: new Date(t.ocorrida_em),
  };
}

function valoresItem(i: ItemTroca, prep: TrocaPreparada) {
  return {
    id: minusculo(i.id),
    trocaId: minusculo(i.troca_id),
    sequencia: i.sequencia,
    itemVendaOrigemId: minusculoNulo(i.item_venda_origem_id),
    produtoId: minusculo(i.produto_id),
    variacaoId: minusculoNulo(i.variacao_id),
    // O lote desconhecido e o de outro produto, variação ou estoque (o da loja que recebeu a troca) ficam nulos.
    loteId: loteDoItem(prep, i, prep.estoqueId),
    quantidade: i.quantidade,
    valorUnitario: i.valor_unitario,
    valorTotal: i.valor_total,
    destino: i.destino,
    motivo: i.motivo ?? null,
  };
}

/** Uma linha da troca acima do vendido ou do líquido do item (o `TROCA_ACIMA_DO_VENDIDO`). */
interface AcimaDoVendido {
  item_troca_id: string;
  item_venda_origem_id: string;
  motivo: 'quantidade' | 'valor';
  vendido: string;
  devolvido_antes: string;
  quantidade: string;
  valor_liquido: string;
  valor_devolvido_antes: string;
  valor: string;
}

async function aplicarTroca(ctx: ContextoHandler, p: PayloadTrocaRegistrada, prep: TrocaPreparada) {
  const { tx, terminal } = ctx;
  const t = p.trocas;
  const trocaId = minusculo(t.id);
  const valores = valoresTroca(p, prep);
  const itens = [...p.itens_troca].sort((a, b) => a.sequencia - b.sequencia);
  const linhasItens = itens.map((i) => valoresItem(i, prep));

  // Camada 2 da idempotência (SYNC 8.4): a mesma troca de novo não mexe em nada; outra com o mesmo id diverge.
  const [gravada] = await tx.select().from(trocas).where(eq(trocas.id, trocaId));
  if (gravada) {
    const divergentes = colunasDivergentes(gravada, valores);
    const itensGravados = await tx.select().from(itensTroca).where(eq(itensTroca.trocaId, trocaId));
    const porId = new Map(itensGravados.map((i) => [i.id, i]));
    for (const l of linhasItens) {
      const g = porId.get(l.id);
      if (!g) divergentes.push(`itens_troca.${l.id}`);
      else for (const c of colunasDivergentes(g, l)) divergentes.push(`itens_troca.${c}`);
    }
    if (itensGravados.length !== linhasItens.length) divergentes.push('itens_troca');
    if (divergentes.length) throw agregadoDivergente('trocas', trocaId, divergentes);
    // O código do vale como ficou gravado (o do "Aplicar com novo código", quando o caixa reenvia o antigo).
    const [v] = gravada.valeId
      ? await tx.select({ codigo: vales.codigo }).from(vales).where(eq(vales.id, gravada.valeId))
      : [];
    return { troca_id: trocaId, ...(v ? { codigo_vale: v.codigo } : {}), ja_existia: true };
  }

  // SYNC 14.4: o vale antes de qualquer outra escrita (a reserva online pega a mesma trava), depois a venda de origem,
  // que põe em fila a troca, o cancelamento do caixa e o do ERP da mesma venda; as linhas de saldo vêm no motor.
  if (prep.vale) await travarVales(tx, [minusculo(p.vales[0]!.id)]);
  // A situação da venda de origem decide-se com a linha travada (F3-B44): a que chegou ou foi cancelada entre o
  // `preparar` e a trava segue a regra do estado atual (a que chegou é lida de novo, `lerOrigem`).
  const vendaRef = minusculoNulo(t.venda_origem_id);
  let origem: OrigemLida = prep;
  let situacao: 'sem_origem' | 'conhecida' | 'cancelada' | 'desconhecida' = 'sem_origem';
  if (vendaRef) {
    const [v] = await tx
      .select({ status: vendas.status })
      .from(vendas)
      .where(eq(vendas.id, vendaRef))
      .for('update');
    if (!v) situacao = 'desconhecida';
    else {
      if (!prep.vendaOrigem || prep.vendaOrigem.status !== v.status)
        origem = await lerOrigem(tx, vendaRef, p);
      situacao = origem.vendaOrigem?.status === 'cancelada' ? 'cancelada' : 'conhecida';
    }
  }
  const vendaId = situacao === 'conhecida' || situacao === 'cancelada' ? vendaRef : null;

  // O devolvido e o já devolvido em valor de cada item de origem, lidos com a venda travada.
  const origens = [...origem.itensOrigem.keys()];
  const devolvidos = new Map<string, string>();
  const valoresDevolvidos = new Map<string, string>();
  if (origens.length) {
    const lista = `{${origens.join(',')}}`;
    const { rows } = await tx.execute<{ id: string; devolvida: string }>(sql`
      select id, quantidade_devolvida::text as devolvida from itens_venda where id = any(${lista}::uuid[])`);
    for (const r of rows) devolvidos.set(r.id, r.devolvida);
    const { rows: somas } = await tx.execute<{ id: string; valor: string }>(sql`
      select it.item_venda_origem_id as id, sum(it.valor_total)::text as valor
        from itens_troca it join trocas tr on tr.id = it.troca_id
       where it.item_venda_origem_id = any(${lista}::uuid[]) and tr.status = 'registrada'
       group by it.item_venda_origem_id`);
    for (const s of somas) valoresDevolvidos.set(s.id, s.valor);
  }

  const precisaTipo = (id: string | null, nome: string): string => {
    if (!id) throw new Error(`Empresa sem o tipo de estoque ${nome}`);
    return id;
  };
  const ocorrida = new Date(t.ocorrida_em);
  const base = {
    estoqueId: prep.estoqueId,
    lojaId: terminal.lojaId,
    usuarioId: minusculo(t.operador_id),
    documentoTipo: 'troca' as const,
    documentoId: trocaId,
    dataMovimento: ocorrida,
    terminalId: terminal.terminalId,
    eventoId: ctx.evento.evento_id,
    pessoaId: prep.clienteId,
    tipoMovimento: 'TROCA_PDV',
    fator: '1',
  };
  const linhas: NovoMovimento[] = [];
  const acima: AcimaDoVendido[] = [];
  const cascos: string[] = [];
  const devolvidaNova = new Map<string, string>();
  /** F3-B44: as linhas da venda de origem desconhecida (pelo custo médio) e as da cancelada (sem a entrada). */
  const desconhecidas: Array<{ item_troca_id: string; item_venda_origem_id: string; quantidade: string }> =
    [];
  /** O `destino` vai junto: o estorno devolveu ao tipo da saída (o vendável), e o avariado precisa de acerto. */
  const semEntrada: Array<{
    item_troca_id: string;
    item_venda_origem_id: string;
    quantidade: string;
    destino: string;
  }> = [];
  for (const i of itens) {
    const produto = prep.cadastros.produtos.get(minusculo(i.produto_id))!;
    const linhaBase = {
      ...base,
      produtoId: minusculo(i.produto_id),
      variacaoId: minusculoNulo(i.variacao_id),
      custoReferencia: produto.precoCusto,
      precoVenda: i.valor_unitario,
      documentoItemId: minusculo(i.id),
      unidadeDocumento: produto.sigla,
    };
    const origemId = minusculoNulo(i.item_venda_origem_id);
    const itemOrigem = origemId ? origem.itensOrigem.get(origemId) : undefined;
    if (!itemOrigem) {
      // D92 (sem venda de origem) e F3-B44 (a venda de origem que a nuvem ainda não tem, D217): a mercadoria volta ao
      // estoque pelo custo médio atual, sem lote (a do produzido e a do produto que não controla estoque, não).
      if (situacao === 'desconhecida')
        desconhecidas.push({
          item_troca_id: minusculo(i.id),
          item_venda_origem_id: origemId!,
          quantidade: i.quantidade,
        });
      if (!produto.controlaEstoque || ['kit', 'produzido', 'servico'].includes(produto.tipo)) continue;
      linhas.push({
        ...linhaBase,
        tipoEstoqueId:
          i.destino === 'avaria'
            ? precisaTipo(prep.tipoAvariaId, 'avaria')
            : precisaTipo(prep.cadastros.tipoEstoquePadraoId, 'padrão'),
        quantidade: i.quantidade,
        custoUnitario: null,
        loteId: null,
      });
      continue;
    }
    const vendido = itemOrigem.cancelado ? '0.000' : itemOrigem.quantidade;
    const antes = devolvidaNova.get(itemOrigem.id) ?? devolvidos.get(itemOrigem.id) ?? '0.000';
    const entrada = entradasDoItem(origem.movimentos.get(itemOrigem.id) ?? [], vendido, antes, i.quantidade);
    devolvidaNova.set(itemOrigem.id, entrada.devolvidaDepois);
    const valorAntes = valoresDevolvidos.get(itemOrigem.id) ?? '0.00';
    valoresDevolvidos.set(itemOrigem.id, decTexto(dec(valorAntes).plus(i.valor_total), 2));
    const passouValor = dec(valorAntes).plus(i.valor_total).gt(dec(itemOrigem.valorLiquido));
    if (dec(entrada.excedente).gt(0) || passouValor) {
      acima.push({
        item_troca_id: minusculo(i.id),
        item_venda_origem_id: itemOrigem.id,
        motivo: dec(entrada.excedente).gt(0) ? 'quantidade' : 'valor',
        vendido,
        devolvido_antes: antes,
        quantidade: i.quantidade,
        valor_liquido: itemOrigem.valorLiquido,
        valor_devolvido_antes: valorAntes,
        valor: i.valor_total,
      });
    }
    if (itemOrigem.casco) {
      // D219: o casco cobrado não entra na troca; se vier, o que voltou é um vazio (ao custo médio da linha, como o
      // vazio trazido na venda), e o alerta pede para usar o F11 › V. Na venda cancelada, o estorno já o devolveu.
      cascos.push(minusculo(i.id));
      if (situacao === 'cancelada')
        semEntrada.push({
          item_troca_id: minusculo(i.id),
          item_venda_origem_id: itemOrigem.id,
          quantidade: i.quantidade,
          destino: i.destino,
        });
      else if (produto.controlaEstoque)
        linhas.push({
          ...linhaBase,
          tipoEstoqueId: precisaTipo(prep.cadastros.tipoEstoqueVasilhameVazioId, 'vasilhame_vazio'),
          quantidade: i.quantidade,
          custoUnitario: null,
          loteId: null,
        });
      continue;
    }
    const tipoEstoqueId =
      i.destino === 'avaria'
        ? precisaTipo(prep.tipoAvariaId, 'avaria')
        : precisaTipo(prep.cadastros.tipoEstoquePadraoId, 'padrão');
    // F3-B44: na venda cancelada, o estorno já devolveu ao estoque o vendido que a troca ocupa (o vendido menos o
    // devolvido quando cancelou, e o que as trocas seguintes ocupam dele); só o que passa do vendido entra (D283),
    // sem lote e ao custo do primeiro movimento da saída. O estorno devolveu ao tipo da saída (o vendável): a parte
    // de destino `avaria` que ele cobriu fica no vendável, e o alerta pede a mudança de tipo no ERP (como a D217).
    const partes =
      situacao !== 'cancelada'
        ? entrada.partes
        : dec(entrada.excedente).gt(0) && entrada.partes.length
          ? [
              {
                quantidade: entrada.excedente,
                loteId: null,
                custoUnitario: entrada.partes.at(-1)!.custoUnitario,
              },
            ]
          : [];
    if (situacao === 'cancelada') {
      const dentro = dec(i.quantidade).minus(entrada.excedente);
      if (dentro.gt(0))
        semEntrada.push({
          item_troca_id: minusculo(i.id),
          item_venda_origem_id: itemOrigem.id,
          quantidade: decTexto(dentro, 3),
          destino: i.destino,
        });
    }
    for (const parte of partes) {
      linhas.push({
        ...linhaBase,
        tipoEstoqueId,
        quantidade: parte.quantidade,
        custoUnitario: parte.custoUnitario,
        loteId: parte.loteId,
      });
    }
  }

  await anularLotesForaDoEstoque(tx, linhas);
  const doc = await lancarDocumento(tx, juntarEntradas(linhas));
  const compensacoes = await compensarDefinir(tx, doc.movimentos, 'troca');

  // O vale (com as utilizações que chegaram antes dele) ou a saída da gaveta, antes da troca (FKs da `trocas`).
  const vale = prep.vale ? await gravarValeEmitido(ctx, p.vales[0]!, p.movimentos_vale, prep.vale) : null;
  const movimentosCaixa = await gravarMovimentos(tx, p.movimentos_caixa);
  // Troca imediata: a venda nova que paga com o vale já pode ter chegado (o vale desconhecido, D212, lançado agora).
  const vendaNovaId =
    t.resolucao === 'troca_imediata' && vale ? await vendaNovaDoVale(tx, vale.valeId) : null;
  const [{ codigo }] = (await tx
    .insert(trocas)
    .values({ ...valores, vendaNovaId, status: 'registrada' })
    .returning({ codigo: trocas.codigo })) as [{ codigo: number | null }];
  await tx.insert(itensTroca).values(linhasItens);

  // A projeção das trocas no item e na venda de origem (MD 3.11.3), com a venda travada.
  let devolucao: string | null = null;
  if (vendaId) {
    for (const [id, devolvida] of devolvidaNova) {
      if (dec(devolvida).eq(dec(devolvidos.get(id) ?? '0'))) continue;
      await tx.execute(sql`update itens_venda set quantidade_devolvida = ${devolvida} where id = ${id}`);
    }
    // `total`: todo item não cancelado (fora o casco cobrado, que se devolve pelo F11 › V) devolvido por inteiro. Na
    // venda cancelada também (F3-B44): o devolvido é o registro das trocas, e a troca seguinte o lê.
    devolucao = await atualizarDevolucaoDaVenda(tx, vendaId);
  }

  const caixa = caixa2(terminal.numeroCaixa);
  const alertasGerados: string[] = [...(vale?.alertas ?? [])];
  if (
    await alertarEstoqueContexto(ctx, prep, {
      entidade: 'trocas',
      registroId: trocaId,
      documento: 'recebeu a troca',
    })
  )
    alertasGerados.push(ALERTA_ESTOQUE_CONTEXTO_INVALIDO);
  const numero = origem.vendaOrigem?.numeroExibicao ?? '';
  if (acima.length) {
    const novo = await gravarAlerta(tx, {
      tipo: ALERTA_TROCA_ACIMA_DO_VENDIDO,
      severidade: 'aviso',
      titulo: `Troca acima do vendido na venda ${numero}`.slice(0, 150),
      mensagem:
        `O caixa ${caixa} registrou uma troca da venda ${numero} acima do que ela ainda tinha (outra troca do mesmo ` +
        'item em outro caixa sem internet, ou um valor acima do pago pelo item). A troca foi aplicada: a quantidade ' +
        'devolvida do item ficou no vendido e a mercadoria que passou entrou no estoque. Confira com o operador e o ' +
        'cliente o que foi devolvido em dobro.',
      lojaId: terminal.lojaId,
      entidade: 'trocas',
      registroId: trocaId,
      dados: { troca_id: trocaId, venda_id: vendaId, itens: acima },
      chaveDeduplicacao: `troca_acima_do_vendido:${trocaId}`,
    });
    if (novo) alertasGerados.push(ALERTA_TROCA_ACIMA_DO_VENDIDO);
  }
  if (cascos.length) {
    const novo = await gravarAlerta(tx, {
      tipo: ALERTA_TROCA_COM_CASCO,
      severidade: 'aviso',
      titulo: `Troca com casco no caixa ${caixa}`.slice(0, 150),
      mensagem:
        `O caixa ${caixa} trocou o casco cobrado da venda ${numero}: o casco não entra na troca (devolve-se pelo ` +
        'F11 › V, em dinheiro ou vale). A troca foi aplicada e o casco entrou como vazio; confira a versão do caixa.',
      lojaId: terminal.lojaId,
      entidade: 'trocas',
      registroId: trocaId,
      dados: { troca_id: trocaId, venda_id: vendaId, itens_troca: cascos },
      chaveDeduplicacao: `troca_com_casco:${trocaId}`,
    });
    if (novo) alertasGerados.push(ALERTA_TROCA_COM_CASCO);
  }
  // F3-B44 (SYNC 9.16, 10.4; D217, D220): a troca fora da ordem aplica sempre e avisa.
  if (situacao === 'desconhecida') {
    const novo = await gravarAlerta(tx, {
      tipo: ALERTA_TROCA_ORIGEM_DESCONHECIDA,
      severidade: 'aviso',
      titulo: `Troca de uma venda que a nuvem ainda não recebeu no caixa ${caixa}`.slice(0, 150),
      mensagem:
        `O caixa ${caixa} registrou uma troca de uma venda que ainda não chegou à nuvem (de outro caixa, sem ` +
        'internet). A troca foi aplicada: a mercadoria entrou no estoque pelo custo médio atual, sem lote, e a ' +
        'quantidade devolvida da venda é acertada quando ela chegar. Se a venda tinha lote e for cancelada depois, o ' +
        'total do produto fecha, mas um lote pode ficar baixado com a entrada equivalente sem lote: corrija o lote por ' +
        'um acerto de estoque no ERP.',
      lojaId: terminal.lojaId,
      entidade: 'trocas',
      registroId: trocaId,
      dados: { troca_id: trocaId, venda_origem_id: vendaRef, itens: desconhecidas },
      chaveDeduplicacao: `troca_origem_desconhecida:${trocaId}`,
    });
    if (novo) alertasGerados.push(ALERTA_TROCA_ORIGEM_DESCONHECIDA);
  }
  if (situacao === 'cancelada') {
    const avariadas = semEntrada.filter((l) => l.destino === 'avaria');
    const novo = await gravarAlerta(tx, {
      tipo: ALERTA_TROCA_DE_VENDA_CANCELADA,
      severidade: 'aviso',
      titulo: `Troca da venda ${numero}, já cancelada`.slice(0, 150),
      mensagem:
        `O caixa ${caixa} registrou uma troca da venda ${numero}, que já estava cancelada. A troca foi aplicada (o ` +
        `${t.resolucao === 'dinheiro' ? 'dinheiro saiu da gaveta' : 'vale foi emitido'}), sem dar de novo a entrada da ` +
        'mercadoria que o cancelamento já devolveu ao estoque. Confira com o operador e o cliente o que foi devolvido ' +
        'em dobro.' +
        (avariadas.length
          ? ' A mercadoria que voltou avariada continua no estoque vendável (o cancelamento a devolveu para lá): ' +
            'passe-a para o tipo avaria por uma mudança de tipo de estoque no ERP.'
          : ''),
      lojaId: terminal.lojaId,
      entidade: 'trocas',
      registroId: trocaId,
      dados: {
        troca_id: trocaId,
        venda_id: vendaId,
        resolucao: t.resolucao,
        valor_total: t.valor_total,
        ...(vale ? { vale_id: vale.valeId, codigo_vale: vale.codigo } : {}),
        itens_sem_entrada: semEntrada,
      },
      chaveDeduplicacao: `troca_de_venda_cancelada:${trocaId}`,
    });
    if (novo) alertasGerados.push(ALERTA_TROCA_DE_VENDA_CANCELADA);
  }
  if (t.sem_venda_origem && t.resolucao === 'dinheiro') {
    const novo = await gravarAlerta(tx, {
      tipo: ALERTA_TROCA_SEM_ORIGEM_EM_DINHEIRO,
      severidade: 'aviso',
      titulo: `Troca sem cupom devolvida em dinheiro no caixa ${caixa}`.slice(0, 150),
      mensagem:
        `O caixa ${caixa} devolveu em dinheiro ${reais(t.valor_total)} de uma troca sem a venda de origem (sem cupom): ` +
        'a regra é só vale. A troca foi aplicada, porque o dinheiro já saiu da gaveta; confira a versão do caixa e ' +
        'quem autorizou.',
      lojaId: terminal.lojaId,
      entidade: 'trocas',
      registroId: trocaId,
      dados: {
        troca_id: trocaId,
        valor_total: t.valor_total,
        movimento_caixa_id: minusculoNulo(t.movimento_caixa_id),
        autorizado_por_id: minusculoNulo(t.autorizado_por_id),
      },
      chaveDeduplicacao: `troca_sem_origem_em_dinheiro:${trocaId}`,
    });
    if (novo) alertasGerados.push(ALERTA_TROCA_SEM_ORIGEM_EM_DINHEIRO);
  }
  const lotesDesconhecidos = [
    ...new Set(
      itens.flatMap((i) =>
        i.lote_id && !prep.lotes.has(minusculo(i.lote_id)) ? [minusculo(i.lote_id)] : [],
      ),
    ),
  ];
  let lotesNovos = 0;
  for (const lote of lotesDesconhecidos) {
    const novo = await gravarAlerta(tx, {
      tipo: ALERTA_LOTE_DESCONHECIDO,
      severidade: 'aviso',
      titulo: `Troca com um lote que a nuvem não conhece no caixa ${caixa}`.slice(0, 150),
      mensagem:
        `O caixa ${caixa} registrou uma troca com um lote que não existe no ERP. A troca foi aceita sem o vínculo ` +
        'do lote no item (a entrada segue o lote da venda de origem). Confira o cadastro e a sincronização do terminal.',
      lojaId: terminal.lojaId,
      entidade: 'trocas',
      registroId: trocaId,
      dados: { lote_id: lote, troca_id: trocaId },
      chaveDeduplicacao: `${ALERTA_LOTE_DESCONHECIDO.toLowerCase()}:${lote}`,
    });
    if (novo) lotesNovos++;
  }
  if (lotesNovos) alertasGerados.push(ALERTA_LOTE_DESCONHECIDO);

  // F4-B17 (SYNC 10.4), com `financeiro.integracao_ligada`: o dinheiro devolvido sai da "Caixa – loja" em
  // "Devoluções de vendas" (`origem_id` = a troca); a troca por vale não lança (o vale leva o valor, F4-Q9). A recusa
  // desfaz só o financeiro, com o `FINANCEIRO_PENDENTE` na sessão.
  const financeiro =
    t.resolucao === 'dinheiro' && valores.movimentoCaixaId
      ? await aplicarDevolucaoDaGaveta(
          tx,
          valores.movimentoCaixaId,
          trocaId,
          `Troca ${codigo ?? ''} devolvida em dinheiro no caixa ${caixa2(terminal.numeroCaixa)}`.slice(
            0,
            150,
          ),
          {
            origem: {
              origem: 'pdv',
              usuarioId: minusculo(t.operador_id),
              terminalId: terminal.terminalId,
              lojaId: terminal.lojaId,
            },
          },
        )
      : null;
  if (financeiro?.situacao === 'pendente' && financeiro.alertaNovo)
    alertasGerados.push(ALERTA_FINANCEIRO_PENDENTE);

  const rotulo =
    t.resolucao === 'dinheiro'
      ? 'devolvidos em dinheiro'
      : t.resolucao === 'troca_imediata'
        ? `em troca imediata (vale ${vale?.codigo ?? ''})`
        : `em vale-troca ${vale?.codigo ?? ''}`;
  await registrarAuditoriaPdv(ctx, {
    entidade: 'trocas',
    registroId: trocaId,
    acao: 'criar',
    localizacao: 'PDV › Troca',
    descricao:
      `Troca de ${reais(t.valor_total)} ${rotulo.trim()} no caixa ${caixa}` +
      (numero
        ? `, da venda ${numero}${situacao === 'cancelada' ? ' (já cancelada)' : ''}`
        : situacao === 'desconhecida'
          ? ', de uma venda que a nuvem ainda não recebeu'
          : ', sem a venda de origem') +
      `: ${t.motivo}` +
      (vale?.codigoOriginal
        ? ` (vale impresso como ${vale.codigoOriginal}; código trocado pela nuvem: entregue o código novo ao cliente)`
        : ''),
    usuarioId: minusculo(t.operador_id),
    autorizadoPorId: minusculoNulo(t.autorizado_por_id),
    ocorridoEm: ocorrida,
    depois: {
      codigo,
      resolucao: t.resolucao,
      valor_total: t.valor_total,
      venda_origem_id: vendaRef,
      ...(situacao === 'desconhecida' || situacao === 'cancelada' ? { origem: situacao } : {}),
      itens: itens.length,
      movimentos_estoque: doc.movimentos.length,
      compensacoes: compensacoes.length,
      estoque_id: prep.estoqueId,
      ...(devolucao ? { devolucao } : {}),
      ...(vale
        ? {
            vale_id: vale.valeId,
            codigo_vale: vale.codigo,
            ...(vale.codigoOriginal ? { codigo_vale_original: vale.codigoOriginal } : {}),
          }
        : {}),
      ...(vendaNovaId ? { venda_nova_id: vendaNovaId } : {}),
      ...(financeiro ? resumoSaidaDeDevolucao(financeiro) : {}),
    },
  });
  // A projeção para o caixa da venda (SYNC 16.3): grava quando a troca é de outro terminal; do próprio, só mantém em
  // dia a linha que já existe. Por último: passa pelo `fn_versao` (a 7300001 já é do push).
  if (vendaId) await registrarStatusPdv(tx, vendaId, { terminalId: terminal.terminalId });
  return {
    troca_id: trocaId,
    codigo_troca: codigo,
    resolucao: t.resolucao,
    valor_total: t.valor_total,
    movimentos: doc.movimentos.length,
    ...(compensacoes.length ? { compensacoes: compensacoes.length } : {}),
    ...(movimentosCaixa ? { movimentos_caixa: movimentosCaixa } : {}),
    ...(vendaId ? { venda_origem_id: vendaId, devolucao } : {}),
    ...(situacao === 'desconhecida' ? { venda_origem_id: vendaRef, origem: 'desconhecida' } : {}),
    ...(situacao === 'cancelada' ? { origem: 'cancelada' } : {}),
    ...(vale
      ? {
          vale_id: vale.valeId,
          codigo_vale: vale.codigo,
          ...(vale.codigoOriginal ? { codigo_vale_original: vale.codigoOriginal } : {}),
          saldo: vale.saldo,
          ...(vale.pendentes?.lancadas ? { utilizacoes_pendentes: vale.pendentes.lancadas } : {}),
        }
      : {}),
    ...(vendaNovaId ? { venda_nova_id: vendaNovaId } : {}),
    ...(financeiro ? resumoSaidaDeDevolucao(financeiro) : {}),
    ...(alertasGerados.length ? { alertas: [...new Set(alertasGerados)] } : {}),
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Catálogo

export const HANDLERS_TROCA: CatalogoHandlers = {
  'troca.registrada': {
    1: {
      schema: payloadTrocaRegistradaSchema,
      // A troca e o vale dela: o `vale.utilizado` e o `vale.cancelado` do mesmo terminal esperam por este evento.
      entidades: (payload) => {
        const p = payload as PayloadTrocaRegistrada;
        return [
          { tipo: 'troca', id: minusculo(p.trocas.id) },
          ...p.vales.map((v) => ({ tipo: 'vale', id: minusculo(v.id) })),
        ];
      },
      // SYNC 9.16, 8.5: a sessão, a venda de origem (a deste terminal ainda pendente retém a troca) e as pessoas que o
      // caixa pode ter criado (o cliente da troca e o do vale).
      async dependencias(_ctx, p: PayloadTrocaRegistrada): Promise<DependenciaEvento[]> {
        const t = p.trocas;
        const pessoas = new Set(
          [t.cliente_id, ...p.vales.map((v) => v.pessoa_id)].flatMap((id) => (id ? [minusculo(id)] : [])),
        );
        return [
          { agregado_tipo: 'sessao_caixa', agregado_id: t.sessao_caixa_id },
          ...(t.venda_origem_id ? [{ agregado_tipo: 'venda', agregado_id: t.venda_origem_id }] : []),
          ...[...pessoas].map((id) => ({ agregado_tipo: 'pessoa', agregado_id: id })),
        ];
      },
      preparar: prepararTroca,
      aplicar: aplicarTroca,
    },
  },
};
