/**
 * Relatório **Evolução de vendas** (ERP 16.10; PR "Relatórios do dia a dia", REL-B7; README da API › decisão 249): o
 * Σ `vendas.total` das vendas que contam em dois anos (Ano 1 × Ano 2), linha a linha por dia, semana, mês ou hora, com
 * a variação de cada linha e a dos totais.
 *
 * - **As linhas** vêm da regra pura do shared (`periodosEvolucao`): cada linha tem o pedaço de cada ano (os dias
 *   operacionais, as pontas incluídas) e, por hora, a hora local. O ano em que a linha não existe (o 29/02 do ano não
 *   bissexto, a semana 53 do ano de 52, a semana que não toca o mês escolhido) fica **nulo** ("—"); o pedaço sem venda
 *   é `0.00`. A tabela e o gráfico mostram o período todo, mesmo sem venda.
 * - **Por dia, semana e mês**, o filtro é sempre o **dia operacional** gravado (D7): a V5 das 02:30 de 11/11 conta em
 *   10/11. **Por hora**, a hora é a local de `finalizada_em` no fuso de **cada** loja (`lojas.fuso_horario`), e o
 *   período (o mês ou o ano) continua pelo dia operacional; as linhas começam na hora de corte em vigor (`horaDeCorte`:
 *   a da loja com uma loja escolhida, a da empresa com nenhuma ou várias), então a venda das 02:30 vem depois da 23h.
 * - **Por semana**, a semana ISO inteira (segunda a domingo): a semana 46 de 2025 (10 a 16/11/2025) contra a 46 de
 *   2026 (09 a 15/11/2026). No ano inteiro, as semanas do **ano ISO** (o total pode diferir do ano civil: os primeiros
 *   dias de janeiro podem ficar no ano anterior, e os últimos de dezembro no seguinte). Com o mês, **todas** as semanas
 *   que tocam o mês, inteiras, a do ano ISO vizinho na ponta (a linha 00 em janeiro, a 53 em dezembro): nenhum dia do
 *   mês fica fora, e o total pode passar do total do mês (as pontas trazem dias do mês vizinho).
 * - **Variação %** = (Ano 2 − Ano 1) ÷ Ano 1 × 100, com 2 casas em `numeric`; nula com o Ano 1 zero ou um dos lados
 *   nulo. **Totais** = Σ das linhas de cada ano (cada venda cai numa linha só) e a variação deles.
 * - **As lojas** pelas regras comuns (`condicoesLojas`: as permitidas, a de treino fora por padrão, 403 fora delas, 422
 *   inexistente; o caixa só com uma loja).
 * - **Devolução (F3-B50A; D221; README da API › decisão 275):** a venda continua com o total cobrado, e cada pedaço ganha
 *   o "Devolvido" das trocas registradas (Σ `itens_troca.valor_total`) pelo **dia operacional da troca** (a regra comum
 *   do `comum-vendas.ts`; por hora, a hora local de `ocorrida_em` no fuso da loja), na loja e no caixa da troca, e o
 *   líquido = total − devolvido. A variação continua a do total (o que se vendeu), como antes.
 *
 * Sem paginação (no máximo 366 linhas). Uma consulta (`sqlEvolucaoVendas`) serve à tela e à exportação (o provedor da
 * rota comum). Só leitura.
 */
import {
  RELATORIO_EVOLUCAO_VENDAS,
  DIAS_SEMANA_CURTOS,
  filtrosEvolucaoVendasSchema,
  periodosEvolucao,
  type FiltrosEvolucaoVendas,
  type LinhaEvolucaoVendas,
  type RespostaEvolucaoVendas,
} from '@genesis/shared';
import { sql, type SQL } from 'drizzle-orm';
import type { SessaoErp } from '../auth/auth.service.js';
import type { ColunaExportacao } from '../comum/exportacao.js';
import type { ProvedorRelatorio } from '../tarefas/exportar-relatorio.js';
import type { DbEmpresa } from '../tenancy/tenancy.js';
import {
  condicoesLojas,
  garantirCaixaComUmaLoja,
  garantirLojasExistem,
  horaDeCorte,
  DIA_TROCA,
  HORA_TROCA,
  TROCA_CONTA,
  VENDA_CONTA,
} from './comum-vendas.js';

/** Localização da auditoria da exportação. */
export const LOCALIZACAO_EVOLUCAO_VENDAS = 'Relatórios › Evolução de vendas';

/** Os filtros com a hora de corte em vigor lida no `preparar` (por hora, a primeira linha). */
export type FiltrosEvolucaoVendasPreparados = FiltrosEvolucaoVendas & { corte: string };

type Sessao = Pick<SessaoErp, 'lojas'>;

