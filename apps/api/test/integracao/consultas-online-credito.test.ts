/**
 * Consulta e reserva online do crédito do cliente (Fase 4, F4-B23; SYNC 14.1, 20.3, 20.4; MD 3.9.9; F4-Q12 = D305;
 * README da API › decisão 333), pelas rotas de verdade com o token do terminal ativado pelo `/sync/ativar`, no desenho
 * da do vale (`consultas-online-vales.test.ts`):
 *
 * - a consulta: o limite efetivo (o da pessoa e o padrão), o saldo e o vencido da projeção, o reservado e o disponível,
 *   o atraso estimado e o bloqueio derivado; a pessoa sem a linha do saldo (zeros, nada criado); o alias responde pela
 *   canônica; o id desconhecido é 404 sem `detalhes` (o caixa segue pela regra local, como na API antiga);
 * - duas reservas ao mesmo tempo do mesmo cliente com limite para uma (uma 201, a outra 409 com o disponível);
 * - a reserva ao mesmo tempo que o push de uma venda a prazo da mesma pessoa, nas duas ordens (a ordem é fixada por uma
 *   trava que o teste prende **depois** da linha da pessoa: a linha do saldo quando o push vai primeiro, a da reserva
 *   quando a reserva vai primeiro; a própria linha da pessoa não fixa nada, o push já a tem em `for key share`): sem
 *   deadlock, e quem vem depois vê o que o outro gravou;
 * - a reserva vencida fora do reservado; o em-uso traz de volta a vencida e a já `expirada` quando o crédito a cobre
 *   (senão 409, pelo limite ou pelo bloqueio, sem mexer na reserva) e estende a viva até `pdv.dias_max_offline` (7 dias
 *   com a chave nula); o DELETE libera;
 * - o mesmo pagamento refeito pelo mesmo caixa; de outro caixa, cliente ou venda e o já gravado na venda,
 *   `RESERVA_DIVERGENTE`; a consumida fica como está;
 * - os bloqueios (manual, por atraso, a pessoa inativa, o crédito de funcionário sem a categoria) e a forma que não é de
 *   crédito (400);
 * - a mesma requisição (mesmo `X-Requisicao-Id`) em sequência e ao mesmo tempo; o limite por minuto; o terminal em
 *   desativação; o terminal de outra empresa;
 * - o ciclo fora das rotas (F4-B23b; README da API › decisão 334): a venda consome a reserva do pagamento (também a
 *   vencida e a `expirada`; a `liberada` fica), e o consumo ao mesmo tempo que a reserva refeita do mesmo pagamento
 *   (sem deadlock, a refeita consumida); a abandonada vence na tarefa por minuto (relógio injetado: aos 9 min
 *   não, aos 11 sim); duas expirações ao mesmo tempo e a reserva travada por outra conexão (o `skip locked`); o
 *   `reservas_credito_em_uso` do heartbeat estende só as vivas deste terminal (o heartbeat sem o campo, do caixa
 *   instalado, não mexe em nada); a forma B do `venda.cancelada` libera as reservas pela venda e pelos pagamentos.
 */
import { createHash, generateKeyPairSync, type KeyObject } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
  CONTRATOS_EVENTOS,
  jcs,
  respostaConsultaCreditoSchema,
  respostaPushSchema,
  respostaReservaCreditoSchema,
  type Ativar,
} from '@genesis/shared';
import { drizzle, type NodePgClient } from 'drizzle-orm/node-postgres';
import type pg from 'pg';
import { uuidv7 } from 'uuidv7';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { executorLoteDoCliente, reprocessarFinanceiro } from '../../src/financeiro/integracao/retroativo.js';
import { expirarReservasCreditoVencidas } from '../../src/sync/online/credito-online.js';
import { ManutencaoOnline } from '../../src/sync/online/manutencao-online.js';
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
let outraEmp: EmpresaTeste;
let loja: string;
let tokenAdmin: string;
let operador: string;
let dinheiro: string;
let caderneta: string;
let creditoFuncionario: string;
let produto: string;
/**
 * Hoje no fuso da empresa: o dia operacional do caixa e da venda. A Caderneta do seed vence no próprio dia da venda
 * (`dias_recebimento` 0), e um dia fixo viraria atraso com o passar do calendário (passando dos 30 dias do
 * `financeiro.dias_bloqueio_atraso`, a reserva depois do push daria `CREDITO_BLOQUEADO`).
 */
