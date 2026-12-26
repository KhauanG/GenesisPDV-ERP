/**
 * Curva ABC (ERP 16.17; REL-B10; README da API › decisão 252) sobre a massa comum (`massa-relatorios-vendas.ts`,
 * semeada pelo push real), os dados extras de 12/11 (o combo e o brinde de custo zero) e os da Curva ABC, de 19/11 (o
 * Carvão em KG vendido abaixo do custo): as classes da Loja Centro em 10/11 pelos três critérios com os cortes 80/95 e
 * 50/85, conferidas à mão e com a regra do shared, o decimal exato em texto, a V4 cancelada fora e a V5 das 02:30 de
 * 11/11 no dia 10, a curva por quantidade dentro de cada unidade, o lucro negativo em C e fora da base, o custo zero
 * na nota, o lucro só com `vendas.ver_lucro` (403 no critério), o escopo das lojas (401, 403, 422, a de treino fora),
 * o limite de produtos (422), a página cortada depois de classificar, a exportação com os números da tela, o Σ lucro
 * igual ao dos Produtos vendidos com o custo de 4 casas e o produto sem custo gravado (20/11), a permissão nova pelo
 * seed (o Gerente a recebe; o cargo personalizado sem ela, 403) e o pull do caixa, que não a recebe (é do ERP) e não
 * falha.
 */
import { classificarCurvaAbc, consultaCurvaAbcSchema, PERMISSOES } from '@genesis/shared';
import { drizzle } from 'drizzle-orm/node-postgres';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { SessaoErp } from '../../src/auth/auth.service.js';
import { posMigracaoEmpresa } from '../../src/plataforma/provisionamento.js';
import { paginaCurvaAbc } from '../../src/relatorios/curva-abc.js';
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
  cabecalhos,
  carregarExtrasCurvaAbc,
  carregarExtrasVendas,
  carregarMassaVendas,
  DIA_CURVA_ABC,
  DIA_EXTRAS,
  DIA_MASSA,
  ESPERADO_CENTRO_10_11,
  type ExtrasCurvaAbc,
  type ExtrasVendas,
  type MassaVendas,
} from './massa-relatorios-vendas.js';

let amb: Ambiente;
let emp: EmpresaTeste;
let m: MassaVendas;
let x: ExtrasVendas;
let xc: ExtrasCurvaAbc;
let admin: string;
/** O relatório e a exportação, sem `vendas.ver_lucro`; só a Loja Centro. */
let semLucro: string;
/** Só `vendas.ver_lucro`, `relatorios.exportar` e os Produtos vendidos (um cargo personalizado sem a Curva ABC). */
let semRelatorio: string;
/** O relatório e `vendas.ver_lucro`, sem `relatorios.exportar`; só a Loja Centro. */
let semExportar: string;
/** A conexão direta ao banco da empresa (o limite de produtos e o pós-migração). */
let cliente: pg.Client | undefined;

const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });
const INEXISTENTE = '0190a000-0000-7000-8000-00000000dead';

function relatorio(token: string, query: Record<string, string>) {
  return amb.http().get('/api/relatorios/curva-abc').query(query).set(bearer(token));
}

async function ok(token: string, query: Record<string, string>) {
  const r = await relatorio(token, query);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body;
}

const exportar = (token: string, query: Record<string, string>) =>
  amb
    .http()
    .get('/api/relatorios/curva-abc/exportar')
    .query({ formato: 'csv', ...query })
    .set(bearer(token));
const linhasCsv = (texto: string) =>
  texto
    .replace(/^\uFEFF/, '')
    .trim()
    .split(/\r?\n/)
    .map((l) => l.split(';'));
const nCsv = (v: string | undefined) => (v === '' || v === undefined ? null : Number(v.replace(',', '.')));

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

/** Um dia da Loja Centro. */
const centro = (dia: string, extra: Record<string, string> = {}) => ({
  dataInicial: dia,
  dataFinal: dia,
  lojaIds: m.lojas.centro,
  ...extra,
});
const centro10 = (extra: Record<string, string> = {}) => centro(DIA_MASSA, extra);

/** O banco da empresa pelo Drizzle, na conexão direta (as chamadas diretas ao `paginaCurvaAbc`). */
async function bancoDireto(): Promise<DbEmpresa> {
  cliente ??= await conectar(emp.nomeBanco);
  return drizzle(cliente) as unknown as DbEmpresa;
}
/** A sessão das chamadas diretas: todas as lojas, com `vendas.ver_lucro`. */
const sessaoDireta = { lojas: null, permissoes: new Set(['vendas.ver_lucro']) } as unknown as SessaoErp;

