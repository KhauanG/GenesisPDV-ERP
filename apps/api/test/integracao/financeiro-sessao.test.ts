/**
 * O financeiro do caixa gravado (Fase 4, F4-B16; ERP 14.10; SYNC 10.1, 10.3; README da API › decisão 324), pelo push
 * real: com `financeiro.integracao_ligada` e a consolidação `por_sessao` (o padrão), o fechamento gera uma conta a
 * receber quitada por forma (o dinheiro e o PIX), o cartão continua por venda; a venda cancelada conta (o estorno é do
 * F4-B17); a venda que chega depois do fechamento gera a complementar e o fechamento reenviado não duplica; o fechamento
 * forçado (a substituição do terminal) consolida e o fechamento tardio só completa; a abertura lança só o que passa do
 * que o turno anterior deixou (o zera caixa, a troca de turno); a sangria, a sangria de fechamento e o reforço viram
 * transferências com a conta de destino da loja, e sem ela nada; o movimento cancelado estorna a transferência; a loja
 * sem a "Caixa – loja" fica com o `FINANCEIRO_PENDENTE` da sessão (o link do Dashboard à conferência), que a venda
 * atrasada fecha; o troco dado por outra forma sai da "Caixa – loja"; `por_venda` × `por_sessao` dão os mesmos totais
 * por conta corrente; dois caixas fechando ao mesmo tempo. Os testes dependem da ordem do arquivo (a chave ligada).
 */
import { createHash, generateKeyPairSync, type KeyObject } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
  ALERTA_FINANCEIRO_PENDENTE,
  CONTRATOS_EVENTOS,
  jcs,
  respostaPushSchema,
  type Ativar,
} from '@genesis/shared';
import { uuidv7 } from 'uuidv7';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  aplicarFinanceiroDaSessao,
  aplicarFinanceiroDoMovimento,
} from '../../src/financeiro/integracao/aplicar-caixa.js';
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
const DIA = '2026-12-27';

let amb: Ambiente;
let emp: EmpresaTeste;
let contexto: ContextoEmpresa;
let loja: string;
let loja2: string;
let tokenAdmin: string;
let operador: string;
let dinheiro: string;
let pix: string;
let debito: string;
let va: string;
let planoVendas: string;
let banco: string;
let adquirente: string;
let caixaLoja: string;
let cofre: string;
let cofre2: string;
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
  loja: string;
  caixa: string;
  numero: number;
  terminal: string;
  token: string;
  seq: number;
  venda: number;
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

async function push(p: Ponto, eventos: unknown[]): Promise<Resultado[]> {
  const r = await amb
    .http()
    .post('/sync/push')
    .set(cabecalhos(p.token))
    .send({ lote_id: uuidv7(), terminal_id: p.terminal, enviado_em: agora(), eventos });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  respostaPushSchema.parse(r.body);
  return r.body.resultados as Resultado[];
}

async function pushOk(p: Ponto, eventos: unknown[]): Promise<Resultado[]> {
  const r = await push(p, eventos);
  expect(
    r.map((x) => x.status),
    JSON.stringify(r),
  ).toEqual(eventos.map(() => 'aplicado'));
  return r;
}

async function ativar(lojaId: string, caixa: string, extra: Payload = {}) {
  const g = await amb
    .http()
    .post('/api/terminais/ativacoes')
    .set(bearer())
    .send({ lojaId, caixaId: caixa, descricao: 'PC do balcão', validadeHoras: 24, ...extra });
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
  return { loja: lojaId, caixa, numero, ...(await ativar(lojaId, caixa)), seq: 0, venda: 0 };
}

const movimento = (p: Ponto, sessao: string, tipo: string, valor: string, extra: Payload = {}) => ({
  id: uuidv7(),
  sessao_caixa_id: sessao,
  ...linhaDoPonto(p),
  tipo,
  forma_pagamento_id: null,
  valor,
  operador_id: operador,
  quem_retira_usuario_id: null,
  quem_retira_nome: null,
  observacao: null,
  inf_adicionais: null,
  ocorrido_em: agora(),
  autorizado_por_id: null,
  troca_id: null,
  cancelado: false,
  ...extra,
});

function abertura(p: Ponto, fundo: string, extra: Payload = {}) {
  const id = uuidv7();
  return {
    sessoes_caixa: {
      id,
      ...linhaDoPonto(p),
      operador_id: operador,
      status: 'aberta',
      dia_operacional: DIA,
      aberta_em: horasAtras(4),
      abertura_automatica: false,
      fundo_troco: fundo,
      sessao_anterior_id: null,
      valor_recebido_anterior: null,
      diferenca_recebimento: null,
      fechada_em: null,
      ...extra,
    },
    movimentos_caixa: fundo === '0.00' ? [] : [movimento(p, id, 'abertura', fundo)],
    contagem_cedulas: null,
  };
}

const idSessao = (a: { sessoes_caixa: { id: string } }) => a.sessoes_caixa.id;

