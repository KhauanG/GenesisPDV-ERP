import {
  alterarPlanoContasSchema,
  criarPlanoContasSchema,
  montarArvorePlanoContas,
  PASSO_ORDEM_PLANO_CONTAS,
  planoValeNaLoja,
  PROFUNDIDADE_MAXIMA_PLANO_CONTAS,
  type NaturezaPlanoContas,
  type PlanoContasArvore,
  type PlanoContasNo,
} from '@genesis/shared';
import {
  ActionIcon,
  Alert,
  Badge,
  Button,
  Grid,
  Group,
  Loader,
  Menu,
  MultiSelect,
  Paper,
  SegmentedControl,
  Stack,
  Switch,
  Text,
  TextInput,
  Title,
} from '@mantine/core';
import { useForm } from '@mantine/form';
import { useDocumentTitle } from '@mantine/hooks';
import { modals } from '@mantine/modals';
import { notifications } from '@mantine/notifications';
import {
  IconArrowDown,
  IconArrowUp,
  IconBan,
  IconCheck,
  IconDots,
  IconEdit,
  IconPlus,
  IconSearch,
  IconTrash,
} from '@tabler/icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import { segmento } from '../../api/caminho';
import { apiErp } from '../../api/clientes';
import { ErroRequisicao } from '../../api/http';
import { usePode } from '../../auth/permissoes';
import { useEu } from '../../auth/sessao';
import { Arvore, alternarEm } from '../../componentes/arvore/Arvore';
import {
  filhasNaArvore,
  planejarSolturaArvore,
  type PlanoSolturaArvore,
  type PosicaoSoltura,
  type RegrasArvore,
} from '../../componentes/arvore/soltura';
import { SeletorLoja } from '../../componentes/seletores/SeletorLoja';
import { errosDaApi, errosDoZod } from '../../util/erros';

export const ROTA_PLANO_CONTAS = '/financeiro/plano-contas';

interface Valores {
  codigo: string;
  nome: string;
  natureza: NaturezaPlanoContas;
  ativo: boolean;
  lojaIds: string[];
}

type Edicao = { modo: 'nova'; pai: PlanoContasNo } | { modo: 'editar'; id: string };

const valoresDe = (no: PlanoContasNo): Valores => ({
  codigo: no.codigo,
  nome: no.nome,
  natureza: no.natureza,
  ativo: no.ativo,
  lojaIds: no.lojaIds,
});

/** A raiz (Receitas, Despesas, Valores a repassar) da conta, subindo pelos pais da lista plana. */
function raizDe(porId: ReadonlyMap<string, PlanoContasNo>, no: PlanoContasNo): string {
  let atual = no;
  for (let n = 0; atual.paiId && n < 50; n++) {
    const pai = porId.get(atual.paiId);
    if (!pai) break;
    atual = pai;
  }
  return atual.id;
}

/** As filhas de `paiId` na ordem da tela (ordem, depois código). */
const irmasNaOrdem = (nos: readonly PlanoContasNo[], paiId: string | null) =>
  filhasNaArvore(nos, montarArvorePlanoContas(nos), paiId);

/** As regras da soltura no plano de contas (a API confere tudo de novo; README da API › decisão 311). */
function regrasDaSoltura(nos: readonly PlanoContasNo[]): RegrasArvore<PlanoContasNo> {
  const porId = new Map(nos.map((n) => [n.id, n]));
  return {
    paiDe: (n) => n.paiId,
    irmas: irmasNaOrdem,
    profundidadeMaxima: PROFUNDIDADE_MAXIMA_PLANO_CONTAS,
    passoOrdem: PASSO_ORDEM_PLANO_CONTAS,
    mensagens: {
      ciclo: 'Não é possível mover a conta para dentro dela mesma.',
      profundidade: `O plano de contas aceita até ${PROFUNDIDADE_MAXIMA_PLANO_CONTAS} níveis.`,
      nomeRepetido: 'Já existe uma conta com este nome neste nível.',
    },
    recusar: (arrastado, novoPai) => {
      if (!arrastado.paiId) return 'As raízes do plano de contas são fixas e não se movem.';
      if (!novoPai)
        return 'Mover não troca de raiz: a conta fica em Receitas, Despesas ou Valores a repassar.';
      if (raizDe(porId, novoPai) !== raizDe(porId, arrastado))
        return 'Mover não troca de raiz: a conta fica em Receitas, Despesas ou Valores a repassar.';
      if (novoPai.natureza !== 'sintetica')
        return `A conta "${novoPai.nome}" é analítica: não recebe subcontas.`;
      return null;
    },
  };
}

