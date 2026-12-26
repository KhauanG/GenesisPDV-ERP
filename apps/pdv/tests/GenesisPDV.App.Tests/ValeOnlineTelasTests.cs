using System.Globalization;
using System.Net;
using System.Text.Json;
using System.Text.Json.Nodes;
using Avalonia.Headless.XUnit;
using GenesisPDV.App.Servicos;
using GenesisPDV.Core.Caixa;
using GenesisPDV.Core.Comum;
using GenesisPDV.Core.Vales;
using GenesisPDV.Core.Vendas;
using GenesisPDV.Data;
using GenesisPDV.Data.Entidades;
using GenesisPDV.Data.Repositorios;
using GenesisPDV.Sync.Cliente;
using GenesisPDV.Sync.Protocolo;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace GenesisPDV.App.Tests;

/// <summary>
/// A nuvem dublê das consultas e reservas de vale (F3-B45) para os testes do serviço (F3-B46): responde a consulta e as três
/// rotas que gravam a reserva pelo que o teste programa, grava cada chamada que grava (o método, a rota, o corpo e o
/// <c>X-Requisicao-Id</c>) e, fora do ar, falha como a rede (a <see cref="ConsultasOnline"/> devolve "sem resposta"). As
/// recusas saem como a <see cref="ErroSyncException"/> do cliente HTTP (o envelope com <c>detalhes</c>).
/// </summary>
internal sealed class ClienteSyncVales : IClienteSync
{
    public bool ForaDoAr { get; set; }

    /// <summary>
    /// A resposta da consulta pela rota (a do vale; no F3-B47, também o estado da venda); nula = fora do ar. A função pode
    /// lançar a recusa da nuvem (<see cref="ErroSyncException"/>), como o 404 da API antiga.
    /// </summary>
    public Func<string, object>? Consulta { get; set; }

    /// <summary>A resposta das rotas que gravam (método, rota, corpo); nula = fora do ar.</summary>
    public Func<HttpMethod, string, object?, RespostaReservaVale>? Alterar { get; set; }

    public List<(HttpMethod Metodo, string Rota, object? Corpo, Guid RequisicaoId)> Alteracoes { get; } = [];

    /// <summary>A <see cref="ConsultasOnline"/> do caixa sobre este dublê, sem a situação do ciclo e sem espera entre as tentativas.</summary>
    public static Action<IServiceCollection> Registrar(ClienteSyncVales cliente) => servicos =>
        servicos.AddSingleton(_ => new ConsultasOnline(cliente, null, RepeticaoOnline.Balcao with { Espera = TimeSpan.Zero }));

    public static ErroSyncException Recusa(HttpStatusCode status, string codigo, string mensagem) =>
        new(status, new ErroApi(codigo, mensagem, JsonSerializer.SerializeToElement(new { vale_id = ValeCaixaTelasTests.Vale }), null), mensagem);

    public Task<T> ConsultarAsync<T>(string rota, CancellationToken ct = default) =>
        ForaDoAr || Consulta is null ? throw new HttpRequestException("Nuvem dublê fora do ar.") : Task.FromResult((T)(object)Consulta(rota));

    public Task<T> AlterarAsync<T>(HttpMethod metodo, string rota, object? corpo, Guid requisicaoId, CancellationToken ct = default, bool noBalcao = false)
    {
        lock (Alteracoes)
        {
            Alteracoes.Add((metodo, rota, corpo, requisicaoId));
        }

        return ForaDoAr || Alterar is null
            ? throw new HttpRequestException("Nuvem dublê fora do ar.")
            : Task.FromResult((T)(object)Alterar(metodo, rota, corpo));
    }

    public Task<RespostaAtivacao> AtivarAsync(Uri urlApi, RequisicaoAtivacao requisicao, CancellationToken ct = default) => throw new NotSupportedException();

    public Task<RespostaEstado> EstadoAsync(CancellationToken ct = default) => throw new NotSupportedException();

    public Task<RespostaPull> PullAsync(string fluxo, long desde, int limite, long? teto = null, CancellationToken ct = default) => throw new NotSupportedException();

    public Task<RespostaPush> PushAsync(RequisicaoPush lote, CancellationToken ct = default) => throw new NotSupportedException();

    public Task<RespostaHeartbeat> HeartbeatAsync(RequisicaoHeartbeat heartbeat, CancellationToken ct = default) => throw new NotSupportedException();

