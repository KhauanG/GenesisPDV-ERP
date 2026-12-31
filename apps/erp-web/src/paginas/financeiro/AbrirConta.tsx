import { TIPOS_CONTA_FINANCEIRA, type TipoContaFinanceira } from '@genesis/shared';
import { Center, Loader } from '@mantine/core';
import { useQuery } from '@tanstack/react-query';
import { Navigate, useParams } from 'react-router';
import { segmento } from '../../api/caminho';
import { apiErp } from '../../api/clientes';
import { ErroRequisicao } from '../../api/http';
import { usePode } from '../../auth/permissoes';
import { NaoEncontrado } from '../Erros';
import { API_CONTAS, ROTA_CONTAS } from './contas-comum';

/** A rota que a Auditoria abre para a entidade `contas_financeiras` (o tipo da conta não vem no registro). */
export const ROTA_ABRIR_CONTA = '/financeiro/contas';

/**
 * Abre a conta pelo id sem saber o tipo (Fase 4, F4-B9; README do ERP › decisão 142): o link "Registro" da Auditoria
 * (a entidade `contas_financeiras` junta a conta, as parcelas e as baixas, dos dois tipos). Pergunta à API em cada tipo
 * que o usuário pode ver (a do outro tipo responde 404) e vai para o formulário certo.
 */
export function AbrirConta() {
  const { id } = useParams();
  const pode = usePode();
  const tipos = TIPOS_CONTA_FINANCEIRA.filter((t) => pode(`contas_${t}.ver`));
  const r = useQuery({
    queryKey: ['contas_financeiras', 'tipo', id],
    queryFn: async (): Promise<TipoContaFinanceira | null> => {
      for (const t of tipos) {
        try {
          await apiErp.get(`${API_CONTAS[t]}/${segmento(id)}`);
          return t;
        } catch (e) {
          if (!(e instanceof ErroRequisicao) || e.status !== 404) throw e;
        }
      }
      return null;
    },
  });
  if (r.isPending)
    return (
      <Center h={200}>
        <Loader />
      </Center>
    );
  if (!r.data) return <NaoEncontrado inicio={ROTA_CONTAS[tipos[0] ?? 'pagar']} />;
  return <Navigate to={`${ROTA_CONTAS[r.data]}/${id}`} replace />;
}
