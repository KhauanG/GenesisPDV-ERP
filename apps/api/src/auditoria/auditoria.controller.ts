import { Controller, Get, Inject, Query } from '@nestjs/common';
import { consultaAuditoriaSchema, type RespostaAuditoria } from '@genesis/shared';
import type { SessaoErp } from '../auth/auth.service.js';
import { Permissao } from '../autorizacao/decorators.js';
import { Sessao } from '../comum/requisicao.js';
import { SERVICOS } from '../comum/tokens-nest.js';
import { validar } from '../comum/zod.js';
import type { Servicos } from '../servicos.js';
import { paginaAuditoria } from './exportacao.js';

/**
 * Histórico de um registro / tela de auditoria (ERP 1.8, 17.3). A consulta é a mesma da exportação
 * (`./exportacao.ts`, REL-B9, README da API › decisão 251): o escopo de lojas e de usuários da sessão na SQL, o
 * período até 92 dias, o registro pelo id ou pelo código e o nome de quem liberou; o `antes`/`depois` redigido para
 * quem consulta. O `Historico` dos formulários chama com `entidade`, `registro_id` e `tamanho`, como sempre.
 */
@Controller('auditoria')
export class AuditoriaController {
  constructor(@Inject(SERVICOS) private readonly s: Servicos) {}

  @Permissao('auditoria.ver')
  @Get()
  async listar(@Query() query: unknown, @Sessao() sessao: SessaoErp): Promise<RespostaAuditoria> {
    const q = validar(consultaAuditoriaSchema, query);
    return this.s.tenancy.cx().consulta((db) => paginaAuditoria(db, sessao, q));
  }
}
