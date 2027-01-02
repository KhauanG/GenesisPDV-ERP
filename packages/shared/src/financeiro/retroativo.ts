/**
 * O reprocessamento retroativo do financeiro (Fase 4, F4-B19 e F4-B19b; ERP 14.10; plano da Fase 4 › F4-B19 e F4-B19b;
 * README da API › decisões 327 e 328): o que a tarefa `reprocessar_financeiro` e o `db:reprocessar-financeiro`
 * devolvem nos dois modos (`gerar` grava o que falta; `conferir` só compara o esperado com o gravado) e o que a aba
 * Financeiro de Configurações mostra antes de ligar a integração (o checklist) e depois (as últimas execuções).
 */

/** O tipo da tarefa "Gerar o financeiro do passado". */
export const TAREFA_REPROCESSAR_FINANCEIRO = 'reprocessar_financeiro';

/**
 * As fases, na ordem em que o retroativo percorre: cada venda antes da consolidação da sessão dela, os recebimentos de
 * crediário no caixa depois das vendas (a baixa precisa da parcela a prazo da venda; F4-B25), a sessão antes do estorno
 * da venda quitada cancelada (que estorna a conta da sessão), e a conferência por último.
 */
export const FASES_RETROATIVO_FINANCEIRO = [
  'vendas',
  'recebimentos',
  'sessoes',
  'movimentos',
  'cancelamentos',
  'devolucoes',
  'trocas',
  'resgates',
  'conferencias',
] as const;
export type FaseRetroativoFinanceiro = (typeof FASES_RETROATIVO_FINANCEIRO)[number];

export const ROTULOS_FASE_RETROATIVO: Readonly<Record<FaseRetroativoFinanceiro, string>> = {
  vendas: 'Vendas (caixa e ERP)',
  recebimentos: 'Recebimentos de crediário no caixa',
  sessoes: 'Consolidação das sessões de caixa',
  movimentos: 'Aberturas, reforços e sangrias',
  cancelamentos: 'Cancelamentos de venda',
  devolucoes: 'Devoluções pelo ERP',
  trocas: 'Trocas em dinheiro no caixa',
  resgates: 'Resgates de vale em dinheiro',
  conferencias: 'Conferências (quebra e sobra)',
};

/** O que aconteceu com os documentos de uma fase. */
export interface ContagemFaseRetroativo {
  /** Documentos lidos. */
  documentos: number;
  /** Gravaram algo agora (uma conta, uma baixa, um movimento, um estorno). */
  gerados: number;
  /** Já estavam em dia (o que a integração online ou a execução anterior gravou). */
  emDia: number;
  /** Sem financeiro a gerar (a sessão por venda, o movimento cancelado sem original, o fechamento sem conferência). */
  semFinanceiro: number;
  /** Ficaram pendentes (o `FINANCEIRO_PENDENTE` aberto, com o cadastro a corrigir). */
  pendentes: number;
  /** Falharam por um erro que não é de cadastro (no resultado, até 50 com a mensagem). */
  erros: number;
}

/** O resultado da execução (o `resultado` da tarefa e a saída do comando). */
export interface ResultadoRetroativoFinanceiro {
  modo: 'gerar';
  fases: Record<FaseRetroativoFinanceiro, ContagemFaseRetroativo>;
  /** Os `FINANCEIRO_PENDENTE` que esta execução fechou (o cadastro já corrigido). */
  pendentesFechados: number;
  /** Transações (lotes) com a 7300001. */
  lotes: number;
  /** Pessoas com o crédito refeito no fim dos lotes. */
  pessoasRecalculadas: number;
  /** Quanto cada lote segurou a 7300001, em ms (o p50, o p95 e o maior). */
  trava: { p50: number | null; p95: number | null; maximo: number | null };
  duracaoMs: number;
  /** Na leitura (o estado e o `GET /tarefas`), só para quem vê todas as lojas (os outros recebem `[]`). */
  erros: { fase: FaseRetroativoFinanceiro; documentoId: string; mensagem: string }[];
}

