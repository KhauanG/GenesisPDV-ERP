/**
 * Índices criados **fora da transação da migração**, com `create index concurrently`, pela preparação da tag
 * (`PREPARACOES_MIGRACAO_EMPRESA`; README da API › decisões 176 e 301): as gravações da empresa (as vendas do PDV, o
 * ERP) continuam enquanto o índice é montado. Nasceu preso a `movimentos_estoque` (F2-B28, `garantirIndicesRazao`) e
 * virou geral no F3-B66: recebe a tabela. A `.sql` da migração só cria o índice no journal aplicado sem as
 * preparações, num bloco `do $$` que consulta o `pg_class` antes (sem pegar trava na tabela), como a 0026.
 */
import type { ConexaoSql } from '../../estoques/cadeia.js';

export interface IndiceConcorrente {
  nome: string;
  /** O que vem depois de `on <tabela>` (método, colunas e o `where` de um parcial). */
  definicao: string;
  /** Para que serve (relato da migração e da massa de carga). */
  uso: string;
}

export type SituacaoIndice = 'existente' | 'criado' | 'recriado';

export interface IndiceGarantido {
  nome: string;
  situacao: SituacaoIndice;
  duracaoMs: number;
}

/** Nome de tabela ou de índice aceito sem aspas (as definições são constantes do código, nunca do usuário). */
const IDENTIFICADOR = /^[a-z_][a-z0-9_]*$/;

/**
 * Cria os `indices` de `tabela` que faltam sem bloquear as gravações (`concurrently`, por isso fora de transação e com a
 * role dona). Um `concurrently` interrompido deixa o índice inválido com o mesmo nome (o `if not exists` o aceitaria): é
 * apagado e refeito. Idempotente: a segunda passada só confere.
 */
export async function garantirIndices(
  cliente: ConexaoSql,
  tabela: string,
  indices: readonly IndiceConcorrente[],
): Promise<IndiceGarantido[]> {
  if (!IDENTIFICADOR.test(tabela)) throw new Error(`Tabela inválida para índice: ${tabela}`);
  const resultado: IndiceGarantido[] = [];
  for (const indice of indices) {
    if (!IDENTIFICADOR.test(indice.nome)) throw new Error(`Nome de índice inválido: ${indice.nome}`);
    const inicio = Date.now();
    const { rows } = await cliente.query<{ valido: boolean }>(
      `select i.indisvalid as valido from pg_index i join pg_class c on c.oid = i.indexrelid
        where c.relname = $1 and c.relnamespace = 'public'::regnamespace`,
      [indice.nome],
    );
    if (rows[0]?.valido) {
      resultado.push({ nome: indice.nome, situacao: 'existente', duracaoMs: 0 });
      continue;
    }
    if (rows[0]) await cliente.query(`drop index concurrently if exists ${indice.nome}`);
    await cliente.query(
      `create index concurrently if not exists ${indice.nome} on ${tabela} ${indice.definicao}`,
    );
    resultado.push({
      nome: indice.nome,
      situacao: rows[0] ? 'recriado' : 'criado',
      duracaoMs: Date.now() - inicio,
    });
  }
  return resultado;
}
