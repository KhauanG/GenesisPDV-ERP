/**
 * Cancelar pelo ERP a venda do caixa (ERP 15.4.3; SYNC 10.4, 16.3; Fase 3, F3-B11, README da API › decisão 229),
 * inclusive a de **caixa já fechado**, que desde a 1C não se cancelava em lugar nenhum (PC-1/D23). Numa transação com
 * a 7300001 primeiro (`travaVersao`, a ordem do push: a trava de ordenação e depois as linhas) e a linha da venda
 * travada (`for update`), que põe em fila o cancelamento do caixa (`venda.cancelada`), este e a troca (F3-B43):
 * - **bloqueios** (`bloqueioCancelamento`, na ordem): já cancelada (409); não finalizada; venda de integração (iFood,
 *   loja virtual: cancela-se na plataforma de origem; a venda do ERP se cancela por aqui desde o F3-B57); com documento
 *   fiscal (fase fiscal: nada fiscal antes dela); o cancelamento do caixa já chegou e não foi aplicado
 *   (`venda.cancelada` da venda em `eventos_recebidos` com `recebido`, `erro` ou `retido`, `cancelamentoNaFila`: o
 *   caixa devolveu o dinheiro e o evento parou na fila; resolve-se na aba "Eventos com erro" do terminal) ou o terminal
 *   de origem informou no último heartbeat a venda em `vendas_cancelamento_pendente` (o caixa já cancelou e ainda não
 *   sincronizou; o PDV ainda não envia o campo, que fica pronto na API), os dois como `CANCELAMENTO_PENDENTE_NO_CAIXA`;
 *   a sessão da venda ainda aberta (D112: "cancele no caixa", o dinheiro está na gaveta e o fechamento ficaria
 *   errado); item com troca (`quantidade_devolvida > 0`: "cancele a troca primeiro", Padrões da Fase 3);
 * - **avisos** (`avisosCancelamento`): o terminal de origem offline ou com eventos pendentes pede a confirmação
 *   (`confirmarAvisos`; um cancelamento feito lá ainda pode chegar e vira `CANCELAMENTO_DUPLO`, com o físico aplicado,
 *   `sync/handlers/cancelamento.ts`); o caixa abaixo de `VERSAO_PDV_LE_STATUS_VENDA` só informa (ele não lê a
 *   projeção e continua mostrando a venda como finalizada);
 * - **baixa interna** (F3-B52b; PDV 16.14): a venda paga só com a forma `consumo_interno` cancela sem forma de
 *   devolução e com o valor a devolver zero (nenhum cliente pagou); o estoque volta pelo `ESTORNO_BAIXA_INTERNA`
 *   (F3-B51) e a auditoria grava `baixa_interna: true`;
 * - **forma de devolução** (D113): a venda de caixa fechado com valor a devolver pede como o cliente foi
 *   reembolsado (dinheiro do cofre, estorno no cartão ou PIX, ou o vale-compra emitido aqui mesmo, F3-B50/D230, só com
 *   a v3 do `venda.finalizada` anunciada: `emitirValeDoCancelamento`, `vales-erp.ts`). O valor pago em vale
 *   da venda v3 volta ao vale (F3-B42; D215: `estornarValesDaVenda`, o `estorno_utilizacao` de cada pagamento), e a
 *   forma vale só para o resto (`valorADevolver` = total − `valorVale`): a venda paga só com vale não pede forma. O
 *   pago com um vale **já cancelado** (F3-B50) não volta a ele: entra no resto (`valorValeCancelado`). Nenhum
 *   movimento de caixa (a sessão já fechou e foi conferida pelo que o caixa mandou, F3-B9). Com
 *   `financeiro.integracao_ligada` (F4-B17, README da API › decisão 325), o estorno financeiro
 *   (`aplicarEstornoDaVenda`): as parcelas a prazo canceladas, o cartão não pago cancelado (ou, já pago, a conta a
 *   pagar à adquirente) e o que o cliente levou de volta como saída da conta da forma de devolução, em "Devoluções de
 *   vendas"; desligada, a forma fica na auditoria (`pendente_fase_4`, com o valor a devolver), para o retroativo;
 * - **efeitos**: o estoque pelo núcleo do cancelamento do caixa (`vendas/estorno-venda.ts`, F3-B10: cada saída volta
 *   ao custo dela, `CANC_VENDA_PDV`/`ESTORNO_BAIXA_INSUMO`, os vazios conforme `pdv.cancelamento_devolve_vazios` da
 *   loja, a compensação do "Definir"), na data do cancelamento, sem terminal nem evento; `status = 'cancelada'` com
 *   `cancelamento_origem = 'erp'` e `cancelada_por_id` = quem cancelou; os pagamentos aprovados → `estornado`; a
 *   projeção `vendas_status_pdv` (`registrarStatusPdv` com a origem `'nuvem'`), que desce ao caixa da venda; a
 *   auditoria `cancelar` (origem `erp`) com o que fica para a Fase 4.
 *
 * - **a venda do ERP** (caixa 0, `canal = 'erp'`; F3-B57, README › decisão 284): sem sessão, sem terminal e sem caixa
 *   que leia a projeção. Pede a forma de devolução sempre que há valor a devolver (não há gaveta de onde o dinheiro
 *   tenha saído), e o que ficou a crédito (`valorAPrazo`: a prazo, crédito do funcionário ou boleto, não recebido no
 *   ato; em qualquer canal) sai do valor a devolver: a venda só a prazo não pede forma nem emite vale, e a mista pede
 *   só para o recebido. O estoque volta
 *   pelo `CANC_VENDA_ERP` (e `ESTORNO_BAIXA_INSUMO` da ficha), a `vendas_status_pdv` não é gravada e a auditoria diz
 *   "do ERP" no lugar do caixa;
 *
 * A prévia (`GET /vendas/:id/cancelamento`) roda as mesmas funções sem travar, para o modal mostrar o bloqueio, os
 * avisos e se pede a forma; a gravação confere tudo de novo com a venda travada.
 */
