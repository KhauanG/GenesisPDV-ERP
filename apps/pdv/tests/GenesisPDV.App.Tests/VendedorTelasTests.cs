using System.Text.Json.Nodes;
using Avalonia.Headless.XUnit;
using Avalonia.Input;
using Avalonia.Input.Raw;
using GenesisPDV.App.Servicos;
using GenesisPDV.App.ViewModels;
using GenesisPDV.Core.Vendas;
using GenesisPDV.Data;
using GenesisPDV.Data.Entidades;
using GenesisPDV.Data.Repositorios;
using GenesisPDV.Hardware.Impressora;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace GenesisPDV.App.Tests;

/// <summary>
/// Vendedor no caixa (PDV 15; Fase 3, F3-B28), só pelo teclado: com "Força escolha do vendedor" o primeiro item abre a
/// escolha e entra logo depois dela (o <c>Esc</c> o descarta); "Solicita vendedor na finalização" pede no <c>F10</c> e o
/// <c>Esc</c> segue sem; "Atendente ao invés de vendedor" troca o rótulo da tela e do cupom ("Atendente: JOÃO"); sem as
/// chaves, o padrão é o operador quando ele é vendedor; o <c>F7</c> troca e tira; a lista só tem os ativos com "É
/// Vendedor" e a loja; o <c>vendedor_id</c> sobe na venda e nos itens; sem o recurso da onda R3, o F7 bipa e a venda
/// sobe sem vendedor, como o 0.13.0. Da revisão: o <c>F2</c> com a "Força escolha" espera o vendedor; o <c>Ctrl+N</c> e
/// outro login esquecem o escolhido com o caixa livre; o <c>F10</c> com a "Força escolha" na venda sem vendedor volta aos
/// itens no <c>Esc</c>; sem vendedor na loja, o item não entra e o caixa aponta o ERP.
/// </summary>
public class VendedorTelasTests
{
    private static readonly Guid Maria = Guid.Parse("019a0003-0000-7000-8000-000000000001");
    private static readonly Guid Carlos = Guid.Parse("019a0003-0000-7000-8000-000000000002");
    private static readonly Guid Joao = Guid.Parse("01a18791-0000-7000-8000-000000000001");
    private static readonly Guid Ana = Guid.Parse("01a18791-0000-7000-8000-000000000002");
    private static readonly Guid Pedro = Guid.Parse("01a18791-0000-7000-8000-000000000003");
    private static readonly Guid OutraLoja = Guid.Parse("01a18791-0000-7000-8000-0000000000f1");
    private static readonly Guid ConfigForca = Guid.Parse("01a18791-0000-7000-8000-0000000000c1");
    private static readonly Guid ConfigSolicita = Guid.Parse("01a18791-0000-7000-8000-0000000000c2");
    private static readonly Guid ConfigAtendente = Guid.Parse("01a18791-0000-7000-8000-0000000000c3");

    private static long _versao;

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static PdvDbContext Banco(AmbienteUi pdv) => pdv.Servicos.GetRequiredService<FabricaPdvDb>().CreateDbContext();

    private static LinhaEspelho ComVersao(LinhaEspelho linha)
    {
        linha.CriadoEm = linha.AtualizadoEm = DateTimeOffset.UtcNow;
        linha.Versao = Interlocked.Increment(ref _versao);
        return linha;
    }

    /// <summary>
    /// JOÃO (vendedor da loja), ANA (da loja, sem "É vendedor") e PEDRO (vendedor de outra loja) no espelho; a MARIA da
    /// demonstração (a operadora do login) só é vendedora com <paramref name="mariaVendedora"/>.
    /// </summary>
    private static async Task UsuariosAsync(AmbienteUi pdv, VendaViewModel venda, bool mariaVendedora = false)
    {
        var loja = CatalogoDemonstracao.LojaDemonstracao;
        LinhaEspelho[] linhas =
        [
            new UsuarioRegistro { Id = Joao, Codigo = 12, Nome = "JOÃO", Login = "joao", Ativo = true, Vendedor = true },
            new UsuarioRegistro { Id = Ana, Codigo = 13, Nome = "ANA", Login = "ana", Ativo = true, Vendedor = false },
            new UsuarioRegistro { Id = Pedro, Codigo = 14, Nome = "PEDRO", Login = "pedro", Ativo = true, Vendedor = true },
            new UsuarioRegistro { Id = Maria, Codigo = 1, Nome = "MARIA", Login = "maria", Ativo = true, Vendedor = mariaVendedora },
            new UsuarioLojaRegistro { Id = Guid.CreateVersion7(), UsuarioId = Joao, LojaId = loja },
            new UsuarioLojaRegistro { Id = Guid.CreateVersion7(), UsuarioId = Ana, LojaId = loja },
            new UsuarioLojaRegistro { Id = Guid.CreateVersion7(), UsuarioId = Maria, LojaId = loja },
            new UsuarioLojaRegistro { Id = Guid.CreateVersion7(), UsuarioId = Pedro, LojaId = OutraLoja },
        ];
        await pdv.Servicos.GetRequiredService<RepositorioEspelhos>().GravarAsync(linhas.Select(ComVersao).ToList(), Ct);
        // Como depois de um pull: a tela relê os atalhos (o F7 entra na barra com o primeiro vendedor da loja).
        await venda.RecarregarAtalhosAsync();
    }

