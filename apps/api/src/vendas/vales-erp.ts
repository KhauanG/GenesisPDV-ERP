/**
 * Vales, trocas e alertas de Vendas no ERP (ERP 15.4.3, 15.4.4; Fase 3, F3-B50; D88, D214, D224, D230, D231; README
 * da API › decisão 274). As consultas e as gravações que o `ValesController` e o `VendasController` usam:
 *
 * - a **situação derivada** do vale (`situacaoValeSql`, a mesma conta de `situacaoVale` do shared): o vencido com saldo
 *   continua com o saldo (D88 = F3-Q17), a nuvem não vence nada sozinha;
 * - o **vale emitido no cancelamento** da venda pelo ERP (`emitirValeDoCancelamento`, D230): o código do caixa 00
 *   (`proximoCodigoNuvem`, a numeração `vale` do caixa do sistema), `origem_tipo = 'venda'`, a validade e o cliente
 *   pelas chaves da loja, o movimento `emissao` e, com `pdv.vale_exige_conferencia`, os 4 dígitos, que só voltam na
 *   resposta (nunca vão a log nem à auditoria; o banco guarda só o resumo);
 * - os **alertas** de vale e de troca com o "Ciente" (`cienteAlertaVendas`, `vendas.cancelar`, auditoria `conferir`);
 * - as **trocas** da venda (o bloco "Trocas" do detalhe) e os **cascos em comodato** da pessoa.
 *
 * Nenhuma consulta daqui lê o `conferencia_hash` além do `is not null` (D214).
 */
import {
  ALERTA_FINANCEIRO_PENDENTE,
  ALERTA_LIMITE_CREDITO_EXCEDIDO,
  ALERTA_RECEBIMENTO_CREDIARIO_CANCELADO_CONFERIR,
  ALERTAS_CIENTE_VENDAS,
  ALERTAS_RECEBIMENTO_CREDIARIO,
  ALERTAS_DA_VENDA,
  chaveLimiteCreditoExcedido,
  ALERTAS_TROCA,
  ALERTAS_VALE,
  CAIXA_ERP,
  dec,
  decTexto,
  gerarCodigoConferenciaVale,
  resumirCodigoConferenciaVale,
  type AlertaVendasErp,
  type CienteAlerta,
  type ComodatoPessoa,
  type TrocaDetalhe,
  type ValeEmitidoErp,
} from '@genesis/shared';
import { sql, type SQL } from 'drizzle-orm';
import { uuidv7 } from 'uuidv7';
import type { SessaoErp } from '../auth/auth.service.js';
import type { AuditoriaService, OrigemAcao } from '../auditoria/auditoria.service.js';
import { lojaPermitida } from '../autorizacao/lojas.js';
import { ErroApi } from '../comum/erros.js';
import { lerConfiguracoes } from '../configuracoes/valores.js';
import { movimentosVale, vales } from '../database/empresa/schema/index.js';
import { ErroRegraEvento } from '../sync/erros.js';
import { versoesSchemaAceitas } from '../sync/eventos.js';
import type { CatalogoHandlers } from '../sync/handlers/comum.js';
import { proximoCodigoNuvem, recalcularSaldoVale } from '../sync/handlers/vales.js';
import type { DbEmpresa } from '../tenancy/tenancy.js';
import { iso, lojaVisivel, texto } from './consultas.js';

export const LOCALIZACAO_VALES = 'Vendas › Vales';
export const CHAVE_VALE_VALIDADE_DIAS = 'pdv.vale_compra_validade_dias';
export const CHAVE_VALE_EXIGE_CLIENTE_ACIMA = 'pdv.vale_exige_cliente_acima';
export const CHAVE_VALE_EXIGE_CONFERENCIA_ERP = 'pdv.vale_exige_conferencia';
export const CHAVE_VALE_FRASE_BLOQUEIO = 'vendas.vale_frase_bloqueio';
export const CHAVE_VALE_RODAPE = 'vendas.vale_rodape';

const reais = (v: string) => `R$ ${v.replace('.', ',')}`;

/**
 * A forma "vale" da devolução do cancelamento pelo ERP só vale com a v3 do `venda.finalizada` anunciada no
 * `versoesSchemaAceitas()` (D230; a release R4, F3-B53): antes disso nenhum caixa paga com vale (a v3 é a que baixa o
 * vale), e o vale do ERP ficaria parado. Lido na hora, como o anúncio (o teste do portão tira a v3 do catálogo). Vale
 * para todas as lojas, sem olhar a versão dos caixas: a loja sem caixa na 0.15.0 não gasta o vale, e o roteiro da R4 e
 * a lista do que ligar mandam não usá-lo nela (D285, padrão até a confirmação do dono; a (B) seria filtrar aqui).
 */
export function valeNoErpDisponivel(catalogo?: CatalogoHandlers): boolean {
  return (versoesSchemaAceitas(catalogo)['venda.finalizada'] ?? []).includes(3);
}