import {
  dec,
  decTexto,
  FORMAS_DEVOLUCAO_CANCELAMENTO,
  FORMAS_DEVOLUCAO_DISPONIVEIS,
  ROTULOS_FORMA_DEVOLUCAO_CANCELAMENTO,
  type ValeEmitidoErp,
  statusConexao,
  tipoExibidoVenda,
  VERSAO_PDV_LE_STATUS_VENDA,
  type AvisoCancelamentoVenda,
  type BloqueioCancelamentoVenda,
  type CancelarVenda,
  type FormaDevolucaoCancelamento,
  type PreviaCancelamentoVenda,
} from '@genesis/shared';
import { sql } from 'drizzle-orm';
import { cascosARecolher } from '../estoques/comodato.js';
import type { SessaoErp } from '../auth/auth.service.js';
import type { AuditoriaService, OrigemAcao } from '../auditoria/auditoria.service.js';
import { lojaPermitida } from '../autorizacao/lojas.js';
import { ErroApi } from '../comum/erros.js';
import { aplicarEstornoDaVenda, resumoEstornoDaVenda } from '../financeiro/integracao/aplicar-estornos.js';
import { conferirContaDaDevolucao, contasDaDevolucao } from '../financeiro/integracao/conta-devolucao.js';
import { estornarValesDaVenda, versaoDaVendaSql } from '../sync/handlers/vales.js';
import { registrarStatusPdv } from '../sync/status-pdv.js';
import { baixaInterna } from '../relatorios/comum-vendas.js';
import { compararVersoes } from '../sync/versoes-app.js';
import type { DbEmpresa } from '../tenancy/tenancy.js';
import { fecharAlertaBaixaInternaMisturada } from './baixa-interna.js';
import {
  clienteDaVenda,
  emitirValeDoCancelamento,
  parametrosValeLoja,
  valeExigeCliente,
  valeNoErpDisponivel,
} from './vales-erp.js';
import {
  estornarEstoqueDaVenda,
  lerDevolveVazios,
  linhasDeEstorno,
  movimentosParaEstornar,
  quantidadesDevolvidas,
} from './estorno-venda.js';

export const LOCALIZACAO_VENDAS = 'Vendas › Venda';
/** O código do bloqueio pelo terminal (SYNC 10.4), também em `detalhes.codigo` do erro. */
export const CANCELAMENTO_PENDENTE_NO_CAIXA = 'CANCELAMENTO_PENDENTE_NO_CAIXA';
/** O 409 do cancelamento com aviso a confirmar (`detalhes.codigo`); a tela mostra `detalhes.avisos`. */
export const CONFIRMAR_AVISOS_CANCELAMENTO = 'CONFIRMAR_AVISOS';

const reais = (v: string) => `R$ ${v.replace('.', ',')}`;
const caixaTexto = (n: number) => `caixa ${String(n).padStart(2, '0')}`;

/** A venda como o cancelamento a confere (com a sessão dela). */
export interface VendaParaCancelar {
  id: string;
  numeroExibicao: string;
  lojaId: string;
  caixaId: string;
  numeroCaixa: number;
  terminalId: string | null;
  sessaoCaixaId: string | null;
  /** `vendas.canal` (`pdv`, `erp`, as integrações): a venda do ERP (F3-B57) não tem sessão, terminal nem caixa que leia. */
  canal: string;
  /** `null` sem sessão (só a venda do ERP e a de integração não têm). */
  sessaoStatus: string | null;
  status: string;
  statusFiscal: string;
  cancelamentoOrigem: string | null;
  total: string;
  /**
   * O que volta ao vale (F3-B42; D215): os pagamentos aprovados em vale da venda que nasceu na v3 (os que baixaram o
   * vale, ou que baixarão quando ele chegar) e que ainda não têm estorno. A v1 e a v2 não baixaram vale: ficam no resto.
   * Sem os do vale **já cancelado** (`valorValeCancelado`).
   */
  valorVale: string;
  /**
   * Os mesmos pagamentos, mas de vale já cancelado (F3-B50; README › decisão 274): o valor não volta a um vale que
   * nenhum caixa aceita e que não se cancela de novo (ficaria parado, sem alerta); fica no resto a devolver
   * (`valorADevolver` = total − `valorVale`), com a forma de devolução ou o vale novo.
   */
  valorValeCancelado: string;
  /**
   * O que a venda deixou a crédito (os pagamentos aprovados e vivos de forma de crédito: a prazo, o crediário da D246,
   * a caderneta do caixa; o crédito do funcionário; o boleto), em qualquer canal: não foi recebido no ato (sem a
   * integração do financeiro ligada não há conta a receber, F3-Q41; com ela, a conta se desfaz no estorno, F4-B17),
   * então não se devolve ao cliente nem vira vale.
   */
  valorAPrazo: string;
  /**
   * A venda é baixa interna (F3-B52b; PDV 16.14; `baixaInterna` do `relatorios/comum-vendas.ts`): nenhum cliente
   * pagou, então não há valor a devolver nem forma de devolução; a mercadoria volta ao estoque
   * (`ESTORNO_BAIXA_INTERNA`, F3-B51).
   */
  baixaInterna: boolean;
}

/** Um terminal que importa ao cancelamento: o de origem (se não revogado) e o ativo do caixa da venda. */
export interface TerminalDaVenda {
  id: string;
  numeroCaixa: number;
  descricao: string | null;
  status: string;
  versaoApp: string | null;
  ultimoContatoEm: Date | null;
  eventosPendentes: number;
  vendasCancelamentoPendente: string[];
  /** É o terminal que fez a venda. */
  origem: boolean;
}

