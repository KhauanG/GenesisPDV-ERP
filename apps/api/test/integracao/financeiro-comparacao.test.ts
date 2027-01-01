/**
 * A comparação automática do financeiro (Fase 4, F4-B19b; ERP 14.10; README da API › decisão 328): com
 * `financeiro.integracao_ligada` desde o começo, uma massa de eventos pelo push real e pelas rotas do ERP (vendas v1, v2
 * e v3 de dois caixas, a venda do ERP, cancelamentos antes e depois do fechamento e nas duas ordens, o "Cancelar e
 * refazer", a devolução pelo ERP em dinheiro e a prazo, a troca em dinheiro, a abertura que zera o caixa e a troca de
 * turno, sangria, reforço cancelado, fechamento, a venda que chega depois do fechamento, a conferência refeita e a
 * baixa interna) grava o financeiro online; o retrato normalizado dele (o conjunto da `comparacao.ts`, com o `estado`:
 * a situação das parcelas, os estornos e os vínculos; os saldos das contas correntes; as projeções do crédito das
 * pessoas) é guardado. Aí o financeiro é apagado, o "Gerar o financeiro do passado" roda, e o retrato tem de sair igual;
 * o "Conferir" não acha diferença nenhuma, nem antes nem depois (e, com o financeiro apagado, só o que falta). Também: a
 * diferença forjada que o conferir acha (e o Exportar leva), quem a vê (as permissões e as lojas), a conta corrente
 * inativa (`pendente`, com uma chave por documento), o estorno incompleto (`a_fazer`), a recusa sem as permissões (na
 * rota e na tarefa), a trava cedida à migração que espera e a chave congelada que recusa a troca de `por_sessao` para
 * `por_venda` no meio do caminho.
 *
 * **Os triggers de imutável (migração 0036).** As contas, parcelas, baixas e movimentos do financeiro não se apagam
 * nem se alteram fora do núcleo (os `tg_*_imutavel` e as FKs da 0036). Para apagar o financeiro como se a integração
 * nunca tivesse rodado, o teste usa uma conexão com `session_replication_role = replica` (o papel `genesis` dos testes
 * é superusuário), que desliga os triggers e as FKs só nessa sessão: apaga as quatro tabelas, devolve o `saldo_atual`
 * das contas correntes ao `saldo_inicial`, limpa os vínculos (`pagamentos_venda.conta_financeira_id`,
 * `movimentos_caixa.movimento_conta_corrente_id`, `conferencias_caixa.conta_financeira_id`), as projeções do crédito,
 * os alertas `FINANCEIRO_PENDENTE` e os registros `financeiro.abatimentos` da auditoria das devoluções (o retroativo os
 * refaz). O mesmo banco (e não um segundo, gravado só pelo retroativo) para os ids dos documentos serem os mesmos: as
 * chaves normalizadas são por documento de origem, e as das contas e movimentos gerados mudam de id de um lado para o
 * outro. A diferença forjada também entra pela conexão `replica` (uma parcela com o vencimento mudado), e sai no fim.
 *
 * **As exceções da normalização** (decisão 328) que esta massa exercita: a conferência refeita (o líquido da quebra), a
 * venda que chega depois do fechamento (a complementar somada na sessão), o "Cancelar e refazer" (a chave do pagamento
 * vivo), o reforço cancelado (o líquido zero) e o a prazo abatido pela devolução (as parcelas no original). E a lacuna
 * conhecida do cancelamento duplo (o ERP depois o caixa, com o dinheiro devolvido também da gaveta): o `estorno_venda`
 * do caixa não guarda a venda, então o retroativo não refaz a saída da "Caixa – loja" dessa linha, e o conferir não a
 * confere (fica de fora dos dois lados, na leitura do gravado). Os testes dependem da ordem do arquivo.
 */
import { createHash, generateKeyPairSync, type KeyObject } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
  CODIGO_CHAVE_CONGELADA,
  CONTRATOS_EVENTOS,
  ESTORNOS_COM_MOVIMENTO_CAIXA,
  jcs,
  respostaPushSchema,
  VERSAO_PDV_LE_STATUS_VENDA,
  type Ativar,
  type EstadoIntegracaoFinanceira,
  type ResultadoConferenciaFinanceiro,
  type ResultadoRetroativoFinanceiro,
  type SessaoCaixaDetalhe,
} from '@genesis/shared';
import { drizzle, type NodePgClient } from 'drizzle-orm/node-postgres';
import { uuidv7 } from 'uuidv7';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { lerLinhasGravadas, normalizar } from '../../src/financeiro/integracao/comparacao.js';
import {
  conferirFinanceiro,
  leitorConferenciaDoCliente,
  MENSAGEM_CONFERIR_CEDEU,
} from '../../src/financeiro/integracao/retroativo.js';
import type { DbEmpresa } from '../../src/tenancy/tenancy.js';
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
const DIA = '2026-12-29';

let amb: Ambiente;
let emp: EmpresaTeste;
let loja: string;
let tokenAdmin: string;
let operador: string;
let dinheiro: string;
let pix: string;
let debito: string;
let caderneta: string;
let avarias: string;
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

const idDe = async (texto: string, params: unknown[] = []) =>
  ((await consultar<{ id: string }>(emp.nomeBanco, texto, params))[0] as { id: string }).id;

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

/** O terminal em dia (o ERP cancela a venda do caixa só com ele lendo o status da venda, F3-B29). */
const terminalEmDia = (p: Ponto) =>
  consultar(
    emp.nomeBanco,
    `update terminais set ultimo_contato_em = now(), eventos_pendentes = 0, versao_app = $2,
            vendas_cancelamento_pendente = '{}'::uuid[]
      where id = $1`,
    [p.terminal, VERSAO_PDV_LE_STATUS_VENDA],
  );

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
      aberta_em: horasAtras(6),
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

