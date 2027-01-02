/**
 * O financeiro da venda gravado (Fase 4, F4-B15b; ERP 14.10; SYNC 10.1, 10.2; README da API › decisão 323), pelo push
 * real e pela venda do ERP: com `financeiro.integracao_ligada` desligada, nada; ligada pela rota (com
 * `contas_receber.criar`), o cartão em 3× vira três parcelas a receber da adquirente com a taxa do snapshot, na v1, na
 * v2 e na v3; o reenvio (`ja_existia`) não duplica, e o `conta_financeira_id` gravado não quebra a conferência dele; a
 * caderneta vira a conta a receber da pessoa, com o crédito dela refeito e descendo no pull; a pessoa criada no caixa e
 * a que virou alias (a conta vai à canônica); a forma sem conta corrente aceita a venda, baixa o estoque e abre o
 * `FINANCEIRO_PENDENTE`, e o retroativo (a mesma função, depois de corrigida a forma) completa e fecha o alerta; o
 * "Cancelar e refazer" nas duas ordens (a original com conta, religada; a original sem conta, gerada na nova e nunca
 * na original) sem conta em dobro; o Reprocessar de um evento em erro gerando o financeiro; a "Avarias" vira despesa
 * quitada pelo custo, sem conta corrente; a venda do ERP gera o mesmo (a caderneta e o dinheiro por venda na "Caixa –
 * loja") e recusa com 422 `financeiro_pendente` a forma sem conta corrente, sem finalizar; a trava das marcas da forma
 * usada e a forma `outros` a prazo recusada. Os testes dependem da ordem do arquivo (a chave, que não desliga).
 */
import { createHash, generateKeyPairSync, type KeyObject } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
  ALERTA_FINANCEIRO_PENDENTE,
  CONTRATOS_EVENTOS,
  jcs,
  MENSAGEM_MARCA_FORMA_USADA,
  respostaPullSchema,
  respostaPushSchema,
  type Ativar,
  type VendaDetalhe,
} from '@genesis/shared';
import { sql } from 'drizzle-orm';
import { uuidv7 } from 'uuidv7';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { aplicarFinanceiroDaVenda } from '../../src/financeiro/integracao/aplicar.js';
import type { ContextoEmpresa } from '../../src/tenancy/contexto.js';
import type { DbEmpresa } from '../../src/tenancy/tenancy.js';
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
const FIXTURE_PESSOA = JSON.parse(
  readFileSync(new URL('pessoa.criada_no_caixa.payload.json', FIXTURES), 'utf8'),
) as { pessoas_locais: Record<string, unknown> } & Record<string, unknown>;
const DIA = '2026-12-27';

let amb: Ambiente;
let emp: EmpresaTeste;
let contexto: ContextoEmpresa;
let loja: string;
let estoqueLoja: string;
let tokenAdmin: string;
let operador: string;
let dinheiro: string;
let cartao: string;
let debito: string;
let caderneta: string;
let avarias: string;
let planoVendas: string;
let adquirente: string;
let caixaLoja: string;
let cliente: string;
let produto: string;

type Payload = Record<string, unknown>;

const spki = (k: KeyObject) => k.export({ type: 'spki', format: 'der' }).toString('base64');
const bearer = (token = tokenAdmin) => ({ Authorization: `Bearer ${token}` });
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
  loja_id: loja,
  caixa_id: p.caixa,
  numero_caixa: p.numero,
  terminal_id: p.terminal,
});

/** Envelope do contrato na `versao` dada (a v3 por padrão). */
function evento(p: Ponto, tipo: keyof typeof CONTRATOS_EVENTOS, payload: Payload, versao = 3) {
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
    contexto: { loja_id: loja, caixa_id: p.caixa, numero_caixa: p.numero, versao_app: '1.0.0' },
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

/** Um caixa com o terminal ativado pelo `/sync/ativar` real e a sessão aberta há 4 h. */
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
    caixa,
    numero,
    terminal: r.body.terminal_id,
    token: r.body.token,
    seq: 0,
    venda: 0,
    sessao: uuidv7(),
  };
  const [aberto] = await pushOk(p, [
    evento(
      p,
      'caixa.aberto',
      {
        sessoes_caixa: {
          id: p.sessao,
          ...linhaDoPonto(p),
          operador_id: operador,
          status: 'aberta',
          dia_operacional: DIA,
          aberta_em: horasAtras(4),
          fundo_troco: '0.00',
        },
        movimentos_caixa: [],
      },
      1,
    ),
  ]);
  expect(aberto, JSON.stringify(aberto)).toMatchObject({ status: 'aplicado' });
  return p;
}

/** Um pagamento: a forma, o `tipo_forma`, o valor e o que o teste muda (as parcelas, a taxa, a pessoa…). */
interface PagamentoTeste {
  forma: string;
  tipo: string;
  valor: string;
  extra?: Payload;
}

/** Venda finalizada de um item (a quantidade × R$ 10,00 = a soma dos pagamentos). */
function venda(
  p: Ponto,
  pagamentos: PagamentoTeste[],
  opcoes: { cliente?: string | null; produto?: string; parcelasVenda?: (ids: string[]) => Payload[] } = {},
) {
  const id = uuidv7();
  const numero = ++p.venda;
  const finalizada = horasAtras(0.5);
  const total = pagamentos.reduce((s, pg) => s + Math.round(Number(pg.valor) * 100), 0);
  const ids = pagamentos.map(() => uuidv7());
  return {
    vendas: {
      id,
      numero,
      numero_exibicao: `L01-C${String(p.numero).padStart(2, '0')}-${String(numero).padStart(6, '0')}`,
      ...linhaDoPonto(p),
      sessao_caixa_id: p.sessao,
      tipo: 'pdv',
      status: 'finalizada',
      dia_operacional: DIA,
      operador_id: operador,
      cliente_id: opcoes.cliente ?? null,
      subtotal_bruto: (total / 100).toFixed(2),
      total: (total / 100).toFixed(2),
      iniciada_em: finalizada,
      finalizada_em: finalizada,
    },
    itens_venda: [
      {
        id: uuidv7(),
        venda_id: id,
        sequencia: 1,
        produto_id: opcoes.produto ?? produto,
        descricao: 'ITEM DE TESTE',
        unidade: 'UN',
        quantidade: (total / 1000).toFixed(3),
        preco_tabela: '10.0000',
        preco_unitario: '10.0000',
        valor_bruto: (total / 100).toFixed(2),
        valor_liquido: (total / 100).toFixed(2),
        incluido_em: finalizada,
        componentes_estoque: [],
      },
    ],
    pagamentos_venda: pagamentos.map((pg, n) => ({
      id: ids[n]!,
      venda_id: id,
      sequencia: n + 1,
      forma_pagamento_id: pg.forma,
      descricao_forma: pg.tipo,
      meio_pagamento_fiscal: '99',
      tipo_forma: pg.tipo,
      valor: pg.valor,
      lanca_quitada: pg.tipo === 'dinheiro' || pg.tipo === 'consumo_interno',
      ...pg.extra,
    })),
    parcelas_venda: opcoes.parcelasVenda?.(ids) ?? [],
  };
}

