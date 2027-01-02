/**
 * Tela de **Auditoria** (ERP 17.3; MD 3.1.7; PR "Relatórios do dia a dia", REL-B9; README da API › decisão 251): o
 * contrato da `GET /auditoria` (a mesma rota do `Historico` dos formulários, que continua com os nomes snake_case de
 * sempre), a exportação pela rota comum dos relatórios (`GET /relatorios/auditoria/exportar`), os rótulos que a tela e
 * o Excel mostram, e a regra pura do "antes × depois" da gaveta (`diferencaCampos`).
 *
 * - **Período** (`de`..`ate`, data `AAAA-MM-DD` no fuso de Brasília ou instante ISO com fuso): sem `de` e sem registro,
 *   a consulta abre em "hoje" (ERP 17.3); com o registro (`registro_id` ou `registro_codigo`), o período é opcional (o
 *   histórico inteiro do registro). O que vier vai até `PERIODO_MAXIMO_DIAS_AUDITORIA` dias contando as pontas (sem
 *   `ate`, até hoje): a tabela é particionada por mês e cada mês a mais é uma partição a mais lida.
 * - **Registro pelo código** (`registro_codigo` + `entidade`): só nas entidades de `ENTIDADES_CODIGO_AUDITORIA`
 *   (o código interno do produto, da pessoa e do usuário; o número da venda como o caixa mostra, `L01-C02-000123`,
 *   que já traz a loja e o caixa). A API troca o código pelo id (ou pelos ids: o código do usuário excluído pode se
 *   repetir). Na venda, `vendas` e `venda` (a trilha do caixa) valem uma pela outra com o registro
 *   (`entidadesDoRegistroAuditoria`).
 */
import { z } from 'zod';
import { ORIGENS_AUDITORIA, type AcaoAuditoria, type OrigemAuditoria } from './enums.js';
import { jcs } from './jcs.js';
import { paginacaoQuerySchema, type Pagina } from './paginacao.js';
import { hojeNoFuso } from './recebimentos.js';

/** Chave da exportação (`GET /relatorios/auditoria/exportar`) e do cache da tela. */
export const RELATORIO_AUDITORIA = 'auditoria';

/** Período máximo da consulta, em dias contando as pontas (um trimestre: até 4 partições mensais). */
export const PERIODO_MAXIMO_DIAS_AUDITORIA = 92;

/**
 * Fuso das datas sem hora nos filtros e do "hoje" (o de Brasília; ERP 1.5): uma empresa trabalha num fuso só. A hora
 * mostrada na tela é a do navegador; a do Excel, a de Brasília (`dataHoraBr`, como as outras exportações).
 */
export const FUSO_AUDITORIA = 'America/Sao_Paulo';

/**
 * Entidades em que o Registro aceita o código no lugar do id, e o que é o código: o `codigo` interno do produto, da
 * pessoa e do usuário, e o `numero_exibicao` da venda (`L{loja}-C{caixa}-{número}`, MD 3.11.1: único na empresa,
 * porque leva o código da loja; a busca ignora maiúsculas). A venda vale pelas duas entidades (`vendas` e `venda`,
 * `ENTIDADES_VENDA_AUDITORIA`).
 */
export const ENTIDADES_CODIGO_AUDITORIA = ['produtos', 'pessoas', 'usuarios', 'vendas', 'venda'] as const;
export type EntidadeCodigoAuditoria = (typeof ENTIDADES_CODIGO_AUDITORIA)[number];

/**
 * As duas entidades da venda na auditoria, com o `registro_id` = o id da venda: `vendas` (o que a API grava, e o
 * cancelamento, a liberação, o tipo de preço e o acréscimo do caixa) e `venda`, no singular (a trilha própria do caixa:
 * a venda suspensa e a recuperada, os cascos descontados, o desconto no total e o cancelamento no caixa). O caixa
 * instalado continua gravando as duas; com o registro (o id ou o número), a consulta trata uma como a outra
 * (`entidadesDoRegistroAuditoria`), para a busca pela venda trazer a trilha inteira.
 */
export const ENTIDADES_VENDA_AUDITORIA = ['vendas', 'venda'] as const;

export const ehEntidadeVendaAuditoria = (entidade: string | undefined): boolean =>
  (ENTIDADES_VENDA_AUDITORIA as readonly string[]).includes(entidade ?? '');

