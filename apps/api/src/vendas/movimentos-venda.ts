/**
 * O estoque, o custo e a comissão do documento da venda (SYNC 10.2; F3-B57, README da API › decisão 284), comuns à
 * venda do caixa (`sync/handlers/vendas.ts`, o `venda.finalizada`) e à venda do ERP (`vendas/finalizar-erp.ts`, o
 * Finalizar): extraídos do handler **sem mudar o comportamento**, com a origem explícita no lugar do `ContextoHandler`.
 * - `montarMovimentos`: as linhas de movimento antes de somar as iguais e travar (`lancarDocumento`). A origem diz o
 *   estoque, a loja, o usuário, o terminal e o evento (nulos na venda do ERP: não há caixa nem evento) e o tipo da saída
 *   (`VENDA_PDV` do caixa, `VENDA_ERP` do ERP), que vale para o item **e** para o complemento com baixa própria; o
 *   insumo da ficha sai como `BAIXA_INSUMO` e o casco cobrado como `VASILHAME_VENDIDO` nos dois. Na baixa interna (só a
 *   do caixa que nasceu na v3, F3-B51), as saídas da mercadoria saem como `BAIXA_INTERNA`;
 * - o lote da baixa de cada item vem resolvido por quem chama (`loteDoMovimento`): no caixa, o informado conferido ou o
 *   achado pelo texto (F3-B20); no ERP, o escolhido no rascunho (já conferido ao gravar) ou nenhum (FEFO);
 * - a baixa do complemento também vem resolvida (`baixaDoComplemento`, com a versão em que o evento nasceu no caixa; a
 *   venda do ERP usa sempre a regra da v2);
 * - os vasilhames (os vazios trazidos e o comodato) só existem na venda do caixa; o ERP passa a lista vazia;
 * - `custoDosItens`, `custoDosComplementos` e `comissoesDosItens`: o custo de cada item pelos movimentos (T22) e a
 *   comissão prevista (F3-B28), as mesmas contas nos dois.
 */
import { comissaoPrevista, dec, decTexto, type Dec, type Valor } from '@genesis/shared';
import { itemDerivadoDocumento, type CadastrosEstoque, type NovoMovimento } from '../estoques/movimentos.js';

const minusculo = (v: string) => v.toLowerCase();

/** O produto não tem saldo próprio (SYNC 10.2): o combo chega desmembrado, o produzido baixa a ficha (D17). */
const TIPOS_SEM_BAIXA_PROPRIA: readonly string[] = ['kit', 'produzido', 'servico'];

/** A saída da mercadoria vendida: a do caixa (`VENDA_PDV`) ou a do ERP (`VENDA_ERP`, F3-B57). */
export type TipoSaidaVenda = 'VENDA_PDV' | 'VENDA_ERP';

/** Um insumo da ficha técnica já multiplicado (o `componentes_estoque[]` do `venda.finalizada`). */
export interface ComponenteEstoqueVenda {
  produto_id: string;
  variacao_id?: string | null;
  quantidade: string;
}

/** O item como o estoque e o custo o leem (os nomes do payload do caixa; o ERP monta o mesmo formato). */
export interface ItemMovimentoVenda {
  id: string;
  produto_id: string;
  variacao_id?: string | null;
  codigo_barras_id?: string | null;
  quantidade: string;
  preco_unitario: string;
  cancelado?: boolean;
  vasilhame_item_origem_id?: string | null;
  componentes_estoque: readonly ComponenteEstoqueVenda[];
}

/** A linha do complemento como o estoque a lê (`itens_venda_complementos`). */
export interface LinhaComplementoVenda {
  id: string;
  quantidade?: string | null;
  componentes_estoque: readonly ComponenteEstoqueVenda[];
}

/** Os cascos da venda do caixa (`vasilhames[]`), com as pessoas já resolvidas (aliases, MD 3.5.2). */
export interface VasilhameMovimentoVenda {
  produto_vasilhame_id: string;
  devolvidos: number;
  emprestados: number;
  /** A pessoa do empréstimo (comodato, F3-B39), obrigatória com `emprestados > 0`. */
  pessoaEmprestimoId: string | null;
  /** A pessoa da devolução dos vazios (a da linha ou, sem ela, o cliente da venda). */
  pessoaDevolucaoId: string | null;
}

