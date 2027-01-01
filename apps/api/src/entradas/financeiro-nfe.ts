/**
 * A aba Financeiro da NF-e de fornecedor (Fase 4, F4-B14; ERP 13.4; MD 3.8.2; F4-Q7 = D300 (A); F4-Q8 = D301 (A);
 * README da API › decisão 321): as duplicatas do XML (`cobr/dup`, a cópia imutável em `notas_entrada_duplicatas`)
 * viram a conta a pagar do fornecedor, pelo mesmo `financeiro-entrada.ts` do recebimento manual (F4-B13).
 *
 * - **A grade nasce das duplicatas**: enquanto a nota aberta (pendente, pronta ou ignorada) nunca teve a aba gravada
 *   (`financeiro_parcelas` nulo), o bloco em vigor é o **sugerido**: "Gerar financeiro" marcado quando há duplicata, o
 *   plano "Compra de mercadorias", sem forma, uma parcela por duplicata (o vencimento do XML, que pode faltar, o valor e
 *   o `nDup`). Vale também para a nota importada antes do F4-B14 que ainda está aberta. Gravar a aba
 *   (`PUT /notas-entrada/:id/financeiro`) fixa o bloco; desmarcado, grava a lista vazia (`[]`), e a grade deixa de
 *   nascer das duplicatas. A nota já movimentada antes do F4-B14 não ganha nada sozinha (F4-Q7): fica sem conta, com o
 *   "Gerar financeiro" depois.
 * - **A referência da soma** (`referenciaFinanceiroNota` do shared): o líquido da fatura (`cobr/fat/vLiq`), relido do XML guardado (não há
 *   coluna), ou, sem ele, o total da nota (`vNF`). A soma diferente pede a confirmação; a conta fica com a soma das
 *   parcelas.
 * - **O documento da conta** (`documentoFinanceiroNota`): origem `nota_entrada`, `origem_item = ''` (uma conta por
 *   nota), a descrição "NF-e Nº N", o documento = o número da nota, a data e a competência da emissão no fuso da loja.
 */
import {
  dec,
  type FaturaNfeLida,
  type ReferenciaFinanceiroNota,
  type StatusNotaEntrada,
} from '@genesis/shared';
import { Logger } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { ErroApi } from '../comum/erros.js';
import type { ArmazenamentoObjetos } from '../infra/armazenamento.js';
import type { AcessoEmpresa, DbEmpresa } from '../tenancy/tenancy.js';
import {
  financeiroDaLinha,
  FINANCEIRO_VAZIO,
  normalizarFinanceiroEntrada,
  parcelasGravadas,
  type DocumentoFinanceiroEntrada,
  type FinanceiroGravado,
} from './financeiro-entrada.js';
import { lerXmlNfe } from './xml/parser.js';

const log = new Logger('FinanceiroNfe');

/** Uma duplicata gravada (a cópia do `cobr/dup`). */
export interface DuplicataGravada {
  numero: string | null;
  vencimento: string | null;
  valor: string;
}

/** A situação em que a aba Financeiro ainda se edita (e a grade pode nascer das duplicatas). */
export const notaAberta = (status: StatusNotaEntrada) =>
  status === 'pendente' || status === 'pronta' || status === 'ignorada';

export async function lerDuplicatasNota(db: DbEmpresa, notaId: string): Promise<DuplicataGravada[]> {
  const { rows } = await db.execute<{ numero: string | null; vencimento: string | null; valor: string }>(sql`
    select numero, vencimento::text as vencimento, valor::text as valor from notas_entrada_duplicatas
     where nota_entrada_id = ${notaId} and excluido_em is null order by sequencia`);
  return rows;
}

/**
 * A grade que nasce das duplicatas (o bloco sugerido): marcada quando há duplicata, com o plano padrão ("Compra de
 * mercadorias"; nulo se a empresa o excluiu), sem forma e uma parcela por duplicata de valor maior que zero; sem
 * duplicata (ou só com as zeradas), desmarcada (a condição manual do F4-B13).
 */
