/**
 * Contas a pagar e a receber pelo ERP (Fase 4, F4-B7; ERP 14.2, 14.3, 14.5; MD 3.9.4, 3.9.5; README da API › decisão
 * 314): o detalhe, o lançamento, a alteração, a exclusão, o cancelamento da parcela e os anexos, sobre o núcleo do
 * F4-B3 (`lancamentos.ts`: a conta, as parcelas, a idempotência e o crédito do cliente). Aqui ficam as regras da tela:
 *
 * - **Visibilidade por loja:** a conta de uma loja fora das permitidas dá 403 no detalhe, na alteração, na exclusão, no
 *   cancelamento, na renegociação e (F4-B8) na baixa, e some da listagem. A conta é sempre de uma loja
 *   (`contas_financeiras.loja_id not null`).
 * - **O que a origem deixa mudar** (`edicaoDaOrigem` no shared): a manual, a recorrência e a renegociação mudam tudo; as
 *   outras (o recebimento, a NF-e, a integração das vendas e do caixa, a importação, o crédito do cliente) só o
 *   vencimento, o código de barras/PIX e a observação das parcelas, o plano e as observações da conta (ERP 14.2,
 *   "Origem automática"; o resto, 422 `ORIGEM_AUTOMATICA` com os campos). O valor tem a mesma trava no banco
 *   (`tg_parcelas_financeiras_edicao`).
 * - **As parcelas pela posição:** a alteração manda as parcelas na ordem (o número é a posição; o índice único
 *   `uq_parcelas_financeiras_conta_numero` vale também para a excluída). A que tem baixa válida, a cancelada, a quitada e
 *   a renegociada voltam como estão (senão 422 `PARCELA_COM_BAIXA` ou `PARCELA_NAO_EDITAVEL`); a que sai do fim é
 *   excluída (só a em aberto sem baixa); a que entra no fim reaproveita a linha excluída daquele número, ou nasce.
 * - **Duplicidade provável** (ERP 14.2): a mesma pessoa, o mesmo documento e o mesmo valor total numa conta viva do
 *   mesmo tipo dão 409 `DUPLICIDADE_PROVAVEL` (com a conta encontrada), até a tela mandar `confirmarDuplicidade`.
 * - **A forma prevista** é gravada com o snapshot dela (F4-Q5 = D298): a conta corrente, a taxa e o prazo de
 *   recebimento do cadastro da forma quando a conta nasce ou a forma muda; a de consumo interno não gera conta (10.2).
 * - **O código de barras/PIX** (ERP 14.5) é guardado como veio; o divergente do valor ou do vencimento da parcela, e o
 *   que não se lê, voltam em `avisos` (não recusam).
 * - **Crédito do cliente:** a conta a receber de forma de crédito refaz o crédito da pessoa (antes e depois, quando a
 *   pessoa ou a forma mudam) na mesma transação, com a 7300001 já presa (a rota do receber usa `travaVersao`).
 */
import {
  avisoCodigoPagamento,
  dec,
  decTexto,
  DESTINOS_ARQUIVO,
  edicaoDaOrigem,
  ORIGENS_BAIXA_INTEGRACAO,
  PARCELAS_MAXIMO_CONTA,
  totalParcelas,
  type AlteracaoConta,
  type BaixaParcelaDetalhe,
  type ContaFinanceiraDetalhe,
  type GravacaoConta,
  type OrigemBaixaFinanceira,
  type OrigemContaFinanceira,
  type ParcelaConta,
  type SituacaoParcelaExibida,
  type SituacaoParcelaFinanceira,
  type TipoContaFinanceira,
} from '@genesis/shared';
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { SessaoErp } from '../auth/auth.service.js';
import { lojaPermitida } from '../autorizacao/lojas.js';
import { conflitoVersao, garantirVersao, metadados } from '../comum/cadastro.js';
import { ErroApi } from '../comum/erros.js';
import { lerHojeNaLoja } from '../comum/fuso.js';
import { arquivos, contasFinanceiras, parcelasFinanceiras } from '../database/empresa/schema/index.js';
import type { DbEmpresa } from '../tenancy/tenancy.js';
import { LOCALIZACAO_CONTAS, regraFinanceira, usuarioDe, type DepsFinanceiro } from './comum.js';
import { HOJE_NA_LOJA_DA_CONTA, SITUACAO_EXIBIDA } from './contas-listagem.js';
import { pessoaDoCreditoDaConta, recalcularCreditoPessoas } from './credito-pessoas.js';
import { conferirPlanoConta, criarConta, excluirConta, cancelarParcela } from './lancamentos.js';

type LinhaConta = typeof contasFinanceiras.$inferSelect;
type LinhaParcela = typeof parcelasFinanceiras.$inferSelect;

/** O destino dos anexos de cada tipo (`DESTINOS_ARQUIVO`). */
export const DESTINO_ANEXO = {
  pagar: 'conta_pagar_anexo',
  receber: 'conta_receber_anexo',
} as const satisfies Record<TipoContaFinanceira, keyof typeof DESTINOS_ARQUIVO>;

/** 403 da conta de uma loja fora das permitidas (a mensagem da visibilidade por loja). */
export function garantirLojaDaConta(sessao: SessaoErp, lojaId: string): void {
  if (!lojaPermitida(sessao, lojaId)) throw ErroApi.semPermissao('Você não tem acesso à loja desta conta.');
}

/** A conta corrente sem loja é da empresa: só quem vê todas as lojas a usa (a regra das Contas correntes, F4-B5). */
export const contaCorrenteVisivel = (sessao: SessaoErp, lojaId: string | null): boolean =>
  lojaId === null ? sessao.lojas === null : lojaPermitida(sessao, lojaId);

