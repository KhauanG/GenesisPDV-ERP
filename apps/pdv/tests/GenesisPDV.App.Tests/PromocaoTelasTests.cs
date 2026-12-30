using System.Diagnostics;
using System.Text.Json.Nodes;
using Avalonia.Headless.XUnit;
using Avalonia.Input;
using GenesisPDV.App.Servicos;
using GenesisPDV.App.ViewModels;
using GenesisPDV.Core.Comum;
using GenesisPDV.Core.Precos;
using GenesisPDV.Core.Vendas;
using GenesisPDV.Data;
using GenesisPDV.Data.Entidades;
using GenesisPDV.Data.Repositorios;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Storage;
using Microsoft.Extensions.DependencyInjection;

namespace GenesisPDV.App.Tests;

/// <summary>
/// As promoções no caixa (PDV 11.4, 11.5; Fase 3, F3-B36), só pelo teclado: o "leve 3 pague 2" sem senha, no cupom e no
/// evento; "pagar tudo no PIX com 5%" (F3-Q9, D80), aceito, recusado e no pagamento misto; o filtro "Promoção" da pesquisa
/// F2; a coluna da consulta e da tabela de preços; a volta de uma queda; e tudo desligado sem <c>pdv.promocoes</c>. O troco
/// da oferta no dinheiro, o PIX com o supervisor e as promoções presas à última inclusão, com o relógio do teste.
/// </summary>
public class PromocaoTelasTests
{
    private sealed class RelogioAjustavel(DateTimeOffset agora) : IRelogio
    {
        public DateTimeOffset Agora { get; set; } = agora;
    }

    /// <summary>O teto da medida: os 150 ms da PDV 32.4, ou o das máquinas mais lentas (a CI e a verificação local).</summary>
    private static readonly TimeSpan TetoInclusao = TimeSpan.FromMilliseconds(
        int.TryParse(Environment.GetEnvironmentVariable("GENESISPDV_TETO_CONSULTA_MS"), out var ms) && ms > 0 ? ms : 150);

    private static readonly Guid Un = Guid.Parse("019a0006-0000-7000-8000-000000000001");
    private static readonly Guid Pix = Guid.Parse("019a0004-0000-7000-8000-000000000203");
    private static readonly Guid Debito = Guid.Parse("019a0004-0000-7000-8000-000000000204");
    private static readonly Guid Bebidas = Guid.Parse("019a0008-0000-7000-8000-000000000201");
    private static readonly Guid Destilados = Guid.Parse("019a0008-0000-7000-8000-000000000202");
    private static readonly Guid Lata = Guid.Parse("019a0001-0000-7000-8000-000000000520");
    private static readonly Guid Vodka = Guid.Parse("019a0001-0000-7000-8000-000000000521");
    private static readonly Guid Gelo = Guid.Parse("019a0001-0000-7000-8000-000000000522");
    private static readonly Guid VinculoDaVodka = Guid.Parse("019a0008-0000-7000-8000-000000000203");
    private static readonly Guid LeveTres = Guid.Parse("019a0009-0000-7000-8000-000000000201");
    private static readonly Guid NoPix = Guid.Parse("019a0009-0000-7000-8000-000000000203");

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static PdvDbContext Banco(AmbienteUi pdv) => pdv.Servicos.GetRequiredService<FabricaPdvDb>().CreateDbContext();

    private static Task GravarAsync(AmbienteUi pdv, params LinhaEspelho[] linhas)
    {
        var agora = DateTimeOffset.UtcNow;
        foreach (var linha in linhas)
        {
            linha.CriadoEm = linha.AtualizadoEm = agora;
            linha.Versao = Math.Max(linha.Versao, 1);
        }

        return pdv.Servicos.GetRequiredService<RepositorioEspelhos>().GravarAsync(linhas, Ct);
    }

    /// <summary>
    /// "CERV PROMO LT" 3,49 no leve 3 pague 2; "VODKA PROMO" 40,00 com 10% pela categoria acima da dela; "GELO COMUM" sem
    /// promoção; o PIX com 5% na venda inteira.
    /// </summary>
    private static async Task CadastrarAsync(AmbienteUi pdv, bool ligada = true, bool pixExigeSupervisor = false)
    {
        await GravarItemAsync(pdv, new PromocaoItemRegistro { PromocaoId = LeveTres, ProdutoId = Lata });
        await GravarAsync(pdv, Linhas(ligada, pixExigeSupervisor));
    }

    private static async Task GravarItemAsync(AmbienteUi pdv, PromocaoItemRegistro item)
    {
        (item.Id, item.Papel, item.Versao) = (Guid.CreateVersion7(), "gatilho", 1);
        item.CriadoEm = item.AtualizadoEm = DateTimeOffset.UtcNow;
        await using var db = Banco(pdv);
        db.Add(item);
        await db.SaveChangesAsync(Ct);
    }

    private static LinhaEspelho[] Linhas(bool ligada, bool pixExigeSupervisor) =>
    [
        new CategoriaRegistro { Id = Bebidas, Nome = "BEBIDAS", Caminho = $"{Bebidas:D}", CaminhoNomes = "BEBIDAS", Nivel = 1, Ativa = true },
        new CategoriaRegistro
        {
            Id = Destilados, Nome = "DESTILADOS", CategoriaPaiId = Bebidas, Caminho = $"{Bebidas:D}/{Destilados:D}",
            CaminhoNomes = "BEBIDAS > DESTILADOS", Nivel = 2, Ativa = true,
        },
        new ProdutoRegistro { Id = Lata, Codigo = 520, CodigoInterno = "0520", Nome = "CERV PROMO LT", UnidadeId = Un, PrecoVenda = 3.49m },
        new ProdutoRegistro { Id = Vodka, Codigo = 521, CodigoInterno = "0521", Nome = "VODKA PROMO", UnidadeId = Un, PrecoVenda = 40m },
        new ProdutoCategoriaRegistro { Id = VinculoDaVodka, ProdutoId = Vodka, CategoriaId = Destilados, Principal = true },
        new ProdutoRegistro { Id = Gelo, Codigo = 522, CodigoInterno = "0522", Nome = "GELO COMUM", UnidadeId = Un, PrecoVenda = 10m },
        new PromocaoRegistro { Id = LeveTres, Nome = "Leve 3 pague 2", Tipo = "leve_pague", Parametros = """{"leve":3,"pague":2}""" },
        new PromocaoRegistro { Id = Guid.CreateVersion7(), Nome = "Bebidas 10%", Tipo = "desconto_pct_item", Parametros = """{"pct":"10"}""" },
        new PromocaoRegistro
        {
            Id = NoPix, Nome = "PIX 5%", Tipo = "forma_pagamento", Parametros = $$"""{"forma_pagamento_id":"{{Pix:D}}","pct":"5"}""",
        },
        new FormaPagamentoRegistro
        {
            Id = Pix, Descricao = "PIX", Ordem = 2, TipoForma = "pix", MeioPagamentoFiscal = "20", Integracao = "pix_estatico", GeraQrcodePix = true,
        },
        new FormaPagamentoLojaRegistro { Id = Guid.CreateVersion7(), FormaPagamentoId = Pix },
        new FormaPagamentoRegistro
        {
            Id = Debito, Descricao = "Cartão de débito", Ordem = 3, TipoForma = "cartao_debito", MeioPagamentoFiscal = "04", Integracao = "pos_externo",
        },
        new FormaPagamentoLojaRegistro { Id = Guid.CreateVersion7(), FormaPagamentoId = Debito },
        new LojaRegistro
        {
            Id = CatalogoDemonstracao.LojaDemonstracao, Codigo = 1, Nome = "Loja 1", RazaoSocial = "LOJA DE TESTE LTDA", ChavePix = "pix@exemplo.com.br",
            PixNomeRecebedor = "LOJA TESTE", PixCidadeRecebedor = "CURITIBA", Ativa = true, UsaPdv = true,
        },
        Configuracao(ChavesConfiguracao.PixManualExigeSupervisor, pixExigeSupervisor ? "true" : "false"),
        Configuracao(ChavesConfiguracao.Promocoes, ligada ? "true" : "false"),
    ];

