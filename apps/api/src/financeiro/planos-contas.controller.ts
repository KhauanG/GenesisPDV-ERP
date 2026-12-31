import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Post, Put } from '@nestjs/common';
import {
  alterarPlanoContasSchema,
  conferirCodigoPlano,
  criarPlanoContasSchema,
  moverPlanoContasSchema,
  PASSO_ORDEM_PLANO_CONTAS,
  PROFUNDIDADE_MAXIMA_PLANO_CONTAS,
  reordenarPlanosContasSchema,
  sugerirCodigoPlano,
  type NaturezaPlanoContas,
  type PlanoContasNo,
  type TipoPlanoContas,
} from '@genesis/shared';
import { and, asc, eq, inArray, isNull, notInArray, or, sql, type SQL } from 'drizzle-orm';
import { uuidv7 } from 'uuidv7';
import { z } from 'zod';
import type { SessaoErp } from '../auth/auth.service.js';
import { Permissao } from '../autorizacao/decorators.js';
import { garantirLoja, garantirSemLojaOculta } from '../autorizacao/lojas.js';
import { conflitoVersao, garantirSemConflito } from '../comum/cadastro.js';
import { ErroApi } from '../comum/erros.js';
import { origemDaRequisicao, Req, Sessao, type RequisicaoGenesis } from '../comum/requisicao.js';
import { SERVICOS } from '../comum/tokens-nest.js';
import { validar } from '../comum/zod.js';
import { lojas, planosContas, planosContasLojas } from '../database/empresa/schema/index.js';
import type { Servicos } from '../servicos.js';
import type { DbEmpresa } from '../tenancy/tenancy.js';

const LOCALIZACAO = 'Financeiro › Plano de contas';
const ENTIDADE = 'planos_contas';

type LinhaPlano = typeof planosContas.$inferSelect;

/** O que a conta tem de lançamento e de uso, para as regras da ERP 14.8 (lido com a conta já travada). */
interface UsoPlano {
  /** Conta a pagar/receber viva ou movimento de conta corrente com este plano. */
  comLancamento: boolean;
  /** Onde ela é o plano configurado: as formas de pagamento pelo nome, e os outros cadastros pela contagem. */
  formas: string[];
  outros: number;
}

const sqlComLancamento = (id: SQL | string) => sql<boolean>`(
  exists (select 1 from contas_financeiras c where c.plano_contas_id = ${id} and c.excluido_em is null)
  or exists (select 1 from movimentos_conta_corrente m where m.plano_contas_id = ${id} and m.excluido_em is null))`;
const sqlOutrosUsos = (id: SQL | string) => sql<number>`(
  (select count(*) from recebimentos r where r.financeiro_plano_contas_id = ${id} and r.excluido_em is null)
  + (select count(*) from notas_entrada n where n.financeiro_plano_contas_id = ${id} and n.excluido_em is null)
  + (select count(*) from cobrancas_recorrentes cr where cr.plano_contas_id = ${id} and cr.excluido_em is null))::int`;

/**
 * Plano de contas em árvore (Fase 4, F4-B4; ERP 14.8; MD 3.9.1; README da API › decisão 311). As três raízes
 * (Receitas, Despesas, Valores a repassar) são fixas: nada se cria fora delas, elas não se movem, não se excluem e
 * só mudam de nome; o `tipo` de toda conta é o da raiz. O código nasce pela posição sob o pai (`sugerirCodigoPlano`) e
 * é editável dentro do prefixo do pai; o da conta **com lançamento** não muda mais (nem à mão, nem ao mover). Mover
 * só dentro da mesma raiz, refazendo pela posição nova o código da conta e da subárvore que não têm lançamento. A
 * conta com lançamento ou usada como plano (forma de pagamento, recebimento, nota, recorrência) não se exclui, só se
 * inativa; a analítica com lançamento não vira sintética, e só a sintética recebe subcontas; a de `chave_sistema` (as
 * automações) não se exclui, não se inativa e não muda de natureza. As contas não descem ao PDV (`fn_versao_local`).
 */
@Controller('planos-contas')
export class PlanosContasController {
  constructor(@Inject(SERVICOS) private readonly s: Servicos) {}

  @Permissao('plano_contas.ver')
  @Get()
  async listar(): Promise<PlanoContasNo[]> {
    return this.s.tenancy.cx().consulta((db) => listarPlanos(db));
  }

  @Permissao('plano_contas.ver')
  @Get(':id')
  async detalhe(@Param('id') idBruto: string): Promise<PlanoContasNo> {
    const id = validar(z.uuid(), idBruto).toLowerCase();
    const no = (await this.s.tenancy.cx().consulta((db) => listarPlanos(db))).find((n) => n.id === id);
    if (!no) throw ErroApi.naoEncontrado('Conta do plano de contas não encontrada.');
    return no;
  }