/** O fechamento zera o caixa (`valor_caixa` = 0, a `sangria_fechamento` leva tudo); a troca de turno deixa o fundo. */
function fechamento(
  p: Ponto,
  sessao: string,
  opcoes: { tipo?: 'fechamento' | 'troca_turno'; sangria?: string; valorCaixa?: string } = {},
) {
  const tipo = opcoes.tipo ?? 'fechamento';
  const id = uuidv7();
  const sangria = opcoes.sangria ?? '0.00';
  const zera = tipo === 'fechamento';
  return {
    sessoes_caixa: { id: sessao, status: 'fechada', fechada_em: agora() },
    fechamentos_caixa: {
      id,
      sessao_caixa_id: sessao,
      ...linhaDoPonto(p),
      tipo,
      zera_caixa: zera,
      usuario_anterior_id: operador,
      usuario_subsequente_id: null,
      valor_caixa: opcoes.valorCaixa ?? (zera ? '0.00' : '150.00'),
      total_calculado: '0.00',
      total_digitado: '0.00',
      justificativa: null,
      recontagem: false,
      fechamento_cego: true,
      ocorrido_em: agora(),
      dia_operacional: DIA,
      resumo: { qtd_vendas: 0, total_vendas: '0.00', ultima_sequencia_evento: Math.max(1, p.seq) },
    },
    fechamentos_caixa_formas: [],
    movimentos_caixa:
      zera && sangria !== '0.00'
        ? [movimento(p, sessao, 'sangria_fechamento', sangria, { quem_retira_nome: 'MARIA' })]
        : [],
  };
}

const sangriaOuReforco = (m: ReturnType<typeof movimento>) => ({
  movimentos_caixa: m,
  dinheiro_estimado_antes: '1000.00',
  contagem_cedulas: null,
});

const cancelarMovimento = (id: string) => ({
  movimentos_caixa: {
    id,
    cancelado: true,
    cancelado_em: agora(),
    cancelado_por_id: operador,
    autorizado_cancelamento_por_id: operador,
    motivo_cancelamento: 'Valor digitado errado',
  },
});

interface PagamentoTeste {
  forma: string;
  tipo: string;
  valor: string;
  extra?: Payload;
}

/** Venda finalizada de um item (a quantidade × R$ 10,00 = a soma dos pagamentos), na sessão dada. */
function venda(p: Ponto, sessao: string, pagamentos: PagamentoTeste[]) {
  const id = uuidv7();
  const numero = ++p.venda;
  const finalizada = horasAtras(1);
  const total = pagamentos.reduce((s, pg) => s + Math.round(Number(pg.valor) * 100), 0);
  return {
    vendas: {
      id,
      numero,
      numero_exibicao: `L01-C${String(p.numero).padStart(2, '0')}-${String(numero).padStart(6, '0')}`,
      ...linhaDoPonto(p),
      sessao_caixa_id: sessao,
      tipo: 'pdv',
      status: 'finalizada',
      dia_operacional: DIA,
      operador_id: operador,
      cliente_id: null,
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
        produto_id: produto,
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
      id: uuidv7(),
      venda_id: id,
      sequencia: n + 1,
      forma_pagamento_id: pg.forma,
      descricao_forma: pg.tipo,
      meio_pagamento_fiscal: '99',
      tipo_forma: pg.tipo,
      valor: pg.valor,
      lanca_quitada: pg.tipo === 'dinheiro' || pg.tipo === 'pix',
      ...pg.extra,
    })),
    parcelas_venda: [],
  };
}

type Venda = ReturnType<typeof venda>;

const emDinheiro = (valor: string): PagamentoTeste => ({ forma: dinheiro, tipo: 'dinheiro', valor });
const emPix = (valor: string): PagamentoTeste => ({ forma: pix, tipo: 'pix', valor });
const noDebito = (valor: string): PagamentoTeste => ({
  forma: debito,
  tipo: 'cartao_debito',
  valor,
  extra: { nsu: '654321', bandeira_nome: 'VISA' },
});

/** `venda.cancelada` forma A sem dinheiro saindo da gaveta (a devolução do PIX pendente, o dinheiro não devolvido). */
function cancelamento(sessao: string, v: Venda) {
  return {
    vendas: {
      id: v.vendas.id,
      status: 'cancelada',
      cancelada_em: agora(),
      cancelada_por_id: operador,
      cancelamento_autorizado_por_id: operador,
      motivo_cancelamento: 'Cliente desistiu da compra',
      cancelamento_origem: 'pdv',
    },
    sessao_caixa_cancelamento_id: sessao,
    pagamentos_venda: v.pagamentos_venda.map((pg) => ({
      id: pg.id,
      status: 'estornado',
      estorno: pg.tipo_forma === 'pix' ? 'pix_devolucao_pendente' : 'dinheiro_nao_devolvido',
    })),
    movimentos_caixa: [],
    transacoes_tef: [],
  };
}

interface ContaDaSessaoGravada {
  tipo: string;
  origem_item: string;
  conta_corrente_prevista_id: string;
  plano_contas_id: string;
  valor_total: string;
  documento: string | null;
  situacao: string;
}

const contasDaSessao = (sessao: string) =>
  consultar<ContaDaSessaoGravada>(
    emp.nomeBanco,
    `select c.tipo, c.origem_item, c.conta_corrente_prevista_id, c.plano_contas_id, c.valor_total::text,
            c.documento, p.situacao
       from contas_financeiras c join parcelas_financeiras p on p.conta_id = c.id and p.excluido_em is null
      where c.origem = 'sessao_caixa' and c.origem_id = $1 and c.excluido_em is null
      order by c.codigo`,
    [sessao],
  );

const movimentosDe = (origemId: string) =>
  consultar<{ conta_corrente_id: string; natureza: string; valor: string; origem: string }>(
    emp.nomeBanco,
    `select conta_corrente_id, natureza, valor::text, origem from movimentos_conta_corrente
      where origem_id = $1 order by origem, natureza`,
    [origemId],
  );

