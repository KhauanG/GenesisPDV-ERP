import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  alterarOrcamentoSchema,
  calcularOrcamento,
  criarOrcamentoSchema,
  dataNoFuso,
  filtroOrcamentosSchema,
  liberarReservaOrcamentoSchema,
  orcamentoCabeNoLimite,
  referenciaLimiteOrcamento,
  situacaoOrcamento,
  textoOrcamento,
  validadeOrcamento,
  valorBrutoComboOrcamento,
} from './orcamentos-erp.js';
import { CATALOGO_VARIAVEIS_TEMPLATE, VARIAVEIS_BASE_TEMPLATE, valoresDoOrcamento } from './templates.js';
import { calcularVenda, ErroCalculoVenda, vendaCabeNoLimite } from './venda-calculo.js';
import { dec, decTexto } from './decimal.js';

const ler = <T>(arquivo: string): T =>
  JSON.parse(readFileSync(new URL(`../testes/${arquivo}`, import.meta.url), 'utf8')) as T;

describe('situacaoOrcamento (ERP 15.1; MD 3.11.1): derivada, no fuso da loja', () => {
  const aberto = { status: 'aberto', respondido: 'nao', validoAte: '2026-12-28' };

  it('cancelado e convertido valem antes da validade e da resposta', () => {
    expect(situacaoOrcamento({ ...aberto, status: 'cancelado', validoAte: '2020-01-01' }, '2026-12-28')).toBe(
      'cancelado',
    );
    expect(situacaoOrcamento({ ...aberto, status: 'convertido', respondido: 'aprovado' }, '2027-03-01')).toBe(
      'convertido',
    );
  });

  it('valido_ate = hoje ainda vale; no dia seguinte da loja, expirado (mesmo respondido)', () => {
    expect(situacaoOrcamento(aberto, '2026-12-28')).toBe('aberto');
    expect(situacaoOrcamento(aberto, '2026-12-29')).toBe('expirado');
    expect(situacaoOrcamento({ ...aberto, respondido: 'aprovado' }, '2026-12-29')).toBe('expirado');
  });

  it('respondido aprovado/recusado dentro da validade', () => {
    expect(situacaoOrcamento({ ...aberto, respondido: 'aprovado' }, '2026-12-28')).toBe('aprovado');
    expect(situacaoOrcamento({ ...aberto, respondido: 'recusado' }, '2026-12-27')).toBe('recusado');
  });

  it('a virada do dia é a do fuso da loja, não a do servidor (UTC)', () => {
    // 02:30 UTC de 29/12 = 23:30 de 28/12 em São Paulo e 22:30 em Manaus: ainda 28 nas duas lojas.
    const instante = new Date('2026-12-29T02:30:00Z');
    expect(dataNoFuso(instante, 'America/Sao_Paulo')).toBe('2026-12-28');
    expect(dataNoFuso(instante, 'America/Manaus')).toBe('2026-12-28');
    expect(situacaoOrcamento(aberto, dataNoFuso(instante, 'America/Sao_Paulo'))).toBe('aberto');
    // 03:00 UTC = meia-noite de 29 em São Paulo (expira) e 23:00 de 28 em Manaus (ainda vale).
    const virada = new Date('2026-12-29T03:00:00Z');
    expect(situacaoOrcamento(aberto, dataNoFuso(virada, 'America/Sao_Paulo'))).toBe('expirado');
    expect(situacaoOrcamento(aberto, dataNoFuso(virada, 'America/Manaus'))).toBe('aberto');
  });

  it('validadeOrcamento = data + dias (a coluna gerada), com a virada do mês e do ano', () => {
    expect(validadeOrcamento('2026-12-28', 0)).toBe('2026-12-28');
    expect(validadeOrcamento('2026-12-28', 15)).toBe('2027-01-12');
    expect(validadeOrcamento('2028-02-15', 15)).toBe('2028-03-01');
    expect(validadeOrcamento('2026-01-01', 365)).toBe('2027-01-01');
  });
});

