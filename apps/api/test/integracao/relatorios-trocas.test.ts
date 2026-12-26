/**
 * Trocas e devoluções nos relatórios de venda (F3-B50A; D221; ERP 16.11, 16.13, 16.15, 16.17 e o Dashboard; README da
 * API › decisão 275) sobre a massa comum (`massa-relatorios-vendas.ts`, semeada pelo push real) e os dados extras das
 * trocas, de 21/11 (`carregarExtrasTrocas`: a troca parcial, a total com avaria, a de produzido, a sem venda de origem,
 * a cancelada, a troca imediata, a feita num dia posterior ao da venda e a feita no ERP), com a conta à mão:
 *
 * - o dia da venda original (10/11) com os mesmos números de antes da troca (`ESPERADO_CENTRO_10_11`);
 * - no dia da troca (21/11, Loja Centro): vendas 65,00 em 5, devolvido 100,00 em 6 trocas (a cancelada fora), líquido
 *   −35,00, o mesmo no Vendas geral, nos Produtos vendidos, na Curva ABC, na Evolução e no Dashboard;
 * - a troca imediata sem contar a mercadoria duas vezes (as Latas: 8 vendidas − 3 devolvidas = 5 líquidas);
 * - o Tipo "Trocas" do Vendas geral (tela e arquivo iguais), a troca do ERP no dia do corte, os Produtos x Clientes com
 *   o cliente da venda de origem (senão o da troca) e, sem `vendas.ver_lucro`, o custo e o lucro nulos;
 * - os filtros do lado da troca (o vendedor da venda de origem, o "sem vendedor", o operador e o caixa da troca, a hora
 *   local, o "sem cliente", a loja de treino fora por padrão e as lojas permitidas sem `lojaIds`) e o "Considerar
 *   descontos: Não" (o preço de tabela do item de origem; na troca sem origem, o valor pago);
 * - a exportação (tela × arquivo) dos Produtos vendidos, da Curva ABC, dos Produtos x Clientes (com o total de linhas
 *   que decide a tarefa) e da Evolução no dia das trocas;
 * - em 23/11, na Loja Bairro (`DIA_TROCAS_BAIRRO`): a troca com dois itens (o custo da entrada casado por item e, com o
 *   filtro de produto, a troca inteira) e a troca de uma venda que a nuvem ainda não recebeu ("Venda ainda não
 *   sincronizada", não "Sem venda de origem");
 * - no Dashboard, o "Devolvido hoje" (uma troca do ERP de agora) e a loja inativa só com troca (no devolvido do mês,
 *   fora do "por loja").
 */
import { diaOperacionalEm } from '@genesis/shared';
import { uuidv7 } from 'uuidv7';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  consultar,
  criarAmbiente,
  criarLoja,
  criarUsuario,
  SENHA_TESTE,
  type Ambiente,
  type EmpresaTeste,
} from './ambiente.js';
import {
  carregarExtrasTrocas,
  carregarMassaVendas,
  DIA_MASSA,
  DIA_TROCAS,
  DIA_TROCAS_BAIRRO,
  ESPERADO_CENTRO_10_11,
  type ExtrasTrocas,
  type MassaVendas,
} from './massa-relatorios-vendas.js';

let amb: Ambiente;
let emp: EmpresaTeste;
let m: MassaVendas;
let xt: ExtrasTrocas;
let admin: string;
/** Os relatórios e a exportação, sem `vendas.ver_lucro`; só a Loja Centro. */
let semLucro: string;

const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });

async function ok(token: string, rota: string, query: Record<string, string>) {
  const r = await amb.http().get(rota).query(query).set(bearer(token));
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body;
}
const linhasCsv = (texto: string) =>
  texto
    .replace(/^\uFEFF/, '')
    .trim()
    .split(/\r?\n/)
    .map((l) => l.split(';'));

/** Um dia da Loja Centro. */
const centro = (dia: string, extra: Record<string, string> = {}) => ({
  dataInicial: dia,
  dataFinal: dia,
  lojaIds: m.lojas.centro,
  ...extra,
});
/** O dia 23/11 da Loja Bairro (a T8 com dois itens e a T9 da venda que ainda não chegou). */
const bairro23 = (extra: Record<string, string> = {}) => ({
  dataInicial: DIA_TROCAS_BAIRRO,
  dataFinal: DIA_TROCAS_BAIRRO,
  lojaIds: m.lojas.bairro,
  ...extra,
});
/** O número do CSV (vírgula decimal). */
const n = (v: string | undefined) => Number((v ?? '').replace(',', '.'));
/** A exportação em CSV de um relatório, já em linhas (a primeira é o cabeçalho). */
async function csv(rota: string, query: Record<string, string>, token = admin) {
  const r = await amb
    .http()
    .get(`${rota}/exportar`)
    .query({ formato: 'csv', ...query })
    .set(bearer(token));
  expect(r.status, r.text).toBe(200);
  const [cabecalho, ...linhas] = linhasCsv(r.text);
  return { col: (nome: string) => cabecalho!.indexOf(nome), cabecalho: cabecalho!, linhas };
}
/** O custo da entrada de cada item de uma troca, na ordem dos itens (`documento_item_id` = a linha da troca). */
const custosPorItem = async (troca: string) =>
  (
    await consultar<{ c: string }>(
      emp.nomeBanco,
      `select coalesce(sum(m.custo_total), 0)::numeric(15, 2)::text as c
         from itens_troca it left join movimentos_estoque m
           on m.documento_tipo = 'troca' and m.documento_id = it.troca_id and m.documento_item_id = it.id
        where it.troca_id = $1 group by it.id, it.sequencia order by it.sequencia`,
      [troca],
    )
  ).map((r) => r.c);

