using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;

namespace GenesisPDV.Data.Tests;

/// <summary>
/// A migração local <c>TrocasVales</c> (Fase 3, F3-B46; MD 4.3, 4.4.12; README do PDV › decisão 132) sobre o banco do
/// 0.13.0 e do 0.14.x com uma venda pendente na fila: cria <c>trocas</c>, <c>itens_troca</c>, <c>movimentos_vale</c>,
/// <c>alteracoes_adiadas</c> e <c>vales_tentativas</c> vazias, sem volta de cursor e sem tocar a fila nem a venda (a que
/// estava por subir sobe igual, na versão em que foi gravada).
/// </summary>
public class MigracaoTrocasValesTests
{
    /// <summary>Última migração do <c>pdv-v0.13.0</c>.</summary>
    private const string MigracaoPdv0130 = "20261111184626_FaseDois";

    /// <summary>Última migração do <c>pdv-v0.14.0</c> e do <c>pdv-v0.14.1</c>.</summary>
    private const string MigracaoPdv0141 = "20261201192335_LogotipoLoja";

    [Theory]
    [InlineData(MigracaoPdv0130)]
    [InlineData(MigracaoPdv0141)]
    public async Task Cria_as_tabelas_vazias_sem_voltar_cursor_e_a_venda_pendente_continua_na_fila(string migracaoInstalada)
    {
        using var banco = new BancoTemporario();
        await using (var db = banco.Fabrica.CreateDbContext())
        {
            await db.GetService<IMigrator>().MigrateAsync(migracaoInstalada, TestContext.Current.CancellationToken);
        }

        var evento = Guid.NewGuid().ToString("D");
        const string payload = "{\"vendas\":{\"id\":\"0\"}}";
        using (var conexao = banco.AbrirConexao())
        {
            Executar(conexao, "insert into estado_sincronizacao (fluxo, cursor, carga_inicial_concluida, linhas_recebidas, ressincronizar) values "
                + "('pessoas', 9600, 1, 50, 0), ('operacao', 9700, 1, 10, 0)");
            Executar(conexao, "insert into eventos_saida (id, sequencia_terminal, tipo, versao_schema, agregado_tipo, agregado_id, ocorrido_em, criado_em, "
                + $"payload, payload_sha256, status, tentativas, dependencias) values ('{evento}', 41, 'venda.finalizada', 1, 'venda', '{Guid.NewGuid():D}', "
                + $"'2026-12-20T12:00:00.000Z', '2026-12-20T12:00:00.000Z', '{payload}', '{new string('a', 64)}', 'pendente', 2, '[]')");
        }

        await banco.InicializarAsync();

        // A migração do 0.13.0 passa pela FaseTres (que volta o `pessoas` e o `operacao`); a do 0.14.x não volta nada. A
        // `CreditoParcelas` (F4-B21), que vem depois na mesma atualização, volta o `pessoas` dos dois: o `operacao` é o
        // que mostra que a `TrocasVales` não volta cursor.
        var cursorEsperado = migracaoInstalada == MigracaoPdv0141 ? 9700L : 0L;
        Assert.Equal(cursorEsperado, banco.Escalar("select cursor from estado_sincronizacao where fluxo = 'operacao'"));
        Assert.Equal(0L, banco.Escalar("select cursor from estado_sincronizacao where fluxo = 'pessoas'"));
        foreach (var tabela in new[] { "trocas", "itens_troca", "movimentos_vale", "alteracoes_adiadas", "vales_tentativas" })
        {
            Assert.Equal(0L, banco.Escalar($"select count(*) from {tabela}"));
        }

        Assert.Equal(("pendente", 1L, payload, 2L), (
            (string)banco.Escalar($"select status from eventos_saida where id = '{evento}'")!,
            (long)banco.Escalar($"select versao_schema from eventos_saida where id = '{evento}'")!,
            (string)banco.Escalar($"select payload from eventos_saida where id = '{evento}'")!,
            (long)banco.Escalar($"select tentativas from eventos_saida where id = '{evento}'")!));

        await using var depois = banco.Fabrica.CreateDbContext();
        Assert.Empty(await depois.Database.GetPendingMigrationsAsync(TestContext.Current.CancellationToken));
    }

    private static void Executar(SqliteConnection conexao, string sql)
    {
        using var cmd = conexao.CreateCommand();
        cmd.CommandText = sql;
        cmd.ExecuteNonQuery();
    }
}
