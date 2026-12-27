/**
 * Comodato na nuvem (Fase 3, F3-B39; PDV 10.12; MD 3.5.4, 3.5.6, 3.5.7; SYNC 9.7, 9.26, 10.2, 10.4; D200 a D204), pelo
 * push real: a conta da loja (6 cheias, 4 cascos trazidos e 2 emprestados → os vazios sobem 4, o casco sai do tipo
 * padrão, o saldo do cliente 2 desce no pull de `pessoas`; a baixa dos 2 leva os vazios a 6 e o saldo a 0); a ordem
 * inversa entre dois caixas (o alerta aberto enquanto negativo e fechado depois) e as baixas concorrentes; a repetição
 * do evento; o cancelamento pelo caixa e pelo ERP com a chave dos vazios ligada e desligada (o empréstimo volta nos
 * quatro); o cancelamento depois da baixa (saldo negativo com o alerta); o casco que não controla estoque; o cliente
 * mesclado; a compensação do "Definir"; a v1 e a v2 com `emprestados` e a v1 com `baixa_comodato` recusadas no push e
 * no Reprocessar, o destino `vale` com o vale fora do contrato recusado na v2 (o bem formado está no
 * `vasilhame-vale-eventos.test.ts`, F3-B49), e as versões novas em `versoes_schema` desde o F3-B53; a
 * relevância `comodato` (a pessoa continua descendo na loja 2 depois de a `compra` expirar, a linha sai com o saldo 0
 * e a expiração diária tira a linha órfã); a exclusão da pessoa (recusada com saldo positivo, aceita com o negativo) e
 * o empréstimo que chega depois dela (o alerta da pessoa excluída); e o `recalcular-saldos` idêntico com a divergência
 * forçada e a linha de saldo faltante corrigidas. No fim, o razão das empresas idêntico. Cada teste usa caixas e
 * produtos próprios: roda sozinho (`-t`) e em qualquer ordem.
 */
import { createHash, generateKeyPairSync, type KeyObject } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
  CONTRATOS_EVENTOS,
  jcs,
  respostaPullSchema,
  respostaPushSchema,
  VERSAO_PDV_LE_STATUS_VENDA,
  type Ativar,
} from '@genesis/shared';
import { drizzle, type NodePgClient } from 'drizzle-orm/node-postgres';
import { uuidv7 } from 'uuidv7';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ExpiracaoRelevancia } from '../../src/pessoas/expiracao-relevancia.js';
import { lancarComodato } from '../../src/estoques/comodato.js';
import { corrigirDivergencias, projecaoIdentica, verificarSaldos } from '../../src/estoques/recalcular.js';
import type { DbEmpresa } from '../../src/tenancy/tenancy.js';
import { versoesSchemaAceitas } from '../../src/sync/eventos.js';
import {
  conectar,
  consultar,
  criarAmbiente,
  criarLoja,
  type Ambiente,
  type EmpresaTeste,
} from './ambiente.js';
import { conferirRazaoDasEmpresas } from './razao.js';

const FIXTURES = new URL('../../../../packages/shared/testes/sync/', import.meta.url);
const ATIVAR = JSON.parse(readFileSync(new URL('ativar.requisicao.json', FIXTURES), 'utf8')) as Ativar;

let amb: Ambiente;
let emp: EmpresaTeste;
let loja: string;
let loja2: string;
let estoqueLoja: string;
let tokenAdmin: string;
let operador: string;
let dinheiro: string;
let un: string;
let tipoPadrao: string;
let tipoVazio: string;

type Payload = Record<string, unknown>;

const spki = (k: KeyObject) => k.export({ type: 'spki', format: 'der' }).toString('base64');
const bearer = () => ({ Authorization: `Bearer ${tokenAdmin}` });
const agora = () => new Date().toISOString();
const horasAtras = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();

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
  venda: number;
  sessao: string;
}

let numeroCaixa = 0;

/** Um caixa com o terminal ativado pelo `/sync/ativar` real e a sessão aberta (há 5 h). */
async function novoPonto(lojaDoPonto = loja): Promise<Ponto> {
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
    caixa,
    numero,
    terminal: r.body.terminal_id,
    token: r.body.token,
    seq: 0,
    venda: 0,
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
  // Online, sem pendências e na versão que lê a projeção: o cancelamento pelo ERP não pede confirmação.
  await consultar(
    emp.nomeBanco,
    `update terminais set ultimo_contato_em = now(), eventos_pendentes = 0, versao_app = $2,
            vendas_cancelamento_pendente = '{}'::uuid[]
      where id = $1`,
    [p.terminal, VERSAO_PDV_LE_STATUS_VENDA],
  );
  return p;
}

const linhaDoPonto = (p: Ponto) => ({
  loja_id: p.loja,
  caixa_id: p.caixa,
  numero_caixa: p.numero,
  terminal_id: p.terminal,
});

/** Envelope do contrato (C4) na `versao` dada; as dependências a nuvem recalcula do payload (SYNC 8.5). */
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

interface Cascos {
  casco: string;
  devolvidos?: number;
  emprestados?: number;
  pessoa: string | null;
}

