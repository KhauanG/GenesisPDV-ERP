/**
 * Crachá do supervisor (PDV 31.3; Fase 3, F3-B27): o código de barras Code128 com o prefixo `U` e o código do usuário
 * (`U12`), impresso pelo ERP (Usuários › "Imprimir crachá", A4) ou pela térmica do caixa (Central › Impressora e gaveta).
 * O caixa aceita o crachá no campo Usuário do login e da liberação, leva o foco ao PIN e o recusa no campo de código da
 * venda. O crachá só identifica: o PIN continua obrigatório, com o bloqueio de 5 erros (perder o crachá não basta).
 * Os vetores `testes/sync/cracha.vetores.json` conferem este arquivo e o `Cracha` do PDV (GenesisPDV.Core).
 */
export const PREFIXO_CRACHA = 'U';

/** O maior código de usuário (`usuarios.codigo`, 1 a 999.999): o crachá tem de 1 a 6 dígitos. */
export const CODIGO_CRACHA_MAXIMO = 999_999;

/** O conteúdo do código de barras do crachá: `U` + o código do usuário, sem zeros à esquerda. */
export function conteudoCracha(codigoUsuario: number): string {
  if (!Number.isInteger(codigoUsuario) || codigoUsuario < 1 || codigoUsuario > CODIGO_CRACHA_MAXIMO) {
    throw new RangeError(`Código de usuário fora do crachá: ${codigoUsuario}`);
  }
  return `${PREFIXO_CRACHA}${codigoUsuario}`;
}

/**
 * O código do usuário lido do crachá, ou `null` quando o texto não é crachá. Aceita o `u` minúsculo (o leitor que
 * "digita" com o Caps Lock trocado) e os espaços em volta; os dígitos são só os ASCII.
 */
export function lerCracha(texto: string): number | null {
  const m = /^[Uu]([0-9]{1,6})$/.exec(texto.trim());
  if (!m) return null;
  const codigo = Number(m[1]);
  return codigo >= 1 ? codigo : null;
}

/**
 * `GET /usuarios/:id/cracha` (F3-B27; decisão 240 da API): o texto do crachá e o **conflito** com o login de outro
 * usuário. O caixa procura o login (sem maiúsculas) antes do crachá entre todos os usuários da empresa, então outro
 * usuário não excluído (ativo ou não) com o login igual ao texto do crachá toma o crachá para si. A API confere entre
 * todos, sem o filtro de visibilidade da listagem (decisão 92 da API); o nome e o login do outro só vêm quando a sessão
 * o vê (`visivel`), senão só o sinal.
 */
export interface ConferenciaCracha {
  /** `U` + código (`conteudoCracha`). */
  conteudo: string;
  conflito: { visivel: true; nome: string; login: string } | { visivel: false } | null;
}
