/**
 * A comparação do financeiro da integração (Fase 4, F4-B19b; ERP 14.10; plano da Fase 4 › F4-B19b; README da API ›
 * decisão 328): o mesmo conjunto **normalizado** dos dois lados, o esperado (o que os geradores puros dão para os
 * documentos, montado pelo `conferirFinanceiro` do `retroativo.ts`) e o gravado (`lerLinhasGravadas` + `normalizar`), e
 * as diferenças entre eles. É o que o "Conferir" da aba Financeiro e o `db:reprocessar-financeiro --conferir` mostram,
 * e o que o teste da comparação automática compara entre a integração online e o retroativo.
 *
 * A normalização (por totais, não linha a linha; decisão 328):
 * - **Contas do documento** (`venda`, `baixa_interna`, `estorno_venda`, `devolucao`): uma por chave de origem, com o
 *   conteúdo que o núcleo confere na idempotência (tipo, pessoa, loja, plano, forma, conta prevista, total, parcelas com
 *   vencimento, valor, acréscimo, desconto e forma) mais a data do lançamento e as **baixas originais** da integração
 *   (data, valor, juros, multa, desconto, conta corrente e forma). Sem a descrição e o documento (o texto), nem o que
 *   veio depois: a situação das parcelas, o estorno e o vínculo com o pagamento ficam no `estado`, comparado só pelo
 *   teste online × retroativo (o conferir acha o que falta fazer pelo gerador, `a_fazer`).
 *   - **"Cancelar e refazer"**: a conta do pagamento original religada ao novo (o online) conta na chave do pagamento
 *     **vivo** (o `pagamento_venda_id` das parcelas), como a que o retroativo cria direto para a venda refeita.
 *   - **Devolução do cartão** (`cancelamento:<conta da venda>`): a conta citada pela chave normalizada dela (o id muda
 *     entre o online e o retroativo).
 *   - **O a prazo abatido** pela devolução do ERP (decisão 287): o desconto e o cancelamento que o abatimento pôs nas
 *     parcelas voltam ao original (pelos registros `financeiro.abatimentos` da auditoria das devoluções registradas);
 *     o abatido é conferido à parte, pelo que falta abater.
 * - **Consolidação da sessão** (`sessao_caixa`): a soma por sessão × parte (forma, gorjeta, troco) × forma × conta
 *   corrente (o total e o baixado), porque o online pode ter a conta do fechamento e as complementares (a venda que chegou
 *   depois) e o retroativo gera uma só.
 * - **Quebra/sobra** (`fechamento_caixa`): o **líquido** da sessão (as sobras vivas menos as quebras vivas), porque a
 *   conferência refeita no online estorna a revisão antiga e cria a nova, e o retroativo gera só a atual.
 * - **Movimentos do caixa** (`abertura`, `reforco`, `sangria`, `devolucao`, com os estornos dobrados no original pelo
 *   `estorno_de_id`): o líquido assinado por conta corrente e a data dos que ficaram; o líquido zero sai (o movimento
 *   cancelado depois de lançado, no online, é o cancelado que nunca lançou, no retroativo). Ficam de fora as baixas
 *   (`baixa`, já nas contas), o manual e a transferência da tela.
 * - **A lacuna do cancelamento duplo** (o ERP depois o caixa, com o dinheiro devolvido também da gaveta; SYNC 10.4): a
 *   saída da "Caixa – loja" que o handler do `venda.cancelada` lança pela linha `estorno_venda` do caixa fica de fora
 *   dos dois lados. A linha não guarda a venda (só a sessão e a forma), então o retroativo não a refaz e o conferir não
 *   tem de onde esperá-la; ligá-la à venda pela observação seria inventar um vínculo.
 */
import {
  dec,
  decTexto,
  type Dec,
  type DiferencaFinanceiro,
  type GrupoConferenciaFinanceiro,
  type ResumoDiferencasFinanceiro,
  totalParcelas,
} from '@genesis/shared';
import { sql } from 'drizzle-orm';
import type { DbEmpresa } from '../../tenancy/tenancy.js';
import type { NovaBaixa } from '../baixas.js';
import type { NovaConta } from '../lancamentos.js';
import { PREFIXO_DEVOLUCAO_CARTAO } from './estornos.js';
import type { TransferenciaEsperada } from './movimentos-caixa.js';
import { lerItemContaSessao, type ContaEsperadaDaSessao } from './sessao.js';

