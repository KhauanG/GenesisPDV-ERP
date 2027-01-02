import {
  componentesDaFicha,
  componentesDaFichaComplemento,
  dec,
  decTexto,
  parcelasMensaisVenda,
  type AvisoFinalizarVenda,
  type ComponenteFichaCalculo,
  type CreditoVendaErp,
  type FaltaEstoqueFinalizar,
  type FinalizarVenda,
} from '@genesis/shared';
import { sql } from 'drizzle-orm';
import type { SessaoErp } from '../auth/auth.service.js';
import { conflitoVersao } from '../comum/cadastro.js';
import { ErroApi } from '../comum/erros.js';
import { lerConfiguracoes } from '../configuracoes/valores.js';
import { parcelasVenda } from '../database/empresa/schema/index.js';
import { compensarDefinir } from '../estoques/compensacao.js';
import { lancarDocumento, lerCadastrosEstoque, type MovimentoDoDocumento } from '../estoques/movimentos.js';
import { aplicarFinanceiroDaVenda, resumoFinanceiroDaVenda } from '../financeiro/integracao/aplicar.js';
import {
  alertarLimiteCreditoExcedido,
  creditoParaVenda,
  creditoVisivel,
  textoLimiteCredito,
} from '../financeiro/integracao/limite-credito.js';
import { gravarAlerta } from '../sync/handlers/comum.js';
import { ALERTA_ESTOQUE_NEGATIVO, relevanciaCompraNaLoja } from '../sync/handlers/vendas.js';
import type { DbEmpresa } from '../tenancy/tenancy.js';
import { LOCALIZACAO_VENDAS } from './cancelamento-erp.js';
import { diaOperacionalDe } from './consultas.js';
import {
  baixaDoComplemento,
  comissoesDosItens,
  custoDosComplementos,
  custoDosItens,
  montarMovimentos,
  type ComplementoDaVenda,
  type ComplementoNuvem,
  type DadosComissaoVenda,
  type ItemMovimentoVenda,
} from './movimentos-venda.js';
import {
  garantirDonoOuEditar,
  gravarConteudo,
  regra,
  resumoAuditoria,
  travarVenda,
  type Calculado,
  type ContextoRascunho,
} from './rascunho-erp.js';

