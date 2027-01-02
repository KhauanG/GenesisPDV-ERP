/**
 * Início – Dashboard (ERP 6): filtros Mês/Ano e Loja, cards (pessoas, produtos, vendas, contas do mês) e os painéis
 * por permissão. Pessoas, produtos, vendas do PDV (Fase 1C, C12: pelo dia operacional, D7), PDVs e estoque abaixo do
 * mínimo são reais; as contas do mês e o painel "Contas vencendo hoje" chegaram com a Fase 4 (F4-B12).
 */
import { z } from 'zod';
import type { RecursoAcimaDaVersao } from './configuracoes.js';
import { FILTROS_TREINO } from './vendas.js';

export const dashboardQuerySchema = z.object({
  /** `AAAA-MM`; padrão = mês atual no fuso da empresa. */
  mes: z
    .string()
    .regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Use AAAA-MM')
    .optional(),
  /** Vazio = todas as lojas permitidas. */
  lojaId: z.preprocess((v) => (v === '' ? undefined : v), z.uuid().optional()),
  /** Lojas de treino (O10): fora por padrão; a loja escolhida em `lojaId` aparece mesmo sendo de treino. */
  treino: z.preprocess((v) => (v === '' ? undefined : v), z.enum(FILTROS_TREINO).default('excluir')),
});
export type DashboardQuery = z.infer<typeof dashboardQuerySchema>;

export interface VendasLojaDashboard {
  lojaId: string;
  lojaCodigo: number;
  lojaNome: string;
  lojaTreino: boolean;
  /** Dia operacional de hoje na loja (fuso e hora de corte dela, D7). */
  totalDia: string;
  quantidadeDia: number;
  totalMes: string;
  quantidadeMes: number;
  /** O valor devolvido pelas trocas do dia e do mês (pelo dia operacional da troca; F3-B50A, D221). */
  devolvidoDia: string;
  devolvidoMes: string;
}

/** Máximo de alertas e de sessões listados nos painéis do Dashboard (o total vem à parte). */
export const MAXIMO_ITENS_PAINEL_DASHBOARD = 10;

/** Alerta crítico aberto no painel do Dashboard (O11; SYNC 11.3–11.4, ERP 12.5). */
export interface AlertaCriticoDashboard {
  id: string;
  tipo: string;
  titulo: string;
  mensagem: string | null;
  lojaNome: string | null;
  /** Terminal do alerta (o detalhe dele, ERP 12.4, é onde se decide: reprocessar, descartar, "Ciente"). */
  terminalId: string | null;
  /** O vale do alerta de vale (F3-B50; D231): o link leva a `/vendas/vales/:id`, onde fica o "Ciente". */
  valeId: string | null;
  /** A venda do `CANCELAMENTO_DE_VENDA_COM_TROCA` (F3-B50; D231): o link leva ao detalhe dela, com o "Ciente". */
  vendaId: string | null;
  /**
   * A sessão de caixa do `FINANCEIRO_PENDENTE` da consolidação ou de um movimento da gaveta (F4-B16): o link leva à
   * conferência dela (`/financeiro/fechamentos-caixa/:id`). Opcional: a API anterior ao F4-B16 não o manda.
   */
  sessaoId?: string | null;
  criadoEm: string;
}

/**
 * Um cliente com o `LIMITE_CREDITO_EXCEDIDO` aberto (F4-B24; SYNC 14.3) no painel "Clientes acima do limite de crédito":
 * o saldo em aberto passou do limite numa venda aceita (o caixa offline, a liberação do supervisor, a confirmação do
 * ERP), e o escritório decide (cobrar, ajustar o limite, bloquear o crédito) no cadastro dele, para onde o link leva.
 */
export interface ClienteAcimaDoLimiteDashboard {
  alertaId: string;
  pessoaId: string;
  pessoaNome: string | null;
  /** `aviso`: alguma venda passou do limite sem a liberação (a corrida dos caixas offline, D9); `info`: todas com ela. */
  severidade: 'info' | 'aviso';
  limite: string | null;
  saldoAberto: string | null;
  excedido: string | null;
  /** A última mudança do alerta (a venda que entrou nele, a baixa que refez o saldo). */
  atualizadoEm: string;
}

