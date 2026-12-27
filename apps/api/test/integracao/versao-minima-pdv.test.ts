/**
 * Versão mínima do PDV sem o PR-22 (F3-B52c; SYNC 17.3; D239; README da API › decisão 279): a marca gravada em
 * `versoes_app_pdv` pelo `pdv-versao.js` (o `implantar.sh pdv minima` chama), recusada com terminal ativo abaixo dela
 * (só a contagem) salvo `--forcar`, desfeita com `--desfazer`; a ativação de um instalador antigo recusada com 426 e o
 * heartbeat do caixa instalado (0.13.0, 0.14.0, 0.14.1) com a mínima no formato de sempre. E o aviso do caixa abaixo
 * da versão de um recurso com trava já ligado (as promoções, o comodato, a forma de baixa interna oferecida no PDV) na
 * linha do terminal e no Dashboard, que some quando o caixa atualiza ou o recurso é desligado.
 */
import { generateKeyPairSync, type KeyObject } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
  envelopeErroSyncSchema,
  respostaEstadoSchema,
  respostaHeartbeatSchema,
  type Ativar,
  type Dashboard,
  type ListagemTerminais,
} from '@genesis/shared';
import { uuidv7 } from 'uuidv7';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  contarTerminaisAbaixo,
  desfazerVersaoMinima,
  marcarVersaoMinima,
  VERSAO_MINIMA_NEUTRA,
  versaoMinimaEfetiva,
  type PublicacaoPdv,
} from '../../src/terminais/versao-minima-pdv.js';
import { consultar, criarAmbiente, criarLoja, type Ambiente, type EmpresaTeste } from './ambiente.js';

const FIXTURES = new URL('../../../../packages/shared/testes/sync/', import.meta.url);
const ATIVAR = JSON.parse(readFileSync(new URL('ativar.requisicao.json', FIXTURES), 'utf8')) as Ativar;

let amb: Ambiente;
let emp: EmpresaTeste;
let admin: string;
let lojaA: string;
let lojaB: string;
let proximoCaixa = 1;

const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });
const spki = (k: KeyObject) => k.export({ type: 'spki', format: 'der' }).toString('base64');

function cabecalhos(versao: string, tk?: string) {
  return {
    ...(tk ? { Authorization: `Bearer ${tk}` } : {}),
    'X-Genesis-Protocolo': '1',
    'X-Genesis-App-Versao': versao,
    'X-Genesis-Plataforma': 'windows_x64',
    'X-Requisicao-Id': uuidv7(),
    'X-Genesis-Hora-Local': new Date().toISOString(),
    'X-Genesis-Id-Hardware': ATIVAR.maquina.id_hardware,
  };
}

const publicacao = (versao: string): PublicacaoPdv => ({
  versao,
  urlPacote: `https://download.exemplo.invalid/pdv/GenesisPDV-Setup-${versao}.exe`,
  sha256: 'ab'.repeat(32),
  tamanhoBytes: 123_456,
  publicadaEm: new Date('2026-12-27T10:00:00Z'),
});

/** Gera o código e ativa um caixa novo da loja com o instalador da versão; devolve a resposta crua. */
async function tentarAtivar(lojaId: string, versao: string) {
  const [{ id: caixaId }] = (await consultar<{ id: string }>(
    emp.nomeBanco,
    'insert into caixas (loja_id, numero, descricao) values ($1, $2, $3) returning id',
    [lojaId, proximoCaixa, `Caixa ${proximoCaixa}`],
  )) as [{ id: string }];
  proximoCaixa++;
  const g = await amb
    .http()
    .post('/api/terminais/ativacoes')
    .set(bearer(admin))
    .send({ lojaId, caixaId, validadeHoras: 1 });
  expect(g.status, JSON.stringify(g.body)).toBe(201);
  return amb
    .http()
    .post('/sync/ativar')
    .set(cabecalhos(versao))
    .send({
      ...ATIVAR,
      maquina: { ...ATIVAR.maquina, versao_app: versao },
      codigo_empresa: emp.codigo,
      codigo_ativacao: g.body.codigo,
      requisicao_ativacao_id: uuidv7(),
      chave_backup_publica: spki(generateKeyPairSync('x25519').publicKey),
      chave_publica_terminal: { algoritmo: 'x25519', chave: spki(generateKeyPairSync('x25519').publicKey) },
    });
}

