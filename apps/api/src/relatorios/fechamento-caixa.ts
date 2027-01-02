/**
 * Relatório **Fechamento de caixa** (ERP 16.7; MD 3.12.4; PR "Relatórios do dia a dia", REL-B4; README da API ›
 * decisão 246): os fechamentos e as trocas de turno de várias lojas no período, com o valor calculado pelo caixa, o
 * digitado pelo operador, a diferença (digitado − calculado), a diferença entre as formas, a conferência do gerente
 * (F3-B9) e os totais do relatório inteiro.
 *
 * - **Só as sessões com o fechamento do caixa** (`fechamentos_caixa`), pelo dia operacional **da sessão** (a mesma data
 *   da tela de Fechamentos, 14.9). As abertas e as fechadas pela nuvem sem o `caixa.fechado` não têm o que mostrar:
 *   são contadas à parte (`sessoesSemFechamento`, para a nota), com as mesmas lojas, caixa e operador.
 * - As peças da consulta são as da tela de Fechamentos (`DE_SESSOES_CAIXA`, extraído do controller sem mudar a resposta
 *   da `GET /sessoes-caixa`); as lojas pelas regras comuns (`condicoesLojas`: as permitidas, a de treino fora por padrão,
 *   403 fora delas, 422 inexistente; o caixa só com uma loja).
 * - **Totais:** Σ calculado, Σ digitado, **Σ |diferença| das sessões** (a linha de totais sob a coluna Diferença),
 *   **Σ |diferença| de cada forma** (as formas não se compensam, F3-B9: −5 no dinheiro e +5 no PIX somam 10) e o
 *   **saldo líquido** Σ diferença (a falta e a sobra se compensam).
 * - **Fechamento cego (O3; padrão até a confirmação do dono, D154):** o esperado (o calculado) e tudo que o revela (a
 *   diferença, a diferença entre formas e o valor conferido, que com a situação "Conferida" contaria o calculado)
 *   exigem, além de `relatorios.fechamento_caixa`, a `fechamentos_caixa.ver` (a de quem vê o esperado hoje, na tela de
 *   Fechamentos). Sem ela, esses campos saem nulos **já do SQL** (na tela e nos totais), as colunas saem do arquivo e
 *   ordenar por eles é 403. O digitado e a situação continuam: são o que o operador contou e o estado da conferência.
 *
 * - **O recebimento de crediário em dinheiro (F4-B25b; decisão 338):** a coluna com o termo que entra no calculado da
 *   gaveta (PDV 20.4; os recebimentos da sessão menos os cancelados nela, `recebimentosCrediarioDinheiro`), e o total.
 *   Compõe o esperado, então segue o fechamento cego como ele (nulo sem `fechamentos_caixa.ver`).
 *
 * Uma consulta (`sqlFechamentoCaixa`, a ordem estável) serve à exportação (o provedor da rota comum) e à tela, que lê a
 * página, o total, os totais e as sessões sem fechamento. Só leitura.
 */
import {
  ORDENACOES_FECHAMENTO_CAIXA_CEGO,
  RELATORIO_FECHAMENTO_CAIXA,
  ROTULOS_SITUACAO_FECHAMENTO_CAIXA,
  filtrosFechamentoCaixaSchema,
  type ConsultaFechamentoCaixa,
  type FiltrosFechamentoCaixa,
  type LinhaFechamentoCaixa,
  type RespostaFechamentoCaixa,
  type SituacaoFechamentoCaixa,
} from '@genesis/shared';
import { sql, type SQL } from 'drizzle-orm';
import type { SessaoErp } from '../auth/auth.service.js';
import { erroCampo } from '../comum/cadastro.js';
import { ErroApi } from '../comum/erros.js';
import { naHoraDoFuso, type ColunaExportacao } from '../comum/exportacao.js';
import type { ProvedorRelatorio } from '../tarefas/exportar-relatorio.js';
import type { DbEmpresa } from '../tenancy/tenancy.js';
import { intervaloDia } from '../vendas/consultas.js';
import { DE_SESSOES_CAIXA, recebimentosCrediarioDinheiro } from '../vendas/sessoes-caixa-comum.js';
import { condicoesLojas, garantirCaixaComUmaLoja, garantirLojasExistem } from './comum-vendas.js';

