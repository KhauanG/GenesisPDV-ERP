/**
 * Relatório **Curva ABC** (ERP 16.17, nova; PR "Relatórios do dia a dia", REL-B10; D10-2; README da API › decisão 252):
 * os produtos vendidos no período divididos em A (os que fazem os primeiros 80% do critério), B (os 15% seguintes) e C
 * (o resto), por **faturamento**, **quantidade** ou **lucro bruto**, com as três classes de cada produto lado a lado.
 *
 * - **Devolução (F3-B50A; D221; README da API › decisão 275):** a agregação é a líquida das trocas do período
 *   (`sqlItensLiquidos`): a quantidade, o faturamento e o lucro saem menos o devolvido (o custo devolvido é o da entrada
 *   no estoque), com a coluna "Devolvido". O produto devolvido e não vendido no período fica com o valor negativo: em C,
 *   fora da base e do 100%, como o de lucro negativo (D160; a regra do `classificarCurvaAbc`).
 * - **A agregação** é a dos Produtos vendidos (`sqlItensVendidos`, REL-B3), "considerando descontos": faturamento = Σ
 *   `valor_liquido` dos itens que contam; quantidade = Σ `quantidade`; lucro bruto pela regra única dos relatórios por
 *   produto (Σ valor dos itens com custo gravado − Σ custo deles, o custo arredondado só na soma). As regras comuns
 *   (`comum-vendas.ts`, decisão 243): a venda e o item que contam, o período pelo dia operacional, as lojas permitidas
 *   (a de treino fora por padrão) e o caixa com uma loja só. O combo é visto pelos componentes (REL-Q1 ★(A)); o filtro
 *   Produto com um combo traz os componentes vendidos por ele.
 * - **A classificação** é a regra pura do shared (`classificarCurvaAbc`), feita aqui na memória: os produtos vendidos
 *   de um ano cabem com folga (acima de `LIMITE_PRODUTOS_CURVA_ABC`, 422 "refine os filtros"). A página é cortada na
 *   memória, depois de classificar a lista inteira.
 * - **Quantidade:** a curva é feita **dentro de cada unidade** (UN com UN, KG com KG; o % e o % acumulado também),
 *   porque as unidades não se somam; a lista sai pela unidade (em ordem alfabética) e, nela, pela posição.
 * - **Lucro:** o critério lucro e as colunas de lucro exigem `vendas.ver_lucro` (403 no critério; nulas sem ela, e o
 *   custo nem sai do banco). O produto de lucro zero ou negativo fica em C e fora da base; o de custo zero entra cheio
 *   (a `nota` conta os dois).
 *
 * A exportação (`provedorCurvaAbc`) classifica no `preparar` (no pedido e de novo na execução da tarefa, com o acesso
 * de agora) e a consulta só devolve as linhas já classificadas, num parâmetro JSON, na ordem da tela: o Excel sai com
 * os mesmos números da tela, pela mesma função. Só leitura.
 */
import {
  CLASSES_CURVA_ABC,
  LIMITE_PRODUTOS_CURVA_ABC,
  RELATORIO_CURVA_ABC,
  ROTULOS_CRITERIO_CURVA_ABC,
  classificarCurvaAbc,
  dec,
  decTexto,
  filtrosCurvaAbcSchema,
  type ClasseCurvaAbc,
  type ClasseResumoCurvaAbc,
  type ConsultaCurvaAbc,
  type FiltrosCurvaAbc,
  type ItemClassificadoCurvaAbc,
  type LinhaCurvaAbc,
  type RespostaCurvaAbc,
  type ResumoCurvaAbc,
} from '@genesis/shared';
import { sql } from 'drizzle-orm';
import type { SessaoErp } from '../auth/auth.service.js';
import { ErroApi } from '../comum/erros.js';
import type { ProvedorRelatorio } from '../tarefas/exportar-relatorio.js';
import type { DbEmpresa } from '../tenancy/tenancy.js';
import {
  condicoesLojas,
  garantirCaixaComUmaLoja,
  garantirLojasExistem,
  semColunasLucro,
  semLucro,
  type ColunaVenda,
} from './comum-vendas.js';
import { sqlItensLiquidos } from './produtos-vendidos.js';

/** Localização da auditoria da exportação. */
export const LOCALIZACAO_CURVA_ABC = 'Relatórios › Curva ABC';

type Sessao = Pick<SessaoErp, 'lojas' | 'permissoes'>;

/**
 * Um produto vendido como o banco devolve (decimais em texto; o lucro nulo sem `vendas.ver_lucro` ou sem custo).
 * `base_lucro` e `custo` vêm crus (sem arredondar) para o Σ lucro do resumo arredondar o custo só na soma.
 */
