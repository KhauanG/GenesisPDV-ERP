/**
 * O estorno **gravado** (Fase 4, F4-B17; ERP 14.10; SYNC 10.4; plano da Fase 4 › F4-B17; README da API › decisão
 * 325): o cancelamento da venda (o `venda.cancelada` do caixa, o cancelamento pelo ERP e o retroativo do F4-B19 pelo
 * mesmo caminho), a devolução pelo ERP, a troca em dinheiro no caixa e o resgate do vale em dinheiro. O mesmo padrão do
 * financeiro da venda e do caixa (`aplicar.ts`, `aplicar-caixa.ts`):
 *
 * - **A chave** `financeiro.integracao_ligada` desligada: nada, nem leitura do resto.
 * - **O savepoint** próprio (`financeiro_estorno`, `financeiro_devolucao`): a recusa do núcleo (uma conta que já existe
 *   com outro conteúdo, um gatilho do banco) desfaz só o financeiro, e o cancelamento, a troca ou o resgate ficam; o
 *   resultado vira pendência (`nucleo_recusou`). O erro que não é de dado propaga.
 * - **Pendente**: nada lançado, e o `FINANCEIRO_PENDENTE` (crítico) aberto: o do cancelamento da venda
 *   (`financeiro_pendente_estorno:<venda>`, `entidade = 'vendas'`) e o da troca ou do resgate na sessão da gaveta
 *   (`financeiro_pendente_movimento:<movimento do caixa>`, como a sangria, F4-B16). Fecha sozinho quando uma aplicação
 *   seguinte (o retroativo) lança. No ERP, quem está na tela corrige o cadastro: a pendência volta como 422
 *   (`financeiro_pendente`) e a transação inteira volta, como na finalização da venda do ERP.
 * - **Idempotente**: o gerador lê o estado de agora (a baixa já estornada e a parcela já cancelada não voltam), o
 *   documento novo pela chave de origem do núcleo, e o movimento da devolução por (`devolucao`, o documento que move o
 *   dinheiro, `saida`): a troca, o `movimento_vale` do resgate, a devolução do ERP (nunca a venda: duas devoluções da
 *   mesma venda são dois movimentos).
 * - **Travas**: o crédito do cliente (a caderneta cancelada ou abatida) exige a 7300001, que o push e o ERP já pegaram.
 */
import {
  ALERTA_FINANCEIRO_PENDENTE,
  CHAVE_CONTA_DESTINO_SANGRIA,
  CHAVE_INTEGRACAO_LIGADA,
  dec,
  decTexto,
  FORMAS_DEVOLUCAO_CANCELAMENTO,
  type FormaDevolucaoCancelamento,
} from '@genesis/shared';
import { sql } from 'drizzle-orm';
import { AuditoriaService, type OrigemAcao } from '../../auditoria/auditoria.service.js';
import { ErroApi } from '../../comum/erros.js';
import { diaNaLoja, lerHojeNaLoja } from '../../comum/fuso.js';
import { lerConfiguracao } from '../../configuracoes/valores.js';
import { gravarAlerta } from '../../sync/handlers/comum.js';
import type { DbEmpresa } from '../../tenancy/tenancy.js';
import { baixarParcela, estornarBaixa } from '../baixas.js';
import { INTEGRACAO_FINANCEIRA, reais, type DepsFinanceiro } from '../comum.js';
import { gravarMovimento, lancarMovimento } from '../contas-correntes.js';
import { recalcularCreditoPessoas } from '../credito-pessoas.js';
import { cancelarConta, cancelarParcela, criarConta } from '../lancamentos.js';
import {
  alertarSessao,
  chaveFinanceiroPendenteMovimento,
  consolidacaoDaLoja,
  fecharPendente,
} from './aplicar-caixa.js';
import {
  chaveFinanceiroPendente,
  lerCaixaLoja,
  lerFormas,
  lerPlanoGorjetas,
  recusaDeDado,
} from './aplicar.js';
import {
  estornoDaVenda,
  type AnotacaoEstorno,
  type ContaDoEstorno,
  type PagamentoDoEstorno,
  type PendenciaEstorno,
} from './estornos.js';
import { lerPlanoCreditos } from './recebimento-crediario.js';
import type { ContaCorrenteDoFinanceiro, PlanoDoFinanceiro } from './venda.js';

const minusculo = (v: string) => v.toLowerCase();
const listaUuid = (ids: readonly string[]) => `{${[...new Set(ids.map(minusculo))].join(',')}}`;
const dois = (n: number) => String(n).padStart(2, '0');

const deps = (origem: OrigemAcao, creditoAdiado?: Set<string>): DepsFinanceiro => ({
  auditoria: new AuditoriaService(),
  origem,
  integracao: INTEGRACAO_FINANCEIRA,
  ...(creditoAdiado ? { creditoAdiado } : {}),
});

const ligada = async (tx: DbEmpresa) =>
  (await lerConfiguracao<boolean>(tx, CHAVE_INTEGRACAO_LIGADA)) === true;

/** A chave de deduplicação do `FINANCEIRO_PENDENTE` do estorno da venda cancelada. */
export const chaveFinanceiroPendenteEstorno = (vendaId: string) =>
  `financeiro_pendente_estorno:${minusculo(vendaId)}`;

/** O plano "Devoluções de vendas" (`devolucoes_vendas`, receita dedutora 1.01.004); `null` = excluído. */
export async function lerPlanoDevolucoes(tx: DbEmpresa): Promise<PlanoDoFinanceiro | null> {
  const { rows } = await tx.execute<{ id: string; ativo: boolean; natureza: string }>(sql`
    select id, ativo, natureza from planos_contas
     where chave_sistema = 'devolucoes_vendas' and excluido_em is null`);
  const plano = rows[0];
  return plano ? { id: plano.id, ativo: plano.ativo, analitica: plano.natureza === 'analitica' } : null;
}

/**
 * A conta de onde sai o dinheiro devolvido pelo escritório (o `dinheiro_cofre` do cancelamento e o dinheiro da devolução
 * pelo ERP): a conta de destino da sangria da loja (o cofre, `financeiro.conta_destino_sangria`) e, sem ela, a "Caixa –
 * loja". `null` = a loja não tem nenhuma das duas.
 */
