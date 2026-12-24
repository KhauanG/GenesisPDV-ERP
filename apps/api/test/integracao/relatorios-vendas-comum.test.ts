/**
 * Base dos relatórios de venda (REL-B1; README da API › decisão 243): as peças de `src/relatorios/comum-vendas.ts`
 * sobre a massa comum (`massa-relatorios-vendas.ts`, semeada pelo push real) — o escopo das lojas (uma, várias,
 * nenhuma, fora das permitidas e a de treino), a loja inexistente (422), a excluída (vale em "todas" e escolhida) e o
 * id em maiúsculas, a hora de corte (a da loja com uma loja, a da empresa com nenhuma ou várias, diferente do padrão), a venda que conta e o período pelo dia operacional (a V5 das 02:30 de 11/11 em 10/11, a V4
 * cancelada fora), os números da massa conferidos com a `GET /vendas?situacao=finalizada`, e o corte do lucro na
 * exportação (`semColunasLucro`) por um provedor de teste: as colunas de lucro saem sem `vendas.ver_lucro` e ficam sem
 * `produtos.ver_custo`; os provedores da Fase 2 continuam cortando o custo de cadastro por `produtos.ver_custo`.
 */
import {
  filtrosVendasComunsSchema,
  lucroPct,
  markupLucroPct,
  ticketMedio,
  type FiltrosVendasComuns,
} from '@genesis/shared';
import { sql, type SQL } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { PgDialect } from 'drizzle-orm/pg-core';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { SessaoErp } from '../../src/auth/auth.service.js';
import {
  condicoesLojas,
  garantirCaixaComUmaLoja,
  garantirLojasExistem,
  horaDeCorte,
  ITEM_CONTA,
  ordemDaHora,
  PAGAMENTO_CONTA,
  periodoVendas,
  semColunasLucro,
  VENDA_CONTA,
  type ColunaVenda,
} from '../../src/relatorios/comum-vendas.js';
import type { ProvedorRelatorio } from '../../src/tarefas/exportar-relatorio.js';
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
  carregarMassaVendas,
  DIA_MASSA,
  ESPERADO_CENTRO_10_11,
  type MassaVendas,
} from './massa-relatorios-vendas.js';

const CHAVE_TESTE = 'vendas-teste';

let amb: Ambiente;
let emp: EmpresaTeste;
let c: pg.Client;
let db: DbEmpresa;
let m: MassaVendas;
let admin: string;
/** Relatório e exportação, sem `vendas.ver_lucro`, só a Loja Centro. */
let semLucroCentro: string;
/** Relatório, exportação e `vendas.ver_lucro`, sem `produtos.ver_custo` (com o Produtos geral), todas as lojas. */
let semCustoCadastro: string;
/** Só o relatório, sem `relatorios.exportar`. */
let semExportar: string;

interface LinhaTeste {
  numero_exibicao: string;
  loja: string;
  total: string;
  custo: string | null;
  lucro: string | null;
  [k: string]: unknown;
}

/** Provedor de teste de um relatório de venda, montado só com as peças comuns (o molde dos REL-B2..B10). */
function provedorVendasTeste(): ProvedorRelatorio<FiltrosVendasComuns, LinhaTeste> {
  return {
    chave: CHAVE_TESTE,
    nomeArquivo: 'Relatorio_Vendas_Teste',
    permissao: 'relatorios.vendas_geral',
    entidade: 'vendas',
    localizacao: 'Relatórios › Vendas (teste)',
    filtros: filtrosVendasComunsSchema,
    preparar: async (dbx, sessao, f) => {
      condicoesLojas(sessao, f);
      garantirCaixaComUmaLoja(f);
      await garantirLojasExistem(dbx, f.lojaIds);
      return f;
    },
    colunas: (sessao) => {
      const colunas: ColunaVenda<LinhaTeste>[] = [
        { rotulo: 'Venda', valor: (r) => r.numero_exibicao },
        { rotulo: 'Loja', valor: (r) => r.loja },
        { rotulo: 'Total', valor: (r) => Number(r.total) },
        { rotulo: 'Custo', valor: (r) => (r.custo === null ? null : Number(r.custo)), lucro: true },
        { rotulo: 'Lucro', valor: (r) => (r.lucro === null ? null : Number(r.lucro)), lucro: true },
      ];
      return semColunasLucro(colunas, sessao);
    },
    consulta: (sessao, f) => sql`
      select v.numero_exibicao, l.nome as loja, v.total::text as total, v.custo_total::text as custo,
             (v.total - v.custo_total)::text as lucro
        from vendas v
        join lojas l on l.id = v.loja_id
       where ${sql.join(
         [
           VENDA_CONTA,
           ...periodoVendas(f),
           ...condicoesLojas(sessao, f),
           ...(f.numeroCaixa !== undefined ? [sql`v.numero_caixa = ${f.numeroCaixa}`] : []),
         ],
         sql` and `,
       )}
       order by v.dia_operacional, v.finalizada_em, v.id`,
  };
}

