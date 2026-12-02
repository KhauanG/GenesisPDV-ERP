import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  Post,
  Query,
  Req,
  Res,
  type StreamableFile,
} from '@nestjs/common';
import {
  ajusteEstoqueRelatorioSchema,
  consultaCurvaAbcSchema,
  consultaEanDuplicadoSchema,
  consultaHistoricoProdutosSchema,
  consultaEstoqueAtualSchema,
  consultaFechamentoCaixaSchema,
  consultaMovimentacaoEstoqueSchema,
  consultaMovimentacaoSinteticaSchema,
  consultaNcmInvalidosSchema,
  consultaProdutosClientesSchema,
  consultaProdutosGeralSchema,
  consultaProdutosVendidosSchema,
  consultaSangriaReforcoSchema,
  consultaVendasGeralSchema,
  filtrosEvolucaoVendasSchema,
  filtrosVendasFormaPagamentoSchema,
  definirNcmLoteSchema,
  detalheHistoricoProdutoSchema,
  type DetalheHistoricoProduto,
  type ExportacaoEmTarefa,
  type RespostaCurvaAbc,
  type RespostaEanDuplicado,
  type RespostaEvolucaoVendas,
  type RespostaFechamentoCaixa,
  type RespostaHistoricoProdutos,
  type RespostaNcmInvalidos,
  type RespostaProdutosClientes,
  type RespostaProdutosGeral,
  type RespostaProdutosVendidos,
  type RespostaSangriaReforco,
  type RespostaVendasFormaPagamento,
  type RespostaVendasGeral,
  type ResultadoDefinirNcm,
  type RespostaEstoqueAtual,
  type RespostaMovimentacaoEstoque,
  type RespostaMovimentacaoSintetica,
  type ResultadoAjusteProduto,
} from '@genesis/shared';
import type { Response } from 'express';
import type { SessaoErp } from '../auth/auth.service.js';
import { Permissao } from '../autorizacao/decorators.js';
import { origemDaRequisicao, Sessao, type RequisicaoGenesis } from '../comum/requisicao.js';
import { SERVICOS } from '../comum/tokens-nest.js';
import { validar } from '../comum/zod.js';
import { z } from 'zod';
import { ajustarEstoqueDefinir, resumoEfetivacao } from '../estoques/acertos.js';
import type { Servicos } from '../servicos.js';
import { paginaCurvaAbc } from './curva-abc.js';
import { paginaEanDuplicado } from './ean-duplicado.js';
import { consultarEvolucaoVendas } from './evolucao-vendas.js';
import { LOCALIZACAO_ESTOQUE_ATUAL, paginaEstoqueAtual } from './estoque-atual.js';
import { paginaFechamentoCaixa } from './fechamento-caixa.js';
import { detalheHistoricoProduto, paginaHistoricoProdutos } from './historico-produtos.js';
import { paginaMovimentacao, paginaMovimentacaoSintetica } from './movimentacao.js';
import { definirNcmEmLote, paginaNcmInvalidos } from './ncm-invalidos.js';
import { paginaProdutosClientes } from './produtos-clientes.js';
import { paginaProdutosGeral } from './produtos-geral.js';
import { paginaProdutosVendidos } from './produtos-vendidos.js';
import { paginaSangriaReforco } from './sangria-reforco.js';
import { consultarVendasFormaPagamento } from './vendas-forma-pagamento.js';
import { paginaVendasGeral } from './vendas-geral.js';

/**
 * Relatórios (ERP 16): o Estoque Atual com o modal de ajuste (16.4; F2-B31, README da API › decisão 178), a
 * Movimentação de Estoque analítica (16.5; F2-B32, decisão 179) e sintética (F2-B33, decisão 180), o EAN duplicado
 * (MD 3.6.5; F2-B38, decisão 184), o Produtos geral e os NCMs inválidos com o "Definir NCM" em lote (16.1, 16.3;
 * F2-B41, decisão 187), o Histórico de produtos (16.2; F2-B42, decisão 188), o Vendas geral (16.15; REL-B2, decisão
 * 244), os Produtos vendidos (16.13; REL-B3, decisão 245), o Fechamento de caixa (16.7; REL-B4, decisão 246), a
 * Sangria/Reforço (16.8; REL-B5, decisão 247), as Vendas por forma de pagamento (16.16; REL-B6, decisão 248), a
 * Evolução de vendas (16.10; REL-B7, decisão 249), os Produtos x Clientes (16.11; REL-B8, decisão 250), a Curva ABC
 * (16.17; REL-B10, decisão 252) e a exportação
 * comum (ERP 3.5, 3.6; F2-B29, decisão 177): uma rota para todos os relatórios registrados em `ExportacaoRelatorios`
 * (`chave` do provedor). Até `LIMITE_EXPORTACAO` linhas responde o arquivo (`200`); acima, `202` com a tarefa
 * (`ExportacaoEmTarefa`), que o ERP acompanha no ícone Tarefas.
 * A permissão do relatório é conferida pelo provedor; aqui fica a comum.
 */
