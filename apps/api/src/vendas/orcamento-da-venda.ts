import { dec, decTexto, type PrecosConversaoOrcamento } from '@genesis/shared';
import { sql } from 'drizzle-orm';
import type { AuditoriaService, OrigemAcao } from '../auditoria/auditoria.service.js';
import type { SessaoErp } from '../auth/auth.service.js';
import type { DbEmpresa } from '../tenancy/tenancy.js';

/**
 * O orçamento da venda do ERP convertida (Fase 3, F3-B62; ERP 15.1 › Converter no ERP; D257, D258; README da API ›
 * decisão 291): o que o rascunho guarda do orçamento e o recálculo dele confere a cada gravação.
 *
 * - **O vínculo:** `vendas.orcamento_id` e, por linha, `itens_venda.item_orcamento_id` (sem FK, como o caixa manda). A
 *   pergunta da conversão ("Manter preços" ou "Atualizar") não tem coluna: fica na auditoria `criar` do rascunho
 *   (`depois.orcamento.precos`), como o formulário do rascunho (F3-B56), e o recálculo a lê de lá.
 * - **O preço:** com "Manter preços", a linha do item do orçamento sem preço digitado e sem embalagem fica com o preço
 *   dele nas unidades até a quantidade do orçamento e com o do cadastro nas que passarem (`valorDaLinhaMantida` do
 *   shared, `origem_preco = 'orcamento'`): a diferença para o cadastro que subiu não conta no limite, mas o preço de
 *   volume que o orçamento tinha e a venda perdeu (a quantidade reduzida, o outro item do mix tirado) vai no
 *   `preco_tabela` e conta; o combo, com o preço do kit do orçamento até a quantidade dele. Fora disso (e com
 *   "Atualizar"), o preço do cadastro, como a linha nova.
 * - **O desconto (D258):** o do item do orçamento e o do total dele entram como parcelas próprias, fora do limite do
 *   usuário, na proporção da quantidade que ficou (`min(1, q_venda ÷ q_orçamento)`): tirar o item ou reduzir a
 *   quantidade reduz o desconto do orçamento; o que o usuário der por cima conta no limite e passa a origem do total a
 *   `operador`. A parcela do total é o desconto do orçamento × (Σ `valor_total` dos itens que ficaram, na proporção) ÷
 *   (Σ `valor_total` de todos os itens do orçamento).
 * - **O rascunho excluído (D257):** devolve o orçamento na mesma transação ({@link devolverOrcamentoDoRascunho}).
 */

/** A tela do orçamento (a localização da auditoria; o controller dos orçamentos usa a mesma). */
export const LOCALIZACAO_ORCAMENTOS = 'Vendas › Orçamentos';

/** Um item vivo do orçamento (`itens_orcamento`, sem os excluídos). */
export interface ItemOrcamentoDaVenda {
  id: string;
  sequencia: number;
  produtoId: string;
  variacaoId: string | null;
  quantidade: string;
  precoUnitario: string;
  descontoItem: string;
  valorTotal: string;
}

export interface OrcamentoDaVenda {
  id: string;
  codigo: number;
  precos: PrecosConversaoOrcamento;
  /** O desconto no total do orçamento, em R$ (`orcamentos.desconto_valor`). */
  descontoValor: string;
  itens: Map<string, ItemOrcamentoDaVenda>;
}

/** Os itens vivos do orçamento, na ordem da sequência. */
export async function lerItensOrcamento(db: DbEmpresa, orcamentoId: string): Promise<ItemOrcamentoDaVenda[]> {
  const { rows } = await db.execute<Record<string, unknown>>(sql`
    select id, sequencia, produto_id, variacao_id, quantidade::text as quantidade,
           preco_unitario::text as preco_unitario, desconto_item::text as desconto_item,
           valor_total::text as valor_total
      from itens_orcamento
     where orcamento_id = ${orcamentoId} and excluido_em is null
     order by sequencia`);
  return rows.map((r) => ({
    id: r.id as string,
    sequencia: r.sequencia as number,
    produtoId: r.produto_id as string,
    variacaoId: (r.variacao_id as string | null) ?? null,
    quantidade: r.quantidade as string,
    precoUnitario: r.preco_unitario as string,
    descontoItem: r.desconto_item as string,
    valorTotal: r.valor_total as string,
  }));
}

/**
 * O orçamento do rascunho do ERP (`vendas.orcamento_id`), com a escolha de preços da conversão; nulo na venda sem
 * orçamento e na do caixa (que traz o orçamento pronto, F3-B63). Sem a auditoria da conversão, "Atualizar" (o preço do
 * cadastro: nunca mantém um preço que ninguém escolheu manter).
 */
export async function lerOrcamentoDaVenda(db: DbEmpresa, vendaId: string): Promise<OrcamentoDaVenda | null> {
  const { rows } = await db.execute<Record<string, unknown>>(sql`
    select o.id, o.codigo, o.desconto_valor::text as desconto_valor,
           (select a.depois -> 'orcamento' ->> 'precos' from auditoria a
             where a.entidade = 'vendas' and a.registro_id = v.id and a.acao = 'criar'
             order by a.ocorrido_em, a.id limit 1) as precos
      from vendas v join orcamentos o on o.id = v.orcamento_id
     where v.id = ${vendaId} and v.canal = 'erp'`);
  const o = rows[0];
  if (!o) return null;
  const itens = await lerItensOrcamento(db, o.id as string);
  return {
    id: o.id as string,
    codigo: o.codigo as number,
    precos: o.precos === 'manter' ? 'manter' : 'atualizar',
    descontoValor: o.desconto_valor as string,
    itens: new Map(itens.map((i) => [i.id, i])),
  };
}

