using System.Diagnostics;
using System.Globalization;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using GenesisPDV.Data.Convencoes;
using GenesisPDV.Data.Repositorios;
using Microsoft.Data.Sqlite;

namespace GenesisPDV.Data.Manutencao;

/// <summary>A sombra em andamento (a linha única de <c>sombra_controle</c> do <c>pdv_ressinc.db</c>).</summary>
/// <param name="Fluxo">O fluxo baixado de novo.</param>
/// <param name="Cursor">Até onde a sombra já baixou (o cursor do pull dela).</param>
/// <param name="Assinatura">As migrações do banco principal quando a sombra nasceu: outra = esquema mudou, a sombra é descartada.</param>
/// <param name="IniciadaEm">Quando a sombra nasceu.</param>
/// <param name="Linhas">Alterações recebidas pela sombra.</param>
/// <param name="Paginas">Páginas recebidas pela sombra.</param>
/// <param name="FalhasTroca">Trocas desta sombra que falharam no banco local (o ciclo desiste dela depois de algumas).</param>
public sealed record EstadoSombra(string Fluxo, long Cursor, string Assinatura, DateTimeOffset IniciadaEm, long Linhas, long Paginas, int FalhasTroca = 0);

/// <summary>O resultado da troca do espelho do fluxo pela sombra.</summary>
/// <param name="Fluxo">O fluxo trocado.</param>
/// <param name="Cursor">O cursor do fluxo depois da troca (o final da sombra).</param>
/// <param name="Tabelas">Tabelas trocadas.</param>
/// <param name="Linhas">Linhas copiadas da sombra.</param>
/// <param name="Removidas">Linhas do espelho de antes que não voltaram (saíram do filtro sem exclusão) e não eram preservadas.</param>
/// <param name="Preservadas">Linhas do espelho de antes mantidas como estavam (criadas aqui ou com evento local pendente).</param>
/// <param name="Adiadas">Versões da sombra dessas linhas guardadas em <c>alteracoes_adiadas</c>.</param>
/// <param name="Copia">Tempo da cópia em lotes e dos índices (fora de transação longa).</param>
/// <param name="Troca">Tempo da transação curta da troca (a única que segura a escrita do banco por mais de um lote).</param>
/// <param name="Renomeadas">Tabelas trocadas por renomeação (as grandes); as outras foram regravadas na própria transação.</param>
/// <param name="Marcadas">
/// Linhas preservadas com a versão da nuvem de antes de um backup (acima do cursor da sombra: a nuvem foi restaurada) que
/// ganharam a marca <c>-cursor</c> do F3-B71 (só nas tabelas com adiamento).
/// </param>
public sealed record ResultadoTroca(
    string Fluxo, long Cursor, int Tabelas, long Linhas, long Removidas, long Preservadas, long Adiadas, TimeSpan Copia, TimeSpan Troca, int Renomeadas = 0,
    long Marcadas = 0);

/// <summary>O resultado da limpeza depois da troca.</summary>
/// <param name="TabelasDescartadas">Tabelas <c>&lt;tabela&gt;__velho</c> descartadas.</param>
/// <param name="IndicesRenomeados">Índices (e gatilhos) que voltaram ao nome do modelo EF.</param>
/// <param name="Pendente">Ainda há <c>__velho</c> para descartar (o caixa estava com venda em curso).</param>
public sealed record ResultadoLimpeza(int TabelasDescartadas, int IndicesRenomeados, bool Pendente);

/// <summary>A sombra não serve mais (o esquema do banco mudou desde que ela nasceu): quem chama a descarta e recomeça.</summary>
public sealed class SombraDesatualizadaException(string mensagem) : InvalidOperationException(mensagem);

/// <summary>
/// Ressincronização em sombra (F3-B68; SYNC 6.11; MD 6.4 regra 4; README do PDV › decisão 149): o fluxo é baixado de novo
/// do cursor 0 para o arquivo <see cref="NomeArquivo"/>, ao lado do <c>pdv.db</c> e com as mesmas tabelas do fluxo, enquanto
/// o caixa vende com o espelho de sempre; concluída a sombra, a troca é <b>por renomeação</b>, nunca por
/// <c>delete</c> + <c>insert</c> de centenas de milhares de linhas numa transação só. Os passos:
/// <list type="number">
/// <item>Para cada tabela do fluxo, <c>&lt;tabela&gt;__novo</c> no banco principal com o mesmo <c>create table</c>, e a cópia
/// das colunas não geradas da sombra em lotes de <see cref="Lote"/> linhas, cada lote numa transação curta; os índices e os
/// gatilhos da tabela no fim da cópia, com o sufixo de geração (<c>_g&lt;n&gt;</c>: nomes de índice são únicos no arquivo).</item>
/// <item>Numa transação curta, com <c>legacy_alter_table = ON</c> e <c>foreign_keys = OFF</c> na conexão (o SQLite não
/// reescreve as referências das outras tabelas para <c>__velho</c>): as <b>linhas preservadas</b> de cada tabela — por
/// regra, não por lista: <c>criado_localmente = 1</c> ou evento local pendente (<see cref="PendenciasLocais"/>: nas tabelas
/// com adiamento pelo agregado da linha, nas outras pelo próprio <c>id</c>) e, entre as que não voltaram na sombra, as
/// seguras das purgas (a pessoa com venda local em curso ou evento de venda a subir, com as filhas; o vale num pagamento
/// de venda em curso; <see cref="CondicaoPreservada"/>) — vão como estão para a <c>__novo</c>, e a versão da sombra delas,
/// se mais nova, para a <c>alteracoes_adiadas</c> (já existe desde o F3-B46; aplicada quando o evento subir ou for
/// descartado). Com a nuvem restaurada (a linha preservada com versão acima do cursor da sombra), nas tabelas com adiamento
/// a linha ganha a marca <c>-cursor</c> do F3-B71 e a versão da sombra vai para a adiada mesmo menor (a adiada de antes do
/// backup, acima do cursor, sai). Depois, nas tabelas grandes (mais de <see cref="LimiteRegravacao"/> linhas, antes ou
/// depois), <c>&lt;tabela&gt; → &lt;tabela&gt;__velho</c> e <c>__novo → &lt;tabela&gt;</c>; as pequenas são regravadas da
/// <c>__novo</c> na própria transação (cada <c>alter table</c> relê o esquema inteiro, ~6 ms: renomear as 25 tabelas do
/// <c>catalogo</c> levaria 300 ms, regravar as pequenas leva menos de 1 ms cada), e a <c>__novo</c> delas sai depois do
/// commit. O cursor do fluxo = o final da sombra, a marca <c>ressincronizar</c> e o erro limpos, a reconstrução da pesquisa F2
/// marcada (no <c>catalogo</c>) e a ocorrência <see cref="CodigoOcorrencia.Ressincronizacao"/>. Dezenas de milissegundos.</item>
/// <item>A sombra é apagada. Mais tarde, com o caixa livre (sem venda em andamento ou em pagamento), as
/// <c>__velho</c> são descartadas e os índices voltam ao nome do modelo EF (<see cref="LimparAsync"/>): senão uma
/// migração EF futura que mexa no índice não o acharia.</item>
/// </list>
/// Uma queda em qualquer passo é segura: antes do commit da troca o espelho de antes continua em uso, e as <c>__novo</c>
/// são descartadas na próxima tentativa (e na abertura); depois dele, só falta a limpeza. A sombra conta as trocas que
/// falharam (<c>falhas_troca</c>, <see cref="RegistrarFalhaTrocaAsync"/>): quem chama desiste dela depois de um limite, e
/// o disco cheio no meio da cópia descarta a sombra na hora (nunca a cópia repetida em todo ciclo). A troca nunca toca
/// <c>eventos_saida</c>, as tabelas de movimento, <c>sequencias_locais</c> nem as tabelas só locais
/// (<c>pessoas_locais</c>, <c>vendas_suspensas_locais</c>, <c>itens_venda_gelados</c>…): só as tabelas espelho do fluxo.
/// </summary>
public static partial class SombraRessincronizacao
{
    /// <summary>O arquivo da sombra, na pasta do <c>pdv.db</c> (fora do backup, que copia só o banco).</summary>
    public const string NomeArquivo = "pdv_ressinc.db";

