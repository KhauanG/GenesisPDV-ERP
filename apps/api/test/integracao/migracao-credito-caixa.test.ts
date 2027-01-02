/**
 * Migração 0038 (Fase 4, F4-B21; MD 3.5.5, 3.9.9 e 3.12.5; SYNC 9.25; README da API › decisão 331) em empresa nova e
 * em empresa existente: a nova nasce com a reserva de limite (`reservas_credito`), o recebimento de crediário no caixa
 * e os pagamentos dele, e as três colunas novas do espelho `parcelas_credito_pessoas`; a existente (esquema da 0037
 * com loja, caixa, sessão, pessoa e uma parcela no espelho) recebe tudo **sem mudar nenhum dado nem versão** (as linhas
 * comparadas inteiras antes e depois, menos as colunas novas, que nascem nulas e zeradas). A preparação da 0038 valida
 * as FKs `not valid` da 0036 (idempotente). Também os CHECKs (um caso inválido por restrição), os índices únicos, a
 * imutabilidade, o trigger do cancelamento (mão única, só numa sessão do mesmo terminal), o recebimento que nasce sem
 * cancelamento, a exclusão física proibida e as referências do PDV sem FK, direto no banco.
 */
import { randomBytes } from 'node:crypto';
import type pg from 'pg';
import { uuidv7 } from 'uuidv7';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { garantirBanco } from '../../src/database/migracoes/controle.js';
import { aplicarMigracoes, type RelatoPreparacao } from '../../src/database/migracoes/executor.js';
import { lerMigracoes, PASTA_MIGRACOES_EMPRESA } from '../../src/database/migracoes/journal.js';
import {
  FKS_GANCHOS_FINANCEIRO,
  PREPARACOES_MIGRACAO_EMPRESA,
  validarFksGanchosFinanceiro,
} from '../../src/database/migracoes/preparacoes-empresa.js';
import { posMigracaoEmpresa } from '../../src/plataforma/provisionamento.js';
import { traduzirErroBanco } from '../../src/sync/erros.js';
import { conectar, consultar, criarAmbiente, urlDoBanco, type Ambiente } from './ambiente.js';

const TAG = '0038_credito_caixa';
const migracoes = lerMigracoes(PASTA_MIGRACOES_EMPRESA);
const corte = migracoes.findIndex((m) => m.tag === TAG);
const TABELAS = ['reservas_credito', 'recebimentos_crediario', 'pagamentos_recebimento_crediario'];
const ESPELHO = 'parcelas_credito_pessoas';

const banco = `genesis_t_${Date.now().toString(36)}${randomBytes(3).toString('hex')}_m38`;
let c: pg.Client;
let amb: Ambiente;
let bancoNovo: string;
const relatos: RelatoPreparacao[] = [];
const ids: Record<string, string> = {};
/** As linhas de antes da 0038, inteiras (to_jsonb), por tabela. */
let antes: Record<string, unknown[]> = {};

type Linha = Record<string, unknown>;

async function inserir(tabela: string, dados: Linha): Promise<string> {
  const colunas = Object.keys(dados);
  const { rows } = await c.query<{ id: string }>(
    `insert into ${tabela} (${colunas.join(', ')}) values (${colunas.map((_, i) => `$${i + 1}`).join(', ')}) returning id`,
    Object.values(dados),
  );
  return rows[0]!.id;
}

async function erroDe(p: Promise<unknown>, rotulo = ''): Promise<pg.DatabaseError> {
  try {
    await p;
  } catch (e) {
    return e as pg.DatabaseError;
  }
  throw new Error(`esperava erro do banco${rotulo && `: ${rotulo}`}`);
}