  @Permissao('plano_contas.editar')
  @Post()
  @HttpCode(201)
  async criar(
    @Body() corpo: unknown,
    @Sessao() sessao: SessaoErp,
    @Req() req: RequisicaoGenesis,
  ): Promise<PlanoContasNo> {
    const dados = validar(criarPlanoContasSchema, corpo);
    for (const l of dados.lojaIds) garantirLoja(sessao, l);
    const id = await this.s.tenancy.cx().transacao(async (tx) => {
      const pai = await travar(tx, dados.paiId, 'paiId');
      await garantirPaiAceitaFilhas(tx, pai);
      if ((await ancestrais(tx, pai)).length + 2 > PROFUNDIDADE_MAXIMA_PLANO_CONTAS) throw erroProfundidade();
      await garantirNomeIrmas(tx, pai.id, dados.nome);
      await garantirLojasExistem(tx, dados.lojaIds);
      const irmas = await filhas(tx, pai.id);
      const codigo = dados.codigo ?? (await codigoLivre(tx, pai.codigo, irmas.length + 1));
      if (dados.codigo) await garantirCodigo(tx, dados.codigo, pai.codigo);
      const id = uuidv7();
      const [conta] = await tx
        .insert(planosContas)
        .values({
          id,
          codigo,
          nome: dados.nome,
          tipo: pai.tipo,
          natureza: dados.natureza,
          paiId: pai.id,
          ordem: Math.max(0, ...irmas.map((i) => i.ordem)) + PASSO_ORDEM_PLANO_CONTAS,
          ativo: dados.ativo,
          criadoPorId: sessao.usuarioId,
          atualizadoPorId: sessao.usuarioId,
        })
        .returning();
      await gravarLojas(tx, sessao, id, [], dados.lojaIds);
      await this.s.auditoria.registrar(tx, origemDaRequisicao(req), {
        acao: 'criar',
        entidade: ENTIDADE,
        registroId: id,
        localizacao: LOCALIZACAO,
        depois: { ...conta, lojaIds: dados.lojaIds },
      });
      return id;
    });
    return this.no(id);
  }

  @Permissao('plano_contas.editar')
  @Put(':id')
  async alterar(
    @Param('id') idBruto: string,
    @Body() corpo: unknown,
    @Sessao() sessao: SessaoErp,
    @Req() req: RequisicaoGenesis,
  ): Promise<PlanoContasNo> {
    const id = validar(z.uuid(), idBruto).toLowerCase();
    const { versao, lojaIds, ...dados } = validar(alterarPlanoContasSchema, corpo);
    for (const l of lojaIds) garantirLoja(sessao, l);
    await this.s.tenancy.cx().transacao(async (tx) => {
      const antes = await travar(tx, id);
      if (antes.versao !== versao) await conflitoVersao(tx, antes);
      const lojasAntes = await lojasDa(tx, id);
      const mudaLojas = !mesmasLojas(lojasAntes, lojaIds);
      if (!antes.paiId) {
        // As raízes são fixas: só o nome muda.
        if (
          dados.codigo !== antes.codigo ||
          dados.natureza !== antes.natureza ||
          !dados.ativo ||
          lojaIds.length > 0
        )
          throw new ErroApi('REGRA_NEGOCIO', 'As raízes do plano de contas são fixas: só o nome pode mudar.');
      }
      if (mudaLojas) {
        garantirSemLojaOculta(
          sessao,
          lojasAntes,
          'A conta vale em lojas fora do seu acesso: só quem tem todas as lojas muda a restrição.',
        );
        await garantirLojasExistem(tx, lojaIds);
      }
      const uso = await usoDo(tx, id);
      if (dados.nome !== antes.nome) await garantirNomeIrmas(tx, antes.paiId, dados.nome, id);
      if (dados.natureza !== antes.natureza) await garantirTrocaNatureza(tx, antes, dados.natureza, uso);
      if (!dados.ativo && antes.ativo && antes.chaveSistema)
        throw new ErroApi(
          'REGRA_NEGOCIO',
          'Esta conta é usada pelas automações do sistema e não pode ser inativada (renomeie, se quiser).',
          { campos: { ativo: ['Conta do sistema'] } },
        );
      const mudaCodigo = dados.codigo !== antes.codigo;
      if (mudaCodigo) {
        if (uso.comLancamento)
          throw new ErroApi('REGRA_NEGOCIO', 'Verifique os campos destacados.', {
            campos: { codigo: ['A conta tem lançamentos: o código não muda mais'] },
          });
        const pai = await travar(tx, antes.paiId!);
        await garantirCodigo(tx, dados.codigo, pai.codigo, id);
      }
      const [depois] = await tx
        .update(planosContas)
        .set({ ...dados, atualizadoPorId: sessao.usuarioId })
        .where(and(eq(planosContas.id, id), eq(planosContas.versao, versao)))
        .returning();
      if (!depois) await conflitoVersao(tx, antes);
      if (mudaLojas) await gravarLojas(tx, sessao, id, lojasAntes, lojaIds);
      const origem = origemDaRequisicao(req);
      await this.s.auditoria.registrar(tx, origem, {
        acao: 'editar',
        entidade: ENTIDADE,
        registroId: id,
        localizacao: LOCALIZACAO,
        antes: { ...antes, lojaIds: lojasAntes },
        depois: { ...depois, lojaIds },
      });
      // O código novo da sintética leva o prefixo às filhas que não têm lançamento.
      if (mudaCodigo) await this.recodificarFilhas(tx, sessao, origem, depois!);
    });
    return this.no(id);
  }

