import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Param,
  Post,
  Put,
  Query,
  Res,
  type Type,
} from '@nestjs/common';
import {
  alteracaoContaSchema,
  cancelamentoParcelaSchema,
  EXPORTACAO_CONTAS,
  filtroContasSchema,
  gravacaoContaSchema,
  limiteDeslocamento,
  renegociacaoSchema,
  type ContaFinanceiraDetalhe,
  type ListagemContas,
  type OpcoesContas,
  type TipoContaFinanceira,
} from '@genesis/shared';
import type { Response } from 'express';
import { z } from 'zod';
import type { SessaoErp } from '../auth/auth.service.js';
import { Permissao } from '../autorizacao/decorators.js';
import { CorpoGrande } from '../comum/corpo-json.js';
import { ErroApi } from '../comum/erros.js';
import { origemDaRequisicao, Req, Sessao, type RequisicaoGenesis } from '../comum/requisicao.js';
import { SERVICOS } from '../comum/tokens-nest.js';
import { validar } from '../comum/zod.js';
import type { Servicos } from '../servicos.js';
import type { DbEmpresa } from '../tenancy/tenancy.js';
import type { DepsFinanceiro } from './comum.js';
import { listarContas } from './contas-listagem.js';
import { opcoesContas } from './contas-opcoes.js';
import {
  alterarConta,
  cancelarParcelaErp,
  detalheConta,
  excluirContaErp,
  lancarConta,
  lerConta,
} from './contas-servico.js';
import { desfazerRenegociacao, renegociarParcelas, type Renegociada } from './renegociacao.js';

function validarId(bruto: string, mensagem = 'Conta não encontrada.'): string {
  const r = z.uuid().safeParse(bruto);
  if (!r.success) throw ErroApi.naoEncontrado(mensagem);
  return r.data.toLowerCase();
}

/**
 * As rotas de Contas a pagar (`/contas-pagar`) e Contas a receber (`/contas-receber`) (Fase 4, F4-B7; ERP 14.2, 14.3,
 * 14.5; README da API › decisão 314): a mesma classe para os dois tipos, com as permissões `contas_pagar.*` e
 * `contas_receber.*`. As gravações do receber pegam a 7300001 (`travaVersao`): a conta de forma de crédito (a prazo, o
 * crédito do funcionário, o boleto) refaz o crédito do cliente, que desce ao PDV. As do pagar não mexem no crédito.
 */
