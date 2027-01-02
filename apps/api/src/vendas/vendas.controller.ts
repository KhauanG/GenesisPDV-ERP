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
  type StreamableFile,
} from '@nestjs/common';
import {
  alterarComplementosVendaSchema,
  alterarRascunhoVendaSchema,
  cancelarDevolucaoSchema,
  cancelarVendaSchema,
  cienteAlertaSchema,
  criarRascunhoVendaSchema,
  dec,
  decTexto,
  devolverVendaSchema,
  EXPORTACAO_VENDAS,
  filtroVendasSchema,
  finalizarVendaSchema,
  limiteDeslocamento,
  previaVendaErpSchema,
  tipoExibidoVenda,
  type ExportacaoEmTarefa,
  type OpcoesVendaErp,
  type PaginaVendas,
  type PreviaVendaErp,
  type PreviaCancelamentoVenda,
  type PreviaDevolucaoVenda,
  type RespostaCancelarVenda,
  type RespostaDevolverVenda,
  type RespostaFinalizarVenda,
  type TrocaDetalhe,
  type VendaDetalhe,
} from '@genesis/shared';
import { sql } from 'drizzle-orm';
import type { Response } from 'express';
import { z } from 'zod';
import type { SessaoErp } from '../auth/auth.service.js';
import { Permissao } from '../autorizacao/decorators.js';
import { ErroApi } from '../comum/erros.js';
import { origemDaRequisicao, Req, Sessao, type RequisicaoGenesis } from '../comum/requisicao.js';
import { SERVICOS } from '../comum/tokens-nest.js';
import { validar } from '../comum/zod.js';
import { baixaInterna } from '../relatorios/comum-vendas.js';
import type { Servicos } from '../servicos.js';
import {
  cancelarVendaPeloErp,
  formaDevolucaoGravada,
  LOCALIZACAO_VENDAS,
  previaCancelamento,
} from './cancelamento-erp.js';
import { cancelarDevolucaoPeloErp, devolverVendaPeloErp, previaDevolucao } from './devolucao-erp.js';
import { finalizarVendaErp } from './finalizar-erp.js';
import { iso, lojaVisivel, texto } from './consultas.js';
import { opcoesVendaErp, previaVendaErp } from './formulario-erp.js';
import { descontoItemDoOrcamento, lerOrcamentoDaVenda } from './orcamento-da-venda.js';
import { condicoesListagemVendas, DE_LISTAGEM_VENDAS, ordemListagemVendas } from './listagem.js';
import {
  alterarComplementosVendaErp,
  alterarRascunhoErp,
  criarRascunhoErp,
  excluirRascunhoErp,
  formularioRascunhoGravado,
  versaoRascunhoSql,
  volumesDoBanco,
} from './rascunho-erp.js';
import {
  alertaDaLinhaNasLojas,
  alertasDaVendaSql,
  cienteAlertaVendas,
  lerAlertasVendas,
  lerTrocas,
} from './vales-erp.js';

const verLucro = (s: SessaoErp) => s.permissoes.has('vendas.ver_lucro');

/**
 * As contas do financeiro que o detalhe da venda mostra (F4-B15b): a receber (a do pagamento e a da gorjeta) com
 * `contas_receber.ver`, a pagar (a despesa da baixa interna) com `contas_pagar.ver` e também `vendas.ver_lucro`,
 * porque o valor dela é o custo da venda (o mesmo que o `lucro` esconde).
 */
const contaVisivel =
  (s: SessaoErp) =>
  (c: Record<string, unknown>): boolean =>
    s.permissoes.has(c.tipo === 'receber' ? 'contas_receber.ver' : 'contas_pagar.ver') &&
    (c.origem !== 'baixa_interna' || verLucro(s));

/**
 * Vendas (ERP 15.4), as vendas do PDV (Fase 1C, bloco C12): listagem com os filtros pelo dia operacional (D7), loja
 * (sem a loja de treino por padrão, O10), caixa, tipo, situação, devolução, operador, vendedor (F3-B28), forma de
 * pagamento e sessão de caixa, e os totalizadores; detalhe com Dados gerais, itens, pagamentos e o lucro
 * (`vendas.ver_lucro`). Desde o F3-B11, o cancelamento pelo ERP (`vendas.cancelar`, `cancelamento-erp.ts`), com a
 * prévia do modal; desde o F3-B50, as trocas e os alertas da venda no detalhe (com o "Ciente"), a página da troca e o
 * vale-compra na devolução do cancelamento (D230). Desde o F3-B52b, a baixa interna (`baixaInterna` do
 * `relatorios/comum-vendas.ts`): a marca na lista e no detalhe, o filtro "Baixa interna" e, nos totais, fora da quantidade
 * e dos valores (contada à parte). Desde o F3-B56, o rascunho da venda do ERP (`rascunho-erp.ts`): criar, gravar,
 * excluir e os complementos, o filtro Rascunho e o detalhe com o que o formulário precisa. Desde o F3-B57, o Finalizar
 * (`finalizar-erp.ts`) e o cancelamento da venda do ERP pelo mesmo endpoint do caixa. Desde o F3-B59, a devolução
 * feita no ERP (`devolucao-erp.ts`): a prévia do modal, a gravação e o cancelamento dela. O documento fiscal é da fase
 * fiscal.
 */
