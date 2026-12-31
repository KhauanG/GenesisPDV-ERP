/**
 * Cobranças mensais e "Repetir mensalmente" (Fase 4, F4-B10; ERP 14.2, 14.3.1; MD 3.9.7; README da API › decisão 317):
 * o término por N meses e por data (todas as contas de uma vez), o dia 31 em fevereiro, a indeterminada com 3 meses à
 * frente e a tarefa diária avançando o mês (relógio falso), a tarefa rodando duas vezes no mesmo dia e em duas
 * instâncias ao mesmo tempo (nada duplicado; uma execução por vez pela trava consultiva), alterar o valor a partir de um
 * mês (só as em aberto e sem baixa, de uma parcela e com o desconto que cabe no valor novo) e encerrar (cancela as
 * futuras em aberto), o mês escolhido antes do de hoje (422) e depois do horizonte da indeterminada (os meses do meio
 * nascem antes com o valor de antes), a pessoa excluída (a tarefa recusa), a conta movida para uma loja sem acesso
 * (fica fora do detalhe e do alterar e encerrar), o crédito do cliente na conta a prazo, a versão (409), as permissões e
 * a loja (403). Critério de pronto: "a mensalidade de um cliente gerada para 12 meses e a indeterminada sempre com 3
 * meses à frente".
 *
 * A rota lê o hoje do relógio do banco; os esperados da indeterminada saem do `ultimaCompetenciaGerada` que a própria
 * criação devolve (`mesDaCriacao`), e não do mês lido no `beforeAll`: a rodada que cruza a virada do mês não quebra.
 */
import {
  rotuloCompetencia,
  somarMesesCompetencia,
  type ContaFinanceiraDetalhe,
  type RespostaCobrancaRecorrente,
} from '@genesis/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { lerHojeNaEmpresa } from '../../src/comum/fuso.js';
import { baixarParcela } from '../../src/financeiro/baixas.js';
import { CobrancasRecorrentes } from '../../src/financeiro/cobrancas-recorrentes.tarefa.js';
import type { DepsFinanceiro } from '../../src/financeiro/comum.js';
import type { ContextoEmpresa } from '../../src/tenancy/contexto.js';
import type { DbEmpresa } from '../../src/tenancy/tenancy.js';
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
let restrito: string;
let semExcluir: string;
let soVer: string;
let loja1: string;
let loja2: string;
let despesa: string;
let receita: string;
let caderneta: string;
let banco: string;
let hoje: string;
/** A competência do mês de hoje (`aaaa-mm-01`). */
let mesAtual: string;

const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });
const mes = (n: number) => somarMesesCompetencia(mesAtual, n);

/** As competências de `de` a `ate`, em ordem. */
function mesesEntre(de: string, ate: string): string[] {
  const meses: string[] = [];
  for (let m = de; m <= ate; m = somarMesesCompetencia(m, 1)) meses.push(m);
  return meses;
}

/**
 * O mês de hoje na criação da indeterminada (o horizonte que ela devolveu, − 3) e os meses contados dele: o hoje da rota
 * vem do relógio do banco, que pode ter virado o mês depois do `beforeAll`.
 */
function mesDaCriacao(r: RespostaCobrancaRecorrente) {
  const base = somarMesesCompetencia(r.cobranca.ultimaCompetenciaGerada!, -3);
  return (n: number) => somarMesesCompetencia(base, n);
}

const umaLinha = async <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) =>
  (await consultar<T>(emp.nomeBanco, sql, params))[0]!;

const novaPessoa = async (nome: string) =>
  (
    await umaLinha<{ id: string }>(
      "insert into pessoas (nome, tipo, busca) values ($1::text, 'PF', lower(fn_unaccent($1::text))) returning id",
      [nome],
    )
  ).id;

const erp = (): DepsFinanceiro => ({
  auditoria: amb.servicos.auditoria,
  origem: { origem: 'erp', usuarioId: adminId },
});

const tx = <T>(fn: (tx: DbEmpresa) => Promise<T>) =>
  amb.servicos.tenancy.executarNaEmpresa(contexto, () =>
    amb.servicos.tenancy.cx().transacao(fn, { travaVersao: true }),
  );

const rota = (tipo: 'pagar' | 'receber') =>
  tipo === 'pagar' ? '/api/contas-pagar/cobrancas-recorrentes' : '/api/contas-receber/cobrancas-recorrentes';

const codigoErro = (body: { codigo?: string; detalhes?: { codigo?: string } }) =>
  body.detalhes?.codigo ?? body.codigo;

const versaoDa = async (tipo: 'pagar' | 'receber', id: string) =>
  (
    await amb
      .http()
      .get(`${rota(tipo)}/${id}`)
      .set(bearer(admin))
  ).body.versao as number;

const alterarValor = (tipo: 'pagar' | 'receber', id: string, corpo: Record<string, unknown>, token = admin) =>
  amb
    .http()
    .put(`${rota(tipo)}/${id}`)
    .set(bearer(token))
    .send(corpo);

const encerrar = (tipo: 'pagar' | 'receber', id: string, corpo: Record<string, unknown>, token = admin) =>
  amb
    .http()
    .post(`${rota(tipo)}/${id}/encerrar`)
    .set(bearer(token))
    .send(corpo);

