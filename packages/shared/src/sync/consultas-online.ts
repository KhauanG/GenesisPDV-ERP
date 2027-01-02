/**
 * Consultas e reservas online do caixa (Fase 3, F3-B45; SYNC 1.4, 14.4, 20.3, 20.4, 21.1; MD 3.13.2; PDV 16.11, 23.1;
 * README da API › decisão 271): os contratos das rotas `/sync/consultas/vales/*` e `/sync/consultas/vendas/*`, as
 * mesmas fixtures no Vitest e no xUnit do PDV (`packages/shared/testes/sync/`), e desde o F3-B60 (decisão 289) os de
 * `/sync/consultas/orcamentos/*` (a fixture e o cliente do PDV chegam no F3-B63) e desde o F4-B23 (decisão 333) os de
 * `/sync/consultas/pessoas/:id/credito*` (as fixtures e o cliente do PDV chegam com o crediário no caixa, F4-B26,
 * porque o `ContratosTests` do PDV exige um record para cada fixture da pasta). Ficam num arquivo próprio porque usam
 * o código do vale e do cupom de troca (`vales.ts`, que já importa de `contratos.ts`).
 *
 * São chamadas **fora do T13**: nenhum tipo de evento nem versão nova em `versoes_schema`. A API antiga responde 404
 * sem `detalhes` (a rota não existe) e o caixa segue pelo caminho offline; os 404 de verdade das rotas novas trazem
 * `detalhes` (o vale, a venda, o orçamento ou a reserva procurada). As que gravam (`reservar`, `em-uso` e o `DELETE` da
 * reserva do vale; o `reservar` e o `DELETE` do orçamento) passam pela idempotência do F3-B6 (`X-Requisicao-Id`).
 */
import { z } from 'zod';
import { validarCnpj, validarCpf } from '../validadores.js';
import { conferirCodigoVale, conferirCupomTroca } from '../vales.js';
import { NUMERO_VENDA_MAXIMO } from './contratos.js';

const uuid = z.uuid();
const instante = z.iso.datetime({ offset: true });
const inteiro = z.number().int();
const data = z.iso.date();
/** Dinheiro positivo do pedido (`numeric(15,2)` em texto, SYNC 2.3), maior que zero. */
const dinheiroPositivo = z
  .string()
  .regex(/^\d{1,13}\.\d{2}$/, 'Valor em texto com 2 casas')
  .refine((v) => Number(v) > 0, 'Valor maior que zero');
/** Dinheiro da resposta, com sinal (o saldo do vale pode ficar negativo, D89). */
const dinheiro = z.string().regex(/^-?\d{1,13}\.\d{2}$/);
/** Dinheiro da resposta sem sinal (o disponível e o reservado nunca ficam negativos). */
const dinheiroSemSinal = z.string().regex(/^\d{1,13}\.\d{2}$/);
const quantidade = z.string().regex(/^-?\d{1,12}\.\d{3}$/);
const minusculo = (v: unknown) => (typeof v === 'string' ? v.trim().toLowerCase() : v);

// ---------------------------------------------------------------------------------------------------------------
// Parâmetros e limites
// ---------------------------------------------------------------------------------------------------------------

/** Reserva sem `em-uso` vence em 10 min (SYNC 14.4; MD 3.13.2): a reserva órfã do caixa que caiu antes de gravar. */
export const RESERVA_VALE_TTL_MINUTOS = 10;
/**
 * Dias da reserva `em-uso` com `pdv.dias_max_offline` nula (D35): o caixa que gravou o pagamento e caiu offline não
 * perde o saldo reservado até o `venda.finalizada` chegar.
 */
export const DIAS_RESERVA_EM_USO_PADRAO = 7;
/**
 * Conferência de 4 dígitos no uso online (D96, D214): são só 10.000 combinações. Erros (os dígitos errados) por vale e
 * por terminal dentro da janela; acima, `429 LIMITE_TAXA` com `Retry-After` antes de calcular o resumo.
 */
export const VALE_CONFERENCIA_ERROS_POR_VALE = 5;
export const VALE_CONFERENCIA_ERROS_POR_TERMINAL = 10;
export const VALE_CONFERENCIA_JANELA_MINUTOS = 15;
/** Busca de vendas por CPF/CNPJ do cliente (F3-B45, limites de privacidade): no máximo 20 vendas. */
export const MAXIMO_VENDAS_BUSCA_CLIENTE = 20;

