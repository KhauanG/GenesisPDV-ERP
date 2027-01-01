/**
 * O reprocessamento retroativo do financeiro, modo gerar (Fase 4, F4-B19; ERP 14.10; README da API › decisão 327): o
 * passado gravado com `financeiro.integracao_ligada` desligada (um caixa com abertura, reforço, vendas em dinheiro,
 * débito, caderneta vencida, baixa interna v3, uma venda cancelada no caixa, sangria, troca em dinheiro, resgate de vale
 * em dinheiro e fechamento; uma venda numa forma sem conta corrente; a conferência de outro caixa com sobra; a venda do
 * ERP cancelada pelo cofre, a devolução pelo ERP em dinheiro e a prazo num dia anterior, a caderneta devolvida antes
 * cujo financeiro dá erro na primeira execução e as duas devoluções por uma conta que a loja desativou; a caderneta de
 * antes devolvida online depois de ligar, ainda sem as parcelas) vira o financeiro pela tarefa "Gerar o financeiro do
 * passado": a recusa com a integração desligada (422) e sem "Contas a receber: Criar" (403), uma por vez (409); o
 * resultado por tipo de documento; as datas de cada documento; a caderneta vencida Atrasada; a baixa interna virando
 * despesa; a venda de antes cancelada depois com o original e o estorno; a quebra/sobra com quem pediu na conferência;
 * a devolução com o marcador do abatimento (só quando abateu; a lista vazia do online abate depois), e o cancelamento
 * dela desfazendo por todos os registros e fechando o alerta da saída; rodar de novo não grava nada (também pelo
 * executor do comando, a origem `sistema`); o `FINANCEIRO_PENDENTE` fechado depois de corrigida a forma e a conta; a
 * saída já lançada não acusa pendência com o destino da sangria mudado; um push disparado de dentro de um lote espera o
 * commit dele e não duplica. Os testes dependem da ordem do arquivo (a chave, que não desliga).
 */
import { createHash, generateKeyPairSync, type KeyObject } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
  ALERTA_FINANCEIRO_PENDENTE,
  CONTRATOS_EVENTOS,
  ESTORNOS_COM_MOVIMENTO_CAIXA,
  jcs,
  montarCodigoVale,
  respostaPushSchema,
  TAREFA_REPROCESSAR_FINANCEIRO,
  type Ativar,
  type EstadoIntegracaoFinanceira,
  type ListagemContas,
  type ResultadoRetroativoFinanceiro,
  type SessaoCaixaDetalhe,
} from '@genesis/shared';
import { uuidv7 } from 'uuidv7';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  executorLoteDoCliente,
  reprocessarFinanceiro,
  type ExecutorLoteRetroativo,
} from '../../src/financeiro/integracao/retroativo.js';
import type { DbEmpresa } from '../../src/tenancy/tenancy.js';
import { drizzle, type NodePgClient } from 'drizzle-orm/node-postgres';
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

const FIXTURES = new URL('../../../../packages/shared/testes/sync/', import.meta.url);
const ATIVAR = JSON.parse(readFileSync(new URL('ativar.requisicao.json', FIXTURES), 'utf8')) as Ativar;
const DIA = '2026-12-27';

let amb: Ambiente;
let emp: EmpresaTeste;
let loja: string;
let tokenAdmin: string;
let tokenFinanceiro: string;
let operador: string;
let financeiro: string;
let dinheiro: string;
let debito: string;
let caderneta: string;
let avarias: string;
let semConta: string;
let planoVendas: string;
let adquirente: string;
let banco: string;
let caixaLoja: string;
let cofre: string;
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
}

let numeroCaixa = 0;

const linhaDoPonto = (p: Ponto) => ({
  loja_id: loja,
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
  const resultados = r.body.resultados as Resultado[];
  expect(
    resultados.map((x) => x.status),
    JSON.stringify(resultados),
  ).toEqual(eventos.map(() => 'aplicado'));
  return resultados;
}

async function novoPonto(): Promise<Ponto> {
  const numero = ++numeroCaixa;
  const caixa = await idDe(
    'insert into caixas (loja_id, numero, descricao) values ($1, $2, $3) returning id',
    [loja, numero, `Caixa ${String(numero).padStart(2, '0')}`],
  );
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
  return { caixa, numero, terminal: r.body.terminal_id, token: r.body.token, seq: 0, venda: 0 };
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

function abertura(p: Ponto, fundo: string) {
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
    },
    movimentos_caixa: fundo === '0.00' ? [] : [movimento(p, id, 'abertura', fundo)],
    contagem_cedulas: null,
  };
}

interface FormaContada {
  forma: string;
  tipo: string;
  calculado: string;
  digitado: string;
}

/** O fechamento que zera o caixa, com a sangria de fechamento e as formas contadas. */
function fechamento(p: Ponto, sessao: string, sangria: string, formas: FormaContada[] = []) {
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
      descricao_forma: 'Dinheiro',
      tipo_forma: f.tipo,
      valor_calculado: f.calculado,
      valor_digitado: f.digitado,
      quantidade_pagamentos: 0,
      preenchido_automatico: false,
      valor_primeira_contagem: null,
    })),
    movimentos_caixa:
      sangria !== '0.00'
        ? [movimento(p, sessao, 'sangria_fechamento', sangria, { quem_retira_nome: 'MARIA' })]
        : [],
  };
}

interface PagamentoTeste {
  forma: string;
  tipo: string;
  valor: string;
  extra?: Payload;
}

function venda(p: Ponto, sessao: string, pagamentos: PagamentoTeste[], clienteId: string | null = null) {
  const id = uuidv7();
  const numero = ++p.venda;
  const finalizada = horasAtras(2);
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
      cliente_id: clienteId,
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
      lanca_quitada: ['dinheiro', 'pix', 'consumo_interno'].includes(pg.tipo),
      ...pg.extra,
    })),
    parcelas_venda: [] as Payload[],
  };
}

type Venda = ReturnType<typeof venda>;

/** A venda cancelada no caixa com o dinheiro devolvido da gaveta (o `estorno_venda` da forma Dinheiro). */
function cancelamento(p: Ponto, sessao: string, v: Venda) {
  const canceladaEm = agora();
  const total = v.pagamentos_venda.reduce((s, pg) => s + Math.round(Number(pg.valor) * 100), 0);
  expect(ESTORNOS_COM_MOVIMENTO_CAIXA).toContain('dinheiro_devolvido');
  return {
    vendas: {
      id: v.vendas.id,
      status: 'cancelada',
      cancelada_em: canceladaEm,
      cancelada_por_id: operador,
      cancelamento_autorizado_por_id: operador,
      motivo_cancelamento: 'Cliente desistiu da compra',
      cancelamento_origem: 'pdv',
    },
    sessao_caixa_cancelamento_id: sessao,
    pagamentos_venda: v.pagamentos_venda.map((pg) => ({
      id: pg.id,
      status: 'estornado',
      estorno: 'dinheiro_devolvido',
    })),
    movimentos_caixa: [
      {
        ...movimento(p, sessao, 'estorno_venda', (total / 100).toFixed(2), {
          forma_pagamento_id: dinheiro,
          observacao: `Estorno da venda ${v.vendas.numero_exibicao}`,
          autorizado_por_id: operador,
          ocorrido_em: canceladaEm,
        }),
      },
    ],
    transacoes_tef: [],
  };
}

