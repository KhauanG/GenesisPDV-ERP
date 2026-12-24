import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Post, Put, Query } from '@nestjs/common';
import {
  alterarPromocaoSchema,
  CHAVE_PROMOCOES,
  chaveItemPromocao,
  criarPromocaoSchema,
  filtroPromocoesSchema,
  limiteDeslocamento,
  resumoPromocao,
  ROTULOS_TIPO_PRODUTO,
  situacaoPromocao,
  TIPOS_PRODUTO_SEM_PROMOCAO,
  TIPOS_PROMOCAO_MUDAM_PRECO,
  type CriarPromocao,
  type OpcoesPromocao,
  type Pagina,
  type PapelItemPromocao,
  type PromocaoDetalhe,
  type PromocaoDoProduto,
  type PromocaoResumo,
  type TipoProduto,
  type TipoPromocao,
} from '@genesis/shared';
import { and, count, eq, inArray, isNull, or, sql, type SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { uuidv7 } from 'uuidv7';
import { z } from 'zod';
import type { SessaoErp } from '../auth/auth.service.js';
import { Permissao } from '../autorizacao/decorators.js';
import { garantirLoja, garantirSemLojaOculta, lojaPermitida } from '../autorizacao/lojas.js';
import { conflitoVersao, contem, erroCampo, metadados, ordemDaQuery } from '../comum/cadastro.js';
import { CorpoGrande } from '../comum/corpo-json.js';
import { ErroApi } from '../comum/erros.js';
import { origemDaRequisicao, Req, Sessao, type RequisicaoGenesis } from '../comum/requisicao.js';
import { SERVICOS } from '../comum/tokens-nest.js';
import { validar } from '../comum/zod.js';
import { lerConfiguracao } from '../configuracoes/valores.js';
import {
  categorias,
  formasPagamento,
  lojas,
  produtos,
  promocoes,
  promocoesItens,
  usuarios,
} from '../database/empresa/schema/index.js';
import type { Servicos } from '../servicos.js';
import type { DbEmpresa } from '../tenancy/tenancy.js';
import { opcoesPorId } from './consultas.js';
import { MENSAGEM_ALTERAR_PRECO, podeAlterarPreco } from './permissao-preco.js';
import { fotoPromocao, textoDiferencaPromocao, type FotoPromocao } from './promocoes-auditoria.js';

const LOCALIZACAO = 'Produtos › Promoções';
const p = promocoes;
type Linha = typeof promocoes.$inferSelect;

const colunasOrdenacao = {
  nome: sql`lower(fn_unaccent(${p.nome}))`,
  tipo: p.tipo,
  inicio: p.inicio,
  prioridade: p.prioridade,
};

const listaUuid = (ids: readonly string[]) =>
  sql`array[${sql.join(
    ids.map((i) => sql`${i}::uuid`),
    sql`, `,
  )}]::uuid[]`;

/** A promoção de todas as lojas é de todos; a de algumas, de quem tem acesso a ao menos uma (o resto vira contagem). */
function visivel(sessao: SessaoErp): SQL | undefined {
  if (sessao.lojas === null) return undefined;
  return sessao.lojas.length
    ? or(isNull(p.lojas), sql`${p.lojas} && ${listaUuid(sessao.lojas)}`)
    : isNull(p.lojas);
}

/** A mesma regra de `situacaoPromocao` (shared) em SQL. */
const naSituacao: Record<z.output<typeof filtroPromocoesSchema>['situacao'], SQL | undefined> = {
  vigentes: sql`(${p.ativo} and (${p.inicio} is null or ${p.inicio} <= now()) and (${p.fim} is null or ${p.fim} >= now()))`,
  futuras: sql`(${p.ativo} and ${p.inicio} > now())`,
  encerradas: sql`(${p.ativo} and ${p.fim} < now())`,
  inativas: sql`not ${p.ativo}`,
  todas: undefined,
};

/** Nomes que o resumo cita: as lojas vivas e as formas de pagamento. */
async function carregarNomes(db: DbEmpresa) {
  const l = await db.select({ id: lojas.id, nome: lojas.nome }).from(lojas).where(isNull(lojas.excluidoEm));
  const f = await db
    .select({ id: formasPagamento.id, descricao: formasPagamento.descricao })
    .from(formasPagamento);
  return {
    lojas: new Map(l.map((x) => [x.id, x.nome])),
    formas: new Map(f.map((x) => [x.id, x.descricao])),
  };
}
type Nomes = Awaited<ReturnType<typeof carregarNomes>>;

/** As lojas vivas da promoção, pelo nome; `null` = todas. A excluída não conta (`sessao.lojas` nunca a traz). */
function lojasVivas(l: Linha, nomes: Nomes): Array<{ id: string; nome: string }> | null {
  if (l.lojas === null) return null;
  return l.lojas
    .flatMap((id) => (nomes.lojas.has(id) ? [{ id, nome: nomes.lojas.get(id)! }] : []))
    .sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'));
}

function resumo(l: Linha, nomes: Nomes, sessao: SessaoErp): PromocaoResumo {
  const vivas = lojasVivas(l, nomes);
  const permitidas = vivas?.filter((x) => lojaPermitida(sessao, x.id)) ?? null;
  const datas = { inicio: l.inicio?.toISOString() ?? null, fim: l.fim?.toISOString() ?? null };
  const forma = (l.parametros as { forma_pagamento_id?: string }).forma_pagamento_id;
  return {
    id: l.id,
    nome: l.nome,
    tipo: l.tipo as TipoPromocao,
    resumo: resumoPromocao(l.tipo, l.parametros, forma ? nomes.formas.get(forma) : null),
    situacao: situacaoPromocao({ ativo: l.ativo, ...datas }),
    ...datas,
    diasSemana: l.diasSemana,
    horaInicio: l.horaInicio?.slice(0, 5) ?? null,
    horaFim: l.horaFim?.slice(0, 5) ?? null,
    lojas: permitidas,
    outrasLojas: (vivas?.length ?? 0) - (permitidas?.length ?? 0),
    prioridade: l.prioridade,
    acumulativa: l.acumulativa,
    ativo: l.ativo,
    versao: l.versao,
  };
}

/**
 * Promoções (Fase 3, F3-B34; ERP 8.8; MD 3.6.11; aplicadas pelo PDV 11.4 a partir da R4, com `pdv.promocoes` ligada):
 * o cadastro que desce inteiro no fluxo `catalogo`. Toda promoção muda o preço cobrado, então criar, editar e excluir
 * seguem a trava `geral.altera_preco_produto_erp`, como o cadastro do produto (README › decisões 222 e 254). A de
 * algumas lojas só é alterada por quem tem acesso a todas elas: a regra é uma só para as lojas da promoção.
 */
@Controller('promocoes')
export class PromocoesController {
  constructor(@Inject(SERVICOS) private readonly s: Servicos) {}

  @Permissao('promocoes.ver')
  @Get()
  async listar(@Query() query: unknown, @Sessao() sessao: SessaoErp): Promise<Pagina<PromocaoResumo>> {
    const q = validar(filtroPromocoesSchema, query);
    if (q.lojaId) garantirLoja(sessao, q.lojaId);
    const { limite, deslocamento } = limiteDeslocamento(q);
    const busca = contem(q.nome);
    const onde = and(
      isNull(p.excluidoEm),
      visivel(sessao),
      busca ? sql`fn_unaccent(${p.nome}) ilike fn_unaccent(${busca})` : undefined,
      q.tipo ? eq(p.tipo, q.tipo) : undefined,
      naSituacao[q.situacao],
      q.lojaId ? or(isNull(p.lojas), sql`${q.lojaId}::uuid = any(${p.lojas})`) : undefined,
    );
    return this.s.tenancy.cx().consulta(async (db) => {
      const nomes = await carregarNomes(db);
      const linhas = await db
        .select()
        .from(p)
        .where(onde)
        .orderBy(...ordemDaQuery(q, colunasOrdenacao, 'nome:asc', p.id))
        .limit(limite)
        .offset(deslocamento);
      const [total] = await db.select({ n: count() }).from(p).where(onde);
      return {
        itens: linhas.map((l) => resumo(l, nomes, sessao)),
        total: total?.n ?? 0,
        pagina: q.pagina,
        tamanho: q.tamanho,
      };
    });
  }

  /**
   * O que a tela precisa sem exigir `formas_pagamento.ver` nem `configuracoes.ver` (o Estoquista cadastra promoções sem
   * elas): as formas do caixa (e as que uma promoção gravada cita e saíram dele ou foram excluídas), as lojas em que
   * `pdv.promocoes` está desligada e se a sessão pode mudar preço.
   */
  @Permissao('promocoes.ver')
  @Get('opcoes')
  async opcoes(@Sessao() sessao: SessaoErp): Promise<OpcoesPromocao> {
    const noCaixa = sql<boolean>`(${formasPagamento.excluidoEm} is null and ${formasPagamento.usaPdv})`;
    return this.s.tenancy.cx().consulta(async (db) => {
      const citadas = db
        .select({ id: sql`lower(${p.parametros}->>'forma_pagamento_id')` })
        .from(p)
        .where(and(isNull(p.excluidoEm), eq(p.tipo, 'forma_pagamento'), visivel(sessao)));
      const formas = await db
        .select({
          id: formasPagamento.id,
          descricao: formasPagamento.descricao,
          ativa: formasPagamento.ativa,
          noCaixa,
        })
        .from(formasPagamento)
        .where(or(noCaixa, inArray(sql`${formasPagamento.id}::text`, citadas)))
        .orderBy(formasPagamento.ordem, formasPagamento.descricao);
      const ativas = await db
        .select({ id: lojas.id, nome: lojas.nome })
        .from(lojas)
        .where(and(isNull(lojas.excluidoEm), eq(lojas.ativa, true)))
        .orderBy(lojas.nome);
      const lojasDesligadas: OpcoesPromocao['lojasDesligadas'] = [];
      for (const l of ativas.filter((x) => lojaPermitida(sessao, x.id)))
        if ((await lerConfiguracao<boolean>(db, CHAVE_PROMOCOES, l.id)) !== true) lojasDesligadas.push(l);
      return { formas, lojasDesligadas, alteraPreco: await podeAlterarPreco(db, sessao) };
    });
  }

  /** As promoções vigentes que atingem o produto (pelo produto, pela categoria e as subcategorias, ou por ser de tudo). */
  @Permissao('promocoes.ver')
  @Get('do-produto/:id')
  async doProduto(@Param('id') idBruto: string, @Sessao() sessao: SessaoErp): Promise<PromocaoDoProduto[]> {
    const id = validar(z.uuid(), idBruto);
    return this.s.tenancy.cx().consulta(async (db) => {
      const [produto] = await db
        .select({ tipo: produtos.tipo })
        .from(produtos)
        .where(and(eq(produtos.id, id), isNull(produtos.excluidoEm)));
      if (!produto) throw ErroApi.naoEncontrado('Produto não encontrado.');
      if (TIPOS_PRODUTO_SEM_PROMOCAO.includes(produto.tipo as TipoProduto)) return [];
      const itens = await db
        .select({
          promocaoId: promocoesItens.promocaoId,
          produtoId: promocoesItens.produtoId,
          categoriaNome: categorias.caminhoNomes,
        })
        .from(promocoesItens)
        .leftJoin(categorias, eq(categorias.id, promocoesItens.categoriaId))
        .where(
          and(
            isNull(promocoesItens.excluidoEm),
            or(
              eq(promocoesItens.produtoId, id),
              // `caminho` = "avó/mãe/filha" em ids: a categoria do item é a do produto ou uma acima dela.
              sql`exists (select 1 from produtos_categorias pc join categorias c on c.id = pc.categoria_id
                           where pc.produto_id = ${id} and pc.excluido_em is null and c.excluido_em is null
                             and ${categorias.excluidoEm} is null
                             and ${categorias.id}::text = any(string_to_array(c.caminho, '/')))`,
            ),
          ),
        );
      const semItens = sql`not exists (select 1 from promocoes_itens pi
                                        where pi.promocao_id = ${p.id} and pi.excluido_em is null)`;
      const ids = [...new Set(itens.map((i) => i.promocaoId))];
      const linhas = await db
        .select()
        .from(p)
        .where(
          and(
            isNull(p.excluidoEm),
            visivel(sessao),
            naSituacao.vigentes,
            or(ids.length ? inArray(p.id, ids) : undefined, and(eq(p.tipo, 'forma_pagamento'), semItens)),
          ),
        )
        .orderBy(sql`lower(fn_unaccent(${p.nome}))`, p.id);
      const nomes = await carregarNomes(db);
      return linhas.map((l) => {
        const dela = itens.filter((i) => i.promocaoId === l.id);
        const direto = dela.some((i) => i.produtoId !== null);
        return {
          ...resumo(l, nomes, sessao),
          alcance: direto ? 'produto' : dela.length ? 'categoria' : 'todos',
          categoriaNome: direto ? null : (dela[0]?.categoriaNome ?? null),
        };
      });
    });
  }

  @Permissao('promocoes.ver')
  @Get(':id')
  async obter(@Param('id') idBruto: string, @Sessao() sessao: SessaoErp): Promise<PromocaoDetalhe> {
    const id = validar(z.uuid(), idBruto);
    const d = await this.s.tenancy.cx().consulta((db) => detalhe(db, id, sessao));
    if (!d) throw ErroApi.naoEncontrado('Promoção não encontrada.');
    return d;
  }

  @Permissao('promocoes.criar')
  @Post()
  @CorpoGrande()
  @HttpCode(201)
  async criar(
    @Body() corpo: unknown,
    @Sessao() sessao: SessaoErp,
    @Req() req: RequisicaoGenesis,
  ): Promise<PromocaoDetalhe> {
    const dados = validar(criarPromocaoSchema, corpo);
    const id = await this.s.tenancy.cx().transacao(
      async (tx) => {
        await garantirPreco(tx, sessao, dados.tipo);
        await conferirReferencias(tx, sessao, dados, null);
        const { itens, ...campos } = dados;
        const [n] = await tx
          .insert(p)
          .values({
            ...paraColunas(campos),
            criadoPorId: sessao.usuarioId,
            atualizadoPorId: sessao.usuarioId,
          })
          .returning();
        await gravarItens(tx, n!.id, itens, []);
        const depois = await foto(tx, n!.id);
        await this.s.auditoria.registrar(tx, origemDaRequisicao(req), {
          acao: 'criar',
          entidade: 'promocoes',
          registroId: n!.id,
          localizacao: LOCALIZACAO,
          descricao: `${depois.tipo}: ${depois.regra}`,
          depois,
        });
        return n!.id;
      },
      { travaVersao: true },
    );
    return (await this.s.tenancy.cx().consulta((db) => detalhe(db, id, sessao)))!;
  }

  @Permissao('promocoes.editar')
  @Put(':id')
  @CorpoGrande()
  async alterar(
    @Param('id') idBruto: string,
    @Body() corpo: unknown,
    @Sessao() sessao: SessaoErp,
    @Req() req: RequisicaoGenesis,
  ): Promise<PromocaoDetalhe> {
    const id = validar(z.uuid(), idBruto);
    const { versao, ...dados } = validar(alterarPromocaoSchema, corpo);
    await this.s.tenancy.cx().transacao(
      async (tx) => {
        const linha = await travar(tx, id, sessao);
        await garantirPreco(tx, sessao, linha.tipo, dados.tipo);
        const versaoAtual = await versaoDoCadastro(tx, id);
        if (versaoAtual !== versao) await conflitoVersao(tx, { ...linha, versao: versaoAtual });
        const atuais = await itensVivos(tx, id);
        await conferirReferencias(tx, sessao, dados, { linha, itens: atuais });
        const antes = await foto(tx, id);
        const { itens, ...campos } = dados;
        await tx
          .update(p)
          .set({ ...paraColunas(campos), atualizadoPorId: sessao.usuarioId })
          .where(eq(p.id, id));
        await gravarItens(tx, id, itens, atuais);
        const depois = await foto(tx, id);
        await this.s.auditoria.registrar(tx, origemDaRequisicao(req), {
          acao: 'editar',
          entidade: 'promocoes',
          registroId: id,
          localizacao: LOCALIZACAO,
          descricao: textoDiferencaPromocao(antes, depois),
          antes,
          depois,
        });
      },
      { travaVersao: true },
    );
    return (await this.s.tenancy.cx().consulta((db) => detalhe(db, id, sessao)))!;
  }

  /** Exclusão lógica da promoção e dos itens (a física é proibida no banco, MD 3.6.11): descem como excluídos. */
  @Permissao('promocoes.excluir')
  @Delete(':id')
  @HttpCode(204)
  async excluir(
    @Param('id') idBruto: string,
    @Sessao() sessao: SessaoErp,
    @Req() req: RequisicaoGenesis,
  ): Promise<void> {
    const id = validar(z.uuid(), idBruto);
    await this.s.tenancy.cx().transacao(
      async (tx) => {
        const linha = await travar(tx, id, sessao);
        await garantirPreco(tx, sessao, linha.tipo);
        const antes = await foto(tx, id);
        const agora = new Date();
        await tx
          .update(promocoesItens)
          .set({ excluidoEm: agora })
          .where(and(eq(promocoesItens.promocaoId, id), isNull(promocoesItens.excluidoEm)));
        await tx.update(p).set({ excluidoEm: agora, atualizadoPorId: sessao.usuarioId }).where(eq(p.id, id));
        await this.s.auditoria.registrar(tx, origemDaRequisicao(req), {
          acao: 'excluir',
          entidade: 'promocoes',
          registroId: id,
          localizacao: LOCALIZACAO,
          descricao: `${antes.tipo}: ${antes.regra}`,
          antes,
        });
      },
      { travaVersao: true },
    );
  }
}

/** Trava de preço do ERP: qualquer um dos tipos (o gravado e o novo, na edição) que mude o preço exige a permissão. */
async function garantirPreco(tx: DbEmpresa, sessao: SessaoErp, ...tipos: string[]): Promise<void> {
  if (!tipos.some((t) => (TIPOS_PROMOCAO_MUDAM_PRECO as readonly string[]).includes(t))) return;
  if (!(await podeAlterarPreco(tx, sessao))) throw ErroApi.semPermissao(MENSAGEM_ALTERAR_PRECO);
}

/** Lê com `for update` e recusa a promoção que também vale em loja fora do acesso (a regra dela é uma só). */
async function travar(tx: DbEmpresa, id: string, sessao: SessaoErp): Promise<Linha> {
  const [l] = await tx
    .select()
    .from(p)
    .where(and(eq(p.id, id), isNull(p.excluidoEm)))
    .for('update');
  if (!l) throw ErroApi.naoEncontrado('Promoção não encontrada.');
  garantirSemLojaOculta(
    sessao,
    (lojasVivas(l, await carregarNomes(tx)) ?? []).map((x) => x.id),
    'A promoção vale em lojas fora das suas lojas permitidas: só quem tem acesso a todas elas pode alterá-la.',
  );
  return l;
}

const paraColunas = (d: Omit<CriarPromocao, 'itens'>) => ({
  ...d,
  inicio: d.inicio ? new Date(d.inicio) : null,
  fim: d.fim ? new Date(d.fim) : null,
});

type ItemVivo = typeof promocoesItens.$inferSelect;
const chaveDoItem = (i: { produtoId: string | null; categoriaId: string | null; papel: string }) =>
  chaveItemPromocao(i);

const itensVivos = (db: DbEmpresa, promocaoId: string): Promise<ItemVivo[]> =>
  db
    .select()
    .from(promocoesItens)
    .where(and(eq(promocoesItens.promocaoId, promocaoId), isNull(promocoesItens.excluidoEm)))
    .orderBy(promocoesItens.criadoEm, promocoesItens.id);

/**
 * Lojas, forma de pagamento, produtos e categorias existem e podem entrar na promoção. O que já estava gravado
 * (`antes`) e deixou de poder (o produto excluído, a forma inativada) não é conferido de novo: não pode impedir alguém
 * de inativar a promoção ou corrigir o preço dela; o caixa já não casa esses itens com nada.
 */
async function conferirReferencias(
  tx: DbEmpresa,
  sessao: SessaoErp,
  d: CriarPromocao,
  antes: { linha: Linha; itens: ItemVivo[] } | null,
): Promise<void> {
  if (d.lojas) {
    if (d.lojas.some((l) => !lojaPermitida(sessao, l)))
      throw ErroApi.semPermissao('Loja fora das suas lojas permitidas.');
    const vivas = await tx
      .select({ id: lojas.id })
      .from(lojas)
      .where(and(inArray(lojas.id, d.lojas), isNull(lojas.excluidoEm)));
    if (vivas.length !== d.lojas.length) throw erroCampo('lojas', 'Loja inexistente');
  }
  if (d.tipo === 'forma_pagamento') {
    const formaId = d.parametros.forma_pagamento_id;
    const gravada = (antes?.linha.parametros as { forma_pagamento_id?: string } | undefined)
      ?.forma_pagamento_id;
    if (formaId !== gravada) {
      const [f] = await tx
        .select({ ativa: formasPagamento.ativa, usaPdv: formasPagamento.usaPdv })
        .from(formasPagamento)
        .where(and(eq(formasPagamento.id, formaId), isNull(formasPagamento.excluidoEm)));
      if (!f) throw erroCampo('parametros.forma_pagamento_id', 'Forma de pagamento inexistente');
      if (!f.ativa || !f.usaPdv)
        throw erroCampo('parametros.forma_pagamento_id', 'Forma de pagamento inativa ou fora do caixa');
    }
  }
  const gravados = new Set((antes?.itens ?? []).map(chaveDoItem));
  const novos = d.itens
    .map((item, n) => ({ item, n }))
    .filter(({ item }) => !gravados.has(chaveDoItem(item)));
  const idsProdutos = novos.flatMap(({ item }) => (item.produtoId ? [item.produtoId] : []));
  const idsCategorias = novos.flatMap(({ item }) => (item.categoriaId ? [item.categoriaId] : []));
  const tipos = new Map(
    idsProdutos.length
      ? (
          await tx
            .select({ id: produtos.id, tipo: produtos.tipo })
            .from(produtos)
            .where(and(inArray(produtos.id, idsProdutos), isNull(produtos.excluidoEm)))
        ).map((x) => [x.id, x.tipo as TipoProduto])
      : [],
  );
  const existentes = new Set(
    idsCategorias.length
      ? (
          await tx
            .select({ id: categorias.id })
            .from(categorias)
            .where(and(inArray(categorias.id, idsCategorias), isNull(categorias.excluidoEm)))
        ).map((x) => x.id)
      : [],
  );
  const campos: Record<string, string[]> = {};
  for (const { item, n } of novos) {
    if (item.produtoId) {
      const tipo = tipos.get(item.produtoId.toLowerCase());
      if (!tipo) campos[`itens.${n}.produtoId`] = ['Produto inexistente'];
      else if (TIPOS_PRODUTO_SEM_PROMOCAO.includes(tipo))
        campos[`itens.${n}.produtoId`] = [
          `Produto do tipo ${ROTULOS_TIPO_PRODUTO[tipo]} não entra em promoção`,
        ];
    } else if (!existentes.has(item.categoriaId!.toLowerCase())) {
      campos[`itens.${n}.categoriaId`] = ['Categoria inexistente'];
    }
  }
  if (Object.keys(campos).length)
    throw new ErroApi('VALIDACAO', 'Verifique os itens da promoção.', { campos });
}

/**
 * Casa o enviado com o gravado pelo alvo e o papel (`chaveItemPromocao`): o que continua fica com o mesmo id (e só
 * ganha versão se a quantidade mudar), o que saiu é excluído logicamente e o resto é incluído.
 */
async function gravarItens(
  tx: DbEmpresa,
  promocaoId: string,
  itens: CriarPromocao['itens'],
  atuais: ItemVivo[],
): Promise<void> {
  const porChave = new Map(atuais.map((a) => [chaveDoItem(a), a]));
  const enviados = new Set(itens.map(chaveDoItem));
  const sairam = atuais.filter((a) => !enviados.has(chaveDoItem(a))).map((a) => a.id);
  if (sairam.length)
    await tx.update(promocoesItens).set({ excluidoEm: new Date() }).where(inArray(promocoesItens.id, sairam));
  for (const i of itens) {
    const a = porChave.get(chaveDoItem(i));
    if (a && Number(a.quantidade) !== Number(i.quantidade))
      await tx.update(promocoesItens).set({ quantidade: i.quantidade }).where(eq(promocoesItens.id, a.id));
  }
  const novos = itens.filter((i) => !porChave.has(chaveDoItem(i)));
  // O id daqui é crescente também no mesmo milissegundo (o `fn_uuid_v7` do banco não é): a grade volta na ordem digitada.
  if (novos.length)
    await tx.insert(promocoesItens).values(novos.map((i) => ({ ...i, id: uuidv7(), promocaoId })));
}

/** Versão do cadastro inteiro: a promoção e os itens, os excluídos inclusive (como na decisão 47). */
async function versaoDoCadastro(db: DbEmpresa, id: string): Promise<number> {
  const { rows } = await db.execute<{ v: string }>(sql`select greatest(
    (select versao from promocoes where id = ${id}),
    (select max(versao) from promocoes_itens where promocao_id = ${id}))::text as v`);
  return Number(rows[0]!.v);
}

/** O detalhe sem o filtro de lojas (a auditoria grava todas; a leitura dela filtra). */
async function carregar(db: DbEmpresa, linha: Linha, nomes: Nomes, sessao: SessaoErp | null) {
  const itens = await itensVivos(db, linha.id);
  const opcoes = await opcoesPorId(
    db,
    itens.flatMap((i) => (i.produtoId ? [i.produtoId] : [])),
    sessao?.permissoes.has('produtos.ver_custo') ?? false,
  );
  const excluidos = new Set(
    opcoes.size
      ? (
          await db
            .select({ id: produtos.id })
            .from(produtos)
            .where(and(inArray(produtos.id, [...opcoes.keys()]), sql`${produtos.excluidoEm} is not null`))
        ).map((x) => x.id)
      : [],
  );
  const idsCategorias = itens.flatMap((i) => (i.categoriaId ? [i.categoriaId] : []));
  const cats = new Map(
    idsCategorias.length
      ? (
          await db
            .select({ id: categorias.id, nome: categorias.caminhoNomes, excluidoEm: categorias.excluidoEm })
            .from(categorias)
            .where(inArray(categorias.id, idsCategorias))
        ).map((c) => [c.id, c])
      : [],
  );
  return itens.map((i) => {
    const produto = i.produtoId ? (opcoes.get(i.produtoId) ?? null) : null;
    const categoria = i.categoriaId ? cats.get(i.categoriaId) : undefined;
    return {
      produtoId: i.produtoId,
      categoriaId: i.categoriaId,
      produto,
      nome: produto ? `${produto.codigo} - ${produto.nome}` : (categoria?.nome ?? '(não encontrado)'),
      excluido: i.produtoId ? excluidos.has(i.produtoId) : !!categoria?.excluidoEm,
      quantidade: i.quantidade,
      papel: i.papel as PapelItemPromocao,
    };
  });
}

async function foto(db: DbEmpresa, id: string): Promise<FotoPromocao> {
  const [linha] = await db.select().from(p).where(eq(p.id, id));
  const nomes = await carregarNomes(db);
  const itens = await carregar(db, linha!, nomes, null);
  const todas = { lojas: null } as SessaoErp;
  return fotoPromocao(
    { ...resumo(linha!, nomes, todas), parametros: linha!.parametros, itens },
    lojasVivas(linha!, nomes)?.map((l) => ({ lojaId: l.id, nome: l.nome })) ?? null,
  );
}

async function detalhe(db: DbEmpresa, id: string, sessao: SessaoErp): Promise<PromocaoDetalhe | null> {
  const autor = alias(usuarios, 'autor');
  const [r] = await db
    .select({ linha: p, autorNome: autor.nome })
    .from(p)
    .leftJoin(autor, eq(autor.id, p.atualizadoPorId))
    .where(and(eq(p.id, id), isNull(p.excluidoEm), visivel(sessao)));
  if (!r) return null;
  const nomes = await carregarNomes(db);
  return {
    ...resumo(r.linha, nomes, sessao),
    ...metadados(r.linha, r.autorNome),
    versao: await versaoDoCadastro(db, id),
    parametros: r.linha.parametros as Record<string, unknown>,
    itens: await carregar(db, r.linha, nomes, sessao),
  };
}
