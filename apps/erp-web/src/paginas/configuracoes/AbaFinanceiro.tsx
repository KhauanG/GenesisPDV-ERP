import {
  CHAVE_INTEGRACAO_LIGADA,
  FASES_RETROATIVO_FINANCEIRO,
  LIMITE_DIFERENCAS_CONFERENCIA,
  ROTULOS_FASE_RETROATIVO,
  ROTULOS_GRUPO_CONFERENCIA,
  ROTULOS_TIPO_DIFERENCA,
  type EstadoIntegracaoFinanceira,
  type ExecucaoReprocessarFinanceiro,
  type ResultadoConferenciaFinanceiro,
  type ResultadoRetroativoFinanceiro,
} from '@genesis/shared';
import {
  Alert,
  Badge,
  Button,
  Group,
  List,
  Loader,
  Paper,
  Progress,
  Stack,
  Table,
  Text,
  Title,
} from '@mantine/core';
import { modals } from '@mantine/modals';
import { notifications } from '@mantine/notifications';
import { IconChecklist, IconDownload, IconHistory, IconPlugConnected } from '@tabler/icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiErp } from '../../api/clientes';
import { ErroRequisicao } from '../../api/http';
import { usePode } from '../../auth/permissoes';
import { CHAVE_TAREFAS } from '../../componentes/tarefas/tarefas';
import { salvarArquivo } from '../../util/arquivos';
import { formatarData, formatarDataHora, formatarInteiro } from '../../util/formato';
import { reais } from '../vendas/comum';
import { CamposConfiguracoes } from './CamposConfiguracoes';
import { ABA_FINANCEIRO } from './rotulos';
import { TemplatesDocumentos } from './TemplatesDocumentos';

export const CHAVE_INTEGRACAO_FINANCEIRA = ['financeiro', 'integracao'] as const;
/** Enquanto a geração do passado anda, o estado é relido neste intervalo (o progresso e o resultado). */
export const INTERVALO_INTEGRACAO_MS = 3_000;

const EM_ANDAMENTO = new Set(['na_fila', 'executando']);
const ROTULO_STATUS: Record<string, string> = {
  na_fila: 'Na fila',
  executando: 'Executando',
  concluida: 'Concluída',
  falhou: 'Falhou',
  interrompida: 'Interrompida',
};

/**
 * Configurações › Financeiro (ERP 9.7, 10.3.9, 14.10): a integração automática (F4-B19: o checklist, "Ligar a
 * integração automática" e "Gerar o financeiro do passado", com a última execução; F4-B19b: o "Conferir", com as
 * diferenças e o Exportar), as chaves da aba e os templates dos recibos e do e-mail (F4-B6).
 */
export function AbaFinanceiro({
  somenteLeitura,
  aoPendenteCampos,
  aoPendenteTemplates,
}: {
  somenteLeitura: boolean;
  aoPendenteCampos: (pendente: boolean) => void;
  aoPendenteTemplates: (pendente: boolean) => void;
}) {
  return (
    <Stack gap="lg">
      <IntegracaoFinanceira />
      <CamposConfiguracoes
        itens={ABA_FINANCEIRO}
        somenteLeitura={somenteLeitura}
        aoPendente={aoPendenteCampos}
      />
      <TemplatesDocumentos
        tipos={['recibo_receber', 'recibo_pagar', 'email_cliente']}
        titulo="Templates dos recibos e do e-mail ao cliente"
        ajuda={
          'O "Imprimir recibo" da baixa de contas a receber usa o template padrão de "Recibo de contas a ' +
          'receber" da loja da conta (ou o de todas as lojas), e o da baixa de contas a pagar, o de "Recibo de ' +
          'contas a pagar". O "E-mail ao cliente" fica guardado, sem envio por ora: a cobrança por e-mail vem ' +
          'com o boleto e o WhatsApp (Fase 7).'
        }
        somenteLeitura={somenteLeitura}
        aoPendente={aoPendenteTemplates}
      />
    </Stack>
  );
}

