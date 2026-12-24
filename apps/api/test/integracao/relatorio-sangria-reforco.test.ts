/**
 * Sangria/Reforço (ERP 16.8; MD 3.12.2; REL-B5; README da API › decisão 247) sobre a massa comum
 * (`massa-relatorios-vendas.ts`) e os dados extras dos movimentos de 15/11 (`carregarExtrasMovimentos`, pelo push real dos
 * eventos `caixa.*` e do cancelamento da venda): na Loja Centro, a abertura de 150,00, o reforço de 20,00, as sangrias
 * de 100,00 e 50,00, a de 30,00 cancelada, a do fechamento de 200,00 às 02:30 de 16/11 (dia operacional 15/11) e um
 * estorno de venda (fora). Os quadros (Sangrias 3 / 350,00, Reforços 2 / 170,00, Cancelados 1 / 30,00) em decimal exato,
 * iguais com qualquer situação; as linhas; os totais conferidos com as `GET /movimentos-caixa/sangrias|reforcos`; os
 * filtros (tipo, subtipo, situação, caixa, operador); o escopo das lojas (401, 403, 422, a de treino fora); a exportação
 * com os mesmos números; e o "só leitura".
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
  carregarExtrasMovimentos,
  carregarMassaVendas,
  DIA_MASSA,
  DIA_MOVIMENTOS,
  ESPERADO_MOVIMENTOS_CENTRO_15_11,
  type ExtrasMovimentos,
  type MassaVendas,
} from './massa-relatorios-vendas.js';

let amb: Ambiente;
let emp: EmpresaTeste;
let m: MassaVendas;
let x: ExtrasMovimentos;
let admin: string;
/** O relatório e a exportação; só a Loja Centro. */
let centro: string;
/** `movimentos_caixa.ver` e a exportação, sem o relatório. */
let semRelatorio: string;
/** O relatório, sem `relatorios.exportar`; só a Loja Centro. */
let semExportar: string;

const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });
const INEXISTENTE = '0190a000-0000-7000-8000-00000000dead';

const relatorio = (token: string, query: Record<string, string>) =>
  amb.http().get('/api/relatorios/sangria-reforco').query(query).set(bearer(token));

async function ok(token: string, query: Record<string, string>) {
  const r = await relatorio(token, query);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body;
}

const exportar = (token: string, query: Record<string, string>) =>
  amb
    .http()
    .get('/api/relatorios/sangria-reforco/exportar')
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

/** O dia 15/11 (os dados extras dos movimentos), sem loja: todas as permitidas. */
const dia15 = () => ({ dataInicial: DIA_MOVIMENTOS, dataFinal: DIA_MOVIMENTOS });
/** O dia 15/11 da Loja Centro. */
const centro15 = () => ({ ...dia15(), lojaIds: m.lojas.centro });
const ids = (body: { itens: Array<{ id: string }> }) => body.itens.map((l) => l.id);

beforeAll(async () => {
  amb = await criarAmbiente();
  emp = await amb.criarEmpresa();
  admin = await amb.entrar(emp.codigo, 'admin', emp.senha);
  m = await carregarMassaVendas(amb, emp, admin);
  x = await carregarExtrasMovimentos(emp, m);
  await perfil('teste_sr_centro', ['relatorios.sangria_reforco', 'relatorios.exportar']);
  await perfil('teste_sr_sem_relatorio', ['movimentos_caixa.ver', 'relatorios.exportar']);
  await perfil('teste_sr_sem_exportar', ['relatorios.sangria_reforco']);
  await criarUsuario(emp.nomeBanco, {
    login: 'srcentro',
    perfil: 'teste_sr_centro',
    lojas: [m.lojas.centro],
  });
  await criarUsuario(emp.nomeBanco, {
    login: 'srsemrel',
    perfil: 'teste_sr_sem_relatorio',
    lojas: [m.lojas.centro],
  });
  await criarUsuario(emp.nomeBanco, {
    login: 'srsemexp',
    perfil: 'teste_sr_sem_exportar',
    lojas: [m.lojas.centro],
  });
  centro = await amb.entrar(emp.codigo, 'srcentro', SENHA_TESTE);
  semRelatorio = await amb.entrar(emp.codigo, 'srsemrel', SENHA_TESTE);
  semExportar = await amb.entrar(emp.codigo, 'srsemexp', SENHA_TESTE);
}, 300_000);

