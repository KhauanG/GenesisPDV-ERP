import type { LinhaSangriaReforco, RespostaSangriaReforco, ResumoSangriaReforco } from '@genesis/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderizarComSessao, rotasSessao, simularApi } from '../../teste/utilidades';
import { SangriaReforco } from './SangriaReforco';

// Data fixa: o "hoje" do dia operacional dos padrões.
vi.mock('../vendas/comum', async (original) => ({
  ...(await original<typeof import('../vendas/comum')>()),
  diaOperacionalHoje: () => '2026-11-16',
}));

afterEach(() => vi.unstubAllGlobals());

const id = (n: number) => `0190a000-0000-7000-8000-0000000009${String(n).padStart(2, '0')}`;
const CENTRO = id(90);
const URL_GERADA = '/relatorios/sangria-reforco?gerado=1&dataInicial=2026-11-15&dataFinal=2026-11-15';

const movimento = (n: number, extra: Partial<LinhaSangriaReforco> = {}): LinhaSangriaReforco => ({
  id: id(n),
  grupo: 'sangria',
  tipo: 'sangria',
  lojaId: CENTRO,
  lojaCodigo: 1,
  lojaNome: 'Loja Centro',
  lojaTreino: false,
  lojaFuso: 'America/Sao_Paulo',
  numeroCaixa: 4,
  operadorNome: 'OPERADOR UM',
  quemRetira: 'MALOTEIRO TESTE',
  observacao: null,
  infAdicionais: null,
  diaOperacional: '2026-11-15',
  ocorridoEm: '2026-11-15T13:00:00.000Z',
  cancelado: false,
  canceladoEm: null,
  motivoCancelamento: null,
  valor: '100.00',
  ...extra,
});

const LINHAS: LinhaSangriaReforco[] = [
  movimento(1, {
    grupo: 'reforco',
    tipo: 'abertura',
    quemRetira: null,
    valor: '150.00',
    ocorridoEm: '2026-11-15T11:00:00.000Z',
  }),
  movimento(2, { observacao: 'Depósito banco', infAdicionais: 'Malote 0001' }),
  movimento(3, {
    valor: '30.00',
    cancelado: true,
    canceladoEm: '2026-11-15T15:05:00.000Z',
    motivoCancelamento: 'Valor digitado errado',
  }),
  // A sangria do fechamento às 02:30 de 16/11: o dia operacional da sessão (15/11).
  movimento(4, { tipo: 'sangria_fechamento', valor: '200.00', ocorridoEm: '2026-11-16T05:30:00.000Z' }),
];

const RESUMO: ResumoSangriaReforco = {
  sangrias: { quantidade: 3, valor: '350.00' },
  reforcos: { quantidade: 2, valor: '170.00' },
  cancelados: { quantidade: 1, valor: '30.00' },
};

interface Opcoes {
  itens?: LinhaSangriaReforco[];
  erro?: boolean;
}

function api(permissoes: string[], opcoes: Opcoes = {}) {
  return simularApi(
    ...rotasSessao({
      permissoes,
      lojas: [{ id: CENTRO, codigo: 1, nome: 'Loja Centro', ativa: true, treino: false }],
    }),
    ({ url }) => {
      if (url.pathname === '/api/relatorios/sangria-reforco/exportar')
        return { status: 202, corpo: { tarefaId: id(20), linhas: 60_000 } };
      if (url.pathname !== '/api/relatorios/sangria-reforco') return undefined;
      if (opcoes.erro) return { status: 422, corpo: { mensagem: 'O período vai até 366 dias' } };
      const itens = opcoes.itens ?? LINHAS;
      return {
        corpo: {
          itens,
          total: itens.length,
          pagina: 1,
          tamanho: 50,
          resumo: RESUMO,
        } satisfies RespostaSangriaReforco,
      };
    },
  );
}

/** Os cards na ordem da tela: [rótulo, valor]. */
const cardsNaTela = () =>
  [...screen.getByTestId('cards-relatorio').children].map((c) => [
    c.children[0]?.textContent,
    c.children[1]?.textContent,
  ]);
const pedidos = (chamadas: Array<{ url: URL }>) =>
  chamadas.filter((c) => c.url.pathname === '/api/relatorios/sangria-reforco');
