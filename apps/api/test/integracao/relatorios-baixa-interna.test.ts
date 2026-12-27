/**
 * A baixa interna fora das vendas no ERP (F3-B52b; PDV 16.14; ERP 10.2, 15.4, 16 e 6; D102, D232; README da API ›
 * decisão 278) sobre a massa comum (`massa-relatorios-vendas.ts`, semeada pelo push real) e os dados extras de 25/11
 * (`carregarExtrasBaixaInterna`): a venda comum (5,00), a baixa interna (10,00), a baixa cancelada (10,00) e a misturada
 * (60,00 = 40,00 na forma de baixa interna + 20,00 em dinheiro), na Loja Centro, num caixa com a sessão do dia. Com a
 * conta à mão (`ESPERADO_CENTRO_BAIXA_INTERNA`): a baixa e a baixa cancelada fora, a misturada dentro, e o **mesmo
 * total (65,00 em 2 vendas)** em cada relatório (Vendas geral, Produtos vendidos, Vendas por forma de pagamento,
 * Evolução, Produtos x Clientes e Curva ABC), no Dashboard, no resumo da sessão de caixa e nos totais da listagem de
 * Vendas, que mostra as baixas com a marca e o filtro "Baixa interna". O dia 10/11 da massa comum não muda.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { criarAmbiente, type Ambiente, type EmpresaTeste } from './ambiente.js';
import {
  carregarExtrasBaixaInterna,
  carregarMassaVendas,
  DIA_BAIXA_INTERNA,
  DIA_MASSA,
  ESPERADO_CENTRO_10_11,
  ESPERADO_CENTRO_BAIXA_INTERNA as ESPERADO,
  MOTIVO_BAIXA,
  type ExtrasBaixaInterna,
  type MassaVendas,
} from './massa-relatorios-vendas.js';

let amb: Ambiente;
let emp: EmpresaTeste;
let m: MassaVendas;
let xb: ExtrasBaixaInterna;
let admin: string;

const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });

async function ok(rota: string, query: Record<string, string> = {}) {
  const r = await amb.http().get(rota).query(query).set(bearer(admin));
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body;
}

/** Um dia da Loja Centro, nos filtros dos relatórios. */
const centro = (dia: string, extra: Record<string, string> = {}) => ({
  dataInicial: dia,
  dataFinal: dia,
  lojaIds: m.lojas.centro,
  ...extra,
});

beforeAll(async () => {
  amb = await criarAmbiente();
  emp = await amb.criarEmpresa();
  admin = await amb.entrar(emp.codigo, 'admin', emp.senha);
  m = await carregarMassaVendas(amb, emp, admin);
  xb = await carregarExtrasBaixaInterna(emp, m);
}, 300_000);

afterAll(async () => {
  await amb?.fechar();
});

describe('a condição única (comum-vendas.ts)', () => {
  it('a baixa e a baixa cancelada são baixa interna no detalhe; a comum e a misturada não', async () => {
    const marca = async (id: string) =>
      ((await ok(`/api/vendas/${id}`)) as { baixaInterna: boolean }).baixaInterna;
    expect(await marca(xb.vendas.baixa.id)).toBe(true);
    expect(await marca(xb.vendas.baixaCancelada.id)).toBe(true);
    expect(await marca(xb.vendas.comum.id)).toBe(false);
    expect(await marca(xb.vendas.misturada.id)).toBe(false);
    expect(await marca(m.vendas.v4.id)).toBe(false);
  });
});

