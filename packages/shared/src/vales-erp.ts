/**
 * Vales, trocas e alertas no ERP (ERP 15.4.3, 15.4.4; Fase 3, F3-B50; D88, D224, D230, D231; README da API › decisão
 * 274, do ERP › decisão 121):
 *
 * - **Vendas › Vales** (`/vendas/vales`, `vendas.ver`): a listagem com a situação derivada pela D88 (F3-Q17: o vale
 *   vencido com saldo continua com o saldo registrado, a nuvem não vence nada sozinha), o detalhe com o extrato de
 *   `movimentos_vale`, as reservas dos caixas online e os alertas; **nenhuma** resposta leva o `conferencia_hash`
 *   (D214), só se o vale tem a conferência;
 * - **cancelar** (`POST /vales/:id/cancelar`) e **liberar reserva** (`POST /vales/:id/liberar-reserva`), com
 *   `vendas.cancelar` e o motivo, como o cancelamento da venda (ERP 15.4.4);
 * - o **"Ciente"** dos alertas de vale e de troca (D231: de quem pode cancelar venda), na tela do vale e na venda;
 * - a **troca** no detalhe da venda (o bloco "Trocas") e na página própria (o link da Auditoria);
 * - o **vale emitido no cancelamento** da venda pelo ERP (D230): os 4 dígitos voltam uma única vez na resposta.
 */
import { z } from 'zod';
import {
  ALERTA_ORCAMENTO_CANCELADO_CONVERTIDO,
  ALERTA_ORCAMENTO_CONVERTIDO_DUAS_VEZES,
  ALERTA_ORCAMENTO_DESCONHECIDO,
  ALERTAS_ORCAMENTO_VENDA,
} from './orcamentos.js';
import { paginacaoQuerySchema } from './paginacao.js';
import {
  ALERTA_CANCELAMENTO_DE_VENDA_COM_TROCA,
  ALERTA_TROCA_ACIMA_DO_VENDIDO,
  ALERTA_TROCA_COM_CASCO,
  ALERTA_TROCA_DE_VENDA_CANCELADA,
  ALERTA_TROCA_ORIGEM_DESCONHECIDA,
  ALERTA_TROCA_SEM_ORIGEM_EM_DINHEIRO,
  ALERTA_VALE_DESCONHECIDO,
  ALERTA_VALE_INVALIDO_UTILIZADO,
  ALERTA_VALE_SALDO_NEGATIVO,
} from './vales.js';

const vazioIndefinido = (v: unknown) => (v === '' ? undefined : v);
const uuidOpcional = z.preprocess(vazioIndefinido, z.uuid().optional());
const data = z.iso.date('Data inválida').optional();

// ---------------------------------------------------------------------------------------------------------------
// Rótulos

export const ROTULOS_TIPO_VALE: Record<string, string> = {
  vale_troca: 'Vale-troca',
  vale_compra: 'Vale-compra',
};

/** De onde o vale veio (`vales.origem_tipo`): a troca, a emissão avulsa (inclusive os cascos devolvidos) ou a venda. */
export const ROTULOS_ORIGEM_VALE: Record<string, string> = {
  troca: 'Troca',
  manual: 'Emissão avulsa',
  venda: 'Cancelamento de venda',
};

export const ROTULOS_MOVIMENTO_VALE: Record<string, string> = {
  emissao: 'Emissão',
  utilizacao: 'Utilização',
  estorno_utilizacao: 'Estorno da utilização',
  cancelamento: 'Cancelamento',
  expiracao: 'Expiração',
  ajuste: 'Ajuste',
};

export const ROTULOS_STATUS_RESERVA_VALE: Record<string, string> = {
  ativa: 'Ativa',
  consumida: 'Consumida',
  liberada: 'Liberada',
  expirada: 'Expirada',
};

export const ROTULOS_RESOLUCAO_TROCA: Record<string, string> = {
  troca_imediata: 'Troca imediata (vale usado na venda nova)',
  vale_troca: 'Vale-troca',
  dinheiro: 'Dinheiro',
};

