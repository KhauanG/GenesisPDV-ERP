/**
 * Vales, trocas e alertas no ERP (Fase 3, F3-B50; ERP 15.4.3, 15.4.4; D88, D214, D230, D231; README da API › decisão
 * 274), pelas rotas de verdade, com os vales e as vendas gravados pelo push do terminal ativado pelo `/sync/ativar`:
 *
 * - a listagem (o código, a situação derivada, a loja) e o detalhe com o extrato, sem o resumo da conferência;
 * - o cancelamento do vale: o saldo zerado, as reservas liberadas, a linha desce aos caixas (o pull do fluxo
 *   `pessoas`), o uso depois abre o `VALE_INVALIDO_UTILIZADO`, que aparece no Dashboard e fecha com o "Ciente"; o vale
 *   com saldo negativo não se cancela;
 * - a liberação da reserva (o motivo e a auditoria; a inativa 409);
 * - o `VALE_SALDO_NEGATIVO` no Dashboard (só `vendas.ver`, só `terminais.ver` e os dois) e o fechamento automático com
 *   o saldo de volta a zero (o cancelamento pelo ERP da venda paga com o vale);
 * - o vale na devolução do cancelamento pelo ERP (D230): sem a v3 anunciada, 422 e fora da prévia; com ela, o vale do
 *   caixa 00 com os 4 dígitos uma única vez na resposta (fora do log e da auditoria), aceito no caixa de teste com os
 *   dígitos; a venda paga em parte com vale emite só o restante; a repetição não emite outro; dois cancelamentos ao
 *   mesmo tempo não repetem o código; o cliente obrigatório acima do limite;
 * - as trocas e os alertas no detalhe da venda, o "Ciente" na venda, a página da troca e os cascos em comodato;
 * - 403 e a loja não permitida; o vale aberto pela loja do caixa que o usou (o link do alerta no Dashboard) e o alerta
 *   do vale também para a loja de emissão; a reserva em uso recusa o cancelamento; o cancelamento do caixa que chega
 *   depois do do ERP; a venda paga com vale depois cancelado (a parte do vale entra na devolução).
 */
import { createHash, generateKeyPairSync, type KeyObject } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
  ALERTA_CANCELAMENTO_DE_VENDA_COM_TROCA,
  ALERTA_TROCA_ACIMA_DO_VENDIDO,
  ALERTA_VALE_DESCONHECIDO,
  CONTRATOS_EVENTOS,
  jcs,
  montarCodigoVale,
  respostaPushSchema,
  resumirCodigoConferenciaVale,
  type Ativar,
} from '@genesis/shared';
import { uuidv7 } from 'uuidv7';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { errosConferenciaVale } from '../../src/sync/online/limites-online.js';
import { HANDLERS } from '../../src/sync/eventos.js';
import {
  consultar,
  criarAmbiente,
  criarLoja,
  criarUsuario,
  SENHA_TESTE,
  type Ambiente,
  type EmpresaTeste,
} from './ambiente.js';

const FIXTURES = new URL('../../../../packages/shared/testes/sync/', import.meta.url);
const ATIVAR = JSON.parse(readFileSync(new URL('ativar.requisicao.json', FIXTURES), 'utf8')) as Ativar;
/** Os 4 dígitos dos vales emitidos pelo caixa no teste (o resumo com o mínimo de iterações). */
const CONFERENCIA = '0427';
const MOTIVO = 'Vale perdido pelo cliente na loja';

let amb: Ambiente;
let emp: EmpresaTeste;
let loja: string;
let loja2: string;
let tokenAdmin: string;
let operador: string;
let dinheiro: string;
let produto: string;
/** O que a API escreveu no log durante a suíte (o destino do pino trocado pelo teste). */
const log: string[] = [];

type Payload = Record<string, unknown>;

const spki = (k: KeyObject) => k.export({ type: 'spki', format: 'der' }).toString('base64');
const bearer = (token = tokenAdmin) => ({ Authorization: `Bearer ${token}` });
const agora = () => new Date().toISOString();
const horasAtras = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();
/**
 * A data de daqui a `d` dias **no fuso da loja de teste** (`America/Sao_Paulo`, o padrão de `lojas.fuso_horario`), a
 * mesma conta da API (`(now() at time zone l.fuso_horario)::date + d`): pela data UTC, entre 21h e meia-noite de
 * Brasília o teste esperaria o dia seguinte.
 */
const daquiDias = (d: number) => {
  const hoje = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(new Date());
  return new Date(Date.parse(`${hoje}T00:00:00Z`) + d * 86_400_000).toISOString().slice(0, 10);
};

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
  lojaCodigo: number;
  caixa: string;
  numero: number;
  terminal: string;
  token: string;
  seq: number;
  venda: number;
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

/** Um caixa com o terminal ativado, a sessão aberta (há 5 h) e o último heartbeat em dia. */
async function novoPonto(lojaDoPonto = loja, lojaCodigo = 1): Promise<Ponto> {
  const numero = ++numeroCaixa;
  const [{ id: caixa }] = (await consultar<{ id: string }>(
    emp.nomeBanco,
    'insert into caixas (loja_id, numero, descricao) values ($1, $2, $3) returning id',
    [lojaDoPonto, numero, `Caixa ${String(numero).padStart(2, '0')}`],
  )) as [{ id: string }];
  const g = await amb
    .http()
    .post('/api/terminais/ativacoes')
    .set(bearer())
    .send({ lojaId: lojaDoPonto, caixaId: caixa, descricao: 'PC do balcão', validadeHoras: 24 });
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
    loja: lojaDoPonto,
    lojaCodigo,
    caixa,
    numero,
    terminal: r.body.terminal_id,
    token: r.body.token,
    seq: 0,
    venda: 0,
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
  await consultar(
    emp.nomeBanco,
    "update terminais set ultimo_contato_em = now(), eventos_pendentes = 0, versao_app = '0.14.1' where id = $1",
    [p.terminal],
  );
  return p;
}

const fecharSessao = (p: Ponto) =>
  consultar(emp.nomeBanco, "update sessoes_caixa set status = 'fechada', fechada_em = now() where id = $1", [
    p.sessao,
  ]);

/** Um vale de `valor` emitido pelo caixa (com o resumo dos 4 dígitos). */
async function valeEmitido(p: Ponto, valor: string): Promise<{ id: string; codigo: string }> {
  const id = uuidv7();
  const codigo = montarCodigoVale(p.lojaCodigo, p.numero, ++p.vale);
  const emitidoEm = horasAtras(2);
  const resumo = await resumirCodigoConferenciaVale(codigo, CONFERENCIA, { iteracoes: 10_000 });
  const [r] = await pushOk(p, [
    evento(p, 'vale.emitido', {
      vales: [
        {
          id,
          codigo,
          tipo: 'vale_compra',
          pessoa_id: null,
          loja_emissao_id: p.loja,
          terminal_emissao_id: p.terminal,
          valor_original: valor,
          saldo: valor,
          validade: daquiDias(90),
          status: 'ativo',
          origem_tipo: 'manual',
          origem_id: null,
          conferencia_hash: resumo,
          emitido_em: emitidoEm,
          emitido_por_id: operador,
        },
      ],
      movimentos_vale: [
        {
          id: uuidv7(),
          vale_id: id,
          tipo: 'emissao',
          valor,
          venda_id: null,
          pagamento_venda_id: null,
          troca_id: null,
          terminal_id: p.terminal,
          usuario_id: operador,
          ocorrido_em: emitidoEm,
        },
      ],
    }),
  ]);
  expect(r, JSON.stringify(r)).toMatchObject({ status: 'aplicado' });
  return { id, codigo };
}

interface PagamentoTeste {
  valor: string;
  valeId?: string;
  id?: string;
}