const ladoDaGaveta = async (movimentoCaixaId: string) =>
  (
    await consultar<{ movimento_conta_corrente_id: string | null }>(
      emp.nomeBanco,
      'select movimento_conta_corrente_id from movimentos_caixa where id = $1',
      [movimentoCaixaId],
    )
  )[0]!.movimento_conta_corrente_id;

const alertaDaSessao = async (chave: string) =>
  (
    await consultar<{
      entidade: string;
      registro_id: string;
      severidade: string;
      resolvido_em: Date | null;
      dados: Payload;
    }>(
      emp.nomeBanco,
      `select entidade, registro_id, severidade, resolvido_em, dados from alertas
        where tipo = $1 and chave_deduplicacao = $2 and excluido_em is null`,
      [ALERTA_FINANCEIRO_PENDENTE, chave],
    )
  )[0];

/** O caminho do fechamento forçado e do retroativo: a mesma função, numa transação da empresa com a 7300001. */
const naEmpresa = <T>(fn: (tx: DbEmpresa) => Promise<T>) =>
  amb.servicos.tenancy.executarNaEmpresa(contexto, () =>
    amb.servicos.tenancy.cx().transacao((tx: DbEmpresa) => fn(tx), { travaVersao: true }),
  );

const idDe = async (texto: string, params: unknown[] = []) =>
  ((await consultar<{ id: string }>(emp.nomeBanco, texto, params))[0] as { id: string }).id;

const destinoDaSangria = async (lojaId: string, conta: string | null) => {
  await consultar(
    emp.nomeBanco,
    "delete from configuracoes where chave = 'financeiro.conta_destino_sangria' and loja_id = $1",
    [lojaId],
  );
  if (conta)
    await consultar(
      emp.nomeBanco,
      "insert into configuracoes (escopo, loja_id, chave, valor) values ('loja', $1, 'financeiro.conta_destino_sangria', to_jsonb($2::text))",
      [lojaId, conta],
    );
};

let perfis = 0;
/** Um usuário com só estas permissões (um perfil novo), nas duas lojas. */
async function usuarioCom(permissoes: string[]): Promise<string> {
  const n = ++perfis;
  const chave = `teste_fin_sessao_${n}`;
  const perfil = await idDe(
    'insert into perfis (nome, descricao, chave_sistema) values ($1, $2, $3) returning id',
    [`Perfil financeiro da sessão ${n}`, 'teste', chave],
  );
  for (const permissao of permissoes)
    await consultar(emp.nomeBanco, 'insert into perfis_permissoes (perfil_id, permissao) values ($1, $2)', [
      perfil,
      permissao,
    ]);
  const login = `usufinsessao${n}`;
  await criarUsuario(emp.nomeBanco, { login, perfil: chave, lojas: [loja, loja2] });
  return amb.entrar(emp.codigo, login, SENHA_TESTE);
}