export const ROTULOS_DESTINO_ITEM_TROCA: Record<string, string> = {
  estoque: 'Volta ao estoque',
  avaria: 'Avaria',
};

// ---------------------------------------------------------------------------------------------------------------
// Situação derivada (D88 = F3-Q17)

/**
 * A situação que a tela mostra, derivada do status gravado, do saldo e da validade (D88): `vencido` é o vale ainda com
 * saldo depois da validade (o saldo continua registrado e o supervisor pode liberar no caixa); `saldo_negativo` é o
 * vale usado acima do que valia em dois caixas sem internet (D89), com o alerta crítico. Os demais são o status. A
 * conta é uma só, a da API em SQL (`situacaoValeSql`: cancelado vence tudo; saldo abaixo de zero; zero = utilizado; com
 * saldo, vencido pela data local da loja de emissão), coberta pela integração (`vales-erp.test.ts`); o ERP mostra a
 * situação que a API manda.
 */
export const SITUACOES_VALE = ['ativo', 'vencido', 'utilizado', 'saldo_negativo', 'cancelado'] as const;
export type SituacaoVale = (typeof SITUACOES_VALE)[number];
export const ROTULOS_SITUACAO_VALE: Record<SituacaoVale, string> = {
  ativo: 'Ativo',
  vencido: 'Vencido com saldo',
  utilizado: 'Utilizado',
  saldo_negativo: 'Saldo negativo',
  cancelado: 'Cancelado',
};

// ---------------------------------------------------------------------------------------------------------------
// Listagem e detalhe

export const SITUACOES_FILTRO_VALE = ['todas', ...SITUACOES_VALE] as const;
export const ORDENACOES_VALES = [
  'emissao',
  'codigo',
  'cliente',
  'loja',
  'valor',
  'saldo',
  'validade',
  'situacao',
] as const;

/** `GET /vales` (`vendas.ver`): as lojas permitidas pela loja de emissão. */
export const filtroValesSchema = paginacaoQuerySchema.extend({
  /** O código lido ou digitado (`VC…`, com ou sem as letras em maiúsculas) ou um pedaço dos dígitos. */
  codigo: z.preprocess(vazioIndefinido, z.string().trim().max(20).optional()),
  clienteId: uuidOpcional,
  /** Nome ou CPF/CNPJ do cliente. */
  cliente: z.preprocess(vazioIndefinido, z.string().trim().max(120).optional()),
  lojaId: uuidOpcional,
  tipo: z.preprocess(vazioIndefinido, z.enum(['vale_troca', 'vale_compra']).optional()),
  situacao: z.preprocess(vazioIndefinido, z.enum(SITUACOES_FILTRO_VALE).default('todas')),
  /** Pela data de emissão (o dia no fuso da loja de emissão). */
  dataInicial: data,
  dataFinal: data,
});
export type FiltroVales = z.infer<typeof filtroValesSchema>;

export interface ValeResumo {
  id: string;
  codigo: string;
  tipo: string;
  origemTipo: string;
  pessoaId: string | null;
  pessoaNome: string | null;
  lojaId: string;
  lojaCodigo: number;
  lojaNome: string;
  /** O número do caixa do código (00 = o vale emitido pelo ERP ou renumerado pela nuvem). */
  numeroCaixa: number;
  valorOriginal: string;
  saldo: string;
  validade: string;
  status: string;
  situacao: SituacaoVale;
  emitidoEm: string;
}

export interface PaginaVales {
  itens: ValeResumo[];
  total: number;
  pagina: number;
  tamanho: number | 'todos';
  /** O saldo somado dos vales do filtro que ainda valem (ativos e vencidos com saldo): o que a empresa deve em vale. */
  totais: { quantidade: number; saldoEmAberto: string };
}

export interface MovimentoValeDetalhe {
  id: string;
  tipo: string;
  valor: string;
  /** O saldo depois deste movimento, na ordem do extrato (`ocorrido_em`, id). */
  saldoApos: string;
  ocorridoEm: string;
  vendaId: string | null;
  vendaNumero: string | null;
  trocaId: string | null;
  /** O caixa que fez o movimento (`Cx 02`), ou `null` no do ERP. */
  numeroCaixa: number | null;
  lojaNome: string | null;
  usuarioNome: string | null;
}

