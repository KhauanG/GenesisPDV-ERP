using System.IO.Compression;
using System.Text.Json;
using GenesisPDV.Core.Comum;
using GenesisPDV.Core.Produtos;
using GenesisPDV.Core.Vendas;
using GenesisPDV.Data.Backup;
using GenesisPDV.Data.Entidades;
using GenesisPDV.Data.Repositorios;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;

namespace GenesisPDV.Data.Tests;

/// <summary>
/// Backup local e restauração (PDV 32.5; SYNC 22.1; Fase 1C, C17): o arquivo compactado e consistente com o
/// <c>ultimo_backup_em</c> dele, a pasta secundária, a retenção de 7 dias + 1 por semana, o <c>encerramento.json</c> que a
/// inicialização apaga, a restauração (validação, banco em uso guardado, token atual mantido, auditoria, restauração
/// pendente) e o salto offline de +1000 do "modo restaurado".
/// </summary>
public class BackupLocalTests
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private sealed class RelogioFixo(DateTimeOffset agora) : IRelogio
    {
        public DateTimeOffset Agora { get; set; } = agora;
    }

    private static readonly Guid Terminal = Guid.Parse("01a18751-a521-7238-b924-56de3eb13b90");

    private static async Task<(BancoTemporario Banco, RelogioFixo Relogio, BackupLocal Backup)> AtivadoAsync()
    {
        var banco = new BancoTemporario();
        await banco.InicializarAsync();
        var relogio = new RelogioFixo(new DateTimeOffset(2026, 11, 4, 12, 0, 0, TimeSpan.Zero));
        await new RepositorioTerminal(banco.Fabrica, relogio).RegistrarAtivacaoAsync(
            new DadosAtivacao(
                new IdentidadeTerminal
                {
                    TerminalId = Terminal,
                    EmpresaCodigo = 100001,
                    LojaId = Guid.CreateVersion7(),
                    CaixaId = Guid.CreateVersion7(),
                    NumeroCaixa = 2,
                    UrlApi = "https://api.exemplo",
                    TokenProtegido = [1, 2, 3],
                    AtivadoEm = relogio.Agora,
                    NomeMaquina = "CAIXA02",
                },
                new Dictionary<string, long> { [SequenciaLocal.Venda] = 100, [SequenciaLocal.Vale] = 8 },
                null,
                new Dictionary<string, string>()),
            Ct);
        return (banco, relogio, new BackupLocal(banco.Fabrica, banco.Caminhos, relogio));
    }

    private static async Task DefinirSequenciaAsync(BancoTemporario banco, string chave, long valor)
    {
        await using var db = banco.Fabrica.CreateDbContext();
        await db.SequenciasLocais.Where(s => s.Chave == chave).ExecuteUpdateAsync(s => s.SetProperty(x => x.UltimoValor, valor), Ct);
    }

    private static long Sequencia(BancoTemporario banco, string chave) =>
        (long)banco.Escalar($"select ultimo_valor from sequencias_locais where chave = '{chave}'")!;

    /// <summary>Abre o backup compactado num temporário e devolve um valor dele.</summary>
    private static object? EscalarNoBackup(string arquivo, string sql)
    {
        var temporario = Path.Combine(Path.GetTempPath(), $"backup-{Guid.NewGuid():N}.db");
        try
        {
            using (var entrada = File.OpenRead(arquivo))
            using (var gzip = new GZipStream(entrada, CompressionMode.Decompress))
            using (var saida = File.Create(temporario))
            {
                gzip.CopyTo(saida);
            }

            using var c = new SqliteConnection($"Data Source={temporario};Mode=ReadOnly;Pooling=False");
            c.Open();
            using var cmd = c.CreateCommand();
            cmd.CommandText = sql;
            return cmd.ExecuteScalar();
        }
        finally
        {
            File.Delete(temporario);
        }
    }

    [Fact]
    public async Task Backup_compactado_consistente_com_o_proprio_ultimo_backup_em_e_a_copia_secundaria()
    {
        var (banco, relogio, backup) = await AtivadoAsync();
        using var _ = banco;
        var secundaria = Path.Combine(banco.Raiz, "pendrive");
        await new RepositorioTerminal(banco.Fabrica, relogio).GravarConfiguracaoAsync(BackupLocal.ChavePastaSecundaria, secundaria, ct: Ct);

        var r = await backup.FazerAsync(MotivosBackup.Periodico, Ct);
        Assert.Equal(Path.Combine(banco.Caminhos.PastaBackup, "pdv-20261104-120000-000-periodico.db.gz"), r.Arquivo);
        Assert.Equal(BackupLocal.Sha256(r.Arquivo), r.Sha256);
        Assert.Equal("ok", EscalarNoBackup(r.Arquivo, "PRAGMA integrity_check;"));
        Assert.Equal("delete", EscalarNoBackup(r.Arquivo, "PRAGMA journal_mode;"));
        // O ultimo_backup_em do arquivo é o dele (22.1, prova de que nada se perdeu), e o banco em uso também ganha.
        Assert.Equal("2026-11-04T12:00:00.000Z", EscalarNoBackup(r.Arquivo, "select ultimo_backup_em from identidade_terminal"));
        Assert.Equal("2026-11-04T12:00:00.000Z", banco.Escalar("select ultimo_backup_em from identidade_terminal"));
        // Na secundária, a subpasta do terminal (a pasta de rede pode ser de vários caixas).
        Assert.Equal(Path.Combine(secundaria, Terminal.ToString("D"), Path.GetFileName(r.Arquivo)), r.CopiaSecundaria);
        Assert.Equal(r.Sha256, BackupLocal.Sha256(r.CopiaSecundaria!));
        // Nenhum temporário fica para trás; a lista junta as duas pastas sem repetir e vem do mais novo para o mais antigo.
        Assert.Equal([Path.GetFileName(r.Arquivo)], Directory.GetFiles(banco.Caminhos.PastaBackup).Select(Path.GetFileName));
        relogio.Agora = relogio.Agora.AddHours(2);
        var segundo = await backup.FazerAsync(MotivosBackup.Fechamento, Ct);
        var lista = await backup.ListarAsync(Ct);
        Assert.Equal([segundo.Arquivo, r.Arquivo], lista.Where(a => a.Caminho.StartsWith(banco.Caminhos.PastaBackup, StringComparison.Ordinal)).Select(a => a.Caminho));
        Assert.Equal([MotivosBackup.Fechamento, MotivosBackup.Periodico], lista.Select(a => a.Motivo).Distinct());
    }

    /// <summary>
    /// Central do PDV, bloco G11 (aba 8 Backup): o "Fazer backup agora" tem o motivo <c>manual</c>, vai para as duas pastas,
    /// e a lista diz onde está cada cópia (a do PDV e a da secundária).
    /// </summary>
    [Fact]
    public async Task Backup_manual_vai_as_duas_pastas_e_a_lista_diz_onde_esta_cada_copia()
    {
        var (banco, relogio, backup) = await AtivadoAsync();
        using var _ = banco;
        var secundaria = Path.Combine(banco.Raiz, "pendrive");
        await new RepositorioTerminal(banco.Fabrica, relogio).GravarConfiguracaoAsync(BackupLocal.ChavePastaSecundaria, secundaria, ct: Ct);
        var r = await backup.FazerAsync(MotivosBackup.Manual, Ct);
        Assert.EndsWith("-manual.db.gz", r.Arquivo, StringComparison.Ordinal);
        Assert.NotNull(r.CopiaSecundaria);

        var lista = await backup.ListarAsync(Ct);
        Assert.Equal(2, lista.Count);
        Assert.All(lista, a => Assert.Equal(MotivosBackup.Manual, a.Motivo));
        Assert.Equal(r.Arquivo, Assert.Single(lista, a => !a.NaSecundaria).Caminho);
        Assert.Equal(r.CopiaSecundaria, Assert.Single(lista, a => a.NaSecundaria).Caminho);
    }

    /// <summary>
    /// Plano G11: o backup manual respeita a retenção, nas duas pastas, como o periódico: os de mais de 7 dias ficam um por
    /// semana (o mais novo), os manuais antigos também saem.
    /// </summary>
    [Fact]
    public async Task Backup_manual_aplica_a_retencao_nas_duas_pastas()
    {
        var (banco, relogio, backup) = await AtivadoAsync();
        using var _ = banco;
        var secundaria = Path.Combine(banco.Raiz, "pendrive");
        await new RepositorioTerminal(banco.Fabrica, relogio).GravarConfiguracaoAsync(BackupLocal.ChavePastaSecundaria, secundaria, ct: Ct);
        var daSecundaria = Path.Combine(secundaria, Terminal.ToString("D"));
        Directory.CreateDirectory(daSecundaria);
        // Na mesma semana, com mais de 7 dias: fica só o mais novo (8 dias); o de 40 dias sai (passa das 4 semanas).
        var antigos = new[] { (8.0, MotivosBackup.Manual), (8.5, MotivosBackup.Manual), (9.0, MotivosBackup.Periodico), (40.0, MotivosBackup.Manual) };
        foreach (var pasta in new[] { banco.Caminhos.PastaBackup, daSecundaria })
        {
            foreach (var (dias, motivo) in antigos)
            {
                await File.WriteAllTextAsync(Path.Combine(pasta, BackupLocal.NomeArquivo(relogio.Agora.AddDays(-dias), motivo) + ".gz"), "x", Ct);
            }
        }

        var r = await backup.FazerAsync(MotivosBackup.Manual, Ct);
        Assert.NotNull(r.CopiaSecundaria);
        foreach (var pasta in new[] { banco.Caminhos.PastaBackup, daSecundaria })
        {
            var ficaram = BackupLocal.Listar(pasta).Select(a => (Math.Round((relogio.Agora - a.FeitoEm).TotalDays, 1), a.Motivo)).ToList();
            Assert.Equal([(0.0, MotivosBackup.Manual), (8.0, MotivosBackup.Manual)], ficaram);
        }
    }

    [Fact]
    public async Task Pasta_secundaria_fora_do_ar_nao_impede_o_backup()
    {
        var (banco, relogio, backup) = await AtivadoAsync();
        using var _ = banco;
        // Um arquivo no lugar da pasta: a cópia falha (pendrive fora), o principal fica e o log registra.
        var bloqueio = Path.Combine(banco.Raiz, "nao-e-pasta");
        await File.WriteAllTextAsync(bloqueio, "x", Ct);
        await new RepositorioTerminal(banco.Fabrica, relogio).GravarConfiguracaoAsync(BackupLocal.ChavePastaSecundaria, bloqueio, ct: Ct);
        var r = await backup.FazerAsync(MotivosBackup.Periodico, Ct);
        Assert.True(File.Exists(r.Arquivo));
        Assert.Null(r.CopiaSecundaria);
        Assert.Equal(1L, banco.Escalar("select count(*) from log_local where origem = 'backup' and nivel = 'aviso'"));
    }

    [Fact]
    public void Retencao_mantem_7_dias_e_o_mais_novo_de_cada_semana_ate_4_semanas()
    {
        using var banco = new BancoTemporario();
        var agora = new DateTimeOffset(2026, 11, 30, 12, 0, 0, TimeSpan.Zero);
        var backup = new BackupLocal(banco.Fabrica, banco.Caminhos, new RelogioFixo(agora));
        var dias = new[] { 0.5, 3, 6.9, 7.5, 9, 13, 15, 20, 22, 27, 29, 40 };
        foreach (var d in dias)
        {
            File.WriteAllText(Path.Combine(banco.Caminhos.PastaBackup, BackupLocal.NomeArquivo(agora.AddDays(-d), MotivosBackup.Periodico) + ".gz"), "x");
        }

        File.WriteAllText(Path.Combine(banco.Caminhos.PastaBackup, "anotacoes.txt"), "não é backup");
        var apagados = backup.AplicarRetencao(banco.Caminhos.PastaBackup, agora);
        var ficaram = BackupLocal.Listar(banco.Caminhos.PastaBackup).Select(a => Math.Round((agora - a.FeitoEm).TotalDays, 1)).ToList();
        // Hoje é segunda. Até 7 dias, todos; depois, o mais novo de cada uma das 4 semanas do calendário anteriores: 7,5 (a
        // segunda passada), 9, 15 e 22; o de 29 dias já é da quinta.
        Assert.Equal([0.5, 3, 6.9, 7.5, 9, 15, 22], ficaram);
        Assert.Equal(5, apagados.Count);
        Assert.True(File.Exists(Path.Combine(banco.Caminhos.PastaBackup, "anotacoes.txt")));
    }

    [Fact]
    public void Retencao_todo_dia_por_60_dias_guarda_sempre_um_backup_de_cada_uma_das_4_semanas_anteriores()
    {
        // O defeito da 0.14.0: com a semana contada a partir de hoje, o semanal de ontem era apagado hoje e, no uso real (um
        // backup por dia, a retenção todo dia), nunca havia nada com mais de 8 dias.
        using var banco = new BancoTemporario();
        var inicio = new DateTimeOffset(2026, 9, 2, 12, 0, 0, TimeSpan.Zero);
        var relogio = new RelogioFixo(inicio);
        var backup = new BackupLocal(banco.Fabrica, banco.Caminhos, relogio);
        for (var dia = 0; dia < 60; dia++)
        {
            var agora = inicio.AddDays(dia);
            File.WriteAllText(Path.Combine(banco.Caminhos.PastaBackup, BackupLocal.NomeArquivo(agora, MotivosBackup.Periodico) + ".gz"), "x");
            backup.AplicarRetencao(banco.Caminhos.PastaBackup, agora);
            var idades = BackupLocal.Listar(banco.Caminhos.PastaBackup).Select(a => (agora - a.FeitoEm).TotalDays).ToList();
            Assert.Equal(Math.Min(dia, 7) + 1, idades.Count(i => i <= 7));
            if (dia < 35)
            {
                continue;
            }

            // Um de cada semana: o mais antigo tem de 22 a 28 dias, e nada passa disso.
            Assert.InRange(idades.Max(), 22, 28);
            Assert.InRange(idades.Count(i => i > 7), 3, 4);
        }
    }

    [Fact]
    public async Task Pasta_secundaria_comum_a_dois_caixas_nao_mistura_lista_nem_retencao()
    {
        var (banco, relogio, backup) = await AtivadoAsync();
        using var _ = banco;
        var rede = Path.Combine(banco.Raiz, "servidor", "backup-pdv");
        await new RepositorioTerminal(banco.Fabrica, relogio).GravarConfiguracaoAsync(BackupLocal.ChavePastaSecundaria, rede, ct: Ct);
        // O caixa 01 grava na mesma pasta de rede, na subpasta dele: dois semanais com mais de 7 dias, na mesma semana.
        var outro = Path.Combine(rede, Guid.CreateVersion7().ToString("D"));
        Directory.CreateDirectory(outro);
        var doOutro = new[] { 8, 9 }.Select(d => Path.Combine(outro, BackupLocal.NomeArquivo(relogio.Agora.AddDays(-d), MotivosBackup.Periodico) + ".gz")).ToList();
        foreach (var a in doOutro)
        {
            await File.WriteAllTextAsync(a, "x", Ct);
        }

        // Também um arquivo solto na raiz (de uma versão que não usava a subpasta): nem a lista nem a retenção o veem.
        var solto = Path.Combine(rede, BackupLocal.NomeArquivo(relogio.Agora.AddDays(-9), MotivosBackup.Periodico) + ".gz");
        await File.WriteAllTextAsync(solto, "x", Ct);

        var r = await backup.FazerAsync(MotivosBackup.Periodico, Ct);
        Assert.Equal(Path.Combine(rede, Terminal.ToString("D")), Path.GetDirectoryName(r.CopiaSecundaria));
        Assert.All(doOutro.Append(solto), a => Assert.True(File.Exists(a), a));
        var lista = await backup.ListarAsync(Ct);
        Assert.Equal(2, lista.Count);
        Assert.All(lista, a => Assert.Equal(Path.GetFileName(r.Arquivo), a.Nome));
    }

    [Fact]
    public async Task Retencao_nunca_apaga_o_banco_guardado_antes_de_uma_restauracao()
    {
        var (banco, relogio, backup) = await AtivadoAsync();
        using var _ = banco;
        var guardado = Path.Combine(banco.Caminhos.PastaBackup, BackupLocal.NomeArquivo(relogio.Agora.AddDays(-9), MotivosBackup.AntesRestauracao) + ".gz");
        var semanal = Path.Combine(banco.Caminhos.PastaBackup, BackupLocal.NomeArquivo(relogio.Agora.AddDays(-8), MotivosBackup.Periodico) + ".gz");
        var velho = Path.Combine(banco.Caminhos.PastaBackup, BackupLocal.NomeArquivo(relogio.Agora.AddDays(-60), MotivosBackup.AntesRestauracao) + ".gz");
        foreach (var a in new[] { guardado, semanal, velho })
        {
            await File.WriteAllTextAsync(a, "x", Ct);
        }

        // O periódico de 8 dias é o mais novo da semana 1: o antes-restauracao de 9 dias, na mesma semana, também fica, e o
        // de 60 dias (fora das 4 semanas) também.
        await backup.FazerAsync(MotivosBackup.Periodico, Ct);
        Assert.True(File.Exists(guardado));
        Assert.True(File.Exists(semanal));
        Assert.True(File.Exists(velho));
    }

    [Fact]
    public void Retencao_guarda_a_copia_de_antes_da_ultima_atualizacao_ate_a_migracao_seguinte()
    {
        // A volta à versão anterior depois de atualizar bem (F2 do Restaurar backup, decisão 137) só existe com essa cópia:
        // o defeito achado no décimo dia, com backups periódicos todo dia, ainda tem por onde voltar.
        using var banco = new BancoTemporario();
        var pasta = banco.Caminhos.PastaBackup;
        var atualizacao = new DateTimeOffset(2026, 11, 2, 9, 0, 0, TimeSpan.Zero);
        var antesMigracao = Path.Combine(pasta, BackupLocal.NomeArquivo(atualizacao, MotivosBackup.AntesMigracao));
        File.WriteAllText(antesMigracao, "x");
        var relogio = new RelogioFixo(atualizacao);
        var backup = new BackupLocal(banco.Fabrica, banco.Caminhos, relogio);
        for (var dia = 0; dia < 60; dia++)
        {
            var agora = atualizacao.AddDays(dia).AddHours(3);
            foreach (var hora in new[] { 0, 2, 4 })
            {
                File.WriteAllText(Path.Combine(pasta, BackupLocal.NomeArquivo(agora.AddHours(hora), MotivosBackup.Periodico) + ".gz"), "x");
            }

            backup.AplicarRetencao(pasta, agora.AddHours(4));
            Assert.True(File.Exists(antesMigracao), $"dia {dia}");
        }

        // Ela não toma o lugar do semanal da semana dela: a semana da atualização (já fora das 4) não guarda mais nada.
        var fim = atualizacao.AddDays(59).AddHours(7);
        Assert.DoesNotContain(BackupLocal.Listar(pasta), a => a.Motivo == MotivosBackup.Periodico && (fim - a.FeitoEm).TotalDays > 35);

        // A atualização seguinte grava outra cópia: a antiga passa a seguir a regra comum e sai.
        var seguinte = Path.Combine(pasta, BackupLocal.NomeArquivo(fim.AddMinutes(1), MotivosBackup.AntesMigracao));
        File.WriteAllText(seguinte, "x");
        var apagados = backup.AplicarRetencao(pasta, fim.AddMinutes(2));
        Assert.Contains(antesMigracao, apagados);
        Assert.True(File.Exists(seguinte));
    }

    [Fact]
    public async Task Marcador_de_encerramento_e_apagado_na_inicializacao_so_com_o_banco_integro()
    {
        var (banco, _, backup) = await AtivadoAsync();
        using var _b = banco;
        var saida = await backup.FazerAsync(MotivosBackup.Saida, Ct);
        MarcadorEncerramento.Gravar(banco.Caminhos.PastaDados, saida);
        Assert.True(MarcadorEncerramento.Confere(banco.Caminhos.PastaDados, saida.Arquivo));
        Assert.Equal(Path.GetFileName(saida.Arquivo), MarcadorEncerramento.Ler(banco.Caminhos.PastaDados)!.Arquivo);

        SqliteConnection.ClearAllPools();
        await File.WriteAllBytesAsync(banco.Caminhos.ArquivoBanco, [.. Enumerable.Repeat((byte)0x42, 8192)], Ct);
        await Assert.ThrowsAsync<BancoCorrompidoException>(() => InicializadorBanco.InicializarAsync(
            banco.Fabrica, banco.Caminhos.PastaBackup, DateTimeOffset.UtcNow, Ct, banco.Caminhos.PastaDados));
        Assert.NotNull(MarcadorEncerramento.Ler(banco.Caminhos.PastaDados));

        SqliteConnection.ClearAllPools();
        foreach (var arquivo in new[] { "", "-wal", "-shm" })
        {
            File.Delete(banco.Caminhos.ArquivoBanco + arquivo);
        }

        await InicializadorBanco.InicializarAsync(banco.Fabrica, banco.Caminhos.PastaBackup, DateTimeOffset.UtcNow, Ct, banco.Caminhos.PastaDados);
        Assert.Null(MarcadorEncerramento.Ler(banco.Caminhos.PastaDados));
    }

    [Fact]
    public async Task Restaurar_valida_guarda_o_banco_em_uso_mantem_o_token_e_deixa_a_restauracao_pendente()
    {
        var (banco, relogio, backup) = await AtivadoAsync();
        using var _ = banco;
        await DefinirSequenciaAsync(banco, SequenciaLocal.Evento, 1020);
        var antigo = await backup.FazerAsync(MotivosBackup.Periodico, Ct);

        // Depois do backup: mais eventos e o token rotacionado.
        relogio.Agora = relogio.Agora.AddHours(2);
        await DefinirSequenciaAsync(banco, SequenciaLocal.Evento, 1046);
        await DefinirSequenciaAsync(banco, SequenciaLocal.Venda, 126);
        await using (var db = banco.Fabrica.CreateDbContext())
        {
            await db.IdentidadeTerminal.ExecuteUpdateAsync(s => s.SetProperty(i => i.TokenProtegido, new byte[] { 9, 9, 9 }), Ct);
        }

        var restauracao = new RestauracaoBackup(banco.Fabrica, banco.Caminhos, backup, relogio);
        var r = await restauracao.RestaurarAsync(antigo.Arquivo, null, null, Ct);
        Assert.False(r.Pendente.BackupDeSaida);
        Assert.Equal((1020L, relogio.Agora), (r.Pendente.SequenciaBackup, r.Pendente.RestauradoEm));
        Assert.Equal(DateTimeOffset.Parse("2026-11-04T12:00:00Z", System.Globalization.CultureInfo.InvariantCulture), r.Pendente.UltimoBackupEm);
        Assert.Contains("-antes-restauracao.db.gz", r.BancoAnterior, StringComparison.Ordinal);

        Assert.Equal(1020L, Sequencia(banco, SequenciaLocal.Evento));
        Assert.Equal(100L, Sequencia(banco, SequenciaLocal.Venda));
        Assert.Equal("2026-11-04T14:00:00.000Z", banco.Escalar("select restaurado_em from identidade_terminal"));
        Assert.Equal("2026-11-04T12:00:00.000Z", banco.Escalar("select ultimo_backup_em from identidade_terminal"));
        Assert.Equal(new byte[] { 9, 9, 9 }, (byte[])banco.Escalar("select token_protegido from identidade_terminal")!);
        var pendente = JsonSerializer.Deserialize<RestauracaoPendente>(
            (string)banco.Escalar($"select valor from configuracao_terminal where chave = '{ChavesConfiguracaoTerminal.RestauracaoPendente}'")!)!;
        Assert.Equal(r.Pendente, pendente);
        Assert.Equal(1L, banco.Escalar("select count(*) from log_auditoria_local where acao = 'restaurar' and entidade = 'identidade_terminal'"));
        // O banco que estava em uso ficou guardado (com a sequência 1046).
        Assert.Equal(1046L, EscalarNoBackup(r.BancoAnterior!, "select ultimo_valor from sequencias_locais where chave = 'evento'"));
        Assert.Equal("ok", banco.Escalar("PRAGMA integrity_check;"));
    }

    [Fact]
    public async Task Restaurar_recusa_arquivo_invalido_e_backup_de_outro_terminal_sem_tocar_no_banco()
    {
        var (banco, relogio, backup) = await AtivadoAsync();
        using var _ = banco;
        var restauracao = new RestauracaoBackup(banco.Fabrica, banco.Caminhos, backup, relogio);
        var lixo = Path.Combine(banco.Caminhos.PastaBackup, BackupLocal.NomeArquivo(relogio.Agora, MotivosBackup.Periodico));
        await File.WriteAllBytesAsync(lixo, [.. Enumerable.Repeat((byte)0x42, 8192)], Ct);
        var e = await Assert.ThrowsAsync<RegraNegocioException>(() => restauracao.RestaurarAsync(lixo, null, null, Ct));
        Assert.Equal(RestauracaoBackup.MensagemInvalido, e.Message);

        var meu = await backup.FazerAsync(MotivosBackup.Periodico, Ct);
        using (var outro = new BancoTemporario())
        {
            await outro.InicializarAsync();
            var relogioOutro = new RelogioFixo(relogio.Agora);
            await new RepositorioTerminal(outro.Fabrica, relogioOutro).RegistrarAtivacaoAsync(
                new IdentidadeTerminal { TerminalId = Guid.CreateVersion7(), UrlApi = "https://api.exemplo", TokenProtegido = [7], AtivadoEm = relogio.Agora }, Ct);
            var doOutro = await new BackupLocal(outro.Fabrica, outro.Caminhos, relogioOutro).FazerAsync(MotivosBackup.Periodico, Ct);
            File.Copy(doOutro.Arquivo, Path.Combine(banco.Caminhos.PastaBackup, "pdv-20260101-000000-000-periodico.db.gz"));
        }

        e = await Assert.ThrowsAsync<RegraNegocioException>(() =>
            restauracao.RestaurarAsync(Path.Combine(banco.Caminhos.PastaBackup, "pdv-20260101-000000-000-periodico.db.gz"), null, null, Ct));
        Assert.Equal(RestauracaoBackup.MensagemOutroTerminal, e.Message);
        Assert.Equal(DBNull.Value, banco.Escalar("select restaurado_em from identidade_terminal"));
        // Nenhuma restauração recusada guardou o banco em uso nem deixou temporário.
        Assert.Equal(
            new[] { meu.Arquivo, Path.Combine(banco.Caminhos.PastaBackup, "pdv-20260101-000000-000-periodico.db.gz"), lixo }.Order(StringComparer.Ordinal),
            Directory.GetFiles(banco.Caminhos.PastaBackup).Order(StringComparer.Ordinal));
        Assert.Empty(Directory.GetFiles(banco.Caminhos.PastaDados, ".restaurando-*"));
    }

    [Fact]
    public async Task Conferir_recusa_antes_de_parar_o_caixa_e_conta_os_eventos_nao_enviados_do_banco_em_uso()
    {
        var (banco, relogio, backup) = await AtivadoAsync();
        using var _ = banco;
        var arquivo = await backup.FazerAsync(MotivosBackup.Periodico, Ct);
        await using (var db = banco.Fabrica.CreateDbContext())
        {
            foreach (var (seq, status) in new[] { (1L, StatusEventoSaida.Confirmado), (2L, StatusEventoSaida.Pendente), (3L, StatusEventoSaida.ErroTemporario) })
            {
                db.EventosSaida.Add(new EventoSaida
                {
                    Id = Guid.CreateVersion7(),
                    SequenciaTerminal = seq,
                    Tipo = "caixa.sangria",
                    VersaoSchema = 1,
                    AgregadoTipo = "sessao_caixa",
                    AgregadoId = Guid.CreateVersion7(),
                    OcorridoEm = relogio.Agora,
                    CriadoEm = relogio.Agora,
                    Payload = "{}",
                    PayloadSha256 = new string('0', 64),
                    Status = status,
                });
            }

            await db.SaveChangesAsync(Ct);
        }

        var restauracao = new RestauracaoBackup(banco.Fabrica, banco.Caminhos, backup, relogio);
        var c = await restauracao.ConferirAsync(arquivo.Arquivo, Ct);
        Assert.Equal((Terminal, 2), (c.TerminalId, c.EventosPendentesEmUso));
        Assert.Equal(DBNull.Value, banco.Escalar("select restaurado_em from identidade_terminal"));
        Assert.Empty(Directory.GetFiles(banco.Caminhos.PastaDados, ".restaurando-*"));
        var e = await Assert.ThrowsAsync<RegraNegocioException>(() => restauracao.ConferirAsync(arquivo.Arquivo + ".nao-existe", Ct));
        Assert.Contains("não existe", e.Message, StringComparison.Ordinal);
    }

    /// <summary>Uma venda de 1 item gravada na tela e, com <paramref name="suspender"/>, suspensa (F3-B23).</summary>
    private static async Task<Venda> VendaAsync(BancoTemporario banco, RelogioFixo relogio, bool suspender)
    {
        var repo = new RepositorioVendas(banco.Fabrica, relogio);
        var operador = Guid.CreateVersion7();
        var contexto = new ContextoVenda(Guid.CreateVersion7(), Guid.CreateVersion7(), 1, Guid.CreateVersion7(), 2, Guid.CreateVersion7());
        var venda = Venda.Iniciar(Guid.CreateVersion7(), await repo.ReservarNumeroVendaAsync(Ct), contexto, operador, relogio.Agora);
        venda.AdicionarItem(new ProdutoResolvido(new ProdutoVenda(Guid.CreateVersion7(), 1, null, "ÁGUA CRYSTAL 500ML", "UN", 3.49m)), 1m, "7891149103102", relogio.Agora);
        await repo.SalvarEmAndamentoAsync(venda, ct: Ct);
        if (suspender)
        {
            venda.Suspender();
            await repo.SuspenderAsync(venda, operador, null, null, Ct);
        }

        return venda;
    }

    [Fact]
    public async Task Conferir_conta_as_suspensas_do_banco_em_uso_e_as_do_backup_cada_uma_no_seu_lado()
    {
        var (banco, relogio, backup) = await AtivadoAsync();
        using var _ = banco;
        var restauracao = new RestauracaoBackup(banco.Fabrica, banco.Caminhos, backup, relogio);

        // O backup sem suspensa e, depois dele, uma suspensa no banco em uso: só o lado de agora conta.
        var semSuspensa = await backup.FazerAsync(MotivosBackup.Periodico, Ct);
        var suspensa = await VendaAsync(banco, relogio, suspender: true);
        var c = await restauracao.ConferirAsync(semSuspensa.Arquivo, Ct);
        Assert.Equal(((int?)1, (int?)0), (c.SuspensasEmUso, c.SuspensasBackup));

        // O backup com ela; no banco em uso, ela é excluída e fica só uma venda em andamento (status que não conta).
        relogio.Agora = relogio.Agora.AddHours(1);
        var comSuspensa = await backup.FazerAsync(MotivosBackup.Periodico, Ct);
        await using (var db = banco.Fabrica.CreateDbContext())
        {
            await db.Vendas.Where(v => v.Id == suspensa.Id).ExecuteUpdateAsync(s => s.SetProperty(v => v.ExcluidoEm, relogio.Agora), Ct);
        }

        await VendaAsync(banco, relogio, suspender: false);
        c = await restauracao.ConferirAsync(comSuspensa.Arquivo, Ct);
        Assert.Equal(((int?)0, (int?)1), (c.SuspensasEmUso, c.SuspensasBackup));
    }

    [Fact]
    public async Task Banco_em_uso_corrompido_com_a_identidade_legivel_mantem_o_token_atual_e_confere_o_terminal()
    {
        var (banco, relogio, backup) = await AtivadoAsync();
        using var _ = banco;
        var arquivo = await backup.FazerAsync(MotivosBackup.Periodico, Ct);
        await using (var db = banco.Fabrica.CreateDbContext())
        {
            await db.IdentidadeTerminal.ExecuteUpdateAsync(s => s.SetProperty(i => i.TokenProtegido, new byte[] { 9, 9, 9 }), Ct);
        }

        // Corrupção fora de identidade_terminal: o token rotacionado depois do backup não volta ao antigo.
        CorromperForaDaIdentidade(banco);
        var r = await new RestauracaoBackup(banco.Fabrica, banco.Caminhos, backup, relogio).RestaurarAsync(arquivo.Arquivo, null, null, Ct);
        Assert.Contains(".corrompido-", r.BancoAnterior, StringComparison.Ordinal);
        Assert.Equal(new byte[] { 9, 9, 9 }, (byte[])banco.Escalar("select token_protegido from identidade_terminal")!);
    }

    /// <summary>
    /// A página de <c>estado_conexao</c> (gravada a cada heartbeat) estragada no banco em uso: a <c>maior_hora_vista</c>
    /// não sai, mas o token pendente da rotação em curso (SYNC 3.7), lido antes e à parte, continua no arquivo restaurado.
    /// </summary>
    [Fact]
    public async Task Banco_em_uso_com_a_pagina_de_estado_conexao_corrompida_mantem_o_token_pendente()
    {
        var (banco, relogio, backup) = await AtivadoAsync();
        using var _ = banco;
        var arquivo = await backup.FazerAsync(MotivosBackup.Periodico, Ct);
        Assert.Equal(0L, EscalarNoBackup(arquivo.Arquivo, $"select count(*) from configuracao_terminal where chave = '{ChavesConfiguracaoTerminal.TokenPendente}'"));

        // Depois do backup: a rotação pedida e o token novo guardado como pendente.
        var pendenteEmUso = new Dictionary<string, string> { ["token"] = "dGVzdGU=", ["requisicao_id"] = Guid.CreateVersion7().ToString("D") };
        var terminal = new RepositorioTerminal(banco.Fabrica, relogio);
        await terminal.GravarConfiguracaoAsync(ChavesConfiguracaoTerminal.TokenPendente, pendenteEmUso, ct: Ct);
        await using (var db = banco.Fabrica.CreateDbContext())
        {
            await db.IdentidadeTerminal.ExecuteUpdateAsync(s => s.SetProperty(i => i.TokenProtegido, new byte[] { 9, 9, 9 }), Ct);
        }

        var esperado = (string)banco.Escalar($"select valor from configuracao_terminal where chave = '{ChavesConfiguracaoTerminal.TokenPendente}'")!;
        CorromperPaginaDaTabela(banco, "estado_conexao");
        var r = await new RestauracaoBackup(banco.Fabrica, banco.Caminhos, backup, relogio).RestaurarAsync(arquivo.Arquivo, null, null, Ct);
        Assert.Contains(".corrompido-", r.BancoAnterior, StringComparison.Ordinal);
        Assert.Equal(new byte[] { 9, 9, 9 }, (byte[])banco.Escalar("select token_protegido from identidade_terminal")!);
        Assert.Equal(esperado, banco.Escalar($"select valor from configuracao_terminal where chave = '{ChavesConfiguracaoTerminal.TokenPendente}'"));
    }

    /// <summary>
    /// Estraga só a página raiz de <paramref name="tabela"/> (o byte do tipo da página): o <c>SELECT</c> nela lança
    /// SQLITE_CORRUPT, e as outras tabelas continuam saindo na leitura direta.
    /// </summary>
    private static void CorromperPaginaDaTabela(BancoTemporario banco, string tabela)
    {
        SqliteConnection.ClearAllPools();
        long raiz, tamanho;
        using (var c = new SqliteConnection($"Data Source={banco.Caminhos.ArquivoBanco};Pooling=False"))
        {
            c.Open();
            using var cmd = c.CreateCommand();
            cmd.CommandText = "PRAGMA wal_checkpoint(TRUNCATE); PRAGMA journal_mode=DELETE;";
            cmd.ExecuteNonQuery();
            cmd.CommandText = $"SELECT rootpage FROM sqlite_master WHERE type = 'table' AND name = '{tabela}';";
            raiz = (long)cmd.ExecuteScalar()!;
            cmd.CommandText = "PRAGMA page_size;";
            tamanho = (long)cmd.ExecuteScalar()!;
        }

        SqliteConnection.ClearAllPools();
        using (var f = new FileStream(banco.Caminhos.ArquivoBanco, FileMode.Open, FileAccess.Write))
        {
            f.Position = ((raiz - 1) * tamanho) + (raiz == 1 ? 100 : 0);
            f.WriteByte(0xFF);
        }

        Assert.Throws<SqliteException>(() => banco.Escalar($"select count(*) from {tabela}"));
        SqliteConnection.ClearAllPools();
    }

    /// <summary>
    /// Um índice com o conteúdo trocado reprova o <c>integrity_check</c>, mas as linhas de <c>identidade_terminal</c> e de
    /// <c>estado_conexao</c> ainda saem (o caminho da restauração automática depois do banco corrompido).
    /// </summary>
    private static void CorromperForaDaIdentidade(BancoTemporario banco)
    {
        SqliteConnection.ClearAllPools();
        using (var c = new SqliteConnection($"Data Source={banco.Caminhos.ArquivoBanco};Pooling=False"))
        {
            c.Open();
            using var cmd = c.CreateCommand();
            cmd.CommandText =
                "PRAGMA wal_checkpoint(TRUNCATE); PRAGMA journal_mode=DELETE; CREATE TABLE t_corromper (a TEXT); CREATE INDEX ix_corromper ON t_corromper (a);" +
                "INSERT INTO t_corromper VALUES ('a'), ('b'), ('c'); PRAGMA writable_schema=ON;" +
                "UPDATE sqlite_master SET sql = 'CREATE INDEX ix_corromper ON t_corromper (a DESC)' WHERE name = 'ix_corromper';";
            cmd.ExecuteNonQuery();
        }

        SqliteConnection.ClearAllPools();
        Assert.NotEqual("ok", banco.Escalar("PRAGMA integrity_check;")?.ToString());
    }

    /// <summary>
    /// SYNC 3.8 e 22.1: o status do terminal só avança (<c>ativo → desativando → revogado</c>), e a restauração fica com o
    /// mais restritivo entre o do arquivo e o do banco em uso — também na automática, com o banco em uso corrompido. O
    /// backup tirado antes da ordem do ERP não devolve o caixa a <c>ativo</c>: offline, ele continua sem reservar número
    /// de venda e sem abrir o caixa. A maior hora já vista (relógio de alta-água, PDV 30.5) também não volta.
    /// </summary>
    [Theory]
    [InlineData(StatusIdentidade.Desativando, false)]
    [InlineData(StatusIdentidade.Revogado, false)]
    [InlineData(StatusIdentidade.Desativando, true)]
    [InlineData(StatusIdentidade.Revogado, true)]
    public async Task Restaurar_backup_de_antes_da_ordem_do_erp_mantem_o_status_e_o_caixa_nao_vende_nem_abre(string status, bool emUsoCorrompido)
    {
        var (banco, relogio, backup) = await AtivadoAsync();
        using var _ = banco;
        var antigo = await backup.FazerAsync(MotivosBackup.Periodico, Ct);
        Assert.Equal(StatusIdentidade.Ativo, EscalarNoBackup(antigo.Arquivo, "select status from identidade_terminal"));

        // Depois do backup: a ordem do ERP gravada e o relógio de alta-água adiantado.
        relogio.Agora = relogio.Agora.AddHours(2);
        Assert.True(await new RepositorioTerminal(banco.Fabrica, relogio).AvancarStatusAsync(status, Ct));
        await using (var db = banco.Fabrica.CreateDbContext())
        {
            await db.EstadoConexao.ExecuteUpdateAsync(s => s.SetProperty(c => c.MaiorHoraVista, relogio.Agora), Ct);
        }

        if (emUsoCorrompido)
        {
            CorromperForaDaIdentidade(banco);
        }

        await new RestauracaoBackup(banco.Fabrica, banco.Caminhos, backup, relogio).RestaurarAsync(antigo.Arquivo, null, null, Ct);
        Assert.Equal(status, banco.Escalar("select status from identidade_terminal"));
        Assert.Equal("2026-11-04T14:00:00.000Z", banco.Escalar("select maior_hora_vista from estado_conexao"));

        var venda = await Assert.ThrowsAsync<RegraNegocioException>(() => new RepositorioVendas(banco.Fabrica, relogio).ReservarNumeroVendaAsync(Ct));
        Assert.Equal(RepositorioVendas.MensagemTerminalDesativando, venda.Message);
        var sessao = new SessaoCaixaRegistro
        {
            Id = IdGerador.Novo(),
            LojaId = Guid.CreateVersion7(),
            CaixaId = Guid.CreateVersion7(),
            NumeroCaixa = 2,
            TerminalId = Terminal,
            OperadorId = Guid.CreateVersion7(),
            DiaOperacional = DateOnly.FromDateTime(relogio.Agora.UtcDateTime),
            AbertaEm = relogio.Agora,
        };
        var abrir = await Assert.ThrowsAsync<RegraNegocioException>(() => new RepositorioCaixa(banco.Fabrica, relogio).AbrirAsync(
            sessao, null, new EventoParaOutbox(Guid.CreateVersion7(), "caixa.aberto", 1, "sessao_caixa", sessao.Id, relogio.Agora, "{}", new string('0', 64)), Ct));
        Assert.Equal(RepositorioCaixa.MensagemTerminalDesativando, abrir.Message);
        Assert.Equal(0L, banco.Escalar("select count(*) from sessoes_caixa"));
    }

    /// <summary>Restauração com o terminal ativo nos dois bancos: o status fica <c>ativo</c> e a maior hora do arquivo, se for maior, fica.</summary>
    [Fact]
    public async Task Restaurar_com_o_terminal_ativo_fica_ativo_e_a_maior_hora_vista_mais_nova_vale()
    {
        var (banco, relogio, backup) = await AtivadoAsync();
        using var _ = banco;
        await using (var db = banco.Fabrica.CreateDbContext())
        {
            await db.EstadoConexao.ExecuteUpdateAsync(s => s.SetProperty(c => c.MaiorHoraVista, relogio.Agora.AddHours(5)), Ct);
        }

        var arquivo = await backup.FazerAsync(MotivosBackup.Periodico, Ct);
        await using (var db = banco.Fabrica.CreateDbContext())
        {
            await db.EstadoConexao.ExecuteUpdateAsync(s => s.SetProperty(c => c.MaiorHoraVista, relogio.Agora.AddHours(1)), Ct);
        }

        await new RestauracaoBackup(banco.Fabrica, banco.Caminhos, backup, relogio).RestaurarAsync(arquivo.Arquivo, null, null, Ct);
        Assert.Equal(StatusIdentidade.Ativo, banco.Escalar("select status from identidade_terminal"));
        Assert.Equal("2026-11-04T17:00:00.000Z", banco.Escalar("select maior_hora_vista from estado_conexao"));
        Assert.Equal(1101L, await new RepositorioVendas(banco.Fabrica, relogio).ReservarNumeroVendaAsync(Ct));
    }

    [Fact]
    public async Task Backup_de_saida_com_o_marcador_conferido_marca_a_restauracao()
    {
        var (banco, relogio, backup) = await AtivadoAsync();
        using var _ = banco;
        var saida = await backup.FazerAsync(MotivosBackup.Saida, Ct);
        MarcadorEncerramento.Gravar(banco.Caminhos.PastaDados, saida);
        var r = await new RestauracaoBackup(banco.Fabrica, banco.Caminhos, backup, relogio).RestaurarAsync(saida.Arquivo, null, null, Ct);
        Assert.True(r.Pendente.BackupDeSaida);
    }

    [Fact]
    public async Task Modo_restaurado_salta_venda_e_vale_1000_uma_vez_na_primeira_reserva()
    {
        var (banco, relogio, backup) = await AtivadoAsync();
        using var _ = banco;
        var arquivo = await backup.FazerAsync(MotivosBackup.Periodico, Ct);
        await new RestauracaoBackup(banco.Fabrica, banco.Caminhos, backup, relogio).RestaurarAsync(arquivo.Arquivo, null, null, Ct);
        var vendas = new RepositorioVendas(banco.Fabrica, relogio);
        Assert.Equal(1101L, await vendas.ReservarNumeroVendaAsync(Ct));
        Assert.Equal(1102L, await vendas.ReservarNumeroVendaAsync(Ct));
        Assert.Equal(1008L, Sequencia(banco, SequenciaLocal.Vale));
        var pendente = JsonSerializer.Deserialize<RestauracaoPendente>(
            (string)banco.Escalar($"select valor from configuracao_terminal where chave = '{ChavesConfiguracaoTerminal.RestauracaoPendente}'")!)!;
        Assert.Equal(relogio.Agora, pendente.SaltoAplicadoEm);
        Assert.Equal(1L, banco.Escalar("select count(*) from log_local where origem = 'backup' and mensagem like 'Modo restaurado%'"));
    }
}
