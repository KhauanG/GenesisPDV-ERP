/**
 * As abas "Vendas e Financeiro" e "Total" da ficha da pessoa (ERP 7.2; Fase 4, F4-B12; README da API › decisão 319):
 * `GET /pessoas/:id/resumo-financeiro` e `GET /pessoas/:id/totais`. Só leitura, na hora, sem projeção nova.
 *
 * - **Lojas:** tudo nas lojas permitidas da sessão (`lojaVisivel`), com a loja de treino fora por padrão (`treino`,
 *   como nas listagens de contas e no Dashboard). A exceção é o **crédito**, que é da pessoa em todas as lojas (o
 *   limite vale em todas, como no caixa e no saldo do comodato): só a loja de treino sai dele.
 * - **Estoques:** as entradas do fornecedor (recebimentos e NF-e) seguem os **estoques permitidos**
 *   (`estoqueVisivel` sobre o estoque do documento), como as telas de Recebimentos e de NF-e de entrada (decisões 89
 *   e 149: liberar a loja não libera o estoque dela), e não as lojas; da loja do documento, só o filtro de treino.
 * - **Crédito:** as parcelas a receber das formas de crédito (`FORMA_DE_CREDITO`: a prazo, crédito de funcionário e
 *   boleto), as mesmas do crédito que desce ao caixa; o atraso de cada parcela é o de hoje no fuso da loja da conta (a
 *   Atrasada da listagem). O limite efetivo é o da pessoa, senão o `financeiro.limite_credito_padrao`.
 * - **Vendas:** as que contam nos relatórios (`VENDA_CONTA`: a finalizada, sem a cancelada nem a baixa interna, D235)
 *   do `cliente_id` (já a pessoa canônica: o apelido é resolvido no push); o devolvido, pelas trocas registradas cujo
 *   cliente é a pessoa (`CLIENTE_TROCA`). As últimas vendas listam também a cancelada e a baixa interna (marcadas).
 */
import {
  bloqueadoPorAtraso,
  dec,
  decTexto,
  MAXIMO_LINHAS_RESUMO_PESSOA,
  type ContasResumoPessoa,
  type CreditoPessoa,
  type EntradaResumoPessoa,
  type FiltroTreino,
  type OrcamentoResumoPessoa,
  type ParcelaResumoPessoa,
  type ResumoFinanceiroPessoa,
  type SituacaoOrcamento,
  type SituacaoParcelaExibida,
  type TipoContaFinanceira,
  type TotaisPessoa,
  type VendaResumoPessoa,
} from '@genesis/shared';
import { sql, type SQL } from 'drizzle-orm';
import type { SessaoErp } from '../auth/auth.service.js';
import { ErroApi } from '../comum/erros.js';
import { hojeNaEmpresa } from '../comum/fuso.js';
import { lerConfiguracao } from '../configuracoes/valores.js';
import { estoqueVisivel } from '../estoques/permitidos.js';
import { FORMA_DE_CREDITO } from '../financeiro/credito-pessoas.js';
import { ABERTAS, HOJE_NA_LOJA_DA_CONTA, SITUACAO_EXIBIDA } from '../financeiro/contas-listagem.js';
import { SITUACAO_ORCAMENTO } from '../orcamentos/calculo.js';
import {
  CLIENTE_TROCA,
  DE_TROCAS,
  ITEM_CONTA,
  TROCA_CONTA,
  VENDA_CONTA,
} from '../relatorios/comum-vendas.js';
import type { DbEmpresa } from '../tenancy/tenancy.js';
import { lojaVisivel } from '../vendas/consultas.js';
import { alertaLimiteCreditoAberto, alertasRecebimentoAbertos } from '../vendas/vales-erp.js';

/** A loja de treino (alias `l`): `excluir` (o padrão) tira, `somente` deixa só ela, `incluir` não filtra. */
function condicaoTreino(treino: FiltroTreino): SQL {
  if (treino === 'excluir') return sql`not l.treino`;
  if (treino === 'somente') return sql`l.treino`;
  return sql`true`;
}

