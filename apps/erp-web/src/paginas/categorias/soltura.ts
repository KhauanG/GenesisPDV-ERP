import {
  montarArvoreCategorias,
  PASSO_ORDEM_CATEGORIAS,
  PROFUNDIDADE_MAXIMA_CATEGORIAS,
  type CategoriaNo,
} from '@genesis/shared';
import {
  filhasNaArvore,
  planejarSolturaArvore,
  type PosicaoSoltura,
  type RegrasArvore,
} from '../../componentes/arvore/soltura';

export type { PosicaoSoltura };

/**
 * O que gravar ao soltar (F2-B44; README do ERP › decisão 78): o `mover` (`POST /categorias/:id/mover`) quando o pai
 * muda e o `reordenar` (`POST /categorias/reordenar`, a lista inteira das irmãs na ordem nova) quando a posição entre
 * as irmãs importa. Dentro de outra, a categoria vai para o fim (a ordem depois da maior das filhas), sem reordenar.
 * O planejamento é o do componente de árvore (`componentes/arvore/soltura.ts`, F4-B4); aqui só os nomes das categorias.
 */
export interface PlanoSoltura {
  mover: { categoriaPaiId: string | null; ordem?: number } | null;
  reordenar: { categoriaPaiId: string | null; ids: string[] } | null;
}

/** As filhas de `paiId` (vazio = as raízes) na ordem da tela (ordem, depois nome), da lista plana da API. */
export function irmasNaOrdem(nos: readonly CategoriaNo[], paiId: string | null): CategoriaNo[] {
  return filhasNaArvore(nos, montarArvoreCategorias(nos), paiId);
}

const REGRAS: RegrasArvore<CategoriaNo> = {
  paiDe: (n) => n.categoriaPaiId,
  irmas: irmasNaOrdem,
  profundidadeMaxima: PROFUNDIDADE_MAXIMA_CATEGORIAS,
  passoOrdem: PASSO_ORDEM_CATEGORIAS,
  mensagens: {
    ciclo: 'Não é possível mover a categoria para dentro dela mesma.',
    profundidade: `A árvore aceita até ${PROFUNDIDADE_MAXIMA_CATEGORIAS} níveis.`,
    nomeRepetido: 'Já existe uma categoria com este nome neste nível.',
  },
};

/**
 * O plano de uma soltura, as recusas que a tela já sabe (a API confere tudo de novo: o ciclo, os 5 níveis, o nome
 * entre as irmãs e a versão de cada uma) ou `null` quando nada muda (soltar no lugar em que já está).
 */
export function planejarSoltura(
  nos: readonly CategoriaNo[],
  arrastadoId: string,
  alvoId: string,
  posicao: PosicaoSoltura,
): PlanoSoltura | { erro: string } | null {
  const plano = planejarSolturaArvore(nos, arrastadoId, alvoId, posicao, REGRAS);
  if (!plano || 'erro' in plano) return plano;
  return {
    mover: plano.mover && {
      categoriaPaiId: plano.mover.paiId,
      ...(plano.mover.ordem !== undefined ? { ordem: plano.mover.ordem } : {}),
    },
    reordenar: plano.reordenar && { categoriaPaiId: plano.reordenar.paiId, ids: plano.reordenar.ids },
  };
}
