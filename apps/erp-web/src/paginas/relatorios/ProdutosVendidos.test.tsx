import type {
  LinhaProdutoNaoVendido,
  LinhaProdutoVendido,
  RespostaProdutosVendidos,
  ResumoProdutosVendidos,
} from '@genesis/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderizarComSessao, rotasSessao, simularApi } from '../../teste/utilidades';
import { notaProdutosVendidos, ProdutosVendidos } from './ProdutosVendidos';
import { NOTA_BAIXA_INTERNA } from './filtrosVendas';

// Data fixa: o "hoje" do dia operacional dos padrões.
vi.mock('../vendas/comum', async (original) => ({
  ...(await original<typeof import('../vendas/comum')>()),
  diaOperacionalHoje: () => '2026-11-15',
}));

afterEach(() => vi.unstubAllGlobals());

const id = (n: number) => `0190a000-0000-7000-8000-0000000008${String(n).padStart(2, '0')}`;
const CENTRO = id(90);
const URL_GERADA = '/relatorios/produtos-vendidos?gerado=1&dataInicial=2026-11-10&dataFinal=2026-11-10';

const produto = (n: number, extra: Partial<LinhaProdutoVendido> = {}): LinhaProdutoVendido => ({
  produtoId: id(n),
  produtoCodigo: n,
  produtoNome: `Produto ${n}`,
  unidade: 'UN',
  quantidade: '5.000',
  quantidadeDevolvida: '0.000',
  numVendas: 2,
  valorUnitarioMedio: '5.20',
  valorTotal: '26.00',
  valorDevolvido: '0.00',
  custo: '15.00',
  lucro: '11.00',
  margem: '42.31',
  itensSemCusto: 0,
  itensCustoZero: 0,
  ...extra,
});

const NAO_VENDIDO: LinhaProdutoNaoVendido = {
  produtoId: id(40),
  produtoCodigo: 40,
  produtoNome: 'Brinde chaveiro',
  unidade: 'UN',
  marcaNome: null,
  precoVenda: '2.00',
};

const RESUMO: ResumoProdutosVendidos = {
  produtos: 3,
  valorTotal: '86.00',
  valorDevolvido: '12.50',
  custo: '59.00',
  lucro: '27.00',
  margem: '31.40',
  semCusto: 0,
  custoZero: 0,
};

interface Opcoes {
  resumo?: Partial<ResumoProdutosVendidos>;
  itens?: LinhaProdutoVendido[];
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
      if (url.pathname === '/api/marcas')
        return {
          corpo: { itens: [{ id: id(60), descricao: 'MARCA UM' }], total: 1, pagina: 1, tamanho: 'todos' },
        };
      if (url.pathname === '/api/categorias/arvore') return { corpo: [] };
      if (url.pathname === '/api/relatorios/produtos-vendidos/exportar')
        return { status: 202, corpo: { tarefaId: id(20), linhas: 60_000 } };
      if (url.pathname !== '/api/relatorios/produtos-vendidos') return undefined;
      if (opcoes.erro) return { status: 422, corpo: { mensagem: 'O período vai até 366 dias' } };
      const visao = url.searchParams.get('visao') ?? 'mais_vendidos';
      const base = {
        pagina: 1,
        tamanho: 50,
        considerarDescontos: url.searchParams.get('considerarDescontos') !== 'false',
        referencias: { produto: null },
      };
      if (visao === 'nao_vendidos')
        return {
          corpo: {
            ...base,
            visao: 'nao_vendidos',
            resumo: null,
            total: 1,
            itens: [NAO_VENDIDO],
          } satisfies RespostaProdutosVendidos,
        };
      const resumo = { ...RESUMO, ...opcoes.resumo };
      const itens = (
        opcoes.itens ?? [
          produto(1, { produtoNome: 'Lata 350 ml' }),
          produto(2, { lucro: '-1.00', margem: '-2.00' }),
          // Devolvido numa troca do período sem venda nele (F3-B50A): os valores negativos.
          produto(3, {
            produtoNome: 'Fardo devolvido',
            quantidade: '-1.000',
            quantidadeDevolvida: '1.000',
            numVendas: 0,
            valorUnitarioMedio: null,
            valorTotal: '-12.50',
            valorDevolvido: '12.50',
            custo: '-7.00',
            lucro: '-5.50',
            margem: null,
          }),
        ]
      ).map((l) =>
        lucro
          ? l
          : { ...l, custo: null, lucro: null, margem: null, itensSemCusto: null, itensCustoZero: null },
      );
      return {
        corpo: {
          ...base,
          visao: visao as 'mais_vendidos' | 'menos_vendidos' | 'todos',
          total: itens.length,
          resumo: lucro
            ? resumo
            : { ...resumo, custo: null, lucro: null, margem: null, semCusto: null, custoZero: null },
          itens,
        } satisfies RespostaProdutosVendidos,
      };
    },
  );
}

