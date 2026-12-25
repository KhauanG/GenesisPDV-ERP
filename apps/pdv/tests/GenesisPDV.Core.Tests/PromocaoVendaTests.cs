using GenesisPDV.Core.Comum;
using GenesisPDV.Core.Precos;
using GenesisPDV.Core.Produtos;
using GenesisPDV.Core.Vendas;
using static GenesisPDV.Core.Tests.CatalogoTeste;
using static GenesisPDV.Core.Tests.Fixtures;

namespace GenesisPDV.Core.Tests;

/// <summary>
/// Promoções na venda (PDV 11.4; Fase 3, F3-B36): a reavaliação a cada mudança dos itens, fora do limite do operador; a
/// vigência presa à última inclusão; a promoção da forma de pagamento, que entra e sai com o pagamento (F3-Q9, D80); a
/// convivência com o desconto no item e no total, o parcelado e o preço digitado; e a venda relida do banco.
/// </summary>
public class PromocaoVendaTests
{
    private const decimal Limite = 10m;

    private static readonly FormaPagamentoInfo Credito = new(
        Guid.CreateVersion7(), "Crédito", "03", "cartao_credito", PermiteTroco: false, Integracao: IntegracaoForma.PosExterno,
        PermiteParcelar: true, ParcelasMaximo: 6);

    private static readonly ProdutoVenda Lata = Produto("CERV BRAHMA LT 350ML", 3.49m, new TabelaPreco(PrecoParcelado: 3.69m));
    private static readonly ProdutoVenda Vodka = Produto("VODKA 1L", 40m);

    private static Promocao LevePague(Guid produto, int leve = 3, int pague = 2) =>
        new(Guid.CreateVersion7(), $"LEVE {leve} PAGUE {pague}", new RegraPromocao.LevePague(leve, pague)) { Produtos = new HashSet<Guid> { produto } };

    private static Promocao NoPix(decimal percentual = 5m) =>
        new(Guid.CreateVersion7(), "PIX", new RegraPromocao.FormaPagamento(Pix.Id, percentual));

    private static Venda Nova(params Promocao[] promocoes)
    {
        var venda = VendaPreco();
        venda.DefinirPromocoes(new PromocoesDaVenda(promocoes, Agora));
        return venda;
    }

    private static void ConferirSomas(Venda v)
    {
        Assert.Equal(v.Total, v.ItensAtivos.Sum(i => i.ValorLiquido));
        Assert.All(v.ItensAtivos, i => Assert.True(i.ValorLiquido >= 0.01m));
        Assert.All(v.Itens, i => Assert.Equal(i.DescontoPromocao > 0m, i.PromocaoId is not null));
    }

    // ---------------------------------------------------------------- itens

    [Fact]
    public void Leve_3_pague_2_em_6_latas_nao_pede_senha()
    {
        // Critério 11.5: o operador com limite 0% inclui e conclui; a promoção não conta no limite dele.
        var promocao = LevePague(Lata.Id);
        var venda = Nova(promocao);

        var item = venda.AdicionarItem(Lido(Lata), 6m, "1", Agora);

        Assert.Equal(6.98m, item.DescontoPromocao);
        Assert.Equal(promocao.Id, item.PromocaoId);
        Assert.Equal(13.96m, venda.Total);
        Assert.Empty(venda.Liberacoes);
        venda.AlterarQuantidade(item.Sequencia, 5m, limiteOperadorPct: 0m);
        Assert.Equal(3.49m, item.DescontoPromocao);
        venda.IniciarPagamento();
        venda.LancarPagamento(Dinheiro, venda.Total, Agora);
        venda.Finalizar(Agora, Guid.CreateVersion7());
        Assert.Equal(13.96m, venda.Total);
        ConferirSomas(venda);
    }

    [Fact]
    public void Reavalia_a_cada_inclusao_e_cancelamento()
    {
        var venda = Nova(LevePague(Lata.Id));
        venda.AdicionarItem(Lido(Lata), 1m, "1", Agora);
        venda.AdicionarItem(Lido(Lata), 1m, "1", Agora);
        Assert.Equal(0m, venda.DescontoPromocoes);

        venda.AdicionarItem(Lido(Lata), 1m, "1", Agora);
        Assert.Equal(3.49m, venda.DescontoPromocoes);

        venda.CancelarItem(3, Operador, Agora, 0m);
        Assert.Equal(0m, venda.DescontoPromocoes);
        Assert.Equal(6.98m, venda.Total);

        venda.AdicionarItem(Lido(Lata), 4m, "1", Agora);
        Assert.Equal(6.98m, venda.DescontoPromocoes);

        // O cancelamento parcial é livre com a promoção: ela é refeita no que sobra.
        var sobra = venda.CancelarItem(4, Operador, Agora, 0m, quantidade: 1m);
        Assert.Equal(3m, sobra!.Quantidade);
        Assert.Equal(3.49m, venda.DescontoPromocoes);
        ConferirSomas(venda);
    }