/** A venda (não rascunho) com a sessão, ou `null`; `travar` = `for update` da linha da venda. */
export async function lerVendaParaCancelar(
  db: DbEmpresa,
  vendaId: string,
  travar: boolean,
): Promise<VendaParaCancelar | null> {
  const { rows } = await db.execute<Record<string, unknown>>(sql`
    select v.id, v.numero_exibicao, v.loja_id, v.caixa_id, v.numero_caixa, v.terminal_id, v.sessao_caixa_id, v.canal,
           s.status as sessao_status, v.status, v.status_fiscal, v.cancelamento_origem, v.total::text as total,
           pg.valor_vale, pg.valor_vale_cancelado, ap.valor_a_prazo, ${baixaInterna()} as baixa_interna
      from vendas v left join sessoes_caixa s on s.id = v.sessao_caixa_id
      cross join lateral (
        select coalesce(sum(pv.valor) filter (where vl.cancelado_em is null), 0)::numeric(15,2)::text as valor_vale,
               coalesce(sum(pv.valor) filter (where vl.cancelado_em is not null), 0)::numeric(15,2)::text
                 as valor_vale_cancelado
          from pagamentos_venda pv left join vales vl on vl.id = pv.vale_id
         where pv.venda_id = v.id and pv.status = 'aprovado' and pv.tipo_forma = 'vale'
           and pv.vale_id is not null and pv.excluido_em is null
           and ${versaoDaVendaSql(sql.raw('v'))} >= 3
           and not exists (select 1 from movimentos_vale mv
                            where mv.pagamento_venda_id = pv.id and mv.tipo = 'estorno_utilizacao')) pg
      cross join lateral (
        select coalesce(sum(pv.valor), 0)::numeric(15,2)::text as valor_a_prazo
          from pagamentos_venda pv join formas_pagamento fp on fp.id = pv.forma_pagamento_id
         where pv.venda_id = v.id and pv.status = 'aprovado' and pv.excluido_em is null
           and (fp.a_prazo or fp.credito_funcionario or fp.e_boleto)) ap
     where v.id = ${vendaId} and v.status <> 'rascunho'
     ${travar ? sql`for update of v` : sql``}`);
  const r = rows[0];
  if (!r) return null;
  return {
    id: r.id as string,
    numeroExibicao: r.numero_exibicao as string,
    lojaId: r.loja_id as string,
    caixaId: r.caixa_id as string,
    numeroCaixa: Number(r.numero_caixa),
    terminalId: (r.terminal_id as string | null) ?? null,
    sessaoCaixaId: (r.sessao_caixa_id as string | null) ?? null,
    canal: r.canal as string,
    sessaoStatus: (r.sessao_status as string | null) ?? null,
    status: r.status as string,
    statusFiscal: r.status_fiscal as string,
    cancelamentoOrigem: (r.cancelamento_origem as string | null) ?? null,
    total: r.total as string,
    valorVale: r.valor_vale as string,
    valorValeCancelado: r.valor_vale_cancelado as string,
    valorAPrazo: r.valor_a_prazo as string,
    baixaInterna: r.baixa_interna === true,
  };
}

/**
 * Os terminais que o cancelamento consulta: o de origem enquanto não revogado (o revogado não envia mais nada) e o
 * ativo do caixa da venda (o que substituiu o de origem e recebe a projeção pelo caixa, SYNC 16.3).
 */
export async function terminaisDaVenda(db: DbEmpresa, v: VendaParaCancelar): Promise<TerminalDaVenda[]> {
  const { rows } = await db.execute<Record<string, unknown>>(sql`
    select t.id, c.numero as numero_caixa, t.descricao, t.status, t.versao_app, t.ultimo_contato_em,
           t.eventos_pendentes, t.vendas_cancelamento_pendente::text[] as pendentes
      from terminais t join caixas c on c.id = t.caixa_id
     where t.excluido_em is null
       and ((t.id = ${v.terminalId} and t.status <> 'revogado')
            or (t.caixa_id = ${v.caixaId} and t.status in ('ativo', 'desativando')))
     order by t.id = ${v.terminalId} desc, t.ativado_em`);
  return rows.map((r) => ({
    id: r.id as string,
    numeroCaixa: Number(r.numero_caixa),
    descricao: (r.descricao as string | null) ?? null,
    status: r.status as string,
    versaoApp: (r.versao_app as string | null) ?? null,
    ultimoContatoEm: r.ultimo_contato_em ? new Date(r.ultimo_contato_em as string) : null,
    eventosPendentes: Number(r.eventos_pendentes ?? 0),
    vendasCancelamentoPendente: ((r.pendentes as string[] | null) ?? []).map((id) => id.toLowerCase()),
    origem: v.terminalId !== null && (r.id as string) === v.terminalId,
  }));
}

/** A situação do `venda.cancelada` do caixa que chegou à nuvem e ainda não foi aplicado (`cancelamentoNaFila`). */
export type SituacaoCancelamentoNaFila = 'recebido' | 'erro' | 'retido';

/**
 * O `venda.cancelada` do terminal de origem para a venda que está em `eventos_recebidos` sem ter sido aplicado
 * (`recebido`, `erro` — qualquer código: um cancelamento do caixa divergente também precisa da decisão do suporte antes
 * de a venda ganhar outro — ou `retido`), ou `null`. É a nuvem que já sabe do cancelamento do caixa: o heartbeat zera
 * `eventos_pendentes` quando a resposta do push é `rejeitado`/`retido` (o evento sai dos não confirmados do caixa) e o
 * `caixa.fechado` é aplicado com o evento do turno em erro (só o alerta `FECHAMENTO_EVENTOS_PENDENTES`), então sem esta
 * consulta o cancelamento pelo ERP passaria sem bloqueio nem aviso e o cliente receberia a devolução duas vezes. Só o
 * terminal de origem: o `venda.cancelada` de outro terminal não cancela a venda (`ESCOPO_INVALIDO`). Usa o
 * `ix_eventos_recebidos_agregado`.
 */
