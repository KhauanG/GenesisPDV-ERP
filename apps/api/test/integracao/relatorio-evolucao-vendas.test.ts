/**
 * Evolução de vendas (ERP 16.10; REL-B7; README da API › decisão 249) sobre a massa comum (`massa-relatorios-vendas.ts`,
 * 86,00 na Loja Centro em 10/11/2026), os dados extras das formas (62,00 em 16/11/2026, `carregarExtrasFormas`) e os da
 * Evolução (`carregarExtrasEvolucao`: 70,00 em 10/11/2025 e 5,00 em 29/02/2024 na Loja Centro; 40,00 em 31/12/2025 na
 * Loja Bairro). Por dia, novembro, 2025 × 2026, Loja
 * Centro: a linha 10 tem 70,00 × 86,00 e variação 22,86; o Ano 1 zero dá variação nula; por hora, a V5 (02:30) na hora
 * 02, depois da 23, e a ordem começando no corte (05:00 e 06:00); por semana ISO (o 31/12 na ponta de dezembro) e por
 * mês; o 29/02 no ano inteiro de
 * 2024 × 2025; a hora no fuso de cada loja (Manaus); o escopo das lojas (401, 403, 422, a de treino fora); a exportação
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
  carregarExtrasEvolucao,
  carregarExtrasFormas,
  carregarMassaVendas,
  type MassaVendas,
} from './massa-relatorios-vendas.js';

let amb: Ambiente;
let emp: EmpresaTeste;
let m: MassaVendas;
let admin: string;
/** O relatório e a exportação; só a Loja Centro. */
let centro: string;
/** As vendas e a exportação, sem o relatório. */
let semRelatorio: string;
/** O relatório, sem `relatorios.exportar`; só a Loja Centro. */
let semExportar: string;

const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });
const INEXISTENTE = '0190a000-0000-7000-8000-00000000dead';

const relatorio = (token: string, query: Record<string, string>) =>
  amb.http().get('/api/relatorios/evolucao-vendas').query(query).set(bearer(token));

async function ok(token: string, query: Record<string, string>) {
  const r = await relatorio(token, query);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body;
}

const exportar = (token: string, query: Record<string, string>) =>
  amb
    .http()
    .get('/api/relatorios/evolucao-vendas/exportar')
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

interface Linha {
  chave: string;
  rotulo: string;
  diaSemanaAno1: number | null;
  diaSemanaAno2: number | null;
  totalAno1: string | null;
  totalAno2: string | null;
  variacao: string | null;
}

/** Novembro, 2025 × 2026, sem loja: todas as permitidas. */
const novembro = (tipo = 'dia') => ({ ano1: '2025', ano2: '2026', mes: '11', tipo });
/** Novembro, 2025 × 2026, da Loja Centro. */
const centroNov = (tipo = 'dia') => ({ ...novembro(tipo), lojaIds: m.lojas.centro });
const linhaDe = (body: { itens: Linha[] }, chave: string) => body.itens.find((l) => l.chave === chave)!;
type Totais = { totalAno1: string | null; totalAno2: string | null; variacao: string | null };
/**
 * Sem troca na massa destes testes (F3-B50A): o devolvido zero (nulo onde a linha não existe naquele ano) e o líquido
 * igual ao total.
 */
const semTroca = <T extends Totais>(t: T) => ({
  ...t,
  devolvidoAno1: t.totalAno1 === null ? null : '0.00',
  devolvidoAno2: t.totalAno2 === null ? null : '0.00',
  liquidoAno1: t.totalAno1,
  liquidoAno2: t.totalAno2,
});
/** As linhas com venda em algum dos anos: [chave, ano 1, ano 2, variação]. */
const comVenda = (body: { itens: Linha[] }) =>
  body.itens
    .filter(
      (l) =>
        (l.totalAno1 !== null && l.totalAno1 !== '0.00') || (l.totalAno2 !== null && l.totalAno2 !== '0.00'),
    )
    .map((l) => [l.chave, l.totalAno1, l.totalAno2, l.variacao]);

