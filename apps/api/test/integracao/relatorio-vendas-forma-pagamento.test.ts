/**
 * Vendas por forma de pagamento (ERP 16.16; REL-B6; README da API › decisão 248) sobre a massa comum
 * (`massa-relatorios-vendas.ts`), os dados extras de 12/11 (a venda paga em duas formas, `carregarExtrasVendas`) e os
 * das formas de 16/11 (`carregarExtrasFormas`: o PIX recusado numa venda finalizada e a taxa do débito arredondada
 * pagamento a pagamento). Na Loja Centro em 10/11: Dinheiro 20,00 (2 vendas, ticket 10,00, 23,26%), PIX 50,00 (1,
 * 58,14%), Débito 16,00 (1, 18,60%, taxa 0,32, líquido 15,68); Total geral 86,00 = o Total do Vendas geral. O troco da
 * V1 e o pagamento estornado da V4 (cancelada) ficam fora; o escopo das lojas (401, 403, 422, a de treino fora); a
 * exportação com os mesmos números; o "só leitura"; e a forma renomeada depois da venda com o nome atual.
 */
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
  carregarExtrasFormas,
  carregarExtrasVendas,
  carregarMassaVendas,
  DIA_EXTRAS,
  DIA_FORMAS,
  DIA_MASSA,
  ESPERADO_CENTRO_10_11,
  ESPERADO_FORMAS_CENTRO_16_11,
  type ExtrasFormas,
  type MassaVendas,
} from './massa-relatorios-vendas.js';

let amb: Ambiente;
let emp: EmpresaTeste;
let m: MassaVendas;
let x: ExtrasFormas;
let admin: string;
/** O relatório e a exportação; só a Loja Centro. */
let centro: string;
/** As vendas e a exportação, sem o relatório. */
let semRelatorio: string;
/** O relatório, sem `relatorios.exportar`; só a Loja Centro. */
let semExportar: string;
/** A descrição de cada forma da massa no cadastro (a do seed da empresa). */
let nomes: { dinheiro: string; pix: string; debito: string };

const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });
const INEXISTENTE = '0190a000-0000-7000-8000-00000000dead';

const relatorio = (token: string, query: Record<string, string>) =>
  amb.http().get('/api/relatorios/vendas-forma-pagamento').query(query).set(bearer(token));

async function ok(token: string, query: Record<string, string>) {
  const r = await relatorio(token, query);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body;
}

const exportar = (token: string, query: Record<string, string>) =>
  amb
    .http()
    .get('/api/relatorios/vendas-forma-pagamento/exportar')
    .query({ formato: 'csv', ...query })
    .set(bearer(token));
const linhasCsv = (texto: string) =>
  texto
    .replace(/^\uFEFF/, '')
    .trim()
    .split(/\r?\n/)
    .map((l) => l.split(';'));
const reaisCsv = (v: string | undefined) =>
  v === undefined || v === '' ? null : Number(v.replace(',', '.'));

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

/** O dia 10/11 (a massa comum), sem loja: todas as permitidas. */
const dia10 = () => ({ dataInicial: DIA_MASSA, dataFinal: DIA_MASSA });
/** O dia 10/11 da Loja Centro. */
const centro10 = () => ({ ...dia10(), lojaIds: m.lojas.centro });
const resumo = (body: { itens: Array<{ descricao: string; quantidade: number; total: string }> }) =>
  body.itens.map((l) => [l.descricao, l.quantidade, l.total]);