/**
 * O Finalizar da venda do ERP (`POST /vendas/:id/finalizar`; ERP 15.4.3; Fase 3, F3-B57; D109, D244, D246, F3-Q41;
 * README da API › decisão 284), numa transação com a 7300001 (`travaVersao`: o estoque e os alertas descem ao caixa) e
 * a linha da venda travada:
 * - **o segundo clique** (ou a repetição do pedido, ou dois Finalizar ao mesmo tempo): a venda do ERP já finalizada volta
 *   como está (`jaFinalizada`), sem lançar nada de novo; o corpo é ignorado;
 * - **grava o rascunho** com o corpo (o mesmo do `PUT`, com a `versao`: 409 se mudou) e recalcula pelo cadastro
 *   (F3-B54): o Finalizar não confia numa gravação anterior nem em conta pronta da tela;
 * - **confere** (422 com `detalhes.codigo`, `RECUSAS_FINALIZAR_VENDA` do shared): algum item; Σ pagamentos = total (o
 *   ERP não dá troco); o vendedor com `pdv.forca_escolha_vendedor`; a modalidade do frete com `vendas.exige_tipo_frete`;
 *   o cliente na forma que exige a pessoa (crediário, a prazo). As formas fora da venda do ERP (vale, baixa interna e a
 *   cobrança integrada, D246) o rascunho já recusa;
 * - **o limite de crédito** (F4-B24; F4-Q11 = D304; ERP 7.2; README da API › decisão 335): com pagamento nas formas de
 *   crédito (a prazo, crédito de funcionário, boleto), a linha do cliente travada (`for no key update`, depois da
 *   7300001: a ordem do push e da reserva online) e o crédito da consulta do caixa (o limite efetivo, o saldo em aberto
 *   de todas as lojas, as reservas vivas dos caixas). O cliente bloqueado (no cadastro ou pelo atraso) ou o valor acima
 *   do disponível **recusa** com 422 `limite_credito_excedido` (com o crédito e o `podeLiberar`); quem tem
 *   `pessoas.editar_credito` finaliza com `confirmarLimite: true`, a passagem fica na auditoria (`liberacao`) e, se o
 *   saldo passar do limite, no alerta `LIMITE_CREDITO_EXCEDIDO` (`info`, com a venda);
 * - **o estoque** (D109 = F3-Q39 (A)): as saídas do estoque da loja como `VENDA_ERP` (o item e o complemento com saldo
 *   próprio), `BAIXA_INSUMO` (a ficha técnica do Produzido, do item e do complemento) e os componentes do combo (cada um
 *   é uma linha da venda), pelo `montarMovimentos` do caixa com a origem do ERP (sem terminal e sem evento), na hora do
 *   Finalizar; o lote escolhido no item ou, sem ele, o FEFO do motor só com os lotes vendáveis (ativos e não vencidos
 *   no fuso da loja: `fefoLotesVendaveis`, D290 (A), decisão 298). Com `vendas.valida_estoque`, o saldo que ficaria
 *   negativo recusa com a lista (`sem_estoque`, a transação inteira volta); sem ela, finaliza e abre o
 *   `ESTOQUE_NEGATIVO` como a venda do caixa;
 * - **custo e comissão** pelas mesmas contas do caixa (`custoDosItens`, `custoDosComplementos`, `comissoesDosItens`);
 * - **pagamentos e parcelas** (F3-Q41 (A)): os pagamentos vivos passam a `aprovado`; as parcelas ficam gravadas, e
 *   as contas a receber saem delas no financeiro (abaixo; as das vendas de antes da integração, o retroativo F4-B19).
 *   Os vencimentos editáveis são da tela (F3-B58, com `vendas.gera_datas_parcelamento`); o servidor só completa o que
 *   faltar: a forma a prazo que chega sem vencimentos ganha os mensais a partir do dia da venda quando a chave está
 *   ligada (escolha técnica, README › decisão 284);
 * - **o cabeçalho** por último (as linhas mudam com a venda ainda aberta): `finalizada`, `finalizada_em` e o
 *   `dia_operacional` pelo fuso e pelo corte da loja, e o `custo_total`;
 * - **o financeiro** (F4-B15b; ERP 14.10), com `financeiro.integracao_ligada`: o mesmo gerador do caixa
 *   (`aplicarFinanceiroDaVenda`), sempre `por_venda` (o dinheiro na "Caixa – loja"); a pendência (a forma sem conta
 *   corrente ou sem plano…) recusa com 422 `financeiro_pendente` e a transação inteira volta (a venda não finaliza);
 * - **a relevância `compra`** do cliente na loja da venda (MD 3.5.4, "comprou na loja"; `relevanciaCompraNaLoja`, a
 *   mesma do caixa com a loja explícita): a linha é da loja, não do caixa, e leva a pessoa ao espelho de todos os
 *   caixas dela no fluxo `pessoas` (a 7300001 já está presa). Sem isso, o cliente cadastrado no ERP que só compra pela
 *   venda do ERP não chegaria ao balcão, e o caixa faria um cadastro rápido duplicado;
 * - **a auditoria** `efetivar`, com o resumo e o formulário (só registro: o detalhe devolve o `formularioRascunho` só
 *   no rascunho, que é quem a tela reabre para editar);
 * - **o aviso** do limite de crédito, só na venda que passou com a confirmação (até o F4-B24 o limite só avisava,
 *   D246).
 *
 * Só as linhas vivas (`excluido_em is null`) entram: o rascunho reaproveita a posição e deixa a linha que sobrou
 * excluída. A venda do ERP não grava a `vendas_status_pdv`: a projeção é por caixa, e nenhum caixa lê o caixa 0.
 */

/** O que a resposta leva além do detalhe. */
export interface ResultadoFinalizar {
  jaFinalizada: boolean;
  avisos: AvisoFinalizarVenda[];
}

const reais = (v: string) => `R$ ${decTexto(v, 2).replace('.', ',')}`;

/** As configurações que o Finalizar lê, pela loja da venda. */
const CHAVES = [
  'pdv.forca_escolha_vendedor',
  'vendas.exige_tipo_frete',
  'vendas.valida_estoque',
  'vendas.gera_datas_parcelamento',
] as const;

/** O item vivo como o banco o tem depois da gravação, com o que o estoque, o custo e a comissão leem. */
type ItemGravado = {
  id: string;
  produto_id: string;
  variacao_id: string | null;
  codigo_barras_id: string | null;
  quantidade: string;
  preco_unitario: string;
  valor_liquido: string;
  lote_id: string | null;
  kit_grupo_id: string | null;
  tipo: string;
};

type ComplementoGravado = {
  id: string;
  item_venda_id: string;
  complemento_id: string | null;
  quantidade: string;
};

