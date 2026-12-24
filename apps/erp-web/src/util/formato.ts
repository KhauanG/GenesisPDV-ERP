const FUSO_EMPRESA = 'America/Sao_Paulo';
const dataHora = new Intl.DateTimeFormat('pt-BR', {
  dateStyle: 'short',
  timeStyle: 'short',
  timeZone: FUSO_EMPRESA,
});
/** Os formatadores de outros fusos (o de uma loja, `lojas.fuso_horario`): um por fuso usado. */
const dataHoraPorFuso = new Map<string, Intl.DateTimeFormat>([[FUSO_EMPRESA, dataHora]]);

function formatoDoFuso(fuso: string | undefined): Intl.DateTimeFormat {
  if (!fuso) return dataHora;
  let f = dataHoraPorFuso.get(fuso);
  if (!f) {
    try {
      f = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short', timeZone: fuso });
    } catch {
      return dataHora; // fuso inválido: o da empresa
    }
    dataHoraPorFuso.set(fuso, f);
  }
  return f;
}
const data = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeZone: 'UTC' });
const inteiro = new Intl.NumberFormat('pt-BR');

/**
 * `dd/mm/aaaa hh:mm` no fuso da empresa (ERP 1.5), ou no `fuso` dado (o da loja da venda, nos relatórios que mostram a
 * hora no fuso da loja; o fuso inválido cai no da empresa).
 */
export function formatarDataHora(iso: string | null | undefined, fuso?: string): string {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '—' : formatoDoFuso(fuso).format(d).replace(',', '');
}

/** Data sem hora (`AAAA-MM-DD` do banco) como `dd/mm/aaaa`. */
export function formatarData(valor: string | null | undefined): string {
  if (!valor) return '—';
  const d = new Date(`${valor.slice(0, 10)}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? '—' : data.format(d);
}

export function formatarInteiro(n: number): string {
  return inteiro.format(n);
}

export function formatarCnpj(v: string): string {
  return v.length === 14
    ? `${v.slice(0, 2)}.${v.slice(2, 5)}.${v.slice(5, 8)}/${v.slice(8, 12)}-${v.slice(12)}`
    : v;
}
