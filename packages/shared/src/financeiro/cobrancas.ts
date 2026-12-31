/**
 * Cobranças mensais (receber: "Criar cobranças mensais") e "Repetir mensalmente" (pagar) (Fase 4, F4-B10; ERP 14.2,
 * 14.3.1; MD 3.9.7; README da API › decisão 317): os contratos das rotas `/contas-*\/cobrancas-recorrentes` e as regras
 * puras que a API, a tarefa diária e o modal do ERP dividem. Cada mês da recorrência é **uma conta** de uma parcela
 * (origem `recorrencia`), com a chave de idempotência pela competência (`origem_item = 'aaaa-mm-01'`).
 *
 * - **Os meses:** a primeira competência é o `primeiro_mes`; o vencimento é o `dia_vencimento` do mês, e o dia que o mês
 *   não tem cai no último dia dele (31 → 28/02, a regra do `somarMesesVenda`). "Após N meses" gera N meses; "em data"
 *   gera os meses cujo vencimento não passa da data de término; os dois, todos de uma vez, até 120
 *   (`MESES_MAXIMO_COBRANCA`, o teto das parcelas de uma conta lançada à mão).
 * - **Indeterminado:** mantém **3 meses à frente** (`MESES_A_FRENTE_COBRANCA`): existem sempre as contas até a
 *   competência do mês de hoje (no fuso da loja) mais 3. Criada em dezembro com o primeiro mês em janeiro, gera janeiro,
 *   fevereiro e março; no dia 1º de janeiro, a tarefa diária gera abril. O que falta gerar é contado a partir da
 *   `ultima_competencia_gerada` (nunca do primeiro mês de novo).
 * - **A descrição** aceita `{{mes}}` (o mês com 2 dígitos) e `{{ano}}` (4 dígitos): "Mensalidade {{mes}}/{{ano}}" →
 *   "Mensalidade 01/2027".
 *
 * Dinheiro sempre em texto decimal (ADR-05); as datas são o dia `aaaa-mm-dd` e a competência o dia 1 `aaaa-mm-01`.
 */
import { z } from 'zod';
import { dataOpcionalValida, textoObrigatorio, uuidOpcional, type MetadadosRegistro } from '../campos.js';
import { somarMesesVenda } from '../vendas.js';
import {
  competenciaCampo,
  dinheiroPositivo,
  PARCELAS_MAXIMO_CONTA,
  type SituacaoParcelaExibida,
  type SituacaoParcelaFinanceira,
  type TipoContaFinanceira,
} from './contratos.js';

/** O término da recorrência (`ck_cobrancas_recorrentes_termino`; o esquema Drizzle da API lê a lista daqui). */
export const TERMINOS_COBRANCA_RECORRENTE = ['apos_n_meses', 'em_data', 'indeterminado'] as const;
export type TerminoCobrancaRecorrente = (typeof TERMINOS_COBRANCA_RECORRENTE)[number];

export const ROTULOS_TERMINO_COBRANCA: Record<TerminoCobrancaRecorrente, string> = {
  apos_n_meses: 'Após N meses',
  em_data: 'Em data',
  indeterminado: 'Indeterminado',
};

/** `ativa` gera (o indeterminado, pela tarefa diária); `encerrada` não gera mais nada e não muda. */
export const STATUS_COBRANCA_RECORRENTE = ['ativa', 'encerrada'] as const;
export type StatusCobrancaRecorrente = (typeof STATUS_COBRANCA_RECORRENTE)[number];

/** O indeterminado mantém as contas até o mês de hoje + 3 (ERP 14.3.1, "mantém sempre 3 meses à frente"). */
export const MESES_A_FRENTE_COBRANCA = 3;
/** Meses gerados de uma vez (o término definido, ou o indeterminado que começa no passado): o teto de uma conta. */
export const MESES_MAXIMO_COBRANCA = PARCELAS_MAXIMO_CONTA;
/** O padrão do modal (ERP 14.3.1: "após 12"). */
export const TERMINO_MESES_PADRAO = 12;