  /**
   * Arrastar e soltar (ERP 14.8): outro pai da **mesma raiz** (sintético, sem ciclo e dentro dos 5 níveis com a
   * subárvore) e, opcionalmente, a ordem. Com o pai novo, o código da conta e o da subárvore se refazem pela posição
   * nova, menos o das contas com lançamento (ficam com o que tinham; a tela avisa antes). No mesmo pai, só a ordem.
   */
  @Permissao('plano_contas.editar')
  @Post(':id/mover')
  @HttpCode(200)
  async mover(
    @Param('id') idBruto: string,
    @Body() corpo: unknown,
    @Sessao() sessao: SessaoErp,
    @Req() req: RequisicaoGenesis,
  ): Promise<PlanoContasNo> {
    const id = validar(z.uuid(), idBruto).toLowerCase();
    const { versao, paiId, ordem } = validar(moverPlanoContasSchema, corpo);
    await this.s.tenancy.cx().transacao(async (tx) => {
      const antes = await travar(tx, id);
      if (antes.versao !== versao) await conflitoVersao(tx, antes);
      if (!antes.paiId)
        throw new ErroApi('REGRA_NEGOCIO', 'As raízes do plano de contas são fixas e não se movem.');
      // Quem não tem a loja da conta não a edita (decisão 311), como no PUT e no DELETE; as subcontas que mudam de
      // código passam pela mesma conferência no `aplicarCodigos`.
      garantirSemLojaOculta(
        sessao,
        await lojasDa(tx, id),
        'A conta vale em lojas fora do seu acesso: só quem tem todas as lojas a move.',
      );
      const pai = await travar(tx, paiId.toLowerCase(), 'paiId');
      const subarvore = await travarSubarvore(tx, antes);
      if (subarvore.some((d) => d.id === pai.id) || pai.id === id)
        throw new ErroApi('REGRA_NEGOCIO', 'Não é possível mover a conta para dentro dela mesma.', {
          campos: { paiId: ['Escolha uma conta fora desta subárvore'] },
        });
      const acimaDoPai = await ancestrais(tx, pai);
      const raizDoPai = acimaDoPai.at(-1)?.id ?? pai.id;
      if (raizDoPai !== (await ancestrais(tx, antes)).at(-1)?.id)
        throw new ErroApi(
          'REGRA_NEGOCIO',
          'Mover não troca de raiz: a conta fica em Receitas, Despesas ou Valores a repassar.',
          {
            campos: { paiId: ['Escolha uma conta da mesma raiz'] },
          },
        );
      const mudaPai = pai.id !== antes.paiId;
      if (mudaPai) {
        await garantirPaiAceitaFilhas(tx, pai);
        if (acimaDoPai.length + 2 + alturaDe(antes, subarvore) > PROFUNDIDADE_MAXIMA_PLANO_CONTAS)
          throw erroProfundidade();
        await garantirNomeIrmas(tx, pai.id, antes.nome, id);
      }
      const irmas = mudaPai ? await filhas(tx, pai.id) : [];
      const [depois] = await tx
        .update(planosContas)
        .set({
          paiId: pai.id,
          ...(ordem !== undefined
            ? { ordem }
            : mudaPai
              ? { ordem: Math.max(0, ...irmas.map((i) => i.ordem)) + PASSO_ORDEM_PLANO_CONTAS }
              : {}),
          atualizadoPorId: sessao.usuarioId,
        })
        .where(eq(planosContas.id, id))
        .returning();
      const origem = origemDaRequisicao(req);
      let codigo = antes.codigo;
      if (mudaPai) {
        const recodificadas = await this.recodificar(tx, sessao, origem, depois!, pai, irmas.length + 1);
        codigo = recodificadas.get(id) ?? antes.codigo;
      }
      await this.s.auditoria.registrar(tx, origem, {
        acao: 'editar',
        entidade: ENTIDADE,
        registroId: id,
        localizacao: LOCALIZACAO,
        descricao: 'Conta movida',
        antes: { paiId: antes.paiId, codigo: antes.codigo, ordem: antes.ordem },
        depois: { paiId: depois!.paiId, codigo, ordem: depois!.ordem },
      });
    });
    return this.no(id);
  }

