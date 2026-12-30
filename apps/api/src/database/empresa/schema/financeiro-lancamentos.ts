/**
 * MD 3.9.3 a 3.9.7 – os lançamentos do financeiro da nuvem (Fase 4, F4-B1 e F4-B1b; migração 0036; README da API ›
 * decisão 304): a **conta** (`contas_financeiras`, o documento), as **parcelas** (cada vencimento; a linha das
 * listagens), as **baixas** (cada pagamento, parcial ou total, e o estorno), o **movimento** na conta corrente e as
 * **cobranças recorrentes** ("Criar cobranças mensais" e "Repetir mensalmente"). Nada daqui desce ao PDV nem sobe por
 * evento (`fn_versao_local`): o `Esquema.g.cs` não muda.
 *
 * Além do MD, as **chaves de idempotência** da integração (plano da Fase 4 › Padrões): a conta por (`origem`,
 * `origem_id`, `origem_item`), com o `origem_item` nunca nulo (num índice único o PostgreSQL trata cada NULL como
 * diferente, e a mesma origem sem item entraria duas vezes); o movimento por (`origem`, `origem_id`, `natureza`), com o
 * `origem_id` do documento que move o dinheiro; uma baixa de estorno por baixa.
 *
 * Objetos que o drizzle-kit não gera ficam na migração customizada (0036): a `seq_codigo_contas_financeiras`, os triggers
 * de versão, de imutabilidade (movimento e baixa) e da edição da parcela, as FKs de autoria e as FKs `not valid` das
 * colunas-gancho das Fases 1 a 3 (`pagamentos_venda`, `movimentos_caixa`, `conferencias_caixa`, `recebimentos`,
 * `notas_entrada` e `parcelas_credito_pessoas`), que não ficam aqui para os esquemas de lá não importarem este arquivo
 * (o drizzle-kit não escreve `not valid`, e o snapshot sem elas não as apaga na próxima geração).
 */
import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  date,
  foreignKey,
  index,
  integer,
  numeric,
  pgTable,
  primaryKey,
  smallint,
  text,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import { colunasAutoria, colunasPadrao, timestamptz } from '../../colunas.js';
import { usuarios } from './acesso.js';
import { lojas } from './estrutura.js';
import { contasCorrentes, formasPagamento, planosContas } from './financeiro.js';
import { pessoas } from './pessoas.js';
import { pagamentosVenda, vendas } from './vendas.js';

const listaSql = (valores: readonly string[]) => sql.raw(valores.map((v) => `'${v}'`).join(','));
const dinheiro = (nome: string) => numeric(nome, { precision: 15, scale: 2 });

export const TIPOS_CONTA_FINANCEIRA = ['pagar', 'receber'] as const;

/**
 * De onde a conta vem (a lista completa do plano da Fase 4 › Padrões, que corrige a ERP 14.1): o lançamento manual, os
 * documentos do ERP (recebimento, NF-e de fornecedor), a integração das vendas e do caixa (venda, sessão, quebra e
 * sobra do fechamento, baixa interna, o estorno da venda consolidada, a devolução, a adquirente no recebimento de
 * crediário com cartão), a recorrência, a renegociação, a importação das contas em aberto, o crédito do cliente que
 * pagou a mais (F4-Q10) e as integrações externas.
 */
export const ORIGENS_CONTA_FINANCEIRA = [
  'manual',
  'recebimento',
  'nota_entrada',
  'venda',
  'sessao_caixa',
  'fechamento_caixa',
  'baixa_interna',
  'estorno_venda',
  'devolucao',
  'recebimento_crediario',
  'recorrencia',
  'renegociacao',
  'importacao',
  'credito_cliente',
  'integracao',
] as const;

/**
 * Origens em que a conta dispensa a pessoa (`ck_contas_financeiras_pessoa`): o cartão não tem pessoa (a adquirente é
 * uma conta corrente, `conta_corrente_prevista_id`), a sessão, a quebra e a sobra do caixa, a baixa interna, o estorno
 * consolidado, a devolução ao consumidor final e a adquirente do recebimento de crediário. Nas outras, a pessoa é
 * obrigatória.
 */
