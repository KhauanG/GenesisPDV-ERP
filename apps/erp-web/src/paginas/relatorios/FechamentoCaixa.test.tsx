import type { LinhaFechamentoCaixa, RespostaFechamentoCaixa, ResumoFechamentoCaixa } from '@genesis/shared';
import { MantineProvider } from '@mantine/core';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderizarComSessao, rotasSessao, simularApi } from '../../teste/utilidades';
import { Diferenca } from '../vendas/comum';
import { FechamentoCaixa, notaFechamentoCaixa } from './FechamentoCaixa';

// Data fixa: o "hoje" do dia operacional dos padrões.
vi.mock('../vendas/comum', async (original) => ({
  ...(await original<typeof import('../vendas/comum')>()),
  diaOperacionalHoje: () => '2026-11-15',
}));

afterEach(() => vi.unstubAllGlobals());

const id = (n: number) => `0190a000-0000-7000-8000-0000000008${String(n).padStart(2, '0')}`;
const CENTRO = id(90);
const URL_GERADA = '/relatorios/fechamento-caixa?gerado=1&dataInicial=2026-11-14&dataFinal=2026-11-14';

const fechamento = (n: number, extra: Partial<LinhaFechamentoCaixa> = {}): LinhaFechamentoCaixa => ({
  sessaoId: id(n),
  fechamentoId: id(n + 40),
  lojaId: CENTRO,
  lojaCodigo: 1,
  lojaNome: 'Loja Centro',
  lojaTreino: false,
  lojaFuso: 'America/Sao_Paulo',
  numeroCaixa: 4,
  operadorNome: 'OPERADOR UM',
  fechadoPorNome: 'OPERADOR UM',
  diaOperacional: '2026-11-14',
  fechadoEm: '2026-11-14T15:00:00.000Z',
  tipo: 'fechamento',
  zeraCaixa: true,
  valorCalculado: '500.00',
  valorDigitado: '495.00',
  diferenca: '-5.00',
  diferencaFormas: null,
  recebimentosCrediarioDinheiro: '0.00',
  situacao: 'divergente',
  valorConferido: '495.00',
  ...extra,
});

const LINHAS: LinhaFechamentoCaixa[] = [
  fechamento(1),
  fechamento(2, {
    tipo: 'troca_turno',
    zeraCaixa: false,
    operadorNome: 'Operadora Caixa',
    fechadoPorNome: 'Operadora Caixa',
    valorCalculado: '300.00',
    valorDigitado: '302.00',
    diferenca: '2.00',
    situacao: 'conferida',
    valorConferido: '300.00',
  }),
  // Aberta pelo OPERADOR UM e fechada pela operadora: o "Fechado por" difere do Operador.
  fechamento(3, {
    fechadoPorNome: 'Operadora Caixa',
    valorCalculado: '150.00',
    valorDigitado: '150.00',
    diferenca: '0.00',
    diferencaFormas: '10.00',
    // F4-B25b: o crediário recebido em dinheiro na sessão (o termo do calculado).
    recebimentosCrediarioDinheiro: '40.00',
    situacao: 'fechada',
    valorConferido: null,
  }),
];

const RESUMO: ResumoFechamentoCaixa = {
  sessoes: 3,
  calculado: '950.00',
  digitado: '947.00',
  diferencaAbsoluta: '7.00',
  diferencaFormas: '17.00',
  saldo: '-3.00',
  recebimentosCrediarioDinheiro: '40.00',
};

interface Opcoes {
  itens?: LinhaFechamentoCaixa[];
  sessoesSemFechamento?: number;
  erro?: boolean;
}

