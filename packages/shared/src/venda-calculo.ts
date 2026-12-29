/**
 * O cálculo da venda em decimal (ADR-05), com paridade com o caixa (Fase 3, F3-B54; PDV 10.2, 10.4, 10.5, 10.9.1,
 * 10.9.2, 11.3, 11.3.1, 12.2–12.4; MD 3.11): a regra de preço (`MotorPreco`), o valor da linha, o combo
 * (`Venda.AdicionarCombo` e `RateioCombo`), a ficha técnica (`Venda.ComponentesEstoque`), o rateio do desconto e do
 * acréscimo no total (`Rateio`) e os totais (`Venda.Recalcular`). É a conta que a venda do ERP faz na tela e que a API
 * refaz pelo cadastro ao gravar (F3-B56, F3-B57): uma regra só, conferida pelos dois lados nos vetores de
 * `packages/shared/testes/precos/` (`venda-calculo.spec.ts` e os `*VetoresTests` do PDV).
 *
 * Sem promoção automática (F3-Q40 = D110): a venda do ERP usa o preço da loja, a quantidade, o mix, o atacado e a
 * embalagem; a promoção vira desconto manual. Sem o gelado (marca só do caixa) e sem o casco (o ERP não cobra nem
 * empresta casco, plano › Padrões). Tudo entra como {@link Valor} e sai em texto com as casas da coluna (2 dinheiro, 3
 * quantidade, 4 preço), pronto para o banco e para o payload; as contas intermediárias ficam em `Dec`, sem arredondar.
 */

import { Dec, dec, decTexto, type Valor } from './decimal.js';
import type { ORIGENS_DESCONTO_TOTAL_VENDA, ORIGENS_PRECO_ITEM } from './sync/eventos.js';

/** `itens_venda.origem_preco` (MD 3.11.3): as da regra 11.3 e as que ela não recalcula (manual, balança, orçamento, combo). */
export type OrigemPrecoItem = (typeof ORIGENS_PRECO_ITEM)[number];

/** As origens que disputam pela regra 11.3 (o `parcelado` substitui todas quando vale, passo 9). */
export type OrigemPrecoRegra =
  'embalagem' | 'promocional' | 'grupo_mix' | 'quantidade' | 'atacado' | 'loja' | 'varejo' | 'parcelado';

/** A regra que recusou a conta ({@link ErroCalculoVenda}). */
export type CodigoErroCalculoVenda =
  | 'QUANTIDADE_INVALIDA'
  | 'VALOR_BRUTO_INVALIDO'
  | 'PRECO_INVALIDO'
  | 'COMBO_INVALIDO'
  | 'COMBO_ABAIXO_DO_MINIMO'
  /** O desconto do item fora das bordas (R$ ou %), ou dado numa linha de combo. */
  | 'DESCONTO_ITEM_INVALIDO'
  /** O desconto no total (do operador ou do cliente) zero, negativo ou fora das casas. */
  | 'DESCONTO_INVALIDO'
  /** O desconto no total acima do máximo que deixa todo item com R$ 0,01. */
  | 'DESCONTO_ACIMA_DO_MAXIMO'
  | 'ACRESCIMO_INVALIDO'
  | 'FRETE_INVALIDO'
  | 'SEM_ITENS';

/**
 * Uma regra de negócio do cálculo recusou a conta (o `RegraNegocioException` do caixa). A mensagem é a do caixa onde ele
 * tem a mesma regra, com o número do item quando a regra é de um item (o ERP manda a venda inteira de uma vez, e a tela
 * precisa saber qual linha); o frete e o desconto do cliente, que o caixa não tem, têm mensagem própria. A API devolve
 * 422 com a `mensagem`; o `codigo` diz qual regra (o valor inválido e o acima do máximo têm códigos separados), para a
 * tela marcar o campo e para os testes.
 */
export class ErroCalculoVenda extends Error {
  constructor(
    readonly codigo: CodigoErroCalculoVenda,
    mensagem: string,
  ) {
    super(mensagem);
    this.name = 'ErroCalculoVenda';
  }
}

// ---------------------------------------------------------------- números (o `Arredondamento` e o `NumeroBr` do caixa)

const CENTAVO = dec('0.01');
/**
 * `Venda.QuantidadeMaxima` do caixa: 9.999,999 por linha (já com o fator da embalagem), a regra que a venda do ERP
 * aplica ao incluir a linha. Não é o `QUANTIDADE_MAXIMA_LINHA_PDV` do contrato (`sync/eventos.ts`, 9.999.999,999): esse é
 * o teto que a nuvem aceita no evento, com margem acima do que o caixa produz.
 */
export const QUANTIDADE_MAXIMA_LINHA_CAIXA = '9999.999';
/** `RegrasPrecoManual.PrecoMaximo` do caixa: o preço digitado (o do Solicita preço e o do Alterar preço) até R$ 999.999,99. */
export const PRECO_MANUAL_MAXIMO = '999999.99';
/** `Venda.ValorBrutoMaximo` do caixa: o `valor_bruto` que cabe nos 13 dígitos inteiros do contrato. */
export const VALOR_BRUTO_MAXIMO = '9999999999999.99';

const arred = (v: Dec, casas: number) => v.toDecimalPlaces(casas);
const arred2 = (v: Dec) => arred(v, 2);
const arred3 = (v: Dec) => arred(v, 3);
const arred4 = (v: Dec) => arred(v, 4);
const t2 = (v: Dec) => decTexto(v, 2);
const t3 = (v: Dec) => decTexto(v, 3);
const t4 = (v: Dec) => decTexto(v, 4);
/** `Arredondamento.CabeEm`: o valor já está nas casas (sem nada além delas). */
const cabeEm = (v: Dec, casas: number) => v.toDecimalPlaces(casas).eq(v);
/** `Arredondamento.ValorDoPercentual`: arred2(base × pct ÷ 100). */
export function valorDoPercentual(base: Valor, pct: Valor): string {
  return t2(dec(base).times(dec(pct)).div(100));
}
const somar = (xs: readonly Dec[]) => xs.reduce((s, x) => s.plus(x), dec(0));
/** "1.234,56" (o `NumeroBr.Dinheiro` das mensagens do caixa). */
function dinheiroBr(v: Dec): string {
  const [inteiro, centavos] = v.abs().toFixed(2).split('.') as [string, string];
  return `${v.isNeg() ? '-' : ''}${inteiro.replace(/\B(?=(\d{3})+(?!\d))/g, '.')},${centavos}`;
}

// ---------------------------------------------------------------- preço (MotorPreco, PDV 11.3)

/**
 * Desempate do PDV 11.3 (passo 10): embalagem > promocional > grupo_mix > quantidade > atacado > loja > varejo. O
 * `parcelado` (passo 9) não disputa: quando vale, substitui todos.
 */
export const ORDEM_DESEMPATE_PRECO: readonly OrigemPrecoRegra[] = [
  'embalagem',
  'promocional',
  'grupo_mix',
  'quantidade',
  'atacado',
  'loja',
  'varejo',
];

/** Origens em que a quantidade (do produto ou do grupo) definiu o preço (`OrigemPreco.PorQuantidade`). */
export function origemPorQuantidade(origem: OrigemPrecoItem): boolean {
  return origem === 'atacado' || origem === 'quantidade' || origem === 'grupo_mix';
}

export interface FaixaPrecoDec {
  lojaId: string | null;
  quantidadeInicial: Valor;
  quantidadeFinal: Valor | null;
  preco: Valor;
}

/** O produto na regra de preço; os campos de `ProdutoPrecoCalculo` (`precos.ts`) com {@link Valor}. */
export interface ProdutoPrecoDec {
  precoVenda: Valor;
  /** Preço da loja (`produtos_lojas.preco_venda`); vence o varejo como base. */
  precoLoja?: Valor | null;
  precoPromocional?: Valor | null;
  promocaoVigente?: boolean;
  precoAtacado?: Valor | null;
  qtdMinimaAtacado?: Valor | null;
  faixas?: readonly FaixaPrecoDec[];
  /** Grupo **ativo** do produto (mix); inativo = nulo (cada produto conta só a própria quantidade). */
  grupo?: { modo: 'produto' | 'grupo'; faixas: readonly FaixaPrecoDec[] } | null;
  /** `produtos.preco_parcelado`: vale só no pagamento parcelado (`parametros.parcelado`). */
  precoParcelado?: Valor | null;
}

export interface ParametrosPrecoDec {
  usaPrecoVolume: boolean;
  lojaId: string | null;
  /** `vendas.tipo_preco` do `F8` (PDV 11.2): `atacado` põe o candidato atacado sem a quantidade mínima. */
  tipoPreco?: 'varejo' | 'atacado';
  /** O pagamento em mais de uma parcela (PDV 11.2; F3-B18): o `precoParcelado > 0` substitui os candidatos. */
  parcelado?: boolean;
}

