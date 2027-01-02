/**
 * A baixa e o estorno de uma parcela (ERP 14.4; MD 3.9.6; Fase 4, F4-B3; README da API › decisão 310). Toda conta de
 * dinheiro é do shared (`resumoBaixas`, `jurosMulta`, `limitarJurosMulta`, `maximoValorPago`, `situacaoPelasBaixas`):
 * aqui só se lê, trava, confere e grava.
 *
 * - **Travas**: a 7300001 já presa quando a parcela é de crédito do cliente (a projeção desce ao caixa); depois a parcela
 *   com `for update`: duas baixas ao mesmo tempo da mesma parcela se enfileiram, e a segunda lê o saldo que a primeira
 *   deixou (nunca abate mais que o saldo). Depois a conta corrente (`gravarMovimento`) e, no fim, a pessoa do crédito.
 * - **Juros e multa**: o que quem chama informa (o modal do ERP deixa editar; o caixa manda o que cobrou) ou, sem eles,
 *   a sugestão: no receber, a do `jurosMulta` com as chaves da loja da conta (`financeiro.juros_mes_pct` e
 *   `financeiro.multa_pct` são o que a loja cobra do cliente, ERP 14.4); no pagar, zero (o juro do fornecedor só entra
 *   informado). Em qualquer caso o gravado passa pelo `limitarJurosMulta` (pagos antes do principal, o abatido nunca
 *   negativo) e o valor pago não passa do `maximoValorPago`.
 * - **Dinheiro**: a baixa com conta corrente grava o movimento (entrada no receber, saída no pagar; origem `baixa`, o
 *   `origem_id` é a baixa) **antes** da baixa, que nasce já apontando o movimento (a baixa é imutável depois de gravada).
 *   O estorno grava a baixa negativa com `estorno_de_id`, o movimento inverso (`estorno_de_id` no movimento) e marca a
 *   original; nada é apagado.
 * - **O que a mão não desfaz**: a baixa das origens da integração (`ORIGENS_BAIXA_INTEGRACAO`) só é gravada e estornada
 *   pelo gerador (com `INTEGRACAO_FINANCEIRA`); a baixa manual da parcela a prazo de uma venda estorna normalmente.
 * - **Compensação** (F4-B8; migração 0037): as duas baixas de origem `compensacao` (a da parcela a receber e a do
 *   crédito do cliente, que aponta a primeira pelo `compensacao_de_id`) se estornam juntas: o estorno de qualquer uma
 *   trava as duas parcelas em ordem de id e estorna o par.
 */
import {
  dec,
  decTexto,
  jurosMulta,
  limitarJurosMulta,
  maximoValorPago,
  ORIGENS_BAIXA_INTEGRACAO,
  resumoBaixas,
  situacaoPelasBaixas,
  type BaixaResumo,
  type JurosMulta,
  type OrigemBaixaFinanceira,
  type SituacaoParcelaFinanceira,
  type TipoContaFinanceira,
} from '@genesis/shared';
import { asc, eq, sql } from 'drizzle-orm';
import { uuidv7 } from 'uuidv7';
import { conflitoVersao } from '../comum/cadastro.js';
import { ErroApi } from '../comum/erros.js';
import { hojeNaLoja, lerHojeNaLoja } from '../comum/fuso.js';
import { lerConfiguracoes } from '../configuracoes/valores.js';
import {
  baixasFinanceiras,
  movimentosContaCorrente,
  parcelasFinanceiras,
} from '../database/empresa/schema/index.js';
import type { DbEmpresa } from '../tenancy/tenancy.js';
import {
  ehIntegracao,
  exigirTravaVersao,
  LOCALIZACAO_CONTAS,
  origemAutomatica,
  reais,
  regraFinanceira,
  usuarioDe,
  type DepsFinanceiro,
} from './comum.js';
import { gravarMovimento } from './contas-correntes.js';
import { pessoaDoCreditoDaConta, recalcularCreditoPessoas, refazerCredito } from './credito-pessoas.js';

const ehBaixaDaIntegracao = (origem: string): boolean =>
  (ORIGENS_BAIXA_INTEGRACAO as readonly string[]).includes(origem);

