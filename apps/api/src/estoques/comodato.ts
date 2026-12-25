/**
 * Comodato de cascos na nuvem (PDV 10.12; MD 3.5.4, 3.5.6, 3.5.7; SYNC 9.26, 10.2, 10.4; F3-B39, README da API ›
 * decisão 266; D200 a D204). Um núcleo só, para o `venda.finalizada` v3 (o empréstimo), o `vasilhame.movimentado` v2
 * (a baixa), o cancelamento da venda pelo caixa e pelo ERP (o estorno do empréstimo, `vendas/estorno-venda.ts`) e o
 * `db:recalcular-saldos`:
 * - **o registro** (`lancarComodato`): cada lançamento em `movimentos_comodato` (D201), com sinal (empréstimo +, baixa e
 *   estorno −), único por documento, pessoa, casco e tipo (o mesmo evento reaplicado não lança de novo: o conflito é
 *   ignorado e o lançamento conta como já existente) e um estorno por lançamento. Gravado mesmo quando o casco não
 *   controla estoque: o estoque do casco (`VASILHAME_EMPRESTADO` no tipo padrão, a entrada dos vazios na baixa) é do
 *   documento, pelo motor (`movimentos.ts`), e não passa por aqui;
 * - **o saldo** (`projetarSaldosComodato`): `saldos_vasilhame_pessoas.quantidade` = Σ `movimentos_comodato` do par
 *   (pessoa, casco), refeito pela soma a cada lançamento — comutativo, então a baixa que chega antes do empréstimo de
 *   outro caixa dá o mesmo saldo final (D202). A linha que muda ganha versão e desce no fluxo `pessoas`;
 * - **o alerta** `VASILHAME_COMODATO_NEGATIVO` (aviso; o nome que vale, no lugar do `VASILHAME_COMODATO_DIVERGENTE`):
 *   um aberto por pessoa e casco enquanto o saldo estiver abaixo de 0; **fecha sozinho** quando volta a ≥ 0;
 * - **o alerta** `VASILHAME_COMODATO_PESSOA_EXCLUIDA` (aviso): o empréstimo que chega depois da exclusão da pessoa (a
 *   venda parada na fila de um caixa sem internet; a nuvem não enxerga essa fila, então a exclusão não tem como
 *   recusá-lo) deixa cascos com um cadastro que nenhum caixa acha mais. Um aberto por pessoa e casco enquanto o saldo
 *   for maior que 0 com a pessoa excluída; fecha sozinho quando o saldo volta a ≤ 0;
 * - **a relevância** `comodato` (D204): o `recalcularRelevancia` das pessoas mexidas mantém a linha (loja nula) enquanto
 *   algum saldo for diferente de zero, depois do saldo (a pessoa tocada fica com versão acima da linha nova).
 *
 * Quem chama já está numa transação com a trava 7300001 (o push e o Reprocessar pela aplicação do evento; o
 * cancelamento pelo ERP pelo `travaVersao`; o recálculo pelo `fn_trava_versao`): todos os lançamentos da empresa ficam
 * em fila, e a soma lida aqui é a definitiva.
 */
import { sql } from 'drizzle-orm';
import { gravarAlerta } from '../sync/handlers/comum.js';
import { recalcularRelevancia } from '../pessoas/relevancia.js';
import type { DbEmpresa } from '../tenancy/tenancy.js';

/** SYNC 9.26, 11.6 (D202): o saldo de cascos em comodato de um cliente ficou abaixo de 0. Um aberto por pessoa e casco. */
export const ALERTA_VASILHAME_COMODATO_NEGATIVO = 'VASILHAME_COMODATO_NEGATIVO';

/** Resolução gravada no alerta que se fecha sozinho. */
export const RESOLUCAO_COMODATO_NEGATIVO = 'O saldo de comodato do cliente voltou a zero ou mais';

/**
 * F3-B39 (README da API › decisão 266): cascos em comodato (saldo maior que 0) com uma pessoa já excluída do cadastro.
 * Um aberto por pessoa e casco.
 */
