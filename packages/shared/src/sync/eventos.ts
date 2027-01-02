/**
 * Payloads dos eventos de caixa, venda, vasilhame e alerta de cadastro (SYNC 9.3–9.9, 9.24, 9.26), `versao_schema` 1.
 * Ficam aqui, ao lado do envelope (`contratos.ts`), para a API validar com eles e para a suíte de contrato rodar as
 * mesmas fixtures (`packages/shared/testes/sync/*.payload.json`) no Vitest e no xUnit do PDV (`ContratosEventosTests`,
 * que confere a fixture contra o payload gerado pela `FabricaEventos`).
 *
 * Regras de forma (decisão técnica T17 da 1C, SYNC 9.1):
 * - chaves = nomes de tabela, campos = nomes de coluna; ficam de fora as colunas padrão (`criado_em`, `atualizado_em`,
 *   `excluido_em`, `versao`, autoria), as que só a nuvem preenche (custo, comissão, conta financeira, quantidade
 *   devolvida, fechamento forçado) e as geradas (`diferenca`). `COLUNAS_FORA_DO_PAYLOAD` lista o que fica de fora por
 *   tabela; o teste da API confere que o resto bate com as colunas do Drizzle;
 * - coluna `not null` sem padrão na nuvem é obrigatória; com padrão é opcional (a nuvem aplica o padrão); anulável é
 *   `nullable().optional()`. Decimais em texto com a escala da coluna (`"12.000"`, `"3.1900"`, `"38.28"`);
 * - os objetos aceitam chave desconhecida (como as requisições do sync, `contratos.ts`): o PDV mais novo que manda uma
 *   coluna a mais não trava o outbox. O que pega a chave com nome errado é a suíte de contrato: a fixture tem **todas**
 *   as chaves de cada linha e nenhuma pode ser descartada pelo schema;
 * - enums repetem os CHECKs da migração 0012 (o teste da API confere cada `z.enum`/`z.literal` das linhas contra a
 *   lista do CHECK da coluna, e uma coluna com enum sem lista conhecida quebra o teste): o valor fora da lista vira
 *   `PAYLOAD_INVALIDO` aqui, em vez de 23514 no meio do handler. As regras de soma (fechamento das contas, P6) não
 *   rejeitam: são do handler, que grava e alerta (`VENDA_INCONSISTENTE`).
 */
import { z } from 'zod';
import { TIPOS_FORMA_PAGAMENTO } from '../formas-pagamento.js';
import { PADRAO_CODIGO_VALE_REGEX, resumoConferenciaValeValido } from '../vales.js';
import { NUMERO_VENDA_MAXIMO } from './contratos.js';

const uuid = z.uuid();
const anulavel = <T extends z.ZodType>(s: T) => s.nullable().optional();
const instante = z.iso.datetime({ offset: true });
const data = z.iso.date();
const texto = (max: number) => z.string().max(max);
const textoPreenchido = (max: number) => z.string().trim().min(1).max(max);
const inteiroNaoNegativo = z.number().int().min(0);

/** Decimal em texto com exatamente `casas` casas (a escala da coluna); `sinal` aceita o `-`. */
function decimalTexto(inteiros: number, casas: number, sinal = false) {
  const re = new RegExp(`^${sinal ? '-?' : ''}\\d{1,${inteiros}}\\.\\d{${casas}}$`);
  return z.string().regex(re, `decimal com ${casas} casas${sinal ? '' : ', sem sinal'}`);
}
const maiorQueZero = (s: z.ZodString) => s.refine((v) => Number(v) > 0, 'deve ser maior que zero');

/** `numeric(15,2)`. */
const dinheiro = decimalTexto(13, 2);
/** `numeric(15,2)` que pode ficar negativo (calculado, estimado, diferença). */
const dinheiroComSinal = decimalTexto(13, 2, true);
/** `numeric(15,4)`. */
const preco = decimalTexto(11, 4);
/** `numeric(15,3)`. */
const quantidade = decimalTexto(12, 3);
/**
 * Quantidade de estoque de uma linha do PDV (item da venda, devolução de cascos): até 9.999.999,999. O PDV limita o
 * item a 9.999,999 (`Venda.QuantidadeMaxima`, já com o fator da embalagem) e a devolução avulsa a 9.999 cascos; o
 * casco cobrado na venda é o cheio × a quantidade de cascos do produto (até 999), que fica abaixo do teto. O teto
 * deixa margem acima do que o caixa produz e mantém cada evento longe do limite do saldo (`numeric(15,3)`; README da
 * API › decisão 210).
 */
export const QUANTIDADE_MAXIMA_LINHA_PDV = '9999999.999';
const quantidadeLinhaPdv = decimalTexto(7, 3);
/** `numeric(7,4)`. */
const percentual = decimalTexto(3, 4);

// ---------------------------------------------------------------------------------------------------------------
// Enums (CHECKs da 0012; `apps/api/src/database/empresa/schema/{vendas,caixa}.ts` têm as mesmas listas)
// ---------------------------------------------------------------------------------------------------------------

export const TIPOS_VENDA = ['pdv', 'venda'] as const;
export const CANAIS_VENDA = [
  'pdv',
  'erp',
  'ifood',
  '99food',
  'woocommerce',
  'nuvemshop',
  'menu_digital',
  'totem',
] as const;
export const MODOS_VENDA = ['balcao', 'comanda', 'pedido', 'delivery'] as const;
export const STATUS_FISCAL_VENDA = [
  'nao_aplicavel',
  'pendente',
  'transmitindo',
  'autorizada',
  'contingencia',
  'rejeitada',
  'denegada',
  'cancelamento_pendente',
  'cancelada',
  'inutilizada',
  'nfe_solicitada',
] as const;
export const ORIGENS_PRECO_ITEM = [
  'varejo',
  'loja',
  'promocional',
  'atacado',
  'quantidade',
  'grupo_mix',
  'parcelado',
  'manual',
  'balanca',
  'orcamento',
  'kit_rateio',
  'embalagem',
] as const;
export const ORIGENS_ENTRADA_ITEM = [
  'leitor',
  'teclado',
  'balanca',
  'etiqueta',
  'busca',
  'cardapio',
] as const;
export const STATUS_PAGAMENTO_VENDA = ['pendente', 'aprovado', 'cancelado', 'estornado'] as const;
export const TIPOS_PRECO_VENDA = ['varejo', 'atacado', 'parcelado'] as const;
export const ORIGENS_CANCELAMENTO_VENDA = ['pdv', 'erp'] as const;
export const ORIGENS_DESCONTO_TOTAL_VENDA = ['operador', 'cliente', 'orcamento'] as const;
export const OPERACOES_TRANSACAO_TEF = ['venda', 'cancelamento', 'administrativa'] as const;
export const STATUS_TRANSACAO_TEF = [
  'iniciada',
  'negada',
  'aprovada_pendente_confirmacao',
  'confirmada',
  'desfeita',
  'cancelada',
] as const;
export const TIPOS_COBRANCA_PIX = ['dinamico', 'estatico'] as const;
export const STATUS_COBRANCA_PIX = [
  'ativa',
  'paga',
  'expirada',
  'cancelada',
  'devolvida',
  'paga_sem_venda',
] as const;
export const TIPOS_FECHAMENTO_CAIXA = ['fechamento', 'troca_turno'] as const;
export const TIPOS_MOVIMENTO_CAIXA = [
  'abertura',
  'reforco',
  'sangria',
  'sangria_fechamento',
  'devolucao_troca',
  'estorno_venda',
] as const;
/**
 * Só sangria e reforço se cancelam pelo caixa (`caixa.movimento_cancelado`, PDV 20.3); o estorno da venda sai com o
 * `venda.cancelada`. A nuvem recusa os outros com `TRANSICAO_INVALIDA` (permanente) e o PDV repete a lista
 * (`TipoMovimentoCaixa.Cancelaveis`, conferida contra `testes/sync/eventos.conferencias.json`).
 */
export const MOVIMENTOS_CAIXA_CANCELAVEIS = [
  'reforco',
  'sangria',
] as const satisfies readonly (typeof TIPOS_MOVIMENTO_CAIXA)[number][];
export const DESTINOS_MOVIMENTO_VASILHAME = ['entrada', 'baixa_comodato', 'vale'] as const;

/** Origem de cada linha de `componentes_estoque` (SYNC 9.7): `kit` só de versões antigas do app. */
export const ORIGENS_COMPONENTE_ESTOQUE = ['ficha_tecnica', 'kit'] as const;

/**
 * Como cada pagamento da venda finalizada cancelada (forma A) volta ao cliente (SYNC 9.9, 10.4; PDV 13.3). Com a O22
 * (dono) o operador escolhe, no cartão e no PIX, entre o estorno no meio original (`pos_cancelado_na_maquininha`,
 * `pix_devolucao_manual`: a linha `estorno_venda` vai na forma original, nada sai da gaveta e a conta a receber da
 * forma é cancelada) e a devolução em dinheiro (`devolvido_em_dinheiro`: a linha vai na forma Dinheiro, sai da gaveta
 * e entra no esperado do fechamento, mas a transação do cartão/PIX **não** foi desfeita, então a conta a receber da
 * credenciadora/PSP e a conciliação ficam como estão). `dinheiro_devolvido` é só do pagamento cuja forma é dinheiro;
 * o PDV escolhe o valor pela forma do pagamento e o handler (C7) confere com o `tipo_forma` gravado.
 */
export const ESTORNOS_PAGAMENTO = [
  'dinheiro_devolvido',
  'devolvido_em_dinheiro',
  'dinheiro_nao_devolvido',
  'tef_cancelado',
  'tef_estorno_pendente',
  'pos_cancelado_na_maquininha',
  'pix_devolvido_api',
  'pix_devolucao_manual',
  'pix_devolucao_pendente',
  'credito_cancelado',
  'vale_restituido',
  'transferido',
] as const;
export type EstornoPagamento = (typeof ESTORNOS_PAGAMENTO)[number];

/**
 * Estornos efetivados no caixa (PDV 13.3): cada um vira uma linha `estorno_venda` por forma, na sessão do
 * cancelamento. Os pendentes, o dinheiro não devolvido, o crédito, o vale e o transferido não geram movimento.
 */
export const ESTORNOS_COM_MOVIMENTO_CAIXA = [
  'dinheiro_devolvido',
  'devolvido_em_dinheiro',
  'tef_cancelado',
  'pos_cancelado_na_maquininha',
  'pix_devolvido_api',
  'pix_devolucao_manual',
] as const satisfies readonly EstornoPagamento[];

/** `tipo_alerta` do `alerta.cadastro` (SYNC 9.24). */
export const TIPOS_ALERTA_CADASTRO = [
  'ncm_rejeitado',
  'gtin_rejeitado',
  'tributacao_rejeitada',
  'unidade_nao_fracionavel_balanca',
  'produto_sem_preco',
  'ean_duplicado_no_caixa',
] as const;

/**
 * Ações de `liberacoes` que o PDV já gera (decisão técnica T18 da 1C; `AcaoLiberacao` no PDV, conferidas pelos dois
 * lados contra `testes/sync/eventos.conferencias.json`): os descontos acima do limite e, desde o C11a, `pix_manual`
 * (confirmação manual do PIX liberada pelo supervisor, O9b), `forma_pagamento` (forma com "exige supervisor" ou senha
 * de liberação, C8b) e, desde o C11c, `desconto_cascos` (desconto pelo valor do casco liberado: operador sem
 * `pdv.venda.desconto_total` ou crédito acima de `pdv.desconto_cascos_max_sem_supervisor`) e, desde o F3-B16 (o caixa da
 * R3), `alterar_preco` (o `Ctrl+F6` com a redução acima do limite do operador, ou sem `pdv.venda.alterar_preco`) e, desde
 * o F3-B17, `tipo_preco` (o `F8` Atacado sem `pdv.venda.tipo_preco_atacado`; da venda toda, item e % nulos) e, desde o
 * F3-B20, `lote_vencido` (o lote vencido escolhido no caixa e liberado pelo PIN de quem tem `pdv.supervisor` e
 * `pdv.venda.vender_vencido`; com o item, % nulo; PDV 10.10, regra 10) e, desde o F3-B21, `peso_manual` (o peso
 * digitado do produto pesável liberado pelo PIN de quem tem `pdv.supervisor` e `pdv.venda.peso_manual`; com o item, %
 * nulo; PDV 10.10, regra 6) e, desde o F3-B24, `limite_valor` (a venda acima de `pdv.limite_valor_venda` liberada pelo PIN
 * de quem tem `pdv.supervisor` e `pdv.venda.exceder_limite_valor`, no F10 ou no preço parcelado; da venda toda, item e %
 * nulos; PDV 29.3) e, desde o F3-B40, `comodato` (o empréstimo de cascos acima de
 * `pdv.vasilhame_comodato_max_por_cliente`, ou sem `pdv.vasilhame.comodato`, liberado pelo PIN de quem tem as duas; com o
 * item cheio, % nulo; PDV 10.12 [PDV-2]) e, desde o F3-B52, `consumo_interno` (a baixa interna lançada pelo operador sem
 * `pdv.pagamento.consumo_interno`, liberada pelo PIN de quem a tem; da venda toda, item e % nulos; PDV 16.14) e, desde
 * o F4-B21, `limite_credito` (o crediário acima do disponível do cliente, do cliente em atraso ou com a senha do cliente
 * sem o hash no caixa, liberado pelo PIN de quem tem `pdv.pagamento.exceder_limite_credito`; do pagamento, item e %
 * nulos; PDV 16.8, 16.9; o PDV já tem a constante e só a gera com o recurso `CrediarioR7`, F4-B27). O campo é texto
 * livre no contrato: uma ação nova num PDV mais novo não pode recusar a venda inteira (é só registro, não muda estoque
 * nem valor).
 */
