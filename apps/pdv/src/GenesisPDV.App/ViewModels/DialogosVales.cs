using CommunityToolkit.Mvvm.ComponentModel;
using CommunityToolkit.Mvvm.Input;
using GenesisPDV.App.Servicos;
using GenesisPDV.Core.Comum;
using GenesisPDV.Core.Numeros;
using GenesisPDV.Core.Vales;

namespace GenesisPDV.App.ViewModels;

/// <summary>A operação do formulário de vale avulso (F11 › C).</summary>
public enum OperacaoValeAvulso
{
    Emitir,
    Resgatar,
    Cancelar,
}

/// <summary>
/// F11 › C Vales (PDV 23.2, 28.2; F3-B48): o menu das operações avulsas — 1 emitir o vale avulso, 2 resgatar o saldo em
/// dinheiro, 3 cancelar um vale deste caixa da sessão. Cada uma só aparece com o recurso do próprio tipo anunciado pela
/// nuvem (<see cref="OperacoesVale"/>). As teclas ficam neste diálogo, sem campo de texto (as do formulário, num diálogo à
/// parte, não roubam a digitação).
/// </summary>
public sealed partial class DialogoValesViewModel(VendaViewModel venda, OperacoesVale operacoes) : DialogoViewModel(venda)
{
    public override string Titulo => "Vales";

    public OperacoesVale Operacoes { get; } = operacoes;

    protected override Task AoConfirmarAsync() => Task.CompletedTask;

    [RelayCommand]
    private void Escolher(string opcao)
    {
        var operacao = opcao switch
        {
            "1" when Operacoes.Emitir => OperacaoValeAvulso.Emitir,
            "2" when Operacoes.Resgatar => OperacaoValeAvulso.Resgatar,
            "3" when Operacoes.Cancelar => OperacaoValeAvulso.Cancelar,
            _ => (OperacaoValeAvulso?)null,
        };
        if (operacao is not { } escolhida)
        {
            Erro = ServicoVenda.MensagemValesIndisponivel;
            return;
        }

        Venda.AbrirDialogo(new DialogoValeAvulsoViewModel(Venda, Operacoes, escolhida));
    }
}

/// <summary>
/// O formulário da operação de vale avulsa (F11 › C; F3-B48):
/// <list type="bullet">
/// <item><b>Emitir</b>: o valor, o cliente (CPF/CNPJ, nome ou código; obrigatório acima de
/// <c>pdv.vale_exige_cliente_acima</c>) e o motivo; Enter emite e imprime.</item>
/// <item><b>Resgatar</b>: o código do vale e Enter (a consulta mostra o saldo e o sugere como valor); depois os 4 dígitos,
/// o valor e Enter: o dinheiro sai da gaveta.</item>
/// <item><b>Cancelar</b>: o código e Enter (só o vale deste caixa da sessão aberta); depois o motivo e Enter. Com saldo e
/// a emissão disponível, o formulário passa à emissão do vale novo com o saldo (o vale perdido).</item>
/// </list>
/// Sem a permissão, pede a liberação; o supervisor precisa de todas as que faltam.
/// </summary>
public sealed partial class DialogoValeAvulsoViewModel : DialogoViewModel
{
    private readonly OperacoesVale _operacoes;
    private ValeParaResgate? _resgate;
    private ValeParaCancelar? _cancelamento;

    /// <summary>O texto do campo Cliente já resolvido (o Enter seguinte não busca de novo).</summary>
    private string? _clienteResolvido;

    public DialogoValeAvulsoViewModel(
        VendaViewModel venda, OperacoesVale operacoes, OperacaoValeAvulso operacao, decimal? valor = null, string? motivo = null, string? aviso = null)
        : base(venda)
    {
        _operacoes = operacoes;
        Operacao = operacao;
        Valor = valor is { } v ? NumeroBr.Dinheiro(v) : string.Empty;
        Motivo = motivo ?? string.Empty;
        Aviso = aviso;
    }

    public OperacaoValeAvulso Operacao { get; }

    public override string Titulo => Operacao switch
    {
        OperacaoValeAvulso.Emitir => "Emitir vale avulso",
        OperacaoValeAvulso.Resgatar => "Resgatar o saldo do vale em dinheiro",
        _ => "Cancelar vale",
    };

    public bool EmEmissao => Operacao == OperacaoValeAvulso.Emitir;

