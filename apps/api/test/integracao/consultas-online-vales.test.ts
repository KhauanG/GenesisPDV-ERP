/**
 * Consultas e reservas online de vale, e a busca da venda para a troca (Fase 3, F3-B45; SYNC 1.4, 14.4, 20.3, 20.4,
 * 21.1; MD 3.13.2; D96, D214, D222, D223, F3-Q23; README da API › decisão 271), pelas rotas de verdade com o token do
 * terminal ativado pelo `/sync/ativar` e os vales e vendas gravados pelo push:
 *
 * - a consulta do vale pelo código (o disponível com as reservas, o `exige_conferencia`, nunca o resumo);
 * - duas reservas de R$ 3,00 num vale de R$ 4,50 em dois caixas (a segunda 409), a reserva do mesmo pagamento refeita
 *   (a ativa e a liberada), o pagamento de outro caixa e o já baixado (pela reserva consumida ou pela venda que chegou
 *   sem reserva) recusados (`RESERVA_DIVERGENTE`), o vale cancelado;
 * - a reserva ao mesmo tempo que o push de uma venda com o vale (a linha do vale travada pelo teste, o push e depois a
 *   reserva presos na fila dela: a reserva vê o saldo que o push baixou e é recusada);
 * - a reserva sem em-uso que vence (a tarefa por minuto com o relógio injetado) e a vencida que o em-uso traz de volta
 *   quando o disponível ainda a cobre, o em-uso pela rota e pelo heartbeat, a liberação;
 * - a repetição com o mesmo `X-Requisicao-Id`, em sequência e ao mesmo tempo (uma reserva, a mesma resposta);
 * - a conferência de 4 dígitos: ausente e errada (422, sem reserva, com a auditoria), o limite de 5 erros por vale e de
 *   10 por terminal (429 com `Retry-After`, a auditoria gravada e a reserva não, mesmo com os dígitos certos), o vale sem
 *   resumo e a chave desligada (sem conferência); o resumo fora de toda resposta;
 * - o estado da venda do próprio caixa, de outro caixa e ainda não recebida (404 com `detalhes.venda_id`);
 * - a busca pelo cupom de troca e pelo número (de outra loja; o número sem loja e caixa, 400), por CPF da nota e do
 *   cliente cadastrado, fora da janela vazia, acima do limite de taxa 429, o documento mascarado na resposta e na
 *   auditoria, e o corte em 20 vendas com o `truncado`;
 * - outra empresa recusada (o vale e a venda da primeira não existem para o terminal dela).
 */
import { createHash, generateKeyPairSync, type KeyObject } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
  CONTRATOS_EVENTOS,
  jcs,
  mascararDocumento,
  montarCodigoVale,
  montarCupomTroca,
  respostaBuscaVendasSchema,
  respostaConsultaValeSchema,
  respostaEstadoVendaSchema,
  respostaPushSchema,
  respostaReservaValeSchema,
  resumirCodigoConferenciaVale,
  type Ativar,
} from '@genesis/shared';
import type pg from 'pg';
import { uuidv7 } from 'uuidv7';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { resumoPedidoOnline } from '../../src/sync/online/idempotencia.js';
import { errosConferenciaVale } from '../../src/sync/online/limites-online.js';
import { ManutencaoOnline } from '../../src/sync/online/manutencao-online.js';
import {
  conectar,
  consultar,
  criarAmbiente,
  criarLoja,
  type Ambiente,
  type EmpresaTeste,
} from './ambiente.js';

const FIXTURES = new URL('../../../../packages/shared/testes/sync/', import.meta.url);
const ATIVAR = JSON.parse(readFileSync(new URL('ativar.requisicao.json', FIXTURES), 'utf8')) as Ativar;
/** Os 4 dígitos impressos nos vales do teste (o resumo com o mínimo de iterações, para o teste não pesar). */
const CONFERENCIA = '0427';

let amb: Ambiente;
let emp: EmpresaTeste;
let outraEmp: EmpresaTeste;
let loja: string;
let loja2: string;
let tokenAdmin: string;
let operador: string;
let dinheiro: string;
let avarias: string;
let produto: string;

type Payload = Record<string, unknown>;

const spki = (k: KeyObject) => k.export({ type: 'spki', format: 'der' }).toString('base64');
const agora = () => new Date().toISOString();
const horasAtras = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();
const daquiDias = (d: number) => new Date(Date.now() + d * 86_400_000).toISOString().slice(0, 10);

function cabecalhos(tk?: string, requisicaoId = uuidv7()) {
  return {
    ...(tk ? { Authorization: `Bearer ${tk}` } : {}),
    'X-Genesis-Protocolo': '1',
    'X-Genesis-App-Versao': '1.0.0',
    'X-Genesis-Plataforma': 'windows_x64',
    'X-Requisicao-Id': requisicaoId,
    'X-Genesis-Hora-Local': new Date().toISOString(),
    'X-Genesis-Id-Hardware': ATIVAR.maquina.id_hardware,
  };
}

