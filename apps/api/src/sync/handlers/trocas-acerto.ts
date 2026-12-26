/**
 * A projeção das trocas na venda de origem (MD 3.11.3; SYNC 9.16; F3-B43, F3-B44; README da API › decisões 269 e 270),
 * separada do handler `troca.registrada` (`trocas.ts`) para o handler da venda (`vendas.ts`) a usar sem o ciclo de
 * importação entre os dois:
 * - `atualizarDevolucaoDaVenda`: o `vendas.devolucao` pelo devolvido dos itens (`total` quando todo item não cancelado,
 *   fora o casco cobrado, que se devolve pelo `F11` › V, está devolvido por inteiro; `parcial` com algum devolvido);
 * - `acertarTrocasDaVenda`: o **acerto posterior** do F3-B44. A troca de uma venda de outro terminal que a nuvem ainda
 *   não tinha (`TROCA_ORIGEM_DESCONHECIDA`) entrou pelo custo médio, sem mexer na venda; quando a venda chega, o
 *   handler dela soma as trocas registradas que a citam e grava a `quantidade_devolvida` de cada item (limitada ao
 *   vendido; o item cancelado vendeu 0) e o `vendas.devolucao`, e a projeção `vendas_status_pdv` avisa o caixa da venda
 *   (`registrarStatusPdv`, como a mudança da nuvem). A diferença por lote é aceita (D217): a troca entrou sem lote e o
 *   estorno de um cancelamento posterior ocupa os lotes da venda na ordem do id (o alerta da troca explica). A linha
 *   acima do vendido ou do líquido do item abre `TROCA_ACIMA_DO_VENDIDO` (um por venda no acerto); a linha que cita um
 *   item de outra venda, ou de outro produto ou variação, fica fora da conta (vai no resultado e na auditoria da venda).
 *   A linha que cita o casco cobrado (`vasilhame_item_origem_id`, D219) entrou como mercadoria no tipo vendável (ou no
 *   avaria), porque sem a venda não se sabia que era casco: o acerto abre o `TROCA_COM_CASCO` da troca (a mesma chave
 *   da ordem normal) pedindo a mudança para o `vasilhame_vazio` no ERP, como a diferença por lote da D217.
 *
 * Só se chama na gravação nova da venda (todas as trocas que a citam são, então, de origem desconhecida), dentro da
 * 7300001 do push, que põe em fila a troca e a venda; a conta parte do zero, então repeti-la dá o mesmo.
 */
import { ALERTA_TROCA_ACIMA_DO_VENDIDO, ALERTA_TROCA_COM_CASCO, dec, decTexto } from '@genesis/shared';
import { sql } from 'drizzle-orm';
import type { DbEmpresa } from '../../tenancy/tenancy.js';
import { registrarStatusPdv } from '../status-pdv.js';
import { gravarAlerta } from './comum.js';

/**
 * Grava o `vendas.devolucao` pelo devolvido atual dos itens e o devolve. Chame com a linha da venda travada (ou na
 * transação que a grava).
 */
export async function atualizarDevolucaoDaVenda(tx: DbEmpresa, vendaId: string): Promise<string | null> {
  const { rows } = await tx.execute<{ devolucao: string }>(sql`
    update vendas v set devolucao = case
        when not exists (select 1 from itens_venda i
                          where i.venda_id = v.id and i.excluido_em is null and i.quantidade_devolvida > 0)
          then 'nenhuma'
        when not exists (select 1 from itens_venda i
                          where i.venda_id = v.id and i.excluido_em is null and not i.cancelado
                            and i.vasilhame_item_origem_id is null and i.quantidade_devolvida < i.quantidade)
          then 'total'
        else 'parcial' end
     where v.id = ${vendaId}
    returning v.devolucao`);
  return rows[0]?.devolucao ?? null;
}

/** Uma linha de troca acima do vendido (ou do líquido) do item, no acerto. */
export interface AcimaNoAcerto {
  item_venda_origem_id: string;
  motivo: 'quantidade' | 'valor';
  vendido: string;
  devolvido: string;
  valor_liquido: string;
  valor_devolvido: string;
}