afterAll(async () => {
  await amb?.fechar();
});

describe('os movimentos e os quadros', () => {
  it('Loja Centro em 15/11: os quadros conferidos à mão, em decimal exato (texto); o estorno de venda fora', async () => {
    const b = await ok(admin, centro15());
    expect(b.resumo).toEqual(ESPERADO_MOVIMENTOS_CENTRO_15_11);
    // A abertura, o reforço, as três sangrias avulsas (a cancelada junto) e a do fechamento, pela hora.
    expect(b.total).toBe(6);
    const v = x.movimentos;
    expect(ids(b)).toEqual([
      v.abertura,
      v.reforco,
      v.sangria100,
      v.sangria50,
      v.sangriaCancelada,
      v.sangriaFechamento,
    ]);
    expect(ids(b)).not.toContain(v.estorno);
  });

  it('as linhas: o grupo e o tipo, quem retira (usuário ou nome), o malote, o cancelamento e o dia da sessão', async () => {
    const [abertura, reforco, sangria100, sangria50, cancelada, fechamento] = (await ok(admin, centro15()))
      .itens;
    const comum = {
      lojaId: m.lojas.centro,
      lojaCodigo: 1,
      lojaNome: 'Loja Centro',
      lojaTreino: false,
      lojaFuso: 'America/Sao_Paulo',
      numeroCaixa: x.pontos.centro.numero,
      diaOperacional: DIA_MOVIMENTOS,
    };
    expect(abertura).toMatchObject({
      ...comum,
      grupo: 'reforco',
      tipo: 'abertura',
      valor: '150.00',
      ocorridoEm: '2026-11-15T11:00:00.000Z',
      quemRetira: null,
      cancelado: false,
      canceladoEm: null,
      motivoCancelamento: null,
    });
    expect(abertura.operadorNome).toBeTruthy();
    expect(reforco).toMatchObject({
      ...comum,
      grupo: 'reforco',
      tipo: 'reforco',
      valor: '20.00',
      quemRetira: 'ENTREGADOR TESTE',
      observacao: 'Troco em moedas',
    });
    // O usuário que retira vale sobre o nome digitado.
    expect(sangria100).toMatchObject({
      ...comum,
      grupo: 'sangria',
      tipo: 'sangria',
      valor: '100.00',
      quemRetira: 'Gerente Movimentos',
      observacao: 'Depósito banco',
      infAdicionais: 'Malote 0001',
    });
    expect(sangria50).toMatchObject({ grupo: 'sangria', valor: '50.00', quemRetira: 'MALOTEIRO TESTE' });
    expect(cancelada).toMatchObject({
      grupo: 'sangria',
      tipo: 'sangria',
      valor: '30.00',
      cancelado: true,
      canceladoEm: '2026-11-15T15:05:00.000Z',
      motivoCancelamento: 'Valor digitado errado',
    });
    // A do fechamento às 02:30 de 16/11 (05:30Z) conta no dia operacional da sessão (15/11).
    expect(fechamento).toMatchObject({
      ...comum,
      grupo: 'sangria',
      tipo: 'sangria_fechamento',
      valor: '200.00',
      ocorridoEm: '2026-11-16T05:30:00.000Z',
      observacao: 'Fechamento',
    });
    expect(fechamento.quemRetira).toBe(abertura.operadorNome);
  });

  it('os totais batem com as GET /movimentos-caixa/sangrias e /reforcos das mesmas lojas e período', async () => {
    const tela = async (grupo: string) => {
      const r = await amb
        .http()
        .get(`/api/movimentos-caixa/${grupo}`)
        .query({ lojaId: m.lojas.centro, dataInicial: DIA_MOVIMENTOS, dataFinal: DIA_MOVIMENTOS })
        .set(bearer(admin));
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      return r.body as { total: number; totais: { quantidade: number; valor: string } };
    };
    const b = await ok(admin, centro15());
    const sangrias = await tela('sangrias');
    const reforcos = await tela('reforcos');
    expect(b.resumo.sangrias).toEqual(sangrias.totais);
    expect(b.resumo.reforcos).toEqual(reforcos.totais);
    // As telas listam também o cancelado: as duas juntas = o relatório.
    expect(sangrias.total + reforcos.total).toBe(b.total);
  });

  it('10/11 (a massa comum): o fundo de troco de cada caixa aberto pela fixture é reforço', async () => {
    const b = await ok(admin, { dataInicial: DIA_MASSA, dataFinal: DIA_MASSA, lojaIds: m.lojas.centro });
    expect(b.resumo).toEqual({
      sangrias: { quantidade: 0, valor: '0.00' },
      reforcos: { quantidade: 1, valor: '150.00' },
      cancelados: { quantidade: 0, valor: '0.00' },
    });
    expect(b.itens[0]).toMatchObject({ tipo: 'abertura', diaOperacional: DIA_MASSA });
  });

  it('um período sem movimentos: os quadros zerados e a lista vazia', async () => {
    const b = await ok(admin, { dataInicial: '2026-11-20', dataFinal: '2026-11-21' });
    expect(b).toMatchObject({
      itens: [],
      total: 0,
      resumo: {
        sangrias: { quantidade: 0, valor: '0.00' },
        reforcos: { quantidade: 0, valor: '0.00' },
        cancelados: { quantidade: 0, valor: '0.00' },
      },
    });
  });
});

