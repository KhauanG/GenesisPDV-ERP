import type {
  LinhaGrupoVendaGeral,
  LinhaVendaGeral,
  RespostaVendasGeral,
  ResumoVendasGeral,
} from '@genesis/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderizarComSessao, rotasSessao, simularApi } from '../../teste/utilidades';
import { notaVendasGeral, VendasGeral } from './VendasGeral';

// Data fixa: o "hoje" do dia operacional dos padrões.
vi.mock('../vendas/comum', async (original) => ({
  ...(await original<typeof import('../vendas/comum')>()),
  diaOperacionalHoje: () => '2026-11-15',
}));

afterEach(() => vi.unstubAllGlobals());

const id = (n: number) => `0190a000-0000-7000-8000-0000000007${String(n).padStart(2, '0')}`;
const CENTRO = id(90);
const CLIENTE = id(50);
const URL_GERADA = '/relatorios/vendas-geral?gerado=1&dataInicial=2026-11-10&dataFinal=2026-11-10';

const venda = (n: number, extra: Partial<LinhaVendaGeral> = {}): LinhaVendaGeral => ({
  id: id(n),
  numeroExibicao: `L01-C01-00000${n}`,
  lojaId: CENTRO,
  lojaCodigo: 1,
  lojaNome: 'Loja Centro',
  lojaTreino: false,
  lojaFuso: 'America/Sao_Paulo',
  numeroCaixa: 1,
  clienteId: null,
  clienteNome: 'Consumidor',
  diaOperacional: '2026-11-10',
  finalizadaEm: '2026-11-10T17:00:00.000Z',
  operadorNome: 'OPERADOR UM',
  vendedorNome: null,
  itens: 1,
  subtotal: '10.00',
  desconto: '0.00',
  acrescimo: '0.00',
  total: '10.00',
  custo: '6.00',
  lucro: '4.00',
  lucroPct: '40.00',
  formas: 'Dinheiro',
  canceladaEm: null,
  motivoCancelamento: null,
  ...extra,
});

const RESUMO: ResumoVendasGeral = {
  quantidade: 4,
  subtotal: '90.00',
  acrescimos: '1.00',
  descontos: '5.00',
  total: '86.00',
  custo: '59.00',
  lucro: '27.00',
  lucroPct: '31.40',
  markupPct: '45.76',
  ticketMedio: '21.50',
  semCusto: 0,
  custoZero: 0,
};

const GRUPOS: LinhaGrupoVendaGeral[] = [
  {
    chave: CLIENTE,
    rotulo: 'Cliente Teste',
    quantidade: 2,
    subtotal: '70.00',
    desconto: '5.00',
    acrescimo: '1.00',
    total: '66.00',
    custo: '49.00',
    lucro: '17.00',
    lucroPct: '25.76',
    filtros: { clienteId: CLIENTE },
  },
  {
    chave: '',
    rotulo: 'Sem cliente',
    quantidade: 2,
    subtotal: '20.00',
    desconto: '0.00',
    acrescimo: '0.00',
    total: '20.00',
    custo: '10.00',
    lucro: '10.00',
    lucroPct: '50.00',
    filtros: { semCliente: 'true' },
  },
];

const HORAS: LinhaGrupoVendaGeral[] = [
  { ...GRUPOS[0]!, chave: '14', rotulo: '14h', filtros: { hora: '14' } },
  { ...GRUPOS[1]!, chave: '2', rotulo: '02h', filtros: { hora: '2' } },
];

interface Opcoes {
  resumo?: Partial<ResumoVendasGeral>;
  itens?: LinhaVendaGeral[];
  erro?: boolean;
}

