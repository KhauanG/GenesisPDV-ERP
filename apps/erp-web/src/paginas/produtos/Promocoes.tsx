import {
  alterarPromocaoSchema,
  criarPromocaoSchema,
  DIAS_SEMANA,
  MAXIMO_FAIXAS_PROMOCAO,
  promocaoSemItensVale,
  quandoPromocao,
  ROTULOS_SITUACAO_PROMOCAO,
  ROTULOS_TIPO_PROMOCAO,
  TIPOS_PRODUTO,
  TIPOS_PRODUTO_SEM_PROMOCAO,
  TIPOS_PROMOCAO_DISPONIVEIS,
  type OpcoesPromocao,
  type Pagina,
  type ProdutoOpcao,
  type PromocaoDetalhe,
  type PromocaoDoProduto,
  type PromocaoResumo,
  type SituacaoPromocao,
  type TipoPromocao,
} from '@genesis/shared';
import {
  ActionIcon,
  Alert,
  Anchor,
  Badge,
  Button,
  Chip,
  Grid,
  Group,
  MultiSelect,
  SegmentedControl,
  Select,
  Stack,
  Switch,
  Table,
  Text,
  TextInput,
  Title,
} from '@mantine/core';
import { useForm, type UseFormReturnType } from '@mantine/form';
import { IconAlertTriangle, IconPlus, IconTrash } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { useMemo } from 'react';
import { Link, useParams } from 'react-router';
import { segmento } from '../../api/caminho';
import { apiErp } from '../../api/clientes';
import { query } from '../../api/http';
import { useCategorias } from '../../api/produtos';
import { usePode } from '../../auth/permissoes';
import { useEu } from '../../auth/sessao';
import { useCadastro } from '../../componentes/cadastro';
import { CampoDataHora } from '../../componentes/campos/CamposData';
import { FormularioEntidade } from '../../componentes/FormularioEntidade';
import { Listagem, type ConfigListagem } from '../../componentes/listagem/Listagem';
import { SeletorProduto } from '../../componentes/seletores/SeletorProduto';
import { formatarDataHora } from '../../util/formato';
import { NaoEncontrado } from '../Erros';
import { dataHoraParaTela, decimalParaTela, novaChave } from './valores';

export const ROTA_PROMOCOES = '/produtos/promocoes';

const CORES_SITUACAO: Record<SituacaoPromocao, string> = {
  vigente: 'green',
  futura: 'blue',
  encerrada: 'gray',
  inativa: 'gray',
};

/** Os tipos de produto que podem entrar numa promoção (combo, casco e matéria-prima não). */
const TIPOS_PRODUTO_PROMOCAO = TIPOS_PRODUTO.filter((t) => !TIPOS_PRODUTO_SEM_PROMOCAO.includes(t));

const textoLojas = (p: PromocaoResumo) =>
  p.lojas === null
    ? 'Todas'
    : [
        ...p.lojas.map((l) => l.nome),
        ...(p.outrasLojas ? [`mais ${p.outrasLojas} fora do seu acesso`] : []),
      ].join(', ') || '—';

function textoVigencia(p: { inicio: string | null; fim: string | null }): string {
  if (p.inicio && p.fim) return `${formatarDataHora(p.inicio)} a ${formatarDataHora(p.fim)}`;
  if (p.inicio) return `A partir de ${formatarDataHora(p.inicio)}`;
  return p.fim ? `Até ${formatarDataHora(p.fim)}` : 'Sem prazo';
}

const useOpcoesPromocao = () =>
  useQuery({
    queryKey: ['promocoes', 'opcoes'],
    queryFn: () => apiErp.get<OpcoesPromocao>('/promocoes/opcoes'),
    staleTime: 60_000,
  });

/** Aviso de `pdv.promocoes` desligada: a promoção gravada não dá desconto nenhum nos caixas dessas lojas. */
export function AvisoPromocoesDesligadas({ lojas }: { lojas: ReadonlyArray<{ id: string; nome: string }> }) {
  if (!lojas.length) return null;
  return (
    <Alert
      color="yellow"
      icon={<IconAlertTriangle size={16} />}
      p="xs"
      data-testid="aviso-promocoes-desligadas"
    >
      As promoções estão desligadas nos caixas das lojas: {lojas.map((l) => l.nome).join(', ')}. O cadastro
      pode ser feito, mas lá os caixas ainda não dão o desconto.{' '}
      <Anchor component={Link} size="sm" to="/cadastros/configuracoes/parametros">
        Configurações › Parâmetros
      </Anchor>
    </Alert>
  );
}

