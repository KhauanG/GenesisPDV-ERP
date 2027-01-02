using GenesisPDV.Core.Vendas;
using GenesisPDV.Data.Manutencao;
using GenesisPDV.Data.Repositorios;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;

namespace GenesisPDV.Data.Tests;

/// <summary>
/// A atualização direta para a 0.17.0 (a release R6, a ressincronização em sombra; Fase 3, F3-B68; README › decisão 149)
/// do banco do caixa instalado: o da 0.16.1 (a última publicada, no mesmo esquema da 0.16.0) e o do 0.13.0 (o mais antigo
/// em uso), cada um com uma venda pendente na fila e o catálogo marcado para baixar de novo (o caixa antigo desligado no
/// meio de uma ressincronização). A 0.17.0 não traz migração: o banco da 0.16.1 abre sem migração e sem a cópia
/// <c>antes-migracao</c>, e a primeira troca em sombra não toca a fila. E a volta para a 0.16.1 (o caminho da R4,
/// F3-B52c): sem migração, não há backup a restaurar; o banco com uma troca ainda por limpar (as <c>__velho</c>, com a
/// venda em andamento) e a sombra pela metade continua o mesmo esquema EF que a 0.16.1 lê e grava, e
/// a 0.17.0 de volta arruma tudo na abertura. Desde o F4-B21 a árvore tem migração depois da 0.17.0
/// (<c>MigracoesDepoisDa0170</c>): o banco da 0.16.1 recebe só ela, com a cópia de antes.
/// </summary>
public class AtualizacaoPdv0170Tests
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    /// <summary>Última migração do <c>pdv-v0.13.0</c>.</summary>
    private const string MigracaoPdv0130 = "20261111184626_FaseDois";

    /// <summary>Última migração do <c>pdv-v0.16.0</c> e do <c>pdv-v0.16.1</c> (a da R5, F3-B63) e, sem migração nova, a da 0.17.0.</summary>
    private const string MigracaoPdv0161 = "20261228231452_OrcamentosCaixa";

    /// <summary>
    /// As migrações desta árvore depois da 0.17.0, na ordem: a <c>CreditoParcelas</c> (Fase 4, F4-B21), que só põe colunas
    /// no espelho <c>parcelas_credito_pessoas</c> e volta o cursor do <c>pessoas</c> (o do <c>catalogo</c>, que este teste
    /// olha, fica). Uma migração nova entra nesta lista.
    /// </summary>
    private static readonly string[] MigracoesDepoisDa0170 = ["20270102005100_CreditoParcelas"];

    [Theory]
    [InlineData(MigracaoPdv0161, 3)]
    [InlineData(MigracaoPdv0130, 1)]
    public async Task Atualizacao_direta_para_a_0170_guarda_a_fila_e_a_primeira_troca_em_sombra_nao_a_toca(string migracaoInstalada, int versaoGravada)
    {
        using var banco = new BancoTemporario();
        var (evento, payload) = await PrepararInstaladoAsync(banco, migracaoInstalada, versaoGravada);

        var resultado = await banco.InicializarAsync();

        Assert.False(resultado.BancoNovo);
        if (migracaoInstalada == MigracaoPdv0161)
        {
            // A 0.17.0 não trouxe migração (um caso fixo de propósito no PR-30); desde o F4-B21 a árvore tem as
            // `MigracoesDepoisDa0170`, e só elas rodam, com a cópia de antes.
            Assert.Equal(MigracoesDepoisDa0170, resultado.MigracoesAplicadas);
            Assert.True(File.Exists(resultado.ArquivoBackup), resultado.ArquivoBackup);
        }
        else
        {
            Assert.Equal(MigracaoPdv0161, resultado.MigracoesAplicadas[^(MigracoesDepoisDa0170.Length + 1)]);
            Assert.Equal(MigracoesDepoisDa0170, resultado.MigracoesAplicadas.TakeLast(MigracoesDepoisDa0170.Length));
            Assert.True(File.Exists(resultado.ArquivoBackup), resultado.ArquivoBackup);
        }

        // A marca da versão anterior continua: o ciclo da 0.17.0 a atende pela sombra.
        Assert.Equal(1L, banco.Escalar("select ressincronizar from estado_sincronizacao where fluxo = 'catalogo'"));
        await SombraRessincronizacao.CriarAsync(banco.Caminhos.ArquivoBanco, "catalogo", banco.Relogio.Agora, Ct);
        NaSombra(banco, "update r.sombra_controle set cursor = 7");
        var troca = await SombraRessincronizacao.TrocarAsync(banco.Caminhos.ArquivoBanco, banco.Relogio.Agora, ct: Ct);
        Assert.Equal((7L, 1L), (troca.Cursor, troca.Removidas));
        Assert.Equal(0L, banco.Escalar("select count(*) from marcas"));

        // A venda pendente sobe igual (o status, a versão, o payload e as tentativas).
        Assert.Equal(("pendente", (long)versaoGravada, payload, 3L), (
            (string)banco.Escalar($"select status from eventos_saida where id = '{evento}'")!,
            (long)banco.Escalar($"select versao_schema from eventos_saida where id = '{evento}'")!,
            (string)banco.Escalar($"select payload from eventos_saida where id = '{evento}'")!,
            (long)banco.Escalar($"select tentativas from eventos_saida where id = '{evento}'")!));
        await using var depois = banco.Fabrica.CreateDbContext();
        Assert.Empty(await depois.Database.GetPendingMigrationsAsync(Ct));
    }

    [Fact]
    public async Task Volta_para_a_0161_le_o_banco_com_a_troca_por_limpar_e_a_0170_de_volta_arruma_na_abertura()
    {
        using var banco = new BancoTemporario();
        await PrepararInstaladoAsync(banco, MigracaoPdv0161, 3);
        await banco.InicializarAsync();
        // A 0.17.0 trocou o catálogo com a venda em andamento (as `__velho` ficam até o caixa livre)
        // e começou a sombra de outro fluxo, que ficou pela metade.
        Executar(banco, Marca("019a0170-0000-7000-8000-0000000000b2", 2, "MARCA GRANDE", 6));
        Clonar(banco, 2_100);
        await SombraRessincronizacao.CriarAsync(banco.Caminhos.ArquivoBanco, "catalogo", banco.Relogio.Agora, Ct);
        NaSombra(banco, "insert into r.marcas select * from main.marcas; update r.sombra_controle set cursor = 7");
        var repo = new RepositorioVendas(banco.Fabrica, banco.Relogio);
        var venda = Venda.Iniciar(Guid.CreateVersion7(), await repo.ReservarNumeroVendaAsync(Ct),
            new ContextoVenda(Guid.CreateVersion7(), Guid.CreateVersion7(), 1, Guid.CreateVersion7(), 2, null), Guid.CreateVersion7(), banco.Relogio.Agora);
        await repo.SalvarEmAndamentoAsync(venda, ct: Ct);
        await SombraRessincronizacao.TrocarAsync(banco.Caminhos.ArquivoBanco, banco.Relogio.Agora, ct: Ct);
        Assert.True((await SombraRessincronizacao.LimparAsync(banco.Caminhos.ArquivoBanco, ct: Ct)).Pendente);
        await SombraRessincronizacao.CriarAsync(banco.Caminhos.ArquivoBanco, "pessoas", banco.Relogio.Agora, Ct);
        Assert.Equal(1L, banco.Escalar("select count(*) from sqlite_master where name = 'marcas__velho'"));

        // A 0.16.1: o mesmo histórico de migrações (nenhuma pendente, nada a restaurar) e o modelo EF lê e grava os espelhos
        // trocados (o pull dela é o upsert por versão; os índices de nome provisório, quando há, valem como os do modelo).
        // O modelo aqui é o desta árvore, com as `MigracoesDepoisDa0170` (a volta de uma versão com migração restaura a cópia
        // de antes, o caminho da R4 que o `AtualizacaoReleaseR4Tests` cobre); o que este caso fixa é a troca em sombra.
        SqliteConnection.ClearAllPools();
        await using (var db = banco.Fabrica.CreateDbContext())
        {
            Assert.Empty(await db.Database.GetPendingMigrationsAsync(Ct));
            Assert.Equal(MigracoesDepoisDa0170[^1], (await db.Database.GetAppliedMigrationsAsync(Ct)).Last());
            Assert.Equal(MigracoesDepoisDa0170[^1], db.Database.GetMigrations().Last());
            Assert.Equal(2_102, await db.Set<Entidades.MarcaRegistro>().CountAsync(Ct));
        }

        Executar(banco, Marca("019a0170-0000-7000-8000-0000000000b3", 3, "DA 0.16.1", 8)
            + " on conflict (id) do update set descricao = excluded.descricao, versao = excluded.versao where excluded.versao > marcas.versao");
        Assert.Equal("ok", banco.Escalar("pragma integrity_check"));

        // A 0.17.0 de volta: a abertura descarta as `__velho` (ninguém vende ainda) e devolve os nomes do modelo; a sombra
        // pela metade fica para o ciclo (sem migração pendente), que a descarta se o fluxo não estiver mais marcado.
        SqliteConnection.ClearAllPools();
        var reaberto = await banco.InicializarAsync();
        Assert.Empty(reaberto.MigracoesAplicadas);
        Assert.Equal(0L, banco.Escalar("select count(*) from sqlite_master where name like '%\\_\\_velho' escape '\\' or name like '%\\_g1' escape '\\'"));
        Assert.Equal(2_103L, banco.Escalar("select count(*) from marcas"));
        Assert.True(File.Exists(SombraRessincronizacao.Caminho(banco.Caminhos.ArquivoBanco)));
    }

    /// <summary>
    /// O banco do caixa instalado: migrado até <paramref name="migracaoInstalada"/>, a venda pendente na fila (na
    /// <paramref name="versaoGravada"/>), uma marca no catálogo e o catálogo marcado para baixar de novo, com a carga feita.
    /// </summary>
    private static async Task<(string Evento, string Payload)> PrepararInstaladoAsync(BancoTemporario banco, string migracaoInstalada, int versaoGravada)
    {
        await using (var db = banco.Fabrica.CreateDbContext())
        {
            await db.GetService<IMigrator>().MigrateAsync(migracaoInstalada, Ct);
        }

        var evento = Guid.NewGuid().ToString("D");
        var payload = $"{{\"vendas\":{{\"id\":\"{Guid.NewGuid():D}\",\"numero\":41}}}}";
        Executar(banco, "insert into eventos_saida (id, sequencia_terminal, tipo, versao_schema, agregado_tipo, agregado_id, ocorrido_em, criado_em, "
            + $"payload, payload_sha256, status, tentativas, dependencias) values ('{evento}', 41, 'venda.finalizada', {versaoGravada}, 'venda', "
            + $"'{Guid.NewGuid():D}', '2026-12-29T12:00:00.000Z', '2026-12-29T12:00:00.000Z', '{payload}', '{new string('b', 64)}', 'pendente', 3, '[]')");
        Executar(banco, Marca("019a0170-0000-7000-8000-0000000000b1", 1, "MARCA QUE SAIU DO FILTRO", 5));
        Executar(banco, "insert into estado_sincronizacao (fluxo, cursor, carga_inicial_concluida, linhas_recebidas, ressincronizar) values ('catalogo', 5, 1, 1, 1) "
            + "on conflict (fluxo) do update set cursor = 5, carga_inicial_concluida = 1, ressincronizar = 1");
        return (evento, payload);
    }

    private const string Hora = "2026-12-30T12:00:00.000Z";

    private static string Marca(string id, int codigo, string descricao, long versao) =>
        "insert into marcas (id, codigo, descricao, sem_marca, exibe_site, ordem, criado_em, atualizado_em, versao) "
        + $"values ('{id}', {codigo}, '{descricao}', 0, 0, 0, '{Hora}', '{Hora}', {versao})";

    /// <summary>Marcas clonadas (a troca renomeia a tabela com mais linhas que o limite da regravação).</summary>
    private static void Clonar(BancoTemporario banco, int quantas)
    {
        using var conexao = banco.AbrirConexao();
        using var tx = conexao.BeginTransaction();
        using var cmd = conexao.CreateCommand();
        cmd.Transaction = tx;
        cmd.CommandText = "insert into marcas (id, codigo, descricao, sem_marca, exibe_site, ordem, criado_em, atualizado_em, versao) "
            + $"values ($id, $codigo, $descricao, 0, 0, 0, '{Hora}', '{Hora}', 6)";
        var id = cmd.Parameters.Add("$id", SqliteType.Text);
        var codigo = cmd.Parameters.Add("$codigo", SqliteType.Integer);
        var descricao = cmd.Parameters.Add("$descricao", SqliteType.Text);
        for (var i = 0; i < quantas; i++)
        {
            id.Value = Guid.CreateVersion7().ToString("D");
            codigo.Value = 1_000 + i;
            descricao.Value = $"MARCA {i}";
            cmd.ExecuteNonQuery();
        }

        tx.Commit();
    }

    /// <summary>SQL com a sombra anexada como <c>r</c>.</summary>
    private static void NaSombra(BancoTemporario banco, string sql)
    {
        using var conexao = new SqliteConnection(new SqliteConnectionStringBuilder { DataSource = banco.Caminhos.ArquivoBanco, Pooling = false }.ToString());
        conexao.Open();
        using var cmd = conexao.CreateCommand();
        cmd.CommandText = $"ATTACH DATABASE '{SombraRessincronizacao.Caminho(banco.Caminhos.ArquivoBanco)}' AS r; {sql}";
        cmd.ExecuteNonQuery();
    }

    private static void Executar(BancoTemporario banco, string sql)
    {
        using var conexao = banco.AbrirConexao();
        using var cmd = conexao.CreateCommand();
        cmd.CommandText = sql;
        cmd.ExecuteNonQuery();
    }
}
