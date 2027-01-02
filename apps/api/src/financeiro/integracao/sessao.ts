/**
 * O financeiro da **sessão de caixa**: o gerador puro da consolidação (Fase 4, F4-B16; ERP 14.10; SYNC 10.3; F4-Q1 =
 * D8; plano da Fase 4 › F4-B16; README da API › decisão 324). Com `financeiro.consolidar_vendas_quitadas` =
 * `por_sessao` (o padrão), o dinheiro, o PIX e as outras formas `lanca_quitada` não geram conta por venda
 * (`financeiroDaVenda` só anota `quitada_na_sessao`): a sessão gera **uma conta a receber por forma**, já quitada no
 * dia operacional dela, na conta corrente da forma (o dinheiro na "Caixa – loja" da loja, F4-Q3 = D296). Não lê nem
 * grava o banco: quem chama (`aplicarFinanceiroDaSessao`, no `caixa.fechado`, no fechamento forçado pela nuvem e na
 * venda que chega depois do fechamento) passa os pagamentos da sessão, o cadastro das formas, o contexto e as contas da
 * sessão **já gravadas**, e o gerador devolve só o que falta.
 *
 * - **O que conta**: os pagamentos de **todas as vendas finalizadas da sessão, canceladas ou não** (o aprovado, e o
 *   estornado da venda cancelada, a mesma regra do `financeiroDaVenda`): o cancelamento é sempre um documento à parte
 *   (`estorno_venda`, F4-B17), então a conta da sessão não depende de o cancelamento chegar antes ou depois do
 *   fechamento. A venda cancelada em andamento (a forma B, sem `finalizada_em`) não entra (quem chama já a deixa de
 *   fora). Ficam de fora: o pagamento que outra venda refez (`pagamentosTransferidos`, o "Cancelar e refazer"), a baixa
 *   interna (`consumo_interno`, a despesa é da venda, D236) e o vale (F4-Q9 = D302), pelo snapshot ou pelo cadastro.
 * - **O valor**: Σ `valor` dos pagamentos da forma (já sem o troco, MD 3.11.4). A gorjeta (`valor_taxa_servico`) vai
 *   numa segunda conta da forma no passivo `gorjetas_a_repassar`, como na venda (`gorjeta:<forma>:<n>`).
 * - **O troco dado em dinheiro por outra forma** (o vale de papel com "Dá troco"): saiu da gaveta, então a sessão lança
 *   uma conta a **pagar** quitada na "Caixa – loja" pelo total do troco da forma, no plano dela (`troco:<forma>:<n>`;
 *   padrão até a confirmação do dono, decisão 324). Com `por_venda` é a venda que lança (`<pagamento>:troco`). Na
 *   forma **quitada** que dá troco (o cheque ou "outros" com "Dá troco" e "Lança quitada"), a conta da forma leva o
 *   **recebido** (`valor` + troco, o que entrou na conta corrente dela), e o plano da forma fica com as vendas (recebido
 *   − troco); na forma em aberto (o VA/VR), a conta é da venda e o emissor paga o que falta como acréscimo na baixa.
 * - **A chave** de cada conta é (`sessao_caixa`, a sessão, `[<parte>:]<forma>:<sequência>`): a primeira é a sequência
 *   1, gerada no fechamento; a venda que chega depois (o evento atrasado, o reprocessado do erro) gera a **complementar**
 *   (sequência 2, 3…) pelo que falta: Σ das vendas da sessão − Σ das contas da sessão já gravadas, por forma e parte.
 *   Chamar de novo sem venda nova não gera nada (a soma já bate); o retroativo (F4-B19), que vê todas as vendas de uma
 *   vez, gera uma conta só, e por isso a conferência dele é pelos totais por sessão × forma × conta corrente.
 * - **Sobra** (o gravado passa do que as vendas da sessão somam: um pagamento que outra venda refez depois, o cadastro
 *   que passou a vale): nada se desfaz aqui, o resultado anota (`sessao_acima_das_vendas`) para a conferência.
 * - **Nunca lança erro de regra**: o cadastro que falta (a forma sem conta corrente ou sem plano, o plano inativo, a
 *   "Caixa – loja" ausente) volta como **pendência**, todas de uma vez, e então nenhuma conta: quem chama abre o
 *   `FINANCEIRO_PENDENTE` da sessão, e a próxima aplicação (a venda atrasada, o retroativo) completa tudo junto.
 */
