import { describe, expect, it } from 'vitest';
import { ContadorErros } from './limites-online.js';

describe('ContadorErros (F3-B45; D214: 5 erros por vale e 10 por terminal em 15 min)', () => {
  const janela = 15 * 60_000;

  it('abaixo do limite não bloqueia; no limite, o Retry-After vai até o erro mais antigo sair da janela', () => {
    const c = new ContadorErros(janela);
    const t0 = 1_000_000;
    for (let i = 0; i < 4; i++) c.registrar('vale:a', t0 + i * 60_000);
    expect(c.bloqueio('vale:a', 5, t0 + 4 * 60_000)).toBeNull();
    c.registrar('vale:a', t0 + 4 * 60_000);
    // O 1º erro (t0) sai da janela em t0 + 15 min: faltam 11 min.
    expect(c.bloqueio('vale:a', 5, t0 + 4 * 60_000)).toBe(11 * 60);
    expect(c.quantos('vale:a', t0 + 4 * 60_000)).toBe(5);
    // Passou da janela do 1º: volta a 4 e libera.
    expect(c.bloqueio('vale:a', 5, t0 + janela)).toBeNull();
    expect(c.quantos('vale:a', t0 + janela)).toBe(4);
  });

  it('com mais erros que o limite, espera o que deixa o total abaixo dele; as chaves são separadas', () => {
    const c = new ContadorErros(janela);
    for (let i = 0; i < 7; i++) c.registrar('terminal:x', i * 1000);
    // 7 erros, limite 5: só abaixo dele quando o 3º (2 s) sair da janela.
    expect(c.bloqueio('terminal:x', 5, 10_000)).toBe(Math.ceil((2000 + janela - 10_000) / 1000));
    expect(c.bloqueio('terminal:y', 5, 10_000)).toBeNull();
    c.limpar();
    expect(c.quantos('terminal:x', 10_000)).toBe(0);
  });
});
