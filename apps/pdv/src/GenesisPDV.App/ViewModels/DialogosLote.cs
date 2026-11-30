using System.Collections.ObjectModel;
using System.Globalization;
using CommunityToolkit.Mvvm.ComponentModel;
using CommunityToolkit.Mvvm.Input;
using GenesisPDV.App.Servicos;
using GenesisPDV.Core.Comum;
using GenesisPDV.Core.Numeros;
using GenesisPDV.Core.Produtos;
using GenesisPDV.Core.Vendas;

namespace GenesisPDV.App.ViewModels;

/// <summary>
/// A inclusão que espera o lote (PDV 10.8; F3-B20): o produto, a quantidade (um lote para a linha toda, também com o
/// multiplicador), o código lido, a origem e o que os diálogos anteriores já escolheram (os complementos e o preço). Desde
/// o F3-B21, também a etiqueta de balança lida (a quantidade é a dela) e o peso digitado já autorizado.
/// </summary>
public sealed record InclusaoPendente(
    ProdutoResolvido Produto,
    decimal Quantidade,
    string? Codigo,
    string? OrigemEntrada,
    IReadOnlyCollection<Guid>? Complementos = null,
    PrecoDigitado? Preco = null,
    EtiquetaLida? Etiqueta = null,
    AutorizacaoPeso? Peso = null);

/// <summary>Uma linha da lista dos lotes (PDV 10.8) ou do <c>Alt+V</c> (27.3): código, produto, validade, saldo e o destaque.</summary>
public sealed partial class LinhaLoteViewModel(LoteCaixa lote, ListaLotes lista) : ObservableObject
{
    public LoteCaixa Lote { get; } = lote;

    public string Codigo => Lote.Codigo;

    public string Produto => Lote.Descricao;

    public string Validade => Lote.Validade is { } v ? v.ToString("dd/MM/yyyy", CultureInfo.InvariantCulture) : "sem validade";

    public string Saldo => Lote.Saldo.ToString("0.###", NumeroBr.Cultura);

    public SituacaoValidade Situacao => lista.Situacao(Lote);

    /// <summary>Vencido (vermelho, 10.10 regra 9).</summary>
    public bool Vencido => Situacao == SituacaoValidade.Vencido;

    /// <summary>Vence de hoje até hoje + o prazo do aviso (âmbar).</summary>
    public bool AVencer => Situacao == SituacaoValidade.AVencer;

    /// <summary>Sem validade ou fora do prazo do aviso (sem destaque).</summary>
    public bool Normal => Situacao == SituacaoValidade.Normal;

    /// <summary>"vencido há 5 dias", "vence hoje", "vence amanhã", "5 dias" ou vazio sem validade.</summary>
    public string Dias => RegrasLote.DiasParaVencer(Lote.Validade, lista.Hoje) switch
    {
        null => string.Empty,
        < -1 and var d => $"vencido há {-d} dias",
        -1 => "vencido há 1 dia",
        0 => "vence hoje",
        1 => "vence amanhã",
        var d => $"{d} dias",
    };

    [ObservableProperty]
    public partial bool Selecionada { get; set; }

    public string Marcador => Selecionada ? "▶" : " ";

    partial void OnSelecionadaChanged(bool value) => OnPropertyChanged(nameof(Marcador));
}

/// <summary>
/// A lista dos lotes do produto com "Solicita Lote PDV" (PDV 10.8; 10.10, regras 8 a 11; F3-B20): ↑/↓ escolhem, Enter
/// inclui com o lote escolhido; o texto digitado (até 30) escolhe o lote igual da lista (sem diferença de maiúsculas, o
/// exato primeiro) ou entra como lote não cadastrado; Esc não inclui nada. O vencido segue para a liberação na tela.
/// </summary>
public sealed partial class DialogoLoteViewModel : DialogoViewModel
{
    private readonly InclusaoPendente _pendente;
    private readonly ListaLotes _lista;

    public DialogoLoteViewModel(VendaViewModel venda, InclusaoPendente pendente, ListaLotes lista)
        : base(venda)
    {
        _pendente = pendente;
        _lista = lista;
        Linhas = new ObservableCollection<LinhaLoteViewModel>(lista.Lotes.Select(l => new LinhaLoteViewModel(l, lista)));
        Selecionar(Linhas.Count > 0 ? 0 : -1);
    }

    public override string Titulo => $"Lote ─ {_pendente.Produto.Produto.Descricao}";

    /// <summary>"3 unidades: um lote para a linha toda" com o multiplicador; vazio com 1.</summary>
    public string QuantidadeTexto => _pendente.Quantidade == 1m
        ? string.Empty
        : $"{_pendente.Quantidade.ToString("0.###", NumeroBr.Cultura)} {_pendente.Produto.Produto.Unidade}: um lote para a linha toda";

    public string Dica => Linhas.Count == 0
        ? "Nenhum lote desta loja com saldo: digite o lote da embalagem (até 30 caracteres)."
        : "↑↓ escolhe o lote; ou digite o lote da embalagem (até 30 caracteres) e Enter.";

    public ObservableCollection<LinhaLoteViewModel> Linhas { get; }

    [ObservableProperty]
    public partial LinhaLoteViewModel? Selecionado { get; set; }

    /// <summary>O lote digitado: vazio, vale a linha selecionada.</summary>
    [ObservableProperty]
    public partial string Texto { get; set; } = string.Empty;

