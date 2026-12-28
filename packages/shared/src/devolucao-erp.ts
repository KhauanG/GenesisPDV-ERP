/**
 * Devolução feita no ERP (ERP 15.4.3, "Devolução feita no ERP"; MD 3.13.1; Fase 3, F3-B59; D230, D244, D245,
 * F3-Q45; README da API › decisão 286, do ERP › decisão 129): o cliente devolve itens de uma venda finalizada (do ERP,
 * do caixa de sessão fechada ou de integração) e o ERP grava uma **troca** com `origem = 'erp'`, nas mesmas tabelas da
 * troca do caixa (`trocas` + `itens_troca`):
 *
 * - `GET /vendas/:id/devolucoes/previa` (`vendas.cancelar`): o bloqueio, os avisos do caixa de origem, os itens com o
 *   que ainda pode voltar e o valor de cada um, as resoluções e o resumo do vale;
 * - `POST /vendas/:id/devolucoes` (`vendas.ver` e `vendas.cancelar`): o `id` da devolução vem da tela (a repetição do
 *   mesmo pedido não devolve de novo, não emite outro vale e não repete os 4 dígitos);
 * - `POST /vendas/:id/devolucoes/:trocaId/cancelar` (as mesmas permissões): o estorno da devolução, com o vale
 *   cancelado (409 com o vale já usado ou reservado num caixa).
 *
 * As contas puras (o valor pela regra do restante e o combo inteiro) são as do caixa (`RegrasTroca` do PDV), para a
 * tela mostrar o mesmo valor que a API grava (`devolucao-erp.spec.ts`).
 */
import { z } from 'zod';
import { dec, decTexto, type Valor } from './decimal.js';
import {
  DESTINOS_ITEM_TROCA,
  MOTIVO_CANCELAMENTO_VENDA_MAX,
  MOTIVO_CANCELAMENTO_VENDA_MIN,
} from './sync/eventos.js';
import type { ValeEmitidoErp } from './vales-erp.js';
import type { AvisoCancelamentoVenda, VendaDetalhe } from './vendas.js';

/**
 * As resoluções da devolução no ERP (F3-Q45): o vale-troca (emitido pelo caixa 00, como o vale do cancelamento, D230)
 * ou o dinheiro (só registrado até a Fase 4: nenhum movimento de caixa nem conta corrente). A troca imediata não existe
 * no ERP (`ck_trocas_erp`): faz-se uma venda nova.
 */
export const RESOLUCOES_DEVOLUCAO_ERP = ['vale_troca', 'dinheiro'] as const;
export type ResolucaoDevolucaoErp = (typeof RESOLUCOES_DEVOLUCAO_ERP)[number];
export const ROTULOS_RESOLUCAO_DEVOLUCAO_ERP: Record<ResolucaoDevolucaoErp, string> = {
  vale_troca: 'Vale-troca',
  dinheiro: 'Dinheiro (devolvido fora do caixa)',
};
/** O máximo de linhas de uma devolução (a venda do ERP tem até 500 itens; a tela manda só as escolhidas). */
export const ITENS_DEVOLUCAO_MAXIMO = 500;

const motivo = z
  .string('Informe o motivo')
  .trim()
  .min(
    MOTIVO_CANCELAMENTO_VENDA_MIN,
    `Informe o motivo com ${MOTIVO_CANCELAMENTO_VENDA_MIN} a ${MOTIVO_CANCELAMENTO_VENDA_MAX} caracteres`,
  )
  .max(
    MOTIVO_CANCELAMENTO_VENDA_MAX,
    `Informe o motivo com ${MOTIVO_CANCELAMENTO_VENDA_MIN} a ${MOTIVO_CANCELAMENTO_VENDA_MAX} caracteres`,
  );