beforeAll(async () => {
  amb = await criarAmbiente();
  emp = await amb.criarEmpresa();
  admin = await amb.entrar(emp.codigo, 'admin', emp.senha);
  m = await carregarMassaVendas(amb, emp, admin);
  await carregarExtrasVendas(amb, emp, admin, m);
  x = await carregarExtrasFormas(emp, m);
  const formas = await consultar<{ id: string; descricao: string }>(
    emp.nomeBanco,
    'select id, descricao from formas_pagamento where id = any($1::uuid[])',
    [[m.formas.dinheiro, m.formas.pix, m.formas.debito]],
  );
  const nome = (id: string) => formas.find((f) => f.id === id)!.descricao;
  nomes = { dinheiro: nome(m.formas.dinheiro), pix: nome(m.formas.pix), debito: nome(m.formas.debito) };
  await perfil('teste_fp_centro', ['relatorios.vendas_forma_pagamento', 'relatorios.exportar']);
  await perfil('teste_fp_sem_relatorio', ['vendas.ver', 'relatorios.exportar']);
  await perfil('teste_fp_sem_exportar', ['relatorios.vendas_forma_pagamento']);
  await criarUsuario(emp.nomeBanco, {
    login: 'fpcentro',
    perfil: 'teste_fp_centro',
    lojas: [m.lojas.centro],
  });
  await criarUsuario(emp.nomeBanco, {
    login: 'fpsemrel',
    perfil: 'teste_fp_sem_relatorio',
    lojas: [m.lojas.centro],
  });
  await criarUsuario(emp.nomeBanco, {
    login: 'fpsemexp',
    perfil: 'teste_fp_sem_exportar',
    lojas: [m.lojas.centro],
  });
  centro = await amb.entrar(emp.codigo, 'fpcentro', SENHA_TESTE);
  semRelatorio = await amb.entrar(emp.codigo, 'fpsemrel', SENHA_TESTE);
  semExportar = await amb.entrar(emp.codigo, 'fpsemexp', SENHA_TESTE);
}, 300_000);

afterAll(async () => {
  await amb?.fechar();
});