/** A ficha técnica viva de cada produto pedido (`produtos_componentes` com `tipo = 'ficha_tecnica'`). */
async function lerFichas(
  tx: DbEmpresa,
  produtos: readonly string[],
): Promise<Map<string, ComponenteFichaCalculo[]>> {
  const fichas = new Map<string, ComponenteFichaCalculo[]>();
  if (!produtos.length) return fichas;
  const { rows } = await tx.execute<{
    produto_id: string;
    componente_id: string;
    componente_variacao_id: string | null;
    quantidade: string;
    perda_pct: string;
  }>(sql`
    select pc.produto_id::text, pc.componente_id::text, pc.componente_variacao_id::text, pc.quantidade::text,
           pc.perda_pct::text
      from produtos_componentes pc
     where pc.produto_id = any(${`{${[...new Set(produtos)].join(',')}}`}::uuid[]) and pc.tipo = 'ficha_tecnica'
       and pc.excluido_em is null
     order by pc.produto_id, pc.id`);
  for (const r of rows) {
    const lista = fichas.get(r.produto_id) ?? [];
    lista.push({
      produtoId: r.componente_id,
      variacaoId: r.componente_variacao_id,
      quantidade: r.quantidade,
      perdaPct: r.perda_pct,
    });
    fichas.set(r.produto_id, lista);
  }
  return fichas;
}

/** As linhas vivas da venda (itens e complementos de item vivo), na ordem da tela. */
async function lerLinhasVivas(
  tx: DbEmpresa,
  vendaId: string,
): Promise<{ itens: ItemGravado[]; complementos: ComplementoGravado[] }> {
  const { rows: itens } = await tx.execute<ItemGravado>(sql`
    select i.id::text, i.produto_id::text, i.variacao_id::text, i.codigo_barras_id::text, i.quantidade::text,
           i.preco_unitario::text, i.valor_liquido::text, i.lote_id::text, i.kit_grupo_id::text, p.tipo
      from itens_venda i join produtos p on p.id = i.produto_id
     where i.venda_id = ${vendaId} and i.excluido_em is null and not i.cancelado
     order by i.sequencia`);
  const { rows: complementos } = await tx.execute<ComplementoGravado>(sql`
    select c.id::text, c.item_venda_id::text, c.complemento_id::text, c.quantidade::text
      from itens_venda_complementos c join itens_venda i on i.id = c.item_venda_id
     where i.venda_id = ${vendaId} and i.excluido_em is null and not i.cancelado and c.excluido_em is null
     order by i.sequencia, c.id`);
  return { itens, complementos };
}

/** O cadastro atual dos complementos escolhidos (o vínculo e a baixa), com o tipo do vinculado. */
async function lerComplementosCadastro(
  tx: DbEmpresa,
  ids: readonly string[],
): Promise<Map<string, ComplementoNuvem & { tipoVinculado: string | null }>> {
  if (!ids.length) return new Map();
  const { rows } = await tx.execute<{
    id: string;
    produto_id: string | null;
    baixa_estoque: boolean;
    quantidade_baixa: string;
    tipo: string | null;
  }>(sql`
    select pc.id::text, pc.produto_id::text, pc.baixa_estoque, pc.quantidade_baixa::text, p.tipo
      from produtos_complementos pc left join produtos p on p.id = pc.produto_id
     where pc.id = any(${`{${[...new Set(ids)].join(',')}}`}::uuid[])`);
  return new Map(
    rows.map((r) => [
      r.id,
      {
        produtoId: r.produto_id,
        baixaEstoque: r.baixa_estoque,
        quantidadeBaixa: r.quantidade_baixa,
        tipoVinculado: r.tipo,
      },
    ]),
  );
}

/**
 * Quanto falta de cada produto que ficaria negativo (D109, com `vendas.valida_estoque`): o saldo final da linha sem o
 * sinal, limitado ao que esta venda tira dela (a linha que já estava negativa falta só o que a venda pediu).
 */
async function faltasDeEstoque(
  tx: DbEmpresa,
  movimentos: readonly MovimentoDoDocumento[],
  nomes: ReadonlyMap<string, string>,
): Promise<FaltaEstoqueFinalizar[]> {
  const linhas = new Map<
    string,
    { produtoId: string; variacaoId: string | null; saldo: string; saida: string }
  >();
  for (const m of movimentos) {
    const l = m.linha;
    const k = `${l.estoqueId}|${l.produtoId}|${l.variacaoId ?? ''}|${l.tipoEstoqueId}`;
    const atual = linhas.get(k);
    const saida = dec(atual?.saida ?? 0).plus(dec(l.quantidade).lt(0) ? dec(l.quantidade).neg() : 0);
    linhas.set(k, {
      produtoId: l.produtoId,
      variacaoId: l.variacaoId,
      saldo: m.saldoPosterior,
      saida: decTexto(saida, 3),
    });
  }
  const faltas = [...linhas.values()].filter((l) => dec(l.saldo).lt(0));
  const variacoes = faltas.flatMap((f) => (f.variacaoId ? [f.variacaoId] : []));
  const nomesVariacao = new Map<string, string>();
  if (variacoes.length) {
    const { rows } = await tx.execute<{ id: string; descricao: string }>(sql`
      select id::text, nome as descricao from produtos_variacoes where id = any(${`{${variacoes.join(',')}}`}::uuid[])`);
    for (const r of rows) nomesVariacao.set(r.id, r.descricao);
  }
  return faltas.map((f) => {
    const nome = nomes.get(f.produtoId) ?? f.produtoId;
    const variacao = f.variacaoId ? nomesVariacao.get(f.variacaoId) : undefined;
    const falta = dec(f.saldo).neg();
    return {
      produtoId: f.produtoId,
      variacaoId: f.variacaoId,
      produto: variacao ? `${nome} - ${variacao}` : nome,
      falta: decTexto(falta.gt(f.saida) ? f.saida : falta, 3),
    };
  });
}

