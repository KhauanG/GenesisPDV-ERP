/**
 * F3-B47 (D224; README da API › decisão 272): `pdv.troca.fora_prazo` (troca fora do prazo, sem a venda de origem e o vale
 * vencido) passa a ser também do perfil de sistema Encarregado. Sem migração: numa empresa que já existia, o seed do
 * pós-migração (`posMigracaoEmpresa`, o `db:migrate:empresas`) acrescenta a linha ao perfil e sobe a
 * `permissoes_versao` de quem o usa (o ERP e o PDV recarregam as permissões), como o F3-B3 fez com a devolução em
 * dinheiro (D91). A permissão que a empresa tirou do perfil (linha excluída) não volta, e o Supervisor de caixa
 * continua sem ela.
 */
import { randomBytes } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { garantirBanco } from '../../src/database/migracoes/controle.js';
import { aplicarMigracoes } from '../../src/database/migracoes/executor.js';
import { lerMigracoes, PASTA_MIGRACOES_EMPRESA } from '../../src/database/migracoes/journal.js';
import { PREPARACOES_MIGRACAO_EMPRESA } from '../../src/database/migracoes/preparacoes-empresa.js';
import { posMigracaoEmpresa } from '../../src/plataforma/provisionamento.js';
import { conectar, consultar, urlDoBanco } from './ambiente.js';

const FORA_PRAZO = 'pdv.troca.fora_prazo';
const DADOS = {
  codigo: 999_047,
  razaoSocial: 'Empresa Antiga da Troca Ltda',
  nomeFantasia: null,
  cnpj: '11222333000181',
  email: null,
  regime: 'simples_nacional' as const,
};

const banco = `genesis_t_${Date.now().toString(36)}${randomBytes(3).toString('hex')}_b47`;
let c: pg.Client;
let encarregado: string;
let supervisor: string;
let usuarioEncarregado: string;
let usuarioSupervisor: string;

async function um(sql: string, params: unknown[] = []): Promise<string> {
  return (await c.query<{ id: string }>(sql, params)).rows[0]!.id;
}

async function linha(perfilId: string): Promise<{ excluida: boolean } | undefined> {
  return (
    await c.query<{ excluida: boolean }>(
      'select excluido_em is not null as excluida from perfis_permissoes where perfil_id = $1 and permissao = $2',
      [perfilId, FORA_PRAZO],
    )
  ).rows[0];
}

async function versao(usuarioId: string): Promise<number> {
  return (
    await c.query<{ v: number }>('select permissoes_versao as v from usuarios where id = $1', [usuarioId])
  ).rows[0]!.v;
}

beforeAll(async () => {
  await garantirBanco(urlDoBanco(banco));
  c = await conectar(banco);
  await aplicarMigracoes(c, lerMigracoes(PASTA_MIGRACOES_EMPRESA), {
    preparacoes: PREPARACOES_MIGRACAO_EMPRESA,
  });
  await posMigracaoEmpresa(c, DADOS);
  encarregado = await um("select id from perfis where chave_sistema = 'encarregado'");
  supervisor = await um("select id from perfis where chave_sistema = 'supervisor_caixa'");
  // A empresa de antes do F3-B47: o seed antigo nunca deu a permissão ao Encarregado (a linha não existe).
  await c.query('delete from perfis_permissoes where perfil_id = $1 and permissao = $2', [
    encarregado,
    FORA_PRAZO,
  ]);
  usuarioEncarregado = await um(
    "insert into usuarios (nome, login, senha_hash, perfil_id) values ('enc', 'enc', 'x', $1) returning id",
    [encarregado],
  );
  usuarioSupervisor = await um(
    "insert into usuarios (nome, login, senha_hash, perfil_id) values ('sup', 'sup', 'x', $1) returning id",
    [supervisor],
  );
}, 180_000);

afterAll(async () => {
  await c?.end();
  await consultar('postgres', `drop database if exists "${banco}" with (force)`);
});

describe('seed do pós-migração: troca fora do prazo no Encarregado (F3-B47, D224)', () => {
  it('a empresa existente recebe a permissão no Encarregado e o usuário dele recarrega as permissões', async () => {
    expect(await linha(encarregado)).toBeUndefined();
    const antes = await versao(usuarioEncarregado);
    const antesSupervisor = await versao(usuarioSupervisor);
    await posMigracaoEmpresa(c, DADOS);
    expect(await linha(encarregado)).toEqual({ excluida: false });
    expect(await versao(usuarioEncarregado)).toBe(antes + 1);
    // O Supervisor de caixa continua sem ela (o PIN dele dá "Liberação negada" no caixa).
    expect(await linha(supervisor)).toBeUndefined();
    expect(await versao(usuarioSupervisor)).toBe(antesSupervisor);
  });

  it('a permissão que a empresa tirou do perfil não volta, e reaplicar não sobe a versão de novo', async () => {
    await c.query(
      'update perfis_permissoes set excluido_em = now() where perfil_id = $1 and permissao = $2',
      [encarregado, FORA_PRAZO],
    );
    const antes = await versao(usuarioEncarregado);
    await posMigracaoEmpresa(c, DADOS);
    expect(await linha(encarregado)).toEqual({ excluida: true });
    expect(await versao(usuarioEncarregado)).toBe(antes);
  });
});
