using Avalonia.Headless.XUnit;
using Avalonia.Input;
using GenesisPDV.App.Servicos;
using GenesisPDV.App.ViewModels;
using GenesisPDV.App.ViewModels.Central;
using GenesisPDV.Core.Caixa;
using GenesisPDV.Data;
using GenesisPDV.Hardware.Impressora;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace GenesisPDV.App.Tests;

/// <summary>
/// O crachá do supervisor (PDV 31.3; Fase 3, F3-B27) pelas telas, com o terminal de demonstração (que tem sempre o
/// recurso da onda R3): o leitor "digita" <c>U1</c> e o Enter no campo Usuário do login e o foco vai ao PIN, sem o
/// <c>login_negado</c>; o supervisor libera o desconto passando o crachá e digitando o PIN; o campo de código da venda
/// recusa o crachá (sem o recurso, abre a pesquisa como antes); a Central imprime o crachá na térmica (F10; sem o recurso,
/// recusa com <c>MensagemCrachaIndisponivel</c> e não imprime). As regras do PIN (o bloqueio de 5 erros, o usuário
/// inativo) são as do login, no <c>LoginOfflineTests</c>; a velocidade do leitor real fica no roteiro manual da R3.
/// </summary>
public class CrachaTelasTests
{
    private static readonly Guid Carlos = Guid.Parse("019a0003-0000-7000-8000-000000000002");

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static PdvDbContext Banco(AmbienteUi pdv) => pdv.Servicos.GetRequiredService<FabricaPdvDb>().CreateDbContext();

    private static async Task<LoginViewModel> AtivarDemonstracaoAsync(AmbienteUi pdv)
    {
        if (pdv.Shell.PaginaAtual is AtivacaoViewModel)
        {
            await pdv.EsperarAsync(() => pdv.Janela.FocusManager?.GetFocusedElement() is not null, "foco no assistente");
            pdv.Tecla(Key.F8);
        }

        await pdv.EsperarAsync(() => pdv.Shell.PaginaAtual is LoginViewModel, "login");
        await pdv.EsperarFocoAsync("CampoUsuario");
        return (LoginViewModel)pdv.Shell.PaginaAtual!;
    }

    [AvaloniaFact]
    public async Task Cracha_no_login_leva_ao_PIN_libera_o_desconto_e_e_recusado_na_venda()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        var login = await AtivarDemonstracaoAsync(pdv);

        // O leitor manda "U1" e o Enter: o foco vai ao PIN, sem tentar entrar sem ele.
        pdv.Digitar("U1");
        pdv.Tecla(Key.Enter);
        await pdv.EsperarFocoAsync("CampoSenha");
        Assert.Null(login.Erro);
        await using (var db = Banco(pdv))
        {
            Assert.False(await db.LogAuditoriaLocal.AnyAsync(a => a.Acao == "login_negado", Ct));
        }

