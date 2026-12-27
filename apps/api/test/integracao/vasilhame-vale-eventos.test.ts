/**
 * O crédito dos cascos em vale na nuvem (Fase 3, F3-B49; PDV 10.12; SYNC 9.26, 11.2; D86, D213; README da API ›
 * decisão 273), pelo push real: o `vasilhame.movimentado` v2 com destino `vale` grava o vale-compra dentro do evento
 * (o vale aparece com o código do caixa, a emissão com o evento e a numeração `vale` andando) e dá a entrada dos vazios;
 * o mesmo conteúdo num evento novo volta `ja_existia` sem um segundo vale nem uma segunda entrada; um movimento novo sobre
 * um vale já gravado (de outra devolução ou avulso) é `AGREGADO_DIVERGENTE`, sem segunda entrada; o caixa restaurado de
 * um backup (o código do vale já usado) para em `VALE_CODIGO_DUPLICADO` sem gravar nada, com o resgate do vale retido
 * atrás dele, e o "Aplicar com novo código" grava um vale só, com o código novo, e uma entrada só dos vazios (o resgate
 * liberado em seguida); a v1 com o destino `vale` continua recusada, também no Reprocessar; e o vale fora do contrato
 * (vale-troca, com origem, de outro cliente, de outro caixa) é `PAYLOAD_INVALIDO`. A v2 entra em
 * `versoes_schema` no F3-B53 (a v1 continua). Cada teste usa caixas e cascos próprios: roda sozinho (`-t`) e em qualquer ordem.
 */
import { createHash, generateKeyPairSync, type KeyObject } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { CONTRATOS_EVENTOS, jcs, montarCodigoVale, respostaPushSchema, type Ativar } from '@genesis/shared';
import { uuidv7 } from 'uuidv7';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { versoesSchemaAceitas } from '../../src/sync/eventos.js';
import { consultar, criarAmbiente, criarLoja, type Ambiente, type EmpresaTeste } from './ambiente.js';

const FIXTURES = new URL('../../../../packages/shared/testes/sync/', import.meta.url);
const ATIVAR = JSON.parse(readFileSync(new URL('ativar.requisicao.json', FIXTURES), 'utf8')) as Ativar;
/** O resumo pbkdf2 de teste dos 4 dígitos (o mesmo das fixtures). */
const RESUMO = 'pbkdf2-sha256$100000$AAECAwQFBgcICQoLDA0ODw$ikJeRxkRQc7UOPfs4DsxnbzhKgJRKFj4QIXFxhkGzJY';

let amb: Ambiente;
let emp: EmpresaTeste;
let loja: string;
let estoqueLoja: string;
let tokenAdmin: string;
let operador: string;
let un: string;
let tipoVazio: string;

type Payload = Record<string, unknown>;

const spki = (k: KeyObject) => k.export({ type: 'spki', format: 'der' }).toString('base64');
const bearer = () => ({ Authorization: `Bearer ${tokenAdmin}` });
const agora = () => new Date().toISOString();
const horasAtras = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();
const daquiDias = (d: number) => new Date(Date.now() + d * 86_400_000).toISOString().slice(0, 10);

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
  loja: string;
  caixa: string;
  numero: number;
  terminal: string;
  token: string;
  seq: number;
  vale: number;
  sessao: string;
}

let numeroCaixa = 0;

const linhaDoPonto = (p: Ponto) => ({
  loja_id: p.loja,
  caixa_id: p.caixa,
  numero_caixa: p.numero,
  terminal_id: p.terminal,
});

/** Envelope do contrato na `versao` dada; as dependências a nuvem recalcula do payload (SYNC 8.5). */
function evento(p: Ponto, tipo: keyof typeof CONTRATOS_EVENTOS, payload: Payload, versao = 1) {
  const contrato = CONTRATOS_EVENTOS[tipo];
  return {
    evento_id: uuidv7(),
    sequencia: ++p.seq,
    tipo,
    versao_schema: versao,
    agregado_tipo: contrato.agregadoTipo,
    agregado_id: (contrato.agregadoId as (x: unknown) => string)(payload),
    dependencias: [],
    ocorrido_em: agora(),
    relogio_confiavel: true,
    usuario_id: operador,
    contexto: { loja_id: p.loja, caixa_id: p.caixa, numero_caixa: p.numero, versao_app: '1.0.0' },
    payload,
    payload_sha256: createHash('sha256').update(jcs(payload), 'utf8').digest('hex'),
  };
}