/** Localização da auditoria da exportação. */
export const LOCALIZACAO_FECHAMENTO_CAIXA_RELATORIO = 'Relatórios › Fechamento de caixa';

type Sessao = Pick<SessaoErp, 'lojas' | 'permissoes'>;

/** Sem `fechamentos_caixa.ver`: o esperado do fechamento cego (O3) e o que o revela saem nulos (e ordenar por eles é 403). */
export const semEsperado = (sessao: Pick<SessaoErp, 'permissoes'>): boolean =>
  !sessao.permissoes.has('fechamentos_caixa.ver');

const MENSAGEM_CEGO = 'Ordenar pelo valor calculado ou pela diferença exige "Fechamento de caixa: ver".';

/**
 * Confere a ordenação pelo esperado (`fechamentos_caixa.ver`, 403), as lojas (entre as permitidas, 403; existentes,
 * 422) e o caixa com uma loja só (422). Roda no pedido e de novo na execução da tarefa (o `preparar` do provedor), com
 * o acesso de agora.
 */
export async function prepararFechamentoCaixa<F extends FiltrosFechamentoCaixa>(
  db: DbEmpresa,
  sessao: Sessao,
  f: F,
): Promise<F> {
  const campo = f.ordenar?.split(':')[0];
  if (campo && ORDENACOES_FECHAMENTO_CAIXA_CEGO.includes(campo) && semEsperado(sessao))
    throw new ErroApi('SEM_PERMISSAO', MENSAGEM_CEGO, { campos: { ordenar: [MENSAGEM_CEGO] } });
  condicoesLojas(sessao, f);
  garantirCaixaComUmaLoja(f);
  await garantirLojasExistem(db, f.lojaIds);
  return f;
}

/**
 * As condições da sessão (aliases do `DE_SESSOES_CAIXA`) sem a do fechamento: o período pelo dia operacional da
 * sessão, as lojas, o caixa e o operador. Servem aos fechamentos e às sessões sem fechamento.
 */
function condicoesSessao(sessao: Sessao, f: FiltrosFechamentoCaixa): SQL[] {
  const c: SQL[] = [
    sql`s.excluido_em is null`,
    ...intervaloDia(sql`s.dia_operacional`, f.dataInicial, f.dataFinal),
  ];
  c.push(...condicoesLojas(sessao, f));
  if (f.numeroCaixa !== undefined) c.push(sql`s.numero_caixa = ${f.numeroCaixa}`);
  if (f.operadorId) c.push(sql`s.operador_id = ${f.operadorId}`);
  return c;
}

/** As condições dos fechamentos: as da sessão, com o fechamento do caixa e a situação escolhida. */
function condicoes(sessao: Sessao, f: FiltrosFechamentoCaixa): SQL[] {
  const c = [...condicoesSessao(sessao, f), sql`f.id is not null`];
  if (f.situacao === 'fechada') c.push(sql`cc.id is null`);
  else if (f.situacao) c.push(sql`cc.situacao = ${f.situacao}`);
  return c;
}

/**
 * O `from` do relatório: o da tela de Fechamentos, mais quem fechou (`ua`), a soma da diferença **absoluta** das
 * formas do fechamento (`ff`) e o recebimento de crediário em dinheiro da sessão (`rc`, F4-B25b).
 */
const DE = sql`${DE_SESSOES_CAIXA}
  left join usuarios ua on ua.id = f.usuario_anterior_id
  left join lateral (
    select sum(abs(x.diferenca)) as formas
      from fechamentos_caixa_formas x where x.fechamento_id = f.id and x.excluido_em is null) ff on true
  left join lateral (select ${recebimentosCrediarioDinheiro(sql`s.id`)} as dinheiro) rc on true`;

