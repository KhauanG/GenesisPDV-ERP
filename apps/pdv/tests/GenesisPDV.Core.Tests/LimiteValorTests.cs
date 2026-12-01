using GenesisPDV.Core.Comum;
using GenesisPDV.Core.Vendas;
using static GenesisPDV.Core.Tests.Fixtures;

namespace GenesisPDV.Core.Tests;

/// <summary>
/// "Limite de Valor de Vendas PDV" (PDV 29.3, 29.4; D15 = F3-Q27 (A); Fase 3, F3-B24): o total da venda — depois dos
/// descontos, dos acréscimos e dos cascos — acima do limite pede a liberação; igual passa, nulo e zero são "sem limite". A
/// liberação cobre a venda até o total liberado (um aumento acima dele pede de novo) e, dada pelo supervisor, vira a linha
/// <c>limite_valor</c> da venda toda.
/// </summary>
public class LimiteValorTests
{
    private static Liberacao Supervisor(string motivo = "Cliente conhecido") => new(Fixtures.Supervisor, 0m, motivo, Agora);

    [Theory]
    [InlineData("100.00", "100.00", false)]
    [InlineData("100.01", "100.00", true)]
    [InlineData("99.99", "100.00", false)]
    [InlineData("100000.00", null, false)]
    [InlineData("100000.00", "0", false)]
    public void Acima_do_limite_so_um_centavo_depois_dele_e_sem_limite_com_nulo_ou_zero(string total, string? limite, bool acima)
    {
        var limiteValor = limite is null ? (decimal?)null : decimal.Parse(limite, System.Globalization.CultureInfo.InvariantCulture);
        Assert.Equal(acima, Venda.AcimaDoLimite(decimal.Parse(total, System.Globalization.CultureInfo.InvariantCulture), limiteValor));
    }

    [Fact]
    public void Borda_do_limite_pelo_total_da_venda_depois_do_desconto_e_do_acrescimo()
    {
        // Critério 29.4: "Venda acima do Limite de Valor de Vendas PDV exige liberação ao concluir".
        var venda = VendaComItens(60.00m, 40.00m);
        Assert.Equal(100.00m, venda.Total);
        Assert.False(venda.ExigeLiberacaoLimiteValor(100.00m));
        Assert.True(venda.ExigeLiberacaoLimiteValor(99.99m));
        Assert.False(venda.ExigeLiberacaoLimiteValor(null));
        Assert.False(venda.ExigeLiberacaoLimiteValor(0m));

        // O acréscimo de um centavo passa do limite; o desconto o traz de volta (o total é o que o cliente paga).
        Assert.Equal(0.01m, venda.AplicarAcrescimo(Desconto.LerAcrescimo("0,01")));
        Assert.Equal(100.01m, venda.Total);
        Assert.True(venda.ExigeLiberacaoLimiteValor(100.00m));
        Assert.True(venda.AplicarDescontoTotal(Desconto.EmReais(0.02m), 10m).Aplicado);
        Assert.Equal(99.99m, venda.Total);
        Assert.False(venda.ExigeLiberacaoLimiteValor(100.00m));
    }

    [Fact]
    public void Liberacao_do_supervisor_grava_a_linha_da_venda_toda_e_cobre_ate_o_total_liberado()
    {
        var venda = VendaComItens(80.00m, 30.00m);
        Assert.True(venda.ExigeLiberacaoLimiteValor(100.00m));

        venda.LiberarLimiteValor(venda.Total, Supervisor("  Pedido do bar  "));

        var linha = Assert.Single(venda.Liberacoes);
        Assert.Equal((AcaoLiberacao.LimiteValor, (Guid?)null, (decimal?)null, Fixtures.Supervisor, "Pedido do bar"),
            (linha.Acao, linha.ItemVendaId, linha.ValorPct, linha.AutorizadoPorId, linha.Motivo));
        Assert.Equal(110.00m, venda.LimiteValorLiberadoAte);
        Assert.False(venda.ExigeLiberacaoLimiteValor(100.00m));

        // Diminuir (ainda acima do limite, abaixo do liberado) e voltar até o liberado não pede de novo; passar dele, pede.
        Assert.True(venda.AplicarDescontoTotal(Desconto.EmReais(5.00m), 10m).Aplicado);
        Assert.Equal(105.00m, venda.Total);
        Assert.False(venda.ExigeLiberacaoLimiteValor(100.00m));
        venda.RemoverDescontoTotal();
        Assert.Equal(110.00m, venda.Total);
        Assert.False(venda.ExigeLiberacaoLimiteValor(100.00m));
        Assert.Equal(110.00m, venda.LimiteValorLiberadoAte);
        venda.AdicionarItem(Produto(0.01m), 1m, "9", Agora);
        Assert.True(venda.ExigeLiberacaoLimiteValor(100.00m));
        Assert.False(venda.ExigeLiberacaoLimiteValor(100.00m, total: 110.00m));
    }