    [Fact]
    public void A_promocao_vencida_fica_ate_a_proxima_inclusao()
    {
        // Happy hour: SYNC 16.2, "mantém o preço da inclusão; próxima inclusão recalcula".
        var happy = new Promocao(Guid.CreateVersion7(), "HAPPY HOUR", new RegraPromocao.PrecoFixo(30m))
        {
            Produtos = new HashSet<Guid> { Vodka.Id },
            Fim = Agora.AddMinutes(1),
        };
        var venda = Nova(happy);
        var item = venda.AdicionarItem(Lido(Vodka), 2m, "1", Agora);
        Assert.Equal(20m, item.DescontoPromocao);

        var depois = Agora.AddMinutes(5);
        venda.DefinirPromocoes(new PromocoesDaVenda([happy], depois));
        venda.AplicarDescontoTotal(Desconto.EmReais(1m), Limite);
        venda.AlterarQuantidade(item.Sequencia, 1m, Limite);
        venda.IniciarPagamento();
        Assert.Equal(29m, venda.Total);
        venda.VoltarParaItens();

        venda.AdicionarItem(Lido(Lata), 1m, "2", depois);
        Assert.Equal(0m, item.DescontoPromocao);
        Assert.Null(item.PromocaoId);
        ConferirSomas(venda);
    }

    [Fact]
    public void Promocoes_desligadas_tiram_a_promocao_na_proxima_inclusao()
    {
        var venda = Nova(LevePague(Lata.Id));
        venda.AdicionarItem(Lido(Lata), 3m, "1", Agora);
        venda.DefinirPromocoes(new PromocoesDaVenda([], Agora));

        venda.AdicionarItem(Lido(Vodka), 1m, "2", Agora);

        Assert.Equal(0m, venda.DescontoPromocoes);
    }

    [Fact]
    public void A_categoria_acima_do_produto_da_a_promocao()
    {
        var bebidas = Guid.CreateVersion7();
        var promocao = new Promocao(Guid.CreateVersion7(), "BEBIDAS 10%", new RegraPromocao.DescontoPercentual([new FaixaPromocao(0m, 10m)]))
        {
            Categorias = new HashSet<Guid> { bebidas },
        };
        var venda = Nova(promocao);

        venda.AdicionarItem(Lido(Vodka with { Categorias = [Guid.CreateVersion7(), bebidas] }), 1m, "1", Agora);

        Assert.Equal(4m, venda.DescontoPromocoes);
    }

    [Fact]
    public void A_operacao_recusada_devolve_a_promocao_de_antes()
    {
        var venda = Nova(LevePague(Lata.Id));
        var item = venda.AdicionarItem(Lido(Lata), 3m, "1", Agora);
        venda.IniciarPagamento();
        venda.LancarPagamento(Dinheiro, 1m, Agora);
        venda.VoltarParaItens();
        venda.DefinirPromocoes(new PromocoesDaVenda([LevePague(Lata.Id, 4, 1)], Agora));

        // Com dinheiro lançado, a promoção nova que derruba o total é recusada (decisão 8).
        Assert.Throws<RegraNegocioException>(() => venda.AdicionarItem(Lido(Lata), 1m, "1", Agora));

        Assert.Equal(3.49m, item.DescontoPromocao);
        Assert.Equal(6.98m, venda.Total);
        Assert.Equal(3m, venda.VolumeTotal);
    }

    // ---------------------------------------------------------------- descontos do operador e preços