export async function lerContaDoCofre(
  tx: DbEmpresa,
  lojaId: string,
): Promise<ContaCorrenteDoFinanceiro | null> {
  const destinoId = await lerConfiguracao<string>(tx, CHAVE_CONTA_DESTINO_SANGRIA, lojaId);
  if (destinoId) {
    const { rows } = await tx.execute<{ id: string; ativa: boolean }>(sql`
      select id, ativa from contas_correntes where id = ${minusculo(destinoId)} and excluido_em is null`);
    if (rows[0]) return { id: rows[0].id, ativa: rows[0].ativa };
  }
  return lerCaixaLoja(tx, lojaId);
}

/** Uma conta corrente pelo id (a escolhida no modal do ERP); `null` = não existe. */
async function lerContaCorrente(tx: DbEmpresa, id: string): Promise<ContaCorrenteDoFinanceiro | null> {
  const { rows } = await tx.execute<{ id: string; ativa: boolean }>(sql`
    select id, ativa from contas_correntes where id = ${minusculo(id)} and excluido_em is null`);
  return rows[0] ? { id: rows[0].id, ativa: rows[0].ativa } : null;
}

/**
 * A conta de onde sai o dinheiro devolvido pelo escritório: a escolhida no modal (já conferida pela rota: ativa, visível
 * e da loja ou da empresa, D311) ou, sem ela, a padrão (`lerContaDoCofre`).
 */
export async function lerContaDaDevolucao(
  tx: DbEmpresa,
  lojaId: string,
  escolhidaId: string | null | undefined,
): Promise<ContaCorrenteDoFinanceiro | null> {
  return escolhidaId ? lerContaCorrente(tx, escolhidaId) : lerContaDoCofre(tx, lojaId);
}

/**
 * A conta corrente do PIX: a de uma forma PIX que vale na loja da venda (uma linha viva de `formas_pagamento_lojas` da
 * loja ou de "todas", o filtro da venda do ERP) e cuja conta é da loja ou da empresa (D311), preferindo a forma que pagou a venda, depois a conta ativa e a
 * forma ativa. `null` = a loja não tem nenhuma (a pendência `conta_corrente_ausente`).
 */
async function lerContaDoPix(
  tx: DbEmpresa,
  vendaId: string,
  lojaId: string,
): Promise<ContaCorrenteDoFinanceiro | null> {
  const { rows } = await tx.execute<{ id: string; ativa: boolean }>(sql`
    select cc.id, cc.ativa
      from formas_pagamento f join contas_correntes cc on cc.id = f.conta_corrente_id and cc.excluido_em is null
     where f.tipo_forma = 'pix' and f.excluido_em is null
       and (cc.loja_id is null or cc.loja_id = ${lojaId})
       and exists (select 1 from formas_pagamento_lojas fl
                    where fl.forma_pagamento_id = f.id and fl.excluido_em is null
                      and (fl.loja_id is null or fl.loja_id = ${lojaId}))
     order by exists (select 1 from pagamentos_venda pv
                       where pv.venda_id = ${vendaId} and pv.forma_pagamento_id = f.id) desc,
              cc.ativa desc, f.ativa desc, f.id
     limit 1`);
  return rows[0] ? { id: rows[0].id, ativa: rows[0].ativa } : null;
}

// ---------------------------------------------------------------------------------------------------------------
// O estorno da venda cancelada

export interface OpcoesEstornoVenda {
  /** Quem chama: o `venda.cancelada` do caixa, o cancelamento pelo ERP ou o retroativo (F4-B19). */
  canal: 'pdv' | 'erp' | 'retroativo';
  origem: OrigemAcao;
  /**
   * O `estorno` de cada pagamento, pelo id em minúsculas (o payload do caixa). Ausente: lido da auditoria do
   * cancelamento (o retroativo).
   */
  estornos?: ReadonlyMap<string, string>;
  /** A forma de devolução do cancelamento pelo ERP; ausente no ERP/retroativo: a gravada na auditoria. */
  formaDevolucao?: FormaDevolucaoCancelamento | null;
  /**
   * A conta corrente escolhida no modal para o `dinheiro_cofre` (`null` = a padrão, `lerContaDoCofre`); ausente no
   * retroativo: a gravada na auditoria (`conta_corrente_devolucao_id`).
   */
  contaDevolucaoId?: string | null;
  /** A sessão do cancelamento no caixa (o dia do estorno é o dia operacional dela); sem ela, hoje na loja. */
  sessaoCancelamentoId?: string | null;
  /** O crédito das pessoas refeito no fim do lote (o retroativo, F4-B19; `OpcoesFinanceiroVenda.creditoAdiado`). */
  creditoAdiado?: Set<string>;
}

export type ResultadoEstornoVenda =
  | { situacao: 'desligada' }
  | {
      situacao: 'gerado';
      baixasEstornadas: number;
      contasCanceladas: number;
      /** Os documentos novos (o `estorno_venda`, a conta a pagar à adquirente), criados agora ou já existentes. */
      contas: { id: string; codigo: number; criada: boolean }[];
      anotacoes: AnotacaoEstorno[];
      pendenteFechado: boolean;
    }
  | {
      situacao: 'pendente';
      pendencias: (PendenciaEstorno | { motivo: 'nucleo_recusou'; mensagem: string; codigo: string })[];
      anotacoes: AnotacaoEstorno[];
      alertaNovo: boolean;
    };

/** O resumo para o resultado do evento e a auditoria do cancelamento (vazio com a chave desligada). */
export function resumoEstornoDaVenda(r: ResultadoEstornoVenda): { financeiro?: Record<string, unknown> } {
  if (r.situacao === 'desligada') return {};
  if (r.situacao === 'pendente')
    return { financeiro: { pendente: true, motivos: [...new Set(r.pendencias.map((p) => p.motivo))] } };
  return {
    financeiro: {
      ...(r.baixasEstornadas ? { baixas_estornadas: r.baixasEstornadas } : {}),
      ...(r.contasCanceladas ? { contas_canceladas: r.contasCanceladas } : {}),
      ...(r.contas.length ? { contas: r.contas.map((c) => c.id) } : {}),
      ...(r.anotacoes.length ? { anotacoes: [...new Set(r.anotacoes.map((a) => a.tipo))] } : {}),
      ...(r.pendenteFechado ? { pendente_fechado: true } : {}),
    },
  };
}

/**
 * O que o cancelamento gravou na auditoria: o `estorno` de cada pagamento e a sessão do cancelamento (caixa) ou a forma
 * de devolução e a conta escolhida para o dinheiro (ERP).
 */