/** A quantidade devolvida de uma linha: texto ("2", "0,5"), maior que zero e com até 3 casas (`itens_troca.quantidade`). */
const quantidadeDevolvida = z.union([z.number(), z.string().trim()]).transform((v, ctx) => {
  const texto = typeof v === 'number' ? (Number.isFinite(v) ? v.toString() : '') : v.replace(',', '.');
  if (!/^\d{1,9}(\.\d{1,3})?$/.test(texto) || !dec(texto).gt(0)) {
    ctx.addIssue({ code: 'custom', message: 'Informe a quantidade, maior que zero e com até 3 casas.' });
    return z.NEVER;
  }
  return decTexto(texto, 3);
});

/** Uma linha da devolução: o item da venda, a quantidade, o destino da mercadoria e o motivo do item (opcional). */
export const itemDevolucaoVendaSchema = z.object({
  itemVendaId: z.uuid('Item inválido'),
  quantidade: quantidadeDevolvida,
  destino: z.enum(DESTINOS_ITEM_TROCA, 'Destino inválido').default('estoque'),
  motivo: z.preprocess(
    (v) => (typeof v === 'string' && !v.trim() ? null : v),
    z.string().trim().max(255, 'O motivo do item tem no máximo 255 caracteres').nullable().default(null),
  ),
});
export type ItemDevolucaoVenda = z.infer<typeof itemDevolucaoVendaSchema>;

/**
 * `POST /vendas/:id/devolucoes`: o `id` (UUID gerado pela tela ao abrir o modal: a idempotência), o motivo (15 a 255,
 * a regra do cancelamento: `trocas.motivo` não aceita nulo), a resolução, as linhas (um item da venda uma vez só),
 * `confirmarAvisos` (o "Estou ciente" dos avisos do caixa de origem) e o cliente do vale quando a venda não tem cliente
 * e o vale passa de `pdv.vale_exige_cliente_acima`.
 */
export const devolverVendaSchema = z
  .object({
    id: z.uuid('Devolução inválida'),
    motivo,
    resolucao: z.enum(RESOLUCOES_DEVOLUCAO_ERP, 'Escolha como o valor volta ao cliente'),
    itens: z
      .array(itemDevolucaoVendaSchema)
      .min(1, 'Escolha ao menos um item para devolver')
      .max(ITENS_DEVOLUCAO_MAXIMO, `No máximo ${ITENS_DEVOLUCAO_MAXIMO} itens`),
    confirmarAvisos: z.boolean().default(false),
    clienteValeId: z.preprocess(
      (v) => (v === '' ? null : v),
      z.uuid('Cliente inválido').nullable().default(null),
    ),
  })
  .superRefine((d, ctx) => {
    const vistos = new Set<string>();
    d.itens.forEach((i, n) => {
      const id = i.itemVendaId.toLowerCase();
      if (vistos.has(id))
        ctx.addIssue({
          code: 'custom',
          path: ['itens', n, 'itemVendaId'],
          message: 'Item repetido na devolução',
        });
      vistos.add(id);
    });
  });
export type DevolverVenda = z.infer<typeof devolverVendaSchema>;
export type DevolverVendaEntrada = z.input<typeof devolverVendaSchema>;

/** `POST /vendas/:id/devolucoes/:trocaId/cancelar`: o motivo (15 a 255), gravado em `trocas.motivo_cancelamento`. */
export const cancelarDevolucaoSchema = z.object({ motivo });
export type CancelarDevolucao = z.infer<typeof cancelarDevolucaoSchema>;

/**
 * Por que a venda não se devolve pelo ERP (o `codigo` vai também em `detalhes.codigo` do erro da API): os bloqueios do
 * cancelamento (D245; a função comum do `cancelamento-erp.ts`, sem o `com_troca`: devolver o resto de uma venda já
 * devolvida em parte é permitido, e sem o da integração: a venda de integração se devolve aqui) — `ja_cancelada`,
 * `nao_finalizada`, `documento_fiscal` (fase fiscal), `cancelamento_pendente_no_caixa`, `sessao_aberta` ("faça a troca
 * no caixa") —, a baixa interna (`baixa_interna`: não tem troca, como no caixa, F3-B52) e `nada_a_devolver` (todo item
 * já voltou).
 */
