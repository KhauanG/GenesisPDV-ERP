using System.Text.Json;
using System.Text.Json.Nodes;
using GenesisPDV.Core.Comum;
using GenesisPDV.Data;
using GenesisPDV.Data.Entidades;
using GenesisPDV.Data.Manutencao;
using GenesisPDV.Data.Repositorios;
using GenesisPDV.Sync.Protocolo;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;

namespace GenesisPDV.Sync.Ciclo;

/// <summary>Tipos de <c>comandos_terminal</c> (SYNC 21.1; <c>ck_comandos_terminal_tipo</c> da nuvem).</summary>
public static class TiposComando
{
    public const string Revogar = "revogar";
    public const string Ressincronizar = "ressincronizar";
    public const string RessincronizarFluxo = "ressincronizar_fluxo";
    public const string Mensagem = "mensagem";
    public const string EnviarLogs = "enviar_logs";
    public const string AtualizarApp = "atualizar_app";
    public const string ReservarFaixa = "reservar_faixa";
}

/// <summary>
/// Comandos da nuvem (SYNC 21.1): entrega ao menos uma vez, então cada <c>comando_id</c> é executado uma vez só e o
/// resultado fica em <c>comandos_recebidos</c>; a repetição devolve o resultado gravado. Na Fase 1B:
/// <list type="bullet">
/// <item><c>revogar</c>: grava <c>desativando</c> (3.8; a confirmação sai no heartbeat quando o outbox esvaziar).</item>
/// <item><c>ressincronizar</c> e <c>ressincronizar_fluxo</c>: marca o fluxo (ou todos) para baixar de novo em sombra
/// (SYNC 6.11; F3-B68, desde a 0.17.0): o ciclo baixa o fluxo do zero num banco à parte, com o caixa funcionando, e troca
/// o espelho no fim; a linha que saiu do filtro sem exclusão sai do caixa. Antes da 0.17.0, o cursor voltava a 0 e o
/// upsert baixava por cima.</item>
/// <item><c>mensagem</c>: mostrada ao operador (<see cref="MensagemRecebida"/>).</item>
/// <item><c>enviar_logs</c>, <c>atualizar_app</c>, <c>reservar_faixa</c>: <c>falhou</c> com "não suportado".</item>
/// </list>
/// </summary>
public sealed class ProcessadorComandos(IDbContextFactory<PdvDbContext> fabrica, RepositorioTerminal terminal, IRelogio relogio, ILogger<ProcessadorComandos> log)
{
    public const string ErroNaoSuportado = "Comando não suportado nesta versão do PDV.";

    /// <summary>Texto de um comando <c>mensagem</c> (a tela mostra ao operador).</summary>
    public event EventHandler<string>? MensagemRecebida;

    /// <summary>O comando <c>revogar</c> gravou o <c>desativando</c>.</summary>
    public event EventHandler? DesativacaoIniciada;

    /// <summary>Executa (ou reaproveita) cada comando e devolve o ack para o próximo heartbeat.</summary>
    public async Task<IReadOnlyList<ResultadoComando>> ProcessarAsync(IReadOnlyList<ComandoTerminal> comandos, CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(comandos);
        var acks = new List<ResultadoComando>();
        foreach (var comando in comandos)
        {
            acks.Add(await ProcessarAsync(comando, ct));
        }

        return acks;
    }

