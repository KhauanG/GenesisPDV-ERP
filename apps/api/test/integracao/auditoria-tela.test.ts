/**
 * Tela de Auditoria (ERP 17.3; MD 3.1.7; REL-B9; README da API › decisão 251): a `GET /auditoria` com o nome de quem
 * liberou e a loja, o registro pelo código, o período até 92 dias, o escopo de lojas e de usuários (decisões 92 e 207)
 * na tela **e no Excel**, o custo redigido no `antes`/`depois` sem `produtos.ver_custo`, a exportação sem o
 * `antes`/`depois` e com as permissões, e o `Historico` dos formulários com a mesma chamada de sempre.
 *
 * As linhas da entidade inventada `teste_tela` são gravadas direto na `auditoria` (como as do caixa chegariam), com o
 * período explícito (de ontem em diante, calculado antes de gravar): uma execução que passasse da meia-noite entre a
 * gravação e a consulta não perde as linhas.
 */
import { hojeNoFuso } from '@genesis/shared';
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

let amb: Ambiente;
let emp: EmpresaTeste;
let admin: string;
let lojaCentro: string;
let lojaBairro: string;
/** `auditoria.ver` e `relatorios.exportar`, sem `produtos.ver_custo`; só a Loja Centro. */
let centro: string;
/** `auditoria.ver`, sem `relatorios.exportar`. */
let semExportar: string;
/** `relatorios.exportar`, sem `auditoria.ver`. */
let semAuditoria: string;
let produtoId: string;
let produtoCodigo: number;
let vendaId: string;
let de: string;

const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });
const INEXISTENTE = '0190a000-0000-7000-8000-00000000dead';

const tela = (token: string, query: Record<string, string>) =>
  amb.http().get('/api/auditoria').query(query).set(bearer(token));

async function ok(token: string, query: Record<string, string>) {
  const r = await tela(token, query);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body as {
    itens: Array<Record<string, unknown> & { descricao: string | null }>;
    total: number;
  };
}

const exportar = (token: string, query: Record<string, string>) =>
  amb
    .http()
    .get('/api/relatorios/auditoria/exportar')
    .query({ formato: 'csv', ...query })
    .set(bearer(token));
const linhasCsv = (texto: string) =>
  texto
    .replace(/^\uFEFF/, '')
    .trim()
    .split(/\r?\n/)
    .map((l) => l.split(';'));

/** As linhas da entidade inventada desde ontem. */
const doTeste = () => ({ entidade: 'teste_tela', de, tamanho: '50' });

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