async function lerCancelamentoGravado(
  tx: DbEmpresa,
  vendaId: string,
  origem: string | null,
): Promise<{
  estornos: Map<string, string>;
  forma: FormaDevolucaoCancelamento | null;
  conta: string | null;
  sessao: string | null;
}> {
  const { rows } = await tx.execute<{
    estornos: { pagamento_venda_id: string; estorno: string }[] | null;
    forma: string | null;
    conta: string | null;
    sessao: string | null;
  }>(sql`
    select a.depois -> 'estornos' as estornos, a.depois ->> 'sessao_caixa_cancelamento_id' as sessao,
           coalesce(a.depois -> 'pendente_fase_4' ->> 'conta_corrente_devolucao_id',
                    a.depois ->> 'conta_corrente_devolucao_id') as conta,
           coalesce(a.depois -> 'pendente_fase_4' ->> 'forma_devolucao', a.depois ->> 'forma_devolucao') as forma
      from auditoria a
     where a.entidade = 'vendas' and a.registro_id = ${vendaId} and a.acao = 'cancelar'
       and a.origem = ${origem ?? 'pdv'}
       and not coalesce(a.depois @> '{"cancelamento_duplo": true}'::jsonb, false)
     order by a.ocorrido_em desc, a.id desc
     limit 1`);
  const r = rows[0];
  const estornos = new Map((r?.estornos ?? []).map((e) => [minusculo(e.pagamento_venda_id), e.estorno]));
  const forma =
    r?.forma && (FORMAS_DEVOLUCAO_CANCELAMENTO as readonly string[]).includes(r.forma)
      ? (r.forma as FormaDevolucaoCancelamento)
      : null;
  return { estornos, forma, conta: r?.conta ?? null, sessao: r?.sessao ?? null };
}

/** A venda cancelada lida e o estorno esperado dela (`planejarEstornoDaVenda`). */
export interface EstornoPlanejado {
  id: string;
  v: { id: string; numero_exibicao: string; loja_id: string };
  resultado: ReturnType<typeof estornoDaVenda>;
  /** O cancelamento pelo ERP na tela: a pendência volta como 422. */
  recusaNaTela: boolean;
}

/**
 * Lê o que o gerador do estorno pede (a venda, o efeito de cada pagamento, as contas com as baixas válidas, a forma de
 * devolução, o dia) e chama o gerador, sem gravar nem travar: a aplicação (`aplicarEstornoDaVenda`) e o conferir do
 * F4-B19b, que lê numa transação só leitura.
 */
