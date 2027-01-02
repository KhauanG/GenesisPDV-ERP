/**
 * Devolução feita no ERP (ERP 15.4.3, "Devolução feita no ERP"; MD 3.13.1; Fase 3, F3-B59; D230, D244, D245,
 * F3-Q45; README da API › decisão 286): o cliente devolve itens de uma venda finalizada (do ERP, do caixa de sessão
 * fechada ou de integração) e o ERP grava uma **troca** com `origem = 'erp'` (`trocas` + `itens_troca`), sem terminal
 * nem sessão, no caixa 0 da loja (`numero_caixa = 0`), com o usuário como operador. Numa transação com a 7300001 primeiro
 * (`travaVersao`) e a linha da venda travada (`for update`), a mesma ordem do push: a devolução, a troca do caixa
 * (F3-B43) e os cancelamentos da mesma venda entram em fila.
 *
 * - **bloqueios e avisos** (D245): os do cancelamento, pela função comum (`bloqueioDaVendaNoErp` e
 *   `avisosDaVendaNoErp` de `cancelamento-erp.ts`, com os textos da devolução e sem o `com_troca`): já cancelada, não
 *   finalizada, com documento fiscal, cancelamento do caixa parado na fila ou pendente, **sessão ainda aberta** ("faça
 *   a troca no caixa", D112); mais a baixa interna (não tem troca, F3-B52) e a venda sem nada a devolver. Os três
 *   avisos do caixa de origem (offline, eventos pendentes, abaixo da `VERSAO_PDV_LE_STATUS_VENDA`) pedem o "Estou
 *   ciente": um caixa que não sabe da devolução ainda pode trocar de novo o que voltou;
 * - **itens**: quantidade ≤ vendido − já devolvido; o cancelado e o casco cobrado (D219) não se devolvem; o combo volta
 *   inteiro, na mesma proporção, com `pdv.troca_kit_parcial` desligada; o valor pela **regra do restante**
 *   (`valorDevolvidoDoItem` do shared, a conta do caixa);
 * - **estoque** (`DEVOLUCAO_ERP`, `documento_tipo = 'troca'`, `documento_id` = a troca e `documento_item_id` = o item
 *   da troca, o que os relatórios leem no `CUSTO_DEVOLVIDO`): a regra da troca do caixa (README › decisão 269;
 *   `entradasDoItem`): cada saída da venda volta no lote e ao `custo_unitario` dela, na parte que `partesDevolvidas`
 *   (F3-B10) dá a mais com o devolvido acumulado, no estoque da loja da venda (`lojas.estoque_id`); destino `avaria` no
 *   tipo Avaria. Sem saída própria (o Produzido pela ficha, o serviço, o produto sem controle de estoque) só o valor
 *   volta. A compensação do "Definir" como na troca;
 * - **a parte a crédito** da venda (README da API › decisões 287 e 325; a regra do cancelamento, F3-B57): o valor
 *   devolvido abate primeiro o a crédito ainda não abatido (`aPrazoAindaNaoAbatido`: o `valorAPrazo` da venda, a
 *   prazo, crédito do funcionário ou boleto em qualquer canal, menos o que as devoluções do ERP ainda registradas já
 *   abateram, pela auditoria da gravação delas) e só o resto volta ao cliente (`divisaoDaDevolucao` do shared). O que
 *   abate não se devolve nem vira vale (o cliente não pagou no ato). Com `financeiro.integracao_ligada` (F4-B17), abate
 *   as parcelas em aberto da venda, a última primeiro (`abaterAPrazoDaVenda`: a coberta inteira cancelada, o resto como
 *   desconto, com o crédito recalculado; o que mudou fica em `financeiro.abatimentos` da auditoria, e o que não coube,
 *   em `financeiro.a_prazo_nao_abatido`); desligada, fica em `pendente_fase_4.a_prazo_abatido`. Com nada a devolver,
 *   não há vale nem forma: só a mercadoria entra, e a troca grava `dinheiro` com o valor a devolver zero (a coluna não
 *   aceita nulo). A venda sem forma de crédito devolve tudo, como antes;
 * - **resolução** `vale_troca` (o vale do caixa 00 pela emissão do ERP do F3-B50, `emitirValeNoErp`: `origem_tipo =
 *   'troca'`, `movimentos_vale.troca_id`, só com a v3 do `venda.finalizada` anunciada, D230) ou `dinheiro` (com a
 *   integração ligada, F4-B17, a saída da conta escolhida no modal, por padrão a de destino da sangria da loja, senão a
 *   "Caixa – loja", em "Devoluções de vendas", com `origem_id` = a devolução; desligada, só registrado, F3-Q45:
 *   `pendente_fase_4`), do valor que volta. Os 4 dígitos do vale voltam uma única vez, na resposta; nunca na auditoria
 *   nem no log;
 * - **idempotência**: o `id` da devolução vem da tela; a repetição do mesmo pedido devolve a troca gravada (sem outro
 *   vale e sem os dígitos), e outro pedido com o mesmo id é 409;
 * - **venda de origem**: `itens_venda.quantidade_devolvida`, `vendas.devolucao` (`atualizarDevolucaoDaVenda`) e, na
 *   venda do caixa, a projeção `vendas_status_pdv` (`registrarStatusPdv` com a origem `'nuvem'`, por último).
 *
 * O **cancelamento da devolução** (`cancelarDevolucaoPeloErp`) estorna as entradas (`ESTORNO_DEVOLUCAO_ERP`, cada uma
 * com `estorno_de_id`), devolve a quantidade e a situação da venda e cancela o vale (e desfaz o abatimento do a prazo:
 * a devolução cancelada sai da conta da próxima; F4-B17: a saída do dinheiro estornada e as parcelas abatidas de volta,
 * `desfazerFinanceiroDaDevolucao`); 409 com o vale já usado (uma utilização não estornada, mesmo com o vale cancelado
 * depois em Vendas › Vales, ou o saldo abaixo do emitido), com reserva ativa de um caixa ou com parcela abatida que
 * mudou depois (`a_prazo_alterado`). Quem cancelou fica na auditoria (a `trocas` não tem a coluna).
 */
