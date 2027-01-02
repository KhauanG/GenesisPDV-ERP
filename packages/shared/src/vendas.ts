/**
 * Consultas só de leitura das vendas e do caixa do PDV no ERP (Fase 1C, bloco C12): Vendas (ERP 15.4, sem a venda
 * ERP, o cancelamento pelo ERP e a devolução, que são da Fase 3), Reforço e abertura (15.2), Sangria (15.3) e
 * Fechamento de caixa (14.9; a conferência `fechamentos_caixa.conferir` entrou na Fase 3, F3-B9; a quebra/sobra no
 * financeiro é da Fase 4). Tudo nasce no PDV e chega pelos eventos `venda.*` e `caixa.*` (SYNC 9.3–9.9); as datas
 * filtram pelo **dia operacional** (D7) gravado pelo caixa.
 *
 * Loja de treino (dono, O10): `lojas.treino` marca a loja "Treino" dentro da empresa real. As consultas e o dashboard
 * deixam essas lojas de fora por padrão (`treino = 'excluir'`); escolher a loja no filtro mostra a loja escolhida
 * mesmo que seja de treino.
 */
import { z } from 'zod';
import { dataOpcionalValida, textoOpcional, vazioParaNulo } from './campos.js';
import { dec, decTexto, type Valor } from './decimal.js';
import { paginacaoQuerySchema } from './paginacao.js';
import { normalizarCnpj, somenteDigitos, validarCnpj, validarCpf } from './validadores.js';
import type { AlertaVendasErp, TrocaDetalhe, ValeEmitidoErp } from './vales-erp.js';
import {
  CANAIS_VENDA,
  MOTIVO_CANCELAMENTO_VENDA_MAX,
  MOTIVO_CANCELAMENTO_VENDA_MIN,
} from './sync/eventos.js';

// Data de calendário de verdade (`2026-02-31` não passa): a consulta faz `::date` no PostgreSQL, que recusaria a data
// impossível com erro interno (500) em vez da validação (422).
const data = z.iso.date('Data inválida').optional();
const vazioIndefinido = (v: unknown) => (v === '' ? undefined : v);
const uuidOpcional = z.preprocess(vazioIndefinido, z.uuid().optional());

/**
 * Dia operacional (`AAAA-MM-DD`, D7) do instante `agora`: a data e a hora locais no `fuso` menos a hora de corte
 * (`HH:MM`, `geral.dia_operacional_hora_corte`), a mesma conta do PDV (`DiaOperacional.Calcular`) e da API
 * (`diaOperacionalAtual`, que faz `(now() at time zone fuso) - corte` no PostgreSQL). Às 02:00 de 01/11 com o corte das
 * 05:00 o dia ainda é 31/10.
 */
export function diaOperacionalEm(agora: Date, horaCorte: string, fuso = 'America/Sao_Paulo'): string {
  const partes = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone: fuso,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(agora)
      .map((p) => [p.type, p.value]),
  );
  // A hora "de parede" do fuso como se fosse UTC: subtrair o corte nela é o `timestamp - interval` do PostgreSQL.
  const local = Date.UTC(
    Number(partes.year),
    Number(partes.month) - 1,
    Number(partes.day),
    Number(partes.hour),
    Number(partes.minute),
    Number(partes.second),
  );
  const [h, m] = horaCorte.split(':').map(Number);
  return new Date(local - ((h ?? 0) * 60 + (m ?? 0)) * 60_000).toISOString().slice(0, 10);
}

/** Mês (`AAAA-MM`) do dia operacional de `agora` (o mês padrão do dashboard, ERP 6). */
export const mesOperacionalEm = (agora: Date, horaCorte: string, fuso?: string): string =>
  diaOperacionalEm(agora, horaCorte, fuso).slice(0, 7);

/** Filtro das lojas de treino (O10): fora (padrão), junto com as reais ou só elas. */
export const FILTROS_TREINO = ['excluir', 'incluir', 'somente'] as const;
export type FiltroTreino = (typeof FILTROS_TREINO)[number];
export const ROTULOS_FILTRO_TREINO: Record<FiltroTreino, string> = {
  excluir: 'Sem a loja de treino',
  incluir: 'Com a loja de treino',
  somente: 'Só a loja de treino',
};
const treino = z.preprocess(vazioIndefinido, z.enum(FILTROS_TREINO).default('excluir'));

// ---------------------------------------------------------------------------------------------------------------
// Vendas (ERP 15.4)

/** "Tipo" exibido, derivado de `canal` (ERP 15.4.1): `erp` → Venda; `pdv`/`totem` → PDV; o resto → Integração. */
export const TIPOS_EXIBIDOS_VENDA = ['venda', 'pdv', 'integracao'] as const;
export type TipoExibidoVenda = (typeof TIPOS_EXIBIDOS_VENDA)[number];
export const ROTULOS_TIPO_VENDA: Record<TipoExibidoVenda, string> = {
  venda: 'Venda',
  pdv: 'PDV',
  integracao: 'Integração',
};
export const CANAIS_POR_TIPO_VENDA: Record<TipoExibidoVenda, readonly (typeof CANAIS_VENDA)[number][]> = {
  venda: ['erp'],
  pdv: ['pdv', 'totem'],
  integracao: ['ifood', '99food', 'woocommerce', 'nuvemshop', 'menu_digital'],
};
export function tipoExibidoVenda(canal: string): TipoExibidoVenda {
  if (canal === 'erp') return 'venda';
  if (canal === 'pdv' || canal === 'totem') return 'pdv';
  return 'integracao';
}

/**
 * Situações filtráveis (ERP 15.4.1); `todas` = todas exceto Rascunho (o padrão). Com `rascunho` (o da venda do ERP,
 * F3-B56; D249), o período vale sobre `iniciada_em`: o rascunho não tem dia operacional.
 */
export const SITUACOES_FILTRO_VENDA = [
  'todas',
  'finalizada',
  'cancelada',
  'pedido_pendente',
  'rascunho',
] as const;
export const ROTULOS_STATUS_VENDA: Record<string, string> = {
  rascunho: 'Rascunho',
  em_andamento: 'Em andamento',
  em_pagamento: 'Em pagamento',
  suspensa: 'Suspensa',
  pedido_pendente: 'Pedido pendente',
  finalizada: 'OK',
  cancelada: 'Cancelada',
};
export const DEVOLUCOES_FILTRO_VENDA = ['todas', 'nenhuma', 'parcial', 'total'] as const;
/** O filtro "Baixa interna" da listagem de Vendas (F3-B52b). */
export const BAIXA_INTERNA_FILTRO_VENDA = ['todas', 'somente', 'sem'] as const;
export const ROTULOS_BAIXA_INTERNA_FILTRO: Record<(typeof BAIXA_INTERNA_FILTRO_VENDA)[number], string> = {
  todas: 'Todas',
  somente: 'Só as baixas internas',
  sem: 'Sem as baixas internas',
};
export const ROTULOS_DEVOLUCAO_VENDA: Record<string, string> = {
  nenhuma: 'Sem devolução',
  parcial: 'Parcial',
  total: 'Total',
};

/**
 * O filtro "Documento fiscal" da listagem (ERP 15.4.1; Fase 3, F3-B58; D108 = F3-Q38 (A)): por ora só "Sem documento",
 * para achar a venda do ERP lançada sem nota (o aviso fixo manda emitir a nota no Nuvem3 até a fase fiscal). As outras
 * opções da 15.4.1 (NFC-e autorizada, em contingência, NF-e, rejeitada, cancelada) chegam com a fase fiscal.
 */
export const DOCUMENTOS_FISCAIS_FILTRO_VENDA = ['todos', 'sem_documento'] as const;
export const ROTULOS_DOCUMENTO_FISCAL_FILTRO: Record<
  (typeof DOCUMENTOS_FISCAIS_FILTRO_VENDA)[number],
  string
> = {
  todos: 'Todos',
  sem_documento: 'Sem documento',
};
/**
 * As situações fiscais em que a venda tem (ou teve) um documento: em transmissão, autorizado, em contingência ou
 * cancelado na SEFAZ. "Sem documento" é qualquer outra (`nao_aplicavel`, a pendente, a rejeitada, a denegada, a
 * inutilizada e a NF-e só pedida).
 */
export const STATUS_FISCAL_COM_DOCUMENTO = [
  'transmitindo',
  'autorizada',
  'contingencia',
  'cancelamento_pendente',
  'cancelada',
] as const;
/** A situação fiscal da venda (`vendas.status_fiscal`) em palavras, para o detalhe e o arquivo da listagem. */
export const ROTULOS_STATUS_FISCAL_VENDA: Record<string, string> = {
  nao_aplicavel: 'Sem documento',
  pendente: 'Pendente',
  transmitindo: 'Transmitindo',
  autorizada: 'Autorizada',
  contingencia: 'Em contingência',
  rejeitada: 'Rejeitada',
  denegada: 'Denegada',
  cancelamento_pendente: 'Cancelamento pendente',
  cancelada: 'Cancelada',
  inutilizada: 'Inutilizada',
  nfe_solicitada: 'NF-e solicitada',
};
/** O aviso fixo da venda do ERP sem nota (D108): a fase fiscal (3F) é a última. */
export const AVISO_VENDA_ERP_SEM_DOCUMENTO =
  'Sem documento fiscal: emita a nota no Nuvem3 até a fase fiscal.';

export const ORDENACOES_VENDAS = [
  'cliente',
  'codigo',
  'data',
  'tipo',
  'situacao',
  'total_bruto',
  'total',
  'loja',
] as const;

