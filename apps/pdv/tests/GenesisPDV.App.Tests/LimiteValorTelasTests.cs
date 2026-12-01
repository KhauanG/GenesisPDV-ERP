using System.Text.Json.Nodes;
using Avalonia.Headless.XUnit;
using Avalonia.Input;
using Avalonia.Input.Raw;
using GenesisPDV.App.Servicos;
using GenesisPDV.App.ViewModels;
using GenesisPDV.Core.Caixa;
using GenesisPDV.Core.Comum;
using GenesisPDV.Core.Vendas;
using GenesisPDV.Data;
using GenesisPDV.Data.Entidades;
using GenesisPDV.Data.Repositorios;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace GenesisPDV.App.Tests;

/// <summary>
/// "Limite de Valor de Vendas PDV" no caixa (PDV 29.3, 29.4; D15 = F3-Q27 (A); Fase 3, F3-B24), só pelo teclado: no
/// <c>F10</c>, o total igual ao limite passa e um centavo acima pede o supervisor (a MARIA da demonstração não tem
/// <c>pdv.venda.exceder_limite_valor</c>); a venda sobe com a liberação <c>limite_valor</c>; negada, a venda fica na tela;
/// o operador com a permissão segue sem PIN (a auditoria registra); o preço parcelado que passa do limite pede antes da
/// maquininha; nulo, zero e sem o recurso da onda R3, sem limite. A venda relida do banco (a operação recusada, a suspensa
/// recuperada, a volta de uma queda) fica liberada só até o total que o supervisor liberou, nunca até o total gravado.
/// </summary>
public class LimiteValorTelasTests
{
    private static readonly Guid Lata = Guid.Parse("019a0001-0000-7000-8000-000000000440");
    private static readonly Guid Agua = Guid.Parse("019a0001-0000-7000-8000-000000000441");
    private static readonly Guid Credito = Guid.Parse("019a0004-0000-7000-8000-000000000140");
    private static readonly Guid Un = Guid.Parse("019a0006-0000-7000-8000-000000000001");
    private static readonly Guid ConfigLimite = Guid.Parse("019a0007-0000-7000-8000-0000000000f4");

    private static long _versaoConfig;

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static PdvDbContext Banco(AmbienteUi pdv) => pdv.Servicos.GetRequiredService<FabricaPdvDb>().CreateDbContext();

    /// <summary>A linha da loja de <c>pdv.limite_valor_venda</c> (sempre o mesmo id, com a versão subindo, como o pull).</summary>
    private static Task LimiteAsync(AmbienteUi pdv, string valorJson)
    {
        var agora = DateTimeOffset.UtcNow;
        return pdv.Servicos.GetRequiredService<RepositorioEspelhos>().GravarAsync(
            [
                new ConfiguracaoRegistro
                {
                    Id = ConfigLimite, Escopo = "loja", LojaId = CatalogoDemonstracao.LojaDemonstracao, Chave = ChavesConfiguracao.LimiteValorVenda,
                    Valor = valorJson, CriadoEm = agora, AtualizadoEm = agora, Versao = Interlocked.Increment(ref _versaoConfig),
                },
            ],
            Ct);
    }