type Venda = ReturnType<typeof venda>;

const cartao3x = (valor = '90.00', extra: Payload = {}): PagamentoTeste => ({
  forma: cartao,
  tipo: 'cartao_credito',
  valor,
  extra: { parcelas: 3, taxa_pct: '3.0000', nsu: '123456', bandeira_nome: 'VISA', ...extra },
});

/**
 * `venda.cancelada` forma A da original do "Cancelar e refazer" (PDV 18.3): o pagamento `transferido` para a venda
 * nova, sem saída da gaveta nem estorno no provedor (SYNC 9.9), então o estorno do financeiro (F4-B17) não o desfaz.
 */
function cancelamento(p: Ponto, v: Venda) {
  return {
    vendas: {
      id: v.vendas.id,
      status: 'cancelada',
      cancelada_em: agora(),
      cancelada_por_id: operador,
      cancelamento_autorizado_por_id: operador,
      motivo_cancelamento: 'Cliente pediu para refazer a venda',
      cancelamento_origem: 'pdv',
    },
    sessao_caixa_cancelamento_id: p.sessao,
    pagamentos_venda: v.pagamentos_venda.map((pg) => ({
      id: pg.id,
      status: 'estornado',
      estorno: 'transferido',
    })),
    movimentos_caixa: [],
    transacoes_tef: [],
  };
}

/** A venda nova do "Cancelar e refazer": o mesmo cartão, com o `transferido_de_id` do pagamento da original. */
function refeita(p: Ponto, original: Venda) {
  const v = venda(p, [cartao3x()]);
  (v.pagamentos_venda[0] as Payload).transferido_de_id = original.pagamentos_venda[0]!.id;
  return v;
}

interface ContaGravada {
  id: string;
  tipo: string;
  origem: string;
  origem_item: string;
  pessoa_id: string | null;
  plano_contas_id: string;
  conta_corrente_prevista_id: string | null;
  valor_total: string;
  taxa_pct: string | null;
  venda_id: string | null;
}

const contasDaVenda = (vendaId: string) =>
  consultar<ContaGravada>(
    emp.nomeBanco,
    `select id, tipo, origem, origem_item, pessoa_id, plano_contas_id, conta_corrente_prevista_id,
            valor_total::text, taxa_pct::text, venda_id
       from contas_financeiras where origem_id = $1 and excluido_em is null order by codigo`,
    [vendaId],
  );

const parcelasDaConta = (contaId: string) =>
  consultar<{
    numero: number;
    vencimento: string;
    valor: string;
    desconto: string;
    situacao: string;
    pagamento_venda_id: string | null;
  }>(
    emp.nomeBanco,
    `select numero, vencimento::text, valor::text, desconto::text, situacao, pagamento_venda_id
       from parcelas_financeiras where conta_id = $1 and excluido_em is null order by numero`,
    [contaId],
  );

const contaDoPagamento = async (pagamentoId: string) =>
  (
    await consultar<{ conta_financeira_id: string | null }>(
      emp.nomeBanco,
      'select conta_financeira_id from pagamentos_venda where id = $1',
      [pagamentoId],
    )
  )[0]!.conta_financeira_id;

const alertaPendente = async (vendaId: string) =>
  (
    await consultar<{ id: string; severidade: string; resolvido_em: Date | null; dados: Payload }>(
      emp.nomeBanco,
      `select id, severidade, resolvido_em, dados from alertas
        where tipo = $1 and chave_deduplicacao = $2 and excluido_em is null`,
      [ALERTA_FINANCEIRO_PENDENTE, `financeiro_pendente:${vendaId}`],
    )
  )[0];

/** Uma transação da empresa com a 7300001 (o que o push e o ERP já fazem), para o retroativo chamado direto. */
const retroativo = (vendaId: string) =>
  amb.servicos.tenancy.executarNaEmpresa(contexto, () =>
    amb.servicos.tenancy.cx().transacao(
      (tx: DbEmpresa) =>
        aplicarFinanceiroDaVenda(tx, vendaId, {
          canal: 'retroativo',
          origem: { origem: 'sistema' },
          alertar: true,
        }),
      { travaVersao: true },
    ),
  );

const configurar = (valores: Record<string, unknown>, token = tokenAdmin) =>
  amb.http().put('/api/configuracoes').set(bearer(token)).send({ lojaId: null, valores });

async function pull(p: Ponto, fluxo: string) {
  const alteracoes: Array<{ tabela: string; linha: Payload }> = [];
  let cursor = '0';
  for (let i = 0; i < 50; i++) {
    const r = await amb
      .http()
      .get(`/sync/pull?fluxo=${fluxo}&desde=${cursor}&limite=2000`)
      .set(cabecalhos(p.token));
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    respostaPullSchema.parse(r.body);
    alteracoes.push(...(r.body.alteracoes as typeof alteracoes));
    cursor = r.body.novo_cursor;
    if (!r.body.tem_mais) return alteracoes;
  }
  throw new Error('pull não terminou');
}

const idDe = async (sql: string, params: unknown[] = []) =>
  ((await consultar<{ id: string }>(emp.nomeBanco, sql, params))[0] as { id: string }).id;

