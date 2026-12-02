/**
 * Relatório **Sangria/Reforço** (ERP 16.8; MD 3.12.2; PR "Relatórios do dia a dia", REL-B5; README da API › decisão
 * 247): as sangrias e os reforços de várias lojas no período numa lista só, com quem retirou ou entregou, o malote
 * (Inf. adicionais), os cancelados e as somas de cada grupo.
 *
 * - **Os tipos (REL-Q4 ★(A), padrão até a confirmação do dono, D149):** Sangria = `sangria` + `sangria_fechamento` (a
 *   do fechamento também sai da gaveta); Reforço = `reforco` + `abertura` (o fundo de troco entra na gaveta), os mesmos
 *   das telas Reforços e Sangrias (15.2, 15.3, `TIPOS_MOVIMENTO_REFORCO`/`SANGRIA`). O `estorno_venda` e a
 *   `devolucao_troca` não são sangria nem reforço e ficam fora.
 * - **A data** é o dia operacional **da sessão** (D7; os movimentos não têm o próprio), como nas telas 15.2/15.3: a
 *   sangria do fechamento das 02:30 conta no dia em que a sessão abriu.
 * - **As lojas** pelas regras comuns (`condicoesLojas`: as permitidas, a de treino fora por padrão, 403 fora delas, 422
 *   inexistente; o caixa só com uma loja).
 * - **Os quadros** (`resumo`): Sangrias e Reforços **não cancelados** e os Cancelados (dos dois grupos), quantidade e
 *   Σ valor, com todos os filtros **menos a situação** (escolher "Somente cancelados" muda a lista, não os quadros). As
 *   somas dos não cancelados batem com os `totais` das `GET /movimentos-caixa/sangrias|reforcos` das mesmas lojas e
 *   período.
 * - A linha e a sessão apagadas logicamente (`excluido_em`) não contam (defensiva: hoje nenhum caminho apaga).
 *
 * Uma consulta (`sqlSangriaReforco`, a ordem estável) serve à exportação (o provedor da rota comum) e à tela, que lê a
 * página, o total e o resumo. Só leitura.
 */
import {
  GRUPO_SUBTIPO_SANGRIA_REFORCO,
  RELATORIO_SANGRIA_REFORCO,
  ROTULOS_TIPO_MOVIMENTO_CAIXA,
  SUBTIPOS_SANGRIA_REFORCO,
  TIPOS_MOVIMENTO_REFORCO,
  TIPOS_MOVIMENTO_SANGRIA,
  filtrosSangriaReforcoSchema,
  type ConsultaSangriaReforco,
  type FiltrosSangriaReforco,
  type LinhaSangriaReforco,
  type RespostaSangriaReforco,
  type SubtipoSangriaReforco,
} from '@genesis/shared';
import { sql, type SQL } from 'drizzle-orm';
import type { SessaoErp } from '../auth/auth.service.js';
import { naHoraDoFuso, type ColunaExportacao } from '../comum/exportacao.js';
import type { ProvedorRelatorio } from '../tarefas/exportar-relatorio.js';
import type { DbEmpresa } from '../tenancy/tenancy.js';
import { intervaloDia } from '../vendas/consultas.js';
import { condicoesLojas, garantirCaixaComUmaLoja, garantirLojasExistem } from './comum-vendas.js';

/** Localização da auditoria da exportação. */
export const LOCALIZACAO_SANGRIA_REFORCO_RELATORIO = 'Relatórios › Sangria/Reforço';

type Sessao = Pick<SessaoErp, 'lojas'>;

const lista = (valores: readonly string[]) =>
  sql.join(
    valores.map((v) => sql`${v}`),
    sql`, `,
  );

/** Os tipos de `movimentos_caixa` de cada grupo do filtro "Tipo". */
const TIPOS: Record<FiltrosSangriaReforco['tipo'], readonly SubtipoSangriaReforco[]> = {
  todos: SUBTIPOS_SANGRIA_REFORCO,
  sangria: TIPOS_MOVIMENTO_SANGRIA,
  reforco: TIPOS_MOVIMENTO_REFORCO,
};