beforeAll(async () => {
  amb = await criarAmbiente();
  emp = await amb.criarEmpresa();
  admin = await amb.entrar(emp.codigo, 'admin', emp.senha);
  m = await carregarMassaVendas(amb, emp, admin);
  await carregarExtrasFormas(emp, m);
  await carregarExtrasEvolucao(emp, m);
  await perfil('teste_ev_centro', ['relatorios.evolucao_vendas', 'relatorios.exportar']);
  await perfil('teste_ev_sem_relatorio', ['vendas.ver', 'relatorios.exportar']);
  await perfil('teste_ev_sem_exportar', ['relatorios.evolucao_vendas']);
  await criarUsuario(emp.nomeBanco, {
    login: 'evcentro',
    perfil: 'teste_ev_centro',
    lojas: [m.lojas.centro],
  });
  await criarUsuario(emp.nomeBanco, {
    login: 'evsemrel',
    perfil: 'teste_ev_sem_relatorio',
    lojas: [m.lojas.centro],
  });
  await criarUsuario(emp.nomeBanco, {
    login: 'evsemexp',
    perfil: 'teste_ev_sem_exportar',
    lojas: [m.lojas.centro],
  });
  centro = await amb.entrar(emp.codigo, 'evcentro', SENHA_TESTE);
  semRelatorio = await amb.entrar(emp.codigo, 'evsemrel', SENHA_TESTE);
  semExportar = await amb.entrar(emp.codigo, 'evsemexp', SENHA_TESTE);
}, 300_000);

afterAll(async () => {
  await amb?.fechar();
});

describe('por dia', () => {
  it('novembro, 2025 × 2026, Loja Centro: a linha 10 com 70,00 × 86,00 e variação 22,86, em decimal exato', async () => {
    const b = await ok(admin, centroNov());
    expect(b.itens).toHaveLength(30);
    expect(linhaDe(b, '10')).toEqual(
      semTroca({
        chave: '10',
        rotulo: '10',
        // 10/11/2025 é segunda; 10/11/2026, terça.
        diaSemanaAno1: 1,
        diaSemanaAno2: 2,
        totalAno1: '70.00',
        totalAno2: '86.00',
        // (86 − 70) ÷ 70 × 100 = 22,857…
        variacao: '22.86',
      }),
    );
    // A V5 das 02:30 de 11/11 conta em 10/11 (o dia operacional); a V4 cancelada fica fora.
    expect(linhaDe(b, '11')).toMatchObject({ totalAno1: '0.00', totalAno2: '0.00', variacao: null });
    // O Ano 1 zero: a variação é nula (não infinita).
    expect(linhaDe(b, '16')).toMatchObject({ totalAno1: '0.00', totalAno2: '62.00', variacao: null });
    expect(comVenda(b)).toEqual([
      ['10', '70.00', '86.00', '22.86'],
      ['16', '0.00', '62.00', null],
    ]);
    // (148 − 70) ÷ 70 × 100 = 111,428…
    expect(b.totais).toEqual(semTroca({ totalAno1: '70.00', totalAno2: '148.00', variacao: '111.43' }));
    expect(b.horaCorte).toBe('05:00');
  });

  it('o total de cada ano é o do Vendas geral no mesmo período', async () => {
    for (const [ano, total] of [
      ['2025', '70.00'],
      ['2026', '148.00'],
    ] as const) {
      const r = await amb
        .http()
        .get('/api/relatorios/vendas-geral')
        .query({ dataInicial: `${ano}-11-01`, dataFinal: `${ano}-11-30`, lojaIds: m.lojas.centro })
        .set(bearer(admin));
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      expect(r.body.resumo.total).toBe(total);
    }
  });

  it('o ano inteiro de 2024 × 2025: os 366 dd/mm, com o 29/02 como linha própria, nula no ano não bissexto', async () => {
    const b = await ok(admin, { ano1: '2024', ano2: '2025', tipo: 'dia', lojaIds: m.lojas.centro });
    expect(b.itens).toHaveLength(366);
    expect(b.itens[59]).toEqual(
      semTroca({
        chave: '02-29',
        rotulo: '29/02',
        // 29/02/2024 é quinta.
        diaSemanaAno1: 4,
        diaSemanaAno2: null,
        totalAno1: '5.00',
        totalAno2: null,
        variacao: null,
      }),
    );
    expect(linhaDe(b, '11-10')).toMatchObject({ rotulo: '10/11', totalAno1: '0.00', totalAno2: '70.00' });
    expect(b.totais).toEqual(semTroca({ totalAno1: '5.00', totalAno2: '70.00', variacao: '1300.00' }));
    // Fevereiro de 2024 × 2025: 29 linhas, a última nula no Ano 2.
    const fev = await ok(admin, { ano1: '2024', ano2: '2025', mes: '2', lojaIds: m.lojas.centro });
    expect(fev.itens).toHaveLength(29);
    expect(fev.itens[28]).toMatchObject({ chave: '29', totalAno1: '5.00', totalAno2: null, variacao: null });
  });
});