/** Uma venda finalizada de um item de R$ `total` com os pagamentos dados (dinheiro, ou vale com `valeId`). */
function venda(p: Ponto, total: string, pagamentos: PagamentoTeste[], finalizadaHorasAtras = 0.5) {
  const id = uuidv7();
  const numero = ++p.venda;
  const finalizada = horasAtras(finalizadaHorasAtras);
  const corpo = {
    vendas: {
      id,
      numero,
      numero_exibicao: `L0${p.lojaCodigo}-C${String(p.numero).padStart(2, '0')}-${String(numero).padStart(6, '0')}`,
      ...linhaDoPonto(p),
      sessao_caixa_id: p.sessao,
      tipo: 'pdv',
      status: 'finalizada',
      dia_operacional: '2026-12-24',
      operador_id: operador,
      cliente_id: null,
      subtotal_bruto: total,
      total,
      iniciada_em: finalizada,
      finalizada_em: finalizada,
    },
    itens_venda: [
      {
        id: uuidv7(),
        venda_id: id,
        sequencia: 1,
        produto_id: produto,
        descricao: 'PRODUTO DO TESTE',
        unidade: 'UN',
        quantidade: '1.000',
        preco_tabela: `${total}00`,
        preco_unitario: `${total}00`,
        valor_bruto: total,
        valor_liquido: total,
        incluido_em: finalizada,
        componentes_estoque: [],
      },
    ],
    pagamentos_venda: pagamentos.map((pg, n) => ({
      id: pg.id ?? uuidv7(),
      venda_id: id,
      sequencia: n + 1,
      forma_pagamento_id: dinheiro,
      valor: pg.valor,
      lanca_quitada: true,
      ...(pg.valeId
        ? { descricao_forma: 'Vale', meio_pagamento_fiscal: '99', tipo_forma: 'vale', vale_id: pg.valeId }
        : { descricao_forma: 'Dinheiro', meio_pagamento_fiscal: '01', tipo_forma: 'dinheiro' }),
    })),
    vasilhames: [],
  };
  return { id, numero, corpo };
}

/** A venda gravada pelo push (v3 quando paga com vale; a v1 em dinheiro, como o caixa instalado). */
async function vendaGravada(
  p: Ponto,
  total: string,
  pagamentos: PagamentoTeste[] = [{ valor: total }],
  finalizadaHorasAtras = 0.5,
) {
  const v = venda(p, total, pagamentos, finalizadaHorasAtras);
  const comVale = pagamentos.some((pg) => pg.valeId);
  const [r] = await pushOk(p, [evento(p, 'venda.finalizada', v.corpo, comVale ? 3 : 1)]);
  expect(r, JSON.stringify(r)).toMatchObject({ status: 'aplicado' });
  return v;
}

function reservar(p: Ponto, valeId: string, valor: string, conferencia: string | null = CONFERENCIA) {
  return amb
    .http()
    .post(`/sync/consultas/vales/${valeId}/reservar`)
    .set(cabecalhos(p.token))
    .send({ venda_id: uuidv7(), pagamento_venda_id: uuidv7(), valor, conferencia });
}

const valeGravado = async (id: string) =>
  (
    await consultar<{
      codigo: string;
      status: string;
      saldo: string;
      versao: string;
      cancelado_em: Date | null;
      motivo_cancelamento: string | null;
      origem_tipo: string;
      origem_id: string | null;
      terminal_emissao_id: string | null;
      pessoa_id: string | null;
      tem_resumo: boolean;
      validade: string;
    }>(
      emp.nomeBanco,
      `select codigo, status, saldo::text, versao::text, cancelado_em, motivo_cancelamento, origem_tipo, origem_id,
              terminal_emissao_id, pessoa_id, conferencia_hash is not null as tem_resumo, validade::text
         from vales where id = $1`,
      [id],
    )
  )[0]!;

const movimentos = (valeId: string) =>
  consultar<{ tipo: string; valor: string }>(
    emp.nomeBanco,
    'select tipo, valor::text from movimentos_vale where vale_id = $1 order by ocorrido_em, id',
    [valeId],
  );

const auditorias = (entidade: string, registroId: string) =>
  consultar<{ acao: string; descricao: string; antes: Payload | null; depois: Payload | null }>(
    emp.nomeBanco,
    `select acao, descricao, antes, depois from auditoria
      where entidade = $1 and registro_id = $2 order by ocorrido_em, id`,
    [entidade, registroId],
  );

const alertasAbertos = (tipo: string, registroId: string) =>
  consultar<{ id: string }>(
    emp.nomeBanco,
    'select id from alertas where tipo = $1 and registro_id = $2 and resolvido_em is null and excluido_em is null',
    [tipo, registroId],
  );

const semResumo = (corpo: unknown) => {
  const texto = JSON.stringify(corpo);
  expect(texto).not.toMatch(/pbkdf2|conferencia_?hash|conferenciaHash/i);
};

/**
 * Os 4 dígitos como um valor solto no texto (entre aspas, espaços ou no fim de uma frase), nunca colados a letra,
 * algarismo, hífen, dois-pontos, barra ou ponto: assim um grupo de UUID, uma data (`2027-03-26`, `26/12/2026`), uma
 * hora, o `"pid":1234` do pino ou um decimal que por acaso tenham os mesmos algarismos não contam (os dígitos são
 * sorteados a cada rodada). Junto com `semCampoConferencia`, que procura o campo com o valor.
 */
const digitosSoltos = (digitos: string) => new RegExp(`(?<![\\w.:/-])${digitos}(?![\\w:/-]|\\.\\d)`);

/** Nenhum campo de conferência com um valor de 4 algarismos (`"conferencia":"1234"`, `conferencia=1234`). */
const semCampoConferencia = (texto: string) => expect(texto).not.toMatch(/conferencia\W{1,4}\d{4}(?!\d)/i);

/** Liga a v3 do `venda.finalizada` no anúncio durante `fn` (a R4, F3-B53): o vale do ERP só vale com ela (D230). */
async function comV3Anunciada<T>(fn: () => Promise<T>): Promise<T> {
  const v3 = HANDLERS['venda.finalizada']![3] as { anunciada?: boolean };
  const antes = v3.anunciada;
  v3.anunciada = true;
  try {
    return await fn();
  } finally {
    v3.anunciada = antes;
  }
}

/** Um perfil só com as permissões dadas e um usuário dele (com as lojas dadas, ou todas). */
let perfis = 0;
async function usuarioCom(permissoes: string[], lojas?: string[]): Promise<string> {
  const n = ++perfis;
  const chave = `teste_vales_${n}`;
  const [perfil] = await consultar<{ id: string }>(
    emp.nomeBanco,
    'insert into perfis (nome, descricao, chave_sistema) values ($1, $2, $3) returning id',
    [`Perfil vales ${n}`, 'teste', chave],
  );
  for (const permissao of permissoes)
    await consultar(emp.nomeBanco, 'insert into perfis_permissoes (perfil_id, permissao) values ($1, $2)', [
      perfil!.id,
      permissao,
    ]);
  const login = `usuvales${n}`;
  await criarUsuario(emp.nomeBanco, { login, perfil: chave, lojas: lojas ?? [loja, loja2] });
  return amb.entrar(emp.codigo, login, SENHA_TESTE);
}

const cancelarVale = (id: string, corpo: Payload = { motivo: MOTIVO }, token = tokenAdmin) =>
  amb.http().post(`/api/vales/${id}/cancelar`).set(bearer(token)).send(corpo);
const cancelarVenda = (id: string, corpo: Payload, token = tokenAdmin) =>
  amb
    .http()
    .post(`/api/vendas/${id}/cancelar`)
    .set(bearer(token))
    .send({ motivo: 'Venda registrada com erro no caixa', confirmarAvisos: true, ...corpo });
const dashboard = (token = tokenAdmin) => amb.http().get('/api/dashboard').set(bearer(token));