/**
 * As entidades que o filtro de um registro (o id ou o código) pega: as duas da venda, se é uma delas; senão, a própria.
 * Sem o registro, a Entidade continua exata (`Vendas` e `Venda (caixa)` são opções diferentes na tela). Pura.
 */
export const entidadesDoRegistroAuditoria = (entidade: string): readonly string[] =>
  ehEntidadeVendaAuditoria(entidade) ? ENTIDADES_VENDA_AUDITORIA : [entidade];

const vazioIndefinido = (v: unknown) => (v === '' || v === null ? undefined : v);
const opcional = <T extends z.ZodType>(t: T) => z.preprocess(vazioIndefinido, t.optional());

const DATA = /^\d{4}-\d{2}-\d{2}$/;
const instante = z.union([z.iso.datetime({ offset: true }), z.iso.date()], 'Data inválida');

/** O dia de calendário (`AAAA-MM-DD`) de uma data ou de um instante, no fuso da auditoria. */
export function diaAuditoria(valor: string): string {
  return DATA.test(valor) ? valor : hojeNoFuso(new Date(valor), FUSO_AUDITORIA);
}

function diasEntre(inicial: string, final: string): number {
  return Math.round((Date.parse(`${final}T00:00:00Z`) - Date.parse(`${inicial}T00:00:00Z`)) / 86_400_000);
}

/**
 * O erro do período (ou `undefined`): `ate` antes de `de`, ou mais de `PERIODO_MAXIMO_DIAS_AUDITORIA` dias contando
 * as pontas. Sem `ate`, o fim é `hoje` (quem chama passa o dia de hoje no fuso da auditoria); sem `de`, não há o que
 * conferir (sem registro, a consulta abre em hoje). Pura.
 */
export function erroPeriodoAuditoria(
  de: string | undefined,
  ate: string | undefined,
  hoje: string,
): string | undefined {
  if (!de) return undefined;
  const inicial = diaAuditoria(de);
  const final = ate ? diaAuditoria(ate) : hoje;
  if (final < inicial) return 'A data final é anterior à inicial';
  if (diasEntre(inicial, final) + 1 > PERIODO_MAXIMO_DIAS_AUDITORIA)
    return `O período vai até ${PERIODO_MAXIMO_DIAS_AUDITORIA} dias`;
  return undefined;
}

/** O código de cada entidade é inteiro, menos o número da venda (`numero_exibicao`, texto). */
const CODIGO_INTEIRO = /^\d{1,9}$/;

/**
 * Os filtros da `GET /auditoria` sem a página (os da exportação; `tarefas.parametros` guarda a entrada crua, validada
 * de novo na execução), com os nomes snake_case de sempre (a rota é a do `Historico` dos formulários).
 */
const camposFiltroAuditoria = {
  de: opcional(instante),
  ate: opcional(instante),
  usuario_id: opcional(z.uuid()),
  entidade: opcional(z.string().trim().max(60)),
  registro_id: opcional(z.uuid()),
  /** Código interno (produto, pessoa, usuário) ou número da venda (`L01-C02-000123`); pede a `entidade`. */
  registro_codigo: opcional(z.string().trim().min(1).max(20)),
  acao: opcional(z.string().trim().max(40)),
  origem: opcional(z.enum(ORIGENS_AUDITORIA)),
  loja_id: opcional(z.uuid()),
  texto: opcional(z.string().trim().min(1).max(100)),
};

type CamposFiltroAuditoria = {
  de?: string;
  ate?: string;
  entidade?: string;
  registro_id?: string;
  registro_codigo?: string;
};