describe('por hora, semana e mês', () => {
  it('por hora: a hora local, a partir do corte (05:00); a V5 (02:30) na hora 02, depois da 23', async () => {
    const b = await ok(admin, centroNov('hora'));
    expect(b.itens.map((l: Linha) => l.chave)).toEqual([
      ...['05', '06', '07', '08', '09', '10', '11', '12', '13', '14', '15', '16'],
      ...['17', '18', '19', '20', '21', '22', '23', '00', '01', '02', '03', '04'],
    ]);
    expect(linhaDe(b, '05')).toMatchObject({ rotulo: '05h', diaSemanaAno1: null, diaSemanaAno2: null });
    expect(comVenda(b)).toEqual([
      // 16/11: o fardo às 10:00 e as duas latas às 11:00 e às 11:30.
      ['10', '0.00', '60.00', null],
      ['11', '0.00', '2.00', null],
      // 10/11/2025 às 14:00 (70,00) × a V1 de 2026 (10,00): (10 − 70) ÷ 70 × 100 = −85,714…
      ['14', '70.00', '10.00', '-85.71'],
      ['15', '0.00', '50.00', null],
      ['18', '0.00', '16.00', null],
      ['02', '0.00', '10.00', null],
    ]);
    expect(b.totais).toEqual(semTroca({ totalAno1: '70.00', totalAno2: '148.00', variacao: '111.43' }));
  });

  it('por hora com a Loja Centro de corte 06:00: começa nas 06h; com várias lojas, o corte da empresa', async () => {
    await consultar(
      emp.nomeBanco,
      `insert into configuracoes (escopo, loja_id, chave, valor)
       values ('loja', $1, 'geral.dia_operacional_hora_corte', '"06:00"')`,
      [m.lojas.centro],
    );
    try {
      const b = await ok(admin, centroNov('hora'));
      expect(b.horaCorte).toBe('06:00');
      // A hora de corte em vigor vem em todos os tipos (só por hora ela muda as linhas).
      for (const tipo of ['dia', 'semana', 'mes'])
        expect((await ok(admin, centroNov(tipo))).horaCorte).toBe('06:00');
      expect(b.itens[0].chave).toBe('06');
      expect(b.itens[23].chave).toBe('05');
      const varias = await ok(admin, { ...novembro('hora'), lojaIds: `${m.lojas.centro},${m.lojas.bairro}` });
      expect(varias.horaCorte).toBe('05:00');
      expect(varias.itens[0].chave).toBe('05');
    } finally {
      await consultar(
        emp.nomeBanco,
        "delete from configuracoes where escopo = 'loja' and chave = 'geral.dia_operacional_hora_corte'",
      );
    }
  });

  it('por hora, no fuso de cada loja: a venda da Loja Bairro (17:30 UTC) às 14h em Brasília e às 13h em Manaus', async () => {
    const bairro = { ...novembro('hora'), lojaIds: m.lojas.bairro };
    expect(comVenda(await ok(admin, bairro))).toEqual([['14', '0.00', '5.00', null]]);
    await consultar(emp.nomeBanco, "update lojas set fuso_horario = 'America/Manaus' where id = $1", [
      m.lojas.bairro,
    ]);
    try {
      expect(comVenda(await ok(admin, bairro))).toEqual([['13', '0.00', '5.00', null]]);
    } finally {
      await consultar(emp.nomeBanco, "update lojas set fuso_horario = 'America/Sao_Paulo' where id = $1", [
        m.lojas.bairro,
      ]);
    }
  });

  it('por semana ISO, novembro: as semanas que tocam o mês em cada ano, inteiras; a 49 só em 2026', async () => {
    const b = await ok(admin, centroNov('semana'));
    expect(b.itens.map((l: Linha) => [l.chave, l.totalAno1, l.totalAno2, l.variacao])).toEqual([
      ['44', '0.00', '0.00', null],
      ['45', '0.00', '0.00', null],
      // A semana 46: 10 a 16/11/2025 × 09 a 15/11/2026.
      ['46', '70.00', '86.00', '22.86'],
      // A semana 47 de 2026 (16 a 22/11) tem o 16/11.
      ['47', '0.00', '62.00', null],
      ['48', '0.00', '0.00', null],
      // A semana 49 de 2025 (01 a 07/12) não toca novembro: nula; a de 2026 (30/11 a 06/12) toca.
      ['49', null, '0.00', null],
    ]);
    expect(b.totais).toEqual(semTroca({ totalAno1: '70.00', totalAno2: '148.00', variacao: '111.43' }));
  });

  it('por semana, dezembro de 2025 × 2026: o 31/12/2025 (semana 1 de 2026) na linha 53, contra a 53 de 2026', async () => {
    const dezembro = { ano1: '2025', ano2: '2026', mes: '12', lojaIds: m.lojas.bairro };
    const b = await ok(admin, { ...dezembro, tipo: 'semana' });
    expect(b.itens.map((l: Linha) => [l.chave, l.rotulo, l.totalAno1, l.totalAno2])).toEqual([
      ['49', '49', '0.00', '0.00'],
      ['50', '50', '0.00', '0.00'],
      ['51', '51', '0.00', '0.00'],
      ['52', '52', '0.00', '0.00'],
      // 29/12/2025 a 04/01/2026 × 28/12/2026 a 03/01/2027.
      ['53', '01/53', '40.00', '0.00'],
    ]);
    // Nenhum dia do mês fica fora: o total do Ano 1 é o do mês.
    expect(b.totais.totalAno1).toBe('40.00');
    expect((await ok(admin, { ...dezembro, tipo: 'mes' })).totais.totalAno1).toBe('40.00');
  });

  it('por mês, ano inteiro: novembro soma tudo; os outros meses zerados, com a variação nula', async () => {
    const b = await ok(admin, { ano1: '2025', ano2: '2026', tipo: 'mes', lojaIds: m.lojas.centro });
    expect(b.itens.map((l: Linha) => l.rotulo)).toEqual([
      'jan',
      'fev',
      'mar',
      'abr',
      'mai',
      'jun',
      'jul',
      'ago',
      'set',
      'out',
      'nov',
      'dez',
    ]);
    expect(comVenda(b)).toEqual([['11', '70.00', '148.00', '111.43']]);
    expect(linhaDe(b, '01')).toMatchObject({ totalAno1: '0.00', totalAno2: '0.00', variacao: null });
    expect(b.totais).toEqual(semTroca({ totalAno1: '70.00', totalAno2: '148.00', variacao: '111.43' }));
    // Com o mês: só a linha dele.
    expect((await ok(admin, centroNov('mes'))).itens).toEqual([
      semTroca({
        chave: '11',
        rotulo: 'nov',
        diaSemanaAno1: null,
        diaSemanaAno2: null,
        totalAno1: '70.00',
        totalAno2: '148.00',
        variacao: '111.43',
      }),
    ]);
  });
});