/** As origens em que a baixa pode não ter conta corrente: a compensação com o crédito do cliente e a importação. */
const ORIGENS_BAIXA_SEM_CONTA: ReadonlySet<string> = new Set(['compensacao', 'importacao']);

/**
 * As origens de **conta** cuja baixa da integração não move dinheiro (F4-B15b; README da API › decisão 323): a despesa
 * da baixa interna (D236) nasce quitada pelo custo da venda, sem saída de conta corrente (a mercadoria saiu do
 * estoque, não o dinheiro do caixa). O banco já aceita (`ck_baixas_financeiras_conta` só pede a conta com movimento).
 */
const ORIGENS_CONTA_BAIXA_SEM_CONTA: ReadonlySet<string> = new Set(['baixa_interna']);

/**
 * As origens de **baixa** da integração que podem vir sem conta corrente (F4-B25; README da API › decisão 336): a parte
 * do recebimento de crediário do caixa paga no **cartão**. A dívida do cliente passa para a conta a receber da
 * adquirente (origem `recebimento_crediario`), e o dinheiro entra na conta corrente só na baixa dela; o dinheiro e o PIX
 * do mesmo recebimento continuam exigindo a conta ("Caixa – loja" e a conta da forma), que o gerador sempre passa.
 */
const ORIGENS_BAIXA_INTEGRACAO_SEM_CONTA: ReadonlySet<string> = new Set(['crediario_caixa']);

/** A parcela travada com o que a baixa precisa da conta. */
export type ParcelaTravada = {
  id: string;
  versao: number;
  atualizado_em: Date;
  atualizado_por_id: string | null;
  conta_id: string;
  numero: number;
  quantidade_parcelas: number;
  vencimento: string;
  valor_liquido: string;
  situacao: SituacaoParcelaFinanceira;
  tipo: TipoContaFinanceira;
  codigo: number;
  descricao: string;
  loja_id: string;
  plano_contas_id: string;
  /** A origem da conta (a baixa sem conta corrente da baixa interna, `ORIGENS_CONTA_BAIXA_SEM_CONTA`). */
  origem_conta: string;
};

/** A parcela não excluída (sem trava), para saber a conta antes de decidir as travas. */
async function contaDaParcela(tx: DbEmpresa, parcelaId: string): Promise<string> {
  const { rows } = await tx.execute<{ conta_id: string }>(sql`
    select p.conta_id from parcelas_financeiras p join contas_financeiras c on c.id = p.conta_id
     where p.id = ${parcelaId} and p.excluido_em is null and c.excluido_em is null`);
  if (!rows[0]) throw ErroApi.naoEncontrado('Parcela não encontrada.');
  return rows[0].conta_id;
}

/** A 7300001 (se a parcela é de crédito) e a parcela com `for update`, nessa ordem; devolve também a pessoa do crédito. */
async function travarParcela(
  tx: DbEmpresa,
  parcelaId: string,
): Promise<{ parcela: ParcelaTravada; pessoaCredito: string | null }> {
  const contaId = await contaDaParcela(tx, parcelaId);
  const pessoaCredito = await pessoaDoCreditoDaConta(tx, contaId);
  if (pessoaCredito) await exigirTravaVersao(tx);
  const { rows } = await tx.execute<ParcelaTravada>(sql`
    select p.id, p.versao::int as versao, p.atualizado_em, p.atualizado_por_id, p.conta_id, p.numero,
           p.quantidade_parcelas, p.vencimento::text, p.valor_liquido::text, p.situacao,
           c.tipo, c.codigo, c.descricao, c.loja_id, c.plano_contas_id, c.origem as origem_conta
      from parcelas_financeiras p join contas_financeiras c on c.id = p.conta_id
     where p.id = ${parcelaId} and p.excluido_em is null and c.excluido_em is null
       for update of p`);
  const parcela = rows[0];
  if (!parcela) throw ErroApi.naoEncontrado('Parcela não encontrada.');
  return { parcela, pessoaCredito };
}