beforeAll(async () => {
  amb = await criarAmbiente();
  emp = await amb.criarEmpresa();
  admin = await amb.entrar(emp.codigo, 'admin', emp.senha);
  m = await carregarMassaVendas(amb, emp, admin);
  xt = await carregarExtrasTrocas(amb, emp, admin, m);
  const [{ id }] = (await consultar<{ id: string }>(
    emp.nomeBanco,
    "insert into perfis (nome, descricao, chave_sistema) values ('teste_trocas_sem_lucro', 'teste', 'teste_trocas_sem_lucro') returning id",
  )) as [{ id: string }];
  for (const p of [
    'relatorios.vendas_geral',
    'relatorios.produtos_vendidos',
    'relatorios.curva_abc',
    'relatorios.exportar',
  ])
    await consultar(emp.nomeBanco, 'insert into perfis_permissoes (perfil_id, permissao) values ($1, $2)', [
      id,
      p,
    ]);
  await criarUsuario(emp.nomeBanco, {
    login: 'trocassemlucro',
    perfil: 'teste_trocas_sem_lucro',
    lojas: [m.lojas.centro],
  });
  semLucro = await amb.entrar(emp.codigo, 'trocassemlucro', SENHA_TESTE);
}, 300_000);

afterAll(async () => {
  await amb?.fechar();
});

describe('o custo da entrada de cada troca (a base dos números à mão)', () => {
  it('Lata a 3,00, Gelo a 4,00 (na avaria e sem origem), Fardo a 40,00; o produzido e a do ERP sem entrada', async () => {
    const custo = async (troca: string) =>
      (
        (await consultar<{ c: string | null }>(
          emp.nomeBanco,
          `select sum(custo_total)::numeric(15, 2)::text as c from movimentos_estoque
            where documento_tipo = 'troca' and documento_id = $1`,
          [troca],
        )) as [{ c: string | null }]
      )[0].c;
    const t = xt.trocas;
    expect([
      await custo(t.t1.id),
      await custo(t.t2.id),
      await custo(t.t3.id),
      await custo(t.t4.id),
      await custo(t.t5.id),
      await custo(t.t7.id),
      await custo(t.erp.id),
    ]).toEqual(['3.00', '4.00', '40.00', null, '4.00', '6.00', null]);
  });
});

