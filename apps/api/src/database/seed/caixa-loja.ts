/**
 * A pós-migração da "Caixa – loja" (Fase 4, F4-B5; F4-Q3 = D296; README da API › decisão 312): a loja viva que não tem a
 * conta `caixa_loja:<loja_id>` ganha a sua (a regra e a descrição em `financeiro/caixa-loja.ts`). Fica no `database/`
 * porque roda no cliente da transação do seed, fora do contexto de uma requisição.
 */
import { chaveCaixaLoja } from '@genesis/shared';
import type pg from 'pg';
import { descricaoContaCaixaLoja } from '../../financeiro/caixa-loja.js';

/**
 * Garante a "Caixa – loja" de cada loja viva (a pós-migração; roda dentro da transação do seed). A loja excluída não
 * ganha conta. A chave é única mesmo entre as excluídas (`uq_contas_correntes_chave_sistema`), então a conta excluída
 * por fora das telas (a API não exclui conta de sistema) volta, ativa, com o extrato dela; a que nunca existiu é
 * criada. Devolve quantas criou ou trouxe de volta.
 */
export async function garantirContasCaixaLoja(cliente: pg.ClientBase): Promise<number> {
  const { rows: semConta } = await cliente.query<{ id: string; nome: string; excluida_id: string | null }>(
    `select l.id, l.nome,
            (select c.id from contas_correntes c where c.chave_sistema = 'caixa_loja:' || l.id::text) as excluida_id
       from lojas l
      where l.excluido_em is null
        and not exists (select 1 from contas_correntes c
                         where c.chave_sistema = 'caixa_loja:' || l.id::text and c.excluido_em is null)
      order by l.codigo`,
  );
  for (const loja of semConta) {
    const descricao = await descricaoContaCaixaLoja(loja.nome, async (d) => {
      const { rows } = await cliente.query(
        'select 1 from contas_correntes where excluido_em is null and lower(descricao) = lower($1)',
        [d],
      );
      return rows.length > 0;
    });
    if (loja.excluida_id)
      await cliente.query(
        `update contas_correntes set excluido_em = null, ativa = true, descricao = $2, tipo = 'caixa', loja_id = $3
          where id = $1`,
        [loja.excluida_id, descricao, loja.id],
      );
    else
      await cliente.query(
        "insert into contas_correntes (tipo, descricao, loja_id, chave_sistema) values ('caixa', $1, $2, $3)",
        [descricao, loja.id, chaveCaixaLoja(loja.id)],
      );
  }
  return semConta.length;
}