/**
 * Trava várias parcelas em ordem de id (a baixa em lote e a compensação, F4-B8): duas operações sobre as mesmas
 * parcelas nunca se travam em ordens opostas (sem deadlock). Repetir a trava na mesma transação não espera (o
 * `baixarParcela` e o `estornarBaixa` que vêm depois travam de novo, sem custo). Devolve as parcelas pelo id (em
 * minúsculas).
 */
export async function travarParcelasEmOrdem(
  tx: DbEmpresa,
  parcelaIds: readonly string[],
): Promise<Map<string, ParcelaTravada & { pessoaCredito: string | null }>> {
  const travadas = new Map<string, ParcelaTravada & { pessoaCredito: string | null }>();
  // Em minúsculas (o uuid do banco): a chave casa com o `id` da parcela lida e a ordem é a mesma em toda transação.
  for (const id of [...new Set(parcelaIds.map((i) => i.toLowerCase()))].sort()) {
    const { parcela, pessoaCredito } = await travarParcela(tx, id);
    travadas.set(id, { ...parcela, pessoaCredito });
  }
  return travadas;
}

/** O saldo da parcela pelas baixas (o principal que falta; zero na cancelada e na renegociada não entra aqui). */
export async function saldoDaParcela(tx: DbEmpresa, parcela: Pick<ParcelaTravada, 'id' | 'valor_liquido'>) {
  return resumoBaixas(parcela.valor_liquido, await baixasDaParcela(tx, parcela.id)).saldo;
}

/** As baixas da parcela (todas: o resumo separa as válidas), na ordem em que foram gravadas. */
async function baixasDaParcela(tx: DbEmpresa, parcelaId: string): Promise<(BaixaResumo & { id: string })[]> {
  const linhas = await tx
    .select({
      id: baixasFinanceiras.id,
      dataPagamento: baixasFinanceiras.dataPagamento,
      valorPago: baixasFinanceiras.valorPago,
      juros: baixasFinanceiras.juros,
      multa: baixasFinanceiras.multa,
      desconto: baixasFinanceiras.desconto,
      estornada: baixasFinanceiras.estornada,
      estornoDeId: baixasFinanceiras.estornoDeId,
    })
    .from(baixasFinanceiras)
    .where(eq(baixasFinanceiras.parcelaId, parcelaId))
    .orderBy(asc(baixasFinanceiras.id));
  return linhas;
}

/**
 * A sugestão de juros e multa para pagar a parcela num dia: no receber, as chaves da loja da conta (ERP 14.4, "receber:
 * sugestão por `juros_mes_pct`"); no pagar, zero (as chaves são o que a loja cobra do cliente, não o que o fornecedor
 * cobra dela; o plano, F4-B8: "zero no pagar").
 */
async function sugerirJurosMulta(
  tx: DbEmpresa,
  parcela: Pick<ParcelaTravada, 'tipo' | 'loja_id' | 'vencimento'>,
  resumo: ReturnType<typeof resumoBaixas>,
  dataPagamento: string,
): Promise<JurosMulta> {
  if (parcela.tipo === 'pagar') return { juros: '0.00', multa: '0.00', diasJuros: 0 };
  const config = await lerConfiguracoes(
    tx,
    ['financeiro.juros_mes_pct', 'financeiro.multa_pct'],
    parcela.loja_id,
  );
  return jurosMulta({
    saldoPrincipal: resumo.saldo,
    vencimento: parcela.vencimento,
    inicioJuros: resumo.inicioJuros,
    jurosPagosPeriodo: resumo.jurosPagosPeriodo,
    multaJaPaga: resumo.multaPaga,
    dataPagamento,
    jurosMesPct: String(config.get('financeiro.juros_mes_pct') ?? '0'),
    multaPct: String(config.get('financeiro.multa_pct') ?? '0'),
  });
}

/** O que o modal da baixa mostra antes de gravar (F4-B8): o saldo, os juros e a multa sugeridos e o teto do valor. */
export interface SugestaoBaixa {
  saldo: string;
  juros: string;
  multa: string;
  diasJuros: number;
  /** `maximoValorPago(saldo, juros, multa, 0)`: o valor que quita sem desconto. */
  valorQuitacao: string;
}

