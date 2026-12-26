using GenesisPDV.Core.Numeros;

namespace GenesisPDV.Core.Vales;

/// <summary>
/// O crédito dos cascos devolvidos em vale (F11 › V destino <c>vale</c>; PDV 10.12; Fase 3, F3-B49; D86 = F3-Q15 (A)):
/// o valor é a quantidade × o preço atual do casco (o de varejo, ou o da promoção vigente), em centavos, e passa pelo mesmo
/// teto e pela mesma liberação do desconto dos cascos na venda (D38: <c>pdv.desconto_cascos_max_sem_supervisor</c>, padrão
/// R$ 50,00 por operação, 0 = sem teto; a permissão <c>pdv.venda.desconto_total</c>). Sem banco e sem rede.
/// </summary>
public static class CreditoCascos
{
    /// <summary>A quantidade de cascos de uma devolução (a mesma da devolução avulsa: 1 a 9.999, inteira).</summary>
    public const int QuantidadeMaxima = 9_999;

    /// <summary>Quantidade × preço do casco, arredondado a 2 casas (a mesma conta do desconto dos cascos na venda).</summary>
    public static decimal Valor(int quantidade, decimal precoCasco) => Arredondamento.Arred2(Math.Max(0, quantidade) * Math.Max(0m, precoCasco));

    /// <summary>
    /// O supervisor libera o crédito: o operador sem a permissão do desconto no total, ou o valor acima do
    /// <paramref name="teto"/> (&gt; 0; nulo ou 0 = sem teto).
    /// </summary>
    public static bool PedeSupervisor(decimal valor, bool operadorTemPermissao, decimal? teto) =>
        !operadorTemPermissao || (teto is > 0m && valor > teto.Value);

    /// <summary>A quantidade cabe numa devolução (inteira, de 1 a <see cref="QuantidadeMaxima"/>).</summary>
    public static bool QuantidadeValida(decimal quantidade) =>
        quantidade is >= 1m and <= QuantidadeMaxima && decimal.Truncate(quantidade) == quantidade;
}