/**
 * Confere as lojas (entre as permitidas, 403; existentes, 422) e o caixa com uma loja só (422). Roda no pedido e de novo
 * na execução da tarefa (o `preparar` do provedor), com o acesso de agora.
 */
export async function prepararSangriaReforco<F extends FiltrosSangriaReforco>(
  db: DbEmpresa,
  sessao: Sessao,
  f: F,
): Promise<F> {
  condicoesLojas(sessao, f);
  garantirCaixaComUmaLoja(f);
  await garantirLojasExistem(db, f.lojaIds);
  return f;
}

/** O `from` do relatório: o das telas 15.2/15.3 (a sessão dá o dia operacional), com os usuários. */
const DE = sql`from movimentos_caixa m join lojas l on l.id = m.loja_id
  join sessoes_caixa s on s.id = m.sessao_caixa_id
  left join usuarios u on u.id = m.operador_id
  left join usuarios ur on ur.id = m.quem_retira_usuario_id`;

/**
 * As condições sem a situação (as do resumo): os tipos do relatório (o do filtro e o subtipo), o período pelo dia
 * operacional da sessão, as lojas, o caixa e o operador.
 */
function condicoesSemSituacao(sessao: Sessao, f: FiltrosSangriaReforco): SQL[] {
  const tipos = f.subtipo ? [f.subtipo] : TIPOS[f.tipo];
  const c: SQL[] = [
    sql`m.tipo in (${lista(tipos)})`,
    sql`m.excluido_em is null`,
    sql`s.excluido_em is null`,
    ...intervaloDia(sql`s.dia_operacional`, f.dataInicial, f.dataFinal),
  ];
  c.push(...condicoesLojas(sessao, f));
  if (f.numeroCaixa !== undefined) c.push(sql`m.numero_caixa = ${f.numeroCaixa}`);
  if (f.operadorId) c.push(sql`m.operador_id = ${f.operadorId}`);
  return c;
}

/** As condições da lista: as do resumo e a situação escolhida. */
function condicoes(sessao: Sessao, f: FiltrosSangriaReforco): SQL[] {
  const c = condicoesSemSituacao(sessao, f);
  if (f.situacao === 'ativos') c.push(sql`not m.cancelado`);
  else if (f.situacao === 'cancelados') c.push(sql`m.cancelado`);
  return c;
}

type Pagina = { limite: number; deslocamento: number } | null;

/** Os movimentos com os filtros, pelo dia operacional, pela hora e pelo id (a ordem estável do cursor). */
export function sqlSangriaReforco(sessao: Sessao, f: FiltrosSangriaReforco, pagina: Pagina = null): SQL {
  return sql`
    select m.id, m.tipo, l.id as loja_id, l.codigo as loja_codigo, l.nome as loja_nome, l.treino,
           l.fuso_horario as loja_fuso, m.numero_caixa, u.nome as operador_nome,
           coalesce(ur.nome, m.quem_retira_nome) as quem_retira, m.observacao, m.inf_adicionais,
           s.dia_operacional::text as dia,
           to_char(m.ocorrido_em at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as ocorrido_em,
           m.cancelado,
           to_char(m.cancelado_em at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as cancelado_em,
           m.motivo_cancelamento, m.valor::text as valor
      ${DE}
     where ${sql.join(condicoes(sessao, f), sql` and `)}
     order by s.dia_operacional, m.ocorrido_em, m.id
     ${pagina ? sql`limit ${pagina.limite} offset ${pagina.deslocamento}` : sql``}`;
}