beforeAll(async () => {
  amb = await criarAmbiente({
    env: { LOG_NIVEL: 'info', LOG_LEGIVEL: 'false', DASHBOARD_CACHE_MS: '0' },
    destinoLog: { write: (linha: string) => void log.push(linha) },
  });
  emp = await amb.criarEmpresa();
  await consultar(amb.bancoControle, 'update empresas set limite_terminais = 60 where codigo = $1', [
    emp.codigo,
  ]);
  loja = await criarLoja(emp.nomeBanco, 1, 'Loja 1 - Centro');
  loja2 = await criarLoja(emp.nomeBanco, 2, 'Loja 2 - Bairro');
  for (const l of [loja, loja2]) {
    // O caixa 00 da loja (o dos vales do ERP; a loja criada pelo ERP já nasce com ele).
    await consultar(
      emp.nomeBanco,
      `insert into caixas (loja_id, numero, descricao, sistema)
       select $1, 0, 'ERP', true where not exists (select 1 from caixas where loja_id = $1 and numero = 0)`,
      [l],
    );
  }
  tokenAdmin = await amb.entrar(emp.codigo, 'admin', emp.senha);
  [{ id: operador }] = (await consultar<{ id: string }>(
    emp.nomeBanco,
    "select id from usuarios where login = 'admin'",
  )) as [{ id: string }];
  [{ id: dinheiro }] = (await consultar<{ id: string }>(
    emp.nomeBanco,
    "select id from formas_pagamento where tipo_forma = 'dinheiro' and excluido_em is null order by ordem limit 1",
  )) as [{ id: string }];
  const unidades = (await amb.http().get('/api/referencias/unidades').set(bearer())).body as Array<{
    id: string;
    sigla: string;
  }>;
  const r = await amb
    .http()
    .post('/api/produtos')
    .set(bearer())
    .send({
      unidadeId: unidades.find((u) => u.sigla === 'UN')!.id,
      precoVenda: '10',
      precoCusto: '2',
      nome: 'TESTE',
    });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  produto = r.body.id as string;
}, 120_000);

afterAll(async () => {
  await amb?.fechar();
});

describe('Vendas › Vales: listagem e detalhe (F3-B50; D88, D214)', () => {
  it('acha o vale pelo código inteiro e por um pedaço, filtra pela situação e pela loja; o detalhe traz o extrato sem o resumo', async () => {
    const p = await novoPonto();
    const a = await valeEmitido(p, '20.00');
    const b = await valeEmitido(p, '7.50');
    // O vale b usado inteiro (v3): a situação vira "utilizado".
    await vendaGravada(p, '7.50', [{ valor: '7.50', valeId: b.id }]);

    const porCodigo = await amb.http().get(`/api/vales?codigo=${a.codigo.toLowerCase()}`).set(bearer());
    expect(porCodigo.status, JSON.stringify(porCodigo.body)).toBe(200);
    expect(porCodigo.body.itens).toHaveLength(1);
    expect(porCodigo.body.itens[0]).toMatchObject({
      id: a.id,
      codigo: a.codigo,
      situacao: 'ativo',
      saldo: '20.00',
      numeroCaixa: p.numero,
      lojaCodigo: 1,
    });
    semResumo(porCodigo.body);
    const pedaco = await amb
      .http()
      .get(`/api/vales?codigo=${a.codigo.slice(4, 10)}`)
      .set(bearer());
    expect(pedaco.body.itens.map((v: { id: string }) => v.id)).toEqual(expect.arrayContaining([a.id, b.id]));
    const utilizados = await amb
      .http()
      .get(`/api/vales?situacao=utilizado&lojaId=${loja}&tamanho=50`)
      .set(bearer());
    expect(utilizados.body.itens.map((v: { id: string }) => v.id)).toContain(b.id);
    expect(utilizados.body.itens.map((v: { id: string }) => v.id)).not.toContain(a.id);
    const daLoja2 = await amb.http().get(`/api/vales?lojaId=${loja2}`).set(bearer());
    expect(daLoja2.body.itens.map((v: { id: string }) => v.id)).not.toContain(a.id);

    // Vencido com saldo (D88): continua com o saldo, a situação é "vencido".
    await consultar(emp.nomeBanco, 'update vales set validade = current_date - 3 where id = $1', [a.id]);
    const vencidos = await amb.http().get(`/api/vales?situacao=vencido&codigo=${a.codigo}`).set(bearer());
    expect(vencidos.body.itens[0]).toMatchObject({ id: a.id, situacao: 'vencido', saldo: '20.00' });
    expect(vencidos.body.totais).toEqual({ quantidade: 1, saldoEmAberto: '20.00' });
    await consultar(emp.nomeBanco, 'update vales set validade = current_date + 90 where id = $1', [a.id]);

    const d = await amb.http().get(`/api/vales/${b.id}`).set(bearer());
    expect(d.status, JSON.stringify(d.body)).toBe(200);
    semResumo(d.body);
    expect(d.body).toMatchObject({
      id: b.id,
      comConferencia: true,
      situacao: 'utilizado',
      saldo: '0.00',
      reservado: '0.00',
      terminalEmissaoId: p.terminal,
      movimentos: [
        { tipo: 'emissao', valor: '7.50', saldoApos: '7.50' },
        { tipo: 'utilizacao', valor: '-7.50', saldoApos: '0.00', numeroCaixa: p.numero },
      ],
      reservas: [],
      alertas: [],
    });
    expect(d.body.movimentos[1].vendaNumero).toMatch(/^L01-C/);
    expect((await amb.http().get(`/api/vales/${uuidv7()}`).set(bearer())).status).toBe(404);
  });

  it('sem vendas.ver é 403; com a loja 2 só, o vale da loja 1 não existe (404) e o filtro pela loja 1 é 403', async () => {
    const p = await novoPonto();
    const v = await valeEmitido(p, '5.00');
    const semVer = await usuarioCom(['dashboard.ver']);
    expect((await amb.http().get('/api/vales').set(bearer(semVer))).status).toBe(403);
    expect((await amb.http().get(`/api/vales/${v.id}`).set(bearer(semVer))).status).toBe(403);
    const daLoja2 = await usuarioCom(['vendas.ver', 'vendas.cancelar'], [loja2]);
    expect((await amb.http().get(`/api/vales/${v.id}`).set(bearer(daLoja2))).status).toBe(404);
    expect((await amb.http().get(`/api/vales?lojaId=${loja}`).set(bearer(daLoja2))).status).toBe(403);
    const lista = await amb.http().get('/api/vales?tamanho=50').set(bearer(daLoja2));
    expect(lista.body.itens.map((x: { id: string }) => x.id)).not.toContain(v.id);
    expect((await cancelarVale(v.id, { motivo: MOTIVO }, daLoja2)).status).toBe(403);
    // Só ver: não cancela.
    const soVer = await usuarioCom(['vendas.ver']);
    expect((await cancelarVale(v.id, { motivo: MOTIVO }, soVer)).status).toBe(403);
    expect((await valeGravado(v.id)).status).toBe('ativo');
  });
});