export const ACOES_LIBERACAO_VENDA = [
  'desconto_item',
  'desconto_total',
  'pix_manual',
  'forma_pagamento',
  'desconto_cascos',
  'alterar_preco',
  'tipo_preco',
  'lote_vencido',
  'peso_manual',
  'limite_valor',
  'comodato',
  'consumo_interno',
  'limite_credito',
] as const;

/**
 * Ações de `liberacoes` que o caixa da Fase 3 vai gerar (F3-B3; plano da Fase 3 › Padrões): só constantes, para o PDV e
 * a API usarem o mesmo texto. O campo continua texto livre no contrato (acima), então nenhuma delas muda o
 * `venda.finalizada` v1 nem recusa a venda do PDV instalado. Ficam fora de `ACOES_LIBERACAO_VENDA` (as que o PDV já
 * gera, conferidas pelos dois lados) até o bloco que as gera: `troca_fora_prazo`, `troca_dinheiro` e `vale_avulso`
 * (F3-B47, F3-B48; ligadas à troca ou ao vale, não à venda). README da API › decisão 222. A `lote_vencido` passou às que
 * o PDV gera no F3-B20, a `peso_manual` no F3-B21, a `limite_valor` no F3-B24, a `comodato` no F3-B40 e a
 * `consumo_interno` no F3-B52.
 */
export const ACOES_LIBERACAO_FASE3 = ['troca_fora_prazo', 'troca_dinheiro', 'vale_avulso'] as const;

/**
 * `vendas.motivo_cancelamento` no cancelamento da venda (O6, dono): texto livre de 15 a 255 caracteres, contados e
 * gravados sem os espaços das pontas, nas duas formas do `venda.cancelada`. O PDV (`Venda.MotivoCancelamento*`) e
 * este schema rodam as mesmas bordas (`testes/sync/eventos.conferencias.json`).
 */
export const MOTIVO_CANCELAMENTO_VENDA_MIN = 15;
export const MOTIVO_CANCELAMENTO_VENDA_MAX = 255;
const MENSAGEM_MOTIVO_CANCELAMENTO = `motivo de ${MOTIVO_CANCELAMENTO_VENDA_MIN} a ${MOTIVO_CANCELAMENTO_VENDA_MAX} caracteres`;
const motivoCancelamentoVenda = z
  .string()
  .trim()
  .min(MOTIVO_CANCELAMENTO_VENDA_MIN, MENSAGEM_MOTIVO_CANCELAMENTO)
  .max(MOTIVO_CANCELAMENTO_VENDA_MAX, MENSAGEM_MOTIVO_CANCELAMENTO);

// ---------------------------------------------------------------------------------------------------------------
// Linhas de caixa (MD 3.12)
// ---------------------------------------------------------------------------------------------------------------

/** Linha de `movimentos_caixa` (MD 3.12.2), comum a abertura, reforço, sangria, fechamento e estorno. */
const movimentoCaixaBase = z.object({
  id: uuid,
  sessao_caixa_id: uuid,
  loja_id: uuid,
  caixa_id: uuid,
  numero_caixa: z.number().int().min(1),
  terminal_id: uuid,
  tipo: z.enum(TIPOS_MOVIMENTO_CAIXA),
  forma_pagamento_id: anulavel(uuid),
  valor: maiorQueZero(dinheiro),
  operador_id: uuid,
  quem_retira_usuario_id: anulavel(uuid),
  quem_retira_nome: anulavel(texto(60)),
  observacao: anulavel(texto(255)),
  inf_adicionais: anulavel(texto(255)),
  ocorrido_em: instante,
  autorizado_por_id: anulavel(uuid),
  troca_id: anulavel(uuid),
  cancelado: z.literal(false).optional(),
});
export type MovimentoCaixa = z.infer<typeof movimentoCaixaBase>;

const movimentoDoTipo = <T extends (typeof TIPOS_MOVIMENTO_CAIXA)[number]>(tipo: T) =>
  movimentoCaixaBase.extend({ tipo: z.literal(tipo) });

/** "F2 Contar cédulas" (PDV 8.2): valor da cédula/moeda em texto → quantidade (só payload, vai para a auditoria). */
const contagemCedulas = anulavel(z.record(dinheiro, inteiroNaoNegativo));

const sessaoCaixaAberta = z.object({
  id: uuid,
  loja_id: uuid,
  caixa_id: uuid,
  numero_caixa: z.number().int().min(1),
  terminal_id: uuid,
  operador_id: uuid,
  status: z.literal('aberta'),
  dia_operacional: data,
  aberta_em: instante,
  abertura_automatica: z.boolean().optional(),
  fundo_troco: dinheiro.optional(),
  sessao_anterior_id: anulavel(uuid),
  valor_recebido_anterior: anulavel(dinheiro),
  diferenca_recebimento: anulavel(dinheiroComSinal),
  fechada_em: z.null().optional(),
});

/** Movimentos ligados à sessão do payload: o `sessao_caixa_id` de cada um é a sessão. */
function mesmaSessao(
  sessaoId: string,
  movimentos: ReadonlyArray<{ sessao_caixa_id: string }>,
  ctx: z.RefinementCtx,
  caminho: string,
) {
  movimentos.forEach((m, i) => {
    if (m.sessao_caixa_id !== sessaoId) {
      ctx.addIssue({ code: 'custom', path: [caminho, i, 'sessao_caixa_id'], message: 'outra sessão' });
    }
  });
}

/** `caixa.aberto` v1 (SYNC 9.3): agregado `sessao_caixa`. Fundo 0,00 → `movimentos_caixa` vazio. */
export const payloadCaixaAbertoSchema = z
  .object({
    sessoes_caixa: sessaoCaixaAberta,
    movimentos_caixa: z.array(movimentoDoTipo('abertura')).max(1).default([]),
    contagem_cedulas: contagemCedulas,
  })
  .superRefine((p, ctx) => {
    mesmaSessao(p.sessoes_caixa.id, p.movimentos_caixa, ctx, 'movimentos_caixa');
    const abertura = p.movimentos_caixa[0];
    if (abertura && abertura.valor !== (p.sessoes_caixa.fundo_troco ?? '0.00')) {
      ctx.addIssue({
        code: 'custom',
        path: ['movimentos_caixa', 0, 'valor'],
        message: 'o movimento de abertura é o fundo de troco',
      });
    }
  });
export type PayloadCaixaAberto = z.infer<typeof payloadCaixaAbertoSchema>;

const comQuemRetira = (m: MovimentoCaixa, ctx: z.RefinementCtx) => {
  // ck_movimentos_caixa_sangria
  if (m.tipo === 'sangria' && !m.quem_retira_usuario_id && !m.quem_retira_nome) {
    ctx.addIssue({ code: 'custom', path: ['movimentos_caixa', 'quem_retira_nome'], message: 'quem retira' });
  }
};

/** `caixa.reforco` v1 (SYNC 9.4): agregado `movimento_caixa`, depende da sessão. */
export const payloadCaixaReforcoSchema = z.object({
  movimentos_caixa: movimentoDoTipo('reforco'),
  dinheiro_estimado_antes: anulavel(dinheiroComSinal),
  contagem_cedulas: contagemCedulas,
});
export type PayloadCaixaReforco = z.infer<typeof payloadCaixaReforcoSchema>;

/** `caixa.sangria` v1 (SYNC 9.4): exige quem retira (usuário ou nome). */
export const payloadCaixaSangriaSchema = z
  .object({
    movimentos_caixa: movimentoDoTipo('sangria'),
    dinheiro_estimado_antes: anulavel(dinheiroComSinal),
    contagem_cedulas: contagemCedulas,
  })
  .superRefine((p, ctx) => comQuemRetira(p.movimentos_caixa, ctx));
export type PayloadCaixaSangria = z.infer<typeof payloadCaixaSangriaSchema>;

/** `caixa.movimento_cancelado` v1 (SYNC 9.5): só as colunas de cancelamento liberadas pela imutabilidade. */
export const payloadCaixaMovimentoCanceladoSchema = z.object({
  movimentos_caixa: z.object({
    id: uuid,
    cancelado: z.literal(true),
    cancelado_em: instante,
    cancelado_por_id: uuid,
    autorizado_cancelamento_por_id: anulavel(uuid),
    motivo_cancelamento: textoPreenchido(255),
  }),
});
export type PayloadCaixaMovimentoCancelado = z.infer<typeof payloadCaixaMovimentoCanceladoSchema>;

/**
 * `fechamentos_caixa.resumo` (SYNC 9.6): guardado inteiro no `jsonb` (`loose`, as chaves desconhecidas ficam).
 * `ultima_sequencia_evento` é a única que a nuvem lê (alerta de eventos do turno em erro ou retidos, SYNC 9.6).
 */
const resumoFechamento = z.looseObject({
  qtd_vendas: inteiroNaoNegativo.optional(),
  total_vendas: dinheiro.optional(),
  ticket_medio: dinheiro.optional(),
  qtd_canceladas: inteiroNaoNegativo.optional(),
  total_canceladas: dinheiro.optional(),
  qtd_itens_cancelados: inteiroNaoNegativo.optional(),
  total_itens_cancelados: dinheiro.optional(),
  total_descontos: dinheiro.optional(),
  qtd_liberacoes: inteiroNaoNegativo.optional(),
  qtd_trocas: inteiroNaoNegativo.optional(),
  total_vales_emitidos: dinheiro.optional(),
  nfce_emitidas: inteiroNaoNegativo.optional(),
  nfce_contingencia: inteiroNaoNegativo.optional(),
  nfce_pendentes: inteiroNaoNegativo.optional(),
  ultima_sequencia_evento: z.number().int().min(1),
});

const fechamentoCaixa = z.object({
  id: uuid,
  sessao_caixa_id: uuid,
  loja_id: uuid,
  caixa_id: uuid,
  terminal_id: uuid,
  numero_caixa: z.number().int().min(1),
  tipo: z.enum(TIPOS_FECHAMENTO_CAIXA),
  zera_caixa: z.boolean(),
  usuario_anterior_id: uuid,
  usuario_subsequente_id: anulavel(uuid),
  valor_caixa: dinheiro.optional(),
  total_calculado: dinheiroComSinal,
  total_digitado: dinheiro,
  justificativa: anulavel(texto(255)),
  recontagem: z.boolean().optional(),
  fechamento_cego: z.boolean(),
  ocorrido_em: instante,
  dia_operacional: data,
  resumo: resumoFechamento,
});

const fechamentoCaixaForma = z.object({
  id: uuid,
  fechamento_id: uuid,
  forma_pagamento_id: uuid,
  descricao_forma: textoPreenchido(40),
  tipo_forma: z.enum(TIPOS_FORMA_PAGAMENTO),
  valor_calculado: dinheiroComSinal,
  valor_digitado: dinheiro,
  quantidade_pagamentos: inteiroNaoNegativo.optional(),
  preenchido_automatico: z.boolean().optional(),
  valor_primeira_contagem: anulavel(dinheiro),
});

/** `caixa.fechado` v1 (SYNC 9.6): fechamento (zera, com `sangria_fechamento`) ou troca de turno (não zera, sem). */
export const payloadCaixaFechadoSchema = z
  .object({
    sessoes_caixa: z.object({ id: uuid, status: z.literal('fechada'), fechada_em: instante }),
    fechamentos_caixa: fechamentoCaixa,
    fechamentos_caixa_formas: z.array(fechamentoCaixaForma).default([]),
    movimentos_caixa: z.array(movimentoDoTipo('sangria_fechamento')).max(1).default([]),
  })
  .superRefine((p, ctx) => {
    const sessaoId = p.sessoes_caixa.id;
    const f = p.fechamentos_caixa;
    if (f.sessao_caixa_id !== sessaoId) {
      ctx.addIssue({
        code: 'custom',
        path: ['fechamentos_caixa', 'sessao_caixa_id'],
        message: 'outra sessão',
      });
    }
    // ck_fechamentos_caixa_zera: só o fechamento zera; a troca de turno passa a gaveta adiante.
    if (f.zera_caixa !== (f.tipo === 'fechamento')) {
      ctx.addIssue({
        code: 'custom',
        path: ['fechamentos_caixa', 'zera_caixa'],
        message: 'zera só no fechamento',
      });
    }
    if (f.tipo === 'troca_turno' && p.movimentos_caixa.length) {
      ctx.addIssue({ code: 'custom', path: ['movimentos_caixa'], message: 'troca de turno sem sangria' });
    }
    mesmaSessao(sessaoId, p.movimentos_caixa, ctx, 'movimentos_caixa');
    const formas = new Set<string>();
    p.fechamentos_caixa_formas.forEach((forma, i) => {
      if (forma.fechamento_id !== f.id) {
        ctx.addIssue({
          code: 'custom',
          path: ['fechamentos_caixa_formas', i, 'fechamento_id'],
          message: 'outro fechamento',
        });
      }
      // uq_fechamentos_caixa_formas
      if (formas.has(forma.forma_pagamento_id)) {
        ctx.addIssue({
          code: 'custom',
          path: ['fechamentos_caixa_formas', i, 'forma_pagamento_id'],
          message: 'forma repetida',
        });
      }
      formas.add(forma.forma_pagamento_id);
    });
  });