    public Task<RespostaEventosStatus> EventosStatusAsync(IReadOnlyCollection<Guid> ids, CancellationToken ct = default) => throw new NotSupportedException();

    public Task<RespostaRecuperar> RecuperarAsync(long desdeSequencia, int limite, CancellationToken ct = default) => throw new NotSupportedException();

    public Task<RespostaSaldosOutrasLojas> SaldosOutrasLojasAsync(Guid produtoId, CancellationToken ct = default) => throw new NotSupportedException();

    public Task<ArquivoBaixado> BaixarArquivoAsync(Guid arquivoId, VarianteImagem variante, string? etag, int limiteBytes, CancellationToken ct = default) =>
        throw new NotSupportedException();

    public Task<bool> SaudeAsync(Uri urlApi, CancellationToken ct = default) => throw new NotSupportedException();
}

/// <summary>
/// O vale como pagamento com a nuvem respondendo (PDV 16.11; Fase 3, F3-B46; README do PDV › decisão 132), no terminal de
/// demonstração com a <see cref="ConsultasOnline"/> sobre a nuvem dublê: a reserva leva os 4 dígitos e o id do pagamento
/// (o Esc, o Del e a gravação seguem a reserva), o vale paga parte de uma venda online; o <c>CONFERENCIA_INVALIDA</c> da
/// nuvem conta na <c>vales_tentativas</c> e o 5º bloqueia com a auditoria, que só a permissão de troca libera; o 409 e o 429
/// mostram a mensagem da nuvem; a reserva sem resposta segue pelo espelho com o id dela (ou recusa, na loja que exige
/// internet); o vale fora do espelho sem internet é recusado; online vale o menor entre a nuvem e o estimado do espelho, e o
/// pedido acima do saldo paga o saldo; o vencido pede a troca fora do prazo. Vale e dígitos inventados.
/// </summary>
public class ValeOnlineTelasTests
{
    private static readonly Guid Vale = ValeCaixaTelasTests.Vale;
    private static readonly Guid FormaVale = ValeCaixaTelasTests.FormaVale;
    private static readonly Guid Carlos = Guid.Parse("019a0003-0000-7000-8000-000000000002");
    private static readonly Guid ChaveExigeOnline = Guid.Parse("019a0011-0000-7000-8000-0000000000f9");

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static ServicoVenda Servico(AmbienteUi pdv) => pdv.Servicos.GetRequiredService<ServicoVenda>();

    private static string Rota(string resto = "") => $"sync/consultas/vales/{Vale:D}{resto}";

    private static RespostaConsultaVale Consulta(string codigo, decimal disponivel, DateOnly? validade = null) => new(
        "2026-12-26T12:00:00.000Z", Vale, codigo, "vale_troca", "ativo", Dinheiro(disponivel), "0.00", Dinheiro(disponivel),
        (validade ?? DateOnly.FromDateTime(DateTime.UtcNow).AddDays(30)).ToString("yyyy-MM-dd", CultureInfo.InvariantCulture), 2, ExigeConferencia: true);

    /// <summary>A reserva como a nuvem a devolve (o pedido do reservar; nas outras rotas, um pagamento qualquer).</summary>
    private static RespostaReservaVale Reserva(object? corpo)
    {
        var pedido = corpo as RequisicaoReservaVale;
        return new RespostaReservaVale(Guid.CreateVersion7(), Vale, pedido?.VendaId ?? Guid.Empty, pedido?.PagamentoVendaId ?? Guid.Empty,
            pedido?.Valor ?? "0.00", "ativa", "2026-12-26T12:10:00.000Z", null, "50.00", "40.00");
    }

    private static string Dinheiro(decimal valor) => valor.ToString("0.00", CultureInfo.InvariantCulture);

    private static async Task<(AmbienteUi Pdv, ClienteSyncVales Nuvem, string Codigo)> IniciarAsync()
    {
        var nuvem = new ClienteSyncVales();
        var pdv = await AmbienteUi.IniciarAsync(ajustar: ClienteSyncVales.Registrar(nuvem));
        await pdv.AtivarDemonstracaoELogarAsync();
        var codigo = await ValeCaixaTelasTests.PrepararAsync(pdv);
        nuvem.Consulta = _ => Consulta(codigo, 50m);
        nuvem.Alterar = (_, _, corpo) => Reserva(corpo);
        return (pdv, nuvem, codigo);
    }

