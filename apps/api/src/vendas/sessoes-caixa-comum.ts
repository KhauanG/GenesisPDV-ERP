/**
 * As peças da consulta das sessões de caixa (ERP 14.9; F3-B9) que a tela de Fechamentos (`sessoes-caixa.controller.ts`)
 * e o relatório Fechamento de caixa (ERP 16.7; REL-B4, `relatorios/fechamento-caixa.ts`) usam juntos: o `from` com o
 * fechamento, a conferência e os usuários (aliases `s` = `sessoes_caixa`, `l` = `lojas`, `f` = `fechamentos_caixa`,
 * `cc` = `conferencias_caixa`, `cf` = a soma das formas conferidas, `u` = o operador, `us` = o subsequente), as colunas
 * da listagem, o "Somente com diferença" e a situação. Extraídas do controller sem mudar a resposta da
 * `GET /sessoes-caixa` (README da API › decisão 246). Também o **calculado do dinheiro** da sessão (PDV 20.4, o
 * `ApuracaoCaixa` do caixa), que o detalhe da sessão compara com o do caixa e o relatório mostra o termo do crediário
 * (F4-B25b; decisão 338).
 */
import { dec, type Dec } from '@genesis/shared';
import { sql, type SQL } from 'drizzle-orm';

// A conferência (F3-B9) é uma por fechamento (`uq_conferencias_caixa_fechamento`); a soma do conferido vem das formas.
export const DE_SESSOES_CAIXA = sql`from sessoes_caixa s join lojas l on l.id = s.loja_id
  left join fechamentos_caixa f on f.sessao_caixa_id = s.id and f.excluido_em is null
  left join conferencias_caixa cc on cc.fechamento_id = f.id and cc.excluido_em is null
  left join lateral (
    select sum(cf.valor_conferido) as conferido, sum(cf.diferenca) as diferenca
      from conferencias_caixa_formas cf where cf.conferencia_id = cc.id and cf.excluido_em is null) cf on true
  left join usuarios u on u.id = s.operador_id
  left join usuarios us on us.id = f.usuario_subsequente_id`;

export const COLUNAS_SESSOES_CAIXA = sql`s.id, l.id as loja_id, l.codigo as loja_codigo, l.nome as loja_nome, l.treino, s.numero_caixa,
  s.dia_operacional::text as dia, s.aberta_em, s.fechada_em, u.nome as operador_nome, us.nome as subsequente_nome,
  s.status, s.fechamento_forcado, f.id as fechamento_id, f.tipo as tipo_fechamento, f.valor_caixa::text as valor_caixa,
  f.total_calculado::text as calculado, f.total_digitado::text as informado, f.diferenca::text as diferenca,
  cc.id as conferencia_id, cc.situacao as situacao_conferencia,
  case when cc.id is not null then coalesce(cf.conferido, 0)::numeric(15, 2)::text end as conferido,
  case when cc.id is not null then coalesce(cf.diferenca, 0)::numeric(15, 2)::text end as diferenca_conferida`;

/**
 * "Somente com diferença" (ERP 14.9) **sobre o conferido** (F3-B9): conferida, conta a diferença do conferido com o
 * calculado; sem conferência, a do informado pelo operador. Em ambos, qualquer forma com diferença basta (−5 no
 * dinheiro e +5 no PIX somam zero, mas estão errados), além do total do fechamento.
 */
export const COM_DIFERENCA_SESSOES_CAIXA = sql`(case when cc.id is not null
    then exists (select 1 from conferencias_caixa_formas x
                  where x.conferencia_id = cc.id and x.excluido_em is null and x.diferenca <> 0)
    else coalesce(f.diferenca, 0) <> 0
      or exists (select 1 from fechamentos_caixa_formas x
                  where x.fechamento_id = f.id and x.excluido_em is null and x.diferenca <> 0) end)`;

/**
 * Situação da 14.9: "Fechada pela nuvem" (`fechada_forcado`) só enquanto o `caixa.fechado` da sessão fechada à força
 * (substituição/revogação, MD 3.12.1) não chegou. O handler grava o fechamento tardio do terminal antigo mantendo
 * `fechamento_forcado` para a auditoria (`handlers/caixa.ts`); com o fechamento gravado, a sessão sai como `fechada`
 * e a marca fica no `fechamentoForcadoMotivo` do detalhe. Conferida pelo gerente (F3-B9), a situação é a da
 * conferência (`conferida` ou `divergente`), derivada de `conferencias_caixa` sem mudar `sessoes_caixa.status`.
 */
export function situacaoSessao(r: Record<string, unknown>): string {
  if (r.status !== 'fechada') return 'aberta';
  if (!r.fechamento_id) return r.fechamento_forcado ? 'fechada_forcado' : 'fechada';
  return (r.situacao_conferencia as string | null) ?? 'fechada';
}

/**
 * O termo do **recebimento de crediário em dinheiro** na gaveta da sessão (PDV 20.4; SYNC 9.25; F4-B25b; README da API ›
 * decisão 338): Σ `valor` (já sem o troco) dos pagamentos em dinheiro dos recebimentos **feitos** na sessão (o
 * aprovado e o estornado depois, como a venda), menos o dos recebimentos **cancelados** na sessão (o dinheiro
 * devolvido sai da gaveta do cancelamento; o cancelado na mesma sessão soma zero). O cancelamento só devolve o
 * dinheiro em dinheiro (`dinheiro_devolvido`, `ESTORNOS_RECEBIMENTO_CREDIARIO` do shared). `sessao` = o id da sessão
 * (a coluna `s.id` na consulta das sessões ou o parâmetro no detalhe).
 */
