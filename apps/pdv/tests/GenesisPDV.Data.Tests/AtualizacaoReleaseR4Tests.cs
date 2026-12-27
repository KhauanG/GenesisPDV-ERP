using GenesisPDV.Data.Outbox;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Infrastructure;
using Microsoft.EntityFrameworkCore.Migrations;

namespace GenesisPDV.Data.Tests;

/// <summary>
/// A atualização direta para a 0.15.0 (release R4; Fase 3, F3-B53) do banco do caixa instalado: o do 0.13.0 (que pula a
/// R3 inteira) e o do 0.14.x, cada um com uma venda pendente na fila, na versão que ele grava (a v1 e a v2), e o último
/// anúncio da nuvem que ele guardou: o <c>[1, 2]</c> da API desde a R3 nos dois (o caixa grava o anúncio como chega, e o
/// 0.13.0 ligado à API da R3 também o tem). Pela inicialização de verdade (<see cref="InicializadorBanco"/>): a cópia de
/// antes da migração, as migrações da onda R4 (<c>PessoasLocais</c>, <c>CascosEmprestados</c>, <c>TrocasVales</c>; e, no
/// 0.13.0, as da R3) depois das da tag instalada, as tabelas locais novas vazias, a venda pendente intacta (sobe igual, na
/// versão em que foi gravada) e o anúncio de antes guardado: até o primeiro handshake o caixa grava a v2 e abre a R3 (o
/// que veio do 0.13.0 também, com o espelho da R3 recém-migrado), e os recursos da onda R4 ficam fechados; com a v3
/// anunciada, eles abrem e a venda nova vai na v3.
/// </summary>
public class AtualizacaoReleaseR4Tests
{
    /// <summary>Última migração do <c>pdv-v0.13.0</c>.</summary>
    private const string MigracaoPdv0130 = "20261111184626_FaseDois";

    /// <summary>Última migração do <c>pdv-v0.14.0</c> e do <c>pdv-v0.14.1</c>.</summary>
    private const string MigracaoPdv0141 = "20261201192335_LogotipoLoja";

    /// <summary>O anúncio da API antes da R4, como o caixa o guardou: a v2 do <c>venda.finalizada</c> desde a R3.</summary>
    private const string AnuncioAntesDaR4 =
        "{\"venda.finalizada\":[1,2],\"vasilhame.movimentado\":[1],\"venda.cancelada\":[1],\"auditoria.registros\":[1]}";

    /// <summary>O anúncio da API da R4 (F3-B53): a v2 continua (D242), a v3 e os tipos novos entram.</summary>
    private const string AnuncioDaR4 =
        "{\"venda.finalizada\":[1,2,3],\"vasilhame.movimentado\":[1,2],\"venda.cancelada\":[1],\"auditoria.registros\":[1],"
        + "\"troca.registrada\":[1],\"vale.emitido\":[1],\"vale.utilizado\":[1],\"vale.cancelado\":[1],\"pessoa.criada_no_caixa\":[1]}";

    private static readonly int[] VersoesVendaDoPdv = [1, 2, 3];

    private static readonly string[] MigracoesDaR4 = ["20261225123942_PessoasLocais", "20261225171413_CascosEmprestados", "20261226054522_TrocasVales"];

