/**
 * Configurações › Financeiro (Fase 4, F4-B6; ERP 9.7, 10.3.9; README da API › decisão 313): a conta de destino da
 * sangria (a da loja ou sem loja, viva e ativa, nunca a "Caixa – loja"; na empresa, só sem loja; a sem loja só para
 * quem vê todas as lojas), a multa até 2 %, as chaves congeladas depois de ligada a integração e a própria integração
 * (liga com `contas_receber.criar`, não desliga; F4-B15b), o seletor `GET /configuracoes/contas-correntes` e o recibo
 * do seed atualizado só onde ninguém o editou. Critério de pronto: juros de 2 % ao mês, multa de 2 % e o "Cofre – Loja 1" como destino da sangria.
 */
import type { ContaCorrenteConfiguracao, ContaCorrenteDetalhe, ValorConfiguracao } from '@genesis/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TEMPLATES_PADRAO } from '../../src/database/seed/dados/cadastros.js';
import { aplicarSeedEmpresa } from '../../src/database/seed/seed-empresa.js';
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
let admin: string;
let gerente: string;
let loja1: string;
let loja2: string;
let cofre1: ContaCorrenteDetalhe;
let cofre2: ContaCorrenteDetalhe;
let banco: ContaCorrenteDetalhe;
let inativa: ContaCorrenteDetalhe;
let caixaLoja1: string;

const SANGRIA = 'financeiro.conta_destino_sangria';
const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });
const hoje = () => new Date(Date.now() - 3 * 3600_000).toISOString().slice(0, 10);

async function criarConta(corpo: Record<string, unknown>): Promise<ContaCorrenteDetalhe> {
  const r = await amb
    .http()
    .post('/api/contas-correntes')
    .set(bearer(admin))
    .send({ tipo: 'caixa', dataSaldo: hoje(), ...corpo });
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body as ContaCorrenteDetalhe;
}

const gravar = (valores: Record<string, unknown>, lojaId: string | null = null, token = admin) =>
  amb.http().put('/api/configuracoes').set(bearer(token)).send({ lojaId, valores });

const gravado = async (chave: string, lojaId: string | null = null) =>
  (
    await consultar<{ valor: unknown }>(
      emp.nomeBanco,
      `select valor from configuracoes where chave = $1 and excluido_em is null and ${lojaId ? 'loja_id = $2' : 'loja_id is null'}`,
      lojaId ? [chave, lojaId] : [chave],
    )
  )[0]?.valor;

/** O `PUT /contas-correntes/:id` com a conta como está e as mudanças por cima. */
const alterarConta = (c: ContaCorrenteDetalhe, mudancas: Record<string, unknown>) =>
  amb
    .http()
    .put(`/api/contas-correntes/${c.id}`)
    .set(bearer(admin))
    .send({
      versao: c.versao,
      tipo: c.tipo,
      bancoCodigo: c.bancoCodigo,
      descricao: c.descricao,
      saldoInicial: c.saldoInicial,
      dataSaldo: c.dataSaldo,
      lojaId: c.lojaId,
      ativa: c.ativa,
      ...mudancas,
    });

const excluirConta = (c: ContaCorrenteDetalhe) =>
  amb.http().delete(`/api/contas-correntes/${c.id}`).set(bearer(admin));

const contasDoSeletor = async (token: string, lojaId?: string) => {
  const r = await amb
    .http()
    .get(`/api/configuracoes/contas-correntes${lojaId ? `?lojaId=${lojaId}` : ''}`)
    .set(bearer(token));
  return r;
};

