using System.Globalization;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using Avalonia.Controls;
using Avalonia.Headless.XUnit;
using Avalonia.Input;
using GenesisPDV.App.Servicos;
using GenesisPDV.App.ViewModels;
using GenesisPDV.Core.Atalhos;
using GenesisPDV.Core.Caixa;
using GenesisPDV.Core.Comum;
using GenesisPDV.Core.Vales;
using GenesisPDV.Core.Vendas;
using GenesisPDV.Data;
using GenesisPDV.Data.Entidades;
using GenesisPDV.Data.Repositorios;
using GenesisPDV.Hardware.Impressora;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace GenesisPDV.App.Tests;

/// <summary>
/// O F3-B49 no caixa, no terminal de demonstração (os recursos sempre disponíveis): o crédito dos cascos em vale pelo
/// F11 › V (D86: quantidade × preço atual do casco, o teto e a liberação da D38), com o vale impresso como "VALE-COMPRA",
/// o código conferido pelo <see cref="CodigoVale.ConferirVale"/>, o <c>vasilhame.movimentado</c> v2 com o vale e a emissão
/// e o vale no resumo do turno; o cupom de troca (Ctrl+Shift+T e a gestão de vendas, D95) lido pelo Ctrl+T, que acha a
/// venda; o comprovante da troca; e, num terminal real antes do anúncio (F3-B53), nada disso usável. Garrafas, vendas e
/// operadores inventados (o catálogo de demonstração).
/// </summary>
public class CascosEmValeTelasTests
{
    private static readonly Guid Garrafa600 = Guid.Parse("019a0001-0000-7000-8000-000000000601");

    private static readonly Guid Carlos = Guid.Parse("019a0003-0000-7000-8000-000000000002");

    private static readonly Guid Cliente = Guid.Parse("019a0010-0000-7000-8000-00000000c0d1");

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static ServicoVenda Servico(AmbienteUi pdv) => pdv.Servicos.GetRequiredService<ServicoVenda>();

    private static PdvDbContext Banco(AmbienteUi pdv) => pdv.Servicos.GetRequiredService<FabricaPdvDb>().CreateDbContext();

    private static Guid SessaoId(AmbienteUi pdv) => pdv.Servicos.GetRequiredService<SessaoTerminal>().SessaoCaixa!.Id;

    /// <summary>O código de barras impresso (a marca do Code128 do renderizador), como o leitor o leria do papel.</summary>
    private static string CodigoImpresso(string impresso)
    {
        var marca = Regex.Escape(RenderizadorEscPos.MarcaCodigoBarras).Replace(@"\{0}", "(?<c>[^\\]]+)", StringComparison.Ordinal);
        return Regex.Match(impresso, marca).Groups["c"].Value;
    }

    /// <summary>O F11 › V com o caixa livre, o F3 até o crédito em vale e a garrafa de 600 ml escolhida.</summary>
    private static async Task<DialogoVasilhamesViewModel> AbrirCreditoEmValeAsync(AmbienteUi pdv, VendaViewModel venda)
    {
        pdv.Tecla(Key.F11);
        await pdv.EsperarFocoAsync("DialogoFuncoes");
        pdv.Tecla(Key.V);
        await pdv.EsperarAsync(() => venda.Dialogo is DialogoVasilhamesViewModel, "vasilhames");
        await pdv.EsperarFocoAsync("CampoQuantidadeCascos");
        var vasilhames = (DialogoVasilhamesViewModel)venda.Dialogo!;
        Assert.True(vasilhames.ValeHabilitado);
        // Sem a chave do comodato, o F3 vai direto da entrada ao crédito em vale.
        pdv.Tecla(Key.F3);
        Assert.True(vasilhames.CreditarEmVale);
        Assert.Contains("CRÉDITO EM VALE", pdv.Texto("TextoDestinoVasilhames"));
        vasilhames.Selecionado = vasilhames.Cascos.Single(c => c.Id == Garrafa600);
        return vasilhames;
    }

    /// <summary>Uma venda de 2 unidades de "0044" paga em dinheiro.</summary>
    private static async Task<ResultadoFinalizacao> VenderAsync(AmbienteUi pdv)
    {
        var servico = Servico(pdv);
        await pdv.EntrarCodigoAsync("0044");
        await pdv.EntrarCodigoAsync("0044");
        await servico.IniciarPagamentoAsync(Ct);
        var dinheiro = Assert.Single(await servico.FormasPagamentoAsync(Ct), f => f.TipoForma == "dinheiro");
        return (await servico.LancarPagamentoAsync(dinheiro, servico.Atual!.Falta, ct: Ct))!;
    }

