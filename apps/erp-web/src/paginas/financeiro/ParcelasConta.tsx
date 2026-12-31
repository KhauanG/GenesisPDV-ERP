import {
  cancelamentoParcelaSchema,
  ROTULOS_ORIGEM_BAIXA,
  validarDigitado,
  type BaixaParcelaDetalhe,
  type ContaFinanceiraDetalhe,
  type ParcelaContaDetalhe,
  type TipoContaFinanceira,
} from '@genesis/shared';
import { Anchor, Badge, Button, Group, Modal, Stack, Table, Text, TextInput } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useMutation } from '@tanstack/react-query';
import { Fragment, useState } from 'react';
import { Link } from 'react-router';
import { segmento } from '../../api/caminho';
import { apiErp } from '../../api/clientes';
import { ErroRequisicao } from '../../api/http';
import { usePode } from '../../auth/permissoes';
import { errosDaApi } from '../../util/erros';
import { formatarData } from '../../util/formato';
import { reais } from '../vendas/comum';
import { API_CONTAS, BadgeSituacao, recursoConta, ROTA_CONTAS } from './contas-comum';
import { imprimirReciboBaixa, ModalBaixa, type ParcelaParaBaixa } from './ModalBaixa';
import { ModalEstorno } from './ModalEstorno';

/**
 * A aba **Parcelas e baixas** da conta gravada (Fase 4, F4-B9; ERP 14.2 "Botões", 14.4; README do ERP › decisão 142):
 * cada parcela com o pago, o saldo e a situação, os botões **Baixar** (`*.baixar`, com saldo e em aberto),
 * **Cancelar parcela** (`*.excluir`, sem baixa válida, em aberto, nunca a da integração) e, em cada baixa, **Imprimir
 * recibo** (`*.ver`) e **Estornar baixa** (`*.estornar`; nunca o estorno, a já estornada nem a automática da
 * integração). As baixas estornadas e os estornos ficam na lista (nada se apaga).
 */

const ABERTAS: readonly string[] = ['em_aberto', 'parcial', 'boleto_enviado'];
export const parcelaBaixavel = (p: Pick<ParcelaContaDetalhe, 'situacao' | 'saldo'>) =>
  ABERTAS.includes(p.situacao) && Number(p.saldo) > 0;