/** A troca de 1 un. do item da venda (R$ 10,00) em dinheiro da gaveta. */
function trocaEmDinheiro(p: Ponto, sessao: string, v: Venda) {
  const id = uuidv7();
  const ocorrida = horasAtras(1);
  const movimentoCaixaId = uuidv7();
  const item = v.itens_venda[0]!;
  return {
    trocas: {
      id,
      ...linhaDoPonto(p),
      sessao_caixa_id: sessao,
      venda_origem_id: v.vendas.id,
      sem_venda_origem: false,
      cliente_id: null,
      operador_id: operador,
      autorizado_por_id: operador,
      motivo: 'Embalagem danificada',
      resolucao: 'dinheiro',
      valor_total: '10.00',
      vale_id: null,
      venda_nova_id: null,
      movimento_caixa_id: movimentoCaixaId,
      documento_fiscal_id: null,
      ocorrida_em: ocorrida,
      status: 'registrada',
    },
    itens_troca: [
      {
        id: uuidv7(),
        troca_id: id,
        sequencia: 1,
        item_venda_origem_id: item.id,
        produto_id: item.produto_id,
        variacao_id: null,
        lote_id: null,
        quantidade: '1.000',
        valor_unitario: '10.0000',
        valor_total: '10.00',
        destino: 'estoque',
        motivo: null,
      },
    ],
    vales: [],
    movimentos_vale: [],
    movimentos_caixa: [
      {
        ...movimento(p, sessao, 'devolucao_troca', '10.00', {
          id: movimentoCaixaId,
          observacao: 'Devolução da troca',
          autorizado_por_id: operador,
          ocorrido_em: ocorrida,
          troca_id: id,
        }),
      },
    ],
  };
}

const idDe = async (texto: string, params: unknown[] = []) =>
  ((await consultar<{ id: string }>(emp.nomeBanco, texto, params))[0] as { id: string }).id;

const contar = async (texto: string, params: unknown[] = []) =>
  Number((await consultar<{ n: string }>(emp.nomeBanco, texto, params))[0]!.n);

/** O retrato do financeiro gravado: rodar de novo tem de deixá-lo igual. */
const retrato = async () => ({
  contas: await contar('select count(*) as n from contas_financeiras'),
  parcelas: await contar('select count(*) as n from parcelas_financeiras'),
  baixas: await contar('select count(*) as n from baixas_financeiras'),
  movimentos: await contar('select count(*) as n from movimentos_conta_corrente'),
  saldos: (
    await consultar<{ id: string; saldo: string }>(
      emp.nomeBanco,
      'select id, saldo_atual::text as saldo from contas_correntes order by id',
    )
  ).map((r) => `${r.id}=${r.saldo}`),
  auditoriaDevolucao: await contar(
    "select count(*) as n from auditoria where entidade = 'trocas' and acao = 'editar'",
  ),
});

const contasDe = (origem: string, origemId: string) =>
  consultar<{ tipo: string; origem_item: string; valor_total: string; situacao: string }>(
    emp.nomeBanco,
    `select c.tipo, c.origem_item, c.valor_total::text, p.situacao
       from contas_financeiras c join parcelas_financeiras p on p.conta_id = c.id and p.excluido_em is null
      where c.origem = $1 and c.origem_id = $2 and c.excluido_em is null
      order by c.codigo, p.numero`,
    [origem, origemId],
  );

const contasDoPagamento = (vendaId: string) =>
  consultar<{ tipo: string; origem: string; valor: string; situacao: string; vencimento: string }>(
    emp.nomeBanco,
    `select c.tipo, c.origem, p.valor::text as valor, p.situacao, p.vencimento::text as vencimento
       from parcelas_financeiras p join contas_financeiras c on c.id = p.conta_id
       join pagamentos_venda pv on pv.id = p.pagamento_venda_id
      where pv.venda_id = $1 and p.excluido_em is null
      order by p.vencimento, p.numero`,
    [vendaId],
  );

const movimentosDe = (origemId: string) =>
  consultar<{ conta_corrente_id: string; natureza: string; valor: string; origem: string; data: string }>(
    emp.nomeBanco,
    `select conta_corrente_id, natureza, valor::text, origem, data_movimento::text as data
       from movimentos_conta_corrente
      where origem_id = $1 order by id`,
    [origemId],
  );

/** As situações das parcelas a prazo de uma venda, pelo vencimento. */
const aPrazoDe = async (vendaId: string) =>
  (await contasDoPagamento(vendaId)).filter((x) => x.tipo === 'receber').map((x) => x.situacao);

/** Os registros `financeiro.abatimentos` da auditoria da devolução (o `criar` e os marcadores `editar`). */
const registrosDeAbatimento = (devolucaoId: string) =>
  consultar<{ acao: string; abatimentos: { valor: string }[]; retroativo: boolean | null }>(
    emp.nomeBanco,
    `select acao, depois -> 'financeiro' -> 'abatimentos' as abatimentos, (depois ->> 'retroativo')::boolean as retroativo
       from auditoria
      where entidade = 'trocas' and registro_id = $1 and depois -> 'financeiro' ? 'abatimentos'
      order by ocorrido_em, id`,
    [devolucaoId],
  );

const devolverNoErp = async (vendaId: string, quantidade: string, extra: Payload = {}) => {
  const id = uuidv7();
  const r = await amb
    .http()
    .post(`/api/vendas/${vendaId}/devolucoes`)
    .set(bearer())
    .send({
      id,
      motivo: 'Cliente desistiu da compra na loja',
      resolucao: 'dinheiro',
      itens: [{ itemVendaId: await itemDaVenda(vendaId), quantidade }],
      ...extra,
    });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return id;
};

const cancelarDevolucao = async (vendaId: string, devolucaoId: string) => {
  const c = await amb
    .http()
    .post(`/api/vendas/${vendaId}/devolucoes/${devolucaoId}/cancelar`)
    .set(bearer())
    .send({ motivo: 'Devolução lançada por engano' });
  expect(c.status, JSON.stringify(c.body)).toBe(200);
};

const alertaAberto = async (chave: string) =>
  (await contar(
    `select count(*) as n from alertas
      where tipo = $1 and chave_deduplicacao = $2 and resolvido_em is null and excluido_em is null`,
    [ALERTA_FINANCEIRO_PENDENTE, chave],
  )) > 0;

const pedir = (token = tokenFinanceiro) =>
  amb.http().post('/api/financeiro/integracao/reprocessar').set(bearer(token)).send({});

const estado = async () => {
  const r = await amb.http().get('/api/financeiro/integracao').set(bearer());
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body as EstadoIntegracaoFinanceira;
};

/** Pede e executa a tarefa (no teste a fila não roda sozinha); devolve o resultado gravado. */
async function gerarPelaTarefa(): Promise<ResultadoRetroativoFinanceiro> {
  const r = await pedir();
  expect(r.status, JSON.stringify(r.body)).toBe(202);
  await amb.servicos.tarefas.executar(emp.empresaId, r.body.tarefaId);
  const [t] = await consultar<{
    status: string;
    erro: string | null;
    resultado: ResultadoRetroativoFinanceiro;
  }>(emp.nomeBanco, 'select status, erro, resultado from tarefas where id = $1', [r.body.tarefaId]);
  expect(t, JSON.stringify(t)).toMatchObject({ status: 'concluida', erro: null });
  return t!.resultado;
}