const pedidos = (chamadas: Array<{ url: URL }>) =>
  chamadas.filter((c) => c.url.pathname === '/api/relatorios/produtos-vendidos');
const campoDe = (rotulo: string) => screen.getAllByLabelText(rotulo).find((e) => e.tagName === 'INPUT')!;
const TODAS = ['relatorios.produtos_vendidos', 'relatorios.exportar', 'vendas.ver_lucro'];

describe('<ProdutosVendidos> (ERP 16.13; REL-B3)', () => {
  it('com vendas.ver_lucro: as colunas da 16.13, a linha de totais do relatório inteiro e a nota', async () => {
    const { chamadas } = api(TODAS);
    renderizarComSessao(<ProdutosVendidos />, URL_GERADA);
    const tabela = await screen.findByRole('table', { name: 'Produtos vendidos' });
    const cabecalho = [...tabela.querySelectorAll('thead th')].map((c) => c.textContent);
    expect(cabecalho).toEqual([
      'Código',
      'Produto',
      'Unidade',
      'Quantidade',
      'Nº vendas',
      'Valor unitário médio',
      'Total',
      'Quantidade devolvida',
      'Devolvido',
      'Custo',
      'Lucro R$',
      'Margem %',
    ]);
    const lata = within(tabela).getByText('Lata 350 ml').closest('tr')!;
    // A quantidade sem os zeros à direita; o dinheiro em reais.
    expect(within(lata).getByText('5')).toBeInTheDocument();
    expect(within(lata).getByText('R$ 26,00')).toBeInTheDocument();
    expect(within(lata).getByText('42,31%')).toBeInTheDocument();
    const p2 = within(tabela).getByText('Produto 2').closest('tr')!;
    expect(within(p2).getByText('-2,00%')).toBeInTheDocument();
    // Totais do relatório inteiro, sem a quantidade (unidades misturadas).
    const rodape = tabela.querySelector('tfoot tr')!;
    expect(rodape.textContent).toContain('Total (3 produtos vendidos)');
    expect(rodape.textContent).toContain('R$ 86,00');
    expect(rodape.textContent).toContain('R$ 27,00');
    expect(rodape.textContent).toContain('31,40%');
    // O devolvido do período (F3-B50A) e o produto só devolvido, negativo.
    expect(rodape.textContent).toContain('R$ 12,50');
    const fardo = within(tabela).getByText('Fardo devolvido').closest('tr')!;
    expect(within(fardo).getByText('-1')).toBeInTheDocument();
    expect(within(fardo).getByText('R$ 12,50')).toBeInTheDocument();
    expect(within(fardo).getByText(/-R\$\s?12,50|R\$\s?-12,50/)).toBeInTheDocument();
    const nota = screen.getByTestId('nota-relatorio').textContent;
    expect(nota).toContain('pelo dia operacional da troca, não o da venda');
    expect(nota).toContain('o combo aparece pelos produtos de dentro dele');
    expect(nota).toContain(NOTA_BAIXA_INTERNA);
    expect(nota).toContain('os 30 primeiros de 3 produtos vendidos');
    expect(nota).not.toContain('Valores sem descontos');
    expect(nota).toContain('O custo pode diferir do "Preço de custo" do Vendas geral em centavos');
    // A visão padrão (os mais vendidos) sem paginação: a consulta vai sem a página.
    await waitFor(() => expect(pedidos(chamadas)).toHaveLength(1));
    const p = pedidos(chamadas)[0]!.url.searchParams;
    expect(p.get('pagina')).toBeNull();
    expect(p.get('visao')).toBe('mais_vendidos');
    expect(p.get('ordenar')).toBe('quantidade:desc');
    expect(p.get('considerarDescontos')).toBe('true');
    expect(screen.queryByLabelText('Linhas por página')).toBeNull();
  });

  it('sem vendas.ver_lucro: sem custo, lucro e margem (nas colunas, nos totais e no "Ordenado por")', async () => {
    api(['relatorios.produtos_vendidos']);
    renderizarComSessao(<ProdutosVendidos />, URL_GERADA);
    const tabela = await screen.findByRole('table', { name: 'Produtos vendidos' });
    const cabecalho = [...tabela.querySelectorAll('thead th')].map((c) => c.textContent);
    for (const c of ['Custo', 'Lucro R$', 'Margem %']) expect(cabecalho).not.toContain(c);
    expect(cabecalho).toContain('Total');
    expect(tabela.querySelector('tfoot tr')!.textContent).not.toContain('R$ 27,00');
    await userEvent.click(campoDe('Ordenado por'));
    expect(await screen.findByRole('option', { name: 'Quantidade', hidden: true })).toBeInTheDocument();
    for (const c of ['Lucro R$', 'Margem %', 'Custo total'])
      expect(screen.queryByRole('option', { name: c, hidden: true })).toBeNull();
    // Sem usuarios.ver, sem os filtros de Vendedor e de Usuário PDV (decisão 96).
    expect(screen.queryByLabelText('Vendedor')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Usuário PDV')).not.toBeInTheDocument();
  });

  it('o filtro Vendedor e o Usuário PDV aparecem com usuarios.ver', async () => {
    api([...TODAS, 'usuarios.ver']);
    renderizarComSessao(<ProdutosVendidos />, URL_GERADA);
    expect((await screen.findAllByLabelText('Vendedor')).length).toBeGreaterThan(0);
    expect(screen.getAllByLabelText('Usuário PDV').length).toBeGreaterThan(0);
  });

  it('a troca de visão grava na URL e liga a paginação (Todos os vendidos)', async () => {
    const usuario = userEvent.setup();
    const { chamadas } = api(TODAS);
    renderizarComSessao(<ProdutosVendidos />, URL_GERADA);
    await screen.findByRole('table', { name: 'Produtos vendidos' });
    await usuario.click(campoDe('Visão'));
    await usuario.click(await screen.findByRole('option', { name: 'Todos os vendidos', hidden: true }));
    await usuario.click(screen.getByRole('button', { name: 'Filtrar' }));
    await waitFor(() => expect(pedidos(chamadas).at(-1)!.url.searchParams.get('visao')).toBe('todos'));
    const p = pedidos(chamadas).at(-1)!.url.searchParams;
    expect(p.get('pagina')).toBe('1');
    expect(p.get('tamanho')).toBe('50');
    expect((await screen.findAllByLabelText('Linhas por página')).length).toBeGreaterThan(0);
    // Em "Todos os vendidos" o nome é um critério.
    await usuario.click(campoDe('Ordenado por'));
    expect(await screen.findByRole('option', { name: 'Nome', hidden: true })).toBeInTheDocument();
  });

  it('o Nome escolhido em "Todos" volta à quantidade ao trocar para os mais vendidos (a API recusaria)', async () => {
    const usuario = userEvent.setup();
    const { chamadas } = api(TODAS);
    renderizarComSessao(<ProdutosVendidos />, URL_GERADA);
    await screen.findByRole('table', { name: 'Produtos vendidos' });
    // Nos mais vendidos (a visão aplicada), o Nome não é um critério.
    await usuario.click(campoDe('Ordenado por'));
    expect(await screen.findByRole('option', { name: 'Quantidade', hidden: true })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'Nome', hidden: true })).toBeNull();
    await usuario.keyboard('{Escape}');
    // A opção segue a visão do formulário, antes do Filtrar.
    await usuario.click(campoDe('Visão'));
    await usuario.click(await screen.findByRole('option', { name: 'Todos os vendidos', hidden: true }));
    await usuario.click(campoDe('Ordenado por'));
    await usuario.click(await screen.findByRole('option', { name: 'Nome', hidden: true }));
    await usuario.click(screen.getByRole('button', { name: 'Filtrar' }));
    await waitFor(() => expect(pedidos(chamadas).at(-1)!.url.searchParams.get('ordenar')).toBe('nome:asc'));
    expect(pedidos(chamadas).at(-1)!.url.searchParams.get('visao')).toBe('todos');
    // De volta aos mais vendidos: o Nome sai do formulário (o padrão, a quantidade) e não vai à API.
    await usuario.click(campoDe('Visão'));
    await usuario.click(await screen.findByRole('option', { name: 'Mais vendidos (30)', hidden: true }));
    expect(campoDe('Ordenado por')).toHaveValue('Quantidade');
    await usuario.click(screen.getByRole('button', { name: 'Filtrar' }));
    // A consulta é a mesma da abertura (os mais vendidos pela quantidade): o resultado volta sem erro.
    await waitFor(() =>
      expect(screen.getByTestId('nota-relatorio').textContent).toContain('os 30 primeiros'),
    );
    expect(screen.getByRole('table', { name: 'Produtos vendidos' })).toBeInTheDocument();
    expect(screen.queryByText('Não foi possível gerar o relatório')).toBeNull();
    // Nenhuma consulta levou o Nome fora de "Todos os vendidos".
    for (const c of pedidos(chamadas))
      if (c.url.searchParams.get('ordenar') === 'nome:asc')
        expect(c.url.searchParams.get('visao')).toBe('todos');
  });

  it('um link com o Nome nos menos vendidos vai à API com o padrão (a quantidade)', async () => {
    const { chamadas } = api(TODAS);
    renderizarComSessao(<ProdutosVendidos />, `${URL_GERADA}&visao=menos_vendidos&ordenar=nome:asc`);
    await screen.findByRole('table', { name: 'Produtos vendidos' });
    const p = pedidos(chamadas).at(-1)!.url.searchParams;
    expect(p.get('visao')).toBe('menos_vendidos');
    expect(p.get('ordenar')).toBe('quantidade:desc');
    expect(campoDe('Ordenado por')).toHaveValue('Quantidade');
  });

  it('a nota do "Não" (preço de tabela) aparece só com "Considerar descontos" = Não', async () => {
    api(TODAS);
    renderizarComSessao(<ProdutosVendidos />, `${URL_GERADA}&considerarDescontos=false`);
    const nota = await screen.findByTestId('nota-relatorio');
    expect(nota.textContent).toContain(
      'Valores sem descontos (preço de tabela da regra no momento da venda)',
    );
    expect(nota.textContent).toContain('a parte do preço do combo rateada para eles');
    // O SubTotal do Vendas geral só confere sem preço alterado no caixa nem etiqueta de balança por valor.
    expect(nota.textContent).toContain('só sem preço alterado no caixa e sem etiqueta de balança por valor');
    // O custo é o mesmo nos dois modos: o aviso dos centavos vale também no "Não".
    expect(nota.textContent).toContain(
      'O custo pode diferir do "Preço de custo" do Vendas geral em centavos',
    );
    expect(
      notaProdutosVendidos({
        visao: 'todos',
        considerarDescontos: true,
        semCusto: 1,
        custoZero: 2,
        comCusto: true,
        produtos: 3,
      }),
    ).toMatch(/1 produto tem item sem custo gravado.*2 produtos com custo zero: o lucro deles está inflado/);
  });

  it('sem vendas.ver_lucro (sem as colunas de custo), a nota não fala da diferença do custo', async () => {
    api(['relatorios.produtos_vendidos']);
    renderizarComSessao(<ProdutosVendidos />, URL_GERADA);
    const nota = await screen.findByTestId('nota-relatorio');
    expect(nota.textContent).toContain('o total bate com o do Vendas geral');
    expect(nota.textContent).not.toContain('O custo pode diferir');
  });

  it('não vendidos: as colunas da lista, sem totais; o "Ordenado por" e o "Considerar descontos" desabilitados', async () => {
    const { chamadas } = api(TODAS);
    renderizarComSessao(<ProdutosVendidos />, `${URL_GERADA}&visao=nao_vendidos`);
    const tabela = await screen.findByRole('table', { name: 'Produtos vendidos' });
    const cabecalho = [...tabela.querySelectorAll('thead th')].map((c) => c.textContent);
    expect(cabecalho).toEqual(['Código', 'Produto', 'Unidade', 'Marca', 'Preço de venda']);
    expect(within(tabela).getByText('Brinde chaveiro')).toBeInTheDocument();
    expect(tabela.querySelector('tfoot')).toBeNull();
    expect(campoDe('Ordenado por')).toBeDisabled();
    expect(campoDe('Considerar descontos')).toBeDisabled();
    expect(screen.getByTestId('nota-relatorio').textContent).toContain('Os produtos ativos');
    // O campo desabilitado não vai à API (o padrão `quantidade:desc` seria recusado nos não vendidos).
    const p = pedidos(chamadas).at(-1)!.url.searchParams;
    expect(p.get('ordenar')).toBeNull();
    expect(p.get('considerarDescontos')).toBeNull();
    expect(p.get('pagina')).toBe('1');
  });

  it('vazio e erro da API', async () => {
    api(TODAS, { itens: [], resumo: { produtos: 0 } });
    const { unmount } = renderizarComSessao(<ProdutosVendidos />, URL_GERADA);
    expect(await screen.findByText('Nenhum dado encontrado com os filtros informados.')).toBeInTheDocument();
    unmount();
    vi.unstubAllGlobals();
    api(TODAS, { erro: true });
    renderizarComSessao(<ProdutosVendidos />, URL_GERADA);
    expect(await screen.findByText('Não foi possível gerar o relatório')).toBeInTheDocument();
  });

  it('Exportar chama a rota do relatório com os filtros (sem a página)', async () => {
    const usuario = userEvent.setup();
    const { chamadas } = api(TODAS);
    renderizarComSessao(<ProdutosVendidos />, `${URL_GERADA}&visao=todos`);
    await screen.findByRole('table', { name: 'Produtos vendidos' });
    await usuario.click(screen.getByRole('button', { name: 'Exportar' }));
    await usuario.click(await screen.findByRole('menuitem', { name: 'CSV' }));
    expect(await screen.findByTestId('exportacao-em-tarefa')).toHaveTextContent('60.000 linhas');
    const p = chamadas.find((c) => c.url.pathname === '/api/relatorios/produtos-vendidos/exportar')!.url
      .searchParams;
    expect(p.get('formato')).toBe('csv');
    expect(p.get('visao')).toBe('todos');
    expect(p.get('pagina')).toBeNull();
  });
});
