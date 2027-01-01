/**
 * Carga do reprocessamento retroativo do financeiro, modo gerar (Fase 4, F4-B19; ERP 14.10; README da API › decisão
 * 327). Fora do CI e do `verificar-local.sh`: `pnpm --filter api carga:reprocessar-financeiro`. Num ambiente
 * descartável (`criarAmbiente`, no PostgreSQL de `DATABASE_URL`), a massa do F3-B66 (`--vendas` vendas da v3, padrão
 * 8.000, de 5 itens, pelo push real com a integração desligada) em sessões fechadas de `--por-sessao` vendas (padrão
 * 200), cada uma com a sangria de fechamento; 1 em 4 paga no débito (o documento por venda, a receber da adquirente),
 * o resto em dinheiro (consolidado na sessão). Liga a integração e roda o `reprocessarFinanceiro` pelo executor do
 * comando (`db:reprocessar-financeiro`, um lote por transação com a 7300001) enquanto outro caixa vende online (1 venda
 * a cada `--intervalo-ms`, com o financeiro dela gravado no push). Depois roda de novo (nada a gerar).
 *
 * Mede: o tempo total das duas execuções, a 7300001 presa por lote (o `MedidorTravaVersao` do retroativo) e o tempo da
 * venda online durante a primeira. Confere (e reprova, saindo com 1): nenhum erro nem pendente, um documento da
 * adquirente por venda no débito (as do retroativo e as online), uma conta por sessão, a segunda execução sem gerar
 * nada e com o mesmo retrato do financeiro. Apaga os bancos no fim.
 *
 * Opções: `--vendas=8000`, `--por-sessao=200`, `--lote=100` (o padrão do retroativo), `--intervalo-ms=500`, `--saida=resultado.json`.
 */
import { writeFileSync } from 'node:fs';
import { respostaPushSchema, type ResultadoRetroativoFinanceiro } from '@genesis/shared';
import { drizzle, type NodePgClient } from 'drizzle-orm/node-postgres';
import { uuidv7 } from 'uuidv7';
import {
  DOCUMENTOS_POR_LOTE_RETROATIVO,
  executorLoteDoCliente,
  reprocessarFinanceiro,
} from '../../src/financeiro/integracao/retroativo.js';
import type { DbEmpresa } from '../../src/tenancy/tenancy.js';
import {
  conectar,
  consultar,
  criarAmbiente,
  criarLoja,
  type Ambiente,
  type EmpresaTeste,
} from '../integracao/ambiente.js';
import {
  ativarTerminal,
  cabecalhos,
  evento,
  lerArgumentos,
  resumoTempos,
  type EventoCarga,
  type TerminalCarga,
} from './terminal-carga.js';

const arg = lerArgumentos();
const VENDAS = arg.numero('vendas', 8000);
const POR_SESSAO = arg.numero('por-sessao', 200);
const LOTE = arg.numero('lote', DOCUMENTOS_POR_LOTE_RETROATIVO);
const INTERVALO_MS = arg.numero('intervalo-ms', 500);
const SAIDA = arg.texto('saida');
const EVENTOS_POR_LOTE = 50;
const ITENS_POR_VENDA = 5;

type Payload = Record<string, unknown>;
type Resultado = { status: string; erro?: { codigo: string } };

interface Cadastros {
  operador: string;
  dinheiro: string;
  debito: string;
  produtos: string[];
}

interface Caixa extends TerminalCarga {
  sessao: string;
  venda: number;
}

const d2 = (n: number) => n.toFixed(2);
const linhaDoCaixa = (cx: Caixa) => ({
  loja_id: cx.loja,
  caixa_id: cx.caixa,
  numero_caixa: cx.numero,
  terminal_id: cx.terminal,
});