interface ProdutoBanco {
  id: string;
  codigo: number | string;
  nome: string;
  sigla: string;
  quantidade: string;
  faturamento: string;
  devolvido: string;
  lucro: string | null;
  base_lucro: string | null;
  custo: string | null;
  itens_sem_custo: number;
  itens_custo_zero: number;
  [k: string]: unknown;
}

/** A lista inteira classificada, na ordem da tela, e o resumo (os cards e a `nota`). */
interface CurvaClassificada {
  linhas: LinhaCurvaAbc[];
  resumo: ResumoCurvaAbc;
}

/**
 * Confere o critério lucro (`vendas.ver_lucro`, 403), as lojas (entre as permitidas, 403; existentes, 422) e o caixa
 * com uma loja só (422). Roda na rota da tela e no `preparar` da exportação (no pedido e de novo na tarefa).
 */
async function conferirFiltros(db: DbEmpresa, sessao: Sessao, f: FiltrosCurvaAbc): Promise<void> {
  if (f.criterio === 'lucro' && semLucro(sessao))
    throw new ErroApi('SEM_PERMISSAO', 'A Curva ABC por lucro exige "Vendas: ver lucro".', {
      campos: { criterio: ['A Curva ABC por lucro exige "Vendas: ver lucro"'] },
    });
  condicoesLojas(sessao, f);
  garantirCaixaComUmaLoja(f);
  await garantirLojasExistem(db, f.lojaIds);
}

/**
 * Os produtos vendidos com os filtros (a agregação do `sqlItensVendidos`, "considerando descontos"), no máximo
 * `limite`: acima, 422 "refine os filtros" (lê um a mais para saber).
 */
async function produtosVendidos(
  db: DbEmpresa,
  sessao: Sessao,
  f: FiltrosCurvaAbc,
  limite: number,
): Promise<ProdutoBanco[]> {
  // Sem operador nem vendedor (a 16.17 não os tem) e sempre "considerando descontos".
  const agregacao = sqlItensLiquidos(sessao, { ...f, considerarDescontos: true });
  const { rows } = await db.execute<ProdutoBanco>(sql`
    select p.id, p.codigo, p.nome, u.sigla, round(g.quantidade, 3)::text as quantidade,
           round(g.valor, 2)::text as faturamento, round(g.valor_devolvido, 2)::text as devolvido,
           (g.base_lucro - round(g.custo, 2))::numeric(15, 2)::text as lucro,
           g.base_lucro::text as base_lucro, g.custo::text as custo,
           g.itens_sem_custo, g.itens_custo_zero
      from (${agregacao}) g
      join produtos p on p.id = g.produto_id
      join unidades_medida u on u.id = p.unidade_id
     order by p.codigo
     limit ${limite + 1}`);
  if (rows.length > limite)
    throw new ErroApi(
      'REGRA_NEGOCIO',
      `A Curva ABC passa de ${limite.toLocaleString('pt-BR')} produtos vendidos. Refine os filtros (período, lojas, marca ou departamento).`,
      { detalhes: { limite } },
    );
  return rows;
}

/** As unidades em ordem alfabética (pt-BR). */
const ordenarUnidades = (siglas: Iterable<string>) =>
  [...new Set(siglas)].sort((a, b) => a.localeCompare(b, 'pt-BR'));

/**
 * Classifica a lista inteira nos três critérios (`classificarCurvaAbc`, a quantidade dentro de cada unidade), monta
 * as linhas na ordem do critério escolhido e o resumo. `lucro` = a sessão tem `vendas.ver_lucro`.
 */
