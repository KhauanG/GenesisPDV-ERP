import { MantineProvider } from '@mantine/core';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { GraficoBarras, marcosEixo, type BarraGrafico } from './Graficos';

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
