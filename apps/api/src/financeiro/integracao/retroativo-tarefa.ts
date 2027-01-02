/**
 * A tarefa "Gerar o financeiro do passado" (Fase 4, F4-B19; `TAREFA_REPROCESSAR_FINANCEIRO`; README da API › decisão
 * 327) e o estado da integração que a aba Financeiro de Configurações mostra (o checklist antes de ligar e as últimas
 * execuções). O percurso é o `reprocessarFinanceiro` (`retroativo.ts`), com cada lote numa transação da empresa com a
 * 7300001 (`transacao(..., { travaVersao, esperaSemLimite })`, como a importação das contas em aberto).
 *
 * - **Os dois modos** (`parametros.modo`): `gerar` e `conferir` (F4-B19b, decisão 328: o `conferirFinanceiro`, numa
 *   transação só leitura, sem a 7300001). A mesma tarefa e as mesmas regras de quem pede e de uma execução por vez (o
 *   conferir no meio de um gerar compararia o financeiro pela metade).
 *
 * - **Quem pede**: `configuracoes.editar` e `contas_receber.criar` (F4-Q13, as mesmas de ligar a integração), com a
 *   integração ligada; uma execução por vez na empresa (a pedida com outra na fila ou executando é recusada, 409). A
 *   tarefa confere de novo, ao começar, o acesso **do momento** de quem pediu (`sessaoDaTarefa`).
 * - **A origem** das linhas gravadas é quem pediu (`erp`, com o usuário; na conferência, o `atualizado_por_id`).
 */
import {
  CHAVE_CONTA_DESTINO_SANGRIA,
  CHAVE_INTEGRACAO_LIGADA,
  CHAVES_CONGELADAS_INTEGRACAO,
  DIFERENCAS_NA_TELA,
  TAREFA_REPROCESSAR_FINANCEIRO,
  type EstadoIntegracaoFinanceira,
  type ExecucaoReprocessarFinanceiro,
  type FormaSemCadastroFinanceiro,
  type ModoReprocessarFinanceiro,
  type ResultadoConferenciaFinanceiro,
  type ResultadoReprocessarFinanceiro,
  type ResultadoRetroativoFinanceiro,
} from '@genesis/shared';
import { and, count, eq, inArray, sql } from 'drizzle-orm';
import type { OrigemAcao } from '../../auditoria/auditoria.service.js';
import type { SessaoErp } from '../../auth/auth.service.js';
import type { PermissoesEfetivas } from '../../autorizacao/permissoes-efetivas.js';
import { ErroApi } from '../../comum/erros.js';
import { lerConfiguracao, lerConfiguracoes } from '../../configuracoes/valores.js';
import { tarefas } from '../../database/empresa/schema/index.js';
import { sessaoDaTarefa, type ExecucaoTarefa, type TarefasSegundoPlano } from '../../tarefas/tarefas.js';
import type { DbEmpresa, Tenancy } from '../../tenancy/tenancy.js';
import { conferirFinanceiro, reprocessarFinanceiro } from './retroativo.js';

/** As permissões de quem pede (F4-Q13). */
export const PERMISSOES_REPROCESSAR_FINANCEIRO = ['configuracoes.editar', 'contas_receber.criar'] as const;

/** As formas que não precisam de conta corrente nem de plano (o vale não gera conta, F4-Q9). */
const TIPOS_SEM_FINANCEIRO = new Set(['vale']);

interface Dependencias {
  tenancy: Tenancy;
  tarefas: TarefasSegundoPlano;
  permissoes: PermissoesEfetivas;
}

export class ReprocessamentoFinanceiro {
  constructor(private readonly d: Dependencias) {
    d.tarefas.registrarTipo(TAREFA_REPROCESSAR_FINANCEIRO, (e) => this.executar(e), {
      // A mesma tarefa nos dois modos (a mensagem é pelo tipo, não pelos parâmetros): um texto que sirva aos dois.
      seInterrompida:
        'Na geração, o que já foi gravado ficou (cada lote é gravado inteiro ou nada) e a próxima execução grava só o ' +
        'que faltou; na conferência, nada foi gravado. Peça de novo.',
      // O `GET /tarefas` mostra o resultado com as mesmas regras do estado da aba (decisão 330): a conferência e os
      // erros do gerar são da empresa inteira.
      resultadoVisivel: (resultado, sessao) =>
        reprocessamentoVisivel(resultado as ResultadoReprocessarFinanceiro, sessao),
    });
  }

  /**
   * `GET /financeiro/integracao`: a chave, o checklist e a última execução. A última conferência como a sessão a vê
   * (`conferenciaVisivel`: o detalhe só para quem pode conferir, e só das lojas dele).
   */
  estado(sessao: SessaoErp): Promise<EstadoIntegracaoFinanceira> {
    return this.d.tenancy.cx().consulta((db) => lerEstadoIntegracao(db, sessao));
  }

