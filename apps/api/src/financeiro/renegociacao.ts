/**
 * A renegociação de parcelas (Fase 4, F4-B7; ERP 14.2 "Renegociação"; README da API › decisão 314): parcelas que ainda
 * devem (Em aberto, Parcial, Boleto enviado; Atrasada é uma delas) **da mesma pessoa e do mesmo tipo** viram uma conta
 * nova de origem `renegociacao`, com as parcelas novas; as antigas ficam Renegociadas, com o vínculo
 * (`renegociada_em_conta_id`), e saem do saldo. A parcial guarda as baixas: só o saldo entra no total (Σ saldos + juros
 * − desconto), e a soma das parcelas novas tem de bater com ele. No receber, sem a forma na requisição, a conta nova
 * herda a forma de crédito das parcelas renegociadas (a dívida da caderneta continua no crédito do cliente). O desfazer
 * (enquanto a conta nova não tem baixa válida nem parcela renegociada de novo) exclui a conta nova e devolve as antigas
 * à situação pelas baixas (Em aberto ou Parcial). Na auditoria: `criar` na conta nova (do núcleo) e `editar` nas
 * antigas e na nova (o saldo, os juros e o desconto); o desfazer, `excluir` na nova e `editar` nas antigas.
 */
import {
  dec,
  decTexto,
  SITUACOES_EM_ABERTO,
  situacaoPelasBaixas,
  totalParcelas,
  totalRenegociacao,
  type Renegociacao,
  type SituacaoParcelaFinanceira,
  type TipoContaFinanceira,
} from '@genesis/shared';
import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import type { SessaoErp } from '../auth/auth.service.js';
import { lojaPermitida } from '../autorizacao/lojas.js';
import { ErroApi } from '../comum/erros.js';
import type { DbEmpresa } from '../tenancy/tenancy.js';
import { LOCALIZACAO_CONTAS, reais, regraFinanceira, usuarioDe, type DepsFinanceiro } from './comum.js';
import { FORMA_DE_CREDITO, pessoaDoCreditoDaConta, recalcularCreditoPessoas } from './credito-pessoas.js';
import { garantirLojaDaConta, lerConta, snapshotDaForma } from './contas-servico.js';
import { criarConta } from './lancamentos.js';

interface ParcelaAlvo extends Record<string, unknown> {
  id: string;
  conta_id: string;
  conta_codigo: number;
  tipo: TipoContaFinanceira;
  pessoa_id: string | null;
  loja_id: string;
  numero: number;
  quantidade_parcelas: number;
  situacao: SituacaoParcelaFinanceira;
  valor_liquido: string;
  valor_pago: string;
}

/** O resultado: a conta nova. */
export interface Renegociada {
  id: string;
  codigo: number;
  total: string;
}

/**
 * Renegocia as parcelas (a rota do receber já tem a 7300001: a conta de crédito refaz o crédito da pessoa). As
 * parcelas são travadas em ordem de id, como no núcleo; a de loja fora das permitidas é 403.
 */