/** Executa o SQL montado pelas peças comuns na conexão direta do teste. */
async function executar<T>(consulta: SQL): Promise<T[]> {
  const q = new PgDialect().sqlToQuery(consulta);
  return (await c.query(q.sql, q.params as unknown[])).rows as T[];
}

const sessao = (lojas: string[] | null, permissoes: string[] = []) =>
  ({ lojas, permissoes: new Set(permissoes) }) as unknown as SessaoErp;

/** Os nomes das lojas que passam pelo `condicoesLojas`. */
async function lojasVisiveis(s: SessaoErp, f: Partial<FiltrosVendasComuns> = {}): Promise<string[]> {
  const cond = condicoesLojas(s, { treino: 'excluir', ...f });
  const rows = await executar<{ nome: string }>(
    sql`select l.nome from lojas l where ${cond.length ? sql.join(cond, sql` and `) : sql`true`} order by l.codigo`,
  );
  return rows.map((r) => r.nome);
}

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

const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });
const exportar = (token: string, query: Record<string, string>) =>
  amb
    .http()
    .get(`/api/relatorios/${CHAVE_TESTE}/exportar`)
    .query({ formato: 'csv', ...query })
    .set(bearer(token));
const linhasCsv = (texto: string) =>
  texto
    .replace(/^\uFEFF/, '')
    .trim()
    .split(/\r?\n/)
    .map((l) => l.split(';'));

beforeAll(async () => {
  amb = await criarAmbiente();
  amb.servicos.exportacoes.registrar(provedorVendasTeste());
  emp = await amb.criarEmpresa();
  admin = await amb.entrar(emp.codigo, 'admin', emp.senha);
  m = await carregarMassaVendas(amb, emp, admin);
  c = await conectar(emp.nomeBanco);
  db = drizzle(c) as unknown as DbEmpresa;
  await perfil('teste_sem_lucro', ['relatorios.vendas_geral', 'relatorios.exportar', 'vendas.ver']);
  await perfil('teste_sem_custo', [
    'relatorios.vendas_geral',
    'relatorios.produtos_geral',
    'relatorios.exportar',
    'vendas.ver',
    'vendas.ver_lucro',
  ]);
  await perfil('teste_sem_exportar', ['relatorios.vendas_geral', 'vendas.ver_lucro']);
  await criarUsuario(emp.nomeBanco, {
    login: 'semlucro',
    perfil: 'teste_sem_lucro',
    lojas: [m.lojas.centro],
  });
  await criarUsuario(emp.nomeBanco, {
    login: 'semcusto',
    perfil: 'teste_sem_custo',
    lojas: [m.lojas.centro, m.lojas.bairro, m.lojas.treino],
  });
  await criarUsuario(emp.nomeBanco, {
    login: 'semexportar',
    perfil: 'teste_sem_exportar',
    lojas: [m.lojas.centro],
  });
  semLucroCentro = await amb.entrar(emp.codigo, 'semlucro', SENHA_TESTE);
  semCustoCadastro = await amb.entrar(emp.codigo, 'semcusto', SENHA_TESTE);
  semExportar = await amb.entrar(emp.codigo, 'semexportar', SENHA_TESTE);
}, 240_000);

afterAll(async () => {
  await c?.end();
  await amb?.fechar();
});