/** Muda a conta gerada pela tela da conta (o `PUT` dela, como o formulário manda: as parcelas na mesma ordem). */
async function editarConta(
  tipo: 'pagar' | 'receber',
  contaId: string,
  mudar: (corpo: Record<string, unknown> & { parcelas: Record<string, unknown>[] }) => void,
) {
  const base = tipo === 'pagar' ? '/api/contas-pagar' : '/api/contas-receber';
  const d = (await amb.http().get(`${base}/${contaId}`).set(bearer(admin))).body as ContaFinanceiraDetalhe;
  const corpo = {
    versao: d.versao,
    pessoaId: d.pessoaId,
    descricao: d.descricao,
    documento: d.documento,
    lojaId: d.lojaId,
    planoContasId: d.planoContasId,
    dataLancamento: d.dataLancamento,
    competencia: d.competencia,
    formaPagamentoId: d.formaPagamentoId,
    observacoes: d.observacoes,
    anexoIds: d.anexos.map((a) => a.id),
    parcelas: d.parcelas.map((p) => ({
      vencimento: p.vencimento,
      valor: p.valor,
      acrescimo: p.acrescimo,
      desconto: p.desconto,
      codigoBarrasPix: p.codigoBarrasPix,
      observacao: p.observacao,
    })) as Record<string, unknown>[],
  };
  mudar(corpo);
  const r = await amb.http().put(`${base}/${contaId}`).set(bearer(admin)).send(corpo);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
}

function corpo(tipo: 'pagar' | 'receber', mudar: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    descricaoModelo: 'Mensalidade {{mes}}/{{ano}}',
    valor: '150,00',
    diaVencimento: 10,
    primeiroMes: mes(1).slice(0, 7),
    terminoTipo: 'apos_n_meses',
    terminoMeses: 12,
    planoContasId: tipo === 'pagar' ? despesa : receita,
    lojaId: loja1,
    ...mudar,
  };
}

const criar = (tipo: 'pagar' | 'receber', c: Record<string, unknown>, token = admin) =>
  amb.http().post(rota(tipo)).set(bearer(token)).send(c);

async function criarOk(tipo: 'pagar' | 'receber', c: Record<string, unknown>) {
  const r = await criar(tipo, c);
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body as RespostaCobrancaRecorrente;
}

/** As contas vivas da recorrência, pela competência, com a parcela. */
const contasDa = (cobrancaId: string) =>
  consultar<{
    id: string;
    codigo: number;
    origem: string;
    origem_id: string;
    origem_item: string;
    competencia: string;
    descricao: string;
    valor_total: string;
    parcela_id: string;
    vencimento: string;
    valor: string;
    situacao: string;
    motivo_cancelamento: string | null;
    quantidade_parcelas: number;
  }>(
    emp.nomeBanco,
    `select c.id, c.codigo, c.origem, c.origem_id::text, c.origem_item, c.competencia::text, c.descricao,
            c.valor_total::text, p.id as parcela_id, p.vencimento::text, p.valor::text, p.situacao,
            p.motivo_cancelamento, p.quantidade_parcelas
       from contas_financeiras c join parcelas_financeiras p on p.conta_id = c.id and p.excluido_em is null
      where c.cobranca_recorrente_id = $1 and c.excluido_em is null
      order by c.competencia, p.numero`,
    [cobrancaId],
  );

const saldoCredito = async (pessoaId: string) =>
  (
    await consultar<{ s: string }>(
      emp.nomeBanco,
      'select saldo_aberto::text as s from saldos_credito_pessoas where pessoa_id = $1',
      [pessoaId],
    )
  )[0]?.s ?? '0.00';

/** A tarefa com o relógio parado ao meio-dia (Brasília) do dia 1º da competência. */
const tarefaEm = (competencia: string) =>
  new CobrancasRecorrentes(
    amb.servicos.controle,
    amb.servicos.resolvedor,
    amb.servicos.tenancy,
    amb.servicos.auditoria,
    () => new Date(`${competencia}T15:00:00Z`),
  );

async function perfil(chave: string, permissoes: string[]): Promise<void> {
  const { id } = await umaLinha<{ id: string }>(
    'insert into perfis (nome, descricao, chave_sistema) values ($1, $2, $1) returning id',
    [chave, 'teste'],
  );
  for (const p of permissoes)
    await consultar(emp.nomeBanco, 'insert into perfis_permissoes (perfil_id, permissao) values ($1, $2)', [
      id,
      p,
    ]);
}

