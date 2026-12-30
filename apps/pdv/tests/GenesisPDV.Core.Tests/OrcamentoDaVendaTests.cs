using GenesisPDV.Core.Comum;
using GenesisPDV.Core.Numeros;
using GenesisPDV.Core.Precos;
using GenesisPDV.Core.Produtos;
using GenesisPDV.Core.Vendas;
using static GenesisPDV.Core.Tests.CatalogoTeste;
using static GenesisPDV.Core.Tests.Fixtures;

namespace GenesisPDV.Core.Tests;

/// <summary>
/// "Salvar como orçamento" (PDV 24.2; Fase 3, F3-B73; D118): a venda aberta vira o conteúdo do <c>orcamento.criado_no_caixa</c>
/// v1. As recusas com o motivo e o item (complemento, combo com componente trocado, item de balança por valor, em pagamento,
/// pagamento lançado com a volta aos itens, acréscimo no total, venda vazia, orçamento importado); o fardo rateado sem perder
/// o centavo; o gelado dentro do preço unitário com o aviso; a promoção e o
/// desconto do operador no item no <c>desconto_item</c>; o desconto no total no <c>desconto_valor</c>; o combo padrão numa
/// linha do kit; lote e casco fora, com o aviso; o cliente e o vendedor da venda.
/// </summary>
public class OrcamentoDaVendaTests
{
    private const decimal Limite = 100m;

    private static ConteudoOrcamento Montar(Venda venda) => OrcamentoDaVenda.Montar(venda);

    private static void ConferirSomas(ConteudoOrcamento c)
    {
        Assert.All(c.Itens, i => Assert.Equal(Arredondamento.Arred2(i.Quantidade * i.PrecoUnitario) - i.DescontoItem, i.ValorTotal));
        Assert.Equal(c.Itens.Sum(i => i.ValorBruto), c.SubtotalBruto);
        Assert.Equal(c.SubtotalBruto - c.DescontoItens - c.DescontoValor, c.Total);
        Assert.Equal(Enumerable.Range(1, c.Itens.Count), c.Itens.Select(i => i.Sequencia));
    }

    [Fact]
    public void Itens_descontos_cliente_e_vendedor_da_venda_vao_para_o_orcamento()
    {
        var venda = VendaPreco();
        var brahma = Brahma();
        var a = venda.AdicionarItem(Lido(brahma), 12m, "1", Agora);
        var b = venda.AdicionarItem(Lido(Produto("VODKA 1L", 40m)), 2m, "2", Agora);
        Assert.True(venda.AplicarDescontoItem(b.Sequencia, new Desconto(TipoDesconto.Valor, 5m), Limite).Aplicado);
        Assert.True(venda.AplicarDescontoTotal(new Desconto(TipoDesconto.Valor, 3m), Limite).Aplicado);
        var cliente = Guid.CreateVersion7();
        var vendedor = Guid.CreateVersion7();
        venda.IdentificarCliente(null, "BAR DO ZE", cliente, Agora);
        venda.DefinirVendedor(vendedor);

        var c = Montar(venda);

        Assert.Equal(2, c.Itens.Count);
        // 12 latas no atacado (3,19): a quantidade e o preço da venda, sem desconto.
        Assert.Equal((brahma.Id, 12m, 3.19m, 0m, 38.28m), (c.Itens[0].ProdutoId, c.Itens[0].Quantidade, c.Itens[0].PrecoUnitario, c.Itens[0].DescontoItem, c.Itens[0].ValorTotal));
        Assert.Equal((2m, 40m, 5m, 75m), (c.Itens[1].Quantidade, c.Itens[1].PrecoUnitario, c.Itens[1].DescontoItem, c.Itens[1].ValorTotal));
        Assert.Equal(("CERV BRAHMA LT 350ML", "UN"), (c.Itens[0].Descricao, c.Itens[0].Unidade));
        Assert.Equal((118.28m, 5m, 3m, 110.28m), (c.SubtotalBruto, c.DescontoItens, c.DescontoValor, c.Total));
        Assert.Equal(venda.Total, c.Total);
        Assert.Equal((cliente, vendedor), (c.PessoaId, c.VendedorId));
        Assert.Empty(c.Avisos);
        ConferirSomas(c);
        Assert.Equal(1, a.Sequencia);
    }

