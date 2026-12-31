/**
 * O planejamento do arrastar e soltar de uma árvore da tela (categorias, plano de contas): o que gravar ao soltar,
 * sem saber de qual cadastro é. Extraído das Categorias (F2-B44) no F4-B4 (README do ERP › decisões 78 e 138); cada
 * tela passa as `RegrasArvore` dela (o pai, a ordem das irmãs, o limite de níveis e as recusas próprias).
 */

/** Onde o nó arrastado é solto: antes ou depois de uma irmã (reordena), ou dentro de outro (muda o pai). */
export type PosicaoSoltura = 'antes' | 'dentro' | 'depois';

/** O mínimo de um nó da lista plana da API para planejar a soltura. */
export interface NoSoltura {
  id: string;
  nome: string;
  ordem: number;
  nivel: number;
}

/**
 * O que gravar ao soltar: o `mover` quando o pai muda e o `reordenar` (a lista inteira das irmãs na ordem nova)
 * quando a posição entre as irmãs importa. Dentro de outro, o nó vai para o fim (a ordem depois da maior das filhas),
 * sem reordenar.
 */
export interface PlanoSolturaArvore {
  mover: { paiId: string | null; ordem?: number } | null;
  reordenar: { paiId: string | null; ids: string[] } | null;
}

export interface RegrasArvore<N extends NoSoltura> {
  paiDe: (n: N) => string | null;
  /** As filhas de `paiId` (nulo = as raízes) na ordem da tela. */
  irmas: (nos: readonly N[], paiId: string | null) => N[];
  profundidadeMaxima: number;
  passoOrdem: number;
  mensagens: { ciclo: string; profundidade: string; nomeRepetido: string };
  /** A recusa própria do cadastro (ex.: a outra raiz, o pai analítico), conferida depois das comuns. */
  recusar?: (arrastado: N, novoPai: N | null) => string | null;
}

/** A altura da subárvore abaixo do nó (0 = sem filhas). */
function altura<N extends NoSoltura>(nos: readonly N[], id: string, regras: RegrasArvore<N>): number {
  const filhas = nos.filter((n) => regras.paiDe(n) === id);
  return filhas.length ? 1 + Math.max(...filhas.map((f) => altura(nos, f.id, regras))) : 0;
}

/** `ancestral` está no caminho de `id` até a raiz (ou é o próprio). */
function descendeDe<N extends NoSoltura>(
  nos: readonly N[],
  id: string | null,
  ancestral: string,
  regras: RegrasArvore<N>,
): boolean {
  const porId = new Map(nos.map((n) => [n.id, n]));
  for (let atual = id, n = 0; atual && n < 100; n++) {
    if (atual === ancestral) return true;
    const no = porId.get(atual);
    atual = no ? regras.paiDe(no) : null;
  }
  return false;
}

/**
 * O plano de uma soltura, as recusas que a tela já sabe (a API confere tudo de novo: o ciclo, o limite de níveis, o
 * nome entre as irmãs e a versão de cada uma) ou `null` quando nada muda (soltar no lugar em que já está).
 */
export function planejarSolturaArvore<N extends NoSoltura>(
  nos: readonly N[],
  arrastadoId: string,
  alvoId: string,
  posicao: PosicaoSoltura,
  regras: RegrasArvore<N>,
): PlanoSolturaArvore | { erro: string } | null {
  const porId = new Map(nos.map((n) => [n.id, n]));
  const arrastado = porId.get(arrastadoId);
  const alvo = porId.get(alvoId);
  if (!arrastado || !alvo || arrastadoId === alvoId) return null;
  const novoPai = posicao === 'dentro' ? alvo.id : regras.paiDe(alvo);
  if (novoPai && descendeDe(nos, novoPai, arrastado.id, regras)) return { erro: regras.mensagens.ciclo };
  const nivelPai = novoPai ? porId.get(novoPai)!.nivel : 0;
  if (nivelPai + 1 + altura(nos, arrastado.id, regras) > regras.profundidadeMaxima)
    return { erro: regras.mensagens.profundidade };
  const mudaPai = novoPai !== regras.paiDe(arrastado);
  if (mudaPai && regras.recusar) {
    const erro = regras.recusar(arrastado, novoPai ? porId.get(novoPai)! : null);
    if (erro) return { erro };
  }
  const irmas = regras.irmas(nos, novoPai).filter((n) => n.id !== arrastado.id);
  if (mudaPai && irmas.some((n) => n.nome.toLowerCase() === arrastado.nome.toLowerCase()))
    return { erro: regras.mensagens.nomeRepetido };
  if (posicao === 'dentro') {
    if (!mudaPai) return null;
    const maior = Math.max(0, ...irmas.map((n) => n.ordem));
    return { mover: { paiId: novoPai, ordem: maior + regras.passoOrdem }, reordenar: null };
  }
  const i = irmas.findIndex((n) => n.id === alvo.id) + (posicao === 'depois' ? 1 : 0);
  const ids = [...irmas.slice(0, i).map((n) => n.id), arrastado.id, ...irmas.slice(i).map((n) => n.id)];
  if (!mudaPai) {
    const atual = regras.irmas(nos, novoPai).map((n) => n.id);
    if (atual.every((id, n) => id === ids[n])) return null;
  }
  return {
    mover: mudaPai ? { paiId: novoPai } : null,
    reordenar: { paiId: novoPai, ids },
  };
}

/** As filhas de `paiId` na árvore montada (para `RegrasArvore.irmas`), devolvidas como os nós da lista plana. */
export function filhasNaArvore<N extends { id: string }, A extends { id: string; filhas: A[] }>(
  nos: readonly N[],
  arvore: A[],
  paiId: string | null,
): N[] {
  const porId = new Map(nos.map((n) => [n.id, n]));
  const achar = (l: A[]): A[] | null => {
    for (const n of l) {
      if (n.id === paiId) return n.filhas;
      const f = achar(n.filhas);
      if (f) return f;
    }
    return null;
  };
  const lista = paiId === null ? arvore : (achar(arvore) ?? []);
  return lista.map((n) => porId.get(n.id)!);
}
