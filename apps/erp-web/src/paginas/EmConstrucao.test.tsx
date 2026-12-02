import { screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ITENS_MENU } from '../menu';
import { rotas } from '../rotas';
import { renderizarRotas, rotasSessao, simularApi } from '../teste/utilidades';

/**
 * O "Em construção" com a previsão do item (REL-B11, README do ERP › decisão 108): a frase "Previsão: {fase}." cabe
 * numa fase do roadmap e numa condição ("Depois da Fase 4", "Quando a loja usar vendedor").
 */

afterEach(() => vi.unstubAllGlobals());

/** O parágrafo do aviso, pelo texto inteiro (o `<strong>` parte o texto em dois nós). */
const aviso = () =>
  screen.findByText(
    (_, el) =>
      el?.tagName === 'P' && (el.textContent ?? '').startsWith('Esta tela ainda está sendo construída.'),
  );

describe('EmConstrucao: a previsão do item do menu', () => {
  it('Financeiro geral: "Previsão: Depois da Fase 4." (D145), sem o "do roadmap"', async () => {
    simularApi(...rotasSessao({ permissoes: ['dashboard.ver', 'relatorios.financeiro_geral'] }));
    renderizarRotas(rotas, '/relatorios/financeiro-geral');
    expect(await screen.findByRole('heading', { name: 'Financeiro geral' })).toBeInTheDocument();
    expect(screen.getByText('Em construção · Depois da Fase 4')).toBeInTheDocument();
    const p = await aviso();
    expect(p.textContent).toContain('Previsão: Depois da Fase 4.');
    expect(p.textContent).not.toContain('roadmap');
    expect(p.querySelector('strong')?.textContent).toBe('Depois da Fase 4');
  });

  it('Comissão: "Previsão: Quando a loja usar vendedor." (D10-1, D28)', async () => {
    simularApi(...rotasSessao({ permissoes: ['dashboard.ver', 'relatorios.comissao'] }));
    renderizarRotas(rotas, '/relatorios/comissao');
    const p = await aviso();
    expect(p.textContent).toContain('Previsão: Quando a loja usar vendedor.');
  });

  it('cada item ainda não entregue tem a previsão preenchida', () => {
    for (const item of ITENS_MENU.filter((i) => !i.pronto)) expect(item.fase.trim(), item.rota).not.toBe('');
  });
});
