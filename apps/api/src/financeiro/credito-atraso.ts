/**
 * A tarefa diária do atraso do crédito e a reconstrução das projeções (Fase 4, F4-B22; MD 3.5.3, 3.5.5; SYNC 14.1;
 * plano da Fase 4 › Padrões, "Atraso e bloqueio derivados" e "Operação"; README da API › decisão 332).
 *
 * - **A tarefa** (`CreditoAtraso`, fila `genesis-credito-atraso`, às 04:43 de Brasília): em cada empresa ativa ou
 *   suspensa (em manutenção ou migrando fica para a próxima), refaz o crédito **só** das pessoas com uma parcela a
 *   receber de forma de crédito, ainda aberta, que **venceu desde o último `calculado_em`** da linha do saldo (no fuso
 *   da loja da conta, o mesmo do `saldo_vencido` no `recalcularCreditoPessoa`): o `saldo_vencido` muda uma vez por
 *   parcela, no dia seguinte ao vencimento. Quem não teve parcela vencendo **não ganha versão** (o atraso de hoje é
 *   derivado, `maior_atraso_dias + dias desde calculado_em`, e o bloqueio também: atraso > `dias_bloqueio_atraso`,
 *   lido na hora, sem coluna nova). Mudar a `financeiro.dias_bloqueio_atraso` ou o `limite_credito_padrao` não
 *   dispara nada (as duas descem e são lidas na hora), e o `pessoas.bloqueada_credito` manual não é tocado.
 * - **A reconstrução** (`db:recalcular-credito`): as mesmas peças para todas as pessoas do crédito de uma empresa
 *   (`PESSOAS_DO_CREDITO`), para depois de um reprocessamento ou de uma correção na base (o `recalcularCreditoPessoa`
 *   grava só o que mudou, então rodar de novo não regrava nada).
 *
 * Lotes (`recalcularCreditoEmLotes`): `lote` pessoas por transação curta com a 7300001 (o recálculo grava o que desce),
 * lidas **sob a trava**, em ordem de id (as travas das linhas de `pessoas` sempre na mesma ordem) e pela chave
 * (`id > o último do lote anterior`): o percurso termina mesmo se uma pessoa continuar candidata. O tempo de cada lote
 * com a trava vai no resumo (`MedidorTravaVersao`). Duas execuções no mesmo dia: a segunda não acha candidata (o
 * `calculado_em` andou na primeira); duas instâncias ao mesmo tempo: a trava consultiva de sessão no controle deixa só
 * uma rodar. Mesmo sem ela, os lotes dos dois percursos se serializam inteiros pela 7300001, que cada lote toma
 * **antes** de ler as candidatas: o segundo lê depois do commit do primeiro e não acha quem já foi refeito. É essa
 * ordem (7300001 → ler as candidatas) que garante; a `for no key update` da linha da pessoa no
 * `recalcularCreditoPessoa` protege contra os outros escritores (a baixa, o push), não entre dois percursos.
 * Candidatas e recálculo usam a mesma regra da parcela aberta (`PARCELA_DE_CREDITO_ABERTA`, de `credito-pessoas.ts`).
 */
import { and, inArray, isNull, sql, type SQL } from 'drizzle-orm';
import { drizzle, type NodePgClient } from 'drizzle-orm/node-postgres';
import { diaNaLoja, hojeNaLoja } from '../comum/fuso.js';
import type { BancoControle } from '../database/controle/conexao.js';
import { empresas } from '../database/controle/schema.js';
import { erroDoDriver } from '../database/erro-postgres.js';
import { MedidorTravaVersao } from '../sync/aplicacao.js';
import type { ResolvedorEmpresas } from '../tenancy/resolvedor.js';
import type { DbEmpresa, Tenancy } from '../tenancy/tenancy.js';
import { PARCELA_DE_CREDITO_ABERTA, recalcularCreditoPessoa } from './credito-pessoas.js';

/** 07:43 UTC = 04:43 em Brasília (UTC−3, sem horário de verão). */
export const CRON_CREDITO_ATRASO = '43 7 * * *';

/**
 * Pessoas por transação: a 7300001 fica presa pelo lote inteiro, e o recálculo de uma pessoa leva uns 9 ms (a carga
 * `carga:credito-atraso`, 20.000 pessoas: o lote de 25 segura a trava p50 225 ms, p95 310 ms, abaixo do lote de 100
 * documentos do retroativo; o de 50 dobra isso sem ganhar tempo no total). README da API › decisão 332.
 */
export const LOTE_CREDITO_ATRASO = 25;

/** A consulta das candidatas: as pessoas de id maior que `depoisDe` (todas, com nulo), em ordem, no máximo `limite`. */
export type ConsultaPessoasCredito = (depoisDe: string | null, limite: number) => SQL;

