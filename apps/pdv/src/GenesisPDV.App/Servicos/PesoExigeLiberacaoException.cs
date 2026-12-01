using GenesisPDV.Core.Comum;
using GenesisPDV.Core.Vendas;

namespace GenesisPDV.App.Servicos;

/// <summary>
/// Aumentar a linha do produto pesável (o <c>F3</c> e a janela do item; PDV 10.7; 10.10, regra 6; Fase 3, F3-B21) sem
/// <c>pdv.venda.peso_manual</c>: é peso digitado, e a tela pede o supervisor (PIN e motivo); liberado, refaz a alteração
/// com a liberação (<see cref="ServicoVenda.AlterarQuantidadeAsync"/>), que vira a linha <c>peso_manual</c> do item.
/// </summary>
public sealed class PesoExigeLiberacaoException(ItemVenda item, decimal quantidade)
    : RegraNegocioException(
        $"Peso digitado no item {item?.Sequencia}: sem a permissão de digitar o peso, o supervisor libera.")
{
    public int Sequencia { get; } = item?.Sequencia ?? throw new ArgumentNullException(nameof(item));

    /// <summary>A quantidade nova (o peso) que o operador digitou.</summary>
    public decimal Quantidade { get; } = quantidade;

    /// <summary>O que o supervisor vê no pedido: "Peso digitado — QUEIJO COALHO KG 1,000 kg".</summary>
    public string Acao { get; } = RegrasPeso.TextoLiberacao(item!.Descricao, quantidade, item.Unidade.ToLowerInvariant());
}
