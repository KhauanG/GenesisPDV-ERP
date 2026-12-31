/**
 * Plano de contas em árvore (Fase 4, F4-B4; ERP 14.8; MD 3.9.1; README da API › decisão 311): os contratos das rotas
 * `/planos-contas` e as regras puras do código (gerado pela posição, editável dentro do prefixo do pai) e da árvore,
 * usadas pela API e pelo ERP.
 */
import { z } from 'zod';
import { textoObrigatorio, vazioParaNulo } from '../campos.js';

export const TIPOS_PLANO_CONTAS = ['receita', 'despesa', 'passivo'] as const;
export type TipoPlanoContas = (typeof TIPOS_PLANO_CONTAS)[number];

export const NATUREZAS_PLANO_CONTAS = ['sintetica', 'analitica'] as const;
export type NaturezaPlanoContas = (typeof NATUREZAS_PLANO_CONTAS)[number];

export const ROTULOS_TIPO_PLANO_CONTAS: Record<TipoPlanoContas, string> = {
  receita: 'Receita',
  despesa: 'Despesa',
  passivo: 'Valores a repassar',
};

export const ROTULOS_NATUREZA_PLANO_CONTAS: Record<NaturezaPlanoContas, string> = {
  sintetica: 'Sintética (agrupa)',
  analitica: 'Analítica (recebe lançamentos)',
};

/**
 * As três raízes fixas (ERP 14.8; MD 3.9.1), pela `chave_sistema`: o `tipo` de toda conta é o da raiz dela. Não se
 * criam, não se movem e não se excluem; nada muda de raiz.
 */
export const CHAVE_RAIZ_PLANO_CONTAS: Record<TipoPlanoContas, string> = {
  receita: 'receitas',
  despesa: 'despesas',
  passivo: 'valores_a_repassar',
};

/** Níveis da árvore, contando a raiz ("1.01.001.001.001" = 5; o código cabe nos 20 caracteres da coluna). */
export const PROFUNDIDADE_MAXIMA_PLANO_CONTAS = 5;
/** O tamanho do `codigo` (MD 3.9.1, `varchar(20)`). */
export const TAMANHO_CODIGO_PLANO_CONTAS = 20;
/** Distância entre as ordens gravadas pela reordenação (a mesma das categorias). */
export const PASSO_ORDEM_PLANO_CONTAS = 10;
/** Teto de irmãs numa reordenação (um nível da árvore). */
export const MAXIMO_IRMAS_PLANO_CONTAS = 500;
/** Teto de lojas na restrição de uma conta. */
export const MAXIMO_LOJAS_PLANO_CONTAS = 200;

const CODIGO = /^\d+(\.\d+)*$/;

/** O número de níveis de um código ("2.02.001" = 3). */
export const nivelDoCodigoPlano = (codigo: string): number => codigo.split('.').length;

/**
 * O código de uma posição sob o pai (o seed do MD 7.5): o 2º nível com 2 dígitos ("2.01"), do 3º em diante com 3
 * ("2.02.001"). `posicao` começa em 1.
 */
export function codigoDaPosicaoPlano(codigoPai: string, posicao: number): string {
  const digitos = nivelDoCodigoPlano(codigoPai) + 1 === 2 ? 2 : 3;
  return `${codigoPai}.${String(posicao).padStart(digitos, '0')}`;
}

/**
 * O código gerado para uma conta nova (ou movida) sob o pai: a posição dela (`posicao`, a próxima depois das irmãs) e,
 * se esse código já é de outra conta (a irmã que manteve o código por ter lançamento, uma conta movida antes), o
 * seguinte livre. `null` quando não cabe nos 20 caracteres.
 */
export function sugerirCodigoPlano(
  codigoPai: string,
  posicao: number,
  ocupados: ReadonlySet<string>,
): string | null {
  for (let n = Math.max(1, posicao); ; n++) {
    const codigo = codigoDaPosicaoPlano(codigoPai, n);
    if (codigo.length > TAMANHO_CODIGO_PLANO_CONTAS) return null;
    if (!ocupados.has(codigo)) return codigo;
  }
}

/**
 * O código editado à mão respeita o prefixo do pai (ERP 14.8): o código do pai, um ponto e só dígitos ("2.02.010"
 * sob "2.02"); `null` = ok, senão a mensagem do campo.
 */
export function conferirCodigoPlano(codigo: string, codigoPai: string): string | null {
  if (codigo.length > TAMANHO_CODIGO_PLANO_CONTAS)
    return `No máximo ${TAMANHO_CODIGO_PLANO_CONTAS} caracteres`;
  if (!codigo.startsWith(`${codigoPai}.`) || !/^\d{1,4}$/.test(codigo.slice(codigoPai.length + 1)))
    return `Use ${codigoPai}. seguido de até 4 dígitos (ex.: ${codigoDaPosicaoPlano(codigoPai, 1)})`;
  return null;
}

/** Ordem natural dos códigos, segmento a segmento ("2.9" antes de "2.10"). */
export function compararCodigosPlano(a: string, b: string): number {
  const x = a.split('.');
  const y = b.split('.');
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    if (x[i] === undefined) return -1;
    if (y[i] === undefined) return 1;
    const d = Number(x[i]) - Number(y[i]);
    if (d) return d;
    if (x[i] !== y[i]) return x[i]! < y[i]! ? -1 : 1;
  }
  return 0;
}

const codigoCampo = z
  .string()
  .trim()
  .max(TAMANHO_CODIGO_PLANO_CONTAS, `No máximo ${TAMANHO_CODIGO_PLANO_CONTAS} caracteres`)
  .regex(CODIGO, 'Só números separados por ponto (ex.: 2.02.001)');

