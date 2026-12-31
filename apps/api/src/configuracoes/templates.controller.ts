import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Post, Put, Query } from '@nestjs/common';
import {
  alterarTemplateSchema,
  consultaTemplatePadraoSchema,
  criarTemplateSchema,
  DADOS_EXEMPLO_TEMPLATE,
  filtroTemplatesSchema,
  formatarCpfCnpj,
  formatoDoTipo,
  limparTextoTermico,
  previaTermicaOrcamento,
  preVisualizarTemplateSchema,
  renderizarTemplate,
  ROTULOS_TIPO_TEMPLATE,
  variaveisDesconhecidas,
  type CriarTemplate,
  type FormatoTemplate,
  type PreVisualizacaoTemplate,
  type TemplateDocumentoDetalhe,
  type TemplateDocumentoResumo,
  type TemplatePadraoEmVigor,
  type TipoTemplateEditavel,
  type VariavelBaseTemplate,
} from '@genesis/shared';
import { and, asc, desc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { z } from 'zod';
import type { SessaoErp } from '../auth/auth.service.js';
import { Permissao } from '../autorizacao/decorators.js';
import { garantirLoja } from '../autorizacao/lojas.js';
import { conflitoVersao, metadados } from '../comum/cadastro.js';
import { CorpoGrande } from '../comum/corpo-json.js';
import { ErroApi } from '../comum/erros.js';
import { origemDaRequisicao, Req, Sessao, type RequisicaoGenesis } from '../comum/requisicao.js';
import { SERVICOS } from '../comum/tokens-nest.js';
import { validar } from '../comum/zod.js';
import {
  empresa,
  lojas,
  municipios,
  templatesDocumentos,
  usuarios,
} from '../database/empresa/schema/index.js';
import type { Servicos } from '../servicos.js';
import type { DbEmpresa } from '../tenancy/tenancy.js';
import { sanitizarHtmlTemplate } from './templates-html.js';
import { lerConfiguracoes } from './valores.js';

const LOCALIZACAO = 'Cadastros › Configurações › Templates';

/**
 * Quem lê o padrão em vigor para imprimir (`GET /templates-documentos/padrao`) sem editar configurações: quem vê o
 * documento do tipo (o recibo da baixa: quem vê a conta, F4-B8). `configuracoes.ver` sempre basta (a pré-visualização
 * do editor).
 */
const PERMISSAO_DO_PADRAO: Record<TipoTemplateEditavel, string> = {
  impressao_venda: 'vendas.ver',
  recibo_venda: 'vendas.ver',
  vale_compra: 'vendas.ver',
  cupom_cabecalho: 'vendas.ver',
  cupom_rodape: 'vendas.ver',
  orcamento_logado: 'orcamentos.ver',
  orcamento_nao_logado: 'orcamentos.ver',
  email_cliente: 'configuracoes.ver',
  recibo_receber: 'contas_receber.ver',
  recibo_pagar: 'contas_pagar.ver',
};

/** As configurações que os templates leem (`{{configuracao.vendas.*}}`), no valor em vigor da loja. */
const CHAVES_DOS_TEMPLATES = ['vendas.titulo_recibo', 'vendas.vale_rodape', 'vendas.vale_frase_bloqueio'];

const textoOuNulo = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v : null);

/**
 * Templates de documentos (ERP 9.6 e 9.10; MD 3.1.3; Fase 3, F3-B55; D251; README da API › decisão 282). O formato
 * vem do tipo, o HTML é sanitizado aqui (o editor do ERP não é a barreira), as variáveis são as do catálogo do shared
 * (a desconhecida volta 422 com o nome), a loja e o tipo não mudam depois de gravados e há um padrão por tipo e loja:
 * marcar outro como padrão desmarca o anterior na mesma transação. A tabela desce aos caixas (`TEMPLATES_PDV`): toda
 * gravação leva a trava de ordenação da versão (`travaVersao`, MD 1.5).
 */
@Controller('templates-documentos')
export class TemplatesController {
  constructor(@Inject(SERVICOS) private readonly s: Servicos) {}

