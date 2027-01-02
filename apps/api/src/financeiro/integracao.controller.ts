import { Controller, Get, HttpCode, Inject, Param, Post, Query, StreamableFile } from '@nestjs/common';
import {
  exportacaoQuerySchema,
  ROTULOS_GRUPO_CONFERENCIA,
  ROTULOS_TIPO_DIFERENCA,
  type DiferencaFinanceiro,
  type EstadoIntegracaoFinanceira,
} from '@genesis/shared';
import { z } from 'zod';
import type { SessaoErp } from '../auth/auth.service.js';
import { Permissao } from '../autorizacao/decorators.js';
import { ErroApi } from '../comum/erros.js';
import {
  arquivoExportacao,
  comVagaExportacao,
  garantirPodeExportar,
  type ColunaExportacao,
} from '../comum/exportacao.js';
import { origemDaRequisicao, Req, Sessao, type RequisicaoGenesis } from '../comum/requisicao.js';
import { SERVICOS } from '../comum/tokens-nest.js';
import { validar } from '../comum/zod.js';
import type { Servicos } from '../servicos.js';
import {
  conferenciaVisivel,
  lerDiferencasDaConferencia,
  PERMISSOES_CONFERIR_FINANCEIRO,
  PERMISSOES_REPROCESSAR_FINANCEIRO,
} from './integracao/retroativo-tarefa.js';

/** As colunas do Exportar das diferenças do conferir (F4-B19b). */
const COLUNAS_DIFERENCAS: ColunaExportacao<DiferencaFinanceiro>[] = [
  { rotulo: 'Tipo', valor: (d) => ROTULOS_TIPO_DIFERENCA[d.tipo] },
  { rotulo: 'O que', valor: (d) => ROTULOS_GRUPO_CONFERENCIA[d.grupo] },
  { rotulo: 'Documento', valor: (d) => d.documento, largura: 40 },
  { rotulo: 'Loja', valor: (d) => d.loja ?? '' },
  { rotulo: 'Dia', valor: (d) => (d.dia ? d.dia.split('-').reverse().join('/') : '') },
  { rotulo: 'Forma', valor: (d) => d.forma ?? '' },
  { rotulo: 'Esperado', valor: (d) => (d.esperado === null ? null : Number(d.esperado)) },
  { rotulo: 'Gravado', valor: (d) => (d.gravado === null ? null : Number(d.gravado)) },
  { rotulo: 'Detalhe', valor: (d) => d.detalhe, largura: 60 },
  { rotulo: 'Chave', valor: (d) => d.chave, largura: 60 },
];

/**
 * A integração automática do financeiro na aba Financeiro de Configurações (Fase 4, F4-B19 e F4-B19b; ERP 14.10; README
 * da API › decisões 327 e 328): o estado (a chave, o checklist de antes de ligar e as últimas execuções), o pedido de
 * "Gerar o financeiro do passado" e o de "Conferir" (a tarefa `reprocessar_financeiro`, nos dois modos) e o Exportar das
 * diferenças do conferir. Ligar a chave continua pelo `PUT /configuracoes` (F4-B15b).
 */
@Controller('financeiro/integracao')
export class IntegracaoFinanceiraController {
  constructor(@Inject(SERVICOS) private readonly s: Servicos) {}

  /** O detalhe da última conferência só para quem pode conferir, e só das lojas dele (os outros, as contagens). */
  @Permissao('configuracoes.ver')
  @Get()
  estado(@Sessao() sessao: SessaoErp): Promise<EstadoIntegracaoFinanceira> {
    return this.s.reprocessamentoFinanceiro.estado(sessao);
  }

  @Permissao(...PERMISSOES_REPROCESSAR_FINANCEIRO)
  @Post('reprocessar')
  @HttpCode(202)
  reprocessar(@Sessao() sessao: SessaoErp, @Req() req: RequisicaoGenesis): Promise<{ tarefaId: string }> {
    return this.s.reprocessamentoFinanceiro.pedir(sessao, origemDaRequisicao(req));
  }

  /**
   * O conferir pede o mesmo que ver o estado e o mesmo que gerar (F4-Q13): ele lê tudo o que o gerar gravaria. A
   * conferência é da empresa inteira; quem só vê algumas lojas lê depois só as diferenças delas.
   */
  @Permissao(...PERMISSOES_CONFERIR_FINANCEIRO)
  @Post('conferir')
  @HttpCode(202)
  conferir(@Sessao() sessao: SessaoErp, @Req() req: RequisicaoGenesis): Promise<{ tarefaId: string }> {
    return this.s.reprocessamentoFinanceiro.pedir(sessao, origemDaRequisicao(req), 'conferir');
  }

  /**
   * O Exportar das diferenças de um conferir concluído (todas as guardadas, até `LIMITE_DIFERENCAS_CONFERENCIA`, não
   * só as da tela: acima disso, a tela avisa que o arquivo traz só as primeiras), com as permissões do conferir, só das
   * lojas que a sessão vê (`conferenciaVisivel`).
   */
  @Permissao(...PERMISSOES_CONFERIR_FINANCEIRO)
  @Get('conferencias/:tarefaId/exportar')
  async exportarConferencia(
    @Param('tarefaId') tarefaId: string,
    @Query() query: unknown,
    @Sessao() sessao: SessaoErp,
  ): Promise<StreamableFile> {
    garantirPodeExportar(sessao, 'contas_receber');
    const id = validar(z.uuid(), tarefaId);
    const q = validar(exportacaoQuerySchema, query);
    return comVagaExportacao(sessao, async () => {
      const r = await this.s.tenancy.cx().consulta((db) => lerDiferencasDaConferencia(db, id));
      if (!r) throw ErroApi.naoEncontrado('A conferência não existe ou ainda não terminou.');
      return arquivoExportacao(
        q.formato,
        'Conferencia_financeiro',
        COLUNAS_DIFERENCAS,
        conferenciaVisivel(r, sessao).diferencas,
      );
    });
  }
}