    /// <summary>"CERV TESTE LT 350ML" 3,49 com o parcelado a 3,69, "ÁGUA TESTE 500ML" 2,50 e o crédito em até 6×.</summary>
    private static Task CadastrarParceladoAsync(AmbienteUi pdv)
    {
        var agora = DateTimeOffset.UtcNow;
        LinhaEspelho[] linhas =
        [
            new ProdutoRegistro
            {
                Id = Lata, Codigo = 440, CodigoInterno = "0440", Nome = "CERV TESTE LT 350ML", UnidadeId = Un, PrecoVenda = 3.49m,
                PrecoParcelado = 3.69m,
            },
            new ProdutoRegistro { Id = Agua, Codigo = 441, CodigoInterno = "0441", Nome = "ÁGUA TESTE 500ML", UnidadeId = Un, PrecoVenda = 2.50m },
            new FormaPagamentoRegistro
            {
                Id = Credito, Descricao = "Cartão de crédito", Ordem = 2, TipoForma = "cartao_credito", MeioPagamentoFiscal = "03",
                Integracao = "pos_externo", PermiteParcelar = true, ParcelasMaximo = 6,
            },
            new FormaPagamentoLojaRegistro { Id = Guid.CreateVersion7(), FormaPagamentoId = Credito },
        ];
        foreach (var linha in linhas)
        {
            linha.CriadoEm = linha.AtualizadoEm = agora;
            linha.Versao = 1;
        }

        return pdv.Servicos.GetRequiredService<RepositorioEspelhos>().GravarAsync(linhas, Ct);
    }

    private static async Task<List<LogAuditoriaLocal>> AuditoriaAsync(AmbienteUi pdv, string acao)
    {
        await using var db = Banco(pdv);
        return await db.LogAuditoriaLocal.AsNoTracking().Where(l => l.Acao == acao).ToListAsync(Ct);
    }

    private static void LiberarComoCarlos(DialogoLiberacaoViewModel liberacao, string motivo)
    {
        liberacao.Pedido.Usuario = "2";
        liberacao.Pedido.Pin = "4321";
        liberacao.Pedido.Motivo = motivo;
    }

    private static async Task<JsonArray> LiberacoesDaVendaAsync(AmbienteUi pdv)
    {
        await using var banco = Banco(pdv);
        var evento = await banco.EventosSaida.AsNoTracking().SingleAsync(e => e.Tipo == "venda.finalizada", Ct);
        return JsonNode.Parse(evento.Payload)!["liberacoes"]!.AsArray();
    }

    [AvaloniaFact]
    public async Task F10_igual_ao_limite_passa_um_centavo_acima_pede_o_supervisor_e_a_venda_sobe_com_a_liberacao()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        var venda = await pdv.AtivarDemonstracaoELogarAsync();
        Assert.False(pdv.Servicos.GetRequiredService<SessaoTerminal>().Operador!.Tem(PermissoesPdv.ExcederLimiteValor));
        await LimiteAsync(pdv, "\"12.90\"");

        // GELO 12,90 = o limite: vai direto ao pagamento.
        await pdv.EntrarCodigoAsync("0044");
        pdv.Tecla(Key.F10);
        await pdv.EsperarFocoAsync("CampoValorRecebido");
        Assert.IsType<DialogoPagamentoViewModel>(venda.Dialogo);
        pdv.Tecla(Key.Escape);
        await pdv.EsperarAsync(() => venda.Dialogo is null, "de volta aos itens");

        // Com o acréscimo de 2 centavos no total, ele passa um centavo do limite (o limite vale pelo total da venda).
        await LimiteAsync(pdv, "\"12.91\"");
        var servico = pdv.Servicos.GetRequiredService<ServicoVenda>();
        await servico.AcrescimoAsync(Desconto.LerAcrescimo("0,02"), ct: Ct);
        venda.AtualizarTela();
        Assert.Equal("12,92", pdv.Texto("TextoTotal"));
        pdv.Tecla(Key.F10);
        await pdv.EsperarFocoAsync("CampoSupervisor");
        var liberacao = Assert.IsType<DialogoLiberacaoViewModel>(venda.Dialogo);
        Assert.Equal(PermissoesPdv.ExcederLimiteValor, liberacao.Pedido.Permissao);
        Assert.Contains("R$ 12,92 (limite R$ 12,91)", liberacao.Pedido.Titulo, StringComparison.Ordinal);
        Assert.Contains("acima do limite de valor", venda.Mensagem, StringComparison.Ordinal);