  @Permissao('configuracoes.ver')
  @Get()
  async listar(@Query() query: unknown, @Sessao() sessao: SessaoErp): Promise<TemplateDocumentoResumo[]> {
    const q = validar(filtroTemplatesSchema, query);
    return this.s.tenancy.cx().consulta(async (db) => {
      const linhas = await db
        .select({ t: templatesDocumentos, lojaNome: lojas.nome })
        .from(templatesDocumentos)
        .leftJoin(lojas, eq(lojas.id, templatesDocumentos.lojaId))
        .where(
          and(
            isNull(templatesDocumentos.excluidoEm),
            inArray(templatesDocumentos.tipo, q.tipos),
            lojasVisiveis(sessao),
            // Template de loja excluída some com ela (não vale mais para nada).
            or(isNull(templatesDocumentos.lojaId), isNull(lojas.excluidoEm)),
          ),
        )
        .orderBy(
          asc(templatesDocumentos.tipo),
          sql`${templatesDocumentos.lojaId} nulls first`,
          desc(templatesDocumentos.padrao),
          asc(templatesDocumentos.nome),
        );
      return linhas.map((l) => resumo(l.t, l.lojaNome));
    });
  }

  /** O padrão em vigor para imprimir: o da loja, senão o de todas as lojas, com os valores da empresa e da loja. */
  @Get('padrao')
  async padrao(@Query() query: unknown, @Sessao() sessao: SessaoErp): Promise<TemplatePadraoEmVigor> {
    const q = validar(consultaTemplatePadraoSchema, query);
    const exigida = PERMISSAO_DO_PADRAO[q.tipo];
    if (!sessao.permissoes.has(exigida) && !sessao.permissoes.has('configuracoes.ver')) {
      throw new ErroApi('SEM_PERMISSAO', 'Você não tem permissão para esta ação.', {
        detalhes: { permissoes: [exigida] },
      });
    }
    garantirLoja(sessao, q.lojaId);
    return this.s.tenancy.cx().consulta(async (db) => {
      const base = await valoresBase(db, q.lojaId);
      if (!base) throw ErroApi.naoEncontrado('Loja não encontrada.');
      const [t] = await db
        .select({ id: templatesDocumentos.id })
        .from(templatesDocumentos)
        .where(
          and(
            eq(templatesDocumentos.tipo, q.tipo),
            eq(templatesDocumentos.padrao, true),
            eq(templatesDocumentos.ativo, true),
            isNull(templatesDocumentos.excluidoEm),
            or(eq(templatesDocumentos.lojaId, q.lojaId), isNull(templatesDocumentos.lojaId)),
          ),
        )
        .orderBy(sql`${templatesDocumentos.lojaId} nulls last`)
        .limit(1);
      // F3-B58: o recibo não fiscal da venda do ERP só é oferecido com `vendas.usa_recibo` ligada na loja.
      const emUso =
        q.tipo !== 'recibo_venda' ||
        (await lerConfiguracoes(db, ['vendas.usa_recibo'], q.lojaId)).get('vendas.usa_recibo') !== false;
      return {
        template: t ? await detalhe(db, t.id) : null,
        valoresBase: base.valores,
        fuso: base.fuso,
        emUso,
      };
    });
  }

  /** O conteúdo como sairia no papel, com os dados inventados (o editor mostra num quadro isolado, sem script). */
  @Permissao('configuracoes.ver')
  @Post('pre-visualizar')
  @CorpoGrande()
  @HttpCode(200)
  preVisualizar(@Body() corpo: unknown): PreVisualizacaoTemplate {
    const q = validar(preVisualizarTemplateSchema, corpo);
    const formato = formatoDoTipo(q.tipo);
    const conteudo = limparConteudo(formato, q.conteudo);
    const assunto = q.assunto === null ? null : limparTextoTermico(q.assunto);
    return {
      formato,
      conteudo: renderizarTemplate(q.tipo, conteudo, DADOS_EXEMPLO_TEMPLATE, formato),
      assunto: assunto === null ? null : renderizarTemplate(q.tipo, assunto, DADOS_EXEMPLO_TEMPLATE, 'texto'),
      desconhecidas: [
        ...new Set([
          ...variaveisDesconhecidas(q.tipo, conteudo),
          ...variaveisDesconhecidas(q.tipo, assunto ?? ''),
        ]),
      ],
      // F3-B76: o orçamento também como o caixa o imprime na térmica, do mesmo HTML sanitizado que desce ao espelho.
      termico:
        q.tipo === 'orcamento_logado'
          ? previaTermicaOrcamento(
              conteudo,
              DADOS_EXEMPLO_TEMPLATE,
              DADOS_EXEMPLO_TEMPLATE.valores['orcamento.codigo']!,
            )
          : null,
    };
  }

