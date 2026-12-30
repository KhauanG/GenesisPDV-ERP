/**
 * Carga do push depois de um longo período offline (Fase 3, F3-B66; SYNC 6.13, 8.3, 19.3; README da API › decisão
 * 301). Fora do CI e do `verificar-local.sh`: `pnpm --filter api carga:push-offline`. Num ambiente descartável
 * (`criarAmbiente`, no PostgreSQL de `DATABASE_URL`), o caixa 1 volta depois de dias sem internet com `--eventos`
 * eventos na fila (padrão 8.000, ≈160 lotes de 50, enviados um por vez como o `EnvioPush`) enquanto `--outros`
 * caixas da mesma loja vendem online (1 venda a cada `--intervalo-ms`, cada uma no seu lote) e o ERP cancela as vendas
 * do turno de ontem deles, já fechado (1 a cada `--cancelar-ms`, pela rota de verdade, `POST /api/vendas/:id/cancelar`:
 * o ERP só cancela venda de sessão fechada). Na fila do caixa 1, pelo
 * push real e na v3 da venda: a venda de 5 itens; 1 em 10 com promoção (o `promocao_id` de uma promoção cadastrada e o
 * `desconto_promocao`); 1 em 25 com comodato (D84 = B: 2 cascos emprestados a um cliente); 1 em 50 com a troca de um
 * item de uma venda anterior por vale-troca (`troca.registrada`) e, 10 eventos depois, a venda paga com esse vale.
 *
 * Mede: o tempo total da fila do caixa 1 (o "Pronto" do bloco: **menos de 5 min**), o tempo de cada lote, o tempo da
 * venda dos caixas online durante a fila, a 7300001 presa por evento (o `MedidorTravaVersao` do push, de todos os
 * caixas), a **espera** pela 7300001 em cada evento do push (o tempo do `fn_trava_versao()`, o
 * `PushSync.medidorEsperaTrava`, com a ida e volta ao banco) e, à parte, a amostra a cada 50 ms do `pg_stat_activity`
 * (quem espera o `advisory` e desde quando: pega também o cancelamento pelo ERP, mas só vê parte das esperas mais curtas
 * que o intervalo e cada uma no instante da amostra, antes de ela acabar), o tempo e as recusas (`SISTEMA_OCUPADO`) do
 * cancelamento pelo ERP. Confere (e reprova, saindo com 1, em qualquer diferença): tudo `aplicado`, uma venda por
 * evento, as trocas, os vales zerados pelas vendas pagas com eles, o comodato do cliente, os itens com a promoção, um
 * cancelamento por venda cancelada e nenhuma recusa do ERP, o `db:recalcular-saldos` idêntico (`verificarSaldos`) e a
 * fila abaixo de 5 min.
 *
 * Com `--com-candidatos`, cria antes os índices compostos candidatos do pull (`candidatos-pull.ts`): o custo deles na
 * gravação (D265). Apaga os bancos no fim. No limite da produção, rode no container de
 * `infra/homologacao/carga-no-limite.sh`.
 *
 * Opções: `--eventos=8000`, `--outros=2`, `--intervalo-ms=500`, `--cancelar-ms=3000`, `--com-candidatos`,
 * `--saida=resultado.json`.
 */
import { writeFileSync } from 'node:fs';
import { montarCodigoVale, respostaPushSchema } from '@genesis/shared';
import type pg from 'pg';
import { uuidv7 } from 'uuidv7';
import { garantirIndices } from '../../src/database/migracoes/indices-concorrentes.js';
import { verificarSaldos } from '../../src/estoques/recalcular.js';
import {
  conectar,
  consultar,
  criarAmbiente,
  criarLoja,
  type Ambiente,
  type EmpresaTeste,
} from '../integracao/ambiente.js';
import { CANDIDATOS } from './candidatos-pull.js';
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
const EVENTOS = arg.numero('eventos', 8000);
const OUTROS = arg.numero('outros', 2);
const INTERVALO_MS = arg.numero('intervalo-ms', 500);
const CANCELAR_MS = arg.numero('cancelar-ms', 3000);
const COM_CANDIDATOS = arg.tem('com-candidatos');
const SAIDA = arg.texto('saida');
const EVENTOS_POR_LOTE = 50;
/** As vendas do turno de ontem de cada caixa online (o ERP cancela delas, 1 a cada `--cancelar-ms`). */
const VENDAS_TURNO_FECHADO = 120;
const ITENS_POR_VENDA = 5;
/** O "Pronto" do bloco (plano da Fase 3 › F3-B66): 8.000 eventos em menos de 5 min. */
const LIMITE_FILA_MS = 5 * 60_000;
/** Um resumo da conferência no formato aceito (vetor de `vale.codigo.vetores.json`). */
const RESUMO_CONFERENCIA =
  'pbkdf2-sha256$100000$AAECAwQFBgcICQoLDA0ODw$ikJeRxkRQc7UOPfs4DsxnbzhKgJRKFj4QIXFxhkGzJY';