/** Contas válidas na loja (ou que casam com a busca) e os ancestrais delas. */
function filtrar(nos: PlanoContasArvore[], vale: (n: PlanoContasArvore) => boolean): PlanoContasArvore[] {
  return nos
    .map((n) => ({ ...n, filhas: filtrar(n.filhas, vale) }))
    .filter((n) => vale(n) || n.filhas.length > 0);
}

/** O motivo de a conta não se excluir (o mesmo da API), ou `null`. */
function motivoSemExcluir(no: PlanoContasArvore): string | null {
  if (!no.paiId) return 'As raízes são fixas';
  if (no.chaveSistema) return 'Conta usada pelas automações do sistema';
  if (no.filhas.length) return 'Tem subcontas';
  if (no.comLancamento) return 'Tem lançamentos: inative-a';
  if (no.emUso) return 'É o plano de uma forma de pagamento ou de outro cadastro: inative-a';
  return null;
}

/**
 * Financeiro › Plano de contas (ERP 14.8; F4-B4; README do ERP › decisão 138): a árvore com as três raízes fixas
 * (Receitas, Despesas, Valores a repassar), o código de cada conta, o menu de contexto (Adicionar subconta, Editar,
 * Inativar, Excluir) e o painel lateral. O **arrastar e soltar** é o do componente de árvore (o mesmo das
 * Categorias): só dentro da mesma raiz e para uma conta sintética; antes de mudar o pai, a tela avisa que o código se
 * refaz pela posição nova nas contas sem lançamento (as com lançamento ficam com o código). O seletor de loja mostra
 * só as contas que valem nela (as sem restrição valem em todas), com os ancestrais; com ele ou com a busca
 * preenchidos não se arrasta (a árvore filtrada esconde irmãs).
 */