const campoDe = (rotulo: string) => screen.getAllByLabelText(rotulo).find((e) => e.tagName === 'INPUT')!;
const TODAS = ['relatorios.sangria_reforco', 'relatorios.exportar', 'movimentos_caixa.ver'];

describe('<SangriaReforco> (ERP 16.8; REL-B5)', () => {
  it('os quadros, as colunas, o tipo, o cancelado, as horas da loja e o Abrir do movimento', async () => {
    api(TODAS);
    renderizarComSessao(<SangriaReforco />, URL_GERADA);
    const tabela = await screen.findByRole('table', { name: 'Sangria/Reforço' });
    const cabecalho = [...tabela.querySelectorAll('thead th')].map((c) => c.textContent);
    expect(cabecalho).toEqual([
      'Tipo',
      'Operador',
      'Quem retira/entregou',
      'Loja',
      'Observação',
      'Inf. adicionais',
      'Caixa',
      'Data/Hora',
      'Cancelado',
      'Data do cancelamento',
      'Valor',
      'Ações',
    ]);
    expect(cardsNaTela()).toEqual([
      ['Sangrias', '3'],
      ['Total das sangrias', 'R$ 350,00'],
      ['Reforços', '2'],
      ['Total dos reforços', 'R$ 170,00'],
      ['Cancelados', '1'],
      ['Total cancelado', 'R$ 30,00'],
    ]);
    const linhas = [...tabela.querySelectorAll('tbody tr')] as HTMLElement[];
    const celula = (i: number, coluna: string) =>
      linhas[i]!.querySelectorAll('td')[cabecalho.indexOf(coluna)]!.textContent;
    expect(linhas.map((_, i) => celula(i, 'Tipo'))).toEqual([
      'Abertura',
      'Sangria',
      'Sangria',
      'Sangria de fechamento',
    ]);
    expect(celula(1, 'Inf. adicionais')).toBe('Malote 0001');
    expect(celula(0, 'Quem retira/entregou')).toBe('—');
    // As horas na hora da loja: 11:00Z = 08:00; a do fechamento às 02:30 de 16/11.
    expect(celula(0, 'Data/Hora')).toBe('15/11/2026 08:00');
    expect(celula(3, 'Data/Hora')).toBe('16/11/2026 02:30');
    // O cancelado: "Sim" com o motivo na dica, a data do cancelamento e o valor riscado.
    expect(celula(2, 'Cancelado')).toBe('Sim');
    expect(within(linhas[2]!).getByText('Sim')).toHaveAttribute('title', 'Valor digitado errado');
    expect(celula(2, 'Data do cancelamento')).toBe('15/11/2026 12:05');
    expect(celula(1, 'Cancelado')).toBe('Não');
    expect(celula(3, 'Valor')).toBe('R$ 200,00');
    // A abertura abre na tela de Reforço; a sangria, na de Sangria.
    expect(within(linhas[0]!).getByRole('link', { name: /Abrir/ })).toHaveAttribute(
      'href',
      `/vendas/reforcos/${id(1)}`,
    );
    expect(within(linhas[3]!).getByRole('link', { name: /Abrir/ })).toHaveAttribute(
      'href',
      `/vendas/sangrias/${id(4)}`,
    );
    expect(screen.getByTestId('nota-relatorio').textContent).toContain('fundo de troco da abertura');
  });

  it('sem movimentos_caixa.ver: sem o Abrir', async () => {
    api(['relatorios.sangria_reforco']);
    renderizarComSessao(<SangriaReforco />, URL_GERADA);
    const tabela = await screen.findByRole('table', { name: 'Sangria/Reforço' });
    expect([...tabela.querySelectorAll('thead th')].map((c) => c.textContent)).not.toContain('Ações');
    expect(within(tabela).queryByRole('link')).toBeNull();
  });

  it('os filtros padrão vão na URL e na consulta: período, todos os tipos e todas as situações', async () => {
    const usuario = userEvent.setup();
    const { chamadas } = api(TODAS);
    renderizarComSessao(<SangriaReforco />, '/relatorios/sangria-reforco');
    expect(await screen.findByText('Escolha os filtros e clique em Filtrar.')).toBeInTheDocument();
    await usuario.click(await screen.findByRole('button', { name: 'Filtrar' }));
    await waitFor(() => expect(pedidos(chamadas)).toHaveLength(1));
    const p = pedidos(chamadas)[0]!.url.searchParams;
    expect(p.get('dataInicial')).toBe('2026-11-01');
    expect(p.get('dataFinal')).toBe('2026-11-16');
    expect(p.get('tipo')).toBe('todos');
    expect(p.get('situacao')).toBe('todos');
    expect(p.get('subtipo')).toBeNull();
    expect(p.get('pagina')).toBe('1');
    expect(p.get('tamanho')).toBe('50');
  });

  it('o tipo, o subtipo e a situação da URL vão à consulta', async () => {
    const { chamadas } = api(TODAS);
    renderizarComSessao(
      <SangriaReforco />,
      `${URL_GERADA}&tipo=sangria&subtipo=sangria_fechamento&situacao=cancelados`,
    );
    await screen.findByRole('table', { name: 'Sangria/Reforço' });
    const p = pedidos(chamadas).at(-1)!.url.searchParams;
    expect(p.get('tipo')).toBe('sangria');
    expect(p.get('subtipo')).toBe('sangria_fechamento');
    expect(p.get('situacao')).toBe('cancelados');
  });

  it('o subtipo de outro tipo (a abertura com Sangria) some da consulta (a API recusaria)', async () => {
    const { chamadas } = api(TODAS);
    renderizarComSessao(<SangriaReforco />, `${URL_GERADA}&tipo=sangria&subtipo=abertura`);
    await screen.findByRole('table', { name: 'Sangria/Reforço' });
    expect(pedidos(chamadas).map((c) => c.url.searchParams.get('subtipo'))).not.toContain('abertura');
  });

  it('o Subtipo mostra só os do Tipo escolhido', async () => {
    const usuario = userEvent.setup();
    api(TODAS);
    renderizarComSessao(<SangriaReforco />, `${URL_GERADA}&tipo=reforco`);
    await screen.findByRole('table', { name: 'Sangria/Reforço' });
    await usuario.click(campoDe('Subtipo'));
    expect(await screen.findByRole('option', { name: 'Abertura', hidden: true })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'Sangria de fechamento', hidden: true })).toBeNull();
  });

  it('a Situação lista Todos (o padrão) primeiro, na ordem da 16.8', async () => {
    const usuario = userEvent.setup();
    api(TODAS);
    renderizarComSessao(<SangriaReforco />, URL_GERADA);
    await screen.findByRole('table', { name: 'Sangria/Reforço' });
    await usuario.click(campoDe('Situação'));
    // A lista do próprio campo (o Mantine deixa as dos outros filtros no DOM, ocultas).
    const opcao = await screen.findByRole('option', { name: 'Somente cancelados', hidden: true });
    const lista = opcao.closest<HTMLElement>('[role="listbox"]')!;
    expect(
      within(lista)
        .getAllByRole('option', { hidden: true })
        .map((o) => o.textContent),
    ).toEqual(['Todos', 'Não cancelados', 'Somente cancelados']);
  });

  it('vazio e erro da API', async () => {
    api(TODAS, { itens: [] });
    const { unmount } = renderizarComSessao(<SangriaReforco />, URL_GERADA);
    expect(await screen.findByText('Nenhum dado encontrado com os filtros informados.')).toBeInTheDocument();
    unmount();
    vi.unstubAllGlobals();
    api(TODAS, { erro: true });
    renderizarComSessao(<SangriaReforco />, URL_GERADA);
    expect(await screen.findByText('Não foi possível gerar o relatório')).toBeInTheDocument();
  });

  it('Exportar chama a rota do relatório com os filtros (sem a página)', async () => {
    const usuario = userEvent.setup();
    const { chamadas } = api(TODAS);
    renderizarComSessao(<SangriaReforco />, `${URL_GERADA}&situacao=cancelados`);
    await screen.findByRole('table', { name: 'Sangria/Reforço' });
    await usuario.click(screen.getByRole('button', { name: 'Exportar' }));
    await usuario.click(await screen.findByRole('menuitem', { name: 'CSV' }));
    expect(await screen.findByTestId('exportacao-em-tarefa')).toHaveTextContent('60.000 linhas');
    const p = chamadas.find((c) => c.url.pathname === '/api/relatorios/sangria-reforco/exportar')!.url
      .searchParams;
    expect(p.get('formato')).toBe('csv');
    expect(p.get('situacao')).toBe('cancelados');
    expect(p.get('pagina')).toBeNull();
  });
});
