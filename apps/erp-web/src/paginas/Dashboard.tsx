import {
  NOMES_ALERTA_VENDAS,
  type ContasVencendoHojeTipo,
  type Dashboard as DadosDashboard,
  type TipoContaFinanceira,
} from '@genesis/shared';
import {
  Alert,
  Anchor,
  Badge,
  Button,
  Checkbox,
  Group,
  Paper,
  SimpleGrid,
  Skeleton,
  Stack,
  Table,
  Text,
  ThemeIcon,
  Title,
} from '@mantine/core';
import { useDocumentTitle } from '@mantine/hooks';
import {
  IconAlertOctagon,
  IconAlertTriangle,
  IconBox,
  IconCalendarDue,
  IconClockExclamation,
  IconCash,
  IconChartBar,
  IconCreditCard,
  IconDeviceDesktop,
  IconInfoCircle,
  IconReceipt,
  IconUsers,
} from '@tabler/icons-react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { apiErp } from '../api/clientes';
import { query } from '../api/http';
import { usePode } from '../auth/permissoes';
import { useEu } from '../auth/sessao';
import { formatarDecimal } from '../componentes/grade/decimal';
import { SeletorLoja } from '../componentes/seletores/SeletorLoja';
import { useLojaContexto } from '../layout/lojaContexto';
import { formatarDataHora, formatarInteiro } from '../util/formato';
import { CampoMes } from '../componentes/campos/CamposData';
import { hojeLocal, ROTA_CONTAS } from './financeiro/contas-comum';

const reais = (v: string | number) => `R$ ${formatarDecimal(Number(v), 2)}`;

/** Primeiro e último dia do mês `AAAA-MM` (link "Listagem" do card de vendas: `/vendas?dataInicial=…&dataFinal=…`). */
export function intervaloDoMes(mes: string): { dataInicial: string; dataFinal: string } {
  const [a, m] = mes.split('-').map(Number);
  const ultimo = new Date(Date.UTC(a!, m!, 0)).getUTCDate();
  return { dataInicial: `${mes}-01`, dataFinal: `${mes}-${String(ultimo).padStart(2, '0')}` };
}

/**
 * As situações das parcelas que o card do financeiro soma (todas menos a cancelada e a renegociada, como a API): o
 * link "Listagem" do card leva à listagem de contas com elas e o vencimento no mês (F4-B12).
 */
const SITUACOES_CARD_CONTAS = 'em_aberto,atrasada,parcial,quitada,boleto_enviado';

/** O link "Listagem" do card de contas do mês: a listagem do tipo filtrada pelo mês, a loja e a loja de treino. */
export function linkContasDoMes(
  tipo: TipoContaFinanceira,
  mes: string,
  lojaId: string | null,
  treino: boolean,
): string {
  const { dataInicial, dataFinal } = intervaloDoMes(mes);
  return `${ROTA_CONTAS[tipo]}${query({
    situacoes: SITUACOES_CARD_CONTAS,
    vencimentoInicial: dataInicial,
    vencimentoFinal: dataFinal,
    treino: treino ? 'incluir' : null,
  })}&lojaId=${lojaId ?? ''}`;
}

/**
 * Início – Dashboard (ERP 6): filtros Mês/Ano, Loja e, se a empresa tem loja de treino, "Incluir loja de treino"
 * (O10, fora por padrão); cards de pessoas, produtos e vendas do mês (vendas do PDV pelo dia operacional, D7, a
 * cancelada abatendo; Fase 1C, C12), vendas do dia e do mês por loja, PDVs e estoque abaixo do mínimo; o painel
 * mínimo de alertas críticos e as sessões de caixa abertas há muito tempo (Fase 1C, C14; O11), cada um levando ao
 * detalhe onde se decide (terminal, fechamento); desde o F4-B12 (README do ERP › decisão 145), os cards de contas a
 * receber e a pagar do mês (pelo vencimento: total, recebido ou pago, em aberto e atrasado, com o link à listagem
 * filtrada) e o painel "Contas vencendo hoje"; os gráficos e o painel completo de alertas chegam com a Fase 5.
 *
 * O mês começa vazio no filtro (`null`): a API usa o mês do dia operacional da empresa (corte da empresa, D7), o mesmo
 * do "hoje" das lojas, e o campo mostra o mês que ela devolveu. Assim, em 01/11 de madrugada, antes do corte, o card
 * do mês continua outubro junto com a coluna do dia; escolher um mês o manda explícito.
 */