beforeAll(async () => {
  amb = await criarAmbiente({ env: { DASHBOARD_CACHE_MS: '0' } });
  emp = await amb.criarEmpresa();
  await consultar(amb.bancoControle, 'update empresas set limite_terminais = 60 where codigo = $1', [
    emp.codigo,
  ]);
  contexto = amb.servicos.resolvedor.contexto((await amb.servicos.resolvedor.porCodigo(emp.codigo))!);
  loja = await criarLoja(emp.nomeBanco, 1, 'Loja 1 - Centro');
  tokenAdmin = await amb.entrar(emp.codigo, 'admin', emp.senha);
  estoqueLoja = await idDe('select estoque_id as id from lojas where id = $1', [loja]);
  operador = await idDe("select id from usuarios where login = 'admin'");
  const forma = (descricao: string) =>
    idDe('select id from formas_pagamento where descricao = $1 and excluido_em is null', [descricao]);
  dinheiro = await forma('Dinheiro');
  cartao = await forma('Cartão de Crédito Parcelado');
  debito = await forma('Cartão de Débito');
  caderneta = await forma('Caderneta');
  avarias = await forma('Avarias');
  await consultar(emp.nomeBanco, 'update formas_pagamento set ativa = true where id = $1', [avarias]);
  planoVendas = await idDe("select id from planos_contas where chave_sistema = 'vendas_pdv'");
  adquirente = await idDe(
    "insert into contas_correntes (descricao, tipo, banco_codigo, data_saldo) values ('Adquirente do cartão', 'adquirente', '001', '2020-01-01') returning id",
  );
  // As lojas de teste entram direto no banco, sem a "Caixa – loja" (a pós-migração a cria, F4-B5).
  caixaLoja = await idDe(
    `insert into contas_correntes (descricao, tipo, loja_id, data_saldo, chave_sistema)
       values ('Caixa – Loja 1', 'caixa', $1::uuid, '2020-01-01', 'caixa_loja:' || $1::text) returning id`,
    [loja],
  );
  // O cadastro conferido antes de ligar (o checklist da fase): o plano das formas e a conta da adquirente.
  await consultar(
    emp.nomeBanco,
    'update formas_pagamento set plano_contas_id = $1 where id = any($2::uuid[])',
    [planoVendas, [dinheiro, cartao, debito, caderneta]],
  );
  await consultar(emp.nomeBanco, 'update formas_pagamento set conta_corrente_id = $1 where id = $2', [
    adquirente,
    cartao,
  ]);
  // O débito fica sem conta corrente (o cadastro incompleto): a pendência do caixa e a recusa do ERP.
  await consultar(emp.nomeBanco, 'update formas_pagamento set conta_corrente_id = null where id = $1', [
    debito,
  ]);
  await consultar(emp.nomeBanco, 'insert into caixas (loja_id, numero, sistema) values ($1, 0, true)', [
    loja,
  ]);
  // O CPF da fixture da pessoa do caixa (inventado): o cadastro do caixa com ele vira alias deste cliente.
  const c = await amb
    .http()
    .post('/api/pessoas')
    .set(bearer())
    .send({ nome: 'Cliente da Caderneta', cpfCnpj: '529.982.247-25', categorias: ['cliente'] });
  expect(c.status, JSON.stringify(c.body)).toBe(201);
  cliente = c.body.id as string;
  const un = await idDe("select id from unidades_medida where sigla = 'UN' and excluido_em is null");
  const r = await amb
    .http()
    .post('/api/produtos')
    .set(bearer())
    .send({ nome: 'CERVEJA F4B15B', unidadeId: un, precoVenda: '10', precoCusto: '4' });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  produto = r.body.id as string;
  const a = await amb
    .http()
    .post('/api/acertos')
    .set(bearer())
    .send({
      estoqueId: estoqueLoja,
      tipoAjuste: 'entrada',
      dataContagem: horasAtras(6),
      motivo: 'Saldo inicial',
      itens: [{ produtoId: produto, quantidade: '500', custoUnitario: '4' }],
    });
  expect(a.status, JSON.stringify(a.body)).toBe(201);
  const ef = await amb
    .http()
    .post(`/api/acertos/${a.body.id}/efetivar`)
    .set(bearer())
    .send({ versao: a.body.versao });
  expect(ef.status, JSON.stringify(ef.body)).toBe(200);
}, 120_000);

afterAll(async () => {
  await amb?.fechar();
});

/** A venda original do "Cancelar e refazer" que chegou antes de ligar a integração (ordem b, sem conta). */
let semConta: { ponto: Ponto; original: Venda };
/** As vendas que o teste das permissões do detalhe relê: a do cartão (a receber) e a da "Avarias" (a baixa interna). */
let vendaCartao: Venda;
let vendaAvarias: Venda;

describe('com a integração desligada (o padrão)', () => {
  it('a venda a prazo e a de cartão não geram nada, nem o FINANCEIRO_PENDENTE', async () => {
    const p = await novoPonto();
    const v = venda(
      p,
      [
        cartao3x('30.00'),
        { forma: caderneta, tipo: 'crediario', valor: '20.00', extra: { pessoa_id: cliente } },
      ],
      {
        cliente,
      },
    );
    const [r] = await pushOk(p, [evento(p, 'venda.finalizada', v)]);
    expect(r, JSON.stringify(r)).toMatchObject({ status: 'aplicado' });
    expect(r!.resultado).not.toHaveProperty('financeiro');
    expect(await contasDaVenda(v.vendas.id)).toEqual([]);
    expect(await contaDoPagamento(v.pagamentos_venda[0]!.id)).toBeNull();
    expect(await alertaPendente(v.vendas.id)).toBeUndefined();
    // A venda original do "Cancelar e refazer" (ordem b): finalizada e cancelada antes de ligar.
    const original = venda(p, [cartao3x()]);
    const [f, c] = await pushOk(p, [
      evento(p, 'venda.finalizada', original),
      evento(p, 'venda.cancelada', cancelamento(p, original), 1),
    ]);
    expect([f!.status, c!.status]).toEqual(['aplicado', 'aplicado']);
    semConta = { ponto: p, original };
  });
});

describe('ligar a integração', () => {
  it('liga pela rota com "Contas a receber: Criar" e não desliga', async () => {
    const liga = await configurar({ 'financeiro.integracao_ligada': true });
    expect(liga.status, JSON.stringify(liga.body)).toBe(200);
    const desliga = await configurar({ 'financeiro.integracao_ligada': false });
    expect(desliga.status).toBe(422);
    expect(desliga.body.detalhes).toEqual({ codigo: 'INTEGRACAO_NAO_DESLIGA' });
  });
});