describe('cancelar e liberar a reserva do vale (F3-B50; ERP 15.4.4)', () => {
  it('cancela: o saldo zera, a reserva é liberada, a linha desce ao caixa; o uso depois abre o VALE_INVALIDO_UTILIZADO, no Dashboard, até o "Ciente"', async () => {
    const p = await novoPonto();
    const v = await valeEmitido(p, '12.00');
    errosConferenciaVale.limpar();
    expect((await reservar(p, v.id, '5.00')).status).toBe(201);
    const versaoAntes = Number((await valeGravado(v.id)).versao);

    expect((await cancelarVale(v.id, { motivo: 'curto' })).status).toBe(422);
    const r = await cancelarVale(v.id);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    semResumo(r.body);
    expect(r.body).toMatchObject({
      situacao: 'cancelado',
      saldo: '0.00',
      motivoCancelamento: MOTIVO,
      reservado: '0.00',
    });
    expect(r.body.reservas[0]).toMatchObject({ status: 'liberada', valor: '5.00' });
    const gravado = await valeGravado(v.id);
    expect(gravado).toMatchObject({ status: 'cancelado', saldo: '0.00', motivo_cancelamento: MOTIVO });
    expect(Number(gravado.versao)).toBeGreaterThan(versaoAntes);
    expect(await movimentos(v.id)).toEqual([
      { tipo: 'emissao', valor: '12.00' },
      { tipo: 'cancelamento', valor: '-12.00' },
    ]);
    const aud = (await auditorias('vales', v.id)).find((a) => a.acao === 'cancelar');
    expect(aud).toMatchObject({ antes: { status: 'ativo', saldo: '12.00' } });
    expect(aud!.depois).toMatchObject({ status: 'cancelado', reservas_liberadas: [{ valor: '5.00' }] });

    // O vale cancelado desce aos caixas (fluxo `pessoas`, janela da D90).
    const pull = await amb.http().get('/sync/pull?fluxo=pessoas&desde=0&limite=500').set(cabecalhos(p.token));
    expect(pull.status, JSON.stringify(pull.body)).toBe(200);
    const desceu = (pull.body.alteracoes as Array<{ tabela: string; linha: Payload }>).find(
      (a) => a.tabela === 'vales' && a.linha.id === v.id,
    );
    expect(desceu?.linha).toMatchObject({ status: 'cancelado', saldo: '0.00' });
    // Já cancelado: 409.
    expect((await cancelarVale(v.id)).status).toBe(409);

    // Um caixa sem internet usa o vale depois do cancelamento: o alerta crítico, com o link ao vale no Dashboard.
    await vendaGravada(p, '3.00', [{ valor: '3.00', valeId: v.id }], 0);
    const [alerta] = await alertasAbertos('VALE_INVALIDO_UTILIZADO', v.id);
    expect(alerta).toBeDefined();
    const painel = await dashboard();
    expect(painel.body.alertasCriticos.recentes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: alerta!.id, valeId: v.id, vendaId: null, terminalId: null }),
      ]),
    );
    const detalhe = await amb.http().get(`/api/vales/${v.id}`).set(bearer());
    // O cancelado vence o saldo negativo na situação (a ordem do `situacaoValeSql`).
    expect(detalhe.body).toMatchObject({ situacao: 'cancelado', saldo: '-3.00' });
    // O uso do cancelado também deixa o saldo negativo (a utilização entra mesmo assim, D89): os dois alertas no vale.
    expect(detalhe.body.alertas).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: alerta!.id, tipo: 'VALE_INVALIDO_UTILIZADO', resolvidoEm: null }),
        expect.objectContaining({ tipo: 'VALE_SALDO_NEGATIVO', resolvidoEm: null }),
      ]),
    );
    // "Ciente" com vendas.cancelar: fecha, audita `conferir` e sai do painel.
    const soVer = await usuarioCom(['vendas.ver']);
    expect(
      (
        await amb
          .http()
          .post(`/api/vales/alertas/${alerta!.id}/ciente`)
          .set(bearer(soVer))
          .send({ resolucao: 'Conferido com o operador' })
      ).status,
    ).toBe(403);
    const ciente = await amb
      .http()
      .post(`/api/vales/alertas/${alerta!.id}/ciente`)
      .set(bearer())
      .send({ resolucao: 'Conferido com o operador' });
    expect(ciente.status, JSON.stringify(ciente.body)).toBe(204);
    expect(await alertasAbertos('VALE_INVALIDO_UTILIZADO', v.id)).toHaveLength(0);
    expect((await auditorias('vales', v.id)).map((x) => x.acao)).toContain('conferir');
    expect(
      ((await dashboard()).body.alertasCriticos.recentes as Array<{ id: string }>).map((a) => a.id),
    ).not.toContain(alerta!.id);
  });

  it('libera a reserva ativa com o motivo e a auditoria; a inativa é 409, a de outro vale 404', async () => {
    const p = await novoPonto();
    const v = await valeEmitido(p, '10.00');
    errosConferenciaVale.limpar();
    expect((await reservar(p, v.id, '6.00')).status).toBe(201);
    const d = await amb.http().get(`/api/vales/${v.id}`).set(bearer());
    expect(d.body.reservado).toBe('6.00');
    const reserva = d.body.reservas[0] as { id: string; status: string };
    expect(reserva.status).toBe('ativa');
    const liberar = (corpo: Payload, token = tokenAdmin) =>
      amb.http().post(`/api/vales/${v.id}/liberar-reserva`).set(bearer(token)).send(corpo);
    expect((await liberar({ reservaId: reserva.id, motivo: 'curto' })).status).toBe(422);
    expect(
      (await liberar({ reservaId: uuidv7(), motivo: 'O caixa travou com o vale reservado' })).status,
    ).toBe(404);
    const soVer = await usuarioCom(['vendas.ver']);
    expect(
      (await liberar({ reservaId: reserva.id, motivo: 'O caixa travou com o vale reservado' }, soVer)).status,
    ).toBe(403);
    const r = await liberar({ reservaId: reserva.id, motivo: 'O caixa travou com o vale reservado' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ reservado: '0.00', saldo: '10.00', situacao: 'ativo' });
    expect(r.body.reservas[0]).toMatchObject({ id: reserva.id, status: 'liberada' });
    const aud = (await auditorias('vales', v.id)).find((a) => a.acao === 'liberacao');
    expect(aud).toBeDefined();
    expect(aud!.depois).toMatchObject({
      reserva_id: reserva.id,
      valor: '6.00',
      terminal_id: p.terminal,
      motivo: 'O caixa travou com o vale reservado',
    });
    expect(
      (await liberar({ reservaId: reserva.id, motivo: 'O caixa travou com o vale reservado' })).status,
    ).toBe(409);
  });
});