describe('os relatórios de venda: a baixa fora, a misturada dentro, o mesmo total em todos', () => {
  it('Vendas geral: os cards, as linhas e o Tipo "Canceladas" (a baixa cancelada fora); 10/11 sem mudança', async () => {
    const rota = '/api/relatorios/vendas-geral';
    const b = await ok(rota, centro(DIA_BAIXA_INTERNA));
    expect(b.resumo).toMatchObject({
      quantidade: ESPERADO.quantidade,
      total: ESPERADO.total,
      custo: ESPERADO.custo,
      lucro: ESPERADO.lucro,
    });
    expect(b.itens.map((v: { id: string }) => v.id)).toEqual([xb.vendas.comum.id, xb.vendas.misturada.id]);
    const canceladas = await ok(rota, centro(DIA_BAIXA_INTERNA, { tipo: 'canceladas' }));
    expect(canceladas.resumo).toMatchObject({ quantidade: ESPERADO.canceladas, total: '0.00' });
    // A forma de baixa interna filtrada: só a misturada (a baixa não é venda).
    const daForma = await ok(rota, centro(DIA_BAIXA_INTERNA, { formaPagamentoId: xb.formaBaixa }));
    expect(daForma.itens.map((v: { id: string }) => v.id)).toEqual([xb.vendas.misturada.id]);
    // O agrupado por forma: a misturada em cada forma que usou, com o valor pago nela.
    const porForma = await ok(rota, centro(DIA_BAIXA_INTERNA, { agruparPor: 'forma_pagamento' }));
    const grupos = Object.fromEntries(
      porForma.itens.map((g: { chave: string; quantidade: number; total: string }) => [
        g.chave,
        [g.quantidade, g.total],
      ]),
    );
    expect(grupos).toEqual({ [m.formas.dinheiro]: [2, '25.00'], [xb.formaBaixa]: [1, '40.00'] });
    const dez = await ok(rota, centro(DIA_MASSA));
    expect(dez.resumo).toMatchObject({ quantidade: ESPERADO_CENTRO_10_11.quantidade, total: '86.00' });
    expect((await ok(rota, centro(DIA_MASSA, { tipo: 'canceladas' }))).resumo).toMatchObject({
      quantidade: ESPERADO_CENTRO_10_11.canceladas,
      total: ESPERADO_CENTRO_10_11.totalCanceladas,
    });
  });

  it('Produtos vendidos: as 2 Latas da baixa fora (a Lata da comum e o Fardo da misturada dentro)', async () => {
    const b = await ok('/api/relatorios/produtos-vendidos', centro(DIA_BAIXA_INTERNA, { visao: 'todos' }));
    const linhas = Object.fromEntries(
      b.itens.map((l: { produtoNome: string; quantidade: string; valorTotal: string }) => [
        l.produtoNome,
        [l.quantidade, l.valorTotal],
      ]),
    );
    expect(linhas).toEqual({ 'Lata 350 ml': ['1.000', '5.00'], 'Fardo 12 latas': ['1.000', '60.00'] });
    expect(b.resumo).toMatchObject({
      valorTotal: ESPERADO.total,
      custo: ESPERADO.custo,
      lucro: ESPERADO.lucro,
    });
    // O Gelo da baixa cancelada não foi vendido: continua nos "Não vendidos".
    const nao = await ok(
      '/api/relatorios/produtos-vendidos',
      centro(DIA_BAIXA_INTERNA, { visao: 'nao_vendidos' }),
    );
    expect(nao.itens.map((l: { produtoNome: string }) => l.produtoNome)).toContain('Gelo 5 kg');
  });

  it('Vendas por forma de pagamento: a forma de baixa interna só com a parte da misturada', async () => {
    const b = await ok('/api/relatorios/vendas-forma-pagamento', centro(DIA_BAIXA_INTERNA));
    expect(
      b.itens.map((l: { formaPagamentoId: string; quantidade: number; total: string }) => [
        l.formaPagamentoId,
        l.quantidade,
        l.total,
      ]),
    ).toEqual([
      [xb.formaBaixa, 1, '40.00'],
      [m.formas.dinheiro, 2, '25.00'],
    ]);
    expect(b.totalGeral).toMatchObject({ quantidade: ESPERADO.quantidade, total: ESPERADO.total });
  });

  it('Evolução de vendas: o dia 25 com 65,00; o mês com 10/11 + 25/11', async () => {
    const b = await ok('/api/relatorios/evolucao-vendas', {
      ano1: '2025',
      ano2: '2026',
      mes: '11',
      tipo: 'dia',
      lojaIds: m.lojas.centro,
    });
    const dia = (chave: string) => b.itens.find((l: { chave: string }) => l.chave === chave);
    expect(dia('25')).toMatchObject({ totalAno2: ESPERADO.total });
    expect(dia('10')).toMatchObject({ totalAno2: '86.00' });
    expect(b.totais).toMatchObject({ totalAno2: '151.00' });
  });

  it('Produtos x Clientes: a baixa com o Cliente Teste fora; a comum e a misturada dentro', async () => {
    const b = await ok('/api/relatorios/produtos-clientes', centro(DIA_BAIXA_INTERNA, { tamanho: '50' }));
    expect(
      b.itens.map((l: { vendaId: string; produtoNome: string; valor: string }) => [
        l.vendaId,
        l.produtoNome,
        l.valor,
      ]),
    ).toEqual(
      expect.arrayContaining([
        [xb.vendas.comum.id, 'Lata 350 ml', '5.00'],
        [xb.vendas.misturada.id, 'Fardo 12 latas', '60.00'],
      ]),
    );
    expect(b.total).toBe(2);
    expect(b.resumo).toMatchObject({ clientes: 1, vendas: ESPERADO.quantidade, valor: ESPERADO.total });
  });

  it('Curva ABC: o faturamento sem a baixa', async () => {
    const b = await ok('/api/relatorios/curva-abc', centro(DIA_BAIXA_INTERNA));
    expect(
      b.itens.map((l: { produtoNome: string; faturamento: string }) => [l.produtoNome, l.faturamento]),
    ).toEqual([
      ['Fardo 12 latas', '60.00'],
      ['Lata 350 ml', '5.00'],
    ]);
    expect(b.resumo).toMatchObject({ faturamento: ESPERADO.total });
  });
});