/** A sugestão da baixa de uma parcela num dia (sem trava: é leitura para a tela). */
export async function sugestaoBaixa(
  tx: DbEmpresa,
  parcelaId: string,
  dataPagamento: string,
): Promise<SugestaoBaixa> {
  const { rows } = await tx.execute<
    Pick<ParcelaTravada, 'tipo' | 'loja_id' | 'vencimento' | 'valor_liquido'>
  >(sql`
    select c.tipo, c.loja_id, p.vencimento::text, p.valor_liquido::text
      from parcelas_financeiras p join contas_financeiras c on c.id = p.conta_id
     where p.id = ${parcelaId} and p.excluido_em is null and c.excluido_em is null`);
  const parcela = rows[0];
  if (!parcela) throw ErroApi.naoEncontrado('Parcela não encontrada.');
  const resumo = resumoBaixas(parcela.valor_liquido, await baixasDaParcela(tx, parcelaId));
  const s = await sugerirJurosMulta(tx, parcela, resumo, dataPagamento);
  return {
    saldo: resumo.saldo,
    juros: s.juros,
    multa: s.multa,
    diasJuros: s.diasJuros,
    valorQuitacao: maximoValorPago(resumo.saldo, s.juros, s.multa, 0),
  };
}

/**
 * Regrava a projeção da parcela pelas baixas (MD 3.9.5): o `valor_pago` (Σ abatido das válidas), a situação
 * (`situacaoPelasBaixas`) e a `data_pagamento` (a da última baixa válida; nula sem nenhuma).
 */
async function projetarParcela(
  tx: DbEmpresa,
  deps: DepsFinanceiro,
  parcela: ParcelaTravada,
  baixas: readonly BaixaResumo[],
): Promise<{ situacao: SituacaoParcelaFinanceira; saldo: string; valorPago: string }> {
  const resumo = resumoBaixas(parcela.valor_liquido, baixas);
  const situacao = situacaoPelasBaixas(
    parcela.situacao,
    parcela.valor_liquido,
    resumo.valorPago,
    resumo.baixasValidas,
  );
  const validas = baixas.filter((b) => !b.estornada && (b.estornoDeId ?? null) === null);
  const dataPagamento = validas.reduce<string | null>(
    (maior, b) => (maior === null || b.dataPagamento > maior ? b.dataPagamento : maior),
    null,
  );
  await tx
    .update(parcelasFinanceiras)
    .set({
      valorPago: resumo.valorPago,
      situacao,
      dataPagamento,
      atualizadoEm: new Date(),
      atualizadoPorId: usuarioDe(deps),
    })
    .where(eq(parcelasFinanceiras.id, parcela.id));
  return { situacao, saldo: resumo.saldo, valorPago: resumo.valorPago };
}

/** A baixa a gravar (ERP 14.4; o corpo do `baixaParcelaSchema`, ou o que o gerador monta). */
export interface NovaBaixa {
  dataPagamento: string;
  valorPago: string;
  /** Os juros cobrados; ausente = a sugestão do `jurosMulta` no receber, zero no pagar. */
  juros?: string;
  /** A multa cobrada; ausente = a sugestão do `jurosMulta` no receber, zero no pagar. */
  multa?: string;
  desconto?: string;
  /**
   * Nula só na compensação e na importação (sem dinheiro movido na conta corrente) e, pelo gerador, na conta de origem
   * `baixa_interna` (F4-B15b) e na parte em cartão do recebimento de crediário do caixa (`crediario_caixa`, F4-B25).
   */
  contaCorrenteId: string | null;
  formaPagamentoId?: string | null;
  origem?: OrigemBaixaFinanceira;
  observacao?: string | null;
  /** A versão da parcela lida pela tela (409 se outra gravação passou no meio). */
  versao?: number;
  /** Só na baixa do crédito do cliente na compensação: a baixa da parcela a receber que ela pagou (F4-B8). */
  compensacaoDeId?: string | null;
}