/**
 * A embalagem lida na linha (fardo, PDV 10.2): o preço dela entra como candidato, `preço ÷ fator` sem arredondar (o
 * valor da linha é o da embalagem, {@link valorDaLinha}). Sem preço, o fator só multiplica a quantidade.
 */
export interface EmbalagemPrecoDec {
  fator: Valor;
  preco: Valor | null;
}

/**
 * O preço digitado (PDV 10.4, 10.5): nunca recalculado, `origem_preco = 'manual'`. As bordas são as do caixa
 * (`RegrasPrecoManual.ValidarPreco`): maior que zero, até 2 casas e até {@link PRECO_MANUAL_MAXIMO}.
 * - Com `digitado` (o genérico e o "Solicita preço", a linha nasce com ele): a tabela é o próprio digitado, e o adicional
 *   dos complementos entra por cima dele (`IncluirComPrecoDigitado`: digitado + acréscimo no unitário e na tabela).
 * - Sem (o "Alterar preço", Ctrl+F6 no caixa): o número digitado já é o preço unitário inteiro, com os adicionais dentro
 *   (`Venda.AlterarPrecoItem` grava `preco_unitario = preço`); a tabela fica a da regra com os adicionais, e no atacado,
 *   na faixa, no mix e na embalagem o varejo com os adicionais, se maior (`ItemVenda.PrecoTabelaParaPrecoManual`): a
 *   redução é medida contra ela no limite de desconto (12.3).
 */
export interface PrecoManualDec {
  preco: Valor;
  digitado?: boolean;
}

export interface CandidatoPrecoDec {
  origem: OrigemPrecoRegra;
  preco: Dec;
  limiar?: Dec;
}

export interface PrecoResolvidoDec {
  /** Preço unitário; na embalagem, `preço ÷ fator` sem arredondar. No manual, o digitado. */
  preco: Dec;
  origem: OrigemPrecoItem;
  /**
   * Qual preço manual ({@link PrecoManualDec}): o `digitado` recebe os adicionais dos complementos por cima; o `alterado`
   * (Ctrl+F6) já é o unitário inteiro. Nulo sem preço manual.
   */
  manual: 'digitado' | 'alterado' | null;
  /** `preco_tabela` antes da camada de acréscimos: o preço da regra, salvo no manual ({@link PrecoManualDec}). */
  precoTabela: Dec;
  /** Varejo (loja ?? produto): o `PrecoVarejo` do caixa, exibido riscado ao lado do atacado e do mix. */
  precoVarejo: Dec;
  /** `quantidade_referencia_preco`: a Q (ou a do grupo) que definiu o preço; nulo no atacado do `F8` e no manual. */
  quantidadeReferencia: Dec | null;
  /** A soma do grupo definiu o preço (`grupo_preco_quantidade_id` vai na linha). */
  porGrupo: boolean;
  /** A quantidade da faixa ou do atacado aplicada ("12" de "ATAC 12+"). */
  limiar: Dec | null;
  /** Os candidatos da regra (sem o manual, que não disputa). */
  candidatos: CandidatoPrecoDec[];
  /** A origem que a regra daria sem o preço manual (a do `preco_tabela` do manual). */
  origemRegra: OrigemPrecoRegra;
}

/** A faixa que vale para a quantidade: a da loja prevalece sobre a geral; entre faixas que se tocam, a de maior início. */
export function faixaAplicavelDec<F extends FaixaPrecoDec>(
  faixas: readonly F[] | undefined,
  quantidade: Valor,
  lojaId: string | null,
): F | null {
  const q = dec(quantidade);
  if (!faixas?.length || !q.gt(0)) return null;
  // Limites inclusivos (PDV 11.3: `qtd_inicial ≤ Q ≤ qtd_final`, `FaixaPreco.Contem`).
  const contem = (f: F) =>
    q.gte(dec(f.quantidadeInicial)) && (f.quantidadeFinal === null || q.lte(dec(f.quantidadeFinal)));
  const maior = (l: F[]) =>
    l.reduce<F | null>((m, f) => (!m || dec(f.quantidadeInicial).gt(dec(m.quantidadeInicial)) ? f : m), null);
  return (
    (lojaId ? maior(faixas.filter((f) => f.lojaId === lojaId && contem(f))) : null) ??
    maior(faixas.filter((f) => f.lojaId === null && contem(f)))
  );
}

/** O preço positivo do cadastro (`preco is > 0m`); nulo, vazio e zero não valem. */
const positivo = (v: Valor | null | undefined): Dec | null => {
  if (v === null || v === undefined || v === '') return null;
  const d = dec(v);
  return d.gt(0) ? d : null;
};

/**
 * Preço unitário da linha pela regra do PDV 11.3 (passos 3–10), o `MotorPreco.Resolver` do caixa: vale o **menor**
 * candidato (varejo ou loja, promocional vigente, faixa por quantidade, faixa do mix, atacado e a embalagem lida), com o
 * desempate {@link ORDEM_DESEMPATE_PRECO}; no parcelado (passo 9), o preço parcelado substitui todos; o preço manual,
 * quando há, fica por cima de tudo ({@link PrecoManualDec}). `qtdTotal` é a soma do produto na venda (em unidade base,
 * a embalagem já multiplicada); `qtdGrupo`, a de todos os membros do grupo ativo (nulo sem grupo).
 */
export function resolverPrecoDec(
  p: ProdutoPrecoDec,
  qtdTotal: Valor,
  qtdGrupo: Valor | null,
  parametros: ParametrosPrecoDec,
  opcoes: { embalagem?: EmbalagemPrecoDec | null; manual?: PrecoManualDec | null } = {},
): PrecoResolvidoDec {
  const grupo = p.grupo ?? null;
  const somaDoGrupo = grupo !== null && qtdGrupo !== null;
  const qGrupo = qtdGrupo === null ? null : dec(qtdGrupo);
  const q = somaDoGrupo && grupo.modo === 'produto' ? qGrupo! : dec(qtdTotal);
  const precoLoja = p.precoLoja === null || p.precoLoja === undefined ? null : dec(p.precoLoja);
  const precoVarejo = precoLoja ?? dec(p.precoVenda);
  const candidatos: CandidatoPrecoDec[] = [
    { origem: precoLoja !== null ? 'loja' : 'varejo', preco: precoVarejo },
  ];
  const promocional = positivo(p.precoPromocional);
  if (p.promocaoVigente && promocional) candidatos.push({ origem: 'promocional', preco: promocional });
  if (parametros.usaPrecoVolume) {
    const f = faixaAplicavelDec(p.faixas, q, parametros.lojaId);
    if (f) candidatos.push({ origem: 'quantidade', preco: dec(f.preco), limiar: dec(f.quantidadeInicial) });
  }
  if (parametros.usaPrecoVolume && somaDoGrupo && grupo.modo === 'grupo') {
    const f = faixaAplicavelDec(grupo.faixas, qGrupo!, parametros.lojaId);
    if (f) candidatos.push({ origem: 'grupo_mix', preco: dec(f.preco), limiar: dec(f.quantidadeInicial) });
  }
  const atacado = positivo(p.precoAtacado);
  if (atacado) {
    // O `F8` Atacado (PDV 11.2; F3-B17): o candidato entra sem a quantidade mínima, e o menor continua valendo.
    if (parametros.tipoPreco === 'atacado') candidatos.push({ origem: 'atacado', preco: atacado });
    else if (p.qtdMinimaAtacado != null && p.qtdMinimaAtacado !== '' && q.gte(dec(p.qtdMinimaAtacado))) {
      candidatos.push({ origem: 'atacado', preco: atacado, limiar: dec(p.qtdMinimaAtacado) });
    }
  }
  const embalagem = opcoes.embalagem ?? null;
  const precoEmbalagem = embalagem ? positivo(embalagem.preco) : null;
  if (embalagem && precoEmbalagem && dec(embalagem.fator).gt(0)) {
    // O preço do fardo por unidade, sem arredondar (`precoEmbalagem / embalagem.Fator`): 37,90 ÷ 12 perde para um
    // atacado de 3,1583, que um arredondamento a 4 casas empataria (e daria à embalagem pelo desempate).
    candidatos.push({ origem: 'embalagem', preco: precoEmbalagem.div(dec(embalagem.fator)) });
  }

  let vencedor: CandidatoPrecoDec;
  const parcelado = parametros.parcelado ? positivo(p.precoParcelado) : null;
  if (parcelado) {
    // Passo 9 (PDV 11.2, 11.3; F3-B18; D74): o preço do parcelamento, não o menor.
    vencedor = { origem: 'parcelado', preco: parcelado };
    candidatos.push(vencedor);
  } else {
    vencedor = [...candidatos].sort(
      (a, b) =>
        a.preco.comparedTo(b.preco) ||
        ORDEM_DESEMPATE_PRECO.indexOf(a.origem) - ORDEM_DESEMPATE_PRECO.indexOf(b.origem),
    )[0]!;
  }

  let quantidadeReferencia: Dec | null = null;
  let porGrupo = false;
  if (vencedor.origem === 'grupo_mix') {
    quantidadeReferencia = qGrupo;
    porGrupo = true;
  } else if (origemPorQuantidade(vencedor.origem) && !(vencedor.origem === 'atacado' && !vencedor.limiar)) {
    // O atacado do F8 (sem o limiar) veio do tipo da venda, não da quantidade: a referência fica nula (decisão 234).
    quantidadeReferencia = q;
    porGrupo = somaDoGrupo && grupo.modo === 'produto';
  }
  const regra: PrecoResolvidoDec = {
    preco: vencedor.preco,
    origem: vencedor.origem,
    precoTabela: vencedor.preco,
    precoVarejo,
    quantidadeReferencia,
    porGrupo,
    limiar: vencedor.limiar ?? null,
    candidatos,
    origemRegra: vencedor.origem,
    manual: null,
  };
  const manual = opcoes.manual ?? null;
  if (!manual) return regra;
  const precoManual = precoManualValido(manual.preco);
  const precoTabela = manual.digitado
    ? precoManual
    : origemPorQuantidade(regra.origem) || regra.origem === 'embalagem'
      ? Dec.max(regra.precoTabela, precoVarejo)
      : regra.precoTabela;
  return {
    ...regra,
    preco: precoManual,
    origem: 'manual',
    manual: manual.digitado ? 'digitado' : 'alterado',
    precoTabela,
    quantidadeReferencia: null,
    porGrupo: false,
    limiar: null,
  };
}