export function Dashboard() {
  useDocumentTitle('Início · GenesisPDV');
  const eu = useEu();
  const pode = usePode();
  const { lojaId: lojaContexto } = useLojaContexto();
  const [rascunho, setRascunho] = useState<{
    mes: string | null;
    lojaId: typeof lojaContexto;
    treino: boolean;
  }>({
    mes: null,
    lojaId: lojaContexto,
    treino: false,
  });
  const [filtro, setFiltro] = useState(rascunho);
  const temTreino = eu.lojas.some((l) => l.treino);
  const primeiroNome = eu.usuario.nome.split(/\s+/)[0] ?? eu.usuario.nome;
  const dados = useQuery({
    queryKey: ['dashboard', filtro.mes, filtro.lojaId, filtro.treino],
    queryFn: () =>
      apiErp.get<DadosDashboard>(
        `/dashboard${query({ mes: filtro.mes, lojaId: filtro.lojaId, treino: filtro.treino ? 'incluir' : null })}`,
      ),
    enabled: pode('dashboard.ver'),
    placeholderData: keepPreviousData,
  });
  const d = dados.data;
  const alertas = d?.alertasCriticos?.total ? d.alertasCriticos : null;
  const sessoes = d?.sessoesAntigas?.total ? d.sessoesAntigas : null;
  const abaixoDeRecurso = d?.caixasAbaixoDeRecurso?.total ? d.caixasAbaixoDeRecurso : null;
  // F4-B24: opcional (a API anterior não o manda); só aparece com cliente acima do limite.
  const acimaDoLimite = d?.clientesAcimaDoLimite?.total ? d.clientesAcimaDoLimite : null;
  // F4-B25: opcional (a API anterior não o manda); só aparece com recebimento de crediário com aviso.
  const recebimentos = d?.recebimentosCrediario?.total ? d.recebimentosCrediario : null;

  return (
    <Stack gap="lg">
      <Group justify="space-between" align="flex-end" wrap="wrap">
        <div>
          <Title order={2} size="h3">
            Olá, {primeiroNome[0]!.toUpperCase() + primeiroNome.slice(1).toLowerCase()}
          </Title>
          <Text c="dimmed">
            {eu.empresa.nome}
            {d ? ` · ${d.rotuloMes}` : ''}
          </Text>
        </div>
        {pode('dashboard.ver') && (
          <Group align="flex-end" gap="xs" wrap="wrap">
            <CampoMes
              label="Mês/Ano"
              value={rascunho.mes ?? dados.data?.mes ?? ''}
              onChange={(mes) => setRascunho({ ...rascunho, mes })}
              w={170}
            />
            <SeletorLoja
              label="Loja"
              permitirTodas
              value={rascunho.lojaId}
              onChange={(lojaId) => setRascunho({ ...rascunho, lojaId })}
              w={240}
            />
            {temTreino && (
              <Checkbox
                label="Incluir loja de treino"
                checked={rascunho.treino}
                onChange={(e) => setRascunho({ ...rascunho, treino: e.currentTarget.checked })}
                mb={8}
              />
            )}
            <Button onClick={() => setFiltro(rascunho)} loading={dados.isFetching}>
              Filtrar
            </Button>
          </Group>
        )}
      </Group>
      {eu.lojas.length === 0 && (
        <Alert icon={<IconInfoCircle size={18} />} title="Primeira configuração" variant="light">
          A empresa ainda não tem lojas.{' '}
          {pode('lojas.criar') ? (
            <Anchor component={Link} to="/cadastros/lojas/novo">
              Abra o assistente de primeira configuração
            </Anchor>
          ) : (
            'Peça a um administrador para cadastrar a primeira loja'
          )}{' '}
          (loja, estoque, caixa e numerações).
        </Alert>
      )}
      {dados.isError && (
        <Alert color="red" icon={<IconAlertTriangle size={18} />}>
          {(dados.error as Error).message}
        </Alert>
      )}
      {!pode('dashboard.ver') ? (
        <Text c="dimmed">Use o menu ao lado para começar.</Text>
      ) : !d ? (
        <SimpleGrid cols={{ base: 1, sm: 2, lg: 3 }}>
          {[1, 2, 3].map((i) => (
            <Skeleton key={i} h={110} />
          ))}
        </SimpleGrid>
      ) : (
        <>
          <SimpleGrid cols={{ base: 1, sm: 2, lg: d.financeiro ? 5 : 3 }} data-testid="cards-dashboard">
            <Card
              icone={<IconUsers size={22} />}
              titulo="Pessoas"
              valor={formatarInteiro(d.pessoas.ativas)}
              detalhe={`${formatarInteiro(d.pessoas.novasNoMes)} nova(s) no mês`}
              link={pode('pessoas.ver') ? '/pessoas' : null}
            />
            <Card
              icone={<IconBox size={22} />}
              titulo="Produtos"
              valor={formatarInteiro(d.produtos.ativos)}
              detalhe={`${formatarInteiro(d.produtos.semPreco)} sem preço · ${formatarInteiro(d.produtos.ncmInvalido)} NCM inválido`}
              link={pode('produtos.ver') ? '/produtos' : null}
              alerta={d.produtos.semPreco + d.produtos.ncmInvalido > 0}
            />
            <Card
              icone={<IconChartBar size={22} />}
              titulo="Vendas no mês"
              valor={reais(d.vendas.total)}
              detalhe={
                // F3-B50A: as trocas do mês (pelo dia da troca) abatem no líquido; a venda continua com o total.
                `${formatarInteiro(d.vendas.quantidade)} venda(s) · ticket médio ${reais(d.vendas.ticketMedio)}` +
                (Number(d.vendas.devolvido) !== 0
                  ? ` · devolvido ${reais(d.vendas.devolvido)} · líquido ${reais(d.vendas.liquido)}`
                  : '')
              }
              link={
                pode('vendas.ver')
                  ? `/vendas${query({
                      ...intervaloDoMes(d.mes),
                      situacao: 'finalizada',
                      treino: filtro.treino ? 'incluir' : null,
                    })}${d.lojaId ? `&lojaId=${d.lojaId}` : '&lojaId='}`
                  : null
              }
            />
            {d.financeiro && (
              <>
                <Card
                  icone={<IconCash size={22} />}
                  titulo="Contas a receber no mês"
                  valor={reais(d.financeiro.receber.total)}
                  detalhe={
                    `Recebido ${reais(d.financeiro.receber.recebido)} · em aberto ${reais(d.financeiro.receber.emAberto)}` +
                    ` · atrasado ${reais(d.financeiro.receber.atrasado)}`
                  }
                  alerta={Number(d.financeiro.receber.atrasado) > 0}
                  link={
                    pode('contas_receber.ver')
                      ? linkContasDoMes('receber', d.mes, d.lojaId, filtro.treino)
                      : null
                  }
                />
                <Card
                  icone={<IconReceipt size={22} />}
                  titulo="Contas a pagar no mês"
                  valor={reais(d.financeiro.pagar.total)}
                  detalhe={
                    `Pago ${reais(d.financeiro.pagar.pago)} · em aberto ${reais(d.financeiro.pagar.emAberto)}` +
                    ` · atrasado ${reais(d.financeiro.pagar.atrasado)}`
                  }
                  alerta={Number(d.financeiro.pagar.atrasado) > 0}
                  link={
                    pode('contas_pagar.ver') ? linkContasDoMes('pagar', d.mes, d.lojaId, filtro.treino) : null
                  }
                />
              </>
            )}
          </SimpleGrid>

          <Paper p="md">
            <Group justify="space-between" mb="xs">
              <Text fw={600}>Vendas do dia e do mês por loja</Text>
              <Text size="xs" c="dimmed">
                Atualizado em {formatarDataHora(d.geradoEm)}
              </Text>
            </Group>
            {d.vendas.porLoja.length === 0 ? (
              <Text size="sm" c="dimmed">
                Nenhuma loja ativa no filtro.
              </Text>
            ) : (
              <Table.ScrollContainer minWidth={720}>
                <Table aria-label="Vendas por loja" striped>
                  <Table.Thead>
                    <Table.Tr>
                      <Table.Th>Loja</Table.Th>
                      <Table.Th ta="right">Vendas hoje</Table.Th>
                      <Table.Th ta="right">Total hoje</Table.Th>
                      <Table.Th ta="right">Vendas no mês</Table.Th>
                      <Table.Th ta="right">Total no mês</Table.Th>
                      <Table.Th ta="right">Devolvido hoje</Table.Th>
                      <Table.Th ta="right">Devolvido no mês</Table.Th>
                    </Table.Tr>
                  </Table.Thead>
                  <Table.Tbody>
                    {d.vendas.porLoja.map((l) => (
                      <Table.Tr key={l.lojaId}>
                        <Table.Td>
                          {l.lojaCodigo} - {l.lojaNome}{' '}
                          {l.lojaTreino && (
                            <Badge size="xs" variant="light" color="grape">
                              treino
                            </Badge>
                          )}
                        </Table.Td>
                        <Table.Td ta="right">{formatarInteiro(l.quantidadeDia)}</Table.Td>
                        <Table.Td ta="right">{reais(l.totalDia)}</Table.Td>
                        <Table.Td ta="right">{formatarInteiro(l.quantidadeMes)}</Table.Td>
                        <Table.Td ta="right">{reais(l.totalMes)}</Table.Td>
                        <Table.Td ta="right">{reais(l.devolvidoDia)}</Table.Td>
                        <Table.Td ta="right">{reais(l.devolvidoMes)}</Table.Td>
                      </Table.Tr>
                    ))}
                  </Table.Tbody>
                </Table>
              </Table.ScrollContainer>
            )}
            <Text size="xs" c="dimmed" mt="xs">
              Vendas do PDV finalizadas, pelo dia operacional (o "hoje" de cada loja segue o fuso e a hora de
              corte dela); as canceladas abatem do total. O devolvido é o das trocas, pelo dia operacional da
              troca (não o da venda): a venda continua com o total, e o líquido do mês é o total menos o
              devolvido.
            </Text>
          </Paper>

          {d.contasVencendoHoje && (
            <SimpleGrid
              cols={{ base: 1, md: d.contasVencendoHoje.receber && d.contasVencendoHoje.pagar ? 2 : 1 }}
            >
              {d.contasVencendoHoje.receber && (
                <PainelVencendoHoje
                  tipo="receber"
                  contas={d.contasVencendoHoje.receber}
                  lojaId={d.lojaId}
                  treino={filtro.treino}
                />
              )}
              {d.contasVencendoHoje.pagar && (
                <PainelVencendoHoje
                  tipo="pagar"
                  contas={d.contasVencendoHoje.pagar}
                  lojaId={d.lojaId}
                  treino={filtro.treino}
                />
              )}
            </SimpleGrid>
          )}

          {/* Só aparecem com algo a resolver: sem alerta e sem caixa esquecido, o Dashboard fica como era. */}
          {(alertas || sessoes || abaixoDeRecurso || acimaDoLimite || recebimentos) && (
            <SimpleGrid
              cols={{
                base: 1,
                md:
                  [alertas, sessoes, abaixoDeRecurso, acimaDoLimite, recebimentos].filter(Boolean).length > 1
                    ? 2
                    : 1,
              }}
            >
              {alertas && <PainelAlertas alertas={alertas} />}
              {sessoes && <PainelSessoes sessoes={sessoes} />}
              {abaixoDeRecurso && <PainelCaixasAbaixoDeRecurso caixas={abaixoDeRecurso} />}
              {acimaDoLimite && <PainelClientesAcimaDoLimite clientes={acimaDoLimite} />}
              {recebimentos && <PainelRecebimentosCrediario recebimentos={recebimentos} />}
            </SimpleGrid>
          )}

          <SimpleGrid cols={{ base: 1, md: 2 }}>
            {d.pdvs && (
              <Paper p="md">
                <Group gap="sm" mb="xs">
                  <ThemeIcon variant="light">
                    <IconDeviceDesktop size={18} />
                  </ThemeIcon>
                  <Text fw={600}>PDVs</Text>
                </Group>
                <Text size="sm">
                  {formatarInteiro(d.pdvs.total)} terminal(is): {formatarInteiro(d.pdvs.online)} online,{' '}
                  {formatarInteiro(d.pdvs.offline)} offline, {formatarInteiro(d.pdvs.comPendencias)} com
                  pendências.
                </Text>
              </Paper>
            )}
            {d.estoqueBaixo && (
              <Paper p="md">
                <Group justify="space-between" mb="xs">
                  <Group gap="sm">
                    <ThemeIcon variant="light" color="orange">
                      <IconAlertTriangle size={18} />
                    </ThemeIcon>
                    <Text fw={600}>Estoque abaixo do mínimo</Text>
                  </Group>
                  <Anchor component={Link} to="/estoque/saldos?situacaoSaldo=abaixo_minimo" size="sm">
                    Listagem
                  </Anchor>
                </Group>
                {d.estoqueBaixo.length === 0 ? (
                  <Text size="sm" c="dimmed">
                    Nenhum produto abaixo do mínimo.
                  </Text>
                ) : (
                  <Table aria-label="Estoque abaixo do mínimo">
                    <Table.Tbody>
                      {d.estoqueBaixo.map((e) => (
                        <Table.Tr key={`${e.produtoId}:${e.lojaNome}`}>
                          <Table.Td>{e.produtoNome}</Table.Td>
                          <Table.Td>{e.lojaNome}</Table.Td>
                          <Table.Td ta="right">
                            {formatarDecimal(Number(e.quantidade), 3)} / mín.{' '}
                            {formatarDecimal(Number(e.estoqueMinimo), 3)}
                          </Table.Td>
                        </Table.Tr>
                      ))}
                    </Table.Tbody>
                  </Table>
                )}
              </Paper>
            )}
          </SimpleGrid>
        </>
      )}
    </Stack>
  );
}

