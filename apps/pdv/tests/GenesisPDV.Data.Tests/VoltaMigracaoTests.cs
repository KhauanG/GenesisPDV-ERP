using GenesisPDV.Data.Entidades;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;

namespace GenesisPDV.Data.Tests;

/// <summary>
/// A migração local que falha (F3-B52c; PDV 32.5, 32.6; D240): o <see cref="InicializadorBanco"/> devolve o banco pela
/// cópia <c>antes-migracao</c> que acabou de fazer e lança <see cref="MigracaoBancoFalhouException"/>. A falha é de
/// propósito: um objeto com o nome de uma tabela que a migração cria (o <c>CREATE TABLE</c> dela falha), na primeira
/// pendente e no meio de várias. O banco volta igual ao da cópia, com a fila de envio pendente, e só com as migrações que
/// a versão anterior conhece.
/// </summary>
public class VoltaMigracaoTests
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private const string PessoasLocais = "20261225123942_PessoasLocais";
    private const string CascosEmprestados = "20261225171413_CascosEmprestados";

    /// <summary>A migração que a sabotagem faz falhar (não precisa ser a última: as de depois também ficam pendentes).</summary>
    private const string MigracaoSabotada = "20261226054522_TrocasVales";
    private const string MotivosBackupNome = "-" + Backup.MotivosBackup.AntesMigracao + ".db";

    /// <summary>
    /// O banco "da versão anterior": migrado só até <paramref name="ate"/>, com três eventos na fila (dois pendentes) e a
    /// sabotagem que faz a migração <c>TrocasVales</c> falhar.
    /// </summary>
    private static async Task PrepararVersaoAnteriorAsync(BancoTemporario banco, string ate)
    {
        await using (var db = banco.Fabrica.CreateDbContext())
        {
            await db.GetService<IMigrator>().MigrateAsync(ate, Ct);
            var agora = banco.Relogio.Agora;
            foreach (var (seq, status) in new[] { (1L, StatusEventoSaida.Confirmado), (2L, StatusEventoSaida.Pendente), (3L, StatusEventoSaida.Pendente) })
            {
                db.EventosSaida.Add(new EventoSaida
                {
                    Id = Guid.CreateVersion7(),
                    SequenciaTerminal = seq,
                    Tipo = "caixa.sangria",
                    VersaoSchema = 1,
                    AgregadoTipo = "sessao_caixa",
                    AgregadoId = Guid.CreateVersion7(),
                    OcorridoEm = agora,
                    CriadoEm = agora,
                    Payload = "{}",
                    PayloadSha256 = new string('0', 64),
                    Status = status,
                });
            }

            await db.SaveChangesAsync(Ct);
        }

        using var conexao = banco.AbrirConexao();
        using var cmd = conexao.CreateCommand();
        // A TrocasVales cria `alteracoes_adiadas` primeiro: com a tabela já lá, o CREATE TABLE dela falha.
        cmd.CommandText = "create table alteracoes_adiadas (sabotagem integer);";
        cmd.ExecuteNonQuery();
    }

    private static List<string> Aplicadas(BancoTemporario banco)
    {
        using var conexao = banco.AbrirConexao();
        using var cmd = conexao.CreateCommand();
        cmd.CommandText = "select MigrationId from __ef_migracoes order by MigrationId";
        using var r = cmd.ExecuteReader();
        var lista = new List<string>();
        while (r.Read())
        {
            lista.Add(r.GetString(0));
        }

        return lista;
    }

    private static List<string> MigracoesAte(BancoTemporario banco, string ate)
    {
        using var db = banco.Fabrica.CreateDbContext();
        return db.Database.GetMigrations().Where(m => string.CompareOrdinal(m, ate) <= 0).ToList();
    }

    /// <summary>As migrações do modelo depois de <paramref name="ate"/>: as pendentes do banco migrado só até ela.</summary>
    private static List<string> MigracoesDepois(BancoTemporario banco, string ate)
    {
        using var db = banco.Fabrica.CreateDbContext();
        return db.Database.GetMigrations().Where(m => string.CompareOrdinal(m, ate) > 0).ToList();
    }

    [Theory]
    [InlineData(CascosEmprestados)]
    [InlineData(PessoasLocais)]
    public async Task Migracao_que_falha_devolve_o_banco_da_copia_com_a_fila_e_a_versao_anterior_o_abre(string ate)
    {
        using var banco = new BancoTemporario();
        await PrepararVersaoAnteriorAsync(banco, ate);
        var antes = Aplicadas(banco);
        Assert.Equal(MigracoesAte(banco, ate), antes);
        // Calculadas pelo próprio EF: uma migração local nova depois da TrocasVales não muda o que o teste confere.
        var pendentes = MigracoesDepois(banco, ate);

        var e = await Assert.ThrowsAsync<MigracaoBancoFalhouException>(() => banco.InicializarAsync());
        Assert.True(e.BancoDevolvido);
        Assert.Equal(pendentes, e.MigracoesPendentes);
        Assert.Contains(MigracaoSabotada, e.MigracoesPendentes);
        Assert.Contains(MotivosBackupNome, Path.GetFileName(e.Copia), StringComparison.Ordinal);
        Assert.True(File.Exists(e.Copia));
        Assert.IsType<SqliteException>(e.InnerException);

        // Igual à cópia: as mesmas migrações (a versão anterior conhece todas, então abre sem o "versão mais nova"), a fila
        // com os dois pendentes, a sabotagem como estava e nada da migração que falhou (nem a do meio, com duas).
        Assert.Equal(antes, Aplicadas(banco));
        Assert.Equal(2L, banco.Escalar($"select count(*) from eventos_saida where status = '{StatusEventoSaida.Pendente}'"));
        Assert.Equal(0L, banco.Escalar("select count(*) from sqlite_master where name in ('movimentos_vale', 'trocas')"));
        Assert.Equal(ate == PessoasLocais ? 0L : 1L, banco.Escalar("select count(*) from sqlite_master where name = 'cascos_emprestados_venda'"));
        Assert.Equal("ok", banco.Escalar("pragma integrity_check"));
        Assert.Empty(Directory.GetFiles(banco.Caminhos.PastaDados, ".voltando-*"));

        // Abrir de novo a versão nova tenta outra vez, com a mesma volta (outra cópia antes de migrar).
        var segunda = await Assert.ThrowsAsync<MigracaoBancoFalhouException>(() => banco.InicializarAsync());
        Assert.True(segunda.BancoDevolvido);
        Assert.NotEqual(e.Copia, segunda.Copia);
        Assert.Equal(antes, Aplicadas(banco));

        // Corrigido o problema (aqui, sem a sabotagem), a versão nova migra normalmente sobre o banco devolvido.
        using (var conexao = banco.AbrirConexao())
        {
            using var cmd = conexao.CreateCommand();
            cmd.CommandText = "drop table alteracoes_adiadas;";
            cmd.ExecuteNonQuery();
        }

        var ok = await banco.InicializarAsync();
        Assert.Equal(pendentes, ok.MigracoesAplicadas);
        Assert.Equal(2L, banco.Escalar($"select count(*) from eventos_saida where status = '{StatusEventoSaida.Pendente}'"));
    }

    [Fact]
    public async Task Devolver_troca_o_arquivo_pelo_da_copia_sem_o_wal_nem_o_shm_do_antigo()
    {
        using var banco = new BancoTemporario();
        await banco.InicializarAsync();
        var copia = InicializadorBanco.FazerBackup(banco.Fabrica, banco.Caminhos.PastaBackup, banco.Relogio.Agora, Backup.MotivosBackup.AntesMigracao);
        // Depois da cópia o banco muda (o que a migração que falhou deixaria): a volta desfaz.
        var conexao = banco.AbrirConexao();
        using (var cmd = conexao.CreateCommand())
        {
            cmd.CommandText = "create table depois_da_copia (x integer); insert into depois_da_copia values (1);";
            cmd.ExecuteNonQuery();
        }

        conexao.Dispose();
        SqliteConnection.ClearAllPools();
        await File.WriteAllTextAsync(banco.Caminhos.ArquivoBanco + "-wal", "lixo da migração que falhou", Ct);
        InicializadorBanco.DevolverBancoDaCopia(banco.Caminhos.ArquivoBanco, copia);
        Assert.False(File.Exists(banco.Caminhos.ArquivoBanco + "-wal"));
        Assert.Equal(0L, banco.Escalar("select count(*) from sqlite_master where name = 'depois_da_copia'"));
        Assert.True(File.Exists(copia));
    }

    [Fact]
    public async Task Copia_que_nao_confere_nao_toca_no_banco()
    {
        using var banco = new BancoTemporario();
        await banco.InicializarAsync();
        var copia = Path.Combine(banco.Caminhos.PastaBackup, "pdv-quebrado.db");
        Directory.CreateDirectory(banco.Caminhos.PastaBackup);
        await File.WriteAllBytesAsync(copia, new byte[8192], Ct);
        var tamanho = new FileInfo(banco.Caminhos.ArquivoBanco).Length;
        var e = Assert.ThrowsAny<Exception>(() => InicializadorBanco.DevolverBancoDaCopia(banco.Caminhos.ArquivoBanco, copia));
        Assert.True(e is BancoCorrompidoException or SqliteException, e.GetType().Name);
        Assert.Equal(tamanho, new FileInfo(banco.Caminhos.ArquivoBanco).Length);
        Assert.Equal(1L, banco.Escalar("select count(*) from estado_conexao"));
        Assert.Empty(Directory.GetFiles(banco.Caminhos.PastaDados, ".voltando-*"));
    }
}