export function PlanoContas() {
  useDocumentTitle('Plano de contas · GenesisPDV');
  const pode = usePode();
  const podeEditar = pode('plano_contas.editar');
  const queryClient = useQueryClient();
  const navegar = useNavigate();
  const { id: idDaRota } = useParams();
  const lista = useQuery({
    queryKey: ['planos-contas'],
    queryFn: () => apiErp.get<PlanoContasNo[]>('/planos-contas'),
  });
  const [busca, setBusca] = useState('');
  const [lojaId, setLojaId] = useState<string | null>(null);
  const [abertas, setAbertas] = useState<Set<string>>(new Set());
  const [edicaoLocal, setEdicao] = useState<Edicao | null>(null);
  const nos = useMemo(() => lista.data ?? [], [lista.data]);
  const porId = useMemo(() => new Map(nos.map((n) => [n.id, n])), [nos]);
  // O `:id` da rota (o link da Auditoria) abre o painel da conta.
  const edicao: Edicao | null =
    edicaoLocal ?? (idDaRota && porId.has(idDaRota) ? { modo: 'editar', id: idDaRota } : null);
  const termo = busca.trim().toLowerCase();
  const filtrando = !!termo || !!lojaId;
  const raizes = useMemo(() => {
    const arvore = montarArvorePlanoContas(nos);
    if (!filtrando) return arvore;
    return filtrar(
      arvore,
      (n) =>
        (!lojaId || planoValeNaLoja(n, lojaId)) &&
        (!termo || n.nome.toLowerCase().includes(termo) || n.codigo.startsWith(termo)),
    );
  }, [nos, filtrando, lojaId, termo]);
  const podeArrastar = podeEditar && !filtrando;

  const recarregar = () => queryClient.invalidateQueries({ queryKey: ['planos-contas'] });
  const fecharPainel = () => {
    setEdicao(null);
    if (idDaRota) navegar(ROTA_PLANO_CONTAS);
  };
  const abrir = (no: PlanoContasNo) => setEdicao({ modo: 'editar', id: no.id });

  const excluir = useMutation({
    mutationFn: (id: string) => apiErp.del(`/planos-contas/${segmento(id)}`),
    onSuccess: () => {
      void recarregar();
      fecharPainel();
      notifications.show({ color: 'green', message: 'Conta excluída' });
    },
    onError: (e) => notifications.show({ color: 'red', message: (e as Error).message }),
  });

  const ativar = useMutation({
    mutationFn: (no: PlanoContasNo) =>
      apiErp.put<PlanoContasNo>(`/planos-contas/${segmento(no.id)}`, {
        ...valoresDe(no),
        ativo: !no.ativo,
        versao: no.versao,
      }),
    onSuccess: (r) => {
      void recarregar();
      notifications.show({ color: 'green', message: r.ativo ? 'Conta reativada' : 'Conta inativada' });
    },
    onError: (e) => notifications.show({ color: 'red', message: (e as Error).message }),
  });

  /**
   * Grava a soltura como nas Categorias: o mover (o pai novo) e depois o reordenar (as filhas do pai novo, com a
   * versão que o mover devolveu). Se o reordenar der 409, a conta fica no pai novo e a árvore recarrega.
   */
  const soltura = useMutation({
    mutationFn: async ({ id, plano }: { id: string; plano: PlanoSolturaArvore }) => {
      let versao = porId.get(id)!.versao;
      if (plano.mover) {
        const r = await apiErp.post<PlanoContasNo>(`/planos-contas/${segmento(id)}/mover`, {
          versao,
          paiId: plano.mover.paiId,
          ...(plano.mover.ordem !== undefined ? { ordem: plano.mover.ordem } : {}),
        });
        versao = r.versao;
      }
      if (plano.reordenar) {
        await apiErp.post<PlanoContasNo[]>('/planos-contas/reordenar', {
          paiId: plano.reordenar.paiId,
          itens: plano.reordenar.ids.map((x) => ({
            id: x,
            versao: x === id ? versao : porId.get(x)!.versao,
          })),
        });
      }
      return plano;
    },
    onSuccess: (plano) => {
      const pai = plano.mover?.paiId ?? plano.reordenar?.paiId ?? null;
      if (pai) setAbertas((s) => new Set(s).add(pai));
      notifications.show({ color: 'green', message: plano.mover ? 'Conta movida' : 'Ordem gravada' });
    },
    onError: (e) => notifications.show({ color: 'red', message: (e as Error).message }),
    onSettled: () => void recarregar(),
  });

  function aplicar(id: string, alvoId: string, posicao: PosicaoSoltura) {
    // A raiz se arrasta como qualquer linha, mas solta antes ou depois de outra raiz o pai não muda (os dois nulos) e o
    // `recusar` das regras não roda: sem isto, a tela mandaria o reordenar com `paiId` nulo (422 da validação).
    if (id !== alvoId && porId.has(alvoId) && porId.get(id)?.paiId === null) {
      notifications.show({ color: 'red', message: 'As raízes do plano de contas são fixas e não se movem.' });
      return;
    }
    const plano = planejarSolturaArvore(nos, id, alvoId, posicao, regrasDaSoltura(nos));
    if (!plano) return;
    if ('erro' in plano) {
      notifications.show({ color: 'red', message: plano.erro });
      return;
    }
    const conta = porId.get(id)!;
    if (!plano.mover) return soltura.mutate({ id, plano });
    // Mudar de pai refaz o código pela posição nova (só nas contas sem lançamento): a tela avisa antes.
    const destino = porId.get(plano.mover.paiId!)!;
    modals.openConfirmModal({
      title: 'Mover conta',
      children: (
        <Stack gap="xs">
          <Text size="sm">
            Mover “{conta.codigo} {conta.nome}” para dentro de “{destino.codigo} {destino.nome}”?
          </Text>
          <Text size="sm" c="dimmed">
            O código da conta e o das subcontas sem lançamento é refeito pela posição nova. As contas com
            lançamento ficam com o código que têm.
          </Text>
        </Stack>
      ),
      labels: { confirm: 'Mover', cancel: 'Cancelar' },
      onConfirm: () => soltura.mutate({ id, plano }),
    });
  }

  /** Subir/Descer no ⋮: antes da irmã anterior ou depois da próxima. */
  function deslocar(no: PlanoContasNo, sentido: -1 | 1) {
    const irmas = irmasNaOrdem(nos, no.paiId);
    const vizinha = irmas[irmas.findIndex((n) => n.id === no.id) + sentido];
    if (vizinha) aplicar(no.id, vizinha.id, sentido < 0 ? 'antes' : 'depois');
  }

  function pedirExclusao(no: PlanoContasNo) {
    modals.openConfirmModal({
      title: 'Excluir conta',
      children: (
        <Text size="sm">
          Excluir “{no.codigo} {no.nome}”?
        </Text>
      ),
      labels: { confirm: 'Excluir', cancel: 'Cancelar' },
      confirmProps: { color: 'red' },
      onConfirm: () => excluir.mutate(no.id),
    });
  }

  const conteudo = (no: PlanoContasArvore) => (
    <Group gap={6} wrap="nowrap">
      <Text size="sm" ff="monospace" c="dimmed">
        {no.codigo}
      </Text>
      <Text
        size="sm"
        fw={no.natureza === 'sintetica' ? 600 : undefined}
        c={no.ativo ? undefined : 'dimmed'}
        td={no.ativo ? undefined : 'line-through'}
      >
        {no.nome}
      </Text>
      {no.chaveSistema && no.paiId && (
        <Badge size="xs" variant="light" color="gray">
          Sistema
        </Badge>
      )}
      {no.lojaIds.length > 0 && (
        <Badge size="xs" variant="light" color="blue">
          {no.lojaIds.length === 1 ? '1 loja' : `${no.lojaIds.length} lojas`}
        </Badge>
      )}
    </Group>
  );

  const acoes = (no: PlanoContasArvore, i: number, irmas: PlanoContasArvore[]) => {
    if (!podeEditar) return null;
    const semExcluir = motivoSemExcluir(no);
    const semSubconta =
      no.natureza !== 'sintetica'
        ? 'Conta analítica: mude a natureza para sintética'
        : no.nivel >= PROFUNDIDADE_MAXIMA_PLANO_CONTAS
          ? `Máximo de ${PROFUNDIDADE_MAXIMA_PLANO_CONTAS} níveis`
          : null;
    const semInativar = !no.paiId
      ? 'As raízes são fixas'
      : no.chaveSistema && no.ativo
        ? 'Conta usada pelas automações do sistema'
        : null;
    return (
      <Menu position="bottom-end" withinPortal>
        <Menu.Target>
          <ActionIcon variant="subtle" size="sm" aria-label={`Ações de ${no.nome}`}>
            <IconDots size={14} />
          </ActionIcon>
        </Menu.Target>
        <Menu.Dropdown>
          <Menu.Item
            leftSection={<IconPlus size={14} />}
            disabled={!!semSubconta}
            title={semSubconta ?? undefined}
            onClick={() => {
              setAbertas((s) => new Set(s).add(no.id));
              setEdicao({ modo: 'nova', pai: no });
            }}
          >
            Adicionar subconta
          </Menu.Item>
          <Menu.Item leftSection={<IconEdit size={14} />} onClick={() => abrir(no)}>
            Editar
          </Menu.Item>
          <Menu.Item
            leftSection={no.ativo ? <IconBan size={14} /> : <IconCheck size={14} />}
            disabled={!!semInativar}
            title={semInativar ?? undefined}
            onClick={() => ativar.mutate(no)}
          >
            {no.ativo ? 'Inativar' : 'Reativar'}
          </Menu.Item>
          <Menu.Item
            leftSection={<IconArrowUp size={14} />}
            disabled={!no.paiId || i === 0 || filtrando}
            onClick={() => deslocar(no, -1)}
          >
            Subir
          </Menu.Item>
          <Menu.Item
            leftSection={<IconArrowDown size={14} />}
            disabled={!no.paiId || i === irmas.length - 1 || filtrando}
            onClick={() => deslocar(no, 1)}
          >
            Descer
          </Menu.Item>
          <Menu.Item
            leftSection={<IconTrash size={14} />}
            color="red"
            disabled={!!semExcluir}
            title={semExcluir ?? undefined}
            onClick={() => pedirExclusao(no)}
          >
            Excluir
          </Menu.Item>
        </Menu.Dropdown>
      </Menu>
    );
  };

  const emEdicao = edicao?.modo === 'editar' ? porId.get(edicao.id) : undefined;

  return (
    <Stack gap="md">
      <Title order={2} size="h3">
        Plano de contas
      </Title>
      <Grid>
        <Grid.Col span={{ base: 12, md: 7 }}>
          <Paper withBorder p="sm">
            <Group mb="sm" grow align="flex-end">
              <TextInput
                leftSection={<IconSearch size={14} />}
                placeholder="Buscar pelo nome ou código"
                aria-label="Buscar conta"
                value={busca}
                onChange={(e) => setBusca(e.currentTarget.value)}
              />
              <SeletorLoja
                aria-label="Loja"
                value={lojaId}
                onChange={setLojaId}
                permitirTodas
                rotuloTodas="Todas as lojas"
              />
            </Group>
            {lista.isPending ? (
              <Loader size="sm" />
            ) : lista.isError ? (
              <Alert color="red">{(lista.error as Error).message}</Alert>
            ) : raizes.length ? (
              <Arvore
                nos={raizes}
                abertas={abertas}
                alternar={(id) => setAbertas((s) => alternarEm(s, id))}
                expandirTudo={filtrando}
                podeArrastar={podeArrastar}
                ocupado={soltura.isPending}
                aoSoltar={aplicar}
                aoClicar={abrir}
                conteudo={conteudo}
                acoes={acoes}
                prefixoTestId="conta"
              />
            ) : (
              <Text size="sm" c="dimmed">
                Nenhuma conta encontrada.
              </Text>
            )}
          </Paper>
        </Grid.Col>
        <Grid.Col span={{ base: 12, md: 5 }}>
          {edicao && (edicao.modo === 'nova' || emEdicao) ? (
            <PainelConta
              key={edicao.modo === 'editar' ? `${edicao.id}-${emEdicao!.versao}` : `nova-${edicao.pai.id}`}
              no={emEdicao ?? null}
              pai={
                edicao.modo === 'nova'
                  ? edicao.pai
                  : emEdicao!.paiId
                    ? (porId.get(emEdicao!.paiId) ?? null)
                    : null
              }
              temFilhas={!!emEdicao && nos.some((n) => n.paiId === emEdicao.id)}
              somenteLeitura={!podeEditar}
              fechar={fecharPainel}
              aoGravar={(r) => {
                void recarregar();
                setEdicao({ modo: 'editar', id: r.id });
              }}
            />
          ) : (
            <Text size="sm" c="dimmed">
              Clique numa conta para editar, ou use ⋮ para adicionar subcontas.
              {podeEditar &&
                ' Arraste uma conta para dentro de outra (da mesma raiz), ou para a faixa entre duas para mudar a ordem.'}
            </Text>
          )}
        </Grid.Col>
      </Grid>
    </Stack>
  );
}

