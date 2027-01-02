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
  StreamableFile,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import { Publico } from '../autorizacao/decorators.js';
import { CorpoJson, type OpcoesCorpoJson } from '../comum/corpo-json.js';
import { LimiteTaxaGuard } from '../autorizacao/limite-taxa.guard.js';
import { Req, type RequisicaoGenesis } from '../comum/requisicao.js';
import { SERVICOS } from '../comum/tokens-nest.js';
import type { Servicos } from '../servicos.js';
import {
  buscaVendasQuerySchema,
  codigoOrcamentoParamSchema,
  codigoValeParamSchema,
  creditoPessoaQuerySchema,
  idParamSchema,
  reservarCreditoSchema,
  reservarValeSchema,
} from '@genesis/shared';
import { z } from 'zod';
import { VARIANTES_SYNC } from './arquivos.js';
import {
  arquivoSyncQuerySchema,
  ativarSchema,
  eventosStatusQuerySchema,
  heartbeatSchema,
  pullQuerySchema,
  recuperarQuerySchema,
  renovarTokenSchema,
  saldosOutrasLojasQuerySchema,
  validarSync,
} from './contratos.js';
import { ErroSync } from './erros.js';
import { atenderOnline, corpoDoTerminal, noTerminal } from './atendimento.js';
import { OPERACOES_RESERVA_CREDITO } from './online/credito-online.js';
import { admitirOnline } from './online/limites-online.js';
import { OPERACOES_RESERVA_ORCAMENTO } from './online/orcamentos-online.js';
import { corpoReservaNoResumo, ErroConferenciaVale, OPERACOES_RESERVA_VALE } from './online/vales-online.js';
import { lerCabecalhos, type EndpointSync, type TerminalAutenticado } from './terminal.js';

/**
 * Corpo das rotas que autenticam o terminal (decisão 199): lido só depois do token e do hardware conferidos. O lote do
 * push tem o limite próprio e aceita compressão (SYNC 2.1, 19.2); o heartbeat (até 100 resultados de comando e 500
 * confirmações) usa o limite grande; a renovação do token, o padrão. Com o corpo lido, o terminal é conferido de novo:
 * o envio leva até o prazo de leitura, e a revogação feita nesse meio-tempo não deixa o lote ser gravado.
 */
const CORPO_PUSH: OpcoesCorpoJson = { faixa: 'loteSync', comprimido: true, adiado: true };
const CORPO_HEARTBEAT: OpcoesCorpoJson = { faixa: 'grande', adiado: true };
const CORPO_TOKEN: OpcoesCorpoJson = { faixa: 'padrao', adiado: true };
/** O pedido da reserva de vale (F3-B45): quatro campos, o limite padrão. */
const CORPO_RESERVA_VALE: OpcoesCorpoJson = { faixa: 'padrao', adiado: true };

/**
 * Protocolo de sincronização PDV ↔ nuvem (SYNC; fora do prefixo `/api`). Autenticação pelo token do terminal,
 * nunca pelo JWT do ERP: as rotas são públicas para o guard global e cada uma autentica o terminal.
 */
@Publico()
@Controller('sync')
export class SyncController {
  constructor(@Inject(SERVICOS) private readonly s: Servicos) {}

  private noTerminal<T>(
    req: RequisicaoGenesis,
    res: Response,
    endpoint: EndpointSync,
    fn: (t: TerminalAutenticado) => Promise<T>,
  ): Promise<T> {
    return noTerminal(this.s, req, res, endpoint, fn);
  }

  /**
   * O corpo da rota `adiado`, já com o terminal autenticado (`corpoDoTerminal`): depois de lido, o terminal é conferido
   * de novo no controle.
   */
  private corpo(req: RequisicaoGenesis, t: TerminalAutenticado, opcoes: OpcoesCorpoJson): Promise<unknown> {
    return corpoDoTerminal(this.s, req, t, opcoes);
  }

  @UseGuards(LimiteTaxaGuard)
  @Post('ativar')
  @HttpCode(201)
  async ativar(
    @Body() corpo: unknown,
    @Req() req: RequisicaoGenesis,
    @Res({ passthrough: true }) res: Response,
  ) {
    const cabecalhos = lerCabecalhos(req.headers, 'ativar');
    const r = await this.s.ativacao.ativar(validarSync(ativarSchema, corpo), {
      ip: req.ip ?? '0.0.0.0',
      requisicaoId: cabecalhos.requisicaoId,
    });
    res.setHeader('X-Agora-Servidor', new Date().toISOString());
    return r;
  }