export const filtroVendasSchema = paginacaoQuerySchema.extend({
  /** Número da venda: `L01-C02-000123` (a exibição inteira) ou só o sequencial. */
  codigo: z.preprocess(vazioIndefinido, z.string().trim().max(20).optional()),
  clienteId: uuidOpcional,
  /** Nome, CPF/CNPJ do cliente ou o CPF/nome da nota. */
  cliente: z.preprocess(vazioIndefinido, z.string().trim().max(120).optional()),
  dataInicial: data,
  dataFinal: data,
  numeroCaixa: z.preprocess(vazioIndefinido, z.coerce.number().int().min(0).max(999).optional()),
  lojaId: uuidOpcional,
  tipo: z.preprocess(vazioIndefinido, z.enum(TIPOS_EXIBIDOS_VENDA).optional()),
  situacao: z.preprocess(vazioIndefinido, z.enum(SITUACOES_FILTRO_VENDA).default('todas')),
  devolucao: z.preprocess(vazioIndefinido, z.enum(DEVOLUCOES_FILTRO_VENDA).default('todas')),
  operadorId: uuidOpcional,
  /** Vendedor da venda (`vendas.vendedor_id`; PDV 15, F3-B28). */
  vendedorId: uuidOpcional,
  formaPagamentoId: uuidOpcional,
  /** Link "vendas" do detalhe da sessão de caixa (14.9). */
  sessaoCaixaId: uuidOpcional,
  treino,
  /**
   * "Peso digitado" (PDV 10.7; F3-B21): só as vendas com algum item (não cancelado) de `peso_digitado`, o peso que o
   * operador digitou no caixa em vez de ler da balança. O relatório por operador fica na Fase 5.
   */
  pesoDigitado: z
    .preprocess(vazioIndefinido, z.enum(['true', 'false']).default('false'))
    .transform((v) => v === 'true'),
  /** "Baixa interna" (F3-B52b): todas (padrão), só as baixas internas ou sem elas. */
  baixaInterna: z.preprocess(vazioIndefinido, z.enum(BAIXA_INTERNA_FILTRO_VENDA).default('todas')),
  /** "Documento fiscal" (F3-B58; D108): todos (padrão) ou só as vendas sem documento fiscal. */
  documentoFiscal: z.preprocess(vazioIndefinido, z.enum(DOCUMENTOS_FISCAIS_FILTRO_VENDA).default('todos')),
});
export type FiltroVendas = z.infer<typeof filtroVendasSchema>;

export interface VendaResumo {
  id: string;
  numero: number;
  numeroExibicao: string;
  clienteId: string | null;
  /** Nome do cliente cadastrado, ou o nome da nota, ou o CPF/CNPJ da nota; `null` = consumidor final. */
  clienteNome: string | null;
  diaOperacional: string | null;
  /**
   * O começo da venda (`iniciada_em`). No rascunho do ERP (F3-B56; D249), sem dia operacional nem finalização, é a data
   * da criação, a mesma que o filtro Rascunho usa no período.
   */
  iniciadaEm: string;
  finalizadaEm: string | null;
  tipo: TipoExibidoVenda;
  canal: string;
  status: string;
  devolucao: string;
  statusFiscal: string;
  subtotalBruto: string;
  descontos: string;
  total: string;
  lojaId: string;
  lojaCodigo: number;
  lojaNome: string;
  lojaTreino: boolean;
  numeroCaixa: number;
  operadorNome: string | null;
  /** Vendedor da venda (PDV 15; F3-B28); `null` sem vendedor (a loja não usa, D28) ou anulado pela nuvem. */
  vendedorNome: string | null;
  /**
   * Baixa interna (F3-B52b; PDV 16.14): paga só com a forma `consumo_interno` (a avaria ou o consumo lançados no caixa).
   * Não é venda: a marca na lista e fora dos totais e dos relatórios.
   */
  baixaInterna: boolean;
}

export interface PaginaVendas {
  itens: VendaResumo[];
  total: number;
  pagina: number;
  tamanho: number | 'todos';
  /**
   * Totais de todas as vendas do filtro (não só da página); as canceladas entram na quantidade e não nos valores. A
   * baixa interna (F3-B52b) aparece na lista, mas fica fora da quantidade, das canceladas e dos valores: contada à
   * parte em `baixasInternas` (finalizadas e canceladas do filtro).
   */
  totais: {
    quantidade: number;
    canceladas: number;
    totalBruto: string;
    descontos: string;
    totalLiquido: string;
    baixasInternas: number;
  };
}

export interface ItemVendaDetalhe {
  id: string;
  sequencia: number;
  produtoId: string;
  produtoCodigo: number | null;
  descricao: string;
  codigoLido: string | null;
  unidade: string;
  quantidade: string;
  precoTabela: string;
  precoUnitario: string;
  origemPreco: string;
  valorBruto: string;
  descontoItem: string;
  descontoRateado: string;
  valorLiquido: string;
  /** Item do combo/kit: descrição do kit a que pertence. */
  kitDescricao: string | null;
  /** Casco cobrado (faltante) do item de origem. */
  vasilhameItemOrigemId: string | null;
  lote: string | null;
  /** O lote escolhido (`produtos_lotes`) e a validade dele; nulos sem lote ou com o lote que a nuvem não conhece. */
  loteId: string | null;
  validadeLote: string | null;
  /** `origem_entrada` (PDV 6.4, 10.7): `leitor`, `teclado`, `etiqueta` (de balança), `busca`… */
  origemEntrada: string | null;
  /** O peso foi digitado no caixa (PDV 10.7; F3-B21): a marca "peso digitado" do detalhe. */
  pesoDigitado: boolean;
  cancelado: boolean;
  canceladoEm: string | null;
  canceladoPorNome: string | null;
  motivoCancelamento: string | null;
  /** `null` sem `vendas.ver_lucro`. */
  custoUnitario: string | null;
  /**
   * O que o formulário da venda do ERP precisa para reabrir o rascunho (F3-B56): a variação, a embalagem lida, a
   * promoção, os rateios do acréscimo e do frete, a quantidade que definiu o preço, as colunas do combo e os complementos.
   */
  variacaoId: string | null;
  codigoBarrasId: string | null;
  /** A parte de `descontoItem` que veio de promoção (a venda do ERP não aplica promoção automática, D110). */
  descontoPromocao: string;
  promocaoId: string | null;
  acrescimoRateado: string;
  freteRateado: string;
  quantidadeReferenciaPreco: string | null;
  grupoPrecoQuantidadeId: string | null;
  /** Linha de combo: o grupo das linhas do mesmo combo e o kit (`kit_*`, MD 3.11.3); nulos fora do combo. */
  kitGrupoId: string | null;
  kitProdutoId: string | null;
  kitQuantidade: string | null;
  kitPrecoUnitario: string | null;
  kitComponenteId: string | null;
  kitAlternativaId: string | null;
  kitAcrescimo: string;
  complementos: ComplementoItemVendaDetalhe[];
  /** O item do orçamento de onde a linha veio (F3-B62, F3-B63; sem FK); nulo fora do orçamento. */
  itemOrcamentoId: string | null;
  /**
   * Na venda do ERP convertida de um orçamento (F3-B62; D258), em qualquer situação (rascunho, finalizada ou
   * cancelada): a parte de `descontoItem` que veio do orçamento (R$, na proporção da quantidade, fora do limite); o
   * resto é o desconto que o usuário deu por cima, que o formulário do rascunho mostra no campo do item. Nulo na venda
   * sem orçamento, na do caixa e na linha sem desconto do orçamento (ou sem o vínculo).
   */
  descontoItemOrcamento: string | null;
}

/** Um complemento escolhido no item (`itens_venda_complementos`, MD 3.11.3). */
export interface ComplementoItemVendaDetalhe {
  id: string;
  /** A opção do cadastro (`produtos_complementos`); nula quando a nuvem não a conhece. */
  complementoId: string | null;
  grupoNome: string;
  descricao: string;
  quantidade: string;
  precoAdicional: string;
}

/** Um vencimento do pagamento parcelado (`parcelas_venda`, MD 3.11.4). */
export interface ParcelaVendaDetalhe {
  numero: number;
  vencimento: string;
  valor: string;
}

export interface PagamentoVendaDetalhe {
  id: string;
  sequencia: number;
  formaPagamentoId: string;
  descricaoForma: string;
  tipoForma: string;
  valor: string;
  valorRecebido: string | null;
  troco: string;
  parcelas: number;
  status: string;
  bandeiraNome: string | null;
  nsu: string | null;
  autorizacao: string | null;
  autorizadoPorNome: string | null;
  /** Os vencimentos (`parcelas_venda`), na ordem; vazio sem vencimento definido. */
  vencimentos: ParcelaVendaDetalhe[];
}

/** Uma conta do financeiro gerada para a venda (F4-B15b), com o link para o detalhe dela no ERP. */
export interface ContaDaVendaDetalhe {
  id: string;
  codigo: number;
  /** `receber` (a do pagamento e a da gorjeta a repassar) ou `pagar` (a despesa da baixa interna). */
  tipo: 'receber' | 'pagar';
  descricao: string;
  valorTotal: string;
  /** O pagamento da venda que a conta cobre (`null` na da baixa interna, que junta os pagamentos). */
  pagamentoVendaId: string | null;
}