beforeAll(async () => {
  amb = await criarAmbiente({ env: { DASHBOARD_CACHE_MS: '0' } });
  emp = await amb.criarEmpresa();
  await consultar(amb.bancoControle, 'update empresas set limite_terminais = 60 where codigo = $1', [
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
  pix = await forma('PIX');
  debito = await forma('Cartão de Débito');
  va = await forma('Vale Alimentação');
  await consultar(emp.nomeBanco, 'update formas_pagamento set ativa = true where id = $1', [va]);
  planoVendas = await idDe("select id from planos_contas where chave_sistema = 'vendas_pdv'");
  const conta = (descricao: string, tipo: string, lojaId: string | null = null) =>
    idDe(
      `insert into contas_correntes (descricao, tipo, loja_id, banco_codigo, data_saldo)
         values ($1, $2, $3, $4, '2020-01-01') returning id`,
      [descricao, tipo, lojaId, tipo === 'caixa' ? null : '001'],
    );
  banco = await conta('Banco do PIX', 'conta_corrente');
  adquirente = await conta('Adquirente do cartão', 'adquirente');
  cofre = await conta('Cofre da Loja 1', 'caixa', loja);
  cofre2 = await conta('Cofre da Loja 2', 'caixa', loja2);
  // A loja de teste entra direto no banco, sem a "Caixa – loja" (a pós-migração a cria, F4-B5); a loja 2 fica sem.
  caixaLoja = await idDe(
    `insert into contas_correntes (descricao, tipo, loja_id, data_saldo, chave_sistema)
       values ('Caixa – Loja 1', 'caixa', $1::uuid, '2020-01-01', 'caixa_loja:' || $1::text) returning id`,
    [loja],
  );
  await consultar(
    emp.nomeBanco,
    'update formas_pagamento set plano_contas_id = $1 where id = any($2::uuid[])',
    [planoVendas, [dinheiro, pix, debito, va]],
  );
  await consultar(emp.nomeBanco, 'update formas_pagamento set conta_corrente_id = $1 where id = $2', [
    banco,
    pix,
  ]);
  await consultar(
    emp.nomeBanco,
    'update formas_pagamento set conta_corrente_id = $1 where id = any($2::uuid[])',
    [adquirente, [debito, va]],
  );
  await consultar(
    emp.nomeBanco,
    'insert into caixas (loja_id, numero, sistema) values ($1, 0, true), ($2, 0, true)',
    [loja, loja2],
  );
  const un = await idDe("select id from unidades_medida where sigla = 'UN' and excluido_em is null");
  const r = await amb
    .http()
    .post('/api/produtos')
    .set(bearer())
    .send({ nome: 'CERVEJA F4B16', unidadeId: un, precoVenda: '10', precoCusto: '4' });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  produto = r.body.id as string;
  const liga = await amb
    .http()
    .put('/api/configuracoes')
    .set(bearer())
    .send({ lojaId: null, valores: { 'financeiro.integracao_ligada': true } });
  expect(liga.status, JSON.stringify(liga.body)).toBe(200);
  await destinoDaSangria(loja, cofre);
  await destinoDaSangria(loja2, cofre2);
}, 120_000);

afterAll(async () => {
  await amb?.fechar();
});

describe('a sessão de caixa (por_sessao, o padrão)', () => {
  it('dinheiro, PIX e cartão: a abertura, a sangria e o fechamento; uma conta por forma quitada; o reenvio não duplica', async () => {
    const p = await novoPonto();
    const a = abertura(p, '100.00');
    const s = idSessao(a);
    const v1 = venda(p, s, [emDinheiro('30.00')]);
    const v2 = venda(p, s, [emDinheiro('12.00'), emPix('20.00')]);
    const v3 = venda(p, s, [noDebito('55.00')]);
    const sangria = movimento(p, s, 'sangria', '50.00', { quem_retira_nome: 'CARLOS' });
    const r = await pushOk(p, [
      evento(p, 'caixa.aberto', a),
      evento(p, 'venda.finalizada', v1),
      evento(p, 'venda.finalizada', v2),
      evento(p, 'venda.finalizada', v3),
      evento(p, 'caixa.sangria', sangriaOuReforco(sangria)),
    ]);
    // A abertura: o fundo veio do cofre (nenhum turno anterior deixou dinheiro na gaveta).
    const mAbertura = a.movimentos_caixa[0]!.id;
    expect(r[0]!.resultado).toMatchObject({
      financeiro: { movimentos: [{ movimento_caixa_id: mAbertura }] },
    });
    expect(await movimentosDe(mAbertura)).toEqual([
      { conta_corrente_id: caixaLoja, natureza: 'entrada', valor: '100.00', origem: 'abertura' },
      { conta_corrente_id: cofre, natureza: 'saida', valor: '100.00', origem: 'abertura' },
    ]);
    // O dinheiro e o PIX não geram conta por venda; o débito, sim.
    expect(r[1]!.resultado).toMatchObject({ financeiro: { contas: [] } });
    expect(r[3]!.resultado).toMatchObject({ financeiro: { criadas: 1 } });
    expect(await movimentosDe(sangria.id)).toEqual([
      { conta_corrente_id: cofre, natureza: 'entrada', valor: '50.00', origem: 'sangria' },
      { conta_corrente_id: caixaLoja, natureza: 'saida', valor: '50.00', origem: 'sangria' },
    ]);
    const lado = await ladoDaGaveta(sangria.id);
    expect(lado).not.toBeNull();
    expect(
      (
        await consultar(
          emp.nomeBanco,
          'select conta_corrente_id from movimentos_conta_corrente where id = $1',
          [lado],
        )
      )[0],
    ).toEqual({ conta_corrente_id: caixaLoja });
    // Com a sessão aberta, nada da sessão ainda.
    expect(await contasDaSessao(s)).toEqual([]);

    const f = fechamento(p, s, { sangria: '92.00' });
    const evF = evento(p, 'caixa.fechado', f);
    const [rf] = await pushOk(p, [evF]);
    expect(rf!.resultado).toMatchObject({ financeiro: { sessao: { contas: expect.any(Array) } } });
    const contas = await contasDaSessao(s);
    expect(contas).toEqual([
      expect.objectContaining({
        tipo: 'receber',
        origem_item: `${dinheiro}:1`,
        conta_corrente_prevista_id: caixaLoja,
        plano_contas_id: planoVendas,
        valor_total: '42.00',
        documento: `L01-C${String(p.numero).padStart(2, '0')} ${DIA}`,
        situacao: 'quitada',
      }),
      expect.objectContaining({
        tipo: 'receber',
        origem_item: `${pix}:1`,
        conta_corrente_prevista_id: banco,
        valor_total: '20.00',
        situacao: 'quitada',
      }),
    ]);
    const mFechamento = f.movimentos_caixa[0]!.id;
    expect(await movimentosDe(mFechamento)).toEqual([
      { conta_corrente_id: cofre, natureza: 'entrada', valor: '92.00', origem: 'sangria' },
      { conta_corrente_id: caixaLoja, natureza: 'saida', valor: '92.00', origem: 'sangria' },
    ]);
    // A "Caixa – loja" da sessão volta a zero: 100 do fundo + 42 das vendas − 50 − 92 das sangrias.
    const [{ saldo }] = (await consultar<{ saldo: string }>(
      emp.nomeBanco,
      `select coalesce(sum(case when natureza = 'entrada' then valor else -valor end), 0)::text as saldo
         from movimentos_conta_corrente where conta_corrente_id = $1`,
      [caixaLoja],
    )) as [{ saldo: string }];
    expect(saldo).toBe('0.00');

    // O fechamento reenviado (o mesmo evento, que o push deduplica; e o mesmo fechamento num evento novo, que chega ao
    // handler como `ja_existia`) e a consolidação chamada de novo não duplicam nada.
    const [de] = await push(p, [evF]);
    expect(de!.status).not.toBe('rejeitado');
    const [denovo] = await pushOk(p, [evento(p, 'caixa.fechado', f)]);
    expect(denovo!.resultado).toMatchObject({ ja_existia: true });
    expect(denovo!.resultado).not.toHaveProperty('financeiro');
    expect(
      await naEmpresa((tx) => aplicarFinanceiroDaSessao(tx, s, { origem: { origem: 'sistema' } })),
    ).toMatchObject({ situacao: 'gerado', contas: [] });
    expect(await contasDaSessao(s)).toHaveLength(2);
    expect(await movimentosDe(mFechamento)).toHaveLength(2);
  });

  it('a venda cancelada antes do fechamento conta; a que chega depois gera a complementar; a cancelada depois não muda a sessão', async () => {
    const p = await novoPonto();
    const a = abertura(p, '0.00');
    const s = idSessao(a);
    const v1 = venda(p, s, [emDinheiro('10.00')]);
    const vCancelada = venda(p, s, [emPix('5.00')]);
    await pushOk(p, [
      evento(p, 'caixa.aberto', a),
      evento(p, 'venda.finalizada', v1),
      evento(p, 'venda.finalizada', vCancelada),
      evento(p, 'venda.cancelada', cancelamento(s, vCancelada)),
      evento(p, 'caixa.fechado', fechamento(p, s, { sangria: '10.00' })),
    ]);
    // O cancelamento é um documento à parte (o estorno da venda, F4-B17): o PIX da cancelada continua na sessão.
    expect((await contasDaSessao(s)).map((c) => [c.origem_item, c.valor_total])).toEqual([
      [`${dinheiro}:1`, '10.00'],
      [`${pix}:1`, '5.00'],
    ]);
    // O evento atrasado: a venda da sessão já fechada gera a conta complementar pelo que falta.
    const atrasada = venda(p, s, [emDinheiro('8.00'), emPix('3.00')]);
    const [ra] = await pushOk(p, [evento(p, 'venda.finalizada', atrasada)]);
    expect(ra!.resultado).toMatchObject({ financeiro: { sessao: { contas: expect.any(Array) } } });
    const contas = await contasDaSessao(s);
    expect(contas.map((c) => [c.origem_item, c.valor_total, c.situacao])).toEqual([
      [`${dinheiro}:1`, '10.00', 'quitada'],
      [`${pix}:1`, '5.00', 'quitada'],
      [`${dinheiro}:2`, '8.00', 'quitada'],
      [`${pix}:2`, '3.00', 'quitada'],
    ]);
    // Cancelar depois do fechamento não desfaz a conta da sessão (o estorno é do F4-B17).
    await pushOk(p, [evento(p, 'venda.cancelada', cancelamento(s, atrasada))]);
    expect(await contasDaSessao(s)).toHaveLength(4);
    // A venda com cartão que chega atrasada não mexe na sessão (vai por venda).
    const [rc] = await pushOk(p, [evento(p, 'venda.finalizada', venda(p, s, [noDebito('7.00')]))]);
    expect(rc!.resultado).toMatchObject({ financeiro: { criadas: 1 } });
    expect((rc!.resultado!.financeiro as Payload).sessao).toBeUndefined();
    expect(await contasDaSessao(s)).toHaveLength(4);
  });

  it('o fechamento forçado (a substituição) consolida; o fechamento tardio do antigo só completa e leva a sangria', async () => {
    const p = await novoPonto();
    const a = abertura(p, '0.00');
    const s = idSessao(a);
    await pushOk(p, [
      evento(p, 'caixa.aberto', a),
      evento(p, 'venda.finalizada', venda(p, s, [emDinheiro('12.00')])),
    ]);
    await ativar(loja, p.caixa, { substituiTerminalId: p.terminal });
    expect((await contasDaSessao(s)).map((c) => [c.origem_item, c.valor_total])).toEqual([
      [`${dinheiro}:1`, '12.00'],
    ]);
    // O antigo ainda envia o que tinha: mais uma venda e o fechamento com a sangria.
    const f = fechamento(p, s, { sangria: '16.00' });
    const r = await pushOk(p, [
      evento(p, 'venda.finalizada', venda(p, s, [emDinheiro('4.00')])),
      evento(p, 'caixa.fechado', f),
    ]);
    expect(r[1]!.resultado).toMatchObject({ sessao_fechada_a_forca: true });
    expect((await contasDaSessao(s)).map((c) => [c.origem_item, c.valor_total])).toEqual([
      [`${dinheiro}:1`, '12.00'],
      [`${dinheiro}:2`, '4.00'],
    ]);
    expect(await movimentosDe(f.movimentos_caixa[0]!.id)).toHaveLength(2);
  });
});

describe('a abertura, a sangria e o reforço', () => {
  it('o zera caixa: a abertura seguinte vem toda do cofre; a troca de turno: o fundo ficou na gaveta; a abertura maior que o deixado', async () => {
    const p = await novoPonto();
    const a = abertura(p, '100.00');
    const sA = idSessao(a);
    const b = abertura(p, '100.00');
    const sB = idSessao(b);
    await pushOk(p, [
      evento(p, 'caixa.aberto', a),
      evento(p, 'caixa.fechado', fechamento(p, sA, { sangria: '100.00' })),
      evento(p, 'caixa.aberto', b),
    ]);
    // Zera caixa: a sangria do fechamento levou tudo ao cofre, e a abertura seguinte trouxe o fundo de novo.
    expect(
      (await movimentosDe(b.movimentos_caixa[0]!.id)).map((m) => [m.conta_corrente_id, m.valor]),
    ).toEqual([
      [caixaLoja, '100.00'],
      [cofre, '100.00'],
    ]);
    // A troca de turno: o fundo fica na gaveta para o turno seguinte, e a abertura dele não lança nada.
    const c = abertura(p, '150.00', {
      sessao_anterior_id: sB,
      valor_recebido_anterior: '150.00',
      diferenca_recebimento: '0.00',
    });
    const sC = idSessao(c);
    await pushOk(p, [
      evento(p, 'caixa.fechado', fechamento(p, sB, { tipo: 'troca_turno', valorCaixa: '150.00' })),
      evento(p, 'caixa.aberto', c),
    ]);
    expect(await movimentosDe(c.movimentos_caixa[0]!.id)).toEqual([]);
    expect(await ladoDaGaveta(c.movimentos_caixa[0]!.id)).toBeNull();
    // A troca de turno que deixa 120 na gaveta, e o turno seguinte abre com 200: só os 80 que faltam vêm do cofre. O
    // deixado é o `valor_caixa` do fechamento (120), não o recebido que o turno seguinte contou (110).
    const d = abertura(p, '200.00', {
      sessao_anterior_id: sC,
      valor_recebido_anterior: '110.00',
      diferenca_recebimento: '-10.00',
    });
    await pushOk(p, [
      evento(p, 'caixa.fechado', fechamento(p, sC, { tipo: 'troca_turno', valorCaixa: '120.00' })),
      evento(p, 'caixa.aberto', d),
    ]);
    expect((await movimentosDe(d.movimentos_caixa[0]!.id)).map((m) => [m.natureza, m.valor])).toEqual([
      ['entrada', '80.00'],
      ['saida', '80.00'],
    ]);
    // Sem `sessao_anterior_id` (o caixa aberto do zero, o terminal substituído) depois de um fechamento que deixou 60 na
    // gaveta: o deixado é o `valor_caixa` do último fechamento do mesmo caixa, e o fundo de 100 traz só os 40.
    const sD = idSessao(d);
    const e = abertura(p, '100.00');
    await pushOk(p, [
      evento(p, 'caixa.fechado', fechamento(p, sD, { tipo: 'troca_turno', valorCaixa: '60.00' })),
      evento(p, 'caixa.aberto', e),
    ]);
    expect(
      (await movimentosDe(e.movimentos_caixa[0]!.id)).map((m) => [m.conta_corrente_id, m.natureza, m.valor]),
    ).toEqual([
      [caixaLoja, 'entrada', '40.00'],
      [cofre, 'saida', '40.00'],
    ]);
  });

  it('sem a conta de destino nada lança; o reforço e o cancelamento dele estornam; o cancelado sem transferência não estorna', async () => {
    const p = await novoPonto();
    const a = abertura(p, '0.00');
    const s = idSessao(a);
    await destinoDaSangria(loja, null);
    const semDestino = movimento(p, s, 'sangria', '30.00', { quem_retira_nome: 'CARLOS' });
    try {
      const r = await pushOk(p, [
        evento(p, 'caixa.aberto', a),
        evento(p, 'caixa.sangria', sangriaOuReforco(semDestino)),
      ]);
      expect(r[1]!.resultado).not.toHaveProperty('financeiro');
      expect(await movimentosDe(semDestino.id)).toEqual([]);
    } finally {
      await destinoDaSangria(loja, cofre);
    }
    const reforco = movimento(p, s, 'reforco', '40.00', { quem_retira_nome: 'GERENTE' });
    await pushOk(p, [evento(p, 'caixa.reforco', sangriaOuReforco(reforco))]);
    expect(await movimentosDe(reforco.id)).toEqual([
      { conta_corrente_id: caixaLoja, natureza: 'entrada', valor: '40.00', origem: 'reforco' },
      { conta_corrente_id: cofre, natureza: 'saida', valor: '40.00', origem: 'reforco' },
    ]);
    const r = await pushOk(p, [
      evento(p, 'caixa.movimento_cancelado', cancelarMovimento(reforco.id)),
      evento(p, 'caixa.movimento_cancelado', cancelarMovimento(semDestino.id)),
    ]);
    expect(r[0]!.resultado).toMatchObject({ financeiro: { movimentos: [{ estorno: expect.any(Array) }] } });
    expect(r[1]!.resultado).not.toHaveProperty('financeiro');
    const todos = await movimentosDe(reforco.id);
    expect(todos.map((m) => [m.origem, m.conta_corrente_id, m.natureza, m.valor])).toEqual([
      ['estorno', cofre, 'entrada', '40.00'],
      ['estorno', caixaLoja, 'saida', '40.00'],
      ['reforco', caixaLoja, 'entrada', '40.00'],
      ['reforco', cofre, 'saida', '40.00'],
    ]);
    expect(await movimentosDe(semDestino.id)).toEqual([]);
    // O estorno de novo (o reprocessamento) não duplica.
    await naEmpresa((tx) => aplicarFinanceiroDoMovimento(tx, reforco.id, { origem: { origem: 'sistema' } }));
    expect(await movimentosDe(reforco.id)).toHaveLength(4);
  });
});

describe('a loja sem a "Caixa – loja": o FINANCEIRO_PENDENTE da sessão', () => {
  it('a abertura e o fechamento ficam pendentes na sessão, com o link do Dashboard; a venda atrasada completa e fecha', async () => {
    const p = await novoPonto(loja2);
    const a = abertura(p, '50.00');
    const s = idSessao(a);
    const r = await pushOk(p, [
      evento(p, 'caixa.aberto', a),
      evento(p, 'venda.finalizada', venda(p, s, [emDinheiro('20.00')])),
      evento(p, 'caixa.fechado', fechamento(p, s)),
    ]);
    expect(r[0]!.resultado).toMatchObject({ financeiro: { movimentos: [{ pendente: true }] } });
    expect(r[2]!.resultado).toMatchObject({
      financeiro: { sessao: { pendente: true, motivos: ['conta_corrente_ausente'] } },
    });
    expect(await contasDaSessao(s)).toEqual([]);
    const daSessao = await alertaDaSessao(`financeiro_pendente_sessao:${s}`);
    expect(daSessao).toMatchObject({
      entidade: 'sessoes_caixa',
      registro_id: s,
      severidade: 'critico',
      resolvido_em: null,
    });
    const mov = a.movimentos_caixa[0]!.id;
    expect(await alertaDaSessao(`financeiro_pendente_movimento:${mov}`)).toMatchObject({
      entidade: 'sessoes_caixa',
      registro_id: s,
      dados: expect.objectContaining({ movimento_caixa_id: mov }),
    });
    const painel = await amb.http().get('/api/dashboard').set(bearer());
    expect(painel.status, JSON.stringify(painel.body)).toBe(200);
    expect(painel.body.alertasCriticos.recentes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ tipo: ALERTA_FINANCEIRO_PENDENTE, sessaoId: s, vendaId: null }),
      ]),
    );
    // Só os terminais (o suporte dos caixas): o financeiro pendente é dos críticos de Vendas (D231), não aparece. Com
    // `vendas.ver` e sem `fechamentos_caixa.ver`: aparece, sem o link à conferência da sessão.
    const tiposDe = (corpo: {
      alertasCriticos: { recentes: { tipo: string }[]; porTipo: { tipo: string }[] } | null;
    }) => [
      ...(corpo.alertasCriticos?.recentes ?? []).map((x) => x.tipo),
      ...(corpo.alertasCriticos?.porTipo ?? []).map((x) => x.tipo),
    ];
    const soTerminais = await amb
      .http()
      .get('/api/dashboard')
      .set(bearer(await usuarioCom(['dashboard.ver', 'terminais.ver'])));
    expect(soTerminais.status, JSON.stringify(soTerminais.body)).toBe(200);
    expect(tiposDe(soTerminais.body)).not.toContain(ALERTA_FINANCEIRO_PENDENTE);
    const soVendas = await amb
      .http()
      .get('/api/dashboard')
      .set(bearer(await usuarioCom(['dashboard.ver', 'vendas.ver'])));
    expect(soVendas.status, JSON.stringify(soVendas.body)).toBe(200);
    const doCaixa = (
      soVendas.body.alertasCriticos.recentes as { tipo: string; sessaoId: string | null }[]
    ).filter((x) => x.tipo === ALERTA_FINANCEIRO_PENDENTE);
    expect(doCaixa.length).toBeGreaterThan(0);
    expect(doCaixa.every((x) => x.sessaoId === null)).toBe(true);

    // Corrigido o cadastro, a venda que chega atrasada gera a sessão inteira e fecha o alerta dela.
    const caixa2 = await idDe(
      `insert into contas_correntes (descricao, tipo, loja_id, data_saldo, chave_sistema)
         values ('Caixa – Loja 2', 'caixa', $1::uuid, '2020-01-01', 'caixa_loja:' || $1::text) returning id`,
      [loja2],
    );
    await pushOk(p, [evento(p, 'venda.finalizada', venda(p, s, [emDinheiro('6.00')]))]);
    expect(
      (await contasDaSessao(s)).map((c) => [c.origem_item, c.valor_total, c.conta_corrente_prevista_id]),
    ).toEqual([[`${dinheiro}:1`, '26.00', caixa2]]);
    expect((await alertaDaSessao(`financeiro_pendente_sessao:${s}`))!.resolvido_em).not.toBeNull();
    // O movimento pendente fecha no reprocessamento dele (o retroativo, F4-B19).
    await naEmpresa((tx) => aplicarFinanceiroDoMovimento(tx, mov, { origem: { origem: 'sistema' } }));
    expect(await movimentosDe(mov)).toHaveLength(2);
    expect((await alertaDaSessao(`financeiro_pendente_movimento:${mov}`))!.resolvido_em).not.toBeNull();
  });
});

