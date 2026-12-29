/**
 * Orçamentos (MD 3.11.1; ERP 15.1; PDV 24; SYNC 9.19; Fase 3, F3-B60 em diante; D252 a D261). Por enquanto, os alertas
 * que a nuvem abre ao aplicar os eventos `orcamento.*` e o `venda.finalizada` que cita um orçamento (F3-B60; README da
 * API › decisão 289): a nuvem nunca recusa a corrida offline, aplica e alerta (Padrões da Fase 3, P6). O cadastro do
 * ERP (zod, situação no fuso da loja) entra no F3-B61.
 */

/**
 * Crítico, no painel do Dashboard (F3-B60; SYNC 9.19, 16.2 conflito 44; PDV 24.1): o mesmo orçamento convertido por
 * duas vendas diferentes (dois caixas offline). A nuvem mantém a primeira conversão (`orcamentos.venda_id`), grava a
 * segunda venda na `auditoria` do orçamento e abre um por orçamento e venda (`entidade = 'vendas'`, a segunda venda),
 * com o "Ciente" de Vendas.
 */
export const ALERTA_ORCAMENTO_CONVERTIDO_DUAS_VEZES = 'ORCAMENTO_CONVERTIDO_DUAS_VEZES';

/**
 * Aviso (F3-B60; SYNC 16.2): o caixa offline converteu um orçamento que o ERP já tinha cancelado ou excluído (a
 * exclusão lógica do F3-B61). A conversão é aplicada (a venda é um fato consumado) e o alerta fica no detalhe da venda,
 * com `dados.cancelado` e `dados.excluido` dizendo qual dos dois (ou ambos).
 */
export const ALERTA_ORCAMENTO_CANCELADO_CONVERTIDO = 'ORCAMENTO_CANCELADO_CONVERTIDO';

/**
 * Aviso (F3-B60): a venda do caixa cita um `orcamento_id` que a nuvem não tem (ou de outra loja). Sem FK (padrões da
 * Fase 3), o id fica gravado como veio e a venda é aceita. Um por venda.
 */
export const ALERTA_ORCAMENTO_DESCONHECIDO = 'ORCAMENTO_DESCONHECIDO';

/**
 * Aviso (F3-B60; SYNC 9.19): o orçamento criado no caixa cita uma pessoa que a nuvem não tem (nem como alias). A coluna
 * tem FK: o orçamento é gravado sem a pessoa (o `nome` digitado fica). `entidade = 'orcamentos'`.
 */
export const ALERTA_ORCAMENTO_PESSOA_INEXISTENTE = 'ORCAMENTO_PESSOA_INEXISTENTE';

/** Os alertas de orçamento que ficam no detalhe da venda (`entidade = 'vendas'`), com o "Ciente" de Vendas. */
export const ALERTAS_ORCAMENTO_VENDA = [
  ALERTA_ORCAMENTO_CONVERTIDO_DUAS_VEZES,
  ALERTA_ORCAMENTO_CANCELADO_CONVERTIDO,
  ALERTA_ORCAMENTO_DESCONHECIDO,
] as const;