beforeAll(async () => {
  de = hojeNoFuso(new Date(Date.now() - 86_400_000));
  amb = await criarAmbiente();
  emp = await amb.criarEmpresa();
  admin = await amb.entrar(emp.codigo, 'admin', emp.senha);
  lojaCentro = await criarLoja(emp.nomeBanco, 1, 'Loja Centro');
  lojaBairro = await criarLoja(emp.nomeBanco, 2, 'Loja Bairro');
  await perfil('teste_aud_centro', ['auditoria.ver', 'relatorios.exportar']);
  await perfil('teste_aud_sem_exportar', ['auditoria.ver']);
  await perfil('teste_aud_sem_auditoria', ['relatorios.exportar', 'relatorios.vendas_geral']);
  await criarUsuario(emp.nomeBanco, { login: 'audcentro', perfil: 'teste_aud_centro', lojas: [lojaCentro] });
  await criarUsuario(emp.nomeBanco, {
    login: 'audsemexp',
    perfil: 'teste_aud_sem_exportar',
    lojas: [lojaCentro],
  });
  await criarUsuario(emp.nomeBanco, { login: 'audsemaud', perfil: 'teste_aud_sem_auditoria' });
  centro = await amb.entrar(emp.codigo, 'audcentro', SENHA_TESTE);
  semExportar = await amb.entrar(emp.codigo, 'audsemexp', SENHA_TESTE);
  semAuditoria = await amb.entrar(emp.codigo, 'audsemaud', SENHA_TESTE);
  const liberador = await criarUsuario(emp.nomeBanco, {
    login: 'liberador',
    nome: 'Gerente Liberador',
    perfil: 'gerente',
    lojas: [lojaCentro],
  });
  const outroMaster = await criarUsuario(emp.nomeBanco, { login: 'outromaster', master: true });

  // As linhas inventadas, uma por segundo (a ordem da tela é a da mais recente para a mais antiga).
  const linhas: Array<[string | null, string, string | null, string, string | null]> = [
    // [loja, descrição, liberado por, entidade, registro]
    [lojaCentro, 'linha-centro-liberada', liberador, 'teste_tela', null],
    [lojaBairro, 'linha-bairro', null, 'teste_tela', null],
    [null, 'linha-sem-loja', null, 'teste_tela', null],
    [null, 'linha-usuario-master', null, 'usuarios', outroMaster],
  ];
  for (const [i, [loja, descricao, autorizado, entidade, registro]] of linhas.entries())
    await consultar(
      emp.nomeBanco,
      `insert into auditoria (id, ocorrido_em, origem, usuario_nome, autorizado_por_id, loja_id, entidade,
                              registro_id, acao, localizacao, descricao, ip)
       values (fn_uuid_v7(), now() - make_interval(secs => $1), 'pdv', 'Operador Teste', $2, $3, $4, $5,
               'liberacao', 'PDV › Venda', $6, '192.0.2.10')`,
      [10 - i, autorizado, loja, entidade, registro, descricao],
    );

  // A venda L01-C02-000123 (loja 1, caixa 2, número 123) e a isca L02-C01-000123 (a loja e o caixa trocados), com a
  // trilha como a API e o caixa gravam: `vendas` (a finalização) e `venda`, no singular (a suspensa, do caixa).
  const venda = async (lojaId: string, codigoLoja: number, caixa: number) => {
    const [c] = await consultar<{ id: string }>(
      emp.nomeBanco,
      'insert into caixas (loja_id, numero, descricao) values ($1, $2, $3) returning id',
      [lojaId, caixa, `Caixa ${caixa}`],
    );
    const [v] = await consultar<{ id: string }>(
      emp.nomeBanco,
      `insert into vendas (numero, numero_exibicao, loja_id, caixa_id, numero_caixa, tipo, operador_id, iniciada_em)
       values (123, $2, $1, $3, $4, 'venda', (select id from usuarios where login = 'admin'), now()) returning id`,
      [
        lojaId,
        `L${String(codigoLoja).padStart(2, '0')}-C${String(caixa).padStart(2, '0')}-000123`,
        c!.id,
        caixa,
      ],
    );
    return v!.id;
  };
  vendaId = await venda(lojaCentro, 1, 2);
  const isca = await venda(lojaBairro, 2, 1);
  const trilha: Array<[string, string, string, string]> = [
    // [entidade, registro, ação, descrição]
    ['vendas', vendaId, 'criar', 'venda-finalizada'],
    ['venda', vendaId, 'venda_suspensa', 'venda-suspensa-no-caixa'],
    ['vendas', isca, 'criar', 'venda-isca'],
  ];
  for (const [i, [entidade, registro, acao, descricao]] of trilha.entries())
    await consultar(
      emp.nomeBanco,
      `insert into auditoria (id, ocorrido_em, origem, usuario_nome, loja_id, entidade, registro_id, acao, descricao)
       values (fn_uuid_v7(), now() - make_interval(secs => $1), 'pdv', 'Operador Teste', $2, $3, $4, $5, $6)`,
      [5 - i, lojaCentro, entidade, registro, acao, descricao],
    );

  // Um produto pelo cadastro (a auditoria de verdade: criar e editar, com o custo no antes/depois).
  const unidades = (await amb.http().get('/api/referencias/unidades').set(bearer(admin))).body as Array<{
    id: string;
    sigla: string;
  }>;
  const criado = await amb
    .http()
    .post('/api/produtos')
    .set(bearer(admin))
    .send({
      nome: 'LATA AUDITORIA',
      unidadeId: unidades.find((u) => u.sigla === 'UN')!.id,
      precoCusto: '3',
      precoVenda: '5',
    });
  expect(criado.status, JSON.stringify(criado.body)).toBe(201);
  produtoId = criado.body.id as string;
  const detalhe = await amb.http().get(`/api/produtos/${produtoId}`).set(bearer(admin));
  produtoCodigo = detalhe.body.codigo as number;
  const editado = await amb
    .http()
    .put(`/api/produtos/${produtoId}`)
    .set(bearer(admin))
    .send({ ...detalhe.body, nome: 'LATA AUDITORIA GELADA', precoCusto: '3,20' });
  expect(editado.status, JSON.stringify(editado.body)).toBe(200);
}, 300_000);