/** O percurso pelo executor do comando (`db:reprocessar-financeiro`): a role dona e a origem `sistema`. */
async function gerarPeloComando(
  opcoes: {
    tamanhoLote?: number;
    /** Embrulha o executor do comando (o teste da trava age de dentro do lote). */
    envolverLote?: (executar: ExecutorLoteRetroativo) => ExecutorLoteRetroativo;
  } = {},
): Promise<ResultadoRetroativoFinanceiro> {
  const c = await conectar(emp.nomeBanco);
  try {
    const db = drizzle(c as unknown as NodePgClient) as unknown as DbEmpresa;
    const executar = executorLoteDoCliente(c);
    return await reprocessarFinanceiro({
      origem: { origem: 'sistema', usuarioId: null, usuarioNome: 'db:reprocessar-financeiro' },
      executarLote: opcoes.envolverLote ? opcoes.envolverLote(executar) : executar,
      ler: (fn) => fn(db),
      ...(opcoes.tamanhoLote ? { tamanhoLote: opcoes.tamanhoLote } : {}),
    });
  } finally {
    await c.end();
  }
}

const gerados = (r: ResultadoRetroativoFinanceiro) =>
  Object.values(r.fases).reduce((s, f) => s + f.gerados, 0);

async function finalizarNoErp(corpo: Payload): Promise<string> {
  const rascunho = await amb.http().post('/api/vendas').set(bearer()).send({ lojaId: loja });
  expect(rascunho.status, JSON.stringify(rascunho.body)).toBe(201);
  const r = await amb
    .http()
    .post(`/api/vendas/${rascunho.body.id}/finalizar`)
    .set(bearer())
    .send({ versao: rascunho.body.versao, ...corpo });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return rascunho.body.id as string;
}

const itemDaVenda = (vendaId: string) =>
  idDe('select id from itens_venda where venda_id = $1 and excluido_em is null order by sequencia limit 1', [
    vendaId,
  ]);

/** O passado, gravado com a integração desligada. */
const passado = {} as {
  sessao: string;
  fechamento: string;
  vDinheiro: Venda;
  vDebito: Venda;
  vCaderneta: Venda;
  vAvarias: Venda;
  vCancelada: Venda;
  vSemConta: Venda;
  sangria: string;
  abertura: string;
  reforco: string;
  resgate: string;
  troca: string;
  conferida: { sessao: string; fechamento: string };
  erpCancelada: string;
  erpDevolvida: string;
  devolucao: string;
  /** A caderneta de antes devolvida pelo ERP depois de ligar e antes de gerar o passado (a lista vazia). */
  erpAntes: string;
  devolucaoAntes: string;
  /** A caderneta de antes cujo financeiro dá erro na primeira execução (a devolução de antes sem marcador vazio). */
  erpErro: string;
  devolucaoErro: string;
  /** A venda em dinheiro devolvida duas vezes pela conta "Cofre reserva", inativa na primeira execução. */
  erpReserva: string;
  devolucaoCancelada: string;
  devolucaoCorrigida: string;
};

/** O dia (na loja) em que a devolução pelo ERP em dinheiro é recuada: o retroativo lança nele, não no de hoje. */
const DIA_DEVOLUCAO = '2026-12-28';
let reserva: string;

