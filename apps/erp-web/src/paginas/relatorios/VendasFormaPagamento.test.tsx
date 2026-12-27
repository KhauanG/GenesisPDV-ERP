import type {
  LinhaVendaFormaPagamento,
  RespostaVendasFormaPagamento,
  TotalVendasFormaPagamento,
} from '@genesis/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderizarComSessao, rotasSessao, simularApi } from '../../teste/utilidades';
import { VendasFormaPagamento } from './VendasFormaPagamento';
import { NOTA_BAIXA_INTERNA } from './filtrosVendas';

// Data fixa: o "hoje" do dia operacional dos padrões.
vi.mock('../vendas/comum', async (original) => ({
  ...(await original<typeof import('../vendas/comum')>()),
  diaOperacionalHoje: () => '2026-11-16',
}));

afterEach(() => vi.unstubAllGlobals());

const id = (n: number) => `0190a000-0000-7000-8000-0000000010${String(n).padStart(2, '0')}`;
const CENTRO = id(90);
const URL_GERADA = '/relatorios/vendas-forma-pagamento?gerado=1&dataInicial=2026-11-10&dataFinal=2026-11-10';
const TITULO = 'Vendas por forma de pagamento';

const forma = (
  n: number,
  descricao: string,
  extra: Partial<LinhaVendaFormaPagamento> = {},
): LinhaVendaFormaPagamento => ({
  formaPagamentoId: id(n),
  descricao,
  tipoForma: 'dinheiro',
  quantidade: 1,
  total: '0.00',
  percentual: null,
  ticketMedio: null,
  taxaEstimada: '0.00',
  liquidoEstimado: '0.00',
  ...extra,
});

/** A massa comum da API em 10/11 na Loja Centro (do maior total para o menor, a ordem da API). */
const LINHAS: LinhaVendaFormaPagamento[] = [
  forma(1, 'PIX', {
    tipoForma: 'pix',
    total: '50.00',
    percentual: '58.14',
    ticketMedio: '50.00',
    liquidoEstimado: '50.00',
  }),
  forma(2, 'Dinheiro', {
    quantidade: 2,
    total: '20.00',
    percentual: '23.26',
    ticketMedio: '10.00',
    liquidoEstimado: '20.00',
  }),
  forma(3, 'Cartão de débito', {
    tipoForma: 'cartao_debito',
    total: '16.00',
    percentual: '18.60',
    ticketMedio: '16.00',
    taxaEstimada: '0.32',
    liquidoEstimado: '15.68',
  }),
];

const TOTAL: TotalVendasFormaPagamento = {
  quantidade: 4,
  total: '86.00',
  percentual: '100.00',
  ticketMedio: '21.50',
  taxaEstimada: '0.32',
  liquidoEstimado: '85.68',
};

const VAZIO: TotalVendasFormaPagamento = {
  quantidade: 0,
  total: '0.00',
  percentual: null,
  ticketMedio: null,
  taxaEstimada: '0.00',
  liquidoEstimado: '0.00',
};

function api(permissoes: string[], opcoes: { itens?: LinhaVendaFormaPagamento[]; erro?: boolean } = {}) {
  return simularApi(
    ...rotasSessao({
      permissoes,
      lojas: [{ id: CENTRO, codigo: 1, nome: 'Loja Centro', ativa: true, treino: false }],
    }),
    ({ url }) => {
      if (url.pathname === '/api/relatorios/vendas-forma-pagamento/exportar')
        return { status: 202, corpo: { tarefaId: id(20), linhas: 60_000 } };
      if (url.pathname !== '/api/relatorios/vendas-forma-pagamento') return undefined;
      if (opcoes.erro) return { status: 422, corpo: { mensagem: 'O período vai até 366 dias' } };
      const itens = opcoes.itens ?? LINHAS;
      return {
        corpo: {
          itens,
          totalGeral: itens.length ? TOTAL : VAZIO,
        } satisfies RespostaVendasFormaPagamento,
      };
    },
  );
}

const cardsNaTela = () =>
  [...screen.getByTestId('cards-relatorio').children].map((c) => [
    c.children[0]?.textContent,
    c.children[1]?.textContent,
  ]);
const pedidos = (chamadas: Array<{ url: URL }>) =>
  chamadas.filter((c) => c.url.pathname === '/api/relatorios/vendas-forma-pagamento');
const TODAS = ['relatorios.vendas_forma_pagamento', 'relatorios.exportar'];