beforeAll(async () => {
  amb = await criarAmbiente();
  emp = await amb.criarEmpresa();
  contexto = amb.servicos.resolvedor.contexto((await amb.servicos.resolvedor.porCodigo(emp.codigo))!);
  loja1 = await criarLoja(emp.nomeBanco, 1, 'Loja Centro');
  loja2 = await criarLoja(emp.nomeBanco, 2, 'Loja Bairro');
  admin = await amb.entrar(emp.codigo, 'admin', emp.senha);
  adminId = (await umaLinha<{ id: string }>("select id from usuarios where login = 'admin'")).id;
  await criarUsuario(emp.nomeBanco, { login: 'financeiro1', perfil: 'financeiro', lojas: [loja1] });
  restrito = await amb.entrar(emp.codigo, 'financeiro1', SENHA_TESTE);
  await perfil('contas_sem_excluir', ['contas_pagar.ver', 'contas_pagar.criar', 'contas_pagar.editar']);
  await criarUsuario(emp.nomeBanco, { login: 'semexcluir', perfil: 'contas_sem_excluir', lojas: [loja1] });
  semExcluir = await amb.entrar(emp.codigo, 'semexcluir', SENHA_TESTE);
  await perfil('contas_so_ver', ['contas_pagar.ver', 'contas_receber.ver']);
  await criarUsuario(emp.nomeBanco, { login: 'sover', perfil: 'contas_so_ver', lojas: [loja1] });
  soVer = await amb.entrar(emp.codigo, 'sover', SENHA_TESTE);
  despesa = (
    await umaLinha<{ id: string }>(
      "select id from planos_contas where natureza = 'analitica' and tipo = 'despesa' and ativo order by codigo limit 1",
    )
  ).id;
  receita = (
    await umaLinha<{ id: string }>("select id from planos_contas where chave_sistema = 'vendas_erp'")
  ).id;
  caderneta = (
    await umaLinha<{ id: string }>(
      "select id from formas_pagamento where tipo_forma = 'crediario' and a_prazo",
    )
  ).id;
  banco = (
    await umaLinha<{ id: string }>(
      "insert into contas_correntes (tipo, descricao, saldo_inicial, data_saldo, saldo_atual) values ('caixa', 'Cofre', 0, '2020-01-01', 0) returning id",
    )
  ).id;
  hoje = await amb.servicos.tenancy.executarNaEmpresa(contexto, () =>
    amb.servicos.tenancy.cx().consulta((db) => lerHojeNaEmpresa(db)),
  );
  mesAtual = `${hoje.slice(0, 7)}-01`;
});

afterAll(async () => {
  await amb?.fechar();
});

describe('critério de pronto: a mensalidade de 12 meses', () => {
  it('gera as 12 contas de uma vez (origem recorrencia, uma por mês, a chave pela competência)', async () => {
    const cliente = await novaPessoa('Cliente da Mensalidade');
    const r = await criarOk(
      'receber',
      corpo('receber', { pessoaId: cliente, formaPagamentoId: caderneta, diaVencimento: 10 }),
    );
    expect(r.contas).toBe(12);
    expect(r.cobranca).toMatchObject({
      tipo: 'receber',
      pessoaNome: 'Cliente da Mensalidade',
      valor: '150.00',
      status: 'ativa',
      terminoTipo: 'apos_n_meses',
      terminoMeses: 12,
      terminoData: null,
      primeiroMes: mes(1),
      ultimaCompetenciaGerada: mes(12),
    });
    expect(r.cobranca.contas).toHaveLength(12);
    const contas = await contasDa(r.cobranca.id);
    expect(contas).toHaveLength(12);
    contas.forEach((c, i) => {
      const competencia = mes(i + 1);
      expect(c).toMatchObject({
        origem: 'recorrencia',
        origem_id: r.cobranca.id,
        origem_item: competencia,
        competencia,
        descricao: `Mensalidade ${rotuloCompetencia(competencia)}`,
        valor_total: '150.00',
        valor: '150.00',
        vencimento: `${competencia.slice(0, 7)}-10`,
        quantidade_parcelas: 1,
        situacao: 'em_aberto',
      });
    });
    // A caderneta é forma de crédito: o crédito do cliente soma as 12 mensalidades (desce ao caixa).
    expect(await saldoCredito(cliente)).toBe('1800.00');
    // A auditoria da recorrência e de cada conta.
    const { n } = await umaLinha<{ n: number }>(
      "select count(*)::int as n from auditoria where entidade = 'cobrancas_recorrentes' and registro_id = $1 and acao = 'criar'",
      [r.cobranca.id],
    );
    expect(n).toBe(1);
    // O detalhe abre pela rota do tipo; pela do outro tipo, 404.
    const d = await amb
      .http()
      .get(`${rota('receber')}/${r.cobranca.id}`)
      .set(bearer(admin));
    expect(d.status).toBe(200);
    expect(d.body.contas[0]).toMatchObject({ competencia: mes(1), situacaoExibida: 'em_aberto' });
    expect(
      (
        await amb
          .http()
          .get(`${rota('pagar')}/${r.cobranca.id}`)
          .set(bearer(admin))
      ).status,
    ).toBe(404);
    // A conta mostra a recorrência (o formulário oferece alterar e encerrar).
    const conta = await amb.http().get(`/api/contas-receber/${contas[0]!.id}`).set(bearer(admin));
    expect((conta.body as ContaFinanceiraDetalhe).cobrancaRecorrenteId).toBe(r.cobranca.id);
  });

  it('em data: os meses com o vencimento até a data de término', async () => {
    const locador = await novaPessoa('Locador Exemplo');
    const r = await criarOk(
      'pagar',
      corpo('pagar', {
        pessoaId: locador,
        descricaoModelo: 'Aluguel {{mes}}',
        diaVencimento: 15,
        terminoTipo: 'em_data',
        terminoMeses: null,
        terminoData: `${mes(6).slice(0, 7)}-14`,
      }),
    );
    // Do mês 1 ao 5 (o vencimento do mês 6, dia 15, passa da data).
    expect(r.contas).toBe(5);
    expect(r.cobranca).toMatchObject({
      terminoTipo: 'em_data',
      terminoMeses: null,
      ultimaCompetenciaGerada: mes(5),
    });
    expect((await contasDa(r.cobranca.id)).map((c) => c.descricao)).toEqual(
      [1, 2, 3, 4, 5].map((i) => `Aluguel ${mes(i).slice(5, 7)}`),
    );
  });

  it('o dia 31 vence no último dia do mês que não o tem (28/02, 30/04)', async () => {
    const pessoa = await novaPessoa('Prestador Dia 31');
    const r = await criarOk(
      'pagar',
      corpo('pagar', { pessoaId: pessoa, diaVencimento: 31, primeiroMes: '2031-01', terminoMeses: 4 }),
    );
    expect((await contasDa(r.cobranca.id)).map((c) => c.vencimento)).toEqual([
      '2031-01-31',
      '2031-02-28',
      '2031-03-31',
      '2031-04-30',
    ]);
  });
});

