/**
 * Handler do `venda.finalizada` (Fase 1C, bloco C6b; SYNC 9.7, 10.2, 13.1, 15.1, 15.3; MD 3.5.4, 3.11): um teste por
 * critério do roadmap — o fardo de 12 baixa 12 UN; o combo de whisky com a troca pelo Monster baixa só os componentes
 * escolhidos e o custo da venda é a soma deles; o casco faltante sai como `VASILHAME_VENDIDO` e os trazidos entram no
 * tipo `vasilhame_vazio`; o mix de 12 latas baixa cada produto; o reenvio do lote e a venda gerada de novo não mudam
 * nada; o número duplicado vai a `erro`; a venda numa loja não versiona `produtos` com custos diferentes entre as lojas;
 * o estoque negativo gera um alerta só; e a venda anterior a um "Definir" chega depois e é compensada. Também: ficha
 * técnica com o mesmo insumo somado e o legado `origem = 'kit'`, custo de referência do item sem baixa e da ficha mista
 * (T22), estoque do contexto inativo e excluído, cliente por `pessoas_aliases` com a relevância `compra` (T15), sessão
 * fechada à força pela nuvem, retida e inexistente; a fixture do C4 aplicada e reenviada; TEF, PIX, complemento e
 * parcela; as conferências de soma (`VENDA_INCONSISTENTE`) e o produto inativo (`PRODUTO_INATIVO_VENDIDO`); o estorno
 * do "Definir" que já compensou vendas tardias; e a venda de 1200 itens gravada em blocos. F3-B14: a baixa e o custo
 * dos complementos na v2 (o vinculado, a ficha do Produzido, o livre e o sem controle), o cancelamento que os estorna,
 * a v1 do PDV instalado igual a antes e o `lote_id`/`promocao_id` que a nuvem não conhece. F3-B15: a fixture da venda
 * com complementos que o caixa gera (v2) aplicada com os ids do ambiente. F3-B28: a comissão prevista na v2 (o % do
 * produto que prevalece, o arredondamento, o item cancelado, a baixa interna), a v1 com vendedor também com a
 * comissão (o caixa novo que voltou a gravar a v1), o reenvio que não
 * recalcula e o vendedor que não vale gravado nulo com o alerta. Cada teste usa um caixa e um terminal só seus
 * (`novoPonto`) e produtos próprios: roda sozinho (`-t`) e em qualquer ordem.
 */
import { createHash, generateKeyPairSync, type KeyObject } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { CONTRATOS_EVENTOS, jcs, respostaPushSchema, type Ativar } from '@genesis/shared';
import { uuidv7 } from 'uuidv7';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { itemDerivadoDocumento } from '../../src/estoques/movimentos.js';
import { versoesSchemaAceitas } from '../../src/sync/eventos.js';
import {
  consultar,
  criarAmbiente,
  criarLoja,
  criarUsuario,
  type Ambiente,
  type EmpresaTeste,
} from './ambiente.js';
import { conferirRazaoDasEmpresas } from './razao.js';

const FIXTURES = new URL('../../../../packages/shared/testes/sync/', import.meta.url);
const ATIVAR = JSON.parse(readFileSync(new URL('ativar.requisicao.json', FIXTURES), 'utf8')) as Ativar;

let amb: Ambiente;
let emp: EmpresaTeste;
let loja: string;
let estoqueLoja: string;
let tokenAdmin: string;
let operador: string;
let dinheiro: string;
let un: string;
let fd: string;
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

/** Um caixa com o seu terminal ativado pelo `/sync/ativar` real, a sequência dos eventos e o número da venda. */
interface Ponto {
  caixa: string;
  numero: number;
  terminal: string;
  token: string;
  seq: number;
  venda: number;
  sessao: string;
}

let numeroCaixa = 0;

/** `abertaEm`: a hora do turno (o relógio errado do caixa); padrão, há 4 h. */
async function novoPonto(abertaEm?: string): Promise<Ponto> {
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
    caixa,
    numero,
    terminal: r.body.terminal_id,
    token: r.body.token,
    seq: 0,
    venda: 0,
    sessao: uuidv7(),
  };
  const turno = abertaEm ? { aberta_em: abertaEm, dia_operacional: abertaEm.slice(0, 10) } : {};
  const [aberto] = await pushOk(p, [
    evento(p, 'caixa.aberto', abertura(p, p.sessao, turno), abertaEm ? { ocorrido_em: abertaEm } : {}),
  ]);
  expect(aberto, JSON.stringify(aberto)).toMatchObject({ status: 'aplicado' });
  return p;
}

const linhaDoPonto = (p: Ponto) => ({
  loja_id: loja,
  caixa_id: p.caixa,
  numero_caixa: p.numero,
  terminal_id: p.terminal,
});

function abertura(p: Ponto, sessao: string, extra: Payload = {}) {
  return {
    sessoes_caixa: {
      id: sessao,
      ...linhaDoPonto(p),
      operador_id: operador,
      status: 'aberta',
      dia_operacional: '2026-10-31',
      aberta_em: horasAtras(4),
      fundo_troco: '0.00',
      ...extra,
    },
    movimentos_caixa: [],
  };
}

/** Envelope com o agregado do contrato (C4) e a sessão declarada como dependência, como o PDV declara (SYNC 8.5). */
function evento(p: Ponto, tipo: keyof typeof CONTRATOS_EVENTOS, payload: Payload, extra: Payload = {}) {
  const contrato = CONTRATOS_EVENTOS[tipo];
  return {
    evento_id: uuidv7(),
    sequencia: ++p.seq,
    tipo,
    versao_schema: 1,
    agregado_tipo: contrato.agregadoTipo,
    agregado_id: (contrato.agregadoId as (x: unknown) => string)(payload),
    dependencias:
      tipo === 'venda.finalizada' ? [{ agregado_tipo: 'sessao_caixa', agregado_id: p.sessao }] : [],
    ocorrido_em: agora(),
    relogio_confiavel: true,
    usuario_id: operador,
    contexto: { loja_id: loja, caixa_id: p.caixa, numero_caixa: p.numero, versao_app: '1.0.0' },
    payload,
    payload_sha256: createHash('sha256').update(jcs(payload), 'utf8').digest('hex'),
    ...extra,
  };
}

const push = (p: Ponto, eventos: unknown[], loteId = uuidv7()) =>
  amb
    .http()
    .post('/sync/push')
    .set(cabecalhos(p.token))
    .send({ lote_id: loteId, terminal_id: p.terminal, enviado_em: agora(), eventos });

type Resultado = { status: string; erro?: { codigo: string }; resultado?: Record<string, unknown> };

async function pushOk(p: Ponto, eventos: unknown[], loteId?: string): Promise<Resultado[]> {
  const r = await push(p, eventos, loteId);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  respostaPushSchema.parse(r.body);
  return r.body.resultados as Resultado[];
}

interface ItemTeste {
  produto: string;
  quantidade: string;
  preco?: string;
  extra?: Payload;
}

/** Uma venda finalizada só com o que o contrato exige (C4) mais o que o teste pede; total pago em dinheiro. */
function venda(
  p: Ponto,
  itens: ItemTeste[],
  opcoes: { finalizadaEm?: string; extra?: Payload; vasilhames?: Payload[]; numero?: number } = {},
) {
  const id = uuidv7();
  const numero = opcoes.numero ?? ++p.venda;
  const finalizada = opcoes.finalizadaEm ?? agora();
  const linhas = itens.map((i, n) => {
    const preco = i.preco ?? '5.0000';
    const valor = (Number(preco) * Number(i.quantidade)).toFixed(2);
    return {
      id: uuidv7(),
      venda_id: id,
      sequencia: n + 1,
      produto_id: i.produto,
      descricao: 'ITEM DE TESTE',
      unidade: 'UN',
      quantidade: i.quantidade,
      preco_tabela: preco,
      preco_unitario: preco,
      valor_bruto: valor,
      valor_liquido: valor,
      incluido_em: finalizada,
      componentes_estoque: [],
      ...i.extra,
    };
  });
  const vivas = linhas.filter((l) => !(l as { cancelado?: boolean }).cancelado);
  const somar = (campo: 'valor_bruto' | 'valor_liquido') =>
    vivas.reduce((s, l) => s + Math.round(Number(l[campo]) * 100), 0) / 100;
  const total = somar('valor_liquido').toFixed(2);
  return {
    vendas: {
      id,
      numero,
      numero_exibicao: `L01-C${String(p.numero).padStart(2, '0')}-${String(numero).padStart(6, '0')}`,
      ...linhaDoPonto(p),
      sessao_caixa_id: p.sessao,
      tipo: 'pdv',
      status: 'finalizada',
      dia_operacional: '2026-10-31',
      operador_id: operador,
      cliente_id: null,
      subtotal_bruto: somar('valor_bruto').toFixed(2),
      total,
      iniciada_em: finalizada,
      finalizada_em: finalizada,
      ...opcoes.extra,
    },
    itens_venda: linhas,
    pagamentos_venda: [
      {
        id: uuidv7(),
        venda_id: id,
        sequencia: 1,
        forma_pagamento_id: dinheiro,
        descricao_forma: 'Dinheiro',
        meio_pagamento_fiscal: '01',
        tipo_forma: 'dinheiro',
        valor: Number(total) > 0 ? total : '0.01',
        lanca_quitada: true,
      },
    ],
    vasilhames: opcoes.vasilhames ?? [],
  };
}

type Venda = ReturnType<typeof venda>;
const idItem = (v: Venda, n: number) => v.itens_venda[n]!.id;

async function criarProduto(corpo: Record<string, unknown>): Promise<string> {
  const r = await amb
    .http()
    .post('/api/produtos')
    .set(bearer())
    .send({ unidadeId: un, precoVenda: '5', precoCusto: '2', ...corpo });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body.id as string;
}

/**
 * Saldo inicial por um acerto de Entrada efetivado. A "Data" (há 3 h) fica só no cabeçalho: a Entrada lança no
 * momento da efetivação (regra de data do F2-B4); antes de um "Definir" no passado, use `contagemInicial`.
 */
async function entrada(
  itens: Array<[produto: string, quantidade: string, custo: string]>,
  estoqueId = estoqueLoja,
) {
  const a = await amb
    .http()
    .post('/api/acertos')
    .set(bearer())
    .send({
      estoqueId,
      tipoAjuste: 'entrada',
      dataContagem: horasAtras(3),
      motivo: 'Saldo inicial',
      itens: itens.map(([produtoId, quantidade, custoUnitario]) => ({
        produtoId,
        quantidade,
        custoUnitario,
      })),
    });
  expect(a.status, JSON.stringify(a.body)).toBe(201);
  await efetivar(a.body.id as string);
}

