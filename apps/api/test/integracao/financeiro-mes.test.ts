/**
 * O teste do fechamento mensal (Fase 4, F4-B20; Definição de pronto nº 1, a primeira metade; README da API › decisão
 * 329): **um mês simulado** de uma loja, com `financeiro.integracao_ligada` desde o começo, pelos eventos reais do caixa
 * (o push HTTP) e pelas rotas do ERP. São **30 dias de caixa** (do 30º dia antes de hoje até ontem) em dois caixas:
 *
 * - o **Caixa 01** abre todo dia com R$ 100,00 trazidos do cofre (o dia anterior zerou o caixa) e, um dia em cada três,
 *   passa o caixa na **troca de turno** (o dinheiro fica na gaveta, e o turno B abre com ele; às vezes com R$ 20,00 a
 *   mais do cofre); os outros fecham com **"Zera caixa = sim"** (a sangria de fechamento leva ao cofre o que o
 *   operador contou);
 * - o **Caixa 02** abre com R$ 50,00 do cofre depois de um dia zerado e, nos dias ímpares, termina em troca de turno: o
 *   dinheiro passa a noite na gaveta, e a abertura do dia seguinte traz do cofre só o que passa dele;
 * - **todas as formas do seed** (dinheiro com troco, PIX, débito, crédito à vista e em 3× com a taxa, vale-alimentação e
 *   vale-refeição com a taxa do emissor, caderneta em parcelas, crédito do funcionário, o **Vale Compra** gasto de um
 *   vale-troca, a baixa interna "Avarias" e a venda em duas formas; o boleto, que o caixa não oferece, numa venda do
 *   ERP; a "Baixas de utilização em loja" é a mesma regra da "Avarias") e, por uma forma criada aqui (o "Cheque" com
 *   "Dá troco"), o **troco em dinheiro dado por outra forma**; os cancelamentos no caixa (o dinheiro devolvido da
 *   gaveta, o PIX, o débito na maquininha e a caderneta; um de uma venda do dia anterior), as trocas em dinheiro e em
 *   vale, as sangrias, os reforços (um cancelado), as **quebras e as sobras** pela conferência do gerente (que confirma
 *   a contagem do operador; uma conferência refeita);
 * - **hoje**, no ERP: as vendas do ERP (dinheiro, PIX e boleto), a devolução em dinheiro pelo cofre, o cancelamento de
 *   uma venda do caixa já fechado pelo cofre e os **recebimentos de crediário em dinheiro** pela baixa do núcleo (Contas
 *   a receber › Baixar, na "Caixa – loja");
 * - e uma **loja de treino** ao lado, vendendo e conferindo do mesmo jeito.
 *
 * O teste guarda o **livro da loja**: o que cada documento fez com o dinheiro, em decimal (`dec`), sem olhar o
 * financeiro. Depois confere, com valores exatos (texto de 2 casas):
 *
 * (a) o total de vendas por forma pela condição dos relatórios (`VENDA_CONTA` e `PAGAMENTO_CONTA` do `comum-vendas.ts`,
 *     fora a baixa interna) = o total das contas a receber geradas da forma − as desfeitas pelo cancelamento − os
 *     `estorno_venda` da forma; **com a exceção do vale**: o pagamento em Vale Compra conta no relatório e não gera conta
 *     a receber (a contrapartida é o saldo do vale, F4-Q9 = D302), então relatório − vale = financeiro, e o vale é
 *     conferido contra a utilização gravada no vale;
 * (b) o saldo da "Caixa – loja" = saldo inicial + Σ das aberturas transferidas do cofre + vendas em dinheiro (o `valor`,
 *     já sem o troco) − o troco em dinheiro dado por outra forma + recebimentos de crediário em dinheiro + reforços −
 *     sangrias (as de fechamento também) − devoluções em dinheiro pela gaveta ± quebra/sobra, termo a termo pelo
 *     extrato; e o do cofre = saldo inicial − as aberturas + as sangrias − os reforços − as devoluções pelo cofre;
 * (c) os relatórios "Vendas por forma de pagamento" (REL-B6) e "Fechamento de caixa" (REL-B4), pelas rotas reais, batem
 *     com o financeiro (e a listagem de Contas a receber também);
 * (d) nada da loja de treino nesses totais (e ela gerou o financeiro dela);
 *
 * e, no fim, o "Conferir" do F4-B19b sobre o mês não acha diferença nenhuma. Os construtores dos eventos são os do
 * `test/massa/caixa-pdv.ts` (os da comparação automática). Os testes dependem da ordem do arquivo.
 */
import {
  dec,
  decTexto,
  type Dec,
  type ExtratoContaCorrente,
  type ListagemContas,
  type RespostaFechamentoCaixa,
  type RespostaVendasFormaPagamento,
  SITUACOES_PARCELA_EXIBIDAS,
  type ResultadoConferenciaFinanceiro,
  type SessaoCaixaDetalhe,
} from '@genesis/shared';
import { sql } from 'drizzle-orm';
import { drizzle, type NodePgClient } from 'drizzle-orm/node-postgres';
import { uuidv7 } from 'uuidv7';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PAGAMENTO_CONTA, VENDA_CONTA } from '../../src/relatorios/comum-vendas.js';
import type { DbEmpresa } from '../../src/tenancy/tenancy.js';
import {
  massaCaixa,
  type FormaContada,
  type PagamentoTeste,
  type Payload,
  type Ponto,
  type VendaMassa,
} from '../massa/caixa-pdv.js';
import {
  conectar,
  consultar,
  criarAmbiente,
  criarLoja,
  type Ambiente,
  type EmpresaTeste,
} from './ambiente.js';

const DIAS = 30;

let amb: Ambiente;
let emp: EmpresaTeste;
let loja: string;
let treino: string;
let tokenAdmin: string;
let operador: string;
let produto: string;
let hoje: string;
let inicio: string;

/**
 * As formas do seed (e o tipo e a descrição que o caixa grava no pagamento e no fechamento) e o "Cheque" com "Dá troco"
 * (o seed não tem forma que dá troco além do dinheiro; a regra do troco de outra forma é a do F4-B16).
 */
const F = {} as Record<
  | 'dinheiro'
  | 'pix'
  | 'debito'
  | 'creditoVista'
  | 'credito'
  | 'valeAlimentacao'
  | 'valeRefeicao'
  | 'caderneta'
  | 'creditoFuncionario'
  | 'vale'
  | 'boleto'
  | 'avarias'
  | 'cheque',
  { id: string; tipo: string; descricao: string }
>;
/** As contas correntes de cada loja. */
const C = {} as {
  adquirente: string;
  banco: string;
  caixaLoja: string;
  cofre: string;
  caixaTreino: string;
  cofreTreino: string;
};
let clienteA: string;
let clienteB: string;
let funcionario: string;

const SALDO_INICIAL_COFRE = '800.00';
const SALDO_INICIAL_COFRE_TREINO = '300.00';
/** As vendas do ERP de hoje: em dinheiro (R$ 50,00 e R$ 40,00, quitadas na "Caixa – loja"), no PIX e no boleto. */
const ERP_DINHEIRO = '90.00';
const ERP_PIX = '30.00';
const ERP_BOLETO = '60.00';

const {
  bearer,
  evento,
  pushOk,
  novoPonto,
  terminalEmDia,
  movimento,
  abertura,
  fechamento,
  sangriaOuReforco,
  cancelarMovimento,
  venda,
  cancelamento,
  trocaEmDinheiro,
  trocaEmVale,
} = massaCaixa(() => ({
  amb,
  emp,
  tokenAdmin,
  operador,
  produto,
  dinheiro: F.dinheiro.id,
  loja,
  dia: hoje,
}));

const idDe = async (texto: string, params: unknown[] = []) =>
  ((await consultar<{ id: string }>(emp.nomeBanco, texto, params))[0] as { id: string }).id;

/** O dia `n` dias depois de `dia` (aaaa-mm-dd, em UTC: só a data). */
function somarDias(dia: string, n: number): string {
  const [a, m, d] = dia.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(a, m - 1, d + n)).toISOString().slice(0, 10);
}

const zero = () => dec(0);
const txt = (v: Dec) => decTexto(v, 2);

/**
 * O **livro da loja**: o que cada documento fez com o dinheiro, somado pelo teste ao montar os eventos e ao chamar as
 * rotas do ERP (nada lido do financeiro). Um por loja (a de treino tem o dela).
 */
