/**
 * Baixa interna (avaria e consumo no caixa; PDV 16.14, ERP 10.2, MD 7.3, SYNC 10.1/10.2/10.4; F3-B51, D102, D232, D233,
 * README da API › decisão 276). Uma detecção só, para a comissão, o tipo do movimento de estoque e o alerta, no lugar
 * da que vivia dentro do `dadosComissao` do handler da venda (e só rodava com vendedor válido):
 *
 * - a venda é **baixa interna** quando há pagamento aprovado e **todos** os aprovados têm `tipo_forma =
 *   'consumo_interno'` no evento (o snapshot do pagamento) **e** no cadastro da forma (`classificarBaixaInterna`);
 * - **misturada**: algum aprovado toca a baixa interna (no evento ou no cadastro), mas não todos nas duas pontas — com
 *   forma comum junto, ou com o `tipo_forma` do evento diferente do cadastro. Entra como venda comum (nunca recusa,
 *   Padrões da Fase 3) e abre o `BAIXA_INTERNA_MISTURADA` (crítico, um por venda), que fecha com o cancelamento da
 *   venda (`fecharAlertaBaixaInternaMisturada`) ou pelo "Ciente" (F3-B50);
 * - o resto é venda **comum**.
 *
 * A marca dos relatórios sai dos pagamentos, sem coluna nova em `vendas` (Padrões da Fase 3; a condição é do F3-B52b).
 * O `tipo_forma` do cadastro de uma forma já usada não muda (`PUT /formas-pagamento/:id`, D238), então o Reprocessar
 * classifica sempre igual; contra a corrida com a primeira venda, o handler relê o cadastro depois do `INSERT` dos
 * pagamentos (`conferirTiposFormaInalterados`) e refaz a transação se o tipo mudou no meio.
 */
import { ALERTA_BAIXA_INTERNA_MISTURADA } from '@genesis/shared';
import { sql } from 'drizzle-orm';
import type { DbEmpresa } from '../tenancy/tenancy.js';

export const TIPO_FORMA_BAIXA_INTERNA = 'consumo_interno';

export type SituacaoBaixaInterna = 'comum' | 'baixa_interna' | 'misturada';

/** O pagamento como a detecção o lê: a forma, o `tipo_forma` do evento e o status (ausente = aprovado). */
export interface PagamentoDaBaixa {
  id: string;
  forma_pagamento_id: string;
  tipo_forma: string;
  status?: string | null;
}

/** Um pagamento aprovado que toca a baixa interna na venda misturada (vai nos `dados` do alerta). */
export interface PagamentoMisturado {
  pagamento_venda_id: string;
  forma_pagamento_id: string;
  tipo_forma: string;
  /** `null` = a forma não existe no cadastro (o `INSERT` recusaria pela FK). */
  tipo_forma_cadastro: string | null;
}

export interface BaixaInternaDetectada {
  situacao: SituacaoBaixaInterna;
  /** Os aprovados da venda misturada, com o tipo do evento e o do cadastro (vazio nas outras situações). */
  pagamentos: PagamentoMisturado[];
}

const minusculo = (v: string) => v.toLowerCase();

/**
 * A regra da baixa interna (F3-B51; D233), pura: `cadastro` = o `tipo_forma` de cada forma pelo id em minúsculas.
 * Pagamento recusado ou estornado não conta; sem aprovado, é venda comum.
 */