describe('cancelamento do vale: as lojas, a reserva em uso e o cancelamento do caixa (F3-B50; README › 274)', () => {
  it('o vale da loja 1 cancelado e usado num caixa da loja 2: o restrito à loja 2 vê o alerta, abre o vale e dá o "Ciente"; o restrito à loja 1 também vê o alerta', async () => {
    const p1 = await novoPonto();
    const v = await valeEmitido(p1, '9.00');
    expect((await cancelarVale(v.id)).status).toBe(200);
    // Um caixa da loja 2, sem internet, usa o vale cancelado (o vale vale em qualquer loja).
    const p2 = await novoPonto(loja2, 2);
    await vendaGravada(p2, '4.00', [{ valor: '4.00', valeId: v.id }], 0);
    const [alerta] = await consultar<{ id: string; loja_id: string }>(
      emp.nomeBanco,
      `select id, loja_id from alertas where tipo = 'VALE_INVALIDO_UTILIZADO' and registro_id = $1
          and resolvido_em is null`,
      [v.id],
    );
    expect(alerta).toMatchObject({ loja_id: loja2 });

    const daLoja2 = await usuarioCom(['dashboard.ver', 'vendas.ver', 'vendas.cancelar'], [loja2]);
    const daLoja1 = await usuarioCom(['dashboard.ver', 'vendas.ver'], [loja]);
    const recentes = async (token: string) =>
      ((await dashboard(token)).body.alertasCriticos.recentes as Array<{ id: string; valeId: string }>).map(
        (a) => a.id,
      );
    expect(await recentes(daLoja2)).toContain(alerta!.id);
    // A loja de emissão também vê o alerta do vale dela no painel (o filtro pela loja do vale).
    expect(await recentes(daLoja1)).toContain(alerta!.id);
    const painelLoja1 = await amb.http().get(`/api/dashboard?lojaId=${loja}`).set(bearer());
    expect((painelLoja1.body.alertasCriticos.recentes as Array<{ id: string }>).map((a) => a.id)).toContain(
      alerta!.id,
    );

    // O link do painel abre o vale para a loja 2 (a do alerta e do caixa que usou), só para ver e dar o "Ciente".
    const d = await amb.http().get(`/api/vales/${v.id}`).set(bearer(daLoja2));
    expect(d.status, JSON.stringify(d.body)).toBe(200);
    expect(d.body).toMatchObject({ lojaEmissaoPermitida: false, situacao: 'cancelado' });
    expect(d.body.alertas).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: alerta!.id, resolvidoEm: null })]),
    );
    expect((await amb.http().get(`/api/vales/${v.id}`).set(bearer(daLoja1))).body).toMatchObject({
      lojaEmissaoPermitida: true,
    });
    // A listagem continua pela loja de emissão; cancelar e liberar reserva também.
    const lista = await amb.http().get('/api/vales?tamanho=50').set(bearer(daLoja2));
    expect(lista.body.itens.map((x: { id: string }) => x.id)).not.toContain(v.id);
    expect((await cancelarVale(v.id, { motivo: MOTIVO }, daLoja2)).status).toBe(403);
    const ciente = await amb
      .http()
      .post(`/api/vales/alertas/${alerta!.id}/ciente`)
      .set(bearer(daLoja2))
      .send({ resolucao: 'Conferido com o operador da loja 2' });
    expect(ciente.status, JSON.stringify(ciente.body)).toBe(204);
    expect(await recentes(daLoja2)).not.toContain(alerta!.id);
    // Quem não tem nenhuma das lojas não abre o vale.
    const loja3 = await criarLoja(emp.nomeBanco, 3, 'Loja 3 - Norte');
    const daLoja3 = await usuarioCom(['vendas.ver'], [loja3]);
    expect((await amb.http().get(`/api/vales/${v.id}`).set(bearer(daLoja3))).status).toBe(404);
  });

  it('com a reserva em uso (o caixa já gravou o pagamento): 409 reserva_em_uso; a venda chega, consome a reserva, e o cancelamento só do resto não deixa saldo negativo', async () => {
    const p = await novoPonto();
    const v = await valeEmitido(p, '50.00');
    errosConferenciaVale.limpar();
    const pagamento = uuidv7();
    const reserva = await amb
      .http()
      .post(`/sync/consultas/vales/${v.id}/reservar`)
      .set(cabecalhos(p.token))
      .send({ venda_id: uuidv7(), pagamento_venda_id: pagamento, valor: '30.00', conferencia: CONFERENCIA });
    expect(reserva.status, JSON.stringify(reserva.body)).toBe(201);
    const uso = await amb
      .http()
      .put(`/sync/consultas/vales/${v.id}/reservas/${pagamento}/em-uso`)
      .set(cabecalhos(p.token));
    expect(uso.status, JSON.stringify(uso.body)).toBe(200);

    const recusa = await cancelarVale(v.id);
    expect(recusa.status, JSON.stringify(recusa.body)).toBe(409);
    expect(recusa.body).toMatchObject({ detalhes: { codigo: 'reserva_em_uso', valor_em_uso: '30.00' } });
    expect(recusa.body.mensagem).toMatch(
      new RegExp(`caixa ${String(p.numero).padStart(2, '0')}.*R\\$ 30,00`),
    );
    // Nada mudou: o vale ativo com o saldo e a reserva em uso.
    expect(await valeGravado(v.id)).toMatchObject({ status: 'ativo', saldo: '50.00' });
    expect(await movimentos(v.id)).toEqual([{ tipo: 'emissao', valor: '50.00' }]);
    const [r] = await consultar<{ status: string }>(
      emp.nomeBanco,
      'select status from reservas_vale where pagamento_venda_id = $1',
      [pagamento],
    );
    expect(r!.status).toBe('ativa');

    // A venda do caixa chega (a reserva é consumida) e o cancelamento passa: −20,00, o saldo livre, sem alerta.
    await vendaGravada(p, '30.00', [{ valor: '30.00', valeId: v.id, id: pagamento }]);
    const c = await cancelarVale(v.id);
    expect(c.status, JSON.stringify(c.body)).toBe(200);
    expect(await movimentos(v.id)).toEqual([
      { tipo: 'emissao', valor: '50.00' },
      { tipo: 'utilizacao', valor: '-30.00' },
      { tipo: 'cancelamento', valor: '-20.00' },
    ]);
    expect(await valeGravado(v.id)).toMatchObject({ status: 'cancelado', saldo: '0.00' });
    expect(await alertasAbertos('VALE_SALDO_NEGATIVO', v.id)).toHaveLength(0);
  });

  it('o avulso cancelado no ERP e depois no caixa emissor (offline): o vale.cancelado do caixa fica como já existente, sem movimento e com a auditoria; outro terminal continua ESCOPO_INVALIDO', async () => {
    const p = await novoPonto();
    const v = await valeEmitido(p, '30.00');
    expect((await cancelarVale(v.id)).status).toBe(200);
    const em = horasAtras(0.2);
    const payload = {
      vales: {
        id: v.id,
        status: 'cancelado',
        cancelado_em: em,
        cancelado_por_id: operador,
        motivo_cancelamento: 'Cliente desistiu do vale no caixa',
      },
      movimentos_vale: [
        {
          id: uuidv7(),
          vale_id: v.id,
          tipo: 'cancelamento',
          valor: '-30.00',
          venda_id: null,
          pagamento_venda_id: null,
          troca_id: null,
          terminal_id: p.terminal,
          usuario_id: operador,
          ocorrido_em: em,
        },
      ],
      saldo_local_antes: '30.00',
    };
    const [r] = await pushOk(p, [evento(p, 'vale.cancelado', payload)]);
    expect(r, JSON.stringify(r)).toMatchObject({
      status: 'aplicado',
      resultado: { vale_id: v.id, ja_existia: true, cancelado_no_erp: true, saldo: '0.00' },
    });
    expect(await movimentos(v.id)).toEqual([
      { tipo: 'emissao', valor: '30.00' },
      { tipo: 'cancelamento', valor: '-30.00' },
    ]);
    expect(await valeGravado(v.id)).toMatchObject({
      status: 'cancelado',
      saldo: '0.00',
      motivo_cancelamento: MOTIVO,
    });
    const auds = await auditorias('vales', v.id);
    // A auditoria do caixa fica na hora do caixa (antes da do ERP, que chegou primeiro à nuvem).
    const cancelamentos = auds.filter((a) => a.acao === 'cancelar').map((a) => a.descricao);
    expect(cancelamentos).toHaveLength(2);
    expect(cancelamentos).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/cancelado no ERP com saldo de R\$ 30,00/),
        expect.stringMatching(
          /cancelado no caixa \d{2} depois de já cancelado no ERP \(sem novo movimento\)/,
        ),
      ]),
    );
    // O vale cancelado pelo próprio caixa com outro cancelamento depois continua divergente (não é o ERP).
    const q = await novoPonto();
    const w = await valeEmitido(q, '5.00');
    const cancelarNoCaixa = (motivo: string) => ({
      ...payload,
      vales: { ...payload.vales, id: w.id, motivo_cancelamento: motivo },
      movimentos_vale: [
        {
          ...payload.movimentos_vale[0]!,
          id: uuidv7(),
          vale_id: w.id,
          valor: '-5.00',
          terminal_id: q.terminal,
        },
      ],
      saldo_local_antes: '5.00',
    });
    const [primeiro] = await pushOk(q, [
      evento(q, 'vale.cancelado', cancelarNoCaixa('Emitido com o valor errado')),
    ]);
    expect(primeiro).toMatchObject({ status: 'aplicado' });
    const [segundo] = await pushOk(q, [
      evento(q, 'vale.cancelado', cancelarNoCaixa('Outro motivo qualquer')),
    ]);
    expect(segundo).toMatchObject({ status: 'rejeitado', erro: { codigo: 'AGREGADO_DIVERGENTE' } });
  });

  it('a venda paga com um vale que depois foi cancelado no ERP: a parte do vale não volta a ele, entra na devolução e na auditoria', async () => {
    const p = await novoPonto();
    const v = await valeEmitido(p, '50.00');
    const venda1 = await vendaGravada(p, '60.00', [{ valor: '50.00', valeId: v.id }, { valor: '10.00' }]);
    expect((await valeGravado(v.id)).saldo).toBe('0.00');
    // O vale zerado se cancela (só o status muda).
    expect((await cancelarVale(v.id)).status).toBe(200);
    await fecharSessao(p);
    const pr = await amb.http().get(`/api/vendas/${venda1.id}/cancelamento`).set(bearer());
    expect(pr.status, JSON.stringify(pr.body)).toBe(200);
    expect(pr.body).toMatchObject({
      valorVoltaAoVale: '0.00',
      valorValeCancelado: '50.00',
      valorADevolver: '60.00',
      exigeFormaDevolucao: true,
    });
    const c = await cancelarVenda(venda1.id, { formaDevolucao: 'dinheiro_cofre' });
    expect(c.status, JSON.stringify(c.body)).toBe(200);
    // Nenhum estorno no vale cancelado: o saldo fica em zero.
    expect(await movimentos(v.id)).toEqual([
      { tipo: 'emissao', valor: '50.00' },
      { tipo: 'utilizacao', valor: '-50.00' },
    ]);
    expect(await valeGravado(v.id)).toMatchObject({ status: 'cancelado', saldo: '0.00' });
    const aud = (await auditorias('vendas', venda1.id)).find((a) => a.acao === 'cancelar');
    expect(aud!.depois).toMatchObject({
      valor_volta_ao_vale: '0.00',
      valor_vale_cancelado: '50.00',
      valor_a_devolver: '60.00',
      pendente_fase_4: { forma_devolucao: 'dinheiro_cofre', valor: '60.00' },
    });
    expect(aud!.descricao).toMatch(/R\$ 50,00 pagos com vale já cancelado entram na devolução/);
  });
});