type Linha = Record<string, unknown> & { produtoNome: string };
/** `nome classe % acumulado` de cada linha, na ordem da resposta. */
const curva = (body: { itens: Linha[] }) =>
  body.itens.map((l) => `${l.produtoNome} ${l.classe ?? '—'} ${l.percentual ?? '—'} ${l.acumulado ?? '—'}`);

beforeAll(async () => {
  amb = await criarAmbiente();
  emp = await amb.criarEmpresa();
  admin = await amb.entrar(emp.codigo, 'admin', emp.senha);
  m = await carregarMassaVendas(amb, emp, admin);
  x = await carregarExtrasVendas(amb, emp, admin, m);
  xc = await carregarExtrasCurvaAbc(amb, admin, m, x.brinde);
  await perfil('teste_abc_sem_lucro', ['relatorios.curva_abc', 'relatorios.exportar']);
  await perfil('teste_abc_sem_relatorio', [
    'vendas.ver_lucro',
    'relatorios.exportar',
    'relatorios.produtos_vendidos',
  ]);
  await perfil('teste_abc_sem_exportar', ['relatorios.curva_abc', 'vendas.ver_lucro']);
  await criarUsuario(emp.nomeBanco, {
    login: 'abcsemlucro',
    perfil: 'teste_abc_sem_lucro',
    lojas: [m.lojas.centro],
  });
  await criarUsuario(emp.nomeBanco, {
    login: 'abcsemrel',
    perfil: 'teste_abc_sem_relatorio',
    lojas: [m.lojas.centro],
  });
  await criarUsuario(emp.nomeBanco, {
    login: 'abcsemexp',
    perfil: 'teste_abc_sem_exportar',
    lojas: [m.lojas.centro],
  });
  semLucro = await amb.entrar(emp.codigo, 'abcsemlucro', SENHA_TESTE);
  semRelatorio = await amb.entrar(emp.codigo, 'abcsemrel', SENHA_TESTE);
  semExportar = await amb.entrar(emp.codigo, 'abcsemexp', SENHA_TESTE);
}, 300_000);

afterAll(async () => {
  await cliente?.end();
  await amb?.fechar();
});