describe('escopo das lojas (condicoesLojas)', () => {
  it('nenhuma escolhida: as permitidas, sem a de treino por padrão; incluir e somente', async () => {
    expect(await lojasVisiveis(sessao(null))).toEqual(['Loja Centro', 'Loja Bairro']);
    expect(await lojasVisiveis(sessao(null), { treino: 'incluir' })).toEqual([
      'Loja Centro',
      'Loja Bairro',
      'Loja Treino',
    ]);
    expect(await lojasVisiveis(sessao(null), { treino: 'somente' })).toEqual(['Loja Treino']);
    expect(await lojasVisiveis(sessao([m.lojas.centro]))).toEqual(['Loja Centro']);
    expect(await lojasVisiveis(sessao([m.lojas.centro, m.lojas.treino]), { treino: 'incluir' })).toEqual([
      'Loja Centro',
      'Loja Treino',
    ]);
    // Sem nenhuma loja permitida, nada.
    expect(await lojasVisiveis(sessao([]))).toEqual([]);
  });

  it('uma e várias escolhidas; a de treino escolhida vale mesmo com o padrão "excluir"', async () => {
    expect(await lojasVisiveis(sessao(null), { lojaIds: [m.lojas.bairro] })).toEqual(['Loja Bairro']);
    expect(await lojasVisiveis(sessao(null), { lojaIds: [m.lojas.bairro, m.lojas.centro] })).toEqual([
      'Loja Centro',
      'Loja Bairro',
    ]);
    expect(await lojasVisiveis(sessao(null), { lojaIds: [m.lojas.treino] })).toEqual(['Loja Treino']);
    expect(
      await lojasVisiveis(sessao([m.lojas.centro, m.lojas.bairro]), { lojaIds: [m.lojas.centro] }),
    ).toEqual(['Loja Centro']);
  });

  it('alguma loja fora das permitidas = 403 antes de ler, mesmo junto com uma permitida', () => {
    for (const lojaIds of [[m.lojas.bairro], [m.lojas.centro, m.lojas.bairro]]) {
      try {
        condicoesLojas(sessao([m.lojas.centro]), { lojaIds, treino: 'excluir' });
        expect.unreachable('devia recusar');
      } catch (e) {
        expect((e as { codigo: string }).codigo).toBe('SEM_PERMISSAO');
      }
    }
  });

  it('garantirLojasExistem: a inexistente = 422 no campo lojaIds; o id em maiúsculas é a mesma loja', async () => {
    await expect(garantirLojasExistem(db, undefined)).resolves.toBeUndefined();
    await expect(garantirLojasExistem(db, [m.lojas.centro, m.lojas.treino])).resolves.toBeUndefined();
    await expect(garantirLojasExistem(db, [m.lojas.centro.toUpperCase()])).resolves.toBeUndefined();
    const inexistente = '0190a000-0000-7000-8000-00000000dead';
    await expect(garantirLojasExistem(db, [m.lojas.centro, inexistente])).rejects.toMatchObject({
      codigo: 'VALIDACAO',
      extras: { campos: { lojaIds: [`Loja não encontrada (${inexistente})`] } },
    });
    // A defensiva do 403 também compara na forma do banco: a loja permitida em maiúsculas não é "de fora".
    expect(() =>
      condicoesLojas(sessao([m.lojas.centro]), {
        lojaIds: [m.lojas.centro.toUpperCase()],
        treino: 'excluir',
      }),
    ).not.toThrow();
  });

  it('a loja excluída (exclusão lógica) vale dos dois lados: conta em "todas" e pode ser escolhida', async () => {
    // A Loja Bairro excluída só neste teste (o `DELETE /lojas/:id` só faz a exclusão lógica; as vendas ficam).
    await consultar(emp.nomeBanco, 'update lojas set excluido_em = now() where id = $1', [m.lojas.bairro]);
    try {
      await expect(garantirLojasExistem(db, [m.lojas.bairro])).resolves.toBeUndefined();
      expect(await lojasVisiveis(sessao(null))).toEqual(['Loja Centro', 'Loja Bairro']);
      expect(await lojasVisiveis(sessao(null), { lojaIds: [m.lojas.bairro] })).toEqual(['Loja Bairro']);
      // Pela rota: o total de "todas" tem a venda da Bairro, e escolher só ela mostra a mesma venda.
      const periodo = { dataInicial: DIA_MASSA, dataFinal: DIA_MASSA };
      const todas = await exportar(admin, periodo);
      expect(todas.status, todas.text).toBe(200);
      expect(linhasCsv(todas.text).filter((l) => l[1] === 'Loja Bairro')).toEqual([
        [m.vendaBairro.numeroExibicao, 'Loja Bairro', '5', '3', '2'],
      ]);
      const soBairro = await exportar(admin, { ...periodo, lojaIds: m.lojas.bairro });
      expect(soBairro.status, soBairro.text).toBe(200);
      expect(linhasCsv(soBairro.text)).toEqual([
        ['Venda', 'Loja', 'Total', 'Custo', 'Lucro'],
        [m.vendaBairro.numeroExibicao, 'Loja Bairro', '5', '3', '2'],
      ]);
    } finally {
      await consultar(emp.nomeBanco, 'update lojas set excluido_em = null where id = $1', [m.lojas.bairro]);
    }
  });

  it('garantirCaixaComUmaLoja: o caixa sem exatamente uma loja = 422', () => {
    expect(() => garantirCaixaComUmaLoja({ lojaIds: [m.lojas.centro], numeroCaixa: 1 })).not.toThrow();
    expect(() => garantirCaixaComUmaLoja({ lojaIds: undefined })).not.toThrow();
    for (const lojaIds of [undefined, [m.lojas.centro, m.lojas.bairro]])
      expect(() => garantirCaixaComUmaLoja({ lojaIds, numeroCaixa: 1 })).toThrow(
        expect.objectContaining({
          codigo: 'VALIDACAO',
          extras: { campos: { numeroCaixa: ['Escolha uma loja só para filtrar pelo caixa'] } },
        }),
      );
  });
});