/** A proporção do item do orçamento que a linha leva: `min(1, q_venda ÷ q_orçamento)`. */
export function proporcaoDoItem(item: ItemOrcamentoDaVenda, quantidade: string) {
  const q = dec(quantidade);
  const qo = dec(item.quantidade);
  return qo.gt(0) && q.lt(qo) ? q.div(qo) : dec(1);
}

/** O desconto do item do orçamento que a linha leva (R$, na proporção). */
export function descontoItemDoOrcamento(item: ItemOrcamentoDaVenda, quantidade: string): string {
  return decTexto(dec(item.descontoItem).times(proporcaoDoItem(item, quantidade)), 2);
}

/**
 * A parcela do desconto no total do orçamento que a venda leva (R$): o desconto do orçamento × o que ficou dos itens
 * (Σ `valor_total` na proporção) ÷ o total dos itens do orçamento.
 */
export function parcelaDoOrcamento(
  orcamento: OrcamentoDaVenda,
  usados: readonly { item: ItemOrcamentoDaVenda; quantidade: string }[],
): string {
  const desconto = dec(orcamento.descontoValor);
  if (!desconto.gt(0)) return '0.00';
  const base = [...orcamento.itens.values()].reduce((s, i) => s.plus(dec(i.valorTotal)), dec(0));
  if (!base.gt(0)) return '0.00';
  const ficou = usados.reduce(
    (s, u) => s.plus(dec(u.item.valorTotal).times(proporcaoDoItem(u.item, u.quantidade))),
    dec(0),
  );
  if (ficou.gte(base)) return decTexto(desconto, 2);
  return decTexto(desconto.times(ficou).div(base), 2);
}

/**
 * O rascunho do ERP convertido de um orçamento foi excluído (D257; ERP 15.1): o orçamento que aponta para ele volta a
 * `aberto` (`venda_id` e `convertido_em` limpos) e desce de novo aos caixas. Se outra venda do orçamento já chegou (a
 * do caixa que o converteu sem internet, PDV 24.3, mesmo cancelada depois), ele continua Convertido e passa a apontar
 * para ela. Chamado na transação do `DELETE /vendas/:id`, com a trava da versão (7300001) já tomada; a auditoria fica
 * no orçamento. O orçamento que não aponta para este rascunho fica como está.
 */
export async function devolverOrcamentoDoRascunho(
  tx: DbEmpresa,
  ctx: { auditoria: AuditoriaService; origem: OrigemAcao },
  sessao: SessaoErp,
  venda: { id: string; numeroExibicao: string; lojaId: string },
): Promise<void> {
  const { rows } = await tx.execute<{ orcamento_id: string | null }>(
    sql`select orcamento_id from vendas where id = ${venda.id}`,
  );
  const orcamentoId = rows[0]?.orcamento_id ?? null;
  if (!orcamentoId) return;
  const { rows: orc } = await tx.execute<{ codigo: number; status: string; venda_id: string | null }>(sql`
    select codigo, status, venda_id from orcamentos where id = ${orcamentoId} for update`);
  const o = orc[0];
  if (!o || o.status !== 'convertido' || o.venda_id !== venda.id) return;
  const { rows: outras } = await tx.execute<{ id: string; numero_exibicao: string; quando: string }>(sql`
    select id, numero_exibicao, coalesce(finalizada_em, iniciada_em) as quando
      from vendas
     where orcamento_id = ${orcamentoId} and id <> ${venda.id} and excluido_em is null and status <> 'rascunho'
     order by coalesce(finalizada_em, iniciada_em), id
     limit 1`);
  const outra = outras[0];
  if (outra) {
    await tx.execute(sql`
      update orcamentos set venda_id = ${outra.id}, convertido_em = ${outra.quando}, atualizado_por_id = ${sessao.usuarioId}
       where id = ${orcamentoId}`);
  } else {
    await tx.execute(sql`
      update orcamentos set status = 'aberto', venda_id = null, convertido_em = null,
             atualizado_por_id = ${sessao.usuarioId}
       where id = ${orcamentoId}`);
  }
  await ctx.auditoria.registrar(tx, ctx.origem, {
    acao: 'editar',
    entidade: 'orcamentos',
    registroId: orcamentoId,
    lojaId: venda.lojaId,
    localizacao: LOCALIZACAO_ORCAMENTOS,
    descricao: outra
      ? `Rascunho da venda ${venda.numeroExibicao} excluído: o orçamento ${o.codigo} continua convertido na venda ` +
        `${outra.numero_exibicao} do caixa`
      : `Orçamento ${o.codigo} reaberto: o rascunho da venda ${venda.numeroExibicao} foi excluído`,
    antes: { status: 'convertido', venda_id: venda.id },
    depois: outra ? { status: 'convertido', venda_id: outra.id } : { status: 'aberto', venda_id: null },
  });
}
