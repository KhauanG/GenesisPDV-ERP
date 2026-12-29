/**
 * Orçamentos na nuvem: os eventos do caixa e a reserva online (Fase 3, F3-B60; SYNC 9.19, 9.20, 20.4; PDV 24.1, 24.3;
 * D255; README da API › decisão 289), pelas rotas de verdade com o token do terminal ativado pelo `/sync/ativar`:
 *
 * - `orcamento.criado_no_caixa`: o `{codigo}` no resultado, `origem = 'pdv'` e o terminal do evento; a pessoa mesclada
 *   trocada pela do alias, a inexistente nula com alerta (o nome fica), o vendedor inválido nulo com
 *   `VENDA_VENDEDOR_INVALIDO`; o mesmo orçamento de novo (`ja_existia`) e com outro conteúdo (`AGREGADO_DIVERGENTE`);
 *   de outra loja ou com o terminal de outro caixa (`ESCOPO_INVALIDO`); a pessoa local em `erro` retém o orçamento,
 *   que sobe no Reprocessar;
 * - o critério 24.3 da PDV: dois caixas online não convertem o mesmo orçamento (a segunda reserva 409); o mesmo
 *   terminal renova; a liberação só pelo dono; a reserva vencida (sem tarefa); o vencido reserva; o convertido,
 *   cancelado, inativo e excluído recusados; a repetição com o mesmo `X-Requisicao-Id`; outra loja (404 com
 *   `detalhes`), o terminal `desativando` e o limite de taxa, recusados sem esperar a 7300001 (`RotaOnline.admitir`);
 * - a corrida da reserva com o push do `orcamento.convertido` do mesmo terminal, sem deadlock;
 * - `orcamento.convertido`: grava a venda e limpa a reserva; a mesma venda de novo sem efeito; a conversão offline em
 *   dois caixas aplica com `ORCAMENTO_CONVERTIDO_DUAS_VEZES` (no painel do Dashboard, com o link à segunda venda); o
 *   cancelado e o excluído aplicam com alerta; a venda que não chegou, a de outra loja, a que não importou o orçamento, o
 *   orçamento que não chegou e o de outra loja recusados; o `venda.finalizada` com um orçamento desconhecido ou de outra
 *   loja aplica com alerta;
 * - as dependências (SYNC 8.5): o `orcamento.criado_no_caixa` em `erro` retém a venda e a conversão, e o Reprocessar
 *   aplica as três; a venda em `erro` retém a conversão (que não a retém de volta), e o Reprocessar aplica as duas;
 * - os dois tipos anunciados na v1 no `versoes_schema` (desde o F3-B65, release R5); o orçamento salvo num caixa desce
 *   para o outro caixa da loja pelo fluxo `operacao`.
 */
import { createHash, generateKeyPairSync, type KeyObject } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
  ALERTA_ORCAMENTO_CANCELADO_CONVERTIDO,
  ALERTA_ORCAMENTO_CONVERTIDO_DUAS_VEZES,
  ALERTA_ORCAMENTO_DESCONHECIDO,
  ALERTA_ORCAMENTO_PESSOA_INEXISTENTE,
  CABECALHO_RESPOSTA_REPETIDA,
  CONTRATOS_EVENTOS,
  jcs,
  respostaOrcamentoOnlineSchema,
  respostaPullSchema,
  respostaPushSchema,
  type Ativar,
  type PayloadOrcamentoCriadoNoCaixa,
  type PayloadPessoaCriadaNoCaixa,
} from '@genesis/shared';
import type pg from 'pg';
import { uuidv7 } from 'uuidv7';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ErroApi } from '../../src/comum/erros.js';
import { exigirSemReservaVigente, reservaVigenteOrcamento } from '../../src/orcamentos/reserva.js';
import type { ContextoEmpresa } from '../../src/tenancy/contexto.js';
import {
  conectar,
  consultar,
  criarAmbiente,
  criarLoja,
  type Ambiente,
  type EmpresaTeste,
} from './ambiente.js';

const FIXTURES = new URL('../../../../packages/shared/testes/sync/', import.meta.url);
const ler = <T>(nome: string) => JSON.parse(readFileSync(new URL(nome, FIXTURES), 'utf8')) as T;
const ATIVAR = ler<Ativar>('ativar.requisicao.json');
const FIXTURE_ORCAMENTO = ler<PayloadOrcamentoCriadoNoCaixa>('orcamento.criado_no_caixa.payload.json');
const FIXTURE_PESSOA = ler<PayloadPessoaCriadaNoCaixa>('pessoa.criada_no_caixa.payload.json');

let amb: Ambiente;
let emp: EmpresaTeste;
let contexto: ContextoEmpresa;
let loja: string;
let loja2: string;
let tokenAdmin: string;
let operador: string;
let dinheiro: string;
let produto: string;

type Payload = Record<string, unknown>;

const spki = (k: KeyObject) => k.export({ type: 'spki', format: 'der' }).toString('base64');
const agora = () => new Date().toISOString();
const horasAtras = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();
const bearer = () => ({ Authorization: `Bearer ${tokenAdmin}` });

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
  loja: string;
  lojaCodigo: number;
  caixa: string;
  numero: number;
  terminal: string;
  token: string;
  seq: number;
  venda: number;
  sessao: string;
}

let numeroCaixa = 0;

const linhaDoPonto = (p: Ponto) => ({
  loja_id: p.loja,
  caixa_id: p.caixa,
  numero_caixa: p.numero,
  terminal_id: p.terminal,
});

/** Envelope do contrato; `hashErrado` leva o evento a `erro` `PAYLOAD_INVALIDO` sem aplicar (SYNC 8.1). */
function evento(
  p: Ponto,
  tipo: keyof typeof CONTRATOS_EVENTOS,
  payload: unknown,
  opcoes: { versao?: number; hashErrado?: boolean } = {},
) {
  const contrato = CONTRATOS_EVENTOS[tipo];
  return {
    evento_id: uuidv7(),
    sequencia: ++p.seq,
    tipo,
    versao_schema: opcoes.versao ?? 1,
    agregado_tipo: contrato.agregadoTipo,
    agregado_id: (contrato.agregadoId as (x: unknown) => string)(payload),
    dependencias: [],
    ocorrido_em: agora(),
    relogio_confiavel: true,
    usuario_id: operador,
    contexto: { loja_id: p.loja, caixa_id: p.caixa, numero_caixa: p.numero, versao_app: '1.0.0' },
    payload,
    payload_sha256: createHash('sha256')
      .update(`${jcs(payload)}${opcoes.hashErrado ? 'x' : ''}`, 'utf8')
      .digest('hex'),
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

/** O orçamento da fixture salvo no caixa `p`, com ids novos e o que o teste muda. */
function orcamentoDoCaixa(
  p: Ponto,
  mudar: (o: PayloadOrcamentoCriadoNoCaixa) => void = () => {},
): PayloadOrcamentoCriadoNoCaixa {
  const o = structuredClone(FIXTURE_ORCAMENTO);
  const id = uuidv7();
  o.orcamentos.id = id;
  o.orcamentos.loja_id = p.loja;
  o.orcamentos.origem_terminal_id = p.terminal;
  // Hoje (a fixture é de outubro de 2026 e já venceu): o vencido tem teste próprio.
  o.orcamentos.data = agora().slice(0, 10);
  o.orcamentos.vendedor_id = null;
  o.orcamentos.pessoa_id = null;
  for (const i of o.itens_orcamento) {
    i.id = uuidv7();
    i.orcamento_id = id;
    i.produto_id = produto;
  }
  mudar(o);
  return o;
}

/** Salva o orçamento no caixa; devolve o id e o código que a nuvem deu. */
async function salvarOrcamento(
  p: Ponto,
  mudar?: (o: PayloadOrcamentoCriadoNoCaixa) => void,
): Promise<{ id: string; codigo: number; payload: PayloadOrcamentoCriadoNoCaixa; resultado: Resultado }> {
  const payload = orcamentoDoCaixa(p, mudar);
  const [r] = await pushOk(p, [evento(p, 'orcamento.criado_no_caixa', payload)]);
  expect(r, JSON.stringify(r)).toMatchObject({ status: 'aplicado' });
  return { id: payload.orcamentos.id, codigo: r!.resultado!.codigo as number, payload, resultado: r! };
}

/** Uma venda finalizada (v3) de um item de R$ 10,00 em dinheiro, que importou `orcamentoId` (ou nenhum). */
function venda(p: Ponto, orcamentoId: string | null) {
  const id = uuidv7();
  const numero = ++p.venda;
  const finalizada = horasAtras(0.5);
  return {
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
      orcamento_id: orcamentoId,
      subtotal_bruto: '10.00',
      total: '10.00',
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
        preco_tabela: '10.0000',
        preco_unitario: '10.0000',
        valor_bruto: '10.00',
        valor_liquido: '10.00',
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
        valor: '10.00',
        lanca_quitada: true,
      },
    ],
    vasilhames: [],
  };
}