@Controller('relatorios')
export class RelatoriosController {
  constructor(@Inject(SERVICOS) private readonly s: Servicos) {}

  /** Estoque Atual (ERP 16.4): a página, com o total e os totais do relatório inteiro. */
  @Permissao('relatorios.estoque_atual')
  @Get('estoque-atual')
  async estoqueAtual(@Query() query: unknown, @Sessao() sessao: SessaoErp): Promise<RespostaEstoqueAtual> {
    const q = validar(consultaEstoqueAtualSchema, query);
    return this.s.tenancy.cx().consulta((db) => paginaEstoqueAtual(db, sessao, q));
  }

  /**
   * Modal de ajuste do Estoque Atual (ERP 16.4, 13.6): o mesmo núcleo do "Ajustar" do produto
   * (`ajustarEstoqueDefinir`, decisão 157) com a origem `relatorio_estoque` (AJUSTE_RELATORIO): um "Definir" de um
   * item, criado e efetivado na hora, na hora da contagem informada (padrão: agora), com a regra do saldo negativo, a
   * compensação das vendas tardias e o estoque permitido para movimentar. Exige ver o relatório e
   * `estoque_acertos.criar`; a auditoria fica no acerto (criar + efetivar), com a localização do relatório.
   */
  @Permissao('relatorios.estoque_atual', 'estoque_acertos.criar')
  @Post('estoque-atual/ajustar')
  @HttpCode(200)
  async ajustarEstoqueAtual(
    @Body() corpo: unknown,
    @Sessao() sessao: SessaoErp,
    @Req() req: RequisicaoGenesis,
  ): Promise<ResultadoAjusteProduto> {
    const { produtoId, ...dados } = validar(ajusteEstoqueRelatorioSchema, corpo);
    return this.s.tenancy.cx().transacao(
      async (tx) => {
        const { resultado, lojaId } = await ajustarEstoqueDefinir(
          tx,
          sessao,
          produtoId,
          dados,
          'relatorio_estoque',
        );
        const origem = origemDaRequisicao(req);
        await this.s.auditoria.registrar(tx, origem, {
          acao: 'criar',
          entidade: 'acertos_estoque',
          registroId: resultado.acertoId,
          localizacao: LOCALIZACAO_ESTOQUE_ATUAL,
          lojaId,
          descricao: `Ajuste de estoque pelo relatório Estoque Atual (acerto Nº ${resultado.codigo})`,
          depois: { produtoId, ...dados },
        });
        await this.s.auditoria.registrar(tx, origem, {
          acao: 'efetivar',
          entidade: 'acertos_estoque',
          registroId: resultado.acertoId,
          localizacao: LOCALIZACAO_ESTOQUE_ATUAL,
          lojaId,
          descricao: `Acerto efetivado: ${resumoEfetivacao({ ...resultado, itens: 1 })}`,
        });
        return resultado;
      },
      { travaVersao: true },
    );
  }

  /**
   * Movimentação de Estoque, visão analítica (ERP 16.5): a página depois do `cursor`, com o `proximoCursor` (sem
   * total). O custo só sai com `produtos.ver_custo`; o local tem de estar entre os estoques permitidos.
   */
  @Permissao('relatorios.movimentacao_estoque')
  @Get('movimentacao-estoque')
  async movimentacaoEstoque(
    @Query() query: unknown,
    @Sessao() sessao: SessaoErp,
  ): Promise<RespostaMovimentacaoEstoque> {
    const q = validar(consultaMovimentacaoEstoqueSchema, query);
    return this.s.tenancy.cx().consulta((db) => paginaMovimentacao(db, sessao, q));
  }

