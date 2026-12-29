import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Post, Put, Query } from '@nestjs/common';
import {
  alterarOrcamentoSchema,
  converterOrcamentoSchema,
  criarOrcamentoSchema,
  dec,
  decTexto,
  filtroOrcamentosSchema,
  liberarReservaOrcamentoSchema,
  limiteDeslocamento,
  marcarRespostaOrcamentoSchema,
  ORDENACOES_ORCAMENTOS,
  orcamentoCabeNoLimite,
  previaOrcamentoSchema,
  referenciaLimiteOrcamento,
  type ConversaoOrcamento,
  type CriarOrcamento,
  type DescontoInformado,
  type ItemOrcamento,
  type ItemOrcamentoDetalhe,
  type OpcoesOrcamento,
  type OrcamentoCalculado,
  type OrcamentoDetalhe,
  type OrcamentoResumo,
  type PaginaOrcamentos,
  type PreviaOrcamento,
  type ProdutoPreviaOrcamento,
  type ReferenciaLimiteOrcamento,
  type RespostaOrcamento,
  type SituacaoOrcamento,
  type StatusOrcamento,
} from '@genesis/shared';
import { sql, type SQL } from 'drizzle-orm';
import { uuidv7 } from 'uuidv7';
import { z } from 'zod';
import type { OrigemAcao } from '../auditoria/auditoria.service.js';
import type { SessaoErp } from '../auth/auth.service.js';
import { garantirLoja, lojaPermitida } from '../autorizacao/lojas.js';
import { Permissao } from '../autorizacao/decorators.js';
import { conflitoVersao, contem, metadados, ordemDaQuery } from '../comum/cadastro.js';
import { CorpoGrande } from '../comum/corpo-json.js';
import { ErroApi } from '../comum/erros.js';
import { origemDaRequisicao, Req, Sessao, type RequisicaoGenesis } from '../comum/requisicao.js';
import { SERVICOS } from '../comum/tokens-nest.js';
import { validar } from '../comum/zod.js';
import { itensOrcamento, orcamentos } from '../database/empresa/schema/index.js';
import type { Servicos } from '../servicos.js';
import type { DbEmpresa } from '../tenancy/tenancy.js';
import { iso, lojaVisivel, texto } from '../vendas/consultas.js';
import { LOCALIZACAO_ORCAMENTOS } from '../vendas/orcamento-da-venda.js';
import { regra } from '../vendas/rascunho-erp.js';
import {
  precificarOrcamento,
  totaisOrcamento,
  type ItemGravadoOrcamento,
  type LinhaOrcamento,
} from './calculo.js';
import { converterOrcamentoErp } from './conversao.js';
import { exigirSemReservaVigente, reservaVigenteOrcamento } from './reserva.js';

/** A situação derivada (ERP 15.1; MD 3.11.1) com o "hoje" no fuso da loja (alias `o` e `l`): a do `situacaoOrcamento`. */
const situacaoSql = sql`(case when o.status = 'cancelado' then 'cancelado'
  when o.status = 'convertido' then 'convertido'
  when o.valido_ate < (now() at time zone l.fuso_horario)::date then 'expirado'
  when o.respondido = 'aprovado' then 'aprovado'
  when o.respondido = 'recusado' then 'recusado'
  else 'aberto' end)`;

/** As chaves são as do `ORDENACOES_ORCAMENTOS` do shared (o `satisfies` recusa a que falta ou sobra). */
const colunasOrdenacao: Record<string, SQL> = {
  codigo: sql`o.codigo`,
  nome: sql`lower(fn_unaccent(o.nome))`,
  data: sql`o.data`,
  total_bruto: sql`o.subtotal_bruto`,
  validade: sql`o.valido_ate`,
  total: sql`o.total`,
} satisfies Record<(typeof ORDENACOES_ORCAMENTOS)[number], SQL>;

const COLUNAS_RESUMO = sql`o.id, o.codigo, o.loja_id, l.nome as loja_nome, o.nome, o.pessoa_id, o.data::text as data,
  o.valido_ate::text as valido_ate, o.subtotal_bruto::text as subtotal_bruto, o.total::text as total, o.respondido,
  ${situacaoSql} as situacao, o.status, o.vendedor_id, uv.nome as vendedor_nome, o.origem, o.ativo`;
const DE_ORCAMENTOS = sql`from orcamentos o join lojas l on l.id = o.loja_id left join usuarios uv on uv.id = o.vendedor_id`;

function resumoDaLinha(r: Record<string, unknown>): OrcamentoResumo {
  return {
    id: r.id as string,
    codigo: Number(r.codigo),
    lojaId: r.loja_id as string,
    lojaNome: r.loja_nome as string,
    nome: r.nome as string,
    pessoaId: texto(r.pessoa_id),
    data: r.data as string,
    validoAte: r.valido_ate as string,
    subtotalBruto: r.subtotal_bruto as string,
    total: r.total as string,
    respondido: r.respondido as RespostaOrcamento,
    situacao: r.situacao as SituacaoOrcamento,
    status: r.status as StatusOrcamento,
    vendedorId: texto(r.vendedor_id),
    vendedorNome: texto(r.vendedor_nome),
    origem: r.origem as 'erp' | 'pdv',
    ativo: r.ativo === true,
  };
}

const reais = (v: string) => `R$ ${decTexto(v, 2).replace('.', ',')}`;
const codigoOrc = (codigo: number) => String(codigo);

/** O orçamento preso para a gravação (`for update`), com o que as ações conferem. */
interface OrcamentoTravado {
  id: string;
  codigo: number;
  lojaId: string;
  status: StatusOrcamento;
  respondido: RespostaOrcamento;
  versao: number;
  atualizadoPorId: string | null;
  atualizadoEm: Date;
  descontoTipo: 'valor' | 'percentual' | null;
  descontoValor: string;
  descontoPct: string | null;
  subtotalBruto: string;
  total: string;
  ativo: boolean;
  vendedorId: string | null;
}

