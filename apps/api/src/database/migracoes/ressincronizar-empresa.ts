/**
 * Ressincronização publicada pela migração da nuvem (Fase 3, F3-B67; SYNC 6.11, 17.4, 17.6; README da API › decisão
 * 302). O registro `RESSINCRONIZAR_POR_MIGRACAO` (tag → fluxos), ao lado de `PREPARACOES_MIGRACAO_EMPRESA`, diz que
 * a migração da tag faz **linhas passarem a entrar** no filtro de um fluxo: o executor grava o `ressincronizar_fluxo`
 * de cada fluxo para todo terminal `ativo`/`desativando` **na mesma transação da migração, antes do commit**
 * (`passosRessincronizacao`), com `parametros.migracao = <tag>`. A migração que falha não deixa comando, a já aplicada
 * não roda de novo, e o heartbeat só entrega o comando quando a tag está no journal da própria API (a anterior, ainda
 * no ar entre a migração e a troca da API no `implantar.sh`, não o gasta com a projeção velha), em lotes
 * (`LOTE_TERMINAIS_MIGRACAO`, `comandos.ts`).
 *
 * Quando declarar (a mesma tabela da SYNC 17.6):
 *
 * | O que a migração ou o código muda | O que fazer |
 * |---|---|
 * | (a) Linhas que **passaram a entrar** no filtro do fluxo | Marcar a tag aqui: o comando basta (o caixa não tem essas linhas) |
 * | (b) O **valor projetado** de uma coluna que o caixa já conhece | O comando **não** basta: o caixa ignora a linha com a mesma `versao`. A preparação de uma tag num merge **depois** de a projeção nova estar no ar toca as linhas (`tocarNaPreparacao`: fora da transação, lotes de 500, `genesis.forcar_versao`), e elas descem sem comando |
 * | (c) **Tabela ou coluna nova** | Nada aqui: o caixa antigo a descarta. A volta do cursor (e da versão local) é da migração EF da versão nova do PDV (SYNC 17.4) |
 *
 * O mecanismo nasceu no F3-B67 (PR-30) e nenhuma migração daquele PR é marcada: a API que entrega em lotes e confere a
 * tag tem de estar no ar antes da primeira migração marcada.
 */
import type { Fluxo } from '@genesis/shared';
import type { SQL } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type pg from 'pg';
import { ressincronizarFluxos } from '../../sync/comandos.js';
import { LINHAS_POR_LOTE, tocarTabela } from '../pos-restauracao.js';
import type { PassoNaTransacao, PreparacaoMigracao } from './executor.js';

/** Tag da migração de empresa → fluxos a ressincronizar em todos os terminais (caso (a) da regra acima). */
export const RESSINCRONIZAR_POR_MIGRACAO: Readonly<Record<string, readonly Fluxo[]>> = {};

/**
 * Os passos do executor (`naTransacao`) para um registro: `ressincronizarFluxos(tx, 'todas', fluxos)` com a tag em
 * `parametros.migracao`, na conexão da migração (o `drizzle` sobre o mesmo cliente, dentro do `begin` do executor).
 * `aoRessincronizar` recebe quantos terminais foram alcançados (o relato do `MigradorEmpresas`).
 */
export function passosRessincronizacao(
  registro: Readonly<Record<string, readonly Fluxo[]>>,
  aoRessincronizar?: (tag: string, fluxos: readonly Fluxo[], terminais: number) => void,
): Record<string, PassoNaTransacao> {
  const passos: Record<string, PassoNaTransacao> = {};
  for (const [tag, fluxos] of Object.entries(registro)) {
    if (!fluxos.length) continue;
    passos[tag] = async (cliente) => {
      // O `drizzle` do node-postgres aceita o `Client` e o `PoolClient`; o executor entrega o `ClientBase`.
      const n = await ressincronizarFluxos(drizzle(cliente as pg.Client), 'todas', fluxos, null, {
        migracao: tag,
      });
      aoRessincronizar?.(tag, fluxos, n);
    };
  }
  return passos;
}

/**
 * A preparação do caso (b): toca as linhas de cada tabela (todas, ou as do `filtro`, alias `t`) em lotes de
 * `LINHAS_POR_LOTE` (500), cada lote na própria transação com a trava de ordenação e `genesis.forcar_versao`, fora da
 * transação da migração (o `tocarTabela` do `db:pos-restauracao`, com a mesma janela de 90 dias em `vales` e
 * `vendas_status_pdv`). Entra em `PREPARACOES_MIGRACAO_EMPRESA` com a tag de uma migração de um merge **depois** do
 * que pôs a projeção nova no ar: tocada antes, a linha desceria com o valor velho e versão nova. Idempotente (tocar
 * de novo só dá outra versão).
 */
export function tocarNaPreparacao(
  tabelas: readonly { tabela: string; filtro?: () => SQL }[],
  porLote = LINHAS_POR_LOTE,
): PreparacaoMigracao {
  return async (cliente) => {
    const tocadas: Record<string, number> = {};
    for (const { tabela, filtro } of tabelas) {
      const r = await tocarTabela(cliente, tabela, porLote, filtro);
      if (r.tocadas) tocadas[tabela] = r.tocadas;
    }
    return Object.keys(tocadas).length ? { avisos: [], dados: { tocadas } } : undefined;
  };
}