/** Promoções – listagem (ERP 8.8; F3-B34): filtros Nome, Tipo, Situação e Loja. */
export function ListaPromocoes() {
  const opcoes = useOpcoesPromocao();
  const config = useMemo<ConfigListagem<PromocaoResumo>>(
    () => ({
      recurso: 'promocoes',
      titulo: 'Promoções',
      ordenacaoPadrao: 'nome:asc',
      rotaNovo: `${ROTA_PROMOCOES}/novo`,
      rotuloNovo: 'Nova promoção',
      rotaEdicao: (p) => `${ROTA_PROMOCOES}/${p.id}`,
      chaveLinha: (p) => p.id,
      filtros: [
        { campo: 'nome', rotulo: 'Nome', tipo: 'texto' },
        {
          campo: 'tipo',
          rotulo: 'Tipo',
          tipo: 'selecao',
          opcoes: TIPOS_PROMOCAO_DISPONIVEIS.map((t) => ({ value: t, label: ROTULOS_TIPO_PROMOCAO[t] })),
        },
        {
          campo: 'situacao',
          rotulo: 'Situação',
          tipo: 'selecao',
          padrao: 'todas',
          opcoes: [
            { value: 'todas', label: 'Todas' },
            { value: 'vigentes', label: 'Vigentes' },
            { value: 'futuras', label: 'Futuras' },
            { value: 'encerradas', label: 'Encerradas' },
            { value: 'inativas', label: 'Inativas' },
          ],
        },
        { campo: 'lojaId', rotulo: 'Loja', tipo: 'loja' },
      ],
      colunas: [
        {
          campo: 'nome',
          rotulo: 'Nome',
          ordenavel: true,
          formato: (p) => (
            <Anchor component={Link} to={`${ROTA_PROMOCOES}/${p.id}`} c="inherit">
              {p.nome}
            </Anchor>
          ),
        },
        {
          campo: 'tipo',
          rotulo: 'Tipo',
          ordenavel: true,
          formato: (p) => (
            <>
              {ROTULOS_TIPO_PROMOCAO[p.tipo]}
              <Text size="xs" c="dimmed">
                {p.resumo}
              </Text>
            </>
          ),
        },
        {
          campo: 'situacao',
          rotulo: 'Situação',
          formato: (p) => (
            <Badge variant="light" color={CORES_SITUACAO[p.situacao]}>
              {ROTULOS_SITUACAO_PROMOCAO[p.situacao]}
            </Badge>
          ),
        },
        { campo: 'inicio', rotulo: 'Vigência', ordenavel: true, formato: textoVigencia },
        { campo: 'diasSemana', rotulo: 'Dias e horário', formato: quandoPromocao },
        { campo: 'lojas', rotulo: 'Lojas', formato: textoLojas },
        { campo: 'prioridade', rotulo: 'Prioridade', ordenavel: true, alinhamento: 'right' },
        { campo: 'acumulativa', rotulo: 'Acumulativa', formato: (p) => (p.acumulativa ? 'Sim' : 'Não') },
      ],
      buscar: (params, sinal) => apiErp.get<Pagina<PromocaoResumo>>(`/promocoes${query(params)}`, { sinal }),
    }),
    [],
  );
  return (
    <Stack gap="sm">
      <AvisoPromocoesDesligadas lojas={opcoes.data?.lojasDesligadas ?? []} />
      <Listagem config={config} />
    </Stack>
  );
}

interface FaixaPromocaoForm {
  chave: string;
  qtd: string;
  pct: string;
}
interface ItemPromocaoForm {
  chave: string;
  alvo: 'produto' | 'categoria';
  produtoId: string | null;
  produto: ProdutoOpcao | null;
  categoriaId: string | null;
  /** O nome gravado: a categoria que a tela não carregou (sem `categorias.ver`, ou excluída). */
  nome: string;
  excluido: boolean;
}
interface Valores extends Record<string, unknown> {
  nome: string;
  tipo: TipoPromocao;
  leve: string;
  pague: string;
  modoPct: 'unico' | 'faixas';
  pct: string;
  faixas: FaixaPromocaoForm[];
  preco: string;
  formaPagamentoId: string | null;
  inicio: string;
  fim: string;
  diasSemana: string[];
  horaInicio: string;
  horaFim: string;
  todasLojas: boolean;
  lojas: string[];
  prioridade: string;
  acumulativa: boolean;
  ativo: boolean;
  itens: ItemPromocaoForm[];
}
type Form = UseFormReturnType<Valores>;