interface Ponto {
  empresa: EmpresaTeste;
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

/** Um caixa com o terminal ativado pelo `/sync/ativar` real e a sessão aberta (há 5 h). */
async function novoPonto(lojaDoPonto = loja, lojaCodigo = 1, empresa = emp): Promise<Ponto> {
  const numero = ++numeroCaixa;
  const [{ id: caixa }] = (await consultar<{ id: string }>(
    empresa.nomeBanco,
    'insert into caixas (loja_id, numero, descricao) values ($1, $2, $3) returning id',
    [lojaDoPonto, numero, `Caixa ${String(numero).padStart(2, '0')}`],
  )) as [{ id: string }];
  const tk = empresa === emp ? tokenAdmin : await amb.entrar(empresa.codigo, 'admin', empresa.senha);
  const g = await amb
    .http()
    .post('/api/terminais/ativacoes')
    .set({ Authorization: `Bearer ${tk}` })
    .send({ lojaId: lojaDoPonto, caixaId: caixa, descricao: 'PC do balcão', validadeHoras: 24 });
  expect(g.status, JSON.stringify(g.body)).toBe(201);
  const r = await amb
    .http()
    .post('/sync/ativar')
    .set(cabecalhos())
    .send({
      ...ATIVAR,
      codigo_empresa: empresa.codigo,
      codigo_ativacao: g.body.codigo,
      requisicao_ativacao_id: uuidv7(),
      chave_backup_publica: spki(generateKeyPairSync('x25519').publicKey),
      chave_publica_terminal: { algoritmo: 'x25519', chave: spki(generateKeyPairSync('x25519').publicKey) },
    });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  const p: Ponto = {
    empresa,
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
  if (empresa !== emp) return p;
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

/** Um vale de `valor` emitido pelo caixa (com o resumo dos 4 dígitos, ou sem ele). */
async function valeEmitido(
  p: Ponto,
  valor: string,
  opcoes: { semConferencia?: boolean } = {},
): Promise<{ id: string; codigo: string }> {
  const id = uuidv7();
  const codigo = montarCodigoVale(p.lojaCodigo, p.numero, ++p.vale);
  const emitidoEm = horasAtras(2);
  const resumo = opcoes.semConferencia
    ? null
    : await resumirCodigoConferenciaVale(codigo, CONFERENCIA, { iteracoes: 10_000 });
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

interface OpcoesVenda {
  valeId?: string;
  pagamentoId?: string;
  cpf?: string;
  clienteId?: string;
  finalizadaHorasAtras?: number;
  quantidade?: string;
  /** Paga com a forma de baixa interna (`consumo_interno`, F3-B52), com o motivo na observação. */
  baixaInterna?: boolean;
}

/** Uma venda finalizada de um item de R$ `valor`, paga em dinheiro ou com o vale (o pagamento com `vale_id`). */
function venda(p: Ponto, valor: string, o: OpcoesVenda = {}) {
  const id = uuidv7();
  const numero = ++p.venda;
  const finalizada = horasAtras(o.finalizadaHorasAtras ?? 0.5);
  return {
    id,
    numero,
    payload: {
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
        cliente_id: o.clienteId ?? null,
        ...(o.cpf ? { cpf_cnpj_nota: o.cpf, nome_nota: 'Fulano' } : {}),
        subtotal_bruto: valor,
        total: valor,
        ...(o.baixaInterna ? { observacao: 'Lata amassada' } : {}),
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
          quantidade: o.quantidade ?? '1.000',
          preco_tabela: `${valor}00`,
          preco_unitario: `${valor}00`,
          valor_bruto: valor,
          valor_liquido: valor,
          incluido_em: finalizada,
          componentes_estoque: [],
        },
      ],
      pagamentos_venda: [
        o.baixaInterna
          ? {
              id: uuidv7(),
              venda_id: id,
              sequencia: 1,
              forma_pagamento_id: avarias,
              descricao_forma: 'Avarias',
              meio_pagamento_fiscal: '90',
              tipo_forma: 'consumo_interno',
              valor,
              lanca_quitada: true,
            }
          : o.valeId
            ? {
                id: o.pagamentoId ?? uuidv7(),
                venda_id: id,
                sequencia: 1,
                forma_pagamento_id: dinheiro,
                descricao_forma: 'Vale',
                meio_pagamento_fiscal: '99',
                tipo_forma: 'vale',
                valor,
                lanca_quitada: true,
                vale_id: o.valeId,
              }
            : {
                id: uuidv7(),
                venda_id: id,
                sequencia: 1,
                forma_pagamento_id: dinheiro,
                descricao_forma: 'Dinheiro',
                meio_pagamento_fiscal: '01',
                tipo_forma: 'dinheiro',
                valor,
                lanca_quitada: true,
              },
      ],
      vasilhames: [],
    },
  };
}

async function vendaGravada(p: Ponto, valor: string, o: OpcoesVenda = {}) {
  const v = venda(p, valor, o);
  const [r] = await pushOk(p, [evento(p, 'venda.finalizada', v.payload, 3)]);
  expect(r, JSON.stringify(r)).toMatchObject({ status: 'aplicado' });
  return v;
}

const consultarVale = (p: Ponto, codigo: string) =>
  amb.http().get(`/sync/consultas/vales/${codigo}`).set(cabecalhos(p.token));

interface PedidoReserva {
  valor: string;
  conferencia?: string | null;
  vendaId?: string;
  pagamentoId?: string;
  requisicaoId?: string;
}

function reservar(p: Ponto, valeId: string, pedido: PedidoReserva) {
  return amb
    .http()
    .post(`/sync/consultas/vales/${valeId}/reservar`)
    .set(cabecalhos(p.token, pedido.requisicaoId))
    .send({
      venda_id: pedido.vendaId ?? uuidv7(),
      pagamento_venda_id: pedido.pagamentoId ?? uuidv7(),
      valor: pedido.valor,
      ...(pedido.conferencia === undefined
        ? { conferencia: CONFERENCIA }
        : { conferencia: pedido.conferencia }),
    });
}

const emUso = (p: Ponto, valeId: string, pagamentoId: string) =>
  amb.http().put(`/sync/consultas/vales/${valeId}/reservas/${pagamentoId}/em-uso`).set(cabecalhos(p.token));

const liberar = (p: Ponto, valeId: string, pagamentoId: string) =>
  amb.http().delete(`/sync/consultas/vales/${valeId}/reservas/${pagamentoId}`).set(cabecalhos(p.token));

const reservas = (valeId: string) =>
  consultar<{
    pagamento_venda_id: string;
    terminal_id: string;
    valor: string;
    status: string;
    expira_em: Date;
    em_uso_desde: Date | null;
  }>(
    emp.nomeBanco,
    `select pagamento_venda_id, terminal_id, valor::text, status, expira_em, em_uso_desde from reservas_vale
      where vale_id = $1 order by criado_em, id`,
    [valeId],
  );

const auditorias = (acao: string, registroId?: string) =>
  consultar<{ registro_id: string | null; terminal_id: string; descricao: string; depois: Payload }>(
    emp.nomeBanco,
    `select registro_id, terminal_id, descricao, depois from auditoria
      where acao = $1 and ($2::uuid is null or registro_id = $2) order by ocorrido_em, id`,
    [acao, registroId ?? null],
  );

const semResumo = (corpo: unknown) => {
  const texto = JSON.stringify(corpo);
  expect(texto).not.toMatch(/pbkdf2|conferencia_hash/);
};

/**
 * Espera até `minimo` conexões do banco da empresa (fora a do teste) estarem presas numa trava (`wait_event_type =
 * 'Lock'`), opcionalmente só as da instrução que casa com `filtro` (`ilike`). Fixa a ordem da fila de uma linha travada.
 */
async function esperarPresos(c: pg.Client, minimo: number, filtro?: string): Promise<void> {
  const limite = Date.now() + 15_000;
  for (;;) {
    // A conexão do teste está numa transação: sem limpar, o `pg_stat_activity` repetiria a primeira leitura.
    await c.query('select pg_stat_clear_snapshot()');
    const { rows } = await c.query<{ n: number }>(
      `select count(*)::int as n from pg_stat_activity
        where datname = $1 and pid <> pg_backend_pid() and wait_event_type = 'Lock'
          and ($2::text is null or query ilike $2)`,
      [emp.nomeBanco, filtro ?? null],
    );
    if (rows[0]!.n >= minimo) return;
    if (Date.now() > limite) {
      await c.query('select pg_stat_clear_snapshot()');
      const { rows: todas } = await c.query(
        `select wait_event_type, wait_event, state, left(query, 160) as query from pg_stat_activity
          where datname = $1 and pid <> pg_backend_pid()`,
        [emp.nomeBanco],
      );
      throw new Error(`Esperando ${minimo} conexões presas; ${rows[0]!.n} presas: ${JSON.stringify(todas)}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

beforeAll(async () => {
  amb = await criarAmbiente();
  emp = await amb.criarEmpresa();
  outraEmp = await amb.criarEmpresa();
  for (const e of [emp, outraEmp]) {
    await consultar(amb.bancoControle, 'update empresas set limite_terminais = 60 where codigo = $1', [
      e.codigo,
    ]);
  }
  loja = await criarLoja(emp.nomeBanco, 1, 'Loja 1 - Centro');
  loja2 = await criarLoja(emp.nomeBanco, 2, 'Loja 2 - Bairro');
  await criarLoja(outraEmp.nomeBanco, 1, 'Loja da outra empresa');
  tokenAdmin = await amb.entrar(emp.codigo, 'admin', emp.senha);
  [{ id: operador }] = (await consultar<{ id: string }>(
    emp.nomeBanco,
    "select id from usuarios where login = 'admin'",
  )) as [{ id: string }];
  [{ id: dinheiro }] = (await consultar<{ id: string }>(
    emp.nomeBanco,
    "select id from formas_pagamento where tipo_forma = 'dinheiro' and excluido_em is null order by ordem limit 1",
  )) as [{ id: string }];
  [{ id: avarias }] = (await consultar<{ id: string }>(
    emp.nomeBanco,
    "select id from formas_pagamento where tipo_forma = 'consumo_interno' and excluido_em is null order by ordem limit 1",
  )) as [{ id: string }];
  const unidades = (
    await amb
      .http()
      .get('/api/referencias/unidades')
      .set({ Authorization: `Bearer ${tokenAdmin}` })
  ).body as Array<{ id: string; sigla: string }>;
  const r = await amb
    .http()
    .post('/api/produtos')
    .set({ Authorization: `Bearer ${tokenAdmin}` })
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

beforeEach(() => {
  errosConferenciaVale.limpar();
});

describe('consulta do vale (F3-B45; SYNC 14.4)', () => {
  it('o vale de qualquer caixa pelo código: saldo, reservado e disponível, exige_conferencia, nunca o resumo', async () => {
    const emissor = await novoPonto();
    const outro = await novoPonto(loja2, 2);
    const v = await valeEmitido(emissor, '4.50');
    const r = await consultarVale(outro, v.codigo.toLowerCase());
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const corpo = respostaConsultaValeSchema.parse(r.body);
    expect(corpo).toMatchObject({
      id: v.id,
      codigo: v.codigo,
      status: 'ativo',
      saldo: '4.50',
      reservado: '0.00',
      disponivel: '4.50',
      exige_conferencia: true,
    });
    semResumo(r.body);
    // Com uma reserva ativa: o reservado sai do disponível.
    expect((await reservar(outro, v.id, { valor: '3.00' })).status).toBe(201);
    expect((await consultarVale(emissor, v.codigo)).body).toMatchObject({
      reservado: '3.00',
      disponivel: '1.50',
    });
    // O código com o DV errado é 400; o que não existe é 404 com `detalhes.codigo` (o da API antiga não tem).
    const certo = montarCodigoVale(1, 1, 8);
    const dvErrado = `${certo.slice(0, 13)}${(Number(certo[13]) + 1) % 10}`;
    expect((await consultarVale(outro, dvErrado)).status).toBe(400);
    const nada = await consultarVale(outro, montarCodigoVale(9, 9, 9_999_999));
    expect(nada.status).toBe(404);
    expect(nada.body.erro).toMatchObject({
      codigo: 'NAO_ENCONTRADO',
      detalhes: { codigo: expect.any(String) },
    });
  });

  it('o vale sem resumo e a loja com a chave desligada não exigem a conferência', async () => {
    const p = await novoPonto();
    const sem = await valeEmitido(p, '10.00', { semConferencia: true });
    expect((await consultarVale(p, sem.codigo)).body.exige_conferencia).toBe(false);
    expect((await reservar(p, sem.id, { valor: '2.00', conferencia: null })).status).toBe(201);

    const lojaSemConferencia = await criarLoja(emp.nomeBanco, 3, 'Loja 3 - Sem conferência');
    await consultar(
      emp.nomeBanco,
      `insert into configuracoes (escopo, loja_id, chave, valor) values ('loja', $1, 'pdv.vale_exige_conferencia', 'false'::jsonb)`,
      [lojaSemConferencia],
    );
    const p3 = await novoPonto(lojaSemConferencia, 3);
    const com = await valeEmitido(p, '10.00');
    expect((await consultarVale(p3, com.codigo)).body.exige_conferencia).toBe(false);
    const r = await reservar(p3, com.id, { valor: '2.00', conferencia: null });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    // Na loja que exige, o mesmo vale pede os dígitos.
    expect((await consultarVale(p, com.codigo)).body.exige_conferencia).toBe(true);
  });
});

describe('reservas online do vale (F3-B45; SYNC 14.4, 20.4)', () => {
  it('duas reservas de R$ 3,00 num vale de R$ 4,50 em dois caixas: a segunda 409 SALDO_INSUFICIENTE', async () => {
    const c1 = await novoPonto();
    const c2 = await novoPonto();
    const v = await valeEmitido(c1, '4.50');
    const pagamento1 = uuidv7();
    const a = await reservar(c1, v.id, { valor: '3.00', pagamentoId: pagamento1 });
    expect(a.status, JSON.stringify(a.body)).toBe(201);
    expect(respostaReservaValeSchema.parse(a.body)).toMatchObject({
      vale_id: v.id,
      pagamento_venda_id: pagamento1,
      valor: '3.00',
      status: 'ativa',
      em_uso_desde: null,
      saldo: '4.50',
      disponivel: '1.50',
    });
    semResumo(a.body);
    const b = await reservar(c2, v.id, { valor: '3.00' });
    expect(b.status).toBe(409);
    expect(b.body.erro).toMatchObject({
      codigo: 'SALDO_INSUFICIENTE',
      detalhes: { saldo: '4.50', disponivel: '1.50' },
    });
    // O resto cabe.
    expect((await reservar(c2, v.id, { valor: '1.50' })).status).toBe(201);
    expect((await reservas(v.id)).map((r) => [r.valor, r.status])).toEqual([
      ['3.00', 'ativa'],
      ['1.50', 'ativa'],
    ]);
  });

  it('o mesmo pagamento refaz a reserva (o saldo conta só os outros); de outro caixa ou já baixado, RESERVA_DIVERGENTE', async () => {
    const c1 = await novoPonto();
    const c2 = await novoPonto();
    const v = await valeEmitido(c1, '5.00');
    const vendaId = uuidv7();
    const pagamento = uuidv7();
    expect((await reservar(c1, v.id, { valor: '4.00', vendaId, pagamentoId: pagamento })).status).toBe(201);
    // Outro X-Requisicao-Id, o mesmo pagamento com o valor novo: cabe (não conta a própria reserva).
    const refeita = await reservar(c1, v.id, { valor: '5.00', vendaId, pagamentoId: pagamento });
    expect(refeita.status, JSON.stringify(refeita.body)).toBe(201);
    expect(refeita.body).toMatchObject({ valor: '5.00', disponivel: '0.00' });
    expect(await reservas(v.id)).toHaveLength(1);
    // O pagamento de outro caixa (ou de outra venda): defeito do caixa.
    const deOutro = await reservar(c2, v.id, { valor: '1.00', vendaId, pagamentoId: pagamento });
    expect(deOutro.status).toBe(409);
    expect(deOutro.body.erro).toMatchObject({
      codigo: 'RESERVA_DIVERGENTE',
      detalhes: { motivo: 'outra_reserva' },
    });
    // A venda chega e consome a reserva: o mesmo pagamento não reserva de novo.
    await vendaGravada(c1, '5.00', { valeId: v.id, pagamentoId: pagamento });
    expect((await reservas(v.id))[0]).toMatchObject({ status: 'consumida' });
    const depois = await reservar(c1, v.id, { valor: '1.00', vendaId, pagamentoId: pagamento });
    expect(depois.status).toBe(409);
    expect(depois.body.erro).toMatchObject({
      codigo: 'RESERVA_DIVERGENTE',
      detalhes: { motivo: 'consumida' },
    });
    // O em-uso da reserva consumida não muda nada (a venda já chegou).
    const uso = await emUso(c1, v.id, pagamento);
    expect(uso.status).toBe(200);
    expect(uso.body).toMatchObject({ status: 'consumida', saldo: '0.00' });
  });

  it('o pagamento já baixado pela venda que chegou sem reserva (caixa offline): RESERVA_DIVERGENTE, nenhuma reserva', async () => {
    const p = await novoPonto();
    const v = await valeEmitido(p, '5.00');
    const pagamento = uuidv7();
    // O caixa gravou o pagamento offline e o `venda.finalizada` subiu e baixou o vale, sem reserva nenhuma antes.
    const vendida = await vendaGravada(p, '2.00', { valeId: v.id, pagamentoId: pagamento });
    expect(await reservas(v.id)).toHaveLength(0);
    // A reserva repetida do mesmo pagamento não segura o resto do vale (R$ 3,00) sobre o saldo já baixado.
    const r = await reservar(p, v.id, { valor: '2.00', vendaId: vendida.id, pagamentoId: pagamento });
    expect(r.status, JSON.stringify(r.body)).toBe(409);
    expect(r.body.erro).toMatchObject({
      codigo: 'RESERVA_DIVERGENTE',
      detalhes: { pagamento_venda_id: pagamento, motivo: 'consumida' },
    });
    expect(await reservas(v.id)).toHaveLength(0);
    expect((await consultarVale(p, v.codigo)).body).toMatchObject({ saldo: '3.00', disponivel: '3.00' });
  });

  it('vale cancelado e vale desconhecido', async () => {
    const p = await novoPonto();
    const v = await valeEmitido(p, '8.00');
    const [c] = await pushOk(p, [
      evento(p, 'vale.cancelado', {
        vales: {
          id: v.id,
          status: 'cancelado',
          cancelado_em: horasAtras(1),
          cancelado_por_id: operador,
          motivo_cancelamento: 'Emitido com o valor errado',
        },
        movimentos_vale: [
          {
            id: uuidv7(),
            vale_id: v.id,
            tipo: 'cancelamento',
            valor: '-8.00',
            venda_id: null,
            pagamento_venda_id: null,
            troca_id: null,
            terminal_id: p.terminal,
            usuario_id: operador,
            ocorrido_em: horasAtras(1),
          },
        ],
        saldo_local_antes: '8.00',
      }),
    ]);
    expect(c).toMatchObject({ status: 'aplicado' });
    const r = await reservar(p, v.id, { valor: '1.00' });
    expect(r.status).toBe(409);
    expect(r.body.erro).toMatchObject({ codigo: 'SALDO_INSUFICIENTE', detalhes: { status: 'cancelado' } });
    const nada = await reservar(p, uuidv7(), { valor: '1.00' });
    expect(nada.status).toBe(404);
    expect(nada.body.erro).toMatchObject({
      codigo: 'NAO_ENCONTRADO',
      detalhes: { vale_id: expect.any(String) },
    });
  });

  it('reserva × push de uma venda com o vale: a reserva espera a trava do vale e vê o saldo que o push baixou', async () => {
    const vendedor = await novoPonto();
    const balcao = await novoPonto();
    const v = await valeEmitido(vendedor, '4.50');
    const c = await conectar(emp.nomeBanco);
    let reserva: Promise<{ status: number; body: Payload }>;
    let push: Promise<Resultado[]>;
    try {
      await c.query('begin');
      await c.query('select id from vales where id = $1 for update', [v.id]);
      // A ordem fixada: o push entra primeiro na fila da linha do vale (preso no `for update` do `travarVales`)...
      push = pushOk(vendedor, [
        evento(vendedor, 'venda.finalizada', venda(vendedor, '4.50', { valeId: v.id }).payload, 3),
      ]);
      await esperarPresos(c, 1, '%from "vales"%for update%');
      // ...e só então a reserva, que tem de ficar presa atrás dele. Quem entra primeiro na fila pega a linha primeiro:
      // com a trava, a reserva lê o vale depois do commit do push (saldo 0,00) e é recusada. Sem a trava, ela leria o
      // saldo de 4,50 antes de parar na chave estrangeira de `reservas_vale` e gravaria a reserva (201).
      reserva = reservar(balcao, v.id, { valor: '3.00' }).then((r) => ({
        status: r.status,
        body: r.body as Payload,
      }));
      await esperarPresos(c, 2);
      await c.query('commit');
    } finally {
      await c.end();
    }
    const [r, [p]] = await Promise.all([reserva!, push!]);
    expect(p, JSON.stringify(p)).toMatchObject({ status: 'aplicado' });
    expect(r.status, JSON.stringify(r.body)).toBe(409);
    expect(r.body).toMatchObject({
      erro: { codigo: 'SALDO_INSUFICIENTE', detalhes: { saldo: '0.00', disponivel: '0.00' } },
    });
    expect(await reservas(v.id)).toHaveLength(0);
    const [vale] = await consultar<{ saldo: string }>(
      emp.nomeBanco,
      'select saldo::text from vales where id = $1',
      [v.id],
    );
    expect(vale!.saldo).toBe('0.00');
  });

  it('a reserva sem em-uso vence na tarefa por minuto (relógio injetado); o em-uso a traz de volta se o saldo cobre', async () => {
    const p = await novoPonto();
    const outro = await novoPonto();
    const v = await valeEmitido(p, '6.00');
    const pagamento = uuidv7();
    const r = await reservar(p, v.id, { valor: '6.00', pagamentoId: pagamento });
    expect(r.status).toBe(201);
    const ttl = new Date(r.body.expira_em).getTime() - Date.now();
    expect(ttl).toBeGreaterThan(9 * 60_000);
    expect(ttl).toBeLessThanOrEqual(10 * 60_000);
    expect((await reservar(outro, v.id, { valor: '1.00' })).status).toBe(409);
    // A tarefa com o relógio 11 min à frente: a reserva vence.
    const tarefa = new ManutencaoOnline(
      amb.servicos.controle,
      amb.servicos.resolvedor,
      amb.servicos.tenancy,
      undefined,
      () => new Date(Date.now() + 11 * 60_000),
    );
    const resumo = await tarefa.executar();
    expect(resumo.reservasExpiradas).toBeGreaterThanOrEqual(1);
    expect((await reservas(v.id))[0]).toMatchObject({ status: 'expirada' });
    // O em-uso da expirada que o disponível ainda cobre a traz de volta (o caixa gravou o pagamento logo antes de a
    // tarefa vencer a reserva): `ativa`, em uso e com os dias do offline, e o saldo volta a ficar segurado.
    const volta = await emUso(p, v.id, pagamento);
    expect(volta.status, JSON.stringify(volta.body)).toBe(200);
    expect(respostaReservaValeSchema.parse(volta.body)).toMatchObject({
      status: 'ativa',
      valor: '6.00',
      disponivel: '0.00',
    });
    expect(volta.body.em_uso_desde).not.toBeNull();
    const diasVolta = (new Date(volta.body.expira_em).getTime() - Date.now()) / 86_400_000;
    expect(diasVolta).toBeGreaterThan(6.9);
    expect(diasVolta).toBeLessThanOrEqual(7);
    expect(await reservas(v.id)).toMatchObject([{ status: 'ativa', em_uso_desde: expect.any(Date) }]);
    expect((await reservar(outro, v.id, { valor: '1.00' })).status).toBe(409);
    // A vencida que a tarefa ainda não pegou (`ativa` com `expira_em` passado) também volta.
    const v3 = await valeEmitido(p, '2.00');
    const pg3 = uuidv7();
    expect((await reservar(p, v3.id, { valor: '2.00', pagamentoId: pg3 })).status).toBe(201);
    await consultar(
      emp.nomeBanco,
      "update reservas_vale set expira_em = now() - interval '1 minute' where pagamento_venda_id = $1",
      [pg3],
    );
    const vencida = await emUso(p, v3.id, pg3);
    expect(vencida.status, JSON.stringify(vencida.body)).toBe(200);
    expect(vencida.body).toMatchObject({ status: 'ativa', disponivel: '0.00' });
    expect((new Date(vencida.body.expira_em).getTime() - Date.now()) / 86_400_000).toBeGreaterThan(6.9);
    // O em-uso da expirada não volta quando o saldo já foi para o outro caixa.
    const v2 = await valeEmitido(p, '6.00');
    const pg2 = uuidv7();
    expect((await reservar(p, v2.id, { valor: '6.00', pagamentoId: pg2 })).status).toBe(201);
    await tarefa.executar();
    expect((await reservas(v2.id))[0]).toMatchObject({ status: 'expirada' });
    expect((await reservar(outro, v2.id, { valor: '6.00' })).status).toBe(201);
    const tarde = await emUso(p, v2.id, pg2);
    expect(tarde.status).toBe(409);
    expect(tarde.body.erro).toMatchObject({ codigo: 'SALDO_INSUFICIENTE' });
  });

  it('em-uso pela rota e pelo heartbeat: a reserva vale pdv.dias_max_offline (7 dias nula) e a tarefa não a vence', async () => {
    const p = await novoPonto();
    const v = await valeEmitido(p, '9.00');
    const [pg1, pg2, pg3] = [uuidv7(), uuidv7(), uuidv7()];
    for (const pg of [pg1, pg2, pg3])
      expect((await reservar(p, v.id, { valor: '3.00', pagamentoId: pg })).status).toBe(201);
    const uso = await emUso(p, v.id, pg1);
    expect(uso.status, JSON.stringify(uso.body)).toBe(200);
    expect(uso.body.em_uso_desde).not.toBeNull();
    const dias = (new Date(uso.body.expira_em).getTime() - Date.now()) / 86_400_000;
    expect(dias).toBeGreaterThan(6.9);
    expect(dias).toBeLessThanOrEqual(7);
    // O heartbeat informa o pg2 (o PUT que falhou); o de outro terminal não estende nada.
    const outro = await novoPonto();
    const hbOutro = await amb
      .http()
      .post('/sync/heartbeat')
      .set(cabecalhos(outro.token))
      .send({ reservas_vale_em_uso: [pg3] });
    expect(hbOutro.status).toBe(200);
    const hb = await amb
      .http()
      .post('/sync/heartbeat')
      .set(cabecalhos(p.token))
      .send({ reservas_vale_em_uso: [pg2] });
    expect(hb.status, JSON.stringify(hb.body)).toBe(200);
    const linhas = new Map((await reservas(v.id)).map((r) => [r.pagamento_venda_id, r]));
    expect(linhas.get(pg2)!.em_uso_desde).not.toBeNull();
    expect(linhas.get(pg3)!.em_uso_desde).toBeNull();
    // A pdv.dias_max_offline da loja vale (2 dias).
    const loja4 = await criarLoja(emp.nomeBanco, 4, 'Loja 4 - Dois dias');
    await consultar(
      emp.nomeBanco,
      `insert into configuracoes (escopo, loja_id, chave, valor) values ('loja', $1, 'pdv.dias_max_offline', '2'::jsonb)`,
      [loja4],
    );
    const p4 = await novoPonto(loja4, 4);
    const pg4 = uuidv7();
    expect((await reservar(p4, v.id, { valor: '0.50', pagamentoId: pg4 })).status).toBe(409);
    const v4 = await valeEmitido(p4, '1.00');
    expect((await reservar(p4, v4.id, { valor: '0.50', pagamentoId: pg4 })).status).toBe(201);
    const uso4 = await emUso(p4, v4.id, pg4);
    const dias4 = (new Date(uso4.body.expira_em).getTime() - Date.now()) / 86_400_000;
    expect(dias4).toBeGreaterThan(1.9);
    expect(dias4).toBeLessThanOrEqual(2);
    // A tarefa 11 min à frente vence só a reserva sem em-uso.
    await new ManutencaoOnline(
      amb.servicos.controle,
      amb.servicos.resolvedor,
      amb.servicos.tenancy,
      undefined,
      () => new Date(Date.now() + 11 * 60_000),
    ).executar();
    const depois = new Map((await reservas(v.id)).map((r) => [r.pagamento_venda_id, r.status]));
    expect([depois.get(pg1), depois.get(pg2), depois.get(pg3)]).toEqual(['ativa', 'ativa', 'expirada']);
    // O em-uso de outro terminal é a mesma 404 da reserva que não existe.
    const alheio = await emUso(outro, v.id, pg1);
    expect(alheio.status).toBe(404);
    expect(alheio.body.erro).toMatchObject({ detalhes: { pagamento_venda_id: pg1 } });
  });

  it('DELETE libera a reserva ativa (o saldo volta); a liberada não volta pelo em-uso, só pelo reservar', async () => {
    const p = await novoPonto();
    const v = await valeEmitido(p, '7.00');
    const pg = uuidv7();
    const vendaId = uuidv7();
    expect((await reservar(p, v.id, { valor: '7.00', vendaId, pagamentoId: pg })).status).toBe(201);
    const r = await liberar(p, v.id, pg);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ status: 'liberada', disponivel: '7.00' });
    // O DELETE repetido (outro id) devolve o estado, sem erro.
    expect((await liberar(p, v.id, pg)).body).toMatchObject({ status: 'liberada' });
    const uso = await emUso(p, v.id, pg);
    expect(uso.status).toBe(409);
    expect(uso.body.erro).toMatchObject({ codigo: 'RESERVA_DIVERGENTE', detalhes: { motivo: 'liberada' } });
    // O mesmo pagamento (o caixa lançou o vale de novo) refaz a liberada pelo `reservar`: a mesma linha, `ativa`.
    const refeita = await reservar(p, v.id, { valor: '6.00', vendaId, pagamentoId: pg });
    expect(refeita.status, JSON.stringify(refeita.body)).toBe(201);
    expect(refeita.body).toMatchObject({
      status: 'ativa',
      valor: '6.00',
      em_uso_desde: null,
      disponivel: '1.00',
    });
    expect(await reservas(v.id)).toMatchObject([{ pagamento_venda_id: pg, status: 'ativa', valor: '6.00' }]);
    expect((await liberar(p, v.id, uuidv7())).status).toBe(404);
  });

  it('a mesma requisição (mesmo X-Requisicao-Id) em sequência e ao mesmo tempo: uma reserva, a mesma resposta', async () => {
    const p = await novoPonto();
    const v = await valeEmitido(p, '10.00');
    const pedido = { valor: '4.00', vendaId: uuidv7(), pagamentoId: uuidv7(), requisicaoId: uuidv7() };
    const a = await reservar(p, v.id, pedido);
    const b = await reservar(p, v.id, pedido);
    expect([a.status, b.status]).toEqual([201, 201]);
    expect(b.body).toEqual(a.body);
    expect(b.headers['x-genesis-resposta-repetida']).toBe('1');
    // Os 4 dígitos ficam fora do resumo gravado (um SHA-256 sem custo, ao lado da resposta: 10.000 tentativas os
    // achariam sem o PBKDF2, D96); a repetição com outro código devolve a reserva já feita, sem efeito novo.
    const [linha] = await consultar<{ corpo_sha256: string }>(
      emp.nomeBanco,
      'select corpo_sha256 from requisicoes_terminal where terminal_id = $1 and requisicao_id = $2',
      [p.terminal, pedido.requisicaoId],
    );
    const corpoSemDigitos = {
      venda_id: pedido.vendaId,
      pagamento_venda_id: pedido.pagamentoId,
      valor: pedido.valor,
    };
    expect(linha!.corpo_sha256).toBe(
      resumoPedidoOnline({ parametros: { id: v.id }, corpo: corpoSemDigitos }),
    );
    const outroCodigo = await reservar(p, v.id, { ...pedido, conferencia: '1111' });
    expect(outroCodigo.status).toBe(201);
    expect(outroCodigo.body).toEqual(a.body);
    expect(outroCodigo.headers['x-genesis-resposta-repetida']).toBe('1');
    expect(await auditorias('vale_conferencia_recusada', v.id)).toHaveLength(0);
    // Ao mesmo tempo, outro pedido.
    const pedido2 = { valor: '5.00', vendaId: uuidv7(), pagamentoId: uuidv7(), requisicaoId: uuidv7() };
    const [x, y] = await Promise.all([reservar(p, v.id, pedido2), reservar(p, v.id, pedido2)]);
    expect([x.status, y.status]).toEqual([201, 201]);
    expect(y.body).toEqual(x.body);
    expect(await reservas(v.id)).toHaveLength(2);
    // O mesmo id com outro valor é bug do caixa.
    const divergente = await reservar(p, v.id, { ...pedido, valor: '1.00' });
    expect(divergente.status).toBe(422);
    expect(divergente.body.erro).toMatchObject({ codigo: 'REQUISICAO_DIVERGENTE' });
  });
});

describe('conferência de 4 dígitos na reserva online (D96, D214)', () => {
  it('ausente e errada: 422 CONFERENCIA_INVALIDA, sem reserva, com a auditoria (nunca os dígitos)', async () => {
    const p = await novoPonto();
    const v = await valeEmitido(p, '20.00');
    const ausente = await reservar(p, v.id, { valor: '5.00', conferencia: null });
    expect(ausente.status).toBe(422);
    expect(ausente.body.erro).toMatchObject({ codigo: 'CONFERENCIA_INVALIDA', detalhes: { vale_id: v.id } });
    const errada = await reservar(p, v.id, { valor: '5.00', conferencia: '1111' });
    expect(errada.status).toBe(422);
    semResumo(errada.body);
    expect(await reservas(v.id)).toHaveLength(0);
    const auds = await auditorias('vale_conferencia_recusada', v.id);
    expect(auds.map((a) => a.depois.motivo)).toEqual(['ausente', 'errada']);
    expect(auds[1]).toMatchObject({
      terminal_id: p.terminal,
      depois: { codigo_vale: v.codigo, erros_vale: 1 },
    });
    expect(JSON.stringify(auds)).not.toContain('1111');
    // Os dígitos certos reservam.
    expect((await reservar(p, v.id, { valor: '5.00' })).status).toBe(201);
  });

  it('5 erros no vale: 429 LIMITE_TAXA com Retry-After, mesmo com os dígitos certos; a auditoria gravada, a reserva não', async () => {
    const p = await novoPonto();
    const v = await valeEmitido(p, '20.00');
    for (const digitos of ['0001', '0002', '0003', '0004', '0005']) {
      expect((await reservar(p, v.id, { valor: '1.00', conferencia: digitos })).status).toBe(422);
    }
    const bloqueada = await reservar(p, v.id, { valor: '1.00' });
    expect(bloqueada.status).toBe(429);
    expect(bloqueada.body.erro).toMatchObject({ codigo: 'LIMITE_TAXA', detalhes: { escopo: 'vale' } });
    const espera = Number(bloqueada.headers['retry-after']);
    expect(espera).toBeGreaterThan(14 * 60);
    expect(espera).toBeLessThanOrEqual(15 * 60);
    expect(await reservas(v.id)).toHaveLength(0);
    const auds = await auditorias('vale_conferencia_recusada', v.id);
    expect(auds.map((a) => a.depois.motivo)).toEqual([
      'errada',
      'errada',
      'errada',
      'errada',
      'errada',
      'limite',
    ]);
    // Outro vale do mesmo caixa ainda passa (o terminal tem 5 de 10).
    const outro = await valeEmitido(p, '3.00');
    expect((await reservar(p, outro.id, { valor: '1.00' })).status).toBe(201);
  });

  it('10 erros no terminal (em vales diferentes): 429 no terminal; outro terminal segue', async () => {
    const p = await novoPonto();
    const vales = [await valeEmitido(p, '5.00'), await valeEmitido(p, '5.00'), await valeEmitido(p, '5.00')];
    let n = 0;
    for (const v of vales) {
      for (let i = 0; i < 4 && n < 10; i++, n++) {
        expect((await reservar(p, v.id, { valor: '1.00', conferencia: '9999' })).status).toBe(422);
      }
    }
    const novo = await valeEmitido(p, '5.00');
    const bloqueada = await reservar(p, novo.id, { valor: '1.00' });
    expect(bloqueada.status).toBe(429);
    expect(bloqueada.body.erro).toMatchObject({ codigo: 'LIMITE_TAXA', detalhes: { escopo: 'terminal' } });
    expect(await auditorias('vale_conferencia_recusada', novo.id)).toMatchObject([
      { depois: { motivo: 'limite' } },
    ]);
    const outro = await novoPonto();
    expect((await reservar(outro, novo.id, { valor: '1.00' })).status).toBe(201);
  });
});

describe('estado da venda e busca para a troca (F3-B45; D143 item 6, D222, D223, F3-Q23)', () => {
  it('estado: só a venda do próprio caixa; de outro caixa ou ainda não recebida, 404 com detalhes.venda_id', async () => {
    const p = await novoPonto();
    const outro = await novoPonto();
    const v = await vendaGravada(p, '12.00', { cpf: '52998224725', quantidade: '2.000' });
    const r = await amb.http().get(`/sync/consultas/vendas/${v.id}/estado`).set(cabecalhos(p.token));
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(respostaEstadoVendaSchema.parse(r.body)).toMatchObject({
      venda_id: v.id,
      status: 'finalizada',
      devolucao: 'nenhuma',
      cancelada_em: null,
      itens: [{ sequencia: 1, quantidade: '2.000', quantidade_devolvida: '0.000', cancelado: false }],
    });
    // Sem dado de cliente.
    expect(JSON.stringify(r.body)).not.toContain('52998224725');
    for (const [ponto, id] of [
      [outro, v.id],
      [p, uuidv7()],
    ] as const) {
      const n = await amb.http().get(`/sync/consultas/vendas/${id}/estado`).set(cabecalhos(ponto.token));
      expect(n.status).toBe(404);
      expect(n.body.erro).toMatchObject({ codigo: 'NAO_ENCONTRADO', detalhes: { venda_id: id } });
    }
  });

  it('busca pelo cupom de troca e pelo número, de outra loja; o número sem loja e caixa é 400', async () => {
    const p2 = await novoPonto(loja2, 2);
    const balcao = await novoPonto();
    const v = await vendaGravada(p2, '15.00');
    const porCt = await amb
      .http()
      .get('/sync/consultas/vendas/busca')
      .query({ codigo_ct: montarCupomTroca(2, p2.numero, v.numero) })
      .set(cabecalhos(balcao.token));
    expect(porCt.status, JSON.stringify(porCt.body)).toBe(200);
    const corpo = respostaBuscaVendasSchema.parse(porCt.body);
    expect(corpo.vendas).toMatchObject([
      {
        id: v.id,
        loja_codigo: 2,
        numero_caixa: p2.numero,
        numero: v.numero,
        total: '15.00',
        itens: [{ valor_liquido: '15.00' }],
      },
    ]);
    expect(JSON.stringify(porCt.body)).not.toMatch(/custo/);
    expect(corpo.vendas[0]!.baixa_interna).toBe(false);
    // A baixa interna (F3-B52) vem marcada: o caixa recusa a troca dela.
    const baixa = await vendaGravada(p2, '7.00', { baixaInterna: true });
    const daBaixa = await amb
      .http()
      .get('/sync/consultas/vendas/busca')
      .query({ loja: 2, caixa: p2.numero, numero: baixa.numero })
      .set(cabecalhos(balcao.token));
    expect(daBaixa.status, JSON.stringify(daBaixa.body)).toBe(200);
    expect(respostaBuscaVendasSchema.parse(daBaixa.body).vendas).toMatchObject([
      { id: baixa.id, baixa_interna: true },
    ]);
    // F3-B52b (README da API › decisão 278): a busca usa a condição única (`baixaInterna`), em que na venda finalizada
    // só o pagamento aprovado conta. Os dois casos que mudaram em relação à consulta própria de antes (o `bool_and`
    // sobre os aprovados e os estornados), montados direto no banco (o caixa não grava pagamento estornado em venda
    // finalizada: o desfeito durante a venda fica `cancelado`): com um pagamento comum estornado e a baixa aprovada, a
    // venda sai marcada (antes, não); só com o `consumo_interno` estornado, sem aprovado, não sai (antes, sim).
    const busca = async (numero: number) =>
      respostaBuscaVendasSchema.parse(
        (
          await amb
            .http()
            .get('/sync/consultas/vendas/busca')
            .query({ loja: 2, caixa: p2.numero, numero })
            .set(cabecalhos(balcao.token))
        ).body,
      ).vendas;
    const comEstornado = await vendaGravada(p2, '6.00', { baixaInterna: true });
    const estornado = await consultar(
      emp.nomeBanco,
      `insert into pagamentos_venda
       select (jsonb_populate_record(null::pagamentos_venda, to_jsonb(p) || jsonb_build_object(
                 'id', $2::uuid, 'sequencia', 2, 'forma_pagamento_id', $3::uuid, 'descricao_forma', 'Dinheiro',
                 'meio_pagamento_fiscal', '01', 'tipo_forma', 'dinheiro', 'status', 'estornado'))).*
         from pagamentos_venda p where p.venda_id = $1
       returning id`,
      [comEstornado.id, uuidv7(), dinheiro],
    );
    expect(estornado).toHaveLength(1);
    expect(await busca(comEstornado.numero)).toMatchObject([{ id: comEstornado.id, baixa_interna: true }]);
    const soEstornada = await vendaGravada(p2, '5.00', { baixaInterna: true });
    await consultar(emp.nomeBanco, "update pagamentos_venda set status = 'estornado' where venda_id = $1", [
      soEstornada.id,
    ]);
    expect(await busca(soEstornada.numero)).toMatchObject([{ id: soEstornada.id, baixa_interna: false }]);
    const porNumero = await amb
      .http()
      .get('/sync/consultas/vendas/busca')
      .query({ loja: 2, caixa: p2.numero, numero: v.numero })
      .set(cabecalhos(balcao.token));
    expect(porNumero.body.vendas.map((x: { id: string }) => x.id)).toEqual([v.id]);
    // A venda de outra loja sai sem o cliente (revisão de segurança do PR-25); a da própria loja, com ele.
    const cpf = '98765432100';
    const [{ id: cliente }] = (await consultar<{ id: string }>(
      emp.nomeBanco,
      "insert into pessoas (nome, tipo, cpf_cnpj) values ('Cliente de outra loja', 'PF', $1) returning id",
      [cpf],
    )) as [{ id: string }];
    const comCliente = await vendaGravada(p2, '12.00', { cpf, clienteId: cliente });
    for (const query of [
      { loja: 2, caixa: p2.numero, numero: comCliente.numero },
      { codigo_ct: montarCupomTroca(2, p2.numero, comCliente.numero) },
    ]) {
      const deOutra = await amb
        .http()
        .get('/sync/consultas/vendas/busca')
        .query(query)
        .set(cabecalhos(balcao.token));
      expect(deOutra.status, JSON.stringify(deOutra.body)).toBe(200);
      expect(deOutra.body.vendas).toMatchObject([
        { id: comCliente.id, cliente_id: null, cpf_cnpj_nota: null },
      ]);
      const daPropria = await amb
        .http()
        .get('/sync/consultas/vendas/busca')
        .query(query)
        .set(cabecalhos(p2.token));
      expect(daPropria.body.vendas).toMatchObject([
        { id: comCliente.id, cliente_id: cliente, cpf_cnpj_nota: mascararDocumento(cpf) },
      ]);
    }
    const semLoja = await amb
      .http()
      .get('/sync/consultas/vendas/busca')
      .query({ numero: v.numero })
      .set(cabecalhos(balcao.token));
    expect(semLoja.status).toBe(400);
    expect(semLoja.body.erro).toMatchObject({ codigo: 'REQUISICAO_INVALIDA' });
    const nenhuma = await amb
      .http()
      .get('/sync/consultas/vendas/busca')
      .query({ loja: 2, caixa: p2.numero, numero: 999_999 })
      .set(cabecalhos(balcao.token));
    expect(nenhuma.body).toMatchObject({ vendas: [], truncado: false });
  });

  it('busca por CPF: a nota e o cliente cadastrado, na janela; o documento mascarado na resposta e na auditoria; 429', async () => {
    const cpf = '11144477735';
    const [{ id: cliente }] = (await consultar<{ id: string }>(
      emp.nomeBanco,
      "insert into pessoas (nome, tipo, cpf_cnpj) values ('Cliente do vale', 'PF', $1) returning id",
      [cpf],
    )) as [{ id: string }];
    const p = await novoPonto();
    const p2 = await novoPonto(loja2, 2);
    const daNota = await vendaGravada(p, '10.00', { cpf });
    const doCliente = await vendaGravada(p2, '20.00', { clienteId: cliente });
    const antiga = await vendaGravada(p, '30.00', { cpf, finalizadaHorasAtras: 24 * 3 });
    await vendaGravada(p, '40.00', { cpf: '52998224725' });
    const operadorInformado = operador;
    const r = await amb
      .http()
      .get('/sync/consultas/vendas/busca')
      .query({ cpf: '111.444.777-35', operador_id: operadorInformado })
      .set(cabecalhos(p.token));
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const corpo = respostaBuscaVendasSchema.parse(r.body);
    expect(new Set(corpo.vendas.map((x) => x.id))).toEqual(new Set([daNota.id, doCliente.id, antiga.id]));
    expect(corpo.vendas.find((x) => x.id === daNota.id)!.cpf_cnpj_nota).toBe('***.444.777-**');
    expect(JSON.stringify(r.body)).not.toContain(cpf);
    const [aud] = await auditorias('consulta_cliente');
    expect(aud).toMatchObject({
      terminal_id: p.terminal,
      depois: { documento: '***.444.777-**', encontradas: 3, operador_informado_id: operadorInformado },
    });
    expect(JSON.stringify(aud)).not.toContain(cpf);
    // A janela da loja do terminal: com 1 dia, a venda de 3 dias atrás fica fora.
    await consultar(
      emp.nomeBanco,
      `insert into configuracoes (escopo, loja_id, chave, valor) values ('loja', $1, 'pdv.dias_validade_cupom_troca', '1'::jsonb)`,
      [loja2],
    );
    const curta = await amb
      .http()
      .get('/sync/consultas/vendas/busca')
      .query({ cpf })
      .set(cabecalhos(p2.token));
    expect(new Set(curta.body.vendas.map((x: { id: string }) => x.id))).toEqual(
      new Set([daNota.id, doCliente.id]),
    );
    // Nada na janela: vazio.
    const vazio = await amb
      .http()
      .get('/sync/consultas/vendas/busca')
      .query({ cpf: '39053344705' })
      .set(cabecalhos(p2.token));
    expect(vazio.body).toMatchObject({ vendas: [], truncado: false });
    // O cliente excluído não religa o histórico pelo documento (só a nota fica).
    await consultar(emp.nomeBanco, 'update pessoas set excluido_em = now() where id = $1', [cliente]);
    const semCliente = await amb
      .http()
      .get('/sync/consultas/vendas/busca')
      .query({ cpf })
      .set(cabecalhos(p2.token));
    expect(semCliente.body.vendas.map((x: { id: string }) => x.id)).toEqual([daNota.id]);
    // O limite por terminal da busca por cliente (10 por minuto): o 11º é 429.
    const limite = await novoPonto();
    const respostas = [];
    for (let i = 0; i < 11; i++) {
      respostas.push(
        (await amb.http().get('/sync/consultas/vendas/busca').query({ cpf }).set(cabecalhos(limite.token)))
          .status,
      );
    }
    expect(respostas.slice(0, 10).every((s) => s === 200)).toBe(true);
    expect(respostas[10]).toBe(429);
  });

  it('busca por CPF com mais de 20 vendas na janela: 20 na resposta, truncado e a auditoria com o corte', async () => {
    const cpf = '12345678909';
    const p = await novoPonto();
    // 21 vendas com o mesmo CPF na nota, dentro da janela, em um lote só.
    const eventos = Array.from({ length: 21 }, (_, i) =>
      evento(p, 'venda.finalizada', venda(p, '1.00', { cpf, finalizadaHorasAtras: 1 + i }).payload, 3),
    );
    const resultados = await pushOk(p, eventos);
    expect(
      resultados.every((x) => x.status === 'aplicado'),
      JSON.stringify(resultados),
    ).toBe(true);
    const r = await amb.http().get('/sync/consultas/vendas/busca').query({ cpf }).set(cabecalhos(p.token));
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const corpo = respostaBuscaVendasSchema.parse(r.body);
    expect(corpo.vendas).toHaveLength(20);
    expect(corpo.truncado).toBe(true);
    const auds = (await auditorias('consulta_cliente')).filter(
      (a) => a.depois.documento === '***.456.789-**',
    );
    expect(auds).toMatchObject([{ terminal_id: p.terminal, depois: { encontradas: 20, truncado: true } }]);
  });

  it('outra empresa: o vale e a venda da primeira não existem para o terminal dela', async () => {
    const p = await novoPonto();
    const v = await valeEmitido(p, '5.00');
    const venda1 = await vendaGravada(p, '5.00');
    const estranho = await novoPonto(
      (await consultar<{ id: string }>(outraEmp.nomeBanco, 'select id from lojas where codigo = 1'))[0]!.id,
      1,
      outraEmp,
    );
    expect((await consultarVale(estranho, v.codigo)).status).toBe(404);
    expect((await reservar(estranho, v.id, { valor: '1.00' })).status).toBe(404);
    expect(
      (await amb.http().get(`/sync/consultas/vendas/${venda1.id}/estado`).set(cabecalhos(estranho.token)))
        .status,
    ).toBe(404);
    const busca = await amb
      .http()
      .get('/sync/consultas/vendas/busca')
      .query({ codigo_ct: montarCupomTroca(1, p.numero, venda1.numero) })
      .set(cabecalhos(estranho.token));
    expect(busca.body).toMatchObject({ vendas: [] });
  });
});