  /**
   * Reordenar as filhas de um pai (o soltar entre duas contas): a lista inteira das filhas vivas, na ordem nova, com a
   * versão de cada uma; `ordem` = posição × `PASSO_ORDEM_PLANO_CONTAS`. Só a ordem muda (o código fica). Tudo ou nada,
   * como nas categorias: versão diferente, conta movida ou excluída no meio, ou irmã nova fora da lista = 409.
   */
  @Permissao('plano_contas.editar')
  @Post('reordenar')
  @HttpCode(200)
  async reordenar(
    @Body() corpo: unknown,
    @Sessao() sessao: SessaoErp,
    @Req() req: RequisicaoGenesis,
  ): Promise<PlanoContasNo[]> {
    const { paiId: paiBruto, itens } = validar(reordenarPlanosContasSchema, corpo);
    const paiId = paiBruto.toLowerCase();
    const ids = itens.map((i) => i.id.toLowerCase());
    await this.s.tenancy.cx().transacao(async (tx) => {
      await travar(tx, paiId, 'paiId');
      const linhas = await tx
        .select()
        .from(planosContas)
        .where(
          and(
            isNull(planosContas.excluidoEm),
            or(inArray(planosContas.id, ids), eq(planosContas.paiId, paiId)),
          ),
        )
        .orderBy(asc(planosContas.id))
        .for('update');
      const porId = new Map(linhas.map((l) => [l.id, l]));
      for (const [n, id] of ids.entries()) {
        const atual = porId.get(id);
        if (!atual) {
          const [excluida] = await tx.select().from(planosContas).where(eq(planosContas.id, id));
          if (excluida) await conflitoVersao(tx, excluida);
          throw ErroApi.naoEncontrado('Conta do plano de contas não encontrada.');
        }
        if (atual.paiId !== paiId || atual.versao !== itens[n]!.versao) await conflitoVersao(tx, atual);
      }
      const pedidas = new Set(ids);
      const nova = linhas.find((l) => l.paiId === paiId && !pedidas.has(l.id));
      if (nova) await conflitoVersao(tx, nova);
      const novaOrdem = (n: number) => (n + 1) * PASSO_ORDEM_PLANO_CONTAS;
      // Mudar a ordem é editar a conta: a que vale numa loja fora do acesso não muda (decisão 311).
      garantirSemLojaOculta(
        sessao,
        await lojasDasContas(
          tx,
          ids.filter((id, n) => porId.get(id)!.ordem !== novaOrdem(n)),
        ),
        'Uma das contas vale em lojas fora do seu acesso: só quem tem todas as lojas muda a ordem dela.',
      );
      const origem = origemDaRequisicao(req);
      for (const [n, id] of ids.entries()) {
        const antes = porId.get(id)!;
        const ordem = novaOrdem(n);
        if (antes.ordem === ordem) continue;
        await tx
          .update(planosContas)
          .set({ ordem, atualizadoPorId: sessao.usuarioId })
          .where(eq(planosContas.id, id));
        await this.s.auditoria.registrar(tx, origem, {
          acao: 'editar',
          entidade: ENTIDADE,
          registroId: id,
          localizacao: LOCALIZACAO,
          descricao: 'Conta reordenada',
          antes: { ordem: antes.ordem },
          depois: { ordem },
        });
      }
    });
    return this.listar();
  }

  /**
   * ERP 14.8: só a conta sem subcontas, sem lançamento, sem uso como plano configurado e sem `chave_sistema`; nos outros
   * casos a mensagem diz o motivo e a saída (inativar, mover as filhas, trocar o plano da forma).
   */
  @Permissao('plano_contas.editar')
  @Delete(':id')
  @HttpCode(204)
  async excluir(
    @Param('id') idBruto: string,
    @Sessao() sessao: SessaoErp,
    @Req() req: RequisicaoGenesis,
  ): Promise<void> {
    const id = validar(z.uuid(), idBruto).toLowerCase();
    await this.s.tenancy.cx().transacao(async (tx) => {
      const antes = await travar(tx, id);
      if (!antes.paiId)
        throw new ErroApi('REGRA_NEGOCIO', 'As raízes do plano de contas são fixas e não se excluem.');
      if (antes.chaveSistema)
        throw new ErroApi(
          'REGRA_NEGOCIO',
          'Esta conta é usada pelas automações do sistema e não pode ser excluída.',
          { detalhes: { codigo: 'PLANO_DO_SISTEMA' } },
        );
      if ((await filhas(tx, id)).length)
        throw new ErroApi('REGRA_NEGOCIO', 'A conta tem subcontas: exclua ou mova as subcontas antes.', {
          detalhes: { codigo: 'PLANO_COM_SUBCONTAS' },
        });
      const uso = await usoDo(tx, id);
      if (uso.comLancamento)
        throw new ErroApi(
          'REGRA_NEGOCIO',
          'A conta tem lançamentos e não pode ser excluída: inative-a para não ser mais usada.',
          { detalhes: { codigo: 'PLANO_COM_LANCAMENTO' } },
        );
      if (uso.formas.length || uso.outros)
        throw new ErroApi(
          'REGRA_NEGOCIO',
          uso.formas.length
            ? `A conta é o plano da forma de pagamento ${uso.formas.map((f) => `"${f}"`).join(', ')}: troque o plano da forma antes, ou inative a conta.`
            : 'A conta é o plano configurado num recebimento, numa nota de entrada ou numa cobrança recorrente: inative-a em vez de excluir.',
          { detalhes: { codigo: 'PLANO_EM_USO', formas: uso.formas, outros: uso.outros } },
        );
      const lojasAntes = await lojasDa(tx, id);
      garantirSemLojaOculta(
        sessao,
        lojasAntes,
        'A conta vale em lojas fora do seu acesso: só quem tem todas as lojas a exclui.',
      );
      const agora = new Date();
      await tx
        .update(planosContasLojas)
        .set({ excluidoEm: agora, atualizadoPorId: sessao.usuarioId })
        .where(and(eq(planosContasLojas.planoContasId, id), isNull(planosContasLojas.excluidoEm)));
      await tx
        .update(planosContas)
        .set({ excluidoEm: agora, atualizadoPorId: sessao.usuarioId })
        .where(eq(planosContas.id, id));
      await this.s.auditoria.registrar(tx, origemDaRequisicao(req), {
        acao: 'excluir',
        entidade: ENTIDADE,
        registroId: id,
        localizacao: LOCALIZACAO,
        antes: { ...antes, lojaIds: lojasAntes },
      });
    });
  }