/**
 * Tipos de alerta da 1C em português e os críticos de Vendas (F3-B50; D231); o painel completo, com todos os tipos, é
 * da Fase 5.
 */
const NOMES_ALERTA: Record<string, string> = {
  ...NOMES_ALERTA_VENDAS,
  EVENTO_DESCARTADO: 'Evento descartado',
  EVENTO_COM_ERRO: 'Evento com erro',
  EVENTO_DIVERGENTE: 'Evento divergente',
  TERMINAL_DESATIVADO_COM_EVENTOS: 'Terminal desativado com eventos',
  TOKEN_ANTERIOR_REUTILIZADO: 'Token anterior reutilizado',
  ATIVACAO_FORCA_BRUTA: 'Tentativas de ativação',
  LACUNA_DECLARADA: 'Lacuna de eventos declarada',
  RELOGIO_DESVIO: 'Relógio do computador errado',
};

/**
 * Onde o alerta se decide: o vale ou a venda (os críticos de Vendas, F3-B50, com o "Ciente" lá), a conferência da
 * sessão de caixa (o financeiro pendente do caixa, F4-B16, e o do recebimento de crediário nela, F4-B25), o terminal, ou a listagem dos terminais (o de força bruta na
 * ativação, sem terminal: o "Liberar ativações" fica lá).
 */
