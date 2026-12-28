import {
  dec,
  decTexto,
  ROTULOS_DESTINO_ITEM_TROCA,
  ROTULOS_RESOLUCAO_TROCA,
  type TrocaDetalhe,
} from '@genesis/shared';
import {
  Alert,
  Anchor,
  Badge,
  Button,
  Group,
  Paper,
  Skeleton,
  Stack,
  Table,
  Text,
  Title,
} from '@mantine/core';
import { useDocumentTitle } from '@mantine/hooks';
import { IconArrowLeft, IconBan } from '@tabler/icons-react';
import { useQuery, type QueryKey } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useParams } from 'react-router';
import { segmento } from '../../api/caminho';
import { apiErp } from '../../api/clientes';
import { usePode } from '../../auth/permissoes';
import { Historico } from '../../componentes/FormularioEntidade';
import { formatarDecimal } from '../../componentes/grade/decimal';
import { formatarDataHora } from '../../util/formato';
import { ListaAlertasVendas } from './AlertasVendas';
import { ModalCancelarDevolucao } from './DevolverVenda';
import { reais } from './comum';

const qtd = (v: string) => formatarDecimal(Number(v), 3);

/**
 * Uma troca ou devolução (MD 3.13.1; F3-B50; README do ERP › decisão 121): o cabeçalho (caixa, operador, quem
 * autorizou, resolução, o vale e a venda nova da troca imediata), os itens com o destino (estoque ou avaria) e os
 * alertas da troca (avisos, D231) com o "Ciente". Usado no bloco "Trocas" do detalhe da venda e na página da troca.
 * Desde o F3-B59, a devolução feita no ERP ainda registrada tem o "Cancelar devolução" (`vendas.cancelar` e
 * `vendas.ver`); a troca do caixa não se cancela pelo ERP.
 */