    private static async Task<FormaPagamentoInfo> PagamentoAsync(AmbienteUi pdv, string entrada = "0044")
    {
        await pdv.EntrarCodigoAsync(entrada);
        await Servico(pdv).IniciarPagamentoAsync(Ct);
        return Assert.Single(await Servico(pdv).FormasPagamentoAsync(Ct), f => f.Id == FormaVale);
    }

    private static async Task<List<LogAuditoriaLocal>> AuditoriaAsync(AmbienteUi pdv, string acao)
    {
        await using var db = pdv.Servicos.GetRequiredService<FabricaPdvDb>().CreateDbContext();
        return await db.LogAuditoriaLocal.AsNoTracking().Where(l => l.Acao == acao).ToListAsync(Ct);
    }

    [AvaloniaFact]
    public async Task Reserva_com_os_digitos_paga_parte_da_venda_online_e_o_esc_o_del_e_a_gravacao_seguem_a_reserva()
    {
        var (pdv, nuvem, codigo) = await IniciarAsync();
        using var ambiente = pdv;
        var servico = Servico(pdv);
        var forma = await PagamentoAsync(pdv);

        // Sem os dígitos, a recusa vem antes da reserva.
        Assert.Equal(ServicoVenda.MensagemValeSemDigitos,
            (await Assert.ThrowsAsync<RegraNegocioException>(() => servico.PrepararValeAsync(forma, codigo, null, 10m, Ct))).Message);
        Assert.Empty(nuvem.Alteracoes);

        var preparado = await servico.PrepararValeAsync(forma, codigo, "4821", 10m, Ct);
        Assert.Equal((false, true, 10m), (preparado.Offline, preparado.Vale.Online, preparado.Valor));
        var reservar = Assert.Single(nuvem.Alteracoes);
        Assert.Equal((HttpMethod.Post, Rota("/reservar")), (reservar.Metodo, reservar.Rota));
        var pedido = Assert.IsType<RequisicaoReservaVale>(reservar.Corpo);
        Assert.Equal((servico.Atual!.Id, preparado.Vale.PagamentoVendaId!.Value, "10.00", "4821"),
            (pedido.VendaId, pedido.PagamentoVendaId, pedido.Valor, pedido.Conferencia));

        // Esc no diálogo: a reserva sai.
        await servico.DesistirDoValeAsync(preparado, Ct);
        Assert.Equal((HttpMethod.Delete, Rota($"/reservas/{pedido.PagamentoVendaId:D}")), (nuvem.Alteracoes[^1].Metodo, nuvem.Alteracoes[^1].Rota));

        // Lançado: o pagamento tem o id da reserva, que passa a "em uso"; o Del a libera.
        preparado = await servico.PrepararValeAsync(forma, codigo, "4821", 10m, Ct);
        await servico.LancarPagamentoAsync(forma, preparado.Valor, vale: preparado, ct: Ct);
        var pagamento = servico.Atual!.PagamentosEmVale.Single();
        Assert.Equal(preparado.Vale.PagamentoVendaId, pagamento.Id);
        Assert.Equal((HttpMethod.Put, Rota($"/reservas/{pagamento.Id:D}/em-uso")), (nuvem.Alteracoes[^1].Metodo, nuvem.Alteracoes[^1].Rota));
        await servico.RemoverPagamentoAsync(pagamento.Sequencia, Ct);
        Assert.Equal((HttpMethod.Delete, Rota($"/reservas/{pagamento.Id:D}")), (nuvem.Alteracoes[^1].Metodo, nuvem.Alteracoes[^1].Rota));

        // O vale paga parte da venda online e o resto vai no dinheiro: a v3 leva o vale no pagamento da reserva.
        preparado = await servico.PrepararValeAsync(forma, codigo, "4821", 10m, Ct);
        await servico.LancarPagamentoAsync(forma, preparado.Valor, vale: preparado, ct: Ct);
        var dinheiro = Assert.Single(await servico.FormasPagamentoAsync(Ct), f => f.TipoForma == "dinheiro");
        var resultado = await servico.LancarPagamentoAsync(dinheiro, servico.Atual!.Falta, ct: Ct);
        Assert.NotNull(resultado);
        await using var db = pdv.Servicos.GetRequiredService<FabricaPdvDb>().CreateDbContext();
        var evento = await db.EventosSaida.AsNoTracking().SingleAsync(e => e.Tipo == "venda.finalizada", Ct);
        Assert.Equal(3, evento.VersaoSchema);
        var noEvento = Assert.Single(JsonNode.Parse(evento.Payload)!["pagamentos_venda"]!.AsArray(), p => p!["tipo_forma"]!.GetValue<string>() == "vale" && p["status"]!.GetValue<string>() == "aprovado")!;
        Assert.Equal((Vale.ToString(), preparado.Vale.PagamentoVendaId!.Value.ToString()), (noEvento["vale_id"]!.GetValue<string>(), noEvento["id"]!.GetValue<string>()));
        var cupom = (resultado!.TextoCupom ?? string.Empty).Replace("\r", string.Empty, StringComparison.Ordinal).Replace("\n", " ", StringComparison.Ordinal);
        Assert.Contains("Saldo restante do vale: R$ 40,00", cupom, StringComparison.Ordinal);
    }

