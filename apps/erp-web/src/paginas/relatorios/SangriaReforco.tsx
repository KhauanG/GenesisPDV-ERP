import {
  GRUPO_SUBTIPO_SANGRIA_REFORCO,
  RELATORIO_SANGRIA_REFORCO,
  ROTULOS_SITUACAO_SANGRIA_REFORCO,
  ROTULOS_TIPO_MOVIMENTO_CAIXA,
  ROTULOS_TIPO_SANGRIA_REFORCO,
  SITUACOES_SANGRIA_REFORCO,
  SUBTIPOS_SANGRIA_REFORCO,
  TIPOS_SANGRIA_REFORCO,
  type LinhaSangriaReforco,
  type RespostaSangriaReforco,
  type ResumoSangriaReforco,
} from '@genesis/shared';
import { Anchor, Badge, Text } from '@mantine/core';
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
} from '../../componentes/relatorio/Relatorio';
import { formatarData, formatarDataHora, formatarInteiro } from '../../util/formato';
import { reais, RotuloLoja } from '../vendas/comum';
import { ROTA_REFORCOS, ROTA_SANGRIAS } from '../vendas/MovimentosCaixa';
import { useFiltrosVendas } from './filtrosVendas';

export const ROTA_SANGRIA_REFORCO = '/relatorios/sangria-reforco';

/** A nota sobre os números (ERP 16.8): o que entra em cada grupo, a data e os quadros. */
export const NOTA_SANGRIA_REFORCO =
  'As sangrias (com a sangria do fechamento) e os reforços (com o fundo de troco da abertura) que o caixa enviou, ' +
  'pelo dia operacional da sessão de caixa: a sangria do fechamento feito depois da meia-noite conta no dia em que ' +
  'o caixa abriu. O estorno de venda e a devolução de troca não são sangria nem reforço e ficam fora. Os quadros ' +
  'de Sangrias e Reforços somam só os não cancelados, e o de Cancelados soma os cancelados dos dois; a Situação ' +
  'muda a lista, não os quadros.';

/** Os quadros do resumo (16.8): cada grupo sem os cancelados e os cancelados à parte, com a quantidade e o total. */
function cards(r: ResumoSangriaReforco) {
  return [
    { rotulo: 'Sangrias', valor: formatarInteiro(r.sangrias.quantidade) },
    { rotulo: 'Total das sangrias', valor: reais(r.sangrias.valor) },
    { rotulo: 'Reforços', valor: formatarInteiro(r.reforcos.quantidade) },
    { rotulo: 'Total dos reforços', valor: reais(r.reforcos.valor) },
    { rotulo: 'Cancelados', valor: formatarInteiro(r.cancelados.quantidade) },
    { rotulo: 'Total cancelado', valor: reais(r.cancelados.valor) },
  ];
}

/** O tipo do movimento num selo: vermelho a sangria (sai da gaveta), azul o reforço (entra). */
function Tipo({ linha }: { linha: LinhaSangriaReforco }) {
  return (
    <Badge size="sm" variant="light" color={linha.grupo === 'sangria' ? 'red' : 'blue'}>
      {ROTULOS_TIPO_MOVIMENTO_CAIXA[linha.tipo] ?? linha.tipo}
    </Badge>
  );
}

/**
 * Relatório **Sangria/Reforço** (ERP 16.8; MD 3.12.2; PR "Relatórios do dia a dia", REL-B5; README do ERP ›
 * decisão 102): as sangrias e os reforços das lojas no período numa lista só, pelo dia operacional da sessão, com quem
 * retirou ou entregou, o malote (Inf. adicionais), os cancelados e os quadros de cada grupo. Pela REL-Q4 ★(A) (padrão
 * até a confirmação do dono), a sangria do fechamento é Sangria e o fundo de troco da abertura é Reforço. O link
 * **Abrir** leva ao movimento nas telas de Sangria e Reforço (15.2/15.3, com o comprovante) e só aparece com
 * `movimentos_caixa.ver`. Exportação pela API (Excel/CSV).
 */