  /**
   * `POST /financeiro/integracao/reprocessar` (gerar) e `POST /financeiro/integracao/conferir`: cria a tarefa (a rota
   * já conferiu as permissões).
   */
  async pedir(
    sessao: SessaoErp,
    origem: OrigemAcao,
    modo: ModoReprocessarFinanceiro = 'gerar',
  ): Promise<{ tarefaId: string }> {
    const cx = this.d.tenancy.cx();
    const tarefaId = await cx.transacao(async (tx) => {
      if ((await lerConfiguracao<boolean>(tx, CHAVE_INTEGRACAO_LIGADA)) !== true)
        throw new ErroApi(
          'REGRA_NEGOCIO',
          modo === 'conferir'
            ? 'Ligue a integração automática do financeiro antes de conferir o financeiro do passado.'
            : 'Ligue a integração automática do financeiro antes de gerar o financeiro do passado.',
          { detalhes: { codigo: 'integracao_desligada' } },
        );
      // Uma por vez na empresa: a trava da transação enfileira dois pedidos no mesmo instante.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext('genesis:reprocessar_financeiro'))`);
      const [emAndamento] = await tx
        .select({ n: count() })
        .from(tarefas)
        .where(
          and(
            eq(tarefas.tipo, TAREFA_REPROCESSAR_FINANCEIRO),
            inArray(tarefas.status, ['na_fila', 'executando']),
          ),
        );
      if ((emAndamento?.n ?? 0) > 0)
        throw new ErroApi(
          'CONFLITO',
          'O financeiro do passado já está sendo gerado ou conferido: acompanhe pelo ícone Tarefas e espere terminar.',
          { detalhes: { codigo: 'reprocessamento_em_andamento' } },
        );
      return this.d.tarefas.criar(tx, {
        tipo: TAREFA_REPROCESSAR_FINANCEIRO,
        usuarioId: sessao.usuarioId,
        parametros: {
          modo,
          origem: {
            ip: origem.ip ?? null,
            userAgent: origem.userAgent ?? null,
            requisicaoId: origem.requisicaoId ?? null,
          },
        },
      });
    });
    await this.d.tarefas.agendar(cx.contexto.empresaId, tarefaId);
    return { tarefaId };
  }

  /** O executor: confere de novo o acesso de quem pediu e percorre (cada lote com a 7300001). */
  async executar(e: ExecucaoTarefa): Promise<{ resultado: Record<string, unknown> }> {
    const cx = this.d.tenancy.cx();
    const sessao = await cx.consulta((db) =>
      sessaoDaTarefa(db, this.d.tenancy, this.d.permissoes, e.tarefa.usuarioId, e.tarefa.id),
    );
    const parametros = e.tarefa.parametros as {
      modo?: ModoReprocessarFinanceiro;
      origem?: Partial<OrigemAcao>;
    };
    const conferir = parametros.modo === 'conferir';
    const exigidas = conferir ? PERMISSOES_CONFERIR_FINANCEIRO : PERMISSOES_REPROCESSAR_FINANCEIRO;
    const faltam = exigidas.filter((p) => !sessao.permissoes.has(p));
    if (faltam.length)
      throw new Error(
        `O usuário não tem mais as permissões para ${conferir ? 'conferir' : 'gerar'} o financeiro: ${faltam.join(', ')}.`,
      );
    if (conferir) {
      // Uma transação só leitura, sem a 7300001 (nada é gravado; o caixa e o ERP seguem gravando em paralelo).
      const conferencia: ResultadoConferenciaFinanceiro = await conferirFinanceiro({
        ler: (fn) => cx.transacao((tx) => fn(tx)),
        progresso: (pct, mensagem) => e.progresso(pct, mensagem),
      });
      return { resultado: conferencia as unknown as Record<string, unknown> };
    }
    const doPedido = parametros.origem ?? {};
    const resultado: ResultadoRetroativoFinanceiro = await reprocessarFinanceiro({
      origem: {
        origem: 'erp',
        usuarioId: sessao.usuarioId,
        usuarioNome: sessao.usuarioNome,
        ip: doPedido.ip ?? null,
        userAgent: doPedido.userAgent ?? null,
        requisicaoId: doPedido.requisicaoId ?? null,
      },
      executarLote: (fn) => cx.transacao((tx) => fn(tx), { travaVersao: true, esperaSemLimite: true }),
      ler: (fn) => cx.consulta((db) => fn(db)),
      progresso: (pct, mensagem) => e.progresso(pct, mensagem),
    });
    return { resultado: resultado as unknown as Record<string, unknown> };
  }
}

/** As permissões do conferir e do Exportar das diferenças (F4-Q13: o mesmo que ver o estado e o mesmo que gerar). */
export const PERMISSOES_CONFERIR_FINANCEIRO = [
  'configuracoes.ver',
  ...PERMISSOES_REPROCESSAR_FINANCEIRO,
] as const;