async function travarOrcamento(tx: DbEmpresa, sessao: SessaoErp, id: string): Promise<OrcamentoTravado> {
  const { rows } = await tx.execute<Record<string, unknown>>(sql`
    select o.id, o.codigo, o.loja_id, o.status, o.respondido, o.versao, o.atualizado_por_id, o.atualizado_em,
           o.desconto_tipo, o.desconto_valor::text as desconto_valor, o.desconto_pct::text as desconto_pct,
           o.subtotal_bruto::text as subtotal_bruto, o.total::text as total, o.ativo, o.vendedor_id
      from orcamentos o
     where o.id = ${id} and o.excluido_em is null
     for update of o`);
  const o = rows[0];
  if (!o || !lojaPermitida(sessao, o.loja_id as string))
    throw ErroApi.naoEncontrado('Orçamento não encontrado.');
  return {
    id: o.id as string,
    codigo: Number(o.codigo),
    lojaId: o.loja_id as string,
    status: o.status as StatusOrcamento,
    respondido: o.respondido as RespostaOrcamento,
    versao: Number(o.versao),
    atualizadoPorId: texto(o.atualizado_por_id),
    atualizadoEm: new Date(o.atualizado_em as string),
    descontoTipo: (o.desconto_tipo as 'valor' | 'percentual' | null) ?? null,
    descontoValor: o.desconto_valor as string,
    descontoPct: texto(o.desconto_pct),
    subtotalBruto: o.subtotal_bruto as string,
    total: o.total as string,
    ativo: o.ativo === true,
    vendedorId: texto(o.vendedor_id),
  };
}

/** Os itens vivos do orçamento, por `id` (o que a edição casa). */
async function itensGravados(tx: DbEmpresa, orcamentoId: string): Promise<Map<string, ItemGravadoOrcamento>> {
  const { rows } = await tx.execute<Record<string, unknown>>(sql`
    select i.id, i.sequencia, i.produto_id, i.variacao_id, i.quantidade::text as quantidade,
           i.preco_unitario::text as preco_unitario, i.desconto_item::text as desconto_item,
           i.valor_total::text as valor_total, i.descricao, i.observacao
      from itens_orcamento i
     where i.orcamento_id = ${orcamentoId} and i.excluido_em is null
     order by i.sequencia`);
  return new Map(
    rows.map((r) => [
      r.id as string,
      {
        id: r.id as string,
        sequencia: Number(r.sequencia),
        produtoId: r.produto_id as string,
        variacaoId: texto(r.variacao_id),
        quantidade: r.quantidade as string,
        precoUnitario: r.preco_unitario as string,
        descontoItem: r.desconto_item as string,
        valorTotal: r.valor_total as string,
        descricao: r.descricao as string,
        observacao: texto(r.observacao),
      },
    ]),
  );
}

/** Recusa a ação fora do `aberto` (o convertido e o cancelado não mudam pelo cadastro). */
function exigirAberto(o: OrcamentoTravado, acao: string): void {
  if (o.status === 'convertido')
    throw regra(`Orçamento convertido em venda: não se pode ${acao}. Use Duplicar para um novo.`, {
      motivo: 'orcamento_convertido',
    });
  if (o.status === 'cancelado')
    throw regra(`Orçamento cancelado: não se pode ${acao}. Use Duplicar para um novo.`, {
      motivo: 'orcamento_cancelado',
    });
}

/**
 * A pessoa (existe e está ativa) e o vendedor (existe, é vendedor e está ativo, como na lista do `GET /opcoes`) do
 * orçamento. O vendedor que ficou inativo continua aceito só quando já é o gravado no orçamento (`vendedorGravado`, na
 * revisão): revisar o texto não obriga a trocá-lo.
 */
async function conferirPessoaEVendedor(
  tx: DbEmpresa,
  dados: { pessoaId: string | null; vendedorId: string | null },
  vendedorGravado: string | null = null,
): Promise<void> {
  if (dados.pessoaId) {
    const { rows } = await tx.execute<{ ativa: boolean }>(
      sql`select p.ativa from pessoas p where p.id = ${dados.pessoaId} and p.excluido_em is null`,
    );
    if (!rows[0]) throw regra('Cliente não encontrado.');
    if (rows[0].ativa !== true) throw regra('Cliente inativo: ative o cadastro antes do orçamento.');
  }
  if (dados.vendedorId) {
    const { rows } = await tx.execute<{ ativo: boolean }>(sql`
      select u.ativo from usuarios u where u.id = ${dados.vendedorId} and u.excluido_em is null and u.vendedor`);
    if (!rows[0]) throw regra('Vendedor não encontrado (o usuário não existe ou não é vendedor).');
    if (rows[0].ativo !== true && dados.vendedorId !== vendedorGravado)
      throw regra('Vendedor inativo: escolha outro vendedor.');
  }
}

/**
 * O limite de desconto do usuário (`limite_desconto_pct`; acima dele, `vendas.desconto_acima_limite`) e o "Alterar
 * preço" (`vendas.alterar_preco`), pela regra única do shared ({@link orcamentoCabeNoLimite}): cada medida (cada item e
 * o total, com a redução do preço alterado à mão, como na venda) cabe no limite do usuário ou não passa do % efetivo
 * nem do R$ do orçamento de `referencia` (o gravado, na revisão; o de origem, no Duplicar; nula na criação, que confere
 * sempre). Revisar o texto de um orçamento que o gerente fez com mais desconto não pede a liberação de novo; reduzir a
 * quantidade, tirar um item ou baixar o preço mantendo o desconto em R$ aumenta o % efetivo e pede; acrescentar um item
 * ou aumentar a quantidade mantendo o % aumenta o R$ e pede (README › decisão 294).
 */
function conferirLimites(
  sessao: SessaoErp,
  linhas: readonly LinhaOrcamento[],
  calc: OrcamentoCalculado,
  referencia: ReferenciaLimiteOrcamento | null,
): void {
  if (linhas.some((l) => l.precoAlterado) && !sessao.permissoes.has('vendas.alterar_preco'))
    throw ErroApi.semPermissao('Alterar o preço de um item exige a permissão Vendas: Alterar preço.');
  if (
    !sessao.permissoes.has('vendas.desconto_acima_limite') &&
    !orcamentoCabeNoLimite(calc, sessao.limiteDescontoPct, referencia)
  )
    throw ErroApi.semPermissao(
      `O desconto passa do seu limite (${dec(sessao.limiteDescontoPct).toString().replace('.', ',')}%): precisa da permissão Vendas: Desconto acima do limite.`,
    );
}

/** As linhas da conta nova como o {@link referenciaLimiteOrcamento} as casa (o item gravado que cada uma continua). */
const linhasDaReferencia = (linhas: readonly LinhaOrcamento[]) =>
  linhas.map((l) => ({ id: l.id, produtoId: l.produto.id, variacaoId: l.variacaoId }));