export function SangriaReforco() {
  const pode = usePode();
  const verMovimentos = pode('movimentos_caixa.ver');
  const comuns = useFiltrosVendas({ caixa: true, operador: true });

  const config = useMemo<ConfigRelatorio<LinhaSangriaReforco>>(() => {
    // A loja de treino fica no fim, como nos outros relatórios; os filtros deste relatório antes dela.
    const treino = comuns.filter((f) => f.campo === 'treino');
    const filtros: FiltroListagem[] = [
      ...comuns
        .filter((f) => f.campo !== 'treino')
        .map((f) => (f.campo === 'operadorId' ? { ...f, rotulo: 'Operador' } : f)),
      {
        campo: 'tipo',
        rotulo: 'Tipo',
        tipo: 'selecao',
        padrao: 'todos',
        opcoes: TIPOS_SANGRIA_REFORCO.map((t) => ({ value: t, label: ROTULOS_TIPO_SANGRIA_REFORCO[t] })),
      },
      {
        campo: 'subtipo',
        rotulo: 'Subtipo',
        tipo: 'selecao',
        placeholder: 'Todos',
        opcoes: SUBTIPOS_SANGRIA_REFORCO.map((s) => ({
          value: s,
          label: ROTULOS_TIPO_MOVIMENTO_CAIXA[s] ?? s,
        })),
        // Só os do Tipo escolhido (a abertura não é sangria); o que deixou de valer some (a API recusaria).
        valorValido: (s, valores) =>
          !valores.tipo ||
          valores.tipo === 'todos' ||
          GRUPO_SUBTIPO_SANGRIA_REFORCO[s as keyof typeof GRUPO_SUBTIPO_SANGRIA_REFORCO] === valores.tipo,
      },
      {
        campo: 'situacao',
        rotulo: 'Situação',
        tipo: 'selecao',
        padrao: 'todos',
        opcoes: SITUACOES_SANGRIA_REFORCO.map((s) => ({
          value: s,
          label: ROTULOS_SITUACAO_SANGRIA_REFORCO[s],
        })),
      },
      ...treino,
    ];

    const colunas: ColunaRelatorio<LinhaSangriaReforco>[] = [
      { campo: 'tipo', rotulo: 'Tipo', formato: (l) => <Tipo linha={l} /> },
      { campo: 'operador', rotulo: 'Operador', formato: (l) => l.operadorNome ?? '—' },
      { campo: 'quemRetira', rotulo: 'Quem retira/entregou', formato: (l) => l.quemRetira ?? '—' },
      {
        campo: 'loja',
        rotulo: 'Loja',
        formato: (l) => <RotuloLoja codigo={l.lojaCodigo} nome={l.lojaNome} treino={l.lojaTreino} />,
      },
      { campo: 'observacao', rotulo: 'Observação', formato: (l) => l.observacao ?? '' },
      { campo: 'infAdicionais', rotulo: 'Inf. adicionais', formato: (l) => l.infAdicionais ?? '' },
      { campo: 'caixa', rotulo: 'Caixa', alinhamento: 'right', formato: (l) => String(l.numeroCaixa) },
      { campo: 'dataHora', rotulo: 'Data/Hora', formato: (l) => formatarDataHora(l.ocorridoEm, l.lojaFuso) },
      {
        campo: 'cancelado',
        rotulo: 'Cancelado',
        formato: (l) =>
          l.cancelado ? (
            <Text span size="sm" c="red" title={l.motivoCancelamento ?? undefined}>
              Sim
            </Text>
          ) : (
            'Não'
          ),
      },
      {
        campo: 'canceladoEm',
        rotulo: 'Data do cancelamento',
        formato: (l) => (l.canceladoEm ? formatarDataHora(l.canceladoEm, l.lojaFuso) : ''),
      },
      {
        campo: 'valor',
        rotulo: 'Valor',
        alinhamento: 'right',
        formato: (l) => (
          <Text span size="sm" td={l.cancelado ? 'line-through' : undefined}>
            {reais(l.valor)}
          </Text>
        ),
      },
      ...(verMovimentos
        ? [
            {
              campo: 'acoes',
              rotulo: 'Ações',
              formato: (l: LinhaSangriaReforco) => (
                <Anchor
                  component={Link}
                  to={`${l.grupo === 'sangria' ? ROTA_SANGRIAS : ROTA_REFORCOS}/${segmento(l.id)}`}
                  size="sm"
                  className="nao-imprimir"
                  aria-label={`Abrir ${(ROTULOS_TIPO_MOVIMENTO_CAIXA[l.tipo] ?? l.tipo).toLowerCase()} de ${formatarData(l.diaOperacional)}`}
                >
                  Abrir
                </Anchor>
              ),
            },
          ]
        : []),
    ];

    return {
      nome: RELATORIO_SANGRIA_REFORCO,
      titulo: 'Sangria/Reforço',
      filtros,
      colunas,
      chaveLinha: (l) => l.id,
      paginacao: 'pagina',
      exportar: exportarPelaApi(RELATORIO_SANGRIA_REFORCO),
      nota: NOTA_SANGRIA_REFORCO,
      buscar: async (p, sinal) => {
        const r = await apiErp.get<RespostaSangriaReforco>(`/relatorios/sangria-reforco${query(p)}`, {
          sinal,
        });
        return { total: r.total, resumo: cards(r.resumo), linhas: r.itens };
      },
    };
  }, [comuns, verMovimentos]);

  return <Relatorio config={config} />;
}
