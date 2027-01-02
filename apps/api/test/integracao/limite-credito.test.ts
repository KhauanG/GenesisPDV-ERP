/**
 * O limite de crédito depois da venda (Fase 4, F4-B24; SYNC 14.3; ERP 7.2; F4-Q2 = D9, F4-Q11 = D304; README da API ›
 * decisão 335), com a integração do financeiro ligada (a venda a prazo vira a conta da pessoa e refaz o crédito dela):
 *
 * - o `venda.finalizada` do caixa offline (sem reserva, sem liberação) acima do limite: a venda é aplicada (a nuvem nunca
 *   recusa) e abre o `LIMITE_CREDITO_EXCEDIDO` `aviso` da pessoa, com a venda, o terminal, o limite e o excedido; com a
 *   liberação `limite_credito` do supervisor, `info`; dentro do limite, nada; a segunda venda acima do limite com o alerta
 *   aberto entra nele (um aberto por pessoa, sem alerta novo no resultado do push) e o `aviso` de uma sem liberação fica;
 *   a venda com a reserva online consumida marca `com_reserva`;
 * - o fechamento automático: o recálculo do crédito com o saldo de volta para dentro do limite (o limite aumentado) fecha o
 *   alerta com a resolução; o PUT /pessoas que aumenta o limite também; fechado, a venda seguinte abre outro;
 * - com o saldo ainda acima do limite, o recálculo e o cadastro refazem no alerta aberto o limite, o saldo, o excedido e
 *   a mensagem; o `aviso` é cumulativo (`dados.alguma_sem_liberacao`): não volta a `info` quando a venda sem liberação
 *   sai da lista das últimas;
 * - o detalhe da venda e o resumo financeiro da pessoa mostram o alerta, com a pessoa e as vendas; o detalhe da venda só
 *   com `contas_receber.ver` (D306), e a sessão restrita a lojas não vê as vendas (nem o nome da loja) das outras;
 * - o Dashboard lista os clientes acima do limite (com `contas_receber.ver`), o `aviso` primeiro;
 * - a venda do ERP: acima do disponível (o saldo do caixa conta), 422 `limite_credito_excedido` com o crédito; o vendedor
 *   sem `pessoas.editar_credito` não passa nem com a confirmação (`podeLiberar: false`) e, sem `contas_receber.ver`, não
 *   vê o saldo em aberto, o reservado nem o atraso; o Master passa com a confirmação, a `liberacao` na auditoria e o
 *   alerta `info` da venda do caixa 0; a prévia mostra o disponível; o boleto e o crédito de funcionário contam no
 *   limite como a caderneta; a parcela vencida além de `financeiro.dias_bloqueio_atraso` recusa (`atraso`).
 *
 * Os nomes, valores e ids são inventados.
 */
import { createHash, generateKeyPairSync, type KeyObject } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { CONTRATOS_EVENTOS, jcs, respostaPushSchema, type Ativar } from '@genesis/shared';
import { uuidv7 } from 'uuidv7';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { recalcularCreditoPessoa } from '../../src/financeiro/credito-pessoas.js';
import { fecharAlertaLimiteCredito } from '../../src/financeiro/integracao/limite-credito.js';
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

let amb: Ambiente;
let emp: EmpresaTeste;
let contexto: ContextoEmpresa;
let loja: string;
let loja2: string;
let tokenAdmin: string;
let tokenVendedor: string;
let tokenFinanceiro: string;
let operador: string;
let dinheiro: string;
let caderneta: string;
let boleto: string;
let creditoFuncionario: string;
let receita: string;
let produto: string;
let hoje: string;

type Payload = Record<string, unknown>;