describe('Vendas geral (ERP 16.15)', () => {
  const rota = '/api/relatorios/vendas-geral';

  it('o dia da venda original (10/11) com os mesmos números de antes da troca do Fardo (T3, em 21/11)', async () => {
    const b = await ok(admin, rota, centro(DIA_MASSA));
    expect(b.tipo).toBe('vendas');
    expect(b.resumo).toMatchObject({
      quantidade: ESPERADO_CENTRO_10_11.quantidade,
      total: '86.00',
      custo: '59.00',
      lucro: '27.00',
      devolvido: '0.00',
      trocas: 0,
      liquido: '86.00',
    });
  });

  it('no dia da troca: o total cobrado, o devolvido das 6 trocas (a cancelada fora) e o líquido', async () => {
    const b = await ok(admin, rota, centro(DIA_TROCAS));
    expect(b.resumo).toMatchObject({
      quantidade: 5,
      total: '65.00',
      devolvido: '100.00',
      trocas: 6,
      liquido: '-35.00',
    });
    // Cada venda continua com o total cobrado (a VT3, trocada inteira, continua 10,00).
    expect(b.itens.map((v: { total: string }) => v.total)).toEqual([
      '20.00',
      '10.00',
      '10.00',
      '15.00',
      '10.00',
    ]);
  });

  it('o devolvido segue os filtros da troca: o cliente (o da venda de origem, senão o da troca) e o produto', async () => {
    const cliente = await ok(admin, rota, centro(DIA_TROCAS, { clienteId: m.cliente.id }));
    // VT1 20 + VT4 15; T1 5 + T3 50 (o cliente da V2) + T4 15 + T5 10 (o da troca).
    expect(cliente.resumo).toMatchObject({
      total: '35.00',
      devolvido: '80.00',
      trocas: 4,
      liquido: '-45.00',
    });
    const lata = await ok(admin, rota, centro(DIA_TROCAS, { produtoId: m.produtos.lata.id }));
    // VT1, VT3 e VT5; T1 e T7.
    expect(lata.resumo).toMatchObject({ total: '40.00', devolvido: '15.00', trocas: 2, liquido: '25.00' });
  });

  it('os outros filtros da troca: vendedor, operador, caixa, hora, sem cliente, treino e as lojas permitidas', async () => {
    const r = async (token: string, q: Record<string, string>) => (await ok(token, rota, q)).resumo;
    // Nenhuma venda de 21/11 tem vendedor: com o operador como vendedor, nada (o vendedor é o da venda de origem, não o
    // operador da troca); "sem vendedor", todas, a T5 (sem venda de origem) inclusa.
    expect(await r(admin, centro(DIA_TROCAS, { vendedorId: m.operador }))).toMatchObject({
      total: '0.00',
      devolvido: '0.00',
      trocas: 0,
    });
    expect(await r(admin, centro(DIA_TROCAS, { semVendedor: 'true' }))).toMatchObject({
      total: '65.00',
      devolvido: '100.00',
      trocas: 6,
    });
    // Em 23/11 na Loja Bairro: a VB tem o vendedor (a T8 entra com ele); a T9, da venda que não chegou, fica "sem".
    expect(await r(admin, bairro23({ vendedorId: xt.vendedor }))).toMatchObject({
      total: '15.00',
      devolvido: '15.00',
      trocas: 1,
    });
    expect(await r(admin, bairro23({ semVendedor: 'true' }))).toMatchObject({
      quantidade: 0,
      devolvido: '5.00',
      trocas: 1,
    });
    // O operador e o caixa são os da troca.
    expect(await r(admin, centro(DIA_TROCAS, { operadorId: m.operador }))).toMatchObject({
      devolvido: '100.00',
    });
    expect(await r(admin, centro(DIA_TROCAS, { operadorId: xt.vendedor }))).toMatchObject({
      devolvido: '0.00',
      trocas: 0,
    });
    expect(await r(admin, centro(DIA_TROCAS, { numeroCaixa: String(xt.ponto.numero) }))).toMatchObject({
      total: '65.00',
      devolvido: '100.00',
      trocas: 6,
    });
    expect(await r(admin, centro(DIA_TROCAS, { numeroCaixa: String(m.pontos.centro.numero) }))).toMatchObject(
      { quantidade: 0, devolvido: '0.00', trocas: 0 },
    );
    // A hora local da troca: às 14h, a VT1 (14:00) e a T1 (14:30); a T6 (14:40) é a cancelada.
    expect(await r(admin, centro(DIA_TROCAS, { hora: '14' }))).toMatchObject({
      total: '20.00',
      devolvido: '5.00',
      trocas: 1,
    });
    // Sem cliente: VT2, VT3 e VT5; T2 e T7 (a T5, sem origem, tem o cliente na troca).
    expect(await r(admin, centro(DIA_TROCAS, { semCliente: 'true' }))).toMatchObject({
      total: '30.00',
      devolvido: '20.00',
      trocas: 2,
    });
    // Sem lojaIds: a Centro (100,00) e a troca do ERP da Bairro (5,00); a de treino (10,00) só se incluída.
    const todas = { dataInicial: DIA_TROCAS, dataFinal: DIA_TROCAS };
    expect(await r(admin, todas)).toMatchObject({ total: '65.00', devolvido: '105.00', trocas: 7 });
    expect(await r(admin, { ...todas, treino: 'incluir' })).toMatchObject({ devolvido: '115.00', trocas: 8 });
    // O usuário só da Centro, sem lojaIds: as lojas permitidas valem também na troca (sem os 5,00 da Bairro).
    expect(await r(semLucro, todas)).toMatchObject({ total: '65.00', devolvido: '100.00', trocas: 6 });
  });

  it('com a forma de pagamento, o devolvido não se aplica; nas canceladas, também não', async () => {
    const forma = await ok(admin, rota, centro(DIA_TROCAS, { formaPagamentoId: m.formas.dinheiro }));
    expect(forma.resumo).toMatchObject({ total: '65.00', devolvido: null, trocas: null, liquido: null });
    const canceladas = await ok(admin, rota, centro(DIA_TROCAS, { tipo: 'canceladas' }));
    expect(canceladas.resumo).toMatchObject({ quantidade: 0, devolvido: null, liquido: null });
  });

  it('Tipo "Trocas": uma linha por troca registrada, com a venda de origem, a resolução e o devolvido', async () => {
    const b = await ok(admin, rota, centro(DIA_TROCAS, { tipo: 'trocas' }));
    expect(b).toMatchObject({ tipo: 'trocas', agruparPor: 'nenhum', total: 6 });
    expect(b.resumo).toMatchObject({ quantidade: 6, total: '100.00', custo: '57.00', devolvido: null });
    const t = xt.trocas;
    expect(
      b.itens.map((l: Record<string, unknown>) => [
        l.codigo,
        l.vendaOrigemNumero,
        l.clienteNome,
        l.resolucao,
        l.diaOperacional,
        l.valorDevolvido,
        l.custo,
      ]),
    ).toEqual([
      [t.t1.codigo, xt.vendas.vt1.numeroExibicao, 'Cliente Teste', 'vale_troca', DIA_TROCAS, '5.00', '3.00'],
      [t.t2.codigo, xt.vendas.vt2.numeroExibicao, 'Consumidor', 'dinheiro', DIA_TROCAS, '10.00', '4.00'],
      [
        t.t7.codigo,
        xt.vendas.vt3.numeroExibicao,
        'Consumidor',
        'troca_imediata',
        DIA_TROCAS,
        '10.00',
        '6.00',
      ],
      [t.t4.codigo, xt.vendas.vt4.numeroExibicao, 'Cliente Teste', 'vale_troca', DIA_TROCAS, '15.00', '0.00'],
      [t.t5.codigo, null, 'Cliente Teste', 'dinheiro', DIA_TROCAS, '10.00', '4.00'],
      // A troca do Fardo da V2 (10/11), às 06:30 de 22/11, na sessão de 21/11.
      [t.t3.codigo, m.vendas.v2.numeroExibicao, 'Cliente Teste', 'vale_troca', DIA_TROCAS, '50.00', '40.00'],
    ]);
    expect(b.itens[0]).toMatchObject({
      origem: 'pdv',
      lojaNome: 'Loja Centro',
      numeroCaixa: xt.ponto.numero,
      itens: 1,
    });
    // A T3 não aparece no dia 22/11 (o dia do corte): o dia é o da sessão.
    expect((await ok(admin, rota, centro('2026-11-22', { tipo: 'trocas' }))).total).toBe(0);
    // A ordenação pelo valor devolvido.
    const porValor = await ok(admin, rota, centro(DIA_TROCAS, { tipo: 'trocas', ordenar: 'total:desc' }));
    expect(porValor.itens.map((l: { valorDevolvido: string }) => l.valorDevolvido)).toEqual([
      '50.00',
      '15.00',
      '10.00',
      '10.00',
      '10.00',
      '5.00',
    ]);
  });

  it('a troca feita no ERP conta no dia operacional de ocorrida_em pelo corte da loja (04:30 de 22/11 = 21/11)', async () => {
    const bairro = (dia: string) => ({
      dataInicial: dia,
      dataFinal: dia,
      lojaIds: m.lojas.bairro,
      tipo: 'trocas',
    });
    const b = await ok(admin, rota, bairro(DIA_TROCAS));
    expect(b.itens).toEqual([
      expect.objectContaining({
        codigo: xt.trocas.erp.codigo,
        origem: 'erp',
        vendaOrigemNumero: m.vendaBairro.numeroExibicao,
        valorDevolvido: '5.00',
        custo: '0.00',
      }),
    ]);
    expect((await ok(admin, rota, bairro('2026-11-22'))).total).toBe(0);
    // No Tipo "Vendas" da Loja Bairro em 21/11: sem venda, o devolvido da troca do ERP.
    const vendas = await ok(admin, rota, { ...bairro(DIA_TROCAS), tipo: 'vendas' });
    expect(vendas.resumo).toMatchObject({
      quantidade: 0,
      total: '0.00',
      devolvido: '5.00',
      liquido: '-5.00',
    });
  });

  it('o Tipo "Trocas" no arquivo com os números da tela; sem vendas.ver_lucro, sem o custo', async () => {
    const exportar = (token: string) =>
      amb
        .http()
        .get(`${rota}/exportar`)
        .query({ formato: 'csv', ...centro(DIA_TROCAS, { tipo: 'trocas' }) })
        .set(bearer(token));
    const r = await exportar(admin);
    expect(r.status, r.text).toBe(200);
    const [cabecalho, ...linhas] = linhasCsv(r.text);
    expect(cabecalho).toContain('Custo da entrada');
    const col = (nome: string) => cabecalho!.indexOf(nome);
    expect(
      linhas.map((l) => [l[col('Troca')], l[col('Venda de origem')], n(l[col('Valor devolvido')])]),
    ).toEqual([
      [String(xt.trocas.t1.codigo), xt.vendas.vt1.numeroExibicao, 5],
      [String(xt.trocas.t2.codigo), xt.vendas.vt2.numeroExibicao, 10],
      [String(xt.trocas.t7.codigo), xt.vendas.vt3.numeroExibicao, 10],
      [String(xt.trocas.t4.codigo), xt.vendas.vt4.numeroExibicao, 15],
      [String(xt.trocas.t5.codigo), 'Sem venda de origem', 10],
      [String(xt.trocas.t3.codigo), m.vendas.v2.numeroExibicao, 50],
    ]);
    expect(linhas.map((l) => l[col('Resolução')])).toContain('Troca imediata (vale usado na venda nova)');
    const s = await exportar(semLucro);
    expect(s.status, s.text).toBe(200);
    expect(linhasCsv(s.text)[0]).not.toContain('Custo da entrada');
    // Na tela, sem `vendas.ver_lucro`, o custo nulo.
    const tela = await ok(semLucro, rota, centro(DIA_TROCAS, { tipo: 'trocas' }));
    expect(tela.resumo.custo).toBeNull();
    expect(tela.itens.every((l: { custo: string | null }) => l.custo === null)).toBe(true);
  });

  it('a troca com dois itens (T8): os itens, o valor e o custo somados, cada item com o custo da sua entrada', async () => {
    // A Lata e o Gelo da VB entram a 3,00 e a 4,00, cada um na linha da troca dele.
    expect(await custosPorItem(xt.trocas.t8.id)).toEqual(['3.00', '4.00']);
    const [custoT9] = await custosPorItem(xt.trocas.t9.id);
    const b = await ok(admin, rota, bairro23({ tipo: 'trocas' }));
    expect(b.total).toBe(2);
    expect(b.itens[0]).toMatchObject({
      codigo: xt.trocas.t8.codigo,
      itens: 2,
      valorDevolvido: '15.00',
      custo: '7.00',
      vendaOrigemId: xt.vendas.vb.id,
      vendaOrigemNumero: xt.vendas.vb.numeroExibicao,
      semVendaOrigem: false,
    });
    expect(b.resumo).toMatchObject({ quantidade: 2, total: '20.00' });
    expect(Number(b.resumo.custo)).toBeCloseTo(7 + Number(custoT9), 2);
    // Com o filtro de produto entra a troca que devolveu o produto, com todos os itens (o Gelo junto com a Lata).
    const gelo = await ok(admin, rota, bairro23({ tipo: 'trocas', produtoId: m.produtos.gelo.id }));
    expect(gelo.itens).toEqual([
      expect.objectContaining({
        codigo: xt.trocas.t8.codigo,
        itens: 2,
        valorDevolvido: '15.00',
        custo: '7.00',
      }),
    ]);
    expect((await ok(admin, rota, bairro23({ produtoId: m.produtos.lata.id }))).resumo).toMatchObject({
      total: '15.00',
      devolvido: '20.00',
      trocas: 2,
      liquido: '-5.00',
    });
    expect((await ok(admin, rota, bairro23({ produtoId: m.produtos.gelo.id }))).resumo).toMatchObject({
      total: '15.00',
      devolvido: '15.00',
      trocas: 1,
      liquido: '0.00',
    });
  });

  it('a troca de uma venda que ainda não chegou (T9): "Venda ainda não sincronizada", não "Sem venda de origem"', async () => {
    const b = await ok(admin, rota, bairro23({ tipo: 'trocas' }));
    // O id vem da troca (a venda chega depois); o número, só com a venda na nuvem.
    expect(b.itens[1]).toMatchObject({
      codigo: xt.trocas.t9.codigo,
      vendaOrigemId: xt.vendaNaoSincronizadaId,
      vendaOrigemNumero: null,
      semVendaOrigem: false,
      clienteNome: 'Consumidor',
      valorDevolvido: '5.00',
    });
    // A T5 (registrada sem venda de origem) continua "sem venda de origem".
    const t5 = (await ok(admin, rota, centro(DIA_TROCAS, { tipo: 'trocas' }))).itens.find(
      (l: { codigo: number }) => l.codigo === xt.trocas.t5.codigo,
    );
    expect(t5).toMatchObject({ vendaOrigemId: null, vendaOrigemNumero: null, semVendaOrigem: true });
    // O arquivo com o mesmo texto da tela.
    const { col, linhas } = await csv(rota, bairro23({ tipo: 'trocas' }));
    expect(
      linhas.map((l) => [l[col('Troca')], l[col('Venda de origem')], n(l[col('Valor devolvido')])]),
    ).toEqual([
      [String(xt.trocas.t8.codigo), xt.vendas.vb.numeroExibicao, 15],
      [String(xt.trocas.t9.codigo), 'Venda ainda não sincronizada', 5],
    ]);
  });
});