async function ativar(lojaId: string, versao: string): Promise<{ id: string; token: string }> {
  const r = await tentarAtivar(lojaId, versao);
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return { id: r.body.terminal_id as string, token: r.body.token as string };
}

async function listagem(): Promise<ListagemTerminais> {
  const r = await amb.http().get('/api/terminais?situacao=todos').set(bearer(admin));
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body as ListagemTerminais;
}

async function dashboard(): Promise<Dashboard> {
  const r = await amb.http().get('/api/dashboard').set(bearer(admin));
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body as Dashboard;
}

const recursosDo = async (terminalId: string) =>
  (await listagem()).itens.find((t) => t.id === terminalId)!.recursosAcimaDaVersao.map((r) => r.nome);

beforeAll(async () => {
  amb = await criarAmbiente({ env: { DASHBOARD_CACHE_MS: '0' } });
  emp = await amb.criarEmpresa();
  admin = await amb.entrar(emp.codigo, 'admin', emp.senha);
  lojaA = await criarLoja(emp.nomeBanco, 1, 'Loja Centro');
  lojaB = await criarLoja(emp.nomeBanco, 2, 'Loja Bairro');
});

afterAll(async () => {
  await amb?.fechar();
});

describe('F3-B52c: versão mínima do PDV', () => {
  it('recusa o que não é o instalador publicado no formato esperado, sem gravar nada', async () => {
    const db = amb.servicos.controle.db;
    await expect(marcarVersaoMinima(db, { ...publicacao('0.15'), versao: '0.15' })).rejects.toThrow(
      /versão inválida/,
    );
    await expect(marcarVersaoMinima(db, { ...publicacao('0.15.0'), sha256: 'xyz' })).rejects.toThrow(
      /sha256/,
    );
    await expect(
      marcarVersaoMinima(db, {
        ...publicacao('0.15.0'),
        urlPacote: 'https://download.exemplo.invalid/pdv/GenesisPDV-Setup-0.14.1.exe',
      }),
    ).rejects.toThrow(/GenesisPDV-Setup-0\.15\.0\.exe/);
    await expect(
      marcarVersaoMinima(db, {
        ...publicacao('0.15.0'),
        urlPacote: 'http://download.exemplo.invalid/pdv/GenesisPDV-Setup-0.15.0.exe',
      }),
    ).rejects.toThrow(/https/);
    await expect(marcarVersaoMinima(db, { ...publicacao('0.15.0'), tamanhoBytes: 0 })).rejects.toThrow(
      /tamanho/,
    );
    expect(await consultar(amb.bancoControle, 'select 1 from versoes_app_pdv')).toHaveLength(0);
  });

  it('com caixa ativo abaixo, recusa só com a contagem; o --forcar marca; a ativação antiga recebe 426', async () => {
    const db = amb.servicos.controle.db;
    const antigo = await ativar(lojaA, '0.14.1');
    // Nada marcado nem publicado ainda: o heartbeat manda a mínima nula, como sempre.
    const semNada = await amb.http().post('/sync/heartbeat').set(cabecalhos('0.14.1', antigo.token)).send({});
    expect(respostaHeartbeatSchema.parse(semNada.body).app.versao_minima).toBeNull();
    expect(await contarTerminaisAbaixo(db, '0.15.0')).toBe(1);
    await expect(marcarVersaoMinima(db, publicacao('0.15.0'))).rejects.toThrow(
      /^1 terminal\(is\) ativo\(s\) abaixo do PDV 0\.15\.0 em alguma empresa.*nada mudou$/s,
    );
    expect(await versaoMinimaEfetiva(db)).toBeNull();
    // Sem a mínima, a ativação antiga passa (é o caso que a mínima fecha).
    await ativar(lojaB, '0.14.0');

    const r = await marcarVersaoMinima(db, publicacao('0.15.0'), { forcar: true, executadoPor: 'cli:teste' });
    expect(r).toEqual({ versao: '0.15.0', terminaisAbaixo: 2, minimaEfetiva: '0.15.0', jaMarcada: false });
    const [linha] = await consultar<Record<string, unknown>>(
      amb.bancoControle,
      `select versao_app, canal, plataforma, url_pacote, sha256, tamanho_bytes::int as tamanho, versao_minima,
              publicada_em is not null as publicada
         from versoes_app_pdv`,
    );
    expect(linha).toEqual({
      versao_app: '0.15.0',
      canal: 'estavel',
      plataforma: 'windows_x64',
      url_pacote: 'https://download.exemplo.invalid/pdv/GenesisPDV-Setup-0.15.0.exe',
      sha256: 'ab'.repeat(32),
      tamanho: 123_456,
      versao_minima: true,
      publicada: true,
    });

    // A ativação de um caixa reinstalado com o instalador antigo: 426, com a mínima nos detalhes.
    const recusada = await tentarAtivar(lojaA, '0.14.1');
    expect(recusada.status, JSON.stringify(recusada.body)).toBe(426);
    const erro = envelopeErroSyncSchema.parse(recusada.body);
    expect(erro.erro.codigo).toBe('PROTOCOLO_NAO_SUPORTADO');
    expect(erro.erro.detalhes).toMatchObject({ versao_minima: '0.15.0' });
    // O instalador novo ativa.
    await ativar(lojaA, '0.15.0');

    // O caixa instalado (0.13.0, 0.14.0, 0.14.1) continua vendendo: o heartbeat traz a mínima no formato de sempre
    // (o login dele avisa "atualize"), e nada no contrato mudou.
    for (const versao of ['0.13.0', '0.14.0', '0.14.1']) {
      const hb = await amb.http().post('/sync/heartbeat').set(cabecalhos(versao, antigo.token)).send({});
      expect(hb.status, JSON.stringify(hb.body)).toBe(200);
      const corpo = respostaHeartbeatSchema.parse(hb.body);
      expect(corpo.app).toMatchObject({ versao_minima: '0.15.0', versao_disponivel: '0.15.0' });
    }

    // Rodar de novo não duplica nem muda a data de publicação (mesmo com outra no atual.json); a auditoria guarda cada
    // marca.
    const de_novo = await marcarVersaoMinima(
      db,
      { ...publicacao('0.15.0'), publicadaEm: new Date('2026-12-28T15:30:00Z') },
      { forcar: true },
    );
    expect(de_novo.jaMarcada).toBe(true);
    expect(
      await consultar<{ publicada_em: string }>(
        amb.bancoControle,
        `select to_char(publicada_em at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as publicada_em
           from versoes_app_pdv`,
      ),
    ).toEqual([{ publicada_em: '2026-12-27T10:00:00Z' }]);
    const auditoria = await consultar<{ acao: string; depois: Record<string, unknown> }>(
      amb.bancoControle,
      "select acao, depois from auditoria_plataforma where entidade = 'versoes_app_pdv' order by criado_em, id",
    );
    expect(auditoria.map((a) => a.acao)).toEqual(['pdv_versao_minima_marcada', 'pdv_versao_minima_marcada']);
    expect(auditoria[0]!.depois).toMatchObject({
      forcada: true,
      terminais_abaixo: 2,
      executado_por: 'cli:teste',
    });
  });

  it('o --desfazer tira a marca: a mínima anterior volta a valer e o instalador antigo ativa de novo', async () => {
    const db = amb.servicos.controle.db;
    expect(await desfazerVersaoMinima(db, '0.15.0')).toEqual({ desfeita: true, minimaEfetiva: null });
    expect(await desfazerVersaoMinima(db, '0.15.0')).toEqual({ desfeita: false, minimaEfetiva: null });
    expect((await tentarAtivar(lojaB, '0.14.1')).status).toBe(201);
    // Sem nenhuma marcada, o caixa recebe a neutra, não o nulo: o PDV instalado só grava a mínima não nula, e o caixa
    // que gravou 0.15.0 (o forçado acima) continuaria pedindo no login a versão desfeita.
    const token = (await ativar(lojaB, '0.14.1')).token;
    const hb = await amb.http().post('/sync/heartbeat').set(cabecalhos('0.14.1', token)).send({});
    expect(respostaHeartbeatSchema.parse(hb.body).app.versao_minima).toBe(VERSAO_MINIMA_NEUTRA);
    const estado = await amb.http().get('/sync/estado').set(cabecalhos('0.14.1', token));
    expect(estado.status, JSON.stringify(estado.body)).toBe(200);
    expect(respostaEstadoSchema.parse(estado.body).app.versao_minima).toBe(VERSAO_MINIMA_NEUTRA);
    // Ela não recusa a ativação de nenhum instalador nem conta como mínima marcada.
    expect(await versaoMinimaEfetiva(db)).toBeNull();
    expect((await tentarAtivar(lojaB, '0.13.0')).status).toBe(201);
    // Com duas marcas, desfazer a maior devolve a menor.
    await consultar(
      amb.bancoControle,
      `insert into versoes_app_pdv (versao_app, plataforma, url_pacote, sha256, tamanho_bytes, versao_minima, publicada_em)
       values ('0.13.0', 'windows_x64', 'https://download.exemplo.invalid/pdv/GenesisPDV-Setup-0.13.0.exe',
               repeat('c', 64), 1, true, now())`,
    );
    await marcarVersaoMinima(db, publicacao('0.15.0'), { forcar: true });
    expect(await versaoMinimaEfetiva(db)).toBe('0.15.0');
    expect(await desfazerVersaoMinima(db, '0.15.0')).toEqual({ desfeita: true, minimaEfetiva: '0.13.0' });
    await expect(desfazerVersaoMinima(db, 'x')).rejects.toThrow(/versão inválida/);
    await consultar(
      amb.bancoControle,
      "update versoes_app_pdv set versao_minima = false where versao_app = '0.13.0'",
    );
    // O terminal revogado e o da empresa cancelada não contam.
    const n = await contarTerminaisAbaixo(db, '0.15.0');
    await consultar(
      amb.bancoControle,
      "update terminais_pdv set status = 'revogado', revogado_em = now() where versao_app = '0.14.0'",
    );
    expect(await contarTerminaisAbaixo(db, '0.15.0')).toBe(n - 1);
    expect(n - 1).toBeGreaterThan(0);
    const [{ status }] = (await consultar<{ status: string }>(
      amb.bancoControle,
      'select status from empresas where id = $1',
      [emp.empresaId],
    )) as [{ status: string }];
    await consultar(amb.bancoControle, "update empresas set status = 'cancelada' where id = $1", [
      emp.empresaId,
    ]);
    expect(await contarTerminaisAbaixo(db, '0.15.0')).toBe(0);
    await consultar(amb.bancoControle, 'update empresas set status = $2 where id = $1', [
      emp.empresaId,
      status,
    ]);
    await consultar(amb.bancoControle, 'update empresas set excluido_em = now() where id = $1', [
      emp.empresaId,
    ]);
    expect(await contarTerminaisAbaixo(db, '0.15.0')).toBe(0);
    await consultar(amb.bancoControle, 'update empresas set excluido_em = null where id = $1', [
      emp.empresaId,
    ]);
    expect(await contarTerminaisAbaixo(db, '0.15.0')).toBe(n - 1);
  });
});