  @Permissao('configuracoes.ver')
  @Get(':id')
  async obter(@Param('id') idBruto: string, @Sessao() sessao: SessaoErp): Promise<TemplateDocumentoDetalhe> {
    const id = validar(z.uuid(), idBruto);
    const d = await this.s.tenancy.cx().consulta((db) => detalhe(db, id));
    if (!d) throw ErroApi.naoEncontrado('Template não encontrado.');
    if (d.lojaId) garantirLoja(sessao, d.lojaId);
    return d;
  }

  @Permissao('configuracoes.editar')
  @Post()
  @CorpoGrande()
  @HttpCode(201)
  async criar(
    @Body() corpo: unknown,
    @Sessao() sessao: SessaoErp,
    @Req() req: RequisicaoGenesis,
  ): Promise<TemplateDocumentoDetalhe> {
    const dados = preparar(validar(criarTemplateSchema, corpo));
    if (dados.lojaId) garantirLoja(sessao, dados.lojaId);
    const id = await this.s.tenancy.cx().transacao(
      async (tx) => {
        if (dados.lojaId) await garantirLojaViva(tx, dados.lojaId);
        const retirados = dados.padrao ? await desmarcarPadrao(tx, sessao, dados.tipo, dados.lojaId) : [];
        const [t] = await tx
          .insert(templatesDocumentos)
          .values({ ...dados, criadoPorId: sessao.usuarioId, atualizadoPorId: sessao.usuarioId })
          .returning();
        await this.s.auditoria.registrar(tx, origemDaRequisicao(req), {
          acao: 'criar',
          entidade: 'templates_documentos',
          registroId: t!.id,
          localizacao: LOCALIZACAO,
          descricao: `${ROTULOS_TIPO_TEMPLATE[dados.tipo]}: ${dados.nome}`,
          depois: t,
        });
        await this.auditarPadraoRetirado(tx, req, retirados);
        return t!.id;
      },
      { travaVersao: true },
    );
    return (await this.s.tenancy.cx().consulta((db) => detalhe(db, id)))!;
  }