/**
 * O preço manual pelas bordas do caixa (`RegrasPrecoManual.ValidarPreco`, com as mesmas mensagens): maior que zero, até 2
 * casas (é digitado em reais) e até {@link PRECO_MANUAL_MAXIMO}.
 */
function precoManualValido(preco: Valor): Dec {
  const p = dec(preco);
  if (!p.gt(0)) {
    throw new ErroCalculoVenda('PRECO_INVALIDO', 'Informe um preço maior que zero, por exemplo 12,50.');
  }
  if (!cabeEm(p, 2))
    throw new ErroCalculoVenda('PRECO_INVALIDO', 'O preço deve ter no máximo 2 casas decimais.');
  if (p.gt(dec(PRECO_MANUAL_MAXIMO))) {
    throw new ErroCalculoVenda(
      'PRECO_INVALIDO',
      `Preço acima do máximo do caixa (R$ ${dinheiroBr(dec(PRECO_MANUAL_MAXIMO))}). Confira o valor digitado.`,
    );
  }
  return p;
}

/**
 * Preço sem quantidade (o combo, PDV 10.9.1; o `MotorPreco.PrecoSemQuantidade`): varejo ou loja, ou o promocional
 * vigente quando é maior que zero e não passa do varejo (o kit não participa de atacado, faixas nem mix).
 */
export function precoSemQuantidade(p: {
  precoVenda: Valor;
  precoLoja?: Valor | null;
  precoPromocional?: Valor | null;
  promocaoVigente?: boolean;
}): { preco: string; origem: 'varejo' | 'loja' | 'promocional' } {
  const loja = p.precoLoja === null || p.precoLoja === undefined ? null : dec(p.precoLoja);
  const base = loja ?? dec(p.precoVenda);
  const promocional = positivo(p.precoPromocional);
  return p.promocaoVigente && promocional && promocional.lte(base)
    ? { preco: t4(promocional), origem: 'promocional' }
    : { preco: t4(base), origem: loja !== null ? 'loja' : 'varejo' };
}

// ---------------------------------------------------------------- a linha (Venda.AplicarPreco e ValorBrutoValido)

/** O motivo da quantidade inválida (`Venda.MotivoQuantidadeInvalida`); nulo quando vale. */
export function motivoQuantidadeInvalida(quantidade: Valor, fracionavel: boolean): string | null {
  const q = dec(quantidade);
  if (!q.gt(0) || q.gt(dec(QUANTIDADE_MAXIMA_LINHA_CAIXA))) {
    return 'Quantidade deve ser maior que zero e no máximo 9.999,999.';
  }
  if (!cabeEm(q, 3)) return 'Quantidade com no máximo 3 casas decimais.';
  return !fracionavel && !q.isInteger() ? 'Produto vendido por unidade, informe quantidade inteira.' : null;
}

function exigirQuantidade(quantidade: Valor, fracionavel: boolean): void {
  const motivo = motivoQuantidadeInvalida(quantidade, fracionavel);
  if (motivo) throw new ErroCalculoVenda('QUANTIDADE_INVALIDA', motivo);
}

/** `Venda.ValorBrutoValido`: arred2(quantidade × preço), com pelo menos R$ 0,01 e no máximo o do contrato. */
function valorBrutoValido(quantidade: Dec, preco: Dec): Dec {
  const bruto = arred2(quantidade.times(preco));
  if (bruto.lt(CENTAVO)) {
    throw new ErroCalculoVenda(
      'VALOR_BRUTO_INVALIDO',
      `Quantidade × preço resulta em R$ 0,00 (${quantidade.toString()} × ${preco.toString()}). Aumente a quantidade.`,
    );
  }
  if (bruto.gt(dec(VALOR_BRUTO_MAXIMO))) {
    throw new ErroCalculoVenda(
      'VALOR_BRUTO_INVALIDO',
      `Quantidade × preço passa do valor máximo de uma linha (${quantidade.toString()} × ${preco.toString()}). Confira o valor.`,
    );
  }
  return bruto;
}

export interface LinhaPrecificada {
  /** `preco_tabela` (4 casas): o da regra com os adicionais; no manual, {@link PrecoManualDec}. */
  precoTabela: string;
  /** `preco_unitario` (4 casas); na embalagem, arred4(valor ÷ quantidade). */
  precoUnitario: string;
  /** `valor_bruto` (2 casas). */
  valorBruto: string;
  origemPreco: OrigemPrecoItem;
  /** `quantidade_referencia_preco` (3 casas) ou nulo. */
  quantidadeReferencia: string | null;
}

/**
 * O valor da linha com o preço resolvido (`Venda.AplicarPreco`, a inclusão do preço digitado e o Alterar preço):
 * `valor_bruto = arred2(quantidade × preço)`, com os adicionais dos complementos por unidade (`acrescimoUnitario`, a
 * camada de acréscimos) no `preco_unitario` e no `preco_tabela`. Na embalagem vencedora o preço do fardo é autoritativo
 * (10.2): `valor = arred2(preço do fardo × quantidade ÷ fator + acréscimo × quantidade)` e o unitário sai em 4 casas,
 * então `valor_bruto` pode diferir de um centavo de `quantidade × preco_unitario` (como no combo e na balança por valor).
 * No preço alterado (Ctrl+F6, `manual = 'alterado'`) o número digitado já é o unitário inteiro: os adicionais entram só no
 * `preco_tabela` (como no caixa), não no `preco_unitario`; no digitado da inclusão entram nos dois.
 */
export function valorDaLinha(
  resolvido: PrecoResolvidoDec,
  quantidade: Valor,
  opcoes: { embalagem?: EmbalagemPrecoDec | null; acrescimoUnitario?: Valor } = {},
): LinhaPrecificada {
  const q = dec(quantidade);
  const acrescimo = dec(opcoes.acrescimoUnitario ?? 0);
  const embalagem = opcoes.embalagem ?? null;
  const precoEmbalagem = embalagem ? positivo(embalagem.preco) : null;
  let preco: Dec;
  let bruto: Dec;
  let tabela: Dec;
  if (resolvido.origem === 'embalagem' && embalagem && precoEmbalagem) {
    bruto = arred2(precoEmbalagem.times(q.div(dec(embalagem.fator))).plus(acrescimo.times(q)));
    if (bruto.lt(CENTAVO)) {
      throw new ErroCalculoVenda(
        'VALOR_BRUTO_INVALIDO',
        'O valor da embalagem resulta em R$ 0,00. Confira o preço.',
      );
    }
    preco = arred4(bruto.div(q));
    tabela = preco;
  } else if (resolvido.manual === 'alterado') {
    // `Venda.AlterarPrecoItem`: `preco_unitario = preço` e `valor_bruto = arred2(q × preço)`, sem somar o adicional.
    preco = resolvido.preco;
    bruto = valorBrutoValido(q, preco);
    tabela = resolvido.precoTabela.plus(acrescimo);
  } else {
    preco = resolvido.preco.plus(acrescimo);
    bruto = valorBrutoValido(q, preco);
    tabela = resolvido.precoTabela.plus(acrescimo);
  }
  return {
    precoTabela: t4(tabela),
    precoUnitario: t4(preco),
    valorBruto: t2(bruto),
    origemPreco: resolvido.origem,
    quantidadeReferencia: resolvido.quantidadeReferencia ? t3(resolvido.quantidadeReferencia) : null,
  };
}

