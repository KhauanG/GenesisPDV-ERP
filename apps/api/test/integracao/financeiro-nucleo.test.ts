/**
 * Núcleo do financeiro (Fase 4, F4-B3; ERP 14.2 a 14.7; MD 3.5.3, 3.5.5, 3.9.3 a 3.9.6; README da API › decisão 310):
 * a conta e as parcelas, a baixa (parcial, total, com juros, multa e desconto), o estorno e a situação de volta, duas
 * baixas ao mesmo tempo da mesma parcela, a idempotência da chave de origem, o movimento, a transferência e o saldo das
 * contas correntes (com a data do saldo alterada), o crédito do cliente que desce ao caixa (gravando só o que mudou,
 * inclusive no dia seguinte só pelo atraso, e tocando a pessoa que passa a ser relevante), o fuso da loja e as travas
 * do que a integração gerou. Sem tela: as funções recebem a transação, como as rotas dos blocos seguintes.
 */
import { setTimeout as esperar } from 'node:timers/promises';
import { dataNoFuso } from '@genesis/shared';
import { uuidv7 } from 'uuidv7';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ErroApi } from '../../src/comum/erros.js';
import { lerHojeNaEmpresa, lerHojeNaLoja } from '../../src/comum/fuso.js';
import { baixarParcela, estornarBaixa, sugestaoBaixa } from '../../src/financeiro/baixas.js';
import { INTEGRACAO_FINANCEIRA, type DepsFinanceiro } from '../../src/financeiro/comum.js';
import {
  lancarMovimento,
  recalcularSaldoContaCorrente,
  saldoContaCorrente,
  transferir,
} from '../../src/financeiro/contas-correntes.js';
import { recalcularCreditoPessoa } from '../../src/financeiro/credito-pessoas.js';
import {
  cancelarConta,
  cancelarParcela,
  criarConta,
  excluirConta,
  type NovaConta,
} from '../../src/financeiro/lancamentos.js';
import type { ContextoEmpresa } from '../../src/tenancy/contexto.js';
import type { DbEmpresa } from '../../src/tenancy/tenancy.js';
import {
  consultar,
  criarAmbiente,
  criarLoja,
  criarUsuario,
  type Ambiente,
  type EmpresaTeste,
} from './ambiente.js';

let amb: Ambiente;
let emp: EmpresaTeste;
let contexto: ContextoEmpresa;
let usuarioId: string;
let loja: string;
let lojaLeste: string;
let lojaOeste: string;
let planoReceita: string;
let planoDespesa: string;
let planoVendasPdv: string;
let caderneta: string;
let dinheiro: string;
let hoje: string;