export interface BaixaGravada {
  baixaId: string;
  movimentoId: string | null;
  juros: string;
  multa: string;
  desconto: string;
  valorAbatido: string;
  situacao: SituacaoParcelaFinanceira;
  saldo: string;
}

/**
 * Baixa uma parcela (ERP 14.4): total ou parcial, com juros, multa e desconto. Recusa a parcela que não deve mais
 * (`PARCELA_QUITADA`), a cancelada ou renegociada (`PARCELA_NAO_BAIXAVEL`), o valor acima do teto (`VALOR_ACIMA_DO_SALDO`)
 * e, pela mão, a data futura no fuso da loja da conta. Auditoria `baixar` na conta.
 */
export async function baixarParcela(
  tx: DbEmpresa,
  deps: DepsFinanceiro,
  parcelaId: string,
  nova: NovaBaixa,
): Promise<BaixaGravada> {
  const origem = nova.origem ?? 'manual';
  const integracao = ehIntegracao(deps);
  if (ehBaixaDaIntegracao(origem) && !integracao)
    throw origemAutomatica('A baixa desta origem é gravada pela integração das vendas e do caixa.');
  if (!dec(nova.valorPago).gt(0))
    throw new ErroApi('VALIDACAO', 'O valor pago precisa ser maior que zero.', {
      campos: { valorPago: ['Valor > 0'] },
    });
  // A compensação não move dinheiro, e só a baixa do crédito aponta a compensada (`ck_baixas_financeiras_compensacao`).
  if (origem === 'compensacao' && nova.contaCorrenteId)
    throw new Error('Financeiro: a baixa por compensação não tem conta corrente');
  if (nova.compensacaoDeId && origem !== 'compensacao')
    throw new Error('Financeiro: só a baixa por compensação aponta outra baixa');

  const { parcela, pessoaCredito } = await travarParcela(tx, parcelaId);
  // Sem conta corrente: a compensação e a importação, e (só pelo gerador) a conta que não move dinheiro (a despesa da
  // baixa interna, F4-B15b) e o cartão do recebimento de crediário (F4-B25, a dívida passa para a adquirente). A conta
  // de outra origem pela integração continua exigindo a conta corrente.
  if (
    !nova.contaCorrenteId &&
    !ORIGENS_BAIXA_SEM_CONTA.has(origem) &&
    !(integracao && ORIGENS_CONTA_BAIXA_SEM_CONTA.has(parcela.origem_conta)) &&
    !(integracao && ORIGENS_BAIXA_INTEGRACAO_SEM_CONTA.has(origem))
  )
    throw new ErroApi('VALIDACAO', 'Escolha a conta corrente.', {
      campos: { contaCorrenteId: ['Escolha a conta corrente'] },
    });
  if (nova.versao !== undefined && nova.versao !== parcela.versao)
    await conflitoVersao(tx, {
      versao: parcela.versao,
      atualizadoPorId: parcela.atualizado_por_id,
      atualizadoEm: parcela.atualizado_em,
    });
  if (parcela.situacao === 'cancelada' || parcela.situacao === 'renegociada')
    throw regraFinanceira(
      'PARCELA_NAO_BAIXAVEL',
      `A parcela ${parcela.numero}/${parcela.quantidade_parcelas} está ${parcela.situacao} e não recebe baixa.`,
    );
  if (!integracao) {
    const { rows } = await tx.execute<{ futura: boolean }>(
      sql`select ${nova.dataPagamento}::date > ${hojeNaLoja(parcela.loja_id)} as futura`,
    );
    if (rows[0]?.futura)
      throw new ErroApi('VALIDACAO', 'A data do pagamento não pode ser futura.', {
        campos: { dataPagamento: ['Data no futuro'] },
      });
  }

  const baixas = await baixasDaParcela(tx, parcelaId);
  const resumo = resumoBaixas(parcela.valor_liquido, baixas);
  if (!dec(resumo.saldo).gt(0))
    throw regraFinanceira(
      'PARCELA_QUITADA',
      `A parcela ${parcela.numero}/${parcela.quantidade_parcelas} já está quitada.`,
    );

  const desconto = decTexto(nova.desconto ?? 0, 2);
  const sugerido =
    nova.juros === undefined || nova.multa === undefined
      ? await sugerirJurosMulta(tx, parcela, resumo, nova.dataPagamento)
      : null;
  const limitados = limitarJurosMulta(
    { juros: nova.juros ?? sugerido!.juros, multa: nova.multa ?? sugerido!.multa },
    nova.valorPago,
    desconto,
  );
  const maximo = maximoValorPago(resumo.saldo, limitados.juros, limitados.multa, desconto);
  if (dec(nova.valorPago).gt(dec(maximo)))
    throw regraFinanceira(
      'VALOR_ACIMA_DO_SALDO',
      `O valor pago passa do saldo da parcela com juros e multa (${reais(maximo)}).`,
      { maximo },
    );

  const baixaId = uuidv7();
  const valorPago = decTexto(nova.valorPago, 2);
  let movimentoId: string | null = null;
  if (nova.contaCorrenteId) {
    const movimento = await gravarMovimento(tx, deps, {
      contaCorrenteId: nova.contaCorrenteId,
      dataMovimento: nova.dataPagamento,
      natureza: parcela.tipo === 'receber' ? 'entrada' : 'saida',
      valor: valorPago,
      descricao: `Baixa da conta ${parcela.codigo} parcela ${parcela.numero}/${parcela.quantidade_parcelas}: ${parcela.descricao}`,
      planoContasId: parcela.plano_contas_id,
      lojaId: parcela.loja_id,
      origem: 'baixa',
      origemId: baixaId,
    });
    movimentoId = movimento.id;
  }
  const usuario = usuarioDe(deps);
  await tx.insert(baixasFinanceiras).values({
    id: baixaId,
    parcelaId,
    dataPagamento: nova.dataPagamento,
    valorPago,
    juros: limitados.juros,
    multa: limitados.multa,
    desconto,
    contaCorrenteId: nova.contaCorrenteId,
    formaPagamentoId: nova.formaPagamentoId ?? null,
    origem,
    observacao: nova.observacao ?? null,
    movimentoContaCorrenteId: movimentoId,
    compensacaoDeId: nova.compensacaoDeId ?? null,
    criadoPorId: usuario,
    atualizadoPorId: usuario,
  });

  const gravada: BaixaResumo = {
    dataPagamento: nova.dataPagamento,
    valorPago,
    juros: limitados.juros,
    multa: limitados.multa,
    desconto,
    estornada: false,
    estornoDeId: null,
  };
  const projetada = await projetarParcela(tx, deps, parcela, [...baixas, gravada]);
  if (!integracao)
    await deps.auditoria.registrar(tx, deps.origem, {
      acao: 'baixar',
      entidade: 'contas_financeiras',
      registroId: parcela.conta_id,
      localizacao: LOCALIZACAO_CONTAS[parcela.tipo],
      lojaId: parcela.loja_id,
      descricao:
        `Baixa de ${reais(valorPago)} na parcela ${parcela.numero}/${parcela.quantidade_parcelas} da conta ` +
        `${parcela.codigo} (${projetada.situacao})`,
      antes: { situacao: parcela.situacao, saldo: resumo.saldo },
      depois: {
        baixa_id: baixaId,
        parcela_id: parcelaId,
        data_pagamento: nova.dataPagamento,
        valor_pago: valorPago,
        juros: limitados.juros,
        multa: limitados.multa,
        desconto,
        valor_abatido: limitados.valorAbatido,
        conta_corrente_id: nova.contaCorrenteId,
        movimento_id: movimentoId,
        origem,
        ...(nova.compensacaoDeId ? { compensacao_de_id: nova.compensacaoDeId } : {}),
        situacao: projetada.situacao,
        saldo: projetada.saldo,
      },
    });
  if (pessoaCredito) await refazerCredito(tx, deps, [pessoaCredito]);
  return {
    baixaId,
    movimentoId,
    juros: limitados.juros,
    multa: limitados.multa,
    desconto,
    valorAbatido: limitados.valorAbatido,
    situacao: projetada.situacao,
    saldo: projetada.saldo,
  };
}