interface FormaContada {
  forma: string;
  tipo: string;
  calculado: string;
  digitado: string;
}

/** O fechamento (zera o caixa, com a sangria de fechamento) ou a troca de turno (deixa o `valorCaixa`). */
function fechamento(
  p: Ponto,
  sessao: string,
  opcoes: {
    tipo?: 'fechamento' | 'troca_turno';
    sangria?: string;
    valorCaixa?: string;
    formas?: FormaContada[];
  } = {},
) {
  const tipo = opcoes.tipo ?? 'fechamento';
  const zera = tipo === 'fechamento';
  const sangria = opcoes.sangria ?? '0.00';
  const formas = opcoes.formas ?? [];
  const id = uuidv7();
  const soma = (campo: 'calculado' | 'digitado') =>
    (formas.reduce((s, f) => s + Math.round(Number(f[campo]) * 100), 0) / 100).toFixed(2);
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
      valor_caixa: opcoes.valorCaixa ?? '0.00',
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

function venda(p: Ponto, sessao: string, pagamentos: PagamentoTeste[], clienteId: string | null = null) {
  const id = uuidv7();
  const numero = ++p.venda;
  const finalizada = horasAtras(3);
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

const emDinheiro = (valor: string): PagamentoTeste => ({ forma: dinheiro, tipo: 'dinheiro', valor });
const emPix = (valor: string): PagamentoTeste => ({ forma: pix, tipo: 'pix', valor });
const noDebito = (valor: string): PagamentoTeste => ({
  forma: debito,
  tipo: 'cartao_debito',
  valor,
  extra: { nsu: '654321', bandeira_nome: 'VISA' },
});

/** O estorno "no meio original" de cada forma (o dinheiro devolvido da gaveta; o cartão na maquininha). */
const ESTORNO_NO_MEIO: Record<string, string> = {
  dinheiro: 'dinheiro_devolvido',
  pix: 'pix_devolucao_manual',
  cartao_debito: 'pos_cancelado_na_maquininha',
  crediario: 'credito_cancelado',
};
const COM_MOVIMENTO: readonly string[] = ESTORNOS_COM_MOVIMENTO_CAIXA;

/**
 * `venda.cancelada` na sessão dada: o `estorno` de cada pagamento e uma linha `estorno_venda` por forma dos efetivados
 * (o dinheiro devolvido sai da gaveta; o cartão cancelado na maquininha vai na forma dele).
 */
function cancelamento(p: Ponto, sessao: string, v: Venda, estorno?: string) {
  const canceladaEm = agora();
  const pagamentos = v.pagamentos_venda.map((pg) => ({
    id: pg.id,
    status: 'estornado',
    estorno: estorno ?? ESTORNO_NO_MEIO[pg.tipo_forma]!,
  }));
  const porForma = new Map<string, number>();
  v.pagamentos_venda.forEach((pg, n) => {
    const e = pagamentos[n]!.estorno;
    if (!COM_MOVIMENTO.includes(e)) return;
    const forma = e === 'devolvido_em_dinheiro' ? dinheiro : pg.forma_pagamento_id;
    porForma.set(forma, (porForma.get(forma) ?? 0) + Math.round(Number(pg.valor) * 100));
  });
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
    pagamentos_venda: pagamentos,
    movimentos_caixa: [...porForma].map(([forma, centavos]) =>
      movimento(p, sessao, 'estorno_venda', (centavos / 100).toFixed(2), {
        forma_pagamento_id: forma,
        observacao: `Estorno da venda ${v.vendas.numero_exibicao}`,
        autorizado_por_id: operador,
        ocorrido_em: canceladaEm,
      }),
    ),
    transacoes_tef: [],
  };
}

/** A troca de 1 un. do item da venda (R$ 10,00) em dinheiro da gaveta. */
function trocaEmDinheiro(p: Ponto, sessao: string, v: Venda) {
  const id = uuidv7();
  const ocorrida = horasAtras(2);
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
      movimento(p, sessao, 'devolucao_troca', '10.00', {
        id: movimentoCaixaId,
        observacao: 'Devolução da troca',
        autorizado_por_id: operador,
        ocorrido_em: ocorrida,
        troca_id: id,
      }),
    ],
  };
}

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

const cancelarNoErp = (vendaId: string, corpo: Payload) =>
  amb
    .http()
    .post(`/api/vendas/${vendaId}/cancelar`)
    .set(bearer())
    .send({ motivo: 'Cliente desistiu da compra na loja', confirmarAvisos: true, ...corpo });

const itemDaVenda = (vendaId: string) =>
  idDe('select id from itens_venda where venda_id = $1 and excluido_em is null order by sequencia limit 1', [
    vendaId,
  ]);

const conferirSessao = async (sessao: string, valor: string) => {
  const d = await amb.http().get(`/api/sessoes-caixa/${sessao}`).set(bearer());
  expect(d.status, JSON.stringify(d.body)).toBe(200);
  const detalhe = d.body as SessaoCaixaDetalhe;
  const r = await amb
    .http()
    .post(`/api/sessoes-caixa/${sessao}/conferir`)
    .set(bearer())
    .send({
      versao: detalhe.conferencia?.versao ?? null,
      formas: detalhe.formas.map((f) => ({ formaPagamentoId: f.formaPagamentoId, valorConferido: valor })),
      observacao: '',
    });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
};

const estado = async (token = tokenAdmin) => {
  const r = await amb.http().get('/api/financeiro/integracao').set(bearer(token));
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body as EstadoIntegracaoFinanceira;
};

