/**
 * O reprocessamento retroativo do financeiro (Fase 4, F4-B19; ERP 14.10; plano da Fase 4 › F4-B19; README da API ›
 * decisão 327): o que a tarefa `reprocessar_financeiro` e o `db:reprocessar-financeiro` devolvem e o que a aba
 * Financeiro de Configurações mostra antes de ligar a integração (o checklist) e depois (a última execução).
 */

/** O tipo da tarefa "Gerar o financeiro do passado". */
export const TAREFA_REPROCESSAR_FINANCEIRO = 'reprocessar_financeiro';

/**
 * As fases, na ordem em que o retroativo percorre: cada venda antes da consolidação da sessão dela, a sessão antes do
 * estorno da venda quitada cancelada (que estorna a conta da sessão), e a conferência por último.
 */
export const FASES_RETROATIVO_FINANCEIRO = [
  'vendas',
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
  erros: { fase: FaseRetroativoFinanceiro; documentoId: string; mensagem: string }[];
}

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
  ultimaExecucao: {
    tarefaId: string;
    status: string;
    progressoPct: number;
    mensagem: string | null;
    erro: string | null;
    criadoEm: string;
    concluidaEm: string | null;
    usuarioNome: string | null;
    resultado: ResultadoRetroativoFinanceiro | null;
  } | null;
}
