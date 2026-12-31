import { describe, expect, it } from 'vitest';
import { dec } from '../decimal.js';
import { gerador } from '../gerador.teste.js';
import {
  alocarRecebimento,
  type ParcelaRecebivel,
  type PedidoRecebimento,
  type ResultadoAlocacao,
} from './recebimento.js';
import { lerVetor } from './vetores.teste.js';

const VETORES = lerVetor<{
  casos: {
    nome: string;
    parcelas: ParcelaRecebivel[];
    pedido: PedidoRecebimento;
    hoje: string;
    jurosMesPct: string;
    multaPct: string;
    esperado: Record<string, unknown>;
  }[];
}>('recebimento.vetores.json');

describe('recebimento.vetores.json (o caixa confere os mesmos no F4-B26)', () => {
  it.each(VETORES.casos)('$nome', (c) => {
    const r = alocarRecebimento(c.parcelas, c.pedido, c.hoje, {
      jurosMesPct: c.jurosMesPct,
      multaPct: c.multaPct,
    });
    if (c.esperado.ok) {
      expect(r).toEqual(c.esperado);
    } else {
      expect(r.ok).toBe(false);
      const recusa = r as Extract<ResultadoAlocacao, { ok: false }>;
      expect(recusa.codigo).toBe(c.esperado.codigo);
      expect(recusa.devido).toBe(c.esperado.devido);
      if (c.esperado.mensagem) expect(recusa.mensagem).toBe(c.esperado.mensagem);
    }
  });
});

describe('propriedades da alocação', () => {
  it('o FIFO nunca deixa saldo negativo, soma o valor pago e só passa à próxima com a anterior quitada', () => {
    const g = gerador(1613);
    for (let i = 0; i < 500; i++) {
      const n = g.inteiro(1, 8);
      const parcelas: ParcelaRecebivel[] = Array.from({ length: n }, (_, k) => ({
        parcelaFinanceiraId: `01a1f400-0000-7000-8000-${String(k).padStart(12, '0')}`,
        vencimento: `2026-${String(g.inteiro(1, 12)).padStart(2, '0')}-${String(g.inteiro(1, 28)).padStart(2, '0')}`,
        saldo: g.decimal(500, 2),
        numero: k + 1,
        inicioJuros: null,
        jurosPagosPeriodo: '0',
        multaPaga: '0',
      }));
      const chaves = { jurosMesPct: g.decimal(5, 4, true), multaPct: g.decimal(2, 4, true) };
      const tudo = alocarRecebimento(
        parcelas,
        { selecionadas: parcelas.map((p) => p.parcelaFinanceiraId) },
        '2026-12-30',
        chaves,
      );
      expect(tudo.ok).toBe(true);
      if (!tudo.ok) continue;
      const valor = dec(tudo.devido).times(g.inteiro(1, 100)).div(100).toDecimalPlaces(2);
      if (valor.lte(0)) continue;
      const r = alocarRecebimento(parcelas, { valor: valor.toFixed(2) }, '2026-12-30', chaves);
      expect(r.ok).toBe(true);
      if (!r.ok) continue;
      expect(r.valorTotal).toBe(valor.toFixed(2));
      const porId = new Map(parcelas.map((p) => [p.parcelaFinanceiraId, p]));
      r.parcelas.forEach((linha, k) => {
        const p = porId.get(linha.parcela_financeira_id)!;
        expect(dec(linha.valor_principal).lte(dec(p.saldo))).toBe(true);
        expect(dec(linha.valor_principal).gte(0) && dec(linha.juros).gte(0) && dec(linha.multa).gte(0)).toBe(
          true,
        );
        // Toda linha antes da última quita a parcela inteira (principal = saldo).
        if (k < r.parcelas.length - 1) expect(linha.valor_principal).toBe(dec(p.saldo).toFixed(2));
      });
      // Um centavo acima do devido é recusado.
      const acima = alocarRecebimento(
        parcelas,
        { valor: dec(r.devido).plus('0.01').toFixed(2) },
        '2026-12-30',
        chaves,
      );
      expect(acima.ok).toBe(false);
    }
  });
});