export interface ReservaValeDetalhe {
  id: string;
  valor: string;
  status: string;
  numeroCaixa: number | null;
  lojaNome: string | null;
  terminalDescricao: string | null;
  vendaId: string;
  pagamentoVendaId: string;
  criadaEm: string;
  expiraEm: string;
  /** O caixa gravou o pagamento (a reserva vale até `pdv.dias_max_offline` dias, D35). */
  emUsoDesde: string | null;
}

/** Um alerta aberto (ou o histórico) mostrado na tela do vale ou da venda, com o "Ciente". */
export interface AlertaVendasErp {
  id: string;
  tipo: string;
  severidade: string;
  titulo: string;
  mensagem: string | null;
  lojaNome: string | null;
  criadoEm: string;
  resolvidoEm: string | null;
  resolvidoPorNome: string | null;
  resolucao: string | null;
  /**
   * A pessoa do alerta (`dados.pessoa_id`), para o link ao cadastro: hoje, o `LIMITE_CREDITO_EXCEDIDO` (F4-B24).
   * Ausente ou nulo nos outros.
   */
  pessoa?: { id: string; nome: string | null } | null;
  /** As vendas citadas no alerta (`dados.vendas`), para o link a cada uma: hoje, o `LIMITE_CREDITO_EXCEDIDO`. */
  vendas?: { id: string; numeroExibicao: string | null }[];
  /**
   * O recebimento de crediário do alerta (F4-B25: o `RECEBIMENTO_CREDIARIO_A_MAIOR`, o `_DIVERGENTE`, o
   * `_CANCELADO_CONFERIR` do F4-B25b e o `FINANCEIRO_PENDENTE` do recebimento, pelo `dados.recebimento_id`), com a
   * sessão de caixa em que ele aconteceu (o link à conferência dela; no `_CANCELADO_CONFERIR`, a sessão do
   * cancelamento, de onde o dinheiro saiu) e o excedente que virou crédito do cliente (nulo no pendente, no divergente e
   * no cancelado). Ausente nos outros.
   */
  recebimento?: { id: string; sessaoCaixaId: string | null; excedente: string | null } | null;
}

export interface ValeDetalhe extends ValeResumo {
  terminalEmissaoId: string | null;
  terminalEmissaoDescricao: string | null;
  emitidoPorNome: string | null;
  /** A troca ou a venda de origem (`origem_id`, polimórfica). */
  origemId: string | null;
  /** O número da venda de origem (no vale do cancelamento) ou da venda da troca, para o link. */
  origemVendaId: string | null;
  origemVendaNumero: string | null;
  /** O vale foi emitido com os 4 dígitos de conferência (D96); os dígitos e o resumo nunca saem da nuvem. */
  comConferencia: boolean;
  canceladoEm: string | null;
  canceladoPorNome: string | null;
  motivoCancelamento: string | null;
  /** O que as reservas ativas dos caixas online prendem do saldo (SYNC 14.4). */
  reservado: string;
  /**
   * A loja de emissão está nas lojas permitidas de quem vê: só então cancela o vale e libera reserva. O detalhe também
   * abre para quem tem a loja de um alerta do vale ou de um caixa que o usou (o vale vale em qualquer loja; README da
   * API › decisão 274), só para ver e dar o "Ciente".
   */
  lojaEmissaoPermitida: boolean;
  movimentos: MovimentoValeDetalhe[];
  /** As reservas ativas e as 20 últimas encerradas, mais novas primeiro. */
  reservas: ReservaValeDetalhe[];
  /** Os alertas do vale (abertos primeiro, depois os 20 últimos fechados). */
  alertas: AlertaVendasErp[];
}

/** O `VALE_DESCONHECIDO` aberto (aviso): o caixa usou um vale que a nuvem ainda não tem; o "Ciente" na tela de Vales. */
export interface AlertaValeDesconhecido extends AlertaVendasErp {
  valeId: string | null;
  valor: string | null;
  numeroCaixa: number | null;
}