  /**
   * Movimentação de Estoque, visão sintética por produto (ERP 16.5; F2-B33): a página com o total e os totais de
   * custo; saldo inicial e final, entradas, saídas, custos e a última compra até o fim do período. Mesmas regras de
   * acesso da analítica.
   */
  @Permissao('relatorios.movimentacao_estoque')
  @Get('movimentacao-estoque/sintetica')
  async movimentacaoEstoqueSintetica(
    @Query() query: unknown,
    @Sessao() sessao: SessaoErp,
  ): Promise<RespostaMovimentacaoSintetica> {
    const q = validar(consultaMovimentacaoSinteticaSchema, query);
    return this.s.tenancy.cx().consulta((db) => paginaMovimentacaoSintetica(db, sessao, q));
  }

  /**
   * EAN duplicado (MD 3.6.5; F2-B38, decisão 184): os códigos `gtin` em mais de um produto, com os produtos de cada
   * um, a página pelos códigos com o total e o `geral.ean_duplicado` de agora. É `produtos.ver`: o filtro "EAN
   * duplicado" da listagem já mostra os mesmos produtos a quem vê o cadastro.
   */
  @Permissao('produtos.ver')
  @Get('ean-duplicado')
  async eanDuplicado(@Query() query: unknown): Promise<RespostaEanDuplicado> {
    const q = validar(consultaEanDuplicadoSchema, query);
    return this.s.tenancy.cx().consulta((db) => paginaEanDuplicado(db, q));
  }

  /**
   * Produtos geral (ERP 16.1; F2-B41, decisão 187): a página com o total, o custo, a venda (a da loja escolhida), o
   * atacado, o lucro, o lucro %, o markup % e os departamentos, e as médias do relatório inteiro em decimal. Custo,
   * lucro e markup só com `produtos.ver_custo`; a loja tem de estar entre as permitidas.
   */
  @Permissao('relatorios.produtos_geral')
  @Get('produtos-geral')
  async produtosGeral(@Query() query: unknown, @Sessao() sessao: SessaoErp): Promise<RespostaProdutosGeral> {
    const q = validar(consultaProdutosGeralSchema, query);
    return this.s.tenancy.cx().consulta((db) => paginaProdutosGeral(db, sessao, q));
  }

  /**
   * NCMs inválidos (ERP 16.3; F2-B41, decisão 187): os produtos (sem combo e serviço) com o NCM vazio, inexistente ou
   * fora de vigência e, com a tabela `cests` carregada, o CEST incompatível; a página com o total e a contagem por
   * motivo.
   */
  @Permissao('relatorios.ncm_invalidos')
  @Get('ncm-invalidos')
  async ncmInvalidos(@Query() query: unknown): Promise<RespostaNcmInvalidos> {
    const q = validar(consultaNcmInvalidosSchema, query);
    return this.s.tenancy.cx().consulta((db) => paginaNcmInvalidos(db, q));
  }

  /**
   * "Definir NCM" em lote (ERP 16.3): o NCM para os produtos marcados (até `LIMITE_DEFINIR_NCM`), cada um pelo
   * `atualizarProduto` com a versão do relatório, a auditoria própria e a descida ao PDV, tudo ou nada, com a trava de
   * ordenação (o 503 "sistema ocupado" amigável na espera). Exige ver o relatório e `produtos.editar`.
   */
  @Permissao('relatorios.ncm_invalidos', 'produtos.editar')
  @Post('ncm-invalidos/definir-ncm')
  @HttpCode(200)
  async definirNcm(
    @Body() corpo: unknown,
    @Sessao() sessao: SessaoErp,
    @Req() req: RequisicaoGenesis,
  ): Promise<ResultadoDefinirNcm> {
    const dados = validar(definirNcmLoteSchema, corpo);
    return this.s.tenancy
      .cx()
      .transacao((tx) => definirNcmEmLote(this.s, tx, sessao, origemDaRequisicao(req), dados), {
        travaVersao: true,
      });
  }