describe('por_venda × por_sessao e o troco de outra forma', () => {
  /** Dinheiro, PIX e o VA com troco de 2,00 dado em dinheiro: as contas por conta corrente, tipo e soma. */
  const lancar = async () => {
    const p = await novoPonto();
    const a = abertura(p, '0.00');
    const s = idSessao(a);
    const vendas = [
      venda(p, s, [emDinheiro('30.00')]),
      venda(p, s, [emPix('20.00')]),
      venda(p, s, [
        {
          forma: va,
          tipo: 'vale_alimentacao',
          valor: '40.00',
          extra: { troco: '2.00', nsu: '1', bandeira_nome: 'VA' },
        },
      ]),
    ];
    await pushOk(p, [
      evento(p, 'caixa.aberto', a),
      ...vendas.map((v) => evento(p, 'venda.finalizada', v)),
      evento(p, 'caixa.fechado', fechamento(p, s)),
    ]);
    return consultar<{ conta_corrente_prevista_id: string; tipo: string; total: string }>(
      emp.nomeBanco,
      `select c.conta_corrente_prevista_id, c.tipo, sum(c.valor_total)::text as total
         from contas_financeiras c
        where c.excluido_em is null
          and ((c.origem = 'sessao_caixa' and c.origem_id = $1)
               or (c.origem = 'venda' and c.venda_id = any($2::uuid[])))
        group by 1, 2 order by 1, 2`,
      [s, vendas.map((v) => v.vendas.id)],
    );
  };

  it('os dois modos dão os mesmos totais por conta corrente; o troco sai da "Caixa – loja" numa conta a pagar', async () => {
    const porSessao = await lancar();
    const esperado = [
      { conta_corrente_prevista_id: adquirente, tipo: 'receber', total: '40.00' },
      { conta_corrente_prevista_id: banco, tipo: 'receber', total: '20.00' },
      { conta_corrente_prevista_id: caixaLoja, tipo: 'pagar', total: '2.00' },
      { conta_corrente_prevista_id: caixaLoja, tipo: 'receber', total: '30.00' },
    ].sort((x, y) =>
      `${x.conta_corrente_prevista_id}${x.tipo}` < `${y.conta_corrente_prevista_id}${y.tipo}` ? -1 : 1,
    );
    expect(porSessao).toEqual(esperado);
    // A empresa que escolheu `por_venda` antes de ligar (a chave fica fixa depois; aqui pelo banco, só no teste).
    await consultar(
      emp.nomeBanco,
      "insert into configuracoes (escopo, chave, valor) values ('empresa', 'financeiro.consolidar_vendas_quitadas', to_jsonb('por_venda'::text))",
    );
    try {
      expect(await lancar()).toEqual(esperado);
    } finally {
      await consultar(
        emp.nomeBanco,
        "delete from configuracoes where chave = 'financeiro.consolidar_vendas_quitadas'",
      );
    }
  });
});