const novaFaixa = (qtd = '', pct = ''): FaixaPromocaoForm => ({ chave: novaChave(), qtd, pct });
const novoItem = (alvo: ItemPromocaoForm['alvo']): ItemPromocaoForm => ({
  chave: novaChave(),
  alvo,
  produtoId: null,
  produto: null,
  categoriaId: null,
  nome: '',
  excluido: false,
});

const VAZIO: Valores = {
  nome: '',
  tipo: 'leve_pague',
  leve: '3',
  pague: '2',
  modoPct: 'unico',
  pct: '',
  faixas: [],
  preco: '',
  formaPagamentoId: null,
  inicio: '',
  fim: '',
  diasSemana: [],
  horaInicio: '',
  horaFim: '',
  todasLojas: true,
  lojas: [],
  prioridade: '0',
  acumulativa: false,
  ativo: true,
  itens: [],
};

/** Percentual da API ("10.0000") para a tela ("10"), sem zeros à direita. */
const pctParaTela = (v: string | undefined) => (v ? String(Number(v)).replace('.', ',') : '');

function paraValores(p: PromocaoDetalhe): Valores {
  const x = p.parametros as {
    leve?: number;
    pague?: number;
    pct?: string;
    faixas?: Array<{ qtd: string; pct: string }>;
    preco?: string;
    forma_pagamento_id?: string;
  };
  return {
    nome: p.nome,
    tipo: p.tipo,
    leve: x.leve === undefined ? VAZIO.leve : String(x.leve),
    pague: x.pague === undefined ? VAZIO.pague : String(x.pague),
    modoPct: x.faixas ? 'faixas' : 'unico',
    pct: pctParaTela(x.pct),
    faixas: (x.faixas ?? []).map((f) => novaFaixa(pctParaTela(f.qtd), pctParaTela(f.pct))),
    preco: decimalParaTela(x.preco),
    formaPagamentoId: x.forma_pagamento_id ?? null,
    inicio: dataHoraParaTela(p.inicio),
    fim: dataHoraParaTela(p.fim),
    diasSemana: (p.diasSemana ?? []).map(String),
    horaInicio: p.horaInicio ?? '',
    horaFim: p.horaFim ?? '',
    todasLojas: p.lojas === null,
    lojas: (p.lojas ?? []).map((l) => l.id),
    prioridade: String(p.prioridade),
    acumulativa: p.acumulativa,
    ativo: p.ativo,
    itens: p.itens.map((i) => ({
      chave: novaChave(),
      alvo: i.produtoId ? 'produto' : 'categoria',
      produtoId: i.produtoId,
      produto: i.produto,
      categoriaId: i.categoriaId,
      nome: i.nome,
      excluido: i.excluido,
    })),
  };
}

function parametros(v: Valores): Record<string, unknown> {
  switch (v.tipo) {
    case 'leve_pague':
      return { leve: v.leve, pague: v.pague };
    case 'desconto_pct_item':
      return v.modoPct === 'faixas'
        ? { faixas: v.faixas.map(({ qtd, pct }) => ({ qtd, pct })) }
        : { pct: v.pct };
    case 'preco_fixo':
      return { preco: v.preco };
    case 'forma_pagamento':
      return { forma_pagamento_id: v.formaPagamentoId, pct: v.pct };
    case 'combo':
      return {};
  }
}

const paraCorpo = (v: Valores): Record<string, unknown> => ({
  nome: v.nome,
  tipo: v.tipo,
  parametros: parametros(v),
  inicio: v.inicio ? new Date(v.inicio).toISOString() : null,
  fim: v.fim ? new Date(v.fim).toISOString() : null,
  diasSemana: v.diasSemana.map(Number),
  horaInicio: v.horaInicio || null,
  horaFim: v.horaFim || null,
  lojas: v.todasLojas ? null : v.lojas,
  prioridade: v.prioridade.trim() || 0,
  acumulativa: v.acumulativa,
  ativo: v.ativo,
  itens: v.itens.map((i) => ({
    produtoId: i.alvo === 'produto' ? i.produtoId : null,
    categoriaId: i.alvo === 'categoria' ? i.categoriaId : null,
  })),
});

