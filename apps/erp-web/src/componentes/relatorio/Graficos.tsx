import { Box } from '@mantine/core';
import { formatarDecimal } from '../grade/decimal';

/**
 * Gráficos próprios dos relatórios (PR "Relatórios do dia a dia": o `GraficoBarras` no REL-B6, README do ERP ›
 * decisão 103; o `GraficoSeries` no REL-B7, decisão 104; padrão até a confirmação do dono): SVG desenhado aqui,
 * **sem biblioteca nova** — sai igual na tela, no PDF e na impressão, não pesa para abrir e usa as cores do tema do
 * Mantine (as variáveis CSS). A tabela com os números fica sempre embaixo, no `<Relatorio>`: o gráfico é a leitura
 * rápida, não a fonte do número.
 *
 * Os valores chegam em **texto decimal** (o da API) e só viram `number` para calcular a posição e o comprimento das
 * barras e dos pontos, nunca para somar. Cada barra (e cada ponto) tem o `<title>` (o valor ao passar o mouse) e o
 * gráfico inteiro tem `role="img"` com o `aria-label` do resumo, para o leitor de tela.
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

/** Uma série do `GraficoSeries`: o nome (na legenda) e um valor por categoria, em texto decimal (nulo = sem ponto). */
export interface SerieGrafico {
  nome: string;
  valores: Array<string | null>;
}

/** As cores das séries, na ordem (a 1ª é o ano anterior; a 2ª, o atual, na cor principal do tema). */
export const CORES_SERIES = ['var(--mantine-color-orange-6)', 'var(--mantine-primary-color-filled)'] as const;

// As medidas do `GraficoSeries` no sistema do `viewBox`.
const LARGURA_SERIES = 720;
const EIXO_Y = 84;
const MARGEM_DIREITA = 12;
const LEGENDA = 28;
const AREA_SERIES = 220;
const EIXO_X = 26;
/** No máximo tantos rótulos de categoria no eixo (os outros ficam só no `<title>` dos pontos e na tabela). */
const MAXIMO_ROTULOS_X = 12;
/** Até tantas categorias, o `aria-label` lista cada uma com os valores; acima, só o resumo. */
const MAXIMO_CATEGORIAS_RESUMO = 31;

/**
 * Duas (ou mais) séries por categoria, em **linhas** (a evolução contínua: por dia e por semana) ou em **colunas lado a
 * lado** (as categorias fechadas: por mês e por hora), com a legenda no topo, o eixo dos valores à esquerda (os marcos
 * "redondos" do `marcosEixo`, cobrindo o zero) e as categorias embaixo (até 12 rótulos; com mais categorias, um a cada
 * tantos). O valor **nulo** não desenha (a linha se interrompe; a coluna falta): é a categoria que não existe naquela
 * série (o 29/02 do ano não bissexto). O valor negativo desce do zero. Sem categorias, não desenha nada.
 */