export async function cancelamentoNaFila(
  db: DbEmpresa,
  v: Pick<VendaParaCancelar, 'id' | 'terminalId'>,
): Promise<SituacaoCancelamentoNaFila | null> {
  if (!v.terminalId) return null;
  const { rows } = await db.execute<{ status: SituacaoCancelamentoNaFila }>(sql`
    select e.status from eventos_recebidos e
     where e.terminal_id = ${v.terminalId} and e.agregado_tipo = 'venda' and e.agregado_id = ${v.id}
       and e.tipo = 'venda.cancelada' and e.status in ('recebido', 'erro', 'retido')
     order by e.sequencia_terminal
     limit 1`);
  return rows[0]?.status ?? null;
}

/**
 * A ação do ERP que confere a venda (D245): o cancelamento (F3-B11) e a devolução (F3-B59) têm os mesmos bloqueios e
 * avisos do caixa de origem, numa função comum, com os textos de cada ação. O `com_troca` é só do cancelamento (devolver
 * o resto de uma venda já devolvida em parte é permitido), e o da integração também (a venda de integração se cancela na
 * plataforma de origem, mas a mercadoria que o cliente devolve na loja se devolve aqui, ERP 15.4.3).
 */
export type AcaoNaVendaErp = 'cancelamento' | 'devolucao';

/** Os bloqueios comuns às duas ações (`bloqueioDaVendaNoErp`). */
export type BloqueioComumVenda = Exclude<BloqueioCancelamentoVenda, 'com_troca'>;

const TEXTOS_ACAO: Record<
  AcaoNaVendaErp,
  { verbo: string; participio: string; fiscal: string; noCaixa: string; aviso: string }
> = {
  cancelamento: {
    verbo: 'cancelar',
    participio: 'cancelada',
    fiscal: 'o cancelamento dela fica para a fase fiscal, que cancela também a nota',
    noCaixa: 'cancele no caixa',
    aviso:
      'um cancelamento feito lá ainda pode chegar (aí o ERP registra o que o caixa devolveu e avisa da devolução em dobro)',
  },
  devolucao: {
    verbo: 'devolver',
    participio: 'devolvida',
    fiscal: 'a devolução dela fica para a fase fiscal, que emite também a nota de devolução',
    noCaixa: 'faça a troca no caixa',
    aviso:
      'uma troca ou um cancelamento desta venda feito lá ainda pode chegar (aí o ERP limita a troca ao vendido e ' +
      'avisa da devolução em dobro)',
  },
};

/**
 * O bloqueio comum do cancelamento e da devolução pelo ERP, com a mensagem da ação; `null` = pode seguir. Na ordem: já
 * cancelada (409); não finalizada; venda de integração (só no cancelamento); documento fiscal; o cancelamento do caixa
 * parado na fila ou chegando; o caixa que já cancelou e não sincronizou; a sessão ainda aberta (D112, D245). Função pura
 * (`cancelamento-erp.spec.ts`).
 */
export function bloqueioDaVendaNoErp(
  v: VendaParaCancelar,
  terminais: readonly TerminalDaVenda[],
  naFila: SituacaoCancelamentoNaFila | null,
  acao: AcaoNaVendaErp,
): { codigo: BloqueioComumVenda; mensagem: string } | null {
  const t = TEXTOS_ACAO[acao];
  if (v.status === 'cancelada')
    return {
      codigo: 'ja_cancelada',
      mensagem:
        `A venda ${v.numeroExibicao} já está cancelada (${v.cancelamentoOrigem === 'erp' ? 'no ERP' : 'no caixa'})` +
        `${acao === 'devolucao' ? ': não há o que devolver' : ''}.`,
    };
  if (v.status !== 'finalizada')
    return { codigo: 'nao_finalizada', mensagem: `Só a venda finalizada pode ser ${t.participio}.` };
  // F3-B57: a venda do ERP (caixa 0) se cancela por aqui; a de integração, na plataforma de origem.
  if (acao === 'cancelamento' && tipoExibidoVenda(v.canal) === 'integracao')
    return {
      codigo: 'nao_pdv',
      mensagem:
        'A venda de integração (iFood, loja virtual, cardápio digital) se cancela na plataforma de origem, não por ' +
        'aqui.',
    };
  if (v.statusFiscal !== 'nao_aplicavel')
    return { codigo: 'documento_fiscal', mensagem: `A venda tem documento fiscal: ${t.fiscal}.` };
  if (naFila === 'erro' || naFila === 'retido')
    return {
      codigo: 'cancelamento_pendente_no_caixa',
      mensagem:
        `O ${caixaTexto(v.numeroCaixa)} já cancelou esta venda, mas o cancelamento dele parou na sincronização ` +
        `(${naFila === 'erro' ? 'com erro' : 'retido'}): resolva-o na aba "Eventos com erro" do terminal em vez de ` +
        `${t.verbo} aqui, senão o cliente recebe a devolução duas vezes.`,
    };
  if (naFila === 'recebido')
    return {
      codigo: 'cancelamento_pendente_no_caixa',
      mensagem: `O ${caixaTexto(v.numeroCaixa)} já cancelou esta venda e o cancelamento está chegando; aguarde a sincronização.`,
    };
  const pendente = terminais.find((x) => x.origem && x.vendasCancelamentoPendente.includes(v.id));
  if (pendente)
    return {
      codigo: 'cancelamento_pendente_no_caixa',
      mensagem: `O ${caixaTexto(pendente.numeroCaixa)} já cancelou esta venda; aguarde a sincronização.`,
    };
  if (v.sessaoStatus !== null && v.sessaoStatus !== 'fechada')
    return {
      codigo: 'sessao_aberta',
      mensagem:
        `A sessão do ${caixaTexto(v.numeroCaixa)} desta venda ainda está aberta: ${t.noCaixa} (o dinheiro ` +
        'está na gaveta e o fechamento ficaria errado). Se o caixa já fechou, aguarde o fechamento chegar.',
    };
  return null;
}

