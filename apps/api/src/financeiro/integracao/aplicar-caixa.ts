/**
 * O financeiro do caixa **gravado** (Fase 4, F4-B16; ERP 14.10; SYNC 10.1, 10.3; F4-Q1 = D8, F4-Q3 = D296; README da
 * API › decisão 324): lê do banco o que os geradores puros pedem (`financeiroDaSessao` e `financeiroDoMovimentoCaixa`),
 * chama o gerador e aplica pelo núcleo (`criarConta`, `baixarParcela`, `transferir` e `estornarTransferencia`, com a
 * marca da integração). O mesmo padrão do financeiro da venda (`aplicarFinanceiroDaVenda`, F4-B15b):
 *
 * - **A chave** `financeiro.integracao_ligada` desligada (o padrão): nada. Com `por_venda`, a sessão não consolida
 *   (cada venda lançou o seu), mas os movimentos da gaveta lançam do mesmo jeito.
 * - **O savepoint** próprio (`financeiro_sessao`, `financeiro_movimento`): a recusa do núcleo desfaz só o financeiro, e
 *   o evento (o fechamento, a sangria) fica gravado; o erro que não é de dado propaga.
 * - **Pendente**: nada lançado, e o `FINANCEIRO_PENDENTE` (crítico) aberto na **sessão** (`entidade = 'sessoes_caixa'`,
 *   o link do Dashboard vai à conferência dela): um para a consolidação (`financeiro_pendente_sessao:<sessão>`) e um por
 *   movimento (`financeiro_pendente_movimento:<movimento>`, o id em `dados`). Fecha sozinho quando uma aplicação
 *   seguinte gera ou quando não há mais o que lançar: o da consolidação, com a venda atrasada da sessão ou o retroativo
 *   do F4-B19; o do movimento, só com o retroativo ou o cancelamento do movimento (nenhuma venda relança a abertura, a
 *   sangria ou o reforço), e a mensagem de cada um diz isso.
 * - **Idempotente**: a sessão gera só o que falta (as contas já gravadas entram no gerador); a transferência é única
 *   pelo `movimento_caixa` (`origem`, `origem_id`, `natureza`), e o estorno, pelo `estorno_de_id`.
 * - **Travas**: a linha da sessão (`for no key update`) antes de ler as vendas: a consolidação do fechamento forçado e
 *   a venda atrasada do mesmo turno (que também a trava, em `aplicarFinanceiroDaVenda`) se enfileiram, e a que vem
 *   depois vê as contas da outra. Quem põe em série dois caixas da mesma loja fechando ao mesmo tempo é a 7300001, que
 *   todo caminho que consolida já tem presa (o push, a revogação, o heartbeat e a ativação do substituto): a trava das
 *   contas correntes da sessão, juntas e em ordem de id antes das baixas, é uma defesa a mais para um caminho futuro
 *   sem ela (as duas consolidações esperariam uma pela outra na "Caixa – loja" em vez de se travarem). Nenhuma conta da
 *   sessão tem pessoa: a 7300001 não é pedida por aqui.
 */
import {
  ALERTA_FINANCEIRO_PENDENTE,
  CHAVE_CONTA_DESTINO_SANGRIA,
  CHAVE_INTEGRACAO_LIGADA,
} from '@genesis/shared';
import { sql } from 'drizzle-orm';
import { AuditoriaService, type OrigemAcao } from '../../auditoria/auditoria.service.js';
import { lerConfiguracao } from '../../configuracoes/valores.js';
import { gravarAlerta } from '../../sync/handlers/comum.js';
import type { DbEmpresa } from '../../tenancy/tenancy.js';
import { baixarParcela } from '../baixas.js';
import { INTEGRACAO_FINANCEIRA, reais, type DepsFinanceiro } from '../comum.js';
import { estornarTransferencia, transferir } from '../contas-correntes.js';
import { criarConta } from '../lancamentos.js';
import { lerCaixaLoja, lerFormas, lerPlanoGorjetas, recusaDeDado } from './aplicar.js';
import {
  ehMovimentoCaixaFinanceiro,
  financeiroDoMovimentoCaixa,
  type FinanceiroDoMovimento,
  type PendenciaMovimento,
} from './movimentos-caixa.js';
import type { PendenciaQuebraSobra } from './quebra-sobra.js';
import {
  financeiroDaSessao,
  type AnotacaoSessao,
  type FinanceiroDaSessao,
  type PagamentoDaSessao,
  type SessaoDoFinanceiro,
} from './sessao.js';
import type { ConsolidacaoVendasQuitadas, ContaCorrenteDoFinanceiro, PendenciaVenda } from './venda.js';