import {
  aPrazoAindaNaoAbatido,
  dec,
  decTexto,
  devolvivelDoItem,
  divisaoDaDevolucao,
  gruposDeKitIncompletos,
  ROTULOS_RESOLUCAO_DEVOLUCAO_ERP,
  valorDevolvidoDoItem,
  valorUnitarioDevolvido,
  type AvisoCancelamentoVenda,
  type BloqueioDevolucaoVenda,
  type CancelarDevolucao,
  type DevolucaoGravada,
  type DevolverVenda,
  type ItemDevolvivelVenda,
  type PreviaDevolucaoVenda,
  type ResolucaoDevolucaoErp,
  type ValeEmitidoErp,
} from '@genesis/shared';
import { eq, sql } from 'drizzle-orm';
import { uuidv7 } from 'uuidv7';
import type { SessaoErp } from '../auth/auth.service.js';
import type { AuditoriaService, OrigemAcao } from '../auditoria/auditoria.service.js';
import { lojaPermitida } from '../autorizacao/lojas.js';
import { ErroApi } from '../comum/erros.js';
import { lerDiaNaLoja } from '../comum/fuso.js';
import { lerConfiguracoes } from '../configuracoes/valores.js';
import { itensTroca, movimentosVale, trocas, vales } from '../database/empresa/schema/index.js';
import { compensarDefinir } from '../estoques/compensacao.js';
import { lancarDocumento, lerCadastrosEstoque, type NovoMovimento } from '../estoques/movimentos.js';
import { cortar } from '../financeiro/comum.js';
import {
  abaterAPrazoDaVenda,
  aplicarSaidaDeDevolucao,
  chaveFinanceiroPendenteDevolucao,
  desfazerAbatimentoAPrazo,
  estornarSaidaDeDevolucao,
  type AbatimentoParcela,
} from '../financeiro/integracao/aplicar-estornos.js';
import { fecharPendente } from '../financeiro/integracao/aplicar-caixa.js';
import { conferirContaDaDevolucao, contasDaDevolucao } from '../financeiro/integracao/conta-devolucao.js';
import {
  anularLotesForaDoEstoque,
  entradasDoItem,
  juntarEntradas,
  movimentosDevolvidosDosItens,
} from '../sync/handlers/trocas.js';
import { atualizarDevolucaoDaVenda } from '../sync/handlers/trocas-acerto.js';
import { recalcularSaldoVale, travarVales } from '../sync/handlers/vales.js';
import { registrarStatusPdv } from '../sync/status-pdv.js';
import type { DbEmpresa } from '../tenancy/tenancy.js';
import {
  avisosDaVendaNoErp,
  bloqueioDaVendaNoErp,
  cancelamentoNaFila,
  CONFIRMAR_AVISOS_CANCELAMENTO,
  erroDoBloqueio,
  lerVendaParaCancelar,
  terminaisDaVenda,
  type SituacaoCancelamentoNaFila,
  type TerminalDaVenda,
  type VendaParaCancelar,
} from './cancelamento-erp.js';
import {
  clienteDaVenda,
  emitirValeNoErp,
  LOCALIZACAO_VALES,
  parametrosValeLoja,
  valeExigeCliente,
  valeNoErpDisponivel,
} from './vales-erp.js';

export const LOCALIZACAO_DEVOLUCAO = 'Vendas › Venda › Devolução';
export const CHAVE_TROCA_KIT_PARCIAL = 'pdv.troca_kit_parcial';

const reais = (v: string) => `R$ ${v.replace('.', ',')}`;
const qtd = (v: string) => Number(v).toLocaleString('pt-BR', { maximumFractionDigits: 3 });

/** Um item da venda como a devolução o lê (MD 3.11.3). */
export interface ItemDaVendaDevolucao {
  id: string;
  sequencia: number;
  produtoId: string;
  variacaoId: string | null;
  produtoCodigo: number | null;
  descricao: string;
  unidade: string;
  quantidade: string;
  quantidadeDevolvida: string;
  valorLiquido: string;
  loteId: string | null;
  cancelado: boolean;
  /** O casco cobrado (`vasilhame_item_origem_id`): não se devolve (D219). */
  casco: boolean;
  kitGrupoId: string | null;
  kitDescricao: string | null;
}

/** Os itens da venda (com o devolvido atual), em ordem de sequência. Com a venda travada, o devolvido é o vigente. */
async function lerItensDaVenda(db: DbEmpresa, vendaId: string): Promise<ItemDaVendaDevolucao[]> {
  const { rows } = await db.execute<Record<string, unknown>>(sql`
    select iv.id, iv.sequencia, iv.produto_id, iv.variacao_id, p.codigo as produto_codigo, iv.descricao, iv.unidade,
           iv.quantidade::text as quantidade, iv.quantidade_devolvida::text as quantidade_devolvida,
           iv.valor_liquido::text as valor_liquido, iv.lote_id, iv.cancelado,
           iv.vasilhame_item_origem_id is not null as casco, iv.kit_grupo_id, iv.kit_descricao
      from itens_venda iv left join produtos p on p.id = iv.produto_id
     where iv.venda_id = ${vendaId} and iv.excluido_em is null
     order by iv.sequencia, iv.id`);
  return rows.map((r) => ({
    id: r.id as string,
    sequencia: Number(r.sequencia),
    produtoId: r.produto_id as string,
    variacaoId: (r.variacao_id as string | null) ?? null,
    produtoCodigo:
      r.produto_codigo === null || r.produto_codigo === undefined ? null : Number(r.produto_codigo),
    descricao: r.descricao as string,
    unidade: r.unidade as string,
    quantidade: r.quantidade as string,
    quantidadeDevolvida: r.quantidade_devolvida as string,
    valorLiquido: r.valor_liquido as string,
    loteId: (r.lote_id as string | null) ?? null,
    cancelado: r.cancelado === true,
    casco: r.casco === true,
    kitGrupoId: (r.kit_grupo_id as string | null) ?? null,
    kitDescricao: (r.kit_descricao as string | null) ?? null,
  }));
}

/** A linha que a devolução oferece: o item cancelado e o casco cobrado ficam de fora (D219). */
const oferecido = (i: ItemDaVendaDevolucao) => !i.cancelado && !i.casco;

/** O que ainda pode voltar do item (0 no não oferecido): a conta do shared (`devolvivelDoItem`, a do caixa). */
const devolvivel = (i: ItemDaVendaDevolucao): string => (oferecido(i) ? devolvivelDoItem(i) : '0.000');

/**
 * O bloqueio da devolução, com a mensagem para a tela; `null` = pode devolver. Os comuns com o cancelamento (D245) e
 * os da devolução: a baixa interna e nada a devolver. Função pura (`devolucao-erp.spec.ts`).
 */
export function bloqueioDevolucao(
  v: VendaParaCancelar,
  terminais: readonly TerminalDaVenda[],
  naFila: SituacaoCancelamentoNaFila | null,
  itens: readonly ItemDaVendaDevolucao[],
): { codigo: BloqueioDevolucaoVenda; mensagem: string } | null {
  const comum = bloqueioDaVendaNoErp(v, terminais, naFila, 'devolucao');
  // O `nao_pdv` é só do cancelamento: a função comum não o devolve na devolução.
  if (comum) return comum as { codigo: BloqueioDevolucaoVenda; mensagem: string };
  if (v.baixaInterna)
    return {
      codigo: 'baixa_interna',
      mensagem: 'Baixa interna não tem troca nem devolução; para desfazer, cancele a baixa.',
    };
  if (!itens.some((i) => dec(devolvivel(i)).gt(0)))
    return { codigo: 'nada_a_devolver', mensagem: 'Todos os itens desta venda já foram devolvidos.' };
  return null;
}

/** As resoluções aceitas agora: o vale-troca só com a v3 do `venda.finalizada` anunciada (D230). */
export function resolucoesDisponiveis(comVale = valeNoErpDisponivel()): ResolucaoDevolucaoErp[] {
  return comVale ? ['vale_troca', 'dinheiro'] : ['dinheiro'];
}