export function destinoAlertaCritico(a: {
  valeId: string | null;
  vendaId: string | null;
  sessaoId?: string | null;
  terminalId: string | null;
}): string {
  if (a.valeId) return `/vendas/vales/${a.valeId}`;
  if (a.vendaId) return `/vendas/${a.vendaId}`;
  if (a.sessaoId) return `/financeiro/fechamentos-caixa/${a.sessaoId}`;
  return a.terminalId ? `/cadastros/pdvs/${a.terminalId}` : '/cadastros/pdvs';
}

/** O alerta tem destino próprio (o vale, a venda, a sessão ou o terminal), além da listagem dos terminais. */
const temDestino = (a: Parameters<typeof destinoAlertaCritico>[0]) =>
  !!(a.valeId || a.vendaId || a.sessaoId || a.terminalId);

/**
 * Alertas críticos abertos (O11): total por tipo e os mais recentes, cada um levando aonde se decide
 * (`destinoAlertaCritico`). Os dos terminais vêm com `terminais.ver`; os de vales e trocas, com `vendas.ver` (D231).
 */
function PainelAlertas({ alertas }: { alertas: NonNullable<DadosDashboard['alertasCriticos']> }) {
  const pode = usePode();
  return (
    <Paper p="md" withBorder style={{ borderColor: 'var(--mantine-color-red-4)' }}>
      <Group justify="space-between" mb="xs">
        <Group gap="sm">
          <ThemeIcon variant="light" color="red">
            <IconAlertOctagon size={18} />
          </ThemeIcon>
          <Text fw={600}>Alertas críticos ({formatarInteiro(alertas.total)})</Text>
        </Group>
        <Group gap="md">
          {pode('vendas.ver') && (
            <Anchor component={Link} to="/vendas/vales" size="sm">
              Vales
            </Anchor>
          )}
          {pode('terminais.ver') && (
            <Anchor component={Link} to="/cadastros/pdvs" size="sm">
              PDVs / Terminais
            </Anchor>
          )}
        </Group>
      </Group>
      <Group gap={6} mb="xs">
        {alertas.porTipo.map((t) => (
          <Badge key={t.tipo} color="red" variant="light">
            {NOMES_ALERTA[t.tipo] ?? t.tipo}: {formatarInteiro(t.quantidade)}
          </Badge>
        ))}
      </Group>
      <Table aria-label="Alertas críticos">
        <Table.Tbody>
          {alertas.recentes.map((a) => (
            <Table.Tr key={a.id}>
              <Table.Td>
                {/* O alerta sem destino próprio (o do caixa para quem não abre a conferência da sessão, F4-B16) cai na
                    listagem dos terminais: sem `terminais.ver`, fica só o título. */}
                {temDestino(a) || pode('terminais.ver') ? (
                  <Anchor component={Link} to={destinoAlertaCritico(a)} size="sm" fw={500}>
                    {a.titulo}
                  </Anchor>
                ) : (
                  <Text size="sm" fw={500}>
                    {a.titulo}
                  </Text>
                )}
                {a.mensagem && (
                  <Text size="xs" c="dimmed" lineClamp={2}>
                    {a.mensagem}
                  </Text>
                )}
              </Table.Td>
              <Table.Td>
                <Text size="xs" c="dimmed">
                  {a.lojaNome ?? 'Empresa'}
                </Text>
              </Table.Td>
              <Table.Td ta="right">
                <Text size="xs" c="dimmed">
                  {formatarDataHora(a.criadoEm)}
                </Text>
              </Table.Td>
            </Table.Tr>
          ))}
        </Table.Tbody>
      </Table>
    </Paper>
  );
}

