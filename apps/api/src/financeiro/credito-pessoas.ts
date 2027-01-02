/**
 * O crédito do cliente que desce ao caixa (MD 3.5.3, 3.5.5; SYNC 14.1; Fase 4, F4-B3; README da API › decisão 310): as
 * projeções `saldos_credito_pessoas` (o limite efetivo, o saldo em aberto e o vencido, o maior atraso e as parcelas
 * abertas) e `parcelas_credito_pessoas` (uma linha por parcela aberta), refeitas a partir das **parcelas a receber das
 * formas de crédito** (a prazo, crédito de funcionário e boleto: a forma da parcela, senão a da conta) na transação de
 * quem mudou a parcela (a conta, a baixa, o estorno, o cancelamento).
 *
 * As duas tabelas descem ao caixa (`fn_versao`: cada linha gravada ganha versão e vai a todos os terminais em que a
 * pessoa é relevante), então o recálculo **grava só o que mudou**: o `calculado_em` só anda quando outra coluna muda, e
 * o `maior_atraso_dias` vale no `calculado_em` (o atraso de hoje é estimado pelo `atrasoCredito` do shared, na API e no
 * caixa): se a única diferença é o atraso que cresceu com os dias, nada é regravado (senão todo devedor ganharia versão
 * nova todo dia). O `dias_atraso` da parcela segue a mesma regra: regravado só junto com outra coluna da linha.
 *
 * A base dos juros e da multa de cada parcela aberta (F4-B22; README da API › decisões 331 e 332): o `inicio_juros`, o
 * `juros_pagos_periodo` e a `multa_paga` da linha da parcela saem do `resumoBaixas` do shared (as baixas da parcela, a
 * mesma conta da sugestão do ERP), no mesmo recálculo que a baixa e o estorno já chamam na transação deles; o caixa os
 * usa no `alocarRecebimento` sem cobrar de novo os juros e a multa da parcela com baixa parcial. Não dependem do dia:
 * mudam só com uma baixa ou um estorno.
 *
 * Travas (plano da Fase 4 › Padrões, "Ordem das travas"): a 7300001 já presa (assertiva), depois a linha da pessoa com
 * `for no key update` (dois recálculos da mesma pessoa se enfileiram, e a FK das filhas não espera) antes de ler as
 * parcelas.
 *
 * O alerta `LIMITE_CREDITO_EXCEDIDO` (F4-B24; SYNC 14.3): o recálculo confere o saldo em aberto contra o limite efetivo
 * de agora e fecha o alerta aberto da pessoa quando ele cabe (`fecharAlertaLimiteCredito`, pela chave do alerta); quem
 * o abre é a venda aplicada (`alertarLimiteCreditoExcedido`).
 *
 * Fusos: a parcela vence (entra no saldo vencido e no `dias_atraso` da linha dela) no fuso da loja da conta. O
 * `maior_atraso_dias` da linha do saldo conta os dias das parcelas já vencidas no fuso da **empresa**, o mesmo da
 * estimativa (o dia do `calculado_em` e o hoje), porque o crédito é da pessoa em todas as lojas: com os dois lados no
 * mesmo fuso, o atraso que só cresceu com os dias bate com a estimativa a qualquer hora, mesmo com lojas de fusos
 * diferentes (contado no fuso de cada loja, a hora entre as duas meias-noites regravaria a linha só pelo atraso).
 */
import {
  atrasoCredito,
  atrasoParcela,
  dec,
  decTexto,
  resumoBaixas,
  saldoParcela,
  type BaixaResumo,
} from '@genesis/shared';
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { fusoDaEmpresa, hojeNaEmpresa, hojeNaLoja } from '../comum/fuso.js';
import { lerConfiguracao } from '../configuracoes/valores.js';
import {
  baixasFinanceiras,
  parcelasCreditoPessoas,
  saldosCreditoPessoas,
} from '../database/empresa/schema/index.js';
import { recalcularRelevancia } from '../pessoas/relevancia.js';
import type { DbEmpresa } from '../tenancy/tenancy.js';
import { cortar, exigirTravaVersao, type DepsFinanceiro } from './comum.js';
import { fecharAlertaLimiteCredito } from './integracao/limite-credito.js';

/**
 * A forma de crédito (SQL): a parcela entra no crédito do cliente quando a forma dela (ou a da conta) é a prazo, crédito
 * de funcionário ou boleto. `f` é o alias de `formas_pagamento` já ligado pela forma efetiva.
 */
export const FORMA_DE_CREDITO = sql`(f.a_prazo or f.credito_funcionario or f.e_boleto)`;

/** As situações gravadas em que a parcela ainda deve (a Atrasada é derivada delas). */
const SITUACOES_ABERTAS = sql`('em_aberto', 'parcial', 'boleto_enviado')`;