const minusculo = (v: string) => v.toLowerCase();
const d2 = (x: Dec | string | number) => decTexto(dec(x), 2);

/** As origens de conta dos documentos (uma conta por chave de origem). */
export const ORIGENS_CONTA_DOCUMENTO = ['venda', 'baixa_interna', 'estorno_venda', 'devolucao'] as const;
/** As origens dos movimentos do caixa que a comparação olha (a `estorno` dobra no original). */
export const ORIGENS_MOVIMENTO_COMPARADAS = ['abertura', 'reforco', 'sangria', 'devolucao'] as const;
/** As origens das baixas que os geradores gravam junto com a conta (a do recebimento depois, não). */
const ORIGENS_BAIXA_DO_GERADOR = new Set(['venda', 'fechamento']);

/** Um item do conjunto normalizado. */
export interface ItemNormalizado {
  grupo: GrupoConferenciaFinanceiro;
  chave: string;
  /** O documento, para a pessoa (o número da venda, a descrição da conta). */
  documento: string;
  lojaId: string | null;
  dia: string | null;
  formaPagamentoId: string | null;
  /** O valor principal (o total da conta, o líquido do movimento ou da quebra), em duas casas. */
  valor: string;
  /** O que o conferir compara (JSON canônico). */
  conteudo: string;
  /** O que veio depois (a situação das parcelas, o estorno, o vínculo), comparado só pelo teste online × retroativo. */
  estado: string;
}

export type ConjuntoNormalizado = Map<string, ItemNormalizado>;

// ---------------------------------------------------------------------------------------------------------------
// As linhas brutas (os dois lados chegam aqui no mesmo formato)

export interface ParcelaBruta {
  vencimento: string;
  valor: string;
  acrescimo: string;
  desconto: string;
  formaPagamentoId: string | null;
  /** Só o gravado: a situação e o pagamento da parcela (o `estado`). */
  situacao?: string;
  pagamentoVendaId?: string | null;
}

export interface BaixaBruta {
  /** A posição da parcela (0 = a primeira). */
  parcela: number;
  data: string;
  valor: string;
  juros: string;
  multa: string;
  desconto: string;
  contaCorrenteId: string | null;
  formaPagamentoId: string | null;
  /** Só o gravado. */
  estornada?: boolean;
}

export interface ContaBruta {
  /** O id gravado (o esperado não tem): a devolução do cartão cita a conta por ele. */
  id?: string;
  tipo: string;
  origem: string;
  origemId: string;
  origemItem: string;
  pessoaId: string | null;
  lojaId: string;
  planoContasId: string;
  formaPagamentoId: string | null;
  contaCorrentePrevistaId: string | null;
  dataLancamento: string;
  valorTotal: string;
  rotulo: string;
  parcelas: ParcelaBruta[];
  baixas: BaixaBruta[];
  /** A sessão da conta de quebra/sobra (o fechamento dela), para o líquido da sessão. */
  sessaoId?: string | null;
}

export interface MovimentoBruto {
  origem: string;
  origemId: string;
  contaCorrenteId: string;
  lojaId: string | null;
  data: string;
  /** Positivo na entrada, negativo na saída. */
  valor: string;
  rotulo: string;
  /** O movimento inverso (o estorno): conta no líquido, mas não dá a data. */
  estorno: boolean;
}

/** A conta que o gerador espera (o `NovaConta` e as baixas pela posição da parcela). */
export function contaBrutaEsperada(
  conta: NovaConta,
  baixas: readonly { parcela: number; baixa: NovaBaixa }[],
): ContaBruta {
  return {
    tipo: conta.tipo,
    origem: conta.origem,
    origemId: minusculo(conta.origemId ?? ''),
    origemItem: conta.origemItem ?? '',
    pessoaId: conta.pessoaId ? minusculo(conta.pessoaId) : null,
    lojaId: minusculo(conta.lojaId),
    planoContasId: minusculo(conta.planoContasId),
    formaPagamentoId: conta.formaPagamentoId ? minusculo(conta.formaPagamentoId) : null,
    contaCorrentePrevistaId: conta.contaCorrentePrevistaId ? minusculo(conta.contaCorrentePrevistaId) : null,
    dataLancamento: conta.dataLancamento,
    // O total como o núcleo grava (`totalParcelas` do `criarConta`): Σ `valor` das parcelas, sem o acréscimo e sem o
    // desconto (a taxa da adquirente no cartão fica no desconto da parcela, não no total; F4-B20).
    valorTotal: totalParcelas(conta.parcelas),
    rotulo: conta.documento ?? conta.descricao,
    parcelas: conta.parcelas.map((p) => ({
      vencimento: p.vencimento,
      valor: d2(p.valor),
      acrescimo: d2(p.acrescimo ?? 0),
      desconto: d2(p.desconto ?? 0),
      formaPagamentoId: p.formaPagamentoId ? minusculo(p.formaPagamentoId) : null,
    })),
    baixas: baixas.map((b) => ({
      parcela: b.parcela,
      data: b.baixa.dataPagamento,
      valor: d2(b.baixa.valorPago),
      juros: d2(b.baixa.juros ?? 0),
      multa: d2(b.baixa.multa ?? 0),
      desconto: d2(b.baixa.desconto ?? 0),
      contaCorrenteId: b.baixa.contaCorrenteId ? minusculo(b.baixa.contaCorrenteId) : null,
      formaPagamentoId: b.baixa.formaPagamentoId ? minusculo(b.baixa.formaPagamentoId) : null,
    })),
  };
}

