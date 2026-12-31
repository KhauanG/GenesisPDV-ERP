/**
 * A baixa pelo ERP (Fase 4, F4-B8; ERP 14.4; MD 3.9.6; README da API › decisão 315): a baixa de uma parcela, a baixa em
 * lote (**Quitar selecionadas**), a compensação com o crédito do cliente, o estorno e o recibo, sobre o núcleo do F4-B3
 * (`baixas.ts`: as travas, a conta do dinheiro, o movimento, a projeção da parcela e o crédito do cliente). Aqui ficam
 * as regras da tela:
 *
 * - **Visibilidade por loja** (F4-B5): a parcela de uma conta de loja fora das permitidas dá 403, e a conta corrente
 *   também: a da baixa tem de ser visível (a de loja permitida; a da empresa, sem loja, só para quem vê todas as lojas),
 *   senão 403; no estorno, a da baixa original também.
 * - **A conta corrente é da loja da conta** (D311, padrão até a confirmação do dono): a da mesma loja ou a da empresa; a de
 *   outra loja dá 422 `CONTA_CORRENTE_OUTRA_LOJA` (o dinheiro da Loja Centro não entra no caixa da Loja Bairro). A
 *   inativa, o `gravarMovimento` recusa (`CONTA_CORRENTE_INATIVA`).
 * - **A conta corrente sugerida**: a prevista na conta (o snapshot da forma, F4-Q5 = D298), se ativa, visível e da
 *   loja; senão a "Caixa – loja" da loja (`caixa_loja:<loja_id>`); senão nenhuma.
 * - **Lote**: todas as parcelas lidas (404/403 apontando a parcela) e travadas em ordem de id antes da primeira baixa;
 *   cada uma paga o saldo (sem juros, multa nem desconto), na ordem do pedido, numa transação só: a primeira recusa
 *   (a parcela já quitada, a cancelada, a data futura) desfaz o lote inteiro e aponta a parcela (`detalhes.parcelaId`).
 * - **Compensação**: o crédito do cliente (a parcela a pagar de origem `credito_cliente` da mesma pessoa) abate a
 *   parcela a receber, sem conta corrente; as duas parcelas travadas em ordem de id e as duas baixas ligadas
 *   (`compensacao_de_id`, migração 0037). Pede `contas_receber.baixar` e `contas_pagar.baixar`; o estorno de qualquer
 *   lado estorna as duas e pede as duas permissões de estornar.
 */
import {
  contaCorrenteValeNaLoja,
  dec,
  decTexto,
  type BaixaGravadaResposta,
  type BaixaLote,
  type BaixaParcela,
  type Compensacao,
  type CompensacaoResposta,
  type CreditoClienteAberto,
  type EstornoResposta,
  type LoteBaixadoResposta,
  type OpcoesBaixa,
  type OrigemContaFinanceira,
  type ReciboBaixa,
  type SituacaoParcelaFinanceira,
  type SugestaoBaixaParcela,
  type TipoContaFinanceira,
} from '@genesis/shared';
import { sql } from 'drizzle-orm';
import type { SessaoErp } from '../auth/auth.service.js';
import { lojaPermitida } from '../autorizacao/lojas.js';
import { ErroApi } from '../comum/erros.js';
import { lerHojeNaLoja } from '../comum/fuso.js';
import type { DbEmpresa } from '../tenancy/tenancy.js';
import {
  baixarParcela,
  estornarBaixa,
  saldoDaParcela,
  sugestaoBaixa,
  travarParcelasEmOrdem,
  type BaixaGravada,
  type NovaBaixa,
} from './baixas.js';
import { reais, regraFinanceira, type DepsFinanceiro } from './comum.js';
import { contaCorrenteVisivel, garantirLojaDaConta } from './contas-servico.js';

/** A parcela com a conta, como a rota da baixa lê (sem trava: o núcleo trava antes de gravar). */
type ParcelaDaRota = {
  id: string;
  versao: number;
  conta_id: string;
  codigo: number;
  descricao: string;
  tipo: TipoContaFinanceira;
  origem: OrigemContaFinanceira;
  loja_id: string;
  pessoa_id: string | null;
  pessoa_nome: string | null;
  numero: number;
  quantidade_parcelas: number;
  vencimento: string;
  valor_liquido: string;
  valor_pago: string;
  situacao: SituacaoParcelaFinanceira;
  forma_pagamento_id: string | null;
  conta_corrente_prevista_id: string | null;
};

