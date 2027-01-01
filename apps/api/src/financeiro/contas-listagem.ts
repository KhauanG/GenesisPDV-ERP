/**
 * A listagem de Contas a pagar e a receber (Fase 4, F4-B7; ERP 14.2, 14.3; README da API › decisão 314): os filtros, a
 * ordenação, o `from` e os totais comuns à tela (`GET /contas-pagar`, `GET /contas-receber`) e à exportação
 * (`GET /contas-*\/exportacao`, no mecanismo comum). Uma linha por parcela; a **Atrasada** é derivada no SQL, no fuso
 * da loja da conta (plano da Fase 4 › Padrões): a parcela que ainda deve, vencida antes de hoje na loja. O arquivo traz
 * exatamente as parcelas da tela, na mesma ordem.
 */
import {
  decTexto,
  EXPORTACAO_CONTAS,
  filtroContasSchema,
  mesDaData,
  ORIGENS_INTEGRACAO_FILTRO,
  RECURSO_CONTAS,
  ROTULO_TIPO_CONTA,
  ROTULOS_ORIGEM_FILTRO_CONTA,
  ROTULOS_SITUACAO_PARCELA,
  SITUACOES_EM_ABERTO,
  type FiltroContas,
  type ListagemContas,
  type OrigemContaFinanceira,
  type ParcelaContaLinha,
  type SituacaoParcelaExibida,
  type SituacaoParcelaFinanceira,
  type TipoContaFinanceira,
} from '@genesis/shared';
import { sql, type SQL } from 'drizzle-orm';
import type { SessaoErp } from '../auth/auth.service.js';
import { lojaPermitida } from '../autorizacao/lojas.js';
import { contem, ordemDaQuery } from '../comum/cadastro.js';
import { ErroApi } from '../comum/erros.js';
import { garantirPodeExportar, type ColunaExportacao } from '../comum/exportacao.js';
import { fusoDaEmpresa, lerHojeNaEmpresa } from '../comum/fuso.js';
import type { ProvedorRelatorio } from '../tarefas/exportar-relatorio.js';
import type { DbEmpresa } from '../tenancy/tenancy.js';
import { condicoesLoja } from '../vendas/consultas.js';

/** A parcela que ainda deve (as situações gravadas de onde a Atrasada sai; `SITUACOES_EM_ABERTO` do shared). */
export const ABERTAS = sql`(${sql.join(
  SITUACOES_EM_ABERTO.map((s) => sql`${s}`),
  sql`, `,
)})`;

/** O dia de hoje na loja da conta (`h.hoje`; `l` é a loja): a referência da Atrasada na listagem e no detalhe. */
export const HOJE_NA_LOJA_DA_CONTA = sql`cross join lateral (
  select (now() at time zone coalesce(l.fuso_horario, ${fusoDaEmpresa}))::date as hoje) h`;

/**
 * O `from` da listagem (aliases `p` parcela, `c` conta, `l` loja, `pe` pessoa, `pc` plano, `f` forma efetiva, `v`
 * venda, `h.hoje` o dia na loja). A forma da parcela vale antes da da conta (a venda com duas formas a prazo).
 */
export const DE_LISTAGEM_CONTAS = sql`
  from parcelas_financeiras p
  join contas_financeiras c on c.id = p.conta_id
  join lojas l on l.id = c.loja_id
  join planos_contas pc on pc.id = c.plano_contas_id
  left join pessoas pe on pe.id = c.pessoa_id
  left join formas_pagamento f on f.id = coalesce(p.forma_pagamento_id, c.forma_pagamento_id)
  left join vendas v on v.id = c.venda_id
  ${HOJE_NA_LOJA_DA_CONTA}`;

/**
 * A situação exibida (a Atrasada derivada no lugar de Em aberto, Parcial e Boleto enviado vencidas; `p` é a parcela e
 * `h.hoje` o `HOJE_NA_LOJA_DA_CONTA`). A mesma no detalhe da conta.
 */
export const SITUACAO_EXIBIDA = sql`(case when p.situacao in ${ABERTAS} and p.valor_liquido > p.valor_pago
  and p.vencimento < h.hoje then 'atrasada' else p.situacao end)`;

