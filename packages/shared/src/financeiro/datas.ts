/**
 * Datas do financeiro (F4-B2): sempre o **dia** `aaaa-mm-dd`, já no fuso da loja (quem chama converte o instante com o
 * `diaNaLoja` da API ou o relógio do caixa). As contas são em dias corridos pelo calendário UTC, sem hora: o mesmo dia
 * dá o mesmo resultado na API, no ERP e no caixa, em qualquer fuso da máquina. O mês somado é o `somarMesesVenda` das
 * vendas (o dia que não existe cai no último do mês), sem uma segunda versão aqui. Exportadas pelo índice do
 * financeiro desde o F4-B15: o gerador da venda na API soma os `dias_recebimento` da forma com o mesmo `somarDias`.
 */

const DIA = /^(\d{4})-(\d{2})-(\d{2})$/;
const MS_DIA = 86_400_000;

/** O dia existe no calendário (`2026-02-30` não). */
export function diaValido(dia: string): boolean {
  const m = DIA.exec(dia);
  if (!m) return false;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.toISOString().slice(0, 10) === dia;
}

function emMs(dia: string): number {
  if (!diaValido(dia)) throw new RangeError(`Data inválida: ${dia}`);
  const [a, m, d] = dia.split('-').map(Number) as [number, number, number];
  return Date.UTC(a, m - 1, d);
}

/** O dia `n` dias depois (ou antes, com `n` negativo). */
export function somarDias(dia: string, n: number): string {
  return new Date(emMs(dia) + n * MS_DIA).toISOString().slice(0, 10);
}

/** Dias corridos de `inicial` até `final` (negativo quando `final` vem antes). */
export function diasEntre(inicial: string, final: string): number {
  return Math.round((emMs(final) - emMs(inicial)) / MS_DIA);
}

/** O maior dos dois dias (o texto `aaaa-mm-dd` se compara como data). */
export function maiorDia(a: string, b: string): string {
  return a >= b ? a : b;
}