@Controller('vendas')
export class VendasController {
  constructor(@Inject(SERVICOS) private readonly s: Servicos) {}

  @Permissao('vendas.ver')
  @Get()
  async listar(@Query() query: unknown, @Sessao() sessao: SessaoErp): Promise<PaginaVendas> {
    const q = validar(filtroVendasSchema, query);
    const ordem = ordemListagemVendas(q);
    const { limite, deslocamento } = limiteDeslocamento(q);
    const onde = condicoesListagemVendas(sessao, q);
    const de = DE_LISTAGEM_VENDAS;
    return this.s.tenancy.cx().consulta(async (db) => {
      const { rows } = await db.execute<Record<string, unknown>>(sql`
        select v.id, v.numero, v.numero_exibicao, v.cliente_id,
               coalesce(p.nome, v.nome_nota, v.cpf_cnpj_nota) as cliente_nome, v.dia_operacional::text as dia,
               v.iniciada_em, v.finalizada_em, v.canal, v.status, v.devolucao, v.status_fiscal, v.subtotal_bruto::text as bruto,
               (v.desconto_itens + v.desconto_total)::text as descontos, v.total::text as total,
               l.id as loja_id, l.codigo as loja_codigo, l.nome as loja_nome, l.treino, v.numero_caixa,
               u.nome as operador_nome, uv.nome as vendedor_nome, b.baixa as baixa_interna
          ${de} left join usuarios u on u.id = v.operador_id left join usuarios uv on uv.id = v.vendedor_id
         where ${onde}
         order by ${sql.join(ordem, sql`, `)}
         limit ${limite} offset ${deslocamento}`);
      // Os valores somam só as não canceladas (o total líquido do Dashboard e da ERP 15.4.1 abate o cancelamento). A
      // baixa interna (F3-B52b) fica fora da quantidade, das canceladas e dos valores, contada à parte; o `n` (a
      // paginação) conta todas as linhas da lista.
      const { rows: tot } = await db.execute<Record<string, unknown>>(sql`
        select count(*)::int as n, count(*) filter (where not b.baixa)::int as quantidade,
               count(*) filter (where v.status = 'cancelada' and not b.baixa)::int as canceladas,
               coalesce(sum(v.subtotal_bruto) filter (where v.status <> 'cancelada' and not b.baixa), 0)::numeric(15, 2)::text as bruto,
               coalesce(sum(v.desconto_itens + v.desconto_total) filter (where v.status <> 'cancelada' and not b.baixa), 0)::numeric(15, 2)::text as descontos,
               coalesce(sum(v.total) filter (where v.status <> 'cancelada' and not b.baixa), 0)::numeric(15, 2)::text as liquido,
               count(*) filter (where b.baixa)::int as baixas
          ${de} where ${onde}`);
      const t = tot[0]!;
      return {
        itens: rows.map((r) => ({
          id: r.id as string,
          numero: Number(r.numero),
          numeroExibicao: r.numero_exibicao as string,
          clienteId: texto(r.cliente_id),
          clienteNome: texto(r.cliente_nome),
          diaOperacional: texto(r.dia),
          iniciadaEm: iso(r.iniciada_em)!,
          finalizadaEm: iso(r.finalizada_em),
          tipo: tipoExibidoVenda(r.canal as string),
          canal: r.canal as string,
          status: r.status as string,
          devolucao: r.devolucao as string,
          statusFiscal: r.status_fiscal as string,
          subtotalBruto: r.bruto as string,
          descontos: r.descontos as string,
          total: r.total as string,
          lojaId: r.loja_id as string,
          lojaCodigo: r.loja_codigo as number,
          lojaNome: r.loja_nome as string,
          lojaTreino: r.treino as boolean,
          numeroCaixa: r.numero_caixa as number,
          operadorNome: texto(r.operador_nome),
          vendedorNome: texto(r.vendedor_nome),
          baixaInterna: r.baixa_interna === true,
        })),
        total: t.n as number,
        pagina: q.pagina,
        tamanho: q.tamanho,
        totais: {
          quantidade: t.quantidade as number,
          canceladas: t.canceladas as number,
          totalBruto: t.bruto as string,
          descontos: t.descontos as string,
          totalLiquido: t.liquido as string,
          baixasInternas: t.baixas as number,
        },
      };
    });
  }

