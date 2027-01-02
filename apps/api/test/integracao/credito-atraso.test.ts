/**
 * A projeção do crédito e a tarefa diária de atraso (Fase 4, F4-B22; MD 3.5.3, 3.5.5; SYNC 14.1; README da API ›
 * decisão 332), com o relógio falso: "passar os dias" move para trás, sem versão nova (`session_replication_role =
 * replica`), as datas que contam do hoje (o vencimento, a data das baixas, o `calculado_em` e as datas do espelho), o
 * mesmo que o relógio andar. A parcela vence e a tarefa grava o vencido uma vez; nos dias seguintes nenhuma versão nova
 * e o atraso derivado cresce; o bloqueio pela regra derivada no dia N + 1 e não no N; a baixa desbloqueia na hora; duas
 * execuções e duas instâncias; o pull do caixa com a mudança; o cliente só com o limite padrão; a base dos juros e da
 * multa no espelho (a baixa parcial no escritório e o estorno); a reconstrução do `db:recalcular-credito` (conferir e
 * corrigir, e o comando de verdade com os códigos de saída); a trava consultiva presa por outra execução; o
 * `calculado_em` no instante do "hoje" da conta (o `now()` da transação), mesmo com a gravação bem depois do começo.
 */
import { execFile } from 'node:child_process';
import { generateKeyPairSync, type KeyObject } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { atrasoCredito, bloqueadoPorAtraso, respostaPullSchema, type Ativar } from '@genesis/shared';
import { sql } from 'drizzle-orm';
import { uuidv7 } from 'uuidv7';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { lerHojeNaEmpresa } from '../../src/comum/fuso.js';
import { baixarParcela, estornarBaixa, sugestaoBaixa } from '../../src/financeiro/baixas.js';
import type { DepsFinanceiro } from '../../src/financeiro/comum.js';
import {
  CreditoAtraso,
  executorLoteCreditoDoCliente,
  PESSOAS_COM_PARCELA_QUE_VENCEU,
  PESSOAS_DO_CREDITO,
  recalcularCreditoEmLotes,
} from '../../src/financeiro/credito-atraso.js';
import { recalcularCreditoPessoa } from '../../src/financeiro/credito-pessoas.js';
import { criarConta, type NovaConta } from '../../src/financeiro/lancamentos.js';
import type { ContextoEmpresa } from '../../src/tenancy/contexto.js';
import type { DbEmpresa } from '../../src/tenancy/tenancy.js';
import {
  conectar,
  consultar,
  criarAmbiente,
  criarLoja,
  criarUsuario,
  urlDoBanco,
  type Ambiente,
  type EmpresaTeste,
} from './ambiente.js';

const PASTA_API = fileURLToPath(new URL('../..', import.meta.url));
const FIXTURES = new URL('../../../../packages/shared/testes/sync/', import.meta.url);
const ATIVAR = JSON.parse(readFileSync(new URL('ativar.requisicao.json', FIXTURES), 'utf8')) as Ativar;
const spki = (k: KeyObject) => k.export({ type: 'spki', format: 'der' }).toString('base64');

let amb: Ambiente;
let emp: EmpresaTeste;
let contexto: ContextoEmpresa;
let usuarioId: string;
let loja: string;
let planoReceita: string;
let caderneta: string;
let banco: string;
let hoje: string;
let token: string;
let cursor = 0;

type Alteracao = { tabela: string; versao: number; linha: Record<string, unknown> };