async function lerParcela(db: DbEmpresa, parcelaId: string): Promise<ParcelaDaRota | undefined> {
  const { rows } = await db.execute<ParcelaDaRota>(sql`
    select p.id, p.versao::int as versao, p.conta_id, c.codigo, c.descricao, c.tipo, c.origem, c.loja_id, c.pessoa_id,
           pe.nome as pessoa_nome, p.numero, p.quantidade_parcelas, p.vencimento::text as vencimento,
           p.valor_liquido::text as valor_liquido, p.valor_pago::text as valor_pago, p.situacao,
           coalesce(p.forma_pagamento_id, c.forma_pagamento_id) as forma_pagamento_id, c.conta_corrente_prevista_id
      from parcelas_financeiras p
      join contas_financeiras c on c.id = p.conta_id
      left join pessoas pe on pe.id = c.pessoa_id
     where p.id = ${parcelaId} and p.excluido_em is null and c.excluido_em is null`);
  return rows[0];
}

/** A parcela viva do tipo da rota (404: a parcela a pagar não se baixa pela rota do receber) e de loja visível (403). */
async function lerParcelaDaRota(
  db: DbEmpresa,
  sessao: SessaoErp,
  tipo: TipoContaFinanceira,
  parcelaId: string,
): Promise<ParcelaDaRota> {
  const p = await lerParcela(db, parcelaId);
  if (!p || p.tipo !== tipo) throw ErroApi.naoEncontrado('Parcela não encontrada.');
  garantirLojaDaConta(sessao, p.loja_id);
  return p;
}

const rotuloParcela = (p: Pick<ParcelaDaRota, 'codigo' | 'numero' | 'quantidade_parcelas'>) =>
  `parcela ${p.numero}/${p.quantidade_parcelas} da conta ${p.codigo}`;

/**
 * A conta corrente escolhida na baixa: viva (422 no campo), visível (403) e da loja da conta ou da empresa (422
 * `CONTA_CORRENTE_OUTRA_LOJA`). A ativa, o `gravarMovimento` confere com a conta travada.
 */
async function conferirContaCorrente(
  tx: DbEmpresa,
  sessao: SessaoErp,
  contaCorrenteId: string,
  lojaIdDaConta: string,
): Promise<void> {
  const { rows } = await tx.execute<{ loja_id: string | null; descricao: string }>(sql`
    select loja_id, descricao from contas_correntes where id = ${contaCorrenteId} and excluido_em is null`);
  const cc = rows[0];
  if (!cc)
    throw new ErroApi('VALIDACAO', 'A conta corrente não existe.', {
      campos: { contaCorrenteId: ['Conta corrente inexistente'] },
    });
  if (!contaCorrenteVisivel(sessao, cc.loja_id))
    throw ErroApi.semPermissao('Você não tem acesso à conta corrente escolhida.');
  // O código em `detalhes.codigo` (como toda regra do financeiro) e o campo marcado no modal (`campos`).
  if (!contaCorrenteValeNaLoja({ lojaId: cc.loja_id }, lojaIdDaConta))
    throw new ErroApi(
      'REGRA_NEGOCIO',
      `A conta corrente ${cc.descricao} é de outra loja: escolha uma da loja da conta ou da empresa.`,
      {
        detalhes: { codigo: 'CONTA_CORRENTE_OUTRA_LOJA' },
        campos: { contaCorrenteId: ['A conta corrente é de outra loja'] },
      },
    );
}

/** A forma da baixa (opcional): viva e ativa, fora do consumo interno (422 no campo). */
async function conferirForma(tx: DbEmpresa, formaId: string | null | undefined): Promise<void> {
  if (!formaId) return;
  const { rows } = await tx.execute<{ ok: boolean }>(sql`
    select (f.ativa and f.tipo_forma <> 'consumo_interno') as ok
      from formas_pagamento f where f.id = ${formaId} and f.excluido_em is null`);
  if (!rows[0]?.ok)
    throw new ErroApi('VALIDACAO', 'A forma de pagamento não existe ou está inativa.', {
      campos: { formaPagamentoId: ['Forma de pagamento inexistente ou inativa'] },
    });
}