describe('<VendasFormaPagamento> (ERP 16.16; REL-B6)', () => {
  it('o gráfico com as 3 barras, a tabela com as formas e a linha de Total geral, os cards e a nota', async () => {
    api(TODAS);
    renderizarComSessao(<VendasFormaPagamento />, URL_GERADA);
    const tabela = await screen.findByRole('table', { name: TITULO });
    const cabecalho = [...tabela.querySelectorAll('thead th')].map((c) => c.textContent);
    expect(cabecalho).toEqual([
      'Forma de pagamento',
      'Vendas',
      'Total',
      '% do total geral',
      'Ticket médio',
      'Taxa estimada',
      'Líquido estimado',
    ]);
    const linhas = [...tabela.querySelectorAll('tbody tr')].map((tr) =>
      [...tr.querySelectorAll('td')].map((td) => td.textContent),
    );
    expect(linhas).toEqual([
      ['PIX', '1', 'R$ 50,00', '58,14%', 'R$ 50,00', 'R$ 0,00', 'R$ 50,00'],
      ['Dinheiro', '2', 'R$ 20,00', '23,26%', 'R$ 10,00', 'R$ 0,00', 'R$ 20,00'],
      ['Cartão de débito', '1', 'R$ 16,00', '18,60%', 'R$ 16,00', 'R$ 0,32', 'R$ 15,68'],
    ]);
    expect([...tabela.querySelectorAll('tfoot th')].map((c) => c.textContent)).toEqual([
      'Total geral',
      '4',
      'R$ 86,00',
      '100,00%',
      'R$ 21,50',
      'R$ 0,32',
      'R$ 85,68',
    ]);
    expect(cardsNaTela()).toEqual([
      ['Total geral', 'R$ 86,00'],
      ['Vendas', '4'],
      ['Ticket médio', 'R$ 21,50'],
      ['Taxa estimada', 'R$ 0,32'],
    ]);
    // O gráfico: as 3 barras do maior para o menor, com o resumo para o leitor de tela.
    const grafico = screen.getByRole('img', { name: /^Total por forma de pagamento:/ });
    expect(grafico).toHaveAccessibleName(
      'Total por forma de pagamento: PIX R$ 50,00; Dinheiro R$ 20,00; Cartão de débito R$ 16,00',
    );
    expect(
      within(screen.getByTestId('grafico-barras'))
        .getAllByTestId('barra')
        .map((b) => b.querySelector('title')!.textContent),
    ).toEqual(['PIX: R$ 50,00', 'Dinheiro: R$ 20,00', 'Cartão de débito: R$ 16,00']);
    expect(screen.getByTestId('nota-relatorio').textContent).toContain('sem o troco');
    // F3-B50A: a nota explica por que as trocas não abatem aqui.
    expect(screen.getByTestId('nota-relatorio').textContent).toContain('As trocas não abatem aqui');
    // F3-B52b: a baixa interna pura fica fora, e a forma dela mostra só a parte das vendas misturadas.
    expect(screen.getByTestId('nota-relatorio').textContent).toContain(NOTA_BAIXA_INTERNA);
    expect(screen.getByTestId('nota-relatorio').textContent).toContain(
      'só o que foi pago nela nas vendas misturadas',
    );
    // Sem paginação: as formas vêm inteiras.
    expect(screen.queryByLabelText('Linhas por página')).toBeNull();
  });

  it('os filtros padrão vão na URL e na consulta: o período do mês, sem página', async () => {
    const usuario = userEvent.setup();
    const { chamadas } = api(TODAS);
    renderizarComSessao(<VendasFormaPagamento />, '/relatorios/vendas-forma-pagamento');
    expect(await screen.findByText('Escolha os filtros e clique em Filtrar.')).toBeInTheDocument();
    await usuario.click(await screen.findByRole('button', { name: 'Filtrar' }));
    await waitFor(() => expect(pedidos(chamadas)).toHaveLength(1));
    const p = pedidos(chamadas)[0]!.url.searchParams;
    expect(p.get('dataInicial')).toBe('2026-11-01');
    expect(p.get('dataFinal')).toBe('2026-11-16');
    expect(p.get('pagina')).toBeNull();
    expect(p.get('tamanho')).toBeNull();
  });

  it('as lojas e o caixa da URL vão à consulta', async () => {
    const { chamadas } = api(TODAS);
    renderizarComSessao(<VendasFormaPagamento />, `${URL_GERADA}&lojaIds=${CENTRO}&numeroCaixa=2`);
    await screen.findByRole('table', { name: TITULO });
    const p = pedidos(chamadas).at(-1)!.url.searchParams;
    expect(p.get('lojaIds')).toBe(CENTRO);
    expect(p.get('numeroCaixa')).toBe('2');
  });

  it('vazio: sem gráfico e "Nenhum dado"; o erro da API', async () => {
    api(TODAS, { itens: [] });
    const { unmount } = renderizarComSessao(<VendasFormaPagamento />, URL_GERADA);
    expect(await screen.findByText('Nenhum dado encontrado com os filtros informados.')).toBeInTheDocument();
    expect(screen.queryByTestId('grafico-barras')).toBeNull();
    expect(cardsNaTela()[0]).toEqual(['Total geral', 'R$ 0,00']);
    expect(cardsNaTela()[2]).toEqual(['Ticket médio', '—']);
    unmount();
    vi.unstubAllGlobals();
    api(TODAS, { erro: true });
    renderizarComSessao(<VendasFormaPagamento />, URL_GERADA);
    expect(await screen.findByText('Não foi possível gerar o relatório')).toBeInTheDocument();
  });

  it('Exportar chama a rota do relatório com os filtros', async () => {
    const usuario = userEvent.setup();
    const { chamadas } = api(TODAS);
    renderizarComSessao(<VendasFormaPagamento />, `${URL_GERADA}&lojaIds=${CENTRO}`);
    await screen.findByRole('table', { name: TITULO });
    await usuario.click(screen.getByRole('button', { name: 'Exportar' }));
    await usuario.click(await screen.findByRole('menuitem', { name: 'CSV' }));
    expect(await screen.findByTestId('exportacao-em-tarefa')).toHaveTextContent('60.000 linhas');
    const p = chamadas.find((c) => c.url.pathname === '/api/relatorios/vendas-forma-pagamento/exportar')!.url
      .searchParams;
    expect(p.get('formato')).toBe('csv');
    expect(p.get('lojaIds')).toBe(CENTRO);
    expect(p.get('dataInicial')).toBe('2026-11-10');
  });

  it('sem relatorios.exportar: sem o botão Exportar (a casca esconde)', async () => {
    api(['relatorios.vendas_forma_pagamento']);
    renderizarComSessao(<VendasFormaPagamento />, URL_GERADA);
    await screen.findByRole('table', { name: TITULO });
    expect(screen.queryByRole('button', { name: 'Exportar' })).toBeNull();
  });
});