type Payload = Record<string, unknown>;

/** O que a massa cadastra e os caixas usam. */
interface Cadastros {
  operador: string;
  dinheiro: string;
  produtos: string[];
  casco: string;
  cheio: string;
  cliente: string;
  promocao: string;
}

/** Um caixa da carga: o terminal, a sessão aberta e os números da venda e do vale. */
interface Caixa extends TerminalCarga {
  sessao: string;
  venda: number;
  vale: number;
}

const d2 = (n: number) => n.toFixed(2);
const linhaDoCaixa = (cx: Caixa) => ({
  loja_id: cx.loja,
  caixa_id: cx.caixa,
  numero_caixa: cx.numero,
  terminal_id: cx.terminal,
});

interface ItemSpec {
  produto: string;
  quantidade: number;
  preco: number;
  descontoPromocao?: number;
  promocao?: string;
}

/** Uma venda finalizada (o payload da v3), paga em dinheiro ou com o vale dado. */
function venda(
  cx: Caixa,
  k: Cadastros,
  itens: ItemSpec[],
  quando: string,
  opcoes: { valeId?: string; cascos?: Payload[] } = {},
) {
  const id = uuidv7();
  const numero = ++cx.venda;
  const linhas = itens.map((i, n) => {
    const bruto = i.quantidade * i.preco;
    const desconto = i.descontoPromocao ?? 0;
    return {
      id: uuidv7(),
      venda_id: id,
      sequencia: n + 1,
      produto_id: i.produto,
      descricao: `PRODUTO DA CARGA ${n + 1}`,
      unidade: 'UN',
      quantidade: i.quantidade.toFixed(3),
      preco_tabela: i.preco.toFixed(4),
      preco_unitario: i.preco.toFixed(4),
      valor_bruto: d2(bruto),
      desconto_promocao: d2(desconto),
      promocao_id: i.promocao ?? null,
      valor_liquido: d2(bruto - desconto),
      incluido_em: quando,
      componentes_estoque: [],
    };
  });
  const bruto = d2(linhas.reduce((s, l) => s + Number(l.valor_bruto), 0));
  const total = d2(linhas.reduce((s, l) => s + Number(l.valor_liquido), 0));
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
      subtotal_bruto: bruto,
      desconto_itens: d2(Number(bruto) - Number(total)),
      total,
      iniciada_em: quando,
      finalizada_em: quando,
    },
    itens_venda: linhas,
    itens_venda_complementos: [],
    pagamentos_venda: [
      opcoes.valeId
        ? {
            id: uuidv7(),
            venda_id: id,
            sequencia: 1,
            forma_pagamento_id: k.dinheiro,
            descricao_forma: 'Vale',
            meio_pagamento_fiscal: '99',
            tipo_forma: 'vale',
            valor: total,
            lanca_quitada: true,
            vale_id: opcoes.valeId,
          }
        : {
            id: uuidv7(),
            venda_id: id,
            sequencia: 1,
            forma_pagamento_id: k.dinheiro,
            descricao_forma: 'Dinheiro',
            meio_pagamento_fiscal: '01',
            tipo_forma: 'dinheiro',
            valor: total,
            lanca_quitada: true,
          },
    ],
    vasilhames: opcoes.cascos ?? [],
  };
}

type Venda = ReturnType<typeof venda>;