/** Um usuário com um perfil só dele (`teste_<login>`), com estas permissões e estas lojas; devolve o token. */
async function usuarioCom(login: string, permissoes: readonly string[], lojas: string[]): Promise<string> {
  const [perfil] = await consultar<{ id: string }>(
    emp.nomeBanco,
    "insert into perfis (nome, descricao, chave_sistema) values ($1, 'teste', $2) returning id",
    [login, `teste_${login}`],
  );
  for (const p of permissoes)
    await consultar(emp.nomeBanco, 'insert into perfis_permissoes (perfil_id, permissao) values ($1, $2)', [
      perfil!.id,
      p,
    ]);
  await criarUsuario(emp.nomeBanco, { login, perfil: `teste_${login}`, lojas });
  return amb.entrar(emp.codigo, login, SENHA_TESTE);
}

async function executarTarefa<R>(
  rota: 'reprocessar' | 'conferir',
  token = tokenAdmin,
): Promise<{ id: string; r: R }> {
  const p = await amb.http().post(`/api/financeiro/integracao/${rota}`).set(bearer(token)).send({});
  expect(p.status, JSON.stringify(p.body)).toBe(202);
  await amb.servicos.tarefas.executar(emp.empresaId, p.body.tarefaId);
  const [t] = await consultar<{ status: string; erro: string | null; resultado: R }>(
    emp.nomeBanco,
    'select status, erro, resultado from tarefas where id = $1',
    [p.body.tarefaId],
  );
  expect(t, JSON.stringify(t)).toMatchObject({ status: 'concluida', erro: null });
  return { id: p.body.tarefaId as string, r: t!.resultado };
}

const conferirPelaTarefa = () => executarTarefa<ResultadoConferenciaFinanceiro>('conferir');
const gerarPelaTarefa = async () => (await executarTarefa<ResultadoRetroativoFinanceiro>('reprocessar')).r;

/** O conferir pelo caminho do comando (`db:reprocessar-financeiro --conferir`: a role dona, uma transação só leitura). */
async function conferirPeloComando(): Promise<ResultadoConferenciaFinanceiro> {
  const c = await conectar(emp.nomeBanco);
  try {
    return await conferirFinanceiro({ ler: leitorConferenciaDoCliente(c) });
  } finally {
    await c.end();
  }
}

/** Roda SQL com os triggers e as FKs desligados só nesta conexão (ver o cabeçalho). */
async function comoReplica(texto: string): Promise<void> {
  const c = await conectar(emp.nomeBanco);
  try {
    await c.query('set session_replication_role = replica');
    await c.query(texto);
  } finally {
    await c.end();
  }
}

/**
 * O retrato do financeiro: o conjunto normalizado (o conteúdo e o estado de cada item), os saldos das contas correntes
 * e as projeções do crédito das pessoas. O online e o retroativo têm de dar o mesmo.
 */
async function retrato() {
  const c = await conectar(emp.nomeBanco);
  try {
    const db = drizzle(c as unknown as NodePgClient) as unknown as DbEmpresa;
    const linhas = await lerLinhasGravadas(db);
    const conjunto = normalizar(linhas.contas, linhas.movimentos, {
      vendaDoPagamento: linhas.vendaDoPagamento,
    });
    const itens = Object.fromEntries(
      [...conjunto.values()]
        .sort((a, b) => (a.chave < b.chave ? -1 : 1))
        .map((i) => [
          i.chave,
          {
            valor: i.valor,
            conteudo: JSON.parse(i.conteudo) as unknown,
            estado: JSON.parse(i.estado) as unknown,
          },
        ]),
    );
    const saldos = (
      await c.query<{ descricao: string; saldo: string }>(
        'select descricao, saldo_atual::text as saldo from contas_correntes order by descricao',
      )
    ).rows;
    const credito = (
      await c.query<Payload>(
        `select pessoa_id, saldo_aberto::text, saldo_vencido::text, parcelas_abertas
           from saldos_credito_pessoas order by pessoa_id`,
      )
    ).rows;
    const parcelasCredito = (
      await c.query<Payload>(
        `select pc.pessoa_id, p.vencimento::text, p.valor::text, pc.saldo::text, c.origem, c.origem_id
           from parcelas_credito_pessoas pc
           join parcelas_financeiras p on p.id = pc.parcela_financeira_id
           join contas_financeiras c on c.id = p.conta_id
          order by pc.pessoa_id, c.origem_id, p.vencimento, p.valor`,
      )
    ).rows;
    return { itens, saldos, credito, parcelasCredito };
  } finally {
    await c.end();
  }
}

/** Os movimentos gravados pela linha da gaveta (a saída do cancelamento duplo). */
const movimentosDaLinha = (linha: string) =>
  consultar<Payload>(
    emp.nomeBanco,
    `select conta_corrente_id, natureza, valor::text from movimentos_conta_corrente
      where origem = 'devolucao' and origem_id = $1`,
    [linha],
  );

/** Os grupos e quantos itens de cada um (para o teste mostrar que a massa exercitou todos). */
const grupos = (r: Awaited<ReturnType<typeof retrato>>) => {
  const n: Record<string, number> = {};
  for (const chave of Object.keys(r.itens)) {
    const g = chave.split('|')[0]!;
    n[g] = (n[g] ?? 0) + 1;
  }
  return n;
};

const massa = {} as {
  sessaoA: string;
  sessaoB: string;
  sessaoC: string;
  erpDevolvida: string;
  vCaderneta: Venda;
  duploErpCaixa: { venda: Venda; linha: string };
};