    [Theory]
    [InlineData(MigracaoPdv0130, 1)]
    [InlineData(MigracaoPdv0141, 2)]
    public async Task Atualizacao_direta_para_a_015_guarda_a_fila_e_a_onda_r4_so_abre_com_o_anuncio(string migracaoInstalada, int versaoGravada)
    {
        using var banco = new BancoTemporario();
        await using (var db = banco.Fabrica.CreateDbContext())
        {
            await db.GetService<IMigrator>().MigrateAsync(migracaoInstalada, TestContext.Current.CancellationToken);
        }

        var evento = Guid.NewGuid().ToString("D");
        var payload = $"{{\"vendas\":{{\"id\":\"{Guid.NewGuid():D}\",\"numero\":41}}}}";
        // Os dois guardaram o anúncio da API da R3 (`[1, 2]`): o 0.13.0 grava a v1 por não conhecer a v2, mas guarda a lista
        // como ela chegou no handshake.
        const string anuncio = AnuncioAntesDaR4;
        using (var conexao = banco.AbrirConexao())
        {
            Executar(conexao, $"insert into estado_conexao (id, online, versoes_schema_nuvem) values (1, 1, '{anuncio}')");
            Executar(conexao, "insert into eventos_saida (id, sequencia_terminal, tipo, versao_schema, agregado_tipo, agregado_id, ocorrido_em, criado_em, "
                + $"payload, payload_sha256, status, tentativas, dependencias) values ('{evento}', 41, 'venda.finalizada', {versaoGravada}, 'venda', "
                + $"'{Guid.NewGuid():D}', '2026-12-27T12:00:00.000Z', '2026-12-27T12:00:00.000Z', '{payload}', '{new string('b', 64)}', 'pendente', 3, '[]')");
        }

        var resultado = await banco.InicializarAsync();

        // A cópia de antes da migração (a volta do F3-B52c) e as migrações da onda R4, na ordem, depois das da tag instalada
        // (e, no 0.13.0, das da R3). As de blocos seguintes também entram no InicializarAsync e não contam aqui.
        Assert.False(resultado.BancoNovo);
        Assert.NotNull(resultado.ArquivoBackup);
        Assert.True(File.Exists(resultado.ArquivoBackup), resultado.ArquivoBackup);
        Assert.All(resultado.MigracoesAplicadas, m => Assert.True(string.CompareOrdinal(m, migracaoInstalada) > 0, m));
        Assert.Equal(MigracoesDaR4, resultado.MigracoesAplicadas.Where(m => string.CompareOrdinal(m, MigracoesDaR4[^1]) <= 0).TakeLast(3));
        Assert.Equal(versaoGravada == 1, resultado.MigracoesAplicadas.Contains("20261126035525_FaseTres"));
        foreach (var tabela in new[] { "pessoas_locais", "cascos_emprestados_venda", "trocas", "itens_troca", "movimentos_vale", "alteracoes_adiadas", "vales_tentativas" })
        {
            Assert.Equal(0L, banco.Escalar($"select count(*) from {tabela}"));
        }

        // A venda pendente sobe igual: o status, a versão, o payload e as tentativas.
        Assert.Equal(("pendente", (long)versaoGravada, payload, 3L), (
            (string)banco.Escalar($"select status from eventos_saida where id = '{evento}'")!,
            (long)banco.Escalar($"select versao_schema from eventos_saida where id = '{evento}'")!,
            (string)banco.Escalar($"select payload from eventos_saida where id = '{evento}'")!,
            (long)banco.Escalar($"select tentativas from eventos_saida where id = '{evento}'")!));

        // Até o primeiro handshake, o anúncio de antes vale: a venda nova sai na v2 (também no banco vindo do 0.13.0, que
        // agora conhece a v2), a R3 abre e a onda R4 fica fechada.
        var guardado = (string?)banco.Escalar("select versoes_schema_nuvem from estado_conexao");
        Assert.Equal(anuncio, guardado);
        Assert.Equal(2, GravadorOutbox.VersaoParaGravar(guardado, "venda.finalizada", VersoesVendaDoPdv));
        Assert.True(GravadorOutbox.RecursoDisponivel(guardado, "venda.finalizada", 2));
        Assert.False(GravadorOutbox.RecursoDisponivel(guardado, "venda.finalizada", 3));
        Assert.False(GravadorOutbox.RecursoDisponivel(guardado, "vasilhame.movimentado", 2));
        Assert.False(GravadorOutbox.RecursoDisponivel(guardado, "troca.registrada", 1));

        // O handshake com a API da R4: a onda abre e a venda nova vai na v3.
        Assert.Equal(3, GravadorOutbox.VersaoParaGravar(AnuncioDaR4, "venda.finalizada", VersoesVendaDoPdv));
        Assert.True(GravadorOutbox.RecursoDisponivel(AnuncioDaR4, "venda.finalizada", 3));
        Assert.True(GravadorOutbox.RecursoDisponivel(AnuncioDaR4, "venda.finalizada", 2));
        Assert.True(GravadorOutbox.RecursoDisponivel(AnuncioDaR4, "troca.registrada", 1));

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