    [AvaloniaFact]
    public async Task Conferencia_recusada_pela_nuvem_conta_e_o_quinto_erro_bloqueia_com_a_auditoria_ate_a_liberacao_de_troca()
    {
        var (pdv, nuvem, codigo) = await IniciarAsync();
        using var ambiente = pdv;
        var servico = Servico(pdv);
        var forma = await PagamentoAsync(pdv);
        var vales = pdv.Servicos.GetRequiredService<RepositorioVales>();
        nuvem.Alterar = (_, _, _) => throw ClienteSyncVales.Recusa(HttpStatusCode.UnprocessableEntity, "CONFERENCIA_INVALIDA", "Código de conferência do vale não confere.");

        // D227: o erro dos dígitos na reserva conta como o do caixa offline.
        for (var i = 1; i < RegrasVale.ErrosParaBloquear; i++)
        {
            var erro = await Assert.ThrowsAsync<RegraNegocioException>(() => servico.PrepararValeAsync(forma, codigo, "1111", 10m, Ct));
            Assert.Contains($"restam {RegrasVale.ErrosParaBloquear - i} tentativas", erro.Message, StringComparison.Ordinal);
            Assert.Equal(i, (await vales.TentativasAsync(Vale, Ct)).Erros);
        }

        var bloqueio = await Assert.ThrowsAsync<RegraNegocioException>(() => servico.PrepararValeAsync(forma, codigo, "1111", 10m, Ct));
        Assert.Contains("bloqueado neste caixa", bloqueio.Message, StringComparison.Ordinal);
        var auditoria = Assert.Single(await AuditoriaAsync(pdv, "vale_conferencia_bloqueada"));
        Assert.Equal(("vales", (Guid?)Vale), (auditoria.Entidade, auditoria.RegistroId));
        Assert.DoesNotContain("1111", auditoria.Descricao ?? string.Empty, StringComparison.Ordinal);

        // Bloqueado, nem os dígitos certos chegam à nuvem.
        var reservas = nuvem.Alteracoes.Count;
        await Assert.ThrowsAsync<RegraNegocioException>(() => servico.PrepararValeAsync(forma, codigo, "4821", 10m, Ct));
        Assert.Equal(reservas, nuvem.Alteracoes.Count);

        // A liberação (F6) só com a permissão de troca: a MARIA não tem; o CARLOS libera, com a auditoria.
        Assert.Contains("não tem a permissão de troca",
            (await Assert.ThrowsAsync<RegraNegocioException>(() => servico.LiberarValeBloqueadoAsync(codigo, null, Ct))).Message, StringComparison.Ordinal);
        var carlos = new LiberacaoConcedida(new Operador(Carlos, 2, "carlos", "CARLOS", 100m, Master: true), "Cliente com o vale em mãos", DateTimeOffset.UtcNow);
        await servico.LiberarValeBloqueadoAsync(codigo, carlos, Ct);
        Assert.Equal(TentativasVale.Nenhuma, await vales.TentativasAsync(Vale, Ct));
        var liberacao = Assert.Single(await AuditoriaAsync(pdv, "liberacao"), l => l.Entidade == "vales");
        Assert.Equal(((Guid?)Vale, (Guid?)Carlos, "Cliente com o vale em mãos"), (liberacao.RegistroId, liberacao.AutorizadoPorId, liberacao.Motivo));

        // O 409 do saldo e o 429 do limite: a mensagem da nuvem, sem contar tentativa.
        foreach (var (status, codigoErro, mensagem) in new[]
                 {
                     (HttpStatusCode.Conflict, "SALDO_INSUFICIENTE", "Saldo insuficiente no vale: disponível R$ 3,00."),
                     (HttpStatusCode.TooManyRequests, "LIMITE_TAXA", "Muitas consultas de vale: aguarde um minuto."),
                 })
        {
            nuvem.Alterar = (_, _, _) => throw ClienteSyncVales.Recusa(status, codigoErro, mensagem);
            Assert.Equal(mensagem, (await Assert.ThrowsAsync<RegraNegocioException>(() => servico.PrepararValeAsync(forma, codigo, "4821", 10m, Ct))).Message);
            Assert.Equal(TentativasVale.Nenhuma, await vales.TentativasAsync(Vale, Ct));
        }
    }