/** Saldo inicial por um "Definir" há 3 h (lança na hora da contagem): antes dos fatos e dos "Definir" dos testes. */
async function contagemInicial(produtoId: string, quantidade: string) {
  const a = await amb
    .http()
    .post('/api/acertos')
    .set(bearer())
    .send({
      estoqueId: estoqueLoja,
      tipoAjuste: 'definir',
      dataContagem: horasAtras(3),
      motivo: 'Saldo inicial',
      itens: [{ produtoId, quantidade }],
    });
  expect(a.status, JSON.stringify(a.body)).toBe(201);
  await efetivar(a.body.id as string);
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

async function saldo(produto: string, tipo = tipoPadrao, estoqueId = estoqueLoja) {
  const [s] = await consultar<{ quantidade: string; custo_medio: string }>(
    emp.nomeBanco,
    `select quantidade::text, custo_medio::text from saldos_estoque
      where estoque_id = $1 and produto_id = $2 and tipo_estoque_id = $3`,
    [estoqueId, produto, tipo],
  );
  return s ? Number(s.quantidade) : 0;
}

interface MovimentoGravado {
  id: string;
  produto_id: string;
  tipo_estoque_id: string;
  estoque_id: string;
  tipo_movimento: string;
  quantidade: string;
  custo_unitario: string;
  custo_total: string;
  unidade_documento: string | null;
  fator: string;
  documento_tipo: string;
  documento_id: string | null;
  documento_item_id: string | null;
  terminal_id: string | null;
  evento_id: string | null;
  pessoa_id: string | null;
  compensa_movimento_id: string | null;
  data_movimento: Date;
}

const movimentosDaVenda = (vendaId: string) =>
  consultar<MovimentoGravado>(
    emp.nomeBanco,
    `select id, produto_id, tipo_estoque_id, estoque_id, tipo_movimento, quantidade::text, custo_unitario::text,
            custo_total::text, unidade_documento, fator::text, documento_tipo, documento_id, documento_item_id,
            terminal_id, evento_id, pessoa_id, compensa_movimento_id, data_movimento
       from movimentos_estoque where documento_tipo = 'venda' and documento_id = $1 order by produto_id, tipo_movimento`,
    [vendaId],
  );

const itensGravados = (vendaId: string) =>
  consultar<{ id: string; custo_unitario: string | null }>(
    emp.nomeBanco,
    'select id, custo_unitario::text from itens_venda where venda_id = $1 order by sequencia',
    [vendaId],
  );

const vendaGravada = async (vendaId: string) =>
  (
    await consultar<{
      custo_total: string;
      relogio_confiavel: boolean;
      cliente_id: string | null;
      status: string;
    }>(
      emp.nomeBanco,
      'select custo_total::text, relogio_confiavel, cliente_id, status from vendas where id = $1',
      [vendaId],
    )
  )[0];

const alertasAbertos = (tipo: string, chave: string) =>
  consultar<{ id: string; dados: Record<string, unknown> }>(
    emp.nomeBanco,
    'select id, dados from alertas where tipo = $1 and chave_deduplicacao = $2 and resolvido_em is null',
    [tipo, chave],
  );

beforeAll(async () => {
  amb = await criarAmbiente();
  emp = await amb.criarEmpresa();
  // Cada teste ativa o seu terminal (`novoPonto`): a suíte passa dos 30 do plano padrão.
  await consultar(amb.bancoControle, 'update empresas set limite_terminais = 60 where codigo = $1', [
    emp.codigo,
  ]);
  loja = await criarLoja(emp.nomeBanco, 1, 'Loja 1 - Centro');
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
  fd = unidades.find((u) => u.sigla === 'FD')!.id;
}, 120_000);

afterAll(async () => {
  await amb?.fechar();
});

describe('catálogo (T13)', () => {
  it('anuncia venda.finalizada v1, a v2 desde a release R3 (F3-B30) e a v3 desde a R4 (F3-B53) em versoes_schema', () => {
    expect(versoesSchemaAceitas()).toMatchObject({ 'venda.finalizada': [1, 2, 3] });
  });
});

describe('relógio do caixa muito errado (SYNC 12.4; README da API › decisão 254)', () => {
  it.each([
    ['em 01/01/2020 (bateria da placa-mãe)', '2020-01-01T13:00:00.000Z'],
    ['três anos à frente', new Date(Date.now() + 3 * 365 * 86_400_000).toISOString()],
  ])('o turno e a venda %s entram com a hora do caixa, com o alerta', async (_, quando) => {
    const p = await novoPonto(quando);
    const produto = await criarProduto({ nome: `AGUA RELOGIO ${p.numero}` });
    await entrada([[produto, '10', '2.00']]);
    const v = venda(p, [{ produto, quantidade: '2.000' }], {
      finalizadaEm: quando,
      extra: { dia_operacional: quando.slice(0, 10) },
    });
    const finalizada = evento(p, 'venda.finalizada', v, { ocorrido_em: quando });
    const [r] = await pushOk(p, [finalizada]);
    expect(r, JSON.stringify(r)).toMatchObject({ status: 'aplicado' });
    expect(await saldo(produto)).toBe(8);
    const [gravada] = await consultar<{ finalizada_em: Date }>(
      emp.nomeBanco,
      'select finalizada_em from vendas where id = $1',
      [v.vendas.id],
    );
    expect(gravada!.finalizada_em.toISOString()).toBe(quando);
    const linhas = await consultar<{ entidade: string; atual: boolean; caixa: string }>(
      emp.nomeBanco,
      `select entidade, abs(extract(epoch from now() - ocorrido_em)) < 300 as atual,
              depois->>'ocorrido_em_caixa' as caixa
         from auditoria where terminal_id = $1 and origem = 'pdv' order by entidade`,
      [p.terminal],
    );
    expect(linhas).toEqual([
      { entidade: 'sessoes_caixa', atual: true, caixa: quando },
      { entidade: 'vendas', atual: true, caixa: quando },
    ]);
    const alertas = await consultar(
      emp.nomeBanco,
      "select id from alertas where tipo = 'RELOGIO_SUSPEITO' and registro_id = $1",
      [p.terminal],
    );
    expect(alertas.length).toBeGreaterThan(0);
  });
});

describe('venda.finalizada pelo push (SYNC 9.7, 10.2)', () => {
  it('fardo de 12: baixa 12 UN com a embalagem lida; venda, custo, numeração, auditoria e relógio', async () => {
    const p = await novoPonto();
    const brahma = await criarProduto({
      nome: 'CERV BRAHMA LT 350ML C6B',
      codigosBarras: [
        { codigo: '7891149105113', principal: true },
        { codigo: '7891149103119', unidadeId: fd, fator: '12' },
      ],
    });
    const [{ id: codigoFardo }] = (await consultar<{ id: string }>(
      emp.nomeBanco,
      'select id from produtos_codigos_barras where produto_id = $1 and fator = 12',
      [brahma],
    )) as [{ id: string }];
    await entrada([[brahma, '100', '2.50']]);
    const v = venda(p, [
      { produto: brahma, quantidade: '12.000', preco: '3.2900', extra: { codigo_barras_id: codigoFardo } },
    ]);
    const ev = evento(p, 'venda.finalizada', v, { relogio_confiavel: false });
    const [r] = await pushOk(p, [ev]);
    expect(r, JSON.stringify(r)).toMatchObject({
      status: 'aplicado',
      resultado: { venda_id: v.vendas.id, custo_total: '30.00', movimentos: 1 },
    });
    expect(await saldo(brahma)).toBe(88);
    const [m] = await movimentosDaVenda(v.vendas.id);
    expect(m).toMatchObject({
      tipo_movimento: 'VENDA_PDV',
      quantidade: '-12.000',
      unidade_documento: 'FD',
      fator: '12.000',
      custo_unitario: '2.5000',
      custo_total: '30.00',
      tipo_estoque_id: tipoPadrao,
      estoque_id: estoqueLoja,
      documento_item_id: idItem(v, 0),
      terminal_id: p.terminal,
      evento_id: ev.evento_id,
    });
    expect(m!.data_movimento.toISOString()).toBe(v.vendas.finalizada_em);
    expect(await itensGravados(v.vendas.id)).toEqual([{ id: idItem(v, 0), custo_unitario: '2.5000' }]);
    expect(await vendaGravada(v.vendas.id)).toMatchObject({
      custo_total: '30.00',
      relogio_confiavel: false,
      status: 'finalizada',
    });
    const [num] = await consultar<{ ultimo_numero: string; ultimo_atualizado_por_terminal_id: string }>(
      emp.nomeBanco,
      "select ultimo_numero::text, ultimo_atualizado_por_terminal_id from numeracoes where tipo = 'venda' and caixa_id = $1",
      [p.caixa],
    );
    expect(num).toEqual({ ultimo_numero: '1', ultimo_atualizado_por_terminal_id: p.terminal });
    // Venda com número menor depois (outra ordem de finalização no caixa): `greatest`, a numeração não volta.
    await pushOk(p, [
      evento(p, 'venda.finalizada', venda(p, [{ produto: brahma, quantidade: '1.000' }], { numero: 5 })),
    ]);
    await pushOk(p, [
      evento(p, 'venda.finalizada', venda(p, [{ produto: brahma, quantidade: '1.000' }], { numero: 3 })),
    ]);
    const [depois] = await consultar<{ ultimo_numero: string }>(
      emp.nomeBanco,
      "select ultimo_numero::text from numeracoes where tipo = 'venda' and caixa_id = $1",
      [p.caixa],
    );
    expect(depois!.ultimo_numero).toBe('5');
    const [aud] = await consultar<{ origem: string; acao: string; evento_id: string; terminal_id: string }>(
      emp.nomeBanco,
      "select origem, acao, evento_id, terminal_id from auditoria where entidade = 'vendas' and registro_id = $1",
      [v.vendas.id],
    );
    expect(aud).toEqual({ origem: 'pdv', acao: 'criar', evento_id: ev.evento_id, terminal_id: p.terminal });
  });

  it('combo de whisky com a troca pelo Monster: baixa Whisky, Monster e Gelo, nunca o combo nem o Red Bull', async () => {
    const p = await novoPonto();
    const whisky = await criarProduto({ nome: 'WHISKY 1L C6B', precoCusto: '80', precoVenda: '99,90' });
    const redBull = await criarProduto({ nome: 'RED BULL 2L C6B', precoCusto: '10', precoVenda: '24,90' });
    const monster = await criarProduto({ nome: 'MONSTER 2L C6B', precoCusto: '12', precoVenda: '24,90' });
    const gelo = await criarProduto({ nome: 'GELO DE COCO C6B', precoCusto: '1', precoVenda: '4,50' });
    const combo = await criarProduto({
      nome: 'COMBO DE WHISKY 1L C6B',
      tipo: 'kit',
      precoVenda: '129,90',
      componentes: [
        { tipo: 'kit', componenteId: whisky, quantidade: '1' },
        {
          tipo: 'kit',
          componenteId: redBull,
          quantidade: '1',
          rotuloPosicao: 'Energético 2L',
          permiteSubstituicao: true,
          alternativas: [{ produtoId: monster, acrescimo: '2,00' }],
        },
        { tipo: 'kit', componenteId: gelo, quantidade: '2' },
      ],
    });
    await entrada([
      [whisky, '10', '80'],
      [redBull, '10', '10'],
      [monster, '10', '12'],
      [gelo, '20', '1.10'],
    ]);
    const posicoes = await consultar<{ id: string; componente_id: string }>(
      emp.nomeBanco,
      "select id, componente_id from produtos_componentes where produto_id = $1 and tipo = 'kit'",
      [combo],
    );
    const posicao = (produto: string) => posicoes.find((x) => x.componente_id === produto)!.id;
    const [{ id: alternativa }] = (await consultar<{ id: string }>(
      emp.nomeBanco,
      'select id from produtos_componentes_alternativas where componente_id = $1 and produto_id = $2',
      [posicao(redBull), monster],
    )) as [{ id: string }];
    const grupo = uuidv7();
    const doCombo = (componente: string, alt: string | null = null, acrescimo = '0.0000') => ({
      origem_preco: 'kit_rateio',
      kit_grupo_id: grupo,
      kit_produto_id: combo,
      kit_descricao: 'COMBO DE WHISKY 1L',
      kit_quantidade: '1.000',
      kit_preco_unitario: '131.9000',
      kit_componente_id: componente,
      kit_alternativa_id: alt,
      kit_acrescimo: acrescimo,
    });
    const v = venda(p, [
      { produto: whisky, quantidade: '1.000', preco: '98.4800', extra: doCombo(posicao(whisky)) },
      {
        produto: monster,
        quantidade: '1.000',
        preco: '24.5500',
        extra: doCombo(posicao(redBull), alternativa, '2.0000'),
      },
      { produto: gelo, quantidade: '2.000', preco: '4.4350', extra: doCombo(posicao(gelo)) },
    ]);
    const [r] = await pushOk(p, [evento(p, 'venda.finalizada', v)]);
    // Custo = 80 + 12 + 2 × 1,10 = 94,20: a soma dos componentes escolhidos.
    expect(r, JSON.stringify(r)).toMatchObject({ status: 'aplicado', resultado: { custo_total: '94.20' } });
    const movs = await movimentosDaVenda(v.vendas.id);
    expect(movs.map((m) => [m.produto_id, m.tipo_movimento, m.quantidade]).sort()).toEqual(
      [
        [whisky, 'VENDA_PDV', '-1.000'],
        [monster, 'VENDA_PDV', '-1.000'],
        [gelo, 'VENDA_PDV', '-2.000'],
      ].sort(),
    );
    expect([await saldo(whisky), await saldo(monster), await saldo(gelo), await saldo(redBull)]).toEqual([
      9, 9, 18, 10,
    ]);
    expect(await saldo(combo)).toBe(0);
    expect((await itensGravados(v.vendas.id)).map((i) => i.custo_unitario)).toEqual([
      '80.0000',
      '12.0000',
      '1.1000',
    ]);
  });

  it('casco faltante: VASILHAME_VENDIDO no lugar do VENDA_PDV; trazidos entram como vazios; comodato recusado', async () => {
    const p = await novoPonto();
    const casco = await criarProduto({
      nome: 'CASCO 600ML C6B',
      tipo: 'vasilhame',
      precoVenda: '1,50',
      precoCusto: '1',
    });
    const cheio = await criarProduto({
      nome: 'CERV ORIGINAL 600ML RET C6B',
      precoVenda: '9,90',
      vasilhameProdutoId: casco,
      vasilhameQuantidade: 1,
    });
    await entrada([
      [cheio, '24', '4'],
      [casco, '10', '1'],
    ]);
    // 3 cervejas com 2 cascos trazidos: 1 casco cobrado (item ligado ao cheio) e 2 vazios de volta.
    const v = venda(
      p,
      [
        { produto: cheio, quantidade: '3.000', preco: '9.9000' },
        { produto: casco, quantidade: '1.000', preco: '1.5000' },
      ],
      {
        vasilhames: [
          { produto_vasilhame_id: casco, devolvidos: 2, vendidos: 1, emprestados: 0, pessoa_id: null },
        ],
      },
    );
    v.itens_venda[1] = { ...v.itens_venda[1]!, vasilhame_item_origem_id: idItem(v, 0) } as never;
    const [r] = await pushOk(p, [evento(p, 'venda.finalizada', v)]);
    expect(r, JSON.stringify(r)).toMatchObject({ status: 'aplicado', resultado: { movimentos: 3 } });
    const movs = await movimentosDaVenda(v.vendas.id);
    expect(
      movs
        .map((m) => [m.produto_id, m.tipo_movimento, m.quantidade, m.tipo_estoque_id, m.documento_item_id])
        .sort(),
    ).toEqual(
      [
        [cheio, 'VENDA_PDV', '-3.000', tipoPadrao, idItem(v, 0)],
        [casco, 'VASILHAME_VENDIDO', '-1.000', tipoPadrao, idItem(v, 1)],
        [casco, 'VASILHAME_DEVOLVIDO', '2.000', tipoVazio, itemDerivadoDocumento(v.vendas.id, 'vasilhames')],
      ].sort(),
    );
    expect([await saldo(cheio), await saldo(casco), await saldo(casco, tipoVazio)]).toEqual([21, 9, 2]);

    const comodato = venda(p, [{ produto: cheio, quantidade: '1.000' }], {
      vasilhames: [
        { produto_vasilhame_id: casco, devolvidos: 0, vendidos: 0, emprestados: 1, pessoa_id: uuidv7() },
      ],
    });
    const [c] = await pushOk(p, [evento(p, 'venda.finalizada', comodato)]);
    expect(c).toMatchObject({ status: 'rejeitado', erro: { codigo: 'PAYLOAD_INVALIDO' } });
    expect(await saldo(cheio)).toBe(21);
  });

  it('mix de 12 latas (6 Brahma + 6 Skol no preço do grupo): cada produto baixa 6', async () => {
    const p = await novoPonto();
    const brahma = await criarProduto({ nome: 'MIX BRAHMA LT C6B', precoVenda: '3,49' });
    const skol = await criarProduto({ nome: 'MIX SKOL LT C6B', precoVenda: '3,39' });
    const g = await amb
      .http()
      .post('/api/grupos-preco-quantidade')
      .set(bearer())
      .send({
        nome: 'Mix latas C6B',
        modoPreco: 'grupo',
        faixas: [{ quantidadeInicial: '12', preco: '2,99' }],
        produtos: [brahma, skol],
      });
    expect(g.status, JSON.stringify(g.body)).toBe(201);
    await entrada([
      [brahma, '48', '2'],
      [skol, '48', '1.90'],
    ]);
    const mix = {
      origem_preco: 'grupo_mix',
      grupo_preco_quantidade_id: g.body.id,
      quantidade_referencia_preco: '12.000',
    };
    const v = venda(p, [
      { produto: brahma, quantidade: '6.000', preco: '2.9900', extra: mix },
      { produto: skol, quantidade: '6.000', preco: '2.9900', extra: mix },
    ]);
    const [r] = await pushOk(p, [evento(p, 'venda.finalizada', v)]);
    expect(r, JSON.stringify(r)).toMatchObject({ status: 'aplicado', resultado: { custo_total: '23.40' } });
    expect([await saldo(brahma), await saldo(skol)]).toEqual([42, 42]);
  });

  it('ficha técnica: o mesmo insumo somado num BAIXA_INSUMO, legado origem=kit aceito; item sem baixa com custo de referência (T22)', async () => {
    const p = await novoPonto();
    const limao = await criarProduto({
      nome: 'LIMAO C6B',
      tipo: 'materia_prima',
      precoVenda: '0',
      precoCusto: '0,40',
    });
    const cachaca = await criarProduto({
      nome: 'CACHACA C6B',
      tipo: 'materia_prima',
      precoVenda: '0',
      precoCusto: '10',
    });
    const caipirinha = await criarProduto({
      nome: 'CAIPIRINHA C6B',
      tipo: 'produzido',
      usaFichaTecnica: true,
      precoVenda: '15',
      componentes: [{ tipo: 'ficha_tecnica', componenteId: limao, quantidade: '1' }],
    });
    const taxa = await criarProduto({
      nome: 'TAXA DE ENTREGA C6B',
      tipo: 'servico',
      controlaEstoque: false,
      precoCusto: '3,25',
    });
    await entrada([
      [limao, '100', '0.40'],
      [cachaca, '10', '10'],
    ]);
    const v = venda(p, [
      {
        produto: caipirinha,
        quantidade: '2.000',
        preco: '15.0000',
        extra: {
          componentes_estoque: [
            { produto_id: limao, variacao_id: null, quantidade: '1.000', origem: 'ficha_tecnica' },
            { produto_id: limao, variacao_id: null, quantidade: '1.000', origem: 'ficha_tecnica' },
            { produto_id: cachaca, variacao_id: null, quantidade: '0.100', origem: 'kit' },
          ],
        },
      },
      { produto: taxa, quantidade: '1.000', preco: '5.0000' },
      { produto: limao, quantidade: '1.000', extra: { cancelado: true, cancelado_em: agora() } },
    ]);
    const [r] = await pushOk(p, [evento(p, 'venda.finalizada', v)]);
    expect(r, JSON.stringify(r)).toMatchObject({ status: 'aplicado', resultado: { movimentos: 2 } });
    const movs = await movimentosDaVenda(v.vendas.id);
    expect(
      movs.map((m) => [m.produto_id, m.tipo_movimento, m.quantidade, m.documento_item_id]).sort(),
    ).toEqual(
      [
        [limao, 'BAIXA_INSUMO', '-2.000', idItem(v, 0)],
        [cachaca, 'BAIXA_INSUMO', '-0.100', idItem(v, 0)],
      ].sort(),
    );
    expect(await saldo(caipirinha)).toBe(0);
    // Caipirinha: (2 × 0,40 + 0,1 × 10) ÷ 2 = 0,90; taxa sem baixa ao custo do cadastro; item cancelado sem custo.
    expect((await itensGravados(v.vendas.id)).map((i) => i.custo_unitario)).toEqual([
      '0.9000',
      '3.2500',
      null,
    ]);
    expect((await vendaGravada(v.vendas.id))!.custo_total).toBe('5.05');
  });
});

describe('idempotência e numeração (SYNC 8.4, 13.1)', () => {
  it('reenvio do lote e a mesma venda gerada de novo não mudam nada; outro conteúdo → AGREGADO_DIVERGENTE', async () => {
    const p = await novoPonto();
    const prod = await criarProduto({ nome: 'CERV REENVIO C6B' });
    await entrada([[prod, '50', '2']]);
    const v = venda(p, [{ produto: prod, quantidade: '5.000' }]);
    const ev = evento(p, 'venda.finalizada', v);
    const lote = uuidv7();
    expect((await pushOk(p, [ev], lote))[0]).toMatchObject({ status: 'aplicado' });
    // O mesmo lote de novo: `duplicado`, nada aplicado outra vez.
    expect((await pushOk(p, [ev], lote))[0]).toMatchObject({ status: 'duplicado' });
    // O PDV gerou o evento de novo (outro `evento_id`): mesmo conteúdo → `ja_existia`.
    const [de] = await pushOk(p, [evento(p, 'venda.finalizada', v)]);
    expect(de, JSON.stringify(de)).toMatchObject({ status: 'aplicado', resultado: { ja_existia: true } });
    expect(await saldo(prod)).toBe(45);
    expect(await movimentosDaVenda(v.vendas.id)).toHaveLength(1);
    // Outro conteúdo com o mesmo id: divergente, e o próximo evento do lote segue.
    const outro = structuredClone(v);
    outro.itens_venda[0]!.quantidade = '6.000';
    const seguinte = venda(p, [{ produto: prod, quantidade: '1.000' }]);
    const [div, ok] = await pushOk(p, [
      evento(p, 'venda.finalizada', outro),
      evento(p, 'venda.finalizada', seguinte),
    ]);
    expect(div).toMatchObject({ status: 'rejeitado', erro: { codigo: 'AGREGADO_DIVERGENTE' } });
    expect(ok).toMatchObject({ status: 'aplicado' });
    expect(await saldo(prod)).toBe(44);
  });

  it('número já usado por outra venda do caixa → erro NUMERO_VENDA_DUPLICADO, sem estoque', async () => {
    const p = await novoPonto();
    const prod = await criarProduto({ nome: 'CERV NUMERO C6B' });
    await entrada([[prod, '50', '2']]);
    const a = venda(p, [{ produto: prod, quantidade: '1.000' }]);
    const b = venda(p, [{ produto: prod, quantidade: '2.000' }], { numero: a.vendas.numero });
    const [ra, rb] = await pushOk(p, [evento(p, 'venda.finalizada', a), evento(p, 'venda.finalizada', b)]);
    expect(ra).toMatchObject({ status: 'aplicado' });
    expect(rb).toMatchObject({ status: 'rejeitado', erro: { codigo: 'NUMERO_VENDA_DUPLICADO' } });
    expect(await saldo(prod)).toBe(49);
    expect(await movimentosDaVenda(b.vendas.id)).toHaveLength(0);
    const [linha] = await consultar<{ status: string; erro_codigo: string }>(
      emp.nomeBanco,
      'select status, erro_codigo from eventos_recebidos where agregado_id = $1',
      [b.vendas.id],
    );
    expect(linha).toEqual({ status: 'erro', erro_codigo: 'NUMERO_VENDA_DUPLICADO' });
  });
});

describe('estoque da venda (SYNC 10.2, 15.1, 15.3, 15.5)', () => {
  it('duas lojas com custos diferentes: a venda muda o saldo, não a versão de produtos', async () => {
    const p = await novoPonto();
    const loja2 = await criarLoja(emp.nomeBanco, 2, 'Loja 2 - Bairro');
    const [{ estoque_id: estoque2 }] = (await consultar<{ estoque_id: string }>(
      emp.nomeBanco,
      'select estoque_id from lojas where id = $1',
      [loja2],
    )) as [{ estoque_id: string }];
    const prod = await criarProduto({ nome: 'CERV DUAS LOJAS C6B' });
    await entrada([[prod, '40', '2']]);
    await entrada([[prod, '40', '3']], estoque2);
    const versao = async () =>
      (
        await consultar<{ versao: string; custo_medio: string }>(
          emp.nomeBanco,
          'select versao::text, custo_medio::text from produtos where id = $1',
          [prod],
        )
      )[0]!;
    const antes = await versao();
    const [r] = await pushOk(p, [
      evento(p, 'venda.finalizada', venda(p, [{ produto: prod, quantidade: '10.000' }])),
    ]);
    expect(r).toMatchObject({ status: 'aplicado' });
    const depois = await versao();
    // A projeção muda (o peso da loja 1 caiu), a versão não (T10): o fluxo `catalogo` não desce nada.
    expect(depois.custo_medio).not.toBe(antes.custo_medio);
    expect(depois.versao).toBe(antes.versao);
    expect(await saldo(prod, tipoPadrao, estoque2)).toBe(40);
  });

  it('estoque negativo: duas vendas sem saldo geram um alerta ESTOQUE_NEGATIVO só', async () => {
    const p = await novoPonto();
    const prod = await criarProduto({ nome: 'CERV SEM SALDO C6B' });
    const chave = `estoque_negativo:${estoqueLoja}:${prod}:`;
    const [r1, r2] = await pushOk(p, [
      evento(p, 'venda.finalizada', venda(p, [{ produto: prod, quantidade: '2.000' }])),
      evento(p, 'venda.finalizada', venda(p, [{ produto: prod, quantidade: '1.000' }])),
    ]);
    expect(r1).toMatchObject({ status: 'aplicado', resultado: { alertas: ['ESTOQUE_NEGATIVO'] } });
    expect(r2).toMatchObject({ status: 'aplicado' });
    expect(r2!.resultado).not.toHaveProperty('alertas');
    expect(await saldo(prod)).toBe(-3);
    expect(await alertasAbertos('ESTOQUE_NEGATIVO', chave)).toHaveLength(1);
  });

  it('acerto "Definir" efetivado e venda anterior à contagem chegando depois: ACERTO_COMPENSACAO, saldo = contagem', async () => {
    const p = await novoPonto();
    const prod = await criarProduto({ nome: 'CERV DEFINIR C6B' });
    await contagemInicial(prod, '50');
    // Contagem de 20 há 1 h, efetivada enquanto o caixa estava offline com vendas de 2 h atrás.
    const def = await amb
      .http()
      .post('/api/acertos')
      .set(bearer())
      .send({
        estoqueId: estoqueLoja,
        tipoAjuste: 'definir',
        dataContagem: horasAtras(1),
        motivo: 'Inventário',
        itens: [{ produtoId: prod, quantidade: '20' }],
      });
    expect(def.status, JSON.stringify(def.body)).toBe(201);
    await efetivar(def.body.id as string);
    expect(await saldo(prod)).toBe(20);
    // Dois itens do mesmo produto na mesma venda e uma segunda venda tardia: uma compensação por movimento (T23).
    const tardia = venda(
      p,
      [
        { produto: prod, quantidade: '2.000' },
        { produto: prod, quantidade: '1.000' },
      ],
      { finalizadaEm: horasAtras(2) },
    );
    const outraTardia = venda(p, [{ produto: prod, quantidade: '4.000' }], { finalizadaEm: horasAtras(1.5) });
    const depoisDaContagem = venda(p, [{ produto: prod, quantidade: '5.000' }]);
    const [r1, r2, r3] = await pushOk(p, [
      evento(p, 'venda.finalizada', tardia),
      evento(p, 'venda.finalizada', outraTardia),
      evento(p, 'venda.finalizada', depoisDaContagem),
    ]);
    expect(r1, JSON.stringify(r1)).toMatchObject({ status: 'aplicado', resultado: { compensacoes: 2 } });
    expect(r2).toMatchObject({ status: 'aplicado', resultado: { compensacoes: 1 } });
    expect(r3).toMatchObject({ status: 'aplicado' });
    expect(r3!.resultado).not.toHaveProperty('compensacoes');
    // A contagem já tinha "visto" as tardias: só a venda posterior à contagem baixa.
    expect(await saldo(prod)).toBe(15);
    const vendaMovs = [
      ...(await movimentosDaVenda(tardia.vendas.id)),
      ...(await movimentosDaVenda(outraTardia.vendas.id)),
    ];
    const comp = await consultar<MovimentoGravado>(
      emp.nomeBanco,
      `select id, quantidade::text, documento_tipo, documento_id, compensa_movimento_id, data_movimento,
              custo_unitario::text, tipo_movimento
         from movimentos_estoque where tipo_movimento = 'ACERTO_COMPENSACAO' and produto_id = $1`,
      [prod],
    );
    expect(comp).toHaveLength(3);
    for (const c of comp) {
      const original = vendaMovs.find((m) => m.id === c.compensa_movimento_id)!;
      expect(original, 'compensa um movimento da venda tardia').toBeDefined();
      expect(c).toMatchObject({
        documento_tipo: 'acerto',
        documento_id: def.body.id,
        custo_unitario: original.custo_unitario,
      });
      expect(Number(c.quantidade)).toBe(-Number(original.quantidade));
      expect(c.data_movimento.getTime()).toBe(original.data_movimento.getTime());
    }
    // A mesma venda gerada de novo não compensa outra vez.
    const [de] = await pushOk(p, [evento(p, 'venda.finalizada', tardia)]);
    expect(de).toMatchObject({ status: 'aplicado', resultado: { ja_existia: true } });
    expect(await saldo(prod)).toBe(15);
  });

  it('estoque do contexto: o atual ou um que a loja já usou baixa nele; de outro local (mesmo o que a loja já teve e hoje é de outra), inativo ou excluído baixa no da loja com ESTOQUE_CONTEXTO_INVALIDO', async () => {
    const p = await novoPonto();
    const prod = await criarProduto({ nome: 'CERV CONTEXTO C6B' });
    const [{ id: anterior }] = (await consultar<{ id: string }>(
      emp.nomeBanco,
      "insert into estoques (nome) values ('Estoque balcão C6B') returning id",
    )) as [{ id: string }];
    const [{ id: velho }] = (await consultar<{ id: string }>(
      emp.nomeBanco,
      "insert into estoques (nome, ativo) values ('Estoque antigo C6B', false) returning id",
    )) as [{ id: string }];
    const [{ id: excluido }] = (await consultar<{ id: string }>(
      emp.nomeBanco,
      "insert into estoques (nome, excluido_em) values ('Estoque excluído C6B', now()) returning id",
    )) as [{ id: string }];
    const [{ id: deposito }] = (await consultar<{ id: string }>(
      emp.nomeBanco,
      "insert into estoques (nome, tipo) values ('Depósito C6B', 'deposito') returning id",
    )) as [{ id: string }];
    const outraLoja = await criarLoja(emp.nomeBanco, 3, 'Loja 3 - Contexto');
    const [{ estoque_id: daOutraLoja }] = (await consultar<{ estoque_id: string }>(
      emp.nomeBanco,
      'select estoque_id from lojas where id = $1',
      [outraLoja],
    )) as [{ estoque_id: string }];
    const [{ id: transferido }] = (await consultar<{ id: string }>(
      emp.nomeBanco,
      "insert into estoques (nome) values ('Estoque transferido C6B') returning id",
    )) as [{ id: string }];
    // A loja usou o `anterior` e o `transferido` e voltou ao dela, pelo cadastro da loja no ERP (a troca fica na
    // auditoria, SYNC 10.2); o cadastro, que só recusa o estoque vinculado agora a outra loja, passou o `transferido`
    // para a loja 4.
    const vincular = async (estoqueId: string, lojaId = loja) => {
      const atual = await amb.http().get(`/api/lojas/${lojaId}`).set(bearer());
      expect(atual.status, JSON.stringify(atual.body)).toBe(200);
      const r = await amb
        .http()
        .put(`/api/lojas/${lojaId}`)
        .set(bearer())
        .send({ ...atual.body, estoqueId });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
    };
    await vincular(anterior);
    await vincular(transferido);
    await vincular(estoqueLoja);
    await vincular(transferido, await criarLoja(emp.nomeBanco, 4, 'Loja 4 - Transferida'));
    // Uma linha "de terminal" na auditoria da loja (com `evento_id`) não conta como vínculo.
    await consultar(
      emp.nomeBanco,
      `insert into auditoria (id, ocorrido_em, origem, entidade, registro_id, acao, antes, depois, evento_id)
       values ($1, now(), 'pdv', 'lojas', $2, 'editar', $3, $3, $4)`,
      [uuidv7(), loja, JSON.stringify({ estoqueId: deposito }), uuidv7()],
    );
    for (const estoque of [anterior, daOutraLoja, deposito, transferido]) {
      await entrada([[prod, '10', '2']], estoque);
    }
    await entrada([[prod, '10', '2']]);
    const contexto = (estoque: string) => ({
      contexto: { loja_id: loja, caixa_id: p.caixa, numero_caixa: p.numero, estoque_id: estoque },
    });
    const resultados = await pushOk(p, [
      evento(p, 'venda.finalizada', venda(p, [{ produto: prod, quantidade: '1.000' }]), contexto(anterior)),
      evento(
        p,
        'venda.finalizada',
        venda(p, [{ produto: prod, quantidade: '1.000' }]),
        contexto(estoqueLoja),
      ),
      evento(p, 'venda.finalizada', venda(p, [{ produto: prod, quantidade: '2.000' }]), contexto(velho)),
      evento(p, 'venda.finalizada', venda(p, [{ produto: prod, quantidade: '3.000' }]), contexto(excluido)),
      evento(
        p,
        'venda.finalizada',
        venda(p, [{ produto: prod, quantidade: '1.000' }]),
        contexto(daOutraLoja),
      ),
      evento(p, 'venda.finalizada', venda(p, [{ produto: prod, quantidade: '1.000' }]), contexto(deposito)),
      // O que a loja já teve e hoje é o estoque de outra loja: é daquela, e a baixa não pode cair nele.
      evento(
        p,
        'venda.finalizada',
        venda(p, [{ produto: prod, quantidade: '1.000' }]),
        contexto(transferido),
      ),
    ]);
    const [noAnterior, noAtual, ...fallback] = resultados;
    for (const ok of [noAnterior, noAtual]) {
      expect(ok).toMatchObject({ status: 'aplicado' });
      expect(ok!.resultado).not.toHaveProperty('alertas');
    }
    for (const r of fallback) {
      expect(r).toMatchObject({ status: 'aplicado', resultado: { alertas: ['ESTOQUE_CONTEXTO_INVALIDO'] } });
    }
    expect(await saldo(prod, tipoPadrao, anterior)).toBe(9);
    // O da loja: 10 − 1 (o atual) − 2 − 3 − 1 − 1 − 1 (os de fora, lançados nele).
    expect(await saldo(prod)).toBe(1);
    expect(await saldo(prod, tipoPadrao, daOutraLoja)).toBe(10);
    expect(await saldo(prod, tipoPadrao, deposito)).toBe(10);
    expect(await saldo(prod, tipoPadrao, transferido)).toBe(10);
    for (const estoque of [velho, excluido, daOutraLoja, deposito, transferido]) {
      const [alerta] = await alertasAbertos(
        'ESTOQUE_CONTEXTO_INVALIDO',
        `estoque_contexto_invalido:${p.terminal}:${estoque}`,
      );
      expect(alerta?.dados).toEqual({ estoque_contexto_id: estoque, estoque_usado_id: estoqueLoja });
    }
  });
});

describe('cliente, sessão e dependências (SYNC 8.5, 9.7; MD 3.5.4)', () => {
  it('cliente por pessoas_aliases; relevância compra criada com toque e atualizada no máximo 1×/dia (T15)', async () => {
    const p = await novoPonto();
    const prod = await criarProduto({ nome: 'CERV CLIENTE C6B' });
    const r = await amb
      .http()
      .post('/api/pessoas')
      .set(bearer())
      .send({ nome: 'Cliente Fiel C6B', categorias: ['cliente'] });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const pessoa = r.body.id as string;
    const alias = uuidv7();
    await consultar(
      emp.nomeBanco,
      "insert into pessoas_aliases (alias_id, pessoa_id, motivo) values ($1, $2, 'mesclada_cpf')",
      [alias, pessoa],
    );
    const versaoPessoa = async () =>
      Number(
        (
          await consultar<{ versao: string }>(
            emp.nomeBanco,
            'select versao::text from pessoas where id = $1',
            [pessoa],
          )
        )[0]!.versao,
      );
    const relevancia = async () =>
      consultar<{ ultima_ocorrencia_em: Date; loja_id: string }>(
        emp.nomeBanco,
        "select ultima_ocorrencia_em, loja_id from pessoas_relevancia_loja where pessoa_id = $1 and motivo = 'compra' and excluido_em is null",
        [pessoa],
      );
    const antes = await versaoPessoa();
    const comCliente = (finalizadaEm: string) =>
      venda(p, [{ produto: prod, quantidade: '1.000' }], { finalizadaEm, extra: { cliente_id: alias } });
    const primeira = comCliente(horasAtras(72));
    const [r1] = await pushOk(p, [evento(p, 'venda.finalizada', primeira)]);
    expect(r1, JSON.stringify(r1)).toMatchObject({
      status: 'aplicado',
      resultado: { relevancia_compra: 'criada' },
    });
    expect((await vendaGravada(primeira.vendas.id))!.cliente_id).toBe(pessoa);
    const [mov] = await movimentosDaVenda(primeira.vendas.id);
    expect(mov!.pessoa_id).toBe(pessoa);
    expect(await versaoPessoa()).toBeGreaterThan(antes);
    const [rel] = await relevancia();
    expect(rel!.loja_id).toBe(loja);
    expect(rel!.ultima_ocorrencia_em.toISOString()).toBe(primeira.vendas.finalizada_em);
    // Menos de um dia depois: a linha fica como está (sem versão nova descendo a todos os PDVs).
    const [r2] = await pushOk(p, [evento(p, 'venda.finalizada', comCliente(horasAtras(60)))]);
    expect(r2!.resultado).not.toHaveProperty('relevancia_compra');
    expect((await relevancia())[0]!.ultima_ocorrencia_em.toISOString()).toBe(primeira.vendas.finalizada_em);
    // Mais de um dia depois: avança, sem tocar a pessoa de novo.
    const versaoAntes = await versaoPessoa();
    const terceira = comCliente(agora());
    const [r3] = await pushOk(p, [evento(p, 'venda.finalizada', terceira)]);
    expect(r3).toMatchObject({ resultado: { relevancia_compra: 'atualizada' } });
    expect((await relevancia())[0]!.ultima_ocorrencia_em.toISOString()).toBe(terceira.vendas.finalizada_em);
    expect(await versaoPessoa()).toBe(versaoAntes);
    expect(await relevancia()).toHaveLength(1);
    // Relógio do caixa adiantado (SYNC 12.3): a linha que ficou em 2028 volta, e a data nova nunca passa do agora da
    // nuvem (é o prazo de retenção da LGPD, MD 3.5.4).
    await consultar(
      emp.nomeBanco,
      `update pessoas_relevancia_loja set ultima_ocorrencia_em = '2028-06-01T12:00:00Z'
        where pessoa_id = $1 and motivo = 'compra' and excluido_em is null`,
      [pessoa],
    );
    const antesDoPush = Date.now();
    const [r4] = await pushOk(p, [evento(p, 'venda.finalizada', comCliente(horasAtras(-48)))]);
    expect(r4).toMatchObject({ resultado: { relevancia_compra: 'atualizada' } });
    const [teto] = await relevancia();
    expect(teto!.ultima_ocorrencia_em.getTime()).toBeLessThanOrEqual(Date.now());
    expect(teto!.ultima_ocorrencia_em.getTime()).toBeGreaterThanOrEqual(antesDoPush - 5_000);
  });

  it('sessão fechada à força pela nuvem (substituição): a venda tardia do terminal antigo entra (MD 3.12.1)', async () => {
    const p = await novoPonto();
    const prod = await criarProduto({ nome: 'CERV SESSAO FORCADA C6B' });
    await consultar(
      emp.nomeBanco,
      `update sessoes_caixa set status = 'fechada', fechada_em = now(), fechamento_forcado = true,
              fechamento_forcado_motivo = 'substituicao_terminal' where id = $1`,
      [p.sessao],
    );
    const v = venda(p, [{ produto: prod, quantidade: '1.000' }], { finalizadaEm: horasAtras(1) });
    const [r] = await pushOk(p, [evento(p, 'venda.finalizada', v)]);
    expect(r, JSON.stringify(r)).toMatchObject({ status: 'aplicado' });
    expect(await saldo(prod)).toBe(-1);
  });

  it('sessão com a abertura em erro → venda retida; sessão nunca recebida → SESSAO_INEXISTENTE; produto inexistente', async () => {
    const p = await novoPonto();
    const prod = await criarProduto({ nome: 'CERV SESSAO C6B' });
    // Abre outra sessão com a loja errada na linha (a do `novoPonto` continua aberta): `ESCOPO_INVALIDO`, a abertura
    // fica em erro e a venda dessa sessão, retida.
    const sessao = uuidv7();
    const [aberta] = await pushOk(p, [
      evento(p, 'caixa.aberto', abertura(p, sessao, { loja_id: uuidv7() }), { agregado_id: sessao }),
    ]);
    expect(aberta).toMatchObject({ status: 'rejeitado', erro: { codigo: 'ESCOPO_INVALIDO' } });
    const naSessao = venda(p, [{ produto: prod, quantidade: '1.000' }], {
      extra: { sessao_caixa_id: sessao },
    });
    const [retida] = await pushOk(p, [
      evento(p, 'venda.finalizada', naSessao, { dependencias: [] }), // a nuvem recalcula a da sessão (8.5)
    ]);
    expect(retida).toMatchObject({ status: 'retido', erro: { codigo: 'DEPENDENCIA_PENDENTE' } });
    const semSessao = venda(p, [{ produto: prod, quantidade: '1.000' }], {
      extra: { sessao_caixa_id: uuidv7() },
    });
    const [r2] = await pushOk(p, [evento(p, 'venda.finalizada', semSessao, { dependencias: [] })]);
    expect(r2).toMatchObject({ status: 'rejeitado', erro: { codigo: 'SESSAO_INEXISTENTE' } });
    const [r3] = await pushOk(p, [
      evento(p, 'venda.finalizada', venda(p, [{ produto: uuidv7(), quantidade: '1.000' }])),
    ]);
    expect(r3).toMatchObject({ status: 'rejeitado', erro: { codigo: 'REFERENCIA_INEXISTENTE' } });
    expect(await saldo(prod)).toBe(0);
  });
});

/** Combo de whisky (como o do teste do critério) com as posições e a alternativa do Monster; `sufixo` no nome. */
async function comboDeWhisky(sufixo: string) {
  const whisky = await criarProduto({ nome: `WHISKY 1L ${sufixo}`, precoCusto: '80', precoVenda: '99,90' });
  const redBull = await criarProduto({
    nome: `RED BULL 2L ${sufixo}`,
    precoCusto: '10',
    precoVenda: '24,90',
  });
  const monster = await criarProduto({ nome: `MONSTER 2L ${sufixo}`, precoCusto: '12', precoVenda: '24,90' });
  const gelo = await criarProduto({ nome: `GELO DE COCO ${sufixo}`, precoCusto: '1', precoVenda: '4,50' });
  const combo = await criarProduto({
    nome: `COMBO DE WHISKY 1L ${sufixo}`,
    tipo: 'kit',
    precoVenda: '129,90',
    componentes: [
      { tipo: 'kit', componenteId: whisky, quantidade: '1' },
      {
        tipo: 'kit',
        componenteId: redBull,
        quantidade: '1',
        rotuloPosicao: 'Energético 2L',
        permiteSubstituicao: true,
        alternativas: [{ produtoId: monster, acrescimo: '2,00' }],
      },
      { tipo: 'kit', componenteId: gelo, quantidade: '2' },
    ],
  });
  const posicoes = await consultar<{ id: string; componente_id: string }>(
    emp.nomeBanco,
    "select id, componente_id from produtos_componentes where produto_id = $1 and tipo = 'kit'",
    [combo],
  );
  const posicao = (produto: string) => posicoes.find((x) => x.componente_id === produto)!.id;
  const [{ id: alternativa }] = (await consultar<{ id: string }>(
    emp.nomeBanco,
    'select id from produtos_componentes_alternativas where componente_id = $1 and produto_id = $2',
    [posicao(redBull), monster],
  )) as [{ id: string }];
  return { whisky, redBull, monster, gelo, combo, posicao, alternativa };
}

const FIXTURE_VENDA = JSON.parse(
  readFileSync(new URL('venda.finalizada.payload.json', FIXTURES), 'utf8'),
) as Record<string, unknown> & { itens_venda: Payload[] };

describe('conferências sem recusa (SYNC 9.7, 16.2; P6)', () => {
  it('total diferente dos pagamentos e combo que não soma o preço: aplica com VENDA_INCONSISTENTE', async () => {
    const p = await novoPonto();
    const prod = await criarProduto({ nome: 'CERV TOTAL ERRADO C6B' });
    await entrada([[prod, '20', '2']]);
    const errada = venda(p, [{ produto: prod, quantidade: '10.000' }]);
    errada.vendas.total = '999.99'; // o pagamento é de R$ 50,00
    const k = await comboDeWhisky('INCONSISTENTE C6B');
    await entrada([
      [k.whisky, '5', '80'],
      [k.monster, '5', '12'],
      [k.gelo, '10', '1'],
    ]);
    const grupo = uuidv7();
    const doCombo = (componente: string, alt: string | null = null) => ({
      origem_preco: 'kit_rateio',
      kit_grupo_id: grupo,
      kit_produto_id: k.combo,
      kit_descricao: 'COMBO DE WHISKY 1L',
      kit_quantidade: '1.000',
      kit_preco_unitario: '131.9000',
      kit_componente_id: componente,
      kit_alternativa_id: alt,
    });
    // Os itens somam 120,00 e o combo diz 131,90; total e pagamento fecham com os itens.
    const combo = venda(p, [
      { produto: k.whisky, quantidade: '1.000', preco: '90.0000', extra: doCombo(k.posicao(k.whisky)) },
      {
        produto: k.monster,
        quantidade: '1.000',
        preco: '22.0000',
        extra: doCombo(k.posicao(k.redBull), k.alternativa),
      },
      { produto: k.gelo, quantidade: '2.000', preco: '4.0000', extra: doCombo(k.posicao(k.gelo)) },
    ]);
    const certa = venda(p, [{ produto: prod, quantidade: '1.000' }]);
    const [r1, r2, r3] = await pushOk(p, [
      evento(p, 'venda.finalizada', errada),
      evento(p, 'venda.finalizada', combo),
      evento(p, 'venda.finalizada', certa),
    ]);
    expect(r1, JSON.stringify(r1)).toMatchObject({
      status: 'aplicado',
      resultado: { alertas: ['VENDA_INCONSISTENTE'] },
    });
    expect(r2, JSON.stringify(r2)).toMatchObject({
      status: 'aplicado',
      resultado: { alertas: ['VENDA_INCONSISTENTE'] },
    });
    expect(r3!.resultado).not.toHaveProperty('alertas');
    // A venda grava como veio e baixa o estoque.
    expect(await saldo(prod)).toBe(9);
    const [a1] = await alertasAbertos('VENDA_INCONSISTENTE', `venda_inconsistente:${errada.vendas.id}`);
    expect(a1!.dados).toMatchObject({
      venda_id: errada.vendas.id,
      diferencas: [{ regra: 'pagamentos', calculado: '50.00', informado: '999.99' }],
    });
    const [a2] = await alertasAbertos('VENDA_INCONSISTENTE', `venda_inconsistente:${combo.vendas.id}`);
    expect(a2!.dados).toMatchObject({
      diferencas: [{ regra: 'kit', calculado: '131.90', informado: '120.00', kit_grupo_id: grupo }],
    });
    expect(await alertasAbertos('VENDA_INCONSISTENTE', `venda_inconsistente:${certa.vendas.id}`)).toEqual([]);
  });

  it('produto excluído ou inativo antes da venda: aplica com PRODUTO_INATIVO_VENDIDO, um por loja e produto', async () => {
    const p = await novoPonto();
    const excluido = await criarProduto({ nome: 'CERV EXCLUIDA ANTES C6B' });
    const inativo = await criarProduto({ nome: 'CERV INATIVA C6B' });
    const depois = await criarProduto({ nome: 'CERV EXCLUIDA DEPOIS C6B' });
    await entrada([
      [excluido, '10', '2'],
      [inativo, '10', '2'],
      [depois, '10', '2'],
    ]);
    await consultar(
      emp.nomeBanco,
      "update produtos set excluido_em = now() - interval '2 hours' where id = $1",
      [excluido],
    );
    await consultar(emp.nomeBanco, 'update produtos set ativo = false where id = $1', [inativo]);
    await consultar(emp.nomeBanco, 'update produtos set excluido_em = now() where id = $1', [depois]);
    // Há 1 h: o excluído há 2 h já estava fora; o inativado agora e o excluído agora ainda valiam.
    const offline = venda(
      p,
      [
        { produto: excluido, quantidade: '1.000' },
        { produto: inativo, quantidade: '1.000' },
        { produto: depois, quantidade: '1.000' },
      ],
      { finalizadaEm: horasAtras(1) },
    );
    // Depois da inativação: o inativo passa a avisar; o excluído já tem o alerta aberto.
    const seguinte = venda(p, [
      { produto: inativo, quantidade: '1.000' },
      { produto: excluido, quantidade: '1.000' },
    ]);
    const [r1, r2] = await pushOk(p, [
      evento(p, 'venda.finalizada', offline),
      evento(p, 'venda.finalizada', seguinte),
    ]);
    expect(r1, JSON.stringify(r1)).toMatchObject({
      status: 'aplicado',
      resultado: { alertas: ['PRODUTO_INATIVO_VENDIDO'] },
    });
    expect(r2, JSON.stringify(r2)).toMatchObject({
      status: 'aplicado',
      resultado: { alertas: ['PRODUTO_INATIVO_VENDIDO'] },
    });
    // Aceitas e baixadas (exclusão lógica).
    expect([await saldo(excluido), await saldo(inativo), await saldo(depois)]).toEqual([8, 8, 9]);
    const alerta = (produto: string) =>
      alertasAbertos('PRODUTO_INATIVO_VENDIDO', `produto_inativo_vendido:${loja}:${produto}`);
    const [ex] = await alerta(excluido);
    expect(ex!.dados).toMatchObject({ produto_id: excluido, excluido: true, venda_id: offline.vendas.id });
    const [ina] = await alerta(inativo);
    expect(ina!.dados).toMatchObject({ produto_id: inativo, excluido: false, venda_id: seguinte.vendas.id });
    expect(await alerta(depois)).toEqual([]);
  });

  it('produto com variações vendido sem a variação: aceita, baixa no pai e abre o CADASTRO_PRODUTO (F2-B34; D44)', async () => {
    // O PDV 0.10.0 das lojas não tem a guarda (e o da R1 com pdv.recusa_produto_com_variacoes desligada vende o pai).
    const p = await novoPonto();
    const outro = await novoPonto();
    const camiseta = await criarProduto({ nome: 'CAMISETA COM GRADE B34' });
    const legado = await criarProduto({ nome: 'CAMISA LEGADO SEM GRADE B34' });
    const bone = await criarProduto({ nome: 'BONE SIMPLES COM CODIGO DE VARIACAO B34' });
    // Com variação ativa, mas só cancelado na venda: não abre alerta.
    const regata = await criarProduto({ nome: 'REGATA COM GRADE SO CANCELADA B34' });
    // O saldo do pai antes da grade (o acerto do ERP já exige a variação do produto com variações).
    await entrada([
      [camiseta, '10', '2'],
      [legado, '10', '2'],
      [bone, '10', '2'],
      [regata, '10', '2'],
    ]);
    await consultar(emp.nomeBanco, "update produtos set tipo = 'com_variacoes' where id = any($1::uuid[])", [
      [camiseta, legado, regata],
    ]);
    await consultar(
      emp.nomeBanco,
      "insert into produtos_variacoes (produto_id, nome) values ($1, 'P'), ($2, 'P')",
      [camiseta, regata],
    );
    // O legado só tem variação inativa e excluída: vende como Simples, sem alerta (o pai sem variação ativa).
    await consultar(
      emp.nomeBanco,
      "insert into produtos_variacoes (produto_id, nome, ativo, excluido_em) values ($1, 'P', false, null), ($1, 'M', true, now())",
      [legado],
    );
    const [{ id: variacaoBone }] = (await consultar<{ id: string }>(
      emp.nomeBanco,
      "insert into produtos_variacoes (produto_id, nome) values ($1, 'AZUL') returning id",
      [bone],
    )) as [{ id: string }];
    const [{ id: codigoBone }] = (await consultar<{ id: string }>(
      emp.nomeBanco,
      `insert into produtos_codigos_barras (produto_id, variacao_id, codigo, tipo)
       values ($1, $2, '7890000034001', 'gtin') returning id`,
      [bone, variacaoBone],
    )) as [{ id: string }];
    const primeira = venda(p, [
      { produto: camiseta, quantidade: '2.000' },
      { produto: legado, quantidade: '1.000' },
      {
        produto: bone,
        quantidade: '1.000',
        extra: { codigo_barras_id: codigoBone, codigo_lido: '7890000034001' },
      },
      // O item cancelado não conta: a regata só aparece cancelada.
      { produto: regata, quantidade: '1.000', extra: { cancelado: true, cancelado_em: agora() } },
    ]);
    const [r1] = await pushOk(p, [evento(p, 'venda.finalizada', primeira)]);
    expect(r1, JSON.stringify(r1)).toMatchObject({
      status: 'aplicado',
      resultado: { alertas: ['CADASTRO_PRODUTO'] },
    });
    // A baixa é no pai (sem variação), como vendeu.
    expect([await saldo(camiseta), await saldo(legado), await saldo(bone), await saldo(regata)]).toEqual([
      8, 9, 9, 10,
    ]);
    const alerta = (produto: string) =>
      consultar<{ loja_id: string | null; titulo: string; dados: Record<string, unknown> }>(
        emp.nomeBanco,
        `select loja_id, titulo, dados from alertas
          where tipo = 'CADASTRO_PRODUTO' and chave_deduplicacao = $1 and resolvido_em is null`,
        [`cadastro:venda_sem_variacao:${produto}`],
      );
    const [cam] = await alerta(camiseta);
    expect(cam).toMatchObject({
      loja_id: null,
      titulo: 'Produto com variações vendido sem a variação: CAMISETA COM GRADE B34',
      dados: {
        tipo_alerta: 'venda_sem_variacao',
        produto_id: camiseta,
        variacao_id: null,
        lojas: [loja],
        terminal_id: p.terminal,
        detalhes: { venda_id: primeira.vendas.id, item_venda_id: idItem(primeira, 0), versao_app: '1.0.0' },
      },
    });
    const [bo] = await alerta(bone);
    expect(bo!.dados).toMatchObject({
      variacao_id: variacaoBone,
      detalhes: { item_venda_id: idItem(primeira, 2), codigo_lido: '7890000034001' },
    });
    expect(await alerta(legado)).toEqual([]);
    expect(await alerta(regata)).toEqual([]);

    // Outra venda do mesmo produto, de outro caixa da mesma loja: o alerta aberto não repete nem duplica a loja.
    const [r2] = await pushOk(outro, [
      evento(outro, 'venda.finalizada', venda(outro, [{ produto: camiseta, quantidade: '1.000' }])),
    ]);
    expect(r2, JSON.stringify(r2)).toMatchObject({ status: 'aplicado' });
    expect(r2!.resultado?.alertas).toBeUndefined();
    const abertos = await alerta(camiseta);
    expect(abertos).toHaveLength(1);
    expect(abertos[0]!.dados.lojas).toEqual([loja]);

    // Com a variação informada (o PDV da Fase 3), sem alerta novo depois de resolver o aberto.
    await consultar(emp.nomeBanco, 'update alertas set resolvido_em = now() where chave_deduplicacao = $1', [
      `cadastro:venda_sem_variacao:${camiseta}`,
    ]);
    const [{ id: variacaoP }] = (await consultar<{ id: string }>(
      emp.nomeBanco,
      'select id from produtos_variacoes where produto_id = $1',
      [camiseta],
    )) as [{ id: string }];
    const [r3] = await pushOk(p, [
      evento(
        p,
        'venda.finalizada',
        venda(p, [{ produto: camiseta, quantidade: '1.000', extra: { variacao_id: variacaoP } }]),
      ),
    ]);
    expect(r3, JSON.stringify(r3)).toMatchObject({ status: 'aplicado' });
    expect(await alerta(camiseta)).toEqual([]);
  });
});

describe('custo e estorno (SYNC 10.2, 15.3; ERP 13.5; T22, T23)', () => {
  it('ficha mista: o insumo que não controla estoque entra no custo pelo de referência (T22)', async () => {
    const p = await novoPonto();
    const cachaca = await criarProduto({
      nome: 'CACHACA MISTA C6B',
      tipo: 'materia_prima',
      precoVenda: '0',
      precoCusto: '20',
    });
    const limao = await criarProduto({
      nome: 'LIMAO SEM CONTROLE C6B',
      tipo: 'materia_prima',
      controlaEstoque: false,
      precoVenda: '0',
      precoCusto: '1,50',
    });
    const caipirinha = await criarProduto({
      nome: 'CAIPIRINHA MISTA C6B',
      tipo: 'produzido',
      usaFichaTecnica: true,
      precoVenda: '15',
      componentes: [
        { tipo: 'ficha_tecnica', componenteId: cachaca, quantidade: '0,05' },
        { tipo: 'ficha_tecnica', componenteId: limao, quantidade: '1' },
      ],
    });
    await entrada([[cachaca, '10', '20']]);
    const v = venda(p, [
      {
        produto: caipirinha,
        quantidade: '1.000',
        preco: '15.0000',
        extra: {
          componentes_estoque: [
            { produto_id: cachaca, variacao_id: null, quantidade: '0.050', origem: 'ficha_tecnica' },
            { produto_id: limao, variacao_id: null, quantidade: '1.000', origem: 'ficha_tecnica' },
          ],
        },
      },
    ]);
    const [r] = await pushOk(p, [evento(p, 'venda.finalizada', v)]);
    // Cachaça 0,05 × 20 = 1,00 pelo movimento + limão 1,50 pela referência = 2,50 (não 1,00).
    expect(r, JSON.stringify(r)).toMatchObject({
      status: 'aplicado',
      resultado: { custo_total: '2.50', movimentos: 1 },
    });
    expect((await itensGravados(v.vendas.id)).map((i) => i.custo_unitario)).toEqual(['2.5000']);
  });

  it('estornar o "Definir" que já compensou vendas tardias: estorna as compensações e as vendas passam a valer', async () => {
    const p = await novoPonto();
    const prod = await criarProduto({ nome: 'CERV ESTORNO DEFINIR C6B' });
    await contagemInicial(prod, '50');
    const def = await amb
      .http()
      .post('/api/acertos')
      .set(bearer())
      .send({
        estoqueId: estoqueLoja,
        tipoAjuste: 'definir',
        dataContagem: horasAtras(1),
        motivo: 'Inventário',
        itens: [{ produtoId: prod, quantidade: '20' }],
      });
    expect(def.status, JSON.stringify(def.body)).toBe(201);
    await efetivar(def.body.id as string);
    // Dois itens do mesmo produto: duas compensações contra o mesmo item do acerto.
    const tardia = venda(
      p,
      [
        { produto: prod, quantidade: '2.000' },
        { produto: prod, quantidade: '1.000' },
      ],
      { finalizadaEm: horasAtras(2) },
    );
    const [r] = await pushOk(p, [evento(p, 'venda.finalizada', tardia)]);
    expect(r, JSON.stringify(r)).toMatchObject({ status: 'aplicado', resultado: { compensacoes: 2 } });
    expect(await saldo(prod)).toBe(20);

    const atual = await amb.http().get(`/api/acertos/${def.body.id}`).set(bearer());
    const e = await amb
      .http()
      .post(`/api/acertos/${def.body.id}/estornar`)
      .set(bearer())
      .send({ versao: atual.body.versao, motivo: 'Contagem errada' });
    expect(e.status, JSON.stringify(e.body)).toBe(200);
    // Sem a contagem: 50 − 3 das vendas tardias, que passam a valer.
    expect(await saldo(prod)).toBe(47);
    const estornos = await consultar<{ quantidade: string; estornado: string }>(
      emp.nomeBanco,
      `select e.quantidade::text, o.tipo_movimento as estornado from movimentos_estoque e
         join movimentos_estoque o on o.id = e.estorno_de_id
        where e.tipo_movimento = 'ESTORNO_ACERTO' and e.documento_id = $1 order by e.quantidade`,
      [def.body.id],
    );
    expect(estornos).toEqual([
      { quantidade: '-2.000', estornado: 'ACERTO_COMPENSACAO' },
      { quantidade: '-1.000', estornado: 'ACERTO_COMPENSACAO' },
      { quantidade: '30.000', estornado: 'ACERTO_DEFINIR' },
    ]);
    // O "Definir" estornado não compensa mais a venda tardia que chega depois.
    const [r2] = await pushOk(p, [
      evento(
        p,
        'venda.finalizada',
        venda(p, [{ produto: prod, quantidade: '1.000' }], { finalizadaEm: horasAtras(2) }),
      ),
    ]);
    expect(r2!.resultado).not.toHaveProperty('compensacoes');
    expect(await saldo(prod)).toBe(46);
  });
});

describe('payload completo do caixa (C4; SYNC 9.7, 8.4)', () => {
  it('a fixture venda.finalizada.payload.json do C4, com os ids do ambiente: grava tudo e o reenvio é ja_existia', async () => {
    const p = await novoPonto();
    const casco = await criarProduto({
      nome: 'GARRAFA 600ML FIXTURE C6B',
      tipo: 'vasilhame',
      precoVenda: '2,50',
    });
    const brahma600 = await criarProduto({
      nome: 'CERV BRAHMA 600ML FIXTURE C6B',
      precoVenda: '9,90',
      vasilhameProdutoId: casco,
      vasilhameQuantidade: 1,
    });
    const brahmaLata = await criarProduto({
      nome: 'CERV BRAHMA LT FIXTURE C6B',
      precoVenda: '3,49',
      codigosBarras: [
        { codigo: '7891149103102', principal: true },
        { codigo: '7891149103126', unidadeId: fd, fator: '12' },
      ],
    });
    const [{ id: fardo }] = (await consultar<{ id: string }>(
      emp.nomeBanco,
      'select id from produtos_codigos_barras where produto_id = $1 and fator = 12',
      [brahmaLata],
    )) as [{ id: string }];
    const agua = await criarProduto({ nome: 'AGUA CRYSTAL FIXTURE C6B', precoVenda: '2,50' });
    const k = await comboDeWhisky('FIXTURE C6B');
    await entrada([
      [brahmaLata, '24', '2.50'],
      [k.whisky, '5', '80'],
      [k.monster, '5', '12'],
      [k.gelo, '10', '1'],
      [brahma600, '5', '4'],
      [casco, '5', '1'],
    ]);
    const vendaId = uuidv7();
    // Ids da fixture (C4) → os deste ambiente; o resto (itens, pagamento, grupo do combo) fica como está.
    const ids: Record<string, string> = {
      '01a18756-bc09-76c2-b2b9-437a28df6ec4': vendaId,
      '01a18752-3782-7bda-ad3c-2d6d1a3d1fa7': loja,
      '01a18752-c8a9-7970-9641-9f828b9d2434': p.caixa,
      '01a18751-a521-7238-b924-56de3eb13b90': p.terminal,
      '01a18755-98a1-7472-96da-1dac72ff5d2a': p.sessao,
      '01a18754-76cb-7b74-b2e7-06298fadc1a6': operador,
      '01a18755-09d1-76b6-8b81-48f6b38a088c': operador,
      '01a1875e-a2ca-7299-9d65-a441d58842de': dinheiro,
      '01a1875e-101f-7741-8729-4739614ff3d7': fardo,
      '01a1875b-4061-7e2a-9e57-4f7aa0ee89ae': brahmaLata,
      '01a1875b-d10a-7312-93cd-59bf5c941cf0': agua,
      '01a18771-0b3c-7d42-8a6e-2f9c1d7e5a01': k.whisky,
      '01a18774-7d20-7b6a-9c8e-0e1f4a2b5c32': k.monster,
      '01a18777-8b0c-7a4f-9d13-3e2f1a6b9c65': k.gelo,
      '01a1875d-7f81-7ddc-bb98-2ef8daf61a26': brahma600,
      '01a1875d-11aa-7b2c-9d3e-4f5a6b7c8d04': casco,
      '01a18770-9a2e-7c11-9f3d-5b7e0c4d2a10': k.combo,
      '01a18773-1c5f-7e08-a2b4-6d9e3f0c7a21': k.posicao(k.whisky),
      '01a18775-3f8a-7c2d-8e61-1a0b9d4c6e43': k.posicao(k.redBull),
      '01a18778-2d1e-7b5a-a4c3-4f3a2b7c0d76': k.posicao(k.gelo),
      '01a18776-5a9b-7f3e-b7d2-2c1e0f5a8d54': k.alternativa,
    };
    // As horas da fixture andam juntas até agora (a partição da auditoria é a do mês corrente).
    const desvio = Date.now() - Date.parse('2026-10-29T17:36:05.123Z');
    const texto = JSON.stringify(FIXTURE_VENDA)
      .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, (id) => ids[id] ?? id)
      .replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z/g, (t) =>
        new Date(Date.parse(t) + desvio).toISOString(),
      );
    const payload = JSON.parse(texto) as { vendas: Payload; itens_venda: Payload[] };
    payload.vendas.numero_caixa = p.numero;
    const [r] = await pushOk(p, [evento(p, 'venda.finalizada', payload)]);
    expect(r, JSON.stringify(r)).toMatchObject({ status: 'aplicado', resultado: { venda_id: vendaId } });
    expect(r!.resultado).not.toHaveProperty('alertas');
    const [cab] = await consultar<Record<string, unknown>>(
      emp.nomeBanco,
      `select status_fiscal, qtd_itens, subtotal_bruto::text, total::text, troco::text, cpf_cnpj_nota, terminal_id,
              evento_finalizacao_id from vendas where id = $1`,
      [vendaId],
    );
    expect(cab).toEqual({
      status_fiscal: 'nao_aplicavel',
      qtd_itens: 6,
      subtotal_bruto: '182.58',
      total: '181.30',
      troco: '18.70',
      cpf_cnpj_nota: '12345678909',
      terminal_id: p.terminal,
      evento_finalizacao_id: '01a18778-08ab-7f25-b9ac-1b1ea8e56e0c',
    });
    const itens = await consultar<{ sequencia: number; cancelado: boolean; cancelado_por_id: string | null }>(
      emp.nomeBanco,
      'select sequencia, cancelado, cancelado_por_id from itens_venda where venda_id = $1 order by sequencia',
      [vendaId],
    );
    expect(itens).toHaveLength(7);
    expect(itens[1]).toEqual({ sequencia: 2, cancelado: true, cancelado_por_id: operador });
    const [pg] = await consultar<{ valor: string; troco: string; status: string }>(
      emp.nomeBanco,
      'select valor::text, troco::text, status from pagamentos_venda where venda_id = $1',
      [vendaId],
    );
    expect(pg).toEqual({ valor: '181.30', troco: '18.70', status: 'aprovado' });
    // Fardo de 12, o combo pelos componentes, o cheio e o casco cobrado; a água cancelada não baixa.
    expect([
      await saldo(brahmaLata),
      await saldo(k.whisky),
      await saldo(k.monster),
      await saldo(k.gelo),
      await saldo(brahma600),
      await saldo(casco),
      await saldo(agua),
    ]).toEqual([12, 4, 4, 8, 4, 4, 0]);
    // O caixa gera o evento de novo (mesma venda): conteúdo igual, inclusive o `fiscal_snapshot` e as colunas nulas.
    const [de] = await pushOk(p, [evento(p, 'venda.finalizada', payload)]);
    expect(de, JSON.stringify(de)).toMatchObject({ status: 'aplicado', resultado: { ja_existia: true } });
  });

  it('complemento_id que a nuvem não conhece é gravado nulo (FK da 0028, F2-B45); o conhecido fica; reenvio igual', async () => {
    const p = await novoPonto();
    const prod = await criarProduto({
      nome: 'CAIPIRINHA COMPLEMENTOS F2B45',
      tipo: 'servico',
      controlaEstoque: false,
    });
    const [{ id: grupo }] = (await consultar<{ id: string }>(
      emp.nomeBanco,
      "insert into produtos_grupos_complementos (produto_id, nome) values ($1, 'Fruta') returning id",
      [prod],
    )) as [{ id: string }];
    const [{ id: conhecido }] = (await consultar<{ id: string }>(
      emp.nomeBanco,
      "insert into produtos_complementos (grupo_id, descricao, preco_adicional) values ($1, 'Limão', '1.0000') returning id",
      [grupo],
    )) as [{ id: string }];
    const desconhecido = uuidv7();
    const v = venda(p, [{ produto: prod, quantidade: '1.000', preco: '12.0000' }]);
    const complemento = (complementoId: string, descricao: string) => ({
      id: uuidv7(),
      item_venda_id: idItem(v, 0),
      complemento_id: complementoId,
      grupo_nome: 'Fruta',
      descricao,
      quantidade: '1.000',
      preco_adicional: '0.0000',
    });
    const payload = {
      ...v,
      itens_venda_complementos: [
        complemento(conhecido.toUpperCase(), 'Limão'),
        complemento(desconhecido, 'Morango (opção apagada)'),
      ],
    };
    const [r] = await pushOk(p, [evento(p, 'venda.finalizada', payload)]);
    expect(r, JSON.stringify(r)).toMatchObject({ status: 'aplicado' });
    const gravados = await consultar<{ descricao: string; complemento_id: string | null }>(
      emp.nomeBanco,
      'select descricao, complemento_id from itens_venda_complementos where item_venda_id = $1 order by descricao',
      [idItem(v, 0)],
    );
    expect(gravados).toEqual([
      { descricao: 'Limão', complemento_id: conhecido },
      { descricao: 'Morango (opção apagada)', complemento_id: null },
    ]);
    // O reenvio do mesmo evento confere as linhas com a mesma regra: igual, sem divergência.
    const [de] = await pushOk(p, [evento(p, 'venda.finalizada', payload)]);
    expect(de, JSON.stringify(de)).toMatchObject({ status: 'aplicado', resultado: { ja_existia: true } });
  });

  it('TEF, PIX, complemento e parcelas: gravados e ligados à venda; reenvio ja_existia mesmo com o status mudado', async () => {
    const p = await novoPonto();
    const prod = await criarProduto({ nome: 'CERV TEF PIX C6B' });
    await entrada([[prod, '20', '2']]);
    const v = venda(p, [{ produto: prod, quantidade: '10.000', preco: '6.0000' }]); // total 60,00
    const formaDe = async (tipo: string) =>
      (
        await consultar<{ id: string }>(
          emp.nomeBanco,
          'select id from formas_pagamento where tipo_forma = $1 and excluido_em is null order by ordem limit 1',
          [tipo],
        )
      )[0]?.id ?? dinheiro;
    const [cartao, pix] = await Promise.all([formaDe('cartao_credito'), formaDe('pix')]);
    const pagCartao = uuidv7();
    const pagPix = uuidv7();
    const tef = uuidv7();
    const cobranca = uuidv7();
    const pagamento = (id: string, sequencia: number, extra: Payload) => ({
      id,
      venda_id: v.vendas.id,
      sequencia,
      descricao_forma: 'Forma',
      lanca_quitada: false,
      ...extra,
    });
    const payload = {
      ...v,
      itens_venda_complementos: [
        {
          id: uuidv7(),
          item_venda_id: idItem(v, 0),
          complemento_id: null,
          grupo_nome: 'Temperatura',
          descricao: 'Bem gelada',
          quantidade: '1.000',
          preco_adicional: '0.0000',
        },
      ],
      pagamentos_venda: [
        pagamento(pagCartao, 1, {
          forma_pagamento_id: cartao,
          meio_pagamento_fiscal: '03',
          tipo_forma: 'cartao_credito',
          valor: '40.00',
          parcelas: 2,
          tef_transacao_id: tef,
          nsu: '123456',
        }),
        pagamento(pagPix, 2, {
          forma_pagamento_id: pix,
          meio_pagamento_fiscal: '17',
          tipo_forma: 'pix',
          valor: '20.00',
          pix_cobranca_id: cobranca,
        }),
      ],
      parcelas_venda: [
        { id: uuidv7(), pagamento_venda_id: pagCartao, numero: 1, vencimento: '2026-11-30', valor: '20.00' },
        { id: uuidv7(), pagamento_venda_id: pagCartao, numero: 2, vencimento: '2026-12-30', valor: '20.00' },
      ],
      transacoes_tef: [
        {
          id: tef,
          loja_id: loja,
          terminal_id: p.terminal,
          venda_id: null,
          pagamento_venda_id: pagCartao,
          provedor: 'POS',
          operacao: 'venda',
          status: 'aprovada_pendente_confirmacao',
          valor: '40.00',
          parcelas: 2,
          nsu: '123456',
          iniciada_em: v.vendas.finalizada_em,
        },
      ],
      cobrancas_pix: [
        {
          id: cobranca,
          txid: `L01C${String(p.numero).padStart(2, '0')}000001`,
          tipo: 'estatico',
          loja_id: loja,
          terminal_id: p.terminal,
          venda_id: v.vendas.id,
          pagamento_venda_id: pagPix,
          valor: '20.00',
          status: 'paga',
          qrcode_payload: '00020126360014BR.GOV.BCB.PIX',
          paga_em: v.vendas.finalizada_em,
        },
      ],
    };
    const [r] = await pushOk(p, [evento(p, 'venda.finalizada', payload)]);
    expect(r, JSON.stringify(r)).toMatchObject({ status: 'aplicado' });
    expect(r!.resultado).not.toHaveProperty('alertas');
    const ligados = await consultar<{ tabela: string; venda_id: string; pagamento_venda_id: string }>(
      emp.nomeBanco,
      `select 'tef' as tabela, venda_id, pagamento_venda_id from transacoes_tef where id = $1
       union all select 'pix', venda_id, pagamento_venda_id from cobrancas_pix where id = $2`,
      [tef, cobranca],
    );
    expect(ligados).toEqual([
      { tabela: 'tef', venda_id: v.vendas.id, pagamento_venda_id: pagCartao },
      { tabela: 'pix', venda_id: v.vendas.id, pagamento_venda_id: pagPix },
    ]);
    const pagamentos = await consultar<{
      id: string;
      tef_transacao_id: string | null;
      pix_cobranca_id: string | null;
    }>(
      emp.nomeBanco,
      'select id, tef_transacao_id, pix_cobranca_id from pagamentos_venda where venda_id = $1 order by sequencia',
      [v.vendas.id],
    );
    expect(pagamentos).toEqual([
      { id: pagCartao, tef_transacao_id: tef, pix_cobranca_id: null },
      { id: pagPix, tef_transacao_id: null, pix_cobranca_id: cobranca },
    ]);
    const [contagem] = await consultar<{ parcelas: number; complementos: number }>(
      emp.nomeBanco,
      `select (select count(*)::int from parcelas_venda where pagamento_venda_id = $1) as parcelas,
              (select count(*)::int from itens_venda_complementos where item_venda_id = $2) as complementos`,
      [pagCartao, idItem(v, 0)],
    );
    expect(contagem).toEqual({ parcelas: 2, complementos: 1 });
    // A confirmação do TEF muda o status depois: o reenvio continua igual (colunas fora da comparação).
    await consultar(
      emp.nomeBanco,
      "update transacoes_tef set status = 'confirmada', confirmada_em = now() where id = $1",
      [tef],
    );
    const [de] = await pushOk(p, [evento(p, 'venda.finalizada', payload)]);
    expect(de, JSON.stringify(de)).toMatchObject({ status: 'aplicado', resultado: { ja_existia: true } });
    // Outro valor no PIX com o mesmo id: divergente.
    const outro = structuredClone(payload);
    outro.cobrancas_pix[0]!.qrcode_payload = '00020126360014BR.GOV.BCB.PIX.OUTRO';
    const [div] = await pushOk(p, [evento(p, 'venda.finalizada', outro)]);
    expect(div).toMatchObject({ status: 'rejeitado', erro: { codigo: 'AGREGADO_DIVERGENTE' } });
    expect(await saldo(prod)).toBe(10);
  });

  it('venda de 1200 itens completos (mais de 65535 parâmetros num INSERT só) grava em blocos, casco no fim', async () => {
    const p = await novoPonto();
    const taxa = await criarProduto({ nome: 'SERVICO EM LOTE C6B', tipo: 'servico', controlaEstoque: false });
    const casco = await criarProduto({
      nome: 'CASCO LOTE C6B',
      tipo: 'vasilhame',
      controlaEstoque: false,
      precoVenda: '1,50',
    });
    // O item como o PDV manda (todas as colunas da fixture): uns 57 parâmetros cada no INSERT.
    const {
      id: _id,
      venda_id: _venda,
      sequencia: _seq,
      produto_id: _produto,
      codigo_barras_id: _codigo,
      ...completo
    } = FIXTURE_VENDA.itens_venda[5]!;
    const itens: ItemTeste[] = Array.from({ length: 1199 }, () => ({
      produto: taxa,
      quantidade: '1.000',
      preco: '9.9000',
      extra: completo,
    }));
    // O casco cobrado vem primeiro e aponta para o último item (que fica em outro bloco).
    itens.unshift({
      produto: casco,
      quantidade: '1.000',
      preco: '9.9000',
      extra: { ...completo, descricao: 'CASCO' },
    });
    const v = venda(p, itens);
    v.itens_venda[0] = { ...v.itens_venda[0]!, vasilhame_item_origem_id: idItem(v, 1199) } as never;
    const [r] = await pushOk(p, [evento(p, 'venda.finalizada', v)]);
    expect(r, JSON.stringify(r).slice(0, 500)).toMatchObject({ status: 'aplicado' });
    expect(r!.resultado).not.toHaveProperty('alertas');
    const [{ n }] = (await consultar<{ n: number }>(
      emp.nomeBanco,
      'select count(*)::int as n from itens_venda where venda_id = $1',
      [v.vendas.id],
    )) as [{ n: number }];
    expect(n).toBe(1200);
    const [de] = await pushOk(p, [evento(p, 'venda.finalizada', v)]);
    expect(de).toMatchObject({ status: 'aplicado', resultado: { ja_existia: true } });
  }, 60_000);
});