/** As regras entre os campos (o período com as duas pontas, que não depende do relógio, e o registro pelo código). */
function regrasFiltroAuditoria(v: CamposFiltroAuditoria, ctx: z.RefinementCtx): void {
  if (v.de && v.ate) {
    // Com as duas pontas, o "hoje" não entra (o fim é o `ate`): a conferência não depende do relógio.
    const erro = erroPeriodoAuditoria(v.de, v.ate, diaAuditoria(v.ate));
    if (erro) ctx.addIssue({ code: 'custom', path: ['ate'], message: erro });
  }
  if (v.registro_codigo === undefined) return;
  if (v.registro_id) {
    ctx.addIssue({
      code: 'custom',
      path: ['registro_codigo'],
      message: 'Informe o registro pelo id ou pelo código, não pelos dois',
    });
    return;
  }
  if (!v.entidade || !(ENTIDADES_CODIGO_AUDITORIA as readonly string[]).includes(v.entidade)) {
    ctx.addIssue({
      code: 'custom',
      path: ['entidade'],
      message: 'A busca pelo código vale para Produtos, Pessoas, Usuários e Vendas: escolha uma delas',
    });
    return;
  }
  if (!ehEntidadeVendaAuditoria(v.entidade) && !CODIGO_INTEIRO.test(v.registro_codigo))
    ctx.addIssue({ code: 'custom', path: ['registro_codigo'], message: 'O código é um número' });
}

export const filtroAuditoriaSchema = z.object(camposFiltroAuditoria).superRefine(regrasFiltroAuditoria);
export type FiltroAuditoria = z.output<typeof filtroAuditoriaSchema>;

/** A consulta da tela e do `Historico`: os filtros e a página (`tamanho` até `todos`, como sempre). */
export const consultaAuditoriaSchema = paginacaoQuerySchema
  .extend(camposFiltroAuditoria)
  .superRefine(regrasFiltroAuditoria);
export type ConsultaAuditoria = z.output<typeof consultaAuditoriaSchema>;

/**
 * Uma linha da auditoria como a API devolve (as colunas de `auditoria`, com o `antes`/`depois` redigidos para quem
 * consulta) mais o nome de quem liberou e a loja.
 */
export interface LinhaAuditoria {
  id: string;
  criadoEm: string;
  ocorridoEm: string;
  origem: string;
  usuarioId: string | null;
  usuarioNome: string | null;
  autorizadoPorId: string | null;
  /** Nome de quem liberou (`autorizado_por_id` → `usuarios.nome`); `null` sem liberação ou sem o usuário. */
  autorizadoPorNome: string | null;
  adminPlataformaId: string | null;
  terminalId: string | null;
  lojaId: string | null;
  lojaCodigo: number | null;
  lojaNome: string | null;
  entidade: string;
  registroId: string | null;
  acao: string;
  localizacao: string | null;
  descricao: string | null;
  antes: unknown;
  depois: unknown;
  ip: string | null;
  userAgent: string | null;
  requisicaoId: string | null;
  eventoId: string | null;
}

export type RespostaAuditoria = Pagina<LinhaAuditoria>;

/** Rótulos das ações (ERP 17.1); a ação fora do catálogo aparece como foi gravada (`rotuloAcaoAuditoria`). */
export const ROTULOS_ACAO_AUDITORIA: Record<AcaoAuditoria, string> = {
  criar: 'Criado',
  editar: 'Alterado',
  excluir: 'Excluído',
  restaurar: 'Restaurado',
  cancelar: 'Cancelado',
  estornar: 'Estornado',
  importar: 'Importado',
  exportar: 'Exportado',
  login: 'Login',
  login_negado: 'Login negado',
  logout: 'Saída',
  liberacao: 'Liberação',
  permissoes_alteradas: 'Permissões alteradas',
  terminal_ativado: 'Terminal ativado',
  gaveta_aberta: 'Gaveta aberta',
  efetivar: 'Efetivado',
  movimentar: 'Movimentado',
  converter: 'Convertido',
  conferir: 'Conferência',
  senha_alterada: 'Senha alterada',
  senha_redefinida: 'Senha redefinida',
  bloqueio: 'Bloqueio',
  download_xml: 'Download do XML',
  terminal_revogado: 'Terminal revogado',
  evento_descartado: 'Evento descartado',
  evento_reprocessado: 'Evento reprocessado',
  lacuna_substituida: 'Lacuna substituída',
  relogio_regrediu: 'Relógio do caixa voltou',
  acesso_suporte: 'Acesso do suporte',
  segredo_entregue: 'Segredo entregue',
  token_anterior_reutilizado: 'Token anterior reutilizado',
  hardware_alterado: 'Hardware alterado',
  idade_confirmada: 'Idade confirmada',
  idade_recusada: 'Idade recusada',
  horario_restrito_liberado: 'Horário restrito liberado',
  hash_fora_dos_limites: 'PIN fora dos limites',
  sangria_recusada: 'Sangria recusada',
  pix_confirmado_manual: 'PIX confirmado à mão',
  reimpressao: 'Reimpressão',
  pix_recebedor_alterado: 'Recebedor do PIX alterado',
  recalcular_saldos: 'Saldos recalculados',
  acao_desconhecida: 'Ação desconhecida',
  vale_conferencia_recusada: 'Conferência do vale recusada',
  consulta_cliente: 'Consulta de vendas do cliente',
  baixar: 'Baixa',
  transferir: 'Transferência',
  preco_alterado: 'Preço alterado',
  tipo_preco_alterado: 'Tipo de preço alterado',
  acrescimo_total: 'Acréscimo no total',
  lote_vencido_liberado: 'Lote vencido liberado',
  peso_digitado: 'Peso digitado',
  venda_suspensa: 'Venda suspensa',
  venda_recuperada: 'Venda recuperada',
  limite_valor_liberado: 'Limite de valor liberado',
  comodato_emprestado: 'Comodato emprestado',
  vale_conferencia_bloqueada: 'Vale bloqueado por erros na conferência',
  limite_credito_liberado: 'Limite de crédito liberado',
  senha_cliente_bloqueada: 'Senha do cliente bloqueada',
  recebimento_crediario_cancelado: 'Recebimento de crediário cancelado',
};

