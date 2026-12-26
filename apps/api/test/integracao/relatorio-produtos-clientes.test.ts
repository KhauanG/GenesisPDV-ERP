/**
 * Produtos x Clientes (ERP 16.11; REL-B8; README da API › decisão 250) sobre a massa comum (`massa-relatorios-vendas.ts`:
 * a V2 e a V3 do "Cliente Teste" em 10/11) e os dados extras de 17/11 (`carregarExtrasClientes`, pelo push real): a
 * segunda cliente, o combo, a venda só com o CPF da nota (fora; REL-Q5 ★(A)), o cadastro rápido mesclado (aparece como
 * o definitivo), a cancelada (fora), a da madrugada (no dia anterior), a da Loja Bairro e a da loja de treino. As
 * linhas e a ordem (cliente, venda mais recente, sequência), os valores em decimal exato, o filtro de cliente e o de
 * produto (o combo traz os componentes), o escopo das lojas (401, 403, 422, a de treino fora), nenhum campo de
 * documento na resposta nem no arquivo, a exportação com os mesmos números e o "só leitura".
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
  carregarExtrasClientes,
  carregarExtrasVendas,
  carregarMassaVendas,
  DIA_CLIENTES,
  DIA_EXTRAS,
  DIA_MASSA,
  ESPERADO_CLIENTES_CENTRO_17_11,
  type ExtrasClientes,
  type ExtrasVendas,
  type MassaVendas,
} from './massa-relatorios-vendas.js';

let amb: Ambiente;
let emp: EmpresaTeste;
let m: MassaVendas;
let xv: ExtrasVendas;
let x: ExtrasClientes;
let admin: string;
/** O relatório e a exportação; só a Loja Centro. */
let centro: string;
/** `vendas.ver` e a exportação, sem o relatório. */
let semRelatorio: string;
/** O relatório, sem `relatorios.exportar`; só a Loja Centro. */
let semExportar: string;

const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });
const INEXISTENTE = '0190a000-0000-7000-8000-00000000dead';

const relatorio = (token: string, query: Record<string, string>) =>
  amb.http().get('/api/relatorios/produtos-clientes').query(query).set(bearer(token));

async function ok(token: string, query: Record<string, string>) {
  const r = await relatorio(token, query);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body;
}

const exportar = (token: string, query: Record<string, string>) =>
  amb
    .http()
    .get('/api/relatorios/produtos-clientes/exportar')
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

/** O dia 17/11 (os dados extras), sem loja: todas as permitidas. */
const dia17 = () => ({ dataInicial: DIA_CLIENTES, dataFinal: DIA_CLIENTES });
/** O dia 17/11 da Loja Centro. */
const centro17 = () => ({ ...dia17(), lojaIds: m.lojas.centro });
/** O dia da massa comum (10/11) da Loja Centro. */
const centro10 = () => ({ dataInicial: DIA_MASSA, dataFinal: DIA_MASSA, lojaIds: m.lojas.centro });
type Linha = { vendaId: string; produtoId: string; clienteId: string; lojaId: string };
const vendas = (body: { itens: Linha[] }) => body.itens.map((l) => l.vendaId);

beforeAll(async () => {
  amb = await criarAmbiente();
  emp = await amb.criarEmpresa();
  admin = await amb.entrar(emp.codigo, 'admin', emp.senha);
  m = await carregarMassaVendas(amb, emp, admin);
  xv = await carregarExtrasVendas(amb, emp, admin, m);
  x = await carregarExtrasClientes(amb, emp, admin, m, xv.combo);
  await perfil('teste_pc_centro', ['relatorios.produtos_clientes', 'relatorios.exportar']);
  await perfil('teste_pc_sem_relatorio', ['vendas.ver', 'relatorios.exportar']);
  await perfil('teste_pc_sem_exportar', ['relatorios.produtos_clientes']);
  await criarUsuario(emp.nomeBanco, {
    login: 'pccentro',
    perfil: 'teste_pc_centro',
    lojas: [m.lojas.centro],
  });
  await criarUsuario(emp.nomeBanco, {
    login: 'pcsemrel',
    perfil: 'teste_pc_sem_relatorio',
    lojas: [m.lojas.centro],
  });
  await criarUsuario(emp.nomeBanco, {
    login: 'pcsemexp',
    perfil: 'teste_pc_sem_exportar',
    lojas: [m.lojas.centro],
  });
  centro = await amb.entrar(emp.codigo, 'pccentro', SENHA_TESTE);
  semRelatorio = await amb.entrar(emp.codigo, 'pcsemrel', SENHA_TESTE);
  semExportar = await amb.entrar(emp.codigo, 'pcsemexp', SENHA_TESTE);
}, 300_000);