export interface VendaDetalhe {
  id: string;
  numero: number;
  numeroExibicao: string;
  tipo: TipoExibidoVenda;
  canal: string;
  modo: string;
  status: string;
  statusFiscal: string;
  devolucao: string;
  diaOperacional: string | null;
  iniciadaEm: string;
  finalizadaEm: string | null;
  lojaId: string;
  lojaCodigo: number;
  lojaNome: string;
  lojaTreino: boolean;
  numeroCaixa: number;
  terminalId: string | null;
  terminalDescricao: string | null;
  sessaoCaixaId: string | null;
  operadorId: string;
  operadorNome: string | null;
  /** Vendedor da venda (PDV 15; F3-B28). */
  vendedorId: string | null;
  vendedorNome: string | null;
  clienteId: string | null;
  clienteNome: string | null;
  cpfCnpjNota: string | null;
  nomeNota: string | null;
  tipoPreco: string;
  qtdItens: number;
  subtotalBruto: string;
  descontoItens: string;
  descontoTotal: string;
  descontoTotalOrigem: string | null;
  acrescimoTotal: string;
  total: string;
  troco: string;
  /** Na baixa interna (F3-B52), o motivo que o caixa pediu (3 a 255 caracteres). */
  observacao: string | null;
  /** Baixa interna (F3-B52b; PDV 16.14): a marca e o motivo no detalhe; fora dos totais e dos relatórios. */
  baixaInterna: boolean;
  relogioConfiavel: boolean;
  canceladaEm: string | null;
  canceladaPorNome: string | null;
  cancelamentoAutorizadoPorNome: string | null;
  motivoCancelamento: string | null;
  cancelamentoOrigem: string | null;
  /**
   * Como a devolução ao cliente foi feita no cancelamento pelo ERP da venda de caixa fechado (D113; F3-B11), lida da
   * auditoria do cancelamento; com o financeiro integrado, lançada pelo estorno da venda (F4-B17). `null` sem
   * cancelamento pelo ERP ou sem devolução.
   */
  formaDevolucaoCancelamento: FormaDevolucaoCancelamento | null;
  itens: ItemVendaDetalhe[];
  pagamentos: PagamentoVendaDetalhe[];
  /**
   * O bloco "Trocas" (F3-B50): as trocas em que a venda é a origem ou a venda nova (a troca imediata), com os itens, o
   * vale e os avisos de cada uma; vazio sem troca.
   */
  trocas: TrocaDetalhe[];
  /**
   * Os alertas da venda com o "Ciente" (F3-B50; D231): o `CANCELAMENTO_DE_VENDA_COM_TROCA` (crítico, a devolução em
   * dobro) e o `BAIXA_INTERNA_MISTURADA` (crítico, F3-B51; D233), abertos primeiro.
   */
  alertas: AlertaVendasErp[];
  /**
   * As contas que a integração do financeiro gerou para a venda (F4-B15b): as de origem `venda` (a do pagamento e a da
   * gorjeta) e a da baixa interna, mais a conta de outra venda religada a um pagamento desta (o pagamento transferido).
   * Vazio com a integração desligada ou o financeiro pendente (o alerta `FINANCEIRO_PENDENTE` diz por quê). Só as que
   * a sessão pode ver: as a receber com `contas_receber.ver`, as a pagar com `contas_pagar.ver`, e a da baixa interna
   * (o valor dela é o custo da venda) também com `vendas.ver_lucro`.
   */
  contas: ContaDaVendaDetalhe[];
  /** `null` sem `vendas.ver_lucro` (ERP 15.4.2, aba Financeiro: custo, lucro R$ e margem %). */
  lucro: { custo: string; lucro: string; margemPct: string | null } | null;
  /**
   * A versão que o `PUT` do rascunho confere (F3-B56; 409 se mudou): a maior entre a da venda e as dos itens, dos
   * complementos, dos pagamentos e das parcelas (README da API › decisão 283).
   */
  versao: number;
  descontoTotalPct: string | null;
  /** O desconto padrão do cliente no cadastro (`pessoas.desconto_pct`, ERP 7.2); nulo sem cliente ou sem desconto. */
  clienteDescontoPct: string | null;
  /**
   * O que o formulário informou na última gravação do rascunho do ERP (F3-B56): se o desconto do cliente estava
   * aplicado, o desconto do operador e o acréscimo como foram digitados (R$ ou %). Os totais gravados não bastam para
   * reabrir: com os dois descontos juntos a venda guarda só a soma, e o acréscimo só em R$. Nulo fora do rascunho.
   */
  formularioRascunho: FormularioRascunhoVenda | null;
  /**
   * O orçamento que a venda converteu (`vendas.orcamento_id`; F3-B62, F3-B63), com o código e, na do ERP, como os
   * preços vieram ("Manter preços" ou "Atualizar", lido da conversão); nulo sem orçamento.
   */
  orcamento: OrcamentoDaVendaDetalhe | null;
  valorFrete: string;
  enderecoEntregaId: string | null;
  /** O endereço de entrega como estava ao gravar (o snapshot de `vendas.endereco_entrega`). */
  enderecoEntrega: EnderecoEntregaVenda | null;
  enderecoFaturamentoId: string | null;
  qtdParcelas: number | null;
  /** A aba Complementos (ERP 15.4.2): editável também depois de finalizada, salvo o valor do frete (D247). */
  complementos: ComplementosVenda;
  transportadoraNome: string | null;
}

/** O orçamento da venda (`VendaDetalhe.orcamento`). */
export interface OrcamentoDaVendaDetalhe {
  id: string;
  /** Nulo quando o orçamento não chegou à nuvem (a venda do caixa que o importou antes). */
  codigo: number | null;
  /** Só na venda do ERP convertida (F3-B62): `manter` (os preços do orçamento) ou `atualizar` (os do cadastro). */
  precos: PrecosConversaoOrcamento | null;
}

/** "Manter preços do orçamento" ou "Atualizar para os preços atuais" (ERP 15.1 › Converter no ERP; F3-B62). */
export const PRECOS_CONVERSAO_ORCAMENTO = ['manter', 'atualizar'] as const;
export type PrecosConversaoOrcamento = (typeof PRECOS_CONVERSAO_ORCAMENTO)[number];

// ---------------------------------------------------------------------------------------------------------------
// Rascunho da venda do ERP (ERP 15.4.2; Fase 3, F3-B56; D244, D246, D247, D249; README da API › decisão 283)

/**
 * `vendas.frete_modalidade` (`modFrete` da NF-e): 0 emitente, 1 destinatário, 2 terceiros, 3 e 4 próprio, 9 sem frete
 * (os rótulos são os da nota de entrada, `ROTULOS_MODALIDADE_FRETE`).
 */
export const MODALIDADES_FRETE_VENDA = ['0', '1', '2', '3', '4', '9'] as const;
export type ModalidadeFreteVenda = (typeof MODALIDADES_FRETE_VENDA)[number];
/** `vendas.frete_tipo` (o "Tipo" do frete, ERP 15.4.2). */
export const TIPOS_FRETE_VENDA = ['entrega_propria', 'transportadora', 'retirada', 'correios'] as const;
export type TipoFreteVenda = (typeof TIPOS_FRETE_VENDA)[number];
export const ROTULOS_TIPO_FRETE: Record<TipoFreteVenda, string> = {
  entrega_propria: 'Entrega própria',
  transportadora: 'Transportadora',
  retirada: 'Retirada na loja',
  correios: 'Correios',
};

/**
 * As formas que a venda do ERP não aceita (D246): o vale (é do caixa), a baixa interna e as integradas ao caixa (TEF e
 * PIX dinâmico, que precisam do terminal).
 */
export const TIPOS_FORMA_FORA_DA_VENDA_ERP = ['vale', 'consumo_interno'] as const;
export const INTEGRACOES_FORA_DA_VENDA_ERP = ['tef', 'pix_dinamico'] as const;

/** Itens, pagamentos e volumes por rascunho: as bordas do corpo da requisição (a tela não chega perto). */
export const ITENS_RASCUNHO_MAXIMO = 500;
export const PAGAMENTOS_RASCUNHO_MAXIMO = 20;
export const VOLUMES_VENDA_MAXIMO = 50;
export const OBSERVACAO_VENDA_MAX = 500;
export const OBSERVACAO_NFE_VENDA_MAX = 2000;

/**
 * Número decimal que trafega como texto ("12", "12.5" ou "12,5"; nunca float na API): só o formato. As casas, o
 * "maior que zero" e o máximo de cada campo são do cálculo da venda (`venda-calculo.ts`), com a mensagem do caixa.
 */
const numeroDecimal = z.union([z.number(), z.string().trim()]).transform((v, ctx) => {
  const texto = typeof v === 'number' ? (Number.isFinite(v) ? v.toString() : '') : v.replace(',', '.');
  if (!/^\d{1,13}(\.\d{1,6})?$/.test(texto)) {
    ctx.addIssue({ code: 'custom', message: 'Informe um número, por exemplo 12,50.' });
    return z.NEVER;
  }
  return texto;
});

/** O número decimal em texto da venda do ERP, também nos itens do orçamento (F3-B61): o mesmo formato e a mesma mensagem. */
export const numeroDecimalVenda = numeroDecimal;

/** O desconto ou o acréscimo informado: em R$ (`valor`) ou em % (`percentual`), como o `DescontoInformado`. */
export const descontoInformadoSchema = z.union([
  z.strictObject({ valor: numeroDecimal }),
  z.strictObject({ percentual: numeroDecimal }),
]);

export type DescontoInformadoVenda = z.infer<typeof descontoInformadoSchema>;

/** O estado do formulário que o rascunho guarda para reabrir (`VendaDetalhe.formularioRascunho`). */
export interface FormularioRascunhoVenda {
  descontoCliente: boolean;
  descontoTotal: DescontoInformadoVenda | null;
  acrescimoTotal: DescontoInformadoVenda | null;
}

/** CPF (11 dígitos) ou CNPJ (14, também o alfanumérico) da nota, só os caracteres (`ck_vendas_cpf_cnpj_nota`). */
const cpfCnpjNota = z.preprocess(
  vazioParaNulo,
  z
    .string()
    .trim()
    .transform((v, ctx) => {
      const cpf = somenteDigitos(v);
      if (cpf.length === 11 && validarCpf(cpf)) return cpf;
      const cnpj = normalizarCnpj(v);
      if (cnpj.length === 14 && validarCnpj(cnpj)) return cnpj;
      ctx.addIssue({ code: 'custom', message: 'CPF ou CNPJ inválido' });
      return z.NEVER;
    })
    .nullable()
    .default(null),
);

const uuidNulo = z.preprocess(vazioParaNulo, z.uuid().nullable().default(null));

/** Um volume da NF-e (`vendas.volumes`, o `vol`): quantidade, espécie, marca, numeração e os pesos em kg. */
export const volumeVendaSchema = z.object({
  quantidade: z.coerce.number().int().min(1, 'Quantidade inválida').max(999_999_999).nullable().default(null),
  especie: textoOpcional(60),
  marca: textoOpcional(60),
  numeracao: textoOpcional(60),
  pesoLiquido: numeroDecimal.nullable().default(null),
  pesoBruto: numeroDecimal.nullable().default(null),
});
export type VolumeVenda = z.infer<typeof volumeVendaSchema>;

/**
 * A aba Complementos (ERP 15.4.2): o que `PUT /vendas/:id/complementos` grava também na venda do ERP finalizada (D247;
 * o `fn_vendas_complementos_erp` da 0035). O valor do frete fica fora: entra no total e não muda depois de finalizada.
 */
export const complementosVendaSchema = z.object({
  dataEntrega: dataOpcionalValida,
  observacao: textoOpcional(OBSERVACAO_VENDA_MAX),
  observacaoNfe: textoOpcional(OBSERVACAO_NFE_VENDA_MAX),
  freteModalidade: z.preprocess(vazioParaNulo, z.enum(MODALIDADES_FRETE_VENDA).nullable().default(null)),
  freteTipo: z.preprocess(vazioParaNulo, z.enum(TIPOS_FRETE_VENDA).nullable().default(null)),
  transportadoraId: uuidNulo,
  volumes: z.array(volumeVendaSchema).max(VOLUMES_VENDA_MAXIMO).default([]),
});
export type ComplementosVenda = z.infer<typeof complementosVendaSchema>;
export type ComplementosVendaEntrada = z.input<typeof complementosVendaSchema>;

export const alterarComplementosVendaSchema = complementosVendaSchema.extend({
  versao: z.coerce.number().int().min(0),
});
export type AlterarComplementosVendaEntrada = z.input<typeof alterarComplementosVendaSchema>;