/**
 * A linha do item do orçamento com "Manter preços" (F3-B62; ERP 15.1 › Converter no ERP; D257, D258; README da API ›
 * decisão 291): as unidades até a quantidade do orçamento ficam com o preço dele e as que passarem dela entram pelo
 * cadastro (`precoCadastro`, o preço da regra com as quantidades da venda), como o item novo. O preço de volume que o
 * orçamento tinha e a venda perdeu (a quantidade reduzida abaixo da faixa, o outro item do mix que saiu: `precoCadastro`
 * − `precoCadastroOrcamento`, o da regra com as quantidades do orçamento) vai no `preco_tabela` das unidades do
 * orçamento, e o {@link calcularVenda} o conta no limite como a redução do preço manual; a diferença que não vem da
 * quantidade (o cadastro que subiu desde o orçamento) não conta. Com `m = min(q, q_orç)`, `e = q − m` e o adicional `a`
 * dos complementos por unidade: `valor_bruto = arred2(m × (p_orç + a) + e × (p_cad + a))`, o unitário em 4 casas (com
 * `e > 0`, como na embalagem, pode diferir de um centavo de `q × unitário`) e o `preco_tabela` truncado em 4 casas, para
 * o arredondamento não virar desconto nem redução.
 */
export function valorDaLinhaMantida(
  orcamento: { quantidade: Valor; precoUnitario: Valor },
  quantidade: Valor,
  precoCadastro: Valor,
  precoCadastroOrcamento: Valor,
  acrescimoUnitario: Valor = 0,
): LinhaPrecificada {
  const q = dec(quantidade);
  const qo = dec(orcamento.quantidade);
  const a = dec(acrescimoUnitario);
  const cadastro = dec(precoCadastro);
  const m = Dec.min(q, qo);
  const e = Dec.max(0, q.minus(m));
  const perda = Dec.max(0, cadastro.minus(dec(precoCadastroOrcamento)));
  const valor = m.times(dec(orcamento.precoUnitario).plus(a)).plus(e.times(cadastro.plus(a)));
  const unitario = valor.div(q);
  valorBrutoValido(q, unitario); // as bordas da linha (R$ 0,01 e o máximo)
  return {
    precoTabela: t4(valor.plus(m.times(perda)).div(q).toDecimalPlaces(4, Dec.ROUND_DOWN)),
    precoUnitario: t4(unitario),
    valorBruto: t2(arred2(valor)),
    origemPreco: 'orcamento',
    quantidadeReferencia: null,
  };
}

/**
 * O preço de 1 combo do orçamento com "Manter preços" (F3-B62): os combos até a quantidade do orçamento com o preço do
 * kit dele e os que passarem pelo preço do kit no cadastro (o kit não tem preço por quantidade, então não há preço de
 * volume a perder); a média, sem arredondar, que o {@link expandirCombo} multiplica e rateia.
 */
export function precoKitMantido(
  orcamento: { quantidade: Valor; precoUnitario: Valor },
  quantidade: Valor,
  precoCadastro: Valor,
): Dec {
  const q = dec(quantidade);
  if (!q.gt(0)) return dec(orcamento.precoUnitario); // a quantidade inválida é recusada no combo
  const m = Dec.min(q, dec(orcamento.quantidade));
  return m
    .times(dec(orcamento.precoUnitario))
    .plus(q.minus(m).times(dec(precoCadastro)))
    .div(q);
}

// ---------------------------------------------------------------- combo (Venda.AdicionarCombo, RateioCombo)

/** Uma linha do combo no rateio: peso = preço de varejo do componente escolhido × quantidade da linha. */
export interface PesoComponenteCombo {
  peso: Valor;
  quantidade: Valor;
}

/**
 * Rateio do valor do combo entre as linhas dos componentes (PDV 10.9.1; o `RateioCombo.Distribuir`): `valor_bruto =
 * arred2(valor × peso ÷ Σ pesos)`, a diferença de centavos na linha de maior peso (a primeira, no empate); sem nenhum
 * peso, pela quantidade; a linha que ficou abaixo de R$ 0,01 recebe um centavo tirado da maior parte (a primeira, no
 * empate). Σ partes = valor; toda linha com pelo menos R$ 0,01 (um `det` da NFC-e não tem `vProd` zero).
 */
export function ratearCombo(valor: Valor, linhas: readonly PesoComponenteCombo[]): string[] {
  const v = dec(valor);
  if (linhas.length === 0) throw new ErroCalculoVenda('COMBO_INVALIDO', 'Combo sem componentes.');
  if (!cabeEm(v, 2) || v.isNeg()) throw new ErroCalculoVenda('COMBO_INVALIDO', 'Valor do combo inválido.');
  if (linhas.some((l) => dec(l.peso).isNeg() || !dec(l.quantidade).gt(0))) {
    throw new ErroCalculoVenda('COMBO_INVALIDO', 'Peso negativo ou quantidade inválida no rateio do combo.');
  }
  if (v.lt(CENTAVO.times(linhas.length))) {
    throw new ErroCalculoVenda(
      'COMBO_ABAIXO_DO_MINIMO',
      `O preço do combo (R$ ${dinheiroBr(v)}) é menor que R$ 0,01 por componente — procure o gerente.`,
    );
  }
  const pesosInformados = linhas.map((l) => dec(l.peso));
  const pesos = somar(pesosInformados).gt(0) ? pesosInformados : linhas.map((l) => dec(l.quantidade));
  const soma = somar(pesos);
  const partes = pesos.map((p) => arred2(v.times(p).div(soma)));
  let ancora = 0;
  for (let i = 1; i < pesos.length; i++) if (pesos[i]!.gt(pesos[ancora]!)) ancora = i;
  partes[ancora] = partes[ancora]!.plus(v.minus(somar(partes)));
  for (let i = 0; i < partes.length; i++) {
    while (partes[i]!.lt(CENTAVO)) {
      let maior = 0;
      for (let j = 1; j < partes.length; j++) if (partes[j]!.gt(partes[maior]!)) maior = j;
      partes[maior] = partes[maior]!.minus(CENTAVO);
      partes[i] = partes[i]!.plus(CENTAVO);
    }
  }
  return partes.map(t2);
}

export interface OpcaoComboCalculo {
  /** `kit_alternativa_id`: nulo = o produto padrão da posição. */
  alternativaId: string | null;
  produtoId: string;
  variacaoId?: string | null;
  /** O preço de varejo do componente (`PrecoBase`: o da loja, senão o do produto): o peso do rateio. */
  precoVarejo: Valor;
  /** Acréscimo da alternativa por combo (4 casas, ≥ 0). */
  acrescimo?: Valor;
  /** O produto aceita quantidade fracionada (`Fracionavel` do caixa). */
  fracionavel?: boolean;
}

export interface PosicaoComboCalculo {
  /** `kit_componente_id`: a posição (`produtos_componentes.id`) que a linha preenche. */
  componenteId: string;
  /** O rótulo da posição ("Energético"), o da mensagem de escolha inválida (o `PosicaoCombo.Rotulo` do caixa). */
  rotulo: string;
  /** A quantidade da posição por combo. */
  quantidade: Valor;
  /** As opções na ordem do cadastro: 0 = o padrão, depois as alternativas ativas. */
  opcoes: readonly OpcaoComboCalculo[];
}

export interface ComboCalculo {
  kitProdutoId: string;
  kitDescricao: string;
  /** O preço de 1 combo sem acréscimos ({@link precoSemQuantidade} do kit). */
  precoKit: Valor;
  posicoes: readonly PosicaoComboCalculo[];
}

export interface LinhaCombo {
  produtoId: string;
  variacaoId: string | null;
  /** `quantidade` = quantidade de combos × a da posição (3 casas). */
  quantidade: string;
  precoTabela: string;
  /** arred4(valor da linha ÷ quantidade). */
  precoUnitario: string;
  origemPreco: 'kit_rateio';
  valorBruto: string;
  /** O peso do rateio por unidade (para a tela mostrar o varejo do componente). */
  precoVarejo: string;
  kitProdutoId: string;
  kitDescricao: string;
  kitQuantidade: string;
  /** `kit_preco_unitario`: o preço de 1 combo com os acréscimos das alternativas escolhidas. */
  kitPrecoUnitario: string;
  kitComponenteId: string;
  kitAlternativaId: string | null;
  kitAcrescimo: string;
}