/** As contas correntes ativas visíveis e as formas ativas (fora do consumo interno) do modal Baixar. */
export async function opcoesBaixa(db: DbEmpresa, sessao: SessaoErp): Promise<OpcoesBaixa> {
  const { rows: contas } = await db.execute<{ id: string; descricao: string; loja_id: string | null }>(sql`
    select id, descricao, loja_id from contas_correntes
     where excluido_em is null and ativa
     order by descricao, id`);
  const { rows: formas } = await db.execute<{ id: string; descricao: string }>(sql`
    select id, descricao from formas_pagamento
     where excluido_em is null and ativa and tipo_forma <> 'consumo_interno'
     order by descricao, id`);
  return {
    contasCorrentes: contas
      .filter((c) => contaCorrenteVisivel(sessao, c.loja_id))
      .map((c) => ({ id: c.id, descricao: c.descricao, lojaId: c.loja_id })),
    formas,
  };
}

/** A conta corrente sugerida: a prevista (ativa, visível, da loja) ou a "Caixa – loja" da loja; senão nenhuma. */
async function contaCorrentePadrao(
  db: DbEmpresa,
  sessao: SessaoErp,
  p: ParcelaDaRota,
): Promise<string | null> {
  const { rows } = await db.execute<{ id: string; loja_id: string | null }>(sql`
    select id, loja_id from contas_correntes
     where excluido_em is null and ativa
       and (id = ${p.conta_corrente_prevista_id} or chave_sistema = ${`caixa_loja:${p.loja_id}`})
     order by (id = ${p.conta_corrente_prevista_id}) desc`);
  const boa = rows.find(
    (c) =>
      contaCorrenteVisivel(sessao, c.loja_id) && contaCorrenteValeNaLoja({ lojaId: c.loja_id }, p.loja_id),
  );
  return boa?.id ?? null;
}

/** Os créditos do cliente em aberto da pessoa (as parcelas a pagar `credito_cliente` com saldo, de loja visível). */
async function creditosDaPessoa(
  db: DbEmpresa,
  sessao: SessaoErp,
  pessoaId: string,
): Promise<CreditoClienteAberto[]> {
  const { rows } = await db.execute<{
    parcela_id: string;
    conta_id: string;
    conta_codigo: number;
    descricao: string;
    numero: number;
    quantidade_parcelas: number;
    saldo: string;
    loja_id: string;
    loja_nome: string;
    versao: number;
  }>(sql`
    select p.id as parcela_id, c.id as conta_id, c.codigo as conta_codigo, c.descricao, p.numero,
           p.quantidade_parcelas, (p.valor_liquido - p.valor_pago)::text as saldo, c.loja_id, l.nome as loja_nome,
           p.versao::int as versao
      from parcelas_financeiras p
      join contas_financeiras c on c.id = p.conta_id
      join lojas l on l.id = c.loja_id
     where c.tipo = 'pagar' and c.origem = 'credito_cliente' and c.pessoa_id = ${pessoaId}
       and c.excluido_em is null and p.excluido_em is null and p.situacao in ('em_aberto', 'parcial')
       and p.valor_liquido > p.valor_pago
     order by p.vencimento, c.codigo, p.numero`);
  return rows
    .filter((r) => lojaPermitida(sessao, r.loja_id))
    .map((r) => ({
      parcelaId: r.parcela_id,
      contaId: r.conta_id,
      contaCodigo: r.conta_codigo,
      descricao: r.descricao,
      numero: r.numero,
      quantidadeParcelas: r.quantidade_parcelas,
      saldo: decTexto(r.saldo, 2),
      lojaId: r.loja_id,
      lojaNome: r.loja_nome,
      versao: r.versao,
    }));
}

/**
 * O que o modal Baixar mostra (ERP 14.4): a parcela, o saldo, os juros e a multa sugeridos para a data (sem data, hoje
 * no fuso da loja da conta), o valor que quita e os padrões da conta corrente e da forma. No receber, os créditos do
 * cliente em aberto para a compensação, só para quem também baixa no pagar.
 */