// ---------------------------------------------------------------------------------------------------------------
// Ações

export const MOTIVO_ACAO_VALE_MIN = 15;
export const MOTIVO_ACAO_VALE_MAX = 255;

const motivo = z
  .string('Informe o motivo')
  .trim()
  .min(
    MOTIVO_ACAO_VALE_MIN,
    `Informe o motivo com ${MOTIVO_ACAO_VALE_MIN} a ${MOTIVO_ACAO_VALE_MAX} caracteres`,
  )
  .max(
    MOTIVO_ACAO_VALE_MAX,
    `Informe o motivo com ${MOTIVO_ACAO_VALE_MIN} a ${MOTIVO_ACAO_VALE_MAX} caracteres`,
  );

/** `POST /vales/:id/cancelar` (`vendas.cancelar`): o motivo de 15 a 255, como o do cancelamento da venda. */
export const cancelarValeSchema = z.object({ motivo });
export type CancelarVale = z.infer<typeof cancelarValeSchema>;
export type CancelarValeEntrada = z.input<typeof cancelarValeSchema>;

/** `POST /vales/:id/liberar-reserva` (`vendas.cancelar`): a reserva ativa (presa por um caixa parado) e o motivo. */
export const liberarReservaValeSchema = z.object({ reservaId: z.uuid('Reserva inválida'), motivo });
export type LiberarReservaVale = z.infer<typeof liberarReservaValeSchema>;
export type LiberarReservaValeEntrada = z.input<typeof liberarReservaValeSchema>;

/** O "Ciente" de um alerta de vale ou de troca (`vendas.cancelar`, D231): o que foi conferido. */
export const cienteAlertaSchema = z.object({
  resolucao: z.string('Diga o que foi conferido').trim().min(3, 'Diga o que foi conferido').max(255),
});
export type CienteAlerta = z.infer<typeof cienteAlertaSchema>;
export type CienteAlertaEntrada = z.input<typeof cienteAlertaSchema>;

// ---------------------------------------------------------------------------------------------------------------
// Alertas no ERP (D231)

/** Os alertas de vale (gravados com `entidade = 'vales'`, salvo o desconhecido, que não tem vale). */
export const ALERTAS_VALE = [
  ALERTA_VALE_SALDO_NEGATIVO,
  ALERTA_VALE_INVALIDO_UTILIZADO,
  ALERTA_VALE_DESCONHECIDO,
] as const;

/** Os alertas de troca (`entidade = 'trocas'`), avisos no detalhe da venda, fora do painel (D231). */
export const ALERTAS_TROCA = [
  ALERTA_TROCA_ACIMA_DO_VENDIDO,
  ALERTA_TROCA_COM_CASCO,
  ALERTA_TROCA_ORIGEM_DESCONHECIDA,
  ALERTA_TROCA_DE_VENDA_CANCELADA,
  ALERTA_TROCA_SEM_ORIGEM_EM_DINHEIRO,
] as const;

/**
 * Crítico (F3-B51; D233): a venda do caixa pagou com uma forma de baixa interna (`consumo_interno`) junto com outra
 * forma, ou com o `tipo_forma` do pagamento diferente do cadastro da forma. A nuvem nunca recusa (Padrões da Fase 3):
 * a venda entra como venda comum (estoque `VENDA_PDV`, nos relatórios de venda) e o ERP confere. Um por venda
 * (`baixa_interna_misturada:<venda_id>`, `entidade = 'vendas'`); fecha com o cancelamento da venda (pelo caixa ou
 * pelo ERP) ou pelo "Ciente".
 */
export const ALERTA_BAIXA_INTERNA_MISTURADA = 'BAIXA_INTERNA_MISTURADA';