describe('F3-B52c: aviso do caixa abaixo da versão de um recurso com trava já ligado', () => {
  let antigo: { id: string };
  let novo: { id: string };
  let outraLoja: { id: string };

  beforeAll(async () => {
    // Uma empresa só para o aviso: os terminais da primeira parte ficam de fora.
    emp = await amb.criarEmpresa();
    admin = await amb.entrar(emp.codigo, 'admin', emp.senha);
    lojaA = await criarLoja(emp.nomeBanco, 1, 'Loja Centro');
    lojaB = await criarLoja(emp.nomeBanco, 2, 'Loja Bairro');
    proximoCaixa = 1;
  });

  it('nada ligado: nenhum aviso; a promoção ligada antes da ativação do caixa antigo aparece nele', async () => {
    antigo = await ativar(lojaA, '0.14.1');
    novo = await ativar(lojaA, '0.15.0');
    expect(await recursosDo(antigo.id)).toEqual([]);
    expect((await dashboard()).caixasAbaixoDeRecurso).toEqual({ total: 0, recentes: [] });

    // A trava só olha os caixas na hora de ligar: o caixa antigo ativado depois (sem a mínima marcada) passa.
    await consultar(emp.nomeBanco, "update terminais set versao_app = '0.15.0' where id = $1", [antigo.id]);
    const r = await amb
      .http()
      .put('/api/configuracoes')
      .set(bearer(admin))
      .send({ lojaId: null, valores: { 'pdv.promocoes': true } });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    await consultar(emp.nomeBanco, "update terminais set versao_app = '0.14.1' where id = $1", [antigo.id]);
    outraLoja = await ativar(lojaB, '0.13.0');

    expect(await recursosDo(antigo.id)).toEqual(['Promoções']);
    expect(await recursosDo(outraLoja.id)).toEqual(['Promoções']);
    expect(await recursosDo(novo.id)).toEqual([]);
    // O detalhe do terminal traz o mesmo aviso (a linha "Cobra diferente" do ERP).
    const detalhe = await amb.http().get(`/api/terminais/${antigo.id}`).set(bearer(admin));
    expect(detalhe.status, JSON.stringify(detalhe.body)).toBe(200);
    expect(detalhe.body.recursosAcimaDaVersao).toEqual([
      { recurso: 'pdv.promocoes', nome: 'Promoções', versao: '0.15.0' },
    ]);
    const detalheNovo = await amb.http().get(`/api/terminais/${novo.id}`).set(bearer(admin));
    expect(detalheNovo.body.recursosAcimaDaVersao).toEqual([]);
    const d = await dashboard();
    expect(d.caixasAbaixoDeRecurso!.total).toBe(2);
    expect(d.caixasAbaixoDeRecurso!.recentes).toContainEqual({
      terminalId: antigo.id,
      lojaNome: 'Loja Centro',
      numeroCaixa: 1,
      descricao: null,
      versaoApp: '0.14.1',
      recursos: [{ recurso: 'pdv.promocoes', nome: 'Promoções', versao: '0.15.0' }],
    });
  });

  it('a loja que desliga para si não avisa; a forma de baixa interna oferecida numa loja só avisa nela', async () => {
    const r = await amb
      .http()
      .put('/api/configuracoes')
      .set(bearer(admin))
      .send({ lojaId: lojaB, valores: { 'pdv.promocoes': false } });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(await recursosDo(outraLoja.id)).toEqual([]);

    // "Avarias" (semeada inativa) ativada só na Loja Centro, como se fosse antes do caixa antigo.
    const [forma] = await consultar<{ id: string }>(
      emp.nomeBanco,
      "update formas_pagamento set ativa = true, usa_pdv = true where descricao = 'Avarias' returning id",
    );
    await consultar(
      emp.nomeBanco,
      'update formas_pagamento_lojas set excluido_em = now() where forma_pagamento_id = $1 and excluido_em is null',
      [forma!.id],
    );
    await consultar(
      emp.nomeBanco,
      'insert into formas_pagamento_lojas (forma_pagamento_id, loja_id) values ($1, $2)',
      [forma!.id, lojaA],
    );
    expect(await recursosDo(antigo.id)).toEqual(['Promoções', 'Forma de pagamento Avarias']);
    expect(await recursosDo(outraLoja.id)).toEqual([]);
    // Sem "Usa no PDV", a forma não chega ao caixa: não avisa.
    await consultar(emp.nomeBanco, 'update formas_pagamento set usa_pdv = false where id = $1', [forma!.id]);
    expect(await recursosDo(antigo.id)).toEqual(['Promoções']);
    await consultar(emp.nomeBanco, 'update formas_pagamento set usa_pdv = true where id = $1', [forma!.id]);

    // O Dashboard filtrado pela outra loja não traz o caixa da Centro.
    const filtrado = await amb.http().get(`/api/dashboard?lojaId=${lojaB}`).set(bearer(admin));
    expect((filtrado.body as Dashboard).caixasAbaixoDeRecurso).toEqual({ total: 0, recentes: [] });
  });

  it('fecha sozinho quando o caixa atualiza ou o recurso é desligado; o revogado não avisa', async () => {
    await consultar(emp.nomeBanco, "update terminais set versao_app = '0.15.0' where id = $1", [antigo.id]);
    expect(await recursosDo(antigo.id)).toEqual([]);
    await consultar(emp.nomeBanco, "update terminais set versao_app = '0.14.1' where id = $1", [antigo.id]);
    expect(await recursosDo(antigo.id)).toHaveLength(2);

    const r = await amb
      .http()
      .put('/api/configuracoes')
      .set(bearer(admin))
      .send({ lojaId: null, valores: { 'pdv.promocoes': null } });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    await consultar(emp.nomeBanco, "update formas_pagamento set ativa = false where descricao = 'Avarias'");
    expect(await recursosDo(antigo.id)).toEqual([]);
    expect((await dashboard()).caixasAbaixoDeRecurso).toEqual({ total: 0, recentes: [] });

    await consultar(emp.nomeBanco, "update formas_pagamento set ativa = true where descricao = 'Avarias'");
    await consultar(
      amb.bancoControle,
      "update terminais_pdv set status = 'revogado', revogado_em = now() where id = $1",
      [antigo.id],
    );
    await consultar(emp.nomeBanco, "update terminais set status = 'revogado' where id = $1", [antigo.id]);
    expect(await recursosDo(antigo.id)).toEqual([]);
    expect((await dashboard()).caixasAbaixoDeRecurso!.total).toBe(0);
  });
});