/** De onde e de quem é o documento (no lugar do `ContextoHandler` do caixa). */
export interface OrigemMovimentosVenda {
  /** O estoque da baixa (SYNC 10.2; na venda do ERP, o estoque da loja), em minúsculas. */
  estoqueId: string;
  lojaId: string;
  usuarioId: string;
  /** O terminal dono e o evento (nulos na venda do ERP). */
  terminalId: string | null;
  eventoId: string | null;
  tipoVenda: TipoSaidaVenda;
  vendaId: string;
  dataMovimento: Date;
  /** O cliente da venda (MD 3.7.2). */
  pessoaId: string | null;
  /** F3-B51 (D232): a baixa interna que nasceu na v3; as saídas da mercadoria saem como `BAIXA_INTERNA`. */
  baixaInterna: boolean;
}

/** O complemento como a nuvem o tem hoje (MD 3.6.8): o produto vinculado (nulo no livre) e a baixa. */
export interface ComplementoNuvem {
  produtoId: string | null;
  baixaEstoque: boolean;
  quantidadeBaixa: string;
}

/** O item baixa o próprio produto (SYNC 10.2 "Quem baixa"), pelo cadastro **atual** da nuvem. */
function baixaPropria(cad: CadastrosEstoque, item: ItemMovimentoVenda): boolean {
  const p = cad.produtos.get(minusculo(item.produto_id))!;
  return p.controlaEstoque && !TIPOS_SEM_BAIXA_PROPRIA.includes(p.tipo) && !item.componentes_estoque.length;
}

/**
 * O que um complemento escolhido faz no estoque e no custo (F3-B14; MD 3.6.8; SYNC 10.2), pelo cadastro **atual** da
 * nuvem (`produtos_complementos` e o produto vinculado, como o `controla_estoque` do item):
 * - `nenhuma`: livre, sem `baixa_estoque`, desconhecido (`complemento_id` nulo ou que a nuvem não tem), do item
 *   cancelado, ou de um evento que nasceu na v1 (a v1 nunca baixou complemento: o upcast não muda o que ela faz);
 * - `ficha`: a linha traz a `componentes_estoque` (o vinculado Produzido, calculada no caixa ou, no ERP, pelo
 *   `componentesDaFichaComplemento` do shared): os insumos que controlam estoque baixam como `BAIXA_INSUMO`, os outros
 *   entram no custo pelo de referência (T22), como a ficha do item;
 * - `propria`: o vinculado tem saldo próprio (controla estoque e não é `kit`, `produzido` nem `servico`): a saída da
 *   venda (`VENDA_PDV` ou `VENDA_ERP`) de quantidade do item × quantidade do complemento × `quantidade_baixa`;
 * - `referencia`: o vinculado não baixa (não controla estoque, ou é Produzido sem a ficha): só o custo de referência
 *   dele (`preco_custo` × a mesma quantidade, 2 casas).
 */
export type BaixaComplemento =
  | { tipo: 'nenhuma' }
  | { tipo: 'ficha' }
  | { tipo: 'propria' | 'referencia'; produtoId: string; quantidade: string };

export function baixaDoComplemento(
  versaoOrigem: number,
  item: Pick<ItemMovimentoVenda, 'quantidade' | 'cancelado'>,
  linha: Pick<LinhaComplementoVenda, 'quantidade' | 'componentes_estoque'>,
  complemento: ComplementoNuvem | undefined,
  cad: Pick<CadastrosEstoque, 'produtos'>,
): BaixaComplemento {
  if (versaoOrigem < 2 || item.cancelado || !complemento?.baixaEstoque || !complemento.produtoId)
    return { tipo: 'nenhuma' };
  if (linha.componentes_estoque.length) return { tipo: 'ficha' };
  const quantidade = decTexto(
    dec(item.quantidade)
      .times(dec(linha.quantidade ?? '1'))
      .times(dec(complemento.quantidadeBaixa)),
    3,
  );
  // A conta que arredonda a zero (item fracionado × baixa mínima) não tem o que baixar nem custo.
  if (dec(quantidade).isZero()) return { tipo: 'nenhuma' };
  const vinculado = cad.produtos.get(minusculo(complemento.produtoId))!;
  const propria = vinculado.controlaEstoque && !TIPOS_SEM_BAIXA_PROPRIA.includes(vinculado.tipo);
  return { tipo: propria ? 'propria' : 'referencia', produtoId: vinculado.id, quantidade };
}

/** Os complementos da venda com o item dono e o que cada um faz no estoque (`baixaDoComplemento`). */
export interface ComplementoDaVenda {
  linha: LinhaComplementoVenda;
  itemId: string;
  baixa: BaixaComplemento;
}

/** Os dados do documento que `montarMovimentos` lê, além da origem e dos cadastros. */
export interface DocumentoMovimentosVenda {
  itens: readonly ItemMovimentoVenda[];
  /** O lote da baixa do item (minúsculas), já resolvido por quem chama; nulo = FEFO. */
  loteDoMovimento: (item: ItemMovimentoVenda) => string | null;
  complementos: readonly ComplementoDaVenda[];
  vasilhames: readonly VasilhameMovimentoVenda[];
}