describe('hora de corte e ordem das horas', () => {
  it('com uma loja, o corte dela (ou o da empresa, sem o dela); com nenhuma ou várias, o da empresa', async () => {
    expect(await horaDeCorte(db, undefined)).toBe('05:00');
    // O corte da empresa diferente do padrão (05:00), para o teste distinguir "leu a empresa" de "devolveu o padrão".
    await consultar(
      emp.nomeBanco,
      `insert into configuracoes (escopo, loja_id, chave, valor)
       values ('empresa', null, 'geral.dia_operacional_hora_corte', '"04:00"')`,
    );
    await consultar(
      emp.nomeBanco,
      `insert into configuracoes (escopo, loja_id, chave, valor)
       values ('loja', $1, 'geral.dia_operacional_hora_corte', '"06:00"')`,
      [m.lojas.bairro],
    );
    try {
      expect(await horaDeCorte(db, [m.lojas.bairro])).toBe('06:00');
      // A Centro não tem corte próprio: herda o da empresa.
      expect(await horaDeCorte(db, [m.lojas.centro])).toBe('04:00');
      expect(await horaDeCorte(db, [m.lojas.bairro, m.lojas.centro])).toBe('04:00');
      expect(await horaDeCorte(db, [])).toBe('04:00');
      expect(await horaDeCorte(db, undefined)).toBe('04:00');
    } finally {
      await consultar(
        emp.nomeBanco,
        "delete from configuracoes where escopo in ('loja', 'empresa') and chave = 'geral.dia_operacional_hora_corte'",
      );
    }
  });

  it('ordemDaHora: o corte 06:00 põe 06h primeiro e 05h por último', async () => {
    const rows = await executar<{ h: number }>(
      sql`select h from generate_series(0, 23) h order by ${ordemDaHora(sql`h`, '06:00')}`,
    );
    expect(rows.map((r) => Number(r.h))).toEqual([...Array(24).keys()].map((n) => (n + 6) % 24));
    expect(() => ordemDaHora(sql`1`, '25:00')).toThrow();
  });
});