export interface EstornoGravado {
  estornoId: string;
  movimentoId: string | null;
  situacao: SituacaoParcelaFinanceira;
  saldo: string;
  /** As baixas originais estornadas (a pedida e, na compensação, o par dela). */
  estornadas: string[];
}

/** O valor com o sinal trocado (o estorno de `0.00` continua `0.00`). */
const negativo = (v: string): string => decTexto(dec(v).neg(), 2);

/**
 * Estorna uma baixa (ERP 14.4, `*.estornar`): grava a baixa de estorno com os valores negativos e `estorno_de_id`, o
 * movimento inverso na mesma conta corrente (mesmo inativa: o estorno sempre desfaz) e marca a original (`estornada`,
 * `estornada_em`, `motivo_estorno`). A data do estorno é hoje no fuso da loja da conta; o movimento inverso de uma baixa
 * anterior à data do saldo da conta corrente leva a data do original (fica fora do saldo como ele: `gravarMovimento`).
 * A situação volta pelas baixas que sobraram (Quitada → Parcial → Em aberto). Recusa a baixa já estornada, a própria
 * baixa de estorno, a da parcela renegociada e, pela mão, a da integração. Auditoria `estornar` na conta. A baixa de
 * compensação leva o par junto (as duas parcelas travadas em ordem de id; a recusa de uma desfaz as duas).
 */
