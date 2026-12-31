/**
 * Plano de contas em árvore (Fase 4, F4-B4; ERP 14.8; MD 3.9.1; README da API › decisão 311): as rotas
 * `/planos-contas` com as regras de exclusão (a conta usada numa forma, a de sistema, a com lançamento, a com
 * subcontas), o mover só dentro da mesma raiz com o código refeito só nas contas sem lançamento, o nome igual entre
 * irmãs (409), a restrição por loja, e o seed das subcontas novas do financeiro na empresa que já existia (com o plano
 * mexido pela empresa, e com o código das contas do seed sem chave trocado pelo ERP), idempotente; a loja excluída
 * que sai das contas; a troca do código da sintética que trava as filhas. Critério de pronto: "Despesas › Fixas ›
 * Contador" restrita a uma loja, e a conta da forma "Avarias" não se exclui.
 */
import type { PlanoContasNo } from '@genesis/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { aplicarSeedEmpresa } from '../../src/database/seed/seed-empresa.js';
import { criarConta } from '../../src/financeiro/lancamentos.js';
import type { ContextoEmpresa } from '../../src/tenancy/contexto.js';
import {
  conectar,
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
let contexto: ContextoEmpresa;
let admin: string;
let financeiro: string;
let gerente: string;
let adminId: string;
let loja1: string;
let loja2: string;

const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });

async function arvore(token = admin): Promise<PlanoContasNo[]> {
  const r = await amb.http().get('/api/planos-contas').set(bearer(token));
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body as PlanoContasNo[];
}
const porChave = async (chave: string) => (await arvore()).find((n) => n.chaveSistema === chave)!;
const porNome = async (nome: string) => (await arvore()).find((n) => n.nome === nome)!;

const criar = (corpo: Record<string, unknown>, token = admin) =>
  amb.http().post('/api/planos-contas').set(bearer(token)).send(corpo);

function alterar(no: PlanoContasNo, mudar: Record<string, unknown>, token = admin) {
  return amb
    .http()
    .put(`/api/planos-contas/${no.id}`)
    .set(bearer(token))
    .send({
      versao: no.versao,
      codigo: no.codigo,
      nome: no.nome,
      natureza: no.natureza,
      ativo: no.ativo,
      lojaIds: no.lojaIds,
      ...mudar,
    });
}

const mover = (no: PlanoContasNo, paiId: string, token = admin) =>
  amb.http().post(`/api/planos-contas/${no.id}/mover`).set(bearer(token)).send({ versao: no.versao, paiId });

const reordenar = (paiId: string, itens: readonly PlanoContasNo[], token = admin) =>
  amb
    .http()
    .post('/api/planos-contas/reordenar')
    .set(bearer(token))
    .send({ paiId, itens: itens.map((i) => ({ id: i.id, versao: i.versao })) });

const excluir = (id: string, token = admin) =>
  amb.http().delete(`/api/planos-contas/${id}`).set(bearer(token));

/** Uma conta a pagar manual neste plano (o lançamento que congela o código e impede a exclusão). */
async function lancar(planoContasId: string): Promise<void> {
  const [p] = await consultar<{ id: string }>(
    emp.nomeBanco,
    "insert into pessoas (nome, tipo) values ('Fornecedor do plano', 'PJ') returning id",
  );
  await amb.servicos.tenancy.executarNaEmpresa(contexto, () =>
    amb.servicos.tenancy.cx().transacao(
      (tx) =>
        criarConta(
          tx,
          { auditoria: amb.servicos.auditoria, origem: { origem: 'erp', usuarioId: adminId } },
          {
            tipo: 'pagar',
            origem: 'manual',
            pessoaId: p!.id,
            descricao: 'Honorários',
            lojaId: loja1,
            planoContasId,
            dataLancamento: '2026-12-01',
            competencia: '2026-12-01',
            parcelas: [{ vencimento: '2027-01-10', valor: '350.00' }],
          },
        ),
      { travaVersao: true },
    ),
  );
}

/** O seed de novo, como a pós-migração de cada implantação (sem as referências). */
async function reaplicarSeed(): Promise<void> {
  const c = await conectar(emp.nomeBanco);
  try {
    await c.query('begin');
    await c.query('select fn_trava_versao()');
    await aplicarSeedEmpresa(c, {
      codigo: emp.codigo,
      razaoSocial: 'x',
      nomeFantasia: null,
      cnpj: '00000000000000',
      email: null,
      regime: 'simples_nacional',
    });
    await c.query('commit');
  } finally {
    await c.end();
  }
}

