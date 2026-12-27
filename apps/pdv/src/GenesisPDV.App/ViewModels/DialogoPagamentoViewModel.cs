using System.Collections.ObjectModel;
using Avalonia.Media.Imaging;
using CommunityToolkit.Mvvm.ComponentModel;
using CommunityToolkit.Mvvm.Input;
using GenesisPDV.App.Servicos;
using GenesisPDV.Core.Comum;
using GenesisPDV.Core.Numeros;
using GenesisPDV.Core.Pessoas;
using GenesisPDV.Core.Vendas;
using GenesisPDV.Data.Repositorios;

namespace GenesisPDV.App.ViewModels;

/// <summary>Linha da lista de formas da tela de pagamento (16.1).</summary>
public sealed partial class LinhaFormaViewModel(int indice, FormaPagamentoInfo forma, string? marca) : ObservableObject
{
    public FormaPagamentoInfo Forma => forma;

    /// <summary>A posição (1 a 9) que o clique na forma escolhe, como o Alt+número.</summary>
    public string Indice => indice.ToString(System.Globalization.CultureInfo.InvariantCulture);

    public string Texto => $"{indice}  {forma.Descricao}" + (marca is null ? string.Empty : $"  ({marca})");

    [ObservableProperty]
    public partial bool Selecionada { get; set; }
}

/// <summary>
/// Tela de pagamento (PDV 16.1, 16.4; Fase 1C, C11a): as formas da loja (espelho, C8b) em ordem — ↑/↓ escolhem —, o
/// valor pré-preenchido com o saldo (0,00 na forma "Sempre zerado"), o troco enquanto se digita (só na forma que dá
/// troco, O23) e várias formas na mesma venda. Enter lança: dinheiro e "outros" direto; cartão abre a maquininha (16.5);
/// PIX, a confirmação manual com o QR estático (16.7); a forma que exige supervisor pede a liberação (31.3). Quitado o
/// total, a venda finaliza sozinha. F5 identifica o cliente; Del remove o último pagamento; Esc volta aos itens mantendo
/// o que foi lançado.
/// </summary>
public sealed partial class DialogoPagamentoViewModel : DialogoViewModel
{
    private DialogoPagamentoViewModel(VendaViewModel venda, IReadOnlyList<FormaPagamentoInfo> formas)
        : base(venda)
    {
        for (var i = 0; i < formas.Count; i++)
        {
            var f = formas[i];
            var marca = Venda.ServicoVenda.PermissaoParaLancar(f) is not null ? "supervisor" : f.Fluxo == FluxoPagamento.Pos ? "maquininha" : null;
            Formas.Add(new LinhaFormaViewModel(i + 1, f, marca));
        }

        Atualizar();
        Selecionar(Formas.FirstOrDefault());
    }

    /// <summary>Abre a tela com as formas da loja (a lista vazia aponta o cadastro).</summary>
    public static async Task<DialogoPagamentoViewModel> CriarAsync(VendaViewModel venda)
    {
        ArgumentNullException.ThrowIfNull(venda);
        return new DialogoPagamentoViewModel(venda, await venda.ServicoVenda.FormasPagamentoAsync());
    }

    private Venda VendaAtual => Venda.ServicoVenda.Atual ?? throw new InvalidOperationException("Sem venda.");

    public override string Titulo => $"Pagamento · Venda {VendaAtual.NumeroExibicao}";

    public ObservableCollection<LinhaFormaViewModel> Formas { get; } = [];

    [ObservableProperty]
    public partial LinhaFormaViewModel? FormaSelecionada { get; set; }

    public FormaPagamentoInfo? Forma => FormaSelecionada?.Forma;

    [ObservableProperty]
    public partial string TotalTexto { get; set; } = string.Empty;

    [ObservableProperty]
    public partial string PagoTexto { get; set; } = string.Empty;

    [ObservableProperty]
    public partial string FaltaTexto { get; set; } = string.Empty;

    [ObservableProperty]
    public partial string TrocoTexto { get; set; } = "0,00";

    [ObservableProperty]
    public partial string LancadosTexto { get; set; } = string.Empty;

    /// <summary>CPF/CNPJ ou cliente da venda (F5), mostrado acima dos lançados.</summary>
    [ObservableProperty]
    public partial string? ClienteTexto { get; set; }

    [ObservableProperty]
    public partial string ValorRecebido { get; set; } = string.Empty;

    [ObservableProperty]
    public partial string RotuloValor { get; set; } = "Valor (R$)";

    /// <summary>
    /// O operador digitou o valor (falso = é o falta que a tela sugeriu): na oferta da forma no dinheiro, só o digitado é o que
    /// o cliente entregou, e o que passa do total novo vira troco (F3-B36).
    /// </summary>
    private bool _valorDigitado;

    partial void OnValorRecebidoChanged(string value)
    {
        _valorDigitado = true;
        PreverTroco();
    }

    private void PreverTroco()
    {
        Erro = null;
        if (VendaAtual.Quitada)
        {
            TrocoTexto = "0,00";
            Erro = MensagemQuitada;
            return;
        }

        string? motivoDoPonto = null;
        if (Forma is not { } forma || !NumeroBr.TentarLerDinheiro(ValorRecebido, out var valor, out motivoDoPonto) || valor <= 0m)
        {
            TrocoTexto = "0,00";
            Erro = motivoDoPonto;
            return;
        }

        try
        {
            TrocoTexto = NumeroBr.Dinheiro(VendaAtual.PreverPagamento(forma, valor).Troco);
        }
        catch (RegraNegocioException e)
        {
            TrocoTexto = "0,00";
            Erro = e.Message;
        }
    }

    /// <summary>A venda voltou a esta tela já paga (32.3; README › decisão 120).</summary>
    public const string MensagemQuitada = "Venda já paga: Enter (ou F10) finaliza. Del remove o último pagamento.";

    private void Selecionar(LinhaFormaViewModel? linha)
    {
        foreach (var l in Formas)
        {
            l.Selecionada = l == linha;
        }

        FormaSelecionada = linha;
        RotuloValor = linha?.Forma.DaTroco == true ? "Valor recebido (R$)" : "Valor (R$)";
        // A baixa interna (F3-B52) vale sempre pelo total, mesmo na forma "Sempre zerado".
        ValorRecebido = NumeroBr.Dinheiro(linha?.Forma is { SempreZeradoNoPdv: true, Fluxo: not FluxoPagamento.BaixaInterna } ? 0m : VendaAtual.Falta);
        _valorDigitado = false;
        PreverTroco();
        if (Formas.Count == 0 && !VendaAtual.Quitada)
        {
            Erro = "Nenhuma forma de pagamento nesta loja: cadastre em ERP › Formas de pagamento e sincronize.";
        }
    }

    [RelayCommand]
    private void MoverForma(string direcao)
    {
        if (Formas.Count == 0)
        {
            return;
        }

        var i = FormaSelecionada is null ? 0 : Formas.IndexOf(FormaSelecionada);
        Selecionar(Formas[direcao == "acima" ? Math.Max(0, i - 1) : Math.Min(Formas.Count - 1, i + 1)]);
    }