/**
 * Sessões de caixa abertas há mais de `pdv.horas_alerta_sessao` (ERP 14.9), da mais antiga para a mais nova, cada uma
 * levando ao detalhe dela em Fechamento de caixa (a listagem filtra por dia operacional e esconderia a sessão antiga).
 */
function PainelSessoes({ sessoes }: { sessoes: NonNullable<DadosDashboard['sessoesAntigas']> }) {
  return (
    <Paper p="md">
      <Group justify="space-between" mb="xs">
        <Group gap="sm">
          <ThemeIcon variant="light" color="orange">
            <IconClockExclamation size={18} />
          </ThemeIcon>
          <Text fw={600}>Caixas abertos há muito tempo ({formatarInteiro(sessoes.total)})</Text>
        </Group>
      </Group>
      <Table aria-label="Caixas abertos há muito tempo">
        <Table.Tbody>
          {sessoes.recentes.map((s) => (
            <Table.Tr key={s.sessaoId}>
              <Table.Td>
                <Anchor component={Link} to={`/financeiro/fechamentos-caixa/${s.sessaoId}`} size="sm">
                  {s.lojaNome} · Caixa {String(s.numeroCaixa).padStart(2, '0')}
                </Anchor>
              </Table.Td>
              <Table.Td>
                <Text size="sm">{s.operadorNome ?? '—'}</Text>
              </Table.Td>
              <Table.Td ta="right">
                <Text size="sm" c="orange">
                  aberto há {formatarInteiro(s.horas)} h
                </Text>
                <Text size="xs" c="dimmed">
                  desde {formatarDataHora(s.abertaEm)}
                </Text>
              </Table.Td>
            </Table.Tr>
          ))}
        </Table.Tbody>
      </Table>
    </Paper>
  );
}