function classificar(produtos: ProdutoBanco[], f: FiltrosCurvaAbc, lucro: boolean): CurvaClassificada {
  const cortes = { corteA: f.corteA, corteB: f.corteB };
  const item = (p: ProdutoBanco, valor: string | null) => ({ chave: p.id, codigo: Number(p.codigo), valor });
  const porChave = (itens: ItemClassificadoCurvaAbc[]) => new Map(itens.map((i) => [i.chave, i]));

  const faturamento = classificarCurvaAbc(
    produtos.map((p) => item(p, p.faturamento)),
    cortes,
  );
  const lucroCurva = lucro
    ? classificarCurvaAbc(
        produtos.map((p) => item(p, p.lucro)),
        cortes,
      )
    : null;
  // A quantidade: uma curva por unidade, na ordem alfabética da unidade.
  const unidades = ordenarUnidades(produtos.map((p) => p.sigla));
  const quantidadePorUnidade = unidades.map((u) =>
    classificarCurvaAbc(
      produtos.filter((p) => p.sigla === u).map((p) => item(p, p.quantidade)),
      cortes,
    ),
  );
  const quantidadeItens = quantidadePorUnidade.flatMap((c) => c.itens);

  const mapaFaturamento = porChave(faturamento.itens);
  const mapaQuantidade = porChave(quantidadeItens);
  const mapaLucro = lucroCurva ? porChave(lucroCurva.itens) : null;
  const porId = new Map(produtos.map((p) => [p.id, p]));

  const ordem =
    f.criterio === 'faturamento'
      ? faturamento.itens
      : f.criterio === 'quantidade'
        ? quantidadeItens
        : lucroCurva!.itens;
  const linhas = ordem.map((c): LinhaCurvaAbc => {
    const p = porId.get(c.chave)!;
    return {
      produtoId: p.id,
      produtoCodigo: Number(p.codigo),
      produtoNome: p.nome,
      unidade: p.sigla,
      posicao: c.posicao,
      quantidade: p.quantidade,
      faturamento: p.faturamento,
      devolvido: p.devolvido,
      lucro: lucro ? p.lucro : null,
      percentual: c.percentual,
      acumulado: c.acumulado,
      classe: c.classe,
      classeFaturamento: mapaFaturamento.get(p.id)?.classe ?? null,
      classeQuantidade: mapaQuantidade.get(p.id)?.classe ?? null,
      classeLucro: mapaLucro?.get(p.id)?.classe ?? null,
    };
  });

  // Os cards: as classes do critério; na quantidade, só as contagens somadas das unidades (sem %).
  const classes: ClasseResumoCurvaAbc[] =
    f.criterio === 'faturamento'
      ? faturamento.classes
      : f.criterio === 'lucro'
        ? lucroCurva!.classes
        : CLASSES_CURVA_ABC.map((classe: ClasseCurvaAbc) => ({
            classe,
            produtos: quantidadePorUnidade.reduce(
              (t, c) => t + c.classes.find((x) => x.classe === classe)!.produtos,
              0,
            ),
            percentual: null,
          }));
  const comLucro = produtos.filter((p) => p.lucro !== null);
  // O Σ lucro pela regra única (o `r_lucro` dos Produtos vendidos): Σ base − Σ custo, o custo arredondado só na soma
  // (somar o lucro já arredondado de cada produto arredondaria o custo uma vez por produto e podia diferir em centavos).
  const somaBase = comLucro.reduce((t, p) => t.plus(dec(p.base_lucro)), dec(0));
  const somaCusto = comLucro.reduce((t, p) => t.plus(dec(p.custo)), dec(0));
  const resumo: ResumoCurvaAbc = {
    produtos: produtos.length,
    faturamento: decTexto(
      produtos.reduce((t, p) => t.plus(dec(p.faturamento)), dec(0)),
      2,
    ),
    devolvido: decTexto(
      produtos.reduce((t, p) => t.plus(dec(p.devolvido)), dec(0)),
      2,
    ),
    lucro: lucro && comLucro.length ? decTexto(somaBase.minus(somaCusto.toDecimalPlaces(2)), 2) : null,
    classes,
    semClasse: f.criterio === 'lucro' ? lucroCurva!.semClasse : 0,
    semCusto: lucro ? produtos.filter((p) => Number(p.itens_sem_custo) > 0).length : null,
    custoZero: lucro ? produtos.filter((p) => Number(p.itens_custo_zero) > 0).length : null,
    lucroNaoPositivo: lucro ? comLucro.filter((p) => !dec(p.lucro).greaterThan(0)).length : null,
    unidades,
  };
  return { linhas, resumo };
}

/** A curva inteira (conferida, lida e classificada): a tela e a exportação usam a mesma. */
async function curvaAbc(
  db: DbEmpresa,
  sessao: Sessao,
  f: FiltrosCurvaAbc,
  limite: number,
): Promise<CurvaClassificada> {
  await conferirFiltros(db, sessao, f);
  return classificar(await produtosVendidos(db, sessao, f, limite), f, !semLucro(sessao));
}

/** O nome do produto filtrado (para o seletor reaberto pelo link). */
async function referencias(db: DbEmpresa, f: FiltrosCurvaAbc): Promise<RespostaCurvaAbc['referencias']> {
  if (!f.produtoId) return { produto: null };
  const { rows } = await db.execute<{ id: string; codigo: number | string; nome: string }>(
    sql`select id, codigo, nome from produtos where id = ${f.produtoId}`,
  );
  const r = rows[0];
  return { produto: r ? { id: r.id, codigo: Number(r.codigo), nome: r.nome } : null };
}

