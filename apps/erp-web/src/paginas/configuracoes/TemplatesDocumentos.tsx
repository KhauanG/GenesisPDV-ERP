import {
  CATALOGO_VARIAVEIS_TEMPLATE,
  formatoDoTipo,
  ROTULOS_TIPO_TEMPLATE,
  type PreVisualizacaoTemplate,
  type TemplateDocumentoDetalhe,
  type TemplateDocumentoResumo,
  type TipoTemplateEditavel,
} from '@genesis/shared';
import {
  Alert,
  Badge,
  Button,
  Code,
  Group,
  Loader,
  Modal,
  Paper,
  ScrollArea,
  Select,
  SimpleGrid,
  Stack,
  Switch,
  Table,
  Text,
  Textarea,
  TextInput,
  Title,
  Tooltip,
  UnstyledButton,
} from '@mantine/core';
import { modals } from '@mantine/modals';
import { notifications } from '@mantine/notifications';
import { IconDeviceFloppy, IconEye, IconPlus, IconTrash } from '@tabler/icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { lazy, Suspense, useRef, useState } from 'react';
import { apiErp } from '../../api/clientes';
import { ErroRequisicao } from '../../api/http';
import { useAvisarPendente } from '../../componentes/AvisoSaida';
import { SeletorLoja } from '../../componentes/seletores';
import { documentoImpressao } from '../../util/impressao-template';

const EditorHtmlTemplate = lazy(() => import('./EditorHtmlTemplate'));

/**
 * Os tipos com o campo "Assunto" (o do e-mail que leva o documento, ERP 9.6). Os de orçamento ficam de fora enquanto
 * vale a D116 (F3-Q46 = A: sem e-mail e sem link público por ora): o orçamento não vai por e-mail, e o campo não teria
 * efeito. O assunto já gravado continua guardado (a gravação o devolve como está) para quando o envio voltar.
 */
const TIPOS_COM_ASSUNTO: readonly TipoTemplateEditavel[] = ['email_cliente'];

/** O assunto que vai na gravação: o do campo, ou o já gravado (sem o campo, nada o muda). */
const assuntoDe = (r: Rascunho): string | null =>
  TIPOS_COM_ASSUNTO.includes(r.tipo) ? r.assunto : r.assunto || null;

/** O conteúdo sem nada visível (o Tiptap vazio devolve `<p></p>`). */
const semTexto = (conteudo: string) => !conteudo.replace(/<[^>]*>/g, '').trim();

interface Rascunho {
  id: string | null;
  versao: number | null;
  tipo: TipoTemplateEditavel;
  nome: string;
  descricao: string;
  assunto: string;
  conteudo: string;
  lojaId: string | null;
  padrao: boolean;
  ativo: boolean;
}

const vazio = (tipo: TipoTemplateEditavel): Rascunho => ({
  id: null,
  versao: null,
  tipo,
  nome: '',
  descricao: '',
  assunto: '',
  conteudo: '',
  lojaId: null,
  padrao: false,
  ativo: true,
});

const doDetalhe = (d: TemplateDocumentoDetalhe): Rascunho => ({
  id: d.id,
  versao: d.versao,
  tipo: d.tipo,
  nome: d.nome,
  descricao: d.descricao ?? '',
  assunto: d.assunto ?? '',
  conteudo: d.conteudo,
  lojaId: d.lojaId,
  padrao: d.padrao,
  ativo: d.ativo,
});

/**
 * Editor de templates de documentos (ERP 9.6 e 9.10; F3-B55; D251; README do ERP › decisão 127), usado na aba
 * Orçamentos (os dois de orçamento) e na aba Vendas (impressão da venda e recibo). O formato vem do tipo: o texto
 * formatado (Tiptap) nos `html` e o texto simples, em fonte fixa, nos da impressora térmica. As variáveis são as do
 * catálogo do shared, inseridas pela lista; a API recusa a desconhecida e sanitiza o HTML. O template usado é o marcado
 * como padrão: o da loja, senão o de todas as lojas (marcar outro desmarca o anterior). A pré-visualização mostra o
 * resultado com dados inventados num quadro isolado, sem script; no `orcamento_logado`, também como o caixa o imprime na
 * térmica (F3-B76; README do ERP › decisão 137).
 */