describe('Produtos vendidos (ERP 16.13) e Curva ABC (ERP 16.17)', () => {
  it('o dia da venda original não muda; o dia da troca sai líquido, com a coluna Devolvido', async () => {
    const dez = await ok(admin, '/api/relatorios/produtos-vendidos', centro(DIA_MASSA));
    expect(dez.resumo).toMatchObject({
      valorTotal: '86.00',
      valorDevolvido: '0.00',
      custo: '59.00',
      lucro: '27.00',
    });
    const b = await ok(
      admin,
      '/api/relatorios/produtos-vendidos',
      centro(DIA_TROCAS, { visao: 'todos', ordenar: 'valor_total:desc' }),
    );
    const linha = (nome: string) => b.itens.find((l: { produtoNome: string }) => l.produtoNome === nome);
    // A Lata: 8 vendidas (VT1 4, VT3 2, VT5 2) − 3 devolvidas (T1 1, T7 2): a troca imediata não conta duas vezes.
    expect(linha('Lata 350 ml')).toMatchObject({
      quantidade: '5.000',
      quantidadeDevolvida: '3.000',
      numVendas: 3,
      valorUnitarioMedio: '5.00',
      valorTotal: '25.00',
      valorDevolvido: '15.00',
      custo: '15.00',
      lucro: '10.00',
      margem: '40.00',
    });
    // O Gelo: 1 vendido (VT2) − 2 devolvidos (T2 na avaria, T5 sem origem), cada um com o custo da entrada (4,00).
    expect(linha('Gelo 5 kg')).toMatchObject({
      quantidade: '-1.000',
      quantidadeDevolvida: '2.000',
      valorTotal: '-10.00',
      valorDevolvido: '20.00',
      custo: '-4.00',
      lucro: '-6.00',
    });
    // A Caipirinha (produzido): devolvida inteira, os insumos não voltam: o custo (3,00) fica.
    expect(linha('Caipirinha')).toMatchObject({
      quantidade: '0.000',
      valorTotal: '0.00',
      valorDevolvido: '15.00',
      custo: '3.00',
      lucro: '-3.00',
    });
    // O Fardo: devolvido (T3, da venda de 10/11) e não vendido em 21/11: o valor negativo, sem venda.
    expect(linha('Fardo 12 latas')).toMatchObject({
      quantidade: '-1.000',
      numVendas: 0,
      valorUnitarioMedio: null,
      valorTotal: '-50.00',
      valorDevolvido: '50.00',
      custo: '-40.00',
      lucro: '-10.00',
    });
    expect(b.resumo).toMatchObject({ produtos: 4, valorTotal: '-35.00', valorDevolvido: '100.00' });
    // O Fardo devolvido não fica nos "Não vendidos".
    const nao = await ok(
      admin,
      '/api/relatorios/produtos-vendidos',
      centro(DIA_TROCAS, { visao: 'nao_vendidos' }),
    );
    // O controle positivo: o insumo "Limão", nem vendido nem devolvido em 21/11, fica (a lista não vem vazia).
    expect(nao.itens.map((l: { produtoNome: string }) => l.produtoNome)).toEqual(['Limão']);
  });

  it('"Considerar descontos: Não": o devolvido pelo preço de tabela do item de origem; sem origem, o valor pago', async () => {
    const b = await ok(
      admin,
      '/api/relatorios/produtos-vendidos',
      centro(DIA_TROCAS, { visao: 'todos', considerarDescontos: 'false' }),
    );
    const linha = (nome: string) => b.itens.find((l: { produtoNome: string }) => l.produtoNome === nome);
    // O Fardo da V2: preço de tabela 55,00 (a T3 pagou 50,00, o líquido com o desconto rateado).
    expect(linha('Fardo 12 latas')).toMatchObject({ valorDevolvido: '55.00', valorTotal: '-55.00' });
    // O Gelo: 10,00 da VT2 pela tabela e 10,00 da T5 (sem venda de origem: o valor pago).
    expect(linha('Gelo 5 kg')).toMatchObject({ valorDevolvido: '20.00', valorTotal: '-10.00' });
    expect(linha('Lata 350 ml')).toMatchObject({ valorDevolvido: '15.00' });
    expect(linha('Caipirinha')).toMatchObject({ valorDevolvido: '15.00' });
    expect(b.resumo).toMatchObject({ valorTotal: '-40.00', valorDevolvido: '105.00' });
  });

  it('a troca com dois itens (T8, 23/11 na Loja Bairro): o custo de cada produto é o da entrada do item dele', async () => {
    const [custoT9] = await custosPorItem(xt.trocas.t9.id);
    const b = await ok(admin, '/api/relatorios/produtos-vendidos', bairro23({ visao: 'todos' }));
    const linha = (nome: string) => b.itens.find((l: { produtoNome: string }) => l.produtoNome === nome);
    // O Gelo: vendido 1 (VB, custo 4,00) e devolvido 1 (T8, entrada a 4,00): zero (com o custo da troca inteira, 7,00,
    // daria −3,00).
    expect(linha('Gelo 5 kg')).toMatchObject({
      quantidade: '0.000',
      quantidadeDevolvida: '1.000',
      valorTotal: '0.00',
      valorDevolvido: '10.00',
      custo: '0.00',
      lucro: '0.00',
    });
    // A Lata: vendida 1 (3,00) e devolvida 2 (T8 a 3,00 e T9 pelo custo médio).
    expect(linha('Lata 350 ml')).toMatchObject({
      quantidade: '-1.000',
      quantidadeDevolvida: '2.000',
      valorTotal: '-5.00',
      valorDevolvido: '10.00',
    });
    expect(Number(linha('Lata 350 ml').custo)).toBeCloseTo(3 - 3 - Number(custoT9), 2);
    // A Curva ABC lê a mesma conta: o lucro do Gelo zero.
    const abc = await ok(admin, '/api/relatorios/curva-abc', bairro23());
    expect(abc.itens.find((l: { produtoNome: string }) => l.produtoNome === 'Gelo 5 kg')).toMatchObject({
      faturamento: '0.00',
      devolvido: '10.00',
      lucro: '0.00',
    });
  });

  it('sem vendas.ver_lucro, o custo e o lucro nulos (o devolvido continua)', async () => {
    const b = await ok(semLucro, '/api/relatorios/produtos-vendidos', centro(DIA_TROCAS));
    expect(b.resumo).toMatchObject({
      valorTotal: '-35.00',
      valorDevolvido: '100.00',
      custo: null,
      lucro: null,
    });
    expect(
      b.itens.every((l: { custo: unknown; lucro: unknown }) => l.custo === null && l.lucro === null),
    ).toBe(true);
  });

  it('Curva ABC: o faturamento líquido; o devolvido e não vendido (e o zerado) em C, fora do 100%', async () => {
    const b = await ok(admin, '/api/relatorios/curva-abc', centro(DIA_TROCAS));
    expect(
      b.itens.map((l: Record<string, unknown>) => [
        l.produtoNome,
        l.faturamento,
        l.devolvido,
        l.classe,
        l.percentual,
      ]),
    ).toEqual([
      ['Lata 350 ml', '25.00', '15.00', 'A', '100.00'],
      ['Caipirinha', '0.00', '15.00', 'C', null],
      ['Gelo 5 kg', '-10.00', '20.00', 'C', null],
      ['Fardo 12 latas', '-50.00', '50.00', 'C', null],
    ]);
    expect(b.resumo).toMatchObject({ faturamento: '-35.00', devolvido: '100.00' });
  });
});

