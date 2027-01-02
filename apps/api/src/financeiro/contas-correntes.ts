/**
 * O dinheiro nas contas correntes (ERP 14.7; MD 3.9.2, 3.9.3; Fase 4, F4-B3; README da API › decisão 310): o
 * movimento (`movimentos_conta_corrente`, imutável: corrigir é estornar) e a projeção `contas_correntes.saldo_atual`,
 * que é `saldo_inicial + Σ movimentos com data_movimento ≥ data_saldo` (o movimento anterior à data do saldo aparece no
 * extrato, mas não conta). O saldo é mantido **na mesma transação** do movimento (`saldo_atual = saldo_atual ± x`, a
 * linha quente da "Caixa – loja"; plano › Padrões) e refeito inteiro pelo `recalcularSaldoContaCorrente` quando o
 * saldo inicial ou a data do saldo mudam (o cadastro da conta corrente, F4-B5).
 *
 * Travas: a linha da conta corrente, com `for update`, e na transferência as duas em ordem de id (duas transferências
 * cruzadas A → B e B → A não se travam). As contas correntes não descem ao caixa (`fn_versao_local`): nada aqui pede a
 * 7300001.
 *
 * Idempotência dos automáticos (plano › Padrões): o movimento com `origem_id` (a baixa, o `movimento_caixa` da sangria,
 * a devolução…) é único por (`origem`, `origem_id`, `natureza`); a mesma chave com o mesmo conteúdo devolve o que já
 * existe, e com outro conteúdo recusa com `FINANCEIRO_DIVERGENTE`.
 */
import {
  dec,
  decTexto,
  type NaturezaMovimentoContaCorrente,
  type OrigemMovimentoContaCorrente,
} from '@genesis/shared';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { uuidv7 } from 'uuidv7';
import { ErroApi } from '../comum/erros.js';
import { hojeNaLoja } from '../comum/fuso.js';
import { contasCorrentes, movimentosContaCorrente, planosContas } from '../database/empresa/schema/index.js';
import type { DbEmpresa } from '../tenancy/tenancy.js';
import {
  cortar,
  ehIntegracao,
  financeiroDivergente,
  LOCALIZACAO_CONTAS_CORRENTES,
  origemAutomatica,
  reais,
  regraFinanceira,
  usuarioDe,
  type DepsFinanceiro,
} from './comum.js';

/** Um movimento a gravar (MD 3.9.3). */
export interface NovoMovimento {
  id?: string;
  contaCorrenteId: string;
  dataMovimento: string;
  natureza: NaturezaMovimentoContaCorrente;
  /** > 0, em texto. */
  valor: string;
  descricao: string;
  planoContasId: string | null;
  lojaId: string | null;
  origem: OrigemMovimentoContaCorrente;
  origemId: string | null;
  transferenciaParId?: string | null;
  estornoDeId?: string | null;
  /**
   * No movimento inverso do estorno: a data do movimento estornado. Se ela é anterior à data do saldo da conta, o inverso
   * leva essa data e fica fora do saldo, como o original ficou (senão o estorno tiraria do saldo um valor que nunca
   * entrou nele); a partir da data do saldo, vale a `dataMovimento` (hoje).
   */
  dataOriginal?: string;
  /** Aceita a conta corrente inativa (o estorno sempre desfaz, mesmo depois de a conta ser inativada). */
  aceitaInativa?: boolean;
}

export interface MovimentoGravado {
  id: string;
  /** Falso quando a chave de idempotência já existia com o mesmo conteúdo. */
  criado: boolean;
}

/** As origens que só o gerador da integração lança (a sangria, o reforço e a abertura do caixa, a devolução). */
const ORIGENS_MOVIMENTO_INTEGRACAO: ReadonlySet<OrigemMovimentoContaCorrente> = new Set([
  'sangria',
  'reforco',
  'abertura',
  'devolucao',
]);

/**
 * A conta corrente travada para o movimento: a data do saldo (decide se o movimento conta), se está ativa e a loja (o
 * fuso da data não futura).
 */
