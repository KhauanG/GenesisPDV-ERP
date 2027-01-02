/**
 * Carga da tarefa diária do atraso do crédito e da reconstrução das projeções (Fase 4, F4-B22; README da API › decisão
 * 332). Fora do CI e do `verificar-local.sh`: `pnpm --filter api carga:credito-atraso`. Num ambiente descartável
 * (`criarAmbiente`, no PostgreSQL de `DATABASE_URL`), gera por SQL (`generate_series`, dados inventados) `--pessoas`
 * clientes com limite, cada um com uma conta de crediário de 3 parcelas (uma vencida há 40 dias, uma que vence hoje nos
 * `--vencendo` primeiros e daqui a 10 dias nos outros, e uma daqui a 30 dias) e uma baixa parcial em 1 de cada 4.
 *
 * Mede, com a 7300001 de cada lote (o `MedidorTravaVersao` do percurso):
 *
 * 1. a **reconstrução** (`db:recalcular-credito --corrigir`, o executor do comando, `PESSOAS_DO_CREDITO`): cria as
 *    linhas do espelho de todas as pessoas;
 * 2. o **dia seguinte** (o relógio falso: as datas um dia para trás, sem versão nova): a tarefa (`CreditoAtraso`) refaz
 *    só as `--vencendo` pessoas, e só elas ganham versão;
 * 3. a **segunda execução** do mesmo dia: nenhuma candidata (o custo da consulta das candidatas sozinha);
 * 4. a **conferência** da reconstrução (sem `--corrigir`): nada a regravar.
 *
 * Confere (e reprova, saindo com 1): as pessoas refeitas e as versões novas do passo 2 são exatamente as `--vencendo`,
 * o passo 3 sem nenhuma e o 4 sem divergência. Imprime o resumo em JSON (`--saida=resultado.json` grava também) e apaga
 * os bancos no fim.
 *
 * Opções: `--pessoas=20000`, `--vencendo=2000`, `--lote=25` (o padrão da tarefa), `--saida=resultado.json`.
 */
import { writeFileSync } from 'node:fs';
import {
  CreditoAtraso,
  executorLoteCreditoDoCliente,
  LOTE_CREDITO_ATRASO,
  PESSOAS_DO_CREDITO,
  recalcularCreditoEmLotes,
  type ResultadoCreditoEmLotes,
} from '../../src/financeiro/credito-atraso.js';
import { conectar, consultar, criarAmbiente, criarLoja } from '../integracao/ambiente.js';
import { lerArgumentos } from './terminal-carga.js';

const arg = lerArgumentos();
const PESSOAS = arg.numero('pessoas', 20_000);
const VENCENDO = Math.min(PESSOAS, arg.numero('vencendo', 2000));
const LOTE = arg.numero('lote', LOTE_CREDITO_ATRASO);
const SAIDA = arg.texto('saida');

const segundos = (ms: number) => Math.round(ms / 100) / 10;
const trava = (r: ResultadoCreditoEmLotes) => ({ lotes: r.lotes, ...r.trava });