export const BLOQUEIOS_DEVOLUCAO_VENDA = [
  'ja_cancelada',
  'nao_finalizada',
  'documento_fiscal',
  'cancelamento_pendente_no_caixa',
  'sessao_aberta',
  'baixa_interna',
  'nada_a_devolver',
] as const;
export type BloqueioDevolucaoVenda = (typeof BLOQUEIOS_DEVOLUCAO_VENDA)[number];

/** Um item da venda como a devolução o oferece (o cancelado e o casco cobrado ficam de fora, D219). */
export interface ItemDevolvivelVenda {
  itemVendaId: string;
  sequencia: number;
  produtoId: string;
  produtoCodigo: number | null;
  descricao: string;
  unidade: string;
  quantidade: string;
  quantidadeDevolvida: string;
  /** O que ainda pode voltar: `quantidade − quantidade_devolvida` (3 casas). */
  devolvivel: string;
  valorLiquido: string;
  /** O grupo do combo (`kit_grupo_id`): com `kitParcial` desligado, devolve-se o grupo inteiro, na mesma proporção. */
  kitGrupoId: string | null;
  kitDescricao: string | null;
  /**
   * A linha não tem saída de estoque própria (o produzido pela ficha, o serviço, o produto que não controla estoque):
   * só o valor volta, a mercadoria não entra no estoque (D93).
   */
  soValor: boolean;
}

/** `GET /vendas/:id/devolucoes/previa` (`vendas.cancelar`): o que o modal mostra antes de devolver. */
export interface PreviaDevolucaoVenda {
  podeDevolver: boolean;
  bloqueio: { codigo: BloqueioDevolucaoVenda; mensagem: string } | null;
  /** Os avisos do caixa de origem (offline, eventos pendentes, versão que não lê a projeção): todos pedem o "ciente". */
  avisos: AvisoCancelamentoVenda[];
  itens: ItemDevolvivelVenda[];
  /** `pdv.troca_kit_parcial` da loja: ligada, o combo volta em parte; desligada (padrão), o grupo inteiro. */
  kitParcial: boolean;
  /** As resoluções aceitas agora: o vale-troca só com a v3 do `venda.finalizada` anunciada (D230). */
  resolucoes: ResolucaoDevolucaoErp[];
  /** O vale-troca a emitir (validade, cliente e conferência da loja); `null` sem a resolução vale. */
  vale: {
    validadeDias: number;
    exigeClienteAcima: string;
    exigeConferencia: boolean;
    clienteId: string | null;
    clienteNome: string | null;
  } | null;
}

/** O que a devolução gravou (ou já tinha gravado, `jaExistia`, na repetição do mesmo pedido). */
export interface DevolucaoGravada {
  trocaId: string;
  codigo: number | null;
  valorTotal: string;
  resolucao: ResolucaoDevolucaoErp;
  jaExistia: boolean;
}

/**
 * A resposta do `POST /vendas/:id/devolucoes`: o detalhe da venda (com a devolução no bloco "Trocas"), a devolução e,
 * na resolução vale, o vale emitido com os 4 dígitos, que só aparecem aqui (nunca na repetição do pedido).
 */
export interface RespostaDevolverVenda extends VendaDetalhe {
  devolucaoGravada: DevolucaoGravada;
  valeEmitido: ValeEmitidoErp | null;
}

// ---------------------------------------------------------------------------------------------------------------
// As contas (puras; as mesmas do caixa)

/** O item da venda como as contas o leem. */
export interface ItemVendaParaDevolucao {
  quantidade: Valor;
  quantidadeDevolvida: Valor;
  valorLiquido: Valor;
}

/** O que ainda pode voltar do item (`RegrasTroca.Devolvivel`): vendido − já devolvido, nunca abaixo de zero (3 casas). */
export function devolvivelDoItem(
  item: Pick<ItemVendaParaDevolucao, 'quantidade' | 'quantidadeDevolvida'>,
): string {
  const resto = dec(item.quantidade).minus(dec(item.quantidadeDevolvida));
  return decTexto(resto.gt(0) ? resto : 0, 3);
}

