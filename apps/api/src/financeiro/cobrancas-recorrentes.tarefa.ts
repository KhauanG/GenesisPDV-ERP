/**
 * A tarefa diária das cobranças recorrentes indeterminadas (Fase 4, F4-B10; ERP 14.3.1; README da API › decisão 317):
 * em cada empresa ativa ou suspensa (em manutenção ou migrando fica para a próxima), cada recorrência **ativa e
 * indeterminada** ganha as contas que entraram no horizonte (o mês de hoje, no fuso da loja dela, + 3). Agendada pelo
 * `schedule` do pg-boss (um job por ocorrência, mesmo com várias instâncias) às 04:51 de Brasília, fora do movimento
 * das lojas; uma execução por vez (trava consultiva de sessão no controle).
 *
 * Idempotente: cada recorrência numa transação curta, travada (`for update`) e relida, gera do mês depois da
 * `ultima_competencia_gerada` em diante, e a chave de origem da conta (`recorrencia`, id, competência) faz o mesmo mês
 * cair na conta que já existe. Rodar duas vezes no mesmo dia não gera nada na segunda.
 *
 * A recorrência que o cadastro impede de gerar (a forma de pagamento inativada, o plano inativado, a pessoa excluída,
 * que o `gerarContasDaCobranca` confere antes de gerar: um 422 da regra) é contada em `recusadas` e tenta de novo no dia seguinte, sem fazer o job falhar (repetir agora não
 * resolve); outro erro faz a empresa entrar em `falhas` e o job falhar no fim, para o pg-boss tentar de novo
 * (`trabalhoPorEmpresas`, `infra/fila.ts`).
 */
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { AuditoriaService } from '../auditoria/auditoria.service.js';
import { ErroApi } from '../comum/erros.js';
import { diaNaLoja } from '../comum/fuso.js';
import type { BancoControle } from '../database/controle/conexao.js';
import { empresas } from '../database/controle/schema.js';
import { cobrancasRecorrentes } from '../database/empresa/schema/index.js';
import type { ResolvedorEmpresas } from '../tenancy/resolvedor.js';
import type { Tenancy } from '../tenancy/tenancy.js';
import type { DepsFinanceiro } from './comum.js';
import { gerarContasDaCobranca } from './cobrancas-recorrentes.js';

/** 07:51 UTC = 04:51 em Brasília (UTC−3, sem horário de verão). */
export const CRON_COBRANCAS_RECORRENTES = '51 7 * * *';

export interface ResumoCobrancasRecorrentes {
  executada: boolean;
  empresas: number;
  /** Recorrências lidas (ativas e indeterminadas), somadas as empresas. */
  cobrancas: number;
  /** Contas criadas nesta execução. */
  contas: number;
  /** Recorrências que o cadastro impediu de gerar hoje (422), com o motivo. */
  recusadas: Array<{ empresaId: string; cobrancaId: string; erro: string }>;
  falhas: Array<{ empresaId: string; erro: string }>;
}

export class CobrancasRecorrentes {
  constructor(
    private readonly controle: BancoControle,
    private readonly resolvedor: ResolvedorEmpresas,
    private readonly tenancy: Tenancy,
    private readonly auditoria: AuditoriaService,
    /** O relógio (o teste avança o mês sem esperar). */
    private readonly agora: () => Date = () => new Date(),
  ) {}

  async executar(): Promise<ResumoCobrancasRecorrentes> {
    const resumo: ResumoCobrancasRecorrentes = {
      executada: false,
      empresas: 0,
      cobrancas: 0,
      contas: 0,
      recusadas: [],
      falhas: [],
    };
    const trava = await this.controle.pool.connect();
    try {
      const { rows } = await trava.query<{ ok: boolean }>(
        "select pg_try_advisory_lock(hashtext('genesis:cobrancas_recorrentes')) as ok",
      );
      if (!rows[0]?.ok) return resumo;
      try {
        resumo.executada = true;
        await this.executarEmpresas(resumo);
      } finally {
        await trava.query("select pg_advisory_unlock(hashtext('genesis:cobrancas_recorrentes'))");
      }
    } finally {
      trava.release();
    }
    return resumo;
  }

  private async executarEmpresas(resumo: ResumoCobrancasRecorrentes): Promise<void> {
    const lista = await this.controle.db
      .select({ id: empresas.id })
      .from(empresas)
      .where(and(inArray(empresas.status, ['ativa', 'suspensa']), isNull(empresas.excluidoEm)));
    for (const { id } of lista) {
      try {
        const empresa = await this.resolvedor.porId(id);
        if (!empresa || empresa.excluida || empresa.emManutencao || empresa.status === 'migrando') continue;
        await this.tenancy.executarNaEmpresa(this.resolvedor.contexto(empresa), () =>
          this.executarEmpresa(id, resumo),
        );
        resumo.empresas++;
      } catch (e) {
        resumo.falhas.push({ empresaId: id, erro: (e as Error).message });
      }
    }
  }

  private async executarEmpresa(empresaId: string, resumo: ResumoCobrancasRecorrentes): Promise<void> {
    const ids = await this.tenancy.cx().consulta((db) =>
      db
        .select({ id: cobrancasRecorrentes.id })
        .from(cobrancasRecorrentes)
        .where(
          and(
            eq(cobrancasRecorrentes.status, 'ativa'),
            eq(cobrancasRecorrentes.terminoTipo, 'indeterminado'),
            isNull(cobrancasRecorrentes.excluidoEm),
          ),
        )
        .orderBy(asc(cobrancasRecorrentes.id)),
    );
    const deps: DepsFinanceiro = { auditoria: this.auditoria, origem: { origem: 'sistema' } };
    const instante = this.agora().toISOString();
    for (const { id } of ids) {
      resumo.cobrancas++;
      try {
        resumo.contas += await this.tenancy.cx().transacao(
          async (tx) => {
            const [c] = await tx
              .select()
              .from(cobrancasRecorrentes)
              .where(eq(cobrancasRecorrentes.id, id))
              .for('update');
            // Relida sob a trava: encerrada ou excluída no meio, nada a gerar.
            if (!c || c.excluidoEm || c.status !== 'ativa') return 0;
            const { rows } = await tx.execute<{ hoje: string }>(
              sql`select ${diaNaLoja(sql`${instante}::timestamptz`, c.lojaId)}::text as hoje`,
            );
            return gerarContasDaCobranca(tx, deps, c, rows[0]!.hoje);
          },
          { travaVersao: true, esperaSemLimite: true },
        );
      } catch (e) {
        if (e instanceof ErroApi && e.status === 422) {
          resumo.recusadas.push({ empresaId, cobrancaId: id, erro: e.message });
          console.warn(
            `[cobrancas-recorrentes] empresa ${empresaId}, recorrência ${id}: ${e.message} (tenta de novo amanhã)`,
          );
        } else throw e;
      }
    }
  }
}