/** A competência (`aaaa-mm-01`) de um dia. */
export const competenciaDoDia = (dia: string): string => `${dia.slice(0, 7)}-01`;

/** A competência `n` meses depois (ou antes, com `n` negativo). */
export const somarMesesCompetencia = (competencia: string, n: number): string =>
  somarMesesVenda(competenciaDoDia(competencia), n);

/** O vencimento do mês: o dia da recorrência, ou o último dia do mês que não o tem (31 → 28/02 ou 29/02). */
export function vencimentoNaCompetencia(competencia: string, dia: number): string {
  const [ano, mes] = competencia.split('-').map(Number) as [number, number];
  const ultimo = new Date(Date.UTC(ano, mes, 0)).getUTCDate();
  return `${competencia.slice(0, 7)}-${String(Math.min(dia, ultimo)).padStart(2, '0')}`;
}

/** A descrição do mês: `{{mes}}` vira o mês com 2 dígitos e `{{ano}}` o ano (os espaços dentro das chaves contam). */
export function descricaoDaCompetencia(modelo: string, competencia: string): string {
  return modelo
    .replace(/\{\{\s*mes\s*\}\}/gi, competencia.slice(5, 7))
    .replace(/\{\{\s*ano\s*\}\}/gi, competencia.slice(0, 4));
}

/** O mês por extenso curto para as telas e as mensagens (`01/2027`). */
export const rotuloCompetencia = (competencia: string): string =>
  `${competencia.slice(5, 7)}/${competencia.slice(0, 4)}`;

/** O que decide os meses de uma recorrência. */
export interface PrazoCobranca {
  primeiroMes: string;
  diaVencimento: number;
  terminoTipo: TerminoCobrancaRecorrente;
  terminoMeses?: number | null;
  terminoData?: string | null;
}

/** O horizonte do indeterminado: a competência do mês de `hoje` (no fuso da loja) + 3. */
export const horizonteCobranca = (hoje: string): string =>
  somarMesesCompetencia(competenciaDoDia(hoje), MESES_A_FRENTE_COBRANCA);

/**
 * O último mês que a recorrência cobre: N − 1 meses depois do primeiro; o último mês com o vencimento até a data de
 * término; no indeterminado, o horizonte. `null` quando não cobre mês nenhum (a data de término antes do primeiro
 * vencimento, ou o indeterminado sem horizonte).
 */
export function ultimaCompetenciaDaCobranca(c: PrazoCobranca, horizonte: string | null): string | null {
  const primeiro = competenciaDoDia(c.primeiroMes);
  let fim: string | null;
  switch (c.terminoTipo) {
    case 'apos_n_meses':
      fim = c.terminoMeses && c.terminoMeses > 0 ? somarMesesCompetencia(primeiro, c.terminoMeses - 1) : null;
      break;
    case 'em_data': {
      if (!c.terminoData) return null;
      const mes = competenciaDoDia(c.terminoData);
      fim =
        vencimentoNaCompetencia(mes, c.diaVencimento) <= c.terminoData ? mes : somarMesesCompetencia(mes, -1);
      break;
    }
    case 'indeterminado':
      fim = horizonte;
      break;
  }
  return fim !== null && fim >= primeiro ? fim : null;
}

/**
 * Os meses que ainda faltam gerar, em ordem: do mês depois da `ultimaGerada` (ou do primeiro, sem nenhuma) até o
 * último que a recorrência cobre (o horizonte no indeterminado), no máximo `limite`.
 */
export function competenciasAGerar(
  c: PrazoCobranca,
  ultimaGerada: string | null,
  horizonte: string | null,
  limite: number = MESES_MAXIMO_COBRANCA,
): string[] {
  const fim = ultimaCompetenciaDaCobranca(c, horizonte);
  if (!fim) return [];
  const primeiro = competenciaDoDia(c.primeiroMes);
  let mes = ultimaGerada ? somarMesesCompetencia(ultimaGerada, 1) : primeiro;
  if (mes < primeiro) mes = primeiro;
  const meses: string[] = [];
  while (mes <= fim && meses.length < limite) {
    meses.push(mes);
    mes = somarMesesCompetencia(mes, 1);
  }
  return meses;
}

