/**
 * Ressincronização publicada pela migração da nuvem (Fase 3, F3-B67; SYNC 6.11, 17.4, 17.6; README da API › decisão
 * 302), pelo `db:migrate:empresas` (`MigradorEmpresas`) e pelo heartbeat reais, com um journal de teste (cópia da
 * pasta `drizzle/empresa` com migrações acrescentadas) e um registro de teste no lugar do
 * `RESSINCRONIZAR_POR_MIGRACAO`: a migração marcada grava o `ressincronizar_fluxo` de cada fluxo (com
 * `parametros.migracao`) para todo terminal `ativo` e `desativando`, e a não marcada, nenhum; a que falha no commit
 * (depois de o passo gravar os comandos) não deixa nenhum, e a repetição não duplica; a tag que a API não conhece não é
 * entregue; a entrega em lotes (2 terminais a cada 5 min, pelo `entregue_em`, só os outros terminais na conta, o
 * desativando também) e o pedido à mão no ERP fora dele. E o toque do caso (b) (`tocarNaPreparacao`): versão nova só
 * nas linhas do filtro, em lotes, sem comando. O journal de teste é o do `journal-teste.ts`.
 */
import { generateKeyPairSync, type KeyObject } from 'node:crypto';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Ativar } from '@genesis/shared';
import { uuidv7 } from 'uuidv7';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { PASTA_MIGRACOES_EMPRESA, tagsDoJournal } from '../../src/database/migracoes/journal.js';
import { tocarNaPreparacao } from '../../src/database/migracoes/ressincronizar-empresa.js';
import { posMigracaoSemAdmin } from '../../src/plataforma/provisionamento.js';
import { LOTE_TERMINAIS_MIGRACAO } from '../../src/sync/comandos.js';
import { consultar, criarAmbiente, criarLoja, type Ambiente, type EmpresaTeste } from './ambiente.js';
import { acrescentarMigracao, copiarPastaMigracoes } from './journal-teste.js';

const FIXTURES = new URL('../../../../packages/shared/testes/sync/', import.meta.url);
const ATIVAR = JSON.parse(readFileSync(new URL('ativar.requisicao.json', FIXTURES), 'utf8')) as Ativar;

const MARCADA = '9901_teste_ressincronizar';
const NAO_MARCADA = '9902_teste_sem_ressincronizar';
const FALHA_NO_COMMIT = '9903_teste_ressincronizar_falha';
const TOQUE = '9904_teste_toque_preparacao';
/** Uma segunda tag marcada, com o comando gravado direto (o caso do próprio terminal fora da conta do lote). */
const SEGUNDA = '9905_teste_segunda_ressincronizar';
const REGISTRO = { [MARCADA]: ['catalogo', 'pessoas'], [FALHA_NO_COMMIT]: ['operacao'] } as const;

let amb: Ambiente;
let emp: EmpresaTeste;
let loja: string;
let tokenAdmin: string;
let pasta: string;
/** As tags que o heartbeat da API conhece (o journal desta API mais as de teste, conforme o caso). */
const tagsDaApi = new Set<string>(tagsDoJournal(PASTA_MIGRACOES_EMPRESA));

const spki = (k: KeyObject) => k.export({ type: 'spki', format: 'der' }).toString('base64');
const bearer = () => ({ Authorization: `Bearer ${tokenAdmin}` });

function cabecalhos(tk?: string) {
  return {
    ...(tk ? { Authorization: `Bearer ${tk}` } : {}),
    'X-Genesis-Protocolo': '1',
    'X-Genesis-App-Versao': '1.0.0',
    'X-Genesis-Plataforma': 'windows_x64',
    'X-Requisicao-Id': uuidv7(),
    'X-Genesis-Hora-Local': new Date().toISOString(),
    'X-Genesis-Id-Hardware': ATIVAR.maquina.id_hardware,
  };
}

interface Ponto {
  terminal: string;
  token: string;
}

let numeroCaixa = 0;