/** A venda da v3 de `ITENS_POR_VENDA` itens de R$ 5,00, em dinheiro ou no débito. */
function venda(cx: Caixa, k: Cadastros, n: number, quando: string, noDebito: boolean) {
  const id = uuidv7();
  const numero = ++cx.venda;
  const itens = Array.from({ length: ITENS_POR_VENDA }, (_, s) => ({
    id: uuidv7(),
    venda_id: id,
    sequencia: s + 1,
    produto_id: k.produtos[(n * 7 + s) % k.produtos.length]!,
    descricao: `PRODUTO DA CARGA ${s + 1}`,
    unidade: 'UN',
    quantidade: '1.000',
    preco_tabela: '5.0000',
    preco_unitario: '5.0000',
    valor_bruto: '5.00',
    valor_liquido: '5.00',
    incluido_em: quando,
    componentes_estoque: [],
  }));
  const total = d2(ITENS_POR_VENDA * 5);
  return {
    vendas: {
      id,
      numero,
      numero_exibicao: `L0${cx.lojaCodigo}-C${String(cx.numero).padStart(2, '0')}-${String(numero).padStart(6, '0')}`,
      ...linhaDoCaixa(cx),
      sessao_caixa_id: cx.sessao,
      tipo: 'pdv',
      status: 'finalizada',
      dia_operacional: quando.slice(0, 10),
      operador_id: k.operador,
      cliente_id: null,
      subtotal_bruto: total,
      total,
      iniciada_em: quando,
      finalizada_em: quando,
    },
    itens_venda: itens,
    itens_venda_complementos: [],
    pagamentos_venda: [
      {
        id: uuidv7(),
        venda_id: id,
        sequencia: 1,
        forma_pagamento_id: noDebito ? k.debito : k.dinheiro,
        descricao_forma: noDebito ? 'Cartão de Débito' : 'Dinheiro',
        meio_pagamento_fiscal: noDebito ? '04' : '01',
        tipo_forma: noDebito ? 'cartao_debito' : 'dinheiro',
        valor: total,
        lanca_quitada: !noDebito,
        ...(noDebito ? { nsu: String(100000 + n), bandeira_nome: 'VISA' } : {}),
      },
    ],
    vasilhames: [],
  };
}

const abertura = (cx: Caixa, k: Cadastros, quando: string): Payload => ({
  sessoes_caixa: {
    id: cx.sessao,
    ...linhaDoCaixa(cx),
    operador_id: k.operador,
    status: 'aberta',
    dia_operacional: quando.slice(0, 10),
    aberta_em: quando,
    fundo_troco: '0.00',
  },
  movimentos_caixa: [],
});

/** O fechamento que zera o caixa, com a sangria de fechamento do dinheiro do turno. */
function fechamento(cx: Caixa, k: Cadastros, dinheiro: number, vendas: number, fim: string): Payload {
  const id = uuidv7();
  return {
    sessoes_caixa: { id: cx.sessao, status: 'fechada', fechada_em: fim },
    fechamentos_caixa: {
      id,
      sessao_caixa_id: cx.sessao,
      ...linhaDoCaixa(cx),
      tipo: 'fechamento',
      zera_caixa: true,
      usuario_anterior_id: k.operador,
      usuario_subsequente_id: null,
      valor_caixa: '0.00',
      total_calculado: d2(dinheiro),
      total_digitado: d2(dinheiro),
      justificativa: null,
      recontagem: false,
      fechamento_cego: true,
      ocorrido_em: fim,
      dia_operacional: fim.slice(0, 10),
      resumo: { qtd_vendas: vendas, total_vendas: d2(dinheiro), ultima_sequencia_evento: cx.seq + 1 },
    },
    fechamentos_caixa_formas: [
      {
        id: uuidv7(),
        fechamento_id: id,
        forma_pagamento_id: k.dinheiro,
        descricao_forma: 'Dinheiro',
        tipo_forma: 'dinheiro',
        valor_calculado: d2(dinheiro),
        valor_digitado: d2(dinheiro),
        quantidade_pagamentos: vendas,
        preenchido_automatico: false,
        valor_primeira_contagem: null,
      },
    ],
    movimentos_caixa: [
      {
        id: uuidv7(),
        sessao_caixa_id: cx.sessao,
        ...linhaDoCaixa(cx),
        tipo: 'sangria_fechamento',
        forma_pagamento_id: null,
        valor: d2(dinheiro),
        operador_id: k.operador,
        quem_retira_usuario_id: null,
        quem_retira_nome: 'GERENTE',
        observacao: null,
        inf_adicionais: null,
        ocorrido_em: fim,
        autorizado_por_id: null,
        troca_id: null,
        cancelado: false,
      },
    ],
  };
}

