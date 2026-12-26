import { Body, Controller, Get, HttpCode, Inject, Param, Post, Query } from '@nestjs/common';
import {
  ALERTA_VALE_DESCONHECIDO,
  cancelarValeSchema,
  cienteAlertaSchema,
  dec,
  decTexto,
  filtroValesSchema,
  liberarReservaValeSchema,
  limiteDeslocamento,
  type AlertaValeDesconhecido,
  type PaginaVales,
  type SituacaoVale,
  type ValeDetalhe,
  type ValeResumo,
} from '@genesis/shared';
import { sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import type { SessaoErp } from '../auth/auth.service.js';
import { lojaPermitida } from '../autorizacao/lojas.js';
import { Permissao } from '../autorizacao/decorators.js';
import { contem, ordemDaQuery } from '../comum/cadastro.js';
import { ErroApi } from '../comum/erros.js';
import { origemDaRequisicao, Req, Sessao, type RequisicaoGenesis } from '../comum/requisicao.js';
import { SERVICOS } from '../comum/tokens-nest.js';
import { validar } from '../comum/zod.js';
import { movimentosVale, vales } from '../database/empresa/schema/index.js';
import type { Servicos } from '../servicos.js';
import { recalcularSaldoVale, travarVales } from '../sync/handlers/vales.js';
import { iso, lojaVisivel, texto } from './consultas.js';
import {
  alertaDaLinha,
  alertasDoValeSql,
  cienteAlertaVendas,
  lerAlertasVendas,
  LOCALIZACAO_VALES,
  situacaoValeSql,
  valeVisivelSql,
} from './vales-erp.js';

const colunasOrdenacao: Record<string, SQL> = {
  emissao: sql`v.emitido_em`,
  codigo: sql`v.codigo`,
  cliente: sql`lower(fn_unaccent(coalesce(p.nome, '')))`,
  loja: sql`l.codigo`,
  valor: sql`v.valor_original`,
  saldo: sql`v.saldo`,
  validade: sql`v.validade`,
  situacao: situacaoValeSql,
};

const reais = (v: string) => `R$ ${v.replace('.', ',')}`;
const numeroCaixaDoCodigo = sql`substring(v.codigo from 5 for 2)::int`;

/** As colunas do vale (alias `v`, a loja de emissão `l`, o cliente `p`); nunca o `conferencia_hash` (D214). */
const COLUNAS_VALE = sql`v.id, v.codigo, v.tipo, v.origem_tipo, v.pessoa_id, p.nome as pessoa_nome, v.loja_emissao_id,
  l.codigo as loja_codigo, l.nome as loja_nome, ${numeroCaixaDoCodigo} as numero_caixa,
  v.valor_original::text as valor_original, v.saldo::text as saldo, v.validade::text as validade, v.status,
  ${situacaoValeSql} as situacao, v.emitido_em`;

function resumoDaLinha(r: Record<string, unknown>): ValeResumo {
  return {
    id: r.id as string,
    codigo: r.codigo as string,
    tipo: r.tipo as string,
    origemTipo: r.origem_tipo as string,
    pessoaId: texto(r.pessoa_id),
    pessoaNome: texto(r.pessoa_nome),
    lojaId: r.loja_emissao_id as string,
    lojaCodigo: Number(r.loja_codigo),
    lojaNome: r.loja_nome as string,
    numeroCaixa: Number(r.numero_caixa),
    valorOriginal: r.valor_original as string,
    saldo: r.saldo as string,
    validade: r.validade as string,
    status: r.status as string,
    situacao: r.situacao as SituacaoVale,
    emitidoEm: iso(r.emitido_em)!,
  };
}

/**
 * Vendas › Vales (ERP 15.4.4; Fase 3, F3-B50; README da API › decisão 274): a listagem com a situação derivada (D88),
 * o detalhe com o extrato, as reservas e os alertas, o cancelamento e a liberação de reserva (`vendas.cancelar`, com o
 * motivo e a auditoria) e o "Ciente" dos alertas de vale (D231). A loja permitida é a de emissão do vale na listagem,
 * no cancelamento e na liberação; o detalhe abre também para a loja de um alerta do vale ou de um caixa que o usou
 * (`valeVisivelSql`: o link do alerta no Dashboard). Nenhuma resposta leva o `conferencia_hash` (D214), só se o vale tem
 * a conferência.
 */
@Controller('vales')
export class ValesController {
  constructor(@Inject(SERVICOS) private readonly s: Servicos) {}

  @Permissao('vendas.ver')
  @Get()
  async listar(@Query() query: unknown, @Sessao() sessao: SessaoErp): Promise<PaginaVales> {
    const q = validar(filtroValesSchema, query);
    const ordem = ordemDaQuery(q, colunasOrdenacao, 'emissao:desc', sql`v.id`);
    const { limite, deslocamento } = limiteDeslocamento(q);
    const c: SQL[] = [sql`v.excluido_em is null`];
    if (q.lojaId) {
      if (!lojaPermitida(sessao, q.lojaId))
        throw ErroApi.semPermissao('A loja está fora das suas lojas permitidas.');
      c.push(sql`v.loja_emissao_id = ${q.lojaId}`);
    }
    const visivel = lojaVisivel(sessao, sql`v.loja_emissao_id`);
    if (visivel) c.push(visivel);
    const codigo = q.codigo?.trim().toUpperCase();
    if (codigo) {
      // O código inteiro (lido pelo leitor) é exato; um pedaço (os dígitos do meio, o sequencial) é por trecho.
      if (/^VC\d{12}$/.test(codigo)) c.push(sql`v.codigo = ${codigo}`);
      else c.push(sql`v.codigo like ${contem(codigo)}`);
    }
    if (q.clienteId) c.push(sql`v.pessoa_id = ${q.clienteId}`);
    const termo = contem(q.cliente);
    if (termo) {
      const digitos = q.cliente!.replace(/\D/g, '');
      c.push(sql`(p.busca like lower(fn_unaccent(${termo}))
        ${digitos.length >= 11 ? sql`or p.cpf_cnpj = ${digitos}` : sql``})`);
    }
    if (q.tipo) c.push(sql`v.tipo = ${q.tipo}`);
    if (q.situacao !== 'todas') c.push(sql`${situacaoValeSql} = ${q.situacao}`);
    if (q.dataInicial)
      c.push(sql`(v.emitido_em at time zone l.fuso_horario)::date >= ${q.dataInicial}::date`);
    if (q.dataFinal) c.push(sql`(v.emitido_em at time zone l.fuso_horario)::date <= ${q.dataFinal}::date`);
    const onde = sql.join(c, sql` and `);
    const de = sql`from vales v join lojas l on l.id = v.loja_emissao_id left join pessoas p on p.id = v.pessoa_id`;
    return this.s.tenancy.cx().consulta(async (db) => {
      const [{ rows }, { rows: totais }] = await Promise.all([
        db.execute<Record<string, unknown>>(sql`
          select ${COLUNAS_VALE} ${de} where ${onde}
           order by ${sql.join(ordem, sql`, `)} limit ${limite} offset ${deslocamento}`),
        db.execute<{ quantidade: number; saldo: string }>(sql`
          select count(*)::int as quantidade,
                 coalesce(sum(v.saldo) filter (where v.status <> 'cancelado' and v.saldo > 0), 0)::numeric(15,2)::text
                   as saldo
            ${de} where ${onde}`),
      ]);
      return {
        itens: rows.map(resumoDaLinha),
        total: totais[0]?.quantidade ?? 0,
        pagina: q.pagina,
        tamanho: q.tamanho,
        totais: { quantidade: totais[0]?.quantidade ?? 0, saldoEmAberto: totais[0]?.saldo ?? '0.00' },
      };
    });
  }

  /**
   * Os `VALE_DESCONHECIDO` abertos (aviso; D231) das lojas permitidas: o caixa usou um vale que a nuvem ainda não tem.
   * Fecham sozinhos quando o vale chega; o "Ciente" fecha à mão (o vale que se perdeu numa restauração do caixa).
   */
  @Permissao('vendas.ver')
  @Get('alertas')
  async alertasDesconhecidos(@Sessao() sessao: SessaoErp): Promise<AlertaValeDesconhecido[]> {
    const visivel = lojaVisivel(sessao, sql`a.loja_id`);
    return this.s.tenancy.cx().consulta(async (db) => {
      const { rows } = await db.execute<Record<string, unknown>>(sql`
        select a.id, a.tipo, a.severidade, a.titulo, a.mensagem, la.nome as loja_nome, a.criado_em, a.resolvido_em,
               null as resolvido_por_nome, a.resolucao, a.dados ->> 'vale_id' as vale_id,
               a.dados ->> 'valor' as valor, c.numero as numero_caixa
          from alertas a left join lojas la on la.id = a.loja_id
          left join terminais t on t.id = (a.dados ->> 'terminal_id')::uuid
          left join caixas c on c.id = t.caixa_id
         where a.tipo = ${ALERTA_VALE_DESCONHECIDO} and a.resolvido_em is null and a.excluido_em is null
           ${visivel ? sql`and ${visivel}` : sql``}
         order by a.criado_em desc
         limit 200`);
      return rows.map((r) => ({
        ...alertaDaLinha(r),
        valeId: texto(r.vale_id),
        valor: texto(r.valor),
        numeroCaixa: r.numero_caixa === null || r.numero_caixa === undefined ? null : Number(r.numero_caixa),
      }));
    });
  }

  @Permissao('vendas.ver')
  @Get(':id')
  async detalhar(@Param('id') id: string, @Sessao() sessao: SessaoErp): Promise<ValeDetalhe> {
    const valeId = validar(z.uuid(), id);
    const visivel = valeVisivelSql(sessao);
    return this.s.tenancy.cx().consulta(async (db) => {
      const { rows } = await db.execute<Record<string, unknown>>(sql`
        select ${COLUNAS_VALE}, v.terminal_emissao_id, t.descricao as terminal_descricao, ue.nome as emitido_por_nome,
               v.origem_id, v.conferencia_hash is not null as com_conferencia, v.cancelado_em,
               uc.nome as cancelado_por_nome, v.motivo_cancelamento,
               coalesce(case when v.origem_tipo = 'venda' then v.origem_id end, tr.venda_origem_id) as origem_venda_id,
               (select coalesce(sum(r.valor), 0)::numeric(15,2)::text from reservas_vale r
                 where r.vale_id = v.id and r.status = 'ativa') as reservado
          from vales v join lojas l on l.id = v.loja_emissao_id
          left join pessoas p on p.id = v.pessoa_id
          left join terminais t on t.id = v.terminal_emissao_id
          left join usuarios ue on ue.id = v.emitido_por_id
          left join usuarios uc on uc.id = v.cancelado_por_id
          left join trocas tr on v.origem_tipo = 'troca' and tr.id = v.origem_id
         where v.id = ${valeId} and v.excluido_em is null ${visivel ? sql`and ${visivel}` : sql``}`);
      const v = rows[0];
      if (!v) throw ErroApi.naoEncontrado('Vale não encontrado.');
      const origemVendaId = texto(v.origem_venda_id);
      const [{ rows: movimentos }, { rows: reservas }, alertas, { rows: origem }] = await Promise.all([
        db.execute<Record<string, unknown>>(sql`
          select mv.id, mv.tipo, mv.valor::text as valor, mv.ocorrido_em, mv.venda_id, vd.numero_exibicao as venda_numero,
                 mv.troca_id, c.numero as numero_caixa, lm.nome as loja_nome, u.nome as usuario_nome,
                 (sum(mv.valor) over (order by mv.ocorrido_em, mv.id))::numeric(15,2)::text as saldo_apos
            from movimentos_vale mv
            left join vendas vd on vd.id = mv.venda_id
            left join terminais t on t.id = mv.terminal_id
            left join caixas c on c.id = t.caixa_id
            left join lojas lm on lm.id = t.loja_id
            left join usuarios u on u.id = mv.usuario_id
           where mv.vale_id = ${valeId}
           order by mv.ocorrido_em, mv.id`),
        db.execute<Record<string, unknown>>(sql`
          (select r.id, r.valor::text as valor, r.status, c.numero as numero_caixa, lr.nome as loja_nome,
                  t.descricao as terminal_descricao, r.venda_id, r.pagamento_venda_id, r.criado_em, r.expira_em,
                  r.em_uso_desde
             from reservas_vale r join terminais t on t.id = r.terminal_id
             left join caixas c on c.id = t.caixa_id left join lojas lr on lr.id = t.loja_id
            where r.vale_id = ${valeId} and r.status = 'ativa' order by r.criado_em desc)
          union all
          (select r.id, r.valor::text as valor, r.status, c.numero as numero_caixa, lr.nome as loja_nome,
                  t.descricao as terminal_descricao, r.venda_id, r.pagamento_venda_id, r.criado_em, r.expira_em,
                  r.em_uso_desde
             from reservas_vale r join terminais t on t.id = r.terminal_id
             left join caixas c on c.id = t.caixa_id left join lojas lr on lr.id = t.loja_id
            where r.vale_id = ${valeId} and r.status <> 'ativa' order by r.criado_em desc limit 20)`),
        lerAlertasVendas(db, alertasDoValeSql(valeId)),
        origemVendaId
          ? db.execute<{ numero: string }>(
              sql`select numero_exibicao as numero from vendas where id = ${origemVendaId}`,
            )
          : Promise.resolve({ rows: [] as { numero: string }[] }),
      ]);
      return {
        ...resumoDaLinha(v),
        terminalEmissaoId: texto(v.terminal_emissao_id),
        terminalEmissaoDescricao: texto(v.terminal_descricao),
        emitidoPorNome: texto(v.emitido_por_nome),
        origemId: texto(v.origem_id),
        origemVendaId,
        origemVendaNumero: origem[0]?.numero ?? null,
        comConferencia: v.com_conferencia === true,
        canceladoEm: iso(v.cancelado_em),
        canceladoPorNome: texto(v.cancelado_por_nome),
        motivoCancelamento: texto(v.motivo_cancelamento),
        reservado: v.reservado as string,
        lojaEmissaoPermitida: lojaPermitida(sessao, v.loja_emissao_id as string),
        movimentos: movimentos.map((m) => ({
          id: m.id as string,
          tipo: m.tipo as string,
          valor: m.valor as string,
          saldoApos: m.saldo_apos as string,
          ocorridoEm: iso(m.ocorrido_em)!,
          vendaId: texto(m.venda_id),
          vendaNumero: texto(m.venda_numero),
          trocaId: texto(m.troca_id),
          numeroCaixa:
            m.numero_caixa === null || m.numero_caixa === undefined ? null : Number(m.numero_caixa),
          lojaNome: texto(m.loja_nome),
          usuarioNome: texto(m.usuario_nome),
        })),
        reservas: reservas.map((r) => ({
          id: r.id as string,
          valor: r.valor as string,
          status: r.status as string,
          numeroCaixa:
            r.numero_caixa === null || r.numero_caixa === undefined ? null : Number(r.numero_caixa),
          lojaNome: texto(r.loja_nome),
          terminalDescricao: texto(r.terminal_descricao),
          vendaId: r.venda_id as string,
          pagamentoVendaId: r.pagamento_venda_id as string,
          criadaEm: iso(r.criado_em)!,
          expiraEm: iso(r.expira_em)!,
          emUsoDesde: iso(r.em_uso_desde),
        })),
        alertas: alertas.map(alertaDaLinha),
      };
    });
  }

  /**
   * Cancela o vale (`vendas.cancelar`, o motivo; ERP 15.4.4): a 7300001 primeiro (`travaVersao`: o vale desce aos
   * caixas no fluxo `pessoas`, e o caixa passa a recusá-lo), depois a linha do vale e as reservas ativas, que passam a
   * `liberada` (o caixa online que ia usá-lo recebe a recusa ao confirmar). O movimento `cancelamento` zera o saldo
   * positivo (−saldo, a mesma regra do cancelamento no caixa). O vale com **saldo negativo** não se cancela: o alerta
   * crítico dele se resolve com o "Ciente" (cancelar zeraria a dívida e fecharia o alerta sem ninguém conferir). A
   * **reserva em uso** (`em_uso_desde`: o caixa já gravou o pagamento e a venda ainda não chegou) também recusa (409
   * `reserva_em_uso`): esse valor já foi gasto, e cancelar o saldo inteiro deixaria o vale negativo quando a venda
   * chegasse (um alerta de uso duplo falso e um avulso "com o saldo" pago em dobro). Espera-se o caixa sincronizar, ou
   * libera-se a reserva antes, de propósito. Com o vale travado, o PUT em-uso e o heartbeat (que travam o vale antes da
   * reserva) esperam este commit e encontram a reserva liberada. O uso depois do cancelamento (um caixa sem internet)
   * abre o `VALE_INVALIDO_UTILIZADO`.
   */
  @Permissao('vendas.ver', 'vendas.cancelar')
  @Post(':id/cancelar')
  @HttpCode(200)
  async cancelar(
    @Param('id') id: string,
    @Body() corpo: unknown,
    @Sessao() sessao: SessaoErp,
    @Req() req: RequisicaoGenesis,
  ): Promise<ValeDetalhe> {
    const valeId = validar(z.uuid(), id);
    const dados = validar(cancelarValeSchema, corpo ?? {});
    const origem = origemDaRequisicao(req);
    await this.s.tenancy.cx().transacao(
      async (tx) => {
        const vale = (await travarVales(tx, [valeId])).get(valeId);
        if (!vale || vale.excluidoEm) throw ErroApi.naoEncontrado('Vale não encontrado.');
        if (!lojaPermitida(sessao, vale.lojaEmissaoId))
          throw ErroApi.semPermissao('O vale é de uma loja fora das suas lojas permitidas.');
        if (vale.canceladoEm)
          throw new ErroApi('CONFLITO', `O vale ${vale.codigo} já está cancelado.`, {
            detalhes: { codigo: 'ja_cancelado' },
          });
        if (dec(vale.saldo).lt(0))
          throw new ErroApi(
            'REGRA_NEGOCIO',
            `O vale ${vale.codigo} está com saldo negativo (${reais(vale.saldo)}): confira as utilizações e marque o ` +
              'alerta como ciente em vez de cancelar.',
            { detalhes: { codigo: 'saldo_negativo' } },
          );
        const { rows: emUso } = await tx.execute<{ valor: string; numero_caixa: number | null }>(sql`
          select r.valor::text as valor, c.numero as numero_caixa
            from reservas_vale r left join terminais t on t.id = r.terminal_id left join caixas c on c.id = t.caixa_id
           where r.vale_id = ${valeId} and r.status = 'ativa' and r.em_uso_desde is not null
           order by r.criado_em
           for update of r`);
        if (emUso.length) {
          const total = emUso.reduce((soma, r) => soma.plus(r.valor), dec(0));
          const caixas = [
            ...new Set(
              emUso.map((r) =>
                r.numero_caixa === null ? 'um caixa' : `o caixa ${String(r.numero_caixa).padStart(2, '0')}`,
              ),
            ),
          ].join(', ');
          throw new ErroApi(
            'CONFLITO',
            `${caixas.charAt(0).toUpperCase()}${caixas.slice(1)} já gravou ${reais(decTexto(total, 2))} pagos com o vale ` +
              `${vale.codigo} e ainda não enviou a venda: espere o caixa sincronizar para cancelar o vale (o valor ` +
              'já foi gasto). Se o caixa não vai mais sincronizar, libere a reserva antes, ciente de que a venda, se ' +
              'chegar, deixa o saldo negativo.',
            { detalhes: { codigo: 'reserva_em_uso', valor_em_uso: decTexto(total, 2) } },
          );
        }
        const agora = new Date();
        await tx
          .update(vales)
          .set({
            canceladoEm: agora,
            canceladoPorId: sessao.usuarioId,
            motivoCancelamento: dados.motivo,
            status: 'cancelado',
            atualizadoEm: agora,
          })
          .where(sql`${vales.id} = ${valeId}`);
        const { rows: liberadas } = await tx.execute<{ id: string; valor: string; terminal_id: string }>(sql`
          update reservas_vale set status = 'liberada', liberada_em = now(), atualizado_em = now()
           where vale_id = ${valeId} and status = 'ativa'
          returning id, valor::text as valor, terminal_id`);
        if (dec(vale.saldo).gt(0)) {
          await tx.insert(movimentosVale).values({
            valeId,
            tipo: 'cancelamento',
            valor: decTexto(dec(vale.saldo).negated(), 2),
            usuarioId: sessao.usuarioId,
            ocorridoEm: agora,
          });
        }
        const saldo = await recalcularSaldoVale({ tx }, valeId);
        await this.s.auditoria.registrar(tx, origem, {
          acao: 'cancelar',
          entidade: 'vales',
          registroId: valeId,
          localizacao: LOCALIZACAO_VALES,
          lojaId: vale.lojaEmissaoId,
          descricao:
            `Vale ${vale.codigo} cancelado no ERP com saldo de ${reais(vale.saldo)}` +
            `${liberadas.length ? ` (${liberadas.length} reserva(s) de caixa liberada(s))` : ''}: ${dados.motivo}`,
          antes: { status: vale.status, saldo: vale.saldo },
          depois: {
            status: saldo.status,
            saldo: saldo.saldo,
            motivo_cancelamento: dados.motivo,
            ...(liberadas.length
              ? {
                  reservas_liberadas: liberadas.map((r) => ({
                    reserva_id: r.id,
                    valor: r.valor,
                    terminal_id: r.terminal_id,
                  })),
                }
              : {}),
          },
        });
      },
      { travaVersao: true },
    );
    return this.detalhar(valeId, sessao);
  }

  /**
   * Libera a reserva ativa de um caixa online (`vendas.cancelar`, o motivo; SYNC 14.4): o caixa travou ou desligou
   * com o vale reservado e o saldo ficou preso até a reserva expirar (o "em uso" segura até `pdv.dias_max_offline`
   * dias). O vale travado antes da reserva (a ordem das travas). Se o caixa ainda gravar o pagamento, a utilização
   * entra pelo `venda.finalizada` mesmo sem a reserva (e o saldo pode ficar negativo, com o alerta).
   */
  @Permissao('vendas.ver', 'vendas.cancelar')
  @Post(':id/liberar-reserva')
  @HttpCode(200)
  async liberarReserva(
    @Param('id') id: string,
    @Body() corpo: unknown,
    @Sessao() sessao: SessaoErp,
    @Req() req: RequisicaoGenesis,
  ): Promise<ValeDetalhe> {
    const valeId = validar(z.uuid(), id);
    const dados = validar(liberarReservaValeSchema, corpo ?? {});
    const origem = origemDaRequisicao(req);
    await this.s.tenancy.cx().transacao(async (tx) => {
      const vale = (await travarVales(tx, [valeId])).get(valeId);
      if (!vale || vale.excluidoEm) throw ErroApi.naoEncontrado('Vale não encontrado.');
      if (!lojaPermitida(sessao, vale.lojaEmissaoId))
        throw ErroApi.semPermissao('O vale é de uma loja fora das suas lojas permitidas.');
      const { rows } = await tx.execute<{
        id: string;
        status: string;
        valor: string;
        terminal_id: string;
        numero_caixa: number | null;
        em_uso_desde: string | null;
        pagamento_venda_id: string;
      }>(sql`
        select r.id, r.status, r.valor::text as valor, r.terminal_id, c.numero as numero_caixa, r.em_uso_desde,
               r.pagamento_venda_id
          from reservas_vale r left join terminais t on t.id = r.terminal_id left join caixas c on c.id = t.caixa_id
         where r.id = ${dados.reservaId} and r.vale_id = ${valeId}
         for update of r`);
      const r = rows[0];
      if (!r) throw ErroApi.naoEncontrado('Reserva não encontrada neste vale.');
      if (r.status !== 'ativa')
        throw new ErroApi('CONFLITO', 'A reserva já não está ativa (foi consumida, liberada ou expirou).', {
          detalhes: { codigo: 'reserva_inativa', status: r.status },
        });
      await tx.execute(sql`
        update reservas_vale set status = 'liberada', liberada_em = now(), atualizado_em = now() where id = ${r.id}`);
      const caixa = r.numero_caixa === null ? 'caixa' : `caixa ${String(r.numero_caixa).padStart(2, '0')}`;
      await this.s.auditoria.registrar(tx, origem, {
        acao: 'liberacao',
        entidade: 'vales',
        registroId: valeId,
        localizacao: `${LOCALIZACAO_VALES} › Liberar reserva`,
        lojaId: vale.lojaEmissaoId,
        descricao: `Reserva de ${reais(r.valor)} do ${caixa} no vale ${vale.codigo} liberada no ERP: ${dados.motivo}`,
        antes: { reserva_id: r.id, status: 'ativa' },
        depois: {
          reserva_id: r.id,
          status: 'liberada',
          valor: r.valor,
          terminal_id: r.terminal_id,
          pagamento_venda_id: r.pagamento_venda_id,
          em_uso_desde: r.em_uso_desde ? new Date(r.em_uso_desde).toISOString() : null,
          motivo: dados.motivo,
        },
      });
    });
    return this.detalhar(valeId, sessao);
  }

  /** O "Ciente" de um alerta de vale (D231; `vendas.cancelar`): o crítico do painel e o desconhecido da tela de Vales. */
  @Permissao('vendas.ver', 'vendas.cancelar')
  @Post('alertas/:alertaId/ciente')
  @HttpCode(204)
  async ciente(
    @Param('alertaId') alertaId: string,
    @Body() corpo: unknown,
    @Sessao() sessao: SessaoErp,
    @Req() req: RequisicaoGenesis,
  ): Promise<void> {
    const id = validar(z.uuid(), alertaId);
    const dados = validar(cienteAlertaSchema, corpo ?? {});
    await this.s.tenancy
      .cx()
      .transacao((tx) =>
        cienteAlertaVendas(
          tx,
          { auditoria: this.s.auditoria, origem: origemDaRequisicao(req) },
          sessao,
          id,
          dados,
          LOCALIZACAO_VALES,
        ),
      );
  }
}
