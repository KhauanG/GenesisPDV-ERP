using GenesisPDV.Data.Entidades;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;

namespace GenesisPDV.Data.Tests;

/// <summary>
/// Logotipo da loja no cupom (Fase 3, F3-B25; SYNC 6.12; README do PDV › decisão 112): a migração <c>LogotipoLoja</c> põe
/// os campos calculados <c>logotipo_url</c>/<c>logotipo_sha256</c> no espelho <c>lojas</c>, zera a versão local da loja e
/// volta só o cursor do <c>configuracao</c> (o PDV anterior descartou a coluna, e a linha não ganha versão nova só por
/// ela). Sobre o banco do 0.13.0 (junto com a <c>FaseTres</c>, na mesma atualização) e sobre um banco que já tinha a
/// <c>FaseTres</c>. O "só" se confere parando na <c>LogotipoLoja</c>: a atualização inteira volta também o cursor do
/// <c>pessoas</c>, pela <c>CreditoParcelas</c> (F4-B21, o <c>MigracaoCreditoParcelasTests</c>).
/// </summary>
public class MigracaoLogotipoLojaTests
{
    /// <summary>Última migração do <c>pdv-v0.12.0</c> e do <c>pdv-v0.13.0</c>.</summary>
    private const string MigracaoPdv0130 = "20261111184626_FaseDois";

    /// <summary>A anterior à <c>LogotipoLoja</c> (o F3-B23).</summary>
    private const string MigracaoAnterior = "20261201155124_VendasSuspensas";

    private const string LogotipoLoja = "20261201192335_LogotipoLoja";

    [Theory]
    [InlineData(MigracaoPdv0130)]
    [InlineData(MigracaoAnterior)]
    public async Task Zera_a_versao_da_loja_e_volta_so_o_cursor_do_configuracao(string migracaoInstalada)
    {
        using var banco = new BancoTemporario();
        await using (var db = banco.Fabrica.CreateDbContext())
        {
            await db.GetService<IMigrator>().MigrateAsync(migracaoInstalada, TestContext.Current.CancellationToken);
        }

        var loja = Guid.NewGuid().ToString("D");
        using (var conexao = banco.AbrirConexao())
        {
            Executar(conexao, "insert into estado_sincronizacao (fluxo, cursor, carga_inicial_concluida, linhas_recebidas, ressincronizar) values "
                + "('configuracao', 9100, 1, 120, 0), ('acesso', 9200, 1, 10, 0), ('referencia', 9300, 1, 6000, 0), "
                + "('catalogo', 9400, 1, 900, 0), ('estoque', 9500, 1, 800, 0), ('pessoas', 9600, 1, 50, 0), ('operacao', 9700, 1, 0, 0)");
            InserirLoja(conexao, loja, versao: 9050);
        }

        // Até a `LogotipoLoja` (com a `FaseTres` antes, para quem vinha do 0.13.0): ela mesma não mexe no pessoas. A
        // `FaseTres` o volta; no banco que já a tinha, ele fica.
        await using (var db = banco.Fabrica.CreateDbContext())
        {
            await db.GetService<IMigrator>().MigrateAsync(LogotipoLoja, TestContext.Current.CancellationToken);
        }

        Assert.Equal(0L, banco.Escalar("select cursor from estado_sincronizacao where fluxo = 'configuracao'"));
        Assert.Equal(migracaoInstalada == MigracaoAnterior ? 9600L : 0L,
            banco.Escalar("select cursor from estado_sincronizacao where fluxo = 'pessoas'"));

        await banco.InicializarAsync();

        Assert.Equal(0L, banco.Escalar("select cursor from estado_sincronizacao where fluxo = 'configuracao'"));
        // O da FaseTres (só para quem vinha do 0.13.0) volta também o catalogo, o pessoas e o operacao; o acesso, o
        // referencia e o estoque nenhuma das duas mexe. O pessoas volta também pela `CreditoParcelas` (F4-B21), que vem
        // depois na mesma atualização.
        Assert.Equal(9200L, banco.Escalar("select cursor from estado_sincronizacao where fluxo = 'acesso'"));
        Assert.Equal(9300L, banco.Escalar("select cursor from estado_sincronizacao where fluxo = 'referencia'"));
        Assert.Equal(9500L, banco.Escalar("select cursor from estado_sincronizacao where fluxo = 'estoque'"));
        if (migracaoInstalada == MigracaoAnterior)
        {
            Assert.Equal(9400L, banco.Escalar("select cursor from estado_sincronizacao where fluxo = 'catalogo'"));
            Assert.Equal(9700L, banco.Escalar("select cursor from estado_sincronizacao where fluxo = 'operacao'"));
        }

        Assert.Equal(0L, banco.Escalar("select cursor from estado_sincronizacao where fluxo = 'pessoas'"));

        Assert.Equal(7L, banco.Escalar("select count(*) from estado_sincronizacao where carga_inicial_concluida = 1"));
        Assert.Equal(0L, banco.Escalar($"select versao from lojas where id = '{loja}'"));
        Assert.Equal(1L, banco.Escalar($"select count(*) from lojas where id = '{loja}' and logotipo_url is null and logotipo_sha256 is null"));

        await using var depois = banco.Fabrica.CreateDbContext();
        Assert.Empty(await depois.Database.GetPendingMigrationsAsync(TestContext.Current.CancellationToken));
        var lida = await depois.Lojas.AsNoTracking().SingleAsync(TestContext.Current.CancellationToken);
        Assert.Null(lida.LogotipoUrl);
        Assert.Null(lida.LogotipoSha256);
    }

    /// <summary>
    /// Uma loja com as colunas do banco instalado: as obrigatórias sem padrão ganham um valor do tipo (o teste só olha a
    /// versão e os campos novos).
    /// </summary>
    private static void InserirLoja(SqliteConnection conexao, string id, long versao)
    {
        var colunas = new List<string>();
        var valores = new List<string>();
        using (var cmd = conexao.CreateCommand())
        {
            cmd.CommandText = "pragma table_info(lojas)";
            using var leitor = cmd.ExecuteReader();
            while (leitor.Read())
            {
                var nome = leitor.GetString(1);
                var tipo = leitor.GetString(2);
                var obrigatoria = leitor.GetInt64(3) == 1;
                var padrao = leitor.IsDBNull(4) ? null : leitor.GetString(4);
                var valor = nome switch
                {
                    "id" => $"'{id}'",
                    "versao" => versao.ToString(System.Globalization.CultureInfo.InvariantCulture),
                    "criado_em" or "atualizado_em" => "'2026-11-20T12:00:00.000Z'",
                    "estoque_id" => $"'{Guid.NewGuid():D}'",
                    _ when obrigatoria && padrao is null => tipo == "TEXT" ? "'X'" : "0",
                    _ => null,
                };
                if (valor is not null)
                {
                    colunas.Add(nome);
                    valores.Add(valor);
                }
            }
        }

        Executar(conexao, $"insert into lojas ({string.Join(", ", colunas)}) values ({string.Join(", ", valores)})");
    }

    private static void Executar(SqliteConnection conexao, string sql)
    {
        using var cmd = conexao.CreateCommand();
        cmd.CommandText = sql;
        cmd.ExecuteNonQuery();
    }
}