/**
 * Crítico (F4-B15b; ERP 14.10; SYNC 10.2): a venda foi aceita e o estoque saiu, mas o financeiro dela não foi gerado
 * (a forma sem conta corrente ou sem plano, o plano inativo, a "Caixa – loja" ausente, a recusa do núcleo; as
 * pendências em `dados.pendencias`). Um por venda (`financeiro_pendente:<venda_id>`, `entidade = 'vendas'`), com o link
 * à venda no Dashboard; fecha sozinho quando o reprocessamento gera o financeiro dela (F4-B19). Sem "Ciente": o que
 * resolve é corrigir o cadastro e gerar as contas. Desde o F4-B16, também o do caixa, na sessão (`entidade =
 * 'sessoes_caixa'`, o link à conferência dela): um para a consolidação (`financeiro_pendente_sessao:<sessão>`) e um por
 * movimento da gaveta (`financeiro_pendente_movimento:<movimento>`, a abertura, a sangria, o reforço), que fecham quando
 * uma aplicação seguinte gera (a venda atrasada da sessão, o retroativo). Desde o F4-B18, também o da quebra/sobra do
 * fechamento, na sessão (`financeiro_pendente_quebra:<fechamento>`, o `fechamento_caixa_id` em `dados`), que a
 * conferência ou o retroativo fecham.
 */
export const ALERTA_FINANCEIRO_PENDENTE = 'FINANCEIRO_PENDENTE';

/**
 * Aviso ou informação (F4-B24; SYNC 14.3; F4-Q2 = D9): depois de aplicar uma venda com pagamento nas formas de crédito
 * (a prazo, crédito de funcionário, boleto), o saldo em aberto do cliente (`saldos_credito_pessoas`) passou do limite
 * efetivo dele (`pessoas.limite_compras ?? financeiro.limite_credito_padrao`). A nuvem **nunca recusa** a venda: o ERP
 * decide (cobrar, ajustar o limite, bloquear o crédito). **Um aberto por pessoa** (`limite_credito_excedido:<pessoa>`,
 * `entidade = 'pessoas'`), com as vendas envolvidas em `dados.vendas` (o terminal, se houve a liberação `limite_credito`
 * e se havia reserva online); `info` quando todas vieram com a liberação (ou com a confirmação do ERP), `aviso` quando
 * alguma não veio (a corrida dos caixas offline). Fecha sozinho quando o saldo volta para dentro do limite (o
 * recálculo do crédito, ou o limite da pessoa aumentado no cadastro). Sem "Ciente".
 */
export const ALERTA_LIMITE_CREDITO_EXCEDIDO = 'LIMITE_CREDITO_EXCEDIDO';

/** A chave de deduplicação do `LIMITE_CREDITO_EXCEDIDO` (um aberto por pessoa). */
export const chaveLimiteCreditoExcedido = (pessoaId: string) =>
  `limite_credito_excedido:${pessoaId.toLowerCase()}`;

/**
 * Aviso (F4-B25; SYNC 9.25; F4-Q10 = D303): o recebimento de crediário do caixa pagou **mais** do que as parcelas ainda
 * deviam na nuvem (dois caixas offline receberam a mesma parcela; a parcela foi quitada no escritório antes de o evento
 * chegar; a parcela é desconhecida, cancelada, renegociada ou de outra pessoa). A nuvem **nunca recusa** (P6): baixa até
 * o saldo de cada parcela e o que passa dele (`recebimentos_crediario.excedente`) vira o crédito do cliente (a conta a
 * pagar `credito_cliente`, que a compensação abate depois). Um por recebimento (`recebimento_a_maior:<recebimento>`,
 * `entidade = 'recebimentos_crediario'`), com a pessoa, o excedente e as parcelas em `dados`; fecha pelo "Ciente".
 */
export const ALERTA_RECEBIMENTO_CREDIARIO_A_MAIOR = 'RECEBIMENTO_CREDIARIO_A_MAIOR';

/**
 * Informação (F4-B25; SYNC 9.25; D314): os juros ou a multa que o caixa cobrou num recebimento de crediário diferem dos
 * que a nuvem sugeriria no mesmo dia (o `jurosMulta` com as baixas de agora), ou o saldo em aberto que o caixa via
 * (`saldo_local_antes`) difere do da nuvem (o espelho do crédito velho no caixa offline). **Não muda nada**: as baixas
 * seguem o que o caixa calculou e imprimiu no recibo (padrão até a confirmação do dono, D314). Um por recebimento
 * (`recebimento_divergente:<recebimento>`, `entidade = 'recebimentos_crediario'`), com as diferenças em `dados`; fecha
 * pelo "Ciente".
 */
