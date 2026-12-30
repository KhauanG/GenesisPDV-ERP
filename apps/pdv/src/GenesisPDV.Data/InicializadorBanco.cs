using GenesisPDV.Data.Entidades;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;

namespace GenesisPDV.Data;

public sealed class BancoCorrompidoException(string mensagem, Exception? interna = null) : Exception(mensagem, interna);

/// <summary>
/// O banco tem migrações que este executável não conhece (implantação I3): uma versão mais nova do GenesisPDV já o
/// atualizou e alguém instalou uma mais antiga por cima. Abrir assim faria o app antigo gravar num esquema que ele não
/// conhece; o banco fica intocado até voltar a versão nova.
/// </summary>
public sealed class BancoDeVersaoMaisNovaException(IReadOnlyList<string> desconhecidas)
    : Exception($"Banco local atualizado por uma versão mais nova do GenesisPDV (migrações desconhecidas: {string.Join(", ", desconhecidas)}).")
{
    public IReadOnlyList<string> MigracoesDesconhecidas { get; } = desconhecidas;
}

/// <summary>
/// Uma migração do banco local falhou na abertura da versão nova (F3-B52c; PDV 32.5, 32.6; D240): o
/// <see cref="InicializadorBanco"/> já devolveu o banco pela cópia <c>antes-migracao</c> que ele mesmo tinha acabado de
/// fazer (<see cref="BancoDevolvido"/>), e a versão anterior do GenesisPDV o abre como estava. A falha acontece antes do
/// login, então nenhuma venda se perde; abrir de novo a versão nova tenta outra vez, com a mesma volta.
/// </summary>
/// <param name="pendentes">As migrações que a versão nova tentou aplicar.</param>
/// <param name="copia">A cópia <c>antes-migracao</c> (fica na pasta de backup).</param>
/// <param name="bancoDevolvido">Falso só quando a própria volta falhou (<paramref name="falhaVolta"/>): o suporte restaura a cópia.</param>
public sealed class MigracaoBancoFalhouException(
    IReadOnlyList<string> pendentes, string copia, bool bancoDevolvido, Exception erroMigracao, Exception? falhaVolta = null)
    : Exception(
        $"Migração do banco local falhou ({string.Join(", ", pendentes)}): {erroMigracao.Message}. " +
        (bancoDevolvido
            ? $"O banco foi devolvido pela cópia {Path.GetFileName(copia)}."
            : $"A volta pela cópia {copia} também falhou: {falhaVolta?.Message}"),
        erroMigracao)
{
    public IReadOnlyList<string> MigracoesPendentes { get; } = pendentes;

    public string Copia { get; } = copia;

    public bool BancoDevolvido { get; } = bancoDevolvido;

    public Exception? FalhaVolta { get; } = falhaVolta;
}

/// <param name="IndiceBusca">
/// A conferência do índice da pesquisa F2 (F2-B36; <see cref="Repositorios.IndiceBuscaProdutos"/>); nula se ela falhou (o
/// erro em <paramref name="ErroIndiceBusca"/>: a pesquisa usa a busca em memória e o caixa abre do mesmo jeito).
/// </param>
/// <param name="IndiceDescartado">O <c>integrity_check</c> acusou só a FTS5 da pesquisa, que foi descartada e refeita.</param>
public sealed record ResultadoInicializacao(
    bool BancoNovo,
    IReadOnlyList<string> MigracoesAplicadas,
    string? ArquivoBackup,
    Repositorios.ResultadoIndiceBusca? IndiceBusca = null,
    string? ErroIndiceBusca = null,
    bool IndiceDescartado = false);