async function travarContaCorrente(
  tx: DbEmpresa,
  id: string,
): Promise<{ id: string; descricao: string; ativa: boolean; lojaId: string | null; dataSaldo: string }> {
  const [c] = await tx
    .select({
      id: contasCorrentes.id,
      descricao: contasCorrentes.descricao,
      ativa: contasCorrentes.ativa,
      lojaId: contasCorrentes.lojaId,
      dataSaldo: contasCorrentes.dataSaldo,
    })
    .from(contasCorrentes)
    .where(and(eq(contasCorrentes.id, id), isNull(contasCorrentes.excluidoEm)))
    .for('update');
  if (!c)
    throw new ErroApi('VALIDACAO', 'A conta corrente não existe.', {
      campos: { contaCorrenteId: ['Escolha uma conta corrente'] },
    });
  return c;
}

/**
 * Grava um movimento e soma o valor ao `saldo_atual` da conta quando a data é a partir da data do saldo. A conta
 * corrente é travada aqui (quem trava duas, na transferência, já as travou em ordem de id antes). Com `origem_id`, a
 * mesma chave (`origem`, `origem_id`, `natureza`) com o mesmo conteúdo devolve o movimento que existe, sem somar de
 * novo. Sem auditoria (quem chama audita o documento: a baixa, a transferência, o lançamento manual).
 */
export async function gravarMovimento(
  tx: DbEmpresa,
  deps: DepsFinanceiro,
  m: NovoMovimento,
): Promise<MovimentoGravado> {
  if (!dec(m.valor).gt(0)) throw new Error('Movimento da conta corrente sem valor positivo');
  const conta = await travarContaCorrente(tx, m.contaCorrenteId);
  // O inverso de um movimento anterior à data do saldo leva a data dele (os dois fora do saldo, em qualquer recálculo).
  const dataMovimento =
    m.dataOriginal !== undefined && m.dataOriginal < conta.dataSaldo ? m.dataOriginal : m.dataMovimento;
  if (m.origemId) {
    const [existente] = await tx
      .select()
      .from(movimentosContaCorrente)
      .where(
        and(
          eq(movimentosContaCorrente.origem, m.origem),
          eq(movimentosContaCorrente.origemId, m.origemId),
          eq(movimentosContaCorrente.natureza, m.natureza),
        ),
      );
    if (existente) {
      const igual =
        existente.contaCorrenteId === m.contaCorrenteId &&
        existente.dataMovimento === dataMovimento &&
        dec(existente.valor).eq(dec(m.valor)) &&
        (existente.planoContasId ?? null) === (m.planoContasId ?? null);
      if (!igual)
        throw financeiroDivergente(`O movimento de ${m.origem} ${m.origemId} já existe com outro conteúdo.`, {
          movimento_id: existente.id,
        });
      return { id: existente.id, criado: false };
    }
  }
  if (!conta.ativa && !m.aceitaInativa)
    throw regraFinanceira('CONTA_CORRENTE_INATIVA', `A conta corrente ${conta.descricao} está inativa.`);
  const id = m.id ?? uuidv7();
  await tx.insert(movimentosContaCorrente).values({
    id,
    contaCorrenteId: m.contaCorrenteId,
    dataMovimento,
    natureza: m.natureza,
    valor: decTexto(m.valor, 2),
    descricao: cortar(m.descricao, 150),
    planoContasId: m.planoContasId,
    lojaId: m.lojaId,
    origem: m.origem,
    origemId: m.origemId,
    transferenciaParId: m.transferenciaParId ?? null,
    estornoDeId: m.estornoDeId ?? null,
    usuarioId: usuarioDe(deps),
  });
  const delta = m.natureza === 'entrada' ? decTexto(m.valor, 2) : decTexto(dec(m.valor).neg(), 2);
  await tx.execute(sql`
    update contas_correntes
       set saldo_atual = saldo_atual + case when ${dataMovimento}::date >= data_saldo then ${delta}::numeric else 0 end,
           atualizado_em = now()
     where id = ${m.contaCorrenteId}`);
  return { id, criado: true };
}

/** O saldo da conta corrente pela regra (`saldo_inicial + Σ movimentos com data ≥ data_saldo`) e o gravado. */
export interface SaldoContaCorrente {
  saldoInicial: string;
  dataSaldo: string;
  /** Pela regra, somando os movimentos. */
  saldoCalculado: string;
  /** A projeção gravada (`saldo_atual`). */
  saldoAtual: string;
}