/** O bloqueio do cancelamento, com a mensagem para a tela; `null` = pode cancelar. Função pura (`cancelamento-erp.spec.ts`). */
export function bloqueioCancelamento(
  v: VendaParaCancelar,
  terminais: readonly TerminalDaVenda[],
  comTroca: boolean,
  naFila: SituacaoCancelamentoNaFila | null = null,
): { codigo: BloqueioCancelamentoVenda; mensagem: string } | null {
  const comum = bloqueioDaVendaNoErp(v, terminais, naFila, 'cancelamento');
  if (comum) return comum;
  if (comTroca)
    return {
      codigo: 'com_troca',
      mensagem: 'A venda tem itens trocados ou devolvidos: cancele a troca primeiro.',
    };
  return null;
}

/**
 * O valor a devolver ao cliente fora do vale (D215): o total menos o que volta ao vale (nunca abaixo de zero); na baixa
 * interna, zero (F3-B52b: nenhum cliente pagou). Sai também o que ficou a crédito (F3-B57, F4-B17: `valorAPrazo`, a
 * prazo, crédito do funcionário ou boleto, em qualquer canal): o cliente não pagou essa parte no ato, então ela não se
 * devolve nem vira vale (a venda só a prazo não pede forma; a mista pede só para o recebido). Função pura (`cancelamento-erp.spec.ts`).
 */
export function valorADevolver(
  v: Pick<VendaParaCancelar, 'total' | 'valorVale'> &
    Partial<Pick<VendaParaCancelar, 'baixaInterna' | 'valorAPrazo'>>,
): string {
  if (v.baixaInterna) return '0.00';
  const resto = dec(v.total)
    .minus(v.valorVale)
    .minus(v.valorAPrazo ?? 0);
  return decTexto(resto.gt(0) ? resto : dec(0), 2);
}

/**
 * A venda de caixa fechado com valor a devolver fora do vale pede a forma de devolução ao cliente (D113, D215): a
 * venda paga só com vale não pede forma, e a mista pede só para o resto. A baixa interna nunca pede (F3-B52b). A venda
 * do ERP (F3-B57) pede sempre que há valor a devolver: não tem sessão (nem gaveta de onde o dinheiro saiu).
 */
export function exigeFormaDevolucao(
  v: Pick<VendaParaCancelar, 'sessaoStatus' | 'total' | 'valorVale'> &
    Partial<Pick<VendaParaCancelar, 'baixaInterna' | 'canal' | 'valorAPrazo'>>,
): boolean {
  return (v.sessaoStatus === 'fechada' || v.canal === 'erp') && dec(valorADevolver(v)).gt(0);
}

const nomeTerminal = (t: TerminalDaVenda) =>
  `${caixaTexto(t.numeroCaixa)}${t.descricao ? ` (${t.descricao})` : ''}`;

/**
 * Os avisos do cancelamento e da devolução pelo ERP (SYNC 10.4; D245): o terminal de origem offline (último contato há
 * 2 min ou mais, ERP 12.1, ou nenhum) ou com eventos pendentes no último heartbeat → confirmação; qualquer terminal da
 * venda abaixo da versão que lê a projeção (ou sem versão conhecida) → no cancelamento, só aviso; na devolução, também
 * confirmação (o caixa que não lê a projeção ainda oferece a troca do que já voltou: o ERP limita ao vendido e abre o
 * `TROCA_ACIMA_DO_VENDIDO`). Função pura (`cancelamento-erp.spec.ts`).
 */
export function avisosDaVendaNoErp(
  terminais: readonly TerminalDaVenda[],
  acao: AcaoNaVendaErp,
  agora: Date = new Date(),
): AvisoCancelamentoVenda[] {
  const t = TEXTOS_ACAO[acao];
  const avisos: AvisoCancelamentoVenda[] = [];
  const origem = terminais.find((x) => x.origem);
  if (origem) {
    const conexao = statusConexao(origem.ultimoContatoEm, agora);
    const pendentes =
      origem.eventosPendentes > 0 ? ` com ${origem.eventosPendentes} evento(s) pendente(s)` : '';
    if (conexao !== 'online')
      avisos.push({
        codigo: 'terminal_offline',
        mensagem: `O ${nomeTerminal(origem)} está offline${pendentes}: ${t.aviso}.`,
        exigeConfirmacao: true,
      });
    else if (origem.eventosPendentes > 0)
      avisos.push({
        codigo: 'eventos_pendentes',
        mensagem: `O ${nomeTerminal(origem)} está${pendentes} para enviar: ${t.aviso}.`,
        exigeConfirmacao: true,
      });
  }
  const antigos = terminais.filter(
    (x) => !x.versaoApp || compararVersoes(x.versaoApp, VERSAO_PDV_LE_STATUS_VENDA) < 0,
  );
  if (antigos.length)
    avisos.push({
      codigo: 'versao_sem_status',
      mensagem:
        `${antigos.map((x) => `O ${nomeTerminal(x)} está no PDV ${x.versaoApp ?? 'de versão desconhecida'}`).join('; ')}: ` +
        (acao === 'cancelamento'
          ? `o caixa só fica sabendo do cancelamento feito no ERP a partir do PDV ${VERSAO_PDV_LE_STATUS_VENDA}; até lá, ` +
            'a Gestão de vendas dele continua mostrando a venda como finalizada.'
          : `o caixa só fica sabendo da devolução feita no ERP a partir do PDV ${VERSAO_PDV_LE_STATUS_VENDA}; até lá, ` +
            'ele ainda oferece a troca do que já voltou (o ERP limita ao vendido e avisa da devolução em dobro).'),
      exigeConfirmacao: acao === 'devolucao',
    });
  return avisos;
}

