/**
 * Migração 0036 (Fase 4, F4-B1 e F4-B1b; MD 3.9.3 a 3.9.7; README da API › decisões 304 a 307) em empresa nova e em
 * empresa existente: a nova nasce com o financeiro (contas, parcelas, baixas, movimentos das contas correntes e
 * cobranças recorrentes); a existente (esquema da 0035 com loja, caixa, sessão, venda, pagamentos, sangria, um
 * recebimento e uma nota movimentados) recebe tudo **sem mudar nenhum dado** (as linhas comparadas inteiras antes e
 * depois), menos a multa acima de 2 %, que vira 2. O diagnóstico da preparação aponta a forma `outros` com "a prazo",
 * a loja sem "Caixa – loja", a forma de dinheiro com outra conta e a multa. As FKs das colunas-gancho nascem `not valid`
 * e o `validarFksGanchosFinanceiro` (a preparação da 0038, F4-B21) as valida, idempotente: a empresa existente daqui
 * para na 0037, para ver as FKs como a 0036 as deixa, e a nova (todas as migrações, com as preparações) já nasce com
 * elas validadas; o `migracao-credito-caixa.test.ts` cobre a preparação no fluxo da 0038. Também os CHECKs (um caso
 * inválido por restrição), as chaves de idempotência, cada valor das listas de origem (a largura), as colunas geradas,
 * a imutabilidade das tabelas novas e dos quatro triggers recriados, e a exclusão física proibida, direto no banco.
 */
import { randomBytes } from 'node:crypto';
import type pg from 'pg';
import { uuidv7 } from 'uuidv7';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ORIGENS_BAIXA_FINANCEIRA,
  ORIGENS_CONTA_FINANCEIRA,
  ORIGENS_CONTA_SEM_PESSOA,
  ORIGENS_CONTA_VALOR_EDITAVEL,
  ORIGENS_MOVIMENTO_CONTA_CORRENTE,
} from '@genesis/shared';
import { TERMINOS_COBRANCA_RECORRENTE } from '../../src/database/empresa/schema/financeiro-lancamentos.js';
import { garantirBanco } from '../../src/database/migracoes/controle.js';
import { aplicarMigracoes, type RelatoPreparacao } from '../../src/database/migracoes/executor.js';
import { lerMigracoes, PASTA_MIGRACOES_EMPRESA } from '../../src/database/migracoes/journal.js';
import {
  FKS_GANCHOS_FINANCEIRO,
  PREPARACOES_MIGRACAO_EMPRESA,
  relatoDiagnosticoFase4,
  validarFksGanchosFinanceiro,
} from '../../src/database/migracoes/preparacoes-empresa.js';
import { posMigracaoEmpresa } from '../../src/plataforma/provisionamento.js';
import { traduzirErroBanco } from '../../src/sync/erros.js';
import { conectar, consultar, criarAmbiente, urlDoBanco, type Ambiente } from './ambiente.js';

const TAG = '0036_fase4_financeiro';
const migracoes = lerMigracoes(PASTA_MIGRACOES_EMPRESA);
const corte = migracoes.findIndex((m) => m.tag === TAG);
/** A empresa existente para antes da 0038, cuja preparação valida as FKs dos ganchos (F4-B21). */
const fim = migracoes.findIndex((m) => m.tag === '0038_credito_caixa');
const TABELAS = [
  'movimentos_conta_corrente',
  'contas_financeiras',
  'parcelas_financeiras',
  'baixas_financeiras',
  'cobrancas_recorrentes',
];
/** Tabelas das Fases 1 a 3 com trigger recriado ou FK nova na 0036. */
const GANCHOS = [
  'pagamentos_venda',
  'movimentos_caixa',
  'conferencias_caixa',
  'recebimentos',
  'notas_entrada',
  'parcelas_credito_pessoas',
];

const banco = `genesis_t_${Date.now().toString(36)}${randomBytes(3).toString('hex')}_m36`;
let c: pg.Client;
let amb: Ambiente;
let bancoNovo: string;
const relatos: RelatoPreparacao[] = [];
const ids: Record<string, string> = {};
/** As linhas de antes da 0036, inteiras (to_jsonb), por tabela. */
let antes: Record<string, unknown[]> = {};
let versaoMultaNoLimite = '';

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

/** O que a 0036 cria ou muda, lido do catálogo. */
async function estrutura(nome: string) {
  const lista = [...TABELAS, ...GANCHOS].map((t) => `'${t}'`).join(',');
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
  const [seq] = await consultar<{ cache_size: number }>(
    nome,
    "select cache_size::int from pg_sequences where sequencename = 'seq_codigo_contas_financeiras'",
  );
  return { triggers, restricoes, indices, seq };
}

/** As linhas das tabelas que já existiam, inteiras, para comparar antes e depois. */
async function retrato(): Promise<Record<string, unknown[]>> {
  const r: Record<string, unknown[]> = {};
  for (const t of [
    'vendas',
    'pagamentos_venda',
    'sessoes_caixa',
    'movimentos_caixa',
    'recebimentos',
    'formas_pagamento',
    'contas_correntes',
    'lojas',
  ]) {
    const { rows } = await c.query(`select to_jsonb(x) as linha from ${t} x order by id`);
    r[t] = rows.map((l: { linha: unknown }) => l.linha);
  }
  // As duas colunas novas da nota nascem nulas (conferidas no teste); o resto da linha, como estava.
  const notas = await c.query(
    "select to_jsonb(x) - 'financeiro_forma_pagamento_id' - 'financeiro_parcelas' as linha from notas_entrada x order by id",
  );
  r.notas_entrada = notas.rows.map((l: { linha: unknown }) => l.linha);
  const { rows } = await c.query(
    "select to_jsonb(x) as linha from configuracoes x where chave <> 'financeiro.multa_pct' order by id",
  );
  r.configuracoes = rows.map((l: { linha: unknown }) => l.linha);
  return r;
}

function conta(extra: Linha = {}): Promise<string> {
  return inserir('contas_financeiras', {
    tipo: 'receber',
    pessoa_id: ids.pessoa,
    descricao: 'Mensalidade',
    loja_id: ids.loja,
    plano_contas_id: ids.plano,
    competencia: '2026-12-01',
    valor_total: '100.00',
    ...extra,
  });
}