afterAll(async () => {
  await amb?.fechar();
});

describe('as linhas', () => {
  it('Loja Centro em 10/11: as 2 linhas do Cliente Teste (V3 e V2, a mais recente primeiro); V1 e V5, sem cliente, fora', async () => {
    const b = await ok(admin, centro10());
    expect(b.total).toBe(2);
    expect(b.resumo).toEqual({ clientes: 1, vendas: 2, valor: '66.00', devolvido: '0.00' });
    const [lata, fardo] = b.itens;
    const comum = {
      clienteId: m.cliente.id,
      clienteCodigo: m.cliente.codigo,
      clienteNome: 'Cliente Teste',
      lojaId: m.lojas.centro,
      lojaCodigo: 1,
      lojaNome: 'Loja Centro',
      lojaTreino: false,
      lojaFuso: 'America/Sao_Paulo',
      diaOperacional: DIA_MASSA,
      unidade: 'UN',
      kitDescricao: null,
      // A linha de venda (a devolução é do F3-B50A).
      tipo: 'venda',
      trocaId: null,
      trocaCodigo: null,
    };
    expect(lata).toEqual({
      ...comum,
      itemId: expect.any(String),
      vendaId: m.vendas.v3.id,
      numeroExibicao: m.vendas.v3.numeroExibicao,
      finalizadaEm: '2026-11-10T21:30:00.000Z',
      produtoId: m.produtos.lata.id,
      produtoCodigo: m.produtos.lata.codigo,
      produtoNome: 'Lata 350 ml',
      quantidade: '3.000',
      // O valor líquido: 15,00 + o acréscimo rateado de 1,00.
      valor: '16.00',
    });
    expect(fardo).toEqual({
      ...comum,
      itemId: expect.any(String),
      vendaId: m.vendas.v2.id,
      numeroExibicao: m.vendas.v2.numeroExibicao,
      finalizadaEm: '2026-11-10T18:00:00.000Z',
      produtoId: m.produtos.fardo.id,
      produtoCodigo: m.produtos.fardo.codigo,
      produtoNome: 'Fardo 12 latas',
      quantidade: '1.000',
      // 55,00 − o desconto rateado de 5,00.
      valor: '50.00',
    });
    expect(vendas(b)).not.toContain(m.vendas.v1.id);
    expect(vendas(b)).not.toContain(m.vendas.v5.id);
  });

  it('Loja Centro em 17/11: a ordem (cliente, venda mais recente, sequência); o combo ao lado; o mesclado como o definitivo', async () => {
    const b = await ok(admin, centro17());
    expect({ linhas: b.total, ...b.resumo }).toEqual(ESPERADO_CLIENTES_CENTRO_17_11);
    const v = x.vendas;
    expect(
      b.itens.map((l: Linha & { clienteNome: string; valor: string; kitDescricao: string | null }) => [
        l.clienteNome,
        l.vendaId,
        l.produtoId,
        l.valor,
        l.kitDescricao,
      ]),
    ).toEqual([
      // A da madrugada (02:30 de 18/11) é do dia 17/11 e a mais recente da Ana.
      ['Ana Cliente Rel', v.madrugada.id, m.produtos.lata.id, '5.00', null],
      ['Ana Cliente Rel', v.gelo.id, m.produtos.gelo.id, '10.00', null],
      // O cadastro rápido mesclado aparece pelo definitivo que o push gravou.
      ['Cliente Teste', v.mesclado.id, m.produtos.lata.id, '5.00', null],
      ['Cliente Teste', v.combo.id, m.produtos.lata.id, '8.00', 'COMBO CHURRASCO'],
      ['Cliente Teste', v.combo.id, m.produtos.gelo.id, '10.00', 'COMBO CHURRASCO'],
    ]);
    expect(b.itens[0]).toMatchObject({
      clienteId: x.ana.id,
      clienteCodigo: x.ana.codigo,
      diaOperacional: DIA_CLIENTES,
      finalizadaEm: '2026-11-18T05:30:00.000Z',
    });
    expect(b.itens[3]).toMatchObject({ quantidade: '2.000', produtoNome: 'Lata 350 ml' });
    // A venda só com o CPF e o nome na nota (sem cadastro) e a cancelada ficam fora.
    expect(vendas(b)).not.toContain(v.soNota.id);
    expect(vendas(b)).not.toContain(v.cancelada.id);
  });

  it('nenhum campo de documento na resposta (só o código e o nome do cliente)', async () => {
    const b = await ok(admin, { ...centro10(), clienteId: m.cliente.id });
    const texto = JSON.stringify(b);
    expect(texto).not.toMatch(/cpf|cnpj|documento/i);
    expect(texto).not.toContain('12345678909');
    expect(Object.keys(b.itens[0]).sort()).toEqual(
      [
        'tipo',
        'itemId',
        'vendaId',
        'numeroExibicao',
        'trocaId',
        'trocaCodigo',
        'clienteId',
        'clienteCodigo',
        'clienteNome',
        'lojaId',
        'lojaCodigo',
        'lojaNome',
        'lojaTreino',
        'lojaFuso',
        'diaOperacional',
        'finalizadaEm',
        'produtoId',
        'produtoCodigo',
        'produtoNome',
        'unidade',
        'kitDescricao',
        'quantidade',
        'valor',
      ].sort(),
    );
    expect(b.referencias.cliente).toEqual({
      id: m.cliente.id,
      codigo: m.cliente.codigo,
      nome: 'Cliente Teste',
    });
  });
});