beforeAll(async () => {
  amb = await criarAmbiente({ env: { DASHBOARD_CACHE_MS: '0' } });
  emp = await amb.criarEmpresa();
  await consultar(amb.bancoControle, 'update empresas set limite_terminais = 60 where codigo = $1', [
    emp.codigo,
  ]);
  loja = await criarLoja(emp.nomeBanco, 1, 'Loja 1 - Centro');
  tokenAdmin = await amb.entrar(emp.codigo, 'admin', emp.senha);
  operador = await idDe("select id from usuarios where login = 'admin'");
  financeiro = await criarUsuario(emp.nomeBanco, {
    login: 'financeiro',
    master: true,
    nome: 'ANA FINANCEIRO',
  });
  tokenFinanceiro = await amb.entrar(emp.codigo, 'financeiro', SENHA_TESTE);
  const forma = (descricao: string) =>
    idDe('select id from formas_pagamento where descricao = $1 and excluido_em is null', [descricao]);
  dinheiro = await forma('Dinheiro');
  debito = await forma('Cartão de Débito');
  caderneta = await forma('Caderneta');
  avarias = await forma('Avarias');
  await consultar(emp.nomeBanco, 'update formas_pagamento set ativa = true where id = $1', [avarias]);
  planoVendas = await idDe("select id from planos_contas where chave_sistema = 'vendas_pdv'");
  const conta = (descricao: string, tipo: string, lojaId: string | null = null) =>
    idDe(
      `insert into contas_correntes (descricao, tipo, loja_id, banco_codigo, data_saldo)
         values ($1, $2, $3, $4, '2020-01-01') returning id`,
      [descricao, tipo, lojaId, tipo === 'caixa' ? null : '001'],
    );
  adquirente = await conta('Adquirente do cartão', 'adquirente');
  banco = await conta('Banco do PIX', 'conta_corrente');
  cofre = await conta('Cofre da Loja 1', 'caixa', loja);
  caixaLoja = await idDe(
    `insert into contas_correntes (descricao, tipo, loja_id, data_saldo, chave_sistema)
       values ('Caixa – Loja 1', 'caixa', $1::uuid, '2020-01-01', 'caixa_loja:' || $1::text) returning id`,
    [loja],
  );
  await consultar(
    emp.nomeBanco,
    'update formas_pagamento set plano_contas_id = $1 where id = any($2::uuid[])',
    [planoVendas, [dinheiro, debito, caderneta]],
  );
  await consultar(emp.nomeBanco, 'update formas_pagamento set conta_corrente_id = $1 where id = $2', [
    adquirente,
    debito,
  ]);
  // A forma que a loja esqueceu de completar: um débito sem conta corrente (o checklist mostra; a venda fica pendente).
  semConta = await idDe(
    `insert into formas_pagamento (descricao, tipo_forma, meio_pagamento_fiscal, plano_contas_id, lanca_quitada)
       values ('Débito da maquininha 2', 'cartao_debito', '04', $1, false) returning id`,
    [planoVendas],
  );
  await consultar(emp.nomeBanco, 'insert into caixas (loja_id, numero, sistema) values ($1, 0, true)', [
    loja,
  ]);
  cliente = await idDe(
    "insert into pessoas (nome, tipo, limite_compras) values ('Cliente do Retroativo', 'PF', 1000) returning id",
  );
  const un = await idDe("select id from unidades_medida where sigla = 'UN' and excluido_em is null");
  const r = await amb
    .http()
    .post('/api/produtos')
    .set(bearer())
    .send({ nome: 'CERVEJA F4B19', unidadeId: un, precoVenda: '10', precoCusto: '4' });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  produto = r.body.id as string;
  const estoque = await idDe('select estoque_id as id from lojas where id = $1', [loja]);
  const acerto = await amb
    .http()
    .post('/api/acertos')
    .set(bearer())
    .send({
      estoqueId: estoque,
      tipoAjuste: 'entrada',
      dataContagem: horasAtras(6),
      motivo: 'Saldo inicial',
      itens: [{ produtoId: produto, quantidade: '1000', custoUnitario: '4' }],
    });
  expect(acerto.status, JSON.stringify(acerto.body)).toBe(201);
  const ef = await amb
    .http()
    .post(`/api/acertos/${acerto.body.id}/efetivar`)
    .set(bearer())
    .send({ versao: acerto.body.versao });
  expect(ef.status, JSON.stringify(ef.body)).toBe(200);
  await consultar(
    emp.nomeBanco,
    "insert into configuracoes (escopo, loja_id, chave, valor) values ('loja', $1, 'financeiro.conta_destino_sangria', to_jsonb($2::text))",
    [loja, cofre],
  );

  // O caixa de antes da integração: tudo o que o retroativo tem de gerar.
  const p = await novoPonto();
  const a = abertura(p, '100.00');
  const s = a.sessoes_caixa.id;
  const vDinheiro = venda(p, s, [{ forma: dinheiro, tipo: 'dinheiro', valor: '30.00' }]);
  const vDebito = venda(p, s, [
    { forma: debito, tipo: 'cartao_debito', valor: '20.00', extra: { nsu: '654321', bandeira_nome: 'VISA' } },
  ]);
  const vCaderneta = venda(
    p,
    s,
    [{ forma: caderneta, tipo: 'crediario', valor: '40.00', extra: { pessoa_id: cliente, parcelas: 2 } }],
    cliente,
  );
  const pgCaderneta = vCaderneta.pagamentos_venda[0]!.id;
  // Os vencimentos já passaram: as parcelas nascem Atrasadas.
  vCaderneta.parcelas_venda = [
    { id: uuidv7(), pagamento_venda_id: pgCaderneta, numero: 1, vencimento: '2026-11-27', valor: '20.00' },
    { id: uuidv7(), pagamento_venda_id: pgCaderneta, numero: 2, vencimento: '2026-12-20', valor: '20.00' },
  ];
  const vAvarias = venda(p, s, [{ forma: avarias, tipo: 'consumo_interno', valor: '10.00' }]);
  const vCancelada = venda(p, s, [{ forma: dinheiro, tipo: 'dinheiro', valor: '10.00' }]);
  const vSemConta = venda(p, s, [
    {
      forma: semConta,
      tipo: 'cartao_debito',
      valor: '15.00',
      extra: { nsu: '999888', bandeira_nome: 'VISA' },
    },
  ]);
  const sangria = movimento(p, s, 'sangria', '20.00', { quem_retira_nome: 'MARIA' });
  const reforco = movimento(p, s, 'reforco', '50.00', { quem_retira_nome: 'GERENTE' });
  const troca = trocaEmDinheiro(p, s, vDinheiro);
  // O resgate de um vale avulso em dinheiro (o `vale.utilizado`: o movimento do vale é o documento da saída).
  const valeId = uuidv7();
  const linhaVale = (tipo: string, valor: string, id = uuidv7()) => ({
    id,
    vale_id: valeId,
    tipo,
    valor,
    venda_id: null,
    pagamento_venda_id: null,
    troca_id: null,
    terminal_id: p.terminal,
    usuario_id: operador,
    ocorrido_em: horasAtras(tipo === 'emissao' ? 1.5 : 1.25),
  });
  const emitido = {
    vales: [
      {
        id: valeId,
        codigo: montarCodigoVale(1, p.numero, 1),
        tipo: 'vale_compra',
        pessoa_id: null,
        loja_emissao_id: loja,
        terminal_emissao_id: p.terminal,
        valor_original: '25.00',
        saldo: '25.00',
        validade: new Date(Date.now() + 90 * 86_400_000).toISOString().slice(0, 10),
        status: 'ativo',
        origem_tipo: 'manual',
        origem_id: null,
        conferencia_hash:
          'pbkdf2-sha256$100000$AAECAwQFBgcICQoLDA0ODw$ikJeRxkRQc7UOPfs4DsxnbzhKgJRKFj4QIXFxhkGzJY',
        emitido_em: horasAtras(1.5),
        emitido_por_id: operador,
      },
    ],
    movimentos_vale: [linhaVale('emissao', '25.00')],
  };
  const resgate = uuidv7();
  const f = fechamento(p, s, '100.00');
  await pushOk(p, [
    evento(p, 'caixa.aberto', a),
    evento(p, 'caixa.reforco', {
      movimentos_caixa: reforco,
      dinheiro_estimado_antes: '100.00',
      contagem_cedulas: null,
    }),
    evento(p, 'venda.finalizada', vDinheiro),
    evento(p, 'venda.finalizada', vDebito),
    evento(p, 'venda.finalizada', vCaderneta),
    evento(p, 'venda.finalizada', vAvarias, 3),
    evento(p, 'venda.finalizada', vCancelada),
    evento(p, 'venda.cancelada', cancelamento(p, s, vCancelada)),
    evento(p, 'venda.finalizada', vSemConta),
    evento(p, 'caixa.sangria', {
      movimentos_caixa: sangria,
      dinheiro_estimado_antes: '150.00',
      contagem_cedulas: null,
    }),
    evento(p, 'troca.registrada', troca),
    evento(p, 'vale.emitido', emitido),
    evento(p, 'vale.utilizado', {
      movimentos_vale: [linhaVale('utilizacao', '-25.00', resgate)],
      movimentos_caixa: [
        {
          ...movimento(p, s, 'devolucao_troca', '25.00', {
            observacao: 'Resgate do vale',
            autorizado_por_id: operador,
            ocorrido_em: horasAtras(1.25),
          }),
        },
      ],
      saldo_local_antes: '25.00',
    }),
    evento(p, 'caixa.fechado', f),
  ]);

  // Outro caixa, fechado sem vendas e conferido com R$ 5,00 a mais (a sobra da conferência).
  const p2 = await novoPonto();
  const a2 = abertura(p2, '0.00');
  const f2 = fechamento(p2, a2.sessoes_caixa.id, '0.00', [
    { forma: dinheiro, tipo: 'dinheiro', calculado: '0.00', digitado: '0.00' },
  ]);
  await pushOk(p2, [evento(p2, 'caixa.aberto', a2), evento(p2, 'caixa.fechado', f2)]);
  const d = await amb.http().get(`/api/sessoes-caixa/${a2.sessoes_caixa.id}`).set(bearer());
  expect(d.status, JSON.stringify(d.body)).toBe(200);
  const detalhe = d.body as SessaoCaixaDetalhe;
  const conf = await amb
    .http()
    .post(`/api/sessoes-caixa/${a2.sessoes_caixa.id}/conferir`)
    .set(bearer())
    .send({
      versao: null,
      formas: detalhe.formas.map((x) => ({ formaPagamentoId: x.formaPagamentoId, valorConferido: '5.00' })),
      observacao: '',
    });
  expect(conf.status, JSON.stringify(conf.body)).toBe(200);

  // O ERP: uma venda cancelada com a devolução pelo cofre e uma devolvida em parte (dinheiro e a prazo).
  const erpCancelada = await finalizarNoErp({
    itens: [{ produtoId: produto, quantidade: '1' }],
    pagamentos: [{ formaPagamentoId: dinheiro, valor: '10.00' }],
  });
  const canc = await amb.http().post(`/api/vendas/${erpCancelada}/cancelar`).set(bearer()).send({
    motivo: 'Cliente desistiu da compra na loja',
    confirmarAvisos: true,
    formaDevolucao: 'dinheiro_cofre',
  });
  expect(canc.status, JSON.stringify(canc.body)).toBe(200);
  const erpDevolvida = await finalizarNoErp({
    clienteId: cliente,
    itens: [{ produtoId: produto, quantidade: '5' }],
    pagamentos: [
      { formaPagamentoId: dinheiro, valor: '30.00' },
      { formaPagamentoId: caderneta, valor: '20.00', parcelas: 2 },
    ],
  });
  const devolucao = uuidv7();
  const dev = await amb
    .http()
    .post(`/api/vendas/${erpDevolvida}/devolucoes`)
    .set(bearer())
    .send({
      id: devolucao,
      motivo: 'Cliente desistiu da compra na loja',
      resolucao: 'dinheiro',
      itens: [{ itemVendaId: await itemDaVenda(erpDevolvida), quantidade: '4' }],
    });
  expect(dev.status, JSON.stringify(dev.body)).toBe(200);
  // A devolução de antes num dia anterior (o retroativo lança no dia dela na loja, nunca no de quem reprocessa).
  await consultar(
    emp.nomeBanco,
    `alter table trocas disable trigger tg_trocas_imutavel;
     update trocas set ocorrida_em = '${DIA_DEVOLUCAO}T15:00:00Z' where id = '${devolucao}';
     alter table trocas enable trigger tg_trocas_imutavel;`,
  );
  const caderneta3 = (quantidade: string, valor: string, parcelas: number) =>
    finalizarNoErp({
      clienteId: cliente,
      itens: [{ produtoId: produto, quantidade }],
      pagamentos: [{ formaPagamentoId: caderneta, valor, parcelas }],
    });
  // A caderneta de R$ 30,00 em 3 parcelas (a devolução de 1 un. vem depois de ligar, no primeiro teste).
  const erpAntes = await caderneta3('3', '30.00', 3);
  // A caderneta de R$ 20,00 em 2 parcelas, devolvida em 1 un. ainda com a integração desligada.
  const erpErro = await caderneta3('2', '20.00', 2);
  const devolucaoErro = await devolverNoErp(erpErro, '1');
  // A venda em dinheiro devolvida duas vezes pela conta escolhida no modal (que a loja desativa depois).
  reserva = await conta('Cofre reserva da Loja 1', 'caixa', loja);
  const erpReserva = await finalizarNoErp({
    itens: [{ produtoId: produto, quantidade: '2' }],
    pagamentos: [{ formaPagamentoId: dinheiro, valor: '20.00' }],
  });
  const devolucaoCancelada = await devolverNoErp(erpReserva, '1', { contaCorrenteDevolucaoId: reserva });
  const devolucaoCorrigida = await devolverNoErp(erpReserva, '1', { contaCorrenteDevolucaoId: reserva });
  await consultar(emp.nomeBanco, 'update contas_correntes set ativa = false where id = $1', [reserva]);

  Object.assign(passado, {
    sessao: s,
    fechamento: f.fechamentos_caixa.id,
    vDinheiro,
    vDebito,
    vCaderneta,
    vAvarias,
    vCancelada,
    vSemConta,
    sangria: sangria.id,
    abertura: a.movimentos_caixa[0]!.id,
    reforco: reforco.id,
    resgate,
    troca: troca.trocas.id,
    conferida: { sessao: a2.sessoes_caixa.id, fechamento: f2.fechamentos_caixa.id },
    erpCancelada,
    erpDevolvida,
    devolucao,
    erpAntes,
    devolucaoAntes: '',
    erpErro,
    devolucaoErro,
    erpReserva,
    devolucaoCancelada,
    devolucaoCorrigida,
  });
}, 180_000);