type Resultado = { status: string; erro?: { codigo: string }; resultado?: Record<string, unknown> };

async function pushOk(p: Ponto, eventos: unknown[]): Promise<Resultado[]> {
  const r = await amb
    .http()
    .post('/sync/push')
    .set(cabecalhos(p.token))
    .send({ lote_id: uuidv7(), terminal_id: p.terminal, enviado_em: agora(), eventos });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  respostaPushSchema.parse(r.body);
  return r.body.resultados as Resultado[];
}

/** Um caixa da loja 1 com o terminal ativado pelo `/sync/ativar` real e a sessão aberta (há 5 h). */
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
  const p: Ponto = {
    loja,
    caixa,
    numero,
    terminal: r.body.terminal_id,
    token: r.body.token,
    seq: 0,
    vale: 0,
    sessao: uuidv7(),
  };
  const [aberto] = await pushOk(p, [
    evento(p, 'caixa.aberto', {
      sessoes_caixa: {
        id: p.sessao,
        ...linhaDoPonto(p),
        operador_id: operador,
        status: 'aberta',
        dia_operacional: '2026-12-24',
        aberta_em: horasAtras(5),
        fundo_troco: '0.00',
      },
      movimentos_caixa: [],
    }),
  ]);
  expect(aberto, JSON.stringify(aberto)).toMatchObject({ status: 'aplicado' });
  return p;
}

/** A linha do vale-compra (origem `manual`) com o próximo código do caixa, ou o `codigo` dado (o caixa restaurado). */
function linhaVale(
  p: Ponto,
  valor: string,
  opcoes: { id?: string; codigo?: string; pessoa?: string | null } = {},
) {
  return {
    id: opcoes.id ?? uuidv7(),
    codigo: opcoes.codigo ?? montarCodigoVale(1, p.numero, ++p.vale),
    tipo: 'vale_compra',
    pessoa_id: opcoes.pessoa ?? null,
    loja_emissao_id: p.loja,
    terminal_emissao_id: p.terminal,
    valor_original: valor,
    saldo: valor,
    validade: daquiDias(90),
    status: 'ativo',
    origem_tipo: 'manual',
    origem_id: null as string | null,
    conferencia_hash: RESUMO,
    emitido_em: horasAtras(0.5),
    emitido_por_id: operador,
  };
}

const emissaoDoVale = (p: Ponto, v: ReturnType<typeof linhaVale>) => ({
  id: uuidv7(),
  vale_id: v.id,
  tipo: 'emissao',
  valor: v.valor_original,
  venda_id: null as string | null,
  pagamento_venda_id: null,
  troca_id: null as string | null,
  terminal_id: p.terminal,
  usuario_id: operador,
  ocorrido_em: v.emitido_em,
});

/** A devolução de `quantidade` cascos com o crédito em vale de `valor` (destino `vale`, só na v2). */
function devolucaoEmVale(
  p: Ponto,
  casco: string,
  quantidade: string,
  valor: string,
  opcoes: { codigo?: string; pessoa?: string | null } = {},
) {
  const v = linhaVale(p, valor, opcoes);
  return {
    movimentos_vasilhame: {
      id: uuidv7(),
      sessao_caixa_id: p.sessao,
      ...linhaDoPonto(p),
      operador_id: operador,
      pessoa_id: opcoes.pessoa ?? null,
      produto_vasilhame_id: casco,
      quantidade,
      destino: 'vale',
      vale_id: v.id,
      ocorrido_em: v.emitido_em,
    },
    vales: [v],
    movimentos_vale: [emissaoDoVale(p, v)],
  };
}

/** `vale.emitido` avulso de `valor` (o primeiro vale do caixa, que o backup "esquece"). */
function emissaoAvulsa(p: Ponto, valor: string) {
  const v = linhaVale(p, valor);
  return { vales: [v], movimentos_vale: [emissaoDoVale(p, v)] };
}

