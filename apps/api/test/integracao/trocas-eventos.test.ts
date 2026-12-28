/**
 * Troca na nuvem com a venda de origem conhecida (Fase 3, F3-B43; SYNC 9.16, 10.1, 14.4; MD 3.13.1; PDV 23; D93, D213,
 * D218, D219; README da API › decisão 269), pelo push real: o vale-troca parcial e depois o restante em dinheiro (o
 * valor líquido com o desconto rateado, a entrada `TROCA_PDV` ao custo da saída, a devolução parcial e a total, o
 * reenvio sem efeito e o divergente); a avaria direto no tipo avaria; o combo (cada componente volta); o item com
 * complemento e o produzido (só o valor volta, D93, D218); a linha de casco forjada (o vazio e o `TROCA_COM_CASCO`); duas
 * trocas concorrentes do mesmo item em caixas diferentes (a segunda passa do vendido, aplica e alerta; a projeção
 * `vendas_status_pdv` para o caixa da venda); a saída em FEFO devolvida aos lotes dela e o cancelamento posterior que
 * estorna só o resto (os lotes voltam ao que eram); a troca imediata com o vale usado na venda nova (o restante no mesmo
 * vale, a venda nova ligada, nos dois sentidos da chegada); o código do vale repetido (`VALE_CODIGO_DUPLICADO` e
 * "Aplicar com novo código"); a Definição de pronto (o vale-troca de uma loja usado na outra, com o estoque e o caixa
 * certos); a troca sem venda de origem (custo médio, sem lote); a recusa do item de outra venda; a troca no caixa de
 * uma venda feita no ERP (F3-B57, `VENDA_ERP` com o lote escolhido: volta ao mesmo lote, ao custo da saída, sem o alerta
 * de origem desconhecida). A troca fora da ordem
 * (F3-B44; SYNC 9.16, 10.4; D216, D217, D220; README da API › decisão 270): a troca antes da venda de outro caixa (o
 * custo médio sem lote, o `TROCA_ORIGEM_DESCONHECIDA`, o acerto quando a venda chega e, cancelada inteira pelo caixa
 * dela, o desvio por lote aceito e o `CANCELAMENTO_DE_VENDA_COM_TROCA`); a troca depois do cancelamento pelo ERP e pelo
 * caixa (sem a entrada que o estorno já deu; o excedente da D283 entra); o complemento do item trocado no estorno; a
 * troca sem venda de origem em dinheiro. No fim, o razão idêntico ao recálculo.
 * Cada teste usa caixas e produtos próprios: roda sozinho (`-t`) e em qualquer ordem.
 */
import { createHash, generateKeyPairSync, type KeyObject } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { CONTRATOS_EVENTOS, jcs, montarCodigoVale, respostaPushSchema, type Ativar } from '@genesis/shared';
import { uuidv7 } from 'uuidv7';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { versoesSchemaAceitas } from '../../src/sync/eventos.js';
import { consultar, criarAmbiente, criarLoja, type Ambiente, type EmpresaTeste } from './ambiente.js';
import { conferirRazaoDasEmpresas } from './razao.js';

const FIXTURES = new URL('../../../../packages/shared/testes/sync/', import.meta.url);
const ATIVAR = JSON.parse(readFileSync(new URL('ativar.requisicao.json', FIXTURES), 'utf8')) as Ativar;
/** Um resumo da conferência no formato aceito (vetor de `vale.codigo.vetores.json`). */
const RESUMO = 'pbkdf2-sha256$100000$AAECAwQFBgcICQoLDA0ODw$ikJeRxkRQc7UOPfs4DsxnbzhKgJRKFj4QIXFxhkGzJY';

let amb: Ambiente;
let emp: EmpresaTeste;
let loja: string;
let loja2: string;
let estoqueLoja: string;
let estoqueLoja2: string;
let tokenAdmin: string;
let operador: string;
let dinheiro: string;
let credito: string;
let un: string;
let tipoPadrao: string;
let tipoAvaria: string;
let tipoVazio: string;

type Payload = Record<string, unknown>;

const spki = (k: KeyObject) => k.export({ type: 'spki', format: 'der' }).toString('base64');
const bearer = () => ({ Authorization: `Bearer ${tokenAdmin}` });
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

/** Aplica um evento e exige `aplicado`; devolve o resultado. */
async function aplicar(p: Ponto, tipo: keyof typeof CONTRATOS_EVENTOS, payload: Payload, versao = 1) {
  const [r] = await pushOk(p, [evento(p, tipo, payload, versao)]);
  expect(r, JSON.stringify(r)).toMatchObject({ status: 'aplicado' });
  return r!.resultado!;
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
    vale: 0,
    sessao: uuidv7(),
  };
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
  return p;
}

interface ItemSpec {
  produto: string;
  quantidade: string;
  /** Preço unitário (4 casas). */
  preco: string;
  /** Desconto rateado no item (2 casas). */
  desconto?: string;
  extra?: Payload;
}

/** Uma venda finalizada (há 1 h, salvo `finalizadaEm`) com os itens dados, paga em dinheiro (ou com os `pagamentos` dados). */
function venda(
  p: Ponto,
  itens: ItemSpec[],
  opcoes: {
    pagamentos?: (vendaId: string, total: string) => Payload[];
    complementos?: Payload[];
    finalizadaEm?: string;
  } = {},
) {
  const id = uuidv7();
  const numero = ++p.venda;
  const finalizada = opcoes.finalizadaEm ?? horasAtras(1);
  const linhas = itens.map((i, n) => {
    const bruto = Number(i.quantidade) * Number(i.preco);
    const liquido = bruto - Number(i.desconto ?? '0');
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
      valor_bruto: d2(bruto),
      desconto_rateado: i.desconto ?? '0.00',
      valor_liquido: d2(liquido),
      incluido_em: finalizada,
      componentes_estoque: [] as Payload[],
      ...i.extra,
    };
  });
  const bruto = d2(linhas.reduce((s, l) => s + Number(l.valor_bruto), 0));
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
      subtotal_bruto: bruto,
      desconto_total: d2(Number(bruto) - Number(total)),
      total,
      iniciada_em: finalizada,
      finalizada_em: finalizada,
    },
    itens_venda: linhas,
    itens_venda_complementos: opcoes.complementos ?? [],
    pagamentos_venda: opcoes.pagamentos?.(id, total) ?? [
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
type ItemVendido = Venda['itens_venda'][number];

/** Pagamento em vale (a venda v3, F3-B42) de `valor` com o vale dado. */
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

interface ItemTrocado {
  /** O item da venda de origem; sem ele, a troca é sem venda de origem (D92). */
  origem?: ItemVendido;
  produto?: string;
  quantidade: string;
  valor: string;
  destino?: 'estoque' | 'avaria';
  lote_id?: string | null;
}

/** `troca.registrada` da venda `v` (ou sem venda de origem), na resolução dada, com o próximo vale do caixa. */
function troca(
  p: Ponto,
  v: Venda | null,
  itens: ItemTrocado[],
  resolucao: 'vale_troca' | 'troca_imediata' | 'dinheiro',
  opcoes: { codigoVale?: string; motivo?: string } = {},
) {
  const id = uuidv7();
  const ocorrida = horasAtras(0.5);
  const total = d2(itens.reduce((s, i) => s + Number(i.valor), 0));
  const comVale = resolucao !== 'dinheiro';
  const valeId = comVale ? uuidv7() : null;
  const movimentoCaixaId = comVale ? null : uuidv7();
  return {
    trocas: {
      id,
      ...linhaDoPonto(p),
      sessao_caixa_id: p.sessao,
      venda_origem_id: v?.vendas.id ?? null,
      sem_venda_origem: v === null,
      cliente_id: null,
      operador_id: operador,
      autorizado_por_id: operador,
      motivo: opcoes.motivo ?? 'Embalagem danificada',
      resolucao,
      valor_total: total,
      vale_id: valeId,
      venda_nova_id: null,
      movimento_caixa_id: movimentoCaixaId,
      documento_fiscal_id: null,
      ocorrida_em: ocorrida,
      status: 'registrada',
    },
    itens_troca: itens.map((i, n) => ({
      id: uuidv7(),
      troca_id: id,
      sequencia: n + 1,
      item_venda_origem_id: i.origem?.id ?? null,
      produto_id: i.origem?.produto_id ?? i.produto!,
      variacao_id: null,
      lote_id: i.lote_id ?? null,
      quantidade: i.quantidade,
      valor_unitario: (Number(i.valor) / Number(i.quantidade)).toFixed(4),
      valor_total: i.valor,
      destino: i.destino ?? 'estoque',
      motivo: null,
    })),
    vales: comVale
      ? [
          {
            id: valeId!,
            codigo: opcoes.codigoVale ?? montarCodigoVale(p.lojaCodigo, p.numero, ++p.vale),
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
        ]
      : [],
    movimentos_vale: comVale
      ? [
          {
            id: uuidv7(),
            vale_id: valeId!,
            tipo: 'emissao',
            valor: total,
            venda_id: null,
            pagamento_venda_id: null,
            troca_id: id,
            terminal_id: p.terminal,
            usuario_id: operador,
            ocorrido_em: ocorrida,
          },
        ]
      : [],
    movimentos_caixa: comVale
      ? []
      : [
          {
            id: movimentoCaixaId!,
            sessao_caixa_id: p.sessao,
            ...linhaDoPonto(p),
            tipo: 'devolucao_troca',
            forma_pagamento_id: null,
            valor: total,
            operador_id: operador,
            quem_retira_usuario_id: null,
            quem_retira_nome: null,
            observacao: 'Devolução da troca',
            inf_adicionais: null,
            ocorrido_em: ocorrida,
            autorizado_por_id: operador,
            troca_id: id,
          },
        ],
  };
}

async function criarProduto(nome: string, corpo: Record<string, unknown> = {}): Promise<string> {
  const r = await amb
    .http()
    .post('/api/produtos')
    .set(bearer())
    .send({ unidadeId: un, precoVenda: '5', precoCusto: '2', nome, ...corpo });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body.id as string;
}

/** Entrada por acerto (efetivado agora), ao custo dado, no estoque dado; com `loteId`, no lote. */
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
    produto_id: string;
    tipo_movimento: string;
    tipo_estoque_id: string;
    lote_id: string | null;
    quantidade: string;
    custo_unitario: string;
    documento_item_id: string;
  }>(
    emp.nomeBanco,
    `select produto_id, tipo_movimento, tipo_estoque_id, lote_id, quantidade::text, custo_unitario::text,
            documento_item_id
       from movimentos_estoque where documento_tipo = 'troca' and documento_id = $1
      order by produto_id, lote_id nulls last, quantidade`,
    [trocaId],
  );

async function itemVendido(id: string) {
  const [i] = await consultar<{ quantidade_devolvida: string }>(
    emp.nomeBanco,
    'select quantidade_devolvida::text from itens_venda where id = $1',
    [id],
  );
  return i!.quantidade_devolvida;
}

async function devolucaoDaVenda(id: string) {
  const [v] = await consultar<{ devolucao: string }>(
    emp.nomeBanco,
    'select devolucao from vendas where id = $1',
    [id],
  );
  return v!.devolucao;
}

async function vale(id: string) {
  const [v] = await consultar<{
    codigo: string;
    saldo: string;
    status: string;
    conferencia_hash: string | null;
  }>(emp.nomeBanco, 'select codigo, saldo::text, status, conferencia_hash from vales where id = $1', [id]);
  return v;
}

const movimentosVale = (valeId: string) =>
  consultar<{ tipo: string; valor: string; troca_id: string | null; venda_id: string | null }>(
    emp.nomeBanco,
    'select tipo, valor::text, troca_id, venda_id from movimentos_vale where vale_id = $1 order by ocorrido_em, id',
    [valeId],
  );

async function trocaGravada(id: string) {
  const [t] = await consultar<{
    codigo: number;
    origem: string;
    resolucao: string;
    valor_total: string;
    vale_id: string | null;
    venda_nova_id: string | null;
    movimento_caixa_id: string | null;
    status: string;
  }>(
    emp.nomeBanco,
    `select codigo, origem, resolucao, valor_total::text, vale_id, venda_nova_id, movimento_caixa_id, status
       from trocas where id = $1`,
    [id],
  );
  return t;
}

async function loteDoItemTroca(id: string) {
  const [i] = await consultar<{ lote_id: string | null }>(
    emp.nomeBanco,
    'select lote_id from itens_troca where id = $1',
    [id],
  );
  return i!.lote_id;
}

const alertasDaTroca = (tipo: string, trocaId: string) =>
  consultar<{ severidade: string; mensagem: string; dados: Payload }>(
    emp.nomeBanco,
    `select severidade, mensagem, dados from alertas where tipo = $1 and registro_id = $2`,
    [tipo, trocaId],
  );

const statusDoEvento = async (eventoId: string) =>
  (
    await consultar<{ id: string; status: string; erro_codigo: string | null; resultado: Payload | null }>(
      emp.nomeBanco,
      'select id, status, erro_codigo, resultado from eventos_recebidos where evento_id = $1',
      [eventoId],
    )
  )[0]!;

/**
 * Forma A (SYNC 9.9 A) no caixa: devolvida em dinheiro, com o `estorno_venda` do total na gaveta; com `transferido`
 * ("Cancelar e refazer", PDV 18.3), o pagamento passa para a venda refeita e nada sai da gaveta.
 */
function cancelamentoDoCaixa(
  p: Ponto,
  v: Venda,
  estorno: 'dinheiro_devolvido' | 'transferido' = 'dinheiro_devolvido',
) {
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
      estorno,
    })),
    movimentos_caixa: (estorno === 'transferido' ? [] : [null]).map(() => ({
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
    })),
    transacoes_tef: [] as Payload[],
  };
}

