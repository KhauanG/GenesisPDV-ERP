/**
 * Vendas geral (ERP 16.15; REL-B2; README da API › decisão 244) sobre a massa comum (`massa-relatorios-vendas.ts`,
 * semeada pelo push real) e os dados extras de 12/11 (o combo, o custo zero, a venda sem custo gravado e a paga em duas
 * formas): os cards e as linhas da Loja Centro em 10/11 (a V5 das 02:30 de 11/11 no dia 10, a V4 cancelada fora e só
 * ela no Tipo "Canceladas"), o decimal exato em texto, os agrupados (forma, hora com o corte de 05:00 e de 06:00,
 * cliente, caixa, data) com os filtros do "Ver vendas" somando o mesmo que a linha do grupo, os filtros de produto (o
 * combo pelos componentes), de forma ("Somente a forma") e de hora, o lucro só com `vendas.ver_lucro` (403 ao ordenar
 * por ele sem a permissão), a venda sem custo e a de custo zero, os números conferidos com a
 * `GET /vendas?situacao=finalizada`, o escopo das lojas (401, 403, 422, a de treino fora), a página (o `limit`/`offset`),
 * a Data/Hora e a Hora no fuso da loja (uma loja em `America/Manaus`), a exportação com os mesmos números, sem as colunas
 * de lucro sem `vendas.ver_lucro`, e o "só leitura" (nada gravado além da auditoria `exportar`).
 */
import {
  AGRUPAMENTOS_VENDAS_GERAL,
  filtrosVendasGeralSchema,
  lucroPct,
  markupLucroPct,
  ORDENACOES_VENDAS_GERAL,
  ticketMedio,
} from '@genesis/shared';
import type { SQL } from 'drizzle-orm';
import ExcelJS from 'exceljs';
import { PgDialect } from 'drizzle-orm/pg-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  consultar,
  criarAmbiente,
  criarUsuario,
  SENHA_TESTE,
  type Ambiente,
  type EmpresaTeste,
} from './ambiente.js';
import {
  carregarExtrasVendas,
  carregarMassaVendas,
  DIA_EXTRAS,
  DIA_MASSA,
  ESPERADO_CENTRO_10_11,
  ESPERADO_CENTRO_12_11,
  type ExtrasVendas,
  type MassaVendas,
} from './massa-relatorios-vendas.js';
import type { SessaoErp } from '../../src/auth/auth.service.js';
import { sqlVendasGeral } from '../../src/relatorios/vendas-geral.js';

let amb: Ambiente;
let emp: EmpresaTeste;
let m: MassaVendas;
let x: ExtrasVendas;
let admin: string;
/** O relatório, a exportação e `vendas.ver`, sem `vendas.ver_lucro`; só a Loja Centro. */
let semLucro: string;
/** Só `vendas.ver` (sem o relatório). */
let semRelatorio: string;
/** O relatório e `vendas.ver_lucro`, sem `relatorios.exportar`; só a Loja Centro. */
let semExportar: string;

const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });
const INEXISTENTE = '0190a000-0000-7000-8000-00000000dead';

function relatorio(token: string, query: Record<string, string>) {
  return amb.http().get('/api/relatorios/vendas-geral').query(query).set(bearer(token));
}

async function ok(token: string, query: Record<string, string>) {
  const r = await relatorio(token, query);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body;
}

const exportar = (token: string, query: Record<string, string>) =>
  amb
    .http()
    .get('/api/relatorios/vendas-geral/exportar')
    .query({ formato: 'csv', ...query })
    .set(bearer(token));
const linhasCsv = (texto: string) =>
  texto
    .replace(/^\uFEFF/, '')
    .trim()
    .split(/\r?\n/)
    .map((l) => l.split(';'));

async function perfil(chave: string, permissoes: string[]): Promise<void> {
  const [{ id }] = (await consultar<{ id: string }>(
    emp.nomeBanco,
    'insert into perfis (nome, descricao, chave_sistema) values ($1, $2, $1) returning id',
    [chave, 'teste'],
  )) as [{ id: string }];
  for (const p of permissoes)
    await consultar(emp.nomeBanco, 'insert into perfis_permissoes (perfil_id, permissao) values ($1, $2)', [
      id,
      p,
    ]);
}

/** O dia 10/11 da Loja Centro (a massa comum). */
const centro10 = () => ({ dataInicial: DIA_MASSA, dataFinal: DIA_MASSA, lojaIds: m.lojas.centro });
/** O dia 12/11 da Loja Centro (os dados extras). */
const centro12 = () => ({ dataInicial: DIA_EXTRAS, dataFinal: DIA_EXTRAS, lojaIds: m.lojas.centro });
const ids = (body: { itens: Array<{ id: string }> }) => body.itens.map((v) => v.id);

beforeAll(async () => {
  amb = await criarAmbiente();
  emp = await amb.criarEmpresa();
  admin = await amb.entrar(emp.codigo, 'admin', emp.senha);
  m = await carregarMassaVendas(amb, emp, admin);
  x = await carregarExtrasVendas(amb, emp, admin, m);
  await perfil('teste_vg_sem_lucro', ['relatorios.vendas_geral', 'relatorios.exportar', 'vendas.ver']);
  await perfil('teste_vg_sem_relatorio', ['vendas.ver', 'vendas.ver_lucro', 'relatorios.exportar']);
  await perfil('teste_vg_sem_exportar', ['relatorios.vendas_geral', 'vendas.ver_lucro']);
  await criarUsuario(emp.nomeBanco, {
    login: 'vgsemlucro',
    perfil: 'teste_vg_sem_lucro',
    lojas: [m.lojas.centro],
  });
  await criarUsuario(emp.nomeBanco, {
    login: 'vgsemrel',
    perfil: 'teste_vg_sem_relatorio',
    lojas: [m.lojas.centro],
  });
  await criarUsuario(emp.nomeBanco, {
    login: 'vgsemexp',
    perfil: 'teste_vg_sem_exportar',
    lojas: [m.lojas.centro],
  });
  semLucro = await amb.entrar(emp.codigo, 'vgsemlucro', SENHA_TESTE);
  semRelatorio = await amb.entrar(emp.codigo, 'vgsemrel', SENHA_TESTE);
  semExportar = await amb.entrar(emp.codigo, 'vgsemexp', SENHA_TESTE);
}, 300_000);