/** Colunas da ordenação; o desempate é sempre o dia, a hora do fechamento e a sessão. */
const ORDEM: Record<string, SQL> = {
  data: sql`s.dia_operacional`,
  loja: sql`(l.codigo * 1000 + s.numero_caixa)`,
  operador: sql`lower(fn_unaccent(coalesce(u.nome, '')))`,
  calculado: sql`f.total_calculado`,
  digitado: sql`f.total_digitado`,
  diferenca: sql`abs(f.diferenca)`,
};

function ordenacao(f: FiltrosFechamentoCaixa, sessao: Sessao): SQL {
  const [campo, direcao] = (f.ordenar ?? 'data:asc').split(':') as [string, 'asc' | 'desc'];
  const coluna = ORDEM[campo];
  if (!coluna) throw erroCampo('ordenar', `Use um de: ${Object.keys(ORDEM).join(', ')}`);
  // Defensiva: a tela e a tarefa passam antes pelo `prepararFechamentoCaixa`, que já recusa.
  if (ORDENACOES_FECHAMENTO_CAIXA_CEGO.includes(campo) && semEsperado(sessao))
    throw ErroApi.semPermissao(MENSAGEM_CEGO);
  const d = sql.raw(direcao === 'desc' ? 'desc' : 'asc');
  return campo === 'data'
    ? sql`s.dia_operacional ${d}, f.ocorrido_em ${d}, s.id`
    : sql`${coluna} ${d} nulls last, s.dia_operacional, f.ocorrido_em, s.id`;
}

type Pagina = { limite: number; deslocamento: number } | null;

/**
 * Os fechamentos com os filtros, na ordem pedida. Sem `fechamentos_caixa.ver`, o calculado, as diferenças e o
 * conferido não saem do banco (`null`).
 */
export function sqlFechamentoCaixa(sessao: Sessao, f: FiltrosFechamentoCaixa, pagina: Pagina = null): SQL {
  const cego = semEsperado(sessao);
  const nulo = sql`null::text`;
  return sql`
    select s.id as sessao_id, f.id as fechamento_id, l.id as loja_id, l.codigo as loja_codigo, l.nome as loja_nome,
           l.treino, l.fuso_horario as loja_fuso, s.numero_caixa, u.nome as operador_nome, ua.nome as fechado_por_nome,
           s.dia_operacional::text as dia,
           to_char(f.ocorrido_em at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as fechado_em,
           f.tipo, f.zera_caixa, f.total_digitado::text as digitado,
           ${cego ? nulo : sql`f.total_calculado::text`} as calculado,
           ${cego ? nulo : sql`f.diferenca::text`} as diferenca,
           ${cego ? nulo : sql`(case when ff.formas > abs(f.diferenca) then ff.formas end)::numeric(15, 2)::text`} as diferenca_formas,
           ${cego ? nulo : sql`rc.dinheiro::text`} as crediario_dinheiro,
           coalesce(cc.situacao, 'fechada') as situacao,
           ${cego ? nulo : sql`(case when cc.id is not null then coalesce(cf.conferido, 0) end)::numeric(15, 2)::text`} as conferido
      ${DE}
     where ${sql.join(condicoes(sessao, f), sql` and `)}
     order by ${ordenacao(f, sessao)}
     ${pagina ? sql`limit ${pagina.limite} offset ${pagina.deslocamento}` : sql``}`;
}

/** Os totais do relatório inteiro (não da página), pelas mesmas condições; sem o esperado, nulos os que o leem. */
function sqlResumo(sessao: Sessao, f: FiltrosFechamentoCaixa): SQL {
  const cego = semEsperado(sessao);
  const soma = (expr: SQL) => (cego ? sql`null::text` : sql`coalesce(sum(${expr}), 0)::numeric(15, 2)::text`);
  return sql`
    select count(*)::int as sessoes,
           coalesce(sum(f.total_digitado), 0)::numeric(15, 2)::text as digitado,
           ${soma(sql`f.total_calculado`)} as calculado,
           ${soma(sql`abs(f.diferenca)`)} as diferenca_absoluta,
           ${soma(sql`ff.formas`)} as diferenca_formas,
           ${soma(sql`f.diferenca`)} as saldo,
           ${soma(sql`rc.dinheiro`)} as crediario_dinheiro
      ${DE}
     where ${sql.join(condicoes(sessao, f), sql` and `)}`;
}