/** O resumo que a auditoria guarda (antes e depois): os totais e os itens em uma linha cada. */
const resumoAuditoria = (
  dados: Pick<CriarOrcamento, 'nome' | 'pessoaId' | 'data' | 'diasValidade' | 'vendedorId' | 'ativo'>,
  linhas: readonly LinhaOrcamento[],
  calc: OrcamentoCalculado,
) => ({
  nome: dados.nome,
  pessoa_id: dados.pessoaId,
  data: dados.data,
  dias_validade: dados.diasValidade,
  vendedor_id: dados.vendedorId,
  ativo: dados.ativo,
  subtotal_bruto: calc.subtotalBruto,
  desconto_tipo: calc.descontoTipo,
  desconto_valor: calc.descontoValor,
  total: calc.total,
  itens: linhas.map((l, k) => ({
    produto_id: l.produto.id,
    variacao_id: l.variacaoId,
    quantidade: l.quantidade,
    preco_unitario: l.precoUnitario,
    origem_preco: l.origemPreco,
    desconto_item: calc.itens[k]!.descontoItem,
    valor_total: calc.itens[k]!.valorTotal,
  })),
});

/**
 * Grava os itens (MD 3.11.1; ERP 15.1; README da API › decisão 290): casam pelo `id`; o removido recebe `excluido_em`
 * (desce como tombstone); o novo recebe a sequência acima da maior já usada, contando os excluídos
 * (`uq_itens_orcamento_sequencia` não é parcial). Se a ordem dos itens que ficam mudou (ou um novo entrou antes de um
 * que fica), todos os vivos recebem sequências novas acima da maior, na ordem da tela. A tela numera na exibição.
 */
async function gravarItens(
  tx: DbEmpresa,
  orcamentoId: string,
  linhas: readonly LinhaOrcamento[],
  calc: OrcamentoCalculado,
  gravados: ReadonlyMap<string, ItemGravadoOrcamento>,
): Promise<void> {
  const { rows } = await tx.execute<{ maior: number | null }>(
    sql`select max(sequencia) as maior from itens_orcamento where orcamento_id = ${orcamentoId}`,
  );
  let proxima = Number(rows[0]?.maior ?? 0);
  const ficam = new Set(linhas.flatMap((l) => (l.id ? [l.id] : [])));
  const removidos = [...gravados.keys()].filter((id) => !ficam.has(id));
  if (removidos.length > 0)
    await tx.execute(sql`
      update itens_orcamento set excluido_em = now()
       where id = any(${`{${removidos.join(',')}}`}::uuid[]) and excluido_em is null`);
  // A ordem que fica é a da tela? (os que ficam na mesma ordem relativa e nenhum novo antes deles)
  const naTela = linhas.flatMap((l) => (l.id ? [gravados.get(l.id)!.sequencia] : []));
  const ultimaQueFica = linhas.reduce((u, l, k) => (l.id ? k : u), -1);
  const reordenou =
    naTela.some((s, k) => k > 0 && s < naTela[k - 1]!) ||
    linhas.some((l, k) => l.id === null && k < ultimaQueFica);
  for (const [k, l] of linhas.entries()) {
    const c = calc.itens[k]!;
    const valores = {
      produtoId: l.produto.id,
      variacaoId: l.variacaoId,
      descricao: l.descricao,
      unidade: l.unidade,
      quantidade: l.quantidade,
      precoUnitario: l.precoUnitario,
      descontoItem: c.descontoItem,
      valorTotal: c.valorTotal,
      observacao: l.observacao,
    };
    if (l.id) {
      const sequencia = reordenou ? ++proxima : gravados.get(l.id)!.sequencia;
      await tx
        .update(itensOrcamento)
        .set({ ...valores, sequencia })
        .where(sql`id = ${l.id}`);
    } else {
      await tx.insert(itensOrcamento).values({ id: uuidv7(), orcamentoId, sequencia: ++proxima, ...valores });
    }
  }
}

const descontoGravado = (calc: OrcamentoCalculado) => ({
  descontoTipo: calc.descontoTipo,
  descontoValor: calc.descontoValor,
  descontoPct: calc.descontoPct,
  subtotalBruto: calc.subtotalBruto,
  total: calc.total,
});

/**
 * Vendas › Orçamentos (ERP 15.1; MD 3.11.1; Fase 3, F3-B61; D116, D252, D255, D256; README da API › decisão 290): o
 * cadastro com `orcamentos.*`, a prévia dos preços pelo cadastro (a regra do caixa), Marcar resposta, Duplicar,
 * Cancelar, Excluir (lógico; o convertido não) e Liberar reserva (`vendas.cancelar`). Toda gravação trava a versão
 * (`orcamentos` e `itens_orcamento` descem para os caixas da loja, fluxo `operacao`) e, com a reserva vigente de um caixa,
 * editar, cancelar e excluir são recusados (`exigirSemReservaVigente`, 409 com o caixa e a hora). A loja só se escolhe na
 * criação (`tg_orcamentos_filtro_imutavel`); a de fora das permitidas é 403 na criação e 404 no resto.
 */
@Controller('orcamentos')
export class OrcamentosController {
  constructor(@Inject(SERVICOS) private readonly s: Servicos) {}

  private origem(req: RequisicaoGenesis): OrigemAcao {
    return origemDaRequisicao(req);
  }

  @Permissao('orcamentos.ver')
  @Get()
  async listar(@Query() query: unknown, @Sessao() sessao: SessaoErp): Promise<PaginaOrcamentos> {
    const q = validar(filtroOrcamentosSchema, query);
    const ordem = ordemDaQuery(q, colunasOrdenacao, 'codigo:desc', sql`o.id`);
    const { limite, deslocamento } = limiteDeslocamento(q);
    const c: SQL[] = [sql`o.excluido_em is null`];
    if (q.lojaId) {
      if (!lojaPermitida(sessao, q.lojaId))
        throw ErroApi.semPermissao('A loja está fora das suas lojas permitidas.');
      c.push(sql`o.loja_id = ${q.lojaId}`);
    }
    const visivel = lojaVisivel(sessao, sql`o.loja_id`);
    if (visivel) c.push(visivel);
    const termo = contem(q.nome);
    if (termo) c.push(sql`lower(fn_unaccent(o.nome)) like lower(fn_unaccent(${termo}))`);
    if (q.codigo) c.push(sql`o.codigo = ${q.codigo}`);
    if (q.dataInicial) c.push(sql`o.data >= ${q.dataInicial}::date`);
    if (q.dataFinal) c.push(sql`o.data <= ${q.dataFinal}::date`);
    if (q.situacoes.length > 0)
      c.push(
        sql`${situacaoSql} in (${sql.join(
          q.situacoes.map((s) => sql`${s}`),
          sql`, `,
        )})`,
      );
    if (q.vendedorId) c.push(sql`o.vendedor_id = ${q.vendedorId}`);
    const onde = sql.join(c, sql` and `);
    return this.s.tenancy.cx().consulta(async (db) => {
      const [{ rows }, { rows: totais }] = await Promise.all([
        db.execute<Record<string, unknown>>(sql`
          select ${COLUNAS_RESUMO} ${DE_ORCAMENTOS} where ${onde}
           order by ${sql.join(ordem, sql`, `)} limit ${limite} offset ${deslocamento}`),
        db.execute<{ quantidade: number }>(
          sql`select count(*)::int as quantidade ${DE_ORCAMENTOS} where ${onde}`,
        ),
      ]);
      return {
        itens: rows.map(resumoDaLinha),
        total: totais[0]?.quantidade ?? 0,
        pagina: q.pagina,
        tamanho: q.tamanho,
      };
    });
  }

