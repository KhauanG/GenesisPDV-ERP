using System.Collections.Concurrent;
using Avalonia.Headless.XUnit;
using Avalonia.Input;
using Avalonia.Input.Raw;
using GenesisPDV.App.Servicos;
using GenesisPDV.App.ViewModels;
using GenesisPDV.Core.Caixa;
using GenesisPDV.Core.Comum;
using GenesisPDV.Core.Vendas;
using GenesisPDV.Data;
using GenesisPDV.Data.Backup;
using GenesisPDV.Data.Entidades;
using GenesisPDV.Data.Repositorios;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;

namespace GenesisPDV.App.Tests;

/// <summary>
/// As correções da 0.14.1 no caixa (README › decisões 118 a 125), só pelo teclado: a venda já paga finaliza com F10 ou Enter,
/// também depois da queda; o troco alto pede a tecla S e o código bipado no valor é recusado; "1.500" em dinheiro não vira
/// 1,50; o F4 não tira o casco sozinho; o supervisor do cartão é pedido antes da maquininha; o multiplicador não passa para
/// outra venda; as telas que saíram são encerradas; e o backup periódico não morre na primeira falha.
/// </summary>
public class CorrecoesCacaTelasTests
{
    private static readonly Guid DebitoComSenha = Guid.Parse("019a0004-0000-7000-8000-000000000151");
    private static readonly Guid DebitoComCliente = Guid.Parse("019a0004-0000-7000-8000-000000000152");
    private static readonly Guid Carlos = Guid.Parse("019a0003-0000-7000-8000-000000000002");

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static PdvDbContext Banco(AmbienteUi pdv) => pdv.Servicos.GetRequiredService<FabricaPdvDb>().CreateDbContext();

    private static ServicoVenda Servico(AmbienteUi pdv) => pdv.Servicos.GetRequiredService<ServicoVenda>();

    private static Task GravarAsync(AmbienteUi pdv, params LinhaEspelho[] linhas)
    {
        foreach (var linha in linhas)
        {
            linha.CriadoEm = linha.AtualizadoEm = DateTimeOffset.UtcNow;
            linha.Versao = 1;
        }

        return pdv.Servicos.GetRequiredService<RepositorioEspelhos>().GravarAsync(linhas, Ct);
    }

    private static async Task<DialogoPagamentoViewModel> PagamentoAsync(AmbienteUi pdv, VendaViewModel venda)
    {
        pdv.Tecla(Key.F10);
        await pdv.EsperarFocoAsync("CampoValorRecebido");
        return Assert.IsType<DialogoPagamentoViewModel>(venda.Dialogo);
    }

    private static void DigitarNoLugar(AmbienteUi pdv, string texto)
    {
        pdv.Tecla(Key.A, RawInputModifiers.Control);
        pdv.Digitar(texto);
    }

    private static Task FinalizadaAsync(AmbienteUi pdv, VendaViewModel venda) =>
        pdv.EsperarAsync(() => venda.CaixaLivre && venda.Dialogo is null, "venda finalizada");

    private static async Task ExecutarSqlAsync(AmbienteUi pdv, string sql)
    {
        await using var db = Banco(pdv);
#pragma warning disable EF1002 // SQL fixo do teste
        await db.Database.ExecuteSqlRawAsync(sql, Ct);
#pragma warning restore EF1002
    }