describe('os filtros', () => {
  it('a situação muda a lista, não os quadros: "Somente cancelados" lista só a de 30,00', async () => {
    const cancelados = await ok(admin, { ...centro15(), situacao: 'cancelados' });
    expect(ids(cancelados)).toEqual([x.movimentos.sangriaCancelada]);
    expect(cancelados.total).toBe(1);
    expect(cancelados.resumo).toEqual(ESPERADO_MOVIMENTOS_CENTRO_15_11);
    const ativos = await ok(admin, { ...centro15(), situacao: 'ativos' });
    expect(ativos.total).toBe(5);
    expect(ids(ativos)).not.toContain(x.movimentos.sangriaCancelada);
    expect(ativos.resumo).toEqual(ESPERADO_MOVIMENTOS_CENTRO_15_11);
  });

  it('o tipo: Sangria (com a do fechamento) e Reforço (com a abertura), e os quadros do tipo escolhido', async () => {
    const v = x.movimentos;
    const sangrias = await ok(admin, { ...centro15(), tipo: 'sangria' });
    expect(ids(sangrias)).toEqual([v.sangria100, v.sangria50, v.sangriaCancelada, v.sangriaFechamento]);
    expect(sangrias.resumo).toEqual({
      sangrias: { quantidade: 3, valor: '350.00' },
      reforcos: { quantidade: 0, valor: '0.00' },
      cancelados: { quantidade: 1, valor: '30.00' },
    });
    const reforcos = await ok(admin, { ...centro15(), tipo: 'reforco' });
    expect(ids(reforcos)).toEqual([v.abertura, v.reforco]);
    expect(reforcos.resumo).toEqual({
      sangrias: { quantidade: 0, valor: '0.00' },
      reforcos: { quantidade: 2, valor: '170.00' },
      cancelados: { quantidade: 0, valor: '0.00' },
    });
  });

  it('o subtipo: só a abertura, só a sangria do fechamento; fora do tipo escolhido = 422', async () => {
    expect(ids(await ok(admin, { ...centro15(), subtipo: 'abertura' }))).toEqual([x.movimentos.abertura]);
    expect(ids(await ok(admin, { ...centro15(), tipo: 'sangria', subtipo: 'sangria_fechamento' }))).toEqual([
      x.movimentos.sangriaFechamento,
    ]);
    expect((await relatorio(admin, { ...centro15(), tipo: 'sangria', subtipo: 'abertura' })).status).toBe(
      422,
    );
    expect((await relatorio(admin, { ...centro15(), subtipo: 'estorno_venda' })).status).toBe(422);
  });

  it('todas as lojas permitidas: a Loja Bairro junto; a de treino fora por padrão, com o filtro', async () => {
    const todas = await ok(admin, dia15());
    expect(todas.resumo).toEqual({
      sangrias: { quantidade: 4, valor: '390.00' },
      reforcos: { quantidade: 2, valor: '170.00' },
      cancelados: { quantidade: 1, valor: '30.00' },
    });
    expect(ids(todas)).toContain(x.movimentos.sangriaBairro);
    expect(ids(todas)).not.toContain(x.movimentos.reforcoTreino);
    const incluir = await ok(admin, { ...dia15(), treino: 'incluir' });
    expect(incluir.resumo.reforcos).toEqual({ quantidade: 3, valor: '185.00' });
    const somente = await ok(admin, { ...dia15(), treino: 'somente' });
    expect(ids(somente)).toEqual([x.movimentos.reforcoTreino]);
    expect(somente.itens[0].lojaTreino).toBe(true);
    // Escolhida pelo nome, a loja de treino vale.
    expect(ids(await ok(admin, { ...dia15(), lojaIds: m.lojas.treino }))).toEqual([
      x.movimentos.reforcoTreino,
    ]);
  });

  it('o caixa (só com uma loja) e o operador', async () => {
    const caixa = await ok(admin, { ...centro15(), numeroCaixa: String(x.pontos.centro.numero) });
    expect(caixa.total).toBe(6);
    const outro = await ok(admin, { ...centro15(), numeroCaixa: String(m.pontos.centro.numero) });
    expect(outro.total).toBe(0);
    expect((await relatorio(admin, { ...dia15(), numeroCaixa: '1' })).status).toBe(422);
    expect((await ok(admin, { ...centro15(), operadorId: m.operador })).total).toBe(6);
    expect((await ok(admin, { ...centro15(), operadorId: x.gerente })).total).toBe(0);
  });

  it('a página', async () => {
    const p1 = await ok(admin, { ...centro15(), tamanho: '20', pagina: '1' });
    expect(p1.itens).toHaveLength(6);
    const p2 = await ok(admin, { ...centro15(), tamanho: '20', pagina: '2' });
    expect(p2).toMatchObject({ itens: [], total: 6, pagina: 2, tamanho: 20 });
  });
});

