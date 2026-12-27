import {
  RELATORIO_VENDAS_FORMA_PAGAMENTO,
  type LinhaVendaFormaPagamento,
  type RespostaVendasFormaPagamento,
  type TotalVendasFormaPagamento,
} from '@genesis/shared';
import { useMemo } from 'react';
import { apiErp } from '../../api/clientes';
import { query } from '../../api/http';
import { GraficoBarras } from '../../componentes/relatorio/Graficos';
import {
  exportarPelaApi,
  Relatorio,
  type ColunaRelatorio,
  type ConfigRelatorio,
} from '../../componentes/relatorio/Relatorio';
import { formatarDecimal } from '../../componentes/grade/decimal';
import { formatarInteiro } from '../../util/formato';
import { reais } from '../vendas/comum';
import { NOTA_BAIXA_INTERNA, useFiltrosVendas } from './filtrosVendas';

export const ROTA_VENDAS_FORMA_PAGAMENTO = '/relatorios/vendas-forma-pagamento';

/** A nota sobre os números (ERP 16.16): o que entra, o troco, a taxa de serviço, a taxa estimada e a baixa interna. */
export const NOTA_VENDAS_FORMA_PAGAMENTO =
  'Os pagamentos aprovados das vendas finalizadas do período, pelo dia operacional (as canceladas ficam fora). O ' +
  'valor de cada forma já vem sem o troco, e o Total geral é a soma das vendas, com a taxa de serviço e a de entrega ' +
  'quando houver. A venda paga em duas formas conta nas duas, e uma vez só nas vendas do Total geral. A taxa ' +
  'estimada é pelo percentual da maquininha gravado em cada pagamento na hora da venda (não pelo de hoje). As trocas ' +
  'não abatem aqui (o relatório mostra o que foi recebido em cada forma): o valor devolvido e o líquido estão no ' +
  'Vendas geral, e a venda nova paga com o vale-troca aparece na forma de pagamento do vale. ' +
  NOTA_BAIXA_INTERNA +
  ' Por isso a forma de baixa interna (a "Avarias", por exemplo) mostra só o que foi pago nela nas vendas misturadas.';

/** Percentual com 2 casas e o "%" (nulo = "—"). */
const pct = (v: string | null) => (v === null ? '—' : `${formatarDecimal(Number(v), 2)}%`);

/** Os cards do período inteiro (o Total geral). */
function cards(t: TotalVendasFormaPagamento) {
  return [
    { rotulo: 'Total geral', valor: reais(t.total) },
    { rotulo: 'Vendas', valor: formatarInteiro(t.quantidade) },
    { rotulo: 'Ticket médio', valor: reais(t.ticketMedio) },
    { rotulo: 'Taxa estimada', valor: reais(t.taxaEstimada) },
  ];
}

/** A linha de Total geral da tabela (sob as colunas, já formatada). */
function totais(t: TotalVendasFormaPagamento): Partial<Record<string, string>> {
  return {
    forma: 'Total geral',
    quantidade: formatarInteiro(t.quantidade),
    total: reais(t.total),
    percentual: pct(t.percentual),
    ticketMedio: reais(t.ticketMedio),
    taxaEstimada: reais(t.taxaEstimada),
    liquidoEstimado: reais(t.liquidoEstimado),
  };
}

/**
 * Relatório **Vendas por forma de pagamento** (ERP 16.16; PR "Relatórios do dia a dia", REL-B6; README do ERP ›
 * decisão 103): quanto entrou em cada forma no período, a parte de cada uma no Total geral, a quantidade de vendas e o
 * ticket por forma e a taxa e o líquido estimados das maquininhas, com o **gráfico de barras** do total por forma (do
 * maior para o menor, a ordem da API) acima da tabela e a linha de Total geral. Sem paginação (as formas são poucas).
 * Exportação pela API (Excel/CSV).
 */
export function VendasFormaPagamento() {
  const comuns = useFiltrosVendas({ caixa: true });

  const config = useMemo<ConfigRelatorio<LinhaVendaFormaPagamento>>(() => {
    const colunas: ColunaRelatorio<LinhaVendaFormaPagamento>[] = [
      { campo: 'forma', rotulo: 'Forma de pagamento', formato: (l) => l.descricao },
      {
        campo: 'quantidade',
        rotulo: 'Vendas',
        alinhamento: 'right',
        formato: (l) => formatarInteiro(l.quantidade),
      },
      { campo: 'total', rotulo: 'Total', alinhamento: 'right', formato: (l) => reais(l.total) },
      {
        campo: 'percentual',
        rotulo: '% do total geral',
        alinhamento: 'right',
        formato: (l) => pct(l.percentual),
      },
      {
        campo: 'ticketMedio',
        rotulo: 'Ticket médio',
        alinhamento: 'right',
        formato: (l) => reais(l.ticketMedio),
      },
      {
        campo: 'taxaEstimada',
        rotulo: 'Taxa estimada',
        alinhamento: 'right',
        formato: (l) => reais(l.taxaEstimada),
      },
      {
        campo: 'liquidoEstimado',
        rotulo: 'Líquido estimado',
        alinhamento: 'right',
        formato: (l) => reais(l.liquidoEstimado),
      },
    ];

    return {
      nome: RELATORIO_VENDAS_FORMA_PAGAMENTO,
      titulo: 'Vendas por forma de pagamento',
      filtros: comuns,
      colunas,
      chaveLinha: (l) => l.formaPagamentoId,
      exportar: exportarPelaApi(RELATORIO_VENDAS_FORMA_PAGAMENTO),
      nota: NOTA_VENDAS_FORMA_PAGAMENTO,
      grafico: (r) => (
        <GraficoBarras
          titulo="Total por forma de pagamento"
          barras={r.linhas.map((l) => ({ rotulo: l.descricao, valor: l.total }))}
        />
      ),
      buscar: async (p, sinal) => {
        const r = await apiErp.get<RespostaVendasFormaPagamento>(
          `/relatorios/vendas-forma-pagamento${query(p)}`,
          { sinal },
        );
        return { resumo: cards(r.totalGeral), linhas: r.itens, totais: totais(r.totalGeral) };
      },
    };
  }, [comuns]);

  return <Relatorio config={config} />;
}