/** Os caminhos do contrato (`parametros.pct`, `itens.0.categoriaId`) para os campos da tela. */
function mapearErros(campos: Record<string, string>): Record<string, string> {
  const r: Record<string, string> = {};
  for (const [caminho, mensagem] of Object.entries(campos)) {
    const chave = caminho
      .replace(/^parametros\.forma_pagamento_id$/, 'formaPagamentoId')
      .replace(/^parametros\./, '')
      .replace(/^itens\.(\d+)\..*$/, 'itens.$1.alvo');
    r[chave] ??= mensagem;
  }
  return r;
}

/** Promoção (ERP 8.8; F3-B34): a regra por tipo, quando e onde vale, e os produtos e categorias que ela atinge. */
export function FormularioPromocao() {
  const { id } = useParams();
  const pode = usePode();
  const eu = useEu();
  const opcoes = useOpcoesPromocao();
  const form = useForm<Valores>({ mode: 'controlled', initialValues: VAZIO });
  const c = useCadastro<PromocaoDetalhe, Valores>({
    api: '/promocoes',
    rota: ROTA_PROMOCOES,
    recurso: 'promocoes',
    id,
    form,
    paraValores,
    paraCorpo,
    mapearErros,
    schemaCriar: criarPromocaoSchema,
    schemaAlterar: alterarPromocaoSchema,
  });
  if (c.naoEncontrado) return <NaoEncontrado inicio={ROTA_PROMOCOES} />;
  const p = c.registro.data;
  const v = form.getValues();

  // O porquê de não poder gravar, do mais simples ao mais específico; sem motivo, a tela é editável.
  const semPreco = opcoes.data?.alteraPreco === false;
  const bloqueio = semPreco
    ? 'Somente leitura: uma promoção muda o preço cobrado, e alterar preço no ERP exige “Produtos: Alterar preço”.'
    : p?.outrasLojas
      ? 'Somente leitura: esta promoção também vale em lojas fora do seu acesso. Só quem tem acesso a todas elas pode alterá-la.'
      : v.tipo === 'combo'
        ? 'Somente leitura: o combo promocional ainda não está disponível.'
        : undefined;
  const somenteLeitura = !pode(c.novo ? 'promocoes.criar' : 'promocoes.editar') || !!bloqueio;

  const conteudo = (
    <Stack gap="md">
      <AvisoPromocoesDesligadas lojas={opcoes.data?.lojasDesligadas ?? []} />
      <Grid>
        <Grid.Col span={{ base: 12, sm: 5 }}>
          <TextInput
            label="Nome"
            required
            maxLength={60}
            description="Sai no cupom, ao lado do desconto"
            {...form.getInputProps('nome')}
          />
        </Grid.Col>
        <Grid.Col span={{ base: 12, sm: 5 }}>
          <Select
            label="Tipo"
            required
            allowDeselect={false}
            description="O que a promoção faz"
            data={[...TIPOS_PROMOCAO_DISPONIVEIS, ...(v.tipo === 'combo' ? (['combo'] as const) : [])].map(
              (t) => ({
                value: t,
                label: ROTULOS_TIPO_PROMOCAO[t],
              }),
            )}
            {...form.getInputProps('tipo')}
          />
        </Grid.Col>
        <Grid.Col span={{ base: 12, sm: 2 }}>
          <Switch mt={46} label="Ativa" {...form.getInputProps('ativo', { type: 'checkbox' })} />
        </Grid.Col>
      </Grid>
      <RegraPromocao form={form} formas={opcoes.data?.formas ?? []} resumo={p?.resumo} />
      <ItensPromocao form={form} />
      <Title order={5}>Quando vale</Title>
      <Grid>
        <Grid.Col span={{ base: 12, sm: 3 }}>
          <CampoDataHora label="Início" description="Vazio = já vale" {...form.getInputProps('inicio')} />
        </Grid.Col>
        <Grid.Col span={{ base: 12, sm: 3 }}>
          <CampoDataHora label="Fim" description="Vazio = sem prazo" {...form.getInputProps('fim')} />
        </Grid.Col>
        <Grid.Col span={{ base: 6, sm: 3 }}>
          <TextInput
            label="Horário – das"
            type="time"
            description="Vazio = o dia todo"
            {...form.getInputProps('horaInicio')}
          />
        </Grid.Col>
        <Grid.Col span={{ base: 6, sm: 3 }}>
          <TextInput
            label="Horário – até"
            type="time"
            description="Pode atravessar a meia-noite"
            {...form.getInputProps('horaFim')}
          />
        </Grid.Col>
      </Grid>
      <Stack gap={4}>
        <Text size="sm" fw={500}>
          Dias da semana{' '}
          <Text span size="xs" c="dimmed">
            (nenhum = todos)
          </Text>
        </Text>
        <Chip.Group multiple {...form.getInputProps('diasSemana')}>
          <Group gap="xs">
            {DIAS_SEMANA.map((d, i) => (
              <Chip key={d} value={String(i)}>
                {d}
              </Chip>
            ))}
          </Group>
        </Chip.Group>
      </Stack>
      <Title order={5}>Onde vale</Title>
      <Switch
        label="Todas as lojas"
        description="Também as lojas criadas depois"
        {...form.getInputProps('todasLojas', { type: 'checkbox' })}
      />
      {!v.todasLojas && (
        <MultiSelect
          label="Lojas"
          required
          searchable
          data={eu.lojas
            .filter((l) => l.ativa || v.lojas.includes(l.id))
            .map((l) => ({ value: l.id, label: l.nome }))}
          {...form.getInputProps('lojas')}
        />
      )}
      <Title order={5}>Quando há mais de uma promoção</Title>
      <Grid>
        <Grid.Col span={{ base: 12, sm: 3 }}>
          <TextInput
            label="Prioridade"
            inputMode="numeric"
            description="No empate, vale a maior"
            {...form.getInputProps('prioridade')}
          />
        </Grid.Col>
        <Grid.Col span={{ base: 12, sm: 9 }}>
          <Switch
            mt={24}
            label="Acumulativa"
            description="Ainda sem efeito: cada item recebe só uma promoção, a de maior desconto"
            {...form.getInputProps('acumulativa', { type: 'checkbox' })}
          />
        </Grid.Col>
      </Grid>
    </Stack>
  );
  return (
    <FormularioEntidade
      titulo={c.novo ? 'Nova promoção' : (p?.nome ?? 'Promoção')}
      situacao={p ? { rotulo: ROTULOS_SITUACAO_PROMOCAO[p.situacao], cor: CORES_SITUACAO[p.situacao] } : null}
      alteradoEm={p?.atualizadoEm}
      alteradoPor={p?.atualizadoPorNome}
      carregando={!c.novo && c.registro.isPending}
      salvando={c.salvando}
      somenteLeitura={somenteLeitura}
      avisoSomenteLeitura={bloqueio}
      sujo={form.isDirty()}
      rotaVoltar={ROTA_PROMOCOES}
      rotaNovo={!c.novo && pode('promocoes.criar') && !semPreco ? `${ROTA_PROMOCOES}/novo` : undefined}
      aoSalvar={c.salvar}
      aoExcluir={!c.novo && pode('promocoes.excluir') && !semPreco && !p?.outrasLojas ? c.excluir : undefined}
      erro={c.erro}
      aoRecarregar={c.recarregar}
      historico={p ? { entidade: 'promocoes', registroId: p.id } : undefined}
      abas={[{ valor: 'dados', rotulo: 'Promoção', conteudo, comErro: Object.keys(form.errors).length > 0 }]}
    />
  );
}