/** O saldo da linha: o que ainda deve; a cancelada e a renegociada não devem nada (já saíram do saldo). */
export const SALDO_LINHA = sql`(case when p.situacao in ('cancelada', 'renegociada') then 0
  else greatest(p.valor_liquido - p.valor_pago, 0) end)`;

const lista = (valores: readonly string[]) =>
  sql.join(
    valores.map((v) => sql`${v}`),
    sql`, `,
  );

export const colunasOrdenacaoContas: Record<string, SQL> = {
  pessoa: sql`lower(fn_unaccent(coalesce(pe.nome, '')))`,
  descricao: sql`lower(fn_unaccent(c.descricao))`,
  plano: sql`lower(fn_unaccent(pc.nome))`,
  vencimento: sql`p.vencimento`,
  total: sql`p.valor_liquido`,
  pago: sql`p.valor_pago`,
  saldo: SALDO_LINHA,
  situacao: SITUACAO_EXIBIDA,
  loja: sql`l.codigo`,
  codigo: sql`c.codigo`,
  forma: sql`lower(fn_unaccent(coalesce(f.descricao, '')))`,
  pagamento: sql`p.data_pagamento`,
};

/**
 * Completa os filtros com o que depende do banco, no pedido e de novo na execução da tarefa: o Vencimento sem as duas
 * datas vira o mês atual no fuso da empresa (o arquivo da tarefa traz o mesmo mês da tela), e a conta corrente das
 * baixas tem de ser visível ao usuário (a de outra loja, ou a sem loja para quem não tem todas, é 403, como no extrato).
 */
export async function prepararFiltroContas(
  db: DbEmpresa,
  sessao: SessaoErp,
  f: FiltroContas,
): Promise<FiltroContas> {
  if (f.contaCorrenteId) {
    const { rows } = await db.execute<{ loja_id: string | null }>(sql`
      select loja_id from contas_correntes where id = ${f.contaCorrenteId} and excluido_em is null`);
    const conta = rows[0];
    if (!conta) throw ErroApi.naoEncontrado('Conta corrente não encontrada.');
    const visivel = conta.loja_id === null ? sessao.lojas === null : lojaPermitida(sessao, conta.loja_id);
    if (!visivel) throw ErroApi.semPermissao('Você não tem acesso a esta conta corrente.');
  }
  if (f.todosVencimentos || f.vencimentoInicial || f.vencimentoFinal) return f;
  const mes = mesDaData(await lerHojeNaEmpresa(db));
  return { ...f, vencimentoInicial: mes.inicio, vencimentoFinal: mes.fim };
}