const minusculo = (v: string) => v.toLowerCase();
const dois = (n: number) => String(n).padStart(2, '0');
const ROTULO_MOVIMENTO: Record<string, string> = {
  abertura: 'a abertura',
  reforco: 'o reforço',
  sangria: 'a sangria',
  sangria_fechamento: 'a sangria do fechamento',
};

export interface OpcoesFinanceiroCaixa {
  /** A origem das linhas gravadas (o operador do evento no push, `sistema` no fechamento forçado). */
  origem: OrigemAcao;
}

/** A chave de deduplicação do `FINANCEIRO_PENDENTE` da consolidação da sessão. */
export const chaveFinanceiroPendenteSessao = (sessaoId: string) =>
  `financeiro_pendente_sessao:${minusculo(sessaoId)}`;
/** A chave de deduplicação do `FINANCEIRO_PENDENTE` de um movimento da gaveta (a sangria, o reforço, a abertura). */
export const chaveFinanceiroPendenteMovimento = (movimentoId: string) =>
  `financeiro_pendente_movimento:${minusculo(movimentoId)}`;

/**
 * A pendência do gerador ou a recusa do núcleo no meio da gravação (`nucleo_recusou`). Também a da quebra/sobra do
 * fechamento (F4-B18), que abre o alerta na sessão pelo `alertarSessao`.
 */
export type PendenciaFinanceiroCaixa =
  | PendenciaVenda
  | PendenciaMovimento
  | PendenciaQuebraSobra
  | { motivo: 'nucleo_recusou'; mensagem: string; codigo: string };

export interface ContaDaSessao {
  id: string;
  codigo: number;
  origemItem: string;
}

export type ResultadoFinanceiroSessao =
  | { situacao: 'desligada' }
  /** A sessão não consolida: `por_venda`, ou ainda aberta (consolida no fechamento). */
  | { situacao: 'nada'; motivo: 'por_venda' | 'sessao_aberta' }
  | {
      situacao: 'gerado';
      /** As contas criadas agora (vazio quando a sessão já estava em dia). */
      contas: ContaDaSessao[];
      anotacoes: AnotacaoSessao[];
      pendenteFechado: boolean;
    }
  | { situacao: 'pendente'; pendencias: PendenciaFinanceiroCaixa[]; alertaNovo: boolean };

export type ResultadoFinanceiroMovimento =
  | { situacao: 'desligada' }
  | { situacao: 'nada'; motivo: string; pendenteFechado: boolean }
  | {
      situacao: 'transferido';
      saidaId: string;
      entradaId: string;
      criada: boolean;
      pendenteFechado: boolean;
    }
  | { situacao: 'estornado'; movimentoIds: string[]; estornada: boolean; pendenteFechado: boolean }
  | { situacao: 'pendente'; pendencias: PendenciaFinanceiroCaixa[]; alertaNovo: boolean };

const deps = (opcoes: OpcoesFinanceiroCaixa): DepsFinanceiro => ({
  auditoria: new AuditoriaService(),
  origem: opcoes.origem,
  integracao: INTEGRACAO_FINANCEIRA,
});