    /// <summary>Atalho 1–9 (Alt+número na tela): escolhe a forma pela posição.</summary>
    [RelayCommand]
    private void EscolherForma(string indice)
    {
        if (int.TryParse(indice, out var n) && n >= 1 && n <= Formas.Count)
        {
            Selecionar(Formas[n - 1]);
        }
    }

    public void Atualizar()
    {
        var v = VendaAtual;
        TotalTexto = NumeroBr.Dinheiro(v.Total);
        PagoTexto = NumeroBr.Dinheiro(v.Recebido);
        FaltaTexto = NumeroBr.Dinheiro(v.Falta);
        LancadosTexto = string.Join(Environment.NewLine, v.PagamentosAtivos.Select(p =>
            $"{p.Sequencia}  {p.DescricaoForma,-14} {NumeroBr.Dinheiro(p.ValorRecebido ?? p.Valor),10}" +
            (p.Detalhe.BandeiraNome is { } b ? $"  {b}" : string.Empty)));
        ClienteTexto = v.CpfCnpjNota is { } doc ? $"{(doc.Length == 11 ? "CPF" : "CNPJ")} {doc}" : v.ClienteId is not null ? "Cliente identificado" : null;
    }

    /// <summary>F10 com esta tela aberta: finaliza a venda já paga; com saldo a pagar, não faz nada (o Enter é que lança).</summary>
    public Task FinalizarSeQuitadaAsync() => Executar(async () => await Venda.FinalizarQuitadaAsync());

    protected override async Task AoConfirmarAsync()
    {
        if (await Venda.FinalizarQuitadaAsync())
        {
            return;
        }

        var forma = Forma ?? throw new RegraNegocioException("Escolha a forma de pagamento (↑/↓).");
        if (await SairDoParceladoSemPagamentoAsync())
        {
            // Defesa (F3-B18): o valor na tela era o do parcelado sem o pagamento parcelado; nada vai à maquininha com ele.
            throw new RegraNegocioException("Os preços voltaram aos do F8 (o preço parcelado ficou sem o pagamento parcelado): "
                                            + "confira o valor e confirme de novo.");
        }

        // Com a baixa interna oferecida (F3-B52), o vendedor (no primeiro pagamento que não seja a baixa) e o limite de valor
        // (em todo pagamento que não seja a baixa) vêm aqui, antes da maquininha.
        if (await ConferirAntesDoPrimeiroPagamentoAsync(forma))
        {
            return;
        }

        var valor = LerDinheiro(ValorRecebido, "Informe o valor, por exemplo 50,00.");
        VendaAtual.PreverPagamento(forma, valor);
        // Antes de cobrar (e da oferta): a forma que exige o cliente seria recusada só depois de o cartão passar.
        VendaAtual.ExigirClienteDaForma(forma);
        if (Venda.ServicoVenda.OfertaDaForma(forma) is { } oferta)
        {
            Venda.AbrirDialogo(new DialogoOfertaFormaViewModel(Venda, this, forma, valor, _valorDigitado, oferta));
            return;
        }

        await SeguirAsync(forma, valor);
    }

    /// <summary>
    /// Depois do valor (e da resposta à oferta da forma, F3-B36): a maquininha, o PIX ou o lançamento direto. Com a
    /// <paramref name="oferta"/> aceita, o cartão é à vista e o <paramref name="valor"/> já é o do total com o desconto.
    /// </summary>
    public async Task SeguirAsync(FormaPagamentoInfo forma, decimal valor, OfertaFormaPagamento? oferta = null)
    {
        ArgumentNullException.ThrowIfNull(forma);
        switch (forma.Fluxo)
        {
            case FluxoPagamento.Pos when oferta is not null:
                PassarCartao(forma, valor, parcelas: 1, oferta: oferta);
                return;
            case FluxoPagamento.Pos:
                // As parcelas antes, no crédito que parcela (F3-B18): o preço parcelado muda o valor que o supervisor libera.
                if (DialogoParcelasViewModel.EscolheParcelas(forma) && Venda.PrecoParceladoDisponivel)
                {
                    Venda.AbrirDialogo(new DialogoParcelasViewModel(Venda, this, forma, valor));
                    return;
                }

                PassarCartao(forma, valor);
                return;
            case FluxoPagamento.Vale:
                // O vale (16.11; F3-B46): o código e os 4 dígitos antes de lançar; nunca dá troco.
                Venda.AbrirDialogo(new DialogoValeViewModel(Venda, this, forma, valor));
                return;
            case FluxoPagamento.BaixaInterna:
                // A baixa interna (16.14; F3-B52): o motivo e, sem a permissão, o supervisor; vale pelo total.
                Venda.AbrirDialogo(new DialogoBaixaInternaViewModel(Venda, this, forma));
                return;
            case FluxoPagamento.PixManual:
                var pix = new DialogoPixViewModel(Venda, this, forma, valor, oferta);
                await pix.CarregarAsync();
                Venda.AbrirDialogo(pix);
                return;
            default:
                // Com a oferta aceita, o troco é sobre o total com o desconto, maior que o da tela de pagamento.
                var troco = oferta is null ? VendaAtual.PreverPagamento(forma, valor).Troco : valor - oferta.Falta;
                if (await Venda.ServicoVenda.TrocoMaximoAsync() is { } maximo && troco > maximo)
                {
                    // 16.4: o valor digitado errado (ou o código curto bipado no campo) não fecha a venda com um Enter.
                    Venda.AbrirDialogo(new DialogoTrocoAltoViewModel(Venda, this, valor, troco,
                        () => LancarAsync(forma, valor, null, null, oferta: oferta)));
                    return;
                }

                await LancarAsync(forma, valor, null, null, oferta: oferta);
                return;
        }
    }

    /// <summary>O vendedor já foi perguntado nesta tela (o Esc segue sem ele): não pergunta de novo a cada Enter.</summary>
    private bool _vendedorPerguntado;