/** Quantos itens o checklist tem por resolver (0 = pronto para ligar). */
export function pendenciasChecklist(e: EstadoIntegracaoFinanceira): number {
  const c = e.checklist;
  return c.formas.length + c.lojasSemCaixaLoja.length + c.lojasSemDestinoSangria.length;
}

const valorCongelado = (chave: string, valor: unknown) => {
  const item = ABA_FINANCEIRO.find((i) => i.chave === chave);
  const opcao =
    item && typeof item.tipo === 'object' ? item.tipo.opcoes.find(([v]) => v === valor) : undefined;
  if (opcao) return opcao[1];
  if (typeof valor === 'boolean') return valor ? 'Sim' : 'Não';
  return valor === null || valor === undefined ? '—' : String(valor);
};

function Checklist({ estado }: { estado: EstadoIntegracaoFinanceira }) {
  const c = estado.checklist;
  return (
    <Stack gap="xs">
      {c.formas.length === 0 ? (
        <Text size="sm">Formas de pagamento: todas com conta corrente e plano de contas.</Text>
      ) : (
        <div>
          <Text size="sm" fw={500}>
            Formas de pagamento com cadastro incompleto (Cadastros › Formas de pagamento):
          </Text>
          <List size="sm">
            {c.formas.map((f) => (
              <List.Item key={f.id}>
                {f.descricao}: {f.faltas.join('; ')}
              </List.Item>
            ))}
          </List>
        </div>
      )}
      {c.lojasSemCaixaLoja.length > 0 && (
        <Text size="sm">
          Lojas sem a conta &quot;Caixa – loja&quot; ativa (Financeiro › Contas correntes):{' '}
          {c.lojasSemCaixaLoja.map((l) => l.nome).join(', ')}
        </Text>
      )}
      {c.lojasSemDestinoSangria.length > 0 && (
        <Text size="sm">
          Lojas sem a conta de destino da sangria (abaixo, ou em Lojas › Parâmetros):{' '}
          {c.lojasSemDestinoSangria.map((l) => l.nome).join(', ')}
        </Text>
      )}
      <Text size="sm">
        Ficam fixas depois de ligar:{' '}
        {c.chavesCongeladas
          .map(
            (k) =>
              `${ABA_FINANCEIRO.find((i) => i.chave === k.chave)?.rotulo ?? k.chave}: ${valorCongelado(k.chave, k.valor)}`,
          )
          .join('; ')}
        .
      </Text>
    </Stack>
  );
}

function ResumoExecucao({ r }: { r: ResultadoRetroativoFinanceiro }) {
  return (
    <Stack gap="xs">
      <Table striped withTableBorder fz="sm">
        <Table.Thead>
          <Table.Tr>
            <Table.Th>Documentos</Table.Th>
            <Table.Th ta="right">Percorridos</Table.Th>
            <Table.Th ta="right">Gerados agora</Table.Th>
            <Table.Th ta="right">Já em dia</Table.Th>
            <Table.Th ta="right">Sem financeiro</Table.Th>
            <Table.Th ta="right">Pendentes</Table.Th>
            <Table.Th ta="right">Erros</Table.Th>
          </Table.Tr>
        </Table.Thead>
        <Table.Tbody>
          {FASES_RETROATIVO_FINANCEIRO.map((f) => {
            const x = r.fases[f];
            return (
              <Table.Tr key={f}>
                <Table.Td>{ROTULOS_FASE_RETROATIVO[f]}</Table.Td>
                <Table.Td ta="right">{formatarInteiro(x.documentos)}</Table.Td>
                <Table.Td ta="right">{formatarInteiro(x.gerados)}</Table.Td>
                <Table.Td ta="right">{formatarInteiro(x.emDia)}</Table.Td>
                <Table.Td ta="right">{formatarInteiro(x.semFinanceiro)}</Table.Td>
                <Table.Td ta="right">{formatarInteiro(x.pendentes)}</Table.Td>
                <Table.Td ta="right">{formatarInteiro(x.erros)}</Table.Td>
              </Table.Tr>
            );
          })}
        </Table.Tbody>
      </Table>
      <Text size="xs" c="dimmed">
        {formatarInteiro(r.pendentesFechados)} pendência(s) do financeiro resolvida(s). Os pendentes têm um
        alerta &quot;Financeiro pendente&quot; no Dashboard com o motivo: corrija o cadastro e gere de novo (o
        que já foi gerado não se repete).
      </Text>
    </Stack>
  );
}