afterAll(async () => {
  await amb?.fechar();
});

describe('GET /auditoria: a tela', () => {
  it('401 sem sessão; 403 sem auditoria.ver', async () => {
    expect((await amb.http().get('/api/auditoria')).status).toBe(401);
    const r = await tela(semAuditoria, doTeste());
    expect(r.status).toBe(403);
  });

  it('"Liberado por" com o nome de quem liberou e a loja da linha; sem liberação, nulos', async () => {
    const b = await ok(admin, doTeste());
    expect(b.itens.map((i) => i.descricao)).toEqual([
      'linha-sem-loja',
      'linha-bairro',
      'linha-centro-liberada',
    ]);
    const [semLoja, , liberada] = b.itens;
    expect(liberada).toMatchObject({
      autorizadoPorNome: 'Gerente Liberador',
      lojaId: lojaCentro,
      lojaCodigo: 1,
      lojaNome: 'Loja Centro',
      usuarioNome: 'Operador Teste',
      origem: 'pdv',
      acao: 'liberacao',
      ip: '192.0.2.10',
    });
    expect(liberada!.ocorridoEm).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    expect(semLoja).toMatchObject({
      autorizadoPorNome: null,
      lojaId: null,
      lojaCodigo: null,
      lojaNome: null,
    });
  });

  it('lojas restritas: a linha da outra loja some e a sem loja fica; a de usuário que ele não vê some', async () => {
    const b = await ok(centro, doTeste());
    expect(b.itens.map((i) => i.descricao)).toEqual(['linha-sem-loja', 'linha-centro-liberada']);
    expect(b.total).toBe(2);
    const usuarios = await ok(centro, { entidade: 'usuarios', de, tamanho: '50' });
    expect(usuarios.itens.map((i) => i.descricao)).not.toContain('linha-usuario-master');
    const doAdmin = await ok(admin, { entidade: 'usuarios', de, tamanho: '50' });
    expect(doAdmin.itens.map((i) => i.descricao)).toContain('linha-usuario-master');
    expect((await tela(centro, { ...doTeste(), loja_id: lojaBairro })).status).toBe(403);
    expect((await tela(admin, { ...doTeste(), loja_id: INEXISTENTE })).status).toBe(422);
    const soCentro = await ok(admin, { ...doTeste(), loja_id: lojaCentro });
    expect(soCentro.itens.map((i) => i.descricao)).toEqual(['linha-centro-liberada']);
  });

  it('o registro pelo código: o código do produto vira o id; o que não existe dá a lista vazia; fora do mapa 422', async () => {
    const b = await ok(admin, { entidade: 'produtos', registro_codigo: String(produtoCodigo) });
    expect(b.total).toBeGreaterThanOrEqual(2);
    expect(new Set(b.itens.map((i) => i.registroId))).toEqual(new Set([produtoId]));
    expect(b.itens.map((i) => i.acao)).toEqual(expect.arrayContaining(['criar', 'editar']));
    const nenhum = await ok(admin, { entidade: 'produtos', registro_codigo: '987654321' });
    expect(nenhum).toMatchObject({ itens: [], total: 0 });
    const venda = await ok(admin, { entidade: 'vendas', registro_codigo: 'L01-C01-000001' });
    expect(venda.total).toBe(0);
    // Fora do formato (ou maior que o `smallint` da loja e do caixa): o texto gravado como veio, sem erro.
    for (const numero of ['L99999-C1-1', 'VENDA-ERP-1'])
      expect((await ok(admin, { entidade: 'vendas', registro_codigo: numero })).total).toBe(0);
    for (const q of <Record<string, string>[]>[
      { entidade: 'marcas', registro_codigo: '1' },
      { registro_codigo: '1' },
      { entidade: 'produtos', registro_codigo: 'abc' },
      { entidade: 'produtos', registro_codigo: '1', registro_id: produtoId },
    ]) {
      const r = await tela(admin, q);
      expect(r.status, JSON.stringify(q)).toBe(422);
    }
  });

  it('a venda pelo número (L01-C02-000123, em minúsculas também): as linhas da API e as do caixa (`venda`)', async () => {
    const descricoes = (b: { itens: Array<{ descricao: string | null }> }) => b.itens.map((i) => i.descricao);
    // A loja e o caixa na ordem certa (a isca tem os dois trocados), em Vendas e em Venda (caixa).
    for (const entidade of ['vendas', 'venda']) {
      const b = await ok(admin, { entidade, registro_codigo: 'l01-c02-000123' });
      expect(descricoes(b), entidade).toEqual(['venda-suspensa-no-caixa', 'venda-finalizada']);
      expect(new Set(b.itens.map((i) => i.registroId))).toEqual(new Set([vendaId]));
    }
    // Pelo id, a mesma trilha (o Histórico da venda no ERP).
    const peloId = await ok(admin, { entidade: 'vendas', registro_id: vendaId });
    expect(descricoes(peloId)).toEqual(['venda-suspensa-no-caixa', 'venda-finalizada']);
    // Sem o registro, a Entidade continua exata.
    const soCaixa = await ok(admin, { entidade: 'venda', de, tamanho: '50' });
    expect(descricoes(soCaixa)).toEqual(['venda-suspensa-no-caixa']);
    // O número de outra venda (o mesmo número em outro caixa) não traz esta.
    expect((await ok(admin, { entidade: 'vendas', registro_codigo: 'L01-C01-000123' })).total).toBe(0);
    // A exportação pelo número: as mesmas linhas.
    const r = await exportar(admin, { entidade: 'venda', registro_codigo: 'L01-C02-000123' });
    expect(r.status, r.text).toBe(200);
    const [cabecalho, ...linhas] = linhasCsv(r.text);
    const col = cabecalho!.indexOf('Descrição');
    expect(linhas.map((l) => l[col])).toEqual(['venda-suspensa-no-caixa', 'venda-finalizada']);
  });

  it('período até 92 dias: 93 = 422, 92 = 200; só o início, até hoje; o fim antes do início = 422', async () => {
    expect((await tela(admin, { de: '2026-08-31', ate: '2026-12-01' })).status).toBe(422);
    const ok92 = await tela(admin, { de: '2026-09-01', ate: '2026-12-01' });
    expect(ok92.status, JSON.stringify(ok92.body)).toBe(200);
    const longe = hojeNoFuso(new Date(Date.now() - 100 * 86_400_000));
    const r = await tela(admin, { de: longe });
    expect(r.status).toBe(422);
    expect(r.body.campos.de).toEqual(['O período vai até 92 dias']);
    expect((await tela(admin, { de: '2026-12-02', ate: '2026-12-01' })).status).toBe(422);
    // Com o registro, o período é dispensado (o histórico inteiro).
    expect((await ok(admin, { entidade: 'produtos', registro_id: produtoId })).total).toBeGreaterThanOrEqual(
      2,
    );
  });

  it('sem produtos.ver_custo o custo vem redigido no antes/depois; o administrador vê', async () => {
    const restrito = await ok(centro, { entidade: 'produtos', registro_id: produtoId });
    expect(restrito.itens.length).toBeGreaterThanOrEqual(2);
    expect(JSON.stringify(restrito.itens.map((i) => [i.antes, i.depois]))).not.toMatch(
      /precoCusto|preco_custo/,
    );
    const doAdmin = await ok(admin, { entidade: 'produtos', registro_id: produtoId });
    expect(JSON.stringify(doAdmin.itens.map((i) => [i.antes, i.depois]))).toMatch(/precoCusto|preco_custo/);
  });

  it('o Historico dos formulários: a mesma chamada de sempre', async () => {
    const r = await tela(admin, { entidade: 'produtos', registro_id: produtoId, tamanho: '50' });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ pagina: 1, tamanho: 50 });
    const editar = (r.body.itens as Array<Record<string, unknown>>).find((i) => i.acao === 'editar')!;
    expect(editar).toMatchObject({ entidade: 'produtos', registroId: produtoId, origem: 'erp' });
    expect(typeof editar.descricao).toBe('string');
    expect(editar.usuarioNome).toBeTruthy();
  });
});