describe('limites do estoque e dos valores do evento (SYNC 11.2; README da API › decisão 210)', () => {
  /** Acerto efetivado agora pelo admin (Master: o saldo negativo passa). */
  async function acertoAgora(
    tipoAjuste: 'entrada' | 'saida' | 'definir',
    produtoId: string,
    quantidade: string,
  ) {
    const a = await amb
      .http()
      .post('/api/acertos')
      .set(bearer())
      .send({
        estoqueId: estoqueLoja,
        tipoAjuste,
        dataContagem: agora(),
        motivo: 'Teste',
        itens: [{ produtoId, quantidade }],
      });
    expect(a.status, JSON.stringify(a.body)).toBe(201);
    const atual = await amb.http().get(`/api/acertos/${a.body.id}`).set(bearer());
    return amb
      .http()
      .post(`/api/acertos/${a.body.id}/efetivar`)
      .set(bearer())
      .send({ versao: atual.body.versao });
  }

  const linhaDoEvento = async (eventoId: string) =>
    (
      await consultar<{ status: string; erro_codigo: string | null; tentativas: number }>(
        emp.nomeBanco,
        'select status, erro_codigo, tentativas from eventos_recebidos where evento_id = $1',
        [eventoId],
      )
    )[0];

  it('quantidade do item acima do que o caixa produz: só aquele evento é rejeitado (PAYLOAD_INVALIDO), o lote segue', async () => {
    const p = await novoPonto();
    const alvo = await criarProduto({ nome: 'CERVEJA DO TETO DA QUANTIDADE' });
    const outro = await criarProduto({ nome: 'REFRI DO MESMO LOTE' });
    const absurda = evento(
      p,
      'venda.finalizada',
      venda(p, [{ produto: alvo, quantidade: '999999999999.999', preco: '0.0100' }]),
    );
    const comum = evento(p, 'venda.finalizada', venda(p, [{ produto: outro, quantidade: '1.000' }]));
    const [r1, r2] = await pushOk(p, [absurda, comum]);
    expect(r1).toMatchObject({ status: 'rejeitado', erro: { codigo: 'PAYLOAD_INVALIDO' } });
    expect(r2).toMatchObject({ status: 'aplicado' });
    expect(await saldo(alvo)).toBe(0);
    expect(await saldo(outro)).toBe(-1);
    // O maior item que o caixa produz (9.999,999) continua entrando.
    const [r3] = await pushOk(p, [
      evento(p, 'venda.finalizada', venda(p, [{ produto: alvo, quantidade: '9999.999', preco: '0.0100' }])),
    ]);
    expect(r3).toMatchObject({ status: 'aplicado' });
    expect(await saldo(alvo)).toBe(-9999.999);
  });

  it('saldo no limite do sistema: a venda que passaria dele é rejeitada (LIMITE_ESTOQUE) em qualquer terminal, sem parar o lote; o "Definir" conserta', async () => {
    const a = await novoPonto();
    const b = await novoPonto();
    const alvo = await criarProduto({ nome: 'CERVEJA NO LIMITE DO SALDO' });
    const outro = await criarProduto({ nome: 'AGUA FORA DO LIMITE' });
    // No ERP, o lançamento que passaria do limite já é recusado (422 com a mensagem), sem gravar nada.
    const longe = await acertoAgora('saida', alvo, '999999999990');
    expect(longe.status, JSON.stringify(longe.body)).toBe(422);
    expect(longe.body).toMatchObject({
      codigo: 'REGRA_NEGOCIO',
      detalhes: { produtoId: alvo, estoqueId: estoqueLoja },
    });
    expect(longe.body.mensagem).toMatch(/fora do limite do sistema/);
    expect(await saldo(alvo)).toBe(0);
    // Até o limite, passa.
    expect((await acertoAgora('saida', alvo, '99999999990')).status).toBe(200);
    expect(await saldo(alvo)).toBe(-99_999_999_990);
    // Terminal A: a venda de 10 passaria do limite; só ela é rejeitada, e a seguinte do mesmo lote entra.
    const va = evento(a, 'venda.finalizada', venda(a, [{ produto: alvo, quantidade: '10.000' }]));
    const [ra, rOutro] = await pushOk(a, [
      va,
      evento(a, 'venda.finalizada', venda(a, [{ produto: outro, quantidade: '1.000' }])),
    ]);
    expect(ra).toMatchObject({ status: 'rejeitado', erro: { codigo: 'LIMITE_ESTOQUE' } });
    expect(rOutro).toMatchObject({ status: 'aplicado' });
    expect(await linhaDoEvento(va.evento_id)).toEqual({
      status: 'erro',
      erro_codigo: 'LIMITE_ESTOQUE',
      tentativas: 1,
    });
    // A linha nos detalhes do protocolo, em snake_case como nos outros códigos (SYNC 2.3 e 11.2).
    const [linhaRejeitada] = await consultar<{ resultado: { detalhes: Record<string, unknown> } }>(
      emp.nomeBanco,
      'select resultado from eventos_recebidos where evento_id = $1',
      [va.evento_id],
    );
    expect(linhaRejeitada!.resultado.detalhes).toEqual({
      estoque_id: estoqueLoja,
      produto_id: alvo,
      variacao_id: null,
      tipo_estoque_id: tipoPadrao,
    });
    // Terminal B: a venda que ainda cabe entra; a que passaria do limite é rejeitada do mesmo jeito.
    const [rb1] = await pushOk(b, [
      evento(b, 'venda.finalizada', venda(b, [{ produto: alvo, quantidade: '5.000' }])),
    ]);
    expect(rb1).toMatchObject({ status: 'aplicado' });
    const [rb2] = await pushOk(b, [
      evento(b, 'venda.finalizada', venda(b, [{ produto: alvo, quantidade: '5.000' }])),
    ]);
    expect(rb2).toMatchObject({ status: 'rejeitado', erro: { codigo: 'LIMITE_ESTOQUE' } });
    expect(await saldo(alvo)).toBe(-99_999_999_995);
    // O "Definir" leva a linha de volta (aproxima de zero), e as vendas voltam a entrar.
    expect((await acertoAgora('definir', alvo, '20')).status).toBe(200);
    expect(await saldo(alvo)).toBe(20);
    const [rb3] = await pushOk(b, [
      evento(b, 'venda.finalizada', venda(b, [{ produto: alvo, quantidade: '5.000' }])),
    ]);
    expect(rb3).toMatchObject({ status: 'aplicado' });
    expect(await saldo(alvo)).toBe(15);
  });

  it('custo acima da coluna: o "Definir" de linha enorme com custo alto é recusado e se faz em partes; no push LIMITE_ESTOQUE', async () => {
    const alvo = await criarProduto({ nome: 'CHOPP DO CUSTO NO LIMITE', precoCusto: '200' });
    // Duas Saídas que cabem (4,95e10 × R$ 200 = 9,9e12 em custo_total) levam a linha a −9,9e10, dentro do limite.
    expect((await acertoAgora('saida', alvo, '49500000000')).status).toBe(200);
    expect((await acertoAgora('saida', alvo, '49500000000')).status).toBe(200);
    expect(await saldo(alvo)).toBe(-99_000_000_000);
    const movimentos = async () =>
      (
        await consultar<{ n: number }>(
          emp.nomeBanco,
          'select count(*)::int as n from movimentos_estoque where produto_id = $1',
          [alvo],
        )
      )[0]!.n;
    const antes = await movimentos();
    // O "Definir" para 0 seria uma entrada de 9,9e10 × R$ 200 = 1,98e13, acima de numeric(15,2): o rascunho já é
    // recusado (422 no item, com o caminho), sem acerto nem movimento.
    const acertosAntes = (
      await consultar<{ n: number }>(emp.nomeBanco, 'select count(*)::int as n from acertos_estoque')
    )[0]!.n;
    const definir = await amb
      .http()
      .post('/api/acertos')
      .set(bearer())
      .send({
        estoqueId: estoqueLoja,
        tipoAjuste: 'definir',
        dataContagem: agora(),
        motivo: 'Teste',
        itens: [{ produtoId: alvo, quantidade: '0' }],
      });
    expect(definir.status, JSON.stringify(definir.body)).toBe(422);
    expect(definir.body).toMatchObject({ codigo: 'VALIDACAO' });
    expect(definir.body.campos['itens.0.quantidade'][0]).toMatch(/limite do sistema.*em partes/);
    expect(await saldo(alvo)).toBe(-99_000_000_000);
    expect(await movimentos()).toBe(antes);
    expect(
      (await consultar<{ n: number }>(emp.nomeBanco, 'select count(*)::int as n from acertos_estoque'))[0]!.n,
    ).toBe(acertosAntes);
    // Em partes: uma Entrada que cabe e depois o "Definir" do resto zeram a linha.
    expect((await acertoAgora('entrada', alvo, '49500000000')).status).toBe(200);
    expect((await acertoAgora('definir', alvo, '0')).status).toBe(200);
    expect(await saldo(alvo)).toBe(0);
    // No push: a venda de produto com estoque cujo custo passa da coluna é rejeitada pelo motor (LIMITE_ESTOQUE, com
    // a linha nos detalhes), não pelo overflow do banco, e o lote segue.
    const p = await novoPonto();
    const caro = await criarProduto({ nome: 'WHISKY COM CUSTO NO TETO', precoCusto: '99999999999' });
    const outro = await criarProduto({ nome: 'GELO DO MESMO LOTE' });
    const v = evento(
      p,
      'venda.finalizada',
      venda(p, [{ produto: caro, quantidade: '1000.000', preco: '1.0000' }]),
    );
    const [r1, r2] = await pushOk(p, [
      v,
      evento(p, 'venda.finalizada', venda(p, [{ produto: outro, quantidade: '1.000' }])),
    ]);
    expect(r1).toMatchObject({
      status: 'rejeitado',
      erro: { codigo: 'LIMITE_ESTOQUE', mensagem: expect.stringMatching(/custo do lançamento/) },
    });
    expect(r2).toMatchObject({ status: 'aplicado' });
    expect(await saldo(caro)).toBe(0);
  });

  it('valor calculado que não cabe na coluna (classe 22 do PostgreSQL): só aquele evento é rejeitado, sem ERRO_INTERNO', async () => {
    const p = await novoPonto();
    // Serviço sem estoque: o custo da venda é o de referência × a quantidade, acima do numeric(15,2).
    const caro = await criarProduto({
      nome: 'SERVICO COM CUSTO NO TETO',
      tipo: 'servico',
      controlaEstoque: false,
      precoCusto: '99999999999',
    });
    const outro = await criarProduto({ nome: 'SUCO DO MESMO LOTE' });
    const v = evento(
      p,
      'venda.finalizada',
      venda(p, [{ produto: caro, quantidade: '1000.000', preco: '1.0000' }]),
    );
    const [r1, r2] = await pushOk(p, [
      v,
      evento(p, 'venda.finalizada', venda(p, [{ produto: outro, quantidade: '1.000' }])),
    ]);
    expect(r1).toMatchObject({ status: 'rejeitado', erro: { codigo: 'PAYLOAD_INVALIDO' } });
    expect(r2).toMatchObject({ status: 'aplicado' });
    expect(await linhaDoEvento(v.evento_id)).toEqual({
      status: 'erro',
      erro_codigo: 'PAYLOAD_INVALIDO',
      tentativas: 1,
    });
  });

  it('número que o JSON lê como Infinity: só aquele evento é rejeitado; aninhamento fundo demais: 400 sem estourar', async () => {
    const p = await novoPonto();
    const produto = await criarProduto({ nome: 'CHA DO LOTE COM INFINITO' });
    const infinito = evento(p, 'venda.finalizada', {
      ...venda(p, [{ produto, quantidade: '1.000' }]),
      observacao_extra: '__INF__',
    });
    const comum = evento(p, 'venda.finalizada', venda(p, [{ produto, quantidade: '1.000' }]));
    const corpo = JSON.stringify({
      lote_id: uuidv7(),
      terminal_id: p.terminal,
      enviado_em: agora(),
      eventos: [infinito, comum],
    });
    const r = await amb
      .http()
      .post('/sync/push')
      .set({ ...cabecalhos(p.token), 'Content-Type': 'application/json' })
      .send(corpo.replace('"__INF__"', '1e400'));
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.resultados).toMatchObject([
      { status: 'rejeitado', erro: { codigo: 'PAYLOAD_INVALIDO' } },
      { status: 'aplicado' },
    ]);
    expect(await saldo(produto)).toBe(-1);
    // Aninhamento muito fundo: o envelope é recusado antes do hash e da gravação, sem derrubar o processo.
    let fundo = '1';
    for (let i = 0; i < 100_000; i++) fundo = `[${fundo}]`;
    const aninhado = evento(p, 'venda.finalizada', {
      ...venda(p, [{ produto, quantidade: '1.000' }]),
      extra: '__FUNDO__',
    });
    const lote = JSON.stringify({
      lote_id: uuidv7(),
      terminal_id: p.terminal,
      enviado_em: agora(),
      eventos: [aninhado],
    });
    const f = await amb
      .http()
      .post('/sync/push')
      .set({ ...cabecalhos(p.token), 'Content-Type': 'application/json' })
      .send(lote.replace('"__FUNDO__"', fundo));
    expect(f.status, JSON.stringify(f.body).slice(0, 500)).toBe(400);
    expect(f.body.erro.codigo).toBe('REQUISICAO_INVALIDA');
  });
});