describe('as classes da Loja Centro em 10/11 (cortes 80/95)', () => {
  it('faturamento: Fardo 50,00 A, Lata 26,00 A (anterior 58,14%), Gelo 10,00 B (anterior 88,37%)', async () => {
    const b = await ok(admin, centro10());
    expect(b).toMatchObject({ criterio: 'faturamento', corteA: 80, corteB: 95, total: 3, pagina: 1 });
    const { lata, fardo, gelo } = m.produtos;
    // A V4 (Fardo, cancelada) fora; a V5 (Gelo, 02:30 de 11/11) no dia 10; a Lata com o acréscimo rateado da V3.
    expect(b.itens).toEqual([
      {
        produtoId: fardo.id,
        produtoCodigo: fardo.codigo,
        produtoNome: 'Fardo 12 latas',
        unidade: 'UN',
        posicao: 1,
        quantidade: '1.000',
        faturamento: '50.00',
        // Sem troca no dia (F3-B50A): nada devolvido.
        devolvido: '0.00',
        lucro: '10.00',
        percentual: '58.14',
        acumulado: '58.14',
        classe: 'A',
        classeFaturamento: 'A',
        classeQuantidade: 'A',
        classeLucro: 'A',
      },
      expect.objectContaining({
        produtoId: lata.id,
        posicao: 2,
        quantidade: '5.000',
        faturamento: '26.00',
        lucro: '11.00',
        percentual: '30.23',
        acumulado: '88.37',
        classe: 'A',
        classeQuantidade: 'A',
        classeLucro: 'A',
      }),
      expect.objectContaining({
        produtoId: gelo.id,
        posicao: 3,
        faturamento: '10.00',
        lucro: '6.00',
        percentual: '11.63',
        acumulado: '100.00',
        classe: 'B',
        classeFaturamento: 'B',
        classeQuantidade: 'B',
        classeLucro: 'A',
      }),
    ]);
    // Σ = o total e o lucro do Vendas geral (sem taxa nesta massa).
    expect(b.resumo).toEqual({
      produtos: 3,
      faturamento: ESPERADO_CENTRO_10_11.total,
      devolvido: '0.00',
      lucro: ESPERADO_CENTRO_10_11.lucro,
      classes: [
        { classe: 'A', produtos: 2, percentual: '88.37' },
        { classe: 'B', produtos: 1, percentual: '11.63' },
        { classe: 'C', produtos: 0, percentual: '0.00' },
      ],
      semClasse: 0,
      semCusto: 0,
      custoZero: 0,
      lucroNaoPositivo: 0,
      unidades: ['UN'],
    });
  });

  it('quantidade (todos UN): Lata 5 A, Fardo 1 A (o código 2 antes do 3; anterior 71,43%), Gelo 1 B (anterior 85,71%)', async () => {
    const b = await ok(admin, centro10({ criterio: 'quantidade' }));
    expect(curva(b)).toEqual([
      'Lata 350 ml A 71.43 71.43',
      'Fardo 12 latas A 14.29 85.71',
      'Gelo 5 kg B 14.29 100.00',
    ]);
    // Na quantidade, os cards só contam (as unidades não se somam).
    expect(b.resumo.classes).toEqual([
      { classe: 'A', produtos: 2, percentual: null },
      { classe: 'B', produtos: 1, percentual: null },
      { classe: 'C', produtos: 0, percentual: null },
    ]);
  });

  it('lucro: Lata 11,00, Fardo 10,00, Gelo 6,00 (anteriores 0 / 40,74 / 77,78): todos A', async () => {
    const b = await ok(admin, centro10({ criterio: 'lucro' }));
    expect(curva(b)).toEqual([
      'Lata 350 ml A 40.74 40.74',
      'Fardo 12 latas A 37.04 77.78',
      'Gelo 5 kg A 22.22 100.00',
    ]);
    expect(b.itens.map((l: Linha) => l.lucro)).toEqual(['11.00', '10.00', '6.00']);
  });

  it('com os cortes 50/85: faturamento Fardo A, Lata B (anterior 58,14 ≥ 50), Gelo C (anterior 88,37 ≥ 85)', async () => {
    const b = await ok(admin, centro10({ corteA: '50', corteB: '85' }));
    expect(b).toMatchObject({ corteA: 50, corteB: 85 });
    expect(curva(b)).toEqual([
      'Fardo 12 latas A 58.14 58.14',
      'Lata 350 ml B 30.23 88.37',
      'Gelo 5 kg C 11.63 100.00',
    ]);
    // As três classes lado a lado também mudam com os cortes.
    expect(b.itens.map((l: Linha) => [l.classeQuantidade, l.classeLucro])).toEqual([
      ['B', 'A'],
      ['A', 'A'],
      ['C', 'B'],
    ]);
  });

  it('a mesma conta da regra do shared (classificarCurvaAbc) sobre os valores da resposta', async () => {
    const b = await ok(admin, centro10());
    const r = classificarCurvaAbc(
      b.itens.map((l: Linha) => ({ chave: l.produtoId, codigo: l.produtoCodigo, valor: l.faturamento })),
    );
    expect(r.itens.map((i) => [i.chave, i.classe, i.percentual, i.acumulado])).toEqual(
      b.itens.map((l: Linha) => [l.produtoId, l.classe, l.percentual, l.acumulado]),
    );
  });

  it('a página é cortada depois de classificar a lista inteira (posição, % e acumulado de toda a curva)', async () => {
    const b = await ok(admin, centro10({ tamanho: '20', pagina: '2' }));
    expect(b).toMatchObject({ total: 3, pagina: 2, itens: [] });
    // Pelo HTTP o tamanho mínimo é 20 (e o dia tem 3 produtos): direto, com o tamanho 1, a 2ª e a 3ª página trazem a
    // posição, o % e o acumulado da curva inteira (cortada antes de classificar, a Lata viria na posição 1, 100%).
    const db = await bancoDireto();
    const q = consultaCurvaAbcSchema.parse(centro10());
    const p2 = await paginaCurvaAbc(db, sessaoDireta, { ...q, tamanho: 1, pagina: 2 });
    expect(p2).toMatchObject({ total: 3, pagina: 2, tamanho: 1 });
    expect(p2.itens).toEqual([
      expect.objectContaining({
        produtoId: m.produtos.lata.id,
        posicao: 2,
        percentual: '30.23',
        acumulado: '88.37',
        classe: 'A',
      }),
    ]);
    const p3 = await paginaCurvaAbc(db, sessaoDireta, { ...q, tamanho: 1, pagina: 3 });
    expect(p3.itens).toEqual([
      expect.objectContaining({
        produtoId: m.produtos.gelo.id,
        posicao: 3,
        percentual: '11.63',
        acumulado: '100.00',
        classe: 'B',
      }),
    ]);
    // O resumo é o da lista inteira, em qualquer página.
    expect(p3.resumo).toMatchObject({ produtos: 3, faturamento: '86.00' });
  });
});