export async function saldoContaCorrente(
  tx: DbEmpresa,
  contaCorrenteId: string,
): Promise<SaldoContaCorrente> {
  const { rows } = await tx.execute<{
    saldo_inicial: string;
    data_saldo: string;
    saldo_calculado: string;
    saldo_atual: string;
  }>(sql`
    select c.saldo_inicial::text, c.data_saldo::text, c.saldo_atual::text,
           (c.saldo_inicial + coalesce((
             select sum(case when m.natureza = 'entrada' then m.valor else -m.valor end)
               from movimentos_conta_corrente m
              where m.conta_corrente_id = c.id and m.data_movimento >= c.data_saldo), 0))::text as saldo_calculado
      from contas_correntes c where c.id = ${contaCorrenteId}`);
  const r = rows[0];
  if (!r) throw ErroApi.naoEncontrado('Conta corrente não encontrada.');
  return {
    saldoInicial: decTexto(r.saldo_inicial, 2),
    dataSaldo: r.data_saldo,
    saldoCalculado: decTexto(r.saldo_calculado, 2),
    saldoAtual: decTexto(r.saldo_atual, 2),
  };
}

/**
 * Refaz o `saldo_atual` pela regra (o cadastro da conta corrente chama depois de mudar o saldo inicial ou a data do
 * saldo: os movimentos antes da data nova saem do saldo, os de depois entram). Trava a linha; devolve o saldo novo.
 */
export async function recalcularSaldoContaCorrente(tx: DbEmpresa, contaCorrenteId: string): Promise<string> {
  await travarContaCorrente(tx, contaCorrenteId);
  const saldo = await saldoContaCorrente(tx, contaCorrenteId);
  if (!dec(saldo.saldoAtual).eq(dec(saldo.saldoCalculado)))
    await tx
      .update(contasCorrentes)
      .set({ saldoAtual: saldo.saldoCalculado, atualizadoEm: new Date() })
      .where(eq(contasCorrentes.id, contaCorrenteId));
  return saldo.saldoCalculado;
}

/**
 * A data não futura no fuso da loja da conta corrente (a "Caixa – loja"); a conta corrente sem loja (o banco, o cofre)
 * usa a loja informada no lançamento e, sem ela, o fuso da empresa.
 */
async function conferirDataNaoFutura(tx: DbEmpresa, data: string, lojaId: string | null): Promise<void> {
  const { rows } = await tx.execute<{ futura: boolean }>(
    sql`select ${data}::date > ${hojeNaLoja(lojaId)} as futura`,
  );
  if (rows[0]?.futura)
    throw new ErroApi('VALIDACAO', 'A data não pode ser futura.', { campos: { data: ['Data no futuro'] } });
}

/** O plano de um lançamento: analítico, ativo e não excluído (ERP 14.7, "crédito/débito com plano de contas"). */
async function conferirPlanoLancamento(
  tx: DbEmpresa,
  planoContasId: string,
): Promise<{ tipo: string; nome: string }> {
  const [p] = await tx
    .select({
      tipo: planosContas.tipo,
      nome: planosContas.nome,
      natureza: planosContas.natureza,
      ativo: planosContas.ativo,
    })
    .from(planosContas)
    .where(and(eq(planosContas.id, planoContasId), isNull(planosContas.excluidoEm)));
  if (!p || !p.ativo || p.natureza !== 'analitica')
    throw new ErroApi('VALIDACAO', 'Escolha um plano de contas analítico e ativo.', {
      campos: { planoContasId: ['Plano de contas analítico e ativo'] },
    });
  return p;
}

/**
 * O plano vale na loja do lançamento (`planos_contas_lojas`, MD 3.9.1: sem vínculo vale em todas; ERP 14.8): o plano
 * restrito a outras lojas é recusado, e no lançamento sem loja (a conta corrente da empresa) só o plano sem restrição
 * entra (senão a despesa de um plano que só vale na Loja 2 cairia na Loja 1 na DRE por loja). Os vínculos com loja
 * excluída não contam (como o `lojasDa` do plano de contas).
 */