/** As linhas de movimento do documento (antes de somar as iguais e travar, `lancarDocumento`). */
export function montarMovimentos(
  origem: OrigemMovimentosVenda,
  cad: CadastrosEstoque,
  doc: DocumentoMovimentosVenda,
): NovoMovimento[] {
  // F3-B51 (D232): na baixa interna que nasceu na v3, as saídas da mercadoria (item, componente do combo, casco cobrado,
  // insumo da ficha e complemento) saem como `BAIXA_INTERNA`; os vazios e o comodato ficam com o tipo próprio. A v1 e a
  // v2 continuam como venda, também no Reprocessar (quem chama decide `origem.baixaInterna`).
  const saida = (tipo: TipoSaidaVenda | 'VASILHAME_VENDIDO' | 'BAIXA_INSUMO') =>
    origem.baixaInterna ? 'BAIXA_INTERNA' : tipo;
  const precisaTipo = (id: string | null, nome: string): string => {
    if (!id) throw new Error(`Empresa sem o tipo de estoque ${nome}`);
    return id;
  };
  const base = {
    estoqueId: origem.estoqueId,
    lojaId: origem.lojaId,
    usuarioId: origem.usuarioId,
    documentoTipo: 'venda' as const,
    documentoId: origem.vendaId,
    dataMovimento: origem.dataMovimento,
    terminalId: origem.terminalId,
    eventoId: origem.eventoId,
    pessoaId: origem.pessoaId,
  };
  const linhas: NovoMovimento[] = [];
  for (const item of doc.itens) {
    if (item.cancelado) continue;
    const produto = cad.produtos.get(minusculo(item.produto_id))!;
    for (const c of item.componentes_estoque) {
      const insumo = cad.produtos.get(minusculo(c.produto_id))!;
      if (!insumo.controlaEstoque) continue;
      linhas.push({
        ...base,
        produtoId: c.produto_id,
        variacaoId: c.variacao_id ?? null,
        tipoEstoqueId: precisaTipo(cad.tipoEstoquePadraoId, 'padrão'),
        tipoMovimento: saida('BAIXA_INSUMO'),
        quantidade: decTexto(dec(c.quantidade).neg(), 3),
        custoReferencia: insumo.precoCusto,
        precoVenda: null,
        documentoItemId: item.id,
        unidadeDocumento: insumo.sigla,
      });
    }
    if (!baixaPropria(cad, item)) continue;
    // Embalagem lida (fardo de 12): a quantidade já vem em unidades base; o código dá a sigla e o fator (SYNC 10.2).
    const codigo = item.codigo_barras_id
      ? cad.codigosBarras.get(minusculo(item.codigo_barras_id))
      : undefined;
    const doProduto = codigo && codigo.produtoId === minusculo(item.produto_id) ? codigo : undefined;
    linhas.push({
      ...base,
      produtoId: item.produto_id,
      variacaoId: item.variacao_id ?? null,
      tipoEstoqueId: precisaTipo(cad.tipoEstoquePadraoId, 'padrão'),
      tipoMovimento: saida(item.vasilhame_item_origem_id ? 'VASILHAME_VENDIDO' : origem.tipoVenda),
      quantidade: decTexto(dec(item.quantidade).neg(), 3),
      custoReferencia: produto.precoCusto,
      precoVenda: item.preco_unitario,
      documentoItemId: item.id,
      // F3-B20 (D76): o lote resolvido por quem chama; nenhum, a baixa cai no FEFO.
      loteId: doc.loteDoMovimento(item),
      unidadeDocumento: doProduto ? (doProduto.sigla ?? produto.sigla) : produto.sigla,
      fator: doProduto ? doProduto.fator : '1',
    });
  }
  // F3-B14: o complemento baixa como item próprio do documento (`documento_item_id` = a linha dele, T4), depois dos
  // itens. A ficha do vinculado Produzido vem calculada (já multiplicada), como a do item.
  for (const { linha, baixa } of doc.complementos) {
    if (baixa.tipo === 'ficha') {
      for (const c of linha.componentes_estoque) {
        const insumo = cad.produtos.get(minusculo(c.produto_id))!;
        if (!insumo.controlaEstoque) continue;
        linhas.push({
          ...base,
          produtoId: c.produto_id,
          variacaoId: c.variacao_id ?? null,
          tipoEstoqueId: precisaTipo(cad.tipoEstoquePadraoId, 'padrão'),
          tipoMovimento: saida('BAIXA_INSUMO'),
          quantidade: decTexto(dec(c.quantidade).neg(), 3),
          custoReferencia: insumo.precoCusto,
          precoVenda: null,
          documentoItemId: linha.id,
          unidadeDocumento: insumo.sigla,
        });
      }
    } else if (baixa.tipo === 'propria') {
      const vinculado = cad.produtos.get(baixa.produtoId)!;
      linhas.push({
        ...base,
        produtoId: baixa.produtoId,
        variacaoId: null,
        tipoEstoqueId: precisaTipo(cad.tipoEstoquePadraoId, 'padrão'),
        tipoMovimento: saida(origem.tipoVenda),
        quantidade: decTexto(dec(baixa.quantidade).neg(), 3),
        custoReferencia: vinculado.precoCusto,
        // O preço do complemento está no item (`preco_unitario` + Σ adicionais, PDV 10.2): o movimento não o divide.
        precoVenda: null,
        documentoItemId: linha.id,
        unidadeDocumento: vinculado.sigla,
      });
    }
  }
  for (const x of doc.vasilhames) {
    const casco = cad.produtos.get(minusculo(x.produto_vasilhame_id))!;
    if (x.emprestados > 0 && casco.controlaEstoque) {
      // F3-B39 (D200): o casco emprestado sai da loja junto com o cheio, do tipo padrão (o do casco cobrado), e não da
      // pilha de vazios; ao custo médio da linha, sem entrar no custo da venda (item derivado, como os vazios).
      linhas.push({
        ...base,
        produtoId: x.produto_vasilhame_id,
        variacaoId: null,
        tipoEstoqueId: precisaTipo(cad.tipoEstoquePadraoId, 'padrão'),
        tipoMovimento: 'VASILHAME_EMPRESTADO',
        quantidade: decTexto(dec(x.emprestados).neg(), 3),
        custoUnitario: null,
        custoReferencia: casco.precoCusto,
        precoVenda: null,
        documentoItemId: itemDerivadoDocumento(origem.vendaId, 'vasilhames'),
        pessoaId: x.pessoaEmprestimoId,
        unidadeDocumento: casco.sigla,
      });
    }
    if (x.devolvidos <= 0 || !casco.controlaEstoque) continue;
    linhas.push({
      ...base,
      produtoId: x.produto_vasilhame_id,
      variacaoId: null,
      tipoEstoqueId: precisaTipo(cad.tipoEstoqueVasilhameVazioId, 'vasilhame_vazio'),
      tipoMovimento: 'VASILHAME_DEVOLVIDO',
      quantidade: decTexto(x.devolvidos, 3),
      // Entrada dos vazios ao custo médio da linha (ou ao de referência do casco): não traz custo novo.
      custoUnitario: null,
      custoReferencia: casco.precoCusto,
      precoVenda: null,
      documentoItemId: itemDerivadoDocumento(origem.vendaId, 'vasilhames'),
      pessoaId: x.pessoaDevolucaoId,
      unidadeDocumento: casco.sigla,
    });
  }
  return linhas;
}