describe('VALE_SALDO_NEGATIVO no Dashboard (F3-B50; D40, D231)', () => {
  it('aparece para vendas.ver (e não só para terminais.ver), a situação saldo_negativo, não deixa cancelar o vale e fecha sozinho com o saldo exatamente em zero', async () => {
    const p = await novoPonto();
    const v = await valeEmitido(p, '10.00');
    // Dois caixas sem internet usam o vale acima do que valia (D89): 2,00 e 10,00 de um vale de 10,00.
    const v1 = await vendaGravada(p, '2.00', [{ valor: '2.00', valeId: v.id }]);
    await vendaGravada(p, '10.00', [{ valor: '10.00', valeId: v.id }]);
    expect((await valeGravado(v.id)).saldo).toBe('-2.00');
    const [alerta] = await alertasAbertos('VALE_SALDO_NEGATIVO', v.id);
    expect(alerta).toBeDefined();

    // A situação derivada da API (`situacaoValeSql`, a única conta dela): no filtro e no detalhe.
    const negativos = await amb
      .http()
      .get(`/api/vales?situacao=saldo_negativo&codigo=${v.codigo}`)
      .set(bearer());
    expect(negativos.body.itens).toEqual([expect.objectContaining({ id: v.id, situacao: 'saldo_negativo' })]);
    expect(negativos.body.totais).toEqual({ quantidade: 1, saldoEmAberto: '0.00' });
    const ativos = await amb.http().get(`/api/vales?situacao=ativo&codigo=${v.codigo}`).set(bearer());
    expect(ativos.body.itens).toEqual([]);
    expect((await amb.http().get(`/api/vales/${v.id}`).set(bearer())).body).toMatchObject({
      situacao: 'saldo_negativo',
      saldo: '-2.00',
    });

    const soVendas = await usuarioCom(['dashboard.ver', 'vendas.ver']);
    const soTerminais = await usuarioCom(['dashboard.ver', 'terminais.ver']);
    const osDois = await usuarioCom(['dashboard.ver', 'vendas.ver', 'terminais.ver']);
    const nenhum = await usuarioCom(['dashboard.ver']);
    const ids = (corpo: { alertasCriticos: { recentes: Array<{ id: string }> } | null }) =>
      corpo.alertasCriticos?.recentes.map((a) => a.id) ?? null;
    const comVendas = await dashboard(soVendas);
    expect(comVendas.status, JSON.stringify(comVendas.body)).toBe(200);
    expect(ids(comVendas.body)).toContain(alerta!.id);
    expect(
      comVendas.body.alertasCriticos.recentes.find((a: { id: string }) => a.id === alerta!.id),
    ).toMatchObject({ tipo: 'VALE_SALDO_NEGATIVO', valeId: v.id });
    expect(comVendas.body.alertasCriticos.porTipo).toEqual(
      expect.arrayContaining([expect.objectContaining({ tipo: 'VALE_SALDO_NEGATIVO' })]),
    );
    const comTerminais = await dashboard(soTerminais);
    expect(ids(comTerminais.body)).not.toContain(alerta!.id);
    expect(ids((await dashboard(osDois)).body)).toContain(alerta!.id);
    expect((await dashboard(nenhum)).body.alertasCriticos).toBeNull();

    // O vale com saldo negativo não se cancela (o alerta se resolve com o "Ciente").
    const recusa = await cancelarVale(v.id);
    expect(recusa.status, JSON.stringify(recusa.body)).toBe(422);
    expect(recusa.body).toMatchObject({ detalhes: { codigo: 'saldo_negativo' } });

    // A venda de 2,00 cancelada pelo ERP: os R$ 2,00 voltam ao vale (D215), o saldo vai exatamente a 0,00 (a fronteira
    // do `saldo < 0`) e o alerta fecha; a situação passa a "utilizado".
    await fecharSessao(p);
    const c = await cancelarVenda(v1.id, {});
    expect(c.status, JSON.stringify(c.body)).toBe(200);
    expect((await valeGravado(v.id)).saldo).toBe('0.00');
    expect(await alertasAbertos('VALE_SALDO_NEGATIVO', v.id)).toHaveLength(0);
    expect((await amb.http().get(`/api/vales/${v.id}`).set(bearer())).body).toMatchObject({
      situacao: 'utilizado',
      saldo: '0.00',
    });
    const [{ resolucao }] = (await consultar<{ resolucao: string }>(
      emp.nomeBanco,
      'select resolucao from alertas where id = $1',
      [alerta!.id],
    )) as [{ resolucao: string }];
    expect(resolucao).toMatch(/voltou a zero ou mais/);
    expect(ids((await dashboard(soVendas)).body)).not.toContain(alerta!.id);
  });
});