let hoje: string;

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
async function novoPonto(lojaDoPonto = loja, empresa = emp): Promise<Ponto> {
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
    loja: lojaDoPonto,
    caixa,
    numero,
    terminal: r.body.terminal_id,
    token: r.body.token,
    seq: 0,
    venda: 0,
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

/** Uma venda finalizada de um item de R$ `valor`, a prazo na Caderneta da pessoa (ou em dinheiro, sem pessoa). */
function venda(p: Ponto, valor: string, o: { pessoaId?: string; pagamentoId?: string } = {}) {
  const id = uuidv7();
  const numero = ++p.venda;
  const finalizada = horasAtras(0.5);
  return {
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
      cliente_id: o.pessoaId ?? null,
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
      o.pessoaId
        ? {
            id: o.pagamentoId ?? uuidv7(),
            venda_id: id,
            sequencia: 1,
            forma_pagamento_id: caderneta,
            descricao_forma: 'Caderneta',
            meio_pagamento_fiscal: '05',
            tipo_forma: 'crediario',
            valor,
            lanca_quitada: false,
            pessoa_id: o.pessoaId,
          }
        : {
            id: o.pagamentoId ?? uuidv7(),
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
    parcelas_venda: [],
    vasilhames: [],
  };
}

async function novaPessoa(limite: string | null = '100.00', extra = ''): Promise<string> {
  const [p] = await consultar<{ id: string }>(
    emp.nomeBanco,
    `insert into pessoas (nome, tipo, limite_compras${extra ? `, ${extra}` : ''})
       values ($1, 'PF', $2${extra ? ', true' : ''}) returning id`,
    [`Cliente ${uuidv7().slice(-6)}`, limite],
  );
  return p!.id;
}

const consultarCredito = (p: Ponto, pessoaId: string, pagamentoId?: string) =>
  amb
    .http()
    .get(`/sync/consultas/pessoas/${pessoaId}/credito`)
    .query(pagamentoId ? { pagamento_venda_id: pagamentoId } : {})
    .set(cabecalhos(p.token));

interface PedidoReserva {
  valor: string;
  vendaId?: string;
  pagamentoId?: string;
  requisicaoId?: string;
  formaId?: string | null;
}

function reservar(p: Ponto, pessoaId: string, pedido: PedidoReserva) {
  return amb
    .http()
    .post(`/sync/consultas/pessoas/${pessoaId}/credito/reservar`)
    .set(cabecalhos(p.token, pedido.requisicaoId))
    .send({
      venda_id: pedido.vendaId ?? uuidv7(),
      pagamento_venda_id: pedido.pagamentoId ?? uuidv7(),
      valor: pedido.valor,
      ...(pedido.formaId === undefined ? {} : { forma_pagamento_id: pedido.formaId }),
    });
}

const emUso = (p: Ponto, pessoaId: string, pagamentoId: string) =>
  amb
    .http()
    .put(`/sync/consultas/pessoas/${pessoaId}/credito/reservas/${pagamentoId}/em-uso`)
    .set(cabecalhos(p.token));

const liberar = (p: Ponto, pessoaId: string, pagamentoId: string) =>
  amb
    .http()
    .delete(`/sync/consultas/pessoas/${pessoaId}/credito/reservas/${pagamentoId}`)
    .set(cabecalhos(p.token));

const reservas = (pessoaId: string) =>
  consultar<{
    pagamento_venda_id: string;
    terminal_id: string;
    loja_id: string;
    valor: string;
    status: string;
    expira_em: Date;
    em_uso_desde: Date | null;
    liberada_em: Date | null;
    requisicao_id: string;
  }>(
    emp.nomeBanco,
    `select pagamento_venda_id, terminal_id, loja_id, valor::text, status, expira_em, em_uso_desde, liberada_em,
            requisicao_id
       from reservas_credito where pessoa_id = $1 order by criado_em, id`,
    [pessoaId],
  );

const vencer = (pagamentoId: string) =>
  consultar(
    emp.nomeBanco,
    "update reservas_credito set expira_em = now() - interval '1 second' where pagamento_venda_id = $1",
    [pagamentoId],
  );

const linhasSaldo = async (pessoaId: string) =>
  (
    await consultar<{ n: number }>(
      emp.nomeBanco,
      'select count(*)::int as n from saldos_credito_pessoas where pessoa_id = $1',
      [pessoaId],
    )
  )[0]!.n;

/** A linha do saldo da projeção, gravada direto (o `calculado_em` há `diasAtras` dias). */
async function saldoGravado(
  pessoaId: string,
  s: { aberto: string; vencido: string; maiorAtraso: number; diasAtras?: number },
): Promise<void> {
  await consultar(
    emp.nomeBanco,
    `insert into saldos_credito_pessoas (pessoa_id, limite, saldo_aberto, saldo_vencido, maior_atraso_dias,
                                         parcelas_abertas, calculado_em)
     values ($1, 0, $2, $3, $4, 1, now() - make_interval(days => $5))`,
    [pessoaId, s.aberto, s.vencido, s.maiorAtraso, s.diasAtras ?? 0],
  );
}

const minutosAte = (instante: string | Date) => (new Date(instante).getTime() - Date.now()) / 60_000;

/**
 * Espera até `minimo` conexões do banco da empresa (fora a do teste) presas numa trava, só as da instrução que casa com
 * `filtro` (`ilike`). Fixa a ordem da fila de uma linha travada.
 */
async function esperarPresos(c: pg.Client, minimo: number, filtro: string): Promise<void> {
  const limite = Date.now() + 15_000;
  for (;;) {
    await c.query('select pg_stat_clear_snapshot()');
    const { rows } = await c.query<{ n: number }>(
      `select count(*)::int as n from pg_stat_activity
        where datname = $1 and pid <> pg_backend_pid() and wait_event_type = 'Lock' and query ilike $2`,
      [emp.nomeBanco, filtro],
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

/** A trava da linha da pessoa (a do recálculo do crédito e a da reserva): o push e a rota param nela. */
const TRAVA_PESSOA = '%from pessoas where id%for no key update%';

const idDe = async (sql: string, params: unknown[] = []) =>
  ((await consultar<{ id: string }>(emp.nomeBanco, sql, params))[0] as { id: string }).id;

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
  await criarLoja(outraEmp.nomeBanco, 1, 'Loja da outra empresa');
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
  caderneta = await forma('Caderneta');
  creditoFuncionario = await forma('Crédito Funcionário');
  const un = await idDe("select id from unidades_medida where sigla = 'UN' and excluido_em is null");
  const r = await amb
    .http()
    .post('/api/produtos')
    .set(bearer())
    .send({ nome: 'CERVEJA F4B23', unidadeId: un, precoVenda: '10', precoCusto: '4' });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  produto = r.body.id as string;
  // A integração do financeiro ligada (F4-B15b): a venda a prazo do push vira a conta da pessoa e refaz o crédito dela
  // (a 7300001, depois a linha da pessoa), o caminho que a reserva tem de respeitar.
  const planoVendas = await idDe("select id from planos_contas where chave_sistema = 'vendas_pdv'");
  await consultar(
    emp.nomeBanco,
    `insert into contas_correntes (descricao, tipo, loja_id, data_saldo, chave_sistema)
       values ('Caixa – Loja 1', 'caixa', $1::uuid, '2020-01-01', 'caixa_loja:' || $1::text)`,
    [loja],
  );
  await consultar(
    emp.nomeBanco,
    'update formas_pagamento set plano_contas_id = $1 where id = any($2::uuid[])',
    [planoVendas, [dinheiro, caderneta]],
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

describe('consulta do crédito (F4-B23; SYNC 14.1)', () => {
  it('a pessoa sem a linha do saldo: o limite dela, zeros, nada criado; o padrão quando o limite é nulo', async () => {
    const p = await novoPonto();
    const pessoa = await novaPessoa('150.00');
    const r = await consultarCredito(p, pessoa.toUpperCase());
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(respostaConsultaCreditoSchema.parse(r.body)).toMatchObject({
      pessoa_id: pessoa,
      limite: '150.00',
      limite_proprio: true,
      saldo_aberto: '0.00',
      reservado: '0.00',
      disponivel: '150.00',
      saldo_vencido: '0.00',
      maior_atraso_dias: 0,
      atraso: 0,
      dias_bloqueio_atraso: 30,
      bloqueada: false,
      motivo_bloqueio: null,
      calculado_em: null,
      versao: null,
    });
    expect(await linhasSaldo(pessoa)).toBe(0);

    // O limite nulo usa o `financeiro.limite_credito_padrao` (R$ 0,00 = sem crediário).
    const semLimite = await novaPessoa(null);
    expect((await consultarCredito(p, semLimite)).body).toMatchObject({
      limite: '0.00',
      limite_proprio: false,
      disponivel: '0.00',
    });
    await consultar(
      emp.nomeBanco,
      "insert into configuracoes (escopo, chave, valor) values ('empresa', 'financeiro.limite_credito_padrao', to_jsonb('80.00'::text))",
    );
    try {
      expect((await consultarCredito(p, semLimite)).body).toMatchObject({
        limite: '80.00',
        disponivel: '80.00',
      });
    } finally {
      await consultar(
        emp.nomeBanco,
        "delete from configuracoes where escopo = 'empresa' and chave = 'financeiro.limite_credito_padrao'",
      );
    }
  });

  it('a linha da projeção: o saldo, o vencido, o atraso estimado hoje e o bloqueio por atraso; o disponível sem sinal', async () => {
    const p = await novoPonto();
    const pessoa = await novaPessoa('100.00');
    // Calculado há 5 dias com 26 dias de atraso: hoje 31 (> 30, bloqueia), e o saldo acima do limite.
    await saldoGravado(pessoa, { aberto: '120.00', vencido: '40.00', maiorAtraso: 26, diasAtras: 5 });
    const r = await consultarCredito(p, pessoa);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const c = respostaConsultaCreditoSchema.parse(r.body);
    expect(c).toMatchObject({
      saldo_aberto: '120.00',
      saldo_vencido: '40.00',
      maior_atraso_dias: 26,
      atraso: 31,
      disponivel: '0.00',
      bloqueada: true,
      motivo_bloqueio: 'atraso',
    });
    expect(c.calculado_em).not.toBeNull();
    expect(c.versao).toBeGreaterThan(0);
    const reserva = await reservar(p, pessoa, { valor: '1.00' });
    expect(reserva.status).toBe(409);
    expect(reserva.body.erro).toMatchObject({
      codigo: 'CREDITO_BLOQUEADO',
      detalhes: { pessoa_id: pessoa, motivo: 'atraso', atraso: 31, dias_bloqueio_atraso: 30 },
    });
    // Sem vencido não há atraso, qualquer que seja o `maior_atraso_dias` gravado.
    const emDia = await novaPessoa('100.00');
    await saldoGravado(emDia, { aberto: '30.00', vencido: '0.00', maiorAtraso: 40, diasAtras: 3 });
    expect((await consultarCredito(p, emDia)).body).toMatchObject({
      atraso: 0,
      bloqueada: false,
      disponivel: '70.00',
    });
  });

  it('o alias responde pela pessoa canônica; o id desconhecido é 404 sem detalhes', async () => {
    const p = await novoPonto();
    const pessoa = await novaPessoa('90.00');
    const alias = uuidv7();
    await consultar(
      emp.nomeBanco,
      "insert into pessoas_aliases (alias_id, pessoa_id, motivo) values ($1, $2, 'mesclada_cpf')",
      [alias, pessoa],
    );
    expect((await consultarCredito(p, alias)).body).toMatchObject({ pessoa_id: pessoa, limite: '90.00' });
    const r = await reservar(p, alias, { valor: '10.00' });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body).toMatchObject({ pessoa_id: pessoa, reservado: '10.00', disponivel: '80.00' });
    expect(await reservas(pessoa)).toHaveLength(1);

    // O cliente que o caixa cadastrou e ainda não subiu: 404 sem `detalhes`, que o caixa trata como "sem resposta"
    // (o `TemDetalhes` do `ConsultasOnline.cs`), igual ao da API antiga, e segue pela regra local (plano › Padrões).
    const desconhecido = uuidv7();
    const c = await consultarCredito(p, desconhecido);
    expect(c.status).toBe(404);
    expect(c.body.erro).toMatchObject({ codigo: 'NAO_ENCONTRADO' });
    expect(Object.keys((c.body.erro as Payload).detalhes ?? {})).toEqual([]);
    const rd = await reservar(p, desconhecido, { valor: '1.00' });
    expect(rd.status).toBe(404);
    expect(Object.keys((rd.body.erro as Payload).detalhes ?? {})).toEqual([]);
    expect((await emUso(p, desconhecido, uuidv7())).status).toBe(404);
    expect((await consultarCredito(p, 'nao-e-uuid')).status).toBe(400);
  });
});

describe('reservas online do crédito (F4-B23; SYNC 14.1, 20.4)', () => {
  it('duas reservas ao mesmo tempo do mesmo cliente com limite para uma: uma 201, a outra 409 com o disponível', async () => {
    const c1 = await novoPonto();
    const c2 = await novoPonto();
    const pessoa = await novaPessoa('100.00');
    const [a, b] = await Promise.all([
      reservar(c1, pessoa, { valor: '80.00' }),
      reservar(c2, pessoa, { valor: '80.00' }),
    ]);
    const status = [a.status, b.status].sort();
    expect(status, JSON.stringify([a.body, b.body])).toEqual([201, 409]);
    const [aceita, recusada] = a.status === 201 ? [a, b] : [b, a];
    expect(respostaReservaCreditoSchema.parse(aceita.body)).toMatchObject({
      pessoa_id: pessoa,
      valor: '80.00',
      status: 'ativa',
      em_uso_desde: null,
      limite: '100.00',
      saldo_aberto: '0.00',
      reservado: '80.00',
      disponivel: '20.00',
    });
    expect(minutosAte(aceita.body.expira_em)).toBeGreaterThan(9);
    expect(minutosAte(aceita.body.expira_em)).toBeLessThanOrEqual(10);
    expect(recusada.body.erro).toMatchObject({
      codigo: 'LIMITE_CREDITO_INSUFICIENTE',
      detalhes: {
        pessoa_id: pessoa,
        limite: '100.00',
        saldo_aberto: '0.00',
        reservado: '80.00',
        disponivel: '20.00',
      },
    });
    // O resto cabe; a reserva grava a loja do terminal e o `X-Requisicao-Id`; nada na linha do saldo.
    const requisicao = uuidv7();
    expect((await reservar(c2, pessoa, { valor: '20.00', requisicaoId: requisicao })).status).toBe(201);
    const linhas = await reservas(pessoa);
    expect(linhas.map((r) => [r.valor, r.status, r.loja_id])).toEqual([
      ['80.00', 'ativa', loja],
      ['20.00', 'ativa', loja],
    ]);
    expect(linhas[1]!.requisicao_id).toBe(requisicao);
    expect(await linhasSaldo(pessoa)).toBe(0);
    expect((await consultarCredito(c1, pessoa)).body).toMatchObject({
      reservado: '100.00',
      disponivel: '0.00',
    });
  });

  it('reserva × push de uma venda a prazo da mesma pessoa, o push primeiro: a reserva espera a pessoa e vê o saldo dele', async () => {
    const vendedor = await novoPonto();
    const balcao = await novoPonto();
    const pessoa = await novaPessoa('100.00');
    // A linha do saldo já existe (zerada): o recálculo do push a regrava depois de travar a pessoa.
    await saldoGravado(pessoa, { aberto: '0.00', vencido: '0.00', maiorAtraso: 0 });
    const c = await conectar(emp.nomeBanco);
    let push: Promise<Resultado[]>;
    let reserva: Promise<{ status: number; body: Payload }>;
    try {
      await c.query('begin');
      await c.query('select id from saldos_credito_pessoas where pessoa_id = $1 for update', [pessoa]);
      // A ordem fixada: o push trava a pessoa (com a 7300001) e para na linha do saldo, presa pelo teste...
      push = pushOk(vendedor, [
        evento(vendedor, 'venda.finalizada', venda(vendedor, '60.00', { pessoaId: pessoa }), 3),
      ]);
      await esperarPresos(c, 1, '%update%saldos_credito_pessoas%');
      // ...e a reserva fica presa atrás dele na linha da pessoa: lê o saldo depois do commit do push. Sem a trava da
      // pessoa, ela leria o saldo zerado e gravaria a reserva (201), passando do limite com a venda.
      reserva = reservar(balcao, pessoa, { valor: '50.00' }).then((r) => ({
        status: r.status,
        body: r.body as Payload,
      }));
      await esperarPresos(c, 1, TRAVA_PESSOA);
      await c.query('commit');
    } finally {
      await c.end();
    }
    const [r, [p]] = await Promise.all([reserva!, push!]);
    expect(p, JSON.stringify(p)).toMatchObject({ status: 'aplicado' });
    expect(r.status, JSON.stringify(r.body)).toBe(409);
    expect(r.body).toMatchObject({
      erro: {
        codigo: 'LIMITE_CREDITO_INSUFICIENTE',
        detalhes: { limite: '100.00', saldo_aberto: '60.00', reservado: '0.00', disponivel: '40.00' },
      },
    });
    expect(await reservas(pessoa)).toHaveLength(0);
    expect((await reservar(balcao, pessoa, { valor: '40.00' })).status).toBe(201);
  });

  it('reserva × push de uma venda a prazo da mesma pessoa, a reserva primeiro: o push espera a pessoa, sem deadlock', async () => {
    const vendedor = await novoPonto();
    const balcao = await novoPonto();
    const pessoa = await novaPessoa('100.00');
    const vendaId = uuidv7();
    const pg = uuidv7();
    expect((await reservar(balcao, pessoa, { valor: '20.00', vendaId, pagamentoId: pg })).status).toBe(201);
    const c = await conectar(emp.nomeBanco);
    let push: Promise<Resultado[]>;
    let reserva: Promise<{ status: number; body: Payload }>;
    try {
      await c.query('begin');
      await c.query('select id from reservas_credito where pagamento_venda_id = $1 for update', [pg]);
      // A ordem fixada: a reserva refeita trava a pessoa e para na própria linha, presa pelo teste...
      reserva = reservar(balcao, pessoa, { valor: '50.00', vendaId, pagamentoId: pg }).then((r) => ({
        status: r.status,
        body: r.body as Payload,
      }));
      await esperarPresos(c, 1, '%from reservas_credito%for update%');
      // ...e o push (com a 7300001) fica preso atrás dela na linha da pessoa, no recálculo do crédito.
      push = pushOk(vendedor, [
        evento(vendedor, 'venda.finalizada', venda(vendedor, '60.00', { pessoaId: pessoa }), 3),
      ]);
      await esperarPresos(c, 1, TRAVA_PESSOA);
      await c.query('commit');
    } finally {
      await c.end();
    }
    const [r, [p]] = await Promise.all([reserva!, push!]);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body).toMatchObject({
      valor: '50.00',
      saldo_aberto: '0.00',
      reservado: '50.00',
      disponivel: '50.00',
    });
    // A venda do caixa é aceita sempre (o limite é do caixa online); o disponível depois conta as duas.
    expect(p, JSON.stringify(p)).toMatchObject({ status: 'aplicado' });
    expect((await consultarCredito(balcao, pessoa)).body).toMatchObject({
      saldo_aberto: '60.00',
      reservado: '50.00',
      disponivel: '0.00',
    });
  });

  it('a vencida sai do reservado; o em-uso a traz de volta se o crédito cobre (senão 409) e estende a viva', async () => {
    const c1 = await novoPonto();
    const c2 = await novoPonto();
    const pessoa = await novaPessoa('100.00');
    const pg1 = uuidv7();
    expect((await reservar(c1, pessoa, { valor: '60.00', pagamentoId: pg1 })).status).toBe(201);
    await vencer(pg1);
    expect((await consultarCredito(c1, pessoa)).body).toMatchObject({
      reservado: '0.00',
      disponivel: '100.00',
    });
    const pg2 = uuidv7();
    expect((await reservar(c2, pessoa, { valor: '50.00', pagamentoId: pg2 })).status).toBe(201);
    // A vencida não cabe mais (50 reservados por outro caixa): 409 com o disponível, e ela continua vencida.
    const recusado = await emUso(c1, pessoa, pg1);
    expect(recusado.status).toBe(409);
    expect(recusado.body.erro).toMatchObject({
      codigo: 'LIMITE_CREDITO_INSUFICIENTE',
      detalhes: { reservado: '50.00', disponivel: '50.00' },
    });
    expect((await liberar(c2, pessoa, pg2)).status).toBe(200);
    const volta = await emUso(c1, pessoa, pg1);
    expect(volta.status, JSON.stringify(volta.body)).toBe(200);
    expect(respostaReservaCreditoSchema.parse(volta.body)).toMatchObject({
      status: 'ativa',
      valor: '60.00',
      reservado: '60.00',
      disponivel: '40.00',
    });
    expect(volta.body.em_uso_desde).not.toBeNull();
    // `pdv.dias_max_offline` nula: 7 dias.
    expect(minutosAte(volta.body.expira_em) / 1440).toBeGreaterThan(6.9);
    expect(minutosAte(volta.body.expira_em) / 1440).toBeLessThanOrEqual(7);
    // A viva: o em-uso de novo não encurta nem muda o `em_uso_desde`.
    const denovo = await emUso(c1, pessoa, pg1);
    expect(denovo.status).toBe(200);
    expect(denovo.body.em_uso_desde).toBe(volta.body.em_uso_desde);
    expect(new Date(denovo.body.expira_em).getTime()).toBeGreaterThanOrEqual(
      new Date(volta.body.expira_em).getTime(),
    );
    // A reserva de outro terminal é 404 (um caixa não mexe na do outro).
    const alheia = await emUso(c2, pessoa, pg1);
    expect(alheia.status).toBe(404);
    expect(alheia.body.erro).toMatchObject({ detalhes: { pagamento_venda_id: pg1 } });
  });

  it('o em-uso revive a já expirada (ativa de novo, 7 dias) e recusa a vencida da pessoa bloqueada sem mexer nela', async () => {
    const p = await novoPonto();
    const pessoa = await novaPessoa('100.00');
    const pg = uuidv7();
    expect((await reservar(p, pessoa, { valor: '30.00', pagamentoId: pg })).status).toBe(201);
    // A tarefa do F4-B23b marca a vencida `expirada`; o caixa grava o pagamento depois dos 10 min.
    await consultar(
      emp.nomeBanco,
      "update reservas_credito set status = 'expirada', expira_em = now() - interval '1 second' where pagamento_venda_id = $1",
      [pg],
    );
    expect((await consultarCredito(p, pessoa)).body).toMatchObject({ reservado: '0.00' });
    const volta = await emUso(p, pessoa, pg);
    expect(volta.status, JSON.stringify(volta.body)).toBe(200);
    expect(respostaReservaCreditoSchema.parse(volta.body)).toMatchObject({
      status: 'ativa',
      valor: '30.00',
      reservado: '30.00',
      disponivel: '70.00',
    });
    expect(volta.body.em_uso_desde).not.toBeNull();
    expect(minutosAte(volta.body.expira_em) / 1440).toBeGreaterThan(6.9);
    expect(minutosAte(volta.body.expira_em) / 1440).toBeLessThanOrEqual(7);
    const [linha] = await reservas(pessoa);
    expect([linha!.status, linha!.em_uso_desde]).toEqual(['ativa', expect.any(Date)]);

    // A vencida (e a expirada) da pessoa que o ERP bloqueou depois: 409 CREDITO_BLOQUEADO, a reserva como estava.
    const bloqueada = await novaPessoa('100.00');
    const pv = uuidv7();
    const pe = uuidv7();
    expect((await reservar(p, bloqueada, { valor: '10.00', pagamentoId: pv })).status).toBe(201);
    expect((await reservar(p, bloqueada, { valor: '10.00', pagamentoId: pe })).status).toBe(201);
    await vencer(pv);
    await consultar(
      emp.nomeBanco,
      "update reservas_credito set status = 'expirada', expira_em = now() - interval '1 second' where pagamento_venda_id = $1",
      [pe],
    );
    await consultar(emp.nomeBanco, 'update pessoas set bloqueada_credito = true where id = $1', [bloqueada]);
    const antes = await reservas(bloqueada);
    for (const pagamento of [pv, pe]) {
      const r = await emUso(p, bloqueada, pagamento);
      expect(r.status, JSON.stringify(r.body)).toBe(409);
      expect(r.body.erro).toMatchObject({ codigo: 'CREDITO_BLOQUEADO', detalhes: { motivo: 'manual' } });
    }
    expect(await reservas(bloqueada)).toEqual(antes);
    expect(antes.map((r) => [r.status, r.em_uso_desde])).toEqual([
      ['ativa', null],
      ['expirada', null],
    ]);
  });

  it('DELETE libera a ativa (o crédito volta); a liberada não volta pelo em-uso, só pelo reservar', async () => {
    const p = await novoPonto();
    const pessoa = await novaPessoa('100.00');
    const vendaId = uuidv7();
    const pg = uuidv7();
    expect((await reservar(p, pessoa, { valor: '70.00', vendaId, pagamentoId: pg })).status).toBe(201);
    const l = await liberar(p, pessoa, pg);
    expect(l.status, JSON.stringify(l.body)).toBe(200);
    expect(l.body).toMatchObject({ status: 'liberada', reservado: '0.00', disponivel: '100.00' });
    expect((await reservas(pessoa))[0]!.liberada_em).not.toBeNull();
    // A liberada fica como está no segundo DELETE; o em-uso a recusa.
    expect((await liberar(p, pessoa, pg)).body).toMatchObject({ status: 'liberada' });
    const u = await emUso(p, pessoa, pg);
    expect(u.status).toBe(409);
    expect(u.body.erro).toMatchObject({ codigo: 'RESERVA_DIVERGENTE', detalhes: { motivo: 'liberada' } });
    const refeita = await reservar(p, pessoa, { valor: '30.00', vendaId, pagamentoId: pg });
    expect(refeita.status).toBe(201);
    expect(refeita.body).toMatchObject({ status: 'ativa', valor: '30.00', reservado: '30.00' });
    expect((await reservas(pessoa)).map((r) => [r.status, r.liberada_em])).toEqual([['ativa', null]]);
    expect((await liberar(p, pessoa, uuidv7())).status).toBe(404);
  });

  it('o mesmo pagamento refaz a reserva (conta só os outros); de outro caixa, cliente ou venda, ou já gravado, RESERVA_DIVERGENTE', async () => {
    const c1 = await novoPonto();
    const c2 = await novoPonto();
    const pessoa = await novaPessoa('100.00');
    const outra = await novaPessoa('100.00');
    const vendaId = uuidv7();
    const pg = uuidv7();
    expect((await reservar(c1, pessoa, { valor: '90.00', vendaId, pagamentoId: pg })).status).toBe(201);
    // O valor novo de 100 cabe: a reserva dos 90 deste pagamento não conta contra ela; o `?pagamento_venda_id` também.
    expect((await consultarCredito(c1, pessoa, pg)).body).toMatchObject({
      reservado: '0.00',
      disponivel: '100.00',
    });
    const refeita = await reservar(c1, pessoa, { valor: '100.00', vendaId, pagamentoId: pg });
    expect(refeita.status, JSON.stringify(refeita.body)).toBe(201);
    expect(refeita.body).toMatchObject({ valor: '100.00', reservado: '100.00', disponivel: '0.00' });
    expect(await reservas(pessoa)).toHaveLength(1);
    for (const [ponto, quem, venda1] of [
      [c2, pessoa, vendaId],
      [c1, outra, vendaId],
      [c1, pessoa, uuidv7()],
    ] as const) {
      const r = await reservar(ponto, quem, { valor: '1.00', vendaId: venda1, pagamentoId: pg });
      expect(r.status).toBe(409);
      expect(r.body.erro).toMatchObject({
        codigo: 'RESERVA_DIVERGENTE',
        detalhes: { pagamento_venda_id: pg, motivo: 'outra_reserva' },
      });
    }
    // A consumida (a venda já chegou): recusada no reservar; o em-uso a devolve como está.
    await consultar(
      emp.nomeBanco,
      "update reservas_credito set status = 'consumida', consumida_em = now() where pagamento_venda_id = $1",
      [pg],
    );
    const consumida = await reservar(c1, pessoa, { valor: '10.00', vendaId, pagamentoId: pg });
    expect(consumida.status).toBe(409);
    expect(consumida.body.erro).toMatchObject({
      codigo: 'RESERVA_DIVERGENTE',
      detalhes: { motivo: 'consumida' },
    });
    expect((await emUso(c1, pessoa, pg)).body).toMatchObject({ status: 'consumida' });
    expect((await liberar(c1, pessoa, pg)).body).toMatchObject({ status: 'consumida' });

    // O pagamento já gravado na nuvem pela venda que chegou sem reserva (o caixa offline): recusado, nada gravado.
    const p3 = await novoPonto();
    const v = venda(p3, '10.00');
    const [r] = await pushOk(p3, [evento(p3, 'venda.finalizada', v, 3)]);
    expect(r).toMatchObject({ status: 'aplicado' });
    const gravado = await reservar(p3, outra, {
      valor: '10.00',
      vendaId: v.vendas.id,
      pagamentoId: v.pagamentos_venda[0]!.id,
    });
    expect(gravado.status).toBe(409);
    expect(gravado.body.erro).toMatchObject({
      codigo: 'RESERVA_DIVERGENTE',
      detalhes: { motivo: 'consumida' },
    });
    expect(await reservas(outra)).toHaveLength(0);
  });

  it('os bloqueios (manual, inativa, crédito de funcionário sem a categoria) e a forma que não é de crédito', async () => {
    const p = await novoPonto();
    const manual = await novaPessoa('100.00', 'bloqueada_credito');
    expect((await consultarCredito(p, manual)).body).toMatchObject({
      bloqueada: true,
      motivo_bloqueio: 'manual',
    });
    const rm = await reservar(p, manual, { valor: '1.00' });
    expect(rm.status).toBe(409);
    expect(rm.body.erro).toMatchObject({ codigo: 'CREDITO_BLOQUEADO', detalhes: { motivo: 'manual' } });

    const inativa = await novaPessoa('100.00');
    await consultar(emp.nomeBanco, 'update pessoas set ativa = false where id = $1', [inativa]);
    expect((await consultarCredito(p, inativa)).body).toMatchObject({
      bloqueada: true,
      motivo_bloqueio: 'inativa',
    });
    expect((await reservar(p, inativa, { valor: '1.00' })).body.erro).toMatchObject({
      codigo: 'CREDITO_BLOQUEADO',
      detalhes: { motivo: 'inativa' },
    });

    const cliente = await novaPessoa('100.00');
    const rf = await reservar(p, cliente, { valor: '1.00', formaId: creditoFuncionario });
    expect(rf.status).toBe(409);
    expect(rf.body.erro).toMatchObject({
      codigo: 'CREDITO_BLOQUEADO',
      detalhes: { motivo: 'nao_funcionario' },
    });
    const rd = await reservar(p, cliente, { valor: '1.00', formaId: dinheiro });
    expect(rd.status).toBe(400);
    expect(rd.body.erro).toMatchObject({
      codigo: 'REQUISICAO_INVALIDA',
      detalhes: { forma_pagamento_id: dinheiro },
    });
    expect((await reservar(p, cliente, { valor: '1.00', formaId: caderneta })).status).toBe(201);
    expect((await reservar(p, cliente, { valor: '1.00', formaId: null })).status).toBe(201);

    const funcionario = await novaPessoa('100.00');
    await consultar(
      emp.nomeBanco,
      "insert into pessoas_categorias (pessoa_id, categoria) values ($1, 'funcionario')",
      [funcionario],
    );
    expect((await reservar(p, funcionario, { valor: '1.00', formaId: creditoFuncionario })).status).toBe(201);
    expect(await reservas(manual)).toHaveLength(0);
    expect(await reservas(inativa)).toHaveLength(0);
  });

  it('a mesma requisição (mesmo X-Requisicao-Id) em sequência e ao mesmo tempo: uma reserva, a mesma resposta', async () => {
    const p = await novoPonto();
    const pessoa = await novaPessoa('100.00');
    const pedido = { valor: '40.00', vendaId: uuidv7(), pagamentoId: uuidv7(), requisicaoId: uuidv7() };
    const a = await reservar(p, pessoa, pedido);
    const b = await reservar(p, pessoa, pedido);
    expect([a.status, b.status]).toEqual([201, 201]);
    expect(b.body).toEqual(a.body);
    expect(b.headers['x-genesis-resposta-repetida']).toBe('1');
    const pedido2 = { valor: '50.00', vendaId: uuidv7(), pagamentoId: uuidv7(), requisicaoId: uuidv7() };
    const [x, y] = await Promise.all([reservar(p, pessoa, pedido2), reservar(p, pessoa, pedido2)]);
    expect([x.status, y.status]).toEqual([201, 201]);
    expect(y.body).toEqual(x.body);
    expect(await reservas(pessoa)).toHaveLength(2);
    // O mesmo id com outro valor é defeito do caixa.
    const divergente = await reservar(p, pessoa, { ...pedido, valor: '1.00' });
    expect(divergente.status).toBe(422);
    expect(divergente.body.erro).toMatchObject({ codigo: 'REQUISICAO_DIVERGENTE' });
  });

  it('o limite por minuto, o terminal em desativação e o terminal de outra empresa', async () => {
    const pessoa = await novaPessoa('100.00');
    const anterior = process.env.SYNC_ONLINE_POR_MINUTO;
    process.env.SYNC_ONLINE_POR_MINUTO = '3';
    try {
      const p = await novoPonto();
      const pg = uuidv7();
      expect((await consultarCredito(p, pessoa)).status).toBe(200);
      expect((await reservar(p, pessoa, { valor: '10.00', pagamentoId: pg })).status).toBe(201);
      expect((await liberar(p, pessoa, pg)).status).toBe(200);
      const r = await reservar(p, pessoa, { valor: '10.00' });
      expect(r.status, JSON.stringify(r.body)).toBe(429);
      expect(r.body.erro.codigo).toBe('LIMITE_TAXA');
      expect(r.headers['retry-after']).toBe('60');
      expect((await consultarCredito(p, pessoa)).status).toBe(429);
    } finally {
      if (anterior === undefined) delete process.env.SYNC_ONLINE_POR_MINUTO;
      else process.env.SYNC_ONLINE_POR_MINUTO = anterior;
    }
    expect((await reservas(pessoa)).map((r) => r.status)).toEqual(['liberada']);

    const desativando = await novoPonto();
    const pg = uuidv7();
    expect((await reservar(desativando, pessoa, { valor: '5.00', pagamentoId: pg })).status).toBe(201);
    await consultar(
      amb.bancoControle,
      "update terminais_pdv set status = 'desativando', motivo_revogacao = null where id = $1",
      [desativando.terminal],
    );
    for (const r of [
      await consultarCredito(desativando, pessoa),
      await reservar(desativando, pessoa, { valor: '1.00' }),
      await emUso(desativando, pessoa, pg),
      await liberar(desativando, pessoa, pg),
    ]) {
      expect(r.status, JSON.stringify(r.body)).toBe(403);
      expect(r.body.erro.codigo).toBe('ESCOPO_INVALIDO');
    }
    expect((await reservas(pessoa)).map((r) => r.status)).toEqual(['liberada', 'ativa']);

    const estranho = await novoPonto(
      (await consultar<{ id: string }>(outraEmp.nomeBanco, 'select id from lojas where codigo = 1'))[0]!.id,
      outraEmp,
    );
    expect((await consultarCredito(estranho, pessoa)).status).toBe(404);
    expect((await reservar(estranho, pessoa, { valor: '1.00' })).status).toBe(404);
    expect((await liberar(estranho, pessoa, pg)).status).toBe(404);
    expect(await reservas(pessoa)).toHaveLength(2);
  });
});

describe('consumo, expiração e heartbeat da reserva de crédito (F4-B23b; SYNC 10.1, 14.1, 21.1)', () => {
  /** A tarefa por minuto com o relógio `minutos` à frente (0 = agora). */
  const tarefa = (minutos = 0) =>
    new ManutencaoOnline(
      amb.servicos.controle,
      amb.servicos.resolvedor,
      amb.servicos.tenancy,
      undefined,
      () => new Date(Date.now() + minutos * 60_000),
    );

  const linhaReserva = async (pagamentoId: string) =>
    (
      await consultar<{ status: string; consumida_em: Date | null; liberada_em: Date | null }>(
        emp.nomeBanco,
        'select status, consumida_em, liberada_em from reservas_credito where pagamento_venda_id = $1',
        [pagamentoId],
      )
    )[0];

  it('a venda consome a reserva do pagamento (também a vencida e a expirada); a liberada e a de outro pagamento ficam', async () => {
    const p = await novoPonto();
    const pessoa = await novaPessoa('100.00');
    const v = venda(p, '30.00', { pessoaId: pessoa });
    const pg = v.pagamentos_venda[0]!.id;
    expect(
      (await reservar(p, pessoa, { valor: '30.00', vendaId: v.vendas.id, pagamentoId: pg })).status,
    ).toBe(201);
    const outroPg = uuidv7();
    expect((await reservar(p, pessoa, { valor: '20.00', pagamentoId: outroPg })).status).toBe(201);
    expect((await consultarCredito(p, pessoa)).body).toMatchObject({
      reservado: '50.00',
      disponivel: '50.00',
    });

    const [r] = await pushOk(p, [evento(p, 'venda.finalizada', v, 3)]);
    expect(r, JSON.stringify(r)).toMatchObject({
      status: 'aplicado',
      resultado: { reservas_credito_consumidas: 1 },
    });
    expect(await linhaReserva(pg)).toMatchObject({ status: 'consumida', consumida_em: expect.any(Date) });
    expect(await linhaReserva(outroPg)).toMatchObject({ status: 'ativa', consumida_em: null });
    // A venda entrou no saldo aberto pela conta e saiu do reservado: o disponível não a conta duas vezes.
    expect((await consultarCredito(p, pessoa)).body).toMatchObject({
      saldo_aberto: '30.00',
      reservado: '20.00',
      disponivel: '50.00',
    });
    // A auditoria da venda registra o consumo; o reenvio é `ja_existia` e não mexe em nada.
    const [aud] = await consultar<{ depois: Record<string, unknown> }>(
      emp.nomeBanco,
      "select depois from auditoria where entidade = 'vendas' and registro_id = $1 and acao = 'criar'",
      [v.vendas.id],
    );
    expect(aud!.depois).toMatchObject({ reservas_credito_consumidas: 1 });
    const [de] = await pushOk(p, [evento(p, 'venda.finalizada', v, 3)]);
    expect(de, JSON.stringify(de)).toMatchObject({ status: 'aplicado', resultado: { ja_existia: true } });
    expect(await linhaReserva(pg)).toMatchObject({ status: 'consumida' });

    // A vencida que a tarefa ainda não marcou e a já `expirada` também são consumidas (deixaram de segurar o limite, e a
    // venda que chegou é a delas).
    const vencida = venda(p, '10.00', { pessoaId: pessoa });
    const expirada = venda(p, '10.00', { pessoaId: pessoa });
    const pgVencida = vencida.pagamentos_venda[0]!.id;
    const pgExpirada = expirada.pagamentos_venda[0]!.id;
    for (const [x, pgx] of [
      [vencida, pgVencida],
      [expirada, pgExpirada],
    ] as const) {
      expect(
        (await reservar(p, pessoa, { valor: '10.00', vendaId: x.vendas.id, pagamentoId: pgx })).status,
      ).toBe(201);
      await vencer(pgx);
    }
    await consultar(
      emp.nomeBanco,
      "update reservas_credito set status = 'expirada' where pagamento_venda_id = $1",
      [pgExpirada],
    );
    // A liberada (o caixa removeu o pagamento e o refez com o mesmo id, sem reserva) fica como está.
    const semReserva = venda(p, '5.00', { pessoaId: pessoa });
    const pgLiberada = semReserva.pagamentos_venda[0]!.id;
    expect(
      (await reservar(p, pessoa, { valor: '5.00', vendaId: semReserva.vendas.id, pagamentoId: pgLiberada }))
        .status,
    ).toBe(201);
    expect((await liberar(p, pessoa, pgLiberada)).status).toBe(200);
    const res = await pushOk(p, [
      evento(p, 'venda.finalizada', vencida, 3),
      evento(p, 'venda.finalizada', expirada, 3),
      evento(p, 'venda.finalizada', semReserva, 3),
    ]);
    expect(res.map((x) => [x.status, x.resultado?.reservas_credito_consumidas])).toEqual([
      ['aplicado', 1],
      ['aplicado', 1],
      ['aplicado', undefined],
    ]);
    expect((await linhaReserva(pgVencida))!.status).toBe('consumida');
    expect((await linhaReserva(pgExpirada))!.status).toBe('consumida');
    expect(await linhaReserva(pgLiberada)).toMatchObject({ status: 'liberada', consumida_em: null });
    expect((await consultarCredito(p, pessoa)).body).toMatchObject({
      saldo_aberto: '55.00',
      reservado: '20.00',
      disponivel: '25.00',
    });
  });

  it('o consumo × a reserva refeita do mesmo pagamento ao mesmo tempo: o push espera a pessoa e consome a refeita, sem deadlock', async () => {
    const vendedor = await novoPonto();
    const pessoa = await novaPessoa('100.00');
    const v = venda(vendedor, '40.00', { pessoaId: pessoa });
    const pg = v.pagamentos_venda[0]!.id;
    expect(
      (await reservar(vendedor, pessoa, { valor: '30.00', vendaId: v.vendas.id, pagamentoId: pg })).status,
    ).toBe(201);
    const c = await conectar(emp.nomeBanco);
    let push: Promise<Resultado[]>;
    let reserva: Promise<{ status: number; body: Payload }>;
    try {
      await c.query('begin');
      await c.query('select id from reservas_credito where pagamento_venda_id = $1 for update', [pg]);
      // A ordem fixada: o caixa refaz a reserva com o valor final (trava a pessoa e para na própria linha)...
      reserva = reservar(vendedor, pessoa, { valor: '40.00', vendaId: v.vendas.id, pagamentoId: pg }).then(
        (r) => ({ status: r.status, body: r.body as Payload }),
      );
      await esperarPresos(c, 1, '%from reservas_credito%for update%');
      // ...e a venda chega por outra conexão: a 7300001, o financeiro e a espera na linha da pessoa, antes da reserva.
      push = pushOk(vendedor, [evento(vendedor, 'venda.finalizada', v, 3)]);
      await esperarPresos(c, 1, TRAVA_PESSOA);
      await c.query('commit');
    } finally {
      await c.end();
    }
    const [r, [p]] = await Promise.all([reserva!, push!]);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(p, JSON.stringify(p)).toMatchObject({
      status: 'aplicado',
      resultado: { reservas_credito_consumidas: 1 },
    });
    expect(await linhaReserva(pg)).toMatchObject({ status: 'consumida' });
    expect((await consultarCredito(vendedor, pessoa)).body).toMatchObject({
      saldo_aberto: '40.00',
      reservado: '0.00',
      disponivel: '60.00',
    });
  });

  it('o financeiro pendente não consome: a reserva segue segurando o limite, e o retroativo que gera a conta a consome', async () => {
    const p = await novoPonto();
    const outro = await novoPonto();
    const pessoa = await novaPessoa('100.00');
    const v = venda(p, '30.00', { pessoaId: pessoa });
    const pg = v.pagamentos_venda[0]!.id;
    expect(
      (await reservar(p, pessoa, { valor: '30.00', vendaId: v.vendas.id, pagamentoId: pg })).status,
    ).toBe(201);
    expect((await emUso(p, pessoa, pg)).status).toBe(200);
    const planoVendas = await idDe("select id from planos_contas where chave_sistema = 'vendas_pdv'");
    // A Caderneta sem o plano de contas: o gerador não lança nada (`plano_ausente`) e abre o FINANCEIRO_PENDENTE.
    await consultar(emp.nomeBanco, 'update formas_pagamento set plano_contas_id = null where id = $1', [
      caderneta,
    ]);
    try {
      const [r] = await pushOk(p, [evento(p, 'venda.finalizada', v, 3)]);
      expect(r, JSON.stringify(r)).toMatchObject({
        status: 'aplicado',
        resultado: { financeiro: { pendente: true, motivos: ['plano_ausente'] } },
      });
      expect(r!.resultado).not.toHaveProperty('reservas_credito_consumidas');
      // Sem conta, o saldo aberto não tem a venda: a reserva fica `ativa` e segue contando no reservado, e o outro
      // caixa online não reserva o limite inteiro.
      expect(await linhaReserva(pg)).toMatchObject({ status: 'ativa', consumida_em: null });
      expect((await consultarCredito(outro, pessoa)).body).toMatchObject({
        saldo_aberto: '0.00',
        reservado: '30.00',
        disponivel: '70.00',
      });
      const recusa = await reservar(outro, pessoa, { valor: '100.00' });
      expect(recusa.status, JSON.stringify(recusa.body)).toBe(409);
      expect(recusa.body).toMatchObject({ erro: { codigo: 'LIMITE_CREDITO_INSUFICIENTE' } });
    } finally {
      await consultar(emp.nomeBanco, 'update formas_pagamento set plano_contas_id = $1 where id = $2', [
        planoVendas,
        caderneta,
      ]);
    }

    // O cadastro corrigido e o retroativo (o comando): a conta da venda nasce, a pendência fecha e a reserva é
    // consumida na mesma transação do lote; o disponível continua o mesmo, agora pela conta.
    const c = await conectar(emp.nomeBanco);
    try {
      const db = drizzle(c as unknown as NodePgClient) as unknown as DbEmpresa;
      await reprocessarFinanceiro({
        origem: { origem: 'sistema', usuarioId: null, usuarioNome: 'db:reprocessar-financeiro' },
        executarLote: executorLoteDoCliente(c),
        ler: (fn) => fn(db),
      });
    } finally {
      await c.end();
    }
    expect(await linhaReserva(pg)).toMatchObject({ status: 'consumida', consumida_em: expect.any(Date) });
    expect((await consultarCredito(outro, pessoa)).body).toMatchObject({
      saldo_aberto: '30.00',
      reservado: '0.00',
      disponivel: '70.00',
    });
    const [alerta] = await consultar<{ resolvido_em: Date | null }>(
      emp.nomeBanco,
      "select resolvido_em from alertas where tipo = 'FINANCEIRO_PENDENTE' and registro_id = $1",
      [v.vendas.id],
    );
    expect(alerta!.resolvido_em).toEqual(expect.any(Date));
  });

  it('com a integração do financeiro desligada e na venda v1 e v2, a venda consome a reserva do pagamento', async () => {
    const p = await novoPonto();
    const pessoa = await novaPessoa('100.00');
    const v1 = venda(p, '10.00', { pessoaId: pessoa });
    const v2 = venda(p, '20.00', { pessoaId: pessoa });
    for (const x of [v1, v2])
      expect(
        (
          await reservar(p, pessoa, {
            valor: x.vendas.total,
            vendaId: x.vendas.id,
            pagamentoId: x.pagamentos_venda[0]!.id,
          })
        ).status,
      ).toBe(201);
    // A chave não desliga pela rota depois de ligada (F4-B15b): só pelo banco, e volta no fim.
    await consultar(
      emp.nomeBanco,
      "update configuracoes set valor = 'false'::jsonb where escopo = 'empresa' and chave = 'financeiro.integracao_ligada'",
    );
    try {
      const res = await pushOk(p, [
        evento(p, 'venda.finalizada', v1, 1),
        evento(p, 'venda.finalizada', v2, 2),
      ]);
      expect(res.map((x) => [x.status, x.resultado?.reservas_credito_consumidas])).toEqual([
        ['aplicado', 1],
        ['aplicado', 1],
      ]);
      for (const x of [v1, v2])
        expect(await linhaReserva(x.pagamentos_venda[0]!.id)).toMatchObject({ status: 'consumida' });
      // Sem o financeiro, o crédito online não acompanha a venda por conta nenhuma: nada reservado, nada em aberto.
      expect((await consultarCredito(p, pessoa)).body).toMatchObject({
        saldo_aberto: '0.00',
        reservado: '0.00',
        disponivel: '100.00',
      });
    } finally {
      await consultar(
        emp.nomeBanco,
        "update configuracoes set valor = 'true'::jsonb where escopo = 'empresa' and chave = 'financeiro.integracao_ligada'",
      );
    }
  });

  it('a abandonada vence na tarefa por minuto (relógio injetado: aos 9 min não, aos 11 sim); a em uso fica', async () => {
    const p = await novoPonto();
    const pessoa = await novaPessoa('100.00');
    const [abandonada, emUsoPg] = [uuidv7(), uuidv7()];
    expect((await reservar(p, pessoa, { valor: '40.00', pagamentoId: abandonada })).status).toBe(201);
    expect((await reservar(p, pessoa, { valor: '30.00', pagamentoId: emUsoPg })).status).toBe(201);
    expect((await emUso(p, pessoa, emUsoPg)).status).toBe(200);

    const cedo = await tarefa(9).executar();
    expect(cedo).toMatchObject({ executada: true, falhas: [] });
    expect((await linhaReserva(abandonada))!.status).toBe('ativa');

    const tarde = await tarefa(11).executar();
    expect(tarde.falhas).toEqual([]);
    expect(tarde.reservasCreditoExpiradas).toBeGreaterThanOrEqual(1);
    expect((await reservas(pessoa)).map((r) => [r.pagamento_venda_id, r.status])).toEqual([
      [abandonada, 'expirada'],
      [emUsoPg, 'ativa'],
    ]);
    // O relógio de verdade ainda não chegou aos 10 min: a soma (`expira_em > now()`) ainda a contaria; a marca da
    // tarefa é que a tira do reservado. Quem volta é só o em-uso (o caixa gravou o pagamento), com as recusas da nova.
    expect((await consultarCredito(p, pessoa)).body).toMatchObject({
      reservado: '30.00',
      disponivel: '70.00',
    });
    expect((await emUso(p, pessoa, abandonada)).body).toMatchObject({ status: 'ativa', reservado: '70.00' });
  });

  it('duas expirações ao mesmo tempo e a reserva travada por outra conexão: o skip locked não espera nem repete', async () => {
    const p = await novoPonto();
    const pessoa = await novaPessoa('100.00');
    const pgs = [uuidv7(), uuidv7(), uuidv7()];
    for (const pg of pgs)
      expect((await reservar(p, pessoa, { valor: '10.00', pagamentoId: pg })).status).toBe(201);
    for (const pg of pgs) await vencer(pg);
    // As vencidas de outros testes saem antes: daqui em diante as contas são só destas.
    await tarefa().executar();
    for (const pg of pgs)
      await consultar(
        emp.nomeBanco,
        "update reservas_credito set status = 'ativa', expira_em = now() - interval '1 second' where pagamento_venda_id = $1",
        [pg],
      );

    const [dona, a, b] = [
      await conectar(emp.nomeBanco),
      await conectar(emp.nomeBanco),
      await conectar(emp.nomeBanco),
    ];
    try {
      // A reserva do 1º pagamento presa por outra transação (a rota, o push ou o heartbeat no meio).
      await dona.query('begin');
      await dona.query('select id from reservas_credito where pagamento_venda_id = $1 for update', [pgs[0]]);
      await a.query('begin');
      await b.query('begin');
      const db = (c: pg.Client) => drizzle(c as unknown as NodePgClient) as unknown as DbEmpresa;
      // A primeira pega as duas livres e segura até o commit; a segunda, ao mesmo tempo, pula as três (duas presas pela
      // primeira, uma pela dona) e volta com zero, sem esperar ninguém.
      const n1 = await expirarReservasCreditoVencidas(db(a));
      const n2 = await expirarReservasCreditoVencidas(db(b));
      expect([n1, n2]).toEqual([2, 0]);
      await a.query('commit');
      await b.query('commit');
      expect((await reservas(pessoa)).map((r) => r.status)).toEqual(['ativa', 'expirada', 'expirada']);
      // A tarefa inteira também não para na presa; ela vence no minuto seguinte, depois de solta.
      expect(await tarefa().executar()).toMatchObject({ executada: true, falhas: [] });
      expect((await linhaReserva(pgs[0]!))!.status).toBe('ativa');
      await dona.query('commit');
      expect((await tarefa().executar()).reservasCreditoExpiradas).toBeGreaterThanOrEqual(1);
      expect((await linhaReserva(pgs[0]!))!.status).toBe('expirada');
      // Duas instâncias da tarefa ao mesmo tempo (a trava consultiva do controle deixa uma rodar por vez): sem falha.
      const [t1, t2] = await Promise.all([tarefa().executar(), tarefa().executar()]);
      expect([t1.falhas, t2.falhas]).toEqual([[], []]);
    } finally {
      await Promise.all([dona.end(), a.end(), b.end()]);
    }
  });

  it('o reservas_credito_em_uso do heartbeat estende só as vivas deste terminal; o heartbeat sem o campo não mexe em nada', async () => {
    const p = await novoPonto();
    const outro = await novoPonto();
    const pessoa = await novaPessoa('100.00');
    const [viva, intocada, vencida, expirada, alheia] = [uuidv7(), uuidv7(), uuidv7(), uuidv7(), uuidv7()];
    for (const pg of [viva, intocada, vencida, expirada])
      expect((await reservar(p, pessoa, { valor: '10.00', pagamentoId: pg })).status).toBe(201);
    expect((await reservar(outro, pessoa, { valor: '10.00', pagamentoId: alheia })).status).toBe(201);
    await vencer(vencida);
    await consultar(
      emp.nomeBanco,
      "update reservas_credito set status = 'expirada', expira_em = now() - interval '1 second' where pagamento_venda_id = $1",
      [expirada],
    );
    const antes = new Map((await reservas(pessoa)).map((r) => [r.pagamento_venda_id, r]));

    // O caixa instalado não manda o campo (nem o do vale): nada muda.
    const semCampo = await amb.http().post('/sync/heartbeat').set(cabecalhos(p.token)).send({});
    expect(semCampo.status, JSON.stringify(semCampo.body)).toBe(200);
    expect(new Map((await reservas(pessoa)).map((r) => [r.pagamento_venda_id, r]))).toEqual(antes);

    const hb = await amb
      .http()
      .post('/sync/heartbeat')
      .set(cabecalhos(p.token))
      .send({ reservas_credito_em_uso: [viva.toUpperCase(), vencida, expirada, alheia] });
    expect(hb.status, JSON.stringify(hb.body)).toBe(200);
    const depois = new Map((await reservas(pessoa)).map((r) => [r.pagamento_venda_id, r]));
    expect(depois.get(viva)!.em_uso_desde).toEqual(expect.any(Date));
    const dias = minutosAte(depois.get(viva)!.expira_em) / 1440;
    expect(dias).toBeGreaterThan(6.9);
    expect(dias).toBeLessThanOrEqual(7);
    // A vencida e a expirada não voltam por aqui (quem decide é o em-uso, com o disponível e o bloqueio); a de outro
    // terminal e a que o caixa não citou ficam como estavam.
    for (const pg of [intocada, vencida, expirada, alheia]) expect(depois.get(pg)).toEqual(antes.get(pg));

    // A tarefa 11 min à frente vence as que não estão em uso.
    await tarefa(11).executar();
    const fim = new Map((await reservas(pessoa)).map((r) => [r.pagamento_venda_id, r.status]));
    expect([viva, intocada, vencida, expirada, alheia].map((pg) => fim.get(pg))).toEqual([
      'ativa',
      'expirada',
      'expirada',
      'expirada',
      'expirada',
    ]);
  });

  it('forma B: a venda em andamento cancelada libera as reservas de crédito dela (pela venda e pelos pagamentos)', async () => {
    const p = await novoPonto();
    const pessoa = await novaPessoa('100.00');
    const b = venda(p, '30.00', { pessoaId: pessoa });
    const pg = b.pagamentos_venda[0]!.id;
    // Um segundo pagamento a prazo no payload, cuja reserva foi gravada com outro `venda_id` (o caixa refez a venda e
    // manteve o pagamento): só o filtro pelos pagamentos do payload a pega.
    const pgOutroVendaId = uuidv7();
    b.pagamentos_venda[0]!.valor = '20.00';
    b.pagamentos_venda.push({ ...b.pagamentos_venda[0]!, id: pgOutroVendaId, sequencia: 2, valor: '10.00' });
    const [removido, deOutraVenda] = [uuidv7(), uuidv7()];
    expect(
      (await reservar(p, pessoa, { valor: '20.00', vendaId: b.vendas.id, pagamentoId: pg })).status,
    ).toBe(201);
    expect(
      (await reservar(p, pessoa, { valor: '10.00', vendaId: uuidv7(), pagamentoId: pgOutroVendaId })).status,
    ).toBe(201);
    // O pagamento removido antes do cancelamento (não vem no payload) e a reserva de outra venda.
    expect(
      (await reservar(p, pessoa, { valor: '15.00', vendaId: b.vendas.id, pagamentoId: removido })).status,
    ).toBe(201);
    expect((await reservar(p, pessoa, { valor: '5.00', pagamentoId: deOutraVenda })).status).toBe(201);
    const emAndamento = {
      ...b,
      vendas: {
        ...b.vendas,
        status: 'cancelada',
        finalizada_em: null,
        cancelada_em: agora(),
        cancelada_por_id: operador,
        cancelamento_autorizado_por_id: operador,
        motivo_cancelamento: 'Cliente desistiu antes de pagar a compra',
        cancelamento_origem: 'pdv',
      },
    };
    const [r] = await pushOk(p, [evento(p, 'venda.cancelada', emAndamento)]);
    expect(r, JSON.stringify(r)).toMatchObject({
      status: 'aplicado',
      resultado: { em_andamento: true, reservas_credito_liberadas: 3 },
    });
    expect(await linhaReserva(pg)).toMatchObject({ status: 'liberada', liberada_em: expect.any(Date) });
    expect((await linhaReserva(pgOutroVendaId))!.status).toBe('liberada');
    expect((await linhaReserva(removido))!.status).toBe('liberada');
    expect((await linhaReserva(deOutraVenda))!.status).toBe('ativa');
    // A auditoria da venda cancelada registra a liberação.
    const [aud] = await consultar<{ depois: Record<string, unknown> }>(
      emp.nomeBanco,
      "select depois from auditoria where entidade = 'vendas' and registro_id = $1 and acao = 'cancelar'",
      [b.vendas.id],
    );
    expect(aud!.depois).toMatchObject({ reservas_credito_liberadas: 3 });
    // Sem conta nem saldo (a venda não existiu): só a reserva da outra venda segura o limite.
    expect((await consultarCredito(p, pessoa)).body).toMatchObject({
      saldo_aberto: '0.00',
      reservado: '5.00',
      disponivel: '95.00',
    });
  });
});
