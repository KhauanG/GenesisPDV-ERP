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
/// A baixa interna no caixa (PDV 16.14, 13.3, 21.2, 21.6; Fase 3, F3-B52; D102), no terminal de demonstração (o recurso da
/// onda R4 sempre disponível): "Avarias" lançada pelo teclado com o supervisor e o motivo, o comprovante próprio, a v3
/// com a observação e a liberação <c>consumo_interno</c>, o fechamento sem a forma (das duas origens), o cancelamento que
/// não mexe na gaveta, a troca recusada, o limite de valor que passa ao primeiro pagamento comum e a forma escondida sem
/// a v3 anunciada (o terminal real contra a API de hoje). Desde a revisão do bloco: o motivo da baixa na auditoria da
/// liberação, a linha <c>forma_pagamento</c> quando a liberação foi só da forma com senha, o "(com a permissão)" do
/// comprovante pelo próprio pagamento, o vendedor e o limite na tela de pagamento (com a "Força escolha" desligada) e o
/// limite conferido de novo depois do Esc com um pagamento lançado.
/// </summary>
public class BaixaInternaTelasTests
{
    private static readonly Guid FormaAvarias = Guid.Parse("019a0006-0000-7000-8000-0000000000b1");
    private static readonly Guid VinculoAvarias = Guid.Parse("019a0006-0000-7000-8000-0000000000b2");
    private static readonly Guid ConfigLimite = Guid.Parse("019a0007-0000-7000-8000-0000000000b4");
    private static readonly Guid Carlos = Guid.Parse("019a0003-0000-7000-8000-000000000002");
    private static readonly Guid Joao = Guid.Parse("01a18791-0000-7000-8000-000000000001");
    private static readonly Guid ConfigSolicita = Guid.Parse("019a0007-0000-7000-8000-0000000000b5");
    private static readonly Guid FormaComSenha = Guid.Parse("019a0006-0000-7000-8000-0000000000b3");
    private static readonly Guid VinculoComSenha = Guid.Parse("019a0006-0000-7000-8000-0000000000b4");

    /// <summary>Um supervisor só com <c>pdv.pagamento.forma_com_senha</c> (sem a permissão da baixa).</summary>
    private static readonly Operador SoFormaComSenha = new(
        Guid.Parse("019a0003-0000-7000-8000-0000000000b9"), 9, "rita", "RITA", 0m,
        Permissoes: new HashSet<string> { PermissoesPdv.Supervisor, PermissoesPdv.FormaComSenha });

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static ServicoVenda Servico(AmbienteUi pdv) => pdv.Servicos.GetRequiredService<ServicoVenda>();

    private static PdvDbContext Banco(AmbienteUi pdv) => pdv.Servicos.GetRequiredService<FabricaPdvDb>().CreateDbContext();

    private static LiberacaoConcedida DoCarlos(string motivo) =>
        new(new Operador(Carlos, 2, "carlos", "CARLOS", 100m, Master: true), motivo, DateTimeOffset.UtcNow);

    /// <summary>A forma "Avarias" (<c>consumo_interno</c>, todas as lojas), como o pull a desce depois de ativada no ERP.</summary>
    private static Task PrepararAsync(AmbienteUi pdv)
    {
        var agora = DateTimeOffset.UtcNow;
        return pdv.Servicos.GetRequiredService<RepositorioEspelhos>().GravarAsync(
            [
                new FormaPagamentoRegistro
                {
                    Id = FormaAvarias, Descricao = "Avarias", Ordem = 8, TipoForma = RegrasFormaPagamento.TipoBaixaInterna, MeioPagamentoFiscal = "90",
                    LancaQuitada = true, CriadoEm = agora, AtualizadoEm = agora, Versao = 1,
                },
                new FormaPagamentoLojaRegistro { Id = VinculoAvarias, FormaPagamentoId = FormaAvarias, CriadoEm = agora, AtualizadoEm = agora, Versao = 1 },
            ],
            Ct);
    }