/** O endereço de entrega gravado no rascunho (o snapshot de `pessoas_enderecos`). */
export interface EnderecoEntregaVenda {
  cep: string | null;
  logradouro: string | null;
  numero: string | null;
  complemento: string | null;
  bairro: string | null;
  municipioIbge: number | null;
  municipioNome: string | null;
  uf: string | null;
}

/**
 * Uma linha do rascunho como a tela a manda: o servidor recalcula tudo pelo cadastro (o preço, o combo, os complementos,
 * o rateio e os totais, F3-B54) e não aceita conta pronta da tela.
 * - `quantidade` na unidade do produto (o fardo já multiplicado pelo fator da embalagem `codigoBarrasId`); no combo, a
 *   quantidade de combos;
 * - `precoManual`: o preço digitado do produto genérico ou "Solicita preço" (obrigatório nele) ou, nos demais, o
 *   "Alterar preço" (exige `vendas.alterar_preco`);
 * - `complementos`: as opções escolhidas (cada uma uma vez por unidade do item, D75);
 * - `combo`: a escolha de cada posição do kit (`componenteId` = `produtos_componentes.id`; a posição sem escolha leva o
 *   produto padrão); nulo fora do combo;
 * - `loteId`: o lote escolhido (`produtos_lotes`), do produto, da variação e do estoque da loja (ou sem estoque); nulo
 *   = sem lote (o Finalizar do F3-B57 baixa pelo FEFO). O combo não leva lote;
 * - `itemOrcamentoId`: na venda convertida de um orçamento (F3-B62), o item do orçamento de onde a linha veio (o mesmo
 *   produto e a mesma variação, uma linha por item). É o que mantém o preço do orçamento ("Manter preços") e põe o
 *   desconto do item do orçamento, na proporção da quantidade e fora do limite do usuário, por baixo do `descontoItem`
 *   (que é só o que o usuário dá por cima; D258); a linha nova vai sem ele, a preço do cadastro.
 */
export const itemRascunhoVendaSchema = z.object({
  produtoId: z.uuid(),
  variacaoId: uuidNulo,
  codigoBarrasId: uuidNulo,
  loteId: uuidNulo,
  quantidade: numeroDecimal,
  precoManual: numeroDecimal.nullable().default(null),
  descontoItem: descontoInformadoSchema.nullable().default(null),
  complementos: z.array(z.uuid()).max(50).default([]),
  combo: z
    .array(z.object({ componenteId: z.uuid(), alternativaId: uuidNulo }))
    .max(50)
    .nullable()
    .default(null),
  itemOrcamentoId: uuidNulo,
});
export type ItemRascunhoVenda = z.infer<typeof itemRascunhoVendaSchema>;

/**
 * Um pagamento do rascunho: gravado `pendente` (o Finalizar do F3-B57 aprova). `vencimentos`, quando vêm, são as
 * parcelas (`parcelas_venda`): tantas quanto `parcelas`, somando o valor.
 */
export const pagamentoRascunhoVendaSchema = z.object({
  formaPagamentoId: z.uuid(),
  valor: numeroDecimal,
  parcelas: z.coerce.number().int().min(1, 'Parcelas inválidas').max(99, 'Parcelas inválidas').default(1),
  vencimentos: z
    .array(z.object({ vencimento: z.iso.date('Data inválida'), valor: numeroDecimal }))
    .max(99)
    .nullable()
    .default(null),
});
export type PagamentoRascunhoVenda = z.infer<typeof pagamentoRascunhoVendaSchema>;

const camposRascunhoVenda = {
  clienteId: uuidNulo,
  cpfCnpjNota,
  nomeNota: textoOpcional(60),
  vendedorId: uuidNulo,
  /** O seletor da tela (8.2.2): `parcelado` é gravado sozinho pelo pagamento parcelado. */
  tipoPreco: z.enum(['varejo', 'atacado']).default('varejo'),
  enderecoEntregaId: uuidNulo,
  enderecoFaturamentoId: uuidNulo,
  descontoTotal: descontoInformadoSchema.nullable().default(null),
  acrescimoTotal: descontoInformadoSchema.nullable().default(null),
  /**
   * O desconto padrão do cliente (`pessoas.desconto_pct`, origem `cliente`, fora do limite do operador) entra sozinho
   * (ERP 7.2); `false` = o operador o tirou. Refeito a cada gravação pelo cadastro da pessoa.
   */
  descontoCliente: z.boolean().default(true),
  valorFrete: numeroDecimal.default('0'),
  itens: z.array(itemRascunhoVendaSchema).max(ITENS_RASCUNHO_MAXIMO).default([]),
  pagamentos: z.array(pagamentoRascunhoVendaSchema).max(PAGAMENTOS_RASCUNHO_MAXIMO).default([]),
  complementos: complementosVendaSchema.prefault({}),
};

/** `POST /vendas`: o rascunho nasce na loja (o número é do caixa 0 dela, e a loja não muda depois). */
export const criarRascunhoVendaSchema = z.object({ lojaId: z.uuid(), ...camposRascunhoVenda });
export type CriarRascunhoVendaEntrada = z.input<typeof criarRascunhoVendaSchema>;
export type CriarRascunhoVenda = z.infer<typeof criarRascunhoVendaSchema>;

/** `PUT /vendas/:id`: o rascunho inteiro, com a `versao` lida pela tela (409 se mudou). */
export const alterarRascunhoVendaSchema = z.object({
  versao: z.coerce.number().int().min(0),
  ...camposRascunhoVenda,
});
export type AlterarRascunhoVendaEntrada = z.input<typeof alterarRascunhoVendaSchema>;
export type AlterarRascunhoVenda = z.infer<typeof alterarRascunhoVendaSchema>;

// ---------------------------------------------------------------------------------------------------------------
// Finalizar a venda do ERP (ERP 15.4.2; Fase 3, F3-B57; D109, D246; F3-Q39, F3-Q41; README da API › decisão 284)

/**
 * `POST /vendas/:id/finalizar` (`vendas.ver` e, como o `PUT`, `vendas.editar` ou `vendas.criar` no rascunho do
 * próprio usuário, D244): o rascunho inteiro, com a `versao` lida pela tela (o mesmo corpo do `PUT`). A API grava o
 * rascunho recalculado pelo cadastro (F3-B54) e finaliza na mesma transação: o Finalizar não confia numa gravação
 * anterior nem em conta pronta da tela. Na venda já finalizada (o segundo clique), o corpo é ignorado e volta o detalhe.
 */
export const finalizarVendaSchema = alterarRascunhoVendaSchema.extend({
  /**
   * F4-Q11 = D304 (F4-B24): a venda a prazo acima do disponível do cliente (ou do cliente bloqueado para o crédito)
   * finaliza assim mesmo. Só vale para quem tem `pessoas.editar_credito` (sem ela, o 422 `limite_credito_excedido`
   * continua); a passagem fica na auditoria (`liberacao`) e, se o saldo do cliente passar do limite, no alerta
   * `LIMITE_CREDITO_EXCEDIDO` (`info`). Fora do `PUT` do rascunho: é uma decisão do Finalizar, não do conteúdo.
   */
  confirmarLimite: z.boolean().default(false),
});
export type FinalizarVendaEntrada = z.input<typeof finalizarVendaSchema>;
export type FinalizarVenda = z.infer<typeof finalizarVendaSchema>;

/**
 * Os códigos do 422 do Finalizar (em `detalhes.codigo`), além dos do rascunho (item, pagamento, cálculo):
 * `sem_itens`; `pagamentos_diferentes_do_total` (Σ pagamentos ≠ total; o ERP não dá troco); `vendedor_obrigatorio`
 * (`pdv.forca_escolha_vendedor`); `frete_obrigatorio` (`vendas.exige_tipo_frete`: a modalidade do frete); `forma_exige_cliente`
 * (a forma que exige a pessoa, como o crediário); `sem_estoque` (`vendas.valida_estoque`, F3-Q39/D109: `detalhes.itens`
 * com o que falta).
 */
export const RECUSAS_FINALIZAR_VENDA = [
  'sem_itens',
  'pagamentos_diferentes_do_total',
  'vendedor_obrigatorio',
  'frete_obrigatorio',
  'forma_exige_cliente',
  'sem_estoque',
  /** F4-B15b: o financeiro da venda não fecha (a forma sem conta corrente ou sem plano…); `detalhes.pendencias`. */
  'financeiro_pendente',
  /**
   * F4-B24 (F4-Q11 = D304): o valor a prazo passa do disponível do cliente, ou o cliente está bloqueado para o crédito
   * (no cadastro ou pelo atraso); `detalhes` com o {@link CreditoVendaErp} (`credito`) e `podeLiberar` (quem tem
   * `pessoas.editar_credito` finaliza de novo com `confirmarLimite: true`).
   */
  'limite_credito_excedido',
] as const;
export type RecusaFinalizarVenda = (typeof RECUSAS_FINALIZAR_VENDA)[number];

/** Um produto sem saldo na recusa `sem_estoque`: a linha do estoque da loja que esta venda deixaria negativa. */
export interface FaltaEstoqueFinalizar {
  produtoId: string;
  variacaoId: string | null;
  produto: string;
  /**
   * O que falta para esta venda, na unidade base, 3 casas: o saldo que ficaria, sem o sinal, limitado ao que a venda
   * tira da linha (a linha que já estava negativa falta só o que a venda pediu: em -10, a venda de 2 falta `"2.000"`).
   */
  falta: string;
}

/**
 * Aviso do Finalizar (não impede): `limite_credito`. Desde o F4-B24 (F4-Q11 = D304) o limite **bloqueia** (o 422
 * `limite_credito_excedido`), e o aviso fica para a prévia (a tela avisa antes de finalizar que o Finalizar vai recusar,
 * ou pedir a confirmação de quem pode) e para a venda finalizada com a confirmação (`confirmarLimite`) de quem tem
 * `pessoas.editar_credito`. Até o F4-B24 (D246) só avisava, sem somar o que o cliente já devia.
 */
export interface AvisoFinalizarVenda {
  codigo: 'limite_credito';
  mensagem: string;
}

/**
 * O motivo do limite na venda do ERP (F4-B24): `limite` (o valor a prazo passa do disponível), `manual`
 * (`pessoas.bloqueada_credito`) e `atraso` (o atraso estimado hoje maior que `financeiro.dias_bloqueio_atraso`), os
 * mesmos bloqueios do caixa (SYNC 14.1; `MOTIVOS_CREDITO_BLOQUEADO`).
 */
