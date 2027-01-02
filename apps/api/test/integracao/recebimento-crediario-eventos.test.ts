/**
 * O handler do recebimento de crediário no caixa (Fase 4, F4-B25; SYNC 9.25, 10.1; PDV 16.13; F4-Q10 = D303; README
 * da API › decisões 336 e 337), com a integração do financeiro ligada (a venda a prazo vira a parcela da pessoa):
 *
 * - o critério do PDV 16.13: R$ 150,00 em dinheiro com troco contra 3 parcelas de R$ 100,00 (a primeira vencida, com os
 *   juros e a multa primeiro, quitada; a segunda com a baixa parcial; a terceira intocada), as baixas `crediario_caixa` na
 *   Caixa – Loja, o crédito da pessoa refeito, a auditoria `criar` com o resumo do financeiro; o reenvio com o mesmo conteúdo volta
 *   `ja_existia` e, com outro conteúdo, `AGREGADO_DIVERGENTE`;
 * - o a maior (D303): dois caixas offline na mesma parcela e a baixa do escritório antes do caixa: o excedente vira a conta
 *   de crédito do cliente (`credito_cliente`, a pagar), a conta a receber quitada do dinheiro que entrou a mais, o
 *   `excedente` no recebimento e o `RECEBIMENTO_CREDIARIO_A_MAIOR` com o "Ciente"; o alerta aparece no resumo financeiro
 *   da pessoa e no Dashboard; a parcela desconhecida não recusa (vai inteira para o excedente);
 * - o PIX na conta corrente da forma e o cartão na conta da adquirente (a baixa da parcela sem conta corrente);
 * - o divergente (D314, padrão até a confirmação do dono): os juros que o caixa cobrou ficam na baixa, com o
 *   `RECEBIMENTO_CREDIARIO_DIVERGENTE` `info`; o pagamento menor que os encargos da parcela atrasada (os juros ou a
 *   multa cortados pelo valor, D309) não diverge;
 * - o desconto de juros na baixa; o excedente pago no cartão só na conta da adquirente (sem a conta quitada);
 * - a venda a prazo com a parcela paga no caixa: o ERP não estorna a baixa do caixa, e o cancelamento manda ao caixa;
 * - o cadastro incompleto (a forma sem plano de contas): o recebimento fica gravado com o `FINANCEIRO_PENDENTE`, no
 *   Dashboard (com a sessão) e no resumo financeiro da pessoa;
 * - o retroativo (fase `recebimentos`): o recebimento de quando a integração estava desligada e o pendente do próprio
 *   teste ganham as baixas (sem o divergente), o pendente fecha; a segunda rodada não grava de novo;
 * - o tipo fora do `versoes_schema` até o F4-B29.
 *
 * Os nomes, valores e ids são inventados.
 */
import { createHash, generateKeyPairSync, type KeyObject } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
  CONTRATOS_EVENTOS,
  jcs,
  respostaPushSchema,
  type Ativar,
  type CreditoPessoa,
  type Dashboard,
  type ResultadoRetroativoFinanceiro,
} from '@genesis/shared';
import { drizzle, type NodePgClient } from 'drizzle-orm/node-postgres';
import { uuidv7 } from 'uuidv7';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { executorLoteDoCliente, reprocessarFinanceiro } from '../../src/financeiro/integracao/retroativo.js';
import { versoesSchemaAceitas } from '../../src/sync/eventos.js';
import type { DbEmpresa } from '../../src/tenancy/tenancy.js';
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

let amb: Ambiente;
let emp: EmpresaTeste;
let loja: string;
let tokenAdmin: string;
let operador: string;
let dinheiro: string;
let pix: string;
let debito: string;
let credito: string;
let caderneta: string;
let produto: string;
let caixaLoja: string;
let contaPix: string;
let hoje: string;

type Payload = Record<string, unknown>;

const spki = (k: KeyObject) => k.export({ type: 'spki', format: 'der' }).toString('base64');
const agora = () => new Date().toISOString();
const horasAtras = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();
const bearer = (tk = tokenAdmin) => ({ Authorization: `Bearer ${tk}` });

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

/** Um caixa com o terminal ativado pelo `/sync/ativar` real e a sessão aberta (há 5 h). */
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
    evento(p, 'caixa.aberto', {
      sessoes_caixa: {
        id: p.sessao,
        ...linhaDoPonto(p),
        operador_id: operador,
        status: 'aberta',
        dia_operacional: hoje,
        aberta_em: horasAtras(5),
        fundo_troco: '0.00',
      },
      movimentos_caixa: [],
    }),
  ]);
  expect(aberto, JSON.stringify(aberto)).toMatchObject({ status: 'aplicado' });
  return p;
}

/** Uma venda a prazo na Caderneta de um item de R$ `valor`; devolve o id da parcela que ela gerou. */
async function venderFiado(p: Ponto, valor: string, pessoaId: string): Promise<string> {
  const id = uuidv7();
  const numero = ++p.venda;
  const finalizada = horasAtras(0.5);
  const [r] = await pushOk(p, [
    evento(p, 'venda.finalizada', {
      vendas: {
        id,
        numero,
        numero_exibicao: `L01-C${String(p.numero).padStart(2, '0')}-${String(numero).padStart(6, '0')}`,
        ...linhaDoPonto(p),
        sessao_caixa_id: p.sessao,
        tipo: 'pdv',
        status: 'finalizada',
        dia_operacional: hoje,
        operador_id: operador,
        cliente_id: pessoaId,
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
          descricao: 'PRODUTO DO TESTE',
          unidade: 'UN',
          quantidade: '1.000',
          preco_tabela: `${valor}00`,
          preco_unitario: `${valor}00`,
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
          forma_pagamento_id: caderneta,
          descricao_forma: 'Caderneta',
          meio_pagamento_fiscal: '05',
          tipo_forma: 'crediario',
          valor,
          lanca_quitada: false,
          pessoa_id: pessoaId,
        },
      ],
      parcelas_venda: [],
      vasilhames: [],
    }),
  ]);
  expect(r, JSON.stringify(r)).toMatchObject({ status: 'aplicado' });
  const [parcela] = await consultar<{ id: string }>(
    emp.nomeBanco,
    `select p.id from parcelas_financeiras p join contas_financeiras c on c.id = p.conta_id
      where c.venda_id = $1 order by p.numero`,
    [id],
  );
  expect(parcela, 'a venda a prazo gerou a parcela').toBeDefined();
  return parcela!.id;
}

