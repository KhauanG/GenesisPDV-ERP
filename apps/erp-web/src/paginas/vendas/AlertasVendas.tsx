import {
  ALERTAS_CIENTE_VENDAS,
  NOMES_ALERTA_VENDAS,
  type AlertaVendasErp,
  type CienteAlertaEntrada,
} from '@genesis/shared';
import { Alert, Badge, Button, Group, Modal, Stack, Text, Textarea } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { IconAlertOctagon, IconAlertTriangle, IconCheck } from '@tabler/icons-react';
import { useMutation, useQueryClient, type QueryKey } from '@tanstack/react-query';
import { useState } from 'react';
import { segmento } from '../../api/caminho';
import { apiErp } from '../../api/clientes';
import { ErroRequisicao } from '../../api/http';
import { usePode } from '../../auth/permissoes';
import { formatarDataHora } from '../../util/formato';

/**
 * Os alertas de vale e de troca no ERP (F3-B50; D231; README do ERP › decisão 121): a lista com o "Ciente" (de quem
 * pode cancelar venda, `vendas.cancelar`), usada no detalhe do vale, da venda e da troca e na tela de Vales (o
 * `VALE_DESCONHECIDO`). O "Ciente" pede o que foi conferido e fecha o alerta (a API audita); o já fechado mostra quem
 * fechou, quando e o que escreveu. O `FINANCEIRO_PENDENTE` (F4-B15b) não tem "Ciente": fecha sozinho quando o financeiro
 * da venda é gerado (o reprocessamento depois de corrigido o cadastro), e o fechado mostra "Resolvido".
 */
export function ListaAlertasVendas({
  alertas,
  base,
  invalidar,
  titulo,
}: {
  alertas: AlertaVendasErp[];
  /** `/vales` ou `/vendas`: a rota do "Ciente" (`<base>/alertas/:id/ciente`). */
  base: '/vales' | '/vendas';
  /** As consultas relidas depois do "Ciente" (o detalhe em que a lista aparece). */
  invalidar: QueryKey[];
  titulo?: string;
}) {
  const pode = usePode();
  const [cientando, setCientando] = useState<AlertaVendasErp | null>(null);
  if (alertas.length === 0) return null;
  return (
    <Stack gap="xs" data-testid="alertas-vendas">
      {titulo && (
        <Text fw={600} size="sm">
          {titulo}
        </Text>
      )}
      {alertas.map((a) => {
        const aberto = a.resolvidoEm === null;
        const critico = a.severidade === 'critico';
        const temCiente = ALERTAS_CIENTE_VENDAS.includes(a.tipo);
        return (
          <Alert
            key={a.id}
            p="xs"
            color={!aberto ? 'gray' : critico ? 'red' : 'yellow'}
            icon={critico ? <IconAlertOctagon size={16} /> : <IconAlertTriangle size={16} />}
            title={
              <Group gap="xs">
                <span>{a.titulo}</span>
                <Badge size="xs" variant="light" color={!aberto ? 'gray' : critico ? 'red' : 'yellow'}>
                  {NOMES_ALERTA_VENDAS[a.tipo] ?? a.tipo}
                </Badge>
                {!aberto && (
                  <Badge size="xs" variant="light" color="gray">
                    {temCiente ? 'Ciente' : 'Resolvido'}
                  </Badge>
                )}
              </Group>
            }
          >
            <Stack gap={4}>
              {a.mensagem && <Text size="sm">{a.mensagem}</Text>}
              <Text size="xs" c="dimmed">
                {formatarDataHora(a.criadoEm)}
                {a.lojaNome ? ` · ${a.lojaNome}` : ''}
              </Text>
              {aberto ? (
                temCiente &&
                pode('vendas.cancelar') && (
                  <Group>
                    <Button
                      size="xs"
                      variant="light"
                      leftSection={<IconCheck size={14} />}
                      onClick={() => setCientando(a)}
                    >
                      Ciente
                    </Button>
                  </Group>
                )
              ) : (
                <Text size="xs" c="dimmed">
                  {temCiente ? 'Ciente' : 'Resolvido'} em {formatarDataHora(a.resolvidoEm)}
                  {a.resolvidoPorNome ? ` por ${a.resolvidoPorNome}` : ''}
                  {a.resolucao ? `: ${a.resolucao}` : ''}
                </Text>
              )}
            </Stack>
          </Alert>
        );
      })}
      <ModalCiente alerta={cientando} base={base} invalidar={invalidar} aoFechar={() => setCientando(null)} />
    </Stack>
  );
}

