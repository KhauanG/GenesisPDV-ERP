import {
  mesDaData,
  ORIGENS_FILTRO_POR_TIPO,
  RECURSO_CONTAS,
  ROTULO_TIPO_CONTA,
  ROTULOS_ORIGEM_FILTRO_CONTA,
  ROTULOS_SITUACAO_PARCELA,
  SITUACOES_FILTRO_PADRAO,
  type ListagemContas,
  type OpcoesContas,
  type Pagina,
  type ParcelaContaLinha,
  type SituacaoParcelaExibida,
  type TipoContaFinanceira,
} from '@genesis/shared';
import { Anchor, Button, Group, Text } from '@mantine/core';
import { useMemo, useState } from 'react';
import { Link } from 'react-router';
import { apiErp } from '../../api/clientes';
import { query } from '../../api/http';
import { usePode } from '../../auth/permissoes';
import { Listagem, type ConfigListagem, type FiltroListagem } from '../../componentes/listagem/Listagem';
import { formatarData, formatarInteiro } from '../../util/formato';
import { reais, useFiltroTreino } from '../vendas/comum';
import {
  API_CONTAS,
  BadgeSituacao,
  CopiarCodigo,
  hojeLocal,
  ROTA_CONTAS,
  useOpcoesContas,
} from './contas-comum';
import { ModalBaixa, type ParcelaParaBaixa } from './ModalBaixa';
import { ModalRenegociacao } from './ModalRenegociacao';

/**
 * As listagens de Contas a pagar e a receber (Fase 4, F4-B9; ERP 14.2, 14.3; README do ERP › decisão 142): uma linha
 * por parcela, com os filtros na URL. A **Situação** padrão é Em aberto + Atrasada + Parcialmente paga (desmarcar todas
 * mostra todas: vai `situacoes=todas`) e o **Vencimento** padrão é o mês atual (apagar as duas datas tira o filtro:
 * vai `todosVencimentos=true`). O rodapé soma total, pago e saldo de todas as linhas filtradas (a API soma, não a
 * página). Marcar linhas abre a **Quitar selecionadas** (`*.baixar`; a mesma data e conta corrente, uma baixa por
 * parcela) e a **Renegociar** (`*.criar` e `*.editar`; parcelas em aberto da mesma pessoa).
 */

/** O rótulo da pessoa na listagem: o Favorecido do pagar (ERP 14.2) e o Cliente do receber (14.3). */
const PESSOA_LISTAGEM: Record<TipoContaFinanceira, string> = { pagar: 'Favorecido', receber: 'Cliente' };

/** A ordem da ERP 14.2 na multisseleção da Situação. */
const ORDEM_SITUACOES: SituacaoParcelaExibida[] = [
  'atrasada',
  'boleto_enviado',
  'em_aberto',
  'parcial',
  'quitada',
  'renegociada',
  'cancelada',
];

/** As parcelas que se baixam ou renegociam pela seleção: com saldo e numa situação em aberto (a API confere de novo). */
const ABERTAS: readonly string[] = ['em_aberto', 'parcial', 'boleto_enviado'];
export const parcelaAberta = (l: Pick<ParcelaContaLinha, 'situacao' | 'saldo'>) =>
  ABERTAS.includes(l.situacao) && Number(l.saldo) > 0;

/**
 * A seleção que se renegocia: as parcelas de uma só pessoa, e com pessoa (a da integração ou do caixa sem pessoa a API
 * recusa com `PESSOAS_DIFERENTES`, e o formulário também pede a pessoa).
 */
export function renegociavel(selecionadas: readonly Pick<ParcelaContaLinha, 'pessoaId'>[]): boolean {
  const pessoas = new Set(selecionadas.map((s) => s.pessoaId));
  return pessoas.size === 1 && !pessoas.has(null);
}

/**
 * Os filtros da tela viram os da API: a Situação vazia é "todas" (ausente seria o padrão da API), e o Vencimento sem
 * as duas datas é "todos os vencimentos" (ausente seria o mês atual).
 */
export function filtrosContasParaApi(params: Record<string, string>): Record<string, string> {
  const q = { ...params };
  if (!q.situacoes) q.situacoes = 'todas';
  if (!q.vencimentoInicial && !q.vencimentoFinal) q.todosVencimentos = 'true';
  return q;
}

/** O plano no filtro: "2.01.003 - Aluguel" (a sintética filtra as analíticas abaixo dela). */
const opcoesPlano = (o: OpcoesContas | undefined) =>
  (o?.planos ?? []).map((p) => ({
    value: p.id,
    label: `${p.codigo} - ${p.nome}${p.ativo ? '' : ' (inativo)'}`,
  }));