/** O passado do caixa: sessões fechadas de `POR_SESSAO` vendas espalhadas pelos dias antes de hoje. */
function passado(cx: Caixa, k: Cadastros): { lotes: EventoCarga[][]; debito: number; sessoes: number } {
  const eventos: EventoCarga[] = [];
  const sessoes = Math.ceil(VENDAS / POR_SESSAO);
  let debito = 0;
  let n = 0;
  for (let s = 0; s < sessoes; s++) {
    const inicio = Date.now() - (sessoes - s + 1) * 86_400_000;
    const hora = (f: number) => new Date(inicio + f * 8 * 3_600_000).toISOString();
    cx.sessao = uuidv7();
    eventos.push(evento(cx, k.operador, 'caixa.aberto', abertura(cx, k, hora(0)), hora(0)));
    const nessa = Math.min(POR_SESSAO, VENDAS - n);
    let dinheiro = 0;
    for (let i = 0; i < nessa; i++, n++) {
      const noDebito = n % 4 === 3;
      if (noDebito) debito++;
      else dinheiro += ITENS_POR_VENDA * 5;
      const q = hora((i + 1) / (nessa + 2));
      eventos.push(evento(cx, k.operador, 'venda.finalizada', venda(cx, k, n, q, noDebito), q, 3));
    }
    eventos.push(
      evento(cx, k.operador, 'caixa.fechado', fechamento(cx, k, dinheiro, nessa, hora(1)), hora(1)),
    );
  }
  const lotes: EventoCarga[][] = [];
  for (let i = 0; i < eventos.length; i += EVENTOS_POR_LOTE)
    lotes.push(eventos.slice(i, i + EVENTOS_POR_LOTE));
  return { lotes, debito, sessoes };
}

async function enviar(amb: Ambiente, cx: Caixa, eventos: EventoCarga[]): Promise<Resultado[]> {
  const r = await amb
    .http()
    .post('/sync/push')
    .set(cabecalhos(cx.token))
    .send({ lote_id: uuidv7(), terminal_id: cx.terminal, enviado_em: new Date().toISOString(), eventos });
  if (r.status !== 200) throw new Error(`push: ${r.status} ${JSON.stringify(r.body).slice(0, 500)}`);
  respostaPushSchema.parse(r.body);
  const res = r.body.resultados as Resultado[];
  const ruins = res.filter((x) => x.status !== 'aplicado');
  if (ruins.length) throw new Error(`push não aplicado: ${JSON.stringify(ruins.slice(0, 3))}`);
  return res;
}

async function cadastrar(
  amb: Ambiente,
  emp: EmpresaTeste,
  tokenAdmin: string,
  loja: string,
): Promise<Cadastros> {
  const bearer = { Authorization: `Bearer ${tokenAdmin}` };
  const um = async (texto: string, params: unknown[] = []) =>
    ((await consultar<{ id: string }>(emp.nomeBanco, texto, params))[0] as { id: string }).id;
  const operador = await um("select id from usuarios where login = 'admin'");
  const dinheiro = await um(
    "select id from formas_pagamento where descricao = 'Dinheiro' and excluido_em is null",
  );
  const debito = await um(
    "select id from formas_pagamento where descricao = 'Cartão de Débito' and excluido_em is null",
  );
  const plano = await um("select id from planos_contas where chave_sistema = 'vendas_pdv'");
  const adquirente = await um(
    `insert into contas_correntes (descricao, tipo, banco_codigo, data_saldo)
       values ('Adquirente da carga', 'adquirente', '001', '2020-01-01') returning id`,
  );
  const cofre = await um(
    `insert into contas_correntes (descricao, tipo, loja_id, data_saldo)
       values ('Cofre da carga', 'caixa', $1, '2020-01-01') returning id`,
    [loja],
  );
  await consultar(
    emp.nomeBanco,
    `insert into contas_correntes (descricao, tipo, loja_id, data_saldo, chave_sistema)
       values ('Caixa – Loja 1', 'caixa', $1::uuid, '2020-01-01', 'caixa_loja:' || $1::text)`,
    [loja],
  );
  await consultar(
    emp.nomeBanco,
    'update formas_pagamento set plano_contas_id = $1 where id = any($2::uuid[])',
    [plano, [dinheiro, debito]],
  );
  await consultar(emp.nomeBanco, 'update formas_pagamento set conta_corrente_id = $1 where id = $2', [
    adquirente,
    debito,
  ]);
  await consultar(
    emp.nomeBanco,
    "insert into configuracoes (escopo, loja_id, chave, valor) values ('loja', $1, 'financeiro.conta_destino_sangria', to_jsonb($2::text))",
    [loja, cofre],
  );
  const unidades = (await amb.http().get('/api/referencias/unidades').set(bearer)).body as Array<{
    id: string;
    sigla: string;
  }>;
  const un = unidades.find((u) => u.sigla === 'UN')!.id;
  const produtos: string[] = [];
  for (let i = 0; i < 40; i++) {
    const r = await amb
      .http()
      .post('/api/produtos')
      .set(bearer)
      .send({ unidadeId: un, precoVenda: '5', precoCusto: '2', nome: `PRODUTO DA CARGA ${i + 1}` });
    if (r.status !== 201) throw new Error(`produto: ${r.status} ${JSON.stringify(r.body)}`);
    produtos.push(r.body.id as string);
  }
  return { operador, dinheiro, debito, produtos };
}