export const ALERTA_VASILHAME_COMODATO_PESSOA_EXCLUIDA = 'VASILHAME_COMODATO_PESSOA_EXCLUIDA';

/** Resolução gravada no alerta da pessoa excluída que se fecha sozinho. */
export const RESOLUCAO_COMODATO_PESSOA_EXCLUIDA =
  'O saldo de comodato do cliente excluído voltou a zero ou menos';

export type TipoMovimentoComodato = 'emprestimo' | 'baixa' | 'estorno_emprestimo';

/** Um lançamento do comodato (MD 3.5.7). `quantidade` com o sinal do tipo, em texto com 3 casas. */
export interface NovoMovimentoComodato {
  pessoaId: string;
  produtoVasilhameId: string;
  lojaId: string;
  quantidade: string;
  tipo: TipoMovimentoComodato;
  documentoTipo: 'venda' | 'vasilhame';
  documentoId: string;
  terminalId: string | null;
  operadorId: string | null;
  eventoId: string | null;
  ocorridoEm: Date;
  estornoDeId?: string | null;
}

/** O saldo de um par depois do lançamento. */
export interface SaldoComodato {
  pessoaId: string;
  produtoVasilhameId: string;
  quantidade: string;
}

export interface ComodatoLancado {
  /** Lançamentos novos (os repetidos, que já estavam gravados, ficam de fora). */
  lancados: number;
  saldos: SaldoComodato[];
  /**
   * Alertas abertos agora (`VASILHAME_COMODATO_NEGATIVO` e `VASILHAME_COMODATO_PESSOA_EXCLUIDA`; o já aberto do par
   * não conta).
   */
  alertasAbertos: number;
  /** Os tipos dos alertas abertos agora, sem repetição (vão no resultado do evento). */
  tiposAlertas: string[];
  /** Alertas fechados sozinhos porque o saldo voltou ao lugar (≥ 0; da pessoa excluída, ≤ 0). */
  alertasFechados: number;
}

const minusculo = (v: string) => v.toLowerCase();
const parDe = (p: { pessoaId: string; produtoVasilhameId: string }) =>
  `${minusculo(p.pessoaId)}|${minusculo(p.produtoVasilhameId)}`;

/**
 * Grava os lançamentos (os iguais — mesmo documento, pessoa, casco, tipo e estorno — somados num só: o bloco
 * `vasilhames` da venda pode repetir o casco) e refaz o saldo, o alerta e a relevância dos pares mexidos. O lançamento
 * que já existe (o mesmo evento aplicado de novo) é ignorado pelo índice único, sem erro e sem mexer no saldo.
 */
export async function lancarComodato(
  tx: DbEmpresa,
  linhas: readonly NovoMovimentoComodato[],
): Promise<ComodatoLancado> {
  const somadas = new Map<string, NovoMovimentoComodato & { milesimos: bigint }>();
  for (const l of linhas) {
    const chave = [
      l.documentoTipo,
      minusculo(l.documentoId),
      parDe(l),
      l.tipo,
      l.estornoDeId ? minusculo(l.estornoDeId) : '',
    ].join('|');
    const milesimos = BigInt(Math.round(Number(l.quantidade) * 1000));
    const atual = somadas.get(chave);
    if (atual) atual.milesimos += milesimos;
    else somadas.set(chave, { ...l, milesimos });
  }
  const validas = [...somadas.values()].filter((l) => l.milesimos !== 0n);
  if (!validas.length)
    return { lancados: 0, saldos: [], alertasAbertos: 0, tiposAlertas: [], alertasFechados: 0 };
  const texto = (m: bigint) => {
    const negativo = m < 0n;
    const abs = negativo ? -m : m;
    return `${negativo ? '-' : ''}${abs / 1000n}.${String(abs % 1000n).padStart(3, '0')}`;
  };
  const { rows } = await tx.execute<{ pessoa_id: string; produto_vasilhame_id: string; loja_id: string }>(sql`
    insert into movimentos_comodato (pessoa_id, produto_vasilhame_id, loja_id, quantidade, tipo, documento_tipo,
                                     documento_id, terminal_id, operador_id, evento_id, ocorrido_em, estorno_de_id)
    values ${sql.join(
      validas.map(
        (
          l,
        ) => sql`(${minusculo(l.pessoaId)}::uuid, ${minusculo(l.produtoVasilhameId)}::uuid, ${l.lojaId}::uuid,
                    ${texto(l.milesimos)}::numeric, ${l.tipo}, ${l.documentoTipo}, ${minusculo(l.documentoId)}::uuid,
                    ${l.terminalId}::uuid, ${l.operadorId}::uuid, ${l.eventoId}::uuid, ${l.ocorridoEm.toISOString()}::timestamptz,
                    ${l.estornoDeId ? minusculo(l.estornoDeId) : null}::uuid)`,
      ),
      sql`, `,
    )}
    on conflict do nothing
    returning pessoa_id, produto_vasilhame_id, loja_id`);
  const pares = new Map<string, ParComodato>();
  for (const r of rows) {
    pares.set(parDe({ pessoaId: r.pessoa_id, produtoVasilhameId: r.produto_vasilhame_id }), {
      pessoaId: r.pessoa_id,
      produtoVasilhameId: r.produto_vasilhame_id,
      lojaId: r.loja_id,
    });
  }
  const projetado = await projetarSaldosComodato(tx, [...pares.values()]);
  return { lancados: rows.length, ...projetado };
}

