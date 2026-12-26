import {
  MOTIVO_ACAO_VALE_MAX,
  MOTIVO_ACAO_VALE_MIN,
  ROTULOS_MOVIMENTO_VALE,
  ROTULOS_ORIGEM_VALE,
  ROTULOS_SITUACAO_VALE,
  ROTULOS_STATUS_RESERVA_VALE,
  ROTULOS_TIPO_VALE,
  SITUACOES_FILTRO_VALE,
  type AlertaValeDesconhecido,
  type CancelarValeEntrada,
  type LiberarReservaValeEntrada,
  type PaginaVales,
  type ReservaValeDetalhe,
  type SituacaoVale,
  type ValeDetalhe,
  type ValeResumo,
} from '@genesis/shared';
import {
  Alert,
  Anchor,
  Badge,
  Button,
  Group,
  SimpleGrid,
  Skeleton,
  Stack,
  Table,
  Tabs,
  Text,
  Title,
} from '@mantine/core';
import { useDocumentTitle } from '@mantine/hooks';
import { notifications } from '@mantine/notifications';
import { IconAlertTriangle, IconArrowLeft, IconBan, IconLockOpen } from '@tabler/icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { Link, useParams } from 'react-router';
import { segmento } from '../../api/caminho';
import { apiErp } from '../../api/clientes';
import { query } from '../../api/http';
import { usePode } from '../../auth/permissoes';
import { Historico } from '../../componentes/FormularioEntidade';
import { Listagem, type ConfigListagem } from '../../componentes/listagem/Listagem';
import { formatarData, formatarDataHora, formatarInteiro } from '../../util/formato';
import { ListaAlertasVendas, ModalMotivo } from './AlertasVendas';
import { Bloco, Campo, reais, useOpcoesLojas } from './comum';

export const ROTA_VALES = '/vendas/vales';

const CORES_SITUACAO: Record<SituacaoVale, string> = {
  ativo: 'green',
  vencido: 'orange',
  utilizado: 'gray',
  saldo_negativo: 'red',
  cancelado: 'red',
};

export function BadgeSituacaoVale({ situacao }: { situacao: SituacaoVale }) {
  return (
    <Badge variant="light" color={CORES_SITUACAO[situacao]}>
      {ROTULOS_SITUACAO_VALE[situacao]}
    </Badge>
  );
}

const caixa = (n: number | null) =>
  n === null ? 'ERP' : n === 0 ? 'Cx 00 (ERP)' : `Cx ${String(n).padStart(2, '0')}`;

/**
 * Vendas › Vales (ERP 15.4.4; Fase 3, F3-B50; D88; README do ERP › decisão 121): os vales emitidos pelos caixas e pelo
 * ERP, pela loja de emissão, com a situação derivada (o vencido com saldo continua com o saldo, D88) e o saldo em aberto
 * do filtro no rodapé. O código lido pelo leitor (`VC…`) acha o vale exato. Acima da lista, os vales ainda
 * desconhecidos que um caixa usou (`VALE_DESCONHECIDO`), com o "Ciente".
 */