/** Os quadros (o relatório inteiro, sem a situação) e o total da lista (com ela), numa ida só. */
function sqlResumo(sessao: Sessao, f: FiltrosSangriaReforco): SQL {
  const sangria = sql`m.tipo in (${lista(TIPOS_MOVIMENTO_SANGRIA)})`;
  const reforco = sql`m.tipo in (${lista(TIPOS_MOVIMENTO_REFORCO)})`;
  const soma = (filtro: SQL) => sql`coalesce(sum(m.valor) filter (where ${filtro}), 0)::numeric(15, 2)::text`;
  const conta = (filtro: SQL) => sql`count(*) filter (where ${filtro})::int`;
  const naSituacao =
    f.situacao === 'ativos'
      ? sql`not m.cancelado`
      : f.situacao === 'cancelados'
        ? sql`m.cancelado`
        : sql`true`;
  return sql`
    select ${conta(naSituacao)} as total,
           ${conta(sql`${sangria} and not m.cancelado`)} as sangrias_n,
           ${soma(sql`${sangria} and not m.cancelado`)} as sangrias_valor,
           ${conta(sql`${reforco} and not m.cancelado`)} as reforcos_n,
           ${soma(sql`${reforco} and not m.cancelado`)} as reforcos_valor,
           ${conta(sql`m.cancelado`)} as cancelados_n,
           ${soma(sql`m.cancelado`)} as cancelados_valor
      ${DE}
     where ${sql.join(condicoesSemSituacao(sessao, f), sql` and `)}`;
}

interface LinhaBanco {
  id: string;
  tipo: SubtipoSangriaReforco;
  loja_id: string;
  loja_codigo: number;
  loja_nome: string;
  treino: boolean;
  loja_fuso: string;
  numero_caixa: number;
  operador_nome: string | null;
  quem_retira: string | null;
  observacao: string | null;
  inf_adicionais: string | null;
  dia: string;
  ocorrido_em: string;
  cancelado: boolean;
  cancelado_em: string | null;
  motivo_cancelamento: string | null;
  valor: string;
  [k: string]: unknown;
}

const linha = (r: LinhaBanco): LinhaSangriaReforco => ({
  id: r.id,
  grupo: GRUPO_SUBTIPO_SANGRIA_REFORCO[r.tipo],
  tipo: r.tipo,
  lojaId: r.loja_id,
  lojaCodigo: Number(r.loja_codigo),
  lojaNome: r.loja_nome,
  lojaTreino: r.treino,
  lojaFuso: r.loja_fuso,
  numeroCaixa: Number(r.numero_caixa),
  operadorNome: r.operador_nome,
  quemRetira: r.quem_retira,
  observacao: r.observacao,
  infAdicionais: r.inf_adicionais,
  diaOperacional: r.dia,
  ocorridoEm: r.ocorrido_em,
  cancelado: r.cancelado,
  canceladoEm: r.cancelado ? r.cancelado_em : null,
  motivoCancelamento: r.cancelado ? r.motivo_cancelamento : null,
  valor: r.valor,
});

/** A página da tela, o total de movimentos (com a situação) e os quadros do relatório inteiro (sem ela). */
export async function paginaSangriaReforco(
  db: DbEmpresa,
  sessao: Sessao,
  q: ConsultaSangriaReforco,
): Promise<RespostaSangriaReforco> {
  const f = await prepararSangriaReforco(db, sessao, q);
  const pagina = { limite: q.tamanho, deslocamento: (q.pagina - 1) * q.tamanho };
  // Em sequência: a consulta tem uma conexão só, e o `pg` deixa de aceitar consultas paralelas no mesmo cliente.
  const { rows } = await db.execute<LinhaBanco>(sqlSangriaReforco(sessao, f, pagina));
  const { rows: resumo } = await db.execute<Record<string, string | number>>(sqlResumo(sessao, f));
  const r = resumo[0]!;
  return {
    itens: rows.map(linha),
    total: Number(r.total),
    pagina: q.pagina,
    tamanho: q.tamanho,
    resumo: {
      sangrias: { quantidade: Number(r.sangrias_n), valor: r.sangrias_valor as string },
      reforcos: { quantidade: Number(r.reforcos_n), valor: r.reforcos_valor as string },
      cancelados: { quantidade: Number(r.cancelados_n), valor: r.cancelados_valor as string },
    },
  };
}