/**
 * O resultado do "Conferir" (F4-B19b; README da API › decisão 328): as contagens, o resumo por loja × dia × forma e
 * as primeiras diferenças (o Exportar traz as guardadas, até `LIMITE_DIFERENCAS_CONFERENCIA`). A lista e o resumo só
 * para quem pode conferir (a API os manda vazios aos outros, `detalheOculto`), e só das lojas de quem lê.
 */
function ResumoConferencia({
  r,
  tarefaId,
  podeExportar,
}: {
  r: ResultadoConferenciaFinanceiro;
  tarefaId: string;
  podeExportar: boolean;
}) {
  const exportar = useMutation({
    mutationFn: () =>
      apiErp.baixar(
        `/financeiro/integracao/conferencias/${encodeURIComponent(tarefaId)}/exportar?formato=csv`,
      ),
    onSuccess: (a) => salvarArquivo(a.blob, a.nome),
    onError: (e) =>
      notifications.show({
        color: 'red',
        message: e instanceof ErroRequisicao ? e.message : 'Não foi possível exportar. Tente de novo.',
      }),
  });
  const documentos = FASES_RETROATIVO_FINANCEIRO.reduce((t, f) => t + (r.documentos[f] ?? 0), 0);
  return (
    <Stack gap="xs">
      <Text size="sm">
        {formatarInteiro(documentos)} documento(s) conferido(s): {formatarInteiro(r.itens.esperados)}{' '}
        lançamento(s) esperado(s) e {formatarInteiro(r.itens.gravados)} gravado(s).
      </Text>
      {r.somenteLojasPermitidas && (
        <Text size="xs" c="dimmed">
          Só as diferenças das lojas que você vê (a conferência é da empresa inteira).
        </Text>
      )}
      {r.detalheOculto ? (
        <Text size="sm">
          {formatarInteiro(r.totalDiferencas)} diferença(s). A lista fica para quem pode conferir
          (&quot;Configurações: Ver&quot; e &quot;Editar&quot; e &quot;Contas a receber: Criar&quot;).
        </Text>
      ) : r.totalDiferencas === 0 && r.erros.length === 0 ? (
        <Alert color="green" variant="light">
          {r.somenteLojasPermitidas
            ? 'Nenhuma diferença nas lojas que você vê.'
            : 'Nenhuma diferença: o financeiro gravado é o que os documentos geram.'}
        </Alert>
      ) : (
        <>
          {r.totalDiferencas > 0 && (
            <Group justify="space-between">
              <Text size="sm" fw={500}>
                {formatarInteiro(r.totalDiferencas)} diferença(s)
                {r.diferencas.length < r.totalDiferencas
                  ? ` (aqui, as ${formatarInteiro(r.diferencas.length)} primeiras; ${
                      r.totalDiferencas > LIMITE_DIFERENCAS_CONFERENCIA
                        ? `as ${formatarInteiro(LIMITE_DIFERENCAS_CONFERENCIA)} primeiras no Exportar`
                        : 'todas no Exportar'
                    })`
                  : ''}
              </Text>
              {podeExportar && (
                <Button
                  size="xs"
                  variant="default"
                  leftSection={<IconDownload size={14} />}
                  onClick={() => exportar.mutate()}
                  loading={exportar.isPending}
                >
                  Exportar CSV
                </Button>
              )}
            </Group>
          )}
          {r.resumo.length > 0 && (
            <Table striped withTableBorder fz="sm" aria-label="Diferenças por loja, dia e forma">
              <Table.Thead>
                <Table.Tr>
                  <Table.Th>Loja</Table.Th>
                  <Table.Th>Dia</Table.Th>
                  <Table.Th>Forma</Table.Th>
                  <Table.Th ta="right">Diferenças</Table.Th>
                  <Table.Th ta="right">Esperado</Table.Th>
                  <Table.Th ta="right">Gravado</Table.Th>
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {r.resumo.map((x) => (
                  <Table.Tr key={`${x.lojaId ?? ''}|${x.dia ?? ''}|${x.formaPagamentoId ?? ''}`}>
                    <Table.Td>{x.loja ?? '—'}</Table.Td>
                    <Table.Td>{x.dia ? formatarData(x.dia) : '—'}</Table.Td>
                    <Table.Td>{x.forma ?? '—'}</Table.Td>
                    <Table.Td ta="right">{formatarInteiro(x.diferencas)}</Table.Td>
                    <Table.Td ta="right">{reais(x.esperado)}</Table.Td>
                    <Table.Td ta="right">{reais(x.gravado)}</Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          )}
          {r.diferencas.length > 0 && (
            <Table striped withTableBorder fz="sm" aria-label="Diferenças">
              <Table.Thead>
                <Table.Tr>
                  <Table.Th>Tipo</Table.Th>
                  <Table.Th>O que</Table.Th>
                  <Table.Th>Documento</Table.Th>
                  <Table.Th ta="right">Esperado</Table.Th>
                  <Table.Th ta="right">Gravado</Table.Th>
                  <Table.Th>Detalhe</Table.Th>
                </Table.Tr>
              </Table.Thead>
              <Table.Tbody>
                {r.diferencas.map((d) => (
                  <Table.Tr key={`${d.tipo}|${d.chave}`}>
                    <Table.Td>{ROTULOS_TIPO_DIFERENCA[d.tipo]}</Table.Td>
                    <Table.Td>{ROTULOS_GRUPO_CONFERENCIA[d.grupo]}</Table.Td>
                    <Table.Td>{d.documento}</Table.Td>
                    <Table.Td ta="right">{reais(d.esperado)}</Table.Td>
                    <Table.Td ta="right">{reais(d.gravado)}</Table.Td>
                    <Table.Td>{d.detalhe}</Table.Td>
                  </Table.Tr>
                ))}
              </Table.Tbody>
            </Table>
          )}
          {r.erros.length > 0 && (
            <Alert color="red" variant="light" title="Documentos que não deu para conferir">
              <List size="sm">
                {r.erros.map((x) => (
                  <List.Item key={`${x.fase}|${x.documentoId}`}>
                    {ROTULOS_FASE_RETROATIVO[x.fase]}: {x.mensagem}
                  </List.Item>
                ))}
              </List>
            </Alert>
          )}
          <Text size="xs" c="dimmed">
            &quot;Falta no financeiro&quot; e &quot;Sobra no financeiro&quot; comparam o que os documentos
            geram com o que está gravado; &quot;Falta completar&quot; é o que o &quot;Gerar o financeiro do
            passado&quot; ainda faria; &quot;Pendente de cadastro&quot; espera a correção de um cadastro (o
            alerta &quot;Financeiro pendente&quot; do Dashboard).
          </Text>
        </>
      )}
    </Stack>
  );
}

/** A linha "Última execução/conferência" com o andamento e o erro da tarefa. */
function LinhaExecucao<R>({
  rotulo,
  andamento,
  execucao,
}: {
  rotulo: string;
  /** O nome acessível da barra de progresso. */
  andamento: string;
  execucao: ExecucaoReprocessarFinanceiro<R>;
}) {
  const andando = EM_ANDAMENTO.has(execucao.status);
  return (
    <>
      <Text size="sm">
        {rotulo}: {formatarDataHora(execucao.criadoEm)}
        {execucao.usuarioNome ? `, por ${execucao.usuarioNome}` : ''} —{' '}
        <b>{ROTULO_STATUS[execucao.status] ?? execucao.status}</b>
        {execucao.concluidaEm ? ` em ${formatarDataHora(execucao.concluidaEm)}` : ''}
      </Text>
      {andando && (
        <>
          <Progress value={execucao.progressoPct} animated aria-label={andamento} />
          {execucao.mensagem && (
            <Text size="xs" c="dimmed">
              {execucao.mensagem}
            </Text>
          )}
        </>
      )}
      {execucao.erro && (
        <Alert color="red" variant="light">
          {execucao.erro}
        </Alert>
      )}
    </>
  );
}

/**
 * O bloco da integração automática do financeiro (F4-Q6 = D299; F4-B19): o checklist de antes de ligar, o botão que
 * liga a chave `financeiro.integracao_ligada` (que não desliga mais, com `configuracoes.editar` e
 * `contas_receber.criar`) e o "Gerar o financeiro do passado" (a tarefa `reprocessar_financeiro`), com a última
 * execução; e o "Conferir" (F4-B19b: a mesma tarefa no modo conferir, que não grava nada), que pede também
 * `configuracoes.ver` (F4-Q13), com a última conferência.
 */
export function IntegracaoFinanceira() {
  const pode = usePode();
  const podeAgir = pode('configuracoes.editar') && pode('contas_receber.criar');
  const podeConferir = podeAgir && pode('configuracoes.ver');
  // O Exportar das diferenças pede as permissões do conferir e uma das de exportar (a API responde 403 sem elas).
  const podeExportar = podeConferir && (pode('contas_receber.exportar') || pode('relatorios.exportar'));
  const queryClient = useQueryClient();
  const consulta = useQuery({
    queryKey: CHAVE_INTEGRACAO_FINANCEIRA,
    queryFn: () => apiErp.get<EstadoIntegracaoFinanceira>('/financeiro/integracao'),
    refetchInterval: (q) =>
      EM_ANDAMENTO.has(q.state.data?.ultimaExecucao?.status ?? '') ||
      EM_ANDAMENTO.has(q.state.data?.ultimaConferencia?.status ?? '')
        ? INTERVALO_INTEGRACAO_MS
        : false,
  });
  const erro = (e: unknown) =>
    notifications.show({
      color: 'red',
      message: e instanceof ErroRequisicao ? e.message : 'Não foi possível concluir. Tente de novo.',
    });
  const gerar = useMutation({
    mutationFn: () => apiErp.post<{ tarefaId: string }>('/financeiro/integracao/reprocessar', {}),
    onSuccess: () => {
      notifications.show({
        color: 'green',
        message: 'O financeiro do passado está sendo gerado em segundo plano (ícone Tarefas).',
      });
      void queryClient.invalidateQueries({ queryKey: CHAVE_INTEGRACAO_FINANCEIRA });
      void queryClient.invalidateQueries({ queryKey: CHAVE_TAREFAS });
    },
    onError: erro,
  });
  const conferir = useMutation({
    mutationFn: () => apiErp.post<{ tarefaId: string }>('/financeiro/integracao/conferir', {}),
    onSuccess: () => {
      notifications.show({
        color: 'green',
        message: 'O financeiro está sendo conferido em segundo plano (ícone Tarefas). Nada é gravado.',
      });
      void queryClient.invalidateQueries({ queryKey: CHAVE_INTEGRACAO_FINANCEIRA });
      void queryClient.invalidateQueries({ queryKey: CHAVE_TAREFAS });
    },
    onError: erro,
  });
  const ligar = useMutation({
    mutationFn: () =>
      apiErp.put('/configuracoes', { lojaId: null, valores: { [CHAVE_INTEGRACAO_LIGADA]: true } }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['configuracoes'] });
      void queryClient.invalidateQueries({ queryKey: CHAVE_INTEGRACAO_FINANCEIRA });
      modals.openConfirmModal({
        title: 'Integração ligada',
        children: (
          <Text size="sm">
            As vendas, os caixas e as conferências daqui em diante já entram no financeiro. Gerar agora o
            financeiro do passado (o que aconteceu antes de ligar)? Pode levar alguns minutos; as parcelas já
            vencidas aparecem como Atrasadas.
          </Text>
        ),
        labels: { confirm: 'Gerar o financeiro do passado', cancel: 'Depois' },
        onConfirm: () => gerar.mutate(),
      });
    },
    onError: erro,
  });

  if (consulta.isPending) return <Loader size="sm" />;
  if (consulta.isError || !consulta.data)
    return (
      <Alert color="red" variant="light">
        Não foi possível ler o estado da integração do financeiro.
      </Alert>
    );
  const estado = consulta.data;
  const ultima = estado.ultimaExecucao;
  const conferencia = estado.ultimaConferencia;
  // Uma tarefa por vez, nos dois modos (a API recusa a segunda com 409).
  const andando = EM_ANDAMENTO.has(ultima?.status ?? '') || EM_ANDAMENTO.has(conferencia?.status ?? '');
  const faltam = pendenciasChecklist(estado);

  const confirmarLigar = () =>
    modals.openConfirmModal({
      title: 'Ligar a integração automática',
      size: 'lg',
      children: (
        <Stack gap="sm">
          <Text size="sm">
            Com a integração ligada, cada venda, caixa, cancelamento, devolução e conferência gera sozinho as
            contas a receber, as despesas e os movimentos das contas correntes.{' '}
            <b>Não dá para desligar depois.</b>
          </Text>
          <Checklist estado={estado} />
          {faltam > 0 && (
            <Alert color="yellow" variant="light">
              Há {faltam} item(ns) por acertar acima. Pode ligar assim mesmo: o que depender deles fica com o
              alerta &quot;Financeiro pendente&quot; até o cadastro ser corrigido e o financeiro ser gerado de
              novo.
            </Alert>
          )}
        </Stack>
      ),
      labels: { confirm: 'Ligar a integração', cancel: 'Cancelar' },
      onConfirm: () => ligar.mutate(),
    });

  return (
    <Paper withBorder p="md">
      <Stack gap="sm">
        <Group justify="space-between">
          <Title order={3} size="h5">
            Integração automática do financeiro
          </Title>
          <Badge color={estado.ligada ? 'green' : 'gray'} variant="light">
            {estado.ligada ? 'Ligada' : 'Desligada'}
          </Badge>
        </Group>
        {!estado.ligada ? (
          <>
            <Text size="sm" c="dimmed">
              Antes de ligar, confira o checklist: as formas de pagamento com conta corrente e plano de
              contas, a &quot;Caixa – loja&quot; e a conta de destino da sangria de cada loja.
            </Text>
            <Checklist estado={estado} />
            {podeAgir && (
              <Group>
                <Button
                  leftSection={<IconPlugConnected size={16} />}
                  onClick={confirmarLigar}
                  loading={ligar.isPending}
                >
                  Ligar a integração automática
                </Button>
              </Group>
            )}
          </>
        ) : (
          <>
            <Text size="sm" c="dimmed">
              O financeiro de antes de ligar se gera pela tarefa abaixo. Ela grava só o que falta: pode rodar
              de novo depois de corrigir um cadastro, e nada se repete. O &quot;Conferir&quot; refaz a conta
              de todos os documentos sem gravar nada e mostra onde o gravado difere.
            </Text>
            {faltam > 0 && <Checklist estado={estado} />}
            {podeAgir && (
              <Group>
                <Button
                  leftSection={<IconHistory size={16} />}
                  onClick={() => gerar.mutate()}
                  loading={gerar.isPending}
                  disabled={andando}
                >
                  Gerar o financeiro do passado
                </Button>
                {podeConferir && (
                  <Button
                    variant="default"
                    leftSection={<IconChecklist size={16} />}
                    onClick={() => conferir.mutate()}
                    loading={conferir.isPending}
                    disabled={andando}
                  >
                    Conferir
                  </Button>
                )}
              </Group>
            )}
          </>
        )}
        {ultima && (
          <Stack gap="xs">
            <LinhaExecucao rotulo="Última execução" andamento="Andamento da geração" execucao={ultima} />
            {ultima.resultado && <ResumoExecucao r={ultima.resultado} />}
          </Stack>
        )}
        {conferencia && (
          <Stack gap="xs">
            <LinhaExecucao
              rotulo="Última conferência"
              andamento="Andamento da conferência"
              execucao={conferencia}
            />
            {conferencia.resultado && (
              <ResumoConferencia
                r={conferencia.resultado}
                tarefaId={conferencia.tarefaId}
                podeExportar={podeExportar}
              />
            )}
          </Stack>
        )}
      </Stack>
    </Paper>
  );
}
