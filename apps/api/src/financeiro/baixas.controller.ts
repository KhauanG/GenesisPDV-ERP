import { Body, Controller, Get, HttpCode, Inject, Param, Post, Query, type Type } from '@nestjs/common';
import {
  baixaLoteSchema,
  baixaParcelaSchema,
  compensacaoSchema,
  estornoBaixaSchema,
  type BaixaGravadaResposta,
  type CompensacaoResposta,
  type EstornoResposta,
  type LoteBaixadoResposta,
  type OpcoesBaixa,
  type ReciboBaixa,
  type SugestaoBaixaParcela,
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
  baixarDaRota,
  baixarLote,
  compensar,
  estornarDaRota,
  opcoesBaixa,
  reciboDaBaixa,
  sugestaoDaBaixa,
} from './baixas-servico.js';
import type { DepsFinanceiro } from './comum.js';

function validarId(bruto: string, mensagem: string): string {
  const r = z.uuid().safeParse(bruto);
  if (!r.success) throw ErroApi.naoEncontrado(mensagem);
  return r.data.toLowerCase();
}

const sugestaoQuerySchema = z.object({ data: z.iso.date('Data inválida').optional() });

/**
 * A baixa, a baixa em lote, o estorno e o recibo das Contas a pagar e a receber (Fase 4, F4-B8; ERP 14.4; README da API
 * › decisão 315), nos mesmos prefixos das contas (`/contas-pagar`, `/contas-receber`) e com as permissões `*.baixar`,
 * `*.estornar` e `*.ver`. Registrado **antes** do `ContasController` no `app.module.ts`: o `GET opcoes-baixa` cairia no
 * `GET :id` dele. As gravações do receber pegam a 7300001 (a parcela de crédito refaz o crédito do cliente, que desce ao
 * PDV); o estorno pega nos dois tipos, porque o da compensação estorna também a parcela a receber.
 */
function controllerBaixas(tipo: TipoContaFinanceira): Type<unknown> {
  const recurso = tipo === 'pagar' ? 'contas_pagar' : 'contas_receber';

  @Controller(tipo === 'pagar' ? 'contas-pagar' : 'contas-receber')
  class BaixasController {
    constructor(@Inject(SERVICOS) readonly s: Servicos) {}

    deps(req: RequisicaoGenesis): DepsFinanceiro {
      return { auditoria: this.s.auditoria, origem: origemDaRequisicao(req) };
    }

    gravar<T>(fn: (tx: DbEmpresa) => Promise<T>, travaVersao = tipo === 'receber'): Promise<T> {
      return this.s.tenancy.cx().transacao(fn, { travaVersao });
    }

    /** As contas correntes e as formas do modal Baixar (a uma e a em lote). */
    @Permissao(`${recurso}.baixar`)
    @Get('opcoes-baixa')
    async opcoes(@Sessao() sessao: SessaoErp): Promise<OpcoesBaixa> {
      return this.s.tenancy.cx().consulta((db) => opcoesBaixa(db, sessao));
    }

    /** O saldo, os juros e a multa sugeridos para a data (sem data, hoje na loja) e os padrões do modal. */
    @Permissao(`${recurso}.baixar`)
    @Get('parcelas/:id/sugestao-baixa')
    async sugestao(
      @Param('id') idBruto: string,
      @Query() query: unknown,
      @Sessao() sessao: SessaoErp,
    ): Promise<SugestaoBaixaParcela> {
      const id = validarId(idBruto, 'Parcela não encontrada.');
      const { data } = validar(sugestaoQuerySchema, query ?? {});
      return this.s.tenancy.cx().consulta((db) => sugestaoDaBaixa(db, sessao, tipo, id, data));
    }

    @Permissao(`${recurso}.baixar`)
    @Post('parcelas/:id/baixar')
    @HttpCode(201)
    async baixar(
      @Param('id') idBruto: string,
      @Body() corpo: unknown,
      @Sessao() sessao: SessaoErp,
      @Req() req: RequisicaoGenesis,
    ): Promise<BaixaGravadaResposta> {
      const id = validarId(idBruto, 'Parcela não encontrada.');
      const dados = validar(baixaParcelaSchema, corpo);
      return this.gravar((tx) => baixarDaRota(tx, this.deps(req), sessao, tipo, id, dados));
    }

    /** **Quitar selecionadas**: cada parcela pelo saldo, numa transação só. */
    @Permissao(`${recurso}.baixar`)
    @Post('baixar-lote')
    @HttpCode(201)
    async lote(
      @Body() corpo: unknown,
      @Sessao() sessao: SessaoErp,
      @Req() req: RequisicaoGenesis,
    ): Promise<LoteBaixadoResposta> {
      const dados = validar(baixaLoteSchema, corpo);
      return this.gravar((tx) => baixarLote(tx, this.deps(req), sessao, tipo, dados));
    }

    @Permissao(`${recurso}.estornar`)
    @Post('baixas/:id/estornar')
    @HttpCode(200)
    async estornar(
      @Param('id') idBruto: string,
      @Body() corpo: unknown,
      @Sessao() sessao: SessaoErp,
      @Req() req: RequisicaoGenesis,
    ): Promise<EstornoResposta> {
      const id = validarId(idBruto, 'Baixa não encontrada.');
      const { motivo } = validar(estornoBaixaSchema, corpo);
      return this.gravar((tx) => estornarDaRota(tx, this.deps(req), sessao, tipo, id, motivo), true);
    }

    /** Os dados do recibo (o ERP renderiza o template `recibo_receber`/`recibo_pagar` da loja e imprime). */
    @Permissao(`${recurso}.ver`)
    @Get('baixas/:id/recibo')
    async recibo(@Param('id') idBruto: string, @Sessao() sessao: SessaoErp): Promise<ReciboBaixa> {
      const id = validarId(idBruto, 'Baixa não encontrada.');
      return this.s.tenancy.cx().consulta((db) => reciboDaBaixa(db, sessao, tipo, id));
    }
  }
  return BaixasController;
}

export const BaixasPagarController = controllerBaixas('pagar');
export const BaixasReceberController = controllerBaixas('receber');

/**
 * A baixa por compensação (F4-B8; F4-Q10 = D303): o crédito do cliente abate a parcela a receber da mesma pessoa. Mexe
 * nas duas pontas (a parcela a receber e o crédito, que é uma conta a pagar), então pede as duas permissões de baixar.
 */
@Controller('contas-receber')
export class CompensacaoController {
  constructor(@Inject(SERVICOS) readonly s: Servicos) {}

  @Permissao('contas_receber.baixar', 'contas_pagar.baixar')
  @Post('parcelas/:id/compensar')
  @HttpCode(201)
  async compensar(
    @Param('id') idBruto: string,
    @Body() corpo: unknown,
    @Sessao() sessao: SessaoErp,
    @Req() req: RequisicaoGenesis,
  ): Promise<CompensacaoResposta> {
    const id = validarId(idBruto, 'Parcela não encontrada.');
    const dados = validar(compensacaoSchema, corpo);
    const deps: DepsFinanceiro = { auditoria: this.s.auditoria, origem: origemDaRequisicao(req) };
    return this.s.tenancy
      .cx()
      .transacao((tx) => compensar(tx, deps, sessao, id, dados), { travaVersao: true });
  }
}
