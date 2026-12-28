/**
 * Devolução feita no ERP (Fase 3, F3-B59; ERP 15.4.3; MD 3.13.1; D230, D244, D245, F3-Q45; README da API › decisão
 * 286), pelas rotas de verdade e com as vendas e as trocas do caixa gravadas pelo push do terminal ativado pelo
 * `/sync/ativar`:
 *
 * - a parcial e a total (o restante dos centavos na última unidade, `quantidade_devolvida`, `vendas.devolucao`, a
 *   projeção `vendas_status_pdv` do caixa), o dinheiro só registrado (`pendente_fase_4`), a repetição do mesmo pedido e o
 *   divergente; a quantidade acima do devolvível;
 * - a avaria no tipo Avaria e a saída dividida em lotes (cada parte volta ao lote e ao custo dela); o combo inteiro
 *   (ou parcial com `pdv.troca_kit_parcial`) e o Produzido (só o valor); a venda feita no ERP (`VENDA_ERP` em FEFO, sem
 *   avisos nem a projeção do caixa, e o cancelamento da devolução dela);
 * - duas devoluções ao mesmo tempo do mesmo item; a devolução no ERP e depois a troca offline no caixa (passa do
 *   vendido, aplica e alerta); o `venda.cancelada` do caixa chegando depois (estorna só o resto e alerta) e a devolução
 *   que não se cancela mais;
 * - a sessão aberta e o cancelamento parado no caixa bloqueiam; o caixa 0.13.0 pede o "Estou ciente";
 * - o vale-troca: os 4 dígitos uma vez, fora da auditoria e do log, aceito no caixa com o código certo e recusado com o
 *   errado; o cancelamento com o vale reservado ou usado é 409 (também o usado em parte e depois cancelado em Vendas ›
 *   Vales); o cancelamento com o vale intacto estorna tudo; o cliente do vale acima de `pdv.vale_exige_cliente_acima`
 *   (422 antes do estoque; com ele, o vale e a troca no nome dele);
 * - os relatórios e o Dashboard abatem pelo dia da devolução, e a cancelada deixa de abater;
 * - 403 e a loja não permitida. No fim, o razão e o `recalcular-saldos` idênticos.
 *
 * Cada teste usa caixas e produtos próprios.
 */
import { createHash, generateKeyPairSync, type KeyObject } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
  ALERTA_TROCA_ACIMA_DO_VENDIDO,
  CONTRATOS_EVENTOS,
  jcs,
  montarCodigoVale,
  respostaPushSchema,
  VERSAO_PDV_LE_STATUS_VENDA,
  type Ativar,
} from '@genesis/shared';
import { uuidv7 } from 'uuidv7';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { projecaoIdentica, verificarSaldos } from '../../src/estoques/recalcular.js';
import { errosConferenciaVale } from '../../src/sync/online/limites-online.js';
import {
  conectar,
  consultar,
  criarAmbiente,
  criarLoja,
  criarUsuario,
  SENHA_TESTE,
  type Ambiente,
  type EmpresaTeste,
} from './ambiente.js';
import { conferirRazaoDasEmpresas } from './razao.js';

const FIXTURES = new URL('../../../../packages/shared/testes/sync/', import.meta.url);
const ATIVAR = JSON.parse(readFileSync(new URL('ativar.requisicao.json', FIXTURES), 'utf8')) as Ativar;
/** Um resumo da conferência no formato aceito (vetor de `vale.codigo.vetores.json`), para o vale da troca do caixa. */
const RESUMO = 'pbkdf2-sha256$100000$AAECAwQFBgcICQoLDA0ODw$ikJeRxkRQc7UOPfs4DsxnbzhKgJRKFj4QIXFxhkGzJY';
const MOTIVO = 'Cliente devolveu na loja';
const MOTIVO_CANCELAR = 'Devolução lançada por engano';

let amb: Ambiente;
let emp: EmpresaTeste;
let loja: string;
let loja2: string;
let loja3: string;
let estoqueLoja: string;
let tokenAdmin: string;
let operador: string;
let dinheiro: string;
let un: string;
let tipoPadrao: string;
let tipoAvaria: string;
/** O que a API escreveu no log durante a suíte (o destino do pino trocado pelo teste). */
const log: string[] = [];

type Payload = Record<string, unknown>;

const spki = (k: KeyObject) => k.export({ type: 'spki', format: 'der' }).toString('base64');
const bearer = (token = tokenAdmin) => ({ Authorization: `Bearer ${token}` });
const agora = () => new Date().toISOString();
const horasAtras = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();
const daquiDias = (d: number) => new Date(Date.now() + d * 86_400_000).toISOString().slice(0, 10);
const d2 = (n: number) => n.toFixed(2);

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

async function aplicar(p: Ponto, tipo: keyof typeof CONTRATOS_EVENTOS, payload: Payload, versao = 1) {
  const [r] = await pushOk(p, [evento(p, tipo, payload, versao)]);
  expect(r, JSON.stringify(r)).toMatchObject({ status: 'aplicado' });
  return r!.resultado!;
}

/** O caixa abre uma sessão nova (há 5 h) com a sequência dos eventos seguindo. */
async function abrirSessao(p: Ponto) {
  p.sessao = uuidv7();
  await aplicar(p, 'caixa.aberto', {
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
  });
}

/** Um caixa com o terminal ativado, a sessão aberta e o último heartbeat em dia (na versão que lê a projeção). */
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
    sessao: '',
  };
  await abrirSessao(p);
  await terminalEmDia(p);
  return p;
}

async function terminalEmDia(p: Ponto, extra: { versao?: string; pendentes?: string[] } = {}) {
  await consultar(
    emp.nomeBanco,
    `update terminais
        set ultimo_contato_em = now(), eventos_pendentes = 0, versao_app = $2,
            vendas_cancelamento_pendente = $3::uuid[]
      where id = $1`,
    [p.terminal, extra.versao ?? VERSAO_PDV_LE_STATUS_VENDA, `{${(extra.pendentes ?? []).join(',')}}`],
  );
}

const fecharSessao = (p: Ponto) =>
  consultar(emp.nomeBanco, "update sessoes_caixa set status = 'fechada', fechada_em = now() where id = $1", [
    p.sessao,
  ]);

interface ItemSpec {
  produto: string;
  quantidade: string;
  /** Preço unitário (4 casas). */
  preco: string;
  extra?: Payload;
}

/** Uma venda finalizada há 1 h com os itens dados, paga em dinheiro (ou com os `pagamentos` dados). */
function venda(p: Ponto, itens: ItemSpec[], pagamentos?: (vendaId: string, total: string) => Payload[]) {
  const id = uuidv7();
  const numero = ++p.venda;
  const finalizada = horasAtras(1);
  const linhas = itens.map((i, n) => {
    const valor = d2(Number(i.quantidade) * Number(i.preco));
    return {
      id: uuidv7(),
      venda_id: id,
      sequencia: n + 1,
      produto_id: i.produto,
      descricao: `PRODUTO ${n + 1}`,
      unidade: 'UN',
      quantidade: i.quantidade,
      preco_tabela: i.preco,
      preco_unitario: i.preco,
      valor_bruto: valor,
      valor_liquido: valor,
      incluido_em: finalizada,
      componentes_estoque: [] as Payload[],
      ...i.extra,
    };
  });
  const total = d2(linhas.reduce((s, l) => s + Number(l.valor_liquido), 0));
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
      subtotal_bruto: total,
      total,
      iniciada_em: finalizada,
      finalizada_em: finalizada,
    },
    itens_venda: linhas,
    itens_venda_complementos: [] as Payload[],
    pagamentos_venda: pagamentos?.(id, total) ?? [
      {
        id: uuidv7(),
        venda_id: id,
        sequencia: 1,
        forma_pagamento_id: dinheiro,
        descricao_forma: 'Dinheiro',
        meio_pagamento_fiscal: '01',
        tipo_forma: 'dinheiro',
        valor: total,
        lanca_quitada: true,
      },
    ],
    vasilhames: [] as Payload[],
  };
}

type Venda = ReturnType<typeof venda>;

const pagaComVale = (valeId: string) => (vendaId: string, total: string) => [
  {
    id: uuidv7(),
    venda_id: vendaId,
    sequencia: 1,
    forma_pagamento_id: dinheiro,
    descricao_forma: 'Vale',
    meio_pagamento_fiscal: '99',
    tipo_forma: 'vale',
    valor: total,
    lanca_quitada: true,
    vale_id: valeId,
  },
];