interface Livro {
  /** Σ dos pagamentos das vendas que contam, por forma (sem as canceladas e sem a baixa interna). */
  vendasPorForma: Map<string, Dec>;
  /** Σ da taxa de cada pagamento de cartão das vendas que contam (`round(valor × taxa_pct / 100, 2)`, por pagamento). */
  taxaPorForma: Map<string, Dec>;
  /** As vendas a prazo (cartão e caderneta) canceladas no caixa, por forma: a conta delas fica cancelada. */
  desfeitasPorForma: Map<string, Dec>;
  /** Σ do que os caixas calcularam nos fechamentos: o dinheiro e as outras formas. */
  calculadoDinheiro: Dec;
  calculadoOutras: Dec;
  /** O dinheiro das vendas canceladas depois (entrou na gaveta; a devolução está em `devolucoesGaveta` ou no cofre). */
  canceladasDinheiro: Dec;
  /** Σ do que cada abertura trouxe do cofre (o fundo menos o que o turno anterior deixou na gaveta). */
  aberturas: Dec;
  reforcos: Dec;
  /** As sangrias do dia e as de fechamento. */
  sangrias: Dec;
  /** O dinheiro devolvido pela gaveta: os estornos em dinheiro das vendas canceladas no caixa e as trocas. */
  devolucoesGaveta: Dec;
  /** O troco dado em dinheiro da gaveta por uma forma que não é o dinheiro (o cheque de 50 numa venda de 45). */
  trocoOutrasFormas: Dec;
  /** Conferido − calculado do dinheiro, pela revisão atual de cada conferência (+ sobra, − quebra). */
  quebraSobra: Dec;
  recebimentosCrediario: Dec;
  /** O que saiu do cofre pelo ERP: o cancelamento pelo cofre e a devolução em dinheiro. */
  devolucoesCofre: Dec;
  /** Σ do fundo de troco das sessões com fechamento (o calculado do Fechamento de caixa o inclui). */
  fundos: Dec;
  /** Σ do que o operador contou a mais ou a menos (digitado − calculado) em todos os fechamentos. */
  diferencaOperador: Dec;
  /** Quantos fechamentos e conferências. */
  fechamentos: number;
  conferencias: number;
}

const novoLivro = (): Livro => ({
  vendasPorForma: new Map(),
  taxaPorForma: new Map(),
  desfeitasPorForma: new Map(),
  calculadoDinheiro: zero(),
  calculadoOutras: zero(),
  canceladasDinheiro: zero(),
  aberturas: zero(),
  reforcos: zero(),
  sangrias: zero(),
  devolucoesGaveta: zero(),
  trocoOutrasFormas: zero(),
  quebraSobra: zero(),
  recebimentosCrediario: zero(),
  devolucoesCofre: zero(),
  fundos: zero(),
  diferencaOperador: zero(),
  fechamentos: 0,
  conferencias: 0,
});
const somarEm = (m: Map<string, Dec>, chave: string, v: Dec | string) =>
  m.set(chave, (m.get(chave) ?? zero()).plus(dec(v)));

const livros = new Map<string, Livro>();
const livroDe = (lojaId: string) => livros.get(lojaId)!;

/** Uma venda do mês, com o que ela é no livro (para a cancelar ou trocar depois). */
interface VendaDoMes {
  v: VendaMassa;
  loja: string;
}

/**
 * Um turno do caixa: os eventos dele (um push só) e o que o caixa calcula no fechamento, como o `ApuracaoCaixa` do PDV
 * (PDV 20.4) e o `calculoDinheiro` do detalhe da sessão: o dinheiro = fundo + vendas em dinheiro (as canceladas
 * também, o estorno sai pela linha dele) − troco dado por outra forma (o do cheque) + reforços − sangrias − estornos
 * em dinheiro − trocas; as outras formas (o vale também), o aprovado das vendas da sessão que não foram canceladas.
 */
class Turno {
  readonly eventos: unknown[] = [];
  readonly sessao: string;
  private din = zero();
  private reforcos = zero();
  private sangrias = zero();
  private saidasGaveta = zero();
  private trocoOutras = zero();
  private readonly outras = new Map<string, { tipo: string; descricao: string; valor: Dec; n: number }>();
  private readonly livro: Livro;

  constructor(
    readonly p: Ponto,
    readonly fundo: string,
    deixado: string,
    extra: Payload = {},
  ) {
    const a = abertura(p, fundo, extra);
    this.sessao = a.sessoes_caixa.id;
    this.eventos.push(evento(p, 'caixa.aberto', a));
    this.livro = livroDe(p.loja);
    // A abertura traz do cofre só o que passa do que o turno anterior deixou na gaveta (F4-B16, decisão 324).
    const transferido = dec(fundo).minus(dec(deixado));
    if (transferido.gt(0)) this.livro.aberturas = this.livro.aberturas.plus(transferido);
    this.livro.fundos = this.livro.fundos.plus(dec(fundo));
  }

  vender(pagamentos: PagamentoTeste[], cliente: string | null = null, parcelas: Payload[] = []): VendaDoMes {
    const v = venda(this.p, this.sessao, pagamentos, cliente);
    v.parcelas_venda = parcelas.map((x) => ({
      id: uuidv7(),
      pagamento_venda_id: v.pagamentos_venda[0]!.id,
      ...x,
    }));
    this.eventos.push(evento(this.p, 'venda.finalizada', v, 3));
    const baixaInterna = pagamentos.every((pg) => pg.tipo === 'consumo_interno');
    for (const pg of pagamentos) {
      if (pg.tipo === 'dinheiro') this.din = this.din.plus(dec(pg.valor));
      else if (pg.tipo !== 'consumo_interno') {
        // O troco que outra forma deu saiu da gaveta em dinheiro (o `valor` do pagamento já vem sem ele).
        const troco = pg.extra?.troco;
        if (typeof troco === 'string') {
          this.trocoOutras = this.trocoOutras.plus(dec(troco));
          this.livro.trocoOutrasFormas = this.livro.trocoOutrasFormas.plus(dec(troco));
        }
        const f = Object.values(F).find((x) => x.id === pg.forma)!;
        const o = this.outras.get(pg.forma) ?? { tipo: f.tipo, descricao: f.descricao, valor: zero(), n: 0 };
        o.valor = o.valor.plus(dec(pg.valor));
        o.n += 1;
        this.outras.set(pg.forma, o);
      }
      if (baixaInterna) continue;
      somarEm(this.livro.vendasPorForma, pg.forma, pg.valor);
      const taxa = pg.extra?.taxa_pct;
      if (typeof taxa === 'string')
        somarEm(this.livro.taxaPorForma, pg.forma, decTexto(dec(pg.valor).times(dec(taxa)).div(100), 2));
    }
    return { v, loja: this.p.loja };
  }

  /** O cancelamento no caixa (nesta sessão), no meio original de cada forma. */
  cancelar(x: VendaDoMes, mesmaSessao = true): void {
    const c = cancelamento(this.p, this.sessao, x.v);
    this.eventos.push(evento(this.p, 'venda.cancelada', c));
    for (const pg of x.v.pagamentos_venda) {
      somarEm(this.livro.vendasPorForma, pg.forma_pagamento_id, dec(pg.valor).neg());
      const taxa = (pg as Payload).taxa_pct;
      if (typeof taxa === 'string')
        somarEm(
          this.livro.taxaPorForma,
          pg.forma_pagamento_id,
          dec(decTexto(dec(pg.valor).times(dec(taxa)).div(100), 2)).neg(),
        );
      if (pg.tipo_forma === 'dinheiro') {
        // O dinheiro entrou na gaveta (a venda) e saiu pela linha `estorno_venda` da gaveta desta sessão.
        this.livro.canceladasDinheiro = this.livro.canceladasDinheiro.plus(dec(pg.valor));
        this.livro.devolucoesGaveta = this.livro.devolucoesGaveta.plus(dec(pg.valor));
        this.saidasGaveta = this.saidasGaveta.plus(dec(pg.valor));
      } else {
        if (!pg.lanca_quitada) somarEm(this.livro.desfeitasPorForma, pg.forma_pagamento_id, pg.valor);
        if (mesmaSessao) {
          // O caixa não conta no fechamento a venda cancelada na própria sessão (o estorno no meio original).
          const o = this.outras.get(pg.forma_pagamento_id)!;
          o.valor = o.valor.minus(dec(pg.valor));
          o.n -= 1;
        }
      }
    }
  }

  trocar(x: VendaDoMes): void {
    this.eventos.push(evento(this.p, 'troca.registrada', trocaEmDinheiro(this.p, this.sessao, x.v)));
    this.livro.devolucoesGaveta = this.livro.devolucoesGaveta.plus(dec('10.00'));
    this.saidasGaveta = this.saidasGaveta.plus(dec('10.00'));
  }

  /** A troca em vale-troca (R$ 10,00, nenhum dinheiro sai): devolve o id do vale, para a venda que o gasta. */
  trocarEmVale(x: VendaDoMes): string {
    const t = trocaEmVale(this.p, this.sessao, x.v);
    this.eventos.push(evento(this.p, 'troca.registrada', t));
    return t.trocas.vale_id!;
  }

  reforco(valor: string, cancelado = false): void {
    const m = movimento(this.p, this.sessao, 'reforco', valor, { quem_retira_nome: 'GERENTE' });
    this.eventos.push(evento(this.p, 'caixa.reforco', sangriaOuReforco(m)));
    if (cancelado) {
      this.eventos.push(evento(this.p, 'caixa.movimento_cancelado', cancelarMovimento(this.p, m.id)));
      return;
    }
    this.reforcos = this.reforcos.plus(dec(valor));
    this.livro.reforcos = this.livro.reforcos.plus(dec(valor));
  }

  sangria(valor: string): void {
    const m = movimento(this.p, this.sessao, 'sangria', valor, { quem_retira_nome: 'MARIA' });
    this.eventos.push(evento(this.p, 'caixa.sangria', sangriaOuReforco(m)));
    this.sangrias = this.sangrias.plus(dec(valor));
    this.livro.sangrias = this.livro.sangrias.plus(dec(valor));
  }