/**
 * Documento mascarado na resposta e na auditoria (LGPD; o mesmo formato do caixa, `AbaVendasViewModel.MascararDocumento`):
 * CPF `***.456.789-**` e CNPJ `**.345.678/0001-**` — o meio, que ajuda a conferir sem expor o número.
 */
export function mascararDocumento(documento: string | null | undefined): string | null {
  if (!documento) return null;
  if (documento.length === 11) return `***.${documento.slice(3, 6)}.${documento.slice(6, 9)}-**`;
  if (documento.length === 14) {
    return `**.${documento.slice(2, 5)}.${documento.slice(5, 8)}/${documento.slice(8, 12)}-**`;
  }
  return '***';
}

/** O código do vale no caminho (`GET /sync/consultas/vales/:codigo`): normalizado e com o dígito verificador certo. */
export const codigoValeParamSchema = z.string().transform((v, ctx) => {
  const c = conferirCodigoVale(v);
  if (!c.valido) {
    ctx.addIssue({ code: 'custom', message: 'Código de vale inválido' });
    return z.NEVER;
  }
  return c.codigo;
});

/** O id de um parâmetro do caminho (vale, venda, pagamento): uuid em minúsculas. */
export const idParamSchema = z.preprocess(minusculo, uuid);

// ---------------------------------------------------------------------------------------------------------------
// Vale (SYNC 14.4)
// ---------------------------------------------------------------------------------------------------------------

/**
 * Resposta `200` do `GET /sync/consultas/vales/:codigo`: o vale na nuvem (de qualquer loja da empresa), o saldo, o
 * reservado pelas reservas ativas e não vencidas de todos os pagamentos e o disponível (`saldo − reservado`, nunca
 * abaixo de zero). **Nunca** o `conferencia_hash` (D214): o caixa só sabe que a conferência é exigida
 * (`exige_conferencia`: `pdv.vale_exige_conferencia` ligada na loja do terminal e o vale com o resumo), e quem confere
 * os 4 dígitos é a reserva. A nuvem não vence o vale (F3-Q17): a `validade` vai para o caixa decidir.
 */
export const respostaConsultaValeSchema = z.strictObject({
  agora_servidor: instante,
  id: uuid,
  codigo: z.string().regex(/^VC[0-9]{12}$/),
  tipo: z.enum(['vale_troca', 'vale_compra']),
  status: z.enum(['ativo', 'utilizado', 'expirado', 'cancelado']),
  saldo: dinheiro,
  reservado: dinheiroSemSinal,
  disponivel: dinheiroSemSinal,
  validade: data,
  /** `vales.versao`: o caixa compara com a do espelho (o saldo da nuvem já reflete os movimentos dele?). */
  versao: inteiro.min(0),
  exige_conferencia: z.boolean(),
});
export type RespostaConsultaVale = z.infer<typeof respostaConsultaValeSchema>;

/**
 * `POST /sync/consultas/vales/:id/reservar`: o pagamento que o caixa vai lançar (os ids gerados no PDV antes da
 * reserva) e os 4 dígitos digitados (`conferencia`), que a nuvem confere quando o vale os exige. Com a mesma venda e o
 * mesmo pagamento, a reserva do próprio terminal é refeita com o valor novo (o saldo conta só os **outros** pagamentos).
 */
export const reservarValeSchema = z.object({
  venda_id: z.preprocess(minusculo, uuid),
  pagamento_venda_id: z.preprocess(minusculo, uuid),
  valor: dinheiroPositivo,
  conferencia: z
    .string()
    .regex(/^[0-9]{4}$/, 'Código de conferência: 4 dígitos')
    .nullable()
    .optional(),
});
export type ReservarVale = z.infer<typeof reservarValeSchema>;

/**
 * Resposta das três rotas que gravam a reserva (`reservar` 201, `em-uso` e o `DELETE` 200): a reserva como ficou e o
 * vale depois dela (`saldo`, e o `disponivel` já sem a reserva desta venda). É a resposta gravada em
 * `requisicoes_terminal`: a repetição com o mesmo `X-Requisicao-Id` devolve a mesma, byte a byte (SYNC 20.4).
 */
export const respostaReservaValeSchema = z.strictObject({
  reserva_id: uuid,
  vale_id: uuid,
  venda_id: uuid,
  pagamento_venda_id: uuid,
  valor: dinheiroSemSinal,
  status: z.enum(['ativa', 'consumida', 'liberada', 'expirada']),
  expira_em: instante,
  em_uso_desde: instante.nullable(),
  saldo: dinheiro,
  disponivel: dinheiroSemSinal,
});
export type RespostaReservaVale = z.infer<typeof respostaReservaValeSchema>;