afterAll(async () => {
  await amb?.fechar();
});

describe('a visão por venda e os cards', () => {
  it('Loja Centro em 10/11: os cards conferidos à mão, em decimal exato (texto)', async () => {
    const b = await ok(admin, centro10());
    const e = ESPERADO_CENTRO_10_11;
    expect(b.agruparPor).toBe('nenhum');
    expect(b.resumo).toEqual({
      quantidade: e.quantidade,
      subtotal: e.subtotalBruto,
      acrescimos: e.acrescimos,
      descontos: e.descontos,
      total: e.total,
      custo: e.custo,
      lucro: e.lucro,
      lucroPct: e.lucroPct,
      markupPct: e.markupPct,
      ticketMedio: e.ticketMedio,
      semCusto: 0,
      custoZero: 0,
      // Sem troca no dia: o devolvido zero e o líquido igual ao total (F3-B50A).
      devolvido: '0.00',
      trocas: 0,
      liquido: e.total,
    });
    // As regras puras do shared são a conta de referência do SQL.
    expect(lucroPct(b.resumo.lucro, b.resumo.total)).toBe(b.resumo.lucroPct);
    expect(markupLucroPct(b.resumo.lucro, b.resumo.custo)).toBe(b.resumo.markupPct);
    expect(ticketMedio(b.resumo.total, b.resumo.quantidade)).toBe(b.resumo.ticketMedio);
    expect(b.total).toBe(4);
    expect(b.referencias).toEqual({ cliente: null, produto: null });
  });

  it('as linhas: V1, V2, V3 e a V5 das 02:30 de 11/11 no dia 10/11, sem a V4 cancelada', async () => {
    const b = await ok(admin, centro10());
    expect(ids(b)).toEqual([m.vendas.v1.id, m.vendas.v2.id, m.vendas.v3.id, m.vendas.v5.id]);
    const [v1, v2, v3, v5] = b.itens;
    expect(v1).toMatchObject({
      numeroExibicao: m.vendas.v1.numeroExibicao,
      lojaNome: 'Loja Centro',
      lojaCodigo: 1,
      numeroCaixa: m.pontos.centro.numero,
      clienteId: null,
      clienteNome: 'Consumidor',
      diaOperacional: DIA_MASSA,
      itens: 1,
      subtotal: '10.00',
      desconto: '0.00',
      acrescimo: '0.00',
      total: '10.00',
      custo: '6.00',
      lucro: '4.00',
      lucroPct: '40.00',
      formas: 'Dinheiro',
      canceladaEm: null,
    });
    expect(v2).toMatchObject({
      clienteId: m.cliente.id,
      clienteNome: 'Cliente Teste',
      subtotal: '55.00',
      desconto: '5.00',
      total: '50.00',
      custo: '40.00',
      lucro: '10.00',
      lucroPct: '20.00',
      formas: 'PIX',
    });
    expect(v3).toMatchObject({
      acrescimo: '1.00',
      total: '16.00',
      lucro: '7.00',
      formas: 'Cartão de débito',
    });
    expect(v5).toMatchObject({
      diaOperacional: DIA_MASSA,
      finalizadaEm: '2026-11-11T05:30:00.000Z',
      total: '10.00',
    });
    expect(v1.operadorNome).toBeTruthy();
  });

  it('confere com a GET /vendas?situacao=finalizada dos mesmos filtros (10/11 e 12/11)', async () => {
    for (const [dia, f] of [
      [DIA_MASSA, centro10()],
      [DIA_EXTRAS, centro12()],
    ] as const) {
      const lista = await amb
        .http()
        .get('/api/vendas')
        .query({ situacao: 'finalizada', lojaId: m.lojas.centro, dataInicial: dia, dataFinal: dia })
        .set(bearer(admin));
      expect(lista.status, JSON.stringify(lista.body)).toBe(200);
      const b = await ok(admin, f);
      expect(b.resumo).toMatchObject({
        quantidade: lista.body.totais.quantidade,
        subtotal: lista.body.totais.totalBruto,
        descontos: lista.body.totais.descontos,
        total: lista.body.totais.totalLiquido,
      });
      expect([...ids(b)].sort()).toEqual((lista.body.itens as Array<{ id: string }>).map((v) => v.id).sort());
    }
  });

  it('Tipo "Canceladas": só a V4, com o motivo e a forma estornada; os cards são os dela', async () => {
    const b = await ok(admin, { ...centro10(), tipo: 'canceladas' });
    expect(ids(b)).toEqual([m.vendas.v4.id]);
    expect(b.itens[0]).toMatchObject({
      total: '60.00',
      formas: 'Dinheiro',
      motivoCancelamento: 'Cliente desistiu da compra',
      canceladaEm: '2026-11-10T23:10:00.000Z',
    });
    expect(b.resumo).toMatchObject({ quantidade: 1, total: ESPERADO_CENTRO_10_11.totalCanceladas });
    // O Tipo "Trocas" (F3-B50A) é só por linha: com "Agrupado por", 422.
    const r = await relatorio(admin, { ...centro10(), tipo: 'trocas', agruparPor: 'loja' });
    expect(r.status).toBe(422);
  });

  it('12/11: a venda sem custo gravado tem o lucro nulo e fica fora do custo; a de custo zero conta como zero', async () => {
    const b = await ok(admin, centro12());
    const e = ESPERADO_CENTRO_12_11;
    expect(b.resumo).toMatchObject({
      quantidade: e.quantidade,
      subtotal: e.subtotal,
      total: e.total,
      custo: e.custo,
      lucro: e.lucro,
      lucroPct: e.lucroPct,
      markupPct: e.markupPct,
      semCusto: e.semCusto,
      custoZero: e.custoZero,
    });
    const porId = new Map((b.itens as Array<{ id: string }>).map((v) => [v.id, v]));
    expect(porId.get(x.vendas.semCusto.id)).toMatchObject({
      total: '5.00',
      custo: null,
      lucro: null,
      lucroPct: null,
    });
    expect(porId.get(x.vendas.custoZero.id)).toMatchObject({
      total: '2.00',
      custo: '0.00',
      lucro: '2.00',
      lucroPct: '100.00',
    });
    expect(porId.get(x.vendas.mista.id)).toMatchObject({ formas: 'Dinheiro + PIX', total: '60.00' });
  });

  it('sem vendas.ver_lucro: custo, lucro e porcentagens nulos (linhas e cards); ordenar por lucro = 403', async () => {
    const b = await ok(semLucro, centro10());
    expect(b.resumo).toMatchObject({
      quantidade: 4,
      total: '86.00',
      custo: null,
      lucro: null,
      lucroPct: null,
      markupPct: null,
      semCusto: null,
      custoZero: null,
      ticketMedio: '21.50',
    });
    for (const v of b.itens) expect(v).toMatchObject({ custo: null, lucro: null, lucroPct: null });
    for (const ordenar of ['lucro:desc', 'custo:asc', 'lucro_pct:desc']) {
      const r = await relatorio(semLucro, { ...centro10(), ordenar });
      expect(r.status, ordenar).toBe(403);
    }
    const g = await relatorio(semLucro, { ...centro10(), agruparPor: 'loja', ordenar: 'lucro:desc' });
    expect(g.status).toBe(403);
    expect((await relatorio(admin, { ...centro10(), ordenar: 'lucro:desc' })).status).toBe(200);
  });

  it('a ordenação pedida, com o desempate estável, e a página com o total', async () => {
    const porTotal = await ok(admin, { ...centro10(), ordenar: 'total:desc' });
    expect(ids(porTotal)).toEqual([m.vendas.v2.id, m.vendas.v3.id, m.vendas.v1.id, m.vendas.v5.id]);
    const porLucro = await ok(admin, { ...centro10(), ordenar: 'lucro:asc' });
    expect(porLucro.itens.map((v: { lucro: string }) => v.lucro)).toEqual(['4.00', '6.00', '7.00', '10.00']);
    const doisDias = { dataInicial: DIA_MASSA, dataFinal: DIA_EXTRAS, lojaIds: m.lojas.centro };
    const pagina1 = await ok(admin, { ...doisDias, tamanho: '20', pagina: '1' });
    expect(pagina1).toMatchObject({ total: 8, pagina: 1, tamanho: 20 });
    expect(pagina1.itens).toHaveLength(8);
    // A página 2 (o `offset` de 20) vem vazia, com o total do período: sem o `limit`/`offset`, ou com o deslocamento
    // errado, ela repetiria a 1.
    const pagina2 = await ok(admin, { ...doisDias, tamanho: '20', pagina: '2' });
    expect(pagina2).toMatchObject({ total: 8, pagina: 2, tamanho: 20, itens: [] });
    expect(pagina2.resumo.quantidade).toBe(8);
    // O agrupado também pagina (2 dias: a página 2 vazia).
    const grupos2 = await ok(admin, { ...doisDias, agruparPor: 'data', tamanho: '20', pagina: '2' });
    expect(grupos2).toMatchObject({ total: 2, pagina: 2, itens: [] });
    const r = await relatorio(admin, { ...centro10(), ordenar: 'grupo:asc' });
    expect(r.status).toBe(422);
  });

  it('a página (a CTE só com os ids) junta igual à lista inteira, em cada ordenação e nas duas direções', async () => {
    // Paginada, a ordem e o `offset` rodam sobre os ids e as colunas só nas linhas da página; sem página (a exportação),
    // é a consulta única. Páginas de 3 sobre as vendas da massa têm de juntar, na ordem, a lista inteira.
    const sessaoAdmin = { lojas: null, permissoes: new Set(['vendas.ver_lucro']) } as unknown as SessaoErp;
    const executar = async (consulta: SQL) => {
      const q = new PgDialect().sqlToQuery(consulta);
      return consultar<{ id: string }>(emp.nomeBanco, q.sql, q.params as unknown[]);
    };
    const f = {
      ...filtrosVendasGeralSchema.parse({ dataInicial: DIA_MASSA, dataFinal: DIA_EXTRAS }),
      corte: '05:00',
    };
    for (const campo of ORDENACOES_VENDAS_GERAL)
      for (const direcao of ['asc', 'desc'])
        for (const tipo of ['vendas', 'canceladas'] as const) {
          const fo = { ...f, tipo, ordenar: `${campo}:${direcao}` };
          const inteira = (await executar(sqlVendasGeral(sessaoAdmin, fo))).map((l) => l.id);
          expect(inteira.length, `${campo}:${direcao} ${tipo}`).toBeGreaterThan(0);
          const paginas: string[] = [];
          for (let deslocamento = 0; deslocamento < inteira.length + 3; deslocamento += 3)
            paginas.push(
              ...(await executar(sqlVendasGeral(sessaoAdmin, fo, { limite: 3, deslocamento }))).map(
                (l) => l.id,
              ),
            );
          expect(paginas, `${campo}:${direcao} ${tipo}`).toEqual(inteira);
        }
  });

  it('o agrupado paginado traz o total de grupos na própria página e junta igual à lista inteira', async () => {
    // A soma pela chave crua e o cadastro do grupo por fora; a página traz o total de grupos (`total_linhas`, a janela
    // antes do `limit`). Em cada agrupamento, ordenação e Tipo: páginas de 1 juntam a lista inteira, na ordem, e cada
    // uma diz quantos grupos há.
    const sessaoAdmin = { lojas: null, permissoes: new Set(['vendas.ver_lucro']) } as unknown as SessaoErp;
    const executar = async (consulta: SQL) => {
      const q = new PgDialect().sqlToQuery(consulta);
      return consultar<{ chave: string; rotulo: string; total_linhas?: number }>(
        emp.nomeBanco,
        q.sql,
        q.params as unknown[],
      );
    };
    const f = {
      ...filtrosVendasGeralSchema.parse({ dataInicial: DIA_MASSA, dataFinal: DIA_EXTRAS }),
      corte: '05:00',
    };
    for (const agruparPor of AGRUPAMENTOS_VENDAS_GERAL.filter((a) => a !== 'nenhum'))
      for (const ordenar of ['grupo:asc', 'total:desc', 'quantidade:asc'])
        for (const tipo of ['vendas', 'canceladas'] as const) {
          const rotulo = `${agruparPor} ${ordenar} ${tipo}`;
          const fo = { ...f, agruparPor, tipo, ordenar };
          const inteira = await executar(sqlVendasGeral(sessaoAdmin, fo));
          expect(inteira.length, rotulo).toBeGreaterThan(0);
          expect(new Set(inteira.map((g) => g.chave)).size, rotulo).toBe(inteira.length);
          const paginas: Array<{ chave: string; rotulo: string }> = [];
          for (let deslocamento = 0; deslocamento < inteira.length; deslocamento++) {
            const pagina = await executar(sqlVendasGeral(sessaoAdmin, fo, { limite: 1, deslocamento }));
            expect(
              pagina.map((g) => Number(g.total_linhas)),
              rotulo,
            ).toEqual([inteira.length]);
            paginas.push(...pagina.map(({ chave, rotulo: r }) => ({ chave, rotulo: r })));
          }
          expect(paginas, rotulo).toEqual(inteira.map(({ chave, rotulo: r }) => ({ chave, rotulo: r })));
        }
  });
});