/** Uma devolução do ERP da venda com o que a gravação dela registrou (decisão 287). */
export interface DevolucaoErpAnterior {
  trocaId: string;
  cancelada: boolean;
  valorTotal: string;
  /** O que ela abateu do a prazo (`depois.valor_a_prazo_abatido` da auditoria; `'0.00'` sem o campo). */
  aPrazoAbatido: string;
  /** O que voltou ao cliente (`depois.valor_a_devolver`; sem o campo, a de antes da decisão 287: o valor inteiro). */
  valorADevolver: string;
}

/**
 * As devoluções feitas no ERP da venda (ou a de `trocaId`), com o abatido do a prazo e o que voltou ao cliente, lidos
 * da auditoria `criar` da gravação (`ix_auditoria_entidade_registro_id`): a `trocas` não tem a coluna, e a tabela é
 * espelhada no caixa (uma coluna nova pediria migração no PDV). Com a venda travada, a lista é a vigente.
 */
export async function devolucoesErpDaVenda(
  db: DbEmpresa,
  vendaId: string,
  trocaId?: string,
): Promise<DevolucaoErpAnterior[]> {
  const { rows } = await db.execute<{
    id: string;
    status: string;
    valor_total: string;
    abatido: string | null;
    devolver: string | null;
  }>(sql`
    select t.id, t.status, t.valor_total::text as valor_total, a.depois ->> 'valor_a_prazo_abatido' as abatido,
           a.depois ->> 'valor_a_devolver' as devolver
      from trocas t
      left join lateral (
        select au.depois from auditoria au
         where au.entidade = 'trocas' and au.registro_id = t.id and au.acao = 'criar'
         order by au.ocorrido_em, au.id
         limit 1) a on true
     where t.venda_origem_id = ${vendaId} and t.origem = 'erp' and t.excluido_em is null
       ${trocaId ? sql`and t.id = ${trocaId}` : sql``}
     order by t.ocorrida_em, t.id`);
  return rows.map((r) => ({
    trocaId: r.id,
    cancelada: r.status === 'cancelada',
    valorTotal: r.valor_total,
    aPrazoAbatido: decTexto(r.abatido ?? '0', 2),
    valorADevolver: decTexto(r.devolver ?? r.valor_total, 2),
  }));
}

async function kitParcialDaLoja(db: DbEmpresa, lojaId: string): Promise<boolean> {
  const c = await lerConfiguracoes(db, [CHAVE_TROCA_KIT_PARCIAL], lojaId);
  return c.get(CHAVE_TROCA_KIT_PARCIAL) === true;
}

/** A prévia do modal (`GET /vendas/:id/devolucoes/previa`), sem travar: o que a gravação conferirá de novo. */
export async function previaDevolucao(
  db: DbEmpresa,
  sessao: SessaoErp,
  vendaId: string,
): Promise<PreviaDevolucaoVenda> {
  const v = await lerVendaParaCancelar(db, vendaId, false);
  if (!v) throw ErroApi.naoEncontrado('Venda não encontrada.');
  if (!lojaPermitida(sessao, v.lojaId))
    throw ErroApi.semPermissao('A loja está fora das suas lojas permitidas.');
  const terminais = await terminaisDaVenda(db, v);
  const naFila = await cancelamentoNaFila(db, v);
  const itens = await lerItensDaVenda(db, v.id);
  const bloqueio = bloqueioDevolucao(v, terminais, naFila, itens);
  const oferecidos = itens.filter(oferecido);
  const movimentos = await movimentosDevolvidosDosItens(
    db,
    v.id,
    oferecidos.map((i) => i.id),
  );
  const comVale = valeNoErpDisponivel();
  const valorAPrazo = dec(v.valorAPrazo).gt(0)
    ? aPrazoAindaNaoAbatido(v.valorAPrazo, await devolucoesErpDaVenda(db, v.id))
    : '0.00';
  let vale: PreviaDevolucaoVenda['vale'] = null;
  if (comVale && !bloqueio) {
    const params = await parametrosValeLoja(db, v.lojaId);
    const cliente = await clienteDaVenda(db, v.id);
    vale = {
      validadeDias: params.validadeDias,
      exigeClienteAcima: params.exigeClienteAcima,
      exigeConferencia: params.exigeConferencia,
      clienteId: cliente?.id ?? null,
      clienteNome: cliente?.nome ?? null,
    };
  }
  return {
    podeDevolver: bloqueio === null,
    bloqueio,
    avisos: bloqueio === null ? avisosDaVendaNoErp(terminais, 'devolucao') : [],
    itens: oferecidos.map((i): ItemDevolvivelVenda => ({
      itemVendaId: i.id,
      sequencia: i.sequencia,
      produtoId: i.produtoId,
      produtoCodigo: i.produtoCodigo,
      descricao: i.descricao,
      unidade: i.unidade,
      quantidade: i.quantidade,
      quantidadeDevolvida: i.quantidadeDevolvida,
      devolvivel: devolvivel(i),
      valorLiquido: i.valorLiquido,
      kitGrupoId: i.kitGrupoId,
      kitDescricao: i.kitDescricao,
      soValor: !(movimentos.get(i.id)?.length ?? 0),
    })),
    kitParcial: await kitParcialDaLoja(db, v.lojaId),
    resolucoes: resolucoesDisponiveis(comVale),
    valorAPrazo,
    vale,
    // F4-B17: de onde o dinheiro devolvido sai (só com a integração ligada).
    ...(bloqueio === null
      ? await contasDaDevolucao(db, sessao, v.lojaId)
      : { contasDevolucao: [], contaDevolucaoPadraoId: null }),
  };
}

/** O erro de um item do pedido, no campo da linha (`itens.N.campo`). */
function erroDoItem(n: number, campo: string, mensagem: string): ErroApi {
  return new ErroApi('VALIDACAO', mensagem, { campos: { [`itens.${n}.${campo}`]: [mensagem] } });
}

/** O que a devolução gravou (o controlador devolve o detalhe da venda). */
export interface DevolucaoErpGravada {
  devolucao: DevolucaoGravada;
  /** O vale-troca emitido, com os 4 dígitos que só esta resposta leva; `null` no dinheiro e na repetição. */
  valeEmitido: ValeEmitidoErp | null;
}

/**
 * A repetição do pedido (o mesmo `id` da tela): a mesma venda, o mesmo motivo, a mesma resolução e as mesmas linhas
 * devolvem a troca gravada, sem mexer em nada (nem outro vale, nem os dígitos); qualquer diferença é 409.
 */