describe('os dados extras: a quantidade por unidade, o lucro negativo e o custo zero', () => {
  it('19/11 faturamento: Fardo 60 A, Lata 15 A (anterior 70,59%), Carvão 8 B (88,24%), Brinde 2 C (97,65%)', async () => {
    const b = await ok(admin, centro(DIA_CURVA_ABC));
    expect(curva(b)).toEqual([
      'Fardo 12 latas A 70.59 70.59',
      'Lata 350 ml A 17.65 88.24',
      'Carvão kg B 9.41 97.65',
      'Brinde chaveiro C 2.35 100.00',
    ]);
    expect(b.resumo).toMatchObject({
      produtos: 4,
      faturamento: '85.00',
      // 20 + 6 + 2 − 4.
      lucro: '24.00',
      custoZero: 1,
      lucroNaoPositivo: 1,
      unidades: ['KG', 'UN'],
    });
  });

  it('o lucro negativo (Carvão, −4,00) fica em C e fora da base: Fardo 20 A, Lata 6 A, Brinde 2 B', async () => {
    const b = await ok(admin, centro(DIA_CURVA_ABC, { criterio: 'lucro' }));
    // Base = 28 (só os positivos): os anteriores 0 / 71,43 / 92,86.
    expect(curva(b)).toEqual([
      'Fardo 12 latas A 71.43 71.43',
      'Lata 350 ml A 21.43 92.86',
      'Brinde chaveiro B 7.14 100.00',
      'Carvão kg C — —',
    ]);
    expect(b.itens.find((l: Linha) => l.produtoId === xc.carvao.id)).toMatchObject({
      lucro: '-4.00',
      classe: 'C',
      classeLucro: 'C',
      posicao: 4,
    });
    expect(b.resumo.classes).toEqual([
      { classe: 'A', produtos: 2, percentual: '92.86' },
      { classe: 'B', produtos: 1, percentual: '7.14' },
      { classe: 'C', produtos: 1, percentual: '0.00' },
    ]);
  });

  it('a quantidade é uma curva por unidade: KG (o Carvão, 100%) e UN (Lata 3, Fardo 1, Brinde 1 com o anterior 80% = B)', async () => {
    const b = await ok(admin, centro(DIA_CURVA_ABC, { criterio: 'quantidade' }));
    expect(
      b.itens.map((l: Linha) => `${l.unidade} ${l.posicao} ${l.produtoNome} ${l.classe} ${l.acumulado}`),
    ).toEqual([
      'KG 1 Carvão kg A 100.00',
      'UN 1 Lata 350 ml A 60.00',
      'UN 2 Fardo 12 latas A 80.00',
      'UN 3 Brinde chaveiro B 100.00',
    ]);
    expect(b.resumo.classes.map((c: { produtos: number }) => c.produtos)).toEqual([3, 1, 0]);
  });

  it('12/11: o combo pelos componentes e o brinde de custo zero contado na nota', async () => {
    const b = await ok(admin, centro(DIA_EXTRAS, { criterio: 'lucro' }));
    // Lata: 2 do combo (8,00) + 1 avulsa (5,00), custo 9,00 → 4,00; Gelo do combo 10,00 − 4,00; Fardo 60,00 − 40,00;
    // Brinde 2,00 − 0,00 (custo zero: entra cheio). Nenhum combo numa linha própria.
    expect(b.itens.map((l: Linha) => [l.produtoNome, l.lucro])).toEqual([
      ['Fardo 12 latas', '20.00'],
      ['Gelo 5 kg', '6.00'],
      ['Lata 350 ml', '4.00'],
      ['Brinde chaveiro', '2.00'],
    ]);
    expect(b.resumo).toMatchObject({ custoZero: 1, semCusto: 0, lucroNaoPositivo: 0 });
    // O filtro Produto com o combo traz só os componentes vendidos por ele.
    const doCombo = await ok(admin, centro(DIA_EXTRAS, { produtoId: x.combo.id }));
    expect(doCombo.itens.map((l: Linha) => [l.produtoNome, l.faturamento])).toEqual([
      ['Gelo 5 kg', '10.00'],
      ['Lata 350 ml', '8.00'],
    ]);
    expect(doCombo.referencias.produto).toMatchObject({ id: x.combo.id, nome: 'Combo churrasco' });
  });
});