    [AvaloniaFact]
    public async Task Venda_paga_que_nao_finalizou_volta_da_queda_e_o_F10_finaliza_sem_cobrar_de_novo()
    {
        var raiz = AmbienteUi.NovaRaiz();
        using (var antes = await AmbienteUi.IniciarAsync(raiz, apagar: false))
        {
            await antes.AtivarDemonstracaoELogarAsync();
            await antes.EntrarCodigoAsync("0044");
            await PagamentoAsync(antes, (VendaViewModel)antes.Shell.PaginaAtual!);
            // A queda entre o pagamento gravado e a finalização: a segunda gravação não acontece.
            await ExecutarSqlAsync(antes, "create trigger queda before update of status on vendas when new.status = 'finalizada' begin select raise(abort, 'queda'); end");
            await Assert.ThrowsAnyAsync<Exception>(() => Servico(antes).LancarDinheiroAsync(20m, Ct));
        }

        using var pdv = await AmbienteUi.IniciarAsync(raiz);
        await ExecutarSqlAsync(pdv, "drop trigger queda");
        var venda = await pdv.LogarAsync();
        Assert.True(Servico(pdv).Atual!.Quitada);
        Assert.Equal("Venda recuperada após interrupção: ela já está paga. F10 finaliza.", pdv.Texto("TextoMensagem"));

        pdv.Tecla(Key.F10);
        await FinalizadaAsync(pdv, venda);
        await using var banco = Banco(pdv);
        Assert.Equal(StatusVenda.Finalizada, (await banco.Vendas.AsNoTracking().SingleAsync(Ct)).Status);
        Assert.Equal(12.90m, (await banco.PagamentosVenda.AsNoTracking().SingleAsync(Ct)).Valor);
        Assert.Equal(1, await banco.EventosSaida.CountAsync(e => e.Tipo == "venda.finalizada", Ct));
    }

    [AvaloniaTheory]
    [InlineData(Key.Enter)]
    [InlineData(Key.F10)]
    public async Task Com_a_tela_de_pagamento_aberta_e_a_venda_paga_o_Enter_e_o_F10_finalizam(Key tecla)
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        var venda = await pdv.AtivarDemonstracaoELogarAsync();
        await pdv.EntrarCodigoAsync("0044");
        var pagamento = await PagamentoAsync(pdv, venda);

        // Com saldo a pagar, o F10 não lança nada.
        pdv.Tecla(Key.F10);
        await AmbienteUi.Pausa();
        Assert.Same(pagamento, venda.Dialogo);
        Assert.Empty(Servico(pdv).Atual!.PagamentosAtivos);