    private async Task<ResultadoComando> ProcessarAsync(ComandoTerminal comando, CancellationToken ct)
    {
        await using (var db = await fabrica.CreateDbContextAsync(ct))
        {
            var anterior = await db.ComandosRecebidos.AsNoTracking().FirstOrDefaultAsync(c => c.ComandoId == comando.Id, ct);
            if (anterior is { Status: not "recebido" })
            {
                return Ack(comando.Id, anterior.Status, anterior.Resultado);
            }

            if (anterior is null)
            {
                // Gravado antes de executar: queda no meio = executa de novo na repetição (todos são idempotentes).
                db.ComandosRecebidos.Add(new ComandoRecebido { ComandoId = comando.Id, Tipo = comando.Tipo, RecebidoEm = relogio.Agora });
                await db.SaveChangesAsync(ct);
            }
        }

        string status;
        JsonObject resultado;
        try
        {
            (status, resultado) = await ExecutarAsync(comando, ct);
        }
        catch (Exception e) when (e is not OperationCanceledException)
        {
            log.LogError(e, "Comando {Comando} ({Tipo}) falhou", comando.Id, comando.Tipo);
            (status, resultado) = ("falhou", new JsonObject { ["erro"] = e.Message });
        }

        var texto = resultado.ToJsonString();
        await using (var db = await fabrica.CreateDbContextAsync(ct))
        {
            // O status e a ocorrência juntos: a ocorrência é "uma vez por comando" porque a repetição devolve o resultado
            // gravado e não chega aqui — gravar o "falhou" sem ela (o SQLite ocupado no segundo passo) a perderia de vez.
            await using var tx = await db.Database.BeginTransactionAsync(ct);
            await db.ComandosRecebidos.Where(c => c.ComandoId == comando.Id)
                .ExecuteUpdateAsync(s => s.SetProperty(c => c.Status, status).SetProperty(c => c.Resultado, texto), ct);
            if (status == "falhou")
            {
                // A ocorrência para a aba 5 da Central (bloco G8): o tipo e o porquê.
                db.LogLocal.Add(Ocorrencias.Nova(
                    relogio.Agora, NiveisOcorrencia.Aviso, CodigoOcorrencia.ComandoFalhou,
                    $"Comando do ERP não feito ({comando.Tipo}): {Texto(resultado, "erro") ?? "sem motivo"}",
                    new JsonObject { ["comando_id"] = comando.Id.ToString(), ["tipo"] = comando.Tipo }));
                await db.SaveChangesAsync(ct);
            }

            await tx.CommitAsync(ct);
        }

        log.LogInformation("Comando {Comando} ({Tipo}): {Status}", comando.Id, comando.Tipo, status);
        return Ack(comando.Id, status, texto);
    }

    private async Task<(string Status, JsonObject Resultado)> ExecutarAsync(ComandoTerminal comando, CancellationToken ct)
    {
        switch (comando.Tipo)
        {
            case TiposComando.Revogar:
                if (await terminal.AvancarStatusAsync(StatusIdentidade.Desativando, ct))
                {
                    DesativacaoIniciada?.Invoke(this, EventArgs.Empty);
                }

                return ("executado", new JsonObject { ["estado_local"] = StatusIdentidade.Desativando });
            case TiposComando.Ressincronizar:
                return ("executado", await ReiniciarAsync(EstadoSincronizacao.Fluxos, ct));
            case TiposComando.RessincronizarFluxo:
                var fluxo = Texto(comando.Parametros, "fluxo");
                if (fluxo is null || !EstadoSincronizacao.Fluxos.Contains(fluxo))
                {
                    return ("falhou", new JsonObject { ["erro"] = $"Fluxo desconhecido: {fluxo ?? "(vazio)"}." });
                }

                return ("executado", await ReiniciarAsync([fluxo], ct));
            case TiposComando.Mensagem:
                var texto = Texto(comando.Parametros, "texto");
                if (string.IsNullOrWhiteSpace(texto))
                {
                    return ("falhou", new JsonObject { ["erro"] = "Mensagem vazia." });
                }

                await terminal.RegistrarOcorrenciaAsync(NiveisOcorrencia.Info, CodigoOcorrencia.MensagemErp, $"Mensagem do ERP: {texto}", ct: ct);
                MensagemRecebida?.Invoke(this, texto);
                return ("executado", new JsonObject { ["exibida_em"] = FormatoProtocolo.DataHora(relogio.Agora) });
            default:
                // enviar_logs, atualizar_app, reservar_faixa (e qualquer tipo novo): fases seguintes.
                return ("falhou", new JsonObject { ["erro"] = ErroNaoSuportado, ["tipo"] = comando.Tipo });
        }
    }