describe('a massa comum e a venda que conta', () => {
  /** Os cards do período pela consulta base (`VENDA_CONTA`, período, lojas). */
  async function cards(f: Partial<FiltrosVendasComuns>, s = sessao(null)) {
    const filtros = filtrosVendasComunsSchema.parse({ dataInicial: DIA_MASSA, dataFinal: DIA_MASSA, ...f });
    const [r] = await executar<Record<string, string>>(sql`
      select count(*)::int as quantidade, sum(v.subtotal_bruto)::text as subtotal,
             sum(v.desconto_itens + v.desconto_total)::text as descontos, sum(v.acrescimo_total)::text as acrescimos,
             sum(v.total)::text as total, sum(v.custo_total)::text as custo,
             sum(v.total - v.custo_total)::text as lucro,
             round(sum(v.total - v.custo_total) / nullif(sum(v.total), 0) * 100, 2)::text as lucro_pct,
             round(sum(v.total - v.custo_total) / nullif(sum(v.custo_total), 0) * 100, 2)::text as markup_pct,
             round(sum(v.total) / nullif(count(*), 0), 2)::text as ticket
        from vendas v join lojas l on l.id = v.loja_id
       where ${sql.join([VENDA_CONTA, ...periodoVendas(filtros), ...condicoesLojas(s, filtros)], sql` and `)}`);
    return r!;
  }

  it('Loja Centro em 10/11: V1, V2, V3 e V5 (a das 02:30 de 11/11), sem a V4 cancelada', async () => {
    const r = await cards({ lojaIds: [m.lojas.centro] });
    const e = ESPERADO_CENTRO_10_11;
    expect(r).toEqual({
      quantidade: e.quantidade,
      subtotal: e.subtotalBruto,
      descontos: e.descontos,
      acrescimos: e.acrescimos,
      total: e.total,
      custo: e.custo,
      lucro: e.lucro,
      lucro_pct: e.lucroPct,
      markup_pct: e.markupPct,
      ticket: e.ticketMedio,
    });
    // As regras puras do shared são a conta de referência do SQL.
    expect(lucroPct(r.lucro, r.total)).toBe(r.lucro_pct);
    expect(markupLucroPct(r.lucro, r.custo)).toBe(r.markup_pct);
    expect(ticketMedio(r.total, r.quantidade)).toBe(r.ticket);
    // A V5 foi finalizada às 02:30 de 11/11 (Brasília) e conta no dia operacional 10/11; em 11/11 não há nada.
    const [v5] = await executar<{ dia: string; hora: string }>(sql`
      select v.dia_operacional::text as dia, to_char(v.finalizada_em at time zone 'America/Sao_Paulo', 'YYYY-MM-DD HH24:MI') as hora
        from vendas v where v.id = ${m.vendas.v5.id}`);
    expect(v5).toEqual({ dia: DIA_MASSA, hora: '2026-11-11 02:30' });
    expect(
      (await cards({ lojaIds: [m.lojas.centro], dataInicial: '2026-11-11', dataFinal: '2026-11-11' }))
        .quantidade,
    ).toBe(0);
    // A V4 está gravada como cancelada (fora de `VENDA_CONTA`).
    const [v4] = await executar<{ status: string; total: string }>(
      sql`select status, total::text as total from vendas where id = ${m.vendas.v4.id}`,
    );
    expect(v4).toEqual({ status: 'cancelada', total: ESPERADO_CENTRO_10_11.totalCanceladas });
  });

  it('o custo gravado é o do push (preco_custo, sem saldo) e o item e o pagamento contam pelas regras comuns', async () => {
    const itens = await executar<{ custo: string; liquido: string }>(sql`
      select sum(i.custo_unitario * i.quantidade)::text as custo, sum(i.valor_liquido)::text as liquido
        from itens_venda i join vendas v on v.id = i.venda_id join lojas l on l.id = v.loja_id
       where ${sql.join([VENDA_CONTA, ITEM_CONTA, sql`l.id = ${m.lojas.centro}`, sql`v.dia_operacional = ${DIA_MASSA}`], sql` and `)}`);
    expect(Number(itens[0]!.custo)).toBe(59);
    expect(itens[0]!.liquido).toBe('86.00');
    const pagamentos = await executar<{ tipo: string; valor: string }>(sql`
      select pv.tipo_forma as tipo, sum(pv.valor)::text as valor
        from pagamentos_venda pv join vendas v on v.id = pv.venda_id join lojas l on l.id = v.loja_id
       where ${sql.join([VENDA_CONTA, PAGAMENTO_CONTA, sql`l.id = ${m.lojas.centro}`], sql` and `)}
       group by pv.tipo_forma order by pv.tipo_forma`);
    expect(pagamentos).toEqual([
      { tipo: 'cartao_debito', valor: '16.00' },
      { tipo: 'dinheiro', valor: '20.00' },
      { tipo: 'pix', valor: '50.00' },
    ]);
    // O pagamento da V4 ficou estornado.
    const [estorno] = await executar<{ status: string }>(
      sql`select status from pagamentos_venda where id = ${m.vendas.v4.pagamentos[0]}`,
    );
    expect(estorno!.status).toBe('estornado');
  });

  it('a Loja Bairro e a de treino ficam fora da Loja Centro; todas = Centro + Bairro, sem a de treino', async () => {
    expect((await cards({ lojaIds: [m.lojas.bairro] })).total).toBe('5.00');
    expect(await cards({})).toMatchObject({ quantidade: 5, total: '91.00' });
    expect(await cards({ treino: 'incluir' })).toMatchObject({ quantidade: 6, total: '101.00' });
    expect(await cards({ lojaIds: [m.lojas.treino] })).toMatchObject({ quantidade: 1, total: '10.00' });
    // O usuário só da Loja Centro, sem loja escolhida, vê só a Centro.
    expect(await cards({}, sessao([m.lojas.centro]))).toMatchObject({ quantidade: 4, total: '86.00' });
  });

  it('confere com a GET /vendas?situacao=finalizada da mesma loja e do mesmo dia', async () => {
    const r = await amb
      .http()
      .get('/api/vendas')
      .query({ situacao: 'finalizada', lojaId: m.lojas.centro, dataInicial: DIA_MASSA, dataFinal: DIA_MASSA })
      .set(bearer(admin));
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.totais).toMatchObject({
      quantidade: ESPERADO_CENTRO_10_11.quantidade,
      totalBruto: ESPERADO_CENTRO_10_11.subtotalBruto,
      descontos: ESPERADO_CENTRO_10_11.descontos,
      totalLiquido: ESPERADO_CENTRO_10_11.total,
    });
    const ids = (r.body.itens as Array<{ id: string; diaOperacional: string }>).map((v) => v.id).sort();
    expect(ids).toEqual([m.vendas.v1.id, m.vendas.v2.id, m.vendas.v3.id, m.vendas.v5.id].sort());
    expect(
      (r.body.itens as Array<{ id: string; diaOperacional: string }>).find((v) => v.id === m.vendas.v5.id)!
        .diaOperacional,
    ).toBe(DIA_MASSA);
  });
});