        Servico(pdv).Atual!.LancarPagamento(pagamento.Forma!, 12.90m, DateTimeOffset.UtcNow);
        pagamento.Recarregar();
        Assert.Equal(DialogoPagamentoViewModel.MensagemQuitada, pagamento.Erro);
        pdv.Tecla(tecla);
        await FinalizadaAsync(pdv, venda);
        await using var banco = Banco(pdv);
        Assert.Equal(1, await banco.EventosSaida.CountAsync(e => e.Tipo == "venda.finalizada", Ct));
    }

    [AvaloniaFact]
    public async Task Troco_acima_do_maximo_so_segue_com_a_tecla_S_e_o_codigo_de_barras_no_valor_e_recusado()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        var venda = await pdv.AtivarDemonstracaoELogarAsync();
        await pdv.EntrarCodigoAsync("0044");
        var pagamento = await PagamentoAsync(pdv, venda);

        // O leitor no campo do valor: o EAN e o Enter dele.
        DigitarNoLugar(pdv, "7891149103102");
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => pagamento.Erro is not null, "código recusado");
        Assert.Contains("código de barras", pagamento.Erro, StringComparison.Ordinal);
        Assert.Same(pagamento, venda.Dialogo);

        // R$ 512,90 dá os R$ 500,00 do padrão (passa); R$ 512,91 pede a confirmação.
        DigitarNoLugar(pdv, "512,91");
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => venda.Dialogo is DialogoTrocoAltoViewModel, "troco alto");
        Assert.Equal("Troco de R$ 500,01. Confirma?", pdv.Texto("TextoTrocoAlto"));
        pdv.Captura("99-troco-alto");
        pdv.Tecla(Key.Enter);
        await AmbienteUi.Pausa();
        Assert.IsType<DialogoTrocoAltoViewModel>(venda.Dialogo);
        Assert.Empty(Servico(pdv).Atual!.PagamentosAtivos);
        pdv.Tecla(Key.Escape);
        await pdv.EsperarFocoAsync("CampoValorRecebido");
        Assert.Same(pagamento, venda.Dialogo);

        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => venda.Dialogo is DialogoTrocoAltoViewModel, "troco alto de novo");
        pdv.Tecla(Key.S);
        await FinalizadaAsync(pdv, venda);
        Assert.Equal("TROCO R$ 500,01", venda.TrocoTexto);
    }

    [AvaloniaFact]
    public async Task Troco_maximo_da_loja_vale_no_lugar_do_padrao()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        var venda = await pdv.AtivarDemonstracaoELogarAsync();
        await GravarAsync(pdv, new ConfiguracaoRegistro
        {
            Id = Guid.CreateVersion7(),
            Escopo = "loja",
            LojaId = CatalogoDemonstracao.LojaDemonstracao,
            Chave = ChavesConfiguracao.TrocoMaximo,
            Valor = "\"50.00\"",
        });
        await pdv.EntrarCodigoAsync("0044");
        await PagamentoAsync(pdv, venda);
        DigitarNoLugar(pdv, "100");
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => venda.Dialogo is DialogoTrocoAltoViewModel, "troco acima do máximo da loja");
        pdv.Tecla(Key.Escape);
        await pdv.EsperarFocoAsync("CampoValorRecebido");
        DigitarNoLugar(pdv, "62,90");
        pdv.Tecla(Key.Enter);
        await FinalizadaAsync(pdv, venda);
        Assert.Equal("TROCO R$ 50,00", venda.TrocoTexto);
    }

    [AvaloniaFact]
    public async Task Ponto_ambiguo_no_fundo_e_no_pagamento_e_recusado_dizendo_como_digitar()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        await pdv.EsperarAsync(() => pdv.Janela.FocusManager?.GetFocusedElement() is not null, "foco no assistente");
        pdv.Tecla(Key.F8);
        await pdv.EsperarAsync(() => pdv.Shell.PaginaAtual is LoginViewModel, "login");
        await pdv.EntrarAsync("1", "1234");
        await pdv.EsperarAsync(() => pdv.Shell.PaginaAtual is AberturaCaixaViewModel, "abertura");
        await pdv.EsperarFocoAsync("CampoFundo");
        var abertura = (AberturaCaixaViewModel)pdv.Shell.PaginaAtual!;
        abertura.Fundo = "1.500";
        pdv.Tecla(Key.Enter);
        await AmbienteUi.Pausa();
        Assert.Same(abertura, pdv.Shell.PaginaAtual);
        Assert.Contains("digite 1500 ou 1.500,00", abertura.Erro, StringComparison.Ordinal);
        await pdv.AbrirCaixaAsync("1.500,00");
        await using (var banco = Banco(pdv))
        {
            Assert.Equal(1500m, (await banco.SessoesCaixa.AsNoTracking().SingleAsync(Ct)).FundoTroco);
        }

        var venda = (VendaViewModel)pdv.Shell.PaginaAtual!;
        await pdv.EsperarFocoAsync("CampoCodigo");
        await pdv.EntrarCodigoAsync("0044");
        var pagamento = await PagamentoAsync(pdv, venda);
        DigitarNoLugar(pdv, "1.500");
        Assert.Contains("digite 1500 ou 1.500,00", pagamento.Erro, StringComparison.Ordinal);
        pdv.Tecla(Key.Enter);
        await AmbienteUi.Pausa();
        Assert.Same(pagamento, venda.Dialogo);
        Assert.Empty(Servico(pdv).Atual!.PagamentosAtivos);
    }

    [AvaloniaFact]
    public async Task F4_na_linha_do_casco_manda_ao_item_cheio_sem_pedir_o_supervisor()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        var venda = await pdv.AtivarDemonstracaoELogarAsync();
        await pdv.EntrarCodigoAsync("0600");
        await pdv.EsperarFocoAsync("CampoCascosTrazidos");
        DigitarNoLugar(pdv, "0");
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => venda.Dialogo is null && venda.Itens.Count == 2, "casco cobrado");

        venda.ItemSelecionado = venda.Itens[1];
        pdv.Tecla(Key.F4);
        await pdv.EsperarAsync(() => venda.Mensagem == Venda.MensagemCascoPeloItemCheio, "casco recusado");
        Assert.Null(venda.Dialogo);
        Assert.False(venda.Itens[1].Cancelado);
        Assert.Equal("12,40", pdv.Texto("TextoTotal"));

        // Pela janela do item, a recusa sai nela mesma (a barra fica atrás do véu), sem o diálogo do cancelamento.
        venda.AbrirItemCommand.Execute(venda.Itens[1]);
        var janela = Assert.IsType<DialogoItemViewModel>(venda.Dialogo);
        await janela.RemoverItemCommand.ExecuteAsync(null);
        Assert.Same(janela, venda.Dialogo);
        Assert.Equal(Venda.MensagemCascoPeloItemCheio, janela.Erro);
        await pdv.EsperarAsync(() => pdv.Texto("TextoErroItem") == Venda.MensagemCascoPeloItemCheio, "recusa na janela");
        Assert.False(venda.Itens[1].Cancelado);
        pdv.Tecla(Key.Escape);
        await pdv.EsperarAsync(() => venda.Dialogo is null, "janela fechada");

        // O caminho que a mensagem ensina: F3 no cheio com a mesma quantidade pergunta de novo, e o casco sai com a devolução.
        venda.ItemSelecionado = venda.Itens[0];
        pdv.Tecla(Key.F3);
        await pdv.EsperarFocoAsync("CampoQuantidade");
        DigitarNoLugar(pdv, "1");
        pdv.Tecla(Key.Enter);
        await pdv.EsperarFocoAsync("CampoCascosTrazidos");
        DigitarNoLugar(pdv, "1");
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => venda.Dialogo is null, "casco devolvido");
        Assert.Equal("9,90", pdv.Texto("TextoTotal"));
        Assert.Equal(1m, Assert.Single(Servico(pdv).Atual!.ResumoVasilhames()).Devolvidos);
    }

    [AvaloniaFact]
    public async Task Cartao_com_supervisor_pede_a_liberacao_antes_da_maquininha_e_o_que_exige_cliente_nem_chega_nela()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        var venda = await pdv.AtivarDemonstracaoELogarAsync();
        await GravarAsync(pdv,
            new FormaPagamentoRegistro
            {
                Id = DebitoComSenha,
                Descricao = "Débito com senha",
                Ordem = 2,
                TipoForma = "cartao_debito",
                MeioPagamentoFiscal = "04",
                Integracao = "pos_externo",
                ExigeSupervisor = true,
            },
            new FormaPagamentoLojaRegistro { Id = Guid.CreateVersion7(), FormaPagamentoId = DebitoComSenha },
            new FormaPagamentoRegistro
            {
                Id = DebitoComCliente,
                Descricao = "Débito com cliente",
                Ordem = 3,
                TipoForma = "cartao_debito",
                MeioPagamentoFiscal = "04",
                Integracao = "pos_externo",
                ExigePessoa = true,
            },
            new FormaPagamentoLojaRegistro { Id = Guid.CreateVersion7(), FormaPagamentoId = DebitoComCliente });
        await pdv.EntrarCodigoAsync("0044");
        var pagamento = await PagamentoAsync(pdv, venda);

        pagamento.FormaSelecionada = pagamento.Formas.Single(f => f.Forma.Id == DebitoComCliente);
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => pagamento.Erro is not null, "falta o cliente");
        Assert.Contains("exige o cliente", pagamento.Erro, StringComparison.Ordinal);
        Assert.Same(pagamento, venda.Dialogo);

        // Negada: nada passou na maquininha e a tela de pagamento volta.
        pagamento.FormaSelecionada = pagamento.Formas.Single(f => f.Forma.Id == DebitoComSenha);
        pdv.Tecla(Key.Enter);
        await pdv.EsperarFocoAsync("CampoSupervisor");
        pdv.Tecla(Key.Escape);
        await pdv.EsperarFocoAsync("CampoValorRecebido");
        Assert.Same(pagamento, venda.Dialogo);

        // Liberada: a maquininha, e o pagamento sai com quem autorizou, sem pedir de novo.
        pdv.Tecla(Key.Enter);
        await pdv.EsperarFocoAsync("CampoSupervisor");
        var liberacao = Assert.IsType<DialogoLiberacaoViewModel>(venda.Dialogo);
        liberacao.Pedido.Usuario = "2";
        liberacao.Pedido.Pin = "4321";
        liberacao.Pedido.Motivo = "Cartão da empresa";
        pdv.Tecla(Key.Enter);
        await pdv.EsperarFocoAsync("CampoBandeira");
        Assert.IsType<DialogoPosViewModel>(venda.Dialogo).Bandeira = "1";
        pdv.Tecla(Key.Enter);
        await FinalizadaAsync(pdv, venda);
        await using var banco = Banco(pdv);
        var pago = await banco.PagamentosVenda.AsNoTracking().SingleAsync(Ct);
        Assert.Equal(("cartao_debito", 12.90m, (Guid?)Carlos), (pago.TipoForma, pago.Valor, pago.AutorizadoPorId));
    }

    [AvaloniaFact]
    public async Task Multiplicador_fixado_nao_passa_para_a_venda_seguinte_e_o_Esc_da_pesquisa_desfaz_o_que_veio_no_codigo()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        var venda = await pdv.AtivarDemonstracaoELogarAsync();
        await pdv.EntrarCodigoAsync("0044");
        venda.MultiplicadorPendente = 5m;
        await PagamentoAsync(pdv, venda);
        pdv.Tecla(Key.Enter);
        await FinalizadaAsync(pdv, venda);
        Assert.Null(venda.MultiplicadorPendente);

        await pdv.EntrarCodigoAsync("0044");
        venda.MultiplicadorPendente = 7m;
        var sessao = pdv.Servicos.GetRequiredService<SessaoTerminal>();
        sessao.Operador = sessao.Operador! with { Permissoes = new HashSet<string>(PermissoesPdv.PerfilOperador, StringComparer.Ordinal) { PermissoesPdv.CancelarVendaAberta } };
        pdv.Tecla(Key.F4, RawInputModifiers.Shift);
        await pdv.EsperarAsync(() => venda.Dialogo is DialogoMotivoCancelamentoViewModel, "motivo do cancelamento");
        ((DialogoMotivoCancelamentoViewModel)venda.Dialogo!).Motivo = "Cliente desistiu da compra no caixa";
        pdv.Tecla(Key.Enter);
        await FinalizadaAsync(pdv, venda);
        Assert.Null(venda.MultiplicadorPendente);

        await pdv.Servicos.GetRequiredService<RepositorioTerminal>().GravarConfiguracaoAsync(ChavesPreferencias.PesquisaSomenteNumeros, true, ct: Ct);
        await pdv.Servicos.GetRequiredService<ServicoHardware>().CarregarAsync(Ct);
        pdv.Shell.IrParaLogin();
        venda = await pdv.LogarAsync();
        Assert.True(venda.PesquisaSoNumeros);
        await pdv.EntrarCodigoAsync("3*99999");
        await pdv.EsperarAsync(() => venda.Dialogo is DialogoPesquisaViewModel, "pesquisa do código não achado");
        Assert.Equal(3m, venda.MultiplicadorPendente);
        pdv.Tecla(Key.Escape);
        await pdv.EsperarAsync(() => venda.Dialogo is null, "pesquisa fechada");
        Assert.Null(venda.MultiplicadorPendente);
    }

    [AvaloniaFact]
    public async Task Tela_de_venda_que_saiu_para_de_trabalhar_e_a_guardada_no_bloqueio_continua()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        var venda = await pdv.AtivarDemonstracaoELogarAsync();
        Assert.True(venda.Viva);

        pdv.Tecla(Key.B, RawInputModifiers.Control | RawInputModifiers.Alt);
        await pdv.EsperarAsync(() => pdv.Shell.PaginaAtual is TelaBloqueadaViewModel, "tela bloqueada");
        Assert.True(venda.Viva);
        await pdv.EsperarFocoAsync("CampoPinDesbloqueio");
        pdv.Digitar("1234");
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => ReferenceEquals(venda, pdv.Shell.PaginaAtual), "desbloqueada");
        Assert.True(venda.Viva);

        pdv.Shell.IrParaLogin();
        Assert.False(venda.Viva);
        var nova = await pdv.LogarAsync();
        Assert.NotSame(venda, nova);
        Assert.True(nova.Viva);
        // Bloqueada e saindo para o login (troca de operador): a venda guardada também acaba.
        pdv.Tecla(Key.B, RawInputModifiers.Control | RawInputModifiers.Alt);
        await pdv.EsperarAsync(() => pdv.Shell.PaginaAtual is TelaBloqueadaViewModel, "tela bloqueada de novo");
        pdv.Shell.IrParaLogin();
        Assert.False(nova.Viva);
    }

    /// <summary>Conta os erros do serviço de backup.</summary>
    private sealed class LogErros : ILogger<ServicoBackup>
    {
        public ConcurrentQueue<string> Erros { get; } = new();

        public IDisposable? BeginScope<TState>(TState state) where TState : notnull => null;

        public bool IsEnabled(LogLevel logLevel) => true;

        public void Log<TState>(LogLevel logLevel, EventId eventId, TState state, Exception? exception, Func<TState, Exception?, string> formatter)
        {
            if (logLevel == LogLevel.Error)
            {
                Erros.Enqueue(formatter(state, exception));
            }
        }
    }

    [AvaloniaFact]
    public async Task Backup_periodico_continua_depois_de_uma_leitura_que_falhou_e_do_relogio_acertado_para_tras()
    {
        var log = new LogErros();
        using var pdv = await AmbienteUi.IniciarAsync(ajustar: s => s.AddSingleton(new OpcoesBackup { Intervalo = TimeSpan.FromHours(2) }));
        await pdv.AtivarDemonstracaoELogarAsync();
        var relogio = pdv.Servicos.GetRequiredService<IRelogio>();
        using var servico = new ServicoBackup(
            new BackupLocal(pdv.Servicos.GetRequiredService<FabricaPdvDb>(), pdv.Caminhos, relogio, new OpcoesBackup { Intervalo = TimeSpan.FromSeconds(2) }),
            pdv.Servicos.GetRequiredService<FabricaPdvDb>(), pdv.Caminhos, relogio, log);

        // O último backup "daqui a um ano": o relógio estava adiantado e foi acertado.
        async Task UltimoAsync(DateTimeOffset? em)
        {
            await using var db = Banco(pdv);
            (await db.IdentidadeTerminal.SingleAsync(Ct)).UltimoBackupEm = em;
            await db.SaveChangesAsync(Ct);
        }

        await UltimoAsync(relogio.Agora);
        Assert.False(await servico.DevidoAsync(Ct));
        await UltimoAsync(relogio.Agora.AddYears(1));
        Assert.True(await servico.DevidoAsync(Ct));

        // Uma leitura que falha (a tabela some por um instante): o laço registra e continua.
        await ExecutarSqlAsync(pdv, "alter table sessoes_caixa rename to sessoes_caixa_fora");
        servico.Iniciar();
        await pdv.EsperarAsync(() => !log.Erros.IsEmpty, "falha registrada", 20_000);
        await ExecutarSqlAsync(pdv, "alter table sessoes_caixa_fora rename to sessoes_caixa");
        await pdv.EsperarAsync(() => servico.Ultimo is not null, "backup depois da falha", 20_000);
    }
}
