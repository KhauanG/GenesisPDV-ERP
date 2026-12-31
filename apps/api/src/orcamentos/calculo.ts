/**
 * O preço e a conta dos itens do orçamento do ERP (Fase 3, F3-B61; ERP 15.1; README da API › decisão 290): a mesma regra
 * de preço do caixa e da venda do ERP (F3-B54, `resolverPrecoDec` + `valorDaLinha` sobre o `lerProdutos` do rascunho) e
 * a mesma conta (`calcularOrcamento` do shared, que é o `calcularVenda`). O orçamento não guarda o que a linha da venda
 * guarda (embalagem, lote, complemento, a troca de componente do combo, `itens_orcamento` não tem essas colunas): o caixa
 * e a conversão escolhem isso ao importar, então aqui não se escolhe nada disso.
 *
 * - **Produto simples:** a regra do caixa no varejo à vista (sem `F8`, sem parcelado), com a soma do produto e do grupo
 *   ativo entre as linhas do orçamento (PDV 11.3) e o `pdv.usa_preco_volume` da loja. O genérico e o "Solicita preço"
 *   exigem o preço digitado; nos demais, o preço informado é o "Alterar preço" (`vendas.alterar_preco`).
 * - **Combo (kit):** uma linha só, com o preço do kit (`precoSemQuantidade`) e a composição padrão; a quantidade é
 *   inteira e o desconto do item e o preço digitado são recusados (como na venda: o desconto vai no total).
 * - **Preço mantido na revisão:** o item gravado que volta com o mesmo produto, a mesma variação e a mesma quantidade
 *   fica com o preço do orçamento (`origem_preco = 'orcamento'`, sem nova conferência de alteração): revisar o texto ou o
 *   desconto não reprecifica o que o cliente já viu. Mudar um dos três refaz o preço pelo cadastro.
 */
import {
  calcularOrcamento,
  dec,
  decTexto,
  ErroCalculoVenda,
  motivoQuantidadeInvalida,
  precoSemQuantidade,
  resolverPrecoDec,
  valorBrutoComboOrcamento,
  valorDaLinha,
  type DescontoInformado,
  type ItemOrcamento,
  type LinhaCalculoOrcamento,
  type OrcamentoCalculado,
  type OrigemPrecoItem,
} from '@genesis/shared';
import { sql } from 'drizzle-orm';
import { ErroApi } from '../comum/erros.js';
import { lerConfiguracao } from '../configuracoes/valores.js';
import type { DbEmpresa } from '../tenancy/tenancy.js';
import {
  lerPosicoesCombo,
  lerProdutos,
  motivoComponente,
  motivoProibidoNoCombo,
  regra,
  type ProdutoCadastro,
} from '../vendas/rascunho-erp.js';

/**
 * A situação derivada do orçamento (ERP 15.1; MD 3.11.1) com o "hoje" no fuso da loja (alias `o` e `l`): a do
 * `situacaoOrcamento` do shared, na listagem dos orçamentos e na ficha da pessoa (F4-B12).
 */
export const SITUACAO_ORCAMENTO = sql`(case when o.status = 'cancelado' then 'cancelado'
  when o.status = 'convertido' then 'convertido'
  when o.valido_ate < (now() at time zone l.fuso_horario)::date then 'expirado'
  when o.respondido = 'aprovado' then 'aprovado'
  when o.respondido = 'recusado' then 'recusado'
  else 'aberto' end)`;

/** O item já gravado no orçamento (a edição casa por `id`). */
export interface ItemGravadoOrcamento {
  id: string;
  sequencia: number;
  produtoId: string;
  variacaoId: string | null;
  quantidade: string;
  precoUnitario: string;
  descontoItem: string;
  valorTotal: string;
  descricao: string;
  observacao: string | null;
}

/** A linha precificada, na ordem da tela (`n` = o número do item na tela, 1..N). */
export interface LinhaOrcamento {
  n: number;
  id: string | null;
  produto: ProdutoCadastro;
  variacaoId: string | null;
  descricao: string;
  unidade: string;
  quantidade: string;
  precoTabela: string;
  precoUnitario: string;
  valorBruto: string;
  origemPreco: OrigemPrecoItem;
  combo: boolean;
  /** O preço do orçamento ficou (item gravado sem mudança de produto, variação e quantidade). */
  mantido: boolean;
  /** O "Alterar preço" num produto que não pede preço (exige `vendas.alterar_preco`). */
  precoAlterado: boolean;
  descontoItem: DescontoInformado | null;
  observacao: string | null;
}

const erroItem = (n: number, mensagem: string) => regra(`Item ${n}: ${mensagem}`, { item: n });

/** O erro do cálculo do shared vira 422 com o código da regra (e o item, quando é dele). */
export function traduzirCalculoOrcamento<T>(fn: () => T, n?: number): T {
  try {
    return fn();
  } catch (e) {
    if (e instanceof ErroCalculoVenda)
      throw regra(n === undefined ? e.message : `Item ${n}: ${e.message}`, {
        codigo: e.codigo,
        ...(n === undefined ? {} : { item: n }),
      });
    throw e;
  }
}