describe('indeterminada: sempre 3 meses à frente pela tarefa diária', () => {
  it('nasce até o mês de hoje + 3, a tarefa gera o mês que entra e não duplica', async () => {
    const pessoa = await novaPessoa('Cliente Indeterminado');
    const r = await criarOk(
      'receber',
      corpo('receber', {
        pessoaId: pessoa,
        primeiroMes: mesAtual.slice(0, 7),
        terminoTipo: 'indeterminado',
        terminoMeses: null,
      }),
    );
    const id = r.cobranca.id;
    const m = mesDaCriacao(r);
    // Do primeiro mês (o de hoje) ao mês de hoje + 3: 4 contas (5 se o relógio virou o mês depois do `beforeAll`).
    expect(m(0) >= mesAtual).toBe(true);
    expect(r.contas).toBe(mesesEntre(mesAtual, m(3)).length);

    // Hoje: nada novo.
    expect((await tarefaEm(m(0)).executar()).falhas).toEqual([]);
    expect((await contasDa(id)).map((c) => c.competencia)).toEqual(mesesEntre(mesAtual, m(3)));

    // Um mês depois: o mês + 4 entra no horizonte; rodar de novo no mesmo dia não gera nada.
    const t1 = await tarefaEm(m(1)).executar();
    expect(t1).toMatchObject({ executada: true, empresas: 1, falhas: [], recusadas: [] });
    expect((await contasDa(id)).map((c) => c.competencia)).toEqual(mesesEntre(mesAtual, m(4)));
    await tarefaEm(m(1)).executar();
    expect((await contasDa(id)).map((c) => c.competencia)).toEqual(mesesEntre(mesAtual, m(4)));

    // O valor alterado vale para o mês que a tarefa gera depois.
    const alt = await alterarValor('receber', id, {
      versao: await versaoDa('receber', id),
      valor: '175,00',
      aPartirDe: m(4).slice(0, 7),
    });
    expect(alt.status, JSON.stringify(alt.body)).toBe(200);
    expect(alt.body).toMatchObject({ contas: 1, ignoradas: 0, geradas: 0, cobranca: { valor: '175.00' } });

    // Duas instâncias ao mesmo tempo, dois meses depois: um mês a mais, uma vez só.
    const [a, b] = await Promise.all([tarefaEm(m(2)).executar(), tarefaEm(m(2)).executar()]);
    expect(a.falhas).toEqual([]);
    expect(b.falhas).toEqual([]);
    const contas = await contasDa(id);
    expect(contas.map((c) => c.competencia)).toEqual(mesesEntre(mesAtual, m(5)));
    expect(contas.map((c) => c.valor)).toEqual(
      contas.map((c) => (c.competencia >= m(4) ? '175.00' : '150.00')),
    );
    const { n } = await umaLinha<{ n: number }>(
      "select count(*)::int as n from contas_financeiras where origem = 'recorrencia' and origem_id = $1",
      [id],
    );
    expect(n).toBe(mesesEntre(mesAtual, m(5)).length);
  });

  it('não roda enquanto outra execução segura a trava consultiva no controle', async () => {
    const outra = await conectar(amb.bancoControle);
    try {
      await outra.query("select pg_advisory_lock(hashtext('genesis:cobrancas_recorrentes'))");
      expect(await tarefaEm(mes(1)).executar()).toMatchObject({ executada: false, empresas: 0, contas: 0 });
    } finally {
      await outra.query("select pg_advisory_unlock(hashtext('genesis:cobrancas_recorrentes'))");
      await outra.end();
    }
  });

  it('a forma inativada no cadastro: a recorrência fica para o dia seguinte, sem o job falhar', async () => {
    const forma = (
      await umaLinha<{ id: string }>(
        `insert into formas_pagamento (descricao, tipo_forma, meio_pagamento_fiscal)
         select 'Forma que sai', tipo_forma, meio_pagamento_fiscal from formas_pagamento
          where tipo_forma = 'pix' limit 1 returning id`,
      )
    ).id;
    const pessoa = await novaPessoa('Cliente da Forma Inativa');
    const r = await criarOk(
      'receber',
      corpo('receber', {
        pessoaId: pessoa,
        primeiroMes: mesAtual.slice(0, 7),
        terminoTipo: 'indeterminado',
        terminoMeses: null,
        formaPagamentoId: forma,
      }),
    );
    const m = mesDaCriacao(r);
    await consultar(emp.nomeBanco, 'update formas_pagamento set ativa = false where id = $1', [forma]);
    try {
      const t = await tarefaEm(m(3)).executar();
      expect(t.falhas).toEqual([]);
      expect(t.recusadas).toEqual([
        { empresaId: emp.empresaId, cobrancaId: r.cobranca.id, erro: expect.stringMatching(/inativa/) },
      ]);
      expect((await contasDa(r.cobranca.id)).map((c) => c.competencia)).toEqual(mesesEntre(mesAtual, m(3)));
    } finally {
      await consultar(emp.nomeBanco, 'update formas_pagamento set ativa = true where id = $1', [forma]);
    }
    await tarefaEm(m(3)).executar();
    expect((await contasDa(r.cobranca.id)).map((c) => c.competencia)).toEqual(mesesEntre(mesAtual, m(6)));
  });

  it('a pessoa excluída do cadastro: a tarefa recusa (nenhuma conta nova para quem saiu), sem o job falhar', async () => {
    const pessoa = await novaPessoa('Fornecedor que Saiu do Cadastro');
    const r = await criarOk(
      'pagar',
      corpo('pagar', {
        pessoaId: pessoa,
        primeiroMes: mesAtual.slice(0, 7),
        terminoTipo: 'indeterminado',
        terminoMeses: null,
      }),
    );
    const m = mesDaCriacao(r);
    await consultar(emp.nomeBanco, 'update pessoas set excluido_em = now() where id = $1', [pessoa]);
    const t = await tarefaEm(m(2)).executar();
    expect(t.falhas).toEqual([]);
    expect(t.recusadas).toContainEqual({
      empresaId: emp.empresaId,
      cobrancaId: r.cobranca.id,
      erro: expect.stringMatching(/pessoa não existe/),
    });
    expect((await contasDa(r.cobranca.id)).map((c) => c.competencia)).toEqual(mesesEntre(mesAtual, m(3)));
    // O alterar que precisaria gerar os meses antes do escolhido diz o mês até onde dá sem gerar.
    const alt = await alterarValor('pagar', r.cobranca.id, {
      versao: r.cobranca.versao,
      valor: '1,00',
      aPartirDe: m(6).slice(0, 7),
    });
    expect(alt.status).toBe(422);
    expect(codigoErro(alt.body)).toBe('COBRANCA_GERACAO_RECUSADA');
    expect(alt.body.mensagem).toContain(`escolha um mês até ${rotuloCompetencia(m(4))}`);
    // Encerrar a partir do mês seguinte à última gerada não gera nada: passa.
    const enc = await encerrar('pagar', r.cobranca.id, {
      versao: r.cobranca.versao,
      aPartirDe: m(4).slice(0, 7),
      motivo: 'Fornecedor saiu',
    });
    expect(enc.status, JSON.stringify(enc.body)).toBe(200);
    expect(enc.body).toMatchObject({ contas: 0, geradas: 0, cobranca: { status: 'encerrada' } });
  });

  it('o primeiro mês tão antigo que passaria de 120 contas de uma vez: 422', async () => {
    const pessoa = await novaPessoa('Cliente Antigo');
    const r = await criar(
      'receber',
      corpo('receber', { pessoaId: pessoa, primeiroMes: '2000-01', terminoTipo: 'indeterminado' }),
    );
    expect(r.status).toBe(422);
    expect(codigoErro(r.body)).toBe('COBRANCA_MESES_DEMAIS');
  });
});