/** As lojas da consulta (alias `l`): as permitidas da sessão e o filtro da loja de treino. */
function lojasDaConsulta(sessao: SessaoErp, treino: FiltroTreino): SQL {
  const visivel = lojaVisivel(sessao);
  return visivel ? sql`(${condicaoTreino(treino)} and ${visivel})` : condicaoTreino(treino);
}

/** A pessoa existe (e não foi excluída); o fornecedor é a da categoria Fornecedor. 404 sem ela. */
async function lerPessoa(
  db: DbEmpresa,
  pessoaId: string,
): Promise<{ fornecedor: boolean; limite_compras: string | null; bloqueada_credito: boolean }> {
  const { rows } = await db.execute<{
    fornecedor: boolean;
    limite_compras: string | null;
    bloqueada_credito: boolean;
  }>(sql`
    select p.limite_compras::text as limite_compras, p.bloqueada_credito,
           exists (select 1 from pessoas_categorias c where c.pessoa_id = p.id and c.excluido_em is null
                      and c.categoria = 'fornecedor') as fornecedor
      from pessoas p where p.id = ${pessoaId} and p.excluido_em is null`);
  if (!rows[0]) throw ErroApi.naoEncontrado('Pessoa não encontrada.');
  return rows[0];
}

/** O `from` das parcelas da pessoa (aliases `p`, `c`, `l`, `f` a forma efetiva, `h.hoje` o dia na loja da conta). */
const DE_PARCELAS_PESSOA = sql`
  from parcelas_financeiras p
  join contas_financeiras c on c.id = p.conta_id
  join lojas l on l.id = c.loja_id
  left join formas_pagamento f on f.id = coalesce(p.forma_pagamento_id, c.forma_pagamento_id)
  ${HOJE_NA_LOJA_DA_CONTA}`;

/** A parcela da pessoa que ainda deve (a conta e a parcela vivas). */
const PARCELA_ABERTA_DA_PESSOA = (pessoaId: string) =>
  sql`c.pessoa_id = ${pessoaId} and c.excluido_em is null and p.excluido_em is null
      and p.situacao in ${ABERTAS} and p.valor_liquido > p.valor_pago`;

/** O crédito da pessoa (todas as lojas, sem a de treino por padrão), calculado na hora. */
async function creditoDaPessoa(
  db: DbEmpresa,
  pessoaId: string,
  pessoa: { limite_compras: string | null; bloqueada_credito: boolean },
  treino: FiltroTreino,
  /**
   * As lojas da sessão (`null` = todas): o alerta do limite leva só as vendas delas (F4-B24), e os do recebimento no
   * caixa são só os delas (F4-B25).
   */
  lojasSessao: readonly string[] | null,
): Promise<CreditoPessoa> {
  const { rows } = await db.execute<{ aberto: string; atrasado: string; maior_atraso: number }>(sql`
    select coalesce(sum(p.valor_liquido - p.valor_pago), 0)::numeric(15, 2)::text as aberto,
           coalesce(sum(p.valor_liquido - p.valor_pago) filter (where p.vencimento < h.hoje), 0)::numeric(15, 2)::text as atrasado,
           coalesce(max(h.hoje - p.vencimento) filter (where p.vencimento < h.hoje), 0)::int as maior_atraso
      ${DE_PARCELAS_PESSOA}
     where ${PARCELA_ABERTA_DA_PESSOA(pessoaId)} and c.tipo = 'receber' and ${FORMA_DE_CREDITO}
       and ${condicaoTreino(treino)}`);
  const r = rows[0]!;
  const padrao = await lerConfiguracao<string | null>(db, 'financeiro.limite_credito_padrao');
  const diasBloqueio = Number(
    (await lerConfiguracao<number | null>(db, 'financeiro.dias_bloqueio_atraso')) ?? 30,
  );
  const limite = dec(pessoa.limite_compras ?? padrao ?? '0');
  return {
    limite: decTexto(limite, 2),
    limiteProprio: pessoa.limite_compras !== null,
    alertaLimite: await alertaLimiteCreditoAberto(db, pessoaId, lojasSessao),
    // F4-B25: o recebimento no caixa a maior (o excedente no crédito do cliente), o divergente e o pendente.
    alertasRecebimento: await alertasRecebimentoAbertos(db, pessoaId, lojasSessao),
    emAberto: decTexto(r.aberto, 2),
    disponivel: decTexto(limite.minus(dec(r.aberto)), 2),
    atrasado: decTexto(r.atrasado, 2),
    maiorAtrasoDias: r.maior_atraso,
    bloqueadaCredito: pessoa.bloqueada_credito,
    bloqueadoPorAtraso: bloqueadoPorAtraso(r.maior_atraso, diasBloqueio),
    diasBloqueioAtraso: diasBloqueio,
  };
}