describe('a exportação (GET /relatorios/auditoria/exportar)', () => {
  it('as mesmas linhas e textos da tela, sem o antes/depois', async () => {
    const r = await exportar(admin, doTeste());
    expect(r.status, r.text).toBe(200);
    const [cabecalho, ...linhas] = linhasCsv(r.text);
    expect(cabecalho).toEqual([
      'Data/hora',
      'Usuário',
      'Liberado por',
      'Origem',
      'Localização',
      'Loja',
      'Entidade',
      'Registro',
      'Ação',
      'Descrição',
      'IP',
    ]);
    const col = (nome: string) => cabecalho!.indexOf(nome);
    expect(linhas.map((l) => l[col('Descrição')])).toEqual([
      'linha-sem-loja',
      'linha-bairro',
      'linha-centro-liberada',
    ]);
    const liberada = linhas[2]!;
    expect(liberada[col('Liberado por')]).toBe('Gerente Liberador');
    expect(liberada[col('Loja')]).toBe('1 - Loja Centro');
    expect(liberada[col('Origem')]).toBe('PDV');
    expect(liberada[col('Ação')]).toBe('Liberação');
    expect(liberada[col('Usuário')]).toBe('Operador Teste');
    expect(liberada[col('IP')]).toBe('192.0.2.10');
    expect(liberada[col('Data/hora')]).toMatch(/^\d{2}\/\d{2}\/\d{4} \d{2}:\d{2}/);
  });

  it('lojas restritas: a outra loja e o usuário que ele não vê ficam fora do arquivo; sem o custo no arquivo', async () => {
    const r = await exportar(centro, doTeste());
    expect(r.status, r.text).toBe(200);
    const [cabecalho, ...linhas] = linhasCsv(r.text);
    const col = cabecalho!.indexOf('Descrição');
    expect(linhas.map((l) => l[col])).toEqual(['linha-sem-loja', 'linha-centro-liberada']);
    const usuarios = await exportar(centro, { entidade: 'usuarios', de });
    expect(usuarios.status, usuarios.text).toBe(200);
    expect(usuarios.text).not.toContain('linha-usuario-master');
    // O controle: a mesma consulta pelo administrador leva a linha ao arquivo.
    const doAdmin = await exportar(admin, { entidade: 'usuarios', de });
    expect(doAdmin.status, doAdmin.text).toBe(200);
    expect(doAdmin.text).toContain('linha-usuario-master');
    const produto = await exportar(centro, { entidade: 'produtos', registro_id: produtoId });
    expect(produto.status).toBe(200);
    const [cabecalhoProduto] = linhasCsv(produto.text);
    expect(cabecalhoProduto).not.toContain('Antes');
    expect(produto.text).not.toMatch(/precoCusto|preco_custo/);
  });

  it('403 sem relatorios.exportar, sem auditoria.ver e com a loja de fora; 422 com o período longo', async () => {
    expect((await exportar(semExportar, doTeste())).status).toBe(403);
    expect((await exportar(semAuditoria, doTeste())).status).toBe(403);
    expect((await exportar(centro, { ...doTeste(), loja_id: lojaBairro })).status).toBe(403);
    expect((await exportar(admin, { de: '2026-08-31', ate: '2026-12-01' })).status).toBe(422);
  });

  it('a exportação grava a auditoria `exportar` com a localização do relatório', async () => {
    await exportar(admin, doTeste());
    const [linha] = await consultar<{ n: number }>(
      emp.nomeBanco,
      "select count(*)::int as n from auditoria where acao = 'exportar' and localizacao = 'Relatórios › Auditoria'",
    );
    expect(linha!.n).toBeGreaterThan(0);
  });
});