describe('complementos na nuvem: baixa e custo (F3-B14; MD 3.6.8, 3.11.3; D43)', () => {
  // Um terminal só para o bloco; cada teste usa produtos próprios.
  let p: Ponto;
  beforeAll(async () => {
    p = await novoPonto();
  });

  /** Um grupo de complementos do produto e as opções (o cadastro do F2-B51, direto no banco). */
  async function grupoComplementos(
    produtoId: string,
    nome: string,
    opcoes: Array<{ produtoId?: string; descricao?: string; baixa?: boolean; quantidadeBaixa?: string }>,
  ): Promise<string[]> {
    const [{ id: grupo }] = (await consultar<{ id: string }>(
      emp.nomeBanco,
      'insert into produtos_grupos_complementos (produto_id, nome, maximo) values ($1, $2, 5) returning id',
      [produtoId, nome],
    )) as [{ id: string }];
    const ids: string[] = [];
    for (const [n, o] of opcoes.entries()) {
      const [{ id }] = (await consultar<{ id: string }>(
        emp.nomeBanco,
        `insert into produtos_complementos (grupo_id, produto_id, descricao, preco_adicional, baixa_estoque,
                                            quantidade_baixa, ordem)
         values ($1, $2, $3, '1.5000', $4, $5, $6) returning id`,
        [grupo, o.produtoId ?? null, o.descricao ?? null, o.baixa ?? false, o.quantidadeBaixa ?? '1.000', n],
      )) as [{ id: string }];
      ids.push(id);
    }
    return ids;
  }

  /** A linha de `itens_venda_complementos` (v2: com a `componentes_estoque`, vazia por padrão). */
  const complemento = (
    v: Venda,
    item: number,
    complementoId: string | null,
    descricao: string,
    quantidade: string,
    componentes: Payload[] = [],
  ) => ({
    id: uuidv7(),
    item_venda_id: idItem(v, item),
    complemento_id: complementoId,
    grupo_nome: 'Molhos',
    descricao,
    quantidade,
    preco_adicional: '0.0000',
    componentes_estoque: componentes,
  });

  /** O evento na v2 (anunciada desde a R3, F3-B30: o caixa 0.14.0 grava, o teste manda direto). */
  const eventoV2 = (payload: Payload) => evento(p, 'venda.finalizada', payload, { versao_schema: 2 });

  /** Forma A do cancelamento pelo caixa (SYNC 9.9 A): o pagamento devolvido em dinheiro, o estorno do total na gaveta. */
  const cancelamento = (v: Venda) => {
    const em = agora();
    return {
      vendas: {
        id: v.vendas.id,
        status: 'cancelada',
        cancelada_em: em,
        cancelada_por_id: operador,
        cancelamento_autorizado_por_id: operador,
        motivo_cancelamento: 'Cliente desistiu da porção depois de pagar',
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
          ocorrido_em: em,
          autorizado_por_id: operador,
          troca_id: null,
        },
      ],
      transacoes_tef: [],
    };
  };

  const movimentosResumidos = async (vendaId: string) =>
    (await movimentosDaVenda(vendaId))
      .map((m) => [m.produto_id, m.tipo_movimento, m.quantidade, m.custo_total, m.documento_item_id])
      .sort();

  /** A porção com saldo e dois molhos vinculados que baixam (um com 2 sachês por escolha). */
  async function porcaoComMolhos(sufixo: string) {
    const porcao = await criarProduto({ nome: `PORCAO FRITAS ${sufixo}`, tipo: 'com_complementos' });
    const cheddar = await criarProduto({
      nome: `CHEDDAR SACHE ${sufixo}`,
      tipo: 'materia_prima',
      precoVenda: '0',
      precoCusto: '0,50',
    });
    const barbecue = await criarProduto({
      nome: `BARBECUE SACHE ${sufixo}`,
      tipo: 'materia_prima',
      precoVenda: '0',
      precoCusto: '0,40',
    });
    await entrada([
      [porcao, '10', '8'],
      [cheddar, '100', '0.50'],
      [barbecue, '100', '0.40'],
    ]);
    const [opCheddar, opBarbecue] = await grupoComplementos(porcao, 'Molhos', [
      { produtoId: cheddar, baixa: true, quantidadeBaixa: '2.000' },
      { produtoId: barbecue, baixa: true },
    ]);
    return { porcao, cheddar, barbecue, opCheddar: opCheddar!, opBarbecue: opBarbecue! };
  }

  it('porção com 2 molhos (v2): os vinculados baixam (item × complemento × quantidade_baixa) e o custo soma ao item; reenvio idempotente; cancelamento estorna', async () => {
    const k = await porcaoComMolhos('B14A');
    const v = venda(p, [{ produto: k.porcao, quantidade: '2.000', preco: '30.0000' }]);
    const molhos = [
      complemento(v, 0, k.opCheddar, 'Cheddar', '1.000'),
      complemento(v, 0, k.opBarbecue.toUpperCase(), 'Barbecue', '2.000'),
    ];
    const payload = { ...v, itens_venda_complementos: molhos };
    const ev = eventoV2(payload);
    const [r] = await pushOk(p, [ev]);
    expect(r, JSON.stringify(r)).toMatchObject({ status: 'aplicado', resultado: { movimentos: 3 } });
    // Cheddar: 2 porções × 1 × 2 sachês = 4; barbecue: 2 × 2 × 1 = 4. Cada um com o id da linha do complemento (T4).
    expect(await movimentosResumidos(v.vendas.id)).toEqual(
      [
        [k.porcao, 'VENDA_PDV', '-2.000', '16.00', idItem(v, 0)],
        [k.cheddar, 'VENDA_PDV', '-4.000', '2.00', molhos[0]!.id],
        [k.barbecue, 'VENDA_PDV', '-4.000', '1.60', molhos[1]!.id],
      ].sort(),
    );
    expect([await saldo(k.porcao), await saldo(k.cheddar), await saldo(k.barbecue)]).toEqual([8, 96, 96]);
    // (16,00 + 2,00 + 1,60) ÷ 2 porções.
    expect((await itensGravados(v.vendas.id)).map((i) => i.custo_unitario)).toEqual(['9.8000']);
    expect((await vendaGravada(v.vendas.id))!.custo_total).toBe('19.60');
    const gravados = await consultar<{ id: string; complemento_id: string }>(
      emp.nomeBanco,
      'select id, complemento_id from itens_venda_complementos where item_venda_id = $1 order by id',
      [idItem(v, 0)],
    );
    expect(gravados).toHaveLength(2);

    // Reenvio: o mesmo evento e a mesma venda num evento novo não baixam de novo.
    const [mesmo] = await pushOk(p, [ev]);
    expect(mesmo, JSON.stringify(mesmo)).toMatchObject({ status: 'duplicado', resultado: { movimentos: 3 } });
    const [outro] = await pushOk(p, [eventoV2(payload)]);
    expect(outro, JSON.stringify(outro)).toMatchObject({
      status: 'aplicado',
      resultado: { ja_existia: true },
    });
    expect(await movimentosDaVenda(v.vendas.id)).toHaveLength(3);
    expect([await saldo(k.porcao), await saldo(k.cheddar), await saldo(k.barbecue)]).toEqual([8, 96, 96]);

    // Cancelar a venda no caixa devolve a porção e os molhos, ao custo da saída.
    const [c] = await pushOk(p, [evento(p, 'venda.cancelada', cancelamento(v))]);
    expect(c, JSON.stringify(c)).toMatchObject({ status: 'aplicado', resultado: { movimentos: 3 } });
    const estornos = (await movimentosDaVenda(v.vendas.id)).filter(
      (m) => m.tipo_movimento === 'CANC_VENDA_PDV',
    );
    expect(
      estornos.map((m) => [m.produto_id, m.quantidade, m.custo_total, m.documento_item_id]).sort(),
    ).toEqual(
      [
        [k.porcao, '2.000', '16.00', idItem(v, 0)],
        [k.cheddar, '4.000', '2.00', molhos[0]!.id],
        [k.barbecue, '4.000', '1.60', molhos[1]!.id],
      ].sort(),
    );
    expect([await saldo(k.porcao), await saldo(k.cheddar), await saldo(k.barbecue)]).toEqual([10, 100, 100]);
  });

  it('livre, sem baixa_estoque e vinculado sem controle não baixam; o vinculado Produzido baixa a ficha do caixa e, sem ela, só entra pela referência; o custo de referência entra no item; o cancelamento estorna a ficha', async () => {
    const porcao = await criarProduto({
      nome: 'PORCAO MISTA B14B',
      tipo: 'servico',
      controlaEstoque: false,
      precoCusto: '3',
    });
    const gelo = await criarProduto({
      nome: 'GELO B14B',
      tipo: 'materia_prima',
      precoVenda: '0',
      precoCusto: '1',
    });
    const sache = await criarProduto({
      nome: 'SACHE SEM CONTROLE B14B',
      tipo: 'materia_prima',
      controlaEstoque: false,
      precoVenda: '0',
      precoCusto: '0,30',
    });
    const maionese = await criarProduto({
      nome: 'MAIONESE B14B',
      tipo: 'materia_prima',
      precoVenda: '0',
      precoCusto: '12',
    });
    const alho = await criarProduto({
      nome: 'ALHO B14B',
      tipo: 'materia_prima',
      controlaEstoque: false,
      precoVenda: '0',
      precoCusto: '20',
    });
    const molhoCasa = await criarProduto({
      nome: 'MOLHO DA CASA B14B',
      tipo: 'produzido',
      usaFichaTecnica: true,
      precoVenda: '4',
      componentes: [{ tipo: 'ficha_tecnica', componenteId: maionese, quantidade: '0,1' }],
    });
    await entrada([
      [gelo, '50', '1'],
      [maionese, '10', '12'],
    ]);
    // O Produzido controla estoque (o padrão do cadastro) e não tem saldo próprio: sem a ficha, só a referência.
    const [{ controla }] = (await consultar<{ controla: boolean }>(
      emp.nomeBanco,
      'select controla_estoque as controla from produtos where id = $1',
      [molhoCasa],
    )) as [{ controla: boolean }];
    expect(controla).toBe(true);
    const [livre, semBaixa, semControle, produzido, produzidoSemFicha] = await grupoComplementos(
      porcao,
      'Molhos',
      [
        { descricao: 'Sem cebola' },
        { produtoId: gelo, baixa: false },
        { produtoId: sache, baixa: true },
        { produtoId: molhoCasa, baixa: true },
        { produtoId: molhoCasa, baixa: true, quantidadeBaixa: '2.000' },
      ],
    );
    const v = venda(p, [{ produto: porcao, quantidade: '1.000', preco: '25.0000' }]);
    const ficha = [
      { produto_id: maionese, variacao_id: null, quantidade: '0.100', origem: 'ficha_tecnica' },
      { produto_id: alho, variacao_id: null, quantidade: '0.010', origem: 'ficha_tecnica' },
    ];
    const linhas = [
      complemento(v, 0, livre!, 'Sem cebola', '1.000'),
      complemento(v, 0, semBaixa!, 'Gelo', '1.000'),
      complemento(v, 0, semControle!, 'Sachê', '1.000'),
      complemento(v, 0, produzido!, 'Molho da casa', '1.000', ficha),
      // O PDV não mandou a ficha (cadastro antigo no caixa): nem VENDA_PDV do Produzido nem BAIXA_INSUMO.
      complemento(v, 0, produzidoSemFicha!, 'Molho da casa duplo', '1.000'),
    ];
    const [r] = await pushOk(p, [eventoV2({ ...v, itens_venda_complementos: linhas })]);
    expect(r, JSON.stringify(r)).toMatchObject({ status: 'aplicado', resultado: { movimentos: 1 } });
    expect(await movimentosResumidos(v.vendas.id)).toEqual([
      [maionese, 'BAIXA_INSUMO', '-0.100', '1.20', linhas[3]!.id],
    ]);
    expect([await saldo(gelo), await saldo(maionese), await saldo(molhoCasa)]).toEqual([50, 9.9, 0]);
    // Porção 3,00 (referência) + sachê 0,30 (referência) + maionese 1,20 + alho 0,20 (0,01 × 20, referência) + o
    // molho sem a ficha 4,00 (2 × o preco_custo 2,00 do Produzido, referência).
    expect((await itensGravados(v.vendas.id)).map((i) => i.custo_unitario)).toEqual(['8.7000']);
    expect((await vendaGravada(v.vendas.id))!.custo_total).toBe('8.70');

    const [c] = await pushOk(p, [evento(p, 'venda.cancelada', cancelamento(v))]);
    expect(c, JSON.stringify(c)).toMatchObject({ status: 'aplicado', resultado: { movimentos: 1 } });
    const estorno = (await movimentosDaVenda(v.vendas.id)).find(
      (m) => m.tipo_movimento === 'ESTORNO_BAIXA_INSUMO',
    );
    expect(estorno).toMatchObject({
      produto_id: maionese,
      quantidade: '0.100',
      documento_item_id: linhas[3]!.id,
    });
    expect(await saldo(maionese)).toBe(10);
  });

  it('a fixture do caixa (F3-B15) venda.finalizada.v2.complementos: o barbecue baixa pelo cadastro, o cheddar pelos insumos que o caixa calculou, o livre e o item cancelado não', async () => {
    const q = await novoPonto();
    const porcao = await criarProduto({ nome: 'PORCAO FRITAS FIXTURE B15', tipo: 'com_complementos' });
    const barbecue = await criarProduto({
      nome: 'MOLHO BARBECUE FIXTURE B15',
      tipo: 'materia_prima',
      precoVenda: '0',
      precoCusto: '18',
    });
    const queijo = await criarProduto({
      nome: 'QUEIJO CHEDDAR FIXTURE B15',
      tipo: 'materia_prima',
      precoVenda: '0',
      precoCusto: '40',
    });
    const cheddar = await criarProduto({
      nome: 'CHEDDAR CREMOSO FIXTURE B15',
      tipo: 'produzido',
      usaFichaTecnica: true,
      precoVenda: '4,50',
      componentes: [{ tipo: 'ficha_tecnica', componenteId: queijo, quantidade: '0,08' }],
    });
    await entrada([
      [porcao, '10', '8'],
      [barbecue, '5', '18'],
      [queijo, '2', '40'],
    ]);
    const [opBarbecue, opRose, opCheddar] = await grupoComplementos(porcao, 'Molhos', [
      { produtoId: barbecue, baixa: true, quantidadeBaixa: '0.050' },
      { descricao: 'Rosé' },
      { produtoId: cheddar, baixa: true },
    ]);
    const vendaId = uuidv7();
    // Ids da fixture que o PDV gera (ContratosEventosTests) → os deste ambiente; as linhas ficam com os ids dela.
    const ids: Record<string, string> = {
      '01a187c8-1a2b-7c3d-8e4f-b4c5d6e7f809': vendaId,
      '01a18752-3782-7bda-ad3c-2d6d1a3d1fa7': loja,
      '01a18752-c8a9-7970-9641-9f828b9d2434': q.caixa,
      '01a18751-a521-7238-b924-56de3eb13b90': q.terminal,
      '01a18755-98a1-7472-96da-1dac72ff5d2a': q.sessao,
      '01a18754-76cb-7b74-b2e7-06298fadc1a6': operador,
      '01a1875e-a2ca-7299-9d65-a441d58842de': dinheiro,
      '01a187c2-6f70-7182-9394-0f1a2b3c4d56': porcao,
      '01a187c1-3c4d-7e5f-8061-7c8d9e0f1a23': opBarbecue!,
      '01a187c1-4d5e-7f60-9172-8d9e0f1a2b34': opRose!,
      '01a187c1-5e6f-7071-8283-9e0f1a2b3c45': opCheddar!,
      '01a187c4-92a3-74b5-86c7-3c4d5e6f7089': queijo,
    };
    const desvio = Date.now() - Date.parse('2026-10-29T17:31:02.114Z');
    const texto = readFileSync(new URL('venda.finalizada.v2.complementos.payload.json', FIXTURES), 'utf8')
      .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, (id) => ids[id] ?? id)
      .replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z/g, (t) =>
        new Date(Date.parse(t) + desvio).toISOString(),
      );
    const payload = JSON.parse(texto) as { vendas: Payload; itens_venda_complementos: Payload[] };
    payload.vendas.numero_caixa = q.numero;
    const [r] = await pushOk(q, [evento(q, 'venda.finalizada', payload, { versao_schema: 2 })]);
    expect(r, JSON.stringify(r)).toMatchObject({
      status: 'aplicado',
      resultado: { venda_id: vendaId, movimentos: 3 },
    });

    const linha = (opcao: string) =>
      payload.itens_venda_complementos.find((c) => c.complemento_id === opcao)!.id;
    const movimentos = (await movimentosDaVenda(vendaId)).map((m) => [
      m.produto_id,
      m.tipo_movimento,
      m.quantidade,
      m.documento_item_id,
    ]);
    expect(movimentos.sort()).toEqual(
      [
        [porcao, 'VENDA_PDV', '-2.000', '01a187c5-a3b4-75c6-97d8-4d5e6f708192'],
        [barbecue, 'VENDA_PDV', '-0.100', linha(opBarbecue!)],
        [queijo, 'BAIXA_INSUMO', '-0.168', linha(opCheddar!)],
      ].sort(),
    );
    expect([await saldo(porcao), await saldo(barbecue), await saldo(queijo), await saldo(cheddar)]).toEqual([
      8, 4.9, 1.832, 0,
    ]);
    const [contagem] = await consultar<{ n: number }>(
      emp.nomeBanco,
      `select count(*)::int as n from itens_venda_complementos c join itens_venda i on i.id = c.item_venda_id where i.venda_id = $1`,
      [vendaId],
    );
    expect(contagem).toEqual({ n: 4 });
  });

  it('o PDV instalado (v1): os complementos gravam como antes, sem baixa nem custo; a v1 continua anunciada com a v2 e a v3', async () => {
    expect(versoesSchemaAceitas()['venda.finalizada']).toEqual([1, 2, 3]);
    const k = await porcaoComMolhos('B14C');
    const v = venda(p, [{ produto: k.porcao, quantidade: '2.000', preco: '30.0000' }]);
    const molhos = [complemento(v, 0, k.opCheddar, 'Cheddar', '1.000')].map(
      ({ componentes_estoque: _, ...linha }) => linha,
    );
    const [r] = await pushOk(p, [evento(p, 'venda.finalizada', { ...v, itens_venda_complementos: molhos })]);
    expect(r, JSON.stringify(r)).toMatchObject({ status: 'aplicado', resultado: { movimentos: 1 } });
    expect(await movimentosResumidos(v.vendas.id)).toEqual([
      [k.porcao, 'VENDA_PDV', '-2.000', '16.00', idItem(v, 0)],
    ]);
    expect([await saldo(k.porcao), await saldo(k.cheddar)]).toEqual([8, 100]);
    expect((await itensGravados(v.vendas.id)).map((i) => i.custo_unitario)).toEqual(['8.0000']);
    expect((await vendaGravada(v.vendas.id))!.custo_total).toBe('16.00');
    const [{ n }] = (await consultar<{ n: string }>(
      emp.nomeBanco,
      'select count(*)::text as n from itens_venda_complementos where item_venda_id = $1 and complemento_id = $2',
      [idItem(v, 0), k.opCheddar],
    )) as [{ n: string }];
    expect(n).toBe('1');
  });

  it('lote_id e promocao_id que a nuvem não conhece: o lote vira nulo (o texto fica), a promoção fica crua com o desconto; os alertas; o conhecido fica; reenvio igual', async () => {
    const prod = await criarProduto({ nome: 'CERV LOTE PROMO B14E' });
    await entrada([[prod, '20', '2']]);
    const [{ id: loteConhecido }] = (await consultar<{ id: string }>(
      emp.nomeBanco,
      "insert into produtos_lotes (produto_id, lote, validade) values ($1, 'L-CONHECIDO', '2027-01-31') returning id",
      [prod],
    )) as [{ id: string }];
    const [{ id: promoConhecida }] = (await consultar<{ id: string }>(
      emp.nomeBanco,
      "insert into promocoes (nome, tipo, parametros) values ('Promo B14E', 'desconto_pct_item', '{}') returning id",
    )) as [{ id: string }];
    const loteDesconhecido = uuidv7();
    const promoDesconhecida = uuidv7();
    const comPromocao = (promocao: string) => ({
      promocao_id: promocao,
      desconto_promocao: '1.00',
      valor_liquido: '9.00',
    });
    const v = venda(p, [
      {
        produto: prod,
        quantidade: '2.000',
        extra: {
          ...comPromocao(promoDesconhecida.toUpperCase()),
          lote_id: loteDesconhecido,
          lote: 'L-DO-CAIXA',
          validade_lote: '2027-02-28',
        },
      },
      {
        produto: prod,
        quantidade: '2.000',
        extra: { ...comPromocao(promoConhecida), lote_id: loteConhecido, lote: 'L-CONHECIDO' },
      },
    ]);
    const ev = evento(p, 'venda.finalizada', v);
    const [r] = await pushOk(p, [ev]);
    expect(r, JSON.stringify(r)).toMatchObject({ status: 'aplicado' });
    expect((r!.resultado!.alertas as string[]).sort()).toEqual([
      'LOTE_DESCONHECIDO',
      'PROMOCAO_DESCONHECIDA',
    ]);
    const itens = await consultar<{
      lote_id: string | null;
      lote: string;
      promocao_id: string;
      desconto: string;
    }>(
      emp.nomeBanco,
      `select lote_id, lote, promocao_id, desconto_promocao::text as desconto
         from itens_venda where venda_id = $1 order by sequencia`,
      [v.vendas.id],
    );
    expect(itens).toEqual([
      { lote_id: null, lote: 'L-DO-CAIXA', promocao_id: promoDesconhecida, desconto: '1.00' },
      { lote_id: loteConhecido, lote: 'L-CONHECIDO', promocao_id: promoConhecida, desconto: '1.00' },
    ]);
    expect(await saldo(prod)).toBe(16);
    const [lote] = await alertasAbertos('LOTE_DESCONHECIDO', `lote_desconhecido:${loteDesconhecido}`);
    expect(lote!.dados).toMatchObject({ lote_id: loteDesconhecido, itens_venda: [idItem(v, 0)] });
    const [promo] = await alertasAbertos(
      'PROMOCAO_DESCONHECIDA',
      `promocao_desconhecida:${promoDesconhecida}`,
    );
    expect(promo!.dados).toMatchObject({ promocao_id: promoDesconhecida, venda_id: v.vendas.id });
    expect(await alertasAbertos('PROMOCAO_DESCONHECIDA', `promocao_desconhecida:${promoConhecida}`)).toEqual(
      [],
    );
    // O reenvio confere com a mesma regra (o lote nulo, a promoção crua): igual, sem divergência nem alerta novo.
    const [de] = await pushOk(p, [evento(p, 'venda.finalizada', v)]);
    expect(de, JSON.stringify(de)).toMatchObject({ status: 'aplicado', resultado: { ja_existia: true } });
  });

  it('forma B do venda.cancelada com lote_id e promocao_id que a nuvem não conhece: grava com o lote nulo (o texto fica) e a promoção crua, abre os dois alertas; reenvio ja_existia sem alerta novo', async () => {
    const prod = await criarProduto({ nome: 'CERV LOTE PROMO B14F' });
    const loteDesconhecido = uuidv7();
    const promoDesconhecida = uuidv7();
    const v = venda(p, [
      {
        produto: prod,
        quantidade: '1.000',
        extra: {
          promocao_id: promoDesconhecida,
          desconto_promocao: '1.00',
          valor_liquido: '4.00',
          lote_id: loteDesconhecido.toUpperCase(),
          lote: 'L-CANCELADA',
          validade_lote: '2027-03-31',
        },
      },
    ]);
    const b = {
      ...v,
      vendas: {
        ...v.vendas,
        status: 'cancelada',
        finalizada_em: null,
        cancelada_em: agora(),
        cancelada_por_id: operador,
        motivo_cancelamento: 'Cliente desistiu antes de pagar',
        cancelamento_origem: 'pdv',
      },
      pagamentos_venda: [],
    };
    const [r] = await pushOk(p, [evento(p, 'venda.cancelada', b)]);
    expect(r, JSON.stringify(r)).toMatchObject({ status: 'aplicado', resultado: { em_andamento: true } });
    expect((r!.resultado!.alertas as string[]).sort()).toEqual([
      'LOTE_DESCONHECIDO',
      'PROMOCAO_DESCONHECIDA',
    ]);
    expect(
      await consultar(
        emp.nomeBanco,
        'select lote_id, lote, promocao_id from itens_venda where venda_id = $1',
        [v.vendas.id],
      ),
    ).toEqual([{ lote_id: null, lote: 'L-CANCELADA', promocao_id: promoDesconhecida }]);
    // Sem estoque (SYNC 9.9 B): o alerta do lote não fala da baixa.
    expect(await movimentosDaVenda(v.vendas.id)).toEqual([]);
    const [lote] = await alertasAbertos('LOTE_DESCONHECIDO', `lote_desconhecido:${loteDesconhecido}`);
    expect(lote!.dados).toMatchObject({
      lote_id: loteDesconhecido,
      venda_id: v.vendas.id,
      itens_venda: [idItem(v, 0)],
    });
    const [{ mensagem }] = (await consultar<{ mensagem: string }>(
      emp.nomeBanco,
      'select mensagem from alertas where id = $1',
      [lote!.id],
    )) as [{ mensagem: string }];
    expect(mensagem).toContain('cancelou em andamento');
    expect(mensagem).not.toContain('baixa');
    const [promo] = await alertasAbertos(
      'PROMOCAO_DESCONHECIDA',
      `promocao_desconhecida:${promoDesconhecida}`,
    );
    expect(promo!.dados).toMatchObject({ promocao_id: promoDesconhecida, venda_id: v.vendas.id });
    // O reenvio confere com a mesma regra e não alerta de novo.
    const [de] = await pushOk(p, [evento(p, 'venda.cancelada', b)]);
    expect(de, JSON.stringify(de)).toMatchObject({ status: 'aplicado', resultado: { ja_existia: true } });
    expect(de!.resultado).not.toHaveProperty('alertas');
  });

  it('v2: o complemento com o id de um item da venda é recusado (PAYLOAD_INVALIDO), sem estoque', async () => {
    const k = await porcaoComMolhos('B14D');
    const v = venda(p, [{ produto: k.porcao, quantidade: '1.000', preco: '30.0000' }]);
    const molho = { ...complemento(v, 0, k.opCheddar, 'Cheddar', '1.000'), id: idItem(v, 0) };
    const [r] = await pushOk(p, [eventoV2({ ...v, itens_venda_complementos: [molho] })]);
    expect(r, JSON.stringify(r)).toMatchObject({ status: 'rejeitado', erro: { codigo: 'PAYLOAD_INVALIDO' } });
    expect(await movimentosDaVenda(v.vendas.id)).toEqual([]);
    expect(await saldo(k.cheddar)).toBe(100);
  });
});

