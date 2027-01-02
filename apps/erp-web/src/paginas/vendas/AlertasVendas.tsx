import {
  ALERTAS_CIENTE_VENDAS,
  NOMES_ALERTA_VENDAS,
  type AlertaVendasErp,
  type CienteAlertaEntrada,
} from '@genesis/shared';
import { Alert, Anchor, Badge, Button, Group, Modal, Stack, Text, Textarea } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { IconAlertOctagon, IconAlertTriangle, IconCheck } from '@tabler/icons-react';
import { useMutation, useQueryClient, type QueryKey } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router';
import { segmento } from '../../api/caminho';
import { apiErp } from '../../api/clientes';
import { ErroRequisicao } from '../../api/http';
import { usePode } from '../../auth/permissoes';
import { formatarDataHora } from '../../util/formato';
import { reais } from './comum';

/**
 * Os alertas de vale e de troca no ERP (F3-B50; D231; README do ERP › decisão 121): a lista com o "Ciente" (de quem
 * pode cancelar venda, `vendas.cancelar`), usada no detalhe do vale, da venda e da troca e na tela de Vales (o
 * `VALE_DESCONHECIDO`). O "Ciente" pede o que foi conferido e fecha o alerta (a API audita); o já fechado mostra quem
 * fechou, quando e o que escreveu. O `FINANCEIRO_PENDENTE` (F4-B15b) não tem "Ciente": fecha sozinho quando o financeiro
 * da venda é gerado (o reprocessamento depois de corrigido o cadastro), e o fechado mostra "Resolvido". O
 * `LIMITE_CREDITO_EXCEDIDO` (F4-B24) também não: fecha quando o saldo do cliente volta para dentro do limite; mostra o
 * link para o cliente e para as vendas que passaram do limite (a de agora fica sem link). Os do recebimento de
 * crediário no caixa (F4-B25: o a maior e o divergente) têm "Ciente"; o a maior mostra o crédito do cliente gerado.
 */
export function ListaAlertasVendas({
  alertas,
  base,
  invalidar,
  titulo,
  vendaAtualId,
  pessoaAtualId,
}: {
  alertas: AlertaVendasErp[];
  /** `/vales` ou `/vendas`: a rota do "Ciente" (`<base>/alertas/:id/ciente`). */
  base: '/vales' | '/vendas';
  /** As consultas relidas depois do "Ciente" (o detalhe em que a lista aparece). */
  invalidar: QueryKey[];
  titulo?: string;
  /** A venda do detalhe em que a lista aparece: fica sem link. */
  vendaAtualId?: string;
  /** A pessoa do cadastro em que a lista aparece: fica sem link. */
  pessoaAtualId?: string;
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
        const info = a.severidade === 'info';
        const temCiente = ALERTAS_CIENTE_VENDAS.includes(a.tipo);
        const corAberto = critico ? 'red' : info ? 'blue' : 'yellow';
        return (
          <Alert
            key={a.id}
            p="xs"
            color={!aberto ? 'gray' : corAberto}
            icon={critico ? <IconAlertOctagon size={16} /> : <IconAlertTriangle size={16} />}
            title={
              <Group gap="xs">
                <span>{a.titulo}</span>
                <Badge size="xs" variant="light" color={!aberto ? 'gray' : corAberto}>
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
              <LigacoesDoAlerta alerta={a} vendaAtualId={vendaAtualId} pessoaAtualId={pessoaAtualId} />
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

/**
 * Os links do alerta (F4-B24): o cliente e as vendas citadas nele, menos a da tela em que a lista aparece; no do
 * recebimento de crediário no caixa (F4-B25), o crédito do cliente que o excedente gerou e a sessão de caixa.
 */
function LigacoesDoAlerta({
  alerta,
  vendaAtualId,
  pessoaAtualId,
}: {
  alerta: AlertaVendasErp;
  vendaAtualId?: string;
  pessoaAtualId?: string;
}) {
  const pode = usePode();
  const pessoa = alerta.pessoa && alerta.pessoa.id !== pessoaAtualId ? alerta.pessoa : null;
  const vendas = (alerta.vendas ?? []).filter((v) => v.id !== vendaAtualId);
  // F4-B25: o recebimento de crediário no caixa leva à sessão em que foi feito (a rota pede `fechamentos_caixa.ver`).
  const recebimento = alerta.recebimento ?? null;
  const sessao =
    recebimento?.sessaoCaixaId && pode('fechamentos_caixa.ver') ? recebimento.sessaoCaixaId : null;
  const excedente =
    recebimento?.excedente && Number(recebimento.excedente) > 0 ? recebimento.excedente : null;
  if (!pessoa && vendas.length === 0 && !sessao && !excedente) return null;
  return (
    <Group gap="xs" data-testid="ligacoes-alerta">
      {pessoa && (
        <Anchor component={Link} to={`/pessoas/${segmento(pessoa.id)}`} size="sm">
          Cliente {pessoa.nome ?? ''}
        </Anchor>
      )}
      {excedente && (
        <Text size="sm" c="dimmed">
          Crédito do cliente: {reais(excedente)}
        </Text>
      )}
      {sessao && (
        <Anchor component={Link} to={`/financeiro/fechamentos-caixa/${segmento(sessao)}`} size="sm">
          Sessão de caixa
        </Anchor>
      )}
      {vendas.length > 0 && (
        <Text size="sm" c="dimmed">
          Vendas:
        </Text>
      )}
      {vendas.map((v) => (
        <Anchor key={v.id} component={Link} to={`/vendas/${segmento(v.id)}`} size="sm">
          {v.numeroExibicao ?? 'venda'}
        </Anchor>
      ))}
    </Group>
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
