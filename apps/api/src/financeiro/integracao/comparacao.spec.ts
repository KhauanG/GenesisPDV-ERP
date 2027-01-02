import type { DiferencaFinanceiro } from '@genesis/shared';
import { describe, expect, it } from 'vitest';
import {
  chavesDasContas,
  compararConjuntos,
  contaBrutaEsperada,
  normalizar,
  resumirDiferencas,
  type ContaBruta,
  type MovimentoBruto,
} from './comparacao.js';
import { PREFIXO_DEVOLUCAO_CARTAO } from './estornos.js';

// As exceções da normalização do conferir (F4-B19b; README da API › decisão 328) em casos pequenos: o lado esperado (o
// que os geradores dão) e o gravado (o que está no banco) com ids diferentes de um lado para o outro. Ids inventados.
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const LOJA = id(1);
const PLANO = id(2);
const DEBITO = id(3);
const ADQUIRENTE = id(4);
const CAIXA_LOJA = id(5);
const COFRE = id(6);
const VENDA = id(10);
const PAGAMENTO = id(11);
const VENDA_REFEITA = id(12);
const PAGAMENTO_NOVO = id(13);
const CANCELAMENTO = id(14);
const SESSAO = id(20);
const DIA = '2026-12-29';

const conta = (c: Partial<ContaBruta> = {}): ContaBruta => ({
  tipo: 'receber',
  origem: 'venda',
  origemId: VENDA,
  origemItem: `${PAGAMENTO}:1`,
  pessoaId: null,
  lojaId: LOJA,
  planoContasId: PLANO,
  formaPagamentoId: DEBITO,
  contaCorrentePrevistaId: ADQUIRENTE,
  dataLancamento: DIA,
  valorTotal: '35.00',
  rotulo: 'Venda 1-001-000001',
  parcelas: [
    {
      vencimento: '2026-12-30',
      valor: '35.00',
      acrescimo: '0.00',
      desconto: '0.00',
      formaPagamentoId: DEBITO,
    },
  ],
  baixas: [],
  ...c,
});

const movimento = (m: Partial<MovimentoBruto> = {}): MovimentoBruto => ({
  origem: 'reforco',
  origemId: id(30),
  contaCorrenteId: CAIXA_LOJA,
  lojaId: LOJA,
  data: DIA,
  valor: '50.00',
  rotulo: 'Caixa 01 de 2026-12-29: reforço',
  estorno: false,
  ...m,
});

/** A conta `devolucao` do cartão: cita a conta da venda pelo id gravado dela. */
const devolucaoDoCartao = (citada: string): ContaBruta =>
  conta({
    tipo: 'pagar',
    origem: 'devolucao',
    origemId: CANCELAMENTO,
    origemItem: `${PREFIXO_DEVOLUCAO_CARTAO}${citada}`,
    rotulo: 'Venda 1-001-000001 (cancelamento)',
  });

describe('normalizar: a devolução do cartão (a conta da venda citada pelo id)', () => {
  it('o mesmo documento com ids diferentes de um lado e do outro dá a mesma chave', () => {
    // O online gravou a conta da venda com um id; o retroativo, com outro. As duas devoluções citam cada uma a sua.
    const online = normalizar([conta({ id: id(100) }), devolucaoDoCartao(id(100))], []);
    const retroativo = normalizar([conta({ id: id(200) }), devolucaoDoCartao(id(200))], []);
    expect([...online.keys()]).toEqual([...retroativo.keys()]);
    expect(compararConjuntos(online, retroativo)).toEqual([]);
    const chave = [...online.keys()].find((k) => k.startsWith('conta|devolucao|'))!;
    // A chave da devolução leva a chave normalizada da conta citada, não o id.
    expect(chave).toBe(
      `conta|devolucao|${CANCELAMENTO}|${PREFIXO_DEVOLUCAO_CARTAO}conta|venda|${VENDA}|${PAGAMENTO}:1`,
    );
  });

  it('o esperado cita a conta gravada (as chaves do gravado), inclusive com o id em maiúsculas', () => {
    const gravadas = [conta({ id: id(100) }), devolucaoDoCartao(id(100))];
    const gravado = normalizar(gravadas, []);
    // O gerador planeja a devolução pela conta gravada (o id dela), e a conta da venda esperada não tem id.
    const esperado = normalizar([conta(), devolucaoDoCartao(id(100).toUpperCase())], [], {
      chavesDasContas: chavesDasContas(gravadas, new Map()),
    });
    expect(compararConjuntos(esperado, gravado)).toEqual([]);
  });
});