    /// <summary>Linhas por transação na cópia da sombra para a <c>__novo</c> (SYNC 6.11: ~50–100 ms cada).</summary>
    public const int Lote = 5000;

    /// <summary>
    /// Até quantas linhas (no espelho de antes e na sombra) a tabela é regravada na transação da troca em vez de renomeada:
    /// uma página do pull, que se grava em poucos milissegundos.
    /// </summary>
    public const int LimiteRegravacao = 2000;

    public const string SufixoNovo = "__novo";

    public const string SufixoVelho = "__velho";

    /// <summary>Folga somada ao espaço estimado da sombra e da cópia (o WAL, os índices e o que o SQLite reserva).</summary>
    public const long FolgaBytes = 64L * 1024 * 1024;

    private const string Controle = "sombra_controle";

    /// <summary>Os PRAGMAs da conexão da cópia e da troca: os do PDV sem as chaves estrangeiras, e o ALTER antigo.</summary>
    private const string PragmasTroca =
        "PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=OFF; PRAGMA busy_timeout=5000; PRAGMA legacy_alter_table=ON;";

    /// <summary>Os PRAGMAs da sombra: WAL com <c>synchronous=NORMAL</c> (a queda perde no máximo a última página, que desce de novo).</summary>
    private const string PragmasSombra = "PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA foreign_keys=OFF; PRAGMA busy_timeout=5000;";

    /// <summary>O arquivo da sombra do banco <paramref name="arquivoBanco"/>.</summary>
    public static string Caminho(string arquivoBanco) =>
        Path.Combine(Path.GetDirectoryName(Path.GetFullPath(arquivoBanco)) ?? ".", NomeArquivo);

    /// <summary>A conexão da sombra (sem pool: o arquivo é apagado no fim, e no Windows o pool o deixaria aberto).</summary>
    public static string StringConexaoSombra(string arquivoBanco) => new SqliteConnectionStringBuilder
    {
        DataSource = Caminho(arquivoBanco),
        Mode = SqliteOpenMode.ReadWrite,
        ForeignKeys = false,
        Pooling = false,
    }.ToString();

    /// <summary>Os PRAGMAs de cada conexão à sombra (quem grava páginas nela os aplica ao abrir).</summary>
    public static string Pragmas => PragmasSombra;

    /// <summary>As tabelas espelho do fluxo (<see cref="EsquemaNuvem"/>) que existem no banco, em ordem de nome.</summary>
    public static async Task<IReadOnlyList<TabelaEsquema>> TabelasDoFluxoAsync(SqliteConnection conexao, string fluxo, CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(conexao);
        var existentes = await NomesAsync(conexao, "main", "table", ct);
        return [.. EsquemaNuvem.Tabelas
            .Where(t => t is { Papel: PapelTabela.Espelho } && t.Fluxo == fluxo && existentes.Contains(t.Nome))
            .OrderBy(t => t.Nome, StringComparer.Ordinal)];
    }

    /// <summary>
    /// A assinatura do esquema do banco: as migrações EF aplicadas. Uma migração entre o nascimento da sombra e a troca
    /// (o caixa atualizado no meio) descarta a sombra, porque as tabelas dela foram criadas com o esquema de antes.
    /// </summary>
    public static async Task<string> AssinaturaAsync(SqliteConnection conexao, CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(conexao);
        await using var cmd = conexao.CreateCommand();
        cmd.CommandText = "select count(*) || ':' || coalesce(max(\"MigrationId\"), '') from main.__ef_migracoes";
        return (string)(await cmd.ExecuteScalarAsync(ct))!;
    }

    /// <summary>
    /// O espaço que a sombra e a cópia para a <c>__novo</c> precisam: duas vezes o que as tabelas do fluxo e os índices
    /// delas ocupam no banco (pela tabela virtual <c>dbstat</c>; sem ela, como no SQLite que o PDV leva, pela estimativa
    /// das linhas, limitada ao arquivo inteiro), mais a <see cref="FolgaBytes"/>. O que cresce fora do fluxo (as vendas, o
    /// log) não pesa.
    /// </summary>
    public static async Task<long> EspacoNecessarioAsync(string arquivoBanco, string fluxo, CancellationToken ct = default)
    {
        await using var conexao = await AbrirBancoAsync(arquivoBanco, ct);
        var tabelas = await TabelasDoFluxoAsync(conexao, fluxo, ct);
        long ocupado;
        try
        {
            await using var cmd = conexao.CreateCommand();
            var nomes = string.Join(", ", tabelas.Select((_, i) => $"$t{i}"));
            cmd.CommandText = tabelas.Count == 0
                ? "select 0"
                : $"select coalesce(sum(pgsize), 0) from dbstat where name in (select name from main.sqlite_master where tbl_name in ({nomes}))";
            for (var i = 0; i < tabelas.Count; i++)
            {
                cmd.Parameters.AddWithValue($"$t{i}", tabelas[i].Nome);
            }

            ocupado = Convert.ToInt64(await cmd.ExecuteScalarAsync(ct), CultureInfo.InvariantCulture);
        }
        catch (SqliteException)
        {
            // O SQLite sem a `dbstat` (o e_sqlite3 que o PDV leva não a compila): pelas linhas, nunca mais que o banco inteiro
            // (pelas páginas, não pelo tamanho do arquivo: no WAL, o que não passou pelo checkpoint fica no `-wal`).
            var banco = await ContarAsync(conexao, null, "select page_count * page_size from pragma_page_count(), pragma_page_size()", ct);
            ocupado = Math.Min(await EstimarPelasLinhasAsync(conexao, tabelas, ct), banco);
        }

        return (2 * ocupado) + FolgaBytes;
    }