export function recebimentosCrediarioDinheiro(sessao: SQL): SQL {
  return sql`(coalesce((select sum(pg.valor) from pagamentos_recebimento_crediario pg
        join recebimentos_crediario r on r.id = pg.recebimento_crediario_id
       where r.sessao_caixa_id = ${sessao} and r.excluido_em is null and pg.excluido_em is null
         and pg.tipo_forma = 'dinheiro' and pg.status in ('aprovado', 'estornado')), 0)
    - coalesce((select sum(pg.valor) from pagamentos_recebimento_crediario pg
        join recebimentos_crediario r on r.id = pg.recebimento_crediario_id
       where r.sessao_caixa_cancelamento_id = ${sessao} and r.cancelado and r.excluido_em is null
         and pg.excluido_em is null and pg.tipo_forma = 'dinheiro' and pg.status = 'estornado'), 0))::numeric(15, 2)`;
}

/** Os termos do dinheiro da sessão (texto, 2 casas), na ordem da fórmula do PDV 20.4. */
export interface TermosDinheiroSessao {
  vendas: string;
  troco: string;
  reforcos: string;
  sangrias: string;
  estornos: string;
  devolucoes: string;
  sangria_fechamento: string;
  recebimentos_crediario: string;
}

/**
 * Os termos do dinheiro (PDV 20.4, `ApuracaoCaixa`): os pagamentos em dinheiro das vendas finalizadas na sessão,
 * mesmo canceladas depois (o estorno subtrai pelo movimento, na sessão em que o dinheiro saiu), o troco dado em
 * dinheiro por outra forma, os movimentos não cancelados e o recebimento de crediário em dinheiro (F4-B25b).
 */
export function sqlTermosDinheiroSessao(sessaoId: string): SQL {
  return sql`
    select
      coalesce((select sum(pg.valor) from pagamentos_venda pg join vendas v on v.id = pg.venda_id
                 where v.sessao_caixa_id = ${sessaoId} and v.finalizada_em is not null
                   and pg.status in ('aprovado', 'estornado') and pg.tipo_forma = 'dinheiro'), 0)::numeric(15, 2)::text as vendas,
      coalesce((select sum(pg.troco) from pagamentos_venda pg join vendas v on v.id = pg.venda_id
                 where v.sessao_caixa_id = ${sessaoId} and v.finalizada_em is not null
                   and pg.status in ('aprovado', 'estornado') and pg.tipo_forma <> 'dinheiro'), 0)::numeric(15, 2)::text as troco,
      coalesce(sum(m.valor) filter (where m.tipo = 'reforco'), 0)::numeric(15, 2)::text as reforcos,
      coalesce(sum(m.valor) filter (where m.tipo = 'sangria'), 0)::numeric(15, 2)::text as sangrias,
      coalesce(sum(m.valor) filter (where m.tipo = 'estorno_venda'
                                      and (fp.id is null or fp.tipo_forma = 'dinheiro')), 0)::numeric(15, 2)::text as estornos,
      coalesce(sum(m.valor) filter (where m.tipo = 'devolucao_troca'), 0)::numeric(15, 2)::text as devolucoes,
      coalesce(sum(m.valor) filter (where m.tipo = 'sangria_fechamento'), 0)::numeric(15, 2)::text as sangria_fechamento,
      ${recebimentosCrediarioDinheiro(sql`${sessaoId}::uuid`)}::text as recebimentos_crediario
      from movimentos_caixa m left join formas_pagamento fp on fp.id = m.forma_pagamento_id
     where m.sessao_caixa_id = ${sessaoId} and not m.cancelado`;
}

/**
 * O esperado em dinheiro na gaveta (PDV 20.4): fundo + vendas − troco + reforços − sangrias − estornos − devoluções +
 * recebimentos de crediário em dinheiro (sem o cancelado). A sangria do fechamento fica fora (sai depois da contagem).
 */
export function esperadoDinheiroSessao(fundoTroco: string, d: TermosDinheiroSessao): Dec {
  return dec(fundoTroco)
    .plus(dec(d.vendas))
    .minus(dec(d.troco))
    .plus(dec(d.reforcos))
    .minus(dec(d.sangrias))
    .minus(dec(d.estornos))
    .minus(dec(d.devolucoes))
    .plus(dec(d.recebimentos_crediario));
}

/**
 * O dinheiro dos recebimentos de crediário cancelados **na** sessão cujo cancelamento chegou à nuvem com ela já fechada
 * (F4-B25b; decisão 338: a auditoria `cancelar` com `sessao_fechada`, a mesma marca do
 * `RECEBIMENTO_CREDIARIO_CANCELADO_CONFERIR`). O termo do crediário já o tira do esperado, e o caixa, que fechou antes,
 * não: o aviso `calculo_divergente` do detalhe diz isso em vez de mandar procurar evento retido.
 */
export function sqlCanceladosDepoisDoFechamento(sessaoId: string): SQL {
  return sql`
    select count(distinct r.id)::int as quantidade, coalesce(sum(pg.valor), 0)::numeric(15, 2)::text as valor
      from recebimentos_crediario r
      join pagamentos_recebimento_crediario pg on pg.recebimento_crediario_id = r.id and pg.excluido_em is null
                                              and pg.tipo_forma = 'dinheiro' and pg.status = 'estornado'
     where r.sessao_caixa_cancelamento_id = ${sessaoId} and r.cancelado and r.excluido_em is null
       and exists (select 1 from auditoria a
                    where a.entidade = 'recebimentos_crediario' and a.registro_id = r.id and a.acao = 'cancelar'
                      and a.depois ->> 'sessao_fechada' = 'true')`;
}
