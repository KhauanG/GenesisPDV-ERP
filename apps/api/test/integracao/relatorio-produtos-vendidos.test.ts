/**
 * Produtos vendidos (ERP 16.13; REL-B3; README da API › decisão 245) sobre a massa comum (`massa-relatorios-vendas.ts`,
 * semeada pelo push real), os dados extras de 12/11 (o combo, o custo zero, a venda sem custo gravado e a paga em duas
 * formas) e os dos relatórios por produto, de 13/11 (a marca, a subcategoria, o inativo e a matéria-prima): os números
 * da Loja Centro em 10/11 com e sem os descontos (o Fardo pelo preço de tabela da regra, o atacado), o decimal exato em
 * texto, a V4 cancelada fora e a V5 das 02:30 de 11/11 no dia 10, os totais conferidos com o Vendas geral, as visões
 * (mais e menos vendidos pelo critério, todos e não vendidos), o combo pelos componentes (o filtro Produto com o combo
 * traz só eles, e o preço de tabela deles é a parte rateada do combo), a marca e o departamento com as filhas, o custo
 * zero, o lucro só com `vendas.ver_lucro` (403 ao ordenar por ele sem a permissão), o escopo das lojas (401, 403, 422,
 * a de treino fora) e a exportação com a lista completa, sem as colunas de lucro sem `vendas.ver_lucro`.
 */
import { consultaProdutosVendidosSchema, custoProdutoRelatorio, lucroPct } from '@genesis/shared';
import { drizzle } from 'drizzle-orm/node-postgres';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { SessaoErp } from '../../src/auth/auth.service.js';
import { paginaProdutosVendidos } from '../../src/relatorios/produtos-vendidos.js';
import type { DbEmpresa } from '../../src/tenancy/tenancy.js';
import {
  conectar,
  consultar,
  criarAmbiente,
  criarUsuario,
  SENHA_TESTE,
  type Ambiente,
  type EmpresaTeste,
} from './ambiente.js';
import {
  carregarExtrasProdutos,
  carregarExtrasVendas,
  carregarMassaVendas,
  DIA_EXTRAS,
  DIA_MASSA,
  DIA_PRODUTOS,
  ESPERADO_CENTRO_10_11,
  type ExtrasProdutos,
  type ExtrasVendas,
  type MassaVendas,
} from './massa-relatorios-vendas.js';

let amb: Ambiente;
let emp: EmpresaTeste;
let m: MassaVendas;
let x: ExtrasVendas;
let xp: ExtrasProdutos;
let admin: string;
/** O relatório e a exportação, sem `vendas.ver_lucro`; só a Loja Centro. */
let semLucro: string;
/** Só `vendas.ver_lucro` e `relatorios.exportar` (sem o relatório). */
let semRelatorio: string;
/** O relatório e `vendas.ver_lucro`, sem `relatorios.exportar`; só a Loja Centro. */
let semExportar: string;
/** A conexão direta ao banco da empresa (o corte das visões com um limite pequeno, chamado sem a rota). */
let cliente: pg.Client | undefined;

const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });
const INEXISTENTE = '0190a000-0000-7000-8000-00000000dead';

function relatorio(token: string, query: Record<string, string>) {
  return amb.http().get('/api/relatorios/produtos-vendidos').query(query).set(bearer(token));
}

async function ok(token: string, query: Record<string, string>) {
  const r = await relatorio(token, query);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body;
}

const exportar = (token: string, query: Record<string, string>) =>
  amb
    .http()
    .get('/api/relatorios/produtos-vendidos/exportar')
    .query({ formato: 'csv', ...query })
    .set(bearer(token));
const linhasCsv = (texto: string) =>
  texto
    .replace(/^\uFEFF/, '')
    .trim()
    .split(/\r?\n/)
    .map((l) => l.split(';'));
const nCsv = (v: string | undefined) => Number(v!.replace(',', '.'));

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