  /** Os vendedores (o perfil Vendedor não tem `usuarios.ver`), o limite de desconto e o "hoje" da loja. */
  @Permissao('orcamentos.ver')
  @Get('opcoes')
  async opcoes(@Query() query: unknown, @Sessao() sessao: SessaoErp): Promise<OpcoesOrcamento> {
    const { lojaId } = validar(z.object({ lojaId: z.uuid().optional() }), query);
    if (lojaId) garantirLoja(sessao, lojaId);
    return this.s.tenancy.cx().consulta(async (db) => {
      const [{ rows: vendedores }, { rows: loja }] = await Promise.all([
        db.execute<Record<string, unknown>>(sql`
          select u.id, u.codigo, u.nome from usuarios u
           where u.vendedor and u.ativo and u.excluido_em is null order by u.nome, u.id`),
        lojaId
          ? db.execute<{ hoje: string }>(sql`
              select (now() at time zone fuso_horario)::date::text as hoje from lojas
               where id = ${lojaId} and excluido_em is null`)
          : Promise.resolve({ rows: [] as { hoje: string }[] }),
      ]);
      return {
        vendedores: vendedores.map((u) => ({
          id: u.id as string,
          codigo: Number(u.codigo),
          nome: u.nome as string,
        })),
        limiteDescontoPct: sessao.limiteDescontoPct,
        hoje: loja[0]?.hoje ?? null,
      };
    });
  }

  /**
   * As linhas pelo cadastro (a regra de preço do caixa), sem gravar: a tela calcula os totais ao vivo pelo
   * `calcularOrcamento` do shared sobre elas. A recusa da precificação volta em `erro` (com o item), não como 4xx.
   */
  @Permissao('orcamentos.ver')
  @Post('previa')
  @HttpCode(200)
  @CorpoGrande()
  async previa(@Body() corpo: unknown, @Sessao() sessao: SessaoErp): Promise<PreviaOrcamento> {
    const dados = validar(previaOrcamentoSchema, corpo ?? {});
    garantirLoja(sessao, dados.lojaId);
    return this.s.tenancy.cx().consulta(async (db) => {
      let gravados = new Map<string, ItemGravadoOrcamento>();
      if (dados.orcamentoId) {
        const { rows } = await db.execute<{ loja_id: string }>(sql`
          select loja_id from orcamentos where id = ${dados.orcamentoId} and excluido_em is null`);
        if (rows[0]?.loja_id !== dados.lojaId) throw ErroApi.naoEncontrado('Orçamento não encontrado.');
        gravados = await itensGravados(db, dados.orcamentoId);
      }
      const produtos = await this.produtosDaPrevia(
        db,
        dados.itens.map((i) => i.produtoId),
      );
      try {
        const linhas = await precificarOrcamento(db, dados.lojaId, dados.itens, gravados);
        return {
          itens: linhas.map((l) => ({
            descricao: l.descricao,
            unidade: l.unidade,
            quantidade: l.quantidade,
            precoTabela: l.precoTabela,
            precoUnitario: l.precoUnitario,
            origemPreco: l.origemPreco,
            valorBruto: l.valorBruto,
            combo: l.combo,
          })),
          erro: null,
          produtos,
        };
      } catch (e) {
        if (!(e instanceof ErroApi) || e.codigo !== 'REGRA_NEGOCIO') throw e;
        const item = e.extras.detalhes?.item;
        return {
          itens: null,
          erro: { mensagem: e.message, item: typeof item === 'number' ? item : null },
          produtos,
        };
      }
    });
  }

  private async produtosDaPrevia(db: DbEmpresa, ids: readonly string[]): Promise<ProdutoPreviaOrcamento[]> {
    if (ids.length === 0) return [];
    const lista = sql`${`{${[...new Set(ids)].join(',')}}`}::uuid[]`;
    const [{ rows }, { rows: variacoes }] = await Promise.all([
      db.execute<Record<string, unknown>>(sql`
        select p.id, p.codigo, p.nome, p.tipo, coalesce(u.sigla, 'UN') as unidade, p.permite_fracao,
               p.solicita_preco_pdv or p.generico as pede_preco
          from produtos p left join unidades_medida u on u.id = p.unidade_id
         where p.id = any(${lista}) and p.excluido_em is null`),
      db.execute<Record<string, unknown>>(sql`
        select v.id, v.produto_id, v.nome from produtos_variacoes v
         where v.produto_id = any(${lista}) and v.ativo and v.excluido_em is null order by v.nome, v.id`),
    ]);
    return rows.map((p) => ({
      id: p.id as string,
      codigo: Number(p.codigo),
      nome: p.nome as string,
      tipo: p.tipo as string,
      unidade: String(p.unidade),
      fracionavel: p.permite_fracao === true && p.tipo !== 'kit',
      pedePreco: p.pede_preco === true,
      variacoes: variacoes
        .filter((v) => v.produto_id === p.id)
        .map((v) => ({ id: v.id as string, nome: v.nome as string })),
    }));
  }

  @Permissao('orcamentos.ver')
  @Get(':id')
  async detalhar(@Param('id') id: string, @Sessao() sessao: SessaoErp): Promise<OrcamentoDetalhe> {
    const orcamentoId = validar(z.uuid(), id);
    return this.s.tenancy.cx().consulta((db) => this.lerDetalhe(db, sessao, orcamentoId));
  }