export const ALERTA_RECEBIMENTO_CREDIARIO_DIVERGENTE = 'RECEBIMENTO_CREDIARIO_DIVERGENTE';

/**
 * Aviso (F4-B25b; SYNC 9.25; PDV 16.13 item 10): o cancelamento de um recebimento de crediário do caixa foi aceito e
 * deixou algo para o escritório conferir (`dados.itens`, cada um com o `motivo`): a sessão do cancelamento já estava
 * fechada na nuvem quando ele chegou (`sessao_fechada`: o fechamento ou a conferência dela não o contaram), o crédito do
 * excedente já tinha sido usado numa compensação (`credito_usado`: a nuvem não o cancela), a adquirente já tinha pago
 * parte da conta do cartão (`cartao_recebido`: ela desconta o estorno no repasse). O crédito do cliente que a venda a
 * prazo cancelada antes gerou com o recebimento (D315) é do recebimento e cai junto (usado, `credito_usado`). A nuvem
 * **nunca recusa** o cancelamento (P6): estorna o que dá e avisa. Um por recebimento (`recebimento_cancelado_conferir:<id>`,
 * `entidade = 'recebimentos_crediario'`), com a pessoa, a sessão do recebimento e a do cancelamento em `dados`; o
 * segundo cancelamento do financeiro (o retroativo) junta os itens novos ao aviso aberto. Fecha pelo "Ciente".
 */
export const ALERTA_RECEBIMENTO_CREDIARIO_CANCELADO_CONFERIR = 'RECEBIMENTO_CREDIARIO_CANCELADO_CONFERIR';

/** Os alertas do recebimento de crediário no caixa (F4-B25), avisos da pessoa e do Dashboard, fora do painel de críticos. */
export const ALERTAS_RECEBIMENTO_CREDIARIO = [
  ALERTA_RECEBIMENTO_CREDIARIO_A_MAIOR,
  ALERTA_RECEBIMENTO_CREDIARIO_DIVERGENTE,
  ALERTA_RECEBIMENTO_CREDIARIO_CANCELADO_CONFERIR,
] as const;

/** A chave de deduplicação do `RECEBIMENTO_CREDIARIO_A_MAIOR` (um por recebimento). */
export const chaveRecebimentoAMaior = (recebimentoId: string) =>
  `recebimento_a_maior:${recebimentoId.toLowerCase()}`;

/** A chave de deduplicação do `RECEBIMENTO_CREDIARIO_DIVERGENTE` (um por recebimento). */
export const chaveRecebimentoDivergente = (recebimentoId: string) =>
  `recebimento_divergente:${recebimentoId.toLowerCase()}`;

/** A chave de deduplicação do `RECEBIMENTO_CREDIARIO_CANCELADO_CONFERIR` (um por recebimento). */
export const chaveRecebimentoCanceladoConferir = (recebimentoId: string) =>
  `recebimento_cancelado_conferir:${recebimentoId.toLowerCase()}`;

/**
 * Os críticos de Vendas no painel do Dashboard (D231): para quem tem `vendas.ver`, com o link ao vale ou à venda. Os
 * dos terminais continuam com `terminais.ver`. Desde o F3-B51 (D233), também a baixa interna misturada; desde o F3-B60,
 * o orçamento convertido duas vezes (o link à segunda venda); desde o F4-B15b, o financeiro pendente da venda.
 */
export const ALERTAS_PAINEL_VENDAS = [
  ALERTA_VALE_SALDO_NEGATIVO,
  ALERTA_VALE_INVALIDO_UTILIZADO,
  ALERTA_CANCELAMENTO_DE_VENDA_COM_TROCA,
  ALERTA_BAIXA_INTERNA_MISTURADA,
  ALERTA_ORCAMENTO_CONVERTIDO_DUAS_VEZES,
  ALERTA_FINANCEIRO_PENDENTE,
] as const;