  /**
   * Refaz o código da conta movida (`raiz`, já sob o pai novo) e o da subárvore dela pela posição nova: a conta, se
   * não tem lançamento, ganha o próximo livre sob o pai (`posicao` = depois das irmãs); cada descendente sem
   * lançamento leva o prefixo novo do pai com o último segmento que tinha (ou o próximo livre, se esse já é de outra
   * conta). A conta com lançamento fica com o código, e as filhas dela seguem o código que ela manteve. Devolve id →
   * código novo das que mudaram.
   */
  private async recodificar(
    tx: DbEmpresa,
    sessao: SessaoErp,
    origem: ReturnType<typeof origemDaRequisicao>,
    raiz: LinhaPlano,
    pai: LinhaPlano,
    posicao: number,
  ): Promise<Map<string, string>> {
    const subarvore = [raiz, ...(await descendentes(tx, raiz))];
    return this.aplicarCodigos(tx, sessao, origem, subarvore, (no, codigoPai, ocupados) =>
      no.id === raiz.id
        ? sugerirCodigoPlano(codigoPai ?? pai.codigo, posicao, ocupados)
        : codigoComPrefixo(no.codigo, codigoPai!, ocupados),
    );
  }

  /**
   * O código novo da sintética (editado à mão) levado às filhas sem lançamento (a própria já foi gravada). As filhas
   * são travadas antes (`travarSubarvore`, como no mover): sem isso, o primeiro lançamento de uma delas, ainda sem
   * commit, não aparece no `sqlComLancamento` e o código dela mudaria assim mesmo.
   */
  private async recodificarFilhas(
    tx: DbEmpresa,
    sessao: SessaoErp,
    origem: ReturnType<typeof origemDaRequisicao>,
    conta: LinhaPlano,
  ): Promise<void> {
    const lista = await travarSubarvore(tx, conta);
    if (!lista.length) return;
    await this.aplicarCodigos(tx, sessao, origem, [conta, ...lista], (no, codigoPai, ocupados) =>
      no.id === conta.id ? conta.codigo : codigoComPrefixo(no.codigo, codigoPai!, ocupados),
    );
  }

  /**
   * Grava os códigos novos de uma subárvore (de cima para baixo; `lista[0]` é a raiz dela), sem passar pelo índice
   * único no meio: as que mudam vão antes a um código provisório (`#` + parte do id) e depois ao definitivo. `novo`
   * recebe o código (já decidido) do pai da conta e os códigos ocupados; a conta com lançamento não muda.
   */
  private async aplicarCodigos(
    tx: DbEmpresa,
    sessao: SessaoErp,
    origem: ReturnType<typeof origemDaRequisicao>,
    lista: LinhaPlano[],
    novo: (no: LinhaPlano, codigoPai: string | null, ocupados: Set<string>) => string | null,
  ): Promise<Map<string, string>> {
    const ids = lista.map((l) => l.id);
    const lanc = await tx
      .select({ id: planosContas.id })
      .from(planosContas)
      .where(and(inArray(planosContas.id, ids), sqlComLancamento(sql`${planosContas.id}`)));
    const comLancamento = new Set(lanc.map((r) => r.id));
    const fora = await tx
      .select({ codigo: planosContas.codigo })
      .from(planosContas)
      .where(and(isNull(planosContas.excluidoEm), notInArray(planosContas.id, ids)));
    const ocupados = new Set(fora.map((r) => r.codigo));
    // Primeiro as que ficam (com lançamento), para nenhuma nova cair no código delas.
    for (const l of lista) if (comLancamento.has(l.id)) ocupados.add(l.codigo);
    const codigoDe = new Map<string, string>();
    const mudam = new Map<string, string>();
    for (const l of lista) {
      if (comLancamento.has(l.id)) {
        codigoDe.set(l.id, l.codigo);
        continue;
      }
      const c = novo(l, l.paiId ? (codigoDe.get(l.paiId) ?? null) : null, ocupados);
      if (!c)
        throw new ErroApi('REGRA_NEGOCIO', 'O código da conta não cabe nos 20 caracteres nesta posição.');
      ocupados.add(c);
      codigoDe.set(l.id, c);
      if (c !== l.codigo) mudam.set(l.id, c);
    }
    if (!mudam.size) return mudam;
    // O código refeito também é edição da subconta: a que vale numa loja fora do acesso barra a operação toda.
    garantirSemLojaOculta(
      sessao,
      await lojasDasContas(tx, [...mudam.keys()]),
      'Uma subconta vale em lojas fora do seu acesso: só quem tem todas as lojas muda o código dela.',
    );
    for (const id of mudam.keys())
      await tx
        .update(planosContas)
        .set({ codigo: sql`'#' || right(replace(${planosContas.id}::text, '-', ''), 19)` })
        .where(eq(planosContas.id, id));
    const porId = new Map(lista.map((l) => [l.id, l]));
    for (const [id, codigo] of mudam) {
      await tx
        .update(planosContas)
        .set({ codigo, atualizadoPorId: sessao.usuarioId })
        .where(eq(planosContas.id, id));
      if (id === lista[0]!.id) continue; // a auditoria da conta movida é a do próprio mover
      await this.s.auditoria.registrar(tx, origem, {
        acao: 'editar',
        entidade: ENTIDADE,
        registroId: id,
        localizacao: LOCALIZACAO,
        descricao: 'Código refeito pela posição',
        antes: { codigo: porId.get(id)!.codigo },
        depois: { codigo },
      });
    }
    return mudam;
  }

