/**
 * A regra pura da **Curva ABC** (ERP 16.17; PR "Relatórios do dia a dia", REL-B10; D10-2): divide os produtos pelo
 * peso de cada um no critério (faturamento, quantidade ou lucro bruto). A API classifica com esta função (os produtos
 * vendidos no período cabem na memória) e os testes a usam como a conta de referência.
 *
 * - **Ordem:** o valor decrescente; no empate, o **código** do produto crescente (a ordem estável que o dono reproduz à
 *   mão). Depois dos positivos, os de valor zero ou negativo (do maior para o menor, depois o código) e, por último, os
 *   sem valor (pelo código).
 * - **Base:** a soma dos valores **positivos**. O valor zero ou negativo (o lucro de um produto vendido abaixo do custo)
 *   fica **fora da base** e do acumulado, sem % (o "—"), e é sempre **C**.
 * - **% e % acumulado:** sobre a base, com 2 casas no fim (decimal, "meio para longe do zero"); o acumulado inclui o
 *   próprio item (o último positivo fecha em 100,00).
 * - **Classe:** pelo acumulado **anterior** ao item (sem arredondar): **A** enquanto for menor que o corte A, **B**
 *   enquanto for menor que o corte B, **C** depois. Assim o item que cruza o corte fica na classe de cima e o primeiro
 *   produto é sempre A (o anterior dele é 0).
 * - **Sem valor** (no critério lucro, o produto sem nenhum item com custo gravado: o caminho defensivo, porque o push
 *   sempre grava o custo do item vivo): fica sem classe (`null`, o "—"), fora da base e sem %.
 */
import { dec, decTexto, type Dec, type Valor } from './decimal.js';

/** As classes da curva. */
export const CLASSES_CURVA_ABC = ['A', 'B', 'C'] as const;
export type ClasseCurvaAbc = (typeof CLASSES_CURVA_ABC)[number];

/** Os cortes em % do acumulado (inteiros, 1 ≤ A < B ≤ 99). */
export interface CortesCurvaAbc {
  corteA: number;
  corteB: number;
}

/** Os cortes de padrão (ERP 16.17): 80% do critério em A, os 15% seguintes em B e o resto em C. */
export const CORTES_CURVA_ABC_PADRAO: Readonly<CortesCurvaAbc> = { corteA: 80, corteB: 95 };

/** Um produto a classificar: a chave (o id), o código (o desempate) e o valor no critério (nulo = sem valor). */
export interface ItemCurvaAbc {
  chave: string;
  codigo: number;
  valor: Valor | null | undefined;
}

/** Um produto classificado, na ordem da curva. */
export interface ItemClassificadoCurvaAbc {
  chave: string;
  /** A posição na ordem da curva (1, 2, …), contando todos os produtos. */
  posicao: number;
  /** % do valor sobre a base (2 casas); nulo no valor zero, negativo ou sem valor. */
  percentual: string | null;
  /** % acumulado até o item, inclusive (2 casas); nulo no valor zero, negativo ou sem valor. */
  acumulado: string | null;
  /** A classe; nula sem valor. */
  classe: ClasseCurvaAbc | null;
}

/** Os produtos e o % do critério de uma classe. */
export interface ClasseResumoCurvaAbc {
  classe: ClasseCurvaAbc;
  produtos: number;
  /** Σ dos valores positivos da classe ÷ base × 100 (2 casas); nulo com a base zero. */
  percentual: string | null;
}

export interface ClassificacaoCurvaAbc {
  /** Os produtos na ordem da curva. */
  itens: ItemClassificadoCurvaAbc[];
  /** Σ dos valores positivos (o 100%), com as casas que vieram. */
  base: string;
  /** A, B e C, nessa ordem (com zero produtos quando a classe ficou vazia). */
  classes: ClasseResumoCurvaAbc[];
  /** Quantos produtos ficaram sem valor (sem classe). */
  semClasse: number;
}

const temValor = (v: Valor | null | undefined): v is Valor => v !== null && v !== undefined && v !== '';

/**
 * Confere os cortes (inteiros, 1 ≤ A < B ≤ 99). O zod do relatório já recusa; esta é a defensiva de quem chamar fora
 * dele.
 */
function conferirCortes({ corteA, corteB }: CortesCurvaAbc): void {
  if (!Number.isInteger(corteA) || !Number.isInteger(corteB) || corteA < 1 || corteB > 99 || corteA >= corteB)
    throw new RangeError(`Cortes inválidos: A ${corteA}, B ${corteB} (inteiros, 1 ≤ A < B ≤ 99)`);
}

/** Classifica os produtos pela curva ABC (as regras no topo do arquivo). Não muda a lista recebida. */
export function classificarCurvaAbc(
  itens: readonly ItemCurvaAbc[],
  cortes: CortesCurvaAbc = CORTES_CURVA_ABC_PADRAO,
): ClassificacaoCurvaAbc {
  conferirCortes(cortes);
  const comValor = itens
    .filter((i) => temValor(i.valor))
    .map((i) => ({ chave: i.chave, codigo: i.codigo, valor: dec(i.valor) }));
  const semValor = itens.filter((i) => !temValor(i.valor)).sort((a, b) => a.codigo - b.codigo);
  // Do maior para o menor; no empate, o código.
  comValor.sort((a, b) => b.valor.comparedTo(a.valor) || a.codigo - b.codigo);
  const base = comValor.reduce(
    (t, i) => (i.valor.isPositive() && !i.valor.isZero() ? t.plus(i.valor) : t),
    dec(0),
  );
  const limiteA = base.times(cortes.corteA);
  const limiteB = base.times(cortes.corteB);
  const somas: Record<ClasseCurvaAbc, { produtos: number; valor: Dec }> = {
    A: { produtos: 0, valor: dec(0) },
    B: { produtos: 0, valor: dec(0) },
    C: { produtos: 0, valor: dec(0) },
  };
  const pct = (v: Dec) => (base.isZero() ? null : decTexto(v.div(base).times(100), 2));

  let acumulado = dec(0);
  const classificados: ItemClassificadoCurvaAbc[] = comValor.map((i, indice) => {
    const posicao = indice + 1;
    if (!i.valor.isPositive() || i.valor.isZero()) {
      somas.C.produtos++;
      return { chave: i.chave, posicao, percentual: null, acumulado: null, classe: 'C' };
    }
    // O acumulado anterior × 100 contra o corte × base: a comparação exata, sem dividir nem arredondar.
    const anterior = acumulado.times(100);
    const classe: ClasseCurvaAbc = anterior.lessThan(limiteA) ? 'A' : anterior.lessThan(limiteB) ? 'B' : 'C';
    acumulado = acumulado.plus(i.valor);
    somas[classe].produtos++;
    somas[classe].valor = somas[classe].valor.plus(i.valor);
    return { chave: i.chave, posicao, percentual: pct(i.valor), acumulado: pct(acumulado), classe };
  });
  for (const i of semValor)
    classificados.push({
      chave: i.chave,
      posicao: classificados.length + 1,
      percentual: null,
      acumulado: null,
      classe: null,
    });

  return {
    itens: classificados,
    base: base.toFixed(),
    classes: CLASSES_CURVA_ABC.map((classe) => ({
      classe,
      produtos: somas[classe].produtos,
      percentual: pct(somas[classe].valor),
    })),
    semClasse: semValor.length,
  };
}