describe('alterar o valor e encerrar', () => {
  it('alterar a partir de um mês: só as em aberto e sem baixa; a versão lida (409)', async () => {
    const cliente = await novaPessoa('Cliente que Muda de Plano');
    const r = await criarOk(
      'receber',
      corpo('receber', { pessoaId: cliente, formaPagamentoId: caderneta, terminoMeses: 6 }),
    );
    const id = r.cobranca.id;
    const antes = await contasDa(id);
    // O mês 3 pago em parte, o mês 4 quitado.
    await tx((t) =>
      baixarParcela(t, erp(), antes[2]!.parcela_id, {
        dataPagamento: hoje,
        valorPago: '50.00',
        contaCorrenteId: banco,
      }),
    );
    await tx((t) =>
      baixarParcela(t, erp(), antes[3]!.parcela_id, {
        dataPagamento: hoje,
        valorPago: '150.00',
        contaCorrenteId: banco,
      }),
    );
    expect(await saldoCredito(cliente)).toBe('700.00');

    const stale = await amb
      .http()
      .put(`${rota('receber')}/${id}`)
      .set(bearer(admin))
      .send({ versao: r.cobranca.versao - 1, valor: '99,90', aPartirDe: mes(2).slice(0, 7) });
    expect(stale.status).toBe(409);

    const alt = await amb
      .http()
      .put(`${rota('receber')}/${id}`)
      .set(bearer(admin))
      .send({ versao: r.cobranca.versao, valor: '99,90', aPartirDe: mes(2).slice(0, 7) });
    expect(alt.status, JSON.stringify(alt.body)).toBe(200);
    // Meses 2, 5 e 6 mudam; 3 (parcial) e 4 (quitada) ficam; o mês 1 é antes do período.
    expect(alt.body).toMatchObject({ contas: 3, ignoradas: 2, cobranca: { valor: '99.90' } });
    expect((await contasDa(id)).map((c) => [c.valor, c.valor_total])).toEqual([
      ['150.00', '150.00'],
      ['99.90', '99.90'],
      ['150.00', '150.00'],
      ['150.00', '150.00'],
      ['99.90', '99.90'],
      ['99.90', '99.90'],
    ]);
    // O crédito refeito: 150 + 99,90 + (150 − 50) + 0 + 99,90 + 99,90.
    expect(await saldoCredito(cliente)).toBe('549.70');
    const { n } = await umaLinha<{ n: number }>(
      "select count(*)::int as n from auditoria where entidade = 'contas_financeiras' and acao = 'editar' and registro_id = any($1::uuid[])",
      [antes.map((c) => c.id)],
    );
    expect(n).toBe(3);
  });

  it('alterar: a dividida à mão, a de desconto maior que o valor novo e a cancelada ficam (ignoradas)', async () => {
    const fornecedor = await novaPessoa('Fornecedor das Ignoradas');
    const r = await criarOk('pagar', corpo('pagar', { pessoaId: fornecedor, terminoMeses: 4 }));
    const id = r.cobranca.id;
    const antes = await contasDa(id);
    // Mês 1: dividida em 2 parcelas pela tela da conta. Mês 2: R$ 120 de desconto. Mês 3: a parcela cancelada.
    await editarConta('pagar', antes[0]!.id, (c) => {
      const p = c.parcelas[0]!;
      c.parcelas = [
        { ...p, valor: '75.00' },
        { ...p, valor: '75.00', vencimento: (p.vencimento as string).replace(/-\d{2}$/, '-20') },
      ];
    });
    await editarConta('pagar', antes[1]!.id, (c) => {
      c.parcelas[0]!.desconto = '120.00';
    });
    const cancelada = await amb
      .http()
      .post(`/api/contas-pagar/${antes[2]!.id}/parcelas/${antes[2]!.parcela_id}/cancelar`)
      .set(bearer(admin))
      .send({ motivo: 'Cancelada à mão' });
    expect(cancelada.status, JSON.stringify(cancelada.body)).toBe(200);

    const alt = await alterarValor('pagar', id, {
      versao: await versaoDa('pagar', id),
      valor: '100,00',
      aPartirDe: mes(1).slice(0, 7),
    });
    expect(alt.status, JSON.stringify(alt.body)).toBe(200);
    // Só o mês 4 muda; a dividida, a do desconto (120 > 100) e a cancelada ficam.
    expect(alt.body).toMatchObject({ contas: 1, ignoradas: 3 });
    const depois = await contasDa(id);
    expect(depois.filter((c) => c.competencia === mes(1)).map((c) => c.valor)).toEqual(['75.00', '75.00']);
    expect(depois.find((c) => c.competencia === mes(2))!.valor).toBe('150.00');
    expect(depois.find((c) => c.competencia === mes(3))!.valor).toBe('150.00');
    expect(depois.find((c) => c.competencia === mes(4))!.valor).toBe('100.00');
  });

  it('encerrar: cancela as futuras em aberto com o motivo; a paga e a parcial ficam; depois nada muda', async () => {
    const fornecedor = await novaPessoa('Fornecedor do Contrato');
    const r = await criarOk('pagar', corpo('pagar', { pessoaId: fornecedor, terminoMeses: 6 }));
    const id = r.cobranca.id;
    const antes = await contasDa(id);
    await tx((t) =>
      baixarParcela(t, erp(), antes[2]!.parcela_id, {
        dataPagamento: hoje,
        valorPago: '10.00',
        contaCorrenteId: banco,
      }),
    );

    // A versão velha: 409, nada cancelado.
    const velha = await encerrar('pagar', id, {
      versao: r.cobranca.versao - 1,
      aPartirDe: mes(2).slice(0, 7),
      motivo: 'Contrato encerrado',
    });
    expect(velha.status).toBe(409);
    expect((await contasDa(id)).filter((c) => c.situacao === 'cancelada')).toHaveLength(0);

    // Encerrar pede `editar` e `excluir`.
    const sem = await amb
      .http()
      .post(`${rota('pagar')}/${id}/encerrar`)
      .set(bearer(semExcluir))
      .send({ versao: r.cobranca.versao, aPartirDe: mes(2).slice(0, 7), motivo: 'Contrato encerrado' });
    expect(sem.status).toBe(403);

    const enc = await amb
      .http()
      .post(`${rota('pagar')}/${id}/encerrar`)
      .set(bearer(admin))
      .send({ versao: r.cobranca.versao, aPartirDe: mes(2).slice(0, 7), motivo: 'Contrato encerrado' });
    expect(enc.status, JSON.stringify(enc.body)).toBe(200);
    expect(enc.body).toMatchObject({ contas: 4, ignoradas: 1, cobranca: { status: 'encerrada' } });
    const depois = await contasDa(id);
    expect(depois.map((c) => c.situacao)).toEqual([
      'em_aberto',
      'cancelada',
      'parcial',
      'cancelada',
      'cancelada',
      'cancelada',
    ]);
    expect(depois[1]!.motivo_cancelamento).toBe('Recorrência encerrada: Contrato encerrado');

    // Encerrada: não muda o valor nem encerra de novo.
    const versao = enc.body.cobranca.versao as number;
    const alt = await amb
      .http()
      .put(`${rota('pagar')}/${id}`)
      .set(bearer(admin))
      .send({ versao, valor: '1,00', aPartirDe: mes(1).slice(0, 7) });
    expect(alt.status).toBe(422);
    expect(codigoErro(alt.body)).toBe('COBRANCA_ENCERRADA');
    const de2 = await amb
      .http()
      .post(`${rota('pagar')}/${id}/encerrar`)
      .set(bearer(admin))
      .send({ versao, aPartirDe: mes(1).slice(0, 7), motivo: 'De novo' });
    expect(codigoErro(de2.body)).toBe('COBRANCA_ENCERRADA');
    const { n } = await umaLinha<{ n: number }>(
      "select count(*)::int as n from auditoria where entidade = 'cobrancas_recorrentes' and registro_id = $1 and acao = 'cancelar'",
      [id],
    );
    expect(n).toBe(1);
  });

  it('a indeterminada encerrada não ganha contas na tarefa', async () => {
    const pessoa = await novaPessoa('Cliente que Saiu');
    const r = await criarOk(
      'receber',
      corpo('receber', {
        pessoaId: pessoa,
        primeiroMes: mesAtual.slice(0, 7),
        terminoTipo: 'indeterminado',
        terminoMeses: null,
      }),
    );
    const m = mesDaCriacao(r);
    const enc = await encerrar('receber', r.cobranca.id, {
      versao: r.cobranca.versao,
      aPartirDe: m(1).slice(0, 7),
      motivo: 'Cliente saiu',
    });
    expect(enc.body).toMatchObject({ contas: 3, geradas: 0 });
    await tarefaEm(m(2)).executar();
    const contas = await contasDa(r.cobranca.id);
    expect(contas.map((c) => c.competencia)).toEqual(mesesEntre(mesAtual, m(3)));
    expect(contas.map((c) => c.situacao)).toEqual(
      contas.map((c) => (c.competencia >= m(1) ? 'cancelada' : 'em_aberto')),
    );
  });

  it('o mês escolhido antes do mês de hoje: 422 no alterar e no encerrar (as vencidas ficam)', async () => {
    const cliente = await novaPessoa('Cliente da Caderneta Atrasada');
    const r = await criarOk(
      'receber',
      corpo('receber', { pessoaId: cliente, primeiroMes: mes(-3).slice(0, 7), terminoMeses: 6 }),
    );
    // O mês anterior ao de hoje, relido agora (se o mês virar no meio, continua no passado).
    const agora = await amb.servicos.tenancy.executarNaEmpresa(contexto, () =>
      amb.servicos.tenancy.cx().consulta((db) => lerHojeNaEmpresa(db)),
    );
    const passado = somarMesesCompetencia(`${agora.slice(0, 7)}-01`, -1).slice(0, 7);
    const alt = await alterarValor('receber', r.cobranca.id, {
      versao: r.cobranca.versao,
      valor: '1,00',
      aPartirDe: passado,
    });
    expect(alt.status).toBe(422);
    expect(codigoErro(alt.body)).toBe('COBRANCA_MES_PASSADO');
    const enc = await encerrar('receber', r.cobranca.id, {
      versao: r.cobranca.versao,
      aPartirDe: passado,
      motivo: 'Cliente pediu para sair',
    });
    expect(enc.status).toBe(422);
    expect(codigoErro(enc.body)).toBe('COBRANCA_MES_PASSADO');
    expect(
      (await contasDa(r.cobranca.id)).every((c) => c.situacao === 'em_aberto' && c.valor === '150.00'),
    ).toBe(true);
  });

  it('indeterminada: o reajuste a partir de um mês depois do horizonte gera antes os meses do meio com o valor de antes', async () => {
    const cliente = await novaPessoa('Cliente do Reajuste de Julho');
    const r = await criarOk(
      'receber',
      corpo('receber', {
        pessoaId: cliente,
        primeiroMes: mesAtual.slice(0, 7),
        terminoTipo: 'indeterminado',
        terminoMeses: null,
        formaPagamentoId: caderneta,
      }),
    );
    const id = r.cobranca.id;
    const m = mesDaCriacao(r);
    // Gerada até o mês + 3; o reajuste vale a partir do mês + 6: os meses + 4 e + 5 nascem antes a R$ 150.
    const alt = await alterarValor('receber', id, {
      versao: r.cobranca.versao,
      valor: '175,00',
      aPartirDe: m(6).slice(0, 7),
    });
    expect(alt.status, JSON.stringify(alt.body)).toBe(200);
    expect(alt.body).toMatchObject({
      contas: 0,
      ignoradas: 0,
      geradas: 2,
      cobranca: { valor: '175.00', ultimaCompetenciaGerada: m(5) },
    });
    // A tarefa, três meses depois, gera o mês + 6 já com o valor novo.
    await tarefaEm(m(3)).executar();
    const contas = await contasDa(id);
    expect(contas.map((c) => c.competencia)).toEqual(mesesEntre(mesAtual, m(6)));
    expect(contas.map((c) => c.valor)).toEqual(
      contas.map((c) => (c.competencia >= m(6) ? '175.00' : '150.00')),
    );
    // O crédito do cliente conta os meses gerados antes.
    expect(await saldoCredito(cliente)).toBe((mesesEntre(mesAtual, m(5)).length * 150 + 175).toFixed(2));
    // Longe demais (mais de 120 meses a gerar antes): 422.
    const longe = await alterarValor('receber', id, {
      versao: await versaoDa('receber', id),
      valor: '1,00',
      aPartirDe: '2099-01',
    });
    expect(longe.status).toBe(422);
    expect(codigoErro(longe.body)).toBe('COBRANCA_MESES_DEMAIS');
  });

  it('indeterminada: encerrar a partir de um mês depois do horizonte lança antes os meses do meio', async () => {
    const locador = await novaPessoa('Locador do Contrato até Junho');
    const r = await criarOk(
      'pagar',
      corpo('pagar', {
        pessoaId: locador,
        descricaoModelo: 'Aluguel {{mes}}/{{ano}}',
        primeiroMes: mesAtual.slice(0, 7),
        terminoTipo: 'indeterminado',
        terminoMeses: null,
      }),
    );
    const m = mesDaCriacao(r);
    const enc = await encerrar('pagar', r.cobranca.id, {
      versao: r.cobranca.versao,
      aPartirDe: m(6).slice(0, 7),
      motivo: 'O contrato acaba antes',
    });
    expect(enc.status, JSON.stringify(enc.body)).toBe(200);
    expect(enc.body).toMatchObject({ contas: 0, geradas: 2, cobranca: { status: 'encerrada' } });
    await tarefaEm(m(4)).executar();
    const contas = await contasDa(r.cobranca.id);
    expect(contas.map((c) => c.competencia)).toEqual(mesesEntre(mesAtual, m(5)));
    expect(contas.every((c) => c.situacao === 'em_aberto')).toBe(true);
  });
});