async function devolucaoRepetida(
  tx: DbEmpresa,
  sessao: SessaoErp,
  vendaId: string,
  dados: DevolverVenda,
): Promise<DevolucaoErpGravada | null> {
  const [t] = await tx.select().from(trocas).where(eq(trocas.id, dados.id.toLowerCase()));
  if (!t) return null;
  if (!lojaPermitida(sessao, t.lojaId))
    throw ErroApi.semPermissao('A loja está fora das suas lojas permitidas.');
  const itens = await tx.select().from(itensTroca).where(eq(itensTroca.trocaId, t.id));
  const [gravada] = t.vendaOrigemId ? await devolucoesErpDaVenda(tx, t.vendaOrigemId, t.id) : [];
  // Com nada a devolver (o a prazo cobriu o valor, decisão 287), a resolução do pedido não foi usada: qualquer uma
  // (ou nenhuma) é o mesmo pedido.
  const semValor = !!gravada && !dec(gravada.valorADevolver).gt(0);
  const pedido = new Map(
    dados.itens.map((i) => [i.itemVendaId.toLowerCase(), { quantidade: i.quantidade, destino: i.destino }]),
  );
  const mesma =
    t.origem === 'erp' &&
    t.vendaOrigemId === vendaId &&
    t.motivo === dados.motivo &&
    (semValor || t.resolucao === dados.resolucao) &&
    itens.length === pedido.size &&
    itens.every((i) => {
      const p = i.itemVendaOrigemId ? pedido.get(i.itemVendaOrigemId) : undefined;
      return !!p && dec(p.quantidade).eq(dec(i.quantidade)) && p.destino === i.destino;
    });
  if (!mesma)
    throw new ErroApi(
      'CONFLITO',
      'Esta devolução já foi gravada com outros dados. Feche o modal e abra de novo para fazer outra devolução.',
      { detalhes: { codigo: 'devolucao_divergente', troca_id: t.id } },
    );
  return {
    devolucao: {
      trocaId: t.id,
      codigo: t.codigo,
      valorTotal: t.valorTotal,
      valorADevolver: gravada?.valorADevolver ?? decTexto(t.valorTotal, 2),
      valorAPrazoAbatido: gravada?.aPrazoAbatido ?? '0.00',
      resolucao: t.resolucao as ResolucaoDevolucaoErp,
      jaExistia: true,
    },
    valeEmitido: null,
  };
}

/**
 * Grava a devolução (a transação já com a 7300001, `travaVersao`). Confere tudo com a linha da venda travada; os
 * avisos sem `confirmarAvisos` dão 409 com a lista (`detalhes.avisos`) e nada é gravado.
 */
