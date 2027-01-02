using GenesisPDV.Data.Entidades;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;

namespace GenesisPDV.Data.Tests;

/// <summary>
/// A base dos juros da parcela no espelho (Fase 4, F4-B21; MD 3.5.5; README do PDV › decisão 152): a migração
/// <c>CreditoParcelas</c> põe <c>inicio_juros</c>, <c>juros_pagos_periodo</c> e <c>multa_paga</c> no espelho
/// <c>parcelas_credito_pessoas</c>, zera a versão local das parcelas (sem mexer nos dados delas) e volta só o cursor do
/// <c>pessoas</c>. Sem a versão a 0, a mesma versão da nuvem, agora com os valores, seria ignorada pelo pull
/// (<c>excluded.versao &gt; versao</c>) e o caixa cobraria de novo os juros desde o vencimento e a multa (o pull que
/// grava de novo está no <c>AplicadorPullTests</c>). Sobre o banco do 0.17.0 (a <c>OrcamentosCaixa</c>).
/// </summary>
public class MigracaoCreditoParcelasTests
{
    /// <summary>Última migração do <c>pdv-v0.17.0</c>, a anterior à <c>CreditoParcelas</c>.</summary>
    private const string MigracaoPdv0170 = "20261228231452_OrcamentosCaixa";

    [Fact]
    public async Task Zera_a_versao_das_parcelas_mantem_os_dados_e_volta_so_o_cursor_do_pessoas()
    {
        using var banco = new BancoTemporario();
        await using (var db = banco.Fabrica.CreateDbContext())
        {
            await db.GetService<IMigrator>().MigrateAsync(MigracaoPdv0170, TestContext.Current.CancellationToken);
        }

        var parcela = Guid.NewGuid().ToString("D");
        var pessoa = Guid.NewGuid().ToString("D");
        var financeira = Guid.NewGuid().ToString("D");
        using (var conexao = banco.AbrirConexao())
        {
            Executar(conexao, "insert into estado_sincronizacao (fluxo, cursor, carga_inicial_concluida, linhas_recebidas, ressincronizar) values "
                + "('configuracao', 9100, 1, 120, 0), ('acesso', 9200, 1, 10, 0), ('referencia', 9300, 1, 6000, 0), "
                + "('catalogo', 9400, 1, 900, 0), ('estoque', 9500, 1, 800, 0), ('pessoas', 9600, 1, 50, 0), ('operacao', 9700, 1, 0, 0)");
            // Valor e saldo em centavos (escala 2 no SQLite): R$ 150,00 com R$ 90,00 em aberto, 12 dias de atraso.
            Executar(conexao, "insert into parcelas_credito_pessoas (id, versao, criado_em, atualizado_em, criado_localmente, pessoa_id, "
                + "parcela_financeira_id, documento, numero, vencimento, valor, saldo, dias_atraso) values "
                + $"('{parcela}', 9050, '2026-11-20T12:00:00.000Z', '2026-11-25T12:00:00.000Z', 0, '{pessoa}', '{financeira}', "
                + "'V-1045', 2, '2026-11-01', 15000, 9000, 12)");
        }

        await banco.InicializarAsync();

        // Só o pessoas volta; os outros fluxos e a carga inicial ficam como estavam.
        Assert.Equal(0L, banco.Escalar("select cursor from estado_sincronizacao where fluxo = 'pessoas'"));
        Assert.Equal(9100L, banco.Escalar("select cursor from estado_sincronizacao where fluxo = 'configuracao'"));
        Assert.Equal(9200L, banco.Escalar("select cursor from estado_sincronizacao where fluxo = 'acesso'"));
        Assert.Equal(9300L, banco.Escalar("select cursor from estado_sincronizacao where fluxo = 'referencia'"));
        Assert.Equal(9400L, banco.Escalar("select cursor from estado_sincronizacao where fluxo = 'catalogo'"));
        Assert.Equal(9500L, banco.Escalar("select cursor from estado_sincronizacao where fluxo = 'estoque'"));
        Assert.Equal(9700L, banco.Escalar("select cursor from estado_sincronizacao where fluxo = 'operacao'"));
        Assert.Equal(7L, banco.Escalar("select count(*) from estado_sincronizacao where carga_inicial_concluida = 1"));

        // A versão local da parcela a 0; os dados dela iguais e as colunas novas com nulo e zeros.
        Assert.Equal(0L, banco.Escalar($"select versao from parcelas_credito_pessoas where id = '{parcela}'"));
        Assert.Equal(1L, banco.Escalar($"select count(*) from parcelas_credito_pessoas where id = '{parcela}' and pessoa_id = '{pessoa}' "
            + $"and parcela_financeira_id = '{financeira}' and documento = 'V-1045' and numero = 2 and vencimento = '2026-11-01' "
            + "and valor = 15000 and saldo = 9000 and dias_atraso = 12 and criado_localmente = 0 and excluido_em is null"));
        Assert.Equal(1L, banco.Escalar($"select count(*) from parcelas_credito_pessoas where id = '{parcela}' and inicio_juros is null "
            + "and juros_pagos_periodo = 0 and multa_paga = 0"));

        await using var depois = banco.Fabrica.CreateDbContext();
        Assert.Empty(await depois.Database.GetPendingMigrationsAsync(TestContext.Current.CancellationToken));
        var lida = await depois.Set<ParcelaCreditoPessoaRegistro>().AsNoTracking().SingleAsync(TestContext.Current.CancellationToken);
        Assert.Equal((150m, 90m, 12, 0L), (lida.Valor, lida.Saldo, lida.DiasAtraso, lida.Versao));
        Assert.Equal((null, 0m, 0m), (lida.InicioJuros, lida.JurosPagosPeriodo, lida.MultaPaga));
    }

    private static void Executar(SqliteConnection conexao, string sql)
    {
        using var cmd = conexao.CreateCommand();
        cmd.CommandText = sql;
        cmd.ExecuteNonQuery();
    }
}