export async function planejarEstornoDaVenda(
  tx: DbEmpresa,
  vendaId: string,
  opcoes: Pick<
    OpcoesEstornoVenda,
    'canal' | 'estornos' | 'formaDevolucao' | 'contaDevolucaoId' | 'sessaoCancelamentoId'
  >,
): Promise<EstornoPlanejado> {
  const id = minusculo(vendaId);
  const { rows: vendas } = await tx.execute<{
    id: string;
    numero_exibicao: string;
    loja_id: string;
    canal: string;
    sessao_caixa_id: string | null;
    cancelamento_origem: string | null;
    sessao_com_financeiro: boolean;
    venda_com_financeiro_pendente: boolean;
    dia_cancelamento: string;
  }>(sql`
    select v.id, v.numero_exibicao, v.loja_id, v.canal, v.sessao_caixa_id, v.cancelamento_origem,
           ${diaNaLoja(sql`coalesce(v.cancelada_em, now())`, sql`v.loja_id`)}::text as dia_cancelamento,
           (s.id is not null and (s.status <> 'fechada'
              or exists (select 1 from contas_financeiras c
                          where c.origem = 'sessao_caixa' and c.origem_id = s.id and c.excluido_em is null)
              or exists (select 1 from alertas a
                          where a.tipo = ${ALERTA_FINANCEIRO_PENDENTE} and a.resolvido_em is null
                            and a.excluido_em is null
                            and a.chave_deduplicacao = 'financeiro_pendente_sessao:' || s.id::text)))
             as sessao_com_financeiro,
           exists (select 1 from alertas a
                    where a.tipo = ${ALERTA_FINANCEIRO_PENDENTE} and a.resolvido_em is null and a.excluido_em is null
                      and a.chave_deduplicacao = ${chaveFinanceiroPendente(id)}) as venda_com_financeiro_pendente
      from vendas v left join sessoes_caixa s on s.id = v.sessao_caixa_id
     where v.id = ${id}`);
  const v = vendas[0];
  if (!v) throw new Error(`Estorno da venda: venda ${id} não existe`);

  // As regras do ERP valem também no retroativo de um cancelamento do ERP; o 422, só na tela do ERP (o retroativo abre o
  // `FINANCEIRO_PENDENTE`, como o caixa).
  const erp = opcoes.canal === 'erp' || (opcoes.canal === 'retroativo' && v.cancelamento_origem === 'erp');
  const recusaNaTela = opcoes.canal === 'erp';
  // O efeito de cada pagamento: do chamador (o payload do caixa, a forma escolhida no ERP) ou, no retroativo, da
  // auditoria do cancelamento.
  // A sessão do cancelamento no caixa dá o dia dos documentos (o retroativo relê a do cancelamento gravado, para o
  // documento sair igual e o `criarConta` reconhecer o que já existe).
  const doChamador = erp
    ? opcoes.formaDevolucao !== undefined
    : opcoes.estornos !== undefined && opcoes.sessaoCancelamentoId !== undefined;
  const gravado = doChamador ? null : await lerCancelamentoGravado(tx, id, erp ? 'erp' : 'pdv');
  const estornos = opcoes.estornos ?? gravado?.estornos ?? new Map<string, string>();
  const formaDevolucao = erp
    ? opcoes.formaDevolucao !== undefined
      ? opcoes.formaDevolucao
      : (gravado?.forma ?? null)
    : null;
  const contaDevolucaoId =
    opcoes.contaDevolucaoId !== undefined ? opcoes.contaDevolucaoId : (gravado?.conta ?? null);

  const { rows: pagamentosLidos } = await tx.execute<{
    id: string;
    forma_pagamento_id: string;
    descricao_forma: string;
    tipo_forma: string;
    valor: string;
    troco: string;
    valor_taxa_servico: string;
    lanca_quitada: boolean;
    status: string;
    vale_cancelado: boolean;
  }>(sql`
    select pv.id, pv.forma_pagamento_id, pv.descricao_forma, pv.tipo_forma, pv.valor::text as valor,
           pv.troco::text as troco, pv.valor_taxa_servico::text as valor_taxa_servico, pv.lanca_quitada, pv.status,
           coalesce(vl.cancelado_em is not null, false) as vale_cancelado
      from pagamentos_venda pv left join vales vl on vl.id = pv.vale_id
     where pv.venda_id = ${id} and pv.excluido_em is null and pv.status = 'estornado'
     order by pv.sequencia`);
  const pagamentos: PagamentoDoEstorno[] = pagamentosLidos.map((r) => ({
    id: r.id,
    formaPagamentoId: r.forma_pagamento_id,
    descricaoForma: r.descricao_forma,
    tipoForma: r.tipo_forma,
    valor: r.valor,
    troco: r.troco,
    valorTaxaServico: r.valor_taxa_servico,
    lancaQuitada: r.lanca_quitada,
    estorno: estornos.get(minusculo(r.id)) ?? null,
    valeCancelado: r.vale_cancelado,
  }));
  const idsPagamentos = pagamentos.map((p) => p.id);

  // As contas da venda: pela parcela do pagamento (a religada do "Cancelar e refazer" vem com a venda nova) e a despesa
  // da baixa interna. As baixas válidas de cada parcela viva.
  const { rows: linhas } = await tx.execute<{
    id: string;
    codigo: number;
    origem: string;
    origem_item: string;
    tipo: string;
    conta_corrente_prevista_id: string | null;
    parcela_id: string;
    situacao: string;
    valor: string;
    pagamento_venda_id: string | null;
    pessoa_id: string | null;
    baixas: string[] | null;
    baixas_caixa: string[] | null;
    baixas_caixa_fechadas: {
      id: string;
      recebimento_id: string;
      valor_pago: string;
      conta_corrente_id: string | null;
      forma_pagamento_id: string | null;
    }[];
  }>(sql`
    select c.id, c.codigo, c.origem, c.origem_item, c.tipo, c.conta_corrente_prevista_id,
           coalesce(al.pessoa_id, c.pessoa_id) as pessoa_id,
           p.id as parcela_id, p.situacao, p.valor::text as valor, p.pagamento_venda_id,
           array(select b.id::text from baixas_financeiras b
                  where b.parcela_id = p.id and b.estorno_de_id is null and not b.estornada
                  order by b.id) as baixas,
           array(select b.id::text from baixas_financeiras b
                  where b.parcela_id = p.id and b.estorno_de_id is null and not b.estornada
                    and b.origem = 'crediario_caixa'
                  order by b.id) as baixas_caixa,
           -- O portão do F4-B29 (D315): as do caixa com a sessão do recebimento fechada, pelo marcador da aplicação.
           coalesce((
             select jsonb_agg(jsonb_build_object(
                      'id', b.id, 'recebimento_id', rc.id, 'valor_pago', b.valor_pago::text,
                      'conta_corrente_id', b.conta_corrente_id, 'forma_pagamento_id', b.forma_pagamento_id)
                    order by b.id)
               from baixas_financeiras b
               join lateral (
                 select a.registro_id from auditoria a
                  where a.entidade = 'recebimentos_crediario' and a.acao in ('criar', 'editar')
                    and jsonb_typeof(a.depois -> 'financeiro' -> 'baixas') = 'array'
                    and (a.depois -> 'financeiro' -> 'baixas') ? (b.id::text)
                  limit 1) ra on true
               join recebimentos_crediario rc on rc.id = ra.registro_id
               join sessoes_caixa sc on sc.id = rc.sessao_caixa_id and sc.status = 'fechada'
              where b.parcela_id = p.id and b.estorno_de_id is null and not b.estornada
                and b.origem = 'crediario_caixa'), '[]'::jsonb) as baixas_caixa_fechadas
      from contas_financeiras c join parcelas_financeiras p on p.conta_id = c.id and p.excluido_em is null
      left join pessoas_aliases al on al.alias_id = c.pessoa_id and al.excluido_em is null
     where c.excluido_em is null
       and ((c.origem = 'baixa_interna' and c.origem_id = ${id})
         or (c.origem = 'venda' and c.id in (
               select p2.conta_id from parcelas_financeiras p2
                where p2.excluido_em is null and p2.situacao <> 'cancelada'
                  and p2.pagamento_venda_id = any(${listaUuid(idsPagamentos.length ? idsPagamentos : [id])}::uuid[]))))
     order by c.codigo, p.numero`);
  const contasPorId = new Map<string, ContaDoEstorno & { parcelas: ContaDoEstorno['parcelas'][number][] }>();
  for (const r of linhas) {
    let k = contasPorId.get(r.id);
    if (!k) {
      k = {
        id: r.id,
        codigo: Number(r.codigo),
        origem: r.origem,
        origemItem: r.origem_item,
        tipo: r.tipo,
        pagamentoVendaId: null,
        contaCorrentePrevistaId: r.conta_corrente_prevista_id,
        pessoaId: r.pessoa_id,
        parcelas: [],
      };
      contasPorId.set(r.id, k);
    }
    if (r.pagamento_venda_id && r.situacao !== 'cancelada') k.pagamentoVendaId = r.pagamento_venda_id;
    k.parcelas.push({
      id: r.parcela_id,
      situacao: r.situacao,
      valor: r.valor,
      baixasValidas: r.baixas ?? [],
      baixasDoCaixa: r.baixas_caixa ?? [],
      baixasDoCaixaFechadas: (r.baixas_caixa_fechadas ?? []).map((b) => ({
        id: b.id,
        recebimentoId: b.recebimento_id,
        valorPago: b.valor_pago,
        contaCorrenteId: b.conta_corrente_id,
        formaPagamentoId: b.forma_pagamento_id,
      })),
    });
  }

  // Os pagamentos desta venda que outra venda refez (o sentido inverso do "Cancelar e refazer", `aplicar.ts`).
  const pagamentosTransferidos = new Set<string>();
  if (idsPagamentos.length) {
    const { rows } = await tx.execute<{ transferido_de_id: string }>(sql`
      select distinct transferido_de_id from pagamentos_venda
       where transferido_de_id = any(${listaUuid(idsPagamentos)}::uuid[])
         and venda_id <> ${id} and excluido_em is null`);
    for (const r of rows) pagamentosTransferidos.add(minusculo(r.transferido_de_id));
  }

  // O dia dos documentos: o dia operacional da sessão do cancelamento no caixa; senão (o ERP, o caixa sem a sessão) o
  // dia do cancelamento na loja. Nunca o "hoje" de quem reprocessa: o retroativo tem de gerar o mesmo documento.
  let dia: string | null = null;
  const sessaoCancelamento = erp ? null : (opcoes.sessaoCancelamentoId ?? gravado?.sessao ?? null);
  if (sessaoCancelamento) {
    const { rows } = await tx.execute<{ dia: string }>(sql`
      select dia_operacional::text as dia from sessoes_caixa where id = ${minusculo(sessaoCancelamento)}`);
    dia = rows[0]?.dia ?? null;
  }
  dia ??= v.dia_cancelamento;

  const devolucao = formaDevolucao
    ? {
        forma: formaDevolucao,
        conta:
          formaDevolucao === 'dinheiro_cofre'
            ? await lerContaDaDevolucao(tx, v.loja_id, contaDevolucaoId)
            : formaDevolucao === 'estorno_pix'
              ? await lerContaDoPix(tx, id, v.loja_id)
              : null,
      }
    : null;
  const resultado = estornoDaVenda(
    { id: v.id, numeroExibicao: v.numero_exibicao, lojaId: v.loja_id },
    pagamentos,
    [...contasPorId.values()],
    await lerFormas(
      tx,
      pagamentos.map((p) => p.formaPagamentoId),
    ),
    {
      consolidacao: v.canal === 'erp' ? 'por_venda' : await consolidacaoDaLoja(tx, v.loja_id),
      sessaoComFinanceiro: v.sessao_com_financeiro === true,
      vendaComFinanceiroPendente: v.venda_com_financeiro_pendente === true,
      caixaLoja: await lerCaixaLoja(tx, v.loja_id),
      planoDevolucoes: await lerPlanoDevolucoes(tx),
      planoGorjetas: await lerPlanoGorjetas(tx),
      planoCreditos: await lerPlanoCreditos(tx),
      pagamentosTransferidos,
      erp,
      devolucao,
      dia,
    },
  );
  return { id, v, resultado, recusaNaTela };
}