export async function devolverVendaPeloErp(
  tx: DbEmpresa,
  deps: { auditoria: AuditoriaService; origem: OrigemAcao },
  sessao: SessaoErp,
  vendaIdBruto: string,
  dados: DevolverVenda,
): Promise<DevolucaoErpGravada> {
  const vendaId = vendaIdBruto.toLowerCase();
  const repetida = await devolucaoRepetida(tx, sessao, vendaId, dados);
  if (repetida) return repetida;
  const v = await lerVendaParaCancelar(tx, vendaId, true);
  if (!v) throw ErroApi.naoEncontrado('Venda não encontrada.');
  if (!lojaPermitida(sessao, v.lojaId))
    throw ErroApi.semPermissao('A loja está fora das suas lojas permitidas.');
  // Uma consulta por vez: a transação é um cliente só. O devolvido lido com a venda travada.
  const terminais = await terminaisDaVenda(tx, v);
  const naFila = await cancelamentoNaFila(tx, v);
  const itensVenda = await lerItensDaVenda(tx, v.id);
  const bloqueio = bloqueioDevolucao(v, terminais, naFila, itensVenda);
  if (bloqueio) throw erroDoBloqueio(bloqueio);
  const avisos = avisosDaVendaNoErp(terminais, 'devolucao');
  const aConfirmar = avisos.filter((a) => a.exigeConfirmacao);
  if (aConfirmar.length && !dados.confirmarAvisos)
    throw new ErroApi('CONFLITO', aConfirmar.map((a) => a.mensagem).join(' '), {
      detalhes: { codigo: CONFIRMAR_AVISOS_CANCELAMENTO, avisos },
    });
  // As linhas: do item da venda, oferecidas, dentro do devolvível; o combo inteiro sem `pdv.troca_kit_parcial`.
  const porId = new Map(itensVenda.map((i) => [i.id, i]));
  const linhas = dados.itens.map((pedido, n) => {
    const item = porId.get(pedido.itemVendaId.toLowerCase());
    if (!item) throw erroDoItem(n, 'itemVendaId', 'O item não é desta venda.');
    if (item.cancelado)
      throw erroDoItem(n, 'itemVendaId', `O item ${item.descricao} foi cancelado na venda.`);
    if (item.casco)
      throw erroDoItem(
        n,
        'itemVendaId',
        `O casco cobrado (${item.descricao}) não entra na devolução: o vazio que o cliente traz volta pelo caixa ` +
          '(F11 › V).',
      );
    const resta = devolvivel(item);
    if (dec(pedido.quantidade).gt(resta))
      throw erroDoItem(
        n,
        'quantidade',
        `${item.descricao}: só ${qtd(resta)} ${item.unidade} ainda pode(m) voltar (vendido ${qtd(item.quantidade)}, ` +
          `já devolvido ${qtd(item.quantidadeDevolvida)}).`,
      );
    const valor = valorDevolvidoDoItem(item, pedido.quantidade);
    return { pedido, item, valor, n };
  });
  if (!(await kitParcialDaLoja(tx, v.lojaId))) {
    const incompletos = gruposDeKitIncompletos(
      itensVenda.map((i) => ({
        itemVendaId: i.id,
        kitGrupoId: i.kitGrupoId,
        quantidade: i.quantidade,
        oferecida: oferecido(i),
      })),
      dados.itens,
    );
    if (incompletos.length) {
      const nomes = [
        ...new Set(
          itensVenda
            .filter((i) => i.kitGrupoId && incompletos.includes(i.kitGrupoId))
            .map((i) => i.kitDescricao ?? 'combo'),
        ),
      ];
      throw new ErroApi(
        'VALIDACAO',
        `O combo ${nomes.join(', ')} volta inteiro: devolva todos os itens dele na mesma proporção do vendido ` +
          '(a loja não permite a troca parcial de combo).',
        { detalhes: { codigo: 'combo_incompleto', grupos: incompletos } },
      );
    }
  }
  const valorTotal = decTexto(
    linhas.reduce((s, l) => s.plus(l.valor), dec(0)),
    2,
  );
  // Decisão 287: o valor devolvido abate primeiro o a prazo da venda do ERP ainda não abatido (lido com a venda
  // travada: as devoluções e os cancelamentos delas entram em fila), e só o resto volta ao cliente.
  const aPrazoRestante = dec(v.valorAPrazo).gt(0)
    ? aPrazoAindaNaoAbatido(v.valorAPrazo, await devolucoesErpDaVenda(tx, v.id))
    : '0.00';
  const { abateAPrazo, volta } = divisaoDaDevolucao(valorTotal, aPrazoRestante);
  const comValor = dec(volta).gt(0);
  // Sem valor a devolver não há vale nem forma (a resolução do pedido é ignorada; a coluna grava `dinheiro`).
  const resolucao: ResolucaoDevolucaoErp = comValor && dados.resolucao ? dados.resolucao : 'dinheiro';
  if (comValor && !dados.resolucao)
    throw new ErroApi('VALIDACAO', 'Escolha como o valor volta ao cliente.', {
      campos: { resolucao: ['Escolha como o valor volta ao cliente'] },
    });
  if (comValor && !resolucoesDisponiveis().includes(resolucao))
    throw new ErroApi(
      'VALIDACAO',
      'O vale-troca só fica disponível quando os caixas aceitarem vale (a atualização do PDV com os vales): ' +
        'escolha dinheiro.',
      { campos: { resolucao: ['O vale-troca ainda não está disponível'] } },
    );
  const emVale = comValor && resolucao === 'vale_troca';
  // F4-B17: a conta escolhida para o dinheiro devolvido (conferida antes de gravar; nula = a padrão).
  const contaDevolucaoId =
    comValor && resolucao === 'dinheiro'
      ? await conferirContaDaDevolucao(tx, sessao, v.lojaId, dados.contaCorrenteDevolucaoId)
      : null;

  const { rows: caixa0 } = await tx.execute<{ id: string }>(sql`
    select id from caixas where loja_id = ${v.lojaId} and sistema and excluido_em is null limit 1`);
  if (!caixa0[0]) throw new ErroApi('REGRA_NEGOCIO', 'A loja não tem o caixa 0 das vendas do ERP.');
  const cliente = await clienteDaVenda(tx, v.id);
  if (
    emVale &&
    !cliente &&
    !dados.clienteValeId &&
    valeExigeCliente(volta, (await parametrosValeLoja(tx, v.lojaId)).exigeClienteAcima)
  )
    throw new ErroApi('VALIDACAO', 'O vale desta devolução precisa de cliente: escolha o cliente do vale.', {
      campos: { clienteValeId: ['Escolha o cliente do vale'] },
    });

  const trocaId = dados.id.toLowerCase();
  const ocorrida = new Date();
  const linhasItens = linhas.map((l, n) => ({
    id: uuidv7(),
    trocaId,
    sequencia: n + 1,
    itemVendaOrigemId: l.item.id,
    produtoId: l.item.produtoId,
    variacaoId: l.item.variacaoId,
    loteId: l.item.loteId,
    quantidade: l.pedido.quantidade,
    valorUnitario: valorUnitarioDevolvido(l.valor, l.pedido.quantidade),
    valorTotal: l.valor,
    destino: l.pedido.destino,
    motivo: l.pedido.motivo,
  }));

  // O estoque: cada saída da venda volta no lote e ao custo dela (a regra da troca do caixa, decisão 269).
  const { rows: loja } = await tx.execute<{ estoque_id: string }>(
    sql`select estoque_id::text from lojas where id = ${v.lojaId}`,
  );
  const estoqueId = loja[0]!.estoque_id;
  const cad = await lerCadastrosEstoque(tx, {
    produtoIds: linhas.map((l) => l.item.produtoId),
    estoqueIds: [estoqueId],
  });
  const { rows: avaria } = await tx.execute<{ id: string }>(sql`
    select id from tipos_estoque where chave_sistema = 'avaria' and ativo and excluido_em is null limit 1`);
  const precisaTipo = (id: string | null | undefined, nome: string): string => {
    if (!id) throw new ErroApi('REGRA_NEGOCIO', `A empresa não tem o tipo de estoque ${nome}.`);
    return id;
  };
  const movimentosDaVenda = await movimentosDevolvidosDosItens(
    tx,
    v.id,
    linhas.map((l) => l.item.id),
  );
  const entradas: NovoMovimento[] = [];
  const devolvidaNova = new Map<string, string>();
  linhas.forEach((l, n) => {
    const entrada = entradasDoItem(
      movimentosDaVenda.get(l.item.id) ?? [],
      l.item.quantidade,
      l.item.quantidadeDevolvida,
      l.pedido.quantidade,
    );
    devolvidaNova.set(l.item.id, entrada.devolvidaDepois);
    const produto = cad.produtos.get(l.item.produtoId);
    if (!produto) return;
    const tipoEstoqueId =
      l.pedido.destino === 'avaria'
        ? precisaTipo(avaria[0]?.id, 'Avaria')
        : precisaTipo(cad.tipoEstoquePadraoId, 'padrão');
    for (const parte of entrada.partes)
      entradas.push({
        estoqueId,
        produtoId: l.item.produtoId,
        variacaoId: l.item.variacaoId,
        tipoEstoqueId,
        loteId: parte.loteId,
        tipoMovimento: 'DEVOLUCAO_ERP',
        quantidade: parte.quantidade,
        custoUnitario: parte.custoUnitario,
        custoReferencia: produto.precoCusto,
        precoVenda: linhasItens[n]!.valorUnitario,
        dataMovimento: ocorrida,
        lojaId: v.lojaId,
        usuarioId: sessao.usuarioId,
        documentoTipo: 'troca',
        documentoId: trocaId,
        documentoItemId: linhasItens[n]!.id,
        unidadeDocumento: produto.sigla,
        fator: '1',
        pessoaId: cliente?.id ?? null,
        terminalId: null,
        eventoId: null,
      });
  });
  await anularLotesForaDoEstoque(tx, entradas);
  const doc = await lancarDocumento(tx, juntarEntradas(entradas));
  const compensacoes = await compensarDefinir(tx, doc.movimentos, 'devolução no ERP');

  // O vale antes da troca (a FK `trocas.vale_id`); o movimento da emissão leva o `troca_id` (sem FK).
  const valeEmitido = emVale
    ? await emitirValeNoErp(
        tx,
        deps,
        sessao,
        {
          lojaId: v.lojaId,
          vendaId: v.id,
          tipo: 'vale_troca',
          origemTipo: 'troca',
          origemId: trocaId,
          trocaId,
          descricao: `pela devolução da venda ${v.numeroExibicao}`,
        },
        volta,
        dados.clienteValeId,
      )
    : null;
  const clienteId =
    cliente?.id ??
    (valeEmitido
      ? ((await tx.select({ pessoaId: vales.pessoaId }).from(vales).where(eq(vales.id, valeEmitido.id)))[0]
          ?.pessoaId ?? null)
      : null);
  const [{ codigo }] = (await tx
    .insert(trocas)
    .values({
      id: trocaId,
      origem: 'erp',
      lojaId: v.lojaId,
      caixaId: caixa0[0].id,
      terminalId: null,
      sessaoCaixaId: null,
      numeroCaixa: 0,
      vendaOrigemId: v.id,
      semVendaOrigem: false,
      clienteId,
      operadorId: sessao.usuarioId,
      autorizadoPorId: null,
      motivo: dados.motivo,
      resolucao,
      valorTotal,
      valeId: valeEmitido?.id ?? null,
      movimentoCaixaId: null,
      documentoFiscalId: null,
      ocorridaEm: ocorrida,
      status: 'registrada',
    })
    .returning({ codigo: trocas.codigo })) as [{ codigo: number | null }];
  await tx.insert(itensTroca).values(linhasItens);

  // A projeção da devolução no item e na venda (MD 3.11.3), com a venda travada; a do caixa por último (`fn_versao`).
  for (const [id, devolvida] of devolvidaNova)
    await tx.execute(sql`update itens_venda set quantidade_devolvida = ${devolvida} where id = ${id}`);
  const devolucao = await atualizarDevolucaoDaVenda(tx, v.id);
  if (v.canal !== 'erp') await registrarStatusPdv(tx, v.id, 'nuvem');

  const rotulo = comValor ? ROTULOS_RESOLUCAO_DEVOLUCAO_ERP[resolucao] : 'nada a devolver';
  const abateu = dec(abateAPrazo).gt(0);
  // F4-B17 (ERP 14.10), com `financeiro.integracao_ligada`: o dinheiro devolvido sai da conta escolhida (por padrão a de
  // destino da sangria da loja, senão a "Caixa – loja") em "Devoluções de vendas", com a devolução como documento; o
  // abatido do a prazo reduz as parcelas em aberto da venda (a última primeiro). A pendência recusa com 422 (a
  // transação volta).
  const saida =
    comValor && resolucao === 'dinheiro'
      ? await aplicarSaidaDeDevolucao(
          tx,
          {
            origemId: trocaId,
            lojaId: v.lojaId,
            valor: volta,
            // O dia da devolução na loja (o retroativo relê o mesmo de `ocorrida_em`, F4-B19).
            dia: await lerDiaNaLoja(tx, ocorrida, v.lojaId),
            descricao: cortar(`Devolução ${codigo ?? ''} da venda ${v.numeroExibicao} (ERP)`, 150),
            de: 'cofre',
            contaCorrenteId: contaDevolucaoId,
          },
          { origem: deps.origem },
        )
      : null;
  const abatimento = abateu
    ? await abaterAPrazoDaVenda(
        tx,
        v.id,
        abateAPrazo,
        cortar(`Abatida pela devolução ${codigo ?? ''} da venda ${v.numeroExibicao}`, 255),
      )
    : null;
  const lancado = (saida && saida.situacao !== 'desligada') || abatimento !== null;
  await deps.auditoria.registrar(tx, deps.origem, {
    acao: 'criar',
    entidade: 'trocas',
    registroId: trocaId,
    localizacao: LOCALIZACAO_DEVOLUCAO,
    lojaId: v.lojaId,
    descricao:
      `Devolução ${codigo ?? ''} de ${reais(valorTotal)} da venda ${v.numeroExibicao} feita no ERP ` +
      `(${linhas.length} item(ns))` +
      `${abateu ? `, ${reais(abateAPrazo)} abatidos do a prazo não recebido (nada a devolver deles)` : ''}` +
      `, ${rotulo}${abateu && comValor ? ` de ${reais(volta)}` : ''}${valeEmitido ? ` ${valeEmitido.codigo}` : ''}: ` +
      `${dados.motivo}`,
    depois: {
      origem: 'erp',
      venda_origem_id: v.id,
      resolucao,
      valor_total: valorTotal,
      // Decisão 287: o que voltou ao cliente (vale ou dinheiro) e o que abateu o a prazo da venda do ERP (a próxima
      // devolução e o detalhe da venda leem estes dois campos).
      valor_a_devolver: volta,
      ...(abateu ? { valor_a_prazo: v.valorAPrazo, valor_a_prazo_abatido: abateAPrazo } : {}),
      motivo: dados.motivo,
      devolucao_da_venda: devolucao,
      itens: linhasItens.map((i) => ({
        item_venda_origem_id: i.itemVendaOrigemId,
        quantidade: i.quantidade,
        valor_total: i.valorTotal,
        destino: i.destino,
      })),
      movimentos_estoque: doc.movimentos.length,
      compensacoes: compensacoes.length,
      // O vale da devolução (D230): o id e o código, nunca os dígitos de conferência.
      ...(valeEmitido ? { vale_emitido: { vale_id: valeEmitido.id, codigo: valeEmitido.codigo } } : {}),
      avisos_confirmados: aConfirmar.map((a: AvisoCancelamentoVenda) => a.codigo),
      // F4-B17: com a integração ligada, o que foi lançado (a saída e as parcelas abatidas, que o cancelamento da
      // devolução desfaz por aqui). Desligada (F3-Q45), o dinheiro e o abatido do crediário ficam registrados para o
      // retroativo (F4-B19).
      ...(lancado
        ? {
            financeiro: {
              ...(saida?.situacao === 'lancado' ? { movimento: saida.movimentoId } : {}),
              ...(contaDevolucaoId ? { conta_corrente_devolucao_id: contaDevolucaoId } : {}),
              ...(abatimento
                ? {
                    abatimentos: abatimento.abatimentos,
                    ...(dec(abatimento.restante).gt(0) ? { a_prazo_nao_abatido: abatimento.restante } : {}),
                  }
                : {}),
            },
          }
        : comValor && resolucao === 'dinheiro'
          ? {
              pendente_fase_4: {
                forma: 'dinheiro',
                valor: volta,
                ...(contaDevolucaoId ? { conta_corrente_devolucao_id: contaDevolucaoId } : {}),
                ...(abateu ? { a_prazo_abatido: abateAPrazo } : {}),
              },
            }
          : abateu
            ? { pendente_fase_4: { forma: null, valor: null, a_prazo_abatido: abateAPrazo } }
            : {}),
    },
  });
  return {
    devolucao: {
      trocaId,
      codigo,
      valorTotal,
      valorADevolver: volta,
      valorAPrazoAbatido: abateAPrazo,
      resolucao,
      jaExistia: false,
    },
    valeEmitido,
  };
}