    [Fact]
    public void Operador_com_a_permissao_nao_gera_a_linha_e_o_total_do_parcelado_pode_ser_liberado_antes()
    {
        var venda = VendaComItens(150.00m);

        venda.LiberarLimiteValor(160.00m, liberacao: null);

        Assert.Empty(venda.Liberacoes);
        Assert.Equal(160.00m, venda.LimiteValorLiberadoAte);
        Assert.False(venda.ExigeLiberacaoLimiteValor(100.00m, total: 160.00m));
        Assert.True(venda.ExigeLiberacaoLimiteValor(100.00m, total: 160.01m));
    }

    [Fact]
    public void Liberacao_recusada_sem_motivo_abaixo_do_total_e_fora_da_venda_em_andamento_nao_muda_nada()
    {
        var venda = VendaComItens(150.00m);
        Assert.Throws<RegraNegocioException>(() => venda.LiberarLimiteValor(venda.Total, Supervisor("   ")));
        Assert.Throws<RegraNegocioException>(() => venda.LiberarLimiteValor(149.99m, Supervisor()));
        Assert.Empty(venda.Liberacoes);
        Assert.Null(venda.LimiteValorLiberadoAte);

        var paga = VendaComItens(150.00m);
        paga.IniciarPagamento();
        paga.LancarPagamento(Dinheiro, 150.00m, Agora);
        paga.Finalizar(Agora, Guid.CreateVersion7());
        Assert.Throws<RegraNegocioException>(() => paga.LiberarLimiteValor(150.00m, Supervisor()));
        Assert.Empty(paga.Liberacoes);
    }

    [Fact]
    public void Venda_relida_do_banco_fica_liberada_so_ate_o_total_que_o_supervisor_liberou_nunca_ate_o_gravado()
    {
        var venda = VendaComItens(150.00m);
        venda.LiberarLimiteValor(venda.Total, Supervisor());
        // Depois da liberação (o Esc volta aos itens), o item incluído é gravado sem passar pelo limite.
        venda.AdicionarItem(Produto(350.00m), 1m, "9", Agora);
        Assert.Equal(500.00m, venda.Total);
        var estado = new EstadoVenda(venda.Id, venda.Numero, venda.NumeroExibicao, venda.LojaId, venda.CaixaId, venda.NumeroCaixa, venda.TerminalId,
            null, venda.Modo, venda.Status, venda.StatusFiscal, venda.OperadorId, venda.TipoPreco, 0m, null, 0m, venda.IniciadaEm);

        // Com a linha e o total liberado (a auditoria do supervisor): liberada até ele, e os R$ 500,00 pedem de novo.
        var relida = Venda.Restaurar(estado, venda.Itens, [], liberacoes: venda.Liberacoes, limiteValorLiberadoAte: 150.00m);
        Assert.Equal(150.00m, relida.LimiteValorLiberadoAte);
        Assert.True(relida.ExigeLiberacaoLimiteValor(100.00m));
        Assert.False(relida.ExigeLiberacaoLimiteValor(100.00m, total: 150.00m));

        // Com a linha e sem o total liberado (a venda reidratada da nuvem, sem a auditoria): nada liberado, nunca o gravado.
        var semTotal = Venda.Restaurar(estado, venda.Itens, [], liberacoes: venda.Liberacoes);
        Assert.Null(semTotal.LimiteValorLiberadoAte);
        Assert.True(semTotal.ExigeLiberacaoLimiteValor(100.00m));

        // Sem a linha (o operador com a permissão, ou nada liberado), a relida pede de novo, mesmo com um total informado.
        var semLinha = Venda.Restaurar(estado, venda.Itens, [], limiteValorLiberadoAte: 500.00m);
        Assert.Null(semLinha.LimiteValorLiberadoAte);
        Assert.True(semLinha.ExigeLiberacaoLimiteValor(100.00m));
    }
}