export async function estornarBaixa(
  tx: DbEmpresa,
  deps: DepsFinanceiro,
  baixaId: string,
  motivo: string,
): Promise<EstornoGravado> {
  const [b] = await tx
    .select({ parcelaId: baixasFinanceiras.parcelaId, compensacaoDeId: baixasFinanceiras.compensacaoDeId })
    .from(baixasFinanceiras)
    .where(eq(baixasFinanceiras.id, baixaId));
  if (!b) throw ErroApi.naoEncontrado('Baixa não encontrada.');
  const par = await parDaCompensacao(tx, baixaId, b.compensacaoDeId);
  // As parcelas antes das baixas: a mesma ordem da baixa nova (duas operações na mesma parcela se enfileiram nela).
  const travadas = await travarParcelasEmOrdem(tx, par ? [b.parcelaId, par.parcelaId] : [b.parcelaId]);
  const gravado = await estornarTravada(tx, deps, travadas.get(b.parcelaId)!, baixaId, motivo);
  if (par) await estornarTravada(tx, deps, travadas.get(par.parcelaId)!, par.id, motivo);
  return { ...gravado, estornadas: par ? [baixaId, par.id] : [baixaId] };
}

/**
 * O outro lado da compensação (F4-B8): a baixa que esta aponta (`compensacao_de_id`, esta é a do crédito) ou a que
 * aponta esta (esta é a da parcela a receber). Nula fora da compensação e na baixa de estorno.
 */
async function parDaCompensacao(
  tx: DbEmpresa,
  baixaId: string,
  compensacaoDeId: string | null,
): Promise<{ id: string; parcelaId: string } | null> {
  const [par] = await tx
    .select({ id: baixasFinanceiras.id, parcelaId: baixasFinanceiras.parcelaId })
    .from(baixasFinanceiras)
    .where(
      compensacaoDeId
        ? eq(baixasFinanceiras.id, compensacaoDeId)
        : eq(baixasFinanceiras.compensacaoDeId, baixaId),
    );
  return par ?? null;
}

