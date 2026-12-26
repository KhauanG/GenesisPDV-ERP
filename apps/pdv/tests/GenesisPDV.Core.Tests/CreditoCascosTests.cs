using GenesisPDV.Core.Vales;

namespace GenesisPDV.Core.Tests;

/// <summary>
/// O crédito dos cascos em vale (F3-B49; D86): a quantidade × o preço do casco em centavos e o teto/liberação da D38
/// (sem a permissão do desconto no total, sempre o supervisor; com ela, só acima do teto; teto 0 ou nulo = sem teto).
/// </summary>
public class CreditoCascosTests
{
    [Theory]
    [InlineData(6, "2.50", "15.00")]
    [InlineData(21, "2.50", "52.50")]
    [InlineData(3, "0.335", "1.01")]
    [InlineData(1, "0", "0")]
    public void Valor_e_quantidade_vezes_preco_em_centavos(int quantidade, string preco, string esperado) =>
        Assert.Equal(decimal.Parse(esperado, System.Globalization.CultureInfo.InvariantCulture),
            CreditoCascos.Valor(quantidade, decimal.Parse(preco, System.Globalization.CultureInfo.InvariantCulture)));

    [Theory]
    [InlineData("50.00", true, "50", false)]
    [InlineData("50.01", true, "50", true)]
    [InlineData("1000", true, "0", false)]
    [InlineData("1000", true, null, false)]
    [InlineData("1.00", false, "50", true)]
    public void Teto_e_permissao_decidem_o_supervisor(string valor, bool permissao, string? teto, bool pede) =>
        Assert.Equal(pede, CreditoCascos.PedeSupervisor(
            decimal.Parse(valor, System.Globalization.CultureInfo.InvariantCulture), permissao,
            teto is null ? null : decimal.Parse(teto, System.Globalization.CultureInfo.InvariantCulture)));

    [Theory]
    [InlineData("1", true)]
    [InlineData("9999", true)]
    [InlineData("0", false)]
    [InlineData("10000", false)]
    [InlineData("1.5", false)]
    [InlineData("-2", false)]
    public void Quantidade_inteira_de_1_a_9999(string quantidade, bool valida) =>
        Assert.Equal(valida, CreditoCascos.QuantidadeValida(decimal.Parse(quantidade, System.Globalization.CultureInfo.InvariantCulture)));
}
