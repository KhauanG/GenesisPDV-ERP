using System.Globalization;
using System.Net;
using System.Text.Json;
using GenesisPDV.Sync.Protocolo;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;

namespace GenesisPDV.Sync.Cliente;

/// <summary>
/// Desfecho de uma consulta ou reserva online do balcão (F3-B45): a <see cref="Resposta"/>, a <see cref="Recusa"/> da
/// nuvem (o 404 com <c>detalhes</c>, o 409 do saldo, o 422 da conferência, o 429 do limite, o hardware alterado) ou
/// nenhum dos dois (<see cref="Indisponivel"/>: sem nuvem, offline, o prazo estourado, a API fora ou a API antiga, que
/// não tem a rota). Nunca exceção para a tela: o caixa decide pelo caminho offline. Só o cancelamento de quem chamou sai
/// como <see cref="OperationCanceledException"/>.
/// </summary>
public sealed record ResultadoOnline<T>(T? Resposta, ErroSyncException? Recusa)
    where T : class
{
    public static ResultadoOnline<T> SemResposta { get; } = new(null, null);

    /// <summary>Sem resposta da nuvem: o caixa segue pelo que sabe (o espelho, o saldo estimado).</summary>
    public bool Indisponivel => Resposta is null && Recusa is null;

    /// <summary>O código da recusa (<c>SALDO_INSUFICIENTE</c>, <c>CONFERENCIA_INVALIDA</c>, <c>LIMITE_TAXA</c>…).</summary>
    public string? Codigo => Recusa?.Codigo;
}

/// <summary>
/// O filtro da busca da venda para a troca (F3-Q23, D223): um modo só — o cupom de troca, a loja + caixa + número (o
/// número só é único por loja e caixa) ou o CPF/CNPJ do cliente (com o operador, só para a auditoria da nuvem).
/// </summary>
public sealed record FiltroBuscaVendas
{
    public string? CodigoCt { get; private init; }

    public int? Loja { get; private init; }

    public int? Caixa { get; private init; }

    public long? Numero { get; private init; }

    public string? Documento { get; private init; }

    public Guid? OperadorId { get; private init; }

    public static FiltroBuscaVendas PorCupom(string codigoCt) => new() { CodigoCt = codigoCt };

    public static FiltroBuscaVendas PorNumero(int loja, int caixa, long numero) => new() { Loja = loja, Caixa = caixa, Numero = numero };

    public static FiltroBuscaVendas PorCliente(string documento, Guid? operadorId) => new() { Documento = documento, OperadorId = operadorId };

    /// <summary>A query string (os valores escapados).</summary>
    public string Query()
    {
        static string E(string v) => Uri.EscapeDataString(v);
        var inv = CultureInfo.InvariantCulture;
        if (CodigoCt is not null)
        {
            return "codigo_ct=" + E(CodigoCt);
        }

        if (Documento is not null)
        {
            return "cpf=" + E(Documento) + (OperadorId is { } op ? "&operador_id=" + op.ToString("D") : string.Empty);
        }

        return string.Create(inv, $"loja={Loja}&caixa={Caixa}&numero={Numero}");
    }
}