/** Um dia relativo a hoje (no fuso da empresa), `aaaa-mm-dd`. */
const dia = (n: number) =>
  new Date(Date.parse(`${hoje}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

const erp = (): DepsFinanceiro => ({
  auditoria: amb.servicos.auditoria,
  origem: { origem: 'erp', usuarioId },
});
const gerador = (): DepsFinanceiro => ({ ...erp(), integracao: INTEGRACAO_FINANCEIRA });

/** Uma transação da empresa (com a 7300001, como as rotas que mexem no crédito). */
const tx = <T>(fn: (tx: DbEmpresa) => Promise<T>, travaVersao = true) =>
  amb.servicos.tenancy.executarNaEmpresa(contexto, () =>
    amb.servicos.tenancy.cx().transacao(fn, { travaVersao }),
  );

/** O código da recusa (`detalhes.codigo` do financeiro, ou o código do envelope), ou nulo se passou. */
async function recusa(p: Promise<unknown>): Promise<string | null> {
  try {
    await p;
    return null;
  } catch (e) {
    if (e instanceof ErroApi) return (e.extras.detalhes?.codigo as string | undefined) ?? e.codigo;
    throw e;
  }
}

const umaLinha = async <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) =>
  (await consultar<T>(emp.nomeBanco, sql, params))[0]!;

async function novaPessoa(nome: string, limite: string | null = null): Promise<string> {
  return (
    await umaLinha<{ id: string }>(
      "insert into pessoas (nome, tipo, limite_compras) values ($1, 'PF', $2) returning id",
      [nome, limite],
    )
  ).id;
}

async function novaContaCorrente(
  descricao: string,
  saldoInicial = '0',
  dataSaldo = dia(-60),
  lojaId: string | null = null,
): Promise<string> {
  return (
    await umaLinha<{ id: string }>(
      `insert into contas_correntes (tipo, descricao, saldo_inicial, data_saldo, saldo_atual, loja_id)
       values ('caixa', $1, $2, $3, $2, $4) returning id`,
      [descricao, saldoInicial, dataSaldo, lojaId],
    )
  ).id;
}

/** Espera até `n` conexões da empresa estarem paradas numa trava (de linha ou advisory), sem relógio. */
async function esperarEmTrava(n: number): Promise<void> {
  for (let i = 0; i < 500; i++) {
    const linhas = await consultar(
      emp.nomeBanco,
      "select pid from pg_stat_activity where datname = $1 and wait_event_type = 'Lock'",
      [emp.nomeBanco],
    );
    if (linhas.length >= n) return;
    await esperar(20);
  }
  throw new Error(`nenhuma das ${n} conexões chegou a esperar a trava`);
}

/** As ações de auditoria de um registro, na ordem. */
const acoesAuditoria = async (entidade: string, registroId: string) =>
  (
    await consultar<{ acao: string }>(
      emp.nomeBanco,
      'select acao from auditoria where entidade = $1 and registro_id = $2 order by criado_em, id',
      [entidade, registroId],
    )
  ).map((a) => a.acao);

async function configurar(chave: string, valor: string): Promise<void> {
  const r = await consultar(
    emp.nomeBanco,
    `update configuracoes set valor = to_jsonb($2::text) where escopo = 'empresa' and loja_id is null and chave = $1
     returning id`,
    [chave, valor],
  );
  if (!r.length)
    await consultar(
      emp.nomeBanco,
      "insert into configuracoes (escopo, chave, valor) values ('empresa', $1, to_jsonb($2::text))",
      [chave, valor],
    );
}

/** A conta a receber de crediário de uma pessoa (manual, forma Caderneta). */
const contaCrediario = (pessoaId: string, parcelas: NovaConta['parcelas'], lojaId = loja): NovaConta => ({
  tipo: 'receber',
  origem: 'manual',
  pessoaId,
  descricao: 'Crediário do teste',
  lojaId,
  planoContasId: planoReceita,
  dataLancamento: dia(-45),
  competencia: `${dia(-45).slice(0, 7)}-01`,
  formaPagamentoId: caderneta,
  parcelas,
});

const contaPagar = (pessoaId: string, valor: string, vencimento = dia(10), lojaId = loja): NovaConta => ({
  tipo: 'pagar',
  origem: 'manual',
  pessoaId,
  descricao: 'Fornecedor do teste',
  lojaId,
  planoContasId: planoDespesa,
  dataLancamento: dia(-1),
  competencia: `${dia(-1).slice(0, 7)}-01`,
  parcelas: [{ vencimento, valor }],
});

const parcela = (id: string) =>
  umaLinha<{ situacao: string; valor_pago: string; data_pagamento: string | null; saldo: string }>(
    `select situacao, valor_pago::text, data_pagamento::text, (valor_liquido - valor_pago)::text as saldo
       from parcelas_financeiras where id = $1`,
    [id],
  );
const saldoAtual = async (contaCorrenteId: string) =>
  (
    await umaLinha<{ s: string }>('select saldo_atual::text as s from contas_correntes where id = $1', [
      contaCorrenteId,
    ])
  ).s;

beforeAll(async () => {
  amb = await criarAmbiente({ comApp: false });
  emp = await amb.criarEmpresa();
  contexto = amb.servicos.resolvedor.contexto((await amb.servicos.resolvedor.porCodigo(emp.codigo))!);
  loja = await criarLoja(emp.nomeBanco, 1, 'Loja Centro');
  lojaLeste = await criarLoja(emp.nomeBanco, 2, 'Loja Leste');
  lojaOeste = await criarLoja(emp.nomeBanco, 3, 'Loja Oeste');
  // UTC+14 e UTC−11: 25 horas de diferença, o dia de hoje é sempre outro nas duas.
  await consultar(emp.nomeBanco, "update lojas set fuso_horario = 'Pacific/Kiritimati' where id = $1", [
    lojaLeste,
  ]);
  await consultar(emp.nomeBanco, "update lojas set fuso_horario = 'Pacific/Pago_Pago' where id = $1", [
    lojaOeste,
  ]);
  usuarioId = await criarUsuario(emp.nomeBanco, { login: 'financeiro', master: true });
  const planos = await consultar<{ chave_sistema: string; id: string }>(
    emp.nomeBanco,
    "select chave_sistema, id from planos_contas where chave_sistema in ('vendas_erp', 'compra_mercadorias', 'vendas_pdv')",
  );
  const plano = (c: string) => planos.find((p) => p.chave_sistema === c)!.id;
  planoReceita = plano('vendas_erp');
  planoDespesa = plano('compra_mercadorias');
  planoVendasPdv = plano('vendas_pdv');
  caderneta = (
    await umaLinha<{ id: string }>(
      "select id from formas_pagamento where tipo_forma = 'crediario' and a_prazo",
    )
  ).id;
  dinheiro = (await umaLinha<{ id: string }>("select id from formas_pagamento where tipo_forma = 'dinheiro'"))
    .id;
  hoje = await amb.servicos.tenancy.executarNaEmpresa(contexto, () =>
    amb.servicos.tenancy.cx().consulta((db) => lerHojeNaEmpresa(db)),
  );
  await configurar('financeiro.juros_mes_pct', '3');
  await configurar('financeiro.multa_pct', '2');
});

afterAll(async () => {
  await amb?.fechar();
});

describe('lança, baixa, estorna (o caminho inteiro, sem tela)', () => {
  it('crediário: baixa parcial com juros e multa sugeridos, quitação, estornos de volta a Em aberto', async () => {
    const pessoa = await novaPessoa('Cliente do caminho');
    const banco = await novaContaCorrente('Banco do caminho', '1000.00');
    const conta = await tx((t) =>
      criarConta(
        t,
        erp(),
        contaCrediario(pessoa, [
          { vencimento: dia(-40), valor: '100.00' },
          { vencimento: dia(20), valor: '100.00' },
        ]),
      ),
    );
    expect(conta.criada).toBe(true);
    expect(conta.parcelaIds).toHaveLength(2);
    const [p1] = conta.parcelaIds as [string, string];

    // O crédito desce ao caixa: 200 em aberto, 100 vencidos há 40 dias; a pessoa passou a ser relevante pelo saldo.
    const credito = await umaLinha<Record<string, unknown>>(
      'select saldo_aberto::text, saldo_vencido::text, maior_atraso_dias, parcelas_abertas from saldos_credito_pessoas where pessoa_id = $1',
      [pessoa],
    );
    expect(credito).toEqual({
      saldo_aberto: '200.00',
      saldo_vencido: '100.00',
      maior_atraso_dias: 40,
      parcelas_abertas: 2,
    });
    expect(
      await consultar(
        emp.nomeBanco,
        "select 1 from pessoas_relevancia_loja where pessoa_id = $1 and motivo = 'crediario' and excluido_em is null",
        [pessoa],
      ),
    ).toHaveLength(1);

    // Parcial hoje: juros 100 × 3 % × 40 / 30 = 4,00 e multa 2 % = 2,00 sugeridos e pagos primeiro; abate 44,00.
    const sugestao = await tx((t) => sugestaoBaixa(t, p1, hoje));
    expect(sugestao).toEqual({
      saldo: '100.00',
      juros: '4.00',
      multa: '2.00',
      diasJuros: 40,
      valorQuitacao: '106.00',
    });
    const b1 = await tx((t) =>
      baixarParcela(t, erp(), p1, {
        dataPagamento: hoje,
        valorPago: '50.00',
        contaCorrenteId: banco,
        formaPagamentoId: dinheiro,
      }),
    );
    expect(b1).toMatchObject({
      juros: '4.00',
      multa: '2.00',
      valorAbatido: '44.00',
      situacao: 'parcial',
      saldo: '56.00',
    });
    expect(await parcela(p1)).toEqual({
      situacao: 'parcial',
      valor_pago: '44.00',
      data_pagamento: hoje,
      saldo: '56.00',
    });
    expect(await saldoAtual(banco)).toBe('1050.00');
    const mov1 = await umaLinha<Record<string, unknown>>(
      'select natureza, valor::text, origem, origem_id, plano_contas_id from movimentos_conta_corrente where id = $1',
      [b1.movimentoId],
    );
    expect(mov1).toEqual({
      natureza: 'entrada',
      valor: '50.00',
      origem: 'baixa',
      origem_id: b1.baixaId,
      plano_contas_id: planoReceita,
    });

    // O resto no mesmo dia: o período dos juros recomeçou hoje e a multa já foi paga.
    const b2 = await tx((t) =>
      baixarParcela(t, erp(), p1, { dataPagamento: hoje, valorPago: '56.00', contaCorrenteId: banco }),
    );
    expect(b2).toMatchObject({ juros: '0.00', multa: '0.00', situacao: 'quitada', saldo: '0.00' });
    expect(
      await recusa(
        tx((t) =>
          baixarParcela(t, erp(), p1, { dataPagamento: hoje, valorPago: '1.00', contaCorrenteId: banco }),
        ),
      ),
    ).toBe('PARCELA_QUITADA');
    expect(
      await umaLinha(
        'select saldo_aberto::text, saldo_vencido::text, maior_atraso_dias from saldos_credito_pessoas where pessoa_id = $1',
        [pessoa],
      ),
    ).toEqual({ saldo_aberto: '100.00', saldo_vencido: '0.00', maior_atraso_dias: 0 });
    expect(
      await consultar(
        emp.nomeBanco,
        'select 1 from parcelas_credito_pessoas where parcela_financeira_id = $1 and excluido_em is null',
        [p1],
      ),
    ).toHaveLength(0);

    // Estornos: Quitada → Parcial → Em aberto, com o movimento inverso e o saldo da conta corrente de volta.
    const e2 = await tx((t) => estornarBaixa(t, erp(), b2.baixaId, 'Cheque devolvido'));
    expect(e2).toMatchObject({ situacao: 'parcial', saldo: '56.00' });
    const e1 = await tx((t) => estornarBaixa(t, erp(), b1.baixaId, 'Lançado na parcela errada'));
    expect(e1).toMatchObject({ situacao: 'em_aberto', saldo: '100.00' });
    expect(await parcela(p1)).toEqual({
      situacao: 'em_aberto',
      valor_pago: '0.00',
      data_pagamento: null,
      saldo: '100.00',
    });
    expect(await saldoAtual(banco)).toBe('1000.00');
    const estorno = await umaLinha<Record<string, unknown>>(
      `select b.valor_pago::text, b.juros::text, b.multa::text, b.valor_abatido::text, b.estorno_de_id,
              m.natureza, m.valor::text as valor_movimento, m.estorno_de_id = $2 as inverte
         from baixas_financeiras b join movimentos_conta_corrente m on m.id = b.movimento_conta_corrente_id
        where b.id = $1`,
      [e1.estornoId, b1.movimentoId],
    );
    expect(estorno).toEqual({
      valor_pago: '-50.00',
      juros: '-4.00',
      multa: '-2.00',
      valor_abatido: '-44.00',
      estorno_de_id: b1.baixaId,
      natureza: 'saida',
      valor_movimento: '50.00',
      inverte: true,
    });
    expect(
      await umaLinha('select estornada, motivo_estorno from baixas_financeiras where id = $1', [b1.baixaId]),
    ).toEqual({ estornada: true, motivo_estorno: 'Lançado na parcela errada' });
    expect(await recusa(tx((t) => estornarBaixa(t, erp(), b1.baixaId, 'De novo')))).toBe(
      'BAIXA_JA_ESTORNADA',
    );
    expect(await recusa(tx((t) => estornarBaixa(t, erp(), e1.estornoId, 'O estorno')))).toBe(
      'BAIXA_DE_ESTORNO',
    );
    // Depois do estorno, a multa e os juros do período inteiro voltam a ser sugeridos.
    expect(await tx((t) => sugestaoBaixa(t, p1, hoje))).toMatchObject({ juros: '4.00', multa: '2.00' });
    expect(
      await umaLinha(
        'select saldo_aberto::text, maior_atraso_dias, parcelas_abertas from saldos_credito_pessoas where pessoa_id = $1',
        [pessoa],
      ),
    ).toEqual({ saldo_aberto: '200.00', maior_atraso_dias: 40, parcelas_abertas: 2 });

    const acoes = await consultar<{ acao: string }>(
      emp.nomeBanco,
      "select acao from auditoria where entidade = 'contas_financeiras' and registro_id = $1 order by criado_em, id",
      [conta.id],
    );
    expect(acoes.map((a) => a.acao)).toEqual(['criar', 'baixar', 'baixar', 'estornar', 'estornar']);
  });

  it('baixa total com juros, multa e desconto informados: o valor abatido e o teto do valor pago', async () => {
    const fornecedor = await novaPessoa('Fornecedor com desconto');
    const banco = await novaContaCorrente('Banco do desconto', '500.00');
    const conta = await tx((t) => criarConta(t, erp(), contaPagar(fornecedor, '100.00', dia(-10))));
    const p = conta.parcelaIds[0]!;
    // Teto: saldo 100 + juros 1 + multa 2 − desconto 5 = 98.
    expect(
      await recusa(
        tx((t) =>
          baixarParcela(t, erp(), p, {
            dataPagamento: hoje,
            valorPago: '99.00',
            juros: '1.00',
            multa: '2.00',
            desconto: '5.00',
            contaCorrenteId: banco,
          }),
        ),
      ),
    ).toBe('VALOR_ACIMA_DO_SALDO');
    const b = await tx((t) =>
      baixarParcela(t, erp(), p, {
        dataPagamento: hoje,
        valorPago: '98.00',
        juros: '1.00',
        multa: '2.00',
        desconto: '5.00',
        contaCorrenteId: banco,
      }),
    );
    expect(b).toMatchObject({ valorAbatido: '100.00', situacao: 'quitada', saldo: '0.00' });
    expect(
      await umaLinha('select valor_abatido::text from baixas_financeiras where id = $1', [b.baixaId]),
    ).toEqual({ valor_abatido: '100.00' });
    // No pagar o dinheiro sai da conta corrente.
    expect(await saldoAtual(banco)).toBe('402.00');
    expect(
      await umaLinha('select natureza from movimentos_conta_corrente where id = $1', [b.movimentoId]),
    ).toEqual({
      natureza: 'saida',
    });
  });

  it('o valor pago menor que juros e multa abate zero, e o que faltou continua devido', async () => {
    const pessoa = await novaPessoa('Cliente que pagou pouco');
    const banco = await novaContaCorrente('Banco do pouco');
    const conta = await tx((t) =>
      criarConta(t, erp(), contaCrediario(pessoa, [{ vencimento: dia(-30), valor: '100.00' }])),
    );
    const p = conta.parcelaIds[0]!;
    // Sugeridos: juros 3,00 (30 dias a 3 %) e multa 2,00; pagos 4,00 → juros 3,00 e multa 1,00, abatido zero.
    const b = await tx((t) =>
      baixarParcela(t, erp(), p, { dataPagamento: hoje, valorPago: '4.00', contaCorrenteId: banco }),
    );
    expect(b).toMatchObject({
      juros: '3.00',
      multa: '1.00',
      valorAbatido: '0.00',
      situacao: 'parcial',
      saldo: '100.00',
    });
    expect(await tx((t) => sugestaoBaixa(t, p, hoje))).toMatchObject({ juros: '0.00', multa: '1.00' });
  });

  it('no pagar, sem juros nem multa informados, nada é sugerido: o valor do saldo quita', async () => {
    // As chaves (3 % ao mês e 2 % de multa) são o que a loja cobra do cliente, não o que o fornecedor cobra dela.
    const fornecedor = await novaPessoa('Fornecedor atrasado');
    const banco = await novaContaCorrente('Banco do pagar atrasado', '500.00');
    const conta = await tx((t) => criarConta(t, erp(), contaPagar(fornecedor, '100.00', dia(-10))));
    const p = conta.parcelaIds[0]!;
    expect(await tx((t) => sugestaoBaixa(t, p, hoje))).toEqual({
      saldo: '100.00',
      juros: '0.00',
      multa: '0.00',
      diasJuros: 0,
      valorQuitacao: '100.00',
    });
    const b = await tx((t) =>
      baixarParcela(t, erp(), p, { dataPagamento: hoje, valorPago: '100.00', contaCorrenteId: banco }),
    );
    expect(b).toMatchObject({
      juros: '0.00',
      multa: '0.00',
      valorAbatido: '100.00',
      situacao: 'quitada',
      saldo: '0.00',
    });
    expect(await saldoAtual(banco)).toBe('400.00');
  });

  it('o estorno de uma baixa anterior à data do saldo não tira do saldo o que nunca entrou nele', async () => {
    // O saldo inicial é o do extrato de hoje; o recebimento antigo, lançado depois, fica fora do saldo.
    const pessoa = await novaPessoa('Cliente do recebimento antigo');
    const banco = await novaContaCorrente('Banco do extrato', '1000.00', hoje);
    const conta = await tx((t) =>
      criarConta(t, erp(), contaCrediario(pessoa, [{ vencimento: dia(10), valor: '100.00' }])),
    );
    const p = conta.parcelaIds[0]!;
    const antiga = await tx((t) =>
      baixarParcela(t, erp(), p, { dataPagamento: dia(-10), valorPago: '100.00', contaCorrenteId: banco }),
    );
    expect(await saldoAtual(banco)).toBe('1000.00');
    const e = await tx((t) => estornarBaixa(t, erp(), antiga.baixaId, 'Lançado por engano'));
    expect(await saldoAtual(banco)).toBe('1000.00');
    expect(
      await umaLinha('select data_movimento::text, natureza from movimentos_conta_corrente where id = $1', [
        e.movimentoId,
      ]),
    ).toEqual({ data_movimento: dia(-10), natureza: 'saida' });
    // A data da baixa de estorno continua a de hoje; o recálculo confirma o saldo (os dois movimentos fora dele).
    expect(
      await umaLinha('select data_pagamento::text from baixas_financeiras where id = $1', [e.estornoId]),
    ).toEqual({ data_pagamento: hoje });
    expect(await tx((t) => recalcularSaldoContaCorrente(t, banco))).toBe('1000.00');

    // A baixa a partir da data do saldo: entra no saldo, e o estorno (de hoje) tira.
    const nova = await tx((t) =>
      baixarParcela(t, erp(), p, { dataPagamento: hoje, valorPago: '40.00', contaCorrenteId: banco }),
    );
    expect(await saldoAtual(banco)).toBe('1040.00');
    const e2 = await tx((t) => estornarBaixa(t, erp(), nova.baixaId, 'Cheque devolvido'));
    expect(await saldoAtual(banco)).toBe('1000.00');
    expect(
      await umaLinha('select data_movimento::text from movimentos_conta_corrente where id = $1', [
        e2.movimentoId,
      ]),
    ).toEqual({ data_movimento: hoje });
  });
});

describe('concorrência e idempotência', () => {
  it('duas baixas ao mesmo tempo da mesma parcela: a segunda espera e vê o saldo novo', async () => {
    const fornecedor = await novaPessoa('Fornecedor disputado');
    const banco = await novaContaCorrente('Banco disputado', '1000.00');
    const conta = await tx((t) => criarConta(t, erp(), contaPagar(fornecedor, '100.00')));
    const p = conta.parcelaIds[0]!;
    const baixa = { dataPagamento: hoje, valorPago: '60.00', contaCorrenteId: banco };
    // A primeira grava e segura a trava da parcela até a segunda estar parada nela (pelo `pg_stat_activity`, sem
    // relógio); só então faz commit. Sem crédito: sem a 7300001.
    let avisarGravou!: () => void;
    const gravou = new Promise<void>((r) => (avisarGravou = r));
    let soltar!: () => void;
    const solta = new Promise<void>((r) => (soltar = r));
    const primeira = tx(async (t) => {
      const r = await baixarParcela(t, erp(), p, baixa);
      avisarGravou();
      await solta;
      return r;
    }, false);
    await Promise.race([gravou, primeira]);
    const segunda = recusa(tx((t) => baixarParcela(t, erp(), p, baixa), false));
    try {
      await esperarEmTrava(1);
    } finally {
      soltar();
    }
    const [r1, r2] = await Promise.all([primeira, segunda]);
    expect(r1.saldo).toBe('40.00');
    expect(r2).toBe('VALOR_ACIMA_DO_SALDO');
    expect(await parcela(p)).toMatchObject({ situacao: 'parcial', valor_pago: '60.00' });
    expect(await saldoAtual(banco)).toBe('940.00');
    expect(
      await consultar(emp.nomeBanco, 'select 1 from baixas_financeiras b where parcela_id = $1', [p]),
    ).toHaveLength(1);
  });

  it('a mesma chave de origem devolve a conta que existe; com outro conteúdo, FINANCEIRO_DIVERGENTE', async () => {
    const vendaId = uuidv7();
    const nova: NovaConta = {
      tipo: 'receber',
      origem: 'venda',
      origemId: vendaId,
      origemItem: 'pagamento-1',
      pessoaId: null,
      descricao: 'Venda no cartão',
      lojaId: loja,
      planoContasId: planoVendasPdv,
      dataLancamento: hoje,
      competencia: `${hoje.slice(0, 7)}-01`,
      parcelas: [
        { vencimento: dia(30), valor: '50.00', desconto: '1.50' },
        { vencimento: dia(60), valor: '50.00', desconto: '1.50' },
      ],
    };
    // Pelo ERP a origem da integração é recusada; só o gerador cria.
    expect(await recusa(tx((t) => criarConta(t, erp(), nova)))).toBe('ORIGEM_AUTOMATICA');
    const a = await tx((t) => criarConta(t, gerador(), nova));
    const b = await tx((t) => criarConta(t, gerador(), nova));
    expect(a.criada).toBe(true);
    expect(b).toEqual({ ...a, criada: false });
    expect(
      await consultar(emp.nomeBanco, 'select 1 from contas_financeiras where origem_id = $1', [vendaId]),
    ).toHaveLength(1);
    const divergente = { ...nova, parcelas: [{ vencimento: dia(30), valor: '100.00' }] };
    expect(await recusa(tx((t) => criarConta(t, gerador(), divergente)))).toBe('FINANCEIRO_DIVERGENTE');
    // Outro item do mesmo documento é outra conta.
    const outro = await tx((t) => criarConta(t, gerador(), { ...nova, origemItem: 'pagamento-2' }));
    expect(outro.criada).toBe(true);
    // A integração não audita pelo núcleo (o documento de origem é auditado pelo gerador).
    expect(
      await consultar(
        emp.nomeBanco,
        "select 1 from auditoria where entidade = 'contas_financeiras' and registro_id = $1",
        [a.id],
      ),
    ).toHaveLength(0);
  });
});

describe('contas correntes', () => {
  it('transferência: dois movimentos ligados, sem plano, e o saldo das duas contas', async () => {
    const cofre = await novaContaCorrente('Cofre', '1000.00', dia(-30));
    const banco = await novaContaCorrente('Banco da transferência', '0.00', dia(-30));
    const t1 = await tx((t) =>
      transferir(t, erp(), {
        origemContaId: cofre,
        destinoContaId: banco,
        valor: '300.00',
        data: dia(-1),
        descricao: 'Depósito',
      }),
    );
    expect(t1.criada).toBe(true);
    expect(await saldoAtual(cofre)).toBe('700.00');
    expect(await saldoAtual(banco)).toBe('300.00');
    const entrada = await umaLinha<Record<string, unknown>>(
      'select natureza, transferencia_par_id, plano_contas_id, origem from movimentos_conta_corrente where id = $1',
      [t1.entradaId],
    );
    expect(entrada).toEqual({
      natureza: 'entrada',
      transferencia_par_id: t1.saidaId,
      plano_contas_id: null,
      origem: 'transferencia',
    });
    for (const c of [cofre, banco]) {
      const s = await tx((t) => saldoContaCorrente(t, c));
      expect(s.saldoCalculado).toBe(s.saldoAtual);
    }
    expect(
      await recusa(
        tx((t) =>
          transferir(t, erp(), {
            origemContaId: cofre,
            destinoContaId: banco,
            valor: '1.00',
            data: dia(2),
            descricao: 'Futura',
          }),
        ),
      ),
    ).toBe('VALIDACAO');
    // A sangria (do caixa) só pelo gerador, e é idempotente pelo movimento do caixa.
    const movimentoCaixa = uuidv7();
    const sangria = {
      origemContaId: cofre,
      destinoContaId: banco,
      valor: '10.00',
      data: hoje,
      descricao: 'Sangria',
      origem: 'sangria' as const,
      origemId: movimentoCaixa,
    };
    expect(await recusa(tx((t) => transferir(t, erp(), sangria)))).toBe('ORIGEM_AUTOMATICA');
    const s1 = await tx((t) => transferir(t, gerador(), sangria));
    const s2 = await tx((t) => transferir(t, gerador(), sangria));
    expect(s2).toEqual({ ...s1, criada: false });
    expect(await saldoAtual(cofre)).toBe('690.00');
    // A da tela é auditada; a sangria do gerador, não (o `movimento_caixa` é auditado por quem o aplica).
    expect(await acoesAuditoria('movimentos_conta_corrente', t1.saidaId)).toEqual(['transferir']);
    expect(await acoesAuditoria('movimentos_conta_corrente', s1.saidaId)).toEqual([]);
  });

  it('a data não futura no fuso da loja da conta corrente, mesmo sem a loja no pedido', async () => {
    // O hoje de Kiritimati (UTC+14) é sempre amanhã em Pago Pago (UTC−11), e nunca futuro em Kiritimati.
    const leste = dataNoFuso(new Date(), 'Pacific/Kiritimati');
    const caixaOeste = await novaContaCorrente('Caixa da loja Oeste', '100.00', dia(-30), lojaOeste);
    const caixaLeste = await novaContaCorrente('Caixa da loja Leste', '100.00', dia(-30), lojaLeste);
    const lancamento = (contaCorrenteId: string) => ({
      contaCorrenteId,
      natureza: 'entrada' as const,
      valor: '1.00',
      data: leste,
      descricao: 'Troco esquecido',
      planoContasId: planoReceita,
    });
    expect(await recusa(tx((t) => lancarMovimento(t, erp(), lancamento(caixaOeste))))).toBe('VALIDACAO');
    expect((await tx((t) => lancarMovimento(t, erp(), lancamento(caixaLeste)))).criado).toBe(true);
    // Na transferência, a loja da conta de origem.
    const transferencia = (origemContaId: string, destinoContaId: string) => ({
      origemContaId,
      destinoContaId,
      valor: '1.00',
      data: leste,
      descricao: 'Entre as lojas',
    });
    expect(await recusa(tx((t) => transferir(t, erp(), transferencia(caixaOeste, caixaLeste))))).toBe(
      'VALIDACAO',
    );
    expect((await tx((t) => transferir(t, erp(), transferencia(caixaLeste, caixaOeste)))).criada).toBe(true);
  });

  it('lançamento manual com plano; o movimento antes da data do saldo não conta; data do saldo alterada', async () => {
    const conta = await novaContaCorrente('Conta do saldo', '0.00', dia(-30));
    await tx((t) =>
      lancarMovimento(t, erp(), {
        contaCorrenteId: conta,
        natureza: 'entrada',
        valor: '100.00',
        data: dia(-10),
        descricao: 'Aluguel recebido',
        planoContasId: planoReceita,
      }),
    );
    await tx((t) =>
      lancarMovimento(t, erp(), {
        contaCorrenteId: conta,
        natureza: 'saida',
        valor: '30.00',
        data: dia(-2),
        descricao: 'Material',
        planoContasId: planoDespesa,
      }),
    );
    // Antes da data do saldo: aparece no extrato, não no saldo.
    await tx((t) =>
      lancarMovimento(t, erp(), {
        contaCorrenteId: conta,
        natureza: 'entrada',
        valor: '999.00',
        data: dia(-40),
        descricao: 'Antigo',
        planoContasId: planoReceita,
      }),
    );
    expect(await saldoAtual(conta)).toBe('70.00');
    // O plano do tipo errado e a data futura recusados.
    expect(
      await recusa(
        tx((t) =>
          lancarMovimento(t, erp(), {
            contaCorrenteId: conta,
            natureza: 'saida',
            valor: '1.00',
            data: hoje,
            descricao: 'Errado',
            planoContasId: planoReceita,
          }),
        ),
      ),
    ).toBe('VALIDACAO');
    expect(
      await recusa(
        tx((t) =>
          lancarMovimento(t, erp(), {
            contaCorrenteId: conta,
            natureza: 'entrada',
            valor: '1.00',
            data: dia(2),
            descricao: 'Futuro',
            planoContasId: planoReceita,
          }),
        ),
      ),
    ).toBe('VALIDACAO');
    expect(await saldoAtual(conta)).toBe('70.00');

    // A devolução em dinheiro: só o gerador, idempotente pela origem e sem auditoria do núcleo.
    const devolucao = {
      contaCorrenteId: conta,
      natureza: 'saida' as const,
      valor: '5.00',
      data: hoje,
      descricao: 'Devolução da venda',
      planoContasId: planoDespesa,
      origem: 'devolucao' as const,
      origemId: uuidv7(),
    };
    expect(await recusa(tx((t) => lancarMovimento(t, erp(), devolucao)))).toBe('ORIGEM_AUTOMATICA');
    const d1 = await tx((t) => lancarMovimento(t, gerador(), devolucao));
    const d2 = await tx((t) => lancarMovimento(t, gerador(), devolucao));
    expect(d1.criado).toBe(true);
    expect(d2).toEqual({ ...d1, criado: false });
    expect(await saldoAtual(conta)).toBe('65.00');
    expect(await acoesAuditoria('movimentos_conta_corrente', d1.id)).toEqual([]);
    // A data do saldo passa para 5 dias atrás com saldo inicial 500: só a saída de 30 e a devolução de 5 contam.
    await consultar(
      emp.nomeBanco,
      "update contas_correntes set data_saldo = $2, saldo_inicial = '500.00' where id = $1",
      [conta, dia(-5)],
    );
    expect(await tx((t) => recalcularSaldoContaCorrente(t, conta))).toBe('465.00');
    expect(await saldoAtual(conta)).toBe('465.00');
    expect((await tx((t) => saldoContaCorrente(t, conta))).saldoCalculado).toBe('465.00');
  });
});

describe('crédito do cliente (o que desce ao caixa)', () => {
  it('grava só o que mudou: a versão não sobe sem mudança, nem no dia seguinte só pelo atraso', async () => {
    const pessoa = await novaPessoa('Cliente estável', '500.00');
    await tx((t) =>
      criarConta(
        t,
        erp(),
        contaCrediario(pessoa, [
          { vencimento: dia(-5), valor: '80.00' },
          { vencimento: dia(25), valor: '80.00' },
        ]),
      ),
    );
    const versoes = async () =>
      umaLinha<{ saldo: string; parcelas: string }>(
        `select (select versao::text from saldos_credito_pessoas where pessoa_id = $1) as saldo,
                (select string_agg(versao::text, ',' order by id) from parcelas_credito_pessoas
                  where pessoa_id = $1 and excluido_em is null) as parcelas`,
        [pessoa],
      );
    const antes = await versoes();
    const r = await tx((t) => recalcularCreditoPessoa(t, pessoa));
    expect(r).toMatchObject({
      saldoGravado: false,
      parcelasGravadas: 0,
      limite: '500.00',
      saldoAberto: '160.00',
      saldoVencido: '80.00',
      maiorAtrasoDias: 5,
      parcelasAbertas: 2,
    });
    expect(await versoes()).toEqual(antes);

    // Como se o cálculo tivesse sido ontem, com um dia de atraso a menos: a estimativa de hoje bate, nada é regravado.
    await consultar(
      emp.nomeBanco,
      `update saldos_credito_pessoas set calculado_em = calculado_em - interval '1 day', maior_atraso_dias = 4
        where pessoa_id = $1`,
      [pessoa],
    );
    const ontem = await versoes();
    expect((await tx((t) => recalcularCreditoPessoa(t, pessoa))).saldoGravado).toBe(false);
    expect(await versoes()).toEqual(ontem);

    // O limite mudou: a linha do saldo é regravada (com o atraso de hoje), as das parcelas não.
    await consultar(emp.nomeBanco, "update pessoas set limite_compras = '600.00' where id = $1", [pessoa]);
    const mudou = await tx((t) => recalcularCreditoPessoa(t, pessoa));
    expect(mudou).toMatchObject({ saldoGravado: true, parcelasGravadas: 0, limite: '600.00' });
    expect(
      await umaLinha(
        'select maior_atraso_dias, limite::text from saldos_credito_pessoas where pessoa_id = $1',
        [pessoa],
      ),
    ).toEqual({ maior_atraso_dias: 5, limite: '600.00' });
  });

  it('numa loja de outro fuso, o atraso que só cresceu com as horas também não regrava a linha', async () => {
    // A conta é da loja de Kiritimati (UTC+14, um dia à frente da empresa a maior parte do dia): o maior atraso conta no
    // fuso da empresa, o mesmo da estimativa pelo `calculado_em`, e bate com ela a qualquer hora.
    const pessoa = await novaPessoa('Cliente da loja Leste');
    await tx((t) =>
      criarConta(t, erp(), contaCrediario(pessoa, [{ vencimento: dia(-10), valor: '50.00' }], lojaLeste)),
    );
    expect(
      await umaLinha(
        'select maior_atraso_dias, saldo_vencido::text from saldos_credito_pessoas where pessoa_id = $1',
        [pessoa],
      ),
    ).toEqual({ maior_atraso_dias: 10, saldo_vencido: '50.00' });
    const versao = async () =>
      (
        await umaLinha<{ v: string }>(
          'select versao::text as v from saldos_credito_pessoas where pessoa_id = $1',
          [pessoa],
        )
      ).v;
    // Como se o cálculo tivesse sido feito h horas atrás (com o atraso daquele dia na empresa), hora a hora por 30 h:
    // passa pelas duas meias-noites, a da empresa e a da loja.
    for (let h = 1; h <= 30; h++) {
      await consultar(
        emp.nomeBanco,
        `update saldos_credito_pessoas
            set calculado_em = now() - make_interval(hours => $2::int),
                maior_atraso_dias = ((now() - make_interval(hours => $2::int)) at time zone
                  coalesce((select fuso_horario from empresa limit 1), 'America/Sao_Paulo'))::date - $3::date
          where pessoa_id = $1`,
        [pessoa, h, dia(-10)],
      );
      const antes = await versao();
      expect((await tx((t) => recalcularCreditoPessoa(t, pessoa))).saldoGravado, `${h} h atrás`).toBe(false);
      expect(await versao()).toBe(antes);
    }
  });

  it('a pessoa que ganha saldo passa a ser relevante (crediário) e é tocada para descer inteira', async () => {
    const pessoa = await novaPessoa('Cliente novo no caderno');
    const antes = await umaLinha<{ versao: string }>('select versao::text from pessoas where id = $1', [
      pessoa,
    ]);
    await tx((t) => criarConta(t, erp(), contaCrediario(pessoa, [{ vencimento: dia(30), valor: '45.00' }])));
    const depois = await umaLinha<{ versao: string }>('select versao::text from pessoas where id = $1', [
      pessoa,
    ]);
    expect(BigInt(depois.versao)).toBeGreaterThan(BigInt(antes.versao));
    const linha = await umaLinha<Record<string, unknown>>(
      'select documento, numero, valor::text, saldo::text from parcelas_credito_pessoas where pessoa_id = $1',
      [pessoa],
    );
    expect(linha).toMatchObject({ numero: 1, valor: '45.00', saldo: '45.00' });
    expect(String(linha.documento)).toMatch(/^Conta \d+$/);
    expect(
      await consultar(
        emp.nomeBanco,
        "select 1 from pessoas_relevancia_loja where pessoa_id = $1 and motivo = 'crediario' and excluido_em is null",
        [pessoa],
      ),
    ).toHaveLength(1);
  });

  it('o crédito só muda com a 7300001 já presa', async () => {
    const pessoa = await novaPessoa('Cliente sem trava');
    await expect(tx((t) => recalcularCreditoPessoa(t, pessoa), false)).rejects.toThrow(/7300001/);
    await expect(
      tx(
        (t) => criarConta(t, erp(), contaCrediario(pessoa, [{ vencimento: dia(30), valor: '10.00' }])),
        false,
      ),
    ).rejects.toThrow(/7300001/);
  });
});

describe('fuso da loja', () => {
  it('hoje na loja vira o dia no fuso dela; a conta sem loja usa o da empresa', async () => {
    const [leste, oeste, semLoja, daEmpresa] = await amb.servicos.tenancy.executarNaEmpresa(contexto, () =>
      amb.servicos.tenancy
        .cx()
        .consulta(async (db) => [
          await lerHojeNaLoja(db, lojaLeste),
          await lerHojeNaLoja(db, lojaOeste),
          await lerHojeNaLoja(db, null),
          await lerHojeNaEmpresa(db),
        ]),
    );
    expect(leste > oeste).toBe(true);
    expect(leste).toBe(dataNoFuso(new Date(), 'Pacific/Kiritimati'));
    expect(oeste).toBe(dataNoFuso(new Date(), 'Pacific/Pago_Pago'));
    expect(semLoja).toBe(daEmpresa);

    // O "hoje" de Kiritimati ainda é futuro para a conta da loja de Pago Pago.
    const fornecedor = await novaPessoa('Fornecedor de dois fusos');
    const banco = await novaContaCorrente('Banco dos fusos');
    const contaOeste = await tx((t) =>
      criarConta(t, erp(), contaPagar(fornecedor, '10.00', dia(10), lojaOeste)),
    );
    const contaLeste = await tx((t) =>
      criarConta(t, erp(), contaPagar(fornecedor, '10.00', dia(10), lojaLeste)),
    );
    const baixa = { dataPagamento: leste, valorPago: '10.00', contaCorrenteId: banco };
    expect(await recusa(tx((t) => baixarParcela(t, erp(), contaOeste.parcelaIds[0]!, baixa)))).toBe(
      'VALIDACAO',
    );
    expect((await tx((t) => baixarParcela(t, erp(), contaLeste.parcelaIds[0]!, baixa))).situacao).toBe(
      'quitada',
    );
  });
});

describe('o que a mão não desfaz e o que só sai sem baixa', () => {
  it('a conta da integração: sem exclusão nem cancelamento pelo ERP; a baixa manual dela estorna normalmente', async () => {
    const pessoa = await novaPessoa('Cliente da venda a prazo');
    const banco = await novaContaCorrente('Banco da integração');
    const conta = await tx((t) =>
      criarConta(t, gerador(), {
        ...contaCrediario(pessoa, [{ vencimento: dia(30), valor: '70.00' }]),
        origem: 'venda',
        origemId: uuidv7(),
        planoContasId: planoVendasPdv,
      }),
    );
    const p = conta.parcelaIds[0]!;
    expect(await recusa(tx((t) => excluirConta(t, erp(), conta.id)))).toBe('ORIGEM_AUTOMATICA');
    expect(await recusa(tx((t) => cancelarConta(t, erp(), conta.id, 'Cancelar pela mão')))).toBe(
      'ORIGEM_AUTOMATICA',
    );
    expect(await recusa(tx((t) => cancelarParcela(t, erp(), p, 'Cancelar pela mão')))).toBe(
      'ORIGEM_AUTOMATICA',
    );

    // A baixa manual (o cliente pagou no escritório) e o estorno dela, pelo ERP.
    const manual = await tx((t) =>
      baixarParcela(t, erp(), p, { dataPagamento: hoje, valorPago: '20.00', contaCorrenteId: banco }),
    );
    expect(
      (await tx((t) => estornarBaixa(t, erp(), manual.baixaId, 'Pagou em outra parcela'))).situacao,
    ).toBe('em_aberto');

    // A baixa da integração: só o gerador grava e só o gerador estorna.
    const automatica = {
      dataPagamento: hoje,
      valorPago: '70.00',
      contaCorrenteId: banco,
      origem: 'venda' as const,
    };
    expect(await recusa(tx((t) => baixarParcela(t, erp(), p, automatica)))).toBe('ORIGEM_AUTOMATICA');
    const b = await tx((t) => baixarParcela(t, gerador(), p, automatica));
    expect(await recusa(tx((t) => estornarBaixa(t, erp(), b.baixaId, 'Estorno pela mão')))).toBe(
      'ORIGEM_AUTOMATICA',
    );
    expect((await tx((t) => estornarBaixa(t, gerador(), b.baixaId, 'Venda cancelada'))).situacao).toBe(
      'em_aberto',
    );
    // O gerador desfaz a conta pela origem.
    await tx((t) => cancelarConta(t, gerador(), conta.id, 'Venda cancelada'));
    expect(await parcela(p)).toMatchObject({ situacao: 'cancelada' });
    expect(
      await umaLinha(
        'select saldo_aberto::text, parcelas_abertas from saldos_credito_pessoas where pessoa_id = $1',
        [pessoa],
      ),
    ).toEqual({ saldo_aberto: '0.00', parcelas_abertas: 0 });
  });

  it('exclusão e cancelamento só sem baixa válida; o cancelamento grava o motivo', async () => {
    const fornecedor = await novaPessoa('Fornecedor excluído');
    const banco = await novaContaCorrente('Banco da exclusão');
    const comBaixa = await tx((t) =>
      criarConta(t, erp(), {
        ...contaPagar(fornecedor, '50.00'),
        parcelas: [
          { vencimento: dia(10), valor: '25.00' },
          { vencimento: dia(40), valor: '25.00' },
        ],
      }),
    );
    const [pa, pb] = comBaixa.parcelaIds as [string, string];
    await tx((t) =>
      baixarParcela(t, erp(), pa, { dataPagamento: hoje, valorPago: '25.00', contaCorrenteId: banco }),
    );
    expect(await recusa(tx((t) => excluirConta(t, erp(), comBaixa.id)))).toBe('CONTA_COM_BAIXA');
    expect(await recusa(tx((t) => cancelarConta(t, erp(), comBaixa.id, 'Desistência')))).toBe(
      'PARCELA_COM_BAIXA',
    );
    // A parcela sem baixa cancela sozinha, com o motivo.
    await tx((t) => cancelarParcela(t, erp(), pb, 'Desconto negociado'));
    expect(
      await umaLinha(
        'select situacao, motivo_cancelamento, cancelada_em is not null as data from parcelas_financeiras where id = $1',
        [pb],
      ),
    ).toEqual({ situacao: 'cancelada', motivo_cancelamento: 'Desconto negociado', data: true });

    const semBaixa = await tx((t) => criarConta(t, erp(), contaPagar(fornecedor, '15.00')));
    await tx((t) => excluirConta(t, erp(), semBaixa.id));
    expect(
      await umaLinha(
        `select c.excluido_em is not null as conta, bool_and(p.excluido_em is not null) as parcelas
           from contas_financeiras c join parcelas_financeiras p on p.conta_id = c.id where c.id = $1 group by c.id`,
        [semBaixa.id],
      ),
    ).toEqual({ conta: true, parcelas: true });
    const acoes = await consultar<{ acao: string }>(
      emp.nomeBanco,
      "select acao from auditoria where entidade = 'contas_financeiras' and registro_id = $1 order by criado_em, id",
      [semBaixa.id],
    );
    expect(acoes.map((a) => a.acao)).toEqual(['criar', 'excluir']);
  });

  it('a conta de um documento do ERP não se exclui pela mão (ORIGEM_COM_DOCUMENTO)', async () => {
    const fornecedor = await novaPessoa('Fornecedor da nota');
    const daNota = await tx((t) =>
      criarConta(t, erp(), {
        ...contaPagar(fornecedor, '30.00'),
        origem: 'nota_entrada',
        origemId: uuidv7(),
      }),
    );
    expect(await recusa(tx((t) => excluirConta(t, erp(), daNota.id)))).toBe('ORIGEM_COM_DOCUMENTO');
    expect(
      await umaLinha('select excluido_em is null as viva from contas_financeiras where id = $1', [daNota.id]),
    ).toEqual({ viva: true });
  });

  it('o estorno desfaz mesmo na conta corrente inativa; a baixa nova nela, não', async () => {
    const fornecedor = await novaPessoa('Fornecedor do banco encerrado');
    const banco = await novaContaCorrente('Banco encerrado', '200.00');
    const conta = await tx((t) =>
      criarConta(t, erp(), {
        ...contaPagar(fornecedor, '60.00'),
        parcelas: [
          { vencimento: dia(10), valor: '30.00' },
          { vencimento: dia(40), valor: '30.00' },
        ],
      }),
    );
    const [pa, pb] = conta.parcelaIds as [string, string];
    const b = await tx((t) =>
      baixarParcela(t, erp(), pa, { dataPagamento: hoje, valorPago: '30.00', contaCorrenteId: banco }),
    );
    expect(await saldoAtual(banco)).toBe('170.00');
    await consultar(emp.nomeBanco, 'update contas_correntes set ativa = false where id = $1', [banco]);
    expect(
      await recusa(
        tx((t) =>
          baixarParcela(t, erp(), pb, { dataPagamento: hoje, valorPago: '30.00', contaCorrenteId: banco }),
        ),
      ),
    ).toBe('CONTA_CORRENTE_INATIVA');
    const e = await tx((t) => estornarBaixa(t, erp(), b.baixaId, 'Pago pelo banco novo'));
    expect(e.movimentoId).not.toBeNull();
    expect(e.situacao).toBe('em_aberto');
    expect(await saldoAtual(banco)).toBe('200.00');
  });

  it('a parcela cancelada não recebe baixa, a renegociada não estorna, e a versão velha dá 409', async () => {
    const fornecedor = await novaPessoa('Fornecedor das recusas');
    const banco = await novaContaCorrente('Banco das recusas', '500.00');
    const conta = await tx((t) =>
      criarConta(t, erp(), {
        ...contaPagar(fornecedor, '90.00'),
        parcelas: [
          { vencimento: dia(10), valor: '30.00' },
          { vencimento: dia(40), valor: '30.00' },
          { vencimento: dia(70), valor: '30.00' },
        ],
      }),
    );
    const [pa, pb, pc] = conta.parcelaIds as [string, string, string];
    const baixa = { dataPagamento: hoje, valorPago: '10.00', contaCorrenteId: banco };
    const versaoDe = async (tabela: string, id: string) =>
      (await umaLinha<{ v: number }>(`select versao::int as v from ${tabela} where id = $1`, [id])).v;

    // A versão lida pela tela: outra gravação no meio dá 409 na baixa e no cancelamento (parcela e conta).
    const lidaA = await versaoDe('parcelas_financeiras', pa);
    const lidaB = await versaoDe('parcelas_financeiras', pb);
    const lidaConta = await versaoDe('contas_financeiras', conta.id);
    await consultar(
      emp.nomeBanco,
      "update parcelas_financeiras set observacao = 'outra gravação' where conta_id = $1",
      [conta.id],
    );
    await consultar(
      emp.nomeBanco,
      "update contas_financeiras set descricao = 'Outra gravação' where id = $1",
      [conta.id],
    );
    expect(await versaoDe('parcelas_financeiras', pa)).not.toBe(lidaA);
    expect(await versaoDe('contas_financeiras', conta.id)).not.toBe(lidaConta);
    expect(await recusa(tx((t) => baixarParcela(t, erp(), pa, { ...baixa, versao: lidaA })))).toBe(
      'CONFLITO_VERSAO',
    );
    expect(await recusa(tx((t) => cancelarParcela(t, erp(), pb, 'Desistência', lidaB)))).toBe(
      'CONFLITO_VERSAO',
    );
    expect(await recusa(tx((t) => cancelarConta(t, erp(), conta.id, 'Desistência', lidaConta)))).toBe(
      'CONFLITO_VERSAO',
    );
    expect(await parcela(pb)).toMatchObject({ situacao: 'em_aberto' });
    // Com a versão atual, passa.
    await tx(async (t) =>
      cancelarParcela(t, erp(), pb, 'Desistência', await versaoDe('parcelas_financeiras', pb)),
    );
    expect(await parcela(pb)).toMatchObject({ situacao: 'cancelada' });

    // A cancelada não recebe baixa.
    expect(await recusa(tx((t) => baixarParcela(t, erp(), pb, baixa)))).toBe('PARCELA_NAO_BAIXAVEL');

    // A renegociada (o fluxo é do F4-B10; aqui a situação gravada direto) não recebe baixa nem estorna a que tem.
    const b = await tx((t) => baixarParcela(t, erp(), pc, baixa));
    const renegociacao = await tx((t) => criarConta(t, erp(), contaPagar(fornecedor, '30.00', dia(100))));
    await consultar(
      emp.nomeBanco,
      "update parcelas_financeiras set situacao = 'renegociada', renegociada_em_conta_id = $2 where id = $1",
      [pc, renegociacao.id],
    );
    expect(await recusa(tx((t) => estornarBaixa(t, erp(), b.baixaId, 'Renegociada antes')))).toBe(
      'PARCELA_RENEGOCIADA',
    );
    expect(await recusa(tx((t) => baixarParcela(t, erp(), pc, baixa)))).toBe('PARCELA_NAO_BAIXAVEL');
  });
});