/**
 * As parcelas mensais do pagamento a prazo sem as datas da tela (`vendas.gera_datas_parcelamento`, ERP 15.4.2): a regra
 * do shared (`parcelasMensaisVenda`, F3-B58), a mesma que a tela usa para mostrar e deixar editar os vencimentos.
 */
export const parcelasMensais = parcelasMensaisVenda;

/**
 * O que a venda lança no crédito do cliente: a soma dos pagamentos nas formas de crédito (F4-B24). A mesma condição de
 * forma de crédito do `FORMA_DE_CREDITO` do `financeiro/credito-pessoas.ts` (o recálculo) e da cópia em SQL do
 * `financeiro/integracao/limite-credito.ts` (o alerta): uma forma de crédito nova entra nas três.
 */
export function valorDeCredito(r: Pick<Calculado, 'pagamentos'>): string {
  return decTexto(
    r.pagamentos
      .filter(
        (p) => p.forma.a_prazo === true || p.forma.credito_funcionario === true || p.forma.e_boleto === true,
      )
      .reduce((s, p) => s.plus(dec(p.valor)), dec(0)),
    2,
  );
}

/**
 * O crédito do cliente da venda do ERP (F4-B24; F4-Q11 = D304): nulo sem cliente ou sem pagamento nas formas de crédito.
 * O Finalizar trava a linha do cliente (`travar`); a prévia só lê.
 */
export async function creditoDaVendaErp(
  tx: DbEmpresa,
  clienteId: string | null,
  r: Pick<Calculado, 'pagamentos'>,
  travar: boolean,
): Promise<CreditoVendaErp | null> {
  const aPrazo = valorDeCredito(r);
  if (!clienteId || dec(aPrazo).isZero()) return null;
  return creditoParaVenda(tx, clienteId, aPrazo, { travar });
}

/**
 * O aviso do limite de crédito (F4-B24): na prévia, o que o Finalizar vai fazer (recusar, ou pedir a confirmação de
 * quem pode); depois do Finalizar com a confirmação, o registro da passagem. Nulo quando cabe.
 */
export function avisoLimiteCredito(
  /** O crédito como a sessão o vê (`creditoVisivel`): sem `contas_receber.ver`, a frase não cita o saldo. */
  credito: CreditoVendaErp | null,
  momento: 'finalizar' | 'previa',
  podeLiberar: boolean,
): AvisoFinalizarVenda | null {
  if (!credito?.motivo) return null;
  const texto = textoLimiteCredito(credito);
  return {
    codigo: 'limite_credito',
    mensagem:
      momento === 'finalizar'
        ? `${texto}. A venda foi finalizada com a sua confirmação; confira antes de entregar a mercadoria.`
        : podeLiberar
          ? `${texto}. Para finalizar, confirme "Vender assim mesmo" (você pode alterar o crédito do cliente).`
          : `${texto}. A venda não finaliza assim: mude a forma de pagamento ou peça a quem pode alterar o crédito do cliente.`,
  };
}

/** Quem passa do limite de crédito na venda do ERP: `pessoas.editar_credito` (o Master tem todas). */
export const podeLiberarLimite = (sessao: Pick<SessaoErp, 'permissoes'>) =>
  sessao.permissoes.has('pessoas.editar_credito');

/** Quem vê o a receber do cliente (o saldo em aberto, o reservado, o atraso) no crédito da venda do ERP (D306). */
export const veReceberDoCliente = (sessao: Pick<SessaoErp, 'permissoes'>) =>
  sessao.permissoes.has('contas_receber.ver');