// ---------------------------------------------------------------------------------------------------------------
// Crédito do cliente (SYNC 14.1; MD 3.9.9; Fase 4, F4-B23; F4-Q12 = D305; README da API › decisão 333)
// ---------------------------------------------------------------------------------------------------------------

/**
 * A reserva de crédito sem `em-uso` vence em 10 min, como a do vale (F4-Q12 = D305): o limite que o caixa travado no
 * meio da venda segurava volta sozinho. Com o `em-uso`, vale `pdv.dias_max_offline` (`DIAS_RESERVA_EM_USO_PADRAO`).
 */
export const RESERVA_CREDITO_TTL_MINUTOS = 10;

/**
 * Por que o crédito está bloqueado (`409 CREDITO_BLOQUEADO`, `detalhes.motivo`, e o `motivo_bloqueio` da consulta):
 * `inativa` (a pessoa inativa ou excluída na nuvem, SYNC 14.1 item 1), `manual` (`pessoas.bloqueada_credito`, item 2),
 * `atraso` (o atraso estimado hoje maior que `financeiro.dias_bloqueio_atraso`, item 5) e, só na reserva com a forma
 * de crédito de funcionário, `nao_funcionario` (a pessoa sem a categoria, item 1). O primeiro que vale: na consulta (e
 * no `em-uso`) só há `inativa`, `manual` e `atraso`, nessa ordem; na reserva, a forma é conferida antes da trava da
 * pessoa e o atraso depois dela, então a ordem é `inativa`, `manual`, `nao_funcionario`, `atraso`.
 * Só o `atraso` tem a liberação do caixa `pdv.pagamento.exceder_limite_credito` (SYNC 14.1 "falha em 3–5", PDV 16.8
 * item 4), como o limite; `inativa`, `manual` e `nao_funcionario` são recusas sem ela: o caixa pede outra forma.
 */
export const MOTIVOS_CREDITO_BLOQUEADO = ['inativa', 'manual', 'atraso', 'nao_funcionario'] as const;
export type MotivoCreditoBloqueado = (typeof MOTIVOS_CREDITO_BLOQUEADO)[number];

/**
 * Query do `GET /sync/consultas/pessoas/:id/credito`: com o `pagamento_venda_id`, o `reservado` não conta a reserva
 * deste pagamento (o caixa que vai refazer a própria reserva com outro valor vê o disponível para ela).
 */
export const creditoPessoaQuerySchema = z.object({
  pagamento_venda_id: z.preprocess(minusculo, uuid).optional(),
});
export type CreditoPessoaQuery = z.infer<typeof creditoPessoaQuerySchema>;

/**
 * Resposta `200` do `GET /sync/consultas/pessoas/:id/credito` (SYNC 14.1): o crédito da pessoa na nuvem, que já conta
 * as vendas a prazo que outros caixas enviaram. O `pessoa_id` é o da **pessoa canônica** (o id que virou alias responde
 * por ela). O `limite` é o efetivo (`pessoas.limite_compras ?? financeiro.limite_credito_padrao`; `limite_proprio`
 * diz qual); o `saldo_aberto`, o `saldo_vencido`, o `maior_atraso_dias`, o `calculado_em` e a `versao` são os da linha
 * de `saldos_credito_pessoas` (sem linha: zeros e nulos); o `reservado` é a soma das reservas `ativa` e não vencidas de
 * **outros** pagamentos; o `disponivel`, `limite − saldo_aberto − reservado`, nunca abaixo de zero. O `atraso` e o
 * bloqueio são **derivados** (plano da Fase 4 › Padrões, sem coluna nova): o atraso estimado hoje (`atrasoCredito`,
 * no fuso da empresa) e o bloqueio pelo primeiro motivo de `MOTIVOS_CREDITO_BLOQUEADO`.
 */