export type PayloadCaixaFechado = z.infer<typeof payloadCaixaFechadoSchema>;

// ---------------------------------------------------------------------------------------------------------------
// Venda (MD 3.11)
// ---------------------------------------------------------------------------------------------------------------

/** Cabeçalho de `vendas` (MD 3.11.2) com o `status` do evento. */
const cabecalhoVenda = <S extends z.ZodType>(status: S) =>
  z.object({
    id: uuid,
    // Até o que cabe no número exibido (README da API › decisão 212); a nuvem ainda confere a margem do caixa.
    numero: z.number().int().min(1).max(NUMERO_VENDA_MAXIMO),
    numero_exibicao: textoPreenchido(20),
    loja_id: uuid,
    caixa_id: uuid,
    numero_caixa: z.number().int().min(1),
    terminal_id: anulavel(uuid),
    sessao_caixa_id: anulavel(uuid),
    tipo: z.enum(TIPOS_VENDA),
    canal: z.enum(CANAIS_VENDA).optional(),
    modo: z.enum(MODOS_VENDA).optional(),
    id_externo: anulavel(texto(60)),
    status,
    status_fiscal: z.enum(STATUS_FISCAL_VENDA).optional(),
    devolucao: z.literal('nenhuma').optional(),
    dia_operacional: anulavel(data),
    operador_id: uuid,
    vendedor_id: anulavel(uuid),
    cliente_id: anulavel(uuid),
    cpf_cnpj_nota: anulavel(
      z.string().regex(/^([0-9]{11}|[0-9A-Z]{12}[0-9]{2})$/, 'CPF ou CNPJ só com dígitos'),
    ),
    nome_nota: anulavel(texto(60)),
    tipo_preco: z.enum(TIPOS_PRECO_VENDA).optional(),
    orcamento_id: anulavel(uuid),
    comanda_id: anulavel(uuid),
    pedido_id: anulavel(uuid),
    qtd_itens: inteiroNaoNegativo.optional(),
    subtotal_bruto: dinheiro.optional(),
    desconto_itens: dinheiro.optional(),
    desconto_total: dinheiro.optional(),
    desconto_total_pct: anulavel(percentual),
    desconto_total_origem: anulavel(z.enum(ORIGENS_DESCONTO_TOTAL_VENDA)),
    acrescimo_total: dinheiro.optional(),
    taxa_servico: dinheiro.optional(),
    taxa_entrega: dinheiro.optional(),
    valor_frete: dinheiro.optional(),
    total: dinheiro.optional(),
    troco: dinheiro.optional(),
    endereco_entrega: anulavel(z.record(z.string(), z.unknown())),
    observacao: anulavel(texto(500)),
    iniciada_em: instante,
    finalizada_em: anulavel(instante),
    cancelada_em: anulavel(instante),
    cancelada_por_id: anulavel(uuid),
    cancelamento_autorizado_por_id: anulavel(uuid),
    motivo_cancelamento: anulavel(texto(255)),
    cancelamento_origem: anulavel(z.enum(ORIGENS_CANCELAMENTO_VENDA)),
    idade_confirmada_por_id: anulavel(uuid),
    idade_confirmada_em: anulavel(instante),
    evento_finalizacao_id: anulavel(uuid),
  });

/** Baixa de estoque do item produzido (SYNC 9.7, só payload), já multiplicada pela quantidade e com a perda. */
/**
 * A baixa de um insumo da ficha técnica fica com o tamanho da coluna (`quantidade`, não `quantidadeLinhaPdv`): o PDV
 * a calcula como o item (até 9.999,999) × a quantidade da ficha (até 999.999.999.999 no cadastro) × (1 + a perda, até
 * 100%), sem teto próprio, então nenhum teto menor sai do que o caixa produz. Quem segura o tamanho é o motor de
 * estoque (`LIMITE_ESTOQUE`, só daquele evento e com conserto; README da API › decisão 210).
 */
const componenteEstoque = z.object({
  produto_id: uuid,
  variacao_id: anulavel(uuid),
  quantidade: maiorQueZero(quantidade),
  origem: z.enum(ORIGENS_COMPONENTE_ESTOQUE),
});

/** Linha de `itens_venda` (MD 3.11.3); o combo é uma linha por posição, ligadas por `kit_grupo_id`. */
const itemVenda = z
  .object({
    id: uuid,
    venda_id: uuid,
    sequencia: z.number().int().min(1),
    produto_id: uuid,
    variacao_id: anulavel(uuid),
    codigo_lido: anulavel(texto(30)),
    codigo_barras_id: anulavel(uuid),
    origem_entrada: anulavel(z.enum(ORIGENS_ENTRADA_ITEM)),
    peso_digitado: z.boolean().optional(),
    descricao: textoPreenchido(120),
    unidade: textoPreenchido(6),
    quantidade: maiorQueZero(quantidadeLinhaPdv),
    preco_tabela: preco,
    preco_unitario: preco,
    origem_preco: z.enum(ORIGENS_PRECO_ITEM).optional(),
    grupo_preco_quantidade_id: anulavel(uuid),
    quantidade_referencia_preco: anulavel(quantidade),
    valor_bruto: dinheiro,
    desconto_item: dinheiro.optional(),
    desconto_promocao: dinheiro.optional(),
    promocao_id: anulavel(uuid),
    desconto_rateado: dinheiro.optional(),
    acrescimo_rateado: dinheiro.optional(),
    frete_rateado: dinheiro.optional(),
    valor_liquido: dinheiro,
    lote_id: anulavel(uuid),
    lote: anulavel(texto(30)),
    validade_lote: anulavel(data),
    kit_grupo_id: anulavel(uuid),
    kit_produto_id: anulavel(uuid),
    kit_descricao: anulavel(texto(120)),
    kit_quantidade: anulavel(quantidade),
    kit_preco_unitario: anulavel(preco),
    kit_componente_id: anulavel(uuid),
    kit_alternativa_id: anulavel(uuid),
    kit_acrescimo: preco.optional(),
    vasilhame_item_origem_id: anulavel(uuid),
    item_comanda_id: anulavel(uuid),
    item_orcamento_id: anulavel(uuid),
    vendedor_id: anulavel(uuid),
    cfop: anulavel(z.string().regex(/^\d{4}$/)),
    ncm: anulavel(z.string().regex(/^\d{8}$/)),
    fiscal_snapshot: anulavel(z.record(z.string(), z.unknown())),
    v_ibs: anulavel(dinheiro),
    v_cbs: anulavel(dinheiro),
    v_is: anulavel(dinheiro),
    v_fcp: anulavel(dinheiro),
    v_icms_st_ret: anulavel(dinheiro),
    v_fcp_st_ret: anulavel(dinheiro),
    cancelado: z.boolean().optional(),
    cancelado_em: anulavel(instante),
    cancelado_por_id: anulavel(uuid),
    autorizado_por_id: anulavel(uuid),
    motivo_cancelamento: anulavel(texto(255)),
    incluido_em: instante,
    componentes_estoque: z.array(componenteEstoque).default([]),
  })
  .superRefine((i, ctx) => {
    // ck_itens_venda_kit: as colunas do combo andam juntas.
    const kit = [i.kit_grupo_id, i.kit_produto_id, i.kit_componente_id].map((v) => v != null);
    if (new Set(kit).size > 1 || (i.kit_alternativa_id != null && !kit[0])) {
      ctx.addIssue({ code: 'custom', path: ['kit_grupo_id'], message: 'colunas do combo incompletas' });
    }
    if (kit[0] && (i.kit_quantidade == null || i.kit_preco_unitario == null || !i.kit_descricao)) {
      ctx.addIssue({
        code: 'custom',
        path: ['kit_quantidade'],
        message: 'combo sem quantidade, preço ou descrição',
      });
    }
  });

const itemVendaComplemento = z.object({
  id: uuid,
  item_venda_id: uuid,
  complemento_id: anulavel(uuid),
  grupo_nome: textoPreenchido(40),
  descricao: textoPreenchido(60),
  quantidade: maiorQueZero(quantidade).optional(),
  preco_adicional: preco.optional(),
});

/**
 * Linha de `itens_venda_complementos` do `venda.finalizada` **v2** (F3-B14; MD 3.6.8): a da v1 mais a
 * `componentes_estoque` (só payload) do complemento cujo produto vinculado é Produzido, com a baixa dos insumos da ficha
 * do espelho local **já multiplicada** (quantidade do item × quantidade do complemento × `quantidade_baixa` × a ficha,
 * com a perda), como a do item (9.7). Vazia nos demais: o vinculado Simples ou Matéria-prima é baixado pela nuvem
 * (`produtos_complementos.baixa_estoque`, a quantidade da baixa pelo cadastro da nuvem), o livre não baixa.
 */
const itemVendaComplementoV2 = itemVendaComplemento.extend({
  componentes_estoque: z.array(componenteEstoque).default([]),
});

/** Linha de `pagamentos_venda` (MD 3.11.4), com os snapshots da forma e o grupo `detPag`/`card`. */
const pagamentoVenda = z.object({
  id: uuid,
  venda_id: uuid,
  sequencia: z.number().int().min(1),
  forma_pagamento_id: uuid,
  descricao_forma: textoPreenchido(40),
  meio_pagamento_fiscal: z.string().regex(/^\d{2}$/),
  tipo_forma: z.enum(TIPOS_FORMA_PAGAMENTO),
  valor: maiorQueZero(dinheiro),
  valor_recebido: anulavel(dinheiro),
  troco: dinheiro.optional(),
  valor_taxa_servico: dinheiro.optional(),
  parcelas: z.number().int().min(1).optional(),
  status: z.enum(STATUS_PAGAMENTO_VENDA).optional(),
  lanca_quitada: z.boolean(),
  taxa_pct: percentual.optional(),
  pessoa_id: anulavel(uuid),
  indicador_pagamento: z.union([z.literal(0), z.literal(1)]).optional(),
  data_pagamento: anulavel(data),
  cnpj_pagamento: anulavel(z.string().regex(/^[0-9A-Z]{12}[0-9]{2}$/)),
  uf_pagamento: anulavel(z.string().regex(/^[A-Z]{2}$/)),
  tipo_integracao: anulavel(z.union([z.literal(1), z.literal(2)])),
  bandeira: anulavel(texto(2)),
  bandeira_nome: anulavel(texto(30)),
  adquirente: anulavel(texto(40)),
  cnpj_credenciadora: anulavel(z.string().regex(/^[0-9A-Z]{12}[0-9]{2}$/)),
  nsu: anulavel(texto(20)),
  autorizacao: anulavel(texto(20)),
  cartao_mascarado: anulavel(texto(20)),
  cnpj_beneficiario: anulavel(z.string().regex(/^[0-9A-Z]{12}[0-9]{2}$/)),
  id_terminal_pagamento: anulavel(texto(40)),
  tef_transacao_id: anulavel(uuid),
  pix_cobranca_id: anulavel(uuid),
  vale_id: anulavel(uuid),
  transferido_de_id: anulavel(uuid),
  autorizado_por_id: anulavel(uuid),
});

const parcelaVenda = z.object({
  id: uuid,
  pagamento_venda_id: uuid,
  numero: z.number().int().min(1),
  vencimento: data,
  valor: maiorQueZero(dinheiro),
});

/** Linha de `transacoes_tef` (MD 3.11.5): a venda (Fase 6) e o cancelamento da forma A. */
const transacaoTef = z.object({
  id: uuid,
  loja_id: uuid,
  terminal_id: uuid,
  venda_id: anulavel(uuid),
  pagamento_venda_id: anulavel(uuid),
  provedor: textoPreenchido(10),
  operacao: z.enum(OPERACOES_TRANSACAO_TEF).optional(),
  status: z.enum(STATUS_TRANSACAO_TEF).optional(),
  valor: dinheiro,
  parcelas: z.number().int().min(1).optional(),
  tipo_cartao: anulavel(texto(8)),
  bandeira: anulavel(texto(2)),
  bandeira_nome: anulavel(texto(30)),
  adquirente: anulavel(texto(40)),
  cnpj_credenciadora: anulavel(texto(14)),
  nsu: anulavel(texto(20)),
  nsu_host: anulavel(texto(20)),
  autorizacao: anulavel(texto(20)),
  codigo_resposta: anulavel(texto(10)),
  mensagem: anulavel(texto(255)),
  cartao_mascarado: anulavel(texto(20)),
  data_hora_transacao: anulavel(instante),
  comprovante_cliente: anulavel(z.string()),
  comprovante_loja: anulavel(z.string()),
  transacao_original_id: anulavel(uuid),
  iniciada_em: instante,
  confirmada_em: anulavel(instante),
  desfeita_em: anulavel(instante),
  cancelada_em: anulavel(instante),
});