/** Uma venda finalizada de `quantidade` do `produto` com o bloco `vasilhames`, paga em dinheiro. */
function venda(
  p: Ponto,
  produto: string,
  quantidade: string,
  cascos: Cascos[],
  opcoes: { finalizadaEm?: string } = {},
) {
  const id = uuidv7();
  const numero = ++p.venda;
  const finalizada = opcoes.finalizadaEm ?? horasAtras(1);
  const valor = (5 * Number(quantidade)).toFixed(2);
  return {
    vendas: {
      id,
      numero,
      numero_exibicao: `L01-C${String(p.numero).padStart(2, '0')}-${String(numero).padStart(6, '0')}`,
      ...linhaDoPonto(p),
      sessao_caixa_id: p.sessao,
      tipo: 'pdv',
      status: 'finalizada',
      dia_operacional: '2026-12-24',
      operador_id: operador,
      cliente_id: null,
      subtotal_bruto: valor,
      total: valor,
      iniciada_em: finalizada,
      finalizada_em: finalizada,
    },
    itens_venda: [
      {
        id: uuidv7(),
        venda_id: id,
        sequencia: 1,
        produto_id: produto,
        descricao: 'CERVEJA RETORNAVEL',
        unidade: 'UN',
        quantidade,
        preco_tabela: '5.0000',
        preco_unitario: '5.0000',
        valor_bruto: valor,
        valor_liquido: valor,
        incluido_em: finalizada,
        componentes_estoque: [],
      },
    ],
    pagamentos_venda: [
      {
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
    vasilhames: cascos.map((c) => ({
      produto_vasilhame_id: c.casco,
      devolvidos: c.devolvidos ?? 0,
      vendidos: 0,
      emprestados: c.emprestados ?? 0,
      pessoa_id: c.pessoa,
    })),
  };
}

type Venda = ReturnType<typeof venda>;

/** A devolução avulsa de `quantidade` cascos (`vasilhame.movimentado`), `baixa_comodato` por padrão. */
function devolucao(
  p: Ponto,
  casco: string,
  quantidade: string,
  pessoa: string | null,
  destino = 'baixa_comodato',
) {
  return {
    movimentos_vasilhame: {
      id: uuidv7(),
      sessao_caixa_id: p.sessao,
      ...linhaDoPonto(p),
      operador_id: operador,
      pessoa_id: pessoa,
      produto_vasilhame_id: casco,
      quantidade,
      destino,
      vale_id: null,
      ocorrido_em: horasAtras(0.5),
    },
    vales: [],
    movimentos_vale: [],
  };
}

/** Forma A (SYNC 9.9 A) no caixa: devolvida em dinheiro, com o `estorno_venda` do total na gaveta. */
function cancelamentoDoCaixa(p: Ponto, v: Venda) {
  const canceladaEm = agora();
  return {
    vendas: {
      id: v.vendas.id,
      status: 'cancelada',
      cancelada_em: canceladaEm,
      cancelada_por_id: operador,
      cancelamento_autorizado_por_id: operador,
      motivo_cancelamento: 'Cliente desistiu da compra depois de pagar',
      cancelamento_origem: 'pdv',
    },
    sessao_caixa_cancelamento_id: p.sessao,
    pagamentos_venda: v.pagamentos_venda.map((pg) => ({
      id: pg.id,
      status: 'estornado',
      estorno: 'dinheiro_devolvido',
    })),
    movimentos_caixa: [
      {
        id: uuidv7(),
        sessao_caixa_id: p.sessao,
        ...linhaDoPonto(p),
        tipo: 'estorno_venda',
        forma_pagamento_id: dinheiro,
        valor: v.vendas.total,
        operador_id: operador,
        quem_retira_usuario_id: null,
        quem_retira_nome: null,
        observacao: `Estorno da venda ${v.vendas.numero_exibicao}`,
        inf_adicionais: null,
        ocorrido_em: canceladaEm,
        autorizado_por_id: operador,
        troca_id: null,
      },
    ],
    transacoes_tef: [] as Payload[],
  };
}

async function criarProduto(corpo: Record<string, unknown>): Promise<string> {
  const r = await amb
    .http()
    .post('/api/produtos')
    .set(bearer())
    .send({ unidadeId: un, precoVenda: '5', precoCusto: '2', ...corpo });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body.id as string;
}

/** Um casco (que controla estoque, salvo `controlaEstoque: false`) e a cerveja retornável dele. */
async function cascoECheio(nome: string, extraCasco: Record<string, unknown> = {}) {
  const casco = await criarProduto({
    nome: `CASCO ${nome}`,
    tipo: 'vasilhame',
    precoVenda: '1,50',
    precoCusto: '1',
    ...extraCasco,
  });
  const cheio = await criarProduto({
    nome: `CERV ${nome}`,
    precoVenda: '5',
    vasilhameProdutoId: casco,
    vasilhameQuantidade: 1,
  });
  return { casco, cheio };
}

async function efetivar(id: string) {
  const atual = await amb.http().get(`/api/acertos/${id}`).set(bearer());
  const r = await amb
    .http()
    .post(`/api/acertos/${id}/efetivar`)
    .set(bearer())
    .send({ versao: atual.body.versao });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
}

/** Saldo por um acerto (Entrada: lança na efetivação; Definir: na data da contagem, há `horas`). */
async function acerto(tipoAjuste: 'entrada' | 'definir', itens: Array<[string, string]>, horas = 3) {
  const a = await amb
    .http()
    .post('/api/acertos')
    .set(bearer())
    .send({
      estoqueId: estoqueLoja,
      tipoAjuste,
      dataContagem: horasAtras(horas),
      motivo: 'Saldo inicial',
      itens: itens.map(([produtoId, quantidade]) => ({
        produtoId,
        quantidade,
        ...(tipoAjuste === 'entrada' ? { custoUnitario: '2' } : {}),
      })),
    });
  expect(a.status, JSON.stringify(a.body)).toBe(201);
  await efetivar(a.body.id as string);
}

async function saldo(produto: string, tipo = tipoPadrao) {
  const [s] = await consultar<{ quantidade: string }>(
    emp.nomeBanco,
    `select quantidade::text from saldos_estoque
      where estoque_id = $1 and produto_id = $2 and tipo_estoque_id = $3`,
    [estoqueLoja, produto, tipo],
  );
  return s ? Number(s.quantidade) : 0;
}

async function comodato(pessoa: string, casco: string) {
  const [s] = await consultar<{ quantidade: string }>(
    emp.nomeBanco,
    'select quantidade::text from saldos_vasilhame_pessoas where pessoa_id = $1 and produto_vasilhame_id = $2',
    [pessoa, casco],
  );
  return s ? Number(s.quantidade) : null;
}

const lancamentos = (pessoa: string, casco: string) =>
  consultar<{ tipo: string; quantidade: string; documento_tipo: string; estorno_de_id: string | null }>(
    emp.nomeBanco,
    `select tipo, quantidade::text, documento_tipo, estorno_de_id from movimentos_comodato
      where pessoa_id = $1 and produto_vasilhame_id = $2 order by id`,
    [pessoa, casco],
  );

const movimentosDaVenda = (vendaId: string) =>
  consultar<{
    id: string;
    tipo_movimento: string;
    quantidade: string;
    tipo_estoque_id: string;
    produto_id: string;
  }>(
    emp.nomeBanco,
    `select id, tipo_movimento, quantidade::text, tipo_estoque_id, produto_id from movimentos_estoque
      where documento_tipo = 'venda' and documento_id = $1 order by seq_lancamento`,
    [vendaId],
  );

const chaveAlerta = (pessoa: string, casco: string, tipo = 'negativo') =>
  `vasilhame_comodato_${tipo}:${pessoa}:${casco}`;
const alertas = (pessoa: string, casco: string) =>
  consultar<{ resolvido_em: Date | null; resolucao: string | null }>(
    emp.nomeBanco,
    `select resolvido_em, resolucao from alertas
      where tipo = 'VASILHAME_COMODATO_NEGATIVO' and chave_deduplicacao = $1 order by criado_em`,
    [chaveAlerta(pessoa, casco)],
  );
const alertasPessoaExcluida = (pessoa: string, casco: string) =>
  consultar<{ resolvido_em: Date | null; resolucao: string | null; mensagem: string }>(
    emp.nomeBanco,
    `select resolvido_em, resolucao, mensagem from alertas
      where tipo = 'VASILHAME_COMODATO_PESSOA_EXCLUIDA' and chave_deduplicacao = $1 order by criado_em`,
    [chaveAlerta(pessoa, casco, 'pessoa_excluida')],
  );

/** Os movimentos de estoque de uma devolução avulsa (o movimento é o documento). */
const movimentosDaDevolucao = (movimentoId: string) =>
  consultar<{ id: string }>(
    emp.nomeBanco,
    "select id from movimentos_estoque where documento_tipo = 'vasilhame' and documento_id = $1",
    [movimentoId],
  );

const relevancias = (pessoa: string) =>
  consultar<{ motivo: string; loja_id: string | null; excluido_em: Date | null }>(
    emp.nomeBanco,
    'select motivo, loja_id, excluido_em from pessoas_relevancia_loja where pessoa_id = $1 order by criado_em',
    [pessoa],
  );

async function pessoa(nome: string): Promise<string> {
  const [p] = await consultar<{ id: string }>(
    emp.nomeBanco,
    "insert into pessoas (nome, tipo) values ($1, 'PF') returning id",
    [nome],
  );
  return p!.id;
}

/** O fluxo `pessoas` inteiro do terminal, desde o cursor 0. */
async function pullPessoas(p: Ponto) {
  const linhas: Array<{ tabela: string; linha: Record<string, unknown> }> = [];
  let cursor = 0;
  for (let i = 0; i < 100; i++) {
    const r = await amb
      .http()
      .get(`/sync/pull?fluxo=pessoas&desde=${cursor}&limite=2000`)
      .set(cabecalhos(p.token));
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    respostaPullSchema.parse(r.body);
    linhas.push(...r.body.alteracoes);
    cursor = r.body.novo_cursor;
    if (!r.body.tem_mais) break;
  }
  return linhas;
}

const fecharSessao = (p: Ponto) =>
  consultar(emp.nomeBanco, "update sessoes_caixa set status = 'fechada', fechada_em = now() where id = $1", [
    p.sessao,
  ]);

async function comChaveVazios<T>(ligada: boolean, fn: () => Promise<T>): Promise<T> {
  if (ligada) return fn();
  await consultar(
    emp.nomeBanco,
    `insert into configuracoes (escopo, loja_id, chave, valor)
     values ('loja', $1, 'pdv.cancelamento_devolve_vazios', 'false'::jsonb)`,
    [loja],
  );
  try {
    return await fn();
  } finally {
    await consultar(
      emp.nomeBanco,
      `update configuracoes set excluido_em = now()
        where chave = 'pdv.cancelamento_devolve_vazios' and loja_id = $1 and excluido_em is null`,
      [loja],
    );
  }
}

/** A linha de `eventos_recebidos` e o Reprocessar dela pela rota do ERP (SYNC 11.4). */
async function reprocessar(eventoId: string) {
  const [linha] = await consultar<{ id: string }>(
    emp.nomeBanco,
    'select id from eventos_recebidos where evento_id = $1',
    [eventoId],
  );
  const r = await amb.http().post(`/api/eventos-recebidos/${linha!.id}/reprocessar`).set(bearer()).send({});
  const [depois] = await consultar<{ status: string; erro_codigo: string | null }>(
    emp.nomeBanco,
    'select status, erro_codigo from eventos_recebidos where evento_id = $1',
    [eventoId],
  );
  return { http: r.status, corpo: r.body as Payload, linha: depois! };
}

beforeAll(async () => {
  amb = await criarAmbiente();
  emp = await amb.criarEmpresa();
  await consultar(amb.bancoControle, 'update empresas set limite_terminais = 60 where codigo = $1', [
    emp.codigo,
  ]);
  loja = await criarLoja(emp.nomeBanco, 1, 'Loja 1 - Centro');
  loja2 = await criarLoja(emp.nomeBanco, 2, 'Loja 2 - Bairro');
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
  [{ id: dinheiro }] = (await consultar<{ id: string }>(
    emp.nomeBanco,
    "select id from formas_pagamento where tipo_forma = 'dinheiro' and excluido_em is null order by ordem limit 1",
  )) as [{ id: string }];
  const tipos = await consultar<{ id: string; padrao: boolean; chave_sistema: string | null }>(
    emp.nomeBanco,
    'select id, padrao, chave_sistema from tipos_estoque',
  );
  tipoPadrao = tipos.find((t) => t.padrao)!.id;
  tipoVazio = tipos.find((t) => t.chave_sistema === 'vasilhame_vazio')!.id;
  const unidades = (await amb.http().get('/api/referencias/unidades').set(bearer())).body as Array<{
    id: string;
    sigla: string;
  }>;
  un = unidades.find((u) => u.sigla === 'UN')!.id;
}, 120_000);

afterAll(async () => {
  await amb?.fechar();
});

describe('versões (SYNC 17.5)', () => {
  it('a v3 da venda e a v2 do vasilhame entram em versoes_schema desde o F3-B53 (a v1 e a v2 da venda continuam)', () => {
    expect(versoesSchemaAceitas()).toMatchObject({
      'venda.finalizada': [1, 2, 3],
      'vasilhame.movimentado': [1, 2],
    });
  });

  it('v1 e v2 com emprestados e a v1 com baixa_comodato: recusadas no push e no Reprocessar', async () => {
    const p = await novoPonto();
    const { casco, cheio } = await cascoECheio('600ML RECUSA');
    await acerto('entrada', [[cheio, '24']]);
    const cliente = await pessoa('CLIENTE COMODATO RECUSADO');
    const eventos = [1, 2].map((versao) =>
      evento(
        p,
        'venda.finalizada',
        venda(p, cheio, '1.000', [{ casco, emprestados: 1, pessoa: cliente }]),
        versao,
      ),
    );
    const baixaV1 = evento(p, 'vasilhame.movimentado', devolucao(p, casco, '1.000', cliente));
    const resultados = await pushOk(p, [...eventos, baixaV1]);
    expect(resultados.map((r) => [r.status, r.erro?.codigo])).toEqual([
      ['rejeitado', 'PAYLOAD_INVALIDO'],
      ['rejeitado', 'PAYLOAD_INVALIDO'],
      ['rejeitado', 'PAYLOAD_INVALIDO'],
    ]);
    // O Reprocessar reaplica pela versão em que o evento nasceu: continua recusado, sem virar comodato.
    for (const e of [...eventos, baixaV1]) {
      const r = await reprocessar(e.evento_id);
      expect(r.http, JSON.stringify(r.corpo)).toBe(200);
      expect(r.linha).toMatchObject({ status: 'erro', erro_codigo: 'PAYLOAD_INVALIDO' });
    }
    expect(await lancamentos(cliente, casco)).toEqual([]);
    expect(await comodato(cliente, casco)).toBeNull();
    expect(await saldo(cheio)).toBe(24);
  });

  it('v2 com o destino vale e o vale fora do contrato: recusada, sem estoque e sem comodato', async () => {
    const p = await novoPonto();
    const { casco } = await cascoECheio('600ML VALE V2');
    const cliente = await pessoa('CLIENTE DO VALE DE CASCOS');
    const valeId = uuidv7();
    const d = devolucao(p, casco, '2.000', cliente, 'vale');
    const payload = {
      ...d,
      movimentos_vasilhame: { ...d.movimentos_vasilhame, vale_id: valeId },
      vales: [{ id: valeId, codigo: 'VV0101000000010', saldo: '3.00' }],
      movimentos_vale: [{ id: uuidv7(), vale_id: valeId, tipo: 'emissao', valor: '3.00' }],
    };
    // O contrato da v2 aceita a forma (o vale do `vale_id` e o movimento): a recusa é do handler, que confere o
    // conteúdo com o `valeDoVasilhameSchema` (F3-B49).
    const [r] = await pushOk(p, [evento(p, 'vasilhame.movimentado', payload, 2)]);
    expect([r!.status, r!.erro?.codigo], JSON.stringify(r)).toEqual(['rejeitado', 'PAYLOAD_INVALIDO']);
    expect(await movimentosDaDevolucao(d.movimentos_vasilhame.id)).toEqual([]);
    expect(await lancamentos(cliente, casco)).toEqual([]);
    expect(await comodato(cliente, casco)).toBeNull();
    const [mv] = await consultar<{ n: number }>(
      emp.nomeBanco,
      'select count(*)::int as n from movimentos_vasilhame where id = $1',
      [d.movimentos_vasilhame.id],
    );
    expect(mv!.n).toBe(0);
  });
});

describe('empréstimo e baixa (D200 a D202)', () => {
  it('a conta da loja: 6 cheias, 4 trazidos e 2 emprestados; a baixa dos 2 fecha com a contagem física', async () => {
    const p = await novoPonto();
    const { casco, cheio } = await cascoECheio('600ML CONTA');
    await acerto('entrada', [
      [cheio, '24'],
      [casco, '10'],
    ]);
    const cliente = await pessoa('CLIENTE DA CONTA DA LOJA');
    const v = venda(p, cheio, '6.000', [{ casco, devolvidos: 4, emprestados: 2, pessoa: cliente }]);
    const ev = evento(p, 'venda.finalizada', v, 3);
    const [r] = await pushOk(p, [ev]);
    expect(r, JSON.stringify(r)).toMatchObject({
      status: 'aplicado',
      resultado: { movimentos: 3, comodato: 1, custo_total: '12.00' },
    });
    expect(
      (await movimentosDaVenda(v.vendas.id)).map((m) => [
        m.produto_id,
        m.tipo_movimento,
        m.quantidade,
        m.tipo_estoque_id,
      ]),
    ).toEqual(
      expect.arrayContaining([
        [cheio, 'VENDA_PDV', '-6.000', tipoPadrao],
        [casco, 'VASILHAME_DEVOLVIDO', '4.000', tipoVazio],
        [casco, 'VASILHAME_EMPRESTADO', '-2.000', tipoPadrao],
      ]),
    );
    // O empréstimo não muda os vazios: sai do tipo padrão, junto com o cheio.
    expect([await saldo(cheio), await saldo(casco), await saldo(casco, tipoVazio)]).toEqual([18, 8, 4]);
    expect(await comodato(cliente, casco)).toBe(2);
    expect(await lancamentos(cliente, casco)).toEqual([
      { tipo: 'emprestimo', quantidade: '2.000', documento_tipo: 'venda', estorno_de_id: null },
    ]);
    expect((await relevancias(cliente)).filter((x) => x.motivo === 'comodato')).toEqual([
      { motivo: 'comodato', loja_id: null, excluido_em: null },
    ]);
    const linhas = await pullPessoas(p);
    expect(
      linhas.filter((a) => a.tabela === 'saldos_vasilhame_pessoas' && a.linha.pessoa_id === cliente),
    ).toMatchObject([{ linha: { produto_vasilhame_id: casco, quantidade: '2.000' } }]);

    // A repetição do mesmo evento é barrada no push (`duplicado`), antes do handler, e não lança de novo.
    const [rep] = await pushOk(p, [ev]);
    expect(rep, JSON.stringify(rep)).toMatchObject({ status: 'duplicado' });
    // A mesma venda num evento novo (outro id e outra sequência) chega ao handler: `ja_existia`, sem lançar de novo.
    const [mesma] = await pushOk(p, [evento(p, 'venda.finalizada', v, 3)]);
    expect(mesma, JSON.stringify(mesma)).toMatchObject({
      status: 'aplicado',
      resultado: { ja_existia: true },
    });
    expect(await lancamentos(cliente, casco)).toHaveLength(1);
    expect(await comodato(cliente, casco)).toBe(2);

    const [b] = await pushOk(p, [
      evento(p, 'vasilhame.movimentado', devolucao(p, casco, '2.000', cliente), 2),
    ]);
    expect(b, JSON.stringify(b)).toMatchObject({
      status: 'aplicado',
      resultado: { movimentos: 1, comodato: 1 },
    });
    expect([await saldo(casco), await saldo(casco, tipoVazio)]).toEqual([8, 6]);
    expect(await comodato(cliente, casco)).toBe(0);
    // Saldo 0: a relevância `comodato` sai.
    expect((await relevancias(cliente)).filter((x) => x.motivo === 'comodato' && !x.excluido_em)).toEqual([]);
    const [aud] = await consultar<{ descricao: string; depois: Payload }>(
      emp.nomeBanco,
      `select descricao, depois from auditoria where entidade = 'movimentos_vasilhame' and acao = 'movimentar'
        and depois ->> 'produto_vasilhame_id' = $1`,
      [casco],
    );
    expect(aud).toMatchObject({
      descricao: expect.stringMatching(/^Baixa de comodato/),
      depois: { saldo_comodato: '0.000' },
    });
  });

  it('ordem inversa entre dois caixas: a baixa antes do empréstimo abre o alerta, que fecha sozinho', async () => {
    const [p1, p2] = [await novoPonto(), await novoPonto()];
    const { casco, cheio } = await cascoECheio('600ML INVERSA');
    await acerto('entrada', [
      [cheio, '24'],
      [casco, '10'],
    ]);
    const cliente = await pessoa('CLIENTE DA ORDEM INVERSA');
    const [b] = await pushOk(p1, [
      evento(p1, 'vasilhame.movimentado', devolucao(p1, casco, '3.000', cliente), 2),
    ]);
    expect(b, JSON.stringify(b)).toMatchObject({
      status: 'aplicado',
      resultado: { alertas: ['VASILHAME_COMODATO_NEGATIVO'] },
    });
    expect(await comodato(cliente, casco)).toBe(-3);
    expect(await alertas(cliente, casco)).toEqual([{ resolvido_em: null, resolucao: null }]);
    // O saldo negativo também mantém a pessoa descendo (diferente de zero).
    expect((await relevancias(cliente)).some((x) => x.motivo === 'comodato' && !x.excluido_em)).toBe(true);

    const v = venda(p2, cheio, '3.000', [{ casco, emprestados: 3, pessoa: cliente }]);
    const [r] = await pushOk(p2, [evento(p2, 'venda.finalizada', v, 3)]);
    expect(r, JSON.stringify(r)).toMatchObject({ status: 'aplicado' });
    expect(await comodato(cliente, casco)).toBe(0);
    const [alerta] = await alertas(cliente, casco);
    expect(alerta!.resolvido_em).not.toBeNull();
    expect(alerta!.resolucao).toMatch(/voltou a zero/);
  });

  it('duas baixas concorrentes de caixas diferentes somam as duas', async () => {
    const [p1, p2, p3] = [await novoPonto(), await novoPonto(), await novoPonto()];
    const { casco, cheio } = await cascoECheio('600ML CONCORRENTE');
    await acerto('entrada', [
      [cheio, '24'],
      [casco, '10'],
    ]);
    const cliente = await pessoa('CLIENTE DAS BAIXAS CONCORRENTES');
    await pushOk(p1, [
      evento(
        p1,
        'venda.finalizada',
        venda(p1, cheio, '4.000', [{ casco, emprestados: 4, pessoa: cliente }]),
        3,
      ),
    ]);
    const respostas = await Promise.all([
      pushOk(p2, [evento(p2, 'vasilhame.movimentado', devolucao(p2, casco, '1.000', cliente), 2)]),
      pushOk(p3, [evento(p3, 'vasilhame.movimentado', devolucao(p3, casco, '2.000', cliente), 2)]),
    ]);
    expect(respostas.map(([x]) => x!.status)).toEqual(['aplicado', 'aplicado']);
    expect(await comodato(cliente, casco)).toBe(1);
    expect(await saldo(casco, tipoVazio)).toBe(3);
  });

  it('casco que não controla estoque: o saldo do cliente sobe, desce e volta no cancelamento, sem movimento', async () => {
    const p = await novoPonto();
    const { casco, cheio } = await cascoECheio('600ML SEM ESTOQUE', { controlaEstoque: false });
    await acerto('entrada', [[cheio, '24']]);
    const cliente = await pessoa('CLIENTE DO CASCO SEM ESTOQUE');
    const v = venda(p, cheio, '3.000', [{ casco, emprestados: 3, pessoa: cliente }]);
    const [r] = await pushOk(p, [evento(p, 'venda.finalizada', v, 3)]);
    expect(r, JSON.stringify(r)).toMatchObject({
      status: 'aplicado',
      resultado: { movimentos: 1, comodato: 1 },
    });
    expect(await comodato(cliente, casco)).toBe(3);
    const [b] = await pushOk(p, [
      evento(p, 'vasilhame.movimentado', devolucao(p, casco, '1.000', cliente), 2),
    ]);
    expect(b, JSON.stringify(b)).toMatchObject({
      status: 'aplicado',
      resultado: { movimentos: 0, comodato: 1 },
    });
    expect(await comodato(cliente, casco)).toBe(2);
    const [c] = await pushOk(p, [evento(p, 'venda.cancelada', cancelamentoDoCaixa(p, v))]);
    expect(c, JSON.stringify(c)).toMatchObject({ status: 'aplicado', resultado: { comodato_estornado: 1 } });
    // O empréstimo de 3 volta inteiro depois da baixa de 1: o saldo fica −1, com o alerta.
    expect(await comodato(cliente, casco)).toBe(-1);
    expect(await alertas(cliente, casco)).toHaveLength(1);
    expect(await saldo(casco)).toBe(0);
  });

  it('cliente mesclado: o empréstimo e a baixa vão para a pessoa que ficou', async () => {
    const p = await novoPonto();
    const { casco, cheio } = await cascoECheio('600ML MESCLADO');
    await acerto('entrada', [
      [cheio, '24'],
      [casco, '10'],
    ]);
    const ficou = await pessoa('CLIENTE QUE FICOU');
    const antiga = uuidv7();
    await consultar(
      emp.nomeBanco,
      "insert into pessoas_aliases (alias_id, pessoa_id, motivo) values ($1, $2, 'mesclada_manual')",
      [antiga, ficou],
    );
    const v = venda(p, cheio, '2.000', [{ casco, emprestados: 2, pessoa: antiga }]);
    const [r] = await pushOk(p, [evento(p, 'venda.finalizada', v, 3)]);
    expect(r, JSON.stringify(r)).toMatchObject({ status: 'aplicado' });
    expect(await comodato(ficou, casco)).toBe(2);
    const [b] = await pushOk(p, [
      evento(p, 'vasilhame.movimentado', devolucao(p, casco, '1.000', antiga), 2),
    ]);
    expect(b, JSON.stringify(b)).toMatchObject({ status: 'aplicado' });
    expect(await comodato(ficou, casco)).toBe(1);
    const movs = await movimentosDaVenda(v.vendas.id);
    expect(movs.find((m) => m.tipo_movimento === 'VASILHAME_EMPRESTADO')).toBeDefined();
  });

  it('o empréstimo anterior à contagem de um "Definir" ganha a compensação', async () => {
    const p = await novoPonto();
    const { casco, cheio } = await cascoECheio('600ML DEFINIR');
    await acerto('entrada', [[cheio, '24']]);
    // O "Definir" do casco contado há 1 h: o empréstimo de 2 h atrás chega depois e é compensado (15.3).
    await acerto('definir', [[casco, '10']], 1);
    const cliente = await pessoa('CLIENTE DO DEFINIR');
    const v = venda(p, cheio, '2.000', [{ casco, emprestados: 2, pessoa: cliente }], {
      finalizadaEm: horasAtras(2),
    });
    const [r] = await pushOk(p, [evento(p, 'venda.finalizada', v, 3)]);
    expect(r, JSON.stringify(r)).toMatchObject({ status: 'aplicado', resultado: { compensacoes: 1 } });
    expect(await saldo(casco)).toBe(10);
    expect(await comodato(cliente, casco)).toBe(2);
  });
});

describe('cancelamento (D85, D203)', () => {
  it.each([
    ['caixa', true],
    ['caixa', false],
    ['ERP', true],
    ['ERP', false],
  ] as const)('pelo %s com a chave dos vazios %s: o empréstimo volta sempre', async (por, ligada) => {
    const p = await novoPonto();
    const { casco, cheio } = await cascoECheio(`600ML CANC ${por} ${ligada ? 'L' : 'D'}`);
    await acerto('entrada', [
      [cheio, '24'],
      [casco, '10'],
    ]);
    const cliente = await pessoa(`CLIENTE CANCELA ${por} ${ligada}`);
    const v = venda(p, cheio, '3.000', [{ casco, devolvidos: 1, emprestados: 2, pessoa: cliente }]);
    await pushOk(p, [evento(p, 'venda.finalizada', v, 3)]);
    expect([await saldo(casco), await saldo(casco, tipoVazio), await comodato(cliente, casco)]).toEqual([
      8, 1, 2,
    ]);
    await comChaveVazios(ligada, async () => {
      if (por === 'caixa') {
        const [c] = await pushOk(p, [evento(p, 'venda.cancelada', cancelamentoDoCaixa(p, v))]);
        expect(c, JSON.stringify(c)).toMatchObject({
          status: 'aplicado',
          resultado: { comodato_estornado: 1 },
        });
      } else {
        await fecharSessao(p);
        const pr = await amb.http().get(`/api/vendas/${v.vendas.id}/cancelamento`).set(bearer());
        expect(pr.body, JSON.stringify(pr.body)).toMatchObject({ podeCancelar: true, cascosARecolher: 2 });
        const c = await amb
          .http()
          .post(`/api/vendas/${v.vendas.id}/cancelar`)
          .set(bearer())
          .send({ motivo: 'Venda registrada com erro no caixa', formaDevolucao: 'dinheiro_cofre' });
        expect(c.status, JSON.stringify(c.body)).toBe(200);
        const [aud] = await consultar<{ depois: Payload }>(
          emp.nomeBanco,
          "select depois from auditoria where entidade = 'vendas' and registro_id = $1 and acao = 'cancelar'",
          [v.vendas.id],
        );
        expect(aud!.depois).toMatchObject({ comodato_estornado: 1, devolve_vazios: ligada });
      }
    });
    const tipos = (await movimentosDaVenda(v.vendas.id)).map((m) => m.tipo_movimento);
    expect(tipos).toContain('ESTORNO_VASILHAME_EMPRESTADO');
    expect(tipos.includes('ESTORNO_VASILHAME_DEVOLVIDO')).toBe(ligada);
    expect(await saldo(casco)).toBe(10);
    expect(await saldo(casco, tipoVazio)).toBe(ligada ? 0 : 1);
    expect(await comodato(cliente, casco)).toBe(0);
    expect((await lancamentos(cliente, casco)).map((l) => [l.tipo, l.quantidade])).toEqual([
      ['emprestimo', '2.000'],
      ['estorno_emprestimo', '-2.000'],
    ]);
    if (por === 'ERP') {
      const pr = await amb.http().get(`/api/vendas/${v.vendas.id}/cancelamento`).set(bearer());
      expect(pr.body).toMatchObject({ cascosARecolher: 0 });
    }
  });

  it('cancelar depois da baixa deixa o saldo negativo com o alerta', async () => {
    const p = await novoPonto();
    const { casco, cheio } = await cascoECheio('600ML CANC BAIXA');
    await acerto('entrada', [
      [cheio, '24'],
      [casco, '10'],
    ]);
    const cliente = await pessoa('CLIENTE CANCELA DEPOIS DA BAIXA');
    const v = venda(p, cheio, '2.000', [{ casco, emprestados: 2, pessoa: cliente }]);
    await pushOk(p, [evento(p, 'venda.finalizada', v, 3)]);
    await pushOk(p, [evento(p, 'vasilhame.movimentado', devolucao(p, casco, '2.000', cliente), 2)]);
    expect(await comodato(cliente, casco)).toBe(0);
    const [c] = await pushOk(p, [evento(p, 'venda.cancelada', cancelamentoDoCaixa(p, v))]);
    expect(c, JSON.stringify(c)).toMatchObject({
      status: 'aplicado',
      resultado: { alertas: expect.arrayContaining(['VASILHAME_COMODATO_NEGATIVO']) },
    });
    expect(await comodato(cliente, casco)).toBe(-2);
    expect(await alertas(cliente, casco)).toEqual([{ resolvido_em: null, resolucao: null }]);
  });
});

describe('relevância e cadastro (D204)', () => {
  it('a compra expira e a pessoa com saldo continua descendo, também na loja 2; com o saldo 0 a linha sai', async () => {
    const p = await novoPonto();
    const p2 = await novoPonto(loja2);
    const { casco, cheio } = await cascoECheio('600ML RELEVANCIA');
    await acerto('entrada', [[cheio, '24']]);
    const cliente = await pessoa('CLIENTE DO COMODATO NA LOJA 2');
    await pushOk(p, [
      evento(
        p,
        'venda.finalizada',
        venda(p, cheio, '1.000', [{ casco, emprestados: 1, pessoa: cliente }]),
        3,
      ),
    ]);
    // Uma `compra` na loja 1 de mais de 12 meses: a expiração a exclui e deixa o `comodato`.
    await consultar(
      emp.nomeBanco,
      `insert into pessoas_relevancia_loja (pessoa_id, loja_id, motivo, ultima_ocorrencia_em)
       values ($1, $2, 'compra', now() - interval '13 months')`,
      [cliente, loja],
    );
    const tarefa = new ExpiracaoRelevancia(
      amb.servicos.controle,
      amb.servicos.resolvedor,
      amb.servicos.tenancy,
    );
    expect(await tarefa.executar()).toMatchObject({ executada: true, compra: 1, comodato: 0, falhas: [] });
    const vivas = (await relevancias(cliente)).filter((x) => !x.excluido_em);
    expect(vivas).toEqual([{ motivo: 'comodato', loja_id: null, excluido_em: null }]);
    const naLoja2 = await pullPessoas(p2);
    expect(naLoja2.some((a) => a.tabela === 'pessoas' && a.linha.id === cliente)).toBe(true);
    expect(
      naLoja2.some((a) => a.tabela === 'saldos_vasilhame_pessoas' && a.linha.pessoa_id === cliente),
    ).toBe(true);

    await pushOk(p2, [evento(p2, 'vasilhame.movimentado', devolucao(p2, casco, '1.000', cliente), 2)]);
    expect(await comodato(cliente, casco)).toBe(0);
    expect((await relevancias(cliente)).filter((x) => !x.excluido_em)).toEqual([]);
  });

  it('exclusão recusada com cascos em comodato e aceita sem', async () => {
    const p = await novoPonto();
    const { casco, cheio } = await cascoECheio('600ML EXCLUSAO');
    await acerto('entrada', [[cheio, '24']]);
    const cliente = await pessoa('CLIENTE COM CASCOS');
    await pushOk(p, [
      evento(
        p,
        'venda.finalizada',
        venda(p, cheio, '1.000', [{ casco, emprestados: 1, pessoa: cliente }]),
        3,
      ),
    ]);
    const recusa = await amb.http().delete(`/api/pessoas/${cliente}`).set(bearer());
    expect(recusa.status, JSON.stringify(recusa.body)).toBe(422);
    expect(JSON.stringify(recusa.body)).toMatch(/cascos em comodato: inative o cadastro/);
    await pushOk(p, [evento(p, 'vasilhame.movimentado', devolucao(p, casco, '1.000', cliente), 2)]);
    expect((await amb.http().delete(`/api/pessoas/${cliente}`).set(bearer())).status).toBe(204);
  });

  it('o saldo negativo (a loja deve ao cliente, uma divergência) não trava a exclusão', async () => {
    const p = await novoPonto();
    const { casco } = await cascoECheio('600ML EXCLUSAO NEGATIVO');
    const cliente = await pessoa('CLIENTE COM SALDO NEGATIVO');
    // A baixa sem empréstimo (o de outro caixa ainda não chegou): −1, com o alerta do negativo.
    await pushOk(p, [evento(p, 'vasilhame.movimentado', devolucao(p, casco, '1.000', cliente), 2)]);
    expect(await comodato(cliente, casco)).toBe(-1);
    const r = await amb.http().delete(`/api/pessoas/${cliente}`).set(bearer());
    expect(r.status, JSON.stringify(r.body)).toBe(204);
    // A pessoa sai dos caixas (a relevância só vale para a viva); o alerta do negativo continua o único.
    expect((await relevancias(cliente)).filter((x) => !x.excluido_em)).toEqual([]);
    expect(await alertas(cliente, casco)).toEqual([{ resolvido_em: null, resolucao: null }]);
    expect(await alertasPessoaExcluida(cliente, casco)).toEqual([]);
  });

  it('o empréstimo que chega depois da exclusão (caixa sem internet) abre o alerta da pessoa excluída', async () => {
    const p = await novoPonto();
    const { casco, cheio } = await cascoECheio('600ML EXCLUSAO TARDIA');
    await acerto('entrada', [
      [cheio, '24'],
      [casco, '10'],
    ]);
    const cliente = await pessoa('CLIENTE EXCLUIDO ANTES DO EMPRESTIMO');
    // A venda com 2 cascos emprestados nasceu no caixa sem internet; enquanto isso, o ERP exclui o cliente (sem saldo).
    const v = venda(p, cheio, '2.000', [{ casco, emprestados: 2, pessoa: cliente }]);
    expect((await amb.http().delete(`/api/pessoas/${cliente}`).set(bearer())).status).toBe(204);
    const [r] = await pushOk(p, [evento(p, 'venda.finalizada', v, 3)]);
    expect(r, JSON.stringify(r)).toMatchObject({
      status: 'aplicado',
      resultado: { comodato: 1, alertas: ['VASILHAME_COMODATO_PESSOA_EXCLUIDA'] },
    });
    expect(await comodato(cliente, casco)).toBe(2);
    // Sem relevância (a pessoa excluída não desce): o ERP é o único aviso de que os cascos estão com ela.
    expect((await relevancias(cliente)).filter((x) => !x.excluido_em)).toEqual([]);
    const [alerta] = await alertasPessoaExcluida(cliente, casco);
    expect(alerta).toMatchObject({ resolvido_em: null, resolucao: null });
    expect(alerta!.mensagem).toMatch(/foi excluído, mas ficaram 2 CASCO 600ML EXCLUSAO TARDIA em comodato/);
    expect(await alertas(cliente, casco)).toEqual([]);
    // O cancelamento da venda devolve o empréstimo: o saldo volta a 0 e o alerta se fecha sozinho.
    const [c] = await pushOk(p, [evento(p, 'venda.cancelada', cancelamentoDoCaixa(p, v))]);
    expect(c, JSON.stringify(c)).toMatchObject({ status: 'aplicado', resultado: { comodato_estornado: 1 } });
    expect(await comodato(cliente, casco)).toBe(0);
    const [fechado] = await alertasPessoaExcluida(cliente, casco);
    expect(fechado!.resolvido_em).not.toBeNull();
    expect(fechado!.resolucao).toMatch(/excluído voltou a zero/);
  });

  it('a expiração diária tira a linha `comodato` órfã (saldo 0 ou sem saldo) e mantém a do saldo negativo', async () => {
    const p = await novoPonto();
    const { casco } = await cascoECheio('600ML EXPIRACAO');
    const [zerado, semSaldo, negativo] = [
      await pessoa('CLIENTE ORFAO SALDO ZERO'),
      await pessoa('CLIENTE ORFAO SEM SALDO'),
      await pessoa('CLIENTE DEVEDOR NEGATIVO'),
    ];
    // A linha `comodato` que o recálculo na transação do fato deixou para trás (dado mexido por fora ou recálculo que
    // falhou): uma com o saldo 0, outra sem linha de saldo.
    await consultar(
      emp.nomeBanco,
      'insert into saldos_vasilhame_pessoas (pessoa_id, produto_vasilhame_id, quantidade) values ($1, $2, 0)',
      [zerado, casco],
    );
    for (const x of [zerado, semSaldo])
      await consultar(
        emp.nomeBanco,
        `insert into pessoas_relevancia_loja (pessoa_id, loja_id, motivo, ultima_ocorrencia_em)
         values ($1, null, 'comodato', now())`,
        [x],
      );
    // O saldo negativo mantém a linha (diferente de zero).
    await pushOk(p, [evento(p, 'vasilhame.movimentado', devolucao(p, casco, '1.000', negativo), 2)]);
    expect(await comodato(negativo, casco)).toBe(-1);
    const tarefa = new ExpiracaoRelevancia(
      amb.servicos.controle,
      amb.servicos.resolvedor,
      amb.servicos.tenancy,
    );
    expect(await tarefa.executar()).toMatchObject({ executada: true, comodato: 2, falhas: [] });
    for (const x of [zerado, semSaldo])
      expect((await relevancias(x)).map((l) => [l.motivo, l.excluido_em !== null])).toEqual([
        ['comodato', true],
      ]);
    expect((await relevancias(negativo)).filter((x) => !x.excluido_em)).toEqual([
      { motivo: 'comodato', loja_id: null, excluido_em: null },
    ]);
  });
});

describe('recalcular-saldos (F3-B39)', () => {
  it('idêntico com o comodato; a divergência forçada é apontada e corrigida', async () => {
    const p = await novoPonto();
    const { casco, cheio } = await cascoECheio('600ML RECALCULO');
    await acerto('entrada', [[cheio, '24']]);
    const cliente = await pessoa('CLIENTE DO RECALCULO');
    await pushOk(p, [
      evento(
        p,
        'venda.finalizada',
        venda(p, cheio, '2.000', [{ casco, emprestados: 2, pessoa: cliente }]),
        3,
      ),
    ]);
    const dona = await conectar(emp.nomeBanco);
    try {
      expect(projecaoIdentica(await verificarSaldos(dona))).toBe(true);
      // Projeção mexida por fora (sem lançamento): 5 no lugar de 2.
      await dona.query(
        'update saldos_vasilhame_pessoas set quantidade = 5 where pessoa_id = $1 and produto_vasilhame_id = $2',
        [cliente, casco],
      );
      const r = await verificarSaldos(dona);
      expect(r.comodato).toEqual([
        {
          pessoaId: cliente,
          produtoVasilhameId: casco,
          saldoId: expect.any(String),
          gravado: '5.000',
          recalculado: '2.000',
          diferenca: '-3.000',
        },
      ]);
      expect(projecaoIdentica(r)).toBe(false);
      // Com `--estoque` o saldo do cliente não é conferido; com `--produto`, só o casco.
      expect((await verificarSaldos(dona, { estoqueId: estoqueLoja })).comodato).toEqual([]);
      expect((await verificarSaldos(dona, { produtoId: cheio })).comodato).toEqual([]);
      expect((await verificarSaldos(dona, { produtoId: casco })).comodato).toEqual(r.comodato);
      const c = await corrigirDivergencias(dona, r, { executadoPor: 'vitest' });
      expect(c).toMatchObject({ comodato: 1 });
      expect(await comodato(cliente, casco)).toBe(2);
      const [aud] = await consultar<{ antes: Payload; depois: Payload }>(
        emp.nomeBanco,
        `select antes, depois from auditoria where entidade = 'saldos_vasilhame_pessoas' and acao = 'recalcular_saldos'
            and registro_id = $1`,
        [r.comodato[0]!.saldoId],
      );
      expect(aud).toEqual({ antes: { quantidade: '5.000' }, depois: { quantidade: '2.000' } });
      expect(projecaoIdentica(await verificarSaldos(dona))).toBe(true);
      expect(
        await corrigirDivergencias(dona, await verificarSaldos(dona), { executadoPor: 'vitest' }),
      ).toMatchObject({
        comodato: 0,
      });
    } finally {
      await dona.end();
    }
  });

  it('o lançamento sem a linha de saldo é apontado (`comodato_sem_linha`) e a linha é criada', async () => {
    const p = await novoPonto();
    const { casco, cheio } = await cascoECheio('600ML SEM LINHA');
    await acerto('entrada', [[cheio, '24']]);
    const cliente = await pessoa('CLIENTE SEM LINHA DE SALDO');
    await pushOk(p, [
      evento(
        p,
        'venda.finalizada',
        venda(p, cheio, '2.000', [{ casco, emprestados: 2, pessoa: cliente }]),
        3,
      ),
    ]);
    const dona = await conectar(emp.nomeBanco);
    try {
      // A projeção apagada por fora: o lançamento continua, sem a linha.
      await dona.query(
        'delete from saldos_vasilhame_pessoas where pessoa_id = $1 and produto_vasilhame_id = $2',
        [cliente, casco],
      );
      expect(await comodato(cliente, casco)).toBeNull();
      const r = await verificarSaldos(dona, { produtoId: casco });
      expect(r.comodato).toEqual([
        {
          pessoaId: cliente,
          produtoVasilhameId: casco,
          saldoId: null,
          gravado: null,
          recalculado: '2.000',
          diferenca: '2.000',
        },
      ]);
      const c = await corrigirDivergencias(dona, r, { executadoPor: 'vitest' });
      expect(c).toMatchObject({ comodato: 1 });
      expect(await comodato(cliente, casco)).toBe(2);
      const [linha] = await consultar<{ id: string }>(
        emp.nomeBanco,
        'select id from saldos_vasilhame_pessoas where pessoa_id = $1 and produto_vasilhame_id = $2',
        [cliente, casco],
      );
      const [aud] = await consultar<{ antes: Payload; depois: Payload }>(
        emp.nomeBanco,
        `select antes, depois from auditoria where entidade = 'saldos_vasilhame_pessoas' and acao = 'recalcular_saldos'
            and registro_id = $1`,
        [linha!.id],
      );
      expect(aud).toEqual({ antes: { quantidade: null }, depois: { quantidade: '2.000' } });
      expect((await verificarSaldos(dona, { produtoId: casco })).comodato).toEqual([]);
    } finally {
      await dona.end();
    }
  });
});

describe('lancarComodato (F3-B39)', () => {
  it('o mesmo lançamento gravado de novo é ignorado pelo índice único (`on conflict do nothing`), sem mexer no saldo', async () => {
    const p = await novoPonto();
    const { casco, cheio } = await cascoECheio('600ML CONFLITO');
    await acerto('entrada', [[cheio, '24']]);
    const cliente = await pessoa('CLIENTE DO CONFLITO');
    const dona = await conectar(emp.nomeBanco);
    try {
      await dona.query('begin');
      await dona.query('select fn_trava_versao()');
      const db = drizzle(dona as unknown as NodePgClient) as unknown as DbEmpresa;
      const linha = {
        pessoaId: cliente,
        produtoVasilhameId: casco,
        lojaId: p.loja,
        quantidade: '2.000',
        tipo: 'emprestimo' as const,
        documentoTipo: 'venda' as const,
        documentoId: uuidv7(),
        terminalId: p.terminal,
        operadorId: operador,
        eventoId: uuidv7(),
        ocorridoEm: new Date(),
      };
      const primeiro = await lancarComodato(db, [linha]);
      expect(primeiro).toMatchObject({
        lancados: 1,
        saldos: [{ pessoaId: cliente, produtoVasilhameId: casco, quantidade: '2.000' }],
      });
      // O mesmo documento, pessoa, casco e tipo (em maiúsculas, de outro evento): nada novo, nem saldo refeito.
      const segundo = await lancarComodato(db, [
        { ...linha, documentoId: linha.documentoId.toUpperCase(), eventoId: uuidv7() },
      ]);
      expect(segundo).toEqual({
        lancados: 0,
        saldos: [],
        alertasAbertos: 0,
        tiposAlertas: [],
        alertasFechados: 0,
      });
      const { rows } = await dona.query<{ n: number; saldo: string }>(
        `select (select count(*)::int from movimentos_comodato where pessoa_id = $1) as n,
                (select quantidade::text from saldos_vasilhame_pessoas where pessoa_id = $1) as saldo`,
        [cliente],
      );
      expect(rows[0]).toEqual({ n: 1, saldo: '2.000' });
    } finally {
      await dona.query('rollback').catch(() => undefined);
      await dona.end();
    }
  });
});

describe('fim da suíte', () => {
  it('o razão das empresas e o comodato idênticos ao recálculo', async () => {
    expect(await conferirRazaoDasEmpresas(amb.bancoControle)).toBeGreaterThan(0);
  });
});