/**
 * Gera e grava o estorno da venda já cancelada (ver o cabeçalho). No ERP a pendência recusa com 422; no caixa e no
 * retroativo (também o de um cancelamento do ERP) abre o `FINANCEIRO_PENDENTE` do estorno.
 */
export async function aplicarEstornoDaVenda(
  tx: DbEmpresa,
  vendaId: string,
  opcoes: OpcoesEstornoVenda,
): Promise<ResultadoEstornoVenda> {
  if (!(await ligada(tx))) return { situacao: 'desligada' };
  const { id, v, resultado, recusaNaTela } = await planejarEstornoDaVenda(tx, vendaId, opcoes);

  const chave = chaveFinanceiroPendenteEstorno(id);
  const pendente = async (
    pendencias: Extract<ResultadoEstornoVenda, { situacao: 'pendente' }>['pendencias'],
  ): Promise<ResultadoEstornoVenda> => {
    const motivos = [...new Set(pendencias.map((p) => p.mensagem))];
    if (recusaNaTela)
      throw new ErroApi(
        'REGRA_NEGOCIO',
        `O estorno financeiro da venda não pode ser lançado: ${motivos.join(' ')} Corrija o cadastro e cancele de novo.`.slice(
          0,
          1000,
        ),
        { detalhes: { codigo: 'financeiro_pendente', pendencias } },
      );
    const alertaNovo = await gravarAlerta(tx, {
      tipo: ALERTA_FINANCEIRO_PENDENTE,
      severidade: 'critico',
      titulo:
        `Venda ${v.numero_exibicao} cancelada: o estorno financeiro não foi lançado. Corrija o cadastro indicado.`.slice(
          0,
          150,
        ),
      mensagem:
        `A venda foi cancelada e o estoque voltou, mas o estorno das contas dela não foi lançado: ${motivos.join(' ')} ` +
        'Corrija o cadastro indicado: o reprocessamento do financeiro lança o estorno depois.',
      lojaId: v.loja_id,
      entidade: 'vendas',
      registroId: id,
      dados: {
        venda_id: id,
        numero_exibicao: v.numero_exibicao,
        canal: opcoes.canal,
        estorno: true,
        pendencias,
      },
      chaveDeduplicacao: chave,
    });
    return {
      situacao: 'pendente',
      pendencias,
      anotacoes: resultado.anotacoes,
      alertaNovo,
    };
  };
  if (resultado.situacao === 'pendente') return pendente(resultado.pendencias);

  const d = deps(opcoes.origem, opcoes.creditoAdiado);
  const motivo = `Cancelamento da venda ${v.numero_exibicao}`;
  let baixasEstornadas = 0;
  let contasCanceladas = 0;
  const contas: { id: string; codigo: number; criada: boolean }[] = [];
  const estornadas = new Set<string>();
  await tx.execute(sql.raw('savepoint financeiro_estorno'));
  try {
    for (const op of resultado.operacoes) {
      if (op.tipo === 'estornar_baixa') {
        // A compensação estorna o par junto: a outra baixa, se também é desta venda, já foi.
        if (estornadas.has(op.baixaId)) continue;
        const e = await estornarBaixa(tx, d, op.baixaId, motivo);
        for (const b of e.estornadas) estornadas.add(b);
        baixasEstornadas++;
        continue;
      }
      if (op.tipo === 'cancelar') {
        if (op.parcelaIds) for (const p of op.parcelaIds) await cancelarParcela(tx, d, p, motivo);
        else await cancelarConta(tx, d, op.contaId, motivo);
        contasCanceladas++;
        continue;
      }
      const criada = await criarConta(tx, d, op.conta);
      contas.push({ id: criada.id, codigo: criada.codigo, criada: criada.criada });
      if (criada.criada && op.baixa) await baixarParcela(tx, d, criada.parcelaIds[0]!, op.baixa);
    }
    await tx.execute(sql.raw('release savepoint financeiro_estorno'));
  } catch (e) {
    const recusa = recusaDeDado(e);
    if (!recusa) throw e;
    await tx.execute(sql.raw('rollback to savepoint financeiro_estorno'));
    return pendente([
      {
        motivo: 'nucleo_recusou',
        mensagem: `O financeiro recusou o estorno da venda ${v.numero_exibicao}: ${recusa.mensagem}`,
        codigo: recusa.codigo,
      },
    ]);
  }
  return {
    situacao: 'gerado',
    baixasEstornadas,
    contasCanceladas,
    contas,
    anotacoes: resultado.anotacoes,
    pendenteFechado: await fecharPendente(tx, chave, 'O estorno financeiro da venda foi lançado.'),
  };
}

// ---------------------------------------------------------------------------------------------------------------
// O dinheiro devolvido sem venda a estornar: a troca do caixa, o resgate do vale e a devolução pelo ERP