const naLoja = (v: string | null, fuso: string) => (v ? naHoraDoFuso(new Date(v), fuso) : null);

/**
 * As colunas do arquivo, na ordem da 16.8, mais o grupo (Sangria ou Reforço, para a planilha somar cada um), o dia
 * operacional e o motivo do cancelamento. O Tipo é o rótulo do movimento (Abertura, Reforço, Sangria, Sangria de
 * fechamento).
 */
export const COLUNAS_SANGRIA_REFORCO: readonly ColunaExportacao<LinhaBanco>[] = [
  {
    rotulo: 'Sangria/Reforço',
    valor: (r) => (GRUPO_SUBTIPO_SANGRIA_REFORCO[r.tipo] === 'sangria' ? 'Sangria' : 'Reforço'),
  },
  { rotulo: 'Tipo', valor: (r) => ROTULOS_TIPO_MOVIMENTO_CAIXA[r.tipo] ?? r.tipo, largura: 20 },
  { rotulo: 'Operador', valor: (r) => r.operador_nome },
  { rotulo: 'Quem retira/entregou', valor: (r) => r.quem_retira, largura: 20 },
  { rotulo: 'Loja', valor: (r) => `${r.loja_codigo} - ${r.loja_nome}`, largura: 24 },
  { rotulo: 'Observação', valor: (r) => r.observacao, largura: 30 },
  { rotulo: 'Inf. adicionais', valor: (r) => r.inf_adicionais, largura: 24 },
  { rotulo: 'Caixa', valor: (r) => Number(r.numero_caixa) },
  { rotulo: 'Dia operacional', valor: (r) => r.dia },
  { rotulo: 'Data/Hora', valor: (r) => naLoja(r.ocorrido_em, r.loja_fuso) },
  { rotulo: 'Cancelado', valor: (r) => (r.cancelado ? 'Sim' : 'Não') },
  {
    rotulo: 'Data do cancelamento',
    valor: (r) => (r.cancelado ? naLoja(r.cancelado_em, r.loja_fuso) : null),
  },
  {
    rotulo: 'Motivo do cancelamento',
    valor: (r) => (r.cancelado ? r.motivo_cancelamento : null),
    largura: 30,
  },
  { rotulo: 'Valor', valor: (r) => Number(r.valor) },
];

/**
 * Provedor da exportação (`GET /relatorios/sangria-reforco/exportar`, decisão 177): os movimentos com os filtros (a
 * situação inclusa), na ordem da tela, e as lojas e o caixa conferidos de novo na execução da tarefa (`preparar`).
 */
export function provedorSangriaReforco(): ProvedorRelatorio<
  FiltrosSangriaReforco,
  LinhaBanco,
  FiltrosSangriaReforco
> {
  return {
    chave: RELATORIO_SANGRIA_REFORCO,
    nomeArquivo: 'Relatorio_Sangria_Reforco',
    permissao: 'relatorios.sangria_reforco',
    entidade: 'movimentos_caixa',
    localizacao: LOCALIZACAO_SANGRIA_REFORCO_RELATORIO,
    filtros: filtrosSangriaReforcoSchema,
    preparar: (db, sessao, f) => prepararSangriaReforco(db, sessao, f),
    colunas: () => [...COLUNAS_SANGRIA_REFORCO],
    consulta: (sessao, f) => sqlSangriaReforco(sessao, f),
    contar: async (db, sessao, f) => {
      const { rows } = await db.execute<{ n: number }>(
        sql`select count(*)::int as n ${DE} where ${sql.join(condicoes(sessao, f), sql` and `)}`,
      );
      return Number(rows[0]!.n);
    },
  };
}