/** As condições da listagem (o `where`), com a loja fora das permitidas recusada (403, `condicoesLoja`). */
export function condicoesListagemContas(sessao: SessaoErp, tipo: TipoContaFinanceira, f: FiltroContas): SQL {
  const c: SQL[] = [
    sql`c.tipo = ${tipo}`,
    sql`p.excluido_em is null`,
    sql`c.excluido_em is null`,
    ...condicoesLoja(sessao, f),
  ];
  const termo = contem(f.busca);
  if (termo) {
    const digitos = f.busca!.replace(/\D/g, '');
    c.push(sql`(pe.busca like lower(fn_unaccent(${termo})) or fn_unaccent(c.descricao) ilike fn_unaccent(${termo})
      or c.documento ilike ${termo} ${digitos.length >= 11 ? sql`or pe.cpf_cnpj = ${digitos}` : sql``})`);
  }
  if (f.pessoaId) c.push(sql`c.pessoa_id = ${f.pessoaId}`);
  if (f.planoContasId)
    c.push(sql`c.plano_contas_id in (
      with recursive arvore as (
        select id from planos_contas where id = ${f.planoContasId}
        union all
        select filho.id from planos_contas filho join arvore a on filho.pai_id = a.id
      ) select id from arvore)`);
  if (f.situacoes.length) c.push(sql`${SITUACAO_EXIBIDA} in (${lista(f.situacoes)})`);
  if (!f.todosVencimentos) {
    if (f.vencimentoInicial) c.push(sql`p.vencimento >= ${f.vencimentoInicial}::date`);
    if (f.vencimentoFinal) c.push(sql`p.vencimento <= ${f.vencimentoFinal}::date`);
  }
  if (f.pagamentoInicial) c.push(sql`p.data_pagamento >= ${f.pagamentoInicial}::date`);
  if (f.pagamentoFinal) c.push(sql`p.data_pagamento <= ${f.pagamentoFinal}::date`);
  switch (f.origem) {
    case undefined:
      break;
    case 'venda_pdv':
      c.push(sql`c.origem = 'venda' and v.numero_caixa > 0`);
      break;
    case 'venda_erp':
      c.push(sql`c.origem = 'venda' and v.numero_caixa = 0`);
      break;
    case 'integracao':
      c.push(sql`c.origem in (${lista(ORIGENS_INTEGRACAO_FILTRO)})`);
      break;
    default:
      c.push(sql`c.origem = ${f.origem}`);
  }
  // A conta corrente das baixas válidas (a original não estornada; o estorno não conta).
  if (f.contaCorrenteId)
    c.push(sql`exists (select 1 from baixas_financeiras b where b.parcela_id = p.id and b.estorno_de_id is null
      and not b.estornada and b.conta_corrente_id = ${f.contaCorrenteId})`);
  if (f.formaPagamentoId) c.push(sql`f.id = ${f.formaPagamentoId}`);
  return sql.join(c, sql` and `);
}

/** A ordem da listagem: a da query (padrão: o vencimento, do mais antigo), com o desempate pela conta e o número. */
export function ordemListagemContas(f: FiltroContas): SQL[] {
  return [...ordemDaQuery(f, colunasOrdenacaoContas, 'vencimento:asc', sql`c.codigo`), sql`p.numero`];
}

/** As colunas da linha (a tela e a exportação). */
const COLUNAS_LINHA = sql`p.id as parcela_id, c.id as conta_id, c.codigo as conta_codigo, c.origem, c.pessoa_id,
  pe.nome as pessoa_nome, c.descricao, c.documento, c.plano_contas_id, pc.codigo as plano_codigo, pc.nome as plano_nome,
  p.numero, p.quantidade_parcelas, p.vencimento::text as vencimento, p.valor_liquido::text as valor_liquido,
  p.valor_pago::text as valor_pago, ${SALDO_LINHA}::text as saldo, p.situacao, ${SITUACAO_EXIBIDA} as situacao_exibida,
  p.data_pagamento::text as data_pagamento, c.loja_id, l.codigo as loja_codigo, l.nome as loja_nome,
  f.id as forma_id, f.descricao as forma_descricao, c.venda_id, v.numero_exibicao as venda_numero, v.numero_caixa as venda_caixa,
  p.codigo_barras_pix, p.versao`;

/** Uma linha crua (numeric e date chegam como texto). */
export interface LinhaContaBruta extends Record<string, unknown> {
  parcela_id: string;
  conta_id: string;
  conta_codigo: number;
  origem: OrigemContaFinanceira;
  pessoa_id: string | null;
  pessoa_nome: string | null;
  descricao: string;
  documento: string | null;
  plano_contas_id: string;
  plano_codigo: string;
  plano_nome: string;
  numero: number;
  quantidade_parcelas: number;
  vencimento: string;
  valor_liquido: string;
  valor_pago: string;
  saldo: string;
  situacao: SituacaoParcelaFinanceira;
  situacao_exibida: SituacaoParcelaExibida;
  data_pagamento: string | null;
  loja_id: string;
  loja_codigo: number;
  loja_nome: string;
  forma_id: string | null;
  forma_descricao: string | null;
  venda_id: string | null;
  venda_numero: string | null;
  venda_caixa: number | null;
  codigo_barras_pix: string | null;
  versao: number;
}

/** Dinheiro em texto decimal, sem passar por `number` (ADR-05; o mesmo do detalhe da conta). */
const dinheiro = (v: string) => decTexto(v, 2);

