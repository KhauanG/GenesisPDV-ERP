import { Controller, Get, HttpCode, Inject, Post } from '@nestjs/common';
import type { EstadoIntegracaoFinanceira } from '@genesis/shared';
import type { SessaoErp } from '../auth/auth.service.js';
import { Permissao } from '../autorizacao/decorators.js';
import { origemDaRequisicao, Req, Sessao, type RequisicaoGenesis } from '../comum/requisicao.js';
import { SERVICOS } from '../comum/tokens-nest.js';
import type { Servicos } from '../servicos.js';
import { PERMISSOES_REPROCESSAR_FINANCEIRO } from './integracao/retroativo-tarefa.js';

/**
 * A integração automática do financeiro na aba Financeiro de Configurações (Fase 4, F4-B19; ERP 14.10; README da API ›
 * decisão 327): o estado (a chave, o checklist de antes de ligar e a última execução) e o pedido de "Gerar o
 * financeiro do passado" (a tarefa `reprocessar_financeiro`). Ligar a chave continua pelo `PUT /configuracoes`
 * (F4-B15b).
 */
@Controller('financeiro/integracao')
export class IntegracaoFinanceiraController {
  constructor(@Inject(SERVICOS) private readonly s: Servicos) {}

  @Permissao('configuracoes.ver')
  @Get()
  estado(): Promise<EstadoIntegracaoFinanceira> {
    return this.s.reprocessamentoFinanceiro.estado();
  }

  @Permissao(...PERMISSOES_REPROCESSAR_FINANCEIRO)
  @Post('reprocessar')
  @HttpCode(202)
  reprocessar(@Sessao() sessao: SessaoErp, @Req() req: RequisicaoGenesis): Promise<{ tarefaId: string }> {
    return this.s.reprocessamentoFinanceiro.pedir(sessao, origemDaRequisicao(req));
  }
}
