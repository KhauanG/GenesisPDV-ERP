/**
 * O "Gerar financeiro?" das entradas de mercadoria (Fase 4, F4-B13; ERP 13.3; MD 3.8.1; plano da Fase 4 › F4-B13;
 * README da API › decisão 320): a conta a pagar do recebimento manual, escrita uma vez para a NF-e de entrada (F4-B14)
 * usar igual. O documento guarda o bloco (`gerar_financeiro`, `financeiro_plano_contas_id`,
 * `financeiro_forma_pagamento_id`, `financeiro_parcelas`) desde o rascunho e aponta a conta gerada em
 * `conta_financeira_id`.
 *
 * - **Gravar o rascunho** (`conferirFinanceiroEntrada`): o plano (vazio = "Compra de mercadorias", `chave_sistema`
 *   `compra_mercadorias`) **só de despesa** (o passivo que o lançamento manual aceita fica de fora: a compra de
 *   mercadoria é despesa na DRE), analítico, ativo e permitido na loja; a forma viva, ativa e fora do consumo interno.
 *   A soma das parcelas **não** é conferida aqui: o total muda com os itens do rascunho. O bloco igual ao gravado
 *   (`normalizarFinanceiroEntrada` + `mesmoFinanceiro`) passa sem reconferir o cadastro: quem não pode mexer nele grava
 *   o rascunho mesmo com o plano ou a forma inativados depois, e o Movimentar confere de novo.
 * - **Gerar a conta** (`gerarContaEntrada`, no Movimentar e no "Gerar financeiro" do documento já movimentado,
 *   F4-Q7 = D300 (A)): de 1 a 60 parcelas e a soma igual ao total geral (422 `SOMA_PARCELAS_DIVERGENTE`), a conta a
 *   pagar do fornecedor pelo núcleo (`criarConta`, origem `recebimento`/`nota_entrada`, a chave de idempotência é o
 *   documento: repetir com o mesmo conteúdo devolve a mesma conta, com outro é 409 `FINANCEIRO_DIVERGENTE`), na mesma
 *   transação do documento.
 * - **Estornar** (`estornarContaEntrada`): a parcela com baixa válida recusa o estorno do documento (422
 *   `FINANCEIRO_COM_BAIXA`, "estorne a baixa antes"), a renegociada também (422 `PARCELA_RENEGOCIADA`, "desfaça a
 *   renegociação antes"); sem nenhuma das duas, as parcelas em aberto são canceladas com o motivo do estorno.
 * - **A conta toda cancelada à mão** (Contas a pagar › cancelar cada parcela): o documento movimentado volta a ficar
 *   "sem conta" (`contaEntradaCancelada`; o detalhe a marca `cancelada`), e o "Gerar financeiro" exclui a cancelada
 *   (`liberarContaEntrada`, pelo núcleo: solta a chave de idempotência) antes de gerar a nova.
 * - **A NF-e** (F4-B14; README da API › decisão 321): a mesma conta, com o que é só dela: a parcela pode ficar **sem
 *   vencimento** no bloco gravado (a duplicata sem `dVenc`; o Movimentar recusa com 422 `PARCELA_SEM_VENCIMENTO`), leva
 *   o número da duplicata (`documento`, na observação da parcela da conta), até 120 parcelas, e a soma confere com o
 *   líquido da fatura ou o total da nota **com confirmação** (F4-Q8 = D301 (A): diferente, 422
 *   `SOMA_PARCELAS_DIVERGENTE` com a diferença; confirmado, a conta fica com a soma das parcelas).
 */
import {
  CHAVE_PLANO_COMPRA_MERCADORIAS,
  conferirParcelasNota,
  dec,
  decTexto,
  PARCELAS_MAXIMO_ENTRADA,
  problemaParcelasEntrada,
  reaisTexto,
  type FinanceiroEntradaDetalhe,
  type ReferenciaFinanceiroNota,
} from '@genesis/shared';
import { sql } from 'drizzle-orm';
import { ErroApi } from '../comum/erros.js';
import { regraFinanceira, type DepsFinanceiro } from '../financeiro/comum.js';
import { snapshotDaForma } from '../financeiro/contas-servico.js';
import {
  cancelarConta,
  conferirPlanoConta,
  criarConta,
  excluirConta,
  type ContaCriada,
} from '../financeiro/lancamentos.js';
import type { DbEmpresa } from '../tenancy/tenancy.js';

