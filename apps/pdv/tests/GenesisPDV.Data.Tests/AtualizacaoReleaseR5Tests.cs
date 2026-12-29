using GenesisPDV.Data.Repositorios;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;

namespace GenesisPDV.Data.Tests;

/// <summary>
/// A atualização direta para a 0.16.0 (release R5; Fase 3, F3-B65) do banco do caixa instalado: o do 0.13.0 (o mais antigo
/// em uso, que pula a R3 e a R4), o do 0.14.x e o do 0.15.0, cada um com uma venda pendente na fila, na versão que ele
/// grava (a v1, a v2 e a v3), e, nos que já suspendem venda (0.14.x e 0.15.0, F3-B23), uma venda suspensa. O anúncio
/// guardado é o da API da R4 (a que está no ar antes da R5). Pela inicialização de verdade (<see cref="InicializadorBanco"/>):
/// a cópia de antes da migração, a <c>OrcamentosCaixa</c> (F3-B63) por último, as tabelas locais novas vazias, a venda
/// pendente e a suspensa intactas, e o anúncio de antes guardado: até o primeiro handshake o recurso da onda R5 (o
/// <c>orcamento.criado_no_caixa</c> v1 do portão do F9) fica fechado; com o anúncio da R5 gravado no <c>estado_conexao</c>
/// do banco migrado, ele abre, lido pelo <see cref="RepositorioCaixa"/> como o portão lê (a chave da loja e o
/// F9 na tela ficam no <c>OrcamentoCaixaTelasTests</c> e no ensaio <c>ReleaseR5E2ETests</c>). Também a volta (F3-B52c; D240) com a migração da R5 falhando de propósito: o banco do 0.15.0 volta pela
/// cópia <c>antes-migracao</c>, com a fila e a venda suspensa, e o 0.15.0 o abre de novo.
/// </summary>
public class AtualizacaoReleaseR5Tests
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    /// <summary>Última migração do <c>pdv-v0.13.0</c>.</summary>
    private const string MigracaoPdv0130 = "20261111184626_FaseDois";

    /// <summary>Última migração do <c>pdv-v0.14.0</c> e do <c>pdv-v0.14.1</c>.</summary>
    private const string MigracaoPdv0141 = "20261201192335_LogotipoLoja";

    /// <summary>Última migração do <c>pdv-v0.15.0</c>.</summary>
    private const string MigracaoPdv0150 = "20261226054522_TrocasVales";

    /// <summary>A migração da R5 (F3-B63): cria <c>itens_venda_orcamento_locais</c> e depois <c>vendas_orcamento_locais</c>.</summary>
    private const string MigracaoDaR5 = "20261228231452_OrcamentosCaixa";

    /// <summary>O anúncio da API da R4 (F3-B53), como o caixa o guardou: os <c>orcamento.*</c> ainda fora.</summary>
    private const string AnuncioDaR4 =
        "{\"venda.finalizada\":[1,2,3],\"vasilhame.movimentado\":[1,2],\"venda.cancelada\":[1],\"auditoria.registros\":[1],"
        + "\"troca.registrada\":[1],\"vale.emitido\":[1],\"vale.utilizado\":[1],\"vale.cancelado\":[1],\"pessoa.criada_no_caixa\":[1]}";

    /// <summary>O anúncio da API da R5 (F3-B65): o da R4 e os dois <c>orcamento.*</c> na v1.</summary>
    private const string AnuncioDaR5 =
        "{\"venda.finalizada\":[1,2,3],\"vasilhame.movimentado\":[1,2],\"venda.cancelada\":[1],\"auditoria.registros\":[1],"
        + "\"troca.registrada\":[1],\"vale.emitido\":[1],\"vale.utilizado\":[1],\"vale.cancelado\":[1],\"pessoa.criada_no_caixa\":[1],"
        + "\"orcamento.criado_no_caixa\":[1],\"orcamento.convertido\":[1]}";

    private static readonly int[] VersoesVendaDoPdv = [1, 2, 3];

    private static readonly string[] TabelasDaR5 = ["vendas_orcamento_locais", "itens_venda_orcamento_locais"];

    [Theory]
    [InlineData(MigracaoPdv0130, 1, false)]
    [InlineData(MigracaoPdv0141, 2, true)]
    [InlineData(MigracaoPdv0150, 3, true)]
    public async Task Atualizacao_direta_para_a_016_guarda_a_fila_e_a_suspensa_e_a_onda_r5_so_abre_com_o_anuncio(
        string migracaoInstalada, int versaoGravada, bool comSuspensa)
    {
        using var banco = new BancoTemporario();
        var (evento, payload, suspensa) = await PrepararInstaladoAsync(banco, migracaoInstalada, versaoGravada, comSuspensa);

        var resultado = await banco.InicializarAsync();

        // A cópia de antes da migração e a da R5 por último, depois das da tag instalada (e, nas mais antigas, das da R3 e
        // da R4).
        Assert.False(resultado.BancoNovo);
        Assert.NotNull(resultado.ArquivoBackup);
        Assert.True(File.Exists(resultado.ArquivoBackup), resultado.ArquivoBackup);
        Assert.All(resultado.MigracoesAplicadas, m => Assert.True(string.CompareOrdinal(m, migracaoInstalada) > 0, m));
        Assert.Contains(MigracaoDaR5, resultado.MigracoesAplicadas);
        Assert.Equal(migracaoInstalada != MigracaoPdv0150, resultado.MigracoesAplicadas.Contains(MigracaoPdv0150));
        foreach (var tabela in TabelasDaR5)
        {
            Assert.Equal(0L, banco.Escalar($"select count(*) from {tabela}"));
        }

        // A venda pendente sobe igual (o status, a versão, o payload e as tentativas), e a suspensa continua suspensa.
        Assert.Equal(("pendente", (long)versaoGravada, payload, 3L), (
            (string)banco.Escalar($"select status from eventos_saida where id = '{evento}'")!,
            (long)banco.Escalar($"select versao_schema from eventos_saida where id = '{evento}'")!,
            (string)banco.Escalar($"select payload from eventos_saida where id = '{evento}'")!,
            (long)banco.Escalar($"select tentativas from eventos_saida where id = '{evento}'")!));
        if (suspensa is { } idSuspensa)
        {
            await using var db = banco.Fabrica.CreateDbContext();
            var venda = await db.Vendas.AsNoTracking().SingleAsync(v => v.Id == idSuspensa, Ct);
            Assert.Equal(("suspensa", null), (venda.Status, venda.OrcamentoId));
            Assert.Equal(1L, banco.Escalar($"select count(*) from vendas_suspensas_locais where venda_id = '{idSuspensa:D}'"));
        }

        // Até o primeiro handshake, o anúncio da R4 guardado vale, lido do banco migrado pelo caminho do portão do F9
        // (`ServicoVenda.OrcamentoDisponivelAsync` › `RepositorioCaixa.RecursoDisponivelAsync` com o
        // `RecursoNuvem.OrcamentoR5`, aqui com o tipo em texto: o GenesisPDV.Sync fica fora deste projeto): a venda nova sai
        // na v3 e a onda R5 fica fechada.
        Assert.Equal(AnuncioDaR4, (string?)banco.Escalar("select versoes_schema_nuvem from estado_conexao"));
        var caixa = new RepositorioCaixa(banco.Fabrica, banco.Relogio);
        Assert.Equal(3, await caixa.VersaoParaGravarAsync("venda.finalizada", VersoesVendaDoPdv, Ct));
        Assert.False(await caixa.RecursoDisponivelAsync("orcamento.criado_no_caixa", 1, Ct));
        Assert.False(await caixa.RecursoDisponivelAsync("orcamento.convertido", 1, Ct));

        // O handshake com a API da R5 grava o anúncio dela no `estado_conexao` do banco migrado: a onda abre pelo mesmo
        // caminho, e a venda continua na v3.
        using (var conexao = banco.AbrirConexao())
        {
            Executar(conexao, $"update estado_conexao set versoes_schema_nuvem = '{AnuncioDaR5}' where id = 1");
        }

        Assert.True(await caixa.RecursoDisponivelAsync("orcamento.criado_no_caixa", 1, Ct));
        Assert.True(await caixa.RecursoDisponivelAsync("orcamento.convertido", 1, Ct));
        Assert.Equal(3, await caixa.VersaoParaGravarAsync("venda.finalizada", VersoesVendaDoPdv, Ct));

        await using var depois = banco.Fabrica.CreateDbContext();
        Assert.Empty(await depois.Database.GetPendingMigrationsAsync(Ct));
    }

    /// <summary>
    /// O ensaio da volta de versão da R5 (F3-B65; plano › F3-B65): a <c>OrcamentosCaixa</c> falha de propósito (uma tabela
    /// com o nome da primeira que ela cria) sobre o banco do 0.15.0, e o <see cref="InicializadorBanco"/> o devolve pela
    /// cópia <c>antes-migracao</c>: as migrações do 0.15.0, a venda pendente na fila e a suspensa, nada da R5. Sem a
    /// sabotagem, a 0.16.0 migra o banco devolvido.
    /// </summary>
    [Fact]
    public async Task Migracao_da_r5_que_falha_devolve_o_banco_do_015_com_a_fila_e_a_suspensa()
    {
        using var banco = new BancoTemporario();
        var (evento, payload, suspensa) = await PrepararInstaladoAsync(banco, MigracaoPdv0150, 3, comSuspensa: true);
        using (var conexao = banco.AbrirConexao())
        {
            Executar(conexao, "create table itens_venda_orcamento_locais (sabotagem integer);");
        }

        var antes = Aplicadas(banco);

        var e = await Assert.ThrowsAsync<MigracaoBancoFalhouException>(() => banco.InicializarAsync());
        Assert.True(e.BancoDevolvido);
        Assert.Contains(MigracaoDaR5, e.MigracoesPendentes);
        Assert.Contains("-" + Backup.MotivosBackup.AntesMigracao + ".db", Path.GetFileName(e.Copia), StringComparison.Ordinal);
        Assert.True(File.Exists(e.Copia));
        Assert.IsType<SqliteException>(e.InnerException);

        // Igual à cópia: o 0.15.0 conhece todas as migrações (abre sem o "versão mais nova"), a fila, a suspensa e nada da R5.
        Assert.Equal(antes, Aplicadas(banco));
        Assert.Equal(MigracaoPdv0150, antes[^1]);
        Assert.Equal(("pendente", payload), (
            (string)banco.Escalar($"select status from eventos_saida where id = '{evento}'")!,
            (string)banco.Escalar($"select payload from eventos_saida where id = '{evento}'")!));
        Assert.Equal("suspensa", banco.Escalar($"select status from vendas where id = '{suspensa:D}'"));
        Assert.Equal(1L, banco.Escalar($"select count(*) from vendas_suspensas_locais where venda_id = '{suspensa:D}'"));
        Assert.Equal(0L, banco.Escalar("select count(*) from sqlite_master where name = 'vendas_orcamento_locais'"));
        Assert.Equal("ok", banco.Escalar("pragma integrity_check"));

        // Sem a sabotagem, a 0.16.0 migra o banco devolvido, com a fila e a suspensa.
        using (var conexao = banco.AbrirConexao())
        {
            Executar(conexao, "drop table itens_venda_orcamento_locais;");
        }

        var ok = await banco.InicializarAsync();
        Assert.Contains(MigracaoDaR5, ok.MigracoesAplicadas);
        Assert.Equal(1L, banco.Escalar($"select count(*) from eventos_saida where id = '{evento}' and status = 'pendente'"));
        Assert.Equal(1L, banco.Escalar($"select count(*) from vendas_suspensas_locais where venda_id = '{suspensa:D}'"));
    }

    /// <summary>
    /// O banco do caixa instalado: migrado até <paramref name="migracaoInstalada"/>, com o anúncio da R4, a venda pendente
    /// na fila (na <paramref name="versaoGravada"/>) e, com <paramref name="comSuspensa"/>, uma venda suspensa (o registro da
    /// venda e o de <c>vendas_suspensas_locais</c>, as FKs locais desligadas: só a linha importa aqui).
    /// </summary>
    private static async Task<(string Evento, string Payload, Guid? Suspensa)> PrepararInstaladoAsync(
        BancoTemporario banco, string migracaoInstalada, int versaoGravada, bool comSuspensa)
    {
        await using (var db = banco.Fabrica.CreateDbContext())
        {
            await db.GetService<IMigrator>().MigrateAsync(migracaoInstalada, Ct);
        }

        var evento = Guid.NewGuid().ToString("D");
        var payload = $"{{\"vendas\":{{\"id\":\"{Guid.NewGuid():D}\",\"numero\":41}}}}";
        Guid? suspensa = comSuspensa ? Guid.CreateVersion7() : null;
        using var conexao = banco.AbrirConexao();
        Executar(conexao, $"insert into estado_conexao (id, online, versoes_schema_nuvem) values (1, 1, '{AnuncioDaR4}')");
        Executar(conexao, "insert into eventos_saida (id, sequencia_terminal, tipo, versao_schema, agregado_tipo, agregado_id, ocorrido_em, criado_em, "
            + $"payload, payload_sha256, status, tentativas, dependencias) values ('{evento}', 41, 'venda.finalizada', {versaoGravada}, 'venda', "
            + $"'{Guid.NewGuid():D}', '2026-12-28T12:00:00.000Z', '2026-12-28T12:00:00.000Z', '{payload}', '{new string('b', 64)}', 'pendente', 3, '[]')");
        if (suspensa is { } id)
        {
            const string data = "2026-12-28T12:30:00.000Z";
            Executar(conexao, "PRAGMA foreign_keys = OFF");
            Executar(conexao, """
                insert into vendas (id, acrescimo_total, atualizado_em, caixa_id, canal, criado_em, desconto_itens, desconto_total, devolucao,
                    iniciada_em, loja_id, modo, numero, numero_caixa, numero_exibicao, operador_id, qtd_itens, relogio_confiavel,
                    sessao_caixa_id, status, status_fiscal, subtotal_bruto, taxa_entrega, taxa_servico, terminal_id, tipo, tipo_preco,
                    total, troco, valor_frete, versao, dia_operacional)
                """ + $"values ('{id:D}', 0, '{data}', '{Guid.NewGuid():D}', 'pdv', '{data}', 0, 0, 'nenhuma', '{data}', '{Guid.NewGuid():D}', "
                + $"'balcao', 42, 1, 'L01-C01-000042', '{Guid.NewGuid():D}', 1, 1, '{Guid.NewGuid():D}', 'suspensa', 'nao_aplicavel', 1000, 0, 0, "
                + $"'{Guid.NewGuid():D}', 'pdv', 'varejo', 1000, 0, 0, 0, '2026-12-28')");
            Executar(conexao, $"insert into vendas_suspensas_locais (venda_id, suspensa_em, suspensa_por_id) values ('{id:D}', '{data}', '{Guid.NewGuid():D}')");
            Executar(conexao, "PRAGMA foreign_keys = ON");
        }

        return (evento, payload, suspensa);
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

    private static void Executar(SqliteConnection conexao, string sql)
    {
        using var cmd = conexao.CreateCommand();
        cmd.CommandText = sql;
        cmd.ExecuteNonQuery();
    }
}