/**
 * Cancela a devolução feita no ERP (a transação já com a 7300001): o vale (se houver) travado primeiro, depois a
 * venda, depois a troca (a ordem da troca do caixa). Recusa a troca do caixa (não se cancela por aqui), a já
 * cancelada (409), a da venda cancelada depois dela (o cancelamento do caixa estornou só o resto; desfazer a devolução
 * agora tiraria do estoque o que o cliente devolveu) e o vale usado ou reservado (409).
 */
export async function cancelarDevolucaoPeloErp(
  tx: DbEmpresa,
  deps: { auditoria: AuditoriaService; origem: OrigemAcao },
  sessao: SessaoErp,
  vendaIdBruto: string,
  trocaIdBruto: string,
  dados: CancelarDevolucao,
): Promise<{ trocaId: string; movimentos: number }> {
  const vendaId = vendaIdBruto.toLowerCase();
  const trocaId = trocaIdBruto.toLowerCase();
  const [lida] = await tx.select().from(trocas).where(eq(trocas.id, trocaId));
  if (!lida || lida.excluidoEm || lida.vendaOrigemId !== vendaId)
    throw ErroApi.naoEncontrado('Devolução não encontrada nesta venda.');
  if (!lojaPermitida(sessao, lida.lojaId))
    throw ErroApi.semPermissao('A loja está fora das suas lojas permitidas.');
  if (lida.origem !== 'erp')
    throw new ErroApi(
      'REGRA_NEGOCIO',
      'A troca feita no caixa não se cancela por aqui: só a devolução feita no ERP.',
      { detalhes: { codigo: 'troca_do_caixa' } },
    );
  const vale = lida.valeId ? (await travarVales(tx, [lida.valeId])).get(lida.valeId) : undefined;
  const v = await lerVendaParaCancelar(tx, vendaId, true);
  if (!v) throw ErroApi.naoEncontrado('Venda não encontrada.');
  const [t] = await tx.select().from(trocas).where(eq(trocas.id, trocaId)).for('update');
  if (t!.status === 'cancelada')
    throw new ErroApi('CONFLITO', `A devolução ${t!.codigo ?? ''} já está cancelada.`, {
      detalhes: { codigo: 'ja_cancelada' },
    });
  if (v.status === 'cancelada')
    throw new ErroApi(
      'REGRA_NEGOCIO',
      `A venda ${v.numeroExibicao} foi cancelada depois da devolução: o cancelamento estornou só o que não tinha ` +
        'voltado, então a devolução fica (confira pelo alerta da venda).',
      { detalhes: { codigo: 'venda_cancelada' } },
    );
  // O uso do vale conta mesmo com ele já cancelado (Vendas › Vales cancela o vale usado em parte, ou o zerado): a
  // utilização que não foi estornada, somada pelo razão do vale, barra o cancelamento da devolução como o saldo baixo.
  if (vale) {
    const { rows: usos } = await tx.execute<{ usado: string }>(sql`
      select coalesce(-sum(valor), 0)::text as usado from movimentos_vale
       where vale_id = ${vale.id} and tipo in ('utilizacao', 'estorno_utilizacao')`);
    const usado = dec(usos[0]?.usado ?? '0');
    if (usado.gt(0))
      throw new ErroApi(
        'CONFLITO',
        `O vale ${vale.codigo} da devolução já foi usado (${reais(decTexto(usado, 2))} de ` +
          `${reais(decTexto(vale.valorOriginal, 2))}${vale.canceladoEm ? ', e depois cancelado' : ''}): a devolução ` +
          'não se cancela.',
        { detalhes: { codigo: 'vale_usado' } },
      );
  }
  if (vale && !vale.canceladoEm) {
    if (!dec(vale.saldo).eq(dec(vale.valorOriginal)))
      throw new ErroApi(
        'CONFLITO',
        `O vale ${vale.codigo} da devolução já foi usado (saldo ${reais(decTexto(vale.saldo, 2))} de ` +
          `${reais(decTexto(vale.valorOriginal, 2))}): a devolução não se cancela.`,
        { detalhes: { codigo: 'vale_usado' } },
      );
    const { rows: reservas } = await tx.execute<{ n: number }>(sql`
      select count(*)::int as n from reservas_vale where vale_id = ${vale.id} and status = 'ativa'`);
    if ((reservas[0]?.n ?? 0) > 0)
      throw new ErroApi(
        'CONFLITO',
        `O vale ${vale.codigo} da devolução está reservado num caixa (o cliente está usando agora): espere o caixa ` +
          'terminar ou libere a reserva em Vendas › Vales antes de cancelar a devolução.',
        { detalhes: { codigo: 'vale_reservado' } },
      );
  }

  const agora = new Date();
  // O estorno das entradas da devolução: a saída ao custo médio vigente, no lote e no tipo de cada entrada.
  const { rows: entradas } = await tx.execute<Record<string, unknown>>(sql`
    select m.id, m.estoque_id, m.produto_id, m.variacao_id, m.tipo_estoque_id, m.lote_id, m.quantidade::text,
           m.custo_unitario::text, m.preco_venda::text, m.loja_id, m.documento_item_id, m.unidade_documento,
           m.fator::text, m.pessoa_id
      from movimentos_estoque m
     where m.documento_tipo = 'troca' and m.documento_id = ${trocaId} and m.tipo_movimento = 'DEVOLUCAO_ERP'
       and m.estorno_de_id is null
       and not exists (select 1 from movimentos_estoque e where e.estorno_de_id = m.id)
     order by m.id`);
  const linhasEstorno: NovoMovimento[] = entradas.map((m) => ({
    estoqueId: m.estoque_id as string,
    produtoId: m.produto_id as string,
    variacaoId: (m.variacao_id as string | null) ?? null,
    tipoEstoqueId: m.tipo_estoque_id as string,
    loteId: (m.lote_id as string | null) ?? null,
    tipoMovimento: 'ESTORNO_DEVOLUCAO_ERP',
    quantidade: decTexto(dec(m.quantidade as string).neg(), 3),
    custoUnitario: null,
    custoReferencia: m.custo_unitario as string,
    precoVenda: (m.preco_venda as string | null) ?? null,
    dataMovimento: agora,
    lojaId: (m.loja_id as string | null) ?? null,
    usuarioId: sessao.usuarioId,
    documentoTipo: 'troca',
    documentoId: trocaId,
    documentoItemId: (m.documento_item_id as string | null) ?? null,
    unidadeDocumento: (m.unidade_documento as string | null) ?? null,
    fator: (m.fator as string | null) ?? null,
    pessoaId: (m.pessoa_id as string | null) ?? null,
    terminalId: null,
    eventoId: null,
    estornoDeId: m.id as string,
    observacao: dados.motivo.slice(0, 255),
  }));
  const doc = linhasEstorno.length
    ? await lancarDocumento(tx, linhasEstorno)
    : { movimentos: [], negativos: [] };
  const compensacoes = await compensarDefinir(tx, doc.movimentos, 'cancelamento de devolução no ERP');

  await tx.execute(sql`
    update trocas set status = 'cancelada', cancelada_em = ${agora}, motivo_cancelamento = ${dados.motivo},
           atualizado_em = now()
     where id = ${trocaId}`);
  // O devolvido de cada item volta à soma das trocas que continuam registradas (limitada ao vendido; o item cancelado
  // vendeu 0): a troca do caixa da mesma venda que chegou acima do vendido passa a contar (F3-B44).
  const { rows: itens } = await tx.execute<{ id: string }>(sql`
    select distinct item_venda_origem_id as id from itens_troca
     where troca_id = ${trocaId} and item_venda_origem_id is not null`);
  if (itens.length)
    await tx.execute(sql`
      update itens_venda iv
         set quantidade_devolvida = least(
               coalesce((select sum(it.quantidade) from itens_troca it join trocas tr on tr.id = it.troca_id
                          where it.item_venda_origem_id = iv.id and tr.status = 'registrada'
                            and it.excluido_em is null and tr.excluido_em is null), 0),
               case when iv.cancelado then 0 else iv.quantidade end)
       where iv.id = any(${`{${itens.map((i) => i.id).join(',')}}`}::uuid[])`);

  // O vale da devolução cancelado junto (o saldo inteiro: nada foi usado).
  let valeCancelado: { id: string; codigo: string; saldo: string } | null = null;
  if (vale && !vale.canceladoEm) {
    await tx
      .update(vales)
      .set({
        canceladoEm: agora,
        canceladoPorId: sessao.usuarioId,
        motivoCancelamento: dados.motivo,
        status: 'cancelado',
        atualizadoEm: agora,
      })
      .where(eq(vales.id, vale.id));
    if (dec(vale.saldo).gt(0))
      await tx.insert(movimentosVale).values({
        valeId: vale.id,
        tipo: 'cancelamento',
        valor: decTexto(dec(vale.saldo).negated(), 2),
        trocaId,
        usuarioId: sessao.usuarioId,
        ocorridoEm: agora,
      });
    await recalcularSaldoVale({ tx }, vale.id);
    valeCancelado = { id: vale.id, codigo: vale.codigo, saldo: decTexto(vale.saldo, 2) };
    await deps.auditoria.registrar(tx, deps.origem, {
      acao: 'cancelar',
      entidade: 'vales',
      registroId: vale.id,
      localizacao: LOCALIZACAO_VALES,
      lojaId: vale.lojaEmissaoId,
      descricao:
        `Vale ${vale.codigo} cancelado no ERP com o cancelamento da devolução ${t!.codigo ?? ''} da venda ` +
        `${v.numeroExibicao}: ${dados.motivo}`,
      antes: { status: vale.status, saldo: vale.saldo },
      depois: { status: 'cancelado', saldo: '0.00', motivo_cancelamento: dados.motivo, troca_id: trocaId },
    });
  }
  const devolucao = await atualizarDevolucaoDaVenda(tx, v.id);
  if (v.canal !== 'erp') await registrarStatusPdv(tx, v.id, 'nuvem');
  // Decisão 287: o abatimento do a prazo sai da conta com a troca cancelada (a próxima devolução volta a vê-lo).
  const [gravada] = await devolucoesErpDaVenda(tx, v.id, trocaId);
  const desfeito = gravada && dec(gravada.aPrazoAbatido).gt(0) ? gravada.aPrazoAbatido : null;
  // F4-B17: o financeiro da devolução desfeito (a saída do dinheiro estornada, as parcelas abatidas de volta).
  const financeiro = await desfazerFinanceiroDaDevolucao(
    tx,
    trocaId,
    v.lojaId,
    cortar(`Estorno da devolução ${t!.codigo ?? ''} da venda ${v.numeroExibicao} (cancelada no ERP)`, 150),
    deps.origem,
  );
  await deps.auditoria.registrar(tx, deps.origem, {
    acao: 'cancelar',
    entidade: 'trocas',
    registroId: trocaId,
    localizacao: LOCALIZACAO_DEVOLUCAO,
    lojaId: lida.lojaId,
    descricao:
      `Devolução ${t!.codigo ?? ''} de ${reais(t!.valorTotal)} da venda ${v.numeroExibicao} cancelada no ERP` +
      `${valeCancelado ? `, o vale ${valeCancelado.codigo} cancelado junto` : ''}` +
      `${desfeito ? `, ${reais(desfeito)} voltam ao a prazo da venda` : ''}: ${dados.motivo}`,
    antes: { status: t!.status },
    depois: {
      status: 'cancelada',
      motivo_cancelamento: dados.motivo,
      // A `trocas` não tem `cancelada_por_id`: quem cancelou fica aqui (e no usuário da auditoria).
      cancelada_por_id: sessao.usuarioId,
      devolucao_da_venda: devolucao,
      movimentos_estoque: doc.movimentos.length,
      compensacoes: compensacoes.length,
      ...(doc.negativos.length ? { saldos_negativos: doc.negativos.length } : {}),
      ...(valeCancelado
        ? { vale_cancelado: { vale_id: valeCancelado.id, codigo: valeCancelado.codigo } }
        : {}),
      ...(desfeito ? { valor_a_prazo_abatido_desfeito: desfeito } : {}),
      ...(financeiro ? { financeiro } : {}),
    },
  });
  return { trocaId, movimentos: doc.movimentos.length };
}