/** As contas da sessão esperadas (todas nascem quitadas, a baixa na parcela única). */
export function contasBrutasDaSessao(contas: readonly ContaEsperadaDaSessao[]): ContaBruta[] {
  return contas.map((c) => contaBrutaEsperada(c.conta, [{ parcela: 0, baixa: c.baixa }]));
}

/** Os dois lados da transferência do caixa esperada (a saída da origem e a entrada no destino). */
export function movimentosDaTransferencia(t: TransferenciaEsperada): MovimentoBruto[] {
  const base = {
    origem: t.origem,
    origemId: minusculo(t.origemId),
    lojaId: minusculo(t.lojaId),
    data: t.data,
    rotulo: t.descricao,
    estorno: false,
  };
  return [
    { ...base, contaCorrenteId: minusculo(t.origemContaId), valor: d2(dec(t.valor).neg()) },
    { ...base, contaCorrenteId: minusculo(t.destinoContaId), valor: d2(t.valor) },
  ];
}

// ---------------------------------------------------------------------------------------------------------------
// A normalização

const json = (v: unknown) => JSON.stringify(v);
const porTexto = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** A chave da conta do documento: origem, documento e pedaço (a religada e a devolução do cartão já traduzidas). */
const chaveConta = (origem: string, origemId: string, origemItem: string) =>
  `conta|${origem}|${origemId}|${origemItem}`;

const ehDocumento = (c: ContaBruta) => (ORIGENS_CONTA_DOCUMENTO as readonly string[]).includes(c.origem);

/**
 * A chave da conta do documento. A conta `venda` religada no "Cancelar e refazer" (o pagamento vivo das parcelas não é
 * o da chave de origem) conta na chave do pagamento vivo, na venda dele (`vendaDoPagamento`).
 */
function chaveDaConta(c: ContaBruta, vendaDoPagamento: ReadonlyMap<string, string>): string {
  if (c.origem === 'venda') {
    const [pagamento, ...resto] = c.origemItem.split(':');
    const vivo = c.parcelas.find((p) => p.pagamentoVendaId)?.pagamentoVendaId ?? null;
    const venda = vivo ? vendaDoPagamento.get(minusculo(vivo)) : undefined;
    if (vivo && venda && minusculo(vivo) !== minusculo(pagamento ?? ''))
      return chaveConta('venda', minusculo(venda), [minusculo(vivo), ...resto].join(':'));
  }
  return chaveConta(c.origem, c.origemId, c.origemItem);
}

/** O id de cada conta gravada de documento → a chave normalizada dela (a devolução do cartão cita a conta pelo id). */
export function chavesDasContas(
  contas: readonly ContaBruta[],
  vendaDoPagamento: ReadonlyMap<string, string>,
): Map<string, string> {
  const chaves = new Map<string, string>();
  for (const c of contas)
    if (c.id && ehDocumento(c) && c.origem !== 'devolucao')
      chaves.set(minusculo(c.id), chaveDaConta(c, vendaDoPagamento));
  return chaves;
}

/**
 * Monta o conjunto normalizado (ver o cabeçalho). `vendaDoPagamento` (só o gravado) traduz a conta religada do
 * "Cancelar e refazer"; `chavesDasContas` traduz a conta da venda citada pela devolução do cartão (a do esperado cita a
 * conta gravada, então quem monta o esperado passa as chaves do gravado).
 */