async function novaPessoa(): Promise<string> {
  const [p] = await consultar<{ id: string }>(
    emp.nomeBanco,
    "insert into pessoas (nome, tipo, limite_compras) values ($1, 'PF', null) returning id",
    [`Cliente ${uuidv7().slice(-6)}`],
  );
  return p!.id;
}

interface Item {
  parcela: string;
  principal: string;
  juros?: string;
  multa?: string;
}

interface Pagamento {
  forma: 'dinheiro' | 'pix' | 'cartao_debito' | 'cartao_credito';
  valor: string;
  recebido?: string;
}

const FORMAS = {
  dinheiro: { descricao: 'Dinheiro', meio: '01', id: () => dinheiro },
  pix: { descricao: 'PIX', meio: '17', id: () => pix },
  cartao_debito: { descricao: 'Cartão de Débito', meio: '04', id: () => debito },
  cartao_credito: { descricao: 'Cartão de Crédito', meio: '03', id: () => credito },
} as const;

/**
 * O `crediario.recebido` do caixa (a soma das parcelas e dos pagamentos como o `alocarRecebimento` do PDV; o `desconto`
 * de juros sai do total).
 */
function recebimento(
  p: Ponto,
  pessoaId: string,
  itens: Item[],
  pagamentos: Pagamento[],
  saldoLocalAntes: string,
  desconto = '0.00',
): Payload {
  const id = uuidv7();
  const soma = (f: (i: Item) => string | undefined) =>
    itens.reduce((s, i) => s + Number(f(i) ?? '0'), 0).toFixed(2);
  const juros = soma((i) => i.juros);
  const multa = soma((i) => i.multa);
  const total = (Number(soma((i) => i.principal)) + Number(juros) + Number(multa) - Number(desconto)).toFixed(
    2,
  );
  return {
    recebimentos_crediario: {
      id,
      sessao_caixa_id: p.sessao,
      loja_id: loja,
      caixa_id: p.caixa,
      terminal_id: p.terminal,
      operador_id: operador,
      pessoa_id: pessoaId,
      valor_total: total,
      valor_juros: juros,
      valor_multa: multa,
      valor_desconto: desconto,
      parcelas: itens.map((i) => ({
        parcela_financeira_id: i.parcela,
        valor_principal: i.principal,
        juros: i.juros ?? '0.00',
        multa: i.multa ?? '0.00',
      })),
      ocorrido_em: horasAtras(0.2),
      cancelado: false,
      cancelado_em: null,
      cancelado_por_id: null,
      motivo_cancelamento: null,
    },
    pagamentos_recebimento_crediario: pagamentos.map((pg, i) => {
      const f = FORMAS[pg.forma];
      const troco = pg.recebido ? (Number(pg.recebido) - Number(pg.valor)).toFixed(2) : '0.00';
      return {
        id: uuidv7(),
        recebimento_crediario_id: id,
        sequencia: i + 1,
        forma_pagamento_id: f.id(),
        descricao_forma: f.descricao,
        meio_pagamento_fiscal: f.meio,
        tipo_forma: pg.forma,
        valor: pg.valor,
        valor_recebido: pg.recebido ?? pg.valor,
        troco,
        parcelas: 1,
        status: 'aprovado',
        lanca_quitada: pg.forma === 'dinheiro' || pg.forma === 'pix',
        taxa_pct: '0.0000',
        pessoa_id: null,
        data_pagamento: hoje,
      };
    }),
    saldo_local_antes: saldoLocalAntes,
  };
}

const idRecebimento = (r: Payload) => (r.recebimentos_crediario as { id: string }).id;
const idsPagamentos = (r: Payload) =>
  (r.pagamentos_recebimento_crediario as { id: string }[]).map((p) => p.id);

async function receber(p: Ponto, payload: Payload): Promise<Resultado> {
  const [r] = await pushOk(p, [evento(p, 'crediario.recebido', payload)]);
  return r!;
}

const parcela = async (id: string) =>
  (
    await consultar<{ situacao: string; valor_pago: string }>(
      emp.nomeBanco,
      'select situacao, valor_pago::text from parcelas_financeiras where id = $1',
      [id],
    )
  )[0]!;

interface BaixaLinha {
  parcela_id: string;
  valor_pago: string;
  juros: string;
  multa: string;
  origem: string;
  conta_corrente_id: string | null;
  forma_pagamento_id: string | null;
}

const baixasDa = (parcelaId: string) =>
  consultar<BaixaLinha>(
    emp.nomeBanco,
    `select parcela_id, valor_pago::text, juros::text, multa::text, origem, conta_corrente_id, forma_pagamento_id
       from baixas_financeiras where parcela_id = $1 and not estornada order by criado_em`,
    [parcelaId],
  );

const saldoAberto = async (pessoaId: string) =>
  (
    await consultar<{ saldo: string }>(
      emp.nomeBanco,
      'select saldo_aberto::text as saldo from saldos_credito_pessoas where pessoa_id = $1',
      [pessoaId],
    )
  )[0]?.saldo ?? '0.00';

interface AlertaLinha {
  id: string;
  tipo: string;
  severidade: string;
  resolvido_em: Date | null;
  dados: Record<string, unknown>;
}

const alertasDo = (recebimentoId: string) =>
  consultar<AlertaLinha>(
    emp.nomeBanco,
    `select id, tipo, severidade, resolvido_em, dados from alertas
      where entidade = 'recebimentos_crediario' and registro_id = $1 and excluido_em is null order by criado_em`,
    [recebimentoId],
  );

/** A sugestão da nuvem para a baixa da parcela hoje (os juros e a multa que o caixa, com o espelho em dia, cobra). */
async function sugestao(parcelaId: string): Promise<{ juros: string; multa: string }> {
  const s = await amb
    .http()
    .get(`/api/contas-receber/parcelas/${parcelaId}/sugestao-baixa`)
    .query({ data: hoje })
    .set(bearer());
  expect(s.status, JSON.stringify(s.body)).toBe(200);
  return { juros: s.body.juros as string, multa: s.body.multa as string };
}

const idDe = async (q: string, params: unknown[] = []) =>
  ((await consultar<{ id: string }>(emp.nomeBanco, q, params))[0] as { id: string }).id;

/**
 * A chave da integração direto no banco: a rota não a desliga depois de ligada (F4-B15b), e o teste precisa de um
 * recebimento "de antes" (como o `consultas-online-credito.test.ts`).
 */
async function ligarIntegracao(ligada: boolean) {
  await consultar(
    emp.nomeBanco,
    `update configuracoes set valor = $1::jsonb where escopo = 'empresa' and chave = 'financeiro.integracao_ligada'`,
    [JSON.stringify(ligada)],
  );
}

