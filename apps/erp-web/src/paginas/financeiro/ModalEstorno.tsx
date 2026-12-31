import {
  estornoBaixaSchema,
  validarDigitado,
  type BaixaParcelaDetalhe,
  type EstornoResposta,
  type TipoContaFinanceira,
} from '@genesis/shared';
import { Alert, Button, Group, Modal, Stack, Text, Textarea } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import { segmento } from '../../api/caminho';
import { apiErp } from '../../api/clientes';
import { ErroRequisicao } from '../../api/http';
import { errosDaApi, errosDoZod } from '../../util/erros';
import { formatarData } from '../../util/formato';
import { reais } from '../vendas/comum';
import { useAposBaixa } from './ModalBaixa';

/**
 * O modal **Estornar baixa** (Fase 4, F4-B8; ERP 14.4; README do ERP › decisão 141; `*.estornar`): o motivo é
 * obrigatório (3 a 255) e fica na baixa original; a API grava a baixa de estorno e o movimento inverso na conta
 * corrente (nada é apagado). A compensação com o crédito do cliente se estorna em par: o crédito volta junto. A baixa
 * automática da integração (a da venda, do fechamento, do crediário no caixa) não se estorna aqui: a API recusa com
 * `ORIGEM_AUTOMATICA` e a tela mostra a mensagem (desfaz-se pelo documento de origem).
 */
export function ModalEstorno(p: {
  tipo: TipoContaFinanceira;
  baixa: Pick<BaixaParcelaDetalhe, 'id' | 'valorPago' | 'dataPagamento' | 'origem'>;
  aoFechar: () => void;
  aoEstornar?: (r: EstornoResposta) => void;
}) {
  const aposBaixa = useAposBaixa(p.tipo);
  const [motivo, setMotivo] = useState('');
  const [erroMotivo, setErroMotivo] = useState<string | undefined>();
  const [erro, setErro] = useState<string | null>(null);
  const recurso = p.tipo === 'pagar' ? 'contas-pagar' : 'contas-receber';
  const estornar = useMutation({
    mutationFn: (corpo: unknown) =>
      apiErp.post<EstornoResposta>(`/${recurso}/baixas/${segmento(p.baixa.id)}/estornar`, corpo),
    onSuccess: (r) => {
      notifications.show({
        color: 'green',
        message:
          r.baixasEstornadas.length > 1
            ? 'Compensação estornada: a parcela e o crédito do cliente voltaram.'
            : `Baixa estornada: a parcela voltou a ter ${reais(r.saldo)} de saldo.`,
      });
      aposBaixa();
      p.aoEstornar?.(r);
      p.aoFechar();
    },
    onError: (e) => {
      if (e instanceof ErroRequisicao && e.campos) setErroMotivo(errosDaApi(e.campos).motivo);
      setErro((e as Error).message);
    },
  });
  function salvar() {
    setErro(null);
    const r = validarDigitado(estornoBaixaSchema, { motivo });
    if (!r.success) return setErroMotivo(errosDoZod(r.error).motivo);
    setErroMotivo(undefined);
    estornar.mutate(r.data);
  }
  return (
    <Modal opened onClose={p.aoFechar} title="Estornar baixa" centered>
      <Stack gap="sm">
        <Text size="sm">
          Estornar a baixa de {reais(p.baixa.valorPago)} de {formatarData(p.baixa.dataPagamento)}: o valor
          volta ao saldo da parcela e a conta corrente recebe o movimento inverso. A baixa fica no histórico,
          marcada como estornada.
        </Text>
        {p.baixa.origem === 'compensacao' && (
          <Alert color="blue" p="xs" data-testid="estorno-compensacao">
            É uma compensação com o crédito do cliente: as duas baixas se estornam juntas e o crédito volta.
          </Alert>
        )}
        <Textarea
          label="Motivo do estorno"
          required
          autosize
          minRows={2}
          maxLength={255}
          data-autofocus
          value={motivo}
          onChange={(e) => setMotivo(e.currentTarget.value)}
          error={erroMotivo}
        />
        {erro && <Alert color="red">{erro}</Alert>}
        <Group justify="flex-end">
          <Button variant="default" onClick={p.aoFechar}>
            Cancelar
          </Button>
          <Button color="red" loading={estornar.isPending} onClick={salvar}>
            Estornar
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