async function novoPonto(): Promise<Ponto> {
  const numero = ++numeroCaixa;
  const [{ id: caixa }] = (await consultar<{ id: string }>(
    emp.nomeBanco,
    'insert into caixas (loja_id, numero, descricao) values ($1, $2, $3) returning id',
    [loja, numero, `Caixa ${String(numero).padStart(2, '0')}`],
  )) as [{ id: string }];
  const g = await amb
    .http()
    .post('/api/terminais/ativacoes')
    .set(bearer())
    .send({ lojaId: loja, caixaId: caixa, descricao: 'PC do balcão', validadeHoras: 24 });
  expect(g.status, JSON.stringify(g.body)).toBe(201);
  const r = await amb
    .http()
    .post('/sync/ativar')
    .set(cabecalhos())
    .send({
      ...ATIVAR,
      codigo_empresa: emp.codigo,
      codigo_ativacao: g.body.codigo,
      requisicao_ativacao_id: uuidv7(),
      chave_backup_publica: spki(generateKeyPairSync('x25519').publicKey),
      chave_publica_terminal: { algoritmo: 'x25519', chave: spki(generateKeyPairSync('x25519').publicKey) },
    });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return { terminal: r.body.terminal_id, token: r.body.token };
}

interface ComandoEntregue {
  id: string;
  tipo: string;
  parametros: Record<string, unknown>;
}

async function heartbeat(p: Ponto, resultados: unknown[] = []): Promise<ComandoEntregue[]> {
  const r = await amb
    .http()
    .post('/sync/heartbeat')
    .set(cabecalhos(p.token))
    .send({ eventos_pendentes: 0, relogio_confiavel: true, comandos_resultado: resultados });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return (r.body as { comandos: ComandoEntregue[] }).comandos;
}

const daMigracao = (cs: ComandoEntregue[]) => cs.filter((c) => typeof c.parametros.migracao === 'string');

const migrar = () =>
  amb.servicos.migrador.migrarTodas({
    pasta,
    codigos: [emp.codigo],
    ressincronizar: REGISTRO,
    posMigracao: posMigracaoSemAdmin(amb.servicos.controle),
  });

const comandosDaMigracao = (tag: string) =>
  consultar<{ terminal_id: string; parametros: Record<string, unknown>; status: string }>(
    emp.nomeBanco,
    `select terminal_id, parametros, status from comandos_terminal
      where tipo = 'ressincronizar_fluxo' and parametros ->> 'migracao' = $1
      order by terminal_id, parametros ->> 'fluxo'`,
    [tag],
  );

let ativos: Ponto[];
let desativando: Ponto;
let revogado: Ponto;

beforeAll(async () => {
  amb = await criarAmbiente({ tagsMigracaoEmpresa: () => tagsDaApi });
  emp = await amb.criarEmpresa();
  loja = await criarLoja(emp.nomeBanco, 1, 'Loja 1 - Centro');
  tokenAdmin = await amb.entrar(emp.codigo, 'admin', emp.senha);
  ativos = [];
  for (let i = 0; i < 4; i++) ativos.push(await novoPonto());
  desativando = await novoPonto();
  revogado = await novoPonto();
  // Os dois estados direto no banco: o da empresa é o que o `ressincronizarFluxos` lê; o do controle, o que a
  // autenticação do heartbeat lê (só o desativando faz heartbeat aqui, e sem confirmar a desativação).
  await consultar(emp.nomeBanco, "update terminais set status = 'desativando' where id = $1", [
    desativando.terminal,
  ]);
  await consultar(amb.bancoControle, "update terminais_pdv set status = 'desativando' where id = $1", [
    desativando.terminal,
  ]);
  await consultar(
    emp.nomeBanco,
    "update terminais set status = 'revogado', revogado_em = now() where id = $1",
    [revogado.terminal],
  );
  pasta = copiarPastaMigracoes('genesis-ressinc-migracao-');
});

afterAll(async () => {
  if (pasta) rmSync(pasta, { recursive: true, force: true });
  await amb?.fechar();
});