const depois = (coluna: SQL, depoisDe: string | null): SQL =>
  depoisDe === null ? sql`true` : sql`${coluna} > ${depoisDe}::uuid`;

/**
 * As pessoas com parcela de crédito aberta que venceu desde o último cálculo (a tarefa diária): vencida hoje na loja da
 * conta (`vencimento < hoje`, a regra do `atrasoParcela`) e ainda não vencida no dia do `calculado_em` (`vencimento >=
 * dia do calculado_em`), ou sem a linha do saldo viva (a que nunca foi calculada ou foi excluída).
 */
export const PESSOAS_COM_PARCELA_QUE_VENCEU: ConsultaPessoasCredito = (depoisDe, limite) => sql`
  select distinct c.pessoa_id as id
    from parcelas_financeiras p
    join contas_financeiras c on c.id = p.conta_id
    join formas_pagamento f on f.id = coalesce(p.forma_pagamento_id, c.forma_pagamento_id)
    left join saldos_credito_pessoas s on s.pessoa_id = c.pessoa_id
   where ${PARCELA_DE_CREDITO_ABERTA}
     and p.vencimento < ${hojeNaLoja(sql`c.loja_id`)}
     and (s.id is null or s.excluido_em is not null
          or p.vencimento >= ${diaNaLoja(sql`s.calculado_em`, sql`c.loja_id`)})
     and ${depois(sql`c.pessoa_id`, depoisDe)}
   order by c.pessoa_id
   limit ${limite}`;

/**
 * Todas as pessoas do crédito (a reconstrução): quem tem parcela de crédito aberta, a linha viva do saldo ou de uma
 * parcela no espelho (a que deixou de dever sai por aqui), ou o limite próprio.
 */
export const PESSOAS_DO_CREDITO: ConsultaPessoasCredito = (depoisDe, limite) => sql`
  select id from (
    select c.pessoa_id as id
      from parcelas_financeiras p
      join contas_financeiras c on c.id = p.conta_id
      join formas_pagamento f on f.id = coalesce(p.forma_pagamento_id, c.forma_pagamento_id)
     where ${PARCELA_DE_CREDITO_ABERTA}
    union
    select pessoa_id from saldos_credito_pessoas where excluido_em is null
    union
    select pessoa_id from parcelas_credito_pessoas where excluido_em is null
    union
    select id from pessoas where limite_compras > 0
  ) x
   where ${depois(sql`x.id`, depoisDe)} and exists (select 1 from pessoas pe where pe.id = x.id)
   order by x.id
   limit ${limite}`;

/** Quem abre a transação de cada lote: com a 7300001 já presa (a tarefa pela `Tenancy`, a CLI pelo cliente dela). */
export type ExecutorLoteCredito = <T>(fn: (tx: DbEmpresa) => Promise<T>) => Promise<T>;

/**
 * O lote do comando (`db:recalcular-credito`): a conexão da role dona, `begin`, a 7300001, o lote e o `commit` (com
 * `gravar`) ou o `rollback` (a conferência: o recálculo roda inteiro e conta o que gravaria, e nada fica). Repete o
 * deadlock e o conflito de serialização até 3 vezes, como a transação da API.
 */
export function executorLoteCreditoDoCliente(
  cliente: { query(texto: string): Promise<unknown> },
  gravar: boolean,
): ExecutorLoteCredito {
  return async <T>(fn: (tx: DbEmpresa) => Promise<T>): Promise<T> => {
    for (let tentativa = 1; ; tentativa++) {
      await cliente.query('begin');
      try {
        await cliente.query('select fn_trava_versao()');
        const r = await fn(drizzle(cliente as unknown as NodePgClient) as unknown as DbEmpresa);
        await cliente.query(gravar ? 'commit' : 'rollback');
        return r;
      } catch (e) {
        await cliente.query('rollback').catch(() => undefined);
        const codigo = erroDoDriver(e).code;
        if ((codigo !== '40P01' && codigo !== '40001') || tentativa > 3) throw e;
      }
    }
  };
}

export interface ResultadoCreditoEmLotes {
  /** Pessoas recalculadas. */
  pessoas: number;
  /** Pessoas cuja linha do saldo foi criada ou regravada. */
  saldosGravados: number;
  /** Linhas do espelho das parcelas criadas, regravadas ou excluídas. */
  parcelasGravadas: number;
  /** Transações (a última confirma que não sobrou ninguém). */
  lotes: number;
  /** O tempo de cada lote com a 7300001, em ms (p50, p95 e o maior). */
  trava: { p50: number | null; p95: number | null; maximo: number | null };
}

/**
 * Recalcula em lotes as pessoas que a `consulta` devolve (lidas dentro da transação de cada lote, sob a trava). Para
 * quando um lote vem menor que `lote`.
 */
