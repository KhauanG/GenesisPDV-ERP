/**
 * Fechamento de caixa (ERP 16.7; MD 3.12.4; REL-B4; README da API › decisão 246) sobre a massa comum
 * (`massa-relatorios-vendas.ts`) e os dados extras do caixa de 14/11 (`carregarExtrasCaixa`: as sessões abertas e
 * fechadas pelos eventos `caixa.*` do push real): a falta de 5,00, a sobra de 2,00 na troca de turno (Zera caixa "Não"),
 * o fechamento sem diferença no total com −5,00 no dinheiro e +5,00 no PIX (fechado por quem não abriu), a sessão aberta
 * e a fechada pela nuvem sem o fechamento só na nota; os totais (Σ calculado, Σ digitado, Σ |diferença| das sessões,
 * Σ |diferença| por forma e o saldo líquido) em decimal exato; a conferência do gerente (a situação e o conferido); os
 * números conferidos com a `GET /sessoes-caixa`; o fechamento cego (sem `fechamentos_caixa.ver`, o calculado, as
 * diferenças e o conferido nulos na tela e fora do arquivo, e 403 ao ordenar por eles); o escopo das lojas (401, 403,
 * 422, a de treino fora); o caixa e o operador; as seis ordenações; a exportação com os mesmos números; e o "só leitura".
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
  carregarExtrasCaixa,
  carregarMassaVendas,
  DIA_CAIXA,
  DIA_MASSA,
  ESPERADO_CAIXA_CENTRO_14_11,
  type ExtrasCaixa,
  type MassaVendas,
} from './massa-relatorios-vendas.js';

let amb: Ambiente;
let emp: EmpresaTeste;
let m: MassaVendas;
let x: ExtrasCaixa;
let admin: string;
/** O relatório e a exportação, sem `fechamentos_caixa.ver` (o fechamento cego); só a Loja Centro. */
let cego: string;
/** `fechamentos_caixa.ver` e a exportação, sem o relatório. */
let semRelatorio: string;
/** O relatório e `fechamentos_caixa.ver`, sem `relatorios.exportar`; só a Loja Centro. */
let semExportar: string;

const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });
const INEXISTENTE = '0190a000-0000-7000-8000-00000000dead';

const relatorio = (token: string, query: Record<string, string>) =>
  amb.http().get('/api/relatorios/fechamento-caixa').query(query).set(bearer(token));

async function ok(token: string, query: Record<string, string>) {
  const r = await relatorio(token, query);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body;
}

const exportar = (token: string, query: Record<string, string>) =>
  amb
    .http()
    .get('/api/relatorios/fechamento-caixa/exportar')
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

/** O dia 14/11 da Loja Centro (os dados extras do caixa). */
const centro14 = () => ({ dataInicial: DIA_CAIXA, dataFinal: DIA_CAIXA, lojaIds: m.lojas.centro });
const sessoes = (body: { itens: Array<{ sessaoId: string }> }) => body.itens.map((l) => l.sessaoId);

beforeAll(async () => {
  amb = await criarAmbiente();
  emp = await amb.criarEmpresa();
  admin = await amb.entrar(emp.codigo, 'admin', emp.senha);
  m = await carregarMassaVendas(amb, emp, admin);
  x = await carregarExtrasCaixa(emp, m);
  // A conferência do gerente (F3-B9): a troca de turno conferida em 300,00 (sem diferença: "Conferida") e a falta
  // conferida como o operador contou (295,00 + 200,00: "Divergente", com a tolerância padrão de R$ 0,00).
  const conferir = async (sessaoId: string, formas: Array<[string, string]>) => {
    const r = await amb
      .http()
      .post(`/api/sessoes-caixa/${sessaoId}/conferir`)
      .set(bearer(admin))
      .send({
        formas: formas.map(([formaPagamentoId, valorConferido]) => ({ formaPagamentoId, valorConferido })),
      });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
  };
  await conferir(x.sessoes.sobra.id, [[m.formas.dinheiro, '300.00']]);
  await conferir(x.sessoes.falta.id, [
    [m.formas.dinheiro, '295.00'],
    [m.formas.pix, '200.00'],
  ]);
  await perfil('teste_fc_cego', ['relatorios.fechamento_caixa', 'relatorios.exportar']);
  await perfil('teste_fc_sem_relatorio', ['fechamentos_caixa.ver', 'relatorios.exportar']);
  await perfil('teste_fc_sem_exportar', ['relatorios.fechamento_caixa', 'fechamentos_caixa.ver']);
  await criarUsuario(emp.nomeBanco, { login: 'fccego', perfil: 'teste_fc_cego', lojas: [m.lojas.centro] });
  await criarUsuario(emp.nomeBanco, {
    login: 'fcsemrel',
    perfil: 'teste_fc_sem_relatorio',
    lojas: [m.lojas.centro],
  });
  await criarUsuario(emp.nomeBanco, {
    login: 'fcsemexp',
    perfil: 'teste_fc_sem_exportar',
    lojas: [m.lojas.centro],
  });
  cego = await amb.entrar(emp.codigo, 'fccego', SENHA_TESTE);
  semRelatorio = await amb.entrar(emp.codigo, 'fcsemrel', SENHA_TESTE);
  semExportar = await amb.entrar(emp.codigo, 'fcsemexp', SENHA_TESTE);
}, 300_000);