    private static Task LimiteAsync(AmbienteUi pdv, string valorJson)
    {
        var agora = DateTimeOffset.UtcNow;
        return pdv.Servicos.GetRequiredService<RepositorioEspelhos>().GravarAsync(
            [
                new ConfiguracaoRegistro
                {
                    Id = ConfigLimite, Escopo = "loja", LojaId = CatalogoDemonstracao.LojaDemonstracao, Chave = ChavesConfiguracao.LimiteValorVenda,
                    Valor = valorJson, CriadoEm = agora, AtualizadoEm = agora, Versao = 1,
                },
            ],
            Ct);
    }

    private static async Task<JsonNode> UltimaVendaAsync(AmbienteUi pdv)
    {
        await using var db = Banco(pdv);
        var evento = await db.EventosSaida.AsNoTracking().Where(e => e.Tipo == "venda.finalizada").OrderByDescending(e => e.SequenciaTerminal).FirstAsync(Ct);
        return JsonNode.Parse(evento.Payload)!;
    }

    private static async Task<string> UltimoComprovanteAsync(AmbienteUi pdv)
    {
        await using var db = Banco(pdv);
        var cupom = await db.FilaImpressao.AsNoTracking().OrderByDescending(f => f.CriadoEm).FirstAsync(Ct);
        return Hardware.Impressora.RenderizadorEscPos.RenderizarTexto(cupom.Conteudo);
    }

    [AvaloniaFact]
    public async Task Avarias_pelo_teclado_com_supervisor_e_motivo_sobe_na_v3_sem_dinheiro_no_fechamento()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        var venda = await pdv.AtivarDemonstracaoELogarAsync();
        await PrepararAsync(pdv);
        var servico = Servico(pdv);
        Assert.False(pdv.Servicos.GetRequiredService<SessaoTerminal>().Operador!.Tem(PermissoesPdv.ConsumoInterno));

        await pdv.EntrarCodigoAsync("0044");
        var total = servico.Atual!.Total;
        pdv.Tecla(Key.F10);
        await pdv.EsperarFocoAsync("CampoValorRecebido");
        var pagamento = Assert.IsType<DialogoPagamentoViewModel>(venda.Dialogo);
        var linha = Assert.Single(pagamento.Formas, f => f.Forma.Id == FormaAvarias);
        Assert.Contains("(supervisor)", linha.Texto, StringComparison.Ordinal);
        pdv.Tecla(Key.D0 + int.Parse(linha.Indice, System.Globalization.CultureInfo.InvariantCulture), RawInputModifiers.Alt);
        await pdv.EsperarAsync(() => pagamento.Forma?.Id == FormaAvarias, "Avarias escolhida");
        pdv.Tecla(Key.Enter);
        await pdv.EsperarFocoAsync("CampoMotivoBaixaInterna");
        var baixa = Assert.IsType<DialogoBaixaInternaViewModel>(venda.Dialogo);
        Assert.Null(baixa.Erro);
        Assert.NotNull(baixa.AvisoLiberacao);