    public bool EmResgate => Operacao == OperacaoValeAvulso.Resgatar;

    public bool EmCancelamento => Operacao == OperacaoValeAvulso.Cancelar;

    /// <summary>O campo do código (o resgate e o cancelamento começam por ele).</summary>
    public bool PedeCodigo => !EmEmissao;

    /// <summary>O resgate com o vale lido: os dígitos e o valor aparecem.</summary>
    public bool ResgateLido => EmResgate && ValeLido;

    /// <summary>O cancelamento com o vale lido: o motivo aparece.</summary>
    public bool CancelamentoLido => EmCancelamento && ValeLido;

    /// <summary>O motivo: na emissão e no cancelamento com o vale lido.</summary>
    public bool PedeMotivo => EmEmissao || CancelamentoLido;

    /// <summary>O valor: na emissão e no resgate com o vale lido.</summary>
    public bool PedeValor => EmEmissao || ResgateLido;

    [ObservableProperty]
    [NotifyPropertyChangedFor(nameof(ResgateLido), nameof(CancelamentoLido), nameof(PedeMotivo), nameof(PedeValor))]
    public partial bool ValeLido { get; set; }

    [ObservableProperty]
    public partial string Codigo { get; set; } = string.Empty;

    [ObservableProperty]
    public partial string Valor { get; set; }

    [ObservableProperty]
    public partial string Motivo { get; set; }

    [ObservableProperty]
    public partial string Digitos { get; set; } = string.Empty;

    /// <summary>O cliente digitado (CPF/CNPJ de um cliente cadastrado, nome ou código).</summary>
    [ObservableProperty]
    public partial string Cliente { get; set; } = string.Empty;

    [ObservableProperty]
    [NotifyPropertyChangedFor(nameof(ClienteTexto))]
    public partial Guid? ClienteId { get; set; }

    [ObservableProperty]
    [NotifyPropertyChangedFor(nameof(ClienteTexto))]
    public partial string? ClienteNome { get; set; }

    public string ClienteTexto => ClienteId is null ? "Sem cliente identificado" : $"Cliente: {ClienteNome ?? "cadastrado"}";

    /// <summary>O vale lido (o código, a situação e o saldo), no resgate e no cancelamento.</summary>
    [ObservableProperty]
    public partial string? ValeTexto { get; set; }

    [ObservableProperty]
    public partial string? Aviso { get; set; }

    protected override async Task AoConfirmarAsync()
    {
        switch (Operacao)
        {
            case OperacaoValeAvulso.Emitir:
                await EmitirAsync();
                break;
            case OperacaoValeAvulso.Resgatar:
                await ResgatarAsync();
                break;
            default:
                await CancelarAsync();
                break;
        }
    }

    /// <summary>Esc no segundo passo volta ao código; no primeiro, fecha.</summary>
    protected override Task AoCancelarAsync()
    {
        if (ValeLido)
        {
            (ValeLido, ValeTexto, Aviso, Digitos, _resgate, _cancelamento) = (false, null, null, string.Empty, null, null);
            return Task.CompletedTask;
        }

        return base.AoCancelarAsync();
    }

    private async Task EmitirAsync()
    {
        var servico = Venda.ServicoVenda;
        await ResolverClienteAsync();
        var valor = LerDinheiro(Valor, "Informe o valor do vale, por exemplo 25,00.");
        var pedido = new PedidoValeAvulso(valor, Motivo, ClienteId, ClienteNome);
        async Task Emitir(LiberacaoConcedida? liberacao)
        {
            var r = await servico.EmitirValeAvulsoAsync(pedido, liberacao);
            var texto = $"Vale {r.Codigo} de R$ {NumeroBr.Dinheiro(r.Valor)} emitido: entregue o vale impresso ao cliente.";
            Venda.FecharDialogo(mensagem: r.Avisos.Count == 0 ? texto : $"{texto} {string.Join(" ", r.Avisos)}");
        }

        if (servico.PermissaoParaEmitirVale() is not { } permissao)
        {
            await Emitir(null);
            return;
        }

        Venda.PedirLiberacao(permissao, $"Vale avulso de R$ {NumeroBr.Dinheiro(valor)}", Emitir, Voltar);
    }