describe('o financeiro da venda do caixa (integração ligada)', () => {
  it('o cartão em 3× vira três parcelas a receber da adquirente com a taxa, na v1, na v2 e na v3; o reenvio não duplica', async () => {
    const p = await novoPonto();
    const vendas = [1, 2, 3].map(() => venda(p, [cartao3x()]));
    const eventos = vendas.map((v, i) => evento(p, 'venda.finalizada', v, i + 1));
    const resultados = await pushOk(p, eventos);
    for (const [i, r] of resultados.entries()) {
      expect(r, JSON.stringify(r)).toMatchObject({
        status: 'aplicado',
        resultado: { financeiro: { criadas: 1 } },
      });
      const v = vendas[i]!;
      const contas = await contasDaVenda(v.vendas.id);
      expect(contas).toHaveLength(1);
      const [conta] = contas;
      expect(conta).toMatchObject({
        tipo: 'receber',
        origem: 'venda',
        origem_item: v.pagamentos_venda[0]!.id,
        pessoa_id: null,
        plano_contas_id: planoVendas,
        conta_corrente_prevista_id: adquirente,
        valor_total: '90.00',
        taxa_pct: '3.0000',
        venda_id: v.vendas.id,
      });
      // 90,00 em 3 de 30,00; a taxa de 2,70 em 3 de 0,90 (o desconto), no prazo da forma (30 dias × n).
      expect(await parcelasDaConta(conta!.id)).toEqual(
        ['2027-01-26', '2027-02-25', '2027-03-27'].map((vencimento, n) => ({
          numero: n + 1,
          vencimento,
          valor: '30.00',
          desconto: '0.90',
          situacao: 'em_aberto',
          pagamento_venda_id: v.pagamentos_venda[0]!.id,
        })),
      );
      expect(await contaDoPagamento(v.pagamentos_venda[0]!.id)).toBe(conta!.id);
    }
    // O mesmo evento de novo é `duplicado`; a mesma venda num evento novo (o reenvio do caixa), `ja_existia`: o
    // `conta_financeira_id` gravado fica fora da conferência, e nada novo nasce.
    expect((await pushOk(p, eventos)).map((r) => r.status)).toEqual(['duplicado', 'duplicado', 'duplicado']);
    const reenvio = await pushOk(
      p,
      vendas.map((v, i) => evento(p, 'venda.finalizada', v, i + 1)),
    );
    expect(reenvio.map((r) => [r.status, r.resultado?.ja_existia])).toEqual([
      ['aplicado', true],
      ['aplicado', true],
      ['aplicado', true],
    ]);
    for (const v of vendas) expect(await contasDaVenda(v.vendas.id)).toHaveLength(1);
    // O detalhe da venda mostra a conta gerada, com o pagamento.
    const d = await amb.http().get(`/api/vendas/${vendas[2]!.vendas.id}`).set(bearer());
    expect(d.status).toBe(200);
    expect((d.body as VendaDetalhe).contas).toEqual([
      expect.objectContaining({
        tipo: 'receber',
        valorTotal: '90.00',
        pagamentoVendaId: vendas[2]!.pagamentos_venda[0]!.id,
      }),
    ]);
    // O retroativo da mesma venda não cria outra (a chave de origem).
    const de = await retroativo(vendas[0]!.vendas.id);
    expect(de).toMatchObject({ situacao: 'gerado', contas: [expect.objectContaining({ criada: false })] });
    vendaCartao = vendas[2]!;
  });

  it('a caderneta vira a conta a receber da pessoa, com o crédito refeito e descendo no pull', async () => {
    const p = await novoPonto();
    const v = venda(
      p,
      [{ forma: caderneta, tipo: 'crediario', valor: '50.00', extra: { pessoa_id: cliente, parcelas: 2 } }],
      {
        cliente,
        parcelasVenda: ([pg]) => [
          { id: uuidv7(), pagamento_venda_id: pg, numero: 1, vencimento: '2027-01-27', valor: '25.00' },
          { id: uuidv7(), pagamento_venda_id: pg, numero: 2, vencimento: '2027-02-27', valor: '25.00' },
        ],
      },
    );
    const [r] = await pushOk(p, [evento(p, 'venda.finalizada', v)]);
    expect(r, JSON.stringify(r)).toMatchObject({
      status: 'aplicado',
      resultado: { financeiro: { criadas: 1 } },
    });
    const [conta] = await contasDaVenda(v.vendas.id);
    expect(conta).toMatchObject({
      tipo: 'receber',
      pessoa_id: cliente,
      valor_total: '50.00',
      taxa_pct: null,
    });
    expect((await parcelasDaConta(conta!.id)).map((x) => [x.vencimento, x.valor, x.desconto])).toEqual([
      ['2027-01-27', '25.00', '0.00'],
      ['2027-02-27', '25.00', '0.00'],
    ]);
    const [saldo] = await consultar<{ saldo_aberto: string; parcelas_abertas: number }>(
      emp.nomeBanco,
      'select saldo_aberto::text, parcelas_abertas from saldos_credito_pessoas where pessoa_id = $1',
      [cliente],
    );
    expect(Number(saldo!.saldo_aberto)).toBeGreaterThanOrEqual(50);
    const desceu = await pull(p, 'pessoas');
    const linha = desceu.find((a) => a.tabela === 'saldos_credito_pessoas' && a.linha.pessoa_id === cliente);
    expect(linha, JSON.stringify(desceu.map((a) => a.tabela))).toBeDefined();
    expect(
      desceu.filter((a) => a.tabela === 'parcelas_credito_pessoas' && a.linha.pessoa_id === cliente).length,
    ).toBeGreaterThanOrEqual(2);
  });

  it('a pessoa criada no caixa e a que virou alias: a conta vai à pessoa canônica', async () => {
    const p = await novoPonto();
    const criada = (local: string, cpf: string | null, nome: string) => ({
      ...FIXTURE_PESSOA,
      pessoas_locais: {
        ...FIXTURE_PESSOA.pessoas_locais,
        id: local,
        cpf_cnpj: cpf,
        nome,
        criado_por_id: operador,
      },
    });
    const caderneta10 = (pessoa: string) =>
      venda(p, [{ forma: caderneta, tipo: 'crediario', valor: '10.00', extra: { pessoa_id: pessoa } }], {
        cliente: pessoa,
      });
    // A pessoa nova do caixa (sem CPF): a conta nasce nela, com o id do caixa.
    const nova = uuidv7();
    const v = caderneta10(nova);
    const res = await pushOk(p, [
      evento(p, 'pessoa.criada_no_caixa', criada(nova, null, 'CLIENTE NOVO DO CAIXA'), 1),
      evento(p, 'venda.finalizada', v),
    ]);
    expect(
      res.map((r) => r.status),
      JSON.stringify(res),
    ).toEqual(['aplicado', 'aplicado']);
    expect((await contasDaVenda(v.vendas.id))[0]).toMatchObject({ pessoa_id: nova });
    // O cadastro do caixa com o CPF do cliente que já existe vira alias: a conta nasce no cliente.
    const alias = uuidv7();
    const w = caderneta10(alias);
    const [pa, rw] = await pushOk(p, [
      evento(p, 'pessoa.criada_no_caixa', criada(alias, '52998224725', 'CLIENTE REPETIDO'), 1),
      evento(p, 'venda.finalizada', w),
    ]);
    expect(pa, JSON.stringify(pa)).toMatchObject({
      status: 'aplicado',
      resultado: { pessoa_id_final: cliente },
    });
    expect(rw, JSON.stringify(rw)).toMatchObject({ status: 'aplicado' });
    expect((await contasDaVenda(w.vendas.id))[0]).toMatchObject({ pessoa_id: cliente });
  });

  it('a forma sem conta corrente: a venda aceita, o estoque baixado, o FINANCEIRO_PENDENTE aberto; o retroativo completa e fecha', async () => {
    const p = await novoPonto();
    const v = venda(p, [
      { forma: debito, tipo: 'cartao_debito', valor: '20.00', extra: { taxa_pct: '1.0000' } },
    ]);
    const [r] = await pushOk(p, [evento(p, 'venda.finalizada', v)]);
    expect(r, JSON.stringify(r)).toMatchObject({
      status: 'aplicado',
      resultado: { financeiro: { pendente: true, motivos: ['conta_corrente_ausente'] } },
    });
    expect(r!.resultado!.alertas).toContain(ALERTA_FINANCEIRO_PENDENTE);
    const [mov] = await consultar<{ n: number }>(
      emp.nomeBanco,
      "select count(*)::int as n from movimentos_estoque where documento_tipo = 'venda' and documento_id = $1",
      [v.vendas.id],
    );
    expect(mov!.n).toBe(1);
    expect(await contasDaVenda(v.vendas.id)).toEqual([]);
    const alerta = await alertaPendente(v.vendas.id);
    expect(alerta).toMatchObject({ severidade: 'critico', resolvido_em: null });
    // O reenvio não abre outro.
    const [de] = await pushOk(p, [evento(p, 'venda.finalizada', v)]);
    expect(de).toMatchObject({ status: 'aplicado', resultado: { ja_existia: true } });
    // Aparece na venda (sem "Ciente") e no Dashboard.
    const d = await amb.http().get(`/api/vendas/${v.vendas.id}`).set(bearer());
    expect((d.body as VendaDetalhe).alertas.map((a) => a.tipo)).toContain(ALERTA_FINANCEIRO_PENDENTE);
    const ciente = await amb
      .http()
      .post(`/api/vendas/alertas/${alerta!.id}/ciente`)
      .set(bearer())
      .send({ resolucao: 'Conferido' });
    expect(ciente.status).toBeGreaterThanOrEqual(400);
    const painel = await amb.http().get('/api/dashboard').set(bearer());
    expect(painel.status).toBe(200);
    expect(painel.body.alertasCriticos.recentes).toContainEqual(
      expect.objectContaining({ tipo: ALERTA_FINANCEIRO_PENDENTE, vendaId: v.vendas.id }),
    );
    // O cadastro corrigido e o retroativo (a mesma função do push): a conta nasce e o alerta fecha.
    await consultar(emp.nomeBanco, 'update formas_pagamento set conta_corrente_id = $1 where id = $2', [
      adquirente,
      debito,
    ]);
    try {
      const ret = await retroativo(v.vendas.id);
      expect(ret).toMatchObject({ situacao: 'gerado', pendenteFechado: true });
      expect(await contasDaVenda(v.vendas.id)).toHaveLength(1);
      expect((await alertaPendente(v.vendas.id))!.resolvido_em).not.toBeNull();
    } finally {
      await consultar(emp.nomeBanco, 'update formas_pagamento set conta_corrente_id = null where id = $1', [
        debito,
      ]);
    }
  });

  it('"Cancelar e refazer", a original com conta: a nova religa a conta, sem conta em dobro', async () => {
    const p = await novoPonto();
    const original = venda(p, [cartao3x()]);
    const [f] = await pushOk(p, [evento(p, 'venda.finalizada', original)]);
    expect(f).toMatchObject({ status: 'aplicado', resultado: { financeiro: { criadas: 1 } } });
    const [contaOriginal] = await contasDaVenda(original.vendas.id);
    const [c] = await pushOk(p, [evento(p, 'venda.cancelada', cancelamento(p, original), 1)]);
    expect(c!.status).toBe('aplicado');
    const nova = refeita(p, original);
    const [n] = await pushOk(p, [evento(p, 'venda.finalizada', nova)]);
    expect(n, JSON.stringify(n)).toMatchObject({
      status: 'aplicado',
      resultado: { financeiro: { religadas: 1 } },
    });
    expect(await contasDaVenda(nova.vendas.id)).toEqual([]);
    expect(await contaDoPagamento(nova.pagamentos_venda[0]!.id)).toBe(contaOriginal!.id);
    expect((await parcelasDaConta(contaOriginal!.id)).map((x) => x.pagamento_venda_id)).toEqual(
      Array(3).fill(nova.pagamentos_venda[0]!.id),
    );
    // O detalhe da venda nova mostra a conta da original, religada ao pagamento novo.
    const d = await amb.http().get(`/api/vendas/${nova.vendas.id}`).set(bearer());
    expect(d.status).toBe(200);
    expect((d.body as VendaDetalhe).contas).toEqual([
      expect.objectContaining({ id: contaOriginal!.id, pagamentoVendaId: nova.pagamentos_venda[0]!.id }),
    ]);
    // O retroativo das duas não cria nada (a original foi refeita; a nova religa de novo).
    expect(await retroativo(original.vendas.id)).toMatchObject({ situacao: 'gerado', contas: [] });
    expect(await retroativo(nova.vendas.id)).toMatchObject({ situacao: 'gerado', contas: [] });
    const [{ n: total }] = (await consultar<{ n: number }>(
      emp.nomeBanco,
      "select count(*)::int as n from contas_financeiras where origem = 'venda' and origem_id = any($1::uuid[])",
      [[original.vendas.id, nova.vendas.id]],
    )) as [{ n: number }];
    expect(total).toBe(1);
  });

  it('"Cancelar e refazer", a original sem conta (antes de ligar): a nova gera a sua, e o retroativo da original não', async () => {
    const { ponto: p, original } = semConta;
    const nova = refeita(p, original);
    const [n] = await pushOk(p, [evento(p, 'venda.finalizada', nova)]);
    expect(n, JSON.stringify(n)).toMatchObject({
      status: 'aplicado',
      resultado: { financeiro: { criadas: 1 } },
    });
    expect(await contasDaVenda(nova.vendas.id)).toHaveLength(1);
    const ret = await retroativo(original.vendas.id);
    expect(ret).toMatchObject({
      situacao: 'gerado',
      contas: [],
      anotacoes: [expect.objectContaining({ tipo: 'transferido_para_outra_venda' })],
    });
    expect(await contasDaVenda(original.vendas.id)).toEqual([]);
  });

  it('o Reprocessar de um evento em erro gera o financeiro', async () => {
    const p = await novoPonto();
    const desconhecido = uuidv7();
    const v = venda(p, [cartao3x('30.00')], { produto: desconhecido });
    const e = evento(p, 'venda.finalizada', v);
    const [r] = await pushOk(p, [e]);
    expect(r).toMatchObject({ status: 'rejeitado', erro: { codigo: 'REFERENCIA_INEXISTENTE' } });
    const un = await idDe("select id from unidades_medida where sigla = 'UN' and excluido_em is null");
    await consultar(
      emp.nomeBanco,
      "insert into produtos (id, nome, unidade_id, preco_venda) values ($1, 'PRODUTO QUE FALTAVA', $2, 10)",
      [desconhecido, un],
    );
    const linha = await idDe('select id from eventos_recebidos where evento_id = $1', [e.evento_id]);
    const rep = await amb.http().post(`/api/eventos-recebidos/${linha}/reprocessar`).set(bearer()).send({});
    expect(rep.status, JSON.stringify(rep.body)).toBe(200);
    const [st] = await consultar<{ status: string }>(
      emp.nomeBanco,
      'select status from eventos_recebidos where evento_id = $1',
      [e.evento_id],
    );
    expect(st!.status).toBe('aplicado');
    const contas = await contasDaVenda(v.vendas.id);
    expect(contas).toEqual([
      expect.objectContaining({ valor_total: '30.00', conta_corrente_prevista_id: adquirente }),
    ]);
  });

  it('a "Avarias" vira despesa quitada pelo custo, sem conta corrente nem movimento de dinheiro', async () => {
    const p = await novoPonto();
    const v = venda(p, [{ forma: avarias, tipo: 'consumo_interno', valor: '20.00' }]);
    const [r] = await pushOk(p, [evento(p, 'venda.finalizada', v)]);
    expect(r, JSON.stringify(r)).toMatchObject({
      status: 'aplicado',
      resultado: { financeiro: { criadas: 1, baixas: 1 } },
    });
    const [conta] = await contasDaVenda(v.vendas.id);
    const [custo] = await consultar<{ custo_total: string }>(
      emp.nomeBanco,
      'select custo_total::text from vendas where id = $1',
      [v.vendas.id],
    );
    expect(conta).toMatchObject({
      tipo: 'pagar',
      origem: 'baixa_interna',
      origem_item: '',
      valor_total: custo!.custo_total,
    });
    expect(Number(custo!.custo_total)).toBeGreaterThan(0);
    expect((await parcelasDaConta(conta!.id)).map((x) => x.situacao)).toEqual(['quitada']);
    const [baixa] = await consultar<{ conta_corrente_id: string | null; movimento: string | null }>(
      emp.nomeBanco,
      `select b.conta_corrente_id, b.movimento_conta_corrente_id as movimento
         from baixas_financeiras b join parcelas_financeiras pa on pa.id = b.parcela_id where pa.conta_id = $1`,
      [conta!.id],
    );
    expect(baixa).toEqual({ conta_corrente_id: null, movimento: null });
    // O detalhe traz a despesa, sem pagamento (ela junta os pagamentos da baixa interna).
    const d = await amb.http().get(`/api/vendas/${v.vendas.id}`).set(bearer());
    expect(d.status).toBe(200);
    expect((d.body as VendaDetalhe).contas).toEqual([
      expect.objectContaining({
        id: conta!.id,
        tipo: 'pagar',
        valorTotal: custo!.custo_total,
        pagamentoVendaId: null,
      }),
    ]);
    vendaAvarias = v;
  });

  it('a gorjeta vira a segunda conta a receber do pagamento (o passivo a repassar), e o detalhe a liga ao pagamento pela chave', async () => {
    const p = await novoPonto();
    const v = venda(p, [cartao3x('99.00', { valor_taxa_servico: '9.00' })]);
    const [r] = await pushOk(p, [evento(p, 'venda.finalizada', v)]);
    expect(r, JSON.stringify(r)).toMatchObject({
      status: 'aplicado',
      resultado: { financeiro: { criadas: 2 } },
    });
    const pagamento = v.pagamentos_venda[0]!.id;
    const contas = await contasDaVenda(v.vendas.id);
    expect(contas.map((c) => [c.tipo, c.origem_item, c.valor_total])).toEqual([
      ['receber', pagamento, '90.00'],
      ['receber', `${pagamento}:gorjeta`, '9.00'],
    ]);
    // O pagamento aponta só a principal: a da gorjeta chega ao pagamento pela chave `<pagamento>:gorjeta`.
    expect(await contaDoPagamento(pagamento)).toBe(contas[0]!.id);
    const d = await amb.http().get(`/api/vendas/${v.vendas.id}`).set(bearer());
    expect(d.status).toBe(200);
    expect((d.body as VendaDetalhe).contas.map((c) => [c.id, c.tipo, c.pagamentoVendaId])).toEqual([
      [contas[0]!.id, 'receber', pagamento],
      [contas[1]!.id, 'receber', pagamento],
    ]);
  });

  it('a recusa do núcleo (a conta que já existe com outro conteúdo) desfaz só o financeiro e abre o FINANCEIRO_PENDENTE', async () => {
    const p = await novoPonto();
    const v = venda(p, [cartao3x()]);
    const [r] = await pushOk(p, [evento(p, 'venda.finalizada', v)]);
    expect(r, JSON.stringify(r)).toMatchObject({
      status: 'aplicado',
      resultado: { financeiro: { criadas: 1 } },
    });
    const [conta] = await contasDaVenda(v.vendas.id);
    const antes = await parcelasDaConta(conta!.id);
    const [{ dias }] = (await consultar<{ dias: number }>(
      emp.nomeBanco,
      'select dias_recebimento as dias from formas_pagamento where id = $1',
      [cartao],
    )) as [{ dias: number }];
    // O prazo da forma muda depois (um campo fora da trava das marcas): o retroativo daria outros vencimentos.
    await consultar(emp.nomeBanco, 'update formas_pagamento set dias_recebimento = $1 where id = $2', [
      dias + 15,
      cartao,
    ]);
    try {
      const { resultado, depois } = await amb.servicos.tenancy.executarNaEmpresa(contexto, () =>
        amb.servicos.tenancy.cx().transacao(
          async (tx: DbEmpresa) => {
            const resultado = await aplicarFinanceiroDaVenda(tx, v.vendas.id, {
              canal: 'retroativo',
              origem: { origem: 'sistema' },
              alertar: true,
            });
            // A transação continua usável depois da recusa (o savepoint desfeito, não a transação abortada).
            const { rows } = await tx.execute<{ n: number }>(
              sql`select count(*)::int as n from contas_financeiras where origem_id = ${v.vendas.id}`,
            );
            return { resultado, depois: rows[0]!.n };
          },
          { travaVersao: true },
        ),
      );
      expect(resultado).toMatchObject({
        situacao: 'pendente',
        alertaNovo: true,
        pendencias: [{ motivo: 'nucleo_recusou', codigo: 'FINANCEIRO_DIVERGENTE' }],
      });
      expect(depois).toBe(1);
      expect(await parcelasDaConta(conta!.id)).toEqual(antes);
      expect(await alertaPendente(v.vendas.id)).toMatchObject({ severidade: 'critico', resolvido_em: null });
    } finally {
      await consultar(emp.nomeBanco, 'update formas_pagamento set dias_recebimento = $1 where id = $2', [
        dias,
        cartao,
      ]);
    }
    // O cadastro de volta: o retroativo reconhece a conta e fecha o alerta.
    expect(await retroativo(v.vendas.id)).toMatchObject({ situacao: 'gerado', pendenteFechado: true });
    expect((await alertaPendente(v.vendas.id))!.resolvido_em).not.toBeNull();
  });

  it('a recusa do banco no meio do push (um gatilho): a venda e o estoque ficam, o financeiro vira pendência', async () => {
    const p = await novoPonto();
    const v = venda(p, [cartao3x('30.00')]);
    // Um gatilho que recusa a conta só desta venda (o `raise exception` é o P0001).
    await consultar(
      emp.nomeBanco,
      `create or replace function fn_teste_recusa_conta() returns trigger language plpgsql as $$
       begin
         if new.origem_id = '${v.vendas.id}'::uuid then raise exception 'Recusa de teste da conta'; end if;
         return new;
       end $$`,
    );
    await consultar(
      emp.nomeBanco,
      `create trigger trg_teste_recusa_conta before insert on contas_financeiras
         for each row execute function fn_teste_recusa_conta()`,
    );
    try {
      const [r] = await pushOk(p, [evento(p, 'venda.finalizada', v)]);
      expect(r, JSON.stringify(r)).toMatchObject({
        status: 'aplicado',
        resultado: { financeiro: { pendente: true, motivos: ['nucleo_recusou'] } },
      });
      const [gravada] = await consultar<{ status: string }>(
        emp.nomeBanco,
        'select status from vendas where id = $1',
        [v.vendas.id],
      );
      expect(gravada!.status).toBe('finalizada');
      const [mov] = await consultar<{ n: number }>(
        emp.nomeBanco,
        "select count(*)::int as n from movimentos_estoque where documento_tipo = 'venda' and documento_id = $1",
        [v.vendas.id],
      );
      expect(mov!.n).toBe(1);
      expect(await contasDaVenda(v.vendas.id)).toEqual([]);
      expect(await contaDoPagamento(v.pagamentos_venda[0]!.id)).toBeNull();
      const alerta = await alertaPendente(v.vendas.id);
      expect(alerta).toMatchObject({ severidade: 'critico', resolvido_em: null });
      expect(alerta!.dados).toMatchObject({ pendencias: [{ motivo: 'nucleo_recusou', codigo: 'P0001' }] });
      expect(JSON.stringify(alerta!.dados)).toContain('Recusa de teste da conta');
    } finally {
      await consultar(emp.nomeBanco, 'drop trigger if exists trg_teste_recusa_conta on contas_financeiras');
      await consultar(emp.nomeBanco, 'drop function if exists fn_teste_recusa_conta()');
    }
    expect(await retroativo(v.vendas.id)).toMatchObject({ situacao: 'gerado', pendenteFechado: true });
    expect(await contasDaVenda(v.vendas.id)).toHaveLength(1);
  });
});