  @Get('estado')
  estado(@Req() req: RequisicaoGenesis, @Res({ passthrough: true }) res: Response) {
    return this.noTerminal(req, res, 'estado', (t) => this.s.heartbeat.estado(t));
  }

  @Get('pull')
  pull(@Query() query: unknown, @Req() req: RequisicaoGenesis, @Res({ passthrough: true }) res: Response) {
    return this.noTerminal(req, res, 'pull', (t) =>
      this.s.pull.puxar(t, validarSync(pullQuerySchema, query)),
    );
  }

  @Post('push')
  @HttpCode(200)
  @CorpoJson(CORPO_PUSH)
  push(@Req() req: RequisicaoGenesis, @Res({ passthrough: true }) res: Response) {
    return this.noTerminal(req, res, 'push', async (t) =>
      this.s.push.receber(t, await this.corpo(req, t, CORPO_PUSH)),
    );
  }

  /** Rotação do token (SYNC 3.7): autenticada pelo token atual, ou pelo anterior só na repetição do mesmo `requisicao_id`. */
  @Post('token/renovar')
  @HttpCode(200)
  @CorpoJson(CORPO_TOKEN)
  renovarToken(@Req() req: RequisicaoGenesis, @Res({ passthrough: true }) res: Response) {
    return this.noTerminal(req, res, 'token', async (t) =>
      this.s.token.renovar(t, validarSync(renovarTokenSchema, await this.corpo(req, t, CORPO_TOKEN))),
    );
  }

  @Post('heartbeat')
  @HttpCode(200)
  @CorpoJson(CORPO_HEARTBEAT)
  heartbeat(@Req() req: RequisicaoGenesis, @Res({ passthrough: true }) res: Response) {
    return this.noTerminal(req, res, 'heartbeat', async (t) =>
      this.s.heartbeat.receber(
        t,
        validarSync(heartbeatSchema, (await this.corpo(req, t, CORPO_HEARTBEAT)) ?? {}),
      ),
    );
  }

  /** Rede de segurança dos `rejeitado` do PDV (SYNC 7.2, 21.1): situação atual dos eventos deste terminal. */
  @Get('eventos-status')
  eventosStatus(
    @Query() query: unknown,
    @Req() req: RequisicaoGenesis,
    @Res({ passthrough: true }) res: Response,
  ) {
    return this.noTerminal(req, res, 'eventos-status', (t) =>
      this.s.heartbeat.eventosStatus(t, validarSync(eventosStatusQuerySchema, query)),
    );
  }

  /**
   * Re-hidratação do banco local restaurado ou antigo (SYNC 22.1, 22.2; C17): os eventos deste terminal depois da
   * sequência pedida, com o envelope original e a situação na nuvem.
   */
  @Get('recuperar')
  recuperar(
    @Query() query: unknown,
    @Req() req: RequisicaoGenesis,
    @Res({ passthrough: true }) res: Response,
  ) {
    return this.noTerminal(req, res, 'recuperar', (t) =>
      this.s.recuperar.recuperar(t, validarSync(recuperarQuerySchema, query)),
    );
  }

  /**
   * F4 "Outras lojas" da pesquisa F2 (Fase 2, F2-B35; PDV 10.3; F2-Q12 = D53): o saldo vendável do produto nas lojas
   * reais e no CD, só quantidades (`consultas.ts`). Consulta online fora do T13; a API antiga responde 404.
   */
  @Get('consultas/saldos-outras-lojas')
  saldosOutrasLojas(
    @Query() query: unknown,
    @Req() req: RequisicaoGenesis,
    @Res({ passthrough: true }) res: Response,
  ) {
    return this.noTerminal(req, res, 'consulta-saldos', (t) =>
      this.s.consultas.saldosOutrasLojas(t, validarSync(saldosOutrasLojasQuerySchema, query)),
    );
  }

  // -------------------------------------------------------------------------------------------------------------
  // Consultas e reservas online de vale e de venda (Fase 3, F3-B45; SYNC 1.4, 14.4, 20.3, 20.4; decisão 271). Fora do
  // T13: a API antiga responde 404 sem `detalhes` e o caixa segue pelo caminho offline. Todas exigem o hardware, recusam
  // o terminal em desativação e contam no limite de 120 por minuto do terminal (`admitirOnline`).