describe('contratos do cadastro', () => {
  const base = {
    lojaId: '01900000-0000-7000-8000-000000000001',
    nome: 'Cliente balcão',
    data: '2026-12-28',
    diasValidade: 15,
    itens: [{ produtoId: '01900000-0000-7000-8000-000000000002', quantidade: '2' }],
  };

  it('dias de validade de 0 a 365 (ck_orcamentos_dias_validade)', () => {
    expect(criarOrcamentoSchema.safeParse({ ...base, diasValidade: 0 }).success).toBe(true);
    expect(criarOrcamentoSchema.safeParse({ ...base, diasValidade: 365 }).success).toBe(true);
    const fora = criarOrcamentoSchema.safeParse({ ...base, diasValidade: 366 });
    expect(fora.success).toBe(false);
    expect(fora.error?.issues[0]?.message).toBe('Dias de validade de 0 a 365');
    expect(criarOrcamentoSchema.safeParse({ ...base, diasValidade: -1 }).success).toBe(false);
    expect(criarOrcamentoSchema.safeParse({ ...base, diasValidade: 1.5 }).success).toBe(false);
  });

  it('a data existe no calendário, o nome é obrigatório e há ao menos um item', () => {
    expect(criarOrcamentoSchema.safeParse({ ...base, data: '2026-02-30' }).success).toBe(false);
    expect(criarOrcamentoSchema.safeParse({ ...base, nome: '  ' }).success).toBe(false);
    expect(criarOrcamentoSchema.safeParse({ ...base, itens: [] }).success).toBe(false);
  });

  it('o desconto é R$ ou % (no total e no item); o vazio vira nulo', () => {
    const r = criarOrcamentoSchema.parse({
      ...base,
      email: '',
      descontoTotal: { percentual: '5' },
      itens: [{ ...base.itens[0], descontoItem: { valor: '1,50' }, id: '' }],
    });
    expect(r.descontoTotal).toEqual({ percentual: '5' });
    expect(r.itens[0]).toMatchObject({ id: null, descontoItem: { valor: '1.50' }, precoManual: null });
    expect(r.email).toBeNull();
    expect(r.ativo).toBe(true);
  });

  it('a alteração leva a versão e não a loja (a loja só se escolhe na criação)', () => {
    const r = alterarOrcamentoSchema.parse({ ...base, versao: 3 });
    expect(r.versao).toBe(3);
    expect('lojaId' in r).toBe(false);
  });

  it('o motivo da liberação da reserva: 15 a 255', () => {
    expect(liberarReservaOrcamentoSchema.safeParse({ motivo: 'curto' }).success).toBe(false);
    expect(
      liberarReservaOrcamentoSchema.safeParse({ motivo: 'O caixa 2 travou com o orçamento' }).success,
    ).toBe(true);
  });

  it('o filtro aceita uma ou mais situações, separadas por vírgula', () => {
    expect(filtroOrcamentosSchema.parse({ situacoes: 'aberto,expirado' }).situacoes).toEqual([
      'aberto',
      'expirado',
    ]);
    expect(filtroOrcamentosSchema.parse({}).situacoes).toEqual([]);
    expect(filtroOrcamentosSchema.safeParse({ situacoes: 'vencido' }).success).toBe(false);
  });
});