describe('os filtros', () => {
  it('Produto: o Fardo devolve a V2 com o total da venda inteira; o combo e a lata casam pelo combo de 12/11', async () => {
    const fardo = await ok(admin, { ...centro10(), produtoId: m.produtos.fardo.id });
    expect(ids(fardo)).toEqual([m.vendas.v2.id]);
    expect(fardo.resumo.total).toBe('50.00');
    expect(fardo.referencias.produto).toEqual({
      id: m.produtos.fardo.id,
      codigo: m.produtos.fardo.codigo,
      nome: 'Fardo 12 latas',
    });
    const combo = await ok(admin, { ...centro12(), produtoId: x.combo.id });
    expect(ids(combo)).toEqual([x.vendas.combo.id]);
    expect(combo.resumo.total).toBe('18.00');
    const lata = await ok(admin, { ...centro12(), produtoId: m.produtos.lata.id });
    expect(ids(lata)).toEqual([x.vendas.combo.id, x.vendas.semCusto.id]);
  });

  it('Forma de pagamento e "Somente a forma selecionada"', async () => {
    const dinheiro = await ok(admin, {
      ...centro10(),
      formaPagamentoId: m.formas.dinheiro,
      somenteForma: 'true',
    });
    expect(ids(dinheiro)).toEqual([m.vendas.v1.id, m.vendas.v5.id]);
    // Em 12/11, a venda paga em dinheiro e PIX entra na forma, mas não no "Somente".
    const usou = await ok(admin, { ...centro12(), formaPagamentoId: m.formas.dinheiro });
    expect(ids(usou)).toEqual([x.vendas.combo.id, x.vendas.semCusto.id, x.vendas.mista.id]);
    const somente = await ok(admin, {
      ...centro12(),
      formaPagamentoId: m.formas.dinheiro,
      somenteForma: 'true',
    });
    expect(ids(somente)).toEqual([x.vendas.combo.id, x.vendas.semCusto.id]);
    const r = await relatorio(admin, { ...centro10(), somenteForma: 'true' });
    expect(r.status).toBe(422);
  });

  it('Cliente, "Sem cliente", Usuário PDV, Vendedor e "Sem vendedor"', async () => {
    const cliente = await ok(admin, { ...centro10(), clienteId: m.cliente.id });
    expect(ids(cliente)).toEqual([m.vendas.v2.id, m.vendas.v3.id]);
    expect(cliente.referencias.cliente).toMatchObject({ id: m.cliente.id, nome: 'Cliente Teste' });
    const semCliente = await ok(admin, { ...centro10(), semCliente: 'true' });
    expect(ids(semCliente)).toEqual([m.vendas.v1.id, m.vendas.v5.id]);
    expect((await ok(admin, { ...centro10(), operadorId: m.operador })).total).toBe(4);
    expect((await ok(admin, { ...centro10(), vendedorId: m.operador })).total).toBe(0);
    expect((await ok(admin, { ...centro10(), semVendedor: 'true' })).total).toBe(4);
  });

  it('Hora (a do "Ver vendas"): a hora local no fuso da loja; hora=2 é só a V5', async () => {
    expect(ids(await ok(admin, { ...centro10(), hora: '2' }))).toEqual([m.vendas.v5.id]);
    expect(ids(await ok(admin, { ...centro10(), hora: '14' }))).toEqual([m.vendas.v1.id]);
    expect((await ok(admin, { ...centro10(), hora: '5' })).total).toBe(0);
  });

  it('Caixa: com uma loja filtra; com nenhuma ou várias, 422', async () => {
    expect((await ok(admin, { ...centro10(), numeroCaixa: String(m.pontos.centro.numero) })).total).toBe(4);
    expect((await ok(admin, { ...centro10(), numeroCaixa: '99' })).total).toBe(0);
    const r = await relatorio(admin, { dataInicial: DIA_MASSA, dataFinal: DIA_MASSA, numeroCaixa: '1' });
    expect(r.status).toBe(422);
  });
});