export const respostaConsultaCreditoSchema = z.strictObject({
  agora_servidor: instante,
  pessoa_id: uuid,
  limite: dinheiroSemSinal,
  limite_proprio: z.boolean(),
  saldo_aberto: dinheiro,
  reservado: dinheiroSemSinal,
  disponivel: dinheiroSemSinal,
  saldo_vencido: dinheiro,
  maior_atraso_dias: inteiro.min(0),
  atraso: inteiro.min(0),
  dias_bloqueio_atraso: inteiro.min(0),
  bloqueada: z.boolean(),
  motivo_bloqueio: z.enum(MOTIVOS_CREDITO_BLOQUEADO).nullable(),
  calculado_em: instante.nullable(),
  /** `saldos_credito_pessoas.versao`: o caixa compara com a do espelho (o saldo da nuvem já chegou a ele?). */
  versao: inteiro.min(0).nullable(),
});
export type RespostaConsultaCredito = z.infer<typeof respostaConsultaCreditoSchema>;

/**
 * `POST /sync/consultas/pessoas/:id/credito/reservar` (SYNC 14.1; MD 3.9.9): o pagamento a prazo que o caixa vai
 * lançar, com os ids gerados no PDV antes da reserva. A `forma_pagamento_id` é opcional: com ela, a nuvem confere que é
 * uma forma de crédito (a prazo, crédito de funcionário ou boleto) e, no crédito de funcionário, a categoria da pessoa.
 * Com a mesma venda e o mesmo pagamento, a reserva do próprio terminal é refeita com o valor novo.
 */
export const reservarCreditoSchema = z.object({
  venda_id: z.preprocess(minusculo, uuid),
  pagamento_venda_id: z.preprocess(minusculo, uuid),
  valor: dinheiroPositivo,
  forma_pagamento_id: z.preprocess(minusculo, uuid).nullable().optional(),
});
export type ReservarCredito = z.infer<typeof reservarCreditoSchema>;

/**
 * Resposta das três rotas que gravam a reserva de crédito (`reservar` 201, `em-uso` e o `DELETE` 200): a reserva como
 * ficou e o crédito da pessoa depois dela (o `reservado` de **todas** as reservas vivas, esta inclusive, e o
 * `disponivel` que sobra). É a resposta gravada em `requisicoes_terminal` (SYNC 20.4).
 */
export const respostaReservaCreditoSchema = z.strictObject({
  reserva_id: uuid,
  pessoa_id: uuid,
  venda_id: uuid,
  pagamento_venda_id: uuid,
  valor: dinheiroSemSinal,
  status: z.enum(['ativa', 'consumida', 'liberada', 'expirada']),
  expira_em: instante,
  em_uso_desde: instante.nullable(),
  limite: dinheiroSemSinal,
  saldo_aberto: dinheiro,
  reservado: dinheiroSemSinal,
  disponivel: dinheiroSemSinal,
});
export type RespostaReservaCredito = z.infer<typeof respostaReservaCreditoSchema>;

// ---------------------------------------------------------------------------------------------------------------
// Venda (D143 item 6, D222, D223, F3-Q23)
// ---------------------------------------------------------------------------------------------------------------

const statusVendaNuvem = z.enum(['pedido_pendente', 'finalizada', 'cancelada']);
const devolucaoVenda = z.enum(['nenhuma', 'parcial', 'total']);

/**
 * Resposta `200` do `GET /sync/consultas/vendas/:id/estado` (D143 item 6, D222): o estado da venda **do próprio caixa**
 * antes de cancelar ou trocar — o status, a devolução e o devolvido de cada item. Nenhum dado de cliente.
 */
export const respostaEstadoVendaSchema = z.strictObject({
  agora_servidor: instante,
  venda_id: uuid,
  status: statusVendaNuvem,
  devolucao: devolucaoVenda,
  cancelada_em: instante.nullable(),
  itens: z.array(
    z.strictObject({
      item_venda_id: uuid,
      sequencia: inteiro.min(1),
      quantidade,
      quantidade_devolvida: quantidade,
      cancelado: z.boolean(),
    }),
  ),
});
export type RespostaEstadoVenda = z.infer<typeof respostaEstadoVendaSchema>;

/** O documento do cliente na busca: CPF (11 dígitos válidos) ou CNPJ (14, alfanumérico), sem pontuação. */
const documentoCliente = z
  .string()
  .transform((v) => v.replace(/[\s.\-/]/g, '').toUpperCase())
  .refine(
    (v) => (v.length === 11 ? validarCpf(v) : v.length === 14 && validarCnpj(v)),
    'CPF ou CNPJ inválido',
  );

/**
 * Query do `GET /sync/consultas/vendas/busca` (F3-Q23, D223): **um** dos três modos — `codigo_ct` (o cupom de troca,
 * que já traz a loja, o caixa e o número), `loja` + `caixa` + `numero` (o número só é único por loja e caixa: o
 * `numero` sem os dois é recusado) ou `cpf` (o CPF ou CNPJ da nota, ou o do cliente cadastrado). `operador_id` é o
 * operador que o caixa informa, só para a auditoria da consulta por cliente (registro, sem autoridade).
 */