const ligada = async (tx: DbEmpresa) =>
  (await lerConfiguracao<boolean>(tx, CHAVE_INTEGRACAO_LIGADA)) === true;

/** A consolidação das quitadas da loja (a chave é da empresa e fica fixa depois de ligada a integração). */
export async function consolidacaoDaLoja(tx: DbEmpresa, lojaId: string): Promise<ConsolidacaoVendasQuitadas> {
  return (
    (await lerConfiguracao<ConsolidacaoVendasQuitadas>(
      tx,
      'financeiro.consolidar_vendas_quitadas',
      lojaId,
    )) ?? 'por_sessao'
  );
}

/** Fecha o `FINANCEIRO_PENDENTE` aberto pela chave. Devolve se fechou algum (também o do estorno, F4-B17). */
export async function fecharPendente(tx: DbEmpresa, chave: string, resolucao: string): Promise<boolean> {
  const { rows } = await tx.execute<{ id: string }>(sql`
    update alertas
       set resolvido_em = now(), resolucao = ${resolucao}, atualizado_em = now()
     where tipo = ${ALERTA_FINANCEIRO_PENDENTE} and chave_deduplicacao = ${chave}
       and resolvido_em is null and excluido_em is null
    returning id`);
  return rows.length > 0;
}

interface SessaoLida extends SessaoDoFinanceiro {
  status: string;
}

/** A sessão, travada (`for no key update`) para a consolidação e a venda atrasada se enfileirarem. */
export function travarSessaoDoFinanceiro(tx: DbEmpresa, sessaoId: string): Promise<SessaoLida | null> {
  return lerSessaoDoFinanceiro(tx, sessaoId, true);
}

/**
 * A sessão como o gerador a lê; `travar` = `for no key update` (a aplicação). O conferir do F4-B19b lê sem trava (a
 * transação dele é só leitura).
 */
export async function lerSessaoDoFinanceiro(
  tx: DbEmpresa,
  sessaoId: string,
  travar: boolean,
): Promise<SessaoLida | null> {
  const { rows } = await tx.execute<{
    id: string;
    loja_id: string;
    loja_codigo: number;
    numero_caixa: number;
    dia_operacional: string;
    status: string;
  }>(sql`
    select s.id, s.loja_id, l.codigo as loja_codigo, s.numero_caixa, s.dia_operacional::text as dia_operacional,
           s.status
      from sessoes_caixa s join lojas l on l.id = s.loja_id
     where s.id = ${minusculo(sessaoId)} and s.excluido_em is null
       ${travar ? sql`for no key update of s` : sql``}`);
  const r = rows[0];
  if (!r) return null;
  return {
    id: r.id,
    lojaId: r.loja_id,
    lojaCodigo: Number(r.loja_codigo),
    numeroCaixa: Number(r.numero_caixa),
    diaOperacional: r.dia_operacional,
    status: r.status,
  };
}

/**
 * Consolida a sessão **fechada** (ver o cabeçalho e o `financeiroDaSessao`): as contas que faltam por forma, quitadas
 * no dia operacional. Chamada no `caixa.fechado`, no fechamento forçado pela nuvem e pela venda que chega depois do
 * fechamento (a complementar). A sessão aberta não consolida.
 */