/** `vale.utilizado`: o resgate de `valor` em dinheiro do vale, com a saída `devolucao_troca` da gaveta. */
function resgate(p: Ponto, valeId: string, valor: string, saldoLocal: string) {
  const ocorridoEm = horasAtras(0.25);
  return {
    movimentos_vale: [
      {
        id: uuidv7(),
        vale_id: valeId,
        tipo: 'utilizacao',
        valor: `-${valor}`,
        venda_id: null,
        pagamento_venda_id: null,
        troca_id: null,
        terminal_id: p.terminal,
        usuario_id: operador,
        ocorrido_em: ocorridoEm,
      },
    ],
    movimentos_caixa: [
      {
        id: uuidv7(),
        sessao_caixa_id: p.sessao,
        ...linhaDoPonto(p),
        tipo: 'devolucao_troca',
        forma_pagamento_id: null,
        valor,
        operador_id: operador,
        quem_retira_usuario_id: null,
        quem_retira_nome: null,
        observacao: 'Resgate do vale',
        inf_adicionais: null,
        ocorrido_em: ocorridoEm,
        autorizado_por_id: operador,
        troca_id: null,
      },
    ],
    saldo_local_antes: saldoLocal,
  };
}

/** Um casco (tipo `vasilhame`, R$ 1,50) que controla estoque. */
async function casco(nome: string): Promise<string> {
  const r = await amb
    .http()
    .post('/api/produtos')
    .set(bearer())
    .send({ unidadeId: un, nome: `CASCO ${nome}`, tipo: 'vasilhame', precoVenda: '1,50', precoCusto: '1' });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body.id as string;
}

async function vazios(produto: string) {
  const [s] = await consultar<{ quantidade: string }>(
    emp.nomeBanco,
    `select quantidade::text from saldos_estoque
      where estoque_id = $1 and produto_id = $2 and tipo_estoque_id = $3`,
    [estoqueLoja, produto, tipoVazio],
  );
  return s ? Number(s.quantidade) : 0;
}

/** Os movimentos de estoque de uma devolução (o movimento de vasilhame é o documento). */
const movimentosDaDevolucao = (movimentoId: string) =>
  consultar<{ tipo_movimento: string; quantidade: string }>(
    emp.nomeBanco,
    `select tipo_movimento, quantidade::text from movimentos_estoque
      where documento_tipo = 'vasilhame' and documento_id = $1`,
    [movimentoId],
  );

const devolucaoGravada = async (movimentoId: string) =>
  (
    await consultar<{ destino: string; vale_id: string | null }>(
      emp.nomeBanco,
      'select destino, vale_id from movimentos_vasilhame where id = $1',
      [movimentoId],
    )
  )[0] ?? null;

const valesDoId = (id: string) =>
  consultar<{
    codigo: string;
    tipo: string;
    origem_tipo: string;
    origem_id: string | null;
    saldo: string;
    status: string;
    conferencia_hash: string | null;
    terminal_emissao_id: string | null;
  }>(
    emp.nomeBanco,
    `select codigo, tipo, origem_tipo, origem_id, saldo::text, status, conferencia_hash, terminal_emissao_id
       from vales where id = $1`,
    [id],
  );

const movimentosDoVale = (valeId: string) =>
  consultar<{ tipo: string; valor: string; evento_id: string | null }>(
    emp.nomeBanco,
    'select tipo, valor::text, evento_id from movimentos_vale where vale_id = $1 order by ocorrido_em, id',
    [valeId],
  );

const statusDoEvento = async (eventoId: string) =>
  (
    await consultar<{ id: string; status: string; erro_codigo: string | null; resultado: Payload | null }>(
      emp.nomeBanco,
      'select id, status, erro_codigo, resultado from eventos_recebidos where evento_id = $1',
      [eventoId],
    )
  )[0]!;

/** `numeracoes.ultimo_numero` do tipo `vale` do caixa (null sem a linha). */
const numeracaoVale = async (caixa: string) =>
  (
    await consultar<{ ultimo_numero: string }>(
      emp.nomeBanco,
      "select ultimo_numero::text from numeracoes where tipo = 'vale' and caixa_id = $1 and excluido_em is null",
      [caixa],
    )
  )[0]?.ultimo_numero ?? null;