export const ROTULOS_ORIGEM_AUDITORIA: Record<OrigemAuditoria, string> = {
  erp: 'ERP',
  pdv: 'PDV',
  api: 'API',
  sistema: 'Sistema',
  importacao: 'Importação',
  integracao: 'Integração',
  suporte: 'Suporte',
};

/**
 * Rótulos das entidades gravadas (as tabelas; `login` e `sessoes_usuario` são as do acesso ao ERP) e as que o caixa
 * grava com nome próprio (`venda`, `item_venda`, `eventos_saida`, `terminal`, `configuracao_terminal`, `central_pdv`,
 * `tela_pdv`: o `auditoria.spec.ts` confere a lista contra o código do PDV). São as opções do filtro Entidade da tela;
 * a entidade sem rótulo (de um caixa mais novo) aparece como foi gravada (`rotuloEntidadeAuditoria`).
 */
export const ROTULOS_ENTIDADE_AUDITORIA: Readonly<Record<string, string>> = {
  acertos_estoque: 'Acertos de estoque',
  admins_plataforma: 'Administradores da plataforma',
  ativacoes_pdv: 'Ativações de PDV',
  atalhos_pdv: 'Atalhos do PDV',
  auditoria: 'Auditoria',
  cadastro_massa: 'Cadastro em massa',
  caixas: 'Caixas',
  categorias: 'Categorias',
  central_pdv: 'Central do PDV',
  cobrancas_recorrentes: 'Cobranças recorrentes',
  comandos_terminal: 'Comandos do terminal',
  configuracao_terminal: 'Configuração do terminal (caixa)',
  configuracoes: 'Configurações',
  contas_financeiras: 'Contas a pagar e a receber',
  empresa: 'Empresa',
  empresas: 'Empresas',
  estoques: 'Locais de estoque',
  eventos_recebidos: 'Eventos recebidos',
  eventos_saida: 'Eventos enviados (caixa)',
  fechamentos_caixa: 'Fechamentos de caixa',
  formas_pagamento: 'Formas de pagamento',
  gaveta: 'Gaveta',
  grupos_preco_quantidade: 'Grupos de preço por quantidade',
  item_venda: 'Itens de venda (caixa)',
  itens_venda: 'Itens de venda',
  login: 'Login',
  lojas: 'Lojas',
  marcas: 'Marcas',
  migracoes_empresas: 'Migrações',
  movimentos_caixa: 'Movimentos de caixa',
  movimentos_conta_corrente: 'Movimentos de conta corrente',
  movimentos_estoque: 'Movimentos de estoque',
  movimentos_vasilhame: 'Movimentos de vasilhame',
  ncms: 'NCMs',
  notas_entrada: 'Notas de entrada',
  numeracoes: 'Numerações',
  orcamentos: 'Orçamentos',
  pagamentos_venda: 'Pagamentos de venda',
  perfis: 'Cargos',
  pessoas: 'Pessoas',
  planos_contas: 'Plano de contas',
  produtos: 'Produtos',
  produtos_codigos_barras: 'Códigos de barras',
  promocoes: 'Promoções',
  recebimentos: 'Recebimentos',
  recebimentos_crediario: 'Recebimentos de crediário (caixa)',
  restricoes_horario_venda: 'Restrições de horário',
  saldos_estoque: 'Saldos de estoque',
  sessoes_admin: 'Sessões do suporte',
  sessoes_caixa: 'Sessões de caixa',
  sessoes_usuario: 'Sessões do ERP',
  tarefas: 'Tarefas',
  templates_documentos: 'Templates de documentos',
  tela_pdv: 'Tela do PDV',
  terminal: 'Terminal (caixa)',
  terminais: 'Terminais',
  terminais_pdv: 'Terminais de PDV',
  tipos_estoque: 'Tipos de estoque',
  transferencias_estoque: 'Transferências',
  trocas: 'Trocas',
  usuarios: 'Usuários',
  vales: 'Vales',
  venda: 'Venda (caixa)',
  vendas: 'Vendas',
};