        pdv.Digitar("1234");
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => pdv.Shell.PaginaAtual is VendaViewModel or AberturaCaixaViewModel, "entrou com o crachá");
        if (pdv.Shell.PaginaAtual is AberturaCaixaViewModel)
        {
            await pdv.AbrirCaixaAsync("0");
        }

        await pdv.EsperarFocoAsync("CampoCodigo");
        var venda = (VendaViewModel)pdv.Shell.PaginaAtual!;
        Assert.Equal("MARIA", pdv.Servicos.GetRequiredService<SessaoTerminal>().Operador?.Nome);

        // O crachá no campo da venda: recusado, sem abrir a pesquisa e sem item.
        await pdv.EntrarCodigoAsync("U2");
        await pdv.EsperarAsync(() => venda.Mensagem == Cracha.MensagemNaVenda, "crachá recusado na venda");
        Assert.True(venda.MensagemEhErro);
        Assert.Null(venda.Dialogo);
        Assert.Empty(venda.Itens);

        // A liberação do desconto acima do limite: o supervisor passa o crachá e digita o PIN.
        await pdv.EntrarCodigoAsync("10*0044");
        pdv.Tecla(Key.F6);
        await AmbienteUi.Pausa();
        pdv.Tecla(Key.D2);
        await pdv.EsperarFocoAsync("CampoDesconto");
        pdv.Digitar("15%");
        pdv.Tecla(Key.Enter);
        await pdv.EsperarFocoAsync("CampoSupervisor");
        var dialogo = Assert.IsType<DialogoLiberacaoViewModel>(venda.Dialogo);
        dialogo.Pedido.Motivo = "Cliente antigo da loja";
        pdv.Digitar("U2");
        pdv.Tecla(Key.Enter);
        await pdv.EsperarFocoAsync("CampoPinSupervisor");
        Assert.Null(dialogo.Pedido.Erro);
        pdv.Digitar("4321");
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => venda.Dialogo is null, "liberado pelo crachá");
        await using (var db = Banco(pdv))
        {
            Assert.Equal(Carlos, (await db.LiberacoesVenda.SingleAsync(Ct)).AutorizadoPorId);
        }
    }

    [AvaloniaFact]
    public async Task Com_o_PIN_ja_digitado_o_Enter_do_cracha_entra_como_antes()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        var login = await AtivarDemonstracaoAsync(pdv);
        login.Senha = "1234";
        pdv.Digitar("u1");
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => pdv.Shell.PaginaAtual is VendaViewModel or AberturaCaixaViewModel, "entrou");
    }

    [AvaloniaFact]
    public async Task Sem_o_recurso_da_onda_o_cracha_na_venda_abre_a_pesquisa_como_antes()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        var venda = await pdv.AtivarDemonstracaoELogarAsync();
        await using (var db = Banco(pdv))
        {
            var identidade = await db.IdentidadeTerminal.SingleAsync(Ct);
            identidade.UrlApi = "https://api.exemplo/";
            await db.SaveChangesAsync(Ct);
        }

        await pdv.EntrarCodigoAsync("U2");
        await pdv.EsperarAsync(() => venda.Dialogo is DialogoPesquisaViewModel, "a pesquisa com o texto, como no 0.13.0");
    }

    [AvaloniaFact]
    public async Task Central_imprime_o_cracha_de_quem_entrou_na_termica()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        await AtivarDemonstracaoAsync(pdv);

        // A Central pelo login com o crachá do CARLOS (Master, com pdv.config.terminal): a aba 3 abre editando.
        await pdv.EntrarNaCentralPeloLoginAsync("U2", "4321");
        var tela = await pdv.AbrirAbaHardwareAsync();
        pdv.Tecla(Key.F10);
        await pdv.EsperarAsync(() => tela.Mensagem is not null || tela.Erro is not null, "crachá impresso");
        Assert.Null(tela.Erro);
        Assert.StartsWith("Crachá de CARLOS", tela.Mensagem, StringComparison.Ordinal);
        var impresso = pdv.Servicos.GetRequiredService<ImpressoraArquivoSimulada>().UltimoTexto!;
        Assert.Contains(LayoutCracha.Titulo, impresso, StringComparison.Ordinal);
        Assert.Contains("CARLOS", impresso, StringComparison.Ordinal);
        Assert.Contains(string.Format(System.Globalization.CultureInfo.InvariantCulture, RenderizadorEscPos.MarcaCodigoBarras, "U2"), impresso, StringComparison.Ordinal);
        Assert.IsType<AbaHardwareViewModel>(((CentralPdvViewModel)pdv.Shell.PaginaAtual!).Conteudo);
        pdv.Captura("100-cracha-central");
    }

    [AvaloniaFact]
    public async Task Sem_o_recurso_da_onda_a_Central_recusa_o_cracha_e_nao_imprime()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        await AtivarDemonstracaoAsync(pdv);
        await pdv.EntrarNaCentralPeloLoginAsync("carlos", "4321");
        var tela = await pdv.AbrirAbaHardwareAsync();

        // Fora da demonstração e sem o recurso da onda R3 (a API de antes): o caixa não aceita o crachá no login nem na
        // liberação, então o F10 recusa antes de imprimir.
        await using (var db = Banco(pdv))
        {
            var identidade = await db.IdentidadeTerminal.SingleAsync(Ct);
            identidade.UrlApi = "https://api.exemplo/";
            await db.SaveChangesAsync(Ct);
        }

        pdv.Tecla(Key.F10);
        await pdv.EsperarAsync(() => tela.Mensagem is not null || tela.Erro is not null, "crachá recusado");
        Assert.Equal(AbaHardwareViewModel.MensagemCrachaIndisponivel, tela.Erro);
        Assert.Null(tela.Mensagem);
        Assert.Null(pdv.Servicos.GetRequiredService<ImpressoraArquivoSimulada>().UltimoTexto);
    }
}