    /// <summary>
    /// Com a forma de baixa interna oferecida na loja (F3-B52), o pagamento que não é a baixa confere o que o <c>F10</c>
    /// deixou de conferir: no primeiro, o vendedor (<c>pdv.solicita_vendedor_finalizacao</c>, com a "Força escolha"); em
    /// todos, o limite de valor (o supervisor libera; até o total já liberado, nada é pedido de novo). Devolve <c>true</c>
    /// quando abriu outra tela: a tela de pagamento volta depois, e o Enter lança.
    /// </summary>
    private async Task<bool> ConferirAntesDoPrimeiroPagamentoAsync(FormaPagamentoInfo forma)
    {
        var servico = Venda.ServicoVenda;
        if (!await servico.ConfereLimiteNoPagamentoAsync(forma))
        {
            return false;
        }

        if (!_vendedorPerguntado && await servico.ConfereNoPrimeiroPagamentoAsync(forma) && await servico.VendedorNaFinalizacaoAsync())
        {
            var configuracao = await servico.ConfiguracaoVendedorAsync();
            // Com a "Força escolha", pergunta enquanto faltar; sem ela, uma vez (o Esc segue sem vendedor).
            _vendedorPerguntado = !configuracao.Obrigatorio;
            await Venda.AbrirDialogoVendedorAsync(new DialogoVendedorViewModel(Venda, configuracao, ModoEscolhaVendedor.Finalizacao, VoltarParaLancar));
            return true;
        }

        try
        {
            await servico.ConferirLimiteValorAsync();
        }
        catch (LimiteValorExigeLiberacaoException e)
        {
            Venda.PedirLiberacao(Core.Caixa.PermissoesPdv.ExcederLimiteValor, e.Acao, async concedida =>
            {
                await servico.ConferirLimiteValorAsync(concedida);
                await VoltarParaLancar();
            }, aoDesistir: () =>
            {
                Venda.AbrirDialogo(this);
                Erro = e.Message;
                return Task.CompletedTask;
            });
            return true;
        }

        return false;

        Task VoltarParaLancar()
        {
            Recarregar();
            Venda.AbrirDialogo(this);
            Erro = MensagemConfirmarPagamento;
            return Task.CompletedTask;
        }
    }

    /// <summary>A tela de pagamento de volta depois do vendedor ou do limite (F3-B52): o Enter lança.</summary>
    public const string MensagemConfirmarPagamento = "Confira a forma e o valor e confirme o pagamento (Enter).";

    private static string DescreverForma(FormaPagamentoInfo forma, decimal valor) => $"{forma.Descricao} de R$ {NumeroBr.Dinheiro(valor)}";

    /// <summary>
    /// Vai à maquininha com o valor final. A forma com supervisor (16.2) pede a liberação ANTES dela (0.14.1, README ›
    /// decisão 124), já com as parcelas e o preço parcelado: negada depois, o cartão já estaria cobrado e a venda sem o
    /// pagamento. Negada aqui, o parcelado confirmado sai e a tela de pagamento volta.
    /// </summary>
    /// <param name="valor">O que a maquininha cobra (com a diferença do parcelado ou o desconto da oferta, quando houver).</param>
    public void PassarCartao(
        FormaPagamentoInfo forma, decimal valor, int? parcelas = null, bool parceladoAplicado = false, OfertaFormaPagamento? oferta = null)
    {
        ArgumentNullException.ThrowIfNull(forma);
        if (Venda.ServicoVenda.PermissaoParaLancar(forma) is not { } permissao)
        {
            Abrir(null);
            return;
        }

        Venda.PedirLiberacao(permissao, DescreverForma(forma, valor) + (parcelas is > 1 ? $" em {parcelas}×" : string.Empty), concedida =>
        {
            Abrir(concedida);
            return Task.CompletedTask;
        }, aoDesistir: async () =>
        {
            await SairDoParceladoSemPagamentoAsync();
            Recarregar();
            Venda.AbrirDialogo(this);
        });

        void Abrir(LiberacaoConcedida? liberacao) =>
            Venda.AbrirDialogo(new DialogoPosViewModel(Venda, this, forma, valor, parcelas, parceladoAplicado, liberacao, oferta));
    }

    /// <summary>
    /// Lança na forma, pedindo antes a liberação quando ela exige (PIX manual, forma com supervisor); quitado, finaliza.
    /// Senão volta a esta tela com o saldo novo. O cartão chega com a <paramref name="liberacao"/> já dada, antes da maquininha.
    /// </summary>
    /// <param name="vale">O vale já lido e conferido (<see cref="DialogoValeViewModel"/>), na forma <c>vale</c>.</param>
    public async Task LancarAsync(
        FormaPagamentoInfo forma, decimal valor, DetalhePagamento? detalhe, ConfirmacaoPix? pix, LiberacaoConcedida? liberacao = null,
        OfertaFormaPagamento? oferta = null, ValePreparado? vale = null)
    {
        ArgumentNullException.ThrowIfNull(forma);
        if (liberacao is null && Venda.ServicoVenda.PermissaoParaLancar(forma) is { } permissao)
        {
            // A liberação negada (ou o lançamento recusado depois dela) fecha a tela: o preço parcelado confirmado para este
            // cartão não fica na venda sem o pagamento parcelado (F3-B18).
            Venda.PedirLiberacao(permissao, DescreverForma(forma, valor), concedida => EfetivarAsync(forma, valor, detalhe, pix, concedida, oferta, vale),
                aoDesistir: async () =>
                {
                    await SairDoParceladoSemPagamentoAsync();
                    await Venda.ServicoVenda.DesistirDoValeAsync(vale);
                });
            return;
        }

        await EfetivarAsync(forma, valor, detalhe, pix, liberacao, oferta, vale);
    }

    /// <summary>
    /// Desfaz o preço parcelado confirmado que ficou sem o pagamento parcelado (com a auditoria <c>tipo_preco_alterado</c>) e
    /// relê os valores da tela; devolve se voltou (F3-B18). Fora desse estado não muda nada.
    /// </summary>
    public async Task<bool> SairDoParceladoSemPagamentoAsync()
    {
        if (!await Venda.ServicoVenda.VoltarDoPrecoParceladoAsync())
        {
            return false;
        }

        Recarregar();
        return true;
    }

    private async Task EfetivarAsync(
        FormaPagamentoInfo forma, decimal valor, DetalhePagamento? detalhe, ConfirmacaoPix? pix, LiberacaoConcedida? liberacao, OfertaFormaPagamento? oferta,
        ValePreparado? vale = null)
    {
        ResultadoFinalizacao? finalizacao;
        try
        {
            finalizacao = await Venda.ServicoVenda.LancarPagamentoAsync(forma, valor, detalhe, pix, liberacao, oferta, vale);
        }
        catch (RegraNegocioException e) when (VendaAtual.Quitada)
        {
            // O pagamento entrou e só a finalização foi recusada: esta tela, com o motivo, e não o cartão de novo.
            Recarregar();
            Venda.AbrirDialogo(this);
            Erro = e.Message;
            return;
        }

        if (finalizacao is not null)
        {
            Venda.VendaFinalizada(finalizacao);
            return;
        }

        Recarregar();
        Venda.AbrirDialogo(this);
    }

    /// <summary>Relê o total, o pago e o falta e refaz o valor da forma escolhida (o preço parcelado mudou o total, F3-B18).</summary>
    public void Recarregar()
    {
        Atualizar();
        Selecionar(FormaSelecionada);
        Venda.AtualizarTela();
    }

    /// <summary>F5 na tela de pagamento (14.1): CPF na nota ou cliente; Esc volta aqui.</summary>
    [RelayCommand]
    private void Cliente() => Venda.AbrirDialogo(new DialogoClienteViewModel(Venda, this));

    [RelayCommand]
    private async Task RemoverUltimoPagamento()
    {
        var ultimo = VendaAtual.PagamentosAtivos.LastOrDefault();
        if (ultimo is null)
        {
            return;
        }

        // O pagamento com a promoção da forma sai com ela (F3-B36): os itens da tela mudam também.
        var aviso = await Venda.ServicoVenda.RemoverPagamentoAsync(ultimo.Sequencia);
        Recarregar();
        if (aviso is not null)
        {
            // O crédito de uma troca cujo vale não saiu impresso voltou ao vale (revisão D63 do PR-26).
            Erro = aviso;
        }
    }