describe('normalizar: o "Cancelar e refazer" (a conta religada ao pagamento vivo)', () => {
  it('a conta da venda original religada ao pagamento novo conta na chave da venda refeita', () => {
    const religada = conta({
      id: id(100),
      parcelas: [
        {
          vencimento: '2026-12-30',
          valor: '35.00',
          acrescimo: '0.00',
          desconto: '0.00',
          formaPagamentoId: DEBITO,
          situacao: 'em_aberto',
          pagamentoVendaId: PAGAMENTO_NOVO,
        },
      ],
    });
    const gravado = normalizar([religada], [], {
      vendaDoPagamento: new Map([[PAGAMENTO_NOVO, VENDA_REFEITA]]),
    });
    const esperado = normalizar([conta({ origemId: VENDA_REFEITA, origemItem: `${PAGAMENTO_NOVO}:1` })], []);
    expect([...gravado.keys()]).toEqual([`conta|venda|${VENDA_REFEITA}|${PAGAMENTO_NOVO}:1`]);
    expect(compararConjuntos(esperado, gravado)).toEqual([]);
  });
});

describe('normalizar: a quebra/sobra pelo líquido da sessão', () => {
  const quebraSobra = (tipo: 'pagar' | 'receber', valor: string, situacao?: string): ContaBruta =>
    conta({
      tipo,
      origem: 'fechamento_caixa',
      origemId: id(40),
      origemItem: tipo === 'pagar' ? 'quebra' : 'sobra',
      sessaoId: SESSAO,
      formaPagamentoId: null,
      contaCorrentePrevistaId: null,
      valorTotal: valor,
      rotulo: 'Caixa 01 de 2026-12-29: quebra/sobra',
      parcelas: [
        { vencimento: DIA, valor, acrescimo: '0.00', desconto: '0.00', formaPagamentoId: null, situacao },
      ],
    });

  it('a conferência refeita: a quebra antiga cancelada sai, e fica a sobra nova (o que o retroativo gera)', () => {
    const gravado = normalizar(
      [quebraSobra('pagar', '2.00', 'cancelada'), quebraSobra('receber', '3.00', 'quitada')],
      [],
    );
    const esperado = normalizar([quebraSobra('receber', '3.00')], []);
    expect(compararConjuntos(esperado, gravado)).toEqual([]);
    expect(gravado.get(`quebra|${SESSAO}`)).toMatchObject({ valor: '3.00' });
  });

  it('a quebra e a sobra vivas somam o líquido, e o líquido zero sai do conjunto', () => {
    const liquido = normalizar(
      [quebraSobra('pagar', '2.00', 'quitada'), quebraSobra('receber', '5.00', 'quitada')],
      [],
    );
    expect(liquido.get(`quebra|${SESSAO}`)).toMatchObject({ valor: '3.00' });
    const zero = normalizar(
      [quebraSobra('pagar', '2.00', 'quitada'), quebraSobra('receber', '2.00', 'quitada')],
      [],
    );
    expect(zero.size).toBe(0);
  });
});

describe('normalizar: os movimentos do caixa', () => {
  it('o movimento cancelado depois de lançado (o estorno) dá o líquido zero e sai, como o cancelado que nunca lançou', () => {
    const online = normalizar(
      [],
      [movimento(), movimento({ valor: '-50.00', estorno: true, data: '2026-12-30' })],
    );
    expect(online.size).toBe(0);
    expect(compararConjuntos(normalizar([], []), online)).toEqual([]);
  });

  it('a transferência: o valor movido é a metade da soma dos lados; a devolução, o lado único', () => {
    const sangria = normalizar(
      [],
      [
        movimento({ origem: 'sangria', valor: '-100.00' }),
        movimento({ origem: 'sangria', contaCorrenteId: COFRE, valor: '100.00' }),
      ],
    );
    expect(sangria.get(`movimento|sangria|${id(30)}`)).toMatchObject({ valor: '100.00' });
    const devolucao = normalizar([], [movimento({ origem: 'devolucao', valor: '-9.00' })]);
    expect(devolucao.get(`movimento|devolucao|${id(30)}`)).toMatchObject({ valor: '-9.00' });
  });
});

