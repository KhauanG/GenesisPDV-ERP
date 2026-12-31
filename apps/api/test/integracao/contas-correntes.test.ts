/**
 * Contas correntes (Fase 4, F4-B5; ERP 14.7; MD 3.9.2, 3.9.3; README da API › decisão 312): o cadastro com a descrição
 * única, o banco fora do caixa, a exclusão só sem movimento e a inativação com saldo que pede confirmação; a conta de
 * sistema; o extrato com o saldo anterior e os movimentos antes da `data_saldo` marcados; o lançamento manual (a data
 * futura recusada) e a transferência; a "Caixa – loja" criada pela pós-migração na loja que não a tem, idempotente; a
 * visibilidade por loja (a conta de outra loja some e dá 403, também na alteração e na exclusão; a sem loja só para quem
 * vê todas; a outra conta da transferência que ele não vê sai do extrato sem o id e o nome); o plano do lançamento
 * permitido na loja da conta (`planos_contas_lojas`); a exclusão recusada na conta prevista de uma conta a pagar e na
 * corrida com a forma de pagamento que passa a apontar para ela; a forma de dinheiro sem conta corrente; e a tabela
 * completa de bancos. Critério de pronto: "Banco X – conta movimento", "Cofre – Loja 1"
 * e "Adquirente Y", a tarifa do mês e a transferência do cofre para o banco, com o extrato fechando com o saldo.
 */
import type {
  ContaCorrenteDetalhe,
  ContaCorrenteResumo,
  ExtratoContaCorrente,
  OpcoesContaCorrente,
  Pagina,
} from '@genesis/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { aplicarSeedEmpresa } from '../../src/database/seed/seed-empresa.js';
import { lerBancos } from '../../src/database/referencias/carregar.js';
import { criarConta, excluirConta } from '../../src/financeiro/lancamentos.js';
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
let adminId: string;
let financeiro: string;
let loja1: string;
let loja2: string;
let tarifa: string;
let receita: string;
let caixaInterno: string;

const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });

/** A data `AAAA-MM-DD` de hoje deslocada em dias (no fuso de São Paulo, o das lojas de teste). */
function dia(deslocamento: number): string {
  const agora = new Date(Date.now() - 3 * 3600_000);
  agora.setUTCDate(agora.getUTCDate() + deslocamento);
  return agora.toISOString().slice(0, 10);
}

const criar = (corpo: Record<string, unknown>, token = admin) =>
  amb.http().post('/api/contas-correntes').set(bearer(token)).send(corpo);

async function criarOk(corpo: Record<string, unknown>, token = admin): Promise<ContaCorrenteDetalhe> {
  const r = await criar(corpo, token);
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body as ContaCorrenteDetalhe;
}

const obter = (id: string, token = admin) => amb.http().get(`/api/contas-correntes/${id}`).set(bearer(token));

function alterar(c: ContaCorrenteDetalhe, mudar: Record<string, unknown>, token = admin) {
  return amb
    .http()
    .put(`/api/contas-correntes/${c.id}`)
    .set(bearer(token))
    .send({
      versao: c.versao,
      tipo: c.tipo,
      bancoCodigo: c.bancoCodigo,
      descricao: c.descricao,
      saldoInicial: c.saldoInicial,
      dataSaldo: c.dataSaldo,
      lojaId: c.lojaId,
      ativa: c.ativa,
      ...mudar,
    });
}

const lancar = (id: string, corpo: Record<string, unknown>, token = admin) =>
  amb.http().post(`/api/contas-correntes/${id}/lancamentos`).set(bearer(token)).send(corpo);

const transferir = (corpo: Record<string, unknown>, token = admin) =>
  amb.http().post('/api/contas-correntes/transferencias').set(bearer(token)).send(corpo);

const extrato = (id: string, inicio: string, fim: string, token = admin) =>
  amb.http().get(`/api/contas-correntes/${id}/extrato?inicio=${inicio}&fim=${fim}`).set(bearer(token));