  /**
   * Histórico de produtos (ERP 16.2; F2-B42, decisão 188): a auditoria do produto e das filhas num período obrigatório
   * (a tabela é particionada por mês), com o texto legível montado para quem consulta (o custo só com
   * `produtos.ver_custo`, o que é de loja só das permitidas), a legenda G/E/R/I e a localização mapeada.
   */
  @Permissao('relatorios.historico_produtos')
  @Get('historico-produtos')
  async historicoProdutos(
    @Query() query: unknown,
    @Sessao() sessao: SessaoErp,
  ): Promise<RespostaHistoricoProdutos> {
    const q = validar(consultaHistoricoProdutosSchema, query);
    return this.s.tenancy.cx().consulta((db) => paginaHistoricoProdutos(db, sessao, q));
  }

  /**
   * Vendas geral (ERP 16.15; REL-B2, decisão 244): as vendas do período (ou os grupos do "Agrupado por") com o total
   * de linhas e os cards do período inteiro. Custo e lucro só com `vendas.ver_lucro`; as lojas têm de estar entre as
   * permitidas (403) e existir (422).
   */
  @Permissao('relatorios.vendas_geral')
  @Get('vendas-geral')
  async vendasGeral(@Query() query: unknown, @Sessao() sessao: SessaoErp): Promise<RespostaVendasGeral> {
    const q = validar(consultaVendasGeralSchema, query);
    return this.s.tenancy.cx().consulta((db) => paginaVendasGeral(db, sessao, q));
  }

  /**
   * Produtos vendidos (ERP 16.13; REL-B3, decisão 245): os produtos da visão escolhida (os 30 mais vendidos, os 10
   * menos vendidos, todos os vendidos ou os não vendidos) com o total de linhas e os totais do relatório inteiro. Custo,
   * lucro e margem só com `vendas.ver_lucro`; as lojas têm de estar entre as permitidas (403) e existir (422).
   */
  @Permissao('relatorios.produtos_vendidos')
  @Get('produtos-vendidos')
  async produtosVendidos(
    @Query() query: unknown,
    @Sessao() sessao: SessaoErp,
  ): Promise<RespostaProdutosVendidos> {
    const q = validar(consultaProdutosVendidosSchema, query);
    return this.s.tenancy.cx().consulta((db) => paginaProdutosVendidos(db, sessao, q));
  }

  /**
   * Fechamento de caixa (ERP 16.7; REL-B4, decisão 246): os fechamentos e as trocas de turno do período com o total de
   * linhas, os totais do relatório inteiro e as sessões sem o fechamento do caixa. O esperado do fechamento cego (o
   * calculado, as diferenças e o conferido) só com `fechamentos_caixa.ver`; as lojas têm de estar entre as permitidas
   * (403) e existir (422).
   */
  @Permissao('relatorios.fechamento_caixa')
  @Get('fechamento-caixa')
  async fechamentoCaixa(
    @Query() query: unknown,
    @Sessao() sessao: SessaoErp,
  ): Promise<RespostaFechamentoCaixa> {
    const q = validar(consultaFechamentoCaixaSchema, query);
    return this.s.tenancy.cx().consulta((db) => paginaFechamentoCaixa(db, sessao, q));
  }

  /**
   * Sangria/Reforço (ERP 16.8; REL-B5, decisão 247): as sangrias (com a do fechamento) e os reforços (com o fundo de
   * troco da abertura) do período, com o total de linhas e os quadros de cada grupo e dos cancelados (sem a situação).
   * As lojas têm de estar entre as permitidas (403) e existir (422).
   */
  @Permissao('relatorios.sangria_reforco')
  @Get('sangria-reforco')
  async sangriaReforco(
    @Query() query: unknown,
    @Sessao() sessao: SessaoErp,
  ): Promise<RespostaSangriaReforco> {
    const q = validar(consultaSangriaReforcoSchema, query);
    return this.s.tenancy.cx().consulta((db) => paginaSangriaReforco(db, sessao, q));
  }

  /**
   * Vendas por forma de pagamento (ERP 16.16; REL-B6, decisão 248): as formas do período (os pagamentos aprovados das
   * vendas que contam) com a quantidade, o ticket, o % do total, a taxa e o líquido estimados, e a linha de Total geral;
   * sem paginação. As lojas têm de estar entre as permitidas (403) e existir (422).
   */
  @Permissao('relatorios.vendas_forma_pagamento')
  @Get('vendas-forma-pagamento')
  async vendasFormaPagamento(
    @Query() query: unknown,
    @Sessao() sessao: SessaoErp,
  ): Promise<RespostaVendasFormaPagamento> {
    const f = validar(filtrosVendasFormaPagamentoSchema, query);
    return this.s.tenancy.cx().consulta((db) => consultarVendasFormaPagamento(db, sessao, f));
  }