/** As parcelas em aberto de um tipo nas lojas da consulta: os totais de todas e as de vencimento mais antigo. */
async function contasDaPessoa(
  db: DbEmpresa,
  pessoaId: string,
  tipo: TipoContaFinanceira,
  lojas: SQL,
): Promise<ContasResumoPessoa> {
  const { rows } = await db.execute<{
    parcela_id: string;
    conta_id: string;
    conta_codigo: number;
    descricao: string;
    documento: string | null;
    numero: number;
    quantidade_parcelas: number;
    vencimento: string;
    valor_liquido: string;
    saldo: string;
    situacao_exibida: SituacaoParcelaExibida;
    dias_atraso: number;
    loja_nome: string;
    total_linhas: number;
    total_saldo: string;
    total_atrasado: string;
  }>(sql`
    select p.id as parcela_id, c.id as conta_id, c.codigo as conta_codigo, c.descricao, c.documento, p.numero,
           p.quantidade_parcelas, p.vencimento::text as vencimento, p.valor_liquido::text as valor_liquido,
           (p.valor_liquido - p.valor_pago)::text as saldo, ${SITUACAO_EXIBIDA} as situacao_exibida,
           greatest(h.hoje - p.vencimento, 0)::int as dias_atraso, l.nome as loja_nome,
           count(*) over ()::int as total_linhas,
           (sum(p.valor_liquido - p.valor_pago) over ())::numeric(15, 2)::text as total_saldo,
           (sum(p.valor_liquido - p.valor_pago) filter (where p.vencimento < h.hoje) over ())::numeric(15, 2)::text
             as total_atrasado
      ${DE_PARCELAS_PESSOA}
     where ${PARCELA_ABERTA_DA_PESSOA(pessoaId)} and c.tipo = ${tipo} and ${lojas}
     order by p.vencimento, c.codigo, p.numero
     limit ${MAXIMO_LINHAS_RESUMO_PESSOA}`);
  const itens: ParcelaResumoPessoa[] = rows.map((r) => ({
    parcelaId: r.parcela_id,
    contaId: r.conta_id,
    contaCodigo: r.conta_codigo,
    descricao: r.descricao,
    documento: r.documento,
    numero: r.numero,
    quantidadeParcelas: r.quantidade_parcelas,
    vencimento: r.vencimento,
    valorLiquido: decTexto(r.valor_liquido, 2),
    saldo: decTexto(r.saldo, 2),
    situacaoExibida: r.situacao_exibida,
    diasAtraso: r.dias_atraso,
    lojaNome: r.loja_nome,
  }));
  return {
    quantidade: rows[0]?.total_linhas ?? 0,
    saldo: decTexto(rows[0]?.total_saldo ?? 0, 2),
    atrasado: decTexto(rows[0]?.total_atrasado ?? 0, 2),
    itens,
  };
}