    [AvaloniaFact]
    public async Task Cascos_devolvidos_viram_vale_impresso_com_o_evento_v2_e_entram_no_resumo()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        // A MARIA (perfil Operador) tem pdv.venda.desconto_total: até o teto de R$ 50,00, sem supervisor.
        var venda = await pdv.AtivarDemonstracaoELogarAsync();
        var vasilhames = await AbrirCreditoEmValeAsync(pdv, venda);
        vasilhames.Quantidade = "6";
        await pdv.EsperarAsync(() => vasilhames.DescontadoTexto?.Contains("R$ 15,00", StringComparison.Ordinal) == true, "valor do vale");
        Assert.Contains("6 × R$ 2,50", vasilhames.DescontadoTexto);
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => venda.Dialogo is null, "vale emitido");
        Assert.Matches("^6 casco\\(s\\) GARRAFA 600ML RETORNÁVEL em vale: VC[0-9]{12} de R\\$ 15,00\\.", pdv.Texto("TextoMensagem"));
        Assert.True(venda.CaixaLivre);

        await using var db = Banco(pdv);
        var evento = await db.EventosSaida.AsNoTracking().SingleAsync(e => e.Tipo == "vasilhame.movimentado", Ct);
        Assert.Equal((2, "movimento_vasilhame"), (evento.VersaoSchema, evento.AgregadoTipo));
        var payload = JsonNode.Parse(evento.Payload)!;
        var movimento = payload["movimentos_vasilhame"]!;
        var vale = payload["vales"]![0]!;
        var emissao = payload["movimentos_vale"]![0]!;
        Assert.Equal(("vale", "6.000"), (movimento["destino"]!.GetValue<string>(), movimento["quantidade"]!.GetValue<string>()));
        Assert.Equal(vale["id"]!.GetValue<string>(), movimento["vale_id"]!.GetValue<string>());
        Assert.Equal(("vale_compra", "manual", "15.00", "15.00"),
            (vale["tipo"]!.GetValue<string>(), vale["origem_tipo"]!.GetValue<string>(), vale["valor_original"]!.GetValue<string>(), vale["saldo"]!.GetValue<string>()));
        Assert.Null(vale["origem_id"]);
        Assert.Equal(("emissao", "15.00"), (emissao["tipo"]!.GetValue<string>(), emissao["valor"]!.GetValue<string>()));

        // A devolução local aponta para o vale (ck_movimentos_vasilhame_vale); a linha local do vale e a emissão ligada ao evento.
        var valeId = Guid.Parse(vale["id"]!.GetValue<string>());
        var devolucao = await db.MovimentosVasilhame.AsNoTracking().SingleAsync(Ct);
        Assert.Equal(("vale", (Guid?)valeId, 6m), (devolucao.Destino, devolucao.ValeId, devolucao.Quantidade));
        var linha = await db.Set<ValeRegistro>().AsNoTracking().SingleAsync(v => v.Id == valeId, Ct);
        Assert.Equal((true, 0m, 15m), (linha.CriadoLocalmente, linha.Saldo, linha.ValorOriginal));
        Assert.Equal((Guid?)evento.Id, (await db.MovimentosVale.AsNoTracking().SingleAsync(Ct)).EventoId);

        // O vale impresso pelo layout do F3-B47: o Code128 lido do papel passa no ConferirVale e é o do evento.
        var impresso = RenderizadorEscPos.RenderizarTexto(await db.FilaImpressao.AsNoTracking()
            .Where(f => f.TipoDocumento == "vale" && f.ReferenciaId == valeId).Select(f => f.Conteudo).SingleAsync(Ct));
        Assert.Contains(LayoutVale.TituloCompra, impresso, StringComparison.Ordinal);
        Assert.Contains("R$ 15,00", impresso, StringComparison.Ordinal);
        var lido = CodigoVale.ConferirVale(CodigoImpresso(impresso));
        Assert.True(lido.Valido);
        Assert.Equal((vale["codigo"]!.GetValue<string>(), 2), (lido.Codigo, lido.Caixa));

        var criar = await db.LogAuditoriaLocal.AsNoTracking().SingleAsync(a => a.Acao == "criar" && a.RegistroId == valeId, Ct);
        Assert.Equal(($"Vale {linha.Codigo} de R$ 15,00 pelo crédito de 6 casco(s) GARRAFA 600ML RETORNÁVEL", (Guid?)null),
            (criar.Descricao, criar.AutorizadoPorId));

        // O saldo estimado conta a emissão; o vale está "a caminho" (a venda que pagar com ele declara a dependência); o resumo
        // do turno e do fechamento soma o vale em total_vales_emitidos.
        Assert.Equal(15m, await pdv.Servicos.GetRequiredService<RepositorioVales>().SaldoEstimadoAsync(valeId, Ct));
        var repositorio = pdv.Servicos.GetRequiredService<RepositorioCaixa>();
        Assert.True((await repositorio.ValesEmitidosNaoRefletidosAsync([valeId], Ct))[valeId]);
        var resumo = (await repositorio.ApurarAsync(SessaoId(pdv), Ct)).Resumo;
        Assert.Equal(15m, resumo.TotalValesEmitidos);
    }

    [AvaloniaFact]
    public async Task Acima_do_teto_o_supervisor_libera_o_vale_dos_cascos()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        var venda = await pdv.AtivarDemonstracaoELogarAsync();
        var vasilhames = await AbrirCreditoEmValeAsync(pdv, venda);

        // 21 × R$ 2,50 = R$ 52,50, acima dos R$ 50,00 sem supervisor (D38): pede a liberação e nada é gravado antes dela.
        vasilhames.Quantidade = "21";
        pdv.Tecla(Key.Enter);
        await pdv.EsperarFocoAsync("CampoSupervisor");
        var pedido = Assert.IsType<DialogoLiberacaoViewModel>(venda.Dialogo);
        Assert.Contains("Vale dos cascos de R$ 52,50 (sem supervisor: até R$ 50,00)", pedido.Titulo);
        await using (var db = Banco(pdv))
        {
            Assert.False(await db.EventosSaida.AnyAsync(e => e.Tipo == "vasilhame.movimentado", Ct));
            Assert.False(await db.Set<ValeRegistro>().AnyAsync(Ct));
        }

        pedido.Pedido.Usuario = "2";
        pedido.Pedido.Pin = "4321";
        pedido.Pedido.Motivo = "Cliente devolveu a caixa inteira";
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => venda.Dialogo is null, "vale liberado");
        Assert.Contains("Liberado por CARLOS.", pdv.Texto("TextoMensagem"));

        await using var depois = Banco(pdv);
        var vale = await depois.Set<ValeRegistro>().AsNoTracking().SingleAsync(Ct);
        Assert.Equal(52.50m, vale.ValorOriginal);
        var liberacao = await depois.LogAuditoriaLocal.AsNoTracking().SingleAsync(a => a.Acao == "liberacao" && a.RegistroId == vale.Id, Ct);
        Assert.Equal(("Cliente devolveu a caixa inteira", ServicoVenda.LocalizacaoVales), (liberacao.Motivo, liberacao.Localizacao));
        Assert.NotNull(liberacao.AutorizadoPorId);

        // Pelo serviço: o operador sem a liberação acima do teto recebe o pedido (nada gravado); a quantidade fracionária é
        // recusada (o casco sem preço: Casco_sem_preco_nao_vira_vale_e_nada_e_gravado).
        var semLiberacao = await Servico(pdv).CreditarCascosEmValeAsync(Garrafa600, 30m, null, null, null, Ct);
        Assert.Equal((null, "Vale dos cascos de R$ 75,00 (sem supervisor: até R$ 50,00)"), (semLiberacao.Vale, semLiberacao.ExigeLiberacao));
        Assert.Equal(ServicoCaixa.MensagemQuantidadeCascos,
            (await Assert.ThrowsAsync<RegraNegocioException>(() => Servico(pdv).CreditarCascosEmValeAsync(Garrafa600, 1.5m, null, null, null, Ct))).Message);
        Assert.Equal(1, await depois.Set<ValeRegistro>().CountAsync(Ct));
    }

    [AvaloniaFact]
    public async Task Escolher_o_cliente_depois_de_digitar_a_quantidade_nao_muda_o_valor_do_vale()
    {
        // O caminho da barra de teclas: a quantidade (o foco inicial), o Tab e a busca do cliente para o nome sair no vale. A
        // busca roda a cada tecla e troca o cliente escolhido; a quantidade digitada fica (o vale = 6 × R$ 2,50, D86).
        using var pdv = await AmbienteUi.IniciarAsync();
        var venda = await pdv.AtivarDemonstracaoELogarAsync();
        var agora = DateTimeOffset.UtcNow;
        await pdv.Servicos.GetRequiredService<RepositorioEspelhos>().GravarAsync(
            [
                new PessoaRegistro
                {
                    Id = Cliente, Codigo = 11, Nome = "JOAO CLIENTE", CpfCnpj = "52998224725", Ativa = true, CriadoEm = agora, AtualizadoEm = agora,
                    Versao = 1,
                },
            ],
            Ct);
        var vasilhames = await AbrirCreditoEmValeAsync(pdv, venda);
        vasilhames.Quantidade = "6";
        await pdv.EsperarAsync(() => vasilhames.DescontadoTexto?.Contains("R$ 15,00", StringComparison.Ordinal) == true, "valor do vale");

        Assert.True(pdv.Controle<TextBox>("CampoClienteBaixa").IsEffectivelyVisible);
        pdv.Controle<TextBox>("CampoClienteBaixa").Focus();
        await pdv.EsperarFocoAsync("CampoClienteBaixa");
        pdv.Digitar("JOAO");
        await pdv.EsperarAsync(() => vasilhames.ClienteBaixa?.Id == Cliente, "cliente achado");
        await AmbienteUi.Pausa();
        Assert.Equal("6", vasilhames.Quantidade);
        Assert.Contains("6 × R$ 2,50", vasilhames.DescontadoTexto);
        Assert.Contains("R$ 15,00", vasilhames.DescontadoTexto);

        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => venda.Dialogo is null, "vale emitido");
        Assert.Matches("^6 casco\\(s\\) GARRAFA 600ML RETORNÁVEL em vale: VC[0-9]{12} de R\\$ 15,00\\.", pdv.Texto("TextoMensagem"));

        await using var db = Banco(pdv);
        var evento = await db.EventosSaida.AsNoTracking().SingleAsync(e => e.Tipo == "vasilhame.movimentado", Ct);
        var payload = JsonNode.Parse(evento.Payload)!;
        var movimento = payload["movimentos_vasilhame"]!;
        var vale = payload["vales"]![0]!;
        Assert.Equal(("6.000", Cliente.ToString()), (movimento["quantidade"]!.GetValue<string>(), movimento["pessoa_id"]!.GetValue<string>()));
        Assert.Equal(("15.00", Cliente.ToString()), (vale["valor_original"]!.GetValue<string>(), vale["pessoa_id"]!.GetValue<string>()));
        Assert.Equal(6m, (await db.MovimentosVasilhame.AsNoTracking().SingleAsync(Ct)).Quantidade);
    }

    [AvaloniaFact]
    public async Task Casco_sem_preco_nao_vira_vale_e_nada_e_gravado()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        await pdv.AtivarDemonstracaoELogarAsync();
        await using (var db = Banco(pdv))
        {
            (await db.Produtos.SingleAsync(p => p.Id == Garrafa600, Ct)).PrecoVenda = 0m;
            await db.SaveChangesAsync(Ct);
        }

        // A regra do README do PDV › decisão 135: o casco sem preço é recusado com a mensagem da tela (não o erro genérico
        // do repositório), antes do teto e da liberação; nem o vale nem o vasilhame.movimentado são gravados.
        Assert.Equal(0m, await Servico(pdv).ValorCascosEmValeAsync(Garrafa600, 2, Ct));
        var recusa = await Assert.ThrowsAsync<RegraNegocioException>(() => Servico(pdv).CreditarCascosEmValeAsync(Garrafa600, 2m, null, null, null, Ct));
        Assert.StartsWith("Casco GARRAFA 600ML RETORNÁVEL sem preço", recusa.Message, StringComparison.Ordinal);
        await using var depois = Banco(pdv);
        Assert.False(await depois.Set<ValeRegistro>().AnyAsync(Ct));
        Assert.False(await depois.MovimentosVasilhame.AnyAsync(Ct));
        Assert.False(await depois.MovimentosVale.AnyAsync(Ct));
        Assert.False(await depois.EventosSaida.AnyAsync(e => e.Tipo == "vasilhame.movimentado", Ct));
    }

    [AvaloniaFact]
    public async Task Sem_o_recurso_r4_nem_com_a_venda_aberta_o_credito_em_vale_aparece()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        // O CARLOS (master) cancela a venda aberta sem liberação.
        var venda = await pdv.AtivarDemonstracaoELogarAsync("2", "4321");

        // Com a venda em andamento o destino continua o desconto na venda (F3 só entre descontar e a entrada).
        await pdv.EntrarCodigoAsync("0044");
        Assert.False(await Servico(pdv).CascosEmValeDisponivelAsync(Ct));
        Assert.Equal(ServicoVenda.MensagemCascosEmValeComVenda,
            (await Assert.ThrowsAsync<RegraNegocioException>(() => Servico(pdv).CreditarCascosEmValeAsync(Garrafa600, 1m, null, null, null, Ct))).Message);
        pdv.Tecla(Key.F11);
        await pdv.EsperarFocoAsync("DialogoFuncoes");
        pdv.Tecla(Key.V);
        await pdv.EsperarAsync(() => venda.Dialogo is DialogoVasilhamesViewModel, "vasilhames com venda");
        var comVenda = (DialogoVasilhamesViewModel)venda.Dialogo!;
        Assert.False(comVenda.ValeHabilitado);
        pdv.Tecla(Key.F3);
        pdv.Tecla(Key.F3);
        Assert.False(comVenda.CreditarEmVale);
        pdv.Tecla(Key.Escape);
        await pdv.EsperarAsync(() => venda.Dialogo is null, "vasilhames fechado");
        await Servico(pdv).CancelarVendaAsync("Teste do crédito dos cascos", null, Ct);
        venda.AtualizarTela();

        // Um terminal real contra a API de hoje (0.13.0 a 0.14.1 nas lojas): sem o vasilhame.movimentado v2 anunciado, o
        // destino vale não existe na tela nem no serviço, e nada vai para o outbox.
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

            estado.VersoesSchemaNuvem = """{"venda.finalizada":[1,2],"venda.cancelada":[1],"vasilhame.movimentado":[1]}""";
            await db.SaveChangesAsync(Ct);
        }

        Assert.False(await Servico(pdv).CascosEmValeDisponivelAsync(Ct));
        Assert.Equal(ServicoVenda.MensagemCascosEmValeIndisponivel,
            (await Assert.ThrowsAsync<RegraNegocioException>(() => Servico(pdv).CreditarCascosEmValeAsync(Garrafa600, 1m, null, null, null, Ct))).Message);
        pdv.Tecla(Key.F11);
        await pdv.EsperarFocoAsync("DialogoFuncoes");
        pdv.Tecla(Key.V);
        await pdv.EsperarAsync(() => venda.Dialogo is DialogoVasilhamesViewModel, "vasilhames sem o recurso");
        var vasilhames = (DialogoVasilhamesViewModel)venda.Dialogo!;
        Assert.False(vasilhames.ValeHabilitado);
        Assert.False(vasilhames.PodeAlternar);
        pdv.Tecla(Key.F3);
        Assert.False(vasilhames.CreditarEmVale);
        Assert.Null(vasilhames.DestinoTexto);
        await using var depois = Banco(pdv);
        Assert.False(await depois.Set<ValeRegistro>().AnyAsync(Ct));
        Assert.False(await depois.EventosSaida.AnyAsync(e => e.Tipo == "vasilhame.movimentado", Ct));

        // Com o anúncio do F3-B53 (o vasilhame v2), o destino aparece.
        await using (var db = Banco(pdv))
        {
            (await db.EstadoConexao.SingleAsync(Ct)).VersoesSchemaNuvem =
                """{"venda.finalizada":[1,2,3],"venda.cancelada":[1],"vasilhame.movimentado":[1,2]}""";
            await db.SaveChangesAsync(Ct);
        }

        Assert.True(await Servico(pdv).CascosEmValeDisponivelAsync(Ct));
    }

    [AvaloniaFact]
    public async Task Cupom_de_troca_do_ctrl_shift_t_e_lido_no_ctrl_t_e_acha_a_venda()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        var venda = await pdv.AtivarDemonstracaoELogarAsync("2", "4321");
        await venda.RecarregarAtalhosAsync();
        var vendida = await VenderAsync(pdv);
        venda.AtualizarTela();
        Assert.True(venda.TemAcao(AcoesAtalho.CupomTrocaUltima));

        // Desligada (o padrão, D95): a venda não imprimiu o cupom de troca sozinha.
        await using (var db = Banco(pdv))
        {
            Assert.False(await db.FilaImpressao.AnyAsync(f => f.TipoDocumento == LayoutCupomTroca.TipoDocumentoCupom, Ct));
        }

        pdv.Tecla(Key.T, RawInputModifiers.Control | RawInputModifiers.Shift);
        await pdv.EsperarAsync(() => pdv.Texto("TextoMensagem") == "Cupom de troca da última venda impresso.", "cupom impresso");
        string impresso;
        await using (var db = Banco(pdv))
        {
            var trabalho = await db.FilaImpressao.AsNoTracking().SingleAsync(f => f.TipoDocumento == LayoutCupomTroca.TipoDocumentoCupom, Ct);
            Assert.Equal((Guid?)vendida.Venda.Id, trabalho.ReferenciaId);
            impresso = RenderizadorEscPos.RenderizarTexto(trabalho.Conteudo);
        }

        Assert.Contains(LayoutCupomTroca.TituloCupom, impresso, StringComparison.Ordinal);
        Assert.Contains(vendida.Venda.NumeroExibicao, impresso, StringComparison.Ordinal);
        Assert.DoesNotContain("R$", impresso, StringComparison.Ordinal);
        // O CARLOS reimprime sem liberação: a auditoria reimpressao da tela de venda, sem quem autorizou.
        var direta = Assert.Single(await ReimpressoesDoCupomAsync(pdv));
        Assert.Equal(($"Cupom de troca da venda {vendida.Venda.NumeroExibicao}", (Guid?)Carlos, (Guid?)null, ServicoVenda.LocalizacaoSuspensao),
            (direta.Descricao, direta.UsuarioId, direta.AutorizadoPorId, direta.Localizacao));
        var dias = ChavesConfiguracao.DiasValidadeCupomTrocaPadrao;
        Assert.Contains(vendida.Venda.DiaOperacional!.Value.AddDays(dias).ToString("dd/MM/yyyy", CultureInfo.InvariantCulture), impresso, StringComparison.Ordinal);

        // O código lido do papel passa no ConferirCupomTroca e o Ctrl+T acha a venda por ele.
        var codigo = CodigoImpresso(impresso);
        Assert.True(CodigoVale.ConferirCupomTroca(codigo) is { Valido: true, Caixa: 2 });
        var achada = Assert.Single(await Servico(pdv).LocalizarVendasTrocaAsync(codigo, Ct));
        Assert.Equal(vendida.Venda.Id, achada.Venda.VendaId);

        // Pela gestão de vendas (F12), a venda escolhida.
        pdv.Tecla(Key.F12);
        await pdv.EsperarAsync(() => venda.Dialogo is DialogoGestaoVendasViewModel, "gestão de vendas");
        var gestao = (DialogoGestaoVendasViewModel)venda.Dialogo!;
        await gestao.Atualizacao;
        Assert.True(gestao.CupomTrocaDisponivel);
        await gestao.CupomTrocaCommand.ExecuteAsync(null);
        Assert.Null(gestao.Erro);
        await using (var db = Banco(pdv))
        {
            Assert.Equal(2, await db.FilaImpressao.CountAsync(f => f.TipoDocumento == LayoutCupomTroca.TipoDocumentoCupom, Ct));
        }

        var pelaGestao = Assert.Single(await ReimpressoesDoCupomAsync(pdv), a => a.Localizacao == ServicoVenda.LocalizacaoGestaoVendas);
        Assert.Equal(((Guid?)Carlos, (Guid?)null), (pelaGestao.UsuarioId, pelaGestao.AutorizadoPorId));

        // A troca registrada imprime o comprovante (o que voltou, o total e o destino com o código do vale).
        if (venda.Dialogo is not null)
        {
            venda.FecharDialogo();
        }

        var origem = Assert.Single(await Servico(pdv).LocalizarVendasTrocaAsync(codigo, Ct));
        var item = origem.Venda.Itens.First(i => RegrasTroca.Devolvivel(i) >= 1m);
        var troca = await Servico(pdv).RegistrarTrocaAsync(
            new PedidoTroca(origem, [RegrasTroca.Escolher(item, 1m, DestinoTroca.Estoque)], ResolucaoTroca.ValeTroca, "Sabor errado", null), null, Ct);
        await using (var db = Banco(pdv))
        {
            var comprovante = RenderizadorEscPos.RenderizarTexto(await db.FilaImpressao.AsNoTracking()
                .Where(f => f.TipoDocumento == LayoutCupomTroca.TipoDocumentoComprovante && f.ReferenciaId == troca.TrocaId).Select(f => f.Conteudo).SingleAsync(Ct));
            Assert.Contains(LayoutCupomTroca.TituloComprovante, comprovante, StringComparison.Ordinal);
            Assert.Contains(vendida.Venda.NumeroExibicao, comprovante, StringComparison.Ordinal);
            Assert.Contains(troca.CodigoVale!, comprovante, StringComparison.Ordinal);
            Assert.Contains("Motivo: Sabor errado", comprovante, StringComparison.Ordinal);
            Assert.Matches(@"Destino:\s+Vale-troca", comprovante);
            Assert.DoesNotContain(LayoutVale.RotuloConferencia, comprovante, StringComparison.Ordinal);
        }

        // O destino de cada resolução no papel: a outra unidade em dinheiro (sem vale) e, numa venda nova, a troca imediata.
        var resto = Assert.Single(await Servico(pdv).LocalizarVendasTrocaAsync(codigo, Ct));
        var outra = resto.Venda.Itens.First(i => RegrasTroca.Devolvivel(i) >= 1m);
        var emDinheiro = await Servico(pdv).RegistrarTrocaAsync(
            new PedidoTroca(resto, [RegrasTroca.Escolher(outra, 1m, DestinoTroca.Estoque)], ResolucaoTroca.Dinheiro, "Cliente desistiu", null), null, Ct);
        Assert.Matches(@"Destino:\s+Dinheiro", await ComprovanteAsync(pdv, emDinheiro.TrocaId));

        var segunda = await VenderAsync(pdv);
        var daSegunda = Assert.Single(await Servico(pdv).LocalizarVendasTrocaAsync(segunda.Venda.NumeroExibicao, Ct));
        var imediata = await Servico(pdv).RegistrarTrocaAsync(
            new PedidoTroca(daSegunda, [RegrasTroca.Escolher(daSegunda.Venda.Itens.First(i => RegrasTroca.Devolvivel(i) >= 1m), 1m, DestinoTroca.Estoque)],
                ResolucaoTroca.TrocaImediata, "Trocou pelo outro sabor", null), null, Ct);
        var papelImediata = await ComprovanteAsync(pdv, imediata.TrocaId);
        Assert.Matches(@"Destino:\s+Troca imediata", papelImediata);
        Assert.Contains(segunda.Venda.NumeroExibicao, papelImediata, StringComparison.Ordinal);
    }

    [AvaloniaFact]
    public async Task Sem_reimprimir_o_cupom_de_troca_pede_o_supervisor_e_fica_na_auditoria()
    {
        // A regra da reimpressão (PDV 22.1; README do PDV › decisão 135): sem pdv.documento.reimprimir, o Ctrl+Shift+T e a
        // gestão de vendas pedem o supervisor antes de imprimir; a auditoria reimpressao guarda quem pediu, quem liberou, o
        // motivo, a localização e o documento cupom_troca.
        using var pdv = await AmbienteUi.IniciarAsync();
        var venda = await pdv.AtivarDemonstracaoELogarAsync();
        await venda.RecarregarAtalhosAsync();
        var vendida = await VenderAsync(pdv);
        venda.AtualizarTela();
        var sessao = pdv.Servicos.GetRequiredService<SessaoTerminal>();
        var maria = sessao.Operador!;
        sessao.Operador = maria with
        {
            Permissoes = new HashSet<string>(maria.Permissoes!.Where(p => p != PermissoesPdv.Reimprimir), StringComparer.Ordinal),
        };
        var numero = vendida.Venda.NumeroExibicao;

        // Pelo serviço, sem a liberação: recusado, nada na fila nem na auditoria.
        Assert.Equal(ServicoCaixa.MensagemSemPermissao,
            (await Assert.ThrowsAsync<RegraNegocioException>(() => Servico(pdv).ImprimirCupomTrocaAsync(null, null, Ct))).Message);

        pdv.Tecla(Key.T, RawInputModifiers.Control | RawInputModifiers.Shift);
        await pdv.EsperarFocoAsync("CampoSupervisor");
        var pedido = Assert.IsType<DialogoLiberacaoViewModel>(venda.Dialogo);
        Assert.Contains("Cupom de troca da última venda", pedido.Titulo);
        await using (var db = Banco(pdv))
        {
            Assert.False(await db.FilaImpressao.AnyAsync(f => f.TipoDocumento == LayoutCupomTroca.TipoDocumentoCupom, Ct));
        }

        Assert.Empty(await ReimpressoesDoCupomAsync(pdv));
        pedido.Pedido.Usuario = "2";
        pedido.Pedido.Pin = "4321";
        pedido.Pedido.Motivo = "Cliente pediu o cupom do presente";
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => venda.Dialogo is null || pedido.Pedido.Erro is not null, "cupom liberado");
        Assert.Null(pedido.Pedido.Erro);
        Assert.Equal("Cupom de troca da última venda impresso.", pdv.Texto("TextoMensagem"));
        await using (var db = Banco(pdv))
        {
            var trabalho = await db.FilaImpressao.AsNoTracking().SingleAsync(f => f.TipoDocumento == LayoutCupomTroca.TipoDocumentoCupom, Ct);
            Assert.Equal((Guid?)vendida.Venda.Id, trabalho.ReferenciaId);
        }

        var liberada = Assert.Single(await ReimpressoesDoCupomAsync(pdv));
        Assert.Equal(
            ($"Cupom de troca da venda {numero}, liberado por CARLOS", (Guid?)maria.Id, (Guid?)Carlos, ServicoVenda.LocalizacaoSuspensao,
                "Cliente pediu o cupom do presente", "vendas", (Guid?)vendida.Venda.Id),
            (liberada.Descricao, liberada.UsuarioId, liberada.AutorizadoPorId, liberada.Localizacao, liberada.Motivo, liberada.Entidade, liberada.RegistroId));

        // Pela gestão de vendas (F12): o mesmo pedido, com a localização da gestão.
        pdv.Tecla(Key.F12);
        await pdv.EsperarAsync(() => venda.Dialogo is DialogoGestaoVendasViewModel, "gestão de vendas");
        var gestao = (DialogoGestaoVendasViewModel)venda.Dialogo!;
        await gestao.Atualizacao;
        await gestao.CupomTrocaCommand.ExecuteAsync(null);
        await pdv.EsperarFocoAsync("CampoSupervisor");
        var pedidoGestao = Assert.IsType<DialogoLiberacaoViewModel>(venda.Dialogo);
        Assert.Contains($"Cupom de troca da venda {numero}", pedidoGestao.Titulo);
        Assert.Single(await ReimpressoesDoCupomAsync(pdv));
        pedidoGestao.Pedido.Usuario = "2";
        pedidoGestao.Pedido.Pin = "4321";
        pedidoGestao.Pedido.Motivo = "Segunda via do cupom do presente";
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => venda.Dialogo is DialogoGestaoVendasViewModel, "volta à gestão");
        await using (var db = Banco(pdv))
        {
            Assert.Equal(2, await db.FilaImpressao.CountAsync(f => f.TipoDocumento == LayoutCupomTroca.TipoDocumentoCupom, Ct));
        }

        var daGestao = Assert.Single(await ReimpressoesDoCupomAsync(pdv), a => a.Localizacao == ServicoVenda.LocalizacaoGestaoVendas);
        Assert.Equal(((Guid?)maria.Id, (Guid?)Carlos, "Segunda via do cupom do presente"), (daGestao.UsuarioId, daGestao.AutorizadoPorId, daGestao.Motivo));
    }

    /// <summary>As auditorias <c>reimpressao</c> do cupom de troca (o documento <c>cupom_troca</c> nos dados).</summary>
    private static async Task<List<LogAuditoriaLocal>> ReimpressoesDoCupomAsync(AmbienteUi pdv)
    {
        await using var db = Banco(pdv);
        var lista = await db.LogAuditoriaLocal.AsNoTracking().Where(a => a.Acao == "reimpressao").ToListAsync(Ct);
        return lista.Where(a => JsonNode.Parse(a.Depois ?? "{}")?["documento"]?.GetValue<string>() == LayoutCupomTroca.TipoDocumentoCupom).ToList();
    }

    /// <summary>O comprovante da troca impresso, como texto.</summary>
    private static async Task<string> ComprovanteAsync(AmbienteUi pdv, Guid trocaId)
    {
        await using var db = Banco(pdv);
        return RenderizadorEscPos.RenderizarTexto(await db.FilaImpressao.AsNoTracking()
            .Where(f => f.TipoDocumento == LayoutCupomTroca.TipoDocumentoComprovante && f.ReferenciaId == trocaId).Select(f => f.Conteudo).SingleAsync(Ct));
    }

    [AvaloniaFact]
    public async Task Com_a_chave_ligada_o_cupom_de_troca_sai_com_a_venda_e_sem_o_recurso_a_tecla_bipa()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        var venda = await pdv.AtivarDemonstracaoELogarAsync();
        var agora = DateTimeOffset.UtcNow;
        await pdv.Servicos.GetRequiredService<RepositorioEspelhos>().GravarAsync(
            [
                new ConfiguracaoRegistro
                {
                    Id = Guid.Parse("019a0007-0000-7000-8000-0000000000e9"), Escopo = "loja", LojaId = CatalogoDemonstracao.LojaDemonstracao,
                    Chave = ChavesConfiguracao.ImprimeCupomTroca, Valor = "true", CriadoEm = agora, AtualizadoEm = agora, Versao = 1,
                },
            ],
            Ct);
        var vendida = await VenderAsync(pdv);
        await using (var db = Banco(pdv))
        {
            var trabalho = await db.FilaImpressao.AsNoTracking().SingleAsync(f => f.TipoDocumento == LayoutCupomTroca.TipoDocumentoCupom, Ct);
            Assert.Equal((Guid?)vendida.Venda.Id, trabalho.ReferenciaId);
        }

        // Um terminal real antes do F3-B53 (sem o troca.registrada anunciado): o Ctrl+Shift+T bipa e a venda não imprime o cupom.
        await using (var db = Banco(pdv))
        {
            var identidade = await db.IdentidadeTerminal.SingleAsync(Ct);
            identidade.UrlApi = "https://api.exemplo/";
            await db.SaveChangesAsync(Ct);
        }

        await venda.RecarregarAtalhosAsync();
        Assert.False(venda.TemAcao(AcoesAtalho.CupomTrocaUltima));
        pdv.Tecla(Key.T, RawInputModifiers.Control | RawInputModifiers.Shift);
        await AmbienteUi.Pausa();
        Assert.Equal("Ação indisponível (Ctrl+Shift+T Cupom de troca)", pdv.Texto("TextoMensagem"));
        Assert.Equal(ServicoVenda.MensagemTrocaIndisponivel,
            (await Assert.ThrowsAsync<RegraNegocioException>(() => Servico(pdv).ImprimirCupomTrocaAsync(vendida.Venda.Id, null, Ct))).Message);
        await VenderAsync(pdv);
        await using var depois = Banco(pdv);
        Assert.Equal(1, await depois.FilaImpressao.CountAsync(f => f.TipoDocumento == LayoutCupomTroca.TipoDocumentoCupom, Ct));
    }
}