    /// <summary>
    /// O que as tabelas e os índices ocupam, por cima, sem a <c>dbstat</c>: os bytes de cada linha (o tamanho de cada valor,
    /// mais o cabeçalho do registro) vezes um mais o número de índices da tabela (a entrada de um índice nunca passa da
    /// linha), mais metade pelas páginas que não ficam cheias. Uma leitura de cada tabela do fluxo, uma vez por sombra.
    /// </summary>
    private static async Task<long> EstimarPelasLinhasAsync(SqliteConnection conexao, IReadOnlyList<TabelaEsquema> tabelas, CancellationToken ct)
    {
        long total = 0;
        foreach (var tabela in tabelas)
        {
            var colunas = await ColunasAsync(conexao, "main", tabela.Nome, ct);
            var indices = await ContarAsync(conexao, null,
                $"select count(*) from main.sqlite_master where type = 'index' and tbl_name = '{tabela.Nome.Replace("'", "''", StringComparison.Ordinal)}'", ct);
            var bytes = string.Join(" + ", colunas.Select(c => $"coalesce(length(cast({Id(c)} as blob)), 0)"));
            var dados = await ContarAsync(conexao, null,
                $"select coalesce(sum({bytes} + {8 + colunas.Count}), 0) from main.{Id(tabela.Nome)}", ct);
            total += dados * (1 + indices) * 3 / 2;
        }

        return total;
    }

    /// <summary>A sombra que existe, ou nula (sem o arquivo, ou ilegível: quem chama a descarta e recomeça).</summary>
    public static async Task<EstadoSombra?> LerAsync(string arquivoBanco, CancellationToken ct = default)
    {
        var caminho = Caminho(arquivoBanco);
        if (!File.Exists(caminho))
        {
            return null;
        }

        try
        {
            await using var conexao = new SqliteConnection(StringConexaoSombra(arquivoBanco));
            await conexao.OpenAsync(ct);
            await using var cmd = conexao.CreateCommand();
            cmd.CommandText = $"select fluxo, cursor, assinatura, iniciada_em, linhas, paginas, falhas_troca from {Controle}";
            await using var leitor = await cmd.ExecuteReaderAsync(ct);
            if (!await leitor.ReadAsync(ct))
            {
                return null;
            }

            return new EstadoSombra(
                leitor.GetString(0), leitor.GetInt64(1), leitor.GetString(2), DataHoraUtcTexto.Ler(leitor.GetString(3)), leitor.GetInt64(4), leitor.GetInt64(5),
                leitor.GetInt32(6));
        }
        catch (SqliteException)
        {
            return null;
        }
    }

    /// <summary>
    /// Cria a sombra do <paramref name="fluxo"/> (a de antes, de qualquer fluxo, é apagada): as tabelas do fluxo com o
    /// mesmo <c>create table</c> e os mesmos índices do banco principal (o <c>on conflict</c> do pull precisa da chave), sem
    /// os gatilhos, e a linha de controle com o cursor 0.
    /// </summary>
    public static async Task<EstadoSombra> CriarAsync(string arquivoBanco, string fluxo, DateTimeOffset agora, CancellationToken ct = default)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(fluxo);
        Descartar(arquivoBanco);
        List<(string Tipo, string Nome, string Tabela, string Sql)> ddl;
        string assinatura;
        await using (var principal = await AbrirBancoAsync(arquivoBanco, ct))
        {
            var tabelas = await TabelasDoFluxoAsync(principal, fluxo, ct);
            ddl = [.. (await DdlAsync(principal, tabelas, ct)).Where(d => d.Tipo is "table" or "index")];
            assinatura = await AssinaturaAsync(principal, ct);
        }

        var criar = new SqliteConnectionStringBuilder(StringConexaoSombra(arquivoBanco)) { Mode = SqliteOpenMode.ReadWriteCreate }.ToString();
        await using var sombra = new SqliteConnection(criar);
        await sombra.OpenAsync(ct);
        await ExecutarAsync(sombra, null, PragmasSombra, ct);
        await using var tx = (SqliteTransaction)await sombra.BeginTransactionAsync(ct);
        await ExecutarAsync(sombra, tx, $"""
            create table {Controle} (
                fluxo text not null, cursor integer not null, assinatura text not null, iniciada_em text not null,
                linhas integer not null, paginas integer not null, falhas_troca integer not null default 0)
            """, ct);
        foreach (var (_, _, _, sql) in ddl)
        {
            await ExecutarAsync(sombra, tx, sql, ct);
        }

        await using (var cmd = sombra.CreateCommand())
        {
            cmd.Transaction = tx;
            cmd.CommandText = $"insert into {Controle} (fluxo, cursor, assinatura, iniciada_em, linhas, paginas) values ($fluxo, 0, $assinatura, $agora, 0, 0)";
            cmd.Parameters.AddWithValue("$fluxo", fluxo);
            cmd.Parameters.AddWithValue("$assinatura", assinatura);
            cmd.Parameters.AddWithValue("$agora", DataHoraUtcTexto.Formatar(agora));
            await cmd.ExecuteNonQueryAsync(ct);
        }

        await tx.CommitAsync(ct);
        return new EstadoSombra(fluxo, 0, assinatura, agora, 0, 0);
    }

    /// <summary>Na transação da página gravada na sombra: o cursor dela e as contagens.</summary>
    public static async Task GravarPaginaAsync(SqliteConnection sombra, SqliteTransaction tx, long cursor, long linhas, CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(sombra);
        await using var cmd = sombra.CreateCommand();
        cmd.Transaction = tx;
        cmd.CommandText = $"update {Controle} set cursor = $cursor, linhas = linhas + $linhas, paginas = paginas + 1";
        cmd.Parameters.AddWithValue("$cursor", cursor);
        cmd.Parameters.AddWithValue("$linhas", linhas);
        await cmd.ExecuteNonQueryAsync(ct);
    }

    /// <summary>
    /// Conta mais uma troca da sombra que falhou no banco local (a sombra fica para a próxima tentativa) e devolve quantas
    /// já falharam; nulo sem a sombra (ou ilegível).
    /// </summary>
    public static async Task<int?> RegistrarFalhaTrocaAsync(string arquivoBanco, CancellationToken ct = default)
    {
        if (!File.Exists(Caminho(arquivoBanco)))
        {
            return null;
        }

        try
        {
            await using var conexao = new SqliteConnection(StringConexaoSombra(arquivoBanco));
            await conexao.OpenAsync(ct);
            await ExecutarAsync(conexao, null, PragmasSombra, ct);
            await using var cmd = conexao.CreateCommand();
            cmd.CommandText = $"update {Controle} set falhas_troca = falhas_troca + 1 returning falhas_troca";
            return await cmd.ExecuteScalarAsync(ct) is long falhas ? (int)falhas : null;
        }
        catch (SqliteException)
        {
            return null;
        }
    }

    /// <summary>Apaga a sombra (o arquivo, o <c>-wal</c> e o <c>-shm</c>); devolve se havia alguma.</summary>
    public static bool Descartar(string arquivoBanco)
    {
        var caminho = Caminho(arquivoBanco);
        var havia = false;
        foreach (var arquivo in new[] { caminho, $"{caminho}-wal", $"{caminho}-shm", $"{caminho}-journal" })
        {
            if (File.Exists(arquivo))
            {
                File.Delete(arquivo);
                havia = true;
            }
        }

        return havia;
    }