/**
 * Uma parcela do bloco gravado. No recebimento o vencimento vem sempre (o contrato o exige) e o `documento` é nulo; na
 * NF-e (F4-B14) o vencimento pode faltar até o Movimentar (a duplicata sem `dVenc`) e o `documento` é o `nDup`.
 */
export interface ParcelaEntrada {
  vencimento: string | null;
  valor: string;
  codigoBarrasPix: string | null;
  documento: string | null;
}

/** O bloco como a tela o manda (o `FinanceiroEntrada` do recebimento; o da NF-e com o vencimento opcional). */
export interface BlocoFinanceiroEntrada {
  gerar: boolean;
  planoContasId: string | null;
  formaPagamentoId: string | null;
  parcelas: readonly {
    vencimento: string | null;
    valor: string;
    codigoBarrasPix?: string | null;
    documento?: string | null;
  }[];
}

/** O bloco gravado no documento (as colunas `gerar_financeiro` e `financeiro_*`), já conferido e normalizado. */
export interface FinanceiroGravado {
  gerar: boolean;
  planoContasId: string | null;
  formaPagamentoId: string | null;
  parcelas: ParcelaEntrada[];
}

/** O bloco desmarcado: o que se grava com "Gerar financeiro?" desligado. */
export const FINANCEIRO_VAZIO: FinanceiroGravado = {
  gerar: false,
  planoContasId: null,
  formaPagamentoId: null,
  parcelas: [],
};

/** O documento de entrada que gera a conta (o recebimento; a NF-e, F4-B14). */
export interface DocumentoFinanceiroEntrada {
  origem: 'recebimento' | 'nota_entrada';
  id: string;
  /** `Recebimento Nº 12`: a descrição da conta e as mensagens. */
  rotulo: string;
  lojaId: string;
  fornecedorId: string;
  /** A data do documento (`aaaa-mm-dd`): o lançamento e a competência da conta. */
  dataDocumento: string;
  /** O número do documento do fornecedor (a remessa; o número da NF-e). */
  documento: string | null;
  /**
   * O total geral do documento: no recebimento, a soma das parcelas tem de bater com ele; na NF-e, a referência (o
   * líquido da fatura ou o total da nota), com a confirmação da diferença (`OpcoesContaEntrada.referencia`).
   */
  valorTotal: string;
}

/** O que muda na conta da NF-e (F4-B14); sem opções, a regra do recebimento (F4-B13). */
export interface OpcoesContaEntrada {
  /** O teto de parcelas: 60 no recebimento, 120 na NF-e (o das duplicatas). */
  maximo?: number;
  /**
   * Com a referência, a soma diferente **não** recusa de vez: sem `aceitarDivergencia`, 422 `SOMA_PARCELAS_DIVERGENTE`
   * com a soma, a referência e a diferença (a tela pergunta); com ela, a conta fica com a soma das parcelas.
   */
  referencia?: ReferenciaFinanceiroNota;
  aceitarDivergencia?: boolean;
}

/** O erro do núcleo com os campos no bloco da tela (`planoContasId` → `financeiro.planoContasId`). */
async function noBloco<T>(prefixo: string, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (!(e instanceof ErroApi) || !e.extras.campos) throw e;
    const campos = Object.fromEntries(
      Object.entries(e.extras.campos).map(([chave, msgs]) => [`${prefixo}.${chave}`, msgs]),
    );
    throw new ErroApi(e.codigo, e.message, { ...e.extras, campos });
  }
}

/** O plano "Compra de mercadorias" (`chave_sistema`), o padrão do bloco; `null` se a empresa o excluiu. */
async function planoPadrao(tx: DbEmpresa): Promise<string | null> {
  const { rows } = await tx.execute<{ id: string }>(sql`
    select id from planos_contas where chave_sistema = ${CHAVE_PLANO_COMPRA_MERCADORIAS} and excluido_em is null`);
  return rows[0]?.id ?? null;
}

const textoOuNulo = (v: string | null | undefined) => (v?.trim() ? v.trim() : null);