/**
 * Expande o combo (kit, PDV 10.9.1; o `Venda.AdicionarCombo` do caixa): uma linha por posição com o produto escolhido,
 * `quantidade = combos × quantidade da posição`, e o valor do combo (`arred2(combos × (preço do kit + Σ acréscimos das
 * alternativas))`) rateado pelo varejo dos componentes ({@link ratearCombo}). As linhas não são recalculadas depois
 * (`kit_rateio`) e ficam fora do limite de desconto (o rateio não é desconto, 12.3). Quem chama dá o `kit_grupo_id`
 * comum e confere o cadastro (ativo, vendável, combo dentro de combo, componente proibido).
 *
 * @param escolhas Índice da opção escolhida em cada posição (0 = padrão), na ordem de `combo.posicoes`.
 */
export function expandirCombo(
  combo: ComboCalculo,
  escolhas: readonly number[],
  quantidadeCombos: Valor,
): { valor: string; precoUnitarioCombo: string; linhas: LinhaCombo[] } {
  if (combo.posicoes.length === 0) {
    throw new ErroCalculoVenda(
      'COMBO_INVALIDO',
      `${combo.kitDescricao} não tem composição de combo — procure o gerente.`,
    );
  }
  if (escolhas.length !== combo.posicoes.length) {
    throw new ErroCalculoVenda('COMBO_INVALIDO', 'Uma escolha por posição do combo.');
  }
  const precoKit = dec(combo.precoKit);
  if (!precoKit.gt(0)) {
    throw new ErroCalculoVenda(
      'PRECO_INVALIDO',
      `Produto sem preço — procure o supervisor (${combo.kitDescricao}).`,
    );
  }
  exigirQuantidade(quantidadeCombos, false);
  const qCombos = dec(quantidadeCombos);
  const opcoes = combo.posicoes.map((posicao, i) => {
    const indice = escolhas[i]!;
    const opcao = Number.isInteger(indice) ? posicao.opcoes[indice] : undefined;
    if (!opcao) throw new ErroCalculoVenda('COMBO_INVALIDO', `Escolha uma opção para "${posicao.rotulo}".`);
    const acrescimo = dec(opcao.acrescimo ?? 0);
    if (acrescimo.isNeg() || !cabeEm(acrescimo, 4)) {
      throw new ErroCalculoVenda('COMBO_INVALIDO', 'Acréscimo da alternativa inválido — procure o gerente.');
    }
    return { opcao, acrescimo };
  });
  const precoUnitarioCombo = precoKit.plus(somar(opcoes.map((o) => o.acrescimo)));
  const valor = arred2(qCombos.times(precoUnitarioCombo));
  const quantidades = combo.posicoes.map((p) => qCombos.times(dec(p.quantidade)));
  quantidades.forEach((q, i) => exigirQuantidade(q, opcoes[i]!.opcao.fracionavel ?? false));
  const valores = ratearCombo(
    valor,
    opcoes.map((o, i) => ({
      peso: dec(o.opcao.precoVarejo).times(quantidades[i]!),
      quantidade: quantidades[i]!,
    })),
  );
  return {
    valor: t2(valor),
    precoUnitarioCombo: t4(precoUnitarioCombo),
    linhas: opcoes.map(({ opcao, acrescimo }, i) => {
      const precoUnitario = t4(dec(valores[i]!).div(quantidades[i]!));
      return {
        produtoId: opcao.produtoId,
        variacaoId: opcao.variacaoId ?? null,
        quantidade: t3(quantidades[i]!),
        precoTabela: precoUnitario,
        precoUnitario,
        origemPreco: 'kit_rateio' as const,
        valorBruto: valores[i]!,
        precoVarejo: t4(dec(opcao.precoVarejo)),
        kitProdutoId: combo.kitProdutoId,
        kitDescricao: combo.kitDescricao,
        kitQuantidade: t3(qCombos),
        kitPrecoUnitario: t4(precoUnitarioCombo),
        kitComponenteId: combo.posicoes[i]!.componenteId,
        kitAlternativaId: opcao.alternativaId,
        kitAcrescimo: t4(acrescimo),
      };
    }),
  };
}

// ---------------------------------------------------------------- ficha técnica (Venda.ComponentesEstoque)

export interface ComponenteFichaCalculo {
  produtoId: string;
  variacaoId: string | null;
  /** A quantidade do insumo por unidade do produzido. */
  quantidade: Valor;
  /** `produtos_componentes.perda_pct`. */
  perdaPct: Valor;
}

/** A baixa de um insumo (`componentes_estoque[]` do `venda.finalizada`, sem a `origem`). */
export interface ComponenteBaixaCalculo {
  produtoId: string;
  variacaoId: string | null;
  /** Já multiplicada e com a perda, em 3 casas. */
  quantidade: string;
}

function baixarFicha(vezes: Dec, ficha: readonly ComponenteFichaCalculo[]): ComponenteBaixaCalculo[] {
  return ficha
    .map((c) => ({
      produtoId: c.produtoId,
      variacaoId: c.variacaoId,
      quantidade: arred3(vezes.times(dec(c.quantidade)).times(dec(c.perdaPct).div(100).plus(1))),
    }))
    .filter((c) => c.quantidade.gt(0))
    .map((c) => ({ ...c, quantidade: t3(c.quantidade) }));
}

/**
 * `componentes_estoque` do item (SYNC 9.7; D17 do dono; o `Venda.ComponentesEstoque(item)` do caixa): o produto
 * `produzido` baixa os insumos da ficha técnica, multiplicados pela quantidade do item e acrescidos da perda, em 3 casas
 * (o insumo que arredonda a zero sai da lista). Vazio nos demais itens, inclusive os do combo (cada componente já é
 * item) e o produto `simples` com ficha (só informativa, de custo).
 */
export function componentesDaFicha(item: {
  tipoProduto: string;
  quantidade: Valor;
  ficha: readonly ComponenteFichaCalculo[] | null | undefined;
  /** A linha é de combo (`kit_grupo_id`). */
  doCombo?: boolean;
}): ComponenteBaixaCalculo[] {
  if (item.doCombo || item.tipoProduto !== 'produzido' || !item.ficha?.length) return [];
  return baixarFicha(dec(item.quantidade), item.ficha);
}

/**
 * `itens_venda_complementos[].componentes_estoque` do `venda.finalizada` v2 (SYNC 9.7; F3-B14; o
 * `Venda.ComponentesEstoque(item, complemento)`): o complemento com `baixa_estoque` cujo vinculado é `produzido` baixa os
 * insumos da ficha do vinculado, multiplicados (quantidade do item × a do complemento × `quantidade_baixa`) e com a
 * perda, em 3 casas. Vazio nos demais: o vinculado simples ou matéria-prima a nuvem baixa pelo cadastro, o livre não
 * baixa. Quem chama passa a ficha só quando o vinculado é `produzido`.
 */
export function componentesDaFichaComplemento(c: {
  quantidadeItem: Valor;
  quantidadeComplemento: Valor;
  baixaEstoque: boolean;
  quantidadeBaixa: Valor;
  fichaVinculado: readonly ComponenteFichaCalculo[] | null | undefined;
}): ComponenteBaixaCalculo[] {
  if (!c.baixaEstoque || !c.fichaVinculado?.length) return [];
  return baixarFicha(
    dec(c.quantidadeItem).times(dec(c.quantidadeComplemento)).times(dec(c.quantidadeBaixa)),
    c.fichaVinculado,
  );
}

// ---------------------------------------------------------------- rateio do total (Rateio, PDV 12.4)

/** Uma linha que participa do rateio: `base = valor_bruto − desconto_item − desconto_promocao`. */
export interface BaseRateioVenda {
  sequencia: number;
  base: Valor;
}

/** O maior desconto no total que ainda deixa todo item com pelo menos R$ 0,01 (`Rateio.DescontoMaximo`). */
export function descontoMaximoRateio(bases: readonly BaseRateioVenda[]): string {
  return t2(somar(bases.map((b) => dec(b.base))).minus(CENTAVO.times(bases.length)));
}