/** As 20 últimas vendas da pessoa (sem o rascunho), as canceladas e as baixas internas junto, marcadas. */
async function ultimasVendas(db: DbEmpresa, pessoaId: string, lojas: SQL): Promise<VendaResumoPessoa[]> {
  const { rows } = await db.execute<{
    id: string;
    numero_exibicao: string;
    data: string;
    loja_nome: string;
    total: string;
    status: string;
    baixa_interna: boolean;
  }>(sql`
    select v.id, v.numero_exibicao, coalesce(v.dia_operacional, (v.iniciada_em at time zone l.fuso_horario)::date)::text as data,
           l.nome as loja_nome, v.total::text as total, v.status,
           (v.status = 'finalizada' and not ${VENDA_CONTA}) as baixa_interna
      from vendas v join lojas l on l.id = v.loja_id
     where v.cliente_id = ${pessoaId} and v.excluido_em is null and v.status <> 'rascunho' and ${lojas}
     order by coalesce(v.finalizada_em, v.iniciada_em) desc, v.id desc
     limit ${MAXIMO_LINHAS_RESUMO_PESSOA}`);
  return rows.map((r) => ({
    id: r.id,
    numeroExibicao: r.numero_exibicao,
    data: r.data,
    lojaNome: r.loja_nome,
    total: decTexto(r.total, 2),
    status: r.status,
    baixaInterna: r.baixa_interna,
  }));
}

/** Os 20 orçamentos mais recentes da pessoa, com a situação derivada no fuso da loja. */
async function orcamentosDaPessoa(
  db: DbEmpresa,
  pessoaId: string,
  lojas: SQL,
): Promise<OrcamentoResumoPessoa[]> {
  const { rows } = await db.execute<{
    id: string;
    codigo: number;
    data: string;
    valido_ate: string;
    loja_nome: string;
    total: string;
    situacao: SituacaoOrcamento;
  }>(sql`
    select o.id, o.codigo, o.data::text as data, o.valido_ate::text as valido_ate, l.nome as loja_nome,
           o.total::text as total, ${SITUACAO_ORCAMENTO} as situacao
      from orcamentos o join lojas l on l.id = o.loja_id
     where o.pessoa_id = ${pessoaId} and o.excluido_em is null and ${lojas}
     order by o.data desc, o.codigo desc
     limit ${MAXIMO_LINHAS_RESUMO_PESSOA}`);
  return rows.map((r) => ({
    id: r.id,
    codigo: r.codigo,
    data: r.data,
    validoAte: r.valido_ate,
    lojaNome: r.loja_nome,
    total: decTexto(r.total, 2),
    situacao: r.situacao,
  }));
}

/**
 * Os recebimentos manuais e as NF-e de entrada do fornecedor (os 20 mais recentes dos tipos permitidos). A
 * visibilidade é a das telas de cada documento: o **estoque** do documento entre os permitidos da sessão
 * (`estoqueVisivel`, como `GET /recebimentos` e `GET /notas-entrada`), e não a loja: o documento de outro estoque
 * não aparece mesmo na loja permitida, e o do estoque permitido (o CD) aparece mesmo lançado em outra loja. Da loja
 * do documento, só o filtro da loja de treino.
 */