/** Os campos do tipo escolhido (`parametros`). */
function RegraPromocao({
  form,
  formas,
  resumo,
}: {
  form: Form;
  formas: OpcoesPromocao['formas'];
  resumo?: string;
}) {
  const v = form.getValues();
  if (v.tipo === 'combo') return <Text size="sm">{resumo}</Text>;
  if (v.tipo === 'leve_pague')
    return (
      <Group align="flex-start">
        <TextInput label="Leve" required w={110} inputMode="numeric" {...form.getInputProps('leve')} />
        <TextInput label="Pague" required w={110} inputMode="numeric" {...form.getInputProps('pague')} />
        <Text size="xs" c="dimmed" mt={30} maw={420}>
          Conta as unidades dos produtos da promoção juntos; as que saem de graça são as mais baratas.
        </Text>
      </Group>
    );
  if (v.tipo === 'preco_fixo')
    return (
      <TextInput
        label="Preço da unidade"
        required
        w={200}
        leftSection="R$"
        description="Enquanto a promoção vale"
        {...form.getInputProps('preco')}
      />
    );
  const porForma = v.tipo === 'forma_pagamento';
  return (
    <Stack gap="xs">
      {!porForma && (
        <SegmentedControl
          w="fit-content"
          aria-label="Como é o desconto"
          data={[
            { value: 'unico', label: 'Qualquer quantidade' },
            { value: 'faixas', label: 'Por quantidade' },
          ]}
          value={v.modoPct}
          onChange={(m) => {
            form.setFieldValue('modoPct', m as Valores['modoPct']);
            if (m === 'faixas' && !v.faixas.length) form.setFieldValue('faixas', [novaFaixa()]);
          }}
        />
      )}
      {(porForma || v.modoPct === 'unico') && (
        <Group align="flex-start">
          {porForma && (
            <Select
              label="Forma de pagamento"
              required
              w={260}
              searchable
              description="Só quando a venda inteira é paga nela"
              data={formas
                .filter((f) => (f.ativa && f.noCaixa) || f.id === v.formaPagamentoId)
                .map((f) => ({
                  value: f.id,
                  label: !f.noCaixa
                    ? `${f.descricao} (fora do caixa)`
                    : f.ativa
                      ? f.descricao
                      : `${f.descricao} (inativa)`,
                }))}
              {...form.getInputProps('formaPagamentoId')}
            />
          )}
          <TextInput
            label="Desconto"
            required
            w={140}
            rightSection="%"
            inputMode="decimal"
            description="Sobre o preço"
            {...form.getInputProps('pct')}
          />
        </Group>
      )}
      {!porForma && v.modoPct === 'faixas' && (
        <Stack gap="xs">
          {v.faixas.map((f, i) => (
            <Group key={f.chave} align="flex-start" gap="xs" data-testid={`faixa-promocao-${i}`}>
              <TextInput
                aria-label="A partir de"
                w={160}
                leftSection={<Text size="xs">de</Text>}
                inputMode="decimal"
                {...form.getInputProps(`faixas.${i}.qtd`)}
              />
              <TextInput
                aria-label="Desconto da faixa"
                w={130}
                rightSection="%"
                inputMode="decimal"
                {...form.getInputProps(`faixas.${i}.pct`)}
              />
              <ActionIcon
                mt={4}
                color="red"
                variant="subtle"
                aria-label={`Remover faixa ${i + 1}`}
                onClick={() => form.removeListItem('faixas', i)}
              >
                <IconTrash size={16} />
              </ActionIcon>
            </Group>
          ))}
          {form.errors.faixas && (
            <Text size="xs" c="red">
              {form.errors.faixas}
            </Text>
          )}
          <Button
            variant="light"
            size="xs"
            w="fit-content"
            leftSection={<IconPlus size={14} />}
            disabled={v.faixas.length >= MAXIMO_FAIXAS_PROMOCAO}
            onClick={() => form.insertListItem('faixas', novaFaixa())}
          >
            Adicionar faixa
          </Button>
        </Stack>
      )}
    </Stack>
  );
}