export const buscaVendasQuerySchema = z
  .object({
    codigo_ct: z
      .string()
      .transform((v, ctx) => {
        const c = conferirCupomTroca(v);
        if (!c.valido) {
          ctx.addIssue({ code: 'custom', message: 'Cupom de troca inválido' });
          return z.NEVER;
        }
        return c;
      })
      .optional(),
    loja: z.coerce.number().int().min(1).max(99).optional(),
    caixa: z.coerce.number().int().min(0).max(99).optional(),
    numero: z.coerce.number().int().min(1).max(NUMERO_VENDA_MAXIMO).optional(),
    cpf: documentoCliente.optional(),
    operador_id: z.preprocess(minusculo, uuid).optional(),
  })
  .superRefine((q, ctx) => {
    const porNumero = q.loja !== undefined || q.caixa !== undefined || q.numero !== undefined;
    const modos = [q.codigo_ct !== undefined, porNumero, q.cpf !== undefined].filter(Boolean).length;
    if (modos !== 1) {
      ctx.addIssue({
        code: 'custom',
        message: 'Informe um modo: codigo_ct, loja + caixa + numero, ou cpf',
        path: ['codigo_ct'],
      });
    } else if (porNumero && (q.loja === undefined || q.caixa === undefined || q.numero === undefined)) {
      ctx.addIssue({
        code: 'custom',
        message: 'O número da venda exige a loja e o caixa',
        path: ['numero'],
      });
    }
  });
export type BuscaVendasQuery = z.infer<typeof buscaVendasQuerySchema>;

/**
 * Um item da venda para a troca (PDV 23.2): o vendido, o já devolvido e o líquido pago (o valor da devolução é o
 * líquido unitário × a quantidade). Sem custo.
 */
export const itemVendaTrocaSchema = z.strictObject({
  id: uuid,
  sequencia: inteiro.min(1),
  produto_id: uuid,
  variacao_id: uuid.nullable(),
  descricao: z.string().max(120),
  unidade: z.string().max(6),
  quantidade,
  quantidade_devolvida: quantidade,
  valor_liquido: dinheiro,
  lote_id: uuid.nullable(),
  lote: z.string().max(30).nullable(),
  kit_grupo_id: uuid.nullable(),
  kit_produto_id: uuid.nullable(),
  /** O casco cobrado (D219: não entra na troca; o caixa o mostra fora da seleção). */
  vasilhame_item_origem_id: uuid.nullable(),
  cancelado: z.boolean(),
});
export type ItemVendaTroca = z.infer<typeof itemVendaTrocaSchema>;

/** Uma venda achada na busca: só os campos da troca; o documento da nota mascarado e o cliente só pelo id. */
export const vendaTrocaSchema = z.strictObject({
  id: uuid,
  loja_id: uuid,
  loja_codigo: inteiro.min(1).max(99),
  numero_caixa: inteiro.min(0).max(99),
  numero: inteiro.min(1),
  numero_exibicao: z.string().max(20),
  status: statusVendaNuvem,
  devolucao: devolucaoVenda,
  finalizada_em: instante.nullable(),
  dia_operacional: data.nullable(),
  total: dinheiro,
  cliente_id: uuid.nullable(),
  cpf_cnpj_nota: z.string().max(20).nullable(),
  itens: z.array(itemVendaTrocaSchema),
  /**
   * A venda é uma baixa interna (F3-B52): todos os pagamentos aprovados (ou estornados, na cancelada) com a forma
   * `consumo_interno` no pagamento e no cadastro. O caixa recusa a troca dela; o PDV de antes do F3-B52 ignora o campo.
   */
  baixa_interna: z.boolean(),
});
export type VendaTroca = z.infer<typeof vendaTrocaSchema>;

/**
 * Resposta `200` do `GET /sync/consultas/vendas/busca`: as vendas da empresa (F3-Q23), da mais nova para a mais antiga;
 * pelo cupom ou pelo número, no máximo uma. `truncado`: a busca por cliente achou mais que `MAXIMO_VENDAS_BUSCA_CLIENTE`
 * (o caixa pede o cupom ou o número).
 */