/**
 * O painel de editar/criar a conta. Remontado a cada versão nova da conta (a `key` leva a versão), como a árvore é a
 * fonte: a gravação devolve a conta e a árvore recarrega. O código da conta nova vem vazio (a API dá o próximo pela
 * posição); o editado precisa ficar dentro do prefixo do pai. A conta com lançamento não muda de código.
 */
function PainelConta({
  no,
  pai,
  temFilhas,
  somenteLeitura,
  fechar,
  aoGravar,
}: {
  no: PlanoContasNo | null;
  pai: PlanoContasNo | null;
  temFilhas: boolean;
  somenteLeitura: boolean;
  fechar: () => void;
  aoGravar: (no: PlanoContasNo) => void;
}) {
  const eu = useEu();
  const form = useForm<Valores>({
    mode: 'controlled',
    initialValues: no
      ? valoresDe(no)
      : { codigo: '', nome: '', natureza: 'analitica', ativo: true, lojaIds: [] },
  });
  const [erro, setErro] = useState<string | null>(null);
  const raiz = !!no && !no.paiId;
  const daAutomacao = !!no?.chaveSistema;
  // A loja da restrição a que o usuário não tem acesso aparece com rótulo próprio (como nas formas de pagamento): a
  // API recusa a gravação com 403.
  const minhasLojas = new Set(eu.lojas.map((l) => l.id));
  const lojasAlheias = eu.todasLojas ? [] : (no?.lojaIds ?? []).filter((l) => !minhasLojas.has(l));
  const opcoesLojas = [
    ...eu.lojas.map((l) => ({ value: l.id, label: `${l.codigo} - ${l.nome}` })),
    ...lojasAlheias.map((l) => ({ value: l, label: 'Loja sem acesso' })),
  ];
  const leitura = somenteLeitura || lojasAlheias.length > 0;

  const gravar = useMutation({
    mutationFn: (v: Valores) =>
      no
        ? apiErp.put<PlanoContasNo>(`/planos-contas/${segmento(no.id)}`, { ...v, versao: no.versao })
        : apiErp.post<PlanoContasNo>('/planos-contas', { ...v, codigo: v.codigo || null, paiId: pai!.id }),
    onSuccess: (r) => {
      notifications.show({ color: 'green', message: 'Conta gravada' });
      aoGravar(r);
    },
    onError: (e) => {
      if (e instanceof ErroRequisicao && e.campos) form.setErrors(errosDaApi(e.campos));
      setErro((e as Error).message);
    },
  });

  function salvar() {
    const v = form.getValues();
    const r = no
      ? alterarPlanoContasSchema.safeParse({ ...v, versao: no.versao })
      : criarPlanoContasSchema.safeParse({ ...v, codigo: v.codigo || null, paiId: pai?.id });
    if (!r.success) return form.setErrors(errosDoZod(r.error));
    setErro(null);
    gravar.mutate(v);
  }

  // A natureza não muda na raiz, na conta das automações, na sintética com subcontas e na analítica com lançamento ou
  // usada como plano (as mesmas recusas da API).
  const naturezaTravada =
    raiz || daAutomacao || (!!no && (no.natureza === 'sintetica' ? temFilhas : no.comLancamento || no.emUso));

  return (
    <Paper withBorder p="md" data-testid="painel-conta">
      <Stack gap="sm">
        <Title order={4} size="h5">
          {no ? `Editar: ${no.codigo} ${no.nome}` : 'Nova conta'}
        </Title>
        {pai && (
          <Text size="sm" c="dimmed">
            Dentro de: {pai.codigo} {pai.nome}
          </Text>
        )}
        {no?.comLancamento && (
          <Alert color="blue" data-testid="conta-com-lancamento">
            Esta conta tem lançamentos: o código fica como está (também se ela for movida), ela não se exclui
            (só se inativa) e não vira sintética.
          </Alert>
        )}
        {raiz && <Alert color="gray">As raízes do plano de contas são fixas: só o nome pode mudar.</Alert>}
        {!somenteLeitura && lojasAlheias.length > 0 && (
          <Alert color="yellow">Somente leitura: esta conta vale em loja a que você não tem acesso.</Alert>
        )}
        <fieldset disabled={leitura} style={{ border: 0, padding: 0, margin: 0 }}>
          <Stack gap="sm">
            <TextInput
              label="Código"
              maxLength={20}
              disabled={raiz || !!no?.comLancamento}
              placeholder={no ? undefined : 'Gerado pela posição'}
              description={pai ? `Começa com ${pai.codigo}.` : undefined}
              {...form.getInputProps('codigo')}
            />
            <TextInput label="Nome" required maxLength={80} data-autofocus {...form.getInputProps('nome')} />
            <Stack gap={4}>
              <Text size="sm" fw={500}>
                Natureza
              </Text>
              <SegmentedControl
                aria-label="Natureza"
                disabled={naturezaTravada}
                data={[
                  { value: 'sintetica', label: 'Sintética' },
                  { value: 'analitica', label: 'Analítica' },
                ]}
                {...form.getInputProps('natureza')}
              />
              <Text size="xs" c="dimmed">
                Sintética agrupa subcontas; analítica recebe os lançamentos.
              </Text>
            </Stack>
            <Switch
              label="Ativa"
              disabled={raiz || (daAutomacao && form.getValues().ativo)}
              {...form.getInputProps('ativo', { type: 'checkbox' })}
            />
            <MultiSelect
              label="Lojas"
              description="Vazio: vale em todas as lojas"
              placeholder={form.getValues().lojaIds.length ? undefined : 'Todas as lojas'}
              disabled={raiz}
              searchable
              data={opcoesLojas}
              {...form.getInputProps('lojaIds')}
            />
          </Stack>
        </fieldset>
        {erro && <Alert color="red">{erro}</Alert>}
        <Group justify="flex-end">
          <Button variant="default" onClick={fechar}>
            Fechar
          </Button>
          {!leitura && (
            <Button loading={gravar.isPending} onClick={salvar}>
              Gravar
            </Button>
          )}
        </Group>
      </Stack>
    </Paper>
  );
}