/** Quantos meses a recorrência com término definido cobre (`null` no indeterminado); o modal mostra antes de gravar. */
export function mesesDaCobranca(c: PrazoCobranca): number | null {
  if (c.terminoTipo === 'indeterminado') return null;
  const fim = ultimaCompetenciaDaCobranca(c, null);
  if (!fim) return 0;
  const [a1, m1] = competenciaDoDia(c.primeiroMes).split('-').map(Number) as [number, number];
  const [a2, m2] = fim.split('-').map(Number) as [number, number];
  return (a2 - a1) * 12 + (m2 - m1) + 1;
}

/**
 * A cobrança nova (`POST /contas-receber/cobrancas-recorrentes` e `/contas-pagar/cobrancas-recorrentes`; ERP 14.3.1): a
 * pessoa, a descrição com `{{mes}}`/`{{ano}}`, o valor > 0, o dia de 1 a 31, o primeiro mês, o término (após N meses,
 * de 1 a 120; em data, com pelo menos um vencimento e até 120 meses; ou indeterminado), o plano, a loja e a forma
 * opcional. O tipo é o da rota. O "Enviar cobrança automaticamente" não está no contrato: fica desligado até a Fase 7
 * (F4-Q15 = D308). O término que não é o escolhido sai nulo.
 */
export const cobrancaRecorrenteSchema = z
  .object({
    pessoaId: z.uuid('Escolha a pessoa'),
    descricaoModelo: textoObrigatorio(150, 'Informe a descrição'),
    valor: dinheiroPositivo('Informe o valor'),
    diaVencimento: z
      .number('Informe o dia do vencimento')
      .int('Dia do vencimento inválido')
      .min(1, 'O dia do vencimento vai de 1 a 31')
      .max(31, 'O dia do vencimento vai de 1 a 31'),
    primeiroMes: competenciaCampo,
    terminoTipo: z.enum(TERMINOS_COBRANCA_RECORRENTE, 'Escolha o término'),
    terminoMeses: z
      .number('Informe a quantidade de meses')
      .int('Quantidade de meses inválida')
      .min(1, 'De 1 a 120 meses')
      .max(MESES_MAXIMO_COBRANCA, `De 1 a ${MESES_MAXIMO_COBRANCA} meses`)
      .nullable()
      .default(null),
    terminoData: dataOpcionalValida,
    planoContasId: z.uuid('Escolha o plano de contas'),
    lojaId: z.uuid('Escolha a loja'),
    formaPagamentoId: uuidOpcional,
  })
  .superRefine((c, ctx) => {
    if (c.terminoTipo === 'apos_n_meses' && c.terminoMeses === null)
      ctx.addIssue({ code: 'custom', message: 'Informe a quantidade de meses', path: ['terminoMeses'] });
    if (c.terminoTipo === 'em_data') {
      if (!c.terminoData) {
        ctx.addIssue({ code: 'custom', message: 'Informe a data de término', path: ['terminoData'] });
        return;
      }
      const meses = mesesDaCobranca(c) ?? 0;
      if (meses < 1)
        ctx.addIssue({
          code: 'custom',
          message: 'A data de término é antes do primeiro vencimento',
          path: ['terminoData'],
        });
      else if (meses > MESES_MAXIMO_COBRANCA)
        ctx.addIssue({
          code: 'custom',
          message: `Até ${MESES_MAXIMO_COBRANCA} meses: escolha uma data de término mais perto`,
          path: ['terminoData'],
        });
    }
  })
  .transform((c) => ({
    ...c,
    terminoMeses: c.terminoTipo === 'apos_n_meses' ? c.terminoMeses : null,
    terminoData: c.terminoTipo === 'em_data' ? c.terminoData : null,
  }));
export type CobrancaRecorrenteGravacao = z.infer<typeof cobrancaRecorrenteSchema>;
export type CobrancaRecorrenteEntrada = z.input<typeof cobrancaRecorrenteSchema>;