    protected override async Task AoCancelarAsync()
    {
        await Venda.ServicoVenda.VoltarParaItensAsync();
        Venda.FecharDialogo();
    }
}

/// <summary>
/// Troco acima do <c>pdv.troco_maximo</c> (PDV 16.4; 0.14.1, README › decisão 119): "Troco de R$ 650,00. Confirma?" só com a
/// tecla S ou o botão. O Enter não confirma, porque o leitor manda Enter no fim do código (32.8); Esc ou N voltam ao valor.
/// </summary>
public sealed partial class DialogoTrocoAltoViewModel(
    VendaViewModel venda, DialogoPagamentoViewModel pagamento, decimal recebido, decimal troco, Func<Task> aoConfirmar) : DialogoViewModel(venda)
{
    public override string Titulo => "Troco alto";

    public string Mensagem => $"Troco de R$ {NumeroBr.Dinheiro(troco)}. Confirma?";

    public string Detalhe => $"Valor recebido digitado: R$ {NumeroBr.Dinheiro(recebido)}. Confira o dinheiro na mão antes de confirmar.";

    /// <summary>S: o operador conferiu; o lançamento segue como sempre.</summary>
    [RelayCommand]
    private Task Sim() => Executar(aoConfirmar);

    /// <summary>Enter (o do leitor, inclusive) não confirma nada.</summary>
    protected override Task AoConfirmarAsync() => Task.CompletedTask;

    protected override Task AoCancelarAsync()
    {
        Venda.AbrirDialogo(pagamento);
        return Task.CompletedTask;
    }
}

/// <summary>
/// As parcelas do crédito que parcela, escolhidas <b>antes</b> de passar o cartão (PDV 11.2; Fase 3, F3-B18; D74; sem TEF):
/// em mais de uma parcela, com item de preço parcelado, a tela mostra "Preço parcelado: total passa de R$ X para R$ Y —
/// [Enter] Confirmar / [Esc] Voltar"; confirmado, a venda vai ao parcelado e a maquininha (16.5) pede o valor novo (o
/// informado mais a diferença do parcelado). Com pagamento eletrônico já aprovado, a troca para o parcelado é recusada. Sem o
/// recurso da onda R3 (F3-B4), o caixa não abre esta tela: as parcelas ficam informativas na maquininha, como antes.
/// </summary>
public sealed partial class DialogoParcelasViewModel(
    VendaViewModel venda, DialogoPagamentoViewModel pagamento, FormaPagamentoInfo forma, decimal valor) : DialogoViewModel(venda)
{
    /// <summary>A forma parcela no caixa: crédito com "Permite parcelar" e mais de uma parcela (16.2).</summary>
    public static bool EscolheParcelas(FormaPagamentoInfo forma)
    {
        ArgumentNullException.ThrowIfNull(forma);
        return forma.TipoForma == "cartao_credito" && forma.PermiteParcelar && forma.ParcelasMaximo > 1;
    }

    public override string Titulo => $"{forma.Descricao} · R$ {NumeroBr.Dinheiro(valor)}";

    public string Instrucao => $"Quantas parcelas? (1 a {forma.ParcelasMaximo}) — escolha antes de passar o cartão.";

    [ObservableProperty]
    public partial string Parcelas { get; set; } = "1";

    /// <summary>A confirmação do preço parcelado; nula enquanto o operador escolhe as parcelas.</summary>
    [ObservableProperty]
    public partial string? Confirmacao { get; set; }

    private int _parcelas;

    protected override async Task AoConfirmarAsync()
    {
        if (Confirmacao is not null)
        {
            try
            {
                await AplicarEPassarCartaoAsync(null);
            }
            catch (LimiteValorExigeLiberacaoException e)
            {
                // O parcelado sobe o total acima do limite de valor da venda (PDV 29.3; F3-B24): o supervisor libera antes da
                // maquininha; negada, volta à tela de pagamento sem o parcelado.
                Venda.PedirLiberacao(Core.Caixa.PermissoesPdv.ExcederLimiteValor, e.Acao, AplicarEPassarCartaoAsync, () =>
                {
                    pagamento.Recarregar();
                    Venda.AbrirDialogo(pagamento);
                    return Task.CompletedTask;
                });
            }

            return;
        }

        var parcelas = int.TryParse(Parcelas, out var p) ? p : 0;
        if (parcelas < 1 || parcelas > forma.ParcelasMaximo)
        {
            throw new RegraNegocioException($"Parcelas: de 1 a {forma.ParcelasMaximo}.");
        }

        _parcelas = parcelas;
        var atual = Venda.ServicoVenda.Atual ?? throw new InvalidOperationException("Sem venda.");
        var previa = parcelas > 1 ? atual.PreverPrecoParcelado() : null;
        if (previa is { Aplica: true })
        {
            if ((atual.MotivoParceladoRecusado ?? atual.MotivoParceladoSemValor(previa, valor)) is { } motivo)
            {
                throw new RegraNegocioException(motivo);
            }

            Confirmacao = $"Preço parcelado: total passa de R$ {NumeroBr.Dinheiro(previa.TotalAntes)} para R$ "
                          + $"{NumeroBr.Dinheiro(previa.TotalDepois)} — [Enter] Confirmar / [Esc] Voltar";
            return;
        }

        pagamento.PassarCartao(forma, valor, parcelas);
    }

    /// <summary>Aplica o preço parcelado confirmado (com a liberação do limite de valor, quando pedida) e segue para a liberação da forma e a maquininha.</summary>
    private async Task AplicarEPassarCartaoAsync(LiberacaoConcedida? liberacaoLimite)
    {
        var aplicado = await Venda.ServicoVenda.AplicarPrecoParceladoAsync(_parcelas, valor, liberacaoLimite);
        pagamento.Recarregar();
        pagamento.PassarCartao(forma, valor + aplicado.Diferenca, _parcelas, aplicado.Aplica);
    }

    protected override Task AoCancelarAsync()
    {
        if (Confirmacao is not null)
        {
            Confirmacao = null;
            return Task.CompletedTask;
        }

        Venda.AbrirDialogo(pagamento);
        return Task.CompletedTask;
    }
}