function parcela(contaId: string, extra: Linha = {}): Promise<string> {
  return inserir('parcelas_financeiras', {
    conta_id: contaId,
    numero: 1,
    quantidade_parcelas: 1,
    vencimento: '2026-12-10',
    valor: '100.00',
    ...extra,
  });
}

function movimento(extra: Linha = {}): Promise<string> {
  return inserir('movimentos_conta_corrente', {
    conta_corrente_id: ids.contaCaixa,
    data_movimento: '2026-12-10',
    natureza: 'entrada',
    valor: '40.00',
    descricao: 'Recebimento',
    origem: 'manual',
    ...extra,
  });
}

function baixa(parcelaId: string, extra: Linha = {}): Promise<string> {
  return inserir('baixas_financeiras', {
    parcela_id: parcelaId,
    data_pagamento: '2026-12-10',
    valor_pago: '40.00',
    ...extra,
  });
}

function recorrencia(extra: Linha = {}): Promise<string> {
  return inserir('cobrancas_recorrentes', {
    pessoa_id: ids.pessoa,
    descricao_modelo: 'Aluguel {{mes}}/{{ano}}',
    valor: '1500.00',
    dia_vencimento: 10,
    primeiro_mes: '2027-01-01',
    termino_meses: 12,
    plano_contas_id: ids.plano,
    loja_id: ids.loja,
    ...extra,
  });
}