export const ORIGENS_CONTA_SEM_PESSOA = [
  'venda',
  'sessao_caixa',
  'fechamento_caixa',
  'baixa_interna',
  'estorno_venda',
  'devolucao',
  'recebimento_crediario',
] as const;

/**
 * Origens em que o `valor` da parcela em aberto e sem baixa muda (`tg_parcelas_financeiras_edicao`, MD 3.9.5; README da
 * API › decisão 306): as contas lançadas pela mão, isto é, a manual, a recorrência ("Alterar valor a partir de <mês>",
 * F4-B10) e a renegociação. O valor das outras é o do documento ou da integração que as gerou (o recebimento e a NF-e,
 * ERP 14.2; as do caixa e a importação, plano da Fase 4 › "O que a mão não desfaz"; o crédito do cliente, que é o
 * excedente da baixa; as integrações externas): muda-se o documento ou estorna-se. O SQL do trigger repete a lista
 * (o teste de integração percorre as origens contra ela).
 */
export const ORIGENS_CONTA_VALOR_EDITAVEL = [
  'manual',
  'recorrencia',
  'renegociacao',
] as const satisfies readonly (typeof ORIGENS_CONTA_FINANCEIRA)[number][];

/** Gravadas (MD 3.9.5); a Atrasada é derivada. `boleto_enviado` fica para a Fase 7, sem uso. */
export const SITUACOES_PARCELA_FINANCEIRA = [
  'em_aberto',
  'parcial',
  'quitada',
  'boleto_enviado',
  'renegociada',
  'cancelada',
] as const;

/** Quem gravou a baixa: as telas (uma e em lote), a integração (venda, fechamento, crediário do caixa) e as outras. */
export const ORIGENS_BAIXA_FINANCEIRA = [
  'manual',
  'lote',
  'venda',
  'fechamento',
  'crediario_caixa',
  'compensacao',
  'importacao',
] as const;

export const NATUREZAS_MOVIMENTO_CONTA_CORRENTE = ['entrada', 'saida'] as const;

/** De onde o movimento vem; o `origem_id` é sempre o documento que move o dinheiro (a baixa, o `movimento_caixa`…). */
export const ORIGENS_MOVIMENTO_CONTA_CORRENTE = [
  'baixa',
  'manual',
  'transferencia',
  'sangria',
  'reforco',
  'abertura',
  'estorno',
  'devolucao',
] as const;

export const TERMINOS_COBRANCA_RECORRENTE = ['apos_n_meses', 'em_data', 'indeterminado'] as const;

/**
 * O que cada término exige (`ck_cobrancas_recorrentes_termino`, montado daqui): um término novo na lista não compila sem
 * a sua condição. `termino_meses is not null` explícito: `null > 0` é nulo, e um CHECK nulo passa (o do MD aceitaria
 * "após N meses" sem o N).
 */
const CONDICOES_TERMINO_COBRANCA: Record<(typeof TERMINOS_COBRANCA_RECORRENTE)[number], string | null> = {
  apos_n_meses: 'termino_meses is not null and termino_meses > 0',
  em_data: 'termino_data is not null',
  indeterminado: null,
};
const checkTerminoCobranca = TERMINOS_COBRANCA_RECORRENTE.map((termino) => {
  const condicao = CONDICOES_TERMINO_COBRANCA[termino];
  return condicao ? `(termino_tipo = '${termino}' and ${condicao})` : `termino_tipo = '${termino}'`;
}).join(' or ');
export const STATUS_COBRANCA_RECORRENTE = ['ativa', 'encerrada'] as const;

/**
 * D: o dinheiro que entra ou sai de uma conta corrente (MD 3.9.3). Imutável, fora do `conciliado` (trigger da 0036). O
 * `saldo_atual` da conta é a projeção `saldo_inicial + Σ movimentos com data ≥ data_saldo` (F4-B3). A transferência
 * (manual, sangria, reforço, abertura) são dois movimentos ligados por `transferencia_par_id`: o segundo aponta para o
 * primeiro (o primeiro já não muda).
 */