export async function conferirPlanoNaLoja(
  tx: DbEmpresa,
  planoContasId: string,
  lojaId: string | null,
  mensagemLoja = 'Este plano de contas não vale na loja da conta corrente.',
): Promise<void> {
  const { rows } = await tx.execute<{ restrito: boolean; na_loja: boolean }>(sql`
    select count(*) > 0 as restrito, coalesce(bool_or(pl.loja_id = ${lojaId}::uuid), false) as na_loja
      from planos_contas_lojas pl
      join lojas lj on lj.id = pl.loja_id and lj.excluido_em is null
     where pl.plano_contas_id = ${planoContasId} and pl.excluido_em is null`);
  const r = rows[0]!;
  if (r.restrito && !r.na_loja)
    throw new ErroApi(
      'VALIDACAO',
      lojaId === null
        ? 'Este plano de contas vale só em algumas lojas: a conta corrente sem loja pede um plano que vale em todas.'
        : mensagemLoja,
      { campos: { planoContasId: ['Plano de contas não permitido na loja'] } },
    );
}

/** O lançamento direto numa conta corrente (ERP 14.7, "Lançamento manual"; a devolução em dinheiro, F4-B17). */
export interface Lancamento {
  contaCorrenteId: string;
  natureza: NaturezaMovimentoContaCorrente;
  valor: string;
  data: string;
  descricao: string;
  planoContasId: string;
  lojaId?: string | null;
  /** `manual` (a tela) ou `devolucao` (só o gerador, com a marca). */
  origem?: 'manual' | 'devolucao';
  /** O documento que move o dinheiro (obrigatório fora do manual: a chave de idempotência). */
  origemId?: string | null;
}

/**
 * Lança um crédito (entrada) ou débito (saída) direto na conta corrente, com plano analítico (ERP 14.7): o manual vem
 * da tela, com a data não futura; a devolução em dinheiro, só do gerador. A entrada pede plano de receita ou de valores
 * a repassar, e a saída, de despesa ou de valores a repassar, na manual, sempre com o plano permitido na loja da conta
 * (`conferirPlanoNaLoja`); o gerador usa o plano que a origem manda (a devolução de vendas é dedução de receita).
 * Auditoria `criar` no movimento, só sem a marca da integração.
 */
export async function lancarMovimento(
  tx: DbEmpresa,
  deps: DepsFinanceiro,
  l: Lancamento,
): Promise<MovimentoGravado> {
  const origem = l.origem ?? 'manual';
  if (ORIGENS_MOVIMENTO_INTEGRACAO.has(origem) && !ehIntegracao(deps))
    throw origemAutomatica(
      'O movimento da devolução é lançado pelo cancelamento ou pela devolução da venda.',
    );
  if (origem !== 'manual' && !l.origemId) throw new Error('Movimento automático sem origem_id');
  if (!dec(l.valor).gt(0))
    throw new ErroApi('VALIDACAO', 'O valor precisa ser maior que zero.', {
      campos: { valor: ['Valor > 0'] },
    });
  const plano = await conferirPlanoLancamento(tx, l.planoContasId);
  if (origem === 'manual') {
    const esperado = l.natureza === 'entrada' ? 'receita' : 'despesa';
    if (plano.tipo !== esperado && plano.tipo !== 'passivo')
      throw new ErroApi(
        'VALIDACAO',
        l.natureza === 'entrada'
          ? 'O crédito na conta pede um plano de receita (ou de valores a repassar).'
          : 'O débito na conta pede um plano de despesa (ou de valores a repassar).',
        { campos: { planoContasId: ['Plano de contas do tipo do lançamento'] } },
      );
    const conta = await travarContaCorrente(tx, l.contaCorrenteId);
    const lojaDoLancamento = conta.lojaId ?? l.lojaId ?? null;
    await conferirPlanoNaLoja(tx, l.planoContasId, lojaDoLancamento);
    await conferirDataNaoFutura(tx, l.data, lojaDoLancamento);
  }
  const movimento = await gravarMovimento(tx, deps, {
    contaCorrenteId: l.contaCorrenteId,
    dataMovimento: l.data,
    natureza: l.natureza,
    valor: l.valor,
    descricao: l.descricao,
    planoContasId: l.planoContasId,
    lojaId: l.lojaId ?? null,
    origem,
    origemId: origem === 'manual' ? null : l.origemId!,
  });
  // O movimento do gerador (a devolução) é auditado no documento de origem, não aqui (decisão 310).
  if (movimento.criado && !ehIntegracao(deps))
    await deps.auditoria.registrar(tx, deps.origem, {
      acao: 'criar',
      entidade: 'movimentos_conta_corrente',
      registroId: movimento.id,
      localizacao: LOCALIZACAO_CONTAS_CORRENTES,
      lojaId: l.lojaId ?? null,
      descricao: `${l.natureza === 'entrada' ? 'Crédito' : 'Débito'} de ${reais(decTexto(l.valor, 2))} lançado (${origem}): ${l.descricao}`,
      depois: {
        conta_corrente_id: l.contaCorrenteId,
        natureza: l.natureza,
        valor: decTexto(l.valor, 2),
        data_movimento: l.data,
        plano_contas_id: l.planoContasId,
        origem,
        origem_id: origem === 'manual' ? null : l.origemId,
      },
    });
  return movimento;
}