const amb = await criarAmbiente({ comApp: false });
try {
  const emp = await amb.criarEmpresa();
  const loja = await criarLoja(emp.nomeBanco, 1, 'Loja Carga');
  const banco = emp.nomeBanco;
  const [{ plano }] = (await consultar<{ plano: string }>(
    banco,
    "select id as plano from planos_contas where chave_sistema = 'vendas_erp'",
  )) as [{ plano: string }];
  const [{ forma }] = (await consultar<{ forma: string }>(
    banco,
    "select id as forma from formas_pagamento where tipo_forma = 'crediario' and a_prazo",
  )) as [{ forma: string }];
  const [{ conta }] = (await consultar<{ conta: string }>(
    banco,
    `insert into contas_correntes (tipo, descricao, saldo_inicial, data_saldo, saldo_atual)
     values ('caixa', 'Caixa da carga', 0, current_date - 400, 0) returning id as conta`,
  )) as [{ conta: string }];

  // A massa (dados inventados): as pessoas em ordem de nome, a conta de cada uma e as 3 parcelas.
  const t0 = performance.now();
  const hoje = "(now() at time zone 'America/Sao_Paulo')::date";
  await consultar(
    banco,
    `insert into pessoas (nome, tipo, limite_compras)
     select 'CLIENTE CARGA ' || lpad(g::text, 6, '0'), 'PF', 500 from generate_series(1, $1::int) g`,
    [PESSOAS],
  );
  await consultar(
    banco,
    `insert into contas_financeiras (tipo, origem, pessoa_id, descricao, loja_id, plano_contas_id, data_lancamento,
                                     competencia, forma_pagamento_id, valor_total)
     select 'receber', 'manual', id, 'Crediário da carga', $1, $2, ${hoje} - 45,
            date_trunc('month', ${hoje} - 45)::date, $3, 300 from pessoas where nome like 'CLIENTE CARGA %'`,
    [loja, plano, forma],
  );
  await consultar(
    banco,
    `insert into parcelas_financeiras (conta_id, numero, quantidade_parcelas, vencimento, valor)
     select c.id, n, 3,
            case n when 1 then ${hoje} - 40
                   when 2 then case when p.nome <= 'CLIENTE CARGA ' || lpad($1::text, 6, '0') then ${hoje} else ${hoje} + 10 end
                   else ${hoje} + 30 end,
            100
       from contas_financeiras c join pessoas p on p.id = c.pessoa_id cross join generate_series(1, 3) n`,
    [VENCENDO],
  );
  // A baixa parcial de R$ 40 (juros 4,00, multa 2,00) na parcela vencida de 1 em cada 4 pessoas.
  await consultar(
    banco,
    `with alvo as (
       select pa.id, row_number() over (order by pa.id) as i from parcelas_financeiras pa where pa.numero = 1)
     insert into baixas_financeiras (parcela_id, data_pagamento, valor_pago, juros, multa, conta_corrente_id, origem)
     select id, ${hoje} - 10, 40, 4, 2, $1, 'importacao' from alvo where i % 4 = 0`,
    [conta],
  );
  await consultar(
    banco,
    `update parcelas_financeiras p set valor_pago = 34, situacao = 'parcial'
      where exists (select 1 from baixas_financeiras b where b.parcela_id = p.id)`,
  );
  await consultar(banco, 'analyze');
  const massaMs = performance.now() - t0;

  const c = await conectar(banco);
  try {
    // 1. A reconstrução (o executor do comando, gravando).
    let t = performance.now();
    const reconstrucao = await recalcularCreditoEmLotes({
      executarLote: executorLoteCreditoDoCliente(c, true),
      consulta: PESSOAS_DO_CREDITO,
      lote: LOTE,
    });
    const reconstrucaoMs = performance.now() - t;
    const [{ cursor }] = (await consultar<{ cursor: string }>(
      banco,
      'select max(versao)::text as cursor from saldos_credito_pessoas',
    )) as [{ cursor: string }];

    // 2. O dia seguinte: o relógio falso (as datas um dia para trás, sem trigger) e a tarefa.
    await c.query('begin');
    await c.query('set local session_replication_role = replica');
    await c.query('update parcelas_financeiras set vencimento = vencimento - 1');
    await c.query('update baixas_financeiras set data_pagamento = data_pagamento - 1');
    await c.query("update saldos_credito_pessoas set calculado_em = calculado_em - interval '1 day'");
    await c.query(
      'update parcelas_credito_pessoas set vencimento = vencimento - 1, inicio_juros = inicio_juros - 1',
    );
    await c.query('commit');
    const tarefa = new CreditoAtraso(
      amb.servicos.controle,
      amb.servicos.resolvedor,
      amb.servicos.tenancy,
      LOTE,
    );
    t = performance.now();
    const dia = await tarefa.executar();
    const diaMs = performance.now() - t;
    const [{ novas }] = (await consultar<{ novas: number }>(
      banco,
      'select count(*)::int as novas from saldos_credito_pessoas where versao > $1::bigint',
      [cursor],
    )) as [{ novas: number }];

    // 3. A segunda execução do mesmo dia (só a consulta das candidatas).
    t = performance.now();
    const segunda = await tarefa.executar();
    const segundaMs = performance.now() - t;

    // 4. A conferência da reconstrução (sem gravar).
    t = performance.now();
    const conferencia = await recalcularCreditoEmLotes({
      executarLote: executorLoteCreditoDoCliente(c, false),
      consulta: PESSOAS_DO_CREDITO,
      lote: LOTE,
    });
    const conferenciaMs = performance.now() - t;

    const erros: string[] = [];
    if (dia.falhas.length) erros.push(`a tarefa falhou: ${JSON.stringify(dia.falhas)}`);
    if (dia.pessoas !== VENCENDO || dia.saldosGravados !== VENCENDO)
      erros.push(`o dia seguinte refez ${dia.pessoas} (gravou ${dia.saldosGravados}), esperado ${VENCENDO}`);
    if (novas !== VENCENDO) erros.push(`${novas} versões novas no saldo, esperado ${VENCENDO}`);
    if (segunda.pessoas !== 0) erros.push(`a segunda execução refez ${segunda.pessoas}`);
    if (conferencia.saldosGravados + conferencia.parcelasGravadas !== 0)
      erros.push(
        `a conferência achou ${conferencia.saldosGravados + conferencia.parcelasGravadas} divergência(s)`,
      );
    if (erros.length) process.exitCode = 1;

    const resultado = {
      carga: 'F4-B22 tarefa do atraso do crédito e reconstrução',
      parametros: { pessoas: PESSOAS, vencendo: VENCENDO, lote: LOTE },
      massa_s: segundos(massaMs),
      reconstrucao: {
        s: segundos(reconstrucaoMs),
        pessoas: reconstrucao.pessoas,
        saldos: reconstrucao.saldosGravados,
        parcelas: reconstrucao.parcelasGravadas,
        trava_ms: trava(reconstrucao),
      },
      dia_seguinte: {
        s: segundos(diaMs),
        pessoas: dia.pessoas,
        saldos: dia.saldosGravados,
        versoes_novas: novas,
        lotes: dia.lotes,
        trava_maxima_ms: dia.travaMaximaMs,
      },
      segunda_execucao: { s: segundos(segundaMs), pessoas: segunda.pessoas, lotes: segunda.lotes },
      conferencia: {
        s: segundos(conferenciaMs),
        divergencias: conferencia.saldosGravados + conferencia.parcelasGravadas,
        trava_ms: trava(conferencia),
      },
      erros,
    };
    console.log(JSON.stringify(resultado, null, 2));
    if (SAIDA) writeFileSync(SAIDA, `${JSON.stringify(resultado, null, 2)}\n`, 'utf8');
  } finally {
    await c.end();
  }
} finally {
  await amb.fechar();
}
