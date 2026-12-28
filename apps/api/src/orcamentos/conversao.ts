import {
  criarRascunhoVendaSchema,
  decTexto,
  OBSERVACAO_VENDA_MAX,
  type ConversaoOrcamento,
  type converterOrcamentoSchema,
  type PrecosConversaoOrcamento,
} from '@genesis/shared';
import { sql } from 'drizzle-orm';
import type { z } from 'zod';
import type { SessaoErp } from '../auth/auth.service.js';
import { orcamentos } from '../database/empresa/schema/index.js';
import type { DbEmpresa } from '../tenancy/tenancy.js';
import { LOCALIZACAO_ORCAMENTOS, lerItensOrcamento } from '../vendas/orcamento-da-venda.js';
import { criarRascunhoErp, regra, type ContextoRascunho } from '../vendas/rascunho-erp.js';

/**
 * "Converter em venda" no ERP (ERP 15.1 › Converter no ERP; Fase 3, F3-B62; D257, D258; README da API › decisão 291):
 * o rascunho da venda do ERP (F3-B56) nasce do orçamento e o orçamento vira Convertido na mesma transação.
 *
 * - **Quem chama** (o `POST /orcamentos/:id/converter`) já travou o orçamento (`for update`, depois da 7300001),
 *   recusou o convertido, o cancelado, o inativo e a reserva vigente de um caixa, e conferiu a versão lida pela tela.
 * - **Expirado:** só com `confirmarExpirado` (422 `orcamento_expirado` sem ele); a pergunta de preços vem como
 *   "Atualizar" por padrão no expirado e "Manter" no válido (a tela pergunta; a API aceita a escolha explícita).
 * - **O rascunho:** a loja do orçamento; o cliente (a pessoa do cadastro ainda ativa; sem ela, o nome do orçamento como
 *   `nome_nota`); o vendedor que ainda é vendedor ativo; varejo; sem o desconto padrão do cliente (as condições do
 *   orçamento prevalecem; a tela pode ligá-lo); as observações e as condições de pagamento na observação da venda; os
 *   itens vivos na ordem do orçamento, cada um com o `item_orcamento_id` (o preço digitado só no genérico e no
 *   "Solicita preço"; o combo na composição padrão; sem lote, que sai pelo FEFO no Finalizar; os complementos ficam por
 *   escolher no formulário). Os descontos do orçamento entram pelo vínculo, fora do limite (D258).
 */
export async function converterOrcamentoErp(
  tx: DbEmpresa,
  ctx: ContextoRascunho,
  sessao: SessaoErp,
  orcamento: { id: string; codigo: number; lojaId: string; descontoValor: string },
  dados: z.infer<typeof converterOrcamentoSchema>,
): Promise<ConversaoOrcamento> {
  const { rows } = await tx.execute<Record<string, unknown>>(sql`
    select o.pessoa_id, o.nome, o.vendedor_id, o.observacoes, o.condicoes_pagamento, o.valido_ate::text as valido_ate,
           o.valido_ate < (now() at time zone l.fuso_horario)::date as expirado,
           exists (select 1 from pessoas p where p.id = o.pessoa_id and p.excluido_em is null and p.ativa) as pessoa_viva,
           exists (select 1 from usuarios u where u.id = o.vendedor_id and u.excluido_em is null and u.vendedor
                    and u.ativo) as vendedor_vivo
      from orcamentos o join lojas l on l.id = o.loja_id
     where o.id = ${orcamento.id}`);
  const o = rows[0]!;
  const expirado = o.expirado === true;
  if (expirado && !dados.confirmarExpirado)
    throw regra(
      `O orçamento venceu em ${(o.valido_ate as string).split('-').reverse().join('/')}: confirme para converter ` +
        '(os preços são atualizados por padrão).',
      { motivo: 'orcamento_expirado' },
    );
  const precos: PrecosConversaoOrcamento = dados.precos ?? (expirado ? 'atualizar' : 'manter');

  const itens = await lerItensOrcamento(tx, orcamento.id);
  if (itens.length === 0) throw regra('O orçamento não tem itens para converter.', { motivo: 'sem_itens' });
  const { rows: pede } = await tx.execute<{ id: string }>(sql`
    select p.id from produtos p
     where p.id = any(${`{${[...new Set(itens.map((i) => i.produtoId))].join(',')}}`}::uuid[])
       and (p.solicita_preco_pdv or p.generico)`);
  const pedePreco = new Set(pede.map((p) => p.id));

  const clienteId = o.pessoa_viva === true ? (o.pessoa_id as string) : null;
  const observacao = [
    (o.observacoes as string | null)?.trim() || null,
    (o.condicoes_pagamento as string | null)?.trim()
      ? `Condições de pagamento: ${(o.condicoes_pagamento as string).trim()}`
      : null,
  ]
    .filter(Boolean)
    .join('\n')
    .slice(0, OBSERVACAO_VENDA_MAX);
  const conteudo = criarRascunhoVendaSchema.parse({
    lojaId: orcamento.lojaId,
    clienteId,
    nomeNota: clienteId ? null : (o.nome as string).trim().slice(0, 60) || null,
    vendedorId: o.vendedor_vivo === true ? (o.vendedor_id as string) : null,
    tipoPreco: 'varejo',
    descontoCliente: false,
    itens: itens.map((i) => ({
      produtoId: i.produtoId,
      variacaoId: i.variacaoId,
      quantidade: i.quantidade,
      // O preço do genérico e do "Solicita preço" é sempre o digitado (o do orçamento), em qualquer escolha.
      precoManual: pedePreco.has(i.produtoId) ? decTexto(i.precoUnitario, 4) : null,
      itemOrcamentoId: i.id,
    })),
    complementos: { observacao: observacao || null },
  });
  const { lojaId, ...resto } = conteudo;
  const venda = await criarRascunhoErp(
    tx,
    ctx,
    sessao,
    { ...resto, lojaId },
    {
      orcamento: {
        id: orcamento.id,
        codigo: orcamento.codigo,
        precos,
        descontoValor: orcamento.descontoValor,
        itens: new Map(itens.map((i) => [i.id, i])),
      },
    },
  );

  // Convertido já na criação do rascunho (ERP 15.1), na mesma transação; a reserva vencida que sobrou sai junto.
  await tx
    .update(orcamentos)
    .set({
      status: 'convertido',
      vendaId: venda.vendaId,
      convertidoEm: new Date(),
      reservadoTerminalId: null,
      reservadoAte: null,
      atualizadoPorId: sessao.usuarioId,
    })
    .where(sql`id = ${orcamento.id}`);
  await ctx.auditoria.registrar(tx, ctx.origem, {
    acao: 'converter',
    entidade: 'orcamentos',
    registroId: orcamento.id,
    lojaId: orcamento.lojaId,
    localizacao: `${LOCALIZACAO_ORCAMENTOS} › Converter`,
    descricao:
      `Orçamento ${orcamento.codigo} convertido no rascunho da venda ${venda.numeroExibicao} ` +
      `(${precos === 'manter' ? 'preços do orçamento mantidos' : 'preços atualizados pelo cadastro'}` +
      `${expirado ? ', orçamento expirado' : ''})`,
    antes: { status: 'aberto', expirado },
    depois: { status: 'convertido', venda_id: venda.vendaId, precos },
  });
  return { vendaId: venda.vendaId, vendaNumeroExibicao: venda.numeroExibicao, precos };
}