/** A transferência entre contas correntes (ERP 14.7; a sangria, o reforço e a abertura do caixa, F4-B16). */
export interface Transferencia {
  origemContaId: string;
  destinoContaId: string;
  valor: string;
  data: string;
  descricao: string;
  lojaId?: string | null;
  /** `transferencia` (a tela) ou a do caixa (só o gerador, com a marca). */
  origem?: 'transferencia' | 'sangria' | 'reforco' | 'abertura';
  /** O `movimento_caixa` da sangria, do reforço ou da abertura (a chave de idempotência dos dois lados). */
  origemId?: string | null;
}

export interface TransferenciaGravada {
  saidaId: string;
  entradaId: string;
  criada: boolean;
}

/**
 * Dois movimentos ligados (ERP 14.7; MD 3.9.3): a **saída** da conta de origem, gravada primeiro, e a **entrada** na de
 * destino, com `transferencia_par_id` apontando a saída (o primeiro não muda depois de gravado). Sem plano de contas:
 * não é receita nem despesa ("não afeta o Financeiro geral"). As duas contas são travadas em ordem de id. A da tela
 * tem a data não futura; as do caixa são idempotentes pelo `movimento_caixa` (os dois lados com o mesmo `origem_id`,
 * naturezas diferentes). Auditoria `transferir`, só sem a marca da integração.
 */
export async function transferir(
  tx: DbEmpresa,
  deps: DepsFinanceiro,
  t: Transferencia,
): Promise<TransferenciaGravada> {
  const origem = t.origem ?? 'transferencia';
  if (origem !== 'transferencia' && !ehIntegracao(deps))
    throw origemAutomatica('A transferência do caixa é lançada pela sangria, pelo reforço ou pela abertura.');
  if (origem !== 'transferencia' && !t.origemId) throw new Error('Transferência automática sem origem_id');
  if (t.origemContaId === t.destinoContaId)
    throw new ErroApi('VALIDACAO', 'A conta de origem e a de destino são a mesma.', {
      campos: { destinoContaId: ['Escolha outra conta'] },
    });
  if (!dec(t.valor).gt(0))
    throw new ErroApi('VALIDACAO', 'O valor precisa ser maior que zero.', {
      campos: { valor: ['Valor > 0'] },
    });
  // As duas em ordem de id, antes de qualquer movimento: a transferência cruzada espera em vez de travar.
  const ids = [t.origemContaId, t.destinoContaId].sort();
  const travadas = await tx
    .select({ id: contasCorrentes.id, lojaId: contasCorrentes.lojaId })
    .from(contasCorrentes)
    .where(and(inArray(contasCorrentes.id, ids), isNull(contasCorrentes.excluidoEm)))
    .orderBy(contasCorrentes.id)
    .for('update');
  if (travadas.length !== 2) throw new ErroApi('VALIDACAO', 'A conta corrente não existe.');
  if (origem === 'transferencia') {
    const daOrigem = travadas.find((c) => c.id === t.origemContaId)!;
    await conferirDataNaoFutura(tx, t.data, daOrigem.lojaId ?? t.lojaId ?? null);
  }
  const origemId = origem === 'transferencia' ? null : t.origemId!;
  const saida = await gravarMovimento(tx, deps, {
    contaCorrenteId: t.origemContaId,
    dataMovimento: t.data,
    natureza: 'saida',
    valor: t.valor,
    descricao: t.descricao,
    planoContasId: null,
    lojaId: t.lojaId ?? null,
    origem,
    origemId,
  });
  const entrada = await gravarMovimento(tx, deps, {
    contaCorrenteId: t.destinoContaId,
    dataMovimento: t.data,
    natureza: 'entrada',
    valor: t.valor,
    descricao: t.descricao,
    planoContasId: null,
    lojaId: t.lojaId ?? null,
    origem,
    origemId,
    transferenciaParId: saida.id,
  });
  if (saida.criado !== entrada.criado)
    throw financeiroDivergente(`A transferência de ${origem} ${origemId} existe só pela metade.`);
  // A sangria, o reforço e a abertura são auditados no `movimento_caixa` pelo gerador, não aqui (decisão 310).
  if (saida.criado && !ehIntegracao(deps))
    await deps.auditoria.registrar(tx, deps.origem, {
      acao: 'transferir',
      entidade: 'movimentos_conta_corrente',
      registroId: saida.id,
      localizacao: LOCALIZACAO_CONTAS_CORRENTES,
      lojaId: t.lojaId ?? null,
      descricao: `Transferência de ${reais(decTexto(t.valor, 2))} entre contas correntes (${origem}): ${t.descricao}`,
      depois: {
        origem_conta_id: t.origemContaId,
        destino_conta_id: t.destinoContaId,
        valor: decTexto(t.valor, 2),
        data_movimento: t.data,
        origem,
        origem_id: origemId,
        movimento_saida_id: saida.id,
        movimento_entrada_id: entrada.id,
      },
    });
  return { saidaId: saida.id, entradaId: entrada.id, criada: saida.criado };
}

