using System.Collections.ObjectModel;
using System.Globalization;
using CommunityToolkit.Mvvm.ComponentModel;
using CommunityToolkit.Mvvm.Input;
using GenesisPDV.App.Servicos;
using GenesisPDV.Core.Comum;
using GenesisPDV.Core.Numeros;

namespace GenesisPDV.App.ViewModels;

/// <summary>
/// F9 Pedidos/Orçamentos › Importar (PDV 24.1; F3-B63; README do PDV › decisão 140): o número do orçamento (321, 00321 ou
/// ORC00321) ou um da lista dos abertos da loja (↑/↓ e Enter). Na pergunta do início da venda
/// (<c>vendas.solicita_id_orcamento</c>), o Enter vazio e o Esc seguem sem orçamento, e o código lido que abriu a venda é
/// processado logo depois. Com o orçamento já na venda, o Ctrl+Del o tira (as linhas dele saem canceladas, a reserva é solta;
/// como o F4, sem poder cancelar item sozinho, o supervisor libera). Desde o F3-B73 (PDV 24.2), com a venda aberta e sem
/// orçamento, o Ctrl+S salva a venda como orçamento (<see cref="DialogoSalvarOrcamentoViewModel"/>), e o Ctrl+P imprime o
/// orçamento escolhido na lista (qualquer um da loja, com <c>pdv.orcamento.criar</c> ou <c>pdv.orcamento.importar</c>; o
/// salvo neste caixa quando o número chegou: o "Nº pendente" e o "Nº recusado" não importam nem imprimem).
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

    /// <summary>O Ctrl+S "Salvar como orçamento" (F3-B73): a venda aberta com item e sem orçamento, fora da pergunta do início.</summary>
    public bool PodeSalvar => depois is null && orcamentoNaVenda is null && Venda.ServicoVenda.Atual is { Aberta: true } v && v.ItensAtivos.Any();

    public bool PodeImprimir => depois is null && TemAbertos;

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

        if (Selecionado is { Pendente: true } && Codigo == Selecionado.CodigoExibicao)
        {
            throw new RegraNegocioException(Selecionado.Recusado ? ServicoVenda.MensagemOrcamentoRecusado : ServicoVenda.MensagemNumeroAindaPendente);
        }

        await Venda.ImportarOrcamentoAsync(Codigo, depois);
    }

    /// <summary>Ctrl+S: confere tudo e abre o diálogo do "Salvar como orçamento" (o nome, a validade, a observação).</summary>
    [RelayCommand]
    private Task Salvar() => Executar(async () =>
    {
        if (!PodeSalvar)
        {
            return;
        }

        var preparo = await Venda.ServicoVenda.PrepararOrcamentoAsync();
        Venda.AbrirDialogo(new DialogoSalvarOrcamentoViewModel(Venda, preparo));
    });

    /// <summary>
    /// Ctrl+P: imprime o orçamento escolhido na lista (o pendente recusa com a mensagem; o importado não muda). A mensagem
    /// traz o número que o serviço imprimiu, não o da lista (o pendente cujo número chegou depois de o F9 abrir).
    /// </summary>
    [RelayCommand]
    private Task Imprimir() => Executar(async () =>
    {
        if (!PodeImprimir)
        {
            return;
        }

        if (Selecionado is not { } escolhido)
        {
            throw new RegraNegocioException("Escolha na lista o orçamento a imprimir (↑/↓).");
        }

        var impresso = await Venda.ServicoVenda.ImprimirOrcamentoAsync(escolhido.Id);
        Venda.FecharDialogo(mensagem: impresso.Mensagem);
    });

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

/// <summary>
/// F9 › Ctrl+S "Salvar como orçamento" (PDV 24.2; F3-B73; README do PDV › decisão 144): o nome do cliente (obrigatório,
/// preenchido com o da venda), o telefone, o e-mail, a validade em dias e a observação; Enter salva (a venda é encerrada sem
/// venda e o orçamento sai impresso com o número, ou fica com o número pendente), Esc volta à venda sem mudar nada. Os
/// avisos do que se perde (a marca "GELADO", o lote, os cascos) aparecem antes de salvar. Enquanto salva (o commit e a
/// espera do número, até 8 s), o Esc não fecha o diálogo: a venda já foi encerrada e a tela só volta com a mensagem.
/// </summary>
public sealed partial class DialogoSalvarOrcamentoViewModel(VendaViewModel venda, PreparoOrcamento preparo) : DialogoViewModel(venda)
{
    public override string Titulo => $"Salvar como orçamento — {preparo.Itens} item(ns), R$ {NumeroBr.Dinheiro(preparo.Total)}";

    public const string DicaSalvando = "Salvando o orçamento e esperando o número da nuvem (até alguns segundos)...";

    public string Dica => Salvando
        ? DicaSalvando
        : "A venda é encerrada sem venda (nada é cobrado nem baixa estoque) e o orçamento vai para a nuvem com o número.";

    /// <summary>O Enter foi aceito e o salvar ainda roda (o commit e a espera do número): o Esc fica sem efeito.</summary>
    [ObservableProperty]
    [NotifyPropertyChangedFor(nameof(Dica))]
    public partial bool Salvando { get; set; }

    public string? Avisos => preparo.Avisos.Count == 0 ? null : string.Join(" ", preparo.Avisos);

    [ObservableProperty]
    public partial string Nome { get; set; } = preparo.Nome;

    [ObservableProperty]
    public partial string Telefone { get; set; } = string.Empty;

    [ObservableProperty]
    public partial string Email { get; set; } = string.Empty;

    [ObservableProperty]
    public partial string Validade { get; set; } = preparo.DiasValidade.ToString(CultureInfo.InvariantCulture);

    [ObservableProperty]
    public partial string Observacao { get; set; } = preparo.Observacao ?? string.Empty;

    protected override async Task AoConfirmarAsync()
    {
        if (!int.TryParse(Validade.Trim(), NumberStyles.None, CultureInfo.InvariantCulture, out var dias) || dias > ServicoVenda.DiasValidadeOrcamentoMaximo)
        {
            throw new RegraNegocioException($"Validade em dias, de 0 a {ServicoVenda.DiasValidadeOrcamentoMaximo} (ex.: 15).");
        }

        Salvando = true;
        try
        {
            await Venda.SalvarComoOrcamentoAsync(new DadosNovoOrcamento(Nome, Telefone, Email, dias, Observacao), this);
        }
        finally
        {
            Salvando = false;
        }
    }

    protected override Task AoCancelarAsync() => Salvando ? Task.CompletedTask : base.AoCancelarAsync();
}