describe('Produtos x Clientes (ERP 16.11)', () => {
  it('a devolução em linha própria, negativa, com o cliente da venda de origem (senão o da troca)', async () => {
    const b = await ok(admin, '/api/relatorios/produtos-clientes', centro(DIA_TROCAS, { tamanho: '50' }));
    expect(
      b.itens.map((l: Record<string, unknown>) => [
        l.tipo,
        l.produtoNome,
        l.quantidade,
        l.valor,
        l.trocaCodigo,
      ]),
    ).toEqual(
      expect.arrayContaining([
        ['venda', 'Lata 350 ml', '4.000', '20.00', null],
        ['venda', 'Caipirinha', '1.000', '15.00', null],
        ['devolucao', 'Lata 350 ml', '-1.000', '-5.00', xt.trocas.t1.codigo],
        ['devolucao', 'Fardo 12 latas', '-1.000', '-50.00', xt.trocas.t3.codigo],
        ['devolucao', 'Caipirinha', '-1.000', '-15.00', xt.trocas.t4.codigo],
        ['devolucao', 'Gelo 5 kg', '-1.000', '-10.00', xt.trocas.t5.codigo],
      ]),
    );
    expect(b.total).toBe(6);
    expect(b.resumo).toEqual({ clientes: 1, vendas: 2, valor: '-45.00', devolvido: '80.00' });
    const semOrigem = b.itens.find((l: { trocaCodigo: number }) => l.trocaCodigo === xt.trocas.t5.codigo);
    expect(semOrigem).toMatchObject({ vendaId: null, numeroExibicao: null, clienteNome: 'Cliente Teste' });
    const doFardo = b.itens.find((l: { trocaCodigo: number }) => l.trocaCodigo === xt.trocas.t3.codigo);
    expect(doFardo).toMatchObject({ vendaId: m.vendas.v2.id, diaOperacional: DIA_TROCAS });
    // O dia da venda original (10/11) não muda: o Fardo da V2 continua lá, positivo.
    const dez = await ok(admin, '/api/relatorios/produtos-clientes', centro(DIA_MASSA));
    expect(dez.resumo).toEqual({ clientes: 1, vendas: 2, valor: '66.00', devolvido: '0.00' });
  });
});