/** A venda que importou o orçamento e a conversão, no mesmo lote (a ordem do caixa, PDV 24.1). */
async function converter(p: Ponto, orcamentoId: string): Promise<{ vendaId: string; resultado: Resultado }> {
  const v = venda(p, orcamentoId);
  const [rv, rc] = await pushOk(p, [
    evento(p, 'venda.finalizada', v, { versao: 3 }),
    evento(p, 'orcamento.convertido', {
      orcamento_id: orcamentoId,
      venda_id: v.vendas.id,
      convertido_em: agora(),
    }),
  ]);
  expect(rv, JSON.stringify(rv)).toMatchObject({ status: 'aplicado' });
  expect(rc, JSON.stringify(rc)).toMatchObject({ status: 'aplicado' });
  return { vendaId: v.vendas.id, resultado: rc! };
}

const consultarOrcamento = (p: Ponto, codigo: string | number) =>
  amb.http().get(`/sync/consultas/orcamentos/${codigo}`).set(cabecalhos(p.token));

const reservar = (p: Ponto, id: string, requisicaoId?: string) =>
  amb.http().post(`/sync/consultas/orcamentos/${id}/reservar`).set(cabecalhos(p.token, requisicaoId));

const liberar = (p: Ponto, id: string, requisicaoId?: string) =>
  amb.http().delete(`/sync/consultas/orcamentos/${id}/reservar`).set(cabecalhos(p.token, requisicaoId));

const linhaOrcamento = async (id: string) =>
  (
    await consultar<{
      pessoa_id: string | null;
      nome: string;
      vendedor_id: string | null;
      origem: string;
      origem_terminal_id: string | null;
      status: string;
      venda_id: string | null;
      convertido_em: Date | null;
      reservado_terminal_id: string | null;
      reservado_ate: Date | null;
      criado_por_id: string | null;
    }>(
      emp.nomeBanco,
      `select pessoa_id, nome, vendedor_id, origem, origem_terminal_id, status, venda_id, convertido_em,
              reservado_terminal_id, reservado_ate, criado_por_id
         from orcamentos where id = $1`,
      [id],
    )
  )[0]!;

const alertas = (tipo: string, registroId: string) =>
  consultar<{ severidade: string; entidade: string; dados: Payload }>(
    emp.nomeBanco,
    'select severidade, entidade, dados from alertas where tipo = $1 and registro_id = $2',
    [tipo, registroId],
  );

/** Muda o orçamento direto no banco (o que o ERP faria nos blocos F3-B61 e F3-B62). */
const mudarOrcamento = (id: string, set: string) =>
  consultar(emp.nomeBanco, `update orcamentos set ${set} where id = $1`, [id]);

/**
 * Espera até `minimo` conexões do banco da empresa (fora a do teste) estarem presas numa trava, opcionalmente só as da
 * instrução que casa com `filtro` (`ilike`) e só as da espera `evento` (`advisory` é a 7300001; a da linha é
 * `transactionid` ou `tuple`). Fixa a ordem da fila.
 */