/** `troca.registrada` do 1º item da venda `v` por vale-troca (origem conhecida), com o próximo vale do caixa. */
function troca(cx: Caixa, k: Cadastros, v: Venda, quando: string) {
  const id = uuidv7();
  const valeId = uuidv7();
  const item = v.itens_venda[0]!;
  const valor = d2(Number(item.valor_liquido) / Number(item.quantidade));
  const validade = new Date(Date.parse(quando) + 90 * 86_400_000).toISOString().slice(0, 10);
  return {
    valeId,
    valor,
    payload: {
      trocas: {
        id,
        ...linhaDoCaixa(cx),
        sessao_caixa_id: cx.sessao,
        venda_origem_id: v.vendas.id,
        sem_venda_origem: false,
        cliente_id: null,
        operador_id: k.operador,
        autorizado_por_id: k.operador,
        motivo: 'Embalagem danificada',
        resolucao: 'vale_troca',
        valor_total: valor,
        vale_id: valeId,
        venda_nova_id: null,
        movimento_caixa_id: null,
        documento_fiscal_id: null,
        ocorrida_em: quando,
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
          valor_unitario: Number(valor).toFixed(4),
          valor_total: valor,
          destino: 'estoque',
          motivo: null,
        },
      ],
      vales: [
        {
          id: valeId,
          codigo: montarCodigoVale(cx.lojaCodigo, cx.numero, ++cx.vale),
          tipo: 'vale_troca',
          pessoa_id: null,
          loja_emissao_id: cx.loja,
          terminal_emissao_id: cx.terminal,
          valor_original: valor,
          saldo: valor,
          validade,
          status: 'ativo',
          origem_tipo: 'troca',
          origem_id: id,
          conferencia_hash: RESUMO_CONFERENCIA,
          emitido_em: quando,
          emitido_por_id: k.operador,
        },
      ],
      movimentos_vale: [
        {
          id: uuidv7(),
          vale_id: valeId,
          tipo: 'emissao',
          valor,
          venda_id: null,
          pagamento_venda_id: null,
          troca_id: id,
          terminal_id: cx.terminal,
          usuario_id: k.operador,
          ocorrido_em: quando,
        },
      ],
      movimentos_caixa: [],
    },
  };
}

function abertura(cx: Caixa, k: Cadastros, quando: string): Payload {
  return {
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
  };
}

/** Os itens de uma venda comum: `ITENS_POR_VENDA` produtos em rodízio, R$ 5,00 cada. */
const itensComuns = (k: Cadastros, n: number): ItemSpec[] =>
  Array.from({ length: ITENS_POR_VENDA }, (_, s) => ({
    produto: k.produtos[(n * 7 + s) % k.produtos.length]!,
    quantidade: 1 + ((n + s) % 2),
    preco: 5,
  }));

/**
 * O turno de ontem de um caixa online, já fechado (a abertura, `vendas` vendas comuns em dinheiro e o fechamento
 * cego): o ERP só cancela venda de sessão fechada (F3-B11), então são estas que ele cancela durante a carga.
 */