beforeAll(async () => {
  amb = await criarAmbiente({ env: { DASHBOARD_CACHE_MS: '0' } });
  emp = await amb.criarEmpresa();
  await consultar(amb.bancoControle, 'update empresas set limite_terminais = 60 where codigo = $1', [
    emp.codigo,
  ]);
  loja = await criarLoja(emp.nomeBanco, 1, 'Loja 1 - Centro');
  tokenAdmin = await amb.entrar(emp.codigo, 'admin', emp.senha);
  operador = await idDe("select id from usuarios where login = 'admin'");
  const forma = (descricao: string) =>
    idDe('select id from formas_pagamento where descricao = $1 and excluido_em is null', [descricao]);
  dinheiro = await forma('Dinheiro');
  pix = await forma('PIX');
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
    [planoVendas, [dinheiro, pix, debito, caderneta]],
  );
  await consultar(emp.nomeBanco, 'update formas_pagamento set conta_corrente_id = $1 where id = $2', [
    adquirente,
    debito,
  ]);
  await consultar(emp.nomeBanco, 'update formas_pagamento set conta_corrente_id = $1 where id = $2', [
    banco,
    pix,
  ]);
  await consultar(emp.nomeBanco, 'insert into caixas (loja_id, numero, sistema) values ($1, 0, true)', [
    loja,
  ]);
  cliente = await idDe(
    "insert into pessoas (nome, tipo, limite_compras) values ('Cliente da Comparação', 'PF', 1000) returning id",
  );
  const un = await idDe("select id from unidades_medida where sigla = 'UN' and excluido_em is null");
  const r = await amb
    .http()
    .post('/api/produtos')
    .set(bearer())
    .send({ nome: 'CERVEJA F4B19B', unidadeId: un, precoVenda: '10', precoCusto: '4' });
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
      dataContagem: horasAtras(8),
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
  // A integração ligada desde o começo (a consolidação no padrão, `por_sessao`).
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

describe('a massa, com a integração online', () => {
  it('dois caixas, o ERP, os cancelamentos, a devolução, a troca, o turno e a conferência refeita', async () => {
    // Caixa 1, turno A: a abertura que zera o caixa traz o fundo do cofre; o reforço cancelado; a sangria.
    const p1 = await novoPonto();
    const a = abertura(p1, '100.00');
    const sA = a.sessoes_caixa.id;
    const vDinheiro = venda(p1, sA, [emDinheiro('30.00')]);
    const vPix = venda(p1, sA, [emPix('20.00')]);
    const vAvarias = venda(p1, sA, [{ forma: avarias, tipo: 'consumo_interno', valor: '10.00' }]);
    const vDebito = venda(p1, sA, [noDebito('25.00')]);
    const vCaderneta = venda(
      p1,
      sA,
      [{ forma: caderneta, tipo: 'crediario', valor: '40.00', extra: { pessoa_id: cliente, parcelas: 2 } }],
      cliente,
    );
    const pgCaderneta = vCaderneta.pagamentos_venda[0]!.id;
    vCaderneta.parcelas_venda = [
      { id: uuidv7(), pagamento_venda_id: pgCaderneta, numero: 1, vencimento: '2027-01-29', valor: '20.00' },
      { id: uuidv7(), pagamento_venda_id: pgCaderneta, numero: 2, vencimento: '2027-02-28', valor: '20.00' },
    ];
    const vCanceladaAntes = venda(p1, sA, [emDinheiro('10.00')]);
    // O "Cancelar e refazer": a original no débito, cancelada como transferida, e a nova (v3) que refaz o pagamento.
    const original = venda(p1, sA, [noDebito('35.00')]);
    const reforco = movimento(p1, sA, 'reforco', '50.00', { quem_retira_nome: 'GERENTE' });
    const reforcoCancelado = movimento(p1, sA, 'reforco', '40.00', { quem_retira_nome: 'GERENTE' });
    const sangria = movimento(p1, sA, 'sangria', '20.00', { quem_retira_nome: 'MARIA' });
    await pushOk(p1, [
      evento(p1, 'caixa.aberto', a),
      evento(p1, 'caixa.reforco', sangriaOuReforco(reforco)),
      evento(p1, 'caixa.reforco', sangriaOuReforco(reforcoCancelado)),
      evento(p1, 'caixa.movimento_cancelado', cancelarMovimento(reforcoCancelado.id)),
      evento(p1, 'venda.finalizada', vDinheiro),
      evento(p1, 'venda.finalizada', vPix, 2),
      evento(p1, 'venda.finalizada', vAvarias, 3),
      evento(p1, 'venda.finalizada', vDebito),
      evento(p1, 'venda.finalizada', vCaderneta, 2),
      evento(p1, 'venda.finalizada', vCanceladaAntes),
      evento(p1, 'venda.cancelada', cancelamento(p1, sA, vCanceladaAntes)),
      evento(p1, 'venda.finalizada', original),
      evento(p1, 'venda.cancelada', cancelamento(p1, sA, original, 'transferido')),
    ]);
    const nova = venda(p1, sA, [noDebito('35.00')]);
    (nova.pagamentos_venda[0] as Payload).transferido_de_id = original.pagamentos_venda[0]!.id;
    await pushOk(p1, [
      evento(p1, 'venda.finalizada', nova, 3),
      evento(p1, 'caixa.sangria', sangriaOuReforco(sangria)),
      evento(p1, 'troca.registrada', trocaEmDinheiro(p1, sA, vDinheiro)),
      // A troca de turno: o fundo fica na gaveta, e a abertura do turno B não lança nada.
      evento(p1, 'caixa.fechado', fechamento(p1, sA, { tipo: 'troca_turno', valorCaixa: '150.00' })),
    ]);
    const b = abertura(p1, '150.00', {
      sessao_anterior_id: sA,
      valor_recebido_anterior: '150.00',
      diferenca_recebimento: '0.00',
    });
    const sB = b.sessoes_caixa.id;
    const vB = venda(p1, sB, [emDinheiro('15.00')]);
    const vDebitoB = venda(p1, sB, [noDebito('18.00')]);
    await pushOk(p1, [
      evento(p1, 'caixa.aberto', b),
      evento(p1, 'venda.finalizada', vB),
      evento(p1, 'venda.finalizada', vDebitoB, 2),
      evento(p1, 'caixa.fechado', fechamento(p1, sB, { sangria: '165.00' })),
    ]);
    // Depois do fechamento: a venda atrasada (a complementar) e o cancelamento do débito (na maquininha).
    const atrasada = venda(p1, sB, [emDinheiro('12.00')]);
    await pushOk(p1, [
      evento(p1, 'venda.finalizada', atrasada),
      evento(p1, 'venda.cancelada', cancelamento(p1, sB, vDebitoB)),
    ]);

    // Caixa 2: as duas ordens do cancelamento duplo e a conferência refeita.
    const p2 = await novoPonto();
    const c = abertura(p2, '0.00');
    const sC = c.sessoes_caixa.id;
    const v2 = venda(p2, sC, [emDinheiro('20.00')], null);
    const caixaDepoisErp = venda(p2, sC, [emDinheiro('8.00')]);
    const erpDepoisCaixa = venda(p2, sC, [emDinheiro('9.00')]);
    await pushOk(p2, [
      evento(p2, 'caixa.aberto', c),
      evento(p2, 'venda.finalizada', v2, 2),
      evento(p2, 'venda.finalizada', caixaDepoisErp),
      evento(p2, 'venda.cancelada', cancelamento(p2, sC, caixaDepoisErp)),
      evento(p2, 'venda.finalizada', erpDepoisCaixa),
      evento(
        p2,
        'caixa.fechado',
        fechamento(p2, sC, {
          sangria: '29.00',
          formas: [{ forma: dinheiro, tipo: 'dinheiro', calculado: '29.00', digitado: '29.00' }],
        }),
      ),
    ]);
    await terminalEmDia(p2);
    // O caixa depois o ERP: o ERP recusa (409), nada muda.
    expect((await cancelarNoErp(caixaDepoisErp.vendas.id, { formaDevolucao: 'dinheiro_cofre' })).status).toBe(
      409,
    );
    // O ERP depois o caixa: o estorno do ERP pelo cofre; o caixa também devolveu da gaveta (a lacuna conhecida).
    const cErp = await cancelarNoErp(erpDepoisCaixa.vendas.id, { formaDevolucao: 'dinheiro_cofre' });
    expect(cErp.status, JSON.stringify(cErp.body)).toBe(200);
    const duplo = cancelamento(p2, sC, erpDepoisCaixa);
    const [rDuplo] = await pushOk(p2, [evento(p2, 'venda.cancelada', duplo)]);
    expect(rDuplo!.resultado, JSON.stringify(rDuplo)).toMatchObject({
      cancelamento_duplo: true,
      financeiro_devolucoes_gaveta: 1,
    });
    // A conferência refeita: a quebra de 2,00 e depois a sobra de 3,00 (a revisão antiga estornada).
    await conferirSessao(sC, '27.00');
    await conferirSessao(sC, '32.00');

    // O ERP: a venda cancelada pelo cofre e a devolvida em parte (o dinheiro e o a prazo abatido).
    const erpCancelada = await finalizarNoErp({
      itens: [{ produtoId: produto, quantidade: '1' }],
      pagamentos: [{ formaPagamentoId: dinheiro, valor: '10.00' }],
    });
    expect((await cancelarNoErp(erpCancelada, { formaDevolucao: 'dinheiro_cofre' })).status).toBe(200);
    const erpDevolvida = await finalizarNoErp({
      clienteId: cliente,
      itens: [{ produtoId: produto, quantidade: '5' }],
      pagamentos: [
        { formaPagamentoId: dinheiro, valor: '30.00' },
        { formaPagamentoId: caderneta, valor: '20.00', parcelas: 2 },
      ],
    });
    const dev = await amb
      .http()
      .post(`/api/vendas/${erpDevolvida}/devolucoes`)
      .set(bearer())
      .send({
        id: uuidv7(),
        motivo: 'Cliente desistiu da compra na loja',
        resolucao: 'dinheiro',
        itens: [{ itemVendaId: await itemDaVenda(erpDevolvida), quantidade: '4' }],
      });
    expect(dev.status, JSON.stringify(dev.body)).toBe(200);

    Object.assign(massa, {
      sessaoA: sA,
      sessaoB: sB,
      sessaoC: sC,
      erpDevolvida,
      vCaderneta,
      duploErpCaixa: { venda: erpDepoisCaixa, linha: duplo.movimentos_caixa[0]!.id },
    });
  }, 180_000);
});

describe('a comparação automática', () => {
  let online: Awaited<ReturnType<typeof retrato>> & { lacuna: Payload[] };

  it('o conferir do online não acha diferença (pela tarefa e pelo comando), e o estado mostra a conferência', async () => {
    online = { ...(await retrato()), lacuna: await movimentosDaLinha(massa.duploErpCaixa.linha) };
    // A massa exercitou todos os grupos da normalização.
    expect(grupos(online)).toMatchObject({
      conta: expect.any(Number),
      sessao: expect.any(Number),
      quebra: 1,
      movimento: expect.any(Number),
    });
    const { r } = await conferirPelaTarefa();
    expect(r.erros, JSON.stringify(r.erros)).toEqual([]);
    expect(r.diferencas, JSON.stringify(r.diferencas, null, 2)).toEqual([]);
    expect(r).toMatchObject({ modo: 'conferir', totalDiferencas: 0, resumo: [] });
    expect(r.itens.esperados).toBe(r.itens.gravados);
    expect(r.itens.gravados).toBeGreaterThan(20);
    const e = await estado();
    expect(e.ultimaConferencia).toMatchObject({ status: 'concluida', resultado: { totalDiferencas: 0 } });
    expect(e.ultimaExecucao).toBeNull();
    const pelo = await conferirPeloComando();
    expect(pelo.diferencas).toEqual([]);
    // Nada foi gravado pelo conferir.
    expect({ ...(await retrato()), lacuna: online.lacuna }).toEqual(online);
  });

  it('apagado o financeiro, o retroativo gera exatamente o mesmo, e o conferir não acha diferença', async () => {
    await comoReplica(`
      delete from baixas_financeiras;
      delete from parcelas_credito_pessoas;
      delete from saldos_credito_pessoas;
      delete from parcelas_financeiras;
      delete from contas_financeiras;
      delete from movimentos_conta_corrente;
      update contas_correntes set saldo_atual = saldo_inicial;
      update pagamentos_venda set conta_financeira_id = null where conta_financeira_id is not null;
      update movimentos_caixa set movimento_conta_corrente_id = null where movimento_conta_corrente_id is not null;
      update conferencias_caixa set conta_financeira_id = null where conta_financeira_id is not null;
      delete from alertas where tipo = 'FINANCEIRO_PENDENTE';
      update auditoria set depois = depois #- '{financeiro,abatimentos}'
       where entidade = 'trocas' and depois -> 'financeiro' ? 'abatimentos';`);
    const vazio = await retrato();
    expect(vazio.itens).toEqual({});
    // O passado ainda sem o financeiro: o conferir acha só o que falta (os lançamentos do online, e nada a mais). Os
    // documentos do estorno da venda já consolidada na sessão (`estorno_venda`) dependem do financeiro gravado da
    // sessão (o conferir planeja o estorno pelo estado gravado): só aparecem depois que o gerar grava a sessão.
    const { r: antes } = await conferirPelaTarefa();
    expect(antes.erros, JSON.stringify(antes.erros)).toEqual([]);
    expect(antes.itens.gravados).toBe(0);
    expect(antes.totalDiferencas).toBe(antes.itens.esperados);
    expect(new Set(antes.diferencas.map((d) => d.tipo))).toEqual(new Set(['falta']));
    const faltas = new Set(antes.diferencas.map((d) => d.chave));
    expect([...faltas].filter((k) => !(k in online.itens))).toEqual([]);
    expect(
      Object.keys(online.itens).filter((k) => !faltas.has(k) && !k.startsWith('conta|estorno_venda|')),
    ).toEqual([]);
    expect(faltas.size).toBeGreaterThan(Object.keys(online.itens).length / 2);
    const r = await gerarPelaTarefa();
    expect(r.erros, JSON.stringify(r.erros)).toEqual([]);
    const depois = await retrato();
    expect(depois.itens).toEqual(online.itens);
    expect(depois.credito).toEqual(online.credito);
    expect(depois.parcelasCredito).toEqual(online.parcelasCredito);
    // A lacuna conhecida (fora da comparação): a saída da gaveta do cancelamento duplo (o ERP depois o caixa) não volta
    // pelo retroativo, e a "Caixa – loja" fica com os R$ 9,00 dela a mais; o resto dos saldos, igual.
    expect(online.lacuna).toEqual([{ conta_corrente_id: caixaLoja, natureza: 'saida', valor: '9.00' }]);
    expect(await movimentosDaLinha(massa.duploErpCaixa.linha)).toEqual([]);
    const saldoOnline = online.saldos.map((s) =>
      s.descricao === 'Caixa – Loja 1' ? { ...s, saldo: (Number(s.saldo) + 9).toFixed(2) } : s,
    );
    expect(depois.saldos).toEqual(saldoOnline);
    const { r: conferido } = await conferirPelaTarefa();
    expect(conferido.diferencas, JSON.stringify(conferido.diferencas, null, 2)).toEqual([]);
    expect(conferido.erros).toEqual([]);
  });

  it('a diferença forjada: o conferir acha, resume por loja × dia × forma, e o Exportar leva', async () => {
    const [parcela] = await consultar<{ id: string; vencimento: string }>(
      emp.nomeBanco,
      `select p.id, p.vencimento::text from parcelas_financeiras p
         join pagamentos_venda pv on pv.id = p.pagamento_venda_id
        where pv.id = $1 order by p.numero limit 1`,
      [massa.vCaderneta.pagamentos_venda[0]!.id],
    );
    await comoReplica(
      `update parcelas_financeiras set vencimento = date '2027-03-15' where id = '${parcela!.id}'`,
    );
    const { id, r } = await conferirPelaTarefa();
    expect(r.totalDiferencas).toBe(1);
    expect(r.diferencas).toEqual([
      expect.objectContaining({
        tipo: 'divergente',
        grupo: 'conta',
        lojaId: loja,
        formaPagamentoId: caderneta,
        esperado: '40.00',
        gravado: '40.00',
        detalhe: expect.stringContaining('parcelas'),
      }),
    ]);
    expect(r.resumo).toEqual([
      expect.objectContaining({ lojaId: loja, dia: DIA, formaPagamentoId: caderneta, diferencas: 1 }),
    ]);
    const csv = await amb
      .http()
      .get(`/api/financeiro/integracao/conferencias/${id}/exportar?formato=csv`)
      .set(bearer());
    expect(csv.status, csv.text).toBe(200);
    expect(csv.headers['content-type']).toContain('text/csv');
    expect(csv.text).toContain('Valores diferentes');
    expect(csv.text).toContain(massa.vCaderneta.vendas.numero_exibicao);
    // A tarefa de outro modo não exporta (404).
    const gerar = await consultar<{ id: string }>(
      emp.nomeBanco,
      "select id from tarefas where parametros ->> 'modo' = 'gerar' limit 1",
    );
    const outra = await amb
      .http()
      .get(`/api/financeiro/integracao/conferencias/${gerar[0]!.id}/exportar?formato=csv`)
      .set(bearer());
    expect(outra.status).toBe(404);

    // Quem vê a conferência: a aba pede só "Configurações: Ver", mas a lista e o resumo (os valores esperados e
    // gravados) só vão para quem pode conferir, e só das lojas dele (a conferência é da empresa inteira).
    const loja2 = await criarLoja(emp.nomeBanco, 2, 'Loja 2 - Bairro');
    const conferir = [
      'configuracoes.ver',
      'configuracoes.editar',
      'contas_receber.criar',
      'contas_receber.exportar',
    ];
    const soVe = await usuarioCom('soveconfig', ['configuracoes.ver', 'relatorios.exportar'], [loja, loja2]);
    const daLoja = await usuarioCom('conferelojaum', conferir, [loja]);
    const daOutra = await usuarioCom('conferelojadois', conferir, [loja2]);
    const doSoVe = (await estado(soVe)).ultimaConferencia!.resultado!;
    expect(doSoVe).toMatchObject({
      totalDiferencas: 1,
      diferencas: [],
      resumo: [],
      erros: [],
      detalheOculto: true,
    });
    expect(doSoVe.itens).toEqual(r.itens);
    const daUm = (await estado(daLoja)).ultimaConferencia!.resultado!;
    expect(daUm).toMatchObject({ totalDiferencas: 1, somenteLojasPermitidas: true });
    expect(daUm.diferencas).toEqual(r.diferencas);
    expect(daUm.resumo).toEqual(r.resumo);
    const daDois = (await estado(daOutra)).ultimaConferencia!.resultado!;
    expect(daDois).toMatchObject({
      totalDiferencas: 0,
      diferencas: [],
      resumo: [],
      somenteLojasPermitidas: true,
    });
    // O Exportar: o mesmo filtro (a loja 2 não leva a diferença da loja 1), e quem só vê o estado não exporta.
    const exportar = (token: string) =>
      amb.http().get(`/api/financeiro/integracao/conferencias/${id}/exportar?formato=csv`).set(bearer(token));
    const csvUm = await exportar(daLoja);
    expect(csvUm.status, csvUm.text).toBe(200);
    expect(csvUm.text).toContain('Valores diferentes');
    const csvDois = await exportar(daOutra);
    expect(csvDois.status, csvDois.text).toBe(200);
    expect(csvDois.text).not.toContain('Valores diferentes');
    expect(csvDois.text).not.toContain(massa.vCaderneta.vendas.numero_exibicao);
    expect((await exportar(soVe)).status).toBe(403);

    await comoReplica(
      `update parcelas_financeiras set vencimento = date '${parcela!.vencimento}' where id = '${parcela!.id}'`,
    );
    expect((await conferirPelaTarefa()).r.totalDiferencas).toBe(0);
  });

  it('a conta corrente inativa dá "Pendente de cadastro" (o motivo do gerar), cada pendência com a sua chave', async () => {
    // A "Caixa – loja" inativa: o gerar não lança a saída da troca em dinheiro (a pendência `conta_corrente_inativa`
    // do `planejarSaidaDeDevolucao`), e o conferir diz o mesmo, em vez de esperar o movimento ("Falta no financeiro").
    await consultar(emp.nomeBanco, 'update contas_correntes set ativa = false where id = $1', [caixaLoja]);
    try {
      const { r } = await conferirPelaTarefa();
      expect(r.erros, JSON.stringify(r.erros)).toEqual([]);
      const troca = r.diferencas.filter((d) => d.documento.startsWith('Troca '));
      expect(troca, JSON.stringify(r.diferencas, null, 2)).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            tipo: 'pendente',
            grupo: 'movimento',
            lojaId: loja,
            detalhe: 'A conta corrente de onde sai o dinheiro está inativa.',
          }),
        ]),
      );
      expect(troca.filter((d) => d.tipo === 'falta')).toEqual([]);
      // As pendências do mesmo caixa no mesmo dia (os turnos A e B) têm o mesmo rótulo e chaves diferentes.
      const pendentes = r.diferencas.filter((d) => d.tipo === 'pendente');
      expect(new Set(pendentes.map((d) => d.chave)).size).toBe(pendentes.length);
      expect(new Set(r.diferencas.map((d) => `${d.tipo}|${d.chave}`)).size).toBe(r.diferencas.length);
      const sessoes = pendentes.filter((d) => d.grupo === 'sessao' && d.documento === `Caixa 01 de ${DIA}`);
      expect(sessoes.map((d) => d.chave).sort()).toEqual(
        [`sessao|${massa.sessaoA}`, `sessao|${massa.sessaoB}`].sort(),
      );
    } finally {
      await consultar(emp.nomeBanco, 'update contas_correntes set ativa = true where id = $1', [caixaLoja]);
    }
    expect((await conferirPelaTarefa()).r.totalDiferencas).toBe(0);
  });

  it('o estorno incompleto dá "Falta completar", com a chave do cancelamento da venda', async () => {
    // Uma parcela da venda cancelada volta a "em aberto" (como se o estorno não a tivesse cancelado).
    const [p] = await consultar<{ id: string; venda_id: string; cancelada_em: string; motivo: string }>(
      emp.nomeBanco,
      `select p.id, c.venda_id, p.cancelada_em::text as cancelada_em, p.motivo_cancelamento as motivo
         from parcelas_financeiras p
         join contas_financeiras c on c.id = p.conta_id and c.origem = 'venda'
         join vendas v on v.id = c.venda_id and v.status = 'cancelada'
        where p.situacao = 'cancelada' and p.valor_pago = 0
        order by p.id limit 1`,
    );
    expect(p, 'a massa tem uma venda cancelada com conta própria').toBeDefined();
    await comoReplica(
      `update parcelas_financeiras set situacao = 'em_aberto', cancelada_em = null, motivo_cancelamento = null
        where id = '${p!.id}'`,
    );
    try {
      const { r } = await conferirPelaTarefa();
      expect(r.diferencas, JSON.stringify(r.diferencas, null, 2)).toEqual([
        expect.objectContaining({
          tipo: 'a_fazer',
          grupo: 'conta',
          chave: `conta|cancelamento|${p!.venda_id}`,
          detalhe: 'O estorno está incompleto: 0 baixa(s) a estornar e 1 conta(s) a cancelar.',
        }),
      ]);
    } finally {
      await comoReplica(
        `update parcelas_financeiras set situacao = 'cancelada', cancelada_em = '${p!.cancelada_em}',
                motivo_cancelamento = '${p!.motivo.replaceAll("'", "''")}' where id = '${p!.id}'`,
      );
    }
    expect((await conferirPelaTarefa()).r.totalDiferencas).toBe(0);
  });

  it('o conferir pede "Configurações: Ver" e as permissões de gerar, na rota e de novo na tarefa', async () => {
    // Sem "Contas a receber: Criar" (uma das permissões de gerar): 403 no pedido e no Exportar.
    const semCriar = await usuarioCom('soconfigura', ['configuracoes.ver', 'configuracoes.editar'], [loja]);
    // Sem "Configurações: Ver" (com as de gerar): 403 também, embora pudesse gerar.
    const semVer = await usuarioCom('sogera', ['configuracoes.editar', 'contas_receber.criar'], [loja]);
    for (const token of [semCriar, semVer]) {
      const r = await amb.http().post('/api/financeiro/integracao/conferir').set(bearer(token)).send({});
      expect(r.status, JSON.stringify(r.body)).toBe(403);
      const x = await amb
        .http()
        .get(`/api/financeiro/integracao/conferencias/${uuidv7()}/exportar?formato=csv`)
        .set(bearer(token));
      expect(x.status).toBe(403);
    }
    const gera = await amb.http().post('/api/financeiro/integracao/reprocessar').set(bearer(semVer)).send({});
    expect(gera.status, JSON.stringify(gera.body)).toBe(202);
    await amb.servicos.tarefas.executar(emp.empresaId, gera.body.tarefaId);

    // A tarefa confere o acesso do momento: quem pediu e perdeu o "Configurações: Ver" antes de ela rodar.
    const conferente = await usuarioCom(
      'conferente',
      ['configuracoes.ver', 'configuracoes.editar', 'contas_receber.criar'],
      [loja],
    );
    const p = await amb.http().post('/api/financeiro/integracao/conferir').set(bearer(conferente)).send({});
    expect(p.status, JSON.stringify(p.body)).toBe(202);
    await consultar(
      emp.nomeBanco,
      `update perfis_permissoes set excluido_em = now()
        where permissao = 'configuracoes.ver' and excluido_em is null
          and perfil_id = (select id from perfis where chave_sistema = 'teste_conferente')`,
    );
    await amb.servicos.tarefas.executar(emp.empresaId, p.body.tarefaId);
    const [t] = await consultar<{ status: string; erro: string | null; resultado: unknown }>(
      emp.nomeBanco,
      'select status, erro, resultado from tarefas where id = $1',
      [p.body.tarefaId],
    );
    expect(t).toMatchObject({ status: 'falhou', resultado: null });
    expect(t!.erro).toContain('para conferir o financeiro: configuracoes.ver');
  });

  it('o conferir cede a trava a quem espera por ela (a migração da implantação) e não grava nada', async () => {
    const leitor = await conectar(emp.nomeBanco);
    const migracao = await conectar(emp.nomeBanco);
    let esperando: Promise<void> | null = null;
    try {
      const conferindo = conferirFinanceiro({
        ler: leitorConferenciaDoCliente(leitor),
        // Na primeira página (as vendas já lidas, a AccessShareLock delas presa), um ALTER TABLE que espera.
        progresso: async () => {
          if (esperando) return;
          esperando = (async () => {
            await migracao.query('begin');
            await migracao.query("set local lock_timeout = '10s'");
            await migracao.query('lock table vendas in access exclusive mode');
            await migracao.query('rollback');
          })();
          for (let i = 0; i < 200; i++) {
            const [w] = await consultar<{ n: string }>(
              emp.nomeBanco,
              `select count(*) as n from pg_stat_activity
                where datname = current_database() and wait_event_type = 'Lock' and query like 'lock table vendas%'`,
            );
            if (Number(w!.n) > 0) return;
            await new Promise((ok) => setTimeout(ok, 25));
          }
          throw new Error('o lock table não chegou a esperar');
        },
      });
      await expect(conferindo).rejects.toThrow(MENSAGEM_CONFERIR_CEDEU);
      // A trava foi solta: a "migração" pegou a dela antes do lock_timeout.
      await expect(esperando).resolves.toBeUndefined();
    } finally {
      await leitor.end();
      await migracao.end();
    }
  });

  it('a chave congelada: `por_sessao` não vira `por_venda` no meio do caminho', async () => {
    const r = await amb
      .http()
      .put('/api/configuracoes')
      .set(bearer())
      .send({ lojaId: null, valores: { 'financeiro.consolidar_vendas_quitadas': 'por_venda' } });
    expect(r.status, JSON.stringify(r.body)).toBe(422);
    expect(r.body.detalhes).toMatchObject({ codigo: CODIGO_CHAVE_CONGELADA });
    const [valor] = await consultar<{ n: string }>(
      emp.nomeBanco,
      "select count(*) as n from configuracoes where chave = 'financeiro.consolidar_vendas_quitadas'",
    );
    expect(Number(valor!.n)).toBe(0);
    // E o financeiro continua o mesmo (o conferir, sem diferença).
    expect((await conferirPelaTarefa()).r.totalDiferencas).toBe(0);
  });
});