  private async no(id: string): Promise<PlanoContasNo> {
    return (await this.listar()).find((n) => n.id === id)!;
  }
}

/** A lista plana de `GET /planos-contas` (sem as excluídas), com o nível, as lojas, o lançamento e o uso. */
export async function listarPlanos(db: DbEmpresa): Promise<PlanoContasNo[]> {
  const { rows } = await db.execute<{
    id: string;
    codigo: string;
    nome: string;
    tipo: TipoPlanoContas;
    natureza: NaturezaPlanoContas;
    pai_id: string | null;
    ordem: number;
    ativo: boolean;
    chave_sistema: string | null;
    loja_ids: string[];
    com_lancamento: boolean;
    em_uso: boolean;
    versao: string | number;
  }>(sql`
    select pc.id, pc.codigo, pc.nome, pc.tipo, pc.natureza, pc.pai_id, pc.ordem, pc.ativo, pc.chave_sistema, pc.versao,
      coalesce((select array_agg(l.loja_id::text order by l.loja_id) from planos_contas_lojas l
                 join lojas lj on lj.id = l.loja_id and lj.excluido_em is null
                 where l.plano_contas_id = pc.id and l.excluido_em is null), '{}') as loja_ids,
      ${sqlComLancamento(sql`pc.id`)} as com_lancamento,
      (exists (select 1 from formas_pagamento f where f.plano_contas_id = pc.id and f.excluido_em is null)
        or ${sqlOutrosUsos(sql`pc.id`)} > 0) as em_uso
    from planos_contas pc
    where pc.excluido_em is null`);
  const porId = new Map(rows.map((r) => [r.id, r]));
  const nivelDe = (id: string): number => {
    let n = 1;
    for (let p = porId.get(id)?.pai_id; p && n <= 50; p = porId.get(p)?.pai_id) n++;
    return n;
  };
  return rows.map((r) => ({
    id: r.id,
    codigo: r.codigo,
    nome: r.nome,
    tipo: r.tipo,
    natureza: r.natureza,
    paiId: r.pai_id,
    nivel: nivelDe(r.id),
    ordem: r.ordem,
    ativo: r.ativo,
    chaveSistema: r.chave_sistema,
    lojaIds: r.loja_ids,
    comLancamento: r.com_lancamento,
    emUso: r.em_uso,
    versao: Number(r.versao),
  }));
}

/** Os ancestrais da conta, do pai até a raiz (vazio na raiz): o nível dela é o tamanho + 1. */
async function ancestrais(tx: DbEmpresa, conta: LinhaPlano): Promise<LinhaPlano[]> {
  const lista: LinhaPlano[] = [];
  let atual = conta;
  for (let n = 0; atual.paiId && n < 50; n++) {
    const [p] = await tx.select().from(planosContas).where(eq(planosContas.id, atual.paiId));
    if (!p) break;
    lista.push(p);
    atual = p;
  }
  return lista;
}

/** Quantos níveis há abaixo da conta na subárvore (0 = sem subcontas). */
function alturaDe(raiz: LinhaPlano, subarvore: readonly LinhaPlano[]): number {
  const profundidade = new Map<string, number>([[raiz.id, 0]]);
  for (const d of subarvore) profundidade.set(d.id, (profundidade.get(d.paiId!) ?? 0) + 1);
  return Math.max(0, ...profundidade.values());
}

function erroProfundidade(): ErroApi {
  return new ErroApi(
    'REGRA_NEGOCIO',
    `O plano de contas aceita até ${PROFUNDIDADE_MAXIMA_PLANO_CONTAS} níveis.`,
    {
      campos: { paiId: [`Máximo de ${PROFUNDIDADE_MAXIMA_PLANO_CONTAS} níveis`] },
    },
  );
}