/**
 * "Alterar valor a partir de <mês>" (`PUT …/cobrancas-recorrentes/:id`; ERP 14.3.1, "Editar a recorrência"): o valor
 * novo vale para as contas geradas dali em diante e para as do mês escolhido em diante que ainda estão em aberto e sem
 * baixa (a paga, a parcial, a cancelada e a renegociada ficam como estão). A versão é a lida (409). O mês não fica
 * antes do mês de hoje na loja (a API recusa com 422 `COBRANCA_MES_PASSADO`: o fuso é o da loja, não o do navegador).
 */
export const alteracaoValorCobrancaSchema = z.object({
  versao: z.number().int().min(0),
  valor: dinheiroPositivo('Informe o valor'),
  aPartirDe: competenciaCampo,
});
export type AlteracaoValorCobranca = z.infer<typeof alteracaoValorCobrancaSchema>;

/**
 * "Encerrar recorrência" (`POST …/cobrancas-recorrentes/:id/encerrar`; ERP 14.3.1): a recorrência para de gerar e as
 * contas do mês escolhido em diante que estão em aberto e sem baixa são canceladas, com o motivo. O mês, como no
 * alterar, não fica antes do mês de hoje na loja (422 na API).
 */
export const encerramentoCobrancaSchema = z.object({
  versao: z.number().int().min(0),
  aPartirDe: competenciaCampo,
  motivo: z
    .string('Informe o motivo')
    .trim()
    .min(3, 'Informe o motivo (pelo menos 3 letras)')
    .max(200, 'Motivo com até 200 caracteres'),
});
export type EncerramentoCobranca = z.infer<typeof encerramentoCobrancaSchema>;

/** Uma conta gerada pela recorrência (a parcela única dela), no detalhe da cobrança. */
export interface ContaDaCobranca {
  contaId: string;
  contaCodigo: number;
  competencia: string;
  descricao: string;
  parcelaId: string | null;
  vencimento: string | null;
  valorLiquido: string;
  valorPago: string;
  situacao: SituacaoParcelaFinanceira | null;
  situacaoExibida: SituacaoParcelaExibida | null;
}

export interface CobrancaRecorrenteDetalhe extends MetadadosRegistro {
  tipo: TipoContaFinanceira;
  pessoaId: string;
  pessoaNome: string;
  descricaoModelo: string;
  valor: string;
  diaVencimento: number;
  primeiroMes: string;
  terminoTipo: TerminoCobrancaRecorrente;
  terminoMeses: number | null;
  terminoData: string | null;
  planoContasId: string;
  planoContasCodigo: string;
  planoContasNome: string;
  lojaId: string;
  lojaNome: string;
  formaPagamentoId: string | null;
  formaPagamentoDescricao: string | null;
  status: StatusCobrancaRecorrente;
  ultimaCompetenciaGerada: string | null;
  /** As contas vivas geradas, pela competência. */
  contas: ContaDaCobranca[];
}

/**
 * A resposta da criação, da alteração do valor e do encerramento: a cobrança como ficou, as contas geradas, alteradas
 * ou canceladas (`contas`), as do período que ficaram como estavam (`ignoradas`: pagas, parciais, canceladas antes,
 * renegociadas, divididas à mão em mais de uma parcela, de uma loja fora das permitidas) e, no alterar e no encerrar
 * da indeterminada, os meses gerados antes do mês escolhido com o valor de antes (`geradas`; 0 na criação).
 */
export interface RespostaCobrancaRecorrente {
  cobranca: CobrancaRecorrenteDetalhe;
  contas: number;
  ignoradas: number;
  geradas: number;
}

/** Os rótulos das ações de cada tipo (ERP 14.2: "Repetir mensalmente" no pagar; 14.3.1: "Criar cobranças mensais"). */
export const ROTULO_COBRANCA_RECORRENTE: Record<TipoContaFinanceira, { acao: string; titulo: string }> = {
  pagar: { acao: 'Repetir mensalmente', titulo: 'Repetir mensalmente' },
  receber: { acao: 'Criar cobranças mensais', titulo: 'Criar cobranças mensais' },
};