/// <summary>
/// Abertura do banco local na inicialização (PDV 4.2, 32.2, 32.5): confere a integridade, apaga o marcador de
/// encerramento limpo (<c>encerramento.json</c>, <see cref="Backup.MarcadorEncerramento"/>: daqui em diante o app rodou
/// depois do backup de saída), faz backup antes de qualquer migração pendente (pela API de backup online do SQLite),
/// aplica as migrações e cria as linhas únicas. Com a integridade falha o marcador fica: a restauração automática do
/// backup de saída o confere (SYNC 22.1). Um banco com migrações que este executável não conhece (versão mais antiga
/// instalada por cima da nova) não é aberto (<see cref="BancoDeVersaoMaisNovaException"/>; I3). Por fim confere o índice
/// da pesquisa F2 (F2-B36): a primeira abertura depois da migração o preenche com o espelho; a falha dele nunca impede a
/// abertura. A FTS5 corrompida (só ela no <c>integrity_check</c>) é descartada e refeita, sem bloquear o caixa. A migração
/// que falha (F3-B52c; D240) devolve o banco pela cópia <c>antes-migracao</c> e lança
/// <see cref="MigracaoBancoFalhouException"/>: o caixa manda reinstalar a versão anterior, sem perder nada.
/// </summary>
public static class InicializadorBanco
{
    public static async Task<ResultadoInicializacao> InicializarAsync(
        FabricaPdvDb fabrica,
        string pastaBackup,
        DateTimeOffset agora,
        CancellationToken ct = default,
        string? pastaMarcadorEncerramento = null)
    {
        var arquivo = fabrica.CaminhoBanco;
        Directory.CreateDirectory(Path.GetDirectoryName(Path.GetFullPath(arquivo))!);
        var existia = File.Exists(arquivo) && new FileInfo(arquivo).Length > 0;

        await using var db = fabrica.CreateDbContext();
        var indiceDescartado = false;
        if (existia)
        {
            // Só lê: o descarte da FTS5 corrompida espera a conferência das migrações abaixo.
            var soOIndiceCorrompido = await VerificarIntegridadeAsync(db, ct);
            // Antes de apagar o marcador, de descartar o índice e de migrar: o banco de uma versão mais nova fica
            // exatamente como estava.
            var conhecidas = db.Database.GetMigrations().ToHashSet(StringComparer.Ordinal);
            var desconhecidas = (await db.Database.GetAppliedMigrationsAsync(ct)).Where(m => !conhecidas.Contains(m)).ToList();
            if (desconhecidas.Count > 0)
            {
                throw new BancoDeVersaoMaisNovaException(desconhecidas);
            }

            if (soOIndiceCorrompido)
            {
                await DescartarIndiceCorrompidoAsync(db, agora, ct);
                indiceDescartado = true;
            }
        }

        if (pastaMarcadorEncerramento is not null)
        {
            Backup.MarcadorEncerramento.Apagar(pastaMarcadorEncerramento);
        }

        var pendentes = (await db.Database.GetPendingMigrationsAsync(ct)).ToList();
        if (existia)
        {
            // A ressincronização em sombra (F3-B68; SYNC 6.11) interrompida: as `__novo` de uma troca que não chegou ao
            // commit saem, as `__velho` de uma troca concluída saem (ninguém vende ainda) e os índices voltam ao nome do
            // modelo EF, antes do backup e das migrações (uma migração acha o índice pelo nome). Com migração pendente, a
            // sombra também sai (as tabelas dela são do esquema de antes) e recomeça do zero; sem, é retomada pelo ciclo.
            try
            {
                await Manutencao.SombraRessincronizacao.ArrumarNaAberturaAsync(arquivo, pendentes.Count > 0, ct);
            }
            catch (Exception e) when (e is SqliteException or IOException or UnauthorizedAccessException or InvalidOperationException)
            {
                // Opcional: o ciclo de pull tenta a limpeza de novo, e as `__novo` e `__velho` não atrapalham o caixa (nada as
                // lê). O arquivo da sombra preso por outro programa (antivírus, indexador: IOException ou acesso negado) fica
                // para trás: com a migração, a assinatura do esquema muda e o ciclo o descarta; um DDL fora da forma esperada
                // (InvalidOperationException) também não impede o caixa de abrir.
            }
        }

        string? backup = null;
        if (existia && pendentes.Count > 0)
        {
            backup = FazerBackup(fabrica, pastaBackup, agora, Backup.MotivosBackup.AntesMigracao);
        }

        try
        {
            await db.Database.MigrateAsync(ct);
        }
        catch (Exception e) when (backup is not null && e is not OperationCanceledException)
        {
            // F3-B52c (D240): a migração que falha não deixa o caixa num banco pela metade. Fecha as conexões e devolve o
            // banco pela cópia que acabou de ser feita; a versão anterior o abre, e esta tenta de novo na próxima abertura.
            await db.Database.CloseConnectionAsync();
            await db.DisposeAsync();
            SqliteConnection.ClearAllPools();
            try
            {
                DevolverBancoDaCopia(arquivo, backup);
            }
            catch (Exception v) when (v is IOException or UnauthorizedAccessException or SqliteException or BancoCorrompidoException)
            {
                throw new MigracaoBancoFalhouException(pendentes, backup, bancoDevolvido: false, e, v);
            }

            throw new MigracaoBancoFalhouException(pendentes, backup, bancoDevolvido: true, e);
        }

        await CriarLinhasUnicasAsync(db, agora, ct);
        // .deb com mais de uma conta no grupo (I3): o SQLite criou o banco com 0644; a próxima conta precisa escrever.
        PermissoesGrupo.LiberarParaOGrupo(arquivo);
        Repositorios.ResultadoIndiceBusca? indice = null;
        string? erroIndice = null;
        try
        {
            indice = await Repositorios.IndiceBuscaProdutos.GarantirAsync(fabrica.StringConexao, agora, ct);
        }
        catch (Exception e) when (e is not OperationCanceledException)
        {
            // A pesquisa cai na busca em memória (a marca pendente fica, quando chegou a ser gravada).
            erroIndice = e.Message;
        }

        return new ResultadoInicializacao(!existia, pendentes, backup, indice, erroIndice, indiceDescartado);
    }

