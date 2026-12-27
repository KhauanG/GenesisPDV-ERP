import type { LinhaEvolucaoVendas, RespostaEvolucaoVendas } from '@genesis/shared';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderizarComSessao, rotasSessao, simularApi } from '../../teste/utilidades';
import { EvolucaoVendas, notaEvolucaoVendas, paraApi } from './EvolucaoVendas';
import { NOTA_BAIXA_INTERNA } from './filtrosVendas';

// Data fixa: o "hoje" do dia operacional dos padrões (os anos e o mês).
vi.mock('../vendas/comum', async (original) => ({
  ...(await original<typeof import('../vendas/comum')>()),
  diaOperacionalHoje: () => '2026-11-16',
}));

afterEach(() => vi.unstubAllGlobals());

const id = (n: number) => `0190a000-0000-7000-8000-0000000011${String(n).padStart(2, '0')}`;
const CENTRO = id(90);
const URL_GERADA = '/relatorios/evolucao-vendas?gerado=1';
const TITULO = 'Evolução de vendas';

const linha = (chave: string, extra: Partial<LinhaEvolucaoVendas> = {}): LinhaEvolucaoVendas => {
  const l = {
    chave,
    rotulo: chave,
    diaSemanaAno1: null,
    diaSemanaAno2: null,
    totalAno1: '0.00' as string | null,
    totalAno2: '0.00' as string | null,
    variacao: null,
    ...extra,
  };
  // Sem troca (F3-B50A): o devolvido zero (nulo onde o período não existe) e o líquido igual ao total.
  return {
    devolvidoAno1: l.totalAno1 === null ? null : '0.00',
    devolvidoAno2: l.totalAno2 === null ? null : '0.00',
    liquidoAno1: l.totalAno1,
    liquidoAno2: l.totalAno2,
    ...l,
  };
};

/** A massa da API, novembro de 2025 × 2026 na Loja Centro, só os dias 10, 11 e 16 (por dia). */
const POR_DIA: LinhaEvolucaoVendas[] = [
  linha('10', {
    diaSemanaAno1: 1,
    diaSemanaAno2: 2,
    totalAno1: '70.00',
    totalAno2: '86.00',
    variacao: '22.86',
  }),
  linha('11', { diaSemanaAno1: 2, diaSemanaAno2: 3 }),
  // Uma troca de R$ 12,00 no dia 16/11/2026 (pelo dia da troca): o líquido é 50.
  linha('16', {
    diaSemanaAno1: 7,
    diaSemanaAno2: 1,
    totalAno2: '62.00',
    devolvidoAno2: '12.00',
    liquidoAno2: '50.00',
  }),
];

/** Por mês, 2025 × 2026: fevereiro e novembro. */
const POR_MES: LinhaEvolucaoVendas[] = [
  linha('02', { rotulo: 'fev' }),
  linha('11', { rotulo: 'nov', totalAno1: '70.00', totalAno2: '148.00', variacao: '111.43' }),
];

/** O 29/02 no ano inteiro de 2024 × 2025: a linha não existe no Ano 2. */
const BISSEXTO = linha('02-29', {
  rotulo: '29/02',
  diaSemanaAno1: 4,
  totalAno1: '5.00',
  totalAno2: null,
});