// ---------------------------------------------------------------- custo

/** Σ custo de referência (`preco_custo × quantidade`, 2 casas) dos insumos de uma ficha que não controlam estoque. */
function referenciaDaFicha(
  componentes: readonly Pick<ComponenteEstoqueVenda, 'produto_id' | 'quantidade'>[],
  cad: Pick<CadastrosEstoque, 'produtos'>,
): Dec {
  let soma = dec(0);
  for (const c of componentes) {
    const insumo = cad.produtos.get(minusculo(c.produto_id))!;
    if (!insumo.controlaEstoque) soma = soma.plus(decTexto(dec(insumo.precoCusto).times(c.quantidade), 2));
  }
  return soma;
}

/**
 * Custo dos complementos por item (F3-B14; SYNC 10.2), em minúsculas: Σ `custo_total` dos movimentos de cada linha
 * (`custoPorItem` pelo id dela) mais o de referência do que não baixa — o insumo da ficha sem controle de estoque e o
 * vinculado sem saldo próprio (`referencia`), 2 casas como o `custo_total` do movimento. O livre e o sem baixa não têm
 * custo.
 */
export function custoDosComplementos(
  complementos: readonly ComplementoDaVenda[],
  cad: Pick<CadastrosEstoque, 'produtos'>,
  custoPorItem: ReadonlyMap<string, string>,
): Map<string, Dec> {
  const porItem = new Map<string, Dec>();
  for (const { linha, itemId, baixa } of complementos) {
    let custo: Dec;
    if (baixa.tipo === 'nenhuma') continue;
    if (baixa.tipo === 'ficha') {
      custo = dec(custoPorItem.get(minusculo(linha.id))).plus(
        referenciaDaFicha(linha.componentes_estoque, cad),
      );
    } else if (baixa.tipo === 'propria') {
      custo = dec(custoPorItem.get(minusculo(linha.id)));
    } else {
      custo = dec(decTexto(dec(cad.produtos.get(baixa.produtoId)!.precoCusto).times(baixa.quantidade), 2));
    }
    porItem.set(itemId, (porItem.get(itemId) ?? dec(0)).plus(custo));
  }
  return porItem;
}