/** O retrato do financeiro: a segunda execução tem de deixá-lo igual. */
async function retrato(emp: EmpresaTeste) {
  const [r] = await consultar<Record<string, string>>(
    emp.nomeBanco,
    `select (select count(*) from contas_financeiras)::text as contas,
            (select count(*) from parcelas_financeiras)::text as parcelas,
            (select count(*) from baixas_financeiras)::text as baixas,
            (select count(*) from movimentos_conta_corrente)::text as movimentos,
            (select coalesce(sum(saldo_atual), 0) from contas_correntes)::text as saldos`,
  );
  return r!;
}

async function gerar(emp: EmpresaTeste, marcas: number[]): Promise<ResultadoRetroativoFinanceiro> {
  const c = await conectar(emp.nomeBanco);
  try {
    const db = drizzle(c as unknown as NodePgClient) as unknown as DbEmpresa;
    return await reprocessarFinanceiro({
      origem: { origem: 'sistema', usuarioId: null, usuarioNome: 'carga:reprocessar-financeiro' },
      executarLote: executorLoteDoCliente(c),
      ler: (fn) => fn(db),
      tamanhoLote: LOTE,
      progresso: async (pct) => {
        if (marcas.length === 0 || pct >= marcas[marcas.length - 1]! + 10) {
          marcas.push(pct);
          console.info(`retroativo: ${pct}%`);
        }
      },
    });
  } finally {
    await c.end();
  }
}