        // Motivo curto: recusado na própria tela.
        pdv.Digitar("ok");
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => baixa.Erro is not null, "motivo recusado");
        Assert.Contains("motivo da baixa interna", baixa.Erro, StringComparison.Ordinal);
        baixa.Motivo = "Lata amassada no estoque";
        pdv.Tecla(Key.Enter);
        await pdv.EsperarFocoAsync("CampoSupervisor");
        var liberacao = Assert.IsType<DialogoLiberacaoViewModel>(venda.Dialogo);
        Assert.Equal(PermissoesPdv.ConsumoInterno, liberacao.Pedido.Permissao);
        liberacao.Pedido.Usuario = "2";
        liberacao.Pedido.Pin = "4321";
        liberacao.Pedido.Motivo = "Conferido na prateleira";
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => venda.CaixaLivre && venda.Dialogo is null, "baixa finalizada");
        pdv.Captura("98-baixa-interna");

        await using var db = Banco(pdv);
        var evento = await db.EventosSaida.AsNoTracking().SingleAsync(e => e.Tipo == "venda.finalizada", Ct);
        Assert.Equal(3, evento.VersaoSchema);
        var payload = JsonNode.Parse(evento.Payload)!;
        Assert.Equal("Lata amassada no estoque", payload["vendas"]!["observacao"]!.GetValue<string>());
        var pago = Assert.Single(payload["pagamentos_venda"]!.AsArray())!;
        Assert.Equal((RegrasFormaPagamento.TipoBaixaInterna, total), (pago["tipo_forma"]!.GetValue<string>(), decimal.Parse(pago["valor"]!.GetValue<string>(), System.Globalization.CultureInfo.InvariantCulture)));
        var linhaLib = Assert.Single(payload["liberacoes"]!.AsArray())!;
        Assert.Equal(("consumo_interno", "Conferido na prateleira"), (linhaLib["acao"]!.GetValue<string>(), linhaLib["motivo"]!.GetValue<string>()));

        // A auditoria da liberação traz o motivo da baixa (PDV 16.14 item 4), além do motivo que o supervisor digitou.
        var auditoria = await db.LogAuditoriaLocal.AsNoTracking().SingleAsync(l => l.Acao == "liberacao", Ct);
        Assert.Equal("Conferido na prateleira", auditoria.Motivo);
        Assert.Contains("Baixa interna (Avarias)", auditoria.Descricao, StringComparison.Ordinal);
        Assert.EndsWith(": Lata amassada no estoque", auditoria.Descricao, StringComparison.Ordinal);
        Assert.Equal("Lata amassada no estoque", JsonNode.Parse(auditoria.Depois!)!["motivo_baixa"]!.GetValue<string>());

        // O comprovante da baixa, não o de venda.
        var cupom = await db.FilaImpressao.AsNoTracking().OrderByDescending(f => f.CriadoEm).FirstAsync(Ct);
        var texto = Hardware.Impressora.RenderizadorEscPos.RenderizarTexto(cupom.Conteudo);
        Assert.Contains("BAIXA INTERNA - NÃO É DOCUMENTO FISCAL", texto, StringComparison.Ordinal);
        Assert.Contains("Liberado por: CARLOS", texto, StringComparison.Ordinal);

        // O fechamento não lista a forma (nem com zero) e o dinheiro esperado é só o fundo.
        var caixa = pdv.Servicos.GetRequiredService<ServicoCaixa>();
        var fechamento = await caixa.PrepararFechamentoAsync(ct: Ct);
        Assert.DoesNotContain(fechamento.Fechamento.Formas, f => f.Forma.Id == FormaAvarias);
        Assert.DoesNotContain(fechamento.Dados.Pagamentos, p => p.Forma.Id == FormaAvarias);
        Assert.Equal(fechamento.Sessao.FundoTroco, Assert.Single(fechamento.Fechamento.Formas, f => ApuracaoCaixa.EhDinheiro(f.Forma)).Calculado);
    }

    [AvaloniaFact]
    public async Task Cancelamento_nao_mexe_na_gaveta_e_a_troca_e_recusada()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        await pdv.AtivarDemonstracaoELogarAsync();
        await PrepararAsync(pdv);
        var servico = Servico(pdv);
        await pdv.EntrarCodigoAsync("0044");
        await servico.IniciarPagamentoAsync(Ct);
        var forma = Assert.Single(await servico.FormasPagamentoAsync(Ct), f => f.Id == FormaAvarias);
        Assert.Equal(FluxoPagamento.BaixaInterna, forma.Fluxo);
        Assert.Equal([PermissoesPdv.ConsumoInterno], servico.PermissoesParaLancar(forma));

        // Sem a liberação, o operador sem a permissão não lança.
        await Assert.ThrowsAsync<RegraNegocioException>(() => servico.LancarBaixaInternaAsync(forma, "lata amassada", ct: Ct));
        var resultado = await servico.LancarBaixaInternaAsync(forma, "lata amassada", DoCarlos("conferido"), Ct);
        var vendaId = resultado.Venda.Id;

        // A troca da baixa é recusada já na escolha da venda.
        var paraTroca = await pdv.Servicos.GetRequiredService<RepositorioCaixa>().VendaParaTrocaAsync(vendaId, TimeZoneInfo.Utc, Ct);
        Assert.True(paraTroca!.BaixaInterna);
        Assert.Equal(RecusaTroca.BaixaInterna, RegrasTroca.Validar(paraTroca, [RegrasTroca.Escolher(paraTroca.Itens[0], 1m, DestinoTroca.Estoque)],
            ResolucaoTroca.ValeTroca, "defeito", true, null, null));

        var preparo = await servico.PrepararCancelamentoAsync(vendaId, Ct);
        var opcao = Assert.Single(Assert.Single(preparo.Pagamentos).Opcoes);
        Assert.Equal(EstornoPagamento.CreditoCancelado, opcao.Estorno);
        await servico.CancelarFinalizadaAsync(vendaId, "Lançada na forma errada pelo operador", liberacao: DoCarlos("conferido"), ct: Ct);

        await using var db = Banco(pdv);
        Assert.False(await db.MovimentosCaixa.AnyAsync(m => m.Tipo == TipoMovimentoCaixa.EstornoVenda, Ct));
        var cancelada = JsonNode.Parse((await db.EventosSaida.AsNoTracking().SingleAsync(e => e.Tipo == "venda.cancelada", Ct)).Payload)!;
        Assert.Equal("credito_cancelado", cancelada["pagamentos_venda"]![0]!["estorno"]!.GetValue<string>());
        var fechamento = await pdv.Servicos.GetRequiredService<ServicoCaixa>().PrepararFechamentoAsync(ct: Ct);
        Assert.DoesNotContain(fechamento.Fechamento.Formas, f => f.Forma.Id == FormaAvarias);

        // A baixa cancelada não infla as canceladas do resumo diário (F11). O resumo do turno (caixa.fechado) não muda de
        // propósito (decisão 136): a nuvem concilia com "Baixas internas: N" no F3-B52b.
        var agora = DateTimeOffset.UtcNow;
        var diario = await pdv.Servicos.GetRequiredService<RepositorioCaixa>().ResumoDiarioAsync(
            new PeriodoResumo(agora.AddHours(-1), agora.AddHours(1), "hoje"), valoresOcultos: false, Ct);
        Assert.Equal((0, 0m, 0, 0), (diario.QtdCanceladas, diario.TotalCanceladas, diario.QtdBaixasInternas, diario.QtdVendas));
    }

    [AvaloniaFact]
    public async Task Com_a_baixa_oferecida_o_limite_sai_do_F10_e_vai_ao_primeiro_pagamento_comum()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        await pdv.AtivarDemonstracaoELogarAsync();
        var servico = Servico(pdv);
        var agora = DateTimeOffset.UtcNow;
        await pdv.Servicos.GetRequiredService<RepositorioEspelhos>().GravarAsync(
            [
                new ConfiguracaoRegistro
                {
                    Id = ConfigLimite, Escopo = "loja", LojaId = CatalogoDemonstracao.LojaDemonstracao, Chave = ChavesConfiguracao.LimiteValorVenda,
                    Valor = "\"1.00\"", CriadoEm = agora, AtualizadoEm = agora, Versao = 1,
                },
            ],
            Ct);

        // Sem a forma de baixa: o F10 confere o limite, como antes.
        await pdv.EntrarCodigoAsync("0044");
        await Assert.ThrowsAsync<LimiteValorExigeLiberacaoException>(() => servico.IniciarPagamentoAsync(Ct));

        // Com a forma oferecida: o F10 passa; a baixa não pede o limite; o dinheiro (o primeiro pagamento comum) pede.
        await PrepararAsync(pdv);
        Assert.True(await servico.BaixaInternaOferecidaAsync(Ct));
        await servico.IniciarPagamentoAsync(Ct);
        var dinheiro = Assert.Single(await servico.FormasPagamentoAsync(Ct), f => f.TipoForma == "dinheiro");
        var avarias = Assert.Single(await servico.FormasPagamentoAsync(Ct), f => f.Id == FormaAvarias);
        Assert.True(await servico.ConfereNoPrimeiroPagamentoAsync(dinheiro, Ct));
        Assert.False(await servico.ConfereNoPrimeiroPagamentoAsync(avarias, Ct));
        await Assert.ThrowsAsync<LimiteValorExigeLiberacaoException>(() => servico.LancarPagamentoAsync(dinheiro, servico.Atual!.Falta, ct: Ct));
        Assert.Empty(servico.Atual!.PagamentosAtivos);
        Assert.NotNull(await servico.LancarBaixaInternaAsync(avarias, "consumo da equipe", DoCarlos("conferido"), Ct));
    }

    [AvaloniaFact]
    public async Task Com_a_baixa_oferecida_o_Esc_com_pagamento_lancado_nao_contorna_o_limite()
    {
        // GELO 12,90 = o limite. O primeiro pagamento confere (passa); o Esc volta aos itens com ele, e o item incluído depois
        // passa do limite: o F10 confere de novo (a venda já não pode ser uma baixa), e cada pagamento comum também.
        using var pdv = await AmbienteUi.IniciarAsync();
        await pdv.AtivarDemonstracaoELogarAsync();
        await PrepararAsync(pdv);
        await LimiteAsync(pdv, "\"12.90\"");
        var servico = Servico(pdv);
        var dinheiro = Assert.Single(await servico.FormasPagamentoAsync(Ct), f => f.TipoForma == "dinheiro");
        var avarias = Assert.Single(await servico.FormasPagamentoAsync(Ct), f => f.Id == FormaAvarias);

        await servico.ProcessarEntradaAsync("0044", null, Ct);
        Assert.False(await servico.LimiteNoF10Async(Ct));
        await servico.IniciarPagamentoAsync(Ct);
        Assert.Null(await servico.LancarPagamentoAsync(dinheiro, 5m, ct: Ct));
        await servico.VoltarParaItensAsync(Ct);
        await servico.ProcessarEntradaAsync("0044", null, Ct);
        Assert.Equal(25.80m, servico.Atual!.Total);

        Assert.True(await servico.LimiteNoF10Async(Ct));
        Assert.True(await servico.ConfereLimiteNoPagamentoAsync(dinheiro, Ct));
        Assert.False(await servico.ConfereLimiteNoPagamentoAsync(avarias, Ct));
        Assert.False(await servico.ConfereNoPrimeiroPagamentoAsync(dinheiro, Ct));
        await Assert.ThrowsAsync<LimiteValorExigeLiberacaoException>(() => servico.IniciarPagamentoAsync(Ct));
        Assert.Equal(StatusVenda.EmAndamento, servico.Atual!.Status);

        // Liberado pelo supervisor: a linha limite_valor, e o pagamento do restante não pede de novo (idempotente).
        await servico.IniciarPagamentoAsync(DoCarlos("Cliente conhecido"), Ct);
        Assert.Single(servico.Atual!.Liberacoes, l => l.Acao == AcaoLiberacao.LimiteValor);
        Assert.NotNull(await servico.LancarPagamentoAsync(dinheiro, servico.Atual!.Falta, ct: Ct));
        var linha = Assert.Single((await UltimaVendaAsync(pdv))["liberacoes"]!.AsArray())!;
        Assert.Equal("limite_valor", linha["acao"]!.GetValue<string>());
    }

    [AvaloniaFact]
    public async Task Com_a_baixa_oferecida_vendedor_e_limite_saem_do_F10_e_vao_a_tela_de_pagamento_so_na_venda_comum()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        var venda = await pdv.AtivarDemonstracaoELogarAsync();
        await PrepararAsync(pdv);
        var loja = CatalogoDemonstracao.LojaDemonstracao;
        var agora = DateTimeOffset.UtcNow;
        await pdv.Servicos.GetRequiredService<RepositorioEspelhos>().GravarAsync(
            [
                new UsuarioRegistro { Id = Joao, Codigo = 12, Nome = "JOÃO", Login = "joao", Ativo = true, Vendedor = true, CriadoEm = agora, AtualizadoEm = agora, Versao = 1 },
                new UsuarioLojaRegistro { Id = Guid.CreateVersion7(), UsuarioId = Joao, LojaId = loja, CriadoEm = agora, AtualizadoEm = agora, Versao = 1 },
                new ConfiguracaoRegistro
                {
                    Id = ConfigSolicita, Escopo = "loja", LojaId = loja, Chave = ChavesConfiguracao.SolicitaVendedorFinalizacao, Valor = "true",
                    CriadoEm = agora, AtualizadoEm = agora, Versao = 1,
                },
            ],
            Ct);
        await venda.RecarregarAtalhosAsync();
        var servico = Servico(pdv);

        // A baixa: o F10 vai direto ao pagamento (sem a pergunta do vendedor), e a baixa finaliza sem vendedor.
        await pdv.EntrarCodigoAsync("0044");
        pdv.Tecla(Key.F10);
        await pdv.EsperarFocoAsync("CampoValorRecebido");
        var pagamento = Assert.IsType<DialogoPagamentoViewModel>(venda.Dialogo);
        var linha = Assert.Single(pagamento.Formas, f => f.Forma.Id == FormaAvarias);
        pdv.Tecla(Key.D0 + int.Parse(linha.Indice, System.Globalization.CultureInfo.InvariantCulture), RawInputModifiers.Alt);
        await pdv.EsperarAsync(() => pagamento.Forma?.Id == FormaAvarias, "Avarias escolhida");
        pdv.Tecla(Key.Enter);
        await pdv.EsperarFocoAsync("CampoMotivoBaixaInterna");
        Assert.IsType<DialogoBaixaInternaViewModel>(venda.Dialogo).Motivo = "Garrafa quebrada na reposição";
        pdv.Tecla(Key.Enter);
        await pdv.EsperarFocoAsync("CampoSupervisor");
        var liberacao = Assert.IsType<DialogoLiberacaoViewModel>(venda.Dialogo);
        (liberacao.Pedido.Usuario, liberacao.Pedido.Pin, liberacao.Pedido.Motivo) = ("2", "4321", "ok");
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => venda.CaixaLivre && venda.Dialogo is null, "baixa finalizada");
        var baixa = await UltimaVendaAsync(pdv);
        Assert.Equal("Garrafa quebrada na reposição", baixa["vendas"]!["observacao"]!.GetValue<string>());
        Assert.Null(baixa["vendas"]!["vendedor_id"]?.GetValue<string>());

        // A venda comum: o F10 também vai direto; o primeiro Enter em Dinheiro pergunta o vendedor e volta à tela, e o
        // Enter seguinte lança e finaliza com ele.
        await pdv.EntrarCodigoAsync("0044");
        pdv.Tecla(Key.F10);
        await pdv.EsperarFocoAsync("CampoValorRecebido");
        pagamento = Assert.IsType<DialogoPagamentoViewModel>(venda.Dialogo);
        Assert.Equal("dinheiro", pagamento.Forma?.TipoForma);
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => venda.Dialogo is DialogoVendedorViewModel { Modo: ModoEscolhaVendedor.Finalizacao, Resultados.Count: > 0 }, "o vendedor no pagamento");
        Assert.Empty(servico.Atual!.PagamentosAtivos);
        pdv.Tecla(Key.Enter);
        await pdv.EsperarFocoAsync("CampoValorRecebido");
        Assert.Same(pagamento, venda.Dialogo);
        Assert.Equal(DialogoPagamentoViewModel.MensagemConfirmarPagamento, pagamento.Erro);
        Assert.Equal(Joao, servico.Atual!.VendedorId);
        Assert.Empty(servico.Atual!.PagamentosAtivos);

        // Antes de confirmar, o limite de valor entra (R$ 1,00): o mesmo Enter pede o supervisor, e a liberação volta à tela.
        await LimiteAsync(pdv, "\"1.00\"");
        pdv.Tecla(Key.Enter);
        await pdv.EsperarFocoAsync("CampoSupervisor");
        liberacao = Assert.IsType<DialogoLiberacaoViewModel>(venda.Dialogo);
        Assert.Equal(PermissoesPdv.ExcederLimiteValor, liberacao.Pedido.Permissao);
        (liberacao.Pedido.Usuario, liberacao.Pedido.Pin, liberacao.Pedido.Motivo) = ("2", "4321", "Cliente conhecido");
        pdv.Tecla(Key.Enter);
        await pdv.EsperarFocoAsync("CampoValorRecebido");
        Assert.Equal(DialogoPagamentoViewModel.MensagemConfirmarPagamento, pagamento.Erro);
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => venda.CaixaLivre && venda.Dialogo is null, "venda finalizada");

        var comum = await UltimaVendaAsync(pdv);
        Assert.Equal(Joao.ToString("D"), comum["vendas"]!["vendedor_id"]!.GetValue<string>());
        Assert.Equal("limite_valor", Assert.Single(comum["liberacoes"]!.AsArray())!["acao"]!.GetValue<string>());
    }

    [AvaloniaFact]
    public async Task Quem_tem_a_permissao_lanca_sem_liberacao_e_a_forma_com_senha_grava_a_linha_forma_pagamento()
    {
        // O CARLOS (Master) tem pdv.pagamento.consumo_interno.
        using var pdv = await AmbienteUi.IniciarAsync();
        await pdv.AtivarDemonstracaoELogarAsync("2", "4321");
        await PrepararAsync(pdv);
        var agora = DateTimeOffset.UtcNow;
        await pdv.Servicos.GetRequiredService<RepositorioEspelhos>().GravarAsync(
            [
                new FormaPagamentoRegistro
                {
                    Id = FormaComSenha, Descricao = "Vale funcionário", Ordem = 9, TipoForma = "outros", MeioPagamentoFiscal = "99", LancaQuitada = true,
                    ExigeSupervisor = true, CriadoEm = agora, AtualizadoEm = agora, Versao = 1,
                },
                new FormaPagamentoLojaRegistro { Id = VinculoComSenha, FormaPagamentoId = FormaComSenha, CriadoEm = agora, AtualizadoEm = agora, Versao = 1 },
            ],
            Ct);
        var servico = Servico(pdv);
        var avarias = Assert.Single(await servico.FormasPagamentoAsync(Ct), f => f.Id == FormaAvarias);
        var comSenha = Assert.Single(await servico.FormasPagamentoAsync(Ct), f => f.Id == FormaComSenha);
        Assert.Empty(servico.PermissoesParaLancar(avarias));

        // A forma com senha liberada pela RITA e apagada (Del): a linha dela fica na venda, mas não é quem liberou a baixa.
        await servico.ProcessarEntradaAsync("0044", null, Ct);
        await servico.IniciarPagamentoAsync(Ct);
        await servico.LancarPagamentoAsync(comSenha, 5m, liberacao: new LiberacaoConcedida(SoFormaComSenha, "conferido", DateTimeOffset.UtcNow), ct: Ct);
        await servico.RemoverPagamentoAsync(Assert.Single(servico.Atual!.PagamentosAtivos).Sequencia, Ct);
        await servico.LancarBaixaInternaAsync(avarias, "consumo da equipe", ct: Ct);

        var primeira = await UltimaVendaAsync(pdv);
        Assert.Equal("forma_pagamento", Assert.Single(primeira["liberacoes"]!.AsArray())!["acao"]!.GetValue<string>());
        Assert.Contains("Liberado por: CARLOS (COM A PERMISSÃO)", await UltimoComprovanteAsync(pdv), StringComparison.Ordinal);
        await using (var db = Banco(pdv))
        {
            // Só a liberação da forma apagada: a baixa por quem tem a permissão não gera auditoria de liberação.
            var auditoria = Assert.Single(await db.LogAuditoriaLocal.AsNoTracking().Where(l => l.Acao == "liberacao").ToListAsync(Ct));
            Assert.DoesNotContain("Baixa interna", auditoria.Descricao, StringComparison.Ordinal);
        }

        // A forma de baixa marcada depois com "exige supervisor" no ERP (o pull desce a versão 2): a RITA (só forma_com_senha) libera para quem tem a permissão, e a linha é
        // forma_pagamento (não consumo_interno, que ela não poderia liberar).
        await pdv.Servicos.GetRequiredService<RepositorioEspelhos>().GravarAsync(
            [
                new FormaPagamentoRegistro
                {
                    Id = FormaAvarias, Descricao = "Avarias", Ordem = 8, TipoForma = RegrasFormaPagamento.TipoBaixaInterna, MeioPagamentoFiscal = "90",
                    LancaQuitada = true, ExigeSupervisor = true, CriadoEm = agora, AtualizadoEm = DateTimeOffset.UtcNow, Versao = 2,
                },
            ],
            Ct);
        avarias = Assert.Single(await servico.FormasPagamentoAsync(Ct), f => f.Id == FormaAvarias);
        Assert.Equal([PermissoesPdv.FormaComSenha], servico.PermissoesParaLancar(avarias));
        await servico.ProcessarEntradaAsync("0044", null, Ct);
        await servico.IniciarPagamentoAsync(Ct);
        await servico.LancarBaixaInternaAsync(avarias, "lata amassada", new LiberacaoConcedida(SoFormaComSenha, "conferido", DateTimeOffset.UtcNow), Ct);

        var segunda = await UltimaVendaAsync(pdv);
        var linha = Assert.Single(segunda["liberacoes"]!.AsArray())!;
        Assert.Equal(("forma_pagamento", SoFormaComSenha.Id.ToString("D")), (linha["acao"]!.GetValue<string>(), linha["autorizado_por_id"]!.GetValue<string>()));
        Assert.Contains("Liberado por: RITA", await UltimoComprovanteAsync(pdv), StringComparison.Ordinal);
    }

    [AvaloniaFact]
    public async Task Sem_a_v3_anunciada_a_forma_fica_escondida()
    {
        using var pdv = await AmbienteUi.IniciarAsync(ajustar: ClienteSyncVales.Registrar(new ClienteSyncVales { ForaDoAr = true }));
        await pdv.AtivarDemonstracaoELogarAsync();
        await PrepararAsync(pdv);
        var servico = Servico(pdv);
        await using (var db = Banco(pdv))
        {
            var identidade = await db.IdentidadeTerminal.SingleAsync(Ct);
            identidade.UrlApi = "https://api.exemplo/";
            var estado = await db.EstadoConexao.FirstOrDefaultAsync(Ct);
            if (estado is null)
            {
                estado = new EstadoConexao();
                db.EstadoConexao.Add(estado);
            }

            estado.VersoesSchemaNuvem = """{"venda.finalizada":[1,2],"venda.cancelada":[1],"caixa.aberto":[1],"caixa.fechado":[1]}""";
            await db.SaveChangesAsync(Ct);
        }

        Assert.False(await servico.BaixaInternaDisponivelAsync(Ct));
        await pdv.EntrarCodigoAsync("0044");
        await servico.IniciarPagamentoAsync(Ct);
        Assert.DoesNotContain(await servico.FormasPagamentoAsync(Ct), f => f.Id == FormaAvarias);
        Assert.False(await servico.BaixaInternaOferecidaAsync(Ct));
    }
}