/**
 * Rateio do desconto ou do acréscimo no total entre os itens (PDV 12.4; o `Rateio.Distribuir` do caixa, passo a passo):
 * os itens em ordem de base decrescente (a sequência desempata); cada um, menos o primeiro (a âncora), recebe
 * `arred2(valor × base ÷ Σ bases)`, no desconto limitado a `base − 0,01`; a âncora fica com o resto. Se a âncora ficar
 * negativa, os centavos voltam do fim da ordem para o começo; se passar do limite dela, o excedente vai, centavo a
 * centavo, aos próximos na ordem. Garantias: Σ partes = valor; nenhuma parte negativa; no desconto, nenhum item com
 * líquido abaixo de R$ 0,01 (a regra do líquido mínimo, plano › Padrões); resultado determinístico.
 *
 * @returns A parte de cada item, por sequência (texto com 2 casas).
 */
export function ratearVenda(
  itens: readonly BaseRateioVenda[],
  valorInformado: Valor,
  tipo: 'desconto' | 'acrescimo',
): Map<number, string> {
  const valor = dec(valorInformado);
  if (valor.isNeg() || !cabeEm(valor, 2)) {
    throw new RangeError('O valor a ratear deve ser positivo e ter no máximo 2 casas.');
  }
  if (new Set(itens.map((i) => i.sequencia)).size !== itens.length) {
    throw new RangeError('Sequências repetidas no rateio.');
  }
  const partes = new Map<number, Dec>(itens.map((i) => [i.sequencia, dec(0)]));
  const saida = () => new Map([...partes].map(([s, p]) => [s, t2(p)]));
  if (valor.isZero() || itens.length === 0) {
    if (valor.gt(0)) throw new ErroCalculoVenda('SEM_ITENS', 'Não há itens para ratear o valor.');
    return saida();
  }
  const bases = itens.map((i) => ({ sequencia: i.sequencia, base: dec(i.base) }));
  if (bases.some((b) => !b.base.gt(0))) throw new RangeError('Toda base de rateio deve ser positiva.');
  const total = somar(bases.map((b) => b.base));
  const maximo = dec(descontoMaximoRateio(itens));
  if (tipo === 'desconto' && valor.gt(maximo)) {
    throw new ErroCalculoVenda(
      'DESCONTO_ACIMA_DO_MAXIMO',
      `Desconto de R$ ${dinheiroBr(valor)} deixaria item com valor zero. Máximo: R$ ${dinheiroBr(Dec.max(0, maximo))}.`,
    );
  }
  const ordem = [...bases].sort((a, b) => b.base.comparedTo(a.base) || a.sequencia - b.sequencia);
  const ancora = ordem[0]!;
  const limite = new Map(
    ordem.map((i) => [i.sequencia, tipo === 'desconto' ? i.base.minus(CENTAVO) : null] as const),
  );
  const cabe = (s: number, v: Dec) => {
    const l = limite.get(s);
    return l === null || l === undefined || v.lt(l);
  };
  for (const item of ordem.slice(1)) {
    const parte = arred2(valor.times(item.base).div(total));
    const l = limite.get(item.sequencia);
    partes.set(item.sequencia, l === null || l === undefined ? parte : Dec.min(parte, l));
  }
  partes.set(ancora.sequencia, valor.minus(somar(ordem.slice(1).map((i) => partes.get(i.sequencia)!))));

  // Muitos itens arredondados para cima podem passar do valor: devolve centavos, do fim da ordem para o começo.
  if (partes.get(ancora.sequencia)!.isNeg()) {
    let falta = partes.get(ancora.sequencia)!.neg();
    partes.set(ancora.sequencia, dec(0));
    const reverso = ordem.slice(1).reverse();
    while (falta.gt(0)) {
      for (const item of reverso) {
        if (falta.isZero()) break;
        if (partes.get(item.sequencia)!.gt(0)) {
          partes.set(item.sequencia, partes.get(item.sequencia)!.minus(CENTAVO));
          falta = falta.minus(CENTAVO);
        }
      }
    }
  }

  // A âncora não pode zerar o próprio líquido: o excedente vai, centavo a centavo, aos próximos itens na ordem.
  const limiteAncora = limite.get(ancora.sequencia);
  if (limiteAncora && partes.get(ancora.sequencia)!.gt(limiteAncora)) {
    let excedente = partes.get(ancora.sequencia)!.minus(limiteAncora);
    partes.set(ancora.sequencia, limiteAncora);
    const proximos = ordem.slice(1);
    while (excedente.gt(0)) {
      let distribuiu = false;
      for (const item of proximos) {
        if (excedente.isZero()) break;
        if (cabe(item.sequencia, partes.get(item.sequencia)!)) {
          partes.set(item.sequencia, partes.get(item.sequencia)!.plus(CENTAVO));
          excedente = excedente.minus(CENTAVO);
          distribuiu = true;
        }
      }
      if (!distribuiu) throw new Error('Rateio sem espaço para distribuir o excedente.');
    }
  }
  return saida();
}

// ---------------------------------------------------------------- totais (Venda.Recalcular, MD 3.11.2–3.11.3)

/** O desconto informado: em R$ (`valor`) ou em % (`percentual`, que vira valor com arred2 sobre a base). */
export type DescontoInformado = { valor: Valor } | { percentual: Valor };

export interface ItemCalculoVenda {
  sequencia: number;
  quantidade: Valor;
  /** `preco_tabela` da linha (a base do limite de desconto, 12.3). */
  precoTabela: Valor;
  valorBruto: Valor;
  origemPreco: OrigemPrecoItem;
  /** Desconto do item (PDV 12.2): em R$ ou em % do `valor_bruto`. */
  descontoItem?: DescontoInformado | null;
  /** `desconto_promocao` (a venda do ERP não aplica promoção automática, D110; o orçamento importado pode trazer). */
  descontoPromocao?: Valor;
  cancelado?: boolean;
  /**
   * `kit_grupo_id`: a linha é de combo. O rateio do combo não é desconto (não entra no limite), e o desconto do item
   * numa linha de combo é recusado: o caixa o reparte pelo combo inteiro (`AplicarDescontoCombo`), que este cálculo não
   * espelha; na venda do ERP o desconto do combo é dado no total.
   */
  kitGrupoId?: string | null;
  /**
   * O desconto do item que veio do orçamento importado (F3-B62, F3-B63; D258), em R$: soma-se ao `descontoItem`
   * informado (o do usuário, por cima) e fica fora do limite do operador, que conta só o informado. Quem chama dá o do
   * orçamento na proporção da quantidade (a quantidade reduzida reduz a parte). Nunca recusa: o que passar do líquido
   * mínimo do item (o preço que caiu) fica de fora. Zero ou ausente fora do orçamento; o combo não tem.
   */
  descontoItemOrcamento?: Valor;
}

export interface EntradaCalculoVenda {
  itens: readonly ItemCalculoVenda[];
  /** O desconto no total do operador (conta no limite dele; `desconto_total_origem = 'operador'`); nulo sem desconto. */
  descontoTotal?: DescontoInformado | null;
  /**
   * O desconto padrão do cliente (`pessoas.desconto_pct`, ERP 7.2; `desconto_total_origem = 'cliente'`): fora do
   * limite do operador, como o crédito dos cascos no caixa (C11c), e entra primeiro no máximo do rateio. Nulo quando a
   * pessoa não tem desconto (o informado tem de ser maior que zero, como todo desconto).
   */
  descontoCliente?: DescontoInformado | null;
  /**
   * O desconto no total do orçamento importado (F3-B62, F3-B63; D258; `desconto_total_origem = 'orcamento'`), em R$:
   * uma terceira parcela, fora do limite do operador como a do cliente, que entra depois dela no máximo do rateio. Quem
   * chama dá a parcela já na proporção do que sobrou do orçamento. Nunca recusa: o que não couber no líquido mínimo
   * (os preços que caíram) fica de fora. Nulo ou zero sem orçamento.
   */
  descontoOrcamento?: Valor | null;
  /** Acréscimo no total (R$ ou %, sobre a mesma base do desconto), rateado em `acrescimo_rateado`. */
  acrescimoTotal?: DescontoInformado | null;
  /** `vendas.valor_frete` (venda ERP/NF-e): entra no total e é rateado em `frete_rateado`. */
  valorFrete?: Valor;
}

/** A medida do desconto contra o valor de tabela (o `MedidaDesconto` do caixa, PDV 12.3). */
export interface MedidaDescontoVenda {
  /**
   * Desconto que conta no limite (R$): os do item (fora a parte que veio do orçamento), a redução do preço manual e o do
   * operador no total.
   */
  desconto: string;
  /** Σ valor de tabela (`arred2(quantidade × preco_tabela)`). */
  base: string;
  /** % = desconto ÷ base × 100 (sem arredondar; 0 sem base). */
  percentual: string;
  /**
   * Quantos valores vieram de um arredondamento: cada um dá meio centavo de folga. É a conta do caixa ao **conceder**
   * (`AplicarDescontoItem`, `AlterarPrecoItem`, `AplicarDescontoTotal`), não a da reconferência (`MedidaItem`): o
   * desconto informado em % (o arred2 da conversão) e a redução do preço manual sem desconto do item (os dois arred2,
   * o bruto e o de tabela); o desconto em R$ não tem folga. Na venda, a soma das folgas dos itens e a do desconto do
   * operador em % (decisão 281).
   */
  arredondamentos: number;
}