/** As parcelas normalizadas (o valor com 2 casas, o texto vazio = nulo), na ordem da tela. */
function normalizarParcelas(parcelas: BlocoFinanceiroEntrada['parcelas']): ParcelaEntrada[] {
  return parcelas.map((p) => ({
    vencimento: p.vencimento ?? null,
    valor: decTexto(p.valor, 2),
    codigoBarrasPix: textoOuNulo(p.codigoBarrasPix),
    documento: textoOuNulo(p.documento),
  }));
}

/**
 * O bloco como será gravado, **sem** conferir o cadastro: desmarcado, vazio; marcado, os ids em minúsculas, o plano
 * vazio resolvido para o padrão ("Compra de mercadorias"; `null` se a empresa o excluiu) e as parcelas normalizadas. É o
 * que se compara com o gravado (`mesmoFinanceiro`) antes de reconferir o plano e a forma.
 */
export async function normalizarFinanceiroEntrada(
  tx: DbEmpresa,
  fin: BlocoFinanceiroEntrada,
): Promise<FinanceiroGravado> {
  if (!fin.gerar) return FINANCEIRO_VAZIO;
  return {
    gerar: true,
    planoContasId: fin.planoContasId?.toLowerCase() ?? (await planoPadrao(tx)),
    formaPagamentoId: fin.formaPagamentoId?.toLowerCase() ?? null,
    parcelas: normalizarParcelas(fin.parcelas),
  };
}

const erroPlanoDespesa = () =>
  new ErroApi('VALIDACAO', 'Escolha um plano de contas de despesa, analítico e ativo.', {
    campos: { planoContasId: ['Plano de contas de despesa, analítico e ativo'] },
  });

/**
 * O plano do bloco é de **despesa** (ERP 13.3: "despesa analítica"): o `conferirPlanoConta` do lançamento manual aceita
 * também o passivo (os valores a repassar), que tiraria a compra de mercadoria da despesa na DRE. O erro vem no campo
 * `planoContasId` (quem chama o põe no bloco).
 */
async function exigirPlanoDespesa(tx: DbEmpresa, planoContasId: string): Promise<void> {
  const { rows } = await tx.execute<{ tipo: string }>(sql`
    select tipo from planos_contas where id = ${planoContasId} and excluido_em is null`);
  if (rows[0]?.tipo !== 'despesa') throw erroPlanoDespesa();
}

/**
 * Confere o cadastro do bloco já normalizado: o plano como no lançamento manual a pagar (analítico, ativo, permitido na
 * loja) e só de despesa, e a forma pelo snapshot das contas. Os erros vêm nos campos `financeiro.*`.
 */
async function conferirCadastroFinanceiro(
  tx: DbEmpresa,
  fin: FinanceiroGravado,
  lojaId: string,
): Promise<void> {
  if (!fin.gerar) return;
  const planoContasId = fin.planoContasId;
  if (!planoContasId)
    throw new ErroApi('VALIDACAO', 'Escolha o plano de contas do financeiro.', {
      campos: { 'financeiro.planoContasId': ['Escolha o plano de contas'] },
    });
  await noBloco('financeiro', async () => {
    await conferirPlanoConta(tx, { tipo: 'pagar', planoContasId, lojaId }, false);
    await exigirPlanoDespesa(tx, planoContasId);
    await snapshotDaForma(tx, fin.formaPagamentoId);
  });
}

/**
 * Confere o bloco do rascunho e o devolve como será gravado: desmarcado, vazio; marcado, o plano (o padrão quando
 * vazio) conferido como no lançamento manual a pagar, só de despesa, e a forma conferida pelo snapshot das contas. Com
 * `gravado` (o PUT do rascunho), o bloco igual ao gravado passa sem reconferir o cadastro: o plano ou a forma
 * inativados (ou o plano tirado da loja) depois da gravação não impedem quem só manda o bloco de volta de salvar o
 * rascunho; o Movimentar confere tudo de novo (`gerarContaEntrada` e o `criarConta`). Os erros vêm nos campos
 * `financeiro.*`.
 */