beforeAll(async () => {
  amb = await criarAmbiente();
  emp = await amb.criarEmpresa();
  contexto = amb.servicos.resolvedor.contexto((await amb.servicos.resolvedor.porCodigo(emp.codigo))!);
  loja1 = await criarLoja(emp.nomeBanco, 1, 'Loja 1');
  loja2 = await criarLoja(emp.nomeBanco, 2, 'Loja 2');
  admin = await amb.entrar(emp.codigo, 'admin', emp.senha);
  adminId = (
    await consultar<{ id: string }>(emp.nomeBanco, "select id from usuarios where login = 'admin'")
  )[0]!.id;
  await criarUsuario(emp.nomeBanco, { login: 'financeiro2', perfil: 'financeiro', lojas: [loja2] });
  financeiro = await amb.entrar(emp.codigo, 'financeiro2', SENHA_TESTE);
  await criarUsuario(emp.nomeBanco, { login: 'gerente', perfil: 'gerente', lojas: [loja1, loja2] });
  gerente = await amb.entrar(emp.codigo, 'gerente', SENHA_TESTE);
});

afterAll(async () => {
  await amb?.fechar();
});

describe('seed do plano de contas (MD 7.5; F4-B4)', () => {
  it('a empresa nova já tem as quatro subcontas do financeiro, nos códigos do seed', async () => {
    const nos = await arvore();
    const ver = (chave: string) => {
      const n = nos.find((x) => x.chaveSistema === chave)!;
      return {
        codigo: n.codigo,
        tipo: n.tipo,
        natureza: n.natureza,
        pai: nos.find((p) => p.id === n.paiId)!.codigo,
      };
    };
    expect(ver('devolucoes_vendas')).toEqual({
      codigo: '1.01.004',
      tipo: 'receita',
      natureza: 'analitica',
      pai: '1.01',
    });
    expect(ver('descontos_obtidos')).toEqual({
      codigo: '1.02.003',
      tipo: 'receita',
      natureza: 'analitica',
      pai: '1.02',
    });
    expect(ver('descontos_concedidos')).toEqual({
      codigo: '2.04.003',
      tipo: 'despesa',
      natureza: 'analitica',
      pai: '2.04',
    });
    expect(ver('creditos_clientes')).toEqual({
      codigo: '3.02',
      tipo: 'passivo',
      natureza: 'analitica',
      pai: '3',
    });
    // As raízes no nível 1, as do seed sem lançamento; "Vendas PDV" é a das formas do seed (em uso).
    expect(nos.filter((n) => n.nivel === 1).map((n) => n.chaveSistema)).toEqual(
      expect.arrayContaining(['receitas', 'despesas', 'valores_a_repassar']),
    );
    const vendasPdv = nos.find((n) => n.chaveSistema === 'vendas_pdv')!;
    expect(vendasPdv).toMatchObject({ nivel: 3, emUso: true, comLancamento: false });
  });

  it('na empresa de antes do F4-B4, com o plano mexido: adota a irmã de mesmo nome, contorna o código ocupado e cai na raiz sem o pai', async () => {
    // Volta a empresa ao plano de antes: sem as quatro (nenhuma tem lançamento ainda).
    await consultar(
      emp.nomeBanco,
      `delete from planos_contas
        where chave_sistema in ('devolucoes_vendas','descontos_obtidos','descontos_concedidos','creditos_clientes')`,
    );
    expect((await arvore()).filter((n) => n.chaveSistema === 'descontos_obtidos')).toEqual([]);
    // A empresa criou "Descontos obtidos" à mão em Outras receitas; ocupou o 1.01.004 com outra conta; e excluiu a
    // "Despesas financeiras" (2.04) depois de mover as filhas.
    await consultar(
      emp.nomeBanco,
      `insert into planos_contas (codigo, nome, tipo, natureza, pai_id, ordem)
       select '1.02.009', 'Descontos obtidos', 'receita', 'analitica', id, 99 from planos_contas where codigo = '1.02'`,
    );
    await consultar(
      emp.nomeBanco,
      `insert into planos_contas (codigo, nome, tipo, natureza, pai_id, ordem)
       select '1.01.004', 'Vendas no atacado', 'receita', 'analitica', id, 99 from planos_contas where codigo = '1.01'`,
    );
    await consultar(
      emp.nomeBanco,
      `update planos_contas set pai_id = (select id from planos_contas where chave_sistema = 'despesas')
        where pai_id = (select id from planos_contas where codigo = '2.04')`,
    );
    await consultar(emp.nomeBanco, "update planos_contas set excluido_em = now() where codigo = '2.04'");

    await reaplicarSeed();
    const nos = await arvore();
    const ver = (chave: string) => {
      const n = nos.find((x) => x.chaveSistema === chave)!;
      return { codigo: n.codigo, nome: n.nome, pai: nos.find((p) => p.id === n.paiId)!.codigo };
    };
    expect(ver('descontos_obtidos')).toEqual({ codigo: '1.02.009', nome: 'Descontos obtidos', pai: '1.02' });
    expect(ver('devolucoes_vendas')).toEqual({
      codigo: '1.01.005',
      nome: 'Devoluções de vendas',
      pai: '1.01',
    });
    const concedidos = ver('descontos_concedidos');
    expect(concedidos.pai).toBe('2');
    expect(concedidos.codigo).toMatch(/^2\.\d{2}$/);
    expect(ver('creditos_clientes')).toEqual({ codigo: '3.02', nome: 'Créditos de clientes', pai: '3' });

    // Idempotente: de novo, nada muda.
    await reaplicarSeed();
    const depois = await arvore();
    expect(depois.map((n) => [n.id, n.codigo, n.versao]).sort()).toEqual(
      nos.map((n) => [n.id, n.codigo, n.versao]).sort(),
    );
  });

  it('a conta do seed sem chave com o código trocado ou movida pelo ERP não volta na implantação seguinte', async () => {
    // "Aluguel" muda de código à mão; "Energia" vai para dentro de uma sintética nova; e "Despesas fixas" muda de
    // código, levando as filhas: todo o 2.02.x do seed fica livre.
    const aluguel = (await arvore()).find((n) => n.codigo === '2.02.001')!;
    expect(aluguel.nome).toBe('Aluguel');
    const r1 = await alterar(aluguel, { codigo: '2.02.010' });
    expect(r1.status, JSON.stringify(r1.body)).toBe(200);
    const fixasSeed = (await arvore()).find((n) => n.codigo === '2.02')!;
    const consumo = await criar({ paiId: fixasSeed.id, nome: 'Contas de consumo', natureza: 'sintetica' });
    expect(consumo.status, JSON.stringify(consumo.body)).toBe(201);
    const r2 = await mover(await porNome('Energia'), consumo.body.id);
    expect(r2.status, JSON.stringify(r2.body)).toBe(200);
    expect(r2.body.codigo.startsWith(`${consumo.body.codigo}.`)).toBe(true);
    const atual = await arvore();
    const codigoNovo = ['2.09', '2.08', '2.07'].find((c) => !atual.some((n) => n.codigo === c))!;
    const r3 = await alterar(
      (await arvore()).find((n) => n.codigo === '2.02')!,
      { codigo: codigoNovo },
    );
    expect(r3.status, JSON.stringify(r3.body)).toBe(200);
    const antes = await arvore();
    expect(antes.some((n) => n.codigo.startsWith('2.02'))).toBe(false);

    // Antes, o seed punha "Despesas fixas" de novo sob a raiz pelo código livre e batia no nome (a migração da
    // empresa falhava); agora não insere nada.
    await reaplicarSeed();
    const depois = await arvore();
    expect(depois.map((n) => [n.id, n.codigo, n.versao]).sort()).toEqual(
      antes.map((n) => [n.id, n.codigo, n.versao]).sort(),
    );
    for (const nome of ['Despesas fixas', 'Aluguel', 'Energia', 'Água', 'Pró-labore'])
      expect(depois.filter((n) => n.nome === nome)).toHaveLength(1);
  });
});