/**
 * Os alertas que o "Ciente" de Vendas fecha (`vendas.cancelar`): os de vale, os de troca, o da venda trocada cancelada,
 * o da baixa interna misturada (F3-B51), os de orçamento da venda (F3-B60) e os do recebimento de crediário no caixa
 * (F4-B25: o escritório conferiu o crédito do cliente ou a diferença dos juros).
 */
export const ALERTAS_CIENTE_VENDAS: readonly string[] = [
  ...ALERTAS_VALE,
  ...ALERTAS_TROCA,
  ALERTA_CANCELAMENTO_DE_VENDA_COM_TROCA,
  ALERTA_BAIXA_INTERNA_MISTURADA,
  ...ALERTAS_ORCAMENTO_VENDA,
  ...ALERTAS_RECEBIMENTO_CREDIARIO,
];

/**
 * Os alertas que o detalhe da venda mostra: os do "Ciente" e o `FINANCEIRO_PENDENTE` (F4-B15b), que não tem "Ciente"
 * (fecha quando o financeiro da venda é gerado). O `LIMITE_CREDITO_EXCEDIDO` (F4-B24) também aparece no detalhe da
 * venda citada nele, mas é da pessoa (`entidade = 'pessoas'`): a API o procura pelas `dados.vendas`.
 */
export const ALERTAS_DA_VENDA: readonly string[] = [...ALERTAS_CIENTE_VENDAS, ALERTA_FINANCEIRO_PENDENTE];

export const NOMES_ALERTA_VENDAS: Record<string, string> = {
  [ALERTA_VALE_SALDO_NEGATIVO]: 'Vale com saldo negativo',
  [ALERTA_VALE_INVALIDO_UTILIZADO]: 'Vale cancelado ou vencido usado',
  [ALERTA_VALE_DESCONHECIDO]: 'Vale ainda desconhecido usado',
  [ALERTA_CANCELAMENTO_DE_VENDA_COM_TROCA]: 'Venda trocada cancelada no caixa',
  [ALERTA_BAIXA_INTERNA_MISTURADA]: 'Baixa interna misturada com outra forma',
  [ALERTA_TROCA_ACIMA_DO_VENDIDO]: 'Troca acima do vendido',
  [ALERTA_TROCA_COM_CASCO]: 'Casco devolvido pela troca',
  [ALERTA_TROCA_ORIGEM_DESCONHECIDA]: 'Troca de venda ainda desconhecida',
  [ALERTA_TROCA_DE_VENDA_CANCELADA]: 'Troca de venda cancelada',
  [ALERTA_TROCA_SEM_ORIGEM_EM_DINHEIRO]: 'Troca sem cupom devolvida em dinheiro',
  [ALERTA_ORCAMENTO_CONVERTIDO_DUAS_VEZES]: 'Orçamento convertido em duas vendas',
  [ALERTA_ORCAMENTO_CANCELADO_CONVERTIDO]: 'Orçamento cancelado ou excluído convertido no caixa',
  [ALERTA_ORCAMENTO_DESCONHECIDO]: 'Venda com orçamento desconhecido',
  [ALERTA_FINANCEIRO_PENDENTE]: 'Financeiro pendente (venda, caixa ou recebimento)',
  [ALERTA_LIMITE_CREDITO_EXCEDIDO]: 'Cliente acima do limite de crédito',
  [ALERTA_RECEBIMENTO_CREDIARIO_A_MAIOR]: 'Recebimento de crediário a maior',
  [ALERTA_RECEBIMENTO_CREDIARIO_DIVERGENTE]: 'Juros ou saldo do recebimento diferentes',
  [ALERTA_RECEBIMENTO_CREDIARIO_CANCELADO_CONFERIR]: 'Recebimento de crediário cancelado para conferir',
};

// ---------------------------------------------------------------------------------------------------------------
// Troca (bloco "Trocas" da venda e a página da troca)

export interface ItemTrocaDetalhe {
  id: string;
  sequencia: number;
  produtoId: string;
  produtoCodigo: number | null;
  produtoNome: string;
  quantidade: string;
  valorUnitario: string;
  valorTotal: string;
  destino: string;
  motivo: string | null;
}