import { dec, decTexto, type Dec } from '@genesis/shared';
import { TIPO_FORMA_BAIXA_INTERNA } from '../../vendas/baixa-interna.js';
import type { NovaBaixa } from '../baixas.js';
import { cortar } from '../comum.js';
import type { NovaConta } from '../lancamentos.js';
import type {
  ContaCorrenteDoFinanceiro,
  FormaDoFinanceiro,
  MotivoPendenciaVenda,
  PendenciaVenda,
  PlanoDoFinanceiro,
} from './venda.js';

/** A sessão como o gerador a lê (`sessoes_caixa`, já fechada). */
export interface SessaoDoFinanceiro {
  id: string;
  lojaId: string;
  /** O código da loja (o `L01` do documento das contas). */
  lojaCodigo: number;
  numeroCaixa: number;
  /** O dia operacional (`aaaa-mm-dd`): o lançamento, a competência e a baixa das contas da sessão. */
  diaOperacional: string;
}

/** Um pagamento de uma venda finalizada da sessão (`pagamentos_venda`, com o status da venda). */
export interface PagamentoDaSessao {
  id: string;
  vendaId: string;
  /** `finalizada` ou `cancelada`. */
  vendaStatus: string;
  formaPagamentoId: string;
  descricaoForma: string;
  /** O `tipo_forma` do snapshot. */
  tipoForma: string;
  /** O aplicado à venda, já sem o troco. */
  valor: string;
  troco: string;
  valorTaxaServico: string;
  /** Ausente = aprovado. */
  status: string | null;
  lancaQuitada: boolean;
}

/** Uma conta da sessão já gravada (origem `sessao_caixa`, viva). */
export interface ContaGravadaDaSessao {
  origemItem: string;
  valorTotal: string;
}

export interface ContextoFinanceiroSessao {
  /** A "Caixa – loja" da loja da sessão; `null` = a loja não tem. */
  caixaLoja: ContaCorrenteDoFinanceiro | null;
  /** O plano `gorjetas_a_repassar`; `null` = excluído. */
  planoGorjetas: PlanoDoFinanceiro | null;
  /** Os pagamentos da sessão (ids em minúsculas) que outra venda refez: não contam. */
  pagamentosTransferidos: ReadonlySet<string>;
  contasGravadas: readonly ContaGravadaDaSessao[];
}

/** A parte da forma que a conta representa: as vendas, a gorjeta delas ou o troco que a forma deu em dinheiro. */
export type ParteContaSessao = 'forma' | 'gorjeta' | 'troco';

/** Uma conta da sessão a gravar pelo núcleo, com a baixa da parcela única (todas nascem quitadas). */
export interface ContaEsperadaDaSessao {
  parte: ParteContaSessao;
  formaPagamentoId: string;
  /** 1 no fechamento; 2, 3… nas complementares. */
  sequencia: number;
  conta: NovaConta;
  baixa: NovaBaixa;
}

export type TipoAnotacaoSessao = 'sessao_acima_das_vendas';

export interface AnotacaoSessao {
  tipo: TipoAnotacaoSessao;
  formaPagamentoId: string;
  mensagem: string;
}

export type FinanceiroDaSessao =
  | { situacao: 'lancar'; contas: ContaEsperadaDaSessao[]; anotacoes: AnotacaoSessao[] }
  | { situacao: 'pendente'; pendencias: PendenciaVenda[]; anotacoes: AnotacaoSessao[] };

const minusculo = (v: string) => v.toLowerCase();
const d2 = (x: Dec) => decTexto(x, 2);
const ZERO = '0.00';

/** O `origem_item` de uma conta da sessão: `<forma>:<n>`, `gorjeta:<forma>:<n>` ou `troco:<forma>:<n>`. */
export function itemContaSessao(parte: ParteContaSessao, formaId: string, sequencia: number): string {
  const base = `${minusculo(formaId)}:${sequencia}`;
  return parte === 'forma' ? base : `${parte}:${base}`;
}