  /** O vale pelo código (de qualquer loja da empresa), sem o resumo da conferência (D214). */
  @Get('consultas/vales/:codigo')
  consultarVale(
    @Param('codigo') codigo: string,
    @Req() req: RequisicaoGenesis,
    @Res({ passthrough: true }) res: Response,
  ) {
    return this.noTerminal(req, res, 'consulta-online', (t) => {
      admitirOnline(t);
      return this.s.valesOnline.consultar(t, validarSync(codigoValeParamSchema, codigo));
    });
  }

  /** Reserva o valor no vale, com os 4 dígitos conferidos (D96, D214); `201` com a reserva. */
  @Post('consultas/vales/:id/reservar')
  @CorpoJson(CORPO_RESERVA_VALE)
  reservarVale(
    @Param('id') id: string,
    @Req() req: RequisicaoGenesis,
    @Res({ passthrough: true }) res: Response,
  ) {
    // Os parâmetros do caminho entram no resumo do pedido como vieram e são validados depois do terminal autenticado.
    return atenderOnline(
      this.s,
      req,
      res,
      {
        operacao: OPERACOES_RESERVA_VALE.reservar,
        parametros: { id },
        corpo: CORPO_RESERVA_VALE,
        // Os 4 dígitos ficam fora do resumo gravado (um SHA-256 sem custo, ao lado da resposta).
        resumo: corpoReservaNoResumo,
        status: 201,
        validar: (c) => ({
          valeId: validarSync(idParamSchema, id),
          ...validarSync(reservarValeSchema, c),
        }),
        aoFalhar: async (e, t) => {
          if (e instanceof ErroConferenciaVale) await this.s.valesOnline.registrarRecusaConferencia(t, e);
        },
      },
      (ctx) => {
        admitirOnline(ctx.terminal);
        return this.s.valesOnline.reservar(ctx, ctx.corpo.valeId);
      },
    );
  }

  /** O pagamento foi gravado no caixa: a reserva vale até `pdv.dias_max_offline` dias. */
  @Put('consultas/vales/:id/reservas/:pagamento/em-uso')
  reservaValeEmUso(
    @Param('id') id: string,
    @Param('pagamento') pagamento: string,
    @Req() req: RequisicaoGenesis,
    @Res({ passthrough: true }) res: Response,
  ) {
    return atenderOnline(
      this.s,
      req,
      res,
      {
        operacao: OPERACOES_RESERVA_VALE.emUso,
        parametros: { id, pagamento_venda_id: pagamento },
        validar: () => ({
          valeId: validarSync(idParamSchema, id),
          pagamentoId: validarSync(idParamSchema, pagamento),
        }),
      },
      (ctx) => {
        admitirOnline(ctx.terminal);
        return this.s.valesOnline.emUso(ctx, ctx.corpo.valeId, ctx.corpo.pagamentoId);
      },
    );
  }

  /** O pagamento removido no caixa: a reserva ativa passa a `liberada`. */
  @Delete('consultas/vales/:id/reservas/:pagamento')
  liberarReservaVale(
    @Param('id') id: string,
    @Param('pagamento') pagamento: string,
    @Req() req: RequisicaoGenesis,
    @Res({ passthrough: true }) res: Response,
  ) {
    return atenderOnline(
      this.s,
      req,
      res,
      {
        operacao: OPERACOES_RESERVA_VALE.liberar,
        parametros: { id, pagamento_venda_id: pagamento },
        validar: () => ({
          valeId: validarSync(idParamSchema, id),
          pagamentoId: validarSync(idParamSchema, pagamento),
        }),
      },
      (ctx) => {
        admitirOnline(ctx.terminal);
        return this.s.valesOnline.liberar(ctx, ctx.corpo.valeId, ctx.corpo.pagamentoId);
      },
    );
  }

  // -------------------------------------------------------------------------------------------------------------
  // Consulta e reserva online do crédito do cliente (Fase 4, F4-B23; SYNC 14.1, 20.4; MD 3.9.9; decisão 333). O
  // desenho do vale: fora do T13, o hardware exigido, o terminal em desativação recusado e o limite por minuto
  // (`admitirOnline`); as que gravam sem `travaVersao` (`reservas_credito` não desce).

  /** O crédito do cliente na nuvem (o id que virou alias responde pela pessoa canônica). */
  @Get('consultas/pessoas/:id/credito')
  consultarCredito(
    @Param('id') id: string,
    @Query() query: unknown,
    @Req() req: RequisicaoGenesis,
    @Res({ passthrough: true }) res: Response,
  ) {
    return this.noTerminal(req, res, 'consulta-online', (t) => {
      admitirOnline(t);
      const q = validarSync(creditoPessoaQuerySchema, query);
      return this.s.creditoOnline.consultar(validarSync(idParamSchema, id), q.pagamento_venda_id ?? null);
    });
  }

