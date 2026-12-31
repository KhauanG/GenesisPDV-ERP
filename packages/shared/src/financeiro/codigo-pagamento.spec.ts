import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  crc16Pix,
  lerCodigoPagamento,
  vencimentoDoFator,
  type CodigoPagamentoLido,
} from './codigo-pagamento.js';
import { lerVetor } from './vetores.teste.js';

const VETORES = lerVetor<{
  crc16: { texto: string; esperado: string };
  casos: { nome: string; texto: string; hoje: string; esperado: CodigoPagamentoLido }[];
}>('codigos-pagamento.vetores.json');

describe('codigos-pagamento.vetores.json (todos inventados)', () => {
  it('CRC16/CCITT-FALSE do texto de conferência', () => {
    expect(crc16Pix(VETORES.crc16.texto)).toBe(VETORES.crc16.esperado);
  });

  it('o CRC conta os bytes UTF-8 (acento, símbolo de 3 bytes e um de 4; conferido no script dos vetores)', () => {
    expect(crc16Pix('SÃO JOSÉ €𝄞')).toBe('3680');
  });

  it.each(VETORES.casos)('$nome', (c) => {
    expect(lerCodigoPagamento(c.texto, c.hoje)).toEqual(c.esperado);
  });
});

describe('o reinício do fator de vencimento em 22/02/2025', () => {
  it('um vencimento antes e um depois do reinício, lidos em 2026', () => {
    expect(vencimentoDoFator('9999', '2026-12-30')).toBe('2025-02-21');
    expect(vencimentoDoFator('1000', '2026-12-30')).toBe('2025-02-22');
    expect(vencimentoDoFator('1001', '2026-12-30')).toBe('2025-02-23');
  });

  it('o fator abaixo de 1000 só existe no ciclo antigo, e o 0000 é sem vencimento', () => {
    expect(vencimentoDoFator('0999', '2026-12-30')).toBe('2000-07-02');
    expect(vencimentoDoFator('0000', '2026-12-30')).toBeNull();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('sem a data de referência, usa o dia de hoje (o fator 1000 em 2026 é o reinício; em 2001, o ciclo antigo)', () => {
    const fator1000 = (nome: string) => VETORES.casos.find((c) => c.nome.startsWith(nome))!.texto;
    const texto = fator1000('fator 1000 lido em 2026');
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-30T12:00:00Z'));
    expect(lerCodigoPagamento(texto)).toMatchObject({ tipo: 'boleto', vencimento: '2025-02-22' });
    vi.setSystemTime(new Date('2001-01-01T12:00:00Z'));
    expect(lerCodigoPagamento(texto)).toMatchObject({ tipo: 'boleto', vencimento: '2000-07-03' });
  });

  it('a data de referência inválida é recusada', () => {
    expect(lerCodigoPagamento(VETORES.casos[0]!.texto, '2026-13-01')).toEqual({
      tipo: 'invalido',
      motivo: 'Data de referência inválida',
    });
  });
});

describe('um dígito trocado na linha do boleto é pego', () => {
  const caso = (nome: string) => VETORES.casos.find((c) => c.nome.startsWith(nome))!.texto;

  it('em toda posição, com um DV geral que não é 1', () => {
    // O módulo 11 da FEBRABAN grava 1 para os restos 0, 1 e 10: com o DV geral 1, a troca que leva o resto de um
    // desses para outro passa pelo DV geral (o banco recusa no pagamento). Com outro DV, toda troca é pega.
    const linha = caso('vencimento antes do reinício');
    expect(linha[32]).not.toBe('1');
    for (let i = 0; i < linha.length; i++) {
      for (let d = 0; d <= 9; d++) {
        if (String(d) === linha[i]) continue;
        const trocada = linha.slice(0, i) + d + linha.slice(i + 1);
        expect(lerCodigoPagamento(trocada, '2026-12-30').tipo).toBe('invalido');
      }
    }
  });

  it('nos campos 1 a 3 (módulo 10), sempre', () => {
    const linha = caso('linha digitável do ciclo novo');
    for (let i = 0; i < 32; i++) {
      for (let d = 0; d <= 9; d++) {
        if (String(d) === linha[i]) continue;
        const trocada = linha.slice(0, i) + d + linha.slice(i + 1);
        expect(lerCodigoPagamento(trocada, '2026-12-30').tipo).toBe('invalido');
      }
    }
  });
});