export async function financeiroSugeridoNota(
  db: DbEmpresa,
  duplicatas: readonly DuplicataGravada[],
): Promise<FinanceiroGravado> {
  // A duplicata de valor zero (o XML aceita `vDup` 0.00 e a cópia guarda) não vira parcela: a conta recusaria a parcela
  // zerada, e o Movimentar com a grade sugerida pararia sem dizer qual.
  const comValor = duplicatas.filter((d) => dec(d.valor).gt(0));
  if (!comValor.length) return FINANCEIRO_VAZIO;
  return normalizarFinanceiroEntrada(db, {
    gerar: true,
    planoContasId: null,
    formaPagamentoId: null,
    parcelas: comValor.map((d) => ({
      vencimento: d.vencimento,
      valor: d.valor,
      codigoBarrasPix: null,
      documento: d.numero,
    })),
  });
}

/** O bloco em vigor da nota e se ele é o sugerido (ainda não gravado). */
export interface FinanceiroDaNota {
  fin: FinanceiroGravado;
  sugerido: boolean;
}

/**
 * O bloco em vigor da nota (`r` com `status`, `gerar_financeiro` e as colunas `financeiro_*`): o gravado; sem nada
 * gravado e a nota aberta, o sugerido pelas duplicatas. A nota movimentada ou estornada sem nada gravado (a de antes do
 * F4-B14) fica com o bloco vazio.
 */
export async function financeiroDaNota(
  db: DbEmpresa,
  notaId: string,
  r: Record<string, unknown>,
  duplicatas?: readonly DuplicataGravada[],
): Promise<FinanceiroDaNota> {
  if (r.financeiro_parcelas !== null && r.financeiro_parcelas !== undefined)
    return { fin: financeiroDaLinha(r), sugerido: false };
  if (!notaAberta(r.status as StatusNotaEntrada)) return { fin: FINANCEIRO_VAZIO, sugerido: false };
  return {
    fin: await financeiroSugeridoNota(db, duplicatas ?? (await lerDuplicatasNota(db, notaId))),
    sugerido: true,
  };
}

/**
 * `depois` só completa vencimentos que faltavam em `antes` (a duplicata sem `dVenc`, F4-Q8 = D301 (A): "o estoquista
 * confere o boleto do fornecedor e completa a data na tela"): os dois marcados, o mesmo plano, a mesma forma e as mesmas
 * parcelas na mesma ordem, com o mesmo valor, código e número, e cada vencimento igual ao de antes ou informado onde
 * antes era nulo. É o que quem importa a nota grava sem `contas_pagar.criar` (o bloco igual também passa).
 */
export function soCompletaVencimentos(antes: FinanceiroGravado, depois: FinanceiroGravado): boolean {
  return (
    antes.gerar &&
    depois.gerar &&
    (antes.planoContasId ?? null) === (depois.planoContasId ?? null) &&
    (antes.formaPagamentoId ?? null) === (depois.formaPagamentoId ?? null) &&
    antes.parcelas.length === depois.parcelas.length &&
    antes.parcelas.every((p, i) => {
      const q = depois.parcelas[i]!;
      return (
        (p.vencimento === null || p.vencimento === q.vencimento) &&
        dec(p.valor).eq(dec(q.valor)) &&
        (p.codigoBarrasPix ?? null) === (q.codigoBarrasPix ?? null) &&
        (p.documento ?? null) === (q.documento ?? null)
      );
    })
  );
}

/**
 * O `financeiro_parcelas` da nota: a lista das parcelas, **vazia** (`[]`, não nula) com o bloco desmarcado (o nulo é
 * "a grade ainda nasce das duplicatas").
 */
export function jsonParcelasNota(fin: FinanceiroGravado): string {
  return JSON.stringify(fin.gerar ? parcelasGravadas(fin.parcelas) : []);
}

/**
 * A fatura (`cobr/fat`) relida do XML guardado da nota (F4-B14: sem coluna nova). `null` sem fatura. Lança se o XML não
 * pôde ser lido (o armazenamento fora do ar). É a leitura do detalhe, que trata o erro e mostra a referência pelo total
 * da nota; o Movimentar e o "Gerar financeiro" leem **antes** da transação (`lerFaturaAntesDaTrava`).
 */