export async function conferirFinanceiroEntrada(
  tx: DbEmpresa,
  fin: BlocoFinanceiroEntrada,
  lojaId: string,
  gravado?: FinanceiroGravado,
): Promise<FinanceiroGravado> {
  const normalizado = await normalizarFinanceiroEntrada(tx, fin);
  if (gravado && mesmoFinanceiro(gravado, normalizado)) return normalizado;
  await conferirCadastroFinanceiro(tx, normalizado, lojaId);
  return normalizado;
}

/**
 * Uma parcela como o documento a guarda (o jsonb do MD 3.8.1 e 3.8.2). Na NF-e, o vencimento pode ser nulo e o
 * `documento` (o `nDup`) só aparece quando há (o jsonb do recebimento continua igual).
 */
export interface ParcelaGravadaEntrada {
  numero: number;
  vencimento: string | null;
  valor: string;
  codigo_barras_pix: string | null;
  documento?: string | null;
}

/**
 * As parcelas como o documento as guarda (`financeiro_parcelas`: `{numero, vencimento, valor, codigo_barras_pix}`, e
 * `documento` na duplicata da NF-e).
 */
export function parcelasGravadas(parcelas: readonly ParcelaEntrada[]): ParcelaGravadaEntrada[] {
  return parcelas.map((p, i) => ({
    numero: i + 1,
    vencimento: p.vencimento,
    valor: p.valor,
    codigo_barras_pix: p.codigoBarrasPix ?? null,
    ...(p.documento ? { documento: p.documento } : {}),
  }));
}

/** O `financeiro_parcelas` do bloco para o SQL (nulo com o bloco desmarcado). */
export function jsonParcelas(fin: FinanceiroGravado): string | null {
  return fin.gerar ? JSON.stringify(parcelasGravadas(fin.parcelas)) : null;
}

/** O jsonb gravado de volta em parcelas (o `numero` é a posição; a lista já está em ordem). */
export function parcelasDoJson(bruto: unknown): ParcelaEntrada[] {
  const lista = (typeof bruto === 'string' ? JSON.parse(bruto) : bruto) as ParcelaGravadaEntrada[] | null;
  return [...(lista ?? [])]
    .sort((a, b) => a.numero - b.numero)
    .map((p) => ({
      vencimento: p.vencimento ?? null,
      valor: decTexto(p.valor, 2),
      codigoBarrasPix: p.codigo_barras_pix ?? null,
      documento: p.documento ?? null,
    }));
}

/** O bloco gravado lido das colunas do documento (`r.*`). */
export function financeiroDaLinha(r: Record<string, unknown>): FinanceiroGravado {
  return {
    gerar: r.gerar_financeiro as boolean,
    planoContasId: (r.financeiro_plano_contas_id as string | null) ?? null,
    formaPagamentoId: (r.financeiro_forma_pagamento_id as string | null) ?? null,
    parcelas: parcelasDoJson(r.financeiro_parcelas),
  };
}

/** Os dois blocos dizem o mesmo (o que decide se a gravação do rascunho mexeu no financeiro). */
export function mesmoFinanceiro(a: FinanceiroGravado, b: FinanceiroGravado): boolean {
  return (
    a.gerar === b.gerar &&
    (a.planoContasId ?? null) === (b.planoContasId ?? null) &&
    (a.formaPagamentoId ?? null) === (b.formaPagamentoId ?? null) &&
    a.parcelas.length === b.parcelas.length &&
    a.parcelas.every((p, i) => {
      const q = b.parcelas[i]!;
      return (
        (p.vencimento ?? null) === (q.vencimento ?? null) &&
        dec(p.valor).eq(dec(q.valor)) &&
        (p.codigoBarrasPix ?? null) === (q.codigoBarrasPix ?? null) &&
        (p.documento ?? null) === (q.documento ?? null)
      );
    })
  );
}

/**
 * As parcelas conferidas antes de virar a conta. Sem `referencia` (o recebimento): de 1 a 60 e a soma = total geral (422
 * `SOMA_PARCELAS_DIVERGENTE`). Com ela (a NF-e, F4-Q8 = D301 (A)): de 1 a 120 (nenhuma: 422 `SEM_PARCELAS`), todas
 * com vencimento (422 `PARCELA_SEM_VENCIMENTO` com as posições) e com valor maior que zero (422 `PARCELA_SEM_VALOR` com
 * as posições: sem isso, o check do banco daria o 422 genérico), e a soma contra a referência: diferente e sem
 * `aceitarDivergencia`, 422 `SOMA_PARCELAS_DIVERGENTE` com a soma, a referência e a diferença no campo
 * `confirmarDivergencia` (a tela pergunta e manda de novo confirmando). Devolve a divergência aceita, para a auditoria;
 * `null` = bateu.
 */
