/**
 * Consulta da **tela de Auditoria** e a exportação dela (ERP 17.3; MD 3.1.7; PR "Relatórios do dia a dia", REL-B9;
 * README da API › decisão 251). Uma consulta só (`sqlAuditoria`) serve à `GET /auditoria` (a tela e o `Historico` dos
 * formulários) e ao provedor da exportação (`GET /relatorios/auditoria/exportar`), com o escopo da sessão **na SQL**:
 *
 * - **Lojas:** as linhas das lojas permitidas e as sem loja (os cadastros da empresa), ERP 2.1;
 * - **Usuários:** as linhas de usuário, login e sessão do ERP só com o usuário da linha visível (decisões 92 e 207,
 *   `usuarioDaLinhaVisivel`);
 * - **Período:** sem `de` e sem registro, a partir de hoje (o fuso de Brasília, `FUSO_AUDITORIA`); o que vier, até 92
 *   dias (`erroPeriodoAuditoria`, conferido no `prepararAuditoria`, que roda no pedido e de novo na tarefa);
 * - **Registro pelo código** (`registro_codigo` + `entidade`): trocado pelos ids no `prepararAuditoria`
 *   (`CODIGO_POR_ENTIDADE`, um mapa fechado; o código que não existe dá a lista vazia, não erro). Com o registro (o
 *   id ou o código), `vendas` e `venda` (a trilha do caixa) valem uma pela outra (`entidadesDoRegistroAuditoria`);
 * - **Liberado por:** o nome de quem liberou (`autorizado_por_id` → `usuarios.nome`).
 *
 * O `antes`/`depois` só sai na tela, redigido para quem consulta (`redigirParaVisao`: salário, custo, linhas de outras
 * lojas); **a exportação não leva o `antes`/`depois`** (a descrição sai como na tela). Só leitura.
 */
import {
  ehEntidadeVendaAuditoria,
  ENTIDADES_CODIGO_AUDITORIA,
  entidadesDoRegistroAuditoria,
  erroPeriodoAuditoria,
  filtroAuditoriaSchema,
  FUSO_AUDITORIA,
  hojeNoFuso,
  limiteDeslocamento,
  RELATORIO_AUDITORIA,
  rotuloAcaoAuditoria,
  rotuloEntidadeAuditoria,
  rotuloOrigemAuditoria,
  type ConsultaAuditoria,
  type EntidadeCodigoAuditoria,
  type FiltroAuditoria,
  type LinhaAuditoria,
  type RespostaAuditoria,
} from '@genesis/shared';
import { notInArray, or, sql, type SQL } from 'drizzle-orm';
import type { SessaoErp } from '../auth/auth.service.js';
import { garantirLoja } from '../autorizacao/lojas.js';
import { erroCampo } from '../comum/cadastro.js';
import type { ColunaExportacao } from '../comum/exportacao.js';
import { auditoria } from '../database/empresa/auditoria.js';
import { usuarioVisivel } from '../usuarios/usuarios.controller.js';
import type { ProvedorRelatorio } from '../tarefas/exportar-relatorio.js';
import type { DbEmpresa } from '../tenancy/tenancy.js';
import { redigirParaVisao } from './mascarar.js';

/**
 * Entidades cujas linhas descrevem um usuário (o cadastro, o login e as sessões do ERP): para quem tem lojas
 * restritas, valem as regras da decisão 92 — a linha só aparece se o usuário dela é visível (`usuarioVisivel`), com
 * ou sem loja na linha. O usuário da linha é o `registro_id` (o id do usuário em `usuarios` e `login`) ou, na falta
 * dele, quem fez a ação; em `sessoes_usuario` o `registro_id` é a sessão, e o usuário é o dono dela (`usuario_id`).
 */
export const ENTIDADES_AUDITORIA_DE_USUARIO = ['usuarios', 'login', 'sessoes_usuario'] as const;

/** Condição da decisão 92 nas linhas de usuário (`undefined` = sem restrição). */
export function usuarioDaLinhaVisivel(sessao: SessaoErp): SQL | undefined {
  if (sessao.lojas === null) return undefined;
  const usuarioDaLinha = sql`(case when ${auditoria.entidade} = 'sessoes_usuario' then ${auditoria.usuarioId}
    else coalesce(${auditoria.registroId}, ${auditoria.usuarioId}) end)`;
  return or(
    notInArray(auditoria.entidade, [...ENTIDADES_AUDITORIA_DE_USUARIO]),
    usuarioVisivel(sessao, usuarioDaLinha),
  );
}