/// <summary>
/// As consultas e reservas online de vale e de venda (Fase 3, F3-B45; SYNC 1.4, 14.4, 20.4; PDV 16.11, 23.1; README ›
/// decisão 131), pelo <see cref="IClienteSync"/>. As leituras usam o prazo de <see cref="TemposLimiteSync.Consulta"/>
/// (3 s); as que gravam (reservar, em-uso, liberar) repetem com o mesmo <c>X-Requisicao-Id</c>
/// (<see cref="ChamadaOnline"/>) com o prazo do balcão em cada tentativa (<see cref="RepeticaoOnline.Balcao"/>: 5 s,
/// pior caso ≈ 16 s). Com a situação do ciclo (<see cref="IServicoSincronizacao.Situacao"/>), o terminal sem nuvem e o
/// caixa já dado como offline nem tentam. A API anterior ao F3-B45 responde 404 sem <c>detalhes</c> (a rota não existe):
/// é o mesmo "indisponível" do offline, e o caixa segue pelo espelho. Os 404 das rotas novas trazem <c>detalhes</c>
/// (o vale, a venda ou a reserva procurada) e são recusa. As telas que usam são do F3-B46 (o pagamento com vale) e do
/// F3-B47 (a troca).
/// </summary>
public sealed class ConsultasOnline(
    IClienteSync cliente,
    IServicoSincronizacao? sincronizacao = null,
    RepeticaoOnline? repeticao = null,
    ILogger<ConsultasOnline>? log = null)
{
    private readonly ILogger _log = log ?? NullLogger<ConsultasOnline>.Instance;
    private readonly RepeticaoOnline _repeticao = repeticao ?? RepeticaoOnline.Balcao;

    /// <summary><c>GET /sync/consultas/vales/{codigo}</c>: o vale na nuvem, sem o resumo da conferência.</summary>
    public Task<ResultadoOnline<RespostaConsultaVale>> ConsultarValeAsync(string codigo, CancellationToken ct = default)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(codigo);
        return ExecutarAsync(c => c.ConsultarAsync<RespostaConsultaVale>("sync/consultas/vales/" + Uri.EscapeDataString(codigo.Trim()), ct), ct);
    }

    /// <summary>
    /// <c>POST /sync/consultas/vales/{id}/reservar</c>: <paramref name="requisicaoId"/> é o da operação (o mesmo em toda
    /// nova tentativa, inclusive depois de esgotadas as repetições, para a API devolver a resposta da primeira).
    /// </summary>
    public Task<ResultadoOnline<RespostaReservaVale>> ReservarValeAsync(
        Guid valeId, RequisicaoReservaVale pedido, Guid requisicaoId, CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(pedido);
        return ExecutarAsync(
            c => c.AlterarComRepeticaoAsync<RespostaReservaVale>(HttpMethod.Post, $"sync/consultas/vales/{valeId:D}/reservar", pedido, requisicaoId, _repeticao, ct),
            ct);
    }

    /// <summary><c>PUT …/reservas/{pagamento_venda_id}/em-uso</c>: o pagamento gravado no caixa.</summary>
    public Task<ResultadoOnline<RespostaReservaVale>> MarcarReservaEmUsoAsync(
        Guid valeId, Guid pagamentoVendaId, Guid requisicaoId, CancellationToken ct = default) =>
        ExecutarAsync(
            c => c.AlterarComRepeticaoAsync<RespostaReservaVale>(
                HttpMethod.Put, $"sync/consultas/vales/{valeId:D}/reservas/{pagamentoVendaId:D}/em-uso", null, requisicaoId, _repeticao, ct),
            ct);

    /// <summary><c>DELETE …/reservas/{pagamento_venda_id}</c>: o pagamento removido no caixa.</summary>
    public Task<ResultadoOnline<RespostaReservaVale>> LiberarReservaValeAsync(
        Guid valeId, Guid pagamentoVendaId, Guid requisicaoId, CancellationToken ct = default) =>
        ExecutarAsync(
            c => c.AlterarComRepeticaoAsync<RespostaReservaVale>(
                HttpMethod.Delete, $"sync/consultas/vales/{valeId:D}/reservas/{pagamentoVendaId:D}", null, requisicaoId, _repeticao, ct),
            ct);

    /// <summary>
    /// <c>GET /sync/consultas/orcamentos/{codigo}</c> (F3-B60; F3-B63 no caixa): o orçamento da loja do terminal pelo
    /// código (com ou sem o <c>ORC</c> e os zeros). O 404 com <c>detalhes</c> é o orçamento que a nuvem não tem.
    /// </summary>
    public Task<ResultadoOnline<RespostaOrcamentoOnline>> ConsultarOrcamentoAsync(int codigo, CancellationToken ct = default)
    {
        ArgumentOutOfRangeException.ThrowIfLessThan(codigo, 1);
        return ExecutarAsync(
            c => c.ConsultarAsync<RespostaOrcamentoOnline>("sync/consultas/orcamentos/" + codigo.ToString(CultureInfo.InvariantCulture), ct), ct);
    }

    /// <summary>
    /// <c>POST /sync/consultas/orcamentos/{id}/reservar</c>: 2 h; o mesmo terminal renova. O <c>409
    /// ORCAMENTO_INDISPONIVEL</c> traz o motivo em <c>detalhes.motivo</c> (outro caixa, convertido, cancelado…).
    /// </summary>
    public Task<ResultadoOnline<RespostaOrcamentoOnline>> ReservarOrcamentoAsync(Guid orcamentoId, Guid requisicaoId, CancellationToken ct = default) =>
        ExecutarAsync(
            c => c.AlterarComRepeticaoAsync<RespostaOrcamentoOnline>(
                HttpMethod.Post, $"sync/consultas/orcamentos/{orcamentoId:D}/reservar", null, requisicaoId, _repeticao, ct),
            ct);

    /// <summary><c>DELETE /sync/consultas/orcamentos/{id}/reservar</c>: idempotente; de outro terminal, sem efeito.</summary>
    public Task<ResultadoOnline<RespostaOrcamentoOnline>> LiberarReservaOrcamentoAsync(Guid orcamentoId, Guid requisicaoId, CancellationToken ct = default) =>
        ExecutarAsync(
            c => c.AlterarComRepeticaoAsync<RespostaOrcamentoOnline>(
                HttpMethod.Delete, $"sync/consultas/orcamentos/{orcamentoId:D}/reservar", null, requisicaoId, _repeticao, ct),
            ct);

    /// <summary><c>GET /sync/consultas/vendas/{id}/estado</c>: a venda deste caixa antes de cancelar ou trocar (D222).</summary>
    public Task<ResultadoOnline<RespostaEstadoVenda>> EstadoVendaAsync(Guid vendaId, CancellationToken ct = default) =>
        ExecutarAsync(c => c.ConsultarAsync<RespostaEstadoVenda>($"sync/consultas/vendas/{vendaId:D}/estado", ct), ct);

    /// <summary><c>GET /sync/consultas/vendas/busca</c>: a venda para a troca, na empresa toda (F3-Q23).</summary>
    public Task<ResultadoOnline<RespostaBuscaVendas>> BuscarVendasAsync(FiltroBuscaVendas filtro, CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(filtro);
        return ExecutarAsync(c => c.ConsultarAsync<RespostaBuscaVendas>("sync/consultas/vendas/busca?" + filtro.Query(), ct), ct);
    }

    private async Task<ResultadoOnline<T>> ExecutarAsync<T>(Func<IClienteSync, Task<T>> chamar, CancellationToken ct)
        where T : class
    {
        if (sincronizacao?.Situacao is { } situacao && (situacao.SemNuvem || situacao is { Online: false, OfflineDesde: not null }))
        {
            return ResultadoOnline<T>.SemResposta;
        }

        try
        {
            return new ResultadoOnline<T>(await chamar(cliente).ConfigureAwait(false), null);
        }
        catch (OperationCanceledException) when (ct.IsCancellationRequested)
        {
            throw;
        }
        catch (Exception e) when (e is HttpRequestException or TaskCanceledException or JsonException)
        {
            // Sem rede, o prazo estourado (TaskCanceledException com TimeoutException dentro) ou resposta fora do contrato.
            _log.LogInformation("Consulta online indisponível: {Erro}", e.Message);
            return ResultadoOnline<T>.SemResposta;
        }
        catch (ErroSyncException e) when (SemResposta(e))
        {
            _log.LogInformation("Consulta online indisponível: {Status} {Codigo}", (int)e.Status, e.Codigo);
            return ResultadoOnline<T>.SemResposta;
        }
        catch (ErroSyncException e)
        {
            _log.LogInformation("Consulta online recusada: {Status} {Codigo}", (int)e.Status, e.Codigo);
            return new ResultadoOnline<T>(null, e);
        }
    }

    /// <summary>
    /// A falha que não é recusa: o 404 sem <c>detalhes</c> (a API antiga não tem a rota), a API fora (5xx, o gateway sem o
    /// envelope) e a original ainda em andamento depois das repetições.
    /// </summary>
    public static bool SemResposta(ErroSyncException e) => e switch
    {
        { Status: HttpStatusCode.NotFound } => !TemDetalhes(e),
        { Erro: null } => true,
        { Codigo: "REQUISICAO_EM_ANDAMENTO" } => true,
        _ => (int)e.Status >= 500,
    };

    private static bool TemDetalhes(ErroSyncException e) =>
        e.Erro?.Detalhes is { ValueKind: JsonValueKind.Object } d && d.EnumerateObject().Any();
}
