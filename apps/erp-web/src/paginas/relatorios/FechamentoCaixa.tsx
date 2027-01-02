import {
  ORDENACOES_FECHAMENTO_CAIXA,
  ORDENACOES_FECHAMENTO_CAIXA_CEGO,
  RELATORIO_FECHAMENTO_CAIXA,
  ROTULOS_ORDENACAO_FECHAMENTO_CAIXA,
  ROTULOS_SITUACAO_FECHAMENTO_CAIXA,
  SITUACOES_FECHAMENTO_CAIXA,
  type LinhaFechamentoCaixa,
  type RespostaFechamentoCaixa,
  type ResumoFechamentoCaixa,
} from '@genesis/shared';
import { Anchor, Badge, Group, Text } from '@mantine/core';
import { useMemo } from 'react';
import { Link } from 'react-router';
import { segmento } from '../../api/caminho';
import { apiErp } from '../../api/clientes';
import { query } from '../../api/http';
import { usePode } from '../../auth/permissoes';
import type { FiltroListagem } from '../../componentes/listagem/Listagem';
import {
  exportarPelaApi,
  Relatorio,
  type ColunaRelatorio,
  type ConfigRelatorio,
  type ResultadoRelatorio,
} from '../../componentes/relatorio/Relatorio';
import { formatarData, formatarDataHora, formatarInteiro } from '../../util/formato';
import { Diferenca, reais, RotuloLoja } from '../vendas/comum';
import { ROTA_FECHAMENTOS } from '../vendas/FechamentosCaixa';
import { useFiltrosVendas } from './filtrosVendas';

export const ROTA_FECHAMENTO_CAIXA = '/relatorios/fechamento-caixa';

/** O que a página guarda do resultado para a nota (`extra`). */
interface ExtraFechamentoCaixa {
  sessoesSemFechamento: number;
  verEsperado: boolean;
}

/** A nota sobre os números (ERP 16.7): as regras do relatório e os avisos que dependem do resultado. */
export function notaFechamentoCaixa(extra: ExtraFechamentoCaixa): string {
  const partes = [
    'Os fechamentos e as trocas de turno que o caixa enviou, pelo dia operacional da sessão.',
    // F3-B57: a venda do ERP (caixa 0) não abre sessão.
    'A venda feita no ERP fica fora (não tem sessão de caixa): a soma dos fechamentos pode ser menor que o Vendas ' +
      'geral do mesmo período.',
    extra.verEsperado
      ? 'A Diferença é o valor digitado menos o calculado, mostrada sem o sinal: em vermelho é falta, em azul é ' +
        'sobra. A linha de totais soma as diferenças sem o sinal; o saldo líquido (no quadro de cima) soma com o ' +
        'sinal, e a falta e a sobra se compensam. A "Diferença entre formas" aparece quando as formas erraram mais ' +
        'do que o total mostra (R$ 5,00 a menos no dinheiro e R$ 5,00 a mais no PIX fecham o total, mas estão ' +
        'errados); o quadro "Diferença por forma" soma as formas de todas as sessões.'
      : 'Fechamento cego: sem a permissão "Fechamento de caixa: ver", o valor calculado pelo caixa, as diferenças e ' +
        'o valor conferido não aparecem.',
  ];
  if (extra.sessoesSemFechamento)
    partes.push(
      extra.sessoesSemFechamento === 1
        ? '1 sessão aberta ou fechada pela nuvem sem o fechamento do caixa fica fora.'
        : `${formatarInteiro(extra.sessoesSemFechamento)} sessões abertas ou fechadas pela nuvem sem o fechamento do caixa ficam fora.`,
    );
  return partes.join(' ');
}

/** Os quadros do resumo (16.7): o calculado, as diferenças e o saldo só com `fechamentos_caixa.ver`. */
function cards(r: ResumoFechamentoCaixa, verEsperado: boolean) {
  return [
    { rotulo: 'Fechamentos', valor: formatarInteiro(r.sessoes) },
    ...(verEsperado ? [{ rotulo: 'Total calculado', valor: reais(r.calculado) }] : []),
    { rotulo: 'Total digitado', valor: reais(r.digitado) },
    ...(verEsperado
      ? [
          { rotulo: 'Soma das diferenças', valor: reais(r.diferencaAbsoluta) },
          { rotulo: 'Diferença por forma', valor: reais(r.diferencaFormas) },
          { rotulo: 'Saldo líquido', valor: reais(r.saldo) },
        ]
      : []),
  ];
}