export async function recalcularCreditoEmLotes(opcoes: {
  executarLote: ExecutorLoteCredito;
  consulta: ConsultaPessoasCredito;
  lote?: number;
}): Promise<ResultadoCreditoEmLotes> {
  const lote = opcoes.lote ?? LOTE_CREDITO_ATRASO;
  const medidor = new MedidorTravaVersao(10_000);
  const r: ResultadoCreditoEmLotes = {
    pessoas: 0,
    saldosGravados: 0,
    parcelasGravadas: 0,
    lotes: 0,
    trava: { p50: null, p95: null, maximo: null },
  };
  let depoisDe: string | null = null;
  for (;;) {
    const feito = await opcoes.executarLote(async (tx) => {
      const comeco = performance.now();
      const { rows } = await tx.execute<{ id: string }>(opcoes.consulta(depoisDe, lote));
      let saldos = 0;
      let parcelas = 0;
      for (const { id } of rows) {
        const c = await recalcularCreditoPessoa(tx, id);
        if (c.saldoGravado) saldos++;
        parcelas += c.parcelasGravadas;
      }
      return { ids: rows.map((l) => l.id), saldos, parcelas, ms: performance.now() - comeco };
    });
    r.lotes++;
    medidor.registrar(feito.ms);
    r.pessoas += feito.ids.length;
    r.saldosGravados += feito.saldos;
    r.parcelasGravadas += feito.parcelas;
    if (feito.ids.length < lote) break;
    depoisDe = feito.ids[feito.ids.length - 1]!;
  }
  const { p50, p95, maximo } = medidor.resumo();
  r.trava = { p50, p95, maximo };
  return r;
}

export interface ResumoCreditoAtraso {
  executada: boolean;
  empresas: number;
  /** Pessoas recalculadas, somadas as empresas. */
  pessoas: number;
  /** Linhas do saldo regravadas (cada uma desce ao caixa com versão nova). */
  saldosGravados: number;
  parcelasGravadas: number;
  lotes: number;
  /** O maior tempo de um lote com a 7300001, em ms, entre as empresas. */
  travaMaximaMs: number | null;
  falhas: Array<{ empresaId: string; erro: string }>;
}

/** A tarefa diária do atraso do crédito (o molde da `ExpiracaoRelevancia`). */
export class CreditoAtraso {
  constructor(
    private readonly controle: BancoControle,
    private readonly resolvedor: ResolvedorEmpresas,
    private readonly tenancy: Tenancy,
    private readonly lote = LOTE_CREDITO_ATRASO,
  ) {}

  async executar(): Promise<ResumoCreditoAtraso> {
    const resumo: ResumoCreditoAtraso = {
      executada: false,
      empresas: 0,
      pessoas: 0,
      saldosGravados: 0,
      parcelasGravadas: 0,
      lotes: 0,
      travaMaximaMs: null,
      falhas: [],
    };
    const trava = await this.controle.pool.connect();
    try {
      const { rows } = await trava.query<{ ok: boolean }>(
        "select pg_try_advisory_lock(hashtext('genesis:credito_atraso')) as ok",
      );
      if (!rows[0]?.ok) return resumo;
      try {
        resumo.executada = true;
        await this.executarEmpresas(resumo);
      } finally {
        await trava.query("select pg_advisory_unlock(hashtext('genesis:credito_atraso'))");
      }
    } finally {
      trava.release();
    }
    return resumo;
  }

  private async executarEmpresas(resumo: ResumoCreditoAtraso): Promise<void> {
    const lista = await this.controle.db
      .select({ id: empresas.id })
      .from(empresas)
      .where(and(inArray(empresas.status, ['ativa', 'suspensa']), isNull(empresas.excluidoEm)));
    for (const { id } of lista) {
      try {
        const empresa = await this.resolvedor.porId(id);
        if (!empresa || empresa.excluida || empresa.emManutencao || empresa.status === 'migrando') continue;
        const r = await this.tenancy.executarNaEmpresa(this.resolvedor.contexto(empresa), () =>
          recalcularCreditoEmLotes({
            executarLote: (fn) =>
              this.tenancy.cx().transacao(fn, { travaVersao: true, esperaSemLimite: true }),
            consulta: PESSOAS_COM_PARCELA_QUE_VENCEU,
            lote: this.lote,
          }),
        );
        resumo.empresas++;
        resumo.pessoas += r.pessoas;
        resumo.saldosGravados += r.saldosGravados;
        resumo.parcelasGravadas += r.parcelasGravadas;
        resumo.lotes += r.lotes;
        if (r.trava.maximo !== null)
          resumo.travaMaximaMs = Math.max(resumo.travaMaximaMs ?? 0, r.trava.maximo);
      } catch (e) {
        resumo.falhas.push({ empresaId: id, erro: (e as Error).message });
      }
    }
  }
}