/** A conta corrente da baixa que o usuário não vê (como no extrato: nem o id nem a descrição dela saem do detalhe). */
export const CONTA_CORRENTE_SEM_ACESSO = 'outra conta corrente';

/**
 * A conta viva do tipo da rota (404: a conta a pagar não abre pela rota do receber) e visível ao usuário (403). Com
 * `travar`, a linha fica `for update` (a alteração, a exclusão, o desfazer da renegociação).
 */
export async function lerConta(
  db: DbEmpresa,
  id: string,
  tipo: TipoContaFinanceira,
  sessao: SessaoErp,
  travar = false,
): Promise<LinhaConta> {
  const consulta = db
    .select()
    .from(contasFinanceiras)
    .where(and(eq(contasFinanceiras.id, id), isNull(contasFinanceiras.excluidoEm)));
  const [c] = travar ? await consulta.for('update') : await consulta;
  if (!c || c.tipo !== tipo) throw ErroApi.naoEncontrado('Conta não encontrada.');
  garantirLojaDaConta(sessao, c.lojaId);
  return c;
}

/** A loja viva e permitida (403 fora das permitidas; 422 no campo se não existe). Também da cobrança recorrente. */
export async function conferirLoja(tx: DbEmpresa, sessao: SessaoErp, lojaId: string): Promise<void> {
  garantirLojaDaConta(sessao, lojaId);
  const { rows } = await tx.execute<{ id: string }>(sql`
    select id from lojas where id = ${lojaId} and excluido_em is null`);
  if (!rows.length)
    throw new ErroApi('VALIDACAO', 'A loja não existe.', { campos: { lojaId: ['Loja inexistente'] } });
}

/** A pessoa viva (422 no campo). Também da cobrança recorrente. */
export async function conferirPessoa(tx: DbEmpresa, pessoaId: string): Promise<void> {
  const { rows } = await tx.execute<{ id: string }>(sql`
    select id from pessoas where id = ${pessoaId} and excluido_em is null`);
  if (!rows.length)
    throw new ErroApi('VALIDACAO', 'A pessoa não existe.', { campos: { pessoaId: ['Pessoa inexistente'] } });
}

/** O snapshot da forma prevista (F4-Q5 = D298): a conta corrente, a taxa e o prazo de recebimento do cadastro. */
export interface SnapshotForma {
  contaCorrentePrevistaId: string | null;
  taxaPct: string | null;
  diasRecebimento: number | null;
}

const SEM_FORMA: SnapshotForma = { contaCorrentePrevistaId: null, taxaPct: null, diasRecebimento: null };

/**
 * A forma prevista viva e ativa, fora do consumo interno (a avaria e a baixa de utilização não geram conta, ERP 10.2 e
 * 14.3), e o snapshot dela. Sem forma, o snapshot vazio.
 */
export async function snapshotDaForma(tx: DbEmpresa, formaId: string | null): Promise<SnapshotForma> {
  if (!formaId) return SEM_FORMA;
  const { rows } = await tx.execute<{
    ativa: boolean;
    tipo_forma: string;
    conta_corrente_id: string | null;
    taxa_pct: string;
    dias_recebimento: number;
  }>(sql`
    select f.ativa, f.tipo_forma, f.conta_corrente_id, f.taxa_pct::text as taxa_pct, f.dias_recebimento
      from formas_pagamento f
     where f.id = ${formaId} and f.excluido_em is null`);
  const f = rows[0];
  if (!f || !f.ativa)
    throw new ErroApi('VALIDACAO', 'A forma de pagamento não existe ou está inativa.', {
      campos: { formaPagamentoId: ['Forma de pagamento inexistente ou inativa'] },
    });
  if (f.tipo_forma === 'consumo_interno')
    throw new ErroApi('VALIDACAO', 'A forma de consumo interno (avaria, uso da loja) não gera conta.', {
      campos: { formaPagamentoId: ['Forma de consumo interno'] },
    });
  return {
    contaCorrentePrevistaId: f.conta_corrente_id,
    taxaPct: f.taxa_pct,
    diasRecebimento: f.dias_recebimento,
  };
}

/**
 * Duplicidade provável (ERP 14.2, "Alerta de duplicidade"): outra conta viva do mesmo tipo com a mesma pessoa, o mesmo
 * documento (sem diferença de maiúsculas e espaços nas pontas) e o mesmo valor total. Sem documento não há alerta.
 */
async function conferirDuplicidade(
  tx: DbEmpresa,
  tipo: TipoContaFinanceira,
  pessoaId: string | null,
  documento: string | null,
  valorTotal: string,
  exceto: string | null,
): Promise<void> {
  if (!pessoaId || !documento?.trim()) return;
  const { rows } = await tx.execute<{ id: string; codigo: number; descricao: string }>(sql`
    select id, codigo, descricao from contas_financeiras
     where tipo = ${tipo} and pessoa_id = ${pessoaId} and excluido_em is null
       and lower(btrim(documento)) = lower(btrim(${documento})) and valor_total = ${valorTotal}::numeric
       ${exceto ? sql`and id <> ${exceto}` : sql``}
     order by codigo limit 1`);
  const outra = rows[0];
  if (outra)
    throw new ErroApi(
      'CONFLITO',
      `Já existe a conta ${outra.codigo} (${outra.descricao}) com a mesma pessoa, o mesmo documento e o mesmo valor: ` +
        'confirme para lançar mesmo assim.',
      { detalhes: { codigo: 'DUPLICIDADE_PROVAVEL', contaId: outra.id, contaCodigo: outra.codigo } },
    );
}