/** De onde sai o dinheiro: a gaveta (a "Caixa – loja": a troca e o resgate no caixa) ou o cofre (o ERP). */
export type OrigemDoDinheiroDevolvido = 'gaveta' | 'cofre';

export interface SaidaDeDevolucao {
  /** O documento que move o dinheiro: a troca, o `movimento_vale` do resgate, a devolução do ERP. */
  origemId: string;
  lojaId: string;
  valor: string;
  /** A data do movimento: o dia operacional da sessão da gaveta, ou hoje na loja (o ERP). */
  dia: string;
  descricao: string;
  de: OrigemDoDinheiroDevolvido;
  /** No `cofre`: a conta escolhida no modal do ERP (já conferida pela rota); ausente ou nula, a padrão. */
  contaCorrenteId?: string | null;
  /**
   * A linha da gaveta (`movimentos_caixa`), que aponta o movimento da conta corrente e leva o `FINANCEIRO_PENDENTE` da
   * sessão; ausente no ERP (a pendência é 422).
   */
  gaveta?: { movimentoCaixaId: string; sessaoId: string; numeroCaixa: number; diaOperacional: string };
  /**
   * Sem a gaveta, no retroativo da devolução pelo ERP (F4-B19): a pendência abre o `FINANCEIRO_PENDENTE` da devolução
   * (`financeiro_pendente_devolucao:<devolução>`, na venda) em vez do 422 de quem está na tela.
   */
  alertarNaVenda?: { vendaId: string; numeroExibicao: string };
}

/** A chave de deduplicação do `FINANCEIRO_PENDENTE` da devolução pelo ERP que o retroativo não lançou (F4-B19). */
export const chaveFinanceiroPendenteDevolucao = (devolucaoId: string) =>
  `financeiro_pendente_devolucao:${minusculo(devolucaoId)}`;

export type ResultadoSaidaDeDevolucao =
  | { situacao: 'desligada' }
  /** O movimento da gaveta cancelado ou sem valor: nada a lançar. */
  | { situacao: 'nada' }
  | { situacao: 'lancado'; movimentoId: string; criado: boolean; pendenteFechado: boolean }
  | {
      situacao: 'pendente';
      pendencias: { motivo: string; mensagem: string; codigo?: string }[];
      alertaNovo: boolean;
    };

/** O resumo para o resultado do evento e a auditoria (vazio com a chave desligada). */
export function resumoSaidaDeDevolucao(r: ResultadoSaidaDeDevolucao): {
  financeiro?: Record<string, unknown>;
} {
  if (r.situacao === 'desligada' || r.situacao === 'nada') return {};
  if (r.situacao === 'pendente')
    return { financeiro: { pendente: true, motivos: [...new Set(r.pendencias.map((p) => p.motivo))] } };
  return {
    financeiro: { movimento: r.movimentoId, ...(r.pendenteFechado ? { pendente_fechado: true } : {}) },
  };
}

/**
 * O plano da saída do dinheiro devolvido, sem gravar nem travar (a aplicação e o modo conferir, F4-B19b): a conta de onde
 * sai (a "Caixa – loja" na gaveta; no cofre, a escolhida no modal ou a padrão), o plano "Devoluções de vendas" e as
 * pendências de cadastro que impedem o lançamento (as mesmas mensagens do `FINANCEIRO_PENDENTE`).
 */
export async function planejarSaidaDeDevolucao(
  tx: DbEmpresa,
  s: Pick<SaidaDeDevolucao, 'lojaId' | 'de' | 'contaCorrenteId'>,
): Promise<{
  conta: ContaCorrenteDoFinanceiro | null;
  plano: PlanoDoFinanceiro | null;
  pendencias: { motivo: string; mensagem: string }[];
}> {
  const conta =
    s.de === 'gaveta'
      ? await lerCaixaLoja(tx, s.lojaId)
      : await lerContaDaDevolucao(tx, s.lojaId, s.contaCorrenteId);
  const plano = await lerPlanoDevolucoes(tx);
  const pendencias: { motivo: string; mensagem: string }[] = [];
  if (!plano || !plano.ativo || !plano.analitica)
    pendencias.push({
      motivo: 'plano_devolucoes_ausente',
      mensagem: 'O plano "Devoluções de vendas" não existe, está inativo ou não é analítico.',
    });
  if (!conta)
    pendencias.push({
      motivo: 'conta_corrente_ausente',
      mensagem:
        s.de === 'gaveta'
          ? 'A loja não tem a conta "Caixa – loja", de onde saiu o dinheiro.'
          : s.contaCorrenteId
            ? 'A conta corrente escolhida para a devolução não existe mais.'
            : 'A loja não tem a conta de destino da sangria (o cofre) nem a "Caixa – loja".',
    });
  else if (!conta.ativa)
    pendencias.push({
      motivo: 'conta_corrente_inativa',
      mensagem: 'A conta corrente de onde sai o dinheiro está inativa.',
    });
  return { conta, plano, pendencias };
}

/**
 * A saída do dinheiro devolvido ao cliente (`lancarMovimento` de origem `devolucao`, em "Devoluções de vendas"): da
 * "Caixa – loja" (a gaveta) ou da conta do cofre (o ERP), idempotente pelo documento (`origemId`).
 */