/** A hora local da venda (0–23) no fuso da loja (alias `l`), como no agrupado por Hora do Vendas geral. */
const HORA_LOCAL = sql`extract(hour from coalesce(v.finalizada_em, v.iniciada_em) at time zone l.fuso_horario)::int`;

/**
 * Confere as lojas (entre as permitidas, 403; existentes, 422) e o caixa com uma loja só (422), e lê a hora de corte
 * em vigor (a ordem das horas). Roda no pedido e de novo na execução da tarefa (o `preparar` do provedor), com o acesso
 * de agora.
 */
export async function prepararEvolucaoVendas<F extends FiltrosEvolucaoVendas>(
  db: DbEmpresa,
  sessao: Sessao,
  f: F,
): Promise<F & { corte: string }> {
  condicoesLojas(sessao, f);
  garantirCaixaComUmaLoja(f);
  await garantirLojasExistem(db, f.lojaIds);
  // Em todos os tipos (a resposta devolve a hora de corte em vigor); só por hora ela muda as linhas.
  const corte = await horaDeCorte(db, f.lojaIds);
  return { ...f, corte };
}

/** A menor e a maior data dos pedaços de um ano (o intervalo que a consulta lê pelo índice do dia operacional). */
function extremos(datas: Array<{ inicio: string; fim: string } | null>): [string, string] {
  const validas = datas.filter((d) => d !== null);
  return [
    validas.reduce((m, d) => (d.inicio < m ? d.inicio : m), validas[0]!.inicio),
    validas.reduce((m, d) => (d.fim > m ? d.fim : m), validas[0]!.fim),
  ];
}

/**
 * As linhas com o total de cada ano e a variação, na ordem, e em cada linha os totais (Σ das linhas de cada ano, já
 * arredondadas) e a variação deles (`soma_ano1`, `soma_ano2`, `variacao_total`, a janela sobre todas as linhas). As
 * linhas (`k`) vêm do `periodosEvolucao` como um JSON (um parâmetro, não SQL montado); as vendas (`s`) são somadas por
 * dia (e por hora local, no tipo hora) uma vez só, no intervalo de cada ano, e cada linha soma os dias do seu pedaço,
 * uma vez só (`t` materializada: a variação e os totais leem a soma pronta). Os totais vinham de uma segunda consulta
 * igual à das linhas, e a soma de cada linha se refazia em cada coluna que a lia.
 */