/**
 * A situação derivada do vale em SQL (alias `v` = `vales`, `l` = a loja de emissão; `SITUACOES_VALE` do shared), a
 * única conta dela (o ERP mostra a que vem daqui; a integração cobre cada caso, `vales-erp.test.ts`): cancelado vence
 * tudo, até o cancelado que um caixa sem internet deixou negativo; saldo negativo; zerado = utilizado; com saldo,
 * vencido quando a validade é anterior ao dia de hoje no fuso da loja (D88: o saldo continua registrado).
 */
export const situacaoValeSql = sql`(case when v.status = 'cancelado' then 'cancelado'
  when v.saldo < 0 then 'saldo_negativo'
  when v.saldo = 0 then 'utilizado'
  when v.validade < (now() at time zone l.fuso_horario)::date then 'vencido'
  else 'ativo' end)`;

/**
 * As lojas permitidas que enxergam o detalhe do vale (alias `v`; README › decisão 274): a de emissão, a de um alerta
 * do vale (o `VALE_INVALIDO_UTILIZADO` fica na loja do caixa que usou o vale, que vale em qualquer loja, e o link do
 * Dashboard leva a este detalhe) ou a de um caixa que o movimentou. `undefined` para quem vê todas as lojas. A
 * listagem continua pela loja de emissão, e cancelar e liberar reserva também (`lojaEmissaoPermitida`).
 */
export function valeVisivelSql(sessao: SessaoErp): SQL | undefined {
  const deEmissao = lojaVisivel(sessao, sql`v.loja_emissao_id`);
  if (!deEmissao) return undefined;
  const lista = sql`${`{${(sessao.lojas ?? []).join(',')}}`}::uuid[]`;
  return sql`(${deEmissao}
    or exists (select 1 from alertas av
                where av.entidade = 'vales' and av.registro_id = v.id and av.excluido_em is null
                  and av.loja_id = any(${lista}))
    or exists (select 1 from movimentos_vale mvv join terminais tvv on tvv.id = mvv.terminal_id
                where mvv.vale_id = v.id and tvv.loja_id = any(${lista})))`;
}

/**
 * A loja de emissão do vale do alerta (alias `a` = `alertas`), ou nula no alerta que não é de vale: o Dashboard mostra
 * o alerta de vale também a quem tem a loja de emissão (o `VALE_INVALIDO_UTILIZADO` fica na loja de quem usou).
 */
export const lojaEmissaoDoAlertaSql = sql`(select ve.loja_emissao_id from vales ve
  where a.entidade = 'vales' and ve.id = a.registro_id)`;

// ---------------------------------------------------------------------------------------------------------------
// O vale emitido no cancelamento (D230)

/** As chaves do vale do cancelamento lidas na loja da venda (a prévia mostra; a gravação lê de novo). */
export interface ParametrosValeLoja {
  validadeDias: number;
  exigeClienteAcima: string;
  exigeConferencia: boolean;
}

export async function parametrosValeLoja(db: DbEmpresa, lojaId: string): Promise<ParametrosValeLoja> {
  const c = await lerConfiguracoes(
    db,
    [CHAVE_VALE_VALIDADE_DIAS, CHAVE_VALE_EXIGE_CLIENTE_ACIMA, CHAVE_VALE_EXIGE_CONFERENCIA_ERP],
    lojaId,
  );
  const limite = c.get(CHAVE_VALE_EXIGE_CLIENTE_ACIMA);
  return {
    validadeDias: Number(c.get(CHAVE_VALE_VALIDADE_DIAS) ?? 90),
    exigeClienteAcima: decTexto(dec(limite === null || limite === undefined ? '0' : String(limite)), 2),
    exigeConferencia: c.get(CHAVE_VALE_EXIGE_CONFERENCIA_ERP) !== false,
  };
}

/** O cliente é obrigatório no vale (a mesma regra do caixa): limite acima de zero e o valor passa dele. */
export function valeExigeCliente(valor: string, exigeClienteAcima: string): boolean {
  return dec(exigeClienteAcima).gt(0) && dec(valor).gt(exigeClienteAcima);
}

/** O cliente da venda (o vale do cancelamento é dele), ou `null` na venda sem cliente cadastrado. */
export async function clienteDaVenda(
  db: DbEmpresa,
  vendaId: string,
): Promise<{ id: string; nome: string } | null> {
  const { rows } = await db.execute<{ id: string | null; nome: string | null }>(sql`
    select p.id, p.nome from vendas v join pessoas p on p.id = v.cliente_id where v.id = ${vendaId}`);
  const r = rows[0];
  return r?.id ? { id: r.id, nome: r.nome ?? '' } : null;
}