  @Permissao('configuracoes.editar')
  @Put(':id')
  @CorpoGrande()
  async alterar(
    @Param('id') idBruto: string,
    @Body() corpo: unknown,
    @Sessao() sessao: SessaoErp,
    @Req() req: RequisicaoGenesis,
  ): Promise<TemplateDocumentoDetalhe> {
    const id = validar(z.uuid(), idBruto);
    const { versao, ...bruto } = validar(alterarTemplateSchema, corpo);
    const dados = preparar(bruto);
    await this.s.tenancy.cx().transacao(
      async (tx) => {
        const antes = await travar(tx, sessao, id);
        if (antes.versao !== versao) await conflitoVersao(tx, antes);
        // A loja e o tipo não mudam (D251): o `tg_templates_documentos_filtro_imutavel` recusaria a loja com um erro
        // de banco; aqui volta legível, antes dele.
        if (dados.lojaId !== antes.lojaId) {
          throw new ErroApi('VALIDACAO', 'Verifique os campos destacados.', {
            campos: {
              lojaId: [
                'A loja de um template não muda depois de gravado: crie outro template para a outra loja',
              ],
            },
          });
        }
        if (dados.tipo !== antes.tipo) {
          throw new ErroApi('VALIDACAO', 'Verifique os campos destacados.', {
            campos: { tipo: ['O tipo de um template não muda depois de gravado: crie outro template'] },
          });
        }
        // O padrão de todas as lojas é o que sobra quando a loja não tem o seu: só sai marcando outro.
        if (antes.padrao && antes.lojaId === null && (!dados.padrao || !dados.ativo)) {
          throw new ErroApi('REGRA_NEGOCIO', MENSAGEM_PADRAO_GERAL, {
            campos: { padrao: [MENSAGEM_PADRAO_GERAL] },
          });
        }
        const retirados =
          dados.padrao && !antes.padrao
            ? await desmarcarPadrao(tx, sessao, dados.tipo, dados.lojaId, id)
            : [];
        const [depois] = await tx
          .update(templatesDocumentos)
          .set({
            nome: dados.nome,
            descricao: dados.descricao,
            assunto: dados.assunto,
            formato: dados.formato,
            conteudo: dados.conteudo,
            padrao: dados.padrao,
            ativo: dados.ativo,
            atualizadoPorId: sessao.usuarioId,
          })
          .where(eq(templatesDocumentos.id, id))
          .returning();
        await this.s.auditoria.registrar(tx, origemDaRequisicao(req), {
          acao: 'editar',
          entidade: 'templates_documentos',
          registroId: id,
          localizacao: LOCALIZACAO,
          descricao: `${ROTULOS_TIPO_TEMPLATE[dados.tipo]}: ${dados.nome}`,
          antes,
          depois,
        });
        await this.auditarPadraoRetirado(tx, req, retirados);
      },
      { travaVersao: true },
    );
    return (await this.s.tenancy.cx().consulta((db) => detalhe(db, id)))!;
  }

  @Permissao('configuracoes.editar')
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
        const antes = await travar(tx, sessao, id);
        if (antes.padrao && antes.lojaId === null) {
          throw new ErroApi('REGRA_NEGOCIO', MENSAGEM_PADRAO_GERAL);
        }
        await tx
          .update(templatesDocumentos)
          .set({ excluidoEm: new Date(), atualizadoPorId: sessao.usuarioId })
          .where(eq(templatesDocumentos.id, id));
        await this.s.auditoria.registrar(tx, origemDaRequisicao(req), {
          acao: 'excluir',
          entidade: 'templates_documentos',
          registroId: id,
          localizacao: LOCALIZACAO,
          descricao: `${ROTULOS_TIPO_TEMPLATE[antes.tipo as TipoTemplateEditavel] ?? antes.tipo}: ${antes.nome}`,
          antes,
        });
      },
      { travaVersao: true },
    );
  }

  /** O template que perdeu a marca de padrão também ganha a sua linha de auditoria (antes × depois). */
  private async auditarPadraoRetirado(
    tx: DbEmpresa,
    req: RequisicaoGenesis,
    retirados: PadraoRetirado[],
  ): Promise<void> {
    for (const { antes, depois } of retirados) {
      await this.s.auditoria.registrar(tx, origemDaRequisicao(req), {
        acao: 'editar',
        entidade: 'templates_documentos',
        registroId: antes.id,
        localizacao: LOCALIZACAO,
        descricao: `${ROTULOS_TIPO_TEMPLATE[antes.tipo as TipoTemplateEditavel] ?? antes.tipo}: ${antes.nome} (padrão retirado)`,
        antes,
        depois,
      });
    }
  }
}

const MENSAGEM_PADRAO_GERAL =
  'Este é o template padrão de todas as lojas: marque outro template do mesmo tipo como padrão antes de desmarcar, desativar ou excluir este.';

/** Templates sem loja (de todas) e os das lojas permitidas da sessão (ERP 2.1). */
function lojasVisiveis(sessao: SessaoErp) {
  if (sessao.lojas === null) return undefined;
  return sessao.lojas.length
    ? or(isNull(templatesDocumentos.lojaId), inArray(templatesDocumentos.lojaId, [...sessao.lojas]))
    : isNull(templatesDocumentos.lojaId);
}

function limparConteudo(formato: FormatoTemplate, conteudo: string): string {
  return formato === 'html' ? sanitizarHtmlTemplate(conteudo) : limparTextoTermico(conteudo);
}