/// <summary>
/// A oferta da promoção por forma de pagamento (PDV 11.4; F3-Q9, D80; Fase 3, F3-B36), antes da maquininha, do QR ou do
/// lançamento: "Pagar tudo no PIX com 5%: total passa de R$ X para R$ Y". Enter paga a venda inteira na forma com o
/// desconto; S segue com o valor digitado, sem ele; Esc volta à tela de pagamento sem lançar nada (28.3, 32.8).
/// </summary>
/// <param name="valorDigitado">O operador digitou o <paramref name="valor"/>; falso = é o falta que a tela sugeriu.</param>
public sealed partial class DialogoOfertaFormaViewModel(
    VendaViewModel venda, DialogoPagamentoViewModel pagamento, FormaPagamentoInfo forma, decimal valor, bool valorDigitado, OfertaFormaPagamento oferta)
    : DialogoViewModel(venda)
{
    /// <summary>
    /// O que é lançado com a oferta aceita: o falta novo ou, na forma que dá troco, o que o cliente entregou acima dele. O
    /// valor que a tela sugeriu (o falta de antes) não é dinheiro entregue: dá lugar ao novo, sem troco.
    /// </summary>
    private decimal ValorComDesconto => forma.DaTroco && valorDigitado && valor > oferta.Falta ? valor : oferta.Falta;

    public override string Titulo => $"Promoção · {forma.Descricao}";

    public string Texto => $"Pagar tudo em {forma.Descricao}{(oferta.Percentual is { } pct ? $" com {pct.ToString("0.##", NumeroBr.Cultura)}%" : " com desconto")}: total passa de "
                           + $"R$ {NumeroBr.Dinheiro(oferta.TotalAntes)} para R$ {NumeroBr.Dinheiro(oferta.TotalDepois)} (falta R$ {NumeroBr.Dinheiro(oferta.Falta)}).";

    public string Condicao => "O desconto vale só com a venda inteira nesta forma, à vista.";

    /// <summary>O recebido e o troco que o Enter vai lançar, antes de a venda finalizar; nulo na forma que não dá troco.</summary>
    public string? Recebido => !forma.DaTroco ? null
        : ValorComDesconto > oferta.Falta
            ? $"Recebido R$ {NumeroBr.Dinheiro(ValorComDesconto)}: troco de R$ {NumeroBr.Dinheiro(ValorComDesconto - oferta.Falta)}."
            : $"Recebido R$ {NumeroBr.Dinheiro(ValorComDesconto)}, sem troco. Se o cliente entregou mais, volte com Esc e digite o valor recebido.";

    protected override Task AoConfirmarAsync() => pagamento.SeguirAsync(forma, ValorComDesconto, oferta);

    /// <summary>S: lança o valor digitado, sem o desconto; a recusa do lançamento aparece aqui, como no Enter.</summary>
    [RelayCommand]
    private Task SeguirSemDescontoAsync() => Executar(() => pagamento.SeguirAsync(forma, valor));

    protected override Task AoCancelarAsync()
    {
        Venda.AbrirDialogo(pagamento);
        return Task.CompletedTask;
    }
}

/// <summary>
/// Cartão na maquininha (PDV 16.5; O9c do dono): "Passe o cartão na maquininha. Aprovado?" — Enter = sim, com a bandeira
/// obrigatória (o número da lista), o NSU/CV e o código de autorização opcionais e as parcelas no crédito que parcela
/// (informativas); Esc = não, volta ao pagamento. Com as parcelas já escolhidas (<see cref="DialogoParcelasViewModel"/>,
/// F3-B18), elas ficam fixas, e o "não aprovado" com o preço parcelado confirmado volta os preços do F8.
/// </summary>
/// <param name="liberacao">O supervisor que já liberou a forma, antes de o cartão passar (0.14.1, README › decisão 124).</param>
public sealed partial class DialogoPosViewModel(
    VendaViewModel venda, DialogoPagamentoViewModel pagamento, FormaPagamentoInfo forma, decimal valor, int? parcelasEscolhidas = null,
    bool parceladoAplicado = false, LiberacaoConcedida? liberacao = null, OfertaFormaPagamento? oferta = null)
    : DialogoViewModel(venda)
{
    public override string Titulo => $"{forma.Descricao} · R$ {NumeroBr.Dinheiro(valor)}"
                                     + (parcelasEscolhidas is > 1 and var n ? $" em {n}×" : string.Empty)
                                     + (parceladoAplicado ? " (preço parcelado)" : string.Empty);

    public string Instrucao => "Passe o cartão na maquininha. Aprovado? [Enter] Sim  [Esc] Não";

    public string BandeirasTexto { get; } =
        string.Join("   ", RegrasFormaPagamento.Bandeiras.Select(b => $"{b.Codigo} {b.Nome}"));

    /// <summary>O campo das parcelas (informativas) só quando elas não vieram escolhidas antes (F3-B18).</summary>
    public bool Parcela => parcelasEscolhidas is null && DialogoParcelasViewModel.EscolheParcelas(forma);

    [ObservableProperty]
    public partial string Bandeira { get; set; } = string.Empty;

    [ObservableProperty]
    public partial string Nsu { get; set; } = string.Empty;

    [ObservableProperty]
    public partial string Autorizacao { get; set; } = string.Empty;

    [ObservableProperty]
    public partial string Parcelas { get; set; } = (parcelasEscolhidas ?? 1).ToString(System.Globalization.CultureInfo.InvariantCulture);

    protected override Task AoConfirmarAsync()
    {
        var codigo = Bandeira.Trim();
        if (codigo.Length == 1)
        {
            codigo = "0" + codigo;
        }

        var parcelas = int.TryParse(Parcelas, out var p) ? p : 0;
        var detalhe = RegrasFormaPagamento.ValidarPos(forma, codigo, Nsu, Autorizacao, parcelasEscolhidas ?? parcelas);
        return pagamento.LancarAsync(forma, valor, detalhe, null, liberacao, oferta);
    }

    protected override async Task AoCancelarAsync()
    {
        // Não aprovado: o preço parcelado sem o pagamento parcelado sai, e os preços voltam aos do F8 (F3-B18). Vale também
        // na segunda tentativa, com a venda já no parcelado (a prévia não aplicou nada e o parcelado não veio desta tela).
        await pagamento.SairDoParceladoSemPagamentoAsync();
        Venda.AbrirDialogo(pagamento);
    }
}

