/**
 * O estorno do financeiro (Fase 4, F4-B17; ERP 14.10; SYNC 10.4; README da API › decisão 325), pelo push real e pelas
 * rotas do ERP, com `financeiro.integracao_ligada`: a venda consolidada na sessão (`por_sessao`) cancelada no caixa vira
 * um `estorno_venda` por venda × forma, sem tocar na conta da sessão (duas vendas da mesma sessão, dois documentos); a
 * venda `por_venda` tem a baixa estornada e as contas canceladas; a caderneta cancelada devolve o crédito da pessoa (e
 * desce no pull); a O22 (o débito devolvido em dinheiro) deixa a conta da adquirente e tira o dinheiro da "Caixa – loja";
 * o `transferido` não estorna nada, nem no retroativo; a venda de antes da integração não estorna nada, sem erro; o
 * cancelamento duplo (ERP depois caixa, caixa depois ERP) sem estorno dobrado; o cancelamento pelo ERP com cada forma de
 * devolução (o cofre, o PIX, o cartão em aberto e o já pago, o vale) e a pendência que recusa com 422; a devolução pelo
 * ERP (duas parciais, dois movimentos; o cancelamento estorna) e a parcial a prazo (a última parcela primeiro, desfeita
 * pelo cancelamento); a troca no caixa em dinheiro e em vale; o resgate do vale em dinheiro. Depois de cada estorno, o
 * extrato das contas correntes bate com o saldo gravado. Os testes dependem da ordem do arquivo (a chave ligada).
 */
import { createHash, generateKeyPairSync, type KeyObject } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
  ALERTA_FINANCEIRO_PENDENTE,
  CONTRATOS_EVENTOS,
  ESTORNOS_COM_MOVIMENTO_CAIXA,
  jcs,
  montarCodigoVale,
  respostaPullSchema,
  respostaPushSchema,
  VERSAO_PDV_LE_STATUS_VENDA,
  type Ativar,
  type ExtratoContaCorrente,
} from '@genesis/shared';
import { uuidv7 } from 'uuidv7';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { aplicarEstornoDaVenda } from '../../src/financeiro/integracao/aplicar-estornos.js';
import type { ContextoEmpresa } from '../../src/tenancy/contexto.js';
import type { DbEmpresa } from '../../src/tenancy/tenancy.js';
import { consultar, criarAmbiente, criarLoja, type Ambiente, type EmpresaTeste } from './ambiente.js';

const FIXTURES = new URL('../../../../packages/shared/testes/sync/', import.meta.url);
const ATIVAR = JSON.parse(readFileSync(new URL('ativar.requisicao.json', FIXTURES), 'utf8')) as Ativar;
const DIA = '2026-12-27';

let amb: Ambiente;
let emp: EmpresaTeste;
let contexto: ContextoEmpresa;
let loja: string;
let tokenAdmin: string;
let operador: string;
let dinheiro: string;
let pix: string;
let debito: string;
let planoVendas: string;
let banco: string;
let adquirente: string;
let caixaLoja: string;
let cofre: string;
let produto: string;
let credito: string;
let caderneta: string;
let cliente: string;
let planoDevolucoes: string;
/** A venda de débito da sessão fechada antes de ligar a integração (sem conta): a origem que não existe. */
let antes: { ponto: Ponto; venda: Venda };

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

/** A venda da caderneta do cliente em 2×, com as parcelas do caixa. */
function vendaCaderneta(p: Ponto, sessao: string, valor: string) {
  const v = venda(p, sessao, [
    { forma: caderneta, tipo: 'crediario', valor, extra: { pessoa_id: cliente, parcelas: 2 } },
  ]);
  (v.vendas as Payload).cliente_id = cliente;
  const metade = (Number(valor) / 2).toFixed(2);
  const pg = v.pagamentos_venda[0]!.id;
  (v as unknown as Payload).parcelas_venda = [
    { id: uuidv7(), pagamento_venda_id: pg, numero: 1, vencimento: '2027-01-27', valor: metade },
    { id: uuidv7(), pagamento_venda_id: pg, numero: 2, vencimento: '2027-02-27', valor: metade },
  ];
  return v;
}

/** O estorno "no meio original" de cada forma (o dinheiro devolvido da gaveta; o PIX e o cartão no provedor). */
const ESTORNO_NO_MEIO: Record<string, string> = {
  dinheiro: 'dinheiro_devolvido',
  pix: 'pix_devolucao_manual',
  cartao_debito: 'pos_cancelado_na_maquininha',
  cartao_credito: 'pos_cancelado_na_maquininha',
  crediario: 'credito_cancelado',
};
const noMeio = (pg: { tipo_forma: string }) => ESTORNO_NO_MEIO[pg.tipo_forma]!;
const COM_MOVIMENTO: readonly string[] = ESTORNOS_COM_MOVIMENTO_CAIXA;

/**
 * `venda.cancelada` forma A na sessão dada: o `estorno` de cada pagamento e uma linha `estorno_venda` por forma dos
 * efetivados (a do `devolvido_em_dinheiro` na forma Dinheiro: é a que sai da gaveta, SYNC 10.4).
 */
