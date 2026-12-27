import type { LinhaProdutoCliente, RespostaProdutosClientes } from '@genesis/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderizarComSessao, rotasSessao, simularApi } from '../../teste/utilidades';
import { ProdutosClientes } from './ProdutosClientes';
import { NOTA_BAIXA_INTERNA } from './filtrosVendas';

// Data fixa: o "hoje" do dia operacional dos padrões.
vi.mock('../vendas/comum', async (original) => ({
  ...(await original<typeof import('../vendas/comum')>()),
  diaOperacionalHoje: () => '2026-11-17',
}));

afterEach(() => vi.unstubAllGlobals());

const id = (n: number) => `0190a000-0000-7000-8000-0000000008${String(n).padStart(2, '0')}`;
const CENTRO = id(90);
const CLIENTE = id(80);
const ANA = id(81);
const LATA = id(70);
const URL_GERADA = '/relatorios/produtos-clientes?gerado=1&dataInicial=2026-11-17&dataFinal=2026-11-17';

const item = (n: number, extra: Partial<LinhaProdutoCliente> = {}): LinhaProdutoCliente => ({
  tipo: 'venda',
  itemId: id(n),
  trocaId: null,
  trocaCodigo: null,
  vendaId: id(n + 20),
  numeroExibicao: `L01-C01-0000${n}`,
  clienteId: CLIENTE,
  clienteCodigo: 7,
  clienteNome: 'Cliente Teste',
  lojaId: CENTRO,
  lojaCodigo: 1,
  lojaNome: 'Loja Centro',
  lojaTreino: false,
  lojaFuso: 'America/Sao_Paulo',
  diaOperacional: '2026-11-17',
  finalizadaEm: '2026-11-17T13:00:00.000Z',
  produtoId: LATA,
  produtoCodigo: 1,
  produtoNome: 'Lata 350 ml',
  unidade: 'UN',
  kitDescricao: null,
  quantidade: '1.000',
  valor: '5.00',
  ...extra,
});

const LINHAS: LinhaProdutoCliente[] = [
  // A da madrugada (02:30 de 18/11) é do dia 17/11.
  item(1, {
    clienteId: ANA,
    clienteCodigo: 8,
    clienteNome: 'Ana Cliente Rel',
    finalizadaEm: '2026-11-18T05:30:00.000Z',
  }),
  item(2, { quantidade: '2.000', valor: '8.00', kitDescricao: 'COMBO CHURRASCO' }),
  item(3, {
    produtoId: id(71),
    produtoCodigo: 3,
    produtoNome: 'Gelo 5 kg',
    valor: '10.00',
    kitDescricao: 'COMBO CHURRASCO',
  }),
];

interface Opcoes {
  itens?: LinhaProdutoCliente[];
  erro?: boolean;
  referencias?: RespostaProdutosClientes['referencias'];
}