/**
 * Um recebimento de crediário do caixa a conferir (F4-B25; SYNC 9.25): o `RECEBIMENTO_CREDIARIO_A_MAIOR` (o excedente
 * virou crédito do cliente) ou o `RECEBIMENTO_CREDIARIO_DIVERGENTE` (os juros, a multa ou o saldo que o caixa via
 * diferentes dos da nuvem) aberto, com o link ao cadastro do cliente e à sessão de caixa.
 */
export interface RecebimentoCrediarioDashboard {
  alertaId: string;
  tipo: string;
  /** `aviso`: o a maior; `info`: o divergente. */
  severidade: 'info' | 'aviso';
  pessoaId: string | null;
  pessoaNome: string | null;
  sessaoCaixaId: string | null;
  lojaNome: string | null;
  /** O que virou crédito do cliente (só no a maior). */
  excedente: string | null;
  criadoEm: string;
}

/**
 * Caixa ativo abaixo da versão de um recurso com trava já ligado na loja dele (F3-B52c; D239): as promoções ou o
 * comodato ligados, ou a forma de baixa interna oferecida no PDV. Ele cobra diferente dos caixas atualizados.
 */
export interface CaixaAbaixoDeRecursoDashboard {
  terminalId: string;
  lojaNome: string | null;
  numeroCaixa: number;
  descricao: string | null;
  versaoApp: string | null;
  recursos: RecursoAcimaDaVersao[];
}

/** Uma parcela em aberto que vence hoje no fuso da loja da conta (painel "Contas vencendo hoje", ERP 6; F4-B12). */
export interface ContaVencendoHojeDashboard {
  parcelaId: string;
  contaId: string;
  contaCodigo: number;
  pessoaNome: string | null;
  descricao: string;
  numero: number;
  quantidadeParcelas: number;
  saldo: string;
  lojaNome: string;
}

/** As parcelas de um tipo que vencem hoje: quantas, o saldo de todas e as de maior saldo (top 10). */
export interface ContasVencendoHojeTipo {
  total: number;
  saldo: string;
  recentes: ContaVencendoHojeDashboard[];
}

/** Sessão de caixa aberta há mais de `pdv.horas_alerta_sessao` (ERP 14.9: "Alerta no Dashboard"). */
export interface SessaoAntigaDashboard {
  sessaoId: string;
  lojaNome: string;
  numeroCaixa: number;
  operadorNome: string | null;
  abertaEm: string;
  /** Horas inteiras desde a abertura. */
  horas: number;
}