/** O dia 10/11 da Loja Centro (a massa comum), com todos os vendidos. */
const centro10 = (extra: Record<string, string> = {}) => ({
  dataInicial: DIA_MASSA,
  dataFinal: DIA_MASSA,
  lojaIds: m.lojas.centro,
  visao: 'todos',
  ...extra,
});
/** O dia 12/11 da Loja Centro (os dados extras). */
const centro12 = (extra: Record<string, string> = {}) => ({
  dataInicial: DIA_EXTRAS,
  dataFinal: DIA_EXTRAS,
  lojaIds: m.lojas.centro,
  visao: 'todos',
  ...extra,
});
const nomes = (body: { itens: Array<{ produtoNome: string }> }) => body.itens.map((p) => p.produtoNome);
const linha = (body: { itens: Array<{ produtoId: string }> }, produtoId: string) =>
  body.itens.find((p) => p.produtoId === produtoId) as Record<string, unknown>;

beforeAll(async () => {
  amb = await criarAmbiente();
  emp = await amb.criarEmpresa();
  admin = await amb.entrar(emp.codigo, 'admin', emp.senha);
  m = await carregarMassaVendas(amb, emp, admin);
  x = await carregarExtrasVendas(amb, emp, admin, m);
  xp = await carregarExtrasProdutos(amb, admin, m);
  await perfil('teste_pv_sem_lucro', ['relatorios.produtos_vendidos', 'relatorios.exportar']);
  await perfil('teste_pv_sem_relatorio', ['vendas.ver_lucro', 'relatorios.exportar']);
  await perfil('teste_pv_sem_exportar', ['relatorios.produtos_vendidos', 'vendas.ver_lucro']);
  await criarUsuario(emp.nomeBanco, {
    login: 'pvsemlucro',
    perfil: 'teste_pv_sem_lucro',
    lojas: [m.lojas.centro],
  });
  await criarUsuario(emp.nomeBanco, {
    login: 'pvsemrel',
    perfil: 'teste_pv_sem_relatorio',
    lojas: [m.lojas.centro],
  });
  await criarUsuario(emp.nomeBanco, {
    login: 'pvsemexp',
    perfil: 'teste_pv_sem_exportar',
    lojas: [m.lojas.centro],
  });
  semLucro = await amb.entrar(emp.codigo, 'pvsemlucro', SENHA_TESTE);
  semRelatorio = await amb.entrar(emp.codigo, 'pvsemrel', SENHA_TESTE);
  semExportar = await amb.entrar(emp.codigo, 'pvsemexp', SENHA_TESTE);
}, 300_000);

afterAll(async () => {
  await cliente?.end();
  await amb?.fechar();
});