function conferirParcelasConta(
  doc: DocumentoFinanceiroEntrada,
  fin: FinanceiroGravado,
  opcoes: OpcoesContaEntrada,
): DivergenciaConfirmada | null {
  const maximo = opcoes.maximo ?? PARCELAS_MAXIMO_ENTRADA;
  if (fin.parcelas.length > maximo)
    throw new ErroApi('VALIDACAO', `Informe de 1 a ${maximo} parcelas.`, {
      campos: { 'financeiro.parcelas': [`De 1 a ${maximo} parcelas`] },
    });
  if (!opcoes.referencia) {
    const problema = problemaParcelasEntrada(fin.parcelas, doc.valorTotal);
    if (problema)
      throw new ErroApi('REGRA_NEGOCIO', problema, {
        campos: { 'financeiro.parcelas': [problema] },
        detalhes: { codigo: 'SOMA_PARCELAS_DIVERGENTE' },
      });
    return null;
  }
  const c = conferirParcelasNota(fin.parcelas, opcoes.referencia);
  if (c.motivo === 'sem_parcelas')
    throw new ErroApi('VALIDACAO', `Informe de 1 a ${maximo} parcelas.`, {
      campos: { 'financeiro.parcelas': [c.problema!] },
      detalhes: { codigo: 'SEM_PARCELAS' },
    });
  if (c.problema)
    throw new ErroApi('REGRA_NEGOCIO', c.problema, {
      campos: { 'financeiro.parcelas': [c.problema] },
      detalhes:
        c.motivo === 'sem_valor'
          ? { codigo: 'PARCELA_SEM_VALOR', parcelas: c.semValor }
          : { codigo: 'PARCELA_SEM_VENCIMENTO', parcelas: c.semVencimento },
    });
  if (c.divergencia && !opcoes.aceitarDivergencia)
    throw new ErroApi('REGRA_NEGOCIO', c.divergencia, {
      campos: { confirmarDivergencia: [c.divergencia] },
      detalhes: {
        codigo: 'SOMA_PARCELAS_DIVERGENTE',
        soma: c.soma,
        referencia: opcoes.referencia.valor,
        origem_referencia: opcoes.referencia.origem,
        diferenca: c.diferenca,
      },
    });
  return c.divergencia ? { soma: c.soma, referencia: opcoes.referencia, diferenca: c.diferenca } : null;
}

/** A soma das parcelas diferente da referência, confirmada por quem lançou (F4-Q8 = D301 (A)). */
export interface DivergenciaConfirmada {
  soma: string;
  referencia: ReferenciaFinanceiroNota;
  /** A referência menos a soma. */
  diferenca: string;
}

/** O texto da auditoria: "soma das parcelas R$ 90,00 diferente do total da nota (R$ 100,00), confirmada". */
export function textoDivergenciaConfirmada(d: DivergenciaConfirmada): string {
  return `soma das parcelas ${reaisTexto(d.soma)} diferente d${d.referencia.rotulo} (${reaisTexto(d.referencia.valor)}), confirmada`;
}

/** A conta gerada e a divergência confirmada (`null` quando a soma bateu ou não foi conferida contra referência). */
export interface ContaEntradaGerada extends ContaCriada {
  divergencia: DivergenciaConfirmada | null;
}

/**
 * Gera a conta a pagar do documento (o Movimentar com o bloco marcado e o "Gerar financeiro" depois): as parcelas
 * conferidas (`conferirParcelasConta`: a regra do recebimento, ou a da NF-e com `opcoes.referencia`), o plano e a forma
 * conferidos de novo (podem ter mudado depois do rascunho; o `criarConta` confere o plano), o snapshot da forma e a
 * conta do fornecedor pelo núcleo, idempotente pelo documento. O número da duplicata vai para a observação da parcela.
 */
