/**
 * O crédito do cliente no caixa (Fase 4, F4-B21; migração 0038; README da API › decisão 331): a **reserva de limite**
 * do caixa online (MD 3.9.9; SYNC 14.1) e o **recebimento de crediário** no caixa, com os pagamentos (MD 3.12.5; SYNC
 * 9.25; PDV 16.13).
 *
 * - `reservas_credito` é só da nuvem (a API online grava, F4-B23): não desce nem sobe por evento, e fica fora do
 *   `Esquema.g.cs`.
 * - `recebimentos_crediario` e `pagamentos_recebimento_crediario` nascem no PDV e sobem no `crediario.recebido` (e no
 *   `crediario.recebimento_cancelado`): tabelas de movimento do `Esquema.g.cs` (`TABELAS_MOVIMENTO_PDV`), que o PDV
 *   mapeia no F4-B28. Nada daqui desce ao PDV (`fn_versao_local`).
 *
 * Objetos que o drizzle-kit não gera ficam na migração customizada (0038): os triggers de versão, de imutabilidade, o
 * do cancelamento (só na sessão do mesmo terminal, sem volta) e os que proíbem a exclusão física.
 */
import { sql } from 'drizzle-orm';
import {
  boolean,
  char,
  check,
  date,
  foreignKey,
  index,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  smallint,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import { colunasPadrao, timestamptz } from '../../colunas.js';
import { usuarios } from './acesso.js';
import { sessoesCaixa } from './caixa.js';
import { caixas, lojas } from './estrutura.js';
import { formasPagamento } from './financeiro.js';
import { contasFinanceiras } from './financeiro-lancamentos.js';
import { pessoas } from './pessoas.js';
import { terminais } from './sincronizacao.js';
import { STATUS_PAGAMENTO_VENDA } from './vendas.js';

const listaSql = (valores: readonly string[]) => sql.raw(valores.map((v) => `'${v}'`).join(','));
const dinheiro = (nome: string) => numeric(nome, { precision: 15, scale: 2 });
const percentual = (nome: string) => numeric(nome, { precision: 7, scale: 4 });

/**
 * As formas do recebimento de crediário no caixa (PDV 16.13 item 4): a mesma lista do contrato
 * (`TIPOS_FORMA_RECEBIMENTO_CREDIARIO` do `@genesis/shared`, conferida pelo `contratos-eventos.spec.ts`).
 */
export const TIPOS_FORMA_RECEBIMENTO_CREDIARIO = [
  'dinheiro',
  'pix',
  'cartao_credito',
  'cartao_debito',
] as const;

/** Os estados da reserva de limite: os mesmos da `reservas_vale` (F4-Q12 = D305: o mesmo desenho do vale). */
export const STATUS_RESERVA_CREDITO = ['ativa', 'consumida', 'liberada', 'expirada'] as const;

/**
 * C (—): reserva de limite de crédito feita por um caixa online antes de lançar o pagamento a prazo (MD 3.9.9; SYNC
 * 14.1). O mesmo desenho da `reservas_vale` (D305): várias ativas por pessoa (caixas diferentes), uma por pagamento,
 * com o `em_uso_desde` da consulta em curso; consumida só pelo `venda.finalizada` do mesmo `pagamento_venda_id`,
 * liberada pelo cancelamento ou pelo pagamento removido, expirada pela tarefa por minuto (F4-B23).
 */
export const reservasCredito = pgTable(
  'reservas_credito',
  {
    ...colunasPadrao(),
    pessoaId: uuid('pessoa_id').notNull(),
    terminalId: uuid('terminal_id').notNull(),
    lojaId: uuid('loja_id').notNull(),
    // Ids gerados no PDV antes da reserva (a venda ainda não existe na nuvem): sem FK.
    vendaId: uuid('venda_id').notNull(),
    pagamentoVendaId: uuid('pagamento_venda_id').notNull(),
    valor: dinheiro('valor').notNull(),
    status: varchar('status', { length: 10 }).notNull().default('ativa'),
    expiraEm: timestamptz('expira_em').notNull(),
    emUsoDesde: timestamptz('em_uso_desde'),
    consumidaEm: timestamptz('consumida_em'),
    liberadaEm: timestamptz('liberada_em'),
    // A requisição online que criou a reserva (SYNC 20.4; a chave da `requisicoes_terminal`), para o reenvio achar a
    // mesma reserva.
    requisicaoId: uuid('requisicao_id').notNull(),
  },
  (t) => [
    primaryKey({ name: 'pk_reservas_credito', columns: [t.id] }),
    foreignKey({
      name: 'fk_reservas_credito_pessoa_id',
      columns: [t.pessoaId],
      foreignColumns: [pessoas.id],
    }),
    foreignKey({
      name: 'fk_reservas_credito_terminal_id',
      columns: [t.terminalId],
      foreignColumns: [terminais.id],
    }),
    foreignKey({ name: 'fk_reservas_credito_loja_id', columns: [t.lojaId], foreignColumns: [lojas.id] }),
    uniqueIndex('uq_reservas_credito_pagamento').on(t.pagamentoVendaId),
    index('ix_reservas_credito_pessoa_id_status').on(t.pessoaId, t.status),
    index('ix_reservas_credito_terminal_id').on(t.terminalId),
    index('ix_reservas_credito_loja_id').on(t.lojaId),
    check('ck_reservas_credito_status', sql`status in (${listaSql(STATUS_RESERVA_CREDITO)})`),
    check('ck_reservas_credito_valor', sql`valor > 0`),
  ],
);

/**
 * D: recebimento de parcelas de crediário no caixa (MD 3.12.5; SYNC 9.25; PDV 16.13). Imutável fora das colunas de
 * cancelamento e do `excedente` (`tg_recebimentos_crediario_imutavel`, 0038); o cancelamento é de mão única e só na
 * sessão do mesmo terminal (`tg_recebimentos_crediario_cancelamento`).
 */
export const recebimentosCrediario = pgTable(
  'recebimentos_crediario',
  {
    ...colunasPadrao(),
    sessaoCaixaId: uuid('sessao_caixa_id').notNull(),
    lojaId: uuid('loja_id').notNull(),
    caixaId: uuid('caixa_id').notNull(),
    terminalId: uuid('terminal_id').notNull(),
    operadorId: uuid('operador_id').notNull(),
    pessoaId: uuid('pessoa_id').notNull(),
    valorTotal: dinheiro('valor_total').notNull(),
    valorJuros: dinheiro('valor_juros').notNull().default('0'),
    valorMulta: dinheiro('valor_multa').notNull().default('0'),
    valorDesconto: dinheiro('valor_desconto').notNull().default('0'),
    // As parcelas na ordem do caixa: `[{parcela_financeira_id, valor_principal, juros, multa}]` (o `alocarRecebimento`).
    parcelas: jsonb('parcelas').notNull(),
    ocorridoEm: timestamptz('ocorrido_em').notNull(),
    // O `credito_em_aberto` que o caixa via (só payload na SYNC 9.25, gravado da raiz do `crediario.recebido`): o
    // alerta de divergência compara com o saldo da nuvem (F4-B25). Nulo só na linha que não veio do caixa.
    saldoLocalAntes: dinheiro('saldo_local_antes'),
    // O valor acima do que as parcelas ainda deviam (dois caixas offline, a parcela paga por outro canal), calculado
    // pela nuvem ao aplicar: vira crédito do cliente com o alerta `RECEBIMENTO_CREDIARIO_A_MAIOR` (F4-Q10 = D303).
    excedente: dinheiro('excedente').notNull().default('0'),
    cancelado: boolean('cancelado').notNull().default(false),
    canceladoEm: timestamptz('cancelado_em'),
    canceladoPorId: uuid('cancelado_por_id'),
    motivoCancelamento: varchar('motivo_cancelamento', { length: 255 }),
    // A sessão em que o cancelamento aconteceu (raiz do `crediario.recebimento_cancelado`): sempre a aberta do mesmo
    // terminal (PDV 16.13 item 10), conferida pelo trigger do cancelamento.
    sessaoCaixaCancelamentoId: uuid('sessao_caixa_cancelamento_id'),
  },
  (t) => [
    primaryKey({ name: 'pk_recebimentos_crediario', columns: [t.id] }),
    foreignKey({
      name: 'fk_recebimentos_crediario_sessao_caixa_id',
      columns: [t.sessaoCaixaId],
      foreignColumns: [sessoesCaixa.id],
    }),
    foreignKey({
      name: 'fk_recebimentos_crediario_loja_id',
      columns: [t.lojaId],
      foreignColumns: [lojas.id],
    }),
    foreignKey({
      name: 'fk_recebimentos_crediario_caixa_id',
      columns: [t.caixaId],
      foreignColumns: [caixas.id],
    }),
    foreignKey({
      name: 'fk_recebimentos_crediario_terminal_id',
      columns: [t.terminalId],
      foreignColumns: [terminais.id],
    }),
    foreignKey({
      name: 'fk_recebimentos_crediario_operador_id',
      columns: [t.operadorId],
      foreignColumns: [usuarios.id],
    }),
    foreignKey({
      name: 'fk_recebimentos_crediario_pessoa_id',
      columns: [t.pessoaId],
      foreignColumns: [pessoas.id],
    }),
    foreignKey({
      name: 'fk_recebimentos_crediario_cancelado_por_id',
      columns: [t.canceladoPorId],
      foreignColumns: [usuarios.id],
    }),
    foreignKey({
      name: 'fk_recebimentos_crediario_sessao_caixa_cancelamento_id',
      columns: [t.sessaoCaixaCancelamentoId],
      foreignColumns: [sessoesCaixa.id],
    }),
    index('ix_recebimentos_crediario_sessao_caixa_id').on(t.sessaoCaixaId),
    index('ix_recebimentos_crediario_pessoa_id').on(t.pessoaId),
    index('ix_recebimentos_crediario_loja_ocorrido').on(t.lojaId, t.ocorridoEm),
    index('ix_recebimentos_crediario_caixa_id').on(t.caixaId),
    index('ix_recebimentos_crediario_terminal_id').on(t.terminalId),
    index('ix_recebimentos_crediario_operador_id').on(t.operadorId),
    index('ix_recebimentos_crediario_cancelado_por_id').on(t.canceladoPorId),
    index('ix_recebimentos_crediario_sessao_caixa_cancelamento_id').on(t.sessaoCaixaCancelamentoId),
    check(
      'ck_recebimentos_crediario_valores',
      sql`valor_total > 0 and valor_juros >= 0 and valor_multa >= 0 and valor_desconto >= 0 and excedente >= 0`,
    ),
    check(
      'ck_recebimentos_crediario_cancelado',
      sql`not cancelado or (cancelado_em is not null and motivo_cancelamento is not null)`,
    ),
    check(
      'ck_recebimentos_crediario_sessao_cancelamento',
      sql`sessao_caixa_cancelamento_id is null or cancelado`,
    ),
    // O recebimento aberto não leva nada do cancelamento: fecha o insert com `cancelado = false` e a data, o autor ou o
    // motivo preenchidos (o `nasce_aberto` olha só o `cancelado` e a sessão) e o update dessas colunas antes do
    // cancelamento, que depois ficariam imutáveis com os valores errados.
    check(
      'ck_recebimentos_crediario_aberto',
      sql`cancelado or (cancelado_em is null and cancelado_por_id is null and motivo_cancelamento is null)`,
    ),
    check('ck_recebimentos_crediario_parcelas', sql`jsonb_typeof(parcelas) = 'array'`),
  ],
);

/**
 * D: pagamento do recebimento de crediário (MD 3.12.5): as colunas de `pagamentos_venda` (inclusive `status` e o
 * estorno pelo `status`), com `recebimento_crediario_id` no lugar de `venda_id`, só nas formas do recebimento
 * (dinheiro, PIX e cartão; `TIPOS_FORMA_RECEBIMENTO_CREDIARIO`). `tef_transacao_id`, `pix_cobranca_id` e `vale_id`
 * ficam **sem** FK: o `crediario.recebido` não traz a transação nem a cobrança (o PDV envia o id; padrões da Fase 3,
 * decisão 220), e o handler confere (F4-B25).
 */
export const pagamentosRecebimentoCrediario = pgTable(
  'pagamentos_recebimento_crediario',
  {
    ...colunasPadrao(),
    recebimentoCrediarioId: uuid('recebimento_crediario_id').notNull(),
    sequencia: smallint('sequencia').notNull(),
    formaPagamentoId: uuid('forma_pagamento_id').notNull(),
    descricaoForma: varchar('descricao_forma', { length: 40 }).notNull(),
    meioPagamentoFiscal: varchar('meio_pagamento_fiscal', { length: 2 }).notNull(),
    tipoForma: varchar('tipo_forma', { length: 20 }).notNull(),
    valor: dinheiro('valor').notNull(),
    valorRecebido: dinheiro('valor_recebido'),
    troco: dinheiro('troco').notNull().default('0'),
    valorTaxaServico: dinheiro('valor_taxa_servico').notNull().default('0'),
    parcelas: smallint('parcelas').notNull().default(1),
    status: varchar('status', { length: 10 }).notNull().default('aprovado'),
    lancaQuitada: boolean('lanca_quitada').notNull(),
    taxaPct: percentual('taxa_pct').notNull().default('0'),
    pessoaId: uuid('pessoa_id'),
    indicadorPagamento: smallint('indicador_pagamento').notNull().default(0),
    dataPagamento: date('data_pagamento'),
    cnpjPagamento: varchar('cnpj_pagamento', { length: 14 }),
    ufPagamento: char('uf_pagamento', { length: 2 }),
    tipoIntegracao: smallint('tipo_integracao'),
    bandeira: varchar('bandeira', { length: 2 }),
    bandeiraNome: varchar('bandeira_nome', { length: 30 }),
    adquirente: varchar('adquirente', { length: 40 }),
    cnpjCredenciadora: varchar('cnpj_credenciadora', { length: 14 }),
    nsu: varchar('nsu', { length: 20 }),
    autorizacao: varchar('autorizacao', { length: 20 }),
    cartaoMascarado: varchar('cartao_mascarado', { length: 20 }),
    cnpjBeneficiario: varchar('cnpj_beneficiario', { length: 14 }),
    idTerminalPagamento: varchar('id_terminal_pagamento', { length: 40 }),
    tefTransacaoId: uuid('tef_transacao_id'),
    pixCobrancaId: uuid('pix_cobranca_id'),
    valeId: uuid('vale_id'),
    transferidoDeId: uuid('transferido_de_id'),
    autorizadoPorId: uuid('autorizado_por_id'),
    // → `contas_financeiras`: a conta a receber da credenciadora ou do PSP, gravada pela nuvem (F4-B25), como a do
    // `pagamentos_venda`, mas com a FK comum (a tabela nasce junto, sem linhas a validar); livre no trigger de
    // imutabilidade.
    contaFinanceiraId: uuid('conta_financeira_id'),
  },
  (t) => [
    primaryKey({ name: 'pk_pagamentos_recebimento_crediario', columns: [t.id] }),
    foreignKey({
      name: 'fk_pagamentos_recebimento_crediario_recebimento_crediario_id',
      columns: [t.recebimentoCrediarioId],
      foreignColumns: [recebimentosCrediario.id],
    }),
    foreignKey({
      name: 'fk_pagamentos_recebimento_crediario_forma_pagamento_id',
      columns: [t.formaPagamentoId],
      foreignColumns: [formasPagamento.id],
    }),
    foreignKey({
      name: 'fk_pagamentos_recebimento_crediario_pessoa_id',
      columns: [t.pessoaId],
      foreignColumns: [pessoas.id],
    }),
    foreignKey({
      name: 'fk_pagamentos_recebimento_crediario_transferido_de_id',
      columns: [t.transferidoDeId],
      foreignColumns: [t.id],
    }),
    foreignKey({
      name: 'fk_pagamentos_recebimento_crediario_autorizado_por_id',
      columns: [t.autorizadoPorId],
      foreignColumns: [usuarios.id],
    }),
    foreignKey({
      name: 'fk_pagamentos_recebimento_crediario_conta_financeira_id',
      columns: [t.contaFinanceiraId],
      foreignColumns: [contasFinanceiras.id],
    }),
    uniqueIndex('uq_pagamentos_recebimento_crediario_sequencia').on(t.recebimentoCrediarioId, t.sequencia),
    index('ix_pagamentos_recebimento_crediario_forma_pagamento_id').on(t.formaPagamentoId),
    index('ix_pagamentos_recebimento_crediario_nsu').on(t.nsu),
    index('ix_pagamentos_recebimento_crediario_pessoa_id').on(t.pessoaId),
    index('ix_pagamentos_recebimento_crediario_tef_transacao_id').on(t.tefTransacaoId),
    index('ix_pagamentos_recebimento_crediario_pix_cobranca_id').on(t.pixCobrancaId),
    index('ix_pagamentos_recebimento_crediario_transferido_de_id').on(t.transferidoDeId),
    index('ix_pagamentos_recebimento_crediario_autorizado_por_id').on(t.autorizadoPorId),
    index('ix_pagamentos_recebimento_crediario_conta_financeira_id').on(t.contaFinanceiraId),
    check(
      'ck_pagamentos_recebimento_crediario_valor',
      sql`valor > 0 and troco >= 0 and valor_taxa_servico between 0 and valor`,
    ),
    check('ck_pagamentos_recebimento_crediario_status', sql`status in (${listaSql(STATUS_PAGAMENTO_VENDA)})`),
    check(
      'ck_pagamentos_recebimento_crediario_tipo_forma',
      sql`tipo_forma in (${listaSql(TIPOS_FORMA_RECEBIMENTO_CREDIARIO)})`,
    ),
    check('ck_pagamentos_recebimento_crediario_troco', sql`troco = 0 or tipo_forma = 'dinheiro'`),
    check('ck_pagamentos_recebimento_crediario_parcelas', sql`parcelas >= 1`),
    check(
      'ck_pagamentos_recebimento_crediario_tipo_integracao',
      sql`tipo_integracao is null or tipo_integracao in (1,2)`,
    ),
    check('ck_pagamentos_recebimento_crediario_indicador', sql`indicador_pagamento in (0,1)`),
    check(
      'ck_pagamentos_recebimento_crediario_uf_pagamento',
      sql`(cnpj_pagamento is null) = (uf_pagamento is null)`,
    ),
  ],
);