/** Localização da auditoria da exportação. */
export const LOCALIZACAO_AUDITORIA = 'Relatórios › Auditoria';

/** Os filtros prontos para a consulta: os ids do registro achados pelo código (`registro_codigo`). */
export type FiltroAuditoriaPreparado = FiltroAuditoria & { registroIds?: string[] };

/**
 * O código de cada entidade (mapa fechado; o shared só deixa passar as de `ENTIDADES_CODIGO_AUDITORIA`): o `codigo`
 * interno do produto, da pessoa e do usuário (o excluído incluído: a auditoria do registro apagado também vale), e o
 * número da venda como o caixa mostra (`L01-C02-000123`, sem distinguir maiúsculas, pela loja, o caixa e o número).
 */
function vendaPeloNumero(c: string): SQL {
  // `L{loja}-C{caixa}-{número}`: pela loja, o caixa e o número (o índice `uq_vendas_numero`); fora do formato, o
  // texto gravado como veio (sem índice: a venda do ERP da Fase 3 pode ter outro formato).
  // Até 4 dígitos na loja e no caixa (`smallint`): um número maior não cabe e cai no texto gravado (nenhuma venda).
  const partes = /^L(\d{1,4})-C(\d{1,4})-(\d{1,12})$/i.exec(c);
  if (!partes) return sql`select id from vendas where numero_exibicao = ${c.toUpperCase()}`;
  return sql`select v.id from vendas v join lojas l on l.id = v.loja_id
              where l.codigo = ${Number(partes[1])} and v.numero_caixa = ${Number(partes[2])}
                and v.numero = ${Number(partes[3])}`;
}

const CODIGO_POR_ENTIDADE: Record<EntidadeCodigoAuditoria, (codigo: string) => SQL> = {
  produtos: (c) => sql`select id from produtos where codigo = ${Number(c)}`,
  pessoas: (c) => sql`select id from pessoas where codigo = ${Number(c)}`,
  usuarios: (c) => sql`select id from usuarios where codigo = ${Number(c)}`,
  // As duas entidades da venda (a da API e a trilha do caixa): o mesmo número, os mesmos ids.
  vendas: vendaPeloNumero,
  venda: vendaPeloNumero,
};

/**
 * Confere o que depende do banco e do relógio e completa os filtros: a loja entre as permitidas (403) e existente
 * (422), o período até 92 dias também sem `ate` (até hoje; com as duas pontas, o shared já conferiu) e o código do
 * registro trocado pelos ids. Roda no pedido e de novo na execução da tarefa, com o acesso de agora.
 */
export async function prepararAuditoria<F extends FiltroAuditoria>(
  db: DbEmpresa,
  sessao: SessaoErp,
  f: F,
): Promise<F & { registroIds?: string[] }> {
  if (f.loja_id) {
    garantirLoja(sessao, f.loja_id);
    const { rows } = await db.execute<{ id: string }>(
      sql`select id from lojas where id = ${f.loja_id}::uuid`,
    );
    if (!rows.length) throw erroCampo('loja_id', `Loja não encontrada (${f.loja_id})`);
  }
  const erro = erroPeriodoAuditoria(f.de, f.ate, hojeNoFuso(new Date(), FUSO_AUDITORIA));
  if (erro) throw erroCampo(f.ate ? 'ate' : 'de', erro);
  if (f.registro_codigo === undefined) return f;
  const entidade = f.entidade as EntidadeCodigoAuditoria | undefined;
  // Defensiva de quem montar os filtros fora do shared (que já recusa): só as entidades do mapa.
  if (!entidade || !(ENTIDADES_CODIGO_AUDITORIA as readonly string[]).includes(entidade))
    throw erroCampo('entidade', 'A busca pelo código vale para Produtos, Pessoas, Usuários e Vendas');
  if (!ehEntidadeVendaAuditoria(entidade) && !/^\d{1,9}$/.test(f.registro_codigo))
    throw erroCampo('registro_codigo', 'O código é um número');
  const { rows } = await db.execute<{ id: string }>(CODIGO_POR_ENTIDADE[entidade](f.registro_codigo));
  return { ...f, registroIds: rows.map((r) => r.id) };
}