        // Negada (Esc): a venda continua na tela, em andamento, sem nada gravado.
        pdv.Tecla(Key.Escape);
        await pdv.EsperarAsync(() => venda.Dialogo is null, "liberação negada");
        Assert.Equal(StatusVenda.EmAndamento, servico.Atual!.Status);
        Assert.Empty(servico.Atual.Liberacoes);
        Assert.Empty(await AuditoriaAsync(pdv, "limite_valor_liberado"));

        // De novo, liberada pelo CARLOS: o pagamento abre e a venda finaliza com a liberação `limite_valor`.
        pdv.Tecla(Key.F10);
        await pdv.EsperarFocoAsync("CampoSupervisor");
        LiberarComoCarlos(Assert.IsType<DialogoLiberacaoViewModel>(venda.Dialogo), "Cliente conhecido");
        pdv.Tecla(Key.Enter);
        await pdv.EsperarFocoAsync("CampoValorRecebido");
        var liberado = Assert.Single(await AuditoriaAsync(pdv, "limite_valor_liberado"));
        Assert.Equal(("Cliente conhecido", ServicoVenda.LocalizacaoLimiteValor), (liberado.Motivo, liberado.Localizacao));
        Assert.NotNull(liberado.AutorizadoPorId);
        Assert.Equal("12.92", JsonNode.Parse(liberado.Depois!)!["total"]!.GetValue<string>());
        Assert.Equal("12.91", JsonNode.Parse(liberado.Depois!)!["limite_valor_venda"]!.GetValue<string>());
        Assert.Single(await AuditoriaAsync(pdv, "liberacao"));
        pdv.Captura("97-limite-valor-liberado");

