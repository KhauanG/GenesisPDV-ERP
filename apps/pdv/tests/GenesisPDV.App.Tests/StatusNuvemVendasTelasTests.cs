using Avalonia.Headless.XUnit;
using Avalonia.Input;
using GenesisPDV.App.Servicos;
using GenesisPDV.App.ViewModels;
using GenesisPDV.App.ViewModels.Central;
using GenesisPDV.Core.Comum;
using GenesisPDV.Core.Vendas;
using GenesisPDV.Data;
using GenesisPDV.Data.Entidades;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace GenesisPDV.App.Tests;

/// <summary>
/// O caixa fica sabendo do que a nuvem mudou nas vendas dele (F3-B29; SYNC 16.3; MD 3.11.9): a projeção
/// <c>vendas_status_pdv</c> que o pull de <c>operacao</c> traz marca a linha do F12 e da aba Vendas da Central com
/// "CANCELADA NO ERP" ou "DEVOLUÇÃO NO ERP", e o caixa não oferece cancelar (Ctrl+Del, F11 › 5) nem reimprimir a cancelada;
/// a venda local nunca é regravada, e nada vai para o outbox.
/// </summary>
public class StatusNuvemVendasTelasTests
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static PdvDbContext Banco(AmbienteUi pdv) => pdv.Servicos.GetRequiredService<FabricaPdvDb>().CreateDbContext();

    /// <summary>Gelo (12,90) pago com 20,00 em dinheiro.</summary>
    private static async Task VenderAsync(AmbienteUi pdv, VendaViewModel venda)
    {
        await pdv.EntrarCodigoAsync("0044");
        pdv.Tecla(Key.F10);
        await pdv.EsperarFocoAsync("CampoValorRecebido");
        pdv.Digitar("20");
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => venda.Dialogo is null && venda.CaixaLivre, "venda finalizada");
    }

    /// <summary>As vendas pagas da sessão, da mais antiga à mais nova.</summary>
    private static async Task<List<VendaRegistro>> VendasAsync(AmbienteUi pdv)
    {
        await using var db = Banco(pdv);
        return await db.Vendas.AsNoTracking().OrderBy(v => v.Numero).ToListAsync(Ct);
    }

    /// <summary>A linha da projeção como o pull a grava (o espelho da nuvem).</summary>
    private static async Task ProjecaoAsync(AmbienteUi pdv, VendaRegistro venda, string status, string devolucao = "nenhuma", string? origem = null)
    {
        var agora = DateTimeOffset.UtcNow;
        await using var db = Banco(pdv);
        db.Set<VendaStatusPdvRegistro>().Add(new VendaStatusPdvRegistro
        {
            Id = venda.Id,
            CaixaId = venda.CaixaId,
            TerminalId = venda.TerminalId ?? Guid.Empty,
            Status = status,
            StatusFiscal = "nao_aplicavel",
            Devolucao = devolucao,
            CanceladaEm = origem is null ? null : agora.AddMinutes(-5),
            CancelamentoOrigem = origem,
            CriadoEm = agora,
            AtualizadoEm = agora,
            Versao = 9,
        });
        await db.SaveChangesAsync(Ct);
    }

    [AvaloniaFact]
    public async Task F12_mostra_cancelada_e_devolucao_no_erp_e_nao_oferece_cancelar_nem_reimprimir_a_cancelada()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        var venda = await pdv.AtivarDemonstracaoELogarAsync(fundo: "100");
        await VenderAsync(pdv, venda);
        await VenderAsync(pdv, venda);
        await VenderAsync(pdv, venda);
        var vendas = await VendasAsync(pdv);
        var (livre, devolvida, cancelada) = (vendas[0], vendas[1], vendas[2]);
        await ProjecaoAsync(pdv, cancelada, StatusVenda.Cancelada, origem: "erp");
        await ProjecaoAsync(pdv, devolvida, StatusVenda.Finalizada, devolucao: "parcial");
        var eventos = await EventosAsync(pdv);

        // F12: a mais nova (cancelada no ERP) primeiro, com o selo; a devolvida com o dela; a outra sem nada.
        pdv.Tecla(Key.F12);
        await pdv.EsperarFocoAsync("CampoFiltroVendas");
        var lista = Assert.IsType<DialogoGestaoVendasViewModel>(venda.Dialogo);
        Assert.Equal(["CANCELADA NO ERP", "DEVOLUÇÃO PARCIAL NO ERP", string.Empty], lista.Linhas.Select(l => l.Situacao));
        Assert.Equal([false, false, true], lista.Linhas.Select(l => l.Cancelavel));
        Assert.Equal([false, true, true], lista.Linhas.Select(l => l.Ativa));

        // Ctrl+Del e Ctrl+R na cancelada no ERP: as recusas, nada gravado.
        Assert.Same(lista.Linhas[0], lista.Selecionada);
        pdv.Tecla(Key.Delete, RawInputModifiers.Control);
        await AmbienteUi.Pausa();
        Assert.Equal($"A venda {cancelada.NumeroExibicao} já foi cancelada no ERP: não se cancela de novo no caixa.", lista.Erro);
        Assert.Same(lista, venda.Dialogo);
        pdv.Tecla(Key.R, RawInputModifiers.Control);
        await AmbienteUi.Pausa();
        Assert.Equal(ServicoVenda.MensagemReimpressaoCancelada, lista.Erro);

        // A devolvida se reimprime (é paga), mas não se cancela no caixa.
        pdv.Tecla(Key.Down);
        Assert.Same(lista.Linhas[1], lista.Selecionada);
        pdv.Tecla(Key.Delete, RawInputModifiers.Control);
        await AmbienteUi.Pausa();
        Assert.Contains("teve devolução registrada no ERP", lista.Erro);

        // Enter: o detalhe com o selo no título e o que o ERP fez.
        pdv.Tecla(Key.Up);
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => venda.Dialogo is DialogoDetalheVendaViewModel, "detalhe da venda");
        var detalhe = (DialogoDetalheVendaViewModel)venda.Dialogo!;
        Assert.EndsWith("· CANCELADA NO ERP", detalhe.Titulo, StringComparison.Ordinal);
        Assert.Contains(detalhe.Linhas, l => l.StartsWith("Cancelada no ERP em ", StringComparison.Ordinal));
        Assert.Contains("A devolução ao cliente foi feita lá: nada sai desta gaveta.", detalhe.Linhas);
        pdv.Tecla(Key.Escape);
        await pdv.EsperarAsync(() => venda.Dialogo is DialogoGestaoVendasViewModel, "volta à lista");
        pdv.Tecla(Key.Escape);
        await pdv.EsperarAsync(() => venda.Dialogo is null, "lista fechada");

        // F11 › 5 "Cancelar última venda": pula a cancelada e a devolvida no ERP e abre a única que se cancela.
        await venda.CancelarUltimaAsync();
        await pdv.EsperarAsync(() => venda.Dialogo is DialogoCancelarVendaFinalizadaViewModel, "cancelamento da última cancelável");
        Assert.Contains(livre.NumeroExibicao, ((DialogoCancelarVendaFinalizadaViewModel)venda.Dialogo!).Titulo);

        // O serviço recusa também sem a tela (o preparo lê a projeção).
        var servico = pdv.Servicos.GetRequiredService<ServicoVenda>();
        var recusa = await Assert.ThrowsAsync<RegraNegocioException>(() => servico.PrepararCancelamentoAsync(cancelada.Id, Ct));
        Assert.Contains("já foi cancelada no ERP", recusa.Message);

        // A venda local continua como o caixa a gravou, e nada foi para o outbox.
        Assert.All(await VendasAsync(pdv), v => Assert.Equal(StatusVenda.Finalizada, v.Status));
        Assert.Equal(eventos, await EventosAsync(pdv));
    }

    [AvaloniaFact]
    public async Task Aba_vendas_da_central_mostra_o_selo_da_nuvem_e_o_filtro_pagas_tira_a_cancelada_no_erp()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        var venda = await pdv.AtivarDemonstracaoELogarAsync(fundo: "100");
        await VenderAsync(pdv, venda);
        await VenderAsync(pdv, venda);
        var vendas = await VendasAsync(pdv);
        await ProjecaoAsync(pdv, vendas[1], StatusVenda.Cancelada, origem: "erp");
        await ProjecaoAsync(pdv, vendas[0], StatusVenda.Finalizada, devolucao: "total");

        pdv.Clicar(pdv.BotaoDaBarra(VendaViewModel.TeclaCentral));
        var central = await pdv.EsperarCentralAsync();
        pdv.Tecla(Key.D1);
        await pdv.EsperarAsync(() => central.Conteudo is AbaVendasViewModel, "aba 1 Vendas");
        await pdv.EsperarFocoAsync("CampoFiltroVendasCentral");
        var aba = (AbaVendasViewModel)central.Conteudo!;
        await aba.Atualizacao;
        Assert.Equal(["CANCELADA NO ERP", "DEVOLUÇÃO NO ERP"], aba.Linhas.Select(l => l.Selo));
        Assert.All(aba.Linhas, l => Assert.True(l.TemSelo));
        Assert.Equal([true, false], aba.Linhas.Select(l => l.Cancelada));

        // Ctrl+Del: a recusa da nuvem antes de levar ao F12; Ctrl+R na cancelada no ERP: não se reimprime.
        pdv.Tecla(Key.Delete, RawInputModifiers.Control);
        await AmbienteUi.Pausa();
        Assert.Contains("já foi cancelada no ERP", aba.Erro);
        Assert.Same(central, pdv.Shell.PaginaAtual);
        pdv.Tecla(Key.R, RawInputModifiers.Control);
        await AmbienteUi.Pausa();
        Assert.Equal(ServicoVenda.MensagemReimpressaoCancelada, aba.Erro);

        // F4 "Pagas": a cancelada no ERP sai; "Canceladas": entra.
        pdv.Tecla(Key.F4);
        await aba.Atualizacao;
        Assert.Equal(["DEVOLUÇÃO NO ERP"], aba.Linhas.Select(l => l.Selo));
        pdv.Tecla(Key.F4);
        await aba.Atualizacao;
        Assert.Equal(["CANCELADA NO ERP"], aba.Linhas.Select(l => l.Selo));
    }

    [AvaloniaFact]
    public async Task F11_4_e_5_nunca_escolhem_a_suspensa_do_topo_e_pulam_a_cancelada_no_erp()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        var venda = await pdv.AtivarDemonstracaoELogarAsync(fundo: "100");
        var servico = pdv.Servicos.GetRequiredService<ServicoVenda>();

        // Uma suspensa (F3-B23), que o F12 põe no topo, e nenhuma venda encerrada: o F11 › 4 e o F11 › 5 param na recusa.
        await pdv.EntrarCodigoAsync("0044");
        pdv.Tecla(Key.Space, RawInputModifiers.Control);
        await pdv.EsperarAsync(() => venda.CaixaLivre && venda.Mensagem?.Contains("suspensa", StringComparison.Ordinal) == true, "venda suspensa");
        var suspensa = Assert.Single(await servico.SuspensasAsync(Ct));
        foreach (var acao in new Func<Task>[] { venda.CancelarUltimaAsync, venda.ReimprimirUltimaAsync })
        {
            await acao();
            var sozinha = Assert.IsType<DialogoGestaoVendasViewModel>(venda.Dialogo);
            Assert.Equal(DialogoGestaoVendasViewModel.MensagemSemVendaEncerrada, sozinha.Erro);
            Assert.NotNull(Assert.Single(sozinha.Linhas).Suspensa);
            pdv.Tecla(Key.Escape);
            await pdv.EsperarAsync(() => venda.Dialogo is null, "lista fechada");
        }

        Assert.True(venda.CaixaLivre);

        // Duas pagas: a mais antiga com devolução no ERP (ainda se reimprime), a mais nova cancelada no ERP.
        await VenderAsync(pdv, venda);
        await VenderAsync(pdv, venda);
        var pagas = (await VendasAsync(pdv)).Where(v => v.Status == StatusVenda.Finalizada).ToList();
        var (devolvida, cancelada) = (pagas[0], pagas[1]);
        await ProjecaoAsync(pdv, cancelada, StatusVenda.Cancelada, origem: "erp");
        await ProjecaoAsync(pdv, devolvida, StatusVenda.Finalizada, devolucao: "parcial");

        // F11 › 4: pula a suspensa do topo e a cancelada no ERP e reimprime a devolvida (D143 item 4).
        await venda.ReimprimirUltimaAsync();
        var lista = Assert.IsType<DialogoGestaoVendasViewModel>(venda.Dialogo);
        await pdv.EsperarAsync(() => lista.Aviso is not null || lista.Erro is not null, "reimpressão");
        Assert.Null(lista.Erro);
        Assert.Equal(devolvida.Id, lista.Selecionada?.Venda.Id);
        Assert.Contains(Fiscal.LayoutComprovanteVenda.MarcaReimpressao, venda.UltimoCupom, StringComparison.Ordinal);
        pdv.Tecla(Key.Escape);
        await pdv.EsperarAsync(() => venda.Dialogo is null, "lista fechada");

        // F11 › 5: nenhuma se cancela; a escolhida é a encerrada mais nova (com a recusa da nuvem), nunca a suspensa.
        await venda.CancelarUltimaAsync();
        lista = Assert.IsType<DialogoGestaoVendasViewModel>(venda.Dialogo);
        Assert.NotNull(lista.Linhas[0].Suspensa);
        Assert.Equal(cancelada.Id, lista.Selecionada?.Venda.Id);
        Assert.Equal($"A venda {cancelada.NumeroExibicao} já foi cancelada no ERP: não se cancela de novo no caixa.", lista.Erro);
        Assert.True(venda.CaixaLivre);
        Assert.Equal(suspensa.Id, Assert.Single(await servico.SuspensasAsync(Ct)).Id);

        // O serviço recusa a 2ª via da cancelada no ERP mesmo sem a tela (a linha da projeção que o pull traz depois que a
        // lista foi lida), também com a liberação do supervisor.
        var carlos = new LiberacaoConcedida(AutenticadorOperadorSimulado.Operadores.Single(o => o.Login == "carlos"), "Cliente pediu", DateTimeOffset.UtcNow);
        var recusa = await Assert.ThrowsAsync<RegraNegocioException>(() => servico.ReimprimirAsync(cancelada.Id, carlos, ct: Ct));
        Assert.Equal(ServicoVenda.MensagemReimpressaoCancelada, recusa.Message);

        // A venda local continua como o caixa a gravou.
        Assert.Equal(StatusVenda.Finalizada, (await VendasAsync(pdv)).Single(v => v.Id == cancelada.Id).Status);
    }

    private static async Task<int> EventosAsync(AmbienteUi pdv)
    {
        await using var db = Banco(pdv);
        return await db.EventosSaida.CountAsync(Ct);
    }
}
