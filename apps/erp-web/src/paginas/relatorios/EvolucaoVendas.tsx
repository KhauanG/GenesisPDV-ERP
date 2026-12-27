import {
  DIAS_SEMANA_CURTOS,
  RELATORIO_EVOLUCAO_VENDAS,
  TIPOS_EVOLUCAO_VENDAS,
  type LinhaEvolucaoVendas,
  type RespostaEvolucaoVendas,
  type TipoEvolucaoVendas,
  type TotaisEvolucaoVendas,
} from '@genesis/shared';
import { Text } from '@mantine/core';
import { useMemo } from 'react';
import { useSearchParams } from 'react-router';
import { apiErp } from '../../api/clientes';
import { query } from '../../api/http';
import { formatarDecimal } from '../../componentes/grade/decimal';
import type { FiltroListagem } from '../../componentes/listagem/Listagem';
import { GraficoSeries } from '../../componentes/relatorio/Graficos';
import {
  exportarPelaApi,
  Relatorio,
  type ColunaRelatorio,
  type ConfigRelatorio,
  type ResultadoRelatorio,
} from '../../componentes/relatorio/Relatorio';
import { diaOperacionalHoje, reais } from '../vendas/comum';
import { NOTA_BAIXA_INTERNA, useFiltrosVendas } from './filtrosVendas';

export const ROTA_EVOLUCAO_VENDAS = '/relatorios/evolucao-vendas';

/**
 * O valor do filtro Mês para o "Ano inteiro": a API recebe o mês vazio (`paraApi`), mas o campo de seleção com padrão
 * não fica vazio, então a escolha tem um valor próprio (que vai na URL).
 */
export const ANO_INTEIRO = 'ano';

const MESES = [
  'Janeiro',
  'Fevereiro',
  'Março',
  'Abril',
  'Maio',
  'Junho',
  'Julho',
  'Agosto',
  'Setembro',
  'Outubro',
  'Novembro',
  'Dezembro',
];

const ROTULOS_TIPO: Record<TipoEvolucaoVendas, string> = {
  dia: 'Por dia',
  semana: 'Por semana',
  mes: 'Por mês',
  hora: 'Por hora',
};

/** O cabeçalho da coluna do período, pelo tipo. */
const COLUNA_PERIODO: Record<TipoEvolucaoVendas, string> = {
  dia: 'Dia',
  semana: 'Semana',
  mes: 'Mês',
  hora: 'Hora',
};

const tipoDe = (v: string | null): TipoEvolucaoVendas =>
  (TIPOS_EVOLUCAO_VENDAS as readonly string[]).includes(v ?? '') ? (v as TipoEvolucaoVendas) : 'dia';

/** Os filtros como a API espera: o "Ano inteiro" é o mês vazio. */
export function paraApi(params: Record<string, string>): Record<string, string> {
  const { mes, ...resto } = params;
  return mes && mes !== ANO_INTEIRO ? { ...resto, mes } : resto;
}

/** Percentual com 2 casas e o "%" (nulo = "—"). */
const pct = (v: string | null) => (v === null ? '—' : `${formatarDecimal(Number(v), 2)}%`);
/** O total de um ano na linha: "—" quando a linha não existe naquele ano (o 29/02 do ano não bissexto). */
const total = (v: string | null) => (v === null ? '—' : reais(v));
const diaSemana = (d: number | null) => (d === null ? '—' : (DIAS_SEMANA_CURTOS[d - 1] ?? '—'));

/** A variação com a cor: vermelho quando caiu, verde quando subiu. */
function Variacao({ valor }: { valor: string | null }) {
  if (valor === null || Number(valor) === 0) return <>{pct(valor)}</>;
  return (
    <Text span inherit c={Number(valor) < 0 ? 'red.7' : 'teal.7'}>
      {pct(valor)}
    </Text>
  );
}

/**
 * A nota sobre os números (ERP 16.10): o que entra, a variação, o "—" e a regra do tipo (o dia operacional, a semana
 * ISO inteira, a hora no fuso da loja a partir do corte).
 */