    /// <summary>
    /// Troca o espelho do fluxo pela sombra concluída (os passos 2 e 3 do resumo da classe). Lança
    /// <see cref="SombraDesatualizadaException"/> se o esquema mudou desde que a sombra nasceu; qualquer falha antes do
    /// commit descarta as <c>__novo</c> e deixa o espelho de antes em uso, e a sombra fica para a próxima tentativa.
    /// <paramref name="aoPasso"/> é dos testes: chamado depois de cada lote (<c>copia:&lt;tabela&gt;</c>), dos índices de cada
    /// tabela (<c>indices:&lt;tabela&gt;</c>), antes da transação (<c>antes-da-troca</c>), dentro dela antes do commit
    /// (<c>na-troca</c>) e depois do commit (<c>depois-da-troca</c>); <paramref name="limiteRegravacao"/> também (0: renomeia
    /// toda tabela com linhas).
    /// </summary>
    public static async Task<ResultadoTroca> TrocarAsync(
        string arquivoBanco, DateTimeOffset agora, Func<string, Task>? aoPasso = null, int limiteRegravacao = LimiteRegravacao, CancellationToken ct = default)
    {
        var estado = await LerAsync(arquivoBanco, ct) ?? throw new InvalidOperationException("Não há sombra para trocar.");
        var copia = Stopwatch.StartNew();
        ResultadoTroca resultado;
        await using (var conexao = await AbrirBancoAsync(arquivoBanco, ct))
        {
            if (await AssinaturaAsync(conexao, ct) != estado.Assinatura)
            {
                throw new SombraDesatualizadaException("O banco do caixa mudou de esquema desde que a sombra começou.");
            }

            var tabelas = await TabelasDoFluxoAsync(conexao, estado.Fluxo, ct);
            await DescartarNovasAsync(conexao, ct);
            // As `__velho` de uma troca anterior do mesmo fluxo que a limpeza ainda não descartou (o caixa vendendo desde então):
            // saem antes, cada uma no seu comando, senão a renomeação da troca não teria o nome livre.
            var existentes = await NomesAsync(conexao, "main", "table", ct);
            foreach (var velha in tabelas.Select(t => t.Nome + SufixoVelho).Where(existentes.Contains))
            {
                await ExecutarAsync(conexao, null, $"DROP TABLE main.{Id(velha)}", ct);
            }

            await using (var attach = conexao.CreateCommand())
            {
                attach.CommandText = "ATTACH DATABASE $arquivo AS r";
                attach.Parameters.AddWithValue("$arquivo", Caminho(arquivoBanco));
                await attach.ExecuteNonQueryAsync(ct);
            }

            var commitFeito = false;
            try
            {
                var colunas = new Dictionary<string, string[]>(StringComparer.Ordinal);
                var regravadas = new HashSet<string>(StringComparer.Ordinal);
                long linhas = 0;
                foreach (var tabela in tabelas)
                {
                    colunas[tabela.Nome] = await ColunasCopiaAsync(conexao, tabela, ct);
                    var copiadas = await CopiarAsync(conexao, tabela.Nome, colunas[tabela.Nome], aoPasso, ct);
                    linhas += copiadas;
                    // Só a contagem de antes da troca (o pull deste fluxo está parado; as linhas preservadas são poucas).
                    if (copiadas <= limiteRegravacao
                        && await ContarAsync(conexao, null, $"select count(*) from main.{Id(tabela.Nome)}", ct) <= limiteRegravacao)
                    {
                        regravadas.Add(tabela.Nome);
                    }

                    await CriarIndicesAsync(conexao, tabela.Nome, ct);
                    await Passo(aoPasso, $"indices:{tabela.Nome}");
                }

                copia.Stop();
                // Estatística da ocorrência, só lendo (fora da transação): as linhas de antes que não voltaram nem ficam.
                long removidas = 0;
                foreach (var tabela in tabelas)
                {
                    removidas += await ContarAsync(conexao, null, $"""
                        select count(*) from main.{Id(tabela.Nome)} t
                         where not exists (select 1 from r.{Id(tabela.Nome)} s where {Chave(tabela, "s", "t")})
                           and not ({CondicaoPreservada(tabela, colunas[tabela.Nome], "t") ?? "0"})
                        """, ct);
                }

                await Passo(aoPasso, "antes-da-troca");
                var troca = Stopwatch.StartNew();
                long preservadas = 0, adiadas = 0, marcadas = 0;
                var temAdiadas = (await NomesAsync(conexao, "main", "table", ct)).Contains("alteracoes_adiadas");
                await using (var tx = (SqliteTransaction)await conexao.BeginTransactionAsync(ct))
                {
                    // O cursor do fluxo de antes da troca (o pull normal dele ficou parado): a marca da nuvem restaurada.
                    long cursorLocal;
                    await using (var cmd = conexao.CreateCommand())
                    {
                        cmd.Transaction = tx;
                        cmd.CommandText = "select coalesce(max(cursor), 0) from main.estado_sincronizacao where fluxo = $fluxo";
                        cmd.Parameters.AddWithValue("$fluxo", estado.Fluxo);
                        cursorLocal = Convert.ToInt64(await cmd.ExecuteScalarAsync(ct), CultureInfo.InvariantCulture);
                    }

                    if (temAdiadas && tabelas.Count > 0)
                    {
                        // A nuvem restaurada (F3-B71; decisão 143): a adiada com versão acima do cursor da sombra é da nuvem de
                        // antes do backup e barraria a versão restaurada (o upsert da adiada só troca pela mais nova).
                        await using var cmd = conexao.CreateCommand();
                        cmd.Transaction = tx;
                        cmd.CommandText = $"delete from main.alteracoes_adiadas where versao > $cursor and tabela in ({string.Join(", ", tabelas.Select((_, i) => $"$t{i}"))})";
                        cmd.Parameters.AddWithValue("$cursor", estado.Cursor);
                        for (var i = 0; i < tabelas.Count; i++)
                        {
                            cmd.Parameters.AddWithValue($"$t{i}", tabelas[i].Nome);
                        }

                        await cmd.ExecuteNonQueryAsync(ct);
                    }

                    foreach (var tabela in tabelas)
                    {
                        var (p, a, m) = await PreservarAsync(conexao, tx, tabela, colunas[tabela.Nome], temAdiadas, estado.Cursor, cursorLocal, agora, ct);
                        preservadas += p;
                        adiadas += a;
                        marcadas += m;
                    }

                    foreach (var tabela in tabelas)
                    {
                        var nome = Id(tabela.Nome);
                        var nova = Id(tabela.Nome + SufixoNovo);
                        if (regravadas.Contains(tabela.Nome))
                        {
                            var lista = string.Join(", ", colunas[tabela.Nome].Select(Id));
                            await ExecutarAsync(conexao, tx, $"DELETE FROM main.{nome}", ct);
                            await ExecutarAsync(conexao, tx, $"INSERT INTO main.{nome} ({lista}) SELECT {lista} FROM main.{nova}", ct);
                        }
                        else
                        {
                            await ExecutarAsync(conexao, tx, $"ALTER TABLE main.{nome} RENAME TO {Id(tabela.Nome + SufixoVelho)}", ct);
                            await ExecutarAsync(conexao, tx, $"ALTER TABLE main.{nova} RENAME TO {nome}", ct);
                        }
                    }

                    await using (var cmd = conexao.CreateCommand())
                    {
                        cmd.Transaction = tx;
                        cmd.CommandText = """
                            update main.estado_sincronizacao set cursor = $cursor, ressincronizar = 0, ultimo_erro = null,
                                   ultimo_pull_em = $agora, ultimo_pull_sucesso_em = $agora
                             where fluxo = $fluxo
                            """;
                        cmd.Parameters.AddWithValue("$cursor", estado.Cursor);
                        cmd.Parameters.AddWithValue("$agora", DataHoraUtcTexto.Formatar(agora));
                        cmd.Parameters.AddWithValue("$fluxo", estado.Fluxo);
                        await cmd.ExecuteNonQueryAsync(ct);
                    }

                    if (tabelas.Any(t => t.Nome == "produtos" || t.Nome == "marcas" || t.Nome == "categorias"))
                    {
                        // A pesquisa F2 (F2-B36): o texto dos produtos é refeito em lotes pela reconstrução de sempre; até lá, em memória.
                        await IndiceBuscaProdutos.MarcarReconstrucaoAsync(conexao, tx, agora, ct);
                    }

                    await Passo(aoPasso, "na-troca");
                    troca.Stop();
                    var ocorrencia = Ocorrencias.Nova(
                        agora,
                        NiveisOcorrencia.Info,
                        CodigoOcorrencia.Ressincronizacao,
                        $"O fluxo {estado.Fluxo} foi baixado de novo e trocado sem parar o caixa ({linhas} linhas; {removidas} saíram; {preservadas} preservadas)",
                        new JsonObject
                        {
                            ["fluxo"] = estado.Fluxo,
                            ["cursor"] = estado.Cursor,
                            ["linhas"] = linhas,
                            ["removidas"] = removidas,
                            ["preservadas"] = preservadas,
                            ["adiadas"] = adiadas,
                            ["marcadas"] = marcadas,
                            ["copia_ms"] = (long)copia.Elapsed.TotalMilliseconds,
                            ["troca_ms"] = (long)troca.Elapsed.TotalMilliseconds,
                            ["renomeadas"] = tabelas.Count - regravadas.Count,
                        });
                    await InserirOcorrenciaAsync(conexao, tx, ocorrencia, ct);
                    await tx.CommitAsync(ct);
                    commitFeito = true;
                    resultado = new ResultadoTroca(
                        estado.Fluxo, estado.Cursor, tabelas.Count, linhas, removidas, preservadas, adiadas, copia.Elapsed, troca.Elapsed, tabelas.Count - regravadas.Count,
                        marcadas);
                }
            }
            catch when (!commitFeito)
            {
                // Antes do commit o espelho de antes continua em uso: as `__novo` saem (na melhor tentativa; a próxima troca e a
                // abertura também as descartam).
                try
                {
                    await DescartarNovasAsync(conexao, CancellationToken.None);
                }
                catch (SqliteException)
                {
                }

                throw;
            }

            await Passo(aoPasso, "depois-da-troca");
            await ExecutarAsync(conexao, null, "DETACH DATABASE r", ct);
            // As `__novo` das regravadas (já copiadas para a tabela de sempre), cada uma no seu comando; numa queda aqui, a
            // abertura e a próxima troca as descartam.
            await DescartarNovasAsync(conexao, ct);
        }

        Descartar(arquivoBanco);
        return resultado;
    }

