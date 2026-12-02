/**
 * Comissão prevista do item da venda (MD 3.11.3; SYNC 10.2; ERP 15.4.3; Fase 3, F3-B28): calculada pela nuvem ao gravar a
 * venda e **nunca reescrita** (o item finalizado é imutável). `comissao_pct = produtos.comissao_pct ?? usuarios.comissao_pct`
 * do vendedor (o % do produto prevalece, mesmo quando é zero) e `valor_comissao = arred2(valor_liquido × pct ÷ 100)`, meio
 * para longe do zero (`decimal.ts`). Sem vendedor, as duas ficam nulas; o item cancelado e a venda de baixa interna
 * (`consumo_interno`) não comissionam. Cancelamentos e devoluções saem no cálculo do relatório (Fase 5): exclui a venda e o
 * item cancelados e desconta a parte devolvida (`valor_comissao × quantidade_devolvida ÷ quantidade`).
 */
import { dec, decTexto, type Valor } from './decimal.js';

export interface ComissaoItem {
  /** Snapshot do % aplicado (4 casas, como `numeric(7,4)`), ou `null` sem comissão. */
  comissaoPct: string | null;
  /** O valor previsto (2 casas), ou `null` sem comissão. */
  valorComissao: string | null;
}

const SEM_COMISSAO: ComissaoItem = { comissaoPct: null, valorComissao: null };

/**
 * A comissão prevista de um item. `pctProduto` nulo (ou vazio) cai no `pctVendedor`; sem vendedor (`pctVendedor` nulo),
 * item cancelado ou baixa interna, nada (`null`/`null`).
 */
export function comissaoPrevista(entrada: {
  valorLiquido: Valor;
  pctProduto: Valor | null | undefined;
  pctVendedor: Valor | null | undefined;
  cancelado?: boolean;
  consumoInterno?: boolean;
}): ComissaoItem {
  const { pctProduto, pctVendedor } = entrada;
  if (pctVendedor === null || pctVendedor === undefined || entrada.cancelado || entrada.consumoInterno) {
    return SEM_COMISSAO;
  }
  const pct = pctProduto === null || pctProduto === undefined || pctProduto === '' ? pctVendedor : pctProduto;
  return {
    comissaoPct: decTexto(pct, 4),
    valorComissao: decTexto(dec(entrada.valorLiquido).times(dec(pct)).div(100), 2),
  };
}