  private async lerDetalhe(db: DbEmpresa, sessao: SessaoErp, orcamentoId: string): Promise<OrcamentoDetalhe> {
    const visivel = lojaVisivel(sessao, sql`o.loja_id`);
    const { rows } = await db.execute<Record<string, unknown>>(sql`
      select ${COLUNAS_RESUMO}, o.email, o.telefone, o.dias_validade, o.desconto_tipo,
             o.desconto_valor::text as desconto_valor, o.desconto_pct::text as desconto_pct, o.condicoes_pagamento,
             o.observacoes, o.respondido_em, o.resposta_observacao, o.venda_id, v.numero_exibicao as venda_numero,
             o.convertido_em, co.numero as origem_numero_caixa, p.cpf_cnpj as pessoa_documento, l.fuso_horario,
             o.versao, o.criado_em, o.atualizado_em, ua.nome as autor_nome
        ${DE_ORCAMENTOS}
        left join pessoas p on p.id = o.pessoa_id
        left join vendas v on v.id = o.venda_id
        left join terminais tor on tor.id = o.origem_terminal_id
        left join caixas co on co.id = tor.caixa_id
        left join usuarios ua on ua.id = o.atualizado_por_id
       where o.id = ${orcamentoId} and o.excluido_em is null ${visivel ? sql`and ${visivel}` : sql``}`);
    const o = rows[0];
    if (!o) throw ErroApi.naoEncontrado('Orçamento não encontrado.');
    const [{ rows: itens }, reserva] = await Promise.all([
      db.execute<Record<string, unknown>>(sql`
        select i.id, i.sequencia, i.produto_id, pr.codigo as produto_codigo, pr.tipo as produto_tipo, i.variacao_id,
               i.descricao, i.unidade, i.quantidade::text as quantidade, i.preco_unitario::text as preco_unitario,
               i.desconto_item::text as desconto_item, i.valor_total::text as valor_total, i.observacao
          from itens_orcamento i left join produtos pr on pr.id = i.produto_id
         where i.orcamento_id = ${orcamentoId} and i.excluido_em is null
         order by i.sequencia`),
      reservaVigenteOrcamento(db, orcamentoId),
    ]);
    return {
      ...resumoDaLinha(o),
      ...metadados(
        {
          id: o.id as string,
          versao: Number(o.versao),
          criadoEm: new Date(o.criado_em as string),
          atualizadoEm: new Date(o.atualizado_em as string),
        },
        texto(o.autor_nome),
      ),
      pessoaDocumento: texto(o.pessoa_documento),
      email: texto(o.email),
      telefone: texto(o.telefone),
      diasValidade: Number(o.dias_validade),
      descontoTipo: (o.desconto_tipo as 'valor' | 'percentual' | null) ?? null,
      descontoValor: o.desconto_valor as string,
      descontoPct: texto(o.desconto_pct),
      condicoesPagamento: texto(o.condicoes_pagamento),
      observacoes: texto(o.observacoes),
      respondidoEm: iso(o.respondido_em),
      respostaObservacao: texto(o.resposta_observacao),
      origemNumeroCaixa: o.origem_numero_caixa === null ? null : Number(o.origem_numero_caixa),
      vendaId: texto(o.venda_id),
      vendaNumeroExibicao: texto(o.venda_numero),
      convertidoEm: iso(o.convertido_em),
      reserva: reserva
        ? { numeroCaixa: reserva.numeroCaixa, reservadoAte: reserva.reservadoAte.toISOString() }
        : null,
      fuso: o.fuso_horario as string,
      itens: itens.map((i): ItemOrcamentoDetalhe => ({
        id: i.id as string,
        sequencia: Number(i.sequencia),
        produtoId: i.produto_id as string,
        produtoCodigo: i.produto_codigo === null ? null : Number(i.produto_codigo),
        produtoTipo: texto(i.produto_tipo),
        variacaoId: texto(i.variacao_id),
        descricao: i.descricao as string,
        unidade: i.unidade as string,
        quantidade: i.quantidade as string,
        precoUnitario: i.preco_unitario as string,
        descontoItem: i.desconto_item as string,
        valorTotal: i.valor_total as string,
        observacao: texto(i.observacao),
      })),
    };
  }

  /** Cria o orçamento (`origem = 'erp'`) na loja escolhida, com os itens precificados pelo cadastro. */
  @Permissao('orcamentos.ver', 'orcamentos.criar')
  @Post()
  @CorpoGrande()
  async criar(
    @Body() corpo: unknown,
    @Sessao() sessao: SessaoErp,
    @Req() req: RequisicaoGenesis,
  ): Promise<OrcamentoDetalhe> {
    const dados = validar(criarOrcamentoSchema, corpo ?? {});
    garantirLoja(sessao, dados.lojaId);
    const origem = this.origem(req);
    const id = await this.s.tenancy.cx().transacao(
      async (tx) => {
        const { rows: loja } = await tx.execute(
          sql`select 1 from lojas where id = ${dados.lojaId} and excluido_em is null`,
        );
        if (!loja[0]) throw ErroApi.naoEncontrado('Loja não encontrada.');
        await conferirPessoaEVendedor(tx, dados);
        const linhas = await precificarOrcamento(tx, dados.lojaId, dados.itens);
        const calc = totaisOrcamento(linhas, dados.descontoTotal);
        conferirLimites(sessao, linhas, calc, null);
        const orcamentoId = uuidv7();
        const [novo] = await tx
          .insert(orcamentos)
          .values({
            id: orcamentoId,
            lojaId: dados.lojaId,
            pessoaId: dados.pessoaId,
            nome: dados.nome,
            email: dados.email,
            telefone: dados.telefone,
            data: dados.data,
            diasValidade: dados.diasValidade,
            ativo: dados.ativo,
            vendedorId: dados.vendedorId,
            condicoesPagamento: dados.condicoesPagamento,
            observacoes: dados.observacoes,
            origem: 'erp',
            ...descontoGravado(calc),
            criadoPorId: sessao.usuarioId,
            atualizadoPorId: sessao.usuarioId,
          })
          .returning({ codigo: orcamentos.codigo });
        await gravarItens(tx, orcamentoId, linhas, calc, new Map());
        await this.s.auditoria.registrar(tx, origem, {
          acao: 'criar',
          entidade: 'orcamentos',
          registroId: orcamentoId,
          lojaId: dados.lojaId,
          localizacao: LOCALIZACAO_ORCAMENTOS,
          descricao: `Orçamento ${codigoOrc(novo!.codigo)} criado (${dados.nome}, ${reais(calc.total)})`,
          depois: resumoAuditoria(dados, linhas, calc),
        });
        return orcamentoId;
      },
      { travaVersao: true },
    );
    return this.s.tenancy.cx().consulta((db) => this.lerDetalhe(db, sessao, id));
  }