describe('os filtros', () => {
  it('o cliente', async () => {
    const ana = await ok(admin, { ...centro17(), clienteId: x.ana.id });
    expect(vendas(ana)).toEqual([x.vendas.madrugada.id, x.vendas.gelo.id]);
    expect(ana.resumo).toEqual({ clientes: 1, vendas: 2, valor: '15.00', devolvido: '0.00' });
    // O alias não é cliente: o filtro é pelo definitivo gravado.
    expect((await ok(admin, { ...centro17(), clienteId: x.alias })).total).toBe(0);
  });

  it('o produto; o combo traz os componentes vendidos por ele', async () => {
    const lata = await ok(admin, { ...centro17(), produtoId: m.produtos.lata.id });
    expect(vendas(lata)).toEqual([x.vendas.madrugada.id, x.vendas.mesclado.id, x.vendas.combo.id]);
    expect(lata.referencias.produto).toEqual({
      id: m.produtos.lata.id,
      codigo: m.produtos.lata.codigo,
      nome: 'Lata 350 ml',
    });
    const combo = await ok(admin, { ...centro17(), produtoId: xv.combo.id });
    expect(combo.itens.map((l: Linha) => l.produtoId)).toEqual([m.produtos.lata.id, m.produtos.gelo.id]);
    expect(combo.resumo).toEqual({ clientes: 1, vendas: 1, valor: '18.00', devolvido: '0.00' });
    // O combo de 12/11 (sem cliente) não entra.
    expect(
      (await ok(admin, { dataInicial: DIA_EXTRAS, dataFinal: DIA_EXTRAS, produtoId: xv.combo.id })).total,
    ).toBe(0);
  });

  it('todas as lojas permitidas: a Loja Bairro junto; a de treino fora por padrão, com o filtro', async () => {
    const todas = await ok(admin, dia17());
    expect(todas.total).toBe(6);
    expect(todas.resumo).toEqual({ clientes: 2, vendas: 5, valor: '43.00', devolvido: '0.00' });
    expect(vendas(todas)).toContain(x.vendas.bairro.id);
    expect(vendas(todas)).not.toContain(x.vendas.treino.id);
    const incluir = await ok(admin, { ...dia17(), treino: 'incluir' });
    expect(incluir.total).toBe(7);
    const somente = await ok(admin, { ...dia17(), treino: 'somente' });
    expect(vendas(somente)).toEqual([x.vendas.treino.id]);
    expect(somente.itens[0].lojaTreino).toBe(true);
    expect(vendas(await ok(admin, { ...dia17(), lojaIds: m.lojas.treino }))).toEqual([x.vendas.treino.id]);
  });

  it('o caixa (só com uma loja)', async () => {
    expect((await ok(admin, { ...centro17(), numeroCaixa: String(m.pontos.centro.numero) })).total).toBe(5);
    expect((await ok(admin, { ...centro17(), numeroCaixa: String(m.pontos.bairro.numero) })).total).toBe(0);
    expect((await relatorio(admin, { ...dia17(), numeroCaixa: '1' })).status).toBe(422);
  });

  it('a página', async () => {
    const p1 = await ok(admin, { ...centro17(), tamanho: '20', pagina: '1' });
    expect(p1.itens).toHaveLength(5);
    const p2 = await ok(admin, { ...centro17(), tamanho: '20', pagina: '2' });
    expect(p2).toMatchObject({ itens: [], total: 5, pagina: 2, tamanho: 20 });
    expect(p2.resumo).toEqual(p1.resumo);
  });
});