beforeAll(async () => {
  amb = await criarAmbiente();
  emp = await amb.criarEmpresa();
  loja1 = await criarLoja(emp.nomeBanco, 1, 'Loja 1');
  loja2 = await criarLoja(emp.nomeBanco, 2, 'Loja 2');
  admin = await amb.entrar(emp.codigo, 'admin', emp.senha);
  await criarUsuario(emp.nomeBanco, { login: 'gerente1', perfil: 'gerente', lojas: [loja1] });
  gerente = await amb.entrar(emp.codigo, 'gerente1', SENHA_TESTE);
  cofre1 = await criarConta({ descricao: 'Cofre – Loja 1', lojaId: loja1 });
  cofre2 = await criarConta({ descricao: 'Cofre – Loja 2', lojaId: loja2 });
  banco = await criarConta({
    descricao: 'Banco X – conta movimento',
    tipo: 'conta_corrente',
    bancoCodigo: '260',
    lojaId: null,
  });
  inativa = await criarConta({ descricao: 'Cofre antigo', lojaId: loja1 });
  const r = await amb.http().put(`/api/contas-correntes/${inativa.id}`).set(bearer(admin)).send({
    versao: inativa.versao,
    tipo: inativa.tipo,
    bancoCodigo: inativa.bancoCodigo,
    descricao: inativa.descricao,
    saldoInicial: inativa.saldoInicial,
    dataSaldo: inativa.dataSaldo,
    lojaId: inativa.lojaId,
    ativa: false,
  });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  // A "Caixa – loja" da Loja 1 (as lojas de teste entram direto no banco, sem ela): a da pós-migração (F4-B5).
  const [caixa] = await consultar<{ id: string }>(
    emp.nomeBanco,
    `insert into contas_correntes (descricao, tipo, loja_id, data_saldo, chave_sistema)
       values ('Caixa – Loja 1', 'caixa', $1::uuid, current_date, 'caixa_loja:' || $1::text) returning id`,
    [loja1],
  );
  caixaLoja1 = caixa!.id;
});

afterAll(async () => {
  await amb?.fechar();
});

