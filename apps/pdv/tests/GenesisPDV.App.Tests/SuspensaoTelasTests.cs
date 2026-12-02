using Avalonia.Headless.XUnit;
using Avalonia.Input;
using Avalonia.Input.Raw;
using GenesisPDV.App.Servicos;
using GenesisPDV.App.ViewModels;
using GenesisPDV.Core.Atalhos;
using GenesisPDV.Core.Comum;
using GenesisPDV.Core.Vendas;
using GenesisPDV.Data;
using GenesisPDV.Data.Backup;
using GenesisPDV.Data.Entidades;
using GenesisPDV.Data.Repositorios;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace GenesisPDV.App.Tests;

/// <summary>
/// Suspender e recuperar a venda no caixa (PDV 22.3, 29.3, 32.3; Fase 3, F3-B23; README › decisão 110), só pelo
/// teclado: o <c>Ctrl+Espaço</c> e o "Suspender (S)" do <c>Ctrl+N</c> deixam o caixa livre, o <c>Ctrl+Shift+Espaço</c> lista as
/// suspensas (Enter recupera, Del cancela), o F12 as mostra no topo, o limite <c>pdv.limite_venda_em_aberto</c>, o
/// fechamento bloqueado que lista as suspensas (F3-Q28 = (A)), o preço de quando foi suspensa (F3-Q29 = (A)), a venda da
/// queda de outro operador que fica suspensa (32.3), as suspensas no saldo estimado e os avisos da desativação e da
/// restauração. Sem o recurso da onda R3, suspender não existe; recuperar continua.
/// </summary>
public class SuspensaoTelasTests
{
    private static readonly Guid Gelo = CatalogoDemonstracao.Produto(44);
    private static readonly Guid Brahma = CatalogoDemonstracao.Produto(123);
    private static readonly Guid Estoque = Guid.Parse("019a0006-0000-7000-8000-0000000000e2");
    private static readonly Guid Carlos = Guid.Parse("019a0003-0000-7000-8000-000000000002");

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static PdvDbContext Banco(AmbienteUi pdv) => pdv.Servicos.GetRequiredService<FabricaPdvDb>().CreateDbContext();

    private static void CtrlEspaco(AmbienteUi pdv) => pdv.Tecla(Key.Space, RawInputModifiers.Control);

    private static void CtrlShiftEspaco(AmbienteUi pdv) => pdv.Tecla(Key.Space, RawInputModifiers.Control | RawInputModifiers.Shift);

    /// <summary>A linha da loja da chave (sempre o mesmo id; a versão sobe a cada gravação, como o pull a traria).</summary>
    private static readonly Guid ConfigLimite = Guid.Parse("019a0007-0000-7000-8000-0000000000f1");

    private static long _versaoConfig;

    private static async Task ConfigurarAsync(AmbienteUi pdv, string chave, string valorJson)
    {
        var agora = DateTimeOffset.UtcNow;
        await pdv.Servicos.GetRequiredService<RepositorioEspelhos>().GravarAsync(
            [
                new ConfiguracaoRegistro
                {
                    Id = ConfigLimite, Escopo = "loja", LojaId = CatalogoDemonstracao.LojaDemonstracao, Chave = chave, Valor = valorJson,
                    CriadoEm = agora, AtualizadoEm = agora, Versao = Interlocked.Increment(ref _versaoConfig),
                },
            ],
            Ct);
    }

    /// <summary>A linha de <c>recuperar_venda</c> do espelho <c>atalhos_pdv</c> (sempre a mesma, com a versão subindo, como o pull).</summary>
    private static readonly Guid AtalhoRecuperar = Guid.Parse("019a0007-0000-7000-8000-0000000000f2");

    private static Task GravarAtalhoRecuperarAsync(AmbienteUi pdv, string tecla, bool habilitado)
    {
        var agora = DateTimeOffset.UtcNow;
        return pdv.Servicos.GetRequiredService<RepositorioEspelhos>().GravarAsync(
            [
                new AtalhoPdvRegistro
                {
                    Id = AtalhoRecuperar, LojaId = null, Acao = AcoesAtalho.RecuperarVenda, Tecla = tecla, Habilitado = habilitado, Ordem = 31,
                    CriadoEm = agora, AtualizadoEm = agora, Versao = Interlocked.Increment(ref _versaoConfig),
                },
            ],
            Ct);
    }