/**
 * A parcela a receber de forma de crédito ainda aberta (SQL; `p` é `parcelas_financeiras`, `c` a conta dela e `f` a
 * forma efetiva): a regra única do que entra no crédito do cliente, usada pelo `recalcularCreditoPessoa` e pelas
 * consultas da tarefa diária e da reconstrução (`credito-atraso.ts`), para a tarefa escolher exatamente as pessoas
 * cujo vencido o recálculo muda.
 */
export const PARCELA_DE_CREDITO_ABERTA = sql`
  c.tipo = 'receber' and c.pessoa_id is not null and c.excluido_em is null and p.excluido_em is null
  and p.situacao in ${SITUACOES_ABERTAS} and p.valor_liquido > p.valor_pago and ${FORMA_DE_CREDITO}`;

/**
 * As pessoas cujo crédito uma conta a receber move: a da conta, se alguma parcela é de forma de crédito. Quem muda a
 * parcela chama antes da trava dela, para saber se precisa da 7300001 (e já a ter presa) e de quem recalcular depois.
 */
export async function pessoaDoCreditoDaConta(tx: DbEmpresa, contaId: string): Promise<string | null> {
  const { rows } = await tx.execute<{ pessoa_id: string | null }>(sql`
    select c.pessoa_id from contas_financeiras c
     where c.id = ${contaId} and c.tipo = 'receber' and c.pessoa_id is not null
       and exists (select 1 from parcelas_financeiras p
                     join formas_pagamento f on f.id = coalesce(p.forma_pagamento_id, c.forma_pagamento_id)
                    where p.conta_id = c.id and ${FORMA_DE_CREDITO})`);
  return rows[0]?.pessoa_id ?? null;
}

/** O que o recálculo gravou (para o teste e para quem quer saber se o caixa vai receber alguma linha). */
export interface CreditoRecalculado {
  /** A linha de `saldos_credito_pessoas` foi criada ou regravada. */
  saldoGravado: boolean;
  /** Linhas de `parcelas_credito_pessoas` criadas, regravadas ou excluídas. */
  parcelasGravadas: number;
  limite: string;
  saldoAberto: string;
  saldoVencido: string;
  maiorAtrasoDias: number;
  parcelasAbertas: number;
}

/**
 * O `calculado_em` gravado: o `now()` do Postgres, o mesmo instante (o início da transação) do `hoje_loja` e do
 * `hoje_empresa` que decidiram o vencido e o atraso. Com o relógio da aplicação, a transação que começa antes da
 * meia-noite da loja e grava depois (a espera pela 7300001, sem limite no push e nas tarefas) gravaria o dia seguinte
 * ao "hoje" da conta, e a parcela que vencia naquele dia nunca viraria candidata da tarefa diária
 * (`PESSOAS_COM_PARCELA_QUE_VENCEU` pede `vencimento >=` o dia do `calculado_em`). README da API › decisão 332.
 */
const CALCULADO_EM = sql`now()`;

type ParcelaAberta = {
  id: string;
  numero: number;
  vencimento: string;
  valor_liquido: string;
  valor_pago: string;
  documento: string;
  hoje_loja: string;
  hoje_empresa: string;
};

/**
 * Refaz o crédito de uma pessoa (MD 3.5.3, 3.5.5): grava só o que mudou, exclui logicamente a linha da parcela que
 * deixou de estar aberta (quitada, cancelada, renegociada, excluída, ou que passou a outra pessoa) e chama o
 * `recalcularRelevancia` (o motivo `crediario` pelo saldo em aberto; a pessoa que passa a ser relevante é tocada com as
 * filhas, para descer inteira). Exige a 7300001 já presa nesta transação.
 */