export async function aplicarFinanceiroDaSessao(
  tx: DbEmpresa,
  sessaoId: string,
  opcoes: OpcoesFinanceiroCaixa,
): Promise<ResultadoFinanceiroSessao> {
  if (!(await ligada(tx))) return { situacao: 'desligada' };
  const sessao = await travarSessaoDoFinanceiro(tx, sessaoId);
  if (!sessao) throw new Error(`Financeiro da sessão: sessão ${sessaoId} não existe`);
  if ((await consolidacaoDaLoja(tx, sessao.lojaId)) === 'por_venda')
    return { situacao: 'nada', motivo: 'por_venda' };
  if (sessao.status !== 'fechada') return { situacao: 'nada', motivo: 'sessao_aberta' };

  const resultado = await planejarFinanceiroDaSessao(tx, sessao, { contasGravadas: true });
  if (resultado.situacao === 'pendente') return pendenteDaSessao(tx, sessao, resultado.pendencias);

  const d = deps(opcoes);
  const contas: ContaDaSessao[] = [];
  await tx.execute(sql.raw('savepoint financeiro_sessao'));
  try {
    const correntes = [...new Set(resultado.contas.map((c) => c.baixa.contaCorrenteId!))].sort();
    if (correntes.length)
      await tx.execute(sql`
        select id from contas_correntes where id = any(${`{${correntes.join(',')}}`}::uuid[])
         order by id for update`);
    for (const l of resultado.contas) {
      const criada = await criarConta(tx, d, l.conta);
      if (criada.criada) await baixarParcela(tx, d, criada.parcelaIds[0]!, l.baixa);
      contas.push({ id: criada.id, codigo: criada.codigo, origemItem: l.conta.origemItem ?? '' });
    }
    await tx.execute(sql.raw('release savepoint financeiro_sessao'));
  } catch (e) {
    const recusa = recusaDeDado(e);
    if (!recusa) throw e;
    await tx.execute(sql.raw('rollback to savepoint financeiro_sessao'));
    return pendenteDaSessao(tx, sessao, [
      {
        motivo: 'nucleo_recusou',
        mensagem: `O financeiro recusou o lançamento da sessão: ${recusa.mensagem}`,
        codigo: recusa.codigo,
      },
    ]);
  }
  const pendenteFechado = await fecharPendente(
    tx,
    chaveFinanceiroPendenteSessao(sessao.id),
    'O financeiro da sessão de caixa foi gerado.',
  );
  return { situacao: 'gerado', contas, anotacoes: resultado.anotacoes, pendenteFechado };
}

/**
 * O financeiro esperado da sessão fechada (a leitura do que o `financeiroDaSessao` pede e o gerador), sem gravar.
 * `contasGravadas` = o que falta (a aplicação, com as contas já gravadas no gerador); sem elas, a sessão inteira (o
 * conferir do F4-B19b, que compara os totais por forma × conta corrente).
 */
export async function planejarFinanceiroDaSessao(
  tx: DbEmpresa,
  sessao: SessaoDoFinanceiro,
  opcoes: { contasGravadas: boolean },
): Promise<FinanceiroDaSessao> {
  // As vendas finalizadas da sessão, canceladas ou não (a forma B, em andamento, não tem `finalizada_em`).
  const { rows: linhas } = await tx.execute<{
    id: string;
    venda_id: string;
    venda_status: string;
    forma_pagamento_id: string;
    descricao_forma: string;
    tipo_forma: string;
    valor: string;
    troco: string;
    valor_taxa_servico: string;
    status: string | null;
    lanca_quitada: boolean;
    transferido: boolean;
  }>(sql`
    select pv.id, pv.venda_id, v.status as venda_status, pv.forma_pagamento_id, pv.descricao_forma, pv.tipo_forma,
           pv.valor::text as valor, pv.troco::text as troco, pv.valor_taxa_servico::text as valor_taxa_servico,
           pv.status, pv.lanca_quitada,
           exists (select 1 from pagamentos_venda q
                    where q.transferido_de_id = pv.id and q.venda_id <> pv.venda_id and q.excluido_em is null)
             as transferido
      from vendas v
      join pagamentos_venda pv on pv.venda_id = v.id and pv.excluido_em is null
     where v.sessao_caixa_id = ${sessao.id} and v.finalizada_em is not null and v.excluido_em is null
     order by pv.id`);
  const pagamentos: PagamentoDaSessao[] = linhas.map((r) => ({
    id: r.id,
    vendaId: r.venda_id,
    vendaStatus: r.venda_status,
    formaPagamentoId: r.forma_pagamento_id,
    descricaoForma: r.descricao_forma,
    tipoForma: r.tipo_forma,
    valor: r.valor,
    troco: r.troco,
    valorTaxaServico: r.valor_taxa_servico,
    status: r.status,
    lancaQuitada: r.lanca_quitada,
  }));
  const formas = await lerFormas(
    tx,
    pagamentos.map((p) => p.formaPagamentoId),
  );
  const { rows: gravadas } = opcoes.contasGravadas
    ? await tx.execute<{ origem_item: string; valor_total: string }>(sql`
        select origem_item, valor_total::text as valor_total from contas_financeiras
         where origem = 'sessao_caixa' and origem_id = ${sessao.id} and excluido_em is null`)
    : { rows: [] };
  return financeiroDaSessao(sessao, pagamentos, formas, {
    caixaLoja: await lerCaixaLoja(tx, sessao.lojaId),
    planoGorjetas: await lerPlanoGorjetas(tx),
    pagamentosTransferidos: new Set(linhas.filter((r) => r.transferido).map((r) => minusculo(r.id))),
    contasGravadas: gravadas.map((g) => ({ origemItem: g.origem_item, valorTotal: g.valor_total })),
  });
}