describe('o lucro só com vendas.ver_lucro', () => {
  it('sem a permissão: o lucro e a classe por lucro nulos; o critério lucro = 403', async () => {
    const b = await ok(semLucro, centro10());
    expect(b.itens.map((l: Linha) => [l.produtoNome, l.classe, l.lucro, l.classeLucro])).toEqual([
      ['Fardo 12 latas', 'A', null, null],
      ['Lata 350 ml', 'A', null, null],
      ['Gelo 5 kg', 'B', null, null],
    ]);
    expect(b.resumo).toMatchObject({ lucro: null, semCusto: null, custoZero: null, lucroNaoPositivo: null });
    const r = await relatorio(semLucro, centro10({ criterio: 'lucro' }));
    expect(r.status).toBe(403);
    expect(JSON.stringify(r.body)).toContain('Vendas: ver lucro');
  });
});

describe('o escopo das lojas, os filtros e o acesso', () => {
  const periodo = { dataInicial: DIA_MASSA, dataFinal: DIA_MASSA };

  it('401 sem sessão; 403 sem a permissão do relatório (o cargo personalizado sem relatorios.curva_abc)', async () => {
    const anonimo = await amb.http().get('/api/relatorios/curva-abc').query(periodo);
    expect(anonimo.status).toBe(401);
    expect((await relatorio(semRelatorio, periodo)).status).toBe(403);
  });

  it('sem loja escolhida: as permitidas, sem a de treino; com o filtro, a de treino entra', async () => {
    const todas = await ok(admin, periodo);
    // A Lata da Loja Bairro (5,00) entra: 26 + 5.
    expect(todas.resumo.faturamento).toBe('91.00');
    expect(todas.itens.find((l: Linha) => l.produtoId === m.produtos.lata.id)).toMatchObject({
      faturamento: '31.00',
      quantidade: '6.000',
    });
    const comTreino = await ok(admin, { ...periodo, treino: 'incluir' });
    expect(comTreino.resumo.faturamento).toBe('101.00');
    // O usuário só da Loja Centro vê só a Centro.
    expect((await ok(semLucro, periodo)).resumo.faturamento).toBe('86.00');
  });

  it('403 com a loja fora das permitidas; 422 com a inexistente, o período longo, o caixa sem uma loja e os cortes fora da ordem', async () => {
    expect((await relatorio(semLucro, { ...periodo, lojaIds: m.lojas.bairro })).status).toBe(403);
    const inexistente = await relatorio(admin, { ...periodo, lojaIds: INEXISTENTE });
    expect(inexistente.status).toBe(422);
    expect(JSON.stringify(inexistente.body)).toContain('Loja não encontrada');
    const longo = await relatorio(admin, { dataInicial: '2025-11-09', dataFinal: DIA_MASSA });
    expect(longo.status).toBe(422);
    expect(JSON.stringify(longo.body)).toContain('O período vai até 366 dias');
    expect((await relatorio(admin, { ...periodo, numeroCaixa: '1' })).status).toBe(422);
    expect((await relatorio(admin, centro10({ corteA: '90', corteB: '85' }))).status).toBe(422);
    expect((await relatorio(admin, centro10({ criterio: 'margem' }))).status).toBe(422);
  });

  it('o caixa da Loja Centro e o produto filtram; o período sem venda devolve a lista vazia', async () => {
    const caixa = await ok(admin, centro10({ numeroCaixa: String(m.pontos.centro.numero) }));
    expect(caixa.resumo.faturamento).toBe('86.00');
    const outroCaixa = await ok(admin, centro10({ numeroCaixa: '99' }));
    expect(outroCaixa).toMatchObject({ total: 0, itens: [] });
    expect(outroCaixa.resumo).toMatchObject({ produtos: 0, faturamento: '0.00', lucro: null });
    const gelo = await ok(admin, centro10({ produtoId: m.produtos.gelo.id }));
    expect(curva(gelo)).toEqual(['Gelo 5 kg A 100.00 100.00']);
  });
});