/** Os dois modos da tarefa e do comando (`--conferir`). */
export const MODOS_REPROCESSAR_FINANCEIRO = ['gerar', 'conferir'] as const;
export type ModoReprocessarFinanceiro = (typeof MODOS_REPROCESSAR_FINANCEIRO)[number];

/**
 * O que a comparação olha (README da API › decisão 328): as contas de cada documento (venda, baixa interna, estorno,
 * devolução do cartão), a consolidação da sessão por forma × conta corrente, a quebra/sobra pelo líquido da sessão e os
 * movimentos do caixa (abertura, reforço, sangria, devolução em dinheiro) pelo líquido por conta corrente.
 */
export const GRUPOS_CONFERENCIA_FINANCEIRO = ['conta', 'sessao', 'quebra', 'movimento'] as const;
export type GrupoConferenciaFinanceiro = (typeof GRUPOS_CONFERENCIA_FINANCEIRO)[number];

export const ROTULOS_GRUPO_CONFERENCIA: Readonly<Record<GrupoConferenciaFinanceiro, string>> = {
  conta: 'Conta do documento',
  sessao: 'Consolidação da sessão',
  quebra: 'Quebra/sobra',
  movimento: 'Movimento do caixa',
};

/**
 * - `falta`: o esperado não está gravado; `sobra`: gravado sem o esperado; `divergente`: os dois, com conteúdo diferente;
 * - `pendente`: o documento não gera (o cadastro a corrigir, o mesmo `FINANCEIRO_PENDENTE` do gerar);
 * - `a_fazer`: o gravado ainda espera uma operação (a baixa a estornar, a parcela a cancelar, o a prazo a abater), que o
 *   "Gerar o financeiro do passado" faz.
 */
export const TIPOS_DIFERENCA_FINANCEIRO = ['falta', 'sobra', 'divergente', 'pendente', 'a_fazer'] as const;
export type TipoDiferencaFinanceiro = (typeof TIPOS_DIFERENCA_FINANCEIRO)[number];

export const ROTULOS_TIPO_DIFERENCA: Readonly<Record<TipoDiferencaFinanceiro, string>> = {
  falta: 'Falta no financeiro',
  sobra: 'Sobra no financeiro',
  divergente: 'Valores diferentes',
  pendente: 'Pendente de cadastro',
  a_fazer: 'Falta completar',
};

/** Uma diferença do conferir (a lista exportável). */
export interface DiferencaFinanceiro {
  tipo: TipoDiferencaFinanceiro;
  grupo: GrupoConferenciaFinanceiro;
  /** A chave normalizada (decisão 328), para achar o lançamento. */
  chave: string;
  /** O documento, como a pessoa o reconhece (o número da venda, o caixa e o dia da sessão). */
  documento: string;
  lojaId: string | null;
  loja: string | null;
  /** O dia do lançamento (`aaaa-mm-dd`). */
  dia: string | null;
  formaPagamentoId: string | null;
  forma: string | null;
  /** O valor esperado e o gravado (o total da conta, o líquido do movimento ou da quebra), `null` do lado que falta. */
  esperado: string | null;
  gravado: string | null;
  /** O que difere (os campos) ou o motivo da pendência. */
  detalhe: string;
}

/** O resumo das diferenças por loja × dia × forma. */
export interface ResumoDiferencasFinanceiro {
  lojaId: string | null;
  loja: string | null;
  dia: string | null;
  formaPagamentoId: string | null;
  forma: string | null;
  diferencas: number;
  esperado: string;
  gravado: string;
}