export function GraficoSeries({
  titulo,
  categorias,
  series,
  modo,
  formatar = reaisGrafico,
}: {
  /** O título do gráfico (o começo do `aria-label`). */
  titulo: string;
  /** Os rótulos das categorias, na ordem (o eixo de baixo). */
  categorias: string[];
  /** As séries, cada uma com um valor por categoria (na mesma ordem). */
  series: SerieGrafico[];
  modo: 'linhas' | 'colunas';
  /** O formato do valor no eixo e no `<title>`; padrão, em reais. */
  formatar?: (valor: string | number) => string;
}) {
  if (categorias.length === 0 || series.length === 0) return null;
  const numeros = series.map((s) => s.valores.map((v) => (v === null ? null : Number(v))));
  const presentes = numeros.flat().filter((v): v is number => v !== null);
  const marcos = presentes.length
    ? marcosEixo(Math.min(...presentes), Math.max(...presentes))
    : marcosEixo(0, 0);
  const inicio = marcos[0]!;
  const fim = marcos[marcos.length - 1]!;
  const largura = LARGURA_SERIES - EIXO_Y - MARGEM_DIREITA;
  const passo = largura / categorias.length;
  const y = (v: number) => LEGENDA + ((fim - v) / (fim - inicio)) * AREA_SERIES;
  const cx = (i: number) => EIXO_Y + passo * (i + 0.5);
  const zero = y(0);
  const base = LEGENDA + AREA_SERIES;
  const altura = base + EIXO_X;
  const salto = Math.ceil(categorias.length / MAXIMO_ROTULOS_X);
  const cor = (j: number) => CORES_SERIES[j % CORES_SERIES.length]!;
  const valorTexto = (v: string | null) => (v === null ? '—' : formatar(v));
  const nomes = series.map((s) => s.nome).join(' × ');
  const resumo =
    categorias.length <= MAXIMO_CATEGORIAS_RESUMO
      ? `${titulo} (${nomes}): ${categorias
          .map((c, i) => `${c} ${series.map((s) => valorTexto(s.valores[i] ?? null)).join(' / ')}`)
          .join('; ')}`
      : `${titulo} (${nomes}), ${categorias.length} pontos de ${categorias[0]} a ${categorias.at(-1)}`;
  const tituloPonto = (i: number, j: number) =>
    `${categorias[i]} · ${series[j]!.nome}: ${valorTexto(series[j]!.valores[i] ?? null)}`;

  /** Os trechos da linha de uma série: as sequências de valores não nulos (o nulo interrompe a linha). */
  const trechos = (valores: Array<number | null>) => {
    const partes: string[] = [];
    let atual: string[] = [];
    valores.forEach((v, i) => {
      if (v === null) {
        if (atual.length) partes.push(atual.join(' '));
        atual = [];
        return;
      }
      atual.push(`${atual.length ? 'L' : 'M'}${cx(i).toFixed(2)} ${y(v).toFixed(2)}`);
    });
    if (atual.length) partes.push(atual.join(' '));
    return partes;
  };

  const grupo = passo * 0.8;
  const coluna = grupo / series.length;

  return (
    <Box
      maw={860}
      data-testid="grafico-series"
      style={{ printColorAdjust: 'exact', WebkitPrintColorAdjust: 'exact' }}
    >
      <svg
        role="img"
        aria-label={resumo}
        viewBox={`0 0 ${LARGURA_SERIES} ${altura}`}
        width="100%"
        preserveAspectRatio="xMinYMin meet"
        style={{ display: 'block', fontFamily: 'inherit' }}
      >
        {/* A legenda: um quadrado na cor de cada série e o nome. */}
        <g data-testid="legenda">
          {series.map((s, j) => (
            <g key={`${j}-${s.nome}`} data-serie={j}>
              <rect x={EIXO_Y + j * 110} y={6} width={12} height={12} rx={2} fill={cor(j)} />
              <text x={EIXO_Y + j * 110 + 18} y={16} fontSize={12} fill="var(--mantine-color-text)">
                {s.nome}
              </text>
            </g>
          ))}
        </g>
        {/* As linhas de grade e os valores do eixo. */}
        {marcos.map((m) => (
          <g key={m} data-marco={m}>
            <line
              x1={EIXO_Y}
              x2={LARGURA_SERIES - MARGEM_DIREITA}
              y1={y(m)}
              y2={y(m)}
              stroke="var(--mantine-color-default-border)"
              strokeDasharray={m === 0 ? undefined : '3 3'}
            />
            <text
              x={EIXO_Y - 6}
              y={y(m)}
              textAnchor="end"
              dominantBaseline="middle"
              fontSize={11}
              fill="var(--mantine-color-dimmed)"
            >
              {formatar(m)}
            </text>
          </g>
        ))}
        {/* As categorias embaixo: até 12 rótulos (um a cada `salto`). */}
        {categorias.map((c, i) =>
          i % salto === 0 ? (
            <text
              key={`${i}-${c}`}
              data-testid="categoria"
              x={cx(i)}
              y={base + 16}
              textAnchor="middle"
              fontSize={10}
              fill="var(--mantine-color-dimmed)"
            >
              {c}
            </text>
          ) : null,
        )}
        {modo === 'colunas'
          ? numeros.map((valores, j) =>
              valores.map((v, i) =>
                v === null ? null : (
                  <rect
                    key={`${j}-${i}`}
                    data-testid="coluna"
                    data-serie={j}
                    x={cx(i) - grupo / 2 + j * coluna}
                    y={Math.min(zero, y(v))}
                    width={coluna}
                    height={Math.abs(y(v) - zero)}
                    fill={cor(j)}
                  >
                    <title>{tituloPonto(i, j)}</title>
                  </rect>
                ),
              ),
            )
          : numeros.map((valores, j) => (
              <g key={j} data-testid="serie" data-serie={j}>
                {trechos(valores).map((d, k) => (
                  <path key={k} data-testid="trecho" d={d} fill="none" stroke={cor(j)} strokeWidth={2} />
                ))}
                {valores.map((v, i) =>
                  v === null ? null : (
                    <circle
                      key={i}
                      data-testid="ponto"
                      cx={cx(i)}
                      cy={y(v)}
                      r={categorias.length > MAXIMO_CATEGORIAS_RESUMO ? 1.5 : 3}
                      fill={cor(j)}
                    >
                      <title>{tituloPonto(i, j)}</title>
                    </circle>
                  ),
                )}
              </g>
            ))}
      </svg>
    </Box>
  );
}