beforeAll(async () => {
  expect(corte).toBeGreaterThan(0);
  await garantirBanco(urlDoBanco(banco));
  c = await conectar(banco);
  await aplicarMigracoes(c, migracoes.slice(0, corte));
  await posMigracaoEmpresa(c, {
    codigo: 999_036,
    razaoSocial: 'Empresa Antiga Ltda',
    nomeFantasia: null,
    cnpj: '11222333000181',
    email: null,
    regime: 'simples_nacional',
  });
  // A empresa das Fases 1 a 3 antes da 0036: a Loja 1 com a "Caixa – loja", a Loja 2 sem ela (inserida direto, como
  // uma loja que perdeu a conta), caixa, terminal, sessão, venda finalizada com dois pagamentos (um com um
  // `conta_financeira_id` órfão, que nenhum PDV grava mas o banco aceitava), uma sangria, um recebimento e uma nota
  // movimentados, e os cadastros que o diagnóstico tem de achar.
  ids.estoque = await um("insert into estoques (nome) values ('Estoque Loja 1') returning id");
  const loja = (codigo: number, cnpj: string, estoque: string) =>
    um(
      `insert into lojas (codigo, nome, razao_social, nome_fantasia, cnpj, estoque_id, cep, logradouro, numero, bairro,
         municipio_ibge, uf)
       values ($1::smallint, 'Loja ' || $1::text, 'Loja ' || $1::text, 'Loja ' || $1::text, $2, $3, '01001000',
         'Praça da Sé', '1', 'Sé', 3550308, 'SP')
       returning id`,
      [codigo, cnpj, estoque],
    );
  ids.loja = await loja(1, '11222333000262', ids.estoque);
  ids.estoque2 = await um("insert into estoques (nome) values ('Estoque Loja 2') returning id");
  ids.loja2 = await loja(2, '11222333000343', ids.estoque2);
  // A Loja 3, com a "Caixa – loja" (fora do diagnóstico), só para a multa fora do formato.
  ids.estoque3 = await um("insert into estoques (nome) values ('Estoque Loja 3') returning id");
  ids.loja3 = await loja(3, '11222333000424', ids.estoque3);
  ids.contaCaixa = await um(
    "insert into contas_correntes (tipo, descricao, loja_id, chave_sistema) values ('caixa', 'Caixa – Loja 1', $1, $2) returning id",
    [ids.loja, `caixa_loja:${ids.loja}`],
  );
  await c.query(
    "insert into contas_correntes (tipo, descricao, loja_id, chave_sistema) values ('caixa', 'Caixa – Loja 3', $1, $2)",
    [ids.loja3, `caixa_loja:${ids.loja3}`],
  );
  ids.cofre = await um(
    "insert into contas_correntes (tipo, descricao, loja_id) values ('caixa', 'Cofre – Loja 1', $1) returning id",
    [ids.loja],
  );
  ids.caixa = await um(
    "insert into caixas (loja_id, numero, descricao) values ($1, 1, 'Caixa 01') returning id",
    [ids.loja],
  );
  ids.terminal = await um(
    'insert into terminais (loja_id, caixa_id, ativado_em) values ($1, $2, now()) returning id',
    [ids.loja, ids.caixa],
  );
  ids.usuario = await um(
    "insert into usuarios (nome, login, senha_hash, master) values ('Dono', 'dono', 'x', true) returning id",
  );
  ids.pessoa = await um("insert into pessoas (nome, tipo) values ('Distribuidora X', 'PJ') returning id");
  ids.plano = await um(
    "select id from planos_contas where natureza = 'analitica' and excluido_em is null order by codigo limit 1",
  );
  ids.forma = await um(
    "select id from formas_pagamento where tipo_forma = 'dinheiro' and excluido_em is null limit 1",
  );
  // O diagnóstico: a forma `outros` forjada com "a prazo" (o caixa instalado a trata como pagamento direto) e uma
  // forma de dinheiro no cofre, não num caixa do sistema.
  ids.formaForjada = await inserir('formas_pagamento', {
    descricao: 'Fiado antigo',
    tipo_forma: 'outros',
    meio_pagamento_fiscal: '99',
    a_prazo: true,
    exige_pessoa: true,
    lanca_quitada: false,
  });
  ids.formaDinheiroCofre = await inserir('formas_pagamento', {
    descricao: 'Dinheiro do cofre',
    tipo_forma: 'dinheiro',
    meio_pagamento_fiscal: '01',
    conta_corrente_id: ids.cofre,
  });
  // A multa: a da empresa acima do teto em texto e a da Loja 2 em número jsonb (as duas viram o texto "2"), a da Loja 1
  // no limite exato (fica, com a mesma versão) e a da Loja 3 fora do formato (fica).
  await c.query(
    `insert into configuracoes (escopo, loja_id, chave, valor) values
       ('empresa', null, 'financeiro.multa_pct', '"2.5"'), ('loja', $1, 'financeiro.multa_pct', '"2.0000"'),
       ('loja', $2, 'financeiro.multa_pct', '2.5'), ('loja', $3, 'financeiro.multa_pct', '"3,5"')`,
    [ids.loja, ids.loja2, ids.loja3],
  );
  versaoMultaNoLimite = (
    await c.query<{ versao: string }>(
      "select versao from configuracoes where chave = 'financeiro.multa_pct' and loja_id = $1",
      [ids.loja],
    )
  ).rows[0]!.versao;
  ids.sessao = await inserir('sessoes_caixa', {
    loja_id: ids.loja,
    caixa_id: ids.caixa,
    numero_caixa: 1,
    terminal_id: ids.terminal,
    operador_id: ids.usuario,
    dia_operacional: '2026-11-20',
    aberta_em: new Date(),
    fundo_troco: '100.00',
  });
  ids.venda = await inserir('vendas', {
    numero: 1,
    numero_exibicao: 'L01-C01-000001',
    loja_id: ids.loja,
    caixa_id: ids.caixa,
    numero_caixa: 1,
    terminal_id: ids.terminal,
    sessao_caixa_id: ids.sessao,
    tipo: 'pdv',
    operador_id: ids.usuario,
    iniciada_em: new Date(),
    status: 'finalizada',
    finalizada_em: new Date(),
    total: '11.00',
  });
  const pagamento = {
    venda_id: ids.venda,
    sequencia: 1,
    forma_pagamento_id: ids.forma,
    descricao_forma: 'Dinheiro',
    meio_pagamento_fiscal: '01',
    tipo_forma: 'dinheiro',
    valor: '10.00',
    lanca_quitada: true,
  };
  ids.pagamento = await inserir('pagamentos_venda', pagamento);
  ids.pagamentoOrfao = await inserir('pagamentos_venda', {
    ...pagamento,
    sequencia: 2,
    valor: '1.00',
    conta_financeira_id: uuidv7(),
  });
  ids.sangria = await inserir('movimentos_caixa', {
    sessao_caixa_id: ids.sessao,
    loja_id: ids.loja,
    caixa_id: ids.caixa,
    numero_caixa: 1,
    terminal_id: ids.terminal,
    tipo: 'sangria',
    valor: '20.00',
    quem_retira_nome: 'Gerente',
    operador_id: ids.usuario,
    ocorrido_em: new Date(),
  });
  ids.tipoEstoque = await um('select id from tipos_estoque where padrao');
  ids.recebimento = await um(
    'insert into recebimentos (loja_id, estoque_id, tipo_estoque_id, fornecedor_id) values ($1, $2, $3, $4) returning id',
    [ids.loja, ids.estoque, ids.tipoEstoque, ids.pessoa],
  );
  await c.query("update recebimentos set status = 'movimentado', movimentado_em = now() where id = $1", [
    ids.recebimento,
  ]);
  ids.arquivo = await um(
    `insert into arquivos (chave_armazenamento, nome_original, tipo_mime, tamanho_bytes, sha256, categoria)
     values ('empresa/xml/a.xml', 'a.xml', 'application/xml', 100, repeat('a', 64), 'xml_nfe_entrada') returning id`,
  );
  const nota = (chave: string) =>
    inserir('notas_entrada', {
      loja_id: ids.loja,
      estoque_id: ids.estoque,
      tipo_estoque_id: ids.tipoEstoque,
      fornecedor_id: ids.pessoa,
      chave,
      serie: 1,
      numero: 12345,
      data_emissao: '2026-10-20T08:15:00-03:00',
      emitente_cnpj: '99887766000105',
      emitente_nome: 'DISTRIBUIDORA',
      emitente_uf: 'SP',
      destinatario_cnpj: '11222333000262',
      valor_produtos: '657.00',
      valor_total: '763.77',
      protocolo_numero: '135260000000101',
      protocolo_data: '2026-10-20T08:16:02-03:00',
      protocolo_status: 100,
      assinatura: 'valida',
      xml_arquivo_id: ids.arquivo,
    });
  ids.nota = await nota('35261099887766000105550010000123451000000011');
  ids.notaEstornada = await nota('35261099887766000105550010000123461000000027');
  for (const n of [ids.nota, ids.notaEstornada])
    await c.query(
      "update notas_entrada set status = 'movimentada', data_movimentacao = now() where id = $1",
      [n],
    );
  await c.query(
    "update notas_entrada set status = 'estornada', estornada_em = now(), motivo_estorno = 'Nota errada' where id = $1",
    [ids.notaEstornada],
  );
  antes = await retrato();

  expect(fim).toBeGreaterThan(corte);
  await aplicarMigracoes(c, migracoes.slice(0, fim), {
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

describe('migração 0036_fase4_financeiro (F4-B1 e F4-B1b)', () => {
  it('empresa nova e empresa existente terminam com a mesma estrutura, e as FKs dos ganchos nascem not valid', async () => {
    const nova = await estrutura(bancoNovo);
    const existente = await estrutura(banco);
    // A validação das FKs dos ganchos é a única diferença: a existente parou na 0037 (como a 0036 as deixa), e a nova
    // passou pela preparação da 0038, que as valida (tabelas vazias).
    const ehGancho = (conname: string) => FKS_GANCHOS_FINANCEIRO.some(([, fk]) => fk === conname);
    // A 0038 também põe colunas NOT NULL no espelho parcelas_credito_pessoas; o PostgreSQL 18 registra o NOT NULL
    // como restrição (contype 'n'), que a existente, parada na 0037, ainda não tem.
    const daMigracao0038 = new Set([
      'parcelas_credito_pessoas_juros_pagos_periodo_not_null',
      'parcelas_credito_pessoas_multa_paga_not_null',
    ]);
    const semValidacaoDosGanchos = (e: Awaited<ReturnType<typeof estrutura>>) => ({
      ...e,
      restricoes: e.restricoes
        .filter((r) => !daMigracao0038.has(r.conname))
        .map((r) =>
          ehGancho(r.conname) ? { ...r, valida: null, definicao: r.definicao.replace(/ NOT VALID$/, '') } : r,
        ),
    });
    expect(semValidacaoDosGanchos(existente)).toEqual(semValidacaoDosGanchos(nova));
    expect(nova.seq).toEqual({ cache_size: 1 });
    const fks = existente.restricoes.filter((r) => ehGancho(r.conname));
    expect(fks.map((f) => [f.conname, f.valida])).toEqual(
      FKS_GANCHOS_FINANCEIRO.map(([, fk]) => [fk, false]).sort((a, b) =>
        String(a[0]).localeCompare(String(b[0])),
      ),
    );
    expect(nova.restricoes.filter((r) => ehGancho(r.conname)).every((r) => r.valida)).toBe(true);
    // Todas as outras restrições das tabelas valem desde já.
    expect(existente.restricoes.filter((r) => !r.valida).length).toBe(FKS_GANCHOS_FINANCEIRO.length);
    expect(nova.restricoes.filter((r) => !r.valida)).toEqual([]);
    const porTabela = (t: string) =>
      nova.triggers.filter((x) => x.tabela === t).map((x) => x.definicao.match(/TRIGGER (\w+)/)![1]);
    expect(porTabela('movimentos_conta_corrente')).toEqual([
      'tg_movimentos_conta_corrente_imutavel',
      'tg_movimentos_conta_corrente_sem_delete',
      'tg_movimentos_conta_corrente_sem_truncate',
      'tg_movimentos_conta_corrente_versao',
    ]);
    expect(porTabela('baixas_financeiras')).toEqual([
      'tg_baixas_financeiras_estorno',
      'tg_baixas_financeiras_imutavel',
      'tg_baixas_financeiras_sem_delete',
      'tg_baixas_financeiras_sem_truncate',
      'tg_baixas_financeiras_versao',
    ]);
    expect(porTabela('parcelas_financeiras')).toEqual([
      'tg_parcelas_financeiras_edicao',
      'tg_parcelas_financeiras_versao',
    ]);
    expect(porTabela('contas_financeiras')).toEqual(['tg_contas_financeiras_versao']);
    expect(porTabela('cobrancas_recorrentes')).toEqual(['tg_cobrancas_recorrentes_versao']);
    // Os ganchos: os triggers recriados guardam os estados de antes e ganham as colunas do financeiro.
    const definicao = (nome: string) =>
      nova.triggers.find((t) => t.definicao.includes(`TRIGGER ${nome} `))!.definicao;
    expect(definicao('tg_movimentos_caixa_imutavel')).toContain(
      "motivo_cancelamento,versao,atualizado_em,movimento_conta_corrente_id')",
    );
    for (const t of [
      'tg_recebimentos_imutavel',
      'tg_notas_entrada_imutavel',
      'tg_notas_entrada_xml_imutavel',
    ])
      expect(definicao(t), t).toContain(
        'gerar_financeiro,financeiro_plano_contas_id,financeiro_forma_pagamento_id,financeiro_parcelas,conta_financeira_id',
      );
    expect(definicao('tg_recebimentos_imutavel')).toContain("('status', 'rascunho',");
    expect(definicao('tg_notas_entrada_imutavel')).toContain("('status', 'pendente,pronta,ignorada',");
    expect(nova.indices.map((i) => i.indexname)).toEqual(
      expect.arrayContaining([
        'uq_contas_financeiras_codigo',
        'uq_contas_financeiras_origem',
        'ix_contas_financeiras_tipo_loja',
        'uq_parcelas_financeiras_conta_numero',
        'ix_parcelas_financeiras_vencimento_situacao',
        'ix_parcelas_financeiras_forma_pagamento_id',
        'ix_parcelas_financeiras_data_pagamento',
        'ix_parcelas_financeiras_pagamento_venda_id',
        'uq_baixas_financeiras_estorno',
        'uq_baixas_financeiras_movimento',
        'uq_movimentos_conta_corrente_origem',
        'ix_movimentos_conta_corrente_conta_data',
        'ix_cobrancas_recorrentes_status',
        'ix_notas_entrada_financeiro_forma_pagamento_id',
      ]),
    );
  });

  it('a 0036 pega a trava de ordenação das versões antes de qualquer outro comando (a ordem do push)', () => {
    // O push pega a 7300001 e depois grava `pagamentos_venda` e `movimentos_caixa`; a migração, com a API anterior no
    // ar, tem de pegá-la antes das travas dos `drop trigger` e das FKs novas (senão: deadlock com o caixa vendendo).
    const [primeiro] = migracoes[corte]!.comandos;
    expect(primeiro!.trim()).toMatch(/\nselect fn_trava_versao\(\);$/);
  });

  it('nenhum dado das Fases 1 a 3 muda, menos a multa acima de 2 %', async () => {
    expect(await retrato()).toEqual(antes);
    const { rows: notas } = await c.query(
      'select count(*)::int as n from notas_entrada where financeiro_forma_pagamento_id is null and financeiro_parcelas is null',
    );
    expect(notas[0]).toEqual({ n: 2 });
    const { rows } = await c.query<{ loja_id: string | null; valor: unknown; versao: string }>(
      "select loja_id, valor, versao from configuracoes where chave = 'financeiro.multa_pct'",
    );
    const multa = (lojaId: string | null | undefined) => rows.find((r) => r.loja_id === (lojaId ?? null));
    expect(rows).toHaveLength(4);
    // Acima do teto, em texto ou em número jsonb: o texto "2" (o formato da API).
    expect(multa(null)).toMatchObject({ valor: '2' });
    expect(multa(ids.loja2)).toMatchObject({ valor: '2' });
    // No limite exato, nem regravada (a versão não muda, e nada desce ao caixa); fora do formato, como estava.
    expect(multa(ids.loja)).toEqual({ loja_id: ids.loja, valor: '2.0000', versao: versaoMultaNoLimite });
    expect(multa(ids.loja3)).toMatchObject({ valor: '3,5' });
  });

  it('o diagnóstico da preparação aponta a forma forjada, a loja sem "Caixa – loja", o dinheiro no cofre e a multa', () => {
    expect(relatos).toHaveLength(1);
    const [relato] = relatos;
    expect(relato!.avisos).toHaveLength(1);
    expect(relato!.avisos[0]).toMatch(
      /^diagnóstico da Fase 4: 1 forma\(s\) de pagamento .*; 1 loja\(s\) sem .*; 1 forma\(s\) de dinheiro .*; 2 configuração\(ões\) de multa/,
    );
    expect(relato!.dados).toEqual({
      formas_marca_fora_do_tipo: [{ id: ids.formaForjada, descricao: 'Fiado antigo', tipo_forma: 'outros' }],
      lojas_sem_caixa_loja: [{ id: ids.loja2, nome: 'Loja 2' }],
      formas_dinheiro_outra_conta: [{ id: ids.formaDinheiroCofre, descricao: 'Dinheiro do cofre' }],
      multas_acima_do_teto: [
        { escopo: 'empresa', loja_id: null, valor: '2.5' },
        { escopo: 'loja', loja_id: ids.loja2, valor: '2.5' },
      ],
    });
    // Sem loja (o banco novo antes do seed da loja) não há relato; com tudo certo, o relato vai só para o registro.
    const vazio = {
      formasMarcaForaDoTipo: [],
      lojasSemCaixaLoja: [],
      formasDinheiroOutraConta: [],
      multasAcimaDoTeto: [],
    };
    expect(relatoDiagnosticoFase4(vazio, false)).toBeUndefined();
    expect(relatoDiagnosticoFase4(vazio, true)).toMatchObject({ avisos: [] });
  });

  it('as FKs dos ganchos valem para gravação nova e são validadas pela preparação da migração seguinte', async () => {
    // Já valem para a gravação nova, mesmo sem validar.
    expect(
      await erroDe(
        c.query('update pagamentos_venda set conta_financeira_id = $2 where id = $1', [
          ids.pagamento,
          uuidv7(),
        ]),
      ),
    ).toMatchObject({ code: '23503', constraint: 'fk_pagamentos_venda_conta_financeira_id' });
    const validas = async () =>
      (
        await c.query<{ conname: string; convalidated: boolean }>(
          'select conname, convalidated from pg_constraint where conname = any($1) order by 1',
          [FKS_GANCHOS_FINANCEIRO.map(([, fk]) => fk)],
        )
      ).rows
        .filter((r) => r.convalidated)
        .map((r) => r.conname);
    // A linha órfã da Fase 3 segura só a FK dela, que vira aviso (a migração seguinte não falha).
    const primeira = await validarFksGanchosFinanceiro(c);
    expect(primeira?.avisos).toEqual([
      'fk_pagamentos_venda_conta_financeira_id: há linha que aponta para um registro que não existe; a FK continua sem validar',
    ]);
    expect(primeira?.dados).toMatchObject({ sem_validar: 1 });
    expect((primeira?.dados as { validadas: string[] }).validadas).toHaveLength(
      FKS_GANCHOS_FINANCEIRO.length - 1,
    );
    expect(await validas()).not.toContain('fk_pagamentos_venda_conta_financeira_id');
    // Corrigida a linha, a próxima passada valida a que faltava; e a terceira não tem o que fazer.
    await c.query('update pagamentos_venda set conta_financeira_id = null where id = $1', [
      ids.pagamentoOrfao,
    ]);
    expect(await validarFksGanchosFinanceiro(c)).toEqual({
      avisos: [],
      dados: { validadas: ['fk_pagamentos_venda_conta_financeira_id'], sem_validar: 0 },
    });
    expect(await validarFksGanchosFinanceiro(c)).toBeUndefined();
    expect(await validas()).toHaveLength(FKS_GANCHOS_FINANCEIRO.length);
  });

  it('cada CHECK recusa o caso inválido', async () => {
    const contaId = await conta({ descricao: 'Para os CHECKs' });
    const parcelaId = await parcela(contaId);
    await recusados([
      [() => conta({ tipo: 'pago' }), 'ck_contas_financeiras_tipo'],
      [() => conta({ origem: 'outra' }), 'ck_contas_financeiras_origem'],
      [() => conta({ competencia: '2026-12-02' }), 'ck_contas_financeiras_competencia'],
      [() => conta({ pessoa_id: null }), 'ck_contas_financeiras_pessoa'],
      [() => conta({ valor_total: '0' }), 'ck_contas_financeiras_valor'],
      [() => conta({ taxa_pct: '100.0001' }), 'ck_contas_financeiras_snapshot'],
      [() => conta({ dias_recebimento: -1 }), 'ck_contas_financeiras_snapshot'],
      [
        () => parcela(contaId, { numero: 2, quantidade_parcelas: 2, valor: '0' }),
        'ck_parcelas_financeiras_valores',
      ],
      [
        () => parcela(contaId, { numero: 2, quantidade_parcelas: 2, desconto: '100.01' }),
        'ck_parcelas_financeiras_valores',
      ],
      [
        () => parcela(contaId, { numero: 2, quantidade_parcelas: 2, acrescimo: '-1' }),
        'ck_parcelas_financeiras_valores',
      ],
      [
        () => parcela(contaId, { numero: 2, quantidade_parcelas: 2, situacao: 'atrasada' }),
        'ck_parcelas_financeiras_situacao',
      ],
      [() => parcela(contaId, { numero: 2 }), 'ck_parcelas_financeiras_numero'],
      [() => parcela(contaId, { numero: 2, quantidade_parcelas: 121 }), 'ck_parcelas_financeiras_numero'],
      [
        () => parcela(contaId, { numero: 2, quantidade_parcelas: 2, situacao: 'cancelada' }),
        'ck_parcelas_financeiras_cancelada',
      ],
      [
        () =>
          parcela(contaId, {
            numero: 2,
            quantidade_parcelas: 2,
            cancelada_em: new Date(),
            motivo_cancelamento: 'x',
          }),
        'ck_parcelas_financeiras_cancelada',
      ],
      [
        () =>
          parcela(contaId, {
            numero: 2,
            quantidade_parcelas: 2,
            situacao: 'cancelada',
            cancelada_em: new Date(),
          }),
        'ck_parcelas_financeiras_cancelada',
      ],
      [
        () => parcela(contaId, { numero: 2, quantidade_parcelas: 2, situacao: 'renegociada' }),
        'ck_parcelas_financeiras_renegociada',
      ],
      [() => baixa(parcelaId, { valor_pago: '0' }), 'ck_baixas_financeiras_valores'],
      [() => baixa(parcelaId, { juros: '-1' }), 'ck_baixas_financeiras_valores'],
      [() => baixa(parcelaId, { origem: 'pdv' }), 'ck_baixas_financeiras_origem'],
      [() => baixa(parcelaId, { estornada: true }), 'ck_baixas_financeiras_estornada'],
      [
        () => baixa(parcelaId, { estornada: true, estornada_em: new Date() }),
        'ck_baixas_financeiras_estornada',
      ],
      [() => movimento({ natureza: 'credito' }), 'ck_movimentos_conta_corrente_natureza'],
      [() => movimento({ valor: '-1' }), 'ck_movimentos_conta_corrente_valor'],
      [() => movimento({ origem: 'venda' }), 'ck_movimentos_conta_corrente_origem'],
      [() => recorrencia({ tipo: 'ambos' }), 'ck_cobrancas_recorrentes_tipo'],
      [() => recorrencia({ valor: '0' }), 'ck_cobrancas_recorrentes_valor'],
      [() => recorrencia({ dia_vencimento: 32 }), 'ck_cobrancas_recorrentes_dia_vencimento'],
      [() => recorrencia({ primeiro_mes: '2027-01-15' }), 'ck_cobrancas_recorrentes_primeiro_mes'],
      [() => recorrencia({ termino_meses: null }), 'ck_cobrancas_recorrentes_termino'],
      [() => recorrencia({ termino_tipo: 'em_data' }), 'ck_cobrancas_recorrentes_termino'],
      [() => recorrencia({ status: 'pausada' }), 'ck_cobrancas_recorrentes_status'],
    ]);
    // A baixa com movimento exige a conta corrente; sem movimento (a compensação), não.
    const mov = await movimento({ origem: 'baixa', origem_id: uuidv7() });
    await recusados([
      [() => baixa(parcelaId, { movimento_conta_corrente_id: mov }), 'ck_baixas_financeiras_conta'],
    ]);
    await baixa(parcelaId, { origem: 'compensacao', valor_pago: '1.00' });
    // As recorrências válidas nos três términos.
    await recorrencia();
    await recorrencia({ termino_tipo: 'em_data', termino_meses: null, termino_data: '2027-12-31' });
    await recorrencia({ termino_tipo: 'indeterminado', termino_meses: null });
  });

  it('as colunas geradas ficam fora do INSERT; o abatido negativo é recusado e o do estorno, aceito', async () => {
    const contaId = await conta({ descricao: 'Para as geradas' });
    expect(await erroDe(parcela(contaId, { valor_liquido: '100.00' }))).toMatchObject({ code: '428C9' });
    const parcelaId = await parcela(contaId, { valor: '100.00', acrescimo: '5.00', desconto: '2.50' });
    const { rows: p } = await c.query('select valor_liquido from parcelas_financeiras where id = $1', [
      parcelaId,
    ]);
    expect(p[0]).toEqual({ valor_liquido: '102.50' });
    expect(await erroDe(baixa(parcelaId, { valor_abatido: '40.00' }))).toMatchObject({ code: '428C9' });
    // Juros e multa maiores que o pago: o abatido sairia negativo (pagos antes do principal e limitados ao pago).
    await recusados([
      [
        () => baixa(parcelaId, { valor_pago: '10.00', juros: '8.00', multa: '3.00' }),
        'ck_baixas_financeiras_abatido',
      ],
    ]);
    const original = await baixa(parcelaId, {
      valor_pago: '42.00',
      juros: '1.50',
      multa: '0.50',
      desconto: '1.00',
    });
    const { rows: b } = await c.query('select valor_abatido from baixas_financeiras where id = $1', [
      original,
    ]);
    expect(b[0]).toEqual({ valor_abatido: '41.00' });
    // O estorno, com os valores negativos (e o abatido positivo recusado nele).
    await recusados([
      // (os CHECKs são conferidos em ordem alfabética: cada caso viola só um)
      [
        () => baixa(parcelaId, { estorno_de_id: original, valor_pago: '-1.00', juros: '1.00' }),
        'ck_baixas_financeiras_valores',
      ],
      [
        () => baixa(parcelaId, { estorno_de_id: original, valor_pago: '-1.00', juros: '-2.00' }),
        'ck_baixas_financeiras_abatido',
      ],
    ]);
    const estorno = await baixa(parcelaId, {
      estorno_de_id: original,
      valor_pago: '-42.00',
      juros: '-1.50',
      multa: '-0.50',
      desconto: '-1.00',
    });
    const { rows: e } = await c.query('select valor_abatido from baixas_financeiras where id = $1', [
      estorno,
    ]);
    expect(e[0]).toEqual({ valor_abatido: '-41.00' });
    // Um estorno por baixa.
    await duplicado(
      () =>
        baixa(parcelaId, {
          estorno_de_id: original,
          valor_pago: '-42.00',
          juros: '-1.50',
          multa: '-0.50',
          desconto: '-1.00',
        }),
      'uq_baixas_financeiras_estorno',
    );
  });

  it('a pessoa só é dispensada nas origens da lista, e cada valor de origem cabe nas três tabelas', async () => {
    for (const origem of ORIGENS_CONTA_FINANCEIRA) {
      const semPessoa = (ORIGENS_CONTA_SEM_PESSOA as readonly string[]).includes(origem);
      const caso = () =>
        conta({ origem, origem_id: uuidv7(), pessoa_id: null, descricao: `Origem ${origem}` });
      if (semPessoa) await caso();
      else await recusados([[caso, 'ck_contas_financeiras_pessoa']]);
      await conta({ origem, origem_id: uuidv7(), descricao: `Origem ${origem} com pessoa` });
    }
    const contaId = await conta({ descricao: 'Para as origens da baixa' });
    const parcelaId = await parcela(contaId, { valor: '1000.00' });
    for (const origem of ORIGENS_BAIXA_FINANCEIRA) await baixa(parcelaId, { origem, valor_pago: '1.00' });
    for (const origem of ORIGENS_MOVIMENTO_CONTA_CORRENTE) await movimento({ origem, origem_id: uuidv7() });
    // Cada término da lista entra com o que ele exige (o CHECK é montado da lista), e um fora dela não.
    const exigido: Record<string, Linha> = {
      apos_n_meses: { termino_meses: 12 },
      em_data: { termino_meses: null, termino_data: '2027-12-31' },
      indeterminado: { termino_meses: null },
    };
    for (const termino of TERMINOS_COBRANCA_RECORRENTE)
      await recorrencia({ termino_tipo: termino, ...exigido[termino] });
    await recusados([[() => recorrencia({ termino_tipo: 'semanal' }), 'ck_cobrancas_recorrentes_termino']]);
  });

  it('as chaves de idempotência: a mesma origem sem item uma vez só, o movimento uma vez por natureza', async () => {
    const origemId = uuidv7();
    const primeira = await conta({ origem: 'nota_entrada', origem_id: origemId });
    // Sem item, o `origem_item` é '' (nunca nulo), e a mesma origem não entra duas vezes.
    await duplicado(
      () => conta({ origem: 'nota_entrada', origem_id: origemId }),
      'uq_contas_financeiras_origem',
    );
    await duplicado(
      () => conta({ origem: 'nota_entrada', origem_id: origemId, origem_item: '' }),
      'uq_contas_financeiras_origem',
    );
    // Com item diferente, entra; excluída a primeira, a mesma origem entra de novo.
    await conta({ origem: 'venda', origem_id: origemId, origem_item: 'pagamento:1', pessoa_id: null });
    await conta({ origem: 'venda', origem_id: origemId, origem_item: 'pagamento:2', pessoa_id: null });
    expect(
      await erroDe(conta({ origem: 'nota_entrada', origem_id: origemId, origem_item: null as never })),
    ).toMatchObject({
      code: '23502',
    });
    await c.query('update contas_financeiras set excluido_em = now() where id = $1', [primeira]);
    await conta({ origem: 'nota_entrada', origem_id: origemId });
    // O código sai da sequência e não se repete.
    const { rows } = await c.query<{ codigo: number }>(
      'select codigo from contas_financeiras where origem_id = $1 order by codigo',
      [origemId],
    );
    expect(new Set(rows.map((r) => r.codigo)).size).toBe(rows.length);
    await duplicado(
      () => conta({ codigo: rows[0]!.codigo, descricao: 'Código repetido' }),
      'uq_contas_financeiras_codigo',
    );

    // O movimento da sangria: a saída da "Caixa – loja" e a entrada no cofre têm o mesmo `movimento_caixa`.
    const saida = await movimento({ origem: 'sangria', origem_id: ids.sangria, natureza: 'saida' });
    const entrada = await movimento({
      origem: 'sangria',
      origem_id: ids.sangria,
      natureza: 'entrada',
      conta_corrente_id: ids.cofre,
      transferencia_par_id: saida,
    });
    await duplicado(
      () => movimento({ origem: 'sangria', origem_id: ids.sangria, natureza: 'saida' }),
      'uq_movimentos_conta_corrente_origem',
    );
    await duplicado(
      () => movimento({ origem: 'transferencia', origem_id: uuidv7(), transferencia_par_id: saida }),
      'uq_movimentos_conta_corrente_par',
    );
    // O manual, sem origem_id, repete à vontade.
    await movimento();
    await movimento();
    // Um estorno por movimento.
    await movimento({ origem: 'estorno', origem_id: uuidv7(), natureza: 'saida', estorno_de_id: entrada });
    await duplicado(
      () => movimento({ origem: 'estorno', origem_id: uuidv7(), natureza: 'saida', estorno_de_id: entrada }),
      'uq_movimentos_conta_corrente_estorno',
    );
    // A parcela pelo número, e o movimento por baixa.
    const contaId = await conta({ descricao: 'Para as únicas' });
    const parcelaId = await parcela(contaId, { quantidade_parcelas: 2 });
    await duplicado(
      () => parcela(contaId, { quantidade_parcelas: 2 }),
      'uq_parcelas_financeiras_conta_numero',
    );
    const mov = await movimento({ origem: 'baixa', origem_id: uuidv7() });
    await baixa(parcelaId, { movimento_conta_corrente_id: mov, conta_corrente_id: ids.contaCaixa });
    await duplicado(
      () => baixa(parcelaId, { movimento_conta_corrente_id: mov, conta_corrente_id: ids.contaCaixa }),
      'uq_baixas_financeiras_movimento',
    );
  });

  it('o movimento e a baixa são imutáveis (fora da conciliação e do estorno) e não se apagam', async () => {
    const mov = await movimento();
    await expect(
      c.query('update movimentos_conta_corrente set valor = 1 where id = $1', [mov]),
    ).rejects.toMatchObject(IMUTAVEL);
    await c.query('update movimentos_conta_corrente set conciliado = true where id = $1', [mov]);
    await expect(c.query('delete from movimentos_conta_corrente where id = $1', [mov])).rejects.toMatchObject(
      SEM_EXCLUSAO,
    );
    // O `cascade` leva junto a `baixas_financeiras` (FK do movimento), que também recusa: o `detail` (o
    // `tg_table_name` da `fn_exclusao_fisica_proibida`) prova que foi o trigger do movimento.
    await expect(c.query('truncate movimentos_conta_corrente cascade')).rejects.toMatchObject({
      ...SEM_EXCLUSAO,
      detail: 'movimentos_conta_corrente',
    });

    const contaId = await conta({ descricao: 'Para a baixa imutável' });
    const parcelaId = await parcela(contaId);
    const b = await baixa(parcelaId);
    await expect(
      c.query('update baixas_financeiras set valor_pago = 1 where id = $1', [b]),
    ).rejects.toMatchObject(IMUTAVEL);
    await expect(
      c.query("update baixas_financeiras set data_pagamento = '2026-12-11' where id = $1", [b]),
    ).rejects.toMatchObject(IMUTAVEL);
    // O estorno marca a original (as três colunas e a autoria), uma vez: não se desfaz nem muda o motivo.
    await c.query(
      "update baixas_financeiras set estornada = true, estornada_em = now(), motivo_estorno = 'Baixa errada', atualizado_por_id = $2 where id = $1",
      [b, ids.usuario],
    );
    await expect(
      c.query(
        'update baixas_financeiras set estornada = false, estornada_em = null, motivo_estorno = null where id = $1',
        [b],
      ),
    ).rejects.toMatchObject(IMUTAVEL);
    await expect(
      c.query("update baixas_financeiras set motivo_estorno = 'Outro motivo' where id = $1", [b]),
    ).rejects.toMatchObject(IMUTAVEL);
    await expect(c.query('delete from baixas_financeiras where id = $1', [b])).rejects.toMatchObject(
      SEM_EXCLUSAO,
    );
    await expect(c.query('truncate baixas_financeiras cascade')).rejects.toMatchObject({
      ...SEM_EXCLUSAO,
      detail: 'baixas_financeiras',
    });
  });

  it('a parcela só é editada em aberto e sem baixa, o valor só na conta lançada pela mão, e nunca troca de conta', async () => {
    const manual = await conta({ descricao: 'Conta manual' });
    const gerada = await conta({ descricao: 'Conta da nota', origem: 'nota_entrada', origem_id: uuidv7() });
    const pManual = await parcela(manual);
    const pGerada = await parcela(gerada);
    // Em aberto e sem baixa: vencimento, acréscimo, desconto, código de barras e observação mudam nas duas.
    for (const p of [pManual, pGerada])
      await c.query(
        "update parcelas_financeiras set vencimento = '2026-12-20', acrescimo = 1, desconto = 2, codigo_barras_pix = '123', observacao = 'ok' where id = $1",
        [p],
      );
    // O valor, só nas origens lançadas pela mão (a recorrência pelo "Alterar valor a partir de <mês>", F4-B10); nas
    // outras, o do documento ou da integração que gerou a conta.
    await c.query('update parcelas_financeiras set valor = 90 where id = $1', [pManual]);
    await expect(
      c.query('update parcelas_financeiras set valor = 90 where id = $1', [pGerada]),
    ).rejects.toMatchObject({ ...IMUTAVEL, detail: expect.stringContaining('parcelas_financeiras.valor') });
    for (const origem of ORIGENS_CONTA_FINANCEIRA) {
      const p = await parcela(
        await conta({ origem, origem_id: uuidv7(), descricao: `Valor da origem ${origem}` }),
      );
      const caso = c.query('update parcelas_financeiras set valor = 120 where id = $1', [p]);
      if ((ORIGENS_CONTA_VALOR_EDITAVEL as readonly string[]).includes(origem)) await caso;
      else await expect(caso, origem).rejects.toMatchObject(IMUTAVEL);
    }
    await expect(
      c.query('update parcelas_financeiras set conta_id = $2 where id = $1', [pManual, gerada]),
    ).rejects.toMatchObject(IMUTAVEL);
    // Com baixa válida: nada do cadastro muda, mas o núcleo grava a situação, o valor pago e a data.
    const b = await baixa(pManual, { valor_pago: '10.00' });
    await expect(
      c.query("update parcelas_financeiras set vencimento = '2026-12-25' where id = $1", [pManual]),
    ).rejects.toMatchObject(IMUTAVEL);
    await c.query(
      "update parcelas_financeiras set situacao = 'parcial', valor_pago = 10, data_pagamento = '2026-12-10' where id = $1",
      [pManual],
    );
    // Estornada a baixa e a parcela de volta em aberto, a edição volta a valer.
    await c.query(
      "update baixas_financeiras set estornada = true, estornada_em = now(), motivo_estorno = 'Errada' where id = $1",
      [b],
    );
    await c.query(
      "update parcelas_financeiras set situacao = 'em_aberto', valor_pago = 0, data_pagamento = null where id = $1",
      [pManual],
    );
    await c.query("update parcelas_financeiras set vencimento = '2026-12-25' where id = $1", [pManual]);
    // Fora de em aberto (cancelada), também não.
    await c.query(
      "update parcelas_financeiras set situacao = 'cancelada', cancelada_em = now(), motivo_cancelamento = 'Duplicada' where id = $1",
      [pGerada],
    );
    await expect(
      c.query("update parcelas_financeiras set observacao = 'depois' where id = $1", [pGerada]),
    ).rejects.toMatchObject(IMUTAVEL);
    // A versão não muda sem mudança real (a coluna gerada isenta no fn_versao_local).
    const versao = async () =>
      (await c.query<{ versao: string }>('select versao from parcelas_financeiras where id = $1', [pManual]))
        .rows[0]!.versao;
    const v = await versao();
    await c.query('update parcelas_financeiras set valor = valor where id = $1', [pManual]);
    expect(await versao()).toBe(v);
  });

  it('os ganchos: a nuvem grava o vínculo com o financeiro no documento fechado, e o resto continua imutável', async () => {
    const contaId = await conta({ descricao: 'Conta do gancho' });
    const mov = await movimento({ origem: 'sangria', origem_id: uuidv7(), natureza: 'saida' });
    // O movimento de caixa (fato do caixa): só o vínculo com o movimento da conta corrente.
    await c.query('update movimentos_caixa set movimento_conta_corrente_id = $2 where id = $1', [
      ids.sangria,
      mov,
    ]);
    await expect(
      c.query('update movimentos_caixa set valor = 1 where id = $1', [ids.sangria]),
    ).rejects.toMatchObject(IMUTAVEL);
    // O pagamento da venda e a conferência não têm trigger de imutabilidade; só a FK.
    await c.query('update pagamentos_venda set conta_financeira_id = $2 where id = $1', [
      ids.pagamento,
      contaId,
    ]);
    // O recebimento movimentado.
    await c.query(
      `update recebimentos set gerar_financeiro = true, financeiro_plano_contas_id = $2, financeiro_forma_pagamento_id = $3,
         financeiro_parcelas = '[{"numero":1,"vencimento":"2026-12-30","valor":"10.00"}]', conta_financeira_id = $4
       where id = $1`,
      [ids.recebimento, ids.plano, ids.forma, contaId],
    );
    await expect(
      c.query('update recebimentos set loja_id = $2 where id = $1', [ids.recebimento, ids.loja2]),
    ).rejects.toMatchObject(IMUTAVEL);
    // A nota movimentada (as duas colunas novas inclusive).
    await c.query(
      `update notas_entrada set gerar_financeiro = true, financeiro_plano_contas_id = $2, financeiro_forma_pagamento_id = $3,
         financeiro_parcelas = '[{"numero":1,"vencimento":"2026-12-30","valor":"763.77"}]', conta_financeira_id = $4
       where id = $1`,
      [ids.nota, ids.plano, ids.forma, contaId],
    );
    await expect(
      c.query("update notas_entrada set valor_total = '1.00' where id = $1", [ids.nota]),
    ).rejects.toMatchObject(IMUTAVEL);
    await expect(
      c.query("update notas_entrada set data_movimentacao = now() - interval '1 day' where id = $1", [
        ids.nota,
      ]),
    ).rejects.toMatchObject(IMUTAVEL);
    // O documento estornado continua sem mudar nada (o `tg_notas_entrada_estornada_final` da 0024).
    await expect(
      c.query('update notas_entrada set conta_financeira_id = $2 where id = $1', [
        ids.notaEstornada,
        contaId,
      ]),
    ).rejects.toMatchObject(IMUTAVEL);
    // A FK do gancho confere o vínculo.
    expect(
      await erroDe(
        c.query('update notas_entrada set conta_financeira_id = $2 where id = $1', [ids.nota, uuidv7()]),
      ),
    ).toMatchObject({ code: '23503', constraint: 'fk_notas_entrada_conta_financeira_id' });
  });
});