describe('o agrupado e o "Ver vendas"', () => {
  /** Os filtros do "Ver vendas" de cada grupo devolvem as vendas cuja soma é a da linha. */
  async function conferirVerVendas(base: Record<string, string>, grupos: Array<Record<string, unknown>>) {
    for (const g of grupos) {
      const filtros = g.filtros as Record<string, string>;
      const vendas = await ok(admin, { ...base, ...filtros });
      expect(vendas.agruparPor).toBe('nenhum');
      expect(vendas.resumo.quantidade, JSON.stringify(g)).toBe(g.quantidade);
      if (g.subtotal !== null) expect(vendas.resumo.total, JSON.stringify(g)).toBe(g.total);
    }
  }

  it('por Forma de pagamento: a venda em cada forma que usou, com o valor pago nela', async () => {
    const b = await ok(admin, { ...centro10(), agruparPor: 'forma_pagamento' });
    expect(b.agruparPor).toBe('forma_pagamento');
    expect(b.itens.map((g: Record<string, unknown>) => [g.rotulo, g.quantidade, g.total])).toEqual([
      ['Cartão de Débito', 1, '16.00'],
      ['Dinheiro', 2, '20.00'],
      ['PIX', 1, '50.00'],
    ]);
    expect(b.itens[0]).toMatchObject({ subtotal: null, custo: null, lucro: null, lucroPct: null });
    expect(b.itens[1].filtros).toEqual({ formaPagamentoId: m.formas.dinheiro });
    await conferirVerVendas(centro10(), b.itens);
    // Em 12/11, a venda mista entra nas duas formas, com a parte de cada uma.
    const d12 = await ok(admin, { ...centro12(), agruparPor: 'forma_pagamento' });
    expect(d12.itens.map((g: Record<string, unknown>) => [g.rotulo, g.quantidade, g.total])).toEqual([
      ['Dinheiro', 3, '63.00'],
      ['PIX', 2, '22.00'],
    ]);
    expect(d12.total).toBe(2);
    expect(d12.resumo.total).toBe('85.00');
  });

  it('por Forma com a forma filtrada: só ela vira grupo, e o "Ver vendas" (que troca a forma) soma a linha', async () => {
    // Em 12/11, a venda paga em Dinheiro + PIX daria também o grupo da outra forma, cujo "Ver vendas" (a forma do
    // grupo no lugar da filtrada) listaria todas as vendas dela, não as da linha.
    const dinheiro = { ...centro12(), formaPagamentoId: m.formas.dinheiro };
    const b = await ok(admin, { ...dinheiro, agruparPor: 'forma_pagamento' });
    expect(b.itens.map((g: Record<string, unknown>) => [g.rotulo, g.quantidade, g.total])).toEqual([
      ['Dinheiro', 3, '63.00'],
    ]);
    expect(b.total).toBe(1);
    await conferirVerVendas(dinheiro, b.itens);
    const pix = { ...centro12(), formaPagamentoId: m.formas.pix };
    const p = await ok(admin, { ...pix, agruparPor: 'forma_pagamento' });
    expect(p.itens.map((g: Record<string, unknown>) => [g.rotulo, g.quantidade, g.total])).toEqual([
      ['PIX', 2, '22.00'],
    ]);
    await conferirVerVendas(pix, p.itens);
    // Com "Somente a forma", a mista sai (só a combo e a sem custo, pagas só em dinheiro).
    const somente = await ok(admin, { ...dinheiro, somenteForma: 'true', agruparPor: 'forma_pagamento' });
    expect(somente.itens.map((g: Record<string, unknown>) => [g.rotulo, g.quantidade, g.total])).toEqual([
      ['Dinheiro', 2, '23.00'],
    ]);
    await conferirVerVendas({ ...dinheiro, somenteForma: 'true' }, somente.itens);
  });

  it('por Hora: a V5 na linha das 02h, depois das outras; a ordem começa no corte (05:00 e 06:00)', async () => {
    const b = await ok(admin, { ...centro10(), agruparPor: 'hora' });
    expect(b.itens.map((g: Record<string, unknown>) => [g.rotulo, g.quantidade, g.total])).toEqual([
      ['14h', 1, '10.00'],
      ['15h', 1, '50.00'],
      ['18h', 1, '16.00'],
      ['02h', 1, '10.00'],
    ]);
    expect(b.itens[3].filtros).toEqual({ hora: '2' });
    await conferirVerVendas(centro10(), b.itens);
    const padrao = await ok(admin, { ...centro12(), agruparPor: 'hora' });
    expect(padrao.itens.map((g: Record<string, unknown>) => g.rotulo)).toEqual(['05h', '06h', '12h', '13h']);
    await consultar(
      emp.nomeBanco,
      `insert into configuracoes (escopo, loja_id, chave, valor)
       values ('loja', $1, 'geral.dia_operacional_hora_corte', '"06:00"')`,
      [m.lojas.centro],
    );
    try {
      const corte6 = await ok(admin, { ...centro12(), agruparPor: 'hora' });
      expect(corte6.itens.map((g: Record<string, unknown>) => g.rotulo)).toEqual([
        '06h',
        '12h',
        '13h',
        '05h',
      ]);
      // Com várias lojas vale o corte da empresa (05:00, o padrão).
      const varias = await ok(admin, {
        dataInicial: DIA_EXTRAS,
        dataFinal: DIA_EXTRAS,
        lojaIds: `${m.lojas.centro},${m.lojas.bairro}`,
        agruparPor: 'hora',
      });
      expect(varias.itens.map((g: Record<string, unknown>) => g.rotulo)).toEqual([
        '05h',
        '06h',
        '12h',
        '13h',
      ]);
    } finally {
      await consultar(
        emp.nomeBanco,
        "delete from configuracoes where escopo = 'loja' and chave = 'geral.dia_operacional_hora_corte'",
      );
    }
  });

  it('por Cliente: "Cliente Teste" 2 vendas / 66,00 e "Sem cliente" 2 / 20,00, com o "Ver vendas" de cada um', async () => {
    const b = await ok(admin, { ...centro10(), agruparPor: 'cliente' });
    expect(b.itens).toEqual([
      expect.objectContaining({
        chave: m.cliente.id,
        rotulo: 'Cliente Teste',
        quantidade: 2,
        subtotal: '70.00',
        desconto: '5.00',
        acrescimo: '1.00',
        total: '66.00',
        custo: '49.00',
        lucro: '17.00',
        lucroPct: '25.76',
        filtros: { clienteId: m.cliente.id },
      }),
      expect.objectContaining({
        chave: '',
        rotulo: 'Sem cliente',
        quantidade: 2,
        total: '20.00',
        filtros: { semCliente: 'true' },
      }),
    ]);
    await conferirVerVendas(centro10(), b.itens);
    expect(ids(await ok(admin, { ...centro10(), ...b.itens[1].filtros }))).toEqual([
      m.vendas.v1.id,
      m.vendas.v5.id,
    ]);
  });

  it('por Data, Loja, Caixa e Vendedor, com os filtros do "Ver vendas"', async () => {
    const periodo = { dataInicial: DIA_MASSA, dataFinal: DIA_EXTRAS };
    const data = await ok(admin, { ...periodo, lojaIds: m.lojas.centro, agruparPor: 'data' });
    expect(
      data.itens.map((g: Record<string, unknown>) => [g.rotulo, g.quantidade, g.total, g.filtros]),
    ).toEqual([
      ['10/11/2026', 4, '86.00', { dataInicial: DIA_MASSA, dataFinal: DIA_MASSA }],
      ['12/11/2026', 4, '85.00', { dataInicial: DIA_EXTRAS, dataFinal: DIA_EXTRAS }],
    ]);
    // O lucro do dia sem custo gravado sobre a base das vendas com custo.
    expect(data.itens[1]).toMatchObject({ custo: '50.00', lucro: '30.00', lucroPct: '37.50' });
    await conferirVerVendas({ ...periodo, lojaIds: m.lojas.centro }, data.itens);
    const loja = await ok(admin, { ...periodo, agruparPor: 'loja' });
    expect(
      loja.itens.map((g: Record<string, unknown>) => [g.rotulo, g.quantidade, g.total, g.filtros]),
    ).toEqual([
      ['1 - Loja Centro', 8, '171.00', { lojaIds: m.lojas.centro }],
      ['2 - Loja Bairro', 1, '5.00', { lojaIds: m.lojas.bairro }],
    ]);
    await conferirVerVendas(periodo, loja.itens);
    const caixa = await ok(admin, { ...periodo, agruparPor: 'caixa' });
    expect(caixa.itens.map((g: Record<string, unknown>) => [g.quantidade, g.filtros])).toEqual([
      [8, { lojaIds: m.lojas.centro, numeroCaixa: String(m.pontos.centro.numero) }],
      [1, { lojaIds: m.lojas.bairro, numeroCaixa: String(m.pontos.bairro.numero) }],
    ]);
    expect(caixa.itens[0].rotulo).toBe(`Caixa 0${m.pontos.centro.numero} · 1 - Loja Centro`);
    await conferirVerVendas(periodo, caixa.itens);
    const vendedor = await ok(admin, { ...periodo, agruparPor: 'vendedor' });
    expect(vendedor.itens).toEqual([
      expect.objectContaining({ rotulo: 'Sem vendedor', quantidade: 9, filtros: { semVendedor: 'true' } }),
    ]);
    // A ordenação do agrupado pelas somas.
    const porTotal = await ok(admin, { ...periodo, agruparPor: 'loja', ordenar: 'total:asc' });
    expect(porTotal.itens.map((g: Record<string, unknown>) => g.rotulo)).toEqual([
      '2 - Loja Bairro',
      '1 - Loja Centro',
    ]);
  });

  it('o Tipo "Canceladas" agrupado por forma usa o pagamento estornado', async () => {
    const b = await ok(admin, { ...centro10(), tipo: 'canceladas', agruparPor: 'forma_pagamento' });
    expect(b.itens.map((g: Record<string, unknown>) => [g.rotulo, g.quantidade, g.total])).toEqual([
      ['Dinheiro', 1, '60.00'],
    ]);
  });
});