describe('por_venda: o "Cancelar e refazer" com troco de outra forma', () => {
  it('a venda refeita religa a conta do troco da original: o troco sai da "Caixa – loja" uma vez só', async () => {
    await consultar(
      emp.nomeBanco,
      "insert into configuracoes (escopo, chave, valor) values ('empresa', 'financeiro.consolidar_vendas_quitadas', to_jsonb('por_venda'::text))",
    );
    try {
      const p = await novoPonto();
      const a = abertura(p, '0.00');
      const s = idSessao(a);
      // A venda de 70,00 paga com um VA de 100,00: 30,00 de troco em dinheiro da gaveta.
      const noVa = (): PagamentoTeste => ({
        forma: va,
        tipo: 'vale_alimentacao',
        valor: '70.00',
        extra: { troco: '30.00', nsu: '7', bandeira_nome: 'VA' },
      });
      const original = venda(p, s, [noVa()]);
      await pushOk(p, [evento(p, 'caixa.aberto', a), evento(p, 'venda.finalizada', original, 3)]);
      const canc = cancelamento(s, original);
      canc.pagamentos_venda[0]!.estorno = 'transferido';
      const nova = venda(p, s, [noVa()]);
      (nova.pagamentos_venda[0] as Payload).transferido_de_id = original.pagamentos_venda[0]!.id;
      const [, n] = await pushOk(p, [
        evento(p, 'venda.cancelada', canc),
        evento(p, 'venda.finalizada', nova, 3),
      ]);
      expect(n!.resultado, JSON.stringify(n)).toMatchObject({ financeiro: { religadas: 2 } });
      const contas = await consultar<{ tipo: string; origem_item: string; total: string }>(
        emp.nomeBanco,
        `select tipo, origem_item, valor_total::text as total from contas_financeiras
          where origem = 'venda' and excluido_em is null and venda_id = any($1::uuid[]) order by tipo`,
        [[original.vendas.id, nova.vendas.id]],
      );
      const p1 = original.pagamentos_venda[0]!.id;
      expect(contas).toEqual([
        { tipo: 'pagar', origem_item: `${p1}:troco`, total: '30.00' },
        { tipo: 'receber', origem_item: p1, total: '70.00' },
      ]);
    } finally {
      await consultar(
        emp.nomeBanco,
        "delete from configuracoes where chave = 'financeiro.consolidar_vendas_quitadas'",
      );
    }
  });
});

