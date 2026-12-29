using System.Collections.ObjectModel;
using CommunityToolkit.Mvvm.ComponentModel;
using CommunityToolkit.Mvvm.Input;
using GenesisPDV.App.Servicos;
using GenesisPDV.Core.Comum;

namespace GenesisPDV.App.ViewModels;

/// <summary>
/// F9 Pedidos/Orçamentos › Importar (PDV 24.1; F3-B63; README do PDV › decisão 140): o número do orçamento (321, 00321 ou
/// ORC00321) ou um da lista dos abertos da loja (↑/↓ e Enter). Na pergunta do início da venda
/// (<c>vendas.solicita_id_orcamento</c>), o Enter vazio e o Esc seguem sem orçamento, e o código lido que abriu a venda é
/// processado logo depois. Com o orçamento já na venda, o Ctrl+Del o tira (as linhas dele saem canceladas, a reserva é solta;
/// como o F4, sem poder cancelar item sozinho, o supervisor libera).
/// </summary>
public sealed partial class DialogoOrcamentoViewModel(
    VendaViewModel venda, IReadOnlyList<OrcamentoAberto> abertos, string? orcamentoNaVenda, Func<Task>? depois) : DialogoViewModel(venda)
{
    public override string Titulo => depois is null ? "Pedidos e orçamentos — importar orçamento" : "Nº do orçamento (início da venda)";

    public string Dica => depois is null
        ? "Digite o número do orçamento (321 ou ORC00321) ou escolha um da lista e tecle Enter."
        : "Digite o número do orçamento, ou tecle Enter (vazio) ou Esc para começar a venda sem orçamento.";

    public ObservableCollection<OrcamentoAberto> Abertos { get; } = [.. abertos];

    public bool TemAbertos => Abertos.Count > 0;

    /// <summary>O orçamento que a venda já tem (ORC00321), para o Ctrl+Del; nulo sem orçamento.</summary>
    public string? OrcamentoNaVenda => orcamentoNaVenda;

    public bool PodeTirar => orcamentoNaVenda is not null && depois is null;

    public string TextoEsc => depois is null ? "Voltar [Esc]" : "Sem orçamento [Esc]";

    [ObservableProperty]
    public partial string Codigo { get; set; } = string.Empty;

    [ObservableProperty]
    public partial OrcamentoAberto? Selecionado { get; set; }

    partial void OnSelecionadoChanged(OrcamentoAberto? value)
    {
        if (value is not null)
        {
            Codigo = value.CodigoExibicao;
        }
    }

    protected override async Task AoConfirmarAsync()
    {
        if (string.IsNullOrWhiteSpace(Codigo))
        {
            if (depois is null)
            {
                throw new RegraNegocioException("Digite o número do orçamento ou escolha um da lista.");
            }

            await SeguirSemOrcamentoAsync();
            return;
        }

        await Venda.ImportarOrcamentoAsync(Codigo, depois);
    }

    protected override Task AoCancelarAsync() => depois is null ? base.AoCancelarAsync() : SeguirSemOrcamentoAsync();

    [RelayCommand]
    private void Mover(string direcao)
    {
        if (Abertos.Count == 0)
        {
            return;
        }

        var i = Selecionado is null ? -1 : Abertos.IndexOf(Selecionado);
        Selecionado = Abertos[direcao == "acima" ? Math.Max(0, i - 1) : Math.Min(Abertos.Count - 1, i + 1)];
    }

    [RelayCommand]
    private Task Tirar() => Executar(async () =>
    {
        if (!PodeTirar)
        {
            return;
        }

        await Venda.RemoverOrcamentoAsync();
    });

    private Task SeguirSemOrcamentoAsync()
    {
        Venda.FecharDialogo();
        return depois is null ? Task.CompletedTask : Venda.ContinuarAposVendedorAsync(depois);
    }
}