export function sqlEvolucaoVendas(sessao: Sessao, f: FiltrosEvolucaoVendasPreparados): SQL {
  const periodos = periodosEvolucao(f, f.corte);
  const [inicio1, fim1] = extremos(periodos.map((p) => p.ano1));
  const [inicio2, fim2] = extremos(periodos.map((p) => p.ano2));
  const linhas = periodos.map((p) => ({
    ordem: p.ordem,
    chave: p.chave,
    rotulo: p.rotulo,
    hora: p.hora,
    inicio1: p.ano1?.inicio ?? null,
    fim1: p.ano1?.fim ?? null,
    dia_semana1: p.ano1?.diaSemana ?? null,
    inicio2: p.ano2?.inicio ?? null,
    fim2: p.ano2?.fim ?? null,
    dia_semana2: p.ano2?.diaSemana ?? null,
  }));
  const c: SQL[] = [
    VENDA_CONTA,
    sql`(v.dia_operacional between ${inicio1}::date and ${fim1}::date
         or v.dia_operacional between ${inicio2}::date and ${fim2}::date)`,
    ...condicoesLojas(sessao, f),
  ];
  if (f.numeroCaixa !== undefined) c.push(sql`v.numero_caixa = ${f.numeroCaixa}`);
  // As trocas que contam nos dois intervalos, pelo dia operacional da troca, na loja e no caixa da troca (F3-B50A).
  const ct: SQL[] = [
    TROCA_CONTA,
    sql`(${DIA_TROCA} between ${inicio1}::date and ${fim1}::date
         or ${DIA_TROCA} between ${inicio2}::date and ${fim2}::date)`,
    ...condicoesLojas(sessao, f),
  ];
  if (f.numeroCaixa !== undefined) ct.push(sql`tr.numero_caixa = ${f.numeroCaixa}`);
  const hora = f.tipo === 'hora' ? HORA_LOCAL : sql`null::int`;
  const horaTroca = f.tipo === 'hora' ? HORA_TROCA : sql`null::int`;
  // A soma de um ano na linha: nula quando a linha não existe naquele ano; zero quando existe e não tem venda.
  const soma = (coluna: SQL, inicio: SQL, fim: SQL) => sql`
    case when ${inicio} is not null then coalesce((
      select sum(${coluna}) from s
       where s.dia between ${inicio} and ${fim} and (k.hora is null or s.hora = k.hora)), 0) end`;
  return sql`
    with k as (
      select * from jsonb_to_recordset(${JSON.stringify(linhas)}::jsonb)
        as k(ordem int, chave text, rotulo text, hora int, inicio1 date, fim1 date, dia_semana1 int,
             inicio2 date, fim2 date, dia_semana2 int)
    ),
    s as materialized (
      select u.dia, u.hora, sum(u.total) as total, sum(u.devolvido) as devolvido
        from (
          select v.dia_operacional as dia, ${hora} as hora, sum(v.total) as total, 0::numeric as devolvido
            from vendas v join lojas l on l.id = v.loja_id
           where ${sql.join(c, sql` and `)}
           group by 1, 2
          union all
          select ${DIA_TROCA}, ${horaTroca}, 0,
                 coalesce(sum((select sum(it.valor_total) from itens_troca it where it.troca_id = tr.id)), 0)
            from trocas tr join lojas l on l.id = tr.loja_id
           where ${sql.join(ct, sql` and `)}
           group by 1, 2) u
       group by 1, 2
    ),
    t as materialized (
      select k.ordem, k.chave, k.rotulo, k.dia_semana1, k.dia_semana2,
             ${soma(sql`s.total`, sql`k.inicio1`, sql`k.fim1`)} as total1,
             ${soma(sql`s.total`, sql`k.inicio2`, sql`k.fim2`)} as total2,
             ${soma(sql`s.devolvido`, sql`k.inicio1`, sql`k.fim1`)} as devolvido1,
             ${soma(sql`s.devolvido`, sql`k.inicio2`, sql`k.fim2`)} as devolvido2
        from k
    ),
    r as (
      select t.*, coalesce(sum(round(total1, 2)) over (), 0) as soma1, coalesce(sum(round(total2, 2)) over (), 0) as soma2,
             coalesce(sum(round(devolvido1, 2)) over (), 0) as soma_dev1,
             coalesce(sum(round(devolvido2, 2)) over (), 0) as soma_dev2
        from t
    )
    select ordem, chave, rotulo, dia_semana1, dia_semana2,
           round(total1, 2)::text as total_ano1, round(total2, 2)::text as total_ano2,
           round((total2 - total1) / nullif(total1, 0) * 100, 2)::text as variacao,
           round(devolvido1, 2)::text as devolvido_ano1, round(devolvido2, 2)::text as devolvido_ano2,
           (round(total1, 2) - round(devolvido1, 2))::text as liquido_ano1,
           (round(total2, 2) - round(devolvido2, 2))::text as liquido_ano2,
           soma1::numeric(15, 2)::text as soma_ano1, soma2::numeric(15, 2)::text as soma_ano2,
           round((soma2 - soma1) / nullif(soma1, 0) * 100, 2)::text as variacao_total,
           soma_dev1::numeric(15, 2)::text as soma_dev1, soma_dev2::numeric(15, 2)::text as soma_dev2,
           (soma1 - soma_dev1)::numeric(15, 2)::text as soma_liq1, (soma2 - soma_dev2)::numeric(15, 2)::text as soma_liq2
      from r
     order by ordem`;
}

interface LinhaBanco {
  ordem: number;
  chave: string;
  rotulo: string;
  dia_semana1: number | null;
  dia_semana2: number | null;
  total_ano1: string | null;
  total_ano2: string | null;
  variacao: string | null;
  devolvido_ano1: string | null;
  devolvido_ano2: string | null;
  liquido_ano1: string | null;
  liquido_ano2: string | null;
  soma_ano1: string;
  soma_ano2: string;
  variacao_total: string | null;
  soma_dev1: string;
  soma_dev2: string;
  soma_liq1: string;
  soma_liq2: string;
  [k: string]: unknown;
}

const linha = (r: LinhaBanco): LinhaEvolucaoVendas => ({
  chave: r.chave,
  rotulo: r.rotulo,
  diaSemanaAno1: r.dia_semana1 === null ? null : Number(r.dia_semana1),
  diaSemanaAno2: r.dia_semana2 === null ? null : Number(r.dia_semana2),
  totalAno1: r.total_ano1,
  totalAno2: r.total_ano2,
  variacao: r.variacao,
  devolvidoAno1: r.devolvido_ano1,
  devolvidoAno2: r.devolvido_ano2,
  liquidoAno1: r.liquido_ano1,
  liquidoAno2: r.liquido_ano2,
});