function api(permissoes: string[], opcoes: Opcoes = {}) {
  const ver = permissoes.includes('fechamentos_caixa.ver');
  return simularApi(
    ...rotasSessao({
      permissoes,
      lojas: [{ id: CENTRO, codigo: 1, nome: 'Loja Centro', ativa: true, treino: false }],
    }),
    ({ url }) => {
      if (url.pathname === '/api/relatorios/fechamento-caixa/exportar')
        return { status: 202, corpo: { tarefaId: id(20), linhas: 60_000 } };
      if (url.pathname !== '/api/relatorios/fechamento-caixa') return undefined;
      if (opcoes.erro) return { status: 422, corpo: { mensagem: 'O período vai até 366 dias' } };
      const itens = (opcoes.itens ?? LINHAS).map((l) =>
        ver
          ? l
          : {
              ...l,
              valorCalculado: null,
              diferenca: null,
              diferencaFormas: null,
              recebimentosCrediarioDinheiro: null,
              valorConferido: null,
            },
      );
      return {
        corpo: {
          itens,
          total: itens.length,
          pagina: 1,
          tamanho: 50,
          resumo: ver
            ? { ...RESUMO, sessoes: itens.length }
            : {
                ...RESUMO,
                sessoes: itens.length,
                calculado: null,
                diferencaAbsoluta: null,
                diferencaFormas: null,
                saldo: null,
                recebimentosCrediarioDinheiro: null,
              },
          sessoesSemFechamento: opcoes.sessoesSemFechamento ?? 1,
          verEsperado: ver,
        } satisfies RespostaFechamentoCaixa,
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
  chamadas.filter((c) => c.url.pathname === '/api/relatorios/fechamento-caixa');
const campoDe = (rotulo: string) => screen.getAllByLabelText(rotulo).find((e) => e.tagName === 'INPUT')!;
const TODAS = ['relatorios.fechamento_caixa', 'relatorios.exportar', 'fechamentos_caixa.ver'];

describe('<FechamentoCaixa> (ERP 16.7; REL-B4)', () => {
  it('com fechamentos_caixa.ver: os quadros, as colunas do esperado, a linha de totais e o Abrir da sessão', async () => {
    api(TODAS);
    renderizarComSessao(<FechamentoCaixa />, URL_GERADA);
    const tabela = await screen.findByRole('table', { name: 'Fechamento de caixa' });
    const cabecalho = [...tabela.querySelectorAll('thead th')].map((c) => c.textContent);
    expect(cabecalho).toEqual([
      'Loja',
      'Caixa',
      'Operador',
      'Fechado por',
      'Data',
      'Fechado em',
      'Zera caixa',
      'Valor calculado',
      'Valor digitado',
      'Diferença',
      'Diferença entre formas',
      'Crediário em dinheiro',
      'Conferido',
      'Ações',
    ]);
    expect(cardsNaTela()).toEqual([
      ['Fechamentos', '3'],
      ['Total calculado', 'R$ 950,00'],
      ['Total digitado', 'R$ 947,00'],
      ['Soma das diferenças', 'R$ 7,00'],
      ['Diferença por forma', 'R$ 17,00'],
      ['Saldo líquido', 'R$ -3,00'],
    ]);
    const linhas = [...tabela.querySelectorAll('tbody tr')];
    // A falta sem o sinal, em vermelho; a sobra em azul; a troca de turno não zera o caixa.
    const falta = within(linhas[0] as HTMLElement).getByText('R$ 5,00');
    expect(falta).toHaveAttribute('title', 'Falta');
    expect(falta.textContent).not.toContain('-');
    const sobra = within(linhas[1] as HTMLElement).getByText('R$ 2,00');
    expect(sobra).toHaveAttribute('title', 'Sobra');
    expect(within(linhas[1] as HTMLElement).getByText('Não')).toBeInTheDocument();
    expect(within(linhas[1] as HTMLElement).getByText('Conferida')).toBeInTheDocument();
    expect(within(linhas[2] as HTMLElement).getByText('R$ 10,00')).toBeInTheDocument();
    expect(within(linhas[2] as HTMLElement).getByText('Não conferida')).toBeInTheDocument();
    // O Operador (quem abriu) e o "Fechado por" (quem fechou), cada um na sua coluna.
    const celulas = (i: number, coluna: string) =>
      linhas[i]!.querySelectorAll('td')[cabecalho.indexOf(coluna)]!.textContent;
    expect([celulas(2, 'Operador'), celulas(2, 'Fechado por')]).toEqual(['OPERADOR UM', 'Operadora Caixa']);
    expect([celulas(0, 'Operador'), celulas(0, 'Fechado por')]).toEqual(['OPERADOR UM', 'OPERADOR UM']);
    // F4-B25b: o crediário recebido em dinheiro na sessão, a parcela do calculado que não é venda.
    expect([celulas(0, 'Crediário em dinheiro'), celulas(2, 'Crediário em dinheiro')]).toEqual([
      'R$ 0,00',
      'R$ 40,00',
    ]);
    // O "Fechado em" na hora da loja: 15:00Z = 12:00 em Brasília.
    expect(within(linhas[0] as HTMLElement).getByText('14/11/2026 12:00')).toBeInTheDocument();
    expect(within(linhas[0] as HTMLElement).getByRole('link', { name: /Abrir a sessão/ })).toHaveAttribute(
      'href',
      `/financeiro/fechamentos-caixa/${id(1)}`,
    );
    const rodape = tabela.querySelector('tfoot tr')!;
    expect(rodape.textContent).toContain('Total (3 fechamentos)');
    expect(rodape.textContent).toContain('R$ 950,00');
    expect(rodape.textContent).toContain('R$ 947,00');
    // Sob a coluna Diferença, a soma das diferenças sem o sinal (5 + 2 + 0).
    expect(rodape.textContent).toContain('R$ 7,00');
    // E o crediário recebido em dinheiro somado (0 + 0 + 40).
    expect([...rodape.querySelectorAll('td, th')].map((c) => c.textContent)).toContain('R$ 40,00');
  });

  it('sem fechamentos_caixa.ver (fechamento cego): sem o calculado, as diferenças e o Abrir', async () => {
    api(['relatorios.fechamento_caixa']);
    renderizarComSessao(<FechamentoCaixa />, URL_GERADA);
    const tabela = await screen.findByRole('table', { name: 'Fechamento de caixa' });
    const cabecalho = [...tabela.querySelectorAll('thead th')].map((c) => c.textContent);
    for (const c of [
      'Valor calculado',
      'Diferença',
      'Diferença entre formas',
      'Crediário em dinheiro',
      'Ações',
    ])
      expect(cabecalho).not.toContain(c);
    expect(cabecalho).toContain('Valor digitado');
    expect(cabecalho).toContain('Conferido');
    expect(cardsNaTela()).toEqual([
      ['Fechamentos', '3'],
      ['Total digitado', 'R$ 947,00'],
    ]);
    expect(within(tabela).queryByRole('link')).toBeNull();
    expect(screen.getByTestId('nota-relatorio').textContent).toContain('Fechamento cego');
    // Sem a ordenação pelo esperado.
    await userEvent.setup().click(campoDe('Ordenado por'));
    expect(await screen.findByRole('option', { name: 'Valor digitado', hidden: true })).toBeInTheDocument();
    for (const c of ['Diferença', 'Valor calculado'])
      expect(screen.queryByRole('option', { name: c, hidden: true })).toBeNull();
  });

  it('sem fechamentos_caixa.ver, o link ordenado pela diferença consulta pela data (a API recusaria)', async () => {
    const { chamadas } = api(['relatorios.fechamento_caixa']);
    renderizarComSessao(<FechamentoCaixa />, `${URL_GERADA}&ordenar=diferenca:desc`);
    await screen.findByRole('table', { name: 'Fechamento de caixa' });
    expect(pedidos(chamadas).map((c) => c.url.searchParams.get('ordenar'))).not.toContain('diferenca:desc');
    expect(pedidos(chamadas).at(-1)!.url.searchParams.get('ordenar')).toBe('data:asc');
  });

  it('a nota com as sessões sem o fechamento do caixa (pelo resultado)', async () => {
    api(TODAS, { sessoesSemFechamento: 2 });
    renderizarComSessao(<FechamentoCaixa />, URL_GERADA);
    const nota = await screen.findByTestId('nota-relatorio');
    expect(nota.textContent).toContain(
      '2 sessões abertas ou fechadas pela nuvem sem o fechamento do caixa ficam fora',
    );
    expect(nota.textContent).toContain('em vermelho é falta');
    expect(notaFechamentoCaixa({ sessoesSemFechamento: 1, verEsperado: true })).toContain(
      '1 sessão aberta ou fechada pela nuvem',
    );
    expect(notaFechamentoCaixa({ sessoesSemFechamento: 0, verEsperado: true })).not.toContain(
      'sessão aberta',
    );
    // F3-B57: a venda do ERP fica fora (sem sessão).
    expect(notaFechamentoCaixa({ sessoesSemFechamento: 0, verEsperado: false })).toContain(
      'A venda feita no ERP fica fora (não tem sessão de caixa)',
    );
  });

  it('os filtros vão na URL e na consulta: período, loja de contexto, ordenação e a página', async () => {
    const usuario = userEvent.setup();
    const { chamadas } = api(TODAS);
    renderizarComSessao(<FechamentoCaixa />, '/relatorios/fechamento-caixa');
    expect(await screen.findByText('Escolha os filtros e clique em Filtrar.')).toBeInTheDocument();
    await usuario.click(await screen.findByRole('button', { name: 'Filtrar' }));
    await waitFor(() => expect(pedidos(chamadas)).toHaveLength(1));
    const p = pedidos(chamadas)[0]!.url.searchParams;
    expect(p.get('dataInicial')).toBe('2026-11-01');
    expect(p.get('dataFinal')).toBe('2026-11-15');
    expect(p.get('ordenar')).toBe('data:asc');
    expect(p.get('pagina')).toBe('1');
    expect(p.get('tamanho')).toBe('50');
    expect(p.get('situacao')).toBeNull();
  });

  it('a situação e a ordenação da URL vão à consulta', async () => {
    const { chamadas } = api(TODAS);
    renderizarComSessao(<FechamentoCaixa />, `${URL_GERADA}&situacao=divergente&ordenar=diferenca:desc`);
    await screen.findByRole('table', { name: 'Fechamento de caixa' });
    const p = pedidos(chamadas).at(-1)!.url.searchParams;
    expect(p.get('situacao')).toBe('divergente');
    expect(p.get('ordenar')).toBe('diferenca:desc');
  });

  it('vazio e erro da API', async () => {
    api(TODAS, { itens: [] });
    const { unmount } = renderizarComSessao(<FechamentoCaixa />, URL_GERADA);
    expect(await screen.findByText('Nenhum dado encontrado com os filtros informados.')).toBeInTheDocument();
    unmount();
    vi.unstubAllGlobals();
    api(TODAS, { erro: true });
    renderizarComSessao(<FechamentoCaixa />, URL_GERADA);
    expect(await screen.findByText('Não foi possível gerar o relatório')).toBeInTheDocument();
  });

  it('Exportar chama a rota do relatório com os filtros (sem a página)', async () => {
    const usuario = userEvent.setup();
    const { chamadas } = api(TODAS);
    renderizarComSessao(<FechamentoCaixa />, `${URL_GERADA}&situacao=conferida`);
    await screen.findByRole('table', { name: 'Fechamento de caixa' });
    await usuario.click(screen.getByRole('button', { name: 'Exportar' }));
    await usuario.click(await screen.findByRole('menuitem', { name: 'CSV' }));
    expect(await screen.findByTestId('exportacao-em-tarefa')).toHaveTextContent('60.000 linhas');
    const p = chamadas.find((c) => c.url.pathname === '/api/relatorios/fechamento-caixa/exportar')!.url
      .searchParams;
    expect(p.get('formato')).toBe('csv');
    expect(p.get('situacao')).toBe('conferida');
    expect(p.get('pagina')).toBeNull();
  });
});

describe('<Diferenca>', () => {
  /** O texto desenhado (sem o `<style>` que o MantineProvider põe no contêiner) e a dica (`title`), se houver. */
  const desenhar = (valor: string | null, absoluto?: boolean) => {
    const { container, unmount } = render(
      <MantineProvider>
        <div data-testid="diferenca">
          <Diferenca valor={valor} {...(absoluto === undefined ? {} : { absoluto })} />
        </div>
      </MantineProvider>,
    );
    const alvo = within(container).getByTestId('diferenca');
    const r = { texto: alvo.textContent, dica: alvo.querySelector('[title]')?.getAttribute('title') ?? null };
    unmount();
    return r;
  };

  it('sem absoluto, o valor com o sinal (o uso de antes não muda)', () => {
    expect(desenhar('-5.00')).toEqual({ texto: 'R$ -5,00', dica: null });
    expect(desenhar('2.00')).toEqual({ texto: 'R$ 2,00', dica: null });
    expect(desenhar(null)).toEqual({ texto: '—', dica: null });
  });

  it('com absoluto, o valor sem o sinal e a dica de falta ou sobra', () => {
    expect(desenhar('-5.00', true)).toEqual({ texto: 'R$ 5,00', dica: 'Falta' });
    expect(desenhar('2.00', true)).toEqual({ texto: 'R$ 2,00', dica: 'Sobra' });
    expect(desenhar('0.00', true)).toEqual({ texto: 'R$ 0,00', dica: null });
    expect(desenhar(null, true)).toEqual({ texto: '—', dica: null });
  });
});