    /// <summary>
    /// A limpeza depois da troca: descarta as <c>&lt;tabela&gt;__velho</c> (só com o caixa livre, sem venda em andamento ou em
    /// pagamento, a menos que <paramref name="forcar"/>, como na abertura) e devolve os índices e os gatilhos dos espelhos
    /// ao nome do modelo EF (tira o sufixo <c>_g&lt;n&gt;</c>), cada passo no seu comando.
    /// </summary>
    public static async Task<ResultadoLimpeza> LimparAsync(string arquivoBanco, bool forcar = false, CancellationToken ct = default)
    {
        await using var conexao = await AbrirBancoAsync(arquivoBanco, ct);
        var tabelas = await NomesAsync(conexao, "main", "table", ct);
        var velhas = EsquemaNuvem.Tabelas.Where(t => t.Papel == PapelTabela.Espelho).Select(t => t.Nome + SufixoVelho).Where(tabelas.Contains).ToList();
        if (velhas.Count > 0 && !forcar && !await CaixaLivreAsync(conexao, ct))
        {
            return new ResultadoLimpeza(0, 0, Pendente: true);
        }

        foreach (var velha in velhas)
        {
            await ExecutarAsync(conexao, null, $"DROP TABLE main.{Id(velha)}", ct);
        }

        var renomeados = await RestaurarNomesAsync(conexao, ct);
        return new ResultadoLimpeza(velhas.Count, renomeados, Pendente: false);
    }

    /// <summary>
    /// Na abertura do caixa (antes das migrações EF): descarta as <c>__novo</c> de uma troca interrompida e faz a limpeza
    /// das <c>__velho</c> sem esperar o caixa livre (ninguém vende ainda). Com migração pendente, a sombra também é
    /// descartada (o esquema vai mudar). Devolve se mexeu em algo.
    /// </summary>
    public static async Task<bool> ArrumarNaAberturaAsync(string arquivoBanco, bool migracaoPendente, CancellationToken ct = default)
    {
        // A sombra primeiro: uma falha na limpeza não a deixa para trás. Presa por outro programa (antivírus, indexador), fica:
        // depois da migração a assinatura do esquema muda e o ciclo a descarta.
        var sombra = false;
        if (migracaoPendente)
        {
            try
            {
                sombra = Descartar(arquivoBanco);
            }
            catch (Exception e) when (e is IOException or UnauthorizedAccessException)
            {
            }
        }

        int novas;
        await using (var conexao = await AbrirBancoAsync(arquivoBanco, ct))
        {
            novas = await DescartarNovasAsync(conexao, ct);
        }

        var limpeza = await LimparAsync(arquivoBanco, forcar: true, ct);
        return novas > 0 || limpeza.TabelasDescartadas > 0 || limpeza.IndicesRenomeados > 0 || sombra;
    }

    /// <summary>O caixa sem venda em andamento ou em pagamento (a hora de descartar as <c>__velho</c>).</summary>
    private static async Task<bool> CaixaLivreAsync(SqliteConnection conexao, CancellationToken ct) =>
        await ContarAsync(conexao, null, "select count(*) from main.vendas where status in ('em_andamento', 'em_pagamento')", ct) == 0;

    /// <summary>As <c>&lt;tabela&gt;__novo</c> que sobraram de uma troca interrompida (só as de tabelas espelho).</summary>
    private static async Task<int> DescartarNovasAsync(SqliteConnection conexao, CancellationToken ct)
    {
        var tabelas = await NomesAsync(conexao, "main", "table", ct);
        var novas = EsquemaNuvem.Tabelas.Where(t => t.Papel == PapelTabela.Espelho).Select(t => t.Nome + SufixoNovo).Where(tabelas.Contains).ToList();
        foreach (var nova in novas)
        {
            await ExecutarAsync(conexao, null, $"DROP TABLE main.{Id(nova)}", ct);
        }

        return novas.Count;
    }

    /// <summary>
    /// As colunas copiadas da sombra: as do espelho que não são geradas (o <c>pragma table_xinfo</c> marca as geradas com
    /// <c>hidden</c> 2 ou 3, e o <see cref="EsquemaNuvem"/> as tem com <c>Gerada</c>: <c>orcamentos.valido_ate</c> é calculada
    /// pelo SQLite e recusaria o valor) e que a sombra também tem.
    /// </summary>
    private static async Task<string[]> ColunasCopiaAsync(SqliteConnection conexao, TabelaEsquema tabela, CancellationToken ct)
    {
        var geradas = tabela.Colunas.Where(c => c.Gerada).Select(c => c.Nome).ToHashSet(StringComparer.Ordinal);
        var principal = await ColunasAsync(conexao, "main", tabela.Nome, ct);
        var sombra = (await ColunasAsync(conexao, "r", tabela.Nome, ct)).ToHashSet(StringComparer.Ordinal);
        return [.. principal.Where(c => !geradas.Contains(c) && sombra.Contains(c))];
    }

    private static async Task<List<string>> ColunasAsync(SqliteConnection conexao, string esquema, string tabela, CancellationToken ct)
    {
        var colunas = new List<string>();
        await using var cmd = conexao.CreateCommand();
        cmd.CommandText = $"select name from pragma_table_xinfo($tabela, '{esquema}') where hidden = 0 order by cid";
        cmd.Parameters.AddWithValue("$tabela", tabela);
        await using var leitor = await cmd.ExecuteReaderAsync(ct);
        while (await leitor.ReadAsync(ct))
        {
            colunas.Add(leitor.GetString(0));
        }

        return colunas;
    }