/** O relatório inteiro: as linhas, os totais e a hora de corte em vigor. */
export async function consultarEvolucaoVendas(
  db: DbEmpresa,
  sessao: Sessao,
  filtros: FiltrosEvolucaoVendas,
): Promise<RespostaEvolucaoVendas> {
  const f = await prepararEvolucaoVendas(db, sessao, filtros);
  // Uma transação só de leitura com o JIT desligado (como o Estoque Atual, decisão 178): o custo estimado das somas por
  // linha passa do limite do JIT, e o PostgreSQL levava mais tempo compilando do que somando (1,1 s de 1,4 s por hora,
  // 1 ano de uma loja com 3 lojas no banco).
  const rows = await db.transaction(
    async (tx) => {
      await tx.execute(sql`set local jit = off`);
      return (await tx.execute<LinhaBanco>(sqlEvolucaoVendas(sessao, f))).rows;
    },
    { accessMode: 'read only' },
  );
  // Os totais vêm em cada linha (a janela); sem linha nenhuma, zero e sem variação.
  const t = rows[0];
  return {
    itens: rows.map(linha),
    totais: {
      totalAno1: t?.soma_ano1 ?? '0.00',
      totalAno2: t?.soma_ano2 ?? '0.00',
      variacao: t?.variacao_total ?? null,
      devolvidoAno1: t?.soma_dev1 ?? '0.00',
      devolvidoAno2: t?.soma_dev2 ?? '0.00',
      liquidoAno1: t?.soma_liq1 ?? '0.00',
      liquidoAno2: t?.soma_liq2 ?? '0.00',
    },
    horaCorte: f.corte,
  };
}

const numero = (v: string | null) => (v === null ? null : Number(v));
const diaSemana = (d: number | null) => (d === null ? '—' : DIAS_SEMANA_CURTOS[Number(d) - 1]!);
const ROTULO_PERIODO: Record<FiltrosEvolucaoVendas['tipo'], string> = {
  dia: 'Dia',
  semana: 'Semana',
  mes: 'Mês',
  hora: 'Hora',
};

/**
 * As colunas do arquivo, na ordem da tela (16.10): o período (o rótulo do tipo), o dia da semana dos dois anos (só por
 * dia, "seg / ter"), o total de cada ano (com o ano no cabeçalho), a variação e, desde o F3-B50A, o devolvido e o
 * líquido de cada ano. Sem a linha de totais, como os outros relatórios (a planilha soma).
 */
export function colunasEvolucaoVendas(f: FiltrosEvolucaoVendas): ColunaExportacao<LinhaBanco>[] {
  const colunas: ColunaExportacao<LinhaBanco>[] = [
    { rotulo: ROTULO_PERIODO[f.tipo], valor: (r) => r.rotulo, largura: 10 },
  ];
  if (f.tipo === 'dia')
    colunas.push({
      rotulo: 'Dia da semana',
      valor: (r) => `${diaSemana(r.dia_semana1)} / ${diaSemana(r.dia_semana2)}`,
      largura: 14,
    });
  colunas.push(
    { rotulo: `Total ${f.ano1}`, valor: (r) => numero(r.total_ano1) },
    { rotulo: `Total ${f.ano2}`, valor: (r) => numero(r.total_ano2) },
    { rotulo: 'Variação %', valor: (r) => numero(r.variacao) },
    { rotulo: `Devolvido ${f.ano1}`, valor: (r) => numero(r.devolvido_ano1) },
    { rotulo: `Devolvido ${f.ano2}`, valor: (r) => numero(r.devolvido_ano2) },
    { rotulo: `Líquido ${f.ano1}`, valor: (r) => numero(r.liquido_ano1) },
    { rotulo: `Líquido ${f.ano2}`, valor: (r) => numero(r.liquido_ano2) },
  );
  return colunas;
}

/**
 * Provedor da exportação (`GET /relatorios/evolucao-vendas/exportar`, decisão 177): as linhas com os filtros, na ordem
 * da tela, e as lojas, o caixa e a hora de corte conferidos de novo na execução da tarefa (`preparar`).
 */
export function provedorEvolucaoVendas(): ProvedorRelatorio<
  FiltrosEvolucaoVendasPreparados,
  LinhaBanco,
  FiltrosEvolucaoVendas
> {
  return {
    chave: RELATORIO_EVOLUCAO_VENDAS,
    nomeArquivo: 'Relatorio_Evolucao_Vendas',
    permissao: 'relatorios.evolucao_vendas',
    entidade: 'vendas',
    localizacao: LOCALIZACAO_EVOLUCAO_VENDAS,
    filtros: filtrosEvolucaoVendasSchema,
    preparar: (db, sessao, f) => prepararEvolucaoVendas(db, sessao, f),
    colunas: (_sessao, f) => colunasEvolucaoVendas(f),
    consulta: (sessao, f) => sqlEvolucaoVendas(sessao, f),
    // O cursor da exportação sem o JIT, como a tela (decisão 178).
    semJit: true,
  };
}