/** Linha de `cobrancas_pix` (MD 3.11.6): no PDV-1 só a estática (QR da chave da loja ou confirmação manual). */
const cobrancaPix = z.object({
  id: uuid,
  txid: textoPreenchido(35),
  tipo: z.enum(TIPOS_COBRANCA_PIX),
  loja_id: uuid,
  terminal_id: uuid,
  venda_id: anulavel(uuid),
  pagamento_venda_id: anulavel(uuid),
  psp: anulavel(texto(30)),
  valor: dinheiro,
  status: z.enum(STATUS_COBRANCA_PIX).optional(),
  qrcode_payload: z.string(),
  expira_em: anulavel(instante),
  paga_em: anulavel(instante),
  e2e_id: anulavel(texto(32)),
  pagador_nome: anulavel(texto(60)),
  pagador_documento: anulavel(texto(14)),
  valor_devolvido: dinheiro.optional(),
  devolvida_em: anulavel(instante),
});

/**
 * Liberação de supervisor ligada à venda (SYNC 9.7, só payload; PDV 31.3): desconto, preço, limite. Também sobe em
 * `auditoria.registros`; aqui fica ligada ao item (ou à venda, `item_venda_id` nulo) e conta no `qtd_liberacoes`.
 */
const liberacaoVenda = z.object({
  acao: z
    .string()
    .regex(/^[a-z][a-z0-9_.]*$/)
    .max(60),
  item_venda_id: anulavel(uuid),
  valor_pct: anulavel(percentual),
  autorizado_por_id: uuid,
  motivo: textoPreenchido(255),
  ocorrido_em: instante,
});

/** Cascos envolvidos na venda (SYNC 9.7, só payload; PDV 10.12). `emprestados` (comodato) exige o cliente. */
const vasilhameVenda = z
  .object({
    produto_vasilhame_id: uuid,
    devolvidos: inteiroNaoNegativo,
    vendidos: inteiroNaoNegativo,
    emprestados: inteiroNaoNegativo,
    pessoa_id: anulavel(uuid),
  })
  .superRefine((v, ctx) => {
    if (v.emprestados > 0 && !v.pessoa_id) {
      ctx.addIssue({ code: 'custom', path: ['pessoa_id'], message: 'comodato exige o cliente' });
    }
  });

/** O documento inteiro da venda: o `venda.finalizada` e a forma B do `venda.cancelada` (SYNC 9.7, 9.9 B). */
const documentoVenda = <S extends z.ZodType>(status: S) =>
  z.object({
    vendas: cabecalhoVenda(status),
    itens_venda: z.array(itemVenda),
    itens_venda_complementos: z.array(itemVendaComplemento).default([]),
    pagamentos_venda: z.array(pagamentoVenda).default([]),
    parcelas_venda: z.array(parcelaVenda).default([]),
    transacoes_tef: z.array(transacaoTef).default([]),
    cobrancas_pix: z.array(cobrancaPix).default([]),
    liberacoes: z.array(liberacaoVenda).default([]),
    vasilhames: z.array(vasilhameVenda).default([]),
    nfe_solicitada: z.boolean().default(false),
    nfe_pendente_erp: z.boolean().default(false),
  });
type DocumentoVenda = z.infer<ReturnType<typeof documentoVenda>>;

/**
 * Coerência interna do documento: as linhas são desta venda, as sequências não repetem e o que aponta para outra
 * linha (casco cobrado, parcela, complemento, liberação) aponta para uma linha do próprio payload.
 */
function documentoCoerente(p: DocumentoVenda, ctx: z.RefinementCtx) {
  const vendaId = p.vendas.id;
  const erro = (path: (string | number)[], message: string) =>
    ctx.addIssue({ code: 'custom', path, message });
  const itens = new Set(p.itens_venda.map((i) => i.id));
  const pagamentos = new Set(p.pagamentos_venda.map((pg) => pg.id));
  const sequencias = new Set<number>();
  p.itens_venda.forEach((i, n) => {
    if (i.venda_id !== vendaId) erro(['itens_venda', n, 'venda_id'], 'outra venda');
    if (sequencias.has(i.sequencia)) erro(['itens_venda', n, 'sequencia'], 'sequência repetida');
    sequencias.add(i.sequencia);
    if (i.vasilhame_item_origem_id && !itens.has(i.vasilhame_item_origem_id)) {
      erro(['itens_venda', n, 'vasilhame_item_origem_id'], 'item de origem fora da venda');
    }
  });
  const seqPagamentos = new Set<number>();
  p.pagamentos_venda.forEach((pg, n) => {
    if (pg.venda_id !== vendaId) erro(['pagamentos_venda', n, 'venda_id'], 'outra venda');
    if (seqPagamentos.has(pg.sequencia)) erro(['pagamentos_venda', n, 'sequencia'], 'sequência repetida');
    seqPagamentos.add(pg.sequencia);
  });
  p.parcelas_venda.forEach((pa, n) => {
    if (!pagamentos.has(pa.pagamento_venda_id)) {
      erro(['parcelas_venda', n, 'pagamento_venda_id'], 'pagamento fora da venda');
    }
  });
  p.itens_venda_complementos.forEach((c, n) => {
    if (!itens.has(c.item_venda_id))
      erro(['itens_venda_complementos', n, 'item_venda_id'], 'item fora da venda');
  });
  p.liberacoes.forEach((l, n) => {
    if (l.item_venda_id && !itens.has(l.item_venda_id)) {
      erro(['liberacoes', n, 'item_venda_id'], 'item fora da venda');
    }
  });
  if (p.nfe_solicitada && p.nfe_pendente_erp) erro(['nfe_pendente_erp'], 'nunca junto com nfe_solicitada');
}

/** O que vale para toda versão do `venda.finalizada`: o documento coerente, com a hora e com itens. */
function vendaFinalizadaCoerente(p: DocumentoVenda, ctx: z.RefinementCtx) {
  documentoCoerente(p, ctx);
  if (!p.vendas.finalizada_em) {
    ctx.addIssue({
      code: 'custom',
      path: ['vendas', 'finalizada_em'],
      message: 'venda finalizada sem a hora',
    });
  }
  if (!p.itens_venda.length)
    ctx.addIssue({ code: 'custom', path: ['itens_venda'], message: 'venda sem itens' });
}

/** `venda.finalizada` v1 (SYNC 9.7): agregado `venda`, depende da sessão. */
export const payloadVendaFinalizadaSchema = documentoVenda(z.literal('finalizada')).superRefine(
  vendaFinalizadaCoerente,
);
export type PayloadVendaFinalizada = z.infer<typeof payloadVendaFinalizadaSchema>;

/**
 * `venda.finalizada` **v2** (onda da R3, SYNC 17.5; F3-B14): a v1 com a `componentes_estoque` na linha do complemento
 * (`itemVendaComplementoV2`). A semântica nova é da nuvem: só o evento que **nasceu** na v2 baixa o produto vinculado do
 * complemento e soma o custo dele ao item (a v1, convertida pelo upcast, grava os complementos como antes, sem baixa).
 * Anunciada em `versoes_schema` desde a release R3 (F3-B30, PDV 0.14.0; antes, só aceita): o caixa 0.14.0 grava a v2
 * depois do primeiro handshake, e o PDV instalado (0.13.0 e anteriores) continua gravando a v1.
 */
export const payloadVendaFinalizadaV2Schema = documentoVenda(z.literal('finalizada'))
  .extend({ itens_venda_complementos: z.array(itemVendaComplementoV2).default([]) })
  .superRefine(vendaFinalizadaCoerente);
export type PayloadVendaFinalizadaV2 = z.infer<typeof payloadVendaFinalizadaV2Schema>;

/**
 * `venda.finalizada` **v3** (onda da R4, SYNC 17.5; F3-B39): o mesmo documento da v2, com a semântica nova da nuvem para
 * os `emprestados` do bloco `vasilhames` (comodato, PDV 10.12; D200, D201): só o evento que **nasceu** na v3 empresta
 * (`VASILHAME_EMPRESTADO` no tipo de estoque padrão e o `movimentos_comodato` do cliente). A v1 e a v2 com `emprestados >
 * 0` continuam recusadas, também no Reprocessar (pela versão de origem). Anunciada em `versoes_schema` desde o
 * F3-B53 (o anúncio da R4, PDV 0.15.0; a v1 e a v2 continuam); os campos da forma de pagamento `vale` da v3 (F3-B42) entram
 * na mesma versão, sem mudar o schema.
 */
export const payloadVendaFinalizadaV3Schema = payloadVendaFinalizadaV2Schema;
export type PayloadVendaFinalizadaV3 = PayloadVendaFinalizadaV2;

/**
 * `venda.cancelada` v1 forma B (SYNC 9.9 B): a venda em andamento cancelada, documento completo, sem estoque nem
 * financeiro. É por ela que os números reservados e não finalizados aparecem no ERP. O motivo é o mesmo campo da forma
 * A (obrigatório, aparado antes de contar e de gravar), no lugar do `texto(255)` anulável do cabeçalho.
 */
const documentoVendaCancelada = documentoVenda(z.literal('cancelada'));
export const payloadVendaCanceladaEmAndamentoSchema = documentoVendaCancelada
  .extend({
    vendas: documentoVendaCancelada.shape.vendas.extend({ motivo_cancelamento: motivoCancelamentoVenda }),
  })
  .superRefine((p, ctx) => {
    documentoCoerente(p, ctx);
    const v = p.vendas;
    const erro = (campo: string, message: string) =>
      ctx.addIssue({ code: 'custom', path: ['vendas', campo], message });
    if (v.finalizada_em != null) erro('finalizada_em', 'venda em andamento não tem finalização');
    if (!v.cancelada_em) erro('cancelada_em', 'cancelamento sem a hora');
  });
export type PayloadVendaCanceladaEmAndamento = z.infer<typeof payloadVendaCanceladaEmAndamentoSchema>;

/**
 * `venda.cancelada` v1 forma A (SYNC 9.9 A): venda finalizada cancelada na sessão aberta (PDV 13.3). Só as colunas
 * de cancelamento, o estorno de cada pagamento e os movimentos `estorno_venda` (uma linha por forma; só a da forma
 * Dinheiro sai da gaveta). Quem pode e até quando é regra do PDV (O6: só gerente, só na sessão ainda aberta).
 */
export const payloadVendaCanceladaFinalizadaSchema = z
  .object({
    vendas: z.object({
      id: uuid,
      status: z.literal('cancelada'),
      status_fiscal: z.enum(STATUS_FISCAL_VENDA).optional(),
      cancelada_em: instante,
      cancelada_por_id: uuid,
      cancelamento_autorizado_por_id: anulavel(uuid),
      motivo_cancelamento: motivoCancelamentoVenda,
      cancelamento_origem: z.literal('pdv'),
    }),
    sessao_caixa_cancelamento_id: uuid,
    pagamentos_venda: z
      .array(z.object({ id: uuid, status: z.literal('estornado'), estorno: z.enum(ESTORNOS_PAGAMENTO) }))
      .default([]),
    movimentos_caixa: z.array(movimentoDoTipo('estorno_venda')).default([]),
    transacoes_tef: z.array(transacaoTef).default([]),
  })
  .superRefine((p, ctx) => {
    mesmaSessao(p.sessao_caixa_cancelamento_id, p.movimentos_caixa, ctx, 'movimentos_caixa');
    // ck_movimentos_caixa_estorno_forma: o estorno diz de que forma o dinheiro saiu.
    p.movimentos_caixa.forEach((m, i) => {
      if (!m.forma_pagamento_id) {
        ctx.addIssue({
          code: 'custom',
          path: ['movimentos_caixa', i, 'forma_pagamento_id'],
          message: 'estorno sem a forma',
        });
      }
    });
    const efetivados = p.pagamentos_venda.some((pg) =>
      (ESTORNOS_COM_MOVIMENTO_CAIXA as readonly string[]).includes(pg.estorno),
    );
    if (efetivados !== p.movimentos_caixa.length > 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['movimentos_caixa'],
        message: 'estorno_venda só (e sempre) com estorno efetivado',
      });
    }
  });
export type PayloadVendaCanceladaFinalizada = z.infer<typeof payloadVendaCanceladaFinalizadaSchema>;

export type PayloadVendaCancelada = PayloadVendaCanceladaEmAndamento | PayloadVendaCanceladaFinalizada;

/** A forma do `venda.cancelada`: a B traz o documento (`itens_venda`), a A não. */
export function formaVendaCancelada(payload: unknown): 'em_andamento' | 'finalizada' {
  return typeof payload === 'object' && payload !== null && 'itens_venda' in payload
    ? 'em_andamento'
    : 'finalizada';
}

/**
 * `venda.cancelada` v1 nas duas formas. A forma vem da chave, não de um campo à parte, e cada uma é validada só pelo
 * seu schema: num `z.union` o erro da forma B sairia misturado com o "faltou `sessao_caixa_cancelamento_id`" da A.
 */
export const payloadVendaCanceladaSchema = z.unknown().transform((v, ctx): PayloadVendaCancelada => {
  const schema =
    formaVendaCancelada(v) === 'em_andamento'
      ? payloadVendaCanceladaEmAndamentoSchema
      : payloadVendaCanceladaFinalizadaSchema;
  const r = schema.safeParse(v);
  if (r.success) return r.data;
  for (const issue of r.error.issues)
    ctx.addIssue({ code: 'custom', path: issue.path, message: issue.message });
  return z.NEVER;
});

// ---------------------------------------------------------------------------------------------------------------
// Vasilhame e alerta
// ---------------------------------------------------------------------------------------------------------------