/// <summary>
/// PIX estático ou manual (PDV 16.7; O9b do dono): o QR com a chave da loja e o valor (gerado offline) — ou só a chave,
/// sem QR — e a confirmação conferida no app/extrato do banco da loja, nunca no celular do cliente: nome de quem pagou e
/// o horário que aparece lá. Com <c>pdv.pix_manual_exige_supervisor</c> (padrão), Enter pede a liberação.
/// </summary>
public sealed partial class DialogoPixViewModel(
    VendaViewModel venda, DialogoPagamentoViewModel pagamento, FormaPagamentoInfo forma, decimal valor, OfertaFormaPagamento? oferta = null)
    : DialogoViewModel(venda)
{
    private PixPreparado? _pix;

    public override string Titulo => $"{forma.Descricao} · R$ {NumeroBr.Dinheiro(_pix?.Valor ?? valor)}";

    public string Instrucao =>
        "Confira o PIX no app ou no extrato do banco da LOJA (nunca no celular do cliente) e informe o nome de quem pagou e o horário.";

    [ObservableProperty]
    public partial Bitmap? Qr { get; set; }

    [ObservableProperty]
    public partial string? CopiaECola { get; set; }

    [ObservableProperty]
    public partial string? ChaveTexto { get; set; }

    [ObservableProperty]
    public partial string PagadorNome { get; set; } = string.Empty;

    [ObservableProperty]
    public partial string Horario { get; set; } = string.Empty;

    public async Task CarregarAsync()
    {
        _pix = await Venda.ServicoVenda.PrepararPixAsync(forma, valor, oferta);
        CopiaECola = _pix.Qrcode;
        Qr = _pix.Qrcode is { } payload ? QrPix.Imagem(payload) : null;
        ChaveTexto = _pix.Chave is { } chave
            ? $"Chave PIX da loja: {chave}" + (_pix.Qrcode is null ? " (forma sem QR: o cliente digita a chave)" : string.Empty)
            : "Loja sem chave PIX cadastrada (ERP › Lojas): confirmação manual pelo extrato.";
        OnPropertyChanged(nameof(Titulo));
    }

    /// <summary>Resultado do F4 (QR impresso ou o aviso da impressora).</summary>
    [ObservableProperty]
    public partial string? AvisoImpressao { get; set; }

    /// <summary>F4 (I4): o QR da cobrança na impressora, para o cliente ler do papel; a tela segue esperando a confirmação.</summary>
    [RelayCommand]
    private async Task ImprimirQrAsync()
    {
        if (_pix is not { } pix)
        {
            return;
        }

        try
        {
            Erro = null;
            AvisoImpressao = await Venda.ServicoVenda.ImprimirCobrancaPixAsync(pix) ?? "QR do PIX enviado à impressora.";
        }
        catch (RegraNegocioException e)
        {
            Erro = e.Message;
        }
    }

    protected override Task AoConfirmarAsync()
    {
        var pix = _pix ?? throw new InvalidOperationException("PIX não preparado.");
        var servico = Venda.ServicoVenda;
        var quando = RegrasFormaPagamento.HorarioDoBanco(Horario, servico.Agora, servico.Fuso);
        var (nome, pagaEm) = RegrasFormaPagamento.ValidarPix(PagadorNome, quando, servico.Agora, servico.Atual?.IniciadaEm);
        return pagamento.LancarAsync(forma, pix.Valor, null, new ConfirmacaoPix(nome, pagaEm, pix.Qrcode ?? string.Empty, pix.Txid), oferta: oferta);
    }

    protected override Task AoCancelarAsync()
    {
        Venda.AbrirDialogo(pagamento);
        return Task.CompletedTask;
    }
}

/// <summary>
/// A baixa interna (avaria, consumo na loja; PDV 16.14; F3-B52): a forma <c>consumo_interno</c> pelo total da venda, sem
/// troco nem gaveta, com o motivo (3 a 255 caracteres, em <c>vendas.observacao</c>). Quem não tem
/// <c>pdv.pagamento.consumo_interno</c> pede o supervisor (PIN e motivo da liberação); quem tem lança, mas informa o motivo
/// da baixa do mesmo jeito. As recusas (desconto ou acréscimo manual, cascos emprestados, trazidos ou descontados) aparecem
/// ao abrir. Enter lança e finaliza (o comprovante da baixa sai); Esc volta ao pagamento.
/// </summary>
public sealed partial class DialogoBaixaInternaViewModel : DialogoViewModel
{
    private readonly DialogoPagamentoViewModel _pagamento;
    private readonly FormaPagamentoInfo _forma;

    public DialogoBaixaInternaViewModel(VendaViewModel venda, DialogoPagamentoViewModel pagamento, FormaPagamentoInfo forma)
        : base(venda)
    {
        _pagamento = pagamento;
        _forma = forma;
        Erro = VendaAtual.MotivoBaixaInternaRecusada();
    }

    private Venda VendaAtual => Venda.ServicoVenda.Atual ?? throw new InvalidOperationException("Sem venda.");

    public override string Titulo => $"Baixa interna · {_forma.Descricao}";

    public string Instrucao =>
        "A baixa interna tira os itens do estoque pelo custo, sem dinheiro e fora das vendas (não entra no fechamento). " +
        $"Informe o motivo, de {Core.Vendas.Venda.MotivoBaixaInternaMinimo} a {Core.Vendas.Venda.MotivoBaixaInternaMaximo} caracteres.";

    /// <summary>O valor de venda dos itens (o total), só para conferência: a nuvem dá a saída pelo custo.</summary>
    public string TotalTexto => $"Valor de venda dos itens: R$ {NumeroBr.Dinheiro(VendaAtual.Falta)}";

    /// <summary>"Liberação do supervisor" quando o operador não tem a permissão (ou a forma pede senha).</summary>
    public string? AvisoLiberacao => Venda.ServicoVenda.PermissaoParaLancar(_forma) is null ? null : "Pede a liberação do supervisor (PIN).";

    [ObservableProperty]
    public partial string Motivo { get; set; } = string.Empty;

    protected override Task AoConfirmarAsync()
    {
        var motivo = Core.Vendas.Venda.ValidarMotivoBaixaInterna(Motivo);
        if (VendaAtual.MotivoBaixaInternaRecusada() is { } recusa)
        {
            throw new RegraNegocioException(recusa);
        }

        if (Venda.ServicoVenda.PermissaoParaLancar(_forma) is not { } permissao)
        {
            return EfetivarAsync(motivo, null);
        }

        Venda.PedirLiberacao(permissao, $"Baixa interna ({_forma.Descricao}) de R$ {NumeroBr.Dinheiro(VendaAtual.Falta)}: {motivo}",
            concedida => EfetivarAsync(motivo, concedida),
            aoDesistir: () =>
            {
                Venda.AbrirDialogo(this);
                return Task.CompletedTask;
            });
        return Task.CompletedTask;
    }

    private async Task EfetivarAsync(string motivo, LiberacaoConcedida? liberacao)
    {
        ResultadoFinalizacao finalizacao;
        try
        {
            finalizacao = await Venda.ServicoVenda.LancarBaixaInternaAsync(_forma, motivo, liberacao);
        }
        catch (RegraNegocioException e) when (VendaAtual.Quitada)
        {
            // A baixa entrou e só a finalização foi recusada: a tela de pagamento, com o motivo (o Del tira a baixa).
            _pagamento.Recarregar();
            Venda.AbrirDialogo(_pagamento);
            _pagamento.Erro = e.Message;
            return;
        }

        Venda.VendaFinalizada(finalizacao);
    }

    protected override Task AoCancelarAsync()
    {
        Venda.AbrirDialogo(_pagamento);
        return Task.CompletedTask;
    }
}