export function ParcelasConta({
  tipo,
  conta,
  aoMudar,
}: {
  tipo: TipoContaFinanceira;
  conta: ContaFinanceiraDetalhe;
  /** A conta devolvida por uma ação (o cancelamento devolve o detalhe novo). */
  aoMudar: (d: ContaFinanceiraDetalhe) => void;
}) {
  const pode = usePode();
  const recurso = recursoConta(tipo);
  const [baixar, setBaixar] = useState<ParcelaParaBaixa | null>(null);
  const [estornar, setEstornar] = useState<BaixaParcelaDetalhe | null>(null);
  const [cancelar, setCancelar] = useState<ParcelaContaDetalhe | null>(null);
  const podeBaixar = pode(`${recurso}.baixar`);
  const podeEstornar = pode(`${recurso}.estornar`);
  const podeCancelar = pode(`${recurso}.excluir`) && conta.edicao.cancelar;

  return (
    <Stack gap="sm">
      <Table withTableBorder data-testid="parcelas-conta">
        <Table.Thead>
          <Table.Tr>
            <Table.Th>Parcela</Table.Th>
            <Table.Th>Vencimento</Table.Th>
            <Table.Th ta="right">Líquido</Table.Th>
            <Table.Th ta="right">Pago</Table.Th>
            <Table.Th ta="right">Saldo</Table.Th>
            <Table.Th>Situação</Table.Th>
            <Table.Th />
          </Table.Tr>
        </Table.Thead>
        <Table.Tbody>
          {conta.parcelas.map((p) => (
            <Fragment key={p.id}>
              <Table.Tr>
                <Table.Td>
                  {p.numero}/{p.quantidadeParcelas}
                </Table.Td>
                <Table.Td>{formatarData(p.vencimento)}</Table.Td>
                <Table.Td ta="right">{reais(p.valorLiquido)}</Table.Td>
                <Table.Td ta="right">{reais(p.valorPago)}</Table.Td>
                <Table.Td ta="right">{reais(p.saldo)}</Table.Td>
                <Table.Td>
                  <Stack gap={2}>
                    <BadgeSituacao situacao={p.situacaoExibida} />
                    {p.renegociadaEmContaId && (
                      <Anchor
                        component={Link}
                        to={`${ROTA_CONTAS[tipo]}/${p.renegociadaEmContaId}`}
                        size="xs"
                      >
                        Na conta {p.renegociadaEmContaCodigo}
                      </Anchor>
                    )}
                    {p.motivoCancelamento && (
                      <Text size="xs" c="dimmed">
                        {p.motivoCancelamento}
                      </Text>
                    )}
                  </Stack>
                </Table.Td>
                <Table.Td>
                  <Group gap={4} justify="flex-end" wrap="nowrap">
                    {podeBaixar && parcelaBaixavel(p) && (
                      <Button
                        size="compact-xs"
                        onClick={() =>
                          setBaixar({
                            parcelaId: p.id,
                            lojaId: conta.lojaId,
                            contaCodigo: conta.codigo,
                            numero: p.numero,
                            quantidadeParcelas: p.quantidadeParcelas,
                            saldo: p.saldo,
                          })
                        }
                      >
                        Baixar
                      </Button>
                    )}
                    {podeCancelar && p.situacao === 'em_aberto' && !p.comBaixa && (
                      <Button size="compact-xs" variant="default" color="red" onClick={() => setCancelar(p)}>
                        Cancelar parcela
                      </Button>
                    )}
                  </Group>
                </Table.Td>
              </Table.Tr>
              {p.baixas.length > 0 && (
                <Table.Tr>
                  <Table.Td colSpan={7} bg="var(--mantine-color-default-hover)">
                    <Table fz="xs" verticalSpacing={2}>
                      <Table.Tbody>
                        {p.baixas.map((b) => (
                          <Table.Tr key={b.id} c={b.estornada || b.estornoDeId ? 'dimmed' : undefined}>
                            <Table.Td>{formatarData(b.dataPagamento)}</Table.Td>
                            <Table.Td>
                              {b.estornoDeId ? 'Estorno' : (ROTULOS_ORIGEM_BAIXA[b.origem] ?? b.origem)}
                              {b.estornada && (
                                <Badge size="xs" color="gray" ml={4}>
                                  estornada
                                </Badge>
                              )}
                            </Table.Td>
                            <Table.Td ta="right">{reais(b.valorPago)}</Table.Td>
                            <Table.Td>
                              {[
                                Number(b.juros) ? `juros ${reais(b.juros)}` : null,
                                Number(b.multa) ? `multa ${reais(b.multa)}` : null,
                                Number(b.desconto) ? `desconto ${reais(b.desconto)}` : null,
                              ]
                                .filter(Boolean)
                                .join(' · ')}
                            </Table.Td>
                            <Table.Td>{b.contaCorrenteDescricao ?? '—'}</Table.Td>
                            <Table.Td>{b.formaPagamentoDescricao ?? ''}</Table.Td>
                            <Table.Td>{b.usuarioNome ?? ''}</Table.Td>
                            <Table.Td>
                              {b.motivoEstorno && <Text size="xs">Motivo: {b.motivoEstorno}</Text>}
                            </Table.Td>
                            <Table.Td>
                              <Group gap={4} justify="flex-end" wrap="nowrap">
                                {!b.estornoDeId && (
                                  <Button
                                    size="compact-xs"
                                    variant="default"
                                    onClick={() => void imprimirReciboBaixa(tipo, b.id)}
                                  >
                                    Imprimir recibo
                                  </Button>
                                )}
                                {podeEstornar && !b.estornada && !b.estornoDeId && !b.automatica && (
                                  <Button
                                    size="compact-xs"
                                    variant="default"
                                    color="red"
                                    onClick={() => setEstornar(b)}
                                  >
                                    Estornar baixa
                                  </Button>
                                )}
                              </Group>
                            </Table.Td>
                          </Table.Tr>
                        ))}
                      </Table.Tbody>
                    </Table>
                  </Table.Td>
                </Table.Tr>
              )}
            </Fragment>
          ))}
        </Table.Tbody>
      </Table>
      {conta.renegociadas.length > 0 && (
        <Stack gap={4}>
          <Text fw={600} size="sm">
            Parcelas renegociadas nesta conta
          </Text>
          {conta.renegociadas.map((r) => (
            <Text key={r.parcelaId} size="sm">
              <Anchor component={Link} to={`${ROTA_CONTAS[tipo]}/${r.contaId}`}>
                Conta {r.contaCodigo}
              </Anchor>{' '}
              · parcela {r.numero}/{r.quantidadeParcelas} · vencimento {formatarData(r.vencimento)} · saldo{' '}
              {reais(r.saldo)}
            </Text>
          ))}
        </Stack>
      )}
      {baixar && <ModalBaixa tipo={tipo} parcelas={[baixar]} aoFechar={() => setBaixar(null)} />}
      {estornar && <ModalEstorno tipo={tipo} baixa={estornar} aoFechar={() => setEstornar(null)} />}
      {cancelar && (
        <ModalCancelarParcela
          tipo={tipo}
          conta={conta}
          parcela={cancelar}
          aoFechar={() => setCancelar(null)}
          aoCancelar={aoMudar}
        />
      )}
    </Stack>
  );
}