    [AvaloniaFact]
    public async Task Reserva_sem_resposta_segue_pelo_espelho_com_o_id_dela_e_a_loja_que_exige_internet_recusa()
    {
        var (pdv, nuvem, codigo) = await IniciarAsync();
        using var ambiente = pdv;
        var servico = Servico(pdv);
        var forma = await PagamentoAsync(pdv);
        // A rede cai entre a consulta e a reserva: as 3 tentativas com o mesmo X-Requisicao-Id, sem resposta.
        nuvem.Alterar = (metodo, _, corpo) => metodo == HttpMethod.Post ? throw new HttpRequestException("Caiu a rede.") : Reserva(corpo);

        var preparado = await servico.PrepararValeAsync(forma, codigo, "4821", 10m, Ct);
        Assert.Equal((true, false), (preparado.Offline, preparado.Vale.Online));
        var tentativas = nuvem.Alteracoes.Where(a => a.Metodo == HttpMethod.Post).ToList();
        Assert.Equal(3, tentativas.Count);
        Assert.Single(tentativas.Select(t => t.RequisicaoId).Distinct());
        var tentada = Assert.IsType<RequisicaoReservaVale>(tentativas[0].Corpo).PagamentoVendaId;
        // O vale do espelho leva o id da reserva tentada: se a nuvem a gravou, a venda a consome e o Esc a libera.
        Assert.Equal(tentada, preparado.Vale.PagamentoVendaId);
        await servico.DesistirDoValeAsync(preparado, Ct);
        Assert.Equal((HttpMethod.Delete, Rota($"/reservas/{tentada:D}")), (nuvem.Alteracoes[^1].Metodo, nuvem.Alteracoes[^1].Rota));

        // Lançado, o pagamento tem o id da reserva tentada e vai no reservas_vale_em_uso do heartbeat.
        preparado = await servico.PrepararValeAsync(forma, codigo, "4821", 10m, Ct);
        await servico.LancarPagamentoAsync(forma, preparado.Valor, vale: preparado, ct: Ct);
        var pagamento = servico.Atual!.PagamentosEmVale.Single();
        Assert.Equal(preparado.Vale.PagamentoVendaId, pagamento.Id);
        await using (var db = pdv.Servicos.GetRequiredService<FabricaPdvDb>().CreateDbContext())
        {
            Assert.Contains(pagamento.Id, await RepositorioVales.ReservasEmUsoAsync(db, 50, Ct));
        }

        await servico.RemoverPagamentoAsync(pagamento.Sequencia, Ct);

        // Sem internet, o vale que o caixa não conhece: recusado (o espelho não tem como conferir).
        nuvem.ForaDoAr = true;
        var desconhecido = CodigoVale.MontarVale(1, 1, 78);
        Assert.Equal($"Vale {desconhecido} não encontrado neste caixa, e sem conexão com a nuvem para consultá-lo.",
            (await Assert.ThrowsAsync<RegraNegocioException>(() => servico.PrepararValeAsync(forma, desconhecido, "4821", 10m, Ct))).Message);

        // A loja que exige internet (pdv.vale_exige_online): a reserva sem resposta recusa, e a tentada sai por garantia.
        nuvem.ForaDoAr = false;
        var agora = DateTimeOffset.UtcNow;
        await pdv.Servicos.GetRequiredService<RepositorioEspelhos>().GravarAsync(
            [
                new ConfiguracaoRegistro
                {
                    Id = ChaveExigeOnline, Escopo = "loja", LojaId = CatalogoDemonstracao.LojaDemonstracao, Chave = ChavesConfiguracao.ValeExigeOnline,
                    Valor = "true", CriadoEm = agora, AtualizadoEm = agora, Versao = 1,
                },
            ],
            Ct);
        var recusa = await Assert.ThrowsAsync<RegraNegocioException>(() => servico.PrepararValeAsync(forma, codigo, "4821", 10m, Ct));
        Assert.Equal("Sem conexão com a nuvem: nesta loja o vale só é aceito com o caixa online.", recusa.Message);
        var ultimaTentada = Assert.IsType<RequisicaoReservaVale>(nuvem.Alteracoes.Last(a => a.Metodo == HttpMethod.Post).Corpo).PagamentoVendaId;
        Assert.Equal((HttpMethod.Delete, Rota($"/reservas/{ultimaTentada:D}")), (nuvem.Alteracoes[^1].Metodo, nuvem.Alteracoes[^1].Rota));
    }