/// <summary>
/// O vale como pagamento (PDV 16.11; F3-B46): o código <c>VC…</c> (o leitor ou digitado) e os 4 dígitos de conferência.
/// Enter confere e lança (<see cref="ServicoVenda.PrepararValeAsync"/>): o vale vencido sem <c>pdv.troca.fora_prazo</c> pede
/// antes a liberação do supervisor. F6 tira o bloqueio dos 5 erros (quem tem <c>pdv.troca.realizar</c>, D227). Esc volta ao
/// pagamento e libera a reserva online já feita.
/// </summary>
public sealed partial class DialogoValeViewModel(
    VendaViewModel venda, DialogoPagamentoViewModel pagamento, FormaPagamentoInfo forma, decimal valor) : DialogoViewModel(venda)
{
    private ValePreparado? _preparado;

    public override string Titulo => $"{forma.Descricao} · R$ {NumeroBr.Dinheiro(valor)}";

    public string Instrucao =>
        "Leia o código de barras do vale (VC…) e digite os 4 dígitos de conferência impressos nele. O vale não dá troco: o que sobrar fica no vale.";

    /// <summary>O vale da troca imediata (F3-B47) já vem no código: o caixa manda os dígitos que ele mesmo gerou.</summary>
    [ObservableProperty]
    public partial string CodigoVale { get; set; } = venda.ServicoVenda.CreditoTrocaPendente is { } credito
                                                     && venda.ServicoVenda.Atual?.PagamentosEmVale.Any(p => p.ValeId == credito.ValeId) != true
        ? credito.Codigo
        : string.Empty;

    [ObservableProperty]
    public partial string Digitos { get; set; } = string.Empty;

    protected override async Task AoConfirmarAsync()
    {
        var servico = Venda.ServicoVenda;
        await servico.DesistirDoValeAsync(_preparado);
        _preparado = null;
        var preparado = await servico.PrepararValeAsync(forma, CodigoVale, Digitos, valor);
        _preparado = preparado;
        var permissao = servico.PermissaoParaLancar(forma) ?? servico.PermissaoDoVale(preparado);
        // O valor do preparado: o pedido, ou o saldo do vale quando o pedido passava dele (o pagamento lançado aparece na lista).
        if (permissao is null)
        {
            await pagamento.LancarAsync(forma, preparado.Valor, null, null, vale: preparado);
            return;
        }

        var acao = $"Vale {preparado.Vale.Codigo} de R$ {NumeroBr.Dinheiro(preparado.Valor)}"
                   + (preparado.Vencido ? $" (vencido em {preparado.Vale.Validade.ToString("dd/MM/yyyy", NumeroBr.Cultura)})" : string.Empty);
        Venda.PedirLiberacao(permissao, acao, concedida => pagamento.LancarAsync(forma, preparado.Valor, null, null, concedida, vale: preparado),
            aoDesistir: async () =>
            {
                await servico.DesistirDoValeAsync(preparado);
                Venda.AbrirDialogo(pagamento);
            });
    }

    /// <summary>F6: tira o bloqueio dos 5 erros deste vale neste caixa (D227): o operador com a permissão de troca, ou o supervisor.</summary>
    [RelayCommand]
    private Task LiberarBloqueio() => Executar(async () =>
    {
        var servico = Venda.ServicoVenda;
        var operador = Venda.Sessao.Operador ?? throw new InvalidOperationException("Nenhum operador logado.");
        if (operador.Tem(Core.Caixa.PermissoesPdv.TrocaRealizar))
        {
            await servico.LiberarValeBloqueadoAsync(CodigoVale, null);
            Erro = null;
            return;
        }

        var lido = CodigoVale;
        Venda.PedirLiberacao(Core.Caixa.PermissoesPdv.TrocaRealizar, "Desbloquear o vale neste caixa", async concedida =>
        {
            await servico.LiberarValeBloqueadoAsync(lido, concedida);
            Venda.AbrirDialogo(this);
        }, aoDesistir: () =>
        {
            Venda.AbrirDialogo(this);
            return Task.CompletedTask;
        });
    });

    protected override async Task AoCancelarAsync()
    {
        await Venda.ServicoVenda.DesistirDoValeAsync(_preparado);
        Venda.AbrirDialogo(pagamento);
    }
}

/// <summary>
/// F5 Cliente (PDV 14.1, 14.2; O8 do dono): opcional e só quando o cliente pede — o fluxo padrão não pergunta nada.
/// CPF/CNPJ na nota (dígitos conferidos; se for de um cliente ativo do espelho, a venda leva também o cliente) ou a
/// busca de cliente cadastrado (nome, apelido, CPF/CNPJ ou código; inativos não são escolhidos). Ctrl+Del tira a
/// identificação. Ins abre o "Novo cliente", o cadastro rápido (14.3; F3-B38; <see cref="DialogoNovoClienteViewModel"/>).
/// </summary>
public sealed partial class DialogoClienteViewModel(VendaViewModel venda, DialogoViewModel? voltarPara) : DialogoViewModel(venda)
{
    public override string Titulo => "Cliente da venda";

    /// <summary>A tela de pagamento de onde o F5 veio (o cadastro rápido volta para ela ao terminar).</summary>
    internal DialogoViewModel? VoltarPara => voltarPara;

    public ObservableCollection<ClienteLocal> Resultados { get; } = [];

    [ObservableProperty]
    public partial string Documento { get; set; } = string.Empty;

    [ObservableProperty]
    public partial string Nome { get; set; } = string.Empty;

    [ObservableProperty]
    public partial string Busca { get; set; } = string.Empty;

    [ObservableProperty]
    public partial ClienteLocal? Selecionado { get; set; }

    partial void OnBuscaChanged(string value) => _ = AtualizarAsync();

