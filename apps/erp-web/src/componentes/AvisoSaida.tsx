import { Button, Group, Modal, Text } from '@mantine/core';
import { useEffect } from 'react';
import { useBlocker } from 'react-router';

/**
 * Pergunta antes de sair da tela com alteração não salva: o "Descartar alterações?" da navegação interna e o aviso do
 * navegador ao fechar ou recarregar a aba. `mesmaTela` diz quando a troca de endereço não desmonta a edição (as abas do
 * próprio registro) e não pergunta.
 */
export function AvisoSaida({
  ativo,
  mesmaTela,
  texto = 'Há alterações não salvas neste formulário. Se sair agora, elas serão perdidas.',
}: {
  ativo: boolean;
  mesmaTela?: (de: string, para: string) => boolean;
  texto?: string;
}) {
  const bloqueio = useBlocker(
    ({ currentLocation: de, nextLocation: para }) =>
      ativo && de.pathname !== para.pathname && !mesmaTela?.(de.pathname, para.pathname),
  );
  useEffect(() => {
    if (!ativo) return;
    const aviso = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', aviso);
    return () => window.removeEventListener('beforeunload', aviso);
  }, [ativo]);
  return (
    <Modal
      opened={bloqueio.state === 'blocked'}
      onClose={() => bloqueio.reset?.()}
      title="Descartar alterações?"
      centered
    >
      <Text size="sm">{texto}</Text>
      <Group justify="flex-end" mt="md">
        <Button variant="default" onClick={() => bloqueio.reset?.()}>
          Continuar editando
        </Button>
        <Button color="red" onClick={() => bloqueio.proceed?.()}>
          Descartar
        </Button>
      </Group>
    </Modal>
  );
}

/** Diz à tela que há edição a salvar num bloco que guarda a própria; ao desmontar, a pendência acaba (nas abas que
 * ficam montadas, o `Tabs` precisa do `keepMountedMode="display-none"`: o `activity` desmonta os efeitos). */
export function useAvisarPendente(pendente: boolean, aoPendente?: (pendente: boolean) => void) {
  useEffect(() => {
    aoPendente?.(pendente);
    return () => aoPendente?.(false);
  }, [aoPendente, pendente]);
}

/**
 * `mesmaTela` das telas com a aba no endereço (`/x/:id/:aba?`): só troca a aba do mesmo registro. O que não é uma das
 * abas (o `/imprimir` do registro) é outra tela.
 */
export const mesmoRegistro =
  (abas: readonly string[]) =>
  (de: string, para: string): boolean => {
    const raiz = (p: string) => {
      const partes = p.replace(/\/+$/, '').split('/');
      return abas.includes(partes.at(-1)!) ? partes.slice(0, -1).join('/') : partes.join('/');
    };
    return raiz(de) === raiz(para);
  };