/** Cada caso viola exatamente a restrição esperada (e a API a traduziria para PAYLOAD_INVALIDO). */
async function recusados(casos: Array<[() => Promise<unknown>, string]>): Promise<void> {
  for (const [caso, restricao] of casos) {
    const e = await erroDe(caso(), restricao);
    expect(e, restricao).toMatchObject({ code: '23514', constraint: restricao });
    expect(traduzirErroBanco(e), restricao).toMatchObject({ codigo: 'PAYLOAD_INVALIDO' });
  }
}

async function duplicado(caso: () => Promise<unknown>, restricao: string): Promise<void> {
  expect(await erroDe(caso(), restricao), restricao).toMatchObject({ code: '23505', constraint: restricao });
}

const IMUTAVEL = { message: 'DOCUMENTO_IMUTAVEL' };
const SEM_EXCLUSAO = { message: 'EXCLUSAO_FISICA_PROIBIDA' };
const um = async (sql: string, params: unknown[] = []) =>
  (await c.query<{ id: string }>(sql, params)).rows[0]!.id;

/** O que a 0038 cria ou muda, lido do catálogo. */
async function estrutura(nome: string) {
  const lista = [...TABELAS, ESPELHO].map((t) => `'${t}'`).join(',');
  const colunas = await consultar<{
    tabela: string;
    coluna: string;
    tipo: string;
    nulo: string;
    padrao: string;
  }>(
    nome,
    `select table_name as tabela, column_name as coluna, data_type as tipo, is_nullable as nulo,
            coalesce(column_default, '') as padrao
       from information_schema.columns where table_schema = current_schema() and table_name in (${lista})
      order by 1, ordinal_position`,
  );
  const triggers = await consultar<{ tabela: string; definicao: string }>(
    nome,
    `select c.relname as tabela, pg_get_triggerdef(t.oid) as definicao from pg_trigger t
       join pg_class c on c.oid = t.tgrelid
      where not t.tgisinternal and c.relname in (${lista})
      order by 1, 2`,
  );
  const restricoes = await consultar<{ conname: string; tipo: string; valida: boolean; definicao: string }>(
    nome,
    `select conname, contype::text as tipo, convalidated as valida, pg_get_constraintdef(oid) as definicao
       from pg_constraint where conrelid::regclass::text in (${lista}) order by 1`,
  );
  const indices = await consultar<{ indexname: string; indexdef: string }>(
    nome,
    `select indexname, indexdef from pg_indexes where tablename in (${lista}) order by 1`,
  );
  return { colunas, triggers, restricoes, indices };
}

/** As linhas das tabelas que já existiam, inteiras, para comparar antes e depois. */
async function retrato(): Promise<Record<string, unknown[]>> {
  const r: Record<string, unknown[]> = {};
  for (const t of ['pessoas', 'sessoes_caixa', 'terminais', 'parcelas_financeiras']) {
    const { rows } = await c.query(`select to_jsonb(x) as linha from ${t} x order by id`);
    r[t] = rows.map((l: { linha: unknown }) => l.linha);
  }
  // As três colunas novas do espelho nascem nula e zeradas (conferidas no teste); o resto da linha, como estava.
  const { rows } = await c.query(
    `select to_jsonb(x) - 'inicio_juros' - 'juros_pagos_periodo' - 'multa_paga' as linha from ${ESPELHO} x order by id`,
  );
  r[ESPELHO] = rows.map((l: { linha: unknown }) => l.linha);
  return r;
}

function sessao(
  terminalId: string,
  caixaId: string,
  numeroCaixa: number,
  extra: Linha = {},
): Promise<string> {
  return inserir('sessoes_caixa', {
    loja_id: ids.loja,
    caixa_id: caixaId,
    numero_caixa: numeroCaixa,
    terminal_id: terminalId,
    operador_id: ids.usuario,
    dia_operacional: '2026-12-20',
    aberta_em: new Date(),
    fundo_troco: '100.00',
    ...extra,
  });
}