export const movimentosContaCorrente = pgTable(
  'movimentos_conta_corrente',
  {
    ...colunasPadrao(),
    contaCorrenteId: uuid('conta_corrente_id').notNull(),
    dataMovimento: date('data_movimento').notNull(),
    natureza: varchar('natureza', { length: 7 }).notNull(),
    valor: dinheiro('valor').notNull(),
    descricao: varchar('descricao', { length: 150 }).notNull(),
    /** Nulo na transferência entre contas (não é receita nem despesa). */
    planoContasId: uuid('plano_contas_id'),
    lojaId: uuid('loja_id'),
    // 20 caracteres (o MD tinha 15): a lista cabe com folga.
    origem: varchar('origem', { length: 20 }).notNull(),
    /** O documento que move o dinheiro (`baixas_financeiras.id`, `movimentos_caixa.id`…); nulo no lançamento manual. */
    origemId: uuid('origem_id'),
    transferenciaParId: uuid('transferencia_par_id'),
    estornoDeId: uuid('estorno_de_id'),
    usuarioId: uuid('usuario_id'),
    /** Conciliação bancária (OFX, Fase 8): nasce falso. A única coluna que muda depois de gravado. */
    conciliado: boolean('conciliado').notNull().default(false),
  },
  (t) => [
    primaryKey({ name: 'pk_movimentos_conta_corrente', columns: [t.id] }),
    foreignKey({
      name: 'fk_movimentos_conta_corrente_conta_corrente_id',
      columns: [t.contaCorrenteId],
      foreignColumns: [contasCorrentes.id],
    }),
    foreignKey({
      name: 'fk_movimentos_conta_corrente_plano_contas_id',
      columns: [t.planoContasId],
      foreignColumns: [planosContas.id],
    }),
    foreignKey({
      name: 'fk_movimentos_conta_corrente_loja_id',
      columns: [t.lojaId],
      foreignColumns: [lojas.id],
    }),
    foreignKey({
      name: 'fk_movimentos_conta_corrente_transferencia_par_id',
      columns: [t.transferenciaParId],
      foreignColumns: [t.id],
    }),
    foreignKey({
      name: 'fk_movimentos_conta_corrente_estorno_de_id',
      columns: [t.estornoDeId],
      foreignColumns: [t.id],
    }),
    foreignKey({
      name: 'fk_movimentos_conta_corrente_usuario_id',
      columns: [t.usuarioId],
      foreignColumns: [usuarios.id],
    }),
    index('ix_movimentos_conta_corrente_conta_data').on(t.contaCorrenteId, t.dataMovimento),
    // A chave de idempotência dos movimentos automáticos (também serve à busca pela origem, o `ix_…_origem` do MD): a
    // mesma origem só uma vez por natureza (a transferência da sangria é a saída da "Caixa – loja" e a entrada no cofre,
    // com o mesmo `movimento_caixa`). O manual, sem `origem_id`, fica de fora.
    uniqueIndex('uq_movimentos_conta_corrente_origem')
      .on(t.origem, t.origemId, t.natureza)
      .where(sql`origem_id is not null`),
    // Cada movimento tem um par e um estorno, no máximo.
    uniqueIndex('uq_movimentos_conta_corrente_par')
      .on(t.transferenciaParId)
      .where(sql`transferencia_par_id is not null`),
    uniqueIndex('uq_movimentos_conta_corrente_estorno')
      .on(t.estornoDeId)
      .where(sql`estorno_de_id is not null`),
    index('ix_movimentos_conta_corrente_plano_contas_id').on(t.planoContasId),
    index('ix_movimentos_conta_corrente_loja_id').on(t.lojaId),
    index('ix_movimentos_conta_corrente_usuario_id').on(t.usuarioId),
    check(
      'ck_movimentos_conta_corrente_natureza',
      sql`natureza in (${listaSql(NATUREZAS_MOVIMENTO_CONTA_CORRENTE)})`,
    ),
    check('ck_movimentos_conta_corrente_valor', sql`valor > 0`),
    check(
      'ck_movimentos_conta_corrente_origem',
      sql`origem in (${listaSql(ORIGENS_MOVIMENTO_CONTA_CORRENTE)})`,
    ),
  ],
);