export const MOTIVOS_LIMITE_VENDA_ERP = ['limite', 'manual', 'atraso'] as const;
export type MotivoLimiteVendaErp = (typeof MOTIVOS_LIMITE_VENDA_ERP)[number];

/**
 * O crédito do cliente na venda do ERP (F4-B24; F4-Q11 = D304), na prévia (`PreviaVendaErp.credito`) e nos `detalhes`
 * do 422 `limite_credito_excedido`: o mesmo crédito da consulta do caixa (SYNC 14.1), com o que esta venda lança nele.
 * O `limite` é o efetivo (`pessoas.limite_compras ?? financeiro.limite_credito_padrao`), o `saldoAberto` o da projeção
 * (`saldos_credito_pessoas`, as contas a receber das formas de crédito de todas as lojas), o `reservado` as reservas
 * vivas dos caixas online (F4-B23), e o `disponivel` = `limite − saldoAberto − reservado`, nunca abaixo de zero. Sem
 * `contas_receber.ver` (D306, como o bloco Crédito do resumo financeiro da pessoa), o `saldoAberto`, o `reservado` e o
 * `atraso` vêm nulos: a tela decide pelo disponível e pelo motivo.
 */
export interface CreditoVendaErp {
  pessoaId: string;
  limite: string;
  limiteProprio: boolean;
  /** Nulo sem `contas_receber.ver`. */
  saldoAberto: string | null;
  /** Nulo sem `contas_receber.ver`. */
  reservado: string | null;
  disponivel: string;
  /** O que esta venda põe no crédito: a soma dos pagamentos nas formas de crédito (a prazo, funcionário, boleto). */
  aPrazo: string;
  /** Os dias da parcela vencida mais antiga (estimados hoje); nulo sem `contas_receber.ver`. */
  atraso: number | null;
  diasBloqueioAtraso: number;
  /** Por que o Finalizar recusa (o primeiro que vale: `manual`, `atraso`, `limite`); nulo = cabe. */
  motivo: MotivoLimiteVendaErp | null;
}

/** Os `detalhes` do 422 `limite_credito_excedido` do Finalizar (F4-B24). */
export interface DetalhesLimiteCreditoExcedido {
  codigo: 'limite_credito_excedido';
  credito: CreditoVendaErp;
  /** O usuário tem `pessoas.editar_credito`: o Finalizar com `confirmarLimite: true` passa. */
  podeLiberar: boolean;
}

/** A resposta do `POST /vendas/:id/finalizar`: o detalhe da venda finalizada, os avisos e se ela já estava finalizada. */
export interface RespostaFinalizarVenda extends VendaDetalhe {
  /** O segundo clique (ou a repetição do pedido): a venda já estava finalizada e nada foi lançado de novo. */
  jaFinalizada: boolean;
  avisos: AvisoFinalizarVenda[];
}

// ---------------------------------------------------------------------------------------------------------------
// As telas da venda do ERP (ERP 15.4; Fase 3, F3-B58; D108, D244, D246, D247; README da API › decisão 285, do ERP ›
// decisão 128)

/** Uma forma que a venda do ERP aceita na loja (D246): as comuns ativas, sem vale, baixa interna, TEF nem PIX dinâmico. */
export interface FormaPagamentoVendaErp {
  id: string;
  descricao: string;
  tipoForma: string;
  aPrazo: boolean;
  exigePessoa: boolean;
  permiteParcelar: boolean;
  parcelasMaximo: number;
}

/** Um vendedor que a venda do ERP aceita (o usuário ativo marcado "É vendedor", F3-B28). */
export interface VendedorVendaErp {
  id: string;
  codigo: number;
  nome: string;
}

/**
 * `GET /vendas/opcoes-erp?lojaId=` (`vendas.ver` com `vendas.criar` ou `vendas.editar`): o que o formulário da venda do
 * ERP precisa e que o perfil Vendedor não lê pelas telas de cadastro (as formas, os vendedores e as chaves em vigor na
 * loja). As chaves dizem o que o Finalizar vai conferir, para a tela avisar antes.
 */
export interface OpcoesVendaErp {
  lojaId: string;
  formas: FormaPagamentoVendaErp[];
  vendedores: VendedorVendaErp[];
  configuracoes: {
    /** `vendas.gera_datas_parcelamento`: a tela gera os vencimentos mensais (editáveis) do pagamento numa forma a prazo. */
    geraDatasParcelamento: boolean;
    /** `vendas.exige_tipo_frete`: o Finalizar recusa sem a modalidade do frete (aba Complementos). */
    exigeTipoFrete: boolean;
    /** `pdv.forca_escolha_vendedor`: o Finalizar recusa sem vendedor. */
    forcaEscolhaVendedor: boolean;
    /** `vendas.valida_estoque` (D109): o Finalizar recusa o item sem saldo. */
    validaEstoque: boolean;
    /**
     * `vendas.permite_produtos_iguais`: Não = o mesmo produto (e variação) em duas linhas é recusado. O aviso antes de
     * gravar é o da prévia (`erro.item` na linha repetida); o campo fica para quem lê as chaves.
     */
    permiteProdutosIguais: boolean;
  };
  /**
   * O limite de desconto do usuário (`usuarios.limite_desconto_pct`): a tela confere os totais ao vivo com o
   * `vendaCabeNoLimite` e avisa antes de gravar (salvo com `vendas.desconto_acima_limite`).
   */
  limiteDescontoPct: string;
}

/** O corpo do `POST /vendas/previa`: o mesmo do `POST /vendas` (a loja e o conteúdo do rascunho), sem gravar nada. */
export const previaVendaErpSchema = criarRascunhoVendaSchema.extend({
  /** O rascunho que a tela edita: na venda convertida de um orçamento, a prévia segue a conversão (F3-B62). */
  vendaId: uuidNulo,
});
export type PreviaVendaErpEntrada = z.input<typeof previaVendaErpSchema>;

/** Uma linha que a venda gravaria (o combo vira uma por posição), com o preço e o bruto pelo cadastro. */
export interface LinhaPreviaVenda {
  produtoId: string;
  variacaoId: string | null;
  descricao: string;
  unidade: string;
  quantidade: string;
  precoTabela: string;
  precoUnitario: string;
  origemPreco: string;
  valorBruto: string;
  /** O grupo das linhas do mesmo combo (só nesta prévia: a gravação sorteia outro); nulo fora do combo. */
  kitGrupoId: string | null;
  kitComponenteId: string | null;
  kitAlternativaId: string | null;
}

/** Uma posição do combo e as opções da escolha (o padrão primeiro, `alternativaId` nulo). */
export interface PosicaoComboPrevia {
  componenteId: string;
  rotulo: string;
  quantidade: string;
  opcoes: { alternativaId: string | null; produtoId: string; nome: string; acrescimo: string }[];
}

/** Um grupo de complementos do produto (`com_complementos`, D75) e as opções ativas. */
export interface GrupoComplementosPrevia {
  nome: string;
  minimo: number;
  maximo: number;
  opcoes: { id: string; descricao: string; precoAdicional: string }[];
}

/** Um lote do produto no estoque da loja (ou sem estoque), em ordem FEFO, com o saldo dele (tipo padrão). */
export interface LotePrevia {
  id: string;
  variacaoId: string | null;
  lote: string;
  validade: string | null;
  /** O saldo do lote no estoque da loja; nulo quando esse estoque está fora dos estoques permitidos do usuário. */
  saldo: string | null;
  /**
   * Validade anterior a hoje no fuso da loja (`loteVencido`, a regra do caixa): a venda do ERP recusa o lote vencido
   * (README da API › decisão 288; D287), então a tela não o oferece.
   */
  vencido: boolean;
}

/** O cadastro de um produto da venda, para as escolhas da linha (variação, combo, complementos, lote) e o Saldo. */
export interface ProdutoPreviaVenda {
  id: string;
  codigo: number;
  nome: string;
  tipo: string;
  unidade: string;
  fracionavel: boolean;
  /** O genérico e o "Solicita preço" exigem o preço digitado (`precoManual`). */
  pedePreco: boolean;
  variacoes: { id: string; nome: string }[];
  combo: PosicaoComboPrevia[];
  complementos: GrupoComplementosPrevia[];
  lotes: LotePrevia[];
  /**
   * O saldo no estoque da loja, tipo padrão, por variação (`null` = sem variação); vazio no produto sem saldo próprio
   * (combo, serviço, produzido, sem controle de estoque), na loja sem estoque e quando o estoque da loja está fora dos
   * estoques permitidos do usuário (decisões 89/149 da API: liberar a loja não libera o estoque dela).
   */
  saldos: { variacaoId: string | null; quantidade: string }[];
}

/**
 * A resposta do `POST /vendas/previa`: o cálculo do servidor (o mesmo da gravação, F3-B54) sem gravar, com o cadastro
 * dos produtos. `itens` (um por item da tela, com as linhas que ele gravaria) é nulo quando o cálculo recusa (`erro`,
 * com o item da tela quando é dele); o cadastro volta mesmo assim, para a tela oferecer a escolha que falta. Os totais
 * a tela calcula ao vivo pelo `calcularVenda` do shared, sobre estas linhas.
 */
export interface PreviaVendaErp {
  itens: { linhas: LinhaPreviaVenda[] }[] | null;
  erro: { mensagem: string; item: number | null } | null;
  /** O desconto padrão do cliente (`pessoas.desconto_pct`, origem `cliente`); nulo sem cliente ou sem desconto. */
  descontoClientePct: string | null;
  produtos: ProdutoPreviaVenda[];
  /**
   * A venda convertida de um orçamento (F3-B62; D258): a parcela do desconto do orçamento no total e, por item da tela
   * (na ordem de `itens`), a parte do desconto do item que veio do orçamento, as duas em R$ e na proporção da quantidade
   * que ficou, fora do limite do usuário (a tela as passa ao `calcularVenda`). Nulo sem orçamento.
   */
  orcamento: OrcamentoPreviaVenda | null;
  /**
   * O aviso do limite de crédito da aba Financeiro, antes do Finalizar: a mesma conta do Finalizar sobre os
   * pagamentos nas formas de crédito da tela; vazio sem cliente, sem forma de crédito, dentro do disponível ou quando o
   * cálculo recusa.
   */
  avisos: AvisoFinalizarVenda[];
  /**
   * O crédito do cliente com o que esta venda lança nele (F4-B24), para a tela mostrar o disponível e, acima dele, o
   * "Vender assim mesmo" de quem tem `pessoas.editar_credito`; nulo sem cliente, sem forma de crédito ou quando o
   * cálculo recusa.
   */
  credito: CreditoVendaErp | null;
}