export function CartaoTroca({
  troca: t,
  vendaAtualId,
  invalidar,
}: {
  troca: TrocaDetalhe;
  /** A venda em que o cartão aparece (o link dela some; o da outra venda da troca fica). */
  vendaAtualId?: string;
  invalidar: QueryKey[];
}) {
  const pode = usePode();
  const [cancelando, setCancelando] = useState(false);
  const abatido = t.valorAPrazoAbatido && dec(t.valorAPrazoAbatido).gt(0) ? t.valorAPrazoAbatido : null;
  const volta = abatido ? decTexto(dec(t.valorTotal).minus(abatido), 2) : t.valorTotal;
  const cancelavel =
    t.origem === 'erp' &&
    t.status === 'registrada' &&
    !!t.vendaOrigemId &&
    pode('vendas.cancelar') &&
    pode('vendas.ver');
  const linkVenda = (id: string | null, numero: string | null) =>
    id && id !== vendaAtualId ? (
      <Anchor component={Link} to={`/vendas/${id}`} size="sm">
        {numero ?? 'venda'}
      </Anchor>
    ) : (
      (numero ?? '—')
    );
  return (
    <Paper withBorder p="sm" radius="md" data-testid="troca">
      <Stack gap="xs">
        <Group gap="xs">
          <Anchor component={Link} to={`/vendas/trocas/${t.id}`} fw={600} size="sm">
            Troca {t.codigo ?? ''}
          </Anchor>
          <Badge size="sm" variant="light" color={t.status === 'cancelada' ? 'red' : 'blue'}>
            {t.status === 'cancelada' ? 'Cancelada' : 'Registrada'}
          </Badge>
          <Badge size="sm" variant="light" color="gray">
            {t.origem === 'erp' ? 'ERP' : `Cx ${String(t.numeroCaixa).padStart(2, '0')}`}
          </Badge>
          <Text size="sm" c="dimmed">
            {formatarDataHora(t.ocorridaEm)} · {t.lojaNome}
          </Text>
          {cancelavel && (
            <Button
              size="compact-sm"
              color="red"
              variant="subtle"
              ml="auto"
              leftSection={<IconBan size={14} />}
              onClick={() => setCancelando(true)}
            >
              Cancelar devolução
            </Button>
          )}
        </Group>
        {cancelavel && (
          <ModalCancelarDevolucao troca={t} aberto={cancelando} aoFechar={() => setCancelando(false)} />
        )}
        <Text size="sm">
          {abatido ? (
            // Decisão 287 da API: a parte que abateu o a prazo da venda do ERP não voltou ao cliente.
            <span data-testid="a-prazo-abatido">
              Devolvido: <b>{reais(t.valorTotal)}</b>
              {` · ${reais(abatido)} abatidos do a prazo · `}
              {dec(volta).gt(0) ? (
                <>
                  {ROTULOS_RESOLUCAO_TROCA[t.resolucao] ?? t.resolucao}: <b>{reais(volta)}</b>
                </>
              ) : (
                'nada voltou ao cliente'
              )}
            </span>
          ) : (
            <>
              {ROTULOS_RESOLUCAO_TROCA[t.resolucao] ?? t.resolucao}: <b>{reais(t.valorTotal)}</b>
            </>
          )}
          {t.valeId && (
            <>
              {' · vale '}
              {pode('vendas.ver') ? (
                <Anchor component={Link} to={`/vendas/vales/${t.valeId}`} size="sm">
                  {t.valeCodigo ?? 'vale'}
                </Anchor>
              ) : (
                (t.valeCodigo ?? '')
              )}
            </>
          )}
        </Text>
        <Text size="sm" c="dimmed">
          Venda de origem: {t.semVendaOrigem ? 'sem cupom' : linkVenda(t.vendaOrigemId, t.vendaOrigemNumero)}
          {t.vendaNovaId && <> · venda nova: {linkVenda(t.vendaNovaId, t.vendaNovaNumero)}</>}
          {' · '}operador {t.operadorNome ?? '—'}
          {t.autorizadoPorNome ? `, autorizado por ${t.autorizadoPorNome}` : ''}
          {t.clienteNome ? ` · cliente ${t.clienteNome}` : ''}
        </Text>
        <Text size="sm">Motivo: {t.motivo}</Text>
        {t.status === 'cancelada' && (
          <Text size="sm" c="red">
            Cancelada em {formatarDataHora(t.canceladaEm)}: {t.motivoCancelamento ?? '—'}
          </Text>
        )}
        <Table.ScrollContainer minWidth={560}>
          <Table aria-label={`Itens da troca ${t.codigo ?? ''}`}>
            <Table.Thead>
              <Table.Tr>
                <Table.Th>Produto</Table.Th>
                <Table.Th ta="right">Quantidade</Table.Th>
                <Table.Th ta="right">Valor</Table.Th>
                <Table.Th>Destino</Table.Th>
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {t.itens.map((i) => (
                <Table.Tr key={i.id}>
                  <Table.Td>
                    {i.produtoCodigo ? `${i.produtoCodigo} - ` : ''}
                    {i.produtoNome}
                    {i.motivo && (
                      <Text size="xs" c="dimmed">
                        {i.motivo}
                      </Text>
                    )}
                  </Table.Td>
                  <Table.Td ta="right">{qtd(i.quantidade)}</Table.Td>
                  <Table.Td ta="right">{reais(i.valorTotal)}</Table.Td>
                  <Table.Td>{ROTULOS_DESTINO_ITEM_TROCA[i.destino] ?? i.destino}</Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        </Table.ScrollContainer>
        <ListaAlertasVendas alertas={t.alertas} base="/vendas" invalidar={invalidar} />
      </Stack>
    </Paper>
  );
}

/** A página da troca (`/vendas/trocas/:id`, `vendas.ver`): o link da Auditoria e do extrato do vale. */
export function DetalheTroca() {
  const { id } = useParams();
  const chave = ['troca', id];
  const r = useQuery({
    queryKey: chave,
    queryFn: ({ signal }) => apiErp.get<TrocaDetalhe>(`/vendas/trocas/${segmento(id)}`, { sinal: signal }),
    enabled: !!id,
  });
  const t = r.data;
  useDocumentTitle(`${t ? `Troca ${t.codigo ?? ''}` : 'Troca'} · GenesisPDV`);
  if (r.isError) return <Alert color="red">{(r.error as Error).message}</Alert>;
  if (!t) return <Skeleton h={300} />;
  return (
    <Stack gap="md">
      <Anchor component={Link} to={t.vendaOrigemId ? `/vendas/${t.vendaOrigemId}` : '/vendas'} size="sm">
        <Group gap={4}>
          <IconArrowLeft size={14} /> {t.vendaOrigemId ? `Venda ${t.vendaOrigemNumero ?? ''}` : 'Vendas'}
        </Group>
      </Anchor>
      <Title order={2} size="h3">
        Troca {t.codigo ?? ''}
      </Title>
      <CartaoTroca troca={t} invalidar={[chave]} />
      <Historico entidade="trocas" registroId={t.id} />
    </Stack>
  );
}