describe('as contas no detalhe da venda seguem as permissões de quem pede', () => {
  const entrarCom = async (login: string, permissoes: string[]) => {
    const [perfil] = await consultar<{ id: string }>(
      emp.nomeBanco,
      'insert into perfis (nome, descricao, chave_sistema) values ($1, $2, $1) returning id',
      [login, 'teste'],
    );
    for (const permissao of permissoes)
      await consultar(emp.nomeBanco, 'insert into perfis_permissoes (perfil_id, permissao) values ($1, $2)', [
        perfil!.id,
        permissao,
      ]);
    await criarUsuario(emp.nomeBanco, { login, perfil: login, lojas: [loja] });
    return amb.entrar(emp.codigo, login, SENHA_TESTE);
  };
  const contasVistas = async (token: string, v: Venda) => {
    const d = await amb.http().get(`/api/vendas/${v.vendas.id}`).set(bearer(token));
    expect(d.status, JSON.stringify(d.body)).toBe(200);
    return (d.body as VendaDetalhe).contas.map((c) => [c.tipo, c.valorTotal]);
  };

  it('sem as permissões do financeiro, nenhuma conta; a baixa interna (o custo) só com "Ver lucro"', async () => {
    const soVendas = await entrarCom('so_vendas', ['vendas.ver']);
    expect(await contasVistas(soVendas, vendaCartao)).toEqual([]);
    expect(await contasVistas(soVendas, vendaAvarias)).toEqual([]);
    const receber = await entrarCom('vendas_receber', ['vendas.ver', 'contas_receber.ver']);
    expect(await contasVistas(receber, vendaCartao)).toEqual([['receber', '90.00']]);
    expect(await contasVistas(receber, vendaAvarias)).toEqual([]);
    // "Contas a pagar: Ver" sem "Ver lucro": a despesa da baixa interna é o custo, que o detalhe esconde.
    const pagar = await entrarCom('vendas_pagar', ['vendas.ver', 'contas_pagar.ver']);
    expect(await contasVistas(pagar, vendaCartao)).toEqual([]);
    expect(await contasVistas(pagar, vendaAvarias)).toEqual([]);
    const pagarLucro = await entrarCom('vendas_pagar_lucro', [
      'vendas.ver',
      'contas_pagar.ver',
      'vendas.ver_lucro',
    ]);
    expect(await contasVistas(pagarLucro, vendaAvarias)).toEqual([['pagar', expect.any(String)]]);
  });
});