/**
 * D/C: "Criar cobranças mensais" (receber) e "Repetir mensalmente" (pagar) (MD 3.9.7; ERP 14.3.1). O dia inexistente no
 * mês cai no último dia (31 → 28/02); no indeterminado, a tarefa diária (F4-B10) mantém 3 meses à frente.
 */
export const cobrancasRecorrentes = pgTable(
  'cobrancas_recorrentes',
  {
    ...colunasPadrao(),
    ...colunasAutoria(),
    tipo: varchar('tipo', { length: 7 }).notNull().default('receber'),
    pessoaId: uuid('pessoa_id').notNull(),
    /** Aceita `{{mes}}` e `{{ano}}`. */
    descricaoModelo: varchar('descricao_modelo', { length: 150 }).notNull(),
    valor: dinheiro('valor').notNull(),
    diaVencimento: smallint('dia_vencimento').notNull(),
    /** 1º dia do mês. */
    primeiroMes: date('primeiro_mes').notNull(),
    terminoTipo: varchar('termino_tipo', { length: 14 }).notNull().default('apos_n_meses'),
    terminoMeses: smallint('termino_meses'),
    terminoData: date('termino_data'),
    planoContasId: uuid('plano_contas_id').notNull(),
    lojaId: uuid('loja_id').notNull(),
    formaPagamentoId: uuid('forma_pagamento_id'),
    /** "Enviar cobrança" automático: fora da Fase 4 (F4-Q15, Fase 7); gravado, sem efeito. */
    enviarCobrancaAuto: boolean('enviar_cobranca_auto').notNull().default(false),
    diasAntesEnvio: smallint('dias_antes_envio'),
    status: varchar('status', { length: 10 }).notNull().default('ativa'),
    ultimaCompetenciaGerada: date('ultima_competencia_gerada'),
  },
  (t) => [
    primaryKey({ name: 'pk_cobrancas_recorrentes', columns: [t.id] }),
    foreignKey({
      name: 'fk_cobrancas_recorrentes_pessoa_id',
      columns: [t.pessoaId],
      foreignColumns: [pessoas.id],
    }),
    foreignKey({
      name: 'fk_cobrancas_recorrentes_plano_contas_id',
      columns: [t.planoContasId],
      foreignColumns: [planosContas.id],
    }),
    foreignKey({ name: 'fk_cobrancas_recorrentes_loja_id', columns: [t.lojaId], foreignColumns: [lojas.id] }),
    foreignKey({
      name: 'fk_cobrancas_recorrentes_forma_pagamento_id',
      columns: [t.formaPagamentoId],
      foreignColumns: [formasPagamento.id],
    }),
    // A tarefa diária das indeterminadas lê as ativas.
    index('ix_cobrancas_recorrentes_status').on(t.status),
    index('ix_cobrancas_recorrentes_pessoa_id').on(t.pessoaId),
    index('ix_cobrancas_recorrentes_plano_contas_id').on(t.planoContasId),
    index('ix_cobrancas_recorrentes_loja_id').on(t.lojaId),
    index('ix_cobrancas_recorrentes_forma_pagamento_id').on(t.formaPagamentoId),
    check('ck_cobrancas_recorrentes_tipo', sql`tipo in (${listaSql(TIPOS_CONTA_FINANCEIRA)})`),
    check('ck_cobrancas_recorrentes_valor', sql`valor > 0`),
    check('ck_cobrancas_recorrentes_dia_vencimento', sql`dia_vencimento between 1 and 31`),
    check('ck_cobrancas_recorrentes_primeiro_mes', sql`extract(day from primeiro_mes) = 1`),
    check('ck_cobrancas_recorrentes_termino', sql.raw(checkTerminoCobranca)),
    check('ck_cobrancas_recorrentes_status', sql`status in (${listaSql(STATUS_COBRANCA_RECORRENTE)})`),
  ],
);

