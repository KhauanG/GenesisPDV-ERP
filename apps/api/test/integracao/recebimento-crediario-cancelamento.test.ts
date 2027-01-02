/**
 * O cancelamento do recebimento de crediário no caixa e o termo dele no calculado do fechamento (Fase 4, F4-B25b;
 * SYNC 9.25; PDV 16.13 item 10 e 20.4; README da API › decisões 338 e 339; D315, padrão (A) até a confirmação do dono),
 * com a integração do financeiro ligada:
 *
 * - o cancelamento em dinheiro na mesma sessão: a baixa `crediario_caixa` estornada, a parcela de volta em aberto, o
 *   dinheiro fora da Caixa – Loja, o crédito refeito, a auditoria `cancelar` com o marcador; o calculado da sessão
 *   (o detalhe e a conferência) com o recebimento e sem o cancelado; o reenvio `ja_existia`, o outro cancelamento
 *   `AGREGADO_DIVERGENTE`, o estorno de outra forma e o pagamento que falta ou a mais `PAYLOAD_INVALIDO`, o de outro
 *   terminal `ESCOPO_INVALIDO`;
 * - o excedente (D303): o crédito do cliente não usado cancela junto com a conta quitada do dinheiro a mais; o usado
 *   (a compensação) fica, com o `RECEBIMENTO_CREDIARIO_CANCELADO_CONFERIR`;
 * - o cartão: a conta da adquirente em aberto cancelada, o débito pelo TEF; em 2x com a 1ª já paga pela adquirente,
 *   a conta fica com o alerta;
 * - o recebimento pendente cancelado (a pendência fecha); a recusa do núcleo com a sessão fechada e o retroativo que
 *   junta o crédito usado ao aviso aberto;
 * - o cancelamento depois do fechamento normal e do forçado (a substituição do terminal): aceito, com o alerta; o
 *   relatório "Fechamento de caixa" com a coluna do crediário em dinheiro; o aviso `calculo_divergente` com a causa;
 *   o cancelado em outra sessão sai dela, e o alerta leva à sessão do cancelamento;
 * - o portão do F4-B29 (D315): a venda a prazo com a parcela paga no caixa de sessão fechada, cancelada pelo ERP e pelo
 *   caixa, vira crédito do cliente (e o cancelamento do recebimento depois desfaz esse crédito);
 * - o retroativo: o cancelado com a integração desligada desfaz o financeiro na primeira rodada e não repete;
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

/** O terminal ativado pelo `/sync/ativar` real (com `substituiTerminalId`, a substituição que fecha a sessão à força). */
async function ativar(caixa: string, extra: Record<string, unknown> = {}) {
  const g = await amb
    .http()
    .post('/api/terminais/ativacoes')
    .set(bearer())
    .send({ lojaId: loja, caixaId: caixa, descricao: 'PC do balcão', validadeHoras: 24, ...extra });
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

/** Abre uma sessão nova no caixa (há 5 h, sem fundo de troco) e a deixa em `p.sessao`. */
async function abrirSessao(p: Ponto): Promise<string> {
  p.sessao = uuidv7();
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
  return p.sessao;
}

/** Um caixa com o terminal ativado e a sessão aberta. */
async function novoPonto(): Promise<Ponto> {
  const numero = ++numeroCaixa;
  const [{ id: caixa }] = (await consultar<{ id: string }>(
    emp.nomeBanco,
    'insert into caixas (loja_id, numero, descricao) values ($1, $2, $3) returning id',
    [loja, numero, `Caixa ${String(numero).padStart(2, '0')}`],
  )) as [{ id: string }];
  const p: Ponto = { caixa, numero, ...(await ativar(caixa)), seq: 0, venda: 0, sessao: '' };
  await abrirSessao(p);
  return p;
}

/**
 * O fechamento da sessão em `p.sessao` pelo caixa (`caixa.fechado`, sem sangria): o calculado e o digitado em dinheiro
 * como o caixa mandou (o teste só olha o da nuvem).
 */
async function fechar(p: Ponto, calculado: string): Promise<void> {
  const id = uuidv7();
  const [r] = await pushOk(p, [
    evento(p, 'caixa.fechado', {
      sessoes_caixa: { id: p.sessao, status: 'fechada', fechada_em: agora() },
      fechamentos_caixa: {
        id,
        sessao_caixa_id: p.sessao,
        ...linhaDoPonto(p),
        tipo: 'fechamento',
        zera_caixa: true,
        usuario_anterior_id: operador,
        usuario_subsequente_id: null,
        valor_caixa: '0.00',
        total_calculado: calculado,
        total_digitado: calculado,
        justificativa: null,
        recontagem: false,
        fechamento_cego: true,
        ocorrido_em: agora(),
        dia_operacional: hoje,
        resumo: { qtd_vendas: 0, total_vendas: '0.00', ultima_sequencia_evento: p.seq },
      },
      fechamentos_caixa_formas: [
        {
          id: uuidv7(),
          fechamento_id: id,
          forma_pagamento_id: dinheiro,
          descricao_forma: 'Dinheiro',
          tipo_forma: 'dinheiro',
          valor_calculado: calculado,
          valor_digitado: calculado,
          quantidade_pagamentos: 0,
          preenchido_automatico: false,
          valor_primeira_contagem: null,
        },
      ],
      movimentos_caixa: [],
    }),
  ]);
  expect(r, JSON.stringify(r)).toMatchObject({ status: 'aplicado' });
}

interface VendaFiada {
  venda: string;
  pagamento: string;
  parcela: string;
}

/** Uma venda a prazo na Caderneta de um item de R$ `valor`: os ids da venda, do pagamento e da parcela que ela gerou. */
async function venderFiado(p: Ponto, valor: string, pessoaId: string): Promise<VendaFiada> {
  const id = uuidv7();
  const pagamento = uuidv7();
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
          id: pagamento,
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
  return { venda: id, pagamento, parcela: parcela!.id };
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
  /** As parcelas do cartão (1 sem). */
  parcelas?: number;
  /** O cartão passado pelo TEF integrado (a `tef_transacao_id` do pagamento). */
  tef?: boolean;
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
        parcelas: pg.parcelas ?? 1,
        ...(pg.tef ? { tef_transacao_id: uuidv7() } : {}),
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
       from baixas_financeiras where parcela_id = $1 and not estornada and estorno_de_id is null order by criado_em`,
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

type Estorno = string | ((forma: string) => string);

/** O estorno de cada forma que o caixa usa no cancelamento (PDV 16.13 item 10; `ESTORNOS_RECEBIMENTO_CREDIARIO`). */
const ESTORNO_DO_CAIXA: Record<string, string> = {
  dinheiro: 'dinheiro_devolvido',
  pix: 'pix_devolucao_manual',
  cartao_debito: 'pos_cancelado_na_maquininha',
  cartao_credito: 'pos_cancelado_na_maquininha',
};

/** O `crediario.recebimento_cancelado` do caixa para o recebimento do `payload`, na sessão dada (a aberta de `p`). */
function cancelamento(
  p: Ponto,
  payload: Payload,
  opcoes: { sessao?: string; estorno?: Estorno; motivo?: string; pagamentos?: string[] } = {},
): Payload {
  const pagamentos = payload.pagamentos_recebimento_crediario as { id: string; tipo_forma: string }[];
  const estorno = opcoes.estorno ?? ((forma: string) => ESTORNO_DO_CAIXA[forma]!);
  return {
    recebimentos_crediario: {
      id: idRecebimento(payload),
      cancelado: true,
      cancelado_em: agora(),
      cancelado_por_id: operador,
      motivo_cancelamento: opcoes.motivo ?? 'Recebimento lançado no cliente errado',
    },
    sessao_caixa_cancelamento_id: opcoes.sessao ?? p.sessao,
    pagamentos_recebimento_crediario: pagamentos
      .filter((pg) => !opcoes.pagamentos || opcoes.pagamentos.includes(pg.id))
      .map((pg) => ({
        id: pg.id,
        status: 'estornado',
        estorno: typeof estorno === 'string' ? estorno : estorno(pg.tipo_forma),
      })),
  };
}

async function cancelar(p: Ponto, cancelado: Payload): Promise<Resultado> {
  const [r] = await pushOk(p, [evento(p, 'crediario.recebimento_cancelado', cancelado)]);
  return r!;
}

/** O saldo da conta corrente pelos movimentos (a entrada menos a saída). */
const saldoConta = async (contaId: string) =>
  (
    await consultar<{ saldo: string }>(
      emp.nomeBanco,
      `select coalesce(sum(case when natureza = 'entrada' then valor else -valor end), 0)::numeric(15, 2)::text as saldo
         from movimentos_conta_corrente where conta_corrente_id = $1 and excluido_em is null`,
      [contaId],
    )
  )[0]!.saldo;

interface ContaLinha {
  id: string;
  tipo: string;
  origem: string;
  origem_item: string;
  pessoa_id: string | null;
  valor_total: string;
  situacoes: string[];
}

/** As contas do recebimento (pela origem), na ordem do tipo e do item. */
const contasDo = (recebimentoId: string) =>
  consultar<ContaLinha>(
    emp.nomeBanco,
    `select c.id, c.tipo, c.origem, c.origem_item, c.pessoa_id, c.valor_total::text,
            array(select p.situacao from parcelas_financeiras p where p.conta_id = c.id order by p.numero) as situacoes
       from contas_financeiras c
      where c.origem in ('recebimento_crediario', 'credito_cliente') and c.origem_id = $1 and c.excluido_em is null
      order by c.tipo, c.origem_item`,
    [recebimentoId],
  );

/** O detalhe da sessão na tela de Fechamentos (14.9): o cálculo do dinheiro refeito na nuvem. */
async function calculoDaSessao(sessao: string) {
  const d = await amb.http().get(`/api/sessoes-caixa/${sessao}`).set(bearer());
  expect(d.status, JSON.stringify(d.body)).toBe(200);
  return d.body.calculoDinheiro as { recebimentosCrediarioDinheiro: string; esperado: string };
}

/** Os avisos da conferência no detalhe da sessão (o `calculo_divergente`, os eventos pendentes). */
async function avisosDaSessao(sessao: string) {
  const d = await amb.http().get(`/api/sessoes-caixa/${sessao}`).set(bearer());
  expect(d.status, JSON.stringify(d.body)).toBe(200);
  return d.body.avisosConferencia as { codigo: string; mensagem: string }[];
}

/** Os alertas de recebimento abertos da pessoa no Resumo financeiro (o bloco Crédito), com o link da sessão. */
async function alertasDaPessoa(pessoa: string) {
  const r = await amb.http().get(`/api/pessoas/${pessoa}/resumo-financeiro`).set(bearer());
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body.credito.alertasRecebimento as {
    tipo: string;
    mensagem: string | null;
    recebimento: { id: string; sessaoCaixaId: string | null } | null;
  }[];
}

/** A linha da sessão no relatório "Fechamento de caixa" de hoje. */
async function linhaDoRelatorio(sessao: string) {
  const r = await amb
    .http()
    .get('/api/relatorios/fechamento-caixa')
    .query({ dataInicial: hoje, dataFinal: hoje, lojaIds: loja, tamanho: '50' })
    .set(bearer());
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return (r.body.itens as { sessaoId: string; recebimentosCrediarioDinheiro: string | null }[]).find(
    (l) => l.sessaoId === sessao,
  );
}

const ALERTA_CONFERIR = 'RECEBIMENTO_CREDIARIO_CANCELADO_CONFERIR';

describe('o cancelamento do recebimento de crediário no caixa (F4-B25b; SYNC 9.25; PDV 16.13)', () => {
  it('em dinheiro na mesma sessão: a baixa estornada, o dinheiro sai da Caixa – Loja e o calculado sem o cancelado', async () => {
    const p = await novoPonto();
    const pessoa = await novaPessoa();
    const v = await venderFiado(p, '100.00', pessoa);
    const saldoAntes = await saldoConta(caixaLoja);
    const payload = recebimento(
      p,
      pessoa,
      [{ parcela: v.parcela, principal: '60.00' }],
      [{ forma: 'dinheiro', valor: '60.00', recebido: '100.00' }],
      '100.00',
    );
    expect(await receber(p, payload)).toMatchObject({ status: 'aplicado', resultado: { baixas: 1 } });
    expect(await parcela(v.parcela)).toEqual({ situacao: 'parcial', valor_pago: '60.00' });
    expect(await saldoAberto(pessoa)).toBe('40.00');
    expect(await saldoConta(caixaLoja)).toBe((Number(saldoAntes) + 60).toFixed(2));
    // PDV 20.4: o recebimento em dinheiro (sem o troco) entra no esperado da gaveta.
    expect(await calculoDaSessao(p.sessao)).toMatchObject({
      recebimentosCrediarioDinheiro: '60.00',
      esperado: '60.00',
    });

    const c = cancelamento(p, payload);
    const r = await cancelar(p, c);
    expect(r, JSON.stringify(r)).toMatchObject({
      status: 'aplicado',
      resultado: {
        recebimento_crediario_id: idRecebimento(payload),
        baixas_estornadas: 1,
        contas_canceladas: 0,
      },
    });
    expect(r.resultado!.sessao_fechada).toBeUndefined();
    expect(r.resultado!.alertas).toBeUndefined();
    const [gravado] = await consultar<{ cancelado: boolean; sessao: string; status: string[] }>(
      emp.nomeBanco,
      `select r.cancelado, r.sessao_caixa_cancelamento_id as sessao,
              array(select pg.status from pagamentos_recebimento_crediario pg where pg.recebimento_crediario_id = r.id) as status
         from recebimentos_crediario r where r.id = $1`,
      [idRecebimento(payload)],
    );
    expect(gravado).toEqual({ cancelado: true, sessao: p.sessao, status: ['estornado'] });
    // A parcela volta a dever tudo, o dinheiro sai da Caixa – Loja e o crédito da pessoa é refeito.
    expect(await parcela(v.parcela)).toEqual({ situacao: 'em_aberto', valor_pago: '0.00' });
    expect(await baixasDa(v.parcela)).toEqual([]);
    expect(await saldoAberto(pessoa)).toBe('100.00');
    expect(await saldoConta(caixaLoja)).toBe(saldoAntes);
    // O recebido e o cancelado na mesma sessão somam zero no calculado.
    expect(await calculoDaSessao(p.sessao)).toMatchObject({
      recebimentosCrediarioDinheiro: '0.00',
      esperado: '0.00',
    });
    const auditoria = await consultar<{ acao: string; depois: Record<string, unknown> }>(
      emp.nomeBanco,
      `select acao, depois from auditoria where entidade = 'recebimentos_crediario' and registro_id = $1
        order by ocorrido_em, id`,
      [idRecebimento(payload)],
    );
    expect(auditoria.map((a) => a.acao)).toEqual(['criar', 'cancelar']);
    expect(auditoria[1]!.depois).toMatchObject({
      cancelado: true,
      sessao_caixa_cancelamento_id: p.sessao,
      pagamentos: [{ estorno: 'dinheiro_devolvido' }],
      financeiro_cancelamento: { contas_canceladas: [] },
    });
    expect(
      (auditoria[1]!.depois.financeiro_cancelamento as { baixas_estornadas: unknown[] }).baixas_estornadas,
    ).toHaveLength(1);

    // O reenvio (outro evento, o mesmo conteúdo): `ja_existia`, sem estorno de novo.
    expect(await cancelar(p, c)).toMatchObject({
      status: 'aplicado',
      resultado: { recebimento_crediario_id: idRecebimento(payload), ja_existia: true },
    });
    expect(await saldoConta(caixaLoja)).toBe(saldoAntes);
    // Outro cancelamento do mesmo recebimento (outro motivo): a camada 2 da idempotência recusa.
    const outro = structuredClone(c) as { recebimentos_crediario: { motivo_cancelamento: string } };
    outro.recebimentos_crediario.motivo_cancelamento = 'Outro motivo qualquer';
    const divergente = await cancelar(p, outro as unknown as Payload);
    expect(divergente.erro?.codigo, JSON.stringify(divergente)).toBe('AGREGADO_DIVERGENTE');
  });

  it('o estorno de outra forma, o TEF sem transação, o pagamento que falta ou a mais, outro terminal e o recebimento desconhecido: recusa', async () => {
    const p = await novoPonto();
    const pessoa = await novaPessoa();
    /** Um recebimento em dinheiro e PIX por caso: o evento recusado retém os seguintes do mesmo agregado. */
    const recebido = async (formas: Pagamento[]) => {
      const total = formas.reduce((t, f) => t + Number(f.valor), 0).toFixed(2);
      const v = await venderFiado(p, total, pessoa);
      const payload = recebimento(
        p,
        pessoa,
        [{ parcela: v.parcela, principal: total }],
        formas,
        await saldoAberto(pessoa),
      );
      expect(await receber(p, payload)).toMatchObject({ status: 'aplicado' });
      return { v, payload };
    };
    const misto: Pagamento[] = [
      { forma: 'dinheiro', valor: '20.00' },
      { forma: 'pix', valor: '30.00' },
    ];
    const casos: [string, Pagamento[], (payload: Payload) => Payload][] = [
      ['o PIX devolvido em dinheiro', misto, (x) => cancelamento(p, x, { estorno: 'dinheiro_devolvido' })],
      [
        'o estorno da venda',
        misto,
        (x) =>
          cancelamento(p, x, { estorno: (f) => (f === 'pix' ? 'credito_cancelado' : 'dinheiro_devolvido') }),
      ],
      [
        'o PIX fora do cancelamento',
        misto,
        (x) => cancelamento(p, x, { pagamentos: idsPagamentos(x).slice(0, 1) }),
      ],
      // O pagamento que o recebimento não tem (o `sobram`): o cancelamento estorna os dele, e só eles.
      [
        'o pagamento a mais',
        misto,
        (x) => {
          const c = cancelamento(p, x);
          (c.pagamentos_recebimento_crediario as Payload[]).push({
            id: uuidv7(),
            status: 'estornado',
            estorno: 'dinheiro_devolvido',
          });
          return c;
        },
      ],
      // O cartão passado na maquininha não cancela pelo TEF (não há a transação TEF do pagamento).
      [
        'o TEF sem transação',
        [{ forma: 'cartao_debito', valor: '40.00' }],
        (x) => cancelamento(p, x, { estorno: 'tef_cancelado' }),
      ],
    ];
    for (const [motivo, formas, errado] of casos) {
      const { v, payload } = await recebido(formas);
      const r = await cancelar(p, errado(payload));
      expect(r.status, motivo).not.toBe('aplicado');
      expect(r.erro?.codigo, `${motivo}: ${JSON.stringify(r)}`).toBe('PAYLOAD_INVALIDO');
      expect(await baixasDa(v.parcela), motivo).toHaveLength(formas.length);
      const [{ cancelado }] = (await consultar<{ cancelado: boolean }>(
        emp.nomeBanco,
        'select cancelado from recebimentos_crediario where id = $1',
        [idRecebimento(payload)],
      )) as [{ cancelado: boolean }];
      expect(cancelado, motivo).toBe(false);
    }
    // O cancelamento enviado por outro terminal (na sessão dele): o recebimento é do terminal que o fez.
    const outro = await novoPonto();
    const { v: vOutro, payload: doOutro } = await recebido([{ forma: 'dinheiro', valor: '5.00' }]);
    const escopo = await cancelar(outro, cancelamento(outro, doOutro));
    expect(escopo.erro?.codigo, JSON.stringify(escopo)).toBe('ESCOPO_INVALIDO');
    expect(await baixasDa(vOutro.parcela)).toHaveLength(1);
    // O cancelamento de um recebimento que a nuvem não tem (o `crediario.recebido` não chegou).
    const v = await venderFiado(p, '1.00', pessoa);
    const desconhecido = recebimento(
      p,
      pessoa,
      [{ parcela: v.parcela, principal: '1.00' }],
      [{ forma: 'dinheiro', valor: '1.00' }],
      '0.00',
    );
    const r = await cancelar(p, cancelamento(p, desconhecido));
    expect(r.erro?.codigo, JSON.stringify(r)).toBe('TRANSICAO_INVALIDA');
  });

  it('o excedente: o crédito não usado cancela junto; o usado na compensação fica, com o alerta para conferir', async () => {
    const a = await novoPonto();
    const b = await novoPonto();
    const pessoa = await novaPessoa();
    // Dois caixas offline na mesma parcela: o segundo vira crédito do cliente (D303).
    const v1 = await venderFiado(a, '80.00', pessoa);
    const primeiro = recebimento(
      a,
      pessoa,
      [{ parcela: v1.parcela, principal: '80.00' }],
      [{ forma: 'dinheiro', valor: '80.00' }],
      '80.00',
    );
    expect(await receber(a, primeiro)).toMatchObject({ status: 'aplicado', resultado: { baixas: 1 } });
    const segundo = recebimento(
      b,
      pessoa,
      [{ parcela: v1.parcela, principal: '80.00' }],
      [{ forma: 'dinheiro', valor: '80.00' }],
      '80.00',
    );
    expect(await receber(b, segundo)).toMatchObject({
      status: 'aplicado',
      resultado: { excedente: '80.00' },
    });
    const saldoAntes = await saldoConta(caixaLoja);
    const r = await cancelar(b, cancelamento(b, segundo));
    expect(r, JSON.stringify(r)).toMatchObject({
      status: 'aplicado',
      resultado: { baixas_estornadas: 1, contas_canceladas: 2 },
    });
    expect(r.resultado!.alertas).toBeUndefined();
    // O crédito do cliente e a conta quitada do dinheiro a mais, cancelados; o dinheiro sai da Caixa – Loja.
    expect((await contasDo(idRecebimento(segundo))).map((k) => [k.origem, k.situacoes])).toEqual([
      ['credito_cliente', ['cancelada']],
      ['recebimento_crediario', ['cancelada']],
    ]);
    expect(await saldoConta(caixaLoja)).toBe((Number(saldoAntes) - 80).toFixed(2));
    // O a maior perdeu o objeto: fecha sozinho.
    const aMaior = (await alertasDo(idRecebimento(segundo))).find(
      (x) => x.tipo === 'RECEBIMENTO_CREDIARIO_A_MAIOR',
    );
    expect(aMaior!.resolvido_em).not.toBeNull();
    // O primeiro recebimento não mudou.
    expect(await parcela(v1.parcela)).toEqual({ situacao: 'quitada', valor_pago: '80.00' });

    // Agora o crédito usado: o excedente de 50 compensa 30 de outra parcela da pessoa antes de o cancelamento chegar.
    const v2 = await venderFiado(a, '50.00', pessoa);
    const v3 = await venderFiado(a, '30.00', pessoa);
    const terceiro = recebimento(
      a,
      pessoa,
      [{ parcela: v2.parcela, principal: '50.00' }],
      [{ forma: 'dinheiro', valor: '50.00' }],
      '80.00',
    );
    expect(await receber(a, terceiro)).toMatchObject({ status: 'aplicado' });
    const quarto = recebimento(
      b,
      pessoa,
      [{ parcela: v2.parcela, principal: '50.00' }],
      [{ forma: 'dinheiro', valor: '50.00' }],
      '80.00',
    );
    expect(await receber(b, quarto)).toMatchObject({ status: 'aplicado', resultado: { excedente: '50.00' } });
    const creditoParcela = await idDe(
      `select p.id from parcelas_financeiras p join contas_financeiras c on c.id = p.conta_id
        where c.origem = 'credito_cliente' and c.origem_id = $1`,
      [idRecebimento(quarto)],
    );
    const comp = await amb
      .http()
      .post(`/api/contas-receber/parcelas/${v3.parcela}/compensar`)
      .set(bearer())
      .send({ dataPagamento: hoje, creditoParcelaId: creditoParcela, valor: '30.00' });
    expect(comp.status, JSON.stringify(comp.body)).toBe(201);
    const usado = await cancelar(b, cancelamento(b, quarto));
    expect(usado, JSON.stringify(usado)).toMatchObject({
      status: 'aplicado',
      resultado: { baixas_estornadas: 1, contas_canceladas: 1, alertas: [ALERTA_CONFERIR] },
    });
    // O crédito usado fica (parcial); a conta quitada do dinheiro a mais cancela.
    expect((await contasDo(idRecebimento(quarto))).map((k) => [k.origem, k.situacoes])).toEqual([
      ['credito_cliente', ['parcial']],
      ['recebimento_crediario', ['cancelada']],
    ]);
    expect(await parcela(v3.parcela)).toMatchObject({ situacao: 'quitada' });
    const conferir = (await alertasDo(idRecebimento(quarto))).find((x) => x.tipo === ALERTA_CONFERIR);
    expect(conferir).toMatchObject({
      severidade: 'aviso',
      resolvido_em: null,
      dados: {
        recebimento_id: idRecebimento(quarto),
        sessao_caixa_id: b.sessao,
        pessoa_id: pessoa,
        itens: [expect.objectContaining({ motivo: 'credito_usado' })],
      },
    });
    // No resumo financeiro da pessoa, com os outros alertas do recebimento.
    const resumo = await amb.http().get(`/api/pessoas/${pessoa}/resumo-financeiro`).set(bearer());
    expect(resumo.status, JSON.stringify(resumo.body)).toBe(200);
    expect((resumo.body.credito.alertasRecebimento as { tipo: string }[]).map((x) => x.tipo)).toContain(
      ALERTA_CONFERIR,
    );
  });

  it('o cartão: a conta da adquirente em aberto cancela, e a parcela do cliente volta', async () => {
    const p = await novoPonto();
    const pessoa = await novaPessoa();
    const v = await venderFiado(p, '70.00', pessoa);
    const payload = recebimento(
      p,
      pessoa,
      [{ parcela: v.parcela, principal: '70.00' }],
      [{ forma: 'cartao_credito', valor: '70.00' }],
      '70.00',
    );
    expect(await receber(p, payload)).toMatchObject({ status: 'aplicado', resultado: { baixas: 1 } });
    const [pg] = idsPagamentos(payload);
    expect((await contasDo(idRecebimento(payload))).map((k) => [k.origem_item, k.situacoes])).toEqual([
      [pg, ['em_aberto']],
    ]);
    const r = await cancelar(p, cancelamento(p, payload));
    expect(r, JSON.stringify(r)).toMatchObject({
      status: 'aplicado',
      resultado: { baixas_estornadas: 1, contas_canceladas: 1 },
    });
    expect((await contasDo(idRecebimento(payload))).map((k) => k.situacoes)).toEqual([['cancelada']]);
    expect(await parcela(v.parcela)).toEqual({ situacao: 'em_aberto', valor_pago: '0.00' });
    // O cartão não é dinheiro: fora do calculado da gaveta.
    expect(await calculoDaSessao(p.sessao)).toMatchObject({ recebimentosCrediarioDinheiro: '0.00' });

    // O débito que passou pelo TEF integrado cancela pelo TEF (`tef_cancelado`).
    const v2 = await venderFiado(p, '25.00', pessoa);
    const peloTef = recebimento(
      p,
      pessoa,
      [{ parcela: v2.parcela, principal: '25.00' }],
      [{ forma: 'cartao_debito', valor: '25.00', tef: true }],
      '25.00',
    );
    expect(await receber(p, peloTef)).toMatchObject({ status: 'aplicado', resultado: { baixas: 1 } });
    const tef = await cancelar(p, cancelamento(p, peloTef, { estorno: 'tef_cancelado' }));
    expect(tef, JSON.stringify(tef)).toMatchObject({
      status: 'aplicado',
      resultado: { baixas_estornadas: 1, contas_canceladas: 1 },
    });
    expect(await parcela(v2.parcela)).toEqual({ situacao: 'em_aberto', valor_pago: '0.00' });
  });

  it('o cartão em 2x com a 1ª parcela já paga pela adquirente: ela fica, a 2ª cancela, com o alerta', async () => {
    const p = await novoPonto();
    const pessoa = await novaPessoa();
    const v = await venderFiado(p, '70.00', pessoa);
    const payload = recebimento(
      p,
      pessoa,
      [{ parcela: v.parcela, principal: '70.00' }],
      [{ forma: 'cartao_credito', valor: '70.00', parcelas: 2 }],
      '70.00',
    );
    expect(await receber(p, payload)).toMatchObject({ status: 'aplicado', resultado: { baixas: 1 } });
    const [conta] = await contasDo(idRecebimento(payload));
    expect(conta!.situacoes).toEqual(['em_aberto', 'em_aberto']);
    // O escritório baixa a 1ª parcela da adquirente (o repasse chegou) antes de o cancelamento chegar.
    const [primeira] = await consultar<{ id: string; valor: string }>(
      emp.nomeBanco,
      'select id, valor_liquido::text as valor from parcelas_financeiras where conta_id = $1 and numero = 1',
      [conta!.id],
    );
    const baixa = await amb
      .http()
      .post(`/api/contas-receber/parcelas/${primeira!.id}/baixar`)
      .set(bearer())
      .send({ dataPagamento: hoje, valorPago: primeira!.valor, contaCorrenteId: caixaLoja });
    expect(baixa.status, JSON.stringify(baixa.body)).toBe(201);

    const r = await cancelar(p, cancelamento(p, payload));
    expect(r, JSON.stringify(r)).toMatchObject({
      status: 'aplicado',
      resultado: { baixas_estornadas: 1, contas_canceladas: 0, alertas: [ALERTA_CONFERIR] },
    });
    // A conta fica viva: a 1ª paga (a adquirente desconta no repasse), a 2ª cancelada; a parcela do cliente volta.
    expect((await contasDo(idRecebimento(payload))).map((k) => k.situacoes)).toEqual([
      ['quitada', 'cancelada'],
    ]);
    expect(await parcela(v.parcela)).toEqual({ situacao: 'em_aberto', valor_pago: '0.00' });
    const [alerta] = (await alertasDo(idRecebimento(payload))).filter((x) => x.tipo === ALERTA_CONFERIR);
    expect(alerta!.dados.itens).toEqual([
      expect.objectContaining({ motivo: 'cartao_recebido', conta_financeira_id: conta!.id }),
    ]);
    const auditoria = await consultar<{ depois: Record<string, unknown> }>(
      emp.nomeBanco,
      `select depois from auditoria where entidade = 'recebimentos_crediario' and registro_id = $1 and acao = 'cancelar'`,
      [idRecebimento(payload)],
    );
    expect(auditoria[0]!.depois.financeiro_cancelamento).toMatchObject({
      contas_canceladas: [],
      conferir: ['cartao_recebido'],
    });
  });

  it('o recebimento com o FINANCEIRO_PENDENTE aberto, cancelado: nada a desfazer, e a pendência fecha', async () => {
    const p = await novoPonto();
    const pessoa = await novaPessoa();
    const v = await venderFiado(p, '20.00', pessoa);
    const payload = recebimento(
      p,
      pessoa,
      [{ parcela: v.parcela, principal: '20.00' }],
      [{ forma: 'dinheiro', valor: '20.00' }],
      '20.00',
    );
    // A Caixa – Loja inativa na hora do recebimento: o financeiro fica pendente (o cadastro incompleto).
    await consultar(emp.nomeBanco, 'update contas_correntes set ativa = false where id = $1', [caixaLoja]);
    try {
      expect(await receber(p, payload)).toMatchObject({
        status: 'aplicado',
        resultado: { financeiro_pendente: true },
      });
    } finally {
      await consultar(emp.nomeBanco, 'update contas_correntes set ativa = true where id = $1', [caixaLoja]);
    }
    const pendente = (await alertasDo(idRecebimento(payload))).find((x) => x.tipo === 'FINANCEIRO_PENDENTE');
    expect(pendente).toMatchObject({ severidade: 'critico', resolvido_em: null });
    expect(await baixasDa(v.parcela)).toEqual([]);

    const r = await cancelar(p, cancelamento(p, payload));
    expect(r, JSON.stringify(r)).toMatchObject({ status: 'aplicado' });
    expect(r.resultado!.baixas_estornadas).toBeUndefined();
    expect(r.resultado!.alertas).toBeUndefined();
    const fechado = (await alertasDo(idRecebimento(payload))).find((x) => x.id === pendente!.id);
    expect(fechado!.resolvido_em).not.toBeNull();
    const [auditoria] = await consultar<{ depois: Record<string, unknown> }>(
      emp.nomeBanco,
      `select depois from auditoria where entidade = 'recebimentos_crediario' and registro_id = $1 and acao = 'cancelar'`,
      [idRecebimento(payload)],
    );
    expect(auditoria!.depois.financeiro_cancelamento).toEqual({
      sem_financeiro: true,
      pendente_fechado: true,
    });
    expect(await parcela(v.parcela)).toEqual({ situacao: 'em_aberto', valor_pago: '0.00' });
  });

  it('o núcleo recusa com a sessão fechada (a parcela renegociada): o pendente, e o retroativo junta o crédito usado ao aviso', async () => {
    const p = await novoPonto();
    const pessoa = await novaPessoa();
    const v1 = await venderFiado(p, '80.00', pessoa);
    const x = await venderFiado(p, '100.00', pessoa);
    const v3 = await venderFiado(p, '30.00', pessoa);
    const primeiro = recebimento(
      p,
      pessoa,
      [{ parcela: v1.parcela, principal: '80.00' }],
      [{ forma: 'dinheiro', valor: '80.00' }],
      '210.00',
    );
    expect(await receber(p, primeiro)).toMatchObject({ status: 'aplicado', resultado: { baixas: 1 } });
    // O segundo paga 40 da parcela X e de novo a do primeiro (já quitada): 80 vão ao crédito do cliente (D303).
    const segundo = recebimento(
      p,
      pessoa,
      [
        { parcela: x.parcela, principal: '40.00' },
        { parcela: v1.parcela, principal: '80.00' },
      ],
      [{ forma: 'dinheiro', valor: '120.00' }],
      '210.00',
    );
    expect(await receber(p, segundo)).toMatchObject({
      status: 'aplicado',
      resultado: { excedente: '80.00' },
    });
    expect(await parcela(x.parcela)).toEqual({ situacao: 'parcial', valor_pago: '40.00' });
    // O escritório usa 30 do crédito numa compensação e renegocia o resto da X (60).
    const creditoParcela = await idDe(
      `select p.id from parcelas_financeiras p join contas_financeiras c on c.id = p.conta_id
        where c.origem = 'credito_cliente' and c.origem_id = $1`,
      [idRecebimento(segundo)],
    );
    const comp = await amb
      .http()
      .post(`/api/contas-receber/parcelas/${v3.parcela}/compensar`)
      .set(bearer())
      .send({ dataPagamento: hoje, creditoParcelaId: creditoParcela, valor: '30.00' });
    expect(comp.status, JSON.stringify(comp.body)).toBe(201);
    const reneg = await amb
      .http()
      .post('/api/contas-receber/renegociacoes')
      .set(bearer())
      .send({
        parcelaIds: [x.parcela],
        descricao: 'Acordo do teste',
        lojaId: loja,
        planoContasId: await idDe("select id from planos_contas where chave_sistema = 'vendas_pdv'"),
        dataLancamento: hoje,
        competencia: `${hoje.slice(0, 7)}-01`,
        parcelas: [{ vencimento: hoje, valor: '60,00' }],
      });
    expect(reneg.status, JSON.stringify(reneg.body)).toBe(201);
    expect(await parcela(x.parcela)).toMatchObject({ situacao: 'renegociada' });
    await fechar(p, '200.00');

    // O cancelamento chega com a sessão fechada: aceito, mas o núcleo recusa o estorno da baixa da X renegociada.
    const r = await cancelar(p, cancelamento(p, segundo));
    expect(r, JSON.stringify(r)).toMatchObject({
      status: 'aplicado',
      resultado: { sessao_fechada: true, financeiro_pendente: true },
    });
    expect(r.resultado!.alertas).toEqual(expect.arrayContaining(['FINANCEIRO_PENDENTE', ALERTA_CONFERIR]));
    expect(r.resultado!.baixas_estornadas).toBeUndefined();
    // O savepoint voltou: a baixa da X e o crédito do cliente continuam.
    expect(await baixasDa(x.parcela)).toHaveLength(1);
    const alertas = await alertasDo(idRecebimento(segundo));
    const pendente = alertas.find((a) => a.tipo === 'FINANCEIRO_PENDENTE' && a.resolvido_em === null);
    expect(pendente).toMatchObject({
      severidade: 'critico',
      dados: {
        cancelamento: true,
        pendencias: [expect.objectContaining({ motivo: 'nucleo_recusou', codigo: 'PARCELA_RENEGOCIADA' })],
      },
    });
    const aviso = () =>
      alertasDo(idRecebimento(segundo)).then((l) => l.filter((a) => a.tipo === ALERTA_CONFERIR));
    expect((await aviso()).map((a) => (a.dados.itens as { motivo: string }[]).map((i) => i.motivo))).toEqual([
      ['sessao_fechada'],
    ]);

    // O escritório desfaz a renegociação e o reprocessamento lança o estorno: o crédito já usado entra no MESMO aviso.
    const desfazer = await amb
      .http()
      .post(`/api/contas-receber/${reneg.body.id as string}/desfazer-renegociacao`)
      .set(bearer());
    expect(desfazer.status, JSON.stringify(desfazer.body)).toBe(204);
    const rodada = await retroativo();
    expect(rodada.erros).toEqual([]);
    expect(await baixasDa(x.parcela)).toEqual([]);
    expect(await parcela(x.parcela)).toEqual({ situacao: 'em_aberto', valor_pago: '0.00' });
    expect(
      (await alertasDo(idRecebimento(segundo))).find((a) => a.id === pendente!.id)!.resolvido_em,
    ).not.toBeNull();
    const [junto, ...outros] = await aviso();
    expect(outros).toEqual([]);
    expect(junto).toMatchObject({ resolvido_em: null });
    expect((junto!.dados.itens as { motivo: string }[]).map((i) => i.motivo)).toEqual([
      'sessao_fechada',
      'credito_usado',
    ]);
    const [{ mensagem }] = (await consultar<{ mensagem: string }>(
      emp.nomeBanco,
      'select mensagem from alertas where id = $1',
      [junto!.id],
    )) as [{ mensagem: string }];
    expect(mensagem).toContain('já estava fechada');
    expect(mensagem).toContain('já foi usado');
    // O crédito usado fica (parcial); a conta quitada do excedente cancela.
    expect((await contasDo(idRecebimento(segundo))).map((k) => [k.origem, k.situacoes])).toEqual([
      ['credito_cliente', ['parcial']],
      ['recebimento_crediario', ['cancelada']],
    ]);
    // Rodar de novo não acrescenta nada (o marcador `editar` do retroativo).
    expect((await retroativo()).erros).toEqual([]);
    expect(((await aviso())[0]!.dados.itens as unknown[]).length).toBe(2);
  });

  it('depois do fechamento normal: aceito com o alerta; o relatório e o cancelado na sessão seguinte', async () => {
    const p = await novoPonto();
    const pessoa = await novaPessoa();
    const v = await venderFiado(p, '90.00', pessoa);
    const s1 = p.sessao;
    const primeiro = recebimento(
      p,
      pessoa,
      [{ parcela: v.parcela, principal: '50.00' }],
      [{ forma: 'dinheiro', valor: '50.00' }],
      '90.00',
    );
    const segundo = recebimento(
      p,
      pessoa,
      [{ parcela: v.parcela, principal: '40.00' }],
      [{ forma: 'dinheiro', valor: '40.00' }],
      '40.00',
    );
    for (const x of [primeiro, segundo]) expect(await receber(p, x)).toMatchObject({ status: 'aplicado' });
    await fechar(p, '90.00');
    expect(await calculoDaSessao(s1)).toMatchObject({
      recebimentosCrediarioDinheiro: '90.00',
      esperado: '90.00',
    });
    expect(await linhaDoRelatorio(s1)).toMatchObject({ recebimentosCrediarioDinheiro: '90.00' });
    // O fechamento confere com a nuvem: sem o `calculo_divergente`.
    expect((await avisosDaSessao(s1)).map((a) => a.codigo)).not.toContain('calculo_divergente');

    // O cancelamento do primeiro, feito na sessão já fechada (o evento que ficou retido chega depois do fechamento).
    const tardio = await cancelar(p, cancelamento(p, primeiro, { sessao: s1 }));
    expect(tardio, JSON.stringify(tardio)).toMatchObject({
      status: 'aplicado',
      resultado: { sessao_fechada: true, baixas_estornadas: 1, alertas: [ALERTA_CONFERIR] },
    });
    const [alerta] = (await alertasDo(idRecebimento(primeiro))).filter((x) => x.tipo === ALERTA_CONFERIR);
    expect(alerta!.dados.itens).toEqual([expect.objectContaining({ motivo: 'sessao_fechada' })]);
    expect(JSON.stringify(alerta!.dados.itens)).not.toContain('à força');
    // O calculado da nuvem tira o cancelado (o caixa, que já fechou, não o contou: o alerta manda conferir).
    expect(await calculoDaSessao(s1)).toMatchObject({ recebimentosCrediarioDinheiro: '40.00' });
    expect(await linhaDoRelatorio(s1)).toMatchObject({ recebimentosCrediarioDinheiro: '40.00' });
    // O aviso do detalhe diz a causa (o cancelamento que chegou depois), não manda procurar evento retido.
    const divergente = (await avisosDaSessao(s1)).find((a) => a.codigo === 'calculo_divergente');
    expect(divergente, 'o calculado do caixa (90) e o da nuvem (40) divergem').toBeDefined();
    expect(divergente!.mensagem).toContain('R$ 90,00');
    expect(divergente!.mensagem).toContain('R$ 40,00');
    expect(divergente!.mensagem).toContain('1 recebimento(s) de crediário');
    expect(divergente!.mensagem).toContain('R$ 50,00');
    expect(divergente!.mensagem).toContain('chegou à nuvem depois do fechamento');
    expect(divergente!.mensagem).not.toContain('ainda falta chegar');

    // O caminho normal: o segundo cancelado na sessão seguinte, aberta. O dinheiro sai da gaveta dela.
    const s2 = await abrirSessao(p);
    const normal = await cancelar(p, cancelamento(p, segundo));
    expect(normal, JSON.stringify(normal)).toMatchObject({
      status: 'aplicado',
      resultado: { baixas_estornadas: 1 },
    });
    expect(normal.resultado!.sessao_fechada).toBeUndefined();
    expect(normal.resultado!.alertas).toBeUndefined();
    expect(await calculoDaSessao(s1)).toMatchObject({ recebimentosCrediarioDinheiro: '40.00' });
    expect(await calculoDaSessao(s2)).toMatchObject({
      recebimentosCrediarioDinheiro: '-40.00',
      esperado: '-40.00',
    });
    expect(await parcela(v.parcela)).toEqual({ situacao: 'em_aberto', valor_pago: '0.00' });
    // O caixa não manda calculado negativo (a gaveta sem fundo de troco): o teste só olha o da nuvem.
    await fechar(p, '0.00');
    expect(await linhaDoRelatorio(s2)).toMatchObject({ recebimentosCrediarioDinheiro: '-40.00' });
  });

  it('recebido em S1 e cancelado em S2 já fechada à força: o aviso e o link levam à S2, do cancelamento', async () => {
    const p = await novoPonto();
    const pessoa = await novaPessoa();
    const v = await venderFiado(p, '40.00', pessoa);
    const s1 = p.sessao;
    const payload = recebimento(
      p,
      pessoa,
      [{ parcela: v.parcela, principal: '40.00' }],
      [{ forma: 'dinheiro', valor: '40.00' }],
      '40.00',
    );
    expect(await receber(p, payload)).toMatchObject({ status: 'aplicado' });
    await fechar(p, '40.00');
    const s2 = await abrirSessao(p);
    // O operador cancela offline na S2; a S2 fecha à força (a substituição do terminal) antes de o evento chegar.
    await ativar(p.caixa, { substituiTerminalId: p.terminal });
    const r = await cancelar(p, cancelamento(p, payload, { sessao: s2 }));
    expect(r, JSON.stringify(r)).toMatchObject({
      status: 'aplicado',
      resultado: { sessao_fechada: true, baixas_estornadas: 1, alertas: [ALERTA_CONFERIR] },
    });
    const [alerta] = (await alertasDo(idRecebimento(payload))).filter((x) => x.tipo === ALERTA_CONFERIR);
    expect(alerta!.dados).toMatchObject({ sessao_caixa_id: s1, sessao_caixa_cancelamento_id: s2 });
    expect(alerta!.dados.itens).toEqual([
      expect.objectContaining({
        motivo: 'sessao_fechada',
        mensagem: expect.stringContaining(`do dia ${hoje.split('-').reverse().join('/')}`),
      }),
    ]);
    // O link da tela (o bloco Crédito da pessoa) leva à S2, que ficou com o termo negativo; a S1 não muda.
    const doRecebimento = (await alertasDaPessoa(pessoa)).find((a) => a.tipo === ALERTA_CONFERIR);
    expect(doRecebimento!.recebimento).toMatchObject({ id: idRecebimento(payload), sessaoCaixaId: s2 });
    expect(await calculoDaSessao(s1)).toMatchObject({ recebimentosCrediarioDinheiro: '40.00' });
    expect(await calculoDaSessao(s2)).toMatchObject({ recebimentosCrediarioDinheiro: '-40.00' });
  });

  it('depois do fechamento à força (a substituição do terminal): aceito, com o alerta', async () => {
    const p = await novoPonto();
    const pessoa = await novaPessoa();
    const v = await venderFiado(p, '30.00', pessoa);
    const payload = recebimento(
      p,
      pessoa,
      [{ parcela: v.parcela, principal: '30.00' }],
      [{ forma: 'dinheiro', valor: '30.00' }],
      '30.00',
    );
    expect(await receber(p, payload)).toMatchObject({ status: 'aplicado' });
    // A loja ativou outro PC no lugar deste: a nuvem fecha a sessão à força; o antigo ainda manda o que tinha.
    await ativar(p.caixa, { substituiTerminalId: p.terminal });
    const [sessao] = await consultar<{ status: string; fechamento_forcado: boolean }>(
      emp.nomeBanco,
      'select status, fechamento_forcado from sessoes_caixa where id = $1',
      [p.sessao],
    );
    expect(sessao).toEqual({ status: 'fechada', fechamento_forcado: true });
    const r = await cancelar(p, cancelamento(p, payload));
    expect(r, JSON.stringify(r)).toMatchObject({
      status: 'aplicado',
      resultado: { sessao_fechada: true, baixas_estornadas: 1, alertas: [ALERTA_CONFERIR] },
    });
    const [alerta] = (await alertasDo(idRecebimento(payload))).filter((x) => x.tipo === ALERTA_CONFERIR);
    expect(alerta!.dados.itens).toEqual([
      expect.objectContaining({
        motivo: 'sessao_fechada',
        mensagem: expect.stringContaining('fechada à força'),
      }),
    ]);
    expect(await parcela(v.parcela)).toEqual({ situacao: 'em_aberto', valor_pago: '0.00' });
    expect(await calculoDaSessao(p.sessao)).toMatchObject({ recebimentosCrediarioDinheiro: '0.00' });
  });
});

describe('o portão do F4-B29 (D315): a venda a prazo com a parcela paga no caixa de sessão fechada', () => {
  it('cancelada pelo ERP: o valor pago vira crédito do cliente; o cancelamento do recebimento depois o desfaz', async () => {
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
      `select p.id from parcelas_financeiras p join contas_financeiras c on c.id = p.conta_id where c.venda_id = $1`,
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
    await fechar(p, '30.00');
    const saldoAntes = await saldoConta(caixaLoja);

    const c = await amb
      .http()
      .post(`/api/vendas/${vendaId}/cancelar`)
      .set(bearer())
      .send({ motivo: 'Cliente desistiu da compra na loja', confirmarAvisos: true });
    expect(c.status, JSON.stringify(c.body)).toBe(200);
    // A conta da venda cancelada (a baixa do caixa estornada) e as duas do recebimento: o dinheiro que volta à
    // Caixa – Loja e o crédito do cliente, em aberto.
    expect(await parcela(p1)).toMatchObject({ situacao: 'cancelada' });
    expect(await baixasDa(p1)).toEqual([]);
    expect(await contasDo(idRecebimento(payload))).toEqual([
      expect.objectContaining({
        tipo: 'pagar',
        origem: 'credito_cliente',
        origem_item: `venda:${baixa}`,
        pessoa_id: pessoa,
        valor_total: '30.00',
        situacoes: ['em_aberto'],
      }),
      expect.objectContaining({
        tipo: 'receber',
        origem: 'recebimento_crediario',
        origem_item: `${baixa}:credito`,
        pessoa_id: null,
        valor_total: '30.00',
        situacoes: ['quitada'],
      }),
    ]);
    expect(await saldoConta(caixaLoja)).toBe(saldoAntes);
    expect(await saldoAberto(pessoa)).toBe('0.00');
    const pendentes = await consultar(
      emp.nomeBanco,
      "select 1 from alertas where tipo = 'FINANCEIRO_PENDENTE' and registro_id = $1 and resolvido_em is null",
      [vendaId],
    );
    expect(pendentes).toEqual([]);

    // O recebimento cancelado depois no caixa (chegando à sessão fechada): o crédito não usado cancela e o dinheiro
    // sai da Caixa – Loja (devolvido ao cliente).
    const r = await cancelar(p, cancelamento(p, payload));
    expect(r, JSON.stringify(r)).toMatchObject({
      status: 'aplicado',
      resultado: { sessao_fechada: true, baixas_estornadas: 1, contas_canceladas: 2 },
    });
    expect((await contasDo(idRecebimento(payload))).map((k) => k.situacoes)).toEqual([
      ['cancelada'],
      ['cancelada'],
    ]);
    expect(await saldoConta(caixaLoja)).toBe((Number(saldoAntes) - 30).toFixed(2));
  });

  it('cancelada pelo caixa (`venda.cancelada` na sessão seguinte): o mesmo crédito do cliente, sem o pendente', async () => {
    const p = await novoPonto();
    const pessoa = await novaPessoa();
    const v = await venderFiado(p, '25.00', pessoa);
    const payload = recebimento(
      p,
      pessoa,
      [{ parcela: v.parcela, principal: '25.00' }],
      [{ forma: 'dinheiro', valor: '25.00' }],
      '25.00',
    );
    expect(await receber(p, payload)).toMatchObject({ status: 'aplicado' });
    const baixa = await idDe(
      "select id from baixas_financeiras where parcela_id = $1 and origem = 'crediario_caixa'",
      [v.parcela],
    );
    await fechar(p, '25.00');
    await abrirSessao(p);
    const [r] = await pushOk(p, [
      evento(p, 'venda.cancelada', {
        vendas: {
          id: v.venda,
          status: 'cancelada',
          cancelada_em: agora(),
          cancelada_por_id: operador,
          cancelamento_autorizado_por_id: operador,
          motivo_cancelamento: 'Cliente desistiu da compra',
          cancelamento_origem: 'pdv',
        },
        sessao_caixa_cancelamento_id: p.sessao,
        pagamentos_venda: [{ id: v.pagamento, status: 'estornado', estorno: 'credito_cancelado' }],
        movimentos_caixa: [],
        transacoes_tef: [],
      }),
    ]);
    expect(r, JSON.stringify(r)).toMatchObject({ status: 'aplicado' });
    expect(r!.resultado!.financeiro_pendente).toBeUndefined();
    expect(await parcela(v.parcela)).toMatchObject({ situacao: 'cancelada' });
    expect(
      (await contasDo(idRecebimento(payload))).map((k) => [k.origem, k.origem_item, k.situacoes]),
    ).toEqual([
      ['credito_cliente', `venda:${baixa}`, ['em_aberto']],
      ['recebimento_crediario', `${baixa}:credito`, ['quitada']],
    ]);
    const pendentes = await consultar(
      emp.nomeBanco,
      "select 1 from alertas where tipo = 'FINANCEIRO_PENDENTE' and registro_id = $1 and resolvido_em is null",
      [v.venda],
    );
    expect(pendentes).toEqual([]);
  });
});

describe('o retroativo e o anúncio', () => {
  it('o cancelado com a integração desligada: o retroativo desfaz o financeiro uma vez só', async () => {
    const p = await novoPonto();
    const pessoa = await novaPessoa();
    const v = await venderFiado(p, '45.00', pessoa);
    const payload = recebimento(
      p,
      pessoa,
      [{ parcela: v.parcela, principal: '45.00' }],
      [{ forma: 'dinheiro', valor: '45.00' }],
      '45.00',
    );
    expect(await receber(p, payload)).toMatchObject({ status: 'aplicado', resultado: { baixas: 1 } });
    // E o recebimento de quando a integração estava desligada, cancelado ainda desligada: nada a gerar nem desfazer.
    const v2 = await venderFiado(p, '15.00', pessoa);
    await ligarIntegracao(false);
    let antes: Payload;
    try {
      antes = recebimento(
        p,
        pessoa,
        [{ parcela: v2.parcela, principal: '15.00' }],
        [{ forma: 'dinheiro', valor: '15.00' }],
        '15.00',
      );
      expect(await receber(p, antes)).toMatchObject({ status: 'aplicado' });
      for (const x of [payload, antes]) {
        const r = await cancelar(p, cancelamento(p, x));
        expect(r, JSON.stringify(r)).toMatchObject({ status: 'aplicado' });
        expect(r.resultado!.baixas_estornadas).toBeUndefined();
      }
    } finally {
      await ligarIntegracao(true);
    }
    expect(await baixasDa(v.parcela)).toHaveLength(1);
    // E um cancelado pelo handler com a integração ligada (o marcador `cancelar`): o retroativo não o refaz.
    const v3 = await venderFiado(p, '12.00', pessoa);
    const noCaixa = recebimento(
      p,
      pessoa,
      [{ parcela: v3.parcela, principal: '12.00' }],
      [{ forma: 'dinheiro', valor: '12.00' }],
      '12.00',
    );
    expect(await receber(p, noCaixa)).toMatchObject({ status: 'aplicado', resultado: { baixas: 1 } });
    expect(await cancelar(p, cancelamento(p, noCaixa))).toMatchObject({
      status: 'aplicado',
      resultado: { baixas_estornadas: 1 },
    });

    const primeira = await retroativo();
    expect(primeira.erros).toEqual([]);
    // Só o desligado gera: os cancelados pelo caixa (deste e dos testes anteriores) ficam em dia pelo marcador.
    expect(primeira.fases.recebimentos.gerados).toBe(1);
    const acoes = await consultar<{ acao: string; retroativo: boolean | null }>(
      emp.nomeBanco,
      `select acao, (depois ->> 'retroativo')::boolean as retroativo from auditoria
        where entidade = 'recebimentos_crediario' and registro_id = $1 order by ocorrido_em, id`,
      [idRecebimento(noCaixa)],
    );
    expect(acoes).toEqual([
      { acao: 'criar', retroativo: null },
      { acao: 'cancelar', retroativo: null },
    ]);
    expect(await baixasDa(v.parcela)).toEqual([]);
    expect(await parcela(v.parcela)).toEqual({ situacao: 'em_aberto', valor_pago: '0.00' });
    // O de antes não ganhou baixa (cancelado antes de o financeiro sair).
    expect(await baixasDa(v2.parcela)).toEqual([]);
    const marcadores = await consultar<{ acao: string; retroativo: boolean | null }>(
      emp.nomeBanco,
      `select acao, (depois ->> 'retroativo')::boolean as retroativo from auditoria
        where entidade = 'recebimentos_crediario' and registro_id = $1 order by ocorrido_em, id`,
      [idRecebimento(payload)],
    );
    expect(marcadores).toEqual([
      { acao: 'criar', retroativo: null },
      { acao: 'cancelar', retroativo: null },
      { acao: 'editar', retroativo: true },
    ]);

    const segunda = await retroativo();
    expect(segunda.erros).toEqual([]);
    expect(segunda.fases.recebimentos.gerados).toBe(0);
    expect(await baixasDa(v.parcela)).toEqual([]);
  });

  it('fora do `versoes_schema` até o F4-B29 (o caixa instalado não manda o cancelamento)', () => {
    expect(versoesSchemaAceitas()).not.toHaveProperty('crediario.recebimento_cancelado');
  });
});