/**
 * Quem vê o detalhe de uma conferência (a lista das diferenças, o resumo por loja × dia × forma e os erros, com os
 * valores esperados e gravados): quem pode conferir. Os outros (a aba pede só `configuracoes.ver`) veem as contagens.
 */
export function podeVerConferencia(sessao: SessaoErp): boolean {
  return PERMISSOES_CONFERIR_FINANCEIRO.every((p) => sessao.permissoes.has(p));
}

/**
 * O resultado de uma conferência como `sessao` o vê. A conferência é da empresa inteira; quem só vê algumas lojas
 * recebe só as diferenças e o resumo delas (a diferença sem loja e os erros por documento, que não dizem a loja, só
 * para quem vê todas, como a conta corrente sem loja), e o total pelo resumo das lojas dele. Sem as permissões do
 * conferir (`podeVerConferencia`), só as contagens (`detalheOculto`).
 */
export function conferenciaVisivel(
  r: ResultadoConferenciaFinanceiro,
  sessao: SessaoErp,
): ResultadoConferenciaFinanceiro {
  if (!podeVerConferencia(sessao))
    return { ...r, diferencas: [], resumo: [], erros: [], detalheOculto: true };
  if (sessao.lojas === null) return r;
  const permitidas = new Set(sessao.lojas.map((l) => l.toLowerCase()));
  const visivel = (lojaId: string | null) => lojaId !== null && permitidas.has(lojaId.toLowerCase());
  const resumo = r.resumo.filter((x) => visivel(x.lojaId));
  return {
    ...r,
    totalDiferencas: resumo.reduce((t, x) => t + x.diferencas, 0),
    diferencas: r.diferencas.filter((d) => visivel(d.lojaId)),
    resumo,
    erros: [],
    somenteLojasPermitidas: true,
  };
}

/**
 * O resultado de um gerar como `sessao` o vê: os erros por documento (`{fase, documentoId, mensagem}`, da empresa
 * inteira e sem a loja) só para quem vê todas as lojas, como os da conferência; as contagens ficam (README da API ›
 * decisão 330).
 */
export function geracaoVisivel(
  r: ResultadoRetroativoFinanceiro,
  sessao: SessaoErp,
): ResultadoRetroativoFinanceiro {
  return sessao.lojas === null ? r : { ...r, erros: [] };
}

/**
 * O resultado da tarefa `reprocessar_financeiro` (qualquer modo) como `sessao` o vê: o gancho `resultadoVisivel` do
 * tipo, que o `GET /tarefas` aplica (decisão 330). A mesma regra do estado da aba (`conferenciaVisivel`,
 * `geracaoVisivel`).
 */
export function reprocessamentoVisivel(
  r: ResultadoReprocessarFinanceiro,
  sessao: SessaoErp,
): ResultadoReprocessarFinanceiro {
  return r.modo === 'conferir' ? conferenciaVisivel(r, sessao) : geracaoVisivel(r, sessao);
}

/**
 * O checklist e as últimas execuções de cada modo (ver `EstadoIntegracaoFinanceira`); cada uma como `sessao` a vê
 * (`conferenciaVisivel`, `geracaoVisivel`).
 */
