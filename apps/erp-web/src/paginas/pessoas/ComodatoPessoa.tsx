import { ROTULOS_MOVIMENTO_COMODATO, type ComodatoPessoa } from '@genesis/shared';
import { Anchor, Paper, Skeleton, Stack, Table, Text } from '@mantine/core';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { segmento } from '../../api/caminho';
import { apiErp } from '../../api/clientes';
import { usePode } from '../../auth/permissoes';
import { formatarDecimal } from '../../componentes/grade/decimal';
import { formatarDataHora } from '../../util/formato';

const qtd = (v: string) => formatarDecimal(Number(v), 0);

/**
 * Os cascos em comodato da pessoa (F3-B39; F3-B50; README do ERP › decisão 121), na aba "Vendas e Financeiro": o saldo
 * por vasilhame (o que ela levou emprestado e ainda não devolveu) e o extrato (empréstimo na venda, devolução no caixa,
 * estorno no cancelamento), com o link da venda. Só leitura; o extrato é das lojas do usuário, o saldo é da pessoa.
 */
export function ComodatoDaPessoa({ pessoaId }: { pessoaId: string }) {
  const pode = usePode();
  const r = useQuery({
    queryKey: ['pessoa-comodato', pessoaId],
    queryFn: ({ signal }) =>
      apiErp.get<ComodatoPessoa>(`/pessoas/${segmento(pessoaId)}/comodato`, { sinal: signal }),
  });
  if (r.isError) return null;
  if (!r.data) return <Skeleton h={60} />;
  const { saldos, movimentos } = r.data;
  if (saldos.length === 0 && movimentos.length === 0) return null;
  return (
    <Paper withBorder p="sm" radius="md" data-testid="comodato-pessoa">
      <Stack gap="xs">
        <Text fw={600} size="sm">
          Cascos em comodato
        </Text>
        {saldos.length === 0 ? (
          <Text size="sm" c="dimmed">
            Nenhum casco emprestado no momento.
          </Text>
        ) : (
          <Table aria-label="Cascos em comodato">
            <Table.Thead>
              <Table.Tr>
                <Table.Th>Vasilhame</Table.Th>
                <Table.Th ta="right">Com o cliente</Table.Th>
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {saldos.map((s) => (
                <Table.Tr key={s.produtoId}>
                  <Table.Td>
                    {s.produtoCodigo ? `${s.produtoCodigo} - ` : ''}
                    {s.produtoNome}
                  </Table.Td>
                  <Table.Td ta="right">{qtd(s.quantidade)}</Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
        )}
        {movimentos.length > 0 && (
          <Table.ScrollContainer minWidth={640}>
            <Table striped aria-label="Extrato do comodato">
              <Table.Thead>
                <Table.Tr>
                  <Table.Th>Data</Table.Th>
                  <Table.Th>Movimento</Table.Th>
                  <Table.Th>Vasilhame</Table.Th>
                  <Table.Th ta="right">Quantidade</Table.Th>
                  <Table.Th>Onde</Table.Th>
                  <Table.Th>Venda</Table.Th>
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {movimentos.map((m) => (
                  <Table.Tr key={m.id}>
                    <Table.Td>{formatarDataHora(m.ocorridoEm)}</Table.Td>
                    <Table.Td>{ROTULOS_MOVIMENTO_COMODATO[m.tipo] ?? m.tipo}</Table.Td>
                    <Table.Td>{m.produtoNome}</Table.Td>
                    <Table.Td ta="right">{qtd(m.quantidade)}</Table.Td>
                    <Table.Td>
                      {m.lojaNome}
                      {m.numeroCaixa !== null ? ` · Cx ${String(m.numeroCaixa).padStart(2, '0')}` : ''}
                      {m.operadorNome ? ` · ${m.operadorNome}` : ''}
                    </Table.Td>
                    <Table.Td>
                      {m.vendaId && pode('vendas.ver') ? (
                        <Anchor component={Link} to={`/vendas/${m.vendaId}`} size="sm">
                          {m.vendaNumero ?? 'Venda'}
                        </Anchor>
                      ) : (
                        (m.vendaNumero ?? '—')
                      )}
                    </Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          </Table.ScrollContainer>
        )}
      </Stack>
    </Paper>
  );
}