export interface ItemCalculado {
  sequencia: number;
  cancelado: boolean;
  valorBruto: string;
  descontoItem: string;
  /** O % do desconto do item quando informado em % (só para a tela); nulo em R$. */
  descontoItemPct: string | null;
  descontoPromocao: string;
  descontoRateado: string;
  acrescimoRateado: string;
  freteRateado: string;
  valorLiquido: string;
  /**
   * `reducao_preco_manual` (12.3): só o preço manual reduz contra a tabela; e, na venda convertida com "Manter preços"
   * (F3-B62), o preço de volume do orçamento que a venda perdeu ({@link valorDaLinhaMantida}).
   */
  reducaoPrecoManual: string;
  /** A medida do item no limite de desconto (nula nas linhas canceladas). */
  limite: MedidaDescontoVenda | null;
}

export interface VendaCalculada {
  itens: ItemCalculado[];
  qtdItens: number;
  subtotalBruto: string;
  /** `desconto_itens` = Σ (desconto_item + desconto_promocao). */
  descontoItens: string;
  descontoTotal: string;
  /**
   * `desconto_total_pct`: o % quando o desconto no total inteiro veio de um só % (o do operador ou o do cliente); nulo
   * com mais de uma parcela e com a do orçamento (em R$).
   */
  descontoTotalPct: string | null;
  descontoTotalOrigem: (typeof ORIGENS_DESCONTO_TOTAL_VENDA)[number] | null;
  acrescimoTotal: string;
  taxaServico: string;
  taxaEntrega: string;
  valorFrete: string;
  total: string;
  /** A medida da venda no limite de desconto do operador (sem o desconto de origem `cliente` nem o do orçamento). */
  limite: MedidaDescontoVenda;
}

function medida(desconto: Dec, base: Dec, arredondamentos: number): MedidaDescontoVenda {
  return {
    desconto: t2(desconto),
    base: t2(base),
    percentual: base.gt(0) ? desconto.div(base).times(100).toString() : '0',
    arredondamentos,
  };
}

/**
 * O desconto cabe no limite (`MedidaDesconto.CabeEm`): desconto ≤ base × limite ÷ 100 + meio centavo por arredondamento
 * (o "limite 10% aplica 10% sem senha" de valores pequenos, 12.5). Sem desconto, sempre cabe.
 */
export function cabeNoLimiteDesconto(m: MedidaDescontoVenda, limitePct: Valor): boolean {
  const desconto = dec(m.desconto);
  return (
    !desconto.gt(0) ||
    desconto.lte(dec(m.base).times(dec(limitePct)).div(100).plus(CENTAVO.div(2).times(m.arredondamentos)))
  );
}

/**
 * A venda inteira cabe no limite do usuário sem liberação (`AvaliarLimite` do caixa): a medida de cada item vivo e a da
 * venda. Fora dele, a gravação exige `vendas.desconto_acima_limite` (F3-B56).
 */
export function vendaCabeNoLimite(v: VendaCalculada, limitePct: Valor): boolean {
  return (
    cabeNoLimiteDesconto(v.limite, limitePct) &&
    v.itens.every((i) => i.limite === null || cabeNoLimiteDesconto(i.limite, limitePct))
  );
}

/**
 * O valor do desconto ou do acréscimo informado, com as bordas da leitura do caixa (`Desconto.Ler`): o % menor que 100
 * e com até 4 casas (vira valor com arred2 sobre a base), o R$ com até 2 casas. O "maior que zero" e o máximo ficam com
 * quem chama, como na operação do caixa (`AplicarDescontoItem`, `AplicarDescontoTotal`, `AplicarAcrescimo`).
 */
function valorInformado(d: DescontoInformado, base: Dec, nome: string, codigo: CodigoErroCalculoVenda): Dec {
  if ('percentual' in d) {
    const pct = dec(d.percentual);
    if (pct.gt(0) && (pct.gte(100) || !cabeEm(pct, 4))) {
      throw new ErroCalculoVenda(codigo, `Percentual de ${nome} deve ser menor que 100% e ter até 4 casas.`);
    }
    return dec(valorDoPercentual(base, pct));
  }
  const v = dec(d.valor);
  if (v.gt(0) && !cabeEm(v, 2)) {
    throw new ErroCalculoVenda(codigo, `Valor de ${nome} deve ter no máximo 2 casas decimais.`);
  }
  return v;
}

/**
 * Os totais da venda (o `Venda.Recalcular` do caixa; MD 3.11.2 e 3.11.3) a partir das linhas já precificadas
 * ({@link valorDaLinha}, {@link expandirCombo}):
 * - **item:** o desconto do item (R$ ou % do `valor_bruto`) é maior que zero e menor que `valor_bruto −
 *   desconto_promocao` (o líquido mínimo de R$ 0,01);
 * - **no total:** `base_i = valor_bruto − desconto_item − desconto_promocao`; o desconto do cliente entra primeiro, a
 *   parcela do orçamento depois (até onde couber, F3-B62) e o do operador cabe no que sobra até o
 *   {@link descontoMaximoRateio} (o líquido mínimo); o acréscimo (maior que zero e
 *   menor que Σ bases, como o F6 › 3 do caixa) e o frete são rateados pela mesma base ({@link ratearVenda});
 * - `valor_liquido = valor_bruto − desconto_item − desconto_promocao − desconto_rateado + acrescimo_rateado +
 *   frete_rateado`; `total = subtotal_bruto − desconto_itens − desconto_total + acrescimo_total + taxa_servico +
 *   taxa_entrega + valor_frete` (a taxa de serviço e a de entrega são do caixa e do delivery: zero aqui);
 * - **limite de desconto** (12.3): o do item e o da venda contra o valor de tabela, com a redução do preço manual e sem
 *   o desconto de origem `cliente` nem o que veio do orçamento (a parcela no total e a parte do desconto do item, D258);
 *   quem chama confere com {@link vendaCabeNoLimite} e o limite do usuário.
 *
 * A linha cancelada fica com o rateio zerado e fora das somas, como no caixa. Recusa (sem ajustar em silêncio, como
 * o caixa faz ao recalcular) o que passaria do líquido mínimo; só a parcela do orçamento se ajusta a ele.
 */