/**
 * D/C: a conta a pagar ou a receber, o documento ("Boleto Ambev NF 12345"; MD 3.9.4). `valor_total` = Σ `valor` das
 * parcelas (sem acréscimo nem desconto). O **snapshot** da forma (F4-Q5 = D298, padrão até a confirmação do dono):
 * `conta_corrente_prevista_id`, `plano_contas_id`, `taxa_pct` e `dias_recebimento` são gravados quando a conta nasce;
 * mudar o cadastro da forma vale só para as próximas.
 */
export const contasFinanceiras = pgTable(
  'contas_financeiras',
  {
    ...colunasPadrao(),
    ...colunasAutoria(),
    codigo: integer('codigo')
      .notNull()
      .default(sql`nextval('seq_codigo_contas_financeiras')`),
    tipo: varchar('tipo', { length: 7 }).notNull(),
    // 30 caracteres (o MD tinha 15, e o plano, 20): `recebimento_crediario` tem 21.
    origem: varchar('origem', { length: 30 }).notNull().default('manual'),
    origemId: uuid('origem_id'),
    /**
     * Parte da chave de idempotência (`uq_contas_financeiras_origem`), nunca nula: o pagamento da venda, a sessão × forma
     * × sequência, `automatica:<forma>` ou `conferencia:<conferido_em>` do fechamento; `''` quando a origem tem uma conta
     * só (a nota, o recebimento, a baixa interna).
     */
    origemItem: varchar('origem_item', { length: 60 }).notNull().default(''),
    pessoaId: uuid('pessoa_id'),
    descricao: varchar('descricao', { length: 150 }).notNull(),
    /** Nº da NF, do boleto ou do contrato. */
    documento: varchar('documento', { length: 40 }),
    lojaId: uuid('loja_id').notNull(),
    /** Analítica, do tipo compatível (conferido pelo núcleo, F4-B3). */
    planoContasId: uuid('plano_contas_id').notNull(),
    dataLancamento: date('data_lancamento')
      .notNull()
      .default(sql`current_date`),
    /** 1º dia do mês; nas automáticas, o mês do dia operacional. */
    competencia: date('competencia').notNull(),
    /** A forma prevista. */
    formaPagamentoId: uuid('forma_pagamento_id'),
    /** Snapshot: a conta corrente da forma quando a conta nasceu (a adquirente do cartão, a do boleto…). */
    contaCorrentePrevistaId: uuid('conta_corrente_prevista_id'),
    /** Snapshot da forma: a taxa da adquirente (a precisão do `formas_pagamento.taxa_pct`). */
    taxaPct: numeric('taxa_pct', { precision: 7, scale: 4 }),
    /** Snapshot da forma: o prazo de recebimento em dias. */
    diasRecebimento: smallint('dias_recebimento'),
    valorTotal: dinheiro('valor_total').notNull(),
    cobrancaRecorrenteId: uuid('cobranca_recorrente_id'),
    /** A venda das contas a receber geradas pela integração. */
    vendaId: uuid('venda_id'),
    observacoes: text('observacoes'),
  },
  (t) => [
    primaryKey({ name: 'pk_contas_financeiras', columns: [t.id] }),
    foreignKey({
      name: 'fk_contas_financeiras_pessoa_id',
      columns: [t.pessoaId],
      foreignColumns: [pessoas.id],
    }),
    foreignKey({ name: 'fk_contas_financeiras_loja_id', columns: [t.lojaId], foreignColumns: [lojas.id] }),
    foreignKey({
      name: 'fk_contas_financeiras_plano_contas_id',
      columns: [t.planoContasId],
      foreignColumns: [planosContas.id],
    }),
    foreignKey({
      name: 'fk_contas_financeiras_forma_pagamento_id',
      columns: [t.formaPagamentoId],
      foreignColumns: [formasPagamento.id],
    }),
    foreignKey({
      name: 'fk_contas_financeiras_conta_corrente_prevista_id',
      columns: [t.contaCorrentePrevistaId],
      foreignColumns: [contasCorrentes.id],
    }),
    foreignKey({
      name: 'fk_contas_financeiras_cobranca_recorrente_id',
      columns: [t.cobrancaRecorrenteId],
      foreignColumns: [cobrancasRecorrentes.id],
    }),
    foreignKey({ name: 'fk_contas_financeiras_venda_id', columns: [t.vendaId], foreignColumns: [vendas.id] }),
    uniqueIndex('uq_contas_financeiras_codigo').on(t.codigo),
    // A chave de idempotência da integração (o MD só tinha o `ix_…_origem`, não único); serve também à busca pela origem.
    uniqueIndex('uq_contas_financeiras_origem')
      .on(t.origem, t.origemId, t.origemItem)
      .where(sql`excluido_em is null`),
    index('ix_contas_financeiras_tipo_loja').on(t.tipo, t.lojaId),
    index('ix_contas_financeiras_pessoa_id').on(t.pessoaId),
    index('ix_contas_financeiras_venda_id').on(t.vendaId),
    index('ix_contas_financeiras_loja_id').on(t.lojaId),
    index('ix_contas_financeiras_plano_contas_id').on(t.planoContasId),
    index('ix_contas_financeiras_forma_pagamento_id').on(t.formaPagamentoId),
    index('ix_contas_financeiras_conta_corrente_prevista_id').on(t.contaCorrentePrevistaId),
    index('ix_contas_financeiras_cobranca_recorrente_id').on(t.cobrancaRecorrenteId),
    check('ck_contas_financeiras_tipo', sql`tipo in (${listaSql(TIPOS_CONTA_FINANCEIRA)})`),
    check('ck_contas_financeiras_origem', sql`origem in (${listaSql(ORIGENS_CONTA_FINANCEIRA)})`),
    check('ck_contas_financeiras_competencia', sql`extract(day from competencia) = 1`),
    check(
      'ck_contas_financeiras_pessoa',
      sql`pessoa_id is not null or origem in (${listaSql(ORIGENS_CONTA_SEM_PESSOA)})`,
    ),
    check('ck_contas_financeiras_valor', sql`valor_total > 0`),
    check(
      'ck_contas_financeiras_snapshot',
      sql`(taxa_pct is null or taxa_pct between 0 and 100) and (dias_recebimento is null or dias_recebimento >= 0)`,
    ),
  ],
);