describe('o escopo das lojas e o acesso', () => {
  const periodo = { dataInicial: DIA_MASSA, dataFinal: DIA_MASSA };

  it('401 sem sessão; 403 sem a permissão do relatório', async () => {
    const anonimo = await amb.http().get('/api/relatorios/vendas-geral').query(periodo);
    expect(anonimo.status).toBe(401);
    expect((await relatorio(semRelatorio, periodo)).status).toBe(403);
  });

  it('sem loja escolhida: as permitidas, sem a de treino; com o filtro, a de treino entra', async () => {
    const todas = await ok(admin, periodo);
    expect(todas.resumo).toMatchObject({ quantidade: 5, total: '91.00' });
    expect(todas.itens.some((v: { id: string }) => v.id === m.vendaTreino.id)).toBe(false);
    const comTreino = await ok(admin, { ...periodo, treino: 'incluir' });
    expect(comTreino.resumo).toMatchObject({ quantidade: 6, total: '101.00' });
    const soTreino = await ok(admin, { ...periodo, treino: 'somente' });
    expect(ids(soTreino)).toEqual([m.vendaTreino.id]);
    // O usuário só da Loja Centro vê só a Centro.
    const restrito = await ok(semLucro, periodo);
    expect(restrito.resumo).toMatchObject({ quantidade: 4, total: '86.00' });
    expect(restrito.itens.every((v: { lojaNome: string }) => v.lojaNome === 'Loja Centro')).toBe(true);
  });

  it('403 com a loja fora das permitidas; 422 com a inexistente; 422 com o período maior que 366 dias', async () => {
    const fora = await relatorio(semLucro, { ...periodo, lojaIds: m.lojas.bairro });
    expect(fora.status).toBe(403);
    const inexistente = await relatorio(admin, { ...periodo, lojaIds: INEXISTENTE });
    expect(inexistente.status).toBe(422);
    expect(JSON.stringify(inexistente.body)).toContain('Loja não encontrada');
    const longo = await relatorio(admin, { dataInicial: '2025-11-09', dataFinal: DIA_MASSA });
    expect(longo.status).toBe(422);
    expect(JSON.stringify(longo.body)).toContain('O período vai até 366 dias');
  });
});