/** Um par (pessoa, casco) a refazer; `lojaId` = a loja do fato que mexeu (vai no alerta), nula no recálculo. */
export interface ParComodato {
  pessoaId: string;
  produtoVasilhameId: string;
  lojaId?: string | null;
}

/**
 * Refaz `saldos_vasilhame_pessoas` dos pares pela soma de `movimentos_comodato` (cria a linha que falta; a que já está
 * certa não é regravada, para não descer de novo), abre ou fecha o `VASILHAME_COMODATO_NEGATIVO` e o
 * `VASILHAME_COMODATO_PESSOA_EXCLUIDA` de cada par e recalcula a relevância das pessoas. Os pares em ordem estável
 * (pessoa, casco), como as linhas de saldo do motor.
 */
export async function projetarSaldosComodato(
  tx: DbEmpresa,
  paresInformados: readonly ParComodato[],
): Promise<Omit<ComodatoLancado, 'lancados'>> {
  const unicos = new Map<string, ParComodato>();
  for (const p of paresInformados) unicos.set(parDe(p), p);
  const pares = [...unicos.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, p]) => p);
  if (!pares.length) return { saldos: [], alertasAbertos: 0, tiposAlertas: [], alertasFechados: 0 };
  const pessoas = `{${pares.map((p) => minusculo(p.pessoaId)).join(',')}}`;
  const cascos = `{${pares.map((p) => minusculo(p.produtoVasilhameId)).join(',')}}`;
  await tx.execute(sql`
    insert into saldos_vasilhame_pessoas (pessoa_id, produto_vasilhame_id, quantidade)
    select v.pessoa_id, v.produto_vasilhame_id,
           coalesce((select sum(m.quantidade) from movimentos_comodato m
                      where m.pessoa_id = v.pessoa_id and m.produto_vasilhame_id = v.produto_vasilhame_id), 0)
      from unnest(${pessoas}::uuid[], ${cascos}::uuid[]) with ordinality as v(pessoa_id, produto_vasilhame_id, ordem)
     order by v.ordem
    on conflict (pessoa_id, produto_vasilhame_id) do update set quantidade = excluded.quantidade
     where saldos_vasilhame_pessoas.quantidade is distinct from excluded.quantidade`);
  const { rows } = await tx.execute<{
    pessoa_id: string;
    produto_vasilhame_id: string;
    quantidade: string;
    pessoa_nome: string;
    pessoa_excluida: boolean;
    casco_nome: string;
  }>(sql`
    select s.pessoa_id, s.produto_vasilhame_id, s.quantidade::text as quantidade, p.nome as pessoa_nome,
           p.excluido_em is not null as pessoa_excluida, pr.nome as casco_nome
      from saldos_vasilhame_pessoas s
      join pessoas p on p.id = s.pessoa_id
      join produtos pr on pr.id = s.produto_vasilhame_id
      join unnest(${pessoas}::uuid[], ${cascos}::uuid[]) as v(pessoa_id, produto_vasilhame_id)
        on v.pessoa_id = s.pessoa_id and v.produto_vasilhame_id = s.produto_vasilhame_id`);
  let alertasAbertos = 0;
  const tiposAlertas = new Set<string>();
  // As chaves dos alertas a fechar (os dois tipos) vão num UPDATE só, no fim.
  const fechar: string[] = [];
  for (const r of rows) {
    const par = unicos.get(parDe({ pessoaId: r.pessoa_id, produtoVasilhameId: r.produto_vasilhame_id }));
    const quantidade = Number(r.quantidade);
    const cascos = Math.abs(quantidade).toLocaleString('pt-BR');
    const base = {
      severidade: 'aviso' as const,
      lojaId: par?.lojaId ?? null,
      entidade: 'pessoas',
      registroId: r.pessoa_id,
      dados: {
        pessoa_id: r.pessoa_id,
        produto_vasilhame_id: r.produto_vasilhame_id,
        quantidade: r.quantidade,
      },
    };
    const chaveNegativo = `vasilhame_comodato_negativo:${r.pessoa_id}:${r.produto_vasilhame_id}`;
    if (quantidade < 0) {
      const novo = await gravarAlerta(tx, {
        ...base,
        tipo: ALERTA_VASILHAME_COMODATO_NEGATIVO,
        titulo: `Comodato negativo: ${r.pessoa_nome}`.slice(0, 150),
        mensagem:
          `O saldo de ${r.casco_nome} em comodato com ${r.pessoa_nome} ficou ${cascos} abaixo de zero: uma devolução ` +
          'chegou antes do empréstimo de outro caixa, ou a venda do empréstimo foi cancelada depois da devolução. O ' +
          'alerta se fecha sozinho quando o saldo voltar a zero ou mais; se continuar aberto, confira o extrato do cliente.',
        chaveDeduplicacao: chaveNegativo,
      });
      if (novo) {
        alertasAbertos++;
        tiposAlertas.add(ALERTA_VASILHAME_COMODATO_NEGATIVO);
      }
    } else {
      fechar.push(chaveNegativo);
    }
    // O empréstimo que chegou depois da exclusão (decisão 266): a pessoa não desce mais aos caixas (a relevância
    // `comodato` só vale para a viva), então nenhum caixa a acha para a baixa. Só o ERP pode avisar.
    const chaveExcluida = `vasilhame_comodato_pessoa_excluida:${r.pessoa_id}:${r.produto_vasilhame_id}`;
    if (r.pessoa_excluida && quantidade > 0) {
      const novo = await gravarAlerta(tx, {
        ...base,
        tipo: ALERTA_VASILHAME_COMODATO_PESSOA_EXCLUIDA,
        titulo: `Comodato com cliente excluído: ${r.pessoa_nome}`.slice(0, 150),
        mensagem:
          `O cadastro de ${r.pessoa_nome} foi excluído, mas ficaram ${cascos} ${r.casco_nome} em comodato com essa ` +
          'pessoa: um caixa que estava sem internet registrou o empréstimo depois da exclusão. O cliente não aparece ' +
          'mais nos caixas para a devolução: combine com ele a devolução dos cascos e confira o extrato. O alerta se ' +
          'fecha sozinho quando o saldo voltar a zero.',
        chaveDeduplicacao: chaveExcluida,
      });
      if (novo) {
        alertasAbertos++;
        tiposAlertas.add(ALERTA_VASILHAME_COMODATO_PESSOA_EXCLUIDA);
      }
    } else {
      fechar.push(chaveExcluida);
    }
  }
  let alertasFechados = 0;
  if (fechar.length) {
    const { rows: fechados } = await tx.execute<{ id: string }>(sql`
      update alertas
         set resolvido_em = now(),
             resolucao = case when tipo = ${ALERTA_VASILHAME_COMODATO_NEGATIVO} then ${RESOLUCAO_COMODATO_NEGATIVO}
                              else ${RESOLUCAO_COMODATO_PESSOA_EXCLUIDA} end
       where tipo in (${ALERTA_VASILHAME_COMODATO_NEGATIVO}, ${ALERTA_VASILHAME_COMODATO_PESSOA_EXCLUIDA})
         and chave_deduplicacao = any(${`{${fechar.join(',')}}`}::text[])
         and resolvido_em is null and excluido_em is null
      returning id`);
    alertasFechados = fechados.length;
  }
  // Depois do saldo: a pessoa que ganha a linha `comodato` é tocada com as filhas (a linha do saldo inclusive).
  await recalcularRelevancia(
    tx,
    pares.map((p) => minusculo(p.pessoaId)),
  );
  return {
    saldos: rows.map((r) => ({
      pessoaId: r.pessoa_id,
      produtoVasilhameId: r.produto_vasilhame_id,
      quantidade: r.quantidade,
    })),
    alertasAbertos,
    tiposAlertas: [...tiposAlertas],
    alertasFechados,
  };
}