/**
 * D/C: cada vencimento da conta, a linha das listagens de Contas a Pagar e a Receber (MD 3.9.5). `valor_liquido` (coluna
 * gerada) = valor + acréscimo − desconto; `valor_pago` = Σ `valor_abatido` das baixas válidas (projeção do núcleo,
 * F4-B3); saldo = `valor_liquido − valor_pago`. A **taxa da adquirente** fica no `desconto` da parcela do cartão (o
 * `valor` é o bruto e o `valor_liquido`, o líquido previsto; plano › Padrões): o MD tinha `taxa_valor` e
 * `valor_liquido_previsto`, que seriam a mesma coisa duas vezes. Editável (vencimento, acréscimo, desconto, código de
 * barras e observação; o valor só na origem `manual`) só `em_aberto` e sem baixa válida (trigger da 0036).
 */
export const parcelasFinanceiras = pgTable(
  'parcelas_financeiras',
  {
    ...colunasPadrao(),
    ...colunasAutoria(),
    contaId: uuid('conta_id').notNull(),
    numero: smallint('numero').notNull(),
    /** n, para a exibição "2/5". */
    quantidadeParcelas: smallint('quantidade_parcelas').notNull(),
    vencimento: date('vencimento').notNull(),
    valor: dinheiro('valor').notNull(),
    acrescimo: dinheiro('acrescimo').notNull().default('0'),
    desconto: dinheiro('desconto').notNull().default('0'),
    valorLiquido: dinheiro('valor_liquido')
      .notNull()
      .generatedAlwaysAs(sql`valor + acrescimo - desconto`),
    valorPago: dinheiro('valor_pago').notNull().default('0'),
    /** Filtro de Contas a Receber. */
    formaPagamentoId: uuid('forma_pagamento_id'),
    pagamentoVendaId: uuid('pagamento_venda_id'),
    /** Pagar: linha digitável, código de barras ou PIX copia e cola. */
    codigoBarrasPix: text('codigo_barras_pix'),
    observacao: varchar('observacao', { length: 255 }),
    situacao: varchar('situacao', { length: 14 }).notNull().default('em_aberto'),
    /** Data da última baixa válida (filtro "Data de Pagamento"). */
    dataPagamento: date('data_pagamento'),
    canceladaEm: timestamptz('cancelada_em'),
    motivoCancelamento: varchar('motivo_cancelamento', { length: 255 }),
    renegociadaEmContaId: uuid('renegociada_em_conta_id'),
  },
  (t) => [
    primaryKey({ name: 'pk_parcelas_financeiras', columns: [t.id] }),
    foreignKey({
      name: 'fk_parcelas_financeiras_conta_id',
      columns: [t.contaId],
      foreignColumns: [contasFinanceiras.id],
    }),
    foreignKey({
      name: 'fk_parcelas_financeiras_forma_pagamento_id',
      columns: [t.formaPagamentoId],
      foreignColumns: [formasPagamento.id],
    }),
    foreignKey({
      name: 'fk_parcelas_financeiras_pagamento_venda_id',
      columns: [t.pagamentoVendaId],
      foreignColumns: [pagamentosVenda.id],
    }),
    foreignKey({
      name: 'fk_parcelas_financeiras_renegociada_em_conta_id',
      columns: [t.renegociadaEmContaId],
      foreignColumns: [contasFinanceiras.id],
    }),
    uniqueIndex('uq_parcelas_financeiras_conta_numero').on(t.contaId, t.numero),
    index('ix_parcelas_financeiras_vencimento_situacao').on(t.vencimento, t.situacao),
    index('ix_parcelas_financeiras_forma_pagamento_id').on(t.formaPagamentoId),
    index('ix_parcelas_financeiras_data_pagamento').on(t.dataPagamento),
    index('ix_parcelas_financeiras_pagamento_venda_id').on(t.pagamentoVendaId),
    index('ix_parcelas_financeiras_renegociada_em_conta_id').on(t.renegociadaEmContaId),
    check(
      'ck_parcelas_financeiras_valores',
      sql`valor > 0 and acrescimo >= 0 and desconto >= 0 and desconto <= valor + acrescimo and valor_pago >= 0`,
    ),
    check('ck_parcelas_financeiras_situacao', sql`situacao in (${listaSql(SITUACOES_PARCELA_FINANCEIRA)})`),
    // Até 120 parcelas (o lançamento manual e as duplicatas da NF-e; plano › Padrões).
    check(
      'ck_parcelas_financeiras_numero',
      sql`numero between 1 and quantidade_parcelas and quantidade_parcelas <= 120`,
    ),
    check(
      'ck_parcelas_financeiras_cancelada',
      sql`(situacao = 'cancelada') = (cancelada_em is not null) and (situacao <> 'cancelada' or motivo_cancelamento is not null)`,
    ),
    check(
      'ck_parcelas_financeiras_renegociada',
      sql`(situacao = 'renegociada') = (renegociada_em_conta_id is not null)`,
    ),
  ],
);