    /// <summary>A cópia em lotes de <see cref="Lote"/> linhas, pela ordem do <c>rowid</c> da sombra, cada lote no seu commit.</summary>
    private static async Task<long> CopiarAsync(SqliteConnection conexao, string tabela, string[] colunas, Func<string, Task>? aoPasso, CancellationToken ct)
    {
        var lista = string.Join(", ", colunas.Select(Id));
        var nova = Id(tabela + SufixoNovo);
        var origem = $"r.{Id(tabela)}";
        // O mesmo `create table` do espelho (as restrições e a chave inteiras), com o nome trocado.
        var ddl = (string)(await EscalarAsync(conexao, "select sql from main.sqlite_master where type = 'table' and name = $nome", tabela, ct))!;
        await ExecutarAsync(conexao, null, RenomearTabela(ddl, tabela, tabela + SufixoNovo), ct);

        long copiadas = 0;
        var ultimo = long.MinValue;
        while (true)
        {
            ct.ThrowIfCancellationRequested();
            long? ate;
            await using (var limite = conexao.CreateCommand())
            {
                limite.CommandText = $"select rowid from {origem} where rowid > $ultimo order by rowid limit 1 offset {Lote - 1}";
                limite.Parameters.AddWithValue("$ultimo", ultimo);
                ate = await limite.ExecuteScalarAsync(ct) is long l ? l : null;
            }

            await using (var cmd = conexao.CreateCommand())
            {
                // `or replace`: a linha preservada vence também um índice único que a da sombra ocupe com outra chave.
                cmd.CommandText = $"insert or replace into main.{nova} ({lista}) select {lista} from {origem} where rowid > $ultimo"
                                      + (ate is null ? string.Empty : " and rowid <= $ate");
                cmd.Parameters.AddWithValue("$ultimo", ultimo);
                if (ate is { } a)
                {
                    cmd.Parameters.AddWithValue("$ate", a);
                }

                copiadas += await cmd.ExecuteNonQueryAsync(ct);
            }

            await Passo(aoPasso, $"copia:{tabela}");
            if (ate is not { } proximo)
            {
                return copiadas;
            }

            ultimo = proximo;
        }
    }

    /// <summary>
    /// Os índices e os gatilhos da tabela, recriados na <c>__novo</c> com o nome da próxima geração livre
    /// (<c>&lt;nome do modelo&gt;_g&lt;n&gt;</c>), cada um no seu comando.
    /// </summary>
    private static async Task CriarIndicesAsync(SqliteConnection conexao, string tabela, CancellationToken ct)
    {
        var existentes = await NomesAsync(conexao, "main", null, ct);
        foreach (var (tipo, nome, _, sql) in await DdlAsync(conexao, [EsquemaNuvem.Tabela(tabela)!], ct))
        {
            if (tipo == "table")
            {
                continue;
            }

            var modelo = NomeDoModelo(nome);
            var geracao = 1;
            while (existentes.Contains($"{modelo}_g{geracao}"))
            {
                geracao++;
            }

            var novo = $"{modelo}_g{geracao}";
            existentes.Add(novo);
            await ExecutarAsync(conexao, null, Reescrever(tipo, sql, nome, novo, tabela, tabela + SufixoNovo), ct);
        }
    }

    /// <summary>
    /// As linhas preservadas da tabela (na transação da troca): a versão da sombra delas, se mais nova que a local, vai para a
    /// <c>alteracoes_adiadas</c>, e a linha local substitui a da sombra na <c>__novo</c>. Devolve (preservadas, adiadas,
    /// marcadas).
    /// <para>
    /// A nuvem restaurada (o teto abaixo do cursor, ou o <c>ressincronizar</c> do <c>db:pos-restauracao</c>): a linha
    /// preservada com <c>versao</c> acima do <paramref name="cursorSombra"/> é da nuvem de antes do backup. Nas tabelas com
    /// adiamento (vales, orçamentos e itens), como no F3-B71 (decisão 143), ela ganha a marca <c>-cursor</c> (o
    /// <paramref name="cursorLocal"/> de antes da troca) e a versão da sombra vai para a <c>alteracoes_adiadas</c> mesmo menor
    /// que a dela: sem isso, o movimento do vale confirmado depois com a <c>versao_nuvem</c> baixa da nuvem restaurada
    /// passaria por refletido na linha (a versão de antes é maior) sem estar no saldo dela, e a linha da nuvem com o desconto
    /// seria recusada pelo <c>excluded.versao &gt; versao</c>. Nas outras, a linha fica com a versão, como no F3-B71.
    /// </para>
    /// </summary>
    private static async Task<(long Preservadas, long Adiadas, long Marcadas)> PreservarAsync(
        SqliteConnection conexao, SqliteTransaction tx, TabelaEsquema tabela, string[] colunas, bool temAdiadas, long cursorSombra, long cursorLocal,
        DateTimeOffset agora, CancellationToken ct)
    {
        var condicao = CondicaoPreservada(tabela, colunas, "t");
        if (condicao is null)
        {
            return (0, 0, 0);
        }

        var restauravel = PendenciasLocais.TabelasComAdiamento.ContainsKey(tabela.Nome) && colunas.Contains("versao");

        // As linhas preservadas numa tabela temporária (o rowid do espelho), numa passada só: os passos seguintes leem
        // só elas (normalmente poucas), nunca a regra de novo linha a linha sobre as 50 mil da `__novo`.
        var nome = Id(tabela.Nome);
        await ExecutarAsync(conexao, tx, "create temp table if not exists sombra_preservadas (r integer primary key)", ct);
        await ExecutarAsync(conexao, tx, "delete from temp.sombra_preservadas", ct);
        await using (var cmd = conexao.CreateCommand())
        {
            cmd.Transaction = tx;
            cmd.CommandText = $"insert into temp.sombra_preservadas (r) select t.rowid from main.{nome} t where {condicao}";
            if (await cmd.ExecuteNonQueryAsync(ct) == 0)
            {
                return (0, 0, 0);
            }
        }

        const string Preservada = "join temp.sombra_preservadas p on p.r = t.rowid";
        long adiadas = 0;
        if (temAdiadas && colunas.Contains("id") && colunas.Contains("versao"))
        {
            var doEsquema = tabela.Colunas.Where(c => !c.Gerada && colunas.Contains(c.Nome)).Select(c => c.Nome).ToList();
            var linhas = new List<(string Id, long Versao, string Linha)>();
            await using (var cmd = conexao.CreateCommand())
            {
                cmd.Transaction = tx;
                cmd.CommandText = $"""
                    select {string.Join(", ", doEsquema.Select(c => $"s.{Id(c)}"))} from main.{nome} t {Preservada}
                      join r.{nome} s on s."id" = t."id"
                     where s."versao" > t."versao"{(restauravel ? " or t.\"versao\" > $cursorSombra" : string.Empty)}
                    """;
                cmd.Parameters.AddWithValue("$cursorSombra", cursorSombra);
                await using var leitor = await cmd.ExecuteReaderAsync(ct);
                while (await leitor.ReadAsync(ct))
                {
                    var valores = new Dictionary<string, object?>(StringComparer.Ordinal);
                    for (var i = 0; i < doEsquema.Count; i++)
                    {
                        valores[doEsquema[i]] = leitor.IsDBNull(i) ? null : leitor.GetValue(i);
                    }

                    linhas.Add(((string)valores["id"]!, (long)valores["versao"]!, LinhaNuvemJson.Montar(tabela, valores)));
                }
            }

            foreach (var (id, versao, linha) in linhas)
            {
                await using var cmd = conexao.CreateCommand();
                cmd.Transaction = tx;
                cmd.CommandText = """
                    insert into main.alteracoes_adiadas (tabela, registro_id, versao, linha, criado_em) values ($tabela, $registro, $versao, $linha, $agora)
                    on conflict (tabela, registro_id) do update set versao = excluded.versao, linha = excluded.linha, criado_em = excluded.criado_em
                     where excluded.versao > alteracoes_adiadas.versao
                    """;
                cmd.Parameters.AddWithValue("$tabela", tabela.Nome);
                cmd.Parameters.AddWithValue("$registro", id);
                cmd.Parameters.AddWithValue("$versao", versao);
                cmd.Parameters.AddWithValue("$linha", linha);
                cmd.Parameters.AddWithValue("$agora", DataHoraUtcTexto.Formatar(agora));
                adiadas += await cmd.ExecuteNonQueryAsync(ct);
            }
        }

        var nova = Id(tabela.Nome + SufixoNovo);
        var lista = string.Join(", ", colunas.Select(Id));
        var chave = string.Join(", ", tabela.Chave.Select(Id));
        await ExecutarAsync(conexao, tx, $"""
            delete from main.{nova}
             where ({chave}) in (select {string.Join(", ", tabela.Chave.Select(k => $"t.{Id(k)}"))} from main.{nome} t {Preservada})
            """, ct);
        long preservadas;
        await using (var cmd = conexao.CreateCommand())
        {
            cmd.Transaction = tx;
            // `or replace`: a linha preservada vence também um índice único que a da sombra ocupe com outra chave.
            cmd.CommandText = $"insert or replace into main.{nova} ({lista}) select {string.Join(", ", colunas.Select(c => $"t.{Id(c)}"))} from main.{nome} t {Preservada}";
            preservadas = await cmd.ExecuteNonQueryAsync(ct);
        }

        long marcadas = 0;
        if (restauravel)
        {
            await using var cmd = conexao.CreateCommand();
            cmd.Transaction = tx;
            // Só a linha preservada (as outras da `__novo` são da sombra, com versão até o cursor dela).
            cmd.CommandText = $"""
                update main.{nova} set "versao" = -max($cursorLocal, "versao")
                 where "versao" > $cursorSombra
                   and ({chave}) in (select {string.Join(", ", tabela.Chave.Select(k => $"t.{Id(k)}"))} from main.{nome} t {Preservada})
                """;
            cmd.Parameters.AddWithValue("$cursorLocal", cursorLocal);
            cmd.Parameters.AddWithValue("$cursorSombra", cursorSombra);
            marcadas = await cmd.ExecuteNonQueryAsync(ct);
        }

        return (preservadas, adiadas, marcadas);
    }