/** Quem estorna o empréstimo e quando (o cancelamento da venda): a data, o usuário e, no caixa, o terminal e o evento. */
export interface OrigemEstornoComodato {
  vendaId: string;
  dataMovimento: Date;
  usuarioId: string | null;
  terminalId: string | null;
  eventoId: string | null;
}

/**
 * Estorna os empréstimos da venda ainda sem estorno (SYNC 10.4; D85, D203): cada um volta com `estorno_emprestimo`
 * (−), `estorno_de_id`, a loja e a pessoa dele, na data do cancelamento. **Sempre**, qualquer que seja a
 * `pdv.cancelamento_devolve_vazios` (que só vale para os vazios trazidos); depois de uma baixa, o saldo pode ficar
 * negativo, com o alerta. Quem chama trava a linha da venda antes.
 */
export async function estornarComodatoDaVenda(
  tx: DbEmpresa,
  origem: OrigemEstornoComodato,
): Promise<ComodatoLancado> {
  const emprestimos = await emprestimosSemEstorno(tx, origem.vendaId);
  return lancarComodato(
    tx,
    emprestimos.map((e) => ({
      pessoaId: e.pessoa_id,
      produtoVasilhameId: e.produto_vasilhame_id,
      lojaId: e.loja_id,
      quantidade: `-${e.quantidade}`,
      tipo: 'estorno_emprestimo',
      documentoTipo: 'venda',
      documentoId: origem.vendaId,
      terminalId: origem.terminalId,
      operadorId: origem.usuarioId,
      eventoId: origem.eventoId,
      ocorridoEm: origem.dataMovimento,
      estornoDeId: e.id,
    })),
  );
}