describe('conta de destino da sangria (F4-Q3 = D296)', () => {
  it('critério de pronto: juros de 2 % ao mês, multa de 2 % e o "Cofre – Loja 1" como destino na Loja 1', async () => {
    const r1 = await gravar({ 'financeiro.juros_mes_pct': '2', 'financeiro.multa_pct': '2' });
    expect(r1.status, JSON.stringify(r1.body)).toBe(200);
    // O id em maiúsculas vai em minúsculas (a exclusão da conta corrente o procura por texto).
    const r2 = await gravar({ [SANGRIA]: cofre1.id.toUpperCase() }, loja1);
    expect(r2.status, JSON.stringify(r2.body)).toBe(200);
    expect(await gravado(SANGRIA, loja1)).toBe(cofre1.id.toLowerCase());
    const lidas = await amb
      .http()
      .get(`/api/configuracoes?grupos=financeiro&lojaId=${loja1}`)
      .set(bearer(admin));
    const porChave = new Map((lidas.body as ValorConfiguracao[]).map((v) => [v.chave, v]));
    expect(porChave.get(SANGRIA)!.valor).toBe(cofre1.id.toLowerCase());
    expect(await gravado('financeiro.juros_mes_pct')).toBe('2');
    expect(await gravado('financeiro.multa_pct')).toBe('2');
    // A conta vira de uso: a exclusão dela é recusada enquanto é o destino da sangria (F4-B5).
    expect((await amb.http().delete(`/api/contas-correntes/${cofre1.id}`).set(bearer(admin))).status).toBe(
      422,
    );
  });

  it('na loja, aceita a conta sem loja; recusa a de outra loja, a inativa, a "Caixa – loja" e a inexistente', async () => {
    expect((await gravar({ [SANGRIA]: banco.id }, loja2)).status).toBe(200);
    const casos: Array<[string, string]> = [
      [cofre2.id, 'A conta corrente é de outra loja'],
      [inativa.id, 'A conta corrente está inativa'],
      [caixaLoja1, 'A sangria sai da "Caixa – loja"'],
      ['01928f3a-0000-7000-8000-00000000ffff', 'Conta corrente não encontrada'],
    ];
    for (const [id, mensagem] of casos) {
      const r = await gravar({ [SANGRIA]: id }, loja1);
      expect(r.status, id).toBe(422);
      expect(r.body.codigo).toBe('VALIDACAO');
      expect(r.body.campos[SANGRIA][0]).toContain(mensagem);
    }
    // A conta excluída responde como a inexistente.
    const excluida = await criarConta({ descricao: 'Cofre excluído', lojaId: loja1 });
    expect((await amb.http().delete(`/api/contas-correntes/${excluida.id}`).set(bearer(admin))).status).toBe(
      204,
    );
    expect((await gravar({ [SANGRIA]: excluida.id }, loja1)).body.campos[SANGRIA][0]).toBe(
      'Conta corrente não encontrada',
    );
    // O valor anterior ficou (nada gravou) e "Herdar" (nulo) sempre passa.
    expect(await gravado(SANGRIA, loja1)).toBe(cofre1.id.toLowerCase());
    expect((await gravar({ [SANGRIA]: null }, loja2)).status).toBe(200);
    expect(await gravado(SANGRIA, loja2)).toBeUndefined();
  });

  it('na empresa, só a conta sem loja', async () => {
    const r = await gravar({ [SANGRIA]: cofre1.id });
    expect(r.status).toBe(422);
    expect(r.body.campos[SANGRIA][0]).toContain('Na empresa, só uma conta corrente sem loja');
    expect((await gravar({ [SANGRIA]: banco.id })).status).toBe(200);
    expect(await gravado(SANGRIA)).toBe(banco.id);
    expect((await gravar({ [SANGRIA]: null })).status).toBe(200);
  });

  it('o gerente da Loja 1 não usa a conta sem loja (não a vê) nem a da Loja 2; usa a da loja dele', async () => {
    const semLoja = await gravar({ [SANGRIA]: banco.id }, loja1, gerente);
    expect(semLoja.status).toBe(422);
    expect(semLoja.body.campos[SANGRIA][0]).toBe('Conta corrente não encontrada');
    // A loja que ele não vê nem chega à conta: 403.
    expect((await gravar({ [SANGRIA]: cofre2.id }, loja2, gerente)).status).toBe(403);
    expect((await gravar({ [SANGRIA]: cofre1.id }, loja1, gerente)).status).toBe(200);
  });

  it('o seletor lista as contas vivas da loja e as sem loja, sem a "Caixa – loja", com a inativa marcada', async () => {
    const r = await contasDoSeletor(admin, loja1);
    expect(r.status).toBe(200);
    const contas = r.body as ContaCorrenteConfiguracao[];
    const descricoes = contas.map((c) => c.descricao);
    expect(descricoes).toEqual(
      expect.arrayContaining(['Cofre – Loja 1', 'Banco X – conta movimento', 'Cofre antigo']),
    );
    expect(descricoes).not.toContain('Cofre – Loja 2');
    expect(descricoes).not.toContain('Caixa – Loja 1');
    expect(descricoes).not.toContain('Cofre excluído');
    expect(contas.find((c) => c.id === inativa.id)!.ativa).toBe(false);
    expect(contas.find((c) => c.id === banco.id)!.lojaId).toBeNull();
    // Sem a loja: só as sem loja (o caixa interno é de sistema sem loja e pode aparecer; nenhuma de loja).
    const empresa = (await contasDoSeletor(admin)).body as ContaCorrenteConfiguracao[];
    expect(empresa.every((c) => c.lojaId === null)).toBe(true);
    expect(empresa.map((c) => c.id)).toContain(banco.id);
    // O gerente da Loja 1: só as da loja dele; sem a loja, nada; a Loja 2, 403.
    const doGerente = (await contasDoSeletor(gerente, loja1)).body as ContaCorrenteConfiguracao[];
    expect(doGerente.every((c) => c.lojaId === loja1)).toBe(true);
    expect((await contasDoSeletor(gerente)).body).toEqual([]);
    expect((await contasDoSeletor(gerente, loja2)).status).toBe(403);
  });
});