async function travar(tx: DbEmpresa, id: string, campo?: string): Promise<LinhaPlano> {
  const [c] = await tx
    .select()
    .from(planosContas)
    .where(and(eq(planosContas.id, id), isNull(planosContas.excluidoEm)))
    .for('update');
  if (!c) {
    if (campo)
      throw new ErroApi('VALIDACAO', 'Verifique os campos destacados.', {
        campos: { [campo]: ['Conta inexistente'] },
      });
    throw ErroApi.naoEncontrado('Conta do plano de contas não encontrada.');
  }
  return c;
}

const filhas = (tx: DbEmpresa, paiId: string) =>
  tx
    .select()
    .from(planosContas)
    .where(and(eq(planosContas.paiId, paiId), isNull(planosContas.excluidoEm)));

/** Os descendentes vivos, de cima para baixo (cada um depois do pai). */
async function descendentes(tx: DbEmpresa, raiz: LinhaPlano): Promise<LinhaPlano[]> {
  const fora: LinhaPlano[] = [];
  let nivelAtual = [raiz.id];
  for (let n = 0; nivelAtual.length && n < 50; n++) {
    const proximas = await tx
      .select()
      .from(planosContas)
      .where(and(inArray(planosContas.paiId, nivelAtual), isNull(planosContas.excluidoEm)))
      .orderBy(asc(planosContas.ordem), asc(planosContas.codigo));
    fora.push(...proximas);
    nivelAtual = proximas.map((p) => p.id);
  }
  return fora;
}

/**
 * Os descendentes travados com `for update`, que espera (e segura) o lançamento novo de outra transação (a FK dele
 * prende a conta com `for key share`): o código de uma conta não muda no meio do primeiro lançamento dela.
 */
async function travarSubarvore(tx: DbEmpresa, raiz: LinhaPlano): Promise<LinhaPlano[]> {
  const lista = await descendentes(tx, raiz);
  if (lista.length)
    await tx
      .select({ id: planosContas.id })
      .from(planosContas)
      .where(
        inArray(
          planosContas.id,
          lista.map((l) => l.id),
        ),
      )
      .orderBy(asc(planosContas.id))
      .for('update');
  return lista;
}

async function usoDo(tx: DbEmpresa, id: string): Promise<UsoPlano> {
  const { rows } = await tx.execute<{ com_lancamento: boolean; formas: string[] | null; outros: number }>(sql`
    select ${sqlComLancamento(id)} as com_lancamento,
      (select array_agg(f.descricao order by f.descricao) from formas_pagamento f
        where f.plano_contas_id = ${id} and f.excluido_em is null) as formas,
      ${sqlOutrosUsos(id)} as outros`);
  const r = rows[0]!;
  return { comLancamento: r.com_lancamento, formas: r.formas ?? [], outros: Number(r.outros) };
}

/**
 * Só a sintética recebe subcontas (ERP 14.8): a analítica com lançamento nunca (crie uma sintética ao lado), e a sem
 * lançamento precisa virar sintética antes (pelo Editar).
 */
async function garantirPaiAceitaFilhas(tx: DbEmpresa, pai: LinhaPlano): Promise<void> {
  if (pai.natureza === 'sintetica') return;
  const uso = await usoDo(tx, pai.id);
  throw new ErroApi(
    'REGRA_NEGOCIO',
    uso.comLancamento
      ? `A conta "${pai.nome}" é analítica e tem lançamentos: não recebe subcontas.`
      : `A conta "${pai.nome}" é analítica: mude a natureza dela para sintética antes de adicionar subcontas.`,
    { campos: { paiId: ['Escolha uma conta sintética'] } },
  );
}

async function garantirTrocaNatureza(
  tx: DbEmpresa,
  conta: LinhaPlano,
  natureza: NaturezaPlanoContas,
  uso: UsoPlano,
): Promise<void> {
  const recusar = (m: string) =>
    new ErroApi('REGRA_NEGOCIO', 'Verifique os campos destacados.', { campos: { natureza: [m] } });
  if (conta.chaveSistema) throw recusar('Conta usada pelas automações do sistema: a natureza não muda');
  if (natureza === 'sintetica') {
    if (uso.comLancamento) throw recusar('A conta tem lançamentos: não vira sintética');
    if (uso.formas.length) throw recusar(`É o plano da forma ${uso.formas.map((f) => `"${f}"`).join(', ')}`);
    if (uso.outros) throw recusar('É o plano configurado num recebimento, nota ou cobrança recorrente');
  } else if ((await filhas(tx, conta.id)).length) {
    throw recusar('A conta tem subcontas: só a sintética agrupa');
  }
}

async function garantirNomeIrmas(
  tx: DbEmpresa,
  paiId: string | null,
  nome: string,
  exceto?: string,
): Promise<void> {
  const [dup] = await tx
    .select({ id: planosContas.id })
    .from(planosContas)
    .where(
      and(
        isNull(planosContas.excluidoEm),
        paiId ? eq(planosContas.paiId, paiId) : isNull(planosContas.paiId),
        sql`lower(${planosContas.nome}) = lower(${nome})`,
        exceto ? sql`${planosContas.id} <> ${exceto}` : undefined,
      ),
    );
  if (dup) garantirSemConflito({ nome: ['Já existe uma conta com este nome neste nível'] });
}

