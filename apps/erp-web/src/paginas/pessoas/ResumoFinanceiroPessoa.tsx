import {
  ROTULOS_SITUACAO_ORCAMENTO,
  ROTULOS_STATUS_NOTA_ENTRADA,
  ROTULOS_STATUS_RECEBIMENTO,
  ROTULOS_STATUS_VENDA,
  type ContasResumoPessoa,
  type ResumoFinanceiroPessoa,
  type StatusNotaEntrada,
  type StatusRecebimento,
  type TipoContaFinanceira,
  type TotaisPessoa,
} from '@genesis/shared';
import {
  Alert,
  Anchor,
  Badge,
  Checkbox,
  Group,
  Paper,
  SimpleGrid,
  Skeleton,
  Stack,
  Table,
  Text,
} from '@mantine/core';
import { IconAlertTriangle, IconInfoCircle } from '@tabler/icons-react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { segmento } from '../../api/caminho';
import { ListaAlertasVendas } from '../vendas/AlertasVendas';
import { apiErp } from '../../api/clientes';
import { query } from '../../api/http';
import { usePode } from '../../auth/permissoes';
import { useEu } from '../../auth/sessao';
import { formatarDecimal } from '../../componentes/grade/decimal';
import { formatarData, formatarInteiro } from '../../util/formato';
import { BadgeSituacao, ROTA_CONTAS } from '../financeiro/contas-comum';

/**
 * As abas "Vendas e Financeiro" e "Total" da ficha da pessoa (ERP 7.2; Fase 4, F4-B12; README do ERP › decisão 145),
 * só leitura e calculadas na hora pela API (`GET /pessoas/:id/resumo-financeiro` e `/totais`). Cada bloco aparece com
 * a sua permissão (a API manda `null` sem ela): o crédito e as contas a receber com `contas_receber.ver`, as contas a
 * pagar com `contas_pagar.ver`, os orçamentos com `orcamentos.ver`, os recebimentos e as NF-e com `recebimentos.ver` /
 * `notas_entrada.ver`. A loja de treino fica fora por padrão; o "Incluir loja de treino" aparece se a empresa tem uma.
 */

const reais = (v: string | number) => `R$ ${formatarDecimal(Number(v), 2)}`;

/** O filtro "Incluir loja de treino" da aba (só se a empresa tem loja de treino). */
function useTreinoDaAba(): { treino: boolean; controle: ReactNode } {
  const eu = useEu();
  const [treino, setTreino] = useState(false);
  const controle = eu.lojas.some((l) => l.treino) ? (
    <Checkbox
      label="Incluir loja de treino"
      checked={treino}
      onChange={(e) => setTreino(e.currentTarget.checked)}
    />
  ) : null;
  return { treino, controle };
}

/** O aviso de que as listas mostram só as lojas permitidas do usuário (o crédito é o de todas). */
function AvisoLojas({ parciais, credito }: { parciais: boolean; credito: boolean }) {
  if (!parciais) return null;
  return (
    <Text size="xs" c="dimmed">
      As listas mostram só as suas lojas.
      {credito ? ' O crédito é o da pessoa em todas as lojas, como no caixa.' : ''}
    </Text>
  );
}

function Bloco({ titulo, testid, children }: { titulo: string; testid: string; children: ReactNode }) {
  return (
    <Paper withBorder p="sm" radius="md" data-testid={testid}>
      <Stack gap="xs">
        <Text fw={600} size="sm">
          {titulo}
        </Text>
        {children}
      </Stack>
    </Paper>
  );
}

function Valor({ rotulo, valor, cor }: { rotulo: string; valor: string; cor?: string }) {
  return (
    <div>
      <Text size="xs" c="dimmed">
        {rotulo}
      </Text>
      <Text fw={600} c={cor}>
        {valor}
      </Text>
    </div>
  );
}