async function entradasDoFornecedor(
  db: DbEmpresa,
  pessoaId: string,
  sessao: SessaoErp,
  treino: FiltroTreino,
  tipos: { recebimentos: boolean; notas: boolean },
): Promise<EntradaResumoPessoa[]> {
  const partes: SQL[] = [];
  if (tipos.recebimentos)
    partes.push(sql`
      select 'recebimento' as tipo, r.id, r.codigo::text as documento, r.data_recebimento as data, l.nome as loja_nome,
             r.valor_total, r.status, r.criado_em
        from recebimentos r join lojas l on l.id = r.loja_id
       where r.fornecedor_id = ${pessoaId} and r.excluido_em is null and ${condicaoTreino(treino)}
         and ${estoqueVisivel(sessao, sql`r.estoque_id`) ?? sql`true`}`);
  if (tipos.notas)
    partes.push(sql`
      select 'nota_entrada' as tipo, n.id, n.numero::text || '/' || n.serie::text as documento,
             (n.data_emissao at time zone l.fuso_horario)::date as data, l.nome as loja_nome, n.valor_total, n.status,
             n.criado_em
        from notas_entrada n join lojas l on l.id = n.loja_id
       where n.fornecedor_id = ${pessoaId} and n.excluido_em is null and ${condicaoTreino(treino)}
         and ${estoqueVisivel(sessao, sql`n.estoque_id`) ?? sql`true`}`);
  if (!partes.length) return [];
  const { rows } = await db.execute<{
    tipo: EntradaResumoPessoa['tipo'];
    id: string;
    documento: string;
    data: string;
    loja_nome: string;
    valor_total: string;
    status: string;
  }>(sql`
    select e.tipo, e.id, e.documento, e.data::text as data, e.loja_nome, e.valor_total::text as valor_total, e.status
      from (${sql.join(partes, sql` union all `)}) e
     order by e.data desc, e.criado_em desc, e.id desc
     limit ${MAXIMO_LINHAS_RESUMO_PESSOA}`);
  return rows.map((r) => ({
    tipo: r.tipo,
    id: r.id,
    documento: r.documento,
    data: r.data,
    lojaNome: r.loja_nome,
    valorTotal: decTexto(r.valor_total, 2),
    status: r.status,
  }));
}

/** `GET /pessoas/:id/resumo-financeiro`: cada bloco com a sua permissão (`null` sem ela). */
export async function resumoFinanceiroPessoa(
  db: DbEmpresa,
  sessao: SessaoErp,
  pessoaId: string,
  treino: FiltroTreino,
): Promise<ResumoFinanceiroPessoa> {
  const pessoa = await lerPessoa(db, pessoaId);
  const pode = (p: string) => sessao.permissoes.has(p);
  const lojas = lojasDaConsulta(sessao, treino);
  const verEntradas = pode('recebimentos.ver') || pode('notas_entrada.ver');
  const [credito, contasReceber, contasPagar, vendas, orcamentos, entradas] = await Promise.all([
    pode('contas_receber.ver') ? creditoDaPessoa(db, pessoaId, pessoa, treino, sessao.lojas) : null,
    pode('contas_receber.ver') ? contasDaPessoa(db, pessoaId, 'receber', lojas) : null,
    pode('contas_pagar.ver') ? contasDaPessoa(db, pessoaId, 'pagar', lojas) : null,
    ultimasVendas(db, pessoaId, lojas),
    pode('orcamentos.ver') ? orcamentosDaPessoa(db, pessoaId, lojas) : null,
    verEntradas
      ? entradasDoFornecedor(db, pessoaId, sessao, treino, {
          recebimentos: pode('recebimentos.ver'),
          notas: pode('notas_entrada.ver'),
        })
      : null,
  ]);
  return {
    fornecedor: pessoa.fornecedor,
    credito,
    contasReceber,
    contasPagar,
    ultimasVendas: vendas,
    orcamentos,
    entradas,
    lojasParciais: sessao.lojas !== null,
  };
}