async function listar(token = admin, filtro = ''): Promise<ContaCorrenteResumo[]> {
  const r = await amb.http().get(`/api/contas-correntes?tamanho=todos${filtro}`).set(bearer(token));
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return (r.body as Pagina<ContaCorrenteResumo>).itens;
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

const caixasLoja = () =>
  consultar<{
    id: string;
    loja_id: string;
    descricao: string;
    tipo: string;
    ativa: boolean;
    excluido_em: Date | null;
  }>(
    emp.nomeBanco,
    "select id, loja_id, descricao, tipo, ativa, excluido_em from contas_correntes where chave_sistema like 'caixa\\_loja:%' order by descricao",
  );

const excluirCc = (id: string, token = admin) =>
  amb.http().delete(`/api/contas-correntes/${id}`).set(bearer(token));

const deps = () => ({
  auditoria: amb.servicos.auditoria,
  origem: { origem: 'erp' as const, usuarioId: adminId },
});

/** Espera alguma transação da empresa ficar parada numa trava de linha (a corrida da exclusão com a forma). */
async function esperarTravaPendente(): Promise<void> {
  for (let i = 0; i < 200; i++) {
    const [r] = await consultar<{ n: number }>(
      emp.nomeBanco,
      // A espera pela linha aparece como a do `transactionid` de quem a trava (sem banco no `pg_locks`).
      "select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'",
    );
    if (r!.n > 0) return;
    await new Promise((ok) => setTimeout(ok, 50));
  }
  throw new Error('Nenhuma transação esperou a trava');
}

beforeAll(async () => {
  amb = await criarAmbiente();
  emp = await amb.criarEmpresa();
  // As lojas inseridas direto, sem o assistente de `POST /lojas`: nenhuma tem a "Caixa – loja" ainda.
  loja1 = await criarLoja(emp.nomeBanco, 1, 'Loja 1');
  loja2 = await criarLoja(emp.nomeBanco, 2, 'Loja 2');
  contexto = amb.servicos.resolvedor.contexto((await amb.servicos.resolvedor.porCodigo(emp.codigo))!);
  admin = await amb.entrar(emp.codigo, 'admin', emp.senha);
  adminId = (
    await consultar<{ id: string }>(emp.nomeBanco, "select id from usuarios where login = 'admin'")
  )[0]!.id;
  await criarUsuario(emp.nomeBanco, { login: 'financeiro1', perfil: 'financeiro', lojas: [loja1] });
  financeiro = await amb.entrar(emp.codigo, 'financeiro1', SENHA_TESTE);
  const planos = await consultar<{ id: string; nome: string }>(
    emp.nomeBanco,
    "select id, nome from planos_contas where natureza = 'analitica' and tipo in ('despesa', 'receita') order by codigo",
  );
  const [desp] = await consultar<{ id: string }>(
    emp.nomeBanco,
    "select id from planos_contas where natureza = 'analitica' and tipo = 'despesa' order by codigo limit 1",
  );
  const [rec] = await consultar<{ id: string }>(
    emp.nomeBanco,
    "select id from planos_contas where natureza = 'analitica' and tipo = 'receita' order by codigo limit 1",
  );
  expect(planos.length).toBeGreaterThan(1);
  tarifa = desp!.id;
  receita = rec!.id;
  caixaInterno = (
    await consultar<{ id: string }>(
      emp.nomeBanco,
      "select id from contas_correntes where chave_sistema = 'caixa_interno'",
    )
  )[0]!.id;
});

afterAll(async () => {
  await amb?.fechar();
});

describe('"Caixa – loja" em todas as lojas (F4-Q3 = D296)', () => {
  it('a pós-migração cria a conta da loja que não a tem, com descrição livre, e é idempotente', async () => {
    expect(await caixasLoja()).toEqual([]);
    // Uma conta da empresa já ocupa o nome que a Loja 2 ganharia.
    await consultar(
      emp.nomeBanco,
      "insert into contas_correntes (tipo, descricao) values ('caixa', 'Caixa – Loja 2')",
    );
    await reaplicarSeed();
    const depois = await caixasLoja();
    expect(depois.map((c) => [c.loja_id, c.descricao, c.tipo])).toEqual([
      [loja1, 'Caixa – Loja 1', 'caixa'],
      [loja2, 'Caixa – Loja 2 (2)', 'caixa'],
    ]);
    await reaplicarSeed();
    expect(await caixasLoja()).toEqual(depois);
  });

  it('a conta da loja inativada e excluída por fora das telas volta, a mesma, ativa, com o extrato dela', async () => {
    const [c1] = (await caixasLoja()).filter((c) => c.loja_id === loja1);
    const l = await lancar(c1!.id, {
      natureza: 'entrada',
      valor: '12,34',
      data: dia(0),
      descricao: 'Sobra antes da exclusão',
      planoContasId: receita,
    });
    expect(l.status, JSON.stringify(l.body)).toBe(201);
    await consultar(
      emp.nomeBanco,
      'update contas_correntes set ativa = false, excluido_em = now() where id = $1',
      [c1!.id],
    );
    await reaplicarSeed();
    const [volta] = (await caixasLoja()).filter((c) => c.loja_id === loja1);
    expect(volta).toMatchObject({ id: c1!.id, excluido_em: null, ativa: true, descricao: 'Caixa – Loja 1' });
    const x = await extrato(c1!.id, dia(-1), dia(0));
    expect(x.status, JSON.stringify(x.body)).toBe(200);
    expect((x.body as ExtratoContaCorrente).linhas.map((m) => [m.descricao, m.valor])).toEqual([
      ['Sobra antes da exclusão', '12.34'],
    ]);
  });

  it('a conta do sistema não se exclui, não se inativa e não muda de loja nem de tipo', async () => {
    const [c1] = (await caixasLoja()).filter((c) => c.loja_id === loja1);
    const conta = (await obter(c1!.id)).body as ContaCorrenteDetalhe;
    expect(conta.chaveSistema).toBe(`caixa_loja:${loja1}`);
    expect((await amb.http().delete(`/api/contas-correntes/${c1!.id}`).set(bearer(admin))).status).toBe(422);
    const r = await alterar(conta, {
      ativa: false,
      lojaId: loja2,
      tipo: 'conta_corrente',
      bancoCodigo: '001',
    });
    expect(r.status).toBe(422);
    expect(Object.keys(r.body.campos)).toEqual(expect.arrayContaining(['tipo', 'lojaId', 'ativa']));
    // A descrição muda.
    const ok = await alterar(conta, { descricao: 'Caixa – Loja 1 (balcão)' });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
  });
});

describe('cadastro (ERP 14.7)', () => {
  it('a tabela completa de bancos, com os de destaque primeiro', async () => {
    const r = await amb.http().get('/api/contas-correntes/opcoes').set(bearer(admin));
    expect(r.status).toBe(200);
    const o = r.body as OpcoesContaCorrente;
    expect(o.bancos.length).toBe(lerBancos().length);
    expect(o.bancos.length).toBeGreaterThan(300);
    expect(o.bancos.slice(0, 3).map((b) => [b.codigo, b.nomeCurto])).toEqual([
      ['001', 'Banco do Brasil'],
      ['033', 'Santander'],
      ['104', 'Caixa'],
    ]);
    // Um banco fora do destaque, com o nome da lista do Banco Central.
    expect(o.bancos.find((b) => b.codigo === '070')).toMatchObject({ destaque: null });
    // Os planos do lançamento: só os analíticos ativos.
    expect(o.planos.some((p) => p.id === tarifa)).toBe(true);
  });

  it('banco obrigatório fora do caixa, banco inexistente, descrição única e data do saldo futura', async () => {
    const semBanco = await criar({ descricao: 'Sem banco', tipo: 'conta_corrente', dataSaldo: dia(0) });
    expect(semBanco.status).toBe(422);
    expect(semBanco.body.campos).toHaveProperty('bancoCodigo');
    const inexistente = await criar({
      descricao: 'Banco 999',
      tipo: 'conta_corrente',
      bancoCodigo: '999',
      dataSaldo: dia(0),
    });
    expect(inexistente.status).toBe(422);
    expect(inexistente.body.campos).toHaveProperty('bancoCodigo');
    const futura = await criar({ descricao: 'Futura', tipo: 'caixa', dataSaldo: dia(3), lojaId: loja1 });
    expect(futura.status).toBe(422);
    expect(futura.body.campos).toHaveProperty('dataSaldo');
    await criarOk({ descricao: 'Conta única', tipo: 'caixa', dataSaldo: dia(0), lojaId: loja1 });
    const dup = await criar({ descricao: 'CONTA ÚNICA', tipo: 'caixa', dataSaldo: dia(0), lojaId: loja2 });
    expect(dup.status).toBe(409);
    expect(dup.body.campos).toHaveProperty('descricao');
  });

  it('exclui sem movimento; com movimento, recusa e pede para inativar', async () => {
    const sem = await criarOk({ descricao: 'Para excluir', tipo: 'caixa', dataSaldo: dia(0), lojaId: loja1 });
    expect((await amb.http().delete(`/api/contas-correntes/${sem.id}`).set(bearer(admin))).status).toBe(204);
    expect((await obter(sem.id)).status).toBe(404);
    const com = await criarOk({
      descricao: 'Com movimento',
      tipo: 'caixa',
      dataSaldo: dia(-5),
      lojaId: loja1,
    });
    const l = await lancar(com.id, {
      natureza: 'entrada',
      valor: '10,00',
      data: dia(-1),
      descricao: 'Sobra',
      planoContasId: receita,
    });
    expect(l.status, JSON.stringify(l.body)).toBe(201);
    const r = await amb.http().delete(`/api/contas-correntes/${com.id}`).set(bearer(admin));
    expect(r.status).toBe(422);
    expect(r.body.mensagem).toMatch(/movimentos/);
  });

  it('a conta destino de uma forma de pagamento não se exclui', async () => {
    const c = await criarOk({
      descricao: 'Destino do Pix',
      tipo: 'conta_corrente',
      bancoCodigo: '260',
      dataSaldo: dia(0),
    });
    await consultar(
      emp.nomeBanco,
      "update formas_pagamento set conta_corrente_id = $1 where descricao = 'PIX'",
      [c.id],
    );
    const r = await amb.http().delete(`/api/contas-correntes/${c.id}`).set(bearer(admin));
    expect(r.status).toBe(422);
    expect(r.body.mensagem).toMatch(/formas de pagamento/);
    await consultar(
      emp.nomeBanco,
      "update formas_pagamento set conta_corrente_id = $1 where descricao = 'PIX'",
      [caixaInterno],
    );
  });

  it('a conta destino da sangria nas Configurações (de uma loja) não se exclui', async () => {
    const c = await criarOk({
      descricao: 'Cofre da sangria',
      tipo: 'caixa',
      dataSaldo: dia(0),
      lojaId: loja1,
    });
    await consultar(
      emp.nomeBanco,
      "insert into configuracoes (escopo, loja_id, chave, valor) values ('loja', $1, 'financeiro.conta_destino_sangria', to_jsonb($2::text))",
      [loja1, c.id],
    );
    try {
      const r = await amb.http().delete(`/api/contas-correntes/${c.id}`).set(bearer(admin));
      expect(r.status).toBe(422);
      expect(r.body.mensagem).toMatch(/sangria/);
    } finally {
      await consultar(
        emp.nomeBanco,
        "delete from configuracoes where chave = 'financeiro.conta_destino_sangria'",
      );
    }
    expect((await amb.http().delete(`/api/contas-correntes/${c.id}`).set(bearer(admin))).status).toBe(204);
  });

  it('a conta prevista numa conta a pagar ou a receber não se exclui; sem a conta, exclui', async () => {
    const c = await criarOk({
      descricao: 'Prevista do boleto',
      tipo: 'conta_corrente',
      bancoCodigo: '001',
      dataSaldo: dia(0),
    });
    const [p] = await consultar<{ id: string }>(
      emp.nomeBanco,
      "insert into pessoas (nome, tipo) values ('Fornecedor da prevista', 'PJ') returning id",
    );
    const conta = await amb.servicos.tenancy.executarNaEmpresa(contexto, () =>
      amb.servicos.tenancy.cx().transacao(
        (tx) =>
          criarConta(tx, deps(), {
            tipo: 'pagar',
            origem: 'manual',
            pessoaId: p!.id,
            descricao: 'Boleto do mês',
            lojaId: loja1,
            planoContasId: tarifa,
            dataLancamento: dia(0),
            competencia: `${dia(0).slice(0, 8)}01`,
            contaCorrentePrevistaId: c.id,
            parcelas: [{ vencimento: dia(10), valor: '80.00' }],
          }),
        { travaVersao: true },
      ),
    );
    const r = await excluirCc(c.id);
    expect(r.status).toBe(422);
    expect(r.body.mensagem).toMatch(/previstas/);
    await amb.servicos.tenancy.executarNaEmpresa(contexto, () =>
      amb.servicos.tenancy.cx().transacao((tx) => excluirConta(tx, deps(), conta.id), { travaVersao: true }),
    );
    expect((await excluirCc(c.id)).status).toBe(204);
    // A conta a pagar nova não nasce prevista numa conta corrente excluída.
    await expect(
      amb.servicos.tenancy.executarNaEmpresa(contexto, () =>
        amb.servicos.tenancy.cx().transacao(
          (tx) =>
            criarConta(tx, deps(), {
              tipo: 'pagar',
              origem: 'manual',
              pessoaId: p!.id,
              descricao: 'Boleto do outro mês',
              lojaId: loja1,
              planoContasId: tarifa,
              dataLancamento: dia(0),
              competencia: `${dia(0).slice(0, 8)}01`,
              contaCorrentePrevistaId: c.id,
              parcelas: [{ vencimento: dia(40), valor: '80.00' }],
            }),
          { travaVersao: true },
        ),
      ),
    ).rejects.toMatchObject({ extras: { campos: { contaCorrentePrevistaId: expect.any(Array) } } });
  });

  it('a forma gravada enquanto a conta corrente é excluída espera a exclusão e é recusada', async () => {
    const c = await criarOk({
      descricao: 'Conta da corrida',
      tipo: 'conta_corrente',
      bancoCodigo: '341',
      dataSaldo: dia(0),
    });
    // A exclusão em andamento: a linha travada (`for update`, como o DELETE), a consulta de uso já feita.
    const exclusao = await conectar(emp.nomeBanco);
    try {
      await exclusao.query('begin');
      await exclusao.query('select id from contas_correntes where id = $1 for update', [c.id]);
      const forma = amb
        .http()
        .post('/api/formas-pagamento')
        .set(bearer(admin))
        .send({
          descricao: 'Pix da corrida',
          tipoForma: 'pix',
          meioPagamentoFiscal: '17',
          contaCorrenteId: c.id,
          lojaIds: [loja1],
        })
        .then((r) => r);
      await esperarTravaPendente();
      await exclusao.query('update contas_correntes set excluido_em = now() where id = $1', [c.id]);
      await exclusao.query('commit');
      const r = await forma;
      expect(r.status, JSON.stringify(r.body)).toBe(422);
      expect(r.body.campos).toHaveProperty('contaCorrenteId');
    } finally {
      await exclusao.end();
    }
    const [n] = await consultar<{ n: number }>(
      emp.nomeBanco,
      "select count(*)::int as n from formas_pagamento where descricao = 'Pix da corrida'",
    );
    expect(n!.n).toBe(0);
  });

  it('inativar com saldo pede confirmação (422 CONFIRMAR_INATIVACAO); confirmado, inativa', async () => {
    const c = await criarOk({
      descricao: 'Poupança antiga',
      tipo: 'poupanca',
      bancoCodigo: '104',
      saldoInicial: '250,00',
      dataSaldo: dia(-30),
    });
    const r = await alterar(c, { ativa: false });
    expect(r.status).toBe(422);
    expect(r.body.detalhes).toMatchObject({ codigo: 'CONFIRMAR_INATIVACAO', saldo: '250.00' });
    // Zerando o saldo inicial no mesmo envio, não pergunta (o saldo com o que fica gravado é zero).
    const zerada = await alterar(c, { ativa: false, saldoInicial: '0' });
    expect(zerada.status, JSON.stringify(zerada.body)).toBe(200);
    const volta = await alterar(zerada.body, { ativa: true, saldoInicial: '250' });
    expect(volta.status).toBe(200);
    expect(volta.body.saldoAtual).toBe('250.00');
    const ok = await alterar(volta.body, { ativa: false, confirmarInativacao: true });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body).toMatchObject({ ativa: false, saldoAtual: '250.00' });
  });
});