export function normalizar(
  contas: readonly ContaBruta[],
  movimentos: readonly MovimentoBruto[],
  opcoes: {
    vendaDoPagamento?: ReadonlyMap<string, string>;
    chavesDasContas?: ReadonlyMap<string, string>;
  } = {},
): ConjuntoNormalizado {
  const itens: ConjuntoNormalizado = new Map();
  const vendaDoPagamento = opcoes.vendaDoPagamento ?? new Map<string, string>();
  // 1. As contas de documento.
  const chaveDoId = opcoes.chavesDasContas ?? chavesDasContas(contas, vendaDoPagamento);
  const chaveDe = (c: ContaBruta) => chaveDaConta(c, vendaDoPagamento);
  const documentos = contas.filter(ehDocumento);

  for (const c of documentos) {
    let chave = chaveDe(c);
    if (c.origem === 'devolucao' && c.origemItem.startsWith(PREFIXO_DEVOLUCAO_CARTAO)) {
      const citada = c.origemItem.slice(PREFIXO_DEVOLUCAO_CARTAO.length);
      chave = chaveConta(
        c.origem,
        c.origemId,
        `${PREFIXO_DEVOLUCAO_CARTAO}${chaveDoId.get(minusculo(citada)) ?? citada}`,
      );
    }
    const baixas = c.baixas
      .map((b) => ({
        parcela: b.parcela,
        data: b.data,
        valor: b.valor,
        juros: b.juros,
        multa: b.multa,
        desconto: b.desconto,
        conta: b.contaCorrenteId,
        forma: b.formaPagamentoId,
      }))
      .sort((a, b) => a.parcela - b.parcela || porTexto(json(a), json(b)));
    itens.set(chave, {
      grupo: 'conta',
      chave,
      documento: c.rotulo,
      lojaId: c.lojaId,
      dia: c.dataLancamento,
      formaPagamentoId: c.formaPagamentoId,
      valor: d2(c.valorTotal),
      conteudo: json({
        tipo: c.tipo,
        pessoa: c.pessoaId,
        loja: c.lojaId,
        plano: c.planoContasId,
        forma: c.formaPagamentoId,
        conta_prevista: c.contaCorrentePrevistaId,
        data: c.dataLancamento,
        total: d2(c.valorTotal),
        parcelas: c.parcelas.map((p) => ({
          vencimento: p.vencimento,
          valor: d2(p.valor),
          acrescimo: d2(p.acrescimo),
          desconto: d2(p.desconto),
          forma: p.formaPagamentoId,
        })),
        baixas,
      }),
      estado: json({
        parcelas: c.parcelas.map((p) => ({
          situacao: p.situacao ?? null,
          pagamento: p.pagamentoVendaId ?? null,
        })),
        estornadas: c.baixas.map((b) => b.estornada === true),
      }),
    });
  }

  // 2. A consolidação da sessão: a soma por sessão × parte × forma × conta corrente.
  const somas = new Map<
    string,
    {
      c: ContaBruta;
      parte: string;
      forma: string;
      conta: string | null;
      total: Dec;
      baixado: Dec;
      datas: Set<string>;
    }
  >();
  for (const c of contas.filter((k) => k.origem === 'sessao_caixa')) {
    const item = lerItemContaSessao(c.origemItem);
    const parte = item?.parte ?? c.origemItem;
    const forma = item?.formaId ?? c.formaPagamentoId ?? '';
    const conta = c.baixas[0]?.contaCorrenteId ?? c.contaCorrentePrevistaId;
    const chave = `sessao|${c.origemId}|${parte}|${forma}|${conta ?? ''}`;
    const s = somas.get(chave) ?? {
      c,
      parte,
      forma,
      conta,
      total: dec(0),
      baixado: dec(0),
      datas: new Set<string>(),
    };
    s.total = s.total.plus(dec(c.valorTotal));
    for (const b of c.baixas) s.baixado = s.baixado.plus(dec(b.valor));
    s.datas.add(c.dataLancamento);
    somas.set(chave, s);
  }
  for (const [chave, s] of somas)
    itens.set(chave, {
      grupo: 'sessao',
      chave,
      documento: s.c.rotulo,
      lojaId: s.c.lojaId,
      dia: [...s.datas].sort()[0] ?? null,
      formaPagamentoId: s.forma || null,
      valor: d2(s.total),
      conteudo: json({
        tipo: s.c.tipo,
        plano: s.c.planoContasId,
        loja: s.c.lojaId,
        conta: s.conta,
        total: d2(s.total),
        baixado: d2(s.baixado),
        datas: [...s.datas].sort(),
      }),
      estado: json({}),
    });

  // 3. A quebra/sobra: o líquido da sessão (as contas vivas).
  const liquidos = new Map<string, { c: ContaBruta; liquido: Dec }>();
  for (const c of contas.filter((k) => k.origem === 'fechamento_caixa')) {
    const viva = c.parcelas.some((p) => p.situacao === undefined || p.situacao !== 'cancelada');
    if (!viva) continue;
    const chave = `quebra|${c.sessaoId ?? c.origemId}`;
    const l = liquidos.get(chave) ?? { c, liquido: dec(0) };
    l.liquido = c.tipo === 'receber' ? l.liquido.plus(dec(c.valorTotal)) : l.liquido.minus(dec(c.valorTotal));
    liquidos.set(chave, l);
  }
  for (const [chave, l] of liquidos) {
    if (l.liquido.isZero()) continue;
    itens.set(chave, {
      grupo: 'quebra',
      chave,
      documento: l.c.rotulo,
      lojaId: l.c.lojaId,
      dia: l.c.dataLancamento,
      formaPagamentoId: null,
      valor: d2(l.liquido),
      conteudo: json({ liquido: d2(l.liquido) }),
      estado: json({}),
    });
  }

  // 4. Os movimentos do caixa: o líquido assinado por conta corrente, e a data dos originais.
  const porDocumento = new Map<
    string,
    { m: MovimentoBruto; contas: Map<string, Dec>; datas: Set<string>; rotulo: string }
  >();
  for (const m of movimentos) {
    const chave = `movimento|${m.origem}|${m.origemId}`;
    const d = porDocumento.get(chave) ?? { m, contas: new Map(), datas: new Set(), rotulo: m.rotulo };
    d.contas.set(m.contaCorrenteId, (d.contas.get(m.contaCorrenteId) ?? dec(0)).plus(dec(m.valor)));
    if (!m.estorno) {
      d.datas.add(m.data);
      d.rotulo = m.rotulo;
    }
    porDocumento.set(chave, d);
  }
  for (const [chave, d] of porDocumento) {
    const liquidos = [...d.contas]
      .filter(([, v]) => !v.isZero())
      .sort(([a], [b]) => porTexto(a, b))
      .map(([conta, v]) => ({ conta, valor: d2(v) }));
    if (!liquidos.length) continue;
    const total = liquidos.reduce((t, l) => t.plus(dec(l.valor).abs()), dec(0));
    itens.set(chave, {
      grupo: 'movimento',
      chave,
      documento: d.rotulo,
      lojaId: d.m.lojaId,
      dia: [...d.datas].sort()[0] ?? d.m.data,
      formaPagamentoId: null,
      // O valor movido: metade da soma dos lados na transferência; o lado único na devolução.
      valor: d2(liquidos.length > 1 ? total.div(2) : dec(liquidos[0]!.valor)),
      conteudo: json({ contas: liquidos, datas: [...d.datas].sort() }),
      estado: json({}),
    });
  }
  return itens;
}