/** O código editado: dentro do prefixo do pai (422) e livre entre as contas vivas (409). */
async function garantirCodigo(
  tx: DbEmpresa,
  codigo: string,
  codigoPai: string,
  exceto?: string,
): Promise<void> {
  const erro = conferirCodigoPlano(codigo, codigoPai);
  if (erro) throw new ErroApi('VALIDACAO', 'Verifique os campos destacados.', { campos: { codigo: [erro] } });
  const [dup] = await tx
    .select({ id: planosContas.id })
    .from(planosContas)
    .where(
      and(
        isNull(planosContas.excluidoEm),
        eq(planosContas.codigo, codigo),
        exceto ? sql`${planosContas.id} <> ${exceto}` : undefined,
      ),
    );
  if (dup) garantirSemConflito({ codigo: ['Já existe uma conta com este código'] });
}

/** O próximo código livre sob o pai, a partir da posição. */
async function codigoLivre(tx: DbEmpresa, codigoPai: string, posicao: number): Promise<string> {
  const { rows } = await tx.execute<{ codigo: string }>(sql`
    select codigo from planos_contas where excluido_em is null and codigo like ${`${codigoPai}.%`}`);
  const c = sugerirCodigoPlano(codigoPai, posicao, new Set(rows.map((r) => r.codigo)));
  if (!c) throw new ErroApi('REGRA_NEGOCIO', 'O código da conta não cabe nos 20 caracteres nesta posição.');
  return c;
}

/** O código da filha sob o prefixo novo do pai: o mesmo último segmento, ou o próximo livre pela posição dele. */
function codigoComPrefixo(codigo: string, codigoPai: string, ocupados: ReadonlySet<string>): string | null {
  const ultimo = codigo.slice(codigo.lastIndexOf('.') + 1);
  const proposto = `${codigoPai}.${ultimo}`;
  if (!ocupados.has(proposto) && !conferirCodigoPlano(proposto, codigoPai)) return proposto;
  return sugerirCodigoPlano(codigoPai, Number(ultimo) || 1, ocupados);
}

/**
 * As lojas vivas em que a conta vale (vazio = todas). A de loja excluída não conta: a exclusão da loja já tira os
 * vínculos (`lojas.controller`), e sem a condição a loja apagada viraria uma "loja oculta" que nenhum restrito tem
 * (como o `lojasDaForma` das formas de pagamento).
 */
async function lojasDa(tx: DbEmpresa, id: string): Promise<string[]> {
  return lojasDasContas(tx, [id]);
}

/** As lojas vivas dos vínculos das contas (sem repetir), para o `garantirSemLojaOculta`. */
async function lojasDasContas(tx: DbEmpresa, ids: readonly string[]): Promise<string[]> {
  if (!ids.length) return [];
  const linhas = await tx
    .selectDistinct({ lojaId: planosContasLojas.lojaId })
    .from(planosContasLojas)
    .innerJoin(lojas, and(eq(lojas.id, planosContasLojas.lojaId), isNull(lojas.excluidoEm)))
    .where(and(inArray(planosContasLojas.planoContasId, [...ids]), isNull(planosContasLojas.excluidoEm)))
    .orderBy(asc(planosContasLojas.lojaId));
  return linhas.map((l) => l.lojaId);
}

const mesmasLojas = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && [...a].sort().every((l, i) => l === [...b].sort()[i]);

async function garantirLojasExistem(tx: DbEmpresa, lojaIds: readonly string[]): Promise<void> {
  if (!lojaIds.length) return;
  const vivas = await tx
    .select({ id: lojas.id })
    .from(lojas)
    .where(and(inArray(lojas.id, [...lojaIds]), isNull(lojas.excluidoEm)));
  if (vivas.length !== lojaIds.length)
    throw new ErroApi('VALIDACAO', 'Verifique os campos destacados.', {
      campos: { lojaIds: ['Loja inexistente'] },
    });
}

/** Troca a restrição por loja: exclui (lógico) os vínculos que saíram e cria os que entraram. */
async function gravarLojas(
  tx: DbEmpresa,
  sessao: SessaoErp,
  id: string,
  antes: readonly string[],
  depois: readonly string[],
): Promise<void> {
  const sair = antes.filter((l) => !depois.includes(l));
  const entrar = depois.filter((l) => !antes.includes(l));
  if (sair.length)
    await tx
      .update(planosContasLojas)
      .set({ excluidoEm: new Date(), atualizadoPorId: sessao.usuarioId })
      .where(
        and(
          eq(planosContasLojas.planoContasId, id),
          inArray(planosContasLojas.lojaId, sair),
          isNull(planosContasLojas.excluidoEm),
        ),
      );
  if (entrar.length)
    await tx.insert(planosContasLojas).values(
      entrar.map((lojaId) => ({
        planoContasId: id,
        lojaId,
        criadoPorId: sessao.usuarioId,
        atualizadoPorId: sessao.usuarioId,
      })),
    );
}