describe('os filtros e o escopo', () => {
  it('todas as lojas permitidas: a Loja Bairro junto; a de treino fora por padrão, com o filtro', async () => {
    expect(linhaDe(await ok(admin, novembro()), '10').totalAno2).toBe('91.00');
    expect(linhaDe(await ok(admin, { ...novembro(), treino: 'incluir' }), '10').totalAno2).toBe('101.00');
    expect(comVenda(await ok(admin, { ...novembro(), treino: 'somente' }))).toEqual([
      ['10', '0.00', '10.00', null],
    ]);
    // Escolhida pelo nome, a loja de treino vale.
    expect(linhaDe(await ok(admin, { ...novembro(), lojaIds: m.lojas.treino }), '10').totalAno2).toBe(
      '10.00',
    );
  });

  it('o caixa (só com uma loja)', async () => {
    const caixa = await ok(admin, { ...centroNov(), numeroCaixa: String(m.pontos.centro.numero) });
    expect(caixa.totais).toEqual(semTroca({ totalAno1: '70.00', totalAno2: '148.00', variacao: '111.43' }));
    const outro = await ok(admin, { ...centroNov(), numeroCaixa: String(m.pontos.bairro.numero) });
    expect(outro.totais).toEqual(semTroca({ totalAno1: '0.00', totalAno2: '0.00', variacao: null }));
    expect(comVenda(outro)).toEqual([]);
    expect((await relatorio(admin, { ...novembro(), numeroCaixa: '1' })).status).toBe(422);
  });

  it('401 sem sessão; 403 sem o relatório e com a loja fora; 422 com a inexistente, o ano fora e o tipo errado', async () => {
    expect((await amb.http().get('/api/relatorios/evolucao-vendas').query(centroNov())).status).toBe(401);
    expect((await relatorio(semRelatorio, centroNov())).status).toBe(403);
    expect((await relatorio(centro, { ...novembro(), lojaIds: m.lojas.bairro })).status).toBe(403);
    expect((await relatorio(admin, { ...novembro(), lojaIds: INEXISTENTE })).status).toBe(422);
    expect((await relatorio(admin, { ...novembro(), ano1: '1999' })).status).toBe(422);
    expect((await relatorio(admin, { ano2: '2026' })).status).toBe(422);
    expect((await relatorio(admin, { ...novembro(), mes: '13' })).status).toBe(422);
    expect((await relatorio(admin, { ...novembro(), tipo: 'ano' })).status).toBe(422);
  });

  it('sem loja escolhida, só as permitidas', async () => {
    const b = await ok(centro, novembro());
    expect(linhaDe(b, '10')).toMatchObject({ totalAno1: '70.00', totalAno2: '86.00', variacao: '22.86' });
    expect(b.totais).toEqual(semTroca({ totalAno1: '70.00', totalAno2: '148.00', variacao: '111.43' }));
  });
});