afterAll(async () => {
  await amb?.fechar();
});

describe('os fechamentos e os totais', () => {
  it('Loja Centro em 14/11: os totais conferidos à mão, em decimal exato (texto), e a sessão aberta só na nota', async () => {
    const b = await ok(admin, centro14());
    const e = ESPERADO_CAIXA_CENTRO_14_11;
    expect(b.resumo).toEqual({
      sessoes: e.sessoes,
      calculado: e.calculado,
      digitado: e.digitado,
      diferencaAbsoluta: e.diferencaAbsoluta,
      diferencaFormas: e.diferencaFormas,
      saldo: e.saldo,
      // F4-B25b: a massa não tem recebimento de crediário (o relatório com ele está em recebimento-crediario-cancelamento).
      recebimentosCrediarioDinheiro: '0.00',
    });
    expect(b.total).toBe(3);
    expect(b.sessoesSemFechamento).toBe(e.sessoesSemFechamento);
    expect(b.verEsperado).toBe(true);
    expect(sessoes(b)).toEqual([x.sessoes.falta.id, x.sessoes.sobra.id, x.sessoes.formas.id]);
  });

  it('as linhas: a falta, a sobra na troca de turno e a diferença entre as formas', async () => {
    const [falta, sobra, formas] = (await ok(admin, centro14())).itens;
    expect(falta).toMatchObject({
      fechamentoId: x.sessoes.falta.fechamentoId,
      lojaId: m.lojas.centro,
      lojaCodigo: 1,
      lojaNome: 'Loja Centro',
      lojaTreino: false,
      lojaFuso: 'America/Sao_Paulo',
      numeroCaixa: x.pontos.centro.numero,
      diaOperacional: DIA_CAIXA,
      fechadoEm: '2026-11-14T15:00:00.000Z',
      tipo: 'fechamento',
      zeraCaixa: true,
      valorCalculado: '500.00',
      valorDigitado: '495.00',
      diferenca: '-5.00',
      // A das formas (5,00) é a mesma do total: não aparece.
      diferencaFormas: null,
      situacao: 'divergente',
      valorConferido: '495.00',
    });
    // Quem abriu fechou: o "Fechado por" igual ao Operador.
    expect(falta.operadorNome).toBeTruthy();
    expect(falta.fechadoPorNome).toBe(falta.operadorNome);
    expect(sobra).toMatchObject({
      tipo: 'troca_turno',
      zeraCaixa: false,
      operadorNome: 'Operadora Caixa',
      fechadoPorNome: 'Operadora Caixa',
      valorCalculado: '300.00',
      valorDigitado: '302.00',
      diferenca: '2.00',
      diferencaFormas: null,
      situacao: 'conferida',
      valorConferido: '300.00',
    });
    // Aberta pelo operador da massa e fechada pela operadora: o "Fechado por" é o `usuario_anterior_id`, não quem abriu.
    expect(formas.operadorNome).toBe(falta.operadorNome);
    expect(formas.fechadoPorNome).not.toBe(formas.operadorNome);
    expect(formas).toMatchObject({
      tipo: 'fechamento',
      fechadoPorNome: 'Operadora Caixa',
      valorCalculado: '150.00',
      valorDigitado: '150.00',
      diferenca: '0.00',
      // −5,00 no dinheiro e +5,00 no PIX: o total fecha, as formas não.
      diferencaFormas: '10.00',
      situacao: 'fechada',
      valorConferido: null,
    });
  });

  it('os totais batem com a GET /sessoes-caixa das mesmas lojas e período', async () => {
    const lista = await amb
      .http()
      .get('/api/sessoes-caixa')
      .query({ lojaId: m.lojas.centro, dataInicial: DIA_CAIXA, dataFinal: DIA_CAIXA })
      .set(bearer(admin));
    expect(lista.status, JSON.stringify(lista.body)).toBe(200);
    const b = await ok(admin, centro14());
    expect(b.resumo).toMatchObject({
      calculado: lista.body.totais.calculado,
      digitado: lista.body.totais.informado,
      saldo: lista.body.totais.diferenca,
    });
    // A tela de Fechamentos lista também a sessão aberta.
    expect(lista.body.total).toBe(b.total + b.sessoesSemFechamento);
    const fechadas = (lista.body.itens as Array<{ id: string; tipoFechamento: string | null }>)
      .filter((s) => s.tipoFechamento !== null)
      .map((s) => s.id);
    expect([...fechadas].sort()).toEqual([...sessoes(b)].sort());
  });

  it('a situação da conferência: Não conferida, Conferida e Divergente', async () => {
    const por = async (situacao: string) => sessoes(await ok(admin, { ...centro14(), situacao }));
    expect(await por('conferida')).toEqual([x.sessoes.sobra.id]);
    expect(await por('divergente')).toEqual([x.sessoes.falta.id]);
    expect(await por('fechada')).toEqual([x.sessoes.formas.id]);
    const conferidas = await ok(admin, { ...centro14(), situacao: 'conferida' });
    expect(conferidas.resumo).toMatchObject({ sessoes: 1, calculado: '300.00', saldo: '2.00' });
    // A sessão sem fechamento não tem situação de fechamento: a nota continua.
    expect(conferidas.sessoesSemFechamento).toBe(1);
    expect((await relatorio(admin, { ...centro14(), situacao: 'aberta' })).status).toBe(422);
  });

  it('10/11 (a massa comum): a sessão aberta da Loja Centro não é fechamento, só a nota', async () => {
    const b = await ok(admin, { dataInicial: DIA_MASSA, dataFinal: DIA_MASSA, lojaIds: m.lojas.centro });
    expect(b.itens).toEqual([]);
    expect(b.total).toBe(0);
    expect(b.sessoesSemFechamento).toBe(1);
    expect(b.resumo).toEqual({
      sessoes: 0,
      calculado: '0.00',
      digitado: '0.00',
      diferencaAbsoluta: '0.00',
      diferencaFormas: '0.00',
      saldo: '0.00',
      recebimentosCrediarioDinheiro: '0.00',
    });
  });

  it('Loja Bairro em 14/11: a sessão fechada pela nuvem sem o fechamento do caixa fica só na nota', async () => {
    const [{ status, forcado }] = (await consultar<{ status: string; forcado: boolean }>(
      emp.nomeBanco,
      'select status, fechamento_forcado as forcado from sessoes_caixa where id = $1',
      [x.sessoes.forcada.id],
    )) as [{ status: string; forcado: boolean }];
    expect({ status, forcado }).toEqual({ status: 'fechada', forcado: true });
    const b = await ok(admin, { dataInicial: DIA_CAIXA, dataFinal: DIA_CAIXA, lojaIds: m.lojas.bairro });
    expect(sessoes(b)).toEqual([x.sessoes.bairro.id]);
    expect(b.total).toBe(1);
    expect(b.sessoesSemFechamento).toBe(1);
    expect(b.resumo).toMatchObject({ sessoes: 1, calculado: '100.00', digitado: '99.00', saldo: '-1.00' });
    // Todas as lojas: a aberta da Loja Centro e a fechada pela nuvem da Loja Bairro.
    const todas = await ok(admin, { dataInicial: DIA_CAIXA, dataFinal: DIA_CAIXA });
    expect(todas.sessoesSemFechamento).toBe(2);
    expect(sessoes(todas)).not.toContain(x.sessoes.forcada.id);
    // A operadora: a troca de turno, a aberta e a fechada pela nuvem.
    const operadora = await ok(admin, {
      dataInicial: DIA_CAIXA,
      dataFinal: DIA_CAIXA,
      operadorId: x.operadora,
    });
    expect(sessoes(operadora)).toEqual([x.sessoes.sobra.id]);
    expect(operadora.sessoesSemFechamento).toBe(2);
  });
});

