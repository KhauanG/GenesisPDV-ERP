import { MantineProvider } from '@mantine/core';
import { cleanup, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import {
  CORES_SERIES,
  GraficoBarras,
  GraficoSeries,
  marcosEixo,
  type BarraGrafico,
  type SerieGrafico,
} from './Graficos';

const desenhar = (barras: BarraGrafico[], titulo = 'Total por forma de pagamento') =>
  render(
    <MantineProvider>
      <GraficoBarras titulo={titulo} barras={barras} />
    </MantineProvider>,
  );

/** As barras desenhadas: o `<title>`, o rótulo, o valor e o retângulo de cada uma. */
const barrasNaTela = () =>
  screen.getAllByTestId('barra').map((g) => {
    const [rotulo, valor] = [...g.querySelectorAll('text')].map((t) => t.textContent);
    const r = g.querySelector('rect')!;
    return {
      titulo: g.querySelector('title')!.textContent,
      rotulo,
      valor,
      x: Number(r.getAttribute('x')),
      largura: Number(r.getAttribute('width')),
      cor: r.getAttribute('fill'),
    };
  });

describe('marcosEixo', () => {
  it('valores redondos do zero até cobrir o maior (passo 1, 2, 2,5 ou 5 × 10ⁿ)', () => {
    expect(marcosEixo(16, 50)).toEqual([0, 20, 40, 60]);
    expect(marcosEixo(0.03, 0.06)).toEqual([0, 0.02, 0.04, 0.06]);
    expect(marcosEixo(100, 1000)).toEqual([0, 250, 500, 750, 1000]);
  });

  it('com o negativo, o domínio cobre o zero dos dois lados; tudo zero não divide por zero', () => {
    expect(marcosEixo(-20, 50)).toEqual([-20, 0, 20, 40, 60]);
    expect(marcosEixo(-30, -10)).toEqual([-30, -20, -10, 0]);
    expect(marcosEixo(0, 0)).toEqual([0, 0.25, 0.5, 0.75, 1]);
  });
});

describe('<GraficoBarras> (REL-B6)', () => {
  it('sem barras, não desenha nada (a tabela diz "Nenhum dado")', () => {
    desenhar([]);
    expect(screen.queryByRole('img')).toBeNull();
    expect(screen.queryByTestId('grafico-barras')).toBeNull();
  });

  it('uma barra: o rótulo, o valor em reais, o `<title>` e o `aria-label` com o resumo', () => {
    desenhar([{ rotulo: 'PIX', valor: '50.00' }]);
    expect(screen.getByRole('img')).toHaveAttribute(
      'aria-label',
      'Total por forma de pagamento: PIX R$ 50,00',
    );
    expect(barrasNaTela()).toEqual([
      expect.objectContaining({ titulo: 'PIX: R$ 50,00', rotulo: 'PIX', valor: 'R$ 50,00' }),
    ]);
  });

  it('várias barras na ordem recebida, o comprimento proporcional ao valor e o eixo em reais', () => {
    desenhar([
      { rotulo: 'PIX', valor: '50.00' },
      { rotulo: 'Dinheiro', valor: '20.00' },
      { rotulo: 'Cartão de débito', valor: '16.00' },
    ]);
    expect(screen.getByRole('img')).toHaveAttribute(
      'aria-label',
      'Total por forma de pagamento: PIX R$ 50,00; Dinheiro R$ 20,00; Cartão de débito R$ 16,00',
    );
    const barras = barrasNaTela();
    expect(barras.map((b) => b.rotulo)).toEqual(['PIX', 'Dinheiro', 'Cartão de débito']);
    // Todas começam no zero; 50 ÷ 20 = 2,5 vezes o comprimento.
    expect(new Set(barras.map((b) => b.x)).size).toBe(1);
    expect(barras[0]!.largura / barras[1]!.largura).toBeCloseTo(2.5, 6);
    expect(barras[1]!.largura / barras[2]!.largura).toBeCloseTo(20 / 16, 6);
    expect(barras.every((b) => b.cor === 'var(--mantine-primary-color-filled)')).toBe(true);
    // O eixo: 0, 20, 40 e 60 em reais.
    const eixo = [...document.querySelectorAll('[data-marco] text')].map((t) => t.textContent);
    expect(eixo).toEqual(['R$ 0,00', 'R$ 20,00', 'R$ 40,00', 'R$ 60,00']);
  });

  it('o valor negativo: a barra começa no zero e vai para a esquerda, em vermelho', () => {
    desenhar([
      { rotulo: 'Positiva', valor: '40.00' },
      { rotulo: 'Negativa', valor: '-20.00' },
    ]);
    const [positiva, negativa] = barrasNaTela();
    const zero = Number(document.querySelector('[data-marco="0"] line')!.getAttribute('x1'));
    expect(positiva!.x).toBeCloseTo(zero, 6);
    expect(negativa!.x + negativa!.largura).toBeCloseTo(zero, 6);
    expect(negativa!.largura / positiva!.largura).toBeCloseTo(0.5, 6);
    expect(negativa!.cor).toBe('var(--mantine-color-red-6)');
    expect(negativa!.valor).toBe('R$ -20,00');
  });

  it('a barra de valor zero tem comprimento zero; o rótulo longo encurta e fica inteiro no `<title>`', () => {
    desenhar([
      { rotulo: 'Vale-refeição da maquininha nova', valor: '0.00' },
      { rotulo: 'PIX', valor: '1.00' },
    ]);
    const [longa] = barrasNaTela();
    expect(longa!.largura).toBe(0);
    expect(longa!.rotulo).toBe('Vale-refeição da maqu…');
    expect(longa!.titulo).toBe('Vale-refeição da maquininha nova: R$ 0,00');
  });
});

const desenharSeries = (
  categorias: string[],
  series: SerieGrafico[],
  modo: 'linhas' | 'colunas',
  titulo = 'Evolução de vendas',
) =>
  render(
    <MantineProvider>
      <GraficoSeries titulo={titulo} categorias={categorias} series={series} modo={modo} />
    </MantineProvider>,
  );

const numerico = (el: Element, atributo: string) => Number(el.getAttribute(atributo));

describe('<GraficoSeries> (REL-B7)', () => {
  const anos = (a: Array<string | null>, b: Array<string | null>): SerieGrafico[] => [
    { nome: '2025', valores: a },
    { nome: '2026', valores: b },
  ];

  it('sem categorias, não desenha nada', () => {
    desenharSeries([], anos([], []), 'linhas');
    expect(screen.queryByRole('img')).toBeNull();
    expect(screen.queryByTestId('grafico-series')).toBeNull();
  });

  it('as duas séries em colunas lado a lado, com a legenda, o `<title>` e o `aria-label` de cada categoria', () => {
    desenharSeries(['nov', 'dez'], anos(['70.00', '0.00'], ['148.00', null]), 'colunas');
    expect(screen.getByRole('img')).toHaveAttribute(
      'aria-label',
      'Evolução de vendas (2025 × 2026): nov R$ 70,00 / R$ 148,00; dez R$ 0,00 / —',
    );
    const legenda = screen.getByTestId('legenda');
    expect([...legenda.querySelectorAll('text')].map((t) => t.textContent)).toEqual(['2025', '2026']);
    expect([...legenda.querySelectorAll('rect')].map((r) => r.getAttribute('fill'))).toEqual([
      ...CORES_SERIES,
    ]);
    // O nulo não desenha: 3 colunas (nov 2025, dez 2025 com zero, nov 2026).
    const colunas = screen.getAllByTestId('coluna');
    expect(colunas.map((c) => c.querySelector('title')!.textContent)).toEqual([
      'nov · 2025: R$ 70,00',
      'dez · 2025: R$ 0,00',
      'nov · 2026: R$ 148,00',
    ]);
    const [nov25, dez25, nov26] = colunas;
    // Lado a lado na mesma categoria: a de 2026 começa onde a de 2025 termina.
    expect(numerico(nov26!, 'x')).toBeCloseTo(numerico(nov25!, 'x') + numerico(nov25!, 'width'), 6);
    expect(numerico(nov26!, 'height') / numerico(nov25!, 'height')).toBeCloseTo(148 / 70, 6);
    expect(numerico(dez25!, 'height')).toBe(0);
    expect(nov25!.getAttribute('fill')).toBe(CORES_SERIES[0]);
    expect(nov26!.getAttribute('fill')).toBe(CORES_SERIES[1]);
    // O eixo dos valores em reais, do zero até cobrir o maior.
    const eixo = [...document.querySelectorAll('[data-marco] text')].map((t) => t.textContent);
    expect(eixo[0]).toBe('R$ 0,00');
    expect(eixo.at(-1)).toBe('R$ 150,00');
    expect(screen.getAllByTestId('categoria').map((t) => t.textContent)).toEqual(['nov', 'dez']);
  });

  it('em linhas: um ponto por valor, e o nulo interrompe a linha (dois trechos)', () => {
    desenharSeries(
      ['27', '28', '29', '30'],
      anos(['10.00', '20.00', null, '40.00'], ['5.00', '5.00', '5.00', '5.00']),
      'linhas',
    );
    const [primeira, segunda] = screen.getAllByTestId('serie');
    expect(primeira!.querySelectorAll('[data-testid="trecho"]')).toHaveLength(2);
    expect(primeira!.querySelectorAll('[data-testid="ponto"]')).toHaveLength(3);
    expect(segunda!.querySelectorAll('[data-testid="trecho"]')).toHaveLength(1);
    expect(segunda!.querySelectorAll('[data-testid="ponto"]')).toHaveLength(4);
    const pontos = [...primeira!.querySelectorAll('circle')];
    expect(pontos.map((p) => p.querySelector('title')!.textContent)).toEqual([
      '27 · 2025: R$ 10,00',
      '28 · 2025: R$ 20,00',
      '30 · 2025: R$ 40,00',
    ]);
    // O ponto maior fica mais alto (o y do SVG cresce para baixo).
    expect(numerico(pontos[2]!, 'cy')).toBeLessThan(numerico(pontos[0]!, 'cy'));
    expect(screen.getByRole('img').getAttribute('aria-label')).toContain('29 — / R$ 5,00');
  });

  it('muitas categorias: até 12 rótulos no eixo e o `aria-label` só com o resumo', () => {
    const categorias = Array.from({ length: 366 }, (_, i) => `d${i + 1}`);
    const valores = categorias.map(() => '1.00');
    desenharSeries(categorias, anos(valores, valores), 'linhas');
    expect(screen.getAllByTestId('categoria').length).toBeLessThanOrEqual(12);
    expect(screen.getByRole('img')).toHaveAttribute(
      'aria-label',
      'Evolução de vendas (2025 × 2026), 366 pontos de d1 a d366',
    );
    expect(screen.getAllByTestId('ponto')).toHaveLength(732);
  });

  it('o valor negativo desce do zero; tudo nulo desenha só o eixo', () => {
    desenharSeries(['a', 'b'], anos(['-20.00', '40.00'], [null, null]), 'colunas');
    const [negativa, positiva] = screen.getAllByTestId('coluna');
    const zero = numerico(document.querySelector('[data-marco="0"] line')!, 'y1');
    expect(numerico(negativa!, 'y')).toBeCloseTo(zero, 6);
    expect(numerico(positiva!, 'y') + numerico(positiva!, 'height')).toBeCloseTo(zero, 6);
    expect(numerico(negativa!, 'height') / numerico(positiva!, 'height')).toBeCloseTo(0.5, 6);
    cleanup();
    // Tudo nulo (os dois anos sem a linha): sem coluna nem ponto, só o eixo com o marco do zero, sem nenhum NaN.
    desenharSeries(['a', 'b'], anos([null, null], [null, null]), 'colunas');
    expect(screen.queryAllByTestId('coluna')).toHaveLength(0);
    expect(document.querySelector('[data-marco="0"]')).not.toBeNull();
    expect(document.querySelector('svg')!.outerHTML).not.toContain('NaN');
    cleanup();
    desenharSeries(['a', 'b'], anos([null, null], [null, null]), 'linhas');
    expect(screen.queryAllByTestId('ponto')).toHaveLength(0);
    expect(document.querySelector('[data-marco="0"]')).not.toBeNull();
    expect(document.querySelector('svg')!.outerHTML).not.toContain('NaN');
  });
});
