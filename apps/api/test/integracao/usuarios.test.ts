import { setTimeout as esperar } from 'node:timers/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { semaforoExportacao } from '../../src/comum/exportacao.js';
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
let loja1: string;
let loja2: string;
let tokenAdmin: string;
let perfilGerente: string;
let perfilVendedor: string;
let perfilAdministrador: string;

const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });

beforeAll(async () => {
  amb = await criarAmbiente();
  emp = await amb.criarEmpresa();
  loja1 = await criarLoja(emp.nomeBanco, 1, 'Loja 1 - Centro');
  loja2 = await criarLoja(emp.nomeBanco, 2, 'Loja 2 - Bairro');
  tokenAdmin = await amb.entrar(emp.codigo, 'admin', emp.senha);
  const perfis = await consultar<{ id: string; chave_sistema: string }>(
    emp.nomeBanco,
    'select id, chave_sistema from perfis',
  );
  const id = (c: string) => perfis.find((p) => p.chave_sistema === c)!.id;
  perfilGerente = id('gerente');
  perfilVendedor = id('vendedor');
  perfilAdministrador = id('administrador');
});

afterAll(async () => {
  await amb?.fechar();
});

describe('GET /api/perfis', () => {
  it('lista os perfis do seed com a quantidade de usuários', async () => {
    const r = await amb.http().get('/api/perfis?tamanho=todos').set(bearer(tokenAdmin));
    expect(r.status).toBe(200);
    // Os 7 de sempre + o Encarregado (decisão 66 do README do PDV).
    expect(r.body.total).toBe(8);
    expect(r.body.itens.map((p: { nome: string }) => p.nome)).toContain('Gerente');
    expect(r.body.itens.map((p: { nome: string }) => p.nome)).toContain('Encarregado');
    expect(r.body.itens.every((p: { usuarios: number }) => typeof p.usuarios === 'number')).toBe(true);
  });
});