/** `troca.registrada` do caixa (vale-troca) dos itens dados da venda `v`. */
function trocaDoCaixa(p: Ponto, v: Venda, itens: Array<{ n: number; quantidade: string; valor: string }>) {
  const id = uuidv7();
  const ocorrida = horasAtras(0.5);
  const total = d2(itens.reduce((s, i) => s + Number(i.valor), 0));
  const valeId = uuidv7();
  return {
    trocas: {
      id,
      ...linhaDoPonto(p),
      sessao_caixa_id: p.sessao,
      venda_origem_id: v.vendas.id,
      sem_venda_origem: false,
      cliente_id: null,
      operador_id: operador,
      autorizado_por_id: operador,
      motivo: 'Embalagem danificada',
      resolucao: 'vale_troca',
      valor_total: total,
      vale_id: valeId,
      venda_nova_id: null,
      movimento_caixa_id: null,
      documento_fiscal_id: null,
      ocorrida_em: ocorrida,
      status: 'registrada',
    },
    itens_troca: itens.map((i, n) => ({
      id: uuidv7(),
      troca_id: id,
      sequencia: n + 1,
      item_venda_origem_id: v.itens_venda[i.n]!.id,
      produto_id: v.itens_venda[i.n]!.produto_id,
      variacao_id: null,
      lote_id: null,
      quantidade: i.quantidade,
      valor_unitario: (Number(i.valor) / Number(i.quantidade)).toFixed(4),
      valor_total: i.valor,
      destino: 'estoque',
      motivo: null,
    })),
    vales: [
      {
        id: valeId,
        codigo: montarCodigoVale(p.lojaCodigo, p.numero, ++p.vale),
        tipo: 'vale_troca',
        pessoa_id: null,
        loja_emissao_id: p.loja,
        terminal_emissao_id: p.terminal,
        valor_original: total,
        saldo: total,
        validade: daquiDias(90),
        status: 'ativo',
        origem_tipo: 'troca',
        origem_id: id,
        conferencia_hash: RESUMO,
        emitido_em: ocorrida,
        emitido_por_id: operador,
      },
    ],
    movimentos_vale: [
      {
        id: uuidv7(),
        vale_id: valeId,
        tipo: 'emissao',
        valor: total,
        venda_id: null,
        pagamento_venda_id: null,
        troca_id: id,
        terminal_id: p.terminal,
        usuario_id: operador,
        ocorrido_em: ocorrida,
      },
    ],
    movimentos_caixa: [],
  };
}

/** Forma A no caixa (SYNC 9.9 A): devolvida em dinheiro, com o `estorno_venda` do total na gaveta. */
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

async function criarProduto(nome: string, corpo: Payload = {}): Promise<string> {
  const r = await amb
    .http()
    .post('/api/produtos')
    .set(bearer())
    .send({ unidadeId: un, precoVenda: '5', precoCusto: '2', nome, ...corpo });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body.id as string;
}

/** Entrada por acerto (efetivado agora), ao custo dado; com `loteId`, no lote. */
async function entrada(
  itens: Array<{ produto: string; quantidade: string; custo?: string; loteId?: string }>,
  estoqueId = estoqueLoja,
) {
  const a = await amb
    .http()
    .post('/api/acertos')
    .set(bearer())
    .send({
      estoqueId,
      tipoAjuste: 'entrada',
      dataContagem: horasAtras(6),
      motivo: 'Saldo inicial',
      itens: itens.map((i) => ({
        produtoId: i.produto,
        quantidade: i.quantidade,
        custoUnitario: i.custo ?? '2',
        ...(i.loteId ? { loteId: i.loteId } : {}),
      })),
    });
  expect(a.status, JSON.stringify(a.body)).toBe(201);
  const r = await amb
    .http()
    .post(`/api/acertos/${a.body.id}/efetivar`)
    .set(bearer())
    .send({ versao: a.body.versao });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
}

async function saldo(produto: string, tipo = tipoPadrao, estoque = estoqueLoja): Promise<number> {
  const [s] = await consultar<{ quantidade: string }>(
    emp.nomeBanco,
    `select quantidade::text from saldos_estoque
      where estoque_id = $1 and produto_id = $2 and tipo_estoque_id = $3 and variacao_id is null`,
    [estoque, produto, tipo],
  );
  return s ? Number(s.quantidade) : 0;
}

async function saldoLote(lote: string): Promise<number> {
  const [s] = await consultar<{ q: string }>(
    emp.nomeBanco,
    'select coalesce(sum(quantidade), 0)::text as q from saldos_lote where lote_id = $1',
    [lote],
  );
  return Number(s!.q);
}

const movimentosDaTroca = (trocaId: string) =>
  consultar<{
    id: string;
    produto_id: string;
    tipo_movimento: string;
    tipo_estoque_id: string;
    lote_id: string | null;
    quantidade: string;
    custo_unitario: string;
    estorno_de_id: string | null;
    terminal_id: string | null;
    evento_id: string | null;
    usuario_id: string | null;
  }>(
    emp.nomeBanco,
    `select id, produto_id, tipo_movimento, tipo_estoque_id, lote_id, quantidade::text, custo_unitario::text,
            estorno_de_id, terminal_id, evento_id, usuario_id
       from movimentos_estoque where documento_tipo = 'troca' and documento_id = $1
      order by seq_lancamento`,
    [trocaId],
  );

const devolvido = async (itemId: string) =>
  (
    (await consultar<{ q: string }>(
      emp.nomeBanco,
      'select quantidade_devolvida::text as q from itens_venda where id = $1',
      [itemId],
    )) as [{ q: string }]
  )[0].q;

const situacaoDaVenda = async (id: string) =>
  (
    (await consultar<{ status: string; devolucao: string }>(
      emp.nomeBanco,
      'select status, devolucao from vendas where id = $1',
      [id],
    )) as [{ status: string; devolucao: string }]
  )[0];

const trocaGravada = async (id: string) =>
  (
    await consultar<{
      codigo: number;
      origem: string;
      status: string;
      resolucao: string;
      valor_total: string;
      numero_caixa: number;
      terminal_id: string | null;
      sessao_caixa_id: string | null;
      operador_id: string;
      vale_id: string | null;
      motivo_cancelamento: string | null;
    }>(
      emp.nomeBanco,
      `select codigo, origem, status, resolucao, valor_total::text, numero_caixa, terminal_id, sessao_caixa_id,
              operador_id, vale_id, motivo_cancelamento
         from trocas where id = $1`,
      [id],
    )
  )[0];

const auditorias = (entidade: string, registroId: string) =>
  consultar<{ acao: string; descricao: string; depois: Payload | null }>(
    emp.nomeBanco,
    `select acao, descricao, depois from auditoria where entidade = $1 and registro_id = $2 order by ocorrido_em, id`,
    [entidade, registroId],
  );

const valeGravado = async (id: string) =>
  (
    await consultar<{
      codigo: string;
      tipo: string;
      status: string;
      saldo: string;
      origem_tipo: string;
      origem_id: string | null;
      terminal_emissao_id: string | null;
    }>(
      emp.nomeBanco,
      `select codigo, tipo, status, saldo::text, origem_tipo, origem_id, terminal_emissao_id from vales where id = $1`,
      [id],
    )
  )[0]!;

const movimentosVale = (valeId: string) =>
  consultar<{ tipo: string; valor: string; troca_id: string | null }>(
    emp.nomeBanco,
    'select tipo, valor::text, troca_id from movimentos_vale where vale_id = $1 order by ocorrido_em, id',
    [valeId],
  );

const digitosSoltos = (digitos: string) => new RegExp(`(?<![\\w.:/-])${digitos}(?![\\w:/-]|\\.\\d)`);
const semCampoConferencia = (texto: string) => expect(texto).not.toMatch(/conferencia\W{1,4}\d{4}(?!\d)/i);

function reservar(p: Ponto, valeId: string, valor: string, conferencia: string | null) {
  return amb
    .http()
    .post(`/sync/consultas/vales/${valeId}/reservar`)
    .set(cabecalhos(p.token))
    .send({ venda_id: uuidv7(), pagamento_venda_id: uuidv7(), valor, conferencia });
}

let perfis = 0;
async function usuarioCom(permissoes: string[], lojas?: string[]): Promise<string> {
  const n = ++perfis;
  const chave = `teste_devolucao_${n}`;
  const [perfil] = await consultar<{ id: string }>(
    emp.nomeBanco,
    'insert into perfis (nome, descricao, chave_sistema) values ($1, $2, $3) returning id',
    [`Perfil devolução ${n}`, 'teste', chave],
  );
  for (const permissao of permissoes)
    await consultar(emp.nomeBanco, 'insert into perfis_permissoes (perfil_id, permissao) values ($1, $2)', [
      perfil!.id,
      permissao,
    ]);
  const login = `usudevol${n}`;
  await criarUsuario(emp.nomeBanco, { login, perfil: chave, lojas: lojas ?? [loja, loja2, loja3] });
  return amb.entrar(emp.codigo, login, SENHA_TESTE);
}

const previa = (vendaId: string, token = tokenAdmin) =>
  amb.http().get(`/api/vendas/${vendaId}/devolucoes/previa`).set(bearer(token));