export function calcularVenda(entrada: EntradaCalculoVenda): VendaCalculada {
  const linhas = entrada.itens.map((i) => {
    const bruto = dec(i.valorBruto);
    const promocao = dec(i.descontoPromocao ?? 0);
    const informado = i.cancelado ? null : (i.descontoItem ?? null);
    if (informado && i.kitGrupoId) {
      throw new ErroCalculoVenda(
        'DESCONTO_ITEM_INVALIDO',
        `O item ${i.sequencia} é de combo: dê o desconto no total da venda.`,
      );
    }
    // D258: o do orçamento entra primeiro, até o líquido mínimo do item, e o informado cabe no que sobra.
    const doOrcamento =
      i.cancelado || i.kitGrupoId
        ? dec(0)
        : Dec.min(
            arred2(Dec.max(0, dec(i.descontoItemOrcamento ?? 0))),
            Dec.max(0, bruto.minus(promocao).minus(CENTAVO)),
          );
    const descontoInformado = informado
      ? valorInformado(informado, bruto, `desconto do item ${i.sequencia}`, 'DESCONTO_ITEM_INVALIDO')
      : dec(0);
    const descontoItem = descontoInformado.plus(doOrcamento);
    if (informado) {
      const maximo = bruto.minus(promocao).minus(doOrcamento);
      if (!descontoInformado.gt(0) || descontoInformado.gte(maximo)) {
        throw new ErroCalculoVenda(
          'DESCONTO_ITEM_INVALIDO',
          `O desconto do item ${i.sequencia} deve ser maior que zero e menor que R$ ${dinheiroBr(maximo)}.`,
        );
      }
    } else if (!i.cancelado && !bruto.minus(promocao).gte(CENTAVO)) {
      throw new ErroCalculoVenda(
        'DESCONTO_ITEM_INVALIDO',
        `O item ${i.sequencia} ficaria com valor zero: o desconto da promoção passa do valor do item.`,
      );
    }
    const valorTabela = arred2(dec(i.quantidade).times(dec(i.precoTabela)));
    // O preço manual e o do orçamento mantido (F3-B62: o `preco_tabela` dele leva o preço de volume perdido) reduzem
    // contra a tabela; nas outras origens o `preco_tabela` é o próprio preço da regra.
    const reducao =
      i.origemPreco === 'manual' || i.origemPreco === 'orcamento'
        ? Dec.max(0, valorTabela.minus(bruto))
        : dec(0);
    const emPercentual = informado !== null && 'percentual' in informado;
    return {
      entrada: i,
      bruto,
      promocao,
      descontoItem,
      // D258: o desconto do item que veio do orçamento não conta no limite; só o informado por cima dele.
      descontoNoLimite: descontoInformado,
      // O % só quando o desconto do item inteiro veio dele (com a parte do orçamento, em R$, nulo).
      descontoItemPct:
        emPercentual && doOrcamento.isZero()
          ? dec((informado as { percentual: Valor }).percentual).toString()
          : null,
      // A folga do caixa ao conceder: o desconto do item vem depois do Ctrl+F6 (o caixa recusa alterar o preço do item
      // com desconto), então com desconto vale a dele (só o % tem folga); sem, a da redução do manual (dois arred2).
      folga: informado ? (emPercentual ? 1 : 0) : reducao.gt(0) ? 1 : 0,
      valorTabela,
      reducao,
      base: bruto.minus(descontoItem).minus(promocao),
    };
  });
  const vivas = linhas.filter((l) => !l.entrada.cancelado);
  const bases: BaseRateioVenda[] = vivas.map((l) => ({ sequencia: l.entrada.sequencia, base: l.base }));
  const somaBases = somar(vivas.map((l) => l.base));
  const maximo = dec(descontoMaximoRateio(bases));
  const semItens = (oque: string) => {
    if (bases.length === 0) throw new ErroCalculoVenda('SEM_ITENS', `Inclua itens antes de ${oque}.`);
  };

  const informadoCliente = entrada.descontoCliente ?? null;
  const informadoOperador = entrada.descontoTotal ?? null;
  const cliente = informadoCliente
    ? valorInformado(informadoCliente, somaBases, 'desconto do cliente', 'DESCONTO_INVALIDO')
    : dec(0);
  const pedidoOrcamento = arred2(Dec.max(0, dec(entrada.descontoOrcamento ?? 0)));
  const operador = informadoOperador
    ? valorInformado(informadoOperador, somaBases, 'desconto', 'DESCONTO_INVALIDO')
    : dec(0);
  if (informadoCliente || informadoOperador) semItens('dar desconto no total');
  if (informadoCliente && !cliente.gt(0)) {
    throw new ErroCalculoVenda('DESCONTO_INVALIDO', 'O desconto do cliente deve ser maior que zero.');
  }
  if (cliente.gt(maximo)) {
    throw new ErroCalculoVenda(
      'DESCONTO_ACIMA_DO_MAXIMO',
      `O desconto do cliente de R$ ${dinheiroBr(cliente)} deixaria item com valor zero. Máximo: R$ ${dinheiroBr(Dec.max(0, maximo))}.`,
    );
  }
  // A parcela do orçamento (D258) entra depois da do cliente e nunca recusa: o que não couber fica de fora.
  const orcamento = Dec.min(pedidoOrcamento, Dec.max(0, maximo.minus(cliente)));
  // `AplicarDescontoTotal`: a mesma mensagem para o zero e para o acima do máximo (o do cliente e o do orçamento já
  // ocupam parte, como o crédito dos cascos no caixa); o código separa os dois.
  const maximoOperador = Dec.max(0, maximo.minus(cliente).minus(orcamento));
  if (informadoOperador && (!operador.gt(0) || operador.gt(maximoOperador))) {
    throw new ErroCalculoVenda(
      operador.gt(0) ? 'DESCONTO_ACIMA_DO_MAXIMO' : 'DESCONTO_INVALIDO',
      `O desconto no total deve ser maior que zero e no máximo R$ ${dinheiroBr(maximoOperador)}.`,
    );
  }
  const descontoTotal = cliente.plus(orcamento).plus(operador);
  const acrescimo = entrada.acrescimoTotal
    ? valorInformado(entrada.acrescimoTotal, somaBases, 'acréscimo', 'ACRESCIMO_INVALIDO')
    : dec(0);
  if (entrada.acrescimoTotal) {
    semItens('dar acréscimo');
    if (!acrescimo.gt(0) || acrescimo.gte(somaBases)) {
      throw new ErroCalculoVenda(
        'ACRESCIMO_INVALIDO',
        `O acréscimo deve ser maior que zero e menor que R$ ${dinheiroBr(somaBases)} (o valor dos itens).`,
      );
    }
  }
  const frete = dec(entrada.valorFrete ?? 0);
  if (frete.isNeg() || !cabeEm(frete, 2)) {
    throw new ErroCalculoVenda(
      'FRETE_INVALIDO',
      'O frete deve ser zero ou maior, com no máximo 2 casas decimais.',
    );
  }
  if (frete.gt(0)) semItens('lançar o frete');

  const descontos = ratearVenda(bases, descontoTotal, 'desconto');
  const acrescimos = ratearVenda(bases, acrescimo, 'acrescimo');
  const fretes = ratearVenda(bases, frete, 'acrescimo');
  const itens: ItemCalculado[] = linhas.map((l) => {
    const s = l.entrada.sequencia;
    const cancelado = l.entrada.cancelado ?? false;
    const rateado = cancelado ? dec(0) : dec(descontos.get(s));
    const acrescido = cancelado ? dec(0) : dec(acrescimos.get(s));
    const fretado = cancelado ? dec(0) : dec(fretes.get(s));
    return {
      sequencia: s,
      cancelado,
      valorBruto: t2(l.bruto),
      descontoItem: t2(l.descontoItem),
      descontoItemPct: l.descontoItemPct,
      descontoPromocao: t2(l.promocao),
      descontoRateado: t2(rateado),
      acrescimoRateado: t2(acrescido),
      freteRateado: t2(fretado),
      valorLiquido: t2(l.base.minus(rateado).plus(acrescido).plus(fretado)),
      reducaoPrecoManual: t2(l.reducao),
      // A medida do item ao conceder (`AplicarDescontoItem`, `AlterarPrecoItem`), com a folga de {@link MedidaDescontoVenda}.
      limite: cancelado ? null : medida(l.descontoNoLimite.plus(l.reducao), l.valorTabela, l.folga),
    };
  });

  const subtotal = somar(vivas.map((l) => l.bruto));
  const descontoItens = somar(vivas.map((l) => l.descontoItem.plus(l.promocao)));
  const pctOperador = informadoOperador !== null && 'percentual' in informadoOperador;
  const pctCliente = informadoCliente !== null && 'percentual' in informadoCliente;
  // `desconto_total_pct` (MD 3.11.2): o % só quando o desconto no total inteiro veio dele; com dois ou mais, nulo (o
  // total não é mais esse % da base, como o `DescontoTotalPctDocumento` do caixa com os cascos). A parcela do orçamento
  // é em R$.
  const descontoTotalPct =
    operador.gt(0) && cliente.isZero() && orcamento.isZero() && pctOperador
      ? dec((informadoOperador as { percentual: Valor }).percentual).toString()
      : cliente.gt(0) && operador.isZero() && orcamento.isZero() && pctCliente
        ? dec((informadoCliente as { percentual: Valor }).percentual).toString()
        : null;
  const limiteVenda = medida(
    somar(vivas.map((l) => l.descontoNoLimite.plus(l.reducao))).plus(operador),
    somar(vivas.map((l) => l.valorTabela)),
    // A folga de cada item e a do desconto do operador em % (o caixa: `+ (Tipo == Percentual ? 1 : 0)`).
    vivas.reduce((n, l) => n + l.folga, 0) + (operador.gt(0) && pctOperador ? 1 : 0),
  );
  return {
    itens,
    qtdItens: vivas.length,
    subtotalBruto: t2(subtotal),
    descontoItens: t2(descontoItens),
    descontoTotal: t2(descontoTotal),
    descontoTotalPct,
    // D258: o desconto do operador por cima de outro passa a origem a `operador`; sem ele, a do orçamento prevalece
    // sobre a do cliente.
    descontoTotalOrigem: operador.gt(0)
      ? 'operador'
      : orcamento.gt(0)
        ? 'orcamento'
        : cliente.gt(0)
          ? 'cliente'
          : null,
    acrescimoTotal: t2(acrescimo),
    taxaServico: '0.00',
    taxaEntrega: '0.00',
    valorFrete: t2(frete),
    total: t2(subtotal.minus(descontoItens).minus(descontoTotal).plus(acrescimo).plus(frete)),
    limite: limiteVenda,
  };
}
