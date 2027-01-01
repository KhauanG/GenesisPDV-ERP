/**
 * A tarefa "Gerar o financeiro do passado" (Fase 4, F4-B19; `TAREFA_REPROCESSAR_FINANCEIRO`; README da API › decisão
 * 327) e o estado da integração que a aba Financeiro de Configurações mostra (o checklist antes de ligar e a última
 * execução). O percurso é o `reprocessarFinanceiro` (`retroativo.ts`), com cada lote numa transação da empresa com a
 * 7300001 (`transacao(..., { travaVersao, esperaSemLimite })`, como a importação das contas em aberto).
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
  TAREFA_REPROCESSAR_FINANCEIRO,
  type EstadoIntegracaoFinanceira,
  type FormaSemCadastroFinanceiro,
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
import { reprocessarFinanceiro } from './retroativo.js';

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
      seInterrompida:
        'O que já foi gerado ficou (cada lote é gravado inteiro ou nada): peça de novo, e a próxima execução grava só ' +
        'o que faltou.',
    });
  }

  /** `GET /financeiro/integracao`: a chave, o checklist e a última execução. */
  estado(): Promise<EstadoIntegracaoFinanceira> {
    return this.d.tenancy.cx().consulta((db) => lerEstadoIntegracao(db));
  }

  /** `POST /financeiro/integracao/reprocessar`: cria a tarefa (a rota já conferiu as permissões). */
  async pedir(sessao: SessaoErp, origem: OrigemAcao): Promise<{ tarefaId: string }> {
    const cx = this.d.tenancy.cx();
    const tarefaId = await cx.transacao(async (tx) => {
      if ((await lerConfiguracao<boolean>(tx, CHAVE_INTEGRACAO_LIGADA)) !== true)
        throw new ErroApi(
          'REGRA_NEGOCIO',
          'Ligue a integração automática do financeiro antes de gerar o financeiro do passado.',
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
          'O financeiro do passado já está sendo gerado: acompanhe pelo ícone Tarefas e espere terminar.',
          { detalhes: { codigo: 'reprocessamento_em_andamento' } },
        );
      return this.d.tarefas.criar(tx, {
        tipo: TAREFA_REPROCESSAR_FINANCEIRO,
        usuarioId: sessao.usuarioId,
        parametros: {
          modo: 'gerar',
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
    const faltam = PERMISSOES_REPROCESSAR_FINANCEIRO.filter((p) => !sessao.permissoes.has(p));
    if (faltam.length)
      throw new Error(`O usuário não tem mais as permissões para gerar o financeiro: ${faltam.join(', ')}.`);
    const doPedido = (e.tarefa.parametros as { origem?: Partial<OrigemAcao> }).origem ?? {};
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

/** O checklist e a última execução (ver `EstadoIntegracaoFinanceira`). */
export async function lerEstadoIntegracao(db: DbEmpresa): Promise<EstadoIntegracaoFinanceira> {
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

  const { rows: ultimas } = await db.execute<{
    id: string;
    status: string;
    progresso_pct: number;
    mensagem: string | null;
    erro: string | null;
    criado_em: string;
    concluida_em: string | null;
    usuario_nome: string | null;
    resultado: ResultadoRetroativoFinanceiro | null;
  }>(sql`
    select t.id, t.status, t.progresso_pct, t.mensagem, t.erro, t.criado_em, t.concluida_em, t.resultado,
           u.nome as usuario_nome
      from tarefas t left join usuarios u on u.id = t.usuario_id
     where t.tipo = ${TAREFA_REPROCESSAR_FINANCEIRO}
     order by t.criado_em desc, t.id desc
     limit 1`);
  const u = ultimas[0];
  const iso = (v: string | Date | null) => (v === null ? null : new Date(v).toISOString());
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
    ultimaExecucao: u
      ? {
          tarefaId: u.id,
          status: u.status,
          progressoPct: Number(u.progresso_pct),
          mensagem: u.mensagem,
          erro: u.erro,
          criadoEm: iso(u.criado_em)!,
          concluidaEm: iso(u.concluida_em),
          usuarioNome: u.usuario_nome,
          resultado: u.resultado,
        }
      : null,
  };
}