    [Fact]
    public void A_promocao_vai_no_desconto_do_item()
    {
        var lata = Produto("CERV BRAHMA LT 350ML", 3.49m);
        var venda = VendaPreco();
        venda.DefinirPromocoes(new PromocoesDaVenda(
            [new Promocao(Guid.CreateVersion7(), "LEVE 3 PAGUE 2", new RegraPromocao.LevePague(3, 2)) { Produtos = new HashSet<Guid> { lata.Id } }], Agora));
        var item = venda.AdicionarItem(Lido(lata), 6m, "1", Agora);
        Assert.Equal(6.98m, item.DescontoPromocao);

        var c = Montar(venda);

        Assert.Equal((6m, 3.49m, 20.94m, 6.98m, 13.96m), (c.Itens[0].Quantidade, c.Itens[0].PrecoUnitario, c.Itens[0].ValorBruto, c.Itens[0].DescontoItem, c.Itens[0].ValorTotal));
        Assert.Equal(venda.Total, c.Total);
        ConferirSomas(c);
    }

    [Fact]
    public void O_gelado_vai_no_preco_unitario_com_o_aviso_de_que_a_marca_se_perde()
    {
        var venda = VendaPreco();
        var item = venda.AdicionarItem(Lido(Produto("CERV SKOL LT 350ML", 2.99m, new TabelaPreco(AcrescimoGelada: 1.00m))), 2m, "1", Agora);
        venda.AlternarGelado(item.Sequencia);

        var c = Montar(venda);

        Assert.Equal((3.99m, 7.98m), (c.Itens[0].PrecoUnitario, c.Itens[0].ValorTotal));
        var aviso = Assert.Single(c.Avisos);
        Assert.StartsWith(OrcamentoDaVenda.AvisoGelado, aviso);
        Assert.Contains("CERV SKOL LT 350ML", aviso);
    }

    [Fact]
    public void O_combo_padrao_vira_uma_linha_do_kit_pelo_preco_do_combo()
    {
        var venda = VendaPreco();
        var combo = ComboWhisky();
        var linhas = venda.AdicionarCombo(combo, combo.EscolhasPadrao, 2m, "2*0500", Agora);
        Assert.Equal(3, linhas.Count);

        var c = OrcamentoDaVenda.Montar(venda, unidadeDoKit: id => id == combo.Kit.Id ? "CB" : null);

        var linha = Assert.Single(c.Itens);
        Assert.Equal((combo.Kit.Id, "COMBO DE WHISKY 1L", "CB"), (linha.ProdutoId, linha.Descricao, linha.Unidade));
        Assert.Equal((2m, 129.90m, 259.80m), (linha.Quantidade, linha.PrecoUnitario, linha.ValorTotal));
        Assert.Equal(venda.Total, c.Total);
        ConferirSomas(c);
    }

    [Fact]
    public void O_fardo_rateado_nao_fica_um_centavo_abaixo_da_venda()
    {
        // 25 fardos de 12 a R$ 47,95 = 300 latas: o bruto da venda é 1198,75 e o preço da lata 3,9958 (o rateio em 4 casas),
        // mas 300 × 3,9958 = 1198,74. O preço sobe para 3,9959 (1198,77) e os 0,02 vão no desconto do item.
        var fardoId = Guid.NewGuid();
        var lata = Produto("CERV PILSEN LT 350ML", 4.50m, new TabelaPreco(Embalagens: [new EmbalagemPreco(fardoId, 12m, 47.95m, "FD")]));
        var venda = VendaPreco();
        var fardo = venda.AdicionarItem(Fardo(lata, fardoId, 12m, 47.95m), 25m, "17890000000001", Agora);
        Assert.Equal((300m, 3.9958m, 1198.75m), (fardo.Quantidade, fardo.PrecoUnitario, fardo.ValorBruto));

        var c = Montar(venda);

        var linha = Assert.Single(c.Itens);
        Assert.Equal((300m, 3.9959m, 1198.77m, 0.02m, 1198.75m), (linha.Quantidade, linha.PrecoUnitario, linha.ValorBruto, linha.DescontoItem, linha.ValorTotal));
        Assert.Equal((1198.75m, 1198.75m), (venda.Total, c.Total));
        ConferirSomas(c);
    }

    [Fact]
    public void Lote_e_casco_nao_vao_e_o_operador_e_avisado()
    {
        var venda = VendaPreco();
        var cerveja = venda.AdicionarItem(Lido(Original600()), 2m, "0600", Agora, lote: new LoteItem(null, "L2026", null));
        var casco = venda.RegistrarCascosTrazidos(cerveja.Sequencia, 0m, Garrafa, Agora)!;
        Assert.True(casco.EhCasco);

        var c = Montar(venda);

        var linha = Assert.Single(c.Itens);
        Assert.Equal((cerveja.ProdutoId, 19.80m), (linha.ProdutoId, linha.ValorTotal));
        Assert.Contains(OrcamentoDaVenda.AvisoLote + ".", c.Avisos);
        Assert.Contains(OrcamentoDaVenda.AvisoCascos + ".", c.Avisos);
        ConferirSomas(c);
    }