describe('rotas /planos-contas (ERP 14.8)', () => {
  it('pronto: "Despesas › Fixas › Contador" restrita a uma loja', async () => {
    const despesas = await porChave('despesas');
    const fixas = await criar({ paiId: despesas.id, nome: 'Fixas', natureza: 'sintetica' });
    expect(fixas.status, JSON.stringify(fixas.body)).toBe(201);
    expect(fixas.body).toMatchObject({ tipo: 'despesa', natureza: 'sintetica', nivel: 2, lojaIds: [] });
    expect(fixas.body.codigo).toMatch(/^2\.\d{2}$/);
    const contador = await criar({
      paiId: fixas.body.id,
      nome: 'Contador',
      natureza: 'analitica',
      lojaIds: [loja1],
    });
    expect(contador.status, JSON.stringify(contador.body)).toBe(201);
    expect(contador.body).toMatchObject({
      codigo: `${fixas.body.codigo}.001`,
      tipo: 'despesa',
      nivel: 3,
      lojaIds: [loja1],
      comLancamento: false,
    });
    const aud = await consultar<{ acao: string }>(
      emp.nomeBanco,
      "select acao from auditoria where entidade = 'planos_contas' and registro_id = $1",
      [contador.body.id],
    );
    expect(aud.map((a) => a.acao)).toEqual(['criar']);
  });

  it('o código editado respeita o prefixo do pai e é único; o nome igual entre irmãs dá 409', async () => {
    const fixas = await porNome('Fixas');
    const fora = await criar({
      paiId: fixas.id,
      nome: 'Aluguel do depósito',
      natureza: 'analitica',
      codigo: '2.99.001',
    });
    expect(fora.status).toBe(422);
    expect(fora.body.campos.codigo[0]).toMatch(/^Use /);
    const ok = await criar({
      paiId: fixas.id,
      nome: 'Aluguel do depósito',
      natureza: 'analitica',
      codigo: `${fixas.codigo}.050`,
    });
    expect(ok.status, JSON.stringify(ok.body)).toBe(201);
    const repetido = await criar({
      paiId: fixas.id,
      nome: 'Outra',
      natureza: 'analitica',
      codigo: `${fixas.codigo}.050`,
    });
    expect(repetido.status).toBe(409);
    expect(repetido.body.campos).toHaveProperty('codigo');
    const mesmoNome = await criar({ paiId: fixas.id, nome: 'CONTADOR', natureza: 'analitica' });
    expect(mesmoNome.status).toBe(409);
    expect(mesmoNome.body.campos.nome[0]).toMatch(/mesmo nome|este nome/);
    // Renomear para o nome de uma irmã também.
    const r = await alterar(await porNome('Aluguel do depósito'), { nome: 'Contador' });
    expect(r.status).toBe(409);
  });

  it('só a sintética recebe subcontas; a analítica com lançamento não vira sintética', async () => {
    const contador = await porNome('Contador');
    const filha = await criar({ paiId: contador.id, nome: 'Folha', natureza: 'analitica' });
    expect(filha.status).toBe(422);
    expect(filha.body.mensagem).toMatch(/analítica/);
    await lancar(contador.id);
    const comLanc = await porNome('Contador');
    expect(comLanc.comLancamento).toBe(true);
    const sintetica = await alterar(comLanc, { natureza: 'sintetica' });
    expect(sintetica.status).toBe(422);
    expect(sintetica.body.campos.natureza[0]).toMatch(/lançamentos/);
    // O código da conta com lançamento não muda mais à mão.
    const codigo = await alterar(comLanc, { codigo: comLanc.codigo.replace(/\d+$/, '077') });
    expect(codigo.status).toBe(422);
    expect(codigo.body.campos.codigo[0]).toMatch(/lançamentos/);
  });

  it('mover só dentro da mesma raiz; o código se refaz só na conta sem lançamento', async () => {
    const receitas = await porChave('receitas');
    const contador = await porNome('Contador');
    const entreRaizes = await mover(contador, receitas.id);
    expect(entreRaizes.status).toBe(422);
    expect(entreRaizes.body.mensagem).toMatch(/não troca de raiz/);

    const despesas = await porChave('despesas');
    const variaveis = (await arvore()).find((n) => n.codigo === '2.03')!;
    // Sem lançamento: o código vem da posição nova.
    const aluguel = await porNome('Aluguel do depósito');
    const movida = await mover(aluguel, variaveis.id);
    expect(movida.status, JSON.stringify(movida.body)).toBe(200);
    expect(movida.body.paiId).toBe(variaveis.id);
    expect(movida.body.codigo).toMatch(/^2\.03\.\d{3}$/);
    // Com lançamento: muda de pai e fica com o código.
    const comLanc = await mover(contador, despesas.id);
    expect(comLanc.status, JSON.stringify(comLanc.body)).toBe(200);
    expect(comLanc.body).toMatchObject({ paiId: despesas.id, codigo: contador.codigo, nivel: 2 });
    // Para dentro de si mesma: recusado.
    const fixas = await porNome('Fixas');
    const sub = await criar({ paiId: fixas.id, nome: 'Sub', natureza: 'sintetica' });
    const ciclo = await mover(await porNome('Fixas'), sub.body.id);
    expect(ciclo.status).toBe(422);
  });

  it('a sintética movida leva as filhas sem lançamento para o prefixo novo', async () => {
    const sub = await porNome('Sub');
    const neta = await criar({ paiId: sub.id, nome: 'Neta', natureza: 'analitica' });
    expect(neta.body.codigo).toBe(`${sub.codigo}.001`);
    const variaveis = (await arvore()).find((n) => n.codigo === '2.03')!;
    const r = await mover(sub, variaveis.id);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const depois = await porNome('Neta');
    expect(depois.codigo).toBe(`${r.body.codigo}.001`);
    expect(r.body.codigo.startsWith('2.03.')).toBe(true);
  });

  it('o código novo da sintética espera o primeiro lançamento ainda aberto de uma filha (trava a subárvore)', async () => {
    const despesas = await porChave('despesas');
    const corrida = await criar({ paiId: despesas.id, nome: 'Corrida', natureza: 'sintetica' });
    expect(corrida.status, JSON.stringify(corrida.body)).toBe(201);
    const filha = await criar({ paiId: corrida.body.id, nome: 'Filha da corrida', natureza: 'analitica' });
    expect(filha.status, JSON.stringify(filha.body)).toBe(201);
    // A FK do lançamento novo, ainda sem commit, prende a filha com `for key share`.
    const c = await conectar(emp.nomeBanco);
    try {
      await c.query('begin');
      await c.query('select 1 from planos_contas where id = $1 for key share', [filha.body.id]);
      const nos = await arvore();
      const livre = ['2.96', '2.95', '2.94'].find((x) => !nos.some((n) => n.codigo === x))!;
      let terminou = false;
      const pedido = alterar(corrida.body as PlanoContasNo, { codigo: livre }).then((r) => {
        terminou = true;
        return r;
      });
      await new Promise((ok) => setTimeout(ok, 700));
      expect(terminou).toBe(false);
      await c.query('rollback');
      const r = await pedido;
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      expect((await porNome('Filha da corrida')).codigo).toBe(`${livre}.001`);
    } finally {
      await c.end();
    }
  });

  it('a conta de sistema, a com lançamento, a com subcontas e a usada numa forma não se excluem', async () => {
    // A forma "Avarias" usa a "Avarias e perdas" (de sistema).
    const avarias = await porChave('avarias_perdas');
    expect(avarias.emUso).toBe(true);
    const r1 = await excluir(avarias.id);
    expect(r1.status).toBe(422);
    expect(r1.body.mensagem).toMatch(/automações/);

    const comLanc = await excluir((await porNome('Contador')).id);
    expect(comLanc.status).toBe(422);
    expect(comLanc.body.mensagem).toMatch(/inative/);

    const variaveis = (await arvore()).find((n) => n.codigo === '2.03')!;
    const comFilhas = await excluir(variaveis.id);
    expect(comFilhas.status).toBe(422);
    expect(comFilhas.body.mensagem).toMatch(/subcontas/);

    // Uma conta da empresa usada como plano de uma forma.
    const brindes = await criar({ paiId: variaveis.id, nome: 'Brindes', natureza: 'analitica' });
    await consultar(
      emp.nomeBanco,
      "update formas_pagamento set plano_contas_id = $1 where descricao = 'Baixas de utilização em loja'",
      [brindes.body.id],
    );
    const usada = await excluir(brindes.body.id);
    expect(usada.status).toBe(422);
    expect(usada.body.mensagem).toMatch(/"Baixas de utilização em loja"/);
    // A analítica usada numa forma também não vira sintética.
    const n = await alterar(await porNome('Brindes'), { natureza: 'sintetica' });
    expect(n.status).toBe(422);

    // A sem nada se exclui (e a auditoria fica).
    const livre = await criar({ paiId: variaveis.id, nome: 'Temporária', natureza: 'analitica' });
    const ok = await excluir(livre.body.id);
    expect(ok.status).toBe(204);
    expect((await arvore()).some((x) => x.id === livre.body.id)).toBe(false);
  });

  it('as raízes são fixas; a de sistema não se inativa', async () => {
    const receitas = await porChave('receitas');
    expect((await alterar(receitas, { natureza: 'analitica' })).status).toBe(422);
    expect((await excluir(receitas.id)).status).toBe(422);
    const renomeada = await alterar(receitas, { nome: 'Receitas da Ice Beer' });
    expect(renomeada.status, JSON.stringify(renomeada.body)).toBe(200);
    const pdv = await porChave('vendas_pdv');
    expect((await alterar(pdv, { ativo: false })).status).toBe(422);
    const fretes = (await arvore()).find((n) => n.nome === 'Fretes')!;
    const inativa = await alterar(fretes, { ativo: false });
    expect(inativa.status).toBe(200);
    expect(inativa.body.ativo).toBe(false);
  });

  it('a restrição por loja: troca os vínculos; quem não tem a loja da conta não a muda', async () => {
    const contador = await porNome('Contador');
    const duas = await alterar(contador, { lojaIds: [loja1, loja2] });
    expect(duas.status, JSON.stringify(duas.body)).toBe(200);
    expect([...duas.body.lojaIds].sort()).toEqual([loja1, loja2].sort());
    const so2 = await alterar(duas.body, { lojaIds: [loja2] });
    expect(so2.body.lojaIds).toEqual([loja2]);
    const vinculos = await consultar<{ n: number }>(
      emp.nomeBanco,
      'select count(*)::int as n from planos_contas_lojas where plano_contas_id = $1 and excluido_em is null',
      [contador.id],
    );
    expect(vinculos[0]!.n).toBe(1);
    // Quem só tem a loja 2 não põe a loja 1, nem tira a restrição da conta que vale na loja 1.
    const aluguel = await porNome('Aluguel do depósito');
    expect((await alterar(aluguel, { lojaIds: [loja1] }, financeiro)).status).toBe(403);
    const soLoja1 = await alterar(aluguel, { lojaIds: [loja1] });
    expect(soLoja1.status).toBe(200);
    expect((await alterar(soLoja1.body, { lojaIds: [] }, financeiro)).status).toBe(403);
    // Nem edita a conta que vale numa loja fora do acesso (como nas formas de pagamento); a sem restrição, sim.
    expect((await alterar(soLoja1.body, { nome: 'Aluguel do depósito central' }, financeiro)).status).toBe(
      403,
    );
    const fretes = (await arvore()).find((n) => n.nome === 'Fretes')!;
    const r = await alterar(fretes, { lojaIds: [loja2] }, financeiro);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
  });

  it('quem não tem a loja da conta também não a move, não a reordena e não refaz o código dela pela sintética', async () => {
    // "Aluguel do depósito" (em Despesas variáveis) vale só na loja 1; o "financeiro2" só tem a loja 2.
    const aluguel = await porNome('Aluguel do depósito');
    expect(aluguel.lojaIds).toEqual([loja1]);
    const fixas = await porNome('Fixas');
    const movida = await mover(aluguel, fixas.id, financeiro);
    expect(movida.status, JSON.stringify(movida.body)).toBe(403);
    expect((await porNome('Aluguel do depósito')).paiId).toBe(aluguel.paiId);

    const variaveis = (await arvore()).find((n) => n.codigo === '2.03')!;
    const irmas = (await arvore()).filter((n) => n.paiId === variaveis.id).sort((a, b) => b.ordem - a.ordem);
    const ordens = () =>
      arvore().then((nos) =>
        nos
          .filter((n) => n.paiId === variaveis.id)
          .map((n) => [n.id, n.ordem])
          .sort(),
      );
    const ordensAntes = await ordens();
    expect((await reordenar(variaveis.id, irmas, financeiro)).status).toBe(403);
    expect(await ordens()).toEqual(ordensAntes);

    // O código novo da sintética desceria para "Aluguel do depósito": barra a troca toda.
    const livre = ['2.98', '2.97'].find((c) => !irmas.some((n) => n.codigo === c))!;
    const recod = await alterar(variaveis, { codigo: livre }, financeiro);
    expect(recod.status, JSON.stringify(recod.body)).toBe(403);
    expect((await arvore()).find((n) => n.id === variaveis.id)!.codigo).toBe('2.03');
    // Quem tem as lojas move normalmente (e a conta volta ao lugar).
    const ok = await mover(aluguel, fixas.id);
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    const volta = await mover(ok.body, variaveis.id);
    expect(volta.status, JSON.stringify(volta.body)).toBe(200);
  });

  it('a loja excluída sai das contas: a que só valia nela fica inativa, e a outra segue editável pelo restrito', async () => {
    const loja3 = await criarLoja(emp.nomeBanco, 3, 'Loja 3');
    const fixas = await porNome('Fixas');
    const so3 = await criar({
      paiId: fixas.id,
      nome: 'Só na loja 3',
      natureza: 'analitica',
      lojaIds: [loja3],
    });
    expect(so3.status, JSON.stringify(so3.body)).toBe(201);
    const duas = await criar({
      paiId: fixas.id,
      nome: 'Lojas 2 e 3',
      natureza: 'analitica',
      lojaIds: [loja2, loja3],
    });
    expect(duas.status, JSON.stringify(duas.body)).toBe(201);
    expect((await amb.http().delete(`/api/lojas/${loja3}`).set(bearer(admin))).status).toBe(204);

    const inativa = await porNome('Só na loja 3');
    expect(inativa).toMatchObject({ ativo: false, lojaIds: [] });
    const aud = await consultar<{ descricao: string }>(
      emp.nomeBanco,
      "select descricao from auditoria where entidade = 'planos_contas' and registro_id = $1 and acao = 'editar'",
      [inativa.id],
    );
    expect(aud.map((a) => a.descricao)).toEqual(['Inativada com a exclusão da loja, a única em que valia.']);
    const restante = await porNome('Lojas 2 e 3');
    expect(restante).toMatchObject({ ativo: true, lojaIds: [loja2] });
    // A loja 3 apagada não é mais "loja oculta" para quem só tem a loja 2.
    const renomeada = await alterar(restante, { nome: 'Loja 2 (era 2 e 3)' }, financeiro);
    expect(renomeada.status, JSON.stringify(renomeada.body)).toBe(200);
    expect((await excluir(renomeada.body.id, financeiro)).status).toBe(204);
  });

  it('reordenar as irmãs com a versão de cada uma (409 com a versão velha)', async () => {
    const variaveis = (await arvore()).find((n) => n.codigo === '2.03')!;
    const irmas = (await arvore()).filter((n) => n.paiId === variaveis.id).sort((a, b) => b.ordem - a.ordem);
    const r = await amb
      .http()
      .post('/api/planos-contas/reordenar')
      .set(bearer(admin))
      .send({ paiId: variaveis.id, itens: irmas.map((i) => ({ id: i.id, versao: i.versao })) });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const depois = (r.body as PlanoContasNo[])
      .filter((n) => n.paiId === variaveis.id)
      .sort((a, b) => a.ordem - b.ordem);
    expect(depois.map((n) => n.id)).toEqual(irmas.map((i) => i.id));
    // O código não muda ao reordenar.
    expect(depois.map((n) => n.codigo).sort()).toEqual(irmas.map((i) => i.codigo).sort());
    const velha = await amb
      .http()
      .post('/api/planos-contas/reordenar')
      .set(bearer(admin))
      .send({ paiId: variaveis.id, itens: irmas.map((i) => ({ id: i.id, versao: i.versao })) });
    expect(velha.status).toBe(409);
  });

  it('sem plano_contas.editar não grava (o gerente do seed não tem o plano de contas)', async () => {
    const despesas = await porChave('despesas');
    const r = await criar({ paiId: despesas.id, nome: 'Do gerente', natureza: 'analitica' }, gerente);
    expect(r.status).toBe(403);
  });
});