/**
 * O que completa o lançamento depois de corrigido o cadastro, na mensagem do alerta. A consolidação: o reprocessamento
 * (F4-B19) ou uma venda desta sessão que chegue depois do fechamento (a complementar refaz a sessão inteira). O
 * movimento da gaveta: só o reprocessamento (nenhuma venda relança a abertura, a sangria ou o reforço).
 */
const ORIENTACAO_SESSAO =
  'Corrija o cadastro indicado: o reprocessamento do financeiro lança as contas da sessão depois (uma venda desta ' +
  'sessão que chegar atrasada também completa).';
const ORIENTACAO_MOVIMENTO =
  'Corrija o cadastro indicado: o reprocessamento do financeiro lança o movimento depois (as vendas da sessão não o ' +
  'relançam).';

/**
 * O `FINANCEIRO_PENDENTE` da sessão (crítico; o link do Dashboard vai à conferência dela). Também o da troca e do resgate
 * do vale em dinheiro (F4-B17), que saíram da gaveta da sessão.
 */
export async function alertarSessao(
  tx: DbEmpresa,
  sessao: { id: string; lojaId: string; numeroCaixa: number; diaOperacional: string },
  chave: string,
  titulo: string,
  orientacao: string,
  pendencias: PendenciaFinanceiroCaixa[],
  dados: Record<string, unknown> = {},
): Promise<boolean> {
  const motivos = [...new Set(pendencias.map((p) => p.mensagem))];
  return gravarAlerta(tx, {
    tipo: ALERTA_FINANCEIRO_PENDENTE,
    severidade: 'critico',
    titulo: titulo.slice(0, 150),
    mensagem: `O caixa foi aceito, mas o financeiro dele não foi lançado: ${motivos.join(' ')} ${orientacao}`,
    lojaId: sessao.lojaId,
    entidade: 'sessoes_caixa',
    registroId: minusculo(sessao.id),
    dados: {
      sessao_caixa_id: minusculo(sessao.id),
      numero_caixa: sessao.numeroCaixa,
      dia_operacional: sessao.diaOperacional,
      ...dados,
      pendencias,
    },
    chaveDeduplicacao: chave,
  });
}

async function pendenteDaSessao(
  tx: DbEmpresa,
  sessao: SessaoDoFinanceiro,
  pendencias: PendenciaFinanceiroCaixa[],
): Promise<ResultadoFinanceiroSessao> {
  const alertaNovo = await alertarSessao(
    tx,
    sessao,
    chaveFinanceiroPendenteSessao(sessao.id),
    `Caixa ${dois(sessao.numeroCaixa)} de ${sessao.diaOperacional}: as contas da sessão não foram geradas. ` +
      'Corrija o cadastro indicado.',
    ORIENTACAO_SESSAO,
    pendencias,
  );
  return { situacao: 'pendente', pendencias, alertaNovo };
}