/**
 * Caixas ativos abaixo da versão de um recurso com trava já ligado na loja deles (F3-B52c; D239): as promoções ou o
 * comodato ligados, ou a forma de baixa interna oferecida no PDV. Eles cobram diferente dos atualizados; cada linha
 * leva ao detalhe do terminal. Some sozinho quando o caixa atualiza ou o recurso é desligado.
 */
function PainelCaixasAbaixoDeRecurso({
  caixas,
}: {
  caixas: NonNullable<DadosDashboard['caixasAbaixoDeRecurso']>;
}) {
  return (
    <Paper p="md">
      <Group gap="sm" mb="xs">
        <ThemeIcon variant="light" color="orange">
          <IconAlertTriangle size={18} />
        </ThemeIcon>
        <Text fw={600}>Caixas com o PDV antigo para o que está ligado ({formatarInteiro(caixas.total)})</Text>
      </Group>
      <Text size="xs" c="dimmed" mb="xs">
        Estes caixas não entendem um recurso já ligado na loja deles e cobram diferente dos outros. Atualize o
        PDV deles (ou desligue o recurso).
      </Text>
      <Table aria-label="Caixas com o PDV antigo para o que está ligado">
        <Table.Tbody>
          {caixas.recentes.map((c) => (
            <Table.Tr key={c.terminalId}>
              <Table.Td>
                <Anchor component={Link} to={`/cadastros/pdvs/${c.terminalId}`} size="sm">
                  {c.lojaNome ?? '—'} · Caixa {String(c.numeroCaixa).padStart(2, '0')}
                </Anchor>
                <Text size="xs" c="dimmed">
                  PDV {c.versaoApp ?? 'sem versão informada'}
                </Text>
              </Table.Td>
              <Table.Td>
                <Text size="sm">
                  {c.recursos.map((r) => `${r.nome} (pede o PDV ${r.versao})`).join(', ')}
                </Text>
              </Table.Td>
            </Table.Tr>
          ))}
        </Table.Tbody>
      </Table>
    </Paper>
  );
}

/**
 * Clientes acima do limite de crédito (F4-B24; SYNC 14.3): os `LIMITE_CREDITO_EXCEDIDO` abertos, com
 * `contas_receber.ver`. A venda foi aceita (a nuvem nunca recusa a do caixa); o escritório decide no cadastro do
 * cliente (cobrar, ajustar o limite, bloquear o crédito), para onde cada linha leva. O "sem liberação" (`aviso`) é a
 * venda que passou do limite sem o supervisor nem a reserva online (a corrida dos caixas offline, D9). Some sozinho
 * quando o saldo volta para dentro do limite.
 */