function recebimento(extra: Linha = {}): Promise<string> {
  return inserir('recebimentos_crediario', {
    sessao_caixa_id: ids.sessao,
    loja_id: ids.loja,
    caixa_id: ids.caixa,
    terminal_id: ids.terminal,
    operador_id: ids.usuario,
    pessoa_id: ids.pessoa,
    valor_total: '152.40',
    valor_juros: '2.40',
    parcelas: JSON.stringify([
      { parcela_financeira_id: ids.parcela, valor_principal: '150.00', juros: '2.40', multa: '0.00' },
    ]),
    ocorrido_em: new Date(),
    saldo_local_antes: '300.00',
    ...extra,
  });
}

function pagamento(recebimentoId: string, extra: Linha = {}): Promise<string> {
  return inserir('pagamentos_recebimento_crediario', {
    recebimento_crediario_id: recebimentoId,
    sequencia: 1,
    forma_pagamento_id: ids.forma,
    descricao_forma: 'Dinheiro',
    meio_pagamento_fiscal: '01',
    tipo_forma: 'dinheiro',
    valor: '152.40',
    valor_recebido: '160.00',
    troco: '7.60',
    lanca_quitada: true,
    ...extra,
  });
}

function reserva(extra: Linha = {}): Promise<string> {
  return inserir('reservas_credito', {
    pessoa_id: ids.pessoa,
    terminal_id: ids.terminal,
    loja_id: ids.loja,
    venda_id: uuidv7(),
    pagamento_venda_id: uuidv7(),
    valor: '50.00',
    expira_em: new Date(Date.now() + 600_000),
    requisicao_id: uuidv7(),
    ...extra,
  });
}

beforeAll(async () => {
  expect(corte).toBeGreaterThan(0);
  await garantirBanco(urlDoBanco(banco));
  c = await conectar(banco);
  await aplicarMigracoes(c, migracoes.slice(0, corte), { preparacoes: PREPARACOES_MIGRACAO_EMPRESA });
  await posMigracaoEmpresa(c, {
    codigo: 999_038,
    razaoSocial: 'Empresa Antiga Ltda',
    nomeFantasia: null,
    cnpj: '11222333000181',
    email: null,
    regime: 'simples_nacional',
  });
  // A empresa da 0037: loja, dois caixas com um terminal cada, uma sessão em cada, o cliente e uma parcela de crediário
  // no espelho (com a parcela do financeiro, pela FK da 0036).
  ids.estoque = await um("insert into estoques (nome) values ('Estoque Loja 1') returning id");
  ids.loja = await um(
    `insert into lojas (codigo, nome, razao_social, nome_fantasia, cnpj, estoque_id, cep, logradouro, numero, bairro,
       municipio_ibge, uf)
     values (1, 'Loja 1', 'Loja 1', 'Loja 1', '11222333000262', $1, '01001000', 'Praça da Sé', '1', 'Sé', 3550308, 'SP')
     returning id`,
    [ids.estoque],
  );
  ids.caixa = await um(
    "insert into caixas (loja_id, numero, descricao) values ($1, 1, 'Caixa 01') returning id",
    [ids.loja],
  );
  ids.caixa2 = await um(
    "insert into caixas (loja_id, numero, descricao) values ($1, 2, 'Caixa 02') returning id",
    [ids.loja],
  );
  ids.terminal = await um(
    'insert into terminais (loja_id, caixa_id, ativado_em) values ($1, $2, now()) returning id',
    [ids.loja, ids.caixa],
  );
  ids.terminal2 = await um(
    'insert into terminais (loja_id, caixa_id, ativado_em) values ($1, $2, now()) returning id',
    [ids.loja, ids.caixa2],
  );
  ids.usuario = await um(
    "insert into usuarios (nome, login, senha_hash, master) values ('Dono', 'dono', 'x', true) returning id",
  );
  ids.pessoa = await um("insert into pessoas (nome, tipo) values ('Cliente do Fiado', 'PF') returning id");
  ids.forma = await um(
    "select id from formas_pagamento where tipo_forma = 'dinheiro' and excluido_em is null limit 1",
  );
  ids.plano = await um(
    "select id from planos_contas where natureza = 'analitica' and excluido_em is null order by codigo limit 1",
  );
  ids.conta = await inserir('contas_financeiras', {
    tipo: 'receber',
    pessoa_id: ids.pessoa,
    descricao: 'Venda a prazo',
    loja_id: ids.loja,
    plano_contas_id: ids.plano,
    competencia: '2026-12-01',
    valor_total: '150.00',
  });
  ids.parcela = await inserir('parcelas_financeiras', {
    conta_id: ids.conta,
    numero: 1,
    quantidade_parcelas: 1,
    vencimento: '2026-12-10',
    valor: '150.00',
  });
  ids.espelho = await inserir(ESPELHO, {
    pessoa_id: ids.pessoa,
    parcela_financeira_id: ids.parcela,
    documento: 'L01-C01-000001',
    numero: 1,
    vencimento: '2026-12-10',
    valor: '150.00',
    saldo: '150.00',
    dias_atraso: 3,
  });
  ids.sessao = await sessao(ids.terminal, ids.caixa, 1);
  ids.sessao2 = await sessao(ids.terminal2, ids.caixa2, 2);
  antes = await retrato();

  await aplicarMigracoes(c, migracoes, {
    preparacoes: PREPARACOES_MIGRACAO_EMPRESA,
    ganchos: { aoPreparar: async (m, relato) => void (m.tag === TAG && relatos.push(relato)) },
  });

  amb = await criarAmbiente({ comApp: false });
  bancoNovo = (await amb.criarEmpresa()).nomeBanco;
}, 180_000);