export function classificarBaixaInterna(
  pagamentos: readonly PagamentoDaBaixa[],
  cadastro: ReadonlyMap<string, string>,
): BaixaInternaDetectada {
  const aprovados = pagamentos.filter((pg) => (pg.status ?? 'aprovado') === 'aprovado');
  const tipoCadastro = (pg: PagamentoDaBaixa) => cadastro.get(minusculo(pg.forma_pagamento_id)) ?? null;
  const tocam = aprovados.filter(
    (pg) => pg.tipo_forma === TIPO_FORMA_BAIXA_INTERNA || tipoCadastro(pg) === TIPO_FORMA_BAIXA_INTERNA,
  );
  if (!tocam.length) return { situacao: 'comum', pagamentos: [] };
  const inteira = aprovados.every(
    (pg) => pg.tipo_forma === TIPO_FORMA_BAIXA_INTERNA && tipoCadastro(pg) === TIPO_FORMA_BAIXA_INTERNA,
  );
  if (inteira) return { situacao: 'baixa_interna', pagamentos: [] };
  return {
    situacao: 'misturada',
    pagamentos: aprovados.map((pg) => ({
      pagamento_venda_id: minusculo(pg.id),
      forma_pagamento_id: minusculo(pg.forma_pagamento_id),
      tipo_forma: pg.tipo_forma,
      tipo_forma_cadastro: tipoCadastro(pg),
    })),
  };
}

/** O `tipo_forma` atual do cadastro de cada forma citada (pelo id em minúsculas; a forma excluída também conta). */
export async function lerTiposForma(
  db: DbEmpresa,
  formaIds: readonly string[],
): Promise<Map<string, string>> {
  const ids = [...new Set(formaIds.map(minusculo))];
  if (!ids.length) return new Map();
  const { rows } = await db.execute<{ id: string; tipo_forma: string }>(sql`
    select id::text, tipo_forma from formas_pagamento where id = any(${`{${ids.join(',')}}`}::uuid[])`);
  return new Map(rows.map((r) => [r.id, r.tipo_forma]));
}

/**
 * Erro que a transação do evento repete (`Tenancy.transacao`, como uma falha de serialização, SQLSTATE 40001): o
 * `tipo_forma` de uma forma da venda mudou entre o `preparar` (que leu o cadastro sem trava) e o `INSERT` dos
 * pagamentos. Esgotadas as repetições, vira o transitório `CONCORRENCIA_BANCO` (o caixa reenvia).
 */
export class TipoFormaMudouNoMeio extends Error {
  readonly code = '40001';
  constructor(readonly formas: string[]) {
    super(
      `O tipo da forma de pagamento mudou durante a aplicação da venda (${formas.join(', ')}); refazendo.`,
    );
  }
}

/**
 * Relê o `tipo_forma` das formas depois do `INSERT` dos pagamentos (F3-B51; D238): a FK já segura a linha da forma
 * (`for key share`), e a edição da forma a trava com `for update` antes de conferir se ela já foi usada. A forma que
 * mudou no meio (a edição gravou entre o `preparar` e a 7300001 da venda) refaz a transação do evento, que classifica
 * de novo com o tipo novo.
 */
export async function conferirTiposFormaInalterados(
  db: DbEmpresa,
  lidos: ReadonlyMap<string, string>,
): Promise<void> {
  if (!lidos.size) return;
  const agora = await lerTiposForma(db, [...lidos.keys()]);
  const mudaram = [...lidos].filter(([id, tipo]) => agora.get(id) !== tipo).map(([id]) => id);
  if (mudaram.length) throw new TipoFormaMudouNoMeio(mudaram);
}

/** O texto da resolução automática do alerta quando a venda é cancelada. */
const RESOLUCAO_VENDA_CANCELADA = 'Venda cancelada: a mercadoria voltou ao estoque.';

/**
 * Fecha o `BAIXA_INTERNA_MISTURADA` aberto da venda (F3-B51): o cancelamento pelo caixa ou pelo ERP resolve o que o
 * alerta pedia. Devolve se fechou algum.
 */
export async function fecharAlertaBaixaInternaMisturada(db: DbEmpresa, vendaId: string): Promise<boolean> {
  const { rows } = await db.execute<{ id: string }>(sql`
    update alertas
       set resolvido_em = now(), resolucao = ${RESOLUCAO_VENDA_CANCELADA}, atualizado_em = now()
     where tipo = ${ALERTA_BAIXA_INTERNA_MISTURADA}
       and chave_deduplicacao = ${`baixa_interna_misturada:${minusculo(vendaId)}`}
       and resolvido_em is null and excluido_em is null
    returning id`);
  return rows.length > 0;
}
