import { describe, expect, it } from 'vitest';
import { lerMigracoes, PASTA_MIGRACOES_EMPRESA } from './journal.js';
import { PREPARACOES_MIGRACAO_EMPRESA } from './preparacoes-empresa.js';

describe('PREPARACOES_MIGRACAO_EMPRESA (F3-B66; README da API › decisão 301)', () => {
  it('toda chave é a tag de uma migração do journal da empresa', () => {
    // Com a chave errada a preparação não roda, e um índice da `.sql` travaria a tabela dentro da transação.
    const tags = new Set(lerMigracoes(PASTA_MIGRACOES_EMPRESA).map((m) => m.tag));
    const desconhecidas = Object.keys(PREPARACOES_MIGRACAO_EMPRESA).filter((chave) => !tags.has(chave));
    expect(desconhecidas).toEqual([]);
  });
});