export function ListaVales() {
  const lojas = useOpcoesLojas();
  const config = useMemo<ConfigListagem<ValeResumo>>(
    () => ({
      recurso: 'vales',
      titulo: 'Vales',
      ordenacaoPadrao: 'emissao:desc',
      permissaoNovo: null,
      rotaEdicao: (v) => `${ROTA_VALES}/${v.id}`,
      chaveLinha: (v) => v.id,
      filtros: [
        { campo: 'codigo', rotulo: 'Código', tipo: 'texto', placeholder: 'VC010200000015 ou um trecho' },
        { campo: 'cliente', rotulo: 'Cliente', tipo: 'texto', placeholder: 'Nome ou CPF/CNPJ' },
        {
          campo: 'lojaId',
          rotulo: 'Loja de emissão',
          tipo: 'loja',
          placeholder: 'Todas as lojas',
          opcoes: lojas,
        },
        {
          campo: 'situacao',
          rotulo: 'Situação',
          tipo: 'selecao',
          padrao: 'todas',
          opcoes: SITUACOES_FILTRO_VALE.map((s) => ({
            value: s,
            label: s === 'todas' ? 'Todas' : ROTULOS_SITUACAO_VALE[s],
          })),
        },
        {
          campo: 'tipo',
          rotulo: 'Tipo',
          tipo: 'selecao',
          opcoes: Object.entries(ROTULOS_TIPO_VALE).map(([value, label]) => ({ value, label })),
        },
        { campo: 'dataInicial', rotulo: 'Emitido a partir de', tipo: 'data' },
        { campo: 'dataFinal', rotulo: 'Emitido até', tipo: 'data' },
      ],
      colunas: [
        { campo: 'codigo', rotulo: 'Código', ordenavel: true, formato: (v) => v.codigo },
        {
          campo: 'cliente',
          rotulo: 'Cliente',
          ordenavel: true,
          formato: (v) => v.pessoaNome ?? 'Sem cliente',
        },
        { campo: 'tipo', rotulo: 'Tipo', formato: (v) => ROTULOS_TIPO_VALE[v.tipo] ?? v.tipo },
        {
          campo: 'emissao',
          rotulo: 'Emissão',
          ordenavel: true,
          formato: (v) => formatarDataHora(v.emitidoEm),
        },
        {
          campo: 'loja',
          rotulo: 'Loja / Caixa',
          ordenavel: true,
          formato: (v) => `${v.lojaCodigo} - ${v.lojaNome} · ${caixa(v.numeroCaixa)}`,
        },
        {
          campo: 'valor',
          rotulo: 'Valor',
          ordenavel: true,
          alinhamento: 'right',
          formato: (v) => reais(v.valorOriginal),
        },
        {
          campo: 'saldo',
          rotulo: 'Saldo',
          ordenavel: true,
          alinhamento: 'right',
          formato: (v) => reais(v.saldo),
        },
        {
          campo: 'validade',
          rotulo: 'Validade',
          ordenavel: true,
          formato: (v) => formatarData(v.validade),
        },
        {
          campo: 'situacao',
          rotulo: 'Situação',
          ordenavel: true,
          formato: (v) => <BadgeSituacaoVale situacao={v.situacao} />,
        },
      ],
      buscar: (params, sinal) => apiErp.get<PaginaVales>(`/vales${query(params)}`, { sinal }),
      rodape: (p) => {
        const t = (p as PaginaVales).totais;
        return (
          <Group justify="flex-end" gap="xl" data-testid="totais-vales">
            <Text size="sm">
              Vales: <b>{formatarInteiro(t.quantidade)}</b>
            </Text>
            <Text size="sm">
              Saldo em aberto (ativos e vencidos com saldo): <b>{reais(t.saldoEmAberto)}</b>
            </Text>
          </Group>
        );
      },
    }),
    [lojas],
  );
  return (
    <Stack gap="md">
      <ValesDesconhecidos />
      <Listagem config={config} />
    </Stack>
  );
}

/** Os `VALE_DESCONHECIDO` abertos das lojas do usuário (avisos): somem com o "Ciente" ou quando o vale chega. */
function ValesDesconhecidos() {
  const r = useQuery({
    queryKey: ['vales', 'alertas'],
    queryFn: ({ signal }) => apiErp.get<AlertaValeDesconhecido[]>('/vales/alertas', { sinal: signal }),
  });
  if (!r.data?.length) return null;
  return (
    <ListaAlertasVendas
      titulo={`Vales ainda desconhecidos usados nos caixas (${r.data.length})`}
      alertas={r.data}
      base="/vales"
      invalidar={[['vales', 'alertas']]}
    />
  );
}

type AbaVale = 'dados' | 'extrato' | 'reservas' | 'historico';

/**
 * O vale (ERP 15.4.4): os dados (origem, cliente, valores e o que as reservas prendem), os alertas com o "Ciente", o
 * extrato com o saldo depois de cada movimento, as reservas dos caixas online (a ativa presa por um caixa parado se
 * libera com o motivo) e o histórico. "Cancelar vale" (`vendas.cancelar`, com o motivo) zera o saldo, libera as reservas
 * e desce aos caixas; o vale com saldo negativo não se cancela (o alerta se resolve com o "Ciente"). Os 4 dígitos de
 * conferência nunca aparecem: só se o vale os tem.
 */