describe('as formas e o Total geral', () => {
  it('Loja Centro em 10/11: os números conferidos à mão, em decimal exato (texto), do maior total para o menor', async () => {
    const b = await ok(admin, centro10());
    expect(b.itens).toEqual([
      {
        formaPagamentoId: m.formas.pix,
        descricao: nomes.pix,
        tipoForma: 'pix',
        quantidade: 1,
        total: '50.00',
        percentual: '58.14',
        ticketMedio: '50.00',
        taxaEstimada: '0.00',
        liquidoEstimado: '50.00',
      },
      {
        formaPagamentoId: m.formas.dinheiro,
        descricao: nomes.dinheiro,
        tipoForma: 'dinheiro',
        quantidade: 2,
        total: '20.00',
        percentual: '23.26',
        ticketMedio: '10.00',
        taxaEstimada: '0.00',
        liquidoEstimado: '20.00',
      },
      {
        formaPagamentoId: m.formas.debito,
        descricao: nomes.debito,
        tipoForma: 'cartao_debito',
        quantidade: 1,
        total: '16.00',
        percentual: '18.60',
        ticketMedio: '16.00',
        // 16,00 × 1,99% = 0,3184.
        taxaEstimada: '0.32',
        liquidoEstimado: '15.68',
      },
    ]);
    expect(b.totalGeral).toEqual({
      quantidade: ESPERADO_CENTRO_10_11.quantidade,
      total: ESPERADO_CENTRO_10_11.total,
      percentual: '100.00',
      ticketMedio: ESPERADO_CENTRO_10_11.ticketMedio,
      taxaEstimada: '0.32',
      liquidoEstimado: '85.68',
    });
    // As porcentagens somam 100,00.
    const soma = b.itens.reduce(
      (t: number, l: { percentual: string }) => t + Math.round(Number(l.percentual) * 100),
      0,
    );
    expect(soma).toBe(10000);
  });

  it('o troco da V1 não conta (dinheiro 20,00, não 30,00) e o pagamento estornado da V4 cancelada fica fora', async () => {
    const pagamentos = await consultar<{ valor: string; troco: string; status: string }>(
      emp.nomeBanco,
      `select valor::text as valor, troco::text as troco, status from pagamentos_venda
        where id = any($1::uuid[]) order by sequencia`,
      [[...m.vendas.v1.pagamentos, ...m.vendas.v4.pagamentos]],
    );
    expect(pagamentos).toEqual(
      expect.arrayContaining([
        { valor: '10.00', troco: '10.00', status: 'aprovado' },
        { valor: '60.00', troco: '0.00', status: 'estornado' },
      ]),
    );
    const dinheiro = (await ok(admin, centro10())).itens.find(
      (l: { formaPagamentoId: string }) => l.formaPagamentoId === m.formas.dinheiro,
    );
    expect(dinheiro).toMatchObject({ quantidade: 2, total: '20.00' });
  });

  it('o Total geral é o Total do Vendas geral, e cada forma bate com o agrupado por forma do Vendas geral', async () => {
    const geral = async (query: Record<string, string>) => {
      const r = await amb.http().get('/api/relatorios/vendas-geral').query(query).set(bearer(admin));
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      return r.body;
    };
    for (const dia of [DIA_MASSA, DIA_EXTRAS, DIA_FORMAS]) {
      const filtros = { dataInicial: dia, dataFinal: dia, lojaIds: m.lojas.centro };
      const b = await ok(admin, filtros);
      const vg = await geral(filtros);
      expect(b.totalGeral.total).toBe(vg.resumo.total);
      expect(b.totalGeral.quantidade).toBe(vg.resumo.quantidade);
      const grupos = await geral({ ...filtros, agruparPor: 'forma_pagamento', tamanho: '50' });
      expect(
        Object.fromEntries(
          grupos.itens.map((g: { chave: string; quantidade: number; total: string }) => [
            g.chave,
            [g.quantidade, g.total],
          ]),
        ),
      ).toEqual(
        Object.fromEntries(
          b.itens.map((l: { formaPagamentoId: string; quantidade: number; total: string }) => [
            l.formaPagamentoId,
            [l.quantidade, l.total],
          ]),
        ),
      );
    }
  });

  it('12/11: a venda paga em duas formas conta nas duas, e uma vez só na quantidade do Total geral', async () => {
    const b = await ok(admin, { dataInicial: DIA_EXTRAS, dataFinal: DIA_EXTRAS, lojaIds: m.lojas.centro });
    // Dinheiro: o combo 18,00 + a lata sem custo 5,00 + 40,00 da mista; PIX: o brinde 2,00 + 20,00 da mista.
    expect(resumo(b)).toEqual([
      [nomes.dinheiro, 3, '63.00'],
      [nomes.pix, 2, '22.00'],
    ]);
    expect(b.totalGeral).toMatchObject({ quantidade: 4, total: '85.00', ticketMedio: '21.25' });
  });

  it('16/11: o PIX não aprovado de uma venda finalizada fica fora; a taxa é arredondada pagamento a pagamento', async () => {
    const b = await ok(admin, { dataInicial: DIA_FORMAS, dataFinal: DIA_FORMAS, lojaIds: m.lojas.centro });
    const e = ESPERADO_FORMAS_CENTRO_16_11;
    expect(b.itens).toEqual([
      expect.objectContaining({
        formaPagamentoId: m.formas.dinheiro,
        quantidade: e.dinheiro.quantidade,
        total: e.dinheiro.total,
        taxaEstimada: e.dinheiro.taxa,
      }),
      expect.objectContaining({
        formaPagamentoId: m.formas.debito,
        quantidade: e.debito.quantidade,
        total: e.debito.total,
        ticketMedio: e.debito.ticket,
        taxaEstimada: e.debito.taxa,
        liquidoEstimado: e.debito.liquido,
      }),
    ]);
    expect(b.totalGeral).toEqual({
      quantidade: e.totalGeral.quantidade,
      total: e.totalGeral.total,
      percentual: '100.00',
      ticketMedio: e.totalGeral.ticket,
      taxaEstimada: e.totalGeral.taxa,
      liquidoEstimado: e.totalGeral.liquido,
    });
    expect(b.itens.map((l: { formaPagamentoId: string }) => l.formaPagamentoId)).not.toContain(m.formas.pix);
    expect(x.vendas.pixRecusado.pagamentos).toHaveLength(2);
  });

  it('um período sem vendas: nenhuma forma e o Total geral zerado (o % e o ticket nulos)', async () => {
    const b = await ok(admin, { dataInicial: '2026-11-20', dataFinal: '2026-11-21' });
    expect(b).toEqual({
      itens: [],
      totalGeral: {
        quantidade: 0,
        total: '0.00',
        percentual: null,
        ticketMedio: null,
        taxaEstimada: '0.00',
        liquidoEstimado: '0.00',
      },
    });
  });

  it('a venda das 02:30 de 11/11 (V5) conta em 10/11; em 11/11 não há nada', async () => {
    const b = await ok(admin, {
      dataInicial: '2026-11-11',
      dataFinal: '2026-11-11',
      lojaIds: m.lojas.centro,
    });
    expect(b.itens).toEqual([]);
  });
});