    private async Task ResgatarAsync()
    {
        var servico = Venda.ServicoVenda;
        if (_resgate is null || !ValeLido)
        {
            _resgate = await servico.ConsultarValeResgateAsync(Codigo);
            var vale = _resgate.Vale;
            ValeTexto = $"Vale {vale.Codigo}: saldo R$ {NumeroBr.Dinheiro(vale.Saldo)}, validade {vale.Validade:dd/MM/yyyy}"
                        + (_resgate.Vencido ? " (vencido: pede a permissão de troca fora do prazo)" : string.Empty);
            Aviso = _resgate.Aviso;
            Valor = NumeroBr.Dinheiro(RegrasValeAvulso.ValorSugeridoResgate(vale));
            ValeLido = true;
            return;
        }

        var lido = _resgate;
        var valor = LerDinheiro(Valor, "Informe o valor do resgate, por exemplo 25,00.");
        var digitos = Digitos;
        async Task Resgatar(LiberacaoConcedida? liberacao)
        {
            var r = await servico.ResgatarValeAsync(lido, digitos, valor, liberacao);
            var texto = $"Resgate de R$ {NumeroBr.Dinheiro(r.Valor)} do vale {r.Codigo}: entregue o dinheiro ao cliente.";
            Venda.FecharDialogo(mensagem: r.Avisos.Count == 0 ? texto : $"{texto} {string.Join(" ", r.Avisos)}");
        }

        if (servico.PermissaoParaResgatarVale(lido) is not { } permissao)
        {
            await Resgatar(null);
            return;
        }

        Venda.PedirLiberacao(permissao, $"Resgate de R$ {NumeroBr.Dinheiro(valor)} do vale {lido.Vale.Codigo} em dinheiro", Resgatar, Voltar);
    }

    private async Task CancelarAsync()
    {
        var servico = Venda.ServicoVenda;
        if (_cancelamento is null || !ValeLido)
        {
            _cancelamento = await servico.ConsultarValeCancelamentoAsync(Codigo);
            var v = _cancelamento.Vale;
            ValeTexto = $"Vale {v.Codigo}: saldo R$ {NumeroBr.Dinheiro(v.Saldo)}, emitido às {TimeZoneInfo.ConvertTime(v.EmitidoEm!.Value, servico.Fuso):HH:mm}";
            Aviso = _cancelamento.Aviso;
            ValeLido = true;
            return;
        }

        var lido = _cancelamento;
        var motivo = Motivo;
        async Task Cancelar(LiberacaoConcedida? liberacao)
        {
            var r = await servico.CancelarValeAsync(lido, motivo, liberacao);
            if (r.Valor > 0m && _operacoes.Emitir)
            {
                // O vale perdido (F3-B48): o novo, com o saldo do cancelado, na sequência (Esc desiste).
                Venda.AbrirDialogo(new DialogoValeAvulsoViewModel(Venda, _operacoes, OperacaoValeAvulso.Emitir, r.Valor, $"Substitui o vale {r.Codigo}",
                    $"Vale {r.Codigo} cancelado. Emita o vale novo com o saldo de R$ {NumeroBr.Dinheiro(r.Valor)} (Enter), ou Esc para não emitir."));
                return;
            }

            Venda.FecharDialogo(mensagem: $"Vale {r.Codigo} cancelado" + (r.Valor > 0m ? $" (saldo de R$ {NumeroBr.Dinheiro(r.Valor)})." : "."));
        }

        if (servico.PermissaoParaCancelarVale() is not { } permissao)
        {
            await Cancelar(null);
            return;
        }

        Venda.PedirLiberacao(permissao, $"Cancelar o vale {lido.Vale.Codigo}", Cancelar, Voltar);
    }

    /// <summary>A liberação recusada ou desistida volta a este formulário, com o que já foi digitado.</summary>
    private Task Voltar()
    {
        Venda.AbrirDialogo(this);
        return Task.CompletedTask;
    }

    /// <summary>O campo Cliente digitado vira o cliente do vale (o serviço acha um só cadastrado e ativo); vazio, sem cliente.</summary>
    private async Task ResolverClienteAsync()
    {
        var texto = Cliente.Trim();
        if (texto.Length == 0)
        {
            (ClienteId, ClienteNome, _clienteResolvido) = (null, null, null);
            return;
        }

        if (texto == _clienteResolvido)
        {
            return;
        }

        var cliente = await Venda.ServicoVenda.ClienteDaTrocaAsync(texto);
        (ClienteId, ClienteNome, _clienteResolvido) = (cliente.Id, cliente.Nome, texto);
    }
}