/** Os avisos do código de barras/PIX das parcelas (no dia da loja da conta; ERP 14.5). */
async function avisosDasParcelas(
  db: DbEmpresa,
  lojaId: string,
  parcelas: readonly ParcelaConta[],
): Promise<string[]> {
  if (!parcelas.some((p) => p.codigoBarrasPix)) return [];
  const hoje = await lerHojeNaLoja(db, lojaId);
  return parcelas
    .map((p, i) => avisoCodigoPagamento({ ...p, numero: i + 1 }, p.codigoBarrasPix, hoje))
    .filter((a): a is string => a !== null);
}

/**
 * Liga os anexos à conta (a lista inteira): cada id é um envio vivo do destino do tipo, da loja da conta, sem conta ou
 * desta conta (422 no campo `anexoIds`); o anexo que saiu da lista é excluído (logicamente; o arquivo fica no
 * armazenamento até a limpeza). Na conta que mudou de loja, os anexos vão junto (`arquivos.loja_id`, que decide quem os
 * vê).
 */
async function vincularAnexos(
  tx: DbEmpresa,
  deps: DepsFinanceiro,
  tipo: TipoContaFinanceira,
  contaId: string,
  lojaId: string,
  anexoIds: readonly string[],
  lojaAnterior: string | null,
): Promise<void> {
  const d = DESTINOS_ARQUIVO[DESTINO_ANEXO[tipo]];
  const ids = anexoIds.map((id) => id.toLowerCase());
  if (ids.length) {
    const linhas = await tx
      .select({ id: arquivos.id, lojaId: arquivos.lojaId, registroId: arquivos.registroId })
      .from(arquivos)
      .where(
        and(
          inArray(arquivos.id, ids),
          isNull(arquivos.excluidoEm),
          eq(arquivos.categoria, d.categoria),
          eq(arquivos.entidade, d.entidade),
        ),
      )
      .for('update');
    const validos = new Map(linhas.map((a) => [a.id, a]));
    const lojaAceita = (a: { lojaId: string | null }) => a.lojaId === lojaId || a.lojaId === lojaAnterior;
    const invalido = ids.find((id) => {
      const a = validos.get(id);
      return !a || !lojaAceita(a) || (a.registroId !== null && a.registroId !== contaId);
    });
    if (invalido)
      throw new ErroApi('VALIDACAO', 'Envie o anexo de novo.', {
        campos: { anexoIds: [`${d.rotulo}: arquivo inválido, de outra loja ou de outra conta`] },
      });
  }
  const agora = new Date();
  const usuario = usuarioDe(deps);
  // Os que saíram da lista.
  await tx
    .update(arquivos)
    .set({ excluidoEm: agora, atualizadoEm: agora, atualizadoPorId: usuario })
    .where(
      and(
        eq(arquivos.registroId, contaId),
        eq(arquivos.categoria, d.categoria),
        eq(arquivos.entidade, d.entidade),
        isNull(arquivos.excluidoEm),
        ids.length
          ? sql`${arquivos.id} not in (${sql.join(
              ids.map((id) => sql`${id}`),
              sql`, `,
            )})`
          : undefined,
      ),
    );
  if (ids.length)
    await tx
      .update(arquivos)
      .set({ registroId: contaId, lojaId, atualizadoEm: agora, atualizadoPorId: usuario })
      .where(inArray(arquivos.id, ids));
}

/** O que o lançamento e a alteração devolvem além da conta: os avisos do código de barras. */
export interface ContaGravada {
  id: string;
  avisos: string[];
}

/**
 * Lança a conta pelo ERP (ERP 14.2 "Nova conta", 14.3; origem `manual`): a loja permitida, a pessoa, a forma com o
 * snapshot, a duplicidade, o plano (o `criarConta` confere analítico, ativo, do tipo e permitido na loja), as parcelas
 * (1 a 120) e os anexos.
 */