describe('os filtros e a ordenação', () => {
  it('todas as lojas permitidas: a Loja Bairro junto; a de treino fora por padrão, com o filtro', async () => {
    const todas = await ok(admin, { dataInicial: DIA_CAIXA, dataFinal: DIA_CAIXA });
    expect([...sessoes(todas)].sort()).toEqual(
      [x.sessoes.falta.id, x.sessoes.sobra.id, x.sessoes.formas.id, x.sessoes.bairro.id].sort(),
    );
    expect(todas.resumo).toMatchObject({ calculado: '1050.00', digitado: '1046.00', saldo: '-4.00' });
    const incluir = await ok(admin, { dataInicial: DIA_CAIXA, dataFinal: DIA_CAIXA, treino: 'incluir' });
    expect(incluir.total).toBe(5);
    const somente = await ok(admin, { dataInicial: DIA_CAIXA, dataFinal: DIA_CAIXA, treino: 'somente' });
    expect(sessoes(somente)).toEqual([x.sessoes.treino.id]);
    // A loja de treino escolhida vale (quem escolhe a loja Treino quer vê-la).
    const escolhida = await ok(admin, {
      dataInicial: DIA_CAIXA,
      dataFinal: DIA_CAIXA,
      lojaIds: m.lojas.treino,
    });
    expect(sessoes(escolhida)).toEqual([x.sessoes.treino.id]);
    const duas = await ok(admin, {
      dataInicial: DIA_CAIXA,
      dataFinal: DIA_CAIXA,
      lojaIds: `${m.lojas.centro},${m.lojas.bairro}`,
    });
    expect(duas.total).toBe(4);
  });

  it('o caixa (só com uma loja) e o operador (quem abriu a sessão)', async () => {
    const caixa = await ok(admin, { ...centro14(), numeroCaixa: String(x.pontos.centro.numero) });
    expect(caixa.total).toBe(3);
    const outro = await ok(admin, { ...centro14(), numeroCaixa: String(m.pontos.centro.numero) });
    expect(outro.total).toBe(0);
    expect(outro.sessoesSemFechamento).toBe(0);
    expect(
      (
        await relatorio(admin, {
          dataInicial: DIA_CAIXA,
          dataFinal: DIA_CAIXA,
          numeroCaixa: String(x.pontos.centro.numero),
        })
      ).status,
    ).toBe(422);
    const operadora = await ok(admin, { ...centro14(), operadorId: x.operadora });
    expect(sessoes(operadora)).toEqual([x.sessoes.sobra.id]);
    // A sessão aberta é da operadora.
    expect(operadora.sessoesSemFechamento).toBe(1);
    const admin2 = await ok(admin, { ...centro14(), operadorId: m.operador });
    expect(sessoes(admin2)).toEqual([x.sessoes.falta.id, x.sessoes.formas.id]);
    expect(admin2.sessoesSemFechamento).toBe(0);
  });

  it('a ordenação: a diferença pelo valor absoluto, o digitado, a data decrescente, o calculado, o operador e a loja; a página', async () => {
    expect(sessoes(await ok(admin, { ...centro14(), ordenar: 'diferenca:desc' }))).toEqual([
      x.sessoes.falta.id,
      x.sessoes.sobra.id,
      x.sessoes.formas.id,
    ]);
    expect(sessoes(await ok(admin, { ...centro14(), ordenar: 'digitado:asc' }))).toEqual([
      x.sessoes.formas.id,
      x.sessoes.sobra.id,
      x.sessoes.falta.id,
    ]);
    expect(sessoes(await ok(admin, { ...centro14(), ordenar: 'data:desc' }))).toEqual([
      x.sessoes.formas.id,
      x.sessoes.sobra.id,
      x.sessoes.falta.id,
    ]);
    // O calculado: 500,00, 300,00 e 150,00.
    expect(sessoes(await ok(admin, { ...centro14(), ordenar: 'calculado:desc' }))).toEqual([
      x.sessoes.falta.id,
      x.sessoes.sobra.id,
      x.sessoes.formas.id,
    ]);
    // O operador (quem abriu, sem acento e sem caixa): "ADMINISTRADOR" antes de "Operadora Caixa"; o desempate pela
    // hora do fechamento.
    expect(sessoes(await ok(admin, { ...centro14(), ordenar: 'operador:asc' }))).toEqual([
      x.sessoes.falta.id,
      x.sessoes.formas.id,
      x.sessoes.sobra.id,
    ]);
    expect(sessoes(await ok(admin, { ...centro14(), ordenar: 'operador:desc' }))).toEqual([
      x.sessoes.sobra.id,
      x.sessoes.falta.id,
      x.sessoes.formas.id,
    ]);
    // A loja e o caixa (o código da loja, depois o número do caixa): a Loja Centro (1) antes da Loja Bairro (2).
    const todas = { dataInicial: DIA_CAIXA, dataFinal: DIA_CAIXA };
    expect(sessoes(await ok(admin, { ...todas, ordenar: 'loja:asc' }))).toEqual([
      x.sessoes.falta.id,
      x.sessoes.sobra.id,
      x.sessoes.formas.id,
      x.sessoes.bairro.id,
    ]);
    expect(sessoes(await ok(admin, { ...todas, ordenar: 'loja:desc' }))).toEqual([
      x.sessoes.bairro.id,
      x.sessoes.falta.id,
      x.sessoes.sobra.id,
      x.sessoes.formas.id,
    ]);
    const pagina2 = await ok(admin, { ...centro14(), tamanho: '20', pagina: '2' });
    expect(pagina2.itens).toEqual([]);
    expect(pagina2.total).toBe(3);
    expect(pagina2.resumo.calculado).toBe('950.00');
    expect((await relatorio(admin, { ...centro14(), ordenar: 'conferido:asc' })).status).toBe(422);
  });
});

