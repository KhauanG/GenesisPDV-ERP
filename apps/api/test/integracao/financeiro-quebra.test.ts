/**
 * A quebra e a sobra de caixa no financeiro (Fase 4, F4-B18; ERP 14.9; SYNC 10.3 item 6; F4-Q4 = D297; README da API ›
 * decisão 326), pelo push real e pela conferência do ERP: com `financeiro.integracao_ligada`, a conferência com R$ 5,00
 * a menos no dinheiro lança a "Quebra de caixa" quitada na "Caixa – loja" (o extrato com o link à sessão) e o cartão
 * com diferença não lança; refazer estorna a anterior e lança a nova (três conferências = três contas e dois estornos,
 * sem colidir na chave), e refazer com o valor certo faz a quebra sumir; a sobra é a receber; a diferença zero não
 * lança; sem a "Caixa – loja" a conferência do ERP é 422 `financeiro_pendente` e nada fica gravado. Com
 * `financeiro.lanca_quebra_automatica` (fixa depois de ligada a integração), o `caixa.fechado` já lança o que o operador
 * contou, o fechamento reenviado não lança de novo e a primeira conferência substitui a automática; sem a "Caixa – loja"
 * o caixa abre o `FINANCEIRO_PENDENTE` da sessão, que a conferência fecha depois de cadastrada a conta. A recusa de
 * dado do núcleo (um gatilho de teste): no ERP, 422 `nucleo_recusou` sem nada gravado; no retroativo, o estorno da
 * anterior desfeito junto e o alerta da sessão; no caixa, o fechamento aplicado e o alerta. Os testes dependem da ordem
 * do arquivo (a chave automática ligada no meio).
 */
import { createHash, generateKeyPairSync, type KeyObject } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
  ALERTA_FINANCEIRO_PENDENTE,
  CONTRATOS_EVENTOS,
  jcs,
  respostaPushSchema,
  type Ativar,
  type ExtratoContaCorrente,
  type SessaoCaixaDetalhe,
} from '@genesis/shared';
import { uuidv7 } from 'uuidv7';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { aplicarQuebraSobra } from '../../src/financeiro/integracao/aplicar-quebra-sobra.js';
import type { ContextoEmpresa } from '../../src/tenancy/contexto.js';
import type { DbEmpresa } from '../../src/tenancy/tenancy.js';
import { consultar, criarAmbiente, criarLoja, type Ambiente, type EmpresaTeste } from './ambiente.js';

const FIXTURES = new URL('../../../../packages/shared/testes/sync/', import.meta.url);
const ATIVAR = JSON.parse(readFileSync(new URL('ativar.requisicao.json', FIXTURES), 'utf8')) as Ativar;
const DIA = '2026-12-28';

let amb: Ambiente;
let emp: EmpresaTeste;
let contexto: ContextoEmpresa;
let loja: string;
let loja2: string;
let tokenAdmin: string;
let operador: string;
let dinheiro: string;
let debito: string;
let caixaLoja: string;
let planoQuebra: string;
let planoSobra: string;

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
}

let numeroCaixa = 0;

const linhaDoPonto = (p: Ponto) => ({
  loja_id: p.loja,
  caixa_id: p.caixa,
  numero_caixa: p.numero,
  terminal_id: p.terminal,
});