describe('a conta de destino da sangria depois de gravada (as contas correntes, F4-B5)', () => {
  it('a linha que voltou a "Herdar" ou a "nenhuma" e a da loja excluída não seguram a exclusão da conta', async () => {
    // Loja: Personalizar com a conta e depois Herdar (a linha fica com `excluido_em` e o id no valor).
    const daLoja = await criarConta({ descricao: 'Cofre provisório – Loja 1', lojaId: loja1 });
    expect((await gravar({ [SANGRIA]: daLoja.id }, loja1)).status).toBe(200);
    expect((await excluirConta(daLoja)).status).toBe(422);
    expect((await gravar({ [SANGRIA]: null }, loja1)).status).toBe(200);
    const [linha] = await consultar<{ valor: unknown; excluida: boolean }>(
      emp.nomeBanco,
      `select valor, excluido_em is not null as excluida from configuracoes where chave = $1 and loja_id = $2`,
      [SANGRIA, loja1],
    );
    expect(linha).toEqual({ valor: daLoja.id, excluida: true });
    expect((await excluirConta(daLoja)).status).toBe(204);
    // Empresa: a conta e depois "Nenhuma".
    const daEmpresa = await criarConta({ descricao: 'Banco provisório', lojaId: null });
    expect((await gravar({ [SANGRIA]: daEmpresa.id })).status).toBe(200);
    expect((await gravar({ [SANGRIA]: null })).status).toBe(200);
    expect((await excluirConta(daEmpresa)).status).toBe(204);
    // A loja excluída com o "Personalizar" ainda gravado.
    const loja3 = await criarLoja(emp.nomeBanco, 3, 'Loja 3');
    const daLoja3 = await criarConta({ descricao: 'Banco da Loja 3', lojaId: null });
    expect((await gravar({ [SANGRIA]: daLoja3.id }, loja3)).status).toBe(200);
    expect((await excluirConta(daLoja3)).status).toBe(422);
    await consultar(emp.nomeBanco, 'update lojas set excluido_em = now() where id = $1', [loja3]);
    expect((await excluirConta(daLoja3)).status).toBe(204);
  });

  it('a conta da empresa não vai para uma loja nem se inativa; voltando a "nenhuma", vai', async () => {
    const conta = await criarConta({ descricao: 'Banco Y – sangria', lojaId: null });
    expect((await gravar({ [SANGRIA]: conta.id })).status).toBe(200);
    const paraLoja = await alterarConta(conta, { lojaId: loja2 });
    expect(paraLoja.status).toBe(422);
    expect(paraLoja.body.codigo).toBe('REGRA_NEGOCIO');
    expect(paraLoja.body.mensagem).toContain('destino da sangria nas Configurações (Financeiro) da empresa');
    expect(paraLoja.body.campos.lojaId[0]).toContain('só vale uma conta sem loja');
    // Inativar também (mesmo confirmando o saldo).
    const inativar = await alterarConta(conta, { ativa: false, confirmarInativacao: true });
    expect(inativar.status).toBe(422);
    expect(inativar.body.campos.ativa[0]).toContain('não se inativa');
    // Nada gravou.
    const [gravada] = await consultar<{ loja_id: string | null; ativa: boolean }>(
      emp.nomeBanco,
      'select loja_id, ativa from contas_correntes where id = $1',
      [conta.id],
    );
    expect(gravada).toEqual({ loja_id: null, ativa: true });
    expect((await gravar({ [SANGRIA]: null })).status).toBe(200);
    const r = await alterarConta(conta, { lojaId: loja2 });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
  });

  it('a conta de uma loja não vai para outra; vai para "sem loja" e volta', async () => {
    const conta = await criarConta({ descricao: 'Cofre novo – Loja 1', lojaId: loja1 });
    expect((await gravar({ [SANGRIA]: conta.id }, loja1)).status).toBe(200);
    const paraOutra = await alterarConta(conta, { lojaId: loja2 });
    expect(paraOutra.status).toBe(422);
    expect(paraOutra.body.mensagem).toContain('da loja Loja 1');
    expect(paraOutra.body.campos.lojaId[0]).toContain('só vale a conta dessa loja ou sem loja');
    const semLoja = await alterarConta(conta, { lojaId: null });
    expect(semLoja.status, JSON.stringify(semLoja.body)).toBe(200);
    const deVolta = await alterarConta(semLoja.body as ContaCorrenteDetalhe, { lojaId: loja1 });
    expect(deVolta.status, JSON.stringify(deVolta.body)).toBe(200);
    // Outra mudança (a descrição) não confere nada; a inativação, sim.
    const descricao = await alterarConta(deVolta.body as ContaCorrenteDetalhe, {
      descricao: 'Cofre – Loja 1 (novo)',
    });
    expect(descricao.status).toBe(200);
    expect(
      (
        await alterarConta(descricao.body as ContaCorrenteDetalhe, {
          ativa: false,
          confirmarInativacao: true,
        })
      ).status,
    ).toBe(422);
  });
});