function api(
  permissoes: string[],
  opcoes: { itens?: LinhaEvolucaoVendas[]; horaCorte?: string; erro?: boolean } = {},
) {
  return simularApi(
    ...rotasSessao({
      permissoes,
      lojas: [{ id: CENTRO, codigo: 1, nome: 'Loja Centro', ativa: true, treino: false }],
    }),
    ({ url }) => {
      if (url.pathname === '/api/relatorios/evolucao-vendas/exportar')
        return { status: 202, corpo: { tarefaId: id(20), linhas: 60_000 } };
      if (url.pathname !== '/api/relatorios/evolucao-vendas') return undefined;
      if (opcoes.erro) return { status: 422, corpo: { mensagem: 'Ano 1 a partir de 2000' } };
      return {
        corpo: {
          itens: opcoes.itens ?? POR_DIA,
          totais: {
            totalAno1: '70.00',
            totalAno2: '148.00',
            variacao: '111.43',
            devolvidoAno1: '0.00',
            devolvidoAno2: '12.00',
            liquidoAno1: '70.00',
            liquidoAno2: '136.00',
          },
          horaCorte: opcoes.horaCorte ?? '05:00',
        } satisfies RespostaEvolucaoVendas,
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
  chamadas.filter((c) => c.url.pathname === '/api/relatorios/evolucao-vendas');
const tabelaNaTela = (tabela: HTMLElement) => ({
  cabecalho: [...tabela.querySelectorAll('thead th')].map((c) => c.textContent),
  linhas: [...tabela.querySelectorAll('tbody tr')].map((tr) =>
    [...tr.querySelectorAll('td')].map((td) => td.textContent),
  ),
  totais: [...tabela.querySelectorAll('tfoot th')].map((c) => c.textContent),
});
const TODAS = ['relatorios.evolucao_vendas', 'relatorios.exportar'];

describe('<EvolucaoVendas> (ERP 16.10; REL-B7)', () => {
  it('por dia: a tabela com o dia da semana, os totais de cada ano e a variação; os cards; o gráfico em linhas', async () => {
    api(TODAS);
    renderizarComSessao(<EvolucaoVendas />, URL_GERADA);
    const tabela = await screen.findByRole('table', { name: TITULO });
    expect(tabelaNaTela(tabela)).toEqual({
      cabecalho: [
        'Dia',
        'Dia da semana',
        'Total 2025',
        'Total 2026',
        'Variação %',
        'Devolvido 2025',
        'Devolvido 2026',
        'Líquido 2025',
        'Líquido 2026',
      ],
      linhas: [
        ['10', 'seg / ter', 'R$ 70,00', 'R$ 86,00', '22,86%', 'R$ 0,00', 'R$ 0,00', 'R$ 70,00', 'R$ 86,00'],
        ['11', 'ter / qua', 'R$ 0,00', 'R$ 0,00', '—', 'R$ 0,00', 'R$ 0,00', 'R$ 0,00', 'R$ 0,00'],
        ['16', 'dom / seg', 'R$ 0,00', 'R$ 62,00', '—', 'R$ 0,00', 'R$ 12,00', 'R$ 0,00', 'R$ 50,00'],
      ],
      totais: [
        'Total',
        '',
        'R$ 70,00',
        'R$ 148,00',
        '111,43%',
        'R$ 0,00',
        'R$ 12,00',
        'R$ 70,00',
        'R$ 136,00',
      ],
    });
    expect(cardsNaTela()).toEqual([
      ['Total 2025', 'R$ 70,00'],
      ['Total 2026', 'R$ 148,00'],
      ['Variação', '111,43%'],
      ['Devolvido 2025', 'R$ 0,00'],
      ['Devolvido 2026', 'R$ 12,00'],
      ['Líquido 2025', 'R$ 70,00'],
      ['Líquido 2026', 'R$ 136,00'],
    ]);
    // O gráfico: duas séries em linhas (um ponto por dia em cada), com a legenda dos anos.
    const grafico = screen.getByTestId('grafico-series');
    expect(screen.getByRole('img', { name: /^Evolução de vendas \(2025 × 2026\):/ })).toHaveAccessibleName(
      'Evolução de vendas (2025 × 2026): 10 R$ 70,00 / R$ 86,00; 11 R$ 0,00 / R$ 0,00; 16 R$ 0,00 / R$ 62,00',
    );
    expect(within(grafico).getAllByTestId('serie')).toHaveLength(2);
    expect(within(grafico).getAllByTestId('ponto')).toHaveLength(6);
    expect(within(grafico).queryByTestId('coluna')).toBeNull();
    expect(
      [...within(grafico).getByTestId('legenda').querySelectorAll('text')].map((t) => t.textContent),
    ).toEqual(['2025', '2026']);
    expect(screen.getByTestId('nota-relatorio').textContent).toContain('dia operacional');
    // Sem paginação: até 366 linhas, inteiras.
    expect(screen.queryByLabelText('Linhas por página')).toBeNull();
  });

  it('por mês, com os anos da URL: sem o dia da semana, o gráfico em colunas lado a lado', async () => {
    api(TODAS, { itens: POR_MES });
    renderizarComSessao(<EvolucaoVendas />, `${URL_GERADA}&tipo=mes&ano1=2024&ano2=2025&mes=ano`);
    const tabela = await screen.findByRole('table', { name: TITULO });
    expect(tabelaNaTela(tabela).cabecalho.slice(0, 4)).toEqual([
      'Mês',
      'Total 2024',
      'Total 2025',
      'Variação %',
    ]);
    expect(tabelaNaTela(tabela).linhas[1]!.slice(0, 4)).toEqual(['nov', 'R$ 70,00', 'R$ 148,00', '111,43%']);
    expect(cardsNaTela()[0]).toEqual(['Total 2024', 'R$ 70,00']);
    const grafico = screen.getByTestId('grafico-series');
    // 4 colunas (2 meses × 2 anos), mesmo as de zero; nenhuma linha.
    expect(within(grafico).getAllByTestId('coluna')).toHaveLength(4);
    expect(within(grafico).queryByTestId('serie')).toBeNull();
  });

  it('o 29/02 do ano não bissexto: "—" no total, no dia da semana e na variação (o gráfico sem o ponto)', async () => {
    api(TODAS, { itens: [BISSEXTO] });
    renderizarComSessao(<EvolucaoVendas />, `${URL_GERADA}&ano1=2024&ano2=2025&mes=ano`);
    const tabela = await screen.findByRole('table', { name: TITULO });
    expect(tabelaNaTela(tabela).linhas).toEqual([
      ['29/02', 'qui / —', 'R$ 5,00', '—', '—', 'R$ 0,00', '—', 'R$ 5,00', '—'],
    ]);
    expect(within(screen.getByTestId('grafico-series')).getAllByTestId('ponto')).toHaveLength(1);
  });

  it('por hora: a nota com a hora de corte em vigor', async () => {
    api(TODAS, { itens: [linha('06', { rotulo: '06h' })], horaCorte: '06:00' });
    renderizarComSessao(<EvolucaoVendas />, `${URL_GERADA}&tipo=hora`);
    const tabela = await screen.findByRole('table', { name: TITULO });
    expect(tabelaNaTela(tabela).cabecalho[0]).toBe('Hora');
    expect(screen.getByTestId('nota-relatorio').textContent).toContain('(06:00)');
    expect(within(screen.getByTestId('grafico-series')).getAllByTestId('coluna')).toHaveLength(2);
  });

  it('os filtros padrão na URL e na consulta: o ano anterior × o atual, o mês atual, por dia, sem página', async () => {
    const usuario = userEvent.setup();
    const { chamadas } = api(TODAS);
    renderizarComSessao(<EvolucaoVendas />, '/relatorios/evolucao-vendas');
    expect(await screen.findByText('Escolha os filtros e clique em Filtrar.')).toBeInTheDocument();
    await usuario.click(await screen.findByRole('button', { name: 'Filtrar' }));
    await waitFor(() => expect(pedidos(chamadas)).toHaveLength(1));
    const p = pedidos(chamadas)[0]!.url.searchParams;
    expect(p.get('ano1')).toBe('2025');
    expect(p.get('ano2')).toBe('2026');
    expect(p.get('mes')).toBe('11');
    expect(p.get('tipo')).toBe('dia');
    expect(p.get('dataInicial')).toBeNull();
    expect(p.get('pagina')).toBeNull();
    expect(p.get('tamanho')).toBeNull();
  });

  it('o "Ano inteiro" vai à API sem o mês; os anos, o tipo, as lojas e o caixa da URL vão à consulta', async () => {
    const { chamadas } = api(TODAS);
    renderizarComSessao(
      <EvolucaoVendas />,
      `${URL_GERADA}&ano1=2024&ano2=2026&mes=ano&tipo=semana&lojaIds=${CENTRO}&numeroCaixa=2`,
    );
    await screen.findByRole('table', { name: TITULO });
    const p = pedidos(chamadas).at(-1)!.url.searchParams;
    expect(p.get('mes')).toBeNull();
    expect(p.get('ano1')).toBe('2024');
    expect(p.get('ano2')).toBe('2026');
    expect(p.get('tipo')).toBe('semana');
    expect(p.get('lojaIds')).toBe(CENTRO);
    expect(p.get('numeroCaixa')).toBe('2');
    expect(paraApi({ mes: 'ano', ano1: '2025' })).toEqual({ ano1: '2025' });
    expect(paraApi({ mes: '3', ano1: '2025' })).toEqual({ mes: '3', ano1: '2025' });
  });

  it('o erro da API', async () => {
    api(TODAS, { erro: true });
    renderizarComSessao(<EvolucaoVendas />, URL_GERADA);
    expect(await screen.findByText('Não foi possível gerar o relatório')).toBeInTheDocument();
  });

  it('Exportar chama a rota do relatório com os filtros (o "Ano inteiro" sem o mês)', async () => {
    const usuario = userEvent.setup();
    const { chamadas } = api(TODAS);
    renderizarComSessao(<EvolucaoVendas />, `${URL_GERADA}&lojaIds=${CENTRO}&mes=ano`);
    await screen.findByRole('table', { name: TITULO });
    await usuario.click(screen.getByRole('button', { name: 'Exportar' }));
    await usuario.click(await screen.findByRole('menuitem', { name: 'CSV' }));
    expect(await screen.findByTestId('exportacao-em-tarefa')).toHaveTextContent('60.000 linhas');
    const p = chamadas.find((c) => c.url.pathname === '/api/relatorios/evolucao-vendas/exportar')!.url
      .searchParams;
    expect(p.get('formato')).toBe('csv');
    expect(p.get('lojaIds')).toBe(CENTRO);
    expect(p.get('ano1')).toBe('2025');
    expect(p.get('mes')).toBeNull();
  });

  it('sem relatorios.exportar: sem o botão Exportar (a casca esconde)', async () => {
    api(['relatorios.evolucao_vendas']);
    renderizarComSessao(<EvolucaoVendas />, URL_GERADA);
    await screen.findByRole('table', { name: TITULO });
    expect(screen.queryByRole('button', { name: 'Exportar' })).toBeNull();
  });

  it('a nota de cada tipo', () => {
    expect(notaEvolucaoVendas('semana', '05:00')).toContain('segunda a domingo');
    // No ano inteiro, o total por semana pode diferir do ano; com o mês, nenhum dia dele fica fora.
    expect(notaEvolucaoVendas('semana', '05:00')).toContain('diferente do total do ano');
    expect(notaEvolucaoVendas('semana', '05:00')).toContain('nenhum dia do mês fica fora');
    expect(notaEvolucaoVendas('mes', '05:00')).toContain('Por mês');
    // F3-B52b: a baixa interna fica fora em todos os tipos.
    expect(notaEvolucaoVendas('dia', '05:00')).toContain(NOTA_BAIXA_INTERNA);
    expect(notaEvolucaoVendas('hora', '07:00')).toContain('(07:00)');
  });
});