export function DetalheVale() {
  const { id } = useParams();
  const pode = usePode();
  const queryClient = useQueryClient();
  const [aba, setAba] = useState<AbaVale>('dados');
  const [cancelando, setCancelando] = useState(false);
  const [liberando, setLiberando] = useState<ReservaValeDetalhe | null>(null);
  const chave = ['vale', id];
  const r = useQuery({
    queryKey: chave,
    queryFn: ({ signal }) => apiErp.get<ValeDetalhe>(`/vales/${segmento(id)}`, { sinal: signal }),
    enabled: !!id,
  });
  const aoGravar = (d: ValeDetalhe, mensagem: string) => {
    queryClient.setQueryData(chave, d);
    void queryClient.invalidateQueries({ queryKey: ['listagem', 'vales'] });
    void queryClient.invalidateQueries({ queryKey: ['auditoria', 'vales', d.id] });
    notifications.show({ color: 'green', message: mensagem });
  };
  const cancelar = useMutation({
    mutationFn: (motivo: string) =>
      apiErp.post<ValeDetalhe>(`/vales/${segmento(id)}/cancelar`, { motivo } satisfies CancelarValeEntrada),
    onSuccess: (d) => {
      aoGravar(d, `Vale ${d.codigo} cancelado.`);
      setCancelando(false);
    },
    onError: () => void queryClient.invalidateQueries({ queryKey: chave }),
  });
  const liberar = useMutation({
    mutationFn: ({ reservaId, motivo }: LiberarReservaValeEntrada) =>
      apiErp.post<ValeDetalhe>(`/vales/${segmento(id)}/liberar-reserva`, {
        reservaId,
        motivo,
      } satisfies LiberarReservaValeEntrada),
    onSuccess: (d) => {
      aoGravar(d, 'Reserva liberada.');
      setLiberando(null);
    },
    onError: () => void queryClient.invalidateQueries({ queryKey: chave }),
  });
  const v = r.data;
  useDocumentTitle(`${v ? `Vale ${v.codigo}` : 'Vale'} · GenesisPDV`);
  if (r.isError) return <Alert color="red">{(r.error as Error).message}</Alert>;
  if (!v) return <Skeleton h={300} />;
  // Cancelar e liberar reserva só na loja de emissão (o detalhe também abre pela loja de um alerta ou de um caixa que
  // usou o vale, para ver e dar o "Ciente").
  const podeCancelar = pode('vendas.cancelar') && v.lojaEmissaoPermitida;
  // As reservas em uso (o caixa já gravou o pagamento e a venda ainda não chegou): o cancelamento é recusado.
  const emUso = v.reservas.filter((rs) => rs.status === 'ativa' && rs.emUsoDesde);
  const valorEmUso = emUso.reduce((soma, rs) => soma + Number(rs.valor), 0).toFixed(2);
  return (
    <Stack gap="md">
      <Anchor component={Link} to={ROTA_VALES} size="sm">
        <Group gap={4}>
          <IconArrowLeft size={14} /> Vales
        </Group>
      </Anchor>
      <Group gap="xs">
        <Title order={2} size="h3">
          Vale {v.codigo}
        </Title>
        <BadgeSituacaoVale situacao={v.situacao} />
        {podeCancelar && v.status !== 'cancelado' && Number(v.saldo) >= 0 && (
          <Button
            ml="auto"
            color="red"
            variant="light"
            leftSection={<IconBan size={16} />}
            onClick={() => setCancelando(true)}
          >
            Cancelar vale
          </Button>
        )}
      </Group>
      {v.status === 'cancelado' && (
        <Alert color="red" icon={<IconAlertTriangle size={18} />} title="Vale cancelado">
          {formatarDataHora(v.canceladoEm)}
          {v.canceladoPorNome ? ` por ${v.canceladoPorNome}` : ''}. Motivo: {v.motivoCancelamento ?? '—'}
        </Alert>
      )}
      {v.situacao === 'saldo_negativo' && (
        <Alert color="red" icon={<IconAlertTriangle size={18} />}>
          O vale foi usado acima do que valia (caixas sem internet). Combine a diferença com o cliente e
          marque o alerta como ciente; o alerta também fecha sozinho quando o saldo volta a zero ou mais.
        </Alert>
      )}
      <ListaAlertasVendas alertas={v.alertas} base="/vales" invalidar={[chave]} />
      <Tabs value={aba} onChange={(a) => setAba((a as AbaVale | null) ?? 'dados')}>
        <Tabs.List>
          <Tabs.Tab value="dados">Dados gerais</Tabs.Tab>
          <Tabs.Tab value="extrato">Extrato ({v.movimentos.length})</Tabs.Tab>
          <Tabs.Tab value="reservas">Reservas ({v.reservas.length})</Tabs.Tab>
          <Tabs.Tab value="historico">Histórico</Tabs.Tab>
        </Tabs.List>
        <Tabs.Panel value="dados" pt="md">
          <SimpleGrid cols={{ base: 1, md: 3 }}>
            <Bloco titulo="Vale">
              <Campo rotulo="Código">{v.codigo}</Campo>
              <Campo rotulo="Tipo">{ROTULOS_TIPO_VALE[v.tipo] ?? v.tipo}</Campo>
              <Campo rotulo="Origem">
                {ROTULOS_ORIGEM_VALE[v.origemTipo] ?? v.origemTipo}
                {v.origemVendaId && (
                  <>
                    {' · '}
                    <Anchor component={Link} to={`/vendas/${v.origemVendaId}`} size="sm">
                      {v.origemVendaNumero ?? 'venda'}
                    </Anchor>
                  </>
                )}
              </Campo>
              <Campo rotulo="Emissão">{formatarDataHora(v.emitidoEm)}</Campo>
              <Campo rotulo="Emitido por">{v.emitidoPorNome ?? '—'}</Campo>
              <Campo rotulo="Validade">{formatarData(v.validade)}</Campo>
              <Campo rotulo="Conferência (4 dígitos)">{v.comConferencia ? 'Sim' : 'Não'}</Campo>
            </Bloco>
            <Bloco titulo="Loja e caixa">
              <Campo rotulo="Loja de emissão">
                {v.lojaCodigo} - {v.lojaNome}
              </Campo>
              <Campo rotulo="Caixa">{caixa(v.numeroCaixa)}</Campo>
              <Campo rotulo="Terminal">{v.terminalEmissaoDescricao ?? '—'}</Campo>
              <Campo rotulo="Cliente">
                {v.pessoaId && pode('pessoas.ver') ? (
                  <Anchor component={Link} to={`/pessoas/${v.pessoaId}`} size="sm">
                    {v.pessoaNome}
                  </Anchor>
                ) : (
                  (v.pessoaNome ?? 'Sem cliente')
                )}
              </Campo>
            </Bloco>
            <Bloco titulo="Valores">
              <Campo rotulo="Valor original">{reais(v.valorOriginal)}</Campo>
              <Campo rotulo="Saldo">
                <b>{reais(v.saldo)}</b>
              </Campo>
              <Campo rotulo="Reservado nos caixas">{reais(v.reservado)}</Campo>
            </Bloco>
          </SimpleGrid>
        </Tabs.Panel>
        <Tabs.Panel value="extrato" pt="md">
          <Table.ScrollContainer minWidth={720}>
            <Table striped aria-label="Extrato do vale">
              <Table.Thead>
                <Table.Tr>
                  <Table.Th>Data</Table.Th>
                  <Table.Th>Movimento</Table.Th>
                  <Table.Th>Documento</Table.Th>
                  <Table.Th>Onde</Table.Th>
                  <Table.Th>Usuário</Table.Th>
                  <Table.Th ta="right">Valor</Table.Th>
                  <Table.Th ta="right">Saldo</Table.Th>
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {v.movimentos.map((m) => (
                  <Table.Tr key={m.id}>
                    <Table.Td>{formatarDataHora(m.ocorridoEm)}</Table.Td>
                    <Table.Td>{ROTULOS_MOVIMENTO_VALE[m.tipo] ?? m.tipo}</Table.Td>
                    <Table.Td>
                      {m.vendaId ? (
                        <Anchor component={Link} to={`/vendas/${m.vendaId}`} size="sm">
                          {m.vendaNumero ?? 'Venda'}
                        </Anchor>
                      ) : m.trocaId ? (
                        <Anchor component={Link} to={`/vendas/trocas/${m.trocaId}`} size="sm">
                          Troca
                        </Anchor>
                      ) : (
                        '—'
                      )}
                    </Table.Td>
                    <Table.Td>
                      {m.lojaNome ? `${m.lojaNome} · ` : ''}
                      {caixa(m.numeroCaixa)}
                    </Table.Td>
                    <Table.Td>{m.usuarioNome ?? '—'}</Table.Td>
                    <Table.Td ta="right">{reais(m.valor)}</Table.Td>
                    <Table.Td ta="right">{reais(m.saldoApos)}</Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          </Table.ScrollContainer>
        </Tabs.Panel>
        <Tabs.Panel value="reservas" pt="md">
          {v.reservas.length === 0 ? (
            <Text c="dimmed" size="sm">
              Nenhuma reserva: o vale não foi consultado por um caixa online.
            </Text>
          ) : (
            <Table.ScrollContainer minWidth={720}>
              <Table striped aria-label="Reservas do vale">
                <Table.Thead>
                  <Table.Tr>
                    <Table.Th>Criada</Table.Th>
                    <Table.Th>Caixa</Table.Th>
                    <Table.Th ta="right">Valor</Table.Th>
                    <Table.Th>Situação</Table.Th>
                    <Table.Th>Expira</Table.Th>
                    <Table.Th />
                  </Table.Tr>
                </Table.Thead>
                <Table.Tbody>
                  {v.reservas.map((rs) => (
                    <Table.Tr key={rs.id}>
                      <Table.Td>{formatarDataHora(rs.criadaEm)}</Table.Td>
                      <Table.Td>
                        {rs.lojaNome ? `${rs.lojaNome} · ` : ''}
                        {caixa(rs.numeroCaixa)}
                        {rs.terminalDescricao ? ` (${rs.terminalDescricao})` : ''}
                      </Table.Td>
                      <Table.Td ta="right">{reais(rs.valor)}</Table.Td>
                      <Table.Td>
                        {ROTULOS_STATUS_RESERVA_VALE[rs.status] ?? rs.status}
                        {rs.status === 'ativa' && rs.emUsoDesde ? ' (em uso no caixa)' : ''}
                      </Table.Td>
                      <Table.Td>{formatarDataHora(rs.expiraEm)}</Table.Td>
                      <Table.Td ta="right">
                        {rs.status === 'ativa' && podeCancelar && (
                          <Button
                            size="xs"
                            variant="light"
                            color="orange"
                            leftSection={<IconLockOpen size={14} />}
                            onClick={() => setLiberando(rs)}
                          >
                            Liberar reserva
                          </Button>
                        )}
                      </Table.Td>
                    </Table.Tr>
                  ))}
                </Table.Tbody>
              </Table>
            </Table.ScrollContainer>
          )}
        </Tabs.Panel>
        <Tabs.Panel value="historico" pt="md">
          {aba === 'historico' && <Historico entidade="vales" registroId={v.id} />}
        </Tabs.Panel>
      </Tabs>
      <ModalMotivo
        aberto={cancelando}
        titulo={`Cancelar o vale ${v.codigo}`}
        texto={
          emUso.length
            ? `Um caixa já gravou ${reais(valorEmUso)} pagos com este vale e ainda não enviou a venda (reserva em uso): esse valor já foi gasto, e o cancelamento será recusado. Espere o caixa sincronizar ou, se ele não vai mais sincronizar, libere a reserva na aba Reservas antes.`
            : `O saldo (${reais(v.saldo)}) vai a zero, as reservas dos caixas são liberadas e os caixas passam a recusar o vale. Um caixa sem internet que o use depois abre um alerta crítico.`
        }
        rotuloBotao="Cancelar vale"
        minimo={MOTIVO_ACAO_VALE_MIN}
        maximo={MOTIVO_ACAO_VALE_MAX}
        pendente={cancelar.isPending}
        erro={cancelar.error as Error | null}
        aoConfirmar={(motivo) => cancelar.mutate(motivo)}
        aoFechar={() => {
          cancelar.reset();
          setCancelando(false);
        }}
      />
      <ModalMotivo
        aberto={liberando !== null}
        titulo="Liberar a reserva do vale"
        texto={`Os ${reais(liberando?.valor)} presos por ${caixa(liberando?.numeroCaixa ?? null)} voltam a ficar disponíveis. Use quando o caixa travou ou a venda foi abandonada; se o caixa ainda gravar a venda, o saldo pode ficar negativo.`}
        rotuloBotao="Liberar reserva"
        minimo={MOTIVO_ACAO_VALE_MIN}
        maximo={MOTIVO_ACAO_VALE_MAX}
        pendente={liberar.isPending}
        erro={liberar.error as Error | null}
        aoConfirmar={(motivo) => liberando && liberar.mutate({ reservaId: liberando.id, motivo })}
        aoFechar={() => {
          liberar.reset();
          setLiberando(null);
        }}
      />
    </Stack>
  );
}
