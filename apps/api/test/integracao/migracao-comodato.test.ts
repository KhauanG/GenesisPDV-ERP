/**
 * Migração 0032 (Fase 3, F3-B39; MD 3.5.4, 3.5.7; README da API › decisão 266) numa empresa que já existia: a empresa
 * da 0031 (loja, cliente com relevâncias de todos os motivos de antes, casco com saldo de comodato zerado) recebe a
 * `movimentos_comodato` e o motivo `comodato` **sem mudar nenhum dado** (as linhas comparadas inteiras antes e
 * depois; o DROP/ADD do `ck_pessoas_relevancia_loja_motivo` sobre linhas existentes). Depois, direto no banco: os
 * triggers escritos à mão (a versão local, a imutabilidade com os argumentos exatos, a exclusão física e o TRUNCATE
 * proibidos), um caso inválido por CHECK, as chaves únicas (o documento e um estorno por lançamento) e a relevância
 * `comodato` aceita. A tabela é só da nuvem: fora dos fluxos do pull e de `TABELAS_MOVIMENTO_PDV`.
 *
 * Aplica as migrações só até a 0032 (sem as de depois): o teste não quebra quando um bloco futuro mexer no esquema.
 */
import { randomBytes } from 'node:crypto';
import type pg from 'pg';
import { uuidv7 } from 'uuidv7';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TABELAS_MOVIMENTO_PDV } from '../../src/database/esquema-pdv.js';
import { garantirBanco } from '../../src/database/migracoes/controle.js';
import { aplicarMigracoes } from '../../src/database/migracoes/executor.js';
import { lerMigracoes, PASTA_MIGRACOES_EMPRESA } from '../../src/database/migracoes/journal.js';
import { posMigracaoEmpresa } from '../../src/plataforma/provisionamento.js';
import { traduzirErroBanco } from '../../src/sync/erros.js';
import { TABELAS_DOS_FLUXOS } from '../../src/sync/fluxos.js';
import { conectar, consultar, urlDoBanco } from './ambiente.js';

const TAG = '0032_comodato';
const migracoes = lerMigracoes(PASTA_MIGRACOES_EMPRESA);
const corte = migracoes.findIndex((m) => m.tag === TAG);
/** Os motivos de relevância que existiam antes da 0032. */
const MOTIVOS_ANTES = ['crediario', 'funcionario', 'compra', 'delivery', 'manual'];

const banco = `genesis_t_${Date.now().toString(36)}${randomBytes(3).toString('hex')}_m32`;
let c: pg.Client;
const ids: Record<string, string> = {};
/** As linhas de antes da 0032, inteiras (to_jsonb), por tabela. */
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

async function erroDe(p: Promise<unknown>): Promise<pg.DatabaseError> {
  try {
    await p;
  } catch (e) {
    return e as pg.DatabaseError;
  }
  throw new Error('esperava erro do banco');
}

const IMUTAVEL = { message: 'DOCUMENTO_IMUTAVEL' };
const SEM_EXCLUSAO = { message: 'EXCLUSAO_FISICA_PROIBIDA' };

/** As linhas das tabelas que a 0032 toca ou de que depende, inteiras. */
async function retrato(): Promise<Record<string, unknown[]>> {
  const r: Record<string, unknown[]> = {};
  for (const t of ['pessoas', 'pessoas_relevancia_loja', 'saldos_vasilhame_pessoas', 'produtos']) {
    const { rows } = await c.query(`select to_jsonb(x) as linha from ${t} x order by id`);
    r[t] = rows.map((l: { linha: unknown }) => l.linha);
  }
  return r;
}

/** Um lançamento de comodato válido (empréstimo de 2), com as trocas do caso. */
function lancamento(extra: Linha = {}): Promise<string> {
  return inserir('movimentos_comodato', {
    pessoa_id: ids.pessoa,
    produto_vasilhame_id: ids.casco,
    loja_id: ids.loja,
    quantidade: '2.000',
    tipo: 'emprestimo',
    documento_tipo: 'venda',
    documento_id: uuidv7(),
    terminal_id: ids.terminal,
    operador_id: ids.usuario,
    evento_id: uuidv7(),
    ocorrido_em: new Date(),
    ...extra,
  });
}

