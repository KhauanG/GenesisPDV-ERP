/**
 * Code128 (ISO/IEC 15417), conjunto B, para desenhar o código de barras no navegador (o crachá do F3-B27, PDV 31.3).
 * Sem biblioteca: são a tabela dos 107 símbolos e o dígito de controle módulo 103 (README do ERP › decisão 95). O PDV
 * não usa este código: a térmica desenha o Code128 sozinha pelo comando nativo `GS k` (`ConstrutorEscPos.Code128`).
 *
 * Cada símbolo tem 3 barras e 3 espaços (a parada, 4 barras e 3 espaços), com as larguras em módulos, começando pela
 * barra; a soma é 11 (a parada, 13) e a soma das barras é par (a "paridade" do Code128, que o teste confere).
 */
export const PADROES_CODE128: readonly string[] = `
  212222 222122 222221 121223 121322 131222 122213 122312 132212 221213
  221312 231212 112232 122132 122231 113222 123122 123221 223211 221132
  221231 213212 223112 312131 311222 321122 321221 312212 322112 322211
  212123 212321 232121 111323 131123 131321 112313 132113 132311 211313
  231113 231311 112133 112331 132131 113123 113321 133121 313121 211331
  231131 213113 213311 213131 311123 311321 331121 312113 312311 332111
  314111 221411 431111 111224 111422 121124 121421 141122 141221 112214
  112412 122114 122411 142112 142211 241211 221114 413111 241112 134111
  111242 121142 121241 114212 124112 124211 411212 421112 421211 212141
  214121 412121 111143 111341 131141 114113 114311 411113 411311 113141
  114131 311141 411131 211412 211214 211232 2331112
`
  .trim()
  .split(/\s+/);

/** Valor do símbolo de início do conjunto B. */
export const INICIO_CODE128_B = 104;
/** Valor do símbolo de parada. */
export const PARADA_CODE128 = 106;
/** Zona de silêncio de cada lado, em módulos (a norma pede no mínimo 10). */
export const SILENCIO_CODE128 = 10;

/**
 * Os valores dos símbolos do texto no conjunto B: o início, um por caractere (o código ASCII − 32), o dígito de
 * controle (módulo 103 do início mais cada valor vezes a posição) e a parada. Só ASCII imprimível (espaço a `~`).
 */
export function simbolosCode128B(texto: string): number[] {
  if (texto.length === 0) throw new RangeError('Code128: texto vazio');
  const valores: number[] = [];
  for (const c of texto) {
    const codigo = c.codePointAt(0)!;
    if (codigo < 32 || codigo > 126) throw new RangeError(`Code128 B não codifica o caractere "${c}"`);
    valores.push(codigo - 32);
  }
  const soma = valores.reduce((s, v, i) => s + v * (i + 1), INICIO_CODE128_B);
  return [INICIO_CODE128_B, ...valores, soma % 103, PARADA_CODE128];
}

/**
 * As barras do texto como uma sequência de módulos (`1` = barra, `0` = espaço), sem a zona de silêncio: quem desenha
 * deixa {@link SILENCIO_CODE128} módulos em branco de cada lado.
 */
export function modulosCode128B(texto: string): string {
  return simbolosCode128B(texto)
    .map((v) =>
      [...PADROES_CODE128[v]!]
        .map((largura, i) => (i % 2 === 0 ? '1' : '0').repeat(Number(largura)))
        .join(''),
    )
    .join('');
}