describe('os números por produto', () => {
  it('Loja Centro em 10/11, considerando os descontos: conferidos à mão, em decimal exato (texto)', async () => {
    const b = await ok(admin, centro10());
    expect(b.visao).toBe('todos');
    expect(b.considerarDescontos).toBe(true);
    const { lata, fardo, gelo } = m.produtos;
    // Lata: V1 (10,00) + V3 (15,00 + 1,00 de acréscimo rateado); o Fardo da V4 cancelada fora; o Gelo da V5 (02:30 de
    // 11/11) no dia 10.
    expect(b.itens).toEqual([
      {
        produtoId: lata.id,
        produtoCodigo: lata.codigo,
        produtoNome: 'Lata 350 ml',
        unidade: 'UN',
        quantidade: '5.000',
        // Sem troca no dia (F3-B50A): nada devolvido, os números de antes.
        quantidadeDevolvida: '0.000',
        numVendas: 2,
        valorUnitarioMedio: '5.20',
        valorTotal: '26.00',
        valorDevolvido: '0.00',
        custo: '15.00',
        lucro: '11.00',
        margem: '42.31',
        itensSemCusto: 0,
        itensCustoZero: 0,
      },
      expect.objectContaining({
        produtoId: fardo.id,
        quantidade: '1.000',
        numVendas: 1,
        valorUnitarioMedio: '50.00',
        valorTotal: '50.00',
        custo: '40.00',
        lucro: '10.00',
        margem: '20.00',
      }),
      expect.objectContaining({
        produtoId: gelo.id,
        quantidade: '1.000',
        numVendas: 1,
        valorTotal: '10.00',
        custo: '4.00',
        lucro: '6.00',
        margem: '60.00',
      }),
    ]);
    // Σ = o total e o custo do Vendas geral (sem taxa nesta massa).
    expect(b.resumo).toEqual({
      produtos: 3,
      valorTotal: ESPERADO_CENTRO_10_11.total,
      valorDevolvido: '0.00',
      custo: ESPERADO_CENTRO_10_11.custo,
      lucro: ESPERADO_CENTRO_10_11.lucro,
      margem: ESPERADO_CENTRO_10_11.lucroPct,
      semCusto: 0,
      custoZero: 0,
    });
    // A regra pura do shared é a conta de referência do SQL.
    expect(lucroPct(b.resumo.lucro, b.resumo.valorTotal)).toBe(b.resumo.margem);
    expect(b.total).toBe(3);
    expect(b.referencias).toEqual({ produto: null });
  });

  it('sem os descontos: o preço de tabela da regra (o Fardo pelo atacado 55,00, não o varejo 60,00); Σ = o SubTotal', async () => {
    const b = await ok(admin, centro10({ considerarDescontos: 'false' }));
    expect(b.considerarDescontos).toBe(false);
    expect(linha(b, m.produtos.lata.id)).toMatchObject({
      valorTotal: '25.00',
      valorUnitarioMedio: '5.00',
      lucro: '10.00',
      margem: '40.00',
    });
    expect(linha(b, m.produtos.fardo.id)).toMatchObject({ valorTotal: '55.00', lucro: '15.00' });
    expect(linha(b, m.produtos.gelo.id)).toMatchObject({ valorTotal: '10.00' });
    expect(b.resumo).toMatchObject({ valorTotal: ESPERADO_CENTRO_10_11.subtotalBruto, custo: '59.00' });
  });

  it('confere com o Vendas geral dos mesmos filtros (o total e o SubTotal)', async () => {
    for (const filtros of [centro10(), centro12()]) {
      const { visao: _visao, ...comum } = filtros;
      const vg = await amb.http().get('/api/relatorios/vendas-geral').query(comum).set(bearer(admin));
      expect(vg.status, JSON.stringify(vg.body)).toBe(200);
      const sim = await ok(admin, filtros);
      const nao = await ok(admin, { ...filtros, considerarDescontos: 'false' });
      expect(sim.resumo.valorTotal).toBe(vg.body.resumo.total);
      expect(nao.resumo.valorTotal).toBe(vg.body.resumo.subtotal);
    }
  });

  it('12/11: o combo pelos componentes, o custo zero contado e o custo do item da venda sem custo gravado', async () => {
    const b = await ok(admin, centro12());
    const { lata, gelo, fardo } = m.produtos;
    // O combo nunca é linha: as 2 latas dele somam com a da venda sem custo gravado na venda (o item tem custo).
    expect(nomes(b)).not.toContain('Combo churrasco');
    expect(linha(b, lata.id)).toMatchObject({
      quantidade: '3.000',
      numVendas: 2,
      valorTotal: '13.00',
      custo: '9.00',
      lucro: '4.00',
    });
    expect(linha(b, gelo.id)).toMatchObject({ quantidade: '1.000', valorTotal: '10.00', custo: '4.00' });
    expect(linha(b, fardo.id)).toMatchObject({ valorTotal: '60.00', custo: '40.00' });
    expect(linha(b, x.brinde.id)).toMatchObject({
      valorTotal: '2.00',
      custo: '0.00',
      lucro: '2.00',
      margem: '100.00',
      itensCustoZero: 1,
    });
    expect(b.resumo).toMatchObject({
      produtos: 4,
      valorTotal: '85.00',
      custo: '53.00',
      custoZero: 1,
      semCusto: 0,
    });
  });

  it('o filtro Produto com o combo traz só os componentes vendidos por ele, com a parte rateada como preço de tabela', async () => {
    const b = await ok(admin, centro12({ produtoId: x.combo.id }));
    expect(
      b.itens.map((p: Record<string, unknown>) => [p.produtoNome, p.quantidade, p.numVendas, p.valorTotal]),
    ).toEqual([
      ['Lata 350 ml', '2.000', 1, '8.00'],
      ['Gelo 5 kg', '1.000', 1, '10.00'],
    ]);
    expect(b.referencias.produto).toEqual({
      id: x.combo.id,
      codigo: x.combo.codigo,
      nome: 'Combo churrasco',
    });
    // Sem os descontos, o componente vale a parte do preço do combo rateada para ele (o caixa grava o rateio como o
    // preço de tabela do componente), não o preço avulso (a lata a 5,00).
    const nao = await ok(admin, centro12({ produtoId: x.combo.id, considerarDescontos: 'false' }));
    expect(nao.itens.map((p: Record<string, unknown>) => p.valorTotal)).toEqual(['8.00', '10.00']);
    expect(nao.resumo.valorTotal).toBe('18.00');
    // Um produto comum: só ele (as vendas avulsas e as do combo).
    const so = await ok(admin, centro12({ produtoId: m.produtos.lata.id }));
    expect(nomes(so)).toEqual(['Lata 350 ml']);
  });

  it('marca e departamento (com as filhas); caixa, operador e vendedor pela venda', async () => {
    const dia13 = {
      dataInicial: DIA_PRODUTOS,
      dataFinal: DIA_PRODUTOS,
      lojaIds: m.lojas.centro,
      visao: 'todos',
    };
    const pelaPai = await ok(admin, { ...dia13, categoriaId: xp.categorias.pai });
    expect(pelaPai.itens).toEqual([
      expect.objectContaining({
        produtoId: xp.longNeck.id,
        quantidade: '2.000',
        valorTotal: '14.00',
        custo: '9.00',
      }),
    ]);
    expect(nomes(await ok(admin, { ...dia13, categoriaId: xp.categorias.filha }))).toEqual([
      'Cerveja long neck',
    ]);
    expect(nomes(await ok(admin, { ...dia13, marcaId: xp.marca.id }))).toEqual(['Cerveja long neck']);
    // Em 10/11 nenhum produto da marca vendeu.
    expect((await ok(admin, centro10({ marcaId: xp.marca.id }))).itens).toEqual([]);
    const caixa = await ok(admin, centro10({ numeroCaixa: String(m.pontos.centro.numero) }));
    expect(caixa.resumo.valorTotal).toBe('86.00');
    expect((await ok(admin, centro10({ operadorId: m.operador }))).resumo.valorTotal).toBe('86.00');
    // A massa não tem vendedor: o filtro pelo operador como vendedor não traz nada.
    expect((await ok(admin, centro10({ vendedorId: m.operador }))).itens).toEqual([]);
  });
});