const spki = (k: KeyObject) => k.export({ type: 'spki', format: 'der' }).toString('base64');
const agora = () => new Date().toISOString();
const horasAtras = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();
const bearer = (tk = tokenAdmin) => ({ Authorization: `Bearer ${tk}` });
const dia = (n: number) =>
  new Date(Date.parse(`${hoje}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** Uma transação da empresa com a 7300001 (como as rotas que mexem no crédito). */
const tx = <T>(fn: (tx: DbEmpresa) => Promise<T>) =>
  amb.servicos.tenancy.executarNaEmpresa(contexto, () =>
    amb.servicos.tenancy.cx().transacao(fn, { travaVersao: true }),
  );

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

/** Uma venda finalizada de um item de R$ `valor`, a prazo na Caderneta da pessoa. */
function venda(
  p: Ponto,
  valor: string,
  pessoaId: string,
  o: { pagamentoId?: string; liberada?: boolean } = {},
) {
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
        id: o.pagamentoId ?? uuidv7(),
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
    ...(o.liberada
      ? {
          liberacoes: [
            {
              acao: 'limite_credito',
              item_venda_id: null,
              valor_pct: null,
              autorizado_por_id: operador,
              motivo: 'Cliente antigo da loja',
              ocorrido_em: agora(),
            },
          ],
        }
      : {}),
  };
}

async function vender(p: Ponto, valor: string, pessoaId: string, o: Parameters<typeof venda>[3] = {}) {
  const v = venda(p, valor, pessoaId, o);
  const [r] = await pushOk(p, [evento(p, 'venda.finalizada', v)]);
  expect(r, JSON.stringify(r)).toMatchObject({ status: 'aplicado' });
  return { id: v.vendas.id, numero: v.vendas.numero_exibicao, resultado: r!.resultado ?? {} };
}

async function novaPessoa(limite: string | null = '100.00'): Promise<string> {
  const [p] = await consultar<{ id: string }>(
    emp.nomeBanco,
    "insert into pessoas (nome, tipo, limite_compras) values ($1, 'PF', $2) returning id",
    [`Cliente ${uuidv7().slice(-6)}`, limite],
  );
  return p!.id;
}

interface AlertaLinha {
  id: string;
  severidade: string;
  titulo: string;
  mensagem: string;
  entidade: string;
  registro_id: string;
  resolvido_em: Date | null;
  resolucao: string | null;
  dados: {
    pessoa_id: string;
    limite: string;
    saldo_aberto: string;
    excedido: string;
    alguma_sem_liberacao: boolean;
    vendas: {
      venda_id: string;
      numero_exibicao: string;
      numero_caixa: number;
      terminal_id: string | null;
      liberada: boolean;
      com_reserva: boolean;
      valor: string;
    }[];
  };
}

const alertas = (pessoaId: string) =>
  consultar<AlertaLinha>(
    emp.nomeBanco,
    `select id, severidade, titulo, mensagem, entidade, registro_id, resolvido_em, resolucao, dados from alertas
      where tipo = 'LIMITE_CREDITO_EXCEDIDO' and registro_id = $1 order by criado_em`,
    [pessoaId],
  );

const idDe = async (q: string, params: unknown[] = []) =>
  ((await consultar<{ id: string }>(emp.nomeBanco, q, params))[0] as { id: string }).id;

beforeAll(async () => {
  amb = await criarAmbiente({ env: { DASHBOARD_CACHE_MS: '0' } });
  emp = await amb.criarEmpresa();
  await consultar(amb.bancoControle, 'update empresas set limite_terminais = 20 where codigo = $1', [
    emp.codigo,
  ]);
  contexto = amb.servicos.resolvedor.contexto((await amb.servicos.resolvedor.porCodigo(emp.codigo))!);
  loja = await criarLoja(emp.nomeBanco, 1, 'Loja 1 - Centro');
  loja2 = await criarLoja(emp.nomeBanco, 2, 'Loja 2 - Bairro');
  // O caixa 0 das vendas do ERP (o de sistema, como o da migração 0035).
  await consultar(emp.nomeBanco, 'insert into caixas (loja_id, numero, sistema) values ($1, 0, true)', [
    loja,
  ]);
  tokenAdmin = await amb.entrar(emp.codigo, 'admin', emp.senha);
  await criarUsuario(emp.nomeBanco, { login: 'vendedor_b24', perfil: 'vendedor', lojas: [loja] });
  tokenVendedor = await amb.entrar(emp.codigo, 'vendedor_b24', SENHA_TESTE);
  // O Financeiro só da loja 1: vê o a receber (`contas_receber.ver`) e as vendas da loja dele.
  await criarUsuario(emp.nomeBanco, { login: 'financeiro_b24', perfil: 'financeiro', lojas: [loja] });
  tokenFinanceiro = await amb.entrar(emp.codigo, 'financeiro_b24', SENHA_TESTE);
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
  boleto = await forma('Boleto');
  creditoFuncionario = await forma('Crédito Funcionário');
  receita = await idDe("select id from planos_contas where chave_sistema = 'vendas_erp'");
  const un = await idDe("select id from unidades_medida where sigla = 'UN' and excluido_em is null");
  const r = await amb
    .http()
    .post('/api/produtos')
    .set(bearer())
    .send({ nome: 'CERVEJA F4B24', unidadeId: un, precoVenda: '10', precoCusto: '4' });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  produto = r.body.id as string;
  // A integração do financeiro ligada (F4-B15b): a venda a prazo vira a conta da pessoa e refaz o crédito dela.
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
    [planoVendas, [dinheiro, caderneta, boleto, creditoFuncionario]],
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

describe('a reconciliação do caixa (F4-B24; SYNC 14.3)', () => {
  it('offline acima do limite: a venda é aplicada e abre o alerta `aviso` da pessoa, com a venda e o excedido', async () => {
    const p = await novoPonto();
    const pessoa = await novaPessoa('100.00');
    const v = await vender(p, '120.00', pessoa);
    expect(v.resultado.alertas).toContain('LIMITE_CREDITO_EXCEDIDO');
    const [a, ...outros] = await alertas(pessoa);
    expect(outros).toEqual([]);
    expect(a).toMatchObject({
      severidade: 'aviso',
      entidade: 'pessoas',
      registro_id: pessoa,
      resolvido_em: null,
      dados: {
        pessoa_id: pessoa,
        limite: '100.00',
        saldo_aberto: '120.00',
        excedido: '20.00',
        vendas: [
          {
            venda_id: v.id,
            numero_exibicao: v.numero,
            numero_caixa: p.numero,
            terminal_id: p.terminal,
            liberada: false,
            com_reserva: false,
            valor: '120.00',
          },
        ],
      },
    });
    expect(a!.dados.alguma_sem_liberacao).toBe(true);
    expect(a!.mensagem).toContain('sem a confirmação online');
    expect(a!.mensagem).toContain('R$ 20,00');
  });

  it('com a liberação `limite_credito` do supervisor: `info`; dentro do limite: nada', async () => {
    const p = await novoPonto();
    const liberada = await novaPessoa('100.00');
    await vender(p, '150.00', liberada, { liberada: true });
    const [a] = await alertas(liberada);
    expect(a).toMatchObject({
      severidade: 'info',
      dados: { excedido: '50.00', alguma_sem_liberacao: false, vendas: [{ liberada: true }] },
    });
    expect(a!.mensagem).toContain('com a liberação do supervisor');

    const dentro = await novaPessoa('100.00');
    const v = await vender(p, '100.00', dentro);
    expect(v.resultado.alertas ?? []).not.toContain('LIMITE_CREDITO_EXCEDIDO');
    expect(await alertas(dentro)).toEqual([]);
  });

  it('a segunda venda acima do limite entra no alerta aberto (sem alerta novo); uma sem liberação faz `aviso`', async () => {
    const p = await novoPonto();
    const pessoa = await novaPessoa('100.00');
    const primeira = await vender(p, '110.00', pessoa, { liberada: true });
    expect(primeira.resultado.alertas).toContain('LIMITE_CREDITO_EXCEDIDO');
    const segunda = await vender(p, '30.00', pessoa);
    expect(segunda.resultado.alertas ?? []).not.toContain('LIMITE_CREDITO_EXCEDIDO');
    const lista = await alertas(pessoa);
    expect(lista).toHaveLength(1);
    expect(lista[0]).toMatchObject({
      severidade: 'aviso',
      dados: {
        saldo_aberto: '140.00',
        excedido: '40.00',
        vendas: [
          { venda_id: primeira.id, liberada: true, valor: '110.00' },
          { venda_id: segunda.id, liberada: false, valor: '30.00' },
        ],
      },
    });
    expect(lista[0]!.mensagem).toContain('São 2 vendas acima do limite');
  });

  it('a venda com a reserva online consumida marca `com_reserva` (a corrida de dois caixas online)', async () => {
    const p = await novoPonto();
    const pessoa = await novaPessoa('100.00');
    // A reserva do caixa online (F4-B23) e o crédito que outro caixa offline já gastou antes de a venda chegar.
    const v = venda(p, '80.00', pessoa);
    const pagamento = (v.pagamentos_venda[0] as { id: string }).id;
    const reserva = await amb
      .http()
      .post(`/sync/consultas/pessoas/${pessoa}/credito/reservar`)
      .set(cabecalhos(p.token))
      .send({ venda_id: v.vendas.id, pagamento_venda_id: pagamento, valor: '80.00' });
    expect(reserva.status, JSON.stringify(reserva.body)).toBe(201);
    const outro = await novoPonto();
    await vender(outro, '50.00', pessoa);
    const [r] = await pushOk(p, [evento(p, 'venda.finalizada', v)]);
    expect(r, JSON.stringify(r)).toMatchObject({
      status: 'aplicado',
      resultado: { reservas_credito_consumidas: 1 },
    });
    const [a] = await alertas(pessoa);
    expect(a!.dados.vendas.map((x) => [x.valor, x.com_reserva])).toEqual([['80.00', true]]);
    expect(a!.dados.saldo_aberto).toBe('130.00');
  });

  it('o alerta fecha sozinho quando o saldo volta para dentro do limite (o recálculo e o cadastro)', async () => {
    const p = await novoPonto();
    const pessoa = await novaPessoa('100.00');
    await vender(p, '120.00', pessoa);
    // O recálculo com o saldo ainda acima: o alerta fica.
    await tx((t) => recalcularCreditoPessoa(t, pessoa));
    expect((await alertas(pessoa))[0]!.resolvido_em).toBeNull();
    // O limite aumentado e o recálculo: fecha com a resolução.
    await consultar(emp.nomeBanco, 'update pessoas set limite_compras = 200 where id = $1', [pessoa]);
    await tx((t) => recalcularCreditoPessoa(t, pessoa));
    const [fechado] = await alertas(pessoa);
    expect(fechado!.resolvido_em).not.toBeNull();
    expect(fechado!.resolucao).toBe('O saldo em aberto do cliente voltou para dentro do limite de crédito.');

    // O caminho do cadastro sem o crédito calculado: lê a projeção e o limite de agora.
    const outra = await novaPessoa('100.00');
    await vender(p, '130.00', outra);
    expect(await tx((t) => fecharAlertaLimiteCredito(t, outra))).toBe(false);
    // O PUT /pessoas que aumenta o limite (o `atualizarPessoa`) fecha o alerta na mesma transação.
    const det = await amb.http().get(`/api/pessoas/${outra}`).set(bearer());
    expect(det.status, JSON.stringify(det.body)).toBe(200);
    const {
      id: _i,
      codigo: _c,
      origem: _o,
      senhaDefinida: _s,
      criadoEm: _cr,
      atualizadoEm: _a,
      atualizadoPorNome: _ap,
      ...cadastro
    } = det.body as Record<string, unknown>;
    const put = await amb
      .http()
      .put(`/api/pessoas/${outra}`)
      .set(bearer())
      .send({ ...cadastro, categorias: ['cliente'], limiteCompras: '130.00' });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    expect((await alertas(outra))[0]!.resolvido_em).not.toBeNull();
    expect(await tx((t) => fecharAlertaLimiteCredito(t, outra))).toBe(false);
    // Fechado, a venda seguinte acima do limite abre outro alerta (o índice único é só dos abertos).
    await vender(p, '10.00', outra);
    const lista = await alertas(outra);
    expect(lista).toHaveLength(2);
    expect(lista[1]).toMatchObject({
      resolvido_em: null,
      dados: { saldo_aberto: '140.00', excedido: '10.00' },
    });
  });

  it('com o saldo ainda acima, o recálculo e o cadastro refazem o limite, o saldo e o excedido do alerta aberto', async () => {
    const p = await novoPonto();
    const pessoa = await novaPessoa('100.00');
    await vender(p, '150.00', pessoa);
    // O limite aumentado que ainda não cobre o saldo, pelo recálculo (o crédito calculado vem junto).
    await consultar(emp.nomeBanco, 'update pessoas set limite_compras = 120 where id = $1', [pessoa]);
    await tx((t) => recalcularCreditoPessoa(t, pessoa));
    const abertos = await alertas(pessoa);
    expect(abertos).toHaveLength(1);
    let a = abertos[0];
    expect(a).toMatchObject({
      resolvido_em: null,
      severidade: 'aviso',
      dados: { limite: '120.00', saldo_aberto: '150.00', excedido: '30.00', vendas: [{ valor: '150.00' }] },
    });
    expect(a!.mensagem).toContain('está acima do limite de crédito (R$ 120,00) em R$ 30,00');
    // O caminho do cadastro (sem o crédito calculado): lê a projeção e o limite de agora.
    await consultar(emp.nomeBanco, 'update pessoas set limite_compras = 140 where id = $1', [pessoa]);
    expect(await tx((t) => fecharAlertaLimiteCredito(t, pessoa))).toBe(false);
    [a] = await alertas(pessoa);
    expect(a).toMatchObject({
      resolvido_em: null,
      dados: { limite: '140.00', saldo_aberto: '150.00', excedido: '10.00' },
    });
    expect(a!.mensagem).toContain('R$ 10,00');
  });

  it('o `aviso` é cumulativo: não volta a `info` quando a venda sem liberação sai da lista das últimas', async () => {
    const p = await novoPonto();
    const pessoa = await novaPessoa('100.00');
    await vender(p, '120.00', pessoa);
    // A lista girou (as 20 vendas seguintes, `VENDAS_NO_ALERTA_LIMITE`): a venda sem liberação já não está nela.
    await consultar(
      emp.nomeBanco,
      `update alertas set dados = jsonb_set(dados, '{vendas}', '[]'::jsonb)
        where tipo = 'LIMITE_CREDITO_EXCEDIDO' and registro_id = $1`,
      [pessoa],
    );
    const liberada = await vender(p, '10.00', pessoa, { liberada: true });
    const [a] = await alertas(pessoa);
    expect(a).toMatchObject({
      severidade: 'aviso',
      dados: { alguma_sem_liberacao: true, vendas: [{ venda_id: liberada.id, liberada: true }] },
    });
  });

  it('o detalhe da venda e o resumo financeiro da pessoa mostram o alerta, com a pessoa e as vendas', async () => {
    const p = await novoPonto();
    const pessoa = await novaPessoa('100.00');
    const v = await vender(p, '120.00', pessoa);
    const det = await amb.http().get(`/api/vendas/${v.id}`).set(bearer());
    expect(det.status, JSON.stringify(det.body)).toBe(200);
    const alerta = (det.body.alertas as { tipo: string }[]).find((a) => a.tipo === 'LIMITE_CREDITO_EXCEDIDO');
    expect(alerta).toMatchObject({
      severidade: 'aviso',
      resolvidoEm: null,
      pessoa: { id: pessoa },
      vendas: [{ id: v.id, numeroExibicao: v.numero }],
    });
    const resumo = await amb.http().get(`/api/pessoas/${pessoa}/resumo-financeiro`).set(bearer());
    expect(resumo.status, JSON.stringify(resumo.body)).toBe(200);
    expect(resumo.body.credito).toMatchObject({
      emAberto: '120.00',
      alertaLimite: { tipo: 'LIMITE_CREDITO_EXCEDIDO', vendas: [{ id: v.id }] },
    });
  });

  it('o detalhe da venda só com `contas_receber.ver`; a sessão restrita não vê as vendas nem a loja das outras lojas', async () => {
    const p = await novoPonto();
    const pessoa = await novaPessoa('100.00');
    const v = await vender(p, '120.00', pessoa);
    // Uma venda do mesmo cliente na loja 2 entrou antes no alerta, que é da loja dela.
    const daLoja2 = uuidv7();
    await consultar(
      emp.nomeBanco,
      `update alertas
          set loja_id = $2::uuid,
              dados = jsonb_set(dados, '{vendas}',
                jsonb_build_array(jsonb_build_object('venda_id', $3::text, 'numero_exibicao', 'L02-C01-000009',
                                                     'loja_id', $2::text, 'liberada', true))
                || (dados -> 'vendas'))
        where tipo = 'LIMITE_CREDITO_EXCEDIDO' and registro_id = $1`,
      [pessoa, loja2, daLoja2],
    );
    const limiteDo = async (tk: string) => {
      const r = await amb.http().get(`/api/vendas/${v.id}`).set(bearer(tk));
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      return (r.body.alertas as { tipo: string }[]).find((a) => a.tipo === 'LIMITE_CREDITO_EXCEDIDO');
    };
    // O vendedor (sem `contas_receber.ver`): o alerta, com o saldo do cliente, não aparece.
    expect(await limiteDo(tokenVendedor)).toBeUndefined();
    // O Financeiro da loja 1: só a venda da loja dele, sem o nome da loja 2.
    expect(await limiteDo(tokenFinanceiro)).toMatchObject({
      lojaNome: null,
      pessoa: { id: pessoa },
      vendas: [{ id: v.id }],
    });
    const resumo = await amb
      .http()
      .get(`/api/pessoas/${pessoa}/resumo-financeiro`)
      .set(bearer(tokenFinanceiro));
    expect(resumo.status, JSON.stringify(resumo.body)).toBe(200);
    expect(resumo.body.credito.alertaLimite).toMatchObject({ lojaNome: null, vendas: [{ id: v.id }] });
    expect(resumo.body.credito.alertaLimite.vendas).toHaveLength(1);
    // O Master (todas as lojas): as duas vendas e a loja do alerta.
    expect(await limiteDo(tokenAdmin)).toMatchObject({
      lojaNome: 'Loja 2 - Bairro',
      vendas: [{ id: daLoja2, numeroExibicao: 'L02-C01-000009' }, { id: v.id }],
    });
  });

  it('o Dashboard lista os clientes acima do limite com `contas_receber.ver`, o `aviso` primeiro', async () => {
    const p = await novoPonto();
    const pessoa = await novaPessoa('100.00');
    // O maior excedido do arquivo: entre os 10 primeiros do painel, qualquer que seja a ordem dos testes.
    await vender(p, '9000.00', pessoa);
    const dash = async (tk: string) => {
      const r = await amb.http().get('/api/dashboard').set(bearer(tk));
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      return r.body.clientesAcimaDoLimite as {
        total: number;
        recentes: { pessoaId: string; severidade: string }[];
      } | null;
    };
    const painel = await dash(tokenAdmin);
    expect(painel!.recentes[0]).toMatchObject({
      pessoaId: pessoa,
      severidade: 'aviso',
      limite: '100.00',
      saldoAberto: '9000.00',
      excedido: '8900.00',
    });
    const severidades = painel!.recentes.map((c) => c.severidade);
    expect(severidades).toEqual([...severidades].sort((a, b) => (a === b ? 0 : a === 'aviso' ? -1 : 1)));
    expect(painel!.total).toBeGreaterThanOrEqual(painel!.recentes.length);
    // Sem `contas_receber.ver` (o vendedor), o painel não vem.
    expect(await dash(tokenVendedor)).toBeNull();
    // O alerta fechado sai do painel.
    await consultar(emp.nomeBanco, 'update pessoas set limite_compras = 10000 where id = $1', [pessoa]);
    await tx((t) => recalcularCreditoPessoa(t, pessoa));
    expect((await dash(tokenAdmin))!.recentes.map((c) => c.pessoaId)).not.toContain(pessoa);
  });
});

describe('o limite na venda do ERP (F4-B24; F4-Q11 = D304)', () => {
  async function rascunho(tk: string) {
    const r = await amb.http().post('/api/vendas').set(bearer(tk)).send({ lojaId: loja });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    return r.body as { id: string; versao: number; numeroExibicao: string };
  }
  const corpo = (pessoa: string, valor: string, forma = caderneta) => ({
    clienteId: pessoa,
    itens: [{ produtoId: produto, quantidade: String(Number(valor) / 10) }],
    pagamentos: [{ formaPagamentoId: forma, valor }],
  });
  const previa = async (tk: string, pessoa: string, valor: string, forma = caderneta) => {
    const r = await amb
      .http()
      .post('/api/vendas/previa')
      .set(bearer(tk))
      .send({ lojaId: loja, ...corpo(pessoa, valor, forma) });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    return r.body as { credito: Record<string, unknown> | null; avisos: { mensagem: string }[] };
  };

  it('acima do disponível (o saldo do caixa conta): 422; o vendedor sem a permissão não passa; o Master confirma', async () => {
    const p = await novoPonto();
    const pessoa = await novaPessoa('100.00');
    await vender(p, '80.00', pessoa);

    // A prévia mostra o disponível e o aviso do que o Finalizar vai fazer.
    const previa = await amb
      .http()
      .post('/api/vendas/previa')
      .set(bearer())
      .send({ lojaId: loja, ...corpo(pessoa, '30.00') });
    expect(previa.status, JSON.stringify(previa.body)).toBe(200);
    expect(previa.body.credito).toMatchObject({
      limite: '100.00',
      saldoAberto: '80.00',
      disponivel: '20.00',
      aPrazo: '30.00',
      motivo: 'limite',
    });
    expect(previa.body.avisos[0].mensagem).toContain('Vender assim mesmo');

    // O vendedor: recusado, e a confirmação não vale sem `pessoas.editar_credito`.
    const doVendedor = await rascunho(tokenVendedor);
    for (const confirmarLimite of [false, true]) {
      const r = await amb
        .http()
        .post(`/api/vendas/${doVendedor.id}/finalizar`)
        .set(bearer(tokenVendedor))
        .send({ versao: doVendedor.versao, ...corpo(pessoa, '30.00'), confirmarLimite });
      expect(r.status, JSON.stringify(r.body)).toBe(422);
      // Sem `contas_receber.ver` (D306): o disponível e o que a venda põe, sem o saldo em aberto, o reservado e o atraso.
      expect(r.body.detalhes).toMatchObject({
        codigo: 'limite_credito_excedido',
        podeLiberar: false,
        credito: { disponivel: '20.00', saldoAberto: null, reservado: null, atraso: null, aPrazo: '30.00' },
      });
      expect(r.body.mensagem).not.toContain('em aberto');
      // A recusa voltou a transação inteira: a versão do rascunho é a mesma para a próxima tentativa.
    }
    const [aindaRascunho] = await consultar<{ status: string }>(
      emp.nomeBanco,
      'select status from vendas where id = $1',
      [doVendedor.id],
    );
    expect(aindaRascunho!.status).toBe('rascunho');

    // O Master: sem a confirmação, 422 com `podeLiberar`; com ela, finaliza, audita e abre o alerta `info`.
    const v = await rascunho(tokenAdmin);
    const sem = await amb
      .http()
      .post(`/api/vendas/${v.id}/finalizar`)
      .set(bearer())
      .send({ versao: v.versao, ...corpo(pessoa, '30.00') });
    expect(sem.status).toBe(422);
    expect(sem.body.detalhes).toMatchObject({ codigo: 'limite_credito_excedido', podeLiberar: true });
    const com = await amb
      .http()
      .post(`/api/vendas/${v.id}/finalizar`)
      .set(bearer())
      .send({ versao: v.versao, ...corpo(pessoa, '30.00'), confirmarLimite: true });
    expect(com.status, JSON.stringify(com.body)).toBe(200);
    expect(com.body).toMatchObject({
      status: 'finalizada',
      avisos: [{ codigo: 'limite_credito', mensagem: expect.stringContaining('com a sua confirmação') }],
    });
    const [lib] = await consultar<{ depois: Record<string, unknown> }>(
      emp.nomeBanco,
      "select depois from auditoria where entidade = 'vendas' and acao = 'liberacao' and registro_id = $1",
      [v.id],
    );
    expect(lib!.depois).toMatchObject({
      acao: 'limite_credito',
      motivo: 'limite',
      disponivel: '20.00',
      a_prazo: '30.00',
      alerta: true,
    });
    const [a] = await alertas(pessoa);
    expect(a).toMatchObject({
      severidade: 'info',
      dados: {
        saldo_aberto: '110.00',
        excedido: '10.00',
        vendas: [{ venda_id: v.id, numero_caixa: 0, terminal_id: null, liberada: true }],
      },
    });
    expect(a!.mensagem).toContain('do ERP');
  });

  it('sem `contas_receber.ver`, a prévia não traz o saldo em aberto do cliente (D306)', async () => {
    const p = await novoPonto();
    const pessoa = await novaPessoa('100.00');
    await vender(p, '80.00', pessoa);
    const doVendedor = await previa(tokenVendedor, pessoa, '30.00');
    expect(doVendedor.credito).toMatchObject({
      limite: '100.00',
      disponivel: '20.00',
      saldoAberto: null,
      reservado: null,
      atraso: null,
      motivo: 'limite',
    });
    expect(doVendedor.avisos[0]!.mensagem).not.toContain('em aberto');
    expect((await previa(tokenAdmin, pessoa, '30.00')).avisos[0]!.mensagem).toContain('em aberto R$ 80,00');
  });

  it('o boleto e o crédito de funcionário contam no limite como a caderneta (o `valorDeCredito`)', async () => {
    const pessoa = await novaPessoa('100.00');
    for (const [forma, valor] of [
      [boleto, '150.00'],
      [creditoFuncionario, '120.00'],
    ] as const) {
      expect((await previa(tokenAdmin, pessoa, valor, forma)).credito).toMatchObject({
        aPrazo: valor,
        disponivel: '100.00',
        motivo: 'limite',
      });
      const v = await rascunho(tokenVendedor);
      const r = await amb
        .http()
        .post(`/api/vendas/${v.id}/finalizar`)
        .set(bearer(tokenVendedor))
        .send({ versao: v.versao, ...corpo(pessoa, valor, forma), confirmarLimite: true });
      expect(r.status, JSON.stringify(r.body)).toBe(422);
      expect(r.body.detalhes).toMatchObject({
        codigo: 'limite_credito_excedido',
        podeLiberar: false,
        credito: { aPrazo: valor, motivo: 'limite' },
      });
    }
    // Dentro do disponível, o boleto passa.
    const v = await rascunho(tokenVendedor);
    const ok = await amb
      .http()
      .post(`/api/vendas/${v.id}/finalizar`)
      .set(bearer(tokenVendedor))
      .send({ versao: v.versao, ...corpo(pessoa, '50.00', boleto) });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
  });

  it('a parcela vencida além de `financeiro.dias_bloqueio_atraso` recusa (`atraso`) mesmo dentro do limite', async () => {
    const pessoa = await novaPessoa('1000.00');
    const conta = await amb
      .http()
      .post('/api/contas-receber')
      .set(bearer())
      .send({
        descricao: 'Caderneta antiga',
        planoContasId: receita,
        dataLancamento: dia(-60),
        competencia: `${hoje.slice(0, 7)}-01`,
        pessoaId: pessoa,
        lojaId: loja,
        formaPagamentoId: caderneta,
        parcelas: [{ vencimento: dia(-40), valor: '10,00' }],
      });
    expect(conta.status, JSON.stringify(conta.body)).toBe(201);
    // 40 dias de atraso passam dos 30 do padrão: a prévia de quem vê o a receber cita os dias.
    const doAdmin = await previa(tokenAdmin, pessoa, '20.00');
    expect(doAdmin.credito).toMatchObject({ motivo: 'atraso', atraso: 40, diasBloqueioAtraso: 30 });
    expect(doAdmin.avisos[0]!.mensagem).toContain('vencida há 40 dia(s), mais que os 30');
    // O vendedor: o 422 `atraso`, sem os dias.
    const v = await rascunho(tokenVendedor);
    const r = await amb
      .http()
      .post(`/api/vendas/${v.id}/finalizar`)
      .set(bearer(tokenVendedor))
      .send({ versao: v.versao, ...corpo(pessoa, '20.00') });
    expect(r.status, JSON.stringify(r.body)).toBe(422);
    expect(r.body.detalhes).toMatchObject({
      codigo: 'limite_credito_excedido',
      credito: { motivo: 'atraso', atraso: null, diasBloqueioAtraso: 30 },
    });
    expect(r.body.mensagem).toContain('vencida há mais que os 30 dia(s)');
    expect(r.body.mensagem).not.toContain('40');
  });

  it('dentro do disponível finaliza sem aviso e sem alerta; o cliente bloqueado no cadastro recusa', async () => {
    const pessoa = await novaPessoa('100.00');
    const v = await rascunho(tokenVendedor);
    const ok = await amb
      .http()
      .post(`/api/vendas/${v.id}/finalizar`)
      .set(bearer(tokenVendedor))
      .send({ versao: v.versao, ...corpo(pessoa, '100.00') });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.avisos).toEqual([]);
    expect(await alertas(pessoa)).toEqual([]);

    await consultar(emp.nomeBanco, 'update pessoas set bloqueada_credito = true where id = $1', [pessoa]);
    const b = await rascunho(tokenVendedor);
    const bloqueada = await amb
      .http()
      .post(`/api/vendas/${b.id}/finalizar`)
      .set(bearer(tokenVendedor))
      .send({ versao: b.versao, ...corpo(pessoa, '10.00') });
    expect(bloqueada.status).toBe(422);
    expect(bloqueada.body.detalhes).toMatchObject({
      codigo: 'limite_credito_excedido',
      credito: { motivo: 'manual' },
    });
    // A venda em dinheiro do mesmo cliente bloqueado passa (o limite é só das formas de crédito).
    const d = await rascunho(tokenVendedor);
    const emDinheiro = await amb
      .http()
      .post(`/api/vendas/${d.id}/finalizar`)
      .set(bearer(tokenVendedor))
      .send({
        versao: d.versao,
        clienteId: pessoa,
        itens: [{ produtoId: produto, quantidade: '1' }],
        pagamentos: [{ formaPagamentoId: dinheiro, valor: '10.00' }],
      });
    expect(emDinheiro.status, JSON.stringify(emDinheiro.body)).toBe(200);
  });
});