  /** Reserva o valor no limite do cliente por 10 min (D305); `201` com a reserva. */
  @Post('consultas/pessoas/:id/credito/reservar')
  @CorpoJson(CORPO_RESERVA_VALE)
  reservarCredito(
    @Param('id') id: string,
    @Req() req: RequisicaoGenesis,
    @Res({ passthrough: true }) res: Response,
  ) {
    return atenderOnline(
      this.s,
      req,
      res,
      {
        operacao: OPERACOES_RESERVA_CREDITO.reservar,
        parametros: { id },
        corpo: CORPO_RESERVA_VALE,
        status: 201,
        validar: (c) => ({
          pessoaId: validarSync(idParamSchema, id),
          ...validarSync(reservarCreditoSchema, c),
        }),
      },
      (ctx) => {
        admitirOnline(ctx.terminal);
        return this.s.creditoOnline.reservar(ctx, ctx.corpo.pessoaId);
      },
    );
  }

  /** O pagamento a prazo foi gravado no caixa: a reserva vale até `pdv.dias_max_offline` dias. */
  @Put('consultas/pessoas/:id/credito/reservas/:pagamento/em-uso')
  reservaCreditoEmUso(
    @Param('id') id: string,
    @Param('pagamento') pagamento: string,
    @Req() req: RequisicaoGenesis,
    @Res({ passthrough: true }) res: Response,
  ) {
    return atenderOnline(
      this.s,
      req,
      res,
      {
        operacao: OPERACOES_RESERVA_CREDITO.emUso,
        parametros: { id, pagamento_venda_id: pagamento },
        validar: () => ({
          pessoaId: validarSync(idParamSchema, id),
          pagamentoId: validarSync(idParamSchema, pagamento),
        }),
      },
      (ctx) => {
        admitirOnline(ctx.terminal);
        return this.s.creditoOnline.emUso(ctx, ctx.corpo.pessoaId, ctx.corpo.pagamentoId);
      },
    );
  }

  /** O pagamento a prazo removido no caixa: a reserva ativa passa a `liberada`. */
  @Delete('consultas/pessoas/:id/credito/reservas/:pagamento')
  liberarReservaCredito(
    @Param('id') id: string,
    @Param('pagamento') pagamento: string,
    @Req() req: RequisicaoGenesis,
    @Res({ passthrough: true }) res: Response,
  ) {
    return atenderOnline(
      this.s,
      req,
      res,
      {
        operacao: OPERACOES_RESERVA_CREDITO.liberar,
        parametros: { id, pagamento_venda_id: pagamento },
        validar: () => ({
          pessoaId: validarSync(idParamSchema, id),
          pagamentoId: validarSync(idParamSchema, pagamento),
        }),
      },
      (ctx) => {
        admitirOnline(ctx.terminal);
        return this.s.creditoOnline.liberar(ctx, ctx.corpo.pessoaId, ctx.corpo.pagamentoId);
      },
    );
  }

  // -------------------------------------------------------------------------------------------------------------
  // Consulta e reserva online do orçamento (F3-B60; SYNC 1.4, 9.20, 16.2, 20.4; PDV 24.1; decisão 289). Só a loja do
  // terminal; a recusa do terminal em desativação e o limite por minuto antes da transação (`admitir`), porque as que
  // gravam pegam a 7300001 (`travaVersao`: `orcamentos` desce).

  /** O orçamento da loja pelo código (`ORC00321` ou `321`), com a reserva vigente e a `versao`. */
  @Get('consultas/orcamentos/:codigo')
  consultarOrcamento(
    @Param('codigo') codigo: string,
    @Req() req: RequisicaoGenesis,
    @Res({ passthrough: true }) res: Response,
  ) {
    return this.noTerminal(req, res, 'consulta-online', (t) => {
      admitirOnline(t);
      return this.s.orcamentosOnline.consultar(t, validarSync(codigoOrcamentoParamSchema, codigo));
    });
  }

  /** Reserva o orçamento por 2 h para este caixa (o mesmo terminal renova); `201` com o orçamento. */
  @Post('consultas/orcamentos/:id/reservar')
  reservarOrcamento(
    @Param('id') id: string,
    @Req() req: RequisicaoGenesis,
    @Res({ passthrough: true }) res: Response,
  ) {
    return atenderOnline(
      this.s,
      req,
      res,
      {
        operacao: OPERACOES_RESERVA_ORCAMENTO.reservar,
        parametros: { id },
        status: 201,
        travaVersao: true,
        validar: () => ({ orcamentoId: validarSync(idParamSchema, id) }),
        admitir: admitirOnline,
      },
      (ctx) => this.s.orcamentosOnline.reservar(ctx, ctx.corpo.orcamentoId),
    );
  }