  /**
   * Revisa o orçamento aberto (a `versao` lida pela tela): o cabeçalho, os itens (casados pelo `id`, {@link gravarItens})
   * e os totais. A revisão volta a resposta a "sem resposta" (ERP 15.1: revisar o recusado volta `respondido` a `nao`).
   */
  @Permissao('orcamentos.ver', 'orcamentos.editar')
  @Put(':id')
  @CorpoGrande()
  async alterar(
    @Param('id') id: string,
    @Body() corpo: unknown,
    @Sessao() sessao: SessaoErp,
    @Req() req: RequisicaoGenesis,
  ): Promise<OrcamentoDetalhe> {
    const orcamentoId = validar(z.uuid(), id);
    const dados = validar(alterarOrcamentoSchema, corpo ?? {});
    const origem = this.origem(req);
    await this.s.tenancy.cx().transacao(
      async (tx) => {
        const o = await travarOrcamento(tx, sessao, orcamentoId);
        exigirAberto(o, 'editar');
        await exigirSemReservaVigente(tx, orcamentoId);
        if (o.versao !== dados.versao) await conflitoVersao(tx, o);
        await conferirPessoaEVendedor(tx, dados, o.vendedorId);
        const gravados = await itensGravados(tx, orcamentoId);
        const linhas = await precificarOrcamento(tx, o.lojaId, dados.itens, gravados);
        const calc = totaisOrcamento(linhas, dados.descontoTotal);
        conferirLimites(
          sessao,
          linhas,
          calc,
          referenciaLimiteOrcamento(
            { subtotalBruto: o.subtotalBruto, descontoValor: o.descontoValor, itens: [...gravados.values()] },
            linhasDaReferencia(linhas),
          ),
        );
        await tx
          .update(orcamentos)
          .set({
            pessoaId: dados.pessoaId,
            nome: dados.nome,
            email: dados.email,
            telefone: dados.telefone,
            data: dados.data,
            diasValidade: dados.diasValidade,
            ativo: dados.ativo,
            vendedorId: dados.vendedorId,
            condicoesPagamento: dados.condicoesPagamento,
            observacoes: dados.observacoes,
            ...descontoGravado(calc),
            respondido: 'nao',
            respondidoEm: null,
            respostaObservacao: null,
            atualizadoPorId: sessao.usuarioId,
          })
          .where(sql`id = ${orcamentoId}`);
        await gravarItens(tx, orcamentoId, linhas, calc, gravados);
        await this.s.auditoria.registrar(tx, origem, {
          acao: 'editar',
          entidade: 'orcamentos',
          registroId: orcamentoId,
          lojaId: o.lojaId,
          localizacao: LOCALIZACAO_ORCAMENTOS,
          descricao:
            `Orçamento ${codigoOrc(o.codigo)} revisado (${reais(o.total)} → ${reais(calc.total)})` +
            (o.respondido === 'nao' ? '' : '; a resposta do cliente voltou a "sem resposta"'),
          antes: {
            respondido: o.respondido,
            subtotal_bruto: o.subtotalBruto,
            desconto_tipo: o.descontoTipo,
            desconto_valor: o.descontoValor,
            total: o.total,
            itens: [...gravados.values()].map((i) => ({
              id: i.id,
              produto_id: i.produtoId,
              variacao_id: i.variacaoId,
              quantidade: i.quantidade,
              preco_unitario: i.precoUnitario,
              desconto_item: i.descontoItem,
              valor_total: i.valorTotal,
            })),
          },
          depois: { respondido: 'nao', ...resumoAuditoria(dados, linhas, calc) },
        });
      },
      { travaVersao: true },
    );
    return this.s.tenancy.cx().consulta((db) => this.lerDetalhe(db, sessao, orcamentoId));
  }

  /** Exclusão lógica (D252): o cabeçalho e os itens vivos recebem `excluido_em` e descem como tombstone. */
  @Permissao('orcamentos.excluir')
  @Delete(':id')
  @HttpCode(204)
  async excluir(
    @Param('id') id: string,
    @Sessao() sessao: SessaoErp,
    @Req() req: RequisicaoGenesis,
  ): Promise<void> {
    const orcamentoId = validar(z.uuid(), id);
    const origem = this.origem(req);
    await this.s.tenancy.cx().transacao(
      async (tx) => {
        const o = await travarOrcamento(tx, sessao, orcamentoId);
        if (o.status === 'convertido')
          throw regra('Orçamento convertido em venda não se exclui (D252).', {
            motivo: 'orcamento_convertido',
          });
        await exigirSemReservaVigente(tx, orcamentoId);
        await tx.execute(sql`
          update itens_orcamento set excluido_em = now() where orcamento_id = ${orcamentoId} and excluido_em is null`);
        await tx
          .update(orcamentos)
          .set({ excluidoEm: new Date(), atualizadoPorId: sessao.usuarioId })
          .where(sql`id = ${orcamentoId}`);
        await this.s.auditoria.registrar(tx, origem, {
          acao: 'excluir',
          entidade: 'orcamentos',
          registroId: orcamentoId,
          lojaId: o.lojaId,
          localizacao: LOCALIZACAO_ORCAMENTOS,
          descricao: `Orçamento ${codigoOrc(o.codigo)} excluído`,
          antes: { status: o.status, total: o.total },
        });
      },
      { travaVersao: true },
    );
  }

  /**
   * "Marcar resposta" (D116: à mão, sem o link público): `aprovado`, `recusado` ou `nao` (desfaz), com o comentário
   * opcional. Não muda o status nem o que o caixa importa, por isso a reserva de um caixa não a impede.
   */
  @Permissao('orcamentos.ver', 'orcamentos.editar')
  @Post(':id/resposta')
  @HttpCode(200)
  async marcarResposta(
    @Param('id') id: string,
    @Body() corpo: unknown,
    @Sessao() sessao: SessaoErp,
    @Req() req: RequisicaoGenesis,
  ): Promise<OrcamentoDetalhe> {
    const orcamentoId = validar(z.uuid(), id);
    const dados = validar(marcarRespostaOrcamentoSchema, corpo ?? {});
    const origem = this.origem(req);
    await this.s.tenancy.cx().transacao(
      async (tx) => {
        const o = await travarOrcamento(tx, sessao, orcamentoId);
        exigirAberto(o, 'marcar a resposta');
        if (o.versao !== dados.versao) await conflitoVersao(tx, o);
        const sem = dados.respondido === 'nao';
        await tx
          .update(orcamentos)
          .set({
            respondido: dados.respondido,
            respondidoEm: sem ? null : new Date(),
            respostaObservacao: sem ? null : dados.observacao,
            atualizadoPorId: sessao.usuarioId,
          })
          .where(sql`id = ${orcamentoId}`);
        await this.s.auditoria.registrar(tx, origem, {
          acao: 'editar',
          entidade: 'orcamentos',
          registroId: orcamentoId,
          lojaId: o.lojaId,
          localizacao: `${LOCALIZACAO_ORCAMENTOS} › Marcar resposta`,
          descricao: `Resposta do orçamento ${codigoOrc(o.codigo)}: ${
            { nao: 'sem resposta', aprovado: 'aprovado', recusado: 'recusado' }[dados.respondido]
          }`,
          antes: { respondido: o.respondido },
          depois: { respondido: dados.respondido, resposta_observacao: sem ? null : dados.observacao },
        });
      },
      { travaVersao: true },
    );
    return this.s.tenancy.cx().consulta((db) => this.lerDetalhe(db, sessao, orcamentoId));
  }