afterAll(async () => {
  await c?.end();
  await consultar('postgres', `drop database if exists "${banco}" with (force)`);
  await amb?.fechar();
});

describe('migração 0038_credito_caixa (F4-B21)', () => {
  it('empresa nova e empresa existente terminam com a mesma estrutura', async () => {
    const nova = await estrutura(bancoNovo);
    const existente = await estrutura(banco);
    expect(existente).toEqual(nova);
    // Nada fica `not valid` nas tabelas novas (nem no espelho, depois da preparação).
    expect(nova.restricoes.filter((r) => !r.valida)).toEqual([]);
    const porTabela = (t: string) =>
      nova.triggers.filter((x) => x.tabela === t).map((x) => x.definicao.match(/TRIGGER (\w+)/)![1]);
    expect(porTabela('reservas_credito')).toEqual(['tg_reservas_credito_versao']);
    expect(porTabela('recebimentos_crediario')).toEqual([
      'tg_recebimentos_crediario_cancelamento',
      'tg_recebimentos_crediario_imutavel',
      'tg_recebimentos_crediario_nasce_aberto',
      'tg_recebimentos_crediario_sem_delete',
      'tg_recebimentos_crediario_sem_truncate',
      'tg_recebimentos_crediario_versao',
    ]);
    expect(porTabela('pagamentos_recebimento_crediario')).toEqual([
      'tg_pagamentos_recebimento_crediario_imutavel',
      'tg_pagamentos_recebimento_crediario_sem_delete',
      'tg_pagamentos_recebimento_crediario_sem_truncate',
      'tg_pagamentos_recebimento_crediario_versao',
    ]);
    // Nenhuma das três desce: a versão é a local.
    for (const t of TABELAS)
      expect(nova.triggers.find((x) => x.definicao.includes(`TRIGGER tg_${t}_versao `))!.definicao).toContain(
        'fn_versao_local()',
      );
    expect(nova.colunas.filter((x) => x.tabela === ESPELHO).map((x) => [x.coluna, x.nulo])).toEqual(
      expect.arrayContaining([
        ['inicio_juros', 'YES'],
        ['juros_pagos_periodo', 'NO'],
        ['multa_paga', 'NO'],
      ]),
    );
    expect(nova.indices.map((i) => i.indexname)).toEqual(
      expect.arrayContaining([
        'uq_reservas_credito_pagamento',
        'ix_reservas_credito_pessoa_id_status',
        'ix_recebimentos_crediario_sessao_caixa_id',
        'ix_recebimentos_crediario_pessoa_id',
        'uq_pagamentos_recebimento_crediario_sequencia',
      ]),
    );
  });

  it('a 0038 pega a trava de ordenação das versões antes de qualquer outro comando (a ordem do push)', () => {
    // As FKs novas travam `sessoes_caixa`, `pessoas` e as outras referenciadas; o push pega a 7300001 antes de gravá-las.
    const [primeiro] = migracoes[corte]!.comandos;
    expect(primeiro!.trim()).toMatch(/\nselect fn_trava_versao\(\);$/);
  });

  it('nenhum dado muda, e a linha do espelho ganha as colunas novas sem versão nova', async () => {
    expect(await retrato()).toEqual(antes);
    const { rows } = await c.query(
      `select inicio_juros, juros_pagos_periodo, multa_paga from ${ESPELHO} where id = $1`,
      [ids.espelho],
    );
    expect(rows[0]).toEqual({ inicio_juros: null, juros_pagos_periodo: '0.00', multa_paga: '0.00' });
  });

  it('a preparação da 0038 valida as FKs da 0036, e de novo não tem o que fazer', async () => {
    expect(relatos).toHaveLength(1);
    expect(relatos[0]).toEqual({
      avisos: [],
      dados: { validadas: FKS_GANCHOS_FINANCEIRO.map(([, fk]) => fk), sem_validar: 0 },
    });
    expect(await validarFksGanchosFinanceiro(c)).toBeUndefined();
    const { rows } = await c.query<{ n: number }>(
      'select count(*)::int as n from pg_constraint where conname = any($1) and convalidated',
      [FKS_GANCHOS_FINANCEIRO.map(([, fk]) => fk)],
    );
    expect(rows[0]).toEqual({ n: FKS_GANCHOS_FINANCEIRO.length });
  });

  it('com a tabela vazia (a empresa nova) valida e não relata; com linhas, relata', async () => {
    const refazerNaoValida = async (tabela: string, fk: string, coluna: string, alvo: string) => {
      await c.query(`alter table ${tabela} drop constraint ${fk}`);
      await c.query(
        `alter table ${tabela} add constraint ${fk} foreign key (${coluna}) references ${alvo} (id) not valid`,
      );
    };
    const valida = async (fk: string) =>
      (await c.query<{ v: boolean }>('select convalidated as v from pg_constraint where conname = $1', [fk]))
        .rows[0]?.v;
    await c.query('begin');
    try {
      const fkVazia = 'fk_recebimentos_conta_financeira_id';
      expect((await c.query('select 1 from recebimentos limit 1')).rowCount).toBe(0);
      await refazerNaoValida('recebimentos', fkVazia, 'conta_financeira_id', 'contas_financeiras');
      expect(await validarFksGanchosFinanceiro(c)).toBeUndefined();
      expect(await valida(fkVazia)).toBe(true);
      const fkComLinha = 'fk_parcelas_credito_pessoas_parcela_financeira_id';
      await refazerNaoValida(ESPELHO, fkComLinha, 'parcela_financeira_id', 'parcelas_financeiras');
      expect(await validarFksGanchosFinanceiro(c)).toEqual({
        avisos: [],
        dados: { validadas: [fkComLinha], sem_validar: 0 },
      });
      expect(await valida(fkComLinha)).toBe(true);
    } finally {
      await c.query('rollback');
    }
  });

  it('cada CHECK recusa o caso inválido', async () => {
    const r = await recebimento();
    await recusados([
      [() => reserva({ valor: '0.00' }), 'ck_reservas_credito_valor'],
      [() => reserva({ status: 'em_uso' }), 'ck_reservas_credito_status'],
      [() => recebimento({ valor_total: '0.00' }), 'ck_recebimentos_crediario_valores'],
      [() => recebimento({ valor_juros: '-0.01' }), 'ck_recebimentos_crediario_valores'],
      [() => recebimento({ valor_multa: '-0.01' }), 'ck_recebimentos_crediario_valores'],
      [() => recebimento({ valor_desconto: '-0.01' }), 'ck_recebimentos_crediario_valores'],
      [() => recebimento({ excedente: '-0.01' }), 'ck_recebimentos_crediario_valores'],
      [() => recebimento({ parcelas: '{}' }), 'ck_recebimentos_crediario_parcelas'],
      // O cancelamento sem o motivo (a sessão certa passa pelo trigger, o CHECK recusa).
      [
        () =>
          c.query(
            'update recebimentos_crediario set cancelado = true, cancelado_em = now(), sessao_caixa_cancelamento_id = $2 where id = $1',
            [r, ids.sessao],
          ),
        'ck_recebimentos_crediario_cancelado',
      ],
      // A sessão do cancelamento sem o cancelamento.
      [
        () =>
          c.query('update recebimentos_crediario set sessao_caixa_cancelamento_id = $2 where id = $1', [
            r,
            ids.sessao,
          ]),
        'ck_recebimentos_crediario_sessao_cancelamento',
      ],
      // O aberto não nasce com a data, o autor nem o motivo do cancelamento (o `nasce_aberto` olha só o `cancelado` e
      // a sessão), nem os ganha antes do cancelamento: o cancelamento de depois os deixaria imutáveis e errados.
      [() => recebimento({ cancelado_em: new Date() }), 'ck_recebimentos_crediario_aberto'],
      [() => recebimento({ cancelado_por_id: ids.usuario }), 'ck_recebimentos_crediario_aberto'],
      [() => recebimento({ motivo_cancelamento: 'Lançado errado' }), 'ck_recebimentos_crediario_aberto'],
      [
        () =>
          c.query("update recebimentos_crediario set motivo_cancelamento = 'Lançado errado' where id = $1", [
            r,
          ]),
        'ck_recebimentos_crediario_aberto',
      ],
      [
        () =>
          c.query('update recebimentos_crediario set cancelado_por_id = $2 where id = $1', [r, ids.usuario]),
        'ck_recebimentos_crediario_aberto',
      ],
      [() => pagamento(r, { valor: '0.00', troco: '0' }), 'ck_pagamentos_recebimento_crediario_valor'],
      [() => pagamento(r, { troco: '-1.00' }), 'ck_pagamentos_recebimento_crediario_valor'],
      [() => pagamento(r, { valor_taxa_servico: '999.00' }), 'ck_pagamentos_recebimento_crediario_valor'],
      [() => pagamento(r, { status: 'outro' }), 'ck_pagamentos_recebimento_crediario_status'],
      [
        () => pagamento(r, { tipo_forma: 'crediario', troco: '0' }),
        'ck_pagamentos_recebimento_crediario_tipo_forma',
      ],
      [
        () => pagamento(r, { tipo_forma: 'vale', troco: '0' }),
        'ck_pagamentos_recebimento_crediario_tipo_forma',
      ],
      [() => pagamento(r, { tipo_forma: 'pix' }), 'ck_pagamentos_recebimento_crediario_troco'],
      [() => pagamento(r, { parcelas: 0 }), 'ck_pagamentos_recebimento_crediario_parcelas'],
      [() => pagamento(r, { tipo_integracao: 3 }), 'ck_pagamentos_recebimento_crediario_tipo_integracao'],
      [() => pagamento(r, { indicador_pagamento: 2 }), 'ck_pagamentos_recebimento_crediario_indicador'],
      [
        () => pagamento(r, { cnpj_pagamento: '11222333000181' }),
        'ck_pagamentos_recebimento_crediario_uf_pagamento',
      ],
    ]);
    // Cada forma do recebimento entra (a largura do CHECK), e o dinheiro com troco.
    let sequencia = 1;
    for (const tipo of ['dinheiro', 'pix', 'cartao_credito', 'cartao_debito'])
      await pagamento(r, {
        sequencia: sequencia++,
        tipo_forma: tipo,
        troco: tipo === 'dinheiro' ? '7.60' : '0',
        valor_recebido: tipo === 'dinheiro' ? '160.00' : null,
      });
    // Cada estado da reserva entra.
    for (const status of ['ativa', 'consumida', 'liberada', 'expirada']) await reserva({ status });
  });

  it('os índices únicos: uma reserva por pagamento e uma sequência por recebimento', async () => {
    const pagamentoVendaId = uuidv7();
    await reserva({ pagamento_venda_id: pagamentoVendaId });
    await duplicado(() => reserva({ pagamento_venda_id: pagamentoVendaId }), 'uq_reservas_credito_pagamento');
    // Várias reservas ativas da mesma pessoa, de pagamentos diferentes (caixas diferentes): aceitas.
    await reserva({ terminal_id: ids.terminal2 });
    const r = await recebimento();
    await pagamento(r);
    await duplicado(() => pagamento(r), 'uq_pagamentos_recebimento_crediario_sequencia');
    await pagamento(r, { sequencia: 2, tipo_forma: 'pix', troco: '0', valor: '1.00', valor_recebido: null });
  });

  it('as referências: as do cadastro com FK; as ids do PDV (venda, pagamento, TEF, PIX, vale) sem', async () => {
    expect(await erroDe(reserva({ pessoa_id: uuidv7() }))).toMatchObject({
      code: '23503',
      constraint: 'fk_reservas_credito_pessoa_id',
    });
    expect(await erroDe(recebimento({ sessao_caixa_id: uuidv7() }))).toMatchObject({
      code: '23503',
      constraint: 'fk_recebimentos_crediario_sessao_caixa_id',
    });
    const r = await recebimento();
    await pagamento(r, {
      tipo_forma: 'cartao_credito',
      troco: '0',
      valor_recebido: null,
      tef_transacao_id: uuidv7(),
      pix_cobranca_id: uuidv7(),
      vale_id: uuidv7(),
    });
    expect(await erroDe(pagamento(r, { sequencia: 2, conta_financeira_id: uuidv7() }))).toMatchObject({
      code: '23503',
      constraint: 'fk_pagamentos_recebimento_crediario_conta_financeira_id',
    });
  });

  it('o recebimento é imutável fora do cancelamento e do excedente; o pagamento, fora do status e da conta', async () => {
    const r = await recebimento();
    const p = await pagamento(r);
    const outro = await um("insert into pessoas (nome, tipo) values ('Outro cliente', 'PF') returning id");
    for (const [coluna, valor] of [
      ['valor_total', '1.00'],
      ['pessoa_id', outro],
      ['parcelas', '[]'],
      ['saldo_local_antes', '1.00'],
      ['sessao_caixa_id', ids.sessao2],
    ] as const) {
      expect(
        await erroDe(
          c.query(`update recebimentos_crediario set ${coluna} = $2 where id = $1`, [r, valor]),
          coluna,
        ),
        coluna,
      ).toMatchObject(IMUTAVEL);
    }
    // O excedente é da nuvem (F4-B25).
    await c.query("update recebimentos_crediario set excedente = '2.40' where id = $1", [r]);
    for (const [coluna, valor] of [
      ['valor', '1.00'],
      ['tipo_forma', 'pix'],
      ['troco', '0'],
    ] as const)
      expect(
        await erroDe(
          c.query(`update pagamentos_recebimento_crediario set ${coluna} = $2 where id = $1`, [p, valor]),
          coluna,
        ),
        coluna,
      ).toMatchObject(IMUTAVEL);
    await c.query("update pagamentos_recebimento_crediario set status = 'estornado' where id = $1", [p]);
    // A versão local: o UPDATE sem mudança real não dá versão nova.
    const versao = async () =>
      (await c.query<{ versao: string }>('select versao from recebimentos_crediario where id = $1', [r]))
        .rows[0]!.versao;
    const v = await versao();
    await c.query("update recebimentos_crediario set excedente = '2.40' where id = $1", [r]);
    expect(await versao()).toBe(v);
  });

  it('o cancelamento: nasce sem ele, só numa sessão do mesmo terminal, e não se desfaz', async () => {
    // Nasce sem cancelamento (o cancelamento é o outro evento).
    expect(
      await erroDe(
        recebimento({
          cancelado: true,
          cancelado_em: new Date(),
          motivo_cancelamento: 'Lançado errado',
          sessao_caixa_cancelamento_id: ids.sessao,
        }),
      ),
    ).toMatchObject(IMUTAVEL);
    const r = await recebimento();
    const cancelar = (sessaoId: string | null, motivo = 'Recebimento lançado no cliente errado') =>
      c.query(
        `update recebimentos_crediario set cancelado = true, cancelado_em = now(), cancelado_por_id = $2,
           motivo_cancelamento = $3, sessao_caixa_cancelamento_id = $4 where id = $1`,
        [r, ids.usuario, motivo, sessaoId],
      );
    // Sem a sessão, ou numa sessão de outro terminal: recusado.
    expect(await erroDe(cancelar(null))).toMatchObject(IMUTAVEL);
    expect(await erroDe(cancelar(ids.sessao2!))).toMatchObject(IMUTAVEL);
    // Numa sessão do mesmo terminal que não é a do recebimento (o trigger não olha o estado dela: o evento pode
    // chegar depois do fechamento), aceito.
    const sessaoTurno2 = await sessao(ids.terminal!, ids.caixa!, 1, { status: 'fechada' });
    await cancelar(sessaoTurno2);
    const { rows } = await c.query(
      'select cancelado, sessao_caixa_cancelamento_id from recebimentos_crediario where id = $1',
      [r],
    );
    expect(rows[0]).toEqual({ cancelado: true, sessao_caixa_cancelamento_id: sessaoTurno2 });
    // Não se desfaz nem muda depois de gravado.
    for (const sql of [
      'update recebimentos_crediario set cancelado = false, cancelado_em = null, motivo_cancelamento = null, sessao_caixa_cancelamento_id = null where id = $1',
      "update recebimentos_crediario set motivo_cancelamento = 'Outro motivo qualquer' where id = $1",
      "update recebimentos_crediario set cancelado_em = now() - interval '1 hour' where id = $1",
      'update recebimentos_crediario set sessao_caixa_cancelamento_id = $2 where id = $1',
    ])
      expect(await erroDe(c.query(sql, sql.includes('$2') ? [r, ids.sessao] : [r]), sql), sql).toMatchObject(
        IMUTAVEL,
      );
    // A reaplicação do mesmo cancelamento (o reenvio do evento) não muda nada e passa.
    await c.query(
      'update recebimentos_crediario set cancelado = true, sessao_caixa_cancelamento_id = $2 where id = $1',
      [r, sessaoTurno2],
    );
  });

  it('a exclusão física é proibida no recebimento e nos pagamentos', async () => {
    const r = await recebimento();
    await pagamento(r);
    for (const t of ['recebimentos_crediario', 'pagamentos_recebimento_crediario']) {
      expect(await erroDe(c.query(`delete from ${t}`), t)).toMatchObject(SEM_EXCLUSAO);
      expect(await erroDe(c.query(`truncate ${t} cascade`), t)).toMatchObject(SEM_EXCLUSAO);
    }
  });
});