const TITULO_CONTAS: Record<TipoContaFinanceira, string> = {
  receber: 'Contas a receber em aberto',
  pagar: 'Contas a pagar em aberto',
};

function ContasDaPessoa({ tipo, contas }: { tipo: TipoContaFinanceira; contas: ContasResumoPessoa }) {
  return (
    <Bloco titulo={TITULO_CONTAS[tipo]} testid={`contas-${tipo}-pessoa`}>
      {contas.quantidade === 0 ? (
        <Text size="sm" c="dimmed">
          Nenhuma parcela em aberto.
        </Text>
      ) : (
        <>
          <Text size="sm">
            {formatarInteiro(contas.quantidade)} parcela(s) · saldo {reais(contas.saldo)} · atrasado{' '}
            <Text span c={Number(contas.atrasado) > 0 ? 'red' : undefined} fw={500}>
              {reais(contas.atrasado)}
            </Text>
          </Text>
          <Table.ScrollContainer minWidth={640}>
            <Table striped aria-label={TITULO_CONTAS[tipo]}>
              <Table.Thead>
                <Table.Tr>
                  <Table.Th>Vencimento</Table.Th>
                  <Table.Th>Conta</Table.Th>
                  <Table.Th>Loja</Table.Th>
                  <Table.Th ta="right">Valor</Table.Th>
                  <Table.Th ta="right">Saldo</Table.Th>
                  <Table.Th>Situação</Table.Th>
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {contas.itens.map((p) => (
                  <Table.Tr key={p.parcelaId}>
                    <Table.Td>
                      {formatarData(p.vencimento)}
                      {p.diasAtraso > 0 && (
                        <Text size="xs" c="red">
                          {formatarInteiro(p.diasAtraso)} dia(s) de atraso
                        </Text>
                      )}
                    </Table.Td>
                    <Table.Td>
                      <Anchor component={Link} to={`${ROTA_CONTAS[tipo]}/${p.contaId}`} size="sm">
                        {p.contaCodigo} - {p.descricao}
                      </Anchor>
                      <Text size="xs" c="dimmed">
                        Parcela {p.numero}/{p.quantidadeParcelas}
                        {p.documento ? ` · doc. ${p.documento}` : ''}
                      </Text>
                    </Table.Td>
                    <Table.Td>{p.lojaNome}</Table.Td>
                    <Table.Td ta="right">{reais(p.valorLiquido)}</Table.Td>
                    <Table.Td ta="right">{reais(p.saldo)}</Table.Td>
                    <Table.Td>
                      <BadgeSituacao situacao={p.situacaoExibida} />
                    </Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          </Table.ScrollContainer>
          {contas.quantidade > contas.itens.length && (
            <Text size="xs" c="dimmed">
              Mostrando as {formatarInteiro(contas.itens.length)} de vencimento mais antigo; as outras estão
              na listagem de contas.
            </Text>
          )}
        </>
      )}
    </Bloco>
  );
}

/** A aba "Vendas e Financeiro": crédito, contas, últimas vendas, orçamentos e, do fornecedor, as entradas. */
export function ResumoFinanceiroDaPessoa({ pessoaId }: { pessoaId: string }) {
  const pode = usePode();
  const { treino, controle } = useTreinoDaAba();
  const r = useQuery({
    queryKey: ['pessoa-resumo-financeiro', pessoaId, treino],
    queryFn: ({ signal }) =>
      apiErp.get<ResumoFinanceiroPessoa>(
        `/pessoas/${segmento(pessoaId)}/resumo-financeiro${query({ treino: treino ? 'incluir' : null })}`,
        { sinal: signal },
      ),
    placeholderData: keepPreviousData,
  });
  if (r.isError)
    return (
      <Alert color="red" icon={<IconAlertTriangle size={18} />}>
        {(r.error as Error).message}
      </Alert>
    );
  if (!r.data) return <Skeleton h={120} />;
  const d = r.data;
  const c = d.credito;
  return (
    <Stack data-testid="resumo-financeiro-pessoa">
      {controle}
      <AvisoLojas parciais={d.lojasParciais} credito={c !== null} />
      {c && (
        <Bloco titulo="Crédito" testid="credito-pessoa">
          <SimpleGrid cols={{ base: 2, sm: 3, md: 5 }}>
            <Valor
              rotulo={c.limiteProprio ? 'Limite' : 'Limite (padrão da empresa)'}
              valor={reais(c.limite)}
            />
            <Valor rotulo="Em aberto" valor={reais(c.emAberto)} />
            <Valor
              rotulo="Disponível"
              valor={reais(c.disponivel)}
              cor={Number(c.disponivel) < 0 ? 'red' : undefined}
            />
            <Valor
              rotulo="Atrasado"
              valor={reais(c.atrasado)}
              cor={Number(c.atrasado) > 0 ? 'red' : undefined}
            />
            <Valor
              rotulo="Maior atraso"
              valor={`${formatarInteiro(c.maiorAtrasoDias)} dia(s)`}
              cor={c.bloqueadoPorAtraso ? 'red' : undefined}
            />
          </SimpleGrid>
          {c.bloqueadaCredito && (
            <Alert color="red" variant="light" icon={<IconAlertTriangle size={18} />} p="xs">
              Crédito bloqueado no cadastro desta pessoa.
            </Alert>
          )}
          {c.bloqueadoPorAtraso && (
            <Alert color="orange" variant="light" icon={<IconAlertTriangle size={18} />} p="xs">
              Atraso acima de {formatarInteiro(c.diasBloqueioAtraso)} dia(s): o caixa só vende a prazo com a
              liberação de quem pode exceder o limite de crédito.
            </Alert>
          )}
          {c.alertaLimite && (
            <ListaAlertasVendas
              alertas={[c.alertaLimite]}
              base="/vendas"
              invalidar={[['pessoa-resumo-financeiro', pessoaId]]}
              pessoaAtualId={pessoaId}
            />
          )}
          {/* F4-B25: o recebimento de crediário no caixa a maior (o crédito do cliente), o divergente e o pendente. */}
          {c.alertasRecebimento && c.alertasRecebimento.length > 0 && (
            <ListaAlertasVendas
              alertas={c.alertasRecebimento}
              titulo="Recebimentos de crediário no caixa"
              base="/vendas"
              invalidar={[['pessoa-resumo-financeiro', pessoaId]]}
              pessoaAtualId={pessoaId}
            />
          )}
          <Text size="xs" c="dimmed">
            O fiado, o crédito de funcionário e o boleto, em todas as lojas; o atraso conta pelo dia de hoje
            na loja de cada conta.
          </Text>
        </Bloco>
      )}
      {d.contasReceber && <ContasDaPessoa tipo="receber" contas={d.contasReceber} />}
      {d.contasPagar && (d.fornecedor || d.contasPagar.quantidade > 0) && (
        <ContasDaPessoa tipo="pagar" contas={d.contasPagar} />
      )}
      <Bloco titulo="Últimas vendas" testid="ultimas-vendas-pessoa">
        {d.ultimasVendas.length === 0 ? (
          <Text size="sm" c="dimmed">
            Nenhuma venda para esta pessoa.
          </Text>
        ) : (
          <Table.ScrollContainer minWidth={560}>
            <Table striped aria-label="Últimas vendas">
              <Table.Thead>
                <Table.Tr>
                  <Table.Th>Data</Table.Th>
                  <Table.Th>Venda</Table.Th>
                  <Table.Th>Loja</Table.Th>
                  <Table.Th ta="right">Total</Table.Th>
                  <Table.Th>Situação</Table.Th>
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {d.ultimasVendas.map((v) => (
                  <Table.Tr key={v.id}>
                    <Table.Td>{formatarData(v.data)}</Table.Td>
                    <Table.Td>
                      {pode('vendas.ver') ? (
                        <Anchor component={Link} to={`/vendas/${v.id}`} size="sm">
                          {v.numeroExibicao}
                        </Anchor>
                      ) : (
                        v.numeroExibicao
                      )}
                    </Table.Td>
                    <Table.Td>{v.lojaNome}</Table.Td>
                    <Table.Td ta="right">{reais(v.total)}</Table.Td>
                    <Table.Td>
                      <Group gap={4}>
                        <Text size="sm">{ROTULOS_STATUS_VENDA[v.status] ?? v.status}</Text>
                        {v.baixaInterna && (
                          <Badge size="xs" variant="light" color="gray">
                            baixa interna
                          </Badge>
                        )}
                      </Group>
                    </Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          </Table.ScrollContainer>
        )}
      </Bloco>
      {d.orcamentos && (
        <Bloco titulo="Orçamentos" testid="orcamentos-pessoa">
          {d.orcamentos.length === 0 ? (
            <Text size="sm" c="dimmed">
              Nenhum orçamento para esta pessoa.
            </Text>
          ) : (
            <Table striped aria-label="Orçamentos">
              <Table.Thead>
                <Table.Tr>
                  <Table.Th>Orçamento</Table.Th>
                  <Table.Th>Data</Table.Th>
                  <Table.Th>Válido até</Table.Th>
                  <Table.Th>Loja</Table.Th>
                  <Table.Th ta="right">Total</Table.Th>
                  <Table.Th>Situação</Table.Th>
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {d.orcamentos.map((o) => (
                  <Table.Tr key={o.id}>
                    <Table.Td>
                      <Anchor component={Link} to={`/vendas/orcamentos/${o.id}`} size="sm">
                        {o.codigo}
                      </Anchor>
                    </Table.Td>
                    <Table.Td>{formatarData(o.data)}</Table.Td>
                    <Table.Td>{formatarData(o.validoAte)}</Table.Td>
                    <Table.Td>{o.lojaNome}</Table.Td>
                    <Table.Td ta="right">{reais(o.total)}</Table.Td>
                    <Table.Td>{ROTULOS_SITUACAO_ORCAMENTO[o.situacao] ?? o.situacao}</Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          )}
        </Bloco>
      )}
      {d.entradas && (d.fornecedor || d.entradas.length > 0) && (
        <Bloco titulo="Recebimentos e NF-e de entrada" testid="entradas-pessoa">
          {/* As entradas seguem os estoques permitidos, como as telas de Recebimentos e de NF-e (decisão 145). */}
          {d.lojasParciais && (
            <Text size="xs" c="dimmed">
              Só os documentos dos seus estoques, como nas telas de Recebimentos e de NF-e de entrada.
            </Text>
          )}
          {d.entradas.length === 0 ? (
            <Text size="sm" c="dimmed">
              Nenhuma entrada de mercadoria deste fornecedor.
            </Text>
          ) : (
            <Table striped aria-label="Recebimentos e NF-e de entrada">
              <Table.Thead>
                <Table.Tr>
                  <Table.Th>Data</Table.Th>
                  <Table.Th>Documento</Table.Th>
                  <Table.Th>Loja</Table.Th>
                  <Table.Th ta="right">Valor</Table.Th>
                  <Table.Th>Situação</Table.Th>
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {d.entradas.map((e) => (
                  <Table.Tr key={`${e.tipo}:${e.id}`}>
                    <Table.Td>{formatarData(e.data)}</Table.Td>
                    <Table.Td>
                      <Anchor
                        component={Link}
                        to={
                          e.tipo === 'recebimento'
                            ? `/estoque/recebimentos/${e.id}`
                            : `/estoque/notas-entrada/${e.id}`
                        }
                        size="sm"
                      >
                        {e.tipo === 'recebimento' ? `Recebimento ${e.documento}` : `NF-e ${e.documento}`}
                      </Anchor>
                    </Table.Td>
                    <Table.Td>{e.lojaNome}</Table.Td>
                    <Table.Td ta="right">{reais(e.valorTotal)}</Table.Td>
                    <Table.Td>
                      {e.tipo === 'recebimento'
                        ? (ROTULOS_STATUS_RECEBIMENTO[e.status as StatusRecebimento] ?? e.status)
                        : (ROTULOS_STATUS_NOTA_ENTRADA[e.status as StatusNotaEntrada] ?? e.status)}
                    </Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          )}
        </Bloco>
      )}
    </Stack>
  );
}

/** A aba "Total": as compras na vida e em 12 meses, o ticket médio, o produto mais comprado, o devolvido e o atraso. */
export function TotaisDaPessoa({ pessoaId }: { pessoaId: string }) {
  const { treino, controle } = useTreinoDaAba();
  const r = useQuery({
    queryKey: ['pessoa-totais', pessoaId, treino],
    queryFn: ({ signal }) =>
      apiErp.get<TotaisPessoa>(
        `/pessoas/${segmento(pessoaId)}/totais${query({ treino: treino ? 'incluir' : null })}`,
        {
          sinal: signal,
        },
      ),
    placeholderData: keepPreviousData,
  });
  if (r.isError)
    return (
      <Alert color="red" icon={<IconAlertTriangle size={18} />}>
        {(r.error as Error).message}
      </Alert>
    );
  if (!r.data) return <Skeleton h={120} />;
  const t = r.data;
  const p = t.produtoMaisComprado;
  return (
    <Stack data-testid="totais-pessoa">
      {controle}
      <AvisoLojas parciais={t.lojasParciais} credito={false} />
      <SimpleGrid cols={{ base: 2, sm: 3, md: 4 }}>
        <Valor
          rotulo="Total comprado"
          valor={`${reais(t.totalComprado)} (${formatarInteiro(t.quantidadeCompras)} compra(s))`}
        />
        <Valor
          rotulo="Nos últimos 12 meses"
          valor={`${reais(t.totalComprado12Meses)} (${formatarInteiro(t.quantidadeCompras12Meses)} compra(s))`}
        />
        <Valor rotulo="Ticket médio" valor={reais(t.ticketMedio)} />
        <Valor rotulo="Total devolvido (trocas)" valor={reais(t.totalDevolvido)} />
        <Valor rotulo="Primeira compra" valor={t.primeiraCompra ? formatarData(t.primeiraCompra) : '—'} />
        <Valor rotulo="Última compra" valor={t.ultimaCompra ? formatarData(t.ultimaCompra) : '—'} />
        {t.totalEmAberto !== null && (
          <Valor
            rotulo="Total em aberto"
            valor={reais(t.totalEmAberto)}
            cor={Number(t.totalEmAberto) > 0 ? 'orange' : undefined}
          />
        )}
        {t.maiorAtrasoDias !== null && (
          <Valor
            rotulo="Maior atraso"
            valor={`${formatarInteiro(t.maiorAtrasoDias)} dia(s)`}
            cor={t.maiorAtrasoDias > 0 ? 'red' : undefined}
          />
        )}
      </SimpleGrid>
      <Paper withBorder p="sm" radius="md">
        <Text size="xs" c="dimmed">
          Produto mais comprado (pelo valor)
        </Text>
        <Text fw={600}>
          {p
            ? `${p.codigo} - ${p.nome} · ${formatarDecimal(Number(p.quantidade), 3)} ${p.unidade} · ${reais(p.valor)}`
            : '—'}
        </Text>
      </Paper>
      <Alert icon={<IconInfoCircle size={18} />} variant="light" p="xs">
        Contam as vendas finalizadas (sem as canceladas e as baixas internas), como nos relatórios de vendas;
        o devolvido é o das trocas registradas destas vendas ou com esta pessoa.
      </Alert>
    </Stack>
  );
}