export async function recalcularCreditoPessoa(tx: DbEmpresa, pessoaId: string): Promise<CreditoRecalculado> {
  await exigirTravaVersao(tx);
  const { rows: pessoas } = await tx.execute<{ limite_compras: string | null }>(
    sql`select limite_compras::text from pessoas where id = ${pessoaId} for no key update`,
  );
  const pessoa = pessoas[0];
  if (!pessoa) throw new Error(`Crédito de uma pessoa que não existe: ${pessoaId}`);

  const { rows: abertas } = await tx.execute<ParcelaAberta>(sql`
    select p.id, p.numero, p.vencimento::text, p.valor_liquido::text, p.valor_pago::text,
           coalesce(v.numero_exibicao, nullif(c.documento, ''), 'Conta ' || c.codigo) as documento,
           ${hojeNaLoja(sql`c.loja_id`)}::text as hoje_loja, ${hojeNaEmpresa}::text as hoje_empresa
      from parcelas_financeiras p
      join contas_financeiras c on c.id = p.conta_id
      join formas_pagamento f on f.id = coalesce(p.forma_pagamento_id, c.forma_pagamento_id)
      left join vendas v on v.id = c.venda_id
     where c.pessoa_id = ${pessoaId} and ${PARCELA_DE_CREDITO_ABERTA}
     order by p.vencimento, c.codigo, p.numero`);

  // As baixas das parcelas abertas (todas: o resumo separa as válidas), numa consulta só, para a base dos juros e da multa.
  const baixasPorParcela = new Map<string, BaixaResumo[]>();
  if (abertas.length) {
    const baixas = await tx
      .select({
        parcelaId: baixasFinanceiras.parcelaId,
        dataPagamento: baixasFinanceiras.dataPagamento,
        valorPago: baixasFinanceiras.valorPago,
        juros: baixasFinanceiras.juros,
        multa: baixasFinanceiras.multa,
        desconto: baixasFinanceiras.desconto,
        estornada: baixasFinanceiras.estornada,
        estornoDeId: baixasFinanceiras.estornoDeId,
      })
      .from(baixasFinanceiras)
      .where(
        inArray(
          baixasFinanceiras.parcelaId,
          abertas.map((p) => p.id),
        ),
      )
      .orderBy(asc(baixasFinanceiras.id));
    for (const { parcelaId, ...b } of baixas) {
      const lista = baixasPorParcela.get(parcelaId);
      if (lista) lista.push(b);
      else baixasPorParcela.set(parcelaId, [b]);
    }
  }

  // O limite efetivo: o da pessoa, senão o padrão da empresa (`financeiro.limite_credito_padrao`).
  const limite = decTexto(
    pessoa.limite_compras ?? (await lerConfiguracao<string>(tx, 'financeiro.limite_credito_padrao')) ?? '0',
    2,
  );
  let saldoAberto = dec(0);
  let saldoVencido = dec(0);
  let maiorAtraso = 0;
  const linhas = abertas.map((p) => {
    const saldo = saldoParcela({ valorLiquido: p.valor_liquido, valorPago: p.valor_pago });
    const atraso = atrasoParcela(p.vencimento, p.hoje_loja);
    saldoAberto = saldoAberto.plus(dec(saldo));
    if (atraso > 0) {
      saldoVencido = saldoVencido.plus(dec(saldo));
      // Vencida na loja; os dias, no fuso da empresa (o da estimativa pelo `calculado_em`).
      maiorAtraso = Math.max(maiorAtraso, atrasoParcela(p.vencimento, p.hoje_empresa));
    }
    const resumo = resumoBaixas(p.valor_liquido, baixasPorParcela.get(p.id) ?? []);
    return {
      parcelaFinanceiraId: p.id,
      documento: cortar(p.documento, 40),
      numero: p.numero,
      vencimento: p.vencimento,
      valor: decTexto(p.valor_liquido, 2),
      saldo,
      diasAtraso: atraso,
      inicioJuros: resumo.inicioJuros,
      jurosPagosPeriodo: resumo.jurosPagosPeriodo,
      multaPaga: resumo.multaPaga,
    };
  });
  const novo = {
    limite,
    saldoAberto: decTexto(saldoAberto, 2),
    saldoVencido: decTexto(saldoVencido, 2),
    maiorAtrasoDias: maiorAtraso,
    parcelasAbertas: linhas.length,
  };

  // A linha do saldo (única por pessoa, mesmo excluída): compara com o atraso estimado hoje, não com o gravado.
  const { rows: atuais } = await tx.execute<{
    id: string;
    excluida: boolean;
    limite: string;
    saldo_aberto: string;
    saldo_vencido: string;
    maior_atraso_dias: number;
    parcelas_abertas: number;
    calculado_dia: string;
    hoje: string;
  }>(sql`
    select id, excluido_em is not null as excluida, limite::text, saldo_aberto::text, saldo_vencido::text,
           maior_atraso_dias, parcelas_abertas,
           (calculado_em at time zone ${fusoDaEmpresa})::date::text as calculado_dia, ${hojeNaEmpresa}::text as hoje
      from saldos_credito_pessoas where pessoa_id = ${pessoaId}`);
  const atual = atuais[0];
  let saldoGravado = false;
  if (atual) {
    const estimado = atrasoCredito(
      atual.maior_atraso_dias,
      atual.saldo_vencido,
      atual.calculado_dia,
      atual.hoje,
    );
    const igual =
      !atual.excluida &&
      dec(atual.limite).eq(dec(novo.limite)) &&
      dec(atual.saldo_aberto).eq(dec(novo.saldoAberto)) &&
      dec(atual.saldo_vencido).eq(dec(novo.saldoVencido)) &&
      atual.parcelas_abertas === novo.parcelasAbertas &&
      estimado === novo.maiorAtrasoDias;
    if (!igual) {
      await tx
        .update(saldosCreditoPessoas)
        .set({ ...novo, excluidoEm: null, calculadoEm: CALCULADO_EM, atualizadoEm: new Date() })
        .where(eq(saldosCreditoPessoas.id, atual.id));
      saldoGravado = true;
    }
  } else if (linhas.length > 0 || dec(pessoa.limite_compras).gt(0)) {
    // Sem nada aberto e sem limite próprio a pessoa não precisa da linha (o caixa usa o padrão da empresa).
    await tx.insert(saldosCreditoPessoas).values({ pessoaId, ...novo, calculadoEm: CALCULADO_EM });
    saldoGravado = true;
  }

  // As linhas das parcelas: a que existe e mudou é regravada; a que falta, criada; a que saiu, excluída.
  const existentes = await tx
    .select()
    .from(parcelasCreditoPessoas)
    .where(
      and(
        isNull(parcelasCreditoPessoas.excluidoEm),
        linhas.length
          ? sql`(${parcelasCreditoPessoas.pessoaId} = ${pessoaId} or ${inArray(
              parcelasCreditoPessoas.parcelaFinanceiraId,
              linhas.map((l) => l.parcelaFinanceiraId),
            )})`
          : eq(parcelasCreditoPessoas.pessoaId, pessoaId),
      ),
    );
  const agora = new Date();
  const porParcela = new Map(linhas.map((l) => [l.parcelaFinanceiraId, l]));
  // Saem: a parcela que não está mais aberta e a que está aberta mas ficou registrada em outra pessoa (a conta trocou).
  const sair = existentes.filter((e) => {
    const l = porParcela.get(e.parcelaFinanceiraId);
    return !l || e.pessoaId !== pessoaId;
  });
  if (sair.length)
    await tx
      .update(parcelasCreditoPessoas)
      .set({ excluidoEm: agora, atualizadoEm: agora })
      .where(
        inArray(
          parcelasCreditoPessoas.id,
          sair.map((e) => e.id),
        ),
      );
  const ficam = new Map(
    existentes.filter((e) => !sair.includes(e)).map((e) => [e.parcelaFinanceiraId, e] as const),
  );
  let parcelasGravadas = sair.length;
  for (const l of linhas) {
    const e = ficam.get(l.parcelaFinanceiraId);
    if (!e) {
      await tx.insert(parcelasCreditoPessoas).values({ pessoaId, ...l });
      parcelasGravadas++;
      continue;
    }
    const mudou =
      e.documento !== l.documento ||
      e.numero !== l.numero ||
      e.vencimento !== l.vencimento ||
      !dec(e.valor).eq(dec(l.valor)) ||
      !dec(e.saldo).eq(dec(l.saldo)) ||
      (e.inicioJuros ?? null) !== l.inicioJuros ||
      !dec(e.jurosPagosPeriodo).eq(dec(l.jurosPagosPeriodo)) ||
      !dec(e.multaPaga).eq(dec(l.multaPaga));
    if (mudou) {
      await tx
        .update(parcelasCreditoPessoas)
        .set({ ...l, atualizadoEm: agora })
        .where(eq(parcelasCreditoPessoas.id, e.id));
      parcelasGravadas++;
    }
  }

  await recalcularRelevancia(tx, [pessoaId]);
  // F4-B24 (SYNC 14.3): o saldo que voltou para dentro do limite fecha o `LIMITE_CREDITO_EXCEDIDO` aberto da pessoa.
  await fecharAlertaLimiteCredito(tx, pessoaId, { saldoAberto: novo.saldoAberto, limite: novo.limite });
  return { saldoGravado, parcelasGravadas, ...novo };
}

/**
 * O crédito que mudou numa gravação do núcleo: refeito na hora ou, com o `creditoAdiado` de quem chama (a importação das
 * contas em aberto, F4-B11), só guardado para o recálculo do lote.
 */
export async function refazerCredito(
  tx: DbEmpresa,
  deps: Pick<DepsFinanceiro, 'creditoAdiado'>,
  pessoaIds: readonly (string | null)[],
): Promise<void> {
  if (deps.creditoAdiado) {
    for (const id of pessoaIds) if (id) deps.creditoAdiado.add(id);
    return;
  }
  await recalcularCreditoPessoas(tx, pessoaIds);
}

/** Recalcula várias pessoas em ordem de id (as travas das linhas de `pessoas` sempre na mesma ordem). */
export async function recalcularCreditoPessoas(
  tx: DbEmpresa,
  pessoaIds: readonly (string | null)[],
): Promise<void> {
  const ids = [...new Set(pessoaIds.filter((id): id is string => id !== null))].sort();
  for (const id of ids) await recalcularCreditoPessoa(tx, id);
}
