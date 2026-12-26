using System.Text.Json.Nodes;
using Avalonia.Headless.XUnit;
using GenesisPDV.App.Servicos;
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
/// O vale como pagamento no caixa (PDV 16.11; Fase 3, F3-B46), no terminal de demonstração (o recurso da onda sempre
/// disponível e sem nuvem: o caminho do espelho, F3-Q18): o código do vale no campo da venda vai para o pagamento; os 4
/// dígitos errados contam como tentativa; o pagamento parcial sobe no <c>venda.finalizada</c> v3 com o <c>vale_id</c>, o
/// movimento <c>utilizacao</c> sai no mesmo commit ligado ao evento, o saldo estimado já o desconta e o cupom imprime o
/// saldo restante; a venda cancelada devolve o vale uma vez só e o fechamento bate, com o vale preenchido pelo sistema. Sem
/// o <c>venda.finalizada</c> v3 anunciado (um terminal real contra a API anterior), a forma some, o código vai para a
/// pesquisa e a venda sai na v2. O caminho online está em <see cref="ValeOnlineTelasTests"/>. Vale e dígitos inventados.
/// </summary>
public class ValeCaixaTelasTests
{
    internal static readonly Guid FormaVale = Guid.Parse("019a0006-0000-7000-8000-0000000000e1");
    private static readonly Guid VinculoVale = Guid.Parse("019a0006-0000-7000-8000-0000000000e2");
    internal static readonly Guid Vale = Guid.Parse("019a0011-0000-7000-8000-0000000000f1");
    private static readonly Guid Carlos = Guid.Parse("019a0003-0000-7000-8000-000000000002");

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static ServicoVenda Servico(AmbienteUi pdv) => pdv.Servicos.GetRequiredService<ServicoVenda>();

    /// <summary>A forma <c>vale</c> (todas as lojas) e o vale de R$ 50,00 com os 4 dígitos 4821, como o pull.</summary>
    internal static async Task<string> PrepararAsync(AmbienteUi pdv)
    {
        var agora = DateTimeOffset.UtcNow;
        var codigo = CodigoVale.MontarVale(1, 1, 77);
        await pdv.Servicos.GetRequiredService<RepositorioEspelhos>().GravarAsync(
            [
                new FormaPagamentoRegistro
                {
                    Id = FormaVale, Descricao = "Vale-troca", Ordem = 9, TipoForma = "vale", MeioPagamentoFiscal = "99", LancaQuitada = true,
                    CriadoEm = agora, AtualizadoEm = agora, Versao = 1,
                },
                new FormaPagamentoLojaRegistro { Id = VinculoVale, FormaPagamentoId = FormaVale, CriadoEm = agora, AtualizadoEm = agora, Versao = 1 },
            ],
            Ct);
        // O vale não é espelho com autoria: entra direto na tabela, como o aplicador do pull.
        await using var db = pdv.Servicos.GetRequiredService<FabricaPdvDb>().CreateDbContext();
        db.Add(new ValeRegistro
        {
            Id = Vale,
            Codigo = codigo,
            Tipo = "vale_troca",
            LojaEmissaoId = CatalogoDemonstracao.LojaDemonstracao,
            ValorOriginal = 50m,
            Saldo = 50m,
            Validade = DateOnly.FromDateTime(agora.UtcDateTime).AddDays(30),
            Status = "ativo",
            OrigemTipo = "manual",
            ConferenciaHash = ConferenciaVale.Resumir(codigo, "4821"),
            EmitidoEm = agora,
            EmitidoPorId = Guid.CreateVersion7(),
            CriadoEm = agora,
            AtualizadoEm = agora,
            Versao = 1,
        });
        await db.SaveChangesAsync(Ct);
        return codigo;
    }

    [AvaloniaFact]
    public async Task Vale_do_espelho_paga_parte_sobe_na_v3_com_o_movimento_e_o_cupom_mostra_o_saldo()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        await pdv.AtivarDemonstracaoELogarAsync();
        var codigo = await PrepararAsync(pdv);
        var servico = Servico(pdv);

        await pdv.EntrarCodigoAsync("0044");
        Assert.NotNull(servico.Atual);
        var total = servico.Atual!.Total;