afterAll(async () => {
  await amb?.fechar();
});

describe('antes de ligar', () => {
  it('nada no financeiro; o estado mostra o checklist; a tarefa recusa com a integração desligada', async () => {
    expect(await contar('select count(*) as n from contas_financeiras')).toBe(0);
    expect(await contar('select count(*) as n from movimentos_conta_corrente')).toBe(0);
    const e = await estado();
    expect(e.ligada).toBe(false);
    expect(e.checklist.formas).toContainEqual({
      id: semConta,
      descricao: 'Débito da maquininha 2',
      faltas: ['Sem conta corrente'],
    });
    expect(e.checklist.lojasSemCaixaLoja).toEqual([]);
    expect(e.checklist.lojasSemDestinoSangria).toEqual([]);
    expect(e.checklist.chavesCongeladas.map((c) => c.chave)).toEqual([
      'financeiro.consolidar_vendas_quitadas',
      'financeiro.lanca_quebra_automatica',
    ]);
    expect(e.ultimaExecucao).toBeNull();
    const r = await pedir();
    expect(r.status, JSON.stringify(r.body)).toBe(422);
    expect(r.body.detalhes).toMatchObject({ codigo: 'integracao_desligada' });
  });
});

describe('gerar o financeiro do passado', () => {
  let primeiro: ResultadoRetroativoFinanceiro;

  it('liga; sem "Contas a receber: Criar", 403; uma tarefa por vez (409)', async () => {
    const liga = await amb
      .http()
      .put('/api/configuracoes')
      .set(bearer())
      .send({ lojaId: null, valores: { 'financeiro.integracao_ligada': true } });
    expect(liga.status, JSON.stringify(liga.body)).toBe(200);
    // Ligada e ainda sem o passado: a devolução online da caderneta de antes não acha parcela nenhuma (a lista vazia).
    passado.devolucaoAntes = await devolverNoErp(passado.erpAntes, '1');
    expect(await registrosDeAbatimento(passado.devolucaoAntes)).toEqual([
      { acao: 'criar', abatimentos: [], retroativo: null },
    ]);
    // O financeiro da caderneta do erro falha nesta execução (não é recusa de dado: entra em `erros`, sem alerta).
    await consultar(
      emp.nomeBanco,
      `create function teste_falha_financeiro_venda() returns trigger language plpgsql as $$
       begin
         if new.venda_id = '${passado.erpErro}'::uuid then
           raise exception 'falha simulada no financeiro da venda' using errcode = '0A000';
         end if;
         return new;
       end $$;
       create trigger teste_falha_financeiro_venda before insert on contas_financeiras
         for each row execute function teste_falha_financeiro_venda();`,
    );

    const [perfil] = await consultar<{ id: string }>(
      emp.nomeBanco,
      "insert into perfis (nome, descricao, chave_sistema) values ('so_config', 'teste', 'so_config') returning id",
    );
    for (const permissao of ['configuracoes.ver', 'configuracoes.editar'])
      await consultar(emp.nomeBanco, 'insert into perfis_permissoes (perfil_id, permissao) values ($1, $2)', [
        perfil!.id,
        permissao,
      ]);
    await criarUsuario(emp.nomeBanco, { login: 'so_config', perfil: 'so_config', lojas: [loja] });
    const soConfig = await amb.entrar(emp.codigo, 'so_config', SENHA_TESTE);
    expect((await pedir(soConfig)).status).toBe(403);
    const est = await amb.http().get('/api/financeiro/integracao').set(bearer(soConfig));
    expect(est.status).toBe(200);

    const r = await pedir();
    expect(r.status, JSON.stringify(r.body)).toBe(202);
    const outra = await pedir();
    expect(outra.status, JSON.stringify(outra.body)).toBe(409);
    expect(outra.body.detalhes).toMatchObject({ codigo: 'reprocessamento_em_andamento' });
    await amb.servicos.tarefas.executar(emp.empresaId, r.body.tarefaId);
    const [t] = await consultar<{
      status: string;
      erro: string | null;
      resultado: ResultadoRetroativoFinanceiro;
    }>(emp.nomeBanco, 'select status, erro, resultado from tarefas where id = $1 and tipo = $2', [
      r.body.tarefaId,
      TAREFA_REPROCESSAR_FINANCEIRO,
    ]);
    expect(t, JSON.stringify(t)).toMatchObject({ status: 'concluida', erro: null });
    primeiro = t!.resultado;
    expect(primeiro.erros, JSON.stringify(primeiro.erros)).toEqual([
      { fase: 'vendas', documentoId: passado.erpErro, mensagem: expect.any(String) },
    ]);
    expect(primeiro.modo).toBe('gerar');
    expect(primeiro.lotes).toBeGreaterThan(0);
    expect(primeiro.trava.p95).not.toBeNull();
    // 6 do caixa e 5 do ERP; a do débito sem conta fica pendente, e a caderneta do erro, em `erros`.
    expect(primeiro.fases.vendas).toMatchObject({ documentos: 11, pendentes: 1, erros: 1 });
    expect(primeiro.fases.sessoes.gerados).toBe(1);
    // A abertura, o reforço, a sangria e a de fechamento.
    expect(primeiro.fases.movimentos).toMatchObject({ documentos: 4, gerados: 4, erros: 0 });
    // Geradas a devolução de antes e a online da lista vazia; pendentes a da venda com erro (sem as parcelas) e as
    // duas da conta inativa.
    expect(primeiro.fases.devolucoes).toMatchObject({ documentos: 5, gerados: 2, pendentes: 3, erros: 0 });
    expect(primeiro.fases.trocas).toMatchObject({ documentos: 1, gerados: 1 });
    expect(primeiro.fases.resgates).toMatchObject({ documentos: 1, gerados: 1 });
    expect(primeiro.fases.conferencias).toMatchObject({ documentos: 1, gerados: 1 });
    // O estado mostra a execução, com quem pediu.
    const e = await estado();
    expect(e.ligada).toBe(true);
    expect(e.ultimaExecucao).toMatchObject({ status: 'concluida', usuarioNome: 'ANA FINANCEIRO' });

    // Os erros por documento (da empresa inteira, sem a loja) só para quem vê todas as lojas (decisão 330, a revisão
    // de segurança do PR-35), no estado e nas rotas genéricas de tarefas; as contagens ficam.
    expect(e.ultimaExecucao!.resultado!.erros).toEqual(primeiro.erros);
    const doPedido = await amb.http().get(`/api/tarefas/${r.body.tarefaId}`).set(bearer(tokenFinanceiro));
    expect(doPedido.status, JSON.stringify(doPedido.body)).toBe(200);
    expect(doPedido.body.resultado).toEqual(primeiro);
    const estLoja = await amb.http().get('/api/financeiro/integracao').set(bearer(soConfig));
    expect(estLoja.status, JSON.stringify(estLoja.body)).toBe(200);
    const daLoja = (estLoja.body as EstadoIntegracaoFinanceira).ultimaExecucao!.resultado!;
    expect(daLoja.erros).toEqual([]);
    expect(daLoja.fases).toEqual(primeiro.fases);
    // Quem pediu e só vê uma loja: um gerar forjado (gravado direto na tabela) com o erro de um documento de outra
    // loja não o mostra pelo `GET /tarefas`. O perfil tem as permissões do `POST /financeiro/integracao/reprocessar`
    // só para representar quem poderia ter pedido o gerar: a regra do corte olha apenas as lojas da sessão, e as rotas
    // de tarefas não pedem permissão. A tarefa sai no `finally`, antes de qualquer leitura do estado da integração.
    const [perfilGera] = await consultar<{ id: string }>(
      emp.nomeBanco,
      "insert into perfis (nome, descricao, chave_sistema) values ('gera_loja', 'teste', 'gera_loja') returning id",
    );
    for (const permissao of ['configuracoes.ver', 'configuracoes.editar', 'contas_receber.criar'])
      await consultar(emp.nomeBanco, 'insert into perfis_permissoes (perfil_id, permissao) values ($1, $2)', [
        perfilGera!.id,
        permissao,
      ]);
    const geraLoja = await criarUsuario(emp.nomeBanco, {
      login: 'gera_loja',
      perfil: 'gera_loja',
      lojas: [loja],
    });
    const tokenGeraLoja = await amb.entrar(emp.codigo, 'gera_loja', SENHA_TESTE);
    const forjado = {
      ...primeiro,
      erros: [{ fase: 'vendas', documentoId: uuidv7(), mensagem: 'erro da loja 9' }],
    };
    const [tarefaForjada] = await consultar<{ id: string }>(
      emp.nomeBanco,
      `insert into tarefas (tipo, status, parametros, progresso_pct, resultado, usuario_id, concluida_em)
         values ($1, 'concluida', '{"modo":"gerar"}', 100, $2, $3, now())
       returning id`,
      [TAREFA_REPROCESSAR_FINANCEIRO, JSON.stringify(forjado), geraLoja],
    );
    try {
      const porId = await amb.http().get(`/api/tarefas/${tarefaForjada!.id}`).set(bearer(tokenGeraLoja));
      expect(porId.status, JSON.stringify(porId.body)).toBe(200);
      const lista = await amb.http().get('/api/tarefas').set(bearer(tokenGeraLoja));
      expect(lista.status, JSON.stringify(lista.body)).toBe(200);
      const naLista = (lista.body as { itens: { id: string; resultado: unknown }[] }).itens.find(
        (t) => t.id === tarefaForjada!.id,
      );
      for (const visto of [porId.body.resultado, naLista?.resultado]) {
        expect(visto).toMatchObject({ modo: 'gerar', erros: [], fases: primeiro.fases });
        expect(JSON.stringify(visto)).not.toContain('erro da loja 9');
      }
    } finally {
      await consultar(emp.nomeBanco, 'delete from tarefas where id = $1', [tarefaForjada!.id]);
    }
  });

  it('a caderneta vencida nasce Atrasada, da pessoa, com o crédito dela refeito', async () => {
    const parcelas = await contasDoPagamento(passado.vCaderneta.vendas.id);
    expect(parcelas.map((x) => [x.tipo, x.origem, x.valor, x.situacao, x.vencimento])).toEqual([
      ['receber', 'venda', '20.00', 'em_aberto', '2026-11-27'],
      ['receber', 'venda', '20.00', 'em_aberto', '2026-12-20'],
    ]);
    const l = await amb
      .http()
      .get(`/api/contas-receber?pessoaId=${cliente}&todosVencimentos=true&situacoes=todas&tamanho=todos`)
      .set(bearer());
    expect(l.status, JSON.stringify(l.body)).toBe(200);
    const daVenda = (l.body as ListagemContas).itens.filter(
      (x) => x.vendaId === passado.vCaderneta.vendas.id,
    );
    expect(daVenda.map((x) => x.situacaoExibida)).toEqual(['atrasada', 'atrasada']);
    const [saldo] = await consultar<{ aberto: string; vencido: string }>(
      emp.nomeBanco,
      'select saldo_aberto::text as aberto, saldo_vencido::text as vencido from saldos_credito_pessoas where pessoa_id = $1',
      [cliente],
    );
    expect(Number(saldo!.aberto)).toBeGreaterThanOrEqual(40);
    expect(Number(saldo!.vencido)).toBeGreaterThanOrEqual(40);
  });

  it('o débito vira a receber da adquirente; a baixa interna v3, a despesa quitada; a sessão consolida o dinheiro', async () => {
    expect((await contasDoPagamento(passado.vDebito.vendas.id)).map((x) => [x.tipo, x.valor])).toEqual([
      ['receber', '20.00'],
    ]);
    expect(await contasDe('baixa_interna', passado.vAvarias.vendas.id)).toEqual([
      expect.objectContaining({ tipo: 'pagar', situacao: 'quitada' }),
    ]);
    const daSessao = await contasDe('sessao_caixa', passado.sessao);
    expect(daSessao.length).toBeGreaterThan(0);
    // A venda cancelada entra na consolidação e o estorno dela sai depois (o original e o estorno juntos).
    expect(await contasDe('estorno_venda', passado.vCancelada.vendas.id)).toEqual([
      expect.objectContaining({ valor_total: '10.00', situacao: 'quitada' }),
    ]);
  });

  it('a abertura, o reforço, a sangria, a troca e o resgate movem as contas correntes no dia deles; a conferência lança a sobra com quem pediu', async () => {
    expect(await movimentosDe(passado.sangria)).toEqual([
      expect.objectContaining({ conta_corrente_id: caixaLoja, natureza: 'saida', valor: '20.00', data: DIA }),
      expect.objectContaining({ conta_corrente_id: cofre, natureza: 'entrada', valor: '20.00', data: DIA }),
    ]);
    const abertura = await movimentosDe(passado.abertura);
    expect(abertura).toContainEqual(
      expect.objectContaining({ conta_corrente_id: caixaLoja, natureza: 'entrada', valor: '100.00' }),
    );
    const reforco = await movimentosDe(passado.reforco);
    expect(reforco).toContainEqual(
      expect.objectContaining({ conta_corrente_id: caixaLoja, natureza: 'entrada', valor: '50.00' }),
    );
    // O dia operacional da sessão, nunca o de quem reprocessa.
    expect([...abertura, ...reforco].map((m) => m.data)).toEqual([...abertura, ...reforco].map(() => DIA));
    expect(await movimentosDe(passado.troca)).toEqual([
      expect.objectContaining({ conta_corrente_id: caixaLoja, natureza: 'saida', valor: '10.00', data: DIA }),
    ]);
    // O resgate do vale em dinheiro: a saída da "Caixa – loja" com o movimento do vale como documento.
    expect(await movimentosDe(passado.resgate)).toEqual([
      {
        conta_corrente_id: caixaLoja,
        natureza: 'saida',
        valor: '25.00',
        origem: 'devolucao',
        data: DIA,
      },
    ]);
    expect(await contasDe('fechamento_caixa', passado.conferida.fechamento)).toEqual([
      expect.objectContaining({ valor_total: '5.00' }),
    ]);
    const [c] = await consultar<{ conta_financeira_id: string | null; atualizado_por_id: string }>(
      emp.nomeBanco,
      'select conta_financeira_id, atualizado_por_id from conferencias_caixa where fechamento_id = $1',
      [passado.conferida.fechamento],
    );
    expect(c!.conta_financeira_id).not.toBeNull();
    // Decisão 326: a versão da conferência sobe com quem pediu a tarefa.
    expect(c!.atualizado_por_id).toBe(financeiro);
  });

  it('o ERP: a cancelada com o original e o estorno; a devolução sai do cofre e abate o a prazo, com o marcador', async () => {
    expect(await contasDe('estorno_venda', passado.erpCancelada)).toEqual([
      expect.objectContaining({ valor_total: '10.00', situacao: 'quitada' }),
    ]);
    // No dia da devolução na loja (recuado), não no de hoje.
    expect(await movimentosDe(passado.devolucao)).toEqual([
      expect.objectContaining({
        conta_corrente_id: cofre,
        natureza: 'saida',
        origem: 'devolucao',
        data: DIA_DEVOLUCAO,
      }),
    ]);
    expect(await aPrazoDe(passado.erpDevolvida)).toContain('cancelada');
    const [m] = await consultar<{ depois: { retroativo: boolean; financeiro: { abatimentos: unknown[] } } }>(
      emp.nomeBanco,
      "select depois from auditoria where entidade = 'trocas' and registro_id = $1 and acao = 'editar'",
      [passado.devolucao],
    );
    expect(m!.depois.retroativo).toBe(true);
    expect(m!.depois.financeiro.abatimentos.length).toBeGreaterThan(0);
  });

  it('a devolução online da caderneta de antes (a lista vazia): o retroativo gera as parcelas e abate depois', async () => {
    // As 3 parcelas de R$ 10,00, a última cancelada pelo R$ 10,00 devolvido: o cliente deve R$ 20,00, como no online.
    expect(await aPrazoDe(passado.erpAntes)).toEqual(['em_aberto', 'em_aberto', 'cancelada']);
    expect(await registrosDeAbatimento(passado.devolucaoAntes)).toEqual([
      { acao: 'criar', abatimentos: [], retroativo: null },
      {
        acao: 'editar',
        abatimentos: [expect.objectContaining({ tipo: 'cancelada', valor: '10.00' })],
        retroativo: true,
      },
    ]);
  });

  it('a venda com erro: a devolução dela fica sem marcador; corrigido, a próxima execução gera e abate', async () => {
    expect(await aPrazoDe(passado.erpErro)).toEqual([]);
    expect(await registrosDeAbatimento(passado.devolucaoErro)).toEqual([]);
    await consultar(
      emp.nomeBanco,
      `drop trigger teste_falha_financeiro_venda on contas_financeiras;
       drop function teste_falha_financeiro_venda();`,
    );
    const r = await gerarPeloComando();
    expect(r.erros).toEqual([]);
    expect(r.fases.vendas).toMatchObject({ gerados: 1, erros: 0 });
    expect(r.fases.devolucoes).toMatchObject({ gerados: 1, pendentes: 2 });
    expect(await aPrazoDe(passado.erpErro)).toEqual(['em_aberto', 'cancelada']);
    expect(await registrosDeAbatimento(passado.devolucaoErro)).toEqual([
      {
        acao: 'editar',
        abatimentos: [expect.objectContaining({ tipo: 'cancelada', valor: '10.00' })],
        retroativo: true,
      },
    ]);
  });

  it('a forma sem conta corrente: a venda pendente, com o FINANCEIRO_PENDENTE aberto', async () => {
    expect(await contasDoPagamento(passado.vSemConta.vendas.id)).toEqual([]);
    expect(await alertaAberto(`financeiro_pendente:${passado.vSemConta.vendas.id}`)).toBe(true);
  });

  it('rodar de novo (pela tarefa e pelo comando) não grava nada', async () => {
    const antes = await retrato();
    const segundo = await gerarPelaTarefa();
    expect(gerados(segundo), JSON.stringify(segundo.fases)).toBe(0);
    expect(segundo.erros).toEqual([]);
    expect(segundo.fases.vendas.pendentes).toBe(1);
    expect(segundo.fases.devolucoes.pendentes).toBe(2);
    expect(await retrato()).toEqual(antes);
    const terceiro = await gerarPeloComando({ tamanhoLote: 3 });
    expect(gerados(terceiro), JSON.stringify(terceiro.fases)).toBe(0);
    expect(terceiro.lotes).toBeGreaterThan(segundo.lotes);
    expect(await retrato()).toEqual(antes);
  });

  it('corrigida a forma, a próxima execução gera a venda pendente e fecha o alerta', async () => {
    await consultar(emp.nomeBanco, 'update formas_pagamento set conta_corrente_id = $1 where id = $2', [
      banco,
      semConta,
    ]);
    expect((await estado()).checklist.formas.map((f) => f.id)).not.toContain(semConta);
    const r = await gerarPelaTarefa();
    expect(r.fases.vendas).toMatchObject({ gerados: 1, pendentes: 0 });
    expect(r.pendentesFechados).toBeGreaterThanOrEqual(1);
    expect(await alertaAberto(`financeiro_pendente:${passado.vSemConta.vendas.id}`)).toBe(false);
    expect((await contasDoPagamento(passado.vSemConta.vendas.id)).map((x) => [x.valor, x.situacao])).toEqual([
      ['15.00', 'em_aberto'],
    ]);
  });

  it('a devolução da conta inativa: o alerta da devolução; a cancelada fecha o dela, a corrigida é lançada', async () => {
    const chave = (id: string) => `financeiro_pendente_devolucao:${id}`;
    expect(await alertaAberto(chave(passado.devolucaoCancelada))).toBe(true);
    expect(await alertaAberto(chave(passado.devolucaoCorrigida))).toBe(true);
    expect(await movimentosDe(passado.devolucaoCorrigida)).toEqual([]);
    // Cancelada, a devolução sai da lista do retroativo: o cancelamento fecha o alerta dela.
    await cancelarDevolucao(passado.erpReserva, passado.devolucaoCancelada);
    expect(await alertaAberto(chave(passado.devolucaoCancelada))).toBe(false);
    const [cancelar] = await consultar<{ depois: { financeiro?: { pendente_fechado?: boolean } } }>(
      emp.nomeBanco,
      "select depois from auditoria where entidade = 'trocas' and registro_id = $1 and acao = 'cancelar'",
      [passado.devolucaoCancelada],
    );
    expect(cancelar!.depois.financeiro).toEqual({ pendente_fechado: true });
    // Reativada a conta, a próxima execução lança a outra e fecha o alerta dela.
    await consultar(emp.nomeBanco, 'update contas_correntes set ativa = true where id = $1', [reserva]);
    const r = await gerarPeloComando();
    expect(r.erros).toEqual([]);
    expect(r.fases.devolucoes).toMatchObject({ gerados: 1, pendentes: 0 });
    expect(r.pendentesFechados).toBeGreaterThanOrEqual(1);
    expect(await alertaAberto(chave(passado.devolucaoCorrigida))).toBe(false);
    expect(await movimentosDe(passado.devolucaoCorrigida)).toEqual([
      expect.objectContaining({ conta_corrente_id: reserva, natureza: 'saida', valor: '10.00' }),
    ]);
  });

  it('a devolução já lançada online na conta padrão não acusa pendência depois de mudar o destino da sangria', async () => {
    const vendaId = await finalizarNoErp({
      itens: [{ produtoId: produto, quantidade: '1' }],
      pagamentos: [{ formaPagamentoId: dinheiro, valor: '10.00' }],
    });
    const devolucao = await devolverNoErp(vendaId, '1');
    expect(await movimentosDe(devolucao)).toEqual([
      expect.objectContaining({ conta_corrente_id: cofre, natureza: 'saida', valor: '10.00' }),
    ]);
    const cofre2 = await idDe(
      `insert into contas_correntes (descricao, tipo, loja_id, data_saldo)
         values ('Cofre novo da Loja 1', 'caixa', $1, '2020-01-01') returning id`,
      [loja],
    );
    const destino = (conta: string) =>
      consultar(
        emp.nomeBanco,
        `update configuracoes set valor = to_jsonb($2::text)
          where escopo = 'loja' and loja_id = $1 and chave = 'financeiro.conta_destino_sangria'`,
        [loja, conta],
      );
    await destino(cofre2);
    try {
      const antes = await retrato();
      const r = await gerarPeloComando();
      expect(r.erros).toEqual([]);
      expect(r.fases.devolucoes.pendentes).toBe(0);
      expect(gerados(r), JSON.stringify(r.fases)).toBe(0);
      expect(await alertaAberto(`financeiro_pendente_devolucao:${devolucao}`)).toBe(false);
      expect(await retrato()).toEqual(antes);
    } finally {
      await destino(cofre);
    }
  });

  it('um evento do caixa que chega durante um lote espera o commit dele e não duplica (a trava por lote)', async () => {
    const p = await novoPonto();
    const a = abertura(p, '0.00');
    await pushOk(p, [evento(p, 'caixa.aberto', a)]);
    const novo = venda(p, a.sessoes_caixa.id, [
      {
        forma: debito,
        tipo: 'cartao_debito',
        valor: '20.00',
        extra: { nsu: '111222', bandeira_nome: 'VISA' },
      },
    ]);
    // O push parado na 7300001 que outra transação segura.
    const esperandoATrava = async () =>
      (await contar(
        `select count(*) as n from pg_locks
          where locktype = 'advisory' and not granted and objid = 7300001 and objsubid = 1
            and database = (select oid from pg_database where datname = current_database())`,
      )) > 0;
    let push: Promise<void> | null = null;
    let erroDoPush: unknown = null;
    let fimDoPush: number | null = null;
    let commitDoLote: number | null = null;
    let esperou = false;
    const r = await gerarPeloComando({
      tamanhoLote: 1,
      envolverLote: (executar) => async (fn) => {
        const primeiro = push === null;
        const saida = await executar(async (tx) => {
          const v = await fn(tx);
          if (primeiro) {
            // Dispara o push de dentro do primeiro lote, sem esperar por ele, e segura o lote até o push parar na trava.
            push = pushOk(p, [evento(p, 'venda.finalizada', novo)]).then(
              () => {
                fimDoPush = performance.now();
              },
              (e: unknown) => {
                erroDoPush = e;
                fimDoPush = performance.now();
              },
            );
            for (let i = 0; i < 200 && fimDoPush === null && !esperou; i++) {
              esperou = await esperandoATrava();
              if (!esperou) await new Promise((ok) => setTimeout(ok, 50));
            }
          }
          return v;
        });
        if (primeiro) commitDoLote = performance.now();
        return saida;
      },
    });
    await push;
    expect(erroDoPush).toBeNull();
    expect(esperou).toBe(true);
    // O push só terminou depois do commit do lote.
    expect(fimDoPush!).toBeGreaterThan(commitDoLote!);
    expect(r.erros).toEqual([]);
    // A venda nova ganhou o financeiro no push; o retroativo a viu depois (id maior) e não gravou outra.
    expect((await contasDoPagamento(novo.vendas.id)).map((x) => x.valor)).toEqual(['20.00']);
    expect(gerados(r)).toBe(0);
  });

  it('o cancelamento da devolução desfaz o abatimento que o retroativo gravou', async () => {
    expect(await aPrazoDe(passado.erpDevolvida)).toContain('cancelada');
    await cancelarDevolucao(passado.erpDevolvida, passado.devolucao);
    expect(await aPrazoDe(passado.erpDevolvida)).not.toContain('cancelada');
    // A do `criar` com a lista vazia e o marcador do retroativo: desfaz pelos dois registros juntos.
    await cancelarDevolucao(passado.erpAntes, passado.devolucaoAntes);
    expect(await aPrazoDe(passado.erpAntes)).toEqual(['em_aberto', 'em_aberto', 'em_aberto']);
    // O retroativo depois do cancelamento não abate de novo (a devolução cancelada sai da lista).
    const antes = await retrato();
    expect(gerados(await gerarPeloComando())).toBe(0);
    expect(await retrato()).toEqual(antes);
  });
});