    /// <summary>
    /// A marca <c>ressincronizar</c> nos fluxos, sem mexer no cursor (F3-B68; SYNC 6.11; MD 4.4.12): o ciclo de pull baixa
    /// o fluxo de novo na sombra e troca o espelho no fim, com o caixa vendendo; até lá o espelho e o cursor de sempre
    /// seguem em uso. A marca é o pedido durável: sobrevive ao caixa fechado e à queda no meio. Antes da 0.17.0 o comando
    /// zerava o cursor (o upsert por versão baixava de novo por cima, e o que saiu do filtro sem exclusão ficava no caixa).
    /// Antes da primeira carga concluída, a carga inicial atende a marca pelo caminho simples (nada a preservar ainda).
    /// <para>
    /// A sombra em andamento de um fluxo pedido de novo é descartada: o pedido novo baixa do cursor 0. Retomada do cursor
    /// dela, a sombra perderia o que o pedido quer trazer abaixo dele (a linha que passou a entrar no filtro sem versão nova,
    /// o caso (a) do F3-B67), e a troca limparia a marca como se o pedido tivesse sido atendido. Os comandos rodam no
    /// mesmo laço do pull, então nenhuma troca está em curso aqui.
    /// </para>
    /// </summary>
    private async Task<JsonObject> ReiniciarAsync(IReadOnlyList<string> fluxos, CancellationToken ct)
    {
        await using var db = await fabrica.CreateDbContextAsync(ct);
        var lista = fluxos.ToArray();
        await DescartarSombraAsync(db, lista, ct);
        await db.EstadoSincronizacao.Where(e => lista.Contains(e.Fluxo)).ExecuteUpdateAsync(s => s.SetProperty(e => e.Ressincronizar, true), ct);
        log.LogInformation("Ressincronização pedida pela nuvem: {Fluxos} marcados para baixar de novo em sombra", string.Join(", ", lista));
        return new JsonObject { ["fluxos"] = new JsonArray([.. lista.Select(f => JsonValue.Create(f))]), ["sombra"] = true };
    }

    /// <summary>A sombra de um dos <paramref name="fluxos"/> (se houver) sai; presa por outro programa, só o log.</summary>
    private async Task DescartarSombraAsync(PdvDbContext db, string[] fluxos, CancellationToken ct)
    {
        var arquivo = new SqliteConnectionStringBuilder(db.Database.GetConnectionString()).DataSource;
        if (string.IsNullOrEmpty(arquivo) || await SombraRessincronizacao.LerAsync(arquivo, ct) is not { } sombra || !fluxos.Contains(sombra.Fluxo))
        {
            return;
        }

        try
        {
            SombraRessincronizacao.Descartar(arquivo);
            log.LogInformation("Sombra de {Fluxo} (cursor {Cursor}) descartada: o pedido novo baixa do zero", sombra.Fluxo, sombra.Cursor);
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException)
        {
            log.LogWarning(e, "Sombra de {Fluxo}: não saiu com o pedido novo; continua do cursor dela", sombra.Fluxo);
        }
    }

    private static string? Texto(JsonObject resultado, string chave) =>
        resultado[chave] is JsonValue v && v.TryGetValue<string>(out var texto) ? texto : null;

    private static string? Texto(JsonElement parametros, string chave) =>
        parametros.ValueKind == JsonValueKind.Object && parametros.TryGetProperty(chave, out var v) && v.ValueKind == JsonValueKind.String
            ? v.GetString()
            : null;

    private static ResultadoComando Ack(Guid id, string status, string? resultado)
    {
        JsonElement? json = null;
        if (resultado is not null)
        {
            using var doc = JsonDocument.Parse(resultado);
            json = doc.RootElement.Clone();
        }

        return new ResultadoComando(id, status, json);
    }
}