describe('contaBrutaEsperada: o total como o núcleo grava', () => {
  it('Σ valor das parcelas, sem o desconto (a taxa do cartão) nem o acréscimo: a conta do cartão não diverge', () => {
    // O crédito em 3× de R$ 90,01 com 3,49% de taxa: a taxa fica no desconto de cada parcela, e o `valor_total` que o
    // `criarConta` grava é Σ valor (`totalParcelas`). O conferir esperava Σ (valor + acréscimo − desconto) e acusava
    // toda venda no cartão com taxa como divergente (achado do mês simulado, F4-B20).
    const parcelas = [
      {
        vencimento: '2027-01-28',
        valor: '30.01',
        acrescimo: '0.00',
        desconto: '1.05',
        formaPagamentoId: DEBITO,
      },
      {
        vencimento: '2027-02-27',
        valor: '30.00',
        acrescimo: '0.00',
        desconto: '1.05',
        formaPagamentoId: DEBITO,
      },
      {
        vencimento: '2027-03-29',
        valor: '30.00',
        acrescimo: '0.50',
        desconto: '1.04',
        formaPagamentoId: DEBITO,
      },
    ];
    const esperada = contaBrutaEsperada(
      {
        tipo: 'receber',
        origem: 'venda',
        origemId: VENDA,
        origemItem: `${PAGAMENTO}:1`,
        pessoaId: null,
        descricao: 'Venda',
        documento: 'Venda 1-001-000001',
        lojaId: LOJA,
        planoContasId: PLANO,
        dataLancamento: DIA,
        competencia: '2026-12-01',
        formaPagamentoId: DEBITO,
        contaCorrentePrevistaId: ADQUIRENTE,
        taxaPct: '3.4900',
        parcelas,
      },
      [],
    );
    expect(esperada.valorTotal).toBe('90.01');
    const gravada = conta({ id: id(100), valorTotal: '90.01', parcelas });
    expect(compararConjuntos(normalizar([esperada], []), normalizar([gravada], []))).toEqual([]);
  });
});

describe('compararConjuntos', () => {
  it('falta, sobra e divergente, com o lado que falta nulo e os campos que diferem no detalhe', () => {
    const esperado = normalizar([conta(), conta({ origemId: id(50), valorTotal: '10.00' })], [movimento()]);
    const gravado = normalizar(
      [
        conta({
          id: id(100),
          contaCorrentePrevistaId: COFRE,
          parcelas: [
            {
              vencimento: '2027-01-15',
              valor: '35.00',
              acrescimo: '0.00',
              desconto: '0.00',
              formaPagamentoId: DEBITO,
            },
          ],
        }),
      ],
      [movimento(), movimento({ origem: 'sangria', origemId: id(60), valor: '-20.00' })],
    );
    const d = compararConjuntos(esperado, gravado);
    expect(d).toHaveLength(3);
    expect(d).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          tipo: 'divergente',
          grupo: 'conta',
          chave: `conta|venda|${VENDA}|${PAGAMENTO}:1`,
          esperado: '35.00',
          gravado: '35.00',
          detalhe: 'Difere em: conta corrente prevista, parcelas.',
        }),
        expect.objectContaining({
          tipo: 'falta',
          grupo: 'conta',
          chave: `conta|venda|${id(50)}|${PAGAMENTO}:1`,
          esperado: '10.00',
          gravado: null,
          lojaId: LOJA,
          dia: DIA,
          formaPagamentoId: DEBITO,
        }),
        expect.objectContaining({
          tipo: 'sobra',
          grupo: 'movimento',
          chave: `movimento|sangria|${id(60)}`,
          esperado: null,
          gravado: '-20.00',
        }),
      ]),
    );
  });

  it('os dois vazios e os conjuntos iguais não dão diferença', () => {
    expect(compararConjuntos(new Map(), new Map())).toEqual([]);
    const lado = () => normalizar([conta()], [movimento()]);
    expect(compararConjuntos(lado(), lado())).toEqual([]);
  });
});

describe('resumirDiferencas', () => {
  const diferenca = (d: Partial<DiferencaFinanceiro>): DiferencaFinanceiro => ({
    tipo: 'falta',
    grupo: 'conta',
    chave: 'x',
    documento: 'Venda 1',
    lojaId: LOJA,
    loja: '1 – Centro',
    dia: DIA,
    formaPagamentoId: DEBITO,
    forma: 'Cartão de Débito',
    esperado: null,
    gravado: null,
    detalhe: '',
    ...d,
  });

  it('agrupa por loja × dia × forma e soma o esperado e o gravado (o lado nulo não conta)', () => {
    const resumo = resumirDiferencas([
      diferenca({ esperado: '10.00' }),
      diferenca({ tipo: 'divergente', esperado: '5.50', gravado: '6.00' }),
      diferenca({ tipo: 'sobra', gravado: '1.25' }),
      diferenca({ dia: '2026-12-30', esperado: '7.00' }),
      diferenca({ formaPagamentoId: null, forma: null, tipo: 'pendente', esperado: '3.00' }),
    ]);
    expect(resumo).toEqual([
      expect.objectContaining({ dia: DIA, forma: null, diferencas: 1, esperado: '3.00', gravado: '0.00' }),
      expect.objectContaining({
        dia: DIA,
        forma: 'Cartão de Débito',
        diferencas: 3,
        esperado: '15.50',
        gravado: '7.25',
      }),
      expect.objectContaining({ dia: '2026-12-30', diferencas: 1, esperado: '7.00', gravado: '0.00' }),
    ]);
  });
});
