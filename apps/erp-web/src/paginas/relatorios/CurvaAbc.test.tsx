import type { ClasseCurvaAbc, LinhaCurvaAbc, RespostaCurvaAbc, ResumoCurvaAbc } from '@genesis/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderizarComSessao, rotasSessao, simularApi } from '../../teste/utilidades';
import { CurvaAbc, notaCurvaAbc } from './CurvaAbc';
import { NOTA_BAIXA_INTERNA } from './filtrosVendas';

// Data fixa: o "hoje" do dia operacional dos padrões.
vi.mock('../vendas/comum', async (original) => ({
  ...(await original<typeof import('../vendas/comum')>()),
  diaOperacionalHoje: () => '2026-11-15',
}));

afterEach(() => vi.unstubAllGlobals());

const id = (n: number) => `0190a000-0000-7000-8000-0000000009${String(n).padStart(2, '0')}`;
const CENTRO = id(90);
const URL_GERADA = '/relatorios/curva-abc?gerado=1&dataInicial=2026-11-10&dataFinal=2026-11-10';
const TITULO = 'Curva ABC';

/** A massa da Loja Centro em 10/11 (os números da integração), pelo faturamento. */
const linha = (
  n: number,
  nome: string,
  extra: Partial<LinhaCurvaAbc> & { classe: ClasseCurvaAbc | null },
): LinhaCurvaAbc => ({
  produtoId: id(n),
  produtoCodigo: n,
  produtoNome: nome,
  unidade: 'UN',
  posicao: 1,
  quantidade: '1.000',
  faturamento: '10.00',
  lucro: '6.00',
  percentual: null,
  acumulado: null,
  classeFaturamento: extra.classe,
  classeQuantidade: extra.classe,
  classeLucro: 'A',
  devolvido: '0.00',
  ...extra,
});
const ITENS: LinhaCurvaAbc[] = [
  linha(2, 'Fardo 12 latas', {
    posicao: 1,
    faturamento: '50.00',
    lucro: '10.00',
    percentual: '58.14',
    acumulado: '58.14',
    classe: 'A',
  }),
  linha(1, 'Lata 350 ml', {
    posicao: 2,
    quantidade: '5.000',
    faturamento: '26.00',
    lucro: '-1.00',
    percentual: '30.23',
    acumulado: '88.37',
    classe: 'A',
  }),
  linha(3, 'Gelo 5 kg', {
    posicao: 3,
    percentual: '11.63',
    acumulado: '100.00',
    classe: 'B',
    classeLucro: null,
    devolvido: '4.00',
  }),
];
const RESUMO: ResumoCurvaAbc = {
  produtos: 3,
  faturamento: '86.00',
  devolvido: '4.00',
  lucro: '27.00',
  classes: [
    { classe: 'A', produtos: 2, percentual: '88.37' },
    { classe: 'B', produtos: 1, percentual: '11.63' },
    { classe: 'C', produtos: 0, percentual: '0.00' },
  ],
  semClasse: 0,
  semCusto: 0,
  custoZero: 1,
  lucroNaoPositivo: 1,
  unidades: ['UN'],
};

interface Opcoes {
  itens?: LinhaCurvaAbc[];
  resumo?: Partial<ResumoCurvaAbc>;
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
      if (url.pathname === '/api/marcas')
        return { corpo: { itens: [], total: 0, pagina: 1, tamanho: 'todos' } };
      if (url.pathname === '/api/categorias/arvore') return { corpo: [] };
      if (url.pathname === '/api/relatorios/curva-abc/exportar')
        return { status: 202, corpo: { tarefaId: id(20), linhas: 60_000 } };
      if (url.pathname !== '/api/relatorios/curva-abc') return undefined;
      if (opcoes.erro) return { status: 422, corpo: { mensagem: 'O período vai até 366 dias' } };
      const criterio = (url.searchParams.get('criterio') ?? 'faturamento') as RespostaCurvaAbc['criterio'];
      const resumo = { ...RESUMO, ...opcoes.resumo };
      const itens = (opcoes.itens ?? ITENS).map((l) =>
        lucro ? l : { ...l, lucro: null, classeLucro: null },
      );
      return {
        corpo: {
          itens,
          total: itens.length,
          pagina: Number(url.searchParams.get('pagina') ?? 1),
          tamanho: Number(url.searchParams.get('tamanho') ?? 50),
          criterio,
          corteA: Number(url.searchParams.get('corteA') ?? 80),
          corteB: Number(url.searchParams.get('corteB') ?? 95),
          resumo: lucro
            ? resumo
            : { ...resumo, lucro: null, semCusto: null, custoZero: null, lucroNaoPositivo: null },
          referencias: { produto: null },
        } satisfies RespostaCurvaAbc,
      };
    },
  );
}

