using Avalonia.Controls;
using Avalonia.Headless.XUnit;
using Avalonia.Input;
using GenesisPDV.App.Servicos;
using GenesisPDV.App.ViewModels;
using GenesisPDV.Data;
using GenesisPDV.Data.Backup;
using GenesisPDV.Data.Entidades;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace GenesisPDV.App.Tests;

/// <summary>
/// A atualização que falha e a volta de versão sem o Velopack (F3-B52c; PDV 32.5, 32.6; D240), na tela: a migração local
/// que falha de propósito mostra "A atualização do caixa não deu certo" com o banco já devolvido pela cópia e o endereço
/// dos instaladores; e, em Restaurar backup, a cópia "antes de atualizar o banco" ganha o F2 "Voltar à versão anterior",
/// que restaura e fecha o programa (nunca reabre), com <c>VOLTAR</c> na fila vazia e <c>VOLTAR n SUPORTE</c> com eventos
/// ainda não enviados.
/// </summary>
public class VoltaVersaoTelasTests
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private const string MigracaoSabotada = "20261226054522_TrocasVales";

    [AvaloniaFact]
    public async Task Migracao_que_falha_volta_o_banco_e_manda_reinstalar_a_versao_anterior()
    {
        var raiz = AmbienteUi.NovaRaiz();
        try
        {
            using (var pdv = await AmbienteUi.IniciarAsync(raiz, apagar: false))
            {
                await pdv.AtivarDemonstracaoELogarAsync();
            }

            // O banco "da versão anterior" (sem a TrocasVales) com a sabotagem que faz ela falhar ao abrir a nova.
            var caminhos = CaminhosPdv.SobRaiz(raiz);
            SqliteConnection.ClearAllPools();
            using (var c = new SqliteConnection($"Data Source={caminhos.ArquivoBanco};Pooling=False"))
            {
                c.Open();
                using var cmd = c.CreateCommand();
                cmd.CommandText =
                    $"delete from __ef_migracoes where MigrationId = '{MigracaoSabotada}'; " +
                    "drop table itens_troca; drop table trocas; drop table movimentos_vale; drop table vales_tentativas; " +
                    "drop table alteracoes_adiadas; create table alteracoes_adiadas (sabotagem integer);";
                cmd.ExecuteNonQuery();
            }

            using var nova = await AmbienteUi.IniciarAsync(raiz, apagar: false);
            var erro = Assert.IsType<ErroFatalViewModel>(nova.Shell.PaginaAtual);
            Assert.Equal(ShellViewModel.TituloAtualizacaoFalhou, erro.Titulo);
            Assert.Contains("Nada foi perdido", erro.Mensagem, StringComparison.Ordinal);
            Assert.Contains("Instale de novo a versão anterior", erro.Mensagem, StringComparison.Ordinal);
            Assert.Contains(ShellViewModel.EnderecoVersoesAnteriores, erro.Mensagem, StringComparison.Ordinal);
            Assert.Contains(nova.Caminhos.PastaLogs, erro.Mensagem, StringComparison.Ordinal);
            // O banco é o de antes: sem a migração nova, e a cópia ficou na pasta de backup. A saída não faz backup.
            await using (var db = nova.Servicos.GetRequiredService<FabricaPdvDb>().CreateDbContext())
            {
                Assert.DoesNotContain(MigracaoSabotada, await db.Database.GetAppliedMigrationsAsync(Ct));
            }

            Assert.Contains(BackupLocal.Listar(nova.Caminhos.PastaBackup), a => a.Motivo == MotivosBackup.AntesMigracao);
            Assert.Null(await nova.Servicos.GetRequiredService<ServicoBackup>().EncerrarAsync());
            nova.Captura("70-atualizacao-falhou");
        }
        finally
        {
            SqliteConnection.ClearAllPools();
            Directory.Delete(raiz, recursive: true);
        }
    }

    [AvaloniaFact]
    public async Task F2_na_copia_de_antes_da_atualizacao_restaura_e_fecha_o_programa()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        await pdv.AtivarDemonstracaoELogarAsync();
        // O caso comum depois de atualizar: a cópia de antes da atualização e, mais novo (no topo da lista), um backup
        // periódico, sem o F2.
        var copia = InicializadorBanco.FazerBackup(pdv.Servicos.GetRequiredService<FabricaPdvDb>(), pdv.Caminhos.PastaBackup,
            DateTimeOffset.UtcNow.AddMinutes(-1), MotivosBackup.AntesMigracao);
        await pdv.Servicos.GetRequiredService<ServicoBackup>().TentarAsync(MotivosBackup.Periodico, Ct);
        pdv.Shell.IrParaLogin();
        await pdv.EsperarFocoAsync("CampoUsuario");
        var encerramentos = 0;
        var reinicios = 0;
        pdv.Shell.AoEncerrar = () => encerramentos++;
        pdv.Shell.AoReiniciar = () => reinicios++;

        await pdv.EntrarNaCentralPeloLoginAsync("2", "4321");
        await pdv.AbrirAbaHardwareAsync();
        pdv.Tecla(Key.F9);
        await pdv.EsperarAsync(() => pdv.Shell.PaginaAtual is RestaurarBackupViewModel, "restaurar backup");
        var tela = (RestaurarBackupViewModel)pdv.Shell.PaginaAtual!;
        // O rodapé conferido no texto da tela (a ligação), não só na propriedade calculada: ele acompanha as setas.
        var rodape = pdv.Controle<TextBlock>("TextoRodapeRestauracao");
        // No backup comum do topo o F2 não vale, nem aparece.
        Assert.NotEqual(copia, tela.Escolhido!.Arquivo.Caminho);
        await AmbienteUi.Pausa();
        Assert.False(tela.PodeVoltarVersao);
        Assert.False(pdv.Controle<TextBlock>("TextoVoltarVersao").IsVisible);
        Assert.DoesNotContain("F2", rodape.Text, StringComparison.Ordinal);
        pdv.Tecla(Key.F2);
        await AmbienteUi.Pausa();
        Assert.Equal(RestaurarBackupViewModel.EtapaEscolher, tela.Etapa);

        // Descendo até a cópia, a linha do F2 e o rodapé passam a anunciá-lo; subindo, os dois somem de novo.
        for (var i = 0; i < tela.Backups.Count && tela.Escolhido!.Arquivo.Caminho != copia; i++)
        {
            pdv.Tecla(Key.Down);
        }

        await AmbienteUi.Pausa();
        Assert.Equal(copia, tela.Escolhido!.Arquivo.Caminho);
        Assert.True(tela.PodeVoltarVersao);
        Assert.True(pdv.Controle<TextBlock>("TextoVoltarVersao").IsVisible);
        Assert.Contains("F2 volta à versão anterior", rodape.Text, StringComparison.Ordinal);
        pdv.Tecla(Key.Up);
        await AmbienteUi.Pausa();
        Assert.False(tela.PodeVoltarVersao);
        Assert.DoesNotContain("F2", rodape.Text, StringComparison.Ordinal);
        pdv.Tecla(Key.Down);
        await AmbienteUi.Pausa();
        Assert.Contains("F2 volta à versão anterior", rodape.Text, StringComparison.Ordinal);

        // Com evento ainda não enviado: só com a confirmação do suporte, com a quantidade.
        var pendentes = await PendentesAsync(pdv);
        if (pendentes == 0)
        {
            await AcrescentarPendenteAsync(pdv);
            pendentes = 1;
        }

        await LiberarVoltaAsync(pdv, tela);
        Assert.True(tela.VoltaDeVersao);
        Assert.Equal($"{RestaurarBackupViewModel.PalavraVolta} {pendentes} {RestaurarBackupViewModel.PalavraSuporte}", tela.PalavraExigida);
        Assert.Contains("confirmação do suporte", tela.TextoConfirmacao, StringComparison.Ordinal);
        Assert.Contains("FECHA", tela.TextoConfirmacao, StringComparison.Ordinal);
        tela.Confirmacao = RestaurarBackupViewModel.PalavraVolta;
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => tela.Erro is not null, "VOLTAR sem o suporte recusado");
        Assert.Equal(RestaurarBackupViewModel.EtapaConfirmar, tela.Etapa);
        // Esc volta à escolha e desfaz o modo da volta (o Enter seria a restauração comum).
        pdv.Tecla(Key.Escape);
        Assert.Equal(RestaurarBackupViewModel.EtapaEscolher, tela.Etapa);
        Assert.False(tela.VoltaDeVersao);

        // Fila vazia: basta VOLTAR.
        await EsvaziarFilaAsync(pdv);
        await LiberarVoltaAsync(pdv, tela);
        Assert.Equal(RestaurarBackupViewModel.PalavraVolta, tela.PalavraExigida);
        tela.Confirmacao = RestaurarBackupViewModel.PalavraVolta;
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => tela.Concluida, $"volta concluída ({tela.Erro})", 15_000);
        Assert.Contains("Enter fecha o programa", tela.Resultado, StringComparison.Ordinal);
        Assert.Contains(ShellViewModel.EnderecoVersoesAnteriores, tela.Resultado, StringComparison.Ordinal);
        Assert.Equal("Enter fecha o programa", tela.Rodape);
        pdv.Captura("71-volta-versao-anterior");
        pdv.Tecla(Key.Enter);
        Assert.Equal((1, 0), (encerramentos, reinicios));

        // Restaurado como na restauração comum (a pendência para o handshake), com a marca da volta na auditoria.
        await using var db = pdv.Servicos.GetRequiredService<FabricaPdvDb>().CreateDbContext();
        var restaurar = await db.LogAuditoriaLocal.SingleAsync(l => l.Acao == "restaurar", Ct);
        Assert.Contains("volta à versão anterior", restaurar.Descricao, StringComparison.Ordinal);
        Assert.Contains("\"volta_de_versao\":true", restaurar.Depois, StringComparison.Ordinal);
        Assert.Null(await pdv.Servicos.GetRequiredService<ServicoBackup>().EncerrarAsync());
    }

    [Fact]
    public void Volta_que_tambem_falha_manda_chamar_o_suporte_com_o_caminho_da_copia()
    {
        // O ramo raro (disco cheio, arquivo preso): a migração falhou e a volta pela cópia também. A tela não pode dizer
        // "Nada foi perdido" nem mandar reinstalar: o banco pode estar pela metade.
        var caminhos = CaminhosPdv.SobRaiz(Path.Combine(Path.GetTempPath(), "genesis-volta-falhou"));
        var copia = Path.Combine(caminhos.PastaBackup, BackupLocal.NomeArquivo(DateTimeOffset.UtcNow, MotivosBackup.AntesMigracao));
        var falha = new MigracaoBancoFalhouException([MigracaoSabotada], copia, bancoDevolvido: false,
            new SqliteException("table alteracoes_adiadas already exists", 1), new IOException("disco cheio"));
        Assert.False(falha.BancoDevolvido);
        Assert.IsType<IOException>(falha.FalhaVolta);

        var texto = ShellViewModel.MensagemAtualizacaoFalhou(falha, caminhos);
        Assert.Contains("Não use este caixa: chame o suporte", texto, StringComparison.Ordinal);
        Assert.Contains(copia, texto, StringComparison.Ordinal);
        Assert.Contains(caminhos.PastaLogs, texto, StringComparison.Ordinal);
        Assert.DoesNotContain("Nada foi perdido", texto, StringComparison.Ordinal);
        Assert.DoesNotContain("Instale de novo", texto, StringComparison.Ordinal);

        // O ramo comum, com a mesma cópia: o banco voltou e a tela manda reinstalar a versão anterior.
        var devolvido = ShellViewModel.MensagemAtualizacaoFalhou(
            new MigracaoBancoFalhouException([MigracaoSabotada], copia, bancoDevolvido: true, new SqliteException("x", 1)), caminhos);
        Assert.Contains("Nada foi perdido", devolvido, StringComparison.Ordinal);
        Assert.DoesNotContain("chame o suporte", devolvido, StringComparison.Ordinal);
    }

    /// <summary>F2 com a cópia selecionada e a liberação de CARLOS (Master): para na confirmação.</summary>
    private static async Task LiberarVoltaAsync(AmbienteUi pdv, RestaurarBackupViewModel tela)
    {
        pdv.Tecla(Key.F2);
        await pdv.EsperarFocoAsync("CampoUsuarioRestauracao");
        tela.Usuario = "2";
        tela.Pin = "4321";
        pdv.Tecla(Key.Enter);
        await pdv.EsperarFocoAsync("CampoConfirmacaoRestauracao");
    }

    private static async Task<int> PendentesAsync(AmbienteUi pdv)
    {
        await using var db = pdv.Servicos.GetRequiredService<FabricaPdvDb>().CreateDbContext();
        return await db.EventosSaida.CountAsync(
            e => e.Status == StatusEventoSaida.Pendente || e.Status == StatusEventoSaida.Enviando || e.Status == StatusEventoSaida.ErroTemporario, Ct);
    }

    private static async Task AcrescentarPendenteAsync(AmbienteUi pdv)
    {
        await using var db = pdv.Servicos.GetRequiredService<FabricaPdvDb>().CreateDbContext();
        var agora = DateTimeOffset.UtcNow;
        db.EventosSaida.Add(new EventoSaida
        {
            Id = Guid.CreateVersion7(),
            SequenciaTerminal = 900_000,
            Tipo = "caixa.sangria",
            VersaoSchema = 1,
            AgregadoTipo = "sessao_caixa",
            AgregadoId = Guid.CreateVersion7(),
            OcorridoEm = agora,
            CriadoEm = agora,
            Payload = "{}",
            PayloadSha256 = new string('0', 64),
            Status = StatusEventoSaida.Pendente,
        });
        await db.SaveChangesAsync(Ct);
    }

    private static async Task EsvaziarFilaAsync(AmbienteUi pdv)
    {
        await using var db = pdv.Servicos.GetRequiredService<FabricaPdvDb>().CreateDbContext();
        await db.EventosSaida
            .Where(e => e.Status == StatusEventoSaida.Pendente || e.Status == StatusEventoSaida.Enviando || e.Status == StatusEventoSaida.ErroTemporario)
            .ExecuteUpdateAsync(s => s.SetProperty(e => e.Status, StatusEventoSaida.Confirmado), Ct);
    }
}