export async function gerarContaEntrada(
  tx: DbEmpresa,
  deps: DepsFinanceiro,
  doc: DocumentoFinanceiroEntrada,
  fin: FinanceiroGravado,
  opcoes: OpcoesContaEntrada = {},
): Promise<ContaEntradaGerada> {
  if (!fin.planoContasId)
    throw new ErroApi('VALIDACAO', 'Escolha o plano de contas do financeiro.', {
      campos: { 'financeiro.planoContasId': ['Escolha o plano de contas'] },
    });
  const divergencia = conferirParcelasConta(doc, fin, opcoes);
  const planoContasId = fin.planoContasId;
  return noBloco('financeiro', async () => {
    // O `criarConta` confere o plano como no lançamento manual (que aceita o passivo); o bloco é só de despesa.
    await exigirPlanoDespesa(tx, planoContasId);
    const snapshot = await snapshotDaForma(tx, fin.formaPagamentoId);
    const conta = await criarConta(tx, deps, {
      tipo: 'pagar',
      origem: doc.origem,
      origemId: doc.id,
      pessoaId: doc.fornecedorId,
      descricao: doc.rotulo,
      documento: doc.documento,
      lojaId: doc.lojaId,
      planoContasId,
      dataLancamento: doc.dataDocumento,
      competencia: `${doc.dataDocumento.slice(0, 7)}-01`,
      formaPagamentoId: fin.formaPagamentoId,
      ...snapshot,
      parcelas: fin.parcelas.map((p) => ({
        // Conferido acima: nenhuma parcela sem vencimento chega aqui.
        vencimento: p.vencimento!,
        valor: p.valor,
        codigoBarrasPix: p.codigoBarrasPix,
        ...(p.documento ? { observacao: `Duplicata ${p.documento}`.slice(0, 255) } : {}),
      })),
    });
    return { ...conta, divergencia };
  });
}

/**
 * Desfaz a conta do documento no estorno (ERP 13.3, "Estorno"): trava a conta e as parcelas (a ordem do núcleo: a
 * conta, depois as parcelas por id), recusa com parcela paga (baixa válida, inclusive a parcial) ou renegociada e
 * cancela as que estão em aberto com o motivo (`cancelarConta`, com a auditoria `cancelar` na conta). A conta que já
 * não existe (ou já toda cancelada) não tem o que desfazer. Devolve as parcelas canceladas.
 */
export async function estornarContaEntrada(
  tx: DbEmpresa,
  deps: DepsFinanceiro,
  contaId: string,
  /** O documento com o artigo, para as mensagens: "do recebimento Nº 12", "da NF-e Nº 345". */
  doDocumento: string,
  motivo: string,
): Promise<number> {
  const { rows: conta } = await tx.execute<{ codigo: number }>(sql`
    select codigo from contas_financeiras where id = ${contaId} and excluido_em is null for update`);
  if (!conta[0]) return 0;
  const codigo = conta[0].codigo;
  const { rows: parcelas } = await tx.execute<{ id: string; situacao: string; paga: boolean }>(sql`
    select p.id, p.situacao,
           exists (select 1 from baixas_financeiras b
                    where b.parcela_id = p.id and b.estorno_de_id is null and not b.estornada) as paga
      from parcelas_financeiras p
     where p.conta_id = ${contaId} and p.excluido_em is null
     order by p.id
       for update of p`);
  // A renegociada antes: a parcial renegociada guarda as baixas, e o caminho é desfazer a renegociação.
  if (parcelas.some((p) => p.situacao === 'renegociada'))
    throw regraFinanceira(
      'PARCELA_RENEGOCIADA',
      `A conta a pagar ${codigo} ${doDocumento} tem parcela renegociada: desfaça a renegociação antes de estornar o documento.`,
      { conta_id: contaId, conta_codigo: codigo },
    );
  if (parcelas.some((p) => p.paga))
    throw regraFinanceira(
      'FINANCEIRO_COM_BAIXA',
      `A conta a pagar ${codigo} ${doDocumento} tem parcela paga: estorne a baixa antes de estornar o documento.`,
      { conta_id: contaId, conta_codigo: codigo },
    );
  const texto = `Estorno ${doDocumento}: ${motivo}`.slice(0, 255);
  return (await cancelarConta(tx, deps, contaId, texto)).length;
}