/** As sessões do período sem o fechamento do caixa (abertas ou fechadas pela nuvem sem o `caixa.fechado`). */
function sqlSemFechamento(sessao: Sessao, f: FiltrosFechamentoCaixa): SQL {
  return sql`
    select count(*)::int as n
      from sessoes_caixa s join lojas l on l.id = s.loja_id
      left join fechamentos_caixa f on f.sessao_caixa_id = s.id and f.excluido_em is null
     where ${sql.join([...condicoesSessao(sessao, f), sql`f.id is null`], sql` and `)}`;
}

interface LinhaBanco {
  sessao_id: string;
  fechamento_id: string;
  loja_id: string;
  loja_codigo: number;
  loja_nome: string;
  treino: boolean;
  loja_fuso: string;
  numero_caixa: number;
  operador_nome: string | null;
  fechado_por_nome: string | null;
  dia: string;
  fechado_em: string;
  tipo: 'fechamento' | 'troca_turno';
  zera_caixa: boolean;
  digitado: string;
  calculado: string | null;
  diferenca: string | null;
  diferenca_formas: string | null;
  crediario_dinheiro: string | null;
  situacao: SituacaoFechamentoCaixa;
  conferido: string | null;
  [k: string]: unknown;
}

const linha = (r: LinhaBanco): LinhaFechamentoCaixa => ({
  sessaoId: r.sessao_id,
  fechamentoId: r.fechamento_id,
  lojaId: r.loja_id,
  lojaCodigo: Number(r.loja_codigo),
  lojaNome: r.loja_nome,
  lojaTreino: r.treino,
  lojaFuso: r.loja_fuso,
  numeroCaixa: Number(r.numero_caixa),
  operadorNome: r.operador_nome,
  fechadoPorNome: r.fechado_por_nome,
  diaOperacional: r.dia,
  fechadoEm: r.fechado_em,
  tipo: r.tipo,
  zeraCaixa: r.zera_caixa,
  valorCalculado: r.calculado,
  valorDigitado: r.digitado,
  diferenca: r.diferenca,
  diferencaFormas: r.diferenca_formas,
  recebimentosCrediarioDinheiro: r.crediario_dinheiro,
  situacao: r.situacao,
  valorConferido: r.conferido,
});

/** A página da tela, o total de fechamentos, os totais do relatório inteiro e as sessões sem fechamento. */
export async function paginaFechamentoCaixa(
  db: DbEmpresa,
  sessao: Sessao,
  q: ConsultaFechamentoCaixa,
): Promise<RespostaFechamentoCaixa> {
  const f = await prepararFechamentoCaixa(db, sessao, q);
  const pagina = { limite: q.tamanho, deslocamento: (q.pagina - 1) * q.tamanho };
  // Em sequência: a consulta tem uma conexão só, e o `pg` deixa de aceitar consultas paralelas no mesmo cliente.
  const { rows } = await db.execute<LinhaBanco>(sqlFechamentoCaixa(sessao, f, pagina));
  const { rows: resumo } = await db.execute<Record<string, string | number | null>>(sqlResumo(sessao, f));
  const { rows: sem } = await db.execute<{ n: number }>(sqlSemFechamento(sessao, f));
  const r = resumo[0]!;
  return {
    itens: rows.map(linha),
    total: Number(r.sessoes),
    pagina: q.pagina,
    tamanho: q.tamanho,
    resumo: {
      sessoes: Number(r.sessoes),
      calculado: r.calculado as string | null,
      digitado: r.digitado as string,
      diferencaAbsoluta: r.diferenca_absoluta as string | null,
      diferencaFormas: r.diferenca_formas as string | null,
      saldo: r.saldo as string | null,
      recebimentosCrediarioDinheiro: r.crediario_dinheiro as string | null,
    },
    sessoesSemFechamento: Number(sem[0]!.n),
    verEsperado: !semEsperado(sessao),
  };
}

const numero = (v: unknown) => (v === null || v === undefined ? null : Number(v));

