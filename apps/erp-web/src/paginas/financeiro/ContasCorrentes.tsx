import {
  alterarContaCorrenteSchema,
  criarContaCorrenteSchema,
  lancamentoContaCorrenteSchema,
  planoValeNaLoja,
  ROTULOS_ORIGEM_MOVIMENTO_CONTA_CORRENTE,
  ROTULOS_TIPO_CONTA_CORRENTE,
  TIPOS_CONTA_CORRENTE,
  transferenciaContaCorrenteSchema,
  validarDigitado,
  type ContaCorrenteDetalhe,
  type ContaCorrenteResumo,
  type ExtratoContaCorrente,
  type LinhaExtratoContaCorrente,
  type NaturezaMovimentoContaCorrente,
  type OpcoesContaCorrente,
  type Pagina,
  type ResultadoMovimentoContaCorrente,
  type TipoContaCorrente,
} from '@genesis/shared';
import {
  Alert,
  Anchor,
  Badge,
  Button,
  Grid,
  Group,
  Modal,
  SegmentedControl,
  Select,
  Stack,
  Switch,
  Table,
  Text,
  TextInput,
} from '@mantine/core';
import { useForm } from '@mantine/form';
import { modals } from '@mantine/modals';
import { notifications } from '@mantine/notifications';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { segmento } from '../../api/caminho';
import { apiErp } from '../../api/clientes';
import { ErroRequisicao, query } from '../../api/http';
import { usePode } from '../../auth/permissoes';
import { useEu } from '../../auth/sessao';
import { useCadastro } from '../../componentes/cadastro';
import { FormularioEntidade } from '../../componentes/FormularioEntidade';
import { formatarDecimal, textoDecimal } from '../../componentes/grade/decimal';
import { Listagem, type ConfigListagem } from '../../componentes/listagem/Listagem';
import { errosDaApi, errosDoZod } from '../../util/erros';
import { NaoEncontrado } from '../Erros';
import { badgeAtivo, OPCOES_SITUACAO } from '../estoques/Estoques';
import { reais, useFiltroTreino, useOpcoesLojas } from '../vendas/comum';

/**
 * Contas correntes (Fase 4, F4-B5; ERP 14.7; MD 3.9.2, 3.9.3; README do ERP › decisão 139): a listagem, o cadastro
 * (aba Dados) e o extrato do período (aba Extrato) com o lançamento manual e a transferência. A conta de outra loja não
 * aparece, e a sem loja só para quem vê todas as lojas (a API recusa com 403); o "Caixa – loja" e o "Caixa interno"
 * são do sistema: não se excluem, não se inativam e não mudam de tipo nem de loja.
 */
export const ROTA_CONTAS_CORRENTES = '/financeiro/contas-correntes';

const OPCOES_TIPO = TIPOS_CONTA_CORRENTE.map((t) => ({ value: t, label: ROTULOS_TIPO_CONTA_CORRENTE[t] }));

const CHAVE_OPCOES = ['contas_correntes', 'opcoes'];