describe('o acesso', () => {
  it('401 sem sessão; 403 sem o relatório e com a loja fora; 422 com a inexistente e o período maior que 366 dias', async () => {
    expect((await amb.http().get('/api/relatorios/produtos-clientes').query(centro17())).status).toBe(401);
    expect((await relatorio(semRelatorio, centro17())).status).toBe(403);
    expect((await relatorio(centro, { ...dia17(), lojaIds: m.lojas.bairro })).status).toBe(403);
    expect((await relatorio(admin, { ...dia17(), lojaIds: INEXISTENTE })).status).toBe(422);
    expect((await relatorio(admin, { dataInicial: '2025-11-01', dataFinal: '2026-11-17' })).status).toBe(422);
    expect((await relatorio(admin, { dataInicial: DIA_CLIENTES })).status).toBe(422);
    expect((await relatorio(admin, { ...dia17(), clienteId: 'nao-e-uuid' })).status).toBe(422);
  });

  it('sem loja escolhida, só as permitidas', async () => {
    const b = await ok(centro, dia17());
    expect(b.total).toBe(5);
    expect(b.itens.every((l: Linha) => l.lojaId === m.lojas.centro)).toBe(true);
    expect({ linhas: b.total, ...b.resumo }).toEqual(ESPERADO_CLIENTES_CENTRO_17_11);
  });
});

describe('a exportação', () => {
  it('o arquivo com os mesmos números da tela, sem documento', async () => {
    const r = await exportar(admin, centro17());
    expect(r.status, r.text).toBe(200);
    const [cabecalho, ...linhas] = linhasCsv(r.text);
    expect(cabecalho).toEqual([
      'Código do cliente',
      'Cliente',
      'Loja',
      'Dia operacional',
      'Data/Hora',
      'Venda',
      'Código do produto',
      'Produto',
      'Combo',
      'Unidade',
      'Quantidade',
      'Valor',
      'Tipo',
      'Troca',
    ]);
    const col = (nome: string) => cabecalho!.indexOf(nome);
    expect(linhas).toHaveLength(5);
    expect(linhas.map((l) => l[col('Cliente')])).toEqual([
      'Ana Cliente Rel',
      'Ana Cliente Rel',
      'Cliente Teste',
      'Cliente Teste',
      'Cliente Teste',
    ]);
    expect(linhas.map((l) => reaisCsv(l[col('Valor')]))).toEqual([5, 10, 5, 8, 10]);
    expect(linhas.map((l) => reaisCsv(l[col('Quantidade')]))).toEqual([1, 1, 1, 2, 1]);
    expect(linhas.map((l) => l[col('Combo')])).toEqual(['', '', '', 'COMBO CHURRASCO', 'COMBO CHURRASCO']);
    expect(linhas.map((l) => l[col('Venda')])).toEqual([
      x.vendas.madrugada.numeroExibicao,
      x.vendas.gelo.numeroExibicao,
      x.vendas.mesclado.numeroExibicao,
      x.vendas.combo.numeroExibicao,
      x.vendas.combo.numeroExibicao,
    ]);
    // A hora na da loja (Brasília): a da madrugada às 02:30 de 18/11, no dia 17/11.
    expect(linhas[0]![col('Data/Hora')]).toBe('18/11/2026 02:30');
    expect(linhas.map((l) => l[col('Dia operacional')])).toEqual(Array(5).fill(DIA_CLIENTES));
    expect(linhas.every((l) => l[col('Loja')] === '1 - Loja Centro')).toBe(true);
    expect(linhas.map((l) => Number(l[col('Código do cliente')]))).toEqual([
      x.ana.codigo,
      x.ana.codigo,
      m.cliente.codigo,
      m.cliente.codigo,
      m.cliente.codigo,
    ]);
    expect(r.text).not.toMatch(/cpf|cnpj/i);
    expect(r.text).not.toContain('12345678909');
    expect(r.text).not.toContain('52998224725');
  });

  it('só as lojas permitidas; a de fora = 403; sem relatorios.exportar ou sem o relatório = 403; inexistente = 422', async () => {
    const r = await exportar(centro, dia17());
    expect(r.status, r.text).toBe(200);
    const [, ...linhas] = linhasCsv(r.text);
    expect(linhas).toHaveLength(5);
    expect(linhas.every((l) => l[2] === '1 - Loja Centro')).toBe(true);
    expect((await exportar(centro, { ...dia17(), lojaIds: m.lojas.bairro })).status).toBe(403);
    expect((await exportar(semExportar, centro17())).status).toBe(403);
    expect((await exportar(semRelatorio, centro17())).status).toBe(403);
    expect((await exportar(admin, { ...dia17(), lojaIds: INEXISTENTE })).status).toBe(422);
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
    await ok(admin, centro17());
    await ok(centro, dia17());
    const arquivo = await exportar(admin, centro17());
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
        where acao = 'exportar' and localizacao = 'Relatórios › Produtos x Clientes' and xmin::text::bigint >= $1`,
      [marca],
    )) as [{ n: number }];
    expect(n).toBe(1);
  });
});