    [Fact]
    public void O_limite_do_operador_nao_conta_a_promocao()
    {
        var venda = Nova(LevePague(Lata.Id));
        var item = venda.AdicionarItem(Lido(Lata), 3m, "1", Agora);

        // 10% do valor de tabela, com a promoção de 33% já dada.
        Assert.True(venda.AplicarDescontoItem(item.Sequencia, Desconto.EmPercentual(10m), Limite).Aplicado);
        Assert.Equal(1.05m, item.DescontoItem);
        Assert.Equal(3.49m, item.DescontoPromocao);
        Assert.False(venda.AplicarDescontoItem(item.Sequencia, Desconto.EmPercentual(11m), Limite).Aplicado);

        // O máximo do item é o valor dele menos a promoção (12.2).
        Assert.Throws<RegraNegocioException>(() => venda.AplicarDescontoItem(item.Sequencia, Desconto.EmReais(6.98m), 100m));
        ConferirSomas(venda);
    }

    [Fact]
    public void O_desconto_no_total_e_rateado_depois_da_promocao()
    {
        var venda = Nova(LevePague(Lata.Id));
        var lata = venda.AdicionarItem(Lido(Lata), 3m, "1", Agora);
        var vodka = venda.AdicionarItem(Lido(Vodka), 1m, "2", Agora);

        Assert.True(venda.AplicarDescontoTotal(Desconto.EmPercentual(10m), Limite).Aplicado);

        // 10% de (10,47 − 3,49 + 40,00) = 4,70, na proporção do que cada linha vale depois da promoção.
        Assert.Equal(4.70m, venda.DescontoTotal);
        Assert.Equal(0.70m, lata.DescontoRateado);
        Assert.Equal(4.00m, vodka.DescontoRateado);
        Assert.Equal(42.28m, venda.Total);

        // O cancelamento da lata refaz a promoção, o % e o rateio.
        venda.CancelarItem(lata.Sequencia, Operador, Agora, Limite);
        Assert.Equal(4.00m, venda.DescontoTotal);
        Assert.Equal(36.00m, venda.Total);
        ConferirSomas(venda);
    }

    // D63 do PR-23: a promoção encolhe a base do desconto em % e não conta na medida; o % aceito ali não pode crescer
    // sozinho além do limite quando a base volta.

    private static Promocao VodkaA4(DateTimeOffset? fim = null) =>
        new(Guid.CreateVersion7(), "VODKA A 4", new RegraPromocao.PrecoFixo(4m)) { Produtos = new HashSet<Guid> { Vodka.Id }, Fim = fim };

    /// <summary>Vodka de R$ 40,00 por R$ 4,00 e 90% no total: R$ 3,60, 9% da tabela, dentro do limite de 10%.</summary>
    private static Venda Com90PorCento(Promocao promocao)
    {
        var venda = Nova(promocao);
        venda.AdicionarItem(Lido(Vodka), 1m, "1", Agora);
        Assert.True(venda.AplicarDescontoTotal(Desconto.EmPercentual(90m), Limite).Aplicado);
        Assert.Equal(3.60m, venda.DescontoTotal);
        return venda;
    }