describe('o fuso da loja', () => {
  it('a Data/Hora (tela e arquivo) e a Hora (filtro e agrupado) no fuso de cada loja (Manaus, UTC−4)', async () => {
    // A venda da Loja Bairro: 17:30 UTC = 14:30 em Brasília e 13:30 em Manaus.
    await consultar(emp.nomeBanco, "update lojas set fuso_horario = 'America/Manaus' where id = $1", [
      m.lojas.bairro,
    ]);
    try {
      const bairro = { dataInicial: DIA_MASSA, dataFinal: DIA_MASSA, lojaIds: m.lojas.bairro };
      const b = await ok(admin, bairro);
      expect(b.itens).toEqual([
        expect.objectContaining({
          id: m.vendaBairro.id,
          lojaFuso: 'America/Manaus',
          finalizadaEm: '2026-11-10T17:30:00.000Z',
        }),
      ]);
      const horas = await ok(admin, { ...bairro, agruparPor: 'hora' });
      expect(horas.itens.map((g: Record<string, unknown>) => [g.rotulo, g.quantidade, g.filtros])).toEqual([
        ['13h', 1, { hora: '13' }],
      ]);
      expect(ids(await ok(admin, { ...bairro, hora: '13' }))).toEqual([m.vendaBairro.id]);
      // O arquivo mostra a mesma hora da tela e do grupo; a Loja Centro continua na hora de Brasília.
      const todas = await exportar(admin, {
        dataInicial: DIA_MASSA,
        dataFinal: DIA_MASSA,
        ordenar: 'numero:asc',
      });
      expect(todas.status, todas.text).toBe(200);
      const [cab, ...linhas] = linhasCsv(todas.text);
      const col = (nome: string) => cab!.indexOf(nome);
      const porVenda = new Map(linhas.map((l) => [l[col('Venda')], l[col('Data/hora')]]));
      expect(porVenda.get(m.vendaBairro.numeroExibicao)).toBe('10/11/2026 13:30');
      expect(porVenda.get(m.vendas.v1.numeroExibicao)).toBe('10/11/2026 14:00');
      expect((await ok(admin, centro10())).itens[0].lojaFuso).toBe('America/Sao_Paulo');
    } finally {
      await consultar(emp.nomeBanco, "update lojas set fuso_horario = 'America/Sao_Paulo' where id = $1", [
        m.lojas.bairro,
      ]);
    }
  });
});