export async function sugestaoDaBaixa(
  db: DbEmpresa,
  sessao: SessaoErp,
  tipo: TipoContaFinanceira,
  parcelaId: string,
  data: string | undefined,
): Promise<SugestaoBaixaParcela> {
  const p = await lerParcelaDaRota(db, sessao, tipo, parcelaId);
  const dataPagamento = data ?? (await lerHojeNaLoja(db, p.loja_id));
  const s = await sugestaoBaixa(db, parcelaId, dataPagamento);
  const { rows: forma } = await db.execute<{ id: string }>(sql`
    select id from formas_pagamento
     where id = ${p.forma_pagamento_id} and excluido_em is null and ativa and tipo_forma <> 'consumo_interno'`);
  const compensa = tipo === 'receber' && p.pessoa_id !== null && sessao.permissoes.has('contas_pagar.baixar');
  return {
    parcelaId: p.id,
    contaId: p.conta_id,
    contaCodigo: p.codigo,
    tipo: p.tipo,
    descricao: p.descricao,
    pessoaId: p.pessoa_id,
    pessoaNome: p.pessoa_nome,
    lojaId: p.loja_id,
    numero: p.numero,
    quantidadeParcelas: p.quantidade_parcelas,
    vencimento: p.vencimento,
    valorLiquido: decTexto(p.valor_liquido, 2),
    valorPago: decTexto(p.valor_pago, 2),
    saldo: p.situacao === 'cancelada' || p.situacao === 'renegociada' ? '0.00' : decTexto(s.saldo, 2),
    situacao: p.situacao,
    versao: p.versao,
    dataPagamento,
    juros: s.juros,
    multa: s.multa,
    diasJuros: s.diasJuros,
    valorQuitacao: s.valorQuitacao,
    contaCorrentePadraoId: await contaCorrentePadrao(db, sessao, p),
    formaPagamentoPadraoId: forma[0]?.id ?? null,
    creditos: compensa ? await creditosDaPessoa(db, sessao, p.pessoa_id!) : [],
  };
}

function resposta(p: Pick<ParcelaDaRota, 'id' | 'conta_id'>, valorPago: string, b: BaixaGravada) {
  return {
    baixaId: b.baixaId,
    parcelaId: p.id,
    contaId: p.conta_id,
    valorPago: decTexto(valorPago, 2),
    juros: b.juros,
    multa: b.multa,
    desconto: b.desconto,
    valorAbatido: b.valorAbatido,
    situacao: b.situacao,
    saldo: b.saldo,
  } satisfies BaixaGravadaResposta;
}

/** A baixa de uma parcela pela tela (`origem = manual`). */
export async function baixarDaRota(
  tx: DbEmpresa,
  deps: DepsFinanceiro,
  sessao: SessaoErp,
  tipo: TipoContaFinanceira,
  parcelaId: string,
  dados: BaixaParcela,
): Promise<BaixaGravadaResposta> {
  const p = await lerParcelaDaRota(tx, sessao, tipo, parcelaId);
  await conferirContaCorrente(tx, sessao, dados.contaCorrenteId, p.loja_id);
  await conferirForma(tx, dados.formaPagamentoId);
  const nova: NovaBaixa = {
    dataPagamento: dados.dataPagamento,
    valorPago: dados.valorPago,
    juros: dados.juros,
    multa: dados.multa,
    desconto: dados.desconto,
    contaCorrenteId: dados.contaCorrenteId,
    formaPagamentoId: dados.formaPagamentoId ?? null,
    observacao: dados.observacao ?? null,
    origem: 'manual',
    versao: dados.versao,
  };
  return resposta(p, dados.valorPago, await baixarParcela(tx, deps, parcelaId, nova));
}

/** A recusa de uma parcela do lote com a parcela apontada (a tela marca a linha). */
function apontarParcela(
  e: unknown,
  p: Pick<ParcelaDaRota, 'id' | 'codigo' | 'numero' | 'quantidade_parcelas'>,
) {
  if (!(e instanceof ErroApi)) return e;
  const rotulo = rotuloParcela(p);
  return new ErroApi(e.codigo, `${rotulo[0]!.toUpperCase()}${rotulo.slice(1)}: ${e.message}`, {
    ...e.extras,
    detalhes: { ...e.extras.detalhes, parcelaId: p.id },
  });
}