async function principal(): Promise<void> {
  const amb = await criarAmbiente();
  const resultado: Record<string, unknown> = {
    carga: 'F4-B19 reprocessamento retroativo do financeiro (gerar)',
    quando: new Date().toISOString(),
    vendas: VENDAS,
    porSessao: POR_SESSAO,
    lote: LOTE,
    intervaloMs: INTERVALO_MS,
  };
  try {
    const emp = await amb.criarEmpresa();
    await consultar(amb.bancoControle, 'update empresas set limite_terminais = 60 where codigo = $1', [
      emp.codigo,
    ]);
    const lojaId = await criarLoja(emp.nomeBanco, 1, 'Loja 1 - Centro');
    const tokenAdmin = await amb.entrar(emp.codigo, 'admin', emp.senha);
    const k = await cadastrar(amb, emp, tokenAdmin, lojaId);
    const [velho, novo] = [
      { ...(await ativarTerminal(amb, emp, tokenAdmin, { id: lojaId, codigo: 1 }, 1)), sessao: '', venda: 0 },
      {
        ...(await ativarTerminal(amb, emp, tokenAdmin, { id: lojaId, codigo: 1 }, 2)),
        sessao: uuidv7(),
        venda: 0,
      },
    ] as [Caixa, Caixa];
    await consultar(emp.nomeBanco, `update terminais set ativado_em = now() - interval '90 days'`);

    // O passado, com a integração desligada (o padrão).
    const massa = passado(velho, k);
    const t0 = performance.now();
    for (const lote of massa.lotes) await enviar(amb, velho, lote);
    resultado.massaMs = Math.round(performance.now() - t0);
    console.info(`massa: ${massa.lotes.length} lotes em ${resultado.massaMs} ms`);

    const liga = await amb
      .http()
      .put('/api/configuracoes')
      .set({ Authorization: `Bearer ${tokenAdmin}` })
      .send({ lojaId: null, valores: { 'financeiro.integracao_ligada': true } });
    if (liga.status !== 200) throw new Error(`ligar: ${liga.status} ${JSON.stringify(liga.body)}`);
    const agora = new Date().toISOString();
    await enviar(amb, novo, [evento(novo, k.operador, 'caixa.aberto', abertura(novo, k, agora), agora)]);

    // A primeira execução, com o caixa novo vendendo online ao mesmo tempo.
    const online: number[] = [];
    let onlineDebito = 0;
    let rodando = true;
    const vendedor = (async () => {
      let n = 0;
      while (rodando) {
        const q = new Date().toISOString();
        const noDebito = n % 2 === 0;
        const v = venda(novo, k, VENDAS + n++, q, noDebito);
        const inicio = performance.now();
        await enviar(amb, novo, [evento(novo, k.operador, 'venda.finalizada', v, q, 3)]);
        online.push(performance.now() - inicio);
        if (noDebito) onlineDebito++;
        await new Promise((r) => setTimeout(r, INTERVALO_MS));
      }
    })();
    const t1 = performance.now();
    const primeiro = await gerar(emp, []);
    const primeiraMs = performance.now() - t1;
    rodando = false;
    await vendedor;

    const antes = await retrato(emp);
    const t2 = performance.now();
    const segundo = await gerar(emp, []);
    const segundaMs = performance.now() - t2;
    const depois = await retrato(emp);

    const [contagem] = await consultar<{ debito: string; sessoes: string }>(
      emp.nomeBanco,
      `select (select count(*) from contas_financeiras c join parcelas_financeiras p on p.conta_id = c.id
                where c.origem = 'venda' and c.excluido_em is null)::text as debito,
              (select count(*) from contas_financeiras where origem = 'sessao_caixa' and excluido_em is null)::text
                as sessoes`,
    );
    const gerados = (r: ResultadoRetroativoFinanceiro) =>
      Object.values(r.fases).reduce((s, f) => s + f.gerados, 0);
    const pendentes = (r: ResultadoRetroativoFinanceiro) =>
      Object.values(r.fases).reduce((s, f) => s + f.pendentes + f.erros, 0);
    Object.assign(resultado, {
      eventosMassa: massa.lotes.reduce((s, l) => s + l.length, 0),
      sessoes: massa.sessoes,
      vendasDebito: massa.debito,
      primeira: {
        ms: Math.round(primeiraMs),
        duracaoMs: primeiro.duracaoMs,
        lotes: primeiro.lotes,
        trava: primeiro.trava,
        fases: primeiro.fases,
        erros: primeiro.erros.slice(0, 5),
      },
      segunda: {
        ms: Math.round(segundaMs),
        lotes: segundo.lotes,
        trava: segundo.trava,
        gerados: gerados(segundo),
      },
      vendaOnlineMs: resumoTempos(online),
      vendasOnline: online.length,
      conferencia: { ...contagem, esperadoDebito: massa.debito + onlineDebito },
      retrato: { antes, depois },
    });
    console.info(`resultado: ${JSON.stringify(resultado)}`);
    if (SAIDA) writeFileSync(SAIDA, JSON.stringify(resultado, null, 2));
    const falhas = [
      pendentes(primeiro) ? `${pendentes(primeiro)} pendente(s)/erro(s) na primeira` : null,
      Number(contagem!.debito) !== massa.debito + onlineDebito
        ? `débito ${contagem!.debito} ≠ ${massa.debito + onlineDebito}`
        : null,
      // As sessões do passado e a do caixa online (aberta: sem consolidação ainda).
      Number(contagem!.sessoes) < massa.sessoes ? `sessões ${contagem!.sessoes} < ${massa.sessoes}` : null,
      gerados(segundo) ? `a segunda gerou ${gerados(segundo)}` : null,
      JSON.stringify(antes) !== JSON.stringify(depois) ? 'a segunda mudou o financeiro' : null,
    ].filter((f): f is string => f !== null);
    if (falhas.length) throw new Error(`carga reprovada: ${falhas.join('; ')}`);
  } finally {
    await amb.fechar();
  }
}

principal().then(
  () => process.exit(0),
  (e: unknown) => {
    console.error(e);
    process.exit(1);
  },
);