describe('exportação de um provedor de venda (semColunasLucro)', () => {
  const periodo = { dataInicial: DIA_MASSA, dataFinal: DIA_MASSA };

  it('com vendas.ver_lucro: as colunas de lucro saem, com os números da tela', async () => {
    const r = await exportar(admin, { ...periodo, lojaIds: m.lojas.centro });
    expect(r.status, r.text).toBe(200);
    const [cabecalho, ...linhas] = linhasCsv(r.text);
    expect(cabecalho).toEqual(['Venda', 'Loja', 'Total', 'Custo', 'Lucro']);
    expect(linhas.map((l) => l[0])).toEqual([
      m.vendas.v1.numeroExibicao,
      m.vendas.v2.numeroExibicao,
      m.vendas.v3.numeroExibicao,
      m.vendas.v5.numeroExibicao,
    ]);
    expect(linhas.map((l) => l.slice(2))).toEqual([
      ['10', '6', '4'],
      ['50', '40', '10'],
      ['16', '9', '7'],
      ['10', '4', '6'],
    ]);
  });

  it('sem vendas.ver_lucro: sem as colunas de lucro; só as lojas permitidas; a loja de fora = 403', async () => {
    const r = await exportar(semLucroCentro, periodo);
    expect(r.status, r.text).toBe(200);
    const [cabecalho, ...linhas] = linhasCsv(r.text);
    expect(cabecalho).toEqual(['Venda', 'Loja', 'Total']);
    expect(linhas).toHaveLength(4);
    expect(linhas.every((l) => l[1] === 'Loja Centro')).toBe(true);
    const fora = await exportar(semLucroCentro, { ...periodo, lojaIds: m.lojas.bairro });
    expect(fora.status, fora.text).toBe(403);
  });

  it('sem produtos.ver_custo, mas com vendas.ver_lucro: as colunas de lucro ficam', async () => {
    const r = await exportar(semCustoCadastro, { ...periodo, lojaIds: m.lojas.bairro });
    expect(r.status, r.text).toBe(200);
    expect(linhasCsv(r.text)).toEqual([
      ['Venda', 'Loja', 'Total', 'Custo', 'Lucro'],
      [m.vendaBairro.numeroExibicao, 'Loja Bairro', '5', '3', '2'],
    ]);
  });

  it('os provedores da Fase 2 continuam cortando o custo de cadastro por produtos.ver_custo', async () => {
    const r = await amb
      .http()
      .get('/api/relatorios/produtos-geral/exportar')
      .query({ formato: 'csv' })
      .set(bearer(semCustoCadastro));
    expect(r.status, r.text).toBe(200);
    const [cabecalho] = linhasCsv(r.text);
    expect(cabecalho).toContain('Preço venda');
    expect(cabecalho).not.toContain('Preço custo');
    expect(cabecalho).not.toContain('Lucro R$');
  });

  it('o id da loja em maiúsculas (link colado) é a mesma loja, para o Master e para o usuário restrito', async () => {
    for (const token of [admin, semLucroCentro]) {
      const r = await exportar(token, { ...periodo, lojaIds: m.lojas.centro.toUpperCase() });
      expect(r.status, r.text).toBe(200);
      expect(
        linhasCsv(r.text)
          .slice(1)
          .map((l) => l[0]),
      ).toEqual([
        m.vendas.v1.numeroExibicao,
        m.vendas.v2.numeroExibicao,
        m.vendas.v3.numeroExibicao,
        m.vendas.v5.numeroExibicao,
      ]);
    }
  });

  it('a loja inexistente = 422; o período maior que 366 dias = 422; o caixa com várias lojas = 422', async () => {
    const inexistente = await exportar(admin, {
      ...periodo,
      lojaIds: '0190a000-0000-7000-8000-00000000dead',
    });
    expect(inexistente.status, inexistente.text).toBe(422);
    expect(JSON.stringify(inexistente.body)).toContain('Loja não encontrada');
    const longo = await exportar(admin, { dataInicial: '2025-11-09', dataFinal: DIA_MASSA });
    expect(longo.status, longo.text).toBe(422);
    expect(JSON.stringify(longo.body)).toContain('O período vai até 366 dias');
    const caixa = await exportar(admin, { ...periodo, numeroCaixa: '1' });
    expect(caixa.status, caixa.text).toBe(422);
  });

  it('o caixa com uma loja filtra; sem relatorios.exportar = 403; sem sessão = 401', async () => {
    const r = await exportar(admin, {
      ...periodo,
      lojaIds: m.lojas.centro,
      numeroCaixa: String(m.pontos.centro.numero),
    });
    expect(r.status, r.text).toBe(200);
    expect(linhasCsv(r.text)).toHaveLength(5);
    const outroCaixa = await exportar(admin, { ...periodo, lojaIds: m.lojas.centro, numeroCaixa: '99' });
    expect(outroCaixa.status, outroCaixa.text).toBe(200);
    expect(linhasCsv(outroCaixa.text)).toEqual([['Venda', 'Loja', 'Total', 'Custo', 'Lucro']]);
    expect((await exportar(semExportar, periodo)).status).toBe(403);
    const anonimo = await amb
      .http()
      .get(`/api/relatorios/${CHAVE_TESTE}/exportar`)
      .query({ ...periodo, formato: 'csv' });
    expect(anonimo.status).toBe(401);
  });
});