export async function renegociarParcelas(
  tx: DbEmpresa,
  deps: DepsFinanceiro,
  sessao: SessaoErp,
  tipo: TipoContaFinanceira,
  dados: Renegociacao,
): Promise<Renegociada> {
  const ids = [...new Set(dados.parcelaIds.map((id) => id.toLowerCase()))].sort();
  const { rows: alvo } = await tx.execute<ParcelaAlvo>(sql`
    select p.id, p.conta_id, c.codigo as conta_codigo, c.tipo, c.pessoa_id, c.loja_id, p.numero,
           p.quantidade_parcelas, p.situacao, p.valor_liquido::text as valor_liquido, p.valor_pago::text as valor_pago
      from parcelas_financeiras p join contas_financeiras c on c.id = p.conta_id
     where p.id in (${sql.join(
       ids.map((id) => sql`${id}`),
       sql`, `,
     )}) and p.excluido_em is null and c.excluido_em is null
     order by p.id
       for update of p`);
  if (alvo.length !== ids.length) throw ErroApi.naoEncontrado('Parcela não encontrada.');
  for (const p of alvo) {
    if (p.tipo !== tipo) throw ErroApi.naoEncontrado('Parcela não encontrada.');
    garantirLojaDaConta(sessao, p.loja_id);
  }
  const pessoas = new Set(alvo.map((p) => p.pessoa_id));
  const pessoaId = alvo[0]!.pessoa_id;
  if (pessoas.size !== 1 || !pessoaId)
    throw regraFinanceira(
      'PESSOAS_DIFERENTES',
      'A renegociação junta parcelas de uma só pessoa: selecione as parcelas do mesmo cliente ou fornecedor.',
    );
  const ondeParcela = (p: ParcelaAlvo) =>
    `A parcela ${p.numero}/${p.quantidade_parcelas} da conta ${p.conta_codigo}`;
  for (const p of alvo) {
    const devendo = dec(p.valor_liquido).minus(dec(p.valor_pago)).gt(0);
    if (!SITUACOES_EM_ABERTO.includes(p.situacao) || !devendo)
      throw regraFinanceira(
        'PARCELA_NAO_RENEGOCIAVEL',
        `${ondeParcela(p)} não está em aberto: não entra na renegociação.`,
        {
          parcelaId: p.id,
        },
      );
  }
  const saldos = alvo.map((p) => decTexto(dec(p.valor_liquido).minus(dec(p.valor_pago)), 2));
  const total = totalRenegociacao(saldos, dados.juros, dados.desconto);
  if (dec(total).lte(0))
    throw new ErroApi('VALIDACAO', 'O desconto não pode zerar a renegociação.', {
      campos: { desconto: ['Maior que o saldo das parcelas'] },
    });
  const somaNovas = totalParcelas(dados.parcelas);
  if (!dec(somaNovas).eq(dec(total)))
    throw new ErroApi(
      'VALIDACAO',
      `As parcelas novas somam ${reais(somaNovas)}, e o total da renegociação é ${reais(total)}.`,
      { campos: { parcelas: [`A soma tem de ser ${reais(total)}`] } },
    );

  const lojaId = dados.lojaId.toLowerCase();
  if (!lojaPermitida(sessao, lojaId)) throw ErroApi.semPermissao('Você não tem acesso a esta loja.');
  const { rows: loja } = await tx.execute<{ id: string }>(sql`
    select id from lojas where id = ${lojaId} and excluido_em is null`);
  if (!loja.length)
    throw new ErroApi('VALIDACAO', 'A loja não existe.', { campos: { lojaId: ['Loja inexistente'] } });
  const formaId =
    dados.formaPagamentoId?.toLowerCase() ??
    (tipo === 'receber' ? await formaDeCreditoHerdada(tx, ids) : null);
  const snapshot = await snapshotDaForma(tx, formaId);
  // O crédito de antes (as contas antigas de crédito), para o recálculo no fim.
  const contasAntigas = [...new Set(alvo.map((p) => p.conta_id))];
  const creditoAntes: (string | null)[] = [];
  if (tipo === 'receber')
    for (const c of contasAntigas) creditoAntes.push(await pessoaDoCreditoDaConta(tx, c));

  const nova = await criarConta(tx, deps, {
    tipo,
    origem: 'renegociacao',
    origemId: randomUUID(),
    pessoaId,
    descricao: dados.descricao,
    documento: dados.documento,
    lojaId,
    planoContasId: dados.planoContasId.toLowerCase(),
    dataLancamento: dados.dataLancamento,
    competencia: dados.competencia,
    formaPagamentoId: formaId,
    ...snapshot,
    observacoes: dados.observacoes,
    parcelas: dados.parcelas,
  });

  const usuario = usuarioDe(deps);
  await tx.execute(sql`
    update parcelas_financeiras
       set situacao = 'renegociada', renegociada_em_conta_id = ${nova.id}, atualizado_em = now(),
           atualizado_por_id = ${usuario}
     where id in (${sql.join(
       ids.map((id) => sql`${id}`),
       sql`, `,
     )})`);
  for (const contaId of contasAntigas) {
    const daConta = alvo.filter((p) => p.conta_id === contaId);
    await deps.auditoria.registrar(tx, deps.origem, {
      acao: 'editar',
      entidade: 'contas_financeiras',
      registroId: contaId,
      localizacao: LOCALIZACAO_CONTAS[tipo],
      lojaId: daConta[0]!.loja_id,
      descricao: `Conta ${daConta[0]!.conta_codigo}: ${daConta.length} parcela(s) renegociada(s) na conta ${nova.codigo}`,
      antes: { parcelas: daConta.map((p) => ({ id: p.id, numero: p.numero, situacao: p.situacao })) },
      depois: {
        situacao: 'renegociada',
        renegociada_em_conta_id: nova.id,
        renegociada_em_conta_codigo: nova.codigo,
      },
    });
  }
  await deps.auditoria.registrar(tx, deps.origem, {
    acao: 'editar',
    entidade: 'contas_financeiras',
    registroId: nova.id,
    localizacao: LOCALIZACAO_CONTAS[tipo],
    lojaId,
    descricao:
      `Conta ${nova.codigo}: renegociação de ${alvo.length} parcela(s), saldo ${reais(totalParcelasTexto(saldos))}` +
      `${dec(dados.juros).gt(0) ? `, juros ${reais(dados.juros)}` : ''}` +
      `${dec(dados.desconto).gt(0) ? `, desconto ${reais(dados.desconto)}` : ''}, total ${reais(total)}`,
    depois: {
      parcelas_renegociadas: alvo.map((p, i) => ({ id: p.id, conta_id: p.conta_id, saldo: saldos[i] })),
      juros: dados.juros,
      desconto: dados.desconto,
      total,
    },
  });
  if (tipo === 'receber')
    await recalcularCreditoPessoas(tx, [...creditoAntes, await pessoaDoCreditoDaConta(tx, nova.id)]);
  return { id: nova.id, codigo: nova.codigo, total };
}

