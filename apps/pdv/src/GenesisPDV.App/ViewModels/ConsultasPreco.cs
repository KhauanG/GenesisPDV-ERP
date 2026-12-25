using CommunityToolkit.Mvvm.ComponentModel;
using CommunityToolkit.Mvvm.Input;
using GenesisPDV.App.Servicos;
using GenesisPDV.Core.Atalhos;
using GenesisPDV.Core.Comum;
using GenesisPDV.Core.Numeros;
using GenesisPDV.Core.Precos;
using GenesisPDV.Data.Repositorios;

namespace GenesisPDV.App.ViewModels;

/// <summary>Uma linha da consulta de preço: o rótulo e o valor ("Atacado", "4,20 (12+)").</summary>
public sealed record LinhaConsultaPreco(string Rotulo, string Valor);

/// <summary>
/// <c>Ctrl+L</c> Consulta de preço (PDV 27.1; Fase 3, F3-B26): bipa ou digita o código e Enter mostra a descrição, a foto
/// (com <c>pdv.exibe_foto_produto</c>), o varejo, o preço da loja, o promocional do cadastro com a vigência, o atacado com a
/// quantidade mínima, as faixas da loja, o mix, as embalagens, o estoque estimado (com <c>pdv.exibe_estoque_busca</c>) e a
/// localização. O campo esvazia a cada consulta: o próximo bipe consulta o próximo produto, e o Enter com o campo vazio (ou
/// o Esc) sai. Só na venda, o <c>Ins</c> inclui o produto consultado na venda atual (pelo mesmo caminho do código
/// digitado); fora dela (abertura do caixa, modo utilitário) o <c>Ins</c> não existe. Nunca altera a venda em andamento.
/// </summary>
public sealed partial class ConsultaPrecoViewModel(ServicoConsultaPrecos servico, Action fechar, Func<string, Task>? incluir = null)
    : ViewModelBase, IDisposable
{
    private int _consulta;

    public string Titulo => "Consulta de preço";

    /// <summary>Na venda (o <c>Ins</c> inclui o consultado na venda atual).</summary>
    public bool PodeIncluir => incluir is not null;

    public string Dica => PodeIncluir
        ? "Bipe ou digite o código e Enter. [Ins] Inclui na venda   [Enter vazio/Esc] Sai"
        : "Bipe ou digite o código e Enter.   [Enter vazio/Esc] Sai";

    [ObservableProperty]
    public partial string Codigo { get; set; } = string.Empty;

    [ObservableProperty]
    public partial string? Erro { get; set; }

    [ObservableProperty]
    [NotifyPropertyChangedFor(nameof(TemResultado), nameof(Descricao), nameof(PrecoPrincipal), nameof(Linhas), nameof(Aviso))]
    public partial ConsultaPreco? Resultado { get; set; }

    public bool TemResultado => Resultado is not null;

    public string Descricao => Resultado is { } r ? $"{r.Precos.CodigoExibido} · {r.Precos.Descricao}" : string.Empty;

    /// <summary>O varejo que vale na loja, em destaque ("R$ 3,50 / UN"), ou o da embalagem lida.</summary>
    public string PrecoPrincipal => Resultado switch
    {
        { EmbalagemLida: { } e } => $"R$ {NumeroBr.Dinheiro(e.Preco)} / {e.Sigla} {FaixaExibida.Qtd(e.Fator)}",
        { } r => $"R$ {NumeroBr.Preco(r.Precos.PrecoBase)} / {r.Precos.Unidade}",
        _ => string.Empty,
    };

    /// <summary>
    /// O produto que não vende (inativo ou não vendável na loja; o com variações que a venda recusa, D44) e o código repetido
    /// em outro produto.
    /// </summary>
    public string? Aviso => Resultado switch
    {
        { Vende: false } => "Produto inativo ou não vendável nesta loja: a venda recusa.",
        { Recusa: { } recusa } => $"{recusa}. A venda recusa este código.",
        { OutrosComOMesmoCodigo: > 0 and var n } => $"Este código está em mais {n} produto(s): a venda usa este, como aqui.",
        _ => null,
    };

    public IReadOnlyList<LinhaConsultaPreco> Linhas => Resultado is { } r ? Montar(r) : [];

    [ObservableProperty]
    public partial Avalonia.Media.Imaging.Bitmap? Foto { get; set; }

    /// <summary>O produto tem foto e ela não abriu (sem internet, corrompida): "Foto indisponível".</summary>
    [ObservableProperty]
    public partial bool FotoPlaceholder { get; set; }

    private IReadOnlyList<LinhaConsultaPreco> Montar(ConsultaPreco r)
    {
        var p = r.Precos;
        var linhas = new List<LinhaConsultaPreco>();
        void Se(string rotulo, string? valor)
        {
            if (!string.IsNullOrEmpty(valor))
            {
                linhas.Add(new LinhaConsultaPreco(rotulo, valor));
            }
        }

        if (r.EmbalagemLida is { } lida)
        {
            Se("Embalagem lida", $"{lida.Texto} (código {r.CodigoLido})");
        }

        if (r.EtiquetaLida is { } etiqueta)
        {
            Se("Etiqueta lida", $"{etiqueta.Texto} · PLU {etiqueta.Plu} (código {r.CodigoLido})");
        }

        Se("Varejo", NumeroBr.Preco(p.Varejo));
        Se("Preço da loja", p.PrecoLoja is { } loja ? NumeroBr.Preco(loja) : null);
        Se("Promocional", p.Promocional is { } promocional
            ? $"{NumeroBr.Preco(promocional)} · {RegrasConsultaPreco.TextoVigencia(p, servico.Agora, servico.Fuso)}"
            : null);
        // F3-B36: "2,99 · HAPPY HOUR"; só o nome quando a promoção depende da quantidade ("LEVE 3 PAGUE 2").
        Se("Promoção", p.Promocao is { } promocao
            ? (promocao.Preco is { } comPromocao ? $"{NumeroBr.Preco(comPromocao)} · " : string.Empty) + string.Join(", ", promocao.Nomes)
            : null);
        Se("Atacado", RegrasConsultaPreco.TextoAtacado(p));
        Se("Faixas da loja", RegrasConsultaPreco.TextoFaixas(p.Faixas));
        Se("Mix", RegrasConsultaPreco.TextoMix(p));
        Se("Embalagens", RegrasConsultaPreco.TextoEmbalagens(p));
        if (r.ExibeEstoque)
        {
            Se("Estoque est.", r.SemSaldoProprio ? "sem saldo próprio (combo, produzido ou serviço)" : $"{(r.Estoque ?? 0m).ToString("0.###", NumeroBr.Cultura)} {p.Unidade}");
        }

        Se("Localização", p.Localizacao);
        Se("Categoria", p.Categoria);
        Se("Marca", p.Marca);
        return linhas;
    }

    /// <summary>Enter: consulta o código digitado; com o campo vazio, sai.</summary>
    [RelayCommand]
    private async Task Confirmar()
    {
        var codigo = Codigo.Trim();
        if (codigo.Length == 0)
        {
            Fechar();
            return;
        }

        var consulta = ++_consulta;
        try
        {
            Erro = null;
            var resultado = await servico.ConsultarAsync(codigo);
            if (consulta != _consulta)
            {
                return;
            }

            Resultado = resultado;
            Codigo = string.Empty;
            TrocarFoto(null, placeholder: false);
            var foto = await servico.FotoAsync(resultado.Precos.ProdutoId);
            if (consulta == _consulta && foto is not null)
            {
                var imagem = VendaViewModel.CarregarImagem(foto.Caminho);
                TrocarFoto(imagem, placeholder: imagem is null);
            }
        }
        catch (RegraNegocioException e)
        {
            if (consulta == _consulta)
            {
                Erro = e.Message;
                Codigo = string.Empty;
            }
        }
    }

    /// <summary><c>Ins</c> (só na venda): inclui o produto consultado na venda atual pelo código lido, como se digitado.</summary>
    [RelayCommand]
    private async Task Incluir()
    {
        if (incluir is null)
        {
            return;
        }

        if (Resultado is not { } r)
        {
            Erro = "Consulte um produto antes de incluir (bipe ou digite o código e Enter).";
            return;
        }

        await incluir(r.CodigoLido);
    }

    [RelayCommand]
    private void Fechar()
    {
        _consulta++;
        fechar();
    }

    private void TrocarFoto(Avalonia.Media.Imaging.Bitmap? imagem, bool placeholder)
    {
        var anterior = Foto;
        Foto = imagem;
        FotoPlaceholder = placeholder;
        if (anterior is not null && !ReferenceEquals(anterior, imagem))
        {
            anterior.Dispose();
        }
    }

    public void Dispose() => TrocarFoto(null, placeholder: false);
}

/// <summary>
/// <c>Ctrl+P</c> Tabela de preços (PDV 27.2; Fase 3, F3-B26; D100 = F3-Q30 (A)): a lista dos produtos da loja com as colunas
/// de preço, filtrada por texto (a FTS5 da pesquisa F2: Enter aplica), categoria (com as filhas) e marca (aplicam ao
/// escolher); <c>Ctrl+P</c> imprime só a lista filtrada na impressora do caixa, pela fila, com a confirmação (outro
/// <c>Ctrl+P</c>) acima de <see cref="RegrasConsultaPreco.LinhasSemConfirmacao"/> produtos; <c>Esc</c> volta. Só leitura.
/// A impressão usa as linhas da tela (as do último filtro aplicado), com o mesmo texto das colunas.
/// </summary>
public sealed partial class TabelaPrecosViewModel(ServicoConsultaPrecos servico, Action fechar) : ViewModelBase
{
    public static readonly OpcaoFiltroPreco TodasCategorias = new(Guid.Empty, "Todas as categorias");

    public static readonly OpcaoFiltroPreco TodasMarcas = new(Guid.Empty, "Todas as marcas");

    private int _carga;
    private bool _carregado;
    private bool _confirmarImpressao;
    private string _filtroAplicado = string.Empty;

    public string Titulo => "Tabela de preços";

    [ObservableProperty]
    public partial string Texto { get; set; } = string.Empty;

    [ObservableProperty]
    public partial IReadOnlyList<OpcaoFiltroPreco> Categorias { get; set; } = [TodasCategorias];

    [ObservableProperty]
    public partial IReadOnlyList<OpcaoFiltroPreco> Marcas { get; set; } = [TodasMarcas];

    [ObservableProperty]
    public partial OpcaoFiltroPreco Categoria { get; set; } = TodasCategorias;

    [ObservableProperty]
    public partial OpcaoFiltroPreco Marca { get; set; } = TodasMarcas;

    [ObservableProperty]
    [NotifyPropertyChangedFor(nameof(Resumo))]
    public partial IReadOnlyList<LinhaTabelaPrecos> Linhas { get; set; } = [];

    [ObservableProperty]
    public partial string? Erro { get; set; }

    /// <summary>A confirmação da impressão longa, o resultado da impressão ou o aviso da impressora.</summary>
    [ObservableProperty]
    public partial string? Aviso { get; set; }

    [ObservableProperty]
    public partial bool Carregando { get; set; }

    /// <summary>O texto da última impressão (o mesmo da visualização da impressora; os testes conferem com a tela).</summary>
    public string? UltimaImpressao { get; private set; }

    public string Resumo => Linhas.Count switch
    {
        0 => "Nenhum produto neste filtro.",
        1 => "1 produto.",
        var n => $"{n.ToString("N0", NumeroBr.Cultura)} produtos.",
    };

    /// <summary>A descrição do filtro aplicado (o cabeçalho da impressão): "texto "cerv" · CERVEJA · Heineken".</summary>
    public string FiltroAplicado => _filtroAplicado;

    public async Task CarregarAsync()
    {
        try
        {
            Categorias = [TodasCategorias, .. await servico.CategoriasAsync()];
            Marcas = [TodasMarcas, .. await servico.MarcasAsync()];
        }
        finally
        {
            _carregado = true;
        }

        await Filtrar();
    }

    partial void OnCategoriaChanged(OpcaoFiltroPreco value) => AplicarAoEscolher();

    partial void OnMarcaChanged(OpcaoFiltroPreco value) => AplicarAoEscolher();

    private void AplicarAoEscolher()
    {
        if (_carregado)
        {
            _ = FiltrarCommand.ExecuteAsync(null);
        }
    }

    /// <summary>Enter: aplica o texto, a categoria e a marca.</summary>
    [RelayCommand]
    private async Task Filtrar()
    {
        var carga = ++_carga;
        var filtro = new FiltroTabelaPrecos(
            string.IsNullOrWhiteSpace(Texto) ? null : Texto.Trim(),
            Categoria is { } c && c.Id != Guid.Empty ? c.Id : null,
            Marca is { } m && m.Id != Guid.Empty ? m.Id : null);
        Carregando = true;
        try
        {
            Erro = null;
            var linhas = await servico.TabelaAsync(filtro);
            if (carga != _carga)
            {
                return;
            }

            Linhas = linhas;
            _filtroAplicado = Descrever(filtro);
            _confirmarImpressao = false;
            Aviso = null;
        }
        catch (RegraNegocioException e)
        {
            Erro = e.Message;
        }
        finally
        {
            if (carga == _carga)
            {
                Carregando = false;
            }
        }
    }

    private string Descrever(FiltroTabelaPrecos filtro)
    {
        var partes = new List<string>();
        if (filtro.Texto is { } texto)
        {
            partes.Add($"texto \"{texto}\"");
        }

        if (filtro.CategoriaId is not null)
        {
            partes.Add(Categoria.Nome);
        }

        if (filtro.MarcaId is not null)
        {
            partes.Add(Marca.Nome);
        }

        return string.Join(" · ", partes);
    }

    /// <summary>
    /// <c>Ctrl+P</c>: imprime a lista da tela; acima de <see cref="RegrasConsultaPreco.LinhasSemConfirmacao"/> produtos, o
    /// primeiro só avisa e o segundo imprime (D100).
    /// </summary>
    [RelayCommand]
    private async Task Imprimir()
    {
        var linhas = Linhas;
        try
        {
            Erro = null;
            if (linhas.Count > RegrasConsultaPreco.LinhasSemConfirmacao && !_confirmarImpressao)
            {
                _confirmarImpressao = true;
                Aviso = $"São {linhas.Count.ToString("N0", NumeroBr.Cultura)} produtos: Ctrl+P de novo imprime a lista inteira; Esc volta sem imprimir.";
                return;
            }

            _confirmarImpressao = false;
            var (texto, aviso) = await servico.ImprimirTabelaAsync(linhas, _filtroAplicado);
            UltimaImpressao = texto;
            Aviso = aviso ?? (linhas.Count == 1 ? "Tabela de 1 produto enviada à impressora." : $"Tabela de {linhas.Count} produtos enviada à impressora.");
        }
        catch (RegraNegocioException e)
        {
            Erro = e.Message;
        }
    }

    /// <summary>Esc: com a confirmação da impressão aberta, só a desfaz; senão, volta.</summary>
    [RelayCommand]
    private void Fechar()
    {
        if (_confirmarImpressao)
        {
            _confirmarImpressao = false;
            Aviso = null;
            return;
        }

        _carga++;
        fechar();
    }
}

/// <summary>A consulta de preço ou a tabela de preços sobre a tela de venda (as teclas ficam na própria consulta).</summary>
public sealed class DialogoConsultaViewModel(VendaViewModel venda, ViewModelBase conteudo, string titulo) : DialogoViewModel(venda)
{
    public ViewModelBase Conteudo { get; } = conteudo;

    public override string Titulo => titulo;

    protected override Task AoConfirmarAsync() => Task.CompletedTask;

    protected override Task AoCancelarAsync()
    {
        (Conteudo as IDisposable)?.Dispose();
        return base.AoCancelarAsync();
    }
}

/// <summary>
/// As consultas de preço fora da venda (PDV 7.2, 27.1, 27.2; F3-B26): na abertura do caixa (sem caixa aberto) e no modo
/// utilitário, a tela abre a consulta (<c>Ctrl+L</c>) ou a tabela (<c>Ctrl+P</c>) por cima dela, pelas teclas do mapa de
/// atalhos (as mesmas da venda), só com o recurso da onda R3; sem ele, ou com a ação desligada no ERP, a tecla bipa.
/// </summary>
public sealed class ConsultasForaDaVenda(ShellViewModel shell, Action<ViewModelBase?> mostrar)
{
    public const string MensagemIndisponivel = "Ação indisponível neste caixa.";

    private ServicoConsultaPrecos Servico => shell.Servico<ServicoConsultaPrecos>();

    /// <summary>As teclas das duas ações (as habilitadas do mapa; a que coincide com uma tecla fixa da tela fica de fora).</summary>
    public IEnumerable<(Avalonia.Input.KeyGesture Gesto, string Acao)> Teclas(params string[] reservadas)
    {
        var mapa = shell.Servico<ServicoAtalhos>().Mapa;
        foreach (var acao in new[] { AcoesAtalho.ConsultaPreco, AcoesAtalho.TabelaPrecos })
        {
            var atalho = mapa.Da(acao);
            if (!atalho.Habilitado || reservadas.Contains(atalho.Tecla, StringComparer.OrdinalIgnoreCase))
            {
                continue;
            }

            foreach (var gesto in ServicoAtalhos.Gestos(atalho.Tecla))
            {
                yield return (gesto, acao);
            }
        }
    }

    /// <summary>A legenda das teclas ("[Ctrl+L] Consulta preço   [Ctrl+P] Tabela de preços").</summary>
    public string Legenda()
    {
        var mapa = shell.Servico<ServicoAtalhos>().Mapa;
        return string.Join("   ", new[] { AcoesAtalho.ConsultaPreco, AcoesAtalho.TabelaPrecos }
            .Select(mapa.Da)
            .Where(a => a.Habilitado)
            .Select(a => $"[{a.Tecla}] {a.Rotulo}"));
    }

    /// <summary>Abre a ação; devolve a recusa (o recurso da onda ausente) depois do bipe, ou nulo.</summary>
    public async Task<string?> AbrirAsync(string acao)
    {
        if (!await Servico.DisponivelAsync())
        {
            shell.Servico<ServicoAtalhos>().Bipe();
            return MensagemIndisponivel;
        }

        if (acao == AcoesAtalho.TabelaPrecos)
        {
            var tabela = new TabelaPrecosViewModel(Servico, () => mostrar(null));
            mostrar(tabela);
            await tabela.CarregarAsync();
        }
        else
        {
            ConsultaPrecoViewModel? consulta = null;
            consulta = new ConsultaPrecoViewModel(Servico, () =>
            {
                consulta?.Dispose();
                mostrar(null);
            });
            mostrar(consulta);
        }

        return null;
    }
}
