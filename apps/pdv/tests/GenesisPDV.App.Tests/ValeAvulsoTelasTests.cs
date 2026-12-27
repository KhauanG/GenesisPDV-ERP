using System.Net;
using System.Text.Json.Nodes;
using Avalonia.Controls;
using Avalonia.Headless.XUnit;
using Avalonia.Input;
using GenesisPDV.App.Servicos;
using GenesisPDV.App.ViewModels;
using GenesisPDV.Core.Caixa;
using GenesisPDV.Core.Comum;
using GenesisPDV.Core.Vales;
using GenesisPDV.Core.Vendas;
using GenesisPDV.Data;
using GenesisPDV.Data.Entidades;
using GenesisPDV.Data.Repositorios;
using GenesisPDV.Hardware.Impressora;
using GenesisPDV.Sync.Cliente;
using GenesisPDV.Sync.Protocolo;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace GenesisPDV.App.Tests;

/// <summary>
/// As operações de vale avulsas no caixa (F11 › C; PDV 23; SYNC 9.17; F3-B48), no terminal de demonstração (os recursos
/// sempre disponíveis): a emissão avulsa impressa como "VALE-COMPRA" com os 4 dígitos só no papel e o motivo na auditoria;
/// o resgate em dinheiro pelo espelho (os dígitos com o limite de erros) e pela nuvem (a reserva confere os dígitos e sai
/// logo depois), com a saída <c>devolucao_troca</c> da gaveta; o vale avulso no resumo do turno e no fechamento; o vale
/// perdido cancelado e substituído pela tela, o cancelado recusado no uso seguinte e o de fora da sessão recusado; as
/// permissões de cada operação, com a liberação. Num terminal real antes do anúncio (F3-B53), nada disso existe. Vales,
/// dígitos e operadores inventados.
/// </summary>
public class ValeAvulsoTelasTests
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static ServicoVenda Servico(AmbienteUi pdv) => pdv.Servicos.GetRequiredService<ServicoVenda>();

    private static PdvDbContext Banco(AmbienteUi pdv) => pdv.Servicos.GetRequiredService<FabricaPdvDb>().CreateDbContext();

    private static Guid SessaoId(AmbienteUi pdv) => pdv.Servicos.GetRequiredService<SessaoTerminal>().SessaoCaixa!.Id;

    /// <summary>Os 4 dígitos que o vale impresso traz (só ali existem: o caixa grava só o resumo).</summary>
    private static async Task<string> DigitosImpressosAsync(AmbienteUi pdv, Guid valeId)
    {
        await using var db = Banco(pdv);
        var conteudo = await db.FilaImpressao.AsNoTracking().Where(f => f.TipoDocumento == "vale" && f.ReferenciaId == valeId).Select(f => f.Conteudo).SingleAsync(Ct);
        var linha = RenderizadorEscPos.Renderizar(conteudo).Single(l => l.StartsWith(LayoutVale.RotuloConferencia, StringComparison.Ordinal));
        return linha[LayoutVale.RotuloConferencia.Length..].Trim();
    }

    private static IEnumerable<string> Textos(JsonNode? no) => no switch
    {
        JsonObject o => o.SelectMany(p => Textos(p.Value)),
        JsonArray a => a.SelectMany(Textos),
        JsonValue v when v.TryGetValue<string>(out var s) => [s],
        _ => [],
    };

    /// <summary>O terminal deixa de ser o de demonstração e passa a ler os recursos da nuvem pelo <c>estado_conexao</c>.</summary>
    private static async Task AnunciarAsync(AmbienteUi pdv, string versoes)
    {
        await using var db = Banco(pdv);
        var identidade = await db.IdentidadeTerminal.SingleAsync(Ct);
        identidade.UrlApi = "https://api.exemplo/";
        var estado = await db.EstadoConexao.FirstOrDefaultAsync(Ct);
        if (estado is null)
        {
            estado = new EstadoConexao();
            db.EstadoConexao.Add(estado);
        }

        estado.VersoesSchemaNuvem = versoes;
        await db.SaveChangesAsync(Ct);
    }

    [AvaloniaFact]
    public async Task Vale_avulso_impresso_resgatado_em_dinheiro_sai_da_gaveta_e_entra_no_resumo_e_no_fechamento()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        // O CARLOS (master) faz as três operações sem liberação; o fundo de troco cobre o resgate.
        await pdv.AtivarDemonstracaoELogarAsync("2", "4321", "100");
        var servico = Servico(pdv);
        Assert.Equal(new OperacoesVale(true, true, true), await servico.OperacoesValeAsync(Ct));

        var emitido = await servico.EmitirValeAvulsoAsync(new PedidoValeAvulso(25m, "Cortesia pelo atraso na entrega", null), null, Ct);
        Assert.Equal(25m, emitido.Valor);
        Assert.StartsWith("VC", emitido.Codigo, StringComparison.Ordinal);
        await using (var db = Banco(pdv))
        {
            var evento = await db.EventosSaida.AsNoTracking().SingleAsync(e => e.Tipo == "vale.emitido", Ct);
            Assert.Equal((1, "vale", emitido.ValeId), (evento.VersaoSchema, evento.AgregadoTipo, evento.AgregadoId));
            var payload = JsonNode.Parse(evento.Payload)!;
            var vale = payload["vales"]![0]!;
            Assert.Equal(("vale_compra", "manual", "25.00", "25.00", emitido.Codigo),
                (vale["tipo"]!.GetValue<string>(), vale["origem_tipo"]!.GetValue<string>(), vale["valor_original"]!.GetValue<string>(),
                    vale["saldo"]!.GetValue<string>(), vale["codigo"]!.GetValue<string>()));
            Assert.Null(vale["origem_id"]);
            var linha = await db.Set<ValeRegistro>().AsNoTracking().SingleAsync(v => v.Id == emitido.ValeId, Ct);
            Assert.Equal((true, 0m, 0L), (linha.CriadoLocalmente, linha.Saldo, linha.Versao));
            var emissao = await db.MovimentosVale.AsNoTracking().SingleAsync(Ct);
            Assert.Equal((TipoMovimentoVale.Emissao, 25m, (Guid?)evento.Id), (emissao.Tipo, emissao.Valor, emissao.EventoId));

            // Impresso como VALE-COMPRA; os dígitos só no papel (nem no evento, nem na auditoria); o motivo, na auditoria.
            var impresso = RenderizadorEscPos.RenderizarTexto(await db.FilaImpressao.AsNoTracking().Where(f => f.TipoDocumento == "vale").Select(f => f.Conteudo).SingleAsync(Ct));
            Assert.Contains(LayoutVale.TituloCompra, impresso, StringComparison.Ordinal);
            var digitosImpressos = await DigitosImpressosAsync(pdv, emitido.ValeId);
            Assert.Matches("^[0-9]{4}$", digitosImpressos);
            Assert.DoesNotContain(digitosImpressos, Textos(payload));
            var criar = await db.LogAuditoriaLocal.AsNoTracking().SingleAsync(a => a.Acao == "criar" && a.RegistroId == emitido.ValeId, Ct);
            Assert.Equal("Cortesia pelo atraso na entrega", criar.Motivo);
            // A descrição exata (sem os dígitos): procurar os 4 dígitos como trecho falharia quando o sorteio coincide com
            // um pedaço do código do vale.
            Assert.Equal($"Vale avulso {emitido.Codigo} de R$ 25,00 emitido", criar.Descricao);
        }

        // O resumo do turno conta o vale avulso (sem troca).
        var repositorio = pdv.Servicos.GetRequiredService<RepositorioCaixa>();
        var resumo = (await repositorio.ApurarAsync(SessaoId(pdv), Ct)).Resumo;
        Assert.Equal((0, 25m), (resumo.QtdTrocas, resumo.TotalValesEmitidos));

        // O resgate pelo espelho (sem nuvem): o saldo estimado, os dígitos com o limite de erros.
        var lido = await servico.ConsultarValeResgateAsync(emitido.Codigo, Ct);
        Assert.Equal((false, true, false, 25m), (lido.Online, lido.ExigeDigitos, lido.Vencido, lido.Vale.Saldo));
        var digitos = await DigitosImpressosAsync(pdv, emitido.ValeId);
        var errados = digitos == "0000" ? "1111" : "0000";
        Assert.Contains("restam", (await Assert.ThrowsAsync<RegraNegocioException>(() => servico.ResgatarValeAsync(lido, errados, 10m, null, Ct))).Message,
            StringComparison.Ordinal);
        var vales = pdv.Servicos.GetRequiredService<RepositorioVales>();
        Assert.Equal(1, (await vales.TentativasAsync(emitido.ValeId, Ct)).Erros);
        Assert.Equal(ServicoVenda.MensagemValeSemDigitos,
            (await Assert.ThrowsAsync<RegraNegocioException>(() => servico.ResgatarValeAsync(lido, null, 10m, null, Ct))).Message);
        Assert.Equal(RegrasValeAvulso.Mensagem(RecusaValeAvulso.AcimaDoSaldo, lido.Vale),
            (await Assert.ThrowsAsync<RegraNegocioException>(() => servico.ResgatarValeAsync(lido, digitos, 25.01m, null, Ct))).Message);

        var gavetaAntes = await repositorio.DinheiroGavetaAsync(SessaoId(pdv), Ct);
        var resgate = await servico.ResgatarValeAsync(lido, digitos, 10m, null, Ct);
        Assert.Equal(10m, resgate.Valor);
        Assert.Equal(gavetaAntes - 10m, await repositorio.DinheiroGavetaAsync(SessaoId(pdv), Ct));
        Assert.Equal(15m, await vales.SaldoEstimadoAsync(emitido.ValeId, Ct));
        Assert.Equal(0, (await vales.TentativasAsync(emitido.ValeId, Ct)).Erros);
        await using (var db = Banco(pdv))
        {
            var movimento = await db.MovimentosCaixa.AsNoTracking().SingleAsync(m => m.Tipo == TipoMovimentoCaixa.DevolucaoTroca, Ct);
            Assert.Equal((10m, (Guid?)null, (Guid?)null, $"Resgate do vale {emitido.Codigo}"),
                (movimento.Valor, movimento.TrocaId, movimento.AutorizadoPorId, movimento.Observacao));
            var evento = await db.EventosSaida.AsNoTracking().SingleAsync(e => e.Tipo == "vale.utilizado", Ct);
            var payload = JsonNode.Parse(evento.Payload)!;
            Assert.Equal(("25.00", "-10.00", "10.00"), (payload["saldo_local_antes"]!.GetValue<string>(),
                payload["movimentos_vale"]![0]!["valor"]!.GetValue<string>(), payload["movimentos_caixa"]![0]!["valor"]!.GetValue<string>()));
            Assert.Null(payload["movimentos_caixa"]![0]!["troca_id"]);
            Assert.Contains("\"vale\"", evento.Dependencias, StringComparison.Ordinal);
            Assert.DoesNotContain(digitos, Textos(payload));
            var utilizacao = await db.MovimentosVale.AsNoTracking().SingleAsync(m => m.Tipo == TipoMovimentoVale.Utilizacao, Ct);
            Assert.Equal((-10m, (Guid?)evento.Id), (utilizacao.Valor, utilizacao.EventoId));
        }

        // O fechamento: o resumo leva o vale avulso (e não a troca), e o relatório imprime "Vales emitidos".
        var caixa = pdv.Servicos.GetRequiredService<ServicoCaixa>();
        var fechamento = await caixa.PrepararFechamentoAsync(ct: Ct);
        await caixa.ContarFechamentoAsync(fechamento, fechamento.Fechamento.FormasContadas.ToDictionary(f => f.Forma.Id, f => f.Calculado), Ct);
        var fechado = await caixa.FecharAsync(fechamento, fechamento.Fechamento.Confirmar(zeraCaixa: true, null), null, ct: Ct);
        Assert.Contains("Vales emitidos:", fechado.Relatorio, StringComparison.Ordinal);
        Assert.DoesNotContain("Trocas:", fechado.Relatorio, StringComparison.Ordinal);
        await using var aposFechar = Banco(pdv);
        var resumoFechado = JsonNode.Parse((await aposFechar.EventosSaida.AsNoTracking().SingleAsync(e => e.Tipo == "caixa.fechado", Ct)).Payload)!["fechamentos_caixa"]!["resumo"]!;
        Assert.Equal((0, "25.00"), (resumoFechado["qtd_trocas"]!.GetValue<int>(), resumoFechado["total_vales_emitidos"]!.GetValue<string>()));
    }

    [AvaloniaFact]
    public async Task Vale_perdido_cancelado_e_substituido_pela_tela_e_o_cancelado_recusado_no_uso_seguinte()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        var venda = await pdv.AtivarDemonstracaoELogarAsync("2", "4321", "100");
        var codigoErp = await ValeCaixaTelasTests.PrepararAsync(pdv);
        var servico = Servico(pdv);
        var perdido = await servico.EmitirValeAvulsoAsync(new PedidoValeAvulso(30m, "Troco em vale", null), null, Ct);
        var digitos = await DigitosImpressosAsync(pdv, perdido.ValeId);
        await venda.RecarregarAtalhosAsync();

        // F11 › C › 3: o código, Enter; o motivo, Enter; a tela passa à emissão do vale novo com o saldo; Enter emite.
        pdv.Tecla(Key.F11);
        await pdv.EsperarAsync(() => venda.Dialogo is DialogoFuncoesViewModel, "funções");
        Assert.True(pdv.Controle<Button>("OpcaoFuncaoC").IsVisible);
        pdv.Tecla(Key.C);
        await pdv.EsperarAsync(() => venda.Dialogo is DialogoValesViewModel, "menu dos vales");
        pdv.Tecla(Key.D3);
        await pdv.EsperarFocoAsync("CampoCodigoValeAvulso");
        pdv.Digitar(perdido.Codigo);
        pdv.Tecla(Key.Enter);
        await pdv.EsperarFocoAsync("CampoMotivoValeAvulso");
        var formulario = Assert.IsType<DialogoValeAvulsoViewModel>(venda.Dialogo);
        Assert.Contains("saldo R$ 30,00", formulario.ValeTexto, StringComparison.Ordinal);
        pdv.Digitar("Cliente perdeu o vale");
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => venda.Dialogo is DialogoValeAvulsoViewModel { Operacao: OperacaoValeAvulso.Emitir }, "emissão do vale novo");
        var novo = (DialogoValeAvulsoViewModel)venda.Dialogo!;
        Assert.Equal(("30,00", $"Substitui o vale {perdido.Codigo}"), (novo.Valor, novo.Motivo));
        await pdv.EsperarFocoAsync("CampoValorValeAvulso");
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => venda.Dialogo is null, "vale novo emitido");

        await using (var db = Banco(pdv))
        {
            var cancelado = await db.EventosSaida.AsNoTracking().SingleAsync(e => e.Tipo == "vale.cancelado", Ct);
            var payload = JsonNode.Parse(cancelado.Payload)!;
            Assert.Equal(("cancelado", "Cliente perdeu o vale", "30.00", "-30.00"),
                (payload["vales"]!["status"]!.GetValue<string>(), payload["vales"]!["motivo_cancelamento"]!.GetValue<string>(),
                    payload["saldo_local_antes"]!.GetValue<string>(), payload["movimentos_vale"]![0]!["valor"]!.GetValue<string>()));
            Assert.Equal(perdido.ValeId, cancelado.AgregadoId);
            var linha = await db.Set<ValeRegistro>().AsNoTracking().SingleAsync(v => v.Id == perdido.ValeId, Ct);
            Assert.Equal((StatusVale.Cancelado, "Cliente perdeu o vale"), (linha.Status, linha.MotivoCancelamento));
            Assert.True(await db.LogAuditoriaLocal.AnyAsync(a => a.Acao == "cancelar" && a.RegistroId == perdido.ValeId, Ct));
            var emitidos = await db.EventosSaida.AsNoTracking().Where(e => e.Tipo == "vale.emitido").OrderBy(e => e.SequenciaTerminal).ToListAsync(Ct);
            Assert.Equal(2, emitidos.Count);
            var substituto = JsonNode.Parse(emitidos[1].Payload)!["vales"]![0]!;
            Assert.Equal("30.00", substituto["valor_original"]!.GetValue<string>());
            Assert.True(await db.LogAuditoriaLocal.AnyAsync(a => a.Acao == "criar" && a.Motivo == $"Substitui o vale {perdido.Codigo}", Ct));
        }

        Assert.Equal(0m, await pdv.Servicos.GetRequiredService<RepositorioVales>().SaldoEstimadoAsync(perdido.ValeId, Ct));
        // O resumo: o cancelado sai da soma; fica o vale novo.
        var resumo = (await pdv.Servicos.GetRequiredService<RepositorioCaixa>().ApurarAsync(SessaoId(pdv), Ct)).Resumo;
        Assert.Equal(30m, resumo.TotalValesEmitidos);

        // O cancelado é recusado no uso seguinte: no resgate, no cancelamento e no pagamento.
        Assert.Equal($"Vale {perdido.Codigo} já cancelado.",
            (await Assert.ThrowsAsync<RegraNegocioException>(() => servico.ConsultarValeResgateAsync(perdido.Codigo, Ct))).Message);
        Assert.Equal($"Vale {perdido.Codigo} já cancelado.",
            (await Assert.ThrowsAsync<RegraNegocioException>(() => servico.ConsultarValeCancelamentoAsync(perdido.Codigo, Ct))).Message);
        // O vale do ERP (sem o terminal de emissão) não se cancela no caixa.
        Assert.Contains("cancele pelo ERP",
            (await Assert.ThrowsAsync<RegraNegocioException>(() => servico.ConsultarValeCancelamentoAsync(codigoErp, Ct))).Message, StringComparison.Ordinal);
        await pdv.EntrarCodigoAsync("0044");
        await servico.IniciarPagamentoAsync(Ct);
        var forma = Assert.Single(await servico.FormasPagamentoAsync(Ct), f => f.Id == ValeCaixaTelasTests.FormaVale);
        Assert.Contains("cancelado",
            (await Assert.ThrowsAsync<RegraNegocioException>(() => servico.PrepararValeAsync(forma, perdido.Codigo, digitos, 5m, Ct))).Message,
            StringComparison.OrdinalIgnoreCase);
    }

    [AvaloniaFact]
    public async Task Resgate_online_confere_os_digitos_na_reserva_e_a_libera_depois_da_confirmacao()
    {
        var nuvem = new ClienteSyncVales();
        using var pdv = await AmbienteUi.IniciarAsync(ajustar: ClienteSyncVales.Registrar(nuvem));
        await pdv.AtivarDemonstracaoELogarAsync("2", "4321", "100");
        var codigo = await ValeCaixaTelasTests.PrepararAsync(pdv);
        var servico = Servico(pdv);
        var vale = ValeCaixaTelasTests.Vale;
        nuvem.Consulta = _ => new RespostaConsultaVale("2026-12-26T12:00:00.000Z", vale, codigo, "vale_troca", "ativo", "50.00", "0.00", "40.00",
            DateOnly.FromDateTime(DateTime.UtcNow).AddDays(30).ToString("yyyy-MM-dd", System.Globalization.CultureInfo.InvariantCulture), 2, ExigeConferencia: true);
        nuvem.Alterar = (_, _, corpo) =>
        {
            var pedido = corpo as RequisicaoReservaVale;
            return new RespostaReservaVale(Guid.CreateVersion7(), vale, pedido?.VendaId ?? Guid.Empty, pedido?.PagamentoVendaId ?? Guid.Empty,
                pedido?.Valor ?? "0.00", "ativa", "2026-12-26T12:10:00.000Z", null, "50.00", "20.00");
        };

        // Online: o menor entre o disponível da nuvem (40) e o estimado do espelho (50).
        var lido = await servico.ConsultarValeResgateAsync(codigo, Ct);
        Assert.Equal((true, true, 40m), (lido.Online, lido.ExigeDigitos, lido.Vale.Saldo));

        // O CONFERENCIA_INVALIDA da reserva conta na vales_tentativas, como no pagamento.
        nuvem.Alterar = (_, _, _) => throw ClienteSyncVales.Recusa(HttpStatusCode.UnprocessableEntity, "CONFERENCIA_INVALIDA", "Código de conferência do vale não confere.");
        await Assert.ThrowsAsync<RegraNegocioException>(() => servico.ResgatarValeAsync(lido, "1111", 20m, null, Ct));
        Assert.Equal(1, (await pdv.Servicos.GetRequiredService<RepositorioVales>().TentativasAsync(vale, Ct)).Erros);
        nuvem.Alterar = (_, _, corpo) =>
        {
            var pedido = corpo as RequisicaoReservaVale;
            return new RespostaReservaVale(Guid.CreateVersion7(), vale, pedido?.VendaId ?? Guid.Empty, pedido?.PagamentoVendaId ?? Guid.Empty,
                pedido?.Valor ?? "0.00", "ativa", "2026-12-26T12:10:00.000Z", null, "50.00", "20.00");
        };
        nuvem.Alteracoes.Clear();

        await servico.ResgatarValeAsync(lido, "4821", 20m, null, Ct);

        // A reserva levou os dígitos e o id da utilização, e fica: o vale.utilizado ainda não chegou à nuvem, e liberá-la
        // agora mostraria o saldo inteiro aos outros caixas online até ele chegar.
        var reservar = Assert.Single(nuvem.Alteracoes);
        var pedido = Assert.IsType<RequisicaoReservaVale>(reservar.Corpo);
        Assert.Equal((HttpMethod.Post, $"sync/consultas/vales/{vale:D}/reservar", "20.00", "4821"), (reservar.Metodo, reservar.Rota, pedido.Valor, pedido.Conferencia));
        await using (var db = Banco(pdv))
        {
            var utilizacao = await db.MovimentosVale.AsNoTracking().SingleAsync(m => m.Tipo == TipoMovimentoVale.Utilizacao, Ct);
            Assert.Equal((pedido.PagamentoVendaId, -20m), (utilizacao.Id, utilizacao.Valor));
            var evento = await db.EventosSaida.AsNoTracking().SingleAsync(e => e.Tipo == "vale.utilizado", Ct);
            Assert.Equal("40.00", JsonNode.Parse(evento.Payload)!["saldo_local_antes"]!.GetValue<string>());
        }

        // A leitura seguinte antes da confirmação não a solta; depois de a nuvem confirmar o vale.utilizado, solta.
        var releitura = await servico.ConsultarValeResgateAsync(codigo, Ct);
        Assert.Single(nuvem.Alteracoes);
        await using (var db = Banco(pdv))
        {
            await db.EventosSaida.Where(e => e.Tipo == "vale.utilizado").ExecuteUpdateAsync(e => e.SetProperty(x => x.Status, StatusEventoSaida.Confirmado), Ct);
        }

        releitura = await servico.ConsultarValeResgateAsync(codigo, Ct);
        Assert.Equal(2, nuvem.Alteracoes.Count);
        Assert.Equal((HttpMethod.Delete, $"sync/consultas/vales/{vale:D}/reservas/{pedido.PagamentoVendaId:D}"), (nuvem.Alteracoes[1].Metodo, nuvem.Alteracoes[1].Rota));
        await servico.ConsultarValeResgateAsync(codigo, Ct);
        Assert.Equal(2, nuvem.Alteracoes.Count);

        // A reserva sem resposta (a consulta respondeu, a rede caiu na reserva) segue pelo espelho como no pagamento: a
        // loja que exige internet recusa, e a reserva tentada sai por garantia.
        var respondendo = nuvem.Alterar;
        nuvem.Alterar = (metodo, rota, corpo) => metodo == HttpMethod.Post ? throw new HttpRequestException("A rede caiu.") : respondendo(metodo, rota, corpo);
        var agora = DateTimeOffset.UtcNow;
        var chave = new ConfiguracaoRegistro
        {
            Id = Guid.CreateVersion7(),
            Escopo = "loja",
            LojaId = CatalogoDemonstracao.LojaDemonstracao,
            Chave = ChavesConfiguracao.ValeExigeOnline,
            Valor = "true",
            CriadoEm = agora,
            AtualizadoEm = agora,
            Versao = 1,
        };
        await pdv.Servicos.GetRequiredService<RepositorioEspelhos>().GravarAsync([chave], Ct);
        Assert.Equal(ServicoVenda.MensagemValeExigeOnline,
            (await Assert.ThrowsAsync<RegraNegocioException>(() => servico.ResgatarValeAsync(releitura, "4821", 5m, null, Ct))).Message);
        var tentada = Assert.IsType<RequisicaoReservaVale>(nuvem.Alteracoes.Last(a => a.Metodo == HttpMethod.Post).Corpo).PagamentoVendaId;
        Assert.Equal((HttpMethod.Delete, $"sync/consultas/vales/{vale:D}/reservas/{tentada:D}"), (nuvem.Alteracoes[^1].Metodo, nuvem.Alteracoes[^1].Rota));

        // Sem a chave, os dígitos errados recusados pelo espelho também soltam a tentada; nada foi gravado.
        await pdv.Servicos.GetRequiredService<RepositorioEspelhos>().GravarAsync(
            [
                new ConfiguracaoRegistro
                {
                    Id = chave.Id, Escopo = "loja", LojaId = CatalogoDemonstracao.LojaDemonstracao, Chave = ChavesConfiguracao.ValeExigeOnline,
                    Valor = "false", CriadoEm = agora, AtualizadoEm = DateTimeOffset.UtcNow, Versao = 2,
                },
            ],
            Ct);
        Assert.Contains("restam", (await Assert.ThrowsAsync<RegraNegocioException>(() => servico.ResgatarValeAsync(releitura, "1111", 5m, null, Ct))).Message,
            StringComparison.Ordinal);
        tentada = Assert.IsType<RequisicaoReservaVale>(nuvem.Alteracoes.Last(a => a.Metodo == HttpMethod.Post).Corpo).PagamentoVendaId;
        Assert.Equal((HttpMethod.Delete, $"sync/consultas/vales/{vale:D}/reservas/{tentada:D}"), (nuvem.Alteracoes[^1].Metodo, nuvem.Alteracoes[^1].Rota));
        await using var depois = Banco(pdv);
        Assert.Equal(1, await depois.EventosSaida.CountAsync(e => e.Tipo == "vale.utilizado", Ct));
    }

    [AvaloniaFact]
    public async Task Cada_operacao_pede_a_propria_permissao_e_o_supervisor_libera()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        await pdv.AtivarDemonstracaoELogarAsync(fundo: "100");
        var servico = Servico(pdv);
        var sessaoTerminal = pdv.Servicos.GetRequiredService<SessaoTerminal>();
        var logado = sessaoTerminal.Operador!;
        sessaoTerminal.Operador = new Operador(logado.Id, logado.Codigo, logado.Login, logado.Nome, 0m, Permissoes: new HashSet<string>(PermissoesPdv.PerfilOperador));
        Assert.Equal(PermissoesPdv.ValeEmitir, servico.PermissaoParaEmitirVale());
        Assert.Equal(PermissoesPdv.TrocaRealizar, servico.PermissaoParaCancelarVale());

        var pedido = new PedidoValeAvulso(20m, "Cortesia", null);
        Assert.Equal(ServicoCaixa.MensagemSemPermissao,
            (await Assert.ThrowsAsync<RegraNegocioException>(() => servico.EmitirValeAvulsoAsync(pedido, null, Ct))).Message);
        var semEmitir = new Operador(Guid.CreateVersion7(), 8, "supervisor", "SUPERVISOR", 0m,
            Permissoes: new HashSet<string> { PermissoesPdv.Supervisor, PermissoesPdv.TrocaRealizar });
        Assert.StartsWith("Liberação negada",
            (await Assert.ThrowsAsync<RegraNegocioException>(() => servico.EmitirValeAvulsoAsync(pedido, new LiberacaoConcedida(semEmitir, "cortesia", DateTimeOffset.UtcNow), Ct))).Message,
            StringComparison.Ordinal);
        var encarregado = new Operador(Guid.CreateVersion7(), 7, "encarregado", "ENCARREGADO", 0m,
            Permissoes: new HashSet<string> { PermissoesPdv.ValeEmitir, PermissoesPdv.TrocaRealizar, PermissoesPdv.TrocaDevolverDinheiro });
        var emitido = await servico.EmitirValeAvulsoAsync(pedido, new LiberacaoConcedida(encarregado, "Cortesia autorizada", DateTimeOffset.UtcNow), Ct);

        // O resgate pede pdv.troca.devolver_dinheiro: a liberação fica em quem autorizou a saída da gaveta.
        var lido = await servico.ConsultarValeResgateAsync(emitido.Codigo, Ct);
        Assert.Equal(PermissoesPdv.TrocaDevolverDinheiro, servico.PermissaoParaResgatarVale(lido));
        var digitos = await DigitosImpressosAsync(pdv, emitido.ValeId);
        Assert.Equal(ServicoCaixa.MensagemSemPermissao,
            (await Assert.ThrowsAsync<RegraNegocioException>(() => servico.ResgatarValeAsync(lido, digitos, 5m, null, Ct))).Message);
        await servico.ResgatarValeAsync(lido, digitos, 5m, new LiberacaoConcedida(encarregado, "Cliente quer o dinheiro", DateTimeOffset.UtcNow), Ct);

        // O cancelamento pede pdv.troca.realizar; quem cancela é quem liberou.
        var cancelar = await servico.ConsultarValeCancelamentoAsync(emitido.Codigo, Ct);
        Assert.Equal(15m, cancelar.Vale.Saldo);
        Assert.Equal(ServicoCaixa.MensagemSemPermissao,
            (await Assert.ThrowsAsync<RegraNegocioException>(() => servico.CancelarValeAsync(cancelar, "Emitido errado", null, Ct))).Message);
        Assert.Equal("Informe o motivo.",
            (await Assert.ThrowsAsync<RegraNegocioException>(() => servico.CancelarValeAsync(cancelar, " ", new LiberacaoConcedida(encarregado, "x", DateTimeOffset.UtcNow), Ct))).Message);
        await servico.CancelarValeAsync(cancelar, "Emitido errado", new LiberacaoConcedida(encarregado, "Emitido errado", DateTimeOffset.UtcNow), Ct);

        await using var db = Banco(pdv);
        var movimento = await db.MovimentosCaixa.AsNoTracking().SingleAsync(m => m.Tipo == TipoMovimentoCaixa.DevolucaoTroca, Ct);
        Assert.Equal((Guid?)encarregado.Id, movimento.AutorizadoPorId);
        var linha = await db.Set<ValeRegistro>().AsNoTracking().SingleAsync(v => v.Id == emitido.ValeId, Ct);
        Assert.Equal((Guid?)encarregado.Id, linha.CanceladoPorId);
        // O cancelado_por_id é quem liberou; o movimento e o usuario_id do envelope, o operador que executou (SYNC 7.3).
        var cancelamento = await db.MovimentosVale.AsNoTracking().SingleAsync(m => m.Tipo == TipoMovimentoVale.Cancelamento, Ct);
        Assert.Equal((-15m, (Guid?)logado.Id), (cancelamento.Valor, cancelamento.UsuarioId));
        var cancelado = await db.EventosSaida.AsNoTracking().SingleAsync(e => e.Tipo == "vale.cancelado", Ct);
        Assert.Equal((Guid?)logado.Id, cancelado.UsuarioId);
        var payloadCancelado = JsonNode.Parse(cancelado.Payload)!;
        Assert.Equal((encarregado.Id.ToString(), logado.Id.ToString()),
            (payloadCancelado["vales"]!["cancelado_por_id"]!.GetValue<string>(), payloadCancelado["movimentos_vale"]![0]!["usuario_id"]!.GetValue<string>()));
        Assert.Equal(3, await db.LogAuditoriaLocal.CountAsync(a => a.Acao == "liberacao" && a.RegistroId == emitido.ValeId && a.AutorizadoPorId == encarregado.Id, Ct));
    }

    [AvaloniaFact]
    public async Task Vale_avulso_ainda_subindo_segue_pelo_espelho_no_404_da_nuvem_no_resgate_e_no_pagamento()
    {
        // A nuvem responde, mas ainda não tem o vale: o vale.emitido dele continua na fila deste caixa.
        var nuvem = new ClienteSyncVales { Consulta = _ => throw ClienteSyncVales.Recusa(HttpStatusCode.NotFound, "VALE_NAO_ENCONTRADO", "Vale não encontrado.") };
        using var pdv = await AmbienteUi.IniciarAsync(ajustar: ClienteSyncVales.Registrar(nuvem));
        await pdv.AtivarDemonstracaoELogarAsync("2", "4321", "100");
        await ValeCaixaTelasTests.PrepararAsync(pdv);
        var servico = Servico(pdv);
        // Até na loja que exige internet: o vale que só existe aqui não tem outro caixa para usá-lo ao mesmo tempo.
        var agora = DateTimeOffset.UtcNow;
        await pdv.Servicos.GetRequiredService<RepositorioEspelhos>().GravarAsync(
            [
                new ConfiguracaoRegistro
                {
                    Id = Guid.CreateVersion7(), Escopo = "loja", LojaId = CatalogoDemonstracao.LojaDemonstracao, Chave = ChavesConfiguracao.ValeExigeOnline,
                    Valor = "true", CriadoEm = agora, AtualizadoEm = agora, Versao = 1,
                },
            ],
            Ct);
        var emitido = await servico.EmitirValeAvulsoAsync(new PedidoValeAvulso(30m, "Substitui o vale perdido", null), null, Ct);
        var digitos = await DigitosImpressosAsync(pdv, emitido.ValeId);

        // O resgate: o 404 com o vale.emitido a caminho segue pelo espelho (o saldo estimado); o vale.utilizado depende do vale.
        var lido = await servico.ConsultarValeResgateAsync(emitido.Codigo, Ct);
        Assert.Equal((false, true, 30m, (Guid?)null), (lido.Online, lido.ExigeDigitos, lido.Vale.Saldo, lido.TrocaDoVale));
        await servico.ResgatarValeAsync(lido, digitos, 10m, null, Ct);
        Assert.Empty(nuvem.Alteracoes);
        await using (var db = Banco(pdv))
        {
            var utilizado = await db.EventosSaida.AsNoTracking().SingleAsync(e => e.Tipo == "vale.utilizado", Ct);
            Assert.Contains(emitido.ValeId.ToString(), utilizado.Dependencias, StringComparison.Ordinal);
        }

        // O pagamento: também pelo espelho; a venda declara o vale como dependência (SYNC 8.5).
        await pdv.EntrarCodigoAsync("0044");
        await servico.IniciarPagamentoAsync(Ct);
        var forma = Assert.Single(await servico.FormasPagamentoAsync(Ct), f => f.Id == ValeCaixaTelasTests.FormaVale);
        var preparado = await servico.PrepararValeAsync(forma, emitido.Codigo, digitos, 5m, Ct);
        Assert.Equal((true, 20m), (preparado.Offline, preparado.Vale.Saldo));
        await servico.LancarPagamentoAsync(forma, 5m, vale: preparado, ct: Ct);
        var dinheiro = Assert.Single(await servico.FormasPagamentoAsync(Ct), f => f.TipoForma == "dinheiro");
        Assert.NotNull(await servico.LancarPagamentoAsync(dinheiro, servico.Atual!.Falta, ct: Ct));
        await using (var db = Banco(pdv))
        {
            var venda = await db.EventosSaida.AsNoTracking().SingleAsync(e => e.Tipo == "venda.finalizada", Ct);
            Assert.Contains(emitido.ValeId.ToString(), venda.Dependencias, StringComparison.Ordinal);
            Assert.Contains("\"vale\"", venda.Dependencias, StringComparison.Ordinal);

            // Recusado pela nuvem, o vale.emitido deixa de estar a caminho: o 404 volta a ser "não encontrado".
            await db.EventosSaida.Where(e => e.Tipo == "vale.emitido").ExecuteUpdateAsync(e => e.SetProperty(x => x.Status, StatusEventoSaida.Rejeitado), Ct);
        }

        Assert.Equal($"Vale {emitido.Codigo} não encontrado.",
            (await Assert.ThrowsAsync<RegraNegocioException>(() => servico.ConsultarValeResgateAsync(emitido.Codigo, Ct))).Message);
    }

    [AvaloniaFact]
    public async Task Vale_cancelado_aqui_continua_cancelado_no_pagamento_online_antes_de_a_nuvem_aplicar()
    {
        var nuvem = new ClienteSyncVales();
        using var pdv = await AmbienteUi.IniciarAsync(ajustar: ClienteSyncVales.Registrar(nuvem));
        await pdv.AtivarDemonstracaoELogarAsync("2", "4321", "100");
        await ValeCaixaTelasTests.PrepararAsync(pdv);
        var servico = Servico(pdv);
        var emitido = await servico.EmitirValeAvulsoAsync(new PedidoValeAvulso(50m, "Cortesia", null), null, Ct);
        var digitos = await DigitosImpressosAsync(pdv, emitido.ValeId);
        var validade = DateOnly.FromDateTime(DateTime.UtcNow).AddDays(30).ToString("yyyy-MM-dd", System.Globalization.CultureInfo.InvariantCulture);
        RespostaConsultaVale Nuvem(string status, string saldo) =>
            new("2026-12-26T12:00:00.000Z", emitido.ValeId, emitido.Codigo, "vale_compra", status, saldo, "0.00", saldo, validade, 2, ExigeConferencia: true);

        // O vale que o ERP já cancelou não se cancela de novo no caixa.
        nuvem.Consulta = _ => Nuvem("cancelado", "0.00");
        Assert.Equal($"Vale {emitido.Codigo} já cancelado (no ERP).",
            (await Assert.ThrowsAsync<RegraNegocioException>(() => servico.ConsultarValeCancelamentoAsync(emitido.Codigo, Ct))).Message);

        // Outro caixa usou 20,00 online: a nuvem tem 30,00 e o espelho ainda estima 50,00. O cancelamento leva o menor (30),
        // e o estimado local fica em 20,00.
        nuvem.Consulta = _ => Nuvem("ativo", "30.00");
        var cancelar = await servico.ConsultarValeCancelamentoAsync(emitido.Codigo, Ct);
        Assert.Equal(30m, cancelar.Vale.Saldo);
        await servico.CancelarValeAsync(cancelar, "Emitido errado", null, Ct);
        Assert.Equal(20m, await pdv.Servicos.GetRequiredService<RepositorioVales>().SaldoEstimadoAsync(emitido.ValeId, Ct));

        // Antes de a nuvem aplicar o vale.cancelado (ela ainda diz "ativo", 30,00), a venda online recusa o vale cancelado
        // aqui, sem reservar.
        await pdv.EntrarCodigoAsync("0044");
        await servico.IniciarPagamentoAsync(Ct);
        var forma = Assert.Single(await servico.FormasPagamentoAsync(Ct), f => f.Id == ValeCaixaTelasTests.FormaVale);
        Assert.Contains("cancelado",
            (await Assert.ThrowsAsync<RegraNegocioException>(() => servico.PrepararValeAsync(forma, emitido.Codigo, digitos, 10m, Ct))).Message,
            StringComparison.OrdinalIgnoreCase);
        Assert.Empty(nuvem.Alteracoes);
    }

    [AvaloniaFact]
    public async Task Vale_em_uso_em_outro_caixa_nao_se_cancela_pelo_saldo_nem_oferece_o_substituto()
    {
        var nuvem = new ClienteSyncVales();
        using var pdv = await AmbienteUi.IniciarAsync(ajustar: ClienteSyncVales.Registrar(nuvem));
        await pdv.AtivarDemonstracaoELogarAsync("2", "4321", "100");
        await ValeCaixaTelasTests.PrepararAsync(pdv);
        var servico = Servico(pdv);
        var emitido = await servico.EmitirValeAvulsoAsync(new PedidoValeAvulso(50m, "Cortesia", null), null, Ct);
        var validade = DateOnly.FromDateTime(DateTime.UtcNow).AddDays(30).ToString("yyyy-MM-dd", System.Globalization.CultureInfo.InvariantCulture);
        RespostaConsultaVale Nuvem(string reservado, string disponivel) =>
            new("2026-12-26T12:00:00.000Z", emitido.ValeId, emitido.Codigo, "vale_compra", "ativo", "50.00", reservado, disponivel, validade, 2, ExigeConferencia: true);

        // Revisão D63 do PR-26 ("vale perdido"): outro caixa reservou o vale (a venda dele em andamento). O saldo da nuvem
        // ainda é 50, mas o cancelamento por ele, seguido do vale substituto, daria o valor duas vezes: recusa.
        nuvem.Consulta = _ => Nuvem("50.00", "0.00");
        Assert.Equal(ServicoVenda.MensagemValeEmUso(emitido.Codigo),
            (await Assert.ThrowsAsync<RegraNegocioException>(() => servico.ConsultarValeCancelamentoAsync(emitido.Codigo, Ct))).Message);

        // A reserva que aparece depois da leitura (o operador digitando o motivo) também recusa, na gravação.
        nuvem.Consulta = _ => Nuvem("0.00", "50.00");
        var lido = await servico.ConsultarValeCancelamentoAsync(emitido.Codigo, Ct);
        Assert.Equal(50m, lido.Vale.Saldo);
        nuvem.Consulta = _ => Nuvem("20.00", "30.00");
        Assert.Equal(ServicoVenda.MensagemValeEmUso(emitido.Codigo),
            (await Assert.ThrowsAsync<RegraNegocioException>(() => servico.CancelarValeAsync(lido, "Cliente perdeu o vale", null, Ct))).Message);
        await using (var db = Banco(pdv))
        {
            Assert.False(await db.MovimentosVale.AnyAsync(m => m.Tipo == TipoMovimentoVale.Cancelamento, Ct));
            Assert.False(await db.EventosSaida.AnyAsync(e => e.Tipo == "vale.cancelado", Ct));
        }

        Assert.Equal(50m, await pdv.Servicos.GetRequiredService<RepositorioVales>().SaldoEstimadoAsync(emitido.ValeId, Ct));

        // A reserva saiu (a venda do outro caixa foi cancelada): cancela pelo saldo, e o substituto leva só o que saiu.
        nuvem.Consulta = _ => Nuvem("0.00", "50.00");
        Assert.Equal(50m, (await servico.CancelarValeAsync(lido, "Cliente perdeu o vale", null, Ct)).Valor);
    }

    [AvaloniaFact]
    public async Task Resgate_respeita_o_dinheiro_da_gaveta_e_a_validade_do_momento_e_o_resumo_diario_conta_o_avulso()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        // O fundo de troco (R$ 10,00) não cobre o vale de R$ 25,00.
        await pdv.AtivarDemonstracaoELogarAsync("2", "4321", "10");
        var servico = Servico(pdv);
        var emitido = await servico.EmitirValeAvulsoAsync(new PedidoValeAvulso(25m, "Cortesia", null), null, Ct);
        var digitos = await DigitosImpressosAsync(pdv, emitido.ValeId);
        var lido = await servico.ConsultarValeResgateAsync(emitido.Codigo, Ct);

        Assert.Equal("A gaveta tem só R$ 10,00 em dinheiro: resgate um valor menor ou faça um reforço antes.",
            (await Assert.ThrowsAsync<RegraNegocioException>(() => servico.ResgatarValeAsync(lido, digitos, 25m, null, Ct))).Message);

        // O dia virou entre a leitura e a confirmação e o vale venceu: as permissões da leitura não valem mais.
        var venceu = lido with { Vale = lido.Vale with { Validade = DateOnly.FromDateTime(DateTime.UtcNow).AddDays(-2) } };
        Assert.Equal($"A validade do vale {emitido.Codigo} mudou desde a leitura (o dia virou): leia o vale de novo.",
            (await Assert.ThrowsAsync<RegraNegocioException>(() => servico.ResgatarValeAsync(venceu, digitos, 5m, null, Ct))).Message);
        await using (var db = Banco(pdv))
        {
            Assert.False(await db.MovimentosCaixa.AnyAsync(m => m.Tipo == TipoMovimentoCaixa.DevolucaoTroca, Ct));
            Assert.False(await db.EventosSaida.AnyAsync(e => e.Tipo == "vale.utilizado", Ct));
        }

        // O resumo diário (Central › F11 › 6) de um dia só com o vale avulso, sem troca: a linha "Vales emitidos:" aparece.
        var caixa = pdv.Servicos.GetRequiredService<ServicoCaixa>();
        var (fuso, corte, hoje) = caixa.DiaOperacionalAtual();
        var leitura = await caixa.ResumoDiarioAsync(PeriodoResumo.PorDias(hoje, hoje, fuso, corte), imprimir: false, ct: Ct);
        Assert.Equal((0, 25m), (leitura.Resumo.QtdTrocas, leitura.Resumo.TotalValesEmitidos));
        Assert.Contains("Vales emitidos:", leitura.Texto, StringComparison.Ordinal);
        Assert.DoesNotContain("Trocas:", leitura.Texto, StringComparison.Ordinal);

        // Cancelado na mesma sessão, sai da soma (e a linha some).
        await servico.CancelarValeAsync(await servico.ConsultarValeCancelamentoAsync(emitido.Codigo, Ct), "Emitido errado", null, Ct);
        leitura = await caixa.ResumoDiarioAsync(PeriodoResumo.PorDias(hoje, hoje, fuso, corte), imprimir: false, ct: Ct);
        Assert.Equal((0, 0m), (leitura.Resumo.QtdTrocas, leitura.Resumo.TotalValesEmitidos));
        Assert.DoesNotContain("Vales emitidos:", leitura.Texto, StringComparison.Ordinal);
    }

    [AvaloniaFact]
    public async Task Antes_do_anuncio_nada_do_F11_C_existe_e_cada_operacao_abre_pelo_proprio_recurso()
    {
        // Um terminal real (a nuvem das consultas fora do ar) contra uma API anterior à R4, que não anuncia os vale.* (o
        // anúncio é do F3-B53).
        using var pdv = await AmbienteUi.IniciarAsync(ajustar: ClienteSyncVales.Registrar(new ClienteSyncVales { ForaDoAr = true }));
        var venda = await pdv.AtivarDemonstracaoELogarAsync("2", "4321", "100");
        var servico = Servico(pdv);
        const string Base = """{"venda.finalizada":[1,2,3],"venda.cancelada":[1],"caixa.aberto":[1],"caixa.fechado":[1],"troca.registrada":[1]}""";
        await AnunciarAsync(pdv, Base);
        await venda.RecarregarAtalhosAsync();
        Assert.False(venda.OperacoesVale.Alguma);

        pdv.Tecla(Key.F11);
        await pdv.EsperarAsync(() => venda.Dialogo is DialogoFuncoesViewModel, "funções");
        Assert.False(pdv.Controle<Button>("OpcaoFuncaoC").IsVisible);
        pdv.Tecla(Key.C);
        await AmbienteUi.Pausa();
        var funcoes = Assert.IsType<DialogoFuncoesViewModel>(venda.Dialogo);
        Assert.Equal("Opção indisponível nesta versão.", funcoes.Erro);
        pdv.Tecla(Key.Escape);
        await pdv.EsperarAsync(() => venda.Dialogo is null, "funções fechadas");

        Assert.Equal(ServicoVenda.MensagemValesIndisponivel,
            (await Assert.ThrowsAsync<RegraNegocioException>(() => servico.EmitirValeAvulsoAsync(new PedidoValeAvulso(10m, "x", null), null, Ct))).Message);
        Assert.Equal(ServicoVenda.MensagemValesIndisponivel,
            (await Assert.ThrowsAsync<RegraNegocioException>(() => servico.ConsultarValeResgateAsync("VC0101000000771", Ct))).Message);
        Assert.Equal(ServicoVenda.MensagemValesIndisponivel,
            (await Assert.ThrowsAsync<RegraNegocioException>(() => servico.ConsultarValeCancelamentoAsync("VC0101000000771", Ct))).Message);

        // Só o vale.emitido anunciado: só a emissão aparece; o resgate e o cancelamento continuam fora.
        await AnunciarAsync(pdv, Base.Replace("}", ""","vale.emitido":[1]}""", StringComparison.Ordinal));
        await venda.RecarregarAtalhosAsync();
        Assert.Equal(new OperacoesVale(true, false, false), venda.OperacoesVale);
        await venda.AbrirValesAsync();
        var menu = Assert.IsType<DialogoValesViewModel>(venda.Dialogo);
        await AmbienteUi.Pausa();
        Assert.True(pdv.Controle<Button>("OpcaoValeEmitir").IsVisible);
        Assert.False(pdv.Controle<Button>("OpcaoValeResgatar").IsVisible);
        Assert.False(pdv.Controle<Button>("OpcaoValeCancelar").IsVisible);
        pdv.Tecla(Key.D2);
        await AmbienteUi.Pausa();
        Assert.Equal(ServicoVenda.MensagemValesIndisponivel, menu.Erro);
        Assert.Same(menu, venda.Dialogo);

        await using var db = Banco(pdv);
        Assert.False(await db.EventosSaida.AnyAsync(e => e.Tipo.StartsWith("vale."), Ct));
    }
}