/** Data sem hora = meia-noite no fuso da auditoria; `fimDoDia` = meia-noite do dia seguinte (limite exclusivo). */
function limite(valor: string, fimDoDia: boolean): SQL {
  if (/^\d{4}-\d{2}-\d{2}$/.test(valor)) {
    const dia = fimDoDia ? sql`${valor}::date + 1` : sql`${valor}::date`;
    // `(dia)::timestamp`: sem os parênteses, o `+ 1` do fim do dia viraria `1::timestamp` (o erro da rota antiga).
    return sql`((${dia})::timestamp at time zone ${FUSO_AUDITORIA})`;
  }
  return sql`${valor}::timestamptz`;
}

/**
 * As condições (a tabela `auditoria` sem apelido, para as colunas do Drizzle valerem): o escopo da sessão (as lojas
 * permitidas mais as linhas sem loja; as linhas de usuário visíveis) e os filtros.
 */
export function condicoesAuditoria(sessao: SessaoErp, f: FiltroAuditoriaPreparado): SQL[] {
  const c: SQL[] = [];
  // ERP 2.1: linhas de loja só das lojas permitidas; linhas sem loja (cadastros globais) são de todos, menos as de
  // usuário, login e sessão, que seguem a visibilidade do usuário (decisão 92; `usuarioDaLinhaVisivel`).
  if (sessao.lojas !== null)
    c.push(
      sessao.lojas.length
        ? sql`(${auditoria.lojaId} is null or ${auditoria.lojaId} = any(${`{${sessao.lojas.join(',')}}`}::uuid[]))`
        : sql`${auditoria.lojaId} is null`,
    );
  const visivel = usuarioDaLinhaVisivel(sessao);
  if (visivel) c.push(visivel);
  const temRegistro = f.registro_id !== undefined || f.registroIds !== undefined;
  // Sem período nem registro, a tela abre em "hoje" (ERP 17.3) e a consulta só toca a partição do mês.
  if (f.de) c.push(sql`${auditoria.ocorridoEm} >= ${limite(f.de, false)}`);
  else if (!temRegistro)
    c.push(
      sql`${auditoria.ocorridoEm} >= (date_trunc('day', now() at time zone ${FUSO_AUDITORIA}) at time zone ${FUSO_AUDITORIA})`,
    );
  if (f.ate) c.push(sql`${auditoria.ocorridoEm} < ${limite(f.ate, true)}`);
  if (f.usuario_id) c.push(sql`${auditoria.usuarioId} = ${f.usuario_id}::uuid`);
  // Com o registro (o id ou o código), a venda pelas duas entidades: `vendas` (a API) e `venda` (a trilha do caixa:
  // suspensa, recuperada, cascos e desconto no total, cancelada no caixa), com o mesmo `registro_id`. Sem o registro, a
  // entidade é a escolhida (as duas são opções da tela).
  if (f.entidade) {
    const entidades = temRegistro ? entidadesDoRegistroAuditoria(f.entidade) : [f.entidade];
    c.push(
      entidades.length === 1
        ? sql`${auditoria.entidade} = ${f.entidade}`
        : sql`${auditoria.entidade} in (${sql.join(
            entidades.map((e) => sql`${e}`),
            sql`, `,
          )})`,
    );
  }
  if (f.registro_id) c.push(sql`${auditoria.registroId} = ${f.registro_id}::uuid`);
  if (f.registroIds !== undefined)
    c.push(
      f.registroIds.length
        ? sql`${auditoria.registroId} = any(${`{${f.registroIds.join(',')}}`}::uuid[])`
        : sql`false`,
    );
  if (f.acao) c.push(sql`${auditoria.acao} = ${f.acao}`);
  if (f.origem) c.push(sql`${auditoria.origem} = ${f.origem}`);
  if (f.loja_id) c.push(sql`${auditoria.lojaId} = ${f.loja_id}::uuid`);
  if (f.texto) {
    const texto = f.texto.replace(/[\\%_]/g, (x) => `\\${x}`);
    c.push(sql`${auditoria.descricao} ilike ${`%${texto}%`}`);
  }
  return c;
}

