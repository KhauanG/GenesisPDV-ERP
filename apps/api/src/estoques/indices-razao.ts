/**
 * Índices de leitura do razão para os relatórios de estoque (Fase 2, F2-B28; README da API › decisão 176). Só entra o
 * que a medição com a massa de carga (`test/carga/massa-razao.ts`, 4 milhões de movimentos) justificou; os
 * números, os planos e os candidatos descartados estão na decisão. Pelo executor (provisionamento da empresa nova,
 * `db:migrate:empresas`, o botão da plataforma) cada índice nasce **fora da transação da migração**, com `create index
 * concurrently` (a preparação da `0026_indices_razao`, `PREPARACOES_MIGRACAO_EMPRESA`): as vendas do PDV continuam
 * gravando enquanto ele é montado. A `.sql` só o cria no journal aplicado sem as preparações, e só quando o nome não
 * existe (consulta ao `pg_class`, sem pegar trava na tabela), como a 0017.
 */
import {
  garantirIndices,
  type IndiceConcorrente,
  type IndiceGarantido,
} from '../database/migracoes/indices-concorrentes.js';
import type { ConexaoSql } from './cadeia.js';

export type { IndiceGarantido, SituacaoIndice } from '../database/migracoes/indices-concorrentes.js';

/** Um índice de `movimentos_estoque` (a definição é o que vem depois de `on movimentos_estoque`). */
export type IndiceRazao = IndiceConcorrente;

/**
 * Os dois índices da `0026_indices_razao.sql` (a mesma definição lá; o teste `migracao-indices-razao` compara o
 * `pg_get_indexdef` do journal aplicado sem as preparações com o da empresa provisionada):
 * - `(estoque_id, data_movimento, id)`: a Movimentação analítica (F2-B32) de um local num período, na ordem do cursor
 *   (`data_movimento`, `id`), e a exportação dela em streaming (F2-B29/F2-B33) sem ordenar o período inteiro. Também
 *   no schema Drizzle (`estoque.ts`).
 * - `(estoque_id, produto_id, variacao_id, tipo_estoque_id, data_movimento, id) include (quantidade)`: o saldo de cada
 *   linha de saldo até um ponto do cursor só pelo índice (`Index Only Scan`, sem ler a tabela): o saldo anterior da
 *   página da Movimentação (F2-B32, "recalculado por janela") e o saldo numa data de uma linha. Fora do schema Drizzle,
 *   que não declara `include` (como o BRIN e os únicos parciais da tabela, nas migrações customizadas).
 */
export const INDICES_RAZAO: readonly IndiceRazao[] = [
  {
    nome: 'ix_movimentos_estoque_estoque_data',
    definicao: 'using btree (estoque_id, data_movimento, id)',
    uso: 'Movimentação de um local por período, paginada por (data_movimento, id)',
  },
  {
    nome: 'ix_movimentos_estoque_linha_data',
    definicao:
      'using btree (estoque_id, produto_id, variacao_id, tipo_estoque_id, data_movimento, id) include (quantidade)',
    uso: 'Saldo de cada linha até um ponto do cursor (saldo anterior da página), só pelo índice',
  },
];

/**
 * Cria os `INDICES_RAZAO` que faltam sem bloquear as gravações (`concurrently`; desde o F3-B66, pela função geral
 * `garantirIndices`, que recebe a tabela). Idempotente: a segunda passada só confere.
 */
export function garantirIndicesRazao(cliente: ConexaoSql): Promise<IndiceGarantido[]> {
  return garantirIndices(cliente, 'movimentos_estoque', INDICES_RAZAO);
}