        // O código do vale no campo da venda não abre a pesquisa: vai para o pagamento (F10).
        Assert.Equal(ServicoVenda.MensagemValeNoCampo,
            (await Assert.ThrowsAsync<RegraNegocioException>(() => servico.ProcessarEntradaAsync(codigo, null, Ct))).Message);

        await servico.IniciarPagamentoAsync(Ct);
        var forma = Assert.Single(await servico.FormasPagamentoAsync(Ct), f => f.Id == FormaVale);
        Assert.Equal(FluxoPagamento.Vale, forma.Fluxo);

        // Sem os dígitos, recusa; errados, conta a tentativa (faltam 4).
        Assert.Equal(ServicoVenda.MensagemValeSemDigitos,
            (await Assert.ThrowsAsync<RegraNegocioException>(() => servico.PrepararValeAsync(forma, codigo, null, 10m, Ct))).Message);
        await Assert.ThrowsAsync<RegraNegocioException>(() => servico.PrepararValeAsync(forma, codigo, "1111", 10m, Ct));
        var vales = pdv.Servicos.GetRequiredService<RepositorioVales>();
        Assert.Equal(1, (await vales.TentativasAsync(Vale, Ct)).Erros);

        var preparado = await servico.PrepararValeAsync(forma, codigo, "4821", 10m, Ct);
        Assert.True(preparado.Offline);
        Assert.Equal(50m, preparado.Vale.Saldo);
        Assert.Equal(0, (await vales.TentativasAsync(Vale, Ct)).Erros);
        Assert.Null(await servico.LancarPagamentoAsync(forma, 10m, vale: preparado, ct: Ct));
        // A venda aberta já segura os 10,00 no estimado (outro caixa offline ou outra venda deste não usa duas vezes).
        Assert.Equal(40m, await vales.SaldoEstimadoAsync(Vale, Ct));

        var dinheiro = Assert.Single(await servico.FormasPagamentoAsync(Ct), f => f.TipoForma == "dinheiro");
        var resultado = await servico.LancarPagamentoAsync(dinheiro, total - 10m, ct: Ct);
        Assert.NotNull(resultado);

        await using var db = pdv.Servicos.GetRequiredService<FabricaPdvDb>().CreateDbContext();
        var evento = await db.EventosSaida.SingleAsync(e => e.Tipo == "venda.finalizada", Ct);
        Assert.Equal(3, evento.VersaoSchema);
        var pagamentoVale = Assert.Single(JsonNode.Parse(evento.Payload)!["pagamentos_venda"]!.AsArray(), p => p!["tipo_forma"]!.GetValue<string>() == "vale")!;
        Assert.Equal(Vale.ToString(), pagamentoVale["vale_id"]!.GetValue<string>());
        var movimento = await db.MovimentosVale.AsNoTracking().SingleAsync(Ct);
        Assert.Equal((Vale, TipoMovimentoVale.Utilizacao, -10m, (Guid?)evento.Id), (movimento.ValeId, movimento.Tipo, movimento.Valor, movimento.EventoId));
        // Finalizada, sai da venda aberta e fica no movimento: o estimado continua 40,00 (sem contar duas vezes).
        Assert.Equal(40m, await vales.SaldoEstimadoAsync(Vale, Ct));

        var cupom = (resultado!.TextoCupom ?? string.Empty).Replace("\r", string.Empty, StringComparison.Ordinal).Replace("\n", " ", StringComparison.Ordinal);
        Assert.Contains("Saldo restante do vale: R$ 40,00 - válido até", cupom);

        // Cancelada a venda paga (PDV 13.3): o vale só volta pelo saldo (opção única), nada sai da gaveta por ele e o
        // estimado volta aos 50,00 uma vez só.
        var vendaId = resultado.Venda.Id;
        var preparo = await servico.PrepararCancelamentoAsync(vendaId, Ct);
        var opcoesVale = Assert.Single(preparo.Pagamentos, p => p.Pagamento.TipoForma == "vale").Opcoes;
        Assert.Equal([EstornoPagamento.ValeRestituido], opcoesVale.Select(o => o.Estorno));
        var carlos = new LiberacaoConcedida(new Operador(Carlos, 2, "carlos", "CARLOS", 100m, Master: true), "Cliente desistiu", DateTimeOffset.UtcNow);
        await servico.CancelarFinalizadaAsync(vendaId, "Cliente desistiu da compra", liberacao: carlos, ct: Ct);
        await using var depois = pdv.Servicos.GetRequiredService<FabricaPdvDb>().CreateDbContext();
        var estorno = await depois.MovimentosVale.AsNoTracking().SingleAsync(m => m.Tipo == TipoMovimentoVale.EstornoUtilizacao, Ct);
        Assert.Equal((Vale, 10m), (estorno.ValeId, estorno.Valor));
        Assert.Equal(50m, await vales.SaldoEstimadoAsync(Vale, Ct));
        var cancelada = (await depois.EventosSaida.AsNoTracking().SingleAsync(e => e.Tipo == "venda.cancelada", Ct)).Payload;
        Assert.Contains("\"vale_restituido\"", cancelada);
        Assert.False(await depois.MovimentosCaixa.AnyAsync(m => m.Valor == 10m, Ct));