  /** Cancela o orçamento aberto (o expirado também): sai da lista dos caixas, que só importam o aberto. */
  @Permissao('orcamentos.ver', 'orcamentos.editar')
  @Post(':id/cancelar')
  @HttpCode(200)
  async cancelar(
    @Param('id') id: string,
    @Sessao() sessao: SessaoErp,
    @Req() req: RequisicaoGenesis,
  ): Promise<OrcamentoDetalhe> {
    const orcamentoId = validar(z.uuid(), id);
    const origem = this.origem(req);
    await this.s.tenancy.cx().transacao(
      async (tx) => {
        const o = await travarOrcamento(tx, sessao, orcamentoId);
        exigirAberto(o, 'cancelar');
        await exigirSemReservaVigente(tx, orcamentoId);
        await tx
          .update(orcamentos)
          .set({ status: 'cancelado', atualizadoPorId: sessao.usuarioId })
          .where(sql`id = ${orcamentoId}`);
        await this.s.auditoria.registrar(tx, origem, {
          acao: 'cancelar',
          entidade: 'orcamentos',
          registroId: orcamentoId,
          lojaId: o.lojaId,
          localizacao: LOCALIZACAO_ORCAMENTOS,
          descricao: `Orçamento ${codigoOrc(o.codigo)} cancelado`,
          antes: { status: o.status },
          depois: { status: 'cancelado' },
        });
      },
      { travaVersao: true },
    );
    return this.s.tenancy.cx().consulta((db) => this.lerDetalhe(db, sessao, orcamentoId));
  }

  /**
   * Um orçamento novo a partir deste (qualquer status: o convertido cuja venda foi cancelada se refaz assim, D257), na
   * mesma loja, com a data de hoje da loja, os mesmos dias de validade, cliente, vendedor, textos e itens, a preço
   * atual do cadastro (o preço digitado só fica no genérico e no "Solicita preço") e os descontos em R$ (o do total
   * no tipo gravado). Sem resposta, `origem = 'erp'`.
   */
  @Permissao('orcamentos.ver', 'orcamentos.criar')
  @Post(':id/duplicar')
  @HttpCode(201)
  async duplicar(
    @Param('id') id: string,
    @Sessao() sessao: SessaoErp,
    @Req() req: RequisicaoGenesis,
  ): Promise<OrcamentoDetalhe> {
    const orcamentoId = validar(z.uuid(), id);
    const origem = this.origem(req);
    const novoId = await this.s.tenancy.cx().transacao(
      async (tx) => {
        const { rows } = await tx.execute<Record<string, unknown>>(sql`
          select o.codigo, o.loja_id, o.pessoa_id, o.nome, o.email, o.telefone, o.dias_validade, o.ativo,
                 o.vendedor_id, o.desconto_tipo, o.desconto_valor::text as desconto_valor,
                 o.desconto_pct::text as desconto_pct, o.subtotal_bruto::text as subtotal_bruto,
                 o.condicoes_pagamento, o.observacoes, (now() at time zone l.fuso_horario)::date::text as hoje
            from orcamentos o join lojas l on l.id = o.loja_id
           where o.id = ${orcamentoId} and o.excluido_em is null`);
        const o = rows[0];
        if (!o || !lojaPermitida(sessao, o.loja_id as string))
          throw ErroApi.naoEncontrado('Orçamento não encontrado.');
        const gravados = [...(await itensGravados(tx, orcamentoId)).values()];
        if (gravados.length === 0) throw regra('O orçamento não tem itens para duplicar.');
        const { rows: pede } = await tx.execute<{ id: string }>(sql`
          select p.id from produtos p
           where p.id = any(${`{${[...new Set(gravados.map((i) => i.produtoId))].join(',')}}`}::uuid[])
             and (p.solicita_preco_pdv or p.generico)`);
        const pedePreco = new Set(pede.map((p) => p.id));
        const itens: ItemOrcamento[] = gravados.map((i) => ({
          id: null,
          produtoId: i.produtoId,
          variacaoId: i.variacaoId,
          quantidade: i.quantidade,
          precoManual: pedePreco.has(i.produtoId) ? decTexto(i.precoUnitario, 2) : null,
          descontoItem: dec(i.descontoItem).gt(0) ? { valor: i.descontoItem } : null,
          observacao: i.observacao,
        }));
        const descontoTotal: DescontoInformado | null =
          o.desconto_tipo === 'percentual' && o.desconto_pct !== null
            ? { percentual: o.desconto_pct as string }
            : o.desconto_tipo === 'valor' && dec(o.desconto_valor as string).gt(0)
              ? { valor: o.desconto_valor as string }
              : null;
        const dados = {
          lojaId: o.loja_id as string,
          pessoaId: texto(o.pessoa_id),
          nome: o.nome as string,
          email: texto(o.email),
          telefone: texto(o.telefone),
          data: o.hoje as string,
          diasValidade: Number(o.dias_validade),
          ativo: true,
          vendedorId: texto(o.vendedor_id),
          condicoesPagamento: texto(o.condicoes_pagamento),
          observacoes: texto(o.observacoes),
        };
        // A pessoa e o vendedor de antes podem ter saído do cadastro ou ficado inativos: ficam de fora, e o nome
        // digitado continua.
        const { rows: vivos } = await tx.execute<{ pessoa: boolean; vendedor: boolean }>(sql`
          select exists (select 1 from pessoas p where p.id = ${dados.pessoaId} and p.excluido_em is null and p.ativa)
                   as pessoa,
                 exists (select 1 from usuarios u where u.id = ${dados.vendedorId} and u.excluido_em is null
                          and u.vendedor and u.ativo) as vendedor`);
        if (!vivos[0]?.pessoa) dados.pessoaId = null;
        if (!vivos[0]?.vendedor) dados.vendedorId = null;
        const linhas = await precificarOrcamento(tx, dados.lojaId, itens);
        const calc = totaisOrcamento(linhas, descontoTotal);
        // O limite contra o % efetivo e o R$ do orçamento de origem (ERP 15.1: "o mesmo desconto; vale para qualquer
        // situação"; D257; README › decisão 294): a cópia linha a linha (pela posição) não pede a liberação de novo; o
        // preço do cadastro que caiu desde então, com o mesmo desconto em R$, sobe o % e pede; o que subiu, com o
        // desconto em %, sobe o R$ e pede.
        conferirLimites(
          sessao,
          linhas,
          calc,
          referenciaLimiteOrcamento(
            {
              subtotalBruto: o.subtotal_bruto as string,
              descontoValor: o.desconto_valor as string,
              itens: gravados,
            },
            gravados.map((g) => ({ id: g.id, produtoId: g.produtoId, variacaoId: g.variacaoId })),
          ),
        );
        const id = uuidv7();
        const [novo] = await tx
          .insert(orcamentos)
          .values({
            id,
            ...dados,
            origem: 'erp',
            ...descontoGravado(calc),
            criadoPorId: sessao.usuarioId,
            atualizadoPorId: sessao.usuarioId,
          })
          .returning({ codigo: orcamentos.codigo });
        await gravarItens(tx, id, linhas, calc, new Map());
        await this.s.auditoria.registrar(tx, origem, {
          acao: 'criar',
          entidade: 'orcamentos',
          registroId: id,
          lojaId: dados.lojaId,
          localizacao: `${LOCALIZACAO_ORCAMENTOS} › Duplicar`,
          descricao: `Orçamento ${codigoOrc(novo!.codigo)} criado como cópia do ${codigoOrc(Number(o.codigo))}`,
          depois: { duplicado_de: orcamentoId, ...resumoAuditoria(dados, linhas, calc) },
        });
        return id;
      },
      { travaVersao: true },
    );
    return this.s.tenancy.cx().consulta((db) => this.lerDetalhe(db, sessao, novoId));
  }