describe('as visões', () => {
  it('mais vendidos (padrão, sem paginação): os 30 primeiros pela quantidade; pelo valor, ao contrário dos menos', async () => {
    const padrao = await ok(admin, { dataInicial: DIA_MASSA, dataFinal: DIA_MASSA, lojaIds: m.lojas.centro });
    expect(padrao.visao).toBe('mais_vendidos');
    // A quantidade empatada (Fardo e Gelo, 1 cada) desempata pelo nome.
    expect(nomes(padrao)).toEqual(['Lata 350 ml', 'Fardo 12 latas', 'Gelo 5 kg']);
    expect(padrao).toMatchObject({ total: 3, pagina: 1, tamanho: 30 });
    const mais = await ok(admin, centro10({ visao: 'mais_vendidos', ordenar: 'valor_total:desc' }));
    expect(nomes(mais)).toEqual(['Fardo 12 latas', 'Lata 350 ml', 'Gelo 5 kg']);
    // Nos menos vendidos a direção vem da visão (crescente), qualquer que seja a do `ordenar`.
    const menos = await ok(admin, centro10({ visao: 'menos_vendidos', ordenar: 'valor_total:desc' }));
    expect(nomes(menos)).toEqual(['Gelo 5 kg', 'Lata 350 ml', 'Fardo 12 latas']);
    expect(menos).toMatchObject({ total: 3, tamanho: 10 });
    // Os totais são do relatório inteiro, não só da visão.
    expect(menos.resumo.valorTotal).toBe('86.00');
    // O nome não é critério de mais ou menos vendidos (422).
    expect((await relatorio(admin, centro10({ visao: 'mais_vendidos', ordenar: 'nome:asc' }))).status).toBe(
      422,
    );
  });

  it('todos os vendidos: paginado, na ordem pedida', async () => {
    const pelaMargem = await ok(admin, centro10({ ordenar: 'margem:desc' }));
    expect(nomes(pelaMargem)).toEqual(['Gelo 5 kg', 'Lata 350 ml', 'Fardo 12 latas']);
    const pagina = await ok(admin, centro10({ ordenar: 'nome:asc', tamanho: '20', pagina: '2' }));
    expect(pagina).toMatchObject({ total: 3, pagina: 2, tamanho: 20, itens: [] });
    const nVendas = await ok(admin, centro10({ ordenar: 'num_vendas:desc' }));
    expect(nomes(nVendas)[0]).toBe('Lata 350 ml');
    // Um dia sem venda: os totais zerados, a margem sem base ("—").
    const vazio = await ok(admin, centro10({ dataInicial: '2026-11-11', dataFinal: '2026-11-11' }));
    expect(vazio).toMatchObject({ total: 0, itens: [] });
    expect(vazio.resumo).toEqual({
      produtos: 0,
      valorTotal: '0.00',
      valorDevolvido: '0.00',
      custo: '0.00',
      lucro: '0.00',
      margem: null,
      semCusto: 0,
      custoZero: 0,
    });
  });

  it('não vendidos: os ativos sem venda, sem o inativo, o combo e a matéria-prima; pelo nome', async () => {
    const b = await ok(admin, centro10({ visao: 'nao_vendidos' }));
    expect(b.visao).toBe('nao_vendidos');
    expect(b.itens).toEqual([
      expect.objectContaining({
        produtoId: x.brinde.id,
        produtoNome: 'Brinde chaveiro',
        unidade: 'UN',
        precoVenda: '2.00',
      }),
      expect.objectContaining({
        produtoId: xp.longNeck.id,
        produtoNome: 'Cerveja long neck',
        marcaNome: 'MARCA REL TESTE',
        precoVenda: '7.00',
      }),
    ]);
    expect(b.total).toBe(2);
    const ids = b.itens.map((p: { produtoId: string }) => p.produtoId);
    for (const fora of [xp.inativo.id, xp.insumo.id, x.combo.id]) expect(ids).not.toContain(fora);
    // Sem os totais dos vendidos (a lista não tem números de venda).
    expect(b.resumo).toBeNull();
    // A página depois da última: vazia, com o total.
    const depois = await ok(admin, centro10({ visao: 'nao_vendidos', tamanho: '20', pagina: '3' }));
    expect(depois).toMatchObject({ total: 2, itens: [] });
    // Na Loja Bairro (só uma lata vendida): os outros ativos.
    const bairro = await ok(admin, {
      dataInicial: DIA_MASSA,
      dataFinal: DIA_MASSA,
      lojaIds: m.lojas.bairro,
      visao: 'nao_vendidos',
      ordenar: 'nome:desc',
    });
    expect(nomes(bairro)).toEqual(['Gelo 5 kg', 'Fardo 12 latas', 'Cerveja long neck', 'Brinde chaveiro']);
    // Com o departamento e o produto.
    expect(
      nomes(await ok(admin, centro10({ visao: 'nao_vendidos', categoriaId: xp.categorias.pai }))),
    ).toEqual(['Cerveja long neck']);
    expect(
      nomes(await ok(admin, centro10({ visao: 'nao_vendidos', produtoId: m.produtos.lata.id }))),
    ).toEqual([]);
    expect(
      (await relatorio(admin, centro10({ visao: 'nao_vendidos', ordenar: 'quantidade:desc' }))).status,
    ).toBe(422);
  });
});