/**
 * Confere o corpo antes da transação: o formato do tipo (D251), o HTML sanitizado (ou o texto sem caracteres de
 * controle) e as variáveis do catálogo, no conteúdo e no assunto (422 com o nome de cada desconhecida).
 */
function preparar<T extends CriarTemplate>(dados: T): T {
  const campos: Record<string, string[]> = {};
  const esperado = formatoDoTipo(dados.tipo);
  if (dados.formato !== esperado) {
    campos.formato = [
      `O formato de "${ROTULOS_TIPO_TEMPLATE[dados.tipo]}" é ${esperado === 'texto' ? 'texto simples (impressora térmica)' : 'texto formatado (HTML)'}`,
    ];
  }
  const conteudo = limparConteudo(esperado, dados.conteudo);
  const assunto = dados.assunto === null ? null : limparTextoTermico(dados.assunto);
  if (!conteudo.trim()) (campos.conteudo ??= []).push('O conteúdo ficou vazio depois da limpeza do HTML');
  const nomes = (lista: string[]) => lista.map((n) => `{{${n}}}`).join(', ');
  const noConteudo = variaveisDesconhecidas(dados.tipo, conteudo);
  if (noConteudo.length) {
    (campos.conteudo ??= []).push(
      `Variável desconhecida para "${ROTULOS_TIPO_TEMPLATE[dados.tipo]}": ${nomes(noConteudo)}`,
    );
  }
  const noAssunto = variaveisDesconhecidas(dados.tipo, assunto ?? '');
  if (noAssunto.length) campos.assunto = [`Variável desconhecida: ${nomes(noAssunto)}`];
  if (dados.padrao && !dados.ativo) campos.ativo = ['O template padrão precisa estar ativo'];
  if (Object.keys(campos).length)
    throw new ErroApi('VALIDACAO', 'Verifique os campos destacados.', { campos });
  return { ...dados, conteudo, assunto };
}

async function garantirLojaViva(tx: DbEmpresa, lojaId: string): Promise<void> {
  const [l] = await tx
    .select({ id: lojas.id })
    .from(lojas)
    .where(and(eq(lojas.id, lojaId), isNull(lojas.excluidoEm)));
  if (!l) {
    throw new ErroApi('VALIDACAO', 'Verifique os campos destacados.', {
      campos: { lojaId: ['Loja não encontrada'] },
    });
  }
}

/**
 * Um padrão por tipo e loja (`uq_templates_documentos_padrao`): o novo padrão tira a marca do anterior. Trava e
 * devolve o antes × depois de cada linha desmarcada, para a auditoria dela (a troca fica no histórico dos dois
 * templates, como a do tipo de estoque padrão).
 */
async function desmarcarPadrao(
  tx: DbEmpresa,
  sessao: SessaoErp,
  tipo: string,
  lojaId: string | null,
  exceto?: string,
): Promise<PadraoRetirado[]> {
  const anteriores = await tx
    .select()
    .from(templatesDocumentos)
    .where(
      and(
        eq(templatesDocumentos.tipo, tipo),
        lojaId === null ? isNull(templatesDocumentos.lojaId) : eq(templatesDocumentos.lojaId, lojaId),
        eq(templatesDocumentos.padrao, true),
        isNull(templatesDocumentos.excluidoEm),
        exceto ? sql`${templatesDocumentos.id} <> ${exceto}` : undefined,
      ),
    )
    .for('update');
  const retirados: PadraoRetirado[] = [];
  for (const antes of anteriores) {
    const [depois] = await tx
      .update(templatesDocumentos)
      .set({ padrao: false, atualizadoPorId: sessao.usuarioId })
      .where(eq(templatesDocumentos.id, antes.id))
      .returning();
    retirados.push({ antes, depois: depois! });
  }
  return retirados;
}

async function travar(tx: DbEmpresa, sessao: SessaoErp, id: string) {
  const [t] = await tx
    .select()
    .from(templatesDocumentos)
    .where(and(eq(templatesDocumentos.id, id), isNull(templatesDocumentos.excluidoEm)))
    .for('update');
  if (!t) throw ErroApi.naoEncontrado('Template não encontrado.');
  if (t.lojaId) garantirLoja(sessao, t.lojaId);
  return t;
}