describe('a exportação no dia das trocas (tela × arquivo)', () => {
  it('Produtos vendidos: a quantidade e o total líquidos, a quantidade devolvida, o devolvido e o custo da tela', async () => {
    const q = centro(DIA_TROCAS, { visao: 'todos', ordenar: 'valor_total:desc' });
    const tela = await ok(admin, '/api/relatorios/produtos-vendidos', q);
    const { col, linhas } = await csv('/api/relatorios/produtos-vendidos', q);
    const doArquivo = linhas.map((l) => [
      l[col('Produto')],
      n(l[col('Quantidade')]),
      n(l[col('Quantidade devolvida')]),
      n(l[col('Total')]),
      n(l[col('Devolvido')]),
      n(l[col('Custo')]),
    ]);
    expect(doArquivo).toEqual(
      tela.itens.map((l: Record<string, string>) => [
        l.produtoNome,
        Number(l.quantidade),
        Number(l.quantidadeDevolvida),
        Number(l.valorTotal),
        Number(l.valorDevolvido),
        Number(l.custo),
      ]),
    );
    // O Fardo e o Gelo, negativos (devolvidos mais do que vendidos no dia).
    expect(doArquivo.find((l) => l[0] === 'Fardo 12 latas')).toEqual(['Fardo 12 latas', -1, 1, -50, 50, -40]);
    expect(doArquivo.find((l) => l[0] === 'Gelo 5 kg')).toEqual(['Gelo 5 kg', -1, 2, -10, 20, -4]);
  });

  it('Curva ABC: o faturamento líquido e o devolvido da tela', async () => {
    const q = centro(DIA_TROCAS);
    const tela = await ok(admin, '/api/relatorios/curva-abc', q);
    const { col, linhas } = await csv('/api/relatorios/curva-abc', q);
    expect(linhas.map((l) => [l[col('Produto')], n(l[col('Faturamento')]), n(l[col('Devolvido')])])).toEqual(
      tela.itens.map((l: Record<string, string>) => [
        l.produtoNome,
        Number(l.faturamento),
        Number(l.devolvido),
      ]),
    );
    expect(n(linhas.find((l) => l[col('Produto')] === 'Fardo 12 latas')?.[col('Devolvido')])).toBe(50);
  });

  it('Produtos x Clientes: as linhas "Devolução" com o número da troca, negativas; o total que decide a tarefa', async () => {
    const q = centro(DIA_TROCAS);
    const { col, linhas } = await csv('/api/relatorios/produtos-clientes', q);
    const devolucoes = linhas
      .filter((l) => l[col('Tipo')] === 'Devolução')
      .map((l) => [l[col('Produto')], n(l[col('Quantidade')]), n(l[col('Valor')]), l[col('Troca')]]);
    expect(devolucoes).toEqual(
      expect.arrayContaining([
        ['Lata 350 ml', -1, -5, String(xt.trocas.t1.codigo)],
        ['Fardo 12 latas', -1, -50, String(xt.trocas.t3.codigo)],
        ['Caipirinha', -1, -15, String(xt.trocas.t4.codigo)],
        ['Gelo 5 kg', -1, -10, String(xt.trocas.t5.codigo)],
      ]),
    );
    expect(devolucoes).toHaveLength(4);
    // As vendas com "Venda" e sem troca.
    const vendas = linhas.filter((l) => l[col('Tipo')] === 'Venda');
    expect(vendas).toHaveLength(2);
    expect(vendas.every((l) => l[col('Troca')] === '')).toBe(true);
    // O total de linhas (as vendas + as devoluções, 6) decide entre baixar na hora e recusar acima do teto.
    const opcoes = amb.servicos.exportacoes.opcoes;
    const antes = opcoes.limiteTarefa;
    opcoes.limiteTarefa = 5;
    try {
      const r = await amb
        .http()
        .get('/api/relatorios/produtos-clientes/exportar')
        .query({ formato: 'csv', ...q })
        .set(bearer(admin));
      expect(r.status, r.text).toBe(422);
      expect(r.body.detalhes).toMatchObject({ linhas: 6, limite: 5 });
    } finally {
      if (antes === undefined) delete opcoes.limiteTarefa;
      else opcoes.limiteTarefa = antes;
    }
  });

  it('Evolução: o dia 21 com o total, o devolvido e o líquido de 2026 da tela (65 / 100 / −35)', async () => {
    const q = { ano1: '2025', ano2: '2026', mes: '11', tipo: 'dia', lojaIds: m.lojas.centro };
    const { col, linhas } = await csv('/api/relatorios/evolucao-vendas', q);
    const dia21 = linhas.find((l) => l[col('Dia')] === '21')!;
    expect([
      n(dia21[col('Total 2026')]),
      n(dia21[col('Devolvido 2026')]),
      n(dia21[col('Líquido 2026')]),
      n(dia21[col('Devolvido 2025')]),
    ]).toEqual([65, 100, -35, 0]);
  });
});