/**
 * Desfaz o financeiro da devolução cancelada (F4-B17): o movimento de saída do dinheiro estornado (o inverso, de origem
 * `estorno`) e as parcelas que o abatimento mudou de volta (pelos registros `financeiro.abatimentos` da auditoria da
 * devolução: o do online e os do retroativo que abateu o que faltava, F4-B19, todos juntos), e o `FINANCEIRO_PENDENTE`
 * da saída que o retroativo não lançou fecha. Nada com a chave desligada e na devolução de antes da integração ainda
 * não reprocessada; `null` quando não houve nada. A parcela
 * abatida que mudou depois (recebida, renegociada, cancelada ou excluída) não volta sozinha: 409 `a_prazo_alterado` (a
 * transação volta inteira), como o vale já usado, para o cliente não ficar sem o crédito de volta.
 */
async function desfazerFinanceiroDaDevolucao(
  tx: DbEmpresa,
  trocaId: string,
  lojaId: string,
  descricao: string,
  origem: OrigemAcao,
): Promise<Record<string, unknown> | null> {
  const estorno = await estornarSaidaDeDevolucao(tx, trocaId, lojaId, descricao, { origem });
  // Todos os registros com parcelas abatidas (o `criar` do online e cada marcador do retroativo, que abate só o que o
  // online não achou em aberto), do mais novo para o mais antigo.
  const { rows } = await tx.execute<{ abatimentos: AbatimentoParcela[] | null }>(sql`
    select a.depois -> 'financeiro' -> 'abatimentos' as abatimentos from auditoria a
     where a.entidade = 'trocas' and a.registro_id = ${trocaId} and a.acao in ('criar', 'editar')
       and jsonb_typeof(a.depois -> 'financeiro' -> 'abatimentos') = 'array'
     order by a.ocorrido_em desc, a.id desc`);
  const abatimentos = rows.flatMap((r) => r.abatimentos ?? []);
  const desfeito = abatimentos.length ? await desfazerAbatimentoAPrazo(tx, abatimentos) : null;
  if (desfeito?.naoDesfeitos.length)
    throw new ErroApi(
      'CONFLITO',
      `${desfeito.naoDesfeitos.length} parcela(s) a prazo que a devolução abateu mudaram depois (receberam pagamento, ` +
        'foram renegociadas, canceladas ou excluídas): a devolução não se cancela. Desfaça a mudança no financeiro ' +
        '(estorne o recebimento, por exemplo) e cancele de novo.',
      { detalhes: { codigo: 'a_prazo_alterado', parcelas: desfeito.naoDesfeitos.map((a) => a.parcela_id) } },
    );
  // O `FINANCEIRO_PENDENTE` da saída que o retroativo não lançou (F4-B19): a devolução cancelada não tem mais o que
  // lançar, e o retroativo não a lê de novo.
  const pendenteFechado = await fecharPendente(
    tx,
    chaveFinanceiroPendenteDevolucao(trocaId),
    'A devolução foi cancelada.',
  );
  if (!estorno && !desfeito && !pendenteFechado) return null;
  return {
    ...(estorno ? { movimento_estorno: estorno.movimentoId } : {}),
    ...(desfeito ? { parcelas_desfeitas: desfeito.desfeitos } : {}),
    ...(pendenteFechado ? { pendente_fechado: true } : {}),
  };
}