/** Coluna do arquivo; `esperado: true` marca as que leem o calculado (saem sem `fechamentos_caixa.ver`). */
type ColunaFechamento = ColunaExportacao<LinhaBanco> & { esperado?: boolean };

const COLUNAS: readonly ColunaFechamento[] = [
  { rotulo: 'Loja', valor: (r) => `${r.loja_codigo} - ${r.loja_nome}`, largura: 24 },
  { rotulo: 'Caixa', valor: (r) => Number(r.numero_caixa) },
  { rotulo: 'Operador', valor: (r) => r.operador_nome },
  { rotulo: 'Fechado por', valor: (r) => r.fechado_por_nome },
  { rotulo: 'Dia operacional', valor: (r) => r.dia },
  { rotulo: 'Fechado em', valor: (r) => naHoraDoFuso(new Date(r.fechado_em), r.loja_fuso) },
  { rotulo: 'Zera caixa', valor: (r) => (r.zera_caixa ? 'Sim' : 'Não') },
  { rotulo: 'Valor calculado', valor: (r) => numero(r.calculado), esperado: true },
  { rotulo: 'Valor digitado', valor: (r) => numero(r.digitado) },
  // No arquivo com o sinal (digitado − calculado: negativo é falta), para a conta da planilha somar o saldo.
  {
    rotulo: 'Diferença (digitado − calculado)',
    valor: (r) => numero(r.diferenca),
    esperado: true,
    largura: 18,
  },
  { rotulo: 'Diferença entre formas', valor: (r) => numero(r.diferenca_formas), esperado: true },
  // F4-B25b: o termo do crediário recebido em dinheiro no calculado da gaveta (sem o cancelado).
  {
    rotulo: 'Crediário recebido em dinheiro',
    valor: (r) => numero(r.crediario_dinheiro),
    esperado: true,
    largura: 16,
  },
  { rotulo: 'Conferência', valor: (r) => ROTULOS_SITUACAO_FECHAMENTO_CAIXA[r.situacao] ?? r.situacao },
  { rotulo: 'Valor conferido', valor: (r) => numero(r.conferido), esperado: true },
];

/** As colunas do arquivo: as que leem o esperado saem sem `fechamentos_caixa.ver` (o mesmo corte da tela). */
export function colunasFechamentoCaixa(
  sessao: Pick<SessaoErp, 'permissoes'>,
): ColunaExportacao<LinhaBanco>[] {
  const cego = semEsperado(sessao);
  return COLUNAS.filter((c) => !(cego && c.esperado)).map(({ esperado: _esperado, ...coluna }) => coluna);
}

/**
 * Provedor da exportação (`GET /relatorios/fechamento-caixa/exportar`, decisão 177): os fechamentos com os filtros,
 * sem as colunas do esperado para quem não tem `fechamentos_caixa.ver`, e as lojas, o caixa e a ordenação conferidos
 * de novo na execução da tarefa (`preparar`).
 */
export function provedorFechamentoCaixa(): ProvedorRelatorio<
  FiltrosFechamentoCaixa,
  LinhaBanco,
  FiltrosFechamentoCaixa
> {
  return {
    chave: RELATORIO_FECHAMENTO_CAIXA,
    nomeArquivo: 'Relatorio_Fechamento_Caixa',
    permissao: 'relatorios.fechamento_caixa',
    entidade: 'fechamentos_caixa',
    localizacao: LOCALIZACAO_FECHAMENTO_CAIXA_RELATORIO,
    filtros: filtrosFechamentoCaixaSchema,
    preparar: (db, sessao, f) => prepararFechamentoCaixa(db, sessao, f),
    colunas: (sessao) => colunasFechamentoCaixa(sessao),
    consulta: (sessao, f) => sqlFechamentoCaixa(sessao, f),
    contar: async (db, sessao, f) => {
      const { rows } = await db.execute<{ n: number }>(
        sql`select count(*)::int as n ${DE} where ${sql.join(condicoes(sessao, f), sql` and `)}`,
      );
      return Number(rows[0]!.n);
    },
  };
}