describe('o fechamento cego e o acesso', () => {
  it('sem fechamentos_caixa.ver: o calculado, as diferenças e o conferido nulos; o digitado e a situação ficam', async () => {
    const b = await ok(cego, centro14());
    expect(b.verEsperado).toBe(false);
    expect(b.resumo).toEqual({
      sessoes: 3,
      calculado: null,
      digitado: '947.00',
      diferencaAbsoluta: null,
      diferencaFormas: null,
      saldo: null,
      recebimentosCrediarioDinheiro: null,
    });
    expect(b.sessoesSemFechamento).toBe(1);
    for (const l of b.itens) {
      expect(l.valorCalculado).toBeNull();
      expect(l.diferenca).toBeNull();
      expect(l.diferencaFormas).toBeNull();
      expect(l.recebimentosCrediarioDinheiro).toBeNull();
      expect(l.valorConferido).toBeNull();
    }
    expect(b.itens.map((l: { valorDigitado: string }) => l.valorDigitado)).toEqual([
      '495.00',
      '302.00',
      '150.00',
    ]);
    expect(b.itens.map((l: { situacao: string }) => l.situacao)).toEqual([
      'divergente',
      'conferida',
      'fechada',
    ]);
  });

  it('sem fechamentos_caixa.ver, ordenar pelo calculado ou pela diferença = 403; pelo digitado vale', async () => {
    for (const ordenar of ['diferenca:desc', 'calculado:asc']) {
      const r = await relatorio(cego, { ...centro14(), ordenar });
      expect(r.status, ordenar).toBe(403);
    }
    expect((await ok(cego, { ...centro14(), ordenar: 'digitado:desc' })).total).toBe(3);
  });

  it('401 sem sessão; 403 sem o relatório e com a loja fora; 422 com a inexistente e o período maior que 366 dias', async () => {
    expect((await amb.http().get('/api/relatorios/fechamento-caixa').query(centro14())).status).toBe(401);
    expect((await relatorio(semRelatorio, centro14())).status).toBe(403);
    const fora = await relatorio(cego, {
      dataInicial: DIA_CAIXA,
      dataFinal: DIA_CAIXA,
      lojaIds: m.lojas.bairro,
    });
    expect(fora.status).toBe(403);
    expect((await relatorio(admin, { ...centro14(), lojaIds: INEXISTENTE })).status).toBe(422);
    expect((await relatorio(admin, { dataInicial: '2025-11-01', dataFinal: '2026-11-14' })).status).toBe(422);
    expect((await relatorio(admin, { dataInicial: DIA_CAIXA })).status).toBe(422);
  });

  it('sem loja escolhida, só as permitidas', async () => {
    const b = await ok(cego, { dataInicial: DIA_CAIXA, dataFinal: DIA_CAIXA });
    expect(b.total).toBe(3);
    expect(b.itens.every((l: { lojaId: string }) => l.lojaId === m.lojas.centro)).toBe(true);
  });
});

