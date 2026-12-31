import { Body, Controller, Get, HttpCode, Inject, Param, Post, Put, type Type } from '@nestjs/common';
import {
  alteracaoValorCobrancaSchema,
  cobrancaRecorrenteSchema,
  encerramentoCobrancaSchema,
  type RespostaCobrancaRecorrente,
  type TipoContaFinanceira,
} from '@genesis/shared';
import { z } from 'zod';
import type { SessaoErp } from '../auth/auth.service.js';
import { Permissao } from '../autorizacao/decorators.js';
import { ErroApi } from '../comum/erros.js';
import { origemDaRequisicao, Req, Sessao, type RequisicaoGenesis } from '../comum/requisicao.js';
import { SERVICOS } from '../comum/tokens-nest.js';
import { validar } from '../comum/zod.js';
import type { Servicos } from '../servicos.js';
import type { DbEmpresa } from '../tenancy/tenancy.js';
import {
  alterarValorCobranca,
  criarCobranca,
  detalheCobranca,
  encerrarCobranca,
  type CobrancaGravada,
} from './cobrancas-recorrentes.js';
import type { DepsFinanceiro } from './comum.js';

function validarId(bruto: string): string {
  const r = z.uuid().safeParse(bruto);
  if (!r.success) throw ErroApi.naoEncontrado('Recorrência não encontrada.');
  return r.data.toLowerCase();
}

/**
 * As rotas da recorrência mensal (Fase 4, F4-B10; ERP 14.2, 14.3.1; README da API › decisão 317), por tipo como as
 * contas: `/contas-receber/cobrancas-recorrentes` ("Criar cobranças mensais") e `/contas-pagar/cobrancas-recorrentes`
 * ("Repetir mensalmente"), com as permissões das contas do tipo: criar (`*.criar`), ver (`*.ver`), alterar o valor
 * (`*.editar`) e encerrar (`*.editar` e `*.excluir`: muda a recorrência e cancela as contas futuras). As do receber
 * pegam a 7300001 (`travaVersao`): a conta de forma de crédito refaz o crédito do cliente, que desce ao PDV.
 */
function controllerCobrancas(tipo: TipoContaFinanceira): Type<unknown> {
  const recurso = tipo === 'pagar' ? 'contas_pagar' : 'contas_receber';
  const travaVersao = tipo === 'receber';

  @Controller(`${tipo === 'pagar' ? 'contas-pagar' : 'contas-receber'}/cobrancas-recorrentes`)
  class CobrancasRecorrentesController {
    constructor(@Inject(SERVICOS) readonly s: Servicos) {}

    deps(req: RequisicaoGenesis): DepsFinanceiro {
      return { auditoria: this.s.auditoria, origem: origemDaRequisicao(req) };
    }

    async gravar(
      fn: (tx: DbEmpresa) => Promise<CobrancaGravada>,
      sessao: SessaoErp,
    ): Promise<RespostaCobrancaRecorrente> {
      const r = await this.s.tenancy.cx().transacao(fn, { travaVersao });
      const cobranca = await this.s.tenancy.cx().consulta((db) => detalheCobranca(db, r.id, tipo, sessao));
      return { cobranca, contas: r.contas, ignoradas: r.ignoradas, geradas: r.geradas };
    }

    @Permissao(`${recurso}.criar`)
    @Post()
    @HttpCode(201)
    async criar(
      @Body() corpo: unknown,
      @Sessao() sessao: SessaoErp,
      @Req() req: RequisicaoGenesis,
    ): Promise<RespostaCobrancaRecorrente> {
      const dados = validar(cobrancaRecorrenteSchema, corpo);
      return this.gravar((tx) => criarCobranca(tx, this.deps(req), sessao, tipo, dados), sessao);
    }

    @Permissao(`${recurso}.ver`)
    @Get(':id')
    async obter(@Param('id') idBruto: string, @Sessao() sessao: SessaoErp) {
      const id = validarId(idBruto);
      return this.s.tenancy.cx().consulta((db) => detalheCobranca(db, id, tipo, sessao));
    }

    /** "Alterar valor a partir de <mês>": a recorrência e as contas em aberto do mês em diante. */
    @Permissao(`${recurso}.editar`)
    @Put(':id')
    async alterar(
      @Param('id') idBruto: string,
      @Body() corpo: unknown,
      @Sessao() sessao: SessaoErp,
      @Req() req: RequisicaoGenesis,
    ): Promise<RespostaCobrancaRecorrente> {
      const id = validarId(idBruto);
      const dados = validar(alteracaoValorCobrancaSchema, corpo);
      return this.gravar((tx) => alterarValorCobranca(tx, this.deps(req), sessao, tipo, id, dados), sessao);
    }

    /** "Encerrar recorrência": para de gerar e cancela as contas em aberto do mês em diante. */
    @Permissao(`${recurso}.editar`, `${recurso}.excluir`)
    @Post(':id/encerrar')
    @HttpCode(200)
    async encerrar(
      @Param('id') idBruto: string,
      @Body() corpo: unknown,
      @Sessao() sessao: SessaoErp,
      @Req() req: RequisicaoGenesis,
    ): Promise<RespostaCobrancaRecorrente> {
      const id = validarId(idBruto);
      const dados = validar(encerramentoCobrancaSchema, corpo);
      return this.gravar((tx) => encerrarCobranca(tx, this.deps(req), sessao, tipo, id, dados), sessao);
    }
  }
  return CobrancasRecorrentesController;
}

export const CobrancasPagarController = controllerCobrancas('pagar');
export const CobrancasReceberController = controllerCobrancas('receber');
