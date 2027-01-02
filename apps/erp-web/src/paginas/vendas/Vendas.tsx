import {
  BAIXA_INTERNA_FILTRO_VENDA,
  dec,
  decTexto,
  DEVOLUCOES_FILTRO_VENDA,
  DOCUMENTOS_FISCAIS_FILTRO_VENDA,
  ROTULOS_BAIXA_INTERNA_FILTRO,
  ROTULOS_DOCUMENTO_FISCAL_FILTRO,
  ROTULOS_DEVOLUCAO_VENDA,
  ROTULOS_FORMA_DEVOLUCAO_CANCELAMENTO,
  ROTULOS_STATUS_FISCAL_VENDA,
  ROTULOS_STATUS_VENDA,
  ROTULOS_TIPO_VENDA,
  rotuloCaixaVenda,
  SITUACOES_FILTRO_VENDA,
  TIPOS_EXIBIDOS_VENDA,
  type PaginaVendas,
  type VendaDetalhe,
  type VendaResumo,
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
import { IconAlertTriangle, IconArrowBackUp, IconArrowLeft, IconBan } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { segmento } from '../../api/caminho';
import { apiErp } from '../../api/clientes';
import { query } from '../../api/http';
import { usePode } from '../../auth/permissoes';
import { useEu } from '../../auth/sessao';
import { Historico } from '../../componentes/FormularioEntidade';
import { formatarDecimal } from '../../componentes/grade/decimal';
import { Listagem, type ConfigListagem, type FiltroListagem } from '../../componentes/listagem/Listagem';
import { formatarData, formatarDataHora, formatarInteiro } from '../../util/formato';
import { ROTA_CONTAS } from '../financeiro/contas-comum';
import { ListaAlertasVendas } from './AlertasVendas';
import { ModalCancelarVenda } from './CancelarVenda';
import { ModalDevolverVenda } from './DevolverVenda';
import {
  AvisoSemDocumento,
  BotaoImprimirVenda,
  ComplementosFinalizada,
  FormularioVenda,
} from './FormularioVenda';
import { CartaoTroca } from './Trocas';
import {
  Bloco,
  Campo,
  diaOperacionalHoje,
  reais,
  RotuloLoja,
  useFiltroTreino,
  useOpcoesFormas,
  useOpcoesLojas,
  useOpcoesOperadores,
} from './comum';

export const ROTA_VENDAS = '/vendas';

const ROTULOS_SITUACAO_FILTRO: Record<(typeof SITUACOES_FILTRO_VENDA)[number], string> = {
  todas: 'Todas (exceto rascunho)',
  finalizada: 'Finalizada (OK)',
  cancelada: 'Cancelada',
  pedido_pendente: 'Pedido pendente',
  // F3-B56 (D249): o rascunho da venda do ERP, pelo período da criação (`iniciada_em`).
  rascunho: 'Rascunho',
};

/**
 * A marca da baixa interna (F3-B52b; PDV 16.14): a avaria ou o consumo lançados no caixa pela forma de baixa interna,
 * que não é venda (fora dos totais e dos relatórios).
 */
export function BadgeBaixaInterna() {
  return (
    <Badge variant="light" color="orange" data-testid="badge-baixa-interna">
      Baixa interna
    </Badge>
  );
}

export function BadgeSituacaoVenda({ status }: { status: string }) {
  const cor = status === 'finalizada' ? 'green' : status === 'cancelada' ? 'red' : 'gray';
  return (
    <Badge variant="light" color={cor}>
      {ROTULOS_STATUS_VENDA[status] ?? status}
    </Badge>
  );
}

/**
 * Vendas (ERP 15.4.1), só leitura das vendas do PDV (Fase 1C, bloco C12): filtros pelo dia operacional (padrão
 * hoje, D7), loja de contexto, caixa, tipo, situação, devolução, operador, vendedor (F3-B28), forma de pagamento e loja
 * de treino (O10, fora por padrão), com a coluna Vendedor; totalizadores de todas as vendas do filtro, com as
 * canceladas fora dos valores. Desde o F3-B52b, a baixa interna aparece com a marca "Baixa interna", fora dos totais
 * (contada à parte), e o filtro "Baixa interna" (todas, só elas, sem elas). Desde o F3-B58 (ERP 15.4.1; D108), a
 * "Nova venda" (o formulário da venda do ERP, `vendas.criar`), o filtro "Documento fiscal: Sem documento" e o Exportar
 * (`GET /vendas/exportacao`, na hora ou em tarefa; custo e lucro só com `vendas.ver_lucro`); a venda do ERP mostra o
 * caixa como "ERP".
 */
export function ListaVendas() {
  const lojas = useOpcoesLojas();
  const operadores = useOpcoesOperadores();
  const formas = useOpcoesFormas();
  const treino = useFiltroTreino();
  const hoje = diaOperacionalHoje();
  const config = useMemo<ConfigListagem<VendaResumo>>(() => {
    const filtros: FiltroListagem[] = [
      { campo: 'codigo', rotulo: 'Código', tipo: 'texto', placeholder: 'L01-C02-000123 ou 123' },
      { campo: 'cliente', rotulo: 'Cliente', tipo: 'texto', placeholder: 'Nome ou CPF/CNPJ' },
      { campo: 'dataInicial', rotulo: 'Data inicial (dia operacional)', tipo: 'data', padrao: hoje },
      { campo: 'dataFinal', rotulo: 'Data final (dia operacional)', tipo: 'data', padrao: hoje },
      { campo: 'lojaId', rotulo: 'Loja', tipo: 'loja', placeholder: 'Todas as lojas', opcoes: lojas },
      { campo: 'numeroCaixa', rotulo: 'Num. caixa', tipo: 'numero' },
      {
        campo: 'tipo',
        rotulo: 'Tipo',
        tipo: 'selecao',
        opcoes: TIPOS_EXIBIDOS_VENDA.map((t) => ({ value: t, label: ROTULOS_TIPO_VENDA[t] })),
      },
      {
        campo: 'situacao',
        rotulo: 'Situação',
        tipo: 'selecao',
        padrao: 'todas',
        opcoes: SITUACOES_FILTRO_VENDA.map((s) => ({ value: s, label: ROTULOS_SITUACAO_FILTRO[s] })),
      },
      {
        campo: 'devolucao',
        rotulo: 'Devolução',
        tipo: 'selecao',
        padrao: 'todas',
        opcoes: DEVOLUCOES_FILTRO_VENDA.map((d) => ({
          value: d,
          label: d === 'todas' ? 'Todas' : ROTULOS_DEVOLUCAO_VENDA[d]!,
        })),
      },
    ];
    if (operadores) {
      filtros.push({ campo: 'operadorId', rotulo: 'Operador PDV', tipo: 'selecao', opcoes: operadores });
      // F3-B28 (PDV 15): o vendedor da venda; a lista é a dos usuários, como a do operador (a loja sem vendedor, D28,
      // só não acha nada).
      filtros.push({ campo: 'vendedorId', rotulo: 'Vendedor', tipo: 'selecao', opcoes: operadores });
    }
    if (formas)
      filtros.push({
        campo: 'formaPagamentoId',
        rotulo: 'Forma de pagamento',
        tipo: 'selecao',
        opcoes: formas,
      });
    if (treino) filtros.push(treino);
    // F3-B52b (PDV 16.14): a baixa interna aparece na lista, com a marca e fora dos totais; o filtro a separa.
    filtros.push({
      campo: 'baixaInterna',
      rotulo: 'Baixa interna',
      tipo: 'selecao',
      padrao: 'todas',
      opcoes: BAIXA_INTERNA_FILTRO_VENDA.map((b) => ({ value: b, label: ROTULOS_BAIXA_INTERNA_FILTRO[b] })),
    });
    // F3-B58 (ERP 15.4.1; D108): as vendas sem documento fiscal (a venda do ERP até a fase fiscal).
    filtros.push({
      campo: 'documentoFiscal',
      rotulo: 'Documento fiscal',
      tipo: 'selecao',
      padrao: 'todos',
      opcoes: DOCUMENTOS_FISCAIS_FILTRO_VENDA.map((d) => ({
        value: d,
        label: ROTULOS_DOCUMENTO_FISCAL_FILTRO[d],
      })),
    });
    // F3-B21 (PDV 10.7): as vendas com item de peso digitado no caixa (o relatório por operador fica na Fase 5).
    filtros.push({
      campo: 'pesoDigitado',
      rotulo: 'Peso digitado',
      tipo: 'selecao',
      placeholder: 'Todas',
      opcoes: [{ value: 'true', label: 'Só com peso digitado' }],
    });
    filtros.push({
      campo: 'sessaoCaixaId',
      rotulo: 'Sessão de caixa',
      tipo: 'texto',
      oculto: true,
      rotuloOculto:
        'Mostrando só as vendas de uma sessão de caixa (link do fechamento). Remova o filtro para ver as vendas de todos os caixas.',
    });
    return {
      recurso: 'vendas',
      titulo: 'Vendas',
      ordenacaoPadrao: 'data:desc',
      rotaNovo: `${ROTA_VENDAS}/nova`,
      rotuloNovo: 'Nova venda',
      permissaoNovo: 'vendas.criar',
      rotaEdicao: (v) => `${ROTA_VENDAS}/${v.id}`,
      chaveLinha: (v) => v.id,
      filtros,
      colunas: [
        {
          campo: 'cliente',
          rotulo: 'Cliente',
          ordenavel: true,
          formato: (v) => v.clienteNome ?? 'Consumidor final',
        },
        { campo: 'codigo', rotulo: 'Código', ordenavel: true, formato: (v) => v.numeroExibicao },
        {
          campo: 'data',
          rotulo: 'Data',
          ordenavel: true,
          // O rascunho (F3-B56; D249) não tem finalização nem dia operacional: mostra a criação, que o período filtra.
          formato: (v) =>
            v.status === 'rascunho' ? (
              <Stack gap={0}>
                <span>{formatarDataHora(v.iniciadaEm)}</span>
                <Text size="xs" c="dimmed">
                  Criado (rascunho)
                </Text>
              </Stack>
            ) : (
              <Stack gap={0}>
                <span>{formatarDataHora(v.finalizadaEm)}</span>
                <Text size="xs" c="dimmed">
                  Dia {formatarData(v.diaOperacional)}
                </Text>
              </Stack>
            ),
        },
        { campo: 'tipo', rotulo: 'Tipo', ordenavel: true, formato: (v) => ROTULOS_TIPO_VENDA[v.tipo] },
        {
          campo: 'situacao',
          rotulo: 'Situação',
          ordenavel: true,
          formato: (v) => (
            <Group gap={4} wrap="nowrap">
              <BadgeSituacaoVenda status={v.status} />
              {v.baixaInterna && <BadgeBaixaInterna />}
            </Group>
          ),
        },
        {
          campo: 'total_bruto',
          rotulo: 'Total bruto',
          ordenavel: true,
          alinhamento: 'right',
          formato: (v) => reais(v.subtotalBruto),
        },
        {
          campo: 'total',
          rotulo: 'Total líquido',
          ordenavel: true,
          alinhamento: 'right',
          formato: (v) => reais(v.total),
        },
        {
          campo: 'loja',
          rotulo: 'Loja / Caixa',
          ordenavel: true,
          formato: (v) => (
            <Group gap={4} wrap="nowrap">
              <RotuloLoja codigo={v.lojaCodigo} nome={v.lojaNome} treino={v.lojaTreino} />
              <Text span size="sm" c="dimmed">
                · Cx {rotuloCaixaVenda(v.numeroCaixa)}
              </Text>
            </Group>
          ),
        },
        // F3-B28 (PDV 15): o vendedor escolhido no caixa (F7); vazio sem vendedor (D28).
        { campo: 'vendedor', rotulo: 'Vendedor', formato: (v) => v.vendedorNome ?? '—' },
      ],
      buscar: (params, sinal) => apiErp.get<PaginaVendas>(`/vendas${query(params)}`, { sinal }),
      exportar: (params, formato) =>
        apiErp.baixarOuTarefa(`/vendas/exportacao${query({ ...params, formato })}`),
      rodape: (p) => {
        const t = (p as PaginaVendas).totais;
        return (
          <Group justify="flex-end" gap="xl" data-testid="totais-vendas">
            <Text size="sm">
              Vendas: <b>{formatarInteiro(t.quantidade)}</b>
              {t.canceladas > 0 && ` (${formatarInteiro(t.canceladas)} cancelada(s), fora dos valores)`}
            </Text>
            <Text size="sm">
              Total bruto: <b>{reais(t.totalBruto)}</b>
            </Text>
            <Text size="sm">
              Descontos: <b>{reais(t.descontos)}</b>
            </Text>
            <Text size="sm">
              Total líquido: <b>{reais(t.totalLiquido)}</b>
            </Text>
            {t.baixasInternas > 0 && (
              <Text size="sm" c="dimmed" data-testid="totais-baixas-internas">
                Baixas internas: <b>{formatarInteiro(t.baixasInternas)}</b> (fora dos totais)
              </Text>
            )}
          </Group>
        );
      },
    };
  }, [lojas, operadores, formas, treino, hoje]);
  return <Listagem config={config} />;
}

const ABAS = ['dados', 'complementos', 'financeiro', 'fiscal', 'historico'] as const;
const qtd = (v: string) => formatarDecimal(Number(v), 3);

/** As origens do preço que a tabela de preços não tem (`ROTULOS_ORIGEM_PRECO` é a do motor, F2). */
const ROTULOS_ORIGEM_ITEM: Record<string, string> = {
  varejo: 'Varejo',
  loja: 'Preço da loja',
  promocional: 'Promocional',
  atacado: 'Atacado',
  quantidade: 'Faixa por quantidade',
  grupo_mix: 'Mix (grupo)',
  parcelado: 'Parcelado',
  manual: 'Preço digitado',
  balanca: 'Balança',
  orcamento: 'Orçamento',
  kit_rateio: 'Rateio do combo',
  embalagem: 'Embalagem',
};

/**
 * Venda (ERP 15.4.2): abas Dados gerais (cabeçalho, cliente e itens), Financeiro (pagamentos, totais e o lucro com
 * `vendas.ver_lucro`), Documento fiscal (vazio até a fase fiscal) e Histórico. Desde o F3-B11, o botão "Cancelar venda"
 * (`vendas.cancelar`, na venda do caixa finalizada) abre o modal do cancelamento pelo ERP (`CancelarVenda.tsx`); a
 * venda cancelada no ERP mostra a forma de devolução registrada. Desde o F3-B50, os alertas da venda (o crítico da venda
 * trocada cancelada no caixa) com o "Ciente" e o bloco "Trocas" (as trocas em que ela é a origem ou a venda nova, com os
 * itens, o vale e os avisos da troca). Desde o F3-B52b, a baixa interna com a marca e o motivo (a observação que o
 * caixa pediu). Desde o F3-B58, o rascunho da venda do ERP abre no formulário (`FormularioVenda.tsx`) para quem pode
 * alterá-lo (D244); a venda do ERP finalizada tem a aba Complementos editável (menos o valor do frete, D247), o
 * Imprimir (`impressao_venda`), o Cancelar e o aviso fixo da F3-Q38; os itens mostram o lote, a promoção, a origem do
 * preço, o peso digitado e os complementos. Desde o F3-B59, o "Devolver itens" (`vendas.cancelar` e `vendas.ver`, na
 * venda finalizada que não é baixa interna) abre a devolução feita no ERP (`DevolverVenda.tsx`); a devolução aparece no
 * bloco "Trocas", com o "Cancelar devolução". Emitir NF-e é da fase fiscal (3F).
 */
export function DetalheVenda() {
  const { id, aba } = useParams();
  const navigate = useNavigate();
  const pode = usePode();
  const eu = useEu();
  const r = useQuery({
    queryKey: ['venda', id],
    queryFn: ({ signal }) => apiErp.get<VendaDetalhe>(`/vendas/${segmento(id)}`, { sinal: signal }),
    enabled: !!id,
  });
  const v = r.data;
  const [cancelando, setCancelando] = useState(false);
  const [devolvendo, setDevolvendo] = useState(false);
  useDocumentTitle(`${v ? `Venda ${v.numeroExibicao}` : 'Venda'} · GenesisPDV`);
  const atual = (ABAS as readonly string[]).includes(aba ?? '') ? aba! : 'dados';
  if (r.isError) return <Alert color="red">{(r.error as Error).message}</Alert>;
  if (!v) return <Skeleton h={300} />;
  const erp = v.canal === 'erp';
  // D244: o rascunho é do usuário que o criou (`vendas.criar`); o dos outros, só com `vendas.editar`.
  const alteraEsta = pode('vendas.editar') || (pode('vendas.criar') && v.operadorId === eu.usuario.id);
  if (erp && v.status === 'rascunho' && alteraEsta)
    return <FormularioVenda key={`${v.id}:${v.versao}`} venda={v} />;
  return (
    <Stack gap="md">
      <Anchor component={Link} to={ROTA_VENDAS} size="sm">
        <Group gap={4}>
          <IconArrowLeft size={14} /> Vendas
        </Group>
      </Anchor>
      <Group gap="xs">
        <Title order={2} size="h3">
          Venda {v.numeroExibicao}
        </Title>
        <BadgeSituacaoVenda status={v.status} />
        {v.baixaInterna && <BadgeBaixaInterna />}
        {v.lojaTreino && (
          <Badge variant="light" color="grape">
            Loja de treino
          </Badge>
        )}
        <BotaoImprimirVenda venda={v} ml="auto" />
        {v.status === 'finalizada' &&
          !v.baixaInterna &&
          v.devolucao !== 'total' &&
          pode('vendas.cancelar') &&
          pode('vendas.ver') && (
            <Button
              variant="light"
              leftSection={<IconArrowBackUp size={16} />}
              onClick={() => setDevolvendo(true)}
            >
              Devolver itens
            </Button>
          )}
        {v.status === 'finalizada' && (v.tipo === 'pdv' || erp) && pode('vendas.cancelar') && (
          <Button
            color="red"
            variant="light"
            leftSection={<IconBan size={16} />}
            onClick={() => setCancelando(true)}
          >
            Cancelar venda
          </Button>
        )}
      </Group>
      <ModalCancelarVenda venda={v} aberto={cancelando} aoFechar={() => setCancelando(false)} />
      <ModalDevolverVenda venda={v} aberto={devolvendo} aoFechar={() => setDevolvendo(false)} />
      {erp && <AvisoSemDocumento />}
      {v.status === 'cancelada' && (
        <Alert color="red" icon={<IconAlertTriangle size={18} />} title="Venda cancelada">
          {formatarDataHora(v.canceladaEm)} no {v.cancelamentoOrigem === 'erp' ? 'ERP' : 'PDV'}
          {v.canceladaPorNome ? ` por ${v.canceladaPorNome}` : ''}
          {v.cancelamentoAutorizadoPorNome ? `, autorizado por ${v.cancelamentoAutorizadoPorNome}` : ''}.{' '}
          Motivo: {v.motivoCancelamento ?? '—'}
          {v.formaDevolucaoCancelamento && (
            <Text size="sm" mt={4} data-testid="forma-devolucao">
              Devolução ao cliente: {ROTULOS_FORMA_DEVOLUCAO_CANCELAMENTO[v.formaDevolucaoCancelamento]}{' '}
              {v.formaDevolucaoCancelamento === 'vale'
                ? '(o vale carrega o valor: nada é lançado no financeiro).'
                : '(com o financeiro integrado, o lançamento fica nas contas da venda, em "Devoluções de vendas").'}
            </Text>
          )}
        </Alert>
      )}
      {v.baixaInterna && (
        <Alert
          color="orange"
          icon={<IconAlertTriangle size={18} />}
          title="Baixa interna"
          data-testid="aviso-baixa-interna"
        >
          Avaria ou consumo da loja lançado no caixa com a forma de baixa interna: não é venda e fica fora dos
          totais e dos relatórios de venda. Motivo: {v.observacao ?? '—'}
        </Alert>
      )}
      <ListaAlertasVendas
        alertas={v.alertas}
        base="/vendas"
        invalidar={[['venda', v.id]]}
        vendaAtualId={v.id}
      />
      {!v.relogioConfiavel && (
        <Alert color="yellow" icon={<IconAlertTriangle size={18} />}>
          O relógio do caixa não estava confiável quando a venda foi feita: data e hora podem estar erradas.
        </Alert>
      )}
      <Tabs
        value={atual}
        onChange={(a) => navigate(`${ROTA_VENDAS}/${v.id}/${a ?? 'dados'}`, { replace: true })}
      >
        <Tabs.List>
          <Tabs.Tab value="dados">Dados gerais</Tabs.Tab>
          {erp && <Tabs.Tab value="complementos">Complementos</Tabs.Tab>}
          <Tabs.Tab value="financeiro">Financeiro</Tabs.Tab>
          <Tabs.Tab value="fiscal">Documento fiscal</Tabs.Tab>
          <Tabs.Tab value="historico">Histórico</Tabs.Tab>
        </Tabs.List>
        <Tabs.Panel value="dados" pt="md">
          <Stack gap="md">
            <SimpleGrid cols={{ base: 1, md: 3 }}>
              <Bloco titulo="Venda">
                <Campo rotulo="Código">{v.numeroExibicao}</Campo>
                <Campo rotulo="Tipo">{ROTULOS_TIPO_VENDA[v.tipo]}</Campo>
                <Campo rotulo="Iniciada">{formatarDataHora(v.iniciadaEm)}</Campo>
                <Campo rotulo="Finalizada">{formatarDataHora(v.finalizadaEm)}</Campo>
                <Campo rotulo="Dia operacional">{formatarData(v.diaOperacional)}</Campo>
                <Campo rotulo="Tipo de preço">{v.tipoPreco}</Campo>
              </Bloco>
              <Bloco titulo="Loja e caixa">
                <Campo rotulo="Loja">
                  <RotuloLoja codigo={v.lojaCodigo} nome={v.lojaNome} treino={v.lojaTreino} />
                </Campo>
                <Campo rotulo="Caixa">{rotuloCaixaVenda(v.numeroCaixa)}</Campo>
                <Campo rotulo="Terminal">{v.terminalDescricao ?? '—'}</Campo>
                <Campo rotulo="Operador">{v.operadorNome ?? '—'}</Campo>
                <Campo rotulo="Vendedor">{v.vendedorNome ?? '—'}</Campo>
                <Campo rotulo="Sessão de caixa">
                  {v.sessaoCaixaId && pode('fechamentos_caixa.ver') ? (
                    <Anchor
                      component={Link}
                      to={`/financeiro/fechamentos-caixa/${v.sessaoCaixaId}`}
                      size="sm"
                    >
                      Ver fechamento
                    </Anchor>
                  ) : (
                    '—'
                  )}
                </Campo>
              </Bloco>
              <Bloco titulo="Cliente">
                <Campo rotulo="Cliente">
                  {v.clienteId && pode('pessoas.ver') ? (
                    <Anchor component={Link} to={`/pessoas/${v.clienteId}`} size="sm">
                      {v.clienteNome}
                    </Anchor>
                  ) : (
                    (v.clienteNome ?? 'Consumidor final')
                  )}
                </Campo>
                <Campo rotulo="CPF/CNPJ na nota">{v.cpfCnpjNota ?? '—'}</Campo>
                <Campo rotulo="Observação">{v.observacao ?? '—'}</Campo>
              </Bloco>
            </SimpleGrid>
            <Table.ScrollContainer minWidth={720}>
              <Table striped aria-label="Itens da venda">
                <Table.Thead>
                  <Table.Tr>
                    <Table.Th>#</Table.Th>
                    <Table.Th>Produto</Table.Th>
                    <Table.Th ta="right">Quantidade</Table.Th>
                    <Table.Th>Un.</Table.Th>
                    <Table.Th>Lote</Table.Th>
                    <Table.Th ta="right">Preço unitário</Table.Th>
                    <Table.Th ta="right">Desconto</Table.Th>
                    <Table.Th ta="right">Total</Table.Th>
                  </Table.Tr>
                </Table.Thead>
                <Table.Tbody>
                  {v.itens.map((i) => (
                    <Table.Tr key={i.id} style={i.cancelado ? { textDecoration: 'line-through' } : undefined}>
                      <Table.Td>{i.sequencia}</Table.Td>
                      <Table.Td>
                        <Stack gap={0}>
                          <span>
                            {i.produtoCodigo ? `${i.produtoCodigo} - ` : ''}
                            {i.descricao}
                          </span>
                          {(i.kitDescricao || i.cancelado) && (
                            <Text size="xs" c="dimmed">
                              {i.kitDescricao ? `Combo: ${i.kitDescricao}` : ''}
                              {i.cancelado
                                ? ` Item cancelado${i.canceladoPorNome ? ` por ${i.canceladoPorNome}` : ''}`
                                : ''}
                            </Text>
                          )}
                          {i.complementos.length > 0 && (
                            <Text size="xs" c="dimmed" data-testid="complementos-item">
                              {i.complementos
                                .map(
                                  (c) =>
                                    `${c.grupoNome}: ${c.descricao}${dec(c.precoAdicional).gt(0) ? ` (+ ${reais(c.precoAdicional)})` : ''}`,
                                )
                                .join(' · ')}
                            </Text>
                          )}
                          <Group gap={4}>
                            <Badge size="xs" color="gray" variant="outline" data-testid="origem-preco">
                              {ROTULOS_ORIGEM_ITEM[i.origemPreco] ?? i.origemPreco}
                            </Badge>
                            {(i.promocaoId || dec(i.descontoPromocao).gt(0)) && (
                              <Badge size="xs" color="teal" variant="light" data-testid="promocao-item">
                                Promoção
                                {dec(i.descontoPromocao).gt(0) ? ` −${reais(i.descontoPromocao)}` : ''}
                              </Badge>
                            )}
                          </Group>
                          {(i.pesoDigitado || i.origemEntrada === 'etiqueta') && (
                            <Group gap={4}>
                              {i.pesoDigitado && (
                                <Badge size="xs" color="orange" variant="light" data-testid="peso-digitado">
                                  Peso digitado
                                </Badge>
                              )}
                              {i.origemEntrada === 'etiqueta' && (
                                <Badge size="xs" color="gray" variant="light">
                                  Etiqueta de balança
                                </Badge>
                              )}
                            </Group>
                          )}
                        </Stack>
                      </Table.Td>
                      <Table.Td ta="right">{qtd(i.quantidade)}</Table.Td>
                      <Table.Td>{i.unidade}</Table.Td>
                      <Table.Td>
                        {i.lote ? (
                          <Stack gap={0}>
                            <span>{i.lote}</span>
                            {i.validadeLote && (
                              <Text size="xs" c="dimmed">
                                val. {formatarData(i.validadeLote)}
                              </Text>
                            )}
                          </Stack>
                        ) : (
                          '—'
                        )}
                      </Table.Td>
                      <Table.Td ta="right">{`R$ ${formatarDecimal(Number(i.precoUnitario), 4)}`}</Table.Td>
                      <Table.Td ta="right">
                        {reais(decTexto(dec(i.descontoItem).plus(dec(i.descontoRateado)), 2))}
                      </Table.Td>
                      <Table.Td ta="right">{reais(i.valorLiquido)}</Table.Td>
                    </Table.Tr>
                  ))}
                </Table.Tbody>
              </Table>
            </Table.ScrollContainer>
            {v.trocas.length > 0 && (
              <Stack gap="xs" data-testid="trocas-da-venda">
                <Text fw={600} size="sm">
                  Trocas ({v.trocas.length})
                </Text>
                {v.trocas.map((t) => (
                  <CartaoTroca key={t.id} troca={t} vendaAtualId={v.id} invalidar={[['venda', v.id]]} />
                ))}
              </Stack>
            )}
          </Stack>
        </Tabs.Panel>
        {erp && (
          <Tabs.Panel value="complementos" pt="md">
            {atual === 'complementos' && (
              <ComplementosFinalizada
                key={v.versao}
                venda={v}
                editavel={v.status === 'finalizada' && alteraEsta}
              />
            )}
          </Tabs.Panel>
        )}
        <Tabs.Panel value="financeiro" pt="md">
          <Stack gap="md">
            <Table.ScrollContainer minWidth={600}>
              <Table striped aria-label="Pagamentos da venda">
                <Table.Thead>
                  <Table.Tr>
                    <Table.Th>Forma de pagamento</Table.Th>
                    <Table.Th ta="right">Valor</Table.Th>
                    <Table.Th ta="right">Recebido</Table.Th>
                    <Table.Th ta="right">Troco</Table.Th>
                    <Table.Th>Situação</Table.Th>
                    <Table.Th>Detalhes</Table.Th>
                  </Table.Tr>
                </Table.Thead>
                <Table.Tbody>
                  {v.pagamentos.map((pg) => (
                    <Table.Tr key={pg.id}>
                      <Table.Td>{pg.descricaoForma}</Table.Td>
                      <Table.Td ta="right">{reais(pg.valor)}</Table.Td>
                      <Table.Td ta="right">{reais(pg.valorRecebido)}</Table.Td>
                      <Table.Td ta="right">{reais(pg.troco)}</Table.Td>
                      <Table.Td>{pg.status}</Table.Td>
                      <Table.Td>
                        {[
                          pg.bandeiraNome,
                          pg.nsu && `NSU ${pg.nsu}`,
                          pg.autorizacao && `Aut. ${pg.autorizacao}`,
                        ]
                          .filter(Boolean)
                          .join(' · ') || (pg.vencimentos.length ? '' : '—')}
                        {pg.vencimentos.length > 0 && (
                          <Text size="xs" data-testid="vencimentos-pagamento">
                            {pg.vencimentos
                              .map((x) => `${x.numero}ª ${formatarData(x.vencimento)} ${reais(x.valor)}`)
                              .join(' · ')}
                          </Text>
                        )}
                      </Table.Td>
                    </Table.Tr>
                  ))}
                </Table.Tbody>
              </Table>
            </Table.ScrollContainer>
            {v.contas.length > 0 && (
              <Bloco titulo="Contas no financeiro">
                <Stack gap={4} data-testid="contas-da-venda">
                  {v.contas.map((c) => (
                    <Text size="sm" key={c.id}>
                      <Anchor component={Link} to={`${ROTA_CONTAS[c.tipo]}/${c.id}`} size="sm">
                        {c.tipo === 'receber' ? 'A receber' : 'A pagar'} nº {c.codigo}
                      </Anchor>{' '}
                      · {c.descricao} · {reais(c.valorTotal)}
                    </Text>
                  ))}
                </Stack>
              </Bloco>
            )}
            <SimpleGrid cols={{ base: 1, md: 2 }}>
              <Bloco titulo="Totais">
                <Campo rotulo="Subtotal">{reais(v.subtotalBruto)}</Campo>
                <Campo rotulo="Desconto nos itens">{reais(v.descontoItens)}</Campo>
                <Campo rotulo="Desconto no total">{reais(v.descontoTotal)}</Campo>
                <Campo rotulo="Acréscimo">{reais(v.acrescimoTotal)}</Campo>
                {dec(v.valorFrete).gt(0) && <Campo rotulo="Frete">{reais(v.valorFrete)}</Campo>}
                <Campo rotulo="Total">
                  <b>{reais(v.total)}</b>
                </Campo>
                <Campo rotulo="Troco">{reais(v.troco)}</Campo>
              </Bloco>
              {v.lucro && (
                <Bloco titulo="Lucro">
                  <Campo rotulo="Custo">{reais(v.lucro.custo)}</Campo>
                  <Campo rotulo="Lucro">{reais(v.lucro.lucro)}</Campo>
                  <Campo rotulo="Margem">
                    {v.lucro.margemPct === null ? '—' : `${formatarDecimal(Number(v.lucro.margemPct), 2)}%`}
                  </Campo>
                </Bloco>
              )}
            </SimpleGrid>
          </Stack>
        </Tabs.Panel>
        <Tabs.Panel value="fiscal" pt="md">
          <Text c="dimmed" data-testid="documento-fiscal">
            Documento fiscal: Fase 3F (a emissão da NFC-e e da NF-e chega com a fase fiscal). Situação fiscal
            da venda: {ROTULOS_STATUS_FISCAL_VENDA[v.statusFiscal] ?? v.statusFiscal}.
          </Text>
        </Tabs.Panel>
        <Tabs.Panel value="historico" pt="md">
          {atual === 'historico' && <Historico entidade="vendas" registroId={v.id} />}
        </Tabs.Panel>
      </Tabs>
    </Stack>
  );
}