export async function aplicarSaidaDeDevolucao(
  tx: DbEmpresa,
  s: SaidaDeDevolucao,
  opcoes: { origem: OrigemAcao },
): Promise<ResultadoSaidaDeDevolucao> {
  if (!(await ligada(tx))) return { situacao: 'desligada' };
  if (!dec(s.valor).gt(0)) throw new Error('Devolução em dinheiro sem valor positivo');
  const chave = s.gaveta
    ? chaveFinanceiroPendenteMovimento(s.gaveta.movimentoCaixaId)
    : s.alertarNaVenda
      ? chaveFinanceiroPendenteDevolucao(s.origemId)
      : null;
  const pendente = async (
    pendencias: { motivo: string; mensagem: string; codigo?: string }[],
  ): Promise<ResultadoSaidaDeDevolucao> => {
    if (!s.gaveta && s.alertarNaVenda && chave) {
      const venda = s.alertarNaVenda;
      const motivos = [...new Set(pendencias.map((p) => p.mensagem))];
      const alertaNovo = await gravarAlerta(tx, {
        tipo: ALERTA_FINANCEIRO_PENDENTE,
        severidade: 'critico',
        titulo:
          `Venda ${venda.numeroExibicao}: a devolução de ${reais(s.valor)} em dinheiro não saiu da conta corrente.`.slice(
            0,
            150,
          ),
        mensagem:
          `A devolução foi feita, mas o dinheiro devolvido não saiu da conta corrente: ${motivos.join(' ')} ` +
          'Corrija o cadastro indicado: o reprocessamento do financeiro lança a devolução depois.',
        lojaId: s.lojaId,
        entidade: 'vendas',
        registroId: minusculo(venda.vendaId),
        dados: {
          venda_id: minusculo(venda.vendaId),
          numero_exibicao: venda.numeroExibicao,
          devolucao_id: minusculo(s.origemId),
          valor: s.valor,
          pendencias,
        },
        chaveDeduplicacao: chave,
      });
      return { situacao: 'pendente', pendencias, alertaNovo };
    }
    if (!s.gaveta || !chave)
      throw new ErroApi(
        'REGRA_NEGOCIO',
        `A devolução em dinheiro não pode ser lançada no financeiro: ${pendencias.map((p) => p.mensagem).join(' ')} ` +
          'Corrija o cadastro e devolva de novo.',
        { detalhes: { codigo: 'financeiro_pendente', pendencias } },
      );
    const alertaNovo = await alertarSessao(
      tx,
      {
        id: s.gaveta.sessaoId,
        lojaId: s.lojaId,
        numeroCaixa: s.gaveta.numeroCaixa,
        diaOperacional: s.gaveta.diaOperacional,
      },
      chave,
      `Caixa ${dois(s.gaveta.numeroCaixa)} de ${s.gaveta.diaOperacional}: a devolução de ${reais(s.valor)} em dinheiro ` +
        'não saiu da conta corrente. Corrija o cadastro indicado.',
      'Corrija o cadastro indicado: o reprocessamento do financeiro lança a devolução depois.',
      pendencias as Parameters<typeof alertarSessao>[5],
      { movimento_caixa_id: s.gaveta.movimentoCaixaId, valor: s.valor, origem_id: minusculo(s.origemId) },
    );
    return { situacao: 'pendente', pendencias, alertaNovo };
  };
  const { conta, plano, pendencias } = await planejarSaidaDeDevolucao(tx, s);
  if (pendencias.length) return pendente(pendencias);

  await tx.execute(sql.raw('savepoint financeiro_devolucao'));
  try {
    const m = await lancarMovimento(tx, deps(opcoes.origem), {
      contaCorrenteId: conta!.id,
      natureza: 'saida',
      valor: decTexto(dec(s.valor), 2),
      data: s.dia,
      descricao: s.descricao,
      planoContasId: plano!.id,
      lojaId: s.lojaId,
      origem: 'devolucao',
      origemId: minusculo(s.origemId),
    });
    if (s.gaveta)
      await tx.execute(sql`
        update movimentos_caixa set movimento_conta_corrente_id = ${m.id}
         where id = ${minusculo(s.gaveta.movimentoCaixaId)} and movimento_conta_corrente_id is distinct from ${m.id}`);
    await tx.execute(sql.raw('release savepoint financeiro_devolucao'));
    return {
      situacao: 'lancado',
      movimentoId: m.id,
      criado: m.criado,
      pendenteFechado: chave
        ? await fecharPendente(tx, chave, 'A devolução em dinheiro foi lançada na conta corrente.')
        : false,
    };
  } catch (e) {
    const recusa = recusaDeDado(e);
    if (!recusa) throw e;
    await tx.execute(sql.raw('rollback to savepoint financeiro_devolucao'));
    return pendente([
      {
        motivo: 'nucleo_recusou',
        mensagem: `O financeiro recusou a devolução em dinheiro: ${recusa.mensagem}`,
        codigo: recusa.codigo,
      },
    ]);
  }
}

/**
 * O dinheiro devolvido pela gaveta do caixa (a `devolucao_troca` da troca em dinheiro e do resgate do vale): lê a linha
 * do movimento (o valor, a loja, a sessão e o dia operacional dela) e lança a saída da "Caixa – loja" com o documento
 * que move o dinheiro (`origemId`: a troca, o `movimento_vale`). O movimento cancelado não lança.
 */
export async function aplicarDevolucaoDaGaveta(
  tx: DbEmpresa,
  movimentoCaixaId: string,
  origemId: string,
  descricao: string,
  opcoes: { origem: OrigemAcao },
): Promise<ResultadoSaidaDeDevolucao> {
  if (!(await ligada(tx))) return { situacao: 'desligada' };
  const { rows } = await tx.execute<{
    id: string;
    valor: string;
    cancelado: boolean;
    numero_caixa: number;
    loja_id: string;
    sessao_id: string;
    dia_operacional: string;
  }>(sql`
    select m.id, m.valor::text as valor, m.cancelado, m.numero_caixa, m.loja_id, s.id as sessao_id,
           s.dia_operacional::text as dia_operacional
      from movimentos_caixa m join sessoes_caixa s on s.id = m.sessao_caixa_id
     where m.id = ${minusculo(movimentoCaixaId)}`);
  const m = rows[0];
  if (!m) throw new Error(`Devolução da gaveta: movimento ${movimentoCaixaId} não existe`);
  if (m.cancelado || !dec(m.valor).gt(0)) return { situacao: 'nada' };
  return aplicarSaidaDeDevolucao(
    tx,
    {
      origemId,
      lojaId: m.loja_id,
      valor: m.valor,
      dia: m.dia_operacional,
      descricao,
      de: 'gaveta',
      gaveta: {
        movimentoCaixaId: m.id,
        sessaoId: m.sessao_id,
        numeroCaixa: Number(m.numero_caixa),
        diaOperacional: m.dia_operacional,
      },
    },
    opcoes,
  );
}

/**
 * O estorno da saída da devolução (o cancelamento da devolução pelo ERP): o movimento inverso, de origem `estorno` e o
 * mesmo documento (`estorno_de_id` único), na data de hoje (a do original, quando ele é anterior à data do saldo). Nada
 * quando a saída não existe (a devolução de antes da integração) ou já foi estornada.
 */