function controllerContas(tipo: TipoContaFinanceira): Type<unknown> {
  const recurso = tipo === 'pagar' ? 'contas_pagar' : 'contas_receber';
  const travaVersao = tipo === 'receber';

  @Controller(tipo === 'pagar' ? 'contas-pagar' : 'contas-receber')
  class ContasController {
    constructor(@Inject(SERVICOS) readonly s: Servicos) {}

    deps(req: RequisicaoGenesis): DepsFinanceiro {
      return { auditoria: this.s.auditoria, origem: origemDaRequisicao(req) };
    }

    gravar<T>(fn: (tx: DbEmpresa) => Promise<T>): Promise<T> {
      return this.s.tenancy.cx().transacao(fn, { travaVersao });
    }

    async detalhe(id: string, sessao: SessaoErp, avisos?: string[]): Promise<ContaFinanceiraDetalhe> {
      const d = await this.s.tenancy.cx().consulta((db) => detalheConta(db, id, sessao));
      return avisos ? { ...d, avisos } : d;
    }

    /** Uma linha por parcela, com os totais do rodapé; sem datas, o Vencimento é o mês atual (no fuso da empresa). */
    @Permissao(`${recurso}.ver`)
    @Get()
    async listar(@Query() query: unknown, @Sessao() sessao: SessaoErp): Promise<ListagemContas> {
      const f = validar(filtroContasSchema, query);
      const { limite, deslocamento } = limiteDeslocamento(f);
      return this.s.tenancy.cx().consulta((db) => listarContas(db, sessao, tipo, f, limite, deslocamento));
    }

    /** A exportação da listagem (os mesmos filtros e a mesma ordem; o acesso é do provedor). Antes do `:id`. */
    @Permissao(`${recurso}.ver`)
    @Get('exportacao')
    async exportar(
      @Query() query: Record<string, unknown>,
      @Sessao() sessao: SessaoErp,
      @Req() req: RequisicaoGenesis,
      @Res({ passthrough: true }) res: Response,
    ) {
      const r = await this.s.exportacoes.exportar(
        sessao,
        origemDaRequisicao(req),
        EXPORTACAO_CONTAS[tipo],
        query ?? {},
      );
      if (r.tipo === 'arquivo') return r.arquivo;
      res.status(202);
      return r.tarefa;
    }

    /**
     * O que os filtros e o formulário leem (F4-B9): os planos do tipo e de passivo, as formas e as contas correntes
     * visíveis. Antes do `:id`.
     */
    @Permissao(`${recurso}.ver`)
    @Get('opcoes')
    async opcoes(@Sessao() sessao: SessaoErp): Promise<OpcoesContas> {
      return this.s.tenancy.cx().consulta((db) => opcoesContas(db, sessao, tipo));
    }

    @Permissao(`${recurso}.ver`)
    @Get(':id')
    async obter(@Param('id') idBruto: string, @Sessao() sessao: SessaoErp): Promise<ContaFinanceiraDetalhe> {
      const id = validarId(idBruto);
      await this.s.tenancy.cx().consulta((db) => lerConta(db, id, tipo, sessao));
      return this.detalhe(id, sessao);
    }

    @Permissao(`${recurso}.criar`)
    @CorpoGrande()
    @Post()
    @HttpCode(201)
    async criar(
      @Body() corpo: unknown,
      @Sessao() sessao: SessaoErp,
      @Req() req: RequisicaoGenesis,
    ): Promise<ContaFinanceiraDetalhe> {
      const dados = validar(gravacaoContaSchema, corpo);
      const r = await this.gravar((tx) => lancarConta(tx, this.deps(req), sessao, tipo, dados));
      return this.detalhe(r.id, sessao, r.avisos);
    }

    @Permissao(`${recurso}.editar`)
    @CorpoGrande()
    @Put(':id')
    async alterar(
      @Param('id') idBruto: string,
      @Body() corpo: unknown,
      @Sessao() sessao: SessaoErp,
      @Req() req: RequisicaoGenesis,
    ): Promise<ContaFinanceiraDetalhe> {
      const id = validarId(idBruto);
      const dados = validar(alteracaoContaSchema, corpo);
      const r = await this.gravar((tx) => alterarConta(tx, this.deps(req), sessao, tipo, id, dados));
      return this.detalhe(r.id, sessao, r.avisos);
    }

    @Permissao(`${recurso}.excluir`)
    @Delete(':id')
    @HttpCode(204)
    async excluir(
      @Param('id') idBruto: string,
      @Sessao() sessao: SessaoErp,
      @Req() req: RequisicaoGenesis,
    ): Promise<void> {
      const id = validarId(idBruto);
      await this.gravar((tx) => excluirContaErp(tx, this.deps(req), sessao, tipo, id));
    }

    /** O cancelamento da parcela (ERP 14.2: a permissão de excluir), com o motivo. */
    @Permissao(`${recurso}.excluir`)
    @Post(':id/parcelas/:parcelaId/cancelar')
    @HttpCode(200)
    async cancelarParcela(
      @Param('id') idBruto: string,
      @Param('parcelaId') parcelaBruta: string,
      @Body() corpo: unknown,
      @Sessao() sessao: SessaoErp,
      @Req() req: RequisicaoGenesis,
    ): Promise<ContaFinanceiraDetalhe> {
      const id = validarId(idBruto);
      const parcelaId = validarId(parcelaBruta, 'Parcela não encontrada.');
      const { motivo, versao } = validar(cancelamentoParcelaSchema, corpo);
      await this.gravar((tx) =>
        cancelarParcelaErp(tx, this.deps(req), sessao, tipo, id, parcelaId, motivo, versao),
      );
      return this.detalhe(id, sessao);
    }

    /** A renegociação (criar a conta nova e mudar as antigas: as duas permissões). */
    @Permissao(`${recurso}.criar`, `${recurso}.editar`)
    @CorpoGrande()
    @Post('renegociacoes')
    @HttpCode(201)
    async renegociar(
      @Body() corpo: unknown,
      @Sessao() sessao: SessaoErp,
      @Req() req: RequisicaoGenesis,
    ): Promise<Renegociada> {
      const dados = validar(renegociacaoSchema, corpo);
      return this.gravar((tx) => renegociarParcelas(tx, this.deps(req), sessao, tipo, dados));
    }

    @Permissao(`${recurso}.criar`, `${recurso}.editar`)
    @Post(':id/desfazer-renegociacao')
    @HttpCode(204)
    async desfazerRenegociacao(
      @Param('id') idBruto: string,
      @Sessao() sessao: SessaoErp,
      @Req() req: RequisicaoGenesis,
    ): Promise<void> {
      const id = validarId(idBruto);
      await this.gravar((tx) => desfazerRenegociacao(tx, this.deps(req), sessao, tipo, id));
    }
  }
  return ContasController;
}

export const ContasPagarController = controllerContas('pagar');
export const ContasReceberController = controllerContas('receber');
