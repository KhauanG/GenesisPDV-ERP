using GenesisPDV.Core.Comum;
using GenesisPDV.Core.Numeros;

namespace GenesisPDV.App.Servicos;

/// <summary>
/// A venda passa de <c>pdv.limite_valor_venda</c> (PDV 29.3; D15 = F3-Q27 (A); Fase 3, F3-B24) e o operador não tem
/// <c>pdv.venda.exceder_limite_valor</c>: no <c>F10</c> (ou ao confirmar o preço parcelado, que sobe o total) a tela pede o
/// supervisor (PIN e motivo); liberado, refaz o passo com a liberação, que vira a linha <c>limite_valor</c> da venda.
/// </summary>
public sealed class LimiteValorExigeLiberacaoException(decimal total, decimal limite)
    : RegraNegocioException(
        $"Venda de R$ {NumeroBr.Dinheiro(total)} acima do limite de valor da loja (R$ {NumeroBr.Dinheiro(limite)}): o supervisor libera.")
{
    /// <summary>O total que precisa da liberação (o da venda ou o do preço parcelado).</summary>
    public decimal Total { get; } = total;

    public decimal Limite { get; } = limite;

    /// <summary>O que o supervisor vê no pedido: "Venda acima do limite de valor — R$ 1.250,00 (limite R$ 1.000,00)".</summary>
    public string Acao => $"Venda acima do limite de valor — R$ {NumeroBr.Dinheiro(Total)} (limite R$ {NumeroBr.Dinheiro(Limite)})";
}