describe('preço digitado, alterado e acréscimo no total do caixa (F3-B16; PDV 10.4, 10.5, 12.2)', () => {
  it('v1 com o preço alterado (manual, tabela mantida), a liberação alterar_preco e o acréscimo rateado: aplica sem alerta e grava como veio', async () => {
    const p = await novoPonto();
    const gelo = await criarProduto({ nome: 'GELO F3B16', precoVenda: '12,90' });
    const generico = await criarProduto({
      nome: 'DIVERSOS F3B16',
      precoVenda: '1',
      generico: true,
      controlaEstoque: false,
    });
    await entrada([[gelo, '10', '5']]);
    const v = venda(
      p,
      [
        {
          produto: gelo,
          quantidade: '1.000',
          preco: '10.0000',
          extra: {
            preco_tabela: '12.9000',
            origem_preco: 'manual',
            acrescimo_rateado: '0.67',
            valor_liquido: '10.67',
            autorizado_por_id: operador,
          },
        },
        {
          produto: generico,
          quantidade: '1.000',
          preco: '5.0000',
          extra: {
            descricao: 'BOIA INFLÁVEL',
            origem_preco: 'manual',
            acrescimo_rateado: '0.33',
            valor_liquido: '5.33',
          },
        },
      ],
      { extra: { acrescimo_total: '1.00' } },
    );
    const lib = {
      acao: 'alterar_preco',
      item_venda_id: idItem(v, 0),
      valor_pct: '22.4806',
      autorizado_por_id: operador,
      motivo: 'Embalagem amassada',
      ocorrido_em: agora(),
    };
    const [r] = await pushOk(p, [evento(p, 'venda.finalizada', { ...v, liberacoes: [lib] })]);
    expect(r, JSON.stringify(r)).toMatchObject({ status: 'aplicado' });
    expect((r as { resultado?: { alertas?: unknown } }).resultado?.alertas).toBeUndefined();
    expect(
      await consultar(
        emp.nomeBanco,
        `select descricao, origem_preco, preco_tabela::text, preco_unitario::text, acrescimo_rateado::text, valor_liquido::text
           from itens_venda where venda_id = $1 order by sequencia`,
        [v.vendas.id],
      ),
    ).toEqual([
      {
        descricao: 'ITEM DE TESTE',
        origem_preco: 'manual',
        preco_tabela: '12.9000',
        preco_unitario: '10.0000',
        acrescimo_rateado: '0.67',
        valor_liquido: '10.67',
      },
      {
        descricao: 'BOIA INFLÁVEL',
        origem_preco: 'manual',
        preco_tabela: '5.0000',
        preco_unitario: '5.0000',
        acrescimo_rateado: '0.33',
        valor_liquido: '5.33',
      },
    ]);
    const [cab] = await consultar<{ acrescimo_total: string; total: string }>(
      emp.nomeBanco,
      'select acrescimo_total::text, total::text from vendas where id = $1',
      [v.vendas.id],
    );
    expect(cab).toEqual({ acrescimo_total: '1.00', total: '16.00' });
    const [auditoria] = await consultar<{ depois: { liberacoes: Array<{ acao: string }> } }>(
      emp.nomeBanco,
      "select depois from auditoria where entidade = 'vendas' and acao = 'criar' and registro_id = $1",
      [v.vendas.id],
    );
    expect(auditoria!.depois.liberacoes.map((l) => l.acao)).toEqual(['alterar_preco']);
    expect(await saldo(gelo)).toBe(9);
  });
});