/** A grade dos produtos e categorias que ativam a promoção (gatilhos). */
function ItensPromocao({ form }: { form: Form }) {
  const v = form.getValues();
  const categorias = useCategorias();
  const usados = v.itens.flatMap((i) => (i.produtoId ? [i.produtoId] : []));
  return (
    <Stack gap="xs">
      <Title order={5}>Produtos e categorias</Title>
      <Text size="xs" c="dimmed">
        A categoria inclui as subcategorias. Combos, vasilhames e matérias-primas não entram em promoção.
        {promocaoSemItensVale(v.tipo) && ' Sem nenhum item, vale para a venda inteira.'}
      </Text>
      {v.itens.length > 0 && (
        <Table withTableBorder verticalSpacing={6}>
          <Table.Tbody>
            {v.itens.map((i, n) => {
              const erro = form.errors[`itens.${n}.alvo`];
              const lista = (categorias.data ?? []).map((x) => ({ value: x.id, label: x.caminhoNomes }));
              if (i.categoriaId && !lista.some((x) => x.value === i.categoriaId))
                lista.unshift({ value: i.categoriaId, label: i.nome });
              return (
                <Table.Tr key={i.chave} data-testid={`item-promocao-${n}`}>
                  <Table.Td w={110}>
                    <Text size="sm">{i.alvo === 'produto' ? 'Produto' : 'Categoria'}</Text>
                  </Table.Td>
                  <Table.Td>
                    {i.alvo === 'produto' ? (
                      <SeletorProduto
                        aria-label={`Produto do item ${n + 1}`}
                        placeholder="Nome, código ou código de barras"
                        tipos={TIPOS_PRODUTO_PROMOCAO}
                        excluir={usados.filter((u) => u !== i.produtoId)}
                        value={i.produtoId}
                        produto={i.produto}
                        error={erro}
                        onChange={(produtoId, produto) => {
                          form.setFieldValue(`itens.${n}`, { ...i, produtoId, produto, excluido: false });
                          form.clearFieldError(`itens.${n}.alvo`);
                        }}
                      />
                    ) : (
                      <Select
                        aria-label={`Categoria do item ${n + 1}`}
                        placeholder="Escolha a categoria"
                        searchable
                        data={lista}
                        value={i.categoriaId}
                        error={erro}
                        onChange={(categoriaId) => {
                          form.setFieldValue(`itens.${n}`, { ...i, categoriaId, excluido: false });
                          form.clearFieldError(`itens.${n}.alvo`);
                        }}
                      />
                    )}
                    {i.excluido && (
                      <Text size="xs" c="orange">
                        Excluído do cadastro: não vale mais no caixa.
                      </Text>
                    )}
                  </Table.Td>
                  <Table.Td w={50}>
                    <ActionIcon
                      color="red"
                      variant="subtle"
                      aria-label={`Remover item ${n + 1}`}
                      onClick={() => form.removeListItem('itens', n)}
                    >
                      <IconTrash size={16} />
                    </ActionIcon>
                  </Table.Td>
                </Table.Tr>
              );
            })}
          </Table.Tbody>
        </Table>
      )}
      {form.errors.itens && (
        <Text size="xs" c="red">
          {form.errors.itens}
        </Text>
      )}
      <Group gap="xs">
        <Button
          variant="light"
          size="xs"
          leftSection={<IconPlus size={14} />}
          onClick={() => form.insertListItem('itens', novoItem('produto'))}
        >
          Adicionar produto
        </Button>
        <Button
          variant="light"
          size="xs"
          leftSection={<IconPlus size={14} />}
          onClick={() => form.insertListItem('itens', novoItem('categoria'))}
        >
          Adicionar categoria
        </Button>
      </Group>
    </Stack>
  );
}