/** O estorno de uma baixa com a parcela dela já travada (`estornarBaixa`). */
async function estornarTravada(
  tx: DbEmpresa,
  deps: DepsFinanceiro,
  travada: ParcelaTravada & { pessoaCredito: string | null },
  baixaId: string,
  motivo: string,
): Promise<Omit<EstornoGravado, 'estornadas'>> {
  const { pessoaCredito, ...parcela } = travada;
  const [original] = await tx
    .select()
    .from(baixasFinanceiras)
    .where(eq(baixasFinanceiras.id, baixaId))
    .for('update');
  if (!original) throw ErroApi.naoEncontrado('Baixa não encontrada.');
  if (original.estornoDeId)
    throw regraFinanceira('BAIXA_DE_ESTORNO', 'O estorno de uma baixa não se estorna.');
  if (original.estornada) throw regraFinanceira('BAIXA_JA_ESTORNADA', 'A baixa já foi estornada.');
  if (ehBaixaDaIntegracao(original.origem) && !ehIntegracao(deps))
    throw origemAutomatica(
      original.origem === 'crediario_caixa'
        ? 'A baixa do recebimento de crediário no caixa é desfeita cancelando o recebimento no próprio caixa, com a ' +
            'sessão dele aberta.'
        : 'A baixa gravada pela integração é desfeita pelo documento de origem (a venda, o caixa).',
    );
  if (parcela.situacao === 'renegociada')
    throw regraFinanceira(
      'PARCELA_RENEGOCIADA',
      'A parcela foi renegociada: desfaça a renegociação antes de estornar a baixa.',
    );

  const hoje = await lerHojeNaLoja(tx, parcela.loja_id);
  const estornoId = uuidv7();
  let movimentoId: string | null = null;
  if (original.movimentoContaCorrenteId) {
    const [m] = await tx
      .select()
      .from(movimentosContaCorrente)
      .where(eq(movimentosContaCorrente.id, original.movimentoContaCorrenteId));
    const movimento = await gravarMovimento(tx, deps, {
      contaCorrenteId: m!.contaCorrenteId,
      dataMovimento: hoje,
      natureza: m!.natureza === 'entrada' ? 'saida' : 'entrada',
      valor: m!.valor,
      descricao: `Estorno da baixa da conta ${parcela.codigo} parcela ${parcela.numero}/${parcela.quantidade_parcelas}`,
      planoContasId: m!.planoContasId,
      lojaId: m!.lojaId,
      origem: 'estorno',
      origemId: estornoId,
      estornoDeId: m!.id,
      dataOriginal: m!.dataMovimento,
      aceitaInativa: true,
    });
    movimentoId = movimento.id;
  }
  const usuario = usuarioDe(deps);
  const agora = new Date();
  await tx.insert(baixasFinanceiras).values({
    id: estornoId,
    parcelaId: original.parcelaId,
    dataPagamento: hoje,
    valorPago: negativo(original.valorPago),
    juros: negativo(original.juros),
    multa: negativo(original.multa),
    desconto: negativo(original.desconto),
    contaCorrenteId: original.contaCorrenteId,
    formaPagamentoId: original.formaPagamentoId,
    origem: original.origem,
    observacao: motivo.slice(0, 255),
    movimentoContaCorrenteId: movimentoId,
    estornoDeId: original.id,
    criadoPorId: usuario,
    atualizadoPorId: usuario,
  });
  await tx
    .update(baixasFinanceiras)
    .set({
      estornada: true,
      estornadaEm: agora,
      motivoEstorno: motivo,
      atualizadoEm: agora,
      atualizadoPorId: usuario,
    })
    .where(eq(baixasFinanceiras.id, original.id));

  const projetada = await projetarParcela(tx, deps, parcela, await baixasDaParcela(tx, original.parcelaId));
  if (!ehIntegracao(deps))
    await deps.auditoria.registrar(tx, deps.origem, {
      acao: 'estornar',
      entidade: 'contas_financeiras',
      registroId: parcela.conta_id,
      localizacao: LOCALIZACAO_CONTAS[parcela.tipo],
      lojaId: parcela.loja_id,
      descricao:
        `Estorno da baixa de ${reais(decTexto(original.valorPago, 2))} na parcela ` +
        `${parcela.numero}/${parcela.quantidade_parcelas} da conta ${parcela.codigo}. Motivo: ${motivo}`,
      antes: { baixa_id: original.id, situacao: parcela.situacao },
      depois: {
        estorno_id: estornoId,
        movimento_id: movimentoId,
        situacao: projetada.situacao,
        saldo: projetada.saldo,
      },
    });
  if (pessoaCredito) await recalcularCreditoPessoas(tx, [pessoaCredito]);
  return { estornoId, movimentoId, situacao: projetada.situacao, saldo: projetada.saldo };
}