function evento(p: Ponto, tipo: keyof typeof CONTRATOS_EVENTOS, payload: Payload) {
  const contrato = CONTRATOS_EVENTOS[tipo];
  return {
    evento_id: uuidv7(),
    sequencia: ++p.seq,
    tipo,
    versao_schema: 1,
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
  const resultados = r.body.resultados as Resultado[];
  expect(
    resultados.map((x) => x.status),
    JSON.stringify(resultados),
  ).toEqual(eventos.map(() => 'aplicado'));
  return resultados;
}

async function ativar(lojaId: string, caixa: string) {
  const g = await amb
    .http()
    .post('/api/terminais/ativacoes')
    .set(bearer())
    .send({ lojaId, caixaId: caixa, descricao: 'PC do balcão', validadeHoras: 24 });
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
  return { terminal: r.body.terminal_id as string, token: r.body.token as string };
}

async function novoPonto(lojaId = loja): Promise<Ponto> {
  const numero = ++numeroCaixa;
  const [{ id: caixa }] = (await consultar<{ id: string }>(
    emp.nomeBanco,
    'insert into caixas (loja_id, numero, descricao) values ($1, $2, $3) returning id',
    [lojaId, numero, `Caixa ${String(numero).padStart(2, '0')}`],
  )) as [{ id: string }];
  return { loja: lojaId, caixa, numero, ...(await ativar(lojaId, caixa)), seq: 0 };
}

/** A abertura sem fundo: a sessão sem dinheiro de abertura (a quebra é o único lançamento na "Caixa – loja"). */
function abertura(p: Ponto) {
  return {
    sessoes_caixa: {
      id: uuidv7(),
      ...linhaDoPonto(p),
      operador_id: operador,
      status: 'aberta',
      dia_operacional: DIA,
      aberta_em: horasAtras(4),
      abertura_automatica: false,
      fundo_troco: '0.00',
      sessao_anterior_id: null,
      valor_recebido_anterior: null,
      diferenca_recebimento: null,
      fechada_em: null,
    },
    movimentos_caixa: [],
    contagem_cedulas: null,
  };
}

interface FormaContada {
  forma: string;
  tipo: string;
  calculado: string;
  digitado: string;
}

/** O fechamento sem vendas que zera o caixa, com as formas contadas (calculado × digitado), sem sangria de fechamento. */
function fechamento(p: Ponto, sessao: string, formas: FormaContada[]) {
  const id = uuidv7();
  const soma = (campo: 'calculado' | 'digitado') =>
    (formas.reduce((s, f) => s + Math.round(Number(f[campo]) * 100), 0) / 100).toFixed(2);
  return {
    sessoes_caixa: { id: sessao, status: 'fechada', fechada_em: agora() },
    fechamentos_caixa: {
      id,
      sessao_caixa_id: sessao,
      ...linhaDoPonto(p),
      tipo: 'fechamento',
      zera_caixa: true,
      usuario_anterior_id: operador,
      usuario_subsequente_id: null,
      valor_caixa: '0.00',
      total_calculado: soma('calculado'),
      total_digitado: soma('digitado'),
      justificativa: null,
      recontagem: false,
      fechamento_cego: true,
      ocorrido_em: agora(),
      dia_operacional: DIA,
      resumo: { qtd_vendas: 0, total_vendas: '0.00', ultima_sequencia_evento: Math.max(1, p.seq) },
    },
    fechamentos_caixa_formas: formas.map((f) => ({
      id: uuidv7(),
      fechamento_id: id,
      forma_pagamento_id: f.forma,
      descricao_forma: f.tipo === 'dinheiro' ? 'Dinheiro' : 'Cartão de Débito',
      tipo_forma: f.tipo,
      valor_calculado: f.calculado,
      valor_digitado: f.digitado,
      quantidade_pagamentos: 0,
      preenchido_automatico: false,
      valor_primeira_contagem: null,
    })),
    movimentos_caixa: [],
  };
}

const emDinheiro = (calculado: string, digitado: string): FormaContada => ({
  forma: dinheiro,
  tipo: 'dinheiro',
  calculado,
  digitado,
});
const noDebito = (calculado: string, digitado: string): FormaContada => ({
  forma: debito,
  tipo: 'cartao_debito',
  calculado,
  digitado,
});

/** Abre e fecha um caixa pelo push; devolve a sessão, o fechamento e o resultado do `caixa.fechado`. */
async function caixaFechado(p: Ponto, formas: FormaContada[]) {
  const a = abertura(p);
  const s = a.sessoes_caixa.id;
  const f = fechamento(p, s, formas);
  const evA = evento(p, 'caixa.aberto', a);
  const evF = evento(p, 'caixa.fechado', f);
  const r = await pushOk(p, [evA, evF]);
  return { sessao: s, fechamentoId: f.fechamentos_caixa.id, f, evF, resultado: r[1]!.resultado! };
}

const detalhe = async (sessao: string): Promise<SessaoCaixaDetalhe> => {
  const r = await amb.http().get(`/api/sessoes-caixa/${sessao}`).set(bearer());
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body as SessaoCaixaDetalhe;
};

const conferir = async (sessao: string, valores: Record<string, string>) => {
  const d = await detalhe(sessao);
  return amb
    .http()
    .post(`/api/sessoes-caixa/${sessao}/conferir`)
    .set(bearer())
    .send({
      versao: d.conferencia?.versao ?? null,
      formas: d.formas.map((f) => ({
        formaPagamentoId: f.formaPagamentoId,
        valorConferido: valores[f.formaPagamentoId] ?? f.valorInformado,
      })),
      observacao: '',
    });
};

const conferirOk = async (sessao: string, valores: Record<string, string>) => {
  const r = await conferir(sessao, valores);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body as SessaoCaixaDetalhe;
};

interface ContaDaQuebra {
  id: string;
  codigo: number;
  tipo: string;
  origem_item: string;
  descricao: string;
  plano_contas_id: string;
  conta_corrente_prevista_id: string;
  valor_total: string;
  data_lancamento: string;
  situacao: string;
}

const contasDoFechamento = (fechamentoId: string) =>
  consultar<ContaDaQuebra>(
    emp.nomeBanco,
    `select c.id, c.codigo, c.tipo, c.origem_item, c.descricao, c.plano_contas_id, c.conta_corrente_prevista_id,
            c.valor_total::text, c.data_lancamento::text, p.situacao
       from contas_financeiras c join parcelas_financeiras p on p.conta_id = c.id and p.excluido_em is null
      where c.origem = 'fechamento_caixa' and c.origem_id = $1 and c.excluido_em is null
      order by c.codigo`,
    [fechamentoId],
  );

/** A soma dos movimentos da "Caixa – loja" que vieram das contas deste fechamento (as baixas e os estornos delas). */
const saldoDaQuebra = async (fechamentoId: string) =>
  (
    (await consultar<{ saldo: string; n: number }>(
      emp.nomeBanco,
      `select coalesce(sum(case when m.natureza = 'entrada' then m.valor else -m.valor end), 0)::text as saldo,
              count(*)::int as n
         from movimentos_conta_corrente m
         join baixas_financeiras b on b.id = m.origem_id and m.origem in ('baixa', 'estorno')
         join parcelas_financeiras p on p.id = b.parcela_id
         join contas_financeiras c on c.id = p.conta_id
        where c.origem = 'fechamento_caixa' and c.origem_id = $1 and m.conta_corrente_id = $2`,
      [fechamentoId, caixaLoja],
    )) as [{ saldo: string; n: number }]
  )[0];

const contaDaConferencia = async (fechamentoId: string) =>
  (
    (await consultar<{ conta_financeira_id: string | null }>(
      emp.nomeBanco,
      'select conta_financeira_id from conferencias_caixa where fechamento_id = $1',
      [fechamentoId],
    )) as [{ conta_financeira_id: string | null }]
  )[0].conta_financeira_id;

const alerta = async (chave: string) =>
  (
    await consultar<{ entidade: string; registro_id: string; resolvido_em: Date | null; dados: Payload }>(
      emp.nomeBanco,
      `select entidade, registro_id, resolvido_em, dados from alertas
        where tipo = $1 and chave_deduplicacao = $2 and excluido_em is null`,
      [ALERTA_FINANCEIRO_PENDENTE, chave],
    )
  )[0];

const naEmpresa = <T>(fn: (tx: DbEmpresa) => Promise<T>) =>
  amb.servicos.tenancy.executarNaEmpresa(contexto, () =>
    amb.servicos.tenancy.cx().transacao((tx: DbEmpresa) => fn(tx), { travaVersao: true }),
  );

/**
 * Um gatilho que recusa a conta nova só deste fechamento (o `raise exception` é o P0001), como o do financeiro da venda:
 * a recusa de dado do núcleo depois do gerador, que cai no `rollback to savepoint financeiro_quebra`.
 */
async function comRecusaDaConta<T>(fechamentoId: string, fn: () => Promise<T>): Promise<T> {
  await consultar(
    emp.nomeBanco,
    `create or replace function fn_teste_recusa_quebra() returns trigger language plpgsql as $$
     begin
       if new.origem_id = '${fechamentoId}'::uuid then raise exception 'Recusa de teste da quebra'; end if;
       return new;
     end $$`,
  );
  await consultar(
    emp.nomeBanco,
    `create trigger trg_teste_recusa_quebra before insert on contas_financeiras
       for each row execute function fn_teste_recusa_quebra()`,
  );
  try {
    return await fn();
  } finally {
    await consultar(emp.nomeBanco, 'drop trigger if exists trg_teste_recusa_quebra on contas_financeiras');
    await consultar(emp.nomeBanco, 'drop function if exists fn_teste_recusa_quebra()');
  }
}

const idDe = async (texto: string, params: unknown[] = []) =>
  ((await consultar<{ id: string }>(emp.nomeBanco, texto, params))[0] as { id: string }).id;

beforeAll(async () => {
  amb = await criarAmbiente({ env: { DASHBOARD_CACHE_MS: '0' } });
  emp = await amb.criarEmpresa();
  await consultar(amb.bancoControle, 'update empresas set limite_terminais = 30 where codigo = $1', [
    emp.codigo,
  ]);
  contexto = amb.servicos.resolvedor.contexto((await amb.servicos.resolvedor.porCodigo(emp.codigo))!);
  loja = await criarLoja(emp.nomeBanco, 1, 'Loja 1 - Centro');
  loja2 = await criarLoja(emp.nomeBanco, 2, 'Loja 2 - Bairro');
  tokenAdmin = await amb.entrar(emp.codigo, 'admin', emp.senha);
  operador = await idDe("select id from usuarios where login = 'admin'");
  const forma = (descricao: string) =>
    idDe('select id from formas_pagamento where descricao = $1 and excluido_em is null', [descricao]);
  dinheiro = await forma('Dinheiro');
  debito = await forma('Cartão de Débito');
  planoQuebra = await idDe("select id from planos_contas where chave_sistema = 'quebra_caixa'");
  planoSobra = await idDe("select id from planos_contas where chave_sistema = 'sobra_caixa'");
  const planoVendas = await idDe("select id from planos_contas where chave_sistema = 'vendas_pdv'");
  const adquirente = await idDe(
    `insert into contas_correntes (descricao, tipo, banco_codigo, data_saldo)
       values ('Adquirente do cartão', 'adquirente', '001', '2020-01-01') returning id`,
  );
  await consultar(
    emp.nomeBanco,
    'update formas_pagamento set plano_contas_id = $1 where id = any($2::uuid[])',
    [planoVendas, [dinheiro, debito]],
  );
  await consultar(emp.nomeBanco, 'update formas_pagamento set conta_corrente_id = $1 where id = $2', [
    adquirente,
    debito,
  ]);
  // A loja de teste entra direto no banco, sem a "Caixa – loja" (a pós-migração a cria, F4-B5); a loja 2 fica sem.
  caixaLoja = await idDe(
    `insert into contas_correntes (descricao, tipo, loja_id, data_saldo, chave_sistema)
       values ('Caixa – Loja 1', 'caixa', $1::uuid, '2020-01-01', 'caixa_loja:' || $1::text) returning id`,
    [loja],
  );
  await consultar(
    emp.nomeBanco,
    'insert into caixas (loja_id, numero, sistema) values ($1, 0, true), ($2, 0, true)',
    [loja, loja2],
  );
  const liga = await amb
    .http()
    .put('/api/configuracoes')
    .set(bearer())
    .send({ lojaId: null, valores: { 'financeiro.integracao_ligada': true } });
  expect(liga.status, JSON.stringify(liga.body)).toBe(200);
}, 120_000);

afterAll(async () => {
  await amb?.fechar();
});

describe('a quebra/sobra da conferência (a automática desligada, o padrão)', () => {
  let sessao: string;
  let fechamentoId: string;

  it('o fechamento com diferença não lança nada sem a automática', async () => {
    const p = await novoPonto();
    const c = await caixaFechado(p, [emDinheiro('100.00', '100.00'), noDebito('50.00', '40.00')]);
    sessao = c.sessao;
    fechamentoId = c.fechamentoId;
    expect(c.resultado.financeiro ?? {}).not.toHaveProperty('quebra_sobra');
    expect(await contasDoFechamento(fechamentoId)).toEqual([]);
    expect((await detalhe(sessao)).quebraSobra).toEqual([]);
  });

  it('a conferência com R$ 5,00 a menos no dinheiro: a quebra quitada na "Caixa – loja"; o cartão com diferença não lança', async () => {
    const d = await conferirOk(sessao, { [dinheiro]: '95.00', [debito]: '40.00' });
    const contas = await contasDoFechamento(fechamentoId);
    expect(contas).toEqual([
      expect.objectContaining({
        tipo: 'pagar',
        plano_contas_id: planoQuebra,
        conta_corrente_prevista_id: caixaLoja,
        valor_total: '5.00',
        data_lancamento: DIA,
        situacao: 'quitada',
      }),
    ]);
    expect(contas[0]!.origem_item).toMatch(/^conferencia:\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$/);
    expect(contas[0]!.descricao).toMatch(/^Quebra de caixa – caixa \d\d – 28\/12 \(conferência\)$/);
    expect(await saldoDaQuebra(fechamentoId)).toEqual({ saldo: '-5.00', n: 1 });
    expect(await contaDaConferencia(fechamentoId)).toBe(contas[0]!.id);
    expect(d.quebraSobra).toEqual([
      {
        id: contas[0]!.id,
        codigo: contas[0]!.codigo,
        tipo: 'pagar',
        descricao: contas[0]!.descricao,
        valorTotal: '5.00',
        automatica: false,
      },
    ]);
    // O extrato da "Caixa – loja": a baixa da quebra com o link à sessão do fechamento.
    const r = await amb
      .http()
      .get(`/api/contas-correntes/${caixaLoja}/extrato?inicio=${DIA}&fim=${DIA}`)
      .set(bearer());
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const linha = (r.body as ExtratoContaCorrente).linhas.find((l) => l.contaFinanceiraId === contas[0]!.id);
    expect(linha).toMatchObject({
      natureza: 'saida',
      valor: '-5.00',
      origem: 'baixa',
      sessaoCaixaId: sessao,
    });
    // A auditoria da conferência leva a conta lançada.
    const [aud] = await consultar<{ depois: Payload }>(
      emp.nomeBanco,
      `select depois from auditoria where entidade = 'sessoes_caixa' and registro_id = $1 and acao = 'conferir'
        order by ocorrido_em desc limit 1`,
      [sessao],
    );
    expect(aud!.depois.financeiro).toMatchObject({ contas: [{ id: contas[0]!.id, natureza: 'quebra' }] });
  });

  it('refazer duas vezes: três contas e dois estornos, sem colidir na chave; a sobra é a receber', async () => {
    await conferirOk(sessao, { [dinheiro]: '97.00' });
    const d = await conferirOk(sessao, { [dinheiro]: '102.00' });
    const contas = await contasDoFechamento(fechamentoId);
    expect(contas.map((c) => [c.tipo, c.valor_total, c.situacao])).toEqual([
      ['pagar', '5.00', 'cancelada'],
      ['pagar', '3.00', 'cancelada'],
      ['receber', '2.00', 'quitada'],
    ]);
    expect(new Set(contas.map((c) => c.origem_item)).size).toBe(3);
    expect(contas[2]!.plano_contas_id).toBe(planoSobra);
    // Três baixas e dois estornos: −5 +5 −3 +3 +2.
    expect(await saldoDaQuebra(fechamentoId)).toEqual({ saldo: '2.00', n: 5 });
    expect(await contaDaConferencia(fechamentoId)).toBe(contas[2]!.id);
    expect(d.quebraSobra.map((q) => [q.tipo, q.valorTotal])).toEqual([['receber', '2.00']]);
  });

  it('refazer com o valor certo faz a sobra sumir (só o estorno); reaplicar não muda nada', async () => {
    const d = await conferirOk(sessao, { [dinheiro]: '100.00' });
    const contas = await contasDoFechamento(fechamentoId);
    expect(contas.map((c) => c.situacao)).toEqual(['cancelada', 'cancelada', 'cancelada']);
    expect(await saldoDaQuebra(fechamentoId)).toEqual({ saldo: '0.00', n: 6 });
    expect(await contaDaConferencia(fechamentoId)).toBeNull();
    expect(d.quebraSobra).toEqual([]);
    expect(
      await naEmpresa((tx) =>
        aplicarQuebraSobra(tx, fechamentoId, { canal: 'retroativo', origem: { origem: 'sistema' } }),
      ),
    ).toMatchObject({ situacao: 'gerado', contas: [], estornadas: [] });
  });

  it('a diferença zero na primeira conferência não lança', async () => {
    const p = await novoPonto();
    const c = await caixaFechado(p, [emDinheiro('80.00', '80.00')]);
    await conferirOk(c.sessao, {});
    expect(await contasDoFechamento(c.fechamentoId)).toEqual([]);
    expect(await contaDaConferencia(c.fechamentoId)).toBeNull();
  });

  it('a loja sem a "Caixa – loja": a conferência com diferença é 422 financeiro_pendente e nada fica gravado', async () => {
    const p = await novoPonto(loja2);
    const c = await caixaFechado(p, [emDinheiro('60.00', '60.00')]);
    const r = await conferir(c.sessao, { [dinheiro]: '58.00' });
    expect(r.status, JSON.stringify(r.body)).toBe(422);
    expect(r.body.detalhes).toMatchObject({
      codigo: 'financeiro_pendente',
      pendencias: [{ motivo: 'conta_corrente_ausente' }],
    });
    expect((await detalhe(c.sessao)).conferencia).toBeNull();
    expect(await contasDoFechamento(c.fechamentoId)).toEqual([]);
    // Sem diferença, a conferência grava (não há conta a lançar).
    await conferirOk(c.sessao, {});
  });

  it('a recusa do núcleo (um gatilho): no ERP 422 nucleo_recusou e nada muda; no retroativo o estorno volta junto e o alerta abre', async () => {
    const p = await novoPonto();
    const c = await caixaFechado(p, [emDinheiro('100.00', '100.00')]);
    await conferirOk(c.sessao, { [dinheiro]: '95.00' });
    const [anterior] = await contasDoFechamento(c.fechamentoId);
    expect(anterior).toMatchObject({ valor_total: '5.00', situacao: 'quitada' });
    const antes = (await detalhe(c.sessao)).conferencia;
    const chave = `financeiro_pendente_quebra:${c.fechamentoId}`;
    await comRecusaDaConta(c.fechamentoId, async () => {
      // O refazer no ERP: o estorno da anterior passa, a conta nova é recusada, e a conferência volta inteira.
      const r = await conferir(c.sessao, { [dinheiro]: '97.00' });
      expect(r.status, JSON.stringify(r.body)).toBe(422);
      expect(r.body.detalhes).toMatchObject({
        codigo: 'financeiro_pendente',
        pendencias: [{ motivo: 'nucleo_recusou', codigo: 'P0001' }],
      });
      expect((await detalhe(c.sessao)).conferencia).toEqual(antes);
      expect(await contasDoFechamento(c.fechamentoId)).toEqual([anterior]);
      expect(await saldoDaQuebra(c.fechamentoId)).toEqual({ saldo: '-5.00', n: 1 });
      expect(await alerta(chave)).toBeUndefined();

      // O retroativo com uma revisão nova da conferência (o `conferido_em` mudou): o estorno da anterior roda dentro do
      // savepoint antes da conta nova, e a recusa desfaz os dois; a transação segue e abre o alerta da sessão.
      await consultar(
        emp.nomeBanco,
        'update conferencias_caixa set conferido_em = now() where fechamento_id = $1',
        [c.fechamentoId],
      );
      expect(
        await naEmpresa((tx) =>
          aplicarQuebraSobra(tx, c.fechamentoId, { canal: 'retroativo', origem: { origem: 'sistema' } }),
        ),
      ).toMatchObject({
        situacao: 'pendente',
        pendencias: [{ motivo: 'nucleo_recusou', codigo: 'P0001' }],
        alertaNovo: true,
      });
      expect(await contasDoFechamento(c.fechamentoId)).toEqual([anterior]);
      expect(await saldoDaQuebra(c.fechamentoId)).toEqual({ saldo: '-5.00', n: 1 });
      expect(await contaDaConferencia(c.fechamentoId)).toBe(anterior!.id);
      const aberto = await alerta(chave);
      expect(aberto).toMatchObject({ entidade: 'sessoes_caixa', registro_id: c.sessao, resolvido_em: null });
      expect(aberto!.dados).toMatchObject({
        fechamento_caixa_id: c.fechamentoId,
        pendencias: [{ motivo: 'nucleo_recusou', codigo: 'P0001' }],
      });
      expect(JSON.stringify(aberto!.dados)).toContain('Recusa de teste da quebra');
    });

    // Sem o gatilho, o retroativo estorna a anterior, lança a da revisão atual e fecha o alerta; a conferência passa a
    // dizer quem a mudou (a origem `sistema`, sem usuário), não o gerente.
    expect(
      await naEmpresa((tx) =>
        aplicarQuebraSobra(tx, c.fechamentoId, { canal: 'retroativo', origem: { origem: 'sistema' } }),
      ),
    ).toMatchObject({ situacao: 'gerado', pendenteFechado: true, estornadas: [{ id: anterior!.id }] });
    const contas = await contasDoFechamento(c.fechamentoId);
    expect(contas.map((x) => [x.valor_total, x.situacao])).toEqual([
      ['5.00', 'cancelada'],
      ['5.00', 'quitada'],
    ]);
    expect(await saldoDaQuebra(c.fechamentoId)).toEqual({ saldo: '-5.00', n: 3 });
    expect(await contaDaConferencia(c.fechamentoId)).toBe(contas[1]!.id);
    expect((await alerta(chave))!.resolvido_em).not.toBeNull();
    const [conf] = await consultar<{ atualizado_por_id: string | null }>(
      emp.nomeBanco,
      'select atualizado_por_id from conferencias_caixa where fechamento_id = $1',
      [c.fechamentoId],
    );
    expect(conf!.atualizado_por_id).toBeNull();
  });

  it('a quebra automática fica fixa depois de ligada a integração', async () => {
    const r = await amb
      .http()
      .put('/api/configuracoes')
      .set(bearer())
      .send({ lojaId: null, valores: { 'financeiro.lanca_quebra_automatica': true } });
    expect(r.status).toBe(422);
    expect(r.body.detalhes).toMatchObject({ codigo: 'CHAVE_CONGELADA_INTEGRACAO' });
  });
});

describe('a quebra automática (financeiro.lanca_quebra_automatica)', () => {
  beforeAll(async () => {
    // Ligada direto no banco (a rota recusa depois de ligada a integração, como o teste acima confere).
    await consultar(
      emp.nomeBanco,
      "insert into configuracoes (escopo, loja_id, chave, valor) values ('empresa', null, 'financeiro.lanca_quebra_automatica', 'true'::jsonb)",
    );
  });

  it('o caixa.fechado lança o contado; o reenviado não lança de novo; a conferência substitui', async () => {
    const p = await novoPonto();
    const c = await caixaFechado(p, [emDinheiro('100.00', '98.50'), noDebito('30.00', '25.00')]);
    let contas = await contasDoFechamento(c.fechamentoId);
    expect(contas).toEqual([
      expect.objectContaining({
        tipo: 'pagar',
        origem_item: `automatica:${dinheiro}`,
        valor_total: '1.50',
        data_lancamento: DIA,
        situacao: 'quitada',
      }),
    ]);
    expect(contas[0]!.descricao).toMatch(/\(contado no fechamento\)$/);
    expect(c.resultado.financeiro).toMatchObject({
      quebra_sobra: { contas: [{ id: contas[0]!.id, natureza: 'quebra', valor: '1.50' }] },
    });
    expect((await detalhe(c.sessao)).quebraSobra).toEqual([
      expect.objectContaining({ id: contas[0]!.id, automatica: true, valorTotal: '1.50' }),
    ]);

    // O mesmo fechamento num evento novo chega ao handler como `ja_existia`: nada de novo.
    const [denovo] = await pushOk(p, [evento(p, 'caixa.fechado', c.f)]);
    expect(denovo!.resultado).toMatchObject({ ja_existia: true });
    expect(await contasDoFechamento(c.fechamentoId)).toHaveLength(1);

    // A primeira conferência estorna a automática e lança a sua.
    const d = await conferirOk(c.sessao, { [dinheiro]: '99.00' });
    contas = await contasDoFechamento(c.fechamentoId);
    expect(contas.map((x) => [x.origem_item.split(':')[0], x.valor_total, x.situacao])).toEqual([
      ['automatica', '1.50', 'cancelada'],
      ['conferencia', '1.00', 'quitada'],
    ]);
    expect(await saldoDaQuebra(c.fechamentoId)).toEqual({ saldo: '-1.00', n: 3 });
    expect(d.quebraSobra).toEqual([expect.objectContaining({ id: contas[1]!.id, automatica: false })]);
  });

  it('a recusa do núcleo no caixa.fechado (um gatilho): o fechamento fica aplicado e o alerta abre; a conferência lança depois', async () => {
    const p = await novoPonto();
    const a = abertura(p);
    const sessao = a.sessoes_caixa.id;
    const f = fechamento(p, sessao, [emDinheiro('50.00', '49.00')]);
    const fechamentoId = f.fechamentos_caixa.id;
    const [, r] = await comRecusaDaConta(fechamentoId, () =>
      pushOk(p, [evento(p, 'caixa.aberto', a), evento(p, 'caixa.fechado', f)]),
    );
    expect(r!.resultado!.financeiro).toMatchObject({
      quebra_sobra: { pendente: true, motivos: ['nucleo_recusou'] },
    });
    const [gravado] = await consultar<{ status: string }>(
      emp.nomeBanco,
      `select s.status from fechamentos_caixa f join sessoes_caixa s on s.id = f.sessao_caixa_id
        where f.id = $1 and f.excluido_em is null`,
      [fechamentoId],
    );
    expect(gravado!.status).toBe('fechada');
    expect(await contasDoFechamento(fechamentoId)).toEqual([]);
    const chave = `financeiro_pendente_quebra:${fechamentoId}`;
    expect(await alerta(chave)).toMatchObject({
      entidade: 'sessoes_caixa',
      registro_id: sessao,
      resolvido_em: null,
      dados: expect.objectContaining({
        fechamento_caixa_id: fechamentoId,
        pendencias: [expect.objectContaining({ motivo: 'nucleo_recusou', codigo: 'P0001' })],
      }),
    });

    // Sem o gatilho, a conferência lança a sua e fecha o alerta.
    await conferirOk(sessao, { [dinheiro]: '49.00' });
    expect(
      (await contasDoFechamento(fechamentoId)).map((x) => [
        x.origem_item.split(':')[0],
        x.tipo,
        x.valor_total,
        x.situacao,
      ]),
    ).toEqual([['conferencia', 'pagar', '1.00', 'quitada']]);
    expect((await alerta(chave))!.resolvido_em).not.toBeNull();
  });

  it('a loja sem a "Caixa – loja": o caixa abre o FINANCEIRO_PENDENTE da sessão, que a conferência fecha depois', async () => {
    const p = await novoPonto(loja2);
    const c = await caixaFechado(p, [emDinheiro('40.00', '42.00')]);
    expect(c.resultado.financeiro).toMatchObject({ quebra_sobra: { pendente: true } });
    const chave = `financeiro_pendente_quebra:${c.fechamentoId}`;
    expect(await alerta(chave)).toMatchObject({
      entidade: 'sessoes_caixa',
      registro_id: c.sessao,
      resolvido_em: null,
      dados: expect.objectContaining({ fechamento_caixa_id: c.fechamentoId }),
    });
    expect(await contasDoFechamento(c.fechamentoId)).toEqual([]);

    await consultar(
      emp.nomeBanco,
      `insert into contas_correntes (descricao, tipo, loja_id, data_saldo, chave_sistema)
         values ('Caixa – Loja 2', 'caixa', $1::uuid, '2020-01-01', 'caixa_loja:' || $1::text)`,
      [loja2],
    );
    await conferirOk(c.sessao, { [dinheiro]: '41.00' });
    expect((await contasDoFechamento(c.fechamentoId)).map((x) => [x.tipo, x.valor_total])).toEqual([
      ['receber', '1.00'],
    ]);
    expect((await alerta(chave))!.resolvido_em).not.toBeNull();
  });
});