export function notaEvolucaoVendas(tipo: TipoEvolucaoVendas, horaCorte: string): string {
  const base =
    'O total das vendas finalizadas (as canceladas ficam fora), somando as lojas escolhidas. A variação é (Ano 2 − ' +
    'Ano 1) ÷ Ano 1 e fica "—" quando o Ano 1 não tem venda; o "—" no total é o período que não existe naquele ano ' +
    '(o 29/02 do ano não bissexto, a semana 53, a semana que não toca o mês). As trocas entram no "Devolvido" do ' +
    'período da troca (pelo dia operacional dela, não o da venda), e o "Líquido" é o total menos o devolvido; a ' +
    `variação é a do total. ${NOTA_BAIXA_INTERNA}`;
  switch (tipo) {
    case 'dia':
      return `${base} Por dia, pelo dia operacional: a venda depois da meia-noite e antes do corte conta no dia anterior.`;
    case 'semana':
      return (
        `${base} Por semana, a semana inteira de segunda a domingo, pelo dia operacional, com o número oficial da ` +
        'semana no ano (a semana ISO: a semana 1 é a que tem o 04/01). No ano inteiro, os primeiros dias de janeiro ' +
        'podem ficar na última semana do ano anterior e os últimos de dezembro na semana 1 do seguinte, então o total ' +
        'pode ser diferente do total do ano por dia ou por mês. Com um mês escolhido, entram todas as semanas que ' +
        'tocam o mês, inteiras: nenhum dia do mês fica fora, as semanas das pontas trazem dias do mês vizinho, e o ' +
        'total pode passar do total do mês; a semana da virada do ano entra na ponta com o número dela (em dezembro, ' +
        '"01/53" é a semana 1 do ano seguinte de um ano contra a 53 do outro).'
      );
    case 'mes':
      return `${base} Por mês, pelo dia operacional.`;
    case 'hora':
      return (
        `${base} Por hora, a hora da venda no fuso de cada loja, a partir da hora de corte do dia operacional ` +
        `(${horaCorte}); o período (o mês ou o ano) é pelo dia operacional, então a venda das 02:30 vem depois da 23h.`
      );
  }
}

/** Os cards do período inteiro: o total de cada ano e a variação; o devolvido e o líquido de cada ano (F3-B50A). */
function cards(t: TotaisEvolucaoVendas, ano1: string, ano2: string) {
  return [
    { rotulo: `Total ${ano1}`, valor: reais(t.totalAno1) },
    { rotulo: `Total ${ano2}`, valor: reais(t.totalAno2) },
    { rotulo: 'Variação', valor: pct(t.variacao) },
    { rotulo: `Devolvido ${ano1}`, valor: reais(t.devolvidoAno1) },
    { rotulo: `Devolvido ${ano2}`, valor: reais(t.devolvidoAno2) },
    { rotulo: `Líquido ${ano1}`, valor: reais(t.liquidoAno1) },
    { rotulo: `Líquido ${ano2}`, valor: reais(t.liquidoAno2) },
  ];
}

/**
 * Relatório **Evolução de vendas** (ERP 16.10; PR "Relatórios do dia a dia", REL-B7; README do ERP › decisão 104): o
 * total vendido em dois anos (Ano 1 × Ano 2), por dia, semana, mês ou hora, no **gráfico de duas séries** (linhas por
 * dia e por semana; colunas lado a lado por mês e por hora) e na tabela com o dia da semana (por dia), o total de cada
 * ano e a **variação %**, com a linha de totais. Os anos e o mês são o período (o mês atual de padrão, ou o "Ano
 * inteiro"); lojas, caixa (com uma loja) e a loja de treino, dos filtros comuns. Sem paginação (até 366 linhas).
 * Exportação pela API (Excel/CSV). Desde o F3-B50A (D221; README do ERP › decisão 122), o **Devolvido** pelas trocas
 * (no período da troca) e o **Líquido** de cada ano, depois da variação, como no Excel; o gráfico segue o total.
 */