describe('ressincronização publicada pela migração da nuvem (F3-B67; SYNC 17.6)', () => {
  it('a migração marcada grava o comando de cada fluxo para todo ativo e desativando; a não marcada, nenhum', async () => {
    acrescentarMigracao(pasta, MARCADA, 'create table teste_ressinc (id int primary key);');
    acrescentarMigracao(pasta, NAO_MARCADA, 'alter table teste_ressinc add column nome text;');
    const r = await migrar();
    expect(r.falhas, JSON.stringify(r)).toBe(0);
    expect(r.canarios[0]!.aplicadas).toEqual([MARCADA, NAO_MARCADA]);
    expect(r.canarios[0]!.avisos).toEqual([
      `ressincronizar_fluxo (catalogo, pessoas) pedido a 5 terminal(is) pela ${MARCADA}; desce a 2 caixas a cada 5 ` +
        'min, depois de a API nova subir',
    ]);

    const alvos = [...ativos.map((p) => p.terminal), desativando.terminal].sort();
    const cmds = await comandosDaMigracao(MARCADA);
    expect(cmds).toHaveLength(alvos.length * 2);
    expect([...new Set(cmds.map((c) => c.terminal_id))].sort()).toEqual(alvos);
    expect(cmds.some((c) => c.terminal_id === revogado.terminal)).toBe(false);
    for (const c of cmds) {
      expect(c.status).toBe('pendente');
      expect(c.parametros).toEqual({
        fluxo: expect.stringMatching(/^(catalogo|pessoas)$/),
        migracao: MARCADA,
      });
    }
    expect(await comandosDaMigracao(NAO_MARCADA)).toEqual([]);

    // A repetição do db:migrate:empresas (as duas já aplicadas) não grava de novo.
    expect((await migrar()).canarios[0]!.aplicadas).toEqual([]);
    expect(await comandosDaMigracao(MARCADA)).toHaveLength(alvos.length * 2);
  });

  it('falha no commit, depois de o passo gravar os comandos: nenhum comando; a repetição corrigida grava uma vez', async () => {
    // A FK adiada só é conferida no commit: o passo da ressincronização já rodou dentro da transação.
    acrescentarMigracao(
      pasta,
      FALHA_NO_COMMIT,
      `create table teste_ressinc_falha (id int primary key, ref int references teste_ressinc_falha (id)
         deferrable initially deferred);
       insert into teste_ressinc_falha values (1, 99);`,
    );
    const falhou = await migrar();
    expect(falhou.falhas).toBe(1);
    expect(falhou.canarios[0]!.erro).toMatch(/fk|foreign key|chave estrangeira/i);
    expect(falhou.canarios[0]!.avisos ?? []).toEqual([]);
    expect(await comandosDaMigracao(FALHA_NO_COMMIT)).toEqual([]);

    // A migração corrigida (nunca aplicada: o hash não foi gravado) e a repetição.
    writeFileSync(
      join(pasta, `${FALHA_NO_COMMIT}.sql`),
      `create table teste_ressinc_falha (id int primary key, ref int references teste_ressinc_falha (id)
         deferrable initially deferred);
       insert into teste_ressinc_falha values (1, 1);`,
    );
    const ok = await migrar();
    expect(ok.falhas, JSON.stringify(ok)).toBe(0);
    expect(ok.canarios[0]!.aplicadas).toEqual([FALHA_NO_COMMIT]);
    expect(await comandosDaMigracao(FALHA_NO_COMMIT)).toHaveLength(5);
    expect((await migrar()).canarios[0]!.aplicadas).toEqual([]);
    expect(await comandosDaMigracao(FALHA_NO_COMMIT)).toHaveLength(5);
    // O comando da falha corrigida não entra nos casos de entrega abaixo.
    await consultar(
      emp.nomeBanco,
      "update comandos_terminal set status = 'cancelado' where parametros ->> 'migracao' = $1",
      [FALHA_NO_COMMIT],
    );
  });

  it('a API que não tem a tag no journal não entrega o comando; a que tem entrega e grava o entregue_em', async () => {
    const [t1] = ativos as [Ponto];
    // A API antiga, ainda no ar entre a migração e a troca (`implantar.sh`): o comando fica para a nova.
    tagsDaApi.delete(MARCADA);
    tagsDaApi.delete(NAO_MARCADA);
    expect(daMigracao(await heartbeat(t1))).toEqual([]);
    expect((await comandosDaMigracao(MARCADA)).filter((c) => c.terminal_id === t1.terminal)).toEqual([
      expect.objectContaining({ status: 'pendente' }),
      expect.objectContaining({ status: 'pendente' }),
    ]);
    const [{ n }] = (await consultar<{ n: number }>(
      emp.nomeBanco,
      'select count(*)::int as n from comandos_terminal where entregue_em is not null and parametros ? $1',
      ['migracao'],
    )) as [{ n: number }];
    expect(n).toBe(0);

    // A API nova: os dois fluxos descem juntos ao terminal (um lugar no lote).
    tagsDaApi.add(MARCADA);
    tagsDaApi.add(NAO_MARCADA);
    const entregues = daMigracao(await heartbeat(t1));
    expect(entregues.map((c) => c.parametros.fluxo).sort()).toEqual(['catalogo', 'pessoas']);
    for (const c of entregues) expect(c.parametros).toMatchObject({ migracao: MARCADA });
    const gravados = await consultar<{ entregue_em: Date | null; status: string }>(
      emp.nomeBanco,
      `select entregue_em, status from comandos_terminal where terminal_id = $1 and parametros ->> 'migracao' = $2`,
      [t1.terminal, MARCADA],
    );
    expect(gravados.every((g) => g.entregue_em !== null && g.status === 'pendente')).toBe(true);
  });

  it(`lote: no máximo ${LOTE_TERMINAIS_MIGRACAO} terminais a cada 5 min; o já entregue repete até o ack; o pedido à mão sai na hora`, async () => {
    const [t1, t2, t3, t4] = ativos as [Ponto, Ponto, Ponto, Ponto];
    expect(daMigracao(await heartbeat(t2))).toHaveLength(2);
    // O lote está cheio (t1 e t2): t3 e t4 esperam.
    expect(daMigracao(await heartbeat(t3))).toEqual([]);
    expect(daMigracao(await heartbeat(t4))).toEqual([]);
    // O próprio terminal fica fora da conta do lote: um segundo comando de migração para o t1 (outra tag conhecida,
    // ainda não entregue) desce com o lote cheio, porque só o t2 conta (1 < 2); o t3 continua esperando. E o já
    // entregue desce de novo até o ack (entrega ao menos uma vez).
    tagsDaApi.add(SEGUNDA);
    await consultar(
      emp.nomeBanco,
      `insert into comandos_terminal (terminal_id, tipo, parametros) values ($1, 'ressincronizar_fluxo', $2)`,
      [t1.terminal, JSON.stringify({ fluxo: 'operacao', migracao: SEGUNDA })],
    );
    const deNovo = daMigracao(await heartbeat(t1));
    expect(deNovo.filter((c) => c.parametros.migracao === MARCADA)).toHaveLength(2);
    expect(deNovo.filter((c) => c.parametros.migracao === SEGUNDA)).toEqual([
      expect.objectContaining({ parametros: { fluxo: 'operacao', migracao: SEGUNDA } }),
    ]);
    expect(daMigracao(await heartbeat(t3))).toEqual([]);
    // O ack mantém o `entregue_em` do lote.
    const [antes] = (await consultar<{ entregue_em: Date }>(
      emp.nomeBanco,
      `select min(entregue_em) as entregue_em from comandos_terminal
        where terminal_id = $1 and parametros ->> 'migracao' = $2`,
      [t1.terminal, MARCADA],
    )) as [{ entregue_em: Date }];
    await heartbeat(
      t1,
      deNovo.map((c) => ({ comando_id: c.id, status: 'recebido' })),
    );
    const [depois] = (await consultar<{ entregue_em: Date; status: string }>(
      emp.nomeBanco,
      `select min(entregue_em) as entregue_em, min(status) as status from comandos_terminal
        where terminal_id = $1 and parametros ->> 'migracao' = $2`,
      [t1.terminal, MARCADA],
    )) as [{ entregue_em: Date; status: string }];
    expect(depois).toEqual({ entregue_em: antes.entregue_em, status: 'entregue' });

    // O pedido à mão no ERP (sem `migracao`) sai na hora, mesmo com o lote cheio; o da migração continua esperando.
    const pedido = await amb
      .http()
      .post(`/api/terminais/${t3.terminal}/ressincronizar`)
      .set(bearer())
      .send({ fluxo: 'operacao' });
    expect(pedido.status, JSON.stringify(pedido.body)).toBe(201);
    const t3Agora = await heartbeat(t3);
    expect(t3Agora.filter((c) => c.tipo === 'ressincronizar_fluxo')).toEqual([
      expect.objectContaining({ parametros: { fluxo: 'operacao' } }),
    ]);

    // Passados os 5 min (o `entregue_em` do lote no passado), o próximo lote: t3 e t4.
    await consultar(
      emp.nomeBanco,
      `update comandos_terminal set entregue_em = entregue_em - interval '6 minutes'
        where parametros ? 'migracao' and entregue_em is not null`,
    );
    expect(daMigracao(await heartbeat(t3))).toHaveLength(2);
    expect(daMigracao(await heartbeat(t4))).toHaveLength(2);

    // O desativando também recebe (ele ainda fala com a nuvem): espera com t3 e t4 no lote e desce no lote seguinte,
    // junto com o `revogar` que o desativando recebe até confirmar (SYNC 3.8).
    expect(daMigracao(await heartbeat(desativando))).toEqual([]);
    await consultar(
      emp.nomeBanco,
      `update comandos_terminal set entregue_em = entregue_em - interval '6 minutes'
        where parametros ? 'migracao' and entregue_em is not null`,
    );
    const doDesativando = await heartbeat(desativando);
    expect(
      daMigracao(doDesativando)
        .map((c) => c.parametros.fluxo)
        .sort(),
    ).toEqual(['catalogo', 'pessoas']);
    expect(doDesativando.some((c) => c.tipo === 'revogar')).toBe(true);
    const gravados = await consultar<{ entregue_em: Date | null }>(
      emp.nomeBanco,
      `select entregue_em from comandos_terminal where terminal_id = $1 and parametros ->> 'migracao' = $2`,
      [desativando.terminal, MARCADA],
    );
    expect(gravados).toHaveLength(2);
    expect(gravados.every((g) => g.entregue_em !== null)).toBe(true);
  });

  it('caso (b): a preparação toca só as linhas do filtro, em lotes, com versão nova e sem comando', async () => {
    // Mais tipos vendáveis, intercalados na chave com não vendáveis (ids fixos, depois dos do seed): o keyset do lote
    // tem de andar por cima das linhas fora do filtro entre duas que estão nele.
    for (const [i, vendavel] of [true, false, true, false, true].entries()) {
      await consultar(emp.nomeBanco, 'insert into tipos_estoque (id, nome, vendavel) values ($1, $2, $3)', [
        `ffffffff-ffff-7fff-bfff-${String(i + 1).padStart(12, '0')}`,
        `Tipo teste ${i + 1}`,
        vendavel,
      ]);
    }
    const tipos = () =>
      consultar<{ id: string; vendavel: boolean; versao: string }>(
        emp.nomeBanco,
        'select id, vendavel, versao::text as versao from tipos_estoque order by id',
      );
    const antes = await tipos();
    const vendaveis = antes.filter((t) => t.vendavel);
    expect(vendaveis.length).toBeGreaterThan(2);
    expect(antes.length).toBeGreaterThan(vendaveis.length);
    const [{ seq }] = (await consultar<{ seq: string }>(
      emp.nomeBanco,
      'select last_value::text as seq from seq_versao',
    )) as [{ seq: string }];
    const comandosAntes = (await consultar(emp.nomeBanco, 'select id from comandos_terminal')).length;

    acrescentarMigracao(pasta, TOQUE, 'select 1;');
    const r = await amb.servicos.migrador.migrarTodas({
      pasta,
      codigos: [emp.codigo],
      ressincronizar: REGISTRO,
      // Um por lote: a preparação passa pela chave numa transação por linha vendável, pulando as que não são.
      preparacoes: {
        [TOQUE]: tocarNaPreparacao([{ tabela: 'tipos_estoque', filtro: () => sql`t.vendavel` }], 1),
      },
    });
    expect(r.falhas, JSON.stringify(r)).toBe(0);
    const depois = new Map((await tipos()).map((t) => [t.id, t]));
    for (const t of antes) {
      const novo = depois.get(t.id)!;
      if (t.vendavel) expect(BigInt(novo.versao), t.id).toBeGreaterThan(BigInt(seq));
      else expect(novo.versao, t.id).toBe(t.versao);
    }
    expect((await consultar(emp.nomeBanco, 'select id from comandos_terminal')).length).toBe(comandosAntes);
    const [registro] = (await consultar<{ depois: { tocadas: Record<string, number> } }>(
      amb.bancoControle,
      `select depois from auditoria_plataforma where acao = 'migracao_preparada' and depois ->> 'migracao' = $1`,
      [TOQUE],
    )) as [{ depois: { tocadas: Record<string, number> } } | undefined];
    expect(registro?.depois.tocadas).toEqual({ tipos_estoque: vendaveis.length });
  });

  it('o histórico do terminal no ERP mostra a migração do comando', async () => {
    const [t1] = ativos as [Ponto];
    const r = await amb.http().get(`/api/terminais/${t1.terminal}`).set(bearer());
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const descricoes = (r.body.historico as Array<{ descricao: string | null }>).map((h) => h.descricao);
    expect(descricoes).toContain(`Fluxo catalogo (migração ${MARCADA})`);
    expect(descricoes).toContain(`Fluxo pessoas (migração ${MARCADA})`);
  });
});