async function pessoa(nome: string): Promise<string> {
  const [p] = await consultar<{ id: string }>(
    emp.nomeBanco,
    "insert into pessoas (nome, tipo) values ($1, 'PF') returning id",
    [nome],
  );
  return p!.id;
}

/** O Reprocessar comum pela rota do ERP (SYNC 11.4) e a linha depois dele. */
async function reprocessar(eventoId: string) {
  const linha = await statusDoEvento(eventoId);
  const r = await amb.http().post(`/api/eventos-recebidos/${linha.id}/reprocessar`).set(bearer()).send({});
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return statusDoEvento(eventoId);
}

beforeAll(async () => {
  amb = await criarAmbiente();
  emp = await amb.criarEmpresa();
  await consultar(amb.bancoControle, 'update empresas set limite_terminais = 30 where codigo = $1', [
    emp.codigo,
  ]);
  loja = await criarLoja(emp.nomeBanco, 1, 'Loja 1 - Centro');
  // O caixa 00 da loja (o dos vales do ERP e do "Aplicar com novo código"; a loja criada pelo ERP já nasce com ele).
  await consultar(
    emp.nomeBanco,
    `insert into caixas (loja_id, numero, descricao, sistema)
     select $1, 0, 'ERP', true where not exists (select 1 from caixas where loja_id = $1 and numero = 0)`,
    [loja],
  );
  tokenAdmin = await amb.entrar(emp.codigo, 'admin', emp.senha);
  [{ estoque_id: estoqueLoja }] = (await consultar<{ estoque_id: string }>(
    emp.nomeBanco,
    'select estoque_id from lojas where id = $1',
    [loja],
  )) as [{ estoque_id: string }];
  [{ id: operador }] = (await consultar<{ id: string }>(
    emp.nomeBanco,
    "select id from usuarios where login = 'admin'",
  )) as [{ id: string }];
  [{ id: tipoVazio }] = (await consultar<{ id: string }>(
    emp.nomeBanco,
    "select id from tipos_estoque where chave_sistema = 'vasilhame_vazio'",
  )) as [{ id: string }];
  const unidades = (await amb.http().get('/api/referencias/unidades').set(bearer())).body as Array<{
    id: string;
    sigla: string;
  }>;
  un = unidades.find((u) => u.sigla === 'UN')!.id;
}, 120_000);

afterAll(async () => {
  await amb?.fechar();
});