    [Fact]
    public void Descricao_longa_e_cortada_no_tamanho_do_contrato()
    {
        var venda = VendaPreco();
        venda.AdicionarItem(Lido(Produto(new string('A', 130), 1m, unidade: "UNIDADE")), 1m, "1", Agora);

        var c = Montar(venda);

        Assert.Equal((120, "UNIDAD"), (c.Itens[0].Descricao.Length, c.Itens[0].Unidade));
    }

    // ---------------------------------------------------------------- recusas, com o motivo e o item

    [Fact]
    public void Item_com_complemento_e_recusado_com_o_item()
    {
        var venda = VendaPreco();
        venda.AdicionarItem(new ProdutoResolvido(ComplementosTests.Porcao()), 1m, "0300", Agora, complementos: [ComplementosTests.Barbecue]);

        var erro = Assert.Throws<RegraNegocioException>(() => Montar(venda));

        Assert.Contains("Item 1", erro.Message);
        Assert.Contains("complemento", erro.Message);
    }

    [Fact]
    public void Combo_com_componente_trocado_e_recusado()
    {
        var venda = VendaPreco();
        venda.AdicionarCombo(ComboWhisky(), [0, 1, 0], 1m, "0500", Agora);

        var erro = Assert.Throws<RegraNegocioException>(() => Montar(venda));

        Assert.Contains("componente trocado", erro.Message);
    }

    [Fact]
    public void Item_da_balanca_por_valor_e_recusado()
    {
        var venda = NovaVenda();
        var queijo = Produto("QUEIJO COALHO KG", 39.90m, unidade: "KG") with { BalancaTipo = TipoBalancaProduto.Peso, BalancaPlu = 123 };
        var leitura = LeitorEtiqueta.Ler("2001230015909", ConfiguracaoBalanca.Padrao);
        var item = venda.AdicionarEtiqueta(Lido(queijo), leitura.Etiqueta!, Agora);
        Assert.Equal(OrigemPreco.Balanca, item.OrigemPreco);

        var erro = Assert.Throws<RegraNegocioException>(() => Montar(venda));

        Assert.Contains("balança", erro.Message);
        Assert.Contains("QUEIJO COALHO KG", erro.Message);
    }

    [Fact]
    public void Em_pagamento_com_pagamento_lancado_acrescimo_e_venda_vazia_sao_recusados()
    {
        var emPagamento = VendaComItens(10m);
        emPagamento.IniciarPagamento();
        emPagamento.LancarPagamento(Dinheiro, 5m, Agora);
        Assert.Equal(OrcamentoDaVenda.MensagemForaDoAndamento, Assert.Throws<RegraNegocioException>(() => Montar(emPagamento)).Message);

        // O pagamento lançado e a volta aos itens (o Esc do F10): a venda está em andamento, mas o pagamento (um PIX ou cartão
        // aprovado) sumiria com a venda encerrada sem venda.
        var comPagamento = VendaComItens(10m);
        comPagamento.IniciarPagamento();
        comPagamento.LancarPagamento(Dinheiro, 5m, Agora);
        comPagamento.VoltarParaItens();
        Assert.Equal(StatusVenda.EmAndamento, comPagamento.Status);
        Assert.NotEmpty(comPagamento.PagamentosAtivos);
        Assert.Equal(OrcamentoDaVenda.MensagemComPagamento, Assert.Throws<RegraNegocioException>(() => Montar(comPagamento)).Message);

        var comAcrescimo = VendaComItens(10m);
        comAcrescimo.AplicarAcrescimoTotal(1m);
        Assert.Equal(OrcamentoDaVenda.MensagemComAcrescimo, Assert.Throws<RegraNegocioException>(() => Montar(comAcrescimo)).Message);

        var vazia = NovaVenda();
        Assert.Equal(OrcamentoDaVenda.MensagemVendaVazia, Assert.Throws<RegraNegocioException>(() => Montar(vazia)).Message);

        var cancelada = VendaComItens(10m);
        cancelada.CancelarItem(1, Operador, Agora, Limite);
        Assert.Equal(OrcamentoDaVenda.MensagemVendaVazia, Assert.Throws<RegraNegocioException>(() => Montar(cancelada)).Message);
    }

    [Fact]
    public void Venda_com_orcamento_importado_nao_vira_outro_orcamento()
    {
        var venda = NovaVenda();
        venda.VincularOrcamento(new VinculoOrcamento(Guid.CreateVersion7(), "ORC00042", 0m, 0m, false));
        venda.AdicionarItem(Produto(10m), 1m, "1", Agora);

        var erro = Assert.Throws<RegraNegocioException>(() => Montar(venda));

        Assert.Equal(OrcamentoDaVenda.MensagemDeOrcamento("ORC00042"), erro.Message);
    }
}