// ---------------------------------------------------------------------------------------------------------------
// O gravado

/**
 * As linhas brutas do financeiro gravado das origens da integração (o `normalizar` as junta no conjunto; o conferir usa
 * as linhas também para as chaves das contas, `chavesDasContas`). Só leitura (cabe na transação `read only` do
 * conferir). As parcelas a prazo abatidas pelas devoluções registradas voltam ao original (ver o cabeçalho).
 */
export async function lerLinhasGravadas(db: DbEmpresa): Promise<{
  contas: ContaBruta[];
  movimentos: MovimentoBruto[];
  vendaDoPagamento: Map<string, string>;
}> {
  const origens = `{${[...ORIGENS_CONTA_DOCUMENTO, 'sessao_caixa', 'fechamento_caixa'].join(',')}}`;
  const { rows: linhas } = await db.execute<{
    id: string;
    tipo: string;
    origem: string;
    origem_id: string | null;
    origem_item: string;
    pessoa_id: string | null;
    loja_id: string;
    plano_contas_id: string;
    forma_pagamento_id: string | null;
    conta_corrente_prevista_id: string | null;
    data_lancamento: string;
    valor_total: string;
    rotulo: string;
    sessao_id: string | null;
  }>(sql`
    select c.id, c.tipo, c.origem, c.origem_id, c.origem_item, c.pessoa_id, c.loja_id, c.plano_contas_id,
           c.forma_pagamento_id, c.conta_corrente_prevista_id, c.data_lancamento::text as data_lancamento,
           c.valor_total::text as valor_total, coalesce(nullif(c.documento, ''), c.descricao) as rotulo,
           (select f.sessao_caixa_id from fechamentos_caixa f
             where c.origem = 'fechamento_caixa' and f.id = c.origem_id) as sessao_id
      from contas_financeiras c
     where c.excluido_em is null and c.origem = any(${origens}::text[])
     order by c.id`);
  const { rows: parcelas } = await db.execute<{
    id: string;
    conta_id: string;
    vencimento: string;
    valor: string;
    acrescimo: string;
    desconto: string;
    forma_pagamento_id: string | null;
    pagamento_venda_id: string | null;
    situacao: string;
  }>(sql`
    select p.id, p.conta_id, p.vencimento::text as vencimento, p.valor::text as valor,
           p.acrescimo::text as acrescimo, p.desconto::text as desconto, p.forma_pagamento_id,
           p.pagamento_venda_id, p.situacao
      from parcelas_financeiras p join contas_financeiras c on c.id = p.conta_id
     where p.excluido_em is null and c.excluido_em is null and c.origem = any(${origens}::text[])
     order by p.conta_id, p.numero`);
  const { rows: baixas } = await db.execute<{
    parcela_id: string;
    data_pagamento: string;
    valor_pago: string;
    juros: string;
    multa: string;
    desconto: string;
    conta_corrente_id: string | null;
    forma_pagamento_id: string | null;
    origem: string;
    estornada: boolean;
  }>(sql`
    select b.parcela_id, b.data_pagamento::text as data_pagamento, b.valor_pago::text as valor_pago,
           b.juros::text as juros, b.multa::text as multa, b.desconto::text as desconto, b.conta_corrente_id,
           b.forma_pagamento_id, b.origem, b.estornada
      from baixas_financeiras b
      join parcelas_financeiras p on p.id = b.parcela_id and p.excluido_em is null
      join contas_financeiras c on c.id = p.conta_id and c.excluido_em is null
     where c.origem = any(${origens}::text[]) and b.estorno_de_id is null and b.compensacao_de_id is null
     order by b.id`);
  // O a prazo abatido pelas devoluções registradas (o desconto e o cancelamento que o abatimento pôs nas parcelas).
  const { rows: abatimentos } = await db.execute<{ parcela_id: string; tipo: string; valor: string }>(sql`
    select e.item ->> 'parcela_id' as parcela_id, e.item ->> 'tipo' as tipo, e.item ->> 'valor' as valor
      from auditoria a
      join trocas t on t.id = a.registro_id and t.status = 'registrada' and t.excluido_em is null
     cross join lateral jsonb_array_elements(
             case when jsonb_typeof(a.depois -> 'financeiro' -> 'abatimentos') = 'array'
                  then a.depois -> 'financeiro' -> 'abatimentos' else '[]'::jsonb end) as e(item)
     where a.entidade = 'trocas' and a.acao in ('criar', 'editar')`);
  const abatidoDesconto = new Map<string, Dec>();
  const abatidaInteira = new Set<string>();
  for (const a of abatimentos) {
    const id = minusculo(a.parcela_id);
    if (a.tipo === 'cancelada') abatidaInteira.add(id);
    else abatidoDesconto.set(id, (abatidoDesconto.get(id) ?? dec(0)).plus(dec(a.valor)));
  }

  const posicao = new Map<string, { contaId: string; n: number }>();
  const parcelasDa = new Map<string, ParcelaBruta[]>();
  for (const p of parcelas) {
    const lista = parcelasDa.get(p.conta_id) ?? [];
    posicao.set(p.id, { contaId: p.conta_id, n: lista.length });
    lista.push({
      vencimento: p.vencimento,
      valor: d2(p.valor),
      acrescimo: d2(p.acrescimo),
      desconto: d2(dec(p.desconto).minus(abatidoDesconto.get(minusculo(p.id)) ?? dec(0))),
      formaPagamentoId: p.forma_pagamento_id,
      // A parcela que o abatimento cancelou inteira conta como a que ficou em aberto (o a prazo é conferido à parte).
      situacao: abatidaInteira.has(minusculo(p.id)) ? 'aberta' : p.situacao,
      pagamentoVendaId: p.pagamento_venda_id,
    });
    parcelasDa.set(p.conta_id, lista);
  }
  const baixasDa = new Map<string, BaixaBruta[]>();
  for (const b of baixas) {
    if (!ORIGENS_BAIXA_DO_GERADOR.has(b.origem)) continue;
    const pos = posicao.get(b.parcela_id);
    if (!pos) continue;
    const lista = baixasDa.get(pos.contaId) ?? [];
    lista.push({
      parcela: pos.n,
      data: b.data_pagamento,
      valor: d2(b.valor_pago),
      juros: d2(b.juros),
      multa: d2(b.multa),
      desconto: d2(b.desconto),
      contaCorrenteId: b.conta_corrente_id,
      formaPagamentoId: b.forma_pagamento_id,
      estornada: b.estornada,
    });
    baixasDa.set(pos.contaId, lista);
  }
  const contas: ContaBruta[] = linhas.map((c) => ({
    id: c.id,
    tipo: c.tipo,
    origem: c.origem,
    origemId: c.origem_id ?? '',
    origemItem: c.origem_item,
    pessoaId: c.pessoa_id,
    lojaId: c.loja_id,
    planoContasId: c.plano_contas_id,
    formaPagamentoId: c.forma_pagamento_id,
    contaCorrentePrevistaId: c.conta_corrente_prevista_id,
    dataLancamento: c.data_lancamento,
    valorTotal: d2(c.valor_total),
    rotulo: c.rotulo,
    parcelas: parcelasDa.get(c.id) ?? [],
    baixas: baixasDa.get(c.id) ?? [],
    sessaoId: c.sessao_id,
  }));

  // A venda dos pagamentos vivos das contas `venda` (a religada do "Cancelar e refazer").
  const vivos = [
    ...new Set(
      contas
        .filter((c) => c.origem === 'venda')
        .flatMap((c) =>
          c.parcelas.flatMap((p) => (p.pagamentoVendaId ? [minusculo(p.pagamentoVendaId)] : [])),
        ),
    ),
  ];
  const vendaDoPagamento = new Map<string, string>();
  if (vivos.length) {
    const { rows } = await db.execute<{ id: string; venda_id: string }>(sql`
      select id, venda_id from pagamentos_venda where id = any(${`{${vivos.join(',')}}`}::uuid[])`);
    for (const r of rows) vendaDoPagamento.set(minusculo(r.id), minusculo(r.venda_id));
  }

  const comparadas = `{${ORIGENS_MOVIMENTO_COMPARADAS.join(',')}}`;
  const { rows: movs } = await db.execute<{
    origem: string;
    origem_id: string;
    conta_corrente_id: string;
    loja_id: string | null;
    data_movimento: string;
    natureza: string;
    valor: string;
    descricao: string;
    estorno: boolean;
  }>(sql`
    select coalesce(o.origem, m.origem) as origem, coalesce(o.origem_id, m.origem_id) as origem_id,
           m.conta_corrente_id, m.loja_id, m.data_movimento::text as data_movimento, m.natureza,
           m.valor::text as valor, m.descricao, m.estorno_de_id is not null as estorno
      from movimentos_conta_corrente m
      left join movimentos_conta_corrente o on o.id = m.estorno_de_id
     where coalesce(o.origem, m.origem) = any(${comparadas}::text[])
       and coalesce(o.origem_id, m.origem_id) is not null
       -- A lacuna do cancelamento duplo (o ERP depois o caixa): a saída da gaveta pela linha estorno_venda do
       -- caixa, que não guarda a venda; nenhum gerador a refaz, então fica de fora (decisão 328).
       and not (coalesce(o.origem, m.origem) = 'devolucao'
                and exists (select 1 from movimentos_caixa mc
                             where mc.id = coalesce(o.origem_id, m.origem_id) and mc.tipo = 'estorno_venda'))
     order by m.id`);
  const movimentos: MovimentoBruto[] = movs.map((m) => ({
    origem: m.origem,
    origemId: m.origem_id,
    contaCorrenteId: m.conta_corrente_id,
    lojaId: m.loja_id,
    data: m.data_movimento,
    valor: d2(m.natureza === 'entrada' ? dec(m.valor) : dec(m.valor).neg()),
    rotulo: m.descricao,
    estorno: m.estorno,
  }));
  return { contas, movimentos, vendaDoPagamento };
}