/** O contrário do `itemContaSessao`; `null` no item que não é deste gerador. */
export function lerItemContaSessao(
  item: string,
): { parte: ParteContaSessao; formaId: string; sequencia: number } | null {
  const partes = item.split(':');
  const [parte, formaId, n] =
    partes.length === 2 ? ['forma', partes[0], partes[1]] : [partes[0], partes[1], partes[2]];
  const sequencia = Number(n);
  if (
    partes.length > 3 ||
    !formaId ||
    !Number.isInteger(sequencia) ||
    sequencia < 1 ||
    (parte !== 'forma' && parte !== 'gorjeta' && parte !== 'troco')
  )
    return null;
  return { parte, formaId: minusculo(formaId), sequencia };
}

/** O pagamento entra na sessão: o aprovado, e o estornado da venda cancelada (a regra do `financeiroDaVenda`). */
function pagamentoConta(pg: PagamentoDaSessao): boolean {
  const status = pg.status ?? 'aprovado';
  return status === 'aprovado' || (status === 'estornado' && pg.vendaStatus === 'cancelada');
}

/** O plano utilizável pela integração: existe, ativo e analítico; senão, o motivo. */
function problemaPlano(plano: PlanoDoFinanceiro | null): 'plano_ausente' | 'plano_inativo' | null {
  if (!plano) return 'plano_ausente';
  return plano.ativo && plano.analitica ? null : 'plano_inativo';
}

const dois = (n: number) => String(n).padStart(2, '0');
/** `27/12` do dia operacional. */
const diaMes = (dia: string) => `${dia.slice(8, 10)}/${dia.slice(5, 7)}`;

/** O que as vendas da sessão somam por forma, e o rótulo (o snapshot do primeiro pagamento, na ordem dos ids). */
interface SomaDaForma {
  formaId: string;
  descricao: string;
  dinheiro: boolean;
  /** Σ (`valor` − gorjeta + troco em dinheiro) dos quitados: o recebido na conta corrente da forma. */
  principal: Dec;
  gorjeta: Dec;
  /** Σ troco dado em dinheiro (a forma não é o dinheiro). */
  troco: Dec;
}

/**
 * O financeiro esperado da sessão (ver o cabeçalho): as contas que faltam, com a chave e a baixa, ou as pendências que
 * impedem gerar. `formas` é o cadastro atual das formas dos pagamentos, pelo id em minúsculas.
 */