    private static Task ChaveAsync(AmbienteUi pdv, Guid id, string chave, bool ligada) =>
        pdv.Servicos.GetRequiredService<RepositorioEspelhos>().GravarAsync(
            [
                ComVersao(new ConfiguracaoRegistro
                {
                    Id = id, Escopo = "loja", LojaId = CatalogoDemonstracao.LojaDemonstracao, Chave = chave, Valor = ligada ? "true" : "false",
                }),
            ],
            Ct);

    private static async Task<JsonNode> UltimaVendaAsync(AmbienteUi pdv)
    {
        await using var db = Banco(pdv);
        var evento = await db.EventosSaida.AsNoTracking().Where(e => e.Tipo == "venda.finalizada").OrderByDescending(e => e.SequenciaTerminal).FirstAsync(Ct);
        return JsonNode.Parse(evento.Payload)!;
    }

    private static async Task<string> UltimoCupomAsync(AmbienteUi pdv)
    {
        await using var db = Banco(pdv);
        var cupom = await db.FilaImpressao.AsNoTracking().Where(f => f.TipoDocumento == "cupom").OrderByDescending(f => f.CriadoEm).FirstAsync(Ct);
        return RenderizadorEscPos.RenderizarTexto(cupom.Conteudo, 48);
    }

    private static async Task FinalizarEmDinheiroAsync(AmbienteUi pdv, VendaViewModel venda)
    {
        pdv.Tecla(Key.F10);
        await pdv.EsperarFocoAsync("CampoValorRecebido");
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => venda.CaixaLivre && venda.Dialogo is null, "venda finalizada");
    }

    [AvaloniaFact]
    public async Task Forca_escolha_abre_o_vendedor_no_primeiro_item_que_entra_depois_e_sobe_na_venda_e_nos_itens()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        var venda = await pdv.AtivarDemonstracaoELogarAsync();
        await UsuariosAsync(pdv, venda);
        await ChaveAsync(pdv, ConfigForca, ChavesConfiguracao.ForcaEscolhaVendedor, true);

        // O primeiro item espera: a lista só tem o JOÃO (a ANA não é vendedora, o PEDRO é de outra loja, a MARIA não é).
        await pdv.EntrarCodigoAsync("0044");
        await pdv.EsperarAsync(() => venda.Dialogo is DialogoVendedorViewModel { Resultados.Count: > 0 }, "a escolha do vendedor");
        var dialogo = (DialogoVendedorViewModel)venda.Dialogo!;
        Assert.Equal(ModoEscolhaVendedor.PrimeiroItem, dialogo.Modo);
        Assert.Equal([Joao], dialogo.Resultados.Select(v => v.Id));
        Assert.False(dialogo.PodeTirar);
        Assert.Empty(venda.Itens);
        await pdv.EsperarFocoAsync("CampoBuscaVendedor");
        pdv.Captura("vendedor-forca-escolha");

        // Enter: o item lido entra logo depois da escolha, com o vendedor na venda e no cabeçalho.
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => venda.Dialogo is null && venda.Itens.Count == 1, "o item guardado incluído");
        var servico = pdv.Servicos.GetRequiredService<ServicoVenda>();
        Assert.Equal(Joao, servico.Atual!.VendedorId);
        Assert.Contains("VENDEDOR: JOÃO", venda.CabecalhoVenda, StringComparison.Ordinal);

        // O segundo item não pergunta (a venda já tem vendedor); o vendedor não sai com a "Força escolha".
        await pdv.EntrarCodigoAsync("0044");
        await pdv.EsperarAsync(() => venda.Itens.Count == 1 && servico.Atual!.Itens[0].Quantidade == 2m || venda.Itens.Count == 2, "o segundo item");
        Assert.Null(venda.Dialogo);
        pdv.Tecla(Key.F7);
        await pdv.EsperarAsync(() => venda.Dialogo is DialogoVendedorViewModel { Resultados.Count: > 0 }, "o F7");
        pdv.Tecla(Key.Delete, RawInputModifiers.Control);
        await pdv.EsperarAsync(() => venda.Dialogo is DialogoVendedorViewModel { Erro: not null }, "a recusa de tirar");
        Assert.Equal(Joao, servico.Atual!.VendedorId);
        pdv.Tecla(Key.Escape);
        await pdv.EsperarAsync(() => venda.Dialogo is null, "F7 fechado");

        await FinalizarEmDinheiroAsync(pdv, venda);
        var payload = await UltimaVendaAsync(pdv);
        Assert.Equal(Joao.ToString(), (string?)payload["vendas"]!["vendedor_id"]);
        Assert.All(payload["itens_venda"]!.AsArray(), i => Assert.Equal(Joao.ToString(), (string?)i!["vendedor_id"]));
        Assert.Contains("Vendedor: JOÃO", await UltimoCupomAsync(pdv), StringComparison.Ordinal);
    }

    [AvaloniaFact]
    public async Task Forca_escolha_Esc_descarta_o_item_e_o_F7_antes_do_primeiro_item_vale_para_a_proxima_venda()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        var venda = await pdv.AtivarDemonstracaoELogarAsync();
        await UsuariosAsync(pdv, venda);
        await ChaveAsync(pdv, ConfigForca, ChavesConfiguracao.ForcaEscolhaVendedor, true);
        var servico = pdv.Servicos.GetRequiredService<ServicoVenda>();

        await pdv.EntrarCodigoAsync("0044");
        await pdv.EsperarAsync(() => venda.Dialogo is DialogoVendedorViewModel, "a escolha do vendedor");
        pdv.Tecla(Key.Escape);
        await pdv.EsperarAsync(() => venda.Dialogo is null, "escolha fechada");
        Assert.Empty(venda.Itens);
        Assert.False(servico.VendaAberta);
        Assert.StartsWith("Item não incluído", pdv.Texto("TextoMensagem"), StringComparison.Ordinal);

        // O F7 com o caixa livre guarda o vendedor da próxima venda: o item entra sem perguntar.
        pdv.Tecla(Key.F7);
        await pdv.EsperarAsync(() => venda.Dialogo is DialogoVendedorViewModel { Resultados.Count: > 0 }, "o F7 sem venda");
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => venda.Dialogo is null, "escolhido para a próxima");
        Assert.Contains("para a próxima venda", pdv.Texto("TextoMensagem"), StringComparison.Ordinal);
        await pdv.EntrarCodigoAsync("0044");
        await pdv.EsperarAsync(() => venda.Itens.Count == 1, "o item sem perguntar");
        Assert.Null(venda.Dialogo);
        Assert.Equal(Joao, servico.Atual!.VendedorId);
    }

    [AvaloniaFact]
    public async Task Forca_escolha_o_F2_espera_o_vendedor_e_abre_a_pesquisa_depois_da_escolha()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        var venda = await pdv.AtivarDemonstracaoELogarAsync();
        await UsuariosAsync(pdv, venda);
        await ChaveAsync(pdv, ConfigForca, ChavesConfiguracao.ForcaEscolhaVendedor, true);
        var servico = pdv.Servicos.GetRequiredService<ServicoVenda>();

        // F2 com o texto no campo: a pesquisa inclui o produto escolhido, então o vendedor vem antes dela (e não a guarda
        // VendedorObrigatorioException depois da escolha do produto).
        venda.CodigoEntrada = "GELO ESCAMA";
        pdv.Tecla(Key.F2);
        await pdv.EsperarAsync(() => venda.Dialogo is DialogoVendedorViewModel { Resultados.Count: > 0 }, "o vendedor antes da pesquisa");
        Assert.Equal(ModoEscolhaVendedor.PrimeiroItem, ((DialogoVendedorViewModel)venda.Dialogo!).Modo);

        // Enter: a pesquisa abre com o texto guardado, e o produto escolhido nela entra com o vendedor.
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => venda.Dialogo is DialogoPesquisaViewModel p && p.Resultados.Count > 0, "a pesquisa depois da escolha");
        var pesquisa = (DialogoPesquisaViewModel)venda.Dialogo!;
        Assert.Contains(pesquisa.Resultados, r => r.Produto.Descricao == "GELO ESCAMA 5KG");
        pesquisa.Selecionado = pesquisa.Resultados.First(r => r.Produto.Descricao == "GELO ESCAMA 5KG");
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => venda.Dialogo is null && venda.Itens.Count == 1, "o produto da pesquisa incluído");
        Assert.Equal(Joao, servico.Atual!.VendedorId);
    }

    [AvaloniaFact]
    public async Task Forca_escolha_o_Ctrl_N_e_outro_login_esquecem_o_vendedor_escolhido_com_o_caixa_livre()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        var venda = await pdv.AtivarDemonstracaoELogarAsync();
        await UsuariosAsync(pdv, venda);
        await ChaveAsync(pdv, ConfigForca, ChavesConfiguracao.ForcaEscolhaVendedor, true);
        var servico = pdv.Servicos.GetRequiredService<ServicoVenda>();

        async Task EscolherParaAProximaAsync()
        {
            pdv.Tecla(Key.F7);
            await pdv.EsperarAsync(() => venda.Dialogo is DialogoVendedorViewModel { Resultados.Count: > 0 }, "o F7 sem venda");
            pdv.Tecla(Key.Enter);
            await pdv.EsperarAsync(() => venda.Dialogo is null, "escolhido para a próxima");
            Assert.Equal(Joao, servico.VendedorAtual);
        }

        // O F7 com o caixa livre e o Ctrl+N (Nova venda com o caixa livre): a escolha é esquecida, e o primeiro item volta
        // a esperar o vendedor.
        await EscolherParaAProximaAsync();
        pdv.Tecla(Key.N, RawInputModifiers.Control);
        await pdv.EsperarAsync(() => pdv.Texto("TextoMensagem") == "Pronto para a nova venda.", "a nova venda");
        Assert.Null(servico.VendedorAtual);
        await pdv.EntrarCodigoAsync("0044");
        await pdv.EsperarAsync(() => venda.Dialogo is DialogoVendedorViewModel { Modo: ModoEscolhaVendedor.PrimeiroItem }, "o item espera de novo");
        Assert.Empty(venda.Itens);
        pdv.Tecla(Key.Escape);
        await pdv.EsperarAsync(() => venda.Dialogo is null, "item descartado");

        // A escolha vale só para o login de quem escolheu: outro login no caixa (o CARLOS; a sessão troca o operador) não
        // a herda, e o primeiro item dele espera o vendedor.
        await EscolherParaAProximaAsync();
        var sessao = pdv.Servicos.GetRequiredService<SessaoTerminal>();
        var maria = sessao.Operador!;
        sessao.Operador = new Operador(Carlos, 2, "carlos", "CARLOS", 100m, Master: true);
        Assert.Null(servico.VendedorAtual);
        await pdv.EntrarCodigoAsync("0044");
        await pdv.EsperarAsync(() => venda.Dialogo is DialogoVendedorViewModel { Modo: ModoEscolhaVendedor.PrimeiroItem }, "o item do outro login espera");
        Assert.Empty(venda.Itens);
        pdv.Tecla(Key.Escape);
        await pdv.EsperarAsync(() => venda.Dialogo is null, "item descartado");

        // De volta ao mesmo login da escolha (a mesma sessão da MARIA), o escolhido vale de novo.
        sessao.Operador = maria;
        Assert.Equal(Joao, servico.VendedorAtual);
    }

    [AvaloniaFact]
    public async Task Forca_escolha_no_F10_da_venda_sem_vendedor_o_Esc_volta_aos_itens_sem_abrir_o_pagamento()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        var venda = await pdv.AtivarDemonstracaoELogarAsync();
        await UsuariosAsync(pdv, venda);
        var servico = pdv.Servicos.GetRequiredService<ServicoVenda>();

        // A venda começou sem vendedor (a chave ligada no meio dela, como na venda recuperada de antes da chave).
        await pdv.EntrarCodigoAsync("0044");
        await pdv.EsperarAsync(() => venda.Itens.Count == 1, "item incluído");
        Assert.Null(servico.Atual!.VendedorId);
        await ChaveAsync(pdv, ConfigForca, ChavesConfiguracao.ForcaEscolhaVendedor, true);

        // F10: a "Força escolha" pede o vendedor mesmo sem o "Solicita"; o Esc não segue sem ele: volta aos itens.
        pdv.Tecla(Key.F10);
        await pdv.EsperarAsync(() => venda.Dialogo is DialogoVendedorViewModel { Modo: ModoEscolhaVendedor.Finalizacao, Resultados.Count: > 0 }, "o vendedor no F10");
        var dialogo = (DialogoVendedorViewModel)venda.Dialogo!;
        Assert.Equal("Voltar [Esc]", dialogo.TextoEsc);
        Assert.False(dialogo.PodeTirar);
        pdv.Tecla(Key.Escape);
        await pdv.EsperarAsync(() => venda.Dialogo is null, "de volta aos itens");
        await pdv.EsperarFocoAsync("CampoCodigo");
        Assert.Equal("Escolha o vendedor para concluir a venda.", pdv.Texto("TextoMensagem"));
        Assert.False(venda.CaixaLivre);
        Assert.Null(servico.Atual!.VendedorId);

        // F10 de novo e Enter: o vendedor entra e o pagamento abre.
        pdv.Tecla(Key.F10);
        await pdv.EsperarAsync(() => venda.Dialogo is DialogoVendedorViewModel { Resultados.Count: > 0 }, "o vendedor no F10 de novo");
        pdv.Tecla(Key.Enter);
        await pdv.EsperarFocoAsync("CampoValorRecebido");
        Assert.Equal(Joao, servico.Atual!.VendedorId);
    }

    [AvaloniaFact]
    public async Task Forca_escolha_sem_vendedor_na_loja_nao_inclui_o_item_e_aponta_o_ERP()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        var venda = await pdv.AtivarDemonstracaoELogarAsync();
        // Sem vendedor na loja (a demonstração não tem nenhum, D28) e a chave ligada por engano.
        await ChaveAsync(pdv, ConfigForca, ChavesConfiguracao.ForcaEscolhaVendedor, true);
        var servico = pdv.Servicos.GetRequiredService<ServicoVenda>();

        await pdv.EntrarCodigoAsync("0044");
        await pdv.EsperarAsync(() => venda.Dialogo is DialogoVendedorViewModel { Erro: not null }, "a escolha sem vendedores");
        var dialogo = (DialogoVendedorViewModel)venda.Dialogo!;
        Assert.Empty(dialogo.Resultados);
        Assert.Equal("Nenhum vendedor nesta loja (ERP › Usuários › \"É vendedor\" e a loja permitida).", dialogo.Erro);

        // O Enter não tem o que escolher (o item não entra) e o Esc descarta o item.
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => dialogo.Erro == "Nenhum vendedor para escolher.", "o Enter sem vendedor");
        Assert.Same(dialogo, venda.Dialogo);
        pdv.Tecla(Key.Escape);
        await pdv.EsperarAsync(() => venda.Dialogo is null, "escolha fechada");
        Assert.Empty(venda.Itens);
        Assert.False(servico.VendaAberta);
        Assert.StartsWith("Item não incluído", pdv.Texto("TextoMensagem"), StringComparison.Ordinal);
    }

    [AvaloniaFact]
    public async Task Solicita_na_finalizacao_pede_no_F10_o_Esc_segue_sem_e_o_atendente_troca_o_rotulo_do_cupom()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        var venda = await pdv.AtivarDemonstracaoELogarAsync();
        await UsuariosAsync(pdv, venda);
        await ChaveAsync(pdv, ConfigSolicita, ChavesConfiguracao.SolicitaVendedorFinalizacao, true);
        var servico = pdv.Servicos.GetRequiredService<ServicoVenda>();

        // Sem a "Força escolha", o item entra direto (a MARIA não é vendedora: a venda fica sem).
        await pdv.EntrarCodigoAsync("0044");
        await pdv.EsperarAsync(() => venda.Itens.Count == 1, "item incluído");
        Assert.Null(servico.Atual!.VendedorId);

        // F10: pede o vendedor; o Esc segue sem ele, para o pagamento.
        pdv.Tecla(Key.F10);
        await pdv.EsperarAsync(() => venda.Dialogo is DialogoVendedorViewModel { Modo: ModoEscolhaVendedor.Finalizacao }, "o vendedor no F10");
        pdv.Tecla(Key.Escape);
        await pdv.EsperarFocoAsync("CampoValorRecebido");
        Assert.Null(servico.Atual!.VendedorId);
        pdv.Tecla(Key.Escape);
        await pdv.EsperarAsync(() => venda.Dialogo is null, "de volta aos itens");

        // Com "Atendente ao invés de vendedor", o F10 pede o atendente; o Enter escolhe e segue ao pagamento.
        await ChaveAsync(pdv, ConfigAtendente, ChavesConfiguracao.AtendenteAoInvesVendedor, true);
        pdv.Tecla(Key.F10);
        await pdv.EsperarAsync(() => venda.Dialogo is DialogoVendedorViewModel { Resultados.Count: > 0 }, "o atendente no F10");
        Assert.Equal("Atendente da venda (antes do pagamento)", ((DialogoVendedorViewModel)venda.Dialogo!).Titulo);
        pdv.Tecla(Key.Enter);
        await pdv.EsperarFocoAsync("CampoValorRecebido");
        Assert.Equal(Joao, servico.Atual!.VendedorId);
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => venda.CaixaLivre && venda.Dialogo is null, "venda finalizada");
        var cupom = await UltimoCupomAsync(pdv);
        Assert.Contains("Atendente: JOÃO", cupom, StringComparison.Ordinal);
        Assert.DoesNotContain("Vendedor:", cupom, StringComparison.Ordinal);
    }

    [AvaloniaFact]
    public async Task Sem_as_chaves_o_padrao_e_o_operador_vendedor_o_F7_troca_e_tira_e_sem_o_recurso_o_F7_bipa()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        var venda = await pdv.AtivarDemonstracaoELogarAsync();
        await UsuariosAsync(pdv, venda, mariaVendedora: true);
        var servico = pdv.Servicos.GetRequiredService<ServicoVenda>();

        // Com vendedor na loja, o F7 entra na barra (pela ordem do padrão, depois do F6).
        Assert.Contains("F7", venda.Atalhos.Select(a => a.Tecla));

        // A MARIA é vendedora: a venda começa com ela, sem perguntar.
        await pdv.EntrarCodigoAsync("0044");
        await pdv.EsperarAsync(() => venda.Itens.Count == 1, "item incluído");
        Assert.Equal(Maria, servico.Atual!.VendedorId);

        // F7: a MARIA marcada; a busca "12" acha o JOÃO pelo código; Enter troca.
        pdv.Tecla(Key.F7);
        await pdv.EsperarAsync(() => venda.Dialogo is DialogoVendedorViewModel { Resultados.Count: 2 }, "o F7");
        var dialogo = (DialogoVendedorViewModel)venda.Dialogo!;
        Assert.Equal(Maria, dialogo.Selecionado?.Id);
        Assert.True(dialogo.PodeTirar);
        pdv.Digitar("12");
        await pdv.EsperarAsync(() => dialogo.Resultados.Count == 1 && dialogo.Selecionado?.Id == Joao, "a busca pelo código");
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => venda.Dialogo is null, "trocado");
        Assert.Equal(Joao, servico.Atual!.VendedorId);
        Assert.Contains("VENDEDOR: JOÃO", venda.CabecalhoVenda, StringComparison.Ordinal);

        // Ctrl+Del tira.
        pdv.Tecla(Key.F7);
        await pdv.EsperarAsync(() => venda.Dialogo is DialogoVendedorViewModel { Resultados.Count: > 0 }, "o F7 de novo");
        pdv.Tecla(Key.Delete, RawInputModifiers.Control);
        await pdv.EsperarAsync(() => venda.Dialogo is null, "tirado");
        Assert.Null(servico.Atual!.VendedorId);
        Assert.DoesNotContain("VENDEDOR", venda.CabecalhoVenda, StringComparison.Ordinal);
        await FinalizarEmDinheiroAsync(pdv, venda);
        Assert.Null((string?)(await UltimaVendaAsync(pdv))["vendas"]!["vendedor_id"]);
        Assert.DoesNotContain("Vendedor:", await UltimoCupomAsync(pdv), StringComparison.Ordinal);

        // Sem o recurso da onda R3 (a API voltou de versão): o F7 bipa e a venda sobe sem vendedor, como o 0.13.0.
        await using (var db = Banco(pdv))
        {
            var identidade = await db.IdentidadeTerminal.SingleAsync(Ct);
            identidade.UrlApi = "https://api.exemplo/";
            await db.SaveChangesAsync(Ct);
        }

        await venda.RecarregarAtalhosAsync();
        await pdv.EntrarCodigoAsync("0044");
        await pdv.EsperarAsync(() => venda.Itens.Count == 1, "item sem o recurso");
        Assert.Null(servico.Atual!.VendedorId);
        pdv.Tecla(Key.F7);
        await AmbienteUi.Pausa();
        Assert.Null(venda.Dialogo);
        Assert.Equal("Ação indisponível (F7 Vendedor)", pdv.Texto("TextoMensagem"));
    }
}