beforeAll(async () => {
  amb = await criarAmbiente();
  emp = await amb.criarEmpresa();
  await consultar(amb.bancoControle, 'update empresas set limite_terminais = 60 where codigo = $1', [
    emp.codigo,
  ]);
  loja = await criarLoja(emp.nomeBanco, 1, 'Loja 1 - Centro');
  loja2 = await criarLoja(emp.nomeBanco, 2, 'Loja 2 - Bairro');
  await consultar(
    emp.nomeBanco,
    `insert into caixas (loja_id, numero, descricao, sistema)
     select $1, 0, 'ERP', true where not exists (select 1 from caixas where loja_id = $1 and numero = 0)`,
    [loja],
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
  [{ id: credito }] = (await consultar<{ id: string }>(
    emp.nomeBanco,
    "select id from formas_pagamento where tipo_forma = 'cartao_credito' and excluido_em is null order by ordem limit 1",
  )) as [{ id: string }];
  const estoques = await consultar<{ id: string; estoque_id: string }>(
    emp.nomeBanco,
    'select id, estoque_id from lojas where id = any($1::uuid[])',
    [[loja, loja2]],
  );
  estoqueLoja = estoques.find((e) => e.id === loja)!.estoque_id;
  estoqueLoja2 = estoques.find((e) => e.id === loja2)!.estoque_id;
  const tipos = await consultar<{ id: string; padrao: boolean; chave_sistema: string | null }>(
    emp.nomeBanco,
    'select id, padrao, chave_sistema from tipos_estoque where excluido_em is null',
  );
  tipoPadrao = tipos.find((t) => t.padrao)!.id;
  tipoAvaria = tipos.find((t) => t.chave_sistema === 'avaria')!.id;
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

describe('troca.registrada com a venda de origem conhecida (F3-B43; SYNC 9.16)', () => {
  it('entra em versoes_schema na v1 desde o F3-B53 (release R4)', () => {
    expect(versoesSchemaAceitas()['troca.registrada']).toEqual([1]);
  });

  it('vale-troca parcial e o restante em dinheiro: o líquido com o desconto, a entrada ao custo da saída, a devolução parcial e a total; o reenvio sem efeito', async () => {
    const p = await novoPonto();
    const prod = await criarProduto('CERV LATA TROCA PARCIAL');
    await entrada([{ produto: prod, quantidade: '10', custo: '2.40' }]);
    // 3 a R$ 5,00 com R$ 1,50 de desconto rateado: o líquido unitário é R$ 4,50.
    const v = venda(p, [{ produto: prod, quantidade: '3.000', preco: '5.0000', desconto: '1.50' }]);
    await aplicar(p, 'venda.finalizada', v);
    const item = v.itens_venda[0]!;
    expect(await saldo(prod)).toBe(7);

    const t1 = troca(p, v, [{ origem: item, quantidade: '1.000', valor: '4.50' }], 'vale_troca');
    const ev1 = evento(p, 'troca.registrada', t1);
    const [r1] = await pushOk(p, [ev1]);
    const valeId = t1.vales[0]!.id;
    expect(r1, JSON.stringify(r1)).toMatchObject({
      status: 'aplicado',
      resultado: {
        troca_id: t1.trocas.id,
        resolucao: 'vale_troca',
        valor_total: '4.50',
        movimentos: 1,
        devolucao: 'parcial',
        vale_id: valeId,
        codigo_vale: t1.vales[0]!.codigo,
        saldo: '4.50',
      },
    });
    expect(await trocaGravada(t1.trocas.id)).toMatchObject({
      origem: 'pdv',
      resolucao: 'vale_troca',
      valor_total: '4.50',
      vale_id: valeId,
      venda_nova_id: null,
      status: 'registrada',
    });
    expect((await trocaGravada(t1.trocas.id))!.codigo).toBeGreaterThan(0);
    // O vale nasce dentro do evento (nenhum vale.emitido), com a emissão ligada à troca.
    expect(await vale(valeId)).toMatchObject({ saldo: '4.50', status: 'ativo', conferencia_hash: RESUMO });
    expect(await movimentosVale(valeId)).toEqual([
      { tipo: 'emissao', valor: '4.50', troca_id: t1.trocas.id, venda_id: null },
    ]);
    // A entrada `TROCA_PDV` no vendável, ao custo da saída (o médio de quando vendeu), no estoque da loja.
    expect(await movimentosDaTroca(t1.trocas.id)).toMatchObject([
      {
        tipo_movimento: 'TROCA_PDV',
        tipo_estoque_id: tipoPadrao,
        quantidade: '1.000',
        custo_unitario: '2.4000',
      },
    ]);
    expect(await saldo(prod)).toBe(8);
    expect(await itemVendido(item.id)).toBe('1.000');
    expect(await devolucaoDaVenda(v.vendas.id)).toBe('parcial');
    // A troca do próprio terminal da venda não cria a projeção (o caixa já sabe).
    expect(
      await consultar(emp.nomeBanco, 'select 1 from vendas_status_pdv where id = $1', [v.vendas.id]),
    ).toHaveLength(0);
    const [aud] = await consultar<{ acao: string; descricao: string }>(
      emp.nomeBanco,
      "select acao, descricao from auditoria where entidade = 'trocas' and registro_id = $1",
      [t1.trocas.id],
    );
    expect(aud).toMatchObject({ acao: 'criar' });
    expect(aud!.descricao).toContain(t1.vales[0]!.codigo);

    // O PDV gerou o evento de novo: sem efeito. O mesmo id com outro conteúdo: divergente.
    const [deNovo] = await pushOk(p, [evento(p, 'troca.registrada', t1)]);
    expect(deNovo).toMatchObject({ status: 'aplicado', resultado: { ja_existia: true } });
    expect(await movimentosDaTroca(t1.trocas.id)).toHaveLength(1);
    expect(await saldo(prod)).toBe(8);
    const outro = structuredClone(t1);
    outro.itens_troca[0]!.destino = 'avaria';
    const [divergente] = await pushOk(p, [evento(p, 'troca.registrada', outro)]);
    expect(divergente).toMatchObject({ status: 'rejeitado', erro: { codigo: 'AGREGADO_DIVERGENTE' } });

    // O restante (2 × R$ 4,50) em dinheiro: a saída da gaveta da troca, e a venda fica devolvida por inteiro.
    const t2 = troca(p, v, [{ origem: item, quantidade: '2.000', valor: '9.00' }], 'dinheiro');
    expect(await aplicar(p, 'troca.registrada', t2)).toMatchObject({
      devolucao: 'total',
      movimentos_caixa: 1,
      movimentos: 1,
    });
    const [caixa] = await consultar<{ tipo: string; valor: string; troca_id: string }>(
      emp.nomeBanco,
      'select tipo, valor::text, troca_id from movimentos_caixa where id = $1',
      [t2.movimentos_caixa[0]!.id],
    );
    expect(caixa).toEqual({ tipo: 'devolucao_troca', valor: '9.00', troca_id: t2.trocas.id });
    expect(await trocaGravada(t2.trocas.id)).toMatchObject({
      movimento_caixa_id: t2.movimentos_caixa[0]!.id,
      vale_id: null,
    });
    expect(await itemVendido(item.id)).toBe('3.000');
    expect(await devolucaoDaVenda(v.vendas.id)).toBe('total');
    expect(await saldo(prod)).toBe(10);
    // Dentro do vendido e do líquido: nenhum alerta de troca acima do vendido.
    expect(await alertasDaTroca('TROCA_ACIMA_DO_VENDIDO', t2.trocas.id)).toHaveLength(0);
  });

  it('avaria: a entrada vai direto ao tipo avaria, sem passar pelo vendável', async () => {
    const p = await novoPonto();
    const prod = await criarProduto('CERV AMASSADA');
    await entrada([{ produto: prod, quantidade: '5' }]);
    const v = venda(p, [{ produto: prod, quantidade: '2.000', preco: '5.0000' }]);
    await aplicar(p, 'venda.finalizada', v);
    const t = troca(
      p,
      v,
      [{ origem: v.itens_venda[0]!, quantidade: '1.000', valor: '5.00', destino: 'avaria' }],
      'vale_troca',
    );
    await aplicar(p, 'troca.registrada', t);
    expect(await movimentosDaTroca(t.trocas.id)).toMatchObject([
      {
        tipo_movimento: 'TROCA_PDV',
        tipo_estoque_id: tipoAvaria,
        quantidade: '1.000',
        custo_unitario: '2.0000',
      },
    ]);
    expect(await saldo(prod)).toBe(3);
    expect(await saldo(prod, tipoAvaria)).toBe(1);
  });

  it('combo: cada componente volta pelo custo da saída dele', async () => {
    const p = await novoPonto();
    const whisky = await criarProduto('WHISKY TROCA', { precoCusto: '80', precoVenda: '99,90' });
    const gelo = await criarProduto('GELO TROCA', { precoCusto: '1', precoVenda: '4,50' });
    const combo = await criarProduto('COMBO TROCA', {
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
    ]);
    const grupo = uuidv7();
    const doCombo = (componente: string) => ({
      origem_preco: 'kit_rateio',
      kit_grupo_id: grupo,
      kit_produto_id: combo,
      kit_descricao: 'COMBO TROCA',
      kit_quantidade: '1.000',
      kit_preco_unitario: '100.0000',
      kit_componente_id: posicao(componente),
    });
    const v = venda(p, [
      { produto: whisky, quantidade: '1.000', preco: '90.0000', extra: doCombo(whisky) },
      { produto: gelo, quantidade: '2.000', preco: '5.0000', extra: doCombo(gelo) },
    ]);
    await aplicar(p, 'venda.finalizada', v);
    const t = troca(
      p,
      v,
      [
        { origem: v.itens_venda[0]!, quantidade: '1.000', valor: '90.00' },
        { origem: v.itens_venda[1]!, quantidade: '2.000', valor: '10.00' },
      ],
      'vale_troca',
    );
    expect(await aplicar(p, 'troca.registrada', t)).toMatchObject({ movimentos: 2, devolucao: 'total' });
    const custos = Object.fromEntries(
      (await movimentosDaTroca(t.trocas.id)).map((m) => [m.produto_id, [m.quantidade, m.custo_unitario]]),
    );
    expect(custos).toEqual({ [whisky]: ['1.000', '80.0000'], [gelo]: ['2.000', '1.1000'] });
    expect([await saldo(whisky), await saldo(gelo)]).toEqual([3, 10]);
  });

  it('item com complemento e produzido: só o item que tem saldo volta; o complemento e a ficha devolvem só o valor', async () => {
    const p = await novoPonto();
    const porcao = await criarProduto('PORCAO CONGELADA TROCA');
    const molho = await criarProduto('MOLHO TROCA');
    const limao = await criarProduto('LIMAO TROCA');
    // A ficha calculada no caixa (`componentes_estoque`) faz do item um produzido: baixa os insumos, não o produto.
    const caipirinha = await criarProduto('CAIPIRINHA TROCA');
    await entrada([
      { produto: porcao, quantidade: '5' },
      { produto: molho, quantidade: '5' },
      { produto: limao, quantidade: '5' },
    ]);
    const complemento = await complementoDe(porcao, molho);
    const v = venda(
      p,
      [
        { produto: porcao, quantidade: '1.000', preco: '20.0000' },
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
      ],
      {},
    );
    v.itens_venda_complementos = [
      {
        id: uuidv7(),
        item_venda_id: v.itens_venda[0]!.id,
        complemento_id: complemento,
        grupo_nome: 'Molhos',
        descricao: 'MOLHO TROCA',
        quantidade: '1.000',
        preco_adicional: '0.0000',
        componentes_estoque: [],
      },
    ];
    await aplicar(p, 'venda.finalizada', v, 2);
    expect([await saldo(porcao), await saldo(molho), await saldo(limao)]).toEqual([4, 4, 3]);
    const t = troca(
      p,
      v,
      [
        { origem: v.itens_venda[0]!, quantidade: '1.000', valor: '20.00' },
        { origem: v.itens_venda[1]!, quantidade: '1.000', valor: '15.00' },
      ],
      'vale_troca',
    );
    expect(await aplicar(p, 'troca.registrada', t)).toMatchObject({ movimentos: 1, devolucao: 'total' });
    // A porção volta; o molho do complemento e o limão da caipirinha não (D93, D218), mas o valor sim.
    expect([await saldo(porcao), await saldo(molho), await saldo(limao)]).toEqual([5, 4, 3]);
    expect(await movimentosDaTroca(t.trocas.id)).toMatchObject([{ produto_id: porcao, quantidade: '1.000' }]);
    expect(await vale(t.vales[0]!.id)).toMatchObject({ saldo: '35.00' });
    expect([await itemVendido(v.itens_venda[0]!.id), await itemVendido(v.itens_venda[1]!.id)]).toEqual([
      '1.000',
      '1.000',
    ]);
  });

  it('linha de casco forjada: aplica, com a entrada no vasilhame_vazio, e abre o TROCA_COM_CASCO', async () => {
    const p = await novoPonto();
    const casco = await criarProduto('CASCO TROCA', {
      tipo: 'vasilhame',
      precoVenda: '1,50',
      precoCusto: '1',
    });
    const cheio = await criarProduto('CERV RETORNAVEL TROCA', {
      vasilhameProdutoId: casco,
      vasilhameQuantidade: 1,
    });
    await entrada([
      { produto: cheio, quantidade: '5' },
      { produto: casco, quantidade: '5', custo: '1' },
    ]);
    const cheioId = uuidv7();
    const v = venda(p, [
      { produto: cheio, quantidade: '1.000', preco: '5.0000', extra: { id: cheioId } },
      { produto: casco, quantidade: '1.000', preco: '1.5000', extra: { vasilhame_item_origem_id: cheioId } },
    ]);
    await aplicar(p, 'venda.finalizada', v);
    const t = troca(p, v, [{ origem: v.itens_venda[1]!, quantidade: '1.000', valor: '1.50' }], 'vale_troca');
    const r = await aplicar(p, 'troca.registrada', t);
    expect(r.alertas).toEqual(['TROCA_COM_CASCO']);
    expect(await movimentosDaTroca(t.trocas.id)).toMatchObject([
      { produto_id: casco, tipo_estoque_id: tipoVazio, quantidade: '1.000' },
    ]);
    expect(await saldo(casco, tipoVazio)).toBe(1);
    expect(await saldo(casco)).toBe(4);
    expect(await alertasDaTroca('TROCA_COM_CASCO', t.trocas.id)).toMatchObject([{ severidade: 'aviso' }]);
    // O casco devolvido conta no item (o cancelamento depois não o estorna de novo); a venda não fica "total" só pelo casco.
    expect(await itemVendido(v.itens_venda[1]!.id)).toBe('1.000');
    expect(await devolucaoDaVenda(v.vendas.id)).toBe('parcial');
  });

  it('duas trocas do mesmo item ao mesmo tempo em caixas diferentes: a segunda passa do vendido, aplica e alerta; a projeção desce ao caixa da venda', async () => {
    const pVenda = await novoPonto();
    const pA = await novoPonto();
    const pB = await novoPonto();
    const prod = await criarProduto('CERV TROCA CONCORRENTE');
    await entrada([{ produto: prod, quantidade: '10' }]);
    const v = venda(pVenda, [{ produto: prod, quantidade: '2.000', preco: '5.0000' }]);
    await aplicar(pVenda, 'venda.finalizada', v);
    const item = v.itens_venda[0]!;
    const tA = troca(pA, v, [{ origem: item, quantidade: '2.000', valor: '10.00' }], 'vale_troca');
    const tB = troca(pB, v, [{ origem: item, quantidade: '2.000', valor: '10.00' }], 'vale_troca');
    const [[rA], [rB]] = await Promise.all([
      pushOk(pA, [evento(pA, 'troca.registrada', tA)]),
      pushOk(pB, [evento(pB, 'troca.registrada', tB)]),
    ]);
    expect([rA!.status, rB!.status]).toEqual(['aplicado', 'aplicado']);
    // O devolvido fica no vendido; o alerta é de quem chegou por último. Quem põe as duas em fila aqui é a 7300001 do
    // push (`fn_trava_versao`, antes do `aplicar`); a trava da venda (`for update`) vale contra quem escreve fora do
    // push (o cancelamento pelo ERP) e não é exercitada por este teste.
    expect(await itemVendido(item.id)).toBe('2.000');
    const comAlerta = [rA, rB].filter((r) => (r!.resultado!.alertas as string[] | undefined)?.length);
    expect(comAlerta).toHaveLength(1);
    expect(comAlerta[0]!.resultado!.alertas).toEqual(['TROCA_ACIMA_DO_VENDIDO']);
    const segunda = comAlerta[0] === rA ? tA : tB;
    const [alerta] = await alertasDaTroca('TROCA_ACIMA_DO_VENDIDO', segunda.trocas.id);
    expect(alerta!.dados).toMatchObject({
      venda_id: v.vendas.id,
      itens: [
        { item_venda_origem_id: item.id, motivo: 'quantidade', vendido: '2.000', devolvido_antes: '2.000' },
      ],
    });
    // A mercadoria das duas entrou (10 − 2 + 2 + 2): a que passou, sem lote, ao custo da saída.
    expect(await saldo(prod)).toBe(12);
    // As trocas são de outros terminais: a projeção desce pelo caixa da venda, com a devolução total.
    const [proj] = await consultar<{
      caixa_id: string;
      terminal_id: string;
      devolucao: string;
      status: string;
    }>(
      emp.nomeBanco,
      'select caixa_id, terminal_id, devolucao, status from vendas_status_pdv where id = $1',
      [v.vendas.id],
    );
    expect(proj).toEqual({
      caixa_id: pVenda.caixa,
      terminal_id: pVenda.terminal,
      devolucao: 'total',
      status: 'finalizada',
    });
  });

  it('acima do líquido do item (dentro da quantidade): aplica, alerta com o motivo valor e o devolvido fica no vendido', async () => {
    const p = await novoPonto();
    const prod = await criarProduto('CERV TROCA ACIMA DO LIQUIDO');
    await entrada([{ produto: prod, quantidade: '10' }]);
    // 2 a R$ 5,00 com R$ 1,00 de desconto rateado: o líquido do item é R$ 9,00.
    const v = venda(p, [{ produto: prod, quantidade: '2.000', preco: '5.0000', desconto: '1.00' }]);
    await aplicar(p, 'venda.finalizada', v);
    const item = v.itens_venda[0]!;
    const t1 = troca(p, v, [{ origem: item, quantidade: '1.000', valor: '4.50' }], 'vale_troca');
    expect(await aplicar(p, 'troca.registrada', t1)).not.toHaveProperty('alertas');
    // A segunda unidade a R$ 5,00 (o preço cheio): 4,50 + 5,00 passa dos 9,00 pagos pelo item.
    const t2 = troca(p, v, [{ origem: item, quantidade: '1.000', valor: '5.00' }], 'vale_troca');
    expect(await aplicar(p, 'troca.registrada', t2)).toMatchObject({ alertas: ['TROCA_ACIMA_DO_VENDIDO'] });
    const [alerta] = await alertasDaTroca('TROCA_ACIMA_DO_VENDIDO', t2.trocas.id);
    expect(alerta!.dados).toMatchObject({
      venda_id: v.vendas.id,
      itens: [
        {
          item_troca_id: t2.itens_troca[0]!.id,
          item_venda_origem_id: item.id,
          motivo: 'valor',
          vendido: '2.000',
          devolvido_antes: '1.000',
          quantidade: '1.000',
          valor_liquido: '9.00',
          valor_devolvido_antes: '4.50',
          valor: '5.00',
        },
      ],
    });
    expect(await itemVendido(item.id)).toBe('2.000');
    expect(await devolucaoDaVenda(v.vendas.id)).toBe('total');
    // Dentro da quantidade: as duas unidades voltam ao lote e ao custo da saída, nada sem lote a mais.
    expect(await saldo(prod)).toBe(10);
    expect(await alertasDaTroca('TROCA_ACIMA_DO_VENDIDO', t1.trocas.id)).toHaveLength(0);
  });

  it('troca numa loja de uma venda de outra (D94): a entrada vai ao estoque da loja que recebeu, sem o lote da outra loja', async () => {
    const p1 = await novoPonto(loja, 1);
    const p2 = await novoPonto(loja2, 2);
    const prod = await criarProduto('IOGURTE TROCA OUTRA LOJA');
    const [{ id: lote }] = (await consultar<{ id: string }>(
      emp.nomeBanco,
      'insert into produtos_lotes (produto_id, estoque_id, lote, validade) values ($1, $2, $3, $4) returning id',
      [prod, estoqueLoja, 'L1-OUTRA-LOJA', daquiDias(20)],
    )) as [{ id: string }];
    await entrada([{ produto: prod, quantidade: '5', loteId: lote }]);
    // A venda da loja 1 baixa do lote (FEFO); a troca é na loja 2, citando o lote da loja 1 no item.
    const v = venda(p1, [{ produto: prod, quantidade: '3.000', preco: '3.0000' }]);
    await aplicar(p1, 'venda.finalizada', v);
    expect(await saldoLote(lote)).toBe(2);
    const t = troca(
      p2,
      v,
      [{ origem: v.itens_venda[0]!, quantidade: '2.000', valor: '6.00', lote_id: lote }],
      'vale_troca',
    );
    const r = await aplicar(p2, 'troca.registrada', t);
    expect(r).toMatchObject({ movimentos: 1, devolucao: 'parcial' });
    expect(r).not.toHaveProperty('alertas');
    // O lote é do estoque da loja 1: a entrada na loja 2 vai sem lote, ao custo da saída, e o item da troca não o cita.
    expect(await movimentosDaTroca(t.trocas.id)).toMatchObject([
      { lote_id: null, quantidade: '2.000', custo_unitario: '2.0000' },
    ]);
    expect(await loteDoItemTroca(t.itens_troca[0]!.id)).toBeNull();
    expect(await saldo(prod, tipoPadrao, estoqueLoja2)).toBe(2);
    expect(await saldo(prod, tipoPadrao, estoqueLoja)).toBe(2);
    expect(await saldoLote(lote)).toBe(2);
    expect(await itemVendido(v.itens_venda[0]!.id)).toBe('2.000');
  });

  it('lote do item da troca: o desconhecido fica nulo com o LOTE_DESCONHECIDO (deduplicado pelo lote), o de outro produto fica nulo e o certo fica', async () => {
    const p = await novoPonto();
    const prodA = await criarProduto('IOGURTE TROCA LOTE A');
    const prodB = await criarProduto('IOGURTE TROCA LOTE B');
    const [{ id: loteA }] = (await consultar<{ id: string }>(
      emp.nomeBanco,
      'insert into produtos_lotes (produto_id, estoque_id, lote, validade) values ($1, $2, $3, $4) returning id',
      [prodA, estoqueLoja, 'LA-TROCA', daquiDias(20)],
    )) as [{ id: string }];
    await entrada([
      { produto: prodA, quantidade: '5', loteId: loteA },
      { produto: prodB, quantidade: '5' },
    ]);
    const v = venda(p, [
      { produto: prodA, quantidade: '3.000', preco: '3.0000' },
      { produto: prodB, quantidade: '3.000', preco: '3.0000' },
    ]);
    await aplicar(p, 'venda.finalizada', v);
    const [itemA, itemB] = v.itens_venda as [ItemVendido, ItemVendido];
    // O lote certo no A fica; o lote do A citado no B (outro produto) fica nulo, sem alerta (como na venda).
    const t1 = troca(
      p,
      v,
      [
        { origem: itemA, quantidade: '1.000', valor: '3.00', lote_id: loteA },
        { origem: itemB, quantidade: '1.000', valor: '3.00', lote_id: loteA },
      ],
      'vale_troca',
    );
    expect(await aplicar(p, 'troca.registrada', t1)).not.toHaveProperty('alertas');
    expect(await loteDoItemTroca(t1.itens_troca[0]!.id)).toBe(loteA);
    expect(await loteDoItemTroca(t1.itens_troca[1]!.id)).toBeNull();
    // O lote que a nuvem não conhece: a troca é aplicada (a FK não recusa), o item fica sem lote e o alerta abre.
    const desconhecido = uuidv7();
    const t2 = troca(
      p,
      v,
      [{ origem: itemA, quantidade: '1.000', valor: '3.00', lote_id: desconhecido }],
      'vale_troca',
    );
    expect(await aplicar(p, 'troca.registrada', t2)).toMatchObject({ alertas: ['LOTE_DESCONHECIDO'] });
    expect(await loteDoItemTroca(t2.itens_troca[0]!.id)).toBeNull();
    // A entrada segue o lote da venda de origem.
    expect(await movimentosDaTroca(t2.trocas.id)).toMatchObject([{ lote_id: loteA, quantidade: '1.000' }]);
    const [alerta] = await alertasDaTroca('LOTE_DESCONHECIDO', t2.trocas.id);
    expect(alerta).toMatchObject({
      severidade: 'aviso',
      dados: { lote_id: desconhecido, troca_id: t2.trocas.id },
    });
    // O reenvio não abre outro; outra troca com o mesmo lote desconhecido também não (a chave é o lote).
    expect(await aplicar(p, 'troca.registrada', t2)).toMatchObject({ ja_existia: true });
    const t3 = troca(
      p,
      v,
      [{ origem: itemB, quantidade: '1.000', valor: '3.00', lote_id: desconhecido }],
      'vale_troca',
    );
    expect(await aplicar(p, 'troca.registrada', t3)).not.toHaveProperty('alertas');
    expect(await loteDoItemTroca(t3.itens_troca[0]!.id)).toBeNull();
    expect(
      await consultar(
        emp.nomeBanco,
        "select 1 from alertas where tipo = 'LOTE_DESCONHECIDO' and dados ->> 'lote_id' = $1",
        [desconhecido],
      ),
    ).toHaveLength(1);
  });

  it('saída em FEFO: a troca devolve aos lotes da venda, e o cancelamento depois estorna só o resto (os lotes voltam ao que eram)', async () => {
    const p = await novoPonto();
    const prod = await criarProduto('IOGURTE TROCA FEFO');
    const lote = async (nome: string, validade: string) =>
      (
        (await consultar<{ id: string }>(
          emp.nomeBanco,
          'insert into produtos_lotes (produto_id, estoque_id, lote, validade) values ($1, $2, $3, $4) returning id',
          [prod, estoqueLoja, nome, validade],
        )) as [{ id: string }]
      )[0].id;
    const a = await lote('A-TROCA', daquiDias(10));
    const b = await lote('B-TROCA', daquiDias(40));
    await entrada([
      { produto: prod, quantidade: '2', loteId: a },
      { produto: prod, quantidade: '5', loteId: b },
    ]);
    // 4 sem lote: o FEFO baixa 2 de A (vence antes) e 2 de B.
    const v = venda(p, [{ produto: prod, quantidade: '4.000', preco: '3.0000' }]);
    await aplicar(p, 'venda.finalizada', v);
    expect([await saldoLote(a), await saldoLote(b)]).toEqual([0, 3]);
    const t = troca(p, v, [{ origem: v.itens_venda[0]!, quantidade: '3.000', valor: '9.00' }], 'vale_troca');
    await aplicar(p, 'troca.registrada', t);
    expect((await movimentosDaTroca(t.trocas.id)).map((m) => [m.lote_id, m.quantidade]).sort()).toEqual(
      [
        [a, '2.000'],
        [b, '1.000'],
      ].sort(),
    );
    expect([await saldoLote(a), await saldoLote(b)]).toEqual([2, 4]);
    // O cancelamento da venda já trocada (o caixa antigo) estorna só o 1 que sobrou, no lote B, e alerta (F3-B44).
    expect(await aplicar(p, 'venda.cancelada', cancelamentoDoCaixa(p, v))).toMatchObject({
      alertas: expect.arrayContaining(['CANCELAMENTO_DE_VENDA_COM_TROCA']),
    });
    expect([await saldoLote(a), await saldoLote(b)]).toEqual([2, 5]);
    expect(await saldo(prod)).toBe(7);
  });

  it('venda feita no ERP (F3-B57, `VENDA_ERP`) com o lote escolhido: a troca no caixa devolve ao mesmo lote e ao custo da saída, sem o alerta de origem', async () => {
    const p = await novoPonto();
    const prod = await criarProduto('CERV LATA TROCA VENDA ERP');
    const lote = async (nome: string, validade: string) =>
      (
        (await consultar<{ id: string }>(
          emp.nomeBanco,
          'insert into produtos_lotes (produto_id, estoque_id, lote, validade) values ($1, $2, $3, $4) returning id',
          [prod, estoqueLoja, nome, validade],
        )) as [{ id: string }]
      )[0].id;
    const a = await lote('A-ERP', daquiDias(10));
    const b = await lote('B-ERP', daquiDias(40));
    await entrada([
      { produto: prod, quantidade: '5', custo: '2.40', loteId: a },
      { produto: prod, quantidade: '5', custo: '2.40', loteId: b },
    ]);
    // A venda do ERP (caixa 0, sem terminal) escolhe o lote B (o FEFO tiraria do A).
    const rascunho = await amb.http().post('/api/vendas').set(bearer()).send({ lojaId: loja });
    expect(rascunho.status, JSON.stringify(rascunho.body)).toBe(201);
    const fin = await amb
      .http()
      .post(`/api/vendas/${rascunho.body.id}/finalizar`)
      .set(bearer())
      .send({
        versao: rascunho.body.versao,
        itens: [{ produtoId: prod, quantidade: '3', loteId: b }],
        pagamentos: [{ formaPagamentoId: dinheiro, valor: '15.00' }],
      });
    expect(fin.status, JSON.stringify(fin.body)).toBe(200);
    expect(fin.body).toMatchObject({ status: 'finalizada', numeroCaixa: 0 });
    expect([await saldoLote(a), await saldoLote(b)]).toEqual([5, 2]);
    const [item] = await consultar<{ id: string; produto_id: string }>(
      emp.nomeBanco,
      'select id, produto_id from itens_venda where venda_id = $1 and excluido_em is null',
      [fin.body.id],
    );
    // A venda de origem é a do ERP: o caixa a acha pelo código (`L01-C00-…`, a busca da troca).
    const origem = { vendas: { id: fin.body.id as string } } as unknown as Venda;
    const t = troca(
      p,
      origem,
      [{ origem: item as unknown as ItemVendido, quantidade: '2.000', valor: '10.00' }],
      'vale_troca',
    );
    await aplicar(p, 'troca.registrada', t);
    expect(await movimentosDaTroca(t.trocas.id)).toMatchObject([
      { tipo_movimento: 'TROCA_PDV', lote_id: b, quantidade: '2.000', custo_unitario: '2.4000' },
    ]);
    expect([await saldoLote(a), await saldoLote(b)]).toEqual([5, 4]);
    expect(await itemVendido(item!.id)).toBe('2.000');
    expect(await devolucaoDaVenda(fin.body.id)).toBe('parcial');
    expect(await alertasDaTroca('TROCA_ORIGEM_DESCONHECIDA', t.trocas.id)).toHaveLength(0);
    expect(await alertasDaTroca('TROCA_ACIMA_DO_VENDIDO', t.trocas.id)).toHaveLength(0);
  });

  it('troca imediata: a venda nova paga com o vale, o restante fica no mesmo vale e a venda nova fica ligada (nos dois sentidos da chegada)', async () => {
    const p = await novoPonto();
    const prod = await criarProduto('CERV TROCA IMEDIATA');
    const outro = await criarProduto('CERV SABOR NOVO');
    await entrada([
      { produto: prod, quantidade: '10' },
      { produto: outro, quantidade: '10' },
    ]);
    const v = venda(p, [{ produto: prod, quantidade: '2.000', preco: '4.5000' }]);
    await aplicar(p, 'venda.finalizada', v);
    const t = troca(
      p,
      v,
      [{ origem: v.itens_venda[0]!, quantidade: '2.000', valor: '9.00' }],
      'troca_imediata',
    );
    const valeId = t.vales[0]!.id;
    expect(await aplicar(p, 'troca.registrada', t)).not.toHaveProperty('venda_nova_id');
    const nova = venda(p, [{ produto: outro, quantidade: '1.000', preco: '6.0000' }], {
      pagamentos: pagaComVale(valeId),
      finalizadaEm: horasAtras(0.25),
    });
    expect(await aplicar(p, 'venda.finalizada', nova, 3)).toMatchObject({
      vales: { utilizacoes: 1 },
      trocas_imediatas: 1,
    });
    // Uma emissão só (a da troca) e a utilização da venda nova: o restante é o saldo do mesmo vale.
    expect(await movimentosVale(valeId)).toEqual([
      { tipo: 'emissao', valor: '9.00', troca_id: t.trocas.id, venda_id: null },
      { tipo: 'utilizacao', valor: '-6.00', troca_id: null, venda_id: nova.vendas.id },
    ]);
    expect(await vale(valeId)).toMatchObject({ saldo: '3.00', status: 'ativo' });
    expect(await trocaGravada(t.trocas.id)).toMatchObject({ venda_nova_id: nova.vendas.id });
    expect(
      await consultar(emp.nomeBanco, "select 1 from vales where origem_tipo = 'troca' and origem_id = $1", [
        t.trocas.id,
      ]),
    ).toHaveLength(1);

    // O outro sentido: a venda nova chega antes da troca (a troca estava parada): o pagamento fica pendente e a troca,
    // quando chega, lança a utilização e liga a venda nova.
    const v2 = venda(p, [{ produto: prod, quantidade: '1.000', preco: '8.0000' }]);
    await aplicar(p, 'venda.finalizada', v2);
    const t2 = troca(
      p,
      v2,
      [{ origem: v2.itens_venda[0]!, quantidade: '1.000', valor: '8.00' }],
      'troca_imediata',
    );
    const vale2 = t2.vales[0]!.id;
    const nova2 = venda(p, [{ produto: outro, quantidade: '1.000', preco: '8.0000' }], {
      pagamentos: pagaComVale(vale2),
      finalizadaEm: horasAtras(0.25),
    });
    expect(await aplicar(p, 'venda.finalizada', nova2, 3)).toMatchObject({
      vales: { pendentes: 1 },
      alertas: ['VALE_DESCONHECIDO'],
    });
    expect(await aplicar(p, 'troca.registrada', t2)).toMatchObject({
      venda_nova_id: nova2.vendas.id,
      utilizacoes_pendentes: 1,
      saldo: '0.00',
    });
    expect(await vale(vale2)).toMatchObject({ saldo: '0.00', status: 'utilizado' });
    expect(await trocaGravada(t2.trocas.id)).toMatchObject({ venda_nova_id: nova2.vendas.id });
    const [pendente] = await consultar<{ resolvido_em: Date | null }>(
      emp.nomeBanco,
      "select resolvido_em from alertas where tipo = 'VALE_DESCONHECIDO' and dados ->> 'vale_id' = $1",
      [vale2],
    );
    expect(pendente!.resolvido_em).not.toBeNull();
  });

  it('troca imediata com "Cancelar e refazer" da venda nova: a venda refeita passa a ser a venda nova da troca', async () => {
    const p = await novoPonto();
    const prod = await criarProduto('CERV TROCA IMEDIATA REFEITA');
    const outro = await criarProduto('CERV SABOR REFEITO');
    await entrada([
      { produto: prod, quantidade: '10' },
      { produto: outro, quantidade: '10' },
    ]);
    const v = venda(p, [{ produto: prod, quantidade: '2.000', preco: '4.5000' }]);
    await aplicar(p, 'venda.finalizada', v);
    const t = troca(
      p,
      v,
      [{ origem: v.itens_venda[0]!, quantidade: '2.000', valor: '9.00' }],
      'troca_imediata',
    );
    const valeId = t.vales[0]!.id;
    await aplicar(p, 'troca.registrada', t);
    const nova = venda(p, [{ produto: outro, quantidade: '1.000', preco: '6.0000' }], {
      pagamentos: pagaComVale(valeId),
      finalizadaEm: horasAtras(0.3),
    });
    expect(await aplicar(p, 'venda.finalizada', nova, 3)).toMatchObject({ trocas_imediatas: 1 });
    expect(await trocaGravada(t.trocas.id)).toMatchObject({ venda_nova_id: nova.vendas.id });
    // O operador cancela a venda nova e a refaz: o pagamento no vale passa para a refeita (`transferido_de_id`).
    await aplicar(p, 'venda.cancelada', cancelamentoDoCaixa(p, nova, 'transferido'));
    const refeita = venda(p, [{ produto: outro, quantidade: '1.000', preco: '6.0000' }], {
      pagamentos: pagaComVale(valeId),
      finalizadaEm: horasAtras(0.2),
    });
    (refeita.pagamentos_venda[0] as Payload).transferido_de_id = nova.pagamentos_venda[0]!.id;
    expect(await aplicar(p, 'venda.finalizada', refeita, 3)).toMatchObject({
      vales: { utilizacoes: 1, transferidas: 1 },
      trocas_imediatas: 1,
    });
    // A regra é a primeira venda v3 não cancelada que paga com o vale, qualquer que seja a ordem de chegada.
    expect(await trocaGravada(t.trocas.id)).toMatchObject({ venda_nova_id: refeita.vendas.id });
    expect(await vale(valeId)).toMatchObject({ saldo: '3.00', status: 'ativo' });
  });

  it('código do vale repetido: VALE_CODIGO_DUPLICADO e "Aplicar com novo código" grava a troca com o vale do caixa 00', async () => {
    const p = await novoPonto();
    const prod = await criarProduto('CERV TROCA CODIGO');
    await entrada([{ produto: prod, quantidade: '5' }]);
    const v = venda(p, [{ produto: prod, quantidade: '1.000', preco: '5.0000' }]);
    await aplicar(p, 'venda.finalizada', v);
    // O caixa restaurado de um backup: a troca emite um vale com o código de um vale que já existe.
    const codigo = montarCodigoVale(1, p.numero, ++p.vale);
    await consultar(
      emp.nomeBanco,
      `insert into vales (codigo, tipo, loja_emissao_id, valor_original, saldo, validade, origem_tipo, emitido_em,
                          emitido_por_id)
       values ($1, 'vale_compra', $2, '1.00', '1.00', current_date + 30, 'manual', now(), $3)`,
      [codigo, loja, operador],
    );
    const t = troca(p, v, [{ origem: v.itens_venda[0]!, quantidade: '1.000', valor: '5.00' }], 'vale_troca', {
      codigoVale: codigo,
    });
    const ev = evento(p, 'troca.registrada', t);
    const [r] = await pushOk(p, [ev]);
    expect(r).toMatchObject({ status: 'rejeitado', erro: { codigo: 'VALE_CODIGO_DUPLICADO' } });
    // Nada ficou gravado: nem a troca, nem o estoque, nem o devolvido.
    expect(await trocaGravada(t.trocas.id)).toBeUndefined();
    expect(await itemVendido(v.itens_venda[0]!.id)).toBe('0.000');
    const linha = await statusDoEvento(ev.evento_id);
    const aplicado = await amb
      .http()
      .post(`/api/eventos-recebidos/${linha.id}/aplicar-novo-codigo`)
      .set(bearer());
    expect(aplicado.status, JSON.stringify(aplicado.body)).toBe(200);
    expect(aplicado.body).toMatchObject({ status: 'aplicado', codigoVale: { original: codigo } });
    const novo = (aplicado.body as { codigoVale: { novo: string } }).codigoVale.novo;
    expect(novo.slice(4, 6)).toBe('00');
    expect(await vale(t.vales[0]!.id)).toMatchObject({ codigo: novo, conferencia_hash: null, saldo: '5.00' });
    expect(await trocaGravada(t.trocas.id)).toMatchObject({ vale_id: t.vales[0]!.id });
    expect(await itemVendido(v.itens_venda[0]!.id)).toBe('1.000');
    expect((await statusDoEvento(ev.evento_id)).resultado).toMatchObject({
      codigo_vale: novo,
      codigo_vale_original: codigo,
    });
    // O reenvio com o código antigo não diverge.
    const [reenvio] = await pushOk(p, [evento(p, 'troca.registrada', t)]);
    expect(reenvio).toMatchObject({ status: 'aplicado', resultado: { ja_existia: true, codigo_vale: novo } });
  });

  it('Definição de pronto: vale-troca na loja 1 usado numa venda da loja 2; o estoque e o caixa de cada loja certos', async () => {
    const p1 = await novoPonto(loja, 1);
    const p2 = await novoPonto(loja2, 2);
    const prod = await criarProduto('CERV TROCA OUTRA LOJA');
    await entrada([{ produto: prod, quantidade: '10' }]);
    await entrada([{ produto: prod, quantidade: '10' }], estoqueLoja2);
    const v = venda(p1, [{ produto: prod, quantidade: '3.000', preco: '4.0000' }]);
    await aplicar(p1, 'venda.finalizada', v);
    const t = troca(
      p1,
      v,
      [{ origem: v.itens_venda[0]!, quantidade: '3.000', valor: '12.00' }],
      'vale_troca',
    );
    const valeId = t.vales[0]!.id;
    await aplicar(p1, 'troca.registrada', t);
    // Na loja 2, a venda de 2 unidades paga com o vale da loja 1.
    const nova = venda(p2, [{ produto: prod, quantidade: '2.000', preco: '6.0000' }], {
      pagamentos: pagaComVale(valeId),
    });
    const rNova = await aplicar(p2, 'venda.finalizada', nova, 3);
    expect(rNova).toMatchObject({ vales: { utilizacoes: 1 } });
    // O vale-troca usado numa compra depois não é troca imediata: a troca fica sem a venda nova.
    expect(rNova).not.toHaveProperty('trocas_imediatas');
    expect(await trocaGravada(t.trocas.id)).toMatchObject({ venda_nova_id: null });
    expect(await vale(valeId)).toMatchObject({ saldo: '0.00', status: 'utilizado' });
    // Estoque: a loja 1 voltou ao que era (vendeu 3, recebeu 3 na troca); a loja 2 só vendeu as 2 dela.
    expect(await saldo(prod, tipoPadrao, estoqueLoja)).toBe(10);
    expect(await saldo(prod, tipoPadrao, estoqueLoja2)).toBe(8);
    // Caixa: a troca em vale não tirou dinheiro da gaveta da loja 1; a venda da loja 2 não entrou em dinheiro.
    const gaveta = async (sessao: string) =>
      consultar<{ tipo: string }>(
        emp.nomeBanco,
        "select tipo from movimentos_caixa where sessao_caixa_id = $1 and tipo <> 'abertura'",
        [sessao],
      );
    expect(await gaveta(p1.sessao)).toEqual([]);
    expect(await gaveta(p2.sessao)).toEqual([]);
    const detalhe = await amb.http().get(`/api/sessoes-caixa/${p1.sessao}`).set(bearer());
    expect(detalhe.status, JSON.stringify(detalhe.body)).toBe(200);
    expect(detalhe.body.calculoDinheiro).toMatchObject({ devolucoes: '0.00', vendasDinheiro: '12.00' });
    // A troca na loja 1 de uma venda da loja 1: o vale emitido lá e usado na loja 2 (o movimento leva o terminal dela).
    const [uso] = await consultar<{ terminal_id: string }>(
      emp.nomeBanco,
      "select terminal_id from movimentos_vale where vale_id = $1 and tipo = 'utilizacao'",
      [valeId],
    );
    expect(uso!.terminal_id).toBe(p2.terminal);
  });

  it('sem venda de origem (D92, só vale): a mercadoria entra pelo custo médio atual, sem lote', async () => {
    const p = await novoPonto();
    const prod = await criarProduto('CERV TROCA SEM CUPOM');
    await entrada([{ produto: prod, quantidade: '4', custo: '3' }]);
    const t = troca(p, null, [{ produto: prod, quantidade: '1.000', valor: '5.00' }], 'vale_troca');
    expect(await aplicar(p, 'troca.registrada', t)).toMatchObject({ movimentos: 1 });
    expect(await movimentosDaTroca(t.trocas.id)).toMatchObject([
      { lote_id: null, quantidade: '1.000', custo_unitario: '3.0000' },
    ]);
    expect(await saldo(prod)).toBe(5);
  });

  it('recusa o item que não é da venda de origem (defeito do caixa)', async () => {
    const p = await novoPonto();
    const prod = await criarProduto('CERV TROCA RECUSADA');
    await entrada([{ produto: prod, quantidade: '5' }]);
    const v = venda(p, [{ produto: prod, quantidade: '1.000', preco: '5.0000' }]);
    const outra = venda(p, [{ produto: prod, quantidade: '1.000', preco: '5.0000' }]);
    await aplicar(p, 'venda.finalizada', v);
    await aplicar(p, 'venda.finalizada', outra);
    const deOutra = troca(
      p,
      v,
      [{ origem: outra.itens_venda[0]!, quantidade: '1.000', valor: '5.00' }],
      'dinheiro',
    );
    const [r1] = await pushOk(p, [evento(p, 'troca.registrada', deOutra)]);
    expect(r1).toMatchObject({ status: 'rejeitado', erro: { codigo: 'PAYLOAD_INVALIDO' } });
    expect(await itemVendido(v.itens_venda[0]!.id)).toBe('0.000');
  });
});

/** O caixa fechou a sessão (a nuvem já tem o fechamento): o ERP pode cancelar a venda dela (D112). */
const fecharSessao = (p: Ponto) =>
  consultar(emp.nomeBanco, "update sessoes_caixa set status = 'fechada', fechada_em = now() where id = $1", [
    p.sessao,
  ]);

async function statusPdv(vendaId: string) {
  const [r] = await consultar<{ terminal_id: string; status: string; devolucao: string }>(
    emp.nomeBanco,
    'select terminal_id, status, devolucao from vendas_status_pdv where id = $1',
    [vendaId],
  );
  return r;
}

/** O complemento `vinculado` (baixa 1 por unidade) no grupo obrigatório do `produto`. */
async function complementoDe(produto: string, vinculado: string): Promise<string> {
  const [{ id: grupo }] = (await consultar<{ id: string }>(
    emp.nomeBanco,
    `insert into produtos_grupos_complementos (produto_id, nome, minimo, maximo, obrigatorio)
     values ($1, 'Molhos', 1, 1, true) returning id`,
    [produto],
  )) as [{ id: string }];
  const [{ id }] = (await consultar<{ id: string }>(
    emp.nomeBanco,
    `insert into produtos_complementos (grupo_id, produto_id, preco_adicional, baixa_estoque, quantidade_baixa, ordem)
     values ($1, $2, '0.0000', true, '1.000', 1) returning id`,
    [grupo, vinculado],
  )) as [{ id: string }];
  return id;
}

describe('troca fora da ordem e o acerto posterior (F3-B44; SYNC 9.16, 10.4)', () => {
  it('troca antes da venda de outro caixa: aplica pelo custo médio, sem lote; a venda chega e acerta o devolvido; depois cancelada inteira pelo caixa dela, o desvio por lote aceito e o alerta crítico', async () => {
    const p1 = await novoPonto();
    const p2 = await novoPonto();
    const prod = await criarProduto('IOGURTE TROCA ANTES DA VENDA');
    const lote = async (nome: string, validade: string) =>
      (
        (await consultar<{ id: string }>(
          emp.nomeBanco,
          'insert into produtos_lotes (produto_id, estoque_id, lote, validade) values ($1, $2, $3, $4) returning id',
          [prod, estoqueLoja, nome, validade],
        )) as [{ id: string }]
      )[0].id;
    const a = await lote('A-ANTES', daquiDias(10));
    const b = await lote('B-ANTES', daquiDias(40));
    await entrada([
      { produto: prod, quantidade: '2', loteId: a },
      { produto: prod, quantidade: '5', loteId: b },
    ]);
    // A venda do caixa 1 (sem internet) ainda não chegou; o caixa 2 troca 1 dela com o cupom.
    const v = venda(p1, [{ produto: prod, quantidade: '3.000', preco: '3.0000' }]);
    const t = troca(p2, v, [{ origem: v.itens_venda[0]!, quantidade: '1.000', valor: '3.00' }], 'vale_troca');
    const r = await aplicar(p2, 'troca.registrada', t);
    expect(r).toMatchObject({ origem: 'desconhecida', venda_origem_id: v.vendas.id, movimentos: 1 });
    expect(r.alertas).toContain('TROCA_ORIGEM_DESCONHECIDA');
    expect(r).not.toHaveProperty('devolucao');
    expect(await movimentosDaTroca(t.trocas.id)).toMatchObject([
      { lote_id: null, quantidade: '1.000', custo_unitario: '2.0000' },
    ]);
    expect([await saldo(prod), await saldoLote(a), await saldoLote(b)]).toEqual([8, 2, 5]);
    expect(await alertasDaTroca('TROCA_ORIGEM_DESCONHECIDA', t.trocas.id)).toMatchObject([
      {
        severidade: 'aviso',
        dados: { venda_origem_id: v.vendas.id, itens: [{ item_venda_origem_id: v.itens_venda[0]!.id }] },
      },
    ]);
    expect(await vale(t.vales[0]!.id)).toMatchObject({ saldo: '3.00' });

    // A venda chega (FEFO: 2 de A e 1 de B) e acerta o devolvido; a projeção desce ao caixa 1, que não sabe da troca.
    expect(await aplicar(p1, 'venda.finalizada', v)).toMatchObject({
      trocas_acertadas: { trocas: 1, itens: 1, devolucao: 'parcial' },
    });
    expect(await itemVendido(v.itens_venda[0]!.id)).toBe('1.000');
    expect(await devolucaoDaVenda(v.vendas.id)).toBe('parcial');
    expect(await statusPdv(v.vendas.id)).toEqual({
      terminal_id: p1.terminal,
      status: 'finalizada',
      devolucao: 'parcial',
    });
    expect([await saldo(prod), await saldoLote(a), await saldoLote(b)]).toEqual([5, 0, 4]);

    // O caixa 1 (0.13.0, que não lê a projeção) cancela a venda inteira: estorna só os 2 que não voltaram, e o lote A
    // fica 1 abaixo, com a entrada equivalente sem lote (D217); o total do produto fecha.
    const c = cancelamentoDoCaixa(p1, v);
    const rc = await aplicar(p1, 'venda.cancelada', c);
    expect(rc.alertas).toContain('CANCELAMENTO_DE_VENDA_COM_TROCA');
    expect([await saldo(prod), await saldoLote(a), await saldoLote(b)]).toEqual([7, 1, 5]);
    const [alerta] = await alertasDaTroca('CANCELAMENTO_DE_VENDA_COM_TROCA', v.vendas.id);
    expect(alerta).toMatchObject({
      severidade: 'critico',
      dados: {
        total: '9.00',
        valor_em_dobro: '3.00',
        devolvido_pelo_caixa: { gaveta: '9.00', estornos_por_forma: [], vale: '0.00' },
        trocas: [
          {
            troca_id: t.trocas.id,
            resolucao: 'vale_troca',
            valor_total: '3.00',
            vale_id: t.vales[0]!.id,
            codigo_vale: t.vales[0]!.codigo,
          },
        ],
        itens: [{ item_venda_id: v.itens_venda[0]!.id, vendido: '3.000', devolvido: '1.000' }],
      },
    });
  });

  it('troca chegando depois do cancelamento pelo ERP: o vale sai, a entrada não (o estorno já devolveu) e abre o TROCA_DE_VENDA_CANCELADA', async () => {
    const p1 = await novoPonto();
    const p2 = await novoPonto();
    const prod = await criarProduto('CERV TROCA DEPOIS DO ERP');
    await entrada([{ produto: prod, quantidade: '5' }]);
    const v = venda(p1, [{ produto: prod, quantidade: '2.000', preco: '5.0000' }]);
    await aplicar(p1, 'venda.finalizada', v);
    await fecharSessao(p1);
    const erp = await amb.http().post(`/api/vendas/${v.vendas.id}/cancelar`).set(bearer()).send({
      motivo: 'Venda registrada com erro no caixa',
      formaDevolucao: 'dinheiro_cofre',
      confirmarAvisos: true,
    });
    expect(erp.status, JSON.stringify(erp.body)).toBe(200);
    expect(await saldo(prod)).toBe(5);

    const t = troca(p2, v, [{ origem: v.itens_venda[0]!, quantidade: '1.000', valor: '5.00' }], 'vale_troca');
    const r = await aplicar(p2, 'troca.registrada', t);
    expect(r).toMatchObject({ origem: 'cancelada', movimentos: 0, devolucao: 'parcial' });
    expect(r.alertas).toContain('TROCA_DE_VENDA_CANCELADA');
    expect(await saldo(prod)).toBe(5);
    expect(await movimentosDaTroca(t.trocas.id)).toEqual([]);
    expect(await vale(t.vales[0]!.id)).toMatchObject({ saldo: '5.00', status: 'ativo' });
    expect(await itemVendido(v.itens_venda[0]!.id)).toBe('1.000');
    expect(await alertasDaTroca('TROCA_DE_VENDA_CANCELADA', t.trocas.id)).toMatchObject([
      {
        severidade: 'aviso',
        dados: {
          venda_id: v.vendas.id,
          resolucao: 'vale_troca',
          vale_id: t.vales[0]!.id,
          itens_sem_entrada: [{ item_venda_origem_id: v.itens_venda[0]!.id, quantidade: '1.000' }],
        },
      },
    ]);
    // A projeção desce ao caixa da venda (a troca é de outro terminal), com a venda cancelada.
    expect(await statusPdv(v.vendas.id)).toMatchObject({ status: 'cancelada', devolucao: 'parcial' });
  });

  it('cancelamento pelo caixa e a troca depois (o outro sentido, venda v1 do 0.13.0): sem entrada dentro do vendido; o que passa dele entra (D283)', async () => {
    const p1 = await novoPonto();
    const p2 = await novoPonto();
    const prod = await criarProduto('CERV TROCA DEPOIS DO CAIXA');
    // A venda sai do lote (a 2,50); depois do cancelamento, uma entrada sem lote a 4,50 leva o custo médio a 3,50:
    // o excedente da D283 tem de entrar ao custo da saída e sem o lote dela, não ao médio nem no lote.
    const [{ id: lote }] = (await consultar<{ id: string }>(
      emp.nomeBanco,
      "insert into produtos_lotes (produto_id, estoque_id, lote, validade) values ($1, $2, 'D283', $3) returning id",
      [prod, estoqueLoja, daquiDias(30)],
    )) as [{ id: string }];
    await entrada([{ produto: prod, quantidade: '5', custo: '2.50', loteId: lote }]);
    const v = venda(p1, [{ produto: prod, quantidade: '3.000', preco: '5.0000' }]);
    await aplicar(p1, 'venda.finalizada', v);
    const [saida] = await consultar<{ lote_id: string | null; custo_unitario: string }>(
      emp.nomeBanco,
      `select lote_id, custo_unitario::text from movimentos_estoque
        where documento_tipo = 'venda' and documento_id = $1 and tipo_movimento = 'VENDA_PDV'`,
      [v.vendas.id],
    );
    expect(saida).toEqual({ lote_id: lote, custo_unitario: '2.5000' });
    const rc = await aplicar(p1, 'venda.cancelada', cancelamentoDoCaixa(p1, v));
    expect(rc.alertas ?? []).not.toContain('CANCELAMENTO_DE_VENDA_COM_TROCA');
    expect([await saldo(prod), await saldoLote(lote)]).toEqual([5, 5]);
    await entrada([{ produto: prod, quantidade: '5', custo: '4.50' }]);
    expect(await saldo(prod)).toBe(10);

    const t1 = troca(p2, v, [{ origem: v.itens_venda[0]!, quantidade: '2.000', valor: '10.00' }], 'dinheiro');
    expect(await aplicar(p2, 'troca.registrada', t1)).toMatchObject({ origem: 'cancelada', movimentos: 0 });
    expect(await saldo(prod)).toBe(10);
    // A segunda passa do vendido em 1: o que passou entra, sem lote e ao custo da saída, com os dois alertas.
    const t2 = troca(p2, v, [{ origem: v.itens_venda[0]!, quantidade: '2.000', valor: '10.00' }], 'dinheiro');
    const r2 = await aplicar(p2, 'troca.registrada', t2);
    expect(r2).toMatchObject({ origem: 'cancelada', movimentos: 1, devolucao: 'total' });
    expect(r2.alertas).toEqual(
      expect.arrayContaining(['TROCA_DE_VENDA_CANCELADA', 'TROCA_ACIMA_DO_VENDIDO']),
    );
    expect(await movimentosDaTroca(t2.trocas.id)).toMatchObject([
      { lote_id: null, quantidade: '1.000', custo_unitario: '2.5000' },
    ]);
    expect([await saldo(prod), await saldoLote(lote)]).toEqual([11, 5]);
    expect(await itemVendido(v.itens_venda[0]!.id)).toBe('3.000');
    expect(await alertasDaTroca('TROCA_DE_VENDA_CANCELADA', t2.trocas.id)).toMatchObject([
      { dados: { itens_sem_entrada: [{ quantidade: '1.000' }] } },
    ]);
  });

  it('item com complemento trocado, parcial e total, e depois cancelado: o complemento estorna na proporção do que não voltou', async () => {
    const p = await novoPonto();
    const porcao = await criarProduto('PORCAO TROCA CANCELADA');
    const molho = await criarProduto('MOLHO TROCA CANCELADA');
    await entrada([
      { produto: porcao, quantidade: '10' },
      { produto: molho, quantidade: '10' },
    ]);
    const complemento = await complementoDe(porcao, molho);
    const comMolho = (quantidade: string) => {
      const v = venda(p, [{ produto: porcao, quantidade, preco: '20.0000' }]);
      v.itens_venda_complementos = [
        {
          id: uuidv7(),
          item_venda_id: v.itens_venda[0]!.id,
          complemento_id: complemento,
          grupo_nome: 'Molhos',
          descricao: 'MOLHO TROCA CANCELADA',
          quantidade: '1.000',
          preco_adicional: '0.0000',
          componentes_estoque: [],
        },
      ];
      return v;
    };
    // Parcial: 2 porções com molho (2 molhos baixados); troca 1 porção (só ela volta); o cancelamento estorna 1 porção
    // e 1 molho (antes do F3-B44 voltariam os 2 molhos).
    const v1 = comMolho('2.000');
    await aplicar(p, 'venda.finalizada', v1, 2);
    expect([await saldo(porcao), await saldo(molho)]).toEqual([8, 8]);
    const t1 = troca(
      p,
      v1,
      [{ origem: v1.itens_venda[0]!, quantidade: '1.000', valor: '20.00' }],
      'vale_troca',
    );
    await aplicar(p, 'troca.registrada', t1);
    expect([await saldo(porcao), await saldo(molho)]).toEqual([9, 8]);
    expect((await aplicar(p, 'venda.cancelada', cancelamentoDoCaixa(p, v1))).alertas).toContain(
      'CANCELAMENTO_DE_VENDA_COM_TROCA',
    );
    expect([await saldo(porcao), await saldo(molho)]).toEqual([10, 9]);

    // Total: a porção trocada inteira; o cancelamento não estorna nada (nem a porção nem o molho).
    const v2 = comMolho('1.000');
    await aplicar(p, 'venda.finalizada', v2, 2);
    expect([await saldo(porcao), await saldo(molho)]).toEqual([9, 8]);
    const t2 = troca(
      p,
      v2,
      [{ origem: v2.itens_venda[0]!, quantidade: '1.000', valor: '20.00' }],
      'vale_troca',
    );
    expect(await aplicar(p, 'troca.registrada', t2)).toMatchObject({ devolucao: 'total' });
    const rc = await aplicar(p, 'venda.cancelada', cancelamentoDoCaixa(p, v2));
    expect(rc).toMatchObject({ movimentos: 0 });
    expect([await saldo(porcao), await saldo(molho)]).toEqual([10, 8]);
  });

  it('troca sem venda de origem devolvida em dinheiro (D220): aplica e abre o TROCA_SEM_ORIGEM_EM_DINHEIRO', async () => {
    const p = await novoPonto();
    const prod = await criarProduto('CERV TROCA SEM CUPOM DINHEIRO');
    await entrada([{ produto: prod, quantidade: '4', custo: '3' }]);
    const t = troca(p, null, [{ produto: prod, quantidade: '1.000', valor: '5.00' }], 'dinheiro');
    const r = await aplicar(p, 'troca.registrada', t);
    expect(r).toMatchObject({ movimentos: 1, movimentos_caixa: 1 });
    expect(r.alertas).toContain('TROCA_SEM_ORIGEM_EM_DINHEIRO');
    expect(await saldo(prod)).toBe(5);
    expect(await alertasDaTroca('TROCA_SEM_ORIGEM_EM_DINHEIRO', t.trocas.id)).toMatchObject([
      {
        severidade: 'aviso',
        dados: { valor_total: '5.00', movimento_caixa_id: t.trocas.movimento_caixa_id },
      },
    ]);
    // O vale-troca sem cupom não alerta.
    const t2 = troca(p, null, [{ produto: prod, quantidade: '1.000', valor: '5.00' }], 'vale_troca');
    expect((await aplicar(p, 'troca.registrada', t2)).alertas ?? []).not.toContain(
      'TROCA_SEM_ORIGEM_EM_DINHEIRO',
    );
  });

  it('venda paga em parte no cartão, trocada e cancelada inteira com o cartão cancelado na maquininha: a gaveta do alerta é só a linha do dinheiro', async () => {
    const p1 = await novoPonto();
    const p2 = await novoPonto();
    const prod = await criarProduto('CERV TROCA CANCELADA NO CARTAO');
    await entrada([{ produto: prod, quantidade: '5' }]);
    const pagamento = (vendaId: string, sequencia: number, forma: string, tipo: string, valor: string) => ({
      id: uuidv7(),
      venda_id: vendaId,
      sequencia,
      forma_pagamento_id: forma,
      descricao_forma: tipo === 'dinheiro' ? 'Dinheiro' : 'Crédito',
      meio_pagamento_fiscal: tipo === 'dinheiro' ? '01' : '03',
      tipo_forma: tipo,
      valor,
      lanca_quitada: true,
    });
    // R$ 10,00: 4 em dinheiro e 6 no crédito da maquininha (POS).
    const v = venda(p1, [{ produto: prod, quantidade: '2.000', preco: '5.0000' }], {
      pagamentos: (vendaId) => [
        pagamento(vendaId, 1, dinheiro, 'dinheiro', '4.00'),
        pagamento(vendaId, 2, credito, 'cartao_credito', '6.00'),
      ],
    });
    await aplicar(p1, 'venda.finalizada', v);
    const t = troca(p2, v, [{ origem: v.itens_venda[0]!, quantidade: '1.000', valor: '5.00' }], 'vale_troca');
    await aplicar(p2, 'troca.registrada', t);
    // O caixa 1 (0.13.0) cancela a venda inteira: o dinheiro sai da gaveta e o crédito é cancelado na maquininha
    // (uma linha `estorno_venda` por forma; a do cartão não sai da gaveta).
    const base = cancelamentoDoCaixa(p1, v);
    const [pgDinheiro, pgCredito] = v.pagamentos_venda as [Payload, Payload];
    const linhaDinheiro = base.movimentos_caixa[0]!;
    const c = {
      ...base,
      pagamentos_venda: [
        { id: pgDinheiro.id, status: 'estornado', estorno: 'dinheiro_devolvido' },
        { id: pgCredito.id, status: 'estornado', estorno: 'pos_cancelado_na_maquininha' },
      ],
      // A forma em maiúsculas: o mapa da forma compara em minúsculas.
      movimentos_caixa: [
        { ...linhaDinheiro, valor: '4.00' },
        { ...linhaDinheiro, id: uuidv7(), forma_pagamento_id: credito.toUpperCase(), valor: '6.00' },
      ],
    };
    const rc = await aplicar(p1, 'venda.cancelada', c);
    expect(rc).toMatchObject({ movimentos_caixa: 2 });
    expect(rc.alertas).toContain('CANCELAMENTO_DE_VENDA_COM_TROCA');
    expect(await alertasDaTroca('CANCELAMENTO_DE_VENDA_COM_TROCA', v.vendas.id)).toMatchObject([
      {
        severidade: 'critico',
        dados: {
          valor_em_dobro: '5.00',
          devolvido_pelo_caixa: {
            gaveta: '4.00',
            estornos_por_forma: [
              { forma_pagamento_id: credito, tipo_forma: 'cartao_credito', valor: '6.00' },
            ],
            vale: '0.00',
          },
        },
      },
    ]);
  });

  it('duas trocas de origem desconhecida em caixas diferentes passam do vendido, e uma linha cita item de outra venda: o acerto ignora a linha, limita o devolvido e abre um só TROCA_ACIMA_DO_VENDIDO', async () => {
    const p1 = await novoPonto();
    const p2 = await novoPonto();
    const p3 = await novoPonto();
    const prod = await criarProduto('CERV TROCA DOBRO NO ACERTO');
    await entrada([{ produto: prod, quantidade: '10' }]);
    // As vendas do caixa 1 (sem internet) ainda não chegaram; os caixas 2 e 3 trocam 2 de 3 cada um.
    const v = venda(p1, [{ produto: prod, quantidade: '3.000', preco: '3.0000' }]);
    const w = venda(p1, [{ produto: prod, quantidade: '1.000', preco: '3.0000' }]);
    const t2 = troca(
      p2,
      v,
      [
        { origem: v.itens_venda[0]!, quantidade: '2.000', valor: '6.00' },
        { origem: w.itens_venda[0]!, quantidade: '1.000', valor: '3.00' },
      ],
      'vale_troca',
    );
    const t3 = troca(
      p3,
      v,
      [{ origem: v.itens_venda[0]!, quantidade: '2.000', valor: '6.00' }],
      'vale_troca',
    );
    for (const [p, t] of [
      [p2, t2],
      [p3, t3],
    ] as const) {
      const r = await aplicar(p, 'troca.registrada', t);
      expect(r).toMatchObject({ origem: 'desconhecida' });
      expect(r.alertas).toContain('TROCA_ORIGEM_DESCONHECIDA');
      expect(r.alertas ?? []).not.toContain('TROCA_ACIMA_DO_VENDIDO');
    }
    expect(await saldo(prod)).toBe(15);

    const r = await aplicar(p1, 'venda.finalizada', v);
    expect(r).toMatchObject({
      trocas_acertadas: {
        trocas: 2,
        itens: 1,
        devolucao: 'total',
        ignorados: [
          { item_troca_id: t2.itens_troca[1]!.id, troca_id: t2.trocas.id, motivo: 'item de outra venda' },
        ],
      },
    });
    expect(r.alertas).toContain('TROCA_ACIMA_DO_VENDIDO');
    expect(await itemVendido(v.itens_venda[0]!.id)).toBe('3.000');
    expect(await devolucaoDaVenda(v.vendas.id)).toBe('total');
    const esperado = [
      {
        severidade: 'aviso',
        dados: {
          venda_id: v.vendas.id,
          acerto: true,
          itens: [
            {
              item_venda_origem_id: v.itens_venda[0]!.id,
              motivo: 'quantidade',
              vendido: '3.000',
              devolvido: '4.000',
              valor_devolvido: '12.00',
            },
          ],
        },
      },
    ];
    expect(await alertasDaTroca('TROCA_ACIMA_DO_VENDIDO', v.vendas.id)).toMatchObject(esperado);
    // A venda de novo (outro evento, a mesma venda): `ja_existia`, sem acerto nem um segundo alerta.
    expect(await aplicar(p1, 'venda.finalizada', v)).toMatchObject({ ja_existia: true });
    expect(await alertasDaTroca('TROCA_ACIMA_DO_VENDIDO', v.vendas.id)).toHaveLength(1);
  });

  it('troca com destino avaria de uma venda já cancelada: sem entrada, e o alerta diz que o avariado ficou no vendável', async () => {
    const p1 = await novoPonto();
    const p2 = await novoPonto();
    const prod = await criarProduto('CERV TROCA AVARIA CANCELADA');
    await entrada([{ produto: prod, quantidade: '5' }]);
    const v = venda(p1, [{ produto: prod, quantidade: '2.000', preco: '5.0000' }]);
    await aplicar(p1, 'venda.finalizada', v);
    await aplicar(p1, 'venda.cancelada', cancelamentoDoCaixa(p1, v));
    expect([await saldo(prod), await saldo(prod, tipoAvaria)]).toEqual([5, 0]);
    const t = troca(
      p2,
      v,
      [{ origem: v.itens_venda[0]!, quantidade: '1.000', valor: '5.00', destino: 'avaria' }],
      'vale_troca',
    );
    expect(await aplicar(p2, 'troca.registrada', t)).toMatchObject({ origem: 'cancelada', movimentos: 0 });
    // O estorno do cancelamento devolveu as 2 ao vendável; a garrafa quebrada continua lá até o acerto no ERP.
    expect([await saldo(prod), await saldo(prod, tipoAvaria)]).toEqual([5, 0]);
    const [alerta] = await alertasDaTroca('TROCA_DE_VENDA_CANCELADA', t.trocas.id);
    expect(alerta).toMatchObject({
      dados: {
        itens_sem_entrada: [{ item_troca_id: t.itens_troca[0]!.id, quantidade: '1.000', destino: 'avaria' }],
      },
    });
    expect(alerta!.mensagem).toContain('passe-a para o tipo avaria');
  });

  it('casco cobrado: na venda já cancelada a troca não dá entrada nenhuma; na troca antes da venda, o acerto abre o TROCA_COM_CASCO', async () => {
    const p1 = await novoPonto();
    const p2 = await novoPonto();
    const casco = await criarProduto('CASCO TROCA FORA DA ORDEM', {
      tipo: 'vasilhame',
      precoVenda: '1,50',
      precoCusto: '1',
    });
    const cheio = await criarProduto('CERV RETORNAVEL FORA DA ORDEM', {
      vasilhameProdutoId: casco,
      vasilhameQuantidade: 1,
    });
    await entrada([
      { produto: cheio, quantidade: '5' },
      { produto: casco, quantidade: '5', custo: '1' },
    ]);
    const comCasco = () => {
      const cheioId = uuidv7();
      return venda(p1, [
        { produto: cheio, quantidade: '1.000', preco: '5.0000', extra: { id: cheioId } },
        {
          produto: casco,
          quantidade: '1.000',
          preco: '1.5000',
          extra: { vasilhame_item_origem_id: cheioId },
        },
      ]);
    };

    // Venda cancelada antes da troca: o estorno já devolveu o casco; a linha forjada não entra de novo (nem como vazio).
    const v = comCasco();
    await aplicar(p1, 'venda.finalizada', v);
    await aplicar(p1, 'venda.cancelada', cancelamentoDoCaixa(p1, v));
    const antes = [await saldo(casco), await saldo(casco, tipoVazio)];
    const t = troca(p2, v, [{ origem: v.itens_venda[1]!, quantidade: '1.000', valor: '1.50' }], 'vale_troca');
    const r = await aplicar(p2, 'troca.registrada', t);
    expect(r).toMatchObject({ origem: 'cancelada', movimentos: 0 });
    expect(r.alertas).toEqual(expect.arrayContaining(['TROCA_COM_CASCO', 'TROCA_DE_VENDA_CANCELADA']));
    expect(await movimentosDaTroca(t.trocas.id)).toEqual([]);
    expect([await saldo(casco), await saldo(casco, tipoVazio)]).toEqual(antes);
    expect(await alertasDaTroca('TROCA_DE_VENDA_CANCELADA', t.trocas.id)).toMatchObject([
      {
        dados: {
          itens_sem_entrada: [
            {
              item_troca_id: t.itens_troca[0]!.id,
              item_venda_origem_id: v.itens_venda[1]!.id,
              quantidade: '1.000',
            },
          ],
        },
      },
    ]);

    // Troca antes da venda: sem a venda, a linha do casco entra como mercadoria no vendável; a venda chega e o acerto
    // abre o TROCA_COM_CASCO da troca (a mesma chave da ordem normal), pedindo a mudança para o vazio no ERP.
    const casco0 = await saldo(casco);
    const vazio0 = await saldo(casco, tipoVazio);
    const x = comCasco();
    const tx = troca(
      p2,
      x,
      [{ origem: x.itens_venda[1]!, quantidade: '1.000', valor: '1.50' }],
      'vale_troca',
    );
    const rx = await aplicar(p2, 'troca.registrada', tx);
    expect(rx).toMatchObject({ origem: 'desconhecida', movimentos: 1 });
    expect(rx.alertas ?? []).not.toContain('TROCA_COM_CASCO');
    expect(await movimentosDaTroca(tx.trocas.id)).toMatchObject([
      { produto_id: casco, tipo_estoque_id: tipoPadrao, quantidade: '1.000' },
    ]);
    const rv = await aplicar(p1, 'venda.finalizada', x);
    expect(rv.alertas).toContain('TROCA_COM_CASCO');
    expect(await itemVendido(x.itens_venda[1]!.id)).toBe('1.000');
    const [alerta] = await alertasDaTroca('TROCA_COM_CASCO', tx.trocas.id);
    expect(alerta).toMatchObject({
      severidade: 'aviso',
      dados: {
        troca_id: tx.trocas.id,
        venda_id: x.vendas.id,
        acerto: true,
        itens_troca: [{ item_troca_id: tx.itens_troca[0]!.id, quantidade: '1.000', destino: 'estoque' }],
      },
    });
    expect(alerta!.mensagem).toContain('vasilhame vazio');
    // O casco que voltou ficou no vendável (+1 da troca, −1 da venda): o vazio não mudou, até o acerto no ERP.
    expect([await saldo(casco), await saldo(casco, tipoVazio)]).toEqual([casco0, vazio0]);
    // A venda de novo não abre outro.
    await aplicar(p1, 'venda.finalizada', x);
    expect(await alertasDaTroca('TROCA_COM_CASCO', tx.trocas.id)).toHaveLength(1);
  });
});

describe('fim da suíte', () => {
  it('o razão das empresas idêntico ao recálculo (recalcular-saldos), com os lotes', async () => {
    expect(await conferirRazaoDasEmpresas(amb.bancoControle)).toBeGreaterThan(0);
  });
});