const DE = sql`from auditoria
  left join usuarios ua on ua.id = ${auditoria.autorizadoPorId}
  left join lojas la on la.id = ${auditoria.lojaId}`;

const onde = (c: SQL[]) => (c.length ? sql`where ${sql.join(c, sql` and `)}` : sql``);

const instanteTexto = (coluna: SQL) =>
  sql`to_char(${coluna} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;

type Pagina = { limite: number; deslocamento: number } | null;

/**
 * As linhas com os filtros, da mais recente para a mais antiga (com o id para a ordem ser estável no cursor). Com
 * `completa`, o `antes`/`depois`, o user agent e os ids técnicos (a tela); sem, só o que a exportação usa.
 */
export function sqlAuditoria(
  sessao: SessaoErp,
  f: FiltroAuditoriaPreparado,
  pagina: Pagina = null,
  completa = false,
): SQL {
  return sql`
    select ${auditoria.id} as id, ${instanteTexto(sql`${auditoria.ocorridoEm}`)} as ocorrido_em,
           ${auditoria.origem} as origem, ${auditoria.usuarioNome} as usuario_nome,
           ua.nome as autorizado_por_nome, la.codigo as loja_codigo, la.nome as loja_nome,
           ${auditoria.entidade} as entidade, ${auditoria.registroId} as registro_id, ${auditoria.acao} as acao,
           ${auditoria.localizacao} as localizacao, ${auditoria.descricao} as descricao,
           host(${auditoria.ip}) as ip
           ${
             completa
               ? sql`, ${instanteTexto(sql`${auditoria.criadoEm}`)} as criado_em, ${auditoria.usuarioId} as usuario_id,
           ${auditoria.autorizadoPorId} as autorizado_por_id, ${auditoria.adminPlataformaId} as admin_plataforma_id,
           ${auditoria.terminalId} as terminal_id, ${auditoria.lojaId} as loja_id,
           ${auditoria.antes} as antes, ${auditoria.depois} as depois, ${auditoria.userAgent} as user_agent,
           ${auditoria.requisicaoId} as requisicao_id, ${auditoria.eventoId} as evento_id`
               : sql``
           }
      ${DE}
      ${onde(condicoesAuditoria(sessao, f))}
     order by ${auditoria.ocorridoEm} desc, ${auditoria.id} desc
     ${pagina ? sql`limit ${pagina.limite} offset ${pagina.deslocamento}` : sql``}`;
}

/** A linha como o `pg` devolve (o uuid e o texto como texto; o jsonb já como objeto). */
interface LinhaBanco {
  id: string;
  ocorrido_em: string;
  origem: string;
  usuario_nome: string | null;
  autorizado_por_nome: string | null;
  loja_codigo: number | null;
  loja_nome: string | null;
  entidade: string;
  registro_id: string | null;
  acao: string;
  localizacao: string | null;
  descricao: string | null;
  ip: string | null;
  [k: string]: unknown;
}

/**
 * A página da tela (e do `Historico`), com o total e o `antes`/`depois` redigidos para quem consulta: salário sem
 * `usuarios.ver_dados_rh`, custo sem `produtos.ver_custo`, linhas de lojas fora das permitidas.
 */
export async function paginaAuditoria(
  db: DbEmpresa,
  sessao: SessaoErp,
  q: ConsultaAuditoria,
): Promise<RespostaAuditoria> {
  const f = await prepararAuditoria(db, sessao, q);
  const { limite: lim, deslocamento } = limiteDeslocamento(q);
  // Em sequência: a consulta tem uma conexão só.
  const { rows } = await db.execute<LinhaBanco>(sqlAuditoria(sessao, f, { limite: lim, deslocamento }, true));
  const { rows: total } = await db.execute<{ n: number }>(
    sql`select count(*)::int as n ${DE} ${onde(condicoesAuditoria(sessao, f))}`,
  );
  const visao = {
    verRh: sessao.permissoes.has('usuarios.ver_dados_rh'),
    verCusto: sessao.permissoes.has('produtos.ver_custo'),
    lojas: sessao.lojas,
  };
  const itens = rows.map((r): LinhaAuditoria => ({
    id: r.id,
    criadoEm: r.criado_em as string,
    ocorridoEm: r.ocorrido_em,
    origem: r.origem,
    usuarioId: (r.usuario_id as string | null) ?? null,
    usuarioNome: r.usuario_nome,
    autorizadoPorId: (r.autorizado_por_id as string | null) ?? null,
    autorizadoPorNome: r.autorizado_por_nome,
    adminPlataformaId: (r.admin_plataforma_id as string | null) ?? null,
    terminalId: (r.terminal_id as string | null) ?? null,
    lojaId: (r.loja_id as string | null) ?? null,
    lojaCodigo: r.loja_codigo === null ? null : Number(r.loja_codigo),
    lojaNome: r.loja_nome,
    entidade: r.entidade,
    registroId: r.registro_id,
    acao: r.acao,
    localizacao: r.localizacao,
    descricao: r.descricao,
    antes: redigirParaVisao(r.antes ?? null, visao),
    depois: redigirParaVisao(r.depois ?? null, visao),
    ip: r.ip,
    userAgent: (r.user_agent as string | null) ?? null,
    requisicaoId: (r.requisicao_id as string | null) ?? null,
    eventoId: (r.evento_id as string | null) ?? null,
  }));
  return { itens, total: Number(total[0]?.n ?? 0), pagina: q.pagina, tamanho: q.tamanho };
}

/**
 * As colunas do arquivo (ERP 17.3, na ordem da tela, mais a Loja e o IP): a Data/hora na hora de Brasília, os rótulos
 * da ação, da origem e da entidade como a tela mostra, e o Registro pelo id. **Sem o `antes`/`depois`**: é neles que
 * a redação por permissão age, e uma planilha passa de mão em mão.
 */
export const COLUNAS_AUDITORIA: readonly ColunaExportacao<LinhaBanco>[] = [
  { rotulo: 'Data/hora', valor: (r) => new Date(r.ocorrido_em) },
  { rotulo: 'Usuário', valor: (r) => r.usuario_nome ?? rotuloOrigemAuditoria(r.origem), largura: 24 },
  { rotulo: 'Liberado por', valor: (r) => r.autorizado_por_nome, largura: 20 },
  { rotulo: 'Origem', valor: (r) => rotuloOrigemAuditoria(r.origem) },
  { rotulo: 'Localização', valor: (r) => r.localizacao, largura: 28 },
  {
    rotulo: 'Loja',
    valor: (r) => (r.loja_nome === null ? null : `${r.loja_codigo} - ${r.loja_nome}`),
    largura: 24,
  },
  { rotulo: 'Entidade', valor: (r) => rotuloEntidadeAuditoria(r.entidade), largura: 20 },
  { rotulo: 'Registro', valor: (r) => r.registro_id, largura: 38 },
  { rotulo: 'Ação', valor: (r) => rotuloAcaoAuditoria(r.acao), largura: 20 },
  { rotulo: 'Descrição', valor: (r) => r.descricao, largura: 60 },
  { rotulo: 'IP', valor: (r) => r.ip, largura: 16 },
];

/**
 * Provedor da exportação (`GET /relatorios/auditoria/exportar`, decisão 177): as linhas da tela, com o mesmo escopo
 * (lojas e usuários visíveis) na SQL e os filtros conferidos de novo na execução da tarefa (`preparar`). O acesso é
 * o padrão: `relatorios.exportar` + `auditoria.ver`.
 */
export function provedorAuditoria(): ProvedorRelatorio<
  FiltroAuditoriaPreparado,
  LinhaBanco,
  FiltroAuditoria
> {
  return {
    chave: RELATORIO_AUDITORIA,
    nomeArquivo: 'Relatorio_Auditoria',
    permissao: 'auditoria.ver',
    entidade: 'auditoria',
    localizacao: LOCALIZACAO_AUDITORIA,
    filtros: filtroAuditoriaSchema,
    preparar: (db, sessao, f) => prepararAuditoria(db, sessao, f),
    colunas: () => [...COLUNAS_AUDITORIA],
    consulta: (sessao, f) => sqlAuditoria(sessao, f),
    contar: async (db, sessao, f) => {
      const { rows } = await db.execute<{ n: number }>(
        sql`select count(*)::int as n ${DE} ${onde(condicoesAuditoria(sessao, f))}`,
      );
      return Number(rows[0]!.n);
    },
  };
}
