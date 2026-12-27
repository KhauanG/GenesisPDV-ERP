using System.Collections.ObjectModel;
using CommunityToolkit.Mvvm.ComponentModel;
using CommunityToolkit.Mvvm.Input;
using GenesisPDV.App.Servicos;
using GenesisPDV.Core.Comum;
using GenesisPDV.Core.Numeros;
using GenesisPDV.Core.Pessoas;
using GenesisPDV.Core.Vendas;

namespace GenesisPDV.App.ViewModels;

/// <summary>
/// Uma linha da troca (PDV 23.2): da venda de origem (o vendido, o que ainda pode voltar e o valor pela regra do restante)
/// ou, sem ela, o produto informado com o valor digitado (teto: o preço atual, D92). O operador digita a quantidade a
/// devolver e marca a avaria (F3-Q22: o padrão é voltar ao estoque).
/// </summary>
public sealed partial class LinhaTrocaViewModel : ObservableObject
{
    private readonly ItemOrigemTroca? _origem;
    private readonly ProdutoSemOrigem? _produto;
    private readonly decimal _valorSemOrigem;

    public LinhaTrocaViewModel(ItemOrigemTroca origem)
    {
        _origem = origem;
        Descricao = $"{origem.Sequencia}. {origem.Descricao}";
        Vendido = NumeroBr.Quantidade(origem.Quantidade);
        PodeVoltar = NumeroBr.Quantidade(RegrasTroca.Devolvivel(origem));
    }

    public LinhaTrocaViewModel(ProdutoSemOrigem produto, decimal quantidade, decimal valor)
    {
        _produto = produto;
        Descricao = produto.Descricao;
        Vendido = "—";
        PodeVoltar = $"até R$ {NumeroBr.Dinheiro(produto.PrecoAtual)} cada";
        Quantidade = NumeroBr.Quantidade(quantidade);
        _valorSemOrigem = valor;
    }

    public string Descricao { get; }

    public string Vendido { get; }

    public string PodeVoltar { get; }

    /// <summary>A quantidade a devolver (vazio ou 0 = a linha fica fora da troca).</summary>
    [ObservableProperty]
    [NotifyPropertyChangedFor(nameof(ValorTexto))]
    public partial string Quantidade { get; set; } = string.Empty;

    /// <summary>O item vai para a avaria em vez do estoque (F3-Q22; o "só valor" nunca entra no estoque, D93).</summary>
    [ObservableProperty]
    public partial bool Avaria { get; set; }

    public decimal QuantidadeLida => NumeroBr.TentarLer(Quantidade, out var q) && q > 0m ? q : 0m;

    /// <summary>O valor devolvido da linha (com origem, a regra do restante; sem ela, o digitado).</summary>
    public decimal Valor => _origem is not null ? RegrasTroca.ValorDevolvido(_origem, QuantidadeLida) : _valorSemOrigem;

    public string ValorTexto => QuantidadeLida > 0m ? $"R$ {NumeroBr.Dinheiro(Valor)}" : string.Empty;

    /// <summary>O item escolhido para o serviço (nulo sem quantidade).</summary>
    public ItemTrocaEscolhido? Escolhido()
    {
        var q = QuantidadeLida;
        if (q <= 0m)
        {
            return null;
        }

        var destino = Avaria ? DestinoTroca.Avaria : DestinoTroca.Estoque;
        return _origem is not null
            ? RegrasTroca.Escolher(_origem, q, destino)
            : new ItemTrocaEscolhido(null, _produto!.ProdutoId, _produto.VariacaoId, null, _produto.Descricao, q, _valorSemOrigem, destino, _produto.SoValor);
    }
}

/// <summary>Uma venda achada pelo CPF/CNPJ (até 20): o operador escolhe uma.</summary>
public sealed class LinhaVendaTrocaViewModel(VendaParaTroca venda)
{
    public VendaParaTroca Venda { get; } = venda;

    public string Numero => Venda.NumeroExibicao;

    public string Data => Venda.Venda.DataVenda.ToString("dd/MM/yyyy", NumeroBr.Cultura);

    public string Situacao => Venda.Venda.Cancelada ? "cancelada" : Venda.Venda.BaixaInterna ? "baixa interna" : Venda.ForaDoPrazo ? "fora do prazo" : string.Empty;
}

