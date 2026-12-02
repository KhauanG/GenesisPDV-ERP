using System.Collections.ObjectModel;
using CommunityToolkit.Mvvm.ComponentModel;
using CommunityToolkit.Mvvm.Input;
using GenesisPDV.Core.Comum;
using GenesisPDV.Core.Numeros;
using GenesisPDV.Core.Vendas;

namespace GenesisPDV.App.ViewModels;

/// <summary>Uma linha da lista das suspensas (PDV 22.3): número, quando, total, itens e os destaques.</summary>
public sealed class LinhaSuspensaViewModel(VendaSuspensaResumo venda, TimeZoneInfo fuso, DateTimeOffset agora, bool deOutraSessao)
{
    public VendaSuspensaResumo Venda { get; } = venda;

    public string Numero => Venda.NumeroExibicao;

    public string Quando => TimeZoneInfo.ConvertTime(Venda.SuspensaEm, fuso).ToString("dd/MM HH:mm", NumeroBr.Cultura);

    public string Total => NumeroBr.Dinheiro(Venda.Total);

    public string Itens => $"{Venda.Itens} {(Venda.Itens == 1 ? "item" : "itens")}";

    /// <summary>22.3: suspensa há mais de 24 h aparece destacada.</summary>
    public bool Antiga { get; } = venda.AntigaEm(agora);

    public bool DeOutraSessao { get; } = deOutraSessao;

    /// <summary>Os destaques da linha: há mais de 24 h, de outra sessão de caixa, com pagamento lançado.</summary>
    public string Situacao => string.Join(" · ", new[]
    {
        Antiga ? "HÁ MAIS DE 24 H" : null,
        DeOutraSessao ? "OUTRA SESSÃO" : null,
        Venda.TemPagamento ? "COM PAGAMENTO" : null,
    }.Where(t => t is not null));
}

/// <summary>
/// <c>Ctrl+Shift+Espaço</c> (PDV 22.3; F3-B23): as vendas suspensas deste caixa, da mais antiga à mais nova, com a de mais
/// de 24 h destacada. ↑/↓ escolhem, Enter recupera (a de outra sessão de caixa pede a confirmação: passa para a sessão
/// atual; a com pagamento lançado não passa), Del recupera e abre o cancelamento da venda inteira (o mesmo do Shift+F4;
/// a de outra sessão com pagamento lançado se cancela direto, sem voltar à tela) e Esc fecha. Também abre sozinha
/// quando o fechamento é bloqueado por elas (F3-Q28 = (A)), com o motivo no <see cref="Aviso"/>.
/// </summary>
public sealed partial class DialogoVendasSuspensasViewModel(VendaViewModel venda) : DialogoViewModel(venda)
{
    private readonly TimeZoneInfo _fuso = venda.ServicoCaixa.DiaOperacionalAtual().Fuso;

    public override string Titulo => "Vendas suspensas";

    public ObservableCollection<LinhaSuspensaViewModel> Linhas { get; } = [];

    [ObservableProperty]
    public partial LinhaSuspensaViewModel? Selecionada { get; set; }

    [ObservableProperty]
    public partial string? Aviso { get; set; }

    public async Task AtualizarAsync()
    {
        var agora = Venda.ServicoVenda.Agora;
        var suspensas = await Venda.ServicoVenda.SuspensasAsync();
        Linhas.Clear();
        foreach (var s in suspensas)
        {
            Linhas.Add(new LinhaSuspensaViewModel(s, _fuso, agora, Venda.ServicoVenda.DeOutraSessao(s)));
        }

        Selecionada = Linhas.FirstOrDefault();
    }

    [RelayCommand]
    private void Mover(string direcao)
    {
        if (Linhas.Count == 0)
        {
            return;
        }

        var i = Selecionada is null ? -1 : Linhas.IndexOf(Selecionada);
        Selecionada = Linhas[direcao == "acima" ? Math.Max(0, i - 1) : Math.Min(Linhas.Count - 1, i + 1)];
    }

    /// <summary>Enter: recupera a escolhida (a de outra sessão, depois da confirmação).</summary>
    protected override Task AoConfirmarAsync() => Venda.RecuperarSuspensaAsync(Escolhida().Venda);

    /// <summary>
    /// Del: recupera a escolhida e abre o cancelamento dela (motivo e, sem a permissão, o supervisor); a de outra sessão
    /// com pagamento lançado, só o cancelamento.
    /// </summary>
    [RelayCommand]
    private Task CancelarSelecionada() => Executar(() => Venda.CancelarSuspensaAsync(Escolhida().Venda));

    private LinhaSuspensaViewModel Escolhida() =>
        Selecionada ?? throw new RegraNegocioException(Linhas.Count == 0 ? "Nenhuma venda suspensa neste caixa." : "Selecione uma venda (setas ↑/↓).");
}