/** {@link PreviaVendaErp.orcamento}. */
export interface OrcamentoPreviaVenda {
  id: string;
  codigo: number;
  precos: PrecosConversaoOrcamento;
  descontoOrcamento: string;
  descontoItensOrcamento: string[];
}

/**
 * Soma `n` meses a uma data `aaaa-mm-dd` (o dia que não existe no mês cai no último dia dele). Exportada para as parcelas
 * do financeiro (`dividirParcelas`, F4-B2), que contam cada vencimento a partir do primeiro com ela: 31/01 → 28/02 →
 * 31/03, nunca 28/03.
 */
export function somarMesesVenda(dia: string, n: number): string {
  const [a, m, d] = dia.split('-').map(Number) as [number, number, number];
  const alvo = new Date(Date.UTC(a, m - 1 + n, 1));
  const ultimo = new Date(Date.UTC(alvo.getUTCFullYear(), alvo.getUTCMonth() + 1, 0)).getUTCDate();
  alvo.setUTCDate(Math.min(d, ultimo));
  return alvo.toISOString().slice(0, 10);
}

/**
 * As parcelas mensais do pagamento parcelado (`vendas.gera_datas_parcelamento`, ERP 15.4.2; F3-B57/F3-B58): a primeira
 * um mês depois do dia da venda (o dia que não existe no mês cai no último dele); o valor dividido em centavos, com a
 * sobra na primeira. A tela gera assim os vencimentos (editáveis) e o Finalizar completa assim os que não vierem.
 */
export function parcelasMensaisVenda(
  diaVenda: string,
  valor: Valor,
  parcelas: number,
): { numero: number; vencimento: string; valor: string }[] {
  const n = Math.max(1, parcelas);
  const centavos = dec(valor).times(100).toDecimalPlaces(0);
  const base = centavos.div(n).floor();
  const sobra = centavos.minus(base.times(n));
  return Array.from({ length: n }, (_, i) => ({
    numero: i + 1,
    vencimento: somarMesesVenda(diaVenda, i + 1),
    valor: decTexto((i === 0 ? base.plus(sobra) : base).div(100), 2),
  }));
}

/** A chave da exportação da listagem de Vendas (`GET /vendas/exportacao`, ERP 15.4.1; F3-B58). */
export const EXPORTACAO_VENDAS = 'listagem-vendas';

// ---------------------------------------------------------------------------------------------------------------
// Cancelar venda pelo ERP (ERP 15.4.3; SYNC 10.4, 16.3; Fase 3, F3-B11; D112, D113)

/**
 * Forma de devolução ao cliente no cancelamento pelo ERP da venda de **caixa já fechado** (D113 = F3-Q43 (A)): o
 * dinheiro sai do cofre (a gaveta da sessão já foi fechada), o estorno no cartão ou no PIX é feito na maquininha ou no
 * banco, ou o cliente leva um vale. Fica registrada na auditoria do cancelamento e, com `financeiro.integracao_ligada`
 * (F4-B17; README da API › decisão 325), é lançada no plano "Devoluções de vendas": o dinheiro sai da conta de destino
 * da sangria da loja (o cofre), o PIX da conta da forma PIX da venda, o estorno no cartão cancela as parcelas que a
 * adquirente ainda não pagou e a já paga vira uma conta a pagar à adquirente; o vale não lança (ele carrega o valor).
 * Nenhum movimento de caixa é lançado (a sessão já fechou).
 */
export const FORMAS_DEVOLUCAO_CANCELAMENTO = [
  'dinheiro_cofre',
  'estorno_cartao',
  'estorno_pix',
  'vale',
] as const;
export type FormaDevolucaoCancelamento = (typeof FORMAS_DEVOLUCAO_CANCELAMENTO)[number];
export const ROTULOS_FORMA_DEVOLUCAO_CANCELAMENTO: Record<FormaDevolucaoCancelamento, string> = {
  dinheiro_cofre: 'Dinheiro do cofre',
  estorno_cartao: 'Estorno no cartão',
  estorno_pix: 'Devolução por PIX',
  vale: 'Vale compra',
};
/**
 * As formas que valem sempre. O vale (F3-B50; D230) entra na lista da prévia **só com a v3 do `venda.finalizada`
 * anunciada** (`versoes_schema`, a release R4, F3-B53): antes disso nenhum caixa aceita vale, e a opção aparece
 * desabilitada e a API a recusa (422).
 */
export const FORMAS_DEVOLUCAO_DISPONIVEIS: readonly FormaDevolucaoCancelamento[] = [
  'dinheiro_cofre',
  'estorno_cartao',
  'estorno_pix',
];

/**
 * A versão do PDV que lê a projeção `vendas_status_pdv` na Gestão de vendas (F12; F3-B29, release R3): abaixo dela (ou
 * sem versão conhecida), o caixa não fica sabendo do cancelamento feito no ERP e ainda mostra a venda como finalizada
 * (só aviso: a venda de caixa fechado já não se cancela no caixa, PC-1).
 */
export const VERSAO_PDV_LE_STATUS_VENDA = '0.14.0';

/**
 * `POST /vendas/:id/cancelar` (`vendas.ver` e `vendas.cancelar`, porque devolve o detalhe): o motivo (15 a 255
 * caracteres sem os espaços das pontas, a mesma regra do caixa, O6), a forma de devolução (obrigatória na venda de caixa fechado com valor a devolver fora do vale, D113, D215) e
 * `confirmarAvisos` (o caixa de origem offline ou com eventos pendentes: um cancelamento feito lá ainda pode chegar,
 * SYNC 10.4; sem a confirmação, 409 com os avisos).
 */
export const cancelarVendaSchema = z.object({
  motivo: z
    .string('Informe o motivo')
    .trim()
    .min(
      MOTIVO_CANCELAMENTO_VENDA_MIN,
      `Informe o motivo com ${MOTIVO_CANCELAMENTO_VENDA_MIN} a ${MOTIVO_CANCELAMENTO_VENDA_MAX} caracteres`,
    )
    .max(
      MOTIVO_CANCELAMENTO_VENDA_MAX,
      `Informe o motivo com ${MOTIVO_CANCELAMENTO_VENDA_MIN} a ${MOTIVO_CANCELAMENTO_VENDA_MAX} caracteres`,
    ),
  formaDevolucao: z
    .enum(FORMAS_DEVOLUCAO_CANCELAMENTO, 'Forma de devolução inválida')
    .nullable()
    .default(null),
  confirmarAvisos: z.boolean().default(false),
  /**
   * O cliente do vale da devolução (F3-B50; D230) quando a venda não tem cliente e o vale passa de
   * `pdv.vale_exige_cliente_acima`: escolhido no modal. Com a venda de cliente, o vale é dele e este campo é ignorado.
   */
  clienteValeId: z.preprocess(
    (v) => (v === '' ? null : v),
    z.uuid('Cliente inválido').nullable().default(null),
  ),
  /**
   * A conta corrente de onde sai o dinheiro devolvido (`dinheiro_cofre`, F4-B17, com `financeiro.integracao_ligada`):
   * uma das `contasDevolucao` da prévia (ativa, visível, da loja da venda ou da empresa, D311). Nula = a padrão (a de
   * destino da sangria da loja, senão a "Caixa – loja"). Ignorada nas outras formas.
   */
  contaCorrenteDevolucaoId: z.preprocess(
    (v) => (v === '' ? null : v),
    z.uuid('Conta corrente inválida').nullable().default(null),
  ),
});
export type CancelarVenda = z.infer<typeof cancelarVendaSchema>;
export type CancelarVendaEntrada = z.input<typeof cancelarVendaSchema>;

/**
 * Por que a venda não se cancela pelo ERP (o `codigo` vai também em `detalhes.codigo` do erro da API):
 * `ja_cancelada` (409), `nao_finalizada`, `nao_pdv` (a venda de integração — iFood, loja virtual, cardápio digital —,
 * que se cancela na plataforma de origem; desde o F3-B57 a venda do ERP se cancela por aqui),
 * `documento_fiscal` (fase fiscal), `sessao_aberta` (D112: "cancele no caixa"), `cancelamento_pendente_no_caixa` (o
 * caixa já cancelou e ainda não sincronizou, SYNC 10.4) e `com_troca` ("cancele a troca primeiro", Padrões da Fase 3).
 */
export const BLOQUEIOS_CANCELAMENTO_VENDA = [
  'ja_cancelada',
  'nao_finalizada',
  'nao_pdv',
  'documento_fiscal',
  'sessao_aberta',
  'cancelamento_pendente_no_caixa',
  'com_troca',
] as const;
export type BloqueioCancelamentoVenda = (typeof BLOQUEIOS_CANCELAMENTO_VENDA)[number];

/**
 * Aviso do cancelamento (não impede): `terminal_offline` e `eventos_pendentes` pedem a confirmação (um cancelamento
 * feito no caixa ainda pode chegar e virar `CANCELAMENTO_DUPLO`, SYNC 10.4); `versao_sem_status` só informa (o caixa
 * abaixo do `VERSAO_PDV_LE_STATUS_VENDA` continua mostrando a venda como finalizada).
 */
export interface AvisoCancelamentoVenda {
  codigo: 'terminal_offline' | 'eventos_pendentes' | 'versao_sem_status';
  mensagem: string;
  exigeConfirmacao: boolean;
}

/** Uma conta corrente de onde o dinheiro devolvido pelo escritório pode sair (F4-B17; D311). */
export interface ContaDevolucaoOpcao {
  id: string;
  descricao: string;
}