export async function lerFaturaNota(
  db: DbEmpresa,
  armazenamento: ArmazenamentoObjetos,
  notaId: string,
): Promise<FaturaNfeLida | null> {
  const { rows } = await db.execute<{ chave_armazenamento: string }>(sql`
    select a.chave_armazenamento from notas_entrada n join arquivos a on a.id = n.xml_arquivo_id
     where n.id = ${notaId}`);
  if (!rows[0]) return null;
  return lerXmlNfe(await armazenamento.ler(rows[0].chave_armazenamento)).nota.fatura;
}

/** A fatura lida antes da transação: a lida (ou a nota sem XML), ou o motivo de não ter sido lida. */
export type FaturaAntesDaTrava =
  { lida: true; fatura: FaturaNfeLida | null } | { lida: false; motivo: string };

/**
 * A fatura do XML guardado lida **fora** da transação do Movimentar e do "Gerar financeiro" (README da API › decisão
 * 321): baixar o objeto do armazenamento (rede, com o tempo de inatividade e as novas tentativas do SDK) e analisar o
 * XML inteiro com a `fn_trava_versao()` presa pararia o push das vendas dos caixas e as gravações do ERP da empresa
 * (`AcessoEmpresa.transacao`: nada de E/S externa dentro dela). O XML da nota não muda (`xml_arquivo_id` fora das
 * colunas liberadas do `tg_notas_entrada_xml_imutavel`; a chave é endereçada pelo conteúdo), então a leitura de antes
 * vale dentro da transação. Só lê com a nota na situação em que a ação a usa (`status`: a pronta no Movimentar, a
 * movimentada no "Gerar financeiro"); as outras a transação devolve ou recusa sem a fatura. A falha não recusa aqui: a
 * transação decide se a conta vai nascer (`faturaOuRecusa`), e a nota sem conta a gerar movimenta sem o XML.
 */
export async function lerFaturaAntesDaTrava(
  cx: AcessoEmpresa,
  armazenamento: ArmazenamentoObjetos,
  notaId: string,
  status: StatusNotaEntrada,
): Promise<FaturaAntesDaTrava> {
  const { rows } = await cx.consulta((db) =>
    db.execute<{ status: StatusNotaEntrada; chave_armazenamento: string | null }>(sql`
      select n.status, a.chave_armazenamento
        from notas_entrada n left join arquivos a on a.id = n.xml_arquivo_id
       where n.id = ${notaId} and n.excluido_em is null`),
  );
  const r = rows[0];
  if (!r || r.status !== status) return { lida: false, motivo: 'a nota mudou de situação' };
  if (!r.chave_armazenamento) return { lida: true, fatura: null };
  try {
    return { lida: true, fatura: lerXmlNfe(await armazenamento.ler(r.chave_armazenamento)).nota.fatura };
  } catch (e) {
    log.warn(`Fatura da NF-e ${notaId} não lida do XML guardado: ${(e as Error).message}`);
    return { lida: false, motivo: (e as Error).message };
  }
}

/**
 * A fatura lida antes da transação, para a conta que vai nascer; sem ela, recusa antes de lançar qualquer coisa (503
 * `SISTEMA_OCUPADO`, `detalhes.codigo = XML_INDISPONIVEL`: a transação desfaz, e o usuário tenta de novo).
 */
export function faturaOuRecusa(f: FaturaAntesDaTrava): FaturaNfeLida | null {
  if (f.lida) return f.fatura;
  throw new ErroApi(
    'SISTEMA_OCUPADO',
    'O XML guardado da NF-e não pôde ser lido agora (o armazenamento de arquivos não respondeu): nada foi lançado. Tente de novo em alguns instantes.',
    { detalhes: { codigo: 'XML_INDISPONIVEL' }, cabecalhos: { 'Retry-After': '5' } },
  );
}

/** A nota como documento do financeiro (a conta a pagar do fornecedor, uma por nota). */
export function documentoFinanceiroNota(
  n: { id: string; numero: number; lojaId: string; fornecedorId: string; dataEmissao: string },
  referencia: ReferenciaFinanceiroNota,
): DocumentoFinanceiroEntrada {
  return {
    origem: 'nota_entrada',
    id: n.id,
    rotulo: `NF-e Nº ${n.numero}`,
    lojaId: n.lojaId,
    fornecedorId: n.fornecedorId,
    dataDocumento: n.dataEmissao,
    documento: String(n.numero),
    valorTotal: referencia.valor,
  };
}