const totalParcelasTexto = (valores: readonly string[]) => totalParcelas(valores.map((valor) => ({ valor })));

/**
 * A forma da conta nova quando a requisição não manda nenhuma (o receber): a forma de crédito (a prazo, o crédito do
 * funcionário, o boleto) das parcelas renegociadas, a da parcela antes da da conta. Sem ela, a dívida da caderneta
 * renegociada sairia do crédito do cliente (o saldo e o limite que descem ao caixa). Parcelas de formas de crédito
 * diferentes: 422 no campo, a tela escolhe. Nenhuma de crédito: sem forma, como veio. A forma escolhida de propósito
 * (um acordo no Pix, por exemplo) vale como veio.
 */
async function formaDeCreditoHerdada(tx: DbEmpresa, parcelaIds: readonly string[]): Promise<string | null> {
  const { rows } = await tx.execute<{ id: string; descricao: string }>(sql`
    select distinct f.id, f.descricao
      from parcelas_financeiras p
      join contas_financeiras c on c.id = p.conta_id
      join formas_pagamento f on f.id = coalesce(p.forma_pagamento_id, c.forma_pagamento_id)
     where p.id in (${sql.join(
       parcelaIds.map((id) => sql`${id}`),
       sql`, `,
     )}) and ${FORMA_DE_CREDITO}
     order by f.descricao, f.id`);
  if (rows.length > 1)
    throw new ErroApi(
      'VALIDACAO',
      `As parcelas são de formas de crédito diferentes (${rows.map((f) => f.descricao).join(', ')}): escolha a ` +
        'forma da renegociação.',
      { campos: { formaPagamentoId: ['Escolha a forma da renegociação'] } },
    );
  return rows[0]?.id ?? null;
}

/** As baixas válidas de cada parcela (num comando depois das travas: vê a baixa gravada por quem as segurava). */
async function baixasValidas(tx: DbEmpresa, parcelaIds: readonly string[]): Promise<Map<string, number>> {
  if (!parcelaIds.length) return new Map();
  const { rows } = await tx.execute<{ parcela_id: string; n: number }>(sql`
    select parcela_id, count(*)::int as n from baixas_financeiras
     where parcela_id in (${sql.join(
       parcelaIds.map((id) => sql`${id}`),
       sql`, `,
     )}) and estorno_de_id is null and not estornada
     group by parcela_id`);
  return new Map(rows.map((r) => [r.parcela_id, r.n]));
}

/**
 * Desfaz a renegociação (a conta de origem `renegociacao`, sem baixa válida em nenhuma parcela e sem parcela renegociada
 * de novo): exclui a conta nova e as parcelas dela e devolve as antigas à situação pelas baixas que guardam (Em aberto,
 * ou Parcial com baixa). As baixas são lidas num comando depois das travas: no `read committed`, a subconsulta do mesmo
 * comando que esperou a trava leria a foto do início dele e não veria a baixa que quem segurava a parcela acabou de
 * gravar.
 */
