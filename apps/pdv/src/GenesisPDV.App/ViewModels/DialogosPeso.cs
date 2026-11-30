using CommunityToolkit.Mvvm.ComponentModel;
using GenesisPDV.Core.Comum;
using GenesisPDV.Core.Numeros;
using GenesisPDV.Core.Produtos;
using GenesisPDV.Core.Vendas;

namespace GenesisPDV.App.ViewModels;

/// <summary>
/// "Peso (kg)" do produto pesável incluído sem a quantidade (PDV 10.7; 10.10, regras 5 e 6; Fase 3, F3-B21): sem a
/// balança serial (D72), o peso é digitado. O peso vem antes da permissão (com <c>pdv.venda.peso_manual</c> entra sem
/// PIN; sem ela, o supervisor vê o produto e o peso). Esc volta sem incluir.
/// </summary>
public sealed partial class DialogoPesoViewModel(VendaViewModel venda, ProdutoResolvido produto, string? codigo, string? origemEntrada)
    : DialogoViewModel(venda)
{
    public override string Titulo => $"Peso (kg) ─ {produto.Produto.Descricao}";

    public string Dica => $"Peso em kg, até 3 casas (por exemplo 0,750). R$ {NumeroBr.Preco(produto.Produto.PrecoBase)}/{produto.Produto.Unidade}.";

    [ObservableProperty]
    public partial string Peso { get; set; } = string.Empty;

    protected override Task AoConfirmarAsync()
    {
        if (!NumeroBr.TentarLer(Peso, out var peso))
        {
            throw new RegraNegocioException("Informe o peso em kg, maior que zero (por exemplo 0,750).");
        }

        return Venda.ConfirmarPesoAsync(produto, peso, codigo, origemEntrada);
    }
}