const devolver = (vendaId: string, corpo: Payload, token = tokenAdmin) =>
  amb
    .http()
    .post(`/api/vendas/${vendaId}/devolucoes`)
    .set(bearer(token))
    .send({ id: uuidv7(), motivo: MOTIVO, resolucao: 'dinheiro', ...corpo });
const cancelarDevolucao = (vendaId: string, trocaId: string, token = tokenAdmin) =>
  amb
    .http()
    .post(`/api/vendas/${vendaId}/devolucoes/${trocaId}/cancelar`)
    .set(bearer(token))
    .send({ motivo: MOTIVO_CANCELAR });

/** A venda de um produto novo (20 de saldo a R$ 2) gravada pelo push, com a sessão do caixa já fechada. */
async function vendaFechada(p: Ponto, nome: string, itens: Array<{ quantidade: string; preco: string }>) {
  const produto = await criarProduto(nome);
  await entrada([{ produto, quantidade: '20' }]);
  const v = venda(
    p,
    itens.map((i) => ({ produto, ...i })),
  );
  await aplicar(p, 'venda.finalizada', v);
  await fecharSessao(p);
  return { produto, v };
}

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
  loja3 = await criarLoja(emp.nomeBanco, 3, 'Loja 3 - Relatórios');
  for (const l of [loja, loja2, loja3])
    await consultar(
      emp.nomeBanco,
      `insert into caixas (loja_id, numero, descricao, sistema)
       select $1, 0, 'ERP', true where not exists (select 1 from caixas where loja_id = $1 and numero = 0)`,
      [l],
    );
  tokenAdmin = await amb.entrar(emp.codigo, 'admin', emp.senha);
  [{ id: operador }] = (await consultar<{ id: string }>(
    emp.nomeBanco,
    "select id from usuarios where login = 'admin'",
  )) as [{ id: string }];
  [{ id: dinheiro }] = (await consultar<{ id: string }>(
    emp.nomeBanco,
    "select id from formas_pagamento where tipo_forma = 'dinheiro' and excluido_em is null order by ordem limit 1",
  )) as [{ id: string }];
  [{ estoque_id: estoqueLoja }] = (await consultar<{ estoque_id: string }>(
    emp.nomeBanco,
    'select estoque_id from lojas where id = $1',
    [loja],
  )) as [{ estoque_id: string }];
  const tipos = await consultar<{ id: string; padrao: boolean; chave_sistema: string | null }>(
    emp.nomeBanco,
    'select id, padrao, chave_sistema from tipos_estoque where excluido_em is null',
  );
  tipoPadrao = tipos.find((t) => t.padrao)!.id;
  tipoAvaria = tipos.find((t) => t.chave_sistema === 'avaria')!.id;
  const unidades = (await amb.http().get('/api/referencias/unidades').set(bearer())).body as Array<{
    id: string;
    sigla: string;
  }>;
  un = unidades.find((u) => u.sigla === 'UN')!.id;
}, 120_000);

afterAll(async () => {
  await amb?.fechar();
});