describe('o acesso', () => {
  it('401 sem sessão; 403 sem o relatório e com a loja fora; 422 com a inexistente e o período maior que 366 dias', async () => {
    expect((await amb.http().get('/api/relatorios/sangria-reforco').query(centro15())).status).toBe(401);
    expect((await relatorio(semRelatorio, centro15())).status).toBe(403);
    expect((await relatorio(centro, { ...dia15(), lojaIds: m.lojas.bairro })).status).toBe(403);
    expect((await relatorio(admin, { ...dia15(), lojaIds: INEXISTENTE })).status).toBe(422);
    expect((await relatorio(admin, { dataInicial: '2025-11-01', dataFinal: '2026-11-15' })).status).toBe(422);
    expect((await relatorio(admin, { dataInicial: DIA_MOVIMENTOS })).status).toBe(422);
  });

  it('sem loja escolhida, só as permitidas', async () => {
    const b = await ok(centro, dia15());
    expect(b.total).toBe(6);
    expect(b.itens.every((l: { lojaId: string }) => l.lojaId === m.lojas.centro)).toBe(true);
    expect(b.resumo).toEqual(ESPERADO_MOVIMENTOS_CENTRO_15_11);
  });
});

describe('a exportação', () => {
  it('o arquivo com os mesmos números da tela', async () => {
    const r = await exportar(admin, centro15());
    expect(r.status, r.text).toBe(200);
    const [cabecalho, ...linhas] = linhasCsv(r.text);
    expect(cabecalho).toEqual([
      'Sangria/Reforço',
      'Tipo',
      'Operador',
      'Quem retira/entregou',
      'Loja',
      'Observação',
      'Inf. adicionais',
      'Caixa',
      'Dia operacional',
      'Data/Hora',
      'Cancelado',
      'Data do cancelamento',
      'Motivo do cancelamento',
      'Valor',
    ]);
    const col = (nome: string) => cabecalho!.indexOf(nome);
    expect(linhas).toHaveLength(6);
    expect(linhas.map((l) => l[col('Sangria/Reforço')])).toEqual([
      'Reforço',
      'Reforço',
      'Sangria',
      'Sangria',
      'Sangria',
      'Sangria',
    ]);
    expect(linhas.map((l) => l[col('Tipo')])).toEqual([
      'Abertura',
      'Reforço',
      'Sangria',
      'Sangria',
      'Sangria',
      'Sangria de fechamento',
    ]);
    expect(linhas.map((l) => reaisCsv(l[col('Valor')]))).toEqual([150, 20, 100, 50, 30, 200]);
    expect(linhas.map((l) => l[col('Cancelado')])).toEqual(['Não', 'Não', 'Não', 'Não', 'Sim', 'Não']);
    expect(linhas[2]![col('Inf. adicionais')]).toBe('Malote 0001');
    expect(linhas[2]![col('Quem retira/entregou')]).toBe('Gerente Movimentos');
    // As horas na hora da loja (Brasília): 15:05Z = 12:05; a sangria do fechamento às 02:30 de 16/11, no dia 15/11.
    expect(linhas[4]![col('Data do cancelamento')]).toBe('15/11/2026 12:05');
    expect(linhas[4]![col('Motivo do cancelamento')]).toBe('Valor digitado errado');
    expect(linhas[5]![col('Data/Hora')]).toBe('16/11/2026 02:30');
    expect(linhas.map((l) => l[col('Dia operacional')])).toEqual(Array(6).fill(DIA_MOVIMENTOS));
    expect(linhas.every((l) => l[col('Loja')] === '1 - Loja Centro')).toBe(true);
    // "Somente cancelados": só a linha cancelada.
    const cancelados = await exportar(admin, { ...centro15(), situacao: 'cancelados' });
    expect(linhasCsv(cancelados.text)).toHaveLength(2);
  });

  it('só as lojas permitidas; a de fora = 403; sem relatorios.exportar ou sem o relatório = 403; inexistente = 422', async () => {
    const r = await exportar(centro, dia15());
    expect(r.status, r.text).toBe(200);
    const [, ...linhas] = linhasCsv(r.text);
    expect(linhas).toHaveLength(6);
    expect(linhas.every((l) => l[4] === '1 - Loja Centro')).toBe(true);
    expect((await exportar(centro, { ...dia15(), lojaIds: m.lojas.bairro })).status).toBe(403);
    expect((await exportar(semExportar, centro15())).status).toBe(403);
    expect((await exportar(semRelatorio, centro15())).status).toBe(403);
    expect((await exportar(admin, { ...dia15(), lojaIds: INEXISTENTE })).status).toBe(422);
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
    await ok(admin, centro15());
    await ok(centro, dia15());
    const arquivo = await exportar(admin, centro15());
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
        where acao = 'exportar' and localizacao = 'Relatórios › Sangria/Reforço' and xmin::text::bigint >= $1`,
      [marca],
    )) as [{ n: number }];
    expect(n).toBe(1);
  });
});