export async function desfazerRenegociacao(
  tx: DbEmpresa,
  deps: DepsFinanceiro,
  sessao: SessaoErp,
  tipo: TipoContaFinanceira,
  contaId: string,
): Promise<void> {
  const creditoNova = tipo === 'receber' ? await pessoaDoCreditoDaConta(tx, contaId) : null;
  const conta = await lerConta(tx, contaId, tipo, sessao, true);
  if (conta.origem !== 'renegociacao')
    throw regraFinanceira('NAO_E_RENEGOCIACAO', 'Esta conta não é de uma renegociação.');
  const { rows: novas } = await tx.execute<{
    id: string;
    numero: number;
    quantidade_parcelas: number;
    situacao: SituacaoParcelaFinanceira;
    renegociada_codigo: number | null;
  }>(sql`
    select p.id, p.numero, p.quantidade_parcelas, p.situacao, rc.codigo as renegociada_codigo
      from parcelas_financeiras p
      left join contas_financeiras rc on rc.id = p.renegociada_em_conta_id
     where p.conta_id = ${contaId} and p.excluido_em is null
     order by p.id
       for update of p`);
  const novasComBaixa = await baixasValidas(
    tx,
    novas.map((p) => p.id),
  );
  if (novasComBaixa.size)
    throw regraFinanceira(
      'CONTA_COM_BAIXA',
      'A renegociação já tem baixa: estorne as baixas da conta nova antes de desfazer.',
    );
  // A parcela da conta nova renegociada de novo levaria o vínculo junto (a outra renegociação ficaria sem as antigas, e a
  // dívida contaria duas vezes): desfaz-se antes a mais nova, a mesma regra da exclusão.
  const renegociadaDeNovo = novas.find((p) => p.situacao === 'renegociada');
  if (renegociadaDeNovo)
    throw regraFinanceira(
      'PARCELA_RENEGOCIADA',
      `A parcela ${renegociadaDeNovo.numero}/${renegociadaDeNovo.quantidade_parcelas} foi renegociada de novo` +
        `${renegociadaDeNovo.renegociada_codigo === null ? '' : ` na conta ${renegociadaDeNovo.renegociada_codigo}`}: ` +
        'desfaça antes essa renegociação.',
      { parcelaId: renegociadaDeNovo.id },
    );
  const { rows: antigas } = await tx.execute<{
    id: string;
    conta_id: string;
    conta_codigo: number;
    loja_id: string;
    numero: number;
    valor_liquido: string;
    valor_pago: string;
  }>(sql`
    select p.id, p.conta_id, c.codigo as conta_codigo, c.loja_id, p.numero, p.valor_liquido::text as valor_liquido,
           p.valor_pago::text as valor_pago
      from parcelas_financeiras p join contas_financeiras c on c.id = p.conta_id
     where p.renegociada_em_conta_id = ${contaId} and p.excluido_em is null
     order by p.id
       for update of p`);
  const baixasAntigas = await baixasValidas(
    tx,
    antigas.map((p) => p.id),
  );
  // As antigas visíveis (a renegociação de outra loja não se desfaz por quem não a vê inteira).
  for (const p of antigas) garantirLojaDaConta(sessao, p.loja_id);
  const contasAntigas = [...new Set(antigas.map((p) => p.conta_id))];
  const usuario = usuarioDe(deps);
  for (const p of antigas) {
    const situacao = situacaoPelasBaixas(
      'em_aberto',
      p.valor_liquido,
      p.valor_pago,
      baixasAntigas.get(p.id) ?? 0,
    );
    await tx.execute(sql`
      update parcelas_financeiras
         set situacao = ${situacao}, renegociada_em_conta_id = null, atualizado_em = now(),
             atualizado_por_id = ${usuario}
       where id = ${p.id}`);
  }
  await tx.execute(sql`
    update parcelas_financeiras set excluido_em = now(), atualizado_em = now(), atualizado_por_id = ${usuario}
     where conta_id = ${contaId} and excluido_em is null`);
  await tx.execute(sql`
    update contas_financeiras set excluido_em = now(), atualizado_em = now(), atualizado_por_id = ${usuario}
     where id = ${contaId}`);
  await deps.auditoria.registrar(tx, deps.origem, {
    acao: 'excluir',
    entidade: 'contas_financeiras',
    registroId: contaId,
    localizacao: LOCALIZACAO_CONTAS[tipo],
    lojaId: conta.lojaId,
    descricao: `Conta ${conta.codigo}: renegociação desfeita (${antigas.length} parcela(s) de volta)`,
    antes: { codigo: conta.codigo, valor_total: decTexto(conta.valorTotal, 2), parcelas: novas.length },
  });
  for (const id of contasAntigas) {
    const daConta = antigas.filter((p) => p.conta_id === id);
    await deps.auditoria.registrar(tx, deps.origem, {
      acao: 'editar',
      entidade: 'contas_financeiras',
      registroId: id,
      localizacao: LOCALIZACAO_CONTAS[tipo],
      lojaId: daConta[0]!.loja_id,
      descricao: `Conta ${daConta[0]!.conta_codigo}: renegociação da conta ${conta.codigo} desfeita`,
      antes: { situacao: 'renegociada', renegociada_em_conta_id: contaId },
      depois: { parcelas: daConta.map((p) => ({ id: p.id, numero: p.numero })) },
    });
  }
  if (tipo === 'receber') {
    const pessoas = [creditoNova];
    for (const c of contasAntigas) pessoas.push(await pessoaDoCreditoDaConta(tx, c));
    await recalcularCreditoPessoas(tx, pessoas);
  }
}