/**
 * D: cada pagamento ou recebimento de uma parcela, parcial ou total (MD 3.9.6). `valor_abatido` (coluna gerada) =
 * valor_pago − juros − multa + desconto, o quanto sai do saldo; nunca negativo na baixa normal (juros e multa são
 * pagos antes do principal e limitados ao que foi pago; plano › Padrões) e nunca positivo no estorno. O estorno é uma
 * baixa nova com os valores negativos e `estorno_de_id`; a original só ganha as três colunas do estorno (trigger da
 * 0036). `conta_corrente_id` é nula só na baixa sem dinheiro (a compensação com o crédito do cliente, a despesa da baixa
 * interna, a conta importada já paga): o movimento exige a conta.
 */
export const baixasFinanceiras = pgTable(
  'baixas_financeiras',
  {
    ...colunasPadrao(),
    ...colunasAutoria(),
    parcelaId: uuid('parcela_id').notNull(),
    dataPagamento: date('data_pagamento').notNull(),
    /** O dinheiro movimentado. */
    valorPago: dinheiro('valor_pago').notNull(),
    juros: dinheiro('juros').notNull().default('0'),
    multa: dinheiro('multa').notNull().default('0'),
    /** Concedido (receber) ou obtido (pagar) na baixa. */
    desconto: dinheiro('desconto').notNull().default('0'),
    valorAbatido: dinheiro('valor_abatido')
      .notNull()
      .generatedAlwaysAs(sql`valor_pago - juros - multa + desconto`),
    contaCorrenteId: uuid('conta_corrente_id'),
    formaPagamentoId: uuid('forma_pagamento_id'),
    // 20 caracteres (o MD tinha 12): `crediario_caixa` tem 15.
    origem: varchar('origem', { length: 20 }).notNull().default('manual'),
    observacao: varchar('observacao', { length: 255 }),
    movimentoContaCorrenteId: uuid('movimento_conta_corrente_id'),
    estornoDeId: uuid('estorno_de_id'),
    /** Marcada na original quando estornada (uma vez; nada é apagado). */
    estornada: boolean('estornada').notNull().default(false),
    estornadaEm: timestamptz('estornada_em'),
    motivoEstorno: varchar('motivo_estorno', { length: 255 }),
  },
  (t) => [
    primaryKey({ name: 'pk_baixas_financeiras', columns: [t.id] }),
    foreignKey({
      name: 'fk_baixas_financeiras_parcela_id',
      columns: [t.parcelaId],
      foreignColumns: [parcelasFinanceiras.id],
    }),
    foreignKey({
      name: 'fk_baixas_financeiras_conta_corrente_id',
      columns: [t.contaCorrenteId],
      foreignColumns: [contasCorrentes.id],
    }),
    foreignKey({
      name: 'fk_baixas_financeiras_forma_pagamento_id',
      columns: [t.formaPagamentoId],
      foreignColumns: [formasPagamento.id],
    }),
    foreignKey({
      name: 'fk_baixas_financeiras_movimento_conta_corrente_id',
      columns: [t.movimentoContaCorrenteId],
      foreignColumns: [movimentosContaCorrente.id],
    }),
    foreignKey({
      name: 'fk_baixas_financeiras_estorno_de_id',
      columns: [t.estornoDeId],
      foreignColumns: [t.id],
    }),
    index('ix_baixas_financeiras_parcela_id').on(t.parcelaId),
    index('ix_baixas_financeiras_data_pagamento').on(t.dataPagamento),
    // Uma baixa de estorno por baixa; um movimento por baixa (ERP 14.1: a baixa "gera" o movimento).
    uniqueIndex('uq_baixas_financeiras_estorno')
      .on(t.estornoDeId)
      .where(sql`estorno_de_id is not null`),
    uniqueIndex('uq_baixas_financeiras_movimento')
      .on(t.movimentoContaCorrenteId)
      .where(sql`movimento_conta_corrente_id is not null`),
    index('ix_baixas_financeiras_conta_corrente_id').on(t.contaCorrenteId),
    index('ix_baixas_financeiras_forma_pagamento_id').on(t.formaPagamentoId),
    check(
      'ck_baixas_financeiras_valores',
      sql`(estorno_de_id is null and valor_pago > 0 and juros >= 0 and multa >= 0 and desconto >= 0) or (estorno_de_id is not null and valor_pago < 0 and juros <= 0 and multa <= 0 and desconto <= 0)`,
    ),
    check(
      'ck_baixas_financeiras_abatido',
      sql`(estorno_de_id is null and valor_abatido >= 0) or (estorno_de_id is not null and valor_abatido <= 0)`,
    ),
    check('ck_baixas_financeiras_origem', sql`origem in (${listaSql(ORIGENS_BAIXA_FINANCEIRA)})`),
    // A baixa de estorno não é estornada; a original estornada tem a data e o motivo.
    check(
      'ck_baixas_financeiras_estornada',
      sql`estornada = (estornada_em is not null) and (not estornada or motivo_estorno is not null) and (estorno_de_id is null or not estornada)`,
    ),
    check(
      'ck_baixas_financeiras_conta',
      sql`movimento_conta_corrente_id is null or conta_corrente_id is not null`,
    ),
  ],
);