// ---------------------------------------------------------------------------------------------------------------
// As diferenças

/** Uma diferença antes dos nomes da loja e da forma (o `conferirFinanceiro` os completa). */
export type DiferencaBruta = Omit<DiferencaFinanceiro, 'loja' | 'forma'>;

/** Os campos do conteúdo que diferem (para o detalhe da diferença). */
function camposDiferentes(a: string, b: string): string[] {
  const x = JSON.parse(a) as Record<string, unknown>;
  const y = JSON.parse(b) as Record<string, unknown>;
  return [...new Set([...Object.keys(x), ...Object.keys(y)])].filter((k) => json(x[k]) !== json(y[k]));
}

const ROTULOS_CAMPO: Record<string, string> = {
  tipo: 'tipo',
  pessoa: 'pessoa',
  loja: 'loja',
  plano: 'plano de contas',
  forma: 'forma de pagamento',
  conta_prevista: 'conta corrente prevista',
  conta: 'conta corrente',
  contas: 'conta corrente ou valor',
  data: 'data',
  datas: 'data',
  total: 'valor',
  baixado: 'valor baixado',
  liquido: 'valor líquido',
  parcelas: 'parcelas',
  baixas: 'baixas',
};

/** Compara o esperado com o gravado pela chave (ver o cabeçalho). */
export function compararConjuntos(
  esperado: ConjuntoNormalizado,
  gravado: ConjuntoNormalizado,
): DiferencaBruta[] {
  const diferencas: DiferencaBruta[] = [];
  const base = (i: ItemNormalizado) => ({
    grupo: i.grupo,
    chave: i.chave,
    documento: i.documento,
    lojaId: i.lojaId,
    dia: i.dia,
    formaPagamentoId: i.formaPagamentoId,
  });
  for (const [chave, e] of esperado) {
    const g = gravado.get(chave);
    if (!g) {
      diferencas.push({
        tipo: 'falta',
        ...base(e),
        esperado: e.valor,
        gravado: null,
        detalhe: 'O lançamento esperado não está no financeiro.',
      });
      continue;
    }
    if (g.conteudo === e.conteudo) continue;
    const campos = camposDiferentes(e.conteudo, g.conteudo).map((k) => ROTULOS_CAMPO[k] ?? k);
    diferencas.push({
      tipo: 'divergente',
      ...base(e),
      esperado: e.valor,
      gravado: g.valor,
      detalhe: `Difere em: ${[...new Set(campos)].join(', ')}.`,
    });
  }
  for (const [chave, g] of gravado) {
    if (esperado.has(chave)) continue;
    diferencas.push({
      tipo: 'sobra',
      ...base(g),
      esperado: null,
      gravado: g.valor,
      detalhe: 'O lançamento gravado não corresponde a nenhum documento esperado.',
    });
  }
  return diferencas.sort(
    (a, b) =>
      porTexto(a.dia ?? '', b.dia ?? '') ||
      porTexto(a.lojaId ?? '', b.lojaId ?? '') ||
      porTexto(a.chave, b.chave) ||
      porTexto(a.tipo, b.tipo),
  );
}