describe('extrato, lançamento e transferência (critério de pronto)', () => {
  let banco: ContaCorrenteDetalhe;
  let cofre: ContaCorrenteDetalhe;
  let adquirente: ContaCorrenteDetalhe;

  it('cadastra o banco, o cofre e a adquirente; lança a tarifa e transfere do cofre para o banco', async () => {
    banco = await criarOk({
      descricao: 'Banco X – conta movimento',
      tipo: 'conta_corrente',
      bancoCodigo: '341',
      agencia: '1234',
      conta: '56789',
      contaDigito: '0',
      saldoInicial: '1000,00',
      dataSaldo: dia(-20),
    });
    cofre = await criarOk({
      descricao: 'Cofre – Loja 1',
      tipo: 'caixa',
      saldoInicial: '500',
      dataSaldo: dia(-20),
      lojaId: loja1,
    });
    adquirente = await criarOk({
      descricao: 'Adquirente Y',
      tipo: 'adquirente',
      bancoCodigo: '197',
      dataSaldo: dia(-20),
    });
    expect(adquirente.saldoAtual).toBe('0.00');
    const t = await lancar(banco.id, {
      natureza: 'saida',
      valor: '39,90',
      data: dia(-2),
      descricao: 'Tarifa do mês',
      planoContasId: tarifa,
    });
    expect(t.status, JSON.stringify(t.body)).toBe(201);
    expect(t.body.saldoAtual).toBe('960.10');
    const tr = await transferir({
      origemContaId: cofre.id,
      destinoContaId: banco.id,
      valor: '300',
      data: dia(-1),
      descricao: 'Depósito do cofre',
    });
    expect(tr.status, JSON.stringify(tr.body)).toBe(201);
    expect(tr.body.movimentoIds).toHaveLength(2);
    expect(tr.body.saldoAtual).toBe('200.00');

    const x = (await extrato(banco.id, dia(-20), dia(0))).body as ExtratoContaCorrente;
    expect(x).toMatchObject({
      saldoAnterior: '1000.00',
      totalEntradas: '300.00',
      totalSaidas: '39.90',
      saldoFinal: '1260.10',
      saldoAtual: '1260.10',
    });
    expect(x.linhas.map((l) => [l.descricao, l.valor, l.saldo, l.origem])).toEqual([
      ['Tarifa do mês', '-39.90', '960.10', 'manual'],
      ['Depósito do cofre', '300.00', '1260.10', 'transferencia'],
    ]);
    expect(x.linhas[0]).toMatchObject({ planoContasId: tarifa, usuarioNome: expect.any(String) });
    expect(x.linhas[1]).toMatchObject({ contaParId: cofre.id, contaParDescricao: 'Cofre – Loja 1' });
    const xc = (await extrato(cofre.id, dia(-20), dia(0))).body as ExtratoContaCorrente;
    expect(xc.linhas[0]).toMatchObject({ valor: '-300.00', contaParId: banco.id });
    expect(xc.saldoFinal).toBe('200.00');
  });

  it('o saldo anterior soma os movimentos de antes do início; os anteriores à data do saldo aparecem marcados e não contam', async () => {
    // O período só da transferência: o saldo anterior já tem a tarifa.
    const so = (await extrato(banco.id, dia(-1), dia(0))).body as ExtratoContaCorrente;
    expect(so).toMatchObject({ saldoAnterior: '960.10', saldoFinal: '1260.10' });
    // A data do saldo passa para ontem: a tarifa (anteontem) fica antes dela e sai do saldo.
    const atual = (await obter(banco.id)).body as ContaCorrenteDetalhe;
    const r = await alterar(atual, { dataSaldo: dia(-1) });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.saldoAtual).toBe('1300.00');
    const x = (await extrato(banco.id, dia(-20), dia(0))).body as ExtratoContaCorrente;
    expect(x.saldoAnterior).toBe('1000.00');
    expect(x.linhas.map((l) => [l.descricao, l.foraDoSaldo, l.saldo])).toEqual([
      ['Tarifa do mês', true, null],
      ['Depósito do cofre', false, '1300.00'],
    ]);
    expect(x).toMatchObject({ totalSaidas: '0.00', saldoFinal: '1300.00', saldoAtual: '1300.00' });
    // Volta a data do saldo: a tarifa conta de novo.
    const devolta = await alterar(r.body, { dataSaldo: dia(-20) });
    expect(devolta.body.saldoAtual).toBe('1260.10');
  });

  it('lançamento com data futura, plano do tipo errado ou valor zero é recusado', async () => {
    const futura = await lancar(banco.id, {
      natureza: 'saida',
      valor: '1',
      data: dia(2),
      descricao: 'Amanhã',
      planoContasId: tarifa,
    });
    expect(futura.status).toBe(422);
    expect(futura.body.campos).toHaveProperty('data');
    const errado = await lancar(banco.id, {
      natureza: 'entrada',
      valor: '1',
      data: dia(0),
      descricao: 'Receita com plano de despesa',
      planoContasId: tarifa,
    });
    expect(errado.status).toBe(422);
    expect(errado.body.campos).toHaveProperty('planoContasId');
    const zero = await lancar(banco.id, {
      natureza: 'saida',
      valor: '0',
      data: dia(0),
      descricao: 'Nada',
      planoContasId: tarifa,
    });
    expect(zero.status).toBe(422);
    expect(((await obter(banco.id)).body as ContaCorrenteDetalhe).saldoAtual).toBe('1260.10');
  });

  it('o período do extrato: início depois do fim e mais de um ano são recusados', async () => {
    expect((await extrato(banco.id, dia(0), dia(-1))).status).toBe(422);
    expect((await extrato(banco.id, dia(-400), dia(0))).status).toBe(422);
  });

  it('transferência para a mesma conta ou para conta inativa é recusada', async () => {
    const mesma = await transferir({
      origemContaId: banco.id,
      destinoContaId: banco.id,
      valor: '1',
      data: dia(0),
      descricao: 'x',
    });
    expect(mesma.status).toBe(422);
    const inativa = (await listar(admin, '&situacao=inativos')).find(
      (c) => c.descricao === 'Poupança antiga',
    )!;
    const r = await transferir({
      origemContaId: banco.id,
      destinoContaId: inativa.id,
      valor: '1',
      data: dia(0),
      descricao: 'Para a inativa',
    });
    expect(r.status).toBe(422);
  });
});