describe('concorrência', () => {
  // Os dois fechamentos ficam em série na 7300001 do push (a trava ordenada das contas correntes é uma defesa a mais,
  // que este teste não exercita): confere só que as duas sessões consolidam, cada uma com as suas vendas.
  it('dois caixas da mesma loja fechando ao mesmo tempo: as duas sessões consolidam', async () => {
    const [p, q] = [await novoPonto(), await novoPonto()];
    const [ap, aq] = [abertura(p, '10.00'), abertura(q, '10.00')];
    const [sp, sq] = [idSessao(ap), idSessao(aq)];
    await pushOk(p, [
      evento(p, 'caixa.aberto', ap),
      evento(p, 'venda.finalizada', venda(p, sp, [emDinheiro('7.00')])),
    ]);
    await pushOk(q, [
      evento(q, 'caixa.aberto', aq),
      evento(q, 'venda.finalizada', venda(q, sq, [emDinheiro('9.00')])),
    ]);
    const [rp, rq] = await Promise.all([
      pushOk(p, [evento(p, 'caixa.fechado', fechamento(p, sp, { sangria: '17.00' }))]),
      pushOk(q, [evento(q, 'caixa.fechado', fechamento(q, sq, { sangria: '19.00' }))]),
    ]);
    expect([rp[0]!.status, rq[0]!.status]).toEqual(['aplicado', 'aplicado']);
    expect((await contasDaSessao(sp)).map((c) => c.valor_total)).toEqual(['7.00']);
    expect((await contasDaSessao(sq)).map((c) => c.valor_total)).toEqual(['9.00']);
  });
});