function PainelClientesAcimaDoLimite({
  clientes,
}: {
  clientes: NonNullable<DadosDashboard['clientesAcimaDoLimite']>;
}) {
  const algumAviso = clientes.recentes.some((c) => c.severidade === 'aviso');
  return (
    <Paper p="md" data-testid="painel-acima-do-limite">
      <Group gap="sm" mb="xs">
        <ThemeIcon variant="light" color={algumAviso ? 'yellow' : 'blue'}>
          <IconCreditCard size={18} />
        </ThemeIcon>
        <Text fw={600}>Clientes acima do limite de crédito ({formatarInteiro(clientes.total)})</Text>
      </Group>
      <Text size="xs" c="dimmed" mb="xs">
        As vendas foram aceitas. Decida no cadastro do cliente: cobrar, ajustar o limite ou bloquear o
        crédito. O aviso some sozinho quando o saldo volta para dentro do limite.
      </Text>
      <Table aria-label="Clientes acima do limite de crédito">
        <Table.Tbody>
          {clientes.recentes.map((c) => (
            <Table.Tr key={c.alertaId}>
              <Table.Td>
                <Anchor component={Link} to={`/pessoas/${c.pessoaId}`} size="sm" fw={500}>
                  {c.pessoaNome ?? 'Cliente'}
                </Anchor>
                {c.severidade === 'aviso' && (
                  <Badge size="xs" variant="light" color="yellow" ml="xs">
                    sem liberação
                  </Badge>
                )}
              </Table.Td>
              <Table.Td ta="right">
                <Text size="sm" c={c.severidade === 'aviso' ? 'orange' : undefined}>
                  {c.excedido !== null ? `${reais(c.excedido)} acima` : '—'}
                </Text>
                <Text size="xs" c="dimmed">
                  {c.saldoAberto !== null && c.limite !== null
                    ? `em aberto ${reais(c.saldoAberto)} · limite ${reais(c.limite)}`
                    : formatarDataHora(c.atualizadoEm)}
                </Text>
              </Table.Td>
            </Table.Tr>
          ))}
        </Table.Tbody>
      </Table>
    </Paper>
  );
}

/**
 * Recebimentos de crediário no caixa com aviso (F4-B25; SYNC 9.25): o `RECEBIMENTO_CREDIARIO_A_MAIOR` (o caixa recebeu
 * acima do que as parcelas ainda deviam na nuvem; o excedente virou crédito do cliente) e o
 * `RECEBIMENTO_CREDIARIO_DIVERGENTE` (os juros ou o saldo que o caixa via diferentes dos da nuvem; as baixas seguiram o
 * caixa, D314), com `contas_receber.ver`. Cada linha leva ao cadastro do cliente (o "Ciente" fica no bloco Crédito) e,
 * com `fechamentos_caixa.ver`, à sessão de caixa.
 */
function PainelRecebimentosCrediario({
  recebimentos,
}: {
  recebimentos: NonNullable<DadosDashboard['recebimentosCrediario']>;
}) {
  const algumAviso = recebimentos.recentes.some((r) => r.severidade === 'aviso');
  return (
    <Paper p="md" data-testid="painel-recebimentos-crediario">
      <Group gap="sm" mb="xs">
        <ThemeIcon variant="light" color={algumAviso ? 'yellow' : 'blue'}>
          <IconCreditCard size={18} />
        </ThemeIcon>
        <Text fw={600}>Recebimentos de crediário com aviso ({formatarInteiro(recebimentos.total)})</Text>
      </Group>
      <Text size="xs" c="dimmed" mb="xs">
        O caixa recebeu as parcelas e imprimiu o recibo, e as baixas seguiram o caixa. No a maior, o valor
        acima da dívida virou crédito do cliente: devolva ou compense numa próxima parcela. Marque Ciente no
        cadastro do cliente.
      </Text>
      <Table aria-label="Recebimentos de crediário com aviso">
        <Table.Tbody>
          {recebimentos.recentes.map((r) => (
            <Table.Tr key={r.alertaId}>
              <Table.Td>
                {r.pessoaId ? (
                  <Anchor component={Link} to={`/pessoas/${r.pessoaId}`} size="sm" fw={500}>
                    {r.pessoaNome ?? 'Cliente'}
                  </Anchor>
                ) : (
                  <Text size="sm">{r.pessoaNome ?? 'Cliente'}</Text>
                )}
                <Badge size="xs" variant="light" color={r.severidade === 'aviso' ? 'yellow' : 'blue'} ml="xs">
                  {NOMES_ALERTA_VENDAS[r.tipo] ?? r.tipo}
                </Badge>
              </Table.Td>
              <Table.Td ta="right">
                <Text size="sm" c={r.severidade === 'aviso' ? 'orange' : undefined}>
                  {r.excedente !== null && Number(r.excedente) > 0 ? `${reais(r.excedente)} a mais` : '—'}
                </Text>
                <Text size="xs" c="dimmed">
                  {formatarDataHora(r.criadoEm)}
                  {r.lojaNome ? ` · ${r.lojaNome}` : ''}
                  {r.sessaoCaixaId && (
                    <>
                      {' · '}
                      <Anchor
                        component={Link}
                        to={`/financeiro/fechamentos-caixa/${r.sessaoCaixaId}`}
                        size="xs"
                      >
                        sessão
                      </Anchor>
                    </>
                  )}
                </Text>
              </Table.Td>
            </Table.Tr>
          ))}
        </Table.Tbody>
      </Table>
    </Paper>
  );
}