/** Os avisos do cancelamento (`avisosDaVendaNoErp` com os textos do cancelamento). */
export function avisosCancelamento(
  terminais: readonly TerminalDaVenda[],
  agora: Date = new Date(),
): AvisoCancelamentoVenda[] {
  return avisosDaVendaNoErp(terminais, 'cancelamento', agora);
}

/** A prévia do modal (`GET /vendas/:id/cancelamento`), sem travar: o que a gravação conferirá de novo. */
export async function previaCancelamento(
  db: DbEmpresa,
  sessao: SessaoErp,
  vendaId: string,
): Promise<PreviaCancelamentoVenda> {
  const v = await lerVendaParaCancelar(db, vendaId, false);
  if (!v) throw ErroApi.naoEncontrado('Venda não encontrada.');
  if (!lojaPermitida(sessao, v.lojaId))
    throw ErroApi.semPermissao('A loja está fora das suas lojas permitidas.');
  const terminais = await terminaisDaVenda(db, v);
  const devolvidos = await quantidadesDevolvidas(db, v.id);
  const naFila = await cancelamentoNaFila(db, v);
  const devolveVazios = await lerDevolveVazios(db, v.lojaId);
  const recolher = await cascosARecolher(db, v.id);
  const bloqueio = bloqueioCancelamento(v, terminais, devolvidos.size > 0, naFila);
  const exige = bloqueio === null && exigeFormaDevolucao(v);
  // F3-B50 (D230): o vale entra na lista só com a v3 anunciada; o resumo do vale só quando a venda pede a forma.
  const comVale = valeNoErpDisponivel();
  let vale: PreviaCancelamentoVenda['vale'] = null;
  if (comVale && exige) {
    const params = await parametrosValeLoja(db, v.lojaId);
    const cliente = await clienteDaVenda(db, v.id);
    vale = {
      validadeDias: params.validadeDias,
      exigeClienteAcima: params.exigeClienteAcima,
      exigeCliente: valeExigeCliente(valorADevolver(v), params.exigeClienteAcima),
      exigeConferencia: params.exigeConferencia,
      clienteId: cliente?.id ?? null,
      clienteNome: cliente?.nome ?? null,
    };
  }
  return {
    podeCancelar: bloqueio === null,
    bloqueio,
    exigeFormaDevolucao: exige,
    baixaInterna: v.baixaInterna,
    formasDevolucao: formasDevolucaoDisponiveis(comVale),
    valorVoltaAoVale: v.valorVale,
    valorADevolver: valorADevolver(v),
    valorValeCancelado: v.valorValeCancelado,
    devolveVazios,
    cascosARecolher: recolher,
    avisos: bloqueio === null ? avisosCancelamento(terminais) : [],
    vale,
    // F4-B17: de onde o dinheiro do `dinheiro_cofre` sai (só quando a venda pede a forma e a integração está ligada).
    ...(exige
      ? await contasDaDevolucao(db, sessao, v.lojaId)
      : { contasDevolucao: [], contaDevolucaoPadraoId: null }),
  };
}

/** As formas que a gravação aceita agora: as de sempre e o vale com a v3 anunciada (D230). */
export function formasDevolucaoDisponiveis(comVale = valeNoErpDisponivel()): FormaDevolucaoCancelamento[] {
  return comVale ? [...FORMAS_DEVOLUCAO_DISPONIVEIS, 'vale'] : [...FORMAS_DEVOLUCAO_DISPONIVEIS];
}

/** O erro do bloqueio: a já cancelada é conflito (409); as demais, regra de negócio (422). Também da devolução. */
export function erroDoBloqueio(b: { codigo: string; mensagem: string }): ErroApi {
  const codigo = b.codigo === 'cancelamento_pendente_no_caixa' ? CANCELAMENTO_PENDENTE_NO_CAIXA : b.codigo;
  return new ErroApi(b.codigo === 'ja_cancelada' ? 'CONFLITO' : 'REGRA_NEGOCIO', b.mensagem, {
    detalhes: { codigo },
  });
}

/** A forma de devolução que vale: obrigatória quando a venda pede, só das disponíveis; sem valor a devolver, nula. */
function formaDaDevolucao(v: VendaParaCancelar, forma: FormaDevolucaoCancelamento | null) {
  if (!exigeFormaDevolucao(v)) return null;
  if (!forma)
    throw new ErroApi('VALIDACAO', 'Informe como a devolução ao cliente foi feita.', {
      campos: { formaDevolucao: ['Escolha a forma de devolução ao cliente'] },
    });
  if (!formasDevolucaoDisponiveis().includes(forma))
    throw new ErroApi(
      'VALIDACAO',
      'O vale-compra só fica disponível quando os caixas aceitarem vale (a atualização do PDV com os vales): ' +
        'escolha outra forma de devolução.',
      { campos: { formaDevolucao: ['O vale-compra ainda não está disponível'] } },
    );
  return forma;
}

/** O que o cancelamento gravou (o controlador devolve o detalhe da venda). */
export interface CancelamentoErpGravado {
  vendaId: string;
  movimentos: number;
  compensacoes: number;
  /** O vale emitido na devolução em vale (D230), com os 4 dígitos que só esta resposta leva. */
  valeEmitido: ValeEmitidoErp | null;
}

/**
 * Cancela a venda (a transação já com a 7300001, `travaVersao`). Confere tudo com a linha da venda travada; os avisos
 * que pedem confirmação, sem `confirmarAvisos`, dão 409 com a lista (`detalhes.avisos`) e nada é gravado.
 */