describe('os filtros e o escopo', () => {
  it('todas as lojas permitidas: a Loja Bairro junto; a de treino fora por padrão, com o filtro', async () => {
    const todas = await ok(admin, dia10());
    // A Loja Bairro: 1 lata de 5,00 em dinheiro.
    expect(resumo(todas)).toEqual([
      [nomes.pix, 1, '50.00'],
      [nomes.dinheiro, 3, '25.00'],
      [nomes.debito, 1, '16.00'],
    ]);
    expect(todas.totalGeral).toMatchObject({ quantidade: 5, total: '91.00' });
    expect((await ok(admin, { ...dia10(), treino: 'incluir' })).totalGeral).toMatchObject({
      quantidade: 6,
      total: '101.00',
    });
    expect(resumo(await ok(admin, { ...dia10(), treino: 'somente' }))).toEqual([
      [nomes.dinheiro, 1, '10.00'],
    ]);
    // Escolhida pelo nome, a loja de treino vale.
    expect((await ok(admin, { ...dia10(), lojaIds: m.lojas.treino })).totalGeral.total).toBe('10.00');
    expect(
      (await ok(admin, { ...dia10(), lojaIds: `${m.lojas.centro},${m.lojas.bairro}` })).totalGeral.total,
    ).toBe('91.00');
  });

  it('o caixa (só com uma loja)', async () => {
    const caixa = await ok(admin, { ...centro10(), numeroCaixa: String(m.pontos.centro.numero) });
    expect(caixa.totalGeral.total).toBe('86.00');
    const outro = await ok(admin, { ...centro10(), numeroCaixa: String(m.pontos.bairro.numero) });
    expect(outro.itens).toEqual([]);
    expect((await relatorio(admin, { ...dia10(), numeroCaixa: '1' })).status).toBe(422);
  });

  it('401 sem sessão; 403 sem o relatório e com a loja fora; 422 com a inexistente e o período maior que 366 dias', async () => {
    expect((await amb.http().get('/api/relatorios/vendas-forma-pagamento').query(centro10())).status).toBe(
      401,
    );
    expect((await relatorio(semRelatorio, centro10())).status).toBe(403);
    expect((await relatorio(centro, { ...dia10(), lojaIds: m.lojas.bairro })).status).toBe(403);
    expect((await relatorio(admin, { ...dia10(), lojaIds: INEXISTENTE })).status).toBe(422);
    expect((await relatorio(admin, { dataInicial: '2025-11-01', dataFinal: '2026-11-10' })).status).toBe(422);
    expect((await relatorio(admin, { dataInicial: DIA_MASSA })).status).toBe(422);
  });

  it('sem loja escolhida, só as permitidas', async () => {
    const b = await ok(centro, dia10());
    expect(b.totalGeral).toMatchObject({ quantidade: 4, total: '86.00' });
    expect(resumo(b)).toEqual([
      [nomes.pix, 1, '50.00'],
      [nomes.dinheiro, 2, '20.00'],
      [nomes.debito, 1, '16.00'],
    ]);
  });
});

