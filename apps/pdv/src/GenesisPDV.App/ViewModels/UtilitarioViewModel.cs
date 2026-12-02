using CommunityToolkit.Mvvm.ComponentModel;
using CommunityToolkit.Mvvm.Input;
using GenesisPDV.App.Servicos;
using GenesisPDV.Core.Caixa;

namespace GenesisPDV.App.ViewModels;

/// <summary>
/// Modo utilitário (PDV 7.2; Fase 3, F3-B26): o usuário com "Usa PDV como utilitário" e sem <c>pdv.venda.vender</c> entra
/// aqui depois do login, sem abrir caixa, sem receber e sem vender; tem a consulta de preço (<c>Ctrl+L</c>) e a tabela de
/// preços (<c>Ctrl+P</c>), pelas teclas do mapa, e o <c>Esc</c> sai (volta ao login). As demais funções do utilitário da 7.2
/// (produtos vencidos, gestão de vendas, reimpressão, comandas, pedidos) chegam com os blocos delas. Só com o recurso da onda
/// R3 (o <see cref="ShellViewModel.AposLoginAsync"/> decide); sem ele, o login segue como no 0.13.0.
/// </summary>
public sealed partial class UtilitarioViewModel : ViewModelBase
{
    private readonly ShellViewModel _shell;
    private readonly SessaoTerminal _sessao;

    public UtilitarioViewModel(ShellViewModel shell)
    {
        _shell = shell;
        _sessao = shell.Servico<SessaoTerminal>();
        Consultas = new ConsultasForaDaVenda(shell, c => Consulta = c);
    }

    /// <summary>O usuário entra no modo utilitário: "Usa PDV como utilitário" e sem <c>pdv.venda.vender</c> (PDV 7.2).</summary>
    public static bool Entra(Operador operador)
    {
        ArgumentNullException.ThrowIfNull(operador);
        return operador.PdvUtilitario && !operador.Tem(PermissoesPdv.Vender);
    }

    public ConsultasForaDaVenda Consultas { get; }

    public string Cabecalho => $"{_sessao.NomeLoja} · Caixa {_sessao.Identidade?.NumeroCaixa:00} · {_sessao.Operador?.Nome ?? "-"} (utilitário)";

    public string LegendaConsultas => Consultas.Legenda();

    [ObservableProperty]
    public partial ViewModelBase? Consulta { get; set; }

    [ObservableProperty]
    public partial string? Erro { get; set; }

    [RelayCommand]
    private async Task AbrirConsulta(string acao)
    {
        if (Consulta is not null)
        {
            return;
        }

        Erro = await Consultas.AbrirAsync(acao);
    }

    /// <summary>Esc: sai do modo utilitário (volta ao login).</summary>
    [RelayCommand]
    private void Sair()
    {
        if (Consulta is not null)
        {
            return;
        }

        _sessao.Operador = null;
        _shell.IrParaLogin();
    }
}
