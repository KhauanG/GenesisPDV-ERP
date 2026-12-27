import { describe, expect, it } from 'vitest';
import { classificarBaixaInterna, TipoFormaMudouNoMeio } from './baixa-interna.js';

const AVARIAS = '01928f3a-0000-7000-8000-0000000000b1';
const DINHEIRO = '01928f3a-0000-7000-8000-0000000000d1';
const cadastro = new Map([
  [AVARIAS, 'consumo_interno'],
  [DINHEIRO, 'dinheiro'],
]);
let n = 0;
const pg = (forma: string, tipo: string, status?: string) => ({
  id: `01928f3a-0000-7000-8000-${String(++n).padStart(12, '0')}`,
  forma_pagamento_id: forma,
  tipo_forma: tipo,
  status,
});

describe('classificarBaixaInterna (F3-B51; D233)', () => {
  it('baixa interna só com todos os aprovados de consumo_interno no evento e no cadastro', () => {
    expect(classificarBaixaInterna([pg(AVARIAS, 'consumo_interno')], cadastro).situacao).toBe(
      'baixa_interna',
    );
    // O id em maiúsculas (o caixa manda como gravou) acha o cadastro.
    expect(
      classificarBaixaInterna(
        [pg(AVARIAS.toUpperCase(), 'consumo_interno'), pg(AVARIAS, 'consumo_interno')],
        cadastro,
      ).situacao,
    ).toBe('baixa_interna');
  });

  it('comum: sem aprovado, sem baixa interna, ou o recusado/estornado de consumo_interno não conta', () => {
    expect(classificarBaixaInterna([], cadastro).situacao).toBe('comum');
    expect(classificarBaixaInterna([pg(DINHEIRO, 'dinheiro')], cadastro).situacao).toBe('comum');
    expect(classificarBaixaInterna([pg(AVARIAS, 'consumo_interno', 'recusado')], cadastro).situacao).toBe(
      'comum',
    );
    expect(
      classificarBaixaInterna(
        [pg(AVARIAS, 'consumo_interno', 'estornado'), pg(DINHEIRO, 'dinheiro')],
        cadastro,
      ).situacao,
    ).toBe('comum');
  });

  it('misturada: com forma comum, ou o tipo do evento diferente do cadastro (nos dois sentidos), com os pagamentos', () => {
    const r = classificarBaixaInterna([pg(AVARIAS, 'consumo_interno'), pg(DINHEIRO, 'dinheiro')], cadastro);
    expect(r.situacao).toBe('misturada');
    expect(r.pagamentos.map((p) => [p.tipo_forma, p.tipo_forma_cadastro])).toEqual([
      ['consumo_interno', 'consumo_interno'],
      ['dinheiro', 'dinheiro'],
    ]);
    expect(classificarBaixaInterna([pg(DINHEIRO, 'consumo_interno')], cadastro).situacao).toBe('misturada');
    expect(classificarBaixaInterna([pg(AVARIAS, 'dinheiro')], cadastro).situacao).toBe('misturada');
    // A forma que o cadastro não tem (a FK recusaria): tipo do cadastro nulo.
    const semCadastro = classificarBaixaInterna(
      [pg('01928f3a-0000-7000-8000-0000000000ff', 'consumo_interno')],
      cadastro,
    );
    expect(semCadastro).toMatchObject({ situacao: 'misturada', pagamentos: [{ tipo_forma_cadastro: null }] });
  });

  it('a forma que mudou no meio refaz a transação (SQLSTATE 40001, repetido pelo Tenancy.transacao)', () => {
    expect(new TipoFormaMudouNoMeio([AVARIAS]).code).toBe('40001');
  });
});