/// <summary>
/// <c>Ctrl+T</c> Troca e devolução (PDV 23; F3-B47). Primeiro a venda: o cupom <c>CT…</c>, o número ou o CPF/CNPJ e Enter
/// (vazio e Enter: sem a venda de origem, D92, só vale e com <c>pdv.troca.fora_prazo</c>; o vale <c>VC…</c> lido aqui sai
/// na 2ª via, D226). Depois os itens (a quantidade a devolver em cada linha; a avaria marcada), a resolução (<c>Ctrl+1</c>
/// troca imediata, <c>Ctrl+2</c> vale, <c>Ctrl+3</c> dinheiro, desabilitado sem a venda de origem), o cliente do vale (o da
/// venda de origem, ou o CPF/CNPJ, o nome ou o código digitado: o vale nominal e <c>pdv.vale_exige_cliente_acima</c>) e o
/// motivo; Enter grava. Sem a permissão, pede a liberação.
/// </summary>
public sealed partial class DialogoTrocaViewModel(VendaViewModel venda) : DialogoViewModel(venda)
{
    public override string Titulo => Origem is null
        ? (SemOrigem ? "Troca sem a venda de origem (só vale)" : "Troca e devolução")
        : $"Troca da venda {Origem.NumeroExibicao} de {Origem.Venda.DataVenda.ToString("dd/MM/yyyy", NumeroBr.Cultura)}";

    /// <summary>A venda escolhida (nula antes da busca e na troca sem origem).</summary>
    [ObservableProperty]
    [NotifyPropertyChangedFor(nameof(Titulo), nameof(NaBusca), nameof(NosItens), nameof(DinheiroPermitido))]
    public partial VendaParaTroca? Origem { get; set; }

    [ObservableProperty]
    [NotifyPropertyChangedFor(nameof(Titulo), nameof(NaBusca), nameof(NosItens), nameof(DinheiroPermitido))]
    public partial bool SemOrigem { get; set; }

    public bool NaBusca => Origem is null && !SemOrigem;

    public bool NosItens => !NaBusca;

    /// <summary>O cupom, o número ou o CPF/CNPJ (a busca).</summary>
    [ObservableProperty]
    public partial string Busca { get; set; } = string.Empty;

    public ObservableCollection<LinhaVendaTrocaViewModel> Vendas { get; } = [];

    [ObservableProperty]
    public partial LinhaVendaTrocaViewModel? VendaSelecionada { get; set; }

    /// <summary>A busca pelo CPF/CNPJ achou mais de uma venda (a lista aparece).</summary>
    [ObservableProperty]
    public partial bool TemVendas { get; set; }

    public ObservableCollection<LinhaTrocaViewModel> Linhas { get; } = [];

    [ObservableProperty]
    public partial string? Aviso { get; set; }

    [ObservableProperty]
    public partial string Motivo { get; set; } = string.Empty;

    /// <summary>O cliente do vale digitado (CPF/CNPJ de um cliente cadastrado, nome ou código); vazio = o da venda de origem.</summary>
    [ObservableProperty]
    public partial string Cliente { get; set; } = string.Empty;

    /// <summary>O cliente identificado (o da venda de origem ou o achado pelo campo), que vai no vale.</summary>
    [ObservableProperty]
    [NotifyPropertyChangedFor(nameof(ClienteTexto))]
    public partial Guid? ClienteId { get; set; }

    [ObservableProperty]
    [NotifyPropertyChangedFor(nameof(ClienteTexto))]
    public partial string? ClienteNome { get; set; }

    public string ClienteTexto => ClienteId is null ? "Sem cliente identificado" : $"Cliente: {ClienteNome ?? "cadastrado"}";

    /// <summary>O texto do campo Cliente já resolvido (o Enter seguinte não busca de novo).</summary>
    private string? _clienteResolvido;

