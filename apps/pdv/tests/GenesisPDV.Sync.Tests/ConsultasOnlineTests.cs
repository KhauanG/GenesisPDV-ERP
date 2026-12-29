using System.Diagnostics;
using System.Net;
using System.Text;
using GenesisPDV.Core.Comum;
using GenesisPDV.Sync.Cliente;
using GenesisPDV.Sync.Protocolo;
using GenesisPDV.Sync.Token;

namespace GenesisPDV.Sync.Tests;

/// <summary>
/// Consultas e reservas online de vale e de venda (Fase 3, F3-B45; SYNC 14.4, 20.4; README › decisão 131), do cliente até
/// o desfecho: as rotas, o token e as fixtures (as mesmas do zod e da integração da API); a API anterior ao F3-B45 (404
/// sem <c>detalhes</c>), a rede fora, o 5xx e o caixa já offline viram "indisponível" (o caixa segue pelo espelho); o
/// 404 com <c>detalhes</c>, o 409 do saldo, o 422 da conferência e o 429 do limite são recusa e não se repetem; a reserva
/// repete com o mesmo <c>X-Requisicao-Id</c> e cada tentativa tem o prazo do balcão (5 s), não os 30 s das outras
/// chamadas (o pior caso fica em 16 s).
/// </summary>
public class ConsultasOnlineTests
{
    private static readonly Guid Vale = Guid.Parse("01a18760-5a6b-7c8d-9e0f-1a2b3c4d5e01");
    private static readonly Guid Venda = Guid.Parse("01a18762-3d4e-7f5a-8b6c-7d8e9f0a1b01");
    private static readonly Guid Pagamento = Guid.Parse("01a18761-0b1c-7d2e-8f3a-4b5c6d7e8f02");

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private sealed class Handler(Func<HttpRequestMessage, CancellationToken, Task<HttpResponseMessage>> responder) : HttpMessageHandler
    {
        public List<(HttpRequestMessage Pedido, string Corpo)> Envios { get; } = [];

        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            Envios.Add((request, request.Content is null ? "" : await request.Content.ReadAsStringAsync(cancellationToken)));
            return await responder(request, cancellationToken);
        }
    }

    private sealed class SincronizacaoFixa(SituacaoSincronizacao situacao) : IServicoSincronizacao
    {
        public SituacaoSincronizacao Situacao => situacao;

        public event EventHandler<SituacaoSincronizacao>? SituacaoAlterada { add { } remove { } }

        public event EventHandler<string>? MensagemRecebida { add { } remove { } }

        public Task<ResultadoHandshake> HandshakeAsync(CancellationToken ct = default) => throw new NotSupportedException();

        public void Iniciar()
        {
        }

        public Task AcordarAsync(CancellationToken ct = default) => Task.CompletedTask;

        public void SincronizarAgora()
        {
        }

        public Task DeclararLacunaAsync(Guid autorizadoPorId, string? observacao, CancellationToken ct = default, OrigemLiberacaoLacuna? origem = null) =>
            throw new NotSupportedException();

        public Task AutorizarRecuperacaoLacunaAsync(Guid autorizadoPorId, CancellationToken ct = default, OrigemLiberacaoLacuna? origem = null) =>
            throw new NotSupportedException();
    }

    private static HttpResponseMessage Json(HttpStatusCode status, string corpo) =>
        new(status) { Content = new StringContent(corpo, Encoding.UTF8, "application/json") };

    private static HttpResponseMessage Erro(HttpStatusCode status, string codigo, string detalhes = "{}") =>
        Json(status, $$$"""{"erro":{"codigo":"{{{codigo}}}","mensagem":"recusado","detalhes":{{{detalhes}}},"requisicao_id":null}}""");

    private static Func<HttpRequestMessage, CancellationToken, Task<HttpResponseMessage>> Responde(Func<HttpResponseMessage> r) =>
        (_, _) => Task.FromResult(r());

    private static (ConsultasOnline Consultas, Handler Api) Montar(
        Func<HttpRequestMessage, CancellationToken, Task<HttpResponseMessage>> responder,
        SituacaoSincronizacao? situacao = null,
        TemposLimiteSync? tempos = null)
    {
        var api = new Handler(responder);
        var cliente = new ClienteSyncHttp(
            new HttpClient(api) { BaseAddress = new Uri("https://api.exemplo/") },
            new ConfiguracaoClienteSync("0.15.0", "windows_x64", "3f1c9a2e8b7d4c6f"),
            new RelogioSistema(),
            new FonteTokenFixa(() => "token-de-teste"),
            tempos: tempos);
        var repeticao = RepeticaoOnline.Balcao with { Espera = TimeSpan.Zero };
        return (new ConsultasOnline(cliente, new SincronizacaoFixa(situacao ?? new SituacaoSincronizacao(true, 0, null)), repeticao), api);
    }

    private static RequisicaoReservaVale Pedido(string? conferencia = "0427") => new(Venda, Pagamento, "3.00", conferencia);

    [Fact]
    public async Task Orcamento_consulta_reserva_e_liberacao_pelas_rotas_com_a_fixture()
    {
        // F3-B63: as três rotas do F3-B60 respondem o orçamento como a nuvem o tem; o 409 ORCAMENTO_INDISPONIVEL é recusa
        // (com o motivo), não indisponível.
        var orcamento = Guid.Parse("01a18760-5a6b-7c8d-9e0f-1a2b3c4d5f21");
        var conflito = false;
        var (consultas, api) = Montar((m, _) => Task.FromResult(m.Method == HttpMethod.Post && conflito
            ? Erro(HttpStatusCode.Conflict, "ORCAMENTO_INDISPONIVEL", """{"motivo":"reservado","numero_caixa":3}""")
            : Json(m.Method == HttpMethod.Post ? HttpStatusCode.Created : HttpStatusCode.OK, Fixtures.Sync("orcamento.consulta.resposta.json"))));

        var consulta = await consultas.ConsultarOrcamentoAsync(321, Ct);
        Assert.Equal((321, false, true), (consulta.Resposta!.Codigo, consulta.Resposta.Vencido, consulta.Resposta.Reserva!.Propria));
        var operacao = Guid.CreateVersion7();
        Assert.NotNull((await consultas.ReservarOrcamentoAsync(orcamento, operacao, Ct)).Resposta);
        Assert.NotNull((await consultas.LiberarReservaOrcamentoAsync(orcamento, Guid.CreateVersion7(), Ct)).Resposta);
        conflito = true;
        var recusa = await consultas.ReservarOrcamentoAsync(orcamento, Guid.CreateVersion7(), Ct);
        Assert.Equal("ORCAMENTO_INDISPONIVEL", recusa.Codigo);
        Assert.False(recusa.Indisponivel);

        Assert.Equal(
            [
                "GET /sync/consultas/orcamentos/321",
                $"POST /sync/consultas/orcamentos/{orcamento:D}/reservar",
                $"DELETE /sync/consultas/orcamentos/{orcamento:D}/reservar",
                $"POST /sync/consultas/orcamentos/{orcamento:D}/reservar",
            ],
            api.Envios.Select(e => $"{e.Pedido.Method} {e.Pedido.RequestUri!.PathAndQuery}"));
        Assert.Equal(operacao.ToString("D"), api.Envios[1].Pedido.Headers.GetValues("X-Requisicao-Id").Single());
    }

    [Fact]
    public async Task Vale_reserva_estado_e_busca_pelas_rotas_com_as_fixtures()
    {
        var (consultas, api) = Montar((m, _) => Task.FromResult(Json(
            m.Method == HttpMethod.Post || m.Method == HttpMethod.Put || m.Method == HttpMethod.Delete ? HttpStatusCode.Created : HttpStatusCode.OK,
            m.RequestUri!.AbsolutePath switch
            {
                var p when p.StartsWith("/sync/consultas/vales/VC", StringComparison.Ordinal) => Fixtures.Sync("vale.consulta.resposta.json"),
                var p when p.StartsWith("/sync/consultas/vales/", StringComparison.Ordinal) => Fixtures.Sync("vale.reserva.resposta.json"),
                var p when p.EndsWith("/estado", StringComparison.Ordinal) => Fixtures.Sync("venda.estado.resposta.json"),
                _ => Fixtures.Sync("vendas.busca.resposta.json"),
            })));

        var vale = await consultas.ConsultarValeAsync(" VC010200000080 ", Ct);
        Assert.Equal(("4.50", true), (vale.Resposta!.Disponivel, vale.Resposta.ExigeConferencia));
        var operacao = Guid.CreateVersion7();
        var reserva = await consultas.ReservarValeAsync(Vale, Pedido(), operacao, Ct);
        Assert.Equal(("ativa", "1.50"), (reserva.Resposta!.Status, reserva.Resposta.Disponivel));
        Assert.NotNull((await consultas.MarcarReservaEmUsoAsync(Vale, Pagamento, Guid.CreateVersion7(), Ct)).Resposta);
        Assert.NotNull((await consultas.LiberarReservaValeAsync(Vale, Pagamento, Guid.CreateVersion7(), Ct)).Resposta);
        var estado = await consultas.EstadoVendaAsync(Venda, Ct);
        Assert.Equal("parcial", estado.Resposta!.Devolucao);
        var busca = await consultas.BuscarVendasAsync(FiltroBuscaVendas.PorCliente("529.982.247-25", Pagamento), Ct);
        Assert.Equal("***.456.789-**", Assert.Single(busca.Resposta!.Vendas).CpfCnpjNota);
        await consultas.BuscarVendasAsync(FiltroBuscaVendas.PorNumero(2, 1, 126), Ct);
        await consultas.BuscarVendasAsync(FiltroBuscaVendas.PorCupom("CT02010000000001267"), Ct);

        var rotas = api.Envios.Select(e => $"{e.Pedido.Method} {e.Pedido.RequestUri!.PathAndQuery}").ToList();
        Assert.Equal(
            [
                "GET /sync/consultas/vales/VC010200000080",
                $"POST /sync/consultas/vales/{Vale:D}/reservar",
                $"PUT /sync/consultas/vales/{Vale:D}/reservas/{Pagamento:D}/em-uso",
                $"DELETE /sync/consultas/vales/{Vale:D}/reservas/{Pagamento:D}",
                $"GET /sync/consultas/vendas/{Venda:D}/estado",
                $"GET /sync/consultas/vendas/busca?cpf=529.982.247-25&operador_id={Pagamento:D}",
                "GET /sync/consultas/vendas/busca?loja=2&caixa=1&numero=126",
                "GET /sync/consultas/vendas/busca?codigo_ct=CT02010000000001267",
            ],
            rotas);
        Assert.All(api.Envios, e => Assert.Equal("token-de-teste", e.Pedido.Headers.Authorization?.Parameter));
        // A reserva leva os 4 dígitos e o X-Requisicao-Id da operação; o vale sem conferência não manda o campo.
        Assert.Equal(operacao.ToString("D"), api.Envios[1].Pedido.Headers.GetValues("X-Requisicao-Id").Single());
        Assert.Contains("\"conferencia\":\"0427\"", api.Envios[1].Corpo, StringComparison.Ordinal);
        await consultas.ReservarValeAsync(Vale, Pedido(null), Guid.CreateVersion7(), Ct);
        Assert.DoesNotContain("conferencia", api.Envios[^1].Corpo, StringComparison.Ordinal);
    }

    [Fact]
    public async Task Api_antiga_sem_a_rota_rede_fora_5xx_e_caixa_offline_sao_indisponivel()
    {
        // A API anterior ao F3-B45 responde 404 sem `detalhes` (a rota não existe nela): o caixa segue pelo espelho.
        var (antiga, _) = Montar(Responde(() => Erro(HttpStatusCode.NotFound, "NAO_ENCONTRADO")));
        Assert.True((await antiga.ConsultarValeAsync("VC010200000080", Ct)).Indisponivel);
        Assert.True((await antiga.ReservarValeAsync(Vale, Pedido(), Guid.CreateVersion7(), Ct)).Indisponivel);
        Assert.True((await antiga.EstadoVendaAsync(Venda, Ct)).Indisponivel);
        Assert.True((await antiga.BuscarVendasAsync(FiltroBuscaVendas.PorNumero(1, 1, 1), Ct)).Indisponivel);

        var (foraDoAr, _) = Montar((_, _) => throw new HttpRequestException("sem rota para o host"));
        Assert.True((await foraDoAr.ConsultarValeAsync("VC010200000080", Ct)).Indisponivel);

        var (manutencao, _) = Montar(Responde(() => Erro(HttpStatusCode.ServiceUnavailable, "MANUTENCAO")));
        Assert.True((await manutencao.EstadoVendaAsync(Venda, Ct)).Indisponivel);

        var chamadas = 0;
        var (offline, _) = Montar(
            (_, _) =>
            {
                chamadas++;
                return Task.FromResult(Json(HttpStatusCode.OK, "{}"));
            },
            new SituacaoSincronizacao(false, 0, DateTimeOffset.UtcNow.AddMinutes(-5)));
        Assert.True((await offline.ReservarValeAsync(Vale, Pedido(), Guid.CreateVersion7(), Ct)).Indisponivel);
        Assert.Equal(0, chamadas);
    }

    [Fact]
    public async Task Recusas_da_nuvem_voltam_com_o_codigo_e_nao_se_repetem()
    {
        foreach (var (status, codigo, detalhes) in new[]
                 {
                     (HttpStatusCode.NotFound, "NAO_ENCONTRADO", """{"vale_id":"01a18760-5a6b-7c8d-9e0f-1a2b3c4d5e01"}"""),
                     (HttpStatusCode.Conflict, "SALDO_INSUFICIENTE", """{"saldo":"4.50","disponivel":"1.50"}"""),
                     (HttpStatusCode.Conflict, "RESERVA_DIVERGENTE", """{"motivo":"consumida"}"""),
                     (HttpStatusCode.UnprocessableEntity, "CONFERENCIA_INVALIDA", """{"vale_id":"01a18760-5a6b-7c8d-9e0f-1a2b3c4d5e01"}"""),
                     (HttpStatusCode.TooManyRequests, "LIMITE_TAXA", """{"escopo":"vale"}"""),
                 })
        {
            var (consultas, api) = Montar(Responde(() => Erro(status, codigo, detalhes)));
            var r = await consultas.ReservarValeAsync(Vale, Pedido(), Guid.CreateVersion7(), Ct);
            Assert.False(r.Indisponivel, codigo);
            Assert.Equal(codigo, r.Codigo);
            Assert.Single(api.Envios);
        }

        // O 409 do saldo não é "transitório" (o ciclo não o repete por backoff).
        Assert.False(new ErroSyncException(HttpStatusCode.Conflict, new ErroApi("SALDO_INSUFICIENTE", "x", null, null), "x").Transitorio);
    }

    [Fact]
    public async Task Reserva_repete_com_o_mesmo_id_e_cada_tentativa_tem_o_prazo_do_balcao()
    {
        // O prazo fixado (README › decisão 131): 5 s por tentativa, 3 tentativas, 0,5 s entre elas = 16 s no pior caso,
        // em vez de 3 × 30 s (o das outras chamadas) + 1 s ≈ 91 s com o cliente no balcão.
        Assert.Equal(TimeSpan.FromSeconds(5), TemposLimiteSync.Padrao.Balcao);
        Assert.Equal(TimeSpan.FromSeconds(30), TemposLimiteSync.Padrao.Outras);
        var balcao = RepeticaoOnline.Balcao;
        Assert.True(balcao.NoBalcao);
        var piorCaso = (balcao.Tentativas * TemposLimiteSync.Padrao.Balcao) + ((balcao.Tentativas - 1) * balcao.Espera);
        Assert.Equal(TimeSpan.FromSeconds(16), piorCaso);
        Assert.False(RepeticaoOnline.Padrao.NoBalcao);

        // A API que aceita a conexão e não responde: com o Balcao curto (e o Outras longo), as 3 tentativas cortam no
        // prazo do balcão, todas com o mesmo X-Requisicao-Id, e o desfecho é "indisponível" (o caixa vai pelo offline).
        var (consultas, api) = Montar(
            async (_, ct) =>
            {
                await Task.Delay(Timeout.Infinite, ct);
                return Json(HttpStatusCode.OK, "{}");
            },
            tempos: new TemposLimiteSync { Balcao = TimeSpan.FromMilliseconds(150), Outras = TimeSpan.FromMinutes(5) });
        var relogio = Stopwatch.StartNew();
        var r = await consultas.ReservarValeAsync(Vale, Pedido(), Guid.CreateVersion7(), Ct);

        Assert.True(r.Indisponivel);
        Assert.Equal(3, api.Envios.Count);
        Assert.Single(api.Envios.Select(e => e.Pedido.Headers.GetValues("X-Requisicao-Id").Single()).Distinct());
        Assert.True(relogio.Elapsed < TimeSpan.FromSeconds(10), relogio.Elapsed.ToString());
    }
}