describe('multa até 2 % (Código de Defesa do Consumidor)', () => {
  it('2,0001 e 2,9999 recusadas; 2 aceita', async () => {
    for (const v of ['2.0001', '2.9999', '3', '2.5']) {
      const r = await gravar({ 'financeiro.multa_pct': v });
      expect(r.status, v).toBe(422);
      expect(r.body.campos).toHaveProperty('financeiro.multa_pct');
    }
    for (const v of ['2', '2.0000', '1.9999', '0'])
      expect((await gravar({ 'financeiro.multa_pct': v })).status).toBe(200);
    expect((await gravar({ 'financeiro.multa_pct': '2' })).status).toBe(200);
  });
});

describe('chaves congeladas depois de ligada a integração (Padrões do plano da Fase 4)', () => {
  const CONGELADAS = ['financeiro.consolidar_vendas_quitadas', 'financeiro.lanca_quebra_automatica'];

  it('a integração liga com "Contas a receber: Criar", só na empresa, e não desliga (F4-B15b)', async () => {
    // Quem edita as configurações sem criar contas a receber não liga (403), nem por loja (a chave é da empresa).
    const [perfil] = await consultar<{ id: string }>(
      emp.nomeBanco,
      "insert into perfis (nome, descricao, chave_sistema) values ('Só configura', 'teste', 'teste_so_configura') returning id",
    );
    for (const p of ['configuracoes.ver', 'configuracoes.editar'])
      await consultar(emp.nomeBanco, 'insert into perfis_permissoes (perfil_id, permissao) values ($1, $2)', [
        perfil!.id,
        p,
      ]);
    await criarUsuario(emp.nomeBanco, { login: 'configura1', perfil: 'teste_so_configura' });
    const soConfigura = await amb.entrar(emp.codigo, 'configura1', SENHA_TESTE);
    const semCriar = await gravar({ 'financeiro.integracao_ligada': true }, null, soConfigura);
    expect(semCriar.status, JSON.stringify(semCriar.body)).toBe(403);
    expect(semCriar.body.detalhes.permissoes).toEqual(['contas_receber.criar']);
    const porLoja = await gravar({ 'financeiro.integracao_ligada': true }, loja1);
    expect(porLoja.status).toBe(422);
    expect(porLoja.body.campos).toHaveProperty('financeiro.integracao_ligada');
    expect(await gravado('financeiro.integracao_ligada')).toBeUndefined();
    // Desligada, regravar o padrão não faz nada; ligar grava, e regravar `true` passa.
    expect((await gravar({ 'financeiro.integracao_ligada': false })).status).toBe(200);
    const liga = await gravar({ 'financeiro.integracao_ligada': true });
    expect(liga.status, JSON.stringify(liga.body)).toBe(200);
    expect(await gravado('financeiro.integracao_ligada')).toBe(true);
    expect((await gravar({ 'financeiro.integracao_ligada': true })).status).toBe(200);
    // Desligar (o `false` ou a volta ao padrão) é recusado, e nada muda.
    for (const valor of [false, null]) {
      const desliga = await gravar({ 'financeiro.integracao_ligada': valor });
      expect(desliga.status, String(valor)).toBe(422);
      expect(desliga.body.detalhes).toEqual({ codigo: 'INTEGRACAO_NAO_DESLIGA' });
    }
    expect(await gravado('financeiro.integracao_ligada')).toBe(true);
    await consultar(emp.nomeBanco, "delete from configuracoes where chave = 'financeiro.integracao_ligada'");
  });

  it('antes de ligar, mudam; depois, a mudança é recusada (e regravar o mesmo valor passa)', async () => {
    expect(
      (
        await gravar({
          'financeiro.consolidar_vendas_quitadas': 'por_venda',
          'financeiro.lanca_quebra_automatica': false,
        })
      ).status,
    ).toBe(200);
    // A integração ligada direto no banco (a rota é testada acima).
    await consultar(
      emp.nomeBanco,
      "insert into configuracoes (escopo, loja_id, chave, valor) values ('empresa', null, 'financeiro.integracao_ligada', 'true'::jsonb)",
    );
    const r = await gravar({
      'financeiro.consolidar_vendas_quitadas': 'por_sessao',
      'financeiro.lanca_quebra_automatica': true,
      'financeiro.juros_mes_pct': '1',
    });
    expect(r.status).toBe(422);
    expect(r.body.codigo).toBe('REGRA_NEGOCIO');
    expect(r.body.detalhes).toEqual({ codigo: 'CHAVE_CONGELADA_INTEGRACAO', chaves: CONGELADAS });
    expect(Object.keys(r.body.campos).sort()).toEqual(CONGELADAS);
    // Nada gravou (nem os juros, da mesma requisição).
    expect(await gravado('financeiro.consolidar_vendas_quitadas')).toBe('por_venda');
    expect(await gravado('financeiro.juros_mes_pct')).toBe('2');
    // Voltar ao padrão (nulo) também é mudar; regravar o mesmo valor (aqui, o padrão da quebra), não.
    expect((await gravar({ 'financeiro.consolidar_vendas_quitadas': null })).status).toBe(422);
    expect(
      (
        await gravar({
          'financeiro.consolidar_vendas_quitadas': 'por_venda',
          'financeiro.lanca_quebra_automatica': false,
          'financeiro.juros_mes_pct': '1',
        })
      ).status,
    ).toBe(200);
    expect(await gravado('financeiro.juros_mes_pct')).toBe('1');
    // A integração ligada não desliga.
    expect((await gravar({ 'financeiro.integracao_ligada': false })).status).toBe(422);
    await consultar(emp.nomeBanco, "delete from configuracoes where chave = 'financeiro.integracao_ligada'");
  });
});