/**
 * Custo de cada item (SYNC 10.2, T22), na ordem de `itens`, e o `vendas.custo_total` (2 casas): Σ `custo_total` dos
 * movimentos do item (`custoPorItem`) ÷ quantidade (4 casas). No item com ficha (`componentes_estoque`), o insumo que
 * não controla estoque não baixa, mas entra pelo custo de referência (`preco_custo × quantidade`, 2 casas como o
 * `custo_total` do movimento): sem isso a caipirinha com cachaça controlada e limão sem controle ficava só com o custo
 * da cachaça e a margem saía inflada. O item sem nenhuma baixa e sem ficha fica com o `preco_custo` do cadastro; o
 * cancelado, sem custo (nulo) e fora do total. O custo dos complementos do item (`custoDosComplementos`, F3-B14) soma
 * antes da divisão: a porção com 2 molhos custa a porção mais os molhos.
 */
export function custoDosItens(
  itens: readonly Pick<
    ItemMovimentoVenda,
    'id' | 'produto_id' | 'quantidade' | 'cancelado' | 'componentes_estoque'
  >[],
  cad: Pick<CadastrosEstoque, 'produtos'>,
  custoPorItem: ReadonlyMap<string, string>,
  custoComplementos: ReadonlyMap<string, Dec> = new Map(),
): { unitarios: Array<string | null>; total: string } {
  let total = dec(0);
  const unitarios = itens.map((item) => {
    if (item.cancelado) return null;
    const movimentos = custoPorItem.get(minusculo(item.id));
    const complementos = custoComplementos.get(minusculo(item.id));
    let soma: Dec;
    if (item.componentes_estoque.length) {
      soma = dec(movimentos).plus(referenciaDaFicha(item.componentes_estoque, cad));
    } else if (movimentos !== undefined) {
      soma = dec(movimentos);
    } else {
      const referencia = decTexto(cad.produtos.get(minusculo(item.produto_id))!.precoCusto, 4);
      if (!complementos) {
        total = total.plus(dec(referencia).times(item.quantidade));
        return referencia;
      }
      soma = dec(referencia).times(item.quantidade);
    }
    if (complementos) soma = soma.plus(complementos);
    total = total.plus(soma);
    return decTexto(soma.div(dec(item.quantidade)), 4);
  });
  return { unitarios, total: decTexto(total, 2) };
}

// ---------------------------------------------------------------- comissão

/**
 * O que a comissão prevista lê (F3-B28): o `comissao_pct` de cada produto dos itens (minúsculas; nulo = sem o % próprio,
 * vale o do vendedor), o % de cada vendedor válido e se a venda é de baixa interna (sem comissão, MD 3.10.1; D142).
 */
export interface DadosComissaoVenda {
  produtos: ReadonlyMap<string, string | null>;
  vendedores: ReadonlyMap<string, { comissaoPct: Valor }>;
  consumoInterno: boolean;
}

/**
 * A comissão prevista de cada item (F3-B28; `comissaoPrevista`), na ordem dos itens, com o vendedor já conferido na
 * linha (`vendedores[n]`: o do item ou, sem ele, o da venda). Sem `dados` (nenhum vendedor válido), tudo nulo.
 */
export function comissoesDosItens(
  itens: readonly { produto_id: string; valor_liquido: Valor; cancelado?: boolean }[],
  vendedores: readonly (string | null)[],
  dados: DadosComissaoVenda | null,
): Array<{ comissaoPct: string | null; valorComissao: string | null }> {
  return itens.map((item, n) => {
    const vendedor = vendedores[n] ?? null;
    if (!dados || !vendedor) return { comissaoPct: null, valorComissao: null };
    return comissaoPrevista({
      valorLiquido: item.valor_liquido,
      pctProduto: dados.produtos.get(minusculo(item.produto_id)) ?? null,
      pctVendedor: dados.vendedores.get(vendedor)?.comissaoPct ?? null,
      cancelado: item.cancelado,
      consumoInterno: dados.consumoInterno,
    });
  });
}