    /// <summary>
    /// A liberação de quem tem <c>pdv.troca.realizar</c>, pedida antes da busca para o operador sem ela (revisão D63 do
    /// PR-26). Vale só para a busca de <see cref="_buscaLiberada"/> e, na gravação, só para a <c>pdv.troca.realizar</c> da
    /// venda achada (<see cref="ServicoVenda.LiberacaoCobreTroca"/>): fora do prazo, sem a venda de origem ou em dinheiro, a
    /// tela pede outra com o valor. Outro texto na busca, ou o Enter vazio (sem a venda de origem), a descarta.
    /// </summary>
    private LiberacaoConcedida? _liberacao;

    /// <summary>O texto da busca que a <see cref="_liberacao"/> liberou.</summary>
    private string? _buscaLiberada;

    // Sem a venda de origem: o produto, a quantidade e o valor de cada linha que entra (Ins).
    [ObservableProperty]
    public partial string CodigoProduto { get; set; } = string.Empty;

    [ObservableProperty]
    public partial string QuantidadeProduto { get; set; } = "1";

    [ObservableProperty]
    public partial string ValorProduto { get; set; } = string.Empty;

    [ObservableProperty]
    [NotifyPropertyChangedFor(nameof(ResolucaoEscolhida))]
    public partial bool TrocaImediata { get; set; } = true;

    [ObservableProperty]
    [NotifyPropertyChangedFor(nameof(ResolucaoEscolhida))]
    public partial bool Vale { get; set; }

    [ObservableProperty]
    [NotifyPropertyChangedFor(nameof(ResolucaoEscolhida))]
    public partial bool Dinheiro { get; set; }

    /// <summary>Sem a venda de origem, a devolução em dinheiro fica desabilitada (D92, D220).</summary>
    public bool DinheiroPermitido => Origem is not null;

    public string ResolucaoEscolhida => Dinheiro ? ResolucaoTroca.Dinheiro : Vale ? ResolucaoTroca.ValeTroca : ResolucaoTroca.TrocaImediata;

    [RelayCommand]
    private void Resolucao(string qual)
    {
        if (qual == ResolucaoTroca.Dinheiro && !DinheiroPermitido)
        {
            Erro = RegrasTroca.Mensagem(RecusaTroca.DinheiroSemOrigem);
            return;
        }

        (TrocaImediata, Vale, Dinheiro) = (qual == ResolucaoTroca.TrocaImediata, qual == ResolucaoTroca.ValeTroca, qual == ResolucaoTroca.Dinheiro);
    }

    /// <summary>Ins (sem a venda de origem): o produto lido entra na lista com a quantidade e o valor (≤ o preço atual).</summary>
    [RelayCommand]
    private Task IncluirProduto() => Executar(async () =>
    {
        if (!SemOrigem)
        {
            return;
        }

        var produto = await Venda.ServicoVenda.ProdutoSemOrigemAsync(CodigoProduto);
        var quantidade = LerNumero(QuantidadeProduto, "Informe a quantidade, por exemplo 1 ou 0,500.");
        var valor = string.IsNullOrWhiteSpace(ValorProduto)
            ? Arredondamento.Arred2(produto.PrecoAtual * quantidade)
            : LerDinheiro(ValorProduto, "Informe o valor, por exemplo 12,90.");
        if (valor > Arredondamento.Arred2(produto.PrecoAtual * quantidade))
        {
            throw new RegraNegocioException(RegrasTroca.Mensagem(RecusaTroca.AcimaDoPrecoAtual));
        }

        Linhas.Add(new LinhaTrocaViewModel(produto, quantidade, valor));
        (CodigoProduto, QuantidadeProduto, ValorProduto) = (string.Empty, "1", string.Empty);
    });