  /**
   * Exportação da listagem (ERP 15.4.1; F3-B58; README da API › decisão 285): as vendas dos filtros da tela, na mesma
   * ordem. Até o teto do mecanismo comum responde o arquivo (`200`); acima, `202` com a tarefa (o ícone Tarefas). O
   * acesso (`vendas.exportar` ou `relatorios.exportar`, com `vendas.ver`), a loja permitida e o lucro são do provedor
   * (`provedorListagemVendas`). Declarada antes de `:id`.
   */
  @Permissao('vendas.ver')
  @Get('exportacao')
  async exportacao(
    @Query() query: Record<string, unknown>,
    @Sessao() sessao: SessaoErp,
    @Req() req: RequisicaoGenesis,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile | ExportacaoEmTarefa> {
    const r = await this.s.exportacoes.exportar(
      sessao,
      origemDaRequisicao(req),
      EXPORTACAO_VENDAS,
      query ?? {},
    );
    if (r.tipo === 'arquivo') return r.arquivo;
    res.status(202);
    return r.tarefa;
  }

  /**
   * O que o formulário da venda do ERP precisa na loja (F3-B58, `formulario-erp.ts`): as formas aceitas (D246), os
   * vendedores e as chaves que o Finalizar confere. `vendas.ver` e (no serviço) `vendas.criar` ou `vendas.editar`.
   */
  @Permissao('vendas.ver')
  @Get('opcoes-erp')
  async opcoesErp(@Query() query: unknown, @Sessao() sessao: SessaoErp): Promise<OpcoesVendaErp> {
    const { lojaId } = validar(z.object({ lojaId: z.uuid() }), query);
    return this.s.tenancy.cx().consulta((db) => opcoesVendaErp(db, sessao, lojaId));
  }

  /**
   * A prévia do formulário (F3-B58): o cálculo da gravação sobre o corpo do rascunho, sem gravar, com o cadastro dos
   * produtos (variações, combo, complementos, lotes e saldo). Os totais a tela calcula pelo shared.
   */
  @Permissao('vendas.ver')
  @Post('previa')
  @HttpCode(200)
  async previa(@Body() body: unknown, @Sessao() sessao: SessaoErp): Promise<PreviaVendaErp> {
    const dados = validar(previaVendaErpSchema, body);
    return this.s.tenancy.cx().consulta((db) => previaVendaErp(db, sessao, dados));
  }

  @Permissao('vendas.ver')
  @Get(':id')
  async detalhar(@Param('id') id: string, @Sessao() sessao: SessaoErp): Promise<VendaDetalhe> {
    const vendaId = validar(z.uuid(), id);
    const visivel = lojaVisivel(sessao);
    const lucro = verLucro(sessao);
    return this.s.tenancy.cx().consulta(async (db) => {
      const { rows } = await db.execute<Record<string, unknown>>(sql`
        select v.*, v.dia_operacional::text as dia, l.codigo as loja_codigo, l.nome as loja_nome, l.treino,
               t.descricao as terminal_descricao, u.nome as operador_nome, coalesce(p.nome, v.nome_nota) as cliente_nome,
               uc.nome as cancelada_por_nome, ua.nome as cancelamento_autorizado_por_nome, uv.nome as vendedor_nome,
               v.subtotal_bruto::text as subtotal_bruto, v.desconto_itens::text as desconto_itens,
               v.desconto_total::text as desconto_total, v.acrescimo_total::text as acrescimo_total,
               v.total::text as total, v.troco::text as troco, v.custo_total::text as custo_total,
               v.desconto_total_pct::text as desconto_total_pct, v.valor_frete::text as valor_frete,
               v.data_entrega::text as data_entrega_texto, p.desconto_pct::text as cliente_desconto_pct,
               tr.nome as transportadora_nome, ${versaoRascunhoSql} as versao_composta,
               ${baixaInterna()} as baixa_interna, orc.codigo as orcamento_codigo
          from vendas v join lojas l on l.id = v.loja_id
          left join pessoas tr on tr.id = v.transportadora_id
          left join orcamentos orc on orc.id = v.orcamento_id
          left join terminais t on t.id = v.terminal_id
          left join usuarios u on u.id = v.operador_id
          left join usuarios uv on uv.id = v.vendedor_id
          left join pessoas p on p.id = v.cliente_id
          left join usuarios uc on uc.id = v.cancelada_por_id
          left join usuarios ua on ua.id = v.cancelamento_autorizado_por_id
         where v.id = ${vendaId} and v.excluido_em is null ${visivel ? sql`and ${visivel}` : sql``}`);
      const v = rows[0];
      if (!v) throw ErroApi.naoEncontrado('Venda não encontrada.');
      const visivelTroca = lojaVisivel(sessao, sql`t.loja_id`);
      const rascunhoErp = v.status === 'rascunho' && v.canal === 'erp';
      const [
        { rows: itens },
        { rows: pagamentos },
        formaDevolucao,
        trocas,
        alertas,
        formulario,
        orcamento,
        { rows: contas },
      ] = await Promise.all([
        db.execute<Record<string, unknown>>(sql`
          select i.id, i.sequencia, i.produto_id, pr.codigo as produto_codigo, i.descricao, i.codigo_lido, i.unidade,
                 i.quantidade::text as quantidade, i.preco_tabela::text as preco_tabela,
                 i.preco_unitario::text as preco_unitario, i.origem_preco, i.valor_bruto::text as valor_bruto,
                 (i.desconto_item + i.desconto_promocao)::text as desconto_item,
                 i.desconto_rateado::text as desconto_rateado, i.valor_liquido::text as valor_liquido, i.kit_descricao,
                 i.vasilhame_item_origem_id, i.lote, i.lote_id, i.validade_lote::text as validade_lote, i.origem_entrada, i.peso_digitado, i.cancelado, i.cancelado_em, uc.nome as cancelado_por_nome,
                 i.motivo_cancelamento, i.custo_unitario::text as custo_unitario, i.variacao_id, i.codigo_barras_id,
                 i.desconto_promocao::text as desconto_promocao, i.promocao_id,
                 i.acrescimo_rateado::text as acrescimo_rateado, i.frete_rateado::text as frete_rateado,
                 i.quantidade_referencia_preco::text as quantidade_referencia_preco, i.grupo_preco_quantidade_id,
                 i.kit_grupo_id, i.kit_produto_id, i.kit_quantidade::text as kit_quantidade,
                 i.kit_preco_unitario::text as kit_preco_unitario, i.kit_componente_id, i.kit_alternativa_id,
                 i.kit_acrescimo::text as kit_acrescimo, i.item_orcamento_id,
                 coalesce((select json_agg(json_build_object('id', c.id, 'complementoId', c.complemento_id,
                            'grupoNome', c.grupo_nome, 'descricao', c.descricao, 'quantidade', c.quantidade::text,
                            'precoAdicional', c.preco_adicional::text) order by c.id)
                             from itens_venda_complementos c where c.item_venda_id = i.id and c.excluido_em is null),
                          '[]'::json) as complementos
            from itens_venda i left join produtos pr on pr.id = i.produto_id
            left join usuarios uc on uc.id = i.cancelado_por_id
           -- O rascunho do ERP (F3-B56) reaproveita a posição e deixa excluídas as linhas que sobraram.
           where i.venda_id = ${vendaId} and i.excluido_em is null order by i.sequencia`),
        db.execute<Record<string, unknown>>(sql`
          select pg.id, pg.sequencia, pg.forma_pagamento_id, pg.descricao_forma, pg.tipo_forma, pg.valor::text as valor,
                 pg.valor_recebido::text as valor_recebido, pg.troco::text as troco, pg.parcelas, pg.status,
                 pg.bandeira_nome, pg.nsu, pg.autorizacao, ua.nome as autorizado_por_nome,
                 coalesce((select json_agg(json_build_object('numero', pa.numero, 'vencimento', pa.vencimento::text,
                            'valor', pa.valor::text) order by pa.numero)
                             from parcelas_venda pa where pa.pagamento_venda_id = pg.id and pa.excluido_em is null),
                          '[]'::json) as vencimentos
            from pagamentos_venda pg left join usuarios ua on ua.id = pg.autorizado_por_id
           where pg.venda_id = ${vendaId} and pg.excluido_em is null order by pg.sequencia`),
        v.cancelamento_origem === 'erp' ? formaDevolucaoGravada(db, vendaId) : Promise.resolve(null),
        lerTrocas(db, { vendaId }, visivelTroca),
        // O `LIMITE_CREDITO_EXCEDIDO` da pessoa (F4-B24) só com `contas_receber.ver` (D306), e só com as vendas das
        // lojas da sessão.
        lerAlertasVendas(
          db,
          alertasDaVendaSql(vendaId, { limiteCredito: sessao.permissoes.has('contas_receber.ver') }),
        ),
        rascunhoErp ? formularioRascunhoGravado(db, vendaId) : Promise.resolve(null),
        // A venda do ERP convertida de um orçamento (F3-B62): a escolha de preços e o desconto do item dele.
        v.canal === 'erp' && v.orcamento_id ? lerOrcamentoDaVenda(db, vendaId) : Promise.resolve(null),
        // As contas do financeiro da venda (F4-B15b): as dela (`venda` e `baixa_interna`), os documentos do estorno do
        // cancelamento (`estorno_venda` e a `devolucao` do cartão já pago, F4-B17) e a de outra venda religada a um
        // pagamento desta (o transferido). O pagamento de cada uma: o vínculo, ou a chave `<pagamento>[:gorjeta]`.
        db.execute<Record<string, unknown>>(sql`
          select c.id, c.codigo, c.tipo, c.origem, c.descricao, c.valor_total::text as valor_total,
                 coalesce((select pg.id from pagamentos_venda pg
                            where pg.venda_id = ${vendaId} and pg.conta_financeira_id = c.id
                              and pg.excluido_em is null limit 1),
                          (select pg.id from pagamentos_venda pg
                            where pg.venda_id = ${vendaId} and c.origem = 'venda' and c.origem_id = ${vendaId}
                              and pg.id::text = split_part(c.origem_item, ':', 1))) as pagamento_venda_id
            from contas_financeiras c
           where c.excluido_em is null
             and ((c.origem in ('venda', 'baixa_interna', 'estorno_venda', 'devolucao') and c.origem_id = ${vendaId})
                  or c.id in (select pg.conta_financeira_id from pagamentos_venda pg
                               where pg.venda_id = ${vendaId} and pg.excluido_em is null))
           order by c.codigo`),
      ]);
      // A parte do desconto do item que veio do orçamento (a mesma conta da gravação, com o teto do líquido mínimo).
      const descontoDoOrcamento = (i: Record<string, unknown>): string | null => {
        const io = i.item_orcamento_id ? orcamento?.itens.get(i.item_orcamento_id as string) : undefined;
        if (!io || i.kit_grupo_id || !dec(io.descontoItem).gt(0)) return null;
        const teto = dec(i.valor_bruto as string)
          .minus(dec(i.desconto_promocao as string))
          .minus('0.01');
        const pedido = dec(descontoItemDoOrcamento(io, i.quantidade as string));
        const parte = pedido.gt(teto) ? teto : pedido;
        return parte.gt(0) ? decTexto(parte, 2) : null;
      };
      const total = dec(v.total as string);
      return {
        id: v.id as string,
        numero: Number(v.numero),
        numeroExibicao: v.numero_exibicao as string,
        tipo: tipoExibidoVenda(v.canal as string),
        canal: v.canal as string,
        modo: v.modo as string,
        status: v.status as string,
        statusFiscal: v.status_fiscal as string,
        devolucao: v.devolucao as string,
        diaOperacional: texto(v.dia),
        iniciadaEm: iso(v.iniciada_em)!,
        finalizadaEm: iso(v.finalizada_em),
        lojaId: v.loja_id as string,
        lojaCodigo: v.loja_codigo as number,
        lojaNome: v.loja_nome as string,
        lojaTreino: v.treino as boolean,
        numeroCaixa: v.numero_caixa as number,
        terminalId: texto(v.terminal_id),
        terminalDescricao: texto(v.terminal_descricao),
        sessaoCaixaId: texto(v.sessao_caixa_id),
        operadorId: v.operador_id as string,
        operadorNome: texto(v.operador_nome),
        vendedorId: texto(v.vendedor_id),
        vendedorNome: texto(v.vendedor_nome),
        clienteId: texto(v.cliente_id),
        clienteNome: texto(v.cliente_nome),
        cpfCnpjNota: texto(v.cpf_cnpj_nota),
        nomeNota: texto(v.nome_nota),
        tipoPreco: v.tipo_preco as string,
        qtdItens: v.qtd_itens as number,
        subtotalBruto: v.subtotal_bruto as string,
        descontoItens: v.desconto_itens as string,
        descontoTotal: v.desconto_total as string,
        descontoTotalOrigem: texto(v.desconto_total_origem),
        acrescimoTotal: v.acrescimo_total as string,
        total: v.total as string,
        troco: v.troco as string,
        observacao: texto(v.observacao),
        baixaInterna: v.baixa_interna === true,
        relogioConfiavel: v.relogio_confiavel as boolean,
        canceladaEm: iso(v.cancelada_em),
        canceladaPorNome: texto(v.cancelada_por_nome),
        cancelamentoAutorizadoPorNome: texto(v.cancelamento_autorizado_por_nome),
        motivoCancelamento: texto(v.motivo_cancelamento),
        cancelamentoOrigem: texto(v.cancelamento_origem),
        formaDevolucaoCancelamento: formaDevolucao,
        itens: itens.map((i) => ({
          id: i.id as string,
          sequencia: i.sequencia as number,
          produtoId: i.produto_id as string,
          produtoCodigo: (i.produto_codigo as number | null) ?? null,
          descricao: i.descricao as string,
          codigoLido: texto(i.codigo_lido),
          unidade: i.unidade as string,
          quantidade: i.quantidade as string,
          precoTabela: i.preco_tabela as string,
          precoUnitario: i.preco_unitario as string,
          origemPreco: i.origem_preco as string,
          valorBruto: i.valor_bruto as string,
          descontoItem: i.desconto_item as string,
          descontoRateado: i.desconto_rateado as string,
          valorLiquido: i.valor_liquido as string,
          kitDescricao: texto(i.kit_descricao),
          vasilhameItemOrigemId: texto(i.vasilhame_item_origem_id),
          lote: texto(i.lote),
          loteId: texto(i.lote_id),
          validadeLote: texto(i.validade_lote),
          origemEntrada: texto(i.origem_entrada),
          pesoDigitado: i.peso_digitado === true,
          cancelado: i.cancelado as boolean,
          canceladoEm: iso(i.cancelado_em),
          canceladoPorNome: texto(i.cancelado_por_nome),
          motivoCancelamento: texto(i.motivo_cancelamento),
          custoUnitario: lucro ? texto(i.custo_unitario) : null,
          variacaoId: texto(i.variacao_id),
          codigoBarrasId: texto(i.codigo_barras_id),
          descontoPromocao: i.desconto_promocao as string,
          promocaoId: texto(i.promocao_id),
          acrescimoRateado: i.acrescimo_rateado as string,
          freteRateado: i.frete_rateado as string,
          quantidadeReferenciaPreco: texto(i.quantidade_referencia_preco),
          grupoPrecoQuantidadeId: texto(i.grupo_preco_quantidade_id),
          kitGrupoId: texto(i.kit_grupo_id),
          kitProdutoId: texto(i.kit_produto_id),
          kitQuantidade: texto(i.kit_quantidade),
          kitPrecoUnitario: texto(i.kit_preco_unitario),
          kitComponenteId: texto(i.kit_componente_id),
          kitAlternativaId: texto(i.kit_alternativa_id),
          kitAcrescimo: i.kit_acrescimo as string,
          complementos: i.complementos as VendaDetalhe['itens'][number]['complementos'],
          itemOrcamentoId: texto(i.item_orcamento_id),
          descontoItemOrcamento: descontoDoOrcamento(i),
        })),
        pagamentos: pagamentos.map((pg) => ({
          id: pg.id as string,
          sequencia: pg.sequencia as number,
          formaPagamentoId: pg.forma_pagamento_id as string,
          descricaoForma: pg.descricao_forma as string,
          tipoForma: pg.tipo_forma as string,
          valor: pg.valor as string,
          valorRecebido: texto(pg.valor_recebido),
          troco: pg.troco as string,
          parcelas: pg.parcelas as number,
          status: pg.status as string,
          bandeiraNome: texto(pg.bandeira_nome),
          nsu: texto(pg.nsu),
          autorizacao: texto(pg.autorizacao),
          autorizadoPorNome: texto(pg.autorizado_por_nome),
          vencimentos: pg.vencimentos as VendaDetalhe['pagamentos'][number]['vencimentos'],
        })),
        versao: Number(v.versao_composta),
        descontoTotalPct: texto(v.desconto_total_pct),
        clienteDescontoPct:
          v.cliente_id && v.cliente_desconto_pct !== null && dec(v.cliente_desconto_pct as string).gt(0)
            ? (v.cliente_desconto_pct as string)
            : null,
        // Sem a última gravação (o rascunho anterior a ela), o padrão do contrato: o desconto do cliente ligado.
        formularioRascunho: rascunhoErp
          ? (formulario ?? { descontoCliente: true, descontoTotal: null, acrescimoTotal: null })
          : null,
        orcamento: v.orcamento_id
          ? {
              id: v.orcamento_id as string,
              codigo: (v.orcamento_codigo as number | null) ?? null,
              precos: orcamento?.precos ?? null,
            }
          : null,
        valorFrete: v.valor_frete as string,
        enderecoEntregaId: texto(v.endereco_entrega_id),
        enderecoEntrega: (v.endereco_entrega as VendaDetalhe['enderecoEntrega']) ?? null,
        enderecoFaturamentoId: texto(v.endereco_faturamento_id),
        qtdParcelas: (v.qtd_parcelas as number | null) ?? null,
        complementos: {
          dataEntrega: texto(v.data_entrega_texto),
          observacao: texto(v.observacao),
          observacaoNfe: texto(v.observacao_nfe),
          freteModalidade: (v.frete_modalidade as VendaDetalhe['complementos']['freteModalidade']) ?? null,
          freteTipo: (v.frete_tipo as VendaDetalhe['complementos']['freteTipo']) ?? null,
          transportadoraId: texto(v.transportadora_id),
          volumes: volumesDoBanco(v.volumes),
        },
        transportadoraNome: texto(v.transportadora_nome),
        trocas,
        alertas: alertas.map(alertaDaLinhaNasLojas(sessao.lojas)),
        contas: contas.filter(contaVisivel(sessao)).map((c) => ({
          id: c.id as string,
          codigo: Number(c.codigo),
          tipo: c.tipo as 'receber' | 'pagar',
          descricao: c.descricao as string,
          valorTotal: c.valor_total as string,
          pagamentoVendaId: texto(c.pagamento_venda_id),
        })),
        // Custo gravado pela nuvem na aplicação (`custo_total`, C6b); sem ele (venda sem custo), sem lucro.
        lucro:
          lucro && v.custo_total !== null
            ? {
                custo: v.custo_total as string,
                lucro: decTexto(total.minus(dec(v.custo_total as string)), 2),
                margemPct: total.gt(0)
                  ? decTexto(
                      total
                        .minus(dec(v.custo_total as string))
                        .div(total)
                        .times(100),
                      2,
                    )
                  : null,
              }
            : null,
      };
    });
  }

  /**
   * O rascunho da venda do ERP (F3-B56, `rascunho-erp.ts`): criar com `vendas.criar`; gravar, excluir e os complementos
   * com `vendas.editar` ou com `vendas.criar` no rascunho do próprio usuário (D244, conferido no `rascunho-erp.ts`,
   * porque o `@Permissao` exige todas as que lista). As rotas que devolvem o detalhe exigem também `vendas.ver`; o
   * `DELETE` (204, sem corpo) não, e confere antes da transação que o usuário tem uma das duas.
   */
  @Permissao('vendas.ver', 'vendas.criar')
  @Post()
  async criarRascunho(
    @Body() corpo: unknown,
    @Sessao() sessao: SessaoErp,
    @Req() req: RequisicaoGenesis,
  ): Promise<VendaDetalhe> {
    const dados = validar(criarRascunhoVendaSchema, corpo ?? {});
    const { vendaId } = await this.s.tenancy
      .cx()
      .transacao((tx) => criarRascunhoErp(tx, this.ctxRascunho(req), sessao, dados));
    return this.detalhar(vendaId, sessao);
  }

  @Permissao('vendas.ver')
  @Put(':id')
  async alterarRascunho(
    @Param('id') id: string,
    @Body() corpo: unknown,
    @Sessao() sessao: SessaoErp,
    @Req() req: RequisicaoGenesis,
  ): Promise<VendaDetalhe> {
    const vendaId = validar(z.uuid(), id);
    const dados = validar(alterarRascunhoVendaSchema, corpo ?? {});
    await this.s.tenancy
      .cx()
      .transacao((tx) => alterarRascunhoErp(tx, this.ctxRascunho(req), sessao, vendaId, dados));
    return this.detalhar(vendaId, sessao);
  }

  @Delete(':id')
  @HttpCode(204)
  async excluirRascunho(
    @Param('id') id: string,
    @Sessao() sessao: SessaoErp,
    @Req() req: RequisicaoGenesis,
  ): Promise<void> {
    // Sem `@Permissao` (o "ou" da D244 não cabe nele): sem nenhuma das duas, 403 antes de ler a venda.
    if (!sessao.permissoes.has('vendas.editar') && !sessao.permissoes.has('vendas.criar'))
      throw ErroApi.semPermissao();
    const vendaId = validar(z.uuid(), id);
    // O rascunho convertido de um orçamento (F3-B62) devolve o orçamento, que desce aos caixas: a trava da versão
    // (7300001) vem antes de qualquer linha. O `orcamento_id` nasce com a venda e não muda, então a leitura antes da
    // transação decide a trava sem corrida.
    const doOrcamento = await this.s.tenancy.cx().consulta(async (db) => {
      const { rows } = await db.execute<{ orcamento_id: string | null }>(
        sql`select orcamento_id from vendas where id = ${vendaId}`,
      );
      return Boolean(rows[0]?.orcamento_id);
    });
    await this.s.tenancy
      .cx()
      .transacao((tx) => excluirRascunhoErp(tx, this.ctxRascunho(req), sessao, vendaId), {
        travaVersao: doOrcamento,
      });
  }

  @Permissao('vendas.ver')
  @Put(':id/complementos')
  async alterarComplementos(
    @Param('id') id: string,
    @Body() corpo: unknown,
    @Sessao() sessao: SessaoErp,
    @Req() req: RequisicaoGenesis,
  ): Promise<VendaDetalhe> {
    const vendaId = validar(z.uuid(), id);
    const dados = validar(alterarComplementosVendaSchema, corpo ?? {});
    await this.s.tenancy
      .cx()
      .transacao((tx) => alterarComplementosVendaErp(tx, this.ctxRascunho(req), sessao, vendaId, dados));
    return this.detalhar(vendaId, sessao);
  }

  /**
   * O Finalizar da venda do ERP (F3-B57, `finalizar-erp.ts`): grava o rascunho do corpo, recalcula, confere, lança o
   * estoque e finaliza, numa transação com a 7300001 primeiro (`travaVersao`: o saldo e os alertas descem ao caixa). As
   * permissões são as do rascunho (D244, conferidas no módulo); devolve o detalhe, e por isso exige `vendas.ver`. O
   * segundo clique devolve a venda já finalizada com `jaFinalizada`, sem lançar de novo.
   */
  @Permissao('vendas.ver')
  @Post(':id/finalizar')
  @HttpCode(200)
  async finalizar(
    @Param('id') id: string,
    @Body() corpo: unknown,
    @Sessao() sessao: SessaoErp,
    @Req() req: RequisicaoGenesis,
  ): Promise<RespostaFinalizarVenda> {
    const vendaId = validar(z.uuid(), id);
    const dados = validar(finalizarVendaSchema, corpo ?? {});
    const r = await this.s.tenancy
      .cx()
      .transacao((tx) => finalizarVendaErp(tx, this.ctxRascunho(req), sessao, vendaId, dados), {
        travaVersao: true,
      });
    return { ...(await this.detalhar(vendaId, sessao)), ...r };
  }

  private ctxRascunho(req: RequisicaoGenesis) {
    return { auditoria: this.s.auditoria, origem: origemDaRequisicao(req) };
  }

  /** O que o modal "Cancelar venda" mostra antes de gravar (F3-B11): o bloqueio, os avisos e se pede a forma. */
  @Permissao('vendas.cancelar')
  @Get(':id/cancelamento')
  async previaCancelamento(
    @Param('id') id: string,
    @Sessao() sessao: SessaoErp,
  ): Promise<PreviaCancelamentoVenda> {
    const vendaId = validar(z.uuid(), id);
    return this.s.tenancy.cx().consulta((db) => previaCancelamento(db, sessao, vendaId));
  }

  /**
   * Cancela a venda do caixa pelo ERP (ERP 15.4.3; SYNC 10.4; F3-B11): a 7300001 primeiro (`travaVersao`), como toda
   * gravação do ERP em tabela que desce, e depois a linha da venda. Devolve o detalhe atualizado, e por isso exige
   * também `vendas.ver`: a chamada direta a `detalhar` não passa pelo guard da rota dele, e o perfil com só
   * `vendas.cancelar` leria por aqui os itens, os pagamentos (NSU, autorização), o cliente e o operador (o ERP cancela
   * a partir do detalhe, que já exige `vendas.ver`; README da API › decisão 229).
   */
  @Permissao('vendas.ver', 'vendas.cancelar')
  @Post(':id/cancelar')
  @HttpCode(200)
  async cancelar(
    @Param('id') id: string,
    @Body() corpo: unknown,
    @Sessao() sessao: SessaoErp,
    @Req() req: RequisicaoGenesis,
  ): Promise<RespostaCancelarVenda> {
    const vendaId = validar(z.uuid(), id);
    const dados = validar(cancelarVendaSchema, corpo ?? {});
    // Os 4 dígitos do vale (D230) só nesta resposta: o retorno não passa por log nem auditoria.
    const { valeEmitido } = await this.s.tenancy
      .cx()
      .transacao(
        (tx) =>
          cancelarVendaPeloErp(
            tx,
            { auditoria: this.s.auditoria, origem: origemDaRequisicao(req) },
            sessao,
            vendaId,
            dados,
          ),
        { travaVersao: true },
      );
    return { ...(await this.detalhar(vendaId, sessao)), valeEmitido };
  }

  /** O que o modal "Devolver itens" mostra antes de gravar (F3-B59): o bloqueio, os avisos, os itens e as resoluções. */
  @Permissao('vendas.cancelar')
  @Get(':id/devolucoes/previa')
  async previaDevolucao(@Param('id') id: string, @Sessao() sessao: SessaoErp): Promise<PreviaDevolucaoVenda> {
    const vendaId = validar(z.uuid(), id);
    return this.s.tenancy.cx().consulta((db) => previaDevolucao(db, sessao, vendaId));
  }

  /**
   * Grava a devolução feita no ERP (ERP 15.4.3; F3-B59; D244, D245): a 7300001 primeiro (`travaVersao`) e depois a linha
   * da venda, como o cancelamento. Devolve o detalhe atualizado (por isso também `vendas.ver`, como o cancelamento), a
   * devolução e o vale-troca emitido, com os 4 dígitos só nesta resposta (D230).
   */
  @Permissao('vendas.ver', 'vendas.cancelar')
  @Post(':id/devolucoes')
  @HttpCode(200)
  async devolver(
    @Param('id') id: string,
    @Body() corpo: unknown,
    @Sessao() sessao: SessaoErp,
    @Req() req: RequisicaoGenesis,
  ): Promise<RespostaDevolverVenda> {
    const vendaId = validar(z.uuid(), id);
    const dados = validar(devolverVendaSchema, corpo ?? {});
    const { devolucao, valeEmitido } = await this.s.tenancy
      .cx()
      .transacao(
        (tx) =>
          devolverVendaPeloErp(
            tx,
            { auditoria: this.s.auditoria, origem: origemDaRequisicao(req) },
            sessao,
            vendaId,
            dados,
          ),
        { travaVersao: true },
      );
    return { ...(await this.detalhar(vendaId, sessao)), devolucaoGravada: devolucao, valeEmitido };
  }

  /** Cancela a devolução feita no ERP (F3-B59): o estorno, a quantidade e a situação da venda, o vale cancelado. */
  @Permissao('vendas.ver', 'vendas.cancelar')
  @Post(':id/devolucoes/:trocaId/cancelar')
  @HttpCode(200)
  async cancelarDevolucao(
    @Param('id') id: string,
    @Param('trocaId') trocaIdBruto: string,
    @Body() corpo: unknown,
    @Sessao() sessao: SessaoErp,
    @Req() req: RequisicaoGenesis,
  ): Promise<VendaDetalhe> {
    const vendaId = validar(z.uuid(), id);
    const trocaId = validar(z.uuid(), trocaIdBruto);
    const dados = validar(cancelarDevolucaoSchema, corpo ?? {});
    await this.s.tenancy
      .cx()
      .transacao(
        (tx) =>
          cancelarDevolucaoPeloErp(
            tx,
            { auditoria: this.s.auditoria, origem: origemDaRequisicao(req) },
            sessao,
            vendaId,
            trocaId,
            dados,
          ),
        { travaVersao: true },
      );
    return this.detalhar(vendaId, sessao);
  }

  /** A troca (F3-B50): o link da Auditoria e do bloco "Trocas"; a loja permitida é a da troca. */
  @Permissao('vendas.ver')
  @Get('trocas/:id')
  async detalharTroca(@Param('id') id: string, @Sessao() sessao: SessaoErp): Promise<TrocaDetalhe> {
    const trocaId = validar(z.uuid(), id);
    const [troca] = await this.s.tenancy
      .cx()
      .consulta((db) => lerTrocas(db, { trocaId }, lojaVisivel(sessao, sql`t.loja_id`)));
    if (!troca) throw ErroApi.naoEncontrado('Troca não encontrada.');
    return troca;
  }

  /**
   * O "Ciente" de um alerta da venda ou da troca dela (D231; `vendas.cancelar`): o crítico da venda trocada cancelada
   * no caixa e os avisos de troca, com a auditoria `conferir`.
   */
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
          LOCALIZACAO_VENDAS,
        ),
      );
  }
}