export const respostaBuscaVendasSchema = z.strictObject({
  agora_servidor: instante,
  vendas: z.array(vendaTrocaSchema),
  truncado: z.boolean(),
});
export type RespostaBuscaVendas = z.infer<typeof respostaBuscaVendasSchema>;

// ---------------------------------------------------------------------------------------------------------------
// Orçamento (SYNC 1.4, 9.20, 16.2, 20.4; PDV 24.1; D255; F3-B60)
// ---------------------------------------------------------------------------------------------------------------

/**
 * A reserva online do orçamento vale 2 h (PDV 24.1; D255): o caixa que importou o orçamento o segura para nenhum outro
 * caixa online o converter e o ERP não o editar, cancelar, excluir ou converter. Não há tarefa que a vença: a reserva
 * vale enquanto `reservado_ate > now()`. O mesmo terminal renova (outra reserva, outro `X-Requisicao-Id`).
 */
export const RESERVA_ORCAMENTO_TTL_HORAS = 2;

/** O maior código de orçamento (`orcamentos.codigo` é `integer`). */
const CODIGO_ORCAMENTO_MAXIMO = 2_147_483_647;

/**
 * O código do orçamento no caminho (`GET /sync/consultas/orcamentos/:codigo`): os dígitos, com ou sem o prefixo `ORC`
 * do cupom e os zeros à esquerda (`ORC00321`, `orc321` e `321` são o 321).
 */
export const codigoOrcamentoParamSchema = z.string().transform((v, ctx) => {
  const m = /^(?:ORC)?0*([0-9]{1,10})$/i.exec(v.trim());
  const codigo = m ? Number(m[1]) : NaN;
  if (!Number.isInteger(codigo) || codigo < 1 || codigo > CODIGO_ORCAMENTO_MAXIMO) {
    ctx.addIssue({ code: 'custom', message: 'Código de orçamento inválido' });
    return z.NEVER;
  }
  return codigo;
});

/** `ck_orcamentos_status` (0030): "vencido" não é status, é o `aberto` com `valido_ate` antes de hoje na loja. */
export const STATUS_ORCAMENTO = ['aberto', 'convertido', 'cancelado'] as const;

/**
 * Resposta das três rotas do orçamento (a consulta `200`, a reserva `201` e a liberação `200`): o orçamento como a nuvem
 * o tem agora, da loja do terminal. O caixa importa pelos itens do espelho (fluxo `operacao`) e compara a `versao` com
 * a dele; daqui só vem o que decide se pode importar: o status, `ativo`, `excluido`, a validade (`vencido` no fuso da
 * loja; vencido importa recalculando, PDV 24.1), a conversão e a reserva vigente (`reserva`, nula sem reserva ou com a
 * vencida; `propria` = deste terminal, senão o caixa que segura e até quando). É também a resposta gravada em
 * `requisicoes_terminal`: a repetição com o mesmo `X-Requisicao-Id` devolve a mesma (SYNC 20.4).
 */
export const respostaOrcamentoOnlineSchema = z.strictObject({
  agora_servidor: instante,
  id: uuid,
  codigo: inteiro.min(1),
  status: z.enum(STATUS_ORCAMENTO),
  ativo: z.boolean(),
  excluido: z.boolean(),
  data,
  dias_validade: inteiro.min(0),
  valido_ate: data,
  vencido: z.boolean(),
  venda_id: uuid.nullable(),
  convertido_em: instante.nullable(),
  reserva: z
    .strictObject({
      propria: z.boolean(),
      numero_caixa: inteiro.min(0),
      reservado_ate: instante,
    })
    .nullable(),
  /** `orcamentos.versao`: o caixa compara com a do espelho (os itens que ele tem são os de agora?). */
  versao: inteiro.min(0),
});
export type RespostaOrcamentoOnline = z.infer<typeof respostaOrcamentoOnlineSchema>;

/**
 * Por que a reserva foi recusada (`409 ORCAMENTO_INDISPONIVEL`, `detalhes.motivo`): outro caixa com a reserva vigente
 * (`detalhes.numero_caixa` e `reservado_ate`), ou o orçamento já convertido, cancelado, inativo ou excluído. O vencido
 * reserva (importa recalculando, PDV 24.1).
 */
export const MOTIVOS_ORCAMENTO_INDISPONIVEL = [
  'reservado',
  'convertido',
  'cancelado',
  'inativo',
  'excluido',
] as const;
export type MotivoOrcamentoIndisponivel = (typeof MOTIVOS_ORCAMENTO_INDISPONIVEL)[number];