    protected override async Task AoConfirmarAsync()
    {
        var servico = Venda.ServicoVenda;
        if (NaBusca)
        {
            if (VendaSelecionada is { } escolhida && Vendas.Count > 1)
            {
                await EscolherAsync(escolhida.Venda);
                return;
            }

            if (Busca.Trim().StartsWith("VC", StringComparison.OrdinalIgnoreCase))
            {
                await SegundaViaValeAsync(Busca.Trim());
                return;
            }

            if (string.IsNullOrWhiteSpace(Busca))
            {
                // A liberação da busca não vale para a troca sem a venda de origem (pede a dela, com o valor, na gravação).
                (_liberacao, _buscaLiberada) = (null, null);
                SemOrigem = true;
                (TrocaImediata, Vale, Dinheiro) = (false, true, false);
                Aviso = "Sem a venda de origem: só vale, com o preço atual como teto (pede a permissão de troca fora do prazo).";
                return;
            }

            // Revisão D63 do PR-26: a busca (o CPF/CNPJ traz o histórico de compras da pessoa) pede pdv.troca.realizar ou a
            // liberação de quem a tem, antes de buscar; outro documento pede outra liberação.
            if (_liberacao is not null && _buscaLiberada != Busca.Trim())
            {
                (_liberacao, _buscaLiberada) = (null, null);
            }

            if (_liberacao is null && servico.PermissaoParaBuscarTroca() is { } permissaoBusca)
            {
                var buscada = Busca.Trim();
                Venda.PedirLiberacao(permissaoBusca, "Troca de produtos (buscar a venda)",
                    async concedida =>
                    {
                        (_liberacao, _buscaLiberada) = (concedida, buscada);
                        Venda.AbrirDialogo(this);
                        await Executar(BuscarAsync);
                    },
                    aoDesistir: () =>
                    {
                        Venda.AbrirDialogo(this);
                        return Task.CompletedTask;
                    });
                return;
            }

            await BuscarAsync();
            return;
        }

        await ResolverClienteAsync();
        var itens = Linhas.Select(l => l.Escolhido()).OfType<ItemTrocaEscolhido>().ToList();
        var pedido = new PedidoTroca(Origem, itens, ResolucaoEscolhida, Motivo, ClienteId, ClienteNome);
        var permissao = servico.PermissaoParaTrocar(Origem, pedido.Resolucao);
        if (permissao is null)
        {
            await RegistrarAsync(pedido, null);
            return;
        }

        if (servico.LiberacaoCobreTroca(Origem, pedido.Resolucao, _liberacao))
        {
            // Só falta ao operador a pdv.troca.realizar da venda achada pela busca liberada (a gravação grava a auditoria).
            await RegistrarAsync(pedido, _liberacao);
            return;
        }

        // Fora do prazo, sem a venda de origem ou em dinheiro: uma liberação nova, com o valor, de quem tem tudo o que falta.
        var valor = itens.Sum(i => i.ValorTotal);
        Venda.PedirLiberacao(permissao, $"Troca de R$ {NumeroBr.Dinheiro(valor)}", concedida => RegistrarAsync(pedido, concedida),
            aoDesistir: () =>
            {
                Venda.AbrirDialogo(this);
                return Task.CompletedTask;
            });
    }

    /// <summary>A busca pelo cupom, o número ou o CPF/CNPJ (com a liberação dada antes, se o operador não tem a permissão).</summary>
    private async Task BuscarAsync()
    {
        var achadas = await Venda.ServicoVenda.LocalizarVendasTrocaAsync(Busca, _liberacao);
        if (achadas.Count == 1)
        {
            await EscolherAsync(achadas[0]);
            return;
        }

        Vendas.Clear();
        foreach (var v in achadas)
        {
            Vendas.Add(new LinhaVendaTrocaViewModel(v));
        }

        VendaSelecionada = Vendas[0];
        TemVendas = true;
        Aviso = "Mais de uma venda: escolha uma e Enter.";
    }

    /// <summary>
    /// O campo Cliente digitado vira o cliente do vale (o serviço acha um só cadastrado e ativo); vazio volta ao da venda de
    /// origem.
    /// </summary>
    private async Task ResolverClienteAsync()
    {
        var texto = Cliente.Trim();
        if (texto.Length == 0)
        {
            if (_clienteResolvido is not null)
            {
                _clienteResolvido = null;
                await ClienteDaOrigemAsync();
            }

            return;
        }

        if (texto == _clienteResolvido)
        {
            return;
        }

        var cliente = await Venda.ServicoVenda.ClienteDaTrocaAsync(texto);
        (ClienteId, ClienteNome, _clienteResolvido) = (cliente.Id, cliente.Nome, texto);
    }

    private async Task ClienteDaOrigemAsync()
    {
        (ClienteId, ClienteNome) = (null, null);
        if (Origem?.Venda.ClienteId is { } id)
        {
            ClienteId = id;
            ClienteNome = (await Venda.ServicoVenda.ClientePorIdAsync(id))?.Nome;
        }
    }