    private static async Task<int> AuditoriasAsync(AmbienteUi pdv, string acao)
    {
        await using var db = Banco(pdv);
        return await db.LogAuditoriaLocal.CountAsync(l => l.Acao == acao, Ct);
    }

    private static async Task<string> StatusAsync(AmbienteUi pdv, Guid vendaId)
    {
        await using var db = Banco(pdv);
        return await db.Vendas.Where(v => v.Id == vendaId).Select(v => v.Status).SingleAsync(Ct);
    }

    private static async Task SuspenderPeloCtrlEspacoAsync(AmbienteUi pdv, VendaViewModel venda)
    {
        CtrlEspaco(pdv);
        await pdv.EsperarAsync(() => venda.CaixaLivre && venda.Mensagem?.Contains("suspensa", StringComparison.Ordinal) == true, "venda suspensa");
        Assert.False(venda.MensagemEhErro);
    }

    private static async Task<DialogoVendasSuspensasViewModel> AbrirListaAsync(AmbienteUi pdv, VendaViewModel venda)
    {
        CtrlShiftEspaco(pdv);
        await pdv.EsperarAsync(() => venda.Dialogo is DialogoVendasSuspensasViewModel, "lista das suspensas");
        return (DialogoVendasSuspensasViewModel)venda.Dialogo!;
    }