export const rotuloAcaoAuditoria = (acao: string): string =>
  (ROTULOS_ACAO_AUDITORIA as Record<string, string>)[acao] ?? acao;
export const rotuloOrigemAuditoria = (origem: string): string =>
  (ROTULOS_ORIGEM_AUDITORIA as Record<string, string>)[origem] ?? origem;
export const rotuloEntidadeAuditoria = (entidade: string): string =>
  ROTULOS_ENTIDADE_AUDITORIA[entidade] ?? entidade;

export type SituacaoCampoAuditoria = 'incluido' | 'alterado' | 'removido' | 'igual';

export interface CampoAuditoria {
  /** O caminho do campo no objeto, com `.` entre os níveis (`lojas` é uma lista e fica inteira). */
  caminho: string;
  /** O valor antes (`undefined` = o campo não existia). */
  antes: unknown;
  depois: unknown;
  situacao: SituacaoCampoAuditoria;
}

const ehObjeto = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v) && Object.keys(v as object).length > 0;

/** Achata o objeto por caminho: objetos (não vazios) se abrem; listas, valores e nulos ficam inteiros. */
function achatar(valor: unknown, prefixo: string, saida: Map<string, unknown>): void {
  if (!ehObjeto(valor)) {
    saida.set(prefixo, valor);
    return;
  }
  for (const [k, v] of Object.entries(valor)) achatar(v, prefixo ? `${prefixo}.${k}` : k, saida);
}

/**
 * O "antes × depois" da gaveta (ERP 17.3): os campos dos dois lados, achatados por caminho (`endereco.cep`), com a
 * situação de cada um — **incluído** (só no depois), **removido** (só no antes), **alterado** (nos dois, diferente) e,
 * com `iguais`, os que não mudaram. As listas são comparadas inteiras (pelo JSON canônico, sem depender da ordem das
 * chaves), e o valor protegido `"***"` fica como está (dos dois lados, conta como igual: não há como saber se mudou).
 * `antes` nulo (a criação) dá tudo incluído; `depois` nulo (a exclusão), tudo removido. A ordem é a do antes, com os
 * incluídos depois, na ordem do depois. Pura.
 */
export function diferencaCampos(
  antes: unknown,
  depois: unknown,
  opcoes: { iguais?: boolean } = {},
): CampoAuditoria[] {
  const a = new Map<string, unknown>();
  const d = new Map<string, unknown>();
  if (antes !== null && antes !== undefined) achatar(antes, '', a);
  if (depois !== null && depois !== undefined) achatar(depois, '', d);
  const campos: CampoAuditoria[] = [];
  for (const [caminho, valor] of a) {
    if (!d.has(caminho)) {
      campos.push({ caminho, antes: valor, depois: undefined, situacao: 'removido' });
      continue;
    }
    const novo = d.get(caminho);
    const igual = jcs(valor ?? null) === jcs(novo ?? null);
    if (!igual) campos.push({ caminho, antes: valor, depois: novo, situacao: 'alterado' });
    else if (opcoes.iguais) campos.push({ caminho, antes: valor, depois: novo, situacao: 'igual' });
  }
  for (const [caminho, valor] of d)
    if (!a.has(caminho)) campos.push({ caminho, antes: undefined, depois: valor, situacao: 'incluido' });
  return campos;
}