/**
 * `vasilhame.movimentado` v1 (SYNC 9.26): devolução avulsa de cascos vazios (F11 › V), agregado
 * `movimento_vasilhame`, depende da sessão. O contrato aceita os três destinos; na 1C o handler recusa
 * `baixa_comodato` e `vale` (Fase 3). `vales`/`movimentos_vale` chegam com o vale (Fase 3) e ficam livres até lá.
 */
export const payloadVasilhameMovimentadoSchema = z
  .object({
    movimentos_vasilhame: z.object({
      id: uuid,
      sessao_caixa_id: uuid,
      loja_id: uuid,
      caixa_id: uuid,
      terminal_id: uuid,
      operador_id: uuid,
      pessoa_id: anulavel(uuid),
      produto_vasilhame_id: uuid,
      quantidade: maiorQueZero(quantidadeLinhaPdv),
      destino: z.enum(DESTINOS_MOVIMENTO_VASILHAME),
      vale_id: anulavel(uuid),
      ocorrido_em: instante,
    }),
    vales: z.array(z.record(z.string(), z.unknown())).default([]),
    movimentos_vale: z.array(z.record(z.string(), z.unknown())).default([]),
  })
  .superRefine((p, ctx) => {
    const m = p.movimentos_vasilhame;
    // ck_movimentos_vasilhame_comodato e ck_movimentos_vasilhame_vale
    if (m.destino === 'baixa_comodato' && !m.pessoa_id) {
      ctx.addIssue({
        code: 'custom',
        path: ['movimentos_vasilhame', 'pessoa_id'],
        message: 'comodato exige o cliente',
      });
    }
    if ((m.destino === 'vale') !== (m.vale_id != null)) {
      ctx.addIssue({
        code: 'custom',
        path: ['movimentos_vasilhame', 'vale_id'],
        message: 'vale só no destino vale',
      });
    }
  });
export type PayloadVasilhameMovimentado = z.infer<typeof payloadVasilhameMovimentadoSchema>;

/**
 * `vasilhame.movimentado` **v2** (onda da R4, SYNC 9.26, 17.5; F3-B39): o contrato fechado com os **três** destinos, para
 * não precisar de outra versão. `entrada` como na v1; `baixa_comodato` (F3-B39) dá a mesma entrada dos vazios e abate o
 * comodato do cliente; `vale` (F3-B49) leva o vale emitido pelo crédito do casco **no mesmo payload**: exatamente uma
 * linha em `vales` com o id do `vale_id` e ao menos uma em `movimentos_vale`. As colunas dessas linhas são as das
 * tabelas (`COLUNAS_FORA_DO_PAYLOAD`), conferidas pelo handler do destino `vale` com o schema do vale (F3-B41); aqui só
 * a forma. Fora do destino `vale` as duas listas ficam vazias. Anunciada em `versoes_schema` desde o F3-B53.
 */
export const payloadVasilhameMovimentadoV2Schema = payloadVasilhameMovimentadoSchema.superRefine((p, ctx) => {
  const m = p.movimentos_vasilhame;
  if (m.destino !== 'vale') {
    if (p.vales.length || p.movimentos_vale.length) {
      ctx.addIssue({ code: 'custom', path: ['vales'], message: 'vale só no destino vale' });
    }
    return;
  }
  const idsVale = p.vales.map((v) => (typeof v.id === 'string' ? v.id.toLowerCase() : null));
  if (idsVale.length !== 1 || idsVale[0] !== m.vale_id?.toLowerCase()) {
    ctx.addIssue({ code: 'custom', path: ['vales'], message: 'um vale, o do vale_id' });
  }
  if (!p.movimentos_vale.length) {
    ctx.addIssue({ code: 'custom', path: ['movimentos_vale'], message: 'o movimento de emissão do vale' });
  }
});
export type PayloadVasilhameMovimentadoV2 = z.infer<typeof payloadVasilhameMovimentadoV2Schema>;

/** `alerta.cadastro` v1 (SYNC 9.24): agregado `produto`; vira `alertas` com `chave_deduplicacao`. */
export const payloadAlertaCadastroSchema = z.object({
  tipo_alerta: z.enum(TIPOS_ALERTA_CADASTRO),
  produto_id: uuid,
  variacao_id: anulavel(uuid),
  descricao: textoPreenchido(500),
  detalhes: z.record(z.string(), z.unknown()).default({}),
});
export type PayloadAlertaCadastro = z.infer<typeof payloadAlertaCadastroSchema>;

// ---------------------------------------------------------------------------------------------------------------
// Pessoa criada no caixa
// ---------------------------------------------------------------------------------------------------------------

/** Texto do cadastro rápido: a nuvem higieniza (apara, corta no tamanho da coluna, descarta o inválido), nunca recusa. */
const textoCaixa = z.string().nullable().optional();

/**
 * `pessoa.criada_no_caixa` v1 (SYNC 9.18; MD 4.4.9; F3-B37): o cadastro rápido do caixa (F5 › Ins, PDV 14.3), agregado
 * `pessoa` com o id local (o futuro `pessoas_aliases.alias_id` se a nuvem juntar pelo CPF/CNPJ). A chave é a tabela
 * local `pessoas_locais`, não uma tabela da nuvem: os campos são texto livre que a nuvem **higieniza** (o CPF com dígito
 * errado vira cadastro sem documento, o telefone e o e-mail inválidos e o endereço incompleto ficam de fora) em vez de
 * recusar, porque a venda que cita o cliente ficaria retida para sempre atrás do evento em `erro`. Só a forma (o id,
 * os tipos) é do contrato. `nascimento` e `categoria` ficam fora de `pessoas_locais`, como na SYNC 9.18.
 */
export const payloadPessoaCriadaNoCaixaSchema = z.object({
  pessoas_locais: z.object({
    id: uuid,
    tipo: textoCaixa,
    nome: textoCaixa,
    cpf_cnpj: textoCaixa,
    ddd: textoCaixa,
    telefone: textoCaixa,
    email: textoCaixa,
    endereco: anulavel(
      z.object({
        cep: textoCaixa,
        logradouro: textoCaixa,
        numero: textoCaixa,
        complemento: textoCaixa,
        bairro: textoCaixa,
        municipio_ibge: anulavel(z.number().int()),
        uf: textoCaixa,
        referencia: textoCaixa,
      }),
    ),
    criado_em: anulavel(instante),
    criado_por_id: anulavel(uuid),
  }),
  nascimento: textoCaixa,
  categoria: textoCaixa,
});
export type PayloadPessoaCriadaNoCaixa = z.infer<typeof payloadPessoaCriadaNoCaixaSchema>;

// ---------------------------------------------------------------------------------------------------------------
// Vales (MD 3.13.2; SYNC 9.16, 9.17, 9.26; F3-B41)
// ---------------------------------------------------------------------------------------------------------------

/** `ck_vales_tipo`, `ck_vales_status`, `ck_vales_origem_tipo` e `ck_movimentos_vale_tipo` (0029). */
export const TIPOS_VALE = ['vale_troca', 'vale_compra'] as const;
export const STATUS_VALE = ['ativo', 'utilizado', 'expirado', 'cancelado'] as const;
export const ORIGENS_VALE = ['troca', 'manual', 'venda'] as const;
export const TIPOS_MOVIMENTO_VALE = [
  'emissao',
  'utilizacao',
  'estorno_utilizacao',
  'cancelamento',
  'expiracao',
  'ajuste',
] as const;

/**
 * Linha de `vales` que o caixa emite (MD 3.13.2): a mesma no `vale.emitido` (9.17), no `troca.registrada` (9.16,
 * F3-B43) e no `vasilhame.movimentado` v2 com destino `vale` (9.26, F3-B49). O formato do código e do resumo da
 * conferência (D96) é conferido aqui: fora dele é defeito do caixa (`PAYLOAD_INVALIDO`); o dígito verificador, a loja
 * e o caixa do código são do handler (dependem do terminal). `saldo` e `status` vão no payload, mas a nuvem não os
 * grava: o saldo é a soma dos movimentos e o status, derivado dele (F3-Q17).
 */
export const linhaValeSchema = z.object({
  id: uuid,
  codigo: z.string().regex(PADRAO_CODIGO_VALE_REGEX, 'código do vale: VC + 12 dígitos'),
  tipo: z.enum(TIPOS_VALE),
  pessoa_id: anulavel(uuid),
  loja_emissao_id: uuid,
  terminal_emissao_id: anulavel(uuid),
  valor_original: maiorQueZero(dinheiro),
  saldo: dinheiroComSinal,
  validade: data,
  status: z.enum(STATUS_VALE),
  origem_tipo: z.enum(ORIGENS_VALE),
  origem_id: anulavel(uuid),
  conferencia_hash: anulavel(
    z.string().refine(resumoConferenciaValeValido, 'resumo da conferência fora do formato'),
  ),
  emitido_em: instante,
  emitido_por_id: uuid,
});
export type LinhaVale = z.infer<typeof linhaValeSchema>;

/**
 * Linha de `movimentos_vale` (MD 3.13.2). O sinal do `ck_movimentos_vale_sinal` e o `valor <> 0` ficam no payload
 * (`conferirMovimentosVale`), porque uma linha com refinamento não aceita o `extend` do tipo de cada evento.
 */
export const linhaMovimentoValeSchema = z.object({
  id: uuid,
  vale_id: uuid,
  tipo: z.enum(TIPOS_MOVIMENTO_VALE),
  valor: dinheiroComSinal,
  venda_id: anulavel(uuid),
  pagamento_venda_id: anulavel(uuid),
  troca_id: anulavel(uuid),
  terminal_id: anulavel(uuid),
  usuario_id: anulavel(uuid),
  ocorrido_em: instante,
});
export type LinhaMovimentoVale = z.infer<typeof linhaMovimentoValeSchema>;

/** Centavos exatos de um decimal com 2 casas já validado (`"-15.00"` → `-1500n`). */
export const centavosVale = (valor: string): bigint => BigInt(valor.replace('.', ''));

/**
 * `ck_movimentos_vale_valor` e `ck_movimentos_vale_sinal` (0029) em cada movimento: valor diferente de zero, emissão e
 * estorno da utilização positivos, utilização negativa (o cancelamento, a expiração e o ajuste ficam livres). Também
 * recusa o movimento avulso (`vale.*`) que aponta para venda, pagamento ou troca: esses só nascem nos eventos deles.
 */
function conferirMovimentosVale(
  movimentos: readonly LinhaMovimentoVale[],
  ctx: z.RefinementCtx,
  opcoes: { avulso: boolean },
): void {
  movimentos.forEach((m, i) => {
    const c = centavosVale(m.valor);
    const positivo = m.tipo === 'emissao' || m.tipo === 'estorno_utilizacao';
    if (c === BigInt(0) || (positivo && c < BigInt(0)) || (m.tipo === 'utilizacao' && c > BigInt(0))) {
      ctx.addIssue({ code: 'custom', path: ['movimentos_vale', i, 'valor'], message: 'sinal do movimento' });
    }
    if (opcoes.avulso && (m.venda_id || m.pagamento_venda_id || m.troca_id)) {
      ctx.addIssue({
        code: 'custom',
        path: ['movimentos_vale', i],
        message: 'movimento avulso sem venda, pagamento nem troca',
      });
    }
  });
}

/**
 * `vale.emitido` v1 (SYNC 9.17; F3-B41): a **emissão avulsa** (`pdv.vale.emitir`; ex.: crédito por reclamação),
 * agregado `vale`. Exatamente o vale (`origem_tipo = 'manual'`, sem origem) e o movimento de emissão dele, com o valor
 * original. O vale da troca e o da devolução de cascos sobem nos eventos deles, nunca aqui (evita a emissão em
 * dobro). Sem `saldo_local_antes`: na emissão não há saldo anterior (só o `vale.utilizado` e o `vale.cancelado` o
 * levam). Anunciado em `versoes_schema` desde o F3-B53.
 */
export const payloadValeEmitidoSchema = z
  .object({
    vales: z.array(linhaValeSchema.extend({ origem_tipo: z.literal('manual') })).length(1),
    movimentos_vale: z.array(linhaMovimentoValeSchema.extend({ tipo: z.literal('emissao') })).length(1),
  })
  .superRefine((p, ctx) => {
    const v = p.vales[0];
    const m = p.movimentos_vale[0];
    if (!v || !m) return;
    if (v.origem_id != null) {
      ctx.addIssue({ code: 'custom', path: ['vales', 0, 'origem_id'], message: 'emissão avulsa sem origem' });
    }
    if (m.vale_id.toLowerCase() !== v.id.toLowerCase()) {
      ctx.addIssue({ code: 'custom', path: ['movimentos_vale', 0, 'vale_id'], message: 'outro vale' });
    }
    if (centavosVale(m.valor) !== centavosVale(v.valor_original)) {
      ctx.addIssue({
        code: 'custom',
        path: ['movimentos_vale', 0, 'valor'],
        message: 'a emissão é o valor original do vale',
      });
    }
    conferirMovimentosVale(p.movimentos_vale, ctx, { avulso: true });
  });
export type PayloadValeEmitido = z.infer<typeof payloadValeEmitidoSchema>;

