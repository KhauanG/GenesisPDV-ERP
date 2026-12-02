import { Box } from '@mantine/core';
import { formatarDecimal } from '../grade/decimal';

/**
 * Gráficos próprios dos relatórios (PR "Relatórios do dia a dia", REL-B6; README do ERP › decisão 103; padrão até a
 * confirmação do dono): SVG desenhado aqui, **sem biblioteca nova** — sai igual na tela, no PDF e na impressão, não
 * pesa para abrir e usa as cores do tema do Mantine (as variáveis CSS). A tabela com os números fica sempre embaixo, no
 * `<Relatorio>`: o gráfico é a leitura rápida, não a fonte do número.
 *
 * Os valores chegam em **texto decimal** (o da API) e só viram `number` para calcular a posição e o comprimento das
 * barras, nunca para somar. Cada barra tem o `<title>` (o valor ao passar o mouse) e o gráfico inteiro tem
 * `role="img"` com o `aria-label` do resumo (o título e cada barra com o valor), para o leitor de tela.
 */

/** Uma barra: o rótulo e o valor em texto decimal. */
export interface BarraGrafico {
  rotulo: string;
  valor: string;
}

/** O valor em reais (`R$ 1.234,56`), o padrão dos rótulos e do eixo. */
export const reaisGrafico = (v: string | number) => `R$ ${formatarDecimal(Number(v), 2)}`;

// As medidas no sistema do `viewBox` (o SVG escala na largura do contêiner).
const LARGURA = 640;
const ROTULO = 150;
const MARGEM_VALOR = 96;
const ALTURA_BARRA = 28;
const ESPACO = 8;
const TOPO = 4;
const EIXO = 24;
const MAXIMO_LETRAS_ROTULO = 22;

/**
 * Os marcos do eixo: de 4 a 6 valores "redondos" (passo 1, 2, 2,5 ou 5 vezes uma potência de 10) que cobrem o zero e
 * os valores; o domínio do desenho vai do primeiro ao último marco.
 */
export function marcosEixo(minimo: number, maximo: number): number[] {
  const min = Math.min(0, minimo);
  let max = Math.max(0, maximo);
  if (min === max) max = 1;
  const bruto = (max - min) / 4;
  const potencia = 10 ** Math.floor(Math.log10(bruto));
  const passo = [1, 2, 2.5, 5, 10].map((m) => m * potencia).find((p) => p >= bruto) ?? 10 * potencia;
  const marcos: number[] = [];
  // Arredonda cada marco a 10 casas: 0,1 + 0,2 não vira 0,30000000000000004.
  for (let v = Math.floor(min / passo) * passo; v <= Math.ceil(max / passo) * passo + passo / 2; v += passo)
    marcos.push(Number(v.toFixed(10)));
  return marcos;
}

/** O rótulo longo encurtado com "…" (o inteiro fica no `<title>` da barra). */
const encurtar = (texto: string) =>
  texto.length > MAXIMO_LETRAS_ROTULO ? `${texto.slice(0, MAXIMO_LETRAS_ROTULO - 1)}…` : texto;

/**
 * Barras **horizontais** de uma série, na ordem recebida (quem chama ordena; ex.: do maior para o menor), com o rótulo
 * à esquerda, o valor formatado depois de cada barra e o eixo embaixo. O valor negativo desenha a barra do zero para a
 * esquerda, em vermelho. Sem barras, não desenha nada (a tabela diz "Nenhum dado").
 */
export function GraficoBarras({
  titulo,
  barras,
  formatar = reaisGrafico,
}: {
  /** O título do gráfico (o começo do `aria-label`). */
  titulo: string;
  barras: BarraGrafico[];
  /** O formato do valor na barra e no eixo; padrão, em reais. */
  formatar?: (valor: string | number) => string;
}) {
  if (barras.length === 0) return null;
  const valores = barras.map((b) => Number(b.valor));
  const marcos = marcosEixo(Math.min(...valores), Math.max(...valores));
  const inicio = marcos[0]!;
  const fim = marcos[marcos.length - 1]!;
  const area = LARGURA - ROTULO - MARGEM_VALOR;
  const x = (v: number) => ROTULO + ((v - inicio) / (fim - inicio)) * area;
  const zero = x(0);
  const altura = TOPO + barras.length * (ALTURA_BARRA + ESPACO) + EIXO;
  const baseEixo = altura - EIXO;
  const resumo = `${titulo}: ${barras.map((b) => `${b.rotulo} ${formatar(b.valor)}`).join('; ')}`;

  return (
    <Box
      maw={760}
      data-testid="grafico-barras"
      style={{ printColorAdjust: 'exact', WebkitPrintColorAdjust: 'exact' }}
    >
      <svg
        role="img"
        aria-label={resumo}
        viewBox={`0 0 ${LARGURA} ${altura}`}
        width="100%"
        preserveAspectRatio="xMinYMin meet"
        style={{ display: 'block', fontFamily: 'inherit' }}
      >
        {/* As linhas de grade e os valores do eixo. */}
        {marcos.map((m) => (
          <g key={m} data-marco={m}>
            <line
              x1={x(m)}
              x2={x(m)}
              y1={TOPO}
              y2={baseEixo}
              stroke="var(--mantine-color-default-border)"
              strokeDasharray={m === 0 ? undefined : '3 3'}
            />
            <text
              x={x(m)}
              y={baseEixo + 16}
              textAnchor="middle"
              fontSize={11}
              fill="var(--mantine-color-dimmed)"
            >
              {formatar(m)}
            </text>
          </g>
        ))}
        {barras.map((b, i) => {
          const v = valores[i]!;
          const y = TOPO + i * (ALTURA_BARRA + ESPACO) + ESPACO / 2;
          const meio = y + ALTURA_BARRA / 2;
          const ponta = x(v);
          const negativa = v < 0;
          return (
            <g key={`${i}-${b.rotulo}`} data-testid="barra">
              <title>{`${b.rotulo}: ${formatar(b.valor)}`}</title>
              <text
                x={ROTULO - 8}
                y={meio}
                textAnchor="end"
                dominantBaseline="middle"
                fontSize={12}
                fill="var(--mantine-color-text)"
              >
                {encurtar(b.rotulo)}
              </text>
              <rect
                x={Math.min(zero, ponta)}
                y={y}
                width={Math.abs(ponta - zero)}
                height={ALTURA_BARRA}
                rx={2}
                fill={negativa ? 'var(--mantine-color-red-6)' : 'var(--mantine-primary-color-filled)'}
              />
              <text
                x={Math.max(zero, ponta) + 6}
                y={meio}
                dominantBaseline="middle"
                fontSize={12}
                fontWeight={600}
                fill="var(--mantine-color-text)"
              >
                {formatar(b.valor)}
              </text>
            </g>
          );
        })}
      </svg>
    </Box>
  );
}