export async function lerEstadoIntegracao(
  db: DbEmpresa,
  sessao: SessaoErp,
): Promise<EstadoIntegracaoFinanceira> {
  const ligada = (await lerConfiguracao<boolean>(db, CHAVE_INTEGRACAO_LIGADA)) === true;

  const { rows: formas } = await db.execute<{
    id: string;
    descricao: string;
    tipo_forma: string;
    credito: boolean;
    conta_id: string | null;
    conta_ativa: boolean | null;
    plano_id: string | null;
    plano_ok: boolean | null;
  }>(sql`
    select f.id, f.descricao, f.tipo_forma, (f.a_prazo or f.credito_funcionario or f.e_boleto) as credito,
           cc.id as conta_id, cc.ativa as conta_ativa, pc.id as plano_id,
           (pc.ativo and pc.natureza = 'analitica') as plano_ok
      from formas_pagamento f
      left join contas_correntes cc on cc.id = f.conta_corrente_id and cc.excluido_em is null
      left join planos_contas pc on pc.id = f.plano_contas_id and pc.excluido_em is null
     where f.excluido_em is null and f.ativa
     order by f.ordem, f.descricao`);
  const formasComFalta: FormaSemCadastroFinanceiro[] = [];
  for (const f of formas) {
    if (TIPOS_SEM_FINANCEIRO.has(f.tipo_forma)) continue;
    const faltas: string[] = [];
    if (!f.plano_id) faltas.push('Sem plano de contas');
    else if (!f.plano_ok) faltas.push('Plano de contas inativo ou não analítico');
    // O dinheiro entra na "Caixa – loja" e a forma de crédito é baixada na conta que o escritório escolher; a baixa
    // interna não move dinheiro.
    const precisaConta = f.tipo_forma !== 'dinheiro' && f.tipo_forma !== 'consumo_interno' && !f.credito;
    if (precisaConta && !f.conta_id) faltas.push('Sem conta corrente');
    else if (precisaConta && !f.conta_ativa) faltas.push('Conta corrente inativa');
    if (faltas.length) formasComFalta.push({ id: f.id, descricao: f.descricao, faltas });
  }

  const { rows: lojas } = await db.execute<{ id: string; nome: string; caixa_ok: boolean }>(sql`
    select l.id, l.nome,
           exists (select 1 from contas_correntes c
                    where c.chave_sistema = 'caixa_loja:' || l.id::text and c.excluido_em is null and c.ativa) as caixa_ok
      from lojas l
     where l.excluido_em is null
     order by l.codigo`);
  const lojasSemDestinoSangria: { id: string; nome: string }[] = [];
  for (const l of lojas) {
    const destino = await lerConfiguracao<string | null>(db, CHAVE_CONTA_DESTINO_SANGRIA, l.id);
    if (!destino) lojasSemDestinoSangria.push({ id: l.id, nome: l.nome });
  }
  const congeladas = await lerConfiguracoes(db, CHAVES_CONGELADAS_INTEGRACAO, null);

  const ultima = async <R extends ResultadoReprocessarFinanceiro>(
    modo: ModoReprocessarFinanceiro,
  ): Promise<ExecucaoReprocessarFinanceiro<R> | null> => {
    const { rows } = await db.execute<{
      id: string;
      status: string;
      progresso_pct: number;
      mensagem: string | null;
      erro: string | null;
      criado_em: string;
      concluida_em: string | null;
      usuario_nome: string | null;
      resultado: R | null;
    }>(sql`
      select t.id, t.status, t.progresso_pct, t.mensagem, t.erro, t.criado_em, t.concluida_em, t.resultado,
             u.nome as usuario_nome
        from tarefas t left join usuarios u on u.id = t.usuario_id
       where t.tipo = ${TAREFA_REPROCESSAR_FINANCEIRO} and coalesce(t.parametros ->> 'modo', 'gerar') = ${modo}
       order by t.criado_em desc, t.id desc
       limit 1`);
    const u = rows[0];
    if (!u) return null;
    const iso = (v: string | Date | null) => (v === null ? null : new Date(v).toISOString());
    return {
      tarefaId: u.id,
      status: u.status,
      progressoPct: Number(u.progresso_pct),
      mensagem: u.mensagem,
      erro: u.erro,
      criadoEm: iso(u.criado_em)!,
      concluidaEm: iso(u.concluida_em),
      usuarioNome: u.usuario_nome,
      resultado: u.resultado,
    };
  };
  const conferencia = await ultima<ResultadoConferenciaFinanceiro>('conferir');
  // Na tela, só as primeiras diferenças que quem lê pode ver (as guardadas, até 5.000, saem pelo Exportar).
  if (conferencia?.resultado) {
    const r = conferenciaVisivel(conferencia.resultado, sessao);
    conferencia.resultado = { ...r, diferencas: r.diferencas.slice(0, DIFERENCAS_NA_TELA) };
  }
  const geracao = await ultima<ResultadoRetroativoFinanceiro>('gerar');
  if (geracao?.resultado) geracao.resultado = geracaoVisivel(geracao.resultado, sessao);
  return {
    ligada,
    checklist: {
      formas: formasComFalta,
      lojasSemCaixaLoja: lojas.filter((l) => !l.caixa_ok).map((l) => ({ id: l.id, nome: l.nome })),
      lojasSemDestinoSangria,
      chavesCongeladas: CHAVES_CONGELADAS_INTEGRACAO.map((chave) => ({
        chave,
        valor: congeladas.get(chave),
      })),
    },
    ultimaExecucao: geracao,
    ultimaConferencia: conferencia,
  };
}

/**
 * As diferenças de uma execução do conferir, para o Exportar (`null` = a tarefa não existe, não é um conferir ou ainda
 * não terminou).
 */
export async function lerDiferencasDaConferencia(
  db: DbEmpresa,
  tarefaId: string,
): Promise<ResultadoConferenciaFinanceiro | null> {
  const { rows } = await db.execute<{ resultado: ResultadoConferenciaFinanceiro | null }>(sql`
    select resultado from tarefas
     where id = ${tarefaId} and tipo = ${TAREFA_REPROCESSAR_FINANCEIRO} and parametros ->> 'modo' = 'conferir'
       and status = 'concluida'`);
  const r = rows[0]?.resultado;
  return r && r.modo === 'conferir' ? r : null;
}