describe('cadastro de usuários (ERP 11.1, 11.2)', () => {
  it('cria com senha provisória exibida uma vez, lojas permitidas e auditoria sem a senha', async () => {
    const r = await amb
      .http()
      .post('/api/usuarios')
      .set(bearer(tokenAdmin))
      .send({
        nome: 'Maria Gerente',
        login: ' Maria ',
        perfilId: perfilGerente,
        lojas: [loja1],
        limiteDescontoPct: 10,
        cpf: '529.982.247-25',
      });
    expect(r.status).toBe(201);
    expect(r.body.senhaProvisoria).toMatch(/^[A-Za-z0-9]{12}$/);
    expect(r.body.usuario).toMatchObject({
      nome: 'Maria Gerente',
      login: 'maria',
      perfilNome: 'Gerente',
      lojas: [loja1],
      limiteDescontoPct: '10.0000',
      cpf: '52998224725',
      senhaProvisoria: true,
      ativo: true,
    });
    expect(r.body.usuario.senhaHash).toBeUndefined();

    const login = await amb
      .http()
      .post('/api/auth/login')
      .send({ codigoEmpresa: emp.codigo, login: 'maria', senha: r.body.senhaProvisoria });
    expect(login.status).toBe(200);
    expect(login.body.trocarSenha).toBe(true);

    const [aud] = await consultar(
      emp.nomeBanco,
      "select depois->>'senhaHash' as hash, usuario_nome from auditoria where entidade = 'usuarios' and acao = 'criar' and registro_id = $1",
      [r.body.usuario.id],
    );
    expect(aud).toEqual({ hash: '***', usuario_nome: 'ADMINISTRADOR' });
  });

  it('valida campos (422) e login/CPF duplicados (409 CONFLITO com o campo)', async () => {
    const invalido = await amb
      .http()
      .post('/api/usuarios')
      .set(bearer(tokenAdmin))
      .send({ nome: '', login: 'com espaco', cpf: '111.111.111-11', lojas: [loja1] });
    expect(invalido.status).toBe(422);
    expect(Object.keys(invalido.body.campos).sort()).toEqual(['cpf', 'login', 'nome', 'perfilId']);

    const dup = await amb
      .http()
      .post('/api/usuarios')
      .set(bearer(tokenAdmin))
      .send({ nome: 'Outra', login: 'MARIA', perfilId: perfilGerente, lojas: [loja1], cpf: '52998224725' });
    expect(dup.status).toBe(409);
    expect(dup.body.codigo).toBe('CONFLITO');
    expect(Object.keys(dup.body.campos).sort()).toEqual(['cpf', 'login']);
  });

  it('exige ao menos uma loja quando a empresa já tem lojas (Master dispensa)', async () => {
    const r = await amb
      .http()
      .post('/api/usuarios')
      .set(bearer(tokenAdmin))
      .send({ nome: 'Sem Loja', login: 'semloja', perfilId: perfilVendedor });
    expect(r.status).toBe(422);
    expect(r.body.campos.lojas).toEqual(['Escolha ao menos uma loja']);
    const master = await amb
      .http()
      .post('/api/usuarios')
      .set(bearer(tokenAdmin))
      .send({ nome: 'Segundo Master', login: 'master2', master: true, senha: 'Provisoria1' });
    expect(master.status).toBe(201);
    expect(master.body.senhaProvisoria).toBeUndefined();
    expect(master.body.usuario.lojas).toEqual([]);
  });

  it('lista com filtros (nome/código, situação, perfil, loja), ordenação e paginação', async () => {
    await criarUsuario(emp.nomeBanco, {
      login: 'vend_a',
      nome: 'ANA VENDEDORA',
      perfil: 'vendedor',
      lojas: [loja2],
    });
    await criarUsuario(emp.nomeBanco, {
      login: 'vend_b',
      nome: 'BRUNO VENDEDOR',
      perfil: 'vendedor',
      lojas: [loja1],
    });
    await consultar(emp.nomeBanco, "update usuarios set ativo = false where login = 'vend_b'");

    const todos = await amb.http().get('/api/usuarios?situacao=todos&tamanho=todos').set(bearer(tokenAdmin));
    expect(todos.body.total).toBe(5);

    const ativos = await amb.http().get('/api/usuarios').set(bearer(tokenAdmin));
    expect(ativos.body.itens.map((u: { login: string }) => u.login)).not.toContain('vend_b');

    const inativos = await amb.http().get('/api/usuarios?situacao=inativos').set(bearer(tokenAdmin));
    expect(inativos.body.itens.map((u: { login: string }) => u.login)).toEqual(['vend_b']);

    const porPerfil = await amb
      .http()
      .get(`/api/usuarios?situacao=todos&perfilId=${perfilVendedor}&ordenar=nome:desc`)
      .set(bearer(tokenAdmin));
    expect(
      porPerfil.body.itens.map((u: { nome: string; perfilNome: string }) => [u.nome, u.perfilNome]),
    ).toEqual([
      ['BRUNO VENDEDOR', 'Vendedor'],
      ['ANA VENDEDORA', 'Vendedor'],
    ]);

    // Masters aparecem em qualquer loja (têm todas).
    const porLoja = await amb.http().get(`/api/usuarios?lojaId=${loja2}`).set(bearer(tokenAdmin));
    expect(porLoja.body.itens.map((u: { login: string }) => u.login).sort()).toEqual([
      'admin',
      'master2',
      'vend_a',
    ]);

    const [maria] = await consultar<{ codigo: number }>(
      emp.nomeBanco,
      "select codigo from usuarios where login = 'maria'",
    );
    const porCodigo = await amb.http().get(`/api/usuarios?nome=${maria!.codigo}`).set(bearer(tokenAdmin));
    expect(porCodigo.body.itens.map((u: { login: string }) => u.login)).toContain('maria');

    const pagina2 = await amb
      .http()
      .get('/api/usuarios?situacao=todos&tamanho=20&pagina=2&ordenar=codigo:asc')
      .set(bearer(tokenAdmin));
    expect(pagina2.body).toMatchObject({ itens: [], total: 5, pagina: 2, tamanho: 20 });

    const ordemInvalida = await amb
      .http()
      .get('/api/usuarios?ordenar=senha_hash:asc')
      .set(bearer(tokenAdmin));
    expect(ordemInvalida.status).toBe(422);
  });

  it('exporta a listagem (ERP 3.1, 1.8) em CSV e xlsx com os mesmos filtros e ordenação, auditado', async () => {
    const csv = await amb
      .http()
      .get(`/api/usuarios/exportar?formato=csv&situacao=todos&perfilId=${perfilVendedor}&ordenar=nome:desc`)
      .set(bearer(tokenAdmin));
    expect(csv.status).toBe(200);
    expect(csv.headers['content-type']).toMatch(/^text\/csv/);
    expect(csv.headers['content-disposition']).toMatch(
      /^attachment; filename="Usuarios_\d{2}_\d{2}_\d{4}_\d{2}_\d{2}\.csv"$/,
    );
    const linhas = csv.text
      .replace(/^\uFEFF/, '')
      .trim()
      .split('\r\n');
    expect(linhas[0]).toBe('Cód.;Nome;Login;Perfil;Último acesso;Ativo');
    expect(linhas.slice(1).map((l) => l.split(';').slice(1, 4).concat(l.split(';')[5]!))).toEqual([
      ['BRUNO VENDEDOR', 'vend_b', 'Vendedor', 'Não'],
      ['ANA VENDEDORA', 'vend_a', 'Vendedor', 'Sim'],
    ]);

    const xlsx = await amb
      .http()
      .get('/api/usuarios/exportar?formato=xlsx')
      .set(bearer(tokenAdmin))
      .buffer(true)
      .parse((res, fim) => {
        const partes: Buffer[] = [];
        res.on('data', (c: Buffer) => partes.push(c));
        res.on('end', () => fim(null, Buffer.concat(partes)));
      });
    expect(xlsx.status).toBe(200);
    expect(xlsx.headers['content-type']).toBe(
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    expect((xlsx.body as Buffer).subarray(0, 2).toString()).toBe('PK');

    const [aud] = await consultar<{ descricao: string; depois: { formato: string; linhas: number } }>(
      emp.nomeBanco,
      "select descricao, depois from auditoria where acao = 'exportar' and entidade = 'usuarios' order by ocorrido_em limit 1",
    );
    expect(aud).toMatchObject({
      descricao: 'Exportação CSV com 2 linha(s)',
      depois: { formato: 'csv', linhas: 2 },
    });

    expect((await amb.http().get('/api/usuarios/exportar?formato=pdf').set(bearer(tokenAdmin))).status).toBe(
      422,
    );

    // usuarios.ver sem relatorios.exportar (não há `usuarios.exportar` no catálogo) → 403.
    const [perfil] = await consultar<{ id: string }>(
      emp.nomeBanco,
      "insert into perfis (nome) values ('SÓ USUÁRIOS') returning id",
    );
    await consultar(
      emp.nomeBanco,
      "insert into perfis_permissoes (perfil_id, permissao) values ($1, 'usuarios.ver')",
      [perfil!.id],
    );
    await criarUsuario(emp.nomeBanco, { login: 'so_ver', perfil: 'vendedor', lojas: [loja1] });
    await consultar(emp.nomeBanco, "update usuarios set perfil_id = $1 where login = 'so_ver'", [perfil!.id]);
    const tokenVer = await amb.entrar(emp.codigo, 'so_ver', SENHA_TESTE);
    expect((await amb.http().get('/api/usuarios').set(bearer(tokenVer))).status).toBe(200);
    const negado = await amb.http().get('/api/usuarios/exportar').set(bearer(tokenVer));
    expect(negado.status).toBe(403);
    expect(negado.body.codigo).toBe('SEM_PERMISSAO');
    await consultar(emp.nomeBanco, "update usuarios set excluido_em = now() where login = 'so_ver'");
  });

  it('altera com versão: 409 CONFLITO_VERSAO com quem alterou; perfil/lojas incrementam permissoes_versao', async () => {
    const [u] = await consultar<{ id: string }>(
      emp.nomeBanco,
      "select id from usuarios where login = 'maria'",
    );
    const atual = await amb.http().get(`/api/usuarios/${u!.id}`).set(bearer(tokenAdmin));
    expect(atual.status).toBe(200);
    const [pvAntes] = await consultar<{ pv: number }>(
      emp.nomeBanco,
      'select permissoes_versao as pv from usuarios where id = $1',
      [u!.id],
    );
    const { id: _id, versao, ...corpo } = atual.body;
    const r = await amb
      .http()
      .put(`/api/usuarios/${u!.id}`)
      .set(bearer(tokenAdmin))
      .send({ ...corpo, versao, telefone: '11999990000', lojas: [loja1, loja2] });
    expect(r.status).toBe(200);
    expect(r.body.usuario.lojas.sort()).toEqual([loja1, loja2].sort());
    expect(r.body.usuario.atualizadoPorNome).toBe('ADMINISTRADOR');
    const [pvDepois] = await consultar<{ pv: number }>(
      emp.nomeBanco,
      'select permissoes_versao as pv from usuarios where id = $1',
      [u!.id],
    );
    expect(pvDepois!.pv).toBe(pvAntes!.pv + 1);

    const conflito = await amb
      .http()
      .put(`/api/usuarios/${u!.id}`)
      .set(bearer(tokenAdmin))
      .send({ ...corpo, versao, telefone: '1' });
    expect(conflito.status).toBe(409);
    expect(conflito.body).toMatchObject({
      codigo: 'CONFLITO_VERSAO',
      detalhes: { alteradoPorNome: 'ADMINISTRADOR' },
    });
    const acoes = await consultar<{ acao: string }>(
      emp.nomeBanco,
      "select acao from auditoria where entidade = 'usuarios' and registro_id = $1 order by ocorrido_em",
      [u!.id],
    );
    // As três auditorias da mesma requisição podem ter o mesmo `ocorrido_em` (a ordem entre elas não é garantida): confere
    // o conjunto, não a ordem (falhava de vez em quando no CI).
    expect(acoes.map((a) => a.acao).sort()).toEqual(['criar', 'editar', 'permissoes_alteradas']);
  });

  it('não deixa sem Master ativo; não deixa alterar o próprio acesso; não exclui a si mesmo', async () => {
    const [admin] = await consultar<{ id: string }>(
      emp.nomeBanco,
      "select id from usuarios where login = 'admin'",
    );
    const [m2] = await consultar<{ id: string }>(
      emp.nomeBanco,
      "select id from usuarios where login = 'master2'",
    );
    const proprio = await amb.http().get(`/api/usuarios/${admin!.id}`).set(bearer(tokenAdmin));
    const { id: _a, versao, ...corpo } = proprio.body;
    const desmarcar = await amb
      .http()
      .put(`/api/usuarios/${admin!.id}`)
      .set(bearer(tokenAdmin))
      .send({ ...corpo, versao, master: false, perfilId: perfilAdministrador });
    expect(desmarcar.status).toBe(403);
    expect(desmarcar.body.mensagem).toContain('próprio perfil');

    expect((await amb.http().delete(`/api/usuarios/${admin!.id}`).set(bearer(tokenAdmin))).status).toBe(422);

    // Com o master2 excluído, o admin vira o último Master: desativá-lo é bloqueado.
    expect((await amb.http().delete(`/api/usuarios/${m2!.id}`).set(bearer(tokenAdmin))).status).toBe(204);
    expect((await amb.http().get(`/api/usuarios/${m2!.id}`).set(bearer(tokenAdmin))).status).toBe(404);
    const atual = await amb.http().get(`/api/usuarios/${admin!.id}`).set(bearer(tokenAdmin));
    const { id: _b, versao: v2, ...c2 } = atual.body;
    const desativar = await amb
      .http()
      .put(`/api/usuarios/${admin!.id}`)
      .set(bearer(tokenAdmin))
      .send({ ...c2, versao: v2, ativo: false });
    expect(desativar.status).toBe(422);
    expect(desativar.body.codigo).toBe('REGRA_NEGOCIO');
    const [aud] = await consultar(
      emp.nomeBanco,
      "select count(*)::int as n from auditoria where entidade = 'usuarios' and acao = 'excluir' and registro_id = $1",
      [m2!.id],
    );
    expect(aud).toEqual({ n: 1 });
  });

  it('Master que deixaria de entrar por totem ou demissão conta como o último; loja excluída não trava o cadastro', async () => {
    const lerUsuario = async (id: string, token = tokenAdmin) => {
      const r = await amb.http().get(`/api/usuarios/${id}`).set(bearer(token));
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      const { id: _id, versao, ...corpo } = r.body;
      return { versao, corpo };
    };
    const gravar = async (id: string, mudar: Record<string, unknown>, token = tokenAdmin) => {
      const { versao, corpo } = await lerUsuario(id, token);
      return amb
        .http()
        .put(`/api/usuarios/${id}`)
        .set(bearer(token))
        .send({ ...corpo, versao, ...mudar });
    };
    const [admin] = await consultar<{ id: string }>(
      emp.nomeBanco,
      "select id from usuarios where login = 'admin'",
    );
    const dia = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
    // Os dois campos que trancam o login entram no "próprio acesso".
    for (const mudar of [{ demissao: dia(-2) }, { demissao: dia(30) }, { totem: true }])
      expect((await gravar(admin!.id, mudar)).status, JSON.stringify(mudar)).toBe(403);
    // O único outro Master é um totem (não entra): o admin não pode sair.
    const outro = await criarUsuario(emp.nomeBanco, { login: 'master_totem', perfil: 'gerente' });
    await consultar(emp.nomeBanco, 'update usuarios set master = true, totem = true where id = $1', [outro]);
    expect((await gravar(admin!.id, { ativo: false })).status).toBe(422);
    // O outro volta a entrar e abre a sessão; o admin já tem a demissão marcada: demitir o outro deixaria a empresa sem ninguém.
    await consultar(emp.nomeBanco, 'update usuarios set totem = false where id = $1', [outro]);
    await consultar(emp.nomeBanco, 'update usuarios set demissao = $2 where id = $1', [admin!.id, dia(30)]);
    const marcada = await gravar(outro, { demissao: dia(60) });
    expect(marcada.status, JSON.stringify(marcada.body)).toBe(422);
    expect(marcada.body.mensagem).toContain('pelo menos um usuário Master');
    // Na ordem inversa também: o admin, com a demissão marcada, não tira o outro de nenhum jeito.
    for (const mudar of [
      { ativo: false },
      { totem: true },
      { demissao: dia(-2) },
      { master: false, perfilId: perfilAdministrador, lojas: [loja1] },
    ])
      expect((await gravar(outro, mudar)).status, JSON.stringify(mudar)).toBe(422);
    expect((await amb.http().delete(`/api/usuarios/${outro}`).set(bearer(tokenAdmin))).status).toBe(422);
    // O Master sozinho com a demissão marcada não a muda, mas a limpa: ninguém mais poderia.
    await consultar(emp.nomeBanco, 'update usuarios set ativo = false where id = $1', [outro]);
    expect((await gravar(admin!.id, { demissao: dia(60) })).status).toBe(403);
    const limpa = await gravar(admin!.id, { demissao: null });
    expect(limpa.status, JSON.stringify(limpa.body)).toBe(200);
    expect(limpa.body.usuario.demissao).toBeNull();
    await consultar(emp.nomeBanco, 'update usuarios set ativo = true where id = $1', [outro]);
    // Sem demissão no admin, a do outro (hoje ou depois) é livre.
    expect((await gravar(outro, { demissao: dia(60) })).status).toBe(200);
    expect((await gravar(outro, { demissao: dia(-2) })).status).toBe(200);
    expect((await amb.http().delete(`/api/usuarios/${outro}`).set(bearer(tokenAdmin))).status).toBe(204);

    // Loja excluída (decisão 259): sai das lojas do usuário, que volta a gravar pelo formulário.
    const antiga = await criarLoja(emp.nomeBanco, 77, 'Loja Antiga');
    const daAntiga = await criarUsuario(emp.nomeBanco, {
      login: 'da_antiga',
      perfil: 'vendedor',
      lojas: [loja1, antiga],
    });
    expect((await amb.http().delete(`/api/lojas/${antiga}`).set(bearer(tokenAdmin))).status).toBe(204);
    const vinculos = await consultar(
      emp.nomeBanco,
      'select loja_id from usuarios_lojas where usuario_id = $1 and excluido_em is null',
      [daAntiga],
    );
    expect(vinculos).toEqual([{ loja_id: loja1 }]);
    // A loja excluída antes desta versão deixou a linha viva: a leitura a ignora.
    await consultar(emp.nomeBanco, 'insert into usuarios_lojas (usuario_id, loja_id) values ($1, $2)', [
      daAntiga,
      antiga,
    ]);
    expect((await lerUsuario(daAntiga)).corpo.lojas).toEqual([loja1]);
    const inativar = await gravar(daAntiga, { ativo: false });
    expect(inativar.status, JSON.stringify(inativar.body)).toBe(200);
  });

  it('a demissão vale no dia da empresa, não no de UTC (decisão 258)', async () => {
    const id = await criarUsuario(emp.nomeBanco, {
      login: 'demitido_fuso',
      perfil: 'gerente',
      lojas: [loja1],
    });
    const [antes] = await consultar<{ fuso_horario: string }>(
      emp.nomeBanco,
      'select fuso_horario from empresa',
    );
    const dia = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
    // Um fuso em que o dia de agora não é o de UTC: o de trás até as 12:00 UTC, o da frente depois.
    const atrasado = new Date().getUTCHours() < 11;
    const entrar = () =>
      amb
        .http()
        .post('/api/auth/login')
        .send({ codigoEmpresa: emp.codigo, login: 'demitido_fuso', senha: SENHA_TESTE });
    const token = await amb.entrar(emp.codigo, 'demitido_fuso', SENHA_TESTE);
    const eu = () => amb.http().get('/api/auth/eu').set(bearer(token));
    try {
      await consultar(emp.nomeBanco, 'update empresa set fuso_horario = $1', [
        atrasado ? 'Etc/GMT+12' : 'Pacific/Kiritimati',
      ]);
      const [hoje, amanha] = atrasado ? [dia(-1), dia(0)] : [dia(1), dia(2)];
      await consultar(emp.nomeBanco, 'update usuarios set demissao = $2 where id = $1', [id, amanha]);
      expect((await entrar()).status).toBe(200);
      expect((await eu()).status).toBe(200);
      await consultar(emp.nomeBanco, 'update usuarios set demissao = $2 where id = $1', [id, hoje]);
      expect((await entrar()).status).toBe(401);
      expect((await eu()).status).toBe(401);
    } finally {
      await consultar(emp.nomeBanco, 'update empresa set fuso_horario = $1', [antes!.fuso_horario]);
    }
  });

  it('quem não é Master não escala: nem perfil com mais permissões, nem lojas que não tem, nem Master', async () => {
    // Gerente não tem usuarios.*: concede usuarios.ver/criar/editar individualmente.
    const gid = await criarUsuario(emp.nomeBanco, { login: 'chefe', perfil: 'gerente', lojas: [loja1] });
    for (const p of ['usuarios.ver', 'usuarios.criar', 'usuarios.editar', 'perfis.ver']) {
      await consultar(
        emp.nomeBanco,
        "insert into usuarios_permissoes (usuario_id, permissao, efeito) values ($1, $2, 'conceder')",
        [gid, p],
      );
    }
    const token = await amb.entrar(emp.codigo, 'chefe', SENHA_TESTE);
    const base = { nome: 'Novo', login: 'novo1', lojas: [loja1] };

    const admin = await amb
      .http()
      .post('/api/usuarios')
      .set(bearer(token))
      .send({ ...base, perfilId: perfilAdministrador });
    expect(admin.status).toBe(403);
    expect(admin.body.detalhes.permissoes.length).toBeGreaterThan(0);

    const outraLoja = await amb
      .http()
      .post('/api/usuarios')
      .set(bearer(token))
      .send({ ...base, perfilId: perfilVendedor, lojas: [loja2] });
    expect(outraLoja.status).toBe(403);

    const master = await amb
      .http()
      .post('/api/usuarios')
      .set(bearer(token))
      .send({ ...base, master: true });
    expect(master.status).toBe(403);

    const ok = await amb
      .http()
      .post('/api/usuarios')
      .set(bearer(token))
      .send({ ...base, perfilId: perfilVendedor });
    expect(ok.status).toBe(201);

    const editar = async (id: string, mudanca: Record<string, unknown>) => {
      const atual = await amb.http().get(`/api/usuarios/${id}`).set(bearer(token));
      const { id: _i, versao, ...corpo } = atual.body;
      return amb
        .http()
        .put(`/api/usuarios/${id}`)
        .set(bearer(token))
        .send({ ...corpo, versao, ...mudanca });
    };
    const editado = await editar(ok.body.usuario.id, { nome: 'Novo Nome' });
    expect(editado.status).toBe(200);

    // Limite de desconto é permissão numérica: não passa do do próprio editor (0% para o chefe).
    const desconto = await editar(ok.body.usuario.id, { limiteDescontoPct: '15.0000' });
    expect(desconto.status).toBe(403);
    expect(desconto.body.campos.limiteDescontoPct).toBeDefined();

    // Usuário com loja que o chefe não enxerga: nada de alterar (e-mail, login, desativar) nem excluir.
    await consultar(emp.nomeBanco, 'insert into usuarios_lojas (usuario_id, loja_id) values ($1, $2)', [
      ok.body.usuario.id,
      loja2,
    ]);
    const outraLojaAlvo = await editar(ok.body.usuario.id, { email: 'eu@atacante.dev' });
    expect(outraLojaAlvo.status).toBe(403);
    expect(outraLojaAlvo.body.detalhes.lojasForaDoSeuAcesso).toBe(true);

    // Usuário com mais permissões (perfil Administrador, não Master) também é intocável para o chefe.
    const poderosoId = await criarUsuario(emp.nomeBanco, {
      login: 'poderoso',
      perfil: 'administrador',
      lojas: [loja1],
    });
    const poderoso = await editar(poderosoId, { email: 'eu@atacante.dev' });
    expect(poderoso.status).toBe(403);
    expect(poderoso.body.detalhes.permissoes.length).toBeGreaterThan(0);
    await consultar(
      emp.nomeBanco,
      "insert into usuarios_permissoes (usuario_id, permissao, efeito) values ($1, 'usuarios.excluir', 'conceder')",
      [gid],
    );
    await consultar(
      emp.nomeBanco,
      'update usuarios set permissoes_versao = permissoes_versao + 1 where id = $1',
      [gid],
    );
    expect((await amb.http().delete(`/api/usuarios/${poderosoId}`).set(bearer(token))).status).toBe(403);
    // O Master pode (e é o único que desbloqueia).
    await consultar(
      emp.nomeBanco,
      "update usuarios set bloqueado_ate = now() + interval '10 minutes' where id = $1",
      [poderosoId],
    );
    expect((await amb.http().post(`/api/usuarios/${poderosoId}/desbloquear`).set(bearer(token))).status).toBe(
      403,
    );
    expect(
      (await amb.http().post(`/api/usuarios/${poderosoId}/desbloquear`).set(bearer(tokenAdmin))).status,
    ).toBe(204);
    const [desbloqueado] = await consultar(
      emp.nomeBanco,
      'select bloqueado_ate from usuarios where id = $1',
      [poderosoId],
    );
    expect(desbloqueado).toEqual({ bloqueado_ate: null });

    const [adm] = await consultar<{ id: string }>(
      emp.nomeBanco,
      "select id from usuarios where login = 'admin'",
    );
    // O Master nem aparece para quem tem lojas restritas (decisão 92); editar com o corpo certo continua 403.
    expect((await amb.http().get(`/api/usuarios/${adm!.id}`).set(bearer(token))).status).toBe(404);
    const adminAtual = await amb.http().get(`/api/usuarios/${adm!.id}`).set(bearer(tokenAdmin));
    const { id: _x, versao: v2, ...c2 } = adminAtual.body;
    const editarMaster = await amb
      .http()
      .put(`/api/usuarios/${adm!.id}`)
      .set(bearer(token))
      .send({ ...c2, versao: v2, nome: 'Hackeado' });
    expect(editarMaster.status).toBe(403);
  });

  it('sem usuarios.criar/editar → 403; perfis.ver é exigida em /perfis', async () => {
    await criarUsuario(emp.nomeBanco, { login: 'vend_c', perfil: 'vendedor', lojas: [loja1] });
    const token = await amb.entrar(emp.codigo, 'vend_c', SENHA_TESTE);
    expect((await amb.http().post('/api/usuarios').set(bearer(token)).send({})).status).toBe(403);
    expect((await amb.http().get('/api/perfis').set(bearer(token))).status).toBe(403);
    expect(
      (await amb.http().put(`/api/usuarios/00000000-0000-7000-8000-000000000000`).set(bearer(token)).send({}))
        .status,
    ).toBe(403);
  });
});

describe('GET /api/usuarios/:id/cracha (F3-B27; decisão 240)', () => {
  it('o conflito com o login de outro vale entre todos os usuários; do que a sessão não vê, só o sinal', async () => {
    const gid = await criarUsuario(emp.nomeBanco, {
      login: 'chefe_cracha',
      perfil: 'gerente',
      lojas: [loja1],
    });
    await consultar(
      emp.nomeBanco,
      "insert into usuarios_permissoes (usuario_id, permissao, efeito) values ($1, 'usuarios.ver', 'conceder')",
      [gid],
    );
    const token = await amb.entrar(emp.codigo, 'chefe_cracha', SENHA_TESTE);
    const alvo = await criarUsuario(emp.nomeBanco, {
      login: 'supervisor_cracha',
      perfil: 'gerente',
      lojas: [loja1],
    });
    const [{ codigo } = { codigo: 0 }] = await consultar<{ codigo: number }>(
      emp.nomeBanco,
      'select codigo from usuarios where id = $1',
      [alvo],
    );
    const cracha = (t: string, id = alvo) => amb.http().get(`/api/usuarios/${id}/cracha`).set(bearer(t));

    const livre = await cracha(token);
    expect(livre.status).toBe(200);
    expect(livre.body).toEqual({ conteudo: `U${codigo}`, conflito: null });

    // O Master com o login "U<código>" (maiúsculas trocadas): a listagem o esconde do chefe, o caixa não.
    const master = await criarUsuario(emp.nomeBanco, {
      login: `U${codigo}`,
      nome: 'MESTRE OCULTO',
      master: true,
    });
    const lista = await amb.http().get(`/api/usuarios?nome=U${codigo}&situacao=todos`).set(bearer(token));
    expect(lista.body.itens.map((u: { id: string }) => u.id)).not.toContain(master);
    const oculto = await cracha(token);
    expect(oculto.status).toBe(200);
    expect(oculto.body).toEqual({ conteudo: `U${codigo}`, conflito: { visivel: false } });
    expect(JSON.stringify(oculto.body)).not.toContain('MESTRE OCULTO');
    // O crachá de quem a sessão não vê: 404, como o detalhe.
    expect((await cracha(token, master)).status).toBe(404);
    // O administrador (Master) vê o outro: o nome e o login no aviso.
    expect((await cracha(tokenAdmin)).body.conflito).toEqual({
      visivel: true,
      nome: 'MESTRE OCULTO',
      login: `U${codigo}`,
    });

    // O usuário só da outra loja, inativo: também conflita (o caixa procura entre todos os não excluídos).
    await consultar(emp.nomeBanco, 'update usuarios set excluido_em = now() where id = $1', [master]);
    const daOutraLoja = await criarUsuario(emp.nomeBanco, {
      login: `u${codigo}`,
      perfil: 'supervisor_caixa',
      lojas: [loja2],
    });
    await consultar(emp.nomeBanco, 'update usuarios set ativo = false where id = $1', [daOutraLoja]);
    expect((await cracha(token)).body.conflito).toEqual({ visivel: false });

    // O da mesma loja, que o chefe vê: o nome e o login.
    await consultar(emp.nomeBanco, 'insert into usuarios_lojas (usuario_id, loja_id) values ($1, $2)', [
      daOutraLoja,
      loja1,
    ]);
    expect((await cracha(token)).body.conflito).toEqual({
      visivel: true,
      nome: `U${codigo}`.toUpperCase(),
      login: `u${codigo}`,
    });

    // O próprio login não é conflito; o excluído também não.
    await consultar(emp.nomeBanco, 'update usuarios set excluido_em = now() where id = $1', [daOutraLoja]);
    await consultar(emp.nomeBanco, 'update usuarios set login = $2 where id = $1', [alvo, `u${codigo}`]);
    expect((await cracha(token)).body.conflito).toBeNull();

    // Sem `usuarios.ver`, 403.
    await criarUsuario(emp.nomeBanco, { login: 'vend_cracha', perfil: 'vendedor', lojas: [loja1] });
    const tokenVendedor = await amb.entrar(emp.codigo, 'vend_cracha', SENHA_TESTE);
    expect((await cracha(tokenVendedor)).status).toBe(403);
  });
});

describe('hash de senha: checagens baratas antes e limite por usuário (decisão 204)', () => {
  it('404/409/422 (inclusive estoque inexistente) não gastam o limite; a 4ª senha gerada no minuto (limite 3) é 429, também ao criar', async () => {
    await criarUsuario(emp.nomeBanco, { login: 'mestre_hash', master: true });
    const token = await amb.entrar(emp.codigo, 'mestre_hash', SENHA_TESTE);
    // O outro administrador da asserção final é deste teste: o `tokenAdmin` do arquivo já gerou senhas em outros
    // testes, e a folga dele no limite dependeria da ordem e do relógio.
    await criarUsuario(emp.nomeBanco, { login: 'outro_adm_hash', master: true });
    const tokenOutroAdm = await amb.entrar(emp.codigo, 'outro_adm_hash', SENHA_TESTE);
    const alvo = await criarUsuario(emp.nomeBanco, {
      login: 'alvo_hash',
      perfil: 'vendedor',
      lojas: [loja1],
    });
    const anterior = process.env.HASH_LIMITE_POR_MINUTO;
    // Lido do ambiente a cada chamada (src/seguranca/senhas.ts).
    process.env.HASH_LIMITE_POR_MINUTO = '3';
    try {
      const inexistente = '00000000-0000-7000-8000-00000000abcd';
      for (let i = 0; i < 5; i++) {
        const r = await amb.http().post(`/api/usuarios/${inexistente}/redefinir-senha`).set(bearer(token));
        expect(r.status).toBe(404);
      }
      for (let i = 0; i < 4; i++) {
        const dup = await amb
          .http()
          .post('/api/usuarios')
          .set(bearer(token))
          .send({ nome: 'Repetido', login: 'admin', perfilId: perfilVendedor, lojas: [loja1] });
        expect(dup.status).toBe(409);
      }
      const semLoja = await amb
        .http()
        .post('/api/usuarios')
        .set(bearer(token))
        .send({ nome: 'Sem loja', login: 'sem_loja_hash', perfilId: perfilVendedor, lojas: [] });
      expect(semLoja.status).toBe(422);
      const lojaInexistente = await amb
        .http()
        .post('/api/usuarios')
        .set(bearer(token))
        .send({ nome: 'Loja X', login: 'loja_x_hash', perfilId: perfilVendedor, lojas: [inexistente] });
      expect(lojaInexistente.status).toBe(422);
      for (let i = 0; i < 3; i++) {
        const estoqueInexistente = await amb
          .http()
          .post('/api/usuarios')
          .set(bearer(token))
          .send({
            nome: 'Estoque X',
            login: 'estoque_x_hash',
            perfilId: perfilVendedor,
            lojas: [loja1],
            estoques: [inexistente],
          });
        expect(estoqueInexistente.status).toBe(422);
        expect(estoqueInexistente.body.campos).toEqual({ estoques: ['Estoque inexistente ou excluído'] });
      }

      const status: number[] = [];
      for (let i = 0; i < 3; i++) {
        status.push(
          (await amb.http().post(`/api/usuarios/${alvo}/redefinir-senha`).set(bearer(token))).status,
        );
      }
      expect(status).toEqual([200, 200, 200]);
      const acima = await amb.http().post(`/api/usuarios/${alvo}/redefinir-senha`).set(bearer(token));
      expect(acima.status).toBe(429);
      expect(acima.body.codigo).toBe('LIMITE_TAXA');
      expect(acima.headers['retry-after']).toBe('60');
      const criar = await amb
        .http()
        .post('/api/usuarios')
        .set(bearer(token))
        .send({ nome: 'Novo Hash', login: 'novo_hash', perfilId: perfilVendedor, lojas: [loja1] });
      expect(criar.status).toBe(429);
      // Nada gravado pelos recusados.
      const criados = await consultar(
        emp.nomeBanco,
        "select login from usuarios where login in ('novo_hash', 'sem_loja_hash', 'loja_x_hash', 'estoque_x_hash')",
      );
      expect(criados).toEqual([]);
      // O limite é de quem pede: o outro administrador da empresa continua redefinindo.
      expect(
        (await amb.http().post(`/api/usuarios/${alvo}/redefinir-senha`).set(bearer(tokenOutroAdm))).status,
      ).toBe(200);
    } finally {
      if (anterior === undefined) delete process.env.HASH_LIMITE_POR_MINUTO;
      else process.env.HASH_LIMITE_POR_MINUTO = anterior;
    }
  });

  it('403 antes do hash, sem gastar o limite: redefinir a senha de quem tem mais acesso e criar com estoque fora dos seus', async () => {
    const gerente = await criarUsuario(emp.nomeBanco, {
      login: 'gerente_hash',
      perfil: 'gerente',
      lojas: [loja1],
    });
    await consultar(
      emp.nomeBanco,
      `insert into usuarios_permissoes (usuario_id, permissao, efeito)
       values ($1, 'usuarios.redefinir_senha', 'conceder'), ($1, 'usuarios.criar', 'conceder')`,
      [gerente],
    );
    // O estoque da loja 2: fora dos estoques permitidos do gerente (só os da loja 1 e os sem loja).
    const [estoqueLoja2] = await consultar<{ estoque_id: string }>(
      emp.nomeBanco,
      'select estoque_id from lojas where id = $1',
      [loja2],
    );
    const token = await amb.entrar(emp.codigo, 'gerente_hash', SENHA_TESTE);
    const [adm] = await consultar<{ id: string }>(
      emp.nomeBanco,
      "select id from usuarios where login = 'admin'",
    );
    const anterior = process.env.HASH_LIMITE_POR_MINUTO;
    process.env.HASH_LIMITE_POR_MINUTO = '1';
    try {
      for (let i = 0; i < 3; i++) {
        const r = await amb.http().post(`/api/usuarios/${adm!.id}/redefinir-senha`).set(bearer(token));
        expect(r.status).toBe(403);
        const criar = await amb
          .http()
          .post('/api/usuarios')
          .set(bearer(token))
          .send({
            nome: 'Estoque alheio',
            login: 'estoque_alheio_hash',
            perfilId: perfilVendedor,
            lojas: [loja1],
            estoques: [estoqueLoja2!.estoque_id],
          });
        expect(criar.status).toBe(403);
        expect(criar.body.mensagem).toContain('seus estoques permitidos');
      }
      // Os 403 não gastaram o limite (1): a do subordinado sai, e a seguinte passa dele.
      const sub = await criarUsuario(emp.nomeBanco, {
        login: 'sub_hash',
        perfil: 'vendedor',
        lojas: [loja1],
      });
      expect((await amb.http().post(`/api/usuarios/${sub}/redefinir-senha`).set(bearer(token))).status).toBe(
        200,
      );
      expect((await amb.http().post(`/api/usuarios/${sub}/redefinir-senha`).set(bearer(token))).status).toBe(
        429,
      );
    } finally {
      if (anterior === undefined) delete process.env.HASH_LIMITE_POR_MINUTO;
      else process.env.HASH_LIMITE_POR_MINUTO = anterior;
    }
  });
});

describe('hash de senha fora do cadastro de usuários: checagens baratas antes (decisão 204)', () => {
  it('pessoa com PIN e forma de pagamento com senha: 404, 409 e 422 ao criar e alterar não gastam o limite', async () => {
    await criarUsuario(emp.nomeBanco, { login: 'mestre_pin_hash', master: true });
    const token = await amb.entrar(emp.codigo, 'mestre_pin_hash', SENHA_TESTE);
    const criadaPessoa = await amb
      .http()
      .post('/api/pessoas')
      .set(bearer(token))
      .send({ nome: 'Cliente Hash', cpfCnpj: '529.982.247-25' });
    expect(criadaPessoa.status).toBe(201);
    const {
      id: idPessoa,
      codigo: _c,
      origem: _o,
      senhaDefinida: _s,
      criadoEm: _cr,
      atualizadoEm: _a,
      atualizadoPorNome: _n,
      ...pessoa
    } = criadaPessoa.body;
    const criadaForma = await amb
      .http()
      .post('/api/formas-pagamento')
      .set(bearer(token))
      .send({
        descricao: 'Forma Hash',
        meioPagamentoFiscal: '99',
        descricaoFiscal: 'Hash',
        lojaIds: [loja1],
      });
    expect(criadaForma.status).toBe(201);
    const {
      id: idForma,
      criadoEm: _fc,
      atualizadoEm: _fa,
      atualizadoPorNome: _fn,
      senhaLiberacaoDefinida: _fs,
      ...forma
    } = criadaForma.body;
    const inexistente = '00000000-0000-7000-8000-00000000abce';
    const putPessoa = (id: string, versao: number) =>
      amb
        .http()
        .put(`/api/pessoas/${id}`)
        .set(bearer(token))
        .send({ ...pessoa, versao, senha: '480297' });
    const putForma = (id: string, versao: number) =>
      amb
        .http()
        .put(`/api/formas-pagamento/${id}`)
        .set(bearer(token))
        .send({ ...forma, versao, senhaLiberacao: 'segredo1' });
    const anterior = process.env.HASH_LIMITE_POR_MINUTO;
    process.env.HASH_LIMITE_POR_MINUTO = '1';
    try {
      for (let i = 0; i < 2; i++) {
        expect((await putPessoa(inexistente, pessoa.versao)).status).toBe(404);
        expect((await putPessoa(idPessoa, pessoa.versao + 7)).status).toBe(409);
        expect((await putForma(inexistente, forma.versao)).status).toBe(404);
        expect((await putForma(idForma, forma.versao + 7)).status).toBe(409);
        const pessoaRepetida = await amb
          .http()
          .post('/api/pessoas')
          .set(bearer(token))
          .send({ nome: 'Outro Hash', cpfCnpj: '529.982.247-25', senha: '480297' });
        expect(pessoaRepetida.status).toBe(409);
        const formaLojaX = await amb
          .http()
          .post('/api/formas-pagamento')
          .set(bearer(token))
          .send({
            descricao: 'Forma X',
            meioPagamentoFiscal: '99',
            descricaoFiscal: 'X',
            lojaIds: [inexistente],
            senhaLiberacao: 'segredo1',
          });
        expect(formaLojaX.status).toBe(422);
      }
      // Nenhum dos recusados gastou o limite (1): o PIN certo sai, e a senha seguinte já passa dele.
      expect((await putPessoa(idPessoa, pessoa.versao)).status).toBe(200);
      const acima = await putForma(idForma, forma.versao);
      expect(acima.status).toBe(429);
      expect(acima.body.codigo).toBe('LIMITE_TAXA');
    } finally {
      if (anterior === undefined) delete process.env.HASH_LIMITE_POR_MINUTO;
      else process.env.HASH_LIMITE_POR_MINUTO = anterior;
    }
  });
});

describe('exportação na hora: admissão por usuário e por empresa (decisão 204)', () => {
  /** Espera até `n` pedidos estarem na fila do semáforo da exportação (o pedido já leu as linhas e passou da admissão). */
  async function aguardarNaFila(n: number) {
    const fim = Date.now() + 15_000;
    while (semaforoExportacao.esperando < n) {
      if (Date.now() > fim)
        throw new Error(`a fila da exportação não chegou a ${n}: ${semaforoExportacao.esperando}`);
      await esperar(20);
    }
  }

  /** As outras rotas de exportação na hora: o relatório do catálogo (`ExportacaoRelatorios.naHora`) e as listagens. */
  const LISTAGENS = [
    '/api/produtos/exportacao?formato=csv',
    '/api/produtos/exportar?formato=csv',
    '/api/pessoas/exportar?formato=csv',
  ];

  it('a 2ª do mesmo usuário e a 3ª da empresa (limite 2) voltam 429 na hora; outra empresa segue; tudo baixa', async () => {
    await criarUsuario(emp.nomeBanco, { login: 'exporta_b', master: true });
    await criarUsuario(emp.nomeBanco, { login: 'exporta_c', master: true });
    const tokenB = await amb.entrar(emp.codigo, 'exporta_b', SENHA_TESTE);
    const tokenC = await amb.entrar(emp.codigo, 'exporta_c', SENHA_TESTE);
    const outra = await amb.criarEmpresa();
    const tokenOutra = await amb.entrar(outra.codigo, 'admin', outra.senha);
    const anterior = process.env.EXPORTACOES_SIMULTANEAS_EMPRESA;
    process.env.EXPORTACOES_SIMULTANEAS_EMPRESA = '2';
    const exportar = (token: string, rota = '/api/usuarios/exportar?formato=csv') =>
      amb.http().get(rota).set(bearer(token)).timeout(10_000);
    // As vagas do processo ocupadas: a exportação admitida lê as linhas e fica esperando a vaga, segurando a admissão.
    const vagas = await Promise.all(
      Array.from({ length: semaforoExportacao.limite }, () => semaforoExportacao.adquirir()),
    );
    const pendentes: Array<PromiseLike<{ status: number }>> = [];
    try {
      pendentes.push(exportar(tokenAdmin).then((r) => r));
      await aguardarNaFila(1);
      const mesma = await exportar(tokenAdmin);
      expect(mesma.status).toBe(429);
      expect(mesma.body).toMatchObject({ codigo: 'LIMITE_TAXA' });
      expect(mesma.body.mensagem).toContain('exportação sua em andamento');
      expect(mesma.headers['retry-after']).toBe('5');
      // A exportação de relatório (catálogo) na hora e as listagens de produtos e pessoas usam a mesma admissão.
      for (const rota of LISTAGENS) {
        const r = await exportar(tokenAdmin, rota);
        expect(r.status, rota).toBe(429);
        expect(r.body.codigo, rota).toBe('LIMITE_TAXA');
        expect(r.headers['retry-after'], rota).toBe('5');
      }

      pendentes.push(exportar(tokenB).then((r) => r));
      await aguardarNaFila(2);
      const terceira = await exportar(tokenC);
      expect(terceira.status).toBe(429);
      expect(terceira.body.mensagem).toContain('exportações da empresa');

      // Outra empresa não conta no limite desta.
      pendentes.push(exportar(tokenOutra).then((r) => r));
      await aguardarNaFila(3);
    } finally {
      for (const liberar of vagas) liberar();
      if (anterior === undefined) delete process.env.EXPORTACOES_SIMULTANEAS_EMPRESA;
      else process.env.EXPORTACOES_SIMULTANEAS_EMPRESA = anterior;
    }
    expect((await Promise.all(pendentes)).map((r) => r.status)).toEqual([200, 200, 200]);
    // Com o arquivo pronto, a admissão volta: o mesmo usuário exporta de novo, e o terceiro também.
    expect((await exportar(tokenAdmin)).status).toBe(200);
    expect((await exportar(tokenC)).status).toBe(200);
    for (const rota of LISTAGENS) expect((await exportar(tokenAdmin, rota)).status, rota).toBe(200);
  });
});