describe('o Dashboard, a sessão de caixa e a listagem de Vendas', () => {
  it('Dashboard: o total, a quantidade e o ticket médio do mês sem a baixa (10/11 + 25/11)', async () => {
    const d = await ok('/api/dashboard', { mes: '2026-11', lojaId: m.lojas.centro });
    // 86,00 em 4 (10/11) + 65,00 em 2 (25/11) = 151,00 em 6; 151 ÷ 6 = 25,1666…
    expect(d.vendas).toMatchObject({ total: '151.00', quantidade: 6, ticketMedio: '25.17' });
    expect(d.vendas.porLoja).toEqual([
      expect.objectContaining({ lojaId: m.lojas.centro, totalMes: '151.00', quantidadeMes: 6 }),
    ]);
    const dia25 = d.vendasPorDia.find((x: { dia: number }) => x.dia === 25);
    expect(dia25).toMatchObject({ total: ESPERADO.total });
  });

  it('o resumo da sessão: as vendas e as canceladas sem a baixa, e "Baixas internas: 1"', async () => {
    const s = await ok(`/api/sessoes-caixa/${xb.ponto.sessao}`);
    expect(s.vendas).toEqual({
      quantidade: ESPERADO.quantidade,
      total: ESPERADO.total,
      canceladas: ESPERADO.canceladas,
      totalCanceladas: '0.00',
      baixasInternas: ESPERADO.baixasInternas,
      totalBaixasInternas: ESPERADO.totalBaixasInternas,
    });
    // A sessão da massa comum (10/11) não muda: a V4 cancelada continua nas canceladas.
    const dez = await ok(`/api/sessoes-caixa/${m.pontos.centro.sessao}`);
    expect(dez.vendas).toMatchObject({
      quantidade: ESPERADO_CENTRO_10_11.quantidade,
      total: ESPERADO_CENTRO_10_11.total,
      canceladas: ESPERADO_CENTRO_10_11.canceladas,
      baixasInternas: 0,
    });
  });

  it('a listagem: as baixas na lista com a marca, fora dos totais; o filtro "Baixa interna"', async () => {
    const filtros = { dataInicial: DIA_BAIXA_INTERNA, dataFinal: DIA_BAIXA_INTERNA, lojaId: m.lojas.centro };
    const todas = await ok('/api/vendas', filtros);
    expect(todas.total).toBe(4);
    const marcas = Object.fromEntries(
      todas.itens.map((v: { id: string; baixaInterna: boolean }) => [v.id, v.baixaInterna]),
    );
    expect(marcas).toEqual({
      [xb.vendas.comum.id]: false,
      [xb.vendas.baixa.id]: true,
      [xb.vendas.baixaCancelada.id]: true,
      [xb.vendas.misturada.id]: false,
    });
    expect(todas.totais).toEqual({
      quantidade: ESPERADO.quantidade,
      canceladas: 0,
      totalBruto: ESPERADO.total,
      descontos: '0.00',
      totalLiquido: ESPERADO.total,
      baixasInternas: 2,
    });
    // A comparação com os relatórios (a "Venda que conta"): as finalizadas.
    const finalizadas = await ok('/api/vendas', { ...filtros, situacao: 'finalizada' });
    expect(finalizadas.total).toBe(3);
    expect(finalizadas.totais).toMatchObject({
      quantidade: ESPERADO.quantidade,
      totalLiquido: ESPERADO.total,
      baixasInternas: 1,
    });
    const so = await ok('/api/vendas', { ...filtros, baixaInterna: 'somente' });
    expect(so.itens.map((v: { id: string }) => v.id).sort()).toEqual(
      [xb.vendas.baixa.id, xb.vendas.baixaCancelada.id].sort(),
    );
    expect(so.totais).toMatchObject({ quantidade: 0, totalLiquido: '0.00', baixasInternas: 2 });
    const sem = await ok('/api/vendas', { ...filtros, baixaInterna: 'sem' });
    expect(sem.itens.map((v: { id: string }) => v.id).sort()).toEqual(
      [xb.vendas.comum.id, xb.vendas.misturada.id].sort(),
    );
    expect(sem.totais).toMatchObject({ quantidade: 2, totalLiquido: ESPERADO.total, baixasInternas: 0 });
    // 10/11 da massa comum: a V4 cancelada na quantidade, fora dos valores, como antes.
    const dez = await ok('/api/vendas', {
      dataInicial: DIA_MASSA,
      dataFinal: DIA_MASSA,
      lojaId: m.lojas.centro,
    });
    expect(dez.totais).toMatchObject({
      quantidade: 5,
      canceladas: 1,
      totalLiquido: '86.00',
      baixasInternas: 0,
    });
  });

  it('o detalhe da baixa: a marca e o motivo (a observação da venda)', async () => {
    const d = await ok(`/api/vendas/${xb.vendas.baixa.id}`);
    expect(d).toMatchObject({ baixaInterna: true, status: 'finalizada', observacao: MOTIVO_BAIXA });
    expect(d.pagamentos).toEqual([expect.objectContaining({ tipoForma: 'consumo_interno', valor: '10.00' })]);
  });
});