function linha(r: LinhaContaBruta): ParcelaContaLinha {
  return {
    parcelaId: r.parcela_id,
    contaId: r.conta_id,
    contaCodigo: r.conta_codigo,
    origem: r.origem,
    pessoaId: r.pessoa_id,
    pessoaNome: r.pessoa_nome,
    descricao: r.descricao,
    documento: r.documento,
    planoContasId: r.plano_contas_id,
    planoContasCodigo: r.plano_codigo,
    planoContasNome: r.plano_nome,
    numero: r.numero,
    quantidadeParcelas: r.quantidade_parcelas,
    vencimento: r.vencimento,
    valorLiquido: dinheiro(r.valor_liquido),
    valorPago: dinheiro(r.valor_pago),
    saldo: dinheiro(r.saldo),
    situacao: r.situacao,
    situacaoExibida: r.situacao_exibida,
    dataPagamento: r.data_pagamento,
    lojaId: r.loja_id,
    lojaNome: r.loja_nome,
    formaPagamentoId: r.forma_id,
    formaPagamentoDescricao: r.forma_descricao,
    vendaId: r.venda_id,
    vendaNumeroExibicao: r.venda_numero,
    codigoBarrasPix: r.codigo_barras_pix,
    versao: r.versao,
  };
}

/**
 * A página da listagem com os totais do rodapé (as somas de todas as linhas filtradas, não só da página: o total é o
 * valor líquido, o pago é o abatido pelas baixas válidas, o saldo é o `SALDO_LINHA`). Duas leituras na mesma consulta
 * de `read committed`: uma baixa gravada no meio pode aparecer numa e não na outra (a tela relê depois de cada ação).
 */
export async function listarContas(
  db: DbEmpresa,
  sessao: SessaoErp,
  tipo: TipoContaFinanceira,
  filtro: FiltroContas,
  limite: number,
  deslocamento: number,
): Promise<ListagemContas> {
  const f = await prepararFiltroContas(db, sessao, filtro);
  const onde = condicoesListagemContas(sessao, tipo, f);
  const ordem = ordemListagemContas(f);
  const { rows } = await db.execute<LinhaContaBruta>(sql`
    select ${COLUNAS_LINHA} ${DE_LISTAGEM_CONTAS}
     where ${onde}
     order by ${sql.join(ordem, sql`, `)}
     limit ${limite} offset ${deslocamento}`);
  const { rows: somas } = await db.execute<{ n: number; total: string; pago: string; saldo: string }>(sql`
    select count(*)::int as n, coalesce(sum(p.valor_liquido), 0)::text as total,
           coalesce(sum(p.valor_pago), 0)::text as pago, coalesce(sum(${SALDO_LINHA}), 0)::text as saldo
      ${DE_LISTAGEM_CONTAS}
     where ${onde}`);
  const s = somas[0]!;
  return {
    itens: rows.map(linha),
    total: s.n,
    pagina: filtro.pagina,
    tamanho: filtro.tamanho,
    totais: { quantidade: s.n, total: dinheiro(s.total), pago: dinheiro(s.pago), saldo: dinheiro(s.saldo) },
    vencimento: f.todosVencimentos
      ? null
      : { inicio: f.vencimentoInicial ?? null, fim: f.vencimentoFinal ?? null },
  };
}

// ------------------------------------------------------------------------------------------------ exportação

export const LOCALIZACAO_EXPORTACAO_CONTAS: Record<TipoContaFinanceira, string> = {
  pagar: 'Financeiro › Contas a pagar › Exportar',
  receber: 'Financeiro › Contas a receber › Exportar',
};

const numero = (v: unknown) => (v === null || v === undefined ? null : Number(v));

/** A origem no arquivo: o rótulo do filtro (a venda pelo caixa: o 0 é o ERP). */
function rotuloOrigem(r: LinhaContaBruta): string {
  if (r.origem === 'venda')
    return ROTULOS_ORIGEM_FILTRO_CONTA[r.venda_caixa === 0 ? 'venda_erp' : 'venda_pdv'];
  if ((ORIGENS_INTEGRACAO_FILTRO as readonly string[]).includes(r.origem))
    return ROTULOS_ORIGEM_FILTRO_CONTA.integracao;
  return ROTULOS_ORIGEM_FILTRO_CONTA[r.origem as keyof typeof ROTULOS_ORIGEM_FILTRO_CONTA] ?? r.origem;
}