        // Outra venda com 5,00 no vale e o fechamento (PDV 21.2): o vale entra com o calculado (só o da venda que ficou),
        // preenchido pelo sistema e fora do que o operador conta; contada a gaveta certa, tudo bate.
        await pdv.EntrarCodigoAsync("0044");
        await servico.IniciarPagamentoAsync(Ct);
        await servico.LancarPagamentoAsync(forma, 5m, vale: await servico.PrepararValeAsync(forma, codigo, "4821", 5m, Ct), ct: Ct);
        Assert.NotNull(await servico.LancarPagamentoAsync(dinheiro, servico.Atual!.Falta, ct: Ct));
        var caixa = pdv.Servicos.GetRequiredService<ServicoCaixa>();
        var fechamento = await caixa.PrepararFechamentoAsync(ct: Ct);
        Assert.DoesNotContain(fechamento.Fechamento.FormasContadas, f => f.Forma.Id == FormaVale);
        Assert.Equal(5m, Assert.Single(fechamento.Fechamento.Formas, f => f.Forma.Id == FormaVale).Calculado);
        await caixa.ContarFechamentoAsync(fechamento, fechamento.Fechamento.FormasContadas.ToDictionary(f => f.Forma.Id, f => f.Calculado), Ct);
        var conferido = fechamento.Fechamento.Confirmar(zeraCaixa: true, null);
        Assert.All(conferido.Formas, f => Assert.Equal(0m, f.Diferenca));
        await caixa.FecharAsync(fechamento, conferido, null, ct: Ct);
        await using var fechado = pdv.Servicos.GetRequiredService<FabricaPdvDb>().CreateDbContext();
        var linhaVale = await fechado.FechamentosCaixaFormas.AsNoTracking().SingleAsync(f => f.FormaPagamentoId == FormaVale, Ct);
        Assert.Equal((true, 5m, 5m), (linhaVale.PreenchidoAutomatico, linhaVale.ValorCalculado, linhaVale.ValorDigitado));
        Assert.Equal(0m, (await fechado.FechamentosCaixa.AsNoTracking().SingleAsync(Ct)).Diferenca);
    }

    [AvaloniaFact]
    public async Task Pagamento_em_vale_removido_libera_o_saldo_estimado()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        await pdv.AtivarDemonstracaoELogarAsync();
        var codigo = await PrepararAsync(pdv);
        var servico = Servico(pdv);
        await pdv.EntrarCodigoAsync("0044");
        await servico.IniciarPagamentoAsync(Ct);
        var forma = Assert.Single(await servico.FormasPagamentoAsync(Ct), f => f.Id == FormaVale);
        var preparado = await servico.PrepararValeAsync(forma, codigo, "4821", 5m, Ct);
        await servico.LancarPagamentoAsync(forma, 5m, vale: preparado, ct: Ct);
        var vales = pdv.Servicos.GetRequiredService<RepositorioVales>();
        Assert.Equal(45m, await vales.SaldoEstimadoAsync(Vale, Ct));

        // A venda aberta com vale não se cancela inteira (Shift+F4): o pagamento em vale sai antes, pelo Del.
        var carlos = new Operador(Guid.Parse("019a0003-0000-7000-8000-000000000002"), 2, "carlos", "CARLOS", 100m, Master: true);
        var recusa = await Assert.ThrowsAsync<RegraNegocioException>(() =>
            servico.CancelarVendaAsync("Cliente desistiu", new LiberacaoConcedida(carlos, "Cliente desistiu", DateTimeOffset.UtcNow), Ct));
        Assert.Contains("Remova antes o pagamento em vale", recusa.Message, StringComparison.Ordinal);

        // Removido o pagamento em vale (Del), o saldo volta.
        await servico.RemoverPagamentoAsync(servico.Atual!.PagamentosEmVale.Single().Sequencia, Ct);
        Assert.Equal(50m, await vales.SaldoEstimadoAsync(Vale, Ct));
        Assert.Empty(servico.Atual!.PagamentosEmVale);
    }

    /// <summary>O terminal deixa de ser o de demonstração e passa a ler o recurso da nuvem pelo <c>estado_conexao</c>.</summary>
    private static async Task AnunciarAsync(AmbienteUi pdv, string versoes)
    {
        await using var db = pdv.Servicos.GetRequiredService<FabricaPdvDb>().CreateDbContext();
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
    public async Task Sem_a_v3_anunciada_a_forma_some_o_codigo_vai_para_a_pesquisa_e_a_venda_sai_na_v2()
    {
        // A nuvem das consultas fora do ar: o terminal "real" daqui não tem API para responder a consulta do vale.
        using var pdv = await AmbienteUi.IniciarAsync(ajustar: ClienteSyncVales.Registrar(new ClienteSyncVales { ForaDoAr = true }));
        await pdv.AtivarDemonstracaoELogarAsync();
        var codigo = await PrepararAsync(pdv);
        var servico = Servico(pdv);
        const string SemV3 = """{"venda.finalizada":[1,2],"venda.cancelada":[1],"caixa.aberto":[1],"caixa.fechado":[1]}""";
        const string ComV3 = """{"venda.finalizada":[1,2,3],"venda.cancelada":[1],"caixa.aberto":[1],"caixa.fechado":[1]}""";

        // Um terminal real contra a API que anuncia só a v2 (o caixa das lojas hoje): sem a forma e sem o atalho do código.
        await AnunciarAsync(pdv, SemV3);
        Assert.False(await servico.ValeDisponivelAsync(Ct));
        await pdv.EntrarCodigoAsync("0044");
        Assert.Equal(TipoResultadoEntrada.AbrirPesquisa, (await servico.ProcessarEntradaAsync(codigo, null, Ct)).Tipo);
        await servico.IniciarPagamentoAsync(Ct);
        Assert.DoesNotContain(await servico.FormasPagamentoAsync(Ct), f => f.Id == FormaVale);

        // Com a v3, o vale entra; a nuvem deixa de anunciá-la antes da finalização: a venda não sai com o vale.
        await AnunciarAsync(pdv, ComV3);
        var forma = Assert.Single(await servico.FormasPagamentoAsync(Ct), f => f.Id == FormaVale);
        await servico.LancarPagamentoAsync(forma, 5m, vale: await servico.PrepararValeAsync(forma, codigo, "4821", 5m, Ct), ct: Ct);
        await AnunciarAsync(pdv, SemV3);
        var dinheiro = Assert.Single(await servico.FormasPagamentoAsync(Ct), f => f.TipoForma == "dinheiro");
        var recusa = await Assert.ThrowsAsync<RegraNegocioException>(() => servico.LancarPagamentoAsync(dinheiro, servico.Atual!.Falta, ct: Ct));
        Assert.Equal(ServicoVenda.MensagemValeSemV3, recusa.Message);

        // Tirado o vale (Del), a mesma venda sai na v2, sem vale.
        var emVale = servico.Atual!.PagamentosEmVale.Single().Sequencia;
        await servico.RemoverPagamentoAsync(emVale, Ct);
        Assert.NotNull(await servico.LancarPagamentoAsync(dinheiro, servico.Atual!.Falta, ct: Ct));
        await using var db = pdv.Servicos.GetRequiredService<FabricaPdvDb>().CreateDbContext();
        var evento = await db.EventosSaida.AsNoTracking().SingleAsync(e => e.Tipo == "venda.finalizada", Ct);
        Assert.Equal(2, evento.VersaoSchema);
        Assert.All(JsonNode.Parse(evento.Payload)!["pagamentos_venda"]!.AsArray(), p => Assert.Null(p!["vale_id"]));
        Assert.Empty(await db.MovimentosVale.AsNoTracking().ToListAsync(Ct));
    }
}
