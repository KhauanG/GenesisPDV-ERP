using CommunityToolkit.Mvvm.ComponentModel;
using GenesisPDV.App.Servicos;
using GenesisPDV.Core.Comum;
using GenesisPDV.Core.Numeros;
using GenesisPDV.Core.Produtos;
using GenesisPDV.Core.Vendas;
using GenesisPDV.Hardware.Balanca;
using Microsoft.Extensions.Logging;

namespace GenesisPDV.App.ViewModels;

/// <summary>
/// "Peso (kg)" do produto pesável incluído sem a quantidade (PDV 10.7; 10.10, regras 5 e 6; Fase 3, F3-B21): sem a
/// balança do caixa configurada (o padrão, D129) ou com a falha de comunicação dela (F3-B22, com o motivo no
/// <see cref="Aviso"/>), o peso é digitado. O peso vem antes da permissão (com <c>pdv.venda.peso_manual</c> entra sem
/// PIN; sem ela, o supervisor vê o produto e o peso). Esc volta sem incluir.
/// </summary>
public sealed partial class DialogoPesoViewModel(
    VendaViewModel venda, ProdutoResolvido produto, string? codigo, string? origemEntrada, string? aviso = null)
    : DialogoViewModel(venda)
{
    public override string Titulo => $"Peso (kg) ─ {produto.Produto.Descricao}";

    /// <summary>Por que o peso é digitado com a balança configurada (a falha de comunicação; F3-B22); nulo sem balança.</summary>
    public string? Aviso => aviso is null ? null : $"{aviso} Digite o peso (peso digitado, com a permissão).";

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

/// <summary>
/// "Coloque o produto na balança…" do produto pesável incluído sem a quantidade, com a balança do caixa configurada (PDV
/// 10.7; 10.10, os critérios da balança serial; Fase 3, F3-B22, D129). Abre já lendo: o peso estável (2 leituras iguais
/// seguidas, acima do mínimo) inclui o item sem permissão, com <c>origem_entrada = 'balanca'</c> e
/// <c>peso_digitado = false</c>; o produto posto no prato depois do bipe entra sozinho dentro do tempo de espera; o
/// instável e o peso igual ou abaixo do mínimo até o tempo de espera, o negativo e a sobrecarga ficam no diálogo com a mensagem (Enter lê de novo, Esc volta sem incluir); a falha de comunicação (porta
/// ausente, ocupada, sem resposta, fora do protocolo) cai no "Peso (kg)" digitado, com a mesma permissão (F3-B21).
/// </summary>
public sealed partial class DialogoBalancaViewModel(VendaViewModel venda, ProdutoResolvido produto, string? codigo, string? origemEntrada)
    : DialogoViewModel(venda)
{
    public const string MensagemLendo = "Coloque o produto na balança… lendo o peso.";

    private CancellationTokenSource? _leitura;
    private bool _encerrado;

    public override string Titulo => $"Balança ─ {produto.Produto.Descricao}";

    public string Dica => $"R$ {NumeroBr.Preco(produto.Produto.PrecoBase)}/{produto.Produto.Unidade}. Espere o peso parar no visor.";

    [ObservableProperty]
    public partial bool Lendo { get; set; }

    [ObservableProperty]
    public partial string Situacao { get; set; } = MensagemLendo;

    /// <summary>
    /// A primeira leitura, ao abrir, sem que a entrada do código espere por ela; o erro inesperado vai ao log e ao diálogo
    /// (nunca a uma exceção solta).
    /// </summary>
    public void Iniciar() => _ = LerSemPrenderAsync();

    private async Task LerSemPrenderAsync()
    {
        try
        {
            await LerAsync();
        }
        catch (Exception e) when (e is not OperationCanceledException)
        {
            Venda.Servico<ILogger<DialogoBalancaViewModel>>().LogError(e, "Falha na pesagem pela balança do caixa");
            _encerrado = !ReferenceEquals(Venda.Dialogo, this);
            Erro = $"Não deu certo ({e.Message}). Tecle Enter para ler de novo ou Esc.";
        }
    }

    /// <summary>
    /// Lê a balança até o fim da pesagem (o diálogo só reage se ainda estiver aberto: o Esc durante a leitura a descarta).
    /// </summary>
    public async Task LerAsync()
    {
        if (Lendo || _encerrado)
        {
            return;
        }

        Lendo = true;
        Erro = null;
        Situacao = MensagemLendo;
        _leitura = new CancellationTokenSource();
        ResultadoPesagem resultado;
        try
        {
            resultado = await Venda.Servico<BalancaDoTerminal>().PesarAsync(_leitura.Token);
        }
        catch (OperationCanceledException)
        {
            return;
        }
        finally
        {
            Lendo = false;
        }

        if (_encerrado || !ReferenceEquals(Venda.Dialogo, this))
        {
            return;
        }

        // O que pode ser lido de novo é o ResultadoPesagem.TentaDeNovo; o resto (a falha de comunicação) vai ao peso digitado.
        if (resultado.Estavel)
        {
            Situacao = $"Peso lido: {NumeroBr.Quantidade(resultado.PesoKg)} kg.";
            _encerrado = true;
            await Executar(() => Venda.IncluirComBalancaAsync(produto, resultado.PesoKg, codigo));
            // A inclusão recusada (a regra do produto) deixa o diálogo aberto com o erro: o Enter pesa de novo.
            _encerrado = Erro is null;
        }
        else if (resultado.TentaDeNovo)
        {
            Situacao = "Coloque o produto na balança e tecle Enter para ler de novo.";
            Erro = resultado.Mensagem;
        }
        else
        {
            _encerrado = true;
            Venda.AbrirPesoDigitado(produto, codigo, origemEntrada, resultado.Mensagem);
        }
    }

    protected override Task AoConfirmarAsync() => LerSemPrenderAsync();

    protected override Task AoCancelarAsync()
    {
        _encerrado = true;
        _leitura?.Cancel();
        return base.AoCancelarAsync();
    }
}