describe('visibilidade por loja (ERP 14.7; MD 3.9.2)', () => {
  let daLoja2: ContaCorrenteDetalhe;
  let daLoja1: ContaCorrenteDetalhe;
  let semLoja: string;

  beforeAll(async () => {
    daLoja2 = await criarOk({
      descricao: 'Cofre – Loja 2',
      tipo: 'caixa',
      dataSaldo: dia(-5),
      lojaId: loja2,
    });
    daLoja1 = await criarOk({
      descricao: 'Gaveta – Loja 1',
      tipo: 'caixa',
      dataSaldo: dia(-5),
      lojaId: loja1,
    });
    semLoja = caixaInterno;
  });

  it('o usuário da Loja 1 só vê as contas dela: a de outra loja e a sem loja somem da listagem e das opções', async () => {
    const lista = await listar(financeiro);
    expect(lista.length).toBeGreaterThan(0);
    expect(lista.every((c) => c.lojaId === loja1)).toBe(true);
    expect(lista.some((c) => c.id === daLoja1.id)).toBe(true);
    const o = (await amb.http().get('/api/contas-correntes/opcoes').set(bearer(financeiro)))
      .body as OpcoesContaCorrente;
    expect(o.contas.every((c) => c.lojaId === loja1)).toBe(true);
    // O master vê todas, a sem loja junto.
    const todas = await listar(admin);
    expect(todas.some((c) => c.id === daLoja2.id)).toBe(true);
    expect(todas.some((c) => c.id === semLoja)).toBe(true);
  });

  it('o detalhe, o extrato, o lançamento e a transferência da conta de outra loja (ou sem loja) dão 403', async () => {
    for (const id of [daLoja2.id, semLoja]) {
      expect((await obter(id, financeiro)).status).toBe(403);
      expect((await extrato(id, dia(-1), dia(0), financeiro)).status).toBe(403);
      const l = await lancar(
        id,
        { natureza: 'saida', valor: '1', data: dia(0), descricao: 'Tentativa', planoContasId: tarifa },
        financeiro,
      );
      expect(l.status).toBe(403);
      const t = await transferir(
        { origemContaId: daLoja1.id, destinoContaId: id, valor: '1', data: dia(0), descricao: 'Tentativa' },
        financeiro,
      );
      expect(t.status).toBe(403);
      const t2 = await transferir(
        { origemContaId: id, destinoContaId: daLoja1.id, valor: '1', data: dia(0), descricao: 'Tentativa' },
        financeiro,
      );
      expect(t2.status).toBe(403);
    }
    // Nenhum movimento ficou gravado.
    const [n] = await consultar<{ n: number }>(
      emp.nomeBanco,
      "select count(*)::int as n from movimentos_conta_corrente where descricao = 'Tentativa'",
    );
    expect(n!.n).toBe(0);
  });

  it('a alteração e a exclusão da conta de outra loja (ou sem loja) dão 403; mudar a conta dele de loja também', async () => {
    const versoes = async () =>
      consultar<{ id: string; versao: string; excluido_em: Date | null; loja_id: string | null }>(
        emp.nomeBanco,
        'select id, versao::text, excluido_em, loja_id from contas_correntes where id = any($1) order by id',
        [[daLoja2.id, semLoja, daLoja1.id]],
      );
    const antes = await versoes();
    const interno = (await obter(semLoja)).body as ContaCorrenteDetalhe;
    for (const conta of [daLoja2, interno]) {
      expect((await alterar(conta, { descricao: `${conta.descricao} (mexida)` }, financeiro)).status).toBe(
        403,
      );
      expect((await alterar(conta, { ativa: false, confirmarInativacao: true }, financeiro)).status).toBe(
        403,
      );
      expect((await excluirCc(conta.id, financeiro)).status).toBe(403);
    }
    const atual = (await obter(daLoja1.id, financeiro)).body as ContaCorrenteDetalhe;
    expect((await alterar(atual, { lojaId: loja2 }, financeiro)).status).toBe(403);
    expect((await alterar(atual, { lojaId: null }, financeiro)).status).toBe(403);
    // Nada mudou no banco: nem a versão, nem a exclusão, nem a loja.
    expect(await versoes()).toEqual(antes);
  });

  it('o extrato da conta dele não mostra o id nem o nome da outra conta da transferência que ele não vê', async () => {
    for (const destino of [daLoja2.id, semLoja]) {
      const t = await transferir({
        origemContaId: daLoja1.id,
        destinoContaId: destino,
        valor: '1',
        data: dia(0),
        descricao: `Repasse para ${destino === semLoja ? 'a empresa' : 'a Loja 2'}`,
      });
      expect(t.status, JSON.stringify(t.body)).toBe(201);
    }
    const linhas = async (token: string) =>
      ((await extrato(daLoja1.id, dia(-1), dia(0), token)).body as ExtratoContaCorrente).linhas
        .filter((l) => l.origem === 'transferencia')
        .map((l) => [l.descricao, l.contaParId, l.contaParDescricao]);
    expect(await linhas(financeiro)).toEqual([
      ['Repasse para a Loja 2', null, 'outra conta corrente'],
      ['Repasse para a empresa', null, 'outra conta corrente'],
    ]);
    // Quem vê todas as lojas vê as duas contas.
    expect(await linhas(admin)).toEqual([
      ['Repasse para a Loja 2', daLoja2.id, 'Cofre – Loja 2'],
      ['Repasse para a empresa', semLoja, expect.stringMatching(/Caixa interno/)],
    ]);
  });

  it('o plano restrito a uma loja: fora das opções de quem não tem a loja e recusado no lançamento de outra loja ou sem loja', async () => {
    const [aluguel] = await consultar<{ id: string }>(
      emp.nomeBanco,
      `select id from planos_contas where natureza = 'analitica' and tipo = 'despesa' and ativo
          and chave_sistema is null and excluido_em is null and id <> $1 order by codigo limit 1`,
      [tarifa],
    );
    await consultar(
      emp.nomeBanco,
      'insert into planos_contas_lojas (plano_contas_id, loja_id) values ($1, $2)',
      [aluguel!.id, loja2],
    );
    try {
      const opcoes = async (token: string) =>
        (
          (await amb.http().get('/api/contas-correntes/opcoes').set(bearer(token)))
            .body as OpcoesContaCorrente
        ).planos;
      expect((await opcoes(admin)).find((p) => p.id === aluguel!.id)).toMatchObject({ lojaIds: [loja2] });
      expect((await opcoes(admin)).find((p) => p.id === tarifa)).toMatchObject({ lojaIds: [] });
      // O usuário só da Loja 1 nem recebe o plano que só vale na Loja 2.
      expect((await opcoes(financeiro)).some((p) => p.id === aluguel!.id)).toBe(false);
      const debito = {
        natureza: 'saida',
        valor: '5',
        data: dia(0),
        descricao: 'Aluguel',
        planoContasId: aluguel!.id,
      };
      for (const conta of [daLoja1.id, semLoja]) {
        const r = await lancar(conta, debito);
        expect(r.status).toBe(422);
        expect(r.body.campos).toHaveProperty('planoContasId');
      }
      const ok = await lancar(daLoja2.id, debito);
      expect(ok.status, JSON.stringify(ok.body)).toBe(201);
    } finally {
      await consultar(
        emp.nomeBanco,
        'update planos_contas_lojas set excluido_em = now() where plano_contas_id = $1',
        [aluguel!.id],
      );
    }
  });

  it('o usuário da Loja 1 lança e transfere dentro da loja; não cadastra conta sem loja nem de outra loja', async () => {
    const l = await lancar(
      daLoja1.id,
      {
        natureza: 'entrada',
        valor: '50',
        data: dia(0),
        descricao: 'Troco que sobrou',
        planoContasId: receita,
      },
      financeiro,
    );
    expect(l.status, JSON.stringify(l.body)).toBe(201);
    expect(
      (await criar({ descricao: 'Sem loja dele', tipo: 'caixa', dataSaldo: dia(0) }, financeiro)).status,
    ).toBe(403);
    expect(
      (await criar({ descricao: 'Da loja 2', tipo: 'caixa', dataSaldo: dia(0), lojaId: loja2 }, financeiro))
        .status,
    ).toBe(403);
    const ok = await criar(
      { descricao: 'Moedas – Loja 1', tipo: 'caixa', dataSaldo: dia(0), lojaId: loja1 },
      financeiro,
    );
    expect(ok.status, JSON.stringify(ok.body)).toBe(201);
  });

  it('a loja de treino fica fora da listagem por padrão; escolhida no filtro, aparece', async () => {
    await consultar(emp.nomeBanco, 'update lojas set treino = true where id = $1', [loja2]);
    try {
      expect((await listar(admin)).some((c) => c.id === daLoja2.id)).toBe(false);
      expect((await listar(admin, `&lojaId=${loja2}`)).some((c) => c.id === daLoja2.id)).toBe(true);
      expect((await listar(admin, '&treino=somente')).every((c) => c.lojaId === loja2)).toBe(true);
    } finally {
      await consultar(emp.nomeBanco, 'update lojas set treino = false where id = $1', [loja2]);
    }
  });
});

describe('forma de pagamento de dinheiro (F4-Q3 = D296)', () => {
  it('a API ignora a conta corrente da forma de tipo dinheiro', async () => {
    const r = await amb
      .http()
      .post('/api/formas-pagamento')
      .set(bearer(admin))
      .send({
        descricao: 'Dinheiro do balcão',
        tipoForma: 'dinheiro',
        meioPagamentoFiscal: '01',
        contaCorrenteId: caixaInterno,
        lojaIds: [loja1],
      });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const [f] = await consultar<{ conta_corrente_id: string | null }>(
      emp.nomeBanco,
      'select conta_corrente_id from formas_pagamento where id = $1',
      [r.body.id],
    );
    expect(f!.conta_corrente_id).toBeNull();
  });
});