export interface Dashboard {
  mes: string;
  /** Rótulo "Outubro/2026". */
  rotuloMes: string;
  lojaId: string | null;
  geradoEm: string;
  pessoas: { ativas: number; novasNoMes: number };
  produtos: { ativos: number; semPreco: number; ncmInvalido: number };
  /**
   * Vendas finalizadas não canceladas do mês, pelo dia operacional; as canceladas abatem (saem do total). As devoluções
   * (F3-B50A; D221): a venda continua com o total cobrado, e o mês ganha o `devolvido` das trocas (pelo dia operacional
   * da troca) e o `liquido` = total − devolvido; o ticket médio continua sobre o total.
   */
  vendas: {
    total: string;
    quantidade: number;
    ticketMedio: string;
    devolvido: string;
    liquido: string;
    porLoja: VendasLojaDashboard[];
  };
  /** Vendas por dia operacional do mês (gráfico da Fase 5), com o mesmo dia do mês anterior. */
  vendasPorDia: Array<{ dia: number; total: string; mesAnterior: string }>;
  /**
   * `null` sem `dashboard.ver_financeiro` (F4-B12): as parcelas com vencimento no mês (sem as canceladas e as
   * renegociadas) das lojas filtradas. `total` = o valor líquido delas; `recebido`/`pago` = o já baixado; `emAberto` =
   * o saldo; `atrasado` = o saldo das vencidas antes de hoje no fuso da loja da conta (parte do em aberto).
   */
  financeiro: {
    receber: { total: string; recebido: string; emAberto: string; atrasado: string };
    pagar: { total: string; pago: string; emAberto: string; atrasado: string };
  } | null;
  /**
   * O painel "Contas vencendo hoje" (ERP 6; F4-B12): as parcelas com saldo que vencem hoje no fuso da loja da conta,
   * nas lojas filtradas. Cada tipo é `null` sem o `contas_receber.ver` / `contas_pagar.ver`; o painel inteiro é `null`
   * sem nenhuma das duas.
   */
  contasVencendoHoje: { receber: ContasVencendoHojeTipo | null; pagar: ContasVencendoHojeTipo | null } | null;
  /** `null` sem `terminais.ver`. */
  pdvs: { total: number; online: number; offline: number; comPendencias: number } | null;
  /**
   * Painel mínimo de alertas críticos (Fase 1C, C14; O11): os abertos (`resolvido_em` nulo) das lojas filtradas e os
   * da empresa (sem loja), mais recentes primeiro, só dos tipos que têm onde decidir, todos do PDV e dos terminais
   * (`EVENTO_DESCARTADO`, `EVENTO_COM_ERRO` crítico, `EVENTO_DIVERGENTE`, `TERMINAL_DESATIVADO_COM_EVENTOS`,
   * `TOKEN_ANTERIOR_REUTILIZADO`, `ATIVACAO_FORCA_BRUTA`), cada um com o terminal para o link ao detalhe, onde se
   * decide (a força bruta, sem terminal, leva à listagem). Desde o F3-B50 (D231), também os críticos de Vendas
   * (`VALE_SALDO_NEGATIVO`, `VALE_INVALIDO_UTILIZADO`, `CANCELAMENTO_DE_VENDA_COM_TROCA`), com o link ao vale ou à
   * venda, para quem tem `vendas.ver`; os dos terminais continuam com `terminais.ver`. `null` sem nenhuma das duas. O
   * painel completo (todos os tipos e severidades, "Ciente" no próprio painel) é da Fase 5.
   */
  alertasCriticos: {
    total: number;
    porTipo: Array<{ tipo: string; quantidade: number }>;
    recentes: AlertaCriticoDashboard[];
  } | null;
  /**
   * Os clientes com o `LIMITE_CREDITO_EXCEDIDO` aberto (F4-B24; SYNC 14.3), o `aviso` primeiro e, dentro dele, o maior
   * excedido: o total e os 10 primeiros, com o link ao cadastro. É da pessoa em todas as lojas (o crédito é um só),
   * então não segue o filtro de loja. `null` sem `contas_receber.ver` (D306, o mesmo portão do bloco Crédito do
   * cadastro). Opcional: a API anterior ao F4-B24 não o manda.
   */
  clientesAcimaDoLimite?: { total: number; recentes: ClienteAcimaDoLimiteDashboard[] } | null;
  /**
   * Os recebimentos de crediário do caixa a conferir (F4-B25): os `RECEBIMENTO_CREDIARIO_A_MAIOR` (`aviso`) e
   * `RECEBIMENTO_CREDIARIO_DIVERGENTE` (`info`) abertos das lojas filtradas, o `aviso` primeiro e o mais novo antes: o
   * total e os 10 primeiros. `null` sem `contas_receber.ver`. Opcional: a API anterior ao F4-B25 não o manda.
   */
  recebimentosCrediario?: { total: number; recentes: RecebimentoCrediarioDashboard[] } | null;
  /**
   * Sessões de caixa ainda abertas há mais de `pdv.horas_alerta_sessao` (loja ?? empresa ?? 24 h) nas lojas filtradas,
   * da mais antiga para a mais nova: `null` sem `fechamentos_caixa.ver`.
   */
  sessoesAntigas: { total: number; recentes: SessaoAntigaDashboard[] } | null;
  /**
   * Caixas ativos das lojas filtradas abaixo da versão de um recurso com trava já ligado (F3-B52c; D239), calculado na
   * hora: some quando o caixa atualiza ou o recurso é desligado. `null` sem `terminais.ver`.
   */
  caixasAbaixoDeRecurso: { total: number; recentes: CaixaAbaixoDeRecursoDashboard[] } | null;
  /** `null` sem `estoque_saldos.ver`: produtos abaixo do estoque mínimo nas lojas filtradas (top 10). */
  estoqueBaixo: Array<{
    produtoId: string;
    produtoNome: string;
    lojaNome: string;
    quantidade: string;
    estoqueMinimo: string;
  }> | null;
}

const MESES = [
  'Janeiro',
  'Fevereiro',
  'Março',
  'Abril',
  'Maio',
  'Junho',
  'Julho',
  'Agosto',
  'Setembro',
  'Outubro',
  'Novembro',
  'Dezembro',
] as const;

/** "2026-10" → "Outubro/2026". */
export function rotuloMes(mes: string): string {
  const [ano, m] = mes.split('-');
  return `${MESES[Number(m) - 1] ?? m}/${ano}`;
}