export function TemplatesDocumentos({
  tipos,
  titulo,
  ajuda,
  somenteLeitura,
  aoPendente,
}: {
  tipos: readonly TipoTemplateEditavel[];
  titulo: string;
  ajuda?: string;
  somenteLeitura?: boolean;
  aoPendente?: (pendente: boolean) => void;
}) {
  const queryClient = useQueryClient();
  const chave = ['templates-documentos', tipos.join(',')];
  const lista = useQuery({
    queryKey: chave,
    queryFn: () => apiErp.get<TemplateDocumentoResumo[]>(`/templates-documentos?tipos=${tipos.join(',')}`),
  });
  const [rascunho, setRascunho] = useState<Rascunho | null>(null);
  const [original, setOriginal] = useState<string>('');
  const [erros, setErros] = useState<Record<string, string>>({});
  const [previa, setPrevia] = useState<PreVisualizacaoTemplate | null>(null);
  const inserirHtml = useRef<((texto: string) => void) | null>(null);
  const areaTexto = useRef<HTMLTextAreaElement | null>(null);
  const pendente = !!rascunho && JSON.stringify(rascunho) !== original;
  useAvisarPendente(pendente, aoPendente);

  const editar = (r: Rascunho) => {
    setRascunho(r);
    setOriginal(JSON.stringify(r));
    setErros({});
  };
  const mudar = <K extends keyof Rascunho>(campo: K, valor: Rascunho[K]) => {
    setRascunho((r) => (r ? { ...r, [campo]: valor } : r));
    setErros((e) => {
      const { [campo]: _x, ...resto } = e;
      return resto;
    });
  };

  const abrir = useMutation({
    mutationFn: (id: string) => apiErp.get<TemplateDocumentoDetalhe>(`/templates-documentos/${id}`),
    onSuccess: (d) => editar(doDetalhe(d)),
    onError: (e) => notifications.show({ color: 'red', message: (e as Error).message }),
  });

  const aoErro = (e: unknown) => {
    const campos = e instanceof ErroRequisicao ? e.campos : undefined;
    if (campos) setErros(Object.fromEntries(Object.entries(campos).map(([k, v]) => [k, v[0] ?? ''])));
    notifications.show({ color: 'red', message: (e as Error).message });
  };

  const gravar = useMutation({
    mutationFn: (r: Rascunho) => {
      const corpo = {
        tipo: r.tipo,
        nome: r.nome,
        descricao: r.descricao,
        assunto: assuntoDe(r),
        formato: formatoDoTipo(r.tipo),
        conteudo: r.conteudo,
        lojaId: r.lojaId,
        padrao: r.padrao,
        ativo: r.ativo,
      };
      return r.id
        ? apiErp.put<TemplateDocumentoDetalhe>(`/templates-documentos/${r.id}`, {
            ...corpo,
            versao: r.versao,
          })
        : apiErp.post<TemplateDocumentoDetalhe>('/templates-documentos', corpo);
    },
    onSuccess: async (d) => {
      editar(doDetalhe(d));
      await queryClient.invalidateQueries({ queryKey: ['templates-documentos'] });
      notifications.show({ color: 'green', message: `Template "${d.nome}" gravado` });
    },
    onError: aoErro,
  });

  const excluir = useMutation({
    mutationFn: (id: string) => apiErp.del(`/templates-documentos/${id}`),
    onSuccess: async () => {
      setRascunho(null);
      setOriginal('');
      await queryClient.invalidateQueries({ queryKey: ['templates-documentos'] });
      notifications.show({ color: 'green', message: 'Template excluído' });
    },
    onError: aoErro,
  });

  const preVisualizar = useMutation({
    mutationFn: (r: Rascunho) =>
      apiErp.post<PreVisualizacaoTemplate>('/templates-documentos/pre-visualizar', {
        tipo: r.tipo,
        conteudo: r.conteudo,
        // Sem o campo na tela, a pré-visualização também não mostra o assunto guardado.
        assunto: TIPOS_COM_ASSUNTO.includes(r.tipo) ? r.assunto : null,
      }),
    onSuccess: setPrevia,
    onError: aoErro,
  });

  /**
   * O tipo de um template novo. Entre formatos diferentes (o texto formatado da impressão × o texto simples do recibo)
   * o conteúdo não serve: as marcas HTML sairiam literais na impressora térmica, e o texto simples perderia as quebras
   * no editor formatado. Com algo digitado, pergunta antes de apagar.
   */
  function trocarTipo(tipo: TipoTemplateEditavel) {
    if (!rascunho || tipo === rascunho.tipo) return;
    if (formatoDoTipo(tipo) === formatoDoTipo(rascunho.tipo)) {
      mudar('tipo', tipo);
      return;
    }
    const aplicar = () => {
      mudar('tipo', tipo);
      mudar('conteudo', '');
    };
    if (semTexto(rascunho.conteudo)) {
      aplicar();
      return;
    }
    const descreve = (t: TipoTemplateEditavel) =>
      formatoDoTipo(t) === 'texto' ? 'texto simples (impressora térmica)' : 'texto formatado';
    modals.openConfirmModal({
      title: 'Trocar o tipo do template',
      children: (
        <Text size="sm">
          &quot;{ROTULOS_TIPO_TEMPLATE[tipo]}&quot; usa {descreve(tipo)}, e &quot;
          {ROTULOS_TIPO_TEMPLATE[rascunho.tipo]}&quot;, {descreve(rascunho.tipo)}: o conteúdo digitado será
          apagado.
        </Text>
      ),
      labels: { confirm: 'Trocar e apagar o conteúdo', cancel: 'Manter o tipo' },
      confirmProps: { color: 'red' },
      onConfirm: aplicar,
    });
  }

  function inserir(nome: string) {
    if (!rascunho || somenteLeitura) return;
    const texto = `{{${nome}}}`;
    if (formatoDoTipo(rascunho.tipo) === 'html') {
      inserirHtml.current?.(texto);
      return;
    }
    const el = areaTexto.current;
    const inicio = el?.selectionStart ?? rascunho.conteudo.length;
    const fim = el?.selectionEnd ?? inicio;
    mudar('conteudo', rascunho.conteudo.slice(0, inicio) + texto + rascunho.conteudo.slice(fim));
  }

  if (lista.isPending) return <Loader />;
  if (lista.isError) return <Alert color="red">{(lista.error as Error).message}</Alert>;
  const r = rascunho;
  const html = r ? formatoDoTipo(r.tipo) === 'html' : false;
  return (
    <Paper withBorder p="sm">
      <Group justify="space-between" mb="xs">
        <Title order={5}>{titulo}</Title>
        {!somenteLeitura && (
          <Button
            size="xs"
            variant="default"
            leftSection={<IconPlus size={14} />}
            onClick={() => editar(vazio(tipos[0]!))}
          >
            Novo template
          </Button>
        )}
      </Group>
      {ajuda && (
        <Text size="xs" c="dimmed" mb="xs">
          {ajuda}
        </Text>
      )}
      <Table striped verticalSpacing={4} mb="sm">
        <Table.Thead>
          <Table.Tr>
            <Table.Th>Tipo</Table.Th>
            <Table.Th>Nome</Table.Th>
            <Table.Th>Loja</Table.Th>
            <Table.Th w={160}>Situação</Table.Th>
            <Table.Th w={90} />
          </Table.Tr>
        </Table.Thead>
        <Table.Tbody>
          {lista.data.map((t) => (
            <Table.Tr key={t.id}>
              <Table.Td>
                <Text size="sm">{ROTULOS_TIPO_TEMPLATE[t.tipo]}</Text>
              </Table.Td>
              <Table.Td>
                <Text size="sm">{t.nome}</Text>
              </Table.Td>
              <Table.Td>
                <Text size="sm">{t.lojaNome ?? 'Todas as lojas'}</Text>
              </Table.Td>
              <Table.Td>
                <Group gap={4}>
                  {t.padrao && (
                    <Badge size="sm" color="green">
                      Padrão
                    </Badge>
                  )}
                  {!t.ativo && (
                    <Badge size="sm" color="gray">
                      Inativo
                    </Badge>
                  )}
                </Group>
              </Table.Td>
              <Table.Td>
                <Button
                  size="compact-xs"
                  variant="subtle"
                  loading={abrir.isPending && abrir.variables === t.id}
                  onClick={() => abrir.mutate(t.id)}
                >
                  {somenteLeitura ? 'Ver' : 'Editar'}
                </Button>
              </Table.Td>
            </Table.Tr>
          ))}
        </Table.Tbody>
      </Table>

      {r && (
        <Stack gap="sm" data-testid="formulario-template">
          <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="sm">
            <Select
              label="Tipo"
              size="xs"
              data={tipos.map((t) => ({ value: t, label: ROTULOS_TIPO_TEMPLATE[t] }))}
              value={r.tipo}
              allowDeselect={false}
              // O tipo não muda depois de gravado (D251): crie outro template.
              disabled={somenteLeitura || !!r.id}
              error={erros.tipo}
              onChange={(v) => v && trocarTipo(v as TipoTemplateEditavel)}
            />
            <SeletorLoja
              label="Loja"
              size="xs"
              permitirTodas
              value={r.lojaId}
              // A loja não muda depois de gravada (D251).
              disabled={somenteLeitura || !!r.id}
              error={erros.lojaId}
              onChange={(id) => mudar('lojaId', id)}
            />
            <TextInput
              label="Nome"
              size="xs"
              required
              maxLength={60}
              value={r.nome}
              disabled={somenteLeitura}
              error={erros.nome}
              onChange={(e) => mudar('nome', e.currentTarget.value)}
            />
            <TextInput
              label="Descrição"
              size="xs"
              maxLength={255}
              value={r.descricao}
              disabled={somenteLeitura}
              error={erros.descricao}
              onChange={(e) => mudar('descricao', e.currentTarget.value)}
            />
            {TIPOS_COM_ASSUNTO.includes(r.tipo) && (
              <TextInput
                label="Assunto do e-mail"
                description="Aceita variáveis"
                size="xs"
                maxLength={150}
                value={r.assunto}
                disabled={somenteLeitura}
                error={erros.assunto}
                onChange={(e) => mudar('assunto', e.currentTarget.value)}
              />
            )}
            <Group gap="lg" align="flex-end">
              <Switch
                label="Padrão"
                description="O template usado nesta loja (ou em todas)"
                checked={r.padrao}
                disabled={somenteLeitura}
                error={erros.padrao}
                onChange={(e) => mudar('padrao', e.currentTarget.checked)}
              />
              <Switch
                label="Ativo"
                checked={r.ativo}
                disabled={somenteLeitura}
                error={erros.ativo}
                onChange={(e) => mudar('ativo', e.currentTarget.checked)}
              />
            </Group>
          </SimpleGrid>
          <SimpleGrid cols={{ base: 1, md: 3 }} spacing="sm">
            <Stack gap={4} style={{ gridColumn: 'span 2' }}>
              <Text size="xs" fw={500}>
                Conteúdo{' '}
                <Text span size="xs" c="dimmed">
                  ({html ? 'texto formatado' : 'texto simples, para a impressora térmica'})
                </Text>
              </Text>
              {html ? (
                <Suspense fallback={<Loader size="sm" />}>
                  <EditorHtmlTemplate
                    // Trocar de template recria o editor com o conteúdo dele.
                    key={r.id ?? `novo-${r.tipo}`}
                    valor={r.conteudo}
                    aoMudar={(v) => mudar('conteudo', v)}
                    desabilitado={somenteLeitura}
                    inserirRef={inserirHtml}
                    rotulo="Conteúdo do template"
                  />
                </Suspense>
              ) : (
                <Textarea
                  aria-label="Conteúdo do template"
                  ref={areaTexto}
                  autosize
                  minRows={8}
                  ff="monospace"
                  value={r.conteudo}
                  disabled={somenteLeitura}
                  onChange={(e) => mudar('conteudo', e.currentTarget.value)}
                />
              )}
              {erros.conteudo && (
                <Text size="xs" c="red">
                  {erros.conteudo}
                </Text>
              )}
              {erros.formato && (
                <Text size="xs" c="red">
                  {erros.formato}
                </Text>
              )}
            </Stack>
            <Stack gap={4}>
              <Text size="xs" fw={500}>
                Variáveis {somenteLeitura ? '' : '(clique para inserir)'}
              </Text>
              <ScrollArea.Autosize mah={320} type="auto">
                <Stack gap={2}>
                  {CATALOGO_VARIAVEIS_TEMPLATE[r.tipo].map((v) => (
                    <Tooltip
                      key={v.nome}
                      label={
                        v.sinonimos?.length
                          ? `${v.descricao}. Também aceita: ${v.sinonimos.map((s) => `{{${s}}}`).join(', ')}`
                          : v.descricao
                      }
                      openDelay={400}
                      multiline
                      w={260}
                    >
                      <UnstyledButton
                        onClick={() => inserir(v.nome)}
                        disabled={somenteLeitura}
                        aria-label={`Inserir {{${v.nome}}}`}
                      >
                        <Text size="xs" ff="monospace">{`{{${v.nome}}}`}</Text>
                      </UnstyledButton>
                    </Tooltip>
                  ))}
                </Stack>
              </ScrollArea.Autosize>
            </Stack>
          </SimpleGrid>
          <Group gap="xs">
            {!somenteLeitura && (
              <Button
                size="xs"
                leftSection={<IconDeviceFloppy size={14} />}
                loading={gravar.isPending}
                onClick={() => gravar.mutate(r)}
              >
                Gravar template
              </Button>
            )}
            <Button
              size="xs"
              variant="default"
              leftSection={<IconEye size={14} />}
              loading={preVisualizar.isPending}
              onClick={() => preVisualizar.mutate(r)}
            >
              Pré-visualizar
            </Button>
            {!somenteLeitura && r.id && (
              <Button
                size="xs"
                color="red"
                variant="light"
                leftSection={<IconTrash size={14} />}
                loading={excluir.isPending}
                onClick={() =>
                  modals.openConfirmModal({
                    title: 'Excluir template',
                    children: <Text size="sm">Excluir o template &quot;{r.nome}&quot;?</Text>,
                    labels: { confirm: 'Excluir', cancel: 'Cancelar' },
                    confirmProps: { color: 'red' },
                    onConfirm: () => excluir.mutate(r.id!),
                  })
                }
              >
                Excluir template
              </Button>
            )}
            <Button
              size="xs"
              variant="subtle"
              onClick={() => {
                setRascunho(null);
                setOriginal('');
              }}
            >
              Fechar
            </Button>
          </Group>
        </Stack>
      )}

      <Modal
        opened={!!previa}
        onClose={() => setPrevia(null)}
        title="Pré-visualização (dados de exemplo)"
        size="xl"
      >
        {previa && (
          <Stack gap="xs">
            {previa.desconhecidas.length > 0 && (
              <Alert color="yellow">
                Variáveis desconhecidas (a gravação as recusa):{' '}
                {previa.desconhecidas.map((n) => `{{${n}}}`).join(', ')}
              </Alert>
            )}
            {previa.assunto !== null && (
              <Text size="sm">
                <b>Assunto:</b> {previa.assunto}
              </Text>
            )}
            {/* Quadro isolado: `sandbox` sem `allow-scripts` e a CSP do documento; nada roda nem sai para a rede. */}
            <iframe
              title="Pré-visualização do template"
              sandbox=""
              srcDoc={documentoImpressao('Pré-visualização', previa.formato, previa.conteudo)}
              style={{ width: '100%', height: 480, border: '1px solid var(--mantine-color-gray-4)' }}
            />
            {/* `termico` ausente (uma API anterior ao F3-B76) ou nulo: sem o quadro da térmica. */}
            {previa.termico ? (
              <Stack gap={4}>
                <Text size="sm" fw={500}>
                  Na impressora térmica do caixa (48 colunas)
                </Text>
                <Text size="xs" c="dimmed">
                  O caixa imprime o orçamento salvo nele com este texto, tirado do template: os títulos
                  centralizados, uma linha por parágrafo, a tabela de duas colunas com o valor à direita e o
                  código de barras do orçamento no fim. Enquanto o template padrão for o de fábrica, sem
                  edição, o caixa usa o layout próprio dele.
                </Text>
                {/* Texto puro: o React escapa, e nada do template vira marcação aqui. */}
                <Code block data-testid="previa-termica" style={{ width: 'fit-content', fontSize: 12 }}>
                  {previa.termico}
                </Code>
              </Stack>
            ) : null}
          </Stack>
        )}
      </Modal>
    </Paper>
  );
}