/**
 * O dinheiro que o turno anterior do mesmo caixa deixou na gaveta, para a abertura (F4-Q3): na troca de turno, o
 * `valor_caixa` do fechamento da sessão anterior (sem ele, o valor recebido, e sem os dois, o fundo inteiro: nada
 * lança); fora dela, o `valor_caixa` do fechamento da sessão anterior do mesmo caixa (zero quando zerou o caixa), e zero
 * sem sessão anterior ou com a anterior fechada pela nuvem sem o fechamento do operador (o cofre mandou o fundo).
 */
async function deixadoPeloTurnoAnterior(
  tx: DbEmpresa,
  s: {
    id: string;
    caixa_id: string;
    aberta_em: Date | string;
    sessao_anterior_id: string | null;
    valor_recebido_anterior: string | null;
  },
  fundo: string,
): Promise<string> {
  if (s.sessao_anterior_id) {
    const { rows } = await tx.execute<{ valor_caixa: string }>(sql`
      select valor_caixa::text as valor_caixa from fechamentos_caixa
       where sessao_caixa_id = ${s.sessao_anterior_id} and excluido_em is null`);
    return rows[0]?.valor_caixa ?? s.valor_recebido_anterior ?? fundo;
  }
  const { rows } = await tx.execute<{ valor_caixa: string | null }>(sql`
    select f.valor_caixa::text as valor_caixa
      from sessoes_caixa a
      left join fechamentos_caixa f on f.sessao_caixa_id = a.id and f.excluido_em is null
     where a.caixa_id = ${s.caixa_id} and a.id <> ${s.id} and a.excluido_em is null
       and (a.aberta_em, a.id) < (${s.aberta_em instanceof Date ? s.aberta_em.toISOString() : s.aberta_em}::timestamptz,
                                  ${s.id}::uuid)
     order by a.aberta_em desc, a.id desc
     limit 1`);
  return rows[0]?.valor_caixa ?? '0.00';
}

/** O movimento da gaveta lido e o financeiro esperado dele (`planejarFinanceiroDoMovimento`). */
export interface MovimentoPlanejado {
  m: {
    id: string;
    tipo: string;
    valor: string;
    cancelado: boolean;
    numero_caixa: number;
    loja_id: string;
    sessao_id: string;
    dia_operacional: string;
  };
  resultado: FinanceiroDoMovimento;
  sessao: { id: string; lojaId: string; numeroCaixa: number; diaOperacional: string };
}

/**
 * Lê o movimento da gaveta (com `travar`, `for update`, a aplicação) e chama o gerador, sem gravar; `null` no tipo que
 * não lança (o `venda`, a `devolucao_troca`, que é da troca). O conferir do F4-B19b lê sem trava.
 */