  /** O dinheiro que o caixa calcula (o mesmo `esperado` do detalhe da sessão na nuvem). */
  dinheiroCalculado(): string {
    return txt(
      dec(this.fundo)
        .plus(this.din)
        .minus(this.trocoOutras)
        .plus(this.reforcos)
        .minus(this.sangrias)
        .minus(this.saidasGaveta),
    );
  }

  /**
   * Fecha o turno e manda o push. `diferenca` é o que o operador contou a mais (+) ou a menos (−) no dinheiro; no
   * fechamento que zera o caixa, a sangria de fechamento leva ao cofre o que ele contou. Devolve o dinheiro contado
   * (o `valor_caixa` da troca de turno) e as formas do fechamento.
   */
  async fechar(tipo: 'fechamento' | 'troca_turno', diferenca = '0.00') {
    const calculado = this.dinheiroCalculado();
    const digitado = txt(dec(calculado).plus(dec(diferenca)));
    const formas: FormaContada[] = [
      { forma: F.dinheiro.id, tipo: 'dinheiro', descricao: 'Dinheiro', calculado, digitado },
      ...[...this.outras]
        .filter(([, o]) => o.n > 0)
        .map(([forma, o]) => ({
          forma,
          tipo: o.tipo,
          descricao: o.descricao,
          calculado: txt(o.valor),
          digitado: txt(o.valor),
          quantidade: o.n,
        })),
    ];
    this.eventos.push(
      evento(
        this.p,
        'caixa.fechado',
        fechamento(this.p, this.sessao, {
          tipo,
          sangria: tipo === 'fechamento' ? digitado : '0.00',
          valorCaixa: tipo === 'troca_turno' ? digitado : '0.00',
          formas,
        }),
      ),
    );
    if (tipo === 'fechamento') this.livro.sangrias = this.livro.sangrias.plus(dec(digitado));
    this.livro.fechamentos += 1;
    this.livro.calculadoDinheiro = this.livro.calculadoDinheiro.plus(dec(calculado));
    for (const f of formas.slice(1))
      this.livro.calculadoOutras = this.livro.calculadoOutras.plus(dec(f.calculado));
    this.livro.diferencaOperador = this.livro.diferencaOperador.plus(dec(diferenca));
    await pushOk(this.p, this.eventos);
    return { digitado, formas };
  }
}

/**
 * A conferência do gerente pela rota do ERP (`POST /sessoes-caixa/:id/conferir`): o dinheiro pelo `dinheiro` dado, as
 * outras formas pelo calculado. Confere antes que o calculado do caixa é o mesmo da nuvem (sem o aviso
 * `calculo_divergente`). Soma no livro a diferença do dinheiro (só a revisão atual vale: `revisao` tira a anterior).
 */
async function conferir(lojaId: string, sessao: string, dinheiro: string, revisao = false): Promise<void> {
  const d = await amb.http().get(`/api/sessoes-caixa/${sessao}`).set(bearer());
  expect(d.status, JSON.stringify(d.body)).toBe(200);
  const detalhe = d.body as SessaoCaixaDetalhe & { avisosConferencia: { codigo: string }[] };
  expect(detalhe.avisosConferencia.map((a) => a.codigo)).not.toContain('calculo_divergente');
  const formaDinheiro = detalhe.formas.find((f) => f.tipoForma === 'dinheiro')!;
  expect(detalhe.calculoDinheiro.esperado).toBe(formaDinheiro.valorCalculado);
  const livro = livroDe(lojaId);
  if (revisao) {
    const anterior = detalhe.conferencia!.formas.find(
      (f) => f.formaPagamentoId === formaDinheiro.formaPagamentoId,
    )!;
    livro.quebraSobra = livro.quebraSobra.minus(dec(anterior.diferenca));
  } else livro.conferencias += 1;
  const r = await amb
    .http()
    .post(`/api/sessoes-caixa/${sessao}/conferir`)
    .set(bearer())
    .send({
      versao: detalhe.conferencia?.versao ?? null,
      formas: detalhe.formas.map((f) => ({
        formaPagamentoId: f.formaPagamentoId,
        valorConferido: f.tipoForma === 'dinheiro' ? dinheiro : f.valorCalculado,
      })),
      observacao: '',
    });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  livro.quebraSobra = livro.quebraSobra.plus(dec(dinheiro).minus(dec(formaDinheiro.valorCalculado)));
}

const emDinheiro = (valor: string, recebido?: string): PagamentoTeste => ({
  forma: F.dinheiro.id,
  tipo: 'dinheiro',
  valor,
  ...(recebido
    ? { extra: { valor_recebido: recebido, troco: txt(dec(recebido).minus(dec(valor))) } }
    : { extra: { valor_recebido: valor } }),
});
const emPix = (valor: string): PagamentoTeste => ({ forma: F.pix.id, tipo: 'pix', valor });
const noDebito = (valor: string): PagamentoTeste => ({
  forma: F.debito.id,
  tipo: 'cartao_debito',
  valor,
  extra: { nsu: '654321', bandeira_nome: 'VISA', taxa_pct: '1.9900' },
});
const noCreditoAVista = (valor: string): PagamentoTeste => ({
  forma: F.creditoVista.id,
  tipo: 'cartao_credito',
  valor,
  extra: { nsu: '223344', bandeira_nome: 'VISA', taxa_pct: '2.9900', parcelas: 1 },
});
const noCredito3x = (valor: string): PagamentoTeste => ({
  forma: F.credito.id,
  tipo: 'cartao_credito',
  valor,
  extra: { nsu: '123456', bandeira_nome: 'MASTERCARD', taxa_pct: '3.4900', parcelas: 3 },
});
/** O vale-alimentação e o vale-refeição na maquininha, com a taxa do emissor (como o cartão). */
const noValeAlimentacao = (valor: string): PagamentoTeste => ({
  forma: F.valeAlimentacao.id,
  tipo: 'vale_alimentacao',
  valor,
  extra: { nsu: '445566', bandeira_nome: 'ALELO', taxa_pct: '5.0000' },
});
const noValeRefeicao = (valor: string): PagamentoTeste => ({
  forma: F.valeRefeicao.id,
  tipo: 'vale_refeicao',
  valor,
  extra: { nsu: '778899', bandeira_nome: 'SODEXO', taxa_pct: '4.5000' },
});
const naCaderneta = (valor: string, pessoa: string, parcelas: number): PagamentoTeste => ({
  forma: F.caderneta.id,
  tipo: 'crediario',
  valor,
  extra: { pessoa_id: pessoa, parcelas },
});
const naContaDoFuncionario = (valor: string): PagamentoTeste => ({
  forma: F.creditoFuncionario.id,
  tipo: 'credito_funcionario',
  valor,
  extra: { pessoa_id: funcionario, parcelas: 1 },
});
/** O pagamento com o vale-troca (a venda v3, F3-B42): a utilização do vale é gravada pelo push. */
const comVale = (valeId: string, valor: string): PagamentoTeste => ({
  forma: F.vale.id,
  tipo: 'vale',
  valor,
  extra: { vale_id: valeId },
});
/** O cheque maior que a venda: o `valor` é o da venda e o troco saiu da gaveta em dinheiro. */
const noCheque = (valor: string, recebido: string): PagamentoTeste => ({
  forma: F.cheque.id,
  tipo: 'cheque',
  valor,
  extra: { valor_recebido: recebido, troco: txt(dec(recebido).minus(dec(valor))) },
});
const emAvarias = (valor: string): PagamentoTeste => ({
  forma: F.avarias.id,
  tipo: 'consumo_interno',
  valor,
});

/** As parcelas da caderneta que o caixa manda (PDV 16.8): a cada 30 dias a partir do dia, a sobra na primeira. */
function parcelasCaderneta(dia: string, valor: string, n: number): Payload[] {
  const base = dec(valor).div(n).toDecimalPlaces(2, 1);
  const sobra = dec(valor).minus(base.times(n));
  return Array.from({ length: n }, (_, k) => ({
    numero: k + 1,
    vencimento: somarDias(dia, 30 * (k + 1)),
    valor: txt(k === 0 ? base.plus(sobra) : base),
  }));
}

/** O relógio de um turno: o dia às 8h da manhã em Brasília (11h UTC) ou, no turno B, às 15h (18h UTC). */
const relogioDo = (dia: string, turnoB = false) => Date.parse(`${dia}T${turnoB ? '18' : '11'}:00:00Z`);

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

const massa = {} as {
  /** As vendas em caderneta da loja (para os recebimentos). */
  cadernetas: { v: VendaMassa; dia: string }[];
  /** A venda em dinheiro do Caixa 01 que o ERP cancela pelo cofre. */
  paraCancelarNoErp: VendaDoMes;
  /** Os vale-trocas gastos nas vendas do mês (a utilização de cada um é a contrapartida do Vale Compra). */
  vales: string[];
};