function cancelamento(p: Ponto, sessao: string, v: Venda, estorno: (pg: { tipo_forma: string }) => string) {
  const canceladaEm = agora();
  const pagamentos = v.pagamentos_venda.map((pg) => ({
    id: pg.id,
    status: 'estornado',
    estorno: estorno(pg),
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
    movimentos_caixa: [...porForma].map(([forma, centavos]) => ({
      id: uuidv7(),
      sessao_caixa_id: sessao,
      ...linhaDoPonto(p),
      tipo: 'estorno_venda',
      forma_pagamento_id: forma,
      valor: (centavos / 100).toFixed(2),
      operador_id: operador,
      quem_retira_usuario_id: null,
      quem_retira_nome: null,
      observacao: `Estorno da venda ${v.vendas.numero_exibicao}`,
      inf_adicionais: null,
      ocorrido_em: canceladaEm,
      autorizado_por_id: operador,
      troca_id: null,
    })),
    transacoes_tef: [],
  };
}

interface DocumentoGravado {
  tipo: string;
  origem_item: string;
  pessoa_id: string | null;
  conta_corrente_prevista_id: string | null;
  plano_contas_id: string;
  valor_total: string;
  situacao: string;
  /** A conta corrente da baixa válida (nula em aberto). */
  baixa_em: string | null;
}

/** Os documentos do estorno (`estorno_venda`, `devolucao`) de uma origem, pelo `origem_item`. */
const documentosDe = (origem: 'estorno_venda' | 'devolucao', origemId: string) =>
  consultar<DocumentoGravado>(
    emp.nomeBanco,
    `select c.tipo, c.origem_item, c.pessoa_id, c.conta_corrente_prevista_id, c.plano_contas_id,
            c.valor_total::text, p.situacao,
            (select b.conta_corrente_id from baixas_financeiras b
              where b.parcela_id = p.id and b.estorno_de_id is null and not b.estornada limit 1) as baixa_em
       from contas_financeiras c join parcelas_financeiras p on p.conta_id = c.id and p.excluido_em is null
      where c.origem = $1 and c.origem_id = $2 and c.excluido_em is null
      order by c.origem_item`,
    [origem, origemId],
  );

/** O documento quitado do estorno (uma parcela), como o gerador o grava. */
const quitado = (origemItem: string, conta: string, valor: string): DocumentoGravado => ({
  tipo: 'pagar',
  origem_item: origemItem,
  pessoa_id: null,
  conta_corrente_prevista_id: conta,
  plano_contas_id: planoDevolucoes,
  valor_total: valor,
  situacao: 'quitada',
  baixa_em: conta,
});
const porItem = (docs: DocumentoGravado[]) =>
  [...docs].sort((a, b) => (a.origem_item < b.origem_item ? -1 : 1));

interface ParcelaDaVenda {
  conta_id: string;
  forma_pagamento_id: string;
  numero: number;
  situacao: string;
  valor: string;
  desconto: string;
  /** As baixas originais (estornadas ou não) e os estornos delas. */
  baixas: number;
  estornos: number;
}

const parcelasDaVenda = (vendaId: string) =>
  consultar<ParcelaDaVenda>(
    emp.nomeBanco,
    `select c.id as conta_id, c.forma_pagamento_id, p.numero, p.situacao, p.valor::text, p.desconto::text,
            (select count(*)::int from baixas_financeiras b where b.parcela_id = p.id and b.estorno_de_id is null)
              as baixas,
            (select count(*)::int from baixas_financeiras b where b.parcela_id = p.id and b.estorno_de_id is not null)
              as estornos
       from contas_financeiras c join parcelas_financeiras p on p.conta_id = c.id and p.excluido_em is null
      where c.origem = 'venda' and c.venda_id = $1 and c.excluido_em is null
      order by c.codigo, p.numero`,
    [vendaId],
  );

const movimentosDe = (origemId: string) =>
  consultar<{ conta_corrente_id: string; natureza: string; valor: string; origem: string }>(
    emp.nomeBanco,
    `select conta_corrente_id, natureza, valor::text, origem from movimentos_conta_corrente
      where origem_id = $1 order by criado_em, natureza`,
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

const saldoDe = async (conta: string) =>
  Number(
    (
      await consultar<{ saldo: string }>(
        emp.nomeBanco,
        'select saldo_atual::text as saldo from contas_correntes where id = $1',
        [conta],
      )
    )[0]!.saldo,
  );

const saldoAbertoDoCliente = async () =>
  Number(
    (
      await consultar<{ saldo: string }>(
        emp.nomeBanco,
        'select coalesce(max(saldo_aberto), 0)::text as saldo from saldos_credito_pessoas where pessoa_id = $1',
        [cliente],
      )
    )[0]!.saldo,
  );

const hojeNaLoja = async () =>
  (
    await consultar<{ hoje: string }>(
      emp.nomeBanco,
      "select (now() at time zone 'America/Sao_Paulo')::date::text as hoje",
    )
  )[0]!.hoje;

/**
 * O extrato da conta até o último movimento bate: o `saldoFinal` é o saldo gravado (`saldo_atual`), que é o saldo
 * inicial mais os movimentos desde a data do saldo.
 */
async function extratoBate(conta: string): Promise<ExtratoContaCorrente> {
  const [{ fim, soma }] = (await consultar<{ fim: string; soma: string }>(
    emp.nomeBanco,
    `select greatest(current_date, coalesce(max(m.data_movimento), current_date))::text as fim,
            (c.saldo_inicial + coalesce(sum(case when m.data_movimento < c.data_saldo then 0
                                               when m.natureza = 'entrada' then m.valor else -m.valor end), 0))::text
              as soma
       from contas_correntes c left join movimentos_conta_corrente m on m.conta_corrente_id = c.id
      where c.id = $1 group by c.id`,
    [conta],
  )) as [{ fim: string; soma: string }];
  const r = await amb
    .http()
    .get(`/api/contas-correntes/${conta}/extrato?inicio=2026-12-01&fim=${fim}`)
    .set(bearer());
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  const extrato = r.body as ExtratoContaCorrente;
  expect(extrato.saldoFinal).toBe(extrato.saldoAtual);
  expect(Number(extrato.saldoAtual)).toBe(Number(soma));
  expect(Number(extrato.saldoAtual)).toBe(await saldoDe(conta));
  return extrato;
}

const alertaDoEstorno = async (vendaId: string) =>
  (
    await consultar<{ resolvido_em: Date | null }>(
      emp.nomeBanco,
      `select resolvido_em from alertas
        where tipo = $1 and chave_deduplicacao = $2 and excluido_em is null`,
      [ALERTA_FINANCEIRO_PENDENTE, `financeiro_pendente_estorno:${vendaId}`],
    )
  )[0];

/** O retroativo (F4-B19 chama a mesma função), numa transação da empresa com a 7300001. */
const naEmpresa = <T>(fn: (tx: DbEmpresa) => Promise<T>) =>
  amb.servicos.tenancy.executarNaEmpresa(contexto, () =>
    amb.servicos.tenancy.cx().transacao((tx: DbEmpresa) => fn(tx), { travaVersao: true }),
  );

const idDe = async (texto: string, params: unknown[] = []) =>
  ((await consultar<{ id: string }>(emp.nomeBanco, texto, params))[0] as { id: string }).id;

const destinoDaSangria = async (conta: string) => {
  await consultar(
    emp.nomeBanco,
    "delete from configuracoes where chave = 'financeiro.conta_destino_sangria' and loja_id = $1",
    [loja],
  );
  await consultar(
    emp.nomeBanco,
    "insert into configuracoes (escopo, loja_id, chave, valor) values ('loja', $1, 'financeiro.conta_destino_sangria', to_jsonb($2::text))",
    [loja, conta],
  );
};

/** A empresa que escolheu `por_venda` antes de ligar (a chave fica fixa depois; aqui pelo banco, só no teste). */
async function porVenda(fn: () => Promise<void>) {
  await consultar(
    emp.nomeBanco,
    "insert into configuracoes (escopo, chave, valor) values ('empresa', 'financeiro.consolidar_vendas_quitadas', to_jsonb('por_venda'::text))",
  );
  try {
    await fn();
  } finally {
    await consultar(
      emp.nomeBanco,
      "delete from configuracoes where chave = 'financeiro.consolidar_vendas_quitadas'",
    );
  }
}

/** O terminal em dia (o ERP não pede confirmação) e a sessão do caixa fechada na nuvem. */
const terminalEmDia = (p: Ponto) =>
  consultar(
    emp.nomeBanco,
    `update terminais set ultimo_contato_em = now(), eventos_pendentes = 0, versao_app = $2,
            vendas_cancelamento_pendente = '{}'::uuid[]
      where id = $1`,
    [p.terminal, VERSAO_PDV_LE_STATUS_VENDA],
  );

const MOTIVO = 'Cliente desistiu da compra na loja';

const cancelarNoErp = (vendaId: string, corpo: Payload) =>
  amb
    .http()
    .post(`/api/vendas/${vendaId}/cancelar`)
    .set(bearer())
    .send({ motivo: MOTIVO, confirmarAvisos: true, ...corpo });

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

const itens = (quantidade: string) => [{ produtoId: produto, quantidade }];

const devolver = (vendaId: string, corpo: Payload) =>
  amb
    .http()
    .post(`/api/vendas/${vendaId}/devolucoes`)
    .set(bearer())
    .send({ id: uuidv7(), motivo: MOTIVO, resolucao: 'dinheiro', ...corpo });
const cancelarDevolucao = (vendaId: string, trocaId: string) =>
  amb
    .http()
    .post(`/api/vendas/${vendaId}/devolucoes/${trocaId}/cancelar`)
    .set(bearer())
    .send({ motivo: 'Devolução lançada por engano' });

const itemDaVenda = (vendaId: string) =>
  idDe('select id from itens_venda where venda_id = $1 and excluido_em is null order by sequencia limit 1', [
    vendaId,
  ]);

const RESUMO = 'pbkdf2-sha256$100000$AAECAwQFBgcICQoLDA0ODw$ikJeRxkRQc7UOPfs4DsxnbzhKgJRKFj4QIXFxhkGzJY';
let valesEmitidos = 0;
const daquiDias = (d: number) => new Date(Date.now() + d * 86_400_000).toISOString().slice(0, 10);

/** O vale emitido no caixa (o da troca ou o avulso). */
function valeDoCaixa(p: Ponto, id: string, valor: string, origem: { tipo: string; id: string | null }) {
  const emitidoEm = horasAtras(0.5);
  return {
    id,
    codigo: montarCodigoVale(1, p.numero, ++valesEmitidos),
    tipo: origem.tipo === 'troca' ? 'vale_troca' : 'vale_compra',
    pessoa_id: null,
    loja_emissao_id: p.loja,
    terminal_emissao_id: p.terminal,
    valor_original: valor,
    saldo: valor,
    validade: daquiDias(90),
    status: 'ativo',
    origem_tipo: origem.tipo,
    origem_id: origem.id,
    conferencia_hash: RESUMO,
    emitido_em: emitidoEm,
    emitido_por_id: operador,
  };
}

/** `troca.registrada` de 1 un. do item da venda (R$ 10,00), em dinheiro da gaveta ou em vale. */
function troca(p: Ponto, sessao: string, v: Venda, resolucao: 'dinheiro' | 'vale_troca') {
  const id = uuidv7();
  const ocorrida = horasAtras(0.5);
  const valor = '10.00';
  const comVale = resolucao === 'vale_troca';
  const valeId = comVale ? uuidv7() : null;
  const movimentoCaixaId = comVale ? null : uuidv7();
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
      resolucao,
      valor_total: valor,
      vale_id: valeId,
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
        valor_total: valor,
        destino: 'estoque',
        motivo: null,
      },
    ],
    vales: comVale ? [valeDoCaixa(p, valeId!, valor, { tipo: 'troca', id })] : [],
    movimentos_vale: comVale
      ? [
          {
            id: uuidv7(),
            vale_id: valeId!,
            tipo: 'emissao',
            valor,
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
            sessao_caixa_id: sessao,
            ...linhaDoPonto(p),
            tipo: 'devolucao_troca',
            forma_pagamento_id: null,
            valor,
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

beforeAll(async () => {
  amb = await criarAmbiente({ env: { DASHBOARD_CACHE_MS: '0' } });
  emp = await amb.criarEmpresa();
  await consultar(amb.bancoControle, 'update empresas set limite_terminais = 60 where codigo = $1', [
    emp.codigo,
  ]);
  contexto = amb.servicos.resolvedor.contexto((await amb.servicos.resolvedor.porCodigo(emp.codigo))!);
  loja = await criarLoja(emp.nomeBanco, 1, 'Loja 1 - Centro');
  tokenAdmin = await amb.entrar(emp.codigo, 'admin', emp.senha);
  operador = await idDe("select id from usuarios where login = 'admin'");
  const forma = (descricao: string) =>
    idDe('select id from formas_pagamento where descricao = $1 and excluido_em is null', [descricao]);
  dinheiro = await forma('Dinheiro');
  pix = await forma('PIX');
  debito = await forma('Cartão de Débito');
  credito = await forma('Cartão de Crédito Parcelado');
  caderneta = await forma('Caderneta');
  planoVendas = await idDe("select id from planos_contas where chave_sistema = 'vendas_pdv'");
  planoDevolucoes = await idDe("select id from planos_contas where chave_sistema = 'devolucoes_vendas'");
  const conta = (descricao: string, tipo: string, lojaId: string | null = null) =>
    idDe(
      `insert into contas_correntes (descricao, tipo, loja_id, banco_codigo, data_saldo)
         values ($1, $2, $3, $4, '2020-01-01') returning id`,
      [descricao, tipo, lojaId, tipo === 'caixa' ? null : '001'],
    );
  banco = await conta('Banco do PIX', 'conta_corrente');
  adquirente = await conta('Adquirente do cartão', 'adquirente');
  cofre = await conta('Cofre da Loja 1', 'caixa', loja);
  // A loja de teste entra direto no banco, sem a "Caixa – loja" (a pós-migração a cria, F4-B5).
  caixaLoja = await idDe(
    `insert into contas_correntes (descricao, tipo, loja_id, data_saldo, chave_sistema)
       values ('Caixa – Loja 1', 'caixa', $1::uuid, '2020-01-01', 'caixa_loja:' || $1::text) returning id`,
    [loja],
  );
  await consultar(
    emp.nomeBanco,
    'update formas_pagamento set plano_contas_id = $1 where id = any($2::uuid[])',
    [planoVendas, [dinheiro, pix, debito, credito, caderneta]],
  );
  await consultar(emp.nomeBanco, 'update formas_pagamento set conta_corrente_id = $1 where id = $2', [
    banco,
    pix,
  ]);
  await consultar(
    emp.nomeBanco,
    'update formas_pagamento set conta_corrente_id = $1 where id = any($2::uuid[])',
    [adquirente, [debito, credito]],
  );
  await consultar(emp.nomeBanco, 'insert into caixas (loja_id, numero, sistema) values ($1, 0, true)', [
    loja,
  ]);
  cliente = await idDe(
    "insert into pessoas (nome, tipo, limite_compras) values ('Cliente dos Estornos', 'PF', 1000) returning id",
  );
  const un = await idDe("select id from unidades_medida where sigla = 'UN' and excluido_em is null");
  const r = await amb
    .http()
    .post('/api/produtos')
    .set(bearer())
    .send({ nome: 'CERVEJA F4B17', unidadeId: un, precoVenda: '10', precoCusto: '4' });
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

  // A venda de débito de uma sessão fechada antes de ligar: nenhuma conta (a origem que não existe).
  const p = await novoPonto();
  const a = abertura(p, '0.00');
  const v = venda(p, idSessao(a), [noDebito('20.00')]);
  await pushOk(p, [
    evento(p, 'caixa.aberto', a),
    evento(p, 'venda.finalizada', v),
    evento(p, 'caixa.fechado', fechamento(p, idSessao(a))),
  ]);
  antes = { ponto: p, venda: v };

  const liga = await amb
    .http()
    .put('/api/configuracoes')
    .set(bearer())
    .send({ lojaId: null, valores: { 'financeiro.integracao_ligada': true } });
  expect(liga.status, JSON.stringify(liga.body)).toBe(200);
  await destinoDaSangria(cofre);
}, 120_000);

afterAll(async () => {
  await amb?.fechar();
});

describe('o cancelamento no caixa', () => {
  it('por_sessao: duas vendas da mesma sessão, um estorno_venda por venda × forma; a conta da sessão intacta; o reenvio e o retroativo não duplicam', async () => {
    const p = await novoPonto();
    const a = abertura(p, '0.00');
    const s = idSessao(a);
    const v1 = venda(p, s, [emDinheiro('30.00'), emPix('20.00')]);
    const v2 = venda(p, s, [emDinheiro('12.00')]);
    await pushOk(p, [
      evento(p, 'caixa.aberto', a),
      evento(p, 'venda.finalizada', v1),
      evento(p, 'venda.finalizada', v2),
    ]);
    const [caixaAntes, bancoAntes] = [await saldoDe(caixaLoja), await saldoDe(banco)];
    const c1 = cancelamento(p, s, v1, noMeio);
    const [r1, r2] = await pushOk(p, [
      evento(p, 'venda.cancelada', c1),
      evento(p, 'venda.cancelada', cancelamento(p, s, v2, noMeio)),
    ]);
    expect((r1!.resultado!.financeiro as { contas: string[] }).contas, JSON.stringify(r1)).toHaveLength(2);
    expect((r2!.resultado!.financeiro as { contas: string[] }).contas, JSON.stringify(r2)).toHaveLength(1);
    expect(await documentosDe('estorno_venda', v1.vendas.id)).toEqual(
      porItem([quitado(dinheiro, caixaLoja, '30.00'), quitado(pix, banco, '20.00')]),
    );
    expect(await documentosDe('estorno_venda', v2.vendas.id)).toEqual([
      quitado(dinheiro, caixaLoja, '12.00'),
    ]);
    expect(await saldoDe(caixaLoja)).toBe(caixaAntes - 42);
    expect(await saldoDe(banco)).toBe(bancoAntes - 20);

    // O fechamento consolida as duas vendas (a cancelada conta, F4-B16): a conta da sessão e o estorno se anulam.
    await pushOk(p, [evento(p, 'caixa.fechado', fechamento(p, s))]);
    const sessao = await consultar<{ origem_item: string; valor_total: string }>(
      emp.nomeBanco,
      `select origem_item, valor_total::text from contas_financeiras
        where origem = 'sessao_caixa' and origem_id = $1 and excluido_em is null order by origem_item`,
      [s],
    );
    expect(sessao).toEqual(
      [
        { origem_item: `${dinheiro}:1`, valor_total: '42.00' },
        { origem_item: `${pix}:1`, valor_total: '20.00' },
      ].sort((x, y) => (x.origem_item < y.origem_item ? -1 : 1)),
    );
    expect(await saldoDe(caixaLoja)).toBe(caixaAntes);
    expect(await saldoDe(banco)).toBe(bancoAntes);
    await extratoBate(caixaLoja);
    await extratoBate(banco);

    // O cancelamento reenviado num evento novo e o retroativo não lançam de novo.
    const [denovo] = await push(p, [evento(p, 'venda.cancelada', c1)]);
    expect(denovo!.status).not.toBe('rejeitado');
    const ret = await naEmpresa((tx) =>
      aplicarEstornoDaVenda(tx, v1.vendas.id, { canal: 'retroativo', origem: { origem: 'sistema' } }),
    );
    expect(ret).toMatchObject({ situacao: 'gerado', baixasEstornadas: 0, contasCanceladas: 0 });
    expect(ret.situacao === 'gerado' && ret.contas.every((c) => !c.criada)).toBe(true);
    expect(await documentosDe('estorno_venda', v1.vendas.id)).toHaveLength(2);
    expect(await saldoDe(caixaLoja)).toBe(caixaAntes);
  });

  it('por_venda: "Venda cancelada estorna baixas e cancela parcelas em aberto"; o extrato mostra o estorno', async () => {
    await porVenda(async () => {
      const p = await novoPonto();
      const a = abertura(p, '0.00');
      const s = idSessao(a);
      const v = venda(p, s, [emDinheiro('25.00'), noDebito('40.00')]);
      await pushOk(p, [evento(p, 'caixa.aberto', a), evento(p, 'venda.finalizada', v)]);
      const antesDoCancelamento = await parcelasDaVenda(v.vendas.id);
      expect(antesDoCancelamento.map((x) => [x.forma_pagamento_id, x.situacao, x.baixas])).toEqual([
        [dinheiro, 'quitada', 1],
        [debito, 'em_aberto', 0],
      ]);
      const caixaAntes = await saldoDe(caixaLoja);
      const [r] = await pushOk(p, [evento(p, 'venda.cancelada', cancelamento(p, s, v, noMeio))]);
      expect(r!.resultado, JSON.stringify(r)).toMatchObject({
        financeiro: { baixas_estornadas: 1, contas_canceladas: 2 },
      });
      expect(
        (await parcelasDaVenda(v.vendas.id)).map((x) => [
          x.forma_pagamento_id,
          x.situacao,
          x.baixas,
          x.estornos,
        ]),
      ).toEqual([
        [dinheiro, 'cancelada', 1, 1],
        [debito, 'cancelada', 0, 0],
      ]);
      expect(await documentosDe('estorno_venda', v.vendas.id)).toEqual([]);
      expect(await saldoDe(caixaLoja)).toBe(caixaAntes - 25);
      const extrato = await extratoBate(caixaLoja);
      expect(
        extrato.linhas.find(
          (l) => l.origem === 'estorno' && l.contaFinanceiraId === antesDoCancelamento[0]!.conta_id,
        ),
      ).toMatchObject({ natureza: 'saida', valor: '-25.00', contaFinanceiraTipo: 'receber' });
    });
  });

  it('a caderneta cancelada: as parcelas canceladas, o crédito da pessoa devolvido e descendo no pull', async () => {
    const p = await novoPonto();
    const a = abertura(p, '0.00');
    const s = idSessao(a);
    const v = vendaCaderneta(p, s, '50.00');
    await pushOk(p, [evento(p, 'caixa.aberto', a), evento(p, 'venda.finalizada', v)]);
    const aberto = await saldoAbertoDoCliente();
    expect((await parcelasDaVenda(v.vendas.id)).map((x) => x.situacao)).toEqual(['em_aberto', 'em_aberto']);
    const [r] = await pushOk(p, [evento(p, 'venda.cancelada', cancelamento(p, s, v, noMeio))]);
    expect(r!.resultado, JSON.stringify(r)).toMatchObject({ financeiro: { contas_canceladas: 1 } });
    expect((await parcelasDaVenda(v.vendas.id)).map((x) => x.situacao)).toEqual(['cancelada', 'cancelada']);
    expect(await saldoAbertoDoCliente()).toBe(aberto - 50);
    const desceu = await pull(p, 'pessoas');
    const linhas = desceu.filter(
      (x) => x.tabela === 'saldos_credito_pessoas' && x.linha.pessoa_id === cliente,
    );
    expect(linhas.length, JSON.stringify(desceu.map((x) => x.tabela))).toBeGreaterThan(0);
    expect(Number(linhas.at(-1)!.linha.saldo_aberto)).toBe(aberto - 50);
  });

  it('O22: o débito devolvido em dinheiro deixa a conta da adquirente e tira o dinheiro da "Caixa – loja"', async () => {
    const p = await novoPonto();
    const a = abertura(p, '0.00');
    const s = idSessao(a);
    const v = venda(p, s, [noDebito('40.00')]);
    await pushOk(p, [evento(p, 'caixa.aberto', a), evento(p, 'venda.finalizada', v)]);
    const caixaAntes = await saldoDe(caixaLoja);
    const [r] = await pushOk(p, [
      evento(
        p,
        'venda.cancelada',
        cancelamento(p, s, v, () => 'devolvido_em_dinheiro'),
      ),
    ]);
    expect((r!.resultado!.financeiro as { contas: string[] }).contas, JSON.stringify(r)).toHaveLength(1);
    expect((await parcelasDaVenda(v.vendas.id)).map((x) => x.situacao)).toEqual(['em_aberto']);
    expect(await documentosDe('estorno_venda', v.vendas.id)).toEqual([
      quitado(`${debito}:gaveta`, caixaLoja, '40.00'),
    ]);
    expect(await saldoDe(caixaLoja)).toBe(caixaAntes - 40);
    await extratoBate(caixaLoja);
  });

  it('o "Cancelar e refazer" (transferido) não estorna nada: no cancelamento, na venda nova e no retroativo', async () => {
    const p = await novoPonto();
    const a = abertura(p, '0.00');
    const s = idSessao(a);
    const original = venda(p, s, [noDebito('35.00')]);
    await pushOk(p, [evento(p, 'caixa.aberto', a), evento(p, 'venda.finalizada', original)]);
    const [conta] = await parcelasDaVenda(original.vendas.id);
    const [c] = await pushOk(p, [
      evento(
        p,
        'venda.cancelada',
        cancelamento(p, s, original, () => 'transferido'),
      ),
    ]);
    expect(c!.resultado, JSON.stringify(c)).toMatchObject({ financeiro: { anotacoes: ['transferido'] } });
    expect(c!.resultado!.financeiro).not.toHaveProperty('contas');
    expect(c!.resultado!.financeiro).not.toHaveProperty('contas_canceladas');
    const nova = venda(p, s, [noDebito('35.00')]);
    (nova.pagamentos_venda[0] as Payload).transferido_de_id = original.pagamentos_venda[0]!.id;
    const [n] = await pushOk(p, [evento(p, 'venda.finalizada', nova, 3)]);
    expect(n!.resultado, JSON.stringify(n)).toMatchObject({ financeiro: { religadas: 1 } });
    // O retroativo da original sem o `estorno` gravado (o caixa que não mandou): a venda nova refez o pagamento.
    const ret = await naEmpresa((tx) =>
      aplicarEstornoDaVenda(tx, original.vendas.id, {
        canal: 'retroativo',
        origem: { origem: 'sistema' },
        estornos: new Map(),
      }),
    );
    expect(ret).toMatchObject({ situacao: 'gerado', baixasEstornadas: 0, contasCanceladas: 0, contas: [] });
    const [parcela] = await consultar<{ situacao: string; pagamento_venda_id: string }>(
      emp.nomeBanco,
      'select situacao, pagamento_venda_id from parcelas_financeiras where conta_id = $1',
      [conta!.conta_id],
    );
    expect(parcela).toEqual({ situacao: 'em_aberto', pagamento_venda_id: nova.pagamentos_venda[0]!.id });
  });

  it('a venda de antes da integração cancelada depois: nada, sem erro nem pendência', async () => {
    const { ponto: p, venda: v } = antes;
    const a = abertura(p, '0.00');
    const [, r] = await pushOk(p, [
      evento(p, 'caixa.aberto', a),
      evento(p, 'venda.cancelada', cancelamento(p, idSessao(a), v, noMeio)),
    ]);
    expect(r!.resultado, JSON.stringify(r)).toMatchObject({ financeiro: { anotacoes: ['sem_original'] } });
    expect(r!.resultado!.financeiro).not.toHaveProperty('contas');
    expect(await parcelasDaVenda(v.vendas.id)).toEqual([]);
    expect(await documentosDe('estorno_venda', v.vendas.id)).toEqual([]);
    expect(await alertaDoEstorno(v.vendas.id)).toBeUndefined();
  });
});

describe('o cancelamento duplo (SYNC 10.4)', () => {
  it('o ERP depois o caixa: o estorno do ERP fica, e o dinheiro que o caixa também devolveu sai da "Caixa – loja"', async () => {
    const p = await novoPonto();
    const a = abertura(p, '0.00');
    const s = idSessao(a);
    const v = venda(p, s, [emDinheiro('20.00')]);
    await pushOk(p, [
      evento(p, 'caixa.aberto', a),
      evento(p, 'venda.finalizada', v),
      evento(p, 'caixa.fechado', fechamento(p, s, { sangria: '20.00' })),
    ]);
    await terminalEmDia(p);
    const [cofreAntes, caixaAntes] = [await saldoDe(cofre), await saldoDe(caixaLoja)];
    const r = await cancelarNoErp(v.vendas.id, { formaDevolucao: 'dinheiro_cofre' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(await documentosDe('estorno_venda', v.vendas.id)).toEqual([quitado(dinheiro, cofre, '20.00')]);
    const [aud] = await consultar<{ depois: Payload }>(
      emp.nomeBanco,
      "select depois from auditoria where entidade = 'vendas' and registro_id = $1 and acao = 'cancelar'",
      [v.vendas.id],
    );
    expect(aud!.depois).toMatchObject({ financeiro: { contas: [expect.any(String)] } });
    expect(aud!.depois).not.toHaveProperty('pendente_fase_4');
    expect(await saldoDe(cofre)).toBe(cofreAntes - 20);

    const canc = cancelamento(p, s, v, noMeio);
    const [c] = await pushOk(p, [evento(p, 'venda.cancelada', canc)]);
    expect(c!.resultado, JSON.stringify(c)).toMatchObject({
      cancelamento_duplo: true,
      financeiro_devolucoes_gaveta: 1,
    });
    // O estorno do ERP não se repete; a gaveta que também devolveu tem a saída dela (o documento = a linha da gaveta).
    expect(await documentosDe('estorno_venda', v.vendas.id)).toHaveLength(1);
    const linha = canc.movimentos_caixa[0]!.id;
    expect(await movimentosDe(linha)).toEqual([
      { conta_corrente_id: caixaLoja, natureza: 'saida', valor: '20.00', origem: 'devolucao' },
    ]);
    expect(await ladoDaGaveta(linha)).not.toBeNull();
    expect([await saldoDe(cofre), await saldoDe(caixaLoja)]).toEqual([cofreAntes - 20, caixaAntes - 20]);
    await extratoBate(cofre);
    await extratoBate(caixaLoja);
    // O reenvio não lança de novo.
    await pushOk(p, [evento(p, 'venda.cancelada', canc)]);
    expect(await movimentosDe(linha)).toHaveLength(1);
  });

  it('o caixa depois o ERP: o ERP recusa com 409 e nada se repete', async () => {
    const p = await novoPonto();
    const a = abertura(p, '0.00');
    const s = idSessao(a);
    const v = venda(p, s, [emDinheiro('15.00')]);
    await pushOk(p, [
      evento(p, 'caixa.aberto', a),
      evento(p, 'venda.finalizada', v),
      evento(p, 'venda.cancelada', cancelamento(p, s, v, noMeio)),
      evento(p, 'caixa.fechado', fechamento(p, s)),
    ]);
    await terminalEmDia(p);
    expect(await documentosDe('estorno_venda', v.vendas.id)).toEqual([quitado(dinheiro, caixaLoja, '15.00')]);
    const cofreAntes = await saldoDe(cofre);
    const r = await cancelarNoErp(v.vendas.id, { formaDevolucao: 'dinheiro_cofre' });
    expect(r.status, JSON.stringify(r.body)).toBe(409);
    expect(await documentosDe('estorno_venda', v.vendas.id)).toHaveLength(1);
    expect(await saldoDe(cofre)).toBe(cofreAntes);
  });
});

describe('o cancelamento pelo ERP, com cada forma de devolução', () => {
  it('dinheiro_cofre: a saída do cofre em "Devoluções de vendas"; a conta quitada da venda fica', async () => {
    const [cofreAntes, caixaAntes] = [await saldoDe(cofre), await saldoDe(caixaLoja)];
    const id = await finalizarNoErp({
      itens: itens('2'),
      pagamentos: [{ formaPagamentoId: dinheiro, valor: '20.00' }],
    });
    const r = await cancelarNoErp(id, { formaDevolucao: 'dinheiro_cofre' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect((await parcelasDaVenda(id)).map((x) => [x.situacao, x.baixas, x.estornos])).toEqual([
      ['quitada', 1, 0],
    ]);
    expect(await documentosDe('estorno_venda', id)).toEqual([quitado(dinheiro, cofre, '20.00')]);
    expect([await saldoDe(cofre), await saldoDe(caixaLoja)]).toEqual([cofreAntes - 20, caixaAntes + 20]);
    await extratoBate(cofre);
    await extratoBate(caixaLoja);
  });

  it('estorno_pix: a saída da conta do PIX', async () => {
    const bancoAntes = await saldoDe(banco);
    const id = await finalizarNoErp({
      itens: itens('3'),
      pagamentos: [{ formaPagamentoId: pix, valor: '30.00' }],
    });
    expect(await saldoDe(banco)).toBe(bancoAntes + 30);
    const r = await cancelarNoErp(id, { formaDevolucao: 'estorno_pix' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(await documentosDe('estorno_venda', id)).toEqual([quitado(pix, banco, '30.00')]);
    expect(await saldoDe(banco)).toBe(bancoAntes);
    await extratoBate(banco);
  });

  it('estorno_cartao: as parcelas em aberto canceladas; a já paga pela adquirente vira a conta a pagar da devolução', async () => {
    const id = await finalizarNoErp({
      itens: itens('9'),
      pagamentos: [{ formaPagamentoId: credito, valor: '90.00', parcelas: 3 }],
    });
    const parcelas = await parcelasDaVenda(id);
    expect(parcelas.map((x) => x.situacao)).toEqual(['em_aberto', 'em_aberto', 'em_aberto']);
    const [{ id: primeira }] = (await consultar<{ id: string }>(
      emp.nomeBanco,
      'select id from parcelas_financeiras where conta_id = $1 and numero = 1',
      [parcelas[0]!.conta_id],
    )) as [{ id: string }];
    const baixa = await amb
      .http()
      .post(`/api/contas-receber/parcelas/${primeira}/baixar`)
      .set(bearer())
      .send({
        dataPagamento: await hojeNaLoja(),
        valorPago: parcelas[0]!.valor,
        contaCorrenteId: adquirente,
      });
    expect(baixa.status, JSON.stringify(baixa.body)).toBe(201);
    const r = await cancelarNoErp(id, { formaDevolucao: 'estorno_cartao' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect((await parcelasDaVenda(id)).map((x) => x.situacao)).toEqual(['quitada', 'cancelada', 'cancelada']);
    expect(await documentosDe('devolucao', id)).toEqual([
      {
        tipo: 'pagar',
        origem_item: `cancelamento:${parcelas[0]!.conta_id}`,
        pessoa_id: null,
        conta_corrente_prevista_id: adquirente,
        plano_contas_id: planoDevolucoes,
        valor_total: parcelas[0]!.valor,
        situacao: 'em_aberto',
        baixa_em: null,
      },
    ]);
    expect(await documentosDe('estorno_venda', id)).toEqual([]);
    await extratoBate(adquirente);
  });

  it('estorno_cartao do débito em aberto: só a conta cancelada', async () => {
    const id = await finalizarNoErp({
      itens: itens('4'),
      pagamentos: [{ formaPagamentoId: debito, valor: '40.00' }],
    });
    const r = await cancelarNoErp(id, { formaDevolucao: 'estorno_cartao' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect((await parcelasDaVenda(id)).map((x) => x.situacao)).toEqual(['cancelada']);
    expect([...(await documentosDe('devolucao', id)), ...(await documentosDe('estorno_venda', id))]).toEqual(
      [],
    );
  });

  it('vale: nada lançado (o vale novo carrega o valor); a conta quitada da venda fica', async () => {
    const id = await finalizarNoErp({
      itens: itens('1'),
      pagamentos: [{ formaPagamentoId: dinheiro, valor: '10.00' }],
    });
    const cofreAntes = await saldoDe(cofre);
    const r = await cancelarNoErp(id, { formaDevolucao: 'vale', clienteValeId: cliente });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect((await parcelasDaVenda(id)).map((x) => x.situacao)).toEqual(['quitada']);
    expect(await documentosDe('estorno_venda', id)).toEqual([]);
    expect(await saldoDe(cofre)).toBe(cofreAntes);
  });

  it('a pendência (a conta do cofre inativa) recusa com 422 financeiro_pendente, e a venda continua finalizada', async () => {
    const id = await finalizarNoErp({
      itens: itens('1'),
      pagamentos: [{ formaPagamentoId: dinheiro, valor: '10.00' }],
    });
    const inativa = await idDe(
      `insert into contas_correntes (descricao, tipo, loja_id, data_saldo, ativa)
         values ('Cofre desativado', 'caixa', $1, '2020-01-01', false) returning id`,
      [loja],
    );
    await destinoDaSangria(inativa);
    try {
      const r = await cancelarNoErp(id, { formaDevolucao: 'dinheiro_cofre' });
      expect(r.status, JSON.stringify(r.body)).toBe(422);
      expect(r.body.detalhes).toMatchObject({ codigo: 'financeiro_pendente' });
    } finally {
      await destinoDaSangria(cofre);
    }
    const [v] = await consultar<{ status: string }>(
      emp.nomeBanco,
      'select status from vendas where id = $1',
      [id],
    );
    expect(v!.status).toBe('finalizada');
    expect(await documentosDe('estorno_venda', id)).toEqual([]);
    const r = await cancelarNoErp(id, { formaDevolucao: 'dinheiro_cofre' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(await documentosDe('estorno_venda', id)).toEqual([quitado(dinheiro, cofre, '10.00')]);
  });
});

describe('a devolução pelo ERP', () => {
  it('duas devoluções parciais em dinheiro: duas saídas do cofre, sem colidir; cancelar uma estorna a dela', async () => {
    const id = await finalizarNoErp({
      itens: itens('5'),
      pagamentos: [{ formaPagamentoId: dinheiro, valor: '50.00' }],
    });
    const item = await itemDaVenda(id);
    const cofreAntes = await saldoDe(cofre);
    const [t1, t2] = [uuidv7(), uuidv7()];
    const d1 = await devolver(id, { id: t1, itens: [{ itemVendaId: item, quantidade: '2' }] });
    expect(d1.status, JSON.stringify(d1.body)).toBe(200);
    const d2 = await devolver(id, { id: t2, itens: [{ itemVendaId: item, quantidade: '1' }] });
    expect(d2.status, JSON.stringify(d2.body)).toBe(200);
    expect(await movimentosDe(t1)).toEqual([
      { conta_corrente_id: cofre, natureza: 'saida', valor: '20.00', origem: 'devolucao' },
    ]);
    expect(await movimentosDe(t2)).toEqual([
      { conta_corrente_id: cofre, natureza: 'saida', valor: '10.00', origem: 'devolucao' },
    ]);
    expect(await saldoDe(cofre)).toBe(cofreAntes - 30);
    await extratoBate(cofre);
    // A venda quitada não muda: o dinheiro devolvido é uma saída à parte.
    expect((await parcelasDaVenda(id)).map((x) => x.situacao)).toEqual(['quitada']);

    const c = await cancelarDevolucao(id, t1);
    expect(c.status, JSON.stringify(c.body)).toBe(200);
    expect(await movimentosDe(t1)).toEqual([
      { conta_corrente_id: cofre, natureza: 'saida', valor: '20.00', origem: 'devolucao' },
      { conta_corrente_id: cofre, natureza: 'entrada', valor: '20.00', origem: 'estorno' },
    ]);
    expect(await movimentosDe(t2)).toHaveLength(1);
    expect(await saldoDe(cofre)).toBe(cofreAntes - 10);
    await extratoBate(cofre);
  });

  it('a devolução parcial a prazo abate a última parcela, com o crédito refeito; o cancelamento da devolução a reabre', async () => {
    const id = await finalizarNoErp({
      clienteId: cliente,
      itens: itens('5'),
      pagamentos: [
        { formaPagamentoId: dinheiro, valor: '30.00' },
        { formaPagamentoId: caderneta, valor: '20.00', parcelas: 2 },
      ],
    });
    const aPrazo = async () =>
      (await parcelasDaVenda(id)).filter((x) => x.forma_pagamento_id === caderneta).map((x) => x.situacao);
    expect(await aPrazo()).toEqual(['em_aberto', 'em_aberto']);
    const aberto = await saldoAbertoDoCliente();
    const item = await itemDaVenda(id);
    const t = uuidv7();
    const d = await devolver(id, { id: t, resolucao: null, itens: [{ itemVendaId: item, quantidade: '1' }] });
    expect(d.status, JSON.stringify(d.body)).toBe(200);
    expect(await aPrazo()).toEqual(['em_aberto', 'cancelada']);
    expect(await saldoAbertoDoCliente()).toBe(aberto - 10);
    expect(await movimentosDe(t)).toEqual([]);

    const c = await cancelarDevolucao(id, t);
    expect(c.status, JSON.stringify(c.body)).toBe(200);
    expect(await aPrazo()).toEqual(['em_aberto', 'em_aberto']);
    expect(await saldoAbertoDoCliente()).toBe(aberto);
  });
});

describe('a troca e o resgate do vale no caixa', () => {
  it('a troca em dinheiro sai da "Caixa – loja" (origem = a troca), ligada à linha da gaveta; a troca por vale não lança', async () => {
    const p = await novoPonto();
    const a = abertura(p, '0.00');
    const s = idSessao(a);
    const v = venda(p, s, [emDinheiro('30.00')]);
    await pushOk(p, [evento(p, 'caixa.aberto', a), evento(p, 'venda.finalizada', v)]);
    const caixaAntes = await saldoDe(caixaLoja);
    const emDinheiroNaGaveta = troca(p, s, v, 'dinheiro');
    const emVale = troca(p, s, v, 'vale_troca');
    const [r, rv] = await pushOk(p, [
      evento(p, 'troca.registrada', emDinheiroNaGaveta),
      evento(p, 'troca.registrada', emVale),
    ]);
    expect(r!.resultado, JSON.stringify(r)).toMatchObject({ financeiro: { movimento: expect.any(String) } });
    expect(rv!.resultado).not.toHaveProperty('financeiro');
    const trocaId = emDinheiroNaGaveta.trocas.id;
    expect(await movimentosDe(trocaId)).toEqual([
      { conta_corrente_id: caixaLoja, natureza: 'saida', valor: '10.00', origem: 'devolucao' },
    ]);
    expect(await ladoDaGaveta(emDinheiroNaGaveta.movimentos_caixa[0]!.id)).toBe(
      (r!.resultado!.financeiro as { movimento: string }).movimento,
    );
    expect(await movimentosDe(emVale.trocas.id)).toEqual([]);
    expect(await saldoDe(caixaLoja)).toBe(caixaAntes - 10);
    await extratoBate(caixaLoja);
  });

  it('o resgate do vale em dinheiro sai da "Caixa – loja" (origem = o movimento do vale)', async () => {
    const p = await novoPonto();
    const a = abertura(p, '0.00');
    const s = idSessao(a);
    const valeId = uuidv7();
    const emitido = {
      vales: [valeDoCaixa(p, valeId, '25.00', { tipo: 'manual', id: null })],
      movimentos_vale: [
        {
          id: uuidv7(),
          vale_id: valeId,
          tipo: 'emissao',
          valor: '25.00',
          venda_id: null,
          pagamento_venda_id: null,
          troca_id: null,
          terminal_id: p.terminal,
          usuario_id: operador,
          ocorrido_em: horasAtras(0.5),
        },
      ],
    };
    const movimentoVale = uuidv7();
    const movimentoCaixa = uuidv7();
    const resgate = {
      movimentos_vale: [
        {
          id: movimentoVale,
          vale_id: valeId,
          tipo: 'utilizacao',
          valor: '-25.00',
          venda_id: null,
          pagamento_venda_id: null,
          troca_id: null,
          terminal_id: p.terminal,
          usuario_id: operador,
          ocorrido_em: horasAtras(0.25),
        },
      ],
      movimentos_caixa: [
        {
          id: movimentoCaixa,
          sessao_caixa_id: s,
          ...linhaDoPonto(p),
          tipo: 'devolucao_troca',
          forma_pagamento_id: null,
          valor: '25.00',
          operador_id: operador,
          quem_retira_usuario_id: null,
          quem_retira_nome: null,
          observacao: 'Resgate do vale',
          inf_adicionais: null,
          ocorrido_em: horasAtras(0.25),
          autorizado_por_id: operador,
          troca_id: null,
        },
      ],
      saldo_local_antes: '25.00',
    };
    const caixaAntes = await saldoDe(caixaLoja);
    const [, , r] = await pushOk(p, [
      evento(p, 'caixa.aberto', a),
      evento(p, 'vale.emitido', emitido),
      evento(p, 'vale.utilizado', resgate),
    ]);
    expect(r!.resultado, JSON.stringify(r)).toMatchObject({ financeiro: { movimento: expect.any(String) } });
    expect(await movimentosDe(movimentoVale)).toEqual([
      { conta_corrente_id: caixaLoja, natureza: 'saida', valor: '25.00', origem: 'devolucao' },
    ]);
    expect(await ladoDaGaveta(movimentoCaixa)).not.toBeNull();
    expect(await saldoDe(caixaLoja)).toBe(caixaAntes - 25);
    await extratoBate(caixaLoja);
  });
});

describe('os casos da revisão do F4-B17', () => {
  /** A despesa da baixa interna da venda (`origem = baixa_interna`): a situação de cada parcela e os estornos. */
  const despesaDaBaixaInterna = (vendaId: string) =>
    consultar<{ situacao: string; baixas: number; estornos: number }>(
      emp.nomeBanco,
      `select p.situacao,
              (select count(*)::int from baixas_financeiras b where b.parcela_id = p.id and b.estorno_de_id is null)
                as baixas,
              (select count(*)::int from baixas_financeiras b where b.parcela_id = p.id and b.estorno_de_id is not null)
                as estornos
         from contas_financeiras c join parcelas_financeiras p on p.conta_id = c.id and p.excluido_em is null
        where c.origem = 'baixa_interna' and c.origem_id = $1 and c.excluido_em is null`,
      [vendaId],
    );
  const alertaAberto = async (chave: string) =>
    (
      await consultar<{ n: number }>(
        emp.nomeBanco,
        `select count(*)::int as n from alertas
          where tipo = $1 and chave_deduplicacao = $2 and resolvido_em is null and excluido_em is null`,
        [ALERTA_FINANCEIRO_PENDENTE, chave],
      )
    )[0]!.n > 0;
  const previa = async (vendaId: string) => {
    const r = await amb.http().get(`/api/vendas/${vendaId}/cancelamento`).set(bearer());
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    return r.body as { exigeFormaDevolucao: boolean; valorADevolver: string };
  };
  const baixarManual = async (contaId: string, numero: number, valor: string) => {
    const parcela = await idDe('select id from parcelas_financeiras where conta_id = $1 and numero = $2', [
      contaId,
      numero,
    ]);
    const r = await amb
      .http()
      .post(`/api/contas-receber/parcelas/${parcela}/baixar`)
      .set(bearer())
      .send({ dataPagamento: await hojeNaLoja(), valorPago: valor, contaCorrenteId: cofre });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
  };
  const auditoriaDaDevolucao = async (trocaId: string) =>
    (
      await consultar<{ depois: Payload }>(
        emp.nomeBanco,
        "select depois from auditoria where entidade = 'trocas' and registro_id = $1 and acao = 'criar'",
        [trocaId],
      )
    )[0]!.depois;
  const integracao = (ligada: boolean) =>
    consultar(
      emp.nomeBanco,
      "update configuracoes set valor = to_jsonb($1::boolean) where chave = 'financeiro.integracao_ligada'",
      [ligada],
    );
  let loja2: string | undefined;
  const segundaLoja = async () => (loja2 ??= await criarLoja(emp.nomeBanco, 2, 'Loja 2 - Bairro'));

  it('a baixa interna de caixa fechado cancelada pelo ERP (por_sessao): só a despesa se desfaz, sem forma nem 422', async () => {
    const baixa = await idDe(
      "select id from formas_pagamento where tipo_forma = 'consumo_interno' and excluido_em is null order by ordem limit 1",
    );
    await consultar(emp.nomeBanco, 'update formas_pagamento set ativa = true where id = $1', [baixa]);
    const p = await novoPonto();
    const a = abertura(p, '0.00');
    const s = idSessao(a);
    const v = venda(p, s, [
      {
        forma: baixa,
        tipo: 'consumo_interno',
        valor: '10.00',
        extra: { descricao_forma: 'Avarias', meio_pagamento_fiscal: '90', lanca_quitada: true },
      },
    ]);
    (v as unknown as Payload).vasilhames = [];
    await pushOk(p, [
      evento(p, 'caixa.aberto', a),
      evento(p, 'venda.finalizada', v, 3),
      evento(p, 'caixa.fechado', fechamento(p, s)),
    ]);
    await terminalEmDia(p);
    expect(await despesaDaBaixaInterna(v.vendas.id)).toEqual([
      { situacao: 'quitada', baixas: 1, estornos: 0 },
    ]);
    expect(await previa(v.vendas.id)).toMatchObject({ exigeFormaDevolucao: false, valorADevolver: '0.00' });
    const r = await cancelarNoErp(v.vendas.id, {});
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(await despesaDaBaixaInterna(v.vendas.id)).toEqual([
      { situacao: 'cancelada', baixas: 1, estornos: 1 },
    ]);
    expect(await documentosDe('estorno_venda', v.vendas.id)).toEqual([]);
  });

  it('a caderneta do caixa fechado: o crédito sai do valor a devolver (não pede forma) e as parcelas se cancelam', async () => {
    const p = await novoPonto();
    const a = abertura(p, '0.00');
    const s = idSessao(a);
    const v = vendaCaderneta(p, s, '30.00');
    await pushOk(p, [
      evento(p, 'caixa.aberto', a),
      evento(p, 'venda.finalizada', v),
      evento(p, 'caixa.fechado', fechamento(p, s)),
    ]);
    await terminalEmDia(p);
    expect(await previa(v.vendas.id)).toMatchObject({ exigeFormaDevolucao: false, valorADevolver: '0.00' });
    const r = await cancelarNoErp(v.vendas.id, {});
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect((await parcelasDaVenda(v.vendas.id)).map((x) => x.situacao)).toEqual(['cancelada', 'cancelada']);
  });

  it('a venda do ERP na caderneta já recebida em parte: 422 credito_recebido, sem estornar o recebimento', async () => {
    const id = await finalizarNoErp({
      clienteId: cliente,
      itens: itens('2'),
      pagamentos: [{ formaPagamentoId: caderneta, valor: '20.00', parcelas: 2 }],
    });
    const [k] = await parcelasDaVenda(id);
    await baixarManual(k!.conta_id, 1, '10.00');
    expect(await previa(id)).toMatchObject({ exigeFormaDevolucao: false, valorADevolver: '0.00' });
    const r = await cancelarNoErp(id, {});
    expect(r.status, JSON.stringify(r.body)).toBe(422);
    expect(r.body.detalhes).toMatchObject({
      codigo: 'financeiro_pendente',
      pendencias: [expect.objectContaining({ motivo: 'credito_recebido' })],
    });
    expect((await parcelasDaVenda(id)).map((x) => [x.situacao, x.estornos])).toEqual([
      ['quitada', 0],
      ['em_aberto', 0],
    ]);
  });

  it('a sessão fechada com o financeiro pendente: o dinheiro do cofre devolvido pelo ERP sai agora', async () => {
    const p = await novoPonto();
    const a = abertura(p, '0.00');
    const s = idSessao(a);
    const v = venda(p, s, [emDinheiro('10.00')]);
    await consultar(emp.nomeBanco, 'update contas_correntes set ativa = false where id = $1', [caixaLoja]);
    try {
      await pushOk(p, [
        evento(p, 'caixa.aberto', a),
        evento(p, 'venda.finalizada', v),
        evento(p, 'caixa.fechado', fechamento(p, s)),
      ]);
    } finally {
      await consultar(emp.nomeBanco, 'update contas_correntes set ativa = true where id = $1', [caixaLoja]);
    }
    expect(await alertaAberto(`financeiro_pendente_sessao:${s}`)).toBe(true);
    await terminalEmDia(p);
    const r = await cancelarNoErp(v.vendas.id, { formaDevolucao: 'dinheiro_cofre' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(await documentosDe('estorno_venda', v.vendas.id)).toEqual([quitado(dinheiro, cofre, '10.00')]);
  });

  it('o retroativo de um cancelamento do ERP com o cofre inativo abre o FINANCEIRO_PENDENTE (sem o 422) e lança depois', async () => {
    const id = await finalizarNoErp({
      itens: itens('1'),
      pagamentos: [{ formaPagamentoId: dinheiro, valor: '10.00' }],
    });
    // Cancelada com a integração desligada (só registrado na auditoria): o retroativo lança depois.
    await integracao(false);
    try {
      const r = await cancelarNoErp(id, { formaDevolucao: 'dinheiro_cofre' });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
    } finally {
      await integracao(true);
    }
    expect(await documentosDe('estorno_venda', id)).toEqual([]);
    const inativa = await idDe(
      `insert into contas_correntes (descricao, tipo, loja_id, data_saldo, ativa)
         values ('Cofre desativado (retroativo)', 'caixa', $1, '2020-01-01', false) returning id`,
      [loja],
    );
    const retroativo = () =>
      naEmpresa((tx) =>
        aplicarEstornoDaVenda(tx, id, { canal: 'retroativo', origem: { origem: 'sistema' } }),
      );
    await destinoDaSangria(inativa);
    try {
      expect((await retroativo()).situacao).toBe('pendente');
      expect(await alertaAberto(`financeiro_pendente_estorno:${id}`)).toBe(true);
    } finally {
      await destinoDaSangria(cofre);
    }
    expect((await retroativo()).situacao).toBe('gerado');
    expect(await documentosDe('estorno_venda', id)).toEqual([quitado(dinheiro, cofre, '10.00')]);
    expect(await alertaAberto(`financeiro_pendente_estorno:${id}`)).toBe(false);
  });

  it('o estorno_pix usa a conta do PIX que vale na loja da venda, não a de uma forma PIX só de outra loja', async () => {
    const outra = await segundaLoja();
    const daEmpresa = await idDe(
      `insert into contas_correntes (descricao, tipo, banco_codigo, data_saldo)
         values ('Banco do PIX só da Loja 2', 'conta_corrente', '001', '2020-01-01') returning id`,
    );
    // O id menor vem antes no desempate: sem o filtro das lojas da forma, esta seria a escolhida.
    const pix2 = '00000000-0000-4000-8000-000000000001';
    await consultar(
      emp.nomeBanco,
      `insert into formas_pagamento (id, descricao, tipo_forma, meio_pagamento_fiscal, conta_corrente_id, plano_contas_id)
         values ($1, 'PIX Loja 2', 'pix', '17', $2, $3)`,
      [pix2, daEmpresa, planoVendas],
    );
    await consultar(
      emp.nomeBanco,
      'insert into formas_pagamento_lojas (forma_pagamento_id, loja_id) values ($1, $2)',
      [pix2, outra],
    );
    const id = await finalizarNoErp({
      itens: itens('1'),
      pagamentos: [{ formaPagamentoId: dinheiro, valor: '10.00' }],
    });
    const r = await cancelarNoErp(id, { formaDevolucao: 'estorno_pix' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(await documentosDe('estorno_venda', id)).toEqual([quitado(dinheiro, banco, '10.00')]);
  });

  it('a conta escolhida no modal para o dinheiro do cofre (e a recusa da conta de outra loja)', async () => {
    const deOutraLoja = await idDe(
      `insert into contas_correntes (descricao, tipo, loja_id, data_saldo)
         values ('Cofre da Loja 2', 'caixa', $1, '2020-01-01') returning id`,
      [await segundaLoja()],
    );
    const id = await finalizarNoErp({
      itens: itens('1'),
      pagamentos: [{ formaPagamentoId: dinheiro, valor: '10.00' }],
    });
    const p = await amb.http().get(`/api/vendas/${id}/cancelamento`).set(bearer());
    expect(p.body).toMatchObject({
      contaDevolucaoPadraoId: cofre,
      contasDevolucao: expect.arrayContaining([
        expect.objectContaining({ id: cofre }),
        expect.objectContaining({ id: banco }),
      ]),
    });
    expect((p.body.contasDevolucao as Array<{ id: string }>).map((c) => c.id)).not.toContain(deOutraLoja);
    const recusa = await cancelarNoErp(id, {
      formaDevolucao: 'dinheiro_cofre',
      contaCorrenteDevolucaoId: deOutraLoja,
    });
    expect(recusa.status, JSON.stringify(recusa.body)).toBe(422);
    expect(recusa.body.detalhes).toMatchObject({ codigo: 'CONTA_CORRENTE_OUTRA_LOJA' });
    const r = await cancelarNoErp(id, { formaDevolucao: 'dinheiro_cofre', contaCorrenteDevolucaoId: banco });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(await documentosDe('estorno_venda', id)).toEqual([quitado(dinheiro, banco, '10.00')]);
    // O detalhe da venda lista o documento do estorno junto das contas dela.
    const d = await amb.http().get(`/api/vendas/${id}`).set(bearer());
    expect(d.status).toBe(200);
    expect((d.body as { contas: Array<{ tipo: string; valorTotal: string }> }).contas).toEqual(
      expect.arrayContaining([expect.objectContaining({ tipo: 'pagar', valorTotal: '10.00' })]),
    );
  });

  it('a devolução do ERP em dinheiro sai da conta escolhida no modal', async () => {
    const id = await finalizarNoErp({
      itens: itens('2'),
      pagamentos: [{ formaPagamentoId: dinheiro, valor: '20.00' }],
    });
    const bancoAntes = await saldoDe(banco);
    const t = uuidv7();
    const d = await devolver(id, {
      id: t,
      contaCorrenteDevolucaoId: banco,
      itens: [{ itemVendaId: await itemDaVenda(id), quantidade: '1' }],
    });
    expect(d.status, JSON.stringify(d.body)).toBe(200);
    expect(await movimentosDe(t)).toEqual([
      { conta_corrente_id: banco, natureza: 'saida', valor: '10.00', origem: 'devolucao' },
    ]);
    expect(await saldoDe(banco)).toBe(bancoAntes - 10);
    expect(await auditoriaDaDevolucao(t)).toMatchObject({
      financeiro: { conta_corrente_devolucao_id: banco },
    });
  });

  it('a devolução a prazo: desconto na parcela; o que não coube fica registrado; a parcela abatida e paga dá 409', async () => {
    const id = await finalizarNoErp({
      clienteId: cliente,
      itens: itens('4'),
      pagamentos: [
        { formaPagamentoId: dinheiro, valor: '20.00' },
        { formaPagamentoId: caderneta, valor: '20.00', parcelas: 3 },
      ],
    });
    const aPrazo = async () =>
      (await parcelasDaVenda(id))
        .filter((x) => x.forma_pagamento_id === caderneta)
        .map((x) => [x.situacao, x.desconto]);
    const parcelas = (await parcelasDaVenda(id)).filter((x) => x.forma_pagamento_id === caderneta);
    const [v1, v2, v3] = parcelas.map((x) => Number(x.valor));
    const conta = parcelas[0]!.conta_id;
    const reais = (n: number) => n.toFixed(2);
    const item = await itemDaVenda(id);

    // R$ 10,00: a última parcela cancelada e o resto como desconto na do meio.
    const t1 = uuidv7();
    const d1 = await devolver(id, {
      id: t1,
      resolucao: null,
      itens: [{ itemVendaId: item, quantidade: '1' }],
    });
    expect(d1.status, JSON.stringify(d1.body)).toBe(200);
    expect(await aPrazo()).toEqual([
      ['em_aberto', '0.00'],
      ['em_aberto', reais(10 - v3!)],
      ['cancelada', '0.00'],
    ]);
    const c1 = await cancelarDevolucao(id, t1);
    expect(c1.status, JSON.stringify(c1.body)).toBe(200);
    expect(await aPrazo()).toEqual([
      ['em_aberto', '0.00'],
      ['em_aberto', '0.00'],
      ['em_aberto', '0.00'],
    ]);

    // A primeira recebida; R$ 20,00 só acham as duas últimas em aberto: o resto fica na auditoria.
    await baixarManual(conta, 1, reais(v1!));
    const t2 = uuidv7();
    const d2 = await devolver(id, {
      id: t2,
      resolucao: null,
      itens: [{ itemVendaId: item, quantidade: '2' }],
    });
    expect(d2.status, JSON.stringify(d2.body)).toBe(200);
    expect(await auditoriaDaDevolucao(t2)).toMatchObject({
      financeiro: { a_prazo_nao_abatido: reais(20 - v2! - v3!) },
    });
    expect((await aPrazo()).map(([sit]) => sit)).toEqual(['quitada', 'cancelada', 'cancelada']);
    const c2 = await cancelarDevolucao(id, t2);
    expect(c2.status, JSON.stringify(c2.body)).toBe(200);

    // O desconto na parcela do meio, que depois é paga: o cancelamento da devolução não a desfaz sozinho (409).
    const t3 = uuidv7();
    const d3 = await devolver(id, {
      id: t3,
      resolucao: null,
      itens: [{ itemVendaId: item, quantidade: '1' }],
    });
    expect(d3.status, JSON.stringify(d3.body)).toBe(200);
    await baixarManual(conta, 2, reais(v2! - (10 - v3!)));
    const c3 = await cancelarDevolucao(id, t3);
    expect(c3.status, JSON.stringify(c3.body)).toBe(409);
    expect(c3.body.detalhes).toMatchObject({ codigo: 'a_prazo_alterado' });
  });

  it('o extrato liga a sangria às duas contas, e a baixa da conta da sessão à sessão', async () => {
    const p = await novoPonto();
    const a = abertura(p, '0.00');
    const s = idSessao(a);
    await pushOk(p, [
      evento(p, 'caixa.aberto', a),
      evento(p, 'venda.finalizada', venda(p, s, [emDinheiro('30.00')])),
      evento(p, 'caixa.fechado', fechamento(p, s, { sangria: '30.00' })),
    ]);
    const daSessao = (e: ExtratoContaCorrente) =>
      e.linhas.filter((l) => l.sessaoCaixaId === s).map((l) => [l.origem, l.valor, l.contaParId]);
    expect(daSessao(await extratoBate(caixaLoja))).toEqual(
      expect.arrayContaining([
        ['baixa', '30.00', null],
        ['sangria', '-30.00', cofre],
      ]),
    );
    expect(daSessao(await extratoBate(cofre))).toEqual([['sangria', '30.00', caixaLoja]]);
  });

  it('o vale.utilizado antes do vale.emitido: a saída da "Caixa – loja" sai uma vez só', async () => {
    const p = await novoPonto();
    const a = abertura(p, '0.00');
    const s = idSessao(a);
    const valeId = uuidv7();
    const movimentoVale = uuidv7();
    const mov = (tipo: string, valor: string, ocorrido: string, id = uuidv7()) => ({
      id,
      vale_id: valeId,
      tipo,
      valor,
      venda_id: null,
      pagamento_venda_id: null,
      troca_id: null,
      terminal_id: p.terminal,
      usuario_id: operador,
      ocorrido_em: ocorrido,
    });
    const resgate = {
      movimentos_vale: [mov('utilizacao', '-15.00', horasAtras(0.25), movimentoVale)],
      movimentos_caixa: [
        {
          id: uuidv7(),
          sessao_caixa_id: s,
          ...linhaDoPonto(p),
          tipo: 'devolucao_troca',
          forma_pagamento_id: null,
          valor: '15.00',
          operador_id: operador,
          quem_retira_usuario_id: null,
          quem_retira_nome: null,
          observacao: 'Resgate do vale',
          inf_adicionais: null,
          ocorrido_em: horasAtras(0.25),
          autorizado_por_id: operador,
          troca_id: null,
        },
      ],
      saldo_local_antes: '15.00',
    };
    const emitido = {
      vales: [valeDoCaixa(p, valeId, '15.00', { tipo: 'manual', id: null })],
      movimentos_vale: [mov('emissao', '15.00', horasAtras(0.5))],
    };
    const caixaAntes = await saldoDe(caixaLoja);
    await pushOk(p, [evento(p, 'caixa.aberto', a), evento(p, 'vale.utilizado', resgate)]);
    const depoisDoResgate = await movimentosDe(movimentoVale);
    await pushOk(p, [evento(p, 'vale.emitido', emitido)]);
    const movimentos = await movimentosDe(movimentoVale);
    expect(movimentos).toEqual([
      { conta_corrente_id: caixaLoja, natureza: 'saida', valor: '15.00', origem: 'devolucao' },
    ]);
    expect(depoisDoResgate.length).toBeLessThanOrEqual(1);
    expect(await saldoDe(caixaLoja)).toBe(caixaAntes - 15);
    await extratoBate(caixaLoja);
  });
});