export async function lancarConta(
  tx: DbEmpresa,
  deps: DepsFinanceiro,
  sessao: SessaoErp,
  tipo: TipoContaFinanceira,
  dados: GravacaoConta,
): Promise<ContaGravada> {
  const lojaId = dados.lojaId.toLowerCase();
  const pessoaId = dados.pessoaId.toLowerCase();
  await conferirLoja(tx, sessao, lojaId);
  await conferirPessoa(tx, pessoaId);
  const formaId = dados.formaPagamentoId?.toLowerCase() ?? null;
  const snapshot = await snapshotDaForma(tx, formaId);
  if (!dados.confirmarDuplicidade)
    await conferirDuplicidade(tx, tipo, pessoaId, dados.documento, totalParcelas(dados.parcelas), null);
  const conta = await criarConta(tx, deps, {
    tipo,
    origem: 'manual',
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
  await vincularAnexos(tx, deps, tipo, conta.id, lojaId, dados.anexoIds, null);
  return { id: conta.id, avisos: await avisosDasParcelas(tx, lojaId, dados.parcelas) };
}

/** As parcelas vivas da conta, travadas em ordem de id (a mesma ordem do núcleo), e as com baixa válida. */
async function travarParcelas(tx: DbEmpresa, contaId: string) {
  const travadas = await tx
    .select()
    .from(parcelasFinanceiras)
    .where(and(eq(parcelasFinanceiras.contaId, contaId), isNull(parcelasFinanceiras.excluidoEm)))
    .orderBy(asc(parcelasFinanceiras.id))
    .for('update');
  const comBaixa = new Set<string>();
  if (travadas.length) {
    const { rows } = await tx.execute<{ parcela_id: string }>(sql`
      select distinct parcela_id from baixas_financeiras
       where parcela_id in (${sql.join(
         travadas.map((p) => sql`${p.id}`),
         sql`, `,
       )}) and estorno_de_id is null and not estornada`);
    for (const r of rows) comBaixa.add(r.parcela_id);
  }
  return { parcelas: [...travadas].sort((a, b) => a.numero - b.numero), comBaixa };
}

/** A parcela mudou em algum campo editável (o vencimento, os valores, o código de barras/PIX, a observação). */
function mudouParcela(a: LinhaParcela, p: ParcelaConta): { valores: boolean; algum: boolean } {
  const valores =
    !dec(a.valor).eq(dec(p.valor)) ||
    !dec(a.acrescimo).eq(dec(p.acrescimo)) ||
    !dec(a.desconto).eq(dec(p.desconto));
  const algum =
    valores ||
    a.vencimento !== p.vencimento ||
    (a.codigoBarrasPix ?? null) !== (p.codigoBarrasPix ?? null) ||
    (a.observacao ?? null) !== (p.observacao ?? null);
  return { valores, algum };
}

const ROTULO_SITUACAO_GRAVADA: Record<SituacaoParcelaFinanceira, string> = {
  em_aberto: 'em aberto',
  parcial: 'parcialmente paga',
  quitada: 'quitada',
  boleto_enviado: 'com boleto enviado',
  renegociada: 'renegociada',
  cancelada: 'cancelada',
};

/** A parcela que não muda mais pela mão: a com baixa válida, ou fora de Em aberto (o trigger da 0036 recusaria). */
function recusaParcelaFixa(a: LinhaParcela, comBaixa: boolean): ErroApi {
  const onde = `A parcela ${a.numero}/${a.quantidadeParcelas}`;
  return comBaixa
    ? regraFinanceira('PARCELA_COM_BAIXA', `${onde} tem baixa válida e não muda: estorne as baixas antes.`, {
        parcelaId: a.id,
      })
    : regraFinanceira(
        'PARCELA_NAO_EDITAVEL',
        `${onde} está ${ROTULO_SITUACAO_GRAVADA[a.situacao as SituacaoParcelaFinanceira] ?? a.situacao} e não muda.`,
        { parcelaId: a.id },
      );
}

/** 422 `ORIGEM_AUTOMATICA` com os campos que a origem trava (ERP 14.2, "Origem automática"). */
function recusaCamposDaOrigem(origem: OrigemContaFinanceira, campos: Record<string, string[]>): ErroApi {
  return new ErroApi(
    'REGRA_NEGOCIO',
    `A conta gerada por ${origem} só muda o vencimento, o código de barras/PIX, o plano e as observações: para mudar ` +
      'os valores, a pessoa ou a loja, desfaça o documento de origem.',
    { campos, detalhes: { codigo: 'ORIGEM_AUTOMATICA' } },
  );
}

/**
 * Altera a conta (ERP 14.2 "Gravar"; `PUT`): a versão lida (409), as travas da origem, as parcelas pela posição, a
 * duplicidade quando a pessoa, o documento ou o total mudam, o plano e a loja conferidos quando mudam, a forma com o
 * snapshot novo, os anexos e o crédito do cliente de antes e de depois. Auditoria `editar`.
 */
export async function alterarConta(
  tx: DbEmpresa,
  deps: DepsFinanceiro,
  sessao: SessaoErp,
  tipo: TipoContaFinanceira,
  id: string,
  dados: AlteracaoConta,
): Promise<ContaGravada> {
  // O crédito de antes (a 7300001 já presa pela rota do receber, antes das travas das linhas).
  const creditoAntes = tipo === 'receber' ? await pessoaDoCreditoDaConta(tx, id) : null;
  const antes = await lerConta(tx, id, tipo, sessao, true);
  const { parcelas: atuais, comBaixa } = await travarParcelas(tx, id);
  await garantirVersao(tx, antes, dados.versao);
  const edicao = edicaoDaOrigem(antes.origem as OrigemContaFinanceira);

  const lojaId = dados.lojaId.toLowerCase();
  const pessoaId = dados.pessoaId?.toLowerCase() ?? null;
  const formaId = dados.formaPagamentoId?.toLowerCase() ?? null;
  const planoId = dados.planoContasId.toLowerCase();
  const fixos: Record<string, string[]> = {};
  if (!edicao.valores) {
    const trava = 'Fixo na conta desta origem';
    if (pessoaId !== antes.pessoaId) fixos.pessoaId = [trava];
    if (lojaId !== antes.lojaId) fixos.lojaId = [trava];
    if (formaId !== (antes.formaPagamentoId ?? null)) fixos.formaPagamentoId = [trava];
    if (dados.descricao !== antes.descricao) fixos.descricao = [trava];
    if ((dados.documento ?? null) !== (antes.documento ?? null)) fixos.documento = [trava];
    if (dados.dataLancamento !== antes.dataLancamento) fixos.dataLancamento = [trava];
    if (dados.competencia !== antes.competencia) fixos.competencia = [trava];
    if (dados.parcelas.length !== atuais.length)
      fixos.parcelas = ['A quantidade de parcelas é fixa nesta origem'];
    dados.parcelas.forEach((p, i) => {
      const a = atuais[i];
      if (a && mudouParcela(a, p).valores) fixos[`parcelas.${i}.valor`] = ['O valor é fixo nesta origem'];
    });
  } else if (!pessoaId) fixos.pessoaId = ['Escolha a pessoa'];
  if (Object.keys(fixos).length) {
    if (edicao.valores) throw new ErroApi('VALIDACAO', 'Escolha a pessoa.', { campos: fixos });
    throw recusaCamposDaOrigem(antes.origem as OrigemContaFinanceira, fixos);
  }
  if (lojaId !== antes.lojaId) await conferirLoja(tx, sessao, lojaId);
  if (pessoaId && pessoaId !== antes.pessoaId) await conferirPessoa(tx, pessoaId);
  const mudaForma = formaId !== (antes.formaPagamentoId ?? null);
  const snapshot = mudaForma ? await snapshotDaForma(tx, formaId) : null;
  if (planoId !== antes.planoContasId || lojaId !== antes.lojaId)
    await conferirPlanoConta(tx, { tipo, planoContasId: planoId, lojaId }, false);

  // As parcelas pela posição: as que ficam (mudam só se em aberto e sem baixa), as que saem do fim e as que entram.
  const n = dados.parcelas.length;
  if (n < 1 || n > PARCELAS_MAXIMO_CONTA)
    throw new ErroApi('VALIDACAO', `Informe de 1 a ${PARCELAS_MAXIMO_CONTA} parcelas.`);
  for (let i = 0; i < Math.min(n, atuais.length); i++) {
    const a = atuais[i]!;
    const fixa = a.situacao !== 'em_aberto' || comBaixa.has(a.id);
    if (fixa && mudouParcela(a, dados.parcelas[i]!).algum) throw recusaParcelaFixa(a, comBaixa.has(a.id));
  }
  const saem = atuais.slice(n);
  const fixaQueSai = saem.find((a) => a.situacao !== 'em_aberto' || comBaixa.has(a.id));
  if (fixaQueSai) throw recusaParcelaFixa(fixaQueSai, comBaixa.has(fixaQueSai.id));

  const valorTotal = totalParcelas(dados.parcelas);
  if (
    !dados.confirmarDuplicidade &&
    (pessoaId !== antes.pessoaId ||
      (dados.documento ?? null) !== (antes.documento ?? null) ||
      !dec(valorTotal).eq(dec(antes.valorTotal)))
  )
    await conferirDuplicidade(tx, tipo, pessoaId, dados.documento, valorTotal, id);

  const agora = new Date();
  const usuario = usuarioDe(deps);
  for (let i = 0; i < Math.min(n, atuais.length); i++) {
    const a = atuais[i]!;
    const p = dados.parcelas[i]!;
    if (!mudouParcela(a, p).algum && a.quantidadeParcelas === n) continue;
    await tx
      .update(parcelasFinanceiras)
      .set({
        quantidadeParcelas: n,
        ...(mudouParcela(a, p).algum
          ? {
              vencimento: p.vencimento,
              valor: p.valor,
              acrescimo: p.acrescimo,
              desconto: p.desconto,
              codigoBarrasPix: p.codigoBarrasPix,
              observacao: p.observacao,
            }
          : {}),
        atualizadoEm: agora,
        atualizadoPorId: usuario,
      })
      .where(eq(parcelasFinanceiras.id, a.id));
  }
  if (saem.length)
    await tx
      .update(parcelasFinanceiras)
      .set({ excluidoEm: agora, atualizadoEm: agora, atualizadoPorId: usuario })
      .where(
        inArray(
          parcelasFinanceiras.id,
          saem.map((a) => a.id),
        ),
      );
  if (n > atuais.length) {
    // A linha excluída do mesmo número (de uma alteração anterior que tirou parcelas) volta; senão, nasce.
    const excluidas = await tx
      .select({ id: parcelasFinanceiras.id, numero: parcelasFinanceiras.numero })
      .from(parcelasFinanceiras)
      .where(
        and(
          eq(parcelasFinanceiras.contaId, id),
          sql`${parcelasFinanceiras.excluidoEm} is not null`,
          sql`${parcelasFinanceiras.numero} > ${atuais.length}`,
        ),
      )
      .orderBy(asc(parcelasFinanceiras.id))
      .for('update');
    const porNumero = new Map(excluidas.map((e) => [e.numero, e.id]));
    for (let i = atuais.length; i < n; i++) {
      const p = dados.parcelas[i]!;
      const campos = {
        quantidadeParcelas: n,
        vencimento: p.vencimento,
        valor: p.valor,
        acrescimo: p.acrescimo,
        desconto: p.desconto,
        codigoBarrasPix: p.codigoBarrasPix,
        observacao: p.observacao,
        atualizadoPorId: usuario,
      };
      const reaproveitada = porNumero.get(i + 1);
      if (reaproveitada)
        await tx
          .update(parcelasFinanceiras)
          .set({ ...campos, situacao: 'em_aberto', excluidoEm: null, atualizadoEm: agora })
          .where(eq(parcelasFinanceiras.id, reaproveitada));
      else
        await tx
          .insert(parcelasFinanceiras)
          .values({ ...campos, contaId: id, numero: i + 1, criadoPorId: usuario });
    }
  }

  const [depois] = await tx
    .update(contasFinanceiras)
    .set({
      pessoaId,
      descricao: dados.descricao,
      documento: dados.documento,
      lojaId,
      planoContasId: planoId,
      dataLancamento: dados.dataLancamento,
      competencia: dados.competencia,
      formaPagamentoId: formaId,
      ...(snapshot ?? {}),
      valorTotal,
      observacoes: dados.observacoes,
      atualizadoEm: agora,
      atualizadoPorId: usuario,
    })
    .where(and(eq(contasFinanceiras.id, id), eq(contasFinanceiras.versao, dados.versao)))
    .returning();
  if (!depois) await conflitoVersao(tx, antes);
  // A lista inteira: os que ficam vão para a loja nova junto com a conta (quem os vê é quem vê a loja da conta).
  await vincularAnexos(tx, deps, tipo, id, lojaId, dados.anexoIds, antes.lojaId);

  await deps.auditoria.registrar(tx, deps.origem, {
    acao: 'editar',
    entidade: 'contas_financeiras',
    registroId: id,
    localizacao: LOCALIZACAO_CONTAS[tipo],
    lojaId,
    descricao: `Conta ${antes.codigo} alterada: ${dados.descricao}`,
    antes: {
      ...resumoAuditoria(antes),
      parcelas: atuais.map((a) => ({
        numero: a.numero,
        vencimento: a.vencimento,
        valor: decTexto(a.valor, 2),
        acrescimo: decTexto(a.acrescimo, 2),
        desconto: decTexto(a.desconto, 2),
        situacao: a.situacao,
      })),
    },
    depois: {
      ...resumoAuditoria(depois!),
      parcelas: dados.parcelas.map((p, i) => ({
        numero: i + 1,
        vencimento: p.vencimento,
        valor: p.valor,
        acrescimo: p.acrescimo,
        desconto: p.desconto,
      })),
    },
  });

  if (tipo === 'receber') {
    const creditoDepois = await pessoaDoCreditoDaConta(tx, id);
    if (creditoAntes || creditoDepois) await recalcularCreditoPessoas(tx, [creditoAntes, creditoDepois]);
  }
  return { id, avisos: await avisosDasParcelas(tx, lojaId, dados.parcelas) };
}

function resumoAuditoria(c: LinhaConta) {
  return {
    pessoa_id: c.pessoaId,
    descricao: c.descricao,
    documento: c.documento,
    loja_id: c.lojaId,
    plano_contas_id: c.planoContasId,
    competencia: c.competencia,
    forma_pagamento_id: c.formaPagamentoId,
    valor_total: decTexto(c.valorTotal, 2),
    observacoes: c.observacoes,
  };
}

/**
 * Exclui a conta pelo ERP (ERP 14.2, "Exclusão"): só a manual e a da recorrência, sem baixa válida (o núcleo confere e
 * audita); a conta com parcela renegociada desfaz a renegociação antes (a parcela levaria o vínculo junto). A
 * renegociada é conferida pelo núcleo sobre as parcelas já travadas (`recusarRenegociada`): a renegociação trava só as
 * parcelas, e a contagem antes da trava deixaria passar a que terminou no meio da exclusão (no pagar não há a 7300001).
 */
export async function excluirContaErp(
  tx: DbEmpresa,
  deps: DepsFinanceiro,
  sessao: SessaoErp,
  tipo: TipoContaFinanceira,
  id: string,
): Promise<void> {
  await lerConta(tx, id, tipo, sessao);
  await excluirConta(tx, deps, id, { recusarRenegociada: true });
}

/**
 * Cancela uma parcela da conta (ERP 14.2, "Cancelamento"; `contas_*.excluir`): a parcela é desta conta (404), sem baixa
 * válida e nunca da origem automática (o núcleo confere, com a versão da parcela e o motivo).
 */
export async function cancelarParcelaErp(
  tx: DbEmpresa,
  deps: DepsFinanceiro,
  sessao: SessaoErp,
  tipo: TipoContaFinanceira,
  contaId: string,
  parcelaId: string,
  motivo: string,
  versao?: number,
): Promise<void> {
  await lerConta(tx, contaId, tipo, sessao);
  const [p] = await tx
    .select({ id: parcelasFinanceiras.id })
    .from(parcelasFinanceiras)
    .where(
      and(
        eq(parcelasFinanceiras.id, parcelaId),
        eq(parcelasFinanceiras.contaId, contaId),
        isNull(parcelasFinanceiras.excluidoEm),
      ),
    );
  if (!p) throw ErroApi.naoEncontrado('Parcela não encontrada.');
  await cancelarParcela(tx, deps, parcelaId, motivo, versao);
}

// ------------------------------------------------------------------------------------------------ detalhe

interface ParcelaBruta extends Record<string, unknown> {
  id: string;
  versao: number;
  numero: number;
  quantidade_parcelas: number;
  vencimento: string;
  valor: string;
  acrescimo: string;
  desconto: string;
  valor_liquido: string;
  valor_pago: string;
  situacao: SituacaoParcelaFinanceira;
  situacao_exibida: SituacaoParcelaExibida;
  data_pagamento: string | null;
  forma_pagamento_id: string | null;
  codigo_barras_pix: string | null;
  observacao: string | null;
  cancelada_em: Date | string | null;
  motivo_cancelamento: string | null;
  renegociada_em_conta_id: string | null;
  renegociada_codigo: number | null;
  renegociada_loja_id: string | null;
  com_baixa: boolean;
}

const dinheiro = (v: string | number) => decTexto(v, 2);
const instante = (v: Date | string | null) => (v === null ? null : new Date(v).toISOString());

/**
 * As baixas das parcelas da conta (F4-B8; o histórico da parcela no formulário), na ordem em que foram gravadas: as
 * válidas, as estornadas e os estornos, com a conta corrente, a forma e quem gravou. A automática (das origens da
 * integração) vem marcada: a tela não oferece o Estornar nela.
 */
async function baixasDaConta(
  db: DbEmpresa,
  contaId: string,
  sessao: SessaoErp,
): Promise<Map<string, BaixaParcelaDetalhe[]>> {
  const { rows } = await db.execute<{
    id: string;
    parcela_id: string;
    data_pagamento: string;
    valor_pago: string;
    juros: string;
    multa: string;
    desconto: string;
    conta_corrente_id: string | null;
    conta_corrente_descricao: string | null;
    conta_corrente_loja_id: string | null;
    forma_pagamento_id: string | null;
    forma_descricao: string | null;
    origem: OrigemBaixaFinanceira;
    observacao: string | null;
    estorno_de_id: string | null;
    estornada: boolean;
    estornada_em: Date | string | null;
    motivo_estorno: string | null;
    criado_em: Date | string;
    usuario_nome: string | null;
  }>(sql`
    select b.id, b.parcela_id, b.data_pagamento::text as data_pagamento, b.valor_pago::text as valor_pago,
           b.juros::text as juros, b.multa::text as multa, b.desconto::text as desconto, b.conta_corrente_id,
           cc.descricao as conta_corrente_descricao, cc.loja_id as conta_corrente_loja_id, b.forma_pagamento_id, f.descricao as forma_descricao, b.origem,
           b.observacao, b.estorno_de_id, b.estornada, b.estornada_em, b.motivo_estorno, b.criado_em,
           u.nome as usuario_nome
      from baixas_financeiras b
      join parcelas_financeiras p on p.id = b.parcela_id
      left join contas_correntes cc on cc.id = b.conta_corrente_id
      left join formas_pagamento f on f.id = b.forma_pagamento_id
      left join usuarios u on u.id = b.criado_por_id
     where p.conta_id = ${contaId}
     order by b.id`);
  const porParcela = new Map<string, BaixaParcelaDetalhe[]>();
  for (const b of rows) {
    const lista = porParcela.get(b.parcela_id) ?? [];
    const ccVisivel = b.conta_corrente_id === null || contaCorrenteVisivel(sessao, b.conta_corrente_loja_id);
    lista.push({
      id: b.id,
      dataPagamento: b.data_pagamento,
      valorPago: dinheiro(b.valor_pago),
      juros: dinheiro(b.juros),
      multa: dinheiro(b.multa),
      desconto: dinheiro(b.desconto),
      valorAbatido: dinheiro(
        dec(b.valor_pago).minus(dec(b.juros)).minus(dec(b.multa)).plus(dec(b.desconto)).toFixed(2),
      ),
      contaCorrenteId: ccVisivel ? b.conta_corrente_id : null,
      contaCorrenteDescricao: ccVisivel ? b.conta_corrente_descricao : CONTA_CORRENTE_SEM_ACESSO,
      formaPagamentoId: b.forma_pagamento_id,
      formaPagamentoDescricao: b.forma_descricao,
      origem: b.origem,
      observacao: b.observacao,
      estornoDeId: b.estorno_de_id,
      estornada: b.estornada,
      estornadaEm: instante(b.estornada_em),
      motivoEstorno: b.motivo_estorno,
      automatica: (ORIGENS_BAIXA_INTEGRACAO as readonly string[]).includes(b.origem),
      criadoEm: instante(b.criado_em)!,
      usuarioNome: b.usuario_nome,
    });
    porParcela.set(b.parcela_id, lista);
  }
  return porParcela;
}

/**
 * O detalhe da conta (o formulário da ERP 14.2): o cabeçalho, as parcelas, as renegociadas, os anexos e o que muda.
 * A conta corrente das baixas que o usuário não vê (a da empresa para quem não vê todas as lojas) sai sem o id e com a
 * descrição genérica, como no extrato.
 */
export async function detalheConta(
  db: DbEmpresa,
  id: string,
  sessao: SessaoErp,
): Promise<ContaFinanceiraDetalhe> {
  const { rows } = await db.execute<{
    pessoa_nome: string | null;
    loja_nome: string;
    plano_codigo: string;
    plano_nome: string;
    forma_descricao: string | null;
    venda_numero: string | null;
    autor_nome: string | null;
  }>(sql`
    select pe.nome as pessoa_nome, l.nome as loja_nome, pc.codigo as plano_codigo, pc.nome as plano_nome,
           f.descricao as forma_descricao, v.numero_exibicao as venda_numero, u.nome as autor_nome
      from contas_financeiras c
      join lojas l on l.id = c.loja_id
      join planos_contas pc on pc.id = c.plano_contas_id
      left join pessoas pe on pe.id = c.pessoa_id
      left join formas_pagamento f on f.id = c.forma_pagamento_id
      left join vendas v on v.id = c.venda_id
      left join usuarios u on u.id = c.atualizado_por_id
     where c.id = ${id}`);
  const [c] = await db.select().from(contasFinanceiras).where(eq(contasFinanceiras.id, id));
  const r = rows[0]!;
  const { rows: parcelas } = await db.execute<ParcelaBruta>(sql`
    select p.id, p.versao, p.numero, p.quantidade_parcelas, p.vencimento::text as vencimento, p.valor::text as valor,
           p.acrescimo::text as acrescimo, p.desconto::text as desconto, p.valor_liquido::text as valor_liquido,
           p.valor_pago::text as valor_pago, p.situacao,
           ${SITUACAO_EXIBIDA} as situacao_exibida,
           p.data_pagamento::text as data_pagamento, p.forma_pagamento_id, p.codigo_barras_pix, p.observacao,
           p.cancelada_em, p.motivo_cancelamento, p.renegociada_em_conta_id, rc.codigo as renegociada_codigo,
           rc.loja_id as renegociada_loja_id,
           exists (select 1 from baixas_financeiras b where b.parcela_id = p.id and b.estorno_de_id is null
                    and not b.estornada) as com_baixa
      from parcelas_financeiras p
      join contas_financeiras c on c.id = p.conta_id
      join lojas l on l.id = c.loja_id
      left join contas_financeiras rc on rc.id = p.renegociada_em_conta_id
      ${HOJE_NA_LOJA_DA_CONTA}
     where p.conta_id = ${id} and p.excluido_em is null
     order by p.numero`);
  const { rows: renegociadas } = await db.execute<{
    parcela_id: string;
    conta_id: string;
    conta_codigo: number;
    numero: number;
    quantidade_parcelas: number;
    vencimento: string;
    valor_liquido: string;
    valor_pago: string;
    loja_id: string;
  }>(sql`
    select p.id as parcela_id, c.id as conta_id, c.codigo as conta_codigo, c.loja_id, p.numero, p.quantidade_parcelas,
           p.vencimento::text as vencimento, p.valor_liquido::text as valor_liquido, p.valor_pago::text as valor_pago
      from parcelas_financeiras p join contas_financeiras c on c.id = p.conta_id
     where p.renegociada_em_conta_id = ${id} and p.excluido_em is null
     order by c.codigo, p.numero`);
  const baixas = await baixasDaConta(db, id, sessao);
  const destino = DESTINOS_ARQUIVO[DESTINO_ANEXO[c!.tipo as TipoContaFinanceira]];
  const anexos = await db
    .select({
      id: arquivos.id,
      nomeOriginal: arquivos.nomeOriginal,
      tipoMime: arquivos.tipoMime,
      tamanhoBytes: arquivos.tamanhoBytes,
      criadoEm: arquivos.criadoEm,
    })
    .from(arquivos)
    .where(
      and(
        eq(arquivos.registroId, id),
        eq(arquivos.categoria, destino.categoria),
        eq(arquivos.entidade, destino.entidade),
        isNull(arquivos.excluidoEm),
      ),
    )
    .orderBy(asc(arquivos.criadoEm), asc(arquivos.id));
  return {
    ...metadados(c!, r.autor_nome),
    codigo: c!.codigo,
    tipo: c!.tipo as TipoContaFinanceira,
    origem: c!.origem as OrigemContaFinanceira,
    origemId: c!.origemId,
    pessoaId: c!.pessoaId,
    pessoaNome: r.pessoa_nome,
    descricao: c!.descricao,
    documento: c!.documento,
    lojaId: c!.lojaId,
    lojaNome: r.loja_nome,
    planoContasId: c!.planoContasId,
    planoContasCodigo: r.plano_codigo,
    planoContasNome: r.plano_nome,
    dataLancamento: c!.dataLancamento,
    competencia: c!.competencia,
    formaPagamentoId: c!.formaPagamentoId,
    formaPagamentoDescricao: r.forma_descricao,
    contaCorrentePrevistaId: c!.contaCorrentePrevistaId,
    taxaPct: c!.taxaPct === null ? null : decTexto(c!.taxaPct, 4),
    diasRecebimento: c!.diasRecebimento,
    valorTotal: dinheiro(c!.valorTotal),
    vendaId: c!.vendaId,
    vendaNumeroExibicao: r.venda_numero,
    cobrancaRecorrenteId: c!.cobrancaRecorrenteId,
    observacoes: c!.observacoes,
    parcelas: parcelas.map((p) => ({
      id: p.id,
      versao: p.versao,
      numero: p.numero,
      quantidadeParcelas: p.quantidade_parcelas,
      vencimento: p.vencimento,
      valor: dinheiro(p.valor),
      acrescimo: dinheiro(p.acrescimo),
      desconto: dinheiro(p.desconto),
      valorLiquido: dinheiro(p.valor_liquido),
      valorPago: dinheiro(p.valor_pago),
      saldo:
        p.situacao === 'cancelada' || p.situacao === 'renegociada'
          ? '0.00'
          : dinheiro(dec(p.valor_liquido).minus(dec(p.valor_pago)).toFixed(2)),
      situacao: p.situacao,
      situacaoExibida: p.situacao_exibida,
      dataPagamento: p.data_pagamento,
      formaPagamentoId: p.forma_pagamento_id,
      codigoBarrasPix: p.codigo_barras_pix,
      observacao: p.observacao,
      canceladaEm: instante(p.cancelada_em),
      motivoCancelamento: p.motivo_cancelamento,
      // A conta nova de uma loja que a sessão não vê não se mostra (a renegociação junta lojas permitidas a quem a fez).
      ...(p.renegociada_loja_id !== null && !lojaPermitida(sessao, p.renegociada_loja_id)
        ? { renegociadaEmContaId: null, renegociadaEmContaCodigo: null }
        : {
            renegociadaEmContaId: p.renegociada_em_conta_id,
            renegociadaEmContaCodigo: p.renegociada_codigo,
          }),
      comBaixa: p.com_baixa,
      baixas: baixas.get(p.id) ?? [],
    })),
    // Só as parcelas antigas das lojas que a sessão vê: as de outra loja ficam fora (o total já está na conta nova).
    renegociadas: renegociadas
      .filter((p) => lojaPermitida(sessao, p.loja_id))
      .map((p) => ({
        parcelaId: p.parcela_id,
        contaId: p.conta_id,
        contaCodigo: p.conta_codigo,
        numero: p.numero,
        quantidadeParcelas: p.quantidade_parcelas,
        vencimento: p.vencimento,
        valorLiquido: dinheiro(p.valor_liquido),
        valorPago: dinheiro(p.valor_pago),
        saldo: dinheiro(dec(p.valor_liquido).minus(dec(p.valor_pago)).toFixed(2)),
      })),
    anexos: anexos.map((a) => ({ ...a, criadoEm: a.criadoEm.toISOString() })),
    edicao: edicaoDaOrigem(c!.origem as OrigemContaFinanceira),
  };
}