beforeAll(async () => {
  amb = await criarAmbiente({ env: { DASHBOARD_CACHE_MS: '0' } });
  emp = await amb.criarEmpresa();
  await consultar(amb.bancoControle, 'update empresas set limite_terminais = 60 where codigo = $1', [
    emp.codigo,
  ]);
  loja = await criarLoja(emp.nomeBanco, 1, 'Loja 1 - Centro');
  treino = await criarLoja(emp.nomeBanco, 2, 'Loja Treino');
  await consultar(emp.nomeBanco, 'update lojas set treino = true where id = $1', [treino]);
  livros.set(loja, novoLivro());
  livros.set(treino, novoLivro());
  tokenAdmin = await amb.entrar(emp.codigo, 'admin', emp.senha);
  operador = await idDe("select id from usuarios where login = 'admin'");
  [hoje] = (
    await consultar<{ hoje: string }>(
      emp.nomeBanco,
      'select (now() at time zone fuso_horario)::date::text as hoje from lojas where id = $1',
      [loja],
    )
  ).map((r) => r.hoje) as [string];
  inicio = somarDias(hoje, -DIAS);
  const forma = async (chave: keyof typeof F, descricao: string) => {
    const [f] = await consultar<{ id: string; tipo: string }>(
      emp.nomeBanco,
      'select id, tipo_forma as tipo from formas_pagamento where descricao = $1 and excluido_em is null',
      [descricao],
    );
    F[chave] = { id: f!.id, tipo: f!.tipo, descricao };
  };
  await forma('dinheiro', 'Dinheiro');
  await forma('pix', 'PIX');
  await forma('debito', 'Cartão de Débito');
  await forma('creditoVista', 'Cartão de Crédito');
  await forma('credito', 'Cartão de Crédito Parcelado');
  await forma('valeAlimentacao', 'Vale Alimentação');
  await forma('valeRefeicao', 'Vale Refeição');
  await forma('caderneta', 'Caderneta');
  await forma('creditoFuncionario', 'Crédito Funcionário');
  await forma('vale', 'Vale Compra');
  await forma('boleto', 'Boleto');
  await forma('avarias', 'Avarias');
  const planoVendas = await idDe("select id from planos_contas where chave_sistema = 'vendas_pdv'");
  // O "Cheque" com "Dá troco" (em aberto: o banco compensa depois), em todas as lojas.
  const cheque = await idDe(
    `insert into formas_pagamento (descricao, tipo_forma, meio_pagamento_fiscal, integracao, lanca_quitada,
                                   permite_troco, plano_contas_id)
       values ('Cheque', 'cheque', '02', 'nenhuma', false, true, $1) returning id`,
    [planoVendas],
  );
  await consultar(
    emp.nomeBanco,
    'insert into formas_pagamento_lojas (forma_pagamento_id, loja_id) values ($1, null)',
    [cheque],
  );
  F.cheque = { id: cheque, tipo: 'cheque', descricao: 'Cheque' };
  // A "Avarias" e o VA/VR nascem inativos no seed (O9a): a loja do mês aceita todos.
  await consultar(emp.nomeBanco, 'update formas_pagamento set ativa = true where id = any($1::uuid[])', [
    [F.avarias.id, F.valeAlimentacao.id, F.valeRefeicao.id],
  ]);
  await consultar(
    emp.nomeBanco,
    'update formas_pagamento set plano_contas_id = $1 where id = any($2::uuid[])',
    [
      planoVendas,
      Object.entries(F)
        .filter(([k]) => !['vale', 'avarias', 'cheque'].includes(k))
        .map(([, f]) => f.id),
    ],
  );
  const conta = (descricao: string, tipo: string, lojaId: string | null, saldo = '0.00', chave?: string) =>
    idDe(
      `insert into contas_correntes (descricao, tipo, loja_id, banco_codigo, data_saldo, saldo_inicial, saldo_atual,
                                     chave_sistema)
         values ($1, $2, $3, $4, '2020-01-01', $5, $5, $6) returning id`,
      [descricao, tipo, lojaId, tipo === 'caixa' ? null : '001', saldo, chave ?? null],
    );
  C.adquirente = await conta('Adquirente do cartão', 'adquirente', null);
  C.banco = await conta('Banco do PIX', 'conta_corrente', null);
  C.cofre = await conta('Cofre da Loja 1', 'caixa', loja, SALDO_INICIAL_COFRE);
  C.caixaLoja = await conta('Caixa – Loja 1', 'caixa', loja, '0.00', `caixa_loja:${loja}`);
  C.cofreTreino = await conta('Cofre da Loja Treino', 'caixa', treino, SALDO_INICIAL_COFRE_TREINO);
  C.caixaTreino = await conta('Caixa – Loja Treino', 'caixa', treino, '0.00', `caixa_loja:${treino}`);
  await consultar(
    emp.nomeBanco,
    'update formas_pagamento set conta_corrente_id = $1 where id = any($2::uuid[])',
    [C.adquirente, [F.debito.id, F.creditoVista.id, F.credito.id, F.valeAlimentacao.id, F.valeRefeicao.id]],
  );
  await consultar(
    emp.nomeBanco,
    'update formas_pagamento set conta_corrente_id = $1 where id = any($2::uuid[])',
    [C.banco, [F.pix.id, F.cheque.id]],
  );
  await consultar(emp.nomeBanco, 'insert into caixas (loja_id, numero, sistema) values ($1, 0, true)', [
    loja,
  ]);
  clienteA = await idDe(
    "insert into pessoas (nome, tipo, limite_compras) values ('Cliente A do Mês', 'PF', 5000) returning id",
  );
  clienteB = await idDe(
    "insert into pessoas (nome, tipo, limite_compras) values ('Cliente B do Mês', 'PF', 5000) returning id",
  );
  funcionario = await idDe(
    "insert into pessoas (nome, tipo, limite_compras) values ('Funcionário do Mês', 'PF', 5000) returning id",
  );
  const un = await idDe("select id from unidades_medida where sigla = 'UN' and excluido_em is null");
  const r = await amb
    .http()
    .post('/api/produtos')
    .set(bearer())
    .send({ nome: 'CERVEJA F4B20', unidadeId: un, precoVenda: '10', precoCusto: '4' });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  produto = r.body.id as string;
  for (const l of [loja, treino]) {
    const estoque = await idDe('select estoque_id as id from lojas where id = $1', [l]);
    const acerto = await amb
      .http()
      .post('/api/acertos')
      .set(bearer())
      .send({
        estoqueId: estoque,
        tipoAjuste: 'entrada',
        dataContagem: new Date(relogioDo(somarDias(inicio, -1))).toISOString(),
        motivo: 'Saldo inicial',
        itens: [{ produtoId: produto, quantidade: '100000', custoUnitario: '4' }],
      });
    expect(acerto.status, JSON.stringify(acerto.body)).toBe(201);
    const ef = await amb
      .http()
      .post(`/api/acertos/${acerto.body.id}/efetivar`)
      .set(bearer())
      .send({ versao: acerto.body.versao });
    expect(ef.status, JSON.stringify(ef.body)).toBe(200);
  }
  for (const [l, cofre] of [
    [loja, C.cofre],
    [treino, C.cofreTreino],
  ] as const)
    await consultar(
      emp.nomeBanco,
      "insert into configuracoes (escopo, loja_id, chave, valor) values ('loja', $1, 'financeiro.conta_destino_sangria', to_jsonb($2::text))",
      [l, cofre],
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

describe('o mês simulado, com a integração online', () => {
  it('30 dias de dois caixas, a loja de treino ao lado, e o ERP no dia seguinte', async () => {
    const p1 = await novoPonto();
    const p2 = await novoPonto();
    const p3 = await novoPonto({ id: treino, codigo: 2 });
    massa.cadernetas = [];
    massa.vales = [];
    let deixadoP2 = '0.00';
    let anteriorDinheiroP1: VendaDoMes | null = null;
    for (let i = 0; i < DIAS; i++) {
      const dia = somarDias(inicio, i);
      for (const p of [p1, p2, p3]) {
        p.dia = dia;
        p.relogio = relogioDo(dia);
      }

      // ---- Caixa 01: o turno A (o dia anterior zerou o caixa: os R$ 100,00 vêm todos do cofre).
      const a = new Turno(p1, '100.00', '0.00');
      const centavos = (n: number) => txt(dec(n).div(100));
      const v1 = a.vender([
        i % 2 === 0
          ? emDinheiro(centavos(2000 + 50 * i), centavos((Math.floor((2000 + 50 * i) / 1000) + 1) * 1000))
          : emDinheiro(centavos(2000 + 50 * i)),
      ]);
      a.vender([emPix(centavos(1500 + 100 * (i % 5)))]);
      a.vender([noDebito(centavos(2500 + 100 * (i % 4)))]);
      a.vender([noCredito3x(centavos(9000 + 100 * i + 1))]);
      if (i % 3 === 0) {
        const valor = '40.00';
        const x = a.vender([naCaderneta(valor, clienteA, 2)], clienteA, parcelasCaderneta(dia, valor, 2));
        massa.cadernetas.push({ v: x.v, dia });
      }
      if (i % 5 === 0) a.vender([emAvarias('10.00')]);
      if (i % 4 === 1) a.vender([noValeAlimentacao(centavos(3200 + 10 * i))]);
      if (i % 8 === 6)
        a.vender([naContaDoFuncionario('35.00')], funcionario, parcelasCaderneta(dia, '35.00', 1));
      if (i % 10 === 4) {
        // A troca em vale-troca e o vale gasto logo depois, numa venda paga em parte com ele e em parte em dinheiro.
        const vale = a.trocarEmVale(v1);
        massa.vales.push(vale);
        a.vender([comVale(vale, '10.00'), emDinheiro('6.00')]);
      }
      if (i % 4 === 2) a.vender([emDinheiro('12.00'), emPix('8.00')]);
      // Os cancelamentos no caixa, na mesma sessão, um meio por dia.
      const cancelar = [
        () => a.vender([emDinheiro('10.00')]),
        () => a.vender([emPix('11.00')]),
        () => a.vender([noDebito('13.00')]),
        () => a.vender([naCaderneta('30.00', clienteA, 1)], clienteA, parcelasCaderneta(dia, '30.00', 1)),
      ][i % 4]!();
      a.cancelar(cancelar);
      // O cancelamento de uma venda em dinheiro do dia anterior (a linha sai da gaveta de hoje).
      if (i === 10 && anteriorDinheiroP1) a.cancelar(anteriorDinheiroP1, false);
      if (i % 6 === 5) a.trocar(v1);
      if (i % 7 === 0) a.reforco('30.00');
      if (i === 14) a.reforco('25.00', true);
      if (i % 2 === 1) a.sangria('40.00');
      if (i === 20) massa.paraCancelarNoErp = v1;
      else if (i === 9) anteriorDinheiroP1 = v1;

      let fechaP1: Turno = a;
      if (i % 3 === 1) {
        // A troca de turno: o dinheiro fica na gaveta; o turno B abre com ele (e às vezes mais R$ 20,00 do cofre).
        const { digitado } = await a.fechar('troca_turno');
        p1.relogio = relogioDo(dia, true);
        const fundoB = i % 6 === 1 ? txt(dec(digitado).plus(20)) : digitado;
        const b = new Turno(p1, fundoB, digitado, {
          sessao_anterior_id: a.sessao,
          valor_recebido_anterior: digitado,
          diferenca_recebimento: '0.00',
        });
        b.vender([emDinheiro('18.00', '20.00')]);
        b.vender([noDebito('22.00')]);
        fechaP1 = b;
      }
      // O fechamento que zera o caixa: a quebra (−5,00) ou a sobra (+3,00) do que o operador contou.
      const diferenca = i % 5 === 2 ? '-5.00' : i % 7 === 3 ? '3.00' : '0.00';
      const { digitado } = await fechaP1.fechar('fechamento', diferenca);
      if (i === 12) {
        // A conferência refeita: primeiro com R$ 4,00 a menos que a contagem; depois, pela contagem.
        await conferir(loja, fechaP1.sessao, txt(dec(digitado).minus(4)));
        await conferir(loja, fechaP1.sessao, digitado, true);
      } else await conferir(loja, fechaP1.sessao, digitado);

      // ---- Caixa 02: depois de um dia zerado, R$ 50,00 do cofre; depois de uma troca de turno, o que ficou na gaveta
      // (e, um dia em quatro, R$ 10,00 a mais do cofre).
      const fundo2 = deixadoP2 === '0.00' ? '50.00' : i % 4 === 0 ? txt(dec(deixadoP2).plus(10)) : deixadoP2;
      const s2 = new Turno(p2, fundo2, deixadoP2);
      s2.vender([emDinheiro(centavos(1600 + 25 * i), '50.00')]);
      s2.vender([emPix('9.00')]);
      s2.vender([noDebito('14.00')]);
      if (i % 2 === 0) s2.vender([noCredito3x('60.00')]);
      if (i % 3 === 0) s2.vender([noCreditoAVista('55.00')]);
      if (i % 6 === 0) s2.vender([noValeRefeicao('27.50')]);
      // O cheque de R$ 50,00 numa venda de R$ 45,00: os R$ 5,00 de troco saem da gaveta em dinheiro.
      if (i % 7 === 2) s2.vender([noCheque('45.00', '50.00')]);
      if (i % 5 === 1) {
        const x = s2.vender(
          [naCaderneta('24.00', clienteB, 3)],
          clienteB,
          parcelasCaderneta(dia, '24.00', 3),
        );
        massa.cadernetas.push({ v: x.v, dia });
      }
      if (i % 5 === 3) s2.cancelar(s2.vender([emDinheiro('7.00')]));
      if (i % 3 === 2) s2.sangria('25.00');
      if (i % 2 === 1) {
        const { digitado: ficou } = await s2.fechar('troca_turno');
        deixadoP2 = ficou;
      } else {
        const dif = i % 8 === 4 ? '-2.00' : '0.00';
        const { digitado: contado } = await s2.fechar('fechamento', dif);
        await conferir(loja, s2.sessao, contado);
        deixadoP2 = '0.00';
      }

      // ---- A loja de treino, um dia em cinco.
      if (i % 5 === 0) {
        const t = new Turno(p3, '30.00', '0.00');
        t.vender([emDinheiro('50.00')]);
        t.vender([emPix('20.00')]);
        t.vender([noDebito('30.00')]);
        t.sangria('20.00');
        const dif = i === 10 ? '-1.00' : '0.00';
        const { digitado: contado } = await t.fechar('fechamento', dif);
        await conferir(treino, t.sessao, contado);
      }
    }

    // ---- Hoje, no ERP (o dia da conferência do mês).
    const l = livroDe(loja);
    await finalizarNoErp({
      itens: [{ produtoId: produto, quantidade: '5' }],
      pagamentos: [{ formaPagamentoId: F.dinheiro.id, valor: '50.00' }],
    });
    await finalizarNoErp({
      itens: [{ produtoId: produto, quantidade: '3' }],
      pagamentos: [{ formaPagamentoId: F.pix.id, valor: ERP_PIX }],
    });
    // O boleto (a forma que o caixa não oferece) em duas parcelas, para o cliente da venda.
    await finalizarNoErp({
      clienteId: clienteB,
      itens: [{ produtoId: produto, quantidade: '6' }],
      pagamentos: [{ formaPagamentoId: F.boleto.id, valor: ERP_BOLETO, parcelas: 2 }],
    });
    somarEm(l.vendasPorForma, F.dinheiro.id, '50.00');
    somarEm(l.vendasPorForma, F.pix.id, ERP_PIX);
    somarEm(l.vendasPorForma, F.boleto.id, ERP_BOLETO);
    // A venda do ERP devolvida em parte em dinheiro: a devolução sai do cofre (a conta padrão, o destino da sangria).
    const devolvida = await finalizarNoErp({
      itens: [{ produtoId: produto, quantidade: '4' }],
      pagamentos: [{ formaPagamentoId: F.dinheiro.id, valor: '40.00' }],
    });
    somarEm(l.vendasPorForma, F.dinheiro.id, '40.00');
    const item = await idDe(
      'select id from itens_venda where venda_id = $1 and excluido_em is null order by sequencia limit 1',
      [devolvida],
    );
    const dev = await amb
      .http()
      .post(`/api/vendas/${devolvida}/devolucoes`)
      .set(bearer())
      .send({
        id: uuidv7(),
        motivo: 'Cliente devolveu parte da compra',
        resolucao: 'dinheiro',
        itens: [{ itemVendaId: item, quantidade: '2' }],
      });
    expect(dev.status, JSON.stringify(dev.body)).toBe(200);
    l.devolucoesCofre = l.devolucoesCofre.plus(dec('20.00'));
    // O cancelamento pelo ERP da venda em dinheiro do Caixa 01 (sessão fechada): o dinheiro devolvido sai do cofre.
    await terminalEmDia(p1);
    const alvo = massa.paraCancelarNoErp.v;
    const cErp = await amb.http().post(`/api/vendas/${alvo.vendas.id}/cancelar`).set(bearer()).send({
      motivo: 'Cliente desistiu da compra na loja',
      confirmarAvisos: true,
      formaDevolucao: 'dinheiro_cofre',
    });
    expect(cErp.status, JSON.stringify(cErp.body)).toBe(200);
    const valorAlvo = alvo.pagamentos_venda[0]!.valor;
    somarEm(l.vendasPorForma, F.dinheiro.id, dec(valorAlvo).neg());
    l.canceladasDinheiro = l.canceladasDinheiro.plus(dec(valorAlvo));
    l.devolucoesCofre = l.devolucoesCofre.plus(dec(valorAlvo));

    // Os recebimentos de crediário em dinheiro: a baixa da 1ª parcela de três cadernetas, no meio do mês, na "Caixa –
    // loja" (Contas a receber › Baixar, o núcleo do F4-B3/F4-B8).
    for (const [n, x] of massa.cadernetas.slice(0, 3).entries()) {
      const [parcela] = await consultar<{ id: string; valor: string }>(
        emp.nomeBanco,
        `select p.id, p.valor::text as valor from parcelas_financeiras p
          where p.pagamento_venda_id = $1 order by p.numero limit 1`,
        [x.v.pagamentos_venda[0]!.id],
      );
      const b = await amb
        .http()
        .post(`/api/contas-receber/parcelas/${parcela!.id}/baixar`)
        .set(bearer())
        .send({
          dataPagamento: somarDias(inicio, 15 + 5 * n),
          valorPago: parcela!.valor,
          contaCorrenteId: C.caixaLoja,
          formaPagamentoId: F.dinheiro.id,
        });
      expect(b.status, JSON.stringify(b.body)).toBe(201);
      l.recebimentosCrediario = l.recebimentosCrediario.plus(dec(parcela!.valor));
    }
    // Nada ficou pendente no financeiro (o cadastro está completo: a pendência seria defeito).
    const pendentes = await consultar<Payload>(
      emp.nomeBanco,
      `select chave_deduplicacao, dados from alertas
        where tipo = 'FINANCEIRO_PENDENTE' and resolvido_em is null and excluido_em is null`,
    );
    expect(pendentes).toEqual([]);
  }, 240_000);
});

/** Um número de dinheiro do banco (texto) em decimal. */
const D = (v: string | null | undefined) => dec(v ?? '0');
const parcelaValida = `exists (select 1 from parcelas_financeiras p
                                where p.conta_id = c.id and p.excluido_em is null and p.situacao <> 'cancelada')`;

/**
 * O fim dos períodos das conferências: o dia seguinte ao `hoje` lido no começo (nada é gravado depois dele). Folga para a
 * rodada que passa da meia-noite da loja: as vendas do ERP, a devolução e o cancelamento pelo cofre pegam o dia na hora
 * da chamada e cairiam fora de um período que terminasse no `hoje` do começo.
 */
const ATE = () => somarDias(hoje, 1);

async function extrato(conta: string): Promise<ExtratoContaCorrente> {
  const r = await amb
    .http()
    .get(`/api/contas-correntes/${conta}/extrato`)
    .query({ inicio: somarDias(inicio, -1), fim: ATE() })
    .set(bearer());
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body as ExtratoContaCorrente;
}

/**
 * As linhas do extrato separadas pelo documento de origem (a baixa pela conta a pagar ou a receber e a origem dela; a
 * conta a pagar da sessão é o troco dado por outra forma; a transferência do caixa pelo tipo do movimento do caixa),
 * somadas com sinal.
 */
async function termosDoExtrato(conta: string) {
  const e = await extrato(conta);
  const contas = new Map(
    (
      await consultar<{ id: string; tipo: string; origem: string; forma: string | null }>(
        emp.nomeBanco,
        'select id, tipo, origem, forma_pagamento_id as forma from contas_financeiras where excluido_em is null',
      )
    ).map((c) => [c.id, c]),
  );
  const movimentos = new Map(
    (
      await consultar<{ id: string; tipo: string }>(emp.nomeBanco, 'select id, tipo from movimentos_caixa')
    ).map((m) => [m.id, m.tipo]),
  );
  const termos = new Map<string, Dec>();
  for (const l of e.linhas) {
    expect(l.foraDoSaldo).toBe(false);
    let termo: string = l.origem;
    if (l.contaFinanceiraId) {
      const c = contas.get(l.contaFinanceiraId)!;
      termo =
        c.origem === 'venda' && c.forma === F.caderneta.id
          ? 'recebimento_crediario'
          : c.origem === 'sessao_caixa' && c.tipo === 'pagar'
            ? 'troco_outra_forma'
            : c.origem;
    } else if (l.origemId && movimentos.has(l.origemId)) termo = movimentos.get(l.origemId)!;
    somarEm(termos, termo, l.valor);
  }
  return { e, termo: (t: string) => txt(termos.get(t) ?? zero()), termos };
}

/** O total de vendas de cada forma da loja pelo financeiro (o item (a)), para os relatórios do item (c). */
const financeiroPorForma = new Map<string, Dec>();
/**
 * O pago com vale na loja (o item (a)): a exceção explícita das igualdades, já que o vale conta no relatório e não gera
 * conta a receber (relatório − vale = financeiro; a contrapartida é o saldo do vale, F4-Q9 = D302).
 */
let valeDaLoja = zero();
/** Os termos da "Caixa – loja" da loja (o item (b)), para o Fechamento de caixa do item (c). */
let termosCaixaLoja: (t: string) => string;

/** Os termos da "Caixa – loja" (a fórmula do item (b)); outro documento na conta seria defeito. */
const TERMOS_CAIXA_LOJA = [
  'abertura',
  'sessao_caixa',
  'troco_outra_forma',
  'venda',
  'recebimento_crediario',
  'reforco',
  'sangria',
  'sangria_fechamento',
  'estorno_venda',
  'devolucao',
  'fechamento_caixa',
];

describe('o fechamento do mês (F4-B20)', () => {
  it('(a) vendas por forma pela condição dos relatórios = contas a receber geradas − desfeitas − estorno_venda (− o vale)', async () => {
    const c = await conectar(emp.nomeBanco);
    try {
      const db = drizzle(c as unknown as NodePgClient) as unknown as DbEmpresa;
      for (const l of [loja, treino]) {
        // O lado dos relatórios: os pagamentos que contam das vendas que contam (`VENDA_CONTA` já tira a baixa interna).
        const { rows: relatorio } = await db.execute<{ forma: string; total: string }>(sql`
          select pv.forma_pagamento_id as forma, sum(pv.valor)::text as total
            from pagamentos_venda pv join vendas v on v.id = pv.venda_id
           where ${VENDA_CONTA} and ${PAGAMENTO_CONTA} and v.loja_id = ${l}
           group by 1`);
        // O lado do financeiro, por forma: as contas a receber da venda (por venda ou consolidadas por sessão), as que o
        // cancelamento desfez (todas as parcelas canceladas) e os `estorno_venda` (a devolução da venda consolidada).
        const financeiro = await consultar<{
          forma: string;
          receber: string;
          desfeitas: string;
          estornos: string;
        }>(
          emp.nomeBanco,
          `select c.forma_pagamento_id as forma,
                  coalesce(sum(c.valor_total) filter (where c.tipo = 'receber' and c.origem in ('venda', 'sessao_caixa')
                                                        and ${parcelaValida}), 0)::text as receber,
                  coalesce(sum(c.valor_total) filter (where c.tipo = 'receber' and c.origem in ('venda', 'sessao_caixa')
                                                        and not ${parcelaValida}), 0)::text as desfeitas,
                  coalesce(sum(c.valor_total) filter (where c.tipo = 'pagar' and c.origem = 'estorno_venda'
                                                        and ${parcelaValida}), 0)::text as estornos
             from contas_financeiras c
            where c.loja_id = $1 and c.excluido_em is null and c.forma_pagamento_id is not null
            group by 1`,
          [l],
        );
        const livro = livroDe(l);
        const formas = new Set([...relatorio.map((r) => r.forma), ...financeiro.map((f) => f.forma)]);
        expect(formas.size).toBeGreaterThan(0);
        for (const forma of formas) {
          const rel = D(relatorio.find((r) => r.forma === forma)?.total);
          const f = financeiro.find((x) => x.forma === forma);
          const liquido = D(f?.receber).minus(D(f?.estornos));
          if (l === loja) financeiroPorForma.set(forma, liquido);
          const esperado = txt(livro.vendasPorForma.get(forma) ?? zero());
          // O relatório, o financeiro e o livro, com o mesmo valor de 2 casas em cada forma; no vale, o financeiro é
          // zero (a exceção: a parte paga com vale não gera conta a receber).
          expect({ forma, relatorio: txt(rel), financeiro: txt(liquido) }).toEqual({
            forma,
            relatorio: esperado,
            financeiro: forma === F.vale.id ? '0.00' : esperado,
          });
          // As contas desfeitas são as das vendas a prazo canceladas no caixa (a venda quitada consolidada não se desfaz:
          // o cancelamento dela é o `estorno_venda`).
          expect({ forma, desfeitas: txt(D(f?.desfeitas)) }).toEqual({
            forma,
            desfeitas: txt(livro.desfeitasPorForma.get(forma) ?? zero()),
          });
        }
        // Toda conta desfeita é de venda cancelada.
        const [soltas] = await consultar<{ n: number }>(
          emp.nomeBanco,
          `select count(*)::int as n from contas_financeiras c join vendas v on v.id = c.venda_id
            where c.loja_id = $1 and c.origem = 'venda' and not ${parcelaValida} and v.status <> 'cancelada'`,
          [l],
        );
        expect(soltas!.n).toBe(0);
        // Σ relatório − vale = Σ financeiro: o vale é a única forma que conta nas vendas sem conta a receber.
        const vale = D(relatorio.find((r) => r.forma === F.vale.id)?.total);
        expect(txt(relatorio.reduce((a, r) => a.plus(D(r.total)), zero()).minus(vale))).toBe(
          txt(financeiro.reduce((a, x) => a.plus(D(x.receber)).minus(D(x.estornos)), zero())),
        );
        if (l === loja) valeDaLoja = vale;
      }
      // A contrapartida do vale: a utilização gravada nos vale-trocas do mês, pelas vendas que os gastaram (o push grava
      // a utilização negativa), e o saldo deles zerado.
      expect(valeDaLoja.gt(0)).toBe(true);
      const [usos] = await consultar<{ utilizado: string; saldo: string; n: number }>(
        emp.nomeBanco,
        `select coalesce(-sum(mv.valor) filter (where mv.tipo = 'utilizacao'), 0)::text as utilizado,
                (select coalesce(sum(saldo), 0)::text from vales where id = any($1::uuid[])) as saldo,
                count(distinct mv.venda_id)::int as n
           from movimentos_vale mv where mv.vale_id = any($1::uuid[])`,
        [massa.vales],
      );
      expect(usos).toEqual({ utilizado: txt(valeDaLoja), saldo: '0.00', n: massa.vales.length });
      // E nenhuma conta na forma vale (nem a receber, nem a pagar).
      const [contasVale] = await consultar<{ n: number }>(
        emp.nomeBanco,
        'select count(*)::int as n from contas_financeiras where forma_pagamento_id = $1 and excluido_em is null',
        [F.vale.id],
      );
      expect(contasVale!.n).toBe(0);
      // A baixa interna fica fora das vendas: vira a conta a pagar pelo custo (1 un. × R$ 4,00 em cada uma das 6).
      const [interna] = await consultar<{ n: number; total: string; receber: number }>(
        emp.nomeBanco,
        `select count(*) filter (where c.origem = 'baixa_interna')::int as n,
                coalesce(sum(c.valor_total) filter (where c.origem = 'baixa_interna'), 0)::text as total,
                count(*) filter (where c.tipo = 'receber' and c.forma_pagamento_id = $2)::int as receber
           from contas_financeiras c where c.loja_id = $1 and c.excluido_em is null`,
        [loja, F.avarias.id],
      );
      expect(interna).toEqual({ n: 6, total: '24.00', receber: 0 });
    } finally {
      await c.end();
    }
  });

  it('(b) a "Caixa – loja" e o cofre: o saldo termo a termo pelo extrato', async () => {
    for (const [l, caixa, cofre, inicialCofre, erpDinheiro] of [
      [loja, C.caixaLoja, C.cofre, SALDO_INICIAL_COFRE, ERP_DINHEIRO],
      [treino, C.caixaTreino, C.cofreTreino, SALDO_INICIAL_COFRE_TREINO, '0.00'],
    ] as const) {
      const livro = livroDe(l);
      // O dinheiro que entrou na gaveta pelas vendas do caixa: o das vendas que contam (sem o do ERP) mais o das
      // canceladas depois (a devolução delas sai pela própria linha, da gaveta ou do cofre).
      const vendasGaveta = (livro.vendasPorForma.get(F.dinheiro.id) ?? zero())
        .minus(dec(erpDinheiro))
        .plus(livro.canceladasDinheiro);
      const { e, termo, termos } = await termosDoExtrato(caixa);
      if (l === loja) termosCaixaLoja = termo;
      expect({
        abertura: termo('abertura'),
        vendas: termo('sessao_caixa'),
        trocoOutrasFormas: termo('troco_outra_forma'),
        vendasErp: termo('venda'),
        crediario: termo('recebimento_crediario'),
        reforcos: termo('reforco'),
        sangrias: txt(dec(termo('sangria')).plus(dec(termo('sangria_fechamento')))),
        // O estorno em dinheiro da venda cancelada no caixa (a conta a pagar `estorno_venda`) e a troca (a linha
        // `devolucao` da própria troca).
        devolucoes: txt(dec(termo('estorno_venda')).plus(dec(termo('devolucao')))),
        quebraSobra: termo('fechamento_caixa'),
        outros: [...termos.keys()].filter((t) => !TERMOS_CAIXA_LOJA.includes(t)),
      }).toEqual({
        abertura: txt(livro.aberturas),
        vendas: txt(vendasGaveta),
        trocoOutrasFormas: txt(livro.trocoOutrasFormas.neg()),
        vendasErp: erpDinheiro,
        crediario: txt(livro.recebimentosCrediario),
        reforcos: txt(livro.reforcos),
        sangrias: txt(livro.sangrias.neg()),
        devolucoes: txt(livro.devolucoesGaveta.neg()),
        quebraSobra: txt(livro.quebraSobra),
        outros: [],
      });
      if (l === loja) expect(livro.trocoOutrasFormas.gt(0)).toBe(true);
      const saldo = livro.aberturas
        .plus(vendasGaveta)
        .minus(livro.trocoOutrasFormas)
        .plus(dec(erpDinheiro))
        .plus(livro.recebimentosCrediario)
        .plus(livro.reforcos)
        .minus(livro.sangrias)
        .minus(livro.devolucoesGaveta)
        .plus(livro.quebraSobra);
      // Nada além desses termos passou pela conta (o saldo inicial é zero).
      expect(txt([...termos.values()].reduce((a, b) => a.plus(b), zero()))).toBe(txt(saldo));
      expect({ saldoFinal: e.saldoFinal, saldoAtual: e.saldoAtual }).toEqual({
        saldoFinal: txt(saldo),
        saldoAtual: txt(saldo),
      });

      // O cofre fecha com o inverso das transferências (e paga as devoluções do ERP).
      const cf = await termosDoExtrato(cofre);
      const saldoCofre = dec(inicialCofre)
        .minus(livro.aberturas)
        .plus(livro.sangrias)
        .minus(livro.reforcos)
        .minus(livro.devolucoesCofre);
      expect({
        abertura: cf.termo('abertura'),
        sangrias: txt(dec(cf.termo('sangria')).plus(dec(cf.termo('sangria_fechamento')))),
        reforcos: cf.termo('reforco'),
        devolucoes: txt(dec(cf.termo('estorno_venda')).plus(dec(cf.termo('devolucao')))),
        outros: [...cf.termos.keys()].filter(
          (t) =>
            !['abertura', 'sangria', 'sangria_fechamento', 'reforco', 'estorno_venda', 'devolucao'].includes(
              t,
            ),
        ),
        saldoFinal: cf.e.saldoFinal,
        saldoAtual: cf.e.saldoAtual,
      }).toEqual({
        abertura: txt(livro.aberturas.neg()),
        sangrias: txt(livro.sangrias),
        reforcos: txt(livro.reforcos.neg()),
        devolucoes: txt(livro.devolucoesCofre.neg()),
        outros: [],
        saldoFinal: txt(saldoCofre),
        saldoAtual: txt(saldoCofre),
      });
    }
  });

  it('(c) Vendas por forma de pagamento e Fechamento de caixa, pelas rotas, batem com o financeiro', async () => {
    const periodo = { dataInicial: inicio, dataFinal: ATE() };
    const vf = await amb.http().get('/api/relatorios/vendas-forma-pagamento').query(periodo).set(bearer());
    expect(vf.status, JSON.stringify(vf.body)).toBe(200);
    const vendas = vf.body as RespostaVendasFormaPagamento;
    // As mesmas formas do financeiro (a baixa interna fora) e o vale (a exceção do item (a)), cada uma com o total de
    // vendas do item (a): todas as formas do `F` menos a "Avarias" (a baixa interna fica fora das vendas).
    expect(new Set(vendas.itens.map((i) => i.formaPagamentoId))).toEqual(
      new Set([...[...financeiroPorForma].filter(([, v]) => !v.isZero()).map(([f]) => f), F.vale.id]),
    );
    expect(vendas.itens).toHaveLength(Object.keys(F).length - 1);
    const descontos = await consultar<{ forma: string; desconto: string }>(
      emp.nomeBanco,
      `select c.forma_pagamento_id as forma, sum(p.desconto)::text as desconto
         from contas_financeiras c join parcelas_financeiras p on p.conta_id = c.id
        where c.loja_id = $1 and c.tipo = 'receber' and c.origem = 'venda' and c.excluido_em is null
          and p.excluido_em is null and p.situacao <> 'cancelada'
        group by 1`,
      [loja],
    );
    const receber = (forma: string, tipo: 'receber' | 'pagar' = 'receber') =>
      amb
        .http()
        .get(`/api/contas-${tipo}`)
        .query({
          formaPagamentoId: forma,
          todosVencimentos: 'true',
          situacoes: SITUACOES_PARCELA_EXIBIDAS.filter((x) => x !== 'cancelada').join(','),
        })
        .set(bearer())
        .then((r) => {
          expect(r.status, JSON.stringify(r.body)).toBe(200);
          return (r.body as ListagemContas).totais;
        });
    const linhaVale = vendas.itens.find((i) => i.formaPagamentoId === F.vale.id)!;
    expect({ total: linhaVale.total, taxa: linhaVale.taxaEstimada }).toEqual({
      total: txt(valeDaLoja),
      taxa: '0.00',
    });
    for (const i of vendas.itens.filter((x) => x !== linhaVale)) {
      const financeiro = txt(financeiroPorForma.get(i.formaPagamentoId)!);
      // A taxa estimada do relatório (Σ round(valor × taxa_pct ÷ 100, 2) por pagamento) = Σ do desconto das parcelas
      // do cartão no financeiro (a taxa da adquirente, pelo mesmo arredondamento) = a do livro.
      const taxaFinanceiro = txt(D(descontos.find((d) => d.forma === i.formaPagamentoId)?.desconto));
      const taxaLivro = txt(livroDe(loja).taxaPorForma.get(i.formaPagamentoId) ?? zero());
      expect({
        forma: i.descricao,
        total: i.total,
        taxa: i.taxaEstimada,
        liquido: i.liquidoEstimado,
      }).toEqual({
        forma: i.descricao,
        total: financeiro,
        taxa: taxaFinanceiro,
        liquido: txt(dec(financeiro).minus(dec(taxaFinanceiro))),
      });
      expect(taxaFinanceiro).toBe(taxaLivro);
    }
    // A listagem de Contas a receber (a rota da tela, sem as canceladas, a loja de treino fora por padrão): no cartão e
    // no VA/VR, Σ valor líquido = o líquido estimado; na caderneta, o total (o pago é o dos recebimentos); no crédito do
    // funcionário, no boleto e no cheque, o total (sem taxa); no PIX, o a receber consolidado menos o `estorno_venda` a
    // pagar.
    const linha = (forma: string) => vendas.itens.find((i) => i.formaPagamentoId === forma)!;
    for (const forma of [
      F.debito.id,
      F.creditoVista.id,
      F.credito.id,
      F.valeAlimentacao.id,
      F.valeRefeicao.id,
    ])
      expect({ forma, total: (await receber(forma)).total }).toEqual({
        forma,
        total: linha(forma).liquidoEstimado,
      });
    for (const forma of [F.creditoFuncionario.id, F.boleto.id, F.cheque.id])
      expect({ forma, total: (await receber(forma)).total }).toEqual({ forma, total: linha(forma).total });
    const caderneta = await receber(F.caderneta.id);
    expect({ total: caderneta.total, pago: caderneta.pago }).toEqual({
      total: linha(F.caderneta.id).total,
      pago: txt(livroDe(loja).recebimentosCrediario),
    });
    const pix = dec((await receber(F.pix.id)).total).minus(dec((await receber(F.pix.id, 'pagar')).total));
    expect(txt(pix)).toBe(linha(F.pix.id).total);
    // O Total geral = Σ financeiro + o vale.
    expect(vendas.totalGeral.total).toBe(
      txt([...financeiroPorForma.values()].reduce((a, b) => a.plus(b), zero()).plus(valeDaLoja)),
    );

    // O Fechamento de caixa, todas as páginas.
    const linhas: RespostaFechamentoCaixa['itens'] = [];
    let resumo: RespostaFechamentoCaixa['resumo'] | undefined;
    for (let pagina = 1; ; pagina++) {
      const r = await amb
        .http()
        .get('/api/relatorios/fechamento-caixa')
        .query({ ...periodo, pagina, tamanho: 50 })
        .set(bearer());
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      const b = r.body as RespostaFechamentoCaixa;
      linhas.push(...b.itens);
      resumo = b.resumo;
      if (linhas.length >= b.total) break;
    }
    const livro = livroDe(loja);
    expect(linhas.every((x) => x.lojaId === loja)).toBe(true);
    expect({ sessoes: resumo!.sessoes, linhas: linhas.length }).toEqual({
      sessoes: livro.fechamentos,
      linhas: livro.fechamentos,
    });
    // O calculado dos caixas = Σ fundo de troco + o que as sessões moveram na "Caixa – loja" (as vendas em dinheiro, o
    // troco dado por outra forma, os reforços, as sangrias do dia, os estornos e as trocas; sem a abertura, a sangria de
    // fechamento e a quebra) + o financeiro das outras formas vendidas no caixa (o do item (a) menos o PIX e o boleto
    // do ERP) + o vale (o caixa conta a forma vale no fechamento; o financeiro não tem conta dela).
    const t = termosCaixaLoja;
    const fluxoSessoes = [
      'sessao_caixa',
      'troco_outra_forma',
      'reforco',
      'sangria',
      'estorno_venda',
      'devolucao',
    ].reduce((a, x) => a.plus(dec(t(x))), zero());
    const outrasFormas = [...financeiroPorForma]
      .filter(([f]) => f !== F.dinheiro.id)
      .reduce((a, [, v]) => a.plus(v), zero())
      .minus(dec(ERP_PIX))
      .minus(dec(ERP_BOLETO))
      .plus(valeDaLoja);
    expect({ dinheiro: txt(livro.fundos.plus(fluxoSessoes)), outras: txt(outrasFormas) }).toEqual({
      dinheiro: txt(livro.calculadoDinheiro),
      outras: txt(livro.calculadoOutras),
    });
    expect(resumo!.calculado).toBe(txt(livro.fundos.plus(fluxoSessoes).plus(outrasFormas)));
    // O digitado − o calculado (o saldo do relatório) é o que os operadores contaram a mais e a menos.
    expect({
      saldo: resumo!.saldo,
      digitadoMenosCalculado: txt(dec(resumo!.digitado).minus(dec(resumo!.calculado!))),
    }).toEqual({ saldo: txt(livro.diferencaOperador), digitadoMenosCalculado: txt(livro.diferencaOperador) });
    // Σ (conferido − calculado) das sessões conferidas = a quebra e a sobra gravadas na "Caixa – loja".
    const conferidas = linhas.filter((x) => x.valorConferido !== null);
    expect(conferidas).toHaveLength(livro.conferencias);
    expect(
      txt(conferidas.reduce((a, x) => a.plus(dec(x.valorConferido!)).minus(dec(x.valorCalculado!)), zero())),
    ).toBe(t('fechamento_caixa'));
    expect(t('fechamento_caixa')).toBe(txt(livro.quebraSobra));
  });

  it('(d) a loja de treino fica fora dos totais (e gerou o financeiro dela)', async () => {
    const periodo = { dataInicial: inicio, dataFinal: ATE() };
    const lt = livroDe(treino);
    const totalTreino = [...lt.vendasPorForma.values()].reduce((a, b) => a.plus(b), zero());
    expect(totalTreino.gt(0)).toBe(true);
    const vendas = async (treinoFiltro: string) => {
      const r = await amb
        .http()
        .get('/api/relatorios/vendas-forma-pagamento')
        .query({ ...periodo, treino: treinoFiltro })
        .set(bearer());
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      return (r.body as RespostaVendasFormaPagamento).totalGeral.total;
    };
    const daLoja = txt([...financeiroPorForma.values()].reduce((a, b) => a.plus(b), zero()).plus(valeDaLoja));
    expect({
      excluir: await vendas('excluir'),
      somente: await vendas('somente'),
      incluir: await vendas('incluir'),
    }).toEqual({ excluir: daLoja, somente: txt(totalTreino), incluir: txt(dec(daLoja).plus(totalTreino)) });
    const fechamentos = async (treinoFiltro: string) => {
      const r = await amb
        .http()
        .get('/api/relatorios/fechamento-caixa')
        .query({ ...periodo, treino: treinoFiltro })
        .set(bearer());
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      return (r.body as RespostaFechamentoCaixa).resumo.sessoes;
    };
    expect({ excluir: await fechamentos('excluir'), somente: await fechamentos('somente') }).toEqual({
      excluir: livroDe(loja).fechamentos,
      somente: lt.fechamentos,
    });
    // A listagem de Contas a receber sem o filtro de loja: só a loja; com o treino, a loja e o treino.
    const listagem = async (treinoFiltro: string) => {
      const r = await amb
        .http()
        .get('/api/contas-receber')
        .query({ situacoes: 'todas', todosVencimentos: 'true', treino: treinoFiltro })
        .set(bearer());
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      return (r.body as ListagemContas).totais.quantidade;
    };
    const parcelas = async (l: string) =>
      (
        await consultar<{ n: number }>(
          emp.nomeBanco,
          `select count(*)::int as n from parcelas_financeiras p join contas_financeiras c on c.id = p.conta_id
            where c.loja_id = $1 and c.tipo = 'receber' and c.excluido_em is null and p.excluido_em is null`,
          [l],
        )
      )[0]!.n;
    const [daLojaN, doTreinoN] = [await parcelas(loja), await parcelas(treino)];
    expect(doTreinoN).toBeGreaterThan(0);
    expect({ excluir: await listagem('excluir'), incluir: await listagem('incluir') }).toEqual({
      excluir: daLojaN,
      incluir: daLojaN + doTreinoN,
    });
  });

  it('o "Conferir" do mês não acha diferença nenhuma', async () => {
    const p = await amb.http().post('/api/financeiro/integracao/conferir').set(bearer()).send({});
    expect(p.status, JSON.stringify(p.body)).toBe(202);
    await amb.servicos.tarefas.executar(emp.empresaId, p.body.tarefaId);
    const [t] = await consultar<{
      status: string;
      erro: string | null;
      resultado: ResultadoConferenciaFinanceiro;
    }>(emp.nomeBanco, 'select status, erro, resultado from tarefas where id = $1', [p.body.tarefaId]);
    expect(t, JSON.stringify(t)).toMatchObject({ status: 'concluida', erro: null });
    const r = t!.resultado;
    expect({ totalDiferencas: r.totalDiferencas, diferencas: r.diferencas, erros: r.erros }).toEqual({
      totalDiferencas: 0,
      diferencas: [],
      erros: [],
    });
    expect(r.itens.esperados).toBe(r.itens.gravados);
    // Os ~500 documentos do mês (as contas, as baixas e os movimentos das duas lojas) foram comparados.
    expect(r.itens.esperados).toBeGreaterThan(400);
  });
});