/**
 * Emite o vale-compra da devolução do cancelamento pelo ERP, na transação do cancelamento (a 7300001 já presa,
 * `travaVersao`: o vale desce aos caixas no fluxo `pessoas`). O valor é o `valorADevolver` (o total menos a parte paga
 * com vale, que volta ao próprio vale pelo `estorno_utilizacao`). Os 4 dígitos voltam só no retorno; a auditoria leva
 * o código, o valor e se tem conferência.
 */
export function emitirValeDoCancelamento(
  tx: DbEmpresa,
  deps: { auditoria: AuditoriaService; origem: OrigemAcao },
  sessao: SessaoErp,
  venda: { id: string; numeroExibicao: string; lojaId: string },
  valor: string,
  clienteValeId: string | null,
): Promise<ValeEmitidoErp> {
  return emitirValeNoErp(
    tx,
    deps,
    sessao,
    {
      lojaId: venda.lojaId,
      vendaId: venda.id,
      tipo: 'vale_compra',
      origemTipo: 'venda',
      origemId: venda.id,
      trocaId: null,
      descricao: `pela devolução do cancelamento da venda ${venda.numeroExibicao}`,
    },
    valor,
    clienteValeId,
  );
}

/** O que o vale emitido pelo ERP é: o tipo, a origem (`origem_tipo`/`origem_id`) e o texto da auditoria. */
export interface PedidoValeErp {
  lojaId: string;
  /** A venda de origem: o vale é do cliente dela; sem cliente, do `clienteValeId`. */
  vendaId: string;
  tipo: 'vale_troca' | 'vale_compra';
  origemTipo: 'venda' | 'troca';
  origemId: string;
  /** A troca da devolução no ERP (F3-B59): vai no `movimentos_vale.troca_id` da emissão. */
  trocaId: string | null;
  /** O fim da descrição da auditoria ("pela devolução do cancelamento da venda L01-C02-000010"). */
  descricao: string;
}

/**
 * Emite um vale pelo ERP (o caixa 00, `CAIXA_ERP`; D230): o vale-compra da devolução do cancelamento (F3-B50) e o
 * vale-troca da devolução no ERP (F3-B59), na transação de quem chama (a 7300001 já presa). A validade por
 * `pdv.vale_compra_validade_dias`, o cliente da venda ou o escolhido (obrigatório acima de
 * `pdv.vale_exige_cliente_acima`), a conferência conforme `pdv.vale_exige_conferencia` e o movimento `emissao`. Os 4
 * dígitos voltam só no retorno; a auditoria leva o código, o valor e se tem conferência.
 */