describe('crédito dos cascos em vale (F3-B49; SYNC 9.26)', () => {
  it('a v2 do vasilhame entra em versoes_schema desde o F3-B53 (a v1 continua)', () => {
    expect(versoesSchemaAceitas()).toMatchObject({ 'vasilhame.movimentado': [1, 2] });
  });

  it('o vale aparece e os vazios entram; o mesmo conteúdo num evento novo não emite o vale de novo', async () => {
    const p = await novoPonto();
    const c = await casco('600ML CREDITO');
    const cliente = await pessoa('CLIENTE DO CREDITO DE CASCOS');
    const d = devolucaoEmVale(p, c, '6.000', '9.00', { pessoa: cliente });
    const v = d.vales[0]!;
    const ev = evento(p, 'vasilhame.movimentado', d, 2);
    const [r] = await pushOk(p, [ev]);
    expect(r, JSON.stringify(r)).toMatchObject({
      status: 'aplicado',
      resultado: { vale_id: v.id, codigo_vale: v.codigo, saldo_vale: '9.00', movimentos: 1 },
    });
    expect(r!.resultado).not.toHaveProperty('codigo_vale_original');
    expect(await valesDoId(v.id)).toEqual([
      {
        codigo: v.codigo,
        tipo: 'vale_compra',
        origem_tipo: 'manual',
        origem_id: null,
        saldo: '9.00',
        status: 'ativo',
        conferencia_hash: RESUMO,
        terminal_emissao_id: p.terminal,
      },
    ]);
    expect(await movimentosDoVale(v.id)).toEqual([
      { tipo: 'emissao', valor: '9.00', evento_id: ev.evento_id },
    ]);
    expect(await devolucaoGravada(d.movimentos_vasilhame.id)).toEqual({ destino: 'vale', vale_id: v.id });
    expect(await movimentosDaDevolucao(d.movimentos_vasilhame.id)).toEqual([
      { tipo_movimento: 'VASILHAME_DEVOLVIDO', quantidade: '6.000' },
    ]);
    expect(await vazios(c)).toBe(6);
    expect(await numeracaoVale(p.caixa)).toBe('1');
    // O vale é entidade do evento: o resgate do mesmo terminal espera por ele (SYNC 8.5).
    const [ent] = await consultar<{ n: number }>(
      emp.nomeBanco,
      "select count(*)::int as n from entidades_evento where entidade_tipo = 'vale' and entidade_id = $1 and evento_id = $2",
      [v.id, ev.evento_id],
    );
    expect(ent!.n).toBe(1);
    const [aud] = await consultar<{ descricao: string; depois: Payload }>(
      emp.nomeBanco,
      "select descricao, depois from auditoria where entidade = 'movimentos_vasilhame' and registro_id = $1",
      [d.movimentos_vasilhame.id],
    );
    expect(aud!.descricao).toContain(`em vale ${v.codigo} de R$ 9,00`);
    expect(aud!.depois).toMatchObject({
      destino: 'vale',
      vale_id: v.id,
      codigo_vale: v.codigo,
      valor_vale: '9.00',
    });

    // A repetição do mesmo evento é barrada no push; o mesmo conteúdo num evento novo chega ao handler: `ja_existia`.
    const [rep] = await pushOk(p, [ev]);
    expect(rep).toMatchObject({ status: 'duplicado' });
    const [mesmo] = await pushOk(p, [evento(p, 'vasilhame.movimentado', d, 2)]);
    expect(mesmo, JSON.stringify(mesmo)).toMatchObject({
      status: 'aplicado',
      resultado: { ja_existia: true, vale_id: v.id, codigo_vale: v.codigo },
    });
    expect(await valesDoId(v.id)).toHaveLength(1);
    expect(await movimentosDoVale(v.id)).toHaveLength(1);
    expect(await movimentosDaDevolucao(d.movimentos_vasilhame.id)).toHaveLength(1);
    expect(await vazios(c)).toBe(6);

    // O vale do crédito sai em dinheiro como qualquer vale avulso.
    const [res] = await pushOk(p, [evento(p, 'vale.utilizado', resgate(p, v.id, '9.00', '9.00'))]);
    expect(res, JSON.stringify(res)).toMatchObject({ status: 'aplicado' });
    expect((await valesDoId(v.id))[0]).toMatchObject({ saldo: '0.00', status: 'utilizado' });
  });

  it('um movimento novo apontando para um vale já gravado (de outra devolução ou avulso) é AGREGADO_DIVERGENTE, sem segunda entrada', async () => {
    const p = await novoPonto();
    const c = await casco('600ML VALE ALHEIO');
    const d = devolucaoEmVale(p, c, '6.000', '9.00');
    const [ok] = await pushOk(p, [evento(p, 'vasilhame.movimentado', d, 2)]);
    expect(ok, JSON.stringify(ok)).toMatchObject({ status: 'aplicado' });
    expect(await vazios(c)).toBe(6);

    // As mesmas linhas do vale com OUTRO id de movimento: o vale já é da primeira devolução.
    const outra = { ...d, movimentos_vasilhame: { ...d.movimentos_vasilhame, id: uuidv7() } };
    const evOutra = evento(p, 'vasilhame.movimentado', outra, 2);
    const [r] = await pushOk(p, [evOutra]);
    expect(r, JSON.stringify(r)).toMatchObject({
      status: 'rejeitado',
      erro: { codigo: 'AGREGADO_DIVERGENTE' },
    });
    expect(await devolucaoGravada(outra.movimentos_vasilhame.id)).toBeNull();
    expect(await movimentosDaDevolucao(outra.movimentos_vasilhame.id)).toEqual([]);
    expect(await vazios(c)).toBe(6);
    expect(await movimentosDoVale(d.vales[0]!.id)).toHaveLength(1);
    // O Reprocessar continua no mesmo erro.
    expect(await reprocessar(evOutra.evento_id)).toMatchObject({
      status: 'erro',
      erro_codigo: 'AGREGADO_DIVERGENTE',
    });
    expect(await vazios(c)).toBe(6);

    // O vale avulso do `vale.emitido` do mesmo terminal (a mesma forma: `vale_compra`, `manual`, sem origem) também não
    // vira crédito de cascos.
    const avulso = emissaoAvulsa(p, '7.50');
    const [emitido] = await pushOk(p, [evento(p, 'vale.emitido', avulso)]);
    expect(emitido, JSON.stringify(emitido)).toMatchObject({ status: 'aplicado' });
    const sobreAvulso = {
      movimentos_vasilhame: {
        ...d.movimentos_vasilhame,
        id: uuidv7(),
        quantidade: '5.000',
        vale_id: avulso.vales[0]!.id,
      },
      vales: avulso.vales,
      movimentos_vale: avulso.movimentos_vale,
    };
    const [r2] = await pushOk(p, [evento(p, 'vasilhame.movimentado', sobreAvulso, 2)]);
    expect(r2, JSON.stringify(r2)).toMatchObject({
      status: 'rejeitado',
      erro: { codigo: 'AGREGADO_DIVERGENTE' },
    });
    expect(await devolucaoGravada(sobreAvulso.movimentos_vasilhame.id)).toBeNull();
    expect(await vazios(c)).toBe(6);
    expect(await movimentosDoVale(avulso.vales[0]!.id)).toHaveLength(1);
  });

  it('caixa restaurado de um backup: VALE_CODIGO_DUPLICADO sem gravar nada; "Aplicar com novo código" grava um vale e uma entrada', async () => {
    const p = await novoPonto();
    const c = await casco('600ML BACKUP');
    const primeiro = emissaoAvulsa(p, '20.00');
    const [ok] = await pushOk(p, [evento(p, 'vale.emitido', primeiro)]);
    expect(ok).toMatchObject({ status: 'aplicado' });
    // O backup de antes do primeiro vale: a devolução em vale sai com o mesmo código, e o caixa resgata parte dele.
    const d = devolucaoEmVale(p, c, '4.000', '6.00', { codigo: primeiro.vales[0]!.codigo });
    const v = d.vales[0]!;
    const ev = evento(p, 'vasilhame.movimentado', d, 2);
    const resg = evento(p, 'vale.utilizado', resgate(p, v.id, '2.00', '6.00'));
    expect(await pushOk(p, [ev, resg])).toMatchObject([
      { status: 'rejeitado', erro: { codigo: 'VALE_CODIGO_DUPLICADO' } },
      { status: 'retido' },
    ]);
    // Nada gravado: nem o vale, nem a devolução, nem a entrada dos vazios.
    expect(await valesDoId(v.id)).toEqual([]);
    expect(await devolucaoGravada(d.movimentos_vasilhame.id)).toBeNull();
    expect(await movimentosDaDevolucao(d.movimentos_vasilhame.id)).toEqual([]);
    expect(await vazios(c)).toBe(0);
    // O Reprocessar comum continua no mesmo erro, ainda sem gravar.
    expect(await reprocessar(ev.evento_id)).toMatchObject({
      status: 'erro',
      erro_codigo: 'VALE_CODIGO_DUPLICADO',
    });
    expect(await vazios(c)).toBe(0);

    const linha = await statusDoEvento(ev.evento_id);
    const r = await amb.http().post(`/api/eventos-recebidos/${linha.id}/aplicar-novo-codigo`).set(bearer());
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const [novo] = await valesDoId(v.id);
    expect(novo!.codigo).not.toBe(v.codigo);
    expect(novo!.codigo.slice(0, 6)).toBe('VC0100');
    expect(r.body).toMatchObject({
      status: 'aplicado',
      codigoVale: { original: v.codigo, novo: novo!.codigo },
      dependentes: [{ eventoId: resg.evento_id, status: 'aplicado' }],
    });
    // Um vale só, com o código novo e sem a conferência do caixa; uma entrada só dos vazios.
    expect(await valesDoId(v.id)).toEqual([
      expect.objectContaining({ codigo: novo!.codigo, conferencia_hash: null, saldo: '4.00' }),
    ]);
    expect(await movimentosDoVale(v.id)).toMatchObject([
      { tipo: 'emissao', valor: '6.00' },
      { tipo: 'utilizacao' },
    ]);
    expect(await devolucaoGravada(d.movimentos_vasilhame.id)).toEqual({ destino: 'vale', vale_id: v.id });
    expect(await movimentosDaDevolucao(d.movimentos_vasilhame.id)).toHaveLength(1);
    expect(await vazios(c)).toBe(4);
    expect((await statusDoEvento(ev.evento_id)).resultado).toMatchObject({
      codigo_vale: novo!.codigo,
      codigo_vale_original: v.codigo,
    });
    const [aud] = await consultar<{ descricao: string }>(
      emp.nomeBanco,
      "select descricao from auditoria where entidade = 'movimentos_vasilhame' and registro_id = $1",
      [d.movimentos_vasilhame.id],
    );
    expect(aud!.descricao).toContain('entregue o código novo ao cliente');

    // O reenvio do evento renumerado (o caixa ainda com o código antigo) não diverge nem lança de novo.
    const [reenvio] = await pushOk(p, [evento(p, 'vasilhame.movimentado', d, 2)]);
    expect(reenvio, JSON.stringify(reenvio)).toMatchObject({
      status: 'aplicado',
      resultado: { ja_existia: true, codigo_vale: novo!.codigo },
    });
    expect(await valesDoId(v.id)).toHaveLength(1);
    expect(await movimentosDaDevolucao(d.movimentos_vasilhame.id)).toHaveLength(1);
    expect(await vazios(c)).toBe(4);
  });

  it('a v1 com o destino vale continua recusada, também no Reprocessar', async () => {
    const p = await novoPonto();
    const c = await casco('600ML V1');
    const d = devolucaoEmVale(p, c, '2.000', '3.00');
    const ev = evento(p, 'vasilhame.movimentado', d, 1);
    const [r] = await pushOk(p, [ev]);
    expect([r!.status, r!.erro?.codigo], JSON.stringify(r)).toEqual(['rejeitado', 'PAYLOAD_INVALIDO']);
    expect(await reprocessar(ev.evento_id)).toMatchObject({
      status: 'erro',
      erro_codigo: 'PAYLOAD_INVALIDO',
    });
    expect(await valesDoId(d.vales[0]!.id)).toEqual([]);
    expect(await devolucaoGravada(d.movimentos_vasilhame.id)).toBeNull();
    expect(await vazios(c)).toBe(0);
  });

  it('o vale fora do contrato: vale-troca, com origem, de outro cliente ou de outro caixa → PAYLOAD_INVALIDO', async () => {
    const p = await novoPonto();
    const c = await casco('600ML FORA');
    const cliente = await pessoa('CLIENTE DO VALE FORA DO CONTRATO');
    const deTroca = devolucaoEmVale(p, c, '1.000', '1.50');
    deTroca.vales[0] = { ...deTroca.vales[0]!, tipo: 'vale_troca', origem_tipo: 'troca' };
    const comOrigem = devolucaoEmVale(p, c, '1.000', '1.50');
    comOrigem.vales[0]!.origem_id = comOrigem.movimentos_vasilhame.id;
    const outroCliente = devolucaoEmVale(p, c, '1.000', '1.50', { pessoa: cliente });
    outroCliente.vales[0]!.pessoa_id = null;
    const outroCaixa = devolucaoEmVale(p, c, '1.000', '1.50', {
      codigo: montarCodigoVale(1, p.numero + 1, 1),
    });
    const eventos = [deTroca, comOrigem, outroCliente, outroCaixa].map((x) =>
      evento(p, 'vasilhame.movimentado', x, 2),
    );
    const res = await pushOk(p, eventos);
    expect(res.map((x) => [x.status, x.erro?.codigo])).toEqual([
      ['rejeitado', 'PAYLOAD_INVALIDO'],
      ['rejeitado', 'PAYLOAD_INVALIDO'],
      ['rejeitado', 'PAYLOAD_INVALIDO'],
      ['rejeitado', 'PAYLOAD_INVALIDO'],
    ]);
    expect(await vazios(c)).toBe(0);
    // O "Aplicar com novo código" só serve ao `VALE_CODIGO_DUPLICADO`: num evento com outro erro, 422.
    const linha = await statusDoEvento(eventos[0]!.evento_id);
    const acao = await amb
      .http()
      .post(`/api/eventos-recebidos/${linha.id}/aplicar-novo-codigo`)
      .set(bearer());
    expect(acao.status, JSON.stringify(acao.body)).toBe(422);
  });
});
