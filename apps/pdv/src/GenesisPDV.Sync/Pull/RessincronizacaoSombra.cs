using GenesisPDV.Core.Comum;
using GenesisPDV.Data;
using GenesisPDV.Data.Entidades;
using GenesisPDV.Data.Manutencao;
using GenesisPDV.Data.Repositorios;
using GenesisPDV.Sync.Cliente;
using GenesisPDV.Sync.Protocolo;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;

namespace GenesisPDV.Sync.Pull;

/// <summary>Como terminou a vez da sombra no ciclo.</summary>
public enum DesfechoSombra
{
    /// <summary>Concluída e trocada: o pull normal segue do cursor da sombra.</summary>
    Trocada,

    /// <summary>Ainda baixando (o limite de páginas do ciclo): continua no próximo ciclo, do cursor dela.</summary>
    EmAndamento,

    /// <summary>Sem espaço no disco: o fluxo foi pelo caminho de antes (cursor 0 por cima do espelho, F3-B71).</summary>
    SemEspaco,

    /// <summary>A sombra não servia mais (o esquema mudou): descartada, recomeça no próximo ciclo (a marca continua).</summary>
    Descartada,

    /// <summary>
    /// Há a sombra de outro fluxo ainda marcado (uma por vez): esta espera a vez sem descartar nada, a marca continua, e o
    /// fluxo segue o pull normal neste ciclo.
    /// </summary>
    Aguardando,

    /// <summary>
    /// A troca não deu certo (falhou <see cref="RessincronizacaoSombra.LimiteFalhasTroca"/> vezes no banco local, ou não
    /// pode dar certo): a sombra saiu e o fluxo foi pelo caminho de antes, com a ocorrência
    /// <see cref="CodigoOcorrencia.RessincronizacaoSemSombra"/>.
    /// </summary>
    Desistida,
}

/// <summary>O desfecho da vez da sombra e o cursor do fluxo depois dela.</summary>
public sealed record ResultadoSombra(DesfechoSombra Desfecho, long Cursor, ResultadoTroca? Troca = null);

