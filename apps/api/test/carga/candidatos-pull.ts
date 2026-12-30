/**
 * Os índices compostos candidatos do pull (Fase 3, F3-B66; SYNC 19.3; D265; README da API › decisão 301), medidos
 * pelas cargas `pull-catalogo.ts` (o pull antes e depois) e `push-offline.ts` (`--com-candidatos`: o custo na
 * gravação). Os simples `ix_<tabela>_versao` ficam: o teto do pull (`PullSync.teto`) desce por eles. Só entra numa
 * migração o candidato que a medição justificar (critério do F2-B28).
 */
import type { IndiceConcorrente } from '../../src/database/migracoes/indices-concorrentes.js';

export const CANDIDATOS: ReadonlyArray<{ tabela: string; indice: IndiceConcorrente }> = [
  {
    tabela: 'produtos_lojas',
    indice: {
      nome: 'ix_produtos_lojas_loja_versao',
      definicao: 'using btree (loja_id, versao)',
      uso: 'Pull do catálogo: as linhas de produtos_lojas da loja do terminal acima do cursor',
    },
  },
  {
    tabela: 'saldos_estoque',
    indice: {
      nome: 'ix_saldos_estoque_estoque_versao',
      definicao: 'using btree (estoque_id, versao)',
      uso: 'Pull do estoque: os saldos do estoque da loja acima do cursor',
    },
  },
  {
    tabela: 'saldos_lote',
    indice: {
      nome: 'ix_saldos_lote_estoque_versao',
      definicao: 'using btree (estoque_id, versao)',
      uso: 'Pull do estoque: os saldos de lote do estoque da loja acima do cursor',
    },
  },
];