    /// <summary>
    /// A regra da linha preservada (MD 4.2; SYNC 6.11), sobre a linha de alias <paramref name="alias"/>: criada no caixa e
    /// ainda não confirmada (<c>criado_localmente = 1</c>) ou com evento local pendente — o do agregado da linha nas
    /// tabelas com adiamento, o do próprio <c>id</c> nas outras. E as mesmas seguras das purgas, para a linha que não voltou
    /// na sombra (o <paramref name="sombra"/> anexado): a pessoa (e as filhas dela no fluxo) com venda local em curso ou
    /// evento de venda dela a subir (a purga de pessoa, MD 3.5.4), e o vale num pagamento de venda em curso (a purga da
    /// janela). Nula: a tabela não tem como ter linha preservada.
    /// </summary>
    public static string? CondicaoPreservada(TabelaEsquema tabela, IReadOnlyCollection<string> colunas, string alias, string sombra = "r")
    {
        ArgumentNullException.ThrowIfNull(tabela);
        ArgumentNullException.ThrowIfNull(colunas);
        var partes = new List<string>();
        var emCurso = tabela.Nome switch
        {
            "pessoas" => PendenciasLocais.PessoaEmCurso($"{alias}.\"id\""),
            "vales" => PendenciasLocais.ValeEmVendaEmCurso($"{alias}.\"id\""),
            _ when tabela.Fluxo == "pessoas" && colunas.Contains("pessoa_id") => PendenciasLocais.PessoaEmCurso($"{alias}.\"pessoa_id\""),
            _ => null,
        };
        if (emCurso is not null)
        {
            // Só a que não voltou: a que voltou segue a regra de sempre (a versão nova da nuvem entra).
            partes.Add($"({emCurso} and not exists (select 1 from {sombra}.{Id(tabela.Nome)} s where {Chave(tabela, "s", alias)}))");
        }

        if (colunas.Contains("criado_localmente"))
        {
            partes.Add($"{alias}.\"criado_localmente\" = 1");
        }

        if (PendenciasLocais.PendenteDaLinha(tabela.Nome, alias) is { } pendente)
        {
            partes.Add(pendente);
        }
        else if (colunas.Contains("id"))
        {
            partes.Add($"{alias}.\"id\" in ({PendenciasLocais.PendentesPorAgregado})");
        }

        return partes.Count == 0 ? null : $"({string.Join(" or ", partes)})";
    }

    /// <summary>Os índices e gatilhos dos espelhos com o sufixo de geração voltam ao nome do modelo EF.</summary>
    private static async Task<int> RestaurarNomesAsync(SqliteConnection conexao, CancellationToken ct)
    {
        var espelhos = EsquemaNuvem.Tabelas.Where(t => t.Papel == PapelTabela.Espelho).Select(t => t.Nome).ToHashSet(StringComparer.Ordinal);
        var objetos = new List<(string Tipo, string Nome, string Tabela, string Sql)>();
        await using (var cmd = conexao.CreateCommand())
        {
            cmd.CommandText = "select type, name, tbl_name, sql from main.sqlite_master where type in ('index', 'trigger') and sql is not null order by type, name";
            await using var leitor = await cmd.ExecuteReaderAsync(ct);
            while (await leitor.ReadAsync(ct))
            {
                objetos.Add((leitor.GetString(0), leitor.GetString(1), leitor.GetString(2), leitor.GetString(3)));
            }
        }

        var nomes = objetos.Select(o => o.Nome).ToHashSet(StringComparer.Ordinal);
        var renomeados = 0;
        foreach (var (tipo, nome, tabela, sql) in objetos.Where(o => espelhos.Contains(o.Tabela) && SufixoGeracao().IsMatch(o.Nome)))
        {
            var modelo = NomeDoModelo(nome);
            var apagar = tipo == "index" ? $"DROP INDEX main.{Id(nome)}" : $"DROP TRIGGER main.{Id(nome)}";
            if (nomes.Contains(modelo))
            {
                // O do modelo já existe (a limpeza de antes parou entre criar e apagar): só sai o provisório.
                if (objetos.Any(o => o.Nome == modelo && o.Tabela == tabela))
                {
                    await ExecutarAsync(conexao, null, apagar, ct);
                    renomeados++;
                }

                continue;
            }

            if (tipo == "index")
            {
                // O índice com o nome do modelo primeiro (a consulta nunca fica sem índice), depois sai o provisório.
                await ExecutarAsync(conexao, null, Reescrever(tipo, sql, nome, modelo, tabela, tabela), ct);
                await ExecutarAsync(conexao, null, apagar, ct);
            }
            else
            {
                // O gatilho numa transação: nunca os dois disparando juntos, nem nenhum.
                await using var tx = (SqliteTransaction)await conexao.BeginTransactionAsync(ct);
                await ExecutarAsync(conexao, tx, apagar, ct);
                await ExecutarAsync(conexao, tx, Reescrever(tipo, sql, nome, modelo, tabela, tabela), ct);
                await tx.CommitAsync(ct);
            }

            nomes.Add(modelo);
            renomeados++;
        }

        return renomeados;
    }

    /// <summary>O nome do modelo EF de um índice ou gatilho (sem o sufixo de geração).</summary>
    public static string NomeDoModelo(string nome) => SufixoGeracao().Replace(nome, string.Empty);

    [GeneratedRegex(@"_g\d+$", RegexOptions.CultureInvariant)]
    private static partial Regex SufixoGeracao();