/** O vencimento da parcela `dias` para trás, sem trigger (o relógio falso do `credito-atraso.test.ts`). */
async function vencerHa(parcelaId: string, dias: number): Promise<void> {
  const c = await conectar(emp.nomeBanco);
  try {
    await c.query('begin');
    await c.query('set local session_replication_role = replica');
    await c.query(`update parcelas_financeiras set vencimento = $2::date - $3::int where id = $1`, [
      parcelaId,
      hoje,
      dias,
    ]);
    await c.query(
      `update parcelas_credito_pessoas set vencimento = $2::date - $3::int, inicio_juros = $2::date - $3::int
        where parcela_financeira_id = $1`,
      [parcelaId, hoje, dias],
    );
    await c.query('commit');
  } finally {
    await c.end();
  }
}

/** O retroativo pelo executor do comando (`db:reprocessar-financeiro`), como o `financeiro-retroativo.test.ts`. */
async function retroativo(): Promise<ResultadoRetroativoFinanceiro> {
  const c = await conectar(emp.nomeBanco);
  try {
    const db = drizzle(c as unknown as NodePgClient) as unknown as DbEmpresa;
    return await reprocessarFinanceiro({
      origem: { origem: 'sistema', usuarioId: null, usuarioNome: 'db:reprocessar-financeiro' },
      executarLote: executorLoteDoCliente(c),
      ler: (fn) => fn(db),
    });
  } finally {
    await c.end();
  }
}

beforeAll(async () => {
  amb = await criarAmbiente({ env: { DASHBOARD_CACHE_MS: '0' } });
  emp = await amb.criarEmpresa();
  await consultar(amb.bancoControle, 'update empresas set limite_terminais = 20 where codigo = $1', [
    emp.codigo,
  ]);
  loja = await criarLoja(emp.nomeBanco, 1, 'Loja 1 - Centro');
  tokenAdmin = await amb.entrar(emp.codigo, 'admin', emp.senha);
  hoje = (
    await consultar<{ hoje: string }>(
      emp.nomeBanco,
      `select (now() at time zone coalesce((select fuso_horario from empresa limit 1), 'America/Sao_Paulo'))::date::text
              as hoje`,
    )
  )[0]!.hoje;
  operador = await idDe("select id from usuarios where login = 'admin'");
  const forma = (descricao: string) =>
    idDe('select id from formas_pagamento where descricao = $1 and excluido_em is null', [descricao]);
  dinheiro = await forma('Dinheiro');
  pix = await forma('PIX');
  debito = await forma('Cartão de Débito');
  credito = await forma('Cartão de Crédito');
  caderneta = await forma('Caderneta');
  const un = await idDe("select id from unidades_medida where sigla = 'UN' and excluido_em is null");
  const r = await amb
    .http()
    .post('/api/produtos')
    .set(bearer())
    .send({ nome: 'CERVEJA F4B25', unidadeId: un, precoVenda: '10', precoCusto: '4' });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  produto = r.body.id as string;
  // A integração do financeiro ligada (F4-B15b), com a Caixa – Loja da loja e as formas com plano de contas.
  const planoVendas = await idDe("select id from planos_contas where chave_sistema = 'vendas_pdv'");
  caixaLoja =
    (
      await consultar<{ id: string }>(
        emp.nomeBanco,
        `insert into contas_correntes (descricao, tipo, loja_id, data_saldo, chave_sistema)
         values ('Caixa – Loja 1', 'caixa', $1::uuid, '2020-01-01', 'caixa_loja:' || $1::text)
       on conflict do nothing returning id`,
        [loja],
      )
    )[0]?.id ??
    (await idDe("select id from contas_correntes where chave_sistema = 'caixa_loja:' || $1", [loja]));
  await consultar(
    emp.nomeBanco,
    'update formas_pagamento set plano_contas_id = $1 where id = any($2::uuid[])',
    [planoVendas, [dinheiro, pix, debito, credito, caderneta]],
  );
  contaPix = await idDe('select conta_corrente_id as id from formas_pagamento where id = $1', [pix]);
  // Os juros e a multa da empresa (o caixa calcula igual à nuvem, F4-B2): 3% ao mês e 2% de multa.
  for (const [chave, valor] of [
    ['financeiro.juros_mes_pct', '3'],
    ['financeiro.multa_pct', '2'],
  ])
    await consultar(
      emp.nomeBanco,
      `insert into configuracoes (escopo, chave, valor) values ('empresa', $1, to_jsonb($2::text))`,
      [chave, valor],
    );
  const liga = await amb
    .http()
    .put('/api/configuracoes')
    .set(bearer())
    .send({
      lojaId: null,
      valores: { 'financeiro.integracao_ligada': true, 'vendas.valida_estoque': false },
    });
  expect(liga.status, JSON.stringify(liga.body)).toBe(200);
}, 120_000);

afterAll(async () => {
  await amb?.fechar();
});