function api(permissoes: string[], opcoes: Opcoes = {}) {
  const lucro = permissoes.includes('vendas.ver_lucro');
  return simularApi(
    ...rotasSessao({
      permissoes,
      lojas: [{ id: CENTRO, codigo: 1, nome: 'Loja Centro', ativa: true, treino: false }],
    }),
    ({ url }) => {
      if (url.pathname === '/api/usuarios')
        return {
          corpo: {
            itens: [{ id: id(1), codigo: 1, nome: 'OPERADOR UM' }],
            total: 1,
            pagina: 1,
            tamanho: 'todos',
          },
        };
      if (url.pathname === '/api/formas-pagamento')
        return {
          corpo: { itens: [{ id: id(30), descricao: 'Dinheiro' }], total: 1, pagina: 1, tamanho: 'todos' },
        };
      if (url.pathname === '/api/relatorios/vendas-geral/exportar')
        return { status: 202, corpo: { tarefaId: id(20), linhas: 60_000 } };
      if (url.pathname !== '/api/relatorios/vendas-geral') return undefined;
      if (opcoes.erro) return { status: 422, corpo: { mensagem: 'O período vai até 366 dias' } };
      const resumo = { ...RESUMO, ...opcoes.resumo };
      const semLucro = <T extends { custo: string | null; lucro: string | null; lucroPct: string | null }>(
        l: T,
      ) => (lucro ? l : { ...l, custo: null, lucro: null, lucroPct: null });
      const base = {
        pagina: 1,
        tamanho: 50,
        referencias: { cliente: null, produto: null },
        resumo: lucro
          ? resumo
          : {
              ...resumo,
              custo: null,
              lucro: null,
              lucroPct: null,
              markupPct: null,
              semCusto: null,
              custoZero: null,
            },
      };
      const agruparPor = url.searchParams.get('agruparPor');
      if (agruparPor === 'cliente' || agruparPor === 'hora')
        return {
          corpo: {
            ...base,
            agruparPor,
            total: 2,
            itens: (agruparPor === 'hora' ? HORAS : GRUPOS).map(semLucro),
          } satisfies RespostaVendasGeral,
        };
      const itens = opcoes.itens ?? [
        venda(1),
        venda(2, { total: '50.00', lucro: '-1.00', lucroPct: '-2.00' }),
      ];
      return {
        corpo: {
          ...base,
          agruparPor: 'nenhum',
          total: itens.length,
          itens: itens.map(semLucro),
        } satisfies RespostaVendasGeral,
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
  chamadas.filter((c) => c.url.pathname === '/api/relatorios/vendas-geral');
const TODAS = ['relatorios.vendas_geral', 'relatorios.exportar', 'vendas.ver', 'vendas.ver_lucro'];

describe('<VendasGeral> (ERP 16.15; REL-B2)', () => {
  it('com vendas.ver_lucro: os 8 cards, as colunas de lucro, a linha de totais e o link da venda', async () => {
    api(TODAS);
    renderizarComSessao(<VendasGeral />, URL_GERADA);
    const tabela = await screen.findByRole('table', { name: 'Vendas geral' });
    const cabecalho = [...tabela.querySelectorAll('thead th')].map((c) => c.textContent);
    expect(cabecalho).toEqual([
      'Loja',
      'Caixa',
      'Venda',
      'Cliente',
      'Data/Hora',
      'Usuário',
      'Itens',
      'SubTotal',
      'Desconto',
      'Acréscimo',
      'Custo',
      'Total',
      'Lucro R$',
      'Lucro %',
      'Forma de pagamento',
    ]);
    // Os 8 cards da 16.15, na ordem, com o Total do período.
    expect(cardsNaTela()).toEqual([
      ['Qtd vendas', '4'],
      ['SubTotal', 'R$ 90,00'],
      ['Acréscimos', 'R$ 1,00'],
      ['Descontos', 'R$ 5,00'],
      ['Total', 'R$ 86,00'],
      ['Markup %', '45,76%'],
      ['Lucro R$', 'R$ 27,00'],
      ['Ticket médio', 'R$ 21,50'],
    ]);
    expect(within(tabela).getByRole('link', { name: 'L01-C01-000001' })).toHaveAttribute(
      'href',
      `/vendas/${id(1)}`,
    );
    const l2 = within(tabela).getByText('L01-C01-000002').closest('tr')!;
    expect(within(l2).getByText('-2,00%')).toBeInTheDocument();
    const rodape = tabela.querySelector('tfoot tr')!;
    expect(rodape.textContent).toContain('Total (4 vendas)');
    expect(rodape.textContent).toContain('R$ 86,00');
    expect(rodape.textContent).toContain('R$ 27,00');
    expect(screen.getByTestId('nota-relatorio').textContent).toContain('Só as vendas finalizadas');
  });

  it('sem vendas.ver_lucro: sem custo, lucro, markup; sem vendas.ver: o número sem link', async () => {
    api(['relatorios.vendas_geral']);
    renderizarComSessao(<VendasGeral />, URL_GERADA);
    const tabela = await screen.findByRole('table', { name: 'Vendas geral' });
    const cabecalho = [...tabela.querySelectorAll('thead th')].map((c) => c.textContent);
    for (const c of ['Custo', 'Lucro R$', 'Lucro %']) expect(cabecalho).not.toContain(c);
    expect(cabecalho).toContain('Total');
    // 6 cards: sem o Markup % e o Lucro R$.
    expect(cardsNaTela()).toEqual([
      ['Qtd vendas', '4'],
      ['SubTotal', 'R$ 90,00'],
      ['Acréscimos', 'R$ 1,00'],
      ['Descontos', 'R$ 5,00'],
      ['Total', 'R$ 86,00'],
      ['Ticket médio', 'R$ 21,50'],
    ]);
    expect(screen.queryByText('Markup %')).toBeNull();
    expect(within(tabela).queryByRole('link')).toBeNull();
    expect(within(tabela).getByText('L01-C01-000001')).toBeInTheDocument();
    // Sem usuarios.ver, sem os filtros de Vendedor e de Usuário PDV (decisão 96).
    expect(screen.queryByLabelText('Vendedor')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Usuário PDV')).not.toBeInTheDocument();
  });

  it('o filtro Vendedor e o Usuário PDV aparecem com usuarios.ver', async () => {
    api([...TODAS, 'usuarios.ver']);
    renderizarComSessao(<VendasGeral />, URL_GERADA);
    expect((await screen.findAllByLabelText('Vendedor')).length).toBeGreaterThan(0);
    expect(screen.getAllByLabelText('Usuário PDV').length).toBeGreaterThan(0);
  });

  it('a nota com as vendas sem custo e com custo zero (pelo resultado)', async () => {
    api(TODAS, { resumo: { semCusto: 1, custoZero: 2 } });
    renderizarComSessao(<VendasGeral />, URL_GERADA);
    const nota = await screen.findByTestId('nota-relatorio');
    expect(nota.textContent).toContain('1 venda sem custo gravado fica fora do custo e do lucro');
    expect(nota.textContent).toContain('2 vendas com custo zero: o lucro delas está inflado');
    expect(
      notaVendasGeral({ agruparPor: 'forma_pagamento', tipo: 'vendas', semCusto: null, custoZero: null }),
    ).toContain('entra em cada uma, com o valor pago nela');
  });

  it('os filtros vão na URL e na consulta: período, loja de contexto, tipo e a página', async () => {
    const usuario = userEvent.setup();
    const { chamadas } = api(TODAS);
    renderizarComSessao(<VendasGeral />, '/relatorios/vendas-geral');
    expect(await screen.findByText('Escolha os filtros e clique em Filtrar.')).toBeInTheDocument();
    await usuario.click(await screen.findByRole('button', { name: 'Filtrar' }));
    await waitFor(() => expect(pedidos(chamadas)).toHaveLength(1));
    const p = pedidos(chamadas)[0]!.url.searchParams;
    expect(p.get('dataInicial')).toBe('2026-11-01');
    expect(p.get('dataFinal')).toBe('2026-11-15');
    expect(p.get('agruparPor')).toBe('nenhum');
    expect(p.get('tipo')).toBe('vendas');
    expect(p.get('pagina')).toBe('1');
    expect(p.get('tamanho')).toBe('50');
  });

  it('agrupado: uma linha por grupo; "Ver vendas" troca para as vendas do grupo com os filtros dele na URL', async () => {
    const usuario = userEvent.setup();
    const { chamadas } = api(TODAS);
    renderizarComSessao(<VendasGeral />, `${URL_GERADA}&agruparPor=cliente&clienteId=${CLIENTE}`);
    const tabela = await screen.findByRole('table', { name: 'Vendas geral' });
    const cabecalho = [...tabela.querySelectorAll('thead th')].map((c) => c.textContent);
    expect(cabecalho[0]).toBe('Cliente');
    expect(cabecalho).toContain('Qtd vendas');
    expect(cabecalho).toContain('Ações');
    expect(within(tabela).getByText('Cliente Teste')).toBeInTheDocument();
    expect(tabela.querySelector('tfoot tr')!.textContent).toContain('R$ 86,00');
    // "Sem cliente" tira o cliente escolhido (os dois se excluem) e troca para a lista.
    await usuario.click(within(tabela).getByRole('button', { name: 'Ver vendas de Sem cliente' }));
    await waitFor(() => expect(pedidos(chamadas).at(-1)!.url.searchParams.get('agruparPor')).toBe('nenhum'));
    const p = pedidos(chamadas).at(-1)!.url.searchParams;
    expect(p.get('semCliente')).toBe('true');
    expect(p.get('clienteId')).toBeNull();
    expect(p.get('dataInicial')).toBe('2026-11-10');
    expect(await screen.findByText('L01-C01-000001')).toBeInTheDocument();
  });

  it('agrupado por Hora: "Ver vendas" grava a hora na URL', async () => {
    const usuario = userEvent.setup();
    const { chamadas } = api(TODAS);
    renderizarComSessao(<VendasGeral />, `${URL_GERADA}&agruparPor=hora`);
    const tabela = await screen.findByRole('table', { name: 'Vendas geral' });
    expect([...tabela.querySelectorAll('thead th')][0]!.textContent).toBe('Hora');
    await usuario.click(within(tabela).getByRole('button', { name: 'Ver vendas de 02h' }));
    await waitFor(() => expect(pedidos(chamadas).at(-1)!.url.searchParams.get('hora')).toBe('2'));
    expect(pedidos(chamadas).at(-1)!.url.searchParams.get('agruparPor')).toBe('nenhum');
  });

  it('o filtro oculto (sem pessoas.ver, o cliente que veio pelo "Ver vendas") aparece com "Remover"', async () => {
    const usuario = userEvent.setup();
    const { chamadas } = api(TODAS);
    renderizarComSessao(<VendasGeral />, `${URL_GERADA}&clienteId=${CLIENTE}`);
    expect(await screen.findByTestId('filtro-oculto-clienteId')).toBeInTheDocument();
    await waitFor(() => expect(pedidos(chamadas).at(-1)!.url.searchParams.get('clienteId')).toBe(CLIENTE));
    await usuario.click(screen.getByRole('button', { name: 'Remover o filtro Cliente' }));
    await waitFor(() => expect(pedidos(chamadas).at(-1)!.url.searchParams.get('clienteId')).toBeNull());
    expect(screen.queryByTestId('filtro-oculto-clienteId')).toBeNull();
  });

  it('Tipo "Canceladas": as colunas da data e do motivo do cancelamento', async () => {
    api(TODAS, {
      itens: [
        venda(4, {
          total: '60.00',
          canceladaEm: '2026-11-10T23:10:00.000Z',
          motivoCancelamento: 'Cliente desistiu da compra',
        }),
      ],
    });
    renderizarComSessao(<VendasGeral />, `${URL_GERADA}&tipo=canceladas`);
    const tabela = await screen.findByRole('table', { name: 'Vendas geral' });
    const cabecalho = [...tabela.querySelectorAll('thead th')].map((c) => c.textContent);
    expect(cabecalho.slice(-2)).toEqual(['Cancelada em', 'Motivo']);
    expect(within(tabela).getByText('Cliente desistiu da compra')).toBeInTheDocument();
    // A nota fala das canceladas (não das finalizadas, que ficam no outro Tipo).
    const nota = screen.getByTestId('nota-relatorio').textContent;
    expect(nota).toContain('Só as vendas canceladas');
    expect(nota).toContain('data e o motivo do cancelamento');
    expect(nota).not.toContain('Só as vendas finalizadas');
  });

  it('a Data/Hora e o "Cancelada em" no fuso da loja da venda (como a Hora do filtro e do agrupado)', async () => {
    api(TODAS, {
      itens: [
        // 06:10 UTC = 02:10 em Manaus (UTC−4) e 03:10 em Brasília.
        venda(7, {
          lojaFuso: 'America/Manaus',
          finalizadaEm: '2026-11-11T06:10:00.000Z',
          canceladaEm: '2026-11-11T06:20:00.000Z',
        }),
        venda(8, { finalizadaEm: '2026-11-11T06:10:00.000Z' }),
      ],
    });
    renderizarComSessao(<VendasGeral />, `${URL_GERADA}&tipo=canceladas`);
    const tabela = await screen.findByRole('table', { name: 'Vendas geral' });
    const manaus = within(tabela).getByText('L01-C01-000007').closest('tr')!;
    expect(within(manaus).getByText('11/11/2026 02:10')).toBeInTheDocument();
    expect(within(manaus).getByText('11/11/2026 02:20')).toBeInTheDocument();
    const brasilia = within(tabela).getByText('L01-C01-000008').closest('tr')!;
    expect(within(brasilia).getByText('11/11/2026 03:10')).toBeInTheDocument();
  });

  it('vazio e erro da API', async () => {
    api(TODAS, { itens: [], resumo: { quantidade: 0 } });
    const { unmount } = renderizarComSessao(<VendasGeral />, URL_GERADA);
    expect(await screen.findByText('Nenhum dado encontrado com os filtros informados.')).toBeInTheDocument();
    unmount();
    vi.unstubAllGlobals();
    api(TODAS, { erro: true });
    renderizarComSessao(<VendasGeral />, URL_GERADA);
    expect(await screen.findByText('Não foi possível gerar o relatório')).toBeInTheDocument();
  });

  it('Exportar chama a rota do relatório com os filtros (sem a página)', async () => {
    const usuario = userEvent.setup();
    const { chamadas } = api(TODAS);
    renderizarComSessao(<VendasGeral />, `${URL_GERADA}&agruparPor=cliente`);
    await screen.findByRole('table', { name: 'Vendas geral' });
    await usuario.click(screen.getByRole('button', { name: 'Exportar' }));
    await usuario.click(await screen.findByRole('menuitem', { name: 'CSV' }));
    expect(await screen.findByTestId('exportacao-em-tarefa')).toHaveTextContent('60.000 linhas');
    const p = chamadas.find((c) => c.url.pathname === '/api/relatorios/vendas-geral/exportar')!.url
      .searchParams;
    expect(p.get('formato')).toBe('csv');
    expect(p.get('agruparPor')).toBe('cliente');
    expect(p.get('pagina')).toBeNull();
  });
});