/**
 * O vale do `vasilhame.movimentado` v2 com destino `vale` (SYNC 9.26; F3-B49; D86): o crédito dos cascos devolvidos, o
 * conteúdo das listas `vales` e `movimentos_vale` que a v2 deixa livres (a forma é dela; o conteúdo, do handler do
 * destino, que confere com este schema e devolve `PAYLOAD_INVALIDO`). Como o avulso do `vale.emitido` (9.17): um
 * vale-compra (`tipo = 'vale_compra'`, `origem_tipo = 'manual'`, sem `origem_id`; a ligação com a devolução fica em
 * `movimentos_vasilhame.vale_id`) e exatamente o movimento de emissão do valor original, sem venda, pagamento nem troca.
 * O cliente do vale é o da devolução (`movimentos_vasilhame.pessoa_id`, conferido pelo handler).
 */
export const valeDoVasilhameSchema = z
  .object({
    vales: z
      .array(linhaValeSchema.extend({ tipo: z.literal('vale_compra'), origem_tipo: z.literal('manual') }))
      .length(1),
    movimentos_vale: z.array(linhaMovimentoValeSchema.extend({ tipo: z.literal('emissao') })).length(1),
  })
  .superRefine((p, ctx) => {
    const v = p.vales[0];
    const m = p.movimentos_vale[0];
    if (!v || !m) return;
    if (v.origem_id != null) {
      ctx.addIssue({
        code: 'custom',
        path: ['vales', 0, 'origem_id'],
        message: 'crédito dos cascos sem origem',
      });
    }
    if (m.vale_id.toLowerCase() !== v.id.toLowerCase()) {
      ctx.addIssue({ code: 'custom', path: ['movimentos_vale', 0, 'vale_id'], message: 'outro vale' });
    }
    if (centavosVale(m.valor) !== centavosVale(v.valor_original)) {
      ctx.addIssue({
        code: 'custom',
        path: ['movimentos_vale', 0, 'valor'],
        message: 'a emissão é o valor original do vale',
      });
    }
    conferirMovimentosVale(p.movimentos_vale, ctx, { avulso: true });
  });
export type ValeDoVasilhame = z.infer<typeof valeDoVasilhameSchema>;

/**
 * `vale.utilizado` v1 (SYNC 9.17; F3-B41): só o **resgate do saldo em dinheiro** (`pdv.troca.devolver_dinheiro`),
 * agregado `vale` (o vale resgatado). O uso do vale como pagamento de venda nunca vem aqui: é o `venda.finalizada` v3
 * (F3-B42). Exatamente o movimento de utilização (negativo) e a saída da gaveta (`devolucao_troca` sem `troca_id`) do
 * mesmo valor. `saldo_local_antes` (só payload) é o saldo que o caixa enxergava (MD 4.5): vai para o resultado, para a
 * auditoria e, quando o saldo fica negativo, para o `VALE_SALDO_NEGATIVO` (`dados.ultimo_movimento`, ao lado do saldo
 * da nuvem). Anunciado em `versoes_schema` desde o F3-B53.
 */
export const payloadValeUtilizadoSchema = z
  .object({
    movimentos_vale: z.array(linhaMovimentoValeSchema.extend({ tipo: z.literal('utilizacao') })).length(1),
    movimentos_caixa: z.array(movimentoDoTipo('devolucao_troca')).length(1),
    saldo_local_antes: dinheiroComSinal,
  })
  .superRefine((p, ctx) => {
    const m = p.movimentos_vale[0];
    const c = p.movimentos_caixa[0];
    if (!m || !c) return;
    conferirMovimentosVale(p.movimentos_vale, ctx, { avulso: true });
    if (c.troca_id != null) {
      ctx.addIssue({
        code: 'custom',
        path: ['movimentos_caixa', 0, 'troca_id'],
        message: 'resgate sem troca',
      });
    }
    if (centavosVale(c.valor) !== -centavosVale(m.valor)) {
      ctx.addIssue({
        code: 'custom',
        path: ['movimentos_caixa', 0, 'valor'],
        message: 'a saída da gaveta é o valor resgatado',
      });
    }
  });
export type PayloadValeUtilizado = z.infer<typeof payloadValeUtilizadoSchema>;

/**
 * `vale.cancelado` v1 (SYNC 9.17; F3-B41): o cancelamento do vale emitido **neste terminal**, na sessão aberta
 * (`pdv.troca.realizar`), agregado `vale`. Só as colunas de cancelamento (como o `caixa.movimento_cancelado`) e o
 * movimento `cancelamento` de −saldo do caixa (`saldo_local_antes`); com o saldo local zerado, sem movimento
 * (`ck_movimentos_vale_valor` não aceita zero). Anunciado em `versoes_schema` desde o F3-B53.
 */
export const payloadValeCanceladoSchema = z
  .object({
    vales: z.object({
      id: uuid,
      status: z.literal('cancelado'),
      cancelado_em: instante,
      cancelado_por_id: uuid,
      motivo_cancelamento: textoPreenchido(255),
    }),
    movimentos_vale: z.array(linhaMovimentoValeSchema.extend({ tipo: z.literal('cancelamento') })).max(1),
    saldo_local_antes: dinheiroComSinal,
  })
  .superRefine((p, ctx) => {
    conferirMovimentosVale(p.movimentos_vale, ctx, { avulso: true });
    p.movimentos_vale.forEach((m, i) => {
      if (m.vale_id.toLowerCase() !== p.vales.id.toLowerCase()) {
        ctx.addIssue({ code: 'custom', path: ['movimentos_vale', i, 'vale_id'], message: 'outro vale' });
      }
    });
    const soma = p.movimentos_vale.reduce((t, m) => t + centavosVale(m.valor), BigInt(0));
    if (soma !== -centavosVale(p.saldo_local_antes)) {
      ctx.addIssue({
        code: 'custom',
        path: ['movimentos_vale'],
        message: 'o cancelamento zera o saldo local do vale',
      });
    }
  });
export type PayloadValeCancelado = z.infer<typeof payloadValeCanceladoSchema>;

// ---------------------------------------------------------------------------------------------------------------
// Trocas (MD 3.13.1; SYNC 9.16; F3-B43)
// ---------------------------------------------------------------------------------------------------------------

/** `ck_trocas_resolucao`, `ck_trocas_status` e `ck_itens_troca_destino` (0029). */
export const RESOLUCOES_TROCA = ['troca_imediata', 'vale_troca', 'dinheiro'] as const;
export const STATUS_TROCA = ['registrada', 'cancelada'] as const;
/** Para onde vai o produto devolvido (D93, F3-Q22): volta ao estoque vendável ou entra direto na avaria. */
export const DESTINOS_ITEM_TROCA = ['estoque', 'avaria'] as const;

/**
 * Linha de `trocas` que o caixa grava (MD 3.13.1). `codigo` (sequência da nuvem), `origem` (`pdv`, o padrão) e o
 * cancelamento (só pelo ERP) não sobem (`COLUNAS_FORA_DO_PAYLOAD`); `venda_nova_id` sobe nula (a nuvem a preenche ao
 * aplicar a venda que paga com o vale da troca imediata) e `documento_fiscal_id` também (nada fiscal até a 3F).
 */
const linhaTrocaSchema = z.object({
  id: uuid,
  loja_id: uuid,
  caixa_id: uuid,
  terminal_id: uuid,
  sessao_caixa_id: uuid,
  numero_caixa: z.number().int().min(1),
  venda_origem_id: anulavel(uuid),
  sem_venda_origem: z.boolean(),
  cliente_id: anulavel(uuid),
  operador_id: uuid,
  autorizado_por_id: anulavel(uuid),
  motivo: textoPreenchido(255),
  resolucao: z.enum(RESOLUCOES_TROCA),
  valor_total: maiorQueZero(dinheiro),
  vale_id: anulavel(uuid),
  venda_nova_id: z.null().optional(),
  movimento_caixa_id: anulavel(uuid),
  documento_fiscal_id: z.null().optional(),
  ocorrida_em: instante,
  status: z.literal('registrada'),
});

/** Item devolvido (MD 3.13.1): `valor_unitario` é o líquido unitário pago (com o rateio), nunca o preço atual. */
const itemTrocaSchema = z.object({
  id: uuid,
  troca_id: uuid,
  sequencia: z.number().int().min(1),
  item_venda_origem_id: anulavel(uuid),
  produto_id: uuid,
  variacao_id: anulavel(uuid),
  lote_id: anulavel(uuid),
  quantidade: maiorQueZero(quantidadeLinhaPdv),
  valor_unitario: preco,
  valor_total: dinheiro,
  destino: z.enum(DESTINOS_ITEM_TROCA),
  motivo: anulavel(texto(255)),
});

/**
 * `troca.registrada` v1 (SYNC 9.16; PDV 23; F3-B43), agregado `troca`: a troca (ou devolução) no caixa, com os itens
 * devolvidos e o que o cliente recebeu, **dentro** do evento (nunca um `vale.emitido` à parte, que contaria a emissão
 * duas vezes):
 * - `vale_troca` e `troca_imediata`: exatamente o vale (`tipo = 'vale_troca'`, `origem_tipo = 'troca'`, `origem_id` = a
 *   troca) de **todo** o crédito (o `valor_total`) e o movimento de emissão dele; a venda nova da troca imediata paga
 *   com esse vale no `venda.finalizada` seguinte, e o restante fica como saldo do mesmo vale;
 * - `dinheiro`: exatamente a saída `devolucao_troca` da gaveta, com o `troca_id` e o `valor_total`, na sessão da troca.
 * `sem_venda_origem` é o contrário de ter `venda_origem_id`; com a venda, todo item cita o item de origem, e sem ela
 * nenhum. Σ `itens_troca.valor_total` = `valor_total`. Anunciado em `versoes_schema` desde o F3-B53.
 */
export const payloadTrocaRegistradaSchema = z
  .object({
    trocas: linhaTrocaSchema,
    itens_troca: z.array(itemTrocaSchema).min(1),
    vales: z
      .array(linhaValeSchema.extend({ tipo: z.literal('vale_troca'), origem_tipo: z.literal('troca') }))
      .max(1),
    movimentos_vale: z.array(linhaMovimentoValeSchema.extend({ tipo: z.literal('emissao') })).max(1),
    movimentos_caixa: z.array(movimentoDoTipo('devolucao_troca')).max(1),
  })
  .superRefine((p, ctx) => {
    const t = p.trocas;
    const id = t.id.toLowerCase();
    const mesmo = (a: string | null | undefined, b: string | null | undefined) =>
      (a ?? '').toLowerCase() === (b ?? '').toLowerCase();
    const problema = (path: (string | number)[], message: string) =>
      ctx.addIssue({ code: 'custom', path, message });
    if (t.sem_venda_origem === (t.venda_origem_id != null)) {
      problema(
        ['trocas', 'sem_venda_origem'],
        'sem venda de origem exatamente quando não há venda_origem_id',
      );
    }
    const sequencias = new Set<number>();
    const ids = new Set<string>();
    let soma = BigInt(0);
    p.itens_troca.forEach((i, n) => {
      if (!mesmo(i.troca_id, id)) problema(['itens_troca', n, 'troca_id'], 'outra troca');
      if (sequencias.has(i.sequencia)) problema(['itens_troca', n, 'sequencia'], 'sequência repetida');
      if (ids.has(i.id.toLowerCase())) problema(['itens_troca', n, 'id'], 'item repetido');
      sequencias.add(i.sequencia);
      ids.add(i.id.toLowerCase());
      if (t.sem_venda_origem ? i.item_venda_origem_id != null : i.item_venda_origem_id == null) {
        problema(
          ['itens_troca', n, 'item_venda_origem_id'],
          t.sem_venda_origem ? 'troca sem venda de origem sem item de origem' : 'item sem o item de origem',
        );
      }
      soma += centavosVale(i.valor_total);
    });
    if (soma !== centavosVale(t.valor_total)) {
      problema(['trocas', 'valor_total'], 'o valor da troca é a soma dos itens');
    }
    conferirMovimentosVale(p.movimentos_vale, ctx, { avulso: false });
    const comVale = t.resolucao === 'vale_troca' || t.resolucao === 'troca_imediata';
    const v = p.vales[0];
    const mv = p.movimentos_vale[0];
    const c = p.movimentos_caixa[0];
    if (comVale) {
      if (!v || !mv || p.movimentos_caixa.length) {
        problema(['vales'], 'vale-troca e troca imediata: o vale e a emissão, sem saída da gaveta');
        return;
      }
      if (!mesmo(t.vale_id, v.id)) problema(['trocas', 'vale_id'], 'o vale da troca');
      if (t.movimento_caixa_id != null) problema(['trocas', 'movimento_caixa_id'], 'sem saída da gaveta');
      if (!mesmo(v.origem_id, id)) problema(['vales', 0, 'origem_id'], 'o vale nasce da troca');
      if (centavosVale(v.valor_original) !== centavosVale(t.valor_total)) {
        problema(['vales', 0, 'valor_original'], 'o vale é todo o crédito da troca');
      }
      if (!mesmo(mv.vale_id, v.id)) problema(['movimentos_vale', 0, 'vale_id'], 'outro vale');
      if (!mesmo(mv.troca_id, id)) problema(['movimentos_vale', 0, 'troca_id'], 'a emissão é da troca');
      if (mv.venda_id || mv.pagamento_venda_id) {
        problema(['movimentos_vale', 0], 'a emissão da troca sem venda nem pagamento');
      }
      if (centavosVale(mv.valor) !== centavosVale(v.valor_original)) {
        problema(['movimentos_vale', 0, 'valor'], 'a emissão é o valor original do vale');
      }
      return;
    }
    if (!c || p.vales.length || p.movimentos_vale.length) {
      problema(['movimentos_caixa'], 'devolução em dinheiro: a saída da gaveta, sem vale');
      return;
    }
    if (t.vale_id != null) problema(['trocas', 'vale_id'], 'devolução em dinheiro sem vale');
    if (!mesmo(t.movimento_caixa_id, c.id)) problema(['trocas', 'movimento_caixa_id'], 'a saída da troca');
    if (!mesmo(c.troca_id, id)) problema(['movimentos_caixa', 0, 'troca_id'], 'a saída é da troca');
    if (!mesmo(c.sessao_caixa_id, t.sessao_caixa_id)) {
      problema(['movimentos_caixa', 0, 'sessao_caixa_id'], 'a saída é da sessão da troca');
    }
    if (centavosVale(c.valor) !== centavosVale(t.valor_total)) {
      problema(['movimentos_caixa', 0, 'valor'], 'a saída da gaveta é o valor da troca');
    }
  });