    /// <summary>O <c>create table</c> do espelho com o nome trocado.</summary>
    private static string RenomearTabela(string sql, string tabela, string nova)
    {
        var padrao = new Regex(@"^(\s*CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?)(""?)" + Regex.Escape(tabela) + @"\2(\s*\()",
            RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);
        return Trocar(padrao, sql, m => $"{m.Groups[1].Value}{Id(nova)}{m.Groups[3].Value}");
    }

    /// <summary>O <c>create index</c> ou <c>create trigger</c> com outro nome e sobre outra tabela.</summary>
    private static string Reescrever(string tipo, string sql, string nome, string novoNome, string tabela, string novaTabela)
    {
        var padrao = tipo == "index"
            ? new Regex(@"^(\s*CREATE\s+(?:UNIQUE\s+)?INDEX\s+(?:IF\s+NOT\s+EXISTS\s+)?)(""?)" + Regex.Escape(nome) + @"\2(\s+ON\s+)(""?)" + Regex.Escape(tabela) + @"\4(\s*\()",
                RegexOptions.IgnoreCase | RegexOptions.CultureInvariant)
            : new Regex(@"^(\s*CREATE\s+(?:TEMP\w*\s+)?TRIGGER\s+(?:IF\s+NOT\s+EXISTS\s+)?)(""?)" + Regex.Escape(nome) + @"\2(.*?\bON\s+)(""?)" + Regex.Escape(tabela) + @"\4(\s)",
                RegexOptions.IgnoreCase | RegexOptions.CultureInvariant | RegexOptions.Singleline);
        return Trocar(padrao, sql, m => $"{m.Groups[1].Value}{Id(novoNome)}{m.Groups[3].Value}{Id(novaTabela)}{m.Groups[5].Value}");
    }

    private static string Trocar(Regex padrao, string sql, Func<Match, string> substituto)
    {
        var m = padrao.Match(sql);
        if (!m.Success)
        {
            throw new InvalidOperationException($"O DDL não tem a forma esperada para a troca da sombra: {sql}");
        }

        return string.Concat(substituto(m), sql.AsSpan(m.Index + m.Length));
    }

    /// <summary>A igualdade da chave do espelho entre dois aliases (a chave primária do <see cref="EsquemaNuvem"/>).</summary>
    private static string Chave(TabelaEsquema tabela, string a, string b) =>
        string.Join(" and ", tabela.Chave.Select(k => $"{a}.{Id(k)} = {b}.{Id(k)}"));

    /// <summary>O DDL (tabela, índices, gatilhos) das tabelas, com o nome e a tabela de cada objeto, da tabela para os gatilhos.</summary>
    private static async Task<List<(string Tipo, string Nome, string Tabela, string Sql)>> DdlAsync(
        SqliteConnection conexao, IReadOnlyList<TabelaEsquema> tabelas, CancellationToken ct)
    {
        var ddl = new List<(string, string, string, string)>();
        if (tabelas.Count == 0)
        {
            return ddl;
        }

        await using var cmd = conexao.CreateCommand();
        cmd.CommandText = $"""
            select type, name, tbl_name, sql from main.sqlite_master
             where tbl_name in ({string.Join(", ", tabelas.Select((_, i) => $"$t{i}"))}) and sql is not null and type in ('table', 'index', 'trigger')
             order by case type when 'table' then 0 when 'index' then 1 else 2 end, tbl_name, name
            """;
        for (var i = 0; i < tabelas.Count; i++)
        {
            cmd.Parameters.AddWithValue($"$t{i}", tabelas[i].Nome);
        }

        await using var leitor = await cmd.ExecuteReaderAsync(ct);
        while (await leitor.ReadAsync(ct))
        {
            ddl.Add((leitor.GetString(0), leitor.GetString(1), leitor.GetString(2), leitor.GetString(3)));
        }

        return ddl;
    }

    private static async Task<HashSet<string>> NomesAsync(SqliteConnection conexao, string esquema, string? tipo, CancellationToken ct)
    {
        var nomes = new HashSet<string>(StringComparer.Ordinal);
        await using var cmd = conexao.CreateCommand();
        cmd.CommandText = $"select name from {esquema}.sqlite_master" + (tipo is null ? string.Empty : " where type = $tipo");
        if (tipo is not null)
        {
            cmd.Parameters.AddWithValue("$tipo", tipo);
        }

        await using var leitor = await cmd.ExecuteReaderAsync(ct);
        while (await leitor.ReadAsync(ct))
        {
            nomes.Add(leitor.GetString(0));
        }

        return nomes;
    }

    private static async Task<SqliteConnection> AbrirBancoAsync(string arquivoBanco, CancellationToken ct)
    {
        var conexao = new SqliteConnection(new SqliteConnectionStringBuilder
        {
            DataSource = arquivoBanco,
            Mode = SqliteOpenMode.ReadWrite,
            ForeignKeys = false,
            Pooling = false,
        }.ToString());
        await conexao.OpenAsync(ct);
        await ExecutarAsync(conexao, null, PragmasTroca, ct);
        return conexao;
    }

    private static async Task InserirOcorrenciaAsync(SqliteConnection conexao, SqliteTransaction tx, Entidades.LogLocal ocorrencia, CancellationToken ct)
    {
        await using var cmd = conexao.CreateCommand();
        cmd.Transaction = tx;
        cmd.CommandText = "insert into main.log_local (ocorrido_em, nivel, origem, mensagem, detalhes) values ($em, $nivel, $origem, $mensagem, $detalhes)";
        cmd.Parameters.AddWithValue("$em", DataHoraUtcTexto.Formatar(ocorrencia.OcorridoEm));
        cmd.Parameters.AddWithValue("$nivel", ocorrencia.Nivel);
        cmd.Parameters.AddWithValue("$origem", ocorrencia.Origem);
        cmd.Parameters.AddWithValue("$mensagem", ocorrencia.Mensagem);
        cmd.Parameters.AddWithValue("$detalhes", (object?)ocorrencia.Detalhes ?? DBNull.Value);
        await cmd.ExecuteNonQueryAsync(ct);
    }

    private static async Task<long> ContarAsync(SqliteConnection conexao, SqliteTransaction? tx, string sql, CancellationToken ct)
    {
        await using var cmd = conexao.CreateCommand();
        cmd.Transaction = tx;
        cmd.CommandText = sql;
        return Convert.ToInt64(await cmd.ExecuteScalarAsync(ct), CultureInfo.InvariantCulture);
    }

    private static async Task<object?> EscalarAsync(SqliteConnection conexao, string sql, string nome, CancellationToken ct)
    {
        await using var cmd = conexao.CreateCommand();
        cmd.CommandText = sql;
        cmd.Parameters.AddWithValue("$nome", nome);
        return await cmd.ExecuteScalarAsync(ct);
    }

    private static async Task ExecutarAsync(SqliteConnection conexao, SqliteTransaction? tx, string sql, CancellationToken ct)
    {
        await using var cmd = conexao.CreateCommand();
        cmd.Transaction = tx;
        cmd.CommandText = sql;
        await cmd.ExecuteNonQueryAsync(ct);
    }

    private static Task Passo(Func<string, Task>? aoPasso, string passo) => aoPasso is null ? Task.CompletedTask : aoPasso(passo);

    /// <summary>Identificador entre aspas: os nomes vêm do Esquema.g.cs e do <c>sqlite_master</c>, nunca da rede.</summary>
    private static string Id(string nome) => $"\"{nome.Replace("\"", "\"\"", StringComparison.Ordinal)}\"";
}