describe('devolução no ERP: valores, estoque e repetição (F3-B59)', () => {
  it('parcial e depois total: o resto dos centavos na última, o custo da saída, a situação e a projeção do caixa', async () => {
    const p = await novoPonto();
    // 3 a R$ 3,3333 = R$ 10,00 (o líquido não divide por 3).
    const { produto, v } = await vendaFechada(p, 'CERV DEVOLUCAO ERP', [
      { quantidade: '3.000', preco: '3.3333' },
    ]);
    const item = v.itens_venda[0]!;
    // Depois da venda o custo médio sobe: a devolução volta ao custo da saída (2), não ao de agora.
    await entrada([{ produto, quantidade: '10', custo: '5' }]);

    const pr = await previa(v.vendas.id);
    expect(pr.status, JSON.stringify(pr.body)).toBe(200);
    expect(pr.body).toMatchObject({
      podeDevolver: true,
      bloqueio: null,
      avisos: [],
      kitParcial: false,
      resolucoes: ['vale_troca', 'dinheiro'],
      itens: [
        {
          itemVendaId: item.id,
          quantidade: '3.000',
          quantidadeDevolvida: '0.000',
          devolvivel: '3.000',
          valorLiquido: '10.00',
          soValor: false,
        },
      ],
    });

    const acima = await devolver(v.vendas.id, { itens: [{ itemVendaId: item.id, quantidade: '4' }] });
    expect(acima.status, JSON.stringify(acima.body)).toBe(422);
    expect(acima.body.campos).toHaveProperty(['itens.0.quantidade']);

    const id1 = uuidv7();
    const corpo1 = { id: id1, itens: [{ itemVendaId: item.id, quantidade: '2' }] };
    const r1 = await devolver(v.vendas.id, corpo1);
    expect(r1.status, JSON.stringify(r1.body)).toBe(200);
    expect(r1.body).toMatchObject({
      devolucao: 'parcial',
      devolucaoGravada: { trocaId: id1, valorTotal: '6.67', resolucao: 'dinheiro', jaExistia: false },
      valeEmitido: null,
      trocas: [expect.objectContaining({ id: id1, origem: 'erp', status: 'registrada', numeroCaixa: 0 })],
    });
    expect(await trocaGravada(id1)).toMatchObject({
      origem: 'erp',
      status: 'registrada',
      resolucao: 'dinheiro',
      valor_total: '6.67',
      numero_caixa: 0,
      terminal_id: null,
      sessao_caixa_id: null,
      operador_id: operador,
      vale_id: null,
    });
    const [entrada1] = await movimentosDaTroca(id1);
    expect(entrada1).toMatchObject({
      tipo_movimento: 'DEVOLUCAO_ERP',
      tipo_estoque_id: tipoPadrao,
      quantidade: '2.000',
      custo_unitario: '2.0000',
      terminal_id: null,
      evento_id: null,
      usuario_id: operador,
    });
    expect(await devolvido(item.id)).toBe('2.000');
    expect(await saldo(produto)).toBe(29);
    const [status] = await consultar<{ devolucao: string }>(
      emp.nomeBanco,
      'select devolucao from vendas_status_pdv where id = $1',
      [v.vendas.id],
    );
    expect(status).toEqual({ devolucao: 'parcial' });
    // O dinheiro só fica registrado até a Fase 4 (F3-Q45).
    const [aud] = await auditorias('trocas', id1);
    expect(aud).toMatchObject({
      acao: 'criar',
      depois: expect.objectContaining({
        origem: 'erp',
        resolucao: 'dinheiro',
        pendente_fase_4: { forma: 'dinheiro', valor: '6.67' },
      }),
    });

    // A repetição do mesmo pedido devolve a mesma troca; outro pedido com o mesmo id é 409.
    const de = await devolver(v.vendas.id, corpo1);
    expect(de.status, JSON.stringify(de.body)).toBe(200);
    expect(de.body.devolucaoGravada).toMatchObject({ trocaId: id1, jaExistia: true });
    const divergente = await devolver(v.vendas.id, {
      id: id1,
      itens: [{ itemVendaId: item.id, quantidade: '1' }],
    });
    expect(divergente.status).toBe(409);
    expect(await devolvido(item.id)).toBe('2.000');

    // A última unidade leva o resto: 10,00 − 6,67 = 3,33.
    const id2 = uuidv7();
    const r2 = await devolver(v.vendas.id, { id: id2, itens: [{ itemVendaId: item.id, quantidade: '1' }] });
    expect(r2.status, JSON.stringify(r2.body)).toBe(200);
    expect(r2.body).toMatchObject({ devolucao: 'total', devolucaoGravada: { valorTotal: '3.33' } });
    expect(await situacaoDaVenda(v.vendas.id)).toEqual({ status: 'finalizada', devolucao: 'total' });
    expect(await saldo(produto)).toBe(30);
    // Nada mais a devolver.
    expect((await previa(v.vendas.id)).body).toMatchObject({
      podeDevolver: false,
      bloqueio: { codigo: 'nada_a_devolver' },
    });
    expect((await devolver(v.vendas.id, { itens: [{ itemVendaId: item.id, quantidade: '1' }] })).status).toBe(
      422,
    );

    // Cancelar a primeira: o estorno ao custo da entrada, a quantidade e a situação voltam.
    const c = await cancelarDevolucao(v.vendas.id, id1);
    expect(c.status, JSON.stringify(c.body)).toBe(200);
    expect(c.body).toMatchObject({ devolucao: 'parcial' });
    const movs = await movimentosDaTroca(id1);
    expect(movs.map((m) => [m.tipo_movimento, m.quantidade, m.estorno_de_id])).toEqual([
      ['DEVOLUCAO_ERP', '2.000', null],
      ['ESTORNO_DEVOLUCAO_ERP', '-2.000', entrada1!.id],
    ]);
    expect(await devolvido(item.id)).toBe('1.000');
    expect(await saldo(produto)).toBe(28);
    expect(await trocaGravada(id1)).toMatchObject({
      status: 'cancelada',
      motivo_cancelamento: MOTIVO_CANCELAR,
    });
    expect((await auditorias('trocas', id1)).map((a) => a.acao)).toEqual(['criar', 'cancelar']);
    expect((await auditorias('trocas', id1))[1]!.depois).toMatchObject({ cancelada_por_id: operador });
    expect((await cancelarDevolucao(v.vendas.id, id1)).status).toBe(409);
  });

  it('avaria no tipo Avaria e a saída dividida em lotes: cada parte volta ao lote e ao custo dela', async () => {
    const p = await novoPonto();
    const prod = await criarProduto('IOGURTE DEVOLUCAO ERP');
    const lote = async (nome: string, validade: string) =>
      (
        (await consultar<{ id: string }>(
          emp.nomeBanco,
          'insert into produtos_lotes (produto_id, estoque_id, lote, validade) values ($1, $2, $3, $4) returning id',
          [prod, estoqueLoja, nome, validade],
        )) as [{ id: string }]
      )[0].id;
    const a = await lote('A-DEV-ERP', daquiDias(10));
    const b = await lote('B-DEV-ERP', daquiDias(40));
    await entrada([
      { produto: prod, quantidade: '2', loteId: a },
      { produto: prod, quantidade: '5', loteId: b },
    ]);
    // 4 sem lote: o FEFO baixa 2 de A e 2 de B.
    const v = venda(p, [{ produto: prod, quantidade: '4.000', preco: '3.0000' }]);
    await aplicar(p, 'venda.finalizada', v);
    await fecharSessao(p);
    expect([await saldoLote(a), await saldoLote(b)]).toEqual([0, 3]);
    const item = v.itens_venda[0]!;
    const id = uuidv7();
    const r = await devolver(v.vendas.id, {
      id,
      itens: [{ itemVendaId: item.id, quantidade: '3', destino: 'avaria', motivo: 'Vencido na geladeira' }],
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(
      (await movimentosDaTroca(id)).map((m) => [m.lote_id, m.quantidade, m.tipo_estoque_id]).sort(),
    ).toEqual(
      [
        [a, '2.000', tipoAvaria],
        [b, '1.000', tipoAvaria],
      ].sort(),
    );
    expect(await saldo(prod)).toBe(3);
    expect(await saldo(prod, tipoAvaria)).toBe(3);
    // O cancelamento da devolução tira da avaria, nos mesmos lotes.
    expect((await cancelarDevolucao(v.vendas.id, id)).status).toBe(200);
    expect(await saldo(prod, tipoAvaria)).toBe(0);
    expect(await devolvido(item.id)).toBe('0.000');
  });

  it('combo inteiro (ou parcial com pdv.troca_kit_parcial) e o Produzido que devolve só o valor', async () => {
    const p = await novoPonto();
    const whisky = await criarProduto('WHISKY DEV ERP', { precoCusto: '80', precoVenda: '99,90' });
    const gelo = await criarProduto('GELO DEV ERP', { precoCusto: '1', precoVenda: '4,50' });
    const limao = await criarProduto('LIMAO DEV ERP');
    const caipirinha = await criarProduto('CAIPIRINHA DEV ERP');
    const combo = await criarProduto('COMBO DEV ERP', {
      tipo: 'kit',
      precoVenda: '100,00',
      componentes: [
        { tipo: 'kit', componenteId: whisky, quantidade: '1' },
        { tipo: 'kit', componenteId: gelo, quantidade: '2' },
      ],
    });
    const posicoes = await consultar<{ id: string; componente_id: string }>(
      emp.nomeBanco,
      "select id, componente_id from produtos_componentes where produto_id = $1 and tipo = 'kit'",
      [combo],
    );
    const posicao = (produto: string) => posicoes.find((x) => x.componente_id === produto)!.id;
    await entrada([
      { produto: whisky, quantidade: '3', custo: '80' },
      { produto: gelo, quantidade: '10', custo: '1.10' },
      { produto: limao, quantidade: '5' },
    ]);
    const grupo = uuidv7();
    const doCombo = (componente: string) => ({
      origem_preco: 'kit_rateio',
      kit_grupo_id: grupo,
      kit_produto_id: combo,
      kit_descricao: 'COMBO DEV ERP',
      kit_quantidade: '1.000',
      kit_preco_unitario: '100.0000',
      kit_componente_id: posicao(componente),
    });
    const v = venda(p, [
      { produto: whisky, quantidade: '1.000', preco: '90.0000', extra: doCombo(whisky) },
      { produto: gelo, quantidade: '2.000', preco: '5.0000', extra: doCombo(gelo) },
      {
        produto: caipirinha,
        quantidade: '1.000',
        preco: '15.0000',
        extra: {
          componentes_estoque: [
            { produto_id: limao, variacao_id: null, quantidade: '2.000', origem: 'ficha_tecnica' },
          ],
        },
      },
    ]);
    await aplicar(p, 'venda.finalizada', v, 2);
    await fecharSessao(p);
    const [w, g, c] = v.itens_venda;

    const pr = await previa(v.vendas.id);
    expect(
      pr.body.itens.map((i: { kitGrupoId: string | null; soValor: boolean }) => [i.kitGrupoId, i.soValor]),
    ).toEqual([
      [grupo, false],
      [grupo, false],
      [null, true],
    ]);
    // Só o gelo do combo: 422 (o combo volta inteiro).
    const parcial = await devolver(v.vendas.id, { itens: [{ itemVendaId: g!.id, quantidade: '2' }] });
    expect(parcial.status, JSON.stringify(parcial.body)).toBe(422);
    expect(parcial.body.detalhes).toMatchObject({ codigo: 'combo_incompleto', grupos: [grupo] });

    // O combo inteiro e a caipirinha: cada componente ao custo dele; o limão da ficha não volta, o valor sim.
    const id = uuidv7();
    const r = await devolver(v.vendas.id, {
      id,
      itens: [
        { itemVendaId: w!.id, quantidade: '1' },
        { itemVendaId: g!.id, quantidade: '2' },
        { itemVendaId: c!.id, quantidade: '1' },
      ],
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ devolucao: 'total', devolucaoGravada: { valorTotal: '115.00' } });
    const custos = Object.fromEntries(
      (await movimentosDaTroca(id)).map((m) => [m.produto_id, [m.quantidade, m.custo_unitario]]),
    );
    expect(custos).toEqual({ [whisky]: ['1.000', '80.0000'], [gelo]: ['2.000', '1.1000'] });
    expect([await saldo(whisky), await saldo(gelo), await saldo(limao)]).toEqual([3, 10, 3]);

    // Com `pdv.troca_kit_parcial` ligada na loja, a parte do combo passa.
    expect((await cancelarDevolucao(v.vendas.id, id)).status).toBe(200);
    await consultar(
      emp.nomeBanco,
      `insert into configuracoes (escopo, loja_id, chave, valor) values ('loja', $1, 'pdv.troca_kit_parcial', 'true')`,
      [loja],
    );
    try {
      expect((await previa(v.vendas.id)).body.kitParcial).toBe(true);
      const so = await devolver(v.vendas.id, { itens: [{ itemVendaId: g!.id, quantidade: '1' }] });
      expect(so.status, JSON.stringify(so.body)).toBe(200);
      expect(so.body).toMatchObject({ devolucao: 'parcial', devolucaoGravada: { valorTotal: '5.00' } });
    } finally {
      await consultar(
        emp.nomeBanco,
        "delete from configuracoes where chave = 'pdv.troca_kit_parcial' and loja_id = $1",
        [loja],
      );
    }
  });

  it('venda feita no ERP (F3-B57, `VENDA_ERP` em FEFO): volta ao lote e ao custo da saída, sem avisos nem a projeção do caixa', async () => {
    const prod = await criarProduto('CERV DEVOLUCAO VENDA ERP');
    const lote = async (nome: string, validade: string) =>
      (
        (await consultar<{ id: string }>(
          emp.nomeBanco,
          'insert into produtos_lotes (produto_id, estoque_id, lote, validade) values ($1, $2, $3, $4) returning id',
          [prod, estoqueLoja, nome, validade],
        )) as [{ id: string }]
      )[0].id;
    const a = await lote('A-VENDA-ERP', daquiDias(10));
    const b = await lote('B-VENDA-ERP', daquiDias(40));
    await entrada([
      { produto: prod, quantidade: '2', loteId: a },
      { produto: prod, quantidade: '5', loteId: b },
    ]);
    // A venda do ERP (caixa 0, sem terminal nem sessão) sem lote escolhido: o FEFO baixa 2 de A e 2 de B.
    const rascunho = await amb.http().post('/api/vendas').set(bearer()).send({ lojaId: loja });
    expect(rascunho.status, JSON.stringify(rascunho.body)).toBe(201);
    const fin = await amb
      .http()
      .post(`/api/vendas/${rascunho.body.id}/finalizar`)
      .set(bearer())
      .send({
        versao: rascunho.body.versao,
        itens: [{ produtoId: prod, quantidade: '4' }],
        pagamentos: [{ formaPagamentoId: dinheiro, valor: '20.00' }],
      });
    expect(fin.status, JSON.stringify(fin.body)).toBe(200);
    expect(fin.body).toMatchObject({ status: 'finalizada', canal: 'erp', numeroCaixa: 0 });
    const vendaId = fin.body.id as string;
    expect([await saldoLote(a), await saldoLote(b)]).toEqual([0, 3]);
    const saidas = await consultar<{ lote_id: string | null; quantidade: string }>(
      emp.nomeBanco,
      `select lote_id, quantidade::text from movimentos_estoque
        where documento_tipo = 'venda' and documento_id = $1 and tipo_movimento = 'VENDA_ERP'`,
      [vendaId],
    );
    expect(saidas.map((m) => [m.lote_id, m.quantidade]).sort()).toEqual(
      [
        [a, '-2.000'],
        [b, '-2.000'],
      ].sort(),
    );
    const [item] = await consultar<{ id: string }>(
      emp.nomeBanco,
      'select id from itens_venda where venda_id = $1 and excluido_em is null',
      [vendaId],
    );
    // Depois da venda o custo médio sobe: a devolução volta ao custo da saída (2), não ao de agora.
    await entrada([{ produto: prod, quantidade: '10', custo: '5' }]);
    const semProjecao = async () =>
      consultar(emp.nomeBanco, 'select 1 from vendas_status_pdv where id = $1', [vendaId]);

    // Sem terminal de origem: nenhum aviso pede o "Estou ciente".
    const pr = await previa(vendaId);
    expect(pr.status, JSON.stringify(pr.body)).toBe(200);
    expect(pr.body).toMatchObject({
      podeDevolver: true,
      bloqueio: null,
      avisos: [],
      itens: [{ itemVendaId: item!.id, devolvivel: '4.000', soValor: false }],
    });
    const id = uuidv7();
    const r = await devolver(vendaId, { id, itens: [{ itemVendaId: item!.id, quantidade: '3' }] });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({
      devolucao: 'parcial',
      devolucaoGravada: { trocaId: id, valorTotal: '15.00', jaExistia: false },
    });
    expect(await trocaGravada(id)).toMatchObject({
      origem: 'erp',
      numero_caixa: 0,
      terminal_id: null,
      sessao_caixa_id: null,
    });
    expect(
      (await movimentosDaTroca(id))
        .map((m) => [m.tipo_movimento, m.lote_id, m.quantidade, m.custo_unitario])
        .sort(),
    ).toEqual(
      [
        ['DEVOLUCAO_ERP', a, '2.000', '2.0000'],
        ['DEVOLUCAO_ERP', b, '1.000', '2.0000'],
      ].sort(),
    );
    expect([await saldoLote(a), await saldoLote(b)]).toEqual([2, 4]);
    expect(await devolvido(item!.id)).toBe('3.000');
    expect(await situacaoDaVenda(vendaId)).toEqual({ status: 'finalizada', devolucao: 'parcial' });
    // A venda do ERP não tem caixa que leia a projeção: nada em `vendas_status_pdv`.
    expect(await semProjecao()).toHaveLength(0);

    const c = await cancelarDevolucao(vendaId, id);
    expect(c.status, JSON.stringify(c.body)).toBe(200);
    expect(c.body).toMatchObject({ devolucao: 'nenhuma' });
    expect([await saldoLote(a), await saldoLote(b)]).toEqual([0, 3]);
    expect(await devolvido(item!.id)).toBe('0.000');
    expect(await semProjecao()).toHaveLength(0);
  });
});

describe('a devolução da venda do ERP com parte a prazo (README da API › decisão 287)', () => {
  it('o valor devolvido abate primeiro o a prazo ainda não abatido; o cancelamento da devolução desfaz o abatimento', async () => {
    const prod = await criarProduto('CERV DEVOLUCAO A PRAZO');
    await entrada([{ produto: prod, quantidade: '20' }]);
    const [{ id: caderneta }] = (await consultar<{ id: string }>(
      emp.nomeBanco,
      "select id from formas_pagamento where descricao = 'Caderneta' and excluido_em is null",
    )) as [{ id: string }];
    const [{ id: cliente }] = (await consultar<{ id: string }>(
      emp.nomeBanco,
      "insert into pessoas (nome, tipo, limite_compras) values ('Cliente Devolucao A Prazo', 'PF', 500) returning id",
    )) as [{ id: string }];
    // R$ 50,00: R$ 30,00 no dinheiro e R$ 20,00 na Caderneta (nunca recebidos até a Fase 4).
    const rascunho = await amb.http().post('/api/vendas').set(bearer()).send({ lojaId: loja });
    expect(rascunho.status, JSON.stringify(rascunho.body)).toBe(201);
    const fin = await amb
      .http()
      .post(`/api/vendas/${rascunho.body.id}/finalizar`)
      .set(bearer())
      .send({
        versao: rascunho.body.versao,
        clienteId: cliente,
        itens: [{ produtoId: prod, quantidade: '10' }],
        pagamentos: [
          { formaPagamentoId: dinheiro, valor: '30.00' },
          { formaPagamentoId: caderneta, valor: '20.00', parcelas: 2 },
        ],
      });
    expect(fin.status, JSON.stringify(fin.body)).toBe(200);
    const vendaId = fin.body.id as string;
    const [item] = await consultar<{ id: string }>(
      emp.nomeBanco,
      'select id from itens_venda where venda_id = $1 and excluido_em is null',
      [vendaId],
    );
    const aPrazoDaPrevia = async () => {
      const pr = await previa(vendaId);
      expect(pr.status, JSON.stringify(pr.body)).toBe(200);
      return pr.body.valorAPrazo as string;
    };
    expect(await aPrazoDaPrevia()).toBe('20.00');
    const [{ n: valesAntes }] = (await consultar<{ n: number }>(
      emp.nomeBanco,
      'select count(*)::int as n from vales',
    )) as [{ n: number }];

    // 1ª: R$ 15,00 cabem no a prazo: nada volta, sem resolução nem vale; só a mercadoria entra.
    const primeira = uuidv7();
    const r1 = await devolver(vendaId, {
      id: primeira,
      resolucao: null,
      itens: [{ itemVendaId: item!.id, quantidade: '3' }],
    });
    expect(r1.status, JSON.stringify(r1.body)).toBe(200);
    expect(r1.body).toMatchObject({
      devolucao: 'parcial',
      devolucaoGravada: {
        trocaId: primeira,
        valorTotal: '15.00',
        valorADevolver: '0.00',
        valorAPrazoAbatido: '15.00',
        resolucao: 'dinheiro',
        jaExistia: false,
      },
      valeEmitido: null,
    });
    expect(await trocaGravada(primeira)).toMatchObject({
      resolucao: 'dinheiro',
      valor_total: '15.00',
      vale_id: null,
    });
    const [criar1] = await auditorias('trocas', primeira);
    expect(criar1!.descricao).toContain('R$ 15,00 abatidos do a prazo');
    expect(criar1!.depois).toMatchObject({
      valor_a_devolver: '0.00',
      valor_a_prazo: '20.00',
      valor_a_prazo_abatido: '15.00',
      pendente_fase_4: { forma: null, valor: null, a_prazo_abatido: '15.00' },
    });
    // A repetição do mesmo pedido, mesmo com outra resolução (não há valor a resolver), devolve a gravada.
    const rep = await devolver(vendaId, {
      id: primeira,
      resolucao: 'vale_troca',
      itens: [{ itemVendaId: item!.id, quantidade: '3' }],
    });
    expect(rep.status, JSON.stringify(rep.body)).toBe(200);
    expect(rep.body.devolucaoGravada).toMatchObject({ jaExistia: true, valorADevolver: '0.00' });
    expect(await saldo(prod)).toBe(13);
    expect(await aPrazoDaPrevia()).toBe('5.00');

    // 2ª: R$ 20,00, os R$ 5,00 que faltam abatem e R$ 15,00 voltam; sem a resolução é 422 sem nada gravado.
    const segunda = uuidv7();
    const corpo2 = { id: segunda, itens: [{ itemVendaId: item!.id, quantidade: '4' }] };
    const semResolucao = await devolver(vendaId, { ...corpo2, resolucao: null });
    expect(semResolucao.status, JSON.stringify(semResolucao.body)).toBe(422);
    expect(semResolucao.body.campos).toHaveProperty('resolucao');
    expect(await trocaGravada(segunda)).toBeUndefined();
    const r2 = await devolver(vendaId, { ...corpo2, resolucao: 'vale_troca' });
    expect(r2.status, JSON.stringify(r2.body)).toBe(200);
    expect(r2.body.devolucaoGravada).toMatchObject({
      valorTotal: '20.00',
      valorADevolver: '15.00',
      valorAPrazoAbatido: '5.00',
      resolucao: 'vale_troca',
    });
    expect(r2.body.valeEmitido).toMatchObject({ valor: '15.00', tipo: 'vale_troca' });
    expect(await valeGravado(r2.body.valeEmitido.id as string)).toMatchObject({
      saldo: '15.00',
      status: 'ativo',
    });
    const [criar2] = await auditorias('trocas', segunda);
    expect(criar2!.depois).toMatchObject({ valor_a_devolver: '15.00', valor_a_prazo_abatido: '5.00' });
    expect(await aPrazoDaPrevia()).toBe('0.00');
    // O detalhe da troca mostra o abatido.
    const det = await amb.http().get(`/api/vendas/trocas/${segunda}`).set(bearer());
    expect(det.status, JSON.stringify(det.body)).toBe(200);
    expect(det.body).toMatchObject({ valorTotal: '20.00', valorAPrazoAbatido: '5.00' });

    // Cancelar a 1ª: os R$ 15,00 dela voltam ao a prazo (a 2ª continua com os R$ 5,00).
    const c1 = await cancelarDevolucao(vendaId, primeira);
    expect(c1.status, JSON.stringify(c1.body)).toBe(200);
    const canc1 = (await auditorias('trocas', primeira)).find((a) => a.acao !== 'criar')!;
    expect(canc1.descricao).toContain('R$ 15,00 voltam ao a prazo da venda');
    expect(canc1.depois).toMatchObject({ valor_a_prazo_abatido_desfeito: '15.00' });
    expect(await aPrazoDaPrevia()).toBe('15.00');
    // Uma 3ª de R$ 10,00 agora só abate (não usa o abatimento da cancelada duas vezes).
    const terceira = uuidv7();
    const r3 = await devolver(vendaId, {
      id: terceira,
      resolucao: null,
      itens: [{ itemVendaId: item!.id, quantidade: '2' }],
    });
    expect(r3.status, JSON.stringify(r3.body)).toBe(200);
    expect(r3.body.devolucaoGravada).toMatchObject({ valorADevolver: '0.00', valorAPrazoAbatido: '10.00' });
    expect(await aPrazoDaPrevia()).toBe('5.00');
    // O Vendas geral › Trocas traz o abatido de cada devolução viva (a 1ª, cancelada, fica fora do relatório).
    const dia = (d: number) => new Date(Date.now() + d * 86_400_000).toISOString().slice(0, 10);
    const rel = await amb
      .http()
      .get('/api/relatorios/vendas-geral')
      .query({ tipo: 'trocas', dataInicial: dia(-2), dataFinal: dia(2), lojaIds: loja })
      .set(bearer());
    expect(rel.status, JSON.stringify(rel.body)).toBe(200);
    const linhas = (
      rel.body.itens as Array<{ id: string; valorDevolvido: string; valorAPrazoAbatido: string | null }>
    )
      .filter((t) => [primeira, segunda, terceira].includes(t.id))
      .map((t) => [t.id, t.valorDevolvido, t.valorAPrazoAbatido]);
    expect(linhas.sort()).toEqual(
      [
        [segunda, '20.00', '5.00'],
        [terceira, '10.00', '10.00'],
      ].sort(),
    );

    // Canceladas todas (o vale da 2ª intacto é cancelado junto), o a prazo inteiro volta, e o cancelamento da venda
    // devolve só o à vista (total − a prazo), como antes de qualquer devolução.
    for (const t of [segunda, terceira]) {
      const c = await cancelarDevolucao(vendaId, t);
      expect(c.status, JSON.stringify(c.body)).toBe(200);
    }
    expect(await aPrazoDaPrevia()).toBe('20.00');
    expect(await saldo(prod)).toBe(10);
    const [{ n: valesDepois }] = (await consultar<{ n: number }>(
      emp.nomeBanco,
      "select count(*)::int as n from vales where status <> 'cancelado'",
    )) as [{ n: number }];
    expect(valesDepois).toBeLessThanOrEqual(valesAntes);
    const cv = await amb.http().get(`/api/vendas/${vendaId}/cancelamento`).set(bearer());
    expect(cv.status, JSON.stringify(cv.body)).toBe(200);
    expect(cv.body).toMatchObject({ podeCancelar: true, valorADevolver: '30.00', exigeFormaDevolucao: true });
  });

  it('a venda do caixa (PDV) continua devolvendo o valor inteiro: a prévia sem a prazo', async () => {
    const p = await novoPonto();
    const { v } = await vendaFechada(p, 'CERV DEVOLUCAO PDV SEM A PRAZO', [
      { quantidade: '2.000', preco: '5.0000' },
    ]);
    const pr = await previa(v.vendas.id);
    expect(pr.status, JSON.stringify(pr.body)).toBe(200);
    expect(pr.body.valorAPrazo).toBe('0.00');
    const r = await devolver(v.vendas.id, {
      itens: [{ itemVendaId: v.itens_venda[0]!.id, quantidade: '1' }],
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.devolucaoGravada).toMatchObject({
      valorTotal: '5.00',
      valorADevolver: '5.00',
      valorAPrazoAbatido: '0.00',
      resolucao: 'dinheiro',
    });
  });
});

describe('devolução no ERP e o caixa (F3-B59; D245)', () => {
  it('sessão aberta e cancelamento parado no caixa bloqueiam; o caixa 0.13.0 pede o "Estou ciente"', async () => {
    const p = await novoPonto();
    const produto = await criarProduto('CERV BLOQUEIO DEV ERP');
    await entrada([{ produto, quantidade: '20' }]);
    const v = venda(p, [{ produto, quantidade: '2.000', preco: '5.0000' }]);
    await aplicar(p, 'venda.finalizada', v);
    const item = v.itens_venda[0]!;
    const corpo = { itens: [{ itemVendaId: item.id, quantidade: '1' }] };

    const aberta = await previa(v.vendas.id);
    expect(aberta.body).toMatchObject({
      podeDevolver: false,
      bloqueio: { codigo: 'sessao_aberta', mensagem: expect.stringContaining('faça a troca no caixa') },
    });
    expect((await devolver(v.vendas.id, corpo)).status).toBe(422);
    await fecharSessao(p);

    await terminalEmDia(p, { pendentes: [v.vendas.id] });
    expect((await previa(v.vendas.id)).body.bloqueio).toMatchObject({
      codigo: 'cancelamento_pendente_no_caixa',
    });
    expect((await devolver(v.vendas.id, corpo)).status).toBe(422);

    await terminalEmDia(p, { versao: '0.13.0' });
    expect((await previa(v.vendas.id)).body.avisos).toEqual([
      expect.objectContaining({ codigo: 'versao_sem_status', exigeConfirmacao: true }),
    ]);
    const semCiente = await devolver(v.vendas.id, corpo);
    expect(semCiente.status, JSON.stringify(semCiente.body)).toBe(409);
    expect(semCiente.body.detalhes).toMatchObject({ codigo: 'CONFIRMAR_AVISOS' });
    expect(await devolvido(item.id)).toBe('0.000');
    const ciente = await devolver(v.vendas.id, { ...corpo, confirmarAvisos: true });
    expect(ciente.status, JSON.stringify(ciente.body)).toBe(200);
    expect(await devolvido(item.id)).toBe('1.000');
  });

  it('duas devoluções ao mesmo tempo da última unidade: uma grava, a outra é recusada', async () => {
    const p = await novoPonto();
    const { produto, v } = await vendaFechada(p, 'CERV CONCORRENTE DEV ERP', [
      { quantidade: '1.000', preco: '5.0000' },
    ]);
    const corpo = { itens: [{ itemVendaId: v.itens_venda[0]!.id, quantidade: '1' }] };
    const [r1, r2] = await Promise.all([devolver(v.vendas.id, corpo), devolver(v.vendas.id, corpo)]);
    expect([r1.status, r2.status].sort()).toEqual([200, 422]);
    expect(await devolvido(v.itens_venda[0]!.id)).toBe('1.000');
    expect(await saldo(produto)).toBe(20);
  });

  it('a troca offline no caixa depois da devolução no ERP passa do vendido e alerta; o cancelamento do caixa depois estorna só o resto', async () => {
    const p = await novoPonto();
    const { produto, v } = await vendaFechada(p, 'CERV OFFLINE DEV ERP', [
      { quantidade: '3.000', preco: '5.0000' },
    ]);
    const item = v.itens_venda[0]!;
    const id = uuidv7();
    expect(
      (await devolver(v.vendas.id, { id, itens: [{ itemVendaId: item.id, quantidade: '2' }] })).status,
    ).toBe(200);
    expect(await saldo(produto)).toBe(19);

    // O caixa (que não sabia) troca 2 numa sessão nova: passa do vendido, aplica e alerta.
    await abrirSessao(p);
    const t = trocaDoCaixa(p, v, [{ n: 0, quantidade: '2.000', valor: '10.00' }]);
    await aplicar(p, 'troca.registrada', t);
    const alertas = await consultar<{ tipo: string }>(
      emp.nomeBanco,
      'select tipo from alertas where registro_id = $1',
      [t.trocas.id],
    );
    expect(alertas.map((a) => a.tipo)).toContain(ALERTA_TROCA_ACIMA_DO_VENDIDO);
    expect(await devolvido(item.id)).toBe('3.000');
    // As 2 do caixa entram (o físico voltou: a que passa do vendido ao custo médio, como a D283), com o alerta.
    const saldoDepoisDaTroca = await saldo(produto);
    expect(saldoDepoisDaTroca).toBe(21);

    // O cancelamento do caixa chega depois: estorna só o que não voltou (nada), com o alerta da venda trocada.
    const r = await aplicar(p, 'venda.cancelada', cancelamentoDoCaixa(p, v));
    expect(r).toMatchObject({ alertas: expect.arrayContaining(['CANCELAMENTO_DE_VENDA_COM_TROCA']) });
    expect(await saldo(produto)).toBe(saldoDepoisDaTroca);
    // A devolução do ERP da venda cancelada depois dela não se cancela mais.
    const c = await cancelarDevolucao(v.vendas.id, id);
    expect(c.status, JSON.stringify(c.body)).toBe(422);
    expect(c.body.detalhes).toMatchObject({ codigo: 'venda_cancelada' });
    // A troca do caixa não se cancela por aqui.
    expect((await cancelarDevolucao(v.vendas.id, t.trocas.id)).status).toBe(422);
  });
});

describe('o vale-troca da devolução no ERP (F3-B59; D230)', () => {
  it('os dígitos uma vez, fora da auditoria e do log; aceito no caixa com o código certo; reservado ou usado não se cancela', async () => {
    const p = await novoPonto();
    const { produto, v } = await vendaFechada(p, 'CERV VALE DEV ERP', [
      { quantidade: '2.000', preco: '5.0000' },
    ]);
    const item = v.itens_venda[0]!;
    const id = uuidv7();
    const inicioLog = log.length;
    const r = await devolver(v.vendas.id, {
      id,
      resolucao: 'vale_troca',
      itens: [{ itemVendaId: item.id, quantidade: '2' }],
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const emitido = r.body.valeEmitido as { id: string; codigo: string; conferencia: string; tipo: string };
    expect(emitido).toMatchObject({ valor: '10.00', tipo: 'vale_troca', lojaNome: 'Loja 1 - Centro' });
    expect(emitido.conferencia).toMatch(/^\d{4}$/);
    expect(emitido.codigo).toMatch(/^VC0100\d{8}$/);
    expect(await valeGravado(emitido.id)).toMatchObject({
      tipo: 'vale_troca',
      status: 'ativo',
      saldo: '10.00',
      origem_tipo: 'troca',
      origem_id: id,
      terminal_emissao_id: null,
    });
    expect(await movimentosVale(emitido.id)).toEqual([{ tipo: 'emissao', valor: '10.00', troca_id: id }]);
    expect(await trocaGravada(id)).toMatchObject({ resolucao: 'vale_troca', vale_id: emitido.id });

    const auds = [...(await auditorias('trocas', id)), ...(await auditorias('vales', emitido.id))];
    expect(auds.map((a) => a.acao)).toEqual(['criar', 'criar']);
    expect(JSON.stringify(auds)).not.toMatch(digitosSoltos(emitido.conferencia));
    semCampoConferencia(JSON.stringify(auds));
    expect(log.length).toBeGreaterThan(inicioLog);
    expect(log.slice(inicioLog).join('\n')).not.toMatch(digitosSoltos(emitido.conferencia));
    semCampoConferencia(log.slice(inicioLog).join('\n'));
    // A repetição não emite outro vale nem repete os dígitos.
    const de = await devolver(v.vendas.id, {
      id,
      resolucao: 'vale_troca',
      itens: [{ itemVendaId: item.id, quantidade: '2' }],
    });
    expect(de.status).toBe(200);
    expect(de.body.valeEmitido).toBeNull();
    expect(JSON.stringify(de.body)).not.toMatch(digitosSoltos(emitido.conferencia));

    // No caixa: o código errado recusado, o certo reserva; com a reserva ativa a devolução não se cancela.
    const outro = await novoPonto();
    errosConferenciaVale.limpar();
    const errada = emitido.conferencia === '9999' ? '0000' : '9999';
    expect((await reservar(outro, emitido.id, '10.00', errada)).status).toBe(422);
    errosConferenciaVale.limpar();
    const reserva = await reservar(outro, emitido.id, '10.00', emitido.conferencia);
    expect(reserva.status, JSON.stringify(reserva.body)).toBe(201);
    const reservado = await cancelarDevolucao(v.vendas.id, id);
    expect(reservado.status, JSON.stringify(reservado.body)).toBe(409);
    expect(reservado.body.detalhes).toMatchObject({ codigo: 'vale_reservado' });

    // A venda paga com o vale baixa o saldo; usado, a devolução não se cancela.
    const produto2 = await criarProduto('CERV PAGA COM VALE DEV ERP');
    await entrada([{ produto: produto2, quantidade: '5' }]);
    const paga = venda(
      outro,
      [{ produto: produto2, quantidade: '2.000', preco: '5.0000' }],
      pagaComVale(emitido.id),
    );
    await aplicar(outro, 'venda.finalizada', paga, 3);
    expect(await valeGravado(emitido.id)).toMatchObject({ status: 'utilizado', saldo: '0.00' });
    const usado = await cancelarDevolucao(v.vendas.id, id);
    expect(usado.status, JSON.stringify(usado.body)).toBe(409);
    expect(usado.body.detalhes).toMatchObject({ codigo: 'vale_usado' });
    expect(await saldo(produto)).toBe(20);
  });

  it('com o vale intacto, o cancelamento da devolução cancela o vale e estorna o estoque', async () => {
    const p = await novoPonto();
    const { produto, v } = await vendaFechada(p, 'CERV VALE CANCELA DEV ERP', [
      { quantidade: '1.000', preco: '8.0000' },
    ]);
    const id = uuidv7();
    const r = await devolver(v.vendas.id, {
      id,
      resolucao: 'vale_troca',
      itens: [{ itemVendaId: v.itens_venda[0]!.id, quantidade: '1' }],
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const valeId = (r.body.valeEmitido as { id: string }).id;
    const c = await cancelarDevolucao(v.vendas.id, id);
    expect(c.status, JSON.stringify(c.body)).toBe(200);
    expect(c.body).toMatchObject({ devolucao: 'nenhuma' });
    expect(await valeGravado(valeId)).toMatchObject({ status: 'cancelado', saldo: '0.00' });
    expect(await movimentosVale(valeId)).toEqual([
      { tipo: 'emissao', valor: '8.00', troca_id: id },
      { tipo: 'cancelamento', valor: '-8.00', troca_id: id },
    ]);
    expect((await auditorias('vales', valeId)).map((a) => a.acao)).toEqual(['criar', 'cancelar']);
    expect(await saldo(produto)).toBe(19);
  });

  it('o vale usado em parte e depois cancelado em Vendas › Vales: a devolução não se cancela (409 vale_usado)', async () => {
    const p = await novoPonto();
    const { produto, v } = await vendaFechada(p, 'CERV VALE USADO CANCELADO DEV ERP', [
      { quantidade: '2.000', preco: '5.0000' },
    ]);
    const item = v.itens_venda[0]!;
    const id = uuidv7();
    const r = await devolver(v.vendas.id, {
      id,
      resolucao: 'vale_troca',
      itens: [{ itemVendaId: item.id, quantidade: '2' }],
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const valeId = (r.body.valeEmitido as { id: string }).id;
    // R$ 6,00 dos 10,00 usados numa venda de outro caixa; o resto do vale cancelado na tela Vales.
    const outro = await novoPonto();
    const produto2 = await criarProduto('CERV PAGA EM PARTE COM VALE DEV ERP');
    await entrada([{ produto: produto2, quantidade: '5' }]);
    const paga = venda(
      outro,
      [{ produto: produto2, quantidade: '1.000', preco: '6.0000' }],
      pagaComVale(valeId),
    );
    await aplicar(outro, 'venda.finalizada', paga, 3);
    expect(await valeGravado(valeId)).toMatchObject({ status: 'ativo', saldo: '4.00' });
    const cv = await amb
      .http()
      .post(`/api/vales/${valeId}/cancelar`)
      .set(bearer())
      .send({ motivo: 'Cliente desistiu do resto do vale' });
    expect(cv.status, JSON.stringify(cv.body)).toBe(200);
    expect(await valeGravado(valeId)).toMatchObject({ status: 'cancelado', saldo: '0.00' });

    const c = await cancelarDevolucao(v.vendas.id, id);
    expect(c.status, JSON.stringify(c.body)).toBe(409);
    expect(c.body.detalhes).toMatchObject({ codigo: 'vale_usado' });
    expect(c.body.mensagem).toContain('R$ 6,00');
    // Nada mudou: a mercadoria fica na loja e a devolução continua registrada.
    expect(await saldo(produto)).toBe(20);
    expect(await devolvido(item.id)).toBe('2.000');
    expect(await trocaGravada(id)).toMatchObject({ status: 'registrada' });
    expect((await movimentosDaTroca(id)).map((m) => m.tipo_movimento)).toEqual(['DEVOLUCAO_ERP']);
  });

  it('o cliente do vale acima de pdv.vale_exige_cliente_acima: sem ele 422 sem nada gravado; com ele, o vale e a troca no nome dele', async () => {
    const p = await novoPonto();
    const { produto, v } = await vendaFechada(p, 'CERV VALE CLIENTE DEV ERP', [
      { quantidade: '2.000', preco: '5.0000' },
    ]);
    const item = v.itens_venda[0]!;
    await consultar(
      emp.nomeBanco,
      `insert into configuracoes (escopo, loja_id, chave, valor) values ('loja', $1, 'pdv.vale_exige_cliente_acima', '"5.00"')`,
      [loja],
    );
    try {
      expect((await previa(v.vendas.id)).body.vale).toMatchObject({
        exigeClienteAcima: '5.00',
        clienteId: null,
      });
      const id = uuidv7();
      const corpo = { id, resolucao: 'vale_troca', itens: [{ itemVendaId: item.id, quantidade: '2' }] };
      const semCliente = await devolver(v.vendas.id, corpo);
      expect(semCliente.status, JSON.stringify(semCliente.body)).toBe(422);
      expect(semCliente.body.campos).toHaveProperty('clienteValeId');
      // Recusada antes do estoque: nem troca, nem movimento, nem vale.
      expect(await trocaGravada(id)).toBeUndefined();
      expect(await movimentosDaTroca(id)).toEqual([]);
      expect(await devolvido(item.id)).toBe('0.000');
      expect(await saldo(produto)).toBe(18);
      expect(
        await consultar(emp.nomeBanco, "select 1 from vales where origem_tipo = 'troca' and origem_id = $1", [
          id,
        ]),
      ).toHaveLength(0);
      const [cliente] = await consultar<{ id: string }>(
        emp.nomeBanco,
        "insert into pessoas (nome, tipo) values ('CLIENTE DO VALE DA DEVOLUCAO', 'PF') returning id",
      );
      // O mesmo id da recusa (nada foi gravado), agora com o cliente do vale.
      const comCliente = await devolver(v.vendas.id, { ...corpo, clienteValeId: cliente!.id });
      expect(comCliente.status, JSON.stringify(comCliente.body)).toBe(200);
      const emitido = comCliente.body.valeEmitido as { id: string; pessoaNome: string | null };
      expect(emitido.pessoaNome).toBe('CLIENTE DO VALE DA DEVOLUCAO');
      const [gravada] = await consultar<{ cliente_id: string | null; pessoa_id: string | null }>(
        emp.nomeBanco,
        `select t.cliente_id, va.pessoa_id from trocas t join vales va on va.id = t.vale_id where t.id = $1`,
        [id],
      );
      // A venda não tem cliente: a troca fica com o do vale (o Produtos x Clientes lê o `CLIENTE_TROCA` dela).
      expect(gravada).toEqual({ cliente_id: cliente!.id, pessoa_id: cliente!.id });
    } finally {
      await consultar(
        emp.nomeBanco,
        "delete from configuracoes where chave = 'pdv.vale_exige_cliente_acima' and loja_id = $1",
        [loja],
      );
    }
  });
});

describe('relatórios e Dashboard (F3-B59; D221)', () => {
  it('a devolução abate pelo dia dela, e a cancelada deixa de abater', async () => {
    const p = await novoPonto(loja3, 3);
    const produto = await criarProduto('CERV RELATORIO DEV ERP');
    const [{ estoque_id: estoque3 }] = (await consultar<{ estoque_id: string }>(
      emp.nomeBanco,
      'select estoque_id from lojas where id = $1',
      [loja3],
    )) as [{ estoque_id: string }];
    await entrada([{ produto, quantidade: '10' }], estoque3);
    const v = venda(p, [{ produto, quantidade: '2.000', preco: '7.0000' }]);
    await aplicar(p, 'venda.finalizada', v);
    await fecharSessao(p);
    const id = uuidv7();
    expect(
      (await devolver(v.vendas.id, { id, itens: [{ itemVendaId: v.itens_venda[0]!.id, quantidade: '1' }] }))
        .status,
    ).toBe(200);
    expect(await saldo(produto, tipoPadrao, estoque3)).toBe(9);

    const periodo = { dataInicial: daquiDias(-3), dataFinal: daquiDias(3), lojaIds: loja3 };
    const geral = async () => {
      const r = await amb.http().get('/api/relatorios/vendas-geral').query(periodo).set(bearer());
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      return r.body.resumo as { devolvido: string; trocas: number };
    };
    const painel = async () => {
      const r = await amb.http().get('/api/dashboard').query({ lojaId: loja3 }).set(bearer());
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      return r.body.vendas as { devolvido: string; porLoja: Array<{ devolvidoDia: string }> };
    };
    expect(await geral()).toMatchObject({ devolvido: '7.00', trocas: 1 });
    expect(await painel()).toMatchObject({ devolvido: '7.00', porLoja: [{ devolvidoDia: '7.00' }] });

    expect((await cancelarDevolucao(v.vendas.id, id)).status).toBe(200);
    expect(await geral()).toMatchObject({ devolvido: '0.00', trocas: 0 });
    expect(await painel()).toMatchObject({ devolvido: '0.00', porLoja: [{ devolvidoDia: '0.00' }] });
    expect(await saldo(produto, tipoPadrao, estoque3)).toBe(8);
  });
});

describe('permissões (D244)', () => {
  it('sem vendas.cancelar é 403; só com vendas.cancelar a prévia responde e a gravação é 403; loja não permitida é 403', async () => {
    const p = await novoPonto();
    const { v } = await vendaFechada(p, 'CERV PERMISSAO DEV ERP', [{ quantidade: '2.000', preco: '5.0000' }]);
    const item = v.itens_venda[0]!;
    const corpo = { itens: [{ itemVendaId: item.id, quantidade: '1' }] };
    const soVer = await usuarioCom(['vendas.ver']);
    const soCancelar = await usuarioCom(['vendas.cancelar']);
    const outraLoja = await usuarioCom(['vendas.ver', 'vendas.cancelar'], [loja2]);
    expect((await previa(v.vendas.id, soVer)).status).toBe(403);
    expect((await devolver(v.vendas.id, corpo, soVer)).status).toBe(403);
    expect((await previa(v.vendas.id, soCancelar)).status).toBe(200);
    const semVer = await devolver(v.vendas.id, corpo, soCancelar);
    expect(semVer.status).toBe(403);
    expect(semVer.body).not.toHaveProperty('itens');
    expect((await previa(v.vendas.id, outraLoja)).status).toBe(403);
    expect((await devolver(v.vendas.id, corpo, outraLoja)).status).toBe(403);
    expect((await previa(uuidv7())).status).toBe(404);
    expect((await devolver(uuidv7(), corpo)).status).toBe(404);
    expect(await devolvido(item.id)).toBe('0.000');

    const id = uuidv7();
    expect((await devolver(v.vendas.id, { ...corpo, id })).status).toBe(200);
    expect((await cancelarDevolucao(v.vendas.id, id, soVer)).status).toBe(403);
    expect((await cancelarDevolucao(v.vendas.id, id, outraLoja)).status).toBe(403);
    expect((await cancelarDevolucao(uuidv7(), id)).status).toBe(404);
    expect(await devolvido(item.id)).toBe('1.000');
  });
});

describe('o razão e o recalcular-saldos (F2-B2)', () => {
  it('no fim da suíte, a cadeia fecha e o recálculo dá a mesma projeção', async () => {
    expect(await conferirRazaoDasEmpresas(amb.bancoControle)).toBeGreaterThan(0);
    const dona = await conectar(emp.nomeBanco);
    try {
      expect(projecaoIdentica(await verificarSaldos(dona))).toBe(true);
    } finally {
      await dona.end();
    }
  });
});