describe('o vale na devolução do cancelamento pelo ERP (F3-B50; D230)', () => {
  it('sem a v3 anunciada: fora da prévia e 422 na gravação (nenhuma opção nova utilizável antes da hora)', async () => {
    const p = await novoPonto();
    const v = await vendaGravada(p, '10.00');
    await fecharSessao(p);
    const pr = await amb.http().get(`/api/vendas/${v.id}/cancelamento`).set(bearer());
    expect(pr.body).toMatchObject({
      exigeFormaDevolucao: true,
      formasDevolucao: ['dinheiro_cofre', 'estorno_cartao', 'estorno_pix'],
      vale: null,
    });
    const r = await cancelarVenda(v.id, { formaDevolucao: 'vale' });
    expect(r.status, JSON.stringify(r.body)).toBe(422);
    expect(r.body.campos).toHaveProperty('formaDevolucao');
    const [{ n }] = (await consultar<{ n: number }>(
      emp.nomeBanco,
      'select count(*)::int as n from vales where origem_id = $1',
      [v.id],
    )) as [{ n: number }];
    expect(n).toBe(0);
  });

  it('com a v3: o vale do caixa 00 com os 4 dígitos só na resposta; aceito no caixa com os dígitos; a repetição não emite outro; fora do log e da auditoria', async () => {
    await comV3Anunciada(async () => {
      const p = await novoPonto();
      const v = await vendaGravada(p, '10.00');
      await fecharSessao(p);
      // O cliente é obrigatório acima de R$ 5,00 nesta loja.
      await consultar(
        emp.nomeBanco,
        `insert into configuracoes (escopo, loja_id, chave, valor) values ('loja', $1, 'pdv.vale_exige_cliente_acima', '"5.00"')`,
        [loja],
      );
      // A frase de bloqueio da loja vai impressa no vale do ERP, como no do caixa.
      await consultar(
        emp.nomeBanco,
        `insert into configuracoes (escopo, loja_id, chave, valor)
         values ('loja', $1, 'vendas.vale_frase_bloqueio', '"Não é válido como dinheiro"')`,
        [loja],
      );
      try {
        const pr = await amb.http().get(`/api/vendas/${v.id}/cancelamento`).set(bearer());
        expect(pr.status, JSON.stringify(pr.body)).toBe(200);
        expect(pr.body.formasDevolucao).toEqual(['dinheiro_cofre', 'estorno_cartao', 'estorno_pix', 'vale']);
        expect(pr.body.vale).toEqual({
          validadeDias: 90,
          exigeClienteAcima: '5.00',
          exigeCliente: true,
          exigeConferencia: true,
          clienteId: null,
          clienteNome: null,
        });
        const semCliente = await cancelarVenda(v.id, { formaDevolucao: 'vale' });
        expect(semCliente.status, JSON.stringify(semCliente.body)).toBe(422);
        expect(semCliente.body.campos).toHaveProperty('clienteValeId');
        expect((await cancelarVenda(v.id, { formaDevolucao: 'vale', clienteValeId: uuidv7() })).status).toBe(
          422,
        );
        const [cliente] = await consultar<{ id: string }>(
          emp.nomeBanco,
          "insert into pessoas (nome, tipo) values ('CLIENTE DO VALE', 'PF') returning id",
        );

        const inicioLog = log.length;
        const r = await cancelarVenda(v.id, { formaDevolucao: 'vale', clienteValeId: cliente!.id });
        expect(r.status, JSON.stringify(r.body)).toBe(200);
        const emitido = r.body.valeEmitido as {
          id: string;
          codigo: string;
          conferencia: string;
          valor: string;
          pessoaNome: string;
        };
        expect(emitido).toMatchObject({
          valor: '10.00',
          pessoaNome: 'CLIENTE DO VALE',
          lojaNome: 'Loja 1 - Centro',
          fraseBloqueio: 'Não é válido como dinheiro',
          rodape: null,
        });
        expect(emitido.conferencia).toMatch(/^\d{4}$/);
        expect(emitido.codigo).toMatch(/^VC0100\d{8}$/);
        expect(r.body).toMatchObject({ status: 'cancelada', formaDevolucaoCancelamento: 'vale' });
        semResumo(r.body);
        const gravado = await valeGravado(emitido.id);
        expect(gravado).toMatchObject({
          codigo: emitido.codigo,
          status: 'ativo',
          saldo: '10.00',
          origem_tipo: 'venda',
          origem_id: v.id,
          terminal_emissao_id: null,
          pessoa_id: cliente!.id,
          tem_resumo: true,
          validade: daquiDias(90),
        });
        expect(await movimentos(emitido.id)).toEqual([{ tipo: 'emissao', valor: '10.00' }]);

        // Os dígitos nunca vão à auditoria nem ao log; o detalhe do vale não os mostra de novo.
        const auds = [
          ...(await auditorias('vales', emitido.id)),
          ...(await auditorias('vendas', v.id)).filter((a) => a.acao === 'cancelar'),
        ];
        expect(auds.map((a) => a.acao)).toEqual(['criar', 'cancelar']);
        expect(auds[0]!.depois).toMatchObject({
          codigo: emitido.codigo,
          com_conferencia: true,
          valor_original: '10.00',
        });
        expect(auds[1]!.depois).toMatchObject({
          forma_devolucao: 'vale',
          vale_emitido: { vale_id: emitido.id, codigo: emitido.codigo },
        });
        expect(JSON.stringify(auds)).not.toMatch(digitosSoltos(emitido.conferencia));
        semCampoConferencia(JSON.stringify(auds));
        expect(log.length).toBeGreaterThan(inicioLog);
        expect(log.slice(inicioLog).join('\n')).not.toMatch(digitosSoltos(emitido.conferencia));
        semCampoConferencia(log.slice(inicioLog).join('\n'));
        const detalhe = await amb.http().get(`/api/vales/${emitido.id}`).set(bearer());
        expect(detalhe.body).toMatchObject({ comConferencia: true, origemVendaId: v.id, numeroCaixa: 0 });
        expect(JSON.stringify(detalhe.body)).not.toMatch(digitosSoltos(emitido.conferencia));
        semCampoConferencia(JSON.stringify(detalhe.body));
        semResumo(detalhe.body);

        // A repetição do pedido: 409 (já cancelada), nenhum vale novo.
        const de = await cancelarVenda(v.id, { formaDevolucao: 'vale', clienteValeId: cliente!.id });
        expect(de.status).toBe(409);
        expect(de.body).not.toHaveProperty('valeEmitido');
        const [{ n }] = (await consultar<{ n: number }>(
          emp.nomeBanco,
          'select count(*)::int as n from vales where origem_id = $1',
          [v.id],
        )) as [{ n: number }];
        expect(n).toBe(1);

        // O caixa de teste aceita o vale com os 4 dígitos (a reserva online) e a venda paga com ele baixa o saldo.
        const outro = await novoPonto();
        errosConferenciaVale.limpar();
        const errada = emitido.conferencia === '9999' ? '0000' : '9999';
        expect((await reservar(outro, emitido.id, '10.00', errada)).status).toBe(422);
        errosConferenciaVale.limpar();
        const reserva = await reservar(outro, emitido.id, '10.00', emitido.conferencia);
        expect(reserva.status, JSON.stringify(reserva.body)).toBe(201);
        await vendaGravada(outro, '10.00', [{ valor: '10.00', valeId: emitido.id }]);
        expect(await valeGravado(emitido.id)).toMatchObject({ status: 'utilizado', saldo: '0.00' });
      } finally {
        await consultar(
          emp.nomeBanco,
          `delete from configuracoes where chave in ('pdv.vale_exige_cliente_acima', 'vendas.vale_frase_bloqueio')
              and loja_id = $1`,
          [loja],
        );
      }
    });
  });

  it('com a v3: a venda paga em parte com vale emite só o restante (a parte do vale volta ao próprio vale)', async () => {
    await comV3Anunciada(async () => {
      const p = await novoPonto();
      const original = await valeEmitido(p, '4.00');
      const v = await vendaGravada(p, '10.00', [{ valor: '4.00', valeId: original.id }, { valor: '6.00' }]);
      expect((await valeGravado(original.id)).saldo).toBe('0.00');
      await fecharSessao(p);
      const pr = await amb.http().get(`/api/vendas/${v.id}/cancelamento`).set(bearer());
      expect(pr.body).toMatchObject({
        valorVoltaAoVale: '4.00',
        valorADevolver: '6.00',
        exigeFormaDevolucao: true,
      });
      expect(pr.body.vale).toMatchObject({ exigeCliente: false, exigeClienteAcima: '0.00' });
      const r = await cancelarVenda(v.id, { formaDevolucao: 'vale' });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      expect(r.body.valeEmitido).toMatchObject({ valor: '6.00', pessoaNome: null });
      expect((await valeGravado(original.id)).saldo).toBe('4.00');
      expect((await valeGravado(r.body.valeEmitido.id)).saldo).toBe('6.00');
    });
  });

  it('com a v3: dois cancelamentos ao mesmo tempo não repetem o código (a numeração do caixa 00 travada)', async () => {
    await comV3Anunciada(async () => {
      const p = await novoPonto();
      const a = await vendaGravada(p, '3.00');
      const b = await vendaGravada(p, '4.00');
      await fecharSessao(p);
      const [ra, rb] = await Promise.all([
        cancelarVenda(a.id, { formaDevolucao: 'vale' }),
        cancelarVenda(b.id, { formaDevolucao: 'vale' }),
      ]);
      expect(ra.status, JSON.stringify(ra.body)).toBe(200);
      expect(rb.status, JSON.stringify(rb.body)).toBe(200);
      expect(ra.body.valeEmitido.codigo).not.toBe(rb.body.valeEmitido.codigo);
      const sequenciais = [ra.body.valeEmitido.codigo, rb.body.valeEmitido.codigo]
        .map((c: string) => Number(c.slice(6, 13)))
        .sort((x, y) => x - y);
      expect(sequenciais[1]! - sequenciais[0]!).toBe(1);
    });
  });
});

