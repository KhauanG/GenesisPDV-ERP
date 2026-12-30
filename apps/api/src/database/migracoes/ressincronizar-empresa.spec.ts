import { FLUXOS } from '@genesis/shared';
import { describe, expect, it } from 'vitest';
import { lerMigracoes, PASTA_MIGRACOES_EMPRESA } from './journal.js';
import { passosRessincronizacao, RESSINCRONIZAR_POR_MIGRACAO } from './ressincronizar-empresa.js';

describe('RESSINCRONIZAR_POR_MIGRACAO (F3-B67; README da API › decisão 302)', () => {
  it('toda chave é a tag de uma migração do journal da empresa, com fluxos conhecidos', () => {
    // Com a chave errada o comando nunca é gravado (e o caixa não recebe as linhas que passaram a entrar no filtro).
    const tags = new Set(lerMigracoes(PASTA_MIGRACOES_EMPRESA).map((m) => m.tag));
    const desconhecidas = Object.keys(RESSINCRONIZAR_POR_MIGRACAO).filter((chave) => !tags.has(chave));
    expect(desconhecidas).toEqual([]);
    for (const fluxos of Object.values(RESSINCRONIZAR_POR_MIGRACAO)) {
      expect(fluxos.length).toBeGreaterThan(0);
      for (const f of fluxos) expect(FLUXOS).toContain(f);
    }
  });

  it('um passo por tag com fluxos; a tag sem fluxo não vira passo', () => {
    expect(Object.keys(passosRessincronizacao({ '0099_a': ['catalogo'], '0099_b': [] }))).toEqual(['0099_a']);
  });
});