  /**
   * Evolução de vendas (ERP 16.10; REL-B7, decisão 249): o total das vendas que contam em dois anos, linha a linha por
   * dia, semana, mês ou hora (a partir da hora de corte), com a variação e os totais; sem paginação. As lojas têm de
   * estar entre as permitidas (403) e existir (422).
   */
  @Permissao('relatorios.evolucao_vendas')
  @Get('evolucao-vendas')
  async evolucaoVendas(
    @Query() query: unknown,
    @Sessao() sessao: SessaoErp,
  ): Promise<RespostaEvolucaoVendas> {
    const f = validar(filtrosEvolucaoVendasSchema, query);
    return this.s.tenancy.cx().consulta((db) => consultarEvolucaoVendas(db, sessao, f));
  }

  /**
   * Produtos x Clientes (ERP 16.11; REL-B8, decisão 250): os itens das vendas com cliente cadastrado (REL-Q5 ★(A)), com o
   * cliente (código e nome, sem o documento), a loja, a data, o produto (o combo ao lado), a quantidade e o valor, com o
   * total de linhas e os totais do relatório inteiro. As lojas têm de estar entre as permitidas (403) e existir (422).
   */
  @Permissao('relatorios.produtos_clientes')
  @Get('produtos-clientes')
  async produtosClientes(
    @Query() query: unknown,
    @Sessao() sessao: SessaoErp,
  ): Promise<RespostaProdutosClientes> {
    const q = validar(consultaProdutosClientesSchema, query);
    return this.s.tenancy.cx().consulta((db) => paginaProdutosClientes(db, sessao, q));
  }

  /**
   * Curva ABC (ERP 16.17; REL-B10, decisão 252): os produtos vendidos do período classificados em A, B e C pelo
   * faturamento, pela quantidade (dentro de cada unidade) ou pelo lucro bruto, com as três classes lado a lado, o total
   * de produtos e os cards por classe. O critério lucro e as colunas de lucro só com `vendas.ver_lucro`; as lojas têm de
   * estar entre as permitidas (403) e existir (422); acima de 20.000 produtos vendidos, 422.
   */
  @Permissao('relatorios.curva_abc')
  @Get('curva-abc')
  async curvaAbc(@Query() query: unknown, @Sessao() sessao: SessaoErp): Promise<RespostaCurvaAbc> {
    const q = validar(consultaCurvaAbcSchema, query);
    return this.s.tenancy.cx().consulta((db) => paginaCurvaAbc(db, sessao, q));
  }

  @Permissao('relatorios.exportar')
  @Get(':relatorio/exportar')
  async exportar(
    @Param('relatorio') relatorio: string,
    @Query() query: Record<string, unknown>,
    @Sessao() sessao: SessaoErp,
    @Req() req: RequisicaoGenesis,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile | ExportacaoEmTarefa> {
    const r = await this.s.exportacoes.exportar(sessao, origemDaRequisicao(req), relatorio, query ?? {});
    if (r.tipo === 'arquivo') return r.arquivo;
    res.status(202);
    return r.tarefa;
  }

  /**
   * "Ver diferença completa" de uma linha do Histórico de produtos (F2-B42): todos os campos que mudaram, antes e
   * depois, no mesmo escopo. Depois do `:relatorio/exportar`, para `historico-produtos/exportar` (a exportação deste
   * relatório, pelo provedor comum) não cair aqui.
   */
  @Permissao('relatorios.historico_produtos')
  @Get('historico-produtos/:id')
  async historicoProdutoDetalhe(
    @Param('id') idBruto: string,
    @Query() query: unknown,
    @Sessao() sessao: SessaoErp,
  ): Promise<DetalheHistoricoProduto> {
    const id = validar(z.uuid(), idBruto);
    const { ocorridoEm } = validar(detalheHistoricoProdutoSchema, query);
    return this.s.tenancy.cx().consulta((db) => detalheHistoricoProduto(db, sessao, id, ocorridoEm));
  }
}
