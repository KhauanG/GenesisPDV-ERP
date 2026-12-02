using GenesisPDV.Core.Vendas;

namespace GenesisPDV.Core.Tests;

/// <summary>
/// O estado da venda alterado fora do caixa (a projeção <c>vendas_status_pdv</c>, SYNC 16.3; F3-B29): o selo da linha no
/// F12 e na aba Vendas ("Cancelada no ERP" ou "Devolução no ERP") e a recusa do cancelamento no caixa da venda cancelada
/// ou devolvida fora dele; a linha só do status fiscal (3F) não muda nada.
/// </summary>
public class StatusNuvemVendaTests
{
    private static readonly DateTimeOffset Quando = new(2026, 12, 2, 13, 0, 0, TimeSpan.Zero);

    [Theory]
    [InlineData("cancelada", "nenhuma", "erp", "CANCELADA NO ERP")]
    [InlineData("cancelada", "parcial", "erp", "CANCELADA NO ERP")]
    [InlineData("cancelada", "nenhuma", "pdv", "CANCELADA FORA DO CAIXA")]
    [InlineData("cancelada", "nenhuma", null, "CANCELADA FORA DO CAIXA")]
    [InlineData("finalizada", "total", null, "DEVOLUÇÃO NO ERP")]
    [InlineData("finalizada", "parcial", null, "DEVOLUÇÃO PARCIAL NO ERP")]
    [InlineData("finalizada", "nenhuma", null, null)]
    public void Selo_da_linha_pelo_status_e_a_devolucao(string status, string devolucao, string? origem, string? selo)
    {
        var nuvem = new StatusNuvemVenda(status, devolucao, origem is null ? null : Quando, origem);
        Assert.Equal(selo, nuvem.Selo);
    }

    [Fact]
    public void Cancelada_ou_devolvida_fora_do_caixa_nao_se_cancela_aqui()
    {
        Assert.Equal("A venda L01-C02-000013 já foi cancelada no ERP: não se cancela de novo no caixa.",
            new StatusNuvemVenda(StatusVenda.Cancelada, StatusNuvemVenda.SemDevolucao, Quando, StatusNuvemVenda.OrigemErp).MotivoRecusaCancelamento("L01-C02-000013"));
        Assert.Contains("fora deste caixa", new StatusNuvemVenda(StatusVenda.Cancelada, StatusNuvemVenda.SemDevolucao, Quando, "pdv").MotivoRecusaCancelamento("X"));
        foreach (var devolucao in new[] { StatusNuvemVenda.DevolucaoParcial, StatusNuvemVenda.DevolucaoTotal })
        {
            var nuvem = new StatusNuvemVenda(StatusVenda.Finalizada, devolucao, null, null);
            Assert.True(nuvem.Devolvida);
            Assert.False(nuvem.Cancelada);
            Assert.StartsWith("A venda X teve devolução registrada no ERP", nuvem.MotivoRecusaCancelamento("X"));
        }

        // Só o status fiscal (a 3F o mostra): o caixa cancela normalmente.
        var fiscal = new StatusNuvemVenda(StatusVenda.Finalizada, StatusNuvemVenda.SemDevolucao, null, null);
        Assert.Null(fiscal.MotivoRecusaCancelamento("X"));
        Assert.False(fiscal.Cancelada || fiscal.Devolvida);
    }
}