describe('a exportação', () => {
  it('o arquivo com os mesmos números da tela', async () => {
    const r = await exportar(admin, centro10());
    expect(r.status, r.text).toBe(200);
    const [cabecalho, ...linhas] = linhasCsv(r.text);
    expect(cabecalho).toEqual([
      'Forma de pagamento',
      'Quantidade de vendas',
      'Total',
      '% do total geral',
      'Ticket médio',
      'Taxa estimada',
      'Líquido estimado',
    ]);
    expect(linhas.map((l) => l[0])).toEqual([nomes.pix, nomes.dinheiro, nomes.debito]);
    expect(linhas.map((l) => l.slice(1).map(reaisCsv))).toEqual([
      [1, 50, 58.14, 50, 0, 50],
      [2, 20, 23.26, 10, 0, 20],
      [1, 16, 18.6, 16, 0.32, 15.68],
    ]);
  });

  it('só as lojas permitidas; a de fora = 403; sem relatorios.exportar ou sem o relatório = 403; inexistente = 422', async () => {
    const r = await exportar(centro, dia10());
    expect(r.status, r.text).toBe(200);
    const [, ...linhas] = linhasCsv(r.text);
    // Sem a Loja Bairro: o dinheiro é 20,00 (com ela, 25,00).
    expect(
      linhas
        .find((l) => l[0] === nomes.dinheiro)!
        .slice(1, 3)
        .map(reaisCsv),
    ).toEqual([2, 20]);
    expect((await exportar(centro, { ...dia10(), lojaIds: m.lojas.bairro })).status).toBe(403);
    expect((await exportar(semExportar, centro10())).status).toBe(403);
    expect((await exportar(semRelatorio, centro10())).status).toBe(403);
    expect((await exportar(admin, { ...dia10(), lojaIds: INEXISTENTE })).status).toBe(422);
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
    await ok(centro, dia10());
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
        where acao = 'exportar' and localizacao = 'Relatórios › Vendas por forma de pagamento'
          and xmin::text::bigint >= $1`,
      [marca],
    )) as [{ n: number }];
    expect(n).toBe(1);
  });
});

// Por último: muda o cadastro da forma (os casos acima leem o nome do seed).
describe('a forma renomeada depois da venda', () => {
  it('aparece com o nome atual na tela e no arquivo; o pagamento guarda o nome da hora da venda', async () => {
    const d = await amb.http().get(`/api/formas-pagamento/${m.formas.debito}`).set(bearer(admin));
    expect(d.status, JSON.stringify(d.body)).toBe(200);
    const {
      id: _i,
      criadoEm: _c,
      atualizadoEm: _a,
      atualizadoPorNome: _n,
      senhaLiberacaoDefinida: _s,
      ...corpo
    } = d.body;
    const r = await amb
      .http()
      .put(`/api/formas-pagamento/${m.formas.debito}`)
      .set(bearer(admin))
      .send({ ...corpo, descricao: 'Débito maquininha nova' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const b = await ok(admin, centro10());
    expect(b.itens[2]).toMatchObject({
      formaPagamentoId: m.formas.debito,
      descricao: 'Débito maquininha nova',
    });
    const [gravado] = await consultar<{ descricao: string }>(
      emp.nomeBanco,
      'select descricao_forma as descricao from pagamentos_venda where forma_pagamento_id = $1 limit 1',
      [m.formas.debito],
    );
    expect(gravado!.descricao).not.toBe('Débito maquininha nova');
    const [, ...linhas] = linhasCsv((await exportar(admin, centro10())).text);
    expect(linhas[2]![0]).toBe('Débito maquininha nova');
  });
});