describe('calcularOrcamento: a conta do calcularVenda (F3-B54), uma só na tela e no servidor', () => {
  it('a fixture do orcamento.criado_no_caixa fecha pela mesma conta', () => {
    const { orcamentos: f, itens_orcamento: itens } = ler<{
      orcamentos: {
        desconto_tipo: string;
        desconto_pct: string;
        desconto_valor: string;
        subtotal_bruto: string;
        total: string;
      };
      itens_orcamento: {
        quantidade: string;
        preco_unitario: string;
        desconto_item: string;
        valor_total: string;
      }[];
    }>('sync/orcamento.criado_no_caixa.payload.json');
    const r = calcularOrcamento(
      itens.map((i, k) => ({
        sequencia: k + 1,
        quantidade: i.quantidade,
        precoTabela: i.preco_unitario,
        valorBruto: decTexto(dec(i.quantidade).times(dec(i.preco_unitario)), 2),
        origemPreco: 'varejo',
        descontoItem: dec(i.desconto_item).gt(0) ? { valor: i.desconto_item } : null,
      })),
      { percentual: f.desconto_pct },
    );
    expect(r.subtotalBruto).toBe(decTexto(f.subtotal_bruto, 2));
    expect(r.descontoValor).toBe(decTexto(f.desconto_valor, 2));
    expect(r.total).toBe(decTexto(f.total, 2));
    expect(r.descontoTipo).toBe(f.desconto_tipo);
    expect(r.itens.map((i) => i.valorTotal)).toEqual(itens.map((i) => decTexto(i.valor_total, 2)));
  });

  it('os mesmos vetores do totais.vetores.json (sem frete, acréscimo e cliente) dão o mesmo total', () => {
    const vetores = ler<{
      casos: {
        nome: string;
        itens: {
          preco: string;
          quantidade: string;
          desconto_item?: { valor: string } | { percentual: string };
        }[];
        desconto_total?: { valor: string } | { percentual: string };
        desconto_cliente?: unknown;
        acrescimo_total?: unknown;
        valor_frete?: string;
        erro?: string;
        esperado?: { total: string; subtotal_bruto: string; desconto_total: string };
      }[];
    }>('precos/totais.vetores.json');
    const casos = vetores.casos.filter(
      (c) =>
        !c.erro &&
        !c.desconto_cliente &&
        !c.acrescimo_total &&
        (!c.valor_frete || dec(c.valor_frete).isZero()) &&
        c.itens.every((i) => !('cancelado' in i) && !('origem' in i) && !('valor_bruto' in i)),
    );
    expect(casos.length).toBeGreaterThan(3);
    for (const c of casos) {
      const r = calcularOrcamento(
        c.itens.map((i, k) => ({
          sequencia: k + 1,
          quantidade: i.quantidade,
          precoTabela: i.preco,
          valorBruto: decTexto(dec(i.quantidade).times(dec(i.preco)), 2),
          origemPreco: 'varejo',
          descontoItem: i.desconto_item ?? null,
        })),
        c.desconto_total ?? null,
      );
      expect({ nome: c.nome, total: r.total, subtotal: r.subtotalBruto, desconto: r.descontoValor }).toEqual({
        nome: c.nome,
        total: c.esperado!.total,
        subtotal: c.esperado!.subtotal_bruto,
        desconto: c.esperado!.desconto_total,
      });
    }
  });

  it('o limite de desconto do usuário é o da venda (vendaCabeNoLimite sobre a mesma conta)', () => {
    const linhas = [
      {
        sequencia: 1,
        quantidade: '1',
        precoTabela: '100.00',
        valorBruto: '100.00',
        origemPreco: 'varejo' as const,
      },
    ];
    const r = calcularOrcamento(linhas, { percentual: '10' });
    expect(r.descontoValor).toBe('10.00');
    expect(r.descontoPct).toBe('10.0000');
    expect(vendaCabeNoLimite(r.calculo, '10')).toBe(true);
    expect(vendaCabeNoLimite(r.calculo, '5')).toBe(false);
    const direto = calcularVenda({ itens: linhas, descontoTotal: { percentual: '10' } });
    expect(r.total).toBe(direto.total);
  });

  it('orcamentoCabeNoLimite: o limite do usuário ou o % efetivo gravado, nunca o valor digitado igual', () => {
    const linha = (qtd: string, preco = '10.00', origemPreco: 'varejo' | 'manual' = 'varejo') => ({
      sequencia: 1,
      quantidade: qtd,
      precoTabela: '10.00',
      valorBruto: decTexto(dec(qtd).times(dec(preco)), 2),
      origemPreco,
    });
    // O gravado: 10 un × R$ 10,00 com R$ 5,00 no total (5%), e um item com R$ 5,00 de desconto (5%).
    const gravado = {
      subtotalBruto: '100.00',
      descontoValor: '5.00',
      itens: [{ id: 'i1', produtoId: 'p1', variacaoId: null, descontoItem: '0.00', valorTotal: '100.00' }],
    };
    const ref = referenciaLimiteOrcamento(gravado, [{ id: 'i1', produtoId: 'p1', variacaoId: null }]);
    expect(ref).toEqual({
      total: { desconto: '5.00', base: '100.00' },
      itens: [{ desconto: '0.00', base: '100.00' }],
    });
    const mesmo = calcularOrcamento([linha('10')], { valor: '5' });
    expect(orcamentoCabeNoLimite(mesmo, '5', null)).toBe(true);
    // A quantidade cai para 1 e o desconto em R$ fica: 50% efetivo, acima do limite e do gravado.
    const menos = calcularOrcamento([linha('1')], { valor: '5' });
    expect(orcamentoCabeNoLimite(menos, '5', ref)).toBe(false);
    // Com 12% dados pelo gerente, o vendedor de 5% revisa sem subir o %: passa; subir, não.
    const doGerente = { ...gravado, descontoValor: '12.00' };
    const refGerente = referenciaLimiteOrcamento(doGerente, [
      { id: 'i1', produtoId: 'p1', variacaoId: null },
    ]);
    expect(
      orcamentoCabeNoLimite(calcularOrcamento([linha('10')], { percentual: '12' }), '5', refGerente),
    ).toBe(true);
    expect(orcamentoCabeNoLimite(calcularOrcamento([linha('10')], { valor: '12' }), '5', refGerente)).toBe(
      true,
    );
    expect(orcamentoCabeNoLimite(calcularOrcamento([linha('10')], { valor: '12.01' }), '5', refGerente)).toBe(
      false,
    );
    // O mesmo 12% sobre outra base (o arredondamento do % tem a folga de meio centavo).
    expect(
      orcamentoCabeNoLimite(calcularOrcamento([linha('7')], { percentual: '12' }), '5', refGerente),
    ).toBe(true);
    // O desconto do item: R$ 5,00 em 10 un (5%) cabe; em 1 un (50%), não (nem contra o gravado de 5%).
    const comItem = {
      ...gravado,
      descontoValor: '0.00',
      itens: [{ ...gravado.itens[0]!, descontoItem: '5.00', valorTotal: '95.00' }],
    };
    const refItem = referenciaLimiteOrcamento(comItem, [{ id: 'i1', produtoId: 'p1', variacaoId: null }]);
    const item = (qtd: string) => calcularOrcamento([{ ...linha(qtd), descontoItem: { valor: '5' } }], null);
    expect(orcamentoCabeNoLimite(item('10'), '5', refItem)).toBe(true);
    expect(orcamentoCabeNoLimite(item('1'), '0', refItem)).toBe(false);
    // O item trocado de produto não herda o % do gravado.
    expect(
      referenciaLimiteOrcamento(comItem, [{ id: 'i1', produtoId: 'p2', variacaoId: null }]).itens,
    ).toEqual([null]);
    // O "Alterar preço" conta no limite sem desconto nenhum: R$ 5,00 sobre a tabela de R$ 10,00 é 50%.
    const alterado = calcularOrcamento([linha('1', '5.00', 'manual')], null);
    expect(orcamentoCabeNoLimite(alterado, '5', null)).toBe(false);
    expect(orcamentoCabeNoLimite(alterado, '50', null)).toBe(true);
  });

  it('orcamentoCabeNoLimite: o gravado limita também o R$ (o mesmo % no item novo ou na quantidade a mais pede)', () => {
    const linha = (qtd: string, sequencia = 1) => ({
      sequencia,
      quantidade: qtd,
      precoTabela: '100.00',
      valorBruto: decTexto(dec(qtd).times(dec('100.00')), 2),
      origemPreco: 'varejo' as const,
    });
    // O gerente: 1 un × R$ 100,00 com 30% no total (R$ 30,00).
    const gravado = {
      subtotalBruto: '100.00',
      descontoValor: '30.00',
      itens: [{ id: 'i1', produtoId: 'p1', variacaoId: null, descontoItem: '0.00', valorTotal: '100.00' }],
    };
    const casada = { id: 'i1', produtoId: 'p1', variacaoId: null };
    const ref = referenciaLimiteOrcamento(gravado, [casada]);
    expect(orcamentoCabeNoLimite(calcularOrcamento([linha('1')], { percentual: '30' }), '5', ref)).toBe(true);
    // Um item novo de R$ 2.000,00 com os mesmos 30% no total: R$ 630,00, o mesmo %, 21 vezes o R$ liberado.
    const refComNovo = referenciaLimiteOrcamento(gravado, [
      casada,
      { id: null, produtoId: 'p2', variacaoId: null },
    ]);
    for (const desconto of [{ percentual: '30' }, { valor: '630' }])
      expect(
        orcamentoCabeNoLimite(calcularOrcamento([linha('1'), linha('20', 2)], desconto), '5', refComNovo),
      ).toBe(false);
    // Com o R$ liberado (R$ 30,00 sobre os R$ 2.100,00), cabe.
    expect(
      orcamentoCabeNoLimite(
        calcularOrcamento([linha('1'), linha('20', 2)], { valor: '30' }),
        '5',
        refComNovo,
      ),
    ).toBe(true);
    // A quantidade de 1 para 100 com o mesmo %: R$ 3.000,00.
    expect(orcamentoCabeNoLimite(calcularOrcamento([linha('100')], { percentual: '30' }), '5', ref)).toBe(
      false,
    );
    // No item: 30% em 1 un (R$ 30,00) gravado; 100 un com os mesmos 30% não cabem; 1 un, sim.
    const comItem = {
      subtotalBruto: '100.00',
      descontoValor: '0.00',
      itens: [{ ...gravado.itens[0]!, descontoItem: '30.00', valorTotal: '70.00' }],
    };
    const refItem = referenciaLimiteOrcamento(comItem, [casada]);
    const item = (qtd: string) =>
      calcularOrcamento([{ ...linha(qtd), descontoItem: { percentual: '30' } }], null);
    expect(orcamentoCabeNoLimite(item('1'), '5', refItem)).toBe(true);
    expect(orcamentoCabeNoLimite(item('100'), '5', refItem)).toBe(false);
  });

  it('o desconto do item é gravado em R$ e o valor_total fica antes do desconto do total', () => {
    const r = calcularOrcamento(
      [
        {
          sequencia: 7,
          quantidade: '2',
          precoTabela: '10.00',
          valorBruto: '20.00',
          origemPreco: 'varejo',
          descontoItem: { percentual: '10' },
        },
      ],
      { valor: '3' },
    );
    expect(r.itens).toEqual([{ sequencia: 7, descontoItem: '2.00', valorTotal: '18.00' }]);
    expect(r).toMatchObject({
      subtotalBruto: '20.00',
      descontoItens: '2.00',
      descontoValor: '3.00',
      total: '15.00',
    });
    expect(r.descontoTipo).toBe('valor');
    expect(r.descontoPct).toBeNull();
  });

  it('sem desconto, o tipo fica nulo; o desconto no combo é recusado, como na venda', () => {
    const combo = {
      sequencia: 1,
      quantidade: '1',
      precoTabela: '50.00',
      valorBruto: '50.00',
      origemPreco: 'varejo' as const,
      combo: true,
    };
    expect(calcularOrcamento([combo], null).descontoTipo).toBeNull();
    expect(calcularOrcamento([combo], { valor: '0' }).descontoTipo).toBeNull();
    expect(() => calcularOrcamento([{ ...combo, descontoItem: { valor: '1' } }], null)).toThrow(
      ErroCalculoVenda,
    );
    expect(calcularOrcamento([combo], { valor: '5' }).total).toBe('45.00');
  });

  it('o combo: quantidade inteira e bruto = combos × preço do kit', () => {
    expect(valorBrutoComboOrcamento('49.90', '3')).toBe('149.70');
    expect(valorBrutoComboOrcamento('49.90', '1.5')).toMatchObject({ motivo: expect.any(String) });
  });
});