describe('a exportação', () => {
  it('o CSV com as mesmas linhas e números da tela, com as colunas de lucro', async () => {
    const r = await exportar(admin, centro10());
    expect(r.status, r.text).toBe(200);
    const [cabecalho, ...linhas] = linhasCsv(r.text);
    expect(cabecalho).toEqual([
      'Loja',
      'Caixa',
      'Venda',
      'Cliente',
      'Dia operacional',
      'Data/hora',
      'Usuário',
      'Vendedor',
      'Itens',
      'SubTotal',
      'Desconto',
      'Acréscimo',
      'Custo',
      'Total',
      'Lucro R$',
      'Lucro %',
      'Formas de pagamento',
    ]);
    const col = (nome: string) => cabecalho!.indexOf(nome);
    expect(linhas.map((l) => l[col('Venda')])).toEqual([
      m.vendas.v1.numeroExibicao,
      m.vendas.v2.numeroExibicao,
      m.vendas.v3.numeroExibicao,
      m.vendas.v5.numeroExibicao,
    ]);
    expect(linhas.map((l) => Number(l[col('Total')]!.replace(',', '.')))).toEqual([10, 50, 16, 10]);
    expect(linhas.map((l) => Number(l[col('Lucro R$')]!.replace(',', '.')))).toEqual([4, 10, 7, 6]);
    expect(linhas.map((l) => l[col('Dia operacional')])).toEqual([
      DIA_MASSA,
      DIA_MASSA,
      DIA_MASSA,
      DIA_MASSA,
    ]);
    expect(linhas[1]![col('Cliente')]).toBe('Cliente Teste');
  });

  it('o Excel: a célula Caixa do caixa do PDV continua número (só o caixa 0 vira o texto "ERP", F3-B57)', async () => {
    const r = await exportar(admin, { ...centro10(), formato: 'xlsx' })
      .buffer(true)
      .parse((res, cb) => {
        const partes: Buffer[] = [];
        res.on('data', (b: Buffer) => partes.push(b));
        res.on('end', () => cb(null, Buffer.concat(partes)));
      });
    expect(r.status).toBe(200);
    const livro = new ExcelJS.Workbook();
    await livro.xlsx.load(r.body as unknown as ArrayBuffer);
    const linhas: unknown[][] = [];
    livro.worksheets[0]!.eachRow((l) => linhas.push((l.values as unknown[]).slice(1)));
    const [cabecalho, ...dados] = linhas as [string[], ...unknown[][]];
    expect(dados).toHaveLength(4);
    for (const l of dados) expect(typeof l[cabecalho.indexOf('Caixa')]).toBe('number');
  });

  it('o agrupado sai agrupado; o Tipo "Canceladas" leva o motivo', async () => {
    const g = await exportar(admin, { ...centro10(), agruparPor: 'forma_pagamento' });
    expect(g.status, g.text).toBe(200);
    const [cab, ...linhas] = linhasCsv(g.text);
    expect(cab).toEqual([
      'Forma de pagamento',
      'Qtd vendas',
      'SubTotal',
      'Desconto',
      'Acréscimo',
      'Custo',
      'Total pago na forma',
      'Lucro R$',
      'Lucro %',
    ]);
    expect(linhas.map((l) => [l[0], l[1], Number(l[6]!.replace(',', '.'))])).toEqual([
      ['Cartão de Débito', '1', 16],
      ['Dinheiro', '2', 20],
      ['PIX', '1', 50],
    ]);
    const c = await exportar(admin, { ...centro10(), tipo: 'canceladas' });
    expect(c.status, c.text).toBe(200);
    const [cabC, linhaC] = linhasCsv(c.text);
    expect(cabC!.slice(-2)).toEqual(['Cancelada em', 'Motivo do cancelamento']);
    expect(linhaC!.at(-1)).toBe('Cliente desistiu da compra');
  });

  it('sem vendas.ver_lucro: sem as colunas de lucro, só as lojas permitidas; a de fora = 403', async () => {
    const r = await exportar(semLucro, { dataInicial: DIA_MASSA, dataFinal: DIA_MASSA });
    expect(r.status, r.text).toBe(200);
    const [cabecalho, ...linhas] = linhasCsv(r.text);
    expect(cabecalho).not.toContain('Custo');
    expect(cabecalho).not.toContain('Lucro R$');
    expect(cabecalho).not.toContain('Lucro %');
    expect(cabecalho).toContain('Total');
    expect(linhas).toHaveLength(4);
    expect(linhas.every((l) => l[0] === '1 - Loja Centro')).toBe(true);
    const agrupado = await exportar(semLucro, { ...centro10(), agruparPor: 'cliente' });
    expect(linhasCsv(agrupado.text)[0]).not.toContain('Lucro R$');
    const fora = await exportar(semLucro, {
      dataInicial: DIA_MASSA,
      dataFinal: DIA_MASSA,
      lojaIds: m.lojas.bairro,
    });
    expect(fora.status).toBe(403);
    const ordenada = await exportar(semLucro, { ...centro10(), ordenar: 'lucro:desc' });
    expect(ordenada.status).toBe(403);
  });

  it('sem relatorios.exportar = 403; a loja inexistente = 422', async () => {
    expect((await exportar(semExportar, centro10())).status).toBe(403);
    expect((await exportar(admin, { ...centro10(), lojaIds: INEXISTENTE })).status).toBe(422);
  });

  it('só leitura: a consulta e a exportação não gravam nada no banco da empresa além da auditoria `exportar`', async () => {
    /**
     * O retrato de cada tabela do banco da empresa (as partições, uma a uma): as linhas e as com `xmin` a partir da
     * marca (inseridas ou atualizadas depois dela; a apagada muda a contagem).
     */
    async function retrato(marca: string): Promise<Map<string, { linhas: number; novas: number }>> {
      const contar = (onde: string) =>
        `(xpath('/row/n/text()', query_to_xml(format('select count(*) as n from %s ${onde}', c.oid::regclass), false, true, '')))[1]::text::bigint`;
      const linhas = await consultar<{ tabela: string; linhas: string; novas: string }>(
        emp.nomeBanco,
        `select c.oid::regclass::text as tabela, ${contar('')} as linhas,
                ${contar(`where xmin::text::bigint >= ${BigInt(marca)}`)} as novas
           from pg_class c join pg_namespace n on n.oid = c.relnamespace
          where c.relkind = 'r' and n.nspname not in ('pg_catalog', 'information_schema') and n.nspname !~ '^pg_'`,
      );
      return new Map(linhas.map((l) => [l.tabela, { linhas: Number(l.linhas), novas: Number(l.novas) }]));
    }
    const [{ marca }] = (await consultar<{ marca: string }>(
      emp.nomeBanco,
      'select (pg_snapshot_xmax(pg_current_snapshot())::text::bigint % 4294967296)::text as marca',
    )) as [{ marca: string }];
    const antes = await retrato(marca);
    await ok(admin, centro10());
    await ok(admin, { ...centro12(), agruparPor: 'forma_pagamento' });
    await ok(semLucro, { ...centro10(), agruparPor: 'cliente' });
    const arquivo = await exportar(admin, centro10());
    expect(arquivo.status, arquivo.text).toBe(200);
    const depois = await retrato(marca);
    const mudaram = [...depois]
      .filter(([t, d]) => d.novas > 0 || d.linhas !== antes.get(t)?.linhas)
      .map(([t, d]) => ({ tabela: t, linhas: d.linhas - (antes.get(t)?.linhas ?? 0), novas: d.novas }));
    // Só a partição da auditoria do mês, com a linha da exportação.
    expect(mudaram).toEqual([{ tabela: expect.stringMatching(/^auditoria_/), linhas: 1, novas: 1 }]);
    const [{ n }] = (await consultar<{ n: number }>(
      emp.nomeBanco,
      `select count(*)::int as n from auditoria
        where acao = 'exportar' and localizacao = 'Relatórios › Vendas geral' and xmin::text::bigint >= $1`,
      [marca],
    )) as [{ n: number }];
    expect(n).toBe(1);
  });
});