    /// <summary>
    /// Devolve o banco <paramref name="arquivo"/> pela cópia <paramref name="copia"/> (F3-B52c; D240): a cópia vai para um
    /// temporário na pasta do banco, conferido (<c>integrity_check</c>) antes de qualquer troca, e só então substitui o
    /// arquivo, com o <c>-wal</c> e o <c>-shm</c> do banco antigo apagados antes (o conteúdo deles é o da migração que
    /// falhou). Quem chama já fechou as conexões. A cópia que não confere lança <see cref="BancoCorrompidoException"/> sem
    /// tocar no banco. A cópia fica onde estava.
    /// </summary>
    public static void DevolverBancoDaCopia(string arquivo, string copia)
    {
        var pasta = Path.GetDirectoryName(Path.GetFullPath(arquivo))!;
        var temporario = Path.Combine(pasta, $".voltando-{Guid.NewGuid():N}.db");
        try
        {
            File.Copy(copia, temporario);
            using (var c = new SqliteConnection(new SqliteConnectionStringBuilder { DataSource = temporario, Pooling = false }.ToString()))
            {
                c.Open();
                using var cmd = c.CreateCommand();
                cmd.CommandText = "PRAGMA integrity_check(1);";
                var resposta = cmd.ExecuteScalar() as string;
                if (!string.Equals(resposta, "ok", StringComparison.OrdinalIgnoreCase))
                {
                    throw new BancoCorrompidoException($"A cópia {Path.GetFileName(copia)} não passou na verificação de integridade: {resposta}");
                }
            }

            SqliteConnection.ClearAllPools();
            foreach (var sufixo in new[] { "-wal", "-shm" })
            {
                if (File.Exists(arquivo + sufixo))
                {
                    File.Delete(arquivo + sufixo);
                }
            }

            File.Move(temporario, arquivo, overwrite: true);
            PermissoesGrupo.LiberarParaOGrupo(arquivo);
        }
        finally
        {
            foreach (var sobra in new[] { temporario, temporario + "-wal", temporario + "-shm" })
            {
                if (File.Exists(sobra))
                {
                    File.Delete(sobra);
                }
            }
        }
    }

    /// <summary>Cópia consistente do banco em uso (API de backup online do SQLite).</summary>
    public static string FazerBackup(FabricaPdvDb fabrica, string pastaBackup, DateTimeOffset agora, string motivo)
    {
        Directory.CreateDirectory(pastaBackup);
        var destino = Path.Combine(pastaBackup, Backup.BackupLocal.NomeArquivo(agora, motivo));
        using var origem = new SqliteConnection(fabrica.StringConexao);
        origem.Open();
        using var copia = new SqliteConnection(new SqliteConnectionStringBuilder { DataSource = destino, Pooling = false }.ToString());
        copia.Open();
        origem.BackupDatabase(copia);
        PermissoesGrupo.LiberarParaOGrupo(destino);
        return destino;
    }