describe('Imprimir e Copiar texto', () => {
  const orcamento = {
    codigo: 42,
    lojaNome: 'Loja Centro',
    nome: 'Maria Teste',
    pessoaDocumento: '12345678909',
    telefone: '(11) 90000-0000',
    email: 'maria@exemplo.com',
    data: '2026-12-28',
    validoAte: '2027-01-12',
    vendedorNome: 'Vendedor Teste',
    subtotalBruto: '120.00',
    descontoValor: '5.00',
    total: '113.00',
    condicoesPagamento: 'À vista no PIX',
    observacoes: null,
    itens: [
      {
        produtoCodigo: 10,
        descricao: 'CERVEJA TESTE 350ML',
        quantidade: '12.000',
        unidade: 'UN',
        precoUnitario: '10.0000',
        descontoItem: '2.00',
        valorTotal: '118.00',
      },
    ],
  };

  it('o texto do WhatsApp leva os itens, os totais, a validade e as condições', () => {
    const t = textoOrcamento(orcamento);
    expect(t).toContain('*Orçamento 42* - Loja Centro');
    expect(t).toContain('12 UN CERVEJA TESTE 350ML = R$ 118,00');
    expect(t).toContain('Subtotal: R$ 118,00');
    expect(t).toContain('Desconto: R$ 5,00');
    expect(t).toContain('*Total: R$ 113,00*');
    expect(t).toContain('válido até 12/01/2027');
    expect(t).toContain('Condições: À vista no PIX');
    expect(t).not.toContain('123.456');
  });

  it('toda variável do orcamento_logado tem valor: valoresBase da API + valoresDoOrcamento', () => {
    const base = Object.fromEntries(VARIAVEIS_BASE_TEMPLATE.map((k) => [k, 'x']));
    const d = valoresDoOrcamento(orcamento, base);
    const faltando = CATALOGO_VARIAVEIS_TEMPLATE.orcamento_logado
      .filter((v) => !v.itens)
      .map((v) => v.nome)
      .filter((nome) => !(nome in d.valores));
    expect(faltando).toEqual([]);
    expect(d.valores['totais.desconto']).toBe('R$ 7,00');
    expect(d.valores['cliente.documento']).toBe('123.456.789-09');
    expect(d.valores['orcamento.validade']).toBe('12/01/2027');
    expect(d.itens![0]).toMatchObject({ codigo: '10', quantidade: '12', total: 'R$ 118,00' });
  });
});