export async function planejarFinanceiroDoMovimento(
  tx: DbEmpresa,
  movimentoId: string,
  opcoes: { travar: boolean },
): Promise<MovimentoPlanejado | null> {
  const { rows } = await tx.execute<{
    id: string;
    tipo: string;
    valor: string;
    cancelado: boolean;
    numero_caixa: number;
    loja_id: string;
    sessao_id: string;
    caixa_id: string;
    aberta_em: Date | string;
    dia_operacional: string;
    sessao_anterior_id: string | null;
    valor_recebido_anterior: string | null;
  }>(sql`
    select m.id, m.tipo, m.valor::text as valor, m.cancelado, m.numero_caixa, m.loja_id, s.id as sessao_id,
           s.caixa_id, s.aberta_em, s.dia_operacional::text as dia_operacional, s.sessao_anterior_id,
           s.valor_recebido_anterior::text as valor_recebido_anterior
      from movimentos_caixa m join sessoes_caixa s on s.id = m.sessao_caixa_id
     where m.id = ${minusculo(movimentoId)}
       ${opcoes.travar ? sql`for update of m` : sql``}`);
  const m = rows[0];
  if (!m) throw new Error(`Financeiro do caixa: movimento ${movimentoId} não existe`);
  if (!ehMovimentoCaixaFinanceiro(m.tipo)) return null;

  const destinoId = await lerConfiguracao<string>(tx, CHAVE_CONTA_DESTINO_SANGRIA, m.loja_id);
  let contaDestino: ContaCorrenteDoFinanceiro | null = null;
  if (destinoId) {
    const { rows: d } = await tx.execute<{ id: string; ativa: boolean }>(sql`
      select id, ativa from contas_correntes where id = ${minusculo(destinoId)} and excluido_em is null`);
    contaDestino = d[0] ? { id: d[0].id, ativa: d[0].ativa } : null;
  }
  const resultado = financeiroDoMovimentoCaixa(
    { id: m.id, tipo: m.tipo, valor: m.valor, cancelado: m.cancelado, numeroCaixa: Number(m.numero_caixa) },
    {
      lojaId: m.loja_id,
      diaOperacional: m.dia_operacional,
      caixaLoja: await lerCaixaLoja(tx, m.loja_id),
      contaDestino,
      contaDestinoExcluida: !!destinoId && !contaDestino,
      deixadoPeloTurnoAnterior:
        m.tipo === 'abertura'
          ? await deixadoPeloTurnoAnterior(
              tx,
              // A sessão do movimento (o `id` da linha é o do movimento, não o da sessão).
              {
                id: m.sessao_id,
                caixa_id: m.caixa_id,
                aberta_em: m.aberta_em,
                sessao_anterior_id: m.sessao_anterior_id,
                valor_recebido_anterior: m.valor_recebido_anterior,
              },
              m.valor,
            )
          : '0.00',
    },
  );
  const sessao = {
    id: m.sessao_id,
    lojaId: m.loja_id,
    numeroCaixa: Number(m.numero_caixa),
    diaOperacional: m.dia_operacional,
  };
  return { m, resultado, sessao };
}

/**
 * O financeiro de um movimento da gaveta (a abertura, a sangria, a sangria de fechamento, o reforço; ver o
 * `financeiroDoMovimentoCaixa`): a transferência com a conta de destino da sangria da loja, gravada uma vez, e o estorno
 * dela quando o movimento foi cancelado. Grava o `movimentos_caixa.movimento_conta_corrente_id` (o lado da "Caixa –
 * loja").
 */