/** Hoje no relógio do navegador (`AAAA-MM-DD`): o padrão das datas (a API confere a data não futura no fuso da loja). */
function hojeLocal(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

const dataBr = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;

/** O valor com sinal em cor: o negativo em vermelho (saída, saldo devedor). */
function Valor({ v, forte }: { v: string; forte?: boolean }) {
  const n = Number(v);
  return (
    <Text span size="sm" fw={forte ? 600 : undefined} c={n < 0 ? 'red' : undefined}>
      {reais(v)}
    </Text>
  );
}

/** O valor de uma saída, sem sinal (a coluna já diz que sai), em vermelho quando passa de zero. */
function ValorSaida({ v }: { v: string }) {
  return (
    <Text span size="sm" c={Number(v) > 0 ? 'red' : undefined}>
      {reais(v)}
    </Text>
  );
}

/** O valor sem o sinal (a linha do extrato traz o sinal; as colunas Entrada e Saída, não). */
const semSinal = (v: string) => v.replace(/^-/, '');

const rotuloBanco = (b: { codigo: string; nome: string; nomeCurto: string | null }) =>
  `${b.codigo} - ${b.nomeCurto ?? b.nome}`;

/** Contas correntes – listagem (ERP 14.7): Descrição, Banco, Saldo atual, Tipo, Loja. */
export function ListaContasCorrentes() {
  const lojas = useOpcoesLojas();
  const treino = useFiltroTreino();
  const config = useMemo<ConfigListagem<ContaCorrenteResumo>>(
    () => ({
      recurso: 'contas_correntes',
      titulo: 'Contas correntes',
      ordenacaoPadrao: 'descricao:asc',
      rotaNovo: `${ROTA_CONTAS_CORRENTES}/novo`,
      rotuloNovo: 'Nova conta',
      rotaEdicao: (c) => `${ROTA_CONTAS_CORRENTES}/${c.id}`,
      chaveLinha: (c) => c.id,
      filtros: [
        { campo: 'descricao', rotulo: 'Descrição', tipo: 'texto' },
        { campo: 'tipo', rotulo: 'Tipo', tipo: 'selecao', opcoes: OPCOES_TIPO },
        // Seleção comum (não o filtro `loja`, que viria com a loja do cabeçalho e esconderia as contas sem loja).
        { campo: 'lojaId', rotulo: 'Loja', tipo: 'selecao', opcoes: lojas },
        { campo: 'situacao', rotulo: 'Situação', tipo: 'selecao', padrao: 'ativos', opcoes: OPCOES_SITUACAO },
        ...(treino ? [treino] : []),
      ],
      colunas: [
        { campo: 'descricao', rotulo: 'Descrição', ordenavel: true },
        {
          campo: 'bancoCodigo',
          rotulo: 'Banco',
          ordenavel: true,
          formato: (c) => (c.bancoCodigo ? `${c.bancoCodigo} - ${c.bancoNome ?? ''}` : '—'),
        },
        {
          campo: 'saldoAtual',
          rotulo: 'Saldo atual',
          ordenavel: true,
          alinhamento: 'right',
          formato: (c) => <Valor v={c.saldoAtual} />,
        },
        {
          campo: 'tipo',
          rotulo: 'Tipo',
          ordenavel: true,
          formato: (c) => ROTULOS_TIPO_CONTA_CORRENTE[c.tipo],
        },
        {
          campo: 'lojaNome',
          rotulo: 'Loja',
          ordenavel: true,
          formato: (c) => c.lojaNome ?? 'Todas (sem loja)',
        },
        {
          campo: 'ativa',
          rotulo: 'Ativa',
          ordenavel: true,
          alinhamento: 'center',
          largura: 90,
          formato: (c) => badgeAtivo(c.ativa),
        },
      ],
      buscar: (params, sinal) =>
        apiErp.get<Pagina<ContaCorrenteResumo>>(`/contas-correntes${query(params)}`, { sinal }),
    }),
    [lojas, treino],
  );
  return <Listagem config={config} />;
}

interface Valores extends Record<string, unknown> {
  descricao: string;
  tipo: TipoContaCorrente;
  bancoCodigo: string | null;
  agencia: string;
  agenciaDigito: string;
  conta: string;
  contaDigito: string;
  carteira: string;
  convenioBoleto: string;
  chavePix: string;
  saldoInicial: string;
  dataSaldo: string;
  lojaId: string | null;
  ativa: boolean;
}

const decimalTela = (v: string) => formatarDecimal(Number(v), 2);

/** Contas correntes – formulário (ERP 14.7): as abas Dados e Extrato. */
export function FormularioContaCorrente() {
  const { id, aba } = useParams();
  const pode = usePode();
  const eu = useEu();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const confirmarInativacao = useRef(false);
  // A aba vai na rota (`/:id/extrato`), para o link da transferência abrir o extrato da outra conta.
  const abaAtiva = id && aba === 'extrato' ? 'extrato' : 'dados';
  const setAba = (a: string) =>
    id && navigate(`${ROTA_CONTAS_CORRENTES}/${id}${a === 'dados' ? '' : `/${a}`}`, { replace: true });
  const form = useForm<Valores>({
    mode: 'controlled',
    initialValues: {
      descricao: '',
      tipo: 'conta_corrente',
      bancoCodigo: null,
      agencia: '',
      agenciaDigito: '',
      conta: '',
      contaDigito: '',
      carteira: '',
      convenioBoleto: '',
      chavePix: '',
      saldoInicial: '0,00',
      dataSaldo: hojeLocal(),
      // Quem não vê todas as lojas só cadastra conta de uma delas (a sem loja é só de quem vê todas).
      lojaId: eu.todasLojas ? null : (eu.lojas[0]?.id ?? null),
      ativa: true,
    },
  });
  const opcoes = useQuery({
    queryKey: CHAVE_OPCOES,
    queryFn: () => apiErp.get<OpcoesContaCorrente>('/contas-correntes/opcoes'),
  });
  const c = useCadastro<ContaCorrenteDetalhe, Valores>({
    api: '/contas-correntes',
    rota: ROTA_CONTAS_CORRENTES,
    recurso: 'contas_correntes',
    id,
    form,
    paraValores: (d) => ({
      descricao: d.descricao,
      tipo: d.tipo,
      bancoCodigo: d.bancoCodigo,
      agencia: d.agencia ?? '',
      agenciaDigito: d.agenciaDigito ?? '',
      conta: d.conta ?? '',
      contaDigito: d.contaDigito ?? '',
      carteira: d.carteira ?? '',
      convenioBoleto: d.convenioBoleto ?? '',
      chavePix: d.chavePix ?? '',
      saldoInicial: decimalTela(d.saldoInicial),
      dataSaldo: d.dataSaldo,
      lojaId: d.lojaId,
      ativa: d.ativa,
    }),
    paraCorpo: (v) => ({
      ...v,
      // O caixa não tem banco (o banco que ficou escolhido antes de trocar o tipo não vai).
      bancoCodigo: v.tipo === 'caixa' ? null : v.bancoCodigo,
      saldoInicial: textoDecimal(v.saldoInicial) ?? v.saldoInicial,
      confirmarInativacao: confirmarInativacao.current,
    }),
    schemaCriar: criarContaCorrenteSchema,
    schemaAlterar: alterarContaCorrenteSchema,
    aoErroCampos: () => setAba('dados'),
    // A descrição e a situação aparecem nas opções (o destino da transferência); o saldo inicial muda o extrato.
    aoGravar: (d) => {
      void queryClient.invalidateQueries({ queryKey: CHAVE_OPCOES });
      void queryClient.invalidateQueries({ queryKey: ['contas_correntes', d.id, 'extrato'] });
    },
  });

  // Inativar com saldo diferente de zero: a API pede a confirmação (422 CONFIRMAR_INATIVACAO) e a tela pergunta.
  useEffect(() => {
    const e = c.erro;
    if (!(e instanceof ErroRequisicao) || e.corpo.detalhes?.codigo !== 'CONFIRMAR_INATIVACAO') return;
    modals.openConfirmModal({
      title: 'Inativar conta com saldo',
      children: (
        <Text size="sm">
          {e.message} A conta some das escolhas (formas de pagamento, baixas, transferências), mas o extrato
          continua guardado.
        </Text>
      ),
      labels: { confirm: 'Inativar mesmo assim', cancel: 'Cancelar' },
      onConfirm: () => {
        confirmarInativacao.current = true;
        c.salvar();
        confirmarInativacao.current = false;
      },
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [c.erro]);

  if (c.naoEncontrado) return <NaoEncontrado inicio={ROTA_CONTAS_CORRENTES} />;
  const d = c.registro.data;
  const v = form.getValues();
  const sistema = !!d?.chaveSistema;
  const opcoesLojas = eu.lojas.map((l) => ({
    value: l.id,
    label: `${l.codigo} - ${l.nome}${l.treino ? ' (treino)' : ''}`,
  }));
  // A loja gravada que o usuário não tem mais na lista (inativa) continua aparecendo no campo.
  if (d?.lojaId && !opcoesLojas.some((o) => o.value === d.lojaId))
    opcoesLojas.push({ value: d.lojaId, label: d.lojaNome ?? 'Loja' });
  const bancos = (opcoes.data?.bancos ?? []).map((b) => ({ value: b.codigo, label: rotuloBanco(b) }));
  if (d?.bancoCodigo && !bancos.some((b) => b.value === d.bancoCodigo))
    bancos.push({ value: d.bancoCodigo, label: `${d.bancoCodigo} - ${d.bancoNome ?? ''}` });
  const podeExcluir = !c.novo && pode('contas_correntes.excluir') && !sistema && !d?.comMovimento;

  return (
    <FormularioEntidade
      titulo={c.novo ? 'Nova conta corrente' : (d?.descricao ?? 'Conta corrente')}
      situacao={d ? (d.ativa ? { rotulo: 'Ativa', cor: 'green' } : { rotulo: 'Inativa', cor: 'gray' }) : null}
      alteradoEm={d?.atualizadoEm}
      alteradoPor={d?.atualizadoPorNome}
      carregando={!c.novo && c.registro.isPending}
      salvando={c.salvando}
      somenteLeitura={!pode(c.novo ? 'contas_correntes.criar' : 'contas_correntes.editar')}
      sujo={form.isDirty()}
      rotaVoltar={ROTA_CONTAS_CORRENTES}
      rotaNovo={!c.novo && pode('contas_correntes.criar') ? `${ROTA_CONTAS_CORRENTES}/novo` : undefined}
      aoSalvar={c.salvar}
      aoExcluir={podeExcluir ? c.excluir : undefined}
      // O pedido de confirmação da inativação vira o modal acima, não o aviso de erro.
      erro={
        c.erro instanceof ErroRequisicao && c.erro.corpo.detalhes?.codigo === 'CONFIRMAR_INATIVACAO'
          ? null
          : c.erro
      }
      aoRecarregar={c.recarregar}
      historico={d ? { entidade: 'contas_correntes', registroId: d.id } : undefined}
      abaAtiva={abaAtiva}
      aoMudarAba={setAba}
      abas={[
        {
          valor: 'dados',
          rotulo: 'Dados',
          comErro: Object.keys(form.errors).length > 0,
          conteudo: (
            <Grid>
              {sistema && (
                <Grid.Col span={12}>
                  <Alert color="blue" variant="light">
                    Conta do sistema: as vendas e o caixa lançam nela. Muda a descrição, os dados do banco e o
                    saldo inicial; o tipo e a loja ficam, e ela não se inativa nem se exclui.
                  </Alert>
                </Grid.Col>
              )}
              <Grid.Col span={{ base: 12, sm: 6 }}>
                <TextInput
                  label="Descrição"
                  required
                  maxLength={60}
                  placeholder="Ex.: Banco X – conta movimento"
                  {...form.getInputProps('descricao')}
                />
              </Grid.Col>
              <Grid.Col span={{ base: 12, sm: 3 }}>
                <Select
                  label="Tipo"
                  required
                  data={OPCOES_TIPO}
                  allowDeselect={false}
                  disabled={sistema}
                  {...form.getInputProps('tipo')}
                />
              </Grid.Col>
              <Grid.Col span={{ base: 12, sm: 3 }}>
                <Select
                  label="Loja"
                  data={opcoesLojas}
                  clearable={eu.todasLojas}
                  allowDeselect={eu.todasLojas}
                  placeholder={eu.todasLojas ? 'Todas (sem loja)' : undefined}
                  description={
                    eu.todasLojas ? 'Sem loja: só quem vê todas as lojas enxerga a conta' : undefined
                  }
                  disabled={sistema}
                  {...form.getInputProps('lojaId')}
                />
              </Grid.Col>
              {v.tipo !== 'caixa' && (
                <>
                  <Grid.Col span={{ base: 12, sm: 6 }}>
                    <Select
                      label="Banco"
                      required
                      searchable
                      data={bancos}
                      nothingFoundMessage="Nenhum banco com esse código ou nome"
                      placeholder={opcoes.isPending ? 'Carregando…' : 'Código ou nome'}
                      {...form.getInputProps('bancoCodigo')}
                    />
                  </Grid.Col>
                  <Grid.Col span={{ base: 8, sm: 2 }}>
                    <TextInput label="Agência" maxLength={10} {...form.getInputProps('agencia')} />
                  </Grid.Col>
                  <Grid.Col span={{ base: 4, sm: 1 }}>
                    <TextInput label="Dígito" maxLength={2} {...form.getInputProps('agenciaDigito')} />
                  </Grid.Col>
                  <Grid.Col span={{ base: 8, sm: 2 }}>
                    <TextInput label="Conta" maxLength={20} {...form.getInputProps('conta')} />
                  </Grid.Col>
                  <Grid.Col span={{ base: 4, sm: 1 }}>
                    <TextInput label="Dígito" maxLength={2} {...form.getInputProps('contaDigito')} />
                  </Grid.Col>
                  <Grid.Col span={{ base: 6, sm: 2 }}>
                    <TextInput label="Carteira" maxLength={5} {...form.getInputProps('carteira')} />
                  </Grid.Col>
                  <Grid.Col span={{ base: 6, sm: 4 }}>
                    <TextInput
                      label="Convênio do boleto"
                      maxLength={30}
                      {...form.getInputProps('convenioBoleto')}
                    />
                  </Grid.Col>
                  <Grid.Col span={{ base: 12, sm: 6 }}>
                    <TextInput label="Chave Pix" maxLength={77} {...form.getInputProps('chavePix')} />
                  </Grid.Col>
                </>
              )}
              <Grid.Col span={{ base: 6, sm: 3 }}>
                <TextInput
                  label="Saldo inicial"
                  description="Pode ser negativo (cheque especial)"
                  {...form.getInputProps('saldoInicial')}
                />
              </Grid.Col>
              <Grid.Col span={{ base: 6, sm: 3 }}>
                <TextInput
                  label="Data do saldo"
                  type="date"
                  required
                  description="Os movimentos antes dela não contam no saldo"
                  {...form.getInputProps('dataSaldo')}
                />
              </Grid.Col>
              {d && (
                <Grid.Col span={{ base: 12, sm: 3 }}>
                  <Text size="sm" fw={500}>
                    Saldo atual
                  </Text>
                  <Valor v={d.saldoAtual} forte />
                </Grid.Col>
              )}
              <Grid.Col span={12}>
                <Switch
                  label="Ativa"
                  disabled={sistema}
                  {...form.getInputProps('ativa', { type: 'checkbox' })}
                />
                {d?.comMovimento && (
                  <Text size="xs" c="dimmed" mt={4}>
                    A conta tem movimentos: não se exclui, só se inativa.
                  </Text>
                )}
              </Grid.Col>
            </Grid>
          ),
        },
        ...(d
          ? [
              {
                valor: 'extrato',
                rotulo: 'Extrato',
                consulta: true,
                conteudo: <AbaExtrato conta={d} opcoes={opcoes.data} />,
              },
            ]
          : []),
      ]}
    />
  );
}

/** A aba Extrato (ERP 14.7): o período (o mês corrente de padrão), o saldo anterior, as linhas e os totais. */
function AbaExtrato({ conta, opcoes }: { conta: ContaCorrenteDetalhe; opcoes?: OpcoesContaCorrente }) {
  const pode = usePode();
  const hoje = hojeLocal();
  const [inicio, setInicio] = useState(`${hoje.slice(0, 8)}01`);
  const [fim, setFim] = useState(hoje);
  const [modal, setModal] = useState<'lancamento' | 'transferencia' | null>(null);
  const periodoValido = !!inicio && !!fim && inicio <= fim;
  const extrato = useQuery({
    queryKey: ['contas_correntes', conta.id, 'extrato', inicio, fim],
    queryFn: () =>
      apiErp.get<ExtratoContaCorrente>(
        `/contas-correntes/${segmento(conta.id)}/extrato${query({ inicio, fim })}`,
      ),
    enabled: periodoValido,
  });
  const podeLancar = pode('contas_correntes.lancar') && conta.ativa;
  const x = extrato.data;
  return (
    <Stack gap="sm">
      <Group align="flex-end" justify="space-between">
        <Group align="flex-end">
          <TextInput
            label="De"
            type="date"
            value={inicio}
            onChange={(e) => setInicio(e.currentTarget.value)}
          />
          <TextInput label="Até" type="date" value={fim} onChange={(e) => setFim(e.currentTarget.value)} />
        </Group>
        {podeLancar && (
          <Group>
            <Button variant="light" onClick={() => setModal('lancamento')}>
              Lançamento manual
            </Button>
            <Button variant="light" onClick={() => setModal('transferencia')}>
              Transferência
            </Button>
          </Group>
        )}
      </Group>
      {!periodoValido && <Alert color="yellow">Escolha um período com o início antes do fim.</Alert>}
      {extrato.isError && <Alert color="red">{(extrato.error as Error).message}</Alert>}
      {x && (
        <>
          <Group gap="xl">
            <Text size="sm">
              Saldo anterior (antes de {dataBr(x.inicio)}): <Valor v={x.saldoAnterior} forte />
            </Text>
            <Text size="sm">
              Saldo inicial {reais(x.saldoInicial)} em {dataBr(x.dataSaldo)}
            </Text>
          </Group>
          <Table striped withTableBorder>
            <Table.Thead>
              <Table.Tr>
                <Table.Th>Data</Table.Th>
                <Table.Th>Descrição</Table.Th>
                <Table.Th>Documento/origem</Table.Th>
                <Table.Th>Plano de contas</Table.Th>
                <Table.Th ta="right">Entrada</Table.Th>
                <Table.Th ta="right">Saída</Table.Th>
                <Table.Th ta="right">Saldo</Table.Th>
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              {x.linhas.length === 0 && (
                <Table.Tr>
                  <Table.Td colSpan={7}>
                    <Text size="sm" c="dimmed">
                      Nenhum movimento no período.
                    </Text>
                  </Table.Td>
                </Table.Tr>
              )}
              {x.linhas.map((l) => (
                <LinhaExtrato key={l.id} l={l} />
              ))}
            </Table.Tbody>
          </Table>
          <Group gap="xl" justify="flex-end">
            <Text size="sm">
              Entradas: <Valor v={x.totalEntradas} />
            </Text>
            <Text size="sm">
              Saídas: <ValorSaida v={x.totalSaidas} />
            </Text>
            <Text size="sm">
              Saldo final: <Valor v={x.saldoFinal} forte />
            </Text>
          </Group>
        </>
      )}
      {modal === 'lancamento' && (
        <ModalLancamento conta={conta} opcoes={opcoes} aoFechar={() => setModal(null)} />
      )}
      {modal === 'transferencia' && (
        <ModalTransferencia conta={conta} opcoes={opcoes} aoFechar={() => setModal(null)} />
      )}
    </Stack>
  );
}

/**
 * Uma linha do extrato (ERP 14.7: Data, Descrição, Documento/origem, Plano de contas, Entrada, Saída, Saldo): o valor sem
 * sinal na coluna da natureza; a anterior à data do saldo fica apagada e sem saldo (aparece, mas não conta). O link da
 * origem leva ao extrato da outra conta da transferência (a que o usuário não vê vem sem link) e à sessão de caixa; o
 * da baixa e do estorno, à conta a pagar ou a receber, entra com as telas delas (F4-B9/B10).
 */
function LinhaExtrato({ l }: { l: LinhaExtratoContaCorrente }) {
  const origem = ROTULOS_ORIGEM_MOVIMENTO_CONTA_CORRENTE[l.origem];
  return (
    <Table.Tr style={l.foraDoSaldo ? { opacity: 0.55 } : undefined}>
      <Table.Td>{dataBr(l.data)}</Table.Td>
      <Table.Td>
        {l.descricao}
        {l.usuarioNome && (
          <Text size="xs" c="dimmed">
            {l.usuarioNome}
          </Text>
        )}
      </Table.Td>
      <Table.Td>
        {l.sessaoCaixaId ? (
          // A sangria, o reforço e a abertura (F4-B16/B17): o link à sessão, com a outra conta ao lado (o cofre).
          <Anchor component={Link} to={`/financeiro/fechamentos-caixa/${l.sessaoCaixaId}`} size="sm">
            {l.contaParDescricao ? `${origem}: ${l.contaParDescricao}` : origem}
          </Anchor>
        ) : l.contaParId ? (
          <Anchor component={Link} to={`${ROTA_CONTAS_CORRENTES}/${l.contaParId}/extrato`} size="sm">
            {origem}: {l.contaParDescricao}
          </Anchor>
        ) : l.contaParDescricao ? (
          `${origem}: ${l.contaParDescricao}`
        ) : (
          origem
        )}
        {l.foraDoSaldo && (
          <Badge size="xs" color="gray" variant="light" ml={6}>
            Antes da data do saldo
          </Badge>
        )}
      </Table.Td>
      <Table.Td>{l.planoContasCodigo ? `${l.planoContasCodigo} ${l.planoContasNome ?? ''}` : '—'}</Table.Td>
      <Table.Td ta="right">{l.natureza === 'entrada' ? reais(l.valor) : ''}</Table.Td>
      <Table.Td ta="right">{l.natureza === 'saida' ? <ValorSaida v={semSinal(l.valor)} /> : ''}</Table.Td>
      <Table.Td ta="right">{l.saldo === null ? '—' : <Valor v={l.saldo} />}</Table.Td>
    </Table.Tr>
  );
}

/** Depois de um lançamento ou transferência: o extrato, o saldo da conta, a listagem e as opções relidos. */
function useAposMovimento() {
  const queryClient = useQueryClient();
  return () => {
    void queryClient.invalidateQueries({ queryKey: ['contas_correntes'] });
    void queryClient.invalidateQueries({ queryKey: ['listagem', 'contas_correntes'] });
  };
}

interface ValoresLancamento extends Record<string, unknown> {
  natureza: NaturezaMovimentoContaCorrente;
  valor: string;
  data: string;
  descricao: string;
  planoContasId: string | null;
}

/**
 * O lançamento manual (ERP 14.7): crédito com plano de receita, débito com plano de despesa (ou passivo nos dois), só
 * os planos que valem na loja da conta (ERP 14.8; a conta sem loja, só os sem restrição; a API confere de novo).
 */
function ModalLancamento(p: {
  conta: ContaCorrenteDetalhe;
  opcoes?: OpcoesContaCorrente;
  aoFechar: () => void;
}) {
  const aposMovimento = useAposMovimento();
  const [erro, setErro] = useState<string | null>(null);
  const form = useForm<ValoresLancamento>({
    mode: 'controlled',
    initialValues: { natureza: 'saida', valor: '', data: hojeLocal(), descricao: '', planoContasId: null },
  });
  const natureza = form.getValues().natureza;
  const lojaDaConta = p.conta.lojaId;
  const planos = (p.opcoes?.planos ?? [])
    .filter((pl) => pl.tipo === 'passivo' || pl.tipo === (natureza === 'entrada' ? 'receita' : 'despesa'))
    .filter((pl) => (lojaDaConta === null ? pl.lojaIds.length === 0 : planoValeNaLoja(pl, lojaDaConta)))
    .map((pl) => ({ value: pl.id, label: `${pl.codigo} ${pl.nome}` }));
  const gravar = useMutation({
    mutationFn: (corpo: unknown) =>
      apiErp.post<ResultadoMovimentoContaCorrente>(
        `/contas-correntes/${segmento(p.conta.id)}/lancamentos`,
        corpo,
      ),
    onSuccess: () => {
      notifications.show({ color: 'green', message: 'Lançamento gravado' });
      aposMovimento();
      p.aoFechar();
    },
    onError: (e) => {
      if (e instanceof ErroRequisicao && e.campos) form.setErrors(errosDaApi(e.campos));
      setErro((e as Error).message);
    },
  });
  function salvar() {
    const v = form.getValues();
    const corpo = { ...v, valor: textoDecimal(v.valor) ?? v.valor };
    const r = validarDigitado(lancamentoContaCorrenteSchema, corpo);
    if (!r.success) return form.setErrors(errosDoZod(r.error));
    setErro(null);
    gravar.mutate(r.data);
  }
  return (
    <Modal opened onClose={p.aoFechar} title={`Lançamento manual – ${p.conta.descricao}`} centered size="lg">
      <Stack gap="sm">
        <SegmentedControl
          data={[
            { value: 'saida', label: 'Débito (sai da conta)' },
            { value: 'entrada', label: 'Crédito (entra na conta)' },
          ]}
          {...form.getInputProps('natureza')}
          onChange={(n) => {
            form.setFieldValue('natureza', n as NaturezaMovimentoContaCorrente);
            // O plano escolhido pode não valer na outra natureza.
            form.setFieldValue('planoContasId', null);
          }}
        />
        <Grid>
          <Grid.Col span={6}>
            <TextInput label="Valor" required placeholder="0,00" {...form.getInputProps('valor')} />
          </Grid.Col>
          <Grid.Col span={6}>
            <TextInput label="Data" type="date" required max={hojeLocal()} {...form.getInputProps('data')} />
          </Grid.Col>
          <Grid.Col span={12}>
            <TextInput
              label="Descrição"
              required
              maxLength={150}
              placeholder="Ex.: Tarifa bancária do mês"
              {...form.getInputProps('descricao')}
            />
          </Grid.Col>
          <Grid.Col span={12}>
            <Select
              label="Plano de contas"
              required
              searchable
              data={planos}
              nothingFoundMessage="Nenhum plano analítico ativo desse tipo"
              {...form.getInputProps('planoContasId')}
            />
          </Grid.Col>
        </Grid>
        {erro && <Alert color="red">{erro}</Alert>}
        <Group justify="flex-end">
          <Button variant="default" onClick={p.aoFechar}>
            Cancelar
          </Button>
          <Button loading={gravar.isPending} onClick={salvar}>
            Lançar
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}

interface ValoresTransferencia extends Record<string, unknown> {
  destinoContaId: string | null;
  valor: string;
  data: string;
  descricao: string;
}

/** A transferência desta conta para outra (ERP 14.7): dois movimentos ligados, sem plano de contas. */
function ModalTransferencia(p: {
  conta: ContaCorrenteDetalhe;
  opcoes?: OpcoesContaCorrente;
  aoFechar: () => void;
}) {
  const aposMovimento = useAposMovimento();
  const [erro, setErro] = useState<string | null>(null);
  const form = useForm<ValoresTransferencia>({
    mode: 'controlled',
    initialValues: { destinoContaId: null, valor: '', data: hojeLocal(), descricao: '' },
  });
  const destinos = (p.opcoes?.contas ?? [])
    .filter((c) => c.id !== p.conta.id)
    .map((c) => ({ value: c.id, label: c.descricao }));
  const gravar = useMutation({
    mutationFn: (corpo: unknown) =>
      apiErp.post<ResultadoMovimentoContaCorrente>('/contas-correntes/transferencias', corpo),
    onSuccess: () => {
      notifications.show({ color: 'green', message: 'Transferência gravada' });
      aposMovimento();
      p.aoFechar();
    },
    onError: (e) => {
      if (e instanceof ErroRequisicao && e.campos) form.setErrors(errosDaApi(e.campos));
      setErro((e as Error).message);
    },
  });
  function salvar() {
    const v = form.getValues();
    const corpo = { ...v, origemContaId: p.conta.id, valor: textoDecimal(v.valor) ?? v.valor };
    const r = validarDigitado(transferenciaContaCorrenteSchema, corpo);
    if (!r.success) return form.setErrors(errosDoZod(r.error));
    setErro(null);
    gravar.mutate(r.data);
  }
  return (
    <Modal opened onClose={p.aoFechar} title={`Transferência de ${p.conta.descricao}`} centered size="lg">
      <Stack gap="sm">
        <Grid>
          <Grid.Col span={12}>
            <Select
              label="Para a conta"
              required
              searchable
              data={destinos}
              nothingFoundMessage="Nenhuma outra conta ativa"
              {...form.getInputProps('destinoContaId')}
            />
          </Grid.Col>
          <Grid.Col span={6}>
            <TextInput label="Valor" required placeholder="0,00" {...form.getInputProps('valor')} />
          </Grid.Col>
          <Grid.Col span={6}>
            <TextInput label="Data" type="date" required max={hojeLocal()} {...form.getInputProps('data')} />
          </Grid.Col>
          <Grid.Col span={12}>
            <TextInput
              label="Descrição"
              required
              maxLength={150}
              placeholder="Ex.: Depósito do cofre no banco"
              {...form.getInputProps('descricao')}
            />
          </Grid.Col>
        </Grid>
        {erro && <Alert color="red">{erro}</Alert>}
        <Group justify="flex-end">
          <Button variant="default" onClick={p.aoFechar}>
            Cancelar
          </Button>
          <Button loading={gravar.isPending} onClick={salvar}>
            Transferir
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