/**
 * A página da tela: a lista inteira classificada (nos três critérios) e cortada na memória, o total de produtos e o
 * resumo (os cards e a `nota`). `limite` = o máximo de produtos vendidos (o teste de integração passa um pequeno).
 */
export async function paginaCurvaAbc(
  db: DbEmpresa,
  sessao: Sessao,
  q: ConsultaCurvaAbc,
  limite: number = LIMITE_PRODUTOS_CURVA_ABC,
): Promise<RespostaCurvaAbc> {
  const { linhas, resumo } = await curvaAbc(db, sessao, q, limite);
  const inicio = (q.pagina - 1) * q.tamanho;
  return {
    itens: linhas.slice(inicio, inicio + q.tamanho),
    total: linhas.length,
    pagina: q.pagina,
    tamanho: q.tamanho,
    criterio: q.criterio,
    corteA: q.corteA,
    corteB: q.corteB,
    resumo,
    referencias: await referencias(db, q),
  };
}

/** Os filtros da exportação com a lista já classificada (o `preparar`). */
type FiltrosCurvaAbcPreparados = FiltrosCurvaAbc & { linhas: LinhaCurvaAbc[] };

/** A linha do cursor: a linha classificada, de volta do parâmetro JSON. */
interface LinhaExportacao {
  linha: LinhaCurvaAbc;
}

const numero = (v: string | null) => (v === null ? null : Number(v));

/** As colunas do arquivo: as da tela, com o lucro e a classe por lucro marcados (`vendas.ver_lucro`). */
function colunas(f: FiltrosCurvaAbc): ColunaVenda<LinhaExportacao>[] {
  const criterio = ROTULOS_CRITERIO_CURVA_ABC[f.criterio];
  return [
    { rotulo: 'Posição', valor: (r) => r.linha.posicao },
    { rotulo: 'Código', valor: (r) => r.linha.produtoCodigo },
    { rotulo: 'Produto', valor: (r) => r.linha.produtoNome, largura: 40 },
    { rotulo: 'Unidade', valor: (r) => r.linha.unidade },
    { rotulo: 'Quantidade', valor: (r) => numero(r.linha.quantidade) },
    { rotulo: 'Faturamento', valor: (r) => numero(r.linha.faturamento) },
    { rotulo: 'Lucro bruto', valor: (r) => numero(r.linha.lucro), lucro: true },
    { rotulo: `% do critério (${criterio})`, valor: (r) => numero(r.linha.percentual) },
    { rotulo: '% acumulado', valor: (r) => numero(r.linha.acumulado) },
    { rotulo: `Classe (${criterio})`, valor: (r) => r.linha.classe },
    { rotulo: 'Classe por faturamento', valor: (r) => r.linha.classeFaturamento },
    { rotulo: 'Classe por quantidade', valor: (r) => r.linha.classeQuantidade },
    { rotulo: 'Classe por lucro', valor: (r) => r.linha.classeLucro, lucro: true },
    // F3-B50A: o devolvido no período (a quantidade, o faturamento e o lucro acima já saem líquidos dele).
    { rotulo: 'Devolvido', valor: (r) => numero(r.linha.devolvido) },
  ];
}

/**
 * Provedor da exportação (`GET /relatorios/curva-abc/exportar`, decisão 177): a lista inteira na ordem da tela. O
 * `preparar` confere o acesso e classifica (no pedido e de novo na execução da tarefa); a consulta só devolve as
 * linhas classificadas num parâmetro JSON, na mesma ordem (o cursor lê nela). As colunas de lucro saem sem
 * `vendas.ver_lucro` (`semColunasLucro`, decisão 243).
 */
export function provedorCurvaAbc(): ProvedorRelatorio<
  FiltrosCurvaAbcPreparados,
  LinhaExportacao,
  FiltrosCurvaAbc
> {
  return {
    chave: RELATORIO_CURVA_ABC,
    nomeArquivo: 'Relatorio_Curva_ABC',
    permissao: 'relatorios.curva_abc',
    entidade: 'itens_venda',
    localizacao: LOCALIZACAO_CURVA_ABC,
    filtros: filtrosCurvaAbcSchema,
    preparar: async (db, sessao, f) => {
      const { linhas } = await curvaAbc(db, sessao, f, LIMITE_PRODUTOS_CURVA_ABC);
      return { ...f, linhas };
    },
    colunas: (sessao, f) => semColunasLucro(colunas(f), sessao),
    consulta: (_sessao, f) => sql`
      select e.linha
        from jsonb_array_elements(${JSON.stringify(f.linhas)}::jsonb) with ordinality as e(linha, n)
       order by e.n`,
    contar: async (_db, _sessao, f) => f.linhas.length,
  };
}