const lojaIds = z
  .array(z.uuid())
  .max(MAXIMO_LOJAS_PLANO_CONTAS, `No máximo ${MAXIMO_LOJAS_PLANO_CONTAS} lojas`)
  .default([])
  .transform((l) => [...new Set(l.map((id) => id.toLowerCase()))]);

const camposPlano = {
  nome: textoObrigatorio(80, 'Informe o nome'),
  natureza: z.enum(NATUREZAS_PLANO_CONTAS, 'Escolha a natureza'),
  ativo: z.boolean().default(true),
  /** Vazio = vale para todas as lojas, inclusive as novas (MD 3.9.1, `planos_contas_lojas`). */
  lojaIds,
};

/**
 * Conta nova (`POST /planos-contas`): sempre sob um pai (as raízes são fixas); o `tipo` vem da raiz. Sem `codigo`, a
 * API gera pela posição (`sugerirCodigoPlano`); com ele, confere o prefixo do pai e a unicidade.
 */
export const criarPlanoContasSchema = z.object({
  paiId: z.uuid('Escolha a conta pai'),
  codigo: z.preprocess(vazioParaNulo, codigoCampo.nullable().default(null)),
  ...camposPlano,
});
export type CriarPlanoContasEntrada = z.input<typeof criarPlanoContasSchema>;

/** Os dados da própria conta (`PUT /planos-contas/:id`); o pai muda pelo `mover`. */
export const alterarPlanoContasSchema = z.object({
  versao: z.number().int(),
  codigo: codigoCampo,
  ...camposPlano,
});
export type AlterarPlanoContasEntrada = z.input<typeof alterarPlanoContasSchema>;

/**
 * Arrastar e soltar (`POST /planos-contas/:id/mover`): outro pai da mesma raiz e, opcionalmente, a ordem. O código da
 * conta e da subárvore se refaz pela posição nova, menos o da conta com lançamento (fica o que era).
 */
export const moverPlanoContasSchema = z.object({
  versao: z.number().int(),
  paiId: z.uuid('Escolha a conta pai'),
  ordem: z.coerce.number().int().min(0).max(999_999).optional(),
});
export type MoverPlanoContas = z.output<typeof moverPlanoContasSchema>;

/**
 * Reordenar as filhas de um pai (`POST /planos-contas/reordenar`, o soltar entre duas contas): a lista inteira, na
 * ordem nova, com a versão que a tela viu; só a `ordem` muda (o código fica), como nas categorias.
 */
export const reordenarPlanosContasSchema = z
  .object({
    paiId: z.uuid(),
    itens: z
      .array(z.object({ id: z.uuid(), versao: z.number().int() }))
      .min(1, 'Informe as contas')
      .max(MAXIMO_IRMAS_PLANO_CONTAS, `No máximo ${MAXIMO_IRMAS_PLANO_CONTAS} contas num nível`),
  })
  .superRefine((v, ctx) => {
    const vistos = new Set<string>();
    v.itens.forEach((i, n) => {
      const id = i.id.toLowerCase();
      if (vistos.has(id))
        ctx.addIssue({ code: 'custom', path: ['itens', n, 'id'], message: 'Conta repetida' });
      vistos.add(id);
    });
  });
export type ReordenarPlanosContas = z.output<typeof reordenarPlanosContasSchema>;

/** Uma conta da lista plana de `GET /planos-contas` (a árvore inteira, sem as excluídas). */
export interface PlanoContasNo {
  id: string;
  codigo: string;
  nome: string;
  tipo: TipoPlanoContas;
  natureza: NaturezaPlanoContas;
  /** Nulo só nas três raízes. */
  paiId: string | null;
  /** 1 = raiz. */
  nivel: number;
  ordem: number;
  ativo: boolean;
  chaveSistema: string | null;
  /** Vazio = todas as lojas. */
  lojaIds: string[];
  /** Tem lançamento (conta a pagar/receber ou movimento de conta corrente): o código fica, não se exclui. */
  comLancamento: boolean;
  /** Usada como plano numa forma de pagamento, num recebimento, numa nota de entrada ou numa recorrência. */
  emUso: boolean;
  versao: number;
}

export interface PlanoContasArvore extends PlanoContasNo {
  filhas: PlanoContasArvore[];
}

/** Ordem da tela entre irmãs: a `ordem`, depois o código. */
export const ordenarPlanosContas = (a: PlanoContasNo, b: PlanoContasNo): number =>
  a.ordem - b.ordem || compararCodigosPlano(a.codigo, b.codigo);

/** Monta a árvore (ordem, depois código) a partir da lista plana. */
export function montarArvorePlanoContas(nos: readonly PlanoContasNo[]): PlanoContasArvore[] {
  const porId = new Map<string, PlanoContasArvore>(nos.map((n) => [n.id, { ...n, filhas: [] }]));
  const raizes: PlanoContasArvore[] = [];
  for (const n of porId.values()) {
    const pai = n.paiId ? porId.get(n.paiId) : undefined;
    (pai ? pai.filhas : raizes).push(n);
  }
  const ordenar = (l: PlanoContasArvore[]) => {
    l.sort(ordenarPlanosContas);
    l.forEach((f) => ordenar(f.filhas));
  };
  ordenar(raizes);
  return raizes;
}

/** A conta vale na loja (sem restrição vale para todas; MD 3.9.1). */
export const planoValeNaLoja = (no: Pick<PlanoContasNo, 'lojaIds'>, lojaId: string): boolean =>
  no.lojaIds.length === 0 || no.lojaIds.includes(lojaId);
