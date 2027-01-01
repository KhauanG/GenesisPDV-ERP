import { Body, Controller, Get, HttpCode, Inject, Post, Put, Query } from '@nestjs/common';
import {
  CHAVE_CONTA_DESTINO_SANGRIA,
  CHAVE_INTEGRACAO_LIGADA,
  CHAVES_CONGELADAS_INTEGRACAO,
  CODIGO_CHAVE_CONGELADA,
  CODIGO_INTEGRACAO_NAO_DESLIGA,
  CONFIGURACOES,
  CONFIGURACOES_POR_CHAVE,
  GRUPOS_CONFIGURACAO,
  GRUPOS_CONFIGURACAO_FISCAIS,
  gravarAtalhosSchema,
  gravarConfiguracoesSchema,
  grupoDaChave,
  consultaTerminaisDesatualizadosSchema,
  validarValorConfiguracao,
  valorGravadoValido,
  VERSAO_PDV_GUARDA_VARIACOES,
  type AtalhoPdv,
  type ContaCorrenteConfiguracao,
  type RespostaTerminaisDesatualizados,
  type RespostaTerminaisSemGuardaVariacoes,
  type ValorConfiguracao,
  CHAVE_BALANCA_TAMANHO_CODIGO,
  CHAVE_BALANCA_TAMANHO_VALOR,
  layoutBalancaCabe,
  MENSAGEM_LAYOUT_BALANCA,
  pluMaximo,
} from '@genesis/shared';
import { and, asc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { SessaoErp } from '../auth/auth.service.js';
import { Permissao } from '../autorizacao/decorators.js';
import { garantirLoja, lojaPermitida } from '../autorizacao/lojas.js';
import { ErroApi } from '../comum/erros.js';
import { origemDaRequisicao, Req, Sessao, type RequisicaoGenesis } from '../comum/requisicao.js';
import { SERVICOS } from '../comum/tokens-nest.js';
import { validar } from '../comum/zod.js';
import {
  atalhosPdv,
  configuracoes,
  contasCorrentes,
  lojas,
  terminais,
} from '../database/empresa/schema/index.js';
import { CHAVES_SENHA_CLIENTE_PDV, pessoaRelevante } from '../sync/fluxos.js';
import { tocar } from '../sync/toque.js';
import { ATALHOS_PDV_PADRAO } from '../database/seed/dados/tabelas-md.js';
import type { Servicos } from '../servicos.js';
import type { DbEmpresa } from '../tenancy/tenancy.js';
import { lerConfiguracao, layoutsBalancaEmVigor, valorJson } from './valores.js';
import {
  abaixoDaVersao,
  chaveComDesatualizados,
  conferirTravaVersao,
  terminaisAtivos,
} from './versao-pdv.js';

const LOCALIZACAO = 'Cadastros › Configurações';

const consultaSchema = z.object({
  grupos: z
    .string()
    .optional()
    .transform((v) => (v ? v.split(',').filter(Boolean) : [...GRUPOS_CONFIGURACAO]))
    .pipe(z.array(z.enum(GRUPOS_CONFIGURACAO))),
  lojaId: z.uuid().optional(),
});

const iguais = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Configurações (ERP 9.0, 9.1, 9.3.1, 9.9) e a tabela de atalhos do PDV. Só existem linhas para valores diferentes do
 * padrão; "voltar ao padrão"/"herdar" exclui a linha logicamente (a exclusão desce ao PDV como tombstone).
 */
@Controller()
export class ConfiguracoesController {
  constructor(@Inject(SERVICOS) private readonly s: Servicos) {}

  @Permissao('configuracoes.ver')
  @Get('configuracoes')
  async listar(@Query() query: unknown, @Sessao() sessao: SessaoErp): Promise<ValorConfiguracao[]> {
    const q = validar(consultaSchema, query);
    if (q.lojaId) garantirLoja(sessao, q.lojaId);
    const defs = CONFIGURACOES.filter(
      (c) => (q.grupos as string[]).includes(grupoDaChave(c.chave)) && (!q.lojaId || c.loja),
    );
    const chaves = defs.map((d) => d.chave);
    return this.s.tenancy.cx().consulta(async (db) => {
      const linhas = chaves.length
        ? await db
            .select({
              chave: configuracoes.chave,
              escopo: configuracoes.escopo,
              lojaId: configuracoes.lojaId,
              valor: valorJson,
            })
            .from(configuracoes)
            .leftJoin(lojas, eq(lojas.id, configuracoes.lojaId))
            .where(
              and(
                inArray(configuracoes.chave, chaves),
                isNull(configuracoes.excluidoEm),
                or(eq(configuracoes.escopo, 'empresa'), isNull(lojas.excluidoEm)),
              ),
            )
        : [];
      return defs.map((d) => {
        const empresaGravada = linhas.find((l) => l.chave === d.chave && l.escopo === 'empresa');
        const lojaGravada = q.lojaId
          ? linhas.find((l) => l.chave === d.chave && l.escopo === 'loja' && l.lojaId === q.lojaId)
          : undefined;
        // F3-B12: o gravado que saiu da faixa do catálogo não vale (cai no nível seguinte) e volta à parte, para o aviso.
        const valida = (l: typeof empresaGravada) =>
          l && valorGravadoValido(d.chave, l.valor) ? l : undefined;
        const empresa = valida(empresaGravada);
        const loja = valida(lojaGravada);
        const foraDaFaixa = {
          ...(empresaGravada && !empresa ? { empresa: empresaGravada.valor } : {}),
          ...(lojaGravada && !loja ? { loja: lojaGravada.valor } : {}),
        };
        const mascarar = (v: unknown) => (d.segredo && v !== undefined ? '***' : v);
        return {
          chave: d.chave,
          valor: mascarar(loja ? loja.valor : empresa ? empresa.valor : d.padrao),
          padrao: d.padrao,
          ...(empresa ? { valorEmpresa: mascarar(empresa.valor) } : {}),
          ...(loja ? { valorLoja: mascarar(loja.valor) } : {}),
          loja: d.loja,
          pdv: d.pdv,
          segredo: !!d.segredo,
          lojasSobrepondo: linhas.filter((l) => l.chave === d.chave && l.escopo === 'loja').length,
          ...(Object.keys(foraDaFaixa).length && !d.segredo ? { foraDaFaixa } : {}),
        };
      });
    });
  }

  @Permissao('configuracoes.editar')
  @Put('configuracoes')
  async gravar(
    @Body() corpo: unknown,
    @Sessao() sessao: SessaoErp,
    @Req() req: RequisicaoGenesis,
  ): Promise<ValorConfiguracao[]> {
    const { lojaId, valores } = validar(gravarConfiguracoesSchema, corpo);
    if (lojaId) garantirLoja(sessao, lojaId);
    const campos: Record<string, string[]> = {};
    for (const [chave, valor] of Object.entries(valores)) {
      const def = CONFIGURACOES_POR_CHAVE.get(chave);
      const erro = validarValorConfiguracao(chave, valor);
      if (erro) campos[chave] = [erro];
      else if (lojaId && !def!.loja) campos[chave] = ['Esta configuração não aceita valor por loja'];
      else if (def!.segredo) campos[chave] = ['Segredos têm rota própria'];
    }
    if (Object.keys(campos).length)
      throw new ErroApi('VALIDACAO', 'Verifique os campos destacados.', { campos });
    const fiscais = Object.keys(valores).filter((c) => GRUPOS_CONFIGURACAO_FISCAIS.includes(grupoDaChave(c)));
    if (fiscais.length && !sessao.permissoes.has('configuracoes.editar_fiscal')) {
      throw new ErroApi(
        'SEM_PERMISSAO',
        'Alterar configurações fiscais exige "Configurações: Editar fiscal e tributação".',
        {
          detalhes: { permissoes: ['configuracoes.editar_fiscal'], chaves: fiscais },
        },
      );
    }
    // F4-B15b (F4-Q6 = D299): ligar a integração automática do financeiro cria as contas a receber das vendas daqui em
    // diante, então pede também "Contas a receber: Criar" (além do `configuracoes.editar` da rota). Desligar depois de
    // ligada é recusado na transação, com o valor gravado relido (`INTEGRACAO_NAO_DESLIGA`).
    if (valores[CHAVE_INTEGRACAO_LIGADA] === true && !sessao.permissoes.has('contas_receber.criar'))
      throw new ErroApi(
        'SEM_PERMISSAO',
        'Ligar a integração automática do financeiro exige também "Contas a receber: Criar".',
        { detalhes: { permissoes: ['contas_receber.criar'], chaves: [CHAVE_INTEGRACAO_LIGADA] } },
      );
    // F4-B6: o id da conta de destino da sangria vai em minúsculas (a exclusão da conta corrente o procura por texto).
    const destinoSangria = valores[CHAVE_CONTA_DESTINO_SANGRIA];
    if (typeof destinoSangria === 'string')
      valores[CHAVE_CONTA_DESTINO_SANGRIA] = destinoSangria.toLowerCase();
    let atalhoOcupado: AtalhoOcupado | null = null;
    await this.s.tenancy.cx().transacao(
      async (tx) => {
        if (lojaId) {
          const [l] = await tx
            .select({ id: lojas.id })
            .from(lojas)
            .where(and(eq(lojas.id, lojaId), isNull(lojas.excluidoEm)));
          if (!l) throw ErroApi.naoEncontrado('Loja não encontrada.');
        }
        // F3-B12: a chave que muda o preço ou o pagamento só liga com os caixas na versão que a entende.
        await conferirTravaVersao(tx, sessao, lojaId, valores);
        if (CHAVE_CONTA_DESTINO_SANGRIA in valores)
          await conferirContaDestinoSangria(tx, sessao, lojaId, valores[CHAVE_CONTA_DESTINO_SANGRIA]);
        const antes: Record<string, unknown> = {};
        const depois: Record<string, unknown> = {};
        for (const [chave, valor] of Object.entries(valores)) {
          const def = CONFIGURACOES_POR_CHAVE.get(chave)!;
          const [linha] = await tx
            .select({ id: configuracoes.id, valor: valorJson })
            .from(configuracoes)
            .where(
              and(
                eq(configuracoes.chave, chave),
                eq(configuracoes.escopo, lojaId ? 'loja' : 'empresa'),
                lojaId ? eq(configuracoes.lojaId, lojaId) : isNull(configuracoes.lojaId),
                isNull(configuracoes.excluidoEm),
              ),
            )
            .for('update');
          // Empresa: só grava o que difere do padrão. Loja: "Personalizar" grava mesmo igual (fica fixo na loja).
          const remover = valor === null || (!lojaId && iguais(valor, def.padrao));
          const anterior = linha ? linha.valor : undefined;
          if (remover) {
            if (linha) {
              await tx
                .update(configuracoes)
                .set({ excluidoEm: new Date(), atualizadoPorId: sessao.usuarioId })
                .where(eq(configuracoes.id, linha.id));
            }
          } else if (linha) {
            if (!iguais(linha.valor, valor)) {
              await tx
                .update(configuracoes)
                .set({ valor, atualizadoPorId: sessao.usuarioId })
                .where(eq(configuracoes.id, linha.id));
            }
          } else {
            await tx.insert(configuracoes).values({
              escopo: lojaId ? 'loja' : 'empresa',
              lojaId,
              chave,
              valor,
              criadoPorId: sessao.usuarioId,
              atualizadoPorId: sessao.usuarioId,
            });
          }
          const novo = remover ? undefined : valor;
          if (!iguais(anterior, novo)) {
            antes[chave] = anterior ?? null;
            depois[chave] = novo ?? null;
          }
        }
        // F4-B15b (F4-Q6 = D299): a integração ligada não se desliga (o financeiro das vendas de depois já foi gerado, e
        // o retroativo conta com ela). Regravar `true` passa (nada muda).
        if (CHAVE_INTEGRACAO_LIGADA in depois && antes[CHAVE_INTEGRACAO_LIGADA] === true)
          throw new ErroApi(
            'REGRA_NEGOCIO',
            'A integração automática do financeiro não se desliga depois de ligada.',
            {
              campos: { [CHAVE_INTEGRACAO_LIGADA]: ['Não se desliga depois de ligada'] },
              detalhes: { codigo: CODIGO_INTEGRACAO_NAO_DESLIGA },
            },
          );
        // F4-B6 (Padrões do plano da Fase 4, "Chaves congeladas"): com a integração ligada, as chaves que o retroativo e
        // o "conferir" usam para refazer o financeiro não mudam mais. Regravar o mesmo valor passa (nada muda).
        const congeladas = CHAVES_CONGELADAS_INTEGRACAO.filter((c) => c in depois);
        if (congeladas.length && (await lerConfiguracao<unknown>(tx, CHAVE_INTEGRACAO_LIGADA)) === true) {
          const mensagem = 'Fixa desde que a integração automática do financeiro foi ligada';
          throw new ErroApi(
            'REGRA_NEGOCIO',
            'Estas configurações ficam fixas depois de ligada a integração automática do financeiro: o financeiro do passado é refeito com elas.',
            {
              campos: Object.fromEntries(congeladas.map((c) => [c, [mensagem]])),
              detalhes: { codigo: CODIGO_CHAVE_CONGELADA, chaves: congeladas },
            },
          );
        }
        // F3-B63 (PDV 24.1): o F9 (`pedidos_orcamentos`) nasce desligado na tabela de atalhos; ligar "Orçamento no PDV",
        // na empresa ou numa loja, liga a linha da empresa na mesma transação (a loja sem a chave continua bipando: o
        // caixa exige a chave e o recurso da onda). Tecla já ocupada: a chave grava e a linha não, e a resposta diz
        // isso (`atalhoOcupado` na chave; F3-B74, decisão 299): o ERP avisa com o botão para a tabela de atalhos.
        if (depois[CHAVE_ORCAMENTO_PDV] === true)
          atalhoOcupado = await ligarAtalhoOrcamento(tx, sessao, (d) =>
            this.s.auditoria.registrar(tx, origemDaRequisicao(req), d),
          );
        // F3-B21 (PDV 10.6; 10.10, regra 4): o layout da etiqueta de balança em vigor na empresa e em cada loja tem de
        // caber nos 13 dígitos do EAN, e o menor código em vigor tem de comportar os PLUs já cadastrados.
        await conferirLayoutBalanca(tx, valores);
        // `pessoas.senha_hash` desce conforme estas chaves (SYNC 4.1): a projeção muda sem que a linha mude, então as
        // pessoas com senha (relevantes para a loja, na chave da loja) ganham versão nova e descem de novo pelo pull
        // normal. Refazer o fluxo não bastaria: a linha voltaria com a mesma versão e o PDV só aplica versão maior.
        if (CHAVES_SENHA_CLIENTE_PDV.some((c) => c in depois)) {
          const [alvo] = await tx
            .select({ id: terminais.id })
            .from(terminais)
            .where(
              and(
                inArray(terminais.status, ['ativo', 'desativando']),
                isNull(terminais.excluidoEm),
                lojaId ? eq(terminais.lojaId, lojaId) : undefined,
              ),
            )
            .limit(1);
          if (alvo) {
            const { rows } = await tx.execute<{ id: string }>(
              sql`select t.id from pessoas t where t.senha_hash is not null${
                lojaId ? sql` and ${pessoaRelevante('id')({ lojaId })}` : sql``
              }`,
            );
            await tocar(
              tx,
              'pessoas',
              'id',
              rows.map((r) => r.id),
            );
          }
        }
        if (Object.keys(depois).length) {
          await this.s.auditoria.registrar(tx, origemDaRequisicao(req), {
            acao: 'editar',
            entidade: 'configuracoes',
            lojaId,
            localizacao: lojaId ? 'Cadastros › Lojas › Parâmetros' : LOCALIZACAO,
            descricao: `${Object.keys(depois).length} configuração(ões) alterada(s)`,
            antes,
            depois,
          });
        }
      },
      { travaVersao: true },
    );
    const grupos = [...new Set(Object.keys(valores).map(grupoDaChave))].join(',');
    const lista = await this.listar({ grupos, ...(lojaId ? { lojaId } : {}) }, sessao);
    const ocupado = atalhoOcupado;
    return ocupado
      ? lista.map((v) => (v.chave === CHAVE_ORCAMENTO_PDV ? { ...v, atalhoOcupado: ocupado } : v))
      : lista;
  }

  /**
   * As contas do seletor "conta corrente" das Configurações (F4-B6; ERP 9.7, 10.3.9): a `financeiro.conta_destino_sangria`
   * de Lojas › Parâmetros (com `lojaId`: as contas da loja e as sem loja) e da aba Financeiro (sem `lojaId`: só as sem
   * loja, que valem em todas as lojas). As sem loja só para quem vê todas as lojas (a mesma visibilidade das contas
   * correntes, ERP 14.7); a "Caixa – loja" fica de fora (a sangria sai dela). Com `configuracoes.ver`: quem configura não
   * precisa ver as contas correntes (só a descrição vem, nunca o saldo).
   */
  @Permissao('configuracoes.ver')
  @Get('configuracoes/contas-correntes')
  async contasCorrentes(
    @Query() query: unknown,
    @Sessao() sessao: SessaoErp,
  ): Promise<ContaCorrenteConfiguracao[]> {
    const { lojaId } = validar(z.object({ lojaId: z.uuid().optional() }), query);
    if (lojaId) garantirLoja(sessao, lojaId);
    if (!lojaId && sessao.lojas !== null) return [];
    return this.s.tenancy.cx().consulta((db) =>
      db
        .select({
          id: contasCorrentes.id,
          descricao: contasCorrentes.descricao,
          lojaId: contasCorrentes.lojaId,
          ativa: contasCorrentes.ativa,
        })
        .from(contasCorrentes)
        .where(
          and(
            isNull(contasCorrentes.excluidoEm),
            lojaId
              ? sessao.lojas === null
                ? or(eq(contasCorrentes.lojaId, lojaId.toLowerCase()), isNull(contasCorrentes.lojaId))
                : eq(contasCorrentes.lojaId, lojaId.toLowerCase())
              : isNull(contasCorrentes.lojaId),
            sql`not starts_with(coalesce(${contasCorrentes.chaveSistema}, ''), 'caixa_loja:')`,
          ),
        )
        .orderBy(sql`lower(${contasCorrentes.descricao})`),
    );
  }

  /**
   * Os terminais ativos com o PDV anterior à guarda das variações (Fase 2, F2-B34; D44): ligar
   * `produtos.variacoes_habilitadas` com eles no ar faz o caixa vender o produto com variações com o preço e o saldo do
   * pai, e a tela de configurações avisa antes de gravar. Abaixo de `VERSAO_PDV_GUARDA_VARIACOES` ou sem versão
   * conhecida (a do último heartbeat, `terminais.versao_app`). Mesma permissão de quem grava a chave. Os detalhes só
   * das lojas permitidas ao usuário (ERP 2.1); como a chave vale para a empresa toda, os caixas antigos das outras
   * lojas entram só na contagem (`outrasLojas`), sem nome de loja, caixa, descrição nem versão. Desde o F3-B12 é o
   * caso particular de `terminais-desatualizados` (a mesma consulta), mantido para o modal "Gravar mesmo assim".
   */
  @Permissao('configuracoes.editar')
  @Get('configuracoes/terminais-sem-guarda-variacoes')
  async terminaisSemGuardaVariacoes(
    @Sessao() sessao: SessaoErp,
  ): Promise<RespostaTerminaisSemGuardaVariacoes> {
    const ativos = await this.s.tenancy.cx().consulta((db) => terminaisAtivos(db));
    const antigos = ativos.filter((t) => abaixoDaVersao(t, VERSAO_PDV_GUARDA_VARIACOES));
    const visiveis = antigos.filter((t) => lojaPermitida(sessao, t.lojaId));
    return {
      versaoMinima: VERSAO_PDV_GUARDA_VARIACOES,
      terminais: visiveis.map(({ lojaId: _lojaId, ...t }) => t),
      outrasLojas: antigos.length - visiveis.length,
    };
  }

  /**
   * "Tem efeito a partir do PDV x.y; N caixas desatualizados" (F3-B12): para cada chave pedida (só as de
   * `VERSAO_PDV_DA_CHAVE`), os terminais ativos abaixo da versão dela. Sem `lojaId`, os de todas as lojas (a chave da
   * empresa vale em todas); com `lojaId` (Lojas › Parâmetros), só os da loja, que tem de ser permitida. Os detalhes só
   * das lojas permitidas, as outras na contagem (decisão 181). `configuracoes.ver`: é a informação que acompanha a
   * chave na tela; mas os detalhes de cada terminal (id, caixa, descrição, versão) são os da listagem de terminais, e
   * só vão a quem tem `terminais.ver` ou `configuracoes.editar` (`veDetalhesTerminais`); os outros recebem a contagem
   * (`semDetalhes`).
   */
  @Permissao('configuracoes.ver')
  @Get('configuracoes/terminais-desatualizados')
  async terminaisDesatualizados(
    @Query() query: unknown,
    @Sessao() sessao: SessaoErp,
  ): Promise<RespostaTerminaisDesatualizados> {
    const q = validar(consultaTerminaisDesatualizadosSchema, query);
    if (q.lojaId) garantirLoja(sessao, q.lojaId);
    const ativos = await this.s.tenancy
      .cx()
      .consulta((db) => terminaisAtivos(db, q.lojaId ? [q.lojaId] : undefined));
    return { chaves: q.chave.map((c) => chaveComDesatualizados(sessao, c, ativos)) };
  }

  /** Tabela de atalhos do PDV da empresa (ERP 9.9; MD 3.10.2, 7.8). */
  @Permissao('configuracoes.ver')
  @Get('atalhos-pdv')
  async atalhos(): Promise<AtalhoPdv[]> {
    return this.s.tenancy.cx().consulta((db) => listarAtalhos(db));
  }

  @Permissao('configuracoes.editar')
  @Put('atalhos-pdv')
  async gravarAtalhos(
    @Body() corpo: unknown,
    @Sessao() sessao: SessaoErp,
    @Req() req: RequisicaoGenesis,
  ): Promise<AtalhoPdv[]> {
    const { itens } = validar(gravarAtalhosSchema, corpo);
    return this.s.tenancy.cx().transacao(
      async (tx) => {
        const atuais = await tx
          .select()
          .from(atalhosPdv)
          .where(and(isNull(atalhosPdv.lojaId), isNull(atalhosPdv.excluidoEm)))
          .for('update');
        const desconhecidas = itens.filter((i) => !atuais.some((a) => a.acao === i.acao)).map((i) => i.acao);
        if (desconhecidas.length) {
          throw new ErroApi('VALIDACAO', 'Ação de atalho desconhecida.', {
            campos: { itens: [`Ações desconhecidas: ${desconhecidas.join(', ')}`] },
          });
        }
        // Teclas habilitadas que ficam de fora da lista continuam valendo: conferir colisão com elas também.
        const fora = atuais.filter((a) => a.habilitado && !itens.some((i) => i.acao === a.acao));
        for (const [i, item] of itens.entries()) {
          const c = fora.find((a) => item.habilitado && a.tecla.toLowerCase() === item.tecla.toLowerCase());
          if (c)
            throw new ErroApi('VALIDACAO', 'Verifique os campos destacados.', {
              campos: { [`itens.${i}.tecla`]: [`Tecla já usada em ${c.acao}`] },
            });
        }
        await aplicarAtalhos(tx, sessao, atuais, itens);
        await this.s.auditoria.registrar(tx, origemDaRequisicao(req), {
          acao: 'editar',
          entidade: 'atalhos_pdv',
          localizacao: 'Cadastros › Configurações › PDV',
          antes: atuais.map(({ acao, tecla, habilitado, ordem }) => ({ acao, tecla, habilitado, ordem })),
          depois: itens,
        });
        return listarAtalhos(tx);
      },
      { travaVersao: true },
    );
  }

  /** "Restaurar padrão" (ERP 9.9): teclas, habilitado e ordem do seed (MD 7.8). */
  @Permissao('configuracoes.editar')
  @Post('atalhos-pdv/restaurar-padrao')
  @HttpCode(200)
  async restaurarAtalhos(@Sessao() sessao: SessaoErp, @Req() req: RequisicaoGenesis): Promise<AtalhoPdv[]> {
    return this.s.tenancy.cx().transacao(
      async (tx) => {
        const atuais = await tx
          .select()
          .from(atalhosPdv)
          .where(and(isNull(atalhosPdv.lojaId), isNull(atalhosPdv.excluidoEm)))
          .for('update');
        const padrao = ATALHOS_PDV_PADRAO.filter((p) => atuais.some((a) => a.acao === p.acao)).map((p) => ({
          acao: p.acao,
          tecla: p.tecla,
          habilitado: p.habilitado,
          ordem: p.ordem,
        }));
        // Ações sem padrão (acrescentadas depois) ficam desabilitadas para não colidir.
        const extras = atuais
          .filter((a) => !padrao.some((p) => p.acao === a.acao))
          .map((a) => ({ acao: a.acao, tecla: a.tecla, habilitado: false, ordem: a.ordem }));
        await aplicarAtalhos(tx, sessao, atuais, [...padrao, ...extras]);
        await this.s.auditoria.registrar(tx, origemDaRequisicao(req), {
          acao: 'editar',
          entidade: 'atalhos_pdv',
          localizacao: 'Cadastros › Configurações › PDV',
          descricao: 'Atalhos restaurados para o padrão',
          antes: atuais.map(({ acao, tecla, habilitado, ordem }) => ({ acao, tecla, habilitado, ordem })),
        });
        return listarAtalhos(tx);
      },
      { travaVersao: true },
    );
  }
}

/** A chave que liga o F9 da empresa (F3-B63). */
const CHAVE_ORCAMENTO_PDV = 'pdv.orcamento_pdv';

/** A ação do F9 (PDV 28.1; `AcoesAtalho.PedidosOrcamentos` no caixa). */
const ACAO_PEDIDOS_ORCAMENTOS = 'pedidos_orcamentos';

/** A tecla do F9 e a ação habilitada que a ocupa (F3-B74; `ValorConfiguracao.atalhoOcupado`). */
type AtalhoOcupado = { tecla: string; acao: string };

/**
 * Liga a linha `pedidos_orcamentos` da empresa (F3-B63; README da API › decisões 292 e 299), com a auditoria em
 * `atalhos_pdv`. Já ligada ou sem a linha: nada muda. Com a tecla dela em uso por outra ação habilitada da empresa
 * (`uq_atalhos_pdv_tecla`) a linha também não muda, e a função devolve a tecla e a ação que a ocupa (F3-B74): a resposta
 * do `PUT` leva isso na chave, e o ERP avisa com o botão para a tabela de atalhos. Desligar a chave não mexe na linha.
 */
async function ligarAtalhoOrcamento(
  tx: DbEmpresa,
  sessao: SessaoErp,
  auditar: (dados: Parameters<Servicos['auditoria']['registrar']>[2]) => Promise<unknown>,
): Promise<AtalhoOcupado | null> {
  const [f9] = await tx
    .select()
    .from(atalhosPdv)
    .where(
      and(
        isNull(atalhosPdv.lojaId),
        eq(atalhosPdv.acao, ACAO_PEDIDOS_ORCAMENTOS),
        isNull(atalhosPdv.excluidoEm),
      ),
    )
    .for('update');
  if (!f9 || f9.habilitado) return null;
  const [ocupada] = await tx
    .select({ acao: atalhosPdv.acao })
    .from(atalhosPdv)
    .where(
      and(
        isNull(atalhosPdv.lojaId),
        isNull(atalhosPdv.excluidoEm),
        eq(atalhosPdv.habilitado, true),
        sql`lower(${atalhosPdv.tecla}) = lower(${f9.tecla})`,
      ),
    )
    .limit(1);
  if (ocupada) return { tecla: f9.tecla, acao: ocupada.acao };
  await tx
    .update(atalhosPdv)
    .set({ habilitado: true, atualizadoPorId: sessao.usuarioId })
    .where(eq(atalhosPdv.id, f9.id));
  await auditar({
    acao: 'editar',
    entidade: 'atalhos_pdv',
    localizacao: 'Cadastros › Configurações › PDV',
    descricao: `Atalho ${f9.tecla} (Pedidos e orçamentos) ligado com "Orçamento no PDV"`,
    antes: [{ acao: f9.acao, tecla: f9.tecla, habilitado: false, ordem: f9.ordem }],
    depois: [{ acao: f9.acao, tecla: f9.tecla, habilitado: true, ordem: f9.ordem }],
  });
  return null;
}

async function listarAtalhos(db: DbEmpresa): Promise<AtalhoPdv[]> {
  return db
    .select({
      id: atalhosPdv.id,
      acao: atalhosPdv.acao,
      tecla: atalhosPdv.tecla,
      habilitado: atalhosPdv.habilitado,
      ordem: atalhosPdv.ordem,
    })
    .from(atalhosPdv)
    .where(and(isNull(atalhosPdv.lojaId), isNull(atalhosPdv.excluidoEm)))
    .orderBy(asc(atalhosPdv.ordem), asc(atalhosPdv.acao));
}

/**
 * Em duas fases para nunca violar `uq_atalhos_pdv_tecla` (tecla única entre habilitados) no meio da troca: primeiro
 * desabilita as linhas que mudam, depois grava os valores finais (já conferidos sem colisão).
 */
async function aplicarAtalhos(
  tx: DbEmpresa,
  sessao: SessaoErp,
  atuais: Array<typeof atalhosPdv.$inferSelect>,
  itens: Array<{ acao: string; tecla: string; habilitado: boolean; ordem: number }>,
): Promise<void> {
  const mudam = itens
    .map((i) => ({ i, a: atuais.find((x) => x.acao === i.acao)! }))
    .filter(({ i, a }) => a.tecla !== i.tecla || a.habilitado !== i.habilitado || a.ordem !== i.ordem);
  const ids = mudam.filter(({ a }) => a.habilitado).map(({ a }) => a.id);
  if (ids.length) await tx.update(atalhosPdv).set({ habilitado: false }).where(inArray(atalhosPdv.id, ids));
  for (const { i, a } of mudam) {
    await tx
      .update(atalhosPdv)
      .set({ tecla: i.tecla, habilitado: i.habilitado, ordem: i.ordem, atualizadoPorId: sessao.usuarioId })
      .where(eq(atalhosPdv.id, a.id));
  }
}

/**
 * A gravação que mexe no layout da etiqueta de balança (PDV 10.6; 10.10, regra 4; F3-B21), já com os valores novos na
 * transação: a combinação código + valor que não cabe nos 13 dígitos do EAN (código 6 + valor 6), na empresa ou no
 * "Personalizar" de uma loja (com a outra chave herdada), é recusada; e o menor tamanho de código em vigor tem de
 * comportar o maior PLU dos produtos vivos (senão o caixa não acharia o produto pela etiqueta).
 */
async function conferirLayoutBalanca(tx: DbEmpresa, valores: Record<string, unknown>): Promise<void> {
  const chaves = [CHAVE_BALANCA_TAMANHO_CODIGO, CHAVE_BALANCA_TAMANHO_VALOR].filter((c) => c in valores);
  if (!chaves.length) return;
  const layouts = await layoutsBalancaEmVigor(tx);
  if (layouts.some((l) => !layoutBalancaCabe(l.codigo, l.valor))) {
    throw new ErroApi('VALIDACAO', MENSAGEM_LAYOUT_BALANCA, {
      campos: Object.fromEntries(chaves.map((c) => [c, [MENSAGEM_LAYOUT_BALANCA]])),
    });
  }
  if (!(CHAVE_BALANCA_TAMANHO_CODIGO in valores)) return;
  const menor = Math.min(...layouts.map((l) => l.codigo));
  const { rows } = await tx.execute<{ plu: number | null }>(
    sql`select max(balanca_plu) as plu from produtos where excluido_em is null`,
  );
  const maior = rows[0]?.plu === null || rows[0]?.plu === undefined ? null : Number(rows[0].plu);
  if (maior !== null && maior > pluMaximo(menor)) {
    const mensagem = `Há produto com PLU ${maior}, que não cabe em ${menor} dígitos: mude o PLU do produto antes`;
    throw new ErroApi('VALIDACAO', mensagem, { campos: { [CHAVE_BALANCA_TAMANHO_CODIGO]: [mensagem] } });
  }
}

/**
 * A conta de destino da sangria (F4-B6; F4-Q3 = D296; ERP 9.7, 14.10): uma conta corrente viva e ativa, da loja do
 * "Personalizar" ou sem loja; na empresa (o valor que as lojas herdam), só sem loja, porque a conta de uma loja seria a
 * de outra loja para todas as demais. Nunca a "Caixa – loja" (a sangria sai dela). A conta sem loja só para quem vê
 * todas as lojas, como nas contas correntes (ERP 14.7); a que o usuário não vê responde como a inexistente. A conta é
 * lida com `for key share`: a exclusão dela (que trava a linha `for update` e confere esta chave) espera esta gravação,
 * ou esta espera a exclusão e a encontra excluída (README da API › decisão 312); a troca de loja e a inativação da conta
 * depois conferem de novo (`conferirDestinoSangria` das contas correntes). `null` sempre passa: na empresa, "nenhuma"
 * (a sangria não lança nada); na loja, "Herdar" (a linha da loja sai e vale a conta da empresa, como em toda chave).
 */
async function conferirContaDestinoSangria(
  tx: DbEmpresa,
  sessao: SessaoErp,
  lojaId: string | null,
  valor: unknown,
): Promise<void> {
  if (typeof valor !== 'string') return;
  const recusar = (mensagem: string): never => {
    throw new ErroApi('VALIDACAO', 'Verifique os campos destacados.', {
      campos: { [CHAVE_CONTA_DESTINO_SANGRIA]: [mensagem] },
    });
  };
  const [conta] = await tx
    .select({
      lojaId: contasCorrentes.lojaId,
      ativa: contasCorrentes.ativa,
      chaveSistema: contasCorrentes.chaveSistema,
    })
    .from(contasCorrentes)
    .where(and(eq(contasCorrentes.id, valor), isNull(contasCorrentes.excluidoEm)))
    .for('key share');
  if (!conta || (conta.lojaId === null ? sessao.lojas !== null : !lojaPermitida(sessao, conta.lojaId)))
    return recusar('Conta corrente não encontrada');
  if (conta.chaveSistema?.startsWith('caixa_loja:'))
    return recusar('A sangria sai da "Caixa – loja": escolha o cofre ou o banco para onde o dinheiro vai');
  if (!lojaId && conta.lojaId !== null)
    return recusar('Na empresa, só uma conta corrente sem loja (a de uma loja vale em Lojas › Parâmetros)');
  if (lojaId && conta.lojaId !== null && conta.lojaId !== lojaId.toLowerCase())
    return recusar('A conta corrente é de outra loja');
  if (!conta.ativa) recusar('A conta corrente está inativa');
}