  /**
   * "Converter em venda" (ERP 15.1; F3-B62; D257, D258; README da API › decisão 291): cria o rascunho da venda do ERP
   * do orçamento e o deixa Convertido na mesma transação ({@link converterOrcamentoErp}). Exige `orcamentos.converter`,
   * `vendas.criar` e `vendas.ver`, como o `POST /vendas` (o rascunho é do usuário, D244, e a tela o abre logo depois:
   * sem `vendas.ver` ele ficaria criado e fora do alcance de quem converteu). Recusa o convertido e o cancelado (422), o inativo (422
   * `orcamento_inativo`), a reserva vigente de um caixa (409 `orcamento_reservado`, F3-B60) e a versão que mudou (409);
   * o expirado pede `confirmarExpirado`. A trava do orçamento põe duas conversões em fila: a segunda vê o Convertido.
   */
  @Permissao('orcamentos.ver', 'orcamentos.converter', 'vendas.ver', 'vendas.criar')
  @Post(':id/converter')
  @HttpCode(201)
  async converter(
    @Param('id') id: string,
    @Body() corpo: unknown,
    @Sessao() sessao: SessaoErp,
    @Req() req: RequisicaoGenesis,
  ): Promise<ConversaoOrcamento> {
    const orcamentoId = validar(z.uuid(), id);
    const dados = validar(converterOrcamentoSchema, corpo ?? {});
    const origem = this.origem(req);
    return this.s.tenancy.cx().transacao(
      async (tx) => {
        const o = await travarOrcamento(tx, sessao, orcamentoId);
        exigirAberto(o, 'converter');
        if (!o.ativo)
          throw regra('Orçamento inativo não se converte: ative-o antes.', { motivo: 'orcamento_inativo' });
        await exigirSemReservaVigente(tx, orcamentoId);
        if (o.versao !== dados.versao) await conflitoVersao(tx, o);
        return converterOrcamentoErp(tx, { auditoria: this.s.auditoria, origem }, sessao, o, dados);
      },
      { travaVersao: true },
    );
  }

  /**
   * Solta a reserva vigente de um caixa (D256; ERP 15.1): `vendas.cancelar`, o motivo e a auditoria (`liberacao`). O
   * caixa que ainda estiver com a venda aberta converte do mesmo jeito (a venda é fato consumado; a conversão dupla
   * vira alerta, PDV 24.3). Sem reserva vigente, 409.
   */
  @Permissao('orcamentos.ver', 'vendas.cancelar')
  @Post(':id/liberar-reserva')
  @HttpCode(200)
  async liberarReserva(
    @Param('id') id: string,
    @Body() corpo: unknown,
    @Sessao() sessao: SessaoErp,
    @Req() req: RequisicaoGenesis,
  ): Promise<OrcamentoDetalhe> {
    const orcamentoId = validar(z.uuid(), id);
    const dados = validar(liberarReservaOrcamentoSchema, corpo ?? {});
    const origem = this.origem(req);
    await this.s.tenancy.cx().transacao(
      async (tx) => {
        const o = await travarOrcamento(tx, sessao, orcamentoId);
        const reserva = await reservaVigenteOrcamento(tx, orcamentoId, { travar: true });
        if (!reserva)
          throw new ErroApi(
            'CONFLITO',
            'O orçamento não está reservado por nenhum caixa (a reserva já venceu ou saiu).',
            {
              detalhes: { motivo: 'sem_reserva' },
            },
          );
        await tx
          .update(orcamentos)
          .set({ reservadoTerminalId: null, reservadoAte: null, atualizadoPorId: sessao.usuarioId })
          .where(sql`id = ${orcamentoId}`);
        const caixa =
          reserva.numeroCaixa === null
            ? 'um caixa'
            : `o caixa ${String(reserva.numeroCaixa).padStart(2, '0')}`;
        await this.s.auditoria.registrar(tx, origem, {
          acao: 'liberacao',
          entidade: 'orcamentos',
          registroId: orcamentoId,
          lojaId: o.lojaId,
          localizacao: `${LOCALIZACAO_ORCAMENTOS} › Liberar reserva`,
          descricao: `Reserva do orçamento ${codigoOrc(o.codigo)} por ${caixa} liberada no ERP: ${dados.motivo}`,
          antes: {
            reservado_terminal_id: reserva.terminalId,
            reservado_ate: reserva.reservadoAte.toISOString(),
          },
          depois: { reservado_terminal_id: null, reservado_ate: null, motivo: dados.motivo },
        });
      },
      { travaVersao: true },
    );
    return this.s.tenancy.cx().consulta((db) => this.lerDetalhe(db, sessao, orcamentoId));
  }
}