/** O **Cancelar parcela** (ERP 14.2): o motivo é obrigatório (3 a 255) e fica na parcela. */
function ModalCancelarParcela(p: {
  tipo: TipoContaFinanceira;
  conta: ContaFinanceiraDetalhe;
  parcela: ParcelaContaDetalhe;
  aoFechar: () => void;
  aoCancelar: (d: ContaFinanceiraDetalhe) => void;
}) {
  const [motivo, setMotivo] = useState('');
  const [erroMotivo, setErroMotivo] = useState<string | undefined>();
  const [erro, setErro] = useState<string | null>(null);
  const cancelar = useMutation({
    mutationFn: (corpo: unknown) =>
      apiErp.post<ContaFinanceiraDetalhe>(
        `${API_CONTAS[p.tipo]}/${segmento(p.conta.id)}/parcelas/${segmento(p.parcela.id)}/cancelar`,
        corpo,
      ),
    onSuccess: (d) => {
      notifications.show({ color: 'green', message: `Parcela ${p.parcela.numero} cancelada.` });
      p.aoCancelar(d);
      p.aoFechar();
    },
    onError: (e) => {
      if (e instanceof ErroRequisicao && e.campos) setErroMotivo(errosDaApi(e.campos).motivo);
      setErro((e as Error).message);
    },
  });
  function salvar() {
    setErro(null);
    const corpo = { motivo, versao: p.parcela.versao };
    const r = validarDigitado(cancelamentoParcelaSchema, corpo);
    if (!r.success) {
      setErroMotivo(r.error.issues[0]?.message);
      return;
    }
    setErroMotivo(undefined);
    cancelar.mutate(corpo);
  }
  return (
    <Modal
      opened
      onClose={p.aoFechar}
      title={`Cancelar a parcela ${p.parcela.numero}/${p.parcela.quantidadeParcelas}`}
      centered
    >
      <Stack gap="sm">
        <Text size="sm">
          A parcela de {reais(p.parcela.valorLiquido)} com vencimento em {formatarData(p.parcela.vencimento)}{' '}
          sai do saldo da conta e fica na lista como Cancelada, com o motivo.
        </Text>
        <TextInput
          label="Motivo"
          required
          maxLength={255}
          value={motivo}
          onChange={(e) => setMotivo(e.currentTarget.value)}
          error={erroMotivo}
          data-autofocus
        />
        {erro && (
          <Text c="red" size="sm">
            {erro}
          </Text>
        )}
        <Group justify="flex-end">
          <Button variant="default" onClick={p.aoFechar}>
            Voltar
          </Button>
          <Button color="red" onClick={salvar} loading={cancelar.isPending}>
            Cancelar parcela
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