const t4 = (v: string) => decTexto(v, 4);

/**
 * Precifica os itens do orçamento pelo cadastro da loja (o cabeçalho deste arquivo). `gravados` são os itens vivos do
 * orçamento em edição (vazio na criação e na prévia sem `orcamentoId`). Recusa com 422 (e o número do item) o item de
 * outro orçamento ou repetido, o produto inexistente, inativo, não vendável, sem preço, a variação fora do cadastro ou
 * inativa, a quantidade fora das bordas, o combo sem composição e o preço que falta no genérico.
 */
export async function precificarOrcamento(
  tx: DbEmpresa,
  lojaId: string,
  itens: readonly ItemOrcamento[],
  gravados: ReadonlyMap<string, ItemGravadoOrcamento> = new Map(),
): Promise<LinhaOrcamento[]> {
  if (itens.length === 0) return [];
  const ids = itens.map((i) => i.produtoId);
  const [usaPrecoVolume, kits, { rows: variacoes }] = await Promise.all([
    lerConfiguracao<boolean>(tx, 'pdv.usa_preco_volume', lojaId),
    lerPosicoesCombo(tx, ids),
    tx.execute<Record<string, unknown>>(sql`
      select v.id, v.produto_id, v.nome, v.ativo from produtos_variacoes v
       where v.produto_id = any(${`{${[...new Set(ids)].join(',')}}`}::uuid[]) and v.excluido_em is null`),
  ]);
  const componentes = [...kits.values()].flat().map((p) => p.componenteId);
  const produtos = await lerProdutos(tx, [...ids, ...componentes], lojaId);

  // Primeiro o cadastro e a quantidade de cada linha; depois a soma do produto e do grupo para o preço (PDV 11.3).
  type Conferida = {
    n: number;
    item: ItemOrcamento;
    produto: ProdutoCadastro;
    descricao: string;
    gravado: ItemGravadoOrcamento | null;
    mantem: boolean;
  };
  // O mesmo `id` duas vezes faria as duas linhas gravarem no mesmo item (a segunda por cima) e o cabeçalho somar as duas.
  const vistos = new Set<string>();
  const conferidas: Conferida[] = itens.map((item, i) => {
    const n = i + 1;
    if (item.id !== null && !gravados.has(item.id))
      throw erroItem(n, 'o item não é deste orçamento (recarregue a tela).');
    if (item.id !== null) {
      if (vistos.has(item.id)) throw erroItem(n, 'item repetido (recarregue a tela).');
      vistos.add(item.id);
    }
    const gravado = item.id === null ? null : gravados.get(item.id)!;
    const produto = produtos.get(item.produtoId);
    if (!produto) throw erroItem(n, 'produto não encontrado.');
    const motivo = motivoComponente(produto);
    if (motivo) throw erroItem(n, motivo);
    let descricao = produto.nome;
    if (produto.tipo === 'kit') {
      if (item.variacaoId !== null) throw erroItem(n, 'o combo não tem variação.');
      if (item.descontoItem !== null) throw erroItem(n, 'é um combo: dê o desconto no total do orçamento.');
      const posicoes = kits.get(produto.id) ?? [];
      if (posicoes.length === 0)
        throw erroItem(n, `o combo ${produto.nome} está sem composição — procure o gerente.`);
      for (const posicao of posicoes) {
        const padrao = produtos.get(posicao.componenteId);
        const rotulo = posicao.rotulo ?? padrao?.nome ?? 'Componente';
        if (!padrao) throw erroItem(n, `componente de "${rotulo}" fora do cadastro — procure o gerente.`);
        const m = motivoComponente(padrao) ?? motivoProibidoNoCombo(padrao);
        if (m) throw erroItem(n, `${padrao.nome}: ${m} — procure o gerente.`);
        if (padrao.tipo === 'kit')
          throw erroItem(n, 'Combo dentro de combo não é permitido — procure o gerente.');
      }
    } else if (item.variacaoId !== null) {
      const v = variacoes.find((x) => x.id === item.variacaoId && x.produto_id === produto.id);
      if (!v) throw erroItem(n, 'variação fora do cadastro deste produto.');
      if (v.ativo !== true) throw erroItem(n, `a variação ${v.nome as string} está inativa.`);
      descricao = `${produto.nome} ${v.nome as string}`;
    } else if (
      produto.tipo === 'com_variacoes' &&
      variacoes.some((v) => v.produto_id === produto.id && v.ativo === true)
    ) {
      throw erroItem(n, `escolha a variação de ${produto.nome}.`);
    }
    const qtdMotivo = motivoQuantidadeInvalida(
      item.quantidade,
      produto.fracionavel && produto.tipo !== 'kit',
    );
    if (qtdMotivo) throw erroItem(n, qtdMotivo);
    const mesmo =
      gravado !== null &&
      gravado.produtoId === produto.id &&
      gravado.variacaoId === item.variacaoId &&
      dec(gravado.quantidade).eq(dec(item.quantidade));
    // O preço informado igual ao gravado não é uma alteração nova (a tela manda o preço da linha como está).
    const mantem =
      mesmo && (item.precoManual === null || dec(item.precoManual).eq(dec(gravado.precoUnitario)));
    return { n, item, produto, descricao: descricao.slice(0, 120), gravado, mantem };
  });

  const porProduto = new Map<string, ReturnType<typeof dec>>();
  const porGrupo = new Map<string, ReturnType<typeof dec>>();
  for (const c of conferidas) {
    if (c.produto.tipo === 'kit') continue;
    const q = dec(c.item.quantidade);
    porProduto.set(c.produto.id, (porProduto.get(c.produto.id) ?? dec(0)).plus(q));
    if (c.produto.grupoId)
      porGrupo.set(c.produto.grupoId, (porGrupo.get(c.produto.grupoId) ?? dec(0)).plus(q));
  }
  const parametros = { usaPrecoVolume: usaPrecoVolume === true, lojaId, tipoPreco: 'varejo' as const };

  return conferidas.map((c): LinhaOrcamento => {
    const { n, item, produto } = c;
    const quantidade = decTexto(item.quantidade, 3);
    const base = {
      n,
      id: item.id,
      produto,
      variacaoId: item.variacaoId,
      descricao: c.descricao,
      unidade: produto.unidade,
      quantidade,
      combo: produto.tipo === 'kit',
      descontoItem: item.descontoItem,
      observacao: item.observacao,
    };
    if (c.mantem) {
      const preco = t4(c.gravado!.precoUnitario);
      const bruto = dec(quantidade).times(dec(preco)).toDecimalPlaces(2);
      return {
        ...base,
        precoTabela: preco,
        precoUnitario: preco,
        valorBruto: decTexto(bruto, 2),
        origemPreco: 'orcamento',
        mantido: true,
        precoAlterado: false,
      };
    }
    if (produto.tipo === 'kit') {
      if (item.precoManual !== null) throw erroItem(n, 'o preço do combo não se altera.');
      const kit = precoSemQuantidade(produto.preco);
      if (!dec(kit.preco).gt(0))
        throw erroItem(n, `Produto sem preço — procure o supervisor (${produto.nome}).`);
      const bruto = valorBrutoComboOrcamento(kit.preco, quantidade);
      if (typeof bruto !== 'string') throw erroItem(n, bruto.motivo);
      return {
        ...base,
        precoTabela: kit.preco,
        precoUnitario: kit.preco,
        valorBruto: bruto,
        origemPreco: kit.origem,
        mantido: false,
        precoAlterado: false,
      };
    }
    const pedePreco = produto.solicitaPreco || produto.generico;
    if (pedePreco && item.precoManual === null) throw erroItem(n, `informe o preço de ${produto.nome}.`);
    if (!pedePreco && item.precoManual === null && !dec(produto.precoBase).gt(0))
      throw erroItem(n, `Produto sem preço — procure o supervisor (${produto.nome}).`);
    const linha = traduzirCalculoOrcamento(() => {
      const resolvido = resolverPrecoDec(
        produto.preco,
        porProduto.get(produto.id)!,
        produto.grupoId ? porGrupo.get(produto.grupoId)! : null,
        parametros,
        { manual: item.precoManual === null ? null : { preco: item.precoManual, digitado: pedePreco } },
      );
      return valorDaLinha(resolvido, quantidade, {});
    }, n);
    return {
      ...base,
      precoTabela: linha.precoTabela,
      precoUnitario: linha.precoUnitario,
      valorBruto: linha.valorBruto,
      origemPreco: linha.origemPreco,
      mantido: false,
      precoAlterado: !pedePreco && item.precoManual !== null,
    };
  });
}

/** A conta do orçamento sobre as linhas precificadas (o `calcularOrcamento` do shared), com o erro em 422. */
export function totaisOrcamento(
  linhas: readonly LinhaOrcamento[],
  descontoTotal: DescontoInformado | null,
): OrcamentoCalculado {
  const entrada: LinhaCalculoOrcamento[] = linhas.map((l) => ({
    sequencia: l.n,
    quantidade: l.quantidade,
    precoTabela: l.precoTabela,
    valorBruto: l.valorBruto,
    origemPreco: l.origemPreco,
    descontoItem: l.descontoItem,
    combo: l.combo,
  }));
  try {
    return calcularOrcamento(entrada, descontoTotal);
  } catch (e) {
    if (!(e instanceof ErroCalculoVenda)) throw e;
    // O desconto do item recusado leva o número do item na mensagem do shared ("… do item 2 …"); o resto é do total.
    const item = e.codigo === 'DESCONTO_ITEM_INVALIDO' ? /\bitem (\d+)/.exec(e.message) : null;
    throw new ErroApi('REGRA_NEGOCIO', e.message, {
      detalhes: { codigo: e.codigo, ...(item ? { item: Number(item[1]) } : {}) },
    });
  }
}
