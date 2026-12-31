import {
  RECURSO_CONTAS,
  ROTULOS_SITUACAO_PARCELA,
  type OpcoesContas,
  type SituacaoParcelaExibida,
  type TipoContaFinanceira,
} from '@genesis/shared';
import { ActionIcon, Badge, CopyButton, Tooltip } from '@mantine/core';
import { IconCheck, IconCopy } from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { apiErp } from '../../api/clientes';

/**
 * Peças comuns das telas de Contas a pagar e a receber (Fase 4, F4-B9; ERP 14.2, 14.3, 14.5; README do ERP › decisão
 * 142): as rotas, o caminho da API, as opções (`GET …/opcoes`), a situação em cor e o botão Copiar do código.
 */

export const ROTA_CONTAS: Record<TipoContaFinanceira, string> = {
  pagar: '/financeiro/contas-pagar',
  receber: '/financeiro/contas-receber',
};

/** O caminho da API de cada tipo (`/contas-pagar`, `/contas-receber`). */
export const API_CONTAS: Record<TipoContaFinanceira, string> = {
  pagar: '/contas-pagar',
  receber: '/contas-receber',
};

/** A chave do registro e da listagem (a mesma que o `useAposBaixa` invalida depois de baixar ou estornar). */
export const recursoConta = (tipo: TipoContaFinanceira) => RECURSO_CONTAS[tipo];

/** Os planos, as formas e as contas correntes que os filtros e o formulário mostram (`contas_*.ver`). */
export function useOpcoesContas(tipo: TipoContaFinanceira, ativo = true) {
  return useQuery({
    queryKey: [recursoConta(tipo), 'opcoes'],
    queryFn: ({ signal }) => apiErp.get<OpcoesContas>(`${API_CONTAS[tipo]}/opcoes`, { sinal: signal }),
    staleTime: 60_000,
    enabled: ativo,
  });
}

/** Hoje no relógio do navegador (`AAAA-MM-DD`): os padrões das datas (a API confere no fuso da loja). */
export function hojeLocal(agora = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${agora.getFullYear()}-${p(agora.getMonth() + 1)}-${p(agora.getDate())}`;
}

const COR_SITUACAO: Record<SituacaoParcelaExibida, string> = {
  em_aberto: 'blue',
  atrasada: 'red',
  parcial: 'orange',
  quitada: 'green',
  boleto_enviado: 'cyan',
  renegociada: 'grape',
  cancelada: 'gray',
};

/** A situação exibida da parcela (a Atrasada já vem calculada pela API, no fuso da loja). */
export function BadgeSituacao({ situacao }: { situacao: SituacaoParcelaExibida }) {
  return (
    <Badge variant="light" color={COR_SITUACAO[situacao]} size="sm">
      {ROTULOS_SITUACAO_PARCELA[situacao]}
    </Badge>
  );
}

/** O botão Copiar do código de barras/PIX (ERP 14.5), na listagem e no formulário. */
export function CopiarCodigo({ codigo }: { codigo: string }) {
  return (
    <CopyButton value={codigo} timeout={1500}>
      {({ copied, copy }) => (
        <Tooltip label={copied ? 'Copiado' : 'Copiar o código de barras/PIX'} withArrow>
          <ActionIcon
            variant="subtle"
            color={copied ? 'green' : 'gray'}
            aria-label="Copiar o código de barras/PIX"
            onClick={copy}
          >
            {copied ? <IconCheck size={16} /> : <IconCopy size={16} />}
          </ActionIcon>
        </Tooltip>
      )}
    </CopyButton>
  );
}