/** O resultado do modo `conferir` (nada é gravado no financeiro). */
export interface ResultadoConferenciaFinanceiro {
  modo: 'conferir';
  /** Documentos lidos, por fase (os mesmos do `gerar`). */
  documentos: Record<FaseRetroativoFinanceiro, number>;
  /** Itens normalizados comparados (o esperado e o gravado). */
  itens: { esperados: number; gravados: number };
  /** Todas as diferenças achadas (a lista guarda até `LIMITE_DIFERENCAS_CONFERENCIA`). */
  totalDiferencas: number;
  diferencas: DiferencaFinanceiro[];
  resumo: ResumoDiferencasFinanceiro[];
  duracaoMs: number;
  erros: { fase: FaseRetroativoFinanceiro; documentoId: string; mensagem: string }[];
  /**
   * Só na leitura (o estado da aba, `GET /financeiro/integracao`, e o `GET /tarefas`): a lista, o resumo e os erros por
   * documento vieram vazios porque quem lê não pode conferir (`configuracoes.ver` + as permissões do gerar). As
   * contagens ficam.
   */
  detalheOculto?: boolean;
  /**
   * No estado, no `GET /tarefas` e no Exportar de quem só vê algumas lojas: a lista e o resumo só dessas lojas (o
   * total, pelo resumo delas), sem as diferenças sem loja e os erros por documento (a conferência é da empresa
   * inteira).
   */
  somenteLojasPermitidas?: boolean;
}

/** Quantas diferenças o resultado guarda (o resumo conta todas; acima disso, o Exportar traz só as guardadas). */
export const LIMITE_DIFERENCAS_CONFERENCIA = 5000;
/** Quantas diferenças o estado da aba Financeiro traz (o Exportar traz todas as guardadas). */
export const DIFERENCAS_NA_TELA = 100;

export type ResultadoReprocessarFinanceiro = ResultadoRetroativoFinanceiro | ResultadoConferenciaFinanceiro;

export function contagemVaziaRetroativo(): Record<FaseRetroativoFinanceiro, ContagemFaseRetroativo> {
  return Object.fromEntries(
    FASES_RETROATIVO_FINANCEIRO.map((f) => [
      f,
      { documentos: 0, gerados: 0, emDia: 0, semFinanceiro: 0, pendentes: 0, erros: 0 },
    ]),
  ) as Record<FaseRetroativoFinanceiro, ContagemFaseRetroativo>;
}

/** Uma forma de pagamento ativa sem o que o financeiro dela precisa. */
export interface FormaSemCadastroFinanceiro {
  id: string;
  descricao: string;
  /** O que falta, em português (`Sem conta corrente`, `Plano de contas inativo`…). */
  faltas: string[];
}

/** `GET /financeiro/integracao`: o estado da integração automática e o checklist. */
export interface EstadoIntegracaoFinanceira {
  ligada: boolean;
  checklist: {
    formas: FormaSemCadastroFinanceiro[];
    /** Lojas sem a conta "Caixa – loja" ativa (onde entra o dinheiro do caixa). */
    lojasSemCaixaLoja: { id: string; nome: string }[];
    /** Lojas sem a conta de destino da sangria (o cofre; sem ela, a sangria fica pendente). */
    lojasSemDestinoSangria: { id: string; nome: string }[];
    /** As chaves que ficam fixas depois de ligar (`CHAVES_CONGELADAS_INTEGRACAO`), com o valor da empresa. */
    chavesCongeladas: { chave: string; valor: unknown }[];
  };
  /** A última execução de "Gerar o financeiro do passado" (de qualquer usuário), ou `null`. */
  ultimaExecucao: ExecucaoReprocessarFinanceiro<ResultadoRetroativoFinanceiro> | null;
  /** A última execução do "Conferir" (F4-B19b), ou `null`. */
  ultimaConferencia: ExecucaoReprocessarFinanceiro<ResultadoConferenciaFinanceiro> | null;
}

/** Uma execução da tarefa `reprocessar_financeiro`, num dos modos. */
export interface ExecucaoReprocessarFinanceiro<R> {
  tarefaId: string;
  status: string;
  progressoPct: number;
  mensagem: string | null;
  erro: string | null;
  criadoEm: string;
  concluidaEm: string | null;
  usuarioNome: string | null;
  resultado: R | null;
}
