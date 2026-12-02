using System.Collections.ObjectModel;
using CommunityToolkit.Mvvm.ComponentModel;
using CommunityToolkit.Mvvm.Input;
using GenesisPDV.Core.Comum;
using GenesisPDV.Core.Vendas;

namespace GenesisPDV.App.ViewModels;

/// <summary>De onde a escolha do vendedor foi aberta (PDV 15; F3-B28): o que o <c>Enter</c> e o <c>Esc</c> fazem depois.</summary>
public enum ModoEscolhaVendedor
{
    /// <summary>A tecla <c>F7</c>: escolhe, troca ou tira (<c>Ctrl+Del</c>); o <c>Esc</c> volta sem mudar nada.</summary>
    Tecla,

    /// <summary>"Força escolha": o primeiro item espera. O <c>Enter</c> inclui o item guardado; o <c>Esc</c> o descarta.</summary>
    PrimeiroItem,

    /// <summary>"Solicita na finalização": o <c>F10</c> espera. O <c>Esc</c> segue sem vendedor, salvo com a "Força escolha".</summary>
    Finalizacao,
}

/// <summary>
/// <c>F7</c> Vendedor (PDV 15; Fase 3, F3-B28): a lista dos vendedores da loja (ativos, "É Vendedor", a loja permitida), com
/// a busca por código ou nome; ↑/↓ escolhem, <c>Enter</c> usa, <c>Ctrl+Del</c> tira o vendedor da venda (não com a "Força
/// escolha") e <c>Esc</c> volta. Abre também sozinha antes do primeiro item ("Força escolha") e no <c>F10</c> ("Solicita
/// vendedor na finalização"); os rótulos trocam para "Atendente" com <c>pdv.atendente_ao_inves_vendedor</c>.
/// </summary>
public sealed partial class DialogoVendedorViewModel(
    VendaViewModel venda,
    ConfiguracaoVendedor configuracao,
    ModoEscolhaVendedor modo,
    Func<Task>? depois) : DialogoViewModel(venda)
{
    public ConfiguracaoVendedor Configuracao { get; } = configuracao;

    public ModoEscolhaVendedor Modo { get; } = modo;

    public override string Titulo => Modo switch
    {
        ModoEscolhaVendedor.PrimeiroItem => $"{Configuracao.Rotulo} da venda (antes do primeiro item)",
        ModoEscolhaVendedor.Finalizacao => $"{Configuracao.Rotulo} da venda (antes do pagamento)",
        _ => $"{Configuracao.Rotulo} da venda",
    };

    /// <summary>"Buscar vendedor (código ou nome)".</summary>
    public string RotuloBusca => $"Buscar {Configuracao.Rotulo.ToLowerInvariant()} (código ou nome)";

    /// <summary>O texto do <c>Esc</c> conforme o modo.</summary>
    public string TextoEsc => Modo switch
    {
        ModoEscolhaVendedor.PrimeiroItem => "Não incluir o item [Esc]",
        ModoEscolhaVendedor.Finalizacao when !Configuracao.Obrigatorio => $"Seguir sem {Configuracao.Rotulo.ToLowerInvariant()} [Esc]",
        _ => "Voltar [Esc]",
    };

    /// <summary>O <c>Ctrl+Del</c> (tirar) só no <c>F7</c> e sem a "Força escolha".</summary>
    public bool PodeTirar => Modo == ModoEscolhaVendedor.Tecla && !Configuracao.Obrigatorio;

    public ObservableCollection<VendedorLocal> Resultados { get; } = [];

    [ObservableProperty]
    public partial string Busca { get; set; } = string.Empty;

    [ObservableProperty]
    public partial VendedorLocal? Selecionado { get; set; }

    /// <summary>O vendedor atual (da venda, ou o escolhido para a próxima), para a linha de cima.</summary>
    [ObservableProperty]
    public partial string? Atual { get; set; }

    partial void OnBuscaChanged(string value) => _ = AtualizarAsync();

    public async Task AtualizarAsync()
    {
        var lista = await Venda.ServicoVenda.VendedoresAsync(Busca);
        Resultados.Clear();
        foreach (var v in lista)
        {
            Resultados.Add(v);
        }

        var atual = Venda.ServicoVenda.VendedorAtual;
        Atual = atual is { } id ? $"Atual: {Venda.ServicoVenda.NomeVendedor(id) ?? "—"}" : $"Sem {Configuracao.Rotulo.ToLowerInvariant()}";
        // O atual marcado; sem ele, o operador quando é vendedor (o padrão do PDV 15); senão o primeiro da lista.
        var operador = Venda.Sessao.Operador?.Id;
        Selecionado = Resultados.FirstOrDefault(v => v.Id == atual)
                      ?? (string.IsNullOrWhiteSpace(Busca) ? Resultados.FirstOrDefault(v => v.Id == operador) : null)
                      ?? Resultados.FirstOrDefault();
        if (Resultados.Count == 0)
        {
            Erro = string.IsNullOrWhiteSpace(Busca)
                ? $"Nenhum {Configuracao.Rotulo.ToLowerInvariant()} nesta loja (ERP › Usuários › \"É vendedor\" e a loja permitida)."
                : $"Nenhum {Configuracao.Rotulo.ToLowerInvariant()} com \"{Busca.Trim()}\".";
        }
        else
        {
            Erro = null;
        }
    }

    [RelayCommand]
    private void Mover(string direcao)
    {
        if (Resultados.Count == 0)
        {
            return;
        }

        var i = Selecionado is null ? -1 : Resultados.IndexOf(Selecionado);
        Selecionado = Resultados[direcao == "acima" ? Math.Max(0, i - 1) : Math.Min(Resultados.Count - 1, i + 1)];
    }

    /// <summary>Enter: o escolhido vai para a venda (ou para a próxima) e a continuação (o item guardado, o F10) segue.</summary>
    protected override async Task AoConfirmarAsync()
    {
        var escolhido = Selecionado ?? throw new RegraNegocioException(
            Resultados.Count == 0 ? $"Nenhum {Configuracao.Rotulo.ToLowerInvariant()} para escolher." : "Escolha na lista (setas ↑/↓).");
        await Venda.ServicoVenda.EscolherVendedorAsync(escolhido);
        await SeguirAsync($"{Configuracao.Rotulo}: {escolhido.Nome}" + (Venda.ServicoVenda.VendaAberta ? "." : " (para a próxima venda)."));
    }

    /// <summary>Ctrl+Del: tira o vendedor (F7, sem a "Força escolha").</summary>
    [RelayCommand]
    private Task Tirar() => Executar(async () =>
    {
        if (!PodeTirar)
        {
            throw new RegraNegocioException($"O {Configuracao.Rotulo.ToLowerInvariant()} não sai da venda nesta loja: escolha outro.");
        }

        await Venda.ServicoVenda.EscolherVendedorAsync(null);
        Venda.FecharDialogo(mensagem: $"Venda sem {Configuracao.Rotulo.ToLowerInvariant()}.");
    });

    /// <summary>
    /// Esc: no F7, volta sem mudar; antes do primeiro item, descarta o item guardado; no F10, segue sem vendedor (com a
    /// "Força escolha", volta aos itens).
    /// </summary>
    protected override async Task AoCancelarAsync()
    {
        switch (Modo)
        {
            case ModoEscolhaVendedor.PrimeiroItem:
                Venda.FecharDialogo(mensagem: $"Item não incluído: escolha o {Configuracao.Rotulo.ToLowerInvariant()} antes do primeiro item.");
                return;
            case ModoEscolhaVendedor.Finalizacao when !Configuracao.Obrigatorio:
                await SeguirAsync(null);
                return;
            case ModoEscolhaVendedor.Finalizacao:
                Venda.FecharDialogo(mensagem: $"Escolha o {Configuracao.Rotulo.ToLowerInvariant()} para concluir a venda.");
                return;
            default:
                Venda.FecharDialogo();
                return;
        }
    }

    private async Task SeguirAsync(string? mensagem)
    {
        Venda.FecharDialogo(mensagem: mensagem);
        if (depois is not null)
        {
            await Venda.ContinuarAposVendedorAsync(depois);
        }
    }
}