/**
 * **Quitar selecionadas** (ERP 14.4): uma baixa por parcela (`origem = lote`), cada uma pelo saldo, com a mesma data, a
 * mesma conta corrente e a mesma forma, numa transação só (a primeira recusa desfaz o lote inteiro).
 */
export async function baixarLote(
  tx: DbEmpresa,
  deps: DepsFinanceiro,
  sessao: SessaoErp,
  tipo: TipoContaFinanceira,
  dados: BaixaLote,
): Promise<LoteBaixadoResposta> {
  await conferirForma(tx, dados.formaPagamentoId);
  const parcelas: ParcelaDaRota[] = [];
  const contasConferidas = new Set<string>();
  for (const id of dados.parcelaIds) {
    const p = await lerParcela(tx, id);
    if (!p || p.tipo !== tipo)
      throw new ErroApi('NAO_ENCONTRADO', 'Uma das parcelas selecionadas não foi encontrada.', {
        detalhes: { parcelaId: id },
      });
    try {
      garantirLojaDaConta(sessao, p.loja_id);
      if (!contasConferidas.has(p.loja_id)) {
        await conferirContaCorrente(tx, sessao, dados.contaCorrenteId, p.loja_id);
        contasConferidas.add(p.loja_id);
      }
    } catch (e) {
      throw apontarParcela(e, p);
    }
    parcelas.push(p);
  }
  const travadas = await travarParcelasEmOrdem(tx, dados.parcelaIds);
  const baixas: BaixaGravadaResposta[] = [];
  let total = dec(0);
  for (const p of parcelas) {
    try {
      const travada = travadas.get(p.id)!;
      if (travada.situacao === 'cancelada' || travada.situacao === 'renegociada')
        throw regraFinanceira(
          'PARCELA_NAO_BAIXAVEL',
          `A parcela está ${travada.situacao} e não recebe baixa.`,
        );
      const saldo = await saldoDaParcela(tx, travada);
      if (!dec(saldo).gt(0))
        throw regraFinanceira('PARCELA_QUITADA', 'A parcela já está quitada: tire-a da seleção.');
      const b = await baixarParcela(tx, deps, p.id, {
        dataPagamento: dados.dataPagamento,
        valorPago: saldo,
        juros: '0.00',
        multa: '0.00',
        desconto: '0.00',
        contaCorrenteId: dados.contaCorrenteId,
        formaPagamentoId: dados.formaPagamentoId ?? null,
        observacao: dados.observacao ?? null,
        origem: 'lote',
      });
      baixas.push(resposta(p, saldo, b));
      total = total.plus(dec(saldo));
    } catch (e) {
      throw apontarParcela(e, p);
    }
  }
  return { baixas, total: decTexto(total, 2) };
}

/**
 * A **compensação** (F4-B8; F4-Q10 = D303): o crédito do cliente abate a parcela a receber da mesma pessoa, sem dinheiro.
 * Grava a baixa da parcela (`compensacao`, sem conta corrente; os juros e a multa sugeridos como na baixa) e a do
 * crédito pelo mesmo valor, apontando a primeira.
 */