/** O resumo por loja × dia × forma (os valores somados dos dois lados das diferenças). */
export function resumirDiferencas(diferencas: readonly DiferencaFinanceiro[]): ResumoDiferencasFinanceiro[] {
  const grupos = new Map<string, { d: DiferencaFinanceiro; n: number; esperado: Dec; gravado: Dec }>();
  for (const d of diferencas) {
    const chave = `${d.lojaId ?? ''}|${d.dia ?? ''}|${d.formaPagamentoId ?? ''}`;
    const g = grupos.get(chave) ?? { d, n: 0, esperado: dec(0), gravado: dec(0) };
    g.n++;
    if (d.esperado) g.esperado = g.esperado.plus(dec(d.esperado));
    if (d.gravado) g.gravado = g.gravado.plus(dec(d.gravado));
    grupos.set(chave, g);
  }
  return [...grupos.values()]
    .map((g) => ({
      lojaId: g.d.lojaId,
      loja: g.d.loja,
      dia: g.d.dia,
      formaPagamentoId: g.d.formaPagamentoId,
      forma: g.d.forma,
      diferencas: g.n,
      esperado: d2(g.esperado),
      gravado: d2(g.gravado),
    }))
    .sort(
      (a, b) =>
        porTexto(a.loja ?? '', b.loja ?? '') ||
        porTexto(a.dia ?? '', b.dia ?? '') ||
        porTexto(a.forma ?? '', b.forma ?? ''),
    );
}