function ModalCiente({
  alerta,
  base,
  invalidar,
  aoFechar,
}: {
  alerta: AlertaVendasErp | null;
  base: '/vales' | '/vendas';
  invalidar: QueryKey[];
  aoFechar: () => void;
}) {
  const queryClient = useQueryClient();
  const [resolucao, setResolucao] = useState('');
  const fechar = () => {
    setResolucao('');
    ciente.reset();
    aoFechar();
  };
  const ciente = useMutation({
    mutationFn: () =>
      apiErp.post<void>(`${base}/alertas/${segmento(alerta!.id)}/ciente`, {
        resolucao,
      } satisfies CienteAlertaEntrada),
    onSuccess: () => {
      for (const chave of invalidar) void queryClient.invalidateQueries({ queryKey: chave });
      void queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      notifications.show({ color: 'green', message: 'Alerta marcado como ciente.' });
      fechar();
    },
  });
  const erro = ciente.error as Error | null;
  const erroCampos = ciente.error instanceof ErroRequisicao ? ciente.error.campos : undefined;
  return (
    <Modal opened={alerta !== null} onClose={fechar} title="Ciente do alerta" size="md">
      {alerta && (
        <Stack>
          <Text size="sm">{alerta.titulo}</Text>
          <Textarea
            label="O que foi conferido"
            description="Fica no alerta e no histórico (Auditoria)."
            required
            autosize
            minRows={2}
            maxLength={255}
            data-autofocus
            value={resolucao}
            onChange={(e) => setResolucao(e.currentTarget.value)}
            error={erroCampos?.resolucao?.[0]}
          />
          {erro && !erroCampos && (
            <Alert color="red" p="xs">
              {erro.message}
            </Alert>
          )}
          <Group justify="flex-end">
            <Button variant="default" onClick={fechar}>
              Voltar
            </Button>
            <Button
              leftSection={<IconCheck size={16} />}
              disabled={resolucao.trim().length < 3}
              loading={ciente.isPending}
              onClick={() => ciente.mutate()}
            >
              Ciente
            </Button>
          </Group>
        </Stack>
      )}
    </Modal>
  );
}

/**
 * O modal do motivo das ações do vale (cancelar e liberar a reserva, ERP 15.4.4): de 15 a 255 caracteres, como o do
 * cancelamento da venda; o erro da API aparece no próprio modal.
 */
export function ModalMotivo({
  aberto,
  titulo,
  texto,
  rotuloBotao,
  minimo,
  maximo,
  pendente,
  erro,
  aoConfirmar,
  aoFechar,
}: {
  aberto: boolean;
  titulo: string;
  texto: string;
  rotuloBotao: string;
  minimo: number;
  maximo: number;
  pendente: boolean;
  erro: Error | null;
  aoConfirmar: (motivo: string) => void;
  aoFechar: () => void;
}) {
  const [motivo, setMotivo] = useState('');
  const tamanho = motivo.trim().length;
  const erroCampos = erro instanceof ErroRequisicao ? erro.campos : undefined;
  const fechar = () => {
    setMotivo('');
    aoFechar();
  };
  return (
    <Modal opened={aberto} onClose={fechar} title={titulo} size="md">
      <Stack>
        <Text size="sm">{texto}</Text>
        <Textarea
          label="Motivo"
          description={`De ${minimo} a ${maximo} caracteres (${tamanho}).`}
          required
          autosize
          minRows={2}
          maxLength={maximo}
          data-autofocus
          value={motivo}
          onChange={(e) => setMotivo(e.currentTarget.value)}
          error={erroCampos?.motivo?.[0]}
        />
        {erro && !erroCampos?.motivo && (
          <Alert color="red" p="xs">
            {erro.message}
          </Alert>
        )}
        <Group justify="flex-end">
          <Button variant="default" onClick={fechar}>
            Voltar
          </Button>
          <Button
            color="red"
            disabled={tamanho < minimo || tamanho > maximo}
            loading={pendente}
            onClick={() => aoConfirmar(motivo)}
          >
            {rotuloBotao}
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