export async function compensar(
  tx: DbEmpresa,
  deps: DepsFinanceiro,
  sessao: SessaoErp,
  parcelaId: string,
  dados: Compensacao,
): Promise<CompensacaoResposta> {
  const p = await lerParcelaDaRota(tx, sessao, 'receber', parcelaId);
  const credito = await lerParcela(tx, dados.creditoParcelaId);
  if (
    !credito ||
    credito.tipo !== 'pagar' ||
    credito.origem !== 'credito_cliente' ||
    p.pessoa_id === null ||
    credito.pessoa_id !== p.pessoa_id
  )
    throw new ErroApi('VALIDACAO', 'O crédito escolhido não é um crédito em aberto deste cliente.', {
      campos: { creditoParcelaId: ['Crédito do cliente inexistente ou de outra pessoa'] },
    });
  garantirLojaDaConta(sessao, credito.loja_id);
  const travadas = await travarParcelasEmOrdem(tx, [parcelaId, credito.id]);
  const creditoTravado = travadas.get(credito.id)!;
  const saldoCredito =
    creditoTravado.situacao === 'cancelada' || creditoTravado.situacao === 'renegociada'
      ? '0.00'
      : await saldoDaParcela(tx, creditoTravado);
  if (dec(dados.valor).gt(dec(saldoCredito)))
    throw regraFinanceira(
      'CREDITO_INSUFICIENTE',
      `O crédito do cliente tem ${reais(decTexto(saldoCredito, 2))} em aberto.`,
      { maximo: decTexto(saldoCredito, 2) },
    );
  const baixa = await baixarParcela(tx, deps, parcelaId, {
    dataPagamento: dados.dataPagamento,
    valorPago: dados.valor,
    juros: dados.juros,
    multa: dados.multa,
    desconto: dados.desconto,
    contaCorrenteId: null,
    origem: 'compensacao',
    observacao: dados.observacao ?? `Compensação com o crédito da conta ${credito.codigo}`,
    versao: dados.versao,
  });
  const baixaCredito = await baixarParcela(tx, deps, credito.id, {
    dataPagamento: dados.dataPagamento,
    valorPago: dados.valor,
    juros: '0.00',
    multa: '0.00',
    desconto: '0.00',
    contaCorrenteId: null,
    origem: 'compensacao',
    observacao: `Compensação na ${rotuloParcela(p)}`,
    compensacaoDeId: baixa.baixaId,
  });
  return {
    baixa: resposta(p, dados.valor, baixa),
    baixaCredito: resposta(credito, dados.valor, baixaCredito),
  };
}

/** A baixa com a parcela e a conta, para a rota do estorno e do recibo. */
type BaixaDaRota = {
  id: string;
  parcela_id: string;
  conta_id: string;
  tipo: TipoContaFinanceira;
  loja_id: string;
  conta_corrente_id: string | null;
  conta_corrente_loja_id: string | null;
  origem: string;
  estorno_de_id: string | null;
  compensacao_de_id: string | null;
};

async function lerBaixaDaRota(
  db: DbEmpresa,
  sessao: SessaoErp,
  tipo: TipoContaFinanceira,
  baixaId: string,
): Promise<BaixaDaRota> {
  const { rows } = await db.execute<BaixaDaRota>(sql`
    select b.id, b.parcela_id, p.conta_id, c.tipo, c.loja_id, b.conta_corrente_id, cc.loja_id as conta_corrente_loja_id,
           b.origem, b.estorno_de_id, b.compensacao_de_id
      from baixas_financeiras b
      join parcelas_financeiras p on p.id = b.parcela_id
      join contas_financeiras c on c.id = p.conta_id
      left join contas_correntes cc on cc.id = b.conta_corrente_id
     where b.id = ${baixaId} and p.excluido_em is null and c.excluido_em is null`);
  const b = rows[0];
  if (!b || b.tipo !== tipo) throw ErroApi.naoEncontrado('Baixa não encontrada.');
  garantirLojaDaConta(sessao, b.loja_id);
  if (b.conta_corrente_id !== null && !contaCorrenteVisivel(sessao, b.conta_corrente_loja_id))
    throw ErroApi.semPermissao('Você não tem acesso à conta corrente desta baixa.');
  return b;
}

/**
 * O estorno pela tela (`*.estornar`, motivo obrigatório): a baixa do tipo da rota, da loja e da conta corrente visíveis.
 * A da integração, o núcleo recusa (`ORIGEM_AUTOMATICA`). A compensação estorna o par: pede também a permissão de
 * estornar do outro tipo e a loja do outro lado visível.
 */