beforeAll(async () => {
  expect(corte).toBeGreaterThan(0);
  await garantirBanco(urlDoBanco(banco));
  c = await conectar(banco);
  await aplicarMigracoes(c, migracoes.slice(0, corte));
  await posMigracaoEmpresa(c, {
    codigo: 999_032,
    razaoSocial: 'Empresa Antiga Ltda',
    nomeFantasia: null,
    cnpj: '11222333000181',
    email: null,
    regime: 'simples_nacional',
  });
  const um = async (sql: string, params: unknown[] = []) =>
    (await c.query<{ id: string }>(sql, params)).rows[0]!.id;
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
  ids.terminal = await um(
    'insert into terminais (loja_id, caixa_id, ativado_em) values ($1, $2, now()) returning id',
    [ids.loja, ids.caixa],
  );
  ids.usuario = await um(
    "insert into usuarios (nome, login, senha_hash, master) values ('Dono', 'dono', 'x', true) returning id",
  );
  ids.casco = await um(
    `insert into produtos (nome, tipo, unidade_id)
     values ('Casco 600ml', 'vasilhame', (select id from unidades_medida where sigla = 'UN')) returning id`,
  );
  ids.pessoa = await um("insert into pessoas (nome, tipo) values ('Cliente Antigo', 'PF') returning id");
  // Uma relevância de cada motivo de antes (a loja nula no `manual`, como "todas as lojas"): o DROP/ADD do CHECK do
  // motivo roda sobre linhas existentes e não pode mexer nelas.
  for (const motivo of MOTIVOS_ANTES)
    await inserir('pessoas_relevancia_loja', {
      pessoa_id: ids.pessoa,
      loja_id: motivo === 'manual' ? null : ids.loja,
      motivo,
      ultima_ocorrencia_em: new Date(),
    });
  // O saldo de comodato que já existia (zerado: nenhum comodato era aceito antes da 0032).
  await inserir('saldos_vasilhame_pessoas', {
    pessoa_id: ids.pessoa,
    produto_vasilhame_id: ids.casco,
    quantidade: '0',
  });
  antes = await retrato();
  // Só até a 0032: as migrações de depois não entram neste teste.
  await aplicarMigracoes(c, migracoes.slice(0, corte + 1));
}, 180_000);

afterAll(async () => {
  await c?.end();
  await consultar('postgres', `drop database if exists "${banco}" with (force)`);
});