function api(permissoes: string[], opcoes: Opcoes = {}) {
  return simularApi(
    ...rotasSessao({
      permissoes,
      lojas: [{ id: CENTRO, codigo: 1, nome: 'Loja Centro', ativa: true, treino: false }],
    }),
    ({ url }) => {
      if (url.pathname === '/api/relatorios/produtos-clientes/exportar')
        return { status: 202, corpo: { tarefaId: id(20), linhas: 60_000 } };
      if (url.pathname !== '/api/relatorios/produtos-clientes') return undefined;
      if (opcoes.erro) return { status: 422, corpo: { mensagem: 'O período vai até 366 dias' } };
      const itens = opcoes.itens ?? LINHAS;
      return {
        corpo: {
          itens,
          total: itens.length,
          pagina: 1,
          tamanho: 50,
          resumo: { clientes: 2, vendas: 2, valor: '23.00', devolvido: '5.00' },
          referencias: opcoes.referencias ?? { cliente: null, produto: null },
        } satisfies RespostaProdutosClientes,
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
  chamadas.filter((c) => c.url.pathname === '/api/relatorios/produtos-clientes');
const TODAS = [
  'relatorios.produtos_clientes',
  'relatorios.exportar',
  'vendas.ver',
  'pessoas.ver',
  'produtos.ver',
];

describe('<ProdutosClientes> (ERP 16.11; REL-B8)', () => {
  it('as colunas, os cards, a linha de totais, o combo ao lado, a hora da loja e o link da venda', async () => {
    api(TODAS);
    renderizarComSessao(<ProdutosClientes />, URL_GERADA);
    const tabela = await screen.findByRole('table', { name: 'Produtos x Clientes' });
    const cabecalho = [...tabela.querySelectorAll('thead th')].map((c) => c.textContent);
    expect(cabecalho).toEqual([
      'Cliente',
      'Loja',
      'Data/Hora',
      'Produto',
      'Quantidade',
      'Valor',
      'Venda',
      'Tipo',
    ]);
    expect(cardsNaTela()).toEqual([
      ['Clientes', '2'],
      ['Vendas', '2'],
      ['Valor total', 'R$ 23,00'],
      ['Devolvido', 'R$ 5,00'],
    ]);
    const linhas = [...tabela.querySelectorAll('tbody tr')] as HTMLElement[];
    const celula = (i: number, coluna: string) =>
      linhas[i]!.querySelectorAll('td')[cabecalho.indexOf(coluna)]!.textContent;
    expect(linhas.map((_, i) => celula(i, 'Cliente'))).toEqual([
      '8 - Ana Cliente Rel',
      '7 - Cliente Teste',
      '7 - Cliente Teste',
    ]);
    // A hora na da loja: 05:30Z de 18/11 = 02:30.
    expect(celula(0, 'Data/Hora')).toBe('18/11/2026 02:30');
    expect(celula(0, 'Produto')).toBe('1 - Lata 350 ml');
    expect(celula(1, 'Produto')).toBe('1 - Lata 350 ml (combo COMBO CHURRASCO)');
    expect(celula(1, 'Quantidade')).toBe('2 UN');
    expect(celula(2, 'Valor')).toBe('R$ 10,00');
    expect(within(linhas[0]!).getByRole('link', { name: 'L01-C01-00001' })).toHaveAttribute(
      'href',
      `/vendas/${id(21)}`,
    );
    const rodape = tabela.querySelector('tfoot tr')!;
    expect(rodape.textContent).toContain('Total (3 itens)');
    expect(rodape.textContent).toContain('R$ 23,00');
    expect(screen.getByTestId('nota-relatorio').textContent).toContain('com cliente cadastrado');
    expect(screen.getByTestId('nota-relatorio').textContent).toContain('CPF/CNPJ');
    expect(screen.getByTestId('nota-relatorio').textContent).toContain(NOTA_BAIXA_INTERNA);
  });

  it('a devolução (F3-B50A): a linha negativa com o número da troca e o link da venda de origem, quando há', async () => {
    api(TODAS, {
      itens: [
        item(1),
        item(4, {
          tipo: 'devolucao',
          itemId: id(4),
          vendaId: id(21),
          numeroExibicao: 'L01-C01-00001',
          trocaId: id(40),
          trocaCodigo: 12,
          quantidade: '-1.000',
          valor: '-5.00',
        }),
        // A troca sem venda de origem (do cliente da troca).
        item(5, {
          tipo: 'devolucao',
          vendaId: null,
          numeroExibicao: null,
          trocaId: id(41),
          trocaCodigo: 13,
          quantidade: '-1.000',
          valor: '-5.00',
        }),
      ],
    });
    renderizarComSessao(<ProdutosClientes />, URL_GERADA);
    const tabela = await screen.findByRole('table', { name: 'Produtos x Clientes' });
    const cabecalho = [...tabela.querySelectorAll('thead th')].map((c) => c.textContent);
    const linhas = [...tabela.querySelectorAll('tbody tr')] as HTMLElement[];
    const celula = (i: number, coluna: string) =>
      linhas[i]!.querySelectorAll('td')[cabecalho.indexOf(coluna)]!.textContent;
    expect(linhas.map((_, i) => celula(i, 'Tipo'))).toEqual([
      'Venda',
      'Devolução (troca 12)',
      'Devolução (troca 13)',
    ]);
    expect(celula(1, 'Quantidade')).toBe('-1 UN');
    expect(celula(1, 'Valor')).toBe('R$ -5,00');
    expect(within(linhas[1]!).getByRole('link', { name: 'L01-C01-00001' })).toHaveAttribute(
      'href',
      `/vendas/${id(21)}`,
    );
    expect(celula(2, 'Venda')).toBe('—');
    expect(screen.getByTestId('nota-relatorio').textContent).toContain('entram como "Devolução"');
  });

  it('sem vendas.ver: o número da venda sem o link', async () => {
    api(['relatorios.produtos_clientes']);
    renderizarComSessao(<ProdutosClientes />, URL_GERADA);
    const tabela = await screen.findByRole('table', { name: 'Produtos x Clientes' });
    expect(within(tabela).getByText('L01-C01-00001')).toBeInTheDocument();
    expect(within(tabela).queryByRole('link')).toBeNull();
  });

  it('os filtros padrão vão na URL e na consulta: o mês até hoje, sem cliente nem produto', async () => {
    const usuario = userEvent.setup();
    const { chamadas } = api(TODAS);
    renderizarComSessao(<ProdutosClientes />, '/relatorios/produtos-clientes');
    expect(await screen.findByText('Escolha os filtros e clique em Filtrar.')).toBeInTheDocument();
    expect(screen.getAllByLabelText('Cliente').length).toBeGreaterThan(0);
    expect(screen.getAllByLabelText('Produto').length).toBeGreaterThan(0);
    await usuario.click(await screen.findByRole('button', { name: 'Filtrar' }));
    await waitFor(() => expect(pedidos(chamadas)).toHaveLength(1));
    const p = pedidos(chamadas)[0]!.url.searchParams;
    expect(p.get('dataInicial')).toBe('2026-11-01');
    expect(p.get('dataFinal')).toBe('2026-11-17');
    expect(p.get('clienteId')).toBeNull();
    expect(p.get('produtoId')).toBeNull();
    expect(p.get('pagina')).toBe('1');
    expect(p.get('tamanho')).toBe('50');
  });

  it('o cliente e o produto da URL vão à consulta e aparecem pelo nome nos seletores', async () => {
    const { chamadas } = api(TODAS, {
      referencias: {
        cliente: { id: CLIENTE, codigo: 7, nome: 'Cliente Teste' },
        produto: { id: LATA, codigo: 1, nome: 'Lata 350 ml' },
      },
    });
    renderizarComSessao(<ProdutosClientes />, `${URL_GERADA}&clienteId=${CLIENTE}&produtoId=${LATA}`);
    await screen.findByRole('table', { name: 'Produtos x Clientes' });
    const p = pedidos(chamadas).at(-1)!.url.searchParams;
    expect(p.get('clienteId')).toBe(CLIENTE);
    expect(p.get('produtoId')).toBe(LATA);
    await waitFor(() => expect(screen.getByDisplayValue(/Cliente Teste/)).toBeInTheDocument());
    // O produto pelo código e nome (o `produtoConhecido` montado das referências), não pelo id cru.
    await waitFor(() => expect(screen.getByDisplayValue('1 - Lata 350 ml')).toBeInTheDocument());
  });

  it('sem pessoas.ver: o cliente que veio pelo link aparece oculto, com "Remover"', async () => {
    const usuario = userEvent.setup();
    const { chamadas } = api(['relatorios.produtos_clientes']);
    renderizarComSessao(<ProdutosClientes />, `${URL_GERADA}&clienteId=${CLIENTE}`);
    expect(await screen.findByTestId('filtro-oculto-clienteId')).toBeInTheDocument();
    await waitFor(() => expect(pedidos(chamadas).at(-1)!.url.searchParams.get('clienteId')).toBe(CLIENTE));
    await usuario.click(screen.getByRole('button', { name: 'Remover o filtro Cliente' }));
    await waitFor(() => expect(pedidos(chamadas).at(-1)!.url.searchParams.get('clienteId')).toBeNull());
  });

  it('sem produtos.ver: o produto que veio pelo link aparece oculto, com "Remover"', async () => {
    const usuario = userEvent.setup();
    const { chamadas } = api(['relatorios.produtos_clientes', 'pessoas.ver']);
    renderizarComSessao(<ProdutosClientes />, `${URL_GERADA}&produtoId=${LATA}`);
    expect(await screen.findByTestId('filtro-oculto-produtoId')).toHaveTextContent(
      'Filtrando por um produto',
    );
    // O cliente, com pessoas.ver, continua no seletor (não oculto).
    expect(screen.queryByTestId('filtro-oculto-clienteId')).toBeNull();
    await waitFor(() => expect(pedidos(chamadas).at(-1)!.url.searchParams.get('produtoId')).toBe(LATA));
    await usuario.click(screen.getByRole('button', { name: 'Remover o filtro Produto' }));
    await waitFor(() => expect(pedidos(chamadas).at(-1)!.url.searchParams.get('produtoId')).toBeNull());
  });

  it('vazio e erro da API', async () => {
    api(TODAS, { itens: [] });
    const { unmount } = renderizarComSessao(<ProdutosClientes />, URL_GERADA);
    expect(await screen.findByText('Nenhum dado encontrado com os filtros informados.')).toBeInTheDocument();
    unmount();
    vi.unstubAllGlobals();
    api(TODAS, { erro: true });
    renderizarComSessao(<ProdutosClientes />, URL_GERADA);
    expect(await screen.findByText('Não foi possível gerar o relatório')).toBeInTheDocument();
  });

  it('Exportar chama a rota do relatório com os filtros (sem a página)', async () => {
    const usuario = userEvent.setup();
    const { chamadas } = api(TODAS);
    renderizarComSessao(<ProdutosClientes />, `${URL_GERADA}&clienteId=${CLIENTE}`);
    await screen.findByRole('table', { name: 'Produtos x Clientes' });
    await usuario.click(screen.getByRole('button', { name: 'Exportar' }));
    await usuario.click(await screen.findByRole('menuitem', { name: 'CSV' }));
    expect(await screen.findByTestId('exportacao-em-tarefa')).toHaveTextContent('60.000 linhas');
    const p = chamadas.find((c) => c.url.pathname === '/api/relatorios/produtos-clientes/exportar')!.url
      .searchParams;
    expect(p.get('formato')).toBe('csv');
    expect(p.get('clienteId')).toBe(CLIENTE);
    expect(p.get('pagina')).toBeNull();
  });
});