/**
 * O valor de devolver `quantidade` do item pela **regra do restante** (Padrões da Fase 3; `RegrasTroca.ValorDevolvido`
 * do caixa): `Arred2(VL × (D + q) ÷ V) − Arred2(VL × D ÷ V)`, com D = o já devolvido (limitado ao vendido) e D + q
 * limitado ao vendido. Assim a última unidade leva o resto dos centavos e a soma das devoluções fecha no líquido do item.
 */
export function valorDevolvidoDoItem(item: ItemVendaParaDevolucao, quantidade: Valor): string {
  const vendido = dec(item.quantidade);
  const q = dec(quantidade);
  if (!vendido.gt(0) || !q.gt(0)) return '0.00';
  const devolvida = dec(item.quantidadeDevolvida).lt(vendido) ? dec(item.quantidadeDevolvida) : vendido;
  const ate = devolvida.plus(q).lt(vendido) ? devolvida.plus(q) : vendido;
  const vl = dec(item.valorLiquido);
  const ateValor = vl.times(ate).div(vendido).toDecimalPlaces(2);
  const antesValor = vl.times(devolvida).div(vendido).toDecimalPlaces(2);
  return decTexto(ateValor.minus(antesValor), 2);
}

/** O `valor_unitario` do item da troca (`RegrasTroca.ValorUnitario`): o total ÷ a quantidade, em 4 casas. */
export function valorUnitarioDevolvido(valorTotal: Valor, quantidade: Valor): string {
  const q = dec(quantidade);
  return q.gt(0) ? decTexto(dec(valorTotal).div(q), 4) : '0.0000';
}

/**
 * Com `pdv.troca_kit_parcial` desligada, cada grupo de combo tocado volta inteiro (`RegrasTroca.KitsInteiros` do
 * caixa): todas as linhas oferecidas do grupo, na mesma proporção do vendido (devolver um kit de dois devolve metade de
 * cada linha), conferida em produto cruzado (exato, sem arredondar a divisão). Devolve os grupos que não fecham.
 */
export function gruposDeKitIncompletos(
  linhasDaVenda: ReadonlyArray<{
    itemVendaId: string;
    kitGrupoId: string | null;
    quantidade: Valor;
    oferecida: boolean;
  }>,
  escolhidos: ReadonlyArray<{ itemVendaId: string; quantidade: Valor }>,
): string[] {
  const porItem = new Map(escolhidos.map((e) => [e.itemVendaId.toLowerCase(), dec(e.quantidade)]));
  const linhaDoItem = new Map(linhasDaVenda.map((l) => [l.itemVendaId.toLowerCase(), l]));
  const tocados = new Set<string>();
  for (const e of escolhidos) {
    const grupo = linhaDoItem.get(e.itemVendaId.toLowerCase())?.kitGrupoId;
    if (grupo) tocados.add(grupo.toLowerCase());
  }
  const incompletos: string[] = [];
  for (const grupo of tocados) {
    const linhas = linhasDaVenda.filter((l) => l.oferecida && l.kitGrupoId?.toLowerCase() === grupo);
    let referencia: { escolhida: ReturnType<typeof dec>; vendida: ReturnType<typeof dec> } | null = null;
    let fecha = true;
    for (const l of linhas) {
      const escolhida = porItem.get(l.itemVendaId.toLowerCase());
      const vendida = dec(l.quantidade);
      if (!escolhida || !vendida.gt(0)) {
        fecha = false;
        break;
      }
      if (referencia && !escolhida.times(referencia.vendida).eq(referencia.escolhida.times(vendida))) {
        fecha = false;
        break;
      }
      referencia ??= { escolhida, vendida };
    }
    if (!fecha) incompletos.push(grupo);
  }
  return incompletos;
}