export function ListaContas({ tipo }: { tipo: TipoContaFinanceira }) {
  const pode = usePode();
  const recurso = RECURSO_CONTAS[tipo];
  const rota = ROTA_CONTAS[tipo];
  const rotulos = ROTULO_TIPO_CONTA[tipo];
  const treino = useFiltroTreino();
  const opcoes = useOpcoesContas(tipo);
  const [baixar, setBaixar] = useState<{ parcelas: ParcelaParaBaixa[]; limpar: () => void } | null>(null);
  const [renegociar, setRenegociar] = useState<{ parcelas: ParcelaContaLinha[]; limpar: () => void } | null>(
    null,
  );
  const podeBaixar = pode(`${recurso}.baixar`);
  const podeRenegociar = pode(`${recurso}.criar`) && pode(`${recurso}.editar`);

  const config = useMemo<ConfigListagem<ParcelaContaLinha>>(() => {
    const mes = mesDaData(hojeLocal());
    const filtros: FiltroListagem[] = [
      { campo: 'busca', rotulo: `${PESSOA_LISTAGEM[tipo]}/Descrição`, tipo: 'texto' },
      {
        campo: 'planoContasId',
        rotulo: 'Plano de contas',
        tipo: 'selecao',
        opcoes: opcoesPlano(opcoes.data),
      },
      {
        campo: 'situacoes',
        rotulo: 'Situação',
        tipo: 'multisselecao',
        padrao: SITUACOES_FILTRO_PADRAO.join(','),
        opcoes: ORDEM_SITUACOES.map((s) => ({ value: s, label: ROTULOS_SITUACAO_PARCELA[s] })),
      },
      { campo: 'vencimentoInicial', rotulo: 'Vencimento inicial', tipo: 'data', padrao: mes.inicio },
      { campo: 'vencimentoFinal', rotulo: 'Vencimento final', tipo: 'data', padrao: mes.fim },
      { campo: 'lojaId', rotulo: 'Loja', tipo: 'loja' },
      { campo: 'pagamentoInicial', rotulo: 'Pagamento inicial', tipo: 'data' },
      { campo: 'pagamentoFinal', rotulo: 'Pagamento final', tipo: 'data' },
      {
        campo: 'origem',
        rotulo: 'Origem',
        tipo: 'selecao',
        opcoes: ORIGENS_FILTRO_POR_TIPO[tipo].map((o) => ({
          value: o,
          label: ROTULOS_ORIGEM_FILTRO_CONTA[o],
        })),
      },
      {
        campo: 'contaCorrenteId',
        rotulo: 'Conta corrente',
        tipo: 'selecao',
        opcoes: (opcoes.data?.contasCorrentes ?? []).map((c) => ({
          value: c.id,
          label: `${c.descricao}${c.ativa ? '' : ' (inativa)'}`,
        })),
      },
      // O receber filtra pela forma (todas as da empresa, até a de consumo interno dos títulos migrados; ERP 14.3).
      ...(tipo === 'receber'
        ? [
            {
              campo: 'formaPagamentoId',
              rotulo: 'Forma de pagamento',
              tipo: 'selecao' as const,
              opcoes: (opcoes.data?.formas ?? []).map((f) => ({
                value: f.id,
                label: `${f.descricao}${f.ativa ? '' : ' (inativa)'}`,
              })),
            },
          ]
        : []),
      ...(treino ? [treino] : []),
    ];
    return {
      recurso,
      titulo: rotulos.titulo,
      ordenacaoPadrao: 'vencimento:asc',
      rotaNovo: `${rota}/novo`,
      rotuloNovo: 'Nova conta',
      rotaEdicao: (l) => `${rota}/${l.contaId}`,
      chaveLinha: (l) => l.parcelaId,
      filtros,
      colunas: [
        {
          campo: 'pessoaNome',
          rotulo: PESSOA_LISTAGEM[tipo],
          ordenavel: true,
          campoOrdenacao: 'pessoa',
          formato: (l) => l.pessoaNome ?? '—',
        },
        {
          campo: 'descricao',
          rotulo: 'Descrição',
          ordenavel: true,
          formato: (l) => (
            <Group gap={4} wrap="nowrap">
              <span>{l.descricao}</span>
              {tipo === 'pagar' && l.codigoBarrasPix && <CopiarCodigo codigo={l.codigoBarrasPix} />}
            </Group>
          ),
        },
        {
          campo: 'planoContasNome',
          rotulo: 'Plano de contas',
          ordenavel: true,
          campoOrdenacao: 'plano',
          formato: (l) => `${l.planoContasCodigo} - ${l.planoContasNome}`,
        },
        {
          campo: 'numero',
          rotulo: 'Parcela',
          alinhamento: 'center',
          formato: (l) => `${l.numero}/${l.quantidadeParcelas}`,
        },
        {
          campo: 'vencimento',
          rotulo: 'Vencimento',
          ordenavel: true,
          formato: (l) => formatarData(l.vencimento),
        },
        {
          campo: 'valorLiquido',
          rotulo: 'Total',
          ordenavel: true,
          campoOrdenacao: 'total',
          alinhamento: 'right',
          formato: (l) => reais(l.valorLiquido),
        },
        {
          campo: 'valorPago',
          rotulo: 'Pago',
          ordenavel: true,
          campoOrdenacao: 'pago',
          alinhamento: 'right',
          formato: (l) => reais(l.valorPago),
        },
        {
          campo: 'situacaoExibida',
          rotulo: 'Situação',
          ordenavel: true,
          campoOrdenacao: 'situacao',
          formato: (l) => <BadgeSituacao situacao={l.situacaoExibida} />,
        },
        ...(tipo === 'receber'
          ? [
              {
                campo: 'formaPagamentoDescricao',
                rotulo: 'Forma de pagamento',
                ordenavel: true,
                campoOrdenacao: 'forma',
                formato: (l: ParcelaContaLinha) => l.formaPagamentoDescricao ?? '—',
              },
              {
                campo: 'vendaNumeroExibicao',
                rotulo: 'Venda',
                formato: (l: ParcelaContaLinha) =>
                  l.vendaId && pode('vendas.ver') ? (
                    <Anchor component={Link} to={`/vendas/${l.vendaId}`} size="sm">
                      {l.vendaNumeroExibicao ?? 'Venda'}
                    </Anchor>
                  ) : (
                    (l.vendaNumeroExibicao ?? '—')
                  ),
              },
            ]
          : []),
        { campo: 'lojaNome', rotulo: 'Loja', ordenavel: true, campoOrdenacao: 'loja' },
      ],
      buscar: (params, sinal) =>
        apiErp.get<Pagina<ParcelaContaLinha>>(`${API_CONTAS[tipo]}${query(filtrosContasParaApi(params))}`, {
          sinal,
        }),
      exportar: (params, formato) =>
        apiErp.baixarOuTarefa(
          `${API_CONTAS[tipo]}/exportacao${query({ ...filtrosContasParaApi(params), formato })}`,
        ),
      rodape: (p) => {
        const t = (p as unknown as ListagemContas).totais;
        if (!t) return null;
        return (
          <Group justify="flex-end" gap="xl" data-testid="totais-contas">
            <Text size="sm">
              Parcelas: <b>{formatarInteiro(t.quantidade)}</b>
            </Text>
            <Text size="sm">
              Total: <b>{reais(t.total)}</b>
            </Text>
            <Text size="sm">
              Pago: <b>{reais(t.pago)}</b>
            </Text>
            <Text size="sm">
              Saldo: <b>{reais(t.saldo)}</b>
            </Text>
          </Group>
        );
      },
      ...(podeBaixar || podeRenegociar
        ? {
            selecao: {
              podeSelecionar: parcelaAberta,
              acoes: (selecionadas, limpar) => (
                <Group gap="xs">
                  {podeBaixar && (
                    <Button size="xs" onClick={() => setBaixar({ parcelas: selecionadas, limpar })}>
                      {tipo === 'receber' ? 'Receber' : 'Quitar'} selecionadas ({selecionadas.length})
                    </Button>
                  )}
                  {podeRenegociar && (
                    <Button
                      size="xs"
                      variant="default"
                      disabled={!renegociavel(selecionadas)}
                      title="As parcelas de uma só pessoa (a conta sem pessoa não se renegocia)"
                      onClick={() => setRenegociar({ parcelas: selecionadas, limpar })}
                    >
                      Renegociar
                    </Button>
                  )}
                </Group>
              ),
            },
          }
        : {}),
    };
  }, [tipo, recurso, rota, rotulos, opcoes.data, treino, pode, podeBaixar, podeRenegociar]);

  return (
    <>
      <Listagem config={config} />
      {baixar && (
        <ModalBaixa
          tipo={tipo}
          parcelas={baixar.parcelas}
          aoFechar={() => setBaixar(null)}
          aoGravar={baixar.limpar}
        />
      )}
      {renegociar && (
        <ModalRenegociacao
          tipo={tipo}
          parcelas={renegociar.parcelas}
          aoFechar={() => setRenegociar(null)}
          aoRenegociar={renegociar.limpar}
        />
      )}
    </>
  );
}

export function ListaContasPagar() {
  return <ListaContas tipo="pagar" />;
}

export function ListaContasReceber() {
  return <ListaContas tipo="receber" />;
}