/** `GET /pessoas/:id/totais`: as compras (vida e 12 meses), o produto mais comprado, o devolvido e o em aberto. */
export async function totaisPessoa(
  db: DbEmpresa,
  sessao: SessaoErp,
  pessoaId: string,
  treino: FiltroTreino,
): Promise<TotaisPessoa> {
  await lerPessoa(db, pessoaId);
  const lojas = lojasDaConsulta(sessao, treino);
  const verReceber = sessao.permissoes.has('contas_receber.ver');
  // Os 12 meses: do mesmo dia de um ano atrás (exclusive) até hoje, no fuso da empresa, pelo dia operacional.
  const desde12Meses = sql`(${hojeNaEmpresa} - interval '12 months')::date`;
  const [compras, produto, devolvido, aberto] = await Promise.all([
    db.execute<{
      total: string;
      quantidade: number;
      total_12: string;
      quantidade_12: number;
      primeira: string | null;
      ultima: string | null;
    }>(sql`
      select coalesce(sum(v.total), 0)::numeric(15, 2)::text as total, count(*)::int as quantidade,
             coalesce(sum(v.total) filter (where v.dia_operacional > ${desde12Meses}), 0)::numeric(15, 2)::text as total_12,
             count(*) filter (where v.dia_operacional > ${desde12Meses})::int as quantidade_12,
             min(v.dia_operacional)::text as primeira, max(v.dia_operacional)::text as ultima
        from vendas v join lojas l on l.id = v.loja_id
       where v.cliente_id = ${pessoaId} and v.excluido_em is null and ${VENDA_CONTA} and ${lojas}`),
    // O mais comprado pelo valor (UN e KG não se somam); o desempate pela quantidade e pelo nome.
    db.execute<{
      produto_id: string;
      codigo: number;
      nome: string;
      quantidade: string;
      unidade: string;
      valor: string;
    }>(sql`
      select i.produto_id, pr.codigo, pr.nome, sum(i.quantidade)::text as quantidade, max(i.unidade) as unidade,
             sum(i.valor_liquido)::numeric(15, 2)::text as valor
        from itens_venda i
        join vendas v on v.id = i.venda_id
        join lojas l on l.id = v.loja_id
        join produtos pr on pr.id = i.produto_id
       where v.cliente_id = ${pessoaId} and v.excluido_em is null and ${VENDA_CONTA} and ${ITEM_CONTA} and ${lojas}
       group by i.produto_id, pr.codigo, pr.nome
       order by sum(i.valor_liquido) desc, sum(i.quantidade) desc, pr.nome
       limit 1`),
    db.execute<{ total: string }>(sql`
      select coalesce(sum(it.valor_total), 0)::numeric(15, 2)::text as total
        ${DE_TROCAS}
        join itens_troca it on it.troca_id = tr.id
       where ${TROCA_CONTA} and ${CLIENTE_TROCA} = ${pessoaId} and ${lojas}`),
    verReceber
      ? db.execute<{ aberto: string; maior_atraso: number }>(sql`
          select coalesce(sum(p.valor_liquido - p.valor_pago), 0)::numeric(15, 2)::text as aberto,
                 coalesce(max(h.hoje - p.vencimento) filter (where p.vencimento < h.hoje), 0)::int as maior_atraso
            ${DE_PARCELAS_PESSOA}
           where ${PARCELA_ABERTA_DA_PESSOA(pessoaId)} and c.tipo = 'receber' and ${lojas}`)
      : null,
  ]);
  const c = compras.rows[0]!;
  const p = produto.rows[0];
  return {
    totalComprado: decTexto(c.total, 2),
    totalComprado12Meses: decTexto(c.total_12, 2),
    quantidadeCompras: c.quantidade,
    quantidadeCompras12Meses: c.quantidade_12,
    ticketMedio: c.quantidade > 0 ? decTexto(dec(c.total).div(c.quantidade), 2) : '0.00',
    primeiraCompra: c.primeira,
    ultimaCompra: c.ultima,
    produtoMaisComprado: p
      ? {
          produtoId: p.produto_id,
          codigo: p.codigo,
          nome: p.nome,
          quantidade: decTexto(p.quantidade, 3),
          unidade: p.unidade,
          valor: decTexto(p.valor, 2),
        }
      : null,
    totalDevolvido: decTexto(devolvido.rows[0]!.total, 2),
    totalEmAberto: aberto ? decTexto(aberto.rows[0]!.aberto, 2) : null,
    maiorAtrasoDias: aberto ? aberto.rows[0]!.maior_atraso : null,
    lojasParciais: sessao.lojas !== null,
  };
}