export async function cancelarVendaPeloErp(
  tx: DbEmpresa,
  deps: { auditoria: AuditoriaService; origem: OrigemAcao },
  sessao: SessaoErp,
  vendaId: string,
  dados: CancelarVenda,
): Promise<CancelamentoErpGravado> {
  const v = await lerVendaParaCancelar(tx, vendaId, true);
  if (!v) throw ErroApi.naoEncontrado('Venda não encontrada.');
  if (!lojaPermitida(sessao, v.lojaId))
    throw ErroApi.semPermissao('A loja está fora das suas lojas permitidas.');
  // O devolvido lido com a venda travada (a troca, F3-B43, muda com a mesma trava). Uma consulta por vez: a
  // transação é um cliente só.
  const terminais = await terminaisDaVenda(tx, v);
  const devolvidos = await quantidadesDevolvidas(tx, v.id);
  const naFila = await cancelamentoNaFila(tx, v);
  const bloqueio = bloqueioCancelamento(v, terminais, devolvidos.size > 0, naFila);
  if (bloqueio) throw erroDoBloqueio(bloqueio);
  const forma = formaDaDevolucao(v, dados.formaDevolucao);
  // F4-B17: a conta escolhida para o dinheiro do cofre (conferida antes de gravar; nula = a padrão).
  const contaDevolucaoId =
    forma === 'dinheiro_cofre'
      ? await conferirContaDaDevolucao(tx, sessao, v.lojaId, dados.contaCorrenteDevolucaoId)
      : null;
  const avisos = avisosCancelamento(terminais);
  const aConfirmar = avisos.filter((a) => a.exigeConfirmacao);
  if (aConfirmar.length && !dados.confirmarAvisos)
    throw new ErroApi('CONFLITO', aConfirmar.map((a) => a.mensagem).join(' '), {
      detalhes: { codigo: CONFIRMAR_AVISOS_CANCELAMENTO, avisos },
    });

  const canceladaEm = new Date();
  // F3-B42 (SYNC 10.4; D215): o valor pago em vale volta ao vale, com os vales travados antes das outras escritas. O
  // mesmo critério da baixa e do `valor_vale` da prévia: a forma vale com o `vale_id`. O vale já cancelado (F3-B50)
  // não recebe o estorno: a parte dele está no `valorADevolver` (o cancelamento do vale e este pegam a 7300001, então
  // o vale não muda de situação entre a leitura da venda e aqui). O `VALE_DESCONHECIDO` fecha para todos.
  const { rows: pagamentosDaVenda } = await tx.execute<{ id: string; vale_cancelado: boolean }>(sql`
    select pv.id, coalesce(vl.cancelado_em is not null, false) as vale_cancelado
      from pagamentos_venda pv left join vales vl on vl.id = pv.vale_id
     where pv.venda_id = ${v.id} and pv.tipo_forma = 'vale' and pv.vale_id is not null
       and pv.excluido_em is null`);
  const vales = await estornarValesDaVenda(
    tx,
    pagamentosDaVenda.filter((pg) => !pg.vale_cancelado).map((pg) => pg.id),
    { ocorridoEm: canceladaEm, usuarioId: sessao.usuarioId, terminalId: null, eventoId: null },
    pagamentosDaVenda.map((pg) => pg.id),
  );
  const aDevolver = valorADevolver(v);
  const devolveVazios = await lerDevolveVazios(tx, v.lojaId);
  const movimentos = await movimentosParaEstornar(tx, v.id, devolveVazios);
  const origem = {
    documentoId: v.id,
    dataMovimento: canceladaEm,
    usuarioId: sessao.usuarioId,
    terminalId: null,
    eventoId: null,
  };
  // O comodato da venda volta junto, sempre (F3-B39; D85, D203): o saldo do cliente abatido.
  const doc = await estornarEstoqueDaVenda(
    tx,
    linhasDeEstorno(movimentos, origem, devolvidos),
    origem,
    'cancelamento de venda pelo ERP',
  );
  // F3-B51 (D233): a baixa interna misturada cancelada não tem mais o que conferir.
  const misturadaFechada = await fecharAlertaBaixaInternaMisturada(tx, v.id);
  await tx.execute(sql`
    update vendas
       set status = 'cancelada', cancelada_em = ${canceladaEm}, cancelada_por_id = ${sessao.usuarioId},
           cancelamento_autorizado_por_id = null, motivo_cancelamento = ${dados.motivo},
           cancelamento_origem = 'erp', atualizado_por_id = ${sessao.usuarioId}
     where id = ${v.id}`);
  const { rows: estornados } = await tx.execute<{
    id: string;
    descricao_forma: string;
    tipo_forma: string;
    valor: string;
  }>(sql`
    update pagamentos_venda set status = 'estornado'
     where venda_id = ${v.id} and status = 'aprovado' and excluido_em is null
    returning id, descricao_forma, tipo_forma, valor::text as valor`);
  // A projeção desce ao caixa da venda (SYNC 16.3): a 7300001 já está presa desde o início da transação. A venda do ERP
  // (caixa 0) não tem caixa que a leia (F3-B57).
  if (v.canal !== 'erp') await registrarStatusPdv(tx, v.id, 'nuvem');
  // F3-B50 (D230): a devolução em vale emite o vale-compra do resto na mesma transação (o vale desce aos caixas).
  const valeEmitido =
    forma === 'vale'
      ? await emitirValeDoCancelamento(
          tx,
          deps,
          sessao,
          { id: v.id, numeroExibicao: v.numeroExibicao, lojaId: v.lojaId },
          aDevolver,
          dados.clienteValeId,
        )
      : null;
  // F4-B17 (ERP 14.10): o estorno financeiro, com `financeiro.integracao_ligada`: as parcelas a prazo canceladas, o
  // cartão não pago cancelado (ou a conta a pagar à adquirente) e o que o cliente levou de volta saindo da conta da
  // forma de devolução. A pendência recusa com 422 e a transação inteira volta (quem cancela corrige o cadastro).
  const financeiro = await aplicarEstornoDaVenda(tx, v.id, {
    canal: 'erp',
    origem: deps.origem,
    formaDevolucao: forma,
    contaDevolucaoId,
  });
  const devolucao = forma ? ROTULOS_FORMA_DEVOLUCAO_CANCELAMENTO[forma] : null;
  await deps.auditoria.registrar(tx, deps.origem, {
    acao: 'cancelar',
    entidade: 'vendas',
    registroId: v.id,
    localizacao: LOCALIZACAO_VENDAS,
    lojaId: v.lojaId,
    descricao:
      `${v.baixaInterna ? 'Baixa interna' : 'Venda'} ${v.numeroExibicao} de ${reais(v.total)} ` +
      `${v.canal === 'erp' ? 'do ERP' : `do ${caixaTexto(v.numeroCaixa)}`} cancelada no ERP` +
      `${v.baixaInterna ? ', a mercadoria volta ao estoque e não há dinheiro a devolver' : ''}` +
      `${dec(v.valorVale).gt(0) ? `, ${reais(v.valorVale)} voltam ao vale` : ''}` +
      `${dec(v.valorValeCancelado).gt(0) ? `, ${reais(v.valorValeCancelado)} pagos com vale já cancelado entram na devolução` : ''}` +
      `${dec(v.valorAPrazo).gt(0) ? `, ${reais(v.valorAPrazo)} a prazo não recebidos (nada a devolver deles)` : ''}` +
      `${devolucao ? `, devolução ao cliente${dec(v.valorVale).gt(0) || dec(v.valorValeCancelado).gt(0) || dec(v.valorAPrazo).gt(0) ? ` de ${reais(aDevolver)}` : ''}: ${devolucao}` : ''}` +
      `${valeEmitido ? ` ${valeEmitido.codigo}` : ''}` +
      `: ${dados.motivo}`,
    antes: { status: v.status },
    depois: {
      status: 'cancelada',
      cancelamento_origem: 'erp',
      motivo_cancelamento: dados.motivo,
      forma_devolucao: forma,
      // F4-B17: a conta escolhida para o dinheiro do cofre (o retroativo a lê; sem ela, a padrão).
      ...(contaDevolucaoId ? { conta_corrente_devolucao_id: contaDevolucaoId } : {}),
      // D215: o que voltou ao vale e o que foi devolvido ao cliente fora dele (sem isso, o registro diria que o
      // cliente recebeu o total e também o vale).
      valor_volta_ao_vale: v.valorVale,
      valor_a_devolver: aDevolver,
      // F3-B50: a parte paga com vale já cancelado, que não voltou a ele e está no valor a devolver.
      ...(dec(v.valorValeCancelado).gt(0) ? { valor_vale_cancelado: v.valorValeCancelado } : {}),
      // F3-B57: a parte a prazo da venda do ERP, que não foi recebida (as parcelas a Fase 4 cancela, sem devolução).
      ...(dec(v.valorAPrazo).gt(0) ? { valor_a_prazo: v.valorAPrazo } : {}),
      ...(vales.estornados ? { vales_estornados: vales.estornados } : {}),
      // O vale da devolução (D230): o id e o código, nunca os dígitos de conferência.
      ...(valeEmitido ? { vale_emitido: { vale_id: valeEmitido.id, codigo: valeEmitido.codigo } } : {}),
      ...(vales.pendentesFechados ? { vales_pendentes_fechados: vales.pendentesFechados } : {}),
      devolve_vazios: devolveVazios,
      movimentos_estoque: doc.movimentos.length,
      compensacoes: doc.compensacoes.length,
      ...(doc.comodato.lancados ? { comodato_estornado: doc.comodato.lancados } : {}),
      ...(misturadaFechada ? { baixa_interna_misturada_fechada: true } : {}),
      // F3-B52b: a baixa interna não teve pagamento de cliente (sem forma nem valor a devolver).
      ...(v.baixaInterna ? { baixa_interna: true } : {}),
      avisos_confirmados: avisos.filter((a) => a.exigeConfirmacao).map((a) => a.codigo),
      // F4-B17: com a integração ligada, o que o estorno lançou; desligada, o que fica para o retroativo (F4-B19) ler.
      ...(financeiro.situacao === 'desligada'
        ? {
            pendente_fase_4: {
              forma_devolucao: forma,
              valor: forma ? aDevolver : null,
              pagamentos_estornados: estornados.map((p) => ({
                pagamento_venda_id: p.id,
                forma: p.descricao_forma,
                tipo_forma: p.tipo_forma,
                valor: p.valor,
              })),
            },
          }
        : resumoEstornoDaVenda(financeiro)),
    },
  });
  return {
    vendaId: v.id,
    movimentos: doc.movimentos.length,
    compensacoes: doc.compensacoes.length,
    valeEmitido,
  };
}

/** A forma de devolução gravada na auditoria do cancelamento pelo ERP (para o detalhe da venda), ou `null`. */
export async function formaDevolucaoGravada(
  db: DbEmpresa,
  vendaId: string,
): Promise<FormaDevolucaoCancelamento | null> {
  const { rows } = await db.execute<{ forma: string | null }>(sql`
    select a.depois ->> 'forma_devolucao' as forma from auditoria a
     where a.entidade = 'vendas' and a.registro_id = ${vendaId} and a.acao = 'cancelar' and a.origem = 'erp'
     order by a.ocorrido_em desc, a.id desc
     limit 1`);
  const forma = rows[0]?.forma ?? null;
  return forma && (FORMAS_DEVOLUCAO_CANCELAMENTO as readonly string[]).includes(forma)
    ? (forma as FormaDevolucaoCancelamento)
    : null;
}
