// Etiqueta de balança EAN-13 de prefixo 2 (PDV 10.6; 10.10, regra 4; Fase 3, F3-B21): as regras do layout e do PLU que o
// ERP e a API conferem ao gravar a configuração e o produto (o caixa lê a etiqueta no `LeitorEtiqueta` do PDV).

/** Dígitos do EAN-13 da etiqueta: prefixo (1) + código + (enchimento) + valor + DV (1). */
export const TAMANHO_ETIQUETA_BALANCA = 13;

export const CHAVE_BALANCA_TAMANHO_CODIGO = 'geral.balanca_tamanho_codigo';
export const CHAVE_BALANCA_TAMANHO_VALOR = 'geral.balanca_tamanho_valor';

/** Padrões do catálogo (`configuracoes.ts`): código 5 e valor 6. */
export const BALANCA_TAMANHO_CODIGO_PADRAO = 5;
export const BALANCA_TAMANHO_VALOR_PADRAO = 6;

/**
 * O layout cabe em 13 dígitos (10.10, regra 4): `1 + código + valor + 1 ≤ 13`. Código 6 + valor 6 dá 14 e não cabe: o
 * caixa não interpreta etiqueta com ele, e o ERP e a API recusam gravar a combinação (na empresa ou no "Personalizar"
 * de uma loja).
 */
export function layoutBalancaCabe(tamanhoCodigo: number, tamanhoValor: number): boolean {
  return 1 + tamanhoCodigo + tamanhoValor + 1 <= TAMANHO_ETIQUETA_BALANCA;
}

export const MENSAGEM_LAYOUT_BALANCA =
  'Código e valor da etiqueta de balança não cabem nos 13 dígitos do EAN (com 6 dígitos de código, o valor tem de ter 5)';

/** O maior PLU que o código da etiqueta comporta (`tamanho` dígitos): 99.999 com 5. */
export function pluMaximo(tamanhoCodigo: number): number {
  return 10 ** tamanhoCodigo - 1;
}

/**
 * O PLU cabe no menor `geral.balanca_tamanho_codigo` em vigor (na empresa ou no "Personalizar" de uma loja; PDV 10.6):
 * maior não chega inteiro ao caixa pela etiqueta. Nulo = cabe; senão, a mensagem do campo.
 */
export function motivoPluForaDoTamanho(plu: number | null, tamanhoCodigo: number): string | null {
  return plu !== null && plu > pluMaximo(tamanhoCodigo)
    ? `PLU de no máximo ${tamanhoCodigo} dígitos (1 a ${pluMaximo(tamanhoCodigo)}): é o tamanho do código na etiqueta de balança em vigor`
    : null;
}