describe('tipo de preço F8 do caixa (F3-B17; PDV 11.2)', () => {
  it('v1 com tipo_preco atacado, as linhas no atacado sem o mínimo e a liberação tipo_preco: aplica sem alerta e grava como veio', async () => {
    const p = await novoPonto();
    const lata = await criarProduto({ nome: 'LATA F3B17', precoVenda: '3,49' });
    await entrada([[lata, '10', '2']]);
    const v = venda(
      p,
      [
        {
          produto: lata,
          quantidade: '3.000',
          preco: '3.1900',
          // Como o caixa da R3 manda a linha do F8: o preço veio do tipo da venda, sem a quantidade de referência.
          extra: { preco_tabela: '3.1900', origem_preco: 'atacado', quantidade_referencia_preco: null },
        },
      ],
      { extra: { tipo_preco: 'atacado' } },
    );
    const lib = {
      acao: 'tipo_preco',
      item_venda_id: null,
      valor_pct: null,
      autorizado_por_id: operador,
      motivo: 'Bar do bairro',
      ocorrido_em: agora(),
    };
    const [r] = await pushOk(p, [evento(p, 'venda.finalizada', { ...v, liberacoes: [lib] })]);
    expect(r, JSON.stringify(r)).toMatchObject({ status: 'aplicado' });
    expect((r as { resultado?: { alertas?: unknown } }).resultado?.alertas).toBeUndefined();
    const [cab] = await consultar<{ tipo_preco: string; total: string }>(
      emp.nomeBanco,
      'select tipo_preco, total::text from vendas where id = $1',
      [v.vendas.id],
    );
    expect(cab).toEqual({ tipo_preco: 'atacado', total: '9.57' });
    expect(
      await consultar(
        emp.nomeBanco,
        'select origem_preco, preco_unitario::text, quantidade_referencia_preco::text from itens_venda where venda_id = $1',
        [v.vendas.id],
      ),
    ).toEqual([{ origem_preco: 'atacado', preco_unitario: '3.1900', quantidade_referencia_preco: null }]);
    const [auditoria] = await consultar<{ depois: { liberacoes: Array<{ acao: string }> } }>(
      emp.nomeBanco,
      "select depois from auditoria where entidade = 'vendas' and acao = 'criar' and registro_id = $1",
      [v.vendas.id],
    );
    expect(auditoria!.depois.liberacoes.map((l) => l.acao)).toEqual(['tipo_preco']);
    expect(await saldo(lata)).toBe(7);
  });
});