/** Os empréstimos da venda que ainda não têm estorno (a prévia do cancelamento soma os cascos a recolher). */
export async function emprestimosSemEstorno(
  db: DbEmpresa,
  vendaId: string,
): Promise<
  Array<{ id: string; pessoa_id: string; produto_vasilhame_id: string; loja_id: string; quantidade: string }>
> {
  const { rows } = await db.execute<{
    id: string;
    pessoa_id: string;
    produto_vasilhame_id: string;
    loja_id: string;
    quantidade: string;
  }>(sql`
    select m.id, m.pessoa_id, m.produto_vasilhame_id, m.loja_id, m.quantidade::text as quantidade
      from movimentos_comodato m
     where m.documento_tipo = 'venda' and m.documento_id = ${vendaId} and m.tipo = 'emprestimo'
       and not exists (select 1 from movimentos_comodato e where e.estorno_de_id = m.id)
     order by m.id`);
  return rows;
}

/** Cascos emprestados na venda que o cancelamento devolve (a prévia do ERP: "recolher N cascos do cliente"). */
export async function cascosARecolher(db: DbEmpresa, vendaId: string): Promise<number> {
  const emprestimos = await emprestimosSemEstorno(db, vendaId);
  return emprestimos.reduce((s, e) => s + Number(e.quantidade), 0);
}