describe('recibos do seed (F4-B6)', () => {
  const recibo = (tipo: string) =>
    consultar<{ id: string; conteudo: string }>(
      emp.nomeBanco,
      'select id, conteudo from templates_documentos where tipo = $1 and loja_id is null and padrao and excluido_em is null',
      [tipo],
    );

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

  it('o recibo de antes, sem edição, vira o novo; o editado pelo dono fica', async () => {
    const novoReceber = TEMPLATES_PADRAO.find((t) => t.tipo === 'recibo_receber')!;
    const novoPagar = TEMPLATES_PADRAO.find((t) => t.tipo === 'recibo_pagar')!;
    expect((await recibo('recibo_receber'))[0]!.conteudo).toBe(novoReceber.conteudo);
    // Uma empresa de antes do F4-B6: o recibo antigo do seed, e o de pagar editado pelo dono.
    const antigo =
      '<p>Recebemos de {{pessoa.nome}} a quantia de {{baixa.valor}} referente a {{conta.descricao}}.</p>';
    const editado = '<p>Pagamos a {{pessoa.nome}}: {{baixa.valor}}.</p>';
    await consultar(
      emp.nomeBanco,
      "update templates_documentos set conteudo = $1 where tipo = 'recibo_receber'",
      [antigo],
    );
    await consultar(
      emp.nomeBanco,
      "update templates_documentos set conteudo = $1 where tipo = 'recibo_pagar'",
      [editado],
    );
    await reaplicarSeed();
    expect((await recibo('recibo_receber'))[0]!.conteudo).toBe(novoReceber.conteudo);
    expect((await recibo('recibo_pagar'))[0]!.conteudo).toBe(editado);
    expect(novoPagar.conteudo).toContain('{{baixa.conta_corrente}}');
    // Idempotente.
    await reaplicarSeed();
    expect(await recibo('recibo_receber')).toHaveLength(1);
  });
});