export async function emitirValeNoErp(
  tx: DbEmpresa,
  deps: { auditoria: AuditoriaService; origem: OrigemAcao },
  sessao: SessaoErp,
  pedido: PedidoValeErp,
  valor: string,
  clienteValeId: string | null,
): Promise<ValeEmitidoErp> {
  const venda = { id: pedido.vendaId, lojaId: pedido.lojaId };
  if (!dec(valor).gt(0)) throw new Error('Vale do ERP sem valor');
  const params = await parametrosValeLoja(tx, venda.lojaId);
  const { rows: lojas } = await tx.execute<{ codigo: number; nome: string; validade: string }>(sql`
    select l.codigo, l.nome,
           ((now() at time zone l.fuso_horario)::date + ${params.validadeDias}::int)::text as validade
      from lojas l where l.id = ${venda.lojaId}`);
  const loja = lojas[0];
  if (!loja) throw new Error('Loja da venda não encontrada');
  // O vale é do cliente da venda; sem ele, do escolhido no modal (só cliente ativo e não anonimizado).
  let pessoa = await clienteDaVenda(tx, venda.id);
  if (!pessoa && clienteValeId) {
    const { rows } = await tx.execute<{ id: string; nome: string }>(sql`
      select id, nome from pessoas
       where id = ${clienteValeId} and excluido_em is null and ativa and anonimizada_em is null`);
    if (!rows[0])
      throw new ErroApi('VALIDACAO', 'O cliente escolhido para o vale não existe ou está inativo.', {
        campos: { clienteValeId: ['Escolha um cliente ativo'] },
      });
    pessoa = rows[0];
  }
  if (!pessoa && valeExigeCliente(valor, params.exigeClienteAcima))
    throw new ErroApi(
      'VALIDACAO',
      `O vale acima de ${reais(params.exigeClienteAcima)} precisa de cliente: escolha o cliente do vale.`,
      { campos: { clienteValeId: ['Escolha o cliente do vale'] } },
    );
  let codigo: string;
  try {
    codigo = await proximoCodigoNuvem(tx, venda.lojaId, loja.codigo);
  } catch (e) {
    if (e instanceof ErroRegraEvento)
      throw new ErroApi('REGRA_NEGOCIO', `Não foi possível numerar o vale: ${e.message}`, {
        detalhes: { codigo: e.codigo, ...e.detalhes },
      });
    throw e;
  }
  // Os dígitos nunca saem desta função além do retorno: nem log, nem auditoria, nem outra consulta (D96, D214).
  const conferencia = params.exigeConferencia ? gerarCodigoConferenciaVale() : null;
  const conferenciaHash = conferencia ? await resumirCodigoConferenciaVale(codigo, conferencia) : null;
  const emitidoEm = new Date();
  const valeId = uuidv7();
  await tx.insert(vales).values({
    id: valeId,
    codigo,
    tipo: pedido.tipo,
    pessoaId: pessoa?.id ?? null,
    lojaEmissaoId: venda.lojaId,
    terminalEmissaoId: null,
    valorOriginal: valor,
    saldo: '0',
    validade: loja.validade,
    status: 'ativo',
    origemTipo: pedido.origemTipo,
    origemId: pedido.origemId,
    conferenciaHash,
    emitidoEm,
    emitidoPorId: sessao.usuarioId,
  });
  await tx.insert(movimentosVale).values({
    valeId,
    tipo: 'emissao',
    valor,
    trocaId: pedido.trocaId,
    usuarioId: sessao.usuarioId,
    ocorridoEm: emitidoEm,
  });
  await recalcularSaldoVale({ tx }, valeId);
  // Os textos impressos no vale da loja (os mesmos do vale do caixa, `LayoutVale`); vazio = nenhum.
  const textos = await lerConfiguracoes(tx, [CHAVE_VALE_FRASE_BLOQUEIO, CHAVE_VALE_RODAPE], venda.lojaId);
  const textoImpresso = (chave: string) => {
    const t = textos.get(chave);
    return typeof t === 'string' && t.trim() ? t.trim() : null;
  };
  await deps.auditoria.registrar(tx, deps.origem, {
    acao: 'criar',
    entidade: 'vales',
    registroId: valeId,
    localizacao: LOCALIZACAO_VALES,
    lojaId: venda.lojaId,
    descricao:
      `${pedido.tipo === 'vale_troca' ? 'Vale-troca' : 'Vale-compra'} ${codigo} de ${reais(valor)} emitido no ERP ` +
      `${pedido.descricao}${pessoa ? ` para ${pessoa.nome}` : ''}`,
    depois: {
      codigo,
      tipo: pedido.tipo,
      valor_original: valor,
      validade: loja.validade,
      pessoa_id: pessoa?.id ?? null,
      origem_tipo: pedido.origemTipo,
      origem_id: pedido.origemId,
      numero_caixa: CAIXA_ERP,
      com_conferencia: conferencia !== null,
    },
  });
  return {
    id: valeId,
    codigo,
    valor,
    validade: loja.validade,
    conferencia,
    lojaNome: loja.nome,
    pessoaNome: pessoa?.nome ?? null,
    emitidoEm: emitidoEm.toISOString(),
    fraseBloqueio: textoImpresso(CHAVE_VALE_FRASE_BLOQUEIO),
    rodape: textoImpresso(CHAVE_VALE_RODAPE),
    tipo: pedido.tipo,
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Alertas (D231)

/** As colunas do alerta para a tela (alias `a` = `alertas`, `la` = a loja do alerta, `ur` = quem resolveu). */
const COLUNAS_ALERTA = sql`a.id, a.tipo, a.severidade, a.titulo, a.mensagem, la.nome as loja_nome, a.criado_em,
  a.resolvido_em, ur.nome as resolvido_por_nome, a.resolucao, a.dados, a.registro_id, a.loja_id`;
const JUNCOES_ALERTA = sql`left join lojas la on la.id = a.loja_id left join usuarios ur on ur.id = a.resolvido_por_id`;

/**
 * A pessoa e as vendas do `LIMITE_CREDITO_EXCEDIDO` (F4-B24), dos `dados` do alerta, para os links da tela. O alerta é
 * da pessoa em todas as lojas: com `lojas` (as da sessão restrita), só as vendas dessas lojas (a de outra loja não
 * aparece nem com o número, como na listagem de Vendas).
 */
function ligacoesDoAlerta(
  r: Record<string, unknown>,
  lojas: readonly string[] | null,
): Pick<AlertaVendasErp, 'pessoa' | 'vendas' | 'recebimento'> {
  const recebimento = ligacoesDoRecebimento(r);
  if (recebimento) return recebimento;
  if (r.tipo !== ALERTA_LIMITE_CREDITO_EXCEDIDO) return {};
  const dados = (r.dados ?? {}) as {
    pessoa_id?: string;
    pessoa_nome?: string;
    vendas?: { venda_id?: string; numero_exibicao?: string; loja_id?: string }[];
  };
  return {
    pessoa: dados.pessoa_id ? { id: dados.pessoa_id, nome: dados.pessoa_nome ?? null } : null,
    vendas: (dados.vendas ?? []).flatMap((v) =>
      v.venda_id && (lojas === null || (v.loja_id !== undefined && lojas.includes(v.loja_id)))
        ? [{ id: v.venda_id, numeroExibicao: v.numero_exibicao ?? null }]
        : [],
    ),
  };
}

const TIPOS_RECEBIMENTO: readonly string[] = ALERTAS_RECEBIMENTO_CREDIARIO;

/**
 * A pessoa e o recebimento de crediário no caixa dos alertas dele (F4-B25: o a maior, o divergente e o
 * `FINANCEIRO_PENDENTE` do recebimento; F4-B25b: o `_CANCELADO_CONFERIR`), dos `dados`, para os links da tela (a pessoa e
 * a sessão de caixa: a do recebimento; no `_CANCELADO_CONFERIR`, a do cancelamento, de onde o dinheiro saiu e que o
 * motivo `sessao_fechada` cita). O alerta é da loja da sessão: a restrição de loja é a de sempre (`lojaVisivel`). `null`
 * = não é alerta de recebimento.
 */
function ligacoesDoRecebimento(
  r: Record<string, unknown>,
): Pick<AlertaVendasErp, 'pessoa' | 'recebimento'> | null {
  const dados = (r.dados ?? {}) as {
    recebimento_id?: string;
    sessao_caixa_id?: string;
    sessao_caixa_cancelamento_id?: string | null;
    pessoa_id?: string;
    pessoa_nome?: string | null;
    excedente?: string;
  };
  const doRecebimento =
    TIPOS_RECEBIMENTO.includes(r.tipo as string) ||
    (r.tipo === ALERTA_FINANCEIRO_PENDENTE && typeof dados.recebimento_id === 'string');
  if (!doRecebimento || !dados.recebimento_id) return null;
  return {
    pessoa: dados.pessoa_id ? { id: dados.pessoa_id, nome: dados.pessoa_nome ?? null } : null,
    recebimento: {
      id: dados.recebimento_id,
      sessaoCaixaId:
        (r.tipo === ALERTA_RECEBIMENTO_CREDIARIO_CANCELADO_CONFERIR
          ? dados.sessao_caixa_cancelamento_id
          : null) ??
        dados.sessao_caixa_id ??
        null,
      excedente: dados.excedente ?? null,
    },
  };
}

/** O alerta para a tela, sem restrição de loja (o Master, as telas dos alertas da própria loja). */
export function alertaDaLinha(r: Record<string, unknown>): AlertaVendasErp {
  return alertaDaLinhaNasLojas(null)(r);
}

/**
 * O alerta para a tela da sessão com as `lojas` dela (`sessao.lojas`; `null` = todas): o `LIMITE_CREDITO_EXCEDIDO`, que
 * é da pessoa, leva só as vendas das lojas da sessão e o nome da loja do alerta só quando ela é uma delas (F4-B24).
 */
export const alertaDaLinhaNasLojas =
  (lojas: readonly string[] | null) =>
  (r: Record<string, unknown>): AlertaVendasErp => {
    const foraDasLojas =
      lojas !== null &&
      r.tipo === ALERTA_LIMITE_CREDITO_EXCEDIDO &&
      !(typeof r.loja_id === 'string' && lojas.includes(r.loja_id));
    return {
      id: r.id as string,
      tipo: r.tipo as string,
      severidade: r.severidade as string,
      titulo: r.titulo as string,
      mensagem: texto(r.mensagem),
      lojaNome: foraDasLojas ? null : texto(r.loja_nome),
      criadoEm: iso(r.criado_em)!,
      resolvidoEm: iso(r.resolvido_em),
      resolvidoPorNome: texto(r.resolvido_por_nome),
      resolucao: texto(r.resolucao),
      ...ligacoesDoAlerta(r, lojas),
    };
  };

/**
 * O `LIMITE_CREDITO_EXCEDIDO` aberto da pessoa (F4-B24), pela chave (o índice único dos abertos), para o bloco Crédito
 * do cadastro: o saldo acima do limite e as vendas que passaram dele (só as das `lojas` da sessão). Nulo quando não há.
 */
export async function alertaLimiteCreditoAberto(
  db: DbEmpresa,
  pessoaId: string,
  lojas: readonly string[] | null,
): Promise<AlertaVendasErp | null> {
  const { rows } = await db.execute<Record<string, unknown>>(sql`
    select ${COLUNAS_ALERTA} from alertas a ${JUNCOES_ALERTA}
     where a.chave_deduplicacao = ${chaveLimiteCreditoExcedido(pessoaId)}
       and a.resolvido_em is null and a.excluido_em is null`);
  return rows[0] ? alertaDaLinhaNasLojas(lojas)(rows[0]) : null;
}

/**
 * Os alertas abertos dos recebimentos de crediário no caixa da pessoa (F4-B25: o a maior, o divergente e o
 * `FINANCEIRO_PENDENTE` do recebimento; F4-B25b: o `_CANCELADO_CONFERIR`), das `lojas` da sessão (`null` = todas), para o bloco Crédito do cadastro; os
 * mais graves primeiro.
 */
export async function alertasRecebimentoAbertos(
  db: DbEmpresa,
  pessoaId: string,
  lojas: readonly string[] | null,
): Promise<AlertaVendasErp[]> {
  const { rows } = await db.execute<Record<string, unknown>>(sql`
    select ${COLUNAS_ALERTA} from alertas a ${JUNCOES_ALERTA}
     where a.entidade = 'recebimentos_crediario' and a.dados ->> 'pessoa_id' = ${pessoaId.toLowerCase()}
       and (${tiposAlertaSql(ALERTAS_RECEBIMENTO_CREDIARIO)} or a.tipo = ${ALERTA_FINANCEIRO_PENDENTE})
       and a.resolvido_em is null and a.excluido_em is null
       ${lojas === null ? sql`` : sql`and a.loja_id = any(${`{${lojas.join(',')}}`}::uuid[])`}
     order by case a.severidade when 'critico' then 0 when 'aviso' then 1 else 2 end, a.criado_em desc
     limit 20`);
  return rows.map(alertaDaLinhaNasLojas(lojas));
}

/** Os alertas de Vendas com a condição dada: os abertos primeiro, depois os 20 últimos fechados. */
export async function lerAlertasVendas(db: DbEmpresa, onde: SQL): Promise<Record<string, unknown>[]> {
  const { rows } = await db.execute<Record<string, unknown>>(sql`
    (select ${COLUNAS_ALERTA} from alertas a ${JUNCOES_ALERTA}
      where a.excluido_em is null and a.resolvido_em is null and (${onde})
      order by a.criado_em desc limit 100)
    union all
    (select ${COLUNAS_ALERTA} from alertas a ${JUNCOES_ALERTA}
      where a.excluido_em is null and a.resolvido_em is not null and (${onde})
      order by a.resolvido_em desc limit 20)`);
  return rows;
}

const lista = (valores: readonly string[]) =>
  sql.join(
    valores.map((v) => sql`${v}`),
    sql`, `,
  );
export const tiposAlertaSql = (tipos: readonly string[]) => sql`a.tipo in (${lista(tipos)})`;

/** Os alertas de um vale: os gravados nele e o `VALE_DESCONHECIDO` que aponta para ele (`dados.vale_id`). */
export const alertasDoValeSql = (valeId: string) =>
  sql`(a.entidade = 'vales' and a.registro_id = ${valeId} and ${tiposAlertaSql(ALERTAS_VALE)})
      or (a.tipo = 'VALE_DESCONHECIDO' and a.dados ->> 'vale_id' = ${valeId})`;

/**
 * Os alertas do detalhe da venda: os do "Ciente" (o da venda trocada cancelada, os de troca no acerto e o vale
 * desconhecido), o financeiro pendente (F4-B15b, sem "Ciente") e, com `limiteCredito` (a sessão com
 * `contas_receber.ver`, o portão do bloco Crédito do cadastro, D306), o `LIMITE_CREDITO_EXCEDIDO` da pessoa que cita esta
 * venda em `dados.vendas` (F4-B24; o alerta é da pessoa, um por vez, e traz o saldo em aberto dela em todas as lojas).
 */
export const alertasDaVendaSql = (vendaId: string, opcoes: { limiteCredito: boolean }) => {
  const daVenda = sql`(a.entidade = 'vendas' and a.registro_id = ${vendaId} and ${tiposAlertaSql(ALERTAS_DA_VENDA)})`;
  if (!opcoes.limiteCredito) return daVenda;
  return sql`${daVenda}
      or (a.tipo = ${ALERTA_LIMITE_CREDITO_EXCEDIDO} and a.entidade = 'pessoas'
          and a.dados -> 'vendas' @> ${JSON.stringify([{ venda_id: vendaId.toLowerCase() }])}::jsonb)`;
};

/**
 * O "Ciente" de um alerta de vale, de troca ou da venda trocada cancelada (D231; `vendas.cancelar`): trava o alerta,
 * confere o tipo e a loja (a do alerta, ou a de emissão do vale dele), grava quem e o que conferiu e audita `conferir`
 * na entidade do alerta. O já resolvido não muda nada (o "Ciente" repetido é inofensivo).
 */
export async function cienteAlertaVendas(
  tx: DbEmpresa,
  deps: { auditoria: AuditoriaService; origem: OrigemAcao },
  sessao: SessaoErp,
  alertaId: string,
  entrada: CienteAlerta,
  localizacao: string,
): Promise<{ entidade: string | null; registroId: string | null }> {
  const { rows } = await tx.execute<{
    id: string;
    tipo: string;
    titulo: string;
    loja_id: string | null;
    entidade: string | null;
    registro_id: string | null;
    resolvido_em: string | null;
    loja_vale: string | null;
  }>(sql`
    select a.id, a.tipo, a.titulo, a.loja_id, a.entidade, a.registro_id, a.resolvido_em,
           (select v.loja_emissao_id from vales v
             where a.entidade = 'vales' and v.id = a.registro_id) as loja_vale
      from alertas a
     where a.id = ${alertaId} and a.excluido_em is null
     for update of a`);
  const a = rows[0];
  if (!a || !ALERTAS_CIENTE_VENDAS.includes(a.tipo)) throw ErroApi.naoEncontrado('Alerta não encontrado.');
  const permitida =
    sessao.lojas === null ||
    (a.loja_id !== null && lojaPermitida(sessao, a.loja_id)) ||
    (a.loja_vale !== null && lojaPermitida(sessao, a.loja_vale));
  if (!permitida) throw ErroApi.semPermissao('O alerta é de uma loja fora das suas lojas permitidas.');
  if (a.resolvido_em) return { entidade: a.entidade, registroId: a.registro_id };
  await tx.execute(sql`
    update alertas set resolvido_em = now(), resolvido_por_id = ${sessao.usuarioId}, resolucao = ${entrada.resolucao},
           atualizado_em = now()
     where id = ${a.id}`);
  await deps.auditoria.registrar(
    tx,
    { ...deps.origem, lojaId: a.loja_id ?? a.loja_vale },
    {
      acao: 'conferir',
      entidade: a.entidade ?? 'alertas',
      registroId: a.registro_id ?? a.id,
      localizacao: `${localizacao} › Ciente`,
      lojaId: a.loja_id ?? a.loja_vale,
      descricao: `Alerta "${a.titulo}" marcado como ciente: ${entrada.resolucao}`,
      antes: { alerta_id: a.id, tipo: a.tipo, resolvido: false },
      depois: { alerta_id: a.id, tipo: a.tipo, resolvido: true, resolucao: entrada.resolucao },
    },
  );
  return { entidade: a.entidade, registroId: a.registro_id };
}

// ---------------------------------------------------------------------------------------------------------------
// Trocas da venda

/**
 * As trocas em que a venda é a origem ou a venda nova (a troca imediata), ou a troca pelo id (`porId`), com os itens,
 * o vale e os alertas de cada uma. `visivel` = a condição das lojas permitidas sobre `t.loja_id`.
 */
export async function lerTrocas(
  db: DbEmpresa,
  filtro: { vendaId: string } | { trocaId: string },
  visivel: SQL | undefined,
): Promise<TrocaDetalhe[]> {
  const onde =
    'vendaId' in filtro
      ? sql`(t.venda_origem_id = ${filtro.vendaId} or t.venda_nova_id = ${filtro.vendaId})`
      : sql`t.id = ${filtro.trocaId}`;
  const { rows } = await db.execute<Record<string, unknown>>(sql`
    select t.id, t.codigo, t.origem, t.status, t.loja_id, l.nome as loja_nome, t.numero_caixa, t.ocorrida_em,
           t.venda_origem_id, vo.numero_exibicao as venda_origem_numero, t.sem_venda_origem,
           t.venda_nova_id, vn.numero_exibicao as venda_nova_numero, t.cliente_id, p.nome as cliente_nome,
           uo.nome as operador_nome, ua.nome as autorizado_por_nome, t.motivo, t.resolucao,
           t.valor_total::text as valor_total, t.vale_id, va.codigo as vale_codigo, t.cancelada_em,
           t.motivo_cancelamento, ab.abatido
      from trocas t join lojas l on l.id = t.loja_id
      -- Decisão 287: o que a devolução do ERP abateu do a prazo (a auditoria da gravação; a coluna não existe).
      left join lateral (
        select au.depois ->> 'valor_a_prazo_abatido' as abatido from auditoria au
         where t.origem = 'erp' and au.entidade = 'trocas' and au.registro_id = t.id and au.acao = 'criar'
         order by au.ocorrido_em, au.id
         limit 1) ab on true
      left join vendas vo on vo.id = t.venda_origem_id
      left join vendas vn on vn.id = t.venda_nova_id
      left join pessoas p on p.id = t.cliente_id
      left join usuarios uo on uo.id = t.operador_id
      left join usuarios ua on ua.id = t.autorizado_por_id
      left join vales va on va.id = t.vale_id
     where t.excluido_em is null and ${onde} ${visivel ? sql`and ${visivel}` : sql``}
     order by t.ocorrida_em, t.id`);
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id as string);
  const idsSql = sql`${`{${ids.join(',')}}`}::uuid[]`;
  const [{ rows: itens }, alertas] = await Promise.all([
    db.execute<Record<string, unknown>>(sql`
      select it.id, it.troca_id, it.sequencia, it.produto_id, pr.codigo as produto_codigo, pr.nome as produto_nome,
             it.quantidade::text as quantidade, it.valor_unitario::text as valor_unitario,
             it.valor_total::text as valor_total, it.destino, it.motivo
        from itens_troca it left join produtos pr on pr.id = it.produto_id
       where it.troca_id = any(${idsSql}) and it.excluido_em is null
       order by it.troca_id, it.sequencia`),
    lerAlertasVendas(
      db,
      sql`a.entidade = 'trocas' and a.registro_id = any(${idsSql}) and ${tiposAlertaSql(ALERTAS_TROCA)}`,
    ),
  ]);
  return rows.map((t) => ({
    id: t.id as string,
    codigo: t.codigo === null || t.codigo === undefined ? null : Number(t.codigo),
    origem: t.origem as string,
    status: t.status as string,
    lojaId: t.loja_id as string,
    lojaNome: t.loja_nome as string,
    numeroCaixa: Number(t.numero_caixa),
    ocorridaEm: iso(t.ocorrida_em)!,
    vendaOrigemId: texto(t.venda_origem_id),
    vendaOrigemNumero: texto(t.venda_origem_numero),
    semVendaOrigem: t.sem_venda_origem === true,
    vendaNovaId: texto(t.venda_nova_id),
    vendaNovaNumero: texto(t.venda_nova_numero),
    clienteId: texto(t.cliente_id),
    clienteNome: texto(t.cliente_nome),
    operadorNome: texto(t.operador_nome),
    autorizadoPorNome: texto(t.autorizado_por_nome),
    motivo: t.motivo as string,
    resolucao: t.resolucao as string,
    valorTotal: t.valor_total as string,
    valorAPrazoAbatido: texto(t.abatido),
    valeId: texto(t.vale_id),
    valeCodigo: texto(t.vale_codigo),
    canceladaEm: iso(t.cancelada_em),
    motivoCancelamento: texto(t.motivo_cancelamento),
    itens: itens
      .filter((i) => i.troca_id === t.id)
      .map((i) => ({
        id: i.id as string,
        sequencia: Number(i.sequencia),
        produtoId: i.produto_id as string,
        produtoCodigo:
          i.produto_codigo === null || i.produto_codigo === undefined ? null : Number(i.produto_codigo),
        produtoNome: (i.produto_nome as string | null) ?? '',
        quantidade: i.quantidade as string,
        valorUnitario: i.valor_unitario as string,
        valorTotal: i.valor_total as string,
        destino: i.destino as string,
        motivo: texto(i.motivo),
      })),
    alertas: alertas.filter((a) => a.registro_id === t.id).map(alertaDaLinha),
  }));
}

// ---------------------------------------------------------------------------------------------------------------
// Comodato da pessoa (F3-B39)

export async function comodatoDaPessoa(
  db: DbEmpresa,
  pessoaId: string,
  visivel: SQL | undefined,
): Promise<ComodatoPessoa> {
  const [{ rows: saldos }, { rows: movimentos }] = await Promise.all([
    db.execute<Record<string, unknown>>(sql`
      select s.produto_vasilhame_id as produto_id, pr.codigo as produto_codigo, pr.nome as produto_nome,
             s.quantidade::text as quantidade
        from saldos_vasilhame_pessoas s join produtos pr on pr.id = s.produto_vasilhame_id
       where s.pessoa_id = ${pessoaId} and s.quantidade <> 0
       order by pr.nome`),
    db.execute<Record<string, unknown>>(sql`
      select m.id, m.ocorrido_em, m.tipo, pr.nome as produto_nome, m.quantidade::text as quantidade,
             l.nome as loja_nome, m.documento_tipo,
             case when m.documento_tipo = 'venda' then m.documento_id end as venda_id,
             vd.numero_exibicao as venda_numero, c.numero as numero_caixa, u.nome as operador_nome
        from movimentos_comodato m
        join produtos pr on pr.id = m.produto_vasilhame_id
        join lojas l on l.id = m.loja_id
        left join vendas vd on m.documento_tipo = 'venda' and vd.id = m.documento_id
        left join terminais t on t.id = m.terminal_id
        left join caixas c on c.id = t.caixa_id
        left join usuarios u on u.id = m.operador_id
       where m.pessoa_id = ${pessoaId} ${visivel ? sql`and ${visivel}` : sql``}
       order by m.ocorrido_em desc, m.id desc
       limit 200`),
  ]);
  return {
    saldos: saldos.map((s) => ({
      produtoId: s.produto_id as string,
      produtoCodigo:
        s.produto_codigo === null || s.produto_codigo === undefined ? null : Number(s.produto_codigo),
      produtoNome: s.produto_nome as string,
      quantidade: s.quantidade as string,
    })),
    movimentos: movimentos.map((m) => ({
      id: m.id as string,
      ocorridoEm: iso(m.ocorrido_em)!,
      tipo: m.tipo as string,
      produtoNome: m.produto_nome as string,
      quantidade: m.quantidade as string,
      lojaNome: m.loja_nome as string,
      documentoTipo: m.documento_tipo as string,
      vendaId: texto(m.venda_id),
      vendaNumero: texto(m.venda_numero),
      numeroCaixa: m.numero_caixa === null || m.numero_caixa === undefined ? null : Number(m.numero_caixa),
      operadorNome: texto(m.operador_nome),
    })),
  };
}