/** O que o acerto fez (nulo quando nenhuma troca cita a venda). */
export interface AcertoTrocas {
  trocas: number;
  /** Os itens cuja `quantidade_devolvida` mudou. */
  itens: number;
  devolucao: string | null;
  /** As linhas de troca fora da conta (o item de outra venda, ou de outro produto ou variação). */
  ignorados: Array<{ item_troca_id: string; troca_id: string; motivo: string }>;
  alertas: string[];
}

/**
 * O acerto da venda que chegou depois das trocas dela (F3-B44). `contexto` é a loja e o caixa do terminal da venda
 * (para o alerta) e o número de exibição.
 */
export async function acertarTrocasDaVenda(
  tx: DbEmpresa,
  vendaId: string,
  contexto: { lojaId: string; caixa: string; numeroExibicao: string },
): Promise<AcertoTrocas | null> {
  const { rows: linhas } = await tx.execute<{
    id: string;
    troca_id: string;
    item_venda_origem_id: string | null;
    produto_id: string;
    variacao_id: string | null;
    quantidade: string;
    valor_total: string;
    destino: string;
    loja_id: string;
    numero_caixa: number;
  }>(sql`
    select it.id, it.troca_id, it.item_venda_origem_id, it.produto_id, it.variacao_id, it.quantidade::text,
           it.valor_total::text, it.destino, tr.loja_id, tr.numero_caixa
      from itens_troca it join trocas tr on tr.id = it.troca_id
     where tr.venda_origem_id = ${vendaId} and tr.status = 'registrada'
     order by tr.ocorrida_em, tr.id, it.sequencia`);
  if (!linhas.length) return null;
  const { rows: itens } = await tx.execute<{
    id: string;
    produto_id: string;
    variacao_id: string | null;
    quantidade: string;
    valor_liquido: string;
    cancelado: boolean;
    devolvida: string;
    casco: boolean;
  }>(sql`
    select id, produto_id, variacao_id, quantidade::text, valor_liquido::text, cancelado,
           quantidade_devolvida::text as devolvida, vasilhame_item_origem_id is not null as casco
      from itens_venda where venda_id = ${vendaId} and excluido_em is null`);
  const porId = new Map(itens.map((i) => [i.id, i]));
  const somas = new Map<string, { quantidade: ReturnType<typeof dec>; valor: ReturnType<typeof dec> }>();
  const ignorados: AcertoTrocas['ignorados'] = [];
  /** As linhas do casco cobrado, por troca (D219): entraram como mercadoria, não como vazio. */
  const cascos = new Map<
    string,
    {
      lojaId: string;
      caixa: string;
      itens: Array<{ item_troca_id: string; quantidade: string; destino: string }>;
    }
  >();
  for (const l of linhas) {
    const item = l.item_venda_origem_id ? porId.get(l.item_venda_origem_id) : undefined;
    const motivo = !item
      ? 'item de outra venda'
      : item.produto_id !== l.produto_id || item.variacao_id !== l.variacao_id
        ? 'outro produto ou variação'
        : null;
    if (motivo) {
      ignorados.push({ item_troca_id: l.id, troca_id: l.troca_id, motivo });
      continue;
    }
    if (item!.casco) {
      const daTroca = cascos.get(l.troca_id) ?? {
        lojaId: l.loja_id,
        caixa: String(l.numero_caixa).padStart(2, '0'),
        itens: [],
      };
      daTroca.itens.push({ item_troca_id: l.id, quantidade: l.quantidade, destino: l.destino });
      cascos.set(l.troca_id, daTroca);
    }
    const s = somas.get(item!.id) ?? { quantidade: dec(0), valor: dec(0) };
    somas.set(item!.id, { quantidade: s.quantidade.plus(l.quantidade), valor: s.valor.plus(l.valor_total) });
  }
  let mudaram = 0;
  const acima: AcimaNoAcerto[] = [];
  for (const [id, s] of somas) {
    const item = porId.get(id)!;
    const vendido = item.cancelado ? dec(0) : dec(item.quantidade);
    const devolvida = s.quantidade.lt(vendido) ? s.quantidade : vendido;
    if (!devolvida.eq(dec(item.devolvida))) {
      await tx.execute(
        sql`update itens_venda set quantidade_devolvida = ${decTexto(devolvida, 3)} where id = ${id}`,
      );
      mudaram++;
    }
    const passouQuantidade = s.quantidade.gt(vendido);
    if (passouQuantidade || s.valor.gt(dec(item.valor_liquido))) {
      acima.push({
        item_venda_origem_id: id,
        motivo: passouQuantidade ? 'quantidade' : 'valor',
        vendido: decTexto(vendido, 3),
        devolvido: decTexto(s.quantidade, 3),
        valor_liquido: item.valor_liquido,
        valor_devolvido: decTexto(s.valor, 2),
      });
    }
  }
  const devolucao = await atualizarDevolucaoDaVenda(tx, vendaId);
  const alertas: string[] = [];
  if (acima.length) {
    const novo = await gravarAlerta(tx, {
      tipo: ALERTA_TROCA_ACIMA_DO_VENDIDO,
      severidade: 'aviso',
      titulo: `Troca acima do vendido na venda ${contexto.numeroExibicao}`.slice(0, 150),
      mensagem:
        `A venda ${contexto.numeroExibicao} do caixa ${contexto.caixa} chegou depois de trocas registradas em outro ` +
        'caixa, e as trocas passam do que ela vendeu (ou do valor pago pelo item). A quantidade devolvida do item ' +
        'ficou no vendido; a mercadoria das trocas já tinha entrado no estoque. Confira com o operador e o cliente o ' +
        'que foi devolvido em dobro.',
      lojaId: contexto.lojaId,
      entidade: 'vendas',
      registroId: vendaId,
      dados: { venda_id: vendaId, acerto: true, itens: acima },
      chaveDeduplicacao: `troca_acima_do_vendido:venda:${vendaId}`,
    });
    if (novo) alertas.push(ALERTA_TROCA_ACIMA_DO_VENDIDO);
  }
  // Um por troca, na loja que a recebeu (a entrada foi no estoque dela, D94), com a chave da ordem normal (`trocas.ts`):
  // a troca que chegou antes da venda nunca o abriu.
  for (const [trocaId, troca] of cascos) {
    const avaria = troca.itens.every((i) => i.destino === 'avaria');
    const novo = await gravarAlerta(tx, {
      tipo: ALERTA_TROCA_COM_CASCO,
      severidade: 'aviso',
      titulo: `Troca com casco no caixa ${troca.caixa}`.slice(0, 150),
      mensagem:
        `A venda ${contexto.numeroExibicao} do caixa ${contexto.caixa} chegou depois de uma troca, no caixa ` +
        `${troca.caixa}, do casco cobrado nela: o casco não entra na troca (devolve-se pelo F11 › V, em ` +
        'dinheiro ou vale). Sem a venda, a troca deu entrada do casco como mercadoria no estoque ' +
        `${avaria ? 'de avaria' : 'vendável'}, pelo custo médio, e não como vazio: passe-o para o vasilhame vazio ` +
        'por uma mudança de tipo de estoque no ERP e confira a versão do caixa.',
      lojaId: troca.lojaId,
      entidade: 'trocas',
      registroId: trocaId,
      dados: { troca_id: trocaId, venda_id: vendaId, acerto: true, itens_troca: troca.itens },
      chaveDeduplicacao: `troca_com_casco:${trocaId}`,
    });
    if (novo && !alertas.includes(ALERTA_TROCA_COM_CASCO)) alertas.push(ALERTA_TROCA_COM_CASCO);
  }
  // A mudança é da nuvem (o caixa da venda não sabe das trocas de outro caixa): a projeção desce a ele. Por último.
  if (mudaram) await registrarStatusPdv(tx, vendaId, 'nuvem');
  return {
    trocas: new Set(linhas.map((l) => l.troca_id)).size,
    itens: mudaram,
    devolucao,
    ignorados,
    alertas,
  };
}
