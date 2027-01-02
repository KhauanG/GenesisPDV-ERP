import type { ErroApi } from '@genesis/shared';
import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { ErroRequisicao } from '../api/http';

/**
 * A recusa de uma ação como vai no `state` da navegação: objeto simples. O histórico do navegador guarda o `state` por
 * cópia estruturada, e a classe do erro não passa (o `instanceof ErroRequisicao` do outro lado falharia).
 */
export type RecusaNaNavegacao = { status: number; corpo: ErroApi } | { mensagem: string };

interface EstadoComRecusa {
  recusaAcao?: RecusaNaNavegacao;
}

/** O `state` de `navigate(..., { state })` que leva a recusa `e` à tela seguinte. */
export function estadoComRecusa(e: unknown): EstadoComRecusa {
  return {
    recusaAcao:
      e instanceof ErroRequisicao
        ? { status: e.status, corpo: e.corpo }
        : { mensagem: e instanceof Error ? e.message : String(e) },
  };
}

const recusaDoEstado = (state: unknown): RecusaNaNavegacao | null =>
  (state as EstadoComRecusa | null)?.recusaAcao ?? null;

/**
 * A ação logo depois de gravar o documento novo (README do ERP › decisão 148): o "Salvar e movimentar" do recebimento
 * e o "Salvar e enviar" da transferência gravam o rascunho e fazem a ação na tela do `/novo`, e só então trocam para a
 * rota do rascunho gravado (`/:id`), que é outro elemento do `cadastro()` (`rotas.tsx`, com o `ExigeIdValido`): o
 * formulário desmonta e monta de novo. A pergunta ou a recusa da ação vai no `state` da navegação (`estadoComRecusa`),
 * e a tela a trata aqui com o mesmo tratamento do erro da ação feita nela: `tratar` recebe o erro refeito (um
 * `ErroRequisicao` de novo) quando `pronto` (o registro carregado no formulário, para os erros por campo não serem
 * apagados pelo `setValues` do carregamento), uma vez por navegação. A recusa vale também se a mesma instância ficar
 * montada na troca de rota (a recusa chega com o `state` novo, não só na montagem). Lida, ela sai do histórico:
 * recarregar a página ou voltar e avançar no navegador não a mostra de novo. A ação nunca é refeita aqui (só a
 * pergunta e a recusa atravessam a troca de rota), então o efeito repetido do StrictMode só repetiria o `tratar`, que
 * apenas mostra o que já aconteceu (e o `tratada` o segura).
 */
export function useRecusaDaNavegacao(pronto: boolean, tratar: (e: Error) => void) {
  const location = useLocation();
  const navigate = useNavigate();
  const [recusa, setRecusa] = useState(() => recusaDoEstado(location.state));
  // O `state` novo da mesma instância (ajuste do estado na renderização, sem efeito).
  const [estadoVisto, setEstadoVisto] = useState<unknown>(location.state);
  if (location.state !== estadoVisto) {
    setEstadoVisto(location.state);
    const nova = recusaDoEstado(location.state);
    if (nova) setRecusa(nova);
  }
  const tratada = useRef<RecusaNaNavegacao | null>(null);
  useEffect(() => {
    if (recusaDoEstado(location.state))
      navigate(`${location.pathname}${location.search}`, { replace: true, state: null });
  }, [location.state, location.pathname, location.search, navigate]);
  useEffect(() => {
    if (!pronto || !recusa || tratada.current === recusa) return;
    tratada.current = recusa;
    tratar('corpo' in recusa ? new ErroRequisicao(recusa.status, recusa.corpo) : new Error(recusa.mensagem));
    // `tratar` é refeita a cada render; o que dispara é a tela ficar pronta com a recusa guardada.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pronto, recusa]);
}