describe('Evolução de vendas (ERP 16.10) e Dashboard (ERP 6)', () => {
  it('Evolução por dia: o total cobrado, o devolvido e o líquido de cada dia; 10/11 sem devolução', async () => {
    const b = await ok(admin, '/api/relatorios/evolucao-vendas', {
      ano1: '2025',
      ano2: '2026',
      mes: '11',
      tipo: 'dia',
      lojaIds: m.lojas.centro,
    });
    const dia = (chave: string) => b.itens.find((l: { chave: string }) => l.chave === chave);
    expect(dia('10')).toMatchObject({ totalAno2: '86.00', devolvidoAno2: '0.00', liquidoAno2: '86.00' });
    expect(dia('21')).toMatchObject({ totalAno2: '65.00', devolvidoAno2: '100.00', liquidoAno2: '-35.00' });
    expect(dia('22')).toMatchObject({ totalAno2: '0.00', devolvidoAno2: '0.00' });
    expect(b.totais).toMatchObject({
      totalAno2: '151.00',
      devolvidoAno2: '100.00',
      liquidoAno2: '51.00',
      devolvidoAno1: '0.00',
    });
  });

  it('Evolução por hora: o devolvido na hora local da troca (a T3 às 06:30, a T1 às 14:30)', async () => {
    const b = await ok(admin, '/api/relatorios/evolucao-vendas', {
      ano1: '2025',
      ano2: '2026',
      mes: '11',
      tipo: 'hora',
      lojaIds: m.lojas.centro,
    });
    const hora = (chave: string) => b.itens.find((l: { chave: string }) => l.chave === chave);
    expect(hora('06')).toMatchObject({ totalAno2: '0.00', devolvidoAno2: '50.00', liquidoAno2: '-50.00' });
    expect(hora('14')).toMatchObject({ devolvidoAno2: '5.00' });
    expect(hora('19')).toMatchObject({ devolvidoAno2: '10.00' });
  });

  it('Dashboard: o total cobrado do mês, o devolvido e o líquido; o ticket médio sobre o total', async () => {
    const d = await ok(admin, '/api/dashboard', { mes: '2026-11', lojaId: m.lojas.centro });
    expect(d.vendas).toMatchObject({
      total: '151.00',
      quantidade: 9,
      ticketMedio: '16.78',
      devolvido: '100.00',
      liquido: '51.00',
    });
    expect(d.vendas.porLoja).toEqual([
      expect.objectContaining({ lojaId: m.lojas.centro, totalMes: '151.00', devolvidoMes: '100.00' }),
    ]);
  });

  it('Dashboard: a loja inativa só com troca entra no devolvido do mês e fica fora do "por loja"', async () => {
    const banco = emp.nomeBanco;
    const fechada = await criarLoja(banco, 5, 'Loja Fechada');
    await consultar(banco, 'update lojas set ativa = false where id = $1', [fechada]);
    const [{ id: caixa }] = (await consultar<{ id: string }>(
      banco,
      "insert into caixas (loja_id, numero, descricao) values ($1, 50, 'Caixa 50') returning id",
      [fechada],
    )) as [{ id: string }];
    // A troca do ERP feita na loja que depois fechou, de uma venda da Loja Bairro (a troca em outra loja, D94).
    const troca = uuidv7();
    await consultar(
      banco,
      `insert into trocas (id, origem, loja_id, caixa_id, numero_caixa, venda_origem_id, operador_id, motivo, resolucao,
                           valor_total, ocorrida_em)
       values ($1, 'erp', $2, $3, 50, $4, $5, 'Produto vencido', 'dinheiro', 8.00, '2026-11-21T15:00:00Z')`,
      [troca, fechada, caixa, m.vendaBairro.id, m.operador],
    );
    await consultar(
      banco,
      `insert into itens_troca (id, troca_id, sequencia, produto_id, quantidade, valor_unitario, valor_total, destino)
       values ($1, $2, 1, $3, 1, 8.0000, 8.00, 'estoque')`,
      [uuidv7(), troca, m.produtos.gelo.id],
    );
    const d = await ok(admin, '/api/dashboard', { mes: '2026-11' });
    const ids = d.vendas.porLoja.map((l: { lojaId: string }) => l.lojaId);
    expect(ids).not.toContain(fechada);
    // Centro 100,00 + Bairro 25,00 (a do ERP de 21/11 e as de 23/11) por loja; a da loja fechada (8,00) só no total.
    const porLoja = d.vendas.porLoja.reduce(
      (t: number, l: { devolvidoMes: string }) => t + Number(l.devolvidoMes),
      0,
    );
    expect(porLoja).toBeCloseTo(125, 2);
    expect(d.vendas.devolvido).toBe('133.00');
  });

  it('Dashboard: o "Devolvido hoje" de cada loja é o da troca do dia operacional corrente; o do mês soma as do mês', async () => {
    const banco = emp.nomeBanco;
    const trocaDoErp = async (valor: string, ocorrida: string) => {
      const troca = uuidv7();
      await consultar(
        banco,
        `insert into trocas (id, origem, loja_id, caixa_id, numero_caixa, venda_origem_id, operador_id, motivo, resolucao,
                             valor_total, ocorrida_em)
         values ($1, 'erp', $2, $3, $4, $5, $6, 'Produto vencido', 'dinheiro', $7, $8)`,
        [
          troca,
          m.lojas.centro,
          xt.ponto.caixa,
          xt.ponto.numero,
          xt.vendas.vt1.id,
          m.operador,
          valor,
          ocorrida,
        ],
      );
      await consultar(
        banco,
        `insert into itens_troca (id, troca_id, sequencia, produto_id, quantidade, valor_unitario, valor_total, destino)
         values ($1, $2, 1, $3, 1, $4, $4, 'estoque')`,
        [uuidv7(), troca, m.produtos.lata.id, valor],
      );
    };
    const hojeAgora = () => diaOperacionalEm(new Date(), '05:00');
    // A de agora (7,00) e outra do mês corrente, num outro dia (3,00, às 12:00 de Brasília): o "hoje" e o mês não se
    // confundem (nem trocando as colunas, nem o filtro do dia pelo do mês).
    const ocorrida = new Date();
    await trocaDoErp('7.00', ocorrida.toISOString());
    const inicio = hojeAgora();
    const outro = `${inicio.slice(0, 8)}${inicio.slice(8) === '01' ? '02' : '01'}`;
    await trocaDoErp('3.00', `${outro}T15:00:00.000Z`);
    // O dia operacional de cada troca (a do ERP: o de `ocorrida_em` pelo corte das 05:00) e o "hoje" de quando o
    // Dashboard respondeu (repete se o corte passar no meio da consulta, como o `noMesmoDia` das consultas do caixa).
    const diaAgora = diaOperacionalEm(ocorrida, '05:00');
    let hoje: string;
    let d: { mes: string; vendas: { devolvido: string; porLoja: Array<Record<string, unknown>> } };
    for (;;) {
      hoje = hojeAgora();
      d = await ok(admin, '/api/dashboard', { lojaId: m.lojas.centro });
      if (hojeAgora() === hoje) break;
    }
    expect(d.mes).toBe(hoje.slice(0, 7));
    const soma = (regra: (dia: string) => boolean) =>
      ((regra(diaAgora) ? 7 : 0) + (regra(outro) ? 3 : 0)).toFixed(2);
    const doMes = soma((dia) => dia.slice(0, 7) === d.mes);
    expect(d.vendas.porLoja).toEqual([
      expect.objectContaining({
        lojaId: m.lojas.centro,
        devolvidoDia: soma((dia) => dia === hoje),
        devolvidoMes: doMes,
      }),
    ]);
    expect(d.vendas.devolvido).toBe(doMes);
  });
});