const pedidos = (chamadas: Array<{ url: URL }>) =>
  chamadas.filter((c) => c.url.pathname === '/api/relatorios/curva-abc');
const campoDe = (rotulo: string) => screen.getAllByLabelText(rotulo).find((e) => e.tagName === 'INPUT')!;
const cardsNaTela = () =>
  [...screen.getByTestId('cards-relatorio').children].map((c) => [
    c.children[0]?.textContent,
    c.children[1]?.textContent,
  ]);
const TODAS = ['relatorios.curva_abc', 'relatorios.exportar', 'vendas.ver_lucro'];

describe('<CurvaAbc> (ERP 16.17; REL-B10)', () => {
  it('com vendas.ver_lucro: as colunas, as três classes lado a lado, os cards, o gráfico e a nota', async () => {
    const { chamadas } = api(TODAS);
    renderizarComSessao(<CurvaAbc />, URL_GERADA);
    const tabela = await screen.findByRole('table', { name: TITULO });
    const cabecalho = [...tabela.querySelectorAll('thead th')].map((c) => c.textContent);
    expect(cabecalho).toEqual([
      'Posição',
      'Código',
      'Produto',
      'Unidade',
      'Quantidade',
      'Faturamento',
      'Lucro bruto',
      '% do critério',
      '% acumulado',
      'Classe',
      'Classe por faturamento',
      'Classe por quantidade',
      'Classe por lucro',
      'Devolvido',
    ]);
    const lata = within(tabela).getByText('Lata 350 ml').closest('tr')!;
    expect(within(lata).getByText('R$ 26,00')).toBeInTheDocument();
    expect(within(lata).getByText('30,23%')).toBeInTheDocument();
    expect(within(lata).getByText('88,37%')).toBeInTheDocument();
    expect(within(lata).getByLabelText('Classe A')).toBeInTheDocument();
    // O lucro negativo em vermelho; o Gelo sem classe por lucro ("—").
    const negativo = within(lata).getByText('R$ -1,00');
    expect(negativo).toHaveStyle({ color: 'var(--mantine-color-red-text)' });
    // O faturamento (positivo) sai sem a cor.
    expect(within(lata).getByText('R$ 26,00').style.color).toBe('');
    const gelo = within(tabela).getByText('Gelo 5 kg').closest('tr')!;
    expect(within(gelo).getByLabelText('Classe B')).toBeInTheDocument();
    // A classe por lucro (a 13ª coluna) e o devolvido no fim (F3-B50A).
    expect(gelo.children[12]!.textContent).toBe('—');
    expect(gelo.lastElementChild!.textContent).toBe('R$ 4,00');
    // Os totais do relatório inteiro, sem a quantidade.
    const rodape = tabela.querySelector('tfoot tr')!.textContent;
    expect(rodape).toContain('Total (3 produtos)');
    expect(rodape).toContain('R$ 86,00');
    expect(rodape).toContain('R$ 27,00');
    expect(cardsNaTela()).toEqual([
      ['Classe A', '2 produtos · 88,37%'],
      ['Classe B', '1 produto · 11,63%'],
      ['Classe C', '0 produtos · 0,00%'],
      ['Faturamento', 'R$ 86,00'],
      ['Devolvido', 'R$ 4,00'],
      ['Lucro bruto', 'R$ 27,00'],
    ]);
    // O gráfico: o % do faturamento em cada classe, com o resumo para o leitor de tela.
    expect(screen.getByRole('img', { name: /^% do faturamento por classe:/ })).toHaveAccessibleName(
      '% do faturamento por classe: Classe A (2 produtos) 88,37%; Classe B (1 produto) 11,63%; Classe C (0 produtos) 0,00%',
    );
    const nota = screen.getByTestId('nota-relatorio').textContent;
    expect(nota).toContain('Classe A: os produtos que fazem os primeiros 80% do faturamento; B: até 95%');
    expect(nota).toContain('o combo aparece pelos produtos de dentro dele');
    expect(nota).toContain(NOTA_BAIXA_INTERNA);
    expect(nota).toContain(
      'O produto devolvido sem venda no período fica com valor negativo, em C, fora do 100%',
    );
    expect(nota).toContain('1 produto com custo zero: o lucro dele sai cheio e o empurra para a classe A');
    expect(nota).toContain('1 produto com lucro zero ou negativo');
    // A consulta vai com a página e os padrões (faturamento, 80/95).
    await waitFor(() => expect(pedidos(chamadas)).toHaveLength(1));
    const p = pedidos(chamadas)[0]!.url.searchParams;
    expect(p.get('criterio')).toBe('faturamento');
    expect(p.get('corteA')).toBe('80');
    expect(p.get('corteB')).toBe('95');
    expect(p.get('pagina')).toBe('1');
  });

  it('sem vendas.ver_lucro: sem a coluna de lucro, sem a classe por lucro e sem o critério lucro', async () => {
    api(['relatorios.curva_abc']);
    renderizarComSessao(<CurvaAbc />, URL_GERADA);
    const tabela = await screen.findByRole('table', { name: TITULO });
    const cabecalho = [...tabela.querySelectorAll('thead th')].map((c) => c.textContent);
    for (const c of ['Lucro bruto', 'Classe por lucro']) expect(cabecalho).not.toContain(c);
    expect(cabecalho).toContain('Classe por quantidade');
    expect(cardsNaTela().map((c) => c[0])).not.toContain('Lucro bruto');
    await userEvent.click(campoDe('Critério'));
    expect(await screen.findByRole('option', { name: 'Quantidade', hidden: true })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'Lucro bruto', hidden: true })).toBeNull();
  });

  it('um link com o critério lucro, sem a permissão, vai à API com o faturamento', async () => {
    const { chamadas } = api(['relatorios.curva_abc']);
    renderizarComSessao(<CurvaAbc />, `${URL_GERADA}&criterio=lucro`);
    await screen.findByRole('table', { name: TITULO });
    expect(pedidos(chamadas).at(-1)!.url.searchParams.get('criterio')).toBe('faturamento');
  });

  it('o critério e os cortes da URL vão à consulta; a troca pelo formulário grava na URL', async () => {
    const usuario = userEvent.setup();
    const { chamadas } = api(TODAS);
    const { router } = renderizarComSessao(<CurvaAbc />, `${URL_GERADA}&criterio=lucro&corteA=50&corteB=85`);
    await screen.findByRole('table', { name: TITULO });
    let p = pedidos(chamadas).at(-1)!.url.searchParams;
    expect([p.get('criterio'), p.get('corteA'), p.get('corteB')]).toEqual(['lucro', '50', '85']);
    expect(screen.getByTestId('nota-relatorio').textContent).toContain(
      'os primeiros 50% do lucro bruto; B: até 85%',
    );
    await usuario.click(campoDe('Critério'));
    await usuario.click(await screen.findByRole('option', { name: 'Quantidade', hidden: true }));
    await usuario.clear(campoDe('Corte da classe A (%)'));
    await usuario.type(campoDe('Corte da classe A (%)'), '70');
    await usuario.click(screen.getByRole('button', { name: 'Filtrar' }));
    await waitFor(() =>
      expect(pedidos(chamadas).at(-1)!.url.searchParams.get('criterio')).toBe('quantidade'),
    );
    p = pedidos(chamadas).at(-1)!.url.searchParams;
    expect([p.get('corteA'), p.get('corteB')]).toEqual(['70', '85']);
    // E a URL da página (o link que o dono compartilha) com o critério e os cortes novos.
    const busca = new URLSearchParams(router.state.location.search);
    expect([busca.get('criterio'), busca.get('corteA'), busca.get('corteB')]).toEqual([
      'quantidade',
      '70',
      '85',
    ]);
  });

  it('na quantidade: o gráfico conta os produtos por classe, os cards sem % e a nota da curva por unidade', async () => {
    api(TODAS, {
      resumo: {
        classes: [
          { classe: 'A', produtos: 3, percentual: null },
          { classe: 'B', produtos: 1, percentual: null },
          { classe: 'C', produtos: 0, percentual: null },
        ],
        unidades: ['KG', 'UN'],
      },
    });
    renderizarComSessao(<CurvaAbc />, `${URL_GERADA}&criterio=quantidade`);
    await screen.findByRole('table', { name: TITULO });
    expect(screen.getByRole('img', { name: /^Produtos por classe/ })).toHaveAccessibleName(
      'Produtos por classe (quantidade): Classe A 3 produtos; Classe B 1 produto; Classe C 0 produtos',
    );
    expect(cardsNaTela().slice(0, 3)).toEqual([
      ['Classe A', '3 produtos'],
      ['Classe B', '1 produto'],
      ['Classe C', '0 produtos'],
    ]);
    expect(screen.getByTestId('nota-relatorio').textContent).toContain(
      'a curva é feita dentro de cada unidade (UN com UN, KG com KG)',
    );
    expect(screen.getByTestId('nota-relatorio').textContent).toContain('(KG, UN)');
  });

  it('a nota conta os sem custo e os sem classe', () => {
    const nota = notaCurvaAbc({
      criterio: 'lucro',
      corteA: 80,
      corteB: 95,
      resumo: { ...RESUMO, custoZero: 2, semCusto: 1, semClasse: 1, lucroNaoPositivo: 0 },
    });
    expect(nota).toContain('2 produtos com custo zero: o lucro deles sai cheio');
    expect(nota).toContain('1 produto tem item sem custo gravado, que fica fora do lucro');
    expect(nota).toContain('1 produto sem nenhum custo gravado: sem classe por lucro');
    expect(nota).not.toContain('lucro zero ou negativo (vendido');
  });

  it('vazio (sem gráfico) e o erro da API', async () => {
    api(TODAS, { itens: [], resumo: { produtos: 0 } });
    const { unmount } = renderizarComSessao(<CurvaAbc />, URL_GERADA);
    expect(await screen.findByText('Nenhum dado encontrado com os filtros informados.')).toBeInTheDocument();
    expect(screen.queryByTestId('grafico-barras')).toBeNull();
    unmount();
    vi.unstubAllGlobals();
    api(TODAS, { erro: true });
    renderizarComSessao(<CurvaAbc />, URL_GERADA);
    expect(await screen.findByText('Não foi possível gerar o relatório')).toBeInTheDocument();
  });

  it('Exportar chama a rota do relatório com os filtros (sem a página)', async () => {
    const usuario = userEvent.setup();
    const { chamadas } = api(TODAS);
    renderizarComSessao(<CurvaAbc />, `${URL_GERADA}&criterio=quantidade`);
    await screen.findByRole('table', { name: TITULO });
    await usuario.click(screen.getByRole('button', { name: 'Exportar' }));
    await usuario.click(await screen.findByRole('menuitem', { name: 'CSV' }));
    expect(await screen.findByTestId('exportacao-em-tarefa')).toHaveTextContent('60.000 linhas');
    const p = chamadas.find((c) => c.url.pathname === '/api/relatorios/curva-abc/exportar')!.url.searchParams;
    expect(p.get('formato')).toBe('csv');
    expect(p.get('criterio')).toBe('quantidade');
    expect(p.get('pagina')).toBeNull();
  });
});