/** A situação da conferência do gerente (F3-B9), com o valor conferido quando há. */
function Conferido({ linha }: { linha: LinhaFechamentoCaixa }) {
  const cor = { fechada: 'gray', conferida: 'green', divergente: 'orange' }[linha.situacao];
  return (
    <Group gap={6} wrap="nowrap">
      <Badge size="sm" variant="light" color={cor}>
        {ROTULOS_SITUACAO_FECHAMENTO_CAIXA[linha.situacao]}
      </Badge>
      {linha.valorConferido !== null && (
        <Text span size="sm">
          {reais(linha.valorConferido)}
        </Text>
      )}
    </Group>
  );
}

/**
 * Relatório **Fechamento de caixa** (ERP 16.7; MD 3.12.4; PR "Relatórios do dia a dia", REL-B4; README do ERP ›
 * decisão 101): os fechamentos e as trocas de turno das lojas no período, com o valor calculado pelo caixa, o digitado
 * pelo operador, a **diferença sem o sinal** (vermelho falta, azul sobra; `<Diferenca absoluto>`), a diferença entre as
 * formas, a conferência do gerente e os quadros do período (a soma das diferenças, a diferença por forma e o saldo
 * líquido). O calculado e as diferenças só com `fechamentos_caixa.ver` (o fechamento cego, O3; a API manda nulo sem
 * ela), que também libera o link **Abrir** para a sessão na tela de Fechamentos (14.9). A nota conta as sessões sem o
 * fechamento do caixa. Exportação pela API (Excel/CSV).
 */
