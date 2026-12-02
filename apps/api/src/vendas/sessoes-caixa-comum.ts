/**
 * As peças da consulta das sessões de caixa (ERP 14.9; F3-B9) que a tela de Fechamentos (`sessoes-caixa.controller.ts`)
 * e o relatório Fechamento de caixa (ERP 16.7; REL-B4, `relatorios/fechamento-caixa.ts`) usam juntos: o `from` com o
 * fechamento, a conferência e os usuários (aliases `s` = `sessoes_caixa`, `l` = `lojas`, `f` = `fechamentos_caixa`,
 * `cc` = `conferencias_caixa`, `cf` = a soma das formas conferidas, `u` = o operador, `us` = o subsequente), as colunas
 * da listagem, o "Somente com diferença" e a situação. Extraídas do controller sem mudar a resposta da
 * `GET /sessoes-caixa` (README da API › decisão 246).
 */
import { sql } from 'drizzle-orm';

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