export async function estornarSaidaDeDevolucao(
  tx: DbEmpresa,
  origemId: string,
  lojaId: string,
  descricao: string,
  opcoes: { origem: OrigemAcao },
): Promise<{ movimentoId: string } | null> {
  if (!(await ligada(tx))) return null;
  const { rows } = await tx.execute<{
    id: string;
    conta_corrente_id: string;
    valor: string;
    plano_contas_id: string | null;
    loja_id: string | null;
    data_movimento: string;
  }>(sql`
    select m.id, m.conta_corrente_id, m.valor::text as valor, m.plano_contas_id, m.loja_id,
           m.data_movimento::text as data_movimento
      from movimentos_conta_corrente m
     where m.origem = 'devolucao' and m.origem_id = ${minusculo(origemId)} and m.natureza = 'saida'
       and not exists (select 1 from movimentos_conta_corrente e where e.estorno_de_id = m.id)`);
  const m = rows[0];
  if (!m) return null;
  const g = await gravarMovimento(tx, deps(opcoes.origem), {
    contaCorrenteId: m.conta_corrente_id,
    dataMovimento: await lerHojeNaLoja(tx, lojaId),
    natureza: 'entrada',
    valor: m.valor,
    descricao,
    planoContasId: m.plano_contas_id,
    lojaId: m.loja_id,
    origem: 'estorno',
    origemId: minusculo(origemId),
    estornoDeId: m.id,
    dataOriginal: m.data_movimento,
    aceitaInativa: true,
  });
  return { movimentoId: g.id };
}

// ---------------------------------------------------------------------------------------------------------------
// O a prazo abatido pela devolução pelo ERP (decisão 287)

/** O que o abatimento mudou numa parcela (o cancelamento da devolução desfaz pelo mesmo registro). */
export interface AbatimentoParcela {
  parcela_id: string;
  conta_id: string;
  /** `cancelada`: a parcela inteira; `desconto`: o pedaço dela, no desconto. */
  tipo: 'cancelada' | 'desconto';
  valor: string;
}

/**
 * Abate o `a_prazo_abatido` das parcelas em aberto (sem baixa válida) das contas a prazo da venda, **da última para a
 * primeira**: a parcela coberta inteira é cancelada, e o resto vira desconto da parcela seguinte (a do meio). O que
 * sobra (as parcelas já pagas) fica no resultado, para a conferência. Recalcula o crédito das pessoas. Nada com a chave
 * desligada.
 */
export async function abaterAPrazoDaVenda(
  tx: DbEmpresa,
  vendaId: string,
  valor: string,
  motivo: string,
): Promise<{ abatimentos: AbatimentoParcela[]; restante: string } | null> {
  if (!(await ligada(tx))) return null;
  const { rows } = await tx.execute<{
    id: string;
    conta_id: string;
    valor_liquido: string;
    pessoa_id: string | null;
  }>(sql`
    select p.id, p.conta_id, p.valor_liquido::text as valor_liquido, c.pessoa_id
      from parcelas_financeiras p join contas_financeiras c on c.id = p.conta_id
      join formas_pagamento f on f.id = c.forma_pagamento_id
     where c.origem = 'venda' and c.venda_id = ${minusculo(vendaId)} and c.tipo = 'receber'
       and c.excluido_em is null and p.excluido_em is null and p.situacao = 'em_aberto'
       and (f.a_prazo or f.credito_funcionario or f.e_boleto)
       and not exists (select 1 from baixas_financeiras b
                        where b.parcela_id = p.id and b.estorno_de_id is null and not b.estornada)
     order by p.vencimento desc, p.numero desc, p.id desc
       for update of p`);
  let resta = dec(valor);
  const abatimentos: AbatimentoParcela[] = [];
  const pessoas = new Set<string>();
  for (const p of rows) {
    if (!resta.gt(0)) break;
    const liquido = dec(p.valor_liquido);
    if (!liquido.gt(0)) continue;
    if (p.pessoa_id) pessoas.add(p.pessoa_id);
    if (resta.gte(liquido)) {
      await tx.execute(sql`
        update parcelas_financeiras
           set situacao = 'cancelada', cancelada_em = now(), motivo_cancelamento = ${motivo}, atualizado_em = now()
         where id = ${p.id}`);
      abatimentos.push({
        parcela_id: p.id,
        conta_id: p.conta_id,
        tipo: 'cancelada',
        valor: decTexto(liquido, 2),
      });
      resta = resta.minus(liquido);
    } else {
      await tx.execute(sql`
        update parcelas_financeiras set desconto = desconto + ${decTexto(resta, 2)}::numeric, atualizado_em = now()
         where id = ${p.id}`);
      abatimentos.push({
        parcela_id: p.id,
        conta_id: p.conta_id,
        tipo: 'desconto',
        valor: decTexto(resta, 2),
      });
      resta = dec(0);
    }
  }
  if (pessoas.size) await recalcularCreditoPessoas(tx, [...pessoas]);
  return { abatimentos, restante: decTexto(resta, 2) };
}

/**
 * Desfaz o abatimento (o cancelamento da devolução): a parcela cancelada volta a Em aberto, e o desconto sai. A parcela
 * que já não está como o abatimento a deixou (paga depois, renegociada) fica, e volta em `naoDesfeitos`.
 */
export async function desfazerAbatimentoAPrazo(
  tx: DbEmpresa,
  abatimentos: readonly AbatimentoParcela[],
): Promise<{ desfeitos: number; naoDesfeitos: AbatimentoParcela[] }> {
  let desfeitos = 0;
  const naoDesfeitos: AbatimentoParcela[] = [];
  const pessoas = new Set<string>();
  for (const a of abatimentos) {
    const { rows } = await tx.execute<{ id: string; pessoa_id: string | null }>(
      a.tipo === 'cancelada'
        ? sql`
            update parcelas_financeiras p
               set situacao = 'em_aberto', cancelada_em = null, motivo_cancelamento = null, atualizado_em = now()
              from contas_financeiras c
             where p.id = ${a.parcela_id} and c.id = p.conta_id and p.situacao = 'cancelada'
            returning p.id, c.pessoa_id`
        : sql`
            update parcelas_financeiras p
               set desconto = p.desconto - ${a.valor}::numeric, atualizado_em = now()
              from contas_financeiras c
             where p.id = ${a.parcela_id} and c.id = p.conta_id and p.situacao = 'em_aberto'
               and p.desconto >= ${a.valor}::numeric
               and not exists (select 1 from baixas_financeiras b
                                where b.parcela_id = p.id and b.estorno_de_id is null and not b.estornada)
            returning p.id, c.pessoa_id`,
    );
    if (rows[0]) {
      desfeitos++;
      if (rows[0].pessoa_id) pessoas.add(rows[0].pessoa_id);
    } else naoDesfeitos.push(a);
  }
  if (pessoas.size) await recalcularCreditoPessoas(tx, [...pessoas]);
  return { desfeitos, naoDesfeitos };
}