describe('o lucro só com vendas.ver_lucro', () => {
  it('sem a permissão: custo, lucro e margem nulos; ordenar por eles = 403', async () => {
    const b = await ok(semLucro, centro10());
    expect(linha(b, m.produtos.lata.id)).toMatchObject({
      valorTotal: '26.00',
      custo: null,
      lucro: null,
      margem: null,
      itensSemCusto: null,
      itensCustoZero: null,
    });
    expect(b.resumo).toEqual({
      produtos: 3,
      valorTotal: '86.00',
      valorDevolvido: '0.00',
      custo: null,
      lucro: null,
      margem: null,
      semCusto: null,
      custoZero: null,
    });
    for (const campo of ['lucro', 'margem', 'custo_total'])
      expect((await relatorio(semLucro, centro10({ ordenar: `${campo}:desc` }))).status).toBe(403);
    expect((await relatorio(semLucro, centro10({ ordenar: 'valor_total:desc' }))).status).toBe(200);
  });
});

describe('o escopo das lojas e o acesso', () => {
  const periodo = { dataInicial: DIA_MASSA, dataFinal: DIA_MASSA, visao: 'todos' };

  it('401 sem sessão; 403 sem a permissão do relatório', async () => {
    const anonimo = await amb.http().get('/api/relatorios/produtos-vendidos').query(periodo);
    expect(anonimo.status).toBe(401);
    expect((await relatorio(semRelatorio, periodo)).status).toBe(403);
  });

  it('sem loja escolhida: as permitidas, sem a de treino; com o filtro, a de treino entra', async () => {
    const todas = await ok(admin, periodo);
    expect(linha(todas, m.produtos.lata.id)).toMatchObject({ quantidade: '6.000', numVendas: 3 });
    expect(linha(todas, m.produtos.gelo.id)).toMatchObject({ quantidade: '1.000' });
    expect(todas.resumo.valorTotal).toBe('91.00');
    const comTreino = await ok(admin, { ...periodo, treino: 'incluir' });
    expect(linha(comTreino, m.produtos.gelo.id)).toMatchObject({ quantidade: '2.000', valorTotal: '20.00' });
    // O usuário só da Loja Centro vê só a Centro.
    expect((await ok(semLucro, periodo)).resumo.valorTotal).toBe('86.00');
  });

  it('403 com a loja fora das permitidas; 422 com a inexistente; 422 com o período maior que 366 dias', async () => {
    expect((await relatorio(semLucro, { ...periodo, lojaIds: m.lojas.bairro })).status).toBe(403);
    const inexistente = await relatorio(admin, { ...periodo, lojaIds: INEXISTENTE });
    expect(inexistente.status).toBe(422);
    expect(JSON.stringify(inexistente.body)).toContain('Loja não encontrada');
    const longo = await relatorio(admin, { dataInicial: '2025-11-09', dataFinal: DIA_MASSA });
    expect(longo.status).toBe(422);
    expect(JSON.stringify(longo.body)).toContain('O período vai até 366 dias');
  });
});