    partial void OnSelecionadoChanged(LinhaLoteViewModel? value)
    {
        foreach (var l in Linhas)
        {
            l.Selecionada = l == value;
        }
    }

    [RelayCommand]
    private void Mover(string direcao)
    {
        if (Linhas.Count == 0)
        {
            return;
        }

        var i = Selecionado is null ? -1 : Linhas.IndexOf(Selecionado);
        Selecionar(direcao == "acima" ? Math.Max(0, i - 1) : Math.Min(Linhas.Count - 1, i + 1));
    }

    private void Selecionar(int indice) => Selecionado = indice >= 0 && indice < Linhas.Count ? Linhas[indice] : null;

    protected override async Task AoConfirmarAsync()
    {
        LoteItem lote;
        LoteCaixa? daLista;
        if (!string.IsNullOrWhiteSpace(Texto))
        {
            if (RegrasLote.MotivoTexto(Texto) is { } motivo)
            {
                throw new RegraNegocioException(motivo);
            }

            daLista = RegrasLote.EscolherPeloTexto(Texto, _lista.Lotes, _lista.EstoqueId);
            lote = daLista is null ? LoteItem.NaoListado(Texto) : LoteItem.Da(daLista);
        }
        else
        {
            daLista = Selecionado?.Lote ?? throw new RegraNegocioException(RegrasLote.MotivoTexto(null)!);
            lote = LoteItem.Da(daLista);
        }

        await Venda.IncluirComLoteAsync(_pendente, lote, daLista);
    }
}

/// <summary>
/// O motivo do lote vencido pelo operador que tem <c>pdv.venda.vender_vencido</c> (PDV 10.8; 10.10, regra 10; F3-B20): sem
/// PIN; a auditoria <c>lote_vencido_liberado</c> sai sem autorizador. Enter inclui, Esc não inclui nada.
/// </summary>
public sealed partial class DialogoMotivoVencidoViewModel(VendaViewModel venda, string titulo, Func<string, Task> aoConfirmar)
    : DialogoViewModel(venda)
{
    public override string Titulo => titulo;

    public string Regra => $"Motivo (até {Core.Vendas.Venda.MotivoLiberacaoMaximo} caracteres)";

    [ObservableProperty]
    public partial string Motivo { get; set; } = string.Empty;

    protected override Task AoConfirmarAsync()
    {
        var motivo = Motivo.Trim();
        if (motivo.Length is 0 or > Core.Vendas.Venda.MotivoLiberacaoMaximo)
        {
            throw new RegraNegocioException($"Informe o motivo da venda do lote vencido (até {Core.Vendas.Venda.MotivoLiberacaoMaximo} caracteres).");
        }

        return aoConfirmar(motivo);
    }
}

/// <summary>Os filtros do <c>Alt+V</c> (PDV 27.3).</summary>
public enum FiltroVencidos
{
    Vencidos,
    AVencer,
    Todos,
}

/// <summary>
/// <c>Alt+V</c> Produtos vencidos (PDV 27.3; 10.10, regras 8 e 9; F3-B20): os lotes da loja (a mesma regra da lista do
/// item) com o produto, a validade, o saldo e os dias para vencer; os filtros "Vencidos" (V), "Vencem em até N dias" (P) e
/// "Todos" (T). Só leitura; Enter e Esc voltam.
/// </summary>
public sealed partial class DialogoProdutosVencidosViewModel : DialogoViewModel
{
    private readonly ListaLotes _lista;

    public DialogoProdutosVencidosViewModel(VendaViewModel venda, ListaLotes lista)
        : base(venda)
    {
        _lista = lista;
        Aplicar(FiltroVencidos.Vencidos);
    }

    public override string Titulo => "Produtos vencidos";

    public ObservableCollection<LinhaLoteViewModel> Linhas { get; } = [];

    [ObservableProperty]
    public partial FiltroVencidos Filtro { get; set; }

    public string RotuloAVencer => $"Vencem em até {_lista.DiasAviso} dias";

    public string FiltroTexto => Filtro switch
    {
        FiltroVencidos.Vencidos => "Vencidos",
        FiltroVencidos.AVencer => RotuloAVencer,
        _ => "Todos os lotes",
    };

    public string Resumo => Linhas.Count switch
    {
        0 => "Nenhum lote neste filtro.",
        1 => "1 lote.",
        var n => $"{n} lotes.",
    };

    [RelayCommand]
    private void Filtrar(string filtro) =>
        Aplicar(filtro switch
        {
            "vencidos" => FiltroVencidos.Vencidos,
            "avencer" => FiltroVencidos.AVencer,
            _ => FiltroVencidos.Todos,
        });

    private void Aplicar(FiltroVencidos filtro)
    {
        Filtro = filtro;
        Linhas.Clear();
        foreach (var l in _lista.Lotes)
        {
            var situacao = _lista.Situacao(l);
            if (filtro == FiltroVencidos.Todos
                || (filtro == FiltroVencidos.Vencidos && situacao == SituacaoValidade.Vencido)
                || (filtro == FiltroVencidos.AVencer && situacao == SituacaoValidade.AVencer))
            {
                Linhas.Add(new LinhaLoteViewModel(l, _lista));
            }
        }

        OnPropertyChanged(nameof(FiltroTexto));
        OnPropertyChanged(nameof(Resumo));
    }

    protected override Task AoConfirmarAsync()
    {
        Venda.FecharDialogo();
        return Task.CompletedTask;
    }
}