/** O título do painel "Contas vencendo hoje" de cada tipo. */
const TITULO_VENCENDO_HOJE: Record<TipoContaFinanceira, string> = {
  receber: 'Contas a receber vencendo hoje',
  pagar: 'Contas a pagar vencendo hoje',
};

/**
 * As parcelas com saldo que vencem hoje (o hoje do fuso da loja da conta; F4-B12), as de maior saldo primeiro, cada
 * uma levando ao detalhe da conta; o link "Listagem" abre a listagem do tipo com o vencimento de hoje.
 */
function PainelVencendoHoje({
  tipo,
  contas,
  lojaId,
  treino,
}: {
  tipo: TipoContaFinanceira;
  contas: ContasVencendoHojeTipo;
  lojaId: string | null;
  treino: boolean;
}) {
  const hoje = hojeLocal();
  const listagem = `${ROTA_CONTAS[tipo]}${query({
    vencimentoInicial: hoje,
    vencimentoFinal: hoje,
    treino: treino ? 'incluir' : null,
  })}&lojaId=${lojaId ?? ''}`;
  return (
    <Paper p="md" data-testid={`vencendo-hoje-${tipo}`}>
      <Group justify="space-between" mb="xs">
        <Group gap="sm">
          <ThemeIcon variant="light" color={contas.total > 0 ? 'orange' : 'blue'}>
            <IconCalendarDue size={18} />
          </ThemeIcon>
          <Text fw={600}>
            {TITULO_VENCENDO_HOJE[tipo]} ({formatarInteiro(contas.total)})
          </Text>
        </Group>
        <Anchor component={Link} to={listagem} size="sm">
          Listagem
        </Anchor>
      </Group>
      {contas.total === 0 ? (
        <Text size="sm" c="dimmed">
          Nenhuma conta vence hoje.
        </Text>
      ) : (
        <>
          <Table aria-label={TITULO_VENCENDO_HOJE[tipo]}>
            <Table.Tbody>
              {contas.recentes.map((c) => (
                <Table.Tr key={c.parcelaId}>
                  <Table.Td>
                    <Anchor component={Link} to={`${ROTA_CONTAS[tipo]}/${c.contaId}`} size="sm">
                      {c.pessoaNome ?? c.descricao}
                    </Anchor>
                    <Text size="xs" c="dimmed">
                      Conta {c.contaCodigo} · parcela {c.numero}/{c.quantidadeParcelas} · {c.lojaNome}
                    </Text>
                  </Table.Td>
                  <Table.Td ta="right">{reais(c.saldo)}</Table.Td>
                </Table.Tr>
              ))}
            </Table.Tbody>
          </Table>
          <Text size="xs" c="dimmed" mt="xs">
            Total do dia: {reais(contas.saldo)}
            {contas.total > contas.recentes.length
              ? ` (mostrando as ${formatarInteiro(contas.recentes.length)} de maior saldo)`
              : ''}
          </Text>
        </>
      )}
    </Paper>
  );
}

function Card({
  icone,
  titulo,
  valor,
  detalhe,
  link,
  alerta,
}: {
  icone: ReactNode;
  titulo: string;
  valor: string;
  detalhe: string;
  link: string | null;
  alerta?: boolean;
}) {
  return (
    <Paper p="md">
      <Group gap="sm" mb="xs" justify="space-between" wrap="nowrap">
        <Group gap="sm" wrap="nowrap">
          <ThemeIcon variant="light" size="lg">
            {icone}
          </ThemeIcon>
          <Text fw={600}>{titulo}</Text>
        </Group>
        {link && (
          <Anchor component={Link} to={link} size="sm">
            Listagem
          </Anchor>
        )}
      </Group>
      <Text fw={700} size="xl">
        {valor}
      </Text>
      <Text size="sm" c={alerta ? 'orange' : 'dimmed'}>
        {detalhe}
      </Text>
    </Paper>
  );
}
