import {
  BALANCA_TAMANHO_CODIGO_PADRAO,
  BALANCA_TAMANHO_VALOR_PADRAO,
  CHAVE_BALANCA_TAMANHO_CODIGO,
  CHAVE_BALANCA_TAMANHO_VALOR,
  CONFIGURACOES_POR_CHAVE,
  valorGravadoValido,
} from '@genesis/shared';
import { and, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import { configuracoes } from '../database/empresa/schema/index.js';
import type { DbEmpresa } from '../tenancy/tenancy.js';

/**
 * `valor jsonb` lido como texto e convertido aqui: o decodificador do Drizzle faz `JSON.parse` de novo sobre o que o
 * `pg` já converteu, e a string `"1500.00"` viraria o número 1500.
 */
export const valorJson = sql<unknown>`${configuracoes.valor}::text`.mapWith((v: string | null) =>
  v === null ? null : JSON.parse(v),
);

/**
 * Valor efetivo de chaves do catálogo (MD 3.1.2; ERP 9.0): loja ?? empresa ?? padrão. As chaves com `padraoUf`
 * caem no padrão do catálogo aqui (o valor da UF entra quando a tela fiscal existir). O valor gravado que não passa
 * mais no tipo do catálogo (a faixa ficou mais estreita, F3-B12) não vale: cai no nível seguinte.
 */
export async function lerConfiguracoes(
  db: DbEmpresa,
  chaves: readonly string[],
  lojaId: string | null = null,
): Promise<Map<string, unknown>> {
  const linhas = chaves.length
    ? await db
        .select({ chave: configuracoes.chave, escopo: configuracoes.escopo, valor: valorJson })
        .from(configuracoes)
        .where(
          and(
            inArray(configuracoes.chave, [...chaves]),
            isNull(configuracoes.excluidoEm),
            or(
              eq(configuracoes.escopo, 'empresa'),
              lojaId ? and(eq(configuracoes.escopo, 'loja'), eq(configuracoes.lojaId, lojaId)) : undefined,
            ),
          ),
        )
    : [];
  const r = new Map<string, unknown>();
  // Só as chaves do catálogo têm tipo para conferir; a de fora dele segue valendo como gravada (como antes).
  const validas = linhas.filter(
    (l) => !CONFIGURACOES_POR_CHAVE.has(l.chave) || valorGravadoValido(l.chave, l.valor),
  );
  for (const chave of chaves) {
    const loja = validas.find((l) => l.chave === chave && l.escopo === 'loja');
    const empresa = validas.find((l) => l.chave === chave && l.escopo === 'empresa');
    r.set(
      chave,
      loja ? loja.valor : empresa ? empresa.valor : (CONFIGURACOES_POR_CHAVE.get(chave)?.padrao ?? null),
    );
  }
  return r;
}

export async function lerConfiguracao<T>(
  db: DbEmpresa,
  chave: string,
  lojaId: string | null = null,
): Promise<T> {
  return (await lerConfiguracoes(db, [chave], lojaId)).get(chave) as T;
}

/** O layout da etiqueta de balança em vigor num escopo (PDV 10.6; F3-B21): a empresa (`lojaId` nulo) ou uma loja. */
export interface LayoutBalancaEmVigor {
  lojaId: string | null;
  codigo: number;
  valor: number;
}

/**
 * Os layouts da etiqueta de balança em vigor (PDV 10.6; 10.10, regra 4; F3-B21): o da empresa e o de cada loja viva que
 * sobrepõe `geral.balanca_tamanho_codigo` ou `geral.balanca_tamanho_valor` no "Personalizar" (a outra chave herdada da
 * empresa). Cada caixa usa o da loja dele: a combinação que não cabe em 13 dígitos e o PLU maior que o menor código em
 * vigor são recusados ao gravar (`layoutBalancaCabe`, `motivoPluForaDoTamanho`).
 */
export async function layoutsBalancaEmVigor(db: DbEmpresa): Promise<LayoutBalancaEmVigor[]> {
  const { rows } = await db.execute<{ chave: string; loja_id: string | null; valor: string }>(sql`
    select c.chave, c.loja_id, c.valor::text as valor
      from configuracoes c
      left join lojas l on l.id = c.loja_id
     where c.chave in (${CHAVE_BALANCA_TAMANHO_CODIGO}, ${CHAVE_BALANCA_TAMANHO_VALOR})
       and c.excluido_em is null
       and (c.escopo = 'empresa' or (c.escopo = 'loja' and l.id is not null and l.excluido_em is null))`);
  const validas = rows
    .map((r) => ({ chave: r.chave, lojaId: r.loja_id, valor: JSON.parse(r.valor) as unknown }))
    .filter((r) => valorGravadoValido(r.chave, r.valor) && typeof r.valor === 'number');
  const empresa = (chave: string, padrao: number) =>
    (validas.find((r) => r.chave === chave && r.lojaId === null)?.valor as number | undefined) ?? padrao;
  const codigoEmpresa = empresa(CHAVE_BALANCA_TAMANHO_CODIGO, BALANCA_TAMANHO_CODIGO_PADRAO);
  const valorEmpresa = empresa(CHAVE_BALANCA_TAMANHO_VALOR, BALANCA_TAMANHO_VALOR_PADRAO);
  const lojas = [...new Set(validas.filter((r) => r.lojaId !== null).map((r) => r.lojaId!))].sort();
  const daLoja = (lojaId: string, chave: string, herdado: number) =>
    (validas.find((r) => r.chave === chave && r.lojaId === lojaId)?.valor as number | undefined) ?? herdado;
  return [
    { lojaId: null, codigo: codigoEmpresa, valor: valorEmpresa },
    ...lojas.map((lojaId) => ({
      lojaId,
      codigo: daLoja(lojaId, CHAVE_BALANCA_TAMANHO_CODIGO, codigoEmpresa),
      valor: daLoja(lojaId, CHAVE_BALANCA_TAMANHO_VALOR, valorEmpresa),
    })),
  ];
}

/** O menor tamanho do código (PLU) entre os layouts em vigor: o PLU do produto tem de caber nele (F3-B21). */
export async function menorTamanhoCodigoBalanca(db: DbEmpresa): Promise<number> {
  return Math.min(...(await layoutsBalancaEmVigor(db)).map((l) => l.codigo));
}