describe('a exportação', () => {
  it('a lista completa dos vendidos (também nos mais e nos menos vendidos), com as colunas de lucro', async () => {
    const r = await exportar(admin, centro10({ visao: 'mais_vendidos' }));
    expect(r.status, r.text).toBe(200);
    const [cabecalho, ...linhas] = linhasCsv(r.text);
    expect(cabecalho).toEqual([
      'Código',
      'Produto',
      'Unidade',
      'Quantidade',
      'Nº vendas',
      'Valor unitário médio',
      'Total',
      'Quantidade devolvida',
      'Devolvido',
      'Custo',
      'Lucro R$',
      'Margem %',
    ]);
    expect(linhas.map((l) => [l[1], nCsv(l[3]), nCsv(l[6]), nCsv(l[8]), nCsv(l[10])])).toEqual([
      ['Lata 350 ml', 5, 26, 0, 11],
      ['Fardo 12 latas', 1, 50, 0, 10],
      ['Gelo 5 kg', 1, 10, 0, 6],
    ]);
    const menos = linhasCsv(
      (await exportar(admin, centro10({ visao: 'menos_vendidos', ordenar: 'valor_total:desc' }))).text,
    );
    expect(menos.slice(1).map((l) => l[1])).toEqual(['Gelo 5 kg', 'Lata 350 ml', 'Fardo 12 latas']);
    const nao = linhasCsv((await exportar(admin, centro10({ considerarDescontos: 'false' }))).text);
    expect(nao[0]![6]).toBe('Total sem descontos (preço de tabela)');
    expect(nao.slice(1).map((l) => nCsv(l[6]))).toEqual([25, 55, 10]);
  });

  it('os não vendidos saem na lista deles', async () => {
    const r = await exportar(admin, centro10({ visao: 'nao_vendidos' }));
    expect(r.status, r.text).toBe(200);
    const [cabecalho, ...linhas] = linhasCsv(r.text);
    expect(cabecalho).toEqual(['Código', 'Produto', 'Unidade', 'Marca', 'Preço de venda']);
    expect(linhas.map((l) => l[1])).toEqual(['Brinde chaveiro', 'Cerveja long neck']);
  });

  it('sem vendas.ver_lucro: sem as colunas de lucro, só as lojas permitidas; a de fora = 403', async () => {
    const r = await exportar(semLucro, { dataInicial: DIA_MASSA, dataFinal: DIA_MASSA });
    expect(r.status, r.text).toBe(200);
    const [cabecalho, ...linhas] = linhasCsv(r.text);
    for (const c of ['Custo', 'Lucro R$', 'Margem %']) expect(cabecalho).not.toContain(c);
    expect(cabecalho).toContain('Total');
    // Só a Loja Centro (a lata da Loja Bairro fora).
    expect(linhas.map((l) => [l[1], nCsv(l[3])])).toEqual([
      ['Lata 350 ml', 5],
      ['Fardo 12 latas', 1],
      ['Gelo 5 kg', 1],
    ]);
    expect((await exportar(semLucro, { ...centro10(), lojaIds: m.lojas.bairro })).status).toBe(403);
    expect((await exportar(semLucro, centro10({ ordenar: 'lucro:desc' }))).status).toBe(403);
  });

  it('sem relatorios.exportar = 403; a loja inexistente = 422', async () => {
    expect((await exportar(semExportar, centro10())).status).toBe(403);
    expect((await exportar(admin, centro10({ lojaIds: INEXISTENTE }))).status).toBe(422);
  });
});