        // Esc e F10 de novo com o mesmo total: já liberada, não pede outra vez.
        pdv.Tecla(Key.Escape);
        await pdv.EsperarAsync(() => venda.Dialogo is null, "de volta aos itens");
        pdv.Tecla(Key.F10);
        await pdv.EsperarFocoAsync("CampoValorRecebido");
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => venda.CaixaLivre && venda.Dialogo is null, "venda finalizada");

        var linha = Assert.Single(await LiberacoesDaVendaAsync(pdv));
        Assert.Equal("limite_valor", linha!["acao"]!.GetValue<string>());
        Assert.Null(linha["item_venda_id"]);
        Assert.Null(linha["valor_pct"]);
        Assert.Single(await AuditoriaAsync(pdv, "limite_valor_liberado"));
    }

    [AvaloniaFact]
    public async Task Item_novo_acima_do_total_liberado_pede_de_novo()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        var venda = await pdv.AtivarDemonstracaoELogarAsync();
        await LimiteAsync(pdv, "\"10.00\"");
        await pdv.EntrarCodigoAsync("0044");
        pdv.Tecla(Key.F10);
        await pdv.EsperarFocoAsync("CampoSupervisor");
        LiberarComoCarlos(Assert.IsType<DialogoLiberacaoViewModel>(venda.Dialogo), "Pedido do bar");
        pdv.Tecla(Key.Enter);
        await pdv.EsperarFocoAsync("CampoValorRecebido");
        pdv.Tecla(Key.Escape);
        await pdv.EsperarAsync(() => venda.Dialogo is null, "de volta aos itens");

        await pdv.EntrarCodigoAsync("0123");
        pdv.Tecla(Key.F10);
        await pdv.EsperarFocoAsync("CampoSupervisor");
        Assert.Contains("R$ 16,39", Assert.IsType<DialogoLiberacaoViewModel>(venda.Dialogo).Pedido.Titulo, StringComparison.Ordinal);
    }

    [AvaloniaFact]
    public async Task Venda_relida_do_banco_fica_liberada_so_ate_o_total_liberado_e_o_item_novo_pede_de_novo()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        var venda = await pdv.AtivarDemonstracaoELogarAsync();
        var servico = pdv.Servicos.GetRequiredService<ServicoVenda>();
        await LimiteAsync(pdv, "\"10.00\"");
        await pdv.EntrarCodigoAsync("0044");
        pdv.Tecla(Key.F10);
        await pdv.EsperarFocoAsync("CampoSupervisor");
        LiberarComoCarlos(Assert.IsType<DialogoLiberacaoViewModel>(venda.Dialogo), "Pedido do bar");
        pdv.Tecla(Key.Enter);
        await pdv.EsperarFocoAsync("CampoValorRecebido");
        pdv.Tecla(Key.Escape);
        await pdv.EsperarAsync(() => venda.Dialogo is null, "de volta aos itens");

        // Uma operação recusada relê a venda do banco (a volta ao gravado): continua liberada até os R$ 12,90 do CARLOS.
        await Assert.ThrowsAsync<RegraNegocioException>(() => servico.VoltarParaItensAsync(Ct));
        Assert.Equal(12.90m, servico.Atual!.LimiteValorLiberadoAte);
        pdv.Tecla(Key.F10);
        await pdv.EsperarFocoAsync("CampoValorRecebido");
        pdv.Tecla(Key.Escape);
        await pdv.EsperarAsync(() => venda.Dialogo is null, "de volta aos itens de novo");

        // O item incluído depois da liberação é gravado sem passar pelo limite; suspensa e recuperada, a venda de R$ 16,39
        // continua liberada só até os R$ 12,90, e o F10 pede o supervisor de novo (D15; D138).
        await pdv.EntrarCodigoAsync("0123");
        var id = servico.Atual!.Id;
        pdv.Tecla(Key.Space, RawInputModifiers.Control);
        await pdv.EsperarAsync(() => venda.CaixaLivre && venda.Dialogo is null, "venda suspensa");
        await servico.RecuperarSuspensaAsync(id, ct: Ct);
        venda.AtualizarTela();
        Assert.Equal((16.39m, 12.90m), (servico.Atual!.Total, servico.Atual.LimiteValorLiberadoAte));
        pdv.Tecla(Key.F10);
        await pdv.EsperarFocoAsync("CampoSupervisor");
        Assert.Contains("R$ 16,39", Assert.IsType<DialogoLiberacaoViewModel>(venda.Dialogo).Pedido.Titulo, StringComparison.Ordinal);
        Assert.Single(await AuditoriaAsync(pdv, "limite_valor_liberado"));

        // Liberada de novo, a auditoria do total novo também; a relida fica liberada até ele.
        LiberarComoCarlos(Assert.IsType<DialogoLiberacaoViewModel>(venda.Dialogo), "Pedido maior");
        pdv.Tecla(Key.Enter);
        await pdv.EsperarFocoAsync("CampoValorRecebido");
        Assert.Equal(2, (await AuditoriaAsync(pdv, "limite_valor_liberado")).Count);
        Assert.Equal(16.39m, (await pdv.Servicos.GetRequiredService<RepositorioVendas>().ObterAsync(id, Ct))!.LimiteValorLiberadoAte);
    }

    [AvaloniaFact]
    public async Task Venda_que_ja_estava_no_pagamento_passa_pelo_limite_ao_reabrir_o_pagamento_pelo_F10()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        var venda = await pdv.AtivarDemonstracaoELogarAsync();
        var servico = pdv.Servicos.GetRequiredService<ServicoVenda>();
        await pdv.EntrarCodigoAsync("0044");

        // A venda que voltou ao pagamento (a queda veio com a tela de pagamento aberta): EmPagamento, sem o diálogo.
        await servico.IniciarPagamentoAsync(Ct);
        await LimiteAsync(pdv, "\"10.00\"");
        venda.AtualizarTela();
        Assert.Equal(StatusVenda.EmPagamento, servico.Atual!.Status);
        Assert.Null(venda.Dialogo);

        pdv.Tecla(Key.F10);
        await pdv.EsperarFocoAsync("CampoSupervisor");
        var liberacao = Assert.IsType<DialogoLiberacaoViewModel>(venda.Dialogo);
        Assert.Equal(PermissoesPdv.ExcederLimiteValor, liberacao.Pedido.Permissao);
        Assert.Contains("R$ 12,90 (limite R$ 10,00)", liberacao.Pedido.Titulo, StringComparison.Ordinal);
        Assert.Empty(await AuditoriaAsync(pdv, "limite_valor_liberado"));

        LiberarComoCarlos(liberacao, "Cliente conhecido");
        pdv.Tecla(Key.Enter);
        await pdv.EsperarFocoAsync("CampoValorRecebido");
        Assert.IsType<DialogoPagamentoViewModel>(venda.Dialogo);
        Assert.Single(await AuditoriaAsync(pdv, "limite_valor_liberado"));
        Assert.Equal(AcaoLiberacao.LimiteValor, Assert.Single(servico.Atual!.Liberacoes).Acao);
    }

    [AvaloniaFact]
    public async Task Operador_com_a_permissao_conclui_sem_pin_e_a_auditoria_registra_sem_a_linha_da_liberacao()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        var venda = await pdv.AtivarDemonstracaoELogarAsync();
        var sessao = pdv.Servicos.GetRequiredService<SessaoTerminal>();
        var maria = sessao.Operador!;
        sessao.Operador = maria with { Permissoes = new HashSet<string>(maria.Permissoes!.Append(PermissoesPdv.ExcederLimiteValor), StringComparer.Ordinal) };
        await LimiteAsync(pdv, "\"10.00\"");

        await pdv.EntrarCodigoAsync("0044");
        pdv.Tecla(Key.F10);
        await pdv.EsperarFocoAsync("CampoValorRecebido");
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => venda.CaixaLivre && venda.Dialogo is null, "venda finalizada");

        var liberado = Assert.Single(await AuditoriaAsync(pdv, "limite_valor_liberado"));
        Assert.Null(liberado.AutorizadoPorId);
        Assert.Contains("concluída pelo operador com a permissão", liberado.Descricao, StringComparison.Ordinal);
        Assert.Empty(await AuditoriaAsync(pdv, "liberacao"));
        Assert.Empty(await LiberacoesDaVendaAsync(pdv));
    }

    [AvaloniaFact]
    public async Task Sem_limite_com_nulo_zero_e_sem_o_recurso_da_onda()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        var venda = await pdv.AtivarDemonstracaoELogarAsync();
        var servico = pdv.Servicos.GetRequiredService<ServicoVenda>();
        await pdv.EntrarCodigoAsync("0044");

        foreach (var valor in new[] { "null", "\"0.00\"" })
        {
            await LimiteAsync(pdv, valor);
            Assert.Null(await servico.LimiteValorVendaAsync(Ct));
            pdv.Tecla(Key.F10);
            await pdv.EsperarFocoAsync("CampoValorRecebido");
            pdv.Tecla(Key.Escape);
            await pdv.EsperarAsync(() => venda.Dialogo is null, "de volta aos itens");
        }

        // Sem o recurso da onda R3 (a API voltou de versão), o caixa conclui como o 0.13.0.
        await LimiteAsync(pdv, "\"1.00\"");
        Assert.Equal(1.00m, await servico.LimiteValorVendaAsync(Ct));
        await using (var db = Banco(pdv))
        {
            var identidade = await db.IdentidadeTerminal.SingleAsync(Ct);
            identidade.UrlApi = "https://api.exemplo/";
            await db.SaveChangesAsync(Ct);
        }

        Assert.Null(await servico.LimiteValorVendaAsync(Ct));
        pdv.Tecla(Key.F10);
        await pdv.EsperarFocoAsync("CampoValorRecebido");
        Assert.Empty(await AuditoriaAsync(pdv, "limite_valor_liberado"));
    }

    [AvaloniaFact]
    public async Task Preco_parcelado_que_passa_do_limite_pede_o_supervisor_antes_da_maquininha()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        var venda = await pdv.AtivarDemonstracaoELogarAsync();
        await CadastrarParceladoAsync(pdv);
        var servico = pdv.Servicos.GetRequiredService<ServicoVenda>();
        await pdv.EntrarCodigoAsync("2*0440");
        await pdv.EntrarCodigoAsync("0441");
        // 9,48 no varejo cabe no limite; 9,88 no parcelado, não.
        await LimiteAsync(pdv, "\"9.50\"");

        async Task<DialogoParcelasViewModel> AteAConfirmacaoAsync()
        {
            pdv.Tecla(Key.Down);
            pdv.Tecla(Key.Enter);
            await pdv.EsperarFocoAsync("CampoParcelasCredito");
            var parcelas = Assert.IsType<DialogoParcelasViewModel>(venda.Dialogo);
            parcelas.Parcelas = "3";
            pdv.Tecla(Key.Enter);
            await pdv.EsperarAsync(() => parcelas.Confirmacao is not null, "confirmação do parcelado");
            return parcelas;
        }

        pdv.Tecla(Key.F10);
        await pdv.EsperarFocoAsync("CampoValorRecebido");
        var pagamento = Assert.IsType<DialogoPagamentoViewModel>(venda.Dialogo);
        await AteAConfirmacaoAsync();
        pdv.Tecla(Key.Enter);
        await pdv.EsperarFocoAsync("CampoSupervisor");
        var liberacao = Assert.IsType<DialogoLiberacaoViewModel>(venda.Dialogo);
        Assert.Contains("R$ 9,88 (limite R$ 9,50)", liberacao.Pedido.Titulo, StringComparison.Ordinal);
        // Antes da liberação, o parcelado não foi aplicado.
        Assert.Equal((TipoPrecoVenda.Varejo, 9.48m), (servico.Atual!.TipoPreco, servico.Atual.Total));

        // Negada: volta à tela de pagamento, no varejo.
        pdv.Tecla(Key.Escape);
        await pdv.EsperarAsync(() => venda.Dialogo is DialogoPagamentoViewModel, "volta ao pagamento");
        Assert.Same(pagamento, venda.Dialogo);
        Assert.Equal((TipoPrecoVenda.Varejo, 9.48m), (servico.Atual!.TipoPreco, servico.Atual.Total));
        Assert.Empty(await AuditoriaAsync(pdv, "limite_valor_liberado"));

        // Liberada: o parcelado entra e a maquininha pede o valor novo.
        await AteAConfirmacaoAsync();
        pdv.Tecla(Key.Enter);
        await pdv.EsperarFocoAsync("CampoSupervisor");
        LiberarComoCarlos(Assert.IsType<DialogoLiberacaoViewModel>(venda.Dialogo), "Parcelado do cliente");
        pdv.Tecla(Key.Enter);
        await pdv.EsperarFocoAsync("CampoBandeira");
        var pos = Assert.IsType<DialogoPosViewModel>(venda.Dialogo);
        Assert.Equal("Cartão de crédito · R$ 9,88 em 3× (preço parcelado)", pos.Titulo);
        Assert.Equal((TipoPrecoVenda.Parcelado, 9.88m), (servico.Atual!.TipoPreco, servico.Atual.Total));
        Assert.Equal(AcaoLiberacao.LimiteValor, Assert.Single(servico.Atual.Liberacoes).Acao);
        Assert.Equal("9.88", JsonNode.Parse(Assert.Single(await AuditoriaAsync(pdv, "limite_valor_liberado")).Depois!)!["total"]!.GetValue<string>());

        pos.Bandeira = "1";
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => venda.CaixaLivre && venda.Dialogo is null, "venda finalizada");
        Assert.Equal("limite_valor", Assert.Single(await LiberacoesDaVendaAsync(pdv))!["acao"]!.GetValue<string>());
    }
}