export interface TrocaDetalhe {
  id: string;
  codigo: number | null;
  origem: string;
  status: string;
  lojaId: string;
  lojaNome: string;
  numeroCaixa: number;
  ocorridaEm: string;
  vendaOrigemId: string | null;
  vendaOrigemNumero: string | null;
  semVendaOrigem: boolean;
  /** A venda nova paga com o vale da troca imediata (SYNC 9.16). */
  vendaNovaId: string | null;
  vendaNovaNumero: string | null;
  clienteId: string | null;
  clienteNome: string | null;
  operadorNome: string | null;
  autorizadoPorNome: string | null;
  motivo: string;
  resolucao: string;
  valorTotal: string;
  /**
   * Na devolução feita no ERP de venda do ERP com parte a prazo (README da API › decisão 287): o que ela abateu do a
   * prazo (não voltou ao cliente). Ausente ou nulo: nada abatido (a troca do caixa, a venda sem a prazo).
   */
  valorAPrazoAbatido?: string | null;
  valeId: string | null;
  valeCodigo: string | null;
  canceladaEm: string | null;
  motivoCancelamento: string | null;
  itens: ItemTrocaDetalhe[];
  /** Os alertas da troca (avisos, D231), abertos primeiro. */
  alertas: AlertaVendasErp[];
}

/**
 * O que a venda ganha no detalhe com o F3-B50: as trocas em que ela é a origem ou a venda nova, e os alertas da venda
 * (o `CANCELAMENTO_DE_VENDA_COM_TROCA`, crítico, com o "Ciente").
 */
export interface TrocasDaVenda {
  trocas: TrocaDetalhe[];
  alertas: AlertaVendasErp[];
}

// ---------------------------------------------------------------------------------------------------------------
// O vale emitido no cancelamento pelo ERP (D230)

/**
 * O vale emitido pelo ERP na devolução do cancelamento (caixa 00): os 4 dígitos (`conferencia`, nulos quando a loja
 * não exige a conferência) voltam **só nesta resposta**, para o vale impresso pelo navegador; nunca vão a log, à
 * auditoria nem a outra consulta. Fechou sem imprimir: cancela-se o vale e emite-se um avulso no caixa.
 */
export interface ValeEmitidoErp {
  id: string;
  codigo: string;
  valor: string;
  validade: string;
  conferencia: string | null;
  lojaNome: string;
  pessoaNome: string | null;
  emitidoEm: string;
  /** `vendas.vale_frase_bloqueio` da loja ("Não é válido como dinheiro"), impressa no vale como no do caixa. */
  fraseBloqueio: string | null;
  /** `vendas.vale_rodape` da loja, impresso no pé do vale como no do caixa; `null` sem texto. */
  rodape: string | null;
  /**
   * O tipo do vale (F3-B59): o `vale_troca` da devolução no ERP imprime "VALE-TROCA"; sem o campo (o vale do
   * cancelamento, F3-B50), o vale-compra.
   */
  tipo?: 'vale_troca' | 'vale_compra';
}

/** Os cascos em comodato de uma pessoa (F3-B39) e o extrato (`GET /pessoas/:id/comodato`, `pessoas.ver`). */
export interface ComodatoPessoa {
  saldos: Array<{ produtoId: string; produtoCodigo: number | null; produtoNome: string; quantidade: string }>;
  movimentos: Array<{
    id: string;
    ocorridoEm: string;
    tipo: string;
    produtoNome: string;
    quantidade: string;
    lojaNome: string;
    documentoTipo: string;
    /** A venda do empréstimo ou do estorno (para o link), ou `null` na devolução avulsa. */
    vendaId: string | null;
    vendaNumero: string | null;
    numeroCaixa: number | null;
    operadorNome: string | null;
  }>;
}

export const ROTULOS_MOVIMENTO_COMODATO: Record<string, string> = {
  emprestimo: 'Empréstimo na venda',
  baixa: 'Devolução no caixa',
  estorno_emprestimo: 'Cancelamento da venda',
};