export function FechamentoCaixa() {
  const pode = usePode();
  const verEsperado = pode('fechamentos_caixa.ver');
  const comuns = useFiltrosVendas({ caixa: true, operador: true });

  const config = useMemo<ConfigRelatorio<LinhaFechamentoCaixa>>(() => {
    const ordenacoes = ORDENACOES_FECHAMENTO_CAIXA.filter(
      (c) => verEsperado || !ORDENACOES_FECHAMENTO_CAIXA_CEGO.includes(c),
    );
    // A loja de treino fica no fim, como nos outros relatórios; os filtros deste relatório antes dela.
    const treino = comuns.filter((f) => f.campo === 'treino');
    const filtros: FiltroListagem[] = [
      ...comuns
        .filter((f) => f.campo !== 'treino')
        .map((f) => (f.campo === 'operadorId' ? { ...f, rotulo: 'Operador' } : f)),
      {
        campo: 'situacao',
        rotulo: 'Conferência',
        tipo: 'selecao',
        placeholder: 'Todas',
        opcoes: SITUACOES_FECHAMENTO_CAIXA.map((s) => ({
          value: s,
          label: ROTULOS_SITUACAO_FECHAMENTO_CAIXA[s],
        })),
      },
      {
        campo: 'ordenar',
        rotulo: 'Ordenado por',
        tipo: 'selecao',
        padrao: 'data:asc',
        opcoes: ordenacoes.map((c) => ({
          // Os valores e a diferença do maior para o menor; o resto em ordem crescente.
          value: ['calculado', 'digitado', 'diferenca'].includes(c) ? `${c}:desc` : `${c}:asc`,
          label: ROTULOS_ORDENACAO_FECHAMENTO_CAIXA[c],
        })),
        // O link de quem vê o esperado, aberto por quem não vê, volta à data (a API recusaria a ordenação).
        valorValido: (o) => verEsperado || !ORDENACOES_FECHAMENTO_CAIXA_CEGO.includes(o.split(':')[0]!),
      },
      ...treino,
    ];

    const esperado = (colunas: ColunaRelatorio<LinhaFechamentoCaixa>[]) => (verEsperado ? colunas : []);
    const colunas: ColunaRelatorio<LinhaFechamentoCaixa>[] = [
      {
        campo: 'loja',
        rotulo: 'Loja',
        formato: (l) => <RotuloLoja codigo={l.lojaCodigo} nome={l.lojaNome} treino={l.lojaTreino} />,
      },
      { campo: 'caixa', rotulo: 'Caixa', alinhamento: 'right', formato: (l) => String(l.numeroCaixa) },
      { campo: 'operador', rotulo: 'Operador', formato: (l) => l.operadorNome ?? '—' },
      { campo: 'fechadoPor', rotulo: 'Fechado por', formato: (l) => l.fechadoPorNome ?? '—' },
      { campo: 'data', rotulo: 'Data', formato: (l) => formatarData(l.diaOperacional) },
      { campo: 'fechadoEm', rotulo: 'Fechado em', formato: (l) => formatarDataHora(l.fechadoEm, l.lojaFuso) },
      { campo: 'zeraCaixa', rotulo: 'Zera caixa', formato: (l) => (l.zeraCaixa ? 'Sim' : 'Não') },
      ...esperado([
        {
          campo: 'calculado',
          rotulo: 'Valor calculado',
          alinhamento: 'right',
          formato: (l) => reais(l.valorCalculado),
        },
      ]),
      {
        campo: 'digitado',
        rotulo: 'Valor digitado',
        alinhamento: 'right',
        formato: (l) => reais(l.valorDigitado),
      },
      ...esperado([
        {
          campo: 'diferenca',
          rotulo: 'Diferença',
          alinhamento: 'right',
          formato: (l) => <Diferenca valor={l.diferenca} absoluto />,
        },
        {
          campo: 'diferencaFormas',
          rotulo: 'Diferença entre formas',
          alinhamento: 'right',
          formato: (l) => (l.diferencaFormas === null ? '' : reais(l.diferencaFormas)),
        },
        // F4-B25b: o termo do crediário recebido em dinheiro no calculado da gaveta (sem o cancelado).
        {
          campo: 'crediarioDinheiro',
          rotulo: 'Crediário em dinheiro',
          alinhamento: 'right',
          formato: (l) => reais(l.recebimentosCrediarioDinheiro),
        },
      ]),
      { campo: 'conferido', rotulo: 'Conferido', formato: (l) => <Conferido linha={l} /> },
      ...esperado([
        {
          campo: 'acoes',
          rotulo: 'Ações',
          formato: (l) => (
            <Anchor
              component={Link}
              to={`${ROTA_FECHAMENTOS}/${segmento(l.sessaoId)}`}
              size="sm"
              className="nao-imprimir"
              aria-label={`Abrir a sessão do caixa ${l.numeroCaixa} de ${formatarData(l.diaOperacional)}`}
            >
              Abrir
            </Anchor>
          ),
        },
      ]),
    ];

    return {
      nome: RELATORIO_FECHAMENTO_CAIXA,
      titulo: 'Fechamento de caixa',
      filtros,
      colunas,
      chaveLinha: (l) => l.sessaoId,
      paginacao: 'pagina',
      exportar: exportarPelaApi(RELATORIO_FECHAMENTO_CAIXA),
      nota: (resultado: ResultadoRelatorio<LinhaFechamentoCaixa>) =>
        notaFechamentoCaixa(resultado.extra as unknown as ExtraFechamentoCaixa),
      buscar: async (p, sinal) => {
        const r = await apiErp.get<RespostaFechamentoCaixa>(`/relatorios/fechamento-caixa${query(p)}`, {
          sinal,
        });
        const s = r.resumo;
        // O esperado pela resposta (a API é quem decide), mesmo que a permissão da tela tenha mudado no meio.
        const ver = verEsperado && r.verEsperado;
        return {
          total: r.total,
          resumo: cards(s, ver),
          // A linha de totais do relatório inteiro; sob a Diferença, a soma das diferenças sem o sinal.
          totais: {
            loja: `Total (${formatarInteiro(s.sessoes)} ${s.sessoes === 1 ? 'fechamento' : 'fechamentos'})`,
            digitado: reais(s.digitado),
            ...(ver
              ? {
                  calculado: reais(s.calculado),
                  diferenca: reais(s.diferencaAbsoluta),
                  crediarioDinheiro: reais(s.recebimentosCrediarioDinheiro),
                }
              : {}),
          },
          extra: {
            sessoesSemFechamento: r.sessoesSemFechamento,
            verEsperado: r.verEsperado,
          } satisfies ExtraFechamentoCaixa,
          linhas: r.itens,
        };
      },
    };
  }, [comuns, verEsperado]);

  return <Relatorio config={config} />;
}