describe('a exportação', () => {
  it('o arquivo com os mesmos números da tela', async () => {
    const r = await exportar(admin, centro14());
    expect(r.status, r.text).toBe(200);
    const [cabecalho, ...linhas] = linhasCsv(r.text);
    expect(cabecalho).toEqual([
      'Loja',
      'Caixa',
      'Operador',
      'Fechado por',
      'Dia operacional',
      'Fechado em',
      'Zera caixa',
      'Valor calculado',
      'Valor digitado',
      'Diferença (digitado − calculado)',
      'Diferença entre formas',
      'Crediário recebido em dinheiro',
      'Conferência',
      'Valor conferido',
    ]);
    const col = (nome: string) => cabecalho!.indexOf(nome);
    expect(linhas).toHaveLength(3);
    expect(linhas.map((l) => reaisCsv(l[col('Valor calculado')]))).toEqual([500, 300, 150]);
    expect(linhas.map((l) => reaisCsv(l[col('Valor digitado')]))).toEqual([495, 302, 150]);
    expect(linhas.map((l) => reaisCsv(l[col('Diferença (digitado − calculado)')]))).toEqual([-5, 2, 0]);
    expect(linhas.map((l) => reaisCsv(l[col('Diferença entre formas')]))).toEqual([null, null, 10]);
    expect(linhas.map((l) => reaisCsv(l[col('Crediário recebido em dinheiro')]))).toEqual([0, 0, 0]);
    expect(linhas.map((l) => l[col('Zera caixa')])).toEqual(['Sim', 'Não', 'Sim']);
    expect(linhas.map((l) => l[col('Conferência')])).toEqual(['Divergente', 'Conferida', 'Não conferida']);
    expect(linhas.map((l) => reaisCsv(l[col('Valor conferido')]))).toEqual([495, 300, null]);
    // O "Fechado em" na hora da loja (Brasília): 15:00Z = 12:00.
    expect(linhas[0]![col('Fechado em')]).toBe('14/11/2026 12:00');
    expect(linhas.every((l) => l[col('Loja')] === '1 - Loja Centro')).toBe(true);
  });

  it('sem fechamentos_caixa.ver: sem as colunas do esperado, só as lojas permitidas; a de fora e a ordenação = 403', async () => {
    const r = await exportar(cego, { dataInicial: DIA_CAIXA, dataFinal: DIA_CAIXA });
    expect(r.status, r.text).toBe(200);
    const [cabecalho, ...linhas] = linhasCsv(r.text);
    for (const coluna of [
      'Valor calculado',
      'Diferença (digitado − calculado)',
      'Diferença entre formas',
      'Crediário recebido em dinheiro',
      'Valor conferido',
    ])
      expect(cabecalho).not.toContain(coluna);
    expect(cabecalho).toContain('Valor digitado');
    expect(cabecalho).toContain('Conferência');
    expect(linhas).toHaveLength(3);
    expect(linhas.every((l) => l[0] === '1 - Loja Centro')).toBe(true);
    expect(
      (await exportar(cego, { dataInicial: DIA_CAIXA, dataFinal: DIA_CAIXA, lojaIds: m.lojas.bairro }))
        .status,
    ).toBe(403);
    expect((await exportar(cego, { ...centro14(), ordenar: 'diferenca:desc' })).status).toBe(403);
  });

  it('sem relatorios.exportar ou sem o relatório = 403; a loja inexistente = 422', async () => {
    expect((await exportar(semExportar, centro14())).status).toBe(403);
    expect((await exportar(semRelatorio, centro14())).status).toBe(403);
    expect((await exportar(admin, { ...centro14(), lojaIds: INEXISTENTE })).status).toBe(422);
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
    await ok(admin, centro14());
    await ok(cego, centro14());
    const arquivo = await exportar(admin, centro14());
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
        where acao = 'exportar' and localizacao = 'Relatórios › Fechamento de caixa' and xmin::text::bigint >= $1`,
      [marca],
    )) as [{ n: number }];
    expect(n).toBe(1);
  });
});