    public async Task AtualizarAsync()
    {
        var lista = await Venda.ServicoVenda.BuscarClientesAsync(Busca);
        Resultados.Clear();
        foreach (var c in lista)
        {
            Resultados.Add(c);
        }

        Selecionado = Resultados.FirstOrDefault(c => c.Ativa);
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

    protected override async Task AoConfirmarAsync()
    {
        string mensagem;
        if (!string.IsNullOrWhiteSpace(Documento))
        {
            var vinculado = await Venda.ServicoVenda.IdentificarDocumentoAsync(Documento, Nome);
            mensagem = vinculado is null ? "CPF/CNPJ na nota." : $"Cliente {vinculado.Nome} na venda.";
        }
        else if (Selecionado is { } cliente && !string.IsNullOrWhiteSpace(Busca))
        {
            await Venda.ServicoVenda.EscolherClienteAsync(cliente);
            mensagem = $"Cliente {cliente.Nome} na venda.";
        }
        else
        {
            throw new RegraNegocioException("Digite o CPF/CNPJ ou busque o cliente pelo nome ou código.");
        }

        Voltar(mensagem);
    }

    [RelayCommand]
    private async Task Remover()
    {
        await Venda.ServicoVenda.RemoverClienteAsync();
        Voltar("Identificação do cliente removida.");
    }

    /// <summary>
    /// Ins Novo cliente (PDV 14.3; F3-B38): só com a nuvem que aplica o <c>pessoa.criada_no_caixa</c> (o recurso do
    /// handshake; senão o aviso, e o diálogo fica). Sem <c>pdv.cliente.cadastro_rapido</c>, o supervisor libera antes. O
    /// CPF/CNPJ e o nome já digitados aqui entram no cadastro.
    /// </summary>
    [RelayCommand]
    private Task NovoCliente() => Executar(async () =>
    {
        if (!await Venda.ServicoVenda.CadastroRapidoDisponivelAsync())
        {
            throw new RegraNegocioException(ServicoVenda.MensagemCadastroIndisponivel);
        }

        if (Venda.Sessao.Operador?.Tem(Core.Caixa.PermissoesPdv.CadastroRapidoCliente) == true)
        {
            Venda.AbrirDialogo(new DialogoNovoClienteViewModel(Venda, this, null) { Documento = Documento, Nome = Nome });
            return;
        }

        var (documento, nome) = (Documento, Nome);
        Venda.PedirLiberacao(Core.Caixa.PermissoesPdv.CadastroRapidoCliente, "Cadastrar cliente no caixa", concedida =>
        {
            Venda.AbrirDialogo(new DialogoNovoClienteViewModel(Venda, this, concedida) { Documento = documento, Nome = nome });
            return Task.CompletedTask;
        }, () =>
        {
            Venda.AbrirDialogo(this);
            return Task.CompletedTask;
        });
    });

    private void Voltar(string mensagem)
    {
        if (voltarPara is DialogoPagamentoViewModel pagamento)
        {
            pagamento.Atualizar();
            Venda.AbrirDialogo(pagamento);
            return;
        }

        Venda.FecharDialogo(mensagem: mensagem);
    }

    protected override Task AoCancelarAsync()
    {
        if (voltarPara is not null)
        {
            Venda.AbrirDialogo(voltarPara);
            return Task.CompletedTask;
        }

        Venda.FecharDialogo();
        return Task.CompletedTask;
    }
}

/// <summary>
/// F5 › Ins Novo cliente, o cadastro rápido no caixa (PDV 14.3; MD 4.4.9; Fase 3, F3-B38; README › decisão 129): pessoa
/// física ou jurídica (F2 alterna), nome, o documento obrigatório (CPF da física, D82; CNPJ da jurídica, D207), telefone,
/// e-mail, nascimento e o endereço (opcional, todo ou nada). Enter grava a linha de <c>pessoas_locais</c> e o
/// <c>pessoa.criada_no_caixa</c> num commit e põe o cliente na venda. Documento que já existe (no espelho ou num cadastro
/// anterior deste caixa): nada é gravado, o diálogo mostra o cliente achado e o Enter seguinte o usa (o inativo, não: o
/// aviso diz para reativar pelo ERP ou usar só o CPF na nota). Esc volta ao F5.
/// </summary>
public sealed partial class DialogoNovoClienteViewModel(VendaViewModel venda, DialogoClienteViewModel cliente, LiberacaoConcedida? liberacao)
    : DialogoViewModel(venda)
{
    public override string Titulo => "Novo cliente";

    [ObservableProperty]
    [NotifyPropertyChangedFor(nameof(TipoTexto), nameof(RotuloDocumento))]
    public partial bool PessoaJuridica { get; set; }

    [ObservableProperty]
    public partial string Nome { get; set; } = string.Empty;

    [ObservableProperty]
    public partial string Documento { get; set; } = string.Empty;

    [ObservableProperty]
    public partial string Telefone { get; set; } = string.Empty;

    [ObservableProperty]
    public partial string Email { get; set; } = string.Empty;

    [ObservableProperty]
    public partial string Nascimento { get; set; } = string.Empty;

    [ObservableProperty]
    public partial string Cep { get; set; } = string.Empty;

    [ObservableProperty]
    public partial string Logradouro { get; set; } = string.Empty;

    [ObservableProperty]
    public partial string Numero { get; set; } = string.Empty;

    [ObservableProperty]
    public partial string Complemento { get; set; } = string.Empty;

    [ObservableProperty]
    public partial string Bairro { get; set; } = string.Empty;

    [ObservableProperty]
    public partial string Cidade { get; set; } = string.Empty;

    [ObservableProperty]
    public partial string Uf { get; set; } = string.Empty;

    /// <summary>O cliente que já tem o documento digitado (14.3): o Enter o usa em vez de cadastrar de novo.</summary>
    [ObservableProperty]
    [NotifyPropertyChangedFor(nameof(TextoExistente))]
    public partial ClienteLocal? Existente { get; set; }

    public string TipoTexto => PessoaJuridica ? "Pessoa jurídica" : "Pessoa física";

    public string RotuloDocumento => PessoaJuridica ? "CNPJ (obrigatório)" : "CPF (obrigatório)";

    /// <summary>
    /// O aviso do documento repetido: o achado ativo o Enter usa; o inativo não pode ser escolhido (nem cadastrado de novo,
    /// o documento é único), então o aviso não oferece o Enter e diz o caminho (reativar no ERP, ou só o CPF na nota).
    /// </summary>
    public string? TextoExistente => Existente switch
    {
        null => null,
        { Ativa: false } c =>
            $"Já cadastrado, mas inativo: {c.Nome} (código {c.Codigo}). Reative pelo ERP › Pessoas, ou use só o CPF/CNPJ na nota (Esc volta ao F5).",
        var c => $"Já cadastrado: {c.Nome} ({(c.CadastroLocal ? "cadastrado neste caixa" : $"código {c.Codigo}")}). [Enter] usa este cliente.",
    };

    /// <summary>O documento mudou: o cliente achado com o anterior não vale mais.</summary>
    partial void OnDocumentoChanged(string value) => Existente = null;

    /// <summary>F2 alterna física e jurídica (o documento exigido muda junto).</summary>
    [RelayCommand]
    private void AlternarTipo()
    {
        PessoaJuridica = !PessoaJuridica;
        Existente = null;
    }

    protected override async Task AoConfirmarAsync()
    {
        if (Existente is { Ativa: false })
        {
            // O inativo não é escolhido (EscolherClienteAsync recusaria) nem cadastrado de novo: o aviso fica.
            Erro = TextoExistente;
            return;
        }

        if (Existente is { } achado)
        {
            await Venda.ServicoVenda.EscolherClienteAsync(achado);
            Voltar($"Cliente {achado.Nome} na venda.");
            return;
        }

        var dados = new DadosNovoCliente(
            PessoaJuridica ? TipoPessoa.Juridica : TipoPessoa.Fisica, Nome, Documento, Telefone, Email, Nascimento,
            new EnderecoNovoCliente(Cep, Logradouro, Numero, Complemento, Bairro, Cidade, Uf));
        var resultado = await Venda.ServicoVenda.CadastrarClienteAsync(dados, liberacao);
        if (resultado.JaExistia)
        {
            Existente = resultado.Cliente;
            Erro = TextoExistente;
            return;
        }

        Voltar($"Cliente {resultado.Cliente.Nome} cadastrado e na venda.");
    }

    private void Voltar(string mensagem)
    {
        if (cliente.VoltarPara is DialogoPagamentoViewModel pagamento)
        {
            pagamento.Atualizar();
            Venda.AbrirDialogo(pagamento);
            return;
        }

        Venda.FecharDialogo(mensagem: mensagem);
    }

    protected override Task AoCancelarAsync()
    {
        Venda.AbrirDialogo(cliente);
        return Task.CompletedTask;
    }
}
