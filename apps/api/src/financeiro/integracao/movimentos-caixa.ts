/**
 * O dinheiro que entra e sai da gaveta fora das vendas: o gerador puro da **abertura**, da **sangria** (e da sangria de
 * fechamento) e do **reforço** (Fase 4, F4-B16; ERP 14.10; SYNC 10.1, 10.3; F4-Q3 = D296; README da API › decisão
 * 324). Com a `financeiro.conta_destino_sangria` da loja (o cofre ou o banco), cada movimento vira uma transferência
 * entre a "Caixa – loja" e essa conta; sem ela, nenhum lança (o dinheiro nunca saiu da "Caixa – loja"). Não lê nem
 * grava o banco: `aplicarFinanceiroDoMovimento` passa o movimento e o contexto, e o núcleo (`transferir`, F4-B3)
 * grava os dois lados, idempotente pelo `movimento_caixa` (o `origem_id` dos dois).
 *
 * - **Sangria** e **sangria de fechamento**: "Caixa – loja" → conta de destino (origem `sangria`).
 * - **Reforço**: conta de destino → "Caixa – loja" (origem `reforco`).
 * - **Abertura**: conta de destino → "Caixa – loja" pelo fundo **menos o dinheiro que o turno anterior do mesmo caixa
 *   deixou na gaveta** (o `valor_caixa` do fechamento dele: zero com "Zera caixa = sim", quando a `sangria_fechamento`
 *   já levou tudo ao cofre; o fundo inteiro na troca de turno). Só a diferença positiva lança: a negativa (dinheiro que
 *   sumiu entre os turnos) é assunto da conferência.
 * - **Cancelado** (`caixa.movimento_cancelado`): a transferência gravada é estornada (dois movimentos inversos, origem
 *   `estorno`); a que nunca foi gravada (o movimento de antes da integração, a loja sem destino) não tem o que estornar.
 * - O `estorno_venda` e a `devolucao_troca` da gaveta não lançam aqui: o estorno da venda cancelada
 *   (`aplicarEstornoDaVenda`) e a saída da troca e do resgate de vale em dinheiro (`aplicarDevolucaoDaGaveta`) os lançam
 *   (F4-B17, `aplicar-estornos.ts`; README da API › decisão 325); o dinheiro da gaveta usado para pagar despesa (ERP
 *   15.3) não existe como movimento no caixa.
 */
import { dec, decTexto, type OrigemMovimentoContaCorrente } from '@genesis/shared';
import { cortar, reais } from '../comum.js';
import type { ContaCorrenteDoFinanceiro } from './venda.js';

/** Os tipos de `movimentos_caixa` que lançam aqui (os da devolução, no `aplicar-estornos.ts`; os outros não movem a conta). */
export const TIPOS_MOVIMENTO_CAIXA_FINANCEIRO = [
  'abertura',
  'reforco',
  'sangria',
  'sangria_fechamento',
] as const;
export type TipoMovimentoCaixaFinanceiro = (typeof TIPOS_MOVIMENTO_CAIXA_FINANCEIRO)[number];

/** A origem do movimento da conta corrente de cada tipo (a sangria de fechamento é uma sangria). */
export const ORIGEM_DO_MOVIMENTO_CAIXA: Record<
  TipoMovimentoCaixaFinanceiro,
  Extract<OrigemMovimentoContaCorrente, 'sangria' | 'reforco' | 'abertura'>
> = {
  abertura: 'abertura',
  reforco: 'reforco',
  sangria: 'sangria',
  sangria_fechamento: 'sangria',
};

export const ehMovimentoCaixaFinanceiro = (tipo: string): tipo is TipoMovimentoCaixaFinanceiro =>
  (TIPOS_MOVIMENTO_CAIXA_FINANCEIRO as readonly string[]).includes(tipo);

/** O movimento como o gerador o lê (`movimentos_caixa`). */
export interface MovimentoCaixaDoFinanceiro {
  id: string;
  tipo: string;
  valor: string;
  cancelado: boolean;
  numeroCaixa: number;
}

export interface ContextoMovimentoCaixa {
  lojaId: string;
  /** O dia operacional da sessão do movimento (a data dos dois lados, a do extrato por turno). */
  diaOperacional: string;
  caixaLoja: ContaCorrenteDoFinanceiro | null;
  /** A `financeiro.conta_destino_sangria` da loja; `null` = não configurada (nada lança). */
  contaDestino: ContaCorrenteDoFinanceiro | null;
  /** A chave aponta uma conta que não existe mais (excluída): pendência, não "sem destino". */
  contaDestinoExcluida: boolean;
  /** Só na abertura: o dinheiro que o turno anterior do mesmo caixa deixou na gaveta. */
  deixadoPeloTurnoAnterior: string;
}

/** Por que o movimento ficou pendente (o `FINANCEIRO_PENDENTE` da sessão do movimento). */
export type MotivoPendenciaMovimento =
  | 'conta_corrente_ausente'
  | 'conta_corrente_inativa'
  | 'conta_destino_ausente'
  | 'conta_destino_inativa'
  | 'conta_destino_igual';