export function EvolucaoVendas() {
  const [params] = useSearchParams();
  const comuns = useFiltrosVendas({ caixa: true });
  const hoje = diaOperacionalHoje();
  const anoAtual = Number(hoje.slice(0, 4));
  const padroes = useMemo(
    () => ({ ano1: String(anoAtual - 1), ano2: String(anoAtual), mes: String(Number(hoje.slice(5, 7))) }),
    [anoAtual, hoje],
  );
  // Os anos e o tipo aplicados (os da URL, ou os padrões): o cabeçalho das colunas, os cards e o gráfico.
  const tipo = tipoDe(params.get('tipo'));
  const ano1 = params.get('ano1') || padroes.ano1;
  const ano2 = params.get('ano2') || padroes.ano2;

  const config = useMemo<ConfigRelatorio<LinhaEvolucaoVendas>>(() => {
    const filtros: FiltroListagem[] = [
      { campo: 'ano1', rotulo: 'Ano 1', tipo: 'numero', padrao: padroes.ano1 },
      { campo: 'ano2', rotulo: 'Ano 2', tipo: 'numero', padrao: padroes.ano2 },
      {
        campo: 'mes',
        rotulo: 'Mês',
        tipo: 'selecao',
        padrao: padroes.mes,
        opcoes: [
          { value: ANO_INTEIRO, label: 'Ano inteiro' },
          ...MESES.map((nome, i) => ({ value: String(i + 1), label: nome })),
        ],
      },
      {
        campo: 'tipo',
        rotulo: 'Tipo',
        tipo: 'selecao',
        padrao: 'dia',
        opcoes: TIPOS_EVOLUCAO_VENDAS.map((t) => ({ value: t, label: ROTULOS_TIPO[t] })),
      },
      // Lojas, caixa e a loja de treino, dos filtros comuns (sem o período: os anos e o mês são o período).
      ...comuns.filter((f) => f.campo !== 'dataInicial' && f.campo !== 'dataFinal'),
    ];

    const colunas: ColunaRelatorio<LinhaEvolucaoVendas>[] = [
      { campo: 'periodo', rotulo: COLUNA_PERIODO[tipo], formato: (l) => l.rotulo },
    ];
    if (tipo === 'dia')
      colunas.push({
        campo: 'diaSemana',
        rotulo: 'Dia da semana',
        formato: (l) => `${diaSemana(l.diaSemanaAno1)} / ${diaSemana(l.diaSemanaAno2)}`,
      });
    colunas.push(
      {
        campo: 'totalAno1',
        rotulo: `Total ${ano1}`,
        alinhamento: 'right',
        formato: (l) => total(l.totalAno1),
      },
      {
        campo: 'totalAno2',
        rotulo: `Total ${ano2}`,
        alinhamento: 'right',
        formato: (l) => total(l.totalAno2),
      },
      {
        campo: 'variacao',
        rotulo: 'Variação %',
        alinhamento: 'right',
        formato: (l) => <Variacao valor={l.variacao} />,
      },
      // F3-B50A: as trocas no período da troca e o líquido (total − devolvido), na ordem do Excel.
      {
        campo: 'devolvidoAno1',
        rotulo: `Devolvido ${ano1}`,
        alinhamento: 'right',
        formato: (l) => total(l.devolvidoAno1),
      },
      {
        campo: 'devolvidoAno2',
        rotulo: `Devolvido ${ano2}`,
        alinhamento: 'right',
        formato: (l) => total(l.devolvidoAno2),
      },
      {
        campo: 'liquidoAno1',
        rotulo: `Líquido ${ano1}`,
        alinhamento: 'right',
        formato: (l) => total(l.liquidoAno1),
      },
      {
        campo: 'liquidoAno2',
        rotulo: `Líquido ${ano2}`,
        alinhamento: 'right',
        formato: (l) => total(l.liquidoAno2),
      },
    );

    const exportarArquivo = exportarPelaApi(RELATORIO_EVOLUCAO_VENDAS);
    return {
      nome: RELATORIO_EVOLUCAO_VENDAS,
      titulo: 'Evolução de vendas',
      filtros,
      colunas,
      chaveLinha: (l) => l.chave,
      exportar: (p, formato) => exportarArquivo(paraApi(p), formato),
      nota: (r: ResultadoRelatorio<LinhaEvolucaoVendas>) =>
        notaEvolucaoVendas(tipo, String(r.extra?.horaCorte ?? '05:00')),
      grafico: (r) => (
        <GraficoSeries
          titulo="Evolução de vendas"
          categorias={r.linhas.map((l) => l.rotulo)}
          series={[
            { nome: ano1, valores: r.linhas.map((l) => l.totalAno1) },
            { nome: ano2, valores: r.linhas.map((l) => l.totalAno2) },
          ]}
          modo={tipo === 'dia' || tipo === 'semana' ? 'linhas' : 'colunas'}
        />
      ),
      buscar: async (p, sinal) => {
        const r = await apiErp.get<RespostaEvolucaoVendas>(
          `/relatorios/evolucao-vendas${query(paraApi(p))}`,
          {
            sinal,
          },
        );
        return {
          resumo: cards(r.totais, ano1, ano2),
          linhas: r.itens,
          totais: {
            periodo: 'Total',
            totalAno1: reais(r.totais.totalAno1),
            totalAno2: reais(r.totais.totalAno2),
            variacao: pct(r.totais.variacao),
            devolvidoAno1: reais(r.totais.devolvidoAno1),
            devolvidoAno2: reais(r.totais.devolvidoAno2),
            liquidoAno1: reais(r.totais.liquidoAno1),
            liquidoAno2: reais(r.totais.liquidoAno2),
          },
          extra: { horaCorte: r.horaCorte },
        };
      },
    };
  }, [comuns, padroes, tipo, ano1, ano2]);

  return <Relatorio config={config} />;
}