    private static void ConferirAjustado(Venda venda, decimal desconto)
    {
        Assert.Equal(desconto, venda.DescontoTotal);
        Assert.Null(venda.DescontoTotalPct);
        Assert.True(venda.DescontoTotal <= venda.ItensAtivos.Sum(i => i.ValorTabela) * Limite / 100m);
        Assert.Empty(venda.Liberacoes);
        Assert.Contains(venda.ConsumirAvisos(), a => a.StartsWith("Desconto no total de 90", StringComparison.Ordinal) && a.Contains("ajustado", StringComparison.Ordinal));
        ConferirSomas(venda);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public void O_percentual_no_total_nao_passa_do_limite_com_a_inclusao_sem_promocao(bool relida)
    {
        var promocao = VodkaA4();
        var venda = Com90PorCento(promocao);
        if (relida)
        {
            venda = Reler(venda, Limite);
            venda.RetomarPromocoes(new PromocoesDaVenda([promocao], venda.UltimaInclusaoEm));
            Assert.Equal(3.60m, venda.DescontoTotal);
        }

        venda.AdicionarItem(Lido(Lata), 100m, "1", Agora);

        // 10% de (40,00 + 349,00), e não 90% de 353,00.
        ConferirAjustado(venda, 38.90m);
        Assert.Equal(314.10m, venda.Total);

        // Ajustado, o valor fica em R$: a venda relida não volta aos 90%.
        Assert.Equal(38.90m, Reler(venda, Limite).DescontoTotal);
    }

    [Fact]
    public void O_percentual_no_total_nao_passa_do_limite_com_a_quantidade_maior()
    {
        var venda = Com90PorCento(VodkaA4());
        var bala = venda.AdicionarItem(Lido(Produto("BALA", 0.10m)), 1m, "2", Agora);
        Assert.Equal(90m, venda.DescontoTotalPct);

        venda.AlterarQuantidade(bala.Sequencia, 100m, Limite);

        ConferirAjustado(venda, 5.00m);
    }

    [Fact]
    public void O_percentual_no_total_nao_passa_do_limite_com_a_promocao_vencida()
    {
        var promocao = VodkaA4(Agora.AddMinutes(1));
        var venda = Com90PorCento(promocao);
        var depois = Agora.AddMinutes(5);
        venda.DefinirPromocoes(new PromocoesDaVenda([promocao], depois));

        venda.AdicionarItem(Lido(Lata), 1m, "2", depois);

        Assert.Equal(0m, venda.DescontoPromocoes);
        ConferirAjustado(venda, 4.34m);
    }

    [Fact]
    public void O_percentual_no_total_nao_passa_do_limite_com_o_preco_digitado()
    {
        var venda = Com90PorCento(VodkaA4());

        // Subir o preço não pede liberação, mas tira a promoção da linha.
        Assert.True(venda.AlterarPrecoItem(1, 40.01m, Limite).Aplicado);

        Assert.Equal(0m, venda.DescontoPromocoes);
        ConferirAjustado(venda, 4.00m);
    }

    [Fact]
    public void O_percentual_no_total_segue_o_teto_quando_o_pagamento_da_forma_sai()
    {
        // O desconto dado antes da forma volta inteiro quando o pagamento dela é removido.
        var venda = Nova(NoPix(50m));
        venda.AdicionarItem(Lido(Vodka), 1m, "1", Agora);
        Assert.True(venda.AplicarDescontoTotal(Desconto.EmPercentual(10m), Limite).Aplicado);
        venda.IniciarPagamento();
        venda.LancarPagamento(Pix, 18m, Agora, pix: PixConfirmado, oferta: venda.PreverPromocaoDaForma(Pix, Agora));
        Assert.Equal(2m, venda.DescontoTotal);

        venda.RemoverPagamento(1);

        Assert.Equal(4m, venda.DescontoTotal);
        Assert.Equal(10m, venda.DescontoTotalPct);
        Assert.Empty(venda.ConsumirAvisos());
    }

    [Fact]
    public void Diminuir_ou_cancelar_acima_do_limite_continua_recusado()
    {
        var venda = Nova(LevePague(Vodka.Id, 2, 1));
        var item = venda.AdicionarItem(Lido(Vodka), 2m, "1", Agora);
        Assert.True(venda.AplicarDescontoTotal(Desconto.EmPercentual(20m), Limite).Aplicado);

        Assert.Throws<RegraNegocioException>(() => venda.CancelarItem(item.Sequencia, Operador, Agora, Limite, quantidade: 1m));
    }

    [Fact]
    public void O_percentual_dentro_do_limite_ou_liberado_acompanha_a_venda_sem_ajuste()
    {
        // 10% e os 15% liberados de 3,49 arredondam para baixo do % (0,35 e 0,52): a venda que cresce mantém o %.
        var venda = Nova();
        venda.AdicionarItem(Lido(Lata), 1m, "1", Agora);
        Assert.True(venda.AplicarDescontoTotal(Desconto.EmPercentual(10m), Limite).Aplicado);
        venda.AdicionarItem(Lido(Lata), 100m, "1", Agora);
        Assert.Equal(35.25m, venda.DescontoTotal);

        var liberada = Nova();
        liberada.AdicionarItem(Lido(Lata), 1m, "1", Agora);
        var supervisor = new Liberacao(Guid.CreateVersion7(), 20m, "Cliente antigo", Agora);
        Assert.True(liberada.AplicarDescontoTotal(Desconto.EmPercentual(15m), Limite, supervisor).Aplicado);
        liberada.AdicionarItem(Lido(Lata), 100m, "1", Agora);

        Assert.Equal(15m, liberada.DescontoTotalPct);
        Assert.Equal(52.87m, liberada.DescontoTotal);
        Assert.Empty(venda.ConsumirAvisos());
        Assert.Empty(liberada.ConsumirAvisos());
    }

    [Fact]
    public void A_folga_do_arredondamento_nao_vira_teto_da_venda_grande()
    {
        // 16% de R$ 0,15 vira R$ 0,02 e cabe na folga do meio centavo; na venda grande, vale o limite.
        var bala = Produto("BALA", 0.15m);
        var venda = Nova();
        venda.AdicionarItem(Lido(bala), 1m, "1", Agora);
        Assert.True(venda.AplicarDescontoTotal(Desconto.EmPercentual(16m), Limite).Aplicado);

        venda.AdicionarItem(Lido(Vodka), 10m, "2", Agora);

        Assert.Equal(40.01m, venda.DescontoTotal);
        Assert.Null(venda.DescontoTotalPct);
    }

    [Fact]
    public void O_preco_digitado_tira_a_promocao_da_linha()
    {
        var venda = Nova(LevePague(Lata.Id));
        var item = venda.AdicionarItem(Lido(Lata), 3m, "1", Agora);

        Assert.True(venda.AlterarPrecoItem(item.Sequencia, 3.40m, Limite).Aplicado);

        Assert.Equal(0m, item.DescontoPromocao);
        Assert.Equal(10.20m, venda.Total);
    }

    [Fact]
    public void O_parcelado_refaz_a_promocao_sobre_o_preco_novo_e_volta()
    {
        var venda = Nova(LevePague(Lata.Id));
        var item = venda.AdicionarItem(Lido(Lata), 3m, "1", Agora);
        venda.IniciarPagamento();

        Assert.Equal(7.38m, venda.PreverPrecoParcelado().TotalDepois);
        Assert.Equal(3.49m, item.DescontoPromocao);
        venda.AplicarPrecoParcelado();
        Assert.Equal(3.69m, item.DescontoPromocao);

        venda.VoltarDoPrecoParcelado();
        Assert.Equal(3.49m, item.DescontoPromocao);
        Assert.Equal(6.98m, venda.Total);
    }

    // ---------------------------------------------------------------- forma de pagamento (F3-Q9, D80)

    [Fact]
    public void A_oferta_do_PIX_nao_muda_nada_e_entra_com_o_pagamento()
    {
        var promocao = NoPix();
        var venda = Nova(promocao);
        var item = venda.AdicionarItem(Lido(Vodka), 2m, "1", Agora);
        Assert.Null(venda.PreverPromocaoDaForma(Pix, Agora));
        venda.IniciarPagamento();

        var oferta = venda.PreverPromocaoDaForma(Pix, Agora)!;

        Assert.Equal((5m, 80m, 76m, 76m, 4m), (oferta.Percentual, oferta.TotalAntes, oferta.TotalDepois, oferta.Falta, oferta.Desconto));
        Assert.Equal(80m, venda.Total);
        Assert.Equal(0m, item.DescontoPromocao);
        Assert.Null(venda.PreverPromocaoDaForma(Dinheiro, Agora));

        venda.LancarPagamento(Pix, oferta.Falta, Agora, pix: PixConfirmado, oferta: oferta);

        Assert.Equal(76m, venda.Total);
        Assert.Equal(0m, venda.Falta);
        Assert.Equal(promocao.Id, item.PromocaoId);
        Assert.Empty(venda.Liberacoes);

        // Sai ao remover o pagamento.
        venda.RemoverPagamento(1);
        Assert.Equal(80m, venda.Total);
        Assert.Null(item.PromocaoId);

        venda.LancarPagamento(Pix, oferta.Falta, Agora, pix: PixConfirmado, oferta: oferta);
        venda.Finalizar(Agora.AddMinutes(1), Guid.CreateVersion7());
        Assert.Equal(76m, venda.Total);
        ConferirSomas(venda);
    }

    [Fact]
    public void Sem_aceitar_a_oferta_o_PIX_paga_o_total_cheio()
    {
        var venda = Nova(NoPix());
        venda.AdicionarItem(Lido(Vodka), 1m, "1", Agora);
        venda.IniciarPagamento();

        venda.LancarPagamento(Pix, 40m, Agora, pix: PixConfirmado);

        Assert.Equal(40m, venda.Total);
        Assert.Equal(0m, venda.DescontoPromocoes);
    }

    [Fact]
    public void Pagamento_misto_nao_recebe_o_desconto_do_PIX()
    {
        var venda = Nova(NoPix());
        venda.AdicionarItem(Lido(Vodka), 1m, "1", Agora);
        venda.IniciarPagamento();
        var oferta = venda.PreverPromocaoDaForma(Pix, Agora)!;
        venda.LancarPagamento(Dinheiro, 10m, Agora);

        Assert.Null(venda.PreverPromocaoDaForma(Pix, Agora));
        Assert.Throws<RegraNegocioException>(() => venda.LancarPagamento(Pix, oferta.Falta, Agora, pix: PixConfirmado, oferta: oferta));
        Assert.Equal((40m, 30m), (venda.Total, venda.Falta));

        venda.LancarPagamento(Pix, 30m, Agora, pix: PixConfirmado);
        Assert.Equal(0m, venda.DescontoPromocoes);
    }

    [Fact]
    public void Dois_PIX_que_somam_a_venda_inteira_recebem_o_desconto()
    {
        var venda = Nova(NoPix());
        venda.AdicionarItem(Lido(Vodka), 1m, "1", Agora);
        venda.IniciarPagamento();
        venda.LancarPagamento(Pix, 20m, Agora, pix: PixConfirmado);
        Assert.Equal(40m, venda.Total);

        var oferta = venda.PreverPromocaoDaForma(Pix, Agora)!;
        Assert.Equal((38m, 18m), (oferta.TotalDepois, oferta.Falta));
        // A oferta só vale quitando a venda; a recusa não deixa o desconto para trás.
        Assert.Throws<RegraNegocioException>(() => venda.LancarPagamento(Pix, 10m, Agora, pix: PixConfirmado, oferta: oferta));
        Assert.Equal((40m, 1), (venda.Total, venda.Pagamentos.Count));

        venda.LancarPagamento(Pix, oferta.Falta, Agora, pix: PixConfirmado, oferta: oferta);
        Assert.Equal((38m, 0m), (venda.Total, venda.Falta));

        venda.RemoverPagamento(1);
        Assert.Equal((40m, 22m), (venda.Total, venda.Falta));
    }

    [Fact]
    public void Ja_pago_acima_do_total_com_desconto_nao_ha_oferta()
    {
        var venda = Nova(NoPix());
        venda.AdicionarItem(Lido(Vodka), 1m, "1", Agora);
        venda.IniciarPagamento();
        venda.LancarPagamento(Pix, 38m, Agora, pix: PixConfirmado);

        Assert.Null(venda.PreverPromocaoDaForma(Pix, Agora));
    }

    [Fact]
    public void O_item_com_promocao_melhor_fica_com_ela_e_os_outros_recebem_a_do_PIX()
    {
        var venda = Nova(LevePague(Lata.Id), NoPix());
        var lata = venda.AdicionarItem(Lido(Lata), 3m, "1", Agora);
        var vodka = venda.AdicionarItem(Lido(Vodka), 1m, "2", Agora);
        venda.IniciarPagamento();

        var oferta = venda.PreverPromocaoDaForma(Pix, Agora)!;
        venda.LancarPagamento(Pix, oferta.Falta, Agora, pix: PixConfirmado, oferta: oferta);

        Assert.Equal((3.49m, 2m), (lata.DescontoPromocao, vodka.DescontoPromocao));
        Assert.Equal(44.98m, venda.Total);
        ConferirSomas(venda);
    }

    [Fact]
    public void A_oferta_no_dinheiro_da_troco_sobre_o_total_novo()
    {
        var venda = Nova(new Promocao(Guid.CreateVersion7(), "DINHEIRO", new RegraPromocao.FormaPagamento(Dinheiro.Id, 5m)));
        venda.AdicionarItem(Lido(Vodka), 1m, "1", Agora);
        venda.IniciarPagamento();

        var p = venda.LancarPagamento(Dinheiro, 50m, Agora, oferta: venda.PreverPromocaoDaForma(Dinheiro, Agora));

        Assert.Equal((38m, 12m), (p.Valor, p.Troco));
    }

    [Fact]
    public void Parcelado_nao_recebe_a_promocao_da_forma_e_a_vista_sai_dele()
    {
        var venda = Nova(new Promocao(Guid.CreateVersion7(), "CRÉDITO", new RegraPromocao.FormaPagamento(Credito.Id, 5m)));
        venda.AdicionarItem(Lido(Lata), 10m, "1", Agora);
        venda.IniciarPagamento();
        venda.AplicarPrecoParcelado();
        Assert.Equal(36.90m, venda.Total);

        // A oferta à vista parte do preço à vista: 34,90 − 5%.
        var oferta = venda.PreverPromocaoDaForma(Credito, Agora)!;
        Assert.Equal((34.90m, 33.15m), (oferta.TotalAntes, oferta.TotalDepois));
        Assert.Equal(36.90m, venda.Total);
        Assert.Throws<RegraNegocioException>(() => venda.LancarPagamento(
            Credito, oferta.Falta, Agora, RegrasFormaPagamento.ValidarPos(Credito, "01", null, null, 2), oferta: oferta));

        venda.LancarPagamento(Credito, oferta.Falta, Agora, RegrasFormaPagamento.ValidarPos(Credito, "01", null, null, 1), oferta: oferta);
        Assert.Equal((33.15m, TipoPrecoVenda.Varejo), (venda.Total, venda.TipoPreco));
    }

    [Fact]
    public void Incluir_depois_do_PIX_com_desconto_tira_o_desconto_ate_a_nova_oferta()
    {
        var venda = Nova(NoPix());
        venda.AdicionarItem(Lido(Vodka), 1m, "1", Agora);
        venda.IniciarPagamento();
        venda.LancarPagamento(Pix, 38m, Agora, pix: PixConfirmado, oferta: venda.PreverPromocaoDaForma(Pix, Agora));
        venda.VoltarParaItens();
        venda.AdicionarItem(Lido(Vodka), 1m, "1", Agora);
        Assert.Equal((80m, 42m), (venda.Total, venda.Falta));

        venda.IniciarPagamento();
        Assert.Equal(38m, venda.PreverPromocaoDaForma(Pix, Agora)!.Falta);
    }

    [Fact]
    public void A_oferta_do_vale_respeita_o_maximo_da_bebida_alcoolica()
    {
        // MD 3.10.1: conferido antes da maquininha; depois de o cartão ser aprovado, a recusa deixaria o cliente cobrado.
        var vale = new FormaPagamentoInfo(Guid.CreateVersion7(), "Vale Alimentação", "10", "vale_alimentacao", PermiteTroco: false,
            Integracao: IntegracaoForma.PosExterno, RestringeIdadeMinima: true);
        var noVale = new Promocao(Guid.CreateVersion7(), "VALE", new RegraPromocao.FormaPagamento(vale.Id, 5m));
        var salgadinho = Produto("SALGADINHO", 10m);
        var cerveja = Produto("CERVEJA", 10m) with { IdadeMinima = 18 };

        var misturada = Nova(noVale);
        misturada.AdicionarItem(Lido(salgadinho), 1m, "1", Agora);
        misturada.AdicionarItem(Lido(cerveja), 1m, "2", Agora);
        misturada.IniciarPagamento();
        misturada.PreverPagamento(vale, 10m);
        Assert.Null(misturada.PreverPromocaoDaForma(vale, Agora));
        Assert.Equal((20m, 0m), (misturada.Total, misturada.DescontoPromocoes));

        var semBebida = Nova(noVale);
        semBebida.AdicionarItem(Lido(salgadinho), 2m, "1", Agora);
        semBebida.IniciarPagamento();
        var oferta = semBebida.PreverPromocaoDaForma(vale, Agora)!;
        Assert.Equal(19m, oferta.Falta);
        semBebida.LancarPagamento(vale, oferta.Falta, Agora, RegrasFormaPagamento.ValidarPos(vale, "01", null, null, 1), oferta: oferta);
        Assert.Equal(0m, semBebida.Falta);
    }

    // ---------------------------------------------------------------- venda relida do banco

    [Fact]
    public void O_cancelamento_parcial_nao_avanca_a_hora_da_ultima_inclusao()
    {
        var happy = LevePague(Lata.Id) with { Fim = Agora.AddMinutes(5) };
        var venda = Nova(happy);
        venda.AdicionarItem(Lido(Lata), 7m, "1", Agora);

        var sobra = venda.CancelarItem(1, Operador, Agora.AddMinutes(10), 0m, quantidade: 1m)!;

        Assert.Equal((Agora, Agora), (sobra.IncluidoEm, venda.UltimaInclusaoEm));
        var relida = Reler(venda);
        relida.RetomarPromocoes(new PromocoesDaVenda([happy], relida.UltimaInclusaoEm));
        relida.AlterarQuantidade(sobra.Sequencia, 5m, 0m);
        Assert.Equal(3.49m, relida.DescontoPromocoes);
    }

    /// <summary>
    /// O limite conhecido (README, decisão 127): o aumento da quantidade não muda o <c>incluido_em</c>. A volta mantém o
    /// desconto gravado; a mudança seguinte mede a hora da linha, e a próxima inclusão acerta.
    /// </summary>
    [Fact]
    public void Na_volta_o_aumento_da_quantidade_vale_pela_hora_da_linha()
    {
        var happy = LevePague(Lata.Id) with { Inicio = Agora.AddMinutes(5) };
        var venda = VendaPreco();
        venda.DefinirPromocoes(new PromocoesDaVenda([happy], Agora));
        venda.AdicionarItem(Lido(Lata), 3m, "1", Agora);
        var depois = Agora.AddMinutes(10);
        venda.DefinirPromocoes(new PromocoesDaVenda([happy], depois));
        venda.AlterarQuantidade(1, 4m, 0m);
        Assert.Equal(3.49m, venda.DescontoPromocoes);

        var relida = Reler(venda);
        relida.RetomarPromocoes(new PromocoesDaVenda([happy], relida.UltimaInclusaoEm));
        Assert.Equal(3.49m, relida.DescontoPromocoes);
        relida.AlterarQuantidade(1, 3m, 0m);
        Assert.Equal(0m, relida.DescontoPromocoes);
        relida.DefinirPromocoes(new PromocoesDaVenda([happy], depois));
        relida.AdicionarItem(Lido(Lata), 1m, "1", depois);
        Assert.Equal(3.49m, relida.DescontoPromocoes);
    }

    [Fact]
    public void A_venda_relida_mantem_o_gravado_e_segue_com_as_promocoes()
    {
        var promocoes = new[] { LevePague(Lata.Id), NoPix() };
        var venda = Nova(promocoes);
        venda.AdicionarItem(Lido(Lata), 3m, "1", Agora);
        venda.AdicionarItem(Lido(Vodka), 1m, "2", Agora);
        venda.IniciarPagamento();
        venda.LancarPagamento(Pix, 44.98m, Agora, pix: PixConfirmado, oferta: venda.PreverPromocaoDaForma(Pix, Agora));

        var relida = Reler(venda);
        Assert.Equal(44.98m, relida.Total);
        relida.RetomarPromocoes(new PromocoesDaVenda(promocoes, relida.UltimaInclusaoEm));
        Assert.Equal(44.98m, relida.Total);

        relida.RemoverPagamento(1);
        Assert.Equal(46.98m, relida.Total);
    }

    [Fact]
    public void A_promocao_da_forma_apagada_do_cadastro_ainda_sai_com_o_pagamento()
    {
        var venda = Nova(NoPix());
        venda.AdicionarItem(Lido(Vodka), 1m, "1", Agora);
        venda.IniciarPagamento();
        venda.LancarPagamento(Pix, 38m, Agora, pix: PixConfirmado, oferta: venda.PreverPromocaoDaForma(Pix, Agora));

        var relida = Reler(venda);
        relida.RetomarPromocoes(new PromocoesDaVenda([], relida.UltimaInclusaoEm));
        relida.RemoverPagamento(1);

        Assert.Equal(40m, relida.Total);
    }

    private static Venda Reler(Venda v, decimal? limite = null)
    {
        var estado = new EstadoVenda(v.Id, v.Numero, v.NumeroExibicao, v.LojaId, v.CaixaId, v.NumeroCaixa, v.TerminalId, null, v.Modo, v.Status,
            v.StatusFiscal, v.OperadorId, v.TipoPreco, v.DescontoTotal, v.DescontoTotalPct, 0m, v.IniciadaEm);
        var itens = v.Itens.Select(i => new ItemVenda(
            i.Id, i.Sequencia, i.ProdutoId, i.CodigoLido, null, i.Descricao, i.Unidade, i.Fracionavel, i.Quantidade, i.PrecoTabela, i.PrecoUnitario,
            i.OrigemPreco, i.ValorBruto, i.DescontoItem, i.IncluidoEm, cancelado: i.Cancelado, descontoPromocao: i.DescontoPromocao, promocaoId: i.PromocaoId));
        var relida = Venda.Restaurar(estado, itens, v.Pagamentos);
        relida.RegistrarProdutos(v.Snapshots.Select(s => s.Value), null, Agora, limiteOperadorPct: limite);
        return relida;
    }
}