  /** Solta a reserva deste caixa (idempotente; a de outro caixa fica). */
  @Delete('consultas/orcamentos/:id/reservar')
  liberarReservaOrcamento(
    @Param('id') id: string,
    @Req() req: RequisicaoGenesis,
    @Res({ passthrough: true }) res: Response,
  ) {
    return atenderOnline(
      this.s,
      req,
      res,
      {
        operacao: OPERACOES_RESERVA_ORCAMENTO.liberar,
        parametros: { id },
        travaVersao: true,
        validar: () => ({ orcamentoId: validarSync(idParamSchema, id) }),
        admitir: admitirOnline,
      },
      (ctx) => this.s.orcamentosOnline.liberar(ctx, ctx.corpo.orcamentoId),
    );
  }

  /**
   * A venda para a troca, na empresa toda (F3-Q23): pelo cupom de troca, pela loja + caixa + número ou pelo CPF/CNPJ
   * (com os limites de privacidade). Declarada antes da `:id/estado` só por clareza (os caminhos não se confundem).
   */
  @Get('consultas/vendas/busca')
  buscarVendas(
    @Query() query: unknown,
    @Req() req: RequisicaoGenesis,
    @Res({ passthrough: true }) res: Response,
  ) {
    return this.noTerminal(req, res, 'consulta-online', (t) => {
      admitirOnline(t);
      return this.s.vendasOnline.buscar(t, validarSync(buscaVendasQuerySchema, query));
    });
  }

  /** O estado da venda do próprio caixa antes de cancelar ou trocar (D143 item 6, D222). */
  @Get('consultas/vendas/:id/estado')
  estadoVenda(
    @Param('id') id: string,
    @Req() req: RequisicaoGenesis,
    @Res({ passthrough: true }) res: Response,
  ) {
    return this.noTerminal(req, res, 'consulta-online', (t) => {
      admitirOnline(t);
      return this.s.vendasOnline.estado(t, validarSync(idParamSchema, id));
    });
  }

  /**
   * Imagem de um cadastro do catálogo para o caixa (Fase 2, F2-B45; SYNC 6.12; README da API › decisão 192): a variante
   * `pdv_256` do produto, da categoria ou da marca que desce ao terminal (`arquivos.ts`), ou a `cupom_mono` do logotipo
   * da loja do terminal (F3-B25; decisão 239); fora disso, `404`. Sai com o `Content-Type` fixo da variante
   * (`image/webp` ou `image/png`), `nosniff`, uma CSP que não roda nada, o nome gerado e o `ETag` com o sha256 (o
   * `If-None-Match` igual responde `304` sem corpo). O PDV confere o sha256 antes de gravar no cache.
   */
  @Get('arquivos/:id')
  async arquivo(
    @Param('id') idBruto: string,
    @Query() query: unknown,
    @Req() req: RequisicaoGenesis,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile | undefined> {
    // O id inválido é o mesmo 404 do arquivo fora do escopo, mas só depois de o terminal autenticar.
    const id = z.uuid().safeParse(String(idBruto).toLowerCase());
    const seNaoCorresponder = req.headers['if-none-match'];
    let variante: keyof typeof VARIANTES_SYNC = 'pdv_256';
    const r = await this.noTerminal(req, res, 'arquivos', (t) => {
      variante = validarSync(arquivoSyncQuerySchema, query).variante;
      if (!id.success) throw new ErroSync('NAO_ENCONTRADO', 'Imagem não encontrada.');
      return this.s.arquivosSync.variante(
        t,
        id.data,
        variante,
        typeof seNaoCorresponder === 'string' ? seNaoCorresponder : undefined,
      );
    });
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
    res.setHeader('Cache-Control', 'private, no-cache');
    res.setHeader('ETag', `"${r.sha256}"`);
    if ('naoModificado' in r) {
      res.status(304);
      return undefined;
    }
    const { tipoMime, extensao } = VARIANTES_SYNC[variante];
    return new StreamableFile(r.conteudo, {
      type: tipoMime,
      length: r.conteudo.length,
      disposition: `inline; filename="${id.data!}.${variante}.${extensao}"`,
    });
  }
}