/**
 * No fim do arquivo: o produto novo do custo (vendido em 14/11) entraria nos não vendidos dos testes acima.
 */
describe('o corte das visões sem paginação e o custo arredondado só na soma', () => {
  const sessao = { lojas: null, permissoes: new Set(['vendas.ver_lucro']) } as unknown as SessaoErp;
  const consulta = (extra: Record<string, string>) =>
    consultaProdutosVendidosSchema.parse({
      dataInicial: DIA_MASSA,
      dataFinal: DIA_MASSA,
      lojaIds: m.lojas.centro,
      ...extra,
    });
  let db: DbEmpresa;
  beforeAll(async () => {
    cliente = await conectar(emp.nomeBanco);
    db = drizzle(cliente) as unknown as DbEmpresa;
  });

  it('o limite da visão corta no SQL: os primeiros do critério nos mais vendidos, os últimos nos menos', async () => {
    // A massa tem 3 produtos vendidos no dia: com os 30 e os 10 da 16.13 o corte não agiria; com 2, age.
    const limites = { mais_vendidos: 2, menos_vendidos: 2 };
    const pelaQuantidade = await paginaProdutosVendidos(db, sessao, consulta({}), limites);
    expect(pelaQuantidade.itens.map((l) => l.produtoNome)).toEqual(['Lata 350 ml', 'Fardo 12 latas']);
    // O total é o da visão (as linhas mostradas); os totais, do relatório inteiro.
    expect(pelaQuantidade).toMatchObject({ total: 2, pagina: 1, tamanho: 2 });
    expect(pelaQuantidade.resumo).toMatchObject({ produtos: 3, valorTotal: '86.00' });
    // Pelo valor (Fardo 50,00, Lata 26,00, Gelo 10,00): os 2 maiores nos mais vendidos e os 2 menores nos menos (os
    // últimos do critério, em ordem crescente; não os 2 primeiros da ordem decrescente).
    const mais = await paginaProdutosVendidos(db, sessao, consulta({ ordenar: 'valor_total:desc' }), limites);
    expect(mais.itens.map((l) => l.produtoNome)).toEqual(['Fardo 12 latas', 'Lata 350 ml']);
    const menos = await paginaProdutosVendidos(
      db,
      sessao,
      consulta({ visao: 'menos_vendidos', ordenar: 'valor_total:desc' }),
      limites,
    );
    expect(menos.itens.map((l) => l.produtoNome)).toEqual(['Gelo 5 kg', 'Lata 350 ml']);
    expect(menos.resumo).toMatchObject({ produtos: 3, valorTotal: '86.00' });
    // Os limites da 16.13 (30 e 10) não cortam os 3 produtos: o mesmo caminho, sem o limite do teste.
    const padrao = await paginaProdutosVendidos(db, sessao, consulta({ visao: 'menos_vendidos' }));
    expect(padrao).toMatchObject({ total: 3, tamanho: 10 });
  });

  it('o custo por produto soma custo_unitario × quantidade e arredonda só no fim (= custoProdutoRelatorio)', async () => {
    const dia = '2026-11-14';
    const auth = { Authorization: `Bearer ${admin}` };
    const unidades = (await amb.http().get('/api/referencias/unidades').set(auth)).body as Array<{
      id: string;
      sigla: string;
    }>;
    // Sem controle de estoque, o push grava o `preco_custo` do cadastro (4 casas) como custo do item: 0,0040.
    const criado = await amb
      .http()
      .post('/api/produtos')
      .set(auth)
      .send({
        nome: 'Bala avulsa',
        unidadeId: unidades.find((u) => u.sigla === 'UN')!.id,
        precoVenda: '0.1',
        precoCusto: '0.004',
        controlaEstoque: false,
      });
    expect(criado.status, JSON.stringify(criado.body)).toBe(201);
    const bala = { id: criado.body.id as string, codigo: Number(criado.body.codigo), nome: 'Bala avulsa' };
    // Três linhas de 1 bala: arredondar cada item (ou o custo unitário) daria 3 × 0,00 = 0,00; só na soma, 0,012 → 0,01.
    const v = m.venda(m.pontos.centro, {
      dia,
      // 16:00 de Brasília.
      finalizadaEm: '2026-11-14T19:00:00.000Z',
      itens: [1, 2, 3].map(() => ({ produto: bala, quantidade: 1, preco: '0.10' })),
      pagamentos: [{ forma: m.formas.dinheiro, tipo: 'dinheiro', valor: '0.30' }],
    });
    await m.aplicar(m.pontos.centro, 'venda.finalizada', v.payload);
    const gravados = await consultar<{ quantidade: string; custo: string | null }>(
      emp.nomeBanco,
      'select quantidade::text as quantidade, custo_unitario::text as custo from itens_venda where venda_id = $1',
      [v.venda.id],
    );
    expect(gravados.map((g) => g.custo)).toEqual(['0.0040', '0.0040', '0.0040']);
    const referencia = custoProdutoRelatorio(
      gravados.map((g) => ({ quantidade: g.quantidade, custoUnitario: g.custo })),
    );
    expect(referencia).toBe('0.01');
    const r = await ok(admin, {
      dataInicial: dia,
      dataFinal: dia,
      lojaIds: m.lojas.centro,
      visao: 'todos',
    });
    expect(r.itens).toEqual([
      expect.objectContaining({ produtoId: bala.id, valorTotal: '0.30', custo: referencia, lucro: '0.29' }),
    ]);
    expect(r.resumo).toMatchObject({ custo: referencia, lucro: '0.29' });
  });
});