export function financeiroDaSessao(
  sessao: SessaoDoFinanceiro,
  pagamentos: readonly PagamentoDaSessao[],
  formas: ReadonlyMap<string, FormaDoFinanceiro>,
  contexto: ContextoFinanceiroSessao,
): FinanceiroDaSessao {
  const pendencias: PendenciaVenda[] = [];
  const anotacoes: AnotacaoSessao[] = [];
  const pendente = (motivo: MotivoPendenciaVenda, mensagem: string, formaId: string) =>
    pendencias.push({ motivo, mensagem, pagamentoVendaId: null, formaPagamentoId: minusculo(formaId) });

  const somas = new Map<string, SomaDaForma>();
  const ordenados = [...pagamentos].sort((a, b) =>
    minusculo(a.id) < minusculo(b.id) ? -1 : minusculo(a.id) > minusculo(b.id) ? 1 : 0,
  );
  for (const pg of ordenados) {
    if (!pagamentoConta(pg) || contexto.pagamentosTransferidos.has(minusculo(pg.id))) continue;
    const formaId = minusculo(pg.formaPagamentoId);
    const forma = formas.get(formaId);
    const tipoCadastro = forma?.tipoForma ?? null;
    if (
      pg.tipoForma === TIPO_FORMA_BAIXA_INTERNA ||
      tipoCadastro === TIPO_FORMA_BAIXA_INTERNA ||
      pg.tipoForma === 'vale' ||
      tipoCadastro === 'vale'
    )
      continue;
    const troco = pg.tipoForma !== 'dinheiro' ? dec(pg.troco || 0) : dec(0);
    if (!pg.lancaQuitada && !troco.gt(0)) continue;
    let s = somas.get(formaId);
    if (!s) {
      s = {
        formaId,
        descricao: pg.descricaoForma,
        dinheiro: pg.tipoForma === 'dinheiro',
        principal: dec(0),
        gorjeta: dec(0),
        troco: dec(0),
      };
      somas.set(formaId, s);
    }
    if (pg.lancaQuitada) {
      // O troco que a forma quitada deu em dinheiro entrou na conta corrente dela junto com o `valor` (o cheque de 100
      // numa venda de 70): a conta da forma leva o recebido, e a do troco tira os 30 da "Caixa – loja" (D312).
      const gorjeta = dec(pg.valorTaxaServico || 0);
      s.principal = s.principal.plus(dec(pg.valor).minus(gorjeta)).plus(troco);
      s.gorjeta = s.gorjeta.plus(gorjeta);
    }
    if (troco.gt(0)) s.troco = s.troco.plus(troco);
  }

  // O cadastro de cada forma com valor (todas as pendências de uma vez).
  for (const s of somas.values()) {
    const forma = formas.get(s.formaId);
    if (!forma) {
      pendente(
        'forma_desconhecida',
        `A forma ${s.descricao} dos pagamentos da sessão não está no cadastro.`,
        s.formaId,
      );
      continue;
    }
    if (s.principal.gt(0) || s.troco.gt(0)) {
      const problema = problemaPlano(forma.plano);
      if (problema)
        pendente(
          problema,
          problema === 'plano_ausente'
            ? `A forma ${s.descricao} não tem plano de contas: escolha o plano no cadastro da forma.`
            : `O plano de contas da forma ${s.descricao} está inativo ou não é analítico.`,
          s.formaId,
        );
    }
    if (s.principal.isNeg() || s.gorjeta.isNeg() || s.troco.isNeg())
      pendente(
        'valor_invalido',
        `Os pagamentos em ${s.descricao} da sessão somam um valor negativo.`,
        s.formaId,
      );
    if (s.gorjeta.gt(0) && problemaPlano(contexto.planoGorjetas))
      pendente(
        'plano_gorjeta_ausente',
        'O plano "Gorjetas a repassar" não existe ou está inativo: a gorjeta da sessão não tem onde cair.',
        s.formaId,
      );
    const recebe = s.principal.gt(0) || s.gorjeta.gt(0);
    const conta = s.dinheiro ? contexto.caixaLoja : forma.contaCorrente;
    if (recebe && !conta)
      pendente(
        'conta_corrente_ausente',
        s.dinheiro
          ? 'A loja da sessão não tem a conta "Caixa – loja", onde entra o dinheiro.'
          : `A forma ${s.descricao} não tem conta corrente: escolha a conta no cadastro da forma.`,
        s.formaId,
      );
    else if (recebe && !conta!.ativa)
      pendente(
        'conta_corrente_inativa',
        s.dinheiro
          ? 'A conta "Caixa – loja" da loja da sessão está inativa.'
          : `A conta corrente da forma ${s.descricao} está inativa.`,
        s.formaId,
      );
    if (s.troco.gt(0) && (!contexto.caixaLoja || !contexto.caixaLoja.ativa))
      pendente(
        contexto.caixaLoja ? 'conta_corrente_inativa' : 'conta_corrente_ausente',
        contexto.caixaLoja
          ? 'A conta "Caixa – loja" da loja da sessão está inativa.'
          : 'A loja da sessão não tem a conta "Caixa – loja", de onde saiu o troco em dinheiro.',
        s.formaId,
      );
  }
  if (pendencias.length) return { situacao: 'pendente', pendencias, anotacoes };

  // O que já foi gravado, por parte e forma: a soma e a maior sequência.
  const gravado = new Map<string, { soma: Dec; maior: number }>();
  for (const k of contexto.contasGravadas) {
    const item = lerItemContaSessao(k.origemItem);
    if (!item) continue;
    const chave = `${item.parte}:${item.formaId}`;
    const g = gravado.get(chave) ?? { soma: dec(0), maior: 0 };
    g.soma = g.soma.plus(dec(k.valorTotal));
    g.maior = Math.max(g.maior, item.sequencia);
    gravado.set(chave, g);
  }

  const contas: ContaEsperadaDaSessao[] = [];
  const rotuloCaixa = `caixa ${dois(sessao.numeroCaixa)} – ${diaMes(sessao.diaOperacional)}`;
  const documento = cortar(
    `L${dois(sessao.lojaCodigo)}-C${dois(sessao.numeroCaixa)} ${sessao.diaOperacional}`,
    40,
  );
  const vistas = new Set<string>();
  for (const s of [...somas.values()].sort((a, b) => (a.formaId < b.formaId ? -1 : 1))) {
    const forma = formas.get(s.formaId)!;
    const partes: [ParteContaSessao, Dec][] = [
      ['forma', s.principal],
      ['gorjeta', s.gorjeta],
      ['troco', s.troco],
    ];
    for (const [parte, esperado] of partes) {
      const chave = `${parte}:${s.formaId}`;
      vistas.add(chave);
      const g = gravado.get(chave) ?? { soma: dec(0), maior: 0 };
      const falta = esperado.minus(g.soma);
      if (falta.isNeg()) {
        anotacoes.push({
          tipo: 'sessao_acima_das_vendas',
          formaPagamentoId: s.formaId,
          mensagem:
            `As contas da sessão em ${s.descricao} (${parte}) somam ${d2(g.soma)} e as vendas, ${d2(esperado)}: ` +
            'a diferença fica para a conferência.',
        });
        continue;
      }
      if (!falta.gt(0)) continue;
      const sequencia = g.maior + 1;
      const valor = d2(falta);
      const complemento = sequencia > 1 ? ` (complemento ${sequencia})` : '';
      const dinheiroDaLoja = s.dinheiro || parte === 'troco';
      const contaCorrente = minusculo((dinheiroDaLoja ? contexto.caixaLoja : forma.contaCorrente)!.id);
      const plano = parte === 'gorjeta' ? contexto.planoGorjetas! : forma.plano!;
      const descricao =
        parte === 'forma'
          ? `${s.descricao} – ${rotuloCaixa}`
          : parte === 'gorjeta'
            ? `Gorjeta – ${s.descricao} – ${rotuloCaixa}`
            : `Troco em dinheiro de ${s.descricao} – ${rotuloCaixa}`;
      contas.push({
        parte,
        formaPagamentoId: s.formaId,
        sequencia,
        conta: {
          tipo: parte === 'troco' ? 'pagar' : 'receber',
          origem: 'sessao_caixa',
          origemId: minusculo(sessao.id),
          origemItem: itemContaSessao(parte, s.formaId, sequencia),
          pessoaId: null,
          descricao: cortar(`${descricao}${complemento}`, 150),
          documento,
          lojaId: minusculo(sessao.lojaId),
          planoContasId: minusculo(plano.id),
          dataLancamento: sessao.diaOperacional,
          competencia: `${sessao.diaOperacional.slice(0, 7)}-01`,
          formaPagamentoId: s.formaId,
          contaCorrentePrevistaId: contaCorrente,
          taxaPct: null,
          diasRecebimento: null,
          vendaId: null,
          parcelas: [{ vencimento: sessao.diaOperacional, valor, formaPagamentoId: s.formaId }],
        },
        baixa: {
          dataPagamento: sessao.diaOperacional,
          valorPago: valor,
          juros: ZERO,
          multa: ZERO,
          desconto: ZERO,
          contaCorrenteId: contaCorrente,
          formaPagamentoId: s.formaId,
          origem: 'fechamento',
        },
      });
    }
  }
  // O gravado de uma forma que as vendas da sessão já não somam (todas refeitas em outra venda, por exemplo).
  for (const [chave, g] of gravado)
    if (!vistas.has(chave) && g.soma.gt(0)) {
      const formaId = chave.slice(chave.indexOf(':') + 1);
      anotacoes.push({
        tipo: 'sessao_acima_das_vendas',
        formaPagamentoId: formaId,
        mensagem: `As contas da sessão (${chave}) somam ${d2(g.soma)} e as vendas, nada: a diferença fica para a conferência.`,
      });
    }
  return { situacao: 'lancar', contas, anotacoes };
}