describe('o recebimento de crediário no caixa (F4-B25; SYNC 9.25; PDV 16.13)', () => {
  it('o critério do PDV 16.13: R$ 150,00 contra 3 parcelas de R$ 100,00, com os juros e a multa primeiro', async () => {
    const p = await novoPonto();
    const pessoa = await novaPessoa();
    const p1 = await venderFiado(p, '100.00', pessoa);
    const p2 = await venderFiado(p, '100.00', pessoa);
    const p3 = await venderFiado(p, '100.00', pessoa);
    expect(await saldoAberto(pessoa)).toBe('300.00');
    // A primeira venceu há 40 dias: o caixa cobra os juros e a multa dela como a nuvem sugere (o mesmo cálculo).
    await vencerHa(p1, 40);
    const s = await amb
      .http()
      .get(`/api/contas-receber/parcelas/${p1}/sugestao-baixa`)
      .query({ data: hoje })
      .set(bearer());
    expect(s.status, JSON.stringify(s.body)).toBe(200);
    const juros = s.body.juros as string;
    const multa = s.body.multa as string;
    expect(Number(juros)).toBeGreaterThan(0);
    expect(Number(multa)).toBeGreaterThan(0);
    const resto = (150 - 100 - Number(juros) - Number(multa)).toFixed(2);

    const payload = recebimento(
      p,
      pessoa,
      [
        { parcela: p1, principal: '100.00', juros, multa },
        { parcela: p2, principal: resto },
      ],
      [{ forma: 'dinheiro', valor: '150.00', recebido: '160.00' }],
      '300.00',
    );
    const r = await receber(p, payload);
    expect(r, JSON.stringify(r)).toMatchObject({
      status: 'aplicado',
      resultado: { recebimento_crediario_id: idRecebimento(payload), baixas: 2, excedente: '0.00' },
    });
    // Os juros e a multa do caixa são os da nuvem, e o saldo que ele via também: sem o divergente.
    expect(r.resultado!.alertas).toBeUndefined();
    const base = {
      origem: 'crediario_caixa',
      conta_corrente_id: caixaLoja,
      forma_pagamento_id: dinheiro,
    };
    expect(await parcela(p1)).toEqual({ situacao: 'quitada', valor_pago: '100.00' });
    expect(await baixasDa(p1)).toEqual([
      {
        parcela_id: p1,
        valor_pago: (100 + Number(juros) + Number(multa)).toFixed(2),
        juros,
        multa,
        ...base,
      },
    ]);
    expect(await parcela(p2)).toEqual({ situacao: 'parcial', valor_pago: resto });
    expect(await baixasDa(p2)).toEqual([
      { parcela_id: p2, valor_pago: resto, juros: '0.00', multa: '0.00', ...base },
    ]);
    expect(await baixasDa(p3)).toEqual([]);
    expect(await saldoAberto(pessoa)).toBe((200 - Number(resto)).toFixed(2));
    expect(await alertasDo(idRecebimento(payload))).toEqual([]);
    const [aud] = await consultar<{ acao: string; localizacao: string; depois: Record<string, unknown> }>(
      emp.nomeBanco,
      `select acao, localizacao, depois from auditoria
        where entidade = 'recebimentos_crediario' and registro_id = $1`,
      [idRecebimento(payload)],
    );
    expect(aud).toMatchObject({
      acao: 'criar',
      localizacao: 'PDV › Recebimento de crediário',
      depois: { pessoa_id: pessoa, valor_total: '150.00', financeiro: { excedente: '0.00' } },
    });
    expect((aud!.depois.financeiro as { baixas: unknown[] }).baixas).toHaveLength(2);

    // O reenvio (outro evento, o mesmo conteúdo): `ja_existia`, sem baixa nova.
    const de_novo = await receber(p, payload);
    expect(de_novo, JSON.stringify(de_novo)).toMatchObject({
      status: 'aplicado',
      resultado: { recebimento_crediario_id: idRecebimento(payload), ja_existia: true },
    });
    expect(await baixasDa(p1)).toHaveLength(1);
    // Com outro conteúdo no mesmo id: recusa (a camada 2 da idempotência).
    const outro = structuredClone(payload) as {
      recebimentos_crediario: { valor_total: string; parcelas: { valor_principal: string }[] };
      pagamentos_recebimento_crediario: { valor: string; valor_recebido: string; troco: string }[];
    };
    outro.recebimentos_crediario.valor_total = '149.00';
    outro.recebimentos_crediario.parcelas[1]!.valor_principal = (Number(resto) - 1).toFixed(2);
    Object.assign(outro.pagamentos_recebimento_crediario[0]!, { valor: '149.00', troco: '11.00' });
    const divergente = await receber(p, outro as unknown as Payload);
    expect(divergente.status, JSON.stringify(divergente)).not.toBe('aplicado');
    expect(divergente.erro?.codigo).toBe('AGREGADO_DIVERGENTE');
  });

  it('dois caixas offline na mesma parcela: o segundo vira crédito do cliente com o alerta a maior e o Ciente', async () => {
    const a = await novoPonto();
    const b = await novoPonto();
    const pessoa = await novaPessoa();
    const p1 = await venderFiado(a, '80.00', pessoa);
    const primeiro = recebimento(
      a,
      pessoa,
      [{ parcela: p1, principal: '80.00' }],
      [{ forma: 'dinheiro', valor: '80.00' }],
      '80.00',
    );
    expect(await receber(a, primeiro)).toMatchObject({ status: 'aplicado', resultado: { baixas: 1 } });

    // O caixa B recebeu a mesma parcela offline, com o espelho de antes (o saldo de 80 que a nuvem já não tem).
    const segundo = recebimento(
      b,
      pessoa,
      [{ parcela: p1, principal: '80.00' }],
      [{ forma: 'dinheiro', valor: '80.00' }],
      '80.00',
    );
    const r = await receber(b, segundo);
    expect(r, JSON.stringify(r)).toMatchObject({
      status: 'aplicado',
      resultado: { baixas: 0, excedente: '80.00' },
    });
    expect(r.resultado!.alertas).toEqual(
      expect.arrayContaining(['RECEBIMENTO_CREDIARIO_A_MAIOR', 'RECEBIMENTO_CREDIARIO_DIVERGENTE']),
    );
    const id = idRecebimento(segundo);
    const [pg] = idsPagamentos(segundo);
    expect(await baixasDa(p1)).toHaveLength(1);
    const [gravado] = await consultar<{ excedente: string }>(
      emp.nomeBanco,
      'select excedente::text from recebimentos_crediario where id = $1',
      [id],
    );
    expect(gravado!.excedente).toBe('80.00');
    // O crédito do cliente (a pagar, a quitar na devolução ou na compensação) e o dinheiro que entrou a mais.
    const contas = await consultar<{
      tipo: string;
      origem: string;
      origem_item: string;
      pessoa_id: string | null;
      valor_total: string;
      plano: string;
      situacoes: string[];
    }>(
      emp.nomeBanco,
      `select c.tipo, c.origem, c.origem_item, c.pessoa_id, c.valor_total::text, pc.chave_sistema as plano,
              array(select p.situacao from parcelas_financeiras p where p.conta_id = c.id order by p.numero) as situacoes
         from contas_financeiras c join planos_contas pc on pc.id = c.plano_contas_id
        where c.origem_id = $1 order by c.tipo`,
      [id],
    );
    expect(contas).toEqual([
      {
        tipo: 'pagar',
        origem: 'credito_cliente',
        origem_item: '',
        pessoa_id: pessoa,
        valor_total: '80.00',
        plano: 'creditos_clientes',
        situacoes: ['em_aberto'],
      },
      {
        tipo: 'receber',
        origem: 'recebimento_crediario',
        origem_item: `${pg}:excedente`,
        pessoa_id: null,
        valor_total: '80.00',
        plano: 'creditos_clientes',
        situacoes: ['quitada'],
      },
    ]);
    const [aviso, info] = (await alertasDo(id)).sort((x, y) => x.tipo.localeCompare(y.tipo));
    expect(aviso).toMatchObject({
      tipo: 'RECEBIMENTO_CREDIARIO_A_MAIOR',
      severidade: 'aviso',
      resolvido_em: null,
      dados: {
        recebimento_id: id,
        sessao_caixa_id: b.sessao,
        pessoa_id: pessoa,
        excedente: '80.00',
        parcelas: [expect.objectContaining({ parcela_financeira_id: p1, motivo: 'parcela_quitada' })],
      },
    });
    expect(info).toMatchObject({
      tipo: 'RECEBIMENTO_CREDIARIO_DIVERGENTE',
      severidade: 'info',
      dados: { saldo_local_antes: '80.00', saldo_nuvem: '0.00' },
    });

    // O resumo financeiro da pessoa e o Dashboard mostram o a maior, com o recebimento e o excedente.
    const resumo = await amb.http().get(`/api/pessoas/${pessoa}/resumo-financeiro`).set(bearer());
    expect(resumo.status, JSON.stringify(resumo.body)).toBe(200);
    const creditoPessoa = resumo.body.credito as CreditoPessoa;
    expect(creditoPessoa.alertasRecebimento?.map((x) => x.tipo).sort()).toEqual([
      'RECEBIMENTO_CREDIARIO_A_MAIOR',
      'RECEBIMENTO_CREDIARIO_DIVERGENTE',
    ]);
    const daPessoa = creditoPessoa.alertasRecebimento!.find(
      (x) => x.tipo === 'RECEBIMENTO_CREDIARIO_A_MAIOR',
    )!;
    expect(daPessoa.recebimento).toEqual({ id, sessaoCaixaId: b.sessao, excedente: '80.00' });
    const d = await amb.http().get('/api/dashboard').set(bearer());
    expect(d.status, JSON.stringify(d.body)).toBe(200);
    const painel = (d.body as Dashboard).recebimentosCrediario!;
    expect(painel.recentes[0]).toMatchObject({
      alertaId: aviso!.id,
      tipo: 'RECEBIMENTO_CREDIARIO_A_MAIOR',
      severidade: 'aviso',
      pessoaId: pessoa,
      sessaoCaixaId: b.sessao,
      excedente: '80.00',
    });

    // O "Ciente" fecha o alerta (o escritório devolveu o dinheiro ou vai compensar).
    const ciente = await amb
      .http()
      .post(`/api/vales/alertas/${aviso!.id}/ciente`)
      .set(bearer())
      .send({ resolucao: 'Devolvido ao cliente no balcão' });
    expect(ciente.status, JSON.stringify(ciente.body)).toBe(204);
    const [fechado] = (await alertasDo(id)).filter((x) => x.tipo === 'RECEBIMENTO_CREDIARIO_A_MAIOR');
    expect(fechado!.resolvido_em).not.toBeNull();
  });

  it('a baixa do escritório antes do caixa e a parcela desconhecida: o que sobra vai para o crédito, sem recusa', async () => {
    const p = await novoPonto();
    const pessoa = await novaPessoa();
    const p1 = await venderFiado(p, '100.00', pessoa);
    const escritorio = await amb
      .http()
      .post(`/api/contas-receber/parcelas/${p1}/baixar`)
      .set(bearer())
      .send({ dataPagamento: hoje, contaCorrenteId: caixaLoja, valorPago: '30.00', juros: '0', multa: '0' });
    expect(escritorio.status, JSON.stringify(escritorio.body)).toBe(201);
    const desconhecida = uuidv7();
    const payload = recebimento(
      p,
      pessoa,
      [
        { parcela: p1, principal: '100.00' },
        { parcela: desconhecida, principal: '20.00' },
      ],
      [{ forma: 'dinheiro', valor: '120.00' }],
      '70.00',
    );
    const r = await receber(p, payload);
    expect(r, JSON.stringify(r)).toMatchObject({
      status: 'aplicado',
      resultado: { baixas: 1, excedente: '50.00' },
    });
    expect(await parcela(p1)).toEqual({ situacao: 'quitada', valor_pago: '100.00' });
    expect((await baixasDa(p1)).map((b) => [b.origem, b.valor_pago])).toEqual([
      ['manual', '30.00'],
      ['crediario_caixa', '70.00'],
    ]);
    const [aviso] = (await alertasDo(idRecebimento(payload))).filter(
      (x) => x.tipo === 'RECEBIMENTO_CREDIARIO_A_MAIOR',
    );
    expect(aviso!.dados).toMatchObject({
      excedente: '50.00',
      parcelas: expect.arrayContaining([
        expect.objectContaining({ parcela_financeira_id: p1, motivo: 'acima_do_saldo' }),
        expect.objectContaining({ parcela_financeira_id: desconhecida, motivo: 'parcela_desconhecida' }),
      ]),
    });
    // O saldo que o caixa via era o da nuvem: sem o divergente.
    expect((await alertasDo(idRecebimento(payload))).map((x) => x.tipo)).toEqual([
      'RECEBIMENTO_CREDIARIO_A_MAIOR',
    ]);
  });

  it('o PIX na conta corrente da forma e o cartão na conta da adquirente (a baixa da parcela sem conta corrente)', async () => {
    const p = await novoPonto();
    const pessoa = await novaPessoa();
    const p1 = await venderFiado(p, '60.00', pessoa);
    const p2 = await venderFiado(p, '40.00', pessoa);
    const payload = recebimento(
      p,
      pessoa,
      [
        { parcela: p1, principal: '60.00' },
        { parcela: p2, principal: '40.00' },
      ],
      [
        { forma: 'pix', valor: '60.00' },
        { forma: 'cartao_debito', valor: '40.00' },
      ],
      '100.00',
    );
    const r = await receber(p, payload);
    expect(r, JSON.stringify(r)).toMatchObject({
      status: 'aplicado',
      resultado: { baixas: 2, excedente: '0.00' },
    });
    expect(await baixasDa(p1)).toMatchObject([
      { valor_pago: '60.00', conta_corrente_id: contaPix, forma_pagamento_id: pix },
    ]);
    expect(await baixasDa(p2)).toMatchObject([
      { valor_pago: '40.00', conta_corrente_id: null, forma_pagamento_id: debito, origem: 'crediario_caixa' },
    ]);
    const [, cartao] = idsPagamentos(payload);
    const [adquirente] = await consultar<{
      id: string;
      tipo: string;
      pessoa_id: string | null;
      valor_total: string;
      forma_pagamento_id: string;
    }>(
      emp.nomeBanco,
      `select id, tipo, pessoa_id, valor_total::text, forma_pagamento_id from contas_financeiras
        where origem = 'recebimento_crediario' and origem_id = $1 and origem_item = $2`,
      [idRecebimento(payload), cartao],
    );
    expect(adquirente).toMatchObject({
      tipo: 'receber',
      pessoa_id: null,
      valor_total: '40.00',
      forma_pagamento_id: debito,
    });
    const [pg] = await consultar<{ conta_financeira_id: string | null }>(
      emp.nomeBanco,
      'select conta_financeira_id from pagamentos_recebimento_crediario where id = $1',
      [cartao],
    );
    expect(pg!.conta_financeira_id).toBe(adquirente!.id);
    expect(await saldoAberto(pessoa)).toBe('0.00');
  });

  it('os juros do caixa diferentes dos da nuvem: a baixa segue o caixa (D314) e abre o divergente `info`', async () => {
    const p = await novoPonto();
    const pessoa = await novaPessoa();
    const p1 = await venderFiado(p, '100.00', pessoa);
    // A parcela não venceu: a nuvem sugere juros 0; o caixa cobrou R$ 2,00 (o espelho com outra chave de juros).
    const payload = recebimento(
      p,
      pessoa,
      [{ parcela: p1, principal: '100.00', juros: '2.00' }],
      [{ forma: 'dinheiro', valor: '102.00' }],
      '100.00',
    );
    const r = await receber(p, payload);
    expect(r, JSON.stringify(r)).toMatchObject({
      status: 'aplicado',
      resultado: { baixas: 1, excedente: '0.00', alertas: ['RECEBIMENTO_CREDIARIO_DIVERGENTE'] },
    });
    expect(await baixasDa(p1)).toMatchObject([{ valor_pago: '102.00', juros: '2.00', multa: '0.00' }]);
    expect(await parcela(p1)).toMatchObject({ situacao: 'quitada' });
    const [a] = await alertasDo(idRecebimento(payload));
    expect(a).toMatchObject({
      tipo: 'RECEBIMENTO_CREDIARIO_DIVERGENTE',
      severidade: 'info',
      dados: {
        parcelas: [{ parcela_financeira_id: p1, juros_caixa: '2.00', juros_nuvem: '0.00' }],
      },
    });
  });

  it('o pagamento menor que os encargos da parcela atrasada: as baixas só nos juros e na multa, sem o divergente', async () => {
    const p = await novoPonto();
    const pessoa = await novaPessoa();
    const p1 = await venderFiado(p, '100.00', pessoa);
    const p2 = await venderFiado(p, '100.00', pessoa);
    await vencerHa(p1, 40);
    await vencerHa(p2, 40);
    const s1 = await sugestao(p1);
    expect(Number(s1.juros)).toBeGreaterThan(0.01);
    expect(Number(s1.multa)).toBeGreaterThan(0.01);
    // O cliente paga só metade dos juros da 1ª: o `alocarRecebimento` do caixa manda os juros cortados pelo valor e a
    // multa zero (D309), e a nuvem, que sugere os juros e a multa inteiros, não pode ver divergência nisso.
    const metade = (Math.floor(Number(s1.juros) * 50) / 100).toFixed(2);
    const soJuros = recebimento(
      p,
      pessoa,
      [{ parcela: p1, principal: '0.00', juros: metade, multa: '0.00' }],
      [{ forma: 'dinheiro', valor: metade }],
      await saldoAberto(pessoa),
    );
    const r1 = await receber(p, soJuros);
    expect(r1, JSON.stringify(r1)).toMatchObject({
      status: 'aplicado',
      resultado: { baixas: 1, excedente: '0.00' },
    });
    expect(r1.resultado!.alertas).toBeUndefined();
    expect(await baixasDa(p1)).toMatchObject([{ valor_pago: metade, juros: metade, multa: '0.00' }]);
    expect(await alertasDo(idRecebimento(soJuros))).toEqual([]);

    // Na 2ª o dinheiro acaba no meio da multa: os juros inteiros e metade da multa, também sem o divergente.
    const s2 = await sugestao(p2);
    const meiaMulta = (Math.floor(Number(s2.multa) * 50) / 100).toFixed(2);
    const valor = (Number(s2.juros) + Number(meiaMulta)).toFixed(2);
    const jurosEMeiaMulta = recebimento(
      p,
      pessoa,
      [{ parcela: p2, principal: '0.00', juros: s2.juros, multa: meiaMulta }],
      [{ forma: 'dinheiro', valor }],
      await saldoAberto(pessoa),
    );
    const r2 = await receber(p, jurosEMeiaMulta);
    expect(r2, JSON.stringify(r2)).toMatchObject({ status: 'aplicado', resultado: { baixas: 1 } });
    expect(r2.resultado!.alertas).toBeUndefined();
    expect(await baixasDa(p2)).toMatchObject([{ valor_pago: valor, juros: s2.juros, multa: meiaMulta }]);
    expect(await alertasDo(idRecebimento(jurosEMeiaMulta))).toEqual([]);
  });

  it('o desconto de juros do recebimento: a baixa leva o desconto e a parcela vencida fica quitada', async () => {
    const p = await novoPonto();
    const pessoa = await novaPessoa();
    const p1 = await venderFiado(p, '100.00', pessoa);
    await vencerHa(p1, 40);
    const s = await sugestao(p1);
    const valor = (100 + Number(s.juros) + Number(s.multa) - 1).toFixed(2);
    const payload = recebimento(
      p,
      pessoa,
      [{ parcela: p1, principal: '100.00', juros: s.juros, multa: s.multa }],
      [{ forma: 'dinheiro', valor }],
      await saldoAberto(pessoa),
      '1.00',
    );
    const r = await receber(p, payload);
    expect(r, JSON.stringify(r)).toMatchObject({
      status: 'aplicado',
      resultado: { baixas: 1, excedente: '0.00' },
    });
    expect(r.resultado!.alertas).toBeUndefined();
    expect(await parcela(p1)).toEqual({ situacao: 'quitada', valor_pago: '100.00' });
    const baixas = await consultar<Record<string, string>>(
      emp.nomeBanco,
      `select valor_pago::text, juros::text, multa::text, desconto::text, origem, conta_corrente_id
         from baixas_financeiras where parcela_id = $1 and not estornada`,
      [p1],
    );
    expect(baixas).toEqual([
      {
        valor_pago: valor,
        juros: s.juros,
        multa: s.multa,
        desconto: '1.00',
        origem: 'crediario_caixa',
        conta_corrente_id: caixaLoja,
      },
    ]);
    expect(await saldoAberto(pessoa)).toBe('0.00');
  });

  it('dois caixas na mesma parcela com o segundo no cartão: o excedente fica na conta da adquirente, sem a conta quitada', async () => {
    const a = await novoPonto();
    const b = await novoPonto();
    const pessoa = await novaPessoa();
    const p1 = await venderFiado(a, '70.00', pessoa);
    const primeiro = recebimento(
      a,
      pessoa,
      [{ parcela: p1, principal: '70.00' }],
      [{ forma: 'dinheiro', valor: '70.00' }],
      '70.00',
    );
    expect(await receber(a, primeiro)).toMatchObject({ status: 'aplicado', resultado: { baixas: 1 } });
    const segundo = recebimento(
      b,
      pessoa,
      [{ parcela: p1, principal: '70.00' }],
      [{ forma: 'cartao_debito', valor: '70.00' }],
      '70.00',
    );
    const r = await receber(b, segundo);
    expect(r, JSON.stringify(r)).toMatchObject({
      status: 'aplicado',
      resultado: { baixas: 0, excedente: '70.00' },
    });
    // O dinheiro do cartão entra só na baixa da conta da adquirente: a conta a receber quitada do excedente (a do
    // dinheiro e do PIX) o poria também na conta corrente, e ele entraria duas vezes.
    const [pg] = idsPagamentos(segundo);
    const contas = await consultar<{
      tipo: string;
      origem: string;
      origem_item: string;
      valor_total: string;
    }>(
      emp.nomeBanco,
      `select tipo, origem, origem_item, valor_total::text from contas_financeiras
        where origem_id = $1 order by tipo, origem`,
      [idRecebimento(segundo)],
    );
    expect(contas).toEqual([
      { tipo: 'pagar', origem: 'credito_cliente', origem_item: '', valor_total: '70.00' },
      { tipo: 'receber', origem: 'recebimento_crediario', origem_item: pg, valor_total: '70.00' },
    ]);
    const movimentos = await consultar<{ n: string }>(
      emp.nomeBanco,
      `select count(*)::text as n from baixas_financeiras b
         join parcelas_financeiras p on p.id = b.parcela_id
         join contas_financeiras c on c.id = p.conta_id
        where c.origem_id = $1 and b.movimento_conta_corrente_id is not null`,
      [idRecebimento(segundo)],
    );
    expect(movimentos[0]!.n).toBe('0');
    expect(await baixasDa(p1)).toHaveLength(1);
  });

  it('a venda a prazo com a parcela paga no caixa: o ERP não estorna a baixa do caixa, e o cancelamento diz o caminho', async () => {
    const p = await novoPonto();
    const pessoa = await novaPessoa();
    await consultar(emp.nomeBanco, 'update pessoas set limite_compras = 1000 where id = $1', [pessoa]);
    // O caixa 0 das vendas do ERP (F3-B57), como o `financeiro-estornos.test.ts`.
    await consultar(
      emp.nomeBanco,
      'insert into caixas (loja_id, numero, sistema) values ($1, 0, true) on conflict do nothing',
      [loja],
    );
    const rascunho = await amb.http().post('/api/vendas').set(bearer()).send({ lojaId: loja });
    expect(rascunho.status, JSON.stringify(rascunho.body)).toBe(201);
    const vendaId = rascunho.body.id as string;
    const fin = await amb
      .http()
      .post(`/api/vendas/${vendaId}/finalizar`)
      .set(bearer())
      .send({
        versao: rascunho.body.versao,
        clienteId: pessoa,
        itens: [{ produtoId: produto, quantidade: '3' }],
        pagamentos: [{ formaPagamentoId: caderneta, valor: '30.00', parcelas: 1 }],
      });
    expect(fin.status, JSON.stringify(fin.body)).toBe(200);
    const p1 = await idDe(
      `select p.id from parcelas_financeiras p join contas_financeiras c on c.id = p.conta_id
        where c.venda_id = $1`,
      [vendaId],
    );
    const payload = recebimento(
      p,
      pessoa,
      [{ parcela: p1, principal: '30.00' }],
      [{ forma: 'dinheiro', valor: '30.00' }],
      '30.00',
    );
    expect(await receber(p, payload)).toMatchObject({ status: 'aplicado', resultado: { baixas: 1 } });
    const baixa = await idDe(
      "select id from baixas_financeiras where parcela_id = $1 and origem = 'crediario_caixa'",
      [p1],
    );
    // A baixa do caixa não se estorna pelo financeiro: o 422 diz que é o recebimento no caixa que a desfaz.
    const estorno = await amb
      .http()
      .post(`/api/contas-receber/baixas/${baixa}/estornar`)
      .set(bearer())
      .send({ motivo: 'Cliente pediu o dinheiro de volta' });
    expect(estorno.status, JSON.stringify(estorno.body)).toBe(422);
    expect(JSON.stringify(estorno.body)).toContain('ORIGEM_AUTOMATICA');
    expect(JSON.stringify(estorno.body)).toContain('cancelando o recebimento no próprio caixa');
    // E o cancelamento da venda não manda estornar no financeiro (o que recebe o 422 acima): manda ao caixa.
    const c = await amb
      .http()
      .post(`/api/vendas/${vendaId}/cancelar`)
      .set(bearer())
      .send({ motivo: 'Cliente desistiu da compra na loja', confirmarAvisos: true });
    expect(c.status, JSON.stringify(c.body)).toBe(422);
    expect(c.body.detalhes).toMatchObject({
      codigo: 'financeiro_pendente',
      pendencias: [
        expect.objectContaining({
          motivo: 'credito_recebido',
          mensagem: expect.stringContaining('cancele o recebimento no próprio caixa'),
        }),
      ],
    });
    expect(await parcela(p1)).toMatchObject({ situacao: 'quitada' });
    expect(await baixasDa(p1)).toHaveLength(1);
  });

  it('a forma sem plano de contas: o recebimento fica gravado com o financeiro pendente', async () => {
    const p = await novoPonto();
    const pessoa = await novaPessoa();
    const p1 = await venderFiado(p, '90.00', pessoa);
    await consultar(emp.nomeBanco, 'update formas_pagamento set plano_contas_id = null where id = $1', [
      credito,
    ]);
    try {
      const payload = recebimento(
        p,
        pessoa,
        [{ parcela: p1, principal: '90.00' }],
        [{ forma: 'cartao_credito', valor: '90.00' }],
        '90.00',
      );
      const r = await receber(p, payload);
      expect(r, JSON.stringify(r)).toMatchObject({
        status: 'aplicado',
        resultado: { financeiro_pendente: true, alertas: ['FINANCEIRO_PENDENTE'] },
      });
      expect(await baixasDa(p1)).toEqual([]);
      expect(await parcela(p1)).toMatchObject({ situacao: 'em_aberto' });
      const [pendente] = await alertasDo(idRecebimento(payload));
      expect(pendente).toMatchObject({
        tipo: 'FINANCEIRO_PENDENTE',
        severidade: 'critico',
        resolvido_em: null,
        dados: { recebimento_id: idRecebimento(payload), canal: 'pdv' },
      });
      // O Dashboard o mostra nos críticos com o link à sessão do recebimento, e o resumo da pessoa, no bloco Crédito.
      const d = await amb.http().get('/api/dashboard').set(bearer());
      expect(d.status, JSON.stringify(d.body)).toBe(200);
      const critico = (d.body as Dashboard).alertasCriticos!.recentes.find((x) => x.id === pendente!.id);
      expect(critico).toMatchObject({ tipo: 'FINANCEIRO_PENDENTE', sessaoId: p.sessao });
      const resumo = await amb.http().get(`/api/pessoas/${pessoa}/resumo-financeiro`).set(bearer());
      expect(resumo.status, JSON.stringify(resumo.body)).toBe(200);
      const alertas = (resumo.body.credito as CreditoPessoa).alertasRecebimento!;
      expect(alertas.map((x) => x.tipo)).toEqual(['FINANCEIRO_PENDENTE']);
      expect(alertas[0]!.recebimento).toEqual({
        id: idRecebimento(payload),
        sessaoCaixaId: p.sessao,
        excedente: null,
      });
    } finally {
      const planoVendas = await idDe("select id from planos_contas where chave_sistema = 'vendas_pdv'");
      await consultar(emp.nomeBanco, 'update formas_pagamento set plano_contas_id = $1 where id = $2', [
        planoVendas,
        credito,
      ]);
    }
  });

  it('o retroativo: o recebimento de antes da integração e o pendente ganham as baixas, o pendente fecha, e não repete', async () => {
    const p = await novoPonto();
    const pessoa = await novaPessoa();
    const p1 = await venderFiado(p, '45.00', pessoa);
    const p2 = await venderFiado(p, '35.00', pessoa);
    // O recebimento de quando a integração estava desligada, com juros que a nuvem não cobraria hoje e um saldo local
    // que ela não tem: o retroativo lança as baixas do caixa sem o divergente (só no push; a sugestão já é outra).
    await ligarIntegracao(false);
    let antes: Payload;
    try {
      antes = recebimento(
        p,
        pessoa,
        [{ parcela: p1, principal: '45.00', juros: '1.00' }],
        [{ forma: 'dinheiro', valor: '46.00' }],
        '999.00',
      );
      const r = await receber(p, antes);
      expect(r, JSON.stringify(r)).toMatchObject({ status: 'aplicado' });
      expect(r.resultado!.baixas).toBeUndefined();
      expect(await baixasDa(p1)).toEqual([]);
    } finally {
      await ligarIntegracao(true);
    }
    // O pendente deste teste: a forma do cartão sem plano de contas no push, corrigida antes do retroativo.
    const saldo = await saldoAberto(pessoa);
    await consultar(emp.nomeBanco, 'update formas_pagamento set plano_contas_id = null where id = $1', [
      credito,
    ]);
    let pendente: Payload;
    try {
      pendente = recebimento(
        p,
        pessoa,
        [{ parcela: p2, principal: '35.00' }],
        [{ forma: 'cartao_credito', valor: '35.00' }],
        saldo,
      );
      const r = await receber(p, pendente);
      expect(r, JSON.stringify(r)).toMatchObject({
        status: 'aplicado',
        resultado: { financeiro_pendente: true },
      });
    } finally {
      const planoVendas = await idDe("select id from planos_contas where chave_sistema = 'vendas_pdv'");
      await consultar(emp.nomeBanco, 'update formas_pagamento set plano_contas_id = $1 where id = $2', [
        planoVendas,
        credito,
      ]);
    }
    expect(await alertasDo(idRecebimento(pendente!))).toMatchObject([
      { tipo: 'FINANCEIRO_PENDENTE', resolvido_em: null },
    ]);

    const primeira = await retroativo();
    expect(primeira.erros).toEqual([]);
    // Os recebimentos dos outros testes já têm o financeiro (o marcador da auditoria), menos os pendentes que eles
    // deixarem: no mínimo os dois deste teste.
    expect(primeira.fases.recebimentos.gerados).toBeGreaterThanOrEqual(2);
    expect(primeira.pendentesFechados).toBeGreaterThanOrEqual(1);
    expect(await baixasDa(p1)).toMatchObject([
      { valor_pago: '46.00', juros: '1.00', origem: 'crediario_caixa', conta_corrente_id: caixaLoja },
    ]);
    expect(await baixasDa(p2)).toMatchObject([
      {
        valor_pago: '35.00',
        origem: 'crediario_caixa',
        conta_corrente_id: null,
        forma_pagamento_id: credito,
      },
    ]);
    for (const payload of [antes!, pendente!]) {
      const marcadores = await consultar<{ acao: string; retroativo: boolean | null }>(
        emp.nomeBanco,
        `select acao, (depois ->> 'retroativo')::boolean as retroativo from auditoria
          where entidade = 'recebimentos_crediario' and registro_id = $1 order by ocorrido_em, id`,
        [idRecebimento(payload)],
      );
      expect(marcadores).toEqual([
        { acao: 'criar', retroativo: null },
        { acao: 'editar', retroativo: true },
      ]);
    }
    // Sem o divergente no retroativo, e o pendente fechado.
    expect(await alertasDo(idRecebimento(antes!))).toEqual([]);
    const alertasDoPendente = await alertasDo(idRecebimento(pendente!));
    expect(alertasDoPendente.map((x) => x.tipo)).toEqual(['FINANCEIRO_PENDENTE']);
    expect(alertasDoPendente[0]!.resolvido_em).not.toBeNull();

    const segunda = await retroativo();
    expect(segunda.fases.recebimentos.gerados).toBe(0);
    expect(await baixasDa(p1)).toHaveLength(1);
    expect(await baixasDa(p2)).toHaveLength(1);
  });

  it('fora do `versoes_schema` até o F4-B29 (o caixa instalado não manda o recebimento)', () => {
    expect(versoesSchemaAceitas()).not.toHaveProperty('crediario.recebido');
  });
});