    private static ConfiguracaoRegistro Configuracao(string chave, string valor) => new()
    {
        Id = Guid.CreateVersion7(),
        Escopo = "loja",
        LojaId = CatalogoDemonstracao.LojaDemonstracao,
        Chave = chave,
        Valor = valor,
    };

    private static async Task ItensDaCategoriaAsync(AmbienteUi pdv)
    {
        await using var db = Banco(pdv);
        var bebidas = await db.Set<PromocaoRegistro>().Where(p => p.Nome == "Bebidas 10%").Select(p => p.Id).SingleAsync(Ct);
        await GravarItemAsync(pdv, new PromocaoItemRegistro { PromocaoId = bebidas, CategoriaId = Bebidas });
    }

    private static async Task<DialogoPagamentoViewModel> PagamentoAsync(AmbienteUi pdv, VendaViewModel venda)
    {
        pdv.Tecla(Key.F10);
        await pdv.EsperarFocoAsync("CampoValorRecebido");
        return Assert.IsType<DialogoPagamentoViewModel>(venda.Dialogo);
    }

    private static async Task ConfirmarPixAsync(AmbienteUi pdv, VendaViewModel venda)
    {
        await pdv.EsperarFocoAsync("CampoPagadorPix");
        var pix = Assert.IsType<DialogoPixViewModel>(venda.Dialogo);
        pix.PagadorNome = "JOSE DA SILVA";
        pix.Horario = TimeZoneInfo.ConvertTime(DateTimeOffset.UtcNow, pdv.Servicos.GetRequiredService<ServicoVenda>().Fuso).ToString("HH:mm");
        pdv.Tecla(Key.Enter);
    }

    private static async Task<JsonNode> EventoAsync(AmbienteUi pdv)
    {
        await using var db = Banco(pdv);
        return JsonNode.Parse((await db.EventosSaida.SingleAsync(e => e.Tipo == "venda.finalizada", Ct)).Payload)!;
    }

    [AvaloniaFact]
    public async Task Leve_3_pague_2_em_6_latas_nao_pede_senha_e_sai_no_cupom_e_no_evento()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        var venda = await pdv.AtivarDemonstracaoELogarAsync();
        await CadastrarAsync(pdv);
        await ItensDaCategoriaAsync(pdv);

        await pdv.EntrarCodigoAsync("6*0520");
        await pdv.EsperarAsync(() => venda.Itens.Count == 1, "6 latas");
        Assert.Null(venda.Dialogo);
        Assert.Equal("13,96", venda.TotalTexto);
        Assert.Equal("-6,98", venda.DescontosTexto);
        Assert.Equal("└ Leve 3 pague 2  -6,98", venda.Itens[0].Detalhe);
        // A categoria do cadastro é "DESTILADOS", dentro de "BEBIDAS", que é a da promoção.
        await pdv.EntrarCodigoAsync("0521");
        await pdv.EsperarAsync(() => venda.Itens.Count == 2, "vodka");
        Assert.Equal("49,96", venda.TotalTexto);
        pdv.Captura("110-promocao-venda");