    /// <summary>
    /// <c>PRAGMA integrity_check</c>, só lendo: falha em qualquer objeto lança <see cref="BancoCorrompidoException"/>; com
    /// problema só na FTS5 da pesquisa (<see cref="Repositorios.IndiceBuscaProdutos"/>, derivada do espelho) devolve
    /// verdadeiro, e quem chama a descarta (<see cref="DescartarIndiceCorrompidoAsync"/>) depois de conferir as migrações.
    /// </summary>
    private static async Task<bool> VerificarIntegridadeAsync(PdvDbContext db, CancellationToken ct)
    {
        try
        {
            var conexao = (SqliteConnection)db.Database.GetDbConnection();
            await db.Database.OpenConnectionAsync(ct);
            var problemas = await ProblemasIntegridadeAsync(conexao, ct);
            if (Repositorios.IndiceBuscaProdutos.SoOIndiceCorrompido(problemas))
            {
                return true;
            }

            if (problemas.Count > 0)
            {
                throw new BancoCorrompidoException($"Banco local com falha de integridade: {problemas[0]}");
            }

            return false;
        }
        catch (SqliteException e)
        {
            throw new BancoCorrompidoException("Banco local ilegível ou corrompido.", e);
        }
        finally
        {
            await db.Database.CloseConnectionAsync();
        }
    }

    /// <summary>Descarta a FTS5 corrompida (marca a reconstrução) e confere a integridade de novo.</summary>
    private static async Task DescartarIndiceCorrompidoAsync(PdvDbContext db, DateTimeOffset agora, CancellationToken ct)
    {
        try
        {
            var conexao = (SqliteConnection)db.Database.GetDbConnection();
            await db.Database.OpenConnectionAsync(ct);
            await Repositorios.IndiceBuscaProdutos.DescartarAsync(conexao, agora, ct);
            var problemas = await ProblemasIntegridadeAsync(conexao, ct);
            if (problemas.Count > 0)
            {
                throw new BancoCorrompidoException($"Banco local com falha de integridade: {problemas[0]}");
            }
        }
        catch (SqliteException e)
        {
            throw new BancoCorrompidoException("Banco local ilegível ou corrompido.", e);
        }
        finally
        {
            await db.Database.CloseConnectionAsync();
        }
    }

    /// <summary>As linhas do <c>integrity_check</c> (até 100); vazia = íntegro.</summary>
    private static async Task<List<string>> ProblemasIntegridadeAsync(SqliteConnection conexao, CancellationToken ct)
    {
        await using var cmd = conexao.CreateCommand();
        cmd.CommandText = "PRAGMA integrity_check(100);";
        var linhas = new List<string>();
        await using var leitor = await cmd.ExecuteReaderAsync(ct);
        while (await leitor.ReadAsync(ct))
        {
            linhas.Add(leitor.IsDBNull(0) ? string.Empty : leitor.GetString(0));
        }

        if (linhas is [var unica] && string.Equals(unica, "ok", StringComparison.OrdinalIgnoreCase))
        {
            return [];
        }

        return linhas.Count == 0 ? ["sem resposta do integrity_check"] : linhas;
    }

    private static async Task CriarLinhasUnicasAsync(PdvDbContext db, DateTimeOffset agora, CancellationToken ct)
    {
        if (!await db.EstadoConexao.AnyAsync(ct))
        {
            db.EstadoConexao.Add(new EstadoConexao { Online = false, OfflineDesde = agora });
        }

        if (!await db.EstadoOperacao.AnyAsync(ct))
        {
            db.EstadoOperacao.Add(new EstadoOperacao { AtualizadoEm = agora });
        }

        var identidade = await db.IdentidadeTerminal.FirstOrDefaultAsync(ct);
        if (identidade is not null)
        {
            identidade.VersaoSchemaLocal = (await db.Database.GetAppliedMigrationsAsync(ct)).Count();
        }

        await db.SaveChangesAsync(ct);
    }
}