describe('migração 0032_comodato (F3-B39)', () => {
  it('na existente, nenhum dado muda; o motivo `comodato` passa a valer e um motivo fora da lista continua recusado', async () => {
    expect(await retrato()).toEqual(antes);
    expect(antes.pessoas_relevancia_loja).toHaveLength(MOTIVOS_ANTES.length);
    await inserir('pessoas_relevancia_loja', {
      pessoa_id: ids.pessoa,
      loja_id: null,
      motivo: 'comodato',
      ultima_ocorrencia_em: new Date(),
    });
    const e = await erroDe(
      inserir('pessoas_relevancia_loja', {
        pessoa_id: ids.pessoa,
        loja_id: ids.loja,
        motivo: 'outro',
        ultima_ocorrencia_em: new Date(),
      }),
    );
    expect(e).toMatchObject({ code: '23514', constraint: 'ck_pessoas_relevancia_loja_motivo' });
  });

  it('estrutura: os triggers escritos à mão com os argumentos exatos, os CHECKs e os índices; só da nuvem', async () => {
    const triggers = await consultar<{ trigger: string; funcao: string; definicao: string }>(
      banco,
      `select t.tgname as trigger, p.proname as funcao, pg_get_triggerdef(t.oid) as definicao from pg_trigger t
         join pg_proc p on p.oid = t.tgfoid
        where not t.tgisinternal and t.tgrelid = 'movimentos_comodato'::regclass
        order by 1`,
    );
    expect(triggers.map((t) => [t.trigger, t.funcao])).toEqual([
      ['tg_movimentos_comodato_imutavel', 'fn_protege_imutavel'],
      ['tg_movimentos_comodato_sem_delete', 'fn_exclusao_fisica_proibida'],
      ['tg_movimentos_comodato_sem_truncate', 'fn_exclusao_fisica_proibida'],
      ['tg_movimentos_comodato_versao', 'fn_versao_local'],
    ]);
    // Só a versão e o `atualizado_em` ficam livres: nem a quantidade nem a exclusão lógica mudam.
    expect(triggers[0]!.definicao).toContain("fn_protege_imutavel('', '', 'versao,atualizado_em')");
    expect(triggers[0]!.definicao).toMatch(/BEFORE UPDATE/);
    expect(triggers[2]!.definicao).toMatch(/BEFORE TRUNCATE/);
    const checks = await consultar<{ conname: string }>(
      banco,
      "select conname from pg_constraint where contype = 'c' and conrelid = 'movimentos_comodato'::regclass order by 1",
    );
    expect(checks.map((x) => x.conname)).toEqual([
      'ck_movimentos_comodato_documento_tipo',
      'ck_movimentos_comodato_estorno',
      'ck_movimentos_comodato_quantidade',
      'ck_movimentos_comodato_sinal',
      'ck_movimentos_comodato_tipo',
    ]);
    const indices = await consultar<{ indexname: string }>(
      banco,
      "select indexname from pg_indexes where tablename = 'movimentos_comodato' order by 1",
    );
    expect(indices.map((x) => x.indexname)).toEqual(
      expect.arrayContaining([
        'pk_movimentos_comodato',
        'uq_movimentos_comodato_documento',
        'uq_movimentos_comodato_estorno',
        'ix_movimentos_comodato_pessoa_casco',
      ]),
    );
    expect(TABELAS_MOVIMENTO_PDV as readonly string[]).not.toContain('movimentos_comodato');
    expect(TABELAS_DOS_FLUXOS).not.toContain('movimentos_comodato');
    // A versão vem do `fn_versao_local` no INSERT.
    const id = await lancamento();
    const [{ versao }] = (await consultar<{ versao: string }>(
      banco,
      'select versao::text from movimentos_comodato where id = $1',
      [id],
    )) as [{ versao: string }];
    expect(Number(versao)).toBeGreaterThan(0);
  });

  it('CHECKs da MD 3.5.7: um caso inválido por restrição', async () => {
    const emprestimo = await lancamento();
    const casos: Array<[Linha, string]> = [
      [{ tipo: 'outro', quantidade: '-1.000' }, 'ck_movimentos_comodato_tipo'],
      [{ documento_tipo: 'nota' }, 'ck_movimentos_comodato_documento_tipo'],
      [{ tipo: 'baixa', quantidade: '0' }, 'ck_movimentos_comodato_quantidade'],
      // O sinal acompanha o tipo: empréstimo +, baixa e estorno −.
      [{ quantidade: '-2.000' }, 'ck_movimentos_comodato_sinal'],
      [{ tipo: 'baixa', quantidade: '1.000' }, 'ck_movimentos_comodato_sinal'],
      [
        { tipo: 'estorno_emprestimo', quantidade: '1.000', estorno_de_id: emprestimo },
        'ck_movimentos_comodato_sinal',
      ],
      // `estorno_de_id` só (e sempre) no estorno.
      [{ tipo: 'estorno_emprestimo', quantidade: '-2.000' }, 'ck_movimentos_comodato_estorno'],
      [{ estorno_de_id: emprestimo }, 'ck_movimentos_comodato_estorno'],
      [{ tipo: 'baixa', quantidade: '-1.000', estorno_de_id: emprestimo }, 'ck_movimentos_comodato_estorno'],
    ];
    for (const [extra, restricao] of casos) {
      const e = await erroDe(lancamento(extra));
      expect(e, restricao).toMatchObject({ code: '23514', constraint: restricao });
      // O push traduziria para PAYLOAD_INVALIDO (SYNC 11.2).
      expect(traduzirErroBanco(e), restricao).toMatchObject({ codigo: 'PAYLOAD_INVALIDO' });
    }
    // Os válidos dos três tipos.
    await lancamento({ tipo: 'baixa', quantidade: '-1.000', documento_tipo: 'vasilhame' });
    await lancamento({ tipo: 'estorno_emprestimo', quantidade: '-2.000', estorno_de_id: emprestimo });
  });

  it('imutável e sem exclusão física; um lançamento por documento, pessoa, casco e tipo, e um estorno por lançamento', async () => {
    const id = await lancamento();
    // O UPDATE sem mudança real passa (a versão e o `atualizado_em` são livres).
    await c.query(
      'update movimentos_comodato set quantidade = quantidade, atualizado_em = now() where id = $1',
      [id],
    );
    for (const set of [
      "quantidade = '5.000'",
      "tipo = 'baixa', quantidade = '-2.000'",
      "documento_tipo = 'vasilhame'",
      'excluido_em = now()',
      "ocorrido_em = ocorrido_em - interval '1 day'",
    ])
      await expect(
        c.query(`update movimentos_comodato set ${set} where id = $1`, [id]),
      ).rejects.toMatchObject(IMUTAVEL);
    await expect(c.query('delete from movimentos_comodato where id = $1', [id])).rejects.toMatchObject(
      SEM_EXCLUSAO,
    );
    await expect(c.query('truncate movimentos_comodato cascade')).rejects.toMatchObject(SEM_EXCLUSAO);

    // O mesmo documento, pessoa, casco e tipo de novo (o evento reaplicado) → o índice do documento.
    const documento = uuidv7();
    await lancamento({ documento_id: documento });
    const dup = await erroDe(lancamento({ documento_id: documento }));
    expect(dup).toMatchObject({ code: '23505', constraint: 'uq_movimentos_comodato_documento' });
    // Outro casco no mesmo documento é outro lançamento.
    const outroCasco = (
      await c.query<{ id: string }>(
        `insert into produtos (nome, tipo, unidade_id)
         values ('Casco 1L', 'vasilhame', (select id from unidades_medida where sigla = 'UN')) returning id`,
      )
    ).rows[0]!.id;
    await lancamento({ documento_id: documento, produto_vasilhame_id: outroCasco });

    // Um estorno por lançamento, mesmo de outro documento (o índice parcial do `estorno_de_id`).
    await lancamento({ tipo: 'estorno_emprestimo', quantidade: '-2.000', estorno_de_id: id });
    const segundo = await erroDe(
      lancamento({ tipo: 'estorno_emprestimo', quantidade: '-2.000', estorno_de_id: id }),
    );
    expect(segundo).toMatchObject({ code: '23505', constraint: 'uq_movimentos_comodato_estorno' });
  });
});