describe('preço gelada e parcelado do caixa (F3-B18; PDV 11.2, 11.4)', () => {
  it('a fixture do caixa venda.finalizada.gelada_parcelado: o gelado dentro do preço e o parcelado passam no conferirSomasVenda e gravam como vieram', async () => {
    const q = await novoPonto();
    const lata = await criarProduto({ nome: 'LATA GELADA F3B18', precoVenda: '3,49' });
    const agua = await criarProduto({ nome: 'AGUA F3B18', precoVenda: '2,50' });
    await entrada([
      [lata, '10', '2'],
      [agua, '10', '1'],
    ]);
    const credito =
      (
        await consultar<{ id: string }>(
          emp.nomeBanco,
          "select id from formas_pagamento where tipo_forma = 'cartao_credito' and excluido_em is null order by ordem limit 1",
        )
      )[0]?.id ?? dinheiro;
    const vendaId = uuidv7();
    // Ids da fixture que o PDV gera (ContratosEventosTests) → os deste ambiente; as linhas ficam com os ids dela.
    const ids: Record<string, string> = {
      '01a187d3-7081-7293-84a5-1a2b3c4d5e67': vendaId,
      '01a18752-3782-7bda-ad3c-2d6d1a3d1fa7': loja,
      '01a18752-c8a9-7970-9641-9f828b9d2434': q.caixa,
      '01a18751-a521-7238-b924-56de3eb13b90': q.terminal,
      '01a18755-98a1-7472-96da-1dac72ff5d2a': q.sessao,
      '01a18754-76cb-7b74-b2e7-06298fadc1a6': operador,
      '01a1875f-c261-7aef-afc8-9849b3aa7efe': credito,
      '01a187d0-1a2b-7c3d-8e4f-5a6b7c8d9e01': lata,
      '01a187d0-2b3c-7d4e-9f50-6b7c8d9e0f12': agua,
    };
    const desvio = Date.now() - Date.parse('2026-10-29T17:31:02.114Z');
    const texto = readFileSync(new URL('venda.finalizada.gelada_parcelado.payload.json', FIXTURES), 'utf8')
      .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, (id) => ids[id] ?? id)
      .replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z/g, (t) =>
        new Date(Date.parse(t) + desvio).toISOString(),
      );
    const payload = JSON.parse(texto) as { vendas: Payload };
    payload.vendas.numero_caixa = q.numero;
    const ev = evento(q, 'venda.finalizada', payload);
    const [r] = await pushOk(q, [ev]);
    expect(r, JSON.stringify(r)).toMatchObject({
      status: 'aplicado',
      resultado: { venda_id: vendaId, movimentos: 3 },
    });
    expect((r as { resultado?: { alertas?: unknown } }).resultado?.alertas).toBeUndefined();

    const [cab] = await consultar<{ tipo_preco: string; total: string; subtotal_bruto: string }>(
      emp.nomeBanco,
      'select tipo_preco, total::text, subtotal_bruto::text from vendas where id = $1',
      [vendaId],
    );
    expect(cab).toEqual({ tipo_preco: 'parcelado', total: '15.57', subtotal_bruto: '15.57' });
    expect(
      await consultar(
        emp.nomeBanco,
        `select origem_preco, preco_tabela::text, preco_unitario::text, valor_bruto::text
           from itens_venda where venda_id = $1 order by sequencia`,
        [vendaId],
      ),
    ).toEqual([
      // A lata gelada: o parcelado 3,69 + a gelada 1,00 dentro do preço (a nuvem não guarda a marca).
      { origem_preco: 'parcelado', preco_tabela: '4.6900', preco_unitario: '4.6900', valor_bruto: '9.38' },
      { origem_preco: 'parcelado', preco_tabela: '3.6900', preco_unitario: '3.6900', valor_bruto: '3.69' },
      { origem_preco: 'varejo', preco_tabela: '2.5000', preco_unitario: '2.5000', valor_bruto: '2.50' },
    ]);
    expect(
      await consultar(
        emp.nomeBanco,
        'select parcelas, valor::text from pagamentos_venda where venda_id = $1',
        [vendaId],
      ),
    ).toEqual([{ parcelas: 3, valor: '15.57' }]);
    expect([await saldo(lata), await saldo(agua)]).toEqual([7, 9]);

    // O caixa gerou o evento de novo (outro `evento_id`): mesmo conteúdo, `ja_existia`, sem movimento novo.
    const [deNovo] = await pushOk(q, [evento(q, 'venda.finalizada', payload)]);
    expect(deNovo).toMatchObject({ status: 'aplicado', resultado: { ja_existia: true } });
    expect([await saldo(lata), await saldo(agua)]).toEqual([7, 9]);
  });
});

describe('etiqueta de balança e peso digitado do caixa (F3-B21; PDV 10.6, 10.7, 10.10)', () => {
  it('a fixture do caixa venda.finalizada.balanca: o valor da etiqueta (sem refazer pela quantidade), o produto UN em KG e o peso digitado passam no conferirSomasVenda e gravam como vieram; a liberação peso_manual gravada', async () => {
    const q = await novoPonto();
    const queijo = await criarProduto({ nome: 'QUEIJO COALHO KG F3B21', precoVenda: '39,90' });
    const un = await criarProduto({ nome: 'PRODUTO UN DA BALANCA F3B21', precoVenda: '10' });
    await entrada([
      [queijo, '10', '20'],
      [un, '20', '5'],
    ]);
    const vendaId = uuidv7();
    // Ids da fixture que o PDV gera (ContratosEventosTests) → os deste ambiente; as linhas ficam com os ids dela.
    const ids: Record<string, string> = {
      '01a187f5-6666-7666-8666-666666666666': vendaId,
      '01a18752-3782-7bda-ad3c-2d6d1a3d1fa7': loja,
      '01a18752-c8a9-7970-9641-9f828b9d2434': q.caixa,
      '01a18751-a521-7238-b924-56de3eb13b90': q.terminal,
      '01a18755-98a1-7472-96da-1dac72ff5d2a': q.sessao,
      '01a18754-76cb-7b74-b2e7-06298fadc1a6': operador,
      '01a18755-09d1-76b6-8b81-48f6b38a088c': operador,
      '01a1875e-a2ca-7299-9d65-a441d58842de': dinheiro,
      '01a187f0-1a2b-7c3d-8e4f-5a6b7c8d9e01': queijo,
      '01a187f0-2b3c-7d4e-8f5a-6b7c8d9e0f02': un,
    };
    const desvio = Date.now() - Date.parse('2026-10-29T17:31:02.114Z');
    const texto = readFileSync(new URL('venda.finalizada.balanca.payload.json', FIXTURES), 'utf8')
      .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, (id) => ids[id] ?? id)
      .replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z/g, (t) =>
        new Date(Date.parse(t) + desvio).toISOString(),
      );
    const payload = JSON.parse(texto) as { vendas: Payload; itens_venda: Array<{ id: string }> };
    payload.vendas.numero_caixa = q.numero;
    const [r] = await pushOk(q, [evento(q, 'venda.finalizada', payload)]);
    expect(r, JSON.stringify(r)).toMatchObject({
      status: 'aplicado',
      resultado: { venda_id: vendaId, movimentos: 3 },
    });
    expect((r as { resultado?: { alertas?: unknown } }).resultado?.alertas).toBeUndefined();
    expect(
      await consultar(
        emp.nomeBanco,
        `select origem_entrada, origem_preco, peso_digitado, unidade, quantidade::text, preco_unitario::text,
                valor_bruto::text, codigo_lido
           from itens_venda where venda_id = $1 order by sequencia`,
        [vendaId],
      ),
    ).toEqual([
      // Tipo Valor: o valor impresso (arred2(0,398 × 39,90) daria 15,88).
      {
        origem_entrada: 'etiqueta',
        origem_preco: 'balanca',
        peso_digitado: false,
        unidade: 'KG',
        quantidade: '0.398',
        preco_unitario: '39.9000',
        valor_bruto: '15.90',
        codigo_lido: '2001230015909',
      },
      {
        origem_entrada: 'etiqueta',
        origem_preco: 'varejo',
        peso_digitado: false,
        unidade: 'KG',
        quantidade: '12.345',
        preco_unitario: '10.0000',
        valor_bruto: '123.45',
        codigo_lido: '2004560123450',
      },
      {
        origem_entrada: 'teclado',
        origem_preco: 'varejo',
        peso_digitado: true,
        unidade: 'KG',
        quantidade: '0.750',
        preco_unitario: '39.9000',
        valor_bruto: '29.93',
        codigo_lido: '0150',
      },
    ]);
    // A baixa é a quantidade do item (a nuvem não converte a unidade do item da etiqueta).
    expect([await saldo(queijo), await saldo(un)]).toEqual([8.852, 7.655]);
    const [auditoria] = await consultar<{
      depois: { liberacoes: Array<{ acao: string; item_venda_id: string }> };
    }>(
      emp.nomeBanco,
      "select depois from auditoria where entidade = 'vendas' and acao = 'criar' and registro_id = $1",
      [vendaId],
    );
    expect(auditoria!.depois.liberacoes.map((l) => [l.acao, l.item_venda_id])).toEqual([
      ['peso_manual', payload.itens_venda[2]!.id],
    ]);

    // O reenvio do mesmo conteúdo: `ja_existia`, sem movimento novo.
    const [deNovo] = await pushOk(q, [evento(q, 'venda.finalizada', payload)]);
    expect(deNovo).toMatchObject({ status: 'aplicado', resultado: { ja_existia: true } });
    expect([await saldo(queijo), await saldo(un)]).toEqual([8.852, 7.655]);

    // Uma venda cujo único item de peso digitado foi cancelado no caixa: o filtro conta só o item vivo.
    const cancelado = venda(q, [
      { produto: queijo, quantidade: '1.000', preco: '39.9000', extra: { unidade: 'KG' } },
      {
        produto: queijo,
        quantidade: '0.500',
        preco: '39.9000',
        extra: { unidade: 'KG', peso_digitado: true, cancelado: true, cancelado_em: agora() },
      },
    ]);
    const [comCancelado] = await pushOk(q, [evento(q, 'venda.finalizada', cancelado)]);
    expect(comCancelado, JSON.stringify(comCancelado)).toMatchObject({ status: 'aplicado' });
    expect(
      await consultar(
        emp.nomeBanco,
        'select peso_digitado, cancelado from itens_venda where venda_id = $1 order by sequencia',
        [cancelado.vendas.id],
      ),
    ).toEqual([
      { peso_digitado: false, cancelado: false },
      { peso_digitado: true, cancelado: true },
    ]);

    // ERP (15.4): o filtro "Peso digitado" acha só esta venda, e o detalhe marca o item e a origem da etiqueta.
    const lista = await amb.http().get('/api/vendas').query({ pesoDigitado: 'true' }).set(bearer());
    expect(lista.status, JSON.stringify(lista.body)).toBe(200);
    expect(lista.body.itens.map((v: { id: string }) => v.id)).toEqual([vendaId]);
    // Sem o filtro (o padrão "false"), a venda aparece como as outras.
    const semFiltro = await amb.http().get('/api/vendas').query({ pesoDigitado: 'false' }).set(bearer());
    expect(semFiltro.body.itens.map((v: { id: string }) => v.id)).toEqual(
      expect.arrayContaining([vendaId, cancelado.vendas.id]),
    );
    const detalhe = await amb.http().get(`/api/vendas/${vendaId}`).set(bearer());
    expect(
      detalhe.body.itens.map((i: { origemEntrada: string; pesoDigitado: boolean }) => [
        i.origemEntrada,
        i.pesoDigitado,
      ]),
    ).toEqual([
      ['etiqueta', false],
      ['etiqueta', false],
      ['teclado', true],
    ]);
  });
});

describe('lote do caixa na nuvem (F3-B20; PDV 10.8, 10.10; MD 3.6.9; D76)', () => {
  let p: Ponto;
  let estoqueOutraLoja: string;
  beforeAll(async () => {
    p = await novoPonto();
    const outra = await criarLoja(emp.nomeBanco, 5, 'Loja 5 - Lotes');
    [{ estoque_id: estoqueOutraLoja }] = (await consultar<{ estoque_id: string }>(
      emp.nomeBanco,
      'select estoque_id from lojas where id = $1',
      [outra],
    )) as [{ estoque_id: string }];
  });

  /** Um lote do produto (o cadastro do ERP 8.2.12, direto no banco); `estoque` nulo = sem estoque. */
  async function lote(
    produto: string,
    codigo: string,
    validade: string | null,
    estoque: string | null = null,
  ) {
    const [{ id }] = (await consultar<{ id: string }>(
      emp.nomeBanco,
      'insert into produtos_lotes (produto_id, lote, validade, estoque_id) values ($1, $2, $3, $4) returning id',
      [produto, codigo, validade, estoque],
    )) as [{ id: string }];
    return id;
  }

  /** Saldo por lote no estoque da loja, por um acerto de Entrada efetivado (F2-B6). */
  async function entradaLotes(produto: string, lotes: Array<[loteId: string, quantidade: string]>) {
    const a = await amb
      .http()
      .post('/api/acertos')
      .set(bearer())
      .send({
        estoqueId: estoqueLoja,
        tipoAjuste: 'entrada',
        dataContagem: horasAtras(3),
        motivo: 'Saldo inicial por lote',
        itens: lotes.map(([loteId, quantidade]) => ({
          produtoId: produto,
          loteId,
          quantidade,
          custoUnitario: '2',
        })),
      });
    expect(a.status, JSON.stringify(a.body)).toBe(201);
    await efetivar(a.body.id as string);
  }

  const saldosLote = async (produto: string) =>
    Object.fromEntries(
      (
        await consultar<{ lote_id: string; quantidade: string }>(
          emp.nomeBanco,
          `select lote_id, quantidade::text from saldos_lote
            where estoque_id = $1 and produto_id = $2 and tipo_estoque_id = $3`,
          [estoqueLoja, produto, tipoPadrao],
        )
      ).map((l) => [l.lote_id, Number(l.quantidade)]),
    );

  /** Os movimentos da venda por item: [item, tipo, quantidade, lote]. */
  const lotesDosMovimentos = async (vendaId: string) =>
    (
      await consultar<{
        documento_item_id: string;
        tipo_movimento: string;
        quantidade: string;
        lote_id: string | null;
      }>(
        emp.nomeBanco,
        `select documento_item_id, tipo_movimento, quantidade::text, lote_id from movimentos_estoque
          where documento_tipo = 'venda' and documento_id = $1`,
        [vendaId],
      )
    )
      .map((m) => [m.documento_item_id, m.tipo_movimento, m.quantidade, m.lote_id] as const)
      .sort((a, b) => `${a[0]}${a[1]}${a[3]}`.localeCompare(`${b[0]}${b[1]}${b[3]}`));

  /** Forma A do cancelamento pelo caixa (SYNC 9.9 A), como a do F3-B14. */
  const cancelamento = (v: Venda) => {
    const em = agora();
    return {
      vendas: {
        id: v.vendas.id,
        status: 'cancelada',
        cancelada_em: em,
        cancelada_por_id: operador,
        cancelamento_autorizado_por_id: operador,
        motivo_cancelamento: 'Cliente desistiu do iogurte depois de pagar',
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
          ocorrido_em: em,
          autorizado_por_id: operador,
          troca_id: null,
        },
      ],
      transacoes_tef: [],
    };
  };

  it('o lote_id informado baixa esse lote e o cancelamento devolve a ele; o texto sem id acha o lote do estoque; o de outro estoque, o não achado e o lote_id de outro estoque ou produto caem no FEFO e o id vira nulo no item; reenvio igual', async () => {
    const prod = await criarProduto({ nome: 'IOGURTE NATURAL 170G B20A' });
    const outroProduto = await criarProduto({ nome: 'REQUEIJAO 200G B20A' });
    const la = await lote(prod, 'L-A', '2026-11-25');
    const lb = await lote(prod, 'L-B', '2026-12-05');
    const lc = await lote(prod, 'L-C', '2026-12-20', estoqueLoja);
    const le = await lote(prod, 'L-E', '2026-12-01', estoqueOutraLoja);
    const lo = await lote(outroProduto, 'L-O', '2026-12-03');
    await entradaLotes(prod, [
      [la, '5'],
      [lb, '5'],
      [lc, '3'],
    ]);
    const comLote = (loteId: string | null, texto: string, validade: string | null = null) => ({
      lote_id: loteId,
      lote: texto,
      validade_lote: validade,
    });
    const v = venda(p, [
      { produto: prod, quantidade: '2.000', extra: comLote(lb, 'L-B', '2026-12-05') },
      { produto: prod, quantidade: '1.000', extra: comLote(null, 'l-c ') },
      { produto: prod, quantidade: '1.000', extra: comLote(null, 'L-E') },
      { produto: prod, quantidade: '1.000', extra: comLote(null, 'X99') },
      { produto: prod, quantidade: '1.000', extra: comLote(le.toUpperCase(), 'L-E', '2026-12-01') },
      { produto: prod, quantidade: '1.000', extra: comLote(lo, 'L-O', '2026-12-03') },
    ]);
    const ev = evento(p, 'venda.finalizada', v);
    const [r] = await pushOk(p, [ev]);
    expect(r, JSON.stringify(r)).toMatchObject({ status: 'aplicado' });
    expect((r!.resultado as { alertas?: string[] }).alertas ?? []).not.toContain('LOTE_DESCONHECIDO');
    // L-B: o informado; L-C: o texto achou o lote do estoque da loja; o resto (o L-E só do estoque de outra loja, o
    // X99, o lote_id do L-E e o do lote de outro produto) caiu no FEFO, que consome o L-A (vence primeiro e tem saldo).
    expect(await lotesDosMovimentos(v.vendas.id)).toEqual(
      [
        [idItem(v, 0), 'VENDA_PDV', '-2.000', lb],
        [idItem(v, 1), 'VENDA_PDV', '-1.000', lc],
        [idItem(v, 2), 'VENDA_PDV', '-1.000', la],
        [idItem(v, 3), 'VENDA_PDV', '-1.000', la],
        [idItem(v, 4), 'VENDA_PDV', '-1.000', la],
        [idItem(v, 5), 'VENDA_PDV', '-1.000', la],
      ].sort((a, b) => `${a[0]}${a[1]}${a[3]}`.localeCompare(`${b[0]}${b[1]}${b[3]}`)),
    );
    expect(await saldosLote(prod)).toEqual({ [la]: 1, [lb]: 3, [lc]: 2 });
    expect(await saldo(prod)).toBe(6);
    // O lote achado pelo texto não vai ao item (depende do cadastro de hoje; o reenvio confere); o lote_id de outro
    // estoque ou de outro produto vira nulo no item, como o desconhecido do F3-B14 (D126), com o texto e a validade.
    expect(
      await consultar(
        emp.nomeBanco,
        'select lote_id, lote, validade_lote::text from itens_venda where venda_id = $1 order by sequencia',
        [v.vendas.id],
      ),
    ).toEqual([
      { lote_id: lb, lote: 'L-B', validade_lote: '2026-12-05' },
      { lote_id: null, lote: 'l-c ', validade_lote: null },
      { lote_id: null, lote: 'L-E', validade_lote: null },
      { lote_id: null, lote: 'X99', validade_lote: null },
      { lote_id: null, lote: 'L-E', validade_lote: '2026-12-01' },
      { lote_id: null, lote: 'L-O', validade_lote: '2026-12-03' },
    ]);

    // O mesmo evento e a mesma venda num evento novo (com os lote_id que a nuvem anulou): nada muda.
    const [mesmo] = await pushOk(p, [ev]);
    expect(mesmo, JSON.stringify(mesmo)).toMatchObject({ status: 'duplicado' });
    const [outro] = await pushOk(p, [evento(p, 'venda.finalizada', v)]);
    expect(outro, JSON.stringify(outro)).toMatchObject({
      status: 'aplicado',
      resultado: { ja_existia: true },
    });
    expect(await saldosLote(prod)).toEqual({ [la]: 1, [lb]: 3, [lc]: 2 });

    // O cancelamento devolve cada movimento ao lote dele.
    const [c] = await pushOk(p, [evento(p, 'venda.cancelada', cancelamento(v))]);
    expect(c, JSON.stringify(c)).toMatchObject({ status: 'aplicado' });
    const estornos = (await lotesDosMovimentos(v.vendas.id)).filter((m) => m[1] === 'CANC_VENDA_PDV');
    expect(estornos.map((m) => [m[0], m[2], m[3]])).toEqual(
      [
        [idItem(v, 0), '2.000', lb],
        [idItem(v, 1), '1.000', lc],
        [idItem(v, 2), '1.000', la],
        [idItem(v, 3), '1.000', la],
        [idItem(v, 4), '1.000', la],
        [idItem(v, 5), '1.000', la],
      ].sort((a, b) => `${a[0]}CANC_VENDA_PDV${a[2]}`.localeCompare(`${b[0]}CANC_VENDA_PDV${b[2]}`)),
    );
    expect(await saldosLote(prod)).toEqual({ [la]: 5, [lb]: 5, [lc]: 3 });
    expect(await saldo(prod)).toBe(13);

    // O reenvio só aceita no item o lote_id que o caixa mandou ou o nulo da nuvem: outro lote_id é outro conteúdo.
    const trocado = structuredClone(v);
    Object.assign(trocado.itens_venda[0]!, { lote_id: la });
    const [div] = await pushOk(p, [evento(p, 'venda.finalizada', trocado)]);
    expect(div).toMatchObject({ status: 'rejeitado', erro: { codigo: 'AGREGADO_DIVERGENTE' } });
  });

  it('a fixture do caixa venda.finalizada.lote: o lote da lista e o vencido liberado baixam deles, o digitado não achado cai no FEFO; a liberação lote_vencido gravada', async () => {
    const q = await novoPonto();
    const iogurte = await criarProduto({ nome: 'IOGURTE NATURAL 170G B20F' });
    const lb = await lote(iogurte, 'L-B', '2026-12-05');
    const la = await lote(iogurte, 'L-A', '2026-10-20');
    await entradaLotes(iogurte, [
      [lb, '5'],
      [la, '3'],
    ]);
    const vendaId = uuidv7();
    // Ids da fixture que o PDV gera (ContratosEventosTests) → os deste ambiente; as linhas ficam com os ids dela.
    const ids: Record<string, string> = {
      '01a187e5-6666-7666-8666-666666666666': vendaId,
      '01a18752-3782-7bda-ad3c-2d6d1a3d1fa7': loja,
      '01a18752-c8a9-7970-9641-9f828b9d2434': q.caixa,
      '01a18751-a521-7238-b924-56de3eb13b90': q.terminal,
      '01a18755-98a1-7472-96da-1dac72ff5d2a': q.sessao,
      '01a18754-76cb-7b74-b2e7-06298fadc1a6': operador,
      '01a18755-09d1-76b6-8b81-48f6b38a088c': operador,
      '01a1875e-a2ca-7299-9d65-a441d58842de': dinheiro,
      '01a187e0-1a2b-7c3d-8e4f-5a6b7c8d9e01': iogurte,
      '01a187e1-0b0b-7b0b-8b0b-0b0b0b0b0b0b': lb,
      '01a187e1-0a0a-7a0a-8a0a-0a0a0a0a0a0a': la,
    };
    const desvio = Date.now() - Date.parse('2026-10-29T17:31:02.114Z');
    const texto = readFileSync(new URL('venda.finalizada.lote.payload.json', FIXTURES), 'utf8')
      .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, (id) => ids[id] ?? id)
      .replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z/g, (t) =>
        new Date(Date.parse(t) + desvio).toISOString(),
      );
    const payload = JSON.parse(texto) as { vendas: Payload; itens_venda: Array<{ id: string }> };
    payload.vendas.numero_caixa = q.numero;
    const [r] = await pushOk(q, [evento(q, 'venda.finalizada', payload)]);
    expect(r, JSON.stringify(r)).toMatchObject({ status: 'aplicado', resultado: { venda_id: vendaId } });
    expect((r as { resultado?: { alertas?: unknown } }).resultado?.alertas).toBeUndefined();
    const [itemLb, itemLa, itemX99] = payload.itens_venda.map((i) => i.id);
    expect((await lotesDosMovimentos(vendaId)).map((m) => [m[0], m[2], m[3]])).toEqual(
      [
        [itemLb, '-2.000', lb],
        [itemLa, '-1.000', la],
        [itemX99, '-1.000', la],
      ].sort((a, b) => `${a[0]}VENDA_PDV${a[2]}`.localeCompare(`${b[0]}VENDA_PDV${b[2]}`)),
    );
    expect(await saldosLote(iogurte)).toEqual({ [la]: 1, [lb]: 3 });
    expect(
      await consultar(
        emp.nomeBanco,
        'select lote_id, lote, validade_lote::text from itens_venda where venda_id = $1 order by sequencia',
        [vendaId],
      ),
    ).toEqual([
      { lote_id: lb, lote: 'L-B', validade_lote: '2026-12-05' },
      { lote_id: la, lote: 'L-A', validade_lote: '2026-10-20' },
      { lote_id: null, lote: 'X99', validade_lote: null },
    ]);
    const [auditoria] = await consultar<{
      depois: { liberacoes: Array<{ acao: string; item_venda_id: string }> };
    }>(
      emp.nomeBanco,
      "select depois from auditoria where entidade = 'vendas' and acao = 'criar' and registro_id = $1",
      [vendaId],
    );
    expect(auditoria!.depois.liberacoes.map((l) => [l.acao, l.item_venda_id])).toEqual([
      ['lote_vencido', itemLa],
    ]);
  });

  it('lotes que só diferem nas maiúsculas (regras 11 e 15): o texto exato, sem ele o primeiro em FEFO, e o do estoque antes do sem estoque; v1 e v2 iguais; o excluído não é achado', async () => {
    const prod = await criarProduto({ nome: 'IOGURTE NATURAL 170G B20B' });
    const minusculo = await lote(prod, 'lote7', '2026-12-10');
    const maiusculo = await lote(prod, 'LOTE7', '2026-12-08');
    const excluido = await lote(prod, 'lote8', '2026-11-01');
    await consultar(emp.nomeBanco, 'update produtos_lotes set excluido_em = now() where id = $1', [excluido]);
    await entradaLotes(prod, [
      [minusculo, '5'],
      [maiusculo, '5'],
    ]);
    const v = venda(p, [
      { produto: prod, quantidade: '1.000', extra: { lote: 'Lote7' } },
      { produto: prod, quantidade: '2.000', extra: { lote: ' lote7' } },
      { produto: prod, quantidade: '1.000', extra: { lote: 'LOTE8' } },
    ]);
    const [r] = await pushOk(p, [evento(p, 'venda.finalizada', v, { versao_schema: 2 })]);
    expect(r, JSON.stringify(r)).toMatchObject({ status: 'aplicado' });
    // "Lote7": nenhum exato, o LOTE7 (vence antes); " lote7": o exato; "LOTE8" (só o excluído): FEFO, o LOTE7.
    expect((await lotesDosMovimentos(v.vendas.id)).map((m) => [m[0], m[3]])).toEqual(
      [
        [idItem(v, 0), maiusculo],
        [idItem(v, 1), minusculo],
        [idItem(v, 2), maiusculo],
      ].sort((a, b) => `${a[0]}VENDA_PDV${a[1]}`.localeCompare(`${b[0]}VENDA_PDV${b[1]}`)),
    );
    expect(await saldosLote(prod)).toEqual({ [minusculo]: 3, [maiusculo]: 3 });

    // Com o "lote7" no estoque da loja: o "Lote7" (sem exato) escolhe o do estoque, na v1 também.
    const prod2 = await criarProduto({ nome: 'IOGURTE NATURAL 170G B20C' });
    const daLoja = await lote(prod2, 'lote7', '2026-12-10', estoqueLoja);
    const semEstoque = await lote(prod2, 'LOTE7', '2026-12-08');
    await entradaLotes(prod2, [
      [daLoja, '2'],
      [semEstoque, '2'],
    ]);
    const v2 = venda(p, [{ produto: prod2, quantidade: '1.000', extra: { lote: 'Lote7' } }]);
    const ev = evento(p, 'venda.finalizada', v2);
    const [r2] = await pushOk(p, [ev]);
    expect(r2, JSON.stringify(r2)).toMatchObject({ status: 'aplicado' });
    expect((await lotesDosMovimentos(v2.vendas.id)).map((m) => m[3])).toEqual([daLoja]);
    // O reprocessamento do mesmo evento não baixa de novo nem troca o lote.
    const [de] = await pushOk(p, [evento(p, 'venda.finalizada', v2)]);
    expect(de, JSON.stringify(de)).toMatchObject({ status: 'aplicado', resultado: { ja_existia: true } });
    expect(await saldosLote(prod2)).toEqual({ [daLoja]: 1, [semEstoque]: 2 });
  });
});