describe('a exportação', () => {
  it('os números da tela, na ordem da curva, com o lucro e as três classes', async () => {
    const r = await exportar(admin, centro10({ corteA: '50', corteB: '85' }));
    expect(r.status, r.text).toBe(200);
    const [cabecalho, ...linhas] = linhasCsv(r.text);
    expect(cabecalho).toEqual([
      'Posição',
      'Código',
      'Produto',
      'Unidade',
      'Quantidade',
      'Faturamento',
      'Lucro bruto',
      '% do critério (Faturamento)',
      '% acumulado',
      'Classe (Faturamento)',
      'Classe por faturamento',
      'Classe por quantidade',
      'Classe por lucro',
      'Devolvido',
    ]);
    expect(
      linhas.map((l) => [
        nCsv(l[0]),
        l[2],
        nCsv(l[5]),
        nCsv(l[6]),
        nCsv(l[7]),
        nCsv(l[8]),
        l[9],
        l[11],
        l[12],
      ]),
    ).toEqual([
      [1, 'Fardo 12 latas', 50, 10, 58.14, 58.14, 'A', 'B', 'A'],
      [2, 'Lata 350 ml', 26, 11, 30.23, 88.37, 'B', 'A', 'A'],
      [3, 'Gelo 5 kg', 10, 6, 11.63, 100, 'C', 'C', 'B'],
    ]);
  });

  it('o critério lucro com o produto de lucro negativo: o % vazio, na mesma ordem da tela', async () => {
    const r = await exportar(admin, centro(DIA_CURVA_ABC, { criterio: 'lucro' }));
    expect(r.status, r.text).toBe(200);
    const [cabecalho, ...linhas] = linhasCsv(r.text);
    expect(cabecalho![7]).toBe('% do critério (Lucro bruto)');
    expect(linhas.map((l) => [l[2], nCsv(l[6]), nCsv(l[7]), l[9]])).toEqual([
      ['Fardo 12 latas', 20, 71.43, 'A'],
      ['Lata 350 ml', 6, 21.43, 'A'],
      ['Brinde chaveiro', 2, 7.14, 'B'],
      ['Carvão kg', -4, null, 'C'],
    ]);
  });

  it('sem vendas.ver_lucro: sem o lucro nem a classe por lucro, só as lojas permitidas; a de fora e o critério lucro = 403', async () => {
    const r = await exportar(semLucro, { dataInicial: DIA_MASSA, dataFinal: DIA_MASSA });
    expect(r.status, r.text).toBe(200);
    const [cabecalho, ...linhas] = linhasCsv(r.text);
    for (const c of ['Lucro bruto', 'Classe por lucro']) expect(cabecalho).not.toContain(c);
    expect(cabecalho).toContain('Faturamento');
    // Só a Loja Centro (a Lata da Loja Bairro fora).
    expect(linhas.map((l) => [l[2], nCsv(l[5])])).toEqual([
      ['Fardo 12 latas', 50],
      ['Lata 350 ml', 26],
      ['Gelo 5 kg', 10],
    ]);
    expect((await exportar(semLucro, { ...centro10(), lojaIds: m.lojas.bairro })).status).toBe(403);
    expect((await exportar(semLucro, centro10({ criterio: 'lucro' }))).status).toBe(403);
  });

  it('sem relatorios.exportar = 403; sem o relatório = 403; a loja inexistente = 422', async () => {
    expect((await exportar(semExportar, centro10())).status).toBe(403);
    expect((await exportar(semRelatorio, centro10())).status).toBe(403);
    expect((await exportar(admin, centro10({ lojaIds: INEXISTENTE }))).status).toBe(422);
  });
});

describe('o limite de produtos vendidos', () => {
  it('acima do limite, 422 "refine os filtros" (a massa tem 3 produtos no dia: com o limite 2, age)', async () => {
    const db = await bancoDireto();
    const q = consultaCurvaAbcSchema.parse(centro10());
    await expect(paginaCurvaAbc(db, sessaoDireta, q, 2)).rejects.toMatchObject({ codigo: 'REGRA_NEGOCIO' });
    await expect(paginaCurvaAbc(db, sessaoDireta, q, 2)).rejects.toThrow(/Refine os filtros/);
    expect((await paginaCurvaAbc(db, sessaoDireta, q, 3)).total).toBe(3);
  });
});

/** Um dia próprio desta parte (fora dos dias da massa): só a venda abaixo. */
const DIA_CUSTOS = '2026-11-20';