export interface TransferenciaEstornada {
  /** Os dois movimentos inversos (vazio quando não havia transferência gravada). */
  movimentoIds: string[];
  /** Falso quando não havia o que estornar ou o estorno já existia. */
  estornada: boolean;
}

/**
 * Estorna a transferência automática do caixa (a sangria, o reforço ou a abertura do `movimento_caixa` cancelado;
 * F4-B16): para cada lado gravado, um movimento inverso de origem `estorno`, com `estorno_de_id` apontando o original
 * (`uq_movimentos_conta_corrente_estorno`: um estorno por movimento) e o mesmo `origem_id` (as naturezas invertidas não
 * colidem na chave). Na data dada (o dia operacional da sessão do movimento; o inverso de um movimento anterior à data
 * do saldo leva a data dele) e na conta inativa também. Idempotente: o lado já estornado devolve o estorno que existe; a
 * transferência nunca gravada (a de antes da integração, a loja sem destino) não estorna nada. As duas contas são
 * travadas em ordem de id, como na transferência. Só pela integração (a marca).
 */
export async function estornarTransferencia(
  tx: DbEmpresa,
  deps: DepsFinanceiro,
  e: {
    origem: 'sangria' | 'reforco' | 'abertura';
    origemId: string;
    data: string;
    descricao: string;
  },
): Promise<TransferenciaEstornada> {
  if (!ehIntegracao(deps))
    throw origemAutomatica('A transferência do caixa é estornada pelo cancelamento do movimento.');
  const originais = await tx
    .select()
    .from(movimentosContaCorrente)
    .where(
      and(eq(movimentosContaCorrente.origem, e.origem), eq(movimentosContaCorrente.origemId, e.origemId)),
    )
    .orderBy(movimentosContaCorrente.contaCorrenteId);
  if (!originais.length) return { movimentoIds: [], estornada: false };
  await tx
    .select({ id: contasCorrentes.id })
    .from(contasCorrentes)
    .where(inArray(contasCorrentes.id, [...new Set(originais.map((m) => m.contaCorrenteId))].sort()))
    .orderBy(contasCorrentes.id)
    .for('update');
  const ids: string[] = [];
  let criou = false;
  for (const m of originais) {
    const [existente] = await tx
      .select({ id: movimentosContaCorrente.id })
      .from(movimentosContaCorrente)
      .where(eq(movimentosContaCorrente.estornoDeId, m.id));
    if (existente) {
      ids.push(existente.id);
      continue;
    }
    const inverso = await gravarMovimento(tx, deps, {
      contaCorrenteId: m.contaCorrenteId,
      dataMovimento: e.data,
      natureza: m.natureza === 'entrada' ? 'saida' : 'entrada',
      valor: m.valor,
      descricao: e.descricao,
      planoContasId: m.planoContasId,
      lojaId: m.lojaId,
      origem: 'estorno',
      origemId: e.origemId,
      estornoDeId: m.id,
      dataOriginal: m.dataMovimento,
      aceitaInativa: true,
    });
    ids.push(inverso.id);
    criou ||= inverso.criado;
  }
  return { movimentoIds: ids, estornada: criou };
}