/**
 * O provedor da exportação de cada listagem (`GET /contas-pagar/exportacao`, `GET /contas-receber/exportacao`; F4-B7;
 * README da API › decisão 314), no mecanismo comum (na hora ou em tarefa, com a auditoria `exportar`). O acesso é
 * `contas_*.exportar` (ou `relatorios.exportar`) com `contas_*.ver`; a loja e a conta corrente fora do alcance dão 403
 * no pedido e de novo na execução.
 */
export function provedorListagemContas(
  tipo: TipoContaFinanceira,
): ProvedorRelatorio<FiltroContas, LinhaContaBruta> {
  const recurso = RECURSO_CONTAS[tipo];
  return {
    chave: EXPORTACAO_CONTAS[tipo],
    nomeArquivo: tipo === 'pagar' ? 'Contas_a_Pagar' : 'Contas_a_Receber',
    permissao: `${recurso}.ver`,
    entidade: 'contas_financeiras',
    localizacao: LOCALIZACAO_EXPORTACAO_CONTAS[tipo],
    filtros: filtroContasSchema,
    garantirAcesso(sessao) {
      garantirPodeExportar(sessao, recurso);
      if (!sessao.permissoes.has(`${recurso}.ver`))
        throw new ErroApi('SEM_PERMISSAO', 'Você não tem permissão para exportar.', {
          detalhes: { permissoes: [`${recurso}.ver`] },
        });
    },
    async preparar(db, sessao, f) {
      const pronto = await prepararFiltroContas(db, sessao, f);
      condicoesListagemContas(sessao, tipo, pronto);
      ordemListagemContas(pronto);
      return pronto;
    },
    colunas() {
      const colunas: ColunaExportacao<LinhaContaBruta>[] = [
        { rotulo: 'Nº', valor: (r) => r.conta_codigo },
        { rotulo: ROTULO_TIPO_CONTA[tipo].pessoa, valor: (r) => r.pessoa_nome, largura: 30 },
        { rotulo: 'Descrição', valor: (r) => r.descricao, largura: 30 },
        { rotulo: 'Nº documento', valor: (r) => r.documento },
        { rotulo: 'Plano de contas', valor: (r) => `${r.plano_codigo} - ${r.plano_nome}`, largura: 30 },
        { rotulo: 'Parcela', valor: (r) => `${r.numero}/${r.quantidade_parcelas}` },
        { rotulo: 'Vencimento', valor: (r) => r.vencimento },
        { rotulo: 'Total', valor: (r) => numero(r.valor_liquido) },
        { rotulo: 'Pago', valor: (r) => numero(r.valor_pago) },
        { rotulo: 'Saldo', valor: (r) => numero(r.saldo) },
        {
          rotulo: 'Situação',
          valor: (r) => ROTULOS_SITUACAO_PARCELA[r.situacao_exibida] ?? r.situacao_exibida,
        },
        { rotulo: 'Data de pagamento', valor: (r) => r.data_pagamento },
        { rotulo: 'Loja', valor: (r) => `${r.loja_codigo} - ${r.loja_nome}`, largura: 24 },
        { rotulo: 'Origem', valor: rotuloOrigem },
      ];
      if (tipo === 'receber')
        colunas.push(
          { rotulo: 'Forma de pagamento', valor: (r) => r.forma_descricao },
          { rotulo: 'Venda', valor: (r) => r.venda_numero },
        );
      return colunas;
    },
    consulta(sessao, f) {
      const onde = condicoesListagemContas(sessao, tipo, f);
      const ordem = ordemListagemContas(f);
      return sql`select ${COLUNAS_LINHA} ${DE_LISTAGEM_CONTAS} where ${onde} order by ${sql.join(ordem, sql`, `)}`;
    },
  };
}