/**
 * Uma venda de 20/11 na Loja Centro: Fardo 60,00, Gelo 10,00 e Lata 5,00. Depois do push (que grava o `preco_custo` do
 * cadastro), o custo é posto à mão: o Gelo e a Lata com o custo de 4 casas 1,0050 e o Fardo **sem custo gravado** (o
 * caminho defensivo da linha "Custo nulo em vendas antigas" dos riscos do plano). O item vendido é imutável
 * (`tg_itens_venda_imutavel`): o update passa com os gatilhos desligados numa conexão própria, só nela.
 */
describe('o lucro do período arredondado só na soma e o produto sem custo gravado', () => {
  beforeAll(async () => {
    const c = m.pontos.centro;
    const v = m.venda(c, {
      dia: DIA_CUSTOS,
      // 15:00 de Brasília.
      finalizadaEm: '2026-11-20T18:00:00.000Z',
      itens: [
        { produto: m.produtos.fardo, quantidade: 1, preco: '60.00' },
        { produto: m.produtos.gelo, quantidade: 1, preco: '10.00' },
        { produto: m.produtos.lata, quantidade: 1, preco: '5.00' },
      ],
      pagamentos: [{ forma: m.formas.dinheiro, tipo: 'dinheiro', valor: '75.00' }],
    });
    await m.aplicar(c, 'venda.finalizada', v.payload);
    const direto = await conectar(emp.nomeBanco);
    try {
      await direto.query('set session_replication_role = replica');
      await direto.query(
        `update itens_venda set custo_unitario = case when produto_id = $2::uuid then null else 1.0050 end
          where venda_id = $1`,
        [v.venda.id, m.produtos.fardo.id],
      );
    } finally {
      await direto.end();
    }
  });

  it('o Σ lucro = o "Lucro" dos Produtos vendidos (Σ base − o custo arredondado uma vez: 15 − 2,01 = 12,99)', async () => {
    const b = await ok(admin, centro(DIA_CUSTOS, { criterio: 'lucro' }));
    // Cada linha arredonda o próprio custo (5 − 1,01 e 10 − 1,01); o total não soma esses arredondamentos (12,98).
    expect(b.itens.map((l: Linha) => [l.produtoNome, l.lucro])).toEqual([
      ['Gelo 5 kg', '8.99'],
      ['Lata 350 ml', '3.99'],
      ['Fardo 12 latas', null],
    ]);
    expect(b.resumo.lucro).toBe('12.99');
    const pv = await amb
      .http()
      .get('/api/relatorios/produtos-vendidos')
      .query(centro(DIA_CUSTOS))
      .set(bearer(admin));
    expect(pv.status, JSON.stringify(pv.body)).toBe(200);
    expect(pv.body.resumo.lucro).toBe(b.resumo.lucro);
    // O mesmo total com o critério faturamento (o resumo não depende do critério).
    expect((await ok(admin, centro(DIA_CUSTOS))).resumo.lucro).toBe('12.99');
  });

  it('o critério lucro: o produto sem custo fica sem classe, no fim, fora da base e contado na nota', async () => {
    const b = await ok(admin, centro(DIA_CUSTOS, { criterio: 'lucro' }));
    // Base = 12,98 (os lucros positivos da linha): Gelo 69,26% A, Lata (anterior 69,26) A.
    expect(curva(b)).toEqual([
      'Gelo 5 kg A 69.26 69.26',
      'Lata 350 ml A 30.74 100.00',
      'Fardo 12 latas — — —',
    ]);
    expect(b.itens[2]).toMatchObject({
      produtoId: m.produtos.fardo.id,
      posicao: 3,
      lucro: null,
      classe: null,
      classeLucro: null,
      classeFaturamento: 'A',
      classeQuantidade: 'A',
    });
    expect(b.resumo).toMatchObject({
      produtos: 3,
      faturamento: '75.00',
      semClasse: 1,
      semCusto: 1,
      custoZero: 0,
      lucroNaoPositivo: 0,
      classes: [
        { classe: 'A', produtos: 2, percentual: '100.00' },
        { classe: 'B', produtos: 0, percentual: '0.00' },
        { classe: 'C', produtos: 0, percentual: '0.00' },
      ],
    });
  });

  it('no faturamento e na quantidade, o mesmo produto classificado normalmente (sem classe só na classe por lucro)', async () => {
    const f = await ok(admin, centro(DIA_CUSTOS));
    // Fardo 80,00% A (anterior 0); Gelo, anterior 80,00 = B; Lata, anterior 93,33 = B.
    expect(curva(f)).toEqual([
      'Fardo 12 latas A 80.00 80.00',
      'Gelo 5 kg B 13.33 93.33',
      'Lata 350 ml B 6.67 100.00',
    ]);
    expect(f.itens[0]).toMatchObject({ classeLucro: null, lucro: null });
    expect(f.resumo).toMatchObject({ semClasse: 0, semCusto: 1 });
    const q = await ok(admin, centro(DIA_CUSTOS, { criterio: 'quantidade' }));
    expect(q.itens.map((l: Linha) => l.classe)).toEqual(['A', 'A', 'A']);
    expect(q.resumo).toMatchObject({ semClasse: 0, semCusto: 1 });
  });
});

