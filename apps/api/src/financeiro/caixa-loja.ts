/**
 * A conta "Caixa – loja" de cada loja (Fase 4, F4-B5; F4-Q3 = D296; MD 3.9.2; README da API › decisão 312): o dinheiro
 * do caixa da loja (as vendas em dinheiro menos o troco, o recebimento de crediário em dinheiro) entra sempre nela, e a
 * sangria, o reforço e a abertura são transferências entre ela e a conta de destino da loja (F4-B16). A loja criada pelo
 * assistente (`POST /lojas`) já nasce com ela; a criada por outro caminho (o banco restaurado, a loja de antes do
 * assistente, a inserida à mão no teste) ganha a sua na pós-migração (`garantirContasCaixaLoja`, em
 * `database/seed/caixa-loja.ts`, chamado pelo `aplicarSeedEmpresa`), de forma idempotente pela `chave_sistema`
 * (`caixa_loja:<loja_id>`, única).
 */

/**
 * A descrição livre para a conta da loja (`uq_contas_correntes_descricao`, sem diferenciar maiúsculas): "Caixa – Loja
 * 1" e, se já existe, "Caixa – Loja 1 (2)", "(3)"… cortada nos 60 caracteres da coluna. `ocupada` responde se a
 * descrição já é de outra conta viva.
 */
export async function descricaoContaCaixaLoja(
  nomeLoja: string,
  ocupada: (descricao: string) => Promise<boolean>,
): Promise<string> {
  const base = `Caixa – ${nomeLoja}`.slice(0, 60);
  for (let i = 1; ; i++) {
    const d = i === 1 ? base : `${base.slice(0, 55)} (${i})`;
    if (!(await ocupada(d))) return d;
  }
}