        await PagamentoAsync(pdv, venda);
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => venda.CaixaLivre && venda.Dialogo is null, "finalizada no dinheiro, sem oferta");

        var cupom = venda.UltimoCupom!;
        Assert.Matches(@"LEVE 3 PAGUE 2 +-6,98", cupom);
        Assert.Matches(@"BEBIDAS 10% +-4,00", cupom);
        Assert.DoesNotContain("à vista", cupom, StringComparison.Ordinal);
        var evento = await EventoAsync(pdv);
        var itens = evento["itens_venda"]!.AsArray();
        Assert.Equal(("6.98", $"{LeveTres:D}"), (itens[0]!["desconto_promocao"]!.GetValue<string>(), itens[0]!["promocao_id"]!.GetValue<string>()));
        Assert.Equal("49.96", evento["vendas"]!["total"]!.GetValue<string>());
        Assert.Empty(evento["liberacoes"]?.AsArray() ?? []);
    }

    [AvaloniaFact]
    public async Task O_PIX_oferece_pagar_tudo_com_5_por_cento_e_o_desconto_entra_com_o_pagamento()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        // O supervisor confirma o PIX sem outra senha.
        var venda = await pdv.AtivarDemonstracaoELogarAsync("2", "4321");
        await CadastrarAsync(pdv);
        await pdv.EntrarCodigoAsync("2*0522");
        var pagamento = await PagamentoAsync(pdv, venda);
        pagamento.EscolherFormaCommand.Execute("2");
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => venda.Dialogo is DialogoOfertaFormaViewModel, "oferta");
        var oferta = (DialogoOfertaFormaViewModel)venda.Dialogo!;
        Assert.Equal("Pagar tudo em PIX com 5%: total passa de R$ 20,00 para R$ 19,00 (falta R$ 19,00).", oferta.Texto);
        Assert.Equal(20m, pdv.Servicos.GetRequiredService<ServicoVenda>().Atual!.Total);
        await pdv.EsperarFocoAsync("DialogoOfertaForma");
        pdv.Captura("111-oferta-pix");

        // O QR já sai com o valor novo.
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => venda.Dialogo is DialogoPixViewModel, "PIX");
        Assert.Contains("540519.00", ((DialogoPixViewModel)venda.Dialogo!).CopiaECola, StringComparison.Ordinal);
        await ConfirmarPixAsync(pdv, venda);
        await pdv.EsperarAsync(() => venda.CaixaLivre && venda.Dialogo is null, "finalizada");

        Assert.Contains("Desconto PIX à vista: -R$ 1,00", venda.UltimoCupom, StringComparison.Ordinal);
        Assert.DoesNotContain("PIX 5%", venda.UltimoCupom, StringComparison.Ordinal);
        var evento = await EventoAsync(pdv);
        var item = evento["itens_venda"]![0]!;
        Assert.Equal(("1.00", $"{NoPix:D}"), (item["desconto_promocao"]!.GetValue<string>(), item["promocao_id"]!.GetValue<string>()));
        Assert.Equal("19.00", evento["pagamentos_venda"]![0]!["valor"]!.GetValue<string>());
    }

    [AvaloniaFact]
    public async Task Sem_aceitar_ou_com_pagamento_misto_o_total_fica_cheio()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        // O supervisor confirma o PIX sem outra senha.
        var venda = await pdv.AtivarDemonstracaoELogarAsync("2", "4321");
        await CadastrarAsync(pdv);
        await pdv.EntrarCodigoAsync("2*0522");
        var pagamento = await PagamentoAsync(pdv, venda);

        // Esc volta à tela de pagamento sem lançar nada.
        pagamento.EscolherFormaCommand.Execute("2");
        pagamento.ValorRecebido = "5,00";
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => venda.Dialogo is DialogoOfertaFormaViewModel, "oferta");
        pdv.Tecla(Key.Escape);
        await pdv.EsperarFocoAsync("CampoValorRecebido");
        Assert.Same(pagamento, venda.Dialogo);
        Assert.Equal(("20,00", "5,00", "PIX"), (pagamento.FaltaTexto, pagamento.ValorRecebido, pagamento.Forma!.Descricao));
        Assert.Empty(pdv.Servicos.GetRequiredService<ServicoVenda>().Atual!.Pagamentos);

        // S segue com o valor digitado, sem o desconto.
        pdv.Tecla(Key.Enter);
        await pdv.EsperarFocoAsync("DialogoOfertaForma");
        pdv.Tecla(Key.S);
        await ConfirmarPixAsync(pdv, venda);
        await pdv.EsperarAsync(() => venda.Dialogo is DialogoPagamentoViewModel, "volta ao pagamento");
        Assert.Equal(("20,00", "15,00"), (pagamento.TotalTexto, pagamento.FaltaTexto));

        // O dinheiro entra: o PIX que falta já não paga a venda inteira, e não há oferta.
        pagamento.EscolherFormaCommand.Execute("1");
        pagamento.ValorRecebido = "5,00";
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => pagamento.FaltaTexto == "10,00", "dinheiro");
        pagamento.EscolherFormaCommand.Execute("2");
        pdv.Tecla(Key.Enter);
        await ConfirmarPixAsync(pdv, venda);
        await pdv.EsperarAsync(() => venda.CaixaLivre && venda.Dialogo is null, "finalizada");
        Assert.Equal("0.00", (await EventoAsync(pdv))["itens_venda"]![0]!["desconto_promocao"]!.GetValue<string>());
    }

    /// <summary>
    /// A oferta no dinheiro: o recebido digitado acima do total novo vira troco, mesmo igual ao total antigo; o valor que a
    /// tela sugeriu (nulo aqui) não é dinheiro entregue.
    /// </summary>
    [AvaloniaTheory]
    [InlineData("20,00", "20.00", "1.00", "Recebido R$ 20,00: troco de R$ 1,00.")]
    [InlineData("50,00", "50.00", "31.00", "Recebido R$ 50,00: troco de R$ 31,00.")]
    [InlineData("10,00", "19.00", "0.00", "Recebido R$ 19,00, sem troco. Se o cliente entregou mais, volte com Esc e digite o valor recebido.")]
    [InlineData(null, "19.00", "0.00", "Recebido R$ 19,00, sem troco. Se o cliente entregou mais, volte com Esc e digite o valor recebido.")]
    public async Task No_dinheiro_o_recebido_acima_do_total_novo_vira_troco(string? digitado, string recebido, string troco, string texto)
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        var venda = await pdv.AtivarDemonstracaoELogarAsync();
        await CadastrarAsync(pdv);
        var dinheiro = (await pdv.Servicos.GetRequiredService<ServicoVenda>().FormasPagamentoAsync(Ct)).First(f => f.DaTroco);
        await GravarAsync(pdv, new PromocaoRegistro
        {
            Id = Guid.CreateVersion7(),
            Nome = "Dinheiro 5%",
            Tipo = "forma_pagamento",
            Parametros = $$"""{"forma_pagamento_id":"{{dinheiro.Id:D}}","pct":"5"}""",
        });
        await pdv.EntrarCodigoAsync("2*0522");
        var pagamento = await PagamentoAsync(pdv, venda);
        Assert.Equal((dinheiro.Id, "20,00"), (pagamento.Forma!.Id, pagamento.ValorRecebido));
        if (digitado is not null)
        {
            // Tecla por tecla, como o operador: o mesmo texto do valor sugerido também conta como digitado.
            foreach (var c in digitado)
            {
                pdv.Digitar(c.ToString());
            }

            Assert.Equal(digitado, pagamento.ValorRecebido);
        }

        pdv.Tecla(Key.Enter);
        await pdv.EsperarFocoAsync("DialogoOfertaForma");
        Assert.Equal(texto, pdv.Texto("TextoRecebidoOferta"));
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => venda.CaixaLivre && venda.Dialogo is null, "finalizada");

        var evento = await EventoAsync(pdv);
        var pago = evento["pagamentos_venda"]![0]!;
        Assert.Equal(("19.00", recebido, troco), (pago["valor"]!.GetValue<string>(), pago["valor_recebido"]!.GetValue<string>(), pago["troco"]!.GetValue<string>()));
        Assert.Equal("19.00", evento["vendas"]!["total"]!.GetValue<string>());
    }

    [AvaloniaFact]
    public async Task O_PIX_com_a_liberacao_do_supervisor_leva_o_desconto_da_oferta()
    {
        // O padrão da loja (`pdv.pix_manual_exige_supervisor`) e o operador comum.
        using var pdv = await AmbienteUi.IniciarAsync();
        var venda = await pdv.AtivarDemonstracaoELogarAsync();
        await CadastrarAsync(pdv, pixExigeSupervisor: true);
        await pdv.EntrarCodigoAsync("2*0522");
        var servico = pdv.Servicos.GetRequiredService<ServicoVenda>();

        async Task<DialogoLiberacaoViewModel> AteALiberacaoAsync()
        {
            var pagamento = await PagamentoAsync(pdv, venda);
            pagamento.EscolherFormaCommand.Execute("2");
            pdv.Tecla(Key.Enter);
            await pdv.EsperarFocoAsync("DialogoOfertaForma");
            pdv.Tecla(Key.Enter);
            await ConfirmarPixAsync(pdv, venda);
            await pdv.EsperarFocoAsync("CampoSupervisor");
            return Assert.IsType<DialogoLiberacaoViewModel>(venda.Dialogo);
        }

        // Negada: nada entrou, e o total segue cheio.
        await AteALiberacaoAsync();
        pdv.Tecla(Key.Escape);
        await pdv.EsperarAsync(() => venda.Dialogo is not DialogoLiberacaoViewModel, "liberação negada");
        Assert.Equal((20m, 20m, 0m), (servico.Atual!.Total, servico.Atual.Falta, servico.Atual.DescontoPromocoes));
        Assert.Equal("20,00", venda.TotalTexto);

        var liberacao = await AteALiberacaoAsync();
        liberacao.Pedido.Usuario = "2";
        liberacao.Pedido.Pin = "4321";
        liberacao.Pedido.Motivo = "PIX conferido";
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => venda.CaixaLivre && venda.Dialogo is null, "finalizada");

        var evento = await EventoAsync(pdv);
        var item = evento["itens_venda"]![0]!;
        Assert.Equal(("1.00", $"{NoPix:D}"), (item["desconto_promocao"]!.GetValue<string>(), item["promocao_id"]!.GetValue<string>()));
        Assert.Equal("19.00", evento["vendas"]!["total"]!.GetValue<string>());
        Assert.Equal("19.00", evento["pagamentos_venda"]![0]!["valor"]!.GetValue<string>());
        Assert.Equal("pix_manual", Assert.Single(evento["liberacoes"]!.AsArray())!["acao"]!.GetValue<string>());
    }

    /// <summary>
    /// A oferta no cartão com "Exige supervisor" (README › decisões 124 e 127): a liberação vem depois da oferta aceita, já com o
    /// total novo, e antes da maquininha; negada, nada entra na venda.
    /// </summary>
    [AvaloniaFact]
    public async Task No_cartao_com_supervisor_a_liberacao_vem_depois_da_oferta_e_antes_da_maquininha()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        var venda = await pdv.AtivarDemonstracaoELogarAsync();
        await CadastrarAsync(pdv);
        var senha = Guid.CreateVersion7();
        await GravarAsync(pdv,
            new FormaPagamentoRegistro
            {
                Id = senha,
                Descricao = "Débito com senha",
                Ordem = 4,
                TipoForma = "cartao_debito",
                MeioPagamentoFiscal = "04",
                Integracao = "pos_externo",
                ExigeSupervisor = true,
            },
            new FormaPagamentoLojaRegistro { Id = Guid.CreateVersion7(), FormaPagamentoId = senha },
            DaForma("Débito 5%", senha));
        await pdv.EntrarCodigoAsync("2*0522");
        var pagamento = await PagamentoAsync(pdv, venda);

        async Task<DialogoLiberacaoViewModel> AteALiberacaoAsync()
        {
            pagamento.FormaSelecionada = pagamento.Formas.Single(f => f.Forma.Id == senha);
            pdv.Tecla(Key.Enter);
            await pdv.EsperarFocoAsync("DialogoOfertaForma");
            pdv.Tecla(Key.Enter);
            await pdv.EsperarFocoAsync("CampoSupervisor");
            return Assert.IsType<DialogoLiberacaoViewModel>(venda.Dialogo);
        }

        Assert.Contains("19,00", (await AteALiberacaoAsync()).Titulo, StringComparison.Ordinal);
        pdv.Tecla(Key.Escape);
        await pdv.EsperarFocoAsync("CampoValorRecebido");
        Assert.Same(pagamento, venda.Dialogo);
        Assert.Equal(("20,00", "20,00"), (pagamento.TotalTexto, pagamento.FaltaTexto));

        var liberacao = await AteALiberacaoAsync();
        liberacao.Pedido.Usuario = "2";
        liberacao.Pedido.Pin = "4321";
        liberacao.Pedido.Motivo = "Cartão da empresa";
        pdv.Tecla(Key.Enter);
        await pdv.EsperarFocoAsync("CampoBandeira");
        var pos = Assert.IsType<DialogoPosViewModel>(venda.Dialogo);
        Assert.Contains("19,00", pos.Titulo, StringComparison.Ordinal);
        pos.Bandeira = "1";
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => venda.CaixaLivre && venda.Dialogo is null, "finalizada");

        var evento = await EventoAsync(pdv);
        Assert.Equal("1.00", evento["itens_venda"]![0]!["desconto_promocao"]!.GetValue<string>());
        Assert.Equal("19.00", evento["pagamentos_venda"]![0]!["valor"]!.GetValue<string>());
        Assert.Equal("forma_pagamento", Assert.Single(evento["liberacoes"]!.AsArray())!["acao"]!.GetValue<string>());
    }

    /// <summary>
    /// O troco máximo (README › decisão 119) é conferido sobre o total com o desconto: R$ 519,50 dão R$ 499,50 de troco no
    /// total de R$ 20,00 e R$ 500,50 no de R$ 19,00, que pede a tecla S.
    /// </summary>
    [AvaloniaFact]
    public async Task O_troco_maximo_vale_sobre_o_total_com_o_desconto_da_oferta()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        var venda = await pdv.AtivarDemonstracaoELogarAsync();
        await CadastrarAsync(pdv);
        var dinheiro = (await pdv.Servicos.GetRequiredService<ServicoVenda>().FormasPagamentoAsync(Ct)).First(f => f.DaTroco);
        await GravarAsync(pdv, DaForma("Dinheiro 5%", dinheiro.Id));
        await pdv.EntrarCodigoAsync("2*0522");
        var pagamento = await PagamentoAsync(pdv, venda);
        pagamento.ValorRecebido = "519,50";
        pdv.Tecla(Key.Enter);
        await pdv.EsperarFocoAsync("DialogoOfertaForma");
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => venda.Dialogo is DialogoTrocoAltoViewModel, "troco alto");
        Assert.Equal("Troco de R$ 500,50. Confirma?", pdv.Texto("TextoTrocoAlto"));
        Assert.Empty(pdv.Servicos.GetRequiredService<ServicoVenda>().Atual!.PagamentosAtivos);
        pdv.Tecla(Key.S);
        await pdv.EsperarAsync(() => venda.CaixaLivre && venda.Dialogo is null, "finalizada");

        var evento = await EventoAsync(pdv);
        Assert.Equal("500.50", evento["pagamentos_venda"]![0]!["troco"]!.GetValue<string>());
        Assert.Equal("1.00", evento["itens_venda"]![0]!["desconto_promocao"]!.GetValue<string>());
    }

    /// <summary>
    /// A venda paga com a promoção da forma, sem a finalização automática (README › decisões 120 e 127): o Enter finaliza com o
    /// desconto, sem oferecer nem cobrar de novo; o Del tira o pagamento e o desconto juntos.
    /// </summary>
    [AvaloniaFact]
    public async Task A_venda_ja_paga_com_a_promocao_da_forma_finaliza_com_o_desconto()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        var venda = await pdv.AtivarDemonstracaoELogarAsync();
        await CadastrarAsync(pdv);
        var servico = pdv.Servicos.GetRequiredService<ServicoVenda>();
        var dinheiro = (await servico.FormasPagamentoAsync(Ct)).First(f => f.DaTroco);
        await GravarAsync(pdv, DaForma("Dinheiro 5%", dinheiro.Id));
        await pdv.EntrarCodigoAsync("2*0522");
        var pagamento = await PagamentoAsync(pdv, venda);

        void Pagar()
        {
            var oferta = servico.OfertaDaForma(dinheiro)!;
            servico.Atual!.LancarPagamento(dinheiro, oferta.Falta, DateTimeOffset.UtcNow, oferta: oferta);
            pagamento.Recarregar();
        }

        Pagar();
        Assert.Equal(("19,00", "0,00", DialogoPagamentoViewModel.MensagemQuitada), (pagamento.TotalTexto, pagamento.FaltaTexto, pagamento.Erro));
        servico.Atual!.RemoverPagamento(servico.Atual.PagamentosAtivos.Single().Sequencia);
        pagamento.Recarregar();
        Assert.Equal(("20,00", "20,00"), (pagamento.TotalTexto, pagamento.FaltaTexto));

        Pagar();
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => venda.CaixaLivre && venda.Dialogo is null, "finalizada");
        Assert.Equal("19.00", (await EventoAsync(pdv))["vendas"]!["total"]!.GetValue<string>());
    }

    private static PromocaoRegistro DaForma(string nome, Guid forma) => new()
    {
        Id = Guid.CreateVersion7(),
        Nome = nome,
        Tipo = "forma_pagamento",
        Parametros = $$"""{"forma_pagamento_id":"{{forma:D}}","pct":"5"}""",
    };

    /// <summary>
    /// SYNC 16.2: a operação recusada relê a venda, mas a hora das promoções continua a da última inclusão ou do último
    /// aumento de quantidade, que não muda o <c>incluido_em</c> da linha.
    /// </summary>
    [AvaloniaFact]
    public async Task A_operacao_recusada_nao_volta_a_hora_das_promocoes()
    {
        var relogio = new RelogioAjustavel(DateTimeOffset.UtcNow);
        var inicio = relogio.Agora;
        using var pdv = await AmbienteUi.IniciarAsync(ajustar: s => s.AddSingleton<IRelogio>(relogio));
        await pdv.AtivarDemonstracaoELogarAsync();
        await CadastrarAsync(pdv);
        await MudarLeveTresAsync(pdv, p => (p.Inicio, p.Fim) = (inicio.AddMinutes(10), inicio.AddMinutes(20)));
        var servico = pdv.Servicos.GetRequiredService<ServicoVenda>();
        await servico.ProcessarEntradaAsync("4*0520", null, Ct);
        Assert.Equal(0m, servico.Atual!.DescontoPromocoes);

        relogio.Agora = inicio.AddMinutes(15);
        await servico.AlterarQuantidadeAsync(1, 7m, Ct);
        var linha = Assert.Single(servico.Atual!.Itens);
        Assert.Equal((7m, 6.98m), (linha.Quantidade, linha.DescontoPromocao));
        Assert.True(linha.IncluidoEm < inicio.AddMinutes(10));

        await Assert.ThrowsAsync<RegraNegocioException>(() => servico.AlterarQuantidadeAsync(1, -1m, Ct));
        await servico.AlterarQuantidadeAsync(1, 6m, Ct);
        Assert.Equal(6.98m, servico.Atual!.DescontoPromocoes);

        // A inclusão que não foi gravada, com a promoção já vencida, também não avança a hora.
        relogio.Agora = inicio.AddMinutes(25);
        await SqlAsync(pdv, "create trigger recusa_teste before update on vendas begin select raise(abort, 'recusa do teste'); end");
        await Assert.ThrowsAnyAsync<Exception>(() => servico.ProcessarEntradaAsync("0520", null, Ct));
        await SqlAsync(pdv, "drop trigger recusa_teste");
        Assert.Equal((6m, 6.98m), (servico.Atual!.ItensAtivos.Sum(i => i.Quantidade), servico.Atual.DescontoPromocoes));
        await servico.AlterarQuantidadeAsync(1, 5m, Ct);
        Assert.Equal(3.49m, servico.Atual!.DescontoPromocoes);

        // A gravada, sim.
        await servico.ProcessarEntradaAsync("0520", null, Ct);
        Assert.Equal(0m, servico.Atual!.DescontoPromocoes);
    }

    [AvaloniaTheory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task A_mudanca_no_cadastro_so_vale_na_proxima_inclusao_mesmo_com_uma_operacao_recusada(bool desligaAChave)
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        await pdv.AtivarDemonstracaoELogarAsync();
        await CadastrarAsync(pdv);
        var servico = pdv.Servicos.GetRequiredService<ServicoVenda>();
        await servico.ProcessarEntradaAsync("6*0520", null, Ct);
        Assert.Equal(6.98m, servico.Atual!.DescontoPromocoes);

        // O pull no meio da venda.
        if (desligaAChave)
        {
            await using var db = Banco(pdv);
            var chave = await db.Set<ConfiguracaoRegistro>().SingleAsync(c => c.Chave == ChavesConfiguracao.Promocoes, Ct);
            (chave.Valor, chave.Versao) = ("false", 2);
            await db.SaveChangesAsync(Ct);
        }
        else
        {
            await MudarLeveTresAsync(pdv, p => p.ExcluidoEm = DateTimeOffset.UtcNow);
        }

        await Assert.ThrowsAsync<RegraNegocioException>(() => servico.AlterarQuantidadeAsync(1, -1m, Ct));
        await servico.AlterarQuantidadeAsync(1, 5m, Ct);
        Assert.Equal(3.49m, servico.Atual!.DescontoPromocoes);
        await servico.RecarregarAsync(Ct);
        await servico.AlterarQuantidadeAsync(1, 4m, Ct);
        Assert.Equal(3.49m, servico.Atual!.DescontoPromocoes);

        await servico.ProcessarEntradaAsync("0520", null, Ct);
        Assert.Equal((5m, 0m), (servico.Atual!.ItensAtivos.Sum(i => i.Quantidade), servico.Atual.DescontoPromocoes));
    }

    /// <summary>O happy hour que acabou: o cancelamento parcial não é inclusão, nem depois de uma queda ou da suspensão.</summary>
    [AvaloniaTheory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task Cancelar_parte_do_item_nao_vence_a_promocao_na_venda_que_volta(bool queda)
    {
        var relogio = new RelogioAjustavel(DateTimeOffset.UtcNow);
        var raiz = AmbienteUi.NovaRaiz();
        var pdv = await AmbienteUi.IniciarAsync(raiz, apagar: false, ajustar: s => s.AddSingleton<IRelogio>(relogio));
        try
        {
            await pdv.AtivarDemonstracaoELogarAsync();
            await CadastrarAsync(pdv);
            var fim = relogio.Agora.AddMinutes(10);
            await MudarLeveTresAsync(pdv, p => p.Fim = fim);
            var servico = pdv.Servicos.GetRequiredService<ServicoVenda>();
            await servico.ProcessarEntradaAsync("7*0520", null, Ct);
            relogio.Agora = relogio.Agora.AddMinutes(15);
            var sobra = await servico.CancelarItemAsync(1, 1m, await LiberadoAsync(pdv), Ct);
            Assert.Equal((6m, 6.98m), (sobra!.Quantidade, sobra.DescontoPromocao));

            if (queda)
            {
                pdv.Dispose();
                pdv = await AmbienteUi.IniciarAsync(raiz, apagar: false, ajustar: s => s.AddSingleton<IRelogio>(relogio));
                await pdv.LogarAsync();
                servico = pdv.Servicos.GetRequiredService<ServicoVenda>();
            }
            else
            {
                var suspensa = await servico.SuspenderAsync(Ct);
                await servico.RecuperarSuspensaAsync(suspensa.Id, ct: Ct);
            }

            Assert.Equal(6.98m, servico.Atual!.DescontoPromocoes);
            await servico.AlterarQuantidadeAsync(sobra.Sequencia, 5m, Ct);
            Assert.Equal(3.49m, servico.Atual!.DescontoPromocoes);
        }
        finally
        {
            pdv.Dispose();
            Directory.Delete(raiz, recursive: true);
        }
    }

    private static async Task MudarLeveTresAsync(AmbienteUi pdv, Action<PromocaoRegistro> mudar)
    {
        await using var db = Banco(pdv);
        var promocao = await db.Set<PromocaoRegistro>().SingleAsync(p => p.Id == LeveTres, Ct);
        mudar(promocao);
        promocao.Versao++;
        await db.SaveChangesAsync(Ct);
    }

    private static async Task SqlAsync(AmbienteUi pdv, string sql)
    {
        await using var db = Banco(pdv);
        await db.Database.ExecuteSqlRawAsync(sql, Ct);
    }

    private static async Task<LiberacaoConcedida> LiberadoAsync(AmbienteUi pdv)
    {
        var supervisor = await pdv.Servicos.GetRequiredService<IAutenticadorOperador>().AutenticarAsync("2", "4321", DateTimeOffset.UtcNow, Ct);
        return new LiberacaoConcedida(supervisor.Operador!, "Cliente devolveu", DateTimeOffset.UtcNow);
    }

    [AvaloniaFact]
    public async Task A_promocao_de_outra_loja_a_vencida_e_a_fora_do_dia_nao_valem_em_lugar_nenhum()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        var venda = await pdv.AtivarDemonstracaoELogarAsync();
        await CadastrarAsync(pdv);
        var agora = DateTimeOffset.UtcNow;
        var hoje = (short)TimeZoneInfo.ConvertTime(agora, pdv.Servicos.GetRequiredService<ServicoVenda>().Fuso).DayOfWeek;
        PromocaoRegistro[] fora =
        [
            new() { Nome = "Outra loja", Lojas = [Guid.CreateVersion7()] },
            new() { Nome = "Vencida", Fim = agora.AddDays(-1) },
            new() { Nome = "Futura", Inicio = agora.AddDays(1) },
            // Nem ontem nem amanhã, para o teste não depender da virada do dia.
            new() { Nome = "Outro dia", DiasSemana = [(short)((hoje + 3) % 7)] },
        ];
        foreach (var p in fora)
        {
            (p.Id, p.Tipo, p.Parametros) = (Guid.CreateVersion7(), "desconto_pct_item", """{"pct":"50"}""");
            await GravarItemAsync(pdv, new PromocaoItemRegistro { PromocaoId = p.Id, ProdutoId = Gelo });
        }

        await GravarAsync(pdv, fora);

        pdv.Tecla(Key.F2);
        await pdv.EsperarFocoAsync("CampoPesquisa");
        var pesquisa = Assert.IsType<DialogoPesquisaViewModel>(venda.Dialogo);
        pesquisa.Filtro = "comum";
        await pdv.EsperarAsync(() => pesquisa.Resultados.Count == 1, "comum");
        Assert.Null(pesquisa.Resultados[0].PrecoPromocional);
        pdv.Tecla(Key.Tab);
        await pdv.EsperarAsync(() => pesquisa.SoPromocao && pesquisa.Resultados.Count == 0, "fora do filtro Promoção");
        pdv.Tecla(Key.Escape);
        await pdv.EsperarFocoAsync("CampoCodigo");

        var precos = pdv.Servicos.GetRequiredService<ServicoConsultaPrecos>();
        var consulta = new ConsultaPrecoViewModel(precos, () => { }) { Codigo = "0522" };
        await consulta.ConfirmarCommand.ExecuteAsync(null);
        Assert.Null(consulta.Erro);
        Assert.DoesNotContain(consulta.Linhas, l => l.Rotulo == "Promoção");
        var tabela = await precos.TabelaAsync(FiltroTabelaPrecos.Nenhum, Ct);
        Assert.Equal(string.Empty, tabela.Single(l => l.Precos.ProdutoId == Gelo).Promocional);

        await pdv.EntrarCodigoAsync("0522");
        await pdv.EsperarAsync(() => venda.Itens.Count == 1, "gelo");
        Assert.Equal("10,00", venda.TotalTexto);
    }

    [AvaloniaFact]
    public async Task A_venda_volta_da_queda_com_as_promocoes_e_o_PIX_recusado_nao_mexe_no_total()
    {
        var raiz = AmbienteUi.NovaRaiz();
        Guid id;
        using (var pdv = await AmbienteUi.IniciarAsync(raiz, apagar: false))
        {
            var venda = await pdv.AtivarDemonstracaoELogarAsync();
            await CadastrarAsync(pdv);
            await pdv.EntrarCodigoAsync("3*0520");
            await pdv.EntrarCodigoAsync("2*0522");
            await pdv.EsperarAsync(() => venda.Itens.Count == 2, "itens");
            Assert.Equal("26,98", venda.TotalTexto);
            id = pdv.Servicos.GetRequiredService<ServicoVenda>().Atual!.Id;
        }

        using (var pdv = await AmbienteUi.IniciarAsync(raiz))
        {
            var venda = await pdv.LogarAsync();
            var servico = pdv.Servicos.GetRequiredService<ServicoVenda>();
            Assert.Equal((id, 26.98m), (servico.Atual!.Id, servico.Atual.Total));

            // A mudança depois da volta refaz a conta com as promoções da última inclusão.
            await servico.AlterarQuantidadeAsync(1, 4m, Ct);
            Assert.Equal(3.49m, servico.Atual.DescontoPromocoes);

            // Um pagamento recusado com a oferta aceita volta ao gravado, sem o desconto dela.
            await servico.IniciarPagamentoAsync(Ct);
            var pix = (await servico.FormasPagamentoAsync(Ct)).Single(f => f.Id == Pix);
            var oferta = servico.OfertaDaForma(pix)!;
            Assert.Equal((30.47m, 29.47m), (oferta.TotalAntes, oferta.TotalDepois));
            await Assert.ThrowsAsync<GenesisPDV.Core.Comum.RegraNegocioException>(() => servico.LancarPagamentoAsync(
                pix, 10m, pix: new ConfirmacaoPix("JOSE", servico.Agora, string.Empty, "L01"), oferta: oferta, ct: Ct));
            Assert.Equal(30.47m, servico.Atual.Total);
            Assert.NotNull(servico.OfertaDaForma(pix));
            Assert.NotNull(venda);
        }
    }

    [AvaloniaFact]
    public async Task O_Tab_da_pesquisa_mostra_so_os_produtos_em_promocao_com_o_preco()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        var venda = await pdv.AtivarDemonstracaoELogarAsync();
        await CadastrarAsync(pdv);
        await ItensDaCategoriaAsync(pdv);

        pdv.Tecla(Key.F2);
        await pdv.EsperarFocoAsync("CampoPesquisa");
        var pesquisa = Assert.IsType<DialogoPesquisaViewModel>(venda.Dialogo);
        pesquisa.Filtro = "promo";
        await pdv.EsperarAsync(() => pesquisa.Resultados.Count == 2, "promo");
        // A vodka com 10%: 36,00. A lata depende da quantidade: sem preço de uma unidade.
        Assert.Equal([null, 36m], pesquisa.Resultados.Select(r => r.PrecoPromocional));

        pesquisa.Filtro = "comum";
        await pdv.EsperarAsync(() => pesquisa.Resultados.Count == 1, "comum");
        pdv.Tecla(Key.Tab);
        await pdv.EsperarAsync(() => pesquisa.SoPromocao && pesquisa.Resultados.Count == 0, "só promoção");
        Assert.Equal("Nenhum produto em promoção com este texto: Tab mostra todos.", pesquisa.Erro);
        Assert.Equal("CampoPesquisa", pdv.NomeFocado());

        // Sem texto, todos os em promoção: os dois do motor e a do promocional do cadastro da demonstração.
        pesquisa.Filtro = string.Empty;
        await pdv.EsperarAsync(() => pesquisa.Resultados.Count > 1, "em promoção");
        var nomes = pesquisa.Resultados.Select(r => r.Descricao).ToList();
        Assert.Contains("CERV PROMO LT", nomes);
        Assert.Contains("VODKA PROMO", nomes);
        Assert.DoesNotContain("GELO COMUM", nomes);
        Assert.All(pesquisa.Resultados, r => Assert.True(r.Produto.Id == Lata || r.PrecoPromocional is not null, r.Descricao));
        pdv.Captura("112-pesquisa-promocao");

        pdv.Tecla(Key.Tab);
        await pdv.EsperarAsync(() => !pesquisa.SoPromocao && pesquisa.Resultados.Any(r => r.Produto.Id == Gelo), "todos");
        Assert.Null(pesquisa.Erro);
    }

    [AvaloniaFact]
    public async Task A_consulta_e_a_tabela_de_precos_mostram_a_promocao_vigente()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        await pdv.AtivarDemonstracaoELogarAsync();
        await CadastrarAsync(pdv);
        await ItensDaCategoriaAsync(pdv);
        var servico = pdv.Servicos.GetRequiredService<ServicoConsultaPrecos>();
        var consulta = new ConsultaPrecoViewModel(servico, () => { });

        async Task<string?> PromocaoAsync(string codigo)
        {
            consulta.Codigo = codigo;
            await consulta.ConfirmarCommand.ExecuteAsync(null);
            Assert.Null(consulta.Erro);
            return consulta.Linhas.SingleOrDefault(l => l.Rotulo == "Promoção")?.Valor;
        }

        Assert.Equal("Leve 3 pague 2", await PromocaoAsync("0520"));
        Assert.Equal("36,00 · Bebidas 10%", await PromocaoAsync("0521"));
        Assert.Null(await PromocaoAsync("0522"));

        var tabela = await servico.TabelaAsync(FiltroTabelaPrecos.Nenhum, Ct);
        Assert.Equal("36,00", tabela.Single(l => l.Precos.ProdutoId == Vodka).Promocional);
        Assert.Equal(string.Empty, tabela.Single(l => l.Precos.ProdutoId == Lata).Promocional);
        Assert.Equal(string.Empty, tabela.Single(l => l.Precos.ProdutoId == Gelo).Promocional);
    }

    [AvaloniaFact]
    public async Task Com_a_chave_desligada_nada_muda_no_caixa()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        var venda = await pdv.AtivarDemonstracaoELogarAsync();
        await CadastrarAsync(pdv, ligada: false);
        await pdv.EntrarCodigoAsync("3*0520");
        await pdv.EsperarAsync(() => venda.Itens.Count == 1, "latas");
        Assert.Equal("10,47", venda.TotalTexto);

        var pagamento = await PagamentoAsync(pdv, venda);
        pagamento.EscolherFormaCommand.Execute("2");
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => venda.Dialogo is DialogoPixViewModel, "direto ao PIX");
    }

    [AvaloniaFact]
    public async Task O_debito_com_promocao_vai_a_maquininha_com_o_valor_novo()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        var venda = await pdv.AtivarDemonstracaoELogarAsync();
        await CadastrarAsync(pdv);
        var noDebito = new PromocaoRegistro
        {
            Id = Guid.CreateVersion7(),
            Nome = "Débito 2%",
            Tipo = "forma_pagamento",
            Parametros = $$"""{"forma_pagamento_id":"{{Debito:D}}","pct":"2"}""",
        };
        await GravarAsync(pdv, noDebito);
        await pdv.EntrarCodigoAsync("0522");
        var pagamento = await PagamentoAsync(pdv, venda);
        pagamento.EscolherFormaCommand.Execute("3");
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => venda.Dialogo is DialogoOfertaFormaViewModel, "oferta");
        pdv.Tecla(Key.Enter);
        await pdv.EsperarFocoAsync("CampoBandeira");
        var pos = Assert.IsType<DialogoPosViewModel>(venda.Dialogo);
        Assert.Contains("R$ 9,80", pos.Titulo, StringComparison.Ordinal);

        // Não aprovado: nada entrou na venda.
        pdv.Tecla(Key.Escape);
        await pdv.EsperarAsync(() => venda.Dialogo is DialogoPagamentoViewModel, "volta");
        Assert.Equal(("10,00", "10,00"), (pagamento.TotalTexto, pagamento.FaltaTexto));
    }

    /// <summary>
    /// A meta do PDV 32.4 (a inclusão de um item em menos de 150 ms, p95), com 50 mil produtos e 200 promoções vigentes: a
    /// medida de referência do bloco, do código lido ao item gravado, em uma venda que chega a 100 itens.
    /// </summary>
    [AvaloniaFact]
    public async Task Incluir_o_item_com_50_mil_produtos_e_200_promocoes_fica_abaixo_de_150_ms()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        await pdv.AtivarDemonstracaoELogarAsync();
        await CadastrarAsync(pdv);
        await using (var db = Banco(pdv))
        {
            await MassaAsync(db);
        }

        var servico = pdv.Servicos.GetRequiredService<ServicoVenda>();
        var tempos = new List<TimeSpan>();
        for (var i = 0; i < 100; i++)
        {
            var relogio = Stopwatch.StartNew();
            var resultado = await servico.ProcessarEntradaAsync($"{10_000 + (i * 7)}", null, Ct);
            tempos.Add(relogio.Elapsed);
            Assert.Equal(TipoResultadoEntrada.ItemIncluido, resultado.Tipo);
        }

        Assert.Equal(100, servico.Atual!.Itens.Count);
        Assert.All(servico.Atual.Itens, i => Assert.True(i.DescontoPromocao > 0m));
        var (mediana, p95) = (tempos.Order().ElementAt(50), tempos.Order().ElementAt(94));
        TestContext.Current.TestOutputHelper?.WriteLine($"inclusão: mediana {mediana.TotalMilliseconds:F1} ms, p95 {p95.TotalMilliseconds:F1} ms");
        // A máquina dos testes é dividida com outros processos: vale a mediana, e o p95 fica na saída (README, decisão 127).
        Assert.True(mediana < TetoInclusao, $"mediana {mediana.TotalMilliseconds:F1} ms");
    }

    /// <summary>A medida do F3-B66 só roda com <c>GENESISPDV_MEDIR_INCLUSAO=1</c> (README, decisão 147).</summary>
    public static bool MedirInclusao => Environment.GetEnvironmentVariable("GENESISPDV_MEDIR_INCLUSAO") == "1";

    /// <summary>
    /// A medida do F3-B36 repetida com o código final da Fase 3 (F3-B66; PDV 32.4: < 150 ms p95): a mesma massa (50 mil
    /// produtos, 200 promoções vigentes), 10 inclusões de aquecimento fora da conta e 200 medidas na mesma venda, em duas
    /// faixas de códigos (a venda que cresce até 210 itens, o pior caso da conta da promoção). Cobra o **p95**, que a máquina
    /// dividida dos testes não garante: fica fora do <c>dotnet test</c> comum e roda à mão, sozinha, na sessão e no caixa
    /// da Treino (<c>GENESISPDV_MEDIR_INCLUSAO=1</c>; o teto de <c>GENESISPDV_TETO_CONSULTA_MS</c> vale aqui também).
    /// </summary>
    [AvaloniaFact(SkipUnless = nameof(MedirInclusao), Skip = "Defina GENESISPDV_MEDIR_INCLUSAO=1 (a medida do F3-B66 cobra o p95).")]
    public async Task Medida_F3_B66_inclusao_com_50_mil_produtos_e_200_promocoes_p95_abaixo_de_150_ms()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        await pdv.AtivarDemonstracaoELogarAsync();
        await CadastrarAsync(pdv);
        await using (var db = Banco(pdv))
        {
            await MassaAsync(db);
        }

        var servico = pdv.Servicos.GetRequiredService<ServicoVenda>();
        for (var i = 0; i < 10; i++)
        {
            await servico.ProcessarEntradaAsync($"{40_000 + i}", null, Ct);
        }

        var tempos = new List<TimeSpan>();
        for (var rodada = 0; rodada < 2; rodada++)
        {
            for (var i = 0; i < 100; i++)
            {
                var relogio = Stopwatch.StartNew();
                var resultado = await servico.ProcessarEntradaAsync($"{10_000 + (rodada * 1_000) + (i * 7)}", null, Ct);
                tempos.Add(relogio.Elapsed);
                Assert.Equal(TipoResultadoEntrada.ItemIncluido, resultado.Tipo);
            }

        }

        // Os 210 itens numa venda só (cancelar pediria o supervisor): a venda grande é o pior caso da conta da promoção.
        Assert.Equal(210, servico.Atual!.Itens.Count);
        Assert.All(servico.Atual.Itens, i => Assert.True(i.DescontoPromocao > 0m));

        var ordenados = tempos.Order().ToList();
        var (mediana, p95, maximo) = (ordenados[100], ordenados[189], ordenados[^1]);
        TestContext.Current.TestOutputHelper?.WriteLine(
            $"F3-B66 inclusão ({tempos.Count}): mediana {mediana.TotalMilliseconds:F1} ms, p95 {p95.TotalMilliseconds:F1} ms, "
            + $"máximo {maximo.TotalMilliseconds:F1} ms");
        Assert.True(p95 < TetoInclusao, $"p95 {p95.TotalMilliseconds:F1} ms");
    }

    /// <summary>50 mil produtos com a categoria "DESTILADOS" e 200 promoções vigentes: 100 da categoria e 100 de 50 produtos cada.</summary>
    private static async Task MassaAsync(PdvDbContext db)
    {
        await db.Database.OpenConnectionAsync(Ct);
        var conexao = (SqliteConnection)db.Database.GetDbConnection();
        var ids = Enumerable.Range(0, 50_000).Select(_ => Guid.CreateVersion7()).ToList();
        await using var tx = await db.Database.BeginTransactionAsync(Ct);
        await CopiarAsync("produtos", $"id = '{Vodka:D}'", ids.Count, i => new()
        {
            ["id"] = ids[i].ToString("D"),
            ["codigo"] = 10_000 + i,
            ["codigo_interno"] = $"{10_000 + i}",
            ["nome"] = $"PRODUTO {i}",
        });
        await CopiarAsync("produtos_categorias", $"id = '{VinculoDaVodka:D}'", ids.Count, i => new()
        {
            ["id"] = Guid.CreateVersion7().ToString("D"),
            ["produto_id"] = ids[i].ToString("D"),
        });
        await tx.CommitAsync(Ct);

        var agora = DateTimeOffset.UtcNow;
        for (var n = 0; n < 200; n++)
        {
            var promocao = new PromocaoRegistro
            {
                Id = Guid.CreateVersion7(),
                Nome = $"Promoção {n}",
                Tipo = n % 3 == 0 ? "leve_pague" : "desconto_pct_item",
                Parametros = n % 3 == 0 ? """{"leve":3,"pague":2}""" : $$"""{"pct":"{{1 + (n % 20)}}"}""",
                CriadoEm = agora,
                AtualizadoEm = agora,
                Versao = 2,
            };
            db.Add(promocao);
            for (var i = 0; i < (n % 2 == 0 ? 1 : 50); i++)
            {
                db.Add(new PromocaoItemRegistro
                {
                    Id = Guid.CreateVersion7(),
                    PromocaoId = promocao.Id,
                    Papel = "gatilho",
                    CriadoEm = agora,
                    AtualizadoEm = agora,
                    Versao = 2,
                    CategoriaId = n % 2 == 0 ? Bebidas : null,
                    ProdutoId = n % 2 == 0 ? null : ids[(n * 50) + i],
                });
            }
        }

        await db.SaveChangesAsync(Ct);

        // Clona a linha do filtro com as colunas trocadas (SQL direto, como o pull grava).
        async Task CopiarAsync(string tabela, string filtro, int quantas, Func<int, Dictionary<string, object>> trocas)
        {
            var colunas = await db.Database.SqlQueryRaw<string>("select name as Value from pragma_table_info({0})", tabela).ToListAsync(Ct);
            await using var cmd = conexao.CreateCommand();
            cmd.Transaction = (SqliteTransaction)tx.GetDbTransaction();
            var trocadas = trocas(0).Keys.ToHashSet();
            cmd.CommandText = $"insert into {tabela} ({string.Join(", ", colunas)}) "
                              + $"select {string.Join(", ", colunas.Select(c => trocadas.Contains(c) ? "$" + c : c))} from {tabela} where {filtro}";
            for (var i = 0; i < quantas; i++)
            {
                cmd.Parameters.Clear();
                foreach (var (coluna, valor) in trocas(i))
                {
                    cmd.Parameters.AddWithValue("$" + coluna, valor);
                }

                await cmd.ExecuteNonQueryAsync(Ct);
            }
        }
    }
}
