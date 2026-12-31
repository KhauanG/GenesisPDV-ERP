import { ActionIcon, Box, Group, UnstyledButton } from '@mantine/core';
import { IconChevronDown, IconChevronRight, IconGripVertical } from '@tabler/icons-react';
import { useState, type DragEvent, type ReactNode } from 'react';
import type { PosicaoSoltura } from './soltura';

/** O nó da árvore montada que o componente desenha (as filhas já na ordem da tela). */
export interface NoDaArvore<N> {
  id: string;
  nome: string;
  nivel: number;
  filhas: N[];
}

/** O alvo da soltura em destaque enquanto se arrasta. */
type Alvo = { id: string; posicao: PosicaoSoltura };

/**
 * A árvore das telas de cadastro (F4-B4, extraída das Categorias; README do ERP › decisões 78 e 138): recuo por nível,
 * expandir/recolher, a linha clicável, o menu de ações de cada nó e o **arrastar e soltar** — soltar sobre um nó o põe
 * dentro dele; na faixa entre dois, reordena (e muda o pai, se a faixa é de outro nível). O componente só desenha e
 * avisa a soltura (`aoSoltar`); quem usa planeja e grava (`planejarSolturaArvore`). As linhas levam
 * `data-testid="<prefixo>-<nome>"` e as faixas `soltar-antes-<nome>`/`soltar-depois-<nome>`.
 */
export function Arvore<N extends NoDaArvore<N>>({
  nos,
  abertas,
  alternar,
  expandirTudo = false,
  podeArrastar,
  ocupado = false,
  aoSoltar,
  aoClicar,
  conteudo,
  acoes,
  prefixoTestId,
}: {
  nos: N[];
  abertas: ReadonlySet<string>;
  alternar: (id: string) => void;
  /** Com a busca preenchida: tudo aberto (para mostrar o resultado). */
  expandirTudo?: boolean;
  podeArrastar: boolean;
  /** Uma soltura gravando: não se arrasta outra. */
  ocupado?: boolean;
  aoSoltar: (arrastadoId: string, alvoId: string, posicao: PosicaoSoltura) => void;
  aoClicar: (no: N) => void;
  /** O que vai na linha (o ícone, o nome, os selos). */
  conteudo: (no: N) => ReactNode;
  /** O menu de ações do nó (`i` e `irmas` para Subir/Descer). */
  acoes?: (no: N, i: number, irmas: N[]) => ReactNode;
  prefixoTestId: string;
}) {
  const [arrastando, setArrastando] = useState<string | null>(null);
  const [alvo, setAlvo] = useState<Alvo | null>(null);

  const sobre = (id: string, posicao: PosicaoSoltura) => (e: DragEvent) => {
    if (!arrastando || arrastando === id) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    if (alvo?.id !== id || alvo.posicao !== posicao) setAlvo({ id, posicao });
  };
  const soltar = (id: string, posicao: PosicaoSoltura) => (e: DragEvent) => {
    e.preventDefault();
    const arrastado = arrastando ?? e.dataTransfer.getData('text/plain');
    setArrastando(null);
    setAlvo(null);
    if (arrastado && !ocupado) aoSoltar(arrastado, id, posicao);
  };
  /** A faixa entre dois nós (antes de `no`, ou depois dele no fim da lista), só enquanto se arrasta. */
  const faixa = (no: N, posicao: 'antes' | 'depois') =>
    arrastando ? (
      <Box
        h={8}
        data-testid={`soltar-${posicao}-${no.nome}`}
        onDragOver={sobre(no.id, posicao)}
        onDrop={soltar(no.id, posicao)}
        style={{
          borderRadius: 2,
          background:
            alvo?.id === no.id && alvo.posicao === posicao ? 'var(--mantine-color-blue-filled)' : undefined,
        }}
      />
    ) : null;

  const renderizar = (lista: N[]) =>
    lista.map((no, i) => {
      const aberta = abertas.has(no.id) || expandirTudo;
      const dentro = alvo?.id === no.id && alvo.posicao === 'dentro';
      return (
        <Box key={no.id} pl={no.nivel > 1 ? 'md' : 0}>
          {faixa(no, 'antes')}
          <Group
            gap={4}
            wrap="nowrap"
            data-testid={`${prefixoTestId}-${no.nome}`}
            draggable={podeArrastar && !ocupado}
            onDragStart={(e) => {
              if (!podeArrastar || ocupado) {
                e.preventDefault();
                return;
              }
              e.dataTransfer.setData('text/plain', no.id);
              e.dataTransfer.effectAllowed = 'move';
              setArrastando(no.id);
            }}
            onDragEnd={() => {
              setArrastando(null);
              setAlvo(null);
            }}
            onDragOver={sobre(no.id, 'dentro')}
            onDrop={soltar(no.id, 'dentro')}
            style={{
              borderRadius: 4,
              opacity: arrastando === no.id ? 0.5 : undefined,
              outline: dentro ? '2px solid var(--mantine-color-blue-filled)' : undefined,
            }}
          >
            {podeArrastar && (
              <IconGripVertical size={14} color="var(--mantine-color-dimmed)" style={{ cursor: 'grab' }} />
            )}
            <ActionIcon
              variant="subtle"
              size="sm"
              aria-label={aberta ? 'Recolher' : 'Expandir'}
              disabled={!no.filhas.length}
              onClick={() => alternar(no.id)}
            >
              {no.filhas.length ? (
                aberta ? (
                  <IconChevronDown size={14} />
                ) : (
                  <IconChevronRight size={14} />
                )
              ) : null}
            </ActionIcon>
            <UnstyledButton onClick={() => aoClicar(no)} style={{ flex: 1 }}>
              {conteudo(no)}
            </UnstyledButton>
            {acoes?.(no, i, lista)}
          </Group>
          {aberta && no.filhas.length > 0 && renderizar(no.filhas)}
          {i === lista.length - 1 && faixa(no, 'depois')}
        </Box>
      );
    });

  return <>{renderizar(nos)}</>;
}

/** Alterna um id num conjunto (o expandir/recolher de quem usa a árvore). */
export function alternarEm(s: ReadonlySet<string>, id: string): Set<string> {
  const n = new Set(s);
  if (n.has(id)) n.delete(id);
  else n.add(id);
  return n;
}