describe('a exportação', () => {
  it('o arquivo com os mesmos números da tela (por dia, com o dia da semana; por hora, sem)', async () => {
    const r = await exportar(admin, centroNov());
    expect(r.status, r.text).toBe(200);
    const [cabecalho, ...linhas] = linhasCsv(r.text);
    expect(cabecalho).toEqual([
      'Dia',
      'Dia da semana',
      'Total 2025',
      'Total 2026',
      'Variação %',
      'Devolvido 2025',
      'Devolvido 2026',
      'Líquido 2025',
      'Líquido 2026',
    ]);
    expect(linhas).toHaveLength(30);
    expect(linhas[9]!.slice(0, 2)).toEqual(['10', 'seg / ter']);
    // Sem troca: o devolvido zero e o líquido igual ao total (F3-B50A).
    expect(linhas[9]!.slice(2).map(reaisCsv)).toEqual([70, 86, 22.86, 0, 0, 70, 86]);
    expect(linhas[10]!.slice(2, 5).map(reaisCsv)).toEqual([0, 0, null]);
    expect(linhas[15]!.slice(2, 5).map(reaisCsv)).toEqual([0, 62, null]);
    const hora = await exportar(admin, centroNov('hora'));
    expect(hora.status, hora.text).toBe(200);
    const [cabecalhoHora, ...horas] = linhasCsv(hora.text);
    expect(cabecalhoHora!.slice(0, 4)).toEqual(['Hora', 'Total 2025', 'Total 2026', 'Variação %']);
    expect(horas[0]![0]).toBe('05h');
    expect(
      horas
        .find((l) => l[0] === '14h')!
        .slice(1, 4)
        .map(reaisCsv),
    ).toEqual([70, 10, -85.71]);
    // O 29/02 do ano não bissexto: vazio no arquivo (o "—" da tela).
    const bissexto = linhasCsv(
      (await exportar(admin, { ano1: '2024', ano2: '2025', lojaIds: m.lojas.centro })).text,
    );
    expect(bissexto[60]!.slice(0, 2)).toEqual(['29/02', 'qui / —']);
    expect(bissexto[60]!.slice(2).map(reaisCsv)).toEqual([5, null, null, 0, null, 5, null]);
  });

  it('só as lojas permitidas; a de fora = 403; sem relatorios.exportar ou sem o relatório = 403; inexistente = 422', async () => {
    const r = await exportar(centro, novembro());
    expect(r.status, r.text).toBe(200);
    const [, ...linhas] = linhasCsv(r.text);
    // Sem a Loja Bairro: 86,00 (com ela, 91,00).
    expect(linhas[9]!.slice(2, 4).map(reaisCsv)).toEqual([70, 86]);
    expect((await exportar(centro, { ...novembro(), lojaIds: m.lojas.bairro })).status).toBe(403);
    expect((await exportar(semExportar, centroNov())).status).toBe(403);
    expect((await exportar(semRelatorio, centroNov())).status).toBe(403);
    expect((await exportar(admin, { ...novembro(), lojaIds: INEXISTENTE })).status).toBe(422);
    expect((await exportar(admin, { ...novembro(), ano2: '2101' })).status).toBe(422);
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
    await ok(admin, centroNov());
    await ok(centro, novembro('hora'));
    const arquivo = await exportar(admin, centroNov('semana'));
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
        where acao = 'exportar' and localizacao = 'Relatórios › Evolução de vendas'
          and xmin::text::bigint >= $1`,
      [marca],
    )) as [{ n: number }];
    expect(n).toBe(1);
  });
});