/** `POST /vendas/:id/finalizar` (o topo do módulo). */
export async function finalizarVendaErp(
  tx: DbEmpresa,
  ctx: ContextoRascunho,
  sessao: SessaoErp,
  vendaId: string,
  dados: FinalizarVenda,
): Promise<ResultadoFinalizar> {
  const v = await travarVenda(tx, vendaId);
  if (!v || !(sessao.lojas === null || sessao.lojas.includes(v.lojaId)))
    throw ErroApi.naoEncontrado('Venda não encontrada.');
  if (v.canal !== 'erp') throw regra('Só a venda do ERP se finaliza por aqui: a do caixa chega finalizada.');
  garantirDonoOuEditar(sessao, v.operadorId);
  // O segundo clique (a trava da linha põe os dois Finalizar em fila): a venda já finalizada volta como está.
  if (v.status === 'finalizada') return { jaFinalizada: true, avisos: [] };
  if (v.status !== 'rascunho') throw regra('Esta venda foi cancelada: não se finaliza mais.');
  if (v.versao !== dados.versao) await conflitoVersao(tx, v);

  const r = await gravarConteudo(tx, vendaId, sessao, dados);
  const cfg = await lerConfiguracoes(tx, [...CHAVES], v.lojaId);

  // As recusas, antes de qualquer lançamento (a transação volta inteira de qualquer jeito).
  if (!r.linhas.length) throw regra('Inclua ao menos um item antes de finalizar.', { codigo: 'sem_itens' });
  const pago = r.pagamentos.reduce((s, p) => s.plus(dec(p.valor)), dec(0));
  if (!pago.eq(dec(r.calc.total)))
    throw regra(
      `Os pagamentos somam ${reais(decTexto(pago, 2))} e o total da venda é ${reais(r.calc.total)}: ajuste os pagamentos (a venda do ERP não tem troco).`,
      { codigo: 'pagamentos_diferentes_do_total', pago: decTexto(pago, 2), total: r.calc.total },
    );
  if (cfg.get('pdv.forca_escolha_vendedor') === true && !dados.vendedorId)
    throw regra('Escolha o vendedor antes de finalizar.', { codigo: 'vendedor_obrigatorio' });
  if (cfg.get('vendas.exige_tipo_frete') === true && !dados.complementos.freteModalidade)
    throw regra('Informe a modalidade do frete (aba Complementos) antes de finalizar.', {
      codigo: 'frete_obrigatorio',
    });
  const exigePessoa = r.pagamentos.find((p) => p.forma.exige_pessoa === true || p.forma.a_prazo === true);
  if (exigePessoa && !dados.clienteId)
    throw regra(
      `A forma ${exigePessoa.forma.descricao as string} exige o cliente: escolha o cliente da venda.`,
      {
        codigo: 'forma_exige_cliente',
        pagamento: exigePessoa.sequencia,
      },
    );
  // F4-B24 (F4-Q11 = D304): o limite de crédito bloqueia; quem tem `pessoas.editar_credito` passa com a confirmação.
  const credito = await creditoDaVendaErp(tx, dados.clienteId, r, true);
  const podeLiberar = podeLiberarLimite(sessao);
  const limiteConfirmado = credito?.motivo != null;
  // O 422 e o aviso com o crédito que a sessão pode ver (sem `contas_receber.ver`, sem o saldo e o atraso, D306).
  const creditoDaSessao = credito && creditoVisivel(credito, veReceberDoCliente(sessao));
  if (creditoDaSessao?.motivo && !(dados.confirmarLimite && podeLiberar))
    throw regra(
      `${textoLimiteCredito(creditoDaSessao)}. ${
        podeLiberar
          ? 'Para finalizar assim mesmo, confirme "Vender assim mesmo".'
          : 'Mude a forma de pagamento ou peça a quem pode alterar o crédito do cliente.'
      }`,
      { codigo: 'limite_credito_excedido', credito: creditoDaSessao, podeLiberar },
    );

  // As linhas vivas como o banco as tem (a ficha técnica não é gravada no item: é calculada aqui, F3-B56).
  const vivas = await lerLinhasVivas(tx, vendaId);
  const complementosCad = await lerComplementosCadastro(
    tx,
    vivas.complementos.flatMap((c) => (c.complemento_id ? [c.complemento_id] : [])),
  );
  const vinculadosProduzidos = [...complementosCad.values()].flatMap((c) =>
    c.produtoId && c.tipoVinculado === 'produzido' ? [c.produtoId] : [],
  );
  const fichas = await lerFichas(tx, [
    ...vivas.itens.filter((i) => i.tipo === 'produzido').map((i) => i.produto_id),
    ...vinculadosProduzidos,
  ]);
  const comoComponentes = (lista: ReturnType<typeof componentesDaFicha>) =>
    lista.map((c) => ({ produto_id: c.produtoId, variacao_id: c.variacaoId, quantidade: c.quantidade }));
  const itens: (ItemMovimentoVenda & { valor_liquido: string; lote_id: string | null })[] = vivas.itens.map(
    (i) => ({
      id: i.id,
      produto_id: i.produto_id,
      variacao_id: i.variacao_id,
      codigo_barras_id: i.codigo_barras_id,
      quantidade: i.quantidade,
      preco_unitario: i.preco_unitario,
      valor_liquido: i.valor_liquido,
      lote_id: i.lote_id,
      cancelado: false,
      componentes_estoque: comoComponentes(
        componentesDaFicha({
          tipoProduto: i.tipo,
          quantidade: i.quantidade,
          ficha: fichas.get(i.produto_id),
          doCombo: i.kit_grupo_id !== null,
        }),
      ),
    }),
  );
  const porId = new Map(itens.map((i) => [i.id, i]));
  const linhasComplemento = vivas.complementos.map((c) => {
    const cad = c.complemento_id ? complementosCad.get(c.complemento_id) : undefined;
    const item = porId.get(c.item_venda_id)!;
    return {
      c,
      cad,
      linha: {
        id: c.id,
        quantidade: c.quantidade,
        componentes_estoque:
          cad?.produtoId && cad.tipoVinculado === 'produzido'
            ? comoComponentes(
                componentesDaFichaComplemento({
                  quantidadeItem: item.quantidade,
                  quantidadeComplemento: c.quantidade,
                  baixaEstoque: cad.baixaEstoque,
                  quantidadeBaixa: cad.quantidadeBaixa,
                  fichaVinculado: fichas.get(cad.produtoId),
                }),
              )
            : [],
      },
    };
  });

  // O "hoje" do vencimento do lote no fuso da loja (a conta da gravação, decisão 288; o `now()` é o da transação, o
  // mesmo da recusa do lote escolhido em `gravarConteudo`).
  const { rows: loja } = await tx.execute<{ estoque_id: string; hoje: string }>(
    sql`select estoque_id::text, (now() at time zone fuso_horario)::date::text as hoje from lojas where id = ${v.lojaId}`,
  );
  const estoqueId = loja[0]!.estoque_id;
  const cad = await lerCadastrosEstoque(tx, {
    produtoIds: [
      ...itens.flatMap((i) => [i.produto_id, ...i.componentes_estoque.map((x) => x.produto_id)]),
      ...linhasComplemento.flatMap(({ cad: c, linha }) => [
        ...(c?.produtoId ? [c.produtoId] : []),
        ...linha.componentes_estoque.map((x) => x.produto_id),
      ]),
    ],
    codigoBarrasIds: itens.flatMap((i) => (i.codigo_barras_id ? [i.codigo_barras_id] : [])),
    estoqueIds: [estoqueId],
  });
  // A venda do ERP baixa sempre pela regra da v2 (o complemento com baixa), F3-B57.
  const complementos: ComplementoDaVenda[] = linhasComplemento.map(({ c, cad: cc, linha }) => ({
    linha,
    itemId: c.item_venda_id,
    baixa: baixaDoComplemento(2, porId.get(c.item_venda_id)!, linha, cc, cad),
  }));

  const agora = new Date();
  const doc = await lancarDocumento(
    tx,
    montarMovimentos(
      {
        estoqueId,
        lojaId: v.lojaId,
        usuarioId: sessao.usuarioId,
        terminalId: null,
        eventoId: null,
        tipoVenda: 'VENDA_ERP',
        vendaId,
        dataMovimento: agora,
        pessoaId: dados.clienteId,
        baixaInterna: false,
      },
      cad,
      {
        itens,
        // O lote escolhido e conferido na gravação (`lote_id`); sem ele, o FEFO do motor só com os lotes vendáveis.
        loteDoMovimento: (item) => porId.get(item.id)?.lote_id ?? null,
        complementos,
        // Os cascos (troca de vazios, comodato) são do balcão: a venda do ERP não mexe em vasilhame.
        vasilhames: [],
      },
    ),
    // D290 (A), decisão 298: a saída sem lote (o item, a ficha técnica e o componente do combo) não baixa o lote
    // vencido, inativo nem excluído; a venda do caixa e os outros documentos seguem com o FEFO de todo lote com saldo.
    { inicioDocumento: agora, fefoLotesVendaveis: { hoje: loja[0]!.hoje } },
  );
  const compensacoes = await compensarDefinir(tx, doc.movimentos);

  // D109: o saldo final de cada linha, depois das compensações.
  const finais = new Map<string, MovimentoDoDocumento>();
  for (const m of [...doc.movimentos, ...compensacoes]) {
    const l = m.linha;
    finais.set(`${l.estoqueId}|${l.produtoId}|${l.variacaoId ?? ''}|${l.tipoEstoqueId}`, m);
  }
  const negativos = [...finais.values()].filter((m) => dec(m.saldoPosterior).lt(0));
  if (negativos.length && cfg.get('vendas.valida_estoque') === true) {
    const nomes = new Map([...cad.produtos.values()].map((p) => [p.id, p.nome]));
    const itensFalta = await faltasDeEstoque(tx, [...doc.movimentos, ...compensacoes], nomes);
    throw regra(
      `Sem estoque para finalizar: ${itensFalta.map((f) => `${f.produto} (faltam ${Number(f.falta).toLocaleString('pt-BR')})`).join(', ')}. Ajuste a venda ou lance a entrada.`.slice(
        0,
        1000,
      ),
      { codigo: 'sem_estoque', itens: itensFalta },
    );
  }
  for (const m of negativos) {
    const l = m.linha;
    const produto = cad.produtos.get(l.produtoId)!;
    await gravarAlerta(tx, {
      tipo: ALERTA_ESTOQUE_NEGATIVO,
      severidade: 'aviso',
      titulo: `Estoque negativo: ${produto.nome}`.slice(0, 150),
      mensagem: `O saldo ficou em ${Number(m.saldoPosterior).toLocaleString('pt-BR')} ${produto.sigla} depois de uma venda do ERP. Confira a contagem ou lance a entrada que falta.`,
      lojaId: v.lojaId,
      entidade: 'produtos',
      registroId: l.produtoId,
      dados: {
        estoque_id: l.estoqueId,
        produto_id: l.produtoId,
        variacao_id: l.variacaoId,
        tipo_estoque_id: l.tipoEstoqueId,
        saldo: m.saldoPosterior,
        venda_id: vendaId,
      },
      chaveDeduplicacao: `estoque_negativo:${l.estoqueId}:${l.produtoId}:${l.variacaoId ?? ''}`,
    });
  }

  // Custo e comissão prevista nas linhas, com a venda ainda aberta.
  const custos = custoDosItens(
    itens,
    cad,
    doc.custoPorItem,
    custoDosComplementos(complementos, cad, doc.custoPorItem),
  );
  let comissao: DadosComissaoVenda | null = null;
  if (dados.vendedorId) {
    const { rows: vendedores } = await tx.execute<{ id: string; comissao_pct: string }>(sql`
      select id::text, comissao_pct::text from usuarios
       where id = ${dados.vendedorId} and excluido_em is null and vendedor`);
    const produtos = [...new Set(itens.map((i) => i.produto_id))];
    const { rows: pcts } = await tx.execute<{ id: string; comissao_pct: string | null }>(sql`
      select id::text, comissao_pct::text from produtos where id = any(${`{${produtos.join(',')}}`}::uuid[])`);
    comissao = {
      produtos: new Map(pcts.map((p) => [p.id, p.comissao_pct])),
      vendedores: new Map(vendedores.map((u) => [u.id, { comissaoPct: u.comissao_pct }])),
      consumoInterno: false,
    };
  }
  const comissoes = comissoesDosItens(
    itens,
    itens.map(() => dados.vendedorId),
    comissao,
  );
  for (const [n, item] of itens.entries()) {
    await tx.execute(sql`
      update itens_venda set custo_unitario = ${custos.unitarios[n] ?? null},
             comissao_pct = ${comissoes[n]!.comissaoPct}, valor_comissao = ${comissoes[n]!.valorComissao}
       where id = ${item.id}`);
  }

  // F3-Q41 (A): os pagamentos vivos aprovados e as parcelas gravadas (as contas a receber, do financeiro abaixo).
  await tx.execute(sql`
    update pagamentos_venda set status = 'aprovado'
     where venda_id = ${vendaId} and excluido_em is null`);
  const { rows: diaRows } = await tx.execute<{ dia: string }>(sql`
    select ${diaOperacionalDe(sql`${agora.toISOString()}::timestamptz`)}::text as dia from lojas l where l.id = ${v.lojaId}`);
  const dia = diaRows[0]!.dia;
  if (cfg.get('vendas.gera_datas_parcelamento') !== false) {
    const semDatas = r.pagamentos.filter((p) => p.forma.a_prazo === true && p.vencimentos.length === 0);
    for (const p of semDatas) {
      const { rows: pg } = await tx.execute<{ id: string }>(sql`
        select id::text from pagamentos_venda
         where venda_id = ${vendaId} and sequencia = ${p.sequencia} and excluido_em is null`);
      for (const pa of parcelasMensais(dia, p.valor, p.parcelas)) {
        const parcela = { vencimento: pa.vencimento, valor: pa.valor, excluidoEm: null };
        await tx
          .insert(parcelasVenda)
          .values({ pagamentoVendaId: pg[0]!.id, numero: pa.numero, ...parcela })
          .onConflictDoUpdate({
            target: [parcelasVenda.pagamentoVendaId, parcelasVenda.numero],
            set: parcela,
          });
      }
    }
  }

  // O cabeçalho por último: daqui em diante a venda é documento fechado (0012, 0035).
  await tx.execute(sql`
    update vendas set status = 'finalizada', finalizada_em = ${agora.toISOString()}::timestamptz,
           dia_operacional = ${dia}::date, custo_total = ${custos.total}, atualizado_por_id = ${sessao.usuarioId}
     where id = ${vendaId}`);

  // F4-B15b (ERP 14.10): o financeiro pelo mesmo gerador do caixa, sempre por venda (a venda do ERP não tem sessão; o
  // dinheiro vai à "Caixa – loja"). A pendência recusa com 422 e a transação inteira volta: a venda não finaliza sem o
  // financeiro (ao contrário do caixa, aqui quem finaliza está olhando e corrige o cadastro antes).
  const financeiro = await aplicarFinanceiroDaVenda(tx, vendaId, {
    canal: 'erp',
    origem: ctx.origem,
    inconsistente: false,
    alertar: false,
  });
  if (financeiro.situacao === 'pendente')
    throw regra(
      `O financeiro da venda não pode ser gerado: ${[...new Set(financeiro.pendencias.map((p) => p.mensagem))].join(' ')} Corrija o cadastro e finalize de novo.`.slice(
        0,
        1000,
      ),
      { codigo: 'financeiro_pendente', pendencias: financeiro.pendencias },
    );

  // MD 3.5.4: a relevância `compra` é da loja da venda e desce a todos os caixas dela (a 7300001 já está presa).
  const relevancia = dados.clienteId
    ? await relevanciaCompraNaLoja(tx, v.lojaId, dados.clienteId, agora.toISOString())
    : null;

  // SYNC 14.3: o saldo acima do limite depois das contas desta venda (só com a confirmação) abre o alerta `info`.
  const alertaLimite =
    financeiro.situacao === 'gerado'
      ? await alertarLimiteCreditoExcedido(tx, {
          vendaId,
          numeroExibicao: v.numeroExibicao,
          lojaId: v.lojaId,
          numeroCaixa: 0,
          terminalId: null,
          liberada: limiteConfirmado,
        })
      : false;

  const avisos: AvisoFinalizarVenda[] = [];
  const aviso = limiteConfirmado ? avisoLimiteCredito(creditoDaSessao, 'finalizar', true) : null;
  if (aviso) avisos.push(aviso);
  if (credito && limiteConfirmado)
    await ctx.auditoria.registrar(tx, ctx.origem, {
      acao: 'liberacao',
      entidade: 'vendas',
      registroId: vendaId,
      lojaId: v.lojaId,
      localizacao: `${LOCALIZACAO_VENDAS} › Vender assim mesmo`,
      descricao:
        `Venda ${v.numeroExibicao} finalizada acima do limite de crédito: ${textoLimiteCredito(credito)}`.slice(
          0,
          500,
        ),
      antes: null,
      depois: {
        acao: 'limite_credito',
        pessoa_id: credito.pessoaId,
        motivo: credito.motivo,
        limite: credito.limite,
        saldo_aberto: credito.saldoAberto,
        reservado: credito.reservado,
        disponivel: credito.disponivel,
        a_prazo: credito.aPrazo,
        atraso: credito.atraso,
        alerta: alertaLimite,
      },
    });

  await ctx.auditoria.registrar(tx, ctx.origem, {
    acao: 'efetivar',
    entidade: 'vendas',
    registroId: vendaId,
    lojaId: v.lojaId,
    localizacao: LOCALIZACAO_VENDAS,
    descricao: `Venda ${v.numeroExibicao} finalizada no ERP: ${reais(r.calc.total)}`,
    antes: { status: 'rascunho' },
    depois: {
      status: 'finalizada',
      dia_operacional: dia,
      custo_total: custos.total,
      estoque_negativo: negativos.length,
      avisos: avisos.map((a) => a.codigo),
      ...(relevancia ? { relevancia_compra: relevancia } : {}),
      ...resumoFinanceiroDaVenda(financeiro),
      ...resumoAuditoria(r, dados),
    },
  });
  return { jaFinalizada: false, avisos };
}
