import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  INICIO_CODE128_B,
  modulosCode128B,
  PADROES_CODE128,
  PARADA_CODE128,
  simbolosCode128B,
} from './code128.js';
import { CODIGO_CRACHA_MAXIMO, conteudoCracha, lerCracha } from './cracha.js';

interface Vetores {
  montar: { codigo: number; conteudo: string }[];
  ler: { descricao: string; texto: string; codigo: number | null }[];
  code128: { texto: string; simbolos: number[] }[];
}

/** O mesmo arquivo do `CrachaTests` do PDV (GenesisPDV.Core.Tests). */
const V = JSON.parse(
  readFileSync(new URL('../testes/sync/cracha.vetores.json', import.meta.url), 'utf8'),
) as Vetores;

describe('cracha.vetores.json: o crachá (F3-B27, PDV 31.3)', () => {
  it.each(V.montar)('monta o crachá do usuário $codigo', ({ codigo, conteudo }) => {
    expect(conteudoCracha(codigo)).toBe(conteudo);
    expect(lerCracha(conteudo)).toBe(codigo);
  });

  it.each(V.ler)('lê: $descricao', ({ texto, codigo }) => {
    expect(lerCracha(texto)).toBe(codigo);
  });

  it('recusa montar código fora de 1 a 999.999', () => {
    expect(() => conteudoCracha(0)).toThrow(RangeError);
    expect(() => conteudoCracha(CODIGO_CRACHA_MAXIMO + 1)).toThrow(RangeError);
    expect(() => conteudoCracha(1.5)).toThrow(RangeError);
  });
});

describe('Code128 conjunto B', () => {
  it('a tabela: 107 símbolos distintos, 11 módulos (a parada, 13) e a soma das barras par', () => {
    expect(PADROES_CODE128).toHaveLength(107);
    expect(new Set(PADROES_CODE128).size).toBe(107);
    PADROES_CODE128.forEach((p, v) => {
      const larguras = [...p].map(Number);
      expect(larguras.reduce((s, l) => s + l, 0)).toBe(v === PARADA_CODE128 ? 13 : 11);
      expect(larguras.filter((_, i) => i % 2 === 0).reduce((s, l) => s + l, 0) % 2).toBe(0);
    });
  });

  it.each(V.code128)('os símbolos de "$texto" (conferidos fora)', ({ texto, simbolos }) => {
    expect(simbolosCode128B(texto)).toEqual(simbolos);
  });

  it('os módulos: o início B, os caracteres, o controle e a parada, começando e terminando em barra', () => {
    const m = modulosCode128B('U12');
    expect(m.startsWith('11010010000')).toBe(true); // início B (104)
    expect(m.endsWith('1100011101011')).toBe(true); // parada (106)
    expect(m).toHaveLength(11 * 5 + 13);
    expect(simbolosCode128B('U12')[0]).toBe(INICIO_CODE128_B);
  });

  it('recusa o texto vazio e o caractere fora do ASCII imprimível', () => {
    expect(() => simbolosCode128B('')).toThrow(RangeError);
    expect(() => simbolosCode128B('Ação')).toThrow(RangeError);
    expect(() => simbolosCode128B('a\tb')).toThrow(RangeError);
  });
});