describe('limite de valor da venda do caixa (F3-B24; PDV 29.3; D15)', () => {
  it('v1 com a liberação limite_valor da venda toda: aplica sem alerta, grava a liberação na auditoria e baixa o estoque', async () => {
    const p = await novoPonto();
    const lata = await criarProduto({ nome: 'LATA F3B24', precoVenda: '3,49' });
    await entrada([[lata, '20', '2']]);
    // A venda acima de `pdv.limite_valor_venda` sobe como qualquer outra: o limite é do caixa, a nuvem só guarda quem
    // liberou (item e % nulos).
    const v = venda(p, [{ produto: lata, quantidade: '12.000', preco: '3.4900' }]);
    const lib = {
      acao: 'limite_valor',
      item_venda_id: null,
      valor_pct: null,
      autorizado_por_id: operador,
      motivo: 'Cliente conhecido, pedido grande',
      ocorrido_em: agora(),
    };
    const [r] = await pushOk(p, [evento(p, 'venda.finalizada', { ...v, liberacoes: [lib] })]);
    expect(r, JSON.stringify(r)).toMatchObject({ status: 'aplicado' });
    expect((r as { resultado?: { alertas?: unknown } }).resultado?.alertas).toBeUndefined();
    const [cab] = await consultar<{ total: string }>(
      emp.nomeBanco,
      'select total::text from vendas where id = $1',
      [v.vendas.id],
    );
    expect(cab).toEqual({ total: '41.88' });
    const [auditoria] = await consultar<{
      depois: { liberacoes: Array<{ acao: string; item_venda_id: string | null; valor_pct: string | null }> };
    }>(
      emp.nomeBanco,
      "select depois from auditoria where entidade = 'vendas' and acao = 'criar' and registro_id = $1",
      [v.vendas.id],
    );
    expect(
      auditoria!.depois.liberacoes.map((l) => ({ acao: l.acao, item: l.item_venda_id, pct: l.valor_pct })),
    ).toEqual([{ acao: 'limite_valor', item: null, pct: null }]);
    expect(await saldo(lata)).toBe(8);
  });
});

describe('vendedor do caixa e comissão prevista (F3-B28; PDV 15; SYNC 10.2; MD 3.11.3)', () => {
  /** Um usuário vendedor (ou não), com o % de comissão do cadastro. */
  async function vendedor(login: string, pct: string, ehVendedor = true): Promise<string> {
    const id = await criarUsuario(emp.nomeBanco, { login, perfil: 'vendedor', lojas: [loja] });
    await consultar(emp.nomeBanco, 'update usuarios set vendedor = $2, comissao_pct = $3 where id = $1', [
      id,
      ehVendedor,
      pct,
    ]);
    return id;
  }

  const comVendedor = (v: Venda, id: string | null) => ({
    ...v,
    vendas: { ...v.vendas, vendedor_id: id },
    itens_venda: v.itens_venda.map((i) => ({ ...i, vendedor_id: id })),
  });

  const gravados = async (vendaId: string) => ({
    venda: (
      await consultar<{ vendedor_id: string | null }>(
        emp.nomeBanco,
        'select vendedor_id from vendas where id = $1',
        [vendaId],
      )
    )[0]!.vendedor_id,
    itens: await consultar<{
      vendedor_id: string | null;
      comissao_pct: string | null;
      valor_comissao: string | null;
    }>(
      emp.nomeBanco,
      `select vendedor_id, comissao_pct::text, valor_comissao::text from itens_venda
        where venda_id = $1 order by sequencia`,
      [vendaId],
    ),
  });

  it('v2: o % do produto prevalece, o do vendedor arredonda meio para longe do zero, o item cancelado fica sem', async () => {
    const p = await novoPonto();
    const joao = await vendedor('joao_f3b28', '5');
    const comum = await criarProduto({ nome: 'CERVEJA F3B28' });
    const especial = await criarProduto({ nome: 'WHISKY F3B28' });
    await consultar(emp.nomeBanco, "update produtos set comissao_pct = '7.5' where id = $1", [especial]);
    await entrada([
      [comum, '10', '2'],
      [especial, '10', '2'],
    ]);
    const v = comVendedor(
      venda(p, [
        // 10,15 × 5 % = 0,5075 → 0,51 (o bancário daria 0,51 também; o 0,10 abaixo separa os dois).
        { produto: comum, quantidade: '1.000', preco: '10.1500' },
        { produto: especial, quantidade: '2.000', preco: '10.0000' },
        { produto: comum, quantidade: '1.000', preco: '0.1000' },
        { produto: comum, quantidade: '1.000', extra: { cancelado: true, cancelado_em: agora() } },
      ]),
      joao,
    );
    const [r] = await pushOk(p, [evento(p, 'venda.finalizada', v, { versao_schema: 2 })]);
    expect(r, JSON.stringify(r)).toMatchObject({ status: 'aplicado' });
    expect((r as { resultado?: { alertas?: unknown } }).resultado?.alertas).toBeUndefined();
    const g = await gravados(v.vendas.id);
    expect(g.venda).toBe(joao);
    expect(g.itens).toEqual([
      { vendedor_id: joao, comissao_pct: '5.0000', valor_comissao: '0.51' },
      { vendedor_id: joao, comissao_pct: '7.5000', valor_comissao: '1.50' },
      // 0,10 × 5 % = 0,005 → 0,01 (meio para longe do zero; o bancário daria 0,00).
      { vendedor_id: joao, comissao_pct: '5.0000', valor_comissao: '0.01' },
      { vendedor_id: joao, comissao_pct: null, valor_comissao: null },
    ]);

    // Idempotência (SYNC 8.4): o reenvio não recalcula, nem depois de o % mudar e de o usuário deixar de ser vendedor.
    await consultar(emp.nomeBanco, "update usuarios set comissao_pct = '9', vendedor = false where id = $1", [
      joao,
    ]);
    const [de] = await pushOk(p, [evento(p, 'venda.finalizada', v, { versao_schema: 2 })]);
    expect(de, JSON.stringify(de)).toMatchObject({ status: 'aplicado', resultado: { ja_existia: true } });
    expect(await gravados(v.vendas.id)).toEqual(g);
  });

  it('o item sem vendedor usa o da venda; sem vendedor nenhum, a comissão fica nula', async () => {
    const p = await novoPonto();
    const maria = await vendedor('maria_f3b28', '2');
    const prod = await criarProduto({ nome: 'REFRI F3B28' });
    await entrada([[prod, '10', '2']]);
    const base = venda(p, [{ produto: prod, quantidade: '1.000', preco: '25.0000' }]);
    const v = { ...base, vendas: { ...base.vendas, vendedor_id: maria } };
    const [r] = await pushOk(p, [evento(p, 'venda.finalizada', v, { versao_schema: 2 })]);
    expect(r, JSON.stringify(r)).toMatchObject({ status: 'aplicado' });
    expect((await gravados(v.vendas.id)).itens).toEqual([
      { vendedor_id: null, comissao_pct: '2.0000', valor_comissao: '0.50' },
    ]);

    const sem = venda(p, [{ produto: prod, quantidade: '1.000', preco: '25.0000' }]);
    const [r2] = await pushOk(p, [evento(p, 'venda.finalizada', sem, { versao_schema: 2 })]);
    expect(r2, JSON.stringify(r2)).toMatchObject({ status: 'aplicado' });
    expect(await gravados(sem.vendas.id)).toEqual({
      venda: null,
      itens: [{ vendedor_id: null, comissao_pct: null, valor_comissao: null }],
    });
  });

  it('v1 com vendedor (o caixa novo que voltou a gravar a v1): grava o vendedor e calcula a comissão', async () => {
    // O PDV novo escolhe o vendedor ao abrir a venda e grava a v1 se a API deixou de anunciar a v2 antes do F10. O item
    // finalizado é imutável e a comissão nunca é reescrita: sem calcular aqui, a venda ficaria com o vendedor e sem a
    // comissão para sempre. O caixa instalado (até o 0.13) manda o vendedor sempre nulo, então segue sem comissão.
    const p = await novoPonto();
    const ana = await vendedor('ana_f3b28', '4');
    const prod = await criarProduto({ nome: 'AGUA F3B28' });
    await entrada([[prod, '10', '2']]);
    const v = comVendedor(venda(p, [{ produto: prod, quantidade: '1.000', preco: '10.0000' }]), ana);
    const [r] = await pushOk(p, [evento(p, 'venda.finalizada', v)]);
    expect(r, JSON.stringify(r)).toMatchObject({ status: 'aplicado' });
    expect(await gravados(v.vendas.id)).toEqual({
      venda: ana,
      itens: [{ vendedor_id: ana, comissao_pct: '4.0000', valor_comissao: '0.40' }],
    });

    // A v1 sem vendedor (o caixa instalado) continua sem comissão, como antes.
    const sem = venda(p, [{ produto: prod, quantidade: '1.000', preco: '10.0000' }]);
    const [r2] = await pushOk(p, [evento(p, 'venda.finalizada', sem)]);
    expect(r2, JSON.stringify(r2)).toMatchObject({ status: 'aplicado' });
    expect(await gravados(sem.vendas.id)).toEqual({
      venda: null,
      itens: [{ vendedor_id: null, comissao_pct: null, valor_comissao: null }],
    });
  });

  it('venda de baixa interna (só consumo_interno) fica sem comissão; misturada com dinheiro, comissiona', async () => {
    const p = await novoPonto();
    const leo = await vendedor('leo_f3b28', '10');
    const prod = await criarProduto({ nome: 'GELO F3B28' });
    await entrada([[prod, '10', '2']]);
    const [{ id: avarias }] = (await consultar<{ id: string }>(
      emp.nomeBanco,
      "select id from formas_pagamento where tipo_forma = 'consumo_interno' and excluido_em is null order by ordem limit 1",
    )) as [{ id: string }];
    const base = comVendedor(venda(p, [{ produto: prod, quantidade: '1.000', preco: '10.0000' }]), leo);
    const interna = {
      ...base,
      pagamentos_venda: base.pagamentos_venda.map((pg) => ({
        ...pg,
        forma_pagamento_id: avarias,
        descricao_forma: 'Avarias',
        tipo_forma: 'consumo_interno',
        meio_pagamento_fiscal: '90',
      })),
    };
    const [r] = await pushOk(p, [evento(p, 'venda.finalizada', interna, { versao_schema: 2 })]);
    expect(r, JSON.stringify(r)).toMatchObject({ status: 'aplicado' });
    expect((await gravados(interna.vendas.id)).itens).toEqual([
      { vendedor_id: leo, comissao_pct: null, valor_comissao: null },
    ]);

    const outra = comVendedor(venda(p, [{ produto: prod, quantidade: '1.000', preco: '10.0000' }]), leo);
    const [pg] = outra.pagamentos_venda;
    const mista = {
      ...outra,
      pagamentos_venda: [
        { ...pg!, valor: '4.00' },
        {
          ...pg!,
          id: uuidv7(),
          sequencia: 2,
          forma_pagamento_id: avarias,
          descricao_forma: 'Avarias',
          tipo_forma: 'consumo_interno',
          meio_pagamento_fiscal: '90',
          valor: '6.00',
        },
      ],
    };
    const [r2] = await pushOk(p, [evento(p, 'venda.finalizada', mista, { versao_schema: 2 })]);
    expect(r2, JSON.stringify(r2)).toMatchObject({ status: 'aplicado' });
    expect((await gravados(mista.vendas.id)).itens).toEqual([
      { vendedor_id: leo, comissao_pct: '10.0000', valor_comissao: '1.00' },
    ]);
  });

  it('vendedor inexistente, excluído ou não vendedor: grava nulo, sem comissão, com um alerta por vendedor (nunca recusa)', async () => {
    const p = await novoPonto();
    const prod = await criarProduto({ nome: 'SALGADO F3B28' });
    await entrada([[prod, '20', '2']]);
    const naoVendedor = await vendedor('caixa_f3b28', '5', false);
    const excluido = await vendedor('saiu_f3b28', '5');
    await consultar(emp.nomeBanco, 'update usuarios set excluido_em = now() where id = $1', [excluido]);
    const inexistente = uuidv7();
    for (const id of [naoVendedor, excluido, inexistente]) {
      const v = comVendedor(venda(p, [{ produto: prod, quantidade: '1.000', preco: '10.0000' }]), id);
      const [r] = await pushOk(p, [evento(p, 'venda.finalizada', v, { versao_schema: 2 })]);
      expect(r, JSON.stringify(r)).toMatchObject({
        status: 'aplicado',
        resultado: { alertas: ['VENDA_VENDEDOR_INVALIDO'] },
      });
      expect(await gravados(v.vendas.id)).toEqual({
        venda: null,
        itens: [{ vendedor_id: null, comissao_pct: null, valor_comissao: null }],
      });
      const [alerta] = await alertasAbertos('VENDA_VENDEDOR_INVALIDO', `venda_vendedor_invalido:${id}`);
      expect(alerta?.dados).toMatchObject({
        vendedor_id: id,
        venda_id: v.vendas.id,
        registros: [v.vendas.id, v.itens_venda[0]!.id],
      });
      // O reenvio depois de o usuário passar a valer: continua `ja_existia` (o gravado nulo é aceito).
      if (id === naoVendedor) {
        await consultar(emp.nomeBanco, 'update usuarios set vendedor = true where id = $1', [id]);
        const [de] = await pushOk(p, [evento(p, 'venda.finalizada', v, { versao_schema: 2 })]);
        expect(de, JSON.stringify(de)).toMatchObject({ status: 'aplicado', resultado: { ja_existia: true } });
      }
    }
    // A segunda venda com o mesmo vendedor inválido não abre outro alerta (um aberto por vendedor).
    const v = comVendedor(venda(p, [{ produto: prod, quantidade: '1.000', preco: '10.0000' }]), inexistente);
    const [r] = await pushOk(p, [evento(p, 'venda.finalizada', v)]);
    expect(r, JSON.stringify(r)).toMatchObject({ status: 'aplicado' });
    expect((r as { resultado?: { alertas?: unknown } }).resultado?.alertas).toBeUndefined();
    expect(
      await alertasAbertos('VENDA_VENDEDOR_INVALIDO', `venda_vendedor_invalido:${inexistente}`),
    ).toHaveLength(1);
  });
});

describe('ordem de lançamento do razão (F2-B2)', () => {
  it('no fim da suíte, a cadeia de cada linha fecha por seq_lancamento e o replay repete o razão', async () => {
    expect(await conferirRazaoDasEmpresas(amb.bancoControle)).toBeGreaterThan(0);
  });
});