type LinhaTemplate = typeof templatesDocumentos.$inferSelect;
type PadraoRetirado = { antes: LinhaTemplate; depois: LinhaTemplate };

function resumo(t: LinhaTemplate, lojaNome: string | null): TemplateDocumentoResumo {
  return {
    id: t.id,
    tipo: t.tipo as TipoTemplateEditavel,
    nome: t.nome,
    descricao: t.descricao,
    formato: t.formato as FormatoTemplate,
    lojaId: t.lojaId,
    lojaNome: t.lojaId ? lojaNome : null,
    padrao: t.padrao,
    ativo: t.ativo,
    versao: t.versao,
  };
}

async function detalhe(db: DbEmpresa, id: string): Promise<TemplateDocumentoDetalhe | null> {
  const autor = alias(usuarios, 'autor');
  const [r] = await db
    .select({ t: templatesDocumentos, lojaNome: lojas.nome, autorNome: autor.nome })
    .from(templatesDocumentos)
    .leftJoin(lojas, eq(lojas.id, templatesDocumentos.lojaId))
    .leftJoin(autor, eq(autor.id, templatesDocumentos.atualizadoPorId))
    .where(and(eq(templatesDocumentos.id, id), isNull(templatesDocumentos.excluidoEm)));
  if (!r) return null;
  return {
    ...resumo(r.t, r.lojaNome),
    ...metadados(r.t, r.autorNome),
    assunto: r.t.assunto,
    conteudo: r.t.conteudo,
  };
}

/**
 * `empresa.*`, `loja.*` e `configuracao.vendas.*` formatados para o template (as chaves do `VARIAVEIS_BASE_TEMPLATE`
 * do shared, todas: o tipo obriga); `null` com a loja inexistente.
 */
async function valoresBase(
  db: DbEmpresa,
  lojaId: string,
): Promise<{ valores: Record<VariavelBaseTemplate, string | null>; fuso: string } | null> {
  const [l] = await db
    .select({ l: lojas, municipio: municipios.nome })
    .from(lojas)
    .leftJoin(municipios, eq(municipios.codigoIbge, lojas.municipioIbge))
    .where(and(eq(lojas.id, lojaId), isNull(lojas.excluidoEm)));
  if (!l) return null;
  const [e] = await db.select().from(empresa).limit(1);
  const cfg = await lerConfiguracoes(db, CHAVES_DOS_TEMPLATES, lojaId);
  const endereco = [
    `${l.l.logradouro}, ${l.l.numero}${l.l.complemento ? ` ${l.l.complemento}` : ''}`,
    l.l.bairro,
    l.municipio ? `${l.municipio}/${l.l.uf}` : l.l.uf,
  ].join(' - ');
  return {
    fuso: l.l.fusoHorario,
    valores: {
      'empresa.razao_social': e?.razaoSocial ?? null,
      'empresa.nome_fantasia': e?.nomeFantasia ?? e?.razaoSocial ?? null,
      'empresa.cnpj': e ? formatarCpfCnpj(e.cnpj) : null,
      'empresa.telefone': e?.telefone ?? null,
      'empresa.email': e?.email ?? null,
      'loja.nome': l.l.nome,
      'loja.nome_fantasia': l.l.nomeFantasia,
      'loja.razao_social': l.l.razaoSocial,
      'loja.cnpj': formatarCpfCnpj(l.l.cnpj),
      'loja.ie': l.l.ie,
      'loja.endereco': endereco,
      'loja.telefone': l.l.telefone ?? l.l.celular,
      'loja.frase_rodape_cupom': l.l.fraseRodapeCupom,
      'configuracao.vendas.titulo_recibo': textoOuNulo(cfg.get('vendas.titulo_recibo')),
      'configuracao.vendas.vale_rodape': textoOuNulo(cfg.get('vendas.vale_rodape')),
      'configuracao.vendas.vale_frase_bloqueio': textoOuNulo(cfg.get('vendas.vale_frase_bloqueio')),
    },
  };
}