    [AvaloniaFact]
    public async Task Online_vale_o_menor_entre_a_nuvem_e_o_estimado_e_o_pedido_acima_do_saldo_paga_o_saldo()
    {
        var (pdv, nuvem, codigo) = await IniciarAsync();
        using var ambiente = pdv;
        var servico = Servico(pdv);

        // Sem internet, a venda A paga 40,00 com o vale; o venda.finalizada fica na fila (a nuvem não sabe dele).
        nuvem.ForaDoAr = true;
        var forma = await PagamentoAsync(pdv, "4*0044");
        await servico.LancarPagamentoAsync(forma, 40m, vale: await servico.PrepararValeAsync(forma, codigo, "4821", 40m, Ct), ct: Ct);
        var dinheiro = Assert.Single(await servico.FormasPagamentoAsync(Ct), f => f.TipoForma == "dinheiro");
        Assert.NotNull(await servico.LancarPagamentoAsync(dinheiro, servico.Atual!.Falta, ct: Ct));
        Assert.Equal(10m, await pdv.Servicos.GetRequiredService<RepositorioVales>().SaldoEstimadoAsync(Vale, Ct));

        // A internet volta e o mesmo papel paga a venda B: a nuvem ainda diz 50,00, o caixa sabe que sobram 10,00. O pedido
        // com o padrão da tela (o que falta, 12,90) paga o saldo, já reservado com o valor certo.
        nuvem.ForaDoAr = false;
        forma = await PagamentoAsync(pdv);
        var falta = servico.Atual!.Falta;
        Assert.True(falta > 10m);
        var preparado = await servico.PrepararValeAsync(forma, codigo, "4821", falta, Ct);
        Assert.Equal((10m, 10m), (preparado.Vale.Saldo, preparado.Valor));
        Assert.Contains("ficou em R$ 10,00", preparado.Aviso, StringComparison.Ordinal);
        Assert.Equal("10.00", Assert.IsType<RequisicaoReservaVale>(nuvem.Alteracoes.Last(a => a.Metodo == HttpMethod.Post).Corpo).Valor);
        await servico.LancarPagamentoAsync(forma, preparado.Valor, vale: preparado, ct: Ct);
        Assert.Equal(falta - 10m, servico.Atual!.Falta);
    }

    [AvaloniaFact]
    public async Task Vale_vencido_pede_a_troca_fora_do_prazo_ou_a_liberacao()
    {
        var (pdv, nuvem, codigo) = await IniciarAsync();
        using var ambiente = pdv;
        var servico = Servico(pdv);
        nuvem.Consulta = _ => Consulta(codigo, 50m, DateOnly.FromDateTime(DateTime.UtcNow).AddDays(-3));
        var forma = await PagamentoAsync(pdv);

        // F3-Q17: o vencido com saldo passa, mas a MARIA não tem pdv.troca.fora_prazo.
        var preparado = await servico.PrepararValeAsync(forma, codigo, "4821", 10m, Ct);
        Assert.True(preparado.Vencido);
        Assert.Equal(PermissoesPdv.TrocaForaPrazo, servico.PermissaoDoVale(preparado));
        Assert.Contains("exige a liberação",
            (await Assert.ThrowsAsync<RegraNegocioException>(() => servico.LancarPagamentoAsync(forma, preparado.Valor, vale: preparado, ct: Ct))).Message,
            StringComparison.Ordinal);
        Assert.Empty(servico.Atual!.PagamentosEmVale);

        var carlos = new LiberacaoConcedida(new Operador(Carlos, 2, "carlos", "CARLOS", 100m, Master: true), "Cliente viajou, vale venceu", DateTimeOffset.UtcNow);
        await servico.LancarPagamentoAsync(forma, preparado.Valor, liberacao: carlos, vale: preparado, ct: Ct);
        Assert.Single(servico.Atual!.PagamentosEmVale);
        Assert.Single(await AuditoriaAsync(pdv, "liberacao"), l => l.Entidade == "pagamentos_venda" && l.AutorizadoPorId == Carlos);
    }
}
