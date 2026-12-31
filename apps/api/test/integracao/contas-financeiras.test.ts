/**
 * Contas a pagar e a receber pelo ERP (Fase 4, F4-B7; ERP 14.1–14.3, 14.5; MD 3.9.4, 3.9.5; README da API › decisão
 * 314): o lançamento com as parcelas (o resto no 1º centavo, 31/01 → 28/02), os filtros e os totais da listagem (a
 * Atrasada no fuso da loja, o mês atual por padrão, a loja de treino fora), a exportação com as mesmas linhas, a
 * alteração pela posição (a parcela com baixa fica; a origem automática só muda vencimento, código, plano e
 * observações), a exclusão e o cancelamento recusados com baixa, a duplicidade provável (409 até confirmar), a versão
 * (409), a visibilidade por loja (403), o plano conferido (sintético, de outro tipo, fora da loja), o cancelamento sem
 * `*.excluir` (403), a renegociação (só o saldo da parcial, a soma conferida) e o desfazer, o crédito do cliente refeito
 * na conta a prazo, e os anexos. Critério de pronto: "o escritório lança o aluguel de 12 meses e a conta da caderneta de
 * um cliente, com os filtros e os totais certos".
 */
import {
  dividirParcelas,
  mesDaData,
  renegociacaoSchema,
  type ContaFinanceiraDetalhe,
  type ListagemContas,
  type OpcoesContas,
} from '@genesis/shared';
import ExcelJS from 'exceljs';
import { setTimeout as esperar } from 'node:timers/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { SessaoErp } from '../../src/auth/auth.service.js';
import { lerHojeNaEmpresa } from '../../src/comum/fuso.js';
import { baixarParcela, estornarBaixa } from '../../src/financeiro/baixas.js';
import type { DepsFinanceiro } from '../../src/financeiro/comum.js';
import { criarConta } from '../../src/financeiro/lancamentos.js';
import { renegociarParcelas } from '../../src/financeiro/renegociacao.js';
import type { ContextoEmpresa } from '../../src/tenancy/contexto.js';
import type { DbEmpresa } from '../../src/tenancy/tenancy.js';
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
let contexto: ContextoEmpresa;
let admin: string;
let adminId: string;
let restrito: string;
let semExcluir: string;
let receberSemEditar: string;
let receberSemCriar: string;
let loja1: string;
let loja2: string;
let lojaLeste: string;
let lojaOeste: string;
let lojaTreino: string;
let despesa: string;
let outraDespesa: string;
let receita: string;
let sintetico: string;
let caderneta: string;
let boleto: string;
let pix: string;
let banco: string;
let hoje: string;

const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });

const dia = (n: number, base = hoje) =>
  new Date(Date.parse(`${base}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

const umaLinha = async <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) =>
  (await consultar<T>(emp.nomeBanco, sql, params))[0]!;

/** A pessoa inserida direto, com o texto de busca que o cadastro grava (nome sem acento, em minúsculas). */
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

const rota = (tipo: 'pagar' | 'receber') => (tipo === 'pagar' ? '/api/contas-pagar' : '/api/contas-receber');

function corpoConta(mudar: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    descricao: 'Conta de teste',
    lojaId: loja1,
    planoContasId: despesa,
    dataLancamento: hoje,
    competencia: `${hoje.slice(0, 7)}-01`,
    parcelas: [{ vencimento: hoje, valor: '100,00' }],
    ...mudar,
  };
}

const criar = (tipo: 'pagar' | 'receber', corpo: Record<string, unknown>, token = admin) =>
  amb.http().post(rota(tipo)).set(bearer(token)).send(corpo);

async function criarOk(
  tipo: 'pagar' | 'receber',
  corpo: Record<string, unknown>,
  token = admin,
): Promise<ContaFinanceiraDetalhe> {
  const r = await criar(tipo, corpo, token);
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body as ContaFinanceiraDetalhe;
}

const obter = (tipo: 'pagar' | 'receber', id: string, token = admin) =>
  amb
    .http()
    .get(`${rota(tipo)}/${id}`)
    .set(bearer(token));

/** O corpo do PUT a partir do detalhe (as parcelas na mesma ordem), com o que muda. */
function corpoAlteracao(
  d: ContaFinanceiraDetalhe,
  mudar: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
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
    })),
    ...mudar,
  };
}

const alterar = (
  tipo: 'pagar' | 'receber',
  d: ContaFinanceiraDetalhe,
  mudar: Record<string, unknown>,
  token = admin,
) =>
  amb
    .http()
    .put(`${rota(tipo)}/${d.id}`)
    .set(bearer(token))
    .send(corpoAlteracao(d, mudar));

async function listar(tipo: 'pagar' | 'receber', query: Record<string, string>, token = admin) {
  const r = await amb
    .http()
    .get(rota(tipo))
    .query({ tamanho: 'todos', ...query })
    .set(bearer(token));
  return r;
}

async function listarOk(tipo: 'pagar' | 'receber', query: Record<string, string>, token = admin) {
  const r = await listar(tipo, query, token);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body as ListagemContas;
}

const codigoErro = (body: { codigo?: string; detalhes?: { codigo?: string } }) =>
  body.detalhes?.codigo ?? body.codigo;

async function baixar(parcelaId: string, valorPago: string) {
  return tx((t) =>
    baixarParcela(t, erp(), parcelaId, { dataPagamento: hoje, valorPago, contaCorrenteId: banco }),
  );
}

/** Um portão: a transação de teste segura as travas até `abrir`. */
function portao() {
  let abrir!: () => void;
  const aberto = new Promise<void>((r) => (abrir = r));
  return { aberto, abrir };
}

/** Espera até alguma sessão deste banco estar parada numa trava de linha (a outra requisição já chegou nela). */
async function esperarAlguemNaTrava(): Promise<void> {
  for (let i = 0; i < 200; i++) {
    const { n } = await umaLinha<{ n: number }>(
      "select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'",
    );
    if (n > 0) return;
    await esperar(25);
  }
  throw new Error('Nenhuma sessão chegou à trava');
}

/** O saldo em aberto do crédito da pessoa (sem a linha: nada em aberto). */
const saldoCredito = async (pessoaId: string) =>
  (
    await consultar<{ s: string }>(
      emp.nomeBanco,
      'select saldo_aberto::text as s from saldos_credito_pessoas where pessoa_id = $1',
      [pessoaId],
    )
  )[0]?.s ?? '0.00';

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
  lojaLeste = await criarLoja(emp.nomeBanco, 3, 'Loja Leste');
  lojaOeste = await criarLoja(emp.nomeBanco, 4, 'Loja Oeste');
  lojaTreino = await criarLoja(emp.nomeBanco, 5, 'Loja Treino');
  // UTC+14 e UTC−11: o dia de hoje é sempre outro nas duas.
  await consultar(emp.nomeBanco, "update lojas set fuso_horario = 'Pacific/Kiritimati' where id = $1", [
    lojaLeste,
  ]);
  await consultar(emp.nomeBanco, "update lojas set fuso_horario = 'Pacific/Pago_Pago' where id = $1", [
    lojaOeste,
  ]);
  await consultar(emp.nomeBanco, 'update lojas set treino = true where id = $1', [lojaTreino]);
  admin = await amb.entrar(emp.codigo, 'admin', emp.senha);
  adminId = (await umaLinha<{ id: string }>("select id from usuarios where login = 'admin'")).id;
  await criarUsuario(emp.nomeBanco, { login: 'financeiro1', perfil: 'financeiro', lojas: [loja1] });
  restrito = await amb.entrar(emp.codigo, 'financeiro1', SENHA_TESTE);
  await perfil('contas_sem_excluir', [
    'contas_pagar.ver',
    'contas_pagar.criar',
    'contas_pagar.editar',
    'contas_receber.ver',
  ]);
  await criarUsuario(emp.nomeBanco, {
    login: 'semexcluir',
    perfil: 'contas_sem_excluir',
    lojas: [loja1, loja2],
  });
  semExcluir = await amb.entrar(emp.codigo, 'semexcluir', SENHA_TESTE);
  // A renegociação e o desfazer pedem `criar` e `editar` (F4-Q13): um perfil sem cada uma.
  await perfil('receber_sem_editar', ['contas_receber.ver', 'contas_receber.criar']);
  await perfil('receber_sem_criar', ['contas_receber.ver', 'contas_receber.editar']);
  await criarUsuario(emp.nomeBanco, { login: 'recsemeditar', perfil: 'receber_sem_editar', lojas: [loja1] });
  await criarUsuario(emp.nomeBanco, { login: 'recsemcriar', perfil: 'receber_sem_criar', lojas: [loja1] });
  receberSemEditar = await amb.entrar(emp.codigo, 'recsemeditar', SENHA_TESTE);
  receberSemCriar = await amb.entrar(emp.codigo, 'recsemcriar', SENHA_TESTE);
  const despesas = await consultar<{ id: string }>(
    emp.nomeBanco,
    "select id from planos_contas where natureza = 'analitica' and tipo = 'despesa' and ativo order by codigo limit 2",
  );
  despesa = despesas[0]!.id;
  outraDespesa = despesas[1]!.id;
  receita = (
    await umaLinha<{ id: string }>("select id from planos_contas where chave_sistema = 'vendas_erp'")
  ).id;
  sintetico = (
    await umaLinha<{ id: string }>(
      "select id from planos_contas where natureza = 'sintetica' and tipo = 'despesa' order by codigo limit 1",
    )
  ).id;
  caderneta = (
    await umaLinha<{ id: string }>(
      "select id from formas_pagamento where tipo_forma = 'crediario' and a_prazo",
    )
  ).id;
  boleto = (await umaLinha<{ id: string }>("select id from formas_pagamento where tipo_forma = 'boleto'")).id;
  pix = (await umaLinha<{ id: string }>("select id from formas_pagamento where tipo_forma = 'pix'")).id;
  banco = (
    await umaLinha<{ id: string }>(
      "insert into contas_correntes (tipo, descricao, saldo_inicial, data_saldo, saldo_atual) values ('caixa', 'Cofre', 0, '2020-01-01', 0) returning id",
    )
  ).id;
  hoje = await amb.servicos.tenancy.executarNaEmpresa(contexto, () =>
    amb.servicos.tenancy.cx().consulta((db) => lerHojeNaEmpresa(db)),
  );
});

afterAll(async () => {
  await amb?.fechar();
});

describe('critério de pronto: o aluguel de 12 meses e a conta da caderneta', () => {
  it('lança o aluguel em 12 parcelas e a caderneta do cliente, com os filtros e os totais certos', async () => {
    const locador = await novaPessoa('Imobiliária Exemplo');
    const cliente = await novaPessoa('Cliente da Caderneta');
    const parcelas = dividirParcelas('18000.00', 12, hoje, { tipo: 'mensal' }).map((p) => ({
      vencimento: p.vencimento,
      valor: p.valor,
    }));
    const aluguel = await criarOk(
      'pagar',
      corpoConta({ pessoaId: locador, descricao: 'Aluguel da loja', documento: 'CONTRATO-1', parcelas }),
    );
    expect(aluguel).toMatchObject({ origem: 'manual', valorTotal: '18000.00', tipo: 'pagar' });
    expect(aluguel.parcelas).toHaveLength(12);
    expect(aluguel.parcelas.map((p) => p.numero)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    expect(aluguel.edicao).toEqual({ valores: true, pessoaLoja: true, excluir: true, cancelar: true });

    const caderno = await criarOk(
      'receber',
      corpoConta({
        pessoaId: cliente,
        descricao: 'Caderneta de dezembro',
        planoContasId: receita,
        formaPagamentoId: caderneta,
        parcelas: [
          { vencimento: hoje, valor: '150,00' },
          { vencimento: dia(30), valor: '150,00' },
        ],
      }),
    );
    // O crédito do cliente refeito na mesma transação (a forma a prazo).
    const credito = await umaLinha<{ saldo_aberto: string; parcelas_abertas: number }>(
      'select saldo_aberto::text, parcelas_abertas from saldos_credito_pessoas where pessoa_id = $1',
      [cliente],
    );
    expect(credito).toEqual({ saldo_aberto: '300.00', parcelas_abertas: 2 });
    expect(caderno.formaPagamentoDescricao).toBeTruthy();

    // O pagar do mês: só a 1ª parcela do aluguel (o Vencimento padrão é o mês atual).
    const mes = await listarOk('pagar', { pessoaId: locador });
    expect(mes.vencimento).toEqual(mesDaData(hoje));
    expect(mes.itens.map((l) => l.numero)).toEqual([1]);
    expect(mes.totais).toEqual({ quantidade: 1, total: '1500.00', pago: '0.00', saldo: '1500.00' });
    // Todos os vencimentos: as 12, na ordem do vencimento.
    const todas = await listarOk('pagar', { pessoaId: locador, todosVencimentos: 'true' });
    expect(todas.itens).toHaveLength(12);
    expect(todas.totais).toMatchObject({ quantidade: 12, total: '18000.00', saldo: '18000.00' });
    expect(todas.vencimento).toBeNull();
    // A busca pelo documento e pelo nome.
    expect((await listarOk('pagar', { busca: 'contrato-1', todosVencimentos: 'true' })).total).toBe(12);
    expect((await listarOk('pagar', { busca: 'imobiliaria', todosVencimentos: 'true' })).total).toBe(12);

    // A caderneta: a baixa parcial da 1ª muda o pago e o saldo dos totais.
    await baixar(caderno.parcelas[0]!.id, '50.00');
    const rec = await listarOk('receber', { pessoaId: cliente, todosVencimentos: 'true' });
    expect(rec.totais).toEqual({ quantidade: 2, total: '300.00', pago: '50.00', saldo: '250.00' });
    expect(rec.itens[0]).toMatchObject({ situacaoExibida: 'parcial', valorPago: '50.00', saldo: '100.00' });
    // Os filtros de situação (o padrão: Em aberto, Atrasada, Parcial; "todas" = sem filtro).
    expect(
      (
        await listarOk('receber', { pessoaId: cliente, todosVencimentos: 'true', situacoes: 'parcial' })
      ).itens.map((l) => l.numero),
    ).toEqual([1]);
    expect(
      (
        await listarOk('receber', { pessoaId: cliente, todosVencimentos: 'true', situacoes: 'em_aberto' })
      ).itens.map((l) => l.numero),
    ).toEqual([2]);
    // A conta corrente das baixas e a forma.
    expect(
      (await listarOk('receber', { todosVencimentos: 'true', contaCorrenteId: banco })).itens.map(
        (l) => l.parcelaId,
      ),
    ).toEqual([caderno.parcelas[0]!.id]);
    expect((await listarOk('receber', { todosVencimentos: 'true', formaPagamentoId: caderneta })).total).toBe(
      2,
    );
    // A origem: a manual.
    expect(
      (await listarOk('receber', { pessoaId: cliente, todosVencimentos: 'true', origem: 'manual' })).total,
    ).toBe(2);
    expect(
      (await listarOk('receber', { pessoaId: cliente, todosVencimentos: 'true', origem: 'venda_pdv' })).total,
    ).toBe(0);
  });

  it('as parcelas do formulário: o resto no 1º centavo e 31/01 → 28/02 → 31/03', async () => {
    const pessoa = await novaPessoa('Fornecedor das Parcelas');
    const parcelas = dividirParcelas('100.00', 3, '2027-01-31', { tipo: 'mensal' }).map((p) => ({
      vencimento: p.vencimento,
      valor: p.valor,
    }));
    const c = await criarOk('pagar', corpoConta({ pessoaId: pessoa, parcelas }));
    expect(c.parcelas.map((p) => [p.vencimento, p.valor])).toEqual([
      ['2027-01-31', '33.34'],
      ['2027-02-28', '33.33'],
      ['2027-03-31', '33.33'],
    ]);
    expect(c.valorTotal).toBe('100.00');
  });
});

describe('listagem: a Atrasada no fuso da loja, a loja de treino e a exportação', () => {
  it('a mesma data de vencimento é Atrasada na loja onde já é amanhã, e Em aberto na outra', async () => {
    const pessoa = await novaPessoa('Fornecedor dos Fusos');
    const { d } = await umaLinha<{ d: string }>(
      "select (now() at time zone 'Pacific/Pago_Pago')::date::text as d",
    );
    const leste = await criarOk(
      'pagar',
      corpoConta({ pessoaId: pessoa, lojaId: lojaLeste, parcelas: [{ vencimento: d, valor: '10,00' }] }),
    );
    const oeste = await criarOk(
      'pagar',
      corpoConta({ pessoaId: pessoa, lojaId: lojaOeste, parcelas: [{ vencimento: d, valor: '20,00' }] }),
    );
    expect(leste.parcelas[0]!.situacaoExibida).toBe('atrasada');
    expect(oeste.parcelas[0]!.situacaoExibida).toBe('em_aberto');
    const l = await listarOk('pagar', { pessoaId: pessoa, todosVencimentos: 'true' });
    expect(Object.fromEntries(l.itens.map((i) => [i.lojaId, i.situacaoExibida]))).toEqual({
      [lojaLeste]: 'atrasada',
      [lojaOeste]: 'em_aberto',
    });
    const atrasadas = await listarOk('pagar', {
      pessoaId: pessoa,
      todosVencimentos: 'true',
      situacoes: 'atrasada',
    });
    expect(atrasadas.itens.map((i) => i.lojaId)).toEqual([lojaLeste]);
    expect(atrasadas.totais.saldo).toBe('10.00');
    const abertas = await listarOk('pagar', {
      pessoaId: pessoa,
      todosVencimentos: 'true',
      situacoes: 'em_aberto',
    });
    expect(abertas.itens.map((i) => i.lojaId)).toEqual([lojaOeste]);
  });

  it('a loja de treino fica fora por padrão e entra com o filtro', async () => {
    const pessoa = await novaPessoa('Fornecedor do Treino');
    await criarOk('pagar', corpoConta({ pessoaId: pessoa, lojaId: lojaTreino }));
    expect((await listarOk('pagar', { pessoaId: pessoa, todosVencimentos: 'true' })).total).toBe(0);
    expect(
      (await listarOk('pagar', { pessoaId: pessoa, todosVencimentos: 'true', treino: 'incluir' })).total,
    ).toBe(1);
  });

  it('o plano inclui os filhos; a exportação traz as linhas da tela, na mesma ordem', async () => {
    const pessoa = await novaPessoa('Fornecedor Exportado');
    const c = await criarOk(
      'pagar',
      corpoConta({
        pessoaId: pessoa,
        descricao: 'Energia',
        parcelas: [
          { vencimento: dia(2), valor: '30,00' },
          { vencimento: dia(1), valor: '40,00' },
        ],
      }),
    );
    const { pai_id } = await umaLinha<{ pai_id: string }>('select pai_id from planos_contas where id = $1', [
      despesa,
    ]);
    expect(
      (await listarOk('pagar', { pessoaId: pessoa, todosVencimentos: 'true', planoContasId: pai_id })).total,
    ).toBe(2);
    const r = await amb
      .http()
      .get('/api/contas-pagar/exportacao')
      .query({ pessoaId: pessoa, todosVencimentos: 'true', formato: 'xlsx' })
      .set(bearer(admin))
      .buffer(true)
      .parse((res, cb) => {
        const partes: Buffer[] = [];
        res.on('data', (p: Buffer) => partes.push(p));
        res.on('end', () => cb(null, Buffer.concat(partes)));
      });
    expect(r.status, (r.body as Buffer).toString('utf8').slice(0, 300)).toBe(200);
    const livro = new ExcelJS.Workbook();
    await livro.xlsx.load(r.body as unknown as ArrayBuffer);
    const linhas: unknown[][] = [];
    livro.worksheets[0]!.eachRow((l) => linhas.push((l.values as unknown[]).slice(1)));
    const cab = linhas[0] as string[];
    const parcela = cab.indexOf('Parcela');
    const total = cab.indexOf('Total');
    expect(linhas.slice(1).map((l) => [l[parcela], l[total]])).toEqual([
      ['2/2', 40],
      ['1/2', 30],
    ]);
    expect(c.parcelas).toHaveLength(2);
    // Sem `contas_pagar.exportar` nem `relatorios.exportar`: 403.
    const sem = await amb
      .http()
      .get('/api/contas-pagar/exportacao')
      .query({ formato: 'xlsx' })
      .set(bearer(semExcluir));
    expect(sem.status).toBe(403);
  });
});

describe('alteração, exclusão e cancelamento', () => {
  it('a parcela com baixa fica como está; as outras mudam; a que sai do fim é excluída e volta depois', async () => {
    const pessoa = await novaPessoa('Fornecedor Alterado');
    const c = await criarOk(
      'pagar',
      corpoConta({
        pessoaId: pessoa,
        parcelas: [
          { vencimento: dia(1), valor: '10,00' },
          { vencimento: dia(31), valor: '10,00' },
          { vencimento: dia(61), valor: '10,00' },
        ],
      }),
    );
    await baixar(c.parcelas[0]!.id, '4.00');
    const d1 = (await obter('pagar', c.id)).body as ContaFinanceiraDetalhe;
    expect(d1.parcelas[0]).toMatchObject({ comBaixa: true, situacao: 'parcial' });
    // Mudar a 1ª (com baixa): 422.
    const base = corpoAlteracao(d1).parcelas as Record<string, unknown>[];
    const r1 = await alterar('pagar', d1, { parcelas: [{ ...base[0], valor: '12.00' }, base[1], base[2]] });
    expect(r1.status).toBe(422);
    expect(codigoErro(r1.body)).toBe('PARCELA_COM_BAIXA');
    // Tirar a 3ª e mudar a 2ª: ok, o total é o das vivas.
    const r2 = await alterar('pagar', d1, { parcelas: [base[0], { ...base[1], valor: '15.00' }] });
    expect(r2.status, JSON.stringify(r2.body)).toBe(200);
    const d2 = r2.body as ContaFinanceiraDetalhe;
    expect(d2.parcelas.map((p) => [p.numero, p.quantidadeParcelas, p.valor])).toEqual([
      [1, 2, '10.00'],
      [2, 2, '15.00'],
    ]);
    expect(d2.valorTotal).toBe('25.00');
    // A 3ª volta (a linha excluída do número 3 é reaproveitada: o índice único vale também para ela).
    const r3 = await alterar('pagar', d2, {
      parcelas: [...(corpoAlteracao(d2).parcelas as unknown[]), { vencimento: dia(90), valor: '5,00' }],
    });
    expect(r3.status, JSON.stringify(r3.body)).toBe(200);
    const d3 = r3.body as ContaFinanceiraDetalhe;
    expect(d3.parcelas.map((p) => [p.numero, p.quantidadeParcelas, p.valor, p.vencimento])).toEqual([
      [1, 3, '10.00', dia(1)],
      [2, 3, '15.00', dia(31)],
      [3, 3, '5.00', dia(90)],
    ]);
    expect(d3.valorTotal).toBe('30.00');
    // A versão antiga: 409.
    const r4 = await alterar('pagar', d2, { descricao: 'Outra' });
    expect(r4.status).toBe(409);
    expect(r4.body.codigo).toBe('CONFLITO_VERSAO');
    // Exclusão com baixa: recusada; cancelamento da parcela com baixa: recusado.
    const ex = await amb.http().delete(`/api/contas-pagar/${c.id}`).set(bearer(admin));
    expect(ex.status).toBe(422);
    expect(codigoErro(ex.body)).toBe('CONTA_COM_BAIXA');
    const can = await amb
      .http()
      .post(`/api/contas-pagar/${c.id}/parcelas/${d3.parcelas[0]!.id}/cancelar`)
      .set(bearer(admin))
      .send({ motivo: 'Teste' });
    expect(can.status).toBe(422);
    expect(codigoErro(can.body)).toBe('PARCELA_COM_BAIXA');
    // O cancelamento da 3ª (sem baixa) passa, com o motivo; sem `contas_pagar.excluir`: 403.
    const sem = await amb
      .http()
      .post(`/api/contas-pagar/${c.id}/parcelas/${d3.parcelas[2]!.id}/cancelar`)
      .set(bearer(semExcluir))
      .send({ motivo: 'Teste' });
    expect(sem.status).toBe(403);
    const ok = await amb
      .http()
      .post(`/api/contas-pagar/${c.id}/parcelas/${d3.parcelas[2]!.id}/cancelar`)
      .set(bearer(admin))
      .send({ motivo: 'Lançada a mais' });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect((ok.body as ContaFinanceiraDetalhe).parcelas[2]).toMatchObject({
      situacao: 'cancelada',
      motivoCancelamento: 'Lançada a mais',
      saldo: '0.00',
    });
  });

  it('a conta sem baixa se exclui (manual); a de origem automática só muda vencimento, código, plano e observações', async () => {
    const pessoa = await novaPessoa('Fornecedor da Nota');
    const livre = await criarOk('pagar', corpoConta({ pessoaId: pessoa }));
    expect((await amb.http().delete(`/api/contas-pagar/${livre.id}`).set(bearer(admin))).status).toBe(204);
    expect((await obter('pagar', livre.id)).status).toBe(404);
    // A conta da NF-e de entrada (o gerador do F4-B12): a origem `nota_entrada`.
    const { id } = await tx((t) =>
      criarConta(t, erp(), {
        tipo: 'pagar',
        origem: 'nota_entrada',
        origemId: '00000000-0000-4000-8000-000000000001',
        pessoaId: pessoa,
        descricao: 'NF-e 123',
        documento: '123',
        lojaId: loja1,
        planoContasId: despesa,
        dataLancamento: hoje,
        competencia: `${hoje.slice(0, 7)}-01`,
        parcelas: [
          { vencimento: dia(10), valor: '50.00' },
          { vencimento: dia(40), valor: '50.00' },
        ],
      }),
    );
    const d = (await obter('pagar', id)).body as ContaFinanceiraDetalhe;
    expect(d.edicao).toEqual({ valores: false, pessoaLoja: false, excluir: false, cancelar: true });
    const base = corpoAlteracao(d).parcelas as Record<string, unknown>[];
    const valor = await alterar('pagar', d, { parcelas: [{ ...base[0], valor: '60.00' }, base[1]] });
    expect(valor.status).toBe(422);
    expect(codigoErro(valor.body)).toBe('ORIGEM_AUTOMATICA');
    expect(Object.keys(valor.body.campos)).toEqual(['parcelas.0.valor']);
    const loja = await alterar('pagar', d, { lojaId: loja2, documento: '124' });
    expect(Object.keys(loja.body.campos).sort()).toEqual(['documento', 'lojaId']);
    const ok = await alterar('pagar', d, {
      planoContasId: outraDespesa,
      observacoes: 'Conferida',
      parcelas: [{ ...base[0], vencimento: dia(12), codigoBarrasPix: 'linha livre' }, base[1]],
    });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    const d2 = ok.body as ContaFinanceiraDetalhe;
    expect(d2).toMatchObject({ planoContasId: outraDespesa, observacoes: 'Conferida' });
    expect(d2.parcelas[0]).toMatchObject({ vencimento: dia(12), codigoBarrasPix: 'linha livre' });
    // O código que não se lê é guardado e avisado.
    expect(d2.avisos).toEqual([expect.stringContaining('Parcela 1: código de barras/PIX não reconhecido')]);
    const ex = await amb.http().delete(`/api/contas-pagar/${id}`).set(bearer(admin));
    expect(ex.status).toBe(422);
    expect(codigoErro(ex.body)).toBe('ORIGEM_COM_DOCUMENTO');
  });
});

describe('alteração: as conferências que só o PUT tem', () => {
  it('o plano é conferido de novo quando a loja ou o plano mudam (o plano fora da loja: 422)', async () => {
    const pessoa = await novaPessoa('Fornecedor do Plano na Alteração');
    await consultar(
      emp.nomeBanco,
      'insert into planos_contas_lojas (plano_contas_id, loja_id) values ($1, $2)',
      [outraDespesa, loja2],
    );
    try {
      // A conta da Loja 2 com o plano só dela: levada à Loja 1, o plano não vale.
      const daLoja2 = await criarOk(
        'pagar',
        corpoConta({ pessoaId: pessoa, planoContasId: outraDespesa, lojaId: loja2 }),
      );
      const loja = await alterar('pagar', daLoja2, { lojaId: loja1 });
      expect(loja.status).toBe(422);
      expect(Object.keys(loja.body.campos)).toEqual(['planoContasId']);
      // A conta da Loja 1 que troca para o plano só da Loja 2.
      const daLoja1 = await criarOk('pagar', corpoConta({ pessoaId: pessoa }));
      const plano = await alterar('pagar', daLoja1, { planoContasId: outraDespesa });
      expect(plano.status).toBe(422);
      expect(Object.keys(plano.body.campos)).toEqual(['planoContasId']);
      // As duas juntas (a loja e o plano dela) passam.
      const ok = await alterar('pagar', daLoja1, { planoContasId: outraDespesa, lojaId: loja2 });
      expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    } finally {
      await consultar(
        emp.nomeBanco,
        'update planos_contas_lojas set excluido_em = now() where plano_contas_id = $1 and excluido_em is null',
        [outraDespesa],
      );
    }
  });

  it('a duplicidade é conferida de novo quando o documento muda: 409 até confirmar', async () => {
    const pessoa = await novaPessoa('Fornecedor Duplicado na Alteração');
    const a = await criarOk('pagar', corpoConta({ pessoaId: pessoa, documento: 'NF 900' }));
    const b = await criarOk('pagar', corpoConta({ pessoaId: pessoa, documento: 'NF 901' }));
    const r = await alterar('pagar', b, { documento: ' nf 900 ' });
    expect(r.status).toBe(409);
    expect(r.body.detalhes).toMatchObject({
      codigo: 'DUPLICIDADE_PROVAVEL',
      contaId: a.id,
      contaCodigo: a.codigo,
    });
    // A própria conta não conta, e sem mudar pessoa, documento nem total não há conferência.
    expect((await alterar('pagar', a, { observacoes: 'Conferida' })).status).toBe(200);
    const ok = await alterar('pagar', b, { documento: 'NF 900', confirmarDuplicidade: true });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect((ok.body as ContaFinanceiraDetalhe).documento).toBe('NF 900');
  });

  it('a forma nova grava o snapshot novo, e o crédito da pessoa de antes e de depois é refeito', async () => {
    const antes = await novaPessoa('Cliente de Antes');
    const depois = await novaPessoa('Cliente de Depois');
    const c = await criarOk('receber', corpoConta({ pessoaId: antes, planoContasId: receita }));
    expect(c).toMatchObject({ formaPagamentoId: null, taxaPct: null, diasRecebimento: null });
    expect(await saldoCredito(antes)).toBe('0.00');
    // A caderneta: o snapshot do cadastro e a dívida no crédito.
    const r1 = await alterar('receber', c, { formaPagamentoId: caderneta });
    expect(r1.status, JSON.stringify(r1.body)).toBe(200);
    const d1 = r1.body as ContaFinanceiraDetalhe;
    const f = await umaLinha<{ conta_corrente_id: string | null; dias_recebimento: number }>(
      'select conta_corrente_id, dias_recebimento from formas_pagamento where id = $1',
      [caderneta],
    );
    expect(d1).toMatchObject({
      formaPagamentoId: caderneta,
      contaCorrentePrevistaId: f.conta_corrente_id,
      diasRecebimento: f.dias_recebimento,
    });
    expect(d1.taxaPct).not.toBeNull();
    expect(await saldoCredito(antes)).toBe('100.00');
    // Outra pessoa: a dívida sai de uma e vai para a outra.
    const r2 = await alterar('receber', d1, { pessoaId: depois });
    expect(r2.status, JSON.stringify(r2.body)).toBe(200);
    expect([await saldoCredito(antes), await saldoCredito(depois)]).toEqual(['0.00', '100.00']);
    // Sem a forma: sai do crédito, e o snapshot fica vazio.
    const r3 = await alterar('receber', r2.body as ContaFinanceiraDetalhe, { formaPagamentoId: null });
    expect(r3.status, JSON.stringify(r3.body)).toBe(200);
    expect(r3.body).toMatchObject({ formaPagamentoId: null, taxaPct: null, diasRecebimento: null });
    expect(await saldoCredito(depois)).toBe('0.00');
  });
});

describe('regras do lançamento', () => {
  it('duplicidade provável: 409 até confirmar', async () => {
    const pessoa = await novaPessoa('Fornecedor Duplicado');
    const primeira = await criarOk('pagar', corpoConta({ pessoaId: pessoa, documento: 'NF 77' }));
    const r = await criar('pagar', corpoConta({ pessoaId: pessoa, documento: ' nf 77 ' }));
    expect(r.status).toBe(409);
    expect(r.body.detalhes).toMatchObject({
      codigo: 'DUPLICIDADE_PROVAVEL',
      contaId: primeira.id,
      contaCodigo: primeira.codigo,
    });
    await criarOk('pagar', corpoConta({ pessoaId: pessoa, documento: 'NF 77', confirmarDuplicidade: true }));
    // Outro valor não é duplicidade.
    await criarOk(
      'pagar',
      corpoConta({ pessoaId: pessoa, documento: 'NF 77', parcelas: [{ vencimento: hoje, valor: '101,00' }] }),
    );
  });

  it('o plano: sintético, de outro tipo ou fora da loja dá 422; a loja fora das permitidas dá 403', async () => {
    const pessoa = await novaPessoa('Fornecedor dos Planos');
    for (const planoContasId of [sintetico, receita]) {
      const r = await criar('pagar', corpoConta({ pessoaId: pessoa, planoContasId }));
      expect(r.status).toBe(422);
      expect(Object.keys(r.body.campos)).toEqual(['planoContasId']);
    }
    // O plano só da Loja 2.
    await consultar(
      emp.nomeBanco,
      'insert into planos_contas_lojas (plano_contas_id, loja_id) values ($1, $2)',
      [outraDespesa, loja2],
    );
    try {
      const fora = await criar('pagar', corpoConta({ pessoaId: pessoa, planoContasId: outraDespesa }));
      expect(fora.status).toBe(422);
      expect(fora.body.campos.planoContasId).toBeTruthy();
      await criarOk('pagar', corpoConta({ pessoaId: pessoa, planoContasId: outraDespesa, lojaId: loja2 }));
    } finally {
      await consultar(
        emp.nomeBanco,
        'update planos_contas_lojas set excluido_em = now() where plano_contas_id = $1',
        [outraDespesa],
      );
    }
    // O usuário só da Loja 1 não lança na Loja 2.
    const r = await criar('pagar', corpoConta({ pessoaId: pessoa, lojaId: loja2 }), restrito);
    expect(r.status).toBe(403);
  });

  it('a conta de outra loja some da listagem e dá 403 no detalhe, na alteração e na exclusão', async () => {
    const pessoa = await novaPessoa('Fornecedor da Loja 2');
    const c = await criarOk('pagar', corpoConta({ pessoaId: pessoa, lojaId: loja2 }));
    expect((await listarOk('pagar', { pessoaId: pessoa, todosVencimentos: 'true' }, restrito)).total).toBe(0);
    expect((await listar('pagar', { lojaId: loja2 }, restrito)).status).toBe(403);
    expect((await obter('pagar', c.id, restrito)).status).toBe(403);
    expect((await alterar('pagar', c, { descricao: 'x' }, restrito)).status).toBe(403);
    expect((await amb.http().delete(`/api/contas-pagar/${c.id}`).set(bearer(restrito))).status).toBe(403);
    // A conta a pagar não abre pela rota do receber.
    expect((await obter('receber', c.id)).status).toBe(404);
  });

  it('a forma de consumo interno não gera conta; a forma grava o snapshot', async () => {
    const pessoa = await novaPessoa('Cliente Snapshot');
    const consumo = await consultar<{ id: string }>(
      emp.nomeBanco,
      "select id from formas_pagamento where tipo_forma = 'consumo_interno' and excluido_em is null limit 1",
    );
    expect(consumo[0]).toBeDefined();
    // Ativada (o seed a traz inativa): a recusa é a do consumo interno, não a da forma inativa.
    await consultar(emp.nomeBanco, 'update formas_pagamento set ativa = true where id = $1', [
      consumo[0]!.id,
    ]);
    try {
      const r = await criar(
        'receber',
        corpoConta({ pessoaId: pessoa, planoContasId: receita, formaPagamentoId: consumo[0]!.id }),
      );
      expect(r.status).toBe(422);
      expect(r.body.campos.formaPagamentoId).toEqual(['Forma de consumo interno']);
    } finally {
      await consultar(emp.nomeBanco, 'update formas_pagamento set ativa = false where id = $1', [
        consumo[0]!.id,
      ]);
    }
    const c = await criarOk(
      'receber',
      corpoConta({ pessoaId: pessoa, planoContasId: receita, formaPagamentoId: caderneta }),
    );
    const f = await umaLinha<{
      conta_corrente_id: string | null;
      taxa_pct: string;
      dias_recebimento: number;
    }>('select conta_corrente_id, taxa_pct::text, dias_recebimento from formas_pagamento where id = $1', [
      caderneta,
    ]);
    expect(c.contaCorrentePrevistaId).toBe(f.conta_corrente_id);
    expect(c.diasRecebimento).toBe(f.dias_recebimento);
  });

  it('os anexos: o envio do destino da conta é ligado, o de outra loja é recusado e o que sai da lista é excluído', async () => {
    const pessoa = await novaPessoa('Fornecedor dos Anexos');
    const anexo = async (lojaId: string, entidade = 'contas_pagar') =>
      (
        await umaLinha<{ id: string }>(
          `insert into arquivos (chave_armazenamento, nome_original, tipo_mime, tamanho_bytes, sha256, categoria,
                                 entidade, loja_id)
           values ('x/' || gen_random_uuid(), 'boleto.pdf', 'application/pdf', 10, repeat('0', 64),
                   'anexo_financeiro', $2, $1) returning id`,
          [lojaId, entidade],
        )
      ).id;
    const a1 = await anexo(loja1);
    const a2 = await anexo(loja1);
    const deOutraLoja = await anexo(loja2);
    const doReceber = await anexo(loja1, 'contas_receber');
    for (const anexoIds of [[deOutraLoja], [doReceber]]) {
      const r = await criar('pagar', corpoConta({ pessoaId: pessoa, anexoIds }));
      expect(r.status).toBe(422);
      expect(r.body.campos.anexoIds).toBeTruthy();
    }
    const c = await criarOk('pagar', corpoConta({ pessoaId: pessoa, anexoIds: [a1, a2] }));
    expect(c.anexos.map((a) => a.id).sort()).toEqual([a1, a2].sort());
    const r = await alterar('pagar', c, { anexoIds: [a2], lojaId: loja2 });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect((r.body as ContaFinanceiraDetalhe).anexos.map((a) => a.id)).toEqual([a2]);
    const linhas = await consultar<{ id: string; registro_id: string; loja_id: string; excluido: boolean }>(
      emp.nomeBanco,
      'select id, registro_id, loja_id, excluido_em is not null as excluido from arquivos where id = any($1::uuid[])',
      [[a1, a2]],
    );
    expect(Object.fromEntries(linhas.map((l) => [l.id, [l.registro_id, l.loja_id, l.excluido]]))).toEqual({
      [a1]: [c.id, loja1, true],
      [a2]: [c.id, loja2, false],
    });
  });
});

describe('renegociação', () => {
  it('a parcial entra só pelo saldo, as antigas ficam Renegociadas, a soma é conferida, e o desfazer devolve', async () => {
    const cliente = await novaPessoa('Cliente Renegociado');
    const outro = await novaPessoa('Outro Cliente');
    const c = await criarOk(
      'receber',
      corpoConta({
        pessoaId: cliente,
        planoContasId: receita,
        formaPagamentoId: caderneta,
        parcelas: [
          { vencimento: dia(-40), valor: '100,00' },
          { vencimento: dia(-10), valor: '100,00' },
        ],
      }),
    );
    const doOutro = await criarOk(
      'receber',
      corpoConta({
        pessoaId: outro,
        planoContasId: receita,
        parcelas: [{ vencimento: dia(-5), valor: '10,00' }],
      }),
    );
    await baixar(c.parcelas[0]!.id, '30.00');
    const p1 = c.parcelas[0]!.id;
    const p2 = c.parcelas[1]!.id;
    const corpo = (mudar: Record<string, unknown> = {}) => ({
      parcelaIds: [p1, p2],
      descricao: 'Renegociação da caderneta',
      lojaId: loja1,
      planoContasId: receita,
      dataLancamento: hoje,
      competencia: `${hoje.slice(0, 7)}-01`,
      formaPagamentoId: caderneta,
      juros: '10,00',
      parcelas: [
        { vencimento: dia(30), valor: '90,00' },
        { vencimento: dia(60), valor: '90,00' },
      ],
      ...mudar,
    });
    const reneg = (b: Record<string, unknown>, token = admin) =>
      amb.http().post('/api/contas-receber/renegociacoes').set(bearer(token)).send(b);
    // De duas pessoas: recusada.
    const duas = await reneg(corpo({ parcelaIds: [p1, doOutro.parcelas[0]!.id] }));
    expect(duas.status).toBe(422);
    expect(codigoErro(duas.body)).toBe('PESSOAS_DIFERENTES');
    // A soma errada (o saldo é 70 + 100, mais 10 de juros = 180).
    const errada = await reneg(corpo({ juros: '0' }));
    expect(errada.status).toBe(422);
    expect(errada.body.campos.parcelas).toBeTruthy();
    // As duas permissões (F4-Q13): sem `contas_receber.criar` ou sem `contas_receber.editar`, 403.
    expect((await reneg(corpo(), receberSemEditar)).status).toBe(403);
    expect((await reneg(corpo(), receberSemCriar)).status).toBe(403);
    const ok = await reneg(corpo());
    expect(ok.status, JSON.stringify(ok.body)).toBe(201);
    expect(ok.body.total).toBe('180.00');
    const nova = (await obter('receber', ok.body.id)).body as ContaFinanceiraDetalhe;
    expect(nova).toMatchObject({ origem: 'renegociacao', valorTotal: '180.00', pessoaId: cliente });
    // Na ordem do detalhe (a conta e o número da parcela).
    expect(nova.renegociadas.map((r) => [r.parcelaId, r.saldo])).toEqual([
      [p1, '70.00'],
      [p2, '100.00'],
    ]);
    const antiga = (await obter('receber', c.id)).body as ContaFinanceiraDetalhe;
    expect(antiga.parcelas.map((p) => [p.situacao, p.renegociadaEmContaId, p.saldo])).toEqual([
      ['renegociada', nova.id, '0.00'],
      ['renegociada', nova.id, '0.00'],
    ]);
    // O crédito: só as parcelas novas devem (a baixa de 30 ficou na antiga).
    expect(
      await umaLinha('select saldo_aberto::text from saldos_credito_pessoas where pessoa_id = $1', [cliente]),
    ).toEqual({ saldo_aberto: '180.00' });
    // A renegociada não se renegocia de novo, e a conta com parcela renegociada não se exclui.
    expect(codigoErro((await reneg(corpo({ parcelaIds: [p2] }))).body)).toBe('PARCELA_NAO_RENEGOCIAVEL');
    const ex = await amb.http().delete(`/api/contas-receber/${c.id}`).set(bearer(admin));
    expect(codigoErro(ex.body)).toBe('PARCELA_RENEGOCIADA');
    // A listagem: a renegociada sai do padrão e entra com o filtro.
    const padrao = await listarOk('receber', { pessoaId: cliente, todosVencimentos: 'true' });
    expect(padrao.itens.map((l) => l.contaId)).toEqual([nova.id, nova.id]);
    const renegociadas = await listarOk('receber', {
      pessoaId: cliente,
      todosVencimentos: 'true',
      situacoes: 'renegociada',
    });
    expect(renegociadas.totais).toMatchObject({
      quantidade: 2,
      total: '200.00',
      pago: '30.00',
      saldo: '0.00',
    });

    // O desfazer pede as mesmas duas permissões.
    for (const token of [receberSemEditar, receberSemCriar])
      expect(
        (await amb.http().post(`/api/contas-receber/${nova.id}/desfazer-renegociacao`).set(bearer(token)))
          .status,
      ).toBe(403);
    // Desfazer: a conta nova com baixa não desfaz.
    const b = await baixar(nova.parcelas[0]!.id, '5.00');
    expect(b.situacao).toBe('parcial');
    const comBaixa = await amb
      .http()
      .post(`/api/contas-receber/${nova.id}/desfazer-renegociacao`)
      .set(bearer(admin));
    expect(codigoErro(comBaixa.body)).toBe('CONTA_COM_BAIXA');
    // O estorno da baixa (a rota é do F4-B8): a conta nova volta a não ter baixa válida.
    await tx((t) => estornarBaixa(t, erp(), b.baixaId, 'Lançada errada'));
    const desfeito = await amb
      .http()
      .post(`/api/contas-receber/${nova.id}/desfazer-renegociacao`)
      .set(bearer(admin));
    expect(desfeito.status, JSON.stringify(desfeito.body)).toBe(204);
    expect((await obter('receber', nova.id)).status).toBe(404);
    const volta = (await obter('receber', c.id)).body as ContaFinanceiraDetalhe;
    expect(volta.parcelas.map((p) => [p.situacao, p.renegociadaEmContaId, p.saldo])).toEqual([
      ['parcial', null, '70.00'],
      ['em_aberto', null, '100.00'],
    ]);
    expect(
      await umaLinha('select saldo_aberto::text from saldos_credito_pessoas where pessoa_id = $1', [cliente]),
    ).toEqual({ saldo_aberto: '170.00' });
  });

  const corpoReneg = (parcelaIds: string[], parcelas: string[], mudar: Record<string, unknown> = {}) => ({
    parcelaIds,
    descricao: 'Acordo',
    lojaId: loja1,
    planoContasId: receita,
    dataLancamento: hoje,
    competencia: `${hoje.slice(0, 7)}-01`,
    parcelas: parcelas.map((valor, i) => ({ vencimento: dia(30 * (i + 1)), valor })),
    ...mudar,
  });
  const renegociarOk = async (corpo: Record<string, unknown>, tipo: 'pagar' | 'receber' = 'receber') => {
    const r = await amb
      .http()
      .post(`${rota(tipo)}/renegociacoes`)
      .set(bearer(admin))
      .send(corpo);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    return (await obter(tipo, r.body.id)).body as ContaFinanceiraDetalhe;
  };
  const desfazer = (id: string, tipo: 'pagar' | 'receber' = 'receber') =>
    amb
      .http()
      .post(`${rota(tipo)}/${id}/desfazer-renegociacao`)
      .set(bearer(admin));

  it('a renegociação entre lojas: quem vê só a Loja 1 não vê as parcelas nem a conta da Loja 2', async () => {
    const contaDe = (pessoaId: string, lojaId: string, valor: string) =>
      criarOk(
        'receber',
        corpoConta({
          pessoaId,
          lojaId,
          planoContasId: receita,
          formaPagamentoId: caderneta,
          parcelas: [{ vencimento: dia(-10), valor }],
        }),
      );
    // As dívidas das duas lojas levadas a uma conta da Loja 1.
    const cliente = await novaPessoa('Cliente das Duas Lojas');
    const daLoja1 = await contaDe(cliente, loja1, '100,00');
    const daLoja2 = await contaDe(cliente, loja2, '50,00');
    const nova = await renegociarOk(
      corpoReneg([daLoja1.parcelas[0]!.id, daLoja2.parcelas[0]!.id], ['150,00'], {
        formaPagamentoId: caderneta,
      }),
    );
    expect(nova.renegociadas.map((r) => r.contaId)).toEqual([daLoja1.id, daLoja2.id]);
    const vista = await obter('receber', nova.id, restrito);
    expect(vista.status).toBe(200);
    expect((vista.body as ContaFinanceiraDetalhe).renegociadas.map((r) => [r.contaId, r.saldo])).toEqual([
      [daLoja1.id, '100.00'],
    ]);
    // A dívida da Loja 1 levada a uma conta da Loja 2: a parcela antiga não aponta para ela.
    const outro = await novaPessoa('Cliente que Mudou de Loja');
    const antiga = await contaDe(outro, loja1, '30,00');
    const naLoja2 = await renegociarOk(
      corpoReneg([antiga.parcelas[0]!.id], ['30,00'], { lojaId: loja2, formaPagamentoId: caderneta }),
    );
    const doAdmin = (await obter('receber', antiga.id)).body as ContaFinanceiraDetalhe;
    expect(doAdmin.parcelas.map((p) => [p.renegociadaEmContaId, p.renegociadaEmContaCodigo])).toEqual([
      [naLoja2.id, naLoja2.codigo],
    ]);
    const doRestrito = (await obter('receber', antiga.id, restrito)).body as ContaFinanceiraDetalhe;
    expect(
      doRestrito.parcelas.map((p) => [p.situacao, p.renegociadaEmContaId, p.renegociadaEmContaCodigo]),
    ).toEqual([['renegociada', null, null]]);
  });

  it('em cadeia (A → B → C): B não se desfaz antes de C; sem a forma, a conta nova herda a caderneta', async () => {
    const cliente = await novaPessoa('Cliente da Cadeia');
    const a = await criarOk(
      'receber',
      corpoConta({
        pessoaId: cliente,
        planoContasId: receita,
        formaPagamentoId: caderneta,
        parcelas: [
          { vencimento: dia(-20), valor: '100,00' },
          { vencimento: dia(-10), valor: '100,00' },
        ],
      }),
    );
    expect(await saldoCredito(cliente)).toBe('200.00');
    // Sem `formaPagamentoId`: a caderneta das parcelas renegociadas (a dívida continua no crédito).
    const b = await renegociarOk(corpoReneg([a.parcelas[0]!.id, a.parcelas[1]!.id], ['100,00', '100,00']));
    expect(b.formaPagamentoId).toBe(caderneta);
    expect(await saldoCredito(cliente)).toBe('200.00');
    const c = await renegociarOk(corpoReneg([b.parcelas[0]!.id, b.parcelas[1]!.id], ['200,00']));
    expect(c.formaPagamentoId).toBe(caderneta);
    expect(await saldoCredito(cliente)).toBe('200.00');
    // B tem as parcelas renegociadas em C: desfaz-se C antes (senão a dívida contaria duas vezes).
    const antesDeC = await desfazer(b.id);
    expect(antesDeC.status).toBe(422);
    expect(codigoErro(antesDeC.body)).toBe('PARCELA_RENEGOCIADA');
    expect(antesDeC.body.mensagem).toContain(`conta ${c.codigo}`);
    expect(await saldoCredito(cliente)).toBe('200.00');
    // C desfeita: B volta; depois B desfeita: A volta. A dívida é sempre a mesma.
    expect((await desfazer(c.id)).status).toBe(204);
    const bDeVolta = (await obter('receber', b.id)).body as ContaFinanceiraDetalhe;
    expect(bDeVolta.parcelas.map((p) => [p.situacao, p.renegociadaEmContaId])).toEqual([
      ['em_aberto', null],
      ['em_aberto', null],
    ]);
    expect(await saldoCredito(cliente)).toBe('200.00');
    expect((await desfazer(b.id)).status).toBe(204);
    const aDeVolta = (await obter('receber', a.id)).body as ContaFinanceiraDetalhe;
    expect(aDeVolta.parcelas.map((p) => [p.situacao, p.renegociadaEmContaId])).toEqual([
      ['em_aberto', null],
      ['em_aberto', null],
    ]);
    expect(await saldoCredito(cliente)).toBe('200.00');
  });

  it('a forma: de formas de crédito diferentes pede a escolha (422); a escolhida de propósito vale', async () => {
    const cliente = await novaPessoa('Cliente de Duas Formas');
    const conta = (formaPagamentoId: string) =>
      criarOk(
        'receber',
        corpoConta({
          pessoaId: cliente,
          planoContasId: receita,
          formaPagamentoId,
          parcelas: [{ vencimento: dia(-3), valor: '50,00' }],
        }),
      );
    const daCaderneta = await conta(caderneta);
    const doBoleto = await conta(boleto);
    const ids = [daCaderneta.parcelas[0]!.id, doBoleto.parcelas[0]!.id];
    const duas = await amb
      .http()
      .post('/api/contas-receber/renegociacoes')
      .set(bearer(admin))
      .send(corpoReneg(ids, ['100,00']));
    expect(duas.status).toBe(422);
    expect(Object.keys(duas.body.campos)).toEqual(['formaPagamentoId']);
    // O acordo no PIX, escolhido: a conta nova fica no PIX e a dívida sai do crédito.
    const noPix = await renegociarOk(corpoReneg(ids, ['100,00'], { formaPagamentoId: pix }));
    expect(noPix.formaPagamentoId).toBe(pix);
    expect(await saldoCredito(cliente)).toBe('0.00');
  });

  it('o desfazer que esperou a trava da parcela vê a baixa gravada por quem a segurava (no pagar, sem a 7300001)', async () => {
    const fornecedor = await novaPessoa('Fornecedor do Acordo');
    const antiga = await criarOk(
      'pagar',
      corpoConta({ pessoaId: fornecedor, parcelas: [{ vencimento: dia(-5), valor: '50,00' }] }),
    );
    const nova = await renegociarOk(
      corpoReneg([antiga.parcelas[0]!.id], ['50,00'], { planoContasId: despesa }),
      'pagar',
    );
    // A baixa segura a parcela nova (e a grava) até o desfazer chegar à trava dela.
    const { aberto, abrir } = portao();
    const { aberto: gravada, abrir: avisarGravada } = portao();
    const baixa = tx(async (t) => {
      const b = await baixarParcela(t, erp(), nova.parcelas[0]!.id, {
        dataPagamento: hoje,
        valorPago: '10.00',
        contaCorrenteId: banco,
      });
      avisarGravada();
      await aberto;
      return b;
    });
    await gravada;
    const pedido = desfazer(nova.id, 'pagar').then((r) => r);
    await esperarAlguemNaTrava();
    abrir();
    await baixa;
    const r = await pedido;
    expect(r.status).toBe(422);
    expect(codigoErro(r.body)).toBe('CONTA_COM_BAIXA');
    expect((await obter('pagar', nova.id)).status).toBe(200);
    expect(((await obter('pagar', antiga.id)).body as ContaFinanceiraDetalhe).parcelas[0]!.situacao).toBe(
      'renegociada',
    );
  });

  it('a exclusão que esperou a trava da parcela vê a renegociação gravada no meio (no pagar, sem a 7300001)', async () => {
    const fornecedor = await novaPessoa('Fornecedor Excluído no Meio');
    const conta = await criarOk(
      'pagar',
      corpoConta({ pessoaId: fornecedor, parcelas: [{ vencimento: dia(-5), valor: '40,00' }] }),
    );
    const sessao = { lojas: null, permissoes: new Set<string>() } as unknown as SessaoErp;
    const dados = renegociacaoSchema.parse(
      corpoReneg([conta.parcelas[0]!.id], ['40,00'], { planoContasId: despesa }),
    );
    const { aberto, abrir } = portao();
    const { aberto: gravada, abrir: avisarGravada } = portao();
    const reneg = tx(async (t) => {
      const r = await renegociarParcelas(t, erp(), sessao, 'pagar', dados);
      avisarGravada();
      await aberto;
      return r;
    });
    await gravada;
    const pedido = amb
      .http()
      .delete(`/api/contas-pagar/${conta.id}`)
      .set(bearer(admin))
      .then((r) => r);
    await esperarAlguemNaTrava();
    abrir();
    const nova = await reneg;
    const r = await pedido;
    expect(r.status).toBe(422);
    expect(codigoErro(r.body)).toBe('PARCELA_RENEGOCIADA');
    // A conta antiga continua, com o vínculo; a nova traz a renegociada.
    expect((await obter('pagar', conta.id)).status).toBe(200);
    const detalhe = (await obter('pagar', nova.id)).body as ContaFinanceiraDetalhe;
    expect(detalhe.renegociadas.map((p) => p.parcelaId)).toEqual([conta.parcelas[0]!.id]);
  });
});

describe('opções das telas (F4-B9)', () => {
  it('os planos do tipo e de passivo, as formas e as contas correntes visíveis; sem plano_contas.ver', async () => {
    const r = await amb.http().get('/api/contas-pagar/opcoes').set(bearer(admin));
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const o = r.body as OpcoesContas;
    const tipos = new Set(o.planos.map((p) => p.tipo));
    expect([...tipos].sort()).toEqual(['despesa', 'passivo']);
    // As sintéticas vêm (o filtro com os filhos), na ordem dos códigos, com o pai.
    expect(o.planos.some((p) => p.id === sintetico && p.natureza === 'sintetica')).toBe(true);
    expect(o.planos.find((p) => p.id === despesa)!.paiId).not.toBeNull();
    const receber = (await amb.http().get('/api/contas-receber/opcoes').set(bearer(admin)))
      .body as OpcoesContas;
    expect(receber.planos.some((p) => p.id === receita)).toBe(true);
    expect(receber.planos.some((p) => p.tipo === 'despesa')).toBe(false);
    // As formas são todas (o filtro do receber mostra a de consumo interno); o formulário filtra pelo shared.
    expect(o.formas.some((f) => f.tipoForma === 'consumo_interno')).toBe(true);
    expect(o.formas.find((f) => f.id === caderneta)).toMatchObject({ tipoForma: 'crediario', ativa: true });
    expect(o.contasCorrentes.some((c) => c.id === banco)).toBe(true);
  });

  it('quem vê uma loja só não recebe a conta corrente da empresa nem o plano restrito a outra loja', async () => {
    // O plano só da Loja 2 (desfeito no fim, como no teste do lançamento).
    const restrita = outraDespesa;
    await consultar(
      emp.nomeBanco,
      'insert into planos_contas_lojas (plano_contas_id, loja_id) values ($1, $2)',
      [restrita, loja2],
    );
    try {
      const todas = (await amb.http().get('/api/contas-pagar/opcoes').set(bearer(admin)))
        .body as OpcoesContas;
      expect(todas.planos.find((p) => p.id === restrita)!.lojaIds).toEqual([loja2]);
      const r = await amb.http().get('/api/contas-pagar/opcoes').set(bearer(restrito));
      expect(r.status).toBe(200);
      const o = r.body as OpcoesContas;
      expect(o.planos.some((p) => p.id === restrita)).toBe(false);
      expect(o.contasCorrentes.some((c) => c.id === banco)).toBe(false);
      expect(o.contasCorrentes.every((c) => c.lojaId === loja1)).toBe(true);
    } finally {
      await consultar(
        emp.nomeBanco,
        'update planos_contas_lojas set excluido_em = now() where plano_contas_id = $1',
        [restrita],
      );
    }
  });

  it('sem contas_*.ver: 403', async () => {
    await perfil('so_pagar', ['contas_pagar.ver']);
    await criarUsuario(emp.nomeBanco, { login: 'sopagar', perfil: 'so_pagar', lojas: [loja1] });
    const t = await amb.entrar(emp.codigo, 'sopagar', SENHA_TESTE);
    expect((await amb.http().get('/api/contas-pagar/opcoes').set(bearer(t))).status).toBe(200);
    expect((await amb.http().get('/api/contas-receber/opcoes').set(bearer(t))).status).toBe(403);
  });
});