/** No produto (ERP 8.8): as promoções vigentes que o atingem, e por quê. Só com `promocoes.ver`. */
export function PromocoesDoProduto({ produtoId }: { produtoId: string }) {
  const pode = usePode();
  const promocoes = useQuery({
    queryKey: ['promocoes', 'do-produto', produtoId],
    queryFn: () => apiErp.get<PromocaoDoProduto[]>(`/promocoes/do-produto/${segmento(produtoId)}`),
    enabled: pode('promocoes.ver'),
  });
  if (!promocoes.data?.length) return null;
  return (
    <Stack gap={4} mt="md" data-testid="promocoes-do-produto">
      <Text size="sm" fw={500}>
        Promoções vigentes que atingem este produto
      </Text>
      {promocoes.data.map((p) => (
        <Text key={p.id} size="sm">
          <Anchor component={Link} to={`${ROTA_PROMOCOES}/${p.id}`} size="sm">
            {p.nome}
          </Anchor>
          {` · ${p.resumo} · ${quandoPromocao(p)} · Lojas: ${textoLojas(p)}`}
          {p.alcance === 'categoria' && ` · pela categoria ${p.categoriaNome}`}
          {p.alcance === 'todos' && ' · vale para todos os produtos'}
        </Text>
      ))}
    </Stack>
  );
}