/** `GET /vendas/:id/cancelamento` (`vendas.cancelar`): o que o modal mostra antes de cancelar. */
export interface PreviaCancelamentoVenda {
  podeCancelar: boolean;
  bloqueio: { codigo: BloqueioCancelamentoVenda; mensagem: string } | null;
  /**
   * A venda de caixa fechado com valor a devolver fora do vale pede a forma de devolução (D113, D215): a paga só com
   * vale não pede, e a mista pede só para o resto (`valorADevolver`). A baixa interna nunca pede (F3-B52b).
   */
  exigeFormaDevolucao: boolean;
  /**
   * A venda é baixa interna (F3-B52b; PDV 16.14): nenhum cliente pagou, então não há dinheiro a devolver
   * (`valorADevolver` = `"0.00"`) e o modal diz que a mercadoria volta ao estoque.
   */
  baixaInterna: boolean;
  formasDevolucao: FormaDevolucaoCancelamento[];
  /**
   * O valor pago em vale que volta ao vale com o cancelamento (F3-B42; D215): os pagamentos em vale da venda que nasceu
   * na v3 do `venda.finalizada`. `"0.00"` sem vale.
   */
  valorVoltaAoVale: string;
  /** O que se devolve ao cliente fora do vale: o total menos `valorVoltaAoVale` (D215). */
  valorADevolver: string;
  /**
   * A parte paga com um vale que **já foi cancelado** (F3-B50; README da API › decisão 274): não volta ao vale (nenhum
   * caixa o aceita mais e ele não se cancela de novo), entra no `valorADevolver` e na forma de devolução ou no vale
   * novo. `"0.00"` sem ela.
   */
  valorValeCancelado: string;
  /** `pdv.cancelamento_devolve_vazios` da loja (D29): os vazios trazidos na venda voltam ao cliente. */
  devolveVazios: boolean;
  /**
   * Cascos emprestados em comodato na venda que voltam no cancelamento (F3-B39; D85, D203): o saldo do cliente é
   * abatido e o modal pede para recolher os cascos com ele. Sempre, qualquer que seja o `devolveVazios`; 0 sem comodato.
   */
  cascosARecolher: number;
  avisos: AvisoCancelamentoVenda[];
  /**
   * O vale da devolução (F3-B50; D230), quando a forma vale está disponível (`formasDevolucao` com `vale`): o valor
   * (o `valorADevolver`), a validade em dias da loja, o cliente da venda e o limite acima do qual o cliente é
   * obrigatório (`pdv.vale_exige_cliente_acima`, `"0.00"` = nunca). `null` sem a forma vale.
   */
  vale: {
    validadeDias: number;
    exigeClienteAcima: string;
    exigeCliente: boolean;
    exigeConferencia: boolean;
    clienteId: string | null;
    clienteNome: string | null;
  } | null;
  /**
   * F4-B17, com `financeiro.integracao_ligada`: as contas correntes de onde o dinheiro devolvido (`dinheiro_cofre`)
   * pode sair (ativas, visíveis ao usuário, da loja da venda ou da empresa, D311). Vazia com a chave desligada (o
   * dinheiro só fica registrado, sem conta corrente).
   */
  contasDevolucao: ContaDevolucaoOpcao[];
  /** A conta padrão (a de destino da sangria da loja, senão a "Caixa – loja"), quando está em `contasDevolucao`. */
  contaDevolucaoPadraoId: string | null;
}

/**
 * A resposta do `POST /vendas/:id/cancelar`: o detalhe da venda e, na devolução em vale (F3-B50; D230), o vale emitido
 * com os 4 dígitos, que só aparecem aqui.
 */
export interface RespostaCancelarVenda extends VendaDetalhe {
  valeEmitido: ValeEmitidoErp | null;
}

// ---------------------------------------------------------------------------------------------------------------
// Reforço e abertura (15.2) e sangria (15.3): `movimentos_caixa`

export const TIPOS_MOVIMENTO_REFORCO = ['abertura', 'reforco'] as const;
/** A sangria do próprio fechamento (`sangria_fechamento`) também é retirada da gaveta (14.9, cálculo do dinheiro). */
export const TIPOS_MOVIMENTO_SANGRIA = ['sangria', 'sangria_fechamento'] as const;
export const ROTULOS_TIPO_MOVIMENTO_CAIXA: Record<string, string> = {
  abertura: 'Abertura',
  reforco: 'Reforço',
  sangria: 'Sangria',
  sangria_fechamento: 'Sangria de fechamento',
  estorno_venda: 'Estorno de venda',
  devolucao_troca: 'Devolução de troca',
};
export const SITUACOES_MOVIMENTO_CAIXA = ['ativos', 'cancelados', 'todos'] as const;
export const ORDENACOES_MOVIMENTOS_CAIXA = ['data', 'valor', 'tipo', 'loja', 'operador'] as const;

const filtroMovimentosBase = paginacaoQuerySchema.extend({
  dataInicial: data,
  dataFinal: data,
  lojaId: uuidOpcional,
  numeroCaixa: z.preprocess(vazioIndefinido, z.coerce.number().int().min(0).max(999).optional()),
  operadorId: uuidOpcional,
  situacao: z.preprocess(vazioIndefinido, z.enum(SITUACOES_MOVIMENTO_CAIXA).default('todos')),
  sessaoCaixaId: uuidOpcional,
  treino,
});
export const filtroReforcosSchema = filtroMovimentosBase.extend({
  tipo: z.preprocess(vazioIndefinido, z.enum(TIPOS_MOVIMENTO_REFORCO).optional()),
});
export type FiltroReforcos = z.infer<typeof filtroReforcosSchema>;
export const filtroSangriasSchema = filtroMovimentosBase.extend({
  tipo: z.preprocess(vazioIndefinido, z.enum(TIPOS_MOVIMENTO_SANGRIA).optional()),
});
export type FiltroSangrias = z.infer<typeof filtroSangriasSchema>;

export interface MovimentoCaixaResumo {
  id: string;
  tipo: string;
  ocorridoEm: string;
  diaOperacional: string;
  valor: string;
  lojaId: string;
  lojaCodigo: number;
  lojaNome: string;
  lojaTreino: boolean;
  numeroCaixa: number;
  operadorNome: string | null;
  /** Usuário que retirou, ou o nome livre (sangria). */
  quemRetira: string | null;
  cancelado: boolean;
}

export interface PaginaMovimentosCaixa {
  itens: MovimentoCaixaResumo[];
  total: number;
  pagina: number;
  tamanho: number | 'todos';
  /** Totalizador de valor (15.2): só os movimentos não cancelados do filtro. */
  totais: { quantidade: number; valor: string };
}

export interface MovimentoCaixaDetalhe extends MovimentoCaixaResumo {
  sessaoCaixaId: string;
  terminalId: string;
  terminalDescricao: string | null;
  operadorId: string;
  quemRetiraUsuarioNome: string | null;
  quemRetiraNome: string | null;
  observacao: string | null;
  infAdicionais: string | null;
  formaPagamentoDescricao: string | null;
  autorizadoPorNome: string | null;
  canceladoEm: string | null;
  canceladoPorNome: string | null;
  autorizadoCancelamentoPorNome: string | null;
  motivoCancelamento: string | null;
}

/** Quantas vias o comprovante de reforço e de sangria imprime (ERP 15.3: 2 vias, uma fica no caixa, outra com quem leva). */
export const VIAS_COMPROVANTE_MOVIMENTO = ['Via do caixa', 'Via de quem retira'] as const;

/**
 * `GET /movimentos-caixa/:id/comprovante` (`movimentos_caixa.imprimir`; ERP 15.2 e 15.3 "Imprimir comprovante"; Fase 3,
 * F3-B9): o que sai no papel, num layout fixo impresso pelo navegador (não há tipo de template para ele em
 * `TIPOS_TEMPLATE`): a empresa e a loja do movimento (sem exigir `empresa.ver`, como o romaneio), e o movimento.
 */
export interface ComprovanteMovimentoCaixa {
  empresa: { razaoSocial: string; nomeFantasia: string | null; cnpj: string };
  loja: { codigo: number; nome: string; razaoSocial: string | null; cnpj: string | null };
  movimento: MovimentoCaixaDetalhe;
  /** Quando o comprovante foi gerado (relógio do servidor). */
  geradoEm: string;
}

// ---------------------------------------------------------------------------------------------------------------
// Fechamento de caixa / troca de turno (14.9): `sessoes_caixa` + `fechamentos_caixa`

/**
 * As quatro situações do filtro (ERP 14.9; MD 3.12.4): `aberta`, `fechada` (fechada e ainda sem conferência, inclusive
 * a fechada pela nuvem cujo `caixa.fechado` não chegou), `conferida` e `divergente`. As duas últimas são **derivadas**
 * de `conferencias_caixa` (Fase 3, F3-B9): o `ck_sessoes_caixa_status`, que desce ao caixa, não muda.
 */
export const SITUACOES_SESSAO_CAIXA = ['aberta', 'fechada', 'conferida', 'divergente'] as const;
export type SituacaoSessaoCaixa = (typeof SITUACOES_SESSAO_CAIXA)[number];
export const ROTULOS_SITUACAO_SESSAO: Record<string, string> = {
  aberta: 'Aberta',
  fechada: 'Fechada',
  fechada_forcado: 'Fechada pela nuvem',
  conferida: 'Conferida',
  divergente: 'Divergente',
};
export const ROTULOS_TIPO_FECHAMENTO: Record<string, string> = {
  fechamento: 'Fechamento',
  troca_turno: 'Troca de turno',
};
export const ROTULOS_FECHAMENTO_FORCADO: Record<string, string> = {
  substituicao_terminal: 'substituição do terminal',
  revogacao_terminal: 'revogação do terminal',
};
export const ORDENACOES_SESSOES_CAIXA = [
  'data',
  'loja',
  'operador',
  'calculado',
  'informado',
  'diferenca',
] as const;

export const filtroSessoesCaixaSchema = paginacaoQuerySchema.extend({
  lojaId: uuidOpcional,
  dataInicial: data,
  dataFinal: data,
  numeroCaixa: z.preprocess(vazioIndefinido, z.coerce.number().int().min(0).max(999).optional()),
  operadorId: uuidOpcional,
  situacao: z.preprocess(vazioIndefinido, z.enum(SITUACOES_SESSAO_CAIXA).optional()),
  somenteComDiferenca: z
    .preprocess(vazioIndefinido, z.enum(['true', 'false']).default('false'))
    .transform((v) => v === 'true'),
  treino,
});
export type FiltroSessoesCaixa = z.infer<typeof filtroSessoesCaixaSchema>;

export interface SessaoCaixaResumo {
  id: string;
  lojaId: string;
  lojaCodigo: number;
  lojaNome: string;
  lojaTreino: boolean;
  numeroCaixa: number;
  diaOperacional: string;
  abertaEm: string;
  fechadaEm: string | null;
  /** Operador da sessão (o "Usuário Anterior" de quem encerrou). */
  operadorNome: string | null;
  usuarioSubsequenteNome: string | null;
  /**
   * `aberta`, `fechada`, `conferida`, `divergente` ou `fechada_forcado`: fechada pela nuvem na substituição/revogação
   * do terminal e cujo `caixa.fechado` ainda não chegou. Quando o fechamento tardio do terminal antigo chega, a sessão
   * volta a `fechada` (a marca de que a nuvem a fechou fica em `fechamentoForcadoMotivo`, no detalhe). `conferida` e
   * `divergente` vêm da conferência do gerente (`conferencias_caixa`, F3-B9).
   */
  situacao: string;
  /** `null` enquanto o `caixa.fechado` não chegou (sessão aberta ou fechada à força). */
  tipoFechamento: string | null;
  valorCaixa: string | null;
  totalCalculado: string | null;
  totalInformado: string | null;
  diferenca: string | null;
  /** Soma do conferido pelo gerente (F3-B9); `null` sem conferência. */
  totalConferido: string | null;
  /** Conferido − calculado (a soma das formas); `null` sem conferência. */
  diferencaConferida: string | null;
}