export type PayloadTrocaRegistrada = z.infer<typeof payloadTrocaRegistradaSchema>;

// ---------------------------------------------------------------------------------------------------------------
// Orçamentos (MD 3.11.1; SYNC 9.19; PDV 24; F3-B60)
// ---------------------------------------------------------------------------------------------------------------

/** `ck_orcamentos_desconto_tipo` (0030). */
export const TIPOS_DESCONTO_ORCAMENTO = ['valor', 'percentual'] as const;

/**
 * `orcamento.criado_no_caixa` v1 (SYNC 9.19; PDV 24.2; D118, D254; F3-B60): o orçamento que o caixa online cria ("Salvar
 * como orçamento" no F9), agregado `orcamento`, com os itens. Nasce `aberto`, com `origem = 'pdv'` e o terminal de
 * origem (o handler confere que são a loja e o terminal do evento); o `codigo` vem no resultado do push (`{codigo}`).
 * Cada item é deste orçamento, com `sequencia` e id próprios. A pessoa e o vendedor têm FK na nuvem: o que não vale vira
 * nulo com alerta no handler, nunca recusa (padrões da Fase 3). Anunciado em `versoes_schema` desde o F3-B65 (release R5).
 */
export const payloadOrcamentoCriadoNoCaixaSchema = z
  .object({
    orcamentos: z.object({
      id: uuid,
      loja_id: uuid,
      pessoa_id: anulavel(uuid),
      nome: textoPreenchido(150),
      email: anulavel(texto(254)),
      telefone: anulavel(texto(20)),
      data,
      dias_validade: z.number().int().min(0).max(365),
      ativo: z.boolean(),
      status: z.literal('aberto'),
      vendedor_id: anulavel(uuid),
      desconto_tipo: anulavel(z.enum(TIPOS_DESCONTO_ORCAMENTO)),
      desconto_valor: dinheiro,
      desconto_pct: anulavel(percentual.refine((v) => Number(v) <= 100, 'percentual até 100')),
      subtotal_bruto: dinheiro,
      total: dinheiro,
      // `text` na nuvem: sem limite próprio além do tamanho do lote (SYNC 19.2).
      condicoes_pagamento: anulavel(z.string()),
      observacoes: anulavel(z.string()),
      origem: z.literal('pdv'),
      origem_terminal_id: uuid,
    }),
    itens_orcamento: z
      .array(
        z.object({
          id: uuid,
          orcamento_id: uuid,
          sequencia: z.number().int().min(1),
          produto_id: uuid,
          variacao_id: anulavel(uuid),
          descricao: textoPreenchido(120),
          unidade: textoPreenchido(6),
          quantidade: maiorQueZero(quantidade),
          preco_unitario: preco,
          desconto_item: dinheiro,
          valor_total: dinheiro,
          observacao: anulavel(texto(255)),
        }),
      )
      .min(1),
  })
  .superRefine((p, ctx) => {
    const id = p.orcamentos.id.toLowerCase();
    const sequencias = new Set<number>();
    const ids = new Set<string>();
    p.itens_orcamento.forEach((i, n) => {
      if (i.orcamento_id.toLowerCase() !== id) {
        ctx.addIssue({
          code: 'custom',
          path: ['itens_orcamento', n, 'orcamento_id'],
          message: 'outro orçamento',
        });
      }
      if (sequencias.has(i.sequencia)) {
        ctx.addIssue({
          code: 'custom',
          path: ['itens_orcamento', n, 'sequencia'],
          message: 'sequência repetida',
        });
      }
      if (ids.has(i.id.toLowerCase())) {
        ctx.addIssue({ code: 'custom', path: ['itens_orcamento', n, 'id'], message: 'item repetido' });
      }
      sequencias.add(i.sequencia);
      ids.add(i.id.toLowerCase());
    });
  });
export type PayloadOrcamentoCriadoNoCaixa = z.infer<typeof payloadOrcamentoCriadoNoCaixaSchema>;

/**
 * `orcamento.convertido` v1 (SYNC 9.19; PDV 24.1; F3-B60): gravado na mesma transação local do `venda.finalizada` que
 * importou o orçamento, na sequência seguinte; agregado `orcamento`. Sem tabela própria: a nuvem grava `venda_id` e
 * `convertido_em` no orçamento e limpa a reserva. Anunciado em `versoes_schema` desde o F3-B65 (release R5).
 */
export const payloadOrcamentoConvertidoSchema = z.object({
  orcamento_id: uuid,
  venda_id: uuid,
  convertido_em: instante,
});
export type PayloadOrcamentoConvertido = z.infer<typeof payloadOrcamentoConvertidoSchema>;

// ---------------------------------------------------------------------------------------------------------------
// Crediário no caixa (SYNC 9.25; PDV 16.13; MD 3.12.5; Fase 4, F4-B21)
// ---------------------------------------------------------------------------------------------------------------

/**
 * Formas do recebimento de crediário no caixa (PDV 16.13 item 4; SYNC 9.25): dinheiro, PIX e cartão, sem crediário nem
 * vale (o recebimento não vira outra dívida). A mesma lista do `ck_pagamentos_recebimento_crediario_tipo_forma` (0038).
 */
export const TIPOS_FORMA_RECEBIMENTO_CREDIARIO = [
  'dinheiro',
  'pix',
  'cartao_credito',
  'cartao_debito',
] as const satisfies readonly (typeof TIPOS_FORMA_PAGAMENTO)[number][];

/**
 * Uma linha do `recebimentos_crediario.parcelas` (o `ParcelaAlocada` do `alocarRecebimento`, F4-B2): a parcela, o
 * principal, os juros e a multa que o caixa alocou nela, na ordem do caixa (a nuvem aplica nesta ordem, sem recalcular).
 */
const parcelaRecebimentoCrediario = z
  .object({
    parcela_financeira_id: uuid,
    valor_principal: dinheiro,
    juros: dinheiro,
    multa: dinheiro,
  })
  .refine(
    (l) => Number(l.valor_principal) + Number(l.juros) + Number(l.multa) > 0,
    'parcela sem valor recebido',
  );

/** Linha de `recebimentos_crediario` do `crediario.recebido` (MD 3.12.5), ainda sem cancelamento. */
const recebimentoCrediario = z.object({
  id: uuid,
  sessao_caixa_id: uuid,
  loja_id: uuid,
  caixa_id: uuid,
  terminal_id: uuid,
  operador_id: uuid,
  pessoa_id: uuid,
  valor_total: maiorQueZero(dinheiro),
  valor_juros: dinheiro.optional(),
  valor_multa: dinheiro.optional(),
  valor_desconto: dinheiro.optional(),
  parcelas: z.array(parcelaRecebimentoCrediario).min(1),
  ocorrido_em: instante,
  // O cancelamento sobe no `crediario.recebimento_cancelado`: aqui o recebimento nasce sem ele (como o exemplo da 9.25).
  cancelado: z.literal(false).optional(),
  cancelado_em: z.null().optional(),
  cancelado_por_id: z.null().optional(),
  motivo_cancelamento: z.null().optional(),
});

/**
 * Linha de `pagamentos_recebimento_crediario` (MD 3.12.5): as colunas de `pagamentos_venda` com
 * `recebimento_crediario_id` no lugar de `venda_id`, só nas formas do recebimento. `status` só `pendente` ou `aprovado`
 * (o estornado vem no cancelamento).
 */
const pagamentoRecebimentoCrediario = pagamentoVenda.omit({ venda_id: true }).extend({
  recebimento_crediario_id: uuid,
  tipo_forma: z.enum(TIPOS_FORMA_RECEBIMENTO_CREDIARIO),
  status: z.literal(['pendente', 'aprovado']).optional(),
});

/**
 * `crediario.recebido` v1 (SYNC 9.25; PDV 16.13): agregado `recebimento_crediario`, depende da sessão e, se for o caso,
 * da pessoa local (SYNC 8.5). O recebimento com as parcelas na ordem do caixa, os pagamentos (dinheiro com o troco, PIX
 * ou cartão) e o `saldo_local_antes` (só payload na 9.25: o `credito_em_aberto` que o caixa via, para o alerta de
 * divergência; a nuvem o grava na linha). **As somas não recusam** (P6): o valor acima do que as parcelas ainda devem (a
 * parcela paga por outro canal, dois caixas offline) vira crédito do cliente com o alerta `RECEBIMENTO_CREDIARIO_A_MAIOR`
 * (F4-Q10 = D303, no handler do F4-B25), e o "Valor acima do saldo devedor" é recusa do caixa (`alocarRecebimento`).
 * Recusa só o que o caixa nunca gera: a parcela repetida (seria baixada duas vezes), o pagamento de outro recebimento, a
 * sequência ou o id repetido e o troco fora do dinheiro. Handler desde o F4-B25 (`sync/handlers/crediario.ts` da API),
 * fora do `versoes_schema` até o F4-B29.
 */
export const payloadCrediarioRecebidoSchema = z
  .object({
    recebimentos_crediario: recebimentoCrediario,
    pagamentos_recebimento_crediario: z.array(pagamentoRecebimentoCrediario).min(1),
    saldo_local_antes: dinheiroComSinal,
  })
  .superRefine((p, ctx) => {
    const id = p.recebimentos_crediario.id.toLowerCase();
    const parcelas = new Set<string>();
    p.recebimentos_crediario.parcelas.forEach((l, i) => {
      const chave = l.parcela_financeira_id.toLowerCase();
      if (parcelas.has(chave)) {
        ctx.addIssue({
          code: 'custom',
          path: ['recebimentos_crediario', 'parcelas', i, 'parcela_financeira_id'],
          message: 'parcela repetida',
        });
      }
      parcelas.add(chave);
    });
    const sequencias = new Set<number>();
    const ids = new Set<string>();
    p.pagamentos_recebimento_crediario.forEach((pg, i) => {
      const erro = (campo: string, message: string) =>
        ctx.addIssue({ code: 'custom', path: ['pagamentos_recebimento_crediario', i, campo], message });
      if (pg.recebimento_crediario_id.toLowerCase() !== id)
        erro('recebimento_crediario_id', 'outro recebimento');
      if (sequencias.has(pg.sequencia)) erro('sequencia', 'sequência repetida');
      if (ids.has(pg.id.toLowerCase())) erro('id', 'pagamento repetido');
      // PDV 16.1: troco só no dinheiro (o cartão e o PIX recebem o valor exato).
      if (pg.troco !== undefined && Number(pg.troco) > 0 && pg.tipo_forma !== 'dinheiro')
        erro('troco', 'troco só no dinheiro');
      sequencias.add(pg.sequencia);
      ids.add(pg.id.toLowerCase());
    });
  });
export type PayloadCrediarioRecebido = z.infer<typeof payloadCrediarioRecebidoSchema>;

/**
 * Os estornos do cancelamento do recebimento de crediário por forma (F4-B25b; README da API › decisão 338): o dinheiro
 * volta ao cliente pela forma em que entrou. O dinheiro sai da gaveta (`dinheiro_devolvido`); o PIX, pela devolução do
 * PIX; o cartão, pelo cancelamento na maquininha ou no TEF. Ficam de fora o `dinheiro_nao_devolvido` (o cancelamento
 * técnico deixaria a parcela em aberto com o dinheiro na gaveta), o `devolvido_em_dinheiro` do PIX e do cartão (O22:
 * a nuvem teria de tirar o dinheiro da gaveta e manter o PIX ou a conta da adquirente; fica para depois, se o dono
 * pedir) e os da venda (`credito_cancelado`, `vale_restituido`, `transferido`). O contrato aceita a união das listas; o handler
 * confere a forma gravada do pagamento (`PAYLOAD_INVALIDO` na que não casa, que o caixa nunca gera).
 */