export async function aplicarFinanceiroDoMovimento(
  tx: DbEmpresa,
  movimentoId: string,
  opcoes: OpcoesFinanceiroCaixa,
): Promise<ResultadoFinanceiroMovimento> {
  if (!(await ligada(tx))) return { situacao: 'desligada' };
  const planejado = await planejarFinanceiroDoMovimento(tx, movimentoId, { travar: true });
  if (!planejado) return { situacao: 'nada', motivo: 'tipo_sem_financeiro', pendenteFechado: false };
  const { m, resultado, sessao } = planejado;
  const chave = chaveFinanceiroPendenteMovimento(m.id);
  const pendente = async (pendencias: PendenciaFinanceiroCaixa[]): Promise<ResultadoFinanceiroMovimento> => ({
    situacao: 'pendente',
    pendencias,
    alertaNovo: await alertarSessao(
      tx,
      sessao,
      chave,
      `Caixa ${dois(sessao.numeroCaixa)} de ${sessao.diaOperacional}: ${ROTULO_MOVIMENTO[m.tipo] ?? m.tipo} de ` +
        `${reais(m.valor)} não entrou na conta corrente. Corrija o cadastro indicado.`,
      ORIENTACAO_MOVIMENTO,
      pendencias,
      { movimento_caixa_id: m.id, tipo_movimento: m.tipo, valor: m.valor },
    ),
  });
  if (resultado.situacao === 'nada')
    return {
      situacao: 'nada',
      motivo: resultado.motivo,
      pendenteFechado: await fecharPendente(tx, chave, 'O movimento do caixa não tem mais o que lançar.'),
    };
  if (resultado.situacao === 'pendente') return pendente(resultado.pendencias);

  const d = deps(opcoes);
  await tx.execute(sql.raw('savepoint financeiro_movimento'));
  try {
    if (resultado.situacao === 'estornar') {
      const e = await estornarTransferencia(tx, d, {
        origem: resultado.origem,
        origemId: m.id,
        data: m.dia_operacional,
        descricao: `Estorno do movimento cancelado no caixa ${dois(sessao.numeroCaixa)}`,
      });
      await tx.execute(sql.raw('release savepoint financeiro_movimento'));
      const pendenteFechado = await fecharPendente(tx, chave, 'O movimento do caixa foi cancelado.');
      return { situacao: 'estornado', movimentoIds: e.movimentoIds, estornada: e.estornada, pendenteFechado };
    }
    const t = resultado.transferencia;
    const g = await transferir(tx, d, t);
    const ladoCaixa = t.ladoCaixaLoja === 'saida' ? g.saidaId : g.entradaId;
    await tx.execute(sql`
      update movimentos_caixa set movimento_conta_corrente_id = ${ladoCaixa}
       where id = ${m.id} and movimento_conta_corrente_id is distinct from ${ladoCaixa}`);
    await tx.execute(sql.raw('release savepoint financeiro_movimento'));
    const pendenteFechado = await fecharPendente(
      tx,
      chave,
      'O movimento do caixa foi lançado na conta corrente.',
    );
    return {
      situacao: 'transferido',
      saidaId: g.saidaId,
      entradaId: g.entradaId,
      criada: g.criada,
      pendenteFechado,
    };
  } catch (e) {
    const recusa = recusaDeDado(e);
    if (!recusa) throw e;
    await tx.execute(sql.raw('rollback to savepoint financeiro_movimento'));
    return pendente([
      {
        motivo: 'nucleo_recusou',
        mensagem: `O financeiro recusou o lançamento do movimento do caixa: ${recusa.mensagem}`,
        codigo: recusa.codigo,
      },
    ]);
  }
}

/** O que o financeiro da sessão fez, para o resultado do evento (vazio com a chave desligada ou sem o que fazer). */
export function resumoFinanceiroDaSessao(r: ResultadoFinanceiroSessao): Record<string, unknown> | undefined {
  if (r.situacao === 'desligada' || r.situacao === 'nada') return undefined;
  if (r.situacao === 'pendente')
    return { pendente: true, motivos: [...new Set(r.pendencias.map((p) => p.motivo))] };
  return {
    contas: r.contas.map((c) => c.id),
    ...(r.pendenteFechado ? { pendente_fechado: true } : {}),
  };
}

/** O que o financeiro do movimento fez, para o resultado do evento (vazio com a chave desligada ou sem o que fazer). */
export function resumoFinanceiroDoMovimento(
  r: ResultadoFinanceiroMovimento,
): Record<string, unknown> | undefined {
  if (r.situacao === 'desligada' || (r.situacao === 'nada' && !r.pendenteFechado)) return undefined;
  if (r.situacao === 'pendente')
    return { pendente: true, motivos: [...new Set(r.pendencias.map((p) => p.motivo))] };
  if (r.situacao === 'nada') return { pendente_fechado: true };
  if (r.situacao === 'estornado')
    return r.movimentoIds.length || r.pendenteFechado
      ? { estorno: r.movimentoIds, ...(r.pendenteFechado ? { pendente_fechado: true } : {}) }
      : undefined;
  return {
    transferencia: [r.saidaId, r.entradaId],
    ...(r.pendenteFechado ? { pendente_fechado: true } : {}),
  };
}