async function esperarPresos(c: pg.Client, minimo: number, filtro?: string, evento?: string): Promise<void> {
  const limite = Date.now() + 15_000;
  for (;;) {
    await c.query('select pg_stat_clear_snapshot()');
    const { rows } = await c.query<{ n: number }>(
      `select count(*)::int as n from pg_stat_activity
        where datname = $1 and pid <> pg_backend_pid() and wait_event_type = 'Lock'
          and ($2::text is null or query ilike $2) and ($3::text is null or wait_event = $3)`,
      [emp.nomeBanco, filtro ?? null, evento ?? null],
    );
    if (rows[0]!.n >= minimo) return;
    if (Date.now() > limite) throw new Error(`Esperando ${minimo} conexões presas; ${rows[0]!.n} presas`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/**
 * Roda `fn` com a 7300001 do banco da empresa presa numa conexão à parte (como um push longo de outro caixa) e exige que
 * a resposta volte sem esperar a trava: a recusa pelo `RotaOnline.admitir` sai antes da transação da idempotência
 * (decisão 289). Se a admissão fosse dentro do efeito, a chamada ficaria na fila da trava até o `commit` daqui.
 */
async function semEsperarTrava<T>(fn: () => PromiseLike<T>): Promise<T> {
  const c = await conectar(emp.nomeBanco);
  try {
    await c.query('begin');
    await c.query('select fn_trava_versao()');
    let relogio: NodeJS.Timeout | undefined;
    const presa = new Promise<never>((_, rejeitar) => {
      relogio = setTimeout(() => rejeitar(new Error('a chamada esperou a 7300001')), 5_000);
    });
    try {
      return await Promise.race([Promise.resolve(fn()), presa]);
    } finally {
      clearTimeout(relogio);
    }
  } finally {
    await c.query('commit').catch(() => undefined);
    await c.end();
  }
}

/** O evento em `erro` do terminal, pelo ERP, para o Reprocessar. */
async function itemDaFila(p: Ponto, eventoId: string): Promise<string> {
  const fila = await amb.http().get(`/api/terminais/${p.terminal}/eventos-erro`).set(bearer());
  expect(fila.status, JSON.stringify(fila.body)).toBe(200);
  return (fila.body.itens as Array<{ eventoId: string; id: string }>).find((e) => e.eventoId === eventoId)!
    .id;
}

const reprocessar = (item: string) =>
  amb.http().post(`/api/eventos-recebidos/${item}/reprocessar`).set(bearer()).send({});

const conversao = (orcamentoId: string, vendaId: string) => ({
  orcamento_id: orcamentoId,
  venda_id: vendaId,
  convertido_em: agora(),
});

beforeAll(async () => {
  amb = await criarAmbiente();
  emp = await amb.criarEmpresa();
  contexto = amb.servicos.resolvedor.contexto((await amb.servicos.resolvedor.porCodigo(emp.codigo))!);
  await consultar(amb.bancoControle, 'update empresas set limite_terminais = 60 where codigo = $1', [
    emp.codigo,
  ]);
  loja = await criarLoja(emp.nomeBanco, 1, 'Loja 1 - Centro');
  loja2 = await criarLoja(emp.nomeBanco, 2, 'Loja 2 - Bairro');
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

describe('orcamento.criado_no_caixa (F3-B60; SYNC 9.19)', () => {
  it('grava origem pdv e o terminal do evento, devolve o código; o mesmo orçamento de novo não duplica', async () => {
    const p = await novoPonto();
    const o = await salvarOrcamento(p);
    expect(o.resultado.resultado).toEqual({ orcamento_id: o.id, codigo: expect.any(Number) });
    expect(await linhaOrcamento(o.id)).toMatchObject({
      origem: 'pdv',
      origem_terminal_id: p.terminal,
      status: 'aberto',
      nome: 'BAR DO ZE',
      criado_por_id: operador,
      reservado_terminal_id: null,
    });
    const itens = await consultar<{ sequencia: number; valor_total: string }>(
      emp.nomeBanco,
      'select sequencia, valor_total::text from itens_orcamento where orcamento_id = $1',
      [o.id],
    );
    expect(itens).toEqual([{ sequencia: 1, valor_total: '382.80' }]);
    const auditoria = await consultar<{ acao: string; terminal_id: string }>(
      emp.nomeBanco,
      "select acao, terminal_id from auditoria where entidade = 'orcamentos' and registro_id = $1",
      [o.id],
    );
    expect(auditoria).toEqual([{ acao: 'criar', terminal_id: p.terminal }]);

    // Outro evento com o mesmo orçamento (o caixa gerou de novo): sem efeito, o mesmo código.
    const [de_novo] = await pushOk(p, [evento(p, 'orcamento.criado_no_caixa', o.payload)]);
    expect(de_novo).toMatchObject({
      status: 'aplicado',
      resultado: { orcamento_id: o.id, codigo: o.codigo, ja_existia: true },
    });
    // Com outro conteúdo: divergente, nada muda.
    const outro = structuredClone(o.payload);
    outro.itens_orcamento[0]!.quantidade = '121.000';
    const [divergente] = await pushOk(p, [evento(p, 'orcamento.criado_no_caixa', outro)]);
    expect(divergente).toMatchObject({ status: 'rejeitado', erro: { codigo: 'AGREGADO_DIVERGENTE' } });
    // De outra loja: o escopo recusa.
    const [escopo] = await pushOk(p, [
      evento(
        p,
        'orcamento.criado_no_caixa',
        orcamentoDoCaixa(p, (x) => (x.orcamentos.loja_id = loja2)),
      ),
    ]);
    expect(escopo).toMatchObject({ status: 'rejeitado', erro: { codigo: 'ESCOPO_INVALIDO' } });
    // Com o terminal de outro caixa: o escopo recusa também (a nuvem grava sempre o terminal do evento).
    const outroTerminal = orcamentoDoCaixa(p, (x) => (x.orcamentos.origem_terminal_id = uuidv7()));
    const [terminal] = await pushOk(p, [evento(p, 'orcamento.criado_no_caixa', outroTerminal)]);
    expect(terminal).toMatchObject({ status: 'rejeitado', erro: { codigo: 'ESCOPO_INVALIDO' } });
    expect(
      await consultar(emp.nomeBanco, 'select 1 from orcamentos where id = $1', [outroTerminal.orcamentos.id]),
    ).toHaveLength(0);
  });

  it('a pessoa mesclada vira a do alias; a inexistente e o vendedor inválido viram nulos com alerta', async () => {
    const p = await novoPonto();
    const [{ id: definitiva }] = (await consultar<{ id: string }>(
      emp.nomeBanco,
      "insert into pessoas (nome, tipo) values ('Cliente Definitivo', 'PF') returning id",
    )) as [{ id: string }];
    const alias = uuidv7();
    await consultar(
      emp.nomeBanco,
      "insert into pessoas_aliases (alias_id, pessoa_id, motivo) values ($1, $2, 'mesclada_cpf')",
      [alias, definitiva],
    );
    const mesclada = await salvarOrcamento(p, (o) => (o.orcamentos.pessoa_id = alias));
    expect((await linhaOrcamento(mesclada.id)).pessoa_id).toBe(definitiva);

    const inexistente = uuidv7();
    const vendedor = uuidv7();
    const o = await salvarOrcamento(p, (x) => {
      x.orcamentos.pessoa_id = inexistente;
      x.orcamentos.vendedor_id = vendedor;
    });
    expect(o.resultado.resultado).toMatchObject({
      alertas: [ALERTA_ORCAMENTO_PESSOA_INEXISTENTE, 'VENDA_VENDEDOR_INVALIDO'],
    });
    expect(await linhaOrcamento(o.id)).toMatchObject({
      pessoa_id: null,
      vendedor_id: null,
      nome: 'BAR DO ZE',
    });
    expect(await alertas(ALERTA_ORCAMENTO_PESSOA_INEXISTENTE, o.id)).toEqual([
      {
        severidade: 'aviso',
        entidade: 'orcamentos',
        dados: expect.objectContaining({ pessoa_id: inexistente }),
      },
    ]);
    expect(await alertas('VENDA_VENDEDOR_INVALIDO', o.id)).toEqual([
      {
        severidade: 'aviso',
        entidade: 'orcamentos',
        dados: expect.objectContaining({ vendedor_id: vendedor }),
      },
    ]);
  });

  it('a pessoa local em erro retém o orçamento; no Reprocessar a pessoa e o orçamento sobem juntos', async () => {
    const p = await novoPonto();
    const pessoa = structuredClone(FIXTURE_PESSOA);
    pessoa.pessoas_locais.id = uuidv7();
    pessoa.pessoas_locais.cpf_cnpj = null;
    pessoa.pessoas_locais.criado_em = agora();
    pessoa.pessoas_locais.criado_por_id = operador;
    const orc = orcamentoDoCaixa(p, (o) => (o.orcamentos.pessoa_id = pessoa.pessoas_locais.id));
    const evPessoa = evento(p, 'pessoa.criada_no_caixa', pessoa, { hashErrado: true });
    const r = await pushOk(p, [evPessoa, evento(p, 'orcamento.criado_no_caixa', orc)]);
    expect(r.map((x) => x.status)).toEqual(['rejeitado', 'retido']);
    expect(
      await consultar(emp.nomeBanco, 'select 1 from orcamentos where id = $1', [orc.orcamentos.id]),
    ).toHaveLength(0);

    const fila = await amb.http().get(`/api/terminais/${p.terminal}/eventos-erro`).set(bearer());
    expect(fila.status, JSON.stringify(fila.body)).toBe(200);
    const item = (fila.body.itens as Array<{ eventoId: string; id: string }>).find(
      (e) => e.eventoId === evPessoa.evento_id,
    )!;
    const rep = await amb.http().post(`/api/eventos-recebidos/${item.id}/reprocessar`).set(bearer()).send({});
    expect(rep.status, JSON.stringify(rep.body)).toBe(200);
    expect(rep.body).toMatchObject({ status: 'aplicado', dependentes: [{ status: 'aplicado' }] });
    expect((await linhaOrcamento(orc.orcamentos.id)).pessoa_id).toBe(pessoa.pessoas_locais.id);
  });
});

describe('reserva online do orçamento (F3-B60; PDV 24.1, 24.3)', () => {
  it('critério 24.3: dois caixas online não convertem o mesmo orçamento (a segunda reserva 409); o dono renova e solta', async () => {
    const a = await novoPonto();
    const b = await novoPonto();
    const o = await salvarOrcamento(a);

    const consulta = await consultarOrcamento(b, `ORC${String(o.codigo).padStart(5, '0')}`);
    expect(consulta.status, JSON.stringify(consulta.body)).toBe(200);
    expect(respostaOrcamentoOnlineSchema.parse(consulta.body)).toMatchObject({
      id: o.id,
      codigo: o.codigo,
      status: 'aberto',
      ativo: true,
      excluido: false,
      vencido: false,
      reserva: null,
    });

    const requisicao = uuidv7();
    const ra = await reservar(a, o.id, requisicao);
    expect(ra.status, JSON.stringify(ra.body)).toBe(201);
    const reserva = respostaOrcamentoOnlineSchema.parse(ra.body);
    expect(reserva.reserva).toMatchObject({ propria: true, numero_caixa: a.numero });
    const ate = Date.parse(reserva.reserva!.reservado_ate);
    expect(ate - Date.now()).toBeGreaterThan(115 * 60_000);
    expect(ate - Date.now()).toBeLessThanOrEqual(120 * 60_000);
    expect(reserva.versao).toBeGreaterThan(respostaOrcamentoOnlineSchema.parse(consulta.body).versao);

    // A repetição com o mesmo id devolve a resposta gravada, marcada.
    const repetida = await reservar(a, o.id, requisicao);
    expect(repetida.status).toBe(201);
    expect(repetida.headers[CABECALHO_RESPOSTA_REPETIDA.toLowerCase()]).toBe('1');
    expect(repetida.body).toEqual(ra.body);

    // O outro caixa: 409 com o caixa que segura.
    const rb = await reservar(b, o.id);
    expect(rb.status, JSON.stringify(rb.body)).toBe(409);
    expect(rb.body.erro).toMatchObject({
      codigo: 'ORCAMENTO_INDISPONIVEL',
      detalhes: {
        motivo: 'reservado',
        numero_caixa: a.numero,
        reservado_ate: reserva.reserva!.reservado_ate,
      },
    });
    expect((await consultarOrcamento(b, o.codigo)).body.reserva).toMatchObject({
      propria: false,
      numero_caixa: a.numero,
    });

    // O mesmo terminal renova (outro id), sem 409.
    const renovada = await reservar(a, o.id);
    expect(renovada.status, JSON.stringify(renovada.body)).toBe(201);
    expect(Date.parse(renovada.body.reserva.reservado_ate)).toBeGreaterThanOrEqual(ate);

    // A liberação de outro caixa não tem efeito; a do dono solta, e é idempotente.
    const deOutro = await liberar(b, o.id);
    expect(deOutro.status, JSON.stringify(deOutro.body)).toBe(200);
    expect(deOutro.body.reserva).toMatchObject({ propria: false, numero_caixa: a.numero });
    expect((await linhaOrcamento(o.id)).reservado_terminal_id).toBe(a.terminal);
    const solta = await liberar(a, o.id);
    expect(solta.status).toBe(200);
    expect(solta.body.reserva).toBeNull();
    expect(await linhaOrcamento(o.id)).toMatchObject({ reservado_terminal_id: null, reservado_ate: null });
    expect((await liberar(a, o.id)).status).toBe(200);

    // Solta, o outro caixa reserva.
    expect((await reservar(b, o.id)).status).toBe(201);
  });

  it('a reserva vencida não segura (sem tarefa); o vencido reserva; convertido, cancelado, inativo e excluído não', async () => {
    const a = await novoPonto();
    const b = await novoPonto();
    const o = await salvarOrcamento(a);
    expect((await reservar(a, o.id)).status).toBe(201);
    await mudarOrcamento(o.id, "reservado_ate = now() - interval '1 minute'");
    expect((await consultarOrcamento(b, o.codigo)).body.reserva).toBeNull();
    const rb = await reservar(b, o.id);
    expect(rb.status, JSON.stringify(rb.body)).toBe(201);
    expect((await linhaOrcamento(o.id)).reservado_terminal_id).toBe(b.terminal);

    // Vencido (a validade passou no fuso da loja): reserva, porque se importa recalculando.
    const vencido = await salvarOrcamento(a, (x) => {
      x.orcamentos.data = '2026-01-10';
      x.orcamentos.dias_validade = 5;
    });
    expect((await consultarOrcamento(a, vencido.codigo)).body).toMatchObject({
      valido_ate: '2026-01-15',
      vencido: true,
    });
    expect((await reservar(a, vencido.id)).status).toBe(201);

    for (const [set, motivo] of [
      ["status = 'cancelado'", 'cancelado'],
      ['ativo = false', 'inativo'],
      ['excluido_em = now()', 'excluido'],
    ] as const) {
      const x = await salvarOrcamento(a);
      await mudarOrcamento(x.id, set);
      const r = await reservar(a, x.id);
      expect(r.status, JSON.stringify(r.body)).toBe(409);
      expect(r.body.erro).toMatchObject({ codigo: 'ORCAMENTO_INDISPONIVEL', detalhes: { motivo } });
    }
    const convertido = await salvarOrcamento(a);
    await converter(a, convertido.id);
    const r = await reservar(b, convertido.id);
    expect(r.status).toBe(409);
    expect(r.body.erro.detalhes).toMatchObject({ motivo: 'convertido' });
  });

  it('outra loja é 404 com detalhes; o terminal em desativação 403; acima do limite 429', async () => {
    const a = await novoPonto();
    const deOutraLoja = await novoPonto(loja2, 2);
    const o = await salvarOrcamento(a);

    const consulta = await consultarOrcamento(deOutraLoja, o.codigo);
    expect(consulta.status).toBe(404);
    expect(consulta.body.erro).toMatchObject({ codigo: 'NAO_ENCONTRADO', detalhes: { codigo: o.codigo } });
    const reserva = await reservar(deOutraLoja, o.id);
    expect(reserva.status).toBe(404);
    expect(reserva.body.erro).toMatchObject({ codigo: 'NAO_ENCONTRADO', detalhes: { orcamento_id: o.id } });
    expect((await liberar(deOutraLoja, o.id)).status).toBe(404);
    expect((await consultarOrcamento(a, 'ORC-1')).status).toBe(400);

    const desativando = await novoPonto();
    await consultar(
      amb.bancoControle,
      "update terminais_pdv set status = 'desativando', motivo_revogacao = null where id = $1",
      [desativando.terminal],
    );
    for (const r of [
      await consultarOrcamento(desativando, o.codigo),
      await semEsperarTrava(() => reservar(desativando, o.id)),
      await semEsperarTrava(() => liberar(desativando, o.id)),
    ]) {
      expect(r.status, JSON.stringify(r.body)).toBe(403);
      expect(r.body.erro.codigo).toBe('ESCOPO_INVALIDO');
    }
    expect(await linhaOrcamento(o.id)).toMatchObject({ reservado_terminal_id: null });

    const anterior = process.env.SYNC_ONLINE_POR_MINUTO;
    process.env.SYNC_ONLINE_POR_MINUTO = '3';
    try {
      const p = await novoPonto();
      expect((await consultarOrcamento(p, o.codigo)).status).toBe(200);
      expect((await reservar(p, o.id)).status).toBe(201);
      expect((await liberar(p, o.id)).status).toBe(200);
      const r = await semEsperarTrava(() => reservar(p, o.id));
      expect(r.status, JSON.stringify(r.body)).toBe(429);
      expect(r.body.erro.codigo).toBe('LIMITE_TAXA');
      expect(r.headers['retry-after']).toBe('60');
      expect(await linhaOrcamento(o.id)).toMatchObject({ reservado_terminal_id: null });
    } finally {
      if (anterior === undefined) delete process.env.SYNC_ONLINE_POR_MINUTO;
      else process.env.SYNC_ONLINE_POR_MINUTO = anterior;
    }
  });

  it('a guarda do ERP (F3-B61, F3-B62): com a reserva vigente, 409 CONFLITO com o caixa; vencida ou solta, passa', async () => {
    const a = await novoPonto();
    const o = await salvarOrcamento(a);
    const guarda = () =>
      amb.servicos.tenancy.executarNaEmpresa(contexto, () =>
        amb.servicos.tenancy.cx().transacao(async (tx) => {
          const vigente = await reservaVigenteOrcamento(tx, o.id);
          await exigirSemReservaVigente(tx, o.id);
          return vigente;
        }),
      );
    expect(await guarda()).toBeNull();
    expect((await reservar(a, o.id)).status).toBe(201);
    const erro = await guarda().catch((e: unknown) => e);
    expect(erro).toBeInstanceOf(ErroApi);
    expect(erro).toMatchObject({
      codigo: 'CONFLITO',
      status: 409,
      extras: { detalhes: { motivo: 'orcamento_reservado', numero_caixa: a.numero } },
    });
    await mudarOrcamento(o.id, "reservado_ate = now() - interval '1 second'");
    expect(await guarda()).toBeNull();
  });

  it('reserva × push da conversão do mesmo terminal: a reserva espera a 7300001 do push e vê o convertido, sem deadlock', async () => {
    const a = await novoPonto();
    const o = await salvarOrcamento(a);
    const v = venda(a, o.id);
    const [rv] = await pushOk(a, [evento(a, 'venda.finalizada', v, { versao: 3 })]);
    expect(rv).toMatchObject({ status: 'aplicado' });
    const c = await conectar(emp.nomeBanco);
    let push: Promise<Resultado[]>;
    let reserva: Promise<{ status: number; body: Payload }>;
    try {
      await c.query('begin');
      await c.query('select id from orcamentos where id = $1 for update', [o.id]);
      // O push entra primeiro: pega a 7300001 e para na linha do orçamento...
      push = pushOk(a, [
        evento(a, 'orcamento.convertido', {
          orcamento_id: o.id,
          venda_id: v.vendas.id,
          convertido_em: agora(),
        }),
      ]);
      await esperarPresos(c, 1, '%from orcamentos where id%for update%');
      // ...e a reserva do mesmo terminal para na 7300001 (antes da linha de `requisicoes_terminal`).
      reserva = reservar(a, o.id).then((r) => ({ status: r.status, body: r.body as Payload }));
      await esperarPresos(c, 1, undefined, 'advisory');
      await c.query('commit');
    } finally {
      await c.end();
    }
    const [[p], r] = await Promise.all([push!, reserva!]);
    expect(p, JSON.stringify(p)).toMatchObject({ status: 'aplicado' });
    expect(r.status, JSON.stringify(r.body)).toBe(409);
    expect(r.body).toMatchObject({
      erro: { codigo: 'ORCAMENTO_INDISPONIVEL', detalhes: { motivo: 'convertido' } },
    });
    expect(await linhaOrcamento(o.id)).toMatchObject({
      status: 'convertido',
      venda_id: v.vendas.id,
      reservado_terminal_id: null,
    });
  });
});

describe('orcamento.convertido (F3-B60; SYNC 9.19; PDV 24.3)', () => {
  it('grava a venda e limpa a reserva; a mesma venda sem efeito; a conversão offline em outro caixa aplica e alerta', async () => {
    const a = await novoPonto();
    const b = await novoPonto();
    const o = await salvarOrcamento(a);
    expect((await reservar(a, o.id)).status).toBe(201);
    const primeira = await converter(a, o.id);
    expect(primeira.resultado.resultado).toEqual({ orcamento_id: o.id, venda_id: primeira.vendaId });
    const linha = await linhaOrcamento(o.id);
    expect(linha).toMatchObject({
      status: 'convertido',
      venda_id: primeira.vendaId,
      reservado_terminal_id: null,
      reservado_ate: null,
    });
    expect(linha.convertido_em).not.toBeNull();

    // A mesma conversão de novo (outro evento): sem efeito.
    const [mesma] = await pushOk(a, [
      evento(a, 'orcamento.convertido', {
        orcamento_id: o.id,
        venda_id: primeira.vendaId,
        convertido_em: agora(),
      }),
    ]);
    expect(mesma).toMatchObject({ status: 'aplicado', resultado: { ja_existia: true } });

    // O caixa B estava offline e converteu o mesmo orçamento pelo espelho: aplica, a primeira fica, alerta crítico.
    const segunda = await converter(b, o.id);
    expect(segunda.resultado.resultado).toMatchObject({
      venda_id: primeira.vendaId,
      convertido_duas_vezes: true,
      alertas: [ALERTA_ORCAMENTO_CONVERTIDO_DUAS_VEZES],
    });
    expect((await linhaOrcamento(o.id)).venda_id).toBe(primeira.vendaId);
    expect(await alertas(ALERTA_ORCAMENTO_CONVERTIDO_DUAS_VEZES, segunda.vendaId)).toEqual([
      {
        severidade: 'critico',
        entidade: 'vendas',
        dados: expect.objectContaining({ orcamento_id: o.id, venda_original_id: primeira.vendaId }),
      },
    ]);
    const auditoria = await consultar<{ acao: string; depois: Payload }>(
      emp.nomeBanco,
      "select acao, depois from auditoria where entidade = 'orcamentos' and registro_id = $1 and acao = 'converter' order by ocorrido_em, id",
      [o.id],
    );
    expect(auditoria.map((x) => x.depois.segunda_venda_id ?? null)).toEqual([null, segunda.vendaId]);
    // No painel de críticos do Dashboard (D231), com o link à segunda venda.
    const painel = await amb.http().get('/api/dashboard').set(bearer());
    expect(painel.status, JSON.stringify(painel.body)).toBe(200);
    expect(painel.body.alertasCriticos.recentes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ tipo: ALERTA_ORCAMENTO_CONVERTIDO_DUAS_VEZES, vendaId: segunda.vendaId }),
      ]),
    );
  });

  it('o cancelado no ERP aplica com alerta; a venda com um orçamento desconhecido aplica com alerta', async () => {
    const a = await novoPonto();
    const o = await salvarOrcamento(a);
    await mudarOrcamento(o.id, "status = 'cancelado'");
    const c = await converter(a, o.id);
    expect(c.resultado.resultado).toMatchObject({ alertas: [ALERTA_ORCAMENTO_CANCELADO_CONVERTIDO] });
    expect(await linhaOrcamento(o.id)).toMatchObject({ status: 'convertido', venda_id: c.vendaId });
    expect(await alertas(ALERTA_ORCAMENTO_CANCELADO_CONVERTIDO, c.vendaId)).toHaveLength(1);

    const desconhecido = uuidv7();
    const v = venda(a, desconhecido);
    const [r] = await pushOk(a, [evento(a, 'venda.finalizada', v, { versao: 3 })]);
    expect(r).toMatchObject({ status: 'aplicado' });
    expect(await alertas(ALERTA_ORCAMENTO_DESCONHECIDO, v.vendas.id)).toEqual([
      {
        severidade: 'aviso',
        entidade: 'vendas',
        dados: expect.objectContaining({ orcamento_id: desconhecido }),
      },
    ]);
    const [gravada] = await consultar<{ orcamento_id: string }>(
      emp.nomeBanco,
      'select orcamento_id from vendas where id = $1',
      [v.vendas.id],
    );
    expect(gravada!.orcamento_id).toBe(desconhecido);

    // O orçamento de outra loja: aplica com o mesmo aviso, marcando `outra_loja`; o orçamento não muda.
    const deOutraLoja = await novoPonto(loja2, 2);
    const v2 = venda(deOutraLoja, (await salvarOrcamento(a)).id);
    const [r2] = await pushOk(deOutraLoja, [evento(deOutraLoja, 'venda.finalizada', v2, { versao: 3 })]);
    expect(r2).toMatchObject({ status: 'aplicado' });
    expect(await alertas(ALERTA_ORCAMENTO_DESCONHECIDO, v2.vendas.id)).toEqual([
      expect.objectContaining({ dados: expect.objectContaining({ outra_loja: true }) }),
    ]);
    expect((await linhaOrcamento(v2.vendas.orcamento_id!)).status).toBe('aberto');
  });

  it('o excluído no ERP (F3-B61) aplica com o aviso do cancelado, marcando `excluido`; a linha continua excluída', async () => {
    const a = await novoPonto();
    const o = await salvarOrcamento(a);
    await mudarOrcamento(o.id, 'excluido_em = now()');
    const c = await converter(a, o.id);
    expect(c.resultado.resultado).toMatchObject({ alertas: [ALERTA_ORCAMENTO_CANCELADO_CONVERTIDO] });
    expect(await linhaOrcamento(o.id)).toMatchObject({ status: 'convertido', venda_id: c.vendaId });
    expect(
      await consultar(emp.nomeBanco, 'select 1 from orcamentos where id = $1 and excluido_em is not null', [
        o.id,
      ]),
    ).toHaveLength(1);
    expect(await alertas(ALERTA_ORCAMENTO_CANCELADO_CONVERTIDO, c.vendaId)).toEqual([
      {
        severidade: 'aviso',
        entidade: 'vendas',
        dados: expect.objectContaining({ orcamento_id: o.id, cancelado: false, excluido: true }),
      },
    ]);
  });

  it('recusa a venda que não chegou, a de outra loja e a que não importou o orçamento; o orçamento que não chegou e o de outra loja', async () => {
    // Cada recusa num caixa próprio: a conversão recusada fica em `erro` e, pelo agregado do orçamento (SYNC 8.5),
    // reteria a próxima conversão do mesmo orçamento no mesmo caixa.
    const a = await novoPonto();
    const b = await novoPonto();
    const deOutraLoja = await novoPonto(loja2, 2);
    const o = await salvarOrcamento(a);
    // A reserva de outro caixa: nenhuma recusa abaixo a solta.
    expect((await reservar(b, o.id)).status).toBe(201);

    // A venda da conversão nunca chegou à nuvem.
    const [semVenda] = await pushOk(a, [evento(a, 'orcamento.convertido', conversao(o.id, uuidv7()))]);
    expect(semVenda).toMatchObject({ status: 'rejeitado', erro: { codigo: 'REFERENCIA_INEXISTENTE' } });

    // A venda é de outra loja (um caixa da loja 1 citando a venda que a loja 2 fez com este orçamento).
    const v2 = venda(deOutraLoja, o.id);
    expect(
      (await pushOk(deOutraLoja, [evento(deOutraLoja, 'venda.finalizada', v2, { versao: 3 })]))[0],
    ).toMatchObject({ status: 'aplicado' });
    const c1 = await novoPonto();
    const [vendaOutraLoja] = await pushOk(c1, [
      evento(c1, 'orcamento.convertido', conversao(o.id, v2.vendas.id)),
    ]);
    expect(vendaOutraLoja).toMatchObject({ status: 'rejeitado', erro: { codigo: 'ESCOPO_INVALIDO' } });

    // O orçamento é de outra loja (a loja 2 convertendo, com a venda dela, o orçamento da loja 1).
    const [orcamentoOutraLoja] = await pushOk(deOutraLoja, [
      evento(deOutraLoja, 'orcamento.convertido', conversao(o.id, v2.vendas.id)),
    ]);
    expect(orcamentoOutraLoja).toMatchObject({ status: 'rejeitado', erro: { codigo: 'ESCOPO_INVALIDO' } });

    // A venda é da loja, mas não importou este orçamento (nenhum, ou outro): defeito do caixa.
    for (const orcamentoDaVenda of [null, (await salvarOrcamento(a)).id]) {
      const c = await novoPonto();
      const v = venda(c, orcamentoDaVenda);
      expect((await pushOk(c, [evento(c, 'venda.finalizada', v, { versao: 3 })]))[0]).toMatchObject({
        status: 'aplicado',
      });
      const [outraVenda] = await pushOk(c, [evento(c, 'orcamento.convertido', conversao(o.id, v.vendas.id))]);
      expect(outraVenda).toMatchObject({
        status: 'rejeitado',
        erro: { codigo: 'PAYLOAD_INVALIDO', mensagem: expect.stringMatching(/não importou este orçamento/) },
      });
    }

    // O orçamento nunca chegou (a venda o cita, com o aviso de desconhecido).
    const inexistente = uuidv7();
    const v = venda(a, inexistente);
    expect((await pushOk(a, [evento(a, 'venda.finalizada', v, { versao: 3 })]))[0]).toMatchObject({
      status: 'aplicado',
    });
    const [semOrcamento] = await pushOk(a, [
      evento(a, 'orcamento.convertido', conversao(inexistente, v.vendas.id)),
    ]);
    expect(semOrcamento).toMatchObject({ status: 'rejeitado', erro: { codigo: 'REFERENCIA_INEXISTENTE' } });

    expect(await linhaOrcamento(o.id)).toMatchObject({
      status: 'aberto',
      venda_id: null,
      reservado_terminal_id: b.terminal,
    });
  });
});

describe('dependências da venda e da conversão (F3-B60; SYNC 8.5)', () => {
  it('o orçamento criado no caixa em erro retém a venda e a conversão; o Reprocessar dele aplica as três, em ordem', async () => {
    const a = await novoPonto();
    const orc = orcamentoDoCaixa(a);
    const v = venda(a, orc.orcamentos.id);
    const evCriado = evento(a, 'orcamento.criado_no_caixa', orc, { hashErrado: true });
    const r = await pushOk(a, [
      evCriado,
      evento(a, 'venda.finalizada', v, { versao: 3 }),
      evento(a, 'orcamento.convertido', conversao(orc.orcamentos.id, v.vendas.id)),
    ]);
    expect(r.map((x) => x.status)).toEqual(['rejeitado', 'retido', 'retido']);

    const rep = await reprocessar(await itemDaFila(a, evCriado.evento_id));
    expect(rep.status, JSON.stringify(rep.body)).toBe(200);
    expect(rep.body).toMatchObject({
      status: 'aplicado',
      dependentes: [{ status: 'aplicado' }, { status: 'aplicado' }],
    });
    expect(await linhaOrcamento(orc.orcamentos.id)).toMatchObject({
      origem: 'pdv',
      status: 'convertido',
      venda_id: v.vendas.id,
    });
    // A venda subiu depois do orçamento: nada de "orçamento desconhecido".
    expect(await alertas(ALERTA_ORCAMENTO_DESCONHECIDO, v.vendas.id)).toHaveLength(0);
  });

  it('a venda em erro retém a conversão, que não a retém de volta: o Reprocessar da venda aplica as duas', async () => {
    const a = await novoPonto();
    const o = await salvarOrcamento(a);
    const v = venda(a, o.id);
    const evVenda = evento(a, 'venda.finalizada', v, { versao: 3, hashErrado: true });
    const r = await pushOk(a, [evVenda, evento(a, 'orcamento.convertido', conversao(o.id, v.vendas.id))]);
    expect(r.map((x) => x.status)).toEqual(['rejeitado', 'retido']);
    expect((await linhaOrcamento(o.id)).status).toBe('aberto');

    const rep = await reprocessar(await itemDaFila(a, evVenda.evento_id));
    expect(rep.status, JSON.stringify(rep.body)).toBe(200);
    expect(rep.body).toMatchObject({ status: 'aplicado', dependentes: [{ status: 'aplicado' }] });
    expect(await linhaOrcamento(o.id)).toMatchObject({ status: 'convertido', venda_id: v.vendas.id });
  });
});

describe('versões e descida (F3-B60, F3-B65)', () => {
  it('os dois tipos anunciados na v1 (release R5); o salvo num caixa desce ao outro caixa da loja pelo operacao', async () => {
    const a = await novoPonto();
    const b = await novoPonto();
    const estado = await amb.http().get('/sync/estado').set(cabecalhos(a.token));
    expect(estado.status).toBe(200);
    expect(estado.body.versoes_schema['orcamento.criado_no_caixa']).toEqual([1]);
    expect(estado.body.versoes_schema['orcamento.convertido']).toEqual([1]);

    const o = await salvarOrcamento(a);
    const linhas: Array<{ tabela: string; linha: Payload }> = [];
    let cursor = '0';
    for (let i = 0; i < 100; i++) {
      const r = await amb
        .http()
        .get(`/sync/pull?fluxo=operacao&desde=${cursor}&limite=2000`)
        .set(cabecalhos(b.token));
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      respostaPullSchema.parse(r.body);
      linhas.push(...r.body.alteracoes);
      cursor = r.body.novo_cursor;
      if (!r.body.tem_mais) break;
    }
    expect(linhas.find((l) => l.tabela === 'orcamentos' && l.linha.id === o.id)?.linha).toMatchObject({
      codigo: o.codigo,
      origem: 'pdv',
      origem_terminal_id: a.terminal,
    });
    expect(
      linhas.filter((l) => l.tabela === 'itens_orcamento' && l.linha.orcamento_id === o.id),
    ).toHaveLength(1);
  });
});

describe('o orçamento do ERP e o caixa (F3-B61; ERP 15.1; PDV 24.3)', () => {
  const api = () => amb.http();
  /** Todas as linhas do fluxo `operacao` que o caixa `p` recebe desde o início. */
  async function puxar(p: Ponto): Promise<Array<{ tabela: string; linha: Payload }>> {
    const linhas: Array<{ tabela: string; linha: Payload }> = [];
    let cursor = '0';
    for (let i = 0; i < 100; i++) {
      const r = await api()
        .get(`/sync/pull?fluxo=operacao&desde=${cursor}&limite=2000`)
        .set(cabecalhos(p.token));
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      linhas.push(...r.body.alteracoes);
      cursor = r.body.novo_cursor;
      if (!r.body.tem_mais) break;
    }
    return linhas;
  }
  const criarNoErp = async (itens: Array<Record<string, unknown>>) => {
    const r = await api()
      .post('/api/orcamentos')
      .set(bearer())
      .send({ lojaId: loja, nome: 'CLIENTE ERP', data: agora().slice(0, 10), diasValidade: 15, itens });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    return r.body as {
      id: string;
      codigo: number;
      versao: number;
      itens: Array<{ id: string; sequencia: number }>;
    };
  };

  it('o salvo no caixa aparece em Vendas › Orçamentos (critério 24.3) com a origem e o caixa', async () => {
    const a = await novoPonto();
    const o = await salvarOrcamento(a);
    const lista = await api()
      .get(`/api/orcamentos?nome=${encodeURIComponent('bar do ze')}`)
      .set(bearer());
    expect(lista.status, JSON.stringify(lista.body)).toBe(200);
    expect(lista.body.itens.find((x: { id: string }) => x.id === o.id)).toMatchObject({
      codigo: o.codigo,
      origem: 'pdv',
      situacao: 'aberto',
      total: '363.66',
      subtotalBruto: '382.80',
    });
    const det = await api().get(`/api/orcamentos/${o.id}`).set(bearer());
    expect(det.status).toBe(200);
    expect(det.body).toMatchObject({
      origemNumeroCaixa: a.numero,
      descontoTipo: 'percentual',
      reserva: null,
    });
    expect(det.body.itens).toHaveLength(1);
  });

  it('o do ERP o caixa consulta e reserva; reservado, o ERP não edita, cancela nem exclui; Liberar reserva solta', async () => {
    const a = await novoPonto();
    const o = await criarNoErp([{ produtoId: produto, quantidade: '3' }]);
    const c = await consultarOrcamento(a, o.codigo);
    expect(c.status, JSON.stringify(c.body)).toBe(200);
    expect(respostaOrcamentoOnlineSchema.parse(c.body)).toMatchObject({
      id: o.id,
      status: 'aberto',
      vencido: false,
    });
    const r = await reservar(a, o.id);
    expect(r.status, JSON.stringify(r.body)).toBe(201);

    const det = (await api().get(`/api/orcamentos/${o.id}`).set(bearer())).body;
    expect(det.reserva).toMatchObject({ numeroCaixa: a.numero });
    const corpo = {
      versao: det.versao,
      nome: 'CLIENTE ERP',
      data: det.data,
      diasValidade: 15,
      itens: [{ id: det.itens[0].id, produtoId: produto, quantidade: '4' }],
    };
    // O horário da reserva vai na mensagem, no fuso da loja (a tela mostra a mensagem como veio).
    const [{ hora }] = (await consultar<{ hora: string }>(
      emp.nomeBanco,
      `select to_char(o.reservado_ate at time zone l.fuso_horario, 'HH24:MI') as hora
         from orcamentos o join lojas l on l.id = o.loja_id where o.id = $1`,
      [o.id],
    )) as [{ hora: string }];
    for (const recusa of [
      await api().put(`/api/orcamentos/${o.id}`).set(bearer()).send(corpo),
      await api().post(`/api/orcamentos/${o.id}/cancelar`).set(bearer()),
      await api().delete(`/api/orcamentos/${o.id}`).set(bearer()),
    ]) {
      expect(recusa.status, JSON.stringify(recusa.body)).toBe(409);
      expect(recusa.body.detalhes).toMatchObject({ motivo: 'orcamento_reservado', numero_caixa: a.numero });
      // (a reserva que passa da meia-noite da loja leva também o dia: "até 29/12 00:10")
      expect(recusa.body.mensagem).toMatch(
        new RegExp(
          `caixa ${String(a.numero).padStart(2, '0')} o importou e o reservou até (\\d{2}/\\d{2} )?${hora}\\.`,
        ),
      );
    }
    // A resposta do cliente não mexe no que o caixa importa: a reserva não a impede.
    const resp = await api()
      .post(`/api/orcamentos/${o.id}/resposta`)
      .set(bearer())
      .send({ versao: det.versao, respondido: 'aprovado' });
    expect(resp.status, JSON.stringify(resp.body)).toBe(200);

    const lib = await api()
      .post(`/api/orcamentos/${o.id}/liberar-reserva`)
      .set(bearer())
      .send({ motivo: 'O caixa travou com a venda aberta' });
    expect(lib.status, JSON.stringify(lib.body)).toBe(200);
    expect(lib.body.reserva).toBeNull();
    expect((await linhaOrcamento(o.id)).reservado_terminal_id).toBeNull();
    const [aud] = await consultar<{ descricao: string }>(
      emp.nomeBanco,
      "select descricao from auditoria where entidade = 'orcamentos' and acao = 'liberacao' and registro_id = $1",
      [o.id],
    );
    expect(aud?.descricao).toContain('O caixa travou com a venda aberta');
    // Sem reserva vigente, liberar de novo é 409; editar agora passa (e volta a resposta a "sem resposta").
    expect(
      (
        await api()
          .post(`/api/orcamentos/${o.id}/liberar-reserva`)
          .set(bearer())
          .send({ motivo: 'De novo, sem reserva' })
      ).status,
    ).toBe(409);
    const ok = await api()
      .put(`/api/orcamentos/${o.id}`)
      .set(bearer())
      .send({ ...corpo, versao: lib.body.versao });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body).toMatchObject({ respondido: 'nao', total: '40.00' });
    // O caixa que a reservou de novo converte normalmente (a reserva do ERP não muda a conversão).
    expect((await reservar(a, o.id)).status).toBe(201);
    await converter(a, o.id);
    expect(await linhaOrcamento(o.id)).toMatchObject({ status: 'convertido', reservado_terminal_id: null });
  });

  it('o item removido e o orçamento excluído descem como excluídos (tombstone) pelo operacao', async () => {
    const a = await novoPonto();
    const o = await criarNoErp([
      { produtoId: produto, quantidade: '1' },
      { produtoId: produto, quantidade: '2' },
    ]);
    const [primeiro, segundo] = o.itens;
    const sem = await api()
      .put(`/api/orcamentos/${o.id}`)
      .set(bearer())
      .send({
        versao: o.versao,
        nome: 'CLIENTE ERP',
        data: agora().slice(0, 10),
        diasValidade: 15,
        itens: [{ id: segundo!.id, produtoId: produto, quantidade: '2' }],
      });
    expect(sem.status, JSON.stringify(sem.body)).toBe(200);
    let linhas = await puxar(a);
    const item = (id: string) =>
      linhas.filter((l) => l.tabela === 'itens_orcamento' && l.linha.id === id).at(-1)?.linha;
    expect(item(primeiro!.id)?.excluido_em).not.toBeNull();
    expect(item(segundo!.id)?.excluido_em ?? null).toBeNull();

    expect((await api().delete(`/api/orcamentos/${o.id}`).set(bearer())).status).toBe(204);
    linhas = await puxar(a);
    const cab = linhas.filter((l) => l.tabela === 'orcamentos' && l.linha.id === o.id).at(-1)?.linha;
    expect(cab?.excluido_em).not.toBeNull();
    expect(item(segundo!.id)?.excluido_em).not.toBeNull();
    // O caixa vê o excluído como excluído na consulta online (não importa).
    expect((await consultarOrcamento(a, o.codigo)).body).toMatchObject({ excluido: true });
    expect((await reservar(a, o.id)).status).toBe(409);
  });

  // F3-B62: o "Converter em venda" do ERP (o rascunho da venda do ERP é do caixa 0 da loja).
  const converterNoErp = (id: string, versao: number) =>
    api().post(`/api/orcamentos/${id}/converter`).set(bearer()).send({ versao });
  const caixaZero = async () => {
    await consultar(
      emp.nomeBanco,
      `insert into caixas (loja_id, numero, sistema)
       select $1, 0, true where not exists (select 1 from caixas where loja_id = $1 and numero = 0)`,
      [loja],
    );
  };

  it('F3-B62: com a reserva vigente de um caixa, converter no ERP é 409; solta a reserva, converte e desce Convertido', async () => {
    await caixaZero();
    const a = await novoPonto();
    const o = await criarNoErp([{ produtoId: produto, quantidade: '2' }]);
    expect((await reservar(a, o.id)).status).toBe(201);
    const r = await converterNoErp(o.id, o.versao);
    expect(r.status, JSON.stringify(r.body)).toBe(409);
    expect(r.body.detalhes).toMatchObject({ motivo: 'orcamento_reservado', numero_caixa: a.numero });
    expect((await linhaOrcamento(o.id)).status).toBe('aberto');
    const lib = await api()
      .post(`/api/orcamentos/${o.id}/liberar-reserva`)
      .set(bearer())
      .send({ motivo: 'O cliente veio fechar a compra no escritório' });
    expect(lib.status, JSON.stringify(lib.body)).toBe(200);
    const ok = await converterNoErp(o.id, lib.body.versao);
    expect(ok.status, JSON.stringify(ok.body)).toBe(201);
    const cab = (await puxar(a))
      .filter((l) => l.tabela === 'orcamentos' && l.linha.id === o.id)
      .at(-1)?.linha;
    expect(cab).toMatchObject({ status: 'convertido', venda_id: ok.body.vendaId });
    // Excluir o rascunho devolve o orçamento: desce Aberto, e o caixa volta a poder reservá-lo.
    expect((await api().delete(`/api/vendas/${ok.body.vendaId}`).set(bearer())).status).toBe(204);
    const volta = (await puxar(a))
      .filter((l) => l.tabela === 'orcamentos' && l.linha.id === o.id)
      .at(-1)?.linha;
    expect(volta).toMatchObject({ status: 'aberto', venda_id: null, convertido_em: null });
    expect((await reservar(a, o.id)).status).toBe(201);
  });

  it('F3-B62: o caixa também converteu (offline): excluir o rascunho não reabre, o orçamento aponta para a venda do caixa', async () => {
    await caixaZero();
    const a = await novoPonto();
    const o = await criarNoErp([{ produtoId: produto, quantidade: '1' }]);
    const erp = await converterNoErp(o.id, o.versao);
    expect(erp.status, JSON.stringify(erp.body)).toBe(201);
    // O caixa tinha importado o orçamento sem internet e converteu depois: a nuvem aceita a venda e alerta (PDV 24.3).
    const { vendaId, resultado } = await converter(a, o.id);
    expect(resultado.resultado).toMatchObject({ venda_id: erp.body.vendaId, convertido_duas_vezes: true });
    expect((await linhaOrcamento(o.id)).venda_id).toBe(erp.body.vendaId);
    expect((await api().delete(`/api/vendas/${erp.body.vendaId}`).set(bearer())).status).toBe(204);
    expect(await linhaOrcamento(o.id)).toMatchObject({ status: 'convertido', venda_id: vendaId });
    const [aud] = await consultar<{ descricao: string }>(
      emp.nomeBanco,
      `select descricao from auditoria where entidade = 'orcamentos' and registro_id = $1 and acao = 'editar'
        order by ocorrido_em desc limit 1`,
      [o.id],
    );
    expect(aud?.descricao).toContain('continua convertido');
  });
});
