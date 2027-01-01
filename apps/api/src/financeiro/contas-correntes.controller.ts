import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Post, Put, Query } from '@nestjs/common';
import {
  alterarContaCorrenteSchema,
  compararCodigosPlano,
  criarContaCorrenteSchema,
  dec,
  decTexto,
  extratoContaCorrenteQuerySchema,
  filtroContasCorrentesSchema,
  lancamentoContaCorrenteSchema,
  limiteDeslocamento,
  transferenciaContaCorrenteSchema,
  type ContaCorrenteDetalhe,
  type ContaCorrenteResumo,
  type CriarContaCorrente,
  type ExtratoContaCorrente,
  type LinhaExtratoContaCorrente,
  type NaturezaMovimentoContaCorrente,
  type OpcoesContaCorrente,
  type OrigemMovimentoContaCorrente,
  type Pagina,
  type ResultadoMovimentoContaCorrente,
  type TipoContaCorrente,
  type TipoPlanoContas,
} from '@genesis/shared';
import { and, asc, count, eq, isNull, ne, sql, type SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { z } from 'zod';
import type { SessaoErp } from '../auth/auth.service.js';
import { Permissao } from '../autorizacao/decorators.js';
import { filtroLojas, lojaPermitida } from '../autorizacao/lojas.js';
import { conflitoVersao, contem, garantirSemConflito, metadados, ordemDaQuery } from '../comum/cadastro.js';
import { ErroApi } from '../comum/erros.js';
import { hojeNaLoja } from '../comum/fuso.js';
import { origemDaRequisicao, Req, Sessao, type RequisicaoGenesis } from '../comum/requisicao.js';
import { SERVICOS } from '../comum/tokens-nest.js';
import { validar } from '../comum/zod.js';
import { bancos, contasCorrentes, lojas, planosContas, usuarios } from '../database/empresa/schema/index.js';
import type { Servicos } from '../servicos.js';
import type { DbEmpresa } from '../tenancy/tenancy.js';
import { LOCALIZACAO_CONTAS_CORRENTES, reais, regraFinanceira, type DepsFinanceiro } from './comum.js';
import { lancarMovimento, recalcularSaldoContaCorrente, transferir } from './contas-correntes.js';

const ENTIDADE = 'contas_correntes';

type LinhaConta = typeof contasCorrentes.$inferSelect;

const colunasOrdenacao = {
  descricao: sql`lower(${contasCorrentes.descricao})`,
  tipo: contasCorrentes.tipo,
  bancoCodigo: contasCorrentes.bancoCodigo,
  saldoAtual: contasCorrentes.saldoAtual,
  lojaNome: sql`lower(${lojas.nome})`,
  ativa: contasCorrentes.ativa,
};

/**
 * A conta corrente é visível ao usuário (ERP 14.7; MD 3.9.2, "restringe a visibilidade"): a de uma loja, para quem tem
 * a loja; a sem loja (o "Caixa interno", o banco da empresa), só para quem tem todas as lojas (`lojas = null`).
 */
const contaVisivel = (sessao: SessaoErp, lojaId: string | null): boolean =>
  lojaId === null ? sessao.lojas === null : lojaPermitida(sessao, lojaId);

/** A descrição da outra conta da transferência que o usuário não vê (o extrato não mostra o id nem o nome dela). */
const CONTA_PAR_SEM_ACESSO = 'outra conta corrente';

/** A movimentação existe (então a conta não se exclui; MD 3.9.3: o movimento é imutável, nada o apaga). */
const sqlComMovimento = (id: SQL | string) =>
  sql<boolean>`exists (select 1 from movimentos_conta_corrente m where m.conta_corrente_id = ${id})`;

/**
 * As linhas vivas de `financeiro.conta_destino_sangria` que apontam a conta (F4-B6; README da API › decisões 312 e
 * 313): a da empresa e as das lojas vivas. O `PUT /configuracoes` não apaga a linha que volta a "Herdar", a "nenhuma"
 * ou ao padrão: preenche o `excluido_em` e deixa o id no `valor`, e a linha "Personalizar" de uma loja excluída fica
 * como estava. Nenhuma das duas é destino de nada (a leitura das configurações também as descarta).
 */
const sqlDestinosSangria = (id: SQL | string) => sql`
  select g.loja_id, l.nome as loja
    from configuracoes g
    left join lojas l on l.id = g.loja_id
   where g.chave = 'financeiro.conta_destino_sangria' and g.valor #>> '{}' = ${id} and g.excluido_em is null
     and (g.escopo = 'empresa' or l.excluido_em is null)`;

/**
 * Contas correntes (Fase 4, F4-B5; ERP 14.7; MD 3.9.2, 3.9.3; README da API › decisão 312): o cadastro, o extrato, o
 * lançamento manual e a transferência. O dinheiro passa pelo núcleo do F4-B3 (`contas-correntes.ts`: o movimento, o
 * saldo na mesma transação e as travas em ordem de id); aqui ficam a visibilidade por loja (a conta de outra loja e a
 * sem loja, para quem não tem todas, dão 403 no detalhe, no extrato, no lançamento e na transferência, e somem da
 * listagem), as regras do cadastro (descrição única, banco fora do caixa, excluir só sem movimento, inativar com saldo
 * pede confirmação) e as da conta de sistema (o "Caixa interno" e a "Caixa – loja" não se excluem, não se inativam e
 * não mudam de tipo nem de loja: a integração das vendas lança nelas). As contas correntes não descem ao caixa
 * (`fn_versao_local`): nada aqui pede a 7300001.
 */
@Controller('contas-correntes')
export class ContasCorrentesController {
  constructor(@Inject(SERVICOS) private readonly s: Servicos) {}

  @Permissao('contas_correntes.ver')
  @Get()
  async listar(@Query() query: unknown, @Sessao() sessao: SessaoErp): Promise<Pagina<ContaCorrenteResumo>> {
    const q = validar(filtroContasCorrentesSchema, query);
    const { limite, deslocamento } = limiteDeslocamento(q);
    const busca = contem(q.descricao);
    const onde = and(
      isNull(contasCorrentes.excluidoEm),
      // Sem todas as lojas, só as das lojas permitidas: a sem loja fica de fora (o `in` não pega o nulo).
      filtroLojas(sessao, contasCorrentes.lojaId),
      q.tipo ? eq(contasCorrentes.tipo, q.tipo) : undefined,
      q.lojaId ? eq(contasCorrentes.lojaId, q.lojaId) : undefined,
      q.situacao === 'ativos'
        ? eq(contasCorrentes.ativa, true)
        : q.situacao === 'inativos'
          ? eq(contasCorrentes.ativa, false)
          : undefined,
      busca ? sql`fn_unaccent(${contasCorrentes.descricao}) ilike fn_unaccent(${busca})` : undefined,
      // A loja de treino fica de fora por padrão (plano › Padrões); a escolhida no filtro aparece mesmo sendo de treino.
      q.lojaId || q.treino === 'incluir'
        ? undefined
        : q.treino === 'somente'
          ? sql`coalesce(${lojas.treino}, false)`
          : sql`not coalesce(${lojas.treino}, false)`,
    );
    return this.s.tenancy.cx().consulta(async (db) => {
      const itens = await db
        .select({
          id: contasCorrentes.id,
          descricao: contasCorrentes.descricao,
          tipo: contasCorrentes.tipo,
          bancoCodigo: contasCorrentes.bancoCodigo,
          bancoNome: sql<string | null>`coalesce(${bancos.nomeCurto}, ${bancos.nome})`,
          saldoAtual: contasCorrentes.saldoAtual,
          lojaId: contasCorrentes.lojaId,
          lojaNome: lojas.nome,
          ativa: contasCorrentes.ativa,
          chaveSistema: contasCorrentes.chaveSistema,
          versao: contasCorrentes.versao,
        })
        .from(contasCorrentes)
        .leftJoin(lojas, eq(lojas.id, contasCorrentes.lojaId))
        .leftJoin(bancos, eq(bancos.codigo, contasCorrentes.bancoCodigo))
        .where(onde)
        .orderBy(...ordemDaQuery(q, colunasOrdenacao, 'descricao:asc', contasCorrentes.id))
        .limit(limite)
        .offset(deslocamento);
      const [total] = await db
        .select({ n: count() })
        .from(contasCorrentes)
        .leftJoin(lojas, eq(lojas.id, contasCorrentes.lojaId))
        .where(onde);
      return {
        itens: itens.map((i) => ({
          ...i,
          tipo: i.tipo as TipoContaCorrente,
          saldoAtual: decTexto(i.saldoAtual, 2),
        })),
        total: total?.n ?? 0,
        pagina: q.pagina,
        tamanho: q.tamanho,
      };
    });
  }

  /**
   * As opções do formulário e dos modais: a tabela de bancos (os de destaque primeiro, depois pelo código), as contas
   * ativas que o usuário vê (o destino da transferência, com a loja de treino junto: quem transfere escolhe a conta) e
   * os planos analíticos ativos do lançamento manual (na ordem dos códigos, como a árvore) com as lojas em que valem
   * (`planos_contas_lojas`, vazio = todas: a tela oferece só os da loja da conta, e o lançamento confere de novo). Quem
   * não tem todas as lojas não recebe o plano restrito só às lojas dos outros.
   */
  @Permissao('contas_correntes.ver')
  @Get('opcoes')
  async opcoes(@Sessao() sessao: SessaoErp): Promise<OpcoesContaCorrente> {
    return this.s.tenancy.cx().consulta(async (db) => {
      const lista = await db
        .select({
          codigo: bancos.codigo,
          nome: bancos.nome,
          nomeCurto: bancos.nomeCurto,
          destaque: bancos.destaque,
        })
        .from(bancos)
        .where(and(eq(bancos.ativo, true), isNull(bancos.excluidoEm)))
        .orderBy(sql`${bancos.destaque} asc nulls last`, asc(bancos.codigo));
      const contas = await db
        .select({
          id: contasCorrentes.id,
          descricao: contasCorrentes.descricao,
          lojaId: contasCorrentes.lojaId,
          tipo: contasCorrentes.tipo,
        })
        .from(contasCorrentes)
        .where(
          and(
            isNull(contasCorrentes.excluidoEm),
            eq(contasCorrentes.ativa, true),
            filtroLojas(sessao, contasCorrentes.lojaId),
          ),
        )
        .orderBy(sql`lower(${contasCorrentes.descricao})`);
      const planos = await db
        .select({
          id: planosContas.id,
          codigo: planosContas.codigo,
          nome: planosContas.nome,
          tipo: planosContas.tipo,
          // As lojas vivas do vínculo (a loja excluída não conta, como no plano de contas). Qualificado à mão: sem
          // junção, o Drizzle escreve `"id"`, que na subconsulta seria o do vínculo.
          lojaIds: sql<string[]>`coalesce((select array_agg(pl.loja_id::text order by pl.loja_id)
            from planos_contas_lojas pl join lojas lj on lj.id = pl.loja_id and lj.excluido_em is null
           where pl.plano_contas_id = ${sql.raw('planos_contas.id')} and pl.excluido_em is null), '{}')`,
        })
        .from(planosContas)
        .where(
          and(
            isNull(planosContas.excluidoEm),
            eq(planosContas.ativo, true),
            eq(planosContas.natureza, 'analitica'),
          ),
        );
      planos.sort((a, b) => compararCodigosPlano(a.codigo, b.codigo));
      return {
        bancos: lista,
        contas: contas.map((c) => ({ ...c, tipo: c.tipo as TipoContaCorrente })),
        planos: planos
          .filter((p) => !p.lojaIds.length || p.lojaIds.some((l) => lojaPermitida(sessao, l)))
          .map((p) => ({ ...p, tipo: p.tipo as TipoPlanoContas })),
      };
    });
  }

  @Permissao('contas_correntes.ver')
  @Get(':id')
  async obter(@Param('id') idBruto: string, @Sessao() sessao: SessaoErp): Promise<ContaCorrenteDetalhe> {
    const id = validar(z.uuid(), idBruto).toLowerCase();
    return this.s.tenancy.cx().consulta(async (db) => {
      await ler(db, id, sessao);
      return (await detalhe(db, id))!;
    });
  }

  @Permissao('contas_correntes.criar')
  @Post()
  @HttpCode(201)
  async criar(
    @Body() corpo: unknown,
    @Sessao() sessao: SessaoErp,
    @Req() req: RequisicaoGenesis,
  ): Promise<ContaCorrenteDetalhe> {
    const dados = validar(criarContaCorrenteSchema, corpo);
    garantirLojaDaConta(sessao, dados.lojaId);
    const id = await this.s.tenancy.cx().transacao(async (tx) => {
      await validarReferencias(tx, dados, null);
      const [c] = await tx
        .insert(contasCorrentes)
        .values({
          ...camposGravados(dados),
          // Sem movimento, o saldo atual é o inicial (`saldo_inicial + Σ movimentos com data ≥ data_saldo`).
          saldoAtual: dados.saldoInicial,
          criadoPorId: sessao.usuarioId,
          atualizadoPorId: sessao.usuarioId,
        })
        .returning();
      await this.s.auditoria.registrar(tx, origemDaRequisicao(req), {
        acao: 'criar',
        entidade: ENTIDADE,
        registroId: c!.id,
        lojaId: c!.lojaId,
        localizacao: LOCALIZACAO_CONTAS_CORRENTES,
        depois: c,
      });
      return c!.id;
    });
    return (await this.s.tenancy.cx().consulta((db) => detalhe(db, id)))!;
  }

  @Permissao('contas_correntes.editar')
  @Put(':id')
  async alterar(
    @Param('id') idBruto: string,
    @Body() corpo: unknown,
    @Sessao() sessao: SessaoErp,
    @Req() req: RequisicaoGenesis,
  ): Promise<ContaCorrenteDetalhe> {
    const id = validar(z.uuid(), idBruto).toLowerCase();
    const { versao, confirmarInativacao, ...dados } = validar(alterarContaCorrenteSchema, corpo);
    await this.s.tenancy.cx().transacao(async (tx) => {
      const antes = await travar(tx, id, sessao);
      if (antes.versao !== versao) await conflitoVersao(tx, antes);
      if (dados.lojaId !== antes.lojaId) garantirLojaDaConta(sessao, dados.lojaId);
      if (antes.chaveSistema) {
        // A conta das automações (o "Caixa interno", a "Caixa – loja"): a integração lança nela pela chave.
        const campos: Record<string, string[]> = {};
        if (dados.tipo !== antes.tipo) campos.tipo = ['Conta do sistema: o tipo não muda'];
        if (dados.lojaId !== antes.lojaId) campos.lojaId = ['Conta do sistema: a loja não muda'];
        if (!dados.ativa) campos.ativa = ['Conta do sistema: não se inativa'];
        if (Object.keys(campos).length)
          throw new ErroApi(
            'REGRA_NEGOCIO',
            'Esta conta é usada pelas automações do sistema: só a descrição, os dados do banco e o saldo inicial mudam.',
            { campos },
          );
      }
      await validarReferencias(tx, dados, antes);
      await conferirDestinoSangria(tx, id, antes, dados);
      const mudaSaldo =
        !dec(dados.saldoInicial).eq(dec(antes.saldoInicial)) || dados.dataSaldo !== antes.dataSaldo;
      if (antes.ativa && !dados.ativa && !confirmarInativacao) {
        // O saldo pela regra com o saldo inicial e a data do saldo que chegam agora (o que ficaria gravado).
        const saldo = await saldoComInicial(tx, id, dados.saldoInicial, dados.dataSaldo);
        if (!dec(saldo).eq(0))
          throw regraFinanceira(
            'CONFIRMAR_INATIVACAO',
            `A conta tem saldo de ${reais(saldo)}: confirme para inativar mesmo assim.`,
            { saldo },
          );
      }
      const [depois] = await tx
        .update(contasCorrentes)
        .set({ ...camposGravados(dados), atualizadoPorId: sessao.usuarioId })
        .where(and(eq(contasCorrentes.id, id), eq(contasCorrentes.versao, versao)))
        .returning();
      if (!depois) await conflitoVersao(tx, antes);
      // O saldo inicial ou a data do saldo mudaram: refaz o saldo atual inteiro (os movimentos antes da data nova saem).
      if (mudaSaldo) await recalcularSaldoContaCorrente(tx, id);
      const [final] = await tx.select().from(contasCorrentes).where(eq(contasCorrentes.id, id));
      await this.s.auditoria.registrar(tx, origemDaRequisicao(req), {
        acao: 'editar',
        entidade: ENTIDADE,
        registroId: id,
        lojaId: final!.lojaId,
        localizacao: LOCALIZACAO_CONTAS_CORRENTES,
        antes,
        depois: final,
      });
    });
    return (await this.s.tenancy.cx().consulta((db) => detalhe(db, id)))!;
  }

  @Permissao('contas_correntes.excluir')
  @Delete(':id')
  @HttpCode(204)
  async excluir(
    @Param('id') idBruto: string,
    @Sessao() sessao: SessaoErp,
    @Req() req: RequisicaoGenesis,
  ): Promise<void> {
    const id = validar(z.uuid(), idBruto).toLowerCase();
    await this.s.tenancy.cx().transacao(async (tx) => {
      const antes = await travar(tx, id, sessao);
      if (antes.chaveSistema)
        throw new ErroApi(
          'REGRA_NEGOCIO',
          'Esta conta é usada pelas automações do sistema e não pode ser excluída.',
        );
      const { rows } = await tx.execute<{
        movimento: boolean;
        formas: string[];
        contas: number;
        sangria: boolean;
      }>(sql`
        select ${sqlComMovimento(id)} as movimento,
               coalesce((select array_agg(f.descricao order by f.descricao) from formas_pagamento f
                          where f.conta_corrente_id = ${id} and f.excluido_em is null), '{}') as formas,
               (select count(*) from contas_financeiras c
                 where c.conta_corrente_prevista_id = ${id} and c.excluido_em is null)::int as contas,
               exists (${sqlDestinosSangria(id)}) as sangria`);
      const uso = rows[0]!;
      if (uso.movimento)
        throw new ErroApi(
          'REGRA_NEGOCIO',
          'A conta tem movimentos: inative em vez de excluir (o extrato continua guardado).',
        );
      if (uso.formas.length)
        throw new ErroApi(
          'REGRA_NEGOCIO',
          `A conta é o destino das formas de pagamento ${uso.formas.join(', ')}: troque a conta delas antes.`,
        );
      // O destino da sangria (Configurações › Financeiro, da empresa ou de uma loja) deixaria de existir.
      if (uso.sangria)
        throw new ErroApi(
          'REGRA_NEGOCIO',
          'A conta é o destino da sangria nas Configurações (Financeiro): troque a conta lá antes.',
        );
      if (uso.contas > 0)
        throw new ErroApi(
          'REGRA_NEGOCIO',
          'Há contas a pagar ou a receber previstas para esta conta corrente: inative em vez de excluir.',
        );
      await tx
        .update(contasCorrentes)
        .set({ excluidoEm: new Date(), atualizadoPorId: sessao.usuarioId })
        .where(eq(contasCorrentes.id, id));
      await this.s.auditoria.registrar(tx, origemDaRequisicao(req), {
        acao: 'excluir',
        entidade: ENTIDADE,
        registroId: id,
        lojaId: antes.lojaId,
        localizacao: LOCALIZACAO_CONTAS_CORRENTES,
        antes,
      });
    });
  }

  /**
   * O extrato do período (ERP 14.7, aba Extrato): o saldo anterior (o inicial mais os movimentos da data do saldo até a
   * véspera do início), as linhas em ordem de data e de gravação com o saldo corrido, e as anteriores à data do saldo
   * marcadas (`foraDoSaldo`, sem saldo: aparecem, mas não contam).
   */
  @Permissao('contas_correntes.ver')
  @Get(':id/extrato')
  async extrato(
    @Param('id') idBruto: string,
    @Query() query: unknown,
    @Sessao() sessao: SessaoErp,
  ): Promise<ExtratoContaCorrente> {
    const id = validar(z.uuid(), idBruto).toLowerCase();
    const q = validar(extratoContaCorrenteQuerySchema, query);
    return this.s.tenancy.cx().consulta(async (db) => {
      // Três leituras em `read committed`: um lançamento gravado no meio pode entrar no `saldoAtual` e ainda não nas
      // linhas (a tela relê o extrato depois de cada lançamento); o saldo do período vem só das linhas e do anterior.
      const conta = await ler(db, id, sessao);
      const { rows } = await db.execute<LinhaBruta>(sql`
        select m.id, m.data_movimento::text as data, m.descricao, m.natureza, m.valor::text as valor, m.origem,
               m.origem_id, m.plano_contas_id, p.codigo as plano_codigo, p.nome as plano_nome,
               (m.data_movimento < c.data_saldo) as fora_do_saldo,
               par.conta_corrente_id as conta_par_id, cpar.descricao as conta_par_descricao,
               cpar.loja_id as conta_par_loja_id,
               cf.id as conta_financeira_id, cf.tipo as conta_financeira_tipo,
               coalesce(mc.sessao_caixa_id, case when cf.origem = 'sessao_caixa' then cf.origem_id end,
                        fq.sessao_caixa_id) as sessao_caixa_id,
               u.nome as usuario_nome
          from movimentos_conta_corrente m
          join contas_correntes c on c.id = m.conta_corrente_id
          left join planos_contas p on p.id = m.plano_contas_id
          left join movimentos_conta_corrente par
                 on m.origem in ('transferencia', 'sangria', 'reforco', 'abertura')
                and (par.id = m.transferencia_par_id or par.transferencia_par_id = m.id)
          left join contas_correntes cpar on cpar.id = par.conta_corrente_id
          left join baixas_financeiras b on m.origem in ('baixa', 'estorno') and b.id = m.origem_id
          left join parcelas_financeiras pf on pf.id = b.parcela_id
          left join contas_financeiras cf on cf.id = pf.conta_id
          left join fechamentos_caixa fq on cf.origem = 'fechamento_caixa' and fq.id = cf.origem_id
          left join movimentos_caixa mc on m.origem in ('sangria', 'reforco', 'abertura') and mc.id = m.origem_id
          left join usuarios u on u.id = m.usuario_id
         where m.conta_corrente_id = ${id} and m.data_movimento between ${q.inicio}::date and ${q.fim}::date
         order by m.data_movimento, m.criado_em, m.id`);
      const { rows: anterior } = await db.execute<{ soma: string }>(sql`
        select coalesce(sum(case when natureza = 'entrada' then valor else -valor end), 0)::text as soma
          from movimentos_conta_corrente
         where conta_corrente_id = ${id} and data_movimento >= ${conta.dataSaldo}::date
           and data_movimento < ${q.inicio}::date`);
      const saldoAnterior = dec(conta.saldoInicial).plus(dec(anterior[0]!.soma));
      let saldo = saldoAnterior;
      let entradas = dec(0);
      let saidas = dec(0);
      const linhas: LinhaExtratoContaCorrente[] = rows.map((r) => {
        const valor = r.natureza === 'entrada' ? dec(r.valor) : dec(r.valor).neg();
        // A outra conta da transferência que o usuário não vê (de outra loja, ou sem loja para quem não tem todas):
        // nem o id nem a descrição dela saem daqui (a listagem e as opções também a escondem).
        const parVisivel = r.conta_par_id !== null && contaVisivel(sessao, r.conta_par_loja_id);
        if (!r.fora_do_saldo) {
          saldo = saldo.plus(valor);
          if (r.natureza === 'entrada') entradas = entradas.plus(dec(r.valor));
          else saidas = saidas.plus(dec(r.valor));
        }
        return {
          id: r.id,
          data: r.data,
          descricao: r.descricao,
          natureza: r.natureza,
          valor: decTexto(valor, 2),
          origem: r.origem,
          origemId: r.origem_id,
          planoContasId: r.plano_contas_id,
          planoContasCodigo: r.plano_codigo,
          planoContasNome: r.plano_nome,
          foraDoSaldo: r.fora_do_saldo,
          saldo: r.fora_do_saldo ? null : decTexto(saldo, 2),
          contaParId: parVisivel ? r.conta_par_id : null,
          contaParDescricao:
            r.conta_par_id === null ? null : parVisivel ? r.conta_par_descricao : CONTA_PAR_SEM_ACESSO,
          contaFinanceiraId: r.conta_financeira_id,
          contaFinanceiraTipo: r.conta_financeira_tipo,
          sessaoCaixaId: r.sessao_caixa_id,
          usuarioNome: r.usuario_nome,
        };
      });
      return {
        contaCorrenteId: id,
        inicio: q.inicio,
        fim: q.fim,
        saldoInicial: decTexto(conta.saldoInicial, 2),
        dataSaldo: conta.dataSaldo,
        saldoAnterior: decTexto(saldoAnterior, 2),
        totalEntradas: decTexto(entradas, 2),
        totalSaidas: decTexto(saidas, 2),
        saldoFinal: decTexto(saldo, 2),
        saldoAtual: decTexto(conta.saldoAtual, 2),
        linhas,
      };
    });
  }

  /** O lançamento manual (ERP 14.7): crédito ou débito com plano analítico, data não futura no fuso da loja da conta. */
  @Permissao('contas_correntes.lancar')
  @Post(':id/lancamentos')
  @HttpCode(201)
  async lancar(
    @Param('id') idBruto: string,
    @Body() corpo: unknown,
    @Sessao() sessao: SessaoErp,
    @Req() req: RequisicaoGenesis,
  ): Promise<ResultadoMovimentoContaCorrente> {
    const id = validar(z.uuid(), idBruto).toLowerCase();
    const l = validar(lancamentoContaCorrenteSchema, corpo);
    return this.s.tenancy.cx().transacao(async (tx) => {
      const conta = await ler(tx, id, sessao);
      const movimento = await lancarMovimento(tx, this.deps(req), {
        contaCorrenteId: id,
        natureza: l.natureza,
        valor: l.valor,
        data: l.data,
        descricao: l.descricao,
        planoContasId: l.planoContasId,
        lojaId: conta.lojaId,
        origem: 'manual',
      });
      return { movimentoIds: [movimento.id], saldoAtual: await saldoAtualDe(tx, id) };
    });
  }

  /**
   * A transferência entre contas (ERP 14.7): as duas contas visíveis ao usuário (a de outra loja dá 403), dois
   * movimentos ligados, sem plano de contas; a data não futura conta no fuso da loja da conta de origem.
   */
  @Permissao('contas_correntes.lancar')
  @Post('transferencias')
  @HttpCode(201)
  async transferencia(
    @Body() corpo: unknown,
    @Sessao() sessao: SessaoErp,
    @Req() req: RequisicaoGenesis,
  ): Promise<ResultadoMovimentoContaCorrente> {
    const t = validar(transferenciaContaCorrenteSchema, corpo);
    const origemId = t.origemContaId.toLowerCase();
    const destinoId = t.destinoContaId.toLowerCase();
    return this.s.tenancy.cx().transacao(async (tx) => {
      const origem = await ler(tx, origemId, sessao, 'origemContaId');
      const destino = await ler(tx, destinoId, sessao, 'destinoContaId');
      const r = await transferir(tx, this.deps(req), {
        origemContaId: origemId,
        destinoContaId: destinoId,
        valor: t.valor,
        data: t.data,
        descricao: t.descricao,
        lojaId: origem.lojaId ?? destino.lojaId,
        origem: 'transferencia',
      });
      return { movimentoIds: [r.saidaId, r.entradaId], saldoAtual: await saldoAtualDe(tx, origemId) };
    });
  }

  private deps(req: RequisicaoGenesis): DepsFinanceiro {
    return { auditoria: this.s.auditoria, origem: origemDaRequisicao(req) };
  }
}

interface LinhaBruta extends Record<string, unknown> {
  id: string;
  data: string;
  descricao: string;
  natureza: NaturezaMovimentoContaCorrente;
  valor: string;
  origem: OrigemMovimentoContaCorrente;
  origem_id: string | null;
  plano_contas_id: string | null;
  plano_codigo: string | null;
  plano_nome: string | null;
  fora_do_saldo: boolean;
  conta_par_id: string | null;
  conta_par_descricao: string | null;
  conta_par_loja_id: string | null;
  conta_financeira_id: string | null;
  conta_financeira_tipo: 'pagar' | 'receber' | null;
  sessao_caixa_id: string | null;
  usuario_nome: string | null;
}

/** A conta sem loja só para quem tem todas as lojas; a de uma loja, para quem tem a loja (403 nos outros casos). */
function garantirLojaDaConta(sessao: SessaoErp, lojaId: string | null): void {
  if (contaVisivel(sessao, lojaId)) return;
  throw ErroApi.semPermissao(
    lojaId === null
      ? 'Só quem vê todas as lojas cadastra uma conta corrente sem loja.'
      : 'Você não tem acesso a esta loja.',
  );
}

/**
 * A conta viva (404) e visível ao usuário (403): o detalhe, o extrato, o lançamento e a transferência. `campo` dá a
 * mensagem por campo da transferência (a conta escolhida que não existe).
 */
async function ler(db: DbEmpresa, id: string, sessao: SessaoErp, campo?: string): Promise<LinhaConta> {
  const [c] = await db
    .select()
    .from(contasCorrentes)
    .where(and(eq(contasCorrentes.id, id), isNull(contasCorrentes.excluidoEm)));
  if (!c) {
    if (campo)
      throw new ErroApi('VALIDACAO', 'A conta corrente não existe.', {
        campos: { [campo]: ['Conta corrente inexistente'] },
      });
    throw ErroApi.naoEncontrado('Conta corrente não encontrada.');
  }
  if (!contaVisivel(sessao, c.lojaId))
    throw ErroApi.semPermissao('Você não tem acesso a esta conta corrente.');
  return c;
}

/**
 * A conta que é o destino da sangria continua valendo para cada linha viva da chave (F4-B6; README da API › decisão
 * 313): a regra do `conferirContaDestinoSangria` das Configurações vale também quando a conta muda depois. Na empresa
 * (o valor que as lojas herdam), só sem loja; na loja, a dela ou sem loja; sempre ativa. Ir para "sem loja" sempre
 * serve; mudar para outra loja ou inativar é recusado (422 `REGRA_NEGOCIO`), como na exclusão: troca-se a conta lá
 * antes. A linha da conta já está travada (`travar`, `for update`), e a gravação da chave a lê com `for key share`:
 * uma espera a outra, e a que vem depois vê a conta ou a configuração como ficou.
 */
async function conferirDestinoSangria(
  tx: DbEmpresa,
  id: string,
  antes: LinhaConta,
  dados: { lojaId: string | null; ativa: boolean },
): Promise<void> {
  const novaLoja = dados.lojaId?.toLowerCase() ?? null;
  const inativa = antes.ativa && !dados.ativa;
  // Ir para "sem loja" vale em qualquer linha; para uma loja, só nas linhas dessa mesma loja.
  const paraLoja = novaLoja !== null && novaLoja !== antes.lojaId;
  if (!inativa && !paraLoja) return;
  const { rows } = await tx.execute<{ loja_id: string | null; loja: string | null }>(sqlDestinosSangria(id));
  const foraDaLoja = rows.find((r) => paraLoja && r.loja_id !== novaLoja);
  const linha = foraDaLoja ?? (inativa ? rows[0] : undefined);
  if (!linha) return;
  const campos: Record<string, string[]> = {};
  if (foraDaLoja)
    campos.lojaId = [
      foraDaLoja.loja_id === null
        ? 'É o destino da sangria da empresa: lá só vale uma conta sem loja'
        : `É o destino da sangria da loja ${foraDaLoja.loja}: lá só vale a conta dessa loja ou sem loja`,
    ];
  if (inativa) campos.ativa = ['É o destino da sangria: não se inativa'];
  const onde = linha.loja_id === null ? 'da empresa' : `da loja ${linha.loja}`;
  throw new ErroApi(
    'REGRA_NEGOCIO',
    `A conta é o destino da sangria nas Configurações (Financeiro) ${onde}: troque a conta lá antes.`,
    { campos },
  );
}

/** `ler` com a linha travada (`for update`): a alteração e a exclusão. */
async function travar(tx: DbEmpresa, id: string, sessao: SessaoErp): Promise<LinhaConta> {
  const [c] = await tx
    .select()
    .from(contasCorrentes)
    .where(and(eq(contasCorrentes.id, id), isNull(contasCorrentes.excluidoEm)))
    .for('update');
  if (!c) throw ErroApi.naoEncontrado('Conta corrente não encontrada.');
  if (!contaVisivel(sessao, c.lojaId))
    throw ErroApi.semPermissao('Você não tem acesso a esta conta corrente.');
  return c;
}

/** O que o cadastro grava (o saldo atual é do núcleo: nasce igual ao inicial e muda só pelos movimentos). */
function camposGravados(d: CriarContaCorrente) {
  return {
    tipo: d.tipo,
    // O caixa não tem banco; nos outros tipos o banco é obrigatório (o zod e o `ck_contas_correntes_banco`).
    bancoCodigo: d.bancoCodigo,
    descricao: d.descricao,
    agencia: d.agencia,
    agenciaDigito: d.agenciaDigito,
    conta: d.conta,
    contaDigito: d.contaDigito,
    carteira: d.carteira,
    convenioBoleto: d.convenioBoleto,
    chavePix: d.chavePix,
    saldoInicial: d.saldoInicial,
    dataSaldo: d.dataSaldo,
    lojaId: d.lojaId,
    ativa: d.ativa,
  };
}

/**
 * Banco existente e ativo (o já gravado continua aceito, mesmo que tenha saído da tabela), loja viva, data do saldo
 * não futura no fuso da loja da conta e descrição única (409; `uq_contas_correntes_descricao`).
 */
async function validarReferencias(
  tx: DbEmpresa,
  d: CriarContaCorrente,
  antes: LinhaConta | null,
): Promise<void> {
  const campos: Record<string, string[]> = {};
  if (d.bancoCodigo && d.bancoCodigo !== antes?.bancoCodigo) {
    const [b] = await tx
      .select({ ativo: bancos.ativo })
      .from(bancos)
      .where(and(eq(bancos.codigo, d.bancoCodigo), isNull(bancos.excluidoEm)));
    if (!b || !b.ativo) campos.bancoCodigo = ['Banco inexistente'];
  }
  if (d.lojaId && d.lojaId !== antes?.lojaId) {
    const [l] = await tx
      .select({ id: lojas.id })
      .from(lojas)
      .where(and(eq(lojas.id, d.lojaId), isNull(lojas.excluidoEm)));
    if (!l) campos.lojaId = ['Loja inexistente ou excluída'];
  }
  if (!campos.lojaId && d.dataSaldo !== antes?.dataSaldo) {
    const { rows } = await tx.execute<{ futura: boolean }>(
      sql`select ${d.dataSaldo}::date > ${hojeNaLoja(d.lojaId)} as futura`,
    );
    if (rows[0]?.futura) campos.dataSaldo = ['A data do saldo não pode ser futura'];
  }
  if (Object.keys(campos).length)
    throw new ErroApi('VALIDACAO', 'Verifique os campos destacados.', { campos });
  const [dup] = await tx
    .select({ id: contasCorrentes.id })
    .from(contasCorrentes)
    .where(
      and(
        isNull(contasCorrentes.excluidoEm),
        sql`lower(${contasCorrentes.descricao}) = lower(${d.descricao})`,
        antes ? ne(contasCorrentes.id, antes.id) : undefined,
      ),
    );
  if (dup) garantirSemConflito({ descricao: ['Já existe uma conta corrente com esta descrição'] });
}

/** O saldo pela regra com outro saldo inicial e outra data do saldo (a confirmação da inativação). */
async function saldoComInicial(
  tx: DbEmpresa,
  id: string,
  saldoInicial: string,
  dataSaldo: string,
): Promise<string> {
  const { rows } = await tx.execute<{ saldo: string }>(sql`
    select (${saldoInicial}::numeric + coalesce((
      select sum(case when natureza = 'entrada' then valor else -valor end) from movimentos_conta_corrente
       where conta_corrente_id = ${id} and data_movimento >= ${dataSaldo}::date), 0))::text as saldo`);
  return decTexto(rows[0]!.saldo, 2);
}

async function saldoAtualDe(tx: DbEmpresa, id: string): Promise<string> {
  const [c] = await tx
    .select({ saldo: contasCorrentes.saldoAtual })
    .from(contasCorrentes)
    .where(eq(contasCorrentes.id, id));
  return decTexto(c!.saldo, 2);
}

async function detalhe(db: DbEmpresa, id: string): Promise<ContaCorrenteDetalhe | null> {
  const autor = alias(usuarios, 'autor');
  const [r] = await db
    .select({
      c: contasCorrentes,
      lojaNome: lojas.nome,
      bancoNome: sql<string | null>`coalesce(${bancos.nomeCurto}, ${bancos.nome})`,
      autorNome: autor.nome,
      comMovimento: sqlComMovimento(sql`${contasCorrentes.id}`),
    })
    .from(contasCorrentes)
    .leftJoin(lojas, eq(lojas.id, contasCorrentes.lojaId))
    .leftJoin(bancos, eq(bancos.codigo, contasCorrentes.bancoCodigo))
    .leftJoin(autor, eq(autor.id, contasCorrentes.atualizadoPorId))
    .where(and(eq(contasCorrentes.id, id), isNull(contasCorrentes.excluidoEm)));
  if (!r) return null;
  const c = r.c;
  return {
    ...metadados(c, r.autorNome),
    descricao: c.descricao,
    tipo: c.tipo as TipoContaCorrente,
    bancoCodigo: c.bancoCodigo,
    bancoNome: c.bancoCodigo ? r.bancoNome : null,
    saldoAtual: decTexto(c.saldoAtual, 2),
    lojaId: c.lojaId,
    lojaNome: r.lojaNome,
    ativa: c.ativa,
    chaveSistema: c.chaveSistema,
    agencia: c.agencia,
    agenciaDigito: c.agenciaDigito,
    conta: c.conta,
    contaDigito: c.contaDigito,
    carteira: c.carteira,
    convenioBoleto: c.convenioBoleto,
    chavePix: c.chavePix,
    saldoInicial: decTexto(c.saldoInicial, 2),
    dataSaldo: c.dataSaldo,
    comMovimento: r.comMovimento,
  };
}