export interface PaginaSessoesCaixa {
  itens: SessaoCaixaResumo[];
  total: number;
  pagina: number;
  tamanho: number | 'todos';
  totais: { calculado: string; informado: string; diferenca: string };
}

export interface FormaFechamentoDetalhe {
  formaPagamentoId: string;
  descricaoForma: string;
  tipoForma: string;
  /** Calculado pelo PDV no fechamento (o operador não viu, fechamento cego, O3). */
  valorCalculado: string;
  /** Contado pelo operador no PDV. */
  valorInformado: string;
  diferenca: string;
  quantidadePagamentos: number;
}

export interface MovimentoSessaoDetalhe {
  id: string;
  tipo: string;
  ocorridoEm: string;
  valor: string;
  formaPagamentoDescricao: string | null;
  quemRetira: string | null;
  observacao: string | null;
  cancelado: boolean;
}

export interface SessaoCaixaDetalhe extends SessaoCaixaResumo {
  caixaId: string;
  terminalId: string;
  terminalDescricao: string | null;
  operadorId: string;
  fundoTroco: string;
  aberturaAutomatica: boolean;
  sessaoAnteriorId: string | null;
  valorRecebidoAnterior: string | null;
  diferencaRecebimento: string | null;
  fechamentoForcadoMotivo: string | null;
  /** Do `caixa.fechado`; `null` enquanto não chegou. */
  fechamento: {
    id: string;
    tipo: string;
    zeraCaixa: boolean;
    ocorridoEm: string;
    fechamentoCego: boolean;
    recontagem: boolean;
    justificativa: string | null;
    usuarioAnteriorNome: string | null;
    usuarioSubsequenteNome: string | null;
    /** Resumo que o PDV mandou (`fechamentos_caixa.resumo`, SYNC 9.6), como veio. */
    resumo: Record<string, unknown>;
  } | null;
  formas: FormaFechamentoDetalhe[];
  /**
   * Cálculo do dinheiro (PDV 20.4) refeito na nuvem com o que já chegou da sessão: fundo + vendas em dinheiro −
   * troco de outras formas + reforços − sangrias − estornos em dinheiro − devoluções + recebimentos de crediário em
   * dinheiro (F4-B25b: os da sessão menos os cancelados nela) = esperado na gaveta antes da sangria do fechamento.
   * Diferente do calculado do PDV quando ainda falta evento da sessão (pendente ou retido).
   */
  calculoDinheiro: {
    fundoTroco: string;
    vendasDinheiro: string;
    trocoOutrasFormas: string;
    reforcos: string;
    sangrias: string;
    estornosDinheiro: string;
    devolucoes: string;
    /** Σ recebimentos de crediário em dinheiro feitos na sessão − os cancelados nela (F4-B25b; PDV 16.13). */
    recebimentosCrediarioDinheiro: string;
    esperado: string;
    sangriaFechamento: string;
  };
  movimentos: MovimentoSessaoDetalhe[];
  /**
   * Vendas gravadas na sessão: as canceladas entram na quantidade delas, não no total. A baixa interna (F3-B52b; PDV
   * 16.14), finalizada ou cancelada, fica fora das duas, como no resumo diário do caixa; a finalizada é contada em
   * `baixasInternas`, com o valor de venda em `totalBaixasInternas` (não é faturamento).
   */
  vendas: {
    quantidade: number;
    total: string;
    canceladas: number;
    totalCanceladas: string;
    baixasInternas: number;
    totalBaixasInternas: string;
  };
  /** A conferência do gerente (F3-B9); `null` enquanto ninguém conferiu. */
  conferencia: ConferenciaCaixaDetalhe | null;
  /**
   * `pdv.tolerancia_diferenca_caixa` da loja **agora** (D114): a diferença de cada forma até este valor, para mais ou
   * para menos, ainda é "Conferida". A tela usa para o selo ao vivo; conferir de novo usa o valor de agora.
   */
  toleranciaConferencia: string;
  /**
   * Por que a sessão ainda não se confere (`null` = pode conferir): aberta, ou fechada pela nuvem sem o fechamento do
   * caixa (padrão da Fase 3: a conferência só existe para sessão com `fechamentos_caixa`).
   */
  motivoSemConferencia: string | null;
  /** Avisos que não impedem a conferência (eventos do turno em erro ou retidos, cálculo da nuvem diferente). */
  avisosConferencia: AvisoConferenciaCaixa[];
  /**
   * A quebra/sobra do dinheiro no financeiro (Fase 4, F4-B18; F4-Q4 = D297): as contas do fechamento que valem agora
   * (a da conferência atual ou, antes dela, a automática do que o operador contou); as estornadas pelo refazer ficam
   * fora. Vazio sem diferença no dinheiro ou com a integração do financeiro desligada.
   */
  quebraSobra: QuebraSobraDetalhe[];
}

/** Uma conta de quebra ou sobra de caixa (origem `fechamento_caixa`), com o link para o detalhe dela no ERP. */
export interface QuebraSobraDetalhe {
  id: string;
  codigo: number;
  /** `pagar` = quebra (faltou dinheiro); `receber` = sobra. */
  tipo: 'receber' | 'pagar';
  descricao: string;
  valorTotal: string;
  /** Lançada pelo que o operador contou no fechamento (`financeiro.lanca_quebra_automatica`), antes da conferência. */
  automatica: boolean;
}

// ---------------------------------------------------------------------------------------------------------------
// Conferência do fechamento (ERP 14.9; MD 3.12.4; Fase 3, F3-B9; D114)

/** Até quantos caracteres a observação da conferência guarda (`conferencias_caixa.observacao`). */
export const OBSERVACAO_CONFERENCIA_MAX = 2000;

/**
 * Valor conferido por forma em **texto decimal** (nunca `number`: dinheiro não passa por ponto flutuante, ADR-05), com
 * vírgula ou ponto e até 2 casas, ≥ 0 (`ck_conferencias_caixa_formas_valor`); normalizado para `'223.50'`.
 */
const valorConferido = z
  .string('Informe o valor conferido')
  .trim()
  .regex(/^\d{1,13}([.,]\d{1,2})?$/, 'Valor inválido: use até 2 casas decimais, sem sinal')
  .transform((v) => decTexto(v.replace(',', '.'), 2));

/**
 * `POST /sessoes-caixa/:id/conferir` (`fechamentos_caixa.conferir`): o valor conferido de **cada** forma do
 * fechamento (o dinheiro recontado no cofre, os comprovantes de cartão) e a observação. `versao` é a da conferência que
 * a tela leu: `null` na primeira; refazer (D114) manda a versão lida, e outra conferência gravada no meio é 409.
 */
export const conferirSessaoSchema = z.object({
  versao: z.number().int().min(0).nullable().default(null),
  formas: z
    .array(z.object({ formaPagamentoId: z.uuid('Forma inválida'), valorConferido }))
    .max(100)
    .refine((fs) => new Set(fs.map((f) => f.formaPagamentoId.toLowerCase())).size === fs.length, {
      message: 'Forma de pagamento repetida',
    }),
  observacao: textoOpcional(OBSERVACAO_CONFERENCIA_MAX),
});
export type ConferirSessao = z.infer<typeof conferirSessaoSchema>;
export type ConferirSessaoEntrada = z.input<typeof conferirSessaoSchema>;

export const SITUACOES_CONFERENCIA = ['conferida', 'divergente'] as const;
export type SituacaoConferencia = (typeof SITUACOES_CONFERENCIA)[number];

/** Diferença da forma na conferência: conferido − calculado (o calculado do caixa, `fechamentos_caixa_formas`). */
export function diferencaConferencia(valorConferido: Valor, valorCalculado: Valor): string {
  return decTexto(dec(valorConferido).minus(dec(valorCalculado)), 2);
}

/**
 * Situação da conferência (D114 = F3-Q44 (A)): "Conferida" quando a diferença de **cada** forma (conferido −
 * calculado), em valor absoluto, está dentro da tolerância (`pdv.tolerancia_diferenca_caixa` da loja, padrão R$ 0,00:
 * aí qualquer centavo já é "Divergente"); senão "Divergente". A forma sem venda (calculado 0) conferida em 0 não
 * diverge; conferida acima de 0, diverge como qualquer outra. Sem forma nenhuma, não há o que divergir.
 */
export function situacaoConferencia(
  formas: ReadonlyArray<{ valorCalculado: Valor; valorConferido: Valor }>,
  tolerancia: Valor,
): SituacaoConferencia {
  const limite = dec(tolerancia).abs();
  const diverge = formas.some((f) =>
    dec(f.valorConferido).minus(dec(f.valorCalculado)).abs().greaterThan(limite),
  );
  return diverge ? 'divergente' : 'conferida';
}

export interface FormaConferenciaDetalhe {
  formaPagamentoId: string;
  valorConferido: string;
  /** Conferido − calculado do caixa. */
  diferenca: string;
}

export interface ConferenciaCaixaDetalhe {
  id: string;
  /** Para refazer (`conferirSessaoSchema.versao`). */
  versao: number;
  situacao: SituacaoConferencia;
  conferidoEm: string;
  conferidoPorNome: string | null;
  observacao: string | null;
  totalConferido: string;
  /** Conferido − calculado, somado. */
  diferenca: string;
  formas: FormaConferenciaDetalhe[];
}

/**
 * Aviso da conferência (não impede): `eventos_pendentes` = eventos do turno em erro ou retidos na nuvem (o que o
 * caixa calculou ainda não está todo aqui); `calculo_divergente` = o cálculo do dinheiro refeito na nuvem difere do
 * calculado que o caixa mandou.
 */
export interface AvisoConferenciaCaixa {
  codigo: 'eventos_pendentes' | 'calculo_divergente';
  mensagem: string;
}

/** Resposta do `POST /sessoes-caixa/:id/conferir`: o detalhe atualizado da sessão. */
export type RespostaConferirSessao = SessaoCaixaDetalhe;