/** Um dia relativo a hoje (no fuso da empresa), `aaaa-mm-dd`. */
const dia = (n: number) =>
  new Date(Date.parse(`${hoje}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

const erp = (): DepsFinanceiro => ({
  auditoria: amb.servicos.auditoria,
  origem: { origem: 'erp', usuarioId },
});

/** Uma transação da empresa com a 7300001 (como as rotas que mexem no crédito). */
const tx = <T>(fn: (tx: DbEmpresa) => Promise<T>) =>
  amb.servicos.tenancy.executarNaEmpresa(contexto, () =>
    amb.servicos.tenancy.cx().transacao(fn, { travaVersao: true }),
  );

const umaLinha = async <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) =>
  (await consultar<T>(emp.nomeBanco, sql, params))[0]!;

async function novaPessoa(nome: string, limite: string | null = '500.00'): Promise<string> {
  return (
    await umaLinha<{ id: string }>(
      "insert into pessoas (nome, tipo, limite_compras) values ($1, 'PF', $2) returning id",
      [nome, limite],
    )
  ).id;
}

/** A conta a receber de crediário (manual, forma Caderneta): devolve as parcelas. */
async function crediario(pessoaId: string, parcelas: NovaConta['parcelas']): Promise<string[]> {
  const r = await tx((t) =>
    criarConta(t, erp(), {
      tipo: 'receber',
      origem: 'manual',
      pessoaId,
      descricao: 'Crediário do teste',
      lojaId: loja,
      planoContasId: planoReceita,
      dataLancamento: dia(-45),
      competencia: `${dia(-45).slice(0, 7)}-01`,
      formaPagamentoId: caderneta,
      parcelas,
    }),
  );
  return r.parcelaIds;
}

/**
 * O relógio falso: `n` dias se passam para as pessoas dadas (as datas que contam do hoje vão `n` dias para trás), sem
 * trigger (nem versão nova nem a imutabilidade das baixas), numa transação só.
 */
async function passarDias(n: number, pessoaIds: string[]): Promise<void> {
  const c = await conectar(emp.nomeBanco);
  try {
    await c.query('begin');
    await c.query('set local session_replication_role = replica');
    await c.query(
      `update parcelas_financeiras p set vencimento = vencimento - $2::int
         from contas_financeiras c where c.id = p.conta_id and c.pessoa_id = any($1::uuid[])`,
      [pessoaIds, n],
    );
    await c.query(
      `update baixas_financeiras b set data_pagamento = b.data_pagamento - $2::int
         from parcelas_financeiras p join contas_financeiras c on c.id = p.conta_id
        where p.id = b.parcela_id and c.pessoa_id = any($1::uuid[])`,
      [pessoaIds, n],
    );
    await c.query(
      `update saldos_credito_pessoas set calculado_em = calculado_em - make_interval(days => $2::int)
        where pessoa_id = any($1::uuid[])`,
      [pessoaIds, n],
    );
    await c.query(
      `update parcelas_credito_pessoas set vencimento = vencimento - $2::int, inicio_juros = inicio_juros - $2::int
        where pessoa_id = any($1::uuid[])`,
      [pessoaIds, n],
    );
    await c.query('commit');
  } finally {
    await c.end();
  }
}

/** A linha do saldo do crédito com a versão e o que o caixa deriva dela hoje (SYNC 14.1 item 5; PDV 16.8 item 4). */
async function credito(pessoaId: string, diasBloqueio = 30) {
  const l = await umaLinha<{
    versao: string;
    saldo_aberto: string;
    saldo_vencido: string;
    maior_atraso_dias: number;
    calculado_dia: string;
    hoje: string;
  }>(
    `select versao::text, saldo_aberto::text, saldo_vencido::text, maior_atraso_dias,
            (calculado_em at time zone 'America/Sao_Paulo')::date::text as calculado_dia,
            (now() at time zone 'America/Sao_Paulo')::date::text as hoje
       from saldos_credito_pessoas where pessoa_id = $1`,
    [pessoaId],
  );
  const atraso = atrasoCredito(l.maior_atraso_dias, l.saldo_vencido, l.calculado_dia, l.hoje);
  return { ...l, atraso, bloqueada: bloqueadoPorAtraso(atraso, diasBloqueio) };
}

const tarefa = (lote?: number) =>
  new CreditoAtraso(amb.servicos.controle, amb.servicos.resolvedor, amb.servicos.tenancy, lote);

async function configurar(chave: string, valor: string): Promise<void> {
  await consultar(emp.nomeBanco, "delete from configuracoes where escopo = 'empresa' and chave = $1", [
    chave,
  ]);
  await consultar(
    emp.nomeBanco,
    "insert into configuracoes (escopo, chave, valor) values ('empresa', $1, to_jsonb($2::text))",
    [chave, valor],
  );
}

function cabecalhos(tk?: string) {
  return {
    ...(tk ? { Authorization: `Bearer ${tk}` } : {}),
    'X-Genesis-Protocolo': '1',
    'X-Genesis-App-Versao': '1.0.0',
    'X-Genesis-Plataforma': 'windows_x64',
    'X-Requisicao-Id': uuidv7(),
    'X-Genesis-Hora-Local': new Date().toISOString(),
    'X-Genesis-Id-Hardware': ATIVAR.maquina.id_hardware,
  };
}

/** O pull incremental do fluxo `pessoas` desde o último (o laço do caixa, até `tem_mais = false`). */
async function puxarPessoas(): Promise<Alteracao[]> {
  const alteracoes: Alteracao[] = [];
  for (let i = 0; i < 100; i++) {
    const r = await amb
      .http()
      .get(`/sync/pull?fluxo=pessoas&desde=${cursor}&limite=2000`)
      .set(cabecalhos(token));
    expect(r.status).toBe(200);
    respostaPullSchema.parse(r.body);
    alteracoes.push(...(r.body.alteracoes as Alteracao[]));
    cursor = r.body.novo_cursor;
    if (!r.body.tem_mais) return alteracoes;
  }
  throw new Error('pull não terminou');
}

const daTabela = (alteracoes: Alteracao[], tabela: string, pessoaId: string) =>
  alteracoes.filter(
    (a) =>
      a.tabela === tabela &&
      (a.linha.pessoa_id === pessoaId || (tabela === 'pessoas' && a.linha.id === pessoaId)),
  );

beforeAll(async () => {
  amb = await criarAmbiente();
  emp = await amb.criarEmpresa();
  contexto = amb.servicos.resolvedor.contexto((await amb.servicos.resolvedor.porCodigo(emp.codigo))!);
  loja = await criarLoja(emp.nomeBanco, 1, 'Loja Centro');
  usuarioId = await criarUsuario(emp.nomeBanco, { login: 'financeiro', master: true });
  planoReceita = (
    await umaLinha<{ id: string }>("select id from planos_contas where chave_sistema = 'vendas_erp'")
  ).id;
  caderneta = (
    await umaLinha<{ id: string }>(
      "select id from formas_pagamento where tipo_forma = 'crediario' and a_prazo",
    )
  ).id;
  banco = (
    await umaLinha<{ id: string }>(
      `insert into contas_correntes (tipo, descricao, saldo_inicial, data_saldo, saldo_atual)
       values ('caixa', 'Banco do teste', '1000.00', now()::date - 400, '1000.00') returning id`,
    )
  ).id;
  hoje = await amb.servicos.tenancy.executarNaEmpresa(contexto, () =>
    amb.servicos.tenancy.cx().consulta((db) => lerHojeNaEmpresa(db)),
  );
  await configurar('financeiro.juros_mes_pct', '3');
  await configurar('financeiro.multa_pct', '2');
  await configurar('financeiro.dias_bloqueio_atraso', '30');

  // O caixa da loja, ativado pelo `/sync/ativar` real, com a carga inicial do fluxo `pessoas` feita.
  const [{ id: caixa }] = (await consultar<{ id: string }>(
    emp.nomeBanco,
    "insert into caixas (loja_id, numero, descricao) values ($1, 1, 'Caixa 01') returning id",
    [loja],
  )) as [{ id: string }];
  const admin = await amb.entrar(emp.codigo, 'admin', emp.senha);
  const codigo = await amb
    .http()
    .post('/api/terminais/ativacoes')
    .set({ Authorization: `Bearer ${admin}` })
    .send({ lojaId: loja, caixaId: caixa, validadeHoras: 1 });
  expect(codigo.status).toBe(201);
  const r = await amb
    .http()
    .post('/sync/ativar')
    .set(cabecalhos())
    .send({
      ...ATIVAR,
      codigo_empresa: emp.codigo,
      codigo_ativacao: codigo.body.codigo,
      requisicao_ativacao_id: uuidv7(),
      chave_backup_publica: spki(generateKeyPairSync('x25519').publicKey),
      chave_publica_terminal: { algoritmo: 'x25519', chave: spki(generateKeyPairSync('x25519').publicKey) },
    });
  expect(r.status).toBe(201);
  token = r.body.token;
  await puxarPessoas();
}, 180_000);

afterAll(async () => {
  await amb?.fechar();
});

describe('a tarefa diária do atraso do crédito', () => {
  it('a parcela vence: grava o vencido uma vez, o atraso derivado cresce sem versão nova, bloqueia no dia N + 1 e a baixa desbloqueia na hora', async () => {
    const pessoa = await novaPessoa('Cliente que atrasa');
    const [parcela] = await crediario(pessoa, [{ vencimento: dia(0), valor: '100.00' }]);
    const inicial = await credito(pessoa);
    expect(inicial).toMatchObject({
      saldo_aberto: '100.00',
      saldo_vencido: '0.00',
      atraso: 0,
      bloqueada: false,
    });
    expect(daTabela(await puxarPessoas(), 'saldos_credito_pessoas', pessoa)).toHaveLength(1);

    // No dia do vencimento a parcela ainda não venceu: a tarefa não tem quem refazer.
    expect(await tarefa().executar()).toMatchObject({ executada: true, pessoas: 0, saldosGravados: 0 });

    // O dia seguinte: a parcela venceu desde o `calculado_em`, a tarefa grava o vencido (uma versão nova) e o caixa a recebe.
    await passarDias(1, [pessoa]);
    expect(await tarefa().executar()).toMatchObject({ pessoas: 1, saldosGravados: 1, parcelasGravadas: 0 });
    const vencido = await credito(pessoa);
    expect(vencido).toMatchObject({
      saldo_vencido: '100.00',
      maior_atraso_dias: 1,
      atraso: 1,
      bloqueada: false,
    });
    expect(BigInt(vencido.versao)).toBeGreaterThan(BigInt(inicial.versao));
    const desceu = daTabela(await puxarPessoas(), 'saldos_credito_pessoas', pessoa);
    expect(desceu.map((a) => a.linha)).toEqual([
      expect.objectContaining({ saldo_vencido: '100.00', maior_atraso_dias: 1 }),
    ]);

    // A segunda execução do mesmo dia não acha candidata.
    expect(await tarefa().executar()).toMatchObject({ pessoas: 0, saldosGravados: 0 });

    // Os dias seguintes: nenhuma versão nova (nada desce), e o atraso derivado cresce com os dias.
    for (let d = 2; d <= 5; d++) {
      await passarDias(1, [pessoa]);
      expect(await tarefa().executar(), `dia ${d}`).toMatchObject({ pessoas: 0, saldosGravados: 0 });
      const agora = await credito(pessoa);
      expect(agora.versao, `dia ${d}`).toBe(vencido.versao);
      expect(agora.atraso, `dia ${d}`).toBe(d);
    }
    expect(daTabela(await puxarPessoas(), 'saldos_credito_pessoas', pessoa)).toEqual([]);

    // O bloqueio é derivado: "há mais de 30 dias" (PDV 16.8 item 4); no dia 30 ainda compra, no 31 não.
    await passarDias(25, [pessoa]);
    await tarefa().executar();
    expect(await credito(pessoa)).toMatchObject({ versao: vencido.versao, atraso: 30, bloqueada: false });
    await passarDias(1, [pessoa]);
    await tarefa().executar();
    expect(await credito(pessoa)).toMatchObject({ versao: vencido.versao, atraso: 31, bloqueada: true });
    // Pelo espelho que o caixa tem (a linha da carga de antes) e a regra derivada: bloqueado no caixa.
    const espelho = desceu[0]!.linha;
    expect(
      bloqueadoPorAtraso(
        atrasoCredito(
          espelho.maior_atraso_dias as number,
          espelho.saldo_vencido as string,
          (await credito(pessoa)).calculado_dia,
          hoje,
        ),
        30,
      ),
    ).toBe(true);

    // Paga no escritório: a baixa refaz o crédito na transação dela, desbloqueia na hora, sem esperar a tarefa.
    const s = await tx((t) => sugestaoBaixa(t, parcela!, hoje));
    await tx((t) =>
      baixarParcela(t, erp(), parcela!, {
        dataPagamento: hoje,
        valorPago: s.valorQuitacao,
        contaCorrenteId: banco,
      }),
    );
    const pago = await credito(pessoa);
    expect(pago).toMatchObject({ saldo_aberto: '0.00', saldo_vencido: '0.00', atraso: 0, bloqueada: false });
    expect(BigInt(pago.versao)).toBeGreaterThan(BigInt(vencido.versao));
    expect(daTabela(await puxarPessoas(), 'saldos_credito_pessoas', pessoa).map((a) => a.linha)).toEqual([
      expect.objectContaining({ saldo_aberto: '0.00', saldo_vencido: '0.00' }),
    ]);
  });

  it('duas instâncias ao mesmo tempo (e duas execuções sem a trava consultiva) gravam a pessoa uma vez só', async () => {
    const pessoas = [
      await novaPessoa('Cliente A das instâncias'),
      await novaPessoa('Cliente B das instâncias'),
    ];
    for (const p of pessoas) await crediario(p, [{ vencimento: dia(0), valor: '60.00' }]);
    await passarDias(1, pessoas);
    const antes = await Promise.all(pessoas.map((p) => credito(p)));

    // A trava consultiva do controle deixa uma rodar (a outra volta sem executar), ou as duas em sequência.
    const [r1, r2] = await Promise.all([tarefa(1).executar(), tarefa(1).executar()]);
    expect(r1.falhas).toEqual([]);
    expect(r2.falhas).toEqual([]);
    expect(r1.saldosGravados + r2.saldosGravados).toBe(2);

    // Sem a trava consultiva (o percurso direto, duas vezes ao mesmo tempo): os lotes se serializam pela 7300001, que
    // cada um toma antes de ler as candidatas, e o que vem depois não acha quem já foi refeito.
    await passarDias(1, pessoas);
    for (const p of pessoas) await crediario(p, [{ vencimento: dia(0), valor: '10.00' }]);
    await passarDias(1, pessoas);
    const percurso = () =>
      amb.servicos.tenancy.executarNaEmpresa(contexto, () =>
        recalcularCreditoEmLotes({
          executarLote: (fn) => amb.servicos.tenancy.cx().transacao(fn, { travaVersao: true }),
          consulta: PESSOAS_COM_PARCELA_QUE_VENCEU,
          lote: 1,
        }),
      );
    const [p1, p2] = await Promise.all([percurso(), percurso()]);
    expect(p1.saldosGravados + p2.saldosGravados).toBe(2);
    const depois = await Promise.all(pessoas.map((p) => credito(p)));
    for (const [i, d] of depois.entries()) {
      expect(d).toMatchObject({ saldo_vencido: '70.00', maior_atraso_dias: 3 });
      expect(BigInt(d.versao)).toBeGreaterThan(BigInt(antes[i]!.versao));
    }
    expect(p1.trava.maximo).not.toBeNull();
  });

  it('não roda enquanto outra execução segura a trava consultiva no controle', async () => {
    const pessoa = await novaPessoa('Cliente da trava consultiva');
    await crediario(pessoa, [{ vencimento: dia(0), valor: '40.00' }]);
    await passarDias(1, [pessoa]);
    const outra = await conectar(amb.bancoControle);
    try {
      await outra.query("select pg_advisory_lock(hashtext('genesis:credito_atraso'))");
      expect(await tarefa().executar()).toMatchObject({ executada: false, empresas: 0, pessoas: 0 });
      expect(await credito(pessoa)).toMatchObject({ saldo_vencido: '0.00' });
      await outra.query("select pg_advisory_unlock(hashtext('genesis:credito_atraso'))");
      expect(await tarefa().executar()).toMatchObject({ executada: true, empresas: 1, pessoas: 1 });
      expect(await credito(pessoa)).toMatchObject({ saldo_vencido: '40.00' });
    } finally {
      await outra.end();
    }
  });

  it('o calculado_em é o now() da transação (o instante do "hoje" da conta), mesmo gravado bem depois do começo dela', async () => {
    // A transação que começa antes da meia-noite da loja e grava depois: o `hoje` do vencido é o do começo, e o dia do
    // `calculado_em` tem de ser o mesmo, senão a parcela que vencia naquele dia nunca vira candidata da tarefa. A
    // espera (`pg_sleep`) faz o papel da trava disputada; a criação e a regravação da linha do saldo.
    const pessoa = await novaPessoa('Cliente do relógio da transação');
    const recalcularDepoisDeEsperar = () =>
      tx(async (t) => {
        await t.execute(sql`select pg_sleep(0.2)`);
        const c = await recalcularCreditoPessoa(t, pessoa);
        const { rows } = await t.execute<{ igual: boolean; atraso_ms: number }>(sql`
          select calculado_em = now() as igual,
                 extract(epoch from (calculado_em - now())) * 1000 as atraso_ms
            from saldos_credito_pessoas where pessoa_id = ${pessoa}`);
        return { gravado: c.saldoGravado, ...rows[0]! };
      });
    expect(await recalcularDepoisDeEsperar()).toMatchObject({ gravado: true, igual: true });
    await consultar(emp.nomeBanco, "update pessoas set limite_compras = '650.00' where id = $1", [pessoa]);
    expect(await recalcularDepoisDeEsperar()).toMatchObject({ gravado: true, igual: true });
  });

  it('o limite padrão e os dias de bloqueio não disparam recálculo; o cliente só com o limite padrão desce só com motivo', async () => {
    const devedor = await novaPessoa('Cliente com parcela vencida');
    await crediario(devedor, [{ vencimento: dia(-3), valor: '30.00' }]);
    const semMotivo = await novaPessoa('Cliente só com o padrão', null);
    const manter = await novaPessoa('Cliente Manter no PDV', null);
    const comprou = await novaPessoa('Cliente que comprou na loja', null);
    // "Manter no PDV" é a relevância `manual` (sem loja); a compra na loja, a `compra` dela.
    await consultar(
      emp.nomeBanco,
      `insert into pessoas_relevancia_loja (pessoa_id, loja_id, motivo, ultima_ocorrencia_em)
       values ($1, null, 'manual', now()), ($2, $3, 'compra', now())`,
      [manter, comprou, loja],
    );
    await puxarPessoas();
    const antes = await credito(devedor);

    await configurar('financeiro.limite_credito_padrao', '300.00');
    await configurar('financeiro.dias_bloqueio_atraso', '2');
    expect(await tarefa().executar()).toMatchObject({ pessoas: 0, saldosGravados: 0 });
    // O bloqueio muda na leitura, pela chave nova, sem versão nova.
    expect(await credito(devedor, 2)).toMatchObject({ versao: antes.versao, atraso: 3, bloqueada: true });

    const alteracoes = await puxarPessoas();
    expect(alteracoes.filter((a) => a.tabela === 'saldos_credito_pessoas')).toEqual([]);
    // O limite padrão desce como configuração; as pessoas sem limite próprio nem saldo continuam sem linha de saldo
    // (o caixa usa o padrão para quem desce por outro motivo).
    expect(
      await consultar(
        emp.nomeBanco,
        'select 1 from saldos_credito_pessoas where pessoa_id = any($1::uuid[])',
        [[semMotivo, manter, comprou]],
      ),
    ).toEqual([]);
    const todas = await (async () => {
      cursor = 0;
      return puxarPessoas();
    })();
    const nomes = todas.filter((a) => a.tabela === 'pessoas').map((a) => a.linha.id);
    expect(nomes).toEqual(expect.arrayContaining([manter, comprou, devedor]));
    expect(nomes).not.toContain(semMotivo);
    await configurar('financeiro.dias_bloqueio_atraso', '30');
  });
});

describe('a base dos juros e da multa no espelho do caixa (pendência do F4-B2)', () => {
  const espelho = (parcelaId: string) =>
    umaLinha<{
      versao: string;
      saldo: string;
      inicio_juros: string | null;
      juros_pagos_periodo: string;
      multa_paga: string;
    }>(
      `select versao::text, saldo::text, inicio_juros::text, juros_pagos_periodo::text, multa_paga::text
         from parcelas_credito_pessoas where parcela_financeira_id = $1 and excluido_em is null`,
      [parcelaId],
    );

  it('a baixa parcial no escritório grava o início dos juros, os juros do período e a multa paga; o estorno volta', async () => {
    const pessoa = await novaPessoa('Cliente da baixa parcial');
    const [abate, soJuros] = await crediario(pessoa, [
      { vencimento: dia(-10), valor: '100.00' },
      { vencimento: dia(-30), valor: '100.00' },
    ]);
    expect(await espelho(abate!)).toMatchObject({
      inicio_juros: null,
      juros_pagos_periodo: '0.00',
      multa_paga: '0.00',
    });

    // A baixa de R$ 50 com os juros e a multa sugeridos (3% ao mês, 10 dias: 1,00; multa 2%: 2,00) abate principal:
    // o período dos juros recomeça nela, e a multa fica paga.
    const b1 = await tx((t) =>
      baixarParcela(t, erp(), abate!, { dataPagamento: hoje, valorPago: '50.00', contaCorrenteId: banco }),
    );
    expect(b1).toMatchObject({ juros: '1.00', multa: '2.00', valorAbatido: '47.00' });
    expect(await espelho(abate!)).toMatchObject({
      saldo: '53.00',
      inicio_juros: hoje,
      juros_pagos_periodo: '0.00',
      multa_paga: '2.00',
    });

    // A baixa de R$ 2 na parcela de 30 dias (juros 3,00) fica só nos juros: o período continua do vencimento, com os
    // juros já pagos nele.
    const b2 = await tx((t) =>
      baixarParcela(t, erp(), soJuros!, { dataPagamento: hoje, valorPago: '2.00', contaCorrenteId: banco }),
    );
    expect(b2).toMatchObject({ juros: '2.00', multa: '0.00', valorAbatido: '0.00' });
    const depoisB2 = await espelho(soJuros!);
    expect(depoisB2).toMatchObject({
      saldo: '100.00',
      inicio_juros: null,
      juros_pagos_periodo: '2.00',
      multa_paga: '0.00',
    });
    // O caixa recebe as duas linhas com a base nova.
    const desceram = daTabela(await puxarPessoas(), 'parcelas_credito_pessoas', pessoa).map((a) => a.linha);
    expect(desceram).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ parcela_financeira_id: abate, inicio_juros: hoje, multa_paga: '2.00' }),
        expect.objectContaining({
          parcela_financeira_id: soJuros,
          inicio_juros: null,
          juros_pagos_periodo: '2.00',
        }),
      ]),
    );

    // O estorno volta a base (e a linha ganha versão nova); a tarefa não mexe nela.
    await tx((t) => estornarBaixa(t, erp(), b2.baixaId, 'Lançada na parcela errada'));
    const estornada = await espelho(soJuros!);
    expect(estornada).toMatchObject({ inicio_juros: null, juros_pagos_periodo: '0.00', multa_paga: '0.00' });
    expect(BigInt(estornada.versao)).toBeGreaterThan(BigInt(depoisB2.versao));
  });
});

describe('a reconstrução das projeções (db:recalcular-credito)', () => {
  it('confere sem gravar, corrige o que divergiu e, de novo, não regrava nada', async () => {
    const pessoa = await novaPessoa('Cliente da reconstrução');
    const [parcela] = await crediario(pessoa, [{ vencimento: dia(-5), valor: '80.00' }]);
    await tx((t) =>
      baixarParcela(t, erp(), parcela!, { dataPagamento: hoje, valorPago: '20.00', contaCorrenteId: banco }),
    );
    // A base corrompida direto no banco (como a linha gravada antes do F4-B22), sem versão nova.
    await consultar(
      emp.nomeBanco,
      `begin; set local session_replication_role = replica;
       update parcelas_credito_pessoas set inicio_juros = null, multa_paga = 0 where parcela_financeira_id = '${parcela}';
       update saldos_credito_pessoas set saldo_aberto = 999 where pessoa_id = '${pessoa}';
       commit;`,
    );
    const lerLinhas = () =>
      umaLinha<{ inicio_juros: string | null; multa_paga: string; saldo_aberto: string }>(
        `select p.inicio_juros::text, p.multa_paga::text, s.saldo_aberto::text
           from parcelas_credito_pessoas p join saldos_credito_pessoas s on s.pessoa_id = p.pessoa_id
          where p.parcela_financeira_id = $1 and p.excluido_em is null`,
        [parcela],
      );
    const rodar = async (gravar: boolean) => {
      const c = await conectar(emp.nomeBanco);
      try {
        return await recalcularCreditoEmLotes({
          executarLote: executorLoteCreditoDoCliente(c, gravar),
          consulta: PESSOAS_DO_CREDITO,
          lote: 2,
        });
      } finally {
        await c.end();
      }
    };

    const conferido = await rodar(false);
    expect(conferido.saldosGravados).toBeGreaterThanOrEqual(1);
    expect(conferido.parcelasGravadas).toBeGreaterThanOrEqual(1);
    expect(await lerLinhas()).toEqual({ inicio_juros: null, multa_paga: '0.00', saldo_aberto: '999.00' });

    const corrigido = await rodar(true);
    expect(corrigido).toMatchObject({
      saldosGravados: conferido.saldosGravados,
      parcelasGravadas: conferido.parcelasGravadas,
    });
    expect(corrigido.pessoas).toBeGreaterThanOrEqual(1);
    const certo = await lerLinhas();
    expect(certo.inicio_juros).toBe(hoje);
    expect(certo.saldo_aberto).not.toBe('999.00');
    expect(Number(certo.multa_paga)).toBeGreaterThan(0);

    expect(await rodar(true)).toMatchObject({ saldosGravados: 0, parcelasGravadas: 0 });
  });

  it('o comando de verdade: divergentes com código 2, regravados com 0, idêntico com 0, e 1 nos argumentos inválidos', async () => {
    const executar = promisify(execFile);
    const env = {
      ...process.env,
      AMBIENTE: 'teste',
      DATABASE_URL: urlDoBanco(amb.bancoControle),
      LOG_NIVEL: 'silent',
      FILA_TRABALHADOR: 'false',
    };
    const comando = (args: string[]) =>
      executar('pnpm', ['exec', 'tsx', 'src/cli/recalcular-credito.ts', ...args], {
        cwd: PASTA_API,
        env,
        timeout: 120_000,
      }).then(
        (r) => ({ code: 0, stdout: r.stdout, stderr: r.stderr }),
        (e: { code: number; stdout: string; stderr: string }) => e,
      );

    const pessoa = await novaPessoa('Cliente do comando');
    const [parcela] = await crediario(pessoa, [{ vencimento: dia(-8), valor: '90.00' }]);
    await tx((t) =>
      baixarParcela(t, erp(), parcela!, { dataPagamento: hoje, valorPago: '30.00', contaCorrenteId: banco }),
    );
    // A linha do espelho como a gravada antes do F4-B22 (a base dos juros nula e zeros), sem versão nova.
    await consultar(
      emp.nomeBanco,
      `begin; set local session_replication_role = replica;
       update parcelas_credito_pessoas set inicio_juros = null, multa_paga = 0 where parcela_financeira_id = '${parcela}';
       commit;`,
    );
    const base = () =>
      umaLinha<{ inicio_juros: string | null }>(
        `select inicio_juros::text from parcelas_credito_pessoas
          where parcela_financeira_id = $1 and excluido_em is null`,
        [parcela],
      );

    const conferido = await comando(['--empresas', String(emp.codigo)]);
    expect(conferido.code, conferido.stderr).toBe(2);
    expect(conferido.stdout).toContain(`${emp.codigo}: `);
    expect(conferido.stdout).toContain('divergentes');
    expect(await base()).toEqual({ inicio_juros: null });

    const corrigido = await comando(['--empresas', String(emp.codigo), '--corrigir', '--lote', '3']);
    expect(corrigido.code, corrigido.stderr).toBe(0);
    expect(corrigido.stdout).toContain(`${emp.codigo}: regravados `);
    expect(await base()).toEqual({ inicio_juros: hoje });

    const identico = await comando(['--todas']);
    expect(identico.code, identico.stderr).toBe(0);
    expect(identico.stdout).toContain(`${emp.codigo}: idêntico (`);

    const dois = await comando(['--empresas', String(emp.codigo), '--todas']);
    expect(dois.code).toBe(1);
    expect(dois.stderr).toContain('um dos dois');
    const lote = await comando(['--todas', '--lote', '0']);
    expect(lote.code).toBe(1);
    expect(lote.stderr).toContain('--lote inválido');
    const inexistente = await comando(['--empresas', '999999999']);
    expect(inexistente.code).toBe(1);
    expect(inexistente.stderr).toContain('999999999: empresa não encontrada');
  }, 240_000);
});