    private static async Task PagarEmDinheiroAsync(AmbienteUi pdv, VendaViewModel venda, string valor)
    {
        pdv.Tecla(Key.F10);
        await pdv.EsperarFocoAsync("CampoValorRecebido");
        pdv.Digitar(valor);
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => venda.Dialogo is null && venda.CaixaLivre, "venda finalizada");
    }

    /// <summary>O handshake deixa de anunciar a R3 (a API voltou de versão), como nos testes do F8.</summary>
    private static async Task DesligarRecursoAsync(AmbienteUi pdv, VendaViewModel venda)
    {
        await using (var db = Banco(pdv))
        {
            var identidade = await db.IdentidadeTerminal.SingleAsync(Ct);
            identidade.UrlApi = "https://api.exemplo/";
            await db.SaveChangesAsync(Ct);
        }

        await venda.RecarregarAtalhosAsync();
    }

    [AvaloniaFact]
    public async Task Duas_vendas_em_paralelo_no_mesmo_caixa_a_suspensa_volta_com_o_preco_de_quando_foi_suspensa()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        var venda = await pdv.AtivarDemonstracaoELogarAsync();
        var servico = pdv.Servicos.GetRequiredService<ServicoVenda>();
        Assert.True(venda.TemAcao(AcoesAtalho.SuspenderVenda));
        // Com o Ctrl+P e o Ctrl+L na barra (F3-B26), o Ctrl+Espaço fica na tecla e no F1 (a barra cheia; D140).
        Assert.DoesNotContain(venda.Atalhos, b => b.Tecla == "Ctrl+Espaço");

        await pdv.EntrarCodigoAsync("0044");
        await pdv.EntrarCodigoAsync("7891149103102");
        var primeira = servico.Atual!;
        var total = primeira.Total;
        await SuspenderPeloCtrlEspacoAsync(pdv, venda);
        Assert.Null(servico.Atual);
        Assert.Empty(venda.Itens);
        Assert.Equal(StatusVenda.Suspensa, await StatusAsync(pdv, primeira.Id));
        Assert.Equal(1, await AuditoriasAsync(pdv, "venda_suspensa"));

        // O preço do gelo muda no ERP enquanto a venda está suspensa: a recuperada fica com o de antes (F3-Q29 = (A)).
        ProdutoRegistro gelo;
        await using (var db = Banco(pdv))
        {
            gelo = await db.Produtos.AsNoTracking().SingleAsync(p => p.Id == Gelo, Ct);
        }

        gelo.Versao++;
        gelo.PrecoVenda = 99.90m;
        await pdv.Servicos.GetRequiredService<RepositorioEspelhos>().GravarAsync([gelo], Ct);

        // O próximo cliente: outra venda, paga, com número maior.
        await pdv.EntrarCodigoAsync("7896045506873");
        var segunda = servico.Atual!;
        Assert.True(segunda.Numero > primeira.Numero);
        await PagarEmDinheiroAsync(pdv, venda, "50");

        var lista = await AbrirListaAsync(pdv, venda);
        var linha = Assert.Single(lista.Linhas);
        Assert.Equal(primeira.NumeroExibicao, linha.Numero);
        Assert.False(linha.Antiga);
        Assert.Equal(string.Empty, linha.Situacao);
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => venda.Dialogo is null && !venda.CaixaLivre, "venda recuperada");
        Assert.Equal(primeira.Id, servico.Atual!.Id);
        Assert.Equal(total, servico.Atual.Total);
        Assert.Equal(12.90m, servico.Atual.Itens[0].PrecoUnitario);
        Assert.Equal(1, await AuditoriasAsync(pdv, "venda_recuperada"));
        await PagarEmDinheiroAsync(pdv, venda, "100");

        // As duas finalizadas, a suspensa por último com o número menor; o outbox tem os dois venda.finalizada.
        Assert.Equal(StatusVenda.Finalizada, await StatusAsync(pdv, primeira.Id));
        Assert.Equal(StatusVenda.Finalizada, await StatusAsync(pdv, segunda.Id));
        await using (var db = Banco(pdv))
        {
            var eventos = await db.EventosSaida.Where(e => e.Tipo == "venda.finalizada").OrderBy(e => e.SequenciaTerminal).Select(e => e.AgregadoId).ToListAsync(Ct);
            Assert.Equal([segunda.Id, primeira.Id], eventos);
            Assert.False(await db.Set<VendaSuspensaLocal>().AnyAsync(Ct));
        }

        // Sem suspensa, a lista avisa e não abre.
        CtrlShiftEspaco(pdv);
        await pdv.EsperarAsync(() => venda.Mensagem == "Nenhuma venda suspensa neste caixa.", "lista vazia");
        Assert.Null(venda.Dialogo);
    }

    [AvaloniaFact]
    public async Task Limite_de_vendas_em_aberto_recusa_a_nova_suspensao_e_zero_nao_deixa_suspender()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        var venda = await pdv.AtivarDemonstracaoELogarAsync();
        var servico = pdv.Servicos.GetRequiredService<ServicoVenda>();
        await ConfigurarAsync(pdv, ChavesConfiguracao.LimiteVendaEmAberto, "1");

        await pdv.EntrarCodigoAsync("0044");
        await SuspenderPeloCtrlEspacoAsync(pdv, venda);
        await pdv.EntrarCodigoAsync("7896045506873");
        CtrlEspaco(pdv);
        await pdv.EsperarAsync(() => venda.Mensagem == RepositorioVendas.MensagemLimiteSuspensas(1, "Ctrl+Shift+Espaço"), "limite atingido");
        Assert.True(venda.MensagemEhErro);
        Assert.Equal(StatusVenda.EmAndamento, servico.Atual!.Status);
        Assert.False(venda.CaixaLivre);
        Assert.Single(await servico.SuspensasAsync(Ct));

        // A dica da tecla é a do mapa da loja (F3-B13): trocada no ERP, a mensagem segue a nova; desligada, sai sem dica.
        await GravarAtalhoRecuperarAsync(pdv, "Ctrl+Alt+R", habilitado: true);
        await venda.RecarregarAtalhosAsync();
        CtrlEspaco(pdv);
        await pdv.EsperarAsync(() => venda.Mensagem == RepositorioVendas.MensagemLimiteSuspensas(1, "Ctrl+Alt+R"), "limite com a tecla trocada");
        await GravarAtalhoRecuperarAsync(pdv, "Ctrl+Alt+R", habilitado: false);
        await venda.RecarregarAtalhosAsync();
        CtrlEspaco(pdv);
        await pdv.EsperarAsync(() => venda.Mensagem == RepositorioVendas.MensagemLimiteSuspensas(1), "limite sem a dica");
        Assert.EndsWith("recupere ou cancele uma.", venda.Mensagem, StringComparison.Ordinal);

        await ConfigurarAsync(pdv, ChavesConfiguracao.LimiteVendaEmAberto, "0");
        CtrlEspaco(pdv);
        await pdv.EsperarAsync(() => venda.Mensagem == RepositorioVendas.MensagemSuspensaoDesligada, "suspensão desligada");
        Assert.Equal(StatusVenda.EmAndamento, servico.Atual!.Status);
    }

    [AvaloniaFact]
    public async Task Ctrl_N_com_itens_suspende_pelo_S_e_o_F12_mostra_a_suspensa_no_topo_e_recupera_pelo_Enter()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        var venda = await pdv.AtivarDemonstracaoELogarAsync();
        var servico = pdv.Servicos.GetRequiredService<ServicoVenda>();
        await pdv.EntrarCodigoAsync("7896045506873");
        await PagarEmDinheiroAsync(pdv, venda, "10");

        await pdv.EntrarCodigoAsync("0044");
        var suspensa = servico.Atual!;
        pdv.Tecla(Key.N, RawInputModifiers.Control);
        await pdv.EsperarAsync(() => venda.Dialogo is DialogoNovaVendaViewModel, "nova venda");
        Assert.True(((DialogoNovaVendaViewModel)venda.Dialogo!).PodeSuspender);
        pdv.Tecla(Key.S);
        await pdv.EsperarAsync(() => venda.CaixaLivre && venda.Dialogo is null, "suspensa pelo S");
        Assert.Equal(StatusVenda.Suspensa, await StatusAsync(pdv, suspensa.Id));

        pdv.Tecla(Key.F12);
        await pdv.EsperarAsync(() => venda.Dialogo is DialogoGestaoVendasViewModel, "gestão de vendas");
        var gestao = (DialogoGestaoVendasViewModel)venda.Dialogo!;
        Assert.Equal(2, gestao.Linhas.Count);
        Assert.Equal(suspensa.Id, gestao.Linhas[0].Venda.Id);
        Assert.Equal("SUSPENSA", gestao.Linhas[0].Situacao);
        Assert.True(gestao.Linhas[0].TemSituacao);
        Assert.Same(gestao.Linhas[0], gestao.Selecionada);
        // O filtro pelo número inteiro também acha a suspensa.
        gestao.Filtro = suspensa.Numero.ToString(System.Globalization.CultureInfo.InvariantCulture);
        await gestao.Atualizacao;
        Assert.Contains(gestao.Linhas, l => l.Venda.Id == suspensa.Id);
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => venda.Dialogo is null && !venda.CaixaLivre, "recuperada pelo F12");
        Assert.Equal(suspensa.Id, servico.Atual!.Id);
    }

    [AvaloniaFact]
    public async Task Fechamento_com_suspensa_e_bloqueado_lista_as_suspensas_e_o_Del_cancela()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        // O CARLOS tem o cancelamento da venda em andamento (o supervisor da demonstração).
        var venda = await pdv.AtivarDemonstracaoELogarAsync("2", "4321");
        var servico = pdv.Servicos.GetRequiredService<ServicoVenda>();
        await pdv.EntrarCodigoAsync("0044");
        var suspensa = servico.Atual!;
        await SuspenderPeloCtrlEspacoAsync(pdv, venda);

        // O serviço recusa antes da contagem, com a quantidade.
        var recusa = await Assert.ThrowsAsync<RegraNegocioException>(() => venda.ServicoCaixa.PrepararFechamentoAsync(ct: Ct));
        Assert.Equal(RepositorioCaixa.MensagemVendasSuspensas(1, "Ctrl+Shift+Espaço"), recusa.Message);

        // F11 › 3: a lista abre com o motivo.
        await venda.FecharCaixaAsync();
        var lista = Assert.IsType<DialogoVendasSuspensasViewModel>(venda.Dialogo);
        Assert.Equal(RepositorioCaixa.MensagemVendasSuspensas(1, "Ctrl+Shift+Espaço"), lista.Aviso);
        await AmbienteUi.Pausa();
        Assert.Equal(RepositorioCaixa.MensagemVendasSuspensas(1, "Ctrl+Shift+Espaço"), pdv.Texto("TextoAvisoSuspensas"));

        // Del: recupera e abre o cancelamento da venda inteira (o do Shift+F4).
        pdv.Tecla(Key.Delete);
        await pdv.EsperarAsync(() => venda.Dialogo is DialogoMotivoCancelamentoViewModel, "motivo do cancelamento");
        var motivo = (DialogoMotivoCancelamentoViewModel)venda.Dialogo!;
        motivo.Motivo = "Cliente não voltou ao caixa";
        await motivo.ConfirmarCommand.ExecuteAsync(null);
        await pdv.EsperarAsync(() => venda.CaixaLivre && venda.Dialogo is null, "cancelada");
        Assert.Equal(StatusVenda.Cancelada, await StatusAsync(pdv, suspensa.Id));
        Assert.Empty(await servico.SuspensasAsync(Ct));

        // Sem suspensa, o fechamento abre.
        await venda.FecharCaixaAsync();
        await pdv.EsperarAsync(() => pdv.Shell.PaginaAtual is FechamentoCaixaViewModel, "fechamento");
    }

    [AvaloniaFact]
    public async Task Ctrl_Del_no_F12_cancela_a_suspensa_como_o_Del_da_lista()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        var venda = await pdv.AtivarDemonstracaoELogarAsync("2", "4321");
        var servico = pdv.Servicos.GetRequiredService<ServicoVenda>();
        await pdv.EntrarCodigoAsync("0044");
        var suspensa = servico.Atual!;
        await SuspenderPeloCtrlEspacoAsync(pdv, venda);

        pdv.Tecla(Key.F12);
        await pdv.EsperarAsync(() => venda.Dialogo is DialogoGestaoVendasViewModel, "gestão de vendas");
        var gestao = (DialogoGestaoVendasViewModel)venda.Dialogo!;
        Assert.Equal(suspensa.Id, gestao.Selecionada!.Venda.Id);
        pdv.Tecla(Key.Delete, RawInputModifiers.Control);
        await pdv.EsperarAsync(() => venda.Dialogo is DialogoMotivoCancelamentoViewModel, "motivo do cancelamento");
        var motivo = (DialogoMotivoCancelamentoViewModel)venda.Dialogo!;
        motivo.Motivo = "Cliente desistiu da compra";
        await motivo.ConfirmarCommand.ExecuteAsync(null);
        await pdv.EsperarAsync(() => venda.CaixaLivre && venda.Dialogo is null, "cancelada");
        Assert.Equal(StatusVenda.Cancelada, await StatusAsync(pdv, suspensa.Id));
        Assert.Empty(await servico.SuspensasAsync(Ct));
    }

    [AvaloniaFact]
    public async Task Suspensa_de_outra_sessao_com_pagamento_nao_volta_e_o_Del_a_cancela_sem_evento()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        var venda = await pdv.AtivarDemonstracaoELogarAsync("2", "4321");
        var servico = pdv.Servicos.GetRequiredService<ServicoVenda>();
        await pdv.EntrarCodigoAsync("0044");
        var suspensa = servico.Atual!;
        // Parte em dinheiro e a volta aos itens: o pagamento fica lançado na suspensa.
        await servico.IniciarPagamentoAsync(Ct);
        Assert.Null(await servico.LancarDinheiroAsync(5m, Ct));
        await servico.VoltarParaItensAsync(Ct);
        await SuspenderPeloCtrlEspacoAsync(pdv, venda);
        // A suspensa de fora da sessão aberta (a da 1B sem sessão, D18, suspensa no login pelo 32.3).
        await using (var db = Banco(pdv))
        {
            await db.Vendas.Where(v => v.Id == suspensa.Id).ExecuteUpdateAsync(s => s.SetProperty(v => v.SessaoCaixaId, (Guid?)null), Ct);
        }

        var lista = await AbrirListaAsync(pdv, venda);
        Assert.Equal("OUTRA SESSÃO · COM PAGAMENTO", lista.Linhas[0].Situacao);

        // Enter: não passa para esta sessão (o dinheiro é da gaveta da outra), sem a confirmação que não levaria a nada.
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => lista.Erro == Venda.MensagemRecuperarComPagamentoDeOutraSessao, "recuperação recusada");
        Assert.Same(lista, venda.Dialogo);
        Assert.True(venda.CaixaLivre);

        // Del, como a mensagem manda: o motivo cancela a suspensa direto, sem voltar à tela.
        pdv.Tecla(Key.Delete);
        await pdv.EsperarAsync(() => venda.Dialogo is DialogoMotivoCancelamentoViewModel, "motivo do cancelamento");
        var motivo = (DialogoMotivoCancelamentoViewModel)venda.Dialogo!;
        Assert.Contains("de outra sessão de caixa", motivo.Titulo, StringComparison.Ordinal);
        motivo.Motivo = "Venda esquecida do turno anterior";
        await motivo.ConfirmarCommand.ExecuteAsync(null);
        await pdv.EsperarAsync(() => venda.Dialogo is null, "cancelada");
        Assert.True(venda.CaixaLivre);
        Assert.Null(servico.Atual);
        Assert.Contains("cancelada", venda.Mensagem, StringComparison.Ordinal);
        Assert.Equal(StatusVenda.Cancelada, await StatusAsync(pdv, suspensa.Id));
        Assert.Empty(await servico.SuspensasAsync(Ct));
        await using (var db = Banco(pdv))
        {
            // Sem o venda.cancelada (a nuvem recusaria o documento fora da sessão, como o T13), com a auditoria `cancelar`.
            Assert.False(await db.EventosSaida.AnyAsync(e => e.AgregadoId == suspensa.Id, Ct));
            var auditoria = await db.LogAuditoriaLocal.SingleAsync(l => l.Acao == "cancelar", Ct);
            Assert.Contains("suspensa em outra sessão de caixa cancelada", auditoria.Descricao, StringComparison.Ordinal);
            Assert.Equal(Carlos, auditoria.UsuarioId);
            Assert.False(await db.Set<VendaSuspensaLocal>().AnyAsync(Ct));
            Assert.All(await db.PagamentosVenda.Where(p => p.VendaId == suspensa.Id).ToListAsync(Ct), p => Assert.Equal(StatusPagamento.Cancelado, p.Status));
        }

        // O serviço não cancela por aqui a suspensa que volta à tela (a da sessão aberta segue pelo Shift+F4, com o evento).
        await pdv.EntrarCodigoAsync("0044");
        var outra = servico.Atual!;
        await SuspenderPeloCtrlEspacoAsync(pdv, venda);
        await Assert.ThrowsAsync<RegraNegocioException>(() => servico.CancelarSuspensaDeOutraSessaoAsync(outra.Id, "Motivo com mais de 15 letras", null, Ct));
        Assert.Equal(StatusVenda.Suspensa, await StatusAsync(pdv, outra.Id));
    }

    [AvaloniaFact]
    public async Task Venda_da_queda_de_outro_operador_fica_suspensa_e_quem_recupera_passa_a_responder_por_ela()
    {
        var raiz = AmbienteUi.NovaRaiz();
        Guid vendaId;
        using (var primeiro = await AmbienteUi.IniciarAsync(raiz, apagar: false))
        {
            await primeiro.AtivarDemonstracaoELogarAsync(fundo: "50");
            // A energia cai com a venda da MARIA em andamento.
            await primeiro.EntrarCodigoAsync("0044");
            vendaId = primeiro.Servicos.GetRequiredService<ServicoVenda>().Atual!.Id;
        }

        using var pdv = await AmbienteUi.IniciarAsync(raiz);
        // A suspensão do 32.3 fica fora do limite (a venda não se perde): nem o 0, que não deixa suspender, a reabre na tela.
        await ConfigurarAsync(pdv, ChavesConfiguracao.LimiteVendaEmAberto, "0");
        await pdv.EntrarAsync("2", "4321");
        await pdv.EsperarFocoAsync("PainelSessaoOutro");
        pdv.Tecla(Key.D2);
        await pdv.EsperarAsync(() => pdv.Shell.PaginaAtual is VendaViewModel, "operar no caixa da MARIA");
        var venda = (VendaViewModel)pdv.Shell.PaginaAtual!;
        await pdv.EsperarAsync(() => venda.Mensagem?.Contains("ficou suspensa", StringComparison.Ordinal) == true, "aviso da suspensa");
        Assert.True(venda.CaixaLivre);
        Assert.False(venda.VendaRecuperada);
        Assert.Equal(StatusVenda.Suspensa, await StatusAsync(pdv, vendaId));
        await using (var db = Banco(pdv))
        {
            var auditoria = await db.LogAuditoriaLocal.SingleAsync(l => l.Acao == "venda_suspensa", Ct);
            Assert.Equal(Carlos, auditoria.UsuarioId);
            Assert.Contains("outro operador", auditoria.Descricao, StringComparison.Ordinal);
        }

        var lista = await AbrirListaAsync(pdv, venda);
        Assert.Single(lista.Linhas);
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => !venda.CaixaLivre, "recuperada");
        var servico = pdv.Servicos.GetRequiredService<ServicoVenda>();
        Assert.Equal(vendaId, servico.Atual!.Id);
        Assert.Equal(Carlos, servico.Atual.OperadorId);
    }

    [AvaloniaFact]
    public async Task Suspensa_de_outra_sessao_so_volta_com_a_confirmacao_e_passa_para_a_sessao_atual()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        var venda = await pdv.AtivarDemonstracaoELogarAsync();
        var servico = pdv.Servicos.GetRequiredService<ServicoVenda>();
        await pdv.EntrarCodigoAsync("0044");
        var suspensa = servico.Atual!;
        await SuspenderPeloCtrlEspacoAsync(pdv, venda);
        // A suspensa de fora da sessão aberta (o banco de antes do caixa aberto, D18): a lista a marca.
        await using (var db = Banco(pdv))
        {
            await db.Vendas.Where(v => v.Id == suspensa.Id).ExecuteUpdateAsync(s => s.SetProperty(v => v.SessaoCaixaId, (Guid?)null), Ct);
        }

        var lista = await AbrirListaAsync(pdv, venda);
        Assert.True(lista.Linhas[0].DeOutraSessao);
        Assert.Contains("OUTRA SESSÃO", lista.Linhas[0].Situacao, StringComparison.Ordinal);
        // O serviço não transfere sem a confirmação.
        var semConfirmar = await Assert.ThrowsAsync<RegraNegocioException>(() => servico.RecuperarSuspensaAsync(suspensa.Id, ct: Ct));
        Assert.Equal(ServicoVenda.MensagemConfirmarOutraSessao, semConfirmar.Message);

        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => venda.Dialogo is DialogoConfirmacaoViewModel, "confirmação");
        pdv.Tecla(Key.S);
        await pdv.EsperarAsync(() => !venda.CaixaLivre && venda.Dialogo is null, "recuperada na sessão atual");
        Assert.Equal(pdv.Servicos.GetRequiredService<SessaoTerminal>().SessaoCaixaId, servico.Atual!.SessaoCaixaId);
    }

    [AvaloniaFact]
    public async Task Sem_o_recurso_da_onda_suspender_bipa_e_a_suspensa_que_ficou_ainda_volta()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        var venda = await pdv.AtivarDemonstracaoELogarAsync();
        var servico = pdv.Servicos.GetRequiredService<ServicoVenda>();
        await pdv.EntrarCodigoAsync("0044");
        var suspensa = servico.Atual!;
        await SuspenderPeloCtrlEspacoAsync(pdv, venda);

        // A API voltou de versão com a venda suspensa: recuperar continua (ela bloqueia o fechamento), suspender não.
        await DesligarRecursoAsync(pdv, venda);
        Assert.False(venda.TemAcao(AcoesAtalho.SuspenderVenda));
        Assert.True(venda.TemAcao(AcoesAtalho.RecuperarVenda));
        Assert.DoesNotContain(venda.Atalhos, b => b.Tecla == "Ctrl+Espaço");
        Assert.Contains(venda.Atalhos, b => b.Tecla == "Ctrl+Shift+Espaço");
        await AbrirListaAsync(pdv, venda);
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => !venda.CaixaLivre, "recuperada sem o recurso");
        Assert.Equal(suspensa.Id, servico.Atual!.Id);

        // Sem suspensa e sem o recurso, as duas teclas bipam e saem da barra; o Ctrl+N não oferece o S.
        CtrlEspaco(pdv);
        await pdv.EsperarAsync(() => venda.Mensagem?.Contains(VendaViewModel.MensagemAcaoIndisponivel, StringComparison.Ordinal) == true, "bipe");
        Assert.Equal(StatusVenda.EmAndamento, servico.Atual!.Status);
        Assert.False(venda.TemAcao(AcoesAtalho.RecuperarVenda));
        Assert.DoesNotContain(venda.Atalhos, b => b.Tecla == "Ctrl+Shift+Espaço");
        pdv.Tecla(Key.N, RawInputModifiers.Control);
        await pdv.EsperarAsync(() => venda.Dialogo is DialogoNovaVendaViewModel, "nova venda");
        Assert.False(((DialogoNovaVendaViewModel)venda.Dialogo!).PodeSuspender);
        await Assert.ThrowsAsync<RegraNegocioException>(() => servico.SuspenderAsync(Ct));
    }

    [AvaloniaFact]
    public async Task Suspensas_contam_no_saldo_estimado_e_avisam_na_desativacao_e_na_restauracao()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        var venda = await pdv.AtivarDemonstracaoELogarAsync();
        var agora = DateTimeOffset.UtcNow;
        await using (var db = Banco(pdv))
        {
            db.Set<SaldoEstoqueRegistro>().Add(new SaldoEstoqueRegistro
            {
                Id = Guid.CreateVersion7(),
                EstoqueId = Estoque,
                ProdutoId = Brahma,
                TipoEstoqueId = Guid.CreateVersion7(),
                Quantidade = 3m,
                Versao = 10,
                CriadoEm = agora,
                AtualizadoEm = agora,
            });
            await db.SaveChangesAsync(Ct);
        }

        await pdv.Servicos.GetRequiredService<RepositorioEspelhos>().GravarAsync(
            [
                new LojaRegistro
                {
                    Id = CatalogoDemonstracao.LojaDemonstracao, Codigo = 1, Nome = "Loja 1", EstoqueId = Estoque, Ativa = true, UsaPdv = true,
                    CriadoEm = agora, AtualizadoEm = agora, Versao = 2,
                },
            ],
            Ct);
        // O estoque é do terminal real (a demonstração não tem saldo): a sessão em memória vira "real", como na pesquisa.
        var sessao = pdv.Servicos.GetRequiredService<SessaoTerminal>();
        var real = new IdentidadeTerminal
        {
            Id = sessao.Identidade!.Id,
            TerminalId = sessao.Identidade.TerminalId,
            LojaId = sessao.Identidade.LojaId,
            CaixaId = sessao.Identidade.CaixaId,
            NumeroCaixa = sessao.Identidade.NumeroCaixa,
            UrlApi = "https://api.exemplo/",
            AtivadoEm = sessao.Identidade.AtivadoEm,
            NomeMaquina = sessao.Identidade.NomeMaquina,
        };
        sessao.Identidade = real;

        // 2 latas na suspensa: a próxima venda de 2 já fica sem saldo (3 − 2 − 2), com o aviso âmbar.
        await pdv.EntrarCodigoAsync("2*7891149103102");
        Assert.Null(venda.AlertaEstoque);
        await SuspenderPeloCtrlEspacoAsync(pdv, venda);

        // A coluna de estoque da pesquisa (F2, pdv.exibe_estoque_busca ligada por padrão) também desconta a suspensa: 3 − 2.
        pdv.Tecla(Key.F2);
        await pdv.EsperarFocoAsync("CampoPesquisa");
        pdv.Digitar("brahma");
        var pesquisa = Assert.IsType<DialogoPesquisaViewModel>(venda.Dialogo);
        await pdv.EsperarAsync(() => pesquisa.Resultados.Any(l => l.Produto.Id == Brahma), "Brahma na pesquisa");
        Assert.True(pesquisa.ExibeEstoque);
        Assert.Equal("1", pesquisa.Resultados.First(l => l.Produto.Id == Brahma && l.EstoqueTexto is not null).EstoqueTexto);
        pdv.Tecla(Key.Escape);
        await pdv.EsperarAsync(() => venda.Dialogo is null, "pesquisa fechada");

        await pdv.EntrarCodigoAsync("2*7891149103102");
        Assert.StartsWith("Estoque insuficiente: CERV BRAHMA", venda.AlertaEstoque, StringComparison.Ordinal);

        // A desativação avisa que a suspensa não sobe à nuvem nem é esperada.
        var desativacao = new DesativacaoViewModel(pdv.Shell);
        await desativacao.Suspensas;
        Assert.Equal(DesativacaoViewModel.MensagemSuspensas(1, comPagamento: false), desativacao.AvisoSuspensas);

        // A restauração avisa que as suspensas de agora ficam só no arquivo guardado.
        var conferido = new ConferenciaRestauracao("backup.zip", Guid.CreateVersion7(), 10, 0, SuspensasEmUso: 1, SuspensasBackup: 0);
        Assert.Contains("1 venda(s) suspensa(s)", RestaurarBackupViewModel.AvisoSuspensas(conferido), StringComparison.Ordinal);
        Assert.Contains("antes-restauracao", RestaurarBackupViewModel.AvisoSuspensas(conferido), StringComparison.Ordinal);
        Assert.Contains("voltam à lista", RestaurarBackupViewModel.AvisoSuspensas(conferido with { SuspensasEmUso = 0, SuspensasBackup = 2 }), StringComparison.Ordinal);
        Assert.Equal(string.Empty, RestaurarBackupViewModel.AvisoSuspensas(conferido with { SuspensasEmUso = 0 }));
    }
}