export const ESTORNOS_RECEBIMENTO_CREDIARIO = {
  dinheiro: ['dinheiro_devolvido'],
  pix: ['pix_devolvido_api', 'pix_devolucao_manual', 'pix_devolucao_pendente'],
  cartao_credito: ['tef_cancelado', 'tef_estorno_pendente', 'pos_cancelado_na_maquininha'],
  cartao_debito: ['tef_cancelado', 'tef_estorno_pendente', 'pos_cancelado_na_maquininha'],
} as const satisfies Record<(typeof TIPOS_FORMA_RECEBIMENTO_CREDIARIO)[number], readonly EstornoPagamento[]>;
const ESTORNOS_DO_RECEBIMENTO = [...new Set(Object.values(ESTORNOS_RECEBIMENTO_CREDIARIO).flat())] as [
  EstornoPagamento,
  ...EstornoPagamento[],
];

/**
 * `crediario.recebimento_cancelado` v1 (SYNC 9.25; PDV 16.13 item 10): só na sessão aberta, com
 * `pdv.caixa.cancelar_movimento` e o motivo. O recebimento só com as colunas de cancelamento, a sessão em que ele
 * aconteceu (`sessao_caixa_cancelamento_id`, gravada na linha) e cada pagamento estornado com o `estorno` (só payload,
 * como no `venda.cancelada` forma A, da lista `ESTORNOS_RECEBIMENTO_CREDIARIO`); a nuvem estorna as baixas (handler
 * desde o F4-B25b, `sync/handlers/crediario.ts` da API, fora do `versoes_schema` até o F4-B29). Todos os pagamentos do
 * recebimento vêm estornados (o cancelamento é do recebimento inteiro).
 */
export const payloadCrediarioRecebimentoCanceladoSchema = z
  .object({
    recebimentos_crediario: z.object({
      id: uuid,
      cancelado: z.literal(true),
      cancelado_em: instante,
      cancelado_por_id: uuid,
      motivo_cancelamento: textoPreenchido(255),
    }),
    sessao_caixa_cancelamento_id: uuid,
    pagamentos_recebimento_crediario: z
      .array(z.object({ id: uuid, status: z.literal('estornado'), estorno: z.enum(ESTORNOS_DO_RECEBIMENTO) }))
      .min(1),
  })
  .superRefine((p, ctx) => {
    const ids = new Set<string>();
    p.pagamentos_recebimento_crediario.forEach((pg, i) => {
      if (ids.has(pg.id.toLowerCase())) {
        ctx.addIssue({
          code: 'custom',
          path: ['pagamentos_recebimento_crediario', i, 'id'],
          message: 'pagamento repetido',
        });
      }
      ids.add(pg.id.toLowerCase());
    });
  });
export type PayloadCrediarioRecebimentoCancelado = z.infer<typeof payloadCrediarioRecebimentoCanceladoSchema>;

// ---------------------------------------------------------------------------------------------------------------
// Catálogo
// ---------------------------------------------------------------------------------------------------------------

export interface ContratoEvento {
  /** `agregado_tipo` do envelope (SYNC 7.3). */
  agregadoTipo: string;
  /** Schema por `versao_schema`. */
  versoes: Readonly<Record<number, z.ZodType>>;
  /** O `agregado_id` que o envelope deve trazer, lido do payload já validado. */
  agregadoId(payload: never): string;
}

/**
 * Tipos de evento de caixa, venda, vasilhame e alerta com contrato fixado (Fase 1C), o cadastro rápido de cliente
 * (F3-B37), os `vale.*` (F3-B41), o `troca.registrada` (F3-B43), os `orcamento.*` (F3-B60) e os `crediario.*` (F4-B21).
 * Contrato aqui não é handler: a nuvem só anuncia o tipo em `versoes_schema` (`/sync/estado`) quando o handler existe
 * (`HANDLERS` da API) e não está marcado `anunciada: false` (o `pessoa.criada_no_caixa`, os `vale.*` e o
 * `troca.registrada` entraram no F3-B53, a R4; os `orcamento.*`, no F3-B65, a R5; os `crediario.*` ganham handler no
 * F4-B25 e no F4-B25b, ainda sem anúncio, e o anúncio é do F4-B29, a R7), e o PDV só grava o tipo anunciado (T13).
 */
export const CONTRATOS_EVENTOS = {
  'caixa.aberto': {
    agregadoTipo: 'sessao_caixa',
    versoes: { 1: payloadCaixaAbertoSchema },
    agregadoId: (p: PayloadCaixaAberto) => p.sessoes_caixa.id,
  },
  'caixa.reforco': {
    agregadoTipo: 'movimento_caixa',
    versoes: { 1: payloadCaixaReforcoSchema },
    agregadoId: (p: PayloadCaixaReforco) => p.movimentos_caixa.id,
  },
  'caixa.sangria': {
    agregadoTipo: 'movimento_caixa',
    versoes: { 1: payloadCaixaSangriaSchema },
    agregadoId: (p: PayloadCaixaSangria) => p.movimentos_caixa.id,
  },
  'caixa.movimento_cancelado': {
    agregadoTipo: 'movimento_caixa',
    versoes: { 1: payloadCaixaMovimentoCanceladoSchema },
    agregadoId: (p: PayloadCaixaMovimentoCancelado) => p.movimentos_caixa.id,
  },
  'caixa.fechado': {
    agregadoTipo: 'sessao_caixa',
    versoes: { 1: payloadCaixaFechadoSchema },
    agregadoId: (p: PayloadCaixaFechado) => p.sessoes_caixa.id,
  },
  'venda.finalizada': {
    agregadoTipo: 'venda',
    versoes: {
      1: payloadVendaFinalizadaSchema,
      2: payloadVendaFinalizadaV2Schema,
      3: payloadVendaFinalizadaV3Schema,
    },
    agregadoId: (p: PayloadVendaFinalizada) => p.vendas.id,
  },
  'venda.cancelada': {
    agregadoTipo: 'venda',
    versoes: { 1: payloadVendaCanceladaSchema },
    agregadoId: (p: PayloadVendaCancelada) => p.vendas.id,
  },
  'vasilhame.movimentado': {
    agregadoTipo: 'movimento_vasilhame',
    versoes: { 1: payloadVasilhameMovimentadoSchema, 2: payloadVasilhameMovimentadoV2Schema },
    agregadoId: (p: PayloadVasilhameMovimentado) => p.movimentos_vasilhame.id,
  },
  'alerta.cadastro': {
    agregadoTipo: 'produto',
    versoes: { 1: payloadAlertaCadastroSchema },
    agregadoId: (p: PayloadAlertaCadastro) => p.produto_id,
  },
  'pessoa.criada_no_caixa': {
    agregadoTipo: 'pessoa',
    versoes: { 1: payloadPessoaCriadaNoCaixaSchema },
    agregadoId: (p: PayloadPessoaCriadaNoCaixa) => p.pessoas_locais.id,
  },
  'vale.emitido': {
    agregadoTipo: 'vale',
    versoes: { 1: payloadValeEmitidoSchema },
    agregadoId: (p: PayloadValeEmitido) => p.vales[0]!.id,
  },
  'vale.utilizado': {
    agregadoTipo: 'vale',
    versoes: { 1: payloadValeUtilizadoSchema },
    agregadoId: (p: PayloadValeUtilizado) => p.movimentos_vale[0]!.vale_id,
  },
  'vale.cancelado': {
    agregadoTipo: 'vale',
    versoes: { 1: payloadValeCanceladoSchema },
    agregadoId: (p: PayloadValeCancelado) => p.vales.id,
  },
  'troca.registrada': {
    agregadoTipo: 'troca',
    versoes: { 1: payloadTrocaRegistradaSchema },
    agregadoId: (p: PayloadTrocaRegistrada) => p.trocas.id,
  },
  'orcamento.criado_no_caixa': {
    agregadoTipo: 'orcamento',
    versoes: { 1: payloadOrcamentoCriadoNoCaixaSchema },
    agregadoId: (p: PayloadOrcamentoCriadoNoCaixa) => p.orcamentos.id,
  },
  'orcamento.convertido': {
    agregadoTipo: 'orcamento',
    versoes: { 1: payloadOrcamentoConvertidoSchema },
    agregadoId: (p: PayloadOrcamentoConvertido) => p.orcamento_id,
  },
  'crediario.recebido': {
    agregadoTipo: 'recebimento_crediario',
    versoes: { 1: payloadCrediarioRecebidoSchema },
    agregadoId: (p: PayloadCrediarioRecebido) => p.recebimentos_crediario.id,
  },
  'crediario.recebimento_cancelado': {
    agregadoTipo: 'recebimento_crediario',
    versoes: { 1: payloadCrediarioRecebimentoCanceladoSchema },
    agregadoId: (p: PayloadCrediarioRecebimentoCancelado) => p.recebimentos_crediario.id,
  },
} as const satisfies Record<string, ContratoEvento>;
export type TipoEventoContratado = keyof typeof CONTRATOS_EVENTOS;

/**
 * Colunas de cada tabela que o payload não leva (SYNC 9.1; T17): as padrão ficam implícitas. O teste da API
 * (`contratos-eventos.spec.ts`) confere que colunas do Drizzle − estas = chaves do contrato.
 */
export const COLUNAS_FORA_DO_PAYLOAD = {
  vendas: {
    /** Só a nuvem preenche (MD 4.3); `relogio_confiavel` vem do envelope (T5). */
    nuvem: ['custo_total', 'relogio_confiavel'],
    /** Venda do ERP (Fase 3): nunca vem do caixa. */
    erp: [
      'endereco_entrega_id',
      'endereco_faturamento_id',
      'data_entrega',
      'observacao_nfe',
      'frete_modalidade',
      'frete_tipo',
      'transportadora_id',
      'volumes',
      'qtd_parcelas',
    ],
  },
  itens_venda: {
    nuvem: ['comissao_pct', 'valor_comissao', 'custo_unitario', 'quantidade_devolvida'],
    erp: [],
  },
  pagamentos_venda: { nuvem: ['conta_financeira_id'], erp: [] },
  movimentos_caixa: {
    /** As de cancelamento vêm no `caixa.movimento_cancelado`; a conta corrente é da Fase 4. */
    nuvem: [
      'cancelado_em',
      'cancelado_por_id',
      'autorizado_cancelamento_por_id',
      'motivo_cancelamento',
      'movimento_conta_corrente_id',
    ],
    erp: [],
  },
  sessoes_caixa: { nuvem: ['fechamento_forcado', 'fechamento_forcado_motivo'], erp: [] },
  fechamentos_caixa: { nuvem: ['diferenca'], erp: [] },
  fechamentos_caixa_formas: { nuvem: ['diferenca'], erp: [] },
  movimentos_vasilhame: {
    /** O cancelamento da devolução avulsa não tem evento na 1C. */
    nuvem: ['cancelado', 'cancelado_em', 'cancelado_por_id', 'motivo_cancelamento'],
    erp: [],
  },
  // Tabelas da Fase 3 que sobem por evento (F3-B3; SYNC 9.16, 9.17, 9.19; migrações 0029 e 0030). `vales` e
  // `movimentos_vale` têm contrato desde o F3-B41 (`vale.*`), `trocas` e `itens_troca` desde o F3-B43
  // (`troca.registrada`), `orcamentos` e `itens_orcamento` desde o F3-B60 (`orcamento.criado_no_caixa`), e o
  // `contratos-eventos.spec.ts` as confere.
  trocas: {
    /** `codigo` pela sequência da nuvem; `origem` = 'pdv' (o padrão) no que vem do caixa; o cancelamento não tem evento do caixa (SYNC 9.16). */
    nuvem: ['codigo', 'origem', 'cancelada_em', 'motivo_cancelamento'],
    erp: [],
  },
  itens_troca: { nuvem: [], erp: [] },
  vales: {
    /** As de cancelamento vêm no `vale.cancelado` (SYNC 9.17), como as do `caixa.movimento_cancelado`. */
    nuvem: ['cancelado_em', 'cancelado_por_id', 'motivo_cancelamento'],
    erp: [],
  },
  /** O evento que aplicou o movimento é gravado pela nuvem. */
  movimentos_vale: { nuvem: ['evento_id'], erp: [] },
  orcamentos: {
    /**
     * `codigo` volta no resultado do push (SYNC 9.19); `valido_ate` é gerada; a conversão vem no `orcamento.convertido`
     * e a reserva é das rotas online (F3-B60).
     */
    nuvem: ['codigo', 'valido_ate', 'venda_id', 'convertido_em', 'reservado_terminal_id', 'reservado_ate'],
    /** A resposta do cliente ("Marcar resposta" ou o link público, ERP 15.1) só existe no ERP. */
    erp: ['respondido', 'respondido_em', 'resposta_observacao'],
  },
  itens_orcamento: { nuvem: [], erp: [] },
  // O crediário no caixa (F4-B21; SYNC 9.25; migração 0038): contrato do `crediario.*` (o handler do recebido no F4-B25).
  recebimentos_crediario: {
    /**
     * `saldo_local_antes` vai na raiz do payload (só payload na SYNC 9.25) e a nuvem o grava na linha; a sessão do
     * cancelamento vem no `crediario.recebimento_cancelado`; o `excedente` (o valor acima do que as parcelas deviam, que
     * vira crédito do cliente, F4-Q10) é a nuvem que calcula.
     */
    nuvem: ['saldo_local_antes', 'sessao_caixa_cancelamento_id', 'excedente'],
    erp: [],
  },
  /** A conta a receber da credenciadora ou do PSP, gravada pela nuvem (F4-B25), como a do `pagamentos_venda`. */
  pagamentos_recebimento_crediario: { nuvem: ['conta_financeira_id'], erp: [] },
} as const;