export async function estornarDaRota(
  tx: DbEmpresa,
  deps: DepsFinanceiro,
  sessao: SessaoErp,
  tipo: TipoContaFinanceira,
  baixaId: string,
  motivo: string,
): Promise<EstornoResposta> {
  const b = await lerBaixaDaRota(tx, sessao, tipo, baixaId);
  if (b.origem === 'compensacao' && b.estorno_de_id === null) {
    if (!sessao.permissoes.has('contas_receber.estornar') || !sessao.permissoes.has('contas_pagar.estornar'))
      throw ErroApi.semPermissao(
        'O estorno da compensação desfaz as duas baixas: pede estornar no pagar e no receber.',
      );
    const { rows } = await tx.execute<{ loja_id: string }>(sql`
      select c.loja_id from baixas_financeiras b
        join parcelas_financeiras p on p.id = b.parcela_id
        join contas_financeiras c on c.id = p.conta_id
       where (b.id = ${b.compensacao_de_id} or b.compensacao_de_id = ${b.id})`);
    for (const r of rows) garantirLojaDaConta(sessao, r.loja_id);
  }
  const r = await estornarBaixa(tx, deps, baixaId, motivo);
  return {
    estornoId: r.estornoId,
    parcelaId: b.parcela_id,
    situacao: r.situacao,
    saldo: r.saldo,
    baixasEstornadas: r.estornadas,
  };
}

/**
 * O recibo de uma baixa (ERP 14.4, "Imprimir recibo"): a pessoa, a conta, a parcela e a baixa, com o saldo da parcela
 * logo depois dela (as baixas e os estornos gravados até ela, pela ordem do id). A baixa de estorno não tem recibo.
 */
export async function reciboDaBaixa(
  db: DbEmpresa,
  sessao: SessaoErp,
  tipo: TipoContaFinanceira,
  baixaId: string,
): Promise<ReciboBaixa> {
  const b = await lerBaixaDaRota(db, sessao, tipo, baixaId);
  if (b.estorno_de_id !== null)
    throw regraFinanceira('BAIXA_DE_ESTORNO', 'O estorno de uma baixa não tem recibo: imprima o da baixa.');
  const { rows } = await db.execute<{
    pessoa_nome: string | null;
    pessoa_documento: string | null;
    conta_codigo: number;
    conta_descricao: string;
    numero: number;
    quantidade_parcelas: number;
    vencimento: string;
    valor_liquido: string;
    abatido_ate: string;
    data_pagamento: string;
    valor_pago: string;
    juros: string;
    multa: string;
    desconto: string;
    forma_descricao: string | null;
    conta_corrente_descricao: string | null;
    estornada: boolean;
  }>(sql`
    select pe.nome as pessoa_nome, pe.cpf_cnpj as pessoa_documento, c.codigo as conta_codigo,
           c.descricao as conta_descricao, p.numero, p.quantidade_parcelas, p.vencimento::text as vencimento,
           p.valor_liquido::text as valor_liquido,
           (select coalesce(sum(o.valor_pago - o.juros - o.multa + o.desconto), 0)::text
              from baixas_financeiras o where o.parcela_id = b.parcela_id and o.id <= b.id) as abatido_ate,
           b.data_pagamento::text as data_pagamento, b.valor_pago::text as valor_pago, b.juros::text as juros,
           b.multa::text as multa, b.desconto::text as desconto, f.descricao as forma_descricao,
           cc.descricao as conta_corrente_descricao, b.estornada
      from baixas_financeiras b
      join parcelas_financeiras p on p.id = b.parcela_id
      join contas_financeiras c on c.id = p.conta_id
      left join pessoas pe on pe.id = c.pessoa_id
      left join formas_pagamento f on f.id = b.forma_pagamento_id
      left join contas_correntes cc on cc.id = b.conta_corrente_id
     where b.id = ${baixaId}`);
  const r = rows[0]!;
  return {
    baixaId,
    tipo,
    lojaId: b.loja_id,
    pessoaNome: r.pessoa_nome,
    pessoaDocumento: r.pessoa_documento,
    contaCodigo: r.conta_codigo,
    contaDescricao: r.conta_descricao,
    parcelaNumero: r.numero,
    quantidadeParcelas: r.quantidade_parcelas,
    vencimento: r.vencimento,
    valorParcela: decTexto(r.valor_liquido, 2),
    saldoRestante: decTexto(dec(r.valor_liquido).minus(dec(r.abatido_ate)), 2),
    dataPagamento: r.data_pagamento,
    valorPago: decTexto(r.valor_pago, 2),
    juros: decTexto(r.juros, 2),
    multa: decTexto(r.multa, 2),
    desconto: decTexto(r.desconto, 2),
    formaDescricao: r.forma_descricao,
    contaCorrenteDescricao: r.conta_corrente_descricao,
    estornada: r.estornada,
  };
}
