import { describe, expect, it } from 'vitest';
import {
  ALERTA_FINANCEIRO_PENDENTE,
  ALERTAS_DA_VENDA,
  ALERTAS_CIENTE_VENDAS,
  ALERTAS_PAINEL_VENDAS,
  cancelarValeSchema,
  cienteAlertaSchema,
  filtroValesSchema,
  liberarReservaValeSchema,
  NOMES_ALERTA_VENDAS,
} from './vales-erp.js';
import { cancelarVendaSchema } from './vendas.js';
import { ALERTA_VALE_DESCONHECIDO } from './vales.js';

describe('contratos do vale no ERP (F3-B50)', () => {
  it('filtro: situação padrão "todas", vazio vira indefinido, situação inválida recusada', () => {
    expect(filtroValesSchema.parse({ codigo: '', lojaId: '' })).toMatchObject({ situacao: 'todas' });
    expect(filtroValesSchema.safeParse({ situacao: 'vencido' }).success).toBe(true);
    expect(filtroValesSchema.safeParse({ situacao: 'expirado' }).success).toBe(false);
    expect(filtroValesSchema.safeParse({ dataInicial: '2026-02-31' }).success).toBe(false);
  });

  it('cancelar e liberar reserva: motivo de 15 a 255 sem os espaços das pontas', () => {
    expect(cancelarValeSchema.parse({ motivo: '  Vale perdido pelo cliente  ' })).toEqual({
      motivo: 'Vale perdido pelo cliente',
    });
    for (const motivo of ['', 'curto demais', 'x'.repeat(256), undefined])
      expect(cancelarValeSchema.safeParse({ motivo }).success, String(motivo)).toBe(false);
    const reserva = '0193f0a0-0000-7000-8000-000000000001';
    expect(
      liberarReservaValeSchema.safeParse({ reservaId: reserva, motivo: 'Caixa quebrou na loja' }).success,
    ).toBe(true);
    expect(
      liberarReservaValeSchema.safeParse({ reservaId: 'x', motivo: 'Caixa quebrou na loja' }).success,
    ).toBe(false);
  });

  it('ciente: diz o que foi conferido', () => {
    expect(cienteAlertaSchema.safeParse({ resolucao: 'ok' }).success).toBe(false);
    expect(cienteAlertaSchema.parse({ resolucao: ' Conferido com o operador ' })).toEqual({
      resolucao: 'Conferido com o operador',
    });
  });

  it('cancelamento: o cliente do vale é opcional e o vazio vira nulo', () => {
    expect(
      cancelarVendaSchema.parse({ motivo: 'Venda registrada com erro', clienteValeId: '' }),
    ).toMatchObject({
      clienteValeId: null,
    });
    expect(
      cancelarVendaSchema.safeParse({ motivo: 'Venda registrada com erro', clienteValeId: 'x' }).success,
    ).toBe(false);
  });

  it('o painel de Vendas tem só críticos, todos com nome; o desconhecido (aviso) fica fora do painel', () => {
    for (const t of ALERTAS_CIENTE_VENDAS) expect(NOMES_ALERTA_VENDAS[t], t).toBeTruthy();
    expect(ALERTAS_PAINEL_VENDAS).not.toContain(ALERTA_VALE_DESCONHECIDO);
    // Todo alerta do painel aparece no detalhe da venda; o `FINANCEIRO_PENDENTE` (F4-B15b) não tem "Ciente": fecha
    // sozinho quando o financeiro da venda é gerado.
    for (const t of ALERTAS_PAINEL_VENDAS) expect(ALERTAS_DA_VENDA).toContain(t);
    for (const t of ALERTAS_DA_VENDA) expect(NOMES_ALERTA_VENDAS[t], t).toBeTruthy();
    expect(ALERTAS_CIENTE_VENDAS).not.toContain(ALERTA_FINANCEIRO_PENDENTE);
  });
});