describe('o financeiro da venda do ERP', () => {
  const finalizar = async (corpo: Payload) => {
    const rascunho = await amb.http().post('/api/vendas').set(bearer()).send({ lojaId: loja });
    expect(rascunho.status, JSON.stringify(rascunho.body)).toBe(201);
    const r = await amb
      .http()
      .post(`/api/vendas/${rascunho.body.id}/finalizar`)
      .set(bearer())
      // O cliente do teste não tem limite próprio (o padrão é R$ 0,00): desde o F4-B24 o Finalizar recusa o a prazo
      // acima do disponível, e o admin (Master, com `pessoas.editar_credito`) passa com a confirmação.
      .send({ versao: rascunho.body.versao, confirmarLimite: true, ...corpo });
    return { id: rascunho.body.id as string, r };
  };

  it('a caderneta e o dinheiro por venda (o dinheiro quitado na "Caixa – loja")', async () => {
    const { id, r } = await finalizar({
      clienteId: cliente,
      itens: [{ produtoId: produto, quantidade: '5' }],
      pagamentos: [
        { formaPagamentoId: caderneta, valor: '30.00', parcelas: 2 },
        { formaPagamentoId: dinheiro, valor: '20.00' },
      ],
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const contas = await contasDaVenda(id);
    expect(contas.map((c) => [c.tipo, c.pessoa_id, c.valor_total])).toEqual([
      ['receber', cliente, '30.00'],
      ['receber', cliente, '20.00'],
    ]);
    expect((await parcelasDaConta(contas[0]!.id)).map((x) => x.situacao)).toEqual(['em_aberto', 'em_aberto']);
    expect((await parcelasDaConta(contas[1]!.id)).map((x) => x.situacao)).toEqual(['quitada']);
    const [baixa] = await consultar<{ conta_corrente_id: string }>(
      emp.nomeBanco,
      `select b.conta_corrente_id from baixas_financeiras b join parcelas_financeiras pa on pa.id = b.parcela_id
        where pa.conta_id = $1`,
      [contas[1]!.id],
    );
    expect(baixa!.conta_corrente_id).toBe(caixaLoja);
  });

  it('a forma sem conta corrente recusa com 422 financeiro_pendente, e a venda continua rascunho', async () => {
    const { id, r } = await finalizar({
      itens: [{ produtoId: produto, quantidade: '1' }],
      pagamentos: [{ formaPagamentoId: debito, valor: '10.00' }],
    });
    expect(r.status, JSON.stringify(r.body)).toBe(422);
    expect(r.body.detalhes).toMatchObject({ codigo: 'financeiro_pendente' });
    const [v] = await consultar<{ status: string }>(
      emp.nomeBanco,
      'select status from vendas where id = $1',
      [id],
    );
    expect(v!.status).toBe('rascunho');
    expect(await contasDaVenda(id)).toEqual([]);
  });
});

describe('a trava das marcas da forma usada (F4-Q5 = D298)', () => {
  const alterar = async (id: string, mudar: Payload) => {
    const atual = await amb.http().get(`/api/formas-pagamento/${id}`).set(bearer());
    expect(atual.status).toBe(200);
    const { id: _id, usadaEmVenda: _u, senhaLiberacaoDefinida: _s, ...corpo } = atual.body as Payload;
    return amb
      .http()
      .put(`/api/formas-pagamento/${id}`)
      .set(bearer())
      .send({ ...corpo, ...mudar });
  };

  it('a caderneta usada não muda o "a prazo" nem o "lança quitada"; os outros campos mudam', async () => {
    const r = await alterar(caderneta, { aPrazo: false, lancaQuitada: true });
    expect(r.status, JSON.stringify(r.body)).toBe(422);
    expect(r.body.campos).toEqual({
      aPrazo: [MENSAGEM_MARCA_FORMA_USADA],
      lancaQuitada: [MENSAGEM_MARCA_FORMA_USADA],
    });
    const ok = await alterar(caderneta, { descricao: 'Caderneta da loja' });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
  });

  it('a forma nova: "a prazo" só em crediário, crédito do funcionário e boleto (a `outros` a prazo é recusada)', async () => {
    const criar = (corpo: Payload) =>
      amb
        .http()
        .post('/api/formas-pagamento')
        .set(bearer())
        .send({ meioPagamentoFiscal: '99', descricaoFiscal: 'Outros', integracao: 'nenhuma', ...corpo });
    const outros = await criar({
      descricao: 'Fiado solto',
      tipoForma: 'outros',
      aPrazo: true,
      exigePessoa: true,
      lancaQuitada: false,
    });
    expect(outros.status).toBe(422);
    expect(Object.keys(outros.body.campos)).toContain('aPrazo');
    const boletoErrado = await criar({
      descricao: 'Boleto errado',
      tipoForma: 'crediario',
      eBoleto: true,
      exigePessoa: true,
      lancaQuitada: false,
    });
    expect(boletoErrado.status).toBe(422);
    expect(Object.keys(boletoErrado.body.campos)).toContain('eBoleto');
    const crediario = await criar({
      descricao: 'Fiado da loja',
      tipoForma: 'crediario',
      aPrazo: true,
      exigePessoa: true,
      lancaQuitada: false,
    });
    expect(crediario.status, JSON.stringify(crediario.body)).toBe(201);
    // Na forma ainda não usada, a marca muda; o tipo incoerente com ela, não.
    const paraOutros = await alterar(crediario.body.id as string, { tipoForma: 'outros' });
    expect(paraOutros.status).toBe(422);
    expect(Object.keys(paraOutros.body.campos)).toEqual(['aPrazo']);
    const semPrazo = await alterar(crediario.body.id as string, { aPrazo: false });
    expect(semPrazo.status, JSON.stringify(semPrazo.body)).toBe(200);
  });
});