export interface PendenciaMovimento {
  motivo: MotivoPendenciaMovimento;
  mensagem: string;
}

/** Por que o movimento não lança nada. */
export type MotivoSemLancamento =
  'tipo_sem_financeiro' | 'sem_destino' | 'coberto_pelo_turno_anterior' | 'valor_zero';

/** A transferência a gravar (a entrada do `transferir` do núcleo, com a marca da integração). */
export interface TransferenciaEsperada {
  origemContaId: string;
  destinoContaId: string;
  valor: string;
  data: string;
  descricao: string;
  lojaId: string;
  origem: 'sangria' | 'reforco' | 'abertura';
  origemId: string;
  /** O lado da "Caixa – loja" (o `movimentos_caixa.movimento_conta_corrente_id` aponta esse). */
  ladoCaixaLoja: 'saida' | 'entrada';
}

export type FinanceiroDoMovimento =
  | { situacao: 'nada'; motivo: MotivoSemLancamento }
  | { situacao: 'transferir'; transferencia: TransferenciaEsperada }
  | { situacao: 'estornar'; origem: 'sangria' | 'reforco' | 'abertura' }
  | { situacao: 'pendente'; pendencias: PendenciaMovimento[] };

const minusculo = (v: string) => v.toLowerCase();
const NOMES: Record<TipoMovimentoCaixaFinanceiro, string> = {
  abertura: 'Abertura (fundo de troco)',
  reforco: 'Reforço',
  sangria: 'Sangria',
  sangria_fechamento: 'Sangria do fechamento',
};

/** O financeiro esperado do movimento de caixa (ver o cabeçalho). */
export function financeiroDoMovimentoCaixa(
  m: MovimentoCaixaDoFinanceiro,
  ctx: ContextoMovimentoCaixa,
): FinanceiroDoMovimento {
  if (!ehMovimentoCaixaFinanceiro(m.tipo)) return { situacao: 'nada', motivo: 'tipo_sem_financeiro' };
  const origem = ORIGEM_DO_MOVIMENTO_CAIXA[m.tipo];
  // O cancelado estorna o que houver, com ou sem a conta de destino de hoje (a de quando foi gravado vale).
  if (m.cancelado) return { situacao: 'estornar', origem };
  if (!ctx.contaDestino && !ctx.contaDestinoExcluida) return { situacao: 'nada', motivo: 'sem_destino' };

  const valor =
    m.tipo === 'abertura' ? dec(m.valor).minus(dec(ctx.deixadoPeloTurnoAnterior || 0)) : dec(m.valor);
  if (!valor.gt(0))
    return { situacao: 'nada', motivo: m.tipo === 'abertura' ? 'coberto_pelo_turno_anterior' : 'valor_zero' };

  const pendencias: PendenciaMovimento[] = [];
  if (!ctx.contaDestino)
    pendencias.push({
      motivo: 'conta_destino_ausente',
      mensagem:
        'A conta de destino da sangria da loja foi excluída: escolha outra em Configurações › Financeiro.',
    });
  else if (!ctx.contaDestino.ativa)
    pendencias.push({
      motivo: 'conta_destino_inativa',
      mensagem: 'A conta de destino da sangria da loja está inativa.',
    });
  if (!ctx.caixaLoja)
    pendencias.push({
      motivo: 'conta_corrente_ausente',
      mensagem:
        'A loja do caixa não tem a conta "Caixa – loja", de onde sai e aonde volta o dinheiro da gaveta.',
    });
  else if (!ctx.caixaLoja.ativa)
    pendencias.push({
      motivo: 'conta_corrente_inativa',
      mensagem: 'A conta "Caixa – loja" da loja do caixa está inativa.',
    });
  else if (ctx.contaDestino && minusculo(ctx.contaDestino.id) === minusculo(ctx.caixaLoja.id))
    pendencias.push({
      motivo: 'conta_destino_igual',
      mensagem:
        'A conta de destino da sangria da loja é a própria "Caixa – loja": escolha o cofre ou o banco.',
    });
  if (pendencias.length) return { situacao: 'pendente', pendencias };

  const caixa = minusculo(ctx.caixaLoja!.id);
  const destino = minusculo(ctx.contaDestino!.id);
  const saiDaGaveta = origem === 'sangria';
  const texto = decTexto(valor, 2);
  const dia = `${ctx.diaOperacional.slice(8, 10)}/${ctx.diaOperacional.slice(5, 7)}`;
  return {
    situacao: 'transferir',
    transferencia: {
      origemContaId: saiDaGaveta ? caixa : destino,
      destinoContaId: saiDaGaveta ? destino : caixa,
      valor: texto,
      data: ctx.diaOperacional,
      descricao: cortar(
        `${NOMES[m.tipo]} do caixa ${String(m.numeroCaixa).padStart(2, '0')} – ${dia}: ${reais(texto)}`,
        150,
      ),
      lojaId: minusculo(ctx.lojaId),
      origem,
      origemId: minusculo(m.id),
      ladoCaixaLoja: saiDaGaveta ? 'saida' : 'entrada',
    },
  };
}