function turnoFechado(cx: Caixa, k: Cadastros, vendas: number): { eventos: EventoCarga[]; vendas: string[] } {
  const inicio = Date.now() - 26 * 3_600_000;
  const hora = (fracao: number) => new Date(inicio + fracao * 8 * 3_600_000).toISOString();
  const eventos: EventoCarga[] = [evento(cx, k.operador, 'caixa.aberto', abertura(cx, k, hora(0)), hora(0))];
  const ids: string[] = [];
  let total = 0;
  for (let n = 0; n < vendas; n++) {
    const q = hora((n + 1) / (vendas + 2));
    const v = venda(cx, k, itensComuns(k, n), q);
    ids.push(v.vendas.id);
    total += Number(v.vendas.total);
    eventos.push(evento(cx, k.operador, 'venda.finalizada', v, q, 3));
  }
  const fim = hora(1);
  const fechamentoId = uuidv7();
  eventos.push(
    evento(
      cx,
      k.operador,
      'caixa.fechado',
      {
        sessoes_caixa: { id: cx.sessao, status: 'fechada', fechada_em: fim },
        fechamentos_caixa: {
          id: fechamentoId,
          sessao_caixa_id: cx.sessao,
          ...linhaDoCaixa(cx),
          tipo: 'fechamento',
          zera_caixa: true,
          usuario_anterior_id: k.operador,
          usuario_subsequente_id: null,
          valor_caixa: '0.00',
          total_calculado: d2(total),
          total_digitado: d2(total),
          justificativa: null,
          recontagem: false,
          fechamento_cego: true,
          ocorrido_em: fim,
          dia_operacional: fim.slice(0, 10),
          resumo: { qtd_vendas: vendas, total_vendas: d2(total), ultima_sequencia_evento: cx.seq + 1 },
        },
        fechamentos_caixa_formas: [
          {
            id: uuidv7(),
            fechamento_id: fechamentoId,
            forma_pagamento_id: k.dinheiro,
            descricao_forma: 'Dinheiro',
            tipo_forma: 'dinheiro',
            valor_calculado: d2(total),
            valor_digitado: d2(total),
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
            valor: d2(total),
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
      },
      fim,
    ),
  );
  return { eventos, vendas: ids };
}

/** Os números da fila montada (para a conferência no fim). */
interface Fila {
  lotes: EventoCarga[][];
  vendas: number;
  promocoes: number;
  comodatos: number;
  trocas: number;
  pagasComVale: number;
}

/** A fila do caixa que passou dias offline: a abertura e as vendas espalhadas pelos dias, já em lotes de 50. */
function filaOffline(cx: Caixa, k: Cadastros): Fila {
  const inicio = Date.now() - 4 * 86_400_000;
  const quando = (i: number) => new Date(inicio + (i / EVENTOS) * 4 * 86_400_000).toISOString();
  const eventos: EventoCarga[] = [
    evento(cx, k.operador, 'caixa.aberto', abertura(cx, k, quando(0)), quando(0)),
  ];
  const fila: Fila = { lotes: [], vendas: 0, promocoes: 0, comodatos: 0, trocas: 0, pagasComVale: 0 };
  const valesAbertos: Array<{ id: string; valor: string; usarEm: number }> = [];
  let ultimaComum: Venda | null = null;
  for (let i = 1; eventos.length < EVENTOS; i++) {
    const q = quando(i);
    const vale = valesAbertos[0];
    if (vale && vale.usarEm <= i) {
      // A venda paga com o vale-troca (o valor exato do saldo: o vale zera).
      valesAbertos.shift();
      const v = venda(
        cx,
        k,
        [{ produto: k.produtos[i % k.produtos.length]!, quantidade: 1, preco: Number(vale.valor) }],
        q,
        {
          valeId: vale.id,
        },
      );
      eventos.push(evento(cx, k.operador, 'venda.finalizada', v, q, 3));
      fila.vendas++;
      fila.pagasComVale++;
    } else if (i % 50 === 0 && ultimaComum) {
      const t = troca(cx, k, ultimaComum, q);
      eventos.push(evento(cx, k.operador, 'troca.registrada', t.payload, q));
      valesAbertos.push({ id: t.valeId, valor: t.valor, usarEm: i + 10 });
      ultimaComum = null;
      fila.trocas++;
    } else if (i % 25 === 5) {
      const v = venda(cx, k, [{ produto: k.cheio, quantidade: 2, preco: 5 }], q, {
        cascos: [
          { produto_vasilhame_id: k.casco, devolvidos: 0, vendidos: 0, emprestados: 2, pessoa_id: k.cliente },
        ],
      });
      eventos.push(evento(cx, k.operador, 'venda.finalizada', v, q, 3));
      fila.vendas++;
      fila.comodatos++;
    } else {
      const itens = itensComuns(k, i);
      const comPromocao = i % 10 === 3;
      if (comPromocao) Object.assign(itens[0]!, { promocao: k.promocao, descontoPromocao: 1 });
      const v = venda(cx, k, itens, q);
      eventos.push(evento(cx, k.operador, 'venda.finalizada', v, q, 3));
      fila.vendas++;
      if (comPromocao) fila.promocoes++;
      else ultimaComum = v;
    }
  }
  for (let i = 0; i < eventos.length; i += EVENTOS_POR_LOTE)
    fila.lotes.push(eventos.slice(i, i + EVENTOS_POR_LOTE));
  return fila;
}

type Resultado = { evento_id: string; status: string; erro?: { codigo: string; mensagem?: string } };

async function enviar(amb: Ambiente, cx: Caixa, eventos: EventoCarga[]): Promise<Resultado[]> {
  const r = await amb
    .http()
    .post('/sync/push')
    .set(cabecalhos(cx.token))
    .send({ lote_id: uuidv7(), terminal_id: cx.terminal, enviado_em: new Date().toISOString(), eventos });
  if (r.status !== 200) throw new Error(`push: ${r.status} ${JSON.stringify(r.body).slice(0, 500)}`);
  respostaPushSchema.parse(r.body);
  return r.body.resultados as Resultado[];
}

/**
 * Amostra a espera pela 7300001 (`advisory`) no `pg_stat_activity`, a cada 50 ms, até `parar()`. É um complemento da
 * medida do push (`medidorEsperaTrava`): vê também quem não é o push (o cancelamento pelo ERP), mas uma espera mais curta
 * que o intervalo só aparece se cair numa amostra, e a duração anotada é a da última amostra que a viu, não a do fim.
 * As ocorrências e o máximo são limites inferiores; o p50 e o p95, enviesados (para cima pela escolha das longas, para
 * baixo pelo corte na amostra).
 */
function amostrarEspera(c: pg.Client) {
  const esperas = new Map<string, number>();
  let maximoEsperando = 0;
  let ativo = true;
  const laco = (async () => {
    while (ativo) {
      const { rows } = await c.query<{ chave: string; ms: number }>(
        `select pid || ':' || query_start as chave, (extract(epoch from clock_timestamp() - query_start) * 1000)::float8 as ms
           from pg_stat_activity
          where datname = current_database() and wait_event_type = 'Lock' and wait_event = 'advisory'`,
      );
      maximoEsperando = Math.max(maximoEsperando, rows.length);
      for (const r of rows) esperas.set(r.chave, Math.max(esperas.get(r.chave) ?? 0, r.ms));
      await new Promise((ok) => setTimeout(ok, 50));
    }
  })();
  return {
    async parar() {
      ativo = false;
      await laco;
      return { ocorrencias: esperas.size, maximoEsperando, esperaMs: resumoTempos([...esperas.values()]) };
    },
  };
}

async function cadastrar(
  amb: Ambiente,
  emp: EmpresaTeste,
  tokenAdmin: string,
  estoque: string,
): Promise<Cadastros> {
  const bearer = { Authorization: `Bearer ${tokenAdmin}` };
  const [{ id: operador }] = (await consultar<{ id: string }>(
    emp.nomeBanco,
    "select id from usuarios where login = 'admin'",
  )) as [{ id: string }];
  const [{ id: dinheiro }] = (await consultar<{ id: string }>(
    emp.nomeBanco,
    "select id from formas_pagamento where tipo_forma = 'dinheiro' and excluido_em is null order by ordem limit 1",
  )) as [{ id: string }];
  const unidades = (await amb.http().get('/api/referencias/unidades').set(bearer)).body as Array<{
    id: string;
    sigla: string;
  }>;
  const un = unidades.find((u) => u.sigla === 'UN')!.id;
  const criar = async (corpo: Payload) => {
    const r = await amb
      .http()
      .post('/api/produtos')
      .set(bearer)
      .send({ unidadeId: un, precoVenda: '5', precoCusto: '2', ...corpo });
    if (r.status !== 201) throw new Error(`produto: ${r.status} ${JSON.stringify(r.body)}`);
    return r.body.id as string;
  };
  const produtos: string[] = [];
  for (let i = 0; i < 40; i++) produtos.push(await criar({ nome: `PRODUTO DA CARGA ${i + 1}` }));
  const casco = await criar({
    nome: 'CASCO 600ML CARGA',
    tipo: 'vasilhame',
    precoVenda: '1,50',
    precoCusto: '1',
  });
  const cheio = await criar({ nome: 'CERV 600ML CARGA', vasilhameProdutoId: casco, vasilhameQuantidade: 1 });
  const [{ id: cliente }] = (await consultar<{ id: string }>(
    emp.nomeBanco,
    "insert into pessoas (nome, tipo) values ('CLIENTE DO COMODATO DA CARGA', 'PF') returning id",
  )) as [{ id: string }];
  const [{ id: promocao }] = (await consultar<{ id: string }>(
    emp.nomeBanco,
    "insert into promocoes (nome, tipo, parametros) values ('PROMO DA CARGA', 'desconto_pct_item', '{}') returning id",
  )) as [{ id: string }];
  // Estoque inicial pelo acerto de Entrada efetivado (o razão começa certo).
  const a = await amb
    .http()
    .post('/api/acertos')
    .set(bearer)
    .send({
      estoqueId: estoque,
      tipoAjuste: 'entrada',
      dataContagem: new Date(Date.now() - 5 * 86_400_000).toISOString(),
      motivo: 'Estoque inicial da carga',
      itens: [...produtos, cheio, casco].map((produtoId) => ({
        produtoId,
        quantidade: '100000',
        custoUnitario: '2',
      })),
    });
  if (a.status !== 201) throw new Error(`acerto: ${a.status} ${JSON.stringify(a.body)}`);
  const atual = await amb.http().get(`/api/acertos/${a.body.id}`).set(bearer);
  const ef = await amb
    .http()
    .post(`/api/acertos/${a.body.id}/efetivar`)
    .set(bearer)
    .send({ versao: atual.body.versao });
  if (ef.status !== 200) throw new Error(`efetivar: ${ef.status} ${JSON.stringify(ef.body)}`);
  return { operador, dinheiro, produtos, casco, cheio, cliente, promocao };
}

async function principal(): Promise<void> {
  const amb = await criarAmbiente();
  const resultado: Record<string, unknown> = {
    carga: 'F3-B66 push depois de um longo período offline',
    quando: new Date().toISOString(),
    eventos: EVENTOS,
    outros: OUTROS,
    intervaloMs: INTERVALO_MS,
    cancelarMs: CANCELAR_MS,
    comCandidatos: COM_CANDIDATOS,
  };
  const amostra = { cliente: null as pg.Client | null };
  try {
    const emp = await amb.criarEmpresa();
    await consultar(amb.bancoControle, 'update empresas set limite_terminais = 60 where codigo = $1', [
      emp.codigo,
    ]);
    const lojaId = await criarLoja(emp.nomeBanco, 1, 'Loja 1 - Centro');
    const [{ estoque_id: estoque }] = (await consultar<{ estoque_id: string }>(
      emp.nomeBanco,
      'select estoque_id from lojas where id = $1',
      [lojaId],
    )) as [{ estoque_id: string }];
    const tokenAdmin = await amb.entrar(emp.codigo, 'admin', emp.senha);
    const k = await cadastrar(amb, emp, tokenAdmin, estoque);
    const c = await conectar(emp.nomeBanco);
    try {
      const { rows: versao } = await c.query<{ v: string }>('show server_version');
      const { rows: memoria } = await c.query<{ sb: string; wm: string }>(
        "select current_setting('shared_buffers') as sb, current_setting('work_mem') as wm",
      );
      resultado.postgres = { versao: versao[0]!.v, ...memoria[0] };
      if (COM_CANDIDATOS) {
        resultado.candidatos = [];
        for (const { tabela, indice } of CANDIDATOS)
          (resultado.candidatos as unknown[]).push(...(await garantirIndices(c, tabela, [indice])));
      }
    } finally {
      await c.end();
    }

    // Os caixas: o 1 com a fila offline; os outros abrem a sessão agora e vendem online.
    const caixas: Caixa[] = [];
    for (let n = 1; n <= 1 + OUTROS; n++) {
      const t = await ativarTerminal(amb, emp, tokenAdmin, { id: lojaId, codigo: 1 }, n);
      caixas.push({ ...t, sessao: uuidv7(), venda: 0, vale: 0 });
    }
    const [offline, ...online] = caixas as [Caixa, ...Caixa[]];
    // Na loja o caixa foi ativado antes de ficar offline: sem isto, cada venda da fila (dias atrás) cairia no
    // RELOGIO_SUSPEITO "antes da ativação" (SYNC 12.4) e a carga mediria um alerta por evento que não existe.
    await consultar(emp.nomeBanco, `update terminais set ativado_em = now() - interval '30 days'`);
    // O turno de ontem de cada caixa online, fechado: as vendas que o ERP cancela durante a carga.
    const cancelaveis: string[] = [];
    for (const cx of online) {
      const turno = turnoFechado(cx, k, VENDAS_TURNO_FECHADO);
      for (let i = 0; i < turno.eventos.length; i += EVENTOS_POR_LOTE) {
        const res = await enviar(amb, cx, turno.eventos.slice(i, i + EVENTOS_POR_LOTE));
        const ruins = res.filter((r) => r.status !== 'aplicado');
        if (ruins.length) throw new Error(`turno fechado: ${JSON.stringify(ruins.slice(0, 3))}`);
      }
      cancelaveis.push(...turno.vendas);
      cx.sessao = uuidv7();
      const agora = new Date().toISOString();
      const [r] = await enviar(amb, cx, [
        evento(cx, k.operador, 'caixa.aberto', abertura(cx, k, agora), agora),
      ]);
      if (r?.status !== 'aplicado') throw new Error(`abertura: ${JSON.stringify(r)}`);
    }
    const fila = filaOffline(offline, k);
    const totalEventos = fila.lotes.reduce((s, l) => s + l.length, 0);
    console.info(`fila do caixa 1: ${totalEventos} eventos em ${fila.lotes.length} lotes`);

    amostra.cliente = await conectar(emp.nomeBanco);
    const espera = amostrarEspera(amostra.cliente);
    const medidor = amb.servicos.push.medidorTrava;
    medidor.limpar();
    // A espera de cada evento do push, toda (o medidor guarda só uma janela das últimas 2.000).
    const esperasPush: number[] = [];
    const medidorEspera = amb.servicos.push.medidorEsperaTrava;
    const registrarEspera = medidorEspera.registrar.bind(medidorEspera);
    medidorEspera.registrar = (ms: number) => {
      esperasPush.push(ms);
      registrarEspera(ms);
    };
    const medidorGrande = new Map<string, number[]>();
    const registrar = (chave: string, ms: number) =>
      medidorGrande.set(chave, [...(medidorGrande.get(chave) ?? []), ms]);
    const naoAplicados: Resultado[] = [];
    let vendasOnline = 0;
    let terminou = false;
    const t0 = performance.now();

    // O caixa 1: os lotes em ordem, um por vez (como o EnvioPush).
    const filaOk = (async () => {
      for (const lote of fila.lotes) {
        const ti = performance.now();
        const res = await enviar(amb, offline, lote);
        registrar('loteOffline', performance.now() - ti);
        naoAplicados.push(...res.filter((r) => r.status !== 'aplicado'));
      }
      return performance.now() - t0;
    })();
    // Os caixas online: uma venda por lote, no ritmo do balcão.
    const vendendo = online.map(async (cx) => {
      for (let n = 0; !terminou; n++) {
        const agora = new Date().toISOString();
        const v = venda(cx, k, itensComuns(k, n), agora);
        const ti = performance.now();
        const [r] = await enviar(amb, cx, [evento(cx, k.operador, 'venda.finalizada', v, agora, 3)]);
        registrar('vendaOnline', performance.now() - ti);
        if (r?.status === 'aplicado') vendasOnline++;
        else naoAplicados.push(r!);
        await new Promise((ok) => setTimeout(ok, INTERVALO_MS));
      }
    });
    // O ERP cancelando as vendas do turno fechado de ontem dos caixas online (F3-B11), no meio da fila.
    const recusasErp: string[] = [];
    let cancelamentos = 0;
    const erp = (async () => {
      const bearer = { Authorization: `Bearer ${tokenAdmin}` };
      while (!terminou) {
        await new Promise((ok) => setTimeout(ok, CANCELAR_MS));
        const id = cancelaveis.shift();
        if (!id || terminou) continue;
        const ti = performance.now();
        const r = await amb.http().post(`/api/vendas/${id}/cancelar`).set(bearer).send({
          motivo: 'Cancelamento pelo ERP durante a carga',
          formaDevolucao: 'dinheiro_cofre',
          confirmarAvisos: true,
        });
        registrar('cancelamentoErp', performance.now() - ti);
        if (r.status === 200) cancelamentos++;
        else recusasErp.push(`${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
      }
    })();

    const filaMs = await filaOk;
    terminou = true;
    await Promise.all([...vendendo, erp]);
    const amostragem = await espera.parar();
    const trava = medidor.resumo();

    // Conferência.
    const [contagem] = await consultar<{
      vendas: number;
      trocas: number;
      vales_zerados: number;
      comodato: string | null;
      canceladas: number;
      promocoes: number;
    }>(
      emp.nomeBanco,
      `select (select count(*)::int from vendas where terminal_id = $1) as vendas,
              (select count(*)::int from trocas where terminal_id = $1) as trocas,
              (select count(*)::int from vales where terminal_emissao_id = $1 and saldo = 0) as vales_zerados,
              (select quantidade::text from saldos_vasilhame_pessoas where pessoa_id = $2 and produto_vasilhame_id = $3) as comodato,
              (select count(*)::int from vendas where status = 'cancelada') as canceladas,
              (select count(*)::int from itens_venda where promocao_id = $4) as promocoes`,
      [offline.terminal, k.cliente, k.casco, k.promocao],
    );
    const c2 = await conectar(emp.nomeBanco);
    let recalculo;
    try {
      const r = await verificarSaldos(c2);
      recalculo = {
        movimentos: r.movimentos,
        divergencias: r.divergencias.length,
        custo: r.custoProdutos.length,
        razao: r.razaoInconsistente.length,
        comodato: r.comodato.length,
      };
    } finally {
      await c2.end();
    }
    Object.assign(resultado, {
      lotes: fila.lotes.length,
      eventosFila: totalEventos,
      mistura: {
        vendas: fila.vendas,
        promocoes: fila.promocoes,
        comodatos: fila.comodatos,
        trocas: fila.trocas,
        pagasComVale: fila.pagasComVale,
      },
      filaMs: Math.round(filaMs),
      filaEventosPorSegundo: Math.round((totalEventos / filaMs) * 10_000) / 10,
      loteOfflineMs: resumoTempos(medidorGrande.get('loteOffline') ?? []),
      vendaOnlineMs: resumoTempos(medidorGrande.get('vendaOnline') ?? []),
      vendasOnline,
      cancelamentoErpMs: resumoTempos(medidorGrande.get('cancelamentoErp') ?? []),
      cancelamentos,
      recusasErp,
      travaPresaMs: {
        amostras: trava.amostras,
        total: trava.total,
        p50: trava.p50 && Math.round(trava.p50 * 10) / 10,
        p95: trava.p95 && Math.round(trava.p95 * 10) / 10,
        maximo: trava.maximo && Math.round(trava.maximo * 10) / 10,
      },
      esperaTrava: {
        push: { ...resumoTempos(esperasPush), acimaDe1Ms: esperasPush.filter((ms) => ms > 1).length },
        amostragemPgStat: amostragem,
      },
      naoAplicados: naoAplicados.length,
      naoAplicadosExemplos: naoAplicados.slice(0, 5),
      conferencia: {
        ...contagem,
        esperado: {
          vendas: fila.vendas,
          trocas: fila.trocas,
          vales_zerados: fila.pagasComVale,
          comodato: (2 * fila.comodatos).toFixed(3),
          canceladas: cancelamentos,
          promocoes: fila.promocoes,
        },
      },
      recalculo,
      dentroDoLimite: filaMs < LIMITE_FILA_MS,
    });
    console.info(`resultado: ${JSON.stringify(resultado)}`);
    if (SAIDA) writeFileSync(SAIDA, JSON.stringify(resultado, null, 2));
    const diferente = (nome: string, achado: number, esperado: number) =>
      achado !== esperado ? `${nome} ${achado} ≠ ${esperado}` : null;
    const falhas = [
      naoAplicados.length ? `${naoAplicados.length} evento(s) não aplicados` : null,
      diferente('vendas', contagem!.vendas, fila.vendas),
      diferente('trocas', contagem!.trocas, fila.trocas),
      // Cada venda paga com o vale usa o saldo exato: o vale zera.
      diferente('vales zerados', contagem!.vales_zerados, fila.pagasComVale),
      diferente('comodato', Number(contagem!.comodato ?? 0), 2 * fila.comodatos),
      // Um item com a promoção por venda com promoção (o primeiro).
      diferente('itens com promoção', contagem!.promocoes, fila.promocoes),
      diferente('canceladas', contagem!.canceladas, cancelamentos),
      recusasErp.length
        ? `${recusasErp.length} cancelamento(s) recusado(s) pelo ERP: ${recusasErp[0]}`
        : null,
      recalculo.divergencias || recalculo.custo || recalculo.razao || recalculo.comodato
        ? 'recalcular divergente'
        : null,
      filaMs >= LIMITE_FILA_MS ? `a fila levou ${Math.round(filaMs / 1000)} s (limite 300 s)` : null,
    ].filter((f): f is string => f !== null);
    if (falhas.length) throw new Error(`carga reprovada: ${falhas.join('; ')}`);
  } finally {
    await amostra.cliente?.end().catch(() => undefined);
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