    /// <summary>
    /// O vale <c>VC…</c> lido na busca: a 2ª via (D226), só do vale que não saiu, com os mesmos dígitos; sem
    /// <c>pdv.documento.reimprimir</c>, o supervisor libera.
    /// </summary>
    private async Task SegundaViaValeAsync(string codigo)
    {
        var servico = Venda.ServicoVenda;
        async Task Reimprimir(LiberacaoConcedida? liberacao)
        {
            var avisos = await servico.ReimprimirValeAsync(codigo, liberacao);
            Venda.FecharDialogo(mensagem: avisos.Count == 0 ? $"2ª via do vale {codigo.ToUpperInvariant()} impressa." : string.Join(" ", avisos));
        }

        if (servico.PermissaoParaReimprimirVale() is not { } permissao)
        {
            await Reimprimir(null);
            return;
        }

        Venda.PedirLiberacao(permissao, $"2ª via do vale {codigo.ToUpperInvariant()}", Reimprimir,
            aoDesistir: () =>
            {
                Venda.AbrirDialogo(this);
                return Task.CompletedTask;
            });
    }

    private async Task EscolherAsync(VendaParaTroca achada)
    {
        if (achada.Venda.Cancelada)
        {
            throw new RegraNegocioException(RegrasTroca.Mensagem(RecusaTroca.VendaCancelada));
        }

        // A baixa interna não tem troca (F3-B52): o vale ou o dinheiro sairiam por um item que ninguém pagou.
        if (achada.Venda.BaixaInterna)
        {
            throw new RegraNegocioException(RegrasTroca.Mensagem(RecusaTroca.BaixaInterna));
        }

        Origem = achada;
        await ClienteDaOrigemAsync();
        // Achada pelo CPF/CNPJ de um cliente cadastrado, a venda sem cliente leva esse cliente ao vale.
        if (ClienteId is null && DocumentoPessoa.Valido(Busca) is { } documento)
        {
            try
            {
                var cliente = await Venda.ServicoVenda.ClienteDaTrocaAsync(documento);
                (ClienteId, ClienteNome) = (cliente.Id, cliente.Nome);
            }
            catch (RegraNegocioException)
            {
                // O documento da nota sem cadastro: o vale sai sem cliente (o campo Cliente ainda pode identificá-lo).
            }
        }

        Linhas.Clear();
        foreach (var item in achada.Venda.Itens.Where(RegrasTroca.Oferecida))
        {
            Linhas.Add(new LinhaTrocaViewModel(item));
        }

        var avisos = new List<string>();
        if (achada.Venda.Itens.Any(i => i.CascoCobrado && !i.Cancelado))
        {
            avisos.Add("O casco cobrado não entra na troca: devolva pelo F11 › V.");
        }

        if (achada.ForaDoPrazo)
        {
            avisos.Add("Venda fora do prazo de troca: pede a permissão de troca fora do prazo.");
        }

        if (achada.Aviso is { } aviso)
        {
            avisos.Add(aviso);
        }

        Aviso = avisos.Count == 0 ? null : string.Join(" ", avisos);
    }

    private async Task RegistrarAsync(PedidoTroca pedido, LiberacaoConcedida? liberacao)
    {
        var resultado = await Venda.ServicoVenda.RegistrarTrocaAsync(pedido, liberacao);
        var texto = resultado.Resolucao switch
        {
            ResolucaoTroca.TrocaImediata => $"Troca de R$ {NumeroBr.Dinheiro(resultado.Valor)} registrada: a próxima venda paga com o vale {resultado.CodigoVale} (F10 › Vale).",
            ResolucaoTroca.ValeTroca => $"Troca registrada: vale {resultado.CodigoVale} de R$ {NumeroBr.Dinheiro(resultado.Valor)}.",
            _ => $"Troca registrada: devolva R$ {NumeroBr.Dinheiro(resultado.Valor)} em dinheiro ao cliente.",
        };
        Venda.FecharDialogo(mensagem: resultado.Avisos.Count == 0 ? texto : $"{texto} {string.Join(" ", resultado.Avisos)}");
    }
}