/// <summary>
/// A ressincronização em sombra no ciclo de pull (F3-B68; SYNC 6.11; README do PDV › decisão 149). O ciclo a chama para o
/// fluxo marcado (<c>estado_sincronizacao.ressincronizar = 1</c>: o comando <c>ressincronizar</c>/<c>ressincronizar_fluxo</c>
/// da nuvem, o teto da nuvem abaixo do cursor ou uma migração local) depois da carga inicial; durante o download o pull
/// normal desse fluxo fica parado (a sombra é o pull dele) e o caixa vende com o espelho de sempre.
/// <list type="bullet">
/// <item>Retoma a sombra do mesmo fluxo e do mesmo esquema do ponto em que parou (o caixa fechado no meio, a rede caída).
/// Uma sombra por vez: com a de outro fluxo ainda marcado em andamento, este espera a vez (<see cref="DesfechoSombra.Aguardando"/>,
/// sem descartar nada); a de um fluxo que não está mais marcado, ou de antes de uma migração, é descartada.</item>
/// <item>Antes de começar, confere o espaço livre no disco (<see cref="SombraRessincronizacao.EspacoNecessarioAsync"/>):
/// sem espaço, o fluxo vai pelo caminho de antes da 0.17.0 (<see cref="AplicadorPull.AtenderRessincronizacaoAsync"/>, o
/// cursor 0 e o upsert por cima) com a ocorrência <see cref="CodigoOcorrencia.RessincronizacaoSemEspaco"/>; o disco que
/// enche no meio (<c>SQLITE_FULL</c> no download, na criação ou na cópia da troca para as <c>__novo</c>) descarta a sombra
/// e vai pelo mesmo caminho.</item>
/// <item>A troca que falha no banco local fica para o próximo ciclo (a sombra intacta); depois de
/// <see cref="LimiteFalhasTroca"/> falhas, ou na falha que não pode dar certo (o DDL fora da forma esperada), a sombra sai e
/// o fluxo vai pelo caminho de antes com a ocorrência <see cref="CodigoOcorrencia.RessincronizacaoSemSombra"/>: nunca a
/// cópia pesada repetida em todo ciclo com o pull do fluxo parado.</item>
/// <item>O teto da nuvem abaixo do cursor da sombra (a nuvem restaurada no meio dela) recomeça a sombra do 0.</item>
/// <item>Concluída, troca (<see cref="SombraRessincronizacao.TrocarAsync"/>), faz a limpeza das <c>__velho</c> se o caixa
/// estiver livre (senão no fim de um próximo ciclo, <see cref="LimparPendenteAsync"/>) e refaz a pesquisa F2 em lotes.</item>
/// </list>
/// </summary>
/// <param name="espacoLivre">Bytes livres no disco da pasta dada (nulo: não se sabe, segue). Dos testes; o padrão é o
/// <see cref="DriveInfo"/>.</param>
/// <param name="aoPasso">Dos testes: o gancho dos passos da troca (a queda e a venda no meio).</param>
public sealed class RessincronizacaoSombra(
    IClienteSync cliente,
    FabricaPdvDb fabrica,
    AplicadorPull aplicador,
    IRelogio relogio,
    ILogger<RessincronizacaoSombra> log,
    Func<string, long?>? espacoLivre = null,
    Func<string, Task>? aoPasso = null)
{
    /// <summary>Linhas por página do pull da sombra (a da carga inicial: o caixa vende com o espelho de sempre).</summary>
    public int LimitePagina { get; set; } = CargaInicial.Limite;

    /// <summary>Páginas da sombra por ciclo (o resto no próximo, do cursor dela): o ciclo não fica preso num fluxo enorme.</summary>
    public int PaginasPorCiclo { get; set; } = 200;

    /// <summary>Trocas da mesma sombra que podem falhar no banco local antes de o fluxo ir pelo caminho de antes.</summary>
    public const int LimiteFalhasTroca = 3;

    private readonly Func<string, long?> _espacoLivre = espacoLivre ?? EspacoLivrePadrao;

    /// <summary>
    /// A vez da sombra do <paramref name="fluxo"/> neste ciclo. Falha do pull (rede, API) sobe para o ciclo tratar como a de
    /// qualquer pull (a sombra fica, e retoma do cursor dela); falha do banco local também, com a sombra intacta (fora o
    /// disco cheio e a troca que não dá certo, que vão pelo caminho de antes).
    /// </summary>
    public async Task<ResultadoSombra> ExecutarAsync(string fluxo, CancellationToken ct = default)
    {
        try
        {
            return await ExecutarSombraAsync(fluxo, ct);
        }
        catch (SqliteException e) when (e.SqliteErrorCode == SqliteFull)
        {
            // O disco encheu no meio (o download, a criação da sombra ou a cópia da troca para as `__novo`, que já foram
            // descartadas): a sombra sai (o espaço volta) e o fluxo vai pelo caminho de antes.
            SombraRessincronizacao.Descartar(fabrica.CaminhoBanco);
            return await SemEspacoAsync(fluxo, null, _espacoLivre(Pasta(fabrica.CaminhoBanco)), ct);
        }
    }

    /// <summary>O código do <c>SQLITE_FULL</c> (o disco cheio).</summary>
    private const int SqliteFull = 13;

    private static string Pasta(string arquivo) => Path.GetDirectoryName(Path.GetFullPath(arquivo)) ?? ".";

    private async Task<ResultadoSombra> ExecutarSombraAsync(string fluxo, CancellationToken ct)
    {
        var arquivo = fabrica.CaminhoBanco;
        var estado = await SombraRessincronizacao.LerAsync(arquivo, ct);
        string assinatura;
        await using (var conexao = new SqliteConnection(fabrica.StringConexao))
        {
            await conexao.OpenAsync(ct);
            assinatura = await SombraRessincronizacao.AssinaturaAsync(conexao, ct);
        }

        if (estado is not null && estado.Fluxo != fluxo && estado.Assinatura == assinatura && await MarcadoAsync(estado.Fluxo, ct))
        {
            // Uma sombra por vez, e a que começou termina primeiro: descartá-la aqui perderia o que ela baixou, e dois fluxos
            // grandes se descartariam um ao outro em todo ciclo sem nenhum chegar à troca.
            log.LogDebug("Sombra de {Fluxo}: espera a de {Outro} terminar", fluxo, estado.Fluxo);
            return new ResultadoSombra(DesfechoSombra.Aguardando, -1);
        }

        if (estado is not null && (estado.Fluxo != fluxo || estado.Assinatura != assinatura))
        {
            log.LogInformation("Sombra de {Fluxo} descartada (fluxo sem marca ou o esquema mudou); recomeça", estado.Fluxo);
            SombraRessincronizacao.Descartar(arquivo);
            estado = null;
        }

        if (estado is null)
        {
            var necessario = await SombraRessincronizacao.EspacoNecessarioAsync(arquivo, fluxo, ct);
            var livre = _espacoLivre(Pasta(arquivo));
            if (livre is { } bytes && bytes < necessario)
            {
                return await SemEspacoAsync(fluxo, necessario, bytes, ct);
            }

            estado = await SombraRessincronizacao.CriarAsync(arquivo, fluxo, relogio.Agora, ct);
            log.LogInformation("Ressincronização de {Fluxo} em sombra começou", fluxo);
        }

        var cursor = estado.Cursor;
        var recomecou = false;
        var stringSombra = SombraRessincronizacao.StringConexaoSombra(arquivo);
        for (var pagina = 0; pagina < PaginasPorCiclo; pagina++)
        {
            var r = await cliente.PullAsync(fluxo, cursor, LimitePagina, ct: ct);
            if (r.CursorTeto < cursor)
            {
                // A nuvem voltou de um backup no meio da sombra (SYNC 6.3, 22.5): o que a sombra baixou pode não existir mais.
                log.LogWarning("Sombra de {Fluxo}: teto {Teto} menor que o cursor da sombra {Cursor}; recomeça do zero", fluxo, r.CursorTeto, cursor);
                if (recomecou)
                {
                    return new ResultadoSombra(DesfechoSombra.EmAndamento, cursor);
                }

                await SombraRessincronizacao.CriarAsync(arquivo, fluxo, relogio.Agora, ct);
                recomecou = true;
                cursor = 0;
                continue;
            }

            // O SQLITE_FULL no meio do download vai pelo caminho de antes (ExecutarAsync).
            await aplicador.AplicarNaSombraAsync(stringSombra, r, ct);
            cursor = r.NovoCursor;
            if (!r.TemMais)
            {
                return await TrocarAsync(fluxo, ct);
            }
        }

        log.LogInformation("Sombra de {Fluxo}: continua no próximo ciclo do cursor {Cursor}", fluxo, cursor);
        return new ResultadoSombra(DesfechoSombra.EmAndamento, cursor);
    }

    /// <summary>
    /// A limpeza que ficou para depois (as <c>__velho</c> de uma troca com venda em curso) e a sombra órfã (o arquivo de um
    /// fluxo que não está mais marcado: o caixa atendeu a marca pelo caminho simples, ou a versão anterior a atendeu).
    /// O ciclo chama no fim de cada pull; a falha só vai ao log.
    /// </summary>
    public async Task LimparPendenteAsync(CancellationToken ct = default)
    {
        try
        {
            var arquivo = fabrica.CaminhoBanco;
            if (File.Exists(SombraRessincronizacao.Caminho(arquivo)))
            {
                var fluxo = (await SombraRessincronizacao.LerAsync(arquivo, ct))?.Fluxo;
                if (fluxo is null || !await MarcadoAsync(fluxo, ct))
                {
                    SombraRessincronizacao.Descartar(arquivo);
                    log.LogInformation("Sombra órfã descartada ({Fluxo})", fluxo ?? "ilegível");
                }
            }

            var limpeza = await SombraRessincronizacao.LimparAsync(arquivo, ct: ct);
            if (limpeza.TabelasDescartadas > 0 || limpeza.IndicesRenomeados > 0)
            {
                log.LogInformation("Limpeza da sombra: {Tabelas} tabela(s) antigas descartadas, {Indices} índice(s) com o nome do modelo",
                    limpeza.TabelasDescartadas, limpeza.IndicesRenomeados);
                await ReconstruirPesquisaAsync(ct);
            }
        }
        catch (Exception e) when (e is not OperationCanceledException)
        {
            log.LogWarning(e, "Limpeza da sombra falhou ({Erro}); tenta no próximo ciclo", e.Message);
        }
    }

    /// <summary>O fluxo marcado para ressincronizar depois da carga inicial (a sombra dele ainda tem razão de existir).</summary>
    private async Task<bool> MarcadoAsync(string fluxo, CancellationToken ct)
    {
        await using var db = fabrica.CreateDbContext();
        return await db.EstadoSincronizacao.AsNoTracking().AnyAsync(e => e.Fluxo == fluxo && e.Ressincronizar && e.CargaInicialConcluida, ct);
    }

    private async Task<ResultadoSombra> TrocarAsync(string fluxo, CancellationToken ct)
    {
        var arquivo = fabrica.CaminhoBanco;
        ResultadoTroca troca;
        try
        {
            troca = await SombraRessincronizacao.TrocarAsync(arquivo, relogio.Agora, aoPasso, ct: ct);
        }
        catch (SombraDesatualizadaException e)
        {
            log.LogWarning("Sombra de {Fluxo} descartada na troca: {Motivo}", fluxo, e.Message);
            SombraRessincronizacao.Descartar(arquivo);
            return new ResultadoSombra(DesfechoSombra.Descartada, -1);
        }
        catch (InvalidOperationException e)
        {
            if (await SombraRessincronizacao.LerAsync(arquivo, CancellationToken.None) is null)
            {
                // A sombra sumiu ou ficou ilegível entre o fim do download e a troca: recomeça (a marca continua).
                log.LogWarning("Sombra de {Fluxo} ilegível na troca; recomeça", fluxo);
                SombraRessincronizacao.Descartar(arquivo);
                return new ResultadoSombra(DesfechoSombra.Descartada, -1);
            }

            // Não dá certo em nenhuma tentativa (o DDL do espelho fora da forma esperada): não é falha do pull.
            return await DesistirAsync(fluxo, e, ct);
        }
        catch (Exception e) when (e is not OperationCanceledException && e is not SqliteException { SqliteErrorCode: SqliteFull })
        {
            // A falha do banco local (as `__novo` já saíram): a sombra fica para o próximo ciclo, mas não para sempre.
            var falhas = await SombraRessincronizacao.RegistrarFalhaTrocaAsync(arquivo, CancellationToken.None);
            if (falhas >= LimiteFalhasTroca)
            {
                return await DesistirAsync(fluxo, e, ct);
            }

            throw;
        }

        log.LogInformation(
            "Ressincronização de {Fluxo} trocada: {Linhas} linhas, {Removidas} saíram, {Preservadas} preservadas ({Adiadas} adiadas); cópia {Copia} ms, troca {Troca} ms",
            fluxo, troca.Linhas, troca.Removidas, troca.Preservadas, troca.Adiadas, (long)troca.Copia.TotalMilliseconds, (long)troca.Troca.TotalMilliseconds);
        await LimparPendenteAsync(ct);
        await ReconstruirPesquisaAsync(ct);
        return new ResultadoSombra(DesfechoSombra.Trocada, troca.Cursor, troca);
    }

    /// <summary>A pesquisa F2 marcada na troca: refeita em lotes de 5.000 (F2-B36); a falha deixa a pesquisa em memória.</summary>
    private async Task ReconstruirPesquisaAsync(CancellationToken ct)
    {
        try
        {
            await using var conexao = new SqliteConnection(fabrica.StringConexao);
            await conexao.OpenAsync(ct);
            if (!await IndiceBuscaProdutos.ProntoAsync(conexao, null, ct))
            {
                var r = await IndiceBuscaProdutos.GarantirAsync(fabrica.StringConexao, relogio.Agora, ct);
                log.LogInformation("Índice da pesquisa reconstruído depois da sombra ({Motivo}): {Produtos} produtos", r.Motivo, r.Produtos);
            }
        }
        catch (Exception e) when (e is not OperationCanceledException)
        {
            log.LogWarning(e, "Índice da pesquisa: reconstrução depois da sombra falhou ({Erro}); a pesquisa segue em memória", e.Message);
        }
    }

    private async Task<ResultadoSombra> SemEspacoAsync(string fluxo, long? necessario, long? livre, CancellationToken ct)
    {
        log.LogWarning("Sombra de {Fluxo}: sem espaço no disco (precisa {Necessario} bytes, livres {Livre}); baixa por cima do espelho",
            fluxo, necessario, livre);
        await CaminhoDeAntesAsync(
            fluxo,
            CodigoOcorrencia.RessincronizacaoSemEspaco,
            $"Sem espaço no disco para a sombra: o fluxo {fluxo} baixa de novo por cima do espelho",
            new System.Text.Json.Nodes.JsonObject { ["fluxo"] = fluxo, ["necessario_bytes"] = necessario, ["livre_bytes"] = livre },
            ct);
        return new ResultadoSombra(DesfechoSombra.SemEspaco, 0);
    }

    /// <summary>A troca que não deu certo: a sombra sai (na melhor tentativa) e o fluxo vai pelo caminho de antes.</summary>
    private async Task<ResultadoSombra> DesistirAsync(string fluxo, Exception erro, CancellationToken ct)
    {
        log.LogError(erro, "Sombra de {Fluxo}: a troca não deu certo ({Erro}); baixa por cima do espelho", fluxo, erro.Message);
        try
        {
            SombraRessincronizacao.Descartar(fabrica.CaminhoBanco);
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException)
        {
            // Sem a marca, o fim do ciclo a descarta como órfã.
            log.LogWarning(e, "Sombra de {Fluxo}: o arquivo não saiu agora; sai no fim de um próximo ciclo", fluxo);
        }

        var motivo = erro.Message.Length > 300 ? erro.Message[..300] : erro.Message;
        await CaminhoDeAntesAsync(
            fluxo,
            CodigoOcorrencia.RessincronizacaoSemSombra,
            $"A troca da sombra não deu certo: o fluxo {fluxo} baixa de novo por cima do espelho",
            new System.Text.Json.Nodes.JsonObject { ["fluxo"] = fluxo, ["erro"] = motivo },
            ct);
        return new ResultadoSombra(DesfechoSombra.Desistida, 0);
    }

    /// <summary>O caminho de antes da 0.17.0 (F3-B71: a marca atendida, cursor 0, o upsert por cima) e a ocorrência.</summary>
    private async Task CaminhoDeAntesAsync(string fluxo, CodigoOcorrencia codigo, string mensagem, System.Text.Json.Nodes.JsonObject detalhes, CancellationToken ct)
    {
        await aplicador.AtenderRessincronizacaoAsync(fluxo, ct);
        await using var db = fabrica.CreateDbContext();
        db.LogLocal.Add(Ocorrencias.Nova(relogio.Agora, NiveisOcorrencia.Aviso, codigo, mensagem, detalhes));
        await db.SaveChangesAsync(ct);
    }

    private static long? EspacoLivrePadrao(string pasta)
    {
        try
        {
            return new DriveInfo(Path.GetPathRoot(Path.GetFullPath(pasta)) ?? pasta).AvailableFreeSpace;
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException or ArgumentException)
        {
            return null;
        }
    }
}