describe('trocas, alertas da venda e comodato (F3-B50; D231)', () => {
  it('o bloco Trocas e o alerta da venda no detalhe, a página da troca, o "Ciente" na venda e o crítico no Dashboard', async () => {
    const p = await novoPonto();
    const v = await vendaGravada(p, '10.00');
    const [troca] = await consultar<{ id: string }>(
      emp.nomeBanco,
      `insert into trocas (origem, loja_id, caixa_id, numero_caixa, venda_origem_id, operador_id, motivo, resolucao,
                           valor_total, ocorrida_em)
       values ('erp', $1, $2, $3, $4, $5, 'Produto com defeito', 'dinheiro', '10.00', now()) returning id`,
      [loja, p.caixa, p.numero, v.id, operador],
    );
    await consultar(
      emp.nomeBanco,
      `insert into itens_troca (troca_id, sequencia, produto_id, quantidade, valor_unitario, valor_total, destino)
       values ($1, 1, $2, 1, 10, 10, 'avaria')`,
      [troca!.id, produto],
    );
    const [avisoTroca] = await consultar<{ id: string }>(
      emp.nomeBanco,
      `insert into alertas (tipo, severidade, titulo, loja_id, entidade, registro_id)
       values ($1, 'aviso', 'Troca acima do vendido', $2, 'trocas', $3) returning id`,
      [ALERTA_TROCA_ACIMA_DO_VENDIDO, loja, troca!.id],
    );
    const [critico] = await consultar<{ id: string }>(
      emp.nomeBanco,
      `insert into alertas (tipo, severidade, titulo, loja_id, entidade, registro_id)
       values ($1, 'critico', 'Venda trocada cancelada no caixa', $2, 'vendas', $3) returning id`,
      [ALERTA_CANCELAMENTO_DE_VENDA_COM_TROCA, loja, v.id],
    );

    const d = await amb.http().get(`/api/vendas/${v.id}`).set(bearer());
    expect(d.status, JSON.stringify(d.body)).toBe(200);
    expect(d.body.trocas).toEqual([
      expect.objectContaining({
        id: troca!.id,
        resolucao: 'dinheiro',
        valorTotal: '10.00',
        vendaOrigemId: v.id,
        itens: [expect.objectContaining({ produtoId: produto, destino: 'avaria', quantidade: '1.000' })],
        alertas: [expect.objectContaining({ id: avisoTroca!.id, tipo: ALERTA_TROCA_ACIMA_DO_VENDIDO })],
      }),
    ]);
    expect(d.body.alertas).toEqual([expect.objectContaining({ id: critico!.id, resolvidoEm: null })]);
    const t = await amb.http().get(`/api/vendas/trocas/${troca!.id}`).set(bearer());
    expect(t.status, JSON.stringify(t.body)).toBe(200);
    expect(t.body).toMatchObject({ id: troca!.id, vendaOrigemNumero: expect.stringMatching(/^L01-C/) });
    expect((await amb.http().get(`/api/vendas/trocas/${uuidv7()}`).set(bearer())).status).toBe(404);
    const daLoja2 = await usuarioCom(['vendas.ver', 'vendas.cancelar'], [loja2]);
    expect((await amb.http().get(`/api/vendas/trocas/${troca!.id}`).set(bearer(daLoja2))).status).toBe(404);

    // O crítico no painel com o link à venda.
    const painel = await dashboard(await usuarioCom(['dashboard.ver', 'vendas.ver']));
    expect(painel.body.alertasCriticos.recentes).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: critico!.id, vendaId: v.id, valeId: null })]),
    );
    // O "Ciente" na venda: a loja não permitida é 403; com a loja, fecha e audita na venda; os dois tipos.
    const ciente = (id: string, token = tokenAdmin) =>
      amb
        .http()
        .post(`/api/vendas/alertas/${id}/ciente`)
        .set(bearer(token))
        .send({ resolucao: 'Conferido com o cliente' });
    expect((await ciente(critico!.id, daLoja2)).status).toBe(403);
    expect((await ciente(critico!.id)).status).toBe(204);
    expect((await ciente(avisoTroca!.id)).status).toBe(204);
    // O "Ciente" repetido não muda nada; alerta de outro tipo (dos terminais) não é daqui.
    expect((await ciente(critico!.id)).status).toBe(204);
    const [deTerminal] = await consultar<{ id: string }>(
      emp.nomeBanco,
      `insert into alertas (tipo, severidade, titulo, loja_id) values ('EVENTO_COM_ERRO', 'critico', 'x', $1) returning id`,
      [loja],
    );
    expect((await ciente(deTerminal!.id)).status).toBe(404);
    const depois = await amb.http().get(`/api/vendas/${v.id}`).set(bearer());
    expect(depois.body.alertas[0]).toMatchObject({
      resolucao: 'Conferido com o cliente',
      resolvidoPorNome: expect.any(String),
    });
    expect(depois.body.trocas[0].alertas[0].resolvidoEm).not.toBeNull();
    expect((await auditorias('vendas', v.id)).map((a) => a.acao)).toContain('conferir');
    expect((await auditorias('trocas', troca!.id)).map((a) => a.acao)).toContain('conferir');
  });

  it('o VALE_DESCONHECIDO aberto aparece na tela de Vales, com o "Ciente"', async () => {
    const p = await novoPonto();
    const fantasma = uuidv7();
    await vendaGravada(p, '5.00', [{ valor: '5.00', valeId: fantasma }]);
    const r = await amb.http().get('/api/vales/alertas').set(bearer());
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const alerta = (
      r.body as Array<{ id: string; valeId: string; tipo: string; valor: string; numeroCaixa: number }>
    ).find((a) => a.valeId === fantasma);
    expect(alerta).toMatchObject({ tipo: ALERTA_VALE_DESCONHECIDO, valor: '5.00', numeroCaixa: p.numero });
    const daLoja2 = await usuarioCom(['vendas.ver'], [loja2]);
    const outros = await amb.http().get('/api/vales/alertas').set(bearer(daLoja2));
    expect((outros.body as Array<{ id: string }>).map((a) => a.id)).not.toContain(alerta!.id);
    expect(
      (
        await amb
          .http()
          .post(`/api/vales/alertas/${alerta!.id}/ciente`)
          .set(bearer())
          .send({ resolucao: 'O vale se perdeu na restauração do caixa' })
      ).status,
    ).toBe(204);
    const depois = await amb.http().get('/api/vales/alertas').set(bearer());
    expect((depois.body as Array<{ id: string }>).map((a) => a.id)).not.toContain(alerta!.id);
  });

  it('os cascos em comodato da pessoa e o extrato; pessoa inexistente 404, sem pessoas.ver 403', async () => {
    const p = await novoPonto();
    const v = await vendaGravada(p, '10.00');
    const [cliente] = await consultar<{ id: string }>(
      emp.nomeBanco,
      "insert into pessoas (nome, tipo) values ('CLIENTE DO CASCO', 'PF') returning id",
    );
    await consultar(
      emp.nomeBanco,
      `insert into saldos_vasilhame_pessoas (pessoa_id, produto_vasilhame_id, quantidade) values ($1, $2, 2)`,
      [cliente!.id, produto],
    );
    await consultar(
      emp.nomeBanco,
      `insert into movimentos_comodato (pessoa_id, produto_vasilhame_id, loja_id, quantidade, tipo, documento_tipo,
                                        documento_id, terminal_id, operador_id, ocorrido_em)
       values ($1, $2, $3, 2, 'emprestimo', 'venda', $4, $5, $6, now())`,
      [cliente!.id, produto, loja, v.id, p.terminal, operador],
    );
    const r = await amb.http().get(`/api/pessoas/${cliente!.id}/comodato`).set(bearer());
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toEqual({
      saldos: [
        { produtoId: produto, produtoCodigo: expect.any(Number), produtoNome: 'TESTE', quantidade: '2.000' },
      ],
      movimentos: [
        expect.objectContaining({
          tipo: 'emprestimo',
          quantidade: '2.000',
          vendaId: v.id,
          vendaNumero: expect.stringMatching(/^L01-C/),
          numeroCaixa: p.numero,
          lojaNome: 'Loja 1 - Centro',
        }),
      ],
    });
    // Os movimentos só das lojas permitidas; o saldo é da pessoa.
    const daLoja2 = await usuarioCom(['pessoas.ver'], [loja2]);
    const outro = await amb.http().get(`/api/pessoas/${cliente!.id}/comodato`).set(bearer(daLoja2));
    expect(outro.body.movimentos).toEqual([]);
    expect(outro.body.saldos).toHaveLength(1);
    expect((await amb.http().get(`/api/pessoas/${uuidv7()}/comodato`).set(bearer())).status).toBe(404);
    const semPessoas = await usuarioCom(['vendas.ver']);
    expect(
      (await amb.http().get(`/api/pessoas/${cliente!.id}/comodato`).set(bearer(semPessoas))).status,
    ).toBe(403);
  });
});