/**
 * A conta do documento ficou **toda cancelada** (cada parcela cancelada à mão em Contas a pagar, ou a conta que já não
 * existe): nenhuma parcela viva fora da Cancelada. Trava a conta e as parcelas na ordem do núcleo (a conta, depois as
 * parcelas por id). É o "sem conta" do "Gerar financeiro" do documento movimentado: a conta cancelada não impede gerar
 * a certa.
 */
export async function contaEntradaCancelada(tx: DbEmpresa, contaId: string): Promise<boolean> {
  const { rows: conta } = await tx.execute<{ id: string }>(sql`
    select id from contas_financeiras where id = ${contaId} and excluido_em is null for update`);
  if (!conta[0]) return true;
  const { rows } = await tx.execute<{ situacao: string }>(sql`
    select situacao from parcelas_financeiras
     where conta_id = ${contaId} and excluido_em is null
     order by id
       for update`);
  return rows.every((p) => p.situacao === 'cancelada');
}

/**
 * Exclui logicamente a conta toda cancelada do documento antes de gerar a nova (`excluirConta` do núcleo, pelo
 * documento: a auditoria `excluir` na conta): solta a chave de idempotência (origem, documento), que acharia a
 * cancelada. A conta que já não existe não tem o que excluir.
 */
export async function liberarContaEntrada(
  tx: DbEmpresa,
  deps: DepsFinanceiro,
  contaId: string,
): Promise<void> {
  const { rows } = await tx.execute<{ id: string }>(sql`
    select id from contas_financeiras where id = ${contaId} and excluido_em is null`);
  if (rows[0]) await excluirConta(tx, deps, contaId, { peloDocumento: true });
}

/**
 * O bloco no detalhe do documento: as colunas, os nomes do plano e da forma e a conta gerada (`{id, codigo,
 * cancelada}`; `cancelada` = nenhuma parcela fora da Cancelada, pelo estorno do documento ou à mão). As parcelas são as
 * **lançadas pelo documento** (o bloco gravado); a situação e o vencimento atuais ficam na conta.
 */
export async function detalheFinanceiroEntrada(
  db: DbEmpresa,
  r: Record<string, unknown>,
  /** O bloco a mostrar no lugar do gravado (a grade da NF-e que ainda nasce das duplicatas, F4-B14). */
  bloco?: FinanceiroGravado,
): Promise<FinanceiroEntradaDetalhe> {
  const fin = bloco ?? financeiroDaLinha(r);
  const contaId = (r.conta_financeira_id as string | null) ?? null;
  const { rows } = await db.execute<{
    plano: string | null;
    forma: string | null;
    conta_id: string | null;
    conta_codigo: number | null;
    conta_cancelada: boolean | null;
  }>(sql`
    select (select pc.codigo || ' – ' || pc.nome from planos_contas pc where pc.id = ${fin.planoContasId}::uuid) as plano,
           (select f.descricao from formas_pagamento f where f.id = ${fin.formaPagamentoId}::uuid) as forma,
           c.id as conta_id, c.codigo as conta_codigo,
           not exists (select 1 from parcelas_financeiras p
                        where p.conta_id = c.id and p.excluido_em is null and p.situacao <> 'cancelada') as conta_cancelada
      from (select 1) x
      left join contas_financeiras c on c.id = ${contaId}::uuid and c.excluido_em is null`);
  const l = rows[0]!;
  return {
    gerar: fin.gerar,
    planoContasId: fin.planoContasId,
    planoContasNome: l.plano ?? null,
    formaPagamentoId: fin.formaPagamentoId,
    formaPagamentoNome: l.forma ?? null,
    parcelas: fin.parcelas.map((p, i) => ({
      numero: i + 1,
      vencimento: p.vencimento,
      valor: p.valor,
      codigoBarrasPix: p.codigoBarrasPix ?? null,
      // O número da duplicata só na NF-e (o recebimento não o tem).
      ...(p.documento ? { documento: p.documento } : {}),
    })),
    conta: l.conta_id
      ? { id: l.conta_id, codigo: Number(l.conta_codigo), cancelada: l.conta_cancelada === true }
      : null,
  };
}