describe('permissões, loja e validação', () => {
  it('sem *.criar: 403; a loja fora das permitidas: 403; a pessoa inexistente e o plano de outro tipo: 422', async () => {
    const pessoa = await novaPessoa('Cliente das Permissões');
    expect((await criar('receber', corpo('receber', { pessoaId: pessoa }), soVer)).status).toBe(403);
    expect(
      (await criar('receber', corpo('receber', { pessoaId: pessoa, lojaId: loja2 }), restrito)).status,
    ).toBe(403);
    const semPessoa = await criar(
      'pagar',
      corpo('pagar', { pessoaId: '0190a0b0-0000-7000-8000-000000000999' }),
    );
    expect(semPessoa.status).toBe(422);
    expect(semPessoa.body.campos).toHaveProperty('pessoaId');
    const planoErrado = await criar('pagar', corpo('pagar', { pessoaId: pessoa, planoContasId: receita }));
    expect(planoErrado.status).toBe(422);
    const semMeses = await criar('pagar', corpo('pagar', { pessoaId: pessoa, terminoMeses: null }));
    expect(semMeses.status).toBe(422);
    expect(semMeses.body.campos).toHaveProperty('terminoMeses');
    // O "Enviar cobrança automaticamente" fica para a Fase 7: o campo não entra.
    const r = await criarOk(
      'pagar',
      corpo('pagar', { pessoaId: pessoa, terminoMeses: 1, enviarCobrancaAuto: true, diasAntesEnvio: 3 }),
    );
    const { enviar } = await umaLinha<{ enviar: boolean }>(
      'select enviar_cobranca_auto as enviar from cobrancas_recorrentes where id = $1',
      [r.cobranca.id],
    );
    expect(enviar).toBe(false);
    // A recorrência da loja 2 não abre para quem só vê a loja 1.
    const outra = await criarOk(
      'receber',
      corpo('receber', { pessoaId: pessoa, lojaId: loja2, terminoMeses: 1 }),
    );
    expect(
      (
        await amb
          .http()
          .get(`${rota('receber')}/${outra.cobranca.id}`)
          .set(bearer(restrito))
      ).status,
    ).toBe(403);
  });

  it('a conta movida para uma loja sem acesso: fora do detalhe e intocada no alterar e no encerrar', async () => {
    const cliente = await novaPessoa('Cliente da Conta que Mudou de Loja');
    const r = await criarOk('receber', corpo('receber', { pessoaId: cliente, terminoMeses: 3 }));
    const id = r.cobranca.id;
    const antes = await contasDa(id);
    // Quem vê as duas lojas passa a conta do mês 2 para a loja 2 pela tela da conta.
    await editarConta('receber', antes[1]!.id, (c) => {
      c.lojaId = loja2;
    });
    const detalhe = await amb
      .http()
      .get(`${rota('receber')}/${id}`)
      .set(bearer(restrito));
    expect(detalhe.status).toBe(200);
    expect((detalhe.body as RespostaCobrancaRecorrente['cobranca']).contas.map((c) => c.competencia)).toEqual(
      [mes(1), mes(3)],
    );
    // A conta da loja 2 nem abre pela rota dela para quem só vê a loja 1 (a mesma regra).
    expect((await amb.http().get(`/api/contas-receber/${antes[1]!.id}`).set(bearer(restrito))).status).toBe(
      403,
    );

    const alt = await alterarValor(
      'receber',
      id,
      { versao: await versaoDa('receber', id), valor: '99,00', aPartirDe: mes(1).slice(0, 7) },
      restrito,
    );
    expect(alt.status, JSON.stringify(alt.body)).toBe(200);
    expect(alt.body).toMatchObject({ contas: 2, ignoradas: 1 });
    const enc = await encerrar(
      'receber',
      id,
      { versao: alt.body.cobranca.versao, aPartirDe: mes(1).slice(0, 7), motivo: 'Cliente saiu' },
      restrito,
    );
    expect(enc.status, JSON.stringify(enc.body)).toBe(200);
    expect(enc.body).toMatchObject({ contas: 2, ignoradas: 1 });
    const depois = await contasDa(id);
    expect(depois.map((c) => [c.valor, c.situacao])).toEqual([
      ['99.00', 'cancelada'],
      ['150.00', 'em_aberto'],
      ['99.00', 'cancelada'],
    ]);
  });
});