/**
 * No fim do arquivo: o pós-migração mexe nos perfis e incrementa a versão das permissões de quem os usa (os tokens dos
 * testes acima continuam valendo, mas as permissões deles são relidas).
 */
describe('a permissão nova pelo seed e o caixa', () => {
  it('a empresa de antes ganha a chave no catálogo e no Gerente pelo pós-migração; o cargo personalizado, não', async () => {
    cliente ??= await conectar(emp.nomeBanco);
    await criarUsuario(emp.nomeBanco, { login: 'abcgerente', perfil: 'gerente', lojas: [m.lojas.centro] });
    // Volta a empresa ao que era antes do REL-B10: sem a chave no catálogo nem nos perfis.
    await cliente.query("delete from perfis_permissoes where permissao = 'relatorios.curva_abc'");
    await cliente.query("delete from permissoes where chave = 'relatorios.curva_abc'");
    await cliente.query('update usuarios set permissoes_versao = permissoes_versao + 1');
    const gerenteAntes = await amb.entrar(emp.codigo, 'abcgerente', SENHA_TESTE);
    expect((await relatorio(gerenteAntes, centro10())).status).toBe(403);

    await posMigracaoEmpresa(
      cliente,
      {
        codigo: emp.codigo,
        razaoSocial: 'Empresa Teste Ltda',
        nomeFantasia: null,
        cnpj: '11222333000181',
        email: null,
        regime: 'simples_nacional',
      },
      undefined,
      { ncms: false },
    );
    const catalogo = await consultar<{ modulo: string; grupo: string; descricao: string }>(
      emp.nomeBanco,
      "select modulo, grupo, descricao from permissoes where chave = 'relatorios.curva_abc' and excluido_em is null",
    );
    expect(catalogo).toEqual([{ modulo: 'erp', grupo: 'Relatórios', descricao: 'Relatório: Curva ABC' }]);
    const perfis = await consultar<{ chave: string }>(
      emp.nomeBanco,
      `select p.chave_sistema as chave from perfis_permissoes pp join perfis p on p.id = pp.perfil_id
        where pp.permissao = 'relatorios.curva_abc' and pp.excluido_em is null order by 1`,
    );
    expect(perfis.map((p) => p.chave)).toEqual(['administrador', 'gerente']);
    const gerente = await amb.entrar(emp.codigo, 'abcgerente', SENHA_TESTE);
    expect((await relatorio(gerente, centro10())).status).toBe(200);
    // O cargo personalizado sem a permissão continua sem ela (o dono a liga quando quiser).
    expect((await relatorio(semRelatorio, centro10())).status).toBe(403);
    expect(PERMISSOES.some((p) => p.chave === 'relatorios.curva_abc')).toBe(true);
  });

  it('o pull do caixa (acesso) não falha e não leva a chave nova: as permissões do ERP não descem ao PDV', async () => {
    const c = m.pontos.centro;
    const alteracoes: Array<{ tabela: string; linha: Record<string, unknown> }> = [];
    let desde = 0;
    for (let i = 0; i < 50; i++) {
      const r = await amb
        .http()
        .get(`/sync/pull?fluxo=acesso&desde=${desde}&limite=500`)
        .set(cabecalhos(c.token));
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      alteracoes.push(...r.body.alteracoes);
      desde = r.body.novo_cursor;
      if (!r.body.tem_mais) break;
    }
    const chaves = alteracoes.filter((a) => a.tabela === 'permissoes').map((a) => a.linha.chave as string);
    expect(chaves.length).toBeGreaterThan(0);
    expect(chaves.every((k) => k.startsWith('pdv.'))).toBe(true);
    const dosPerfis = alteracoes
      .filter((a) => a.tabela === 'perfis_permissoes')
      .map((a) => a.linha.permissao as string);
    expect(dosPerfis).not.toContain('relatorios.curva_abc');
    expect(dosPerfis.every((k) => k.startsWith('pdv.'))).toBe(true);
  });
});
