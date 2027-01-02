using System.Text.Json.Nodes;
using GenesisPDV.Core.Credito;
using GenesisPDV.Data.Entidades;
using GenesisPDV.Sync.Acesso;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;

namespace GenesisPDV.Sync.Tests;

/// <summary>
/// A senha do cliente no crediário (PDV 16.8 item 5; Fase 4, F4-B26): conferida neste caixa com o <c>pessoas.senha_hash</c>
/// (o vetor argon2id da API), 5 erros bloqueiam por 30 min (relógio falso), o acerto zera, sem hash pede a liberação e
/// nada da senha nem do hash vai ao log ou ao outbox.
/// </summary>
public sealed class SenhaClienteTests
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    /// <summary>O primeiro vetor válido da API (a senha e o hash; SYNC 4.2).</summary>
    private static (string Senha, string Hash) SenhaDaApi()
    {
        var c = JsonNode.Parse(Fixtures.Sync("argon2.vetores.json"))!["casos"]!.AsArray().First(x => x!["valido"]!.GetValue<bool>())!;
        return (c["senha"]!.GetValue<string>(), c["hash"]!.GetValue<string>());
    }

    private static async Task<Guid> PessoaAsync(AmbienteSync amb, string? hash)
    {
        await using var db = amb.Fabrica.CreateDbContext();
        var agora = amb.Relogio.Agora;
        var id = Guid.CreateVersion7();
        db.Pessoas.Add(new PessoaRegistro
        {
            Id = id,
            Codigo = 50,
            Tipo = "PF",
            Nome = "CLIENTE DE TESTE",
            Ativa = true,
            CpfCnpj = "52998224725",
            SenhaHash = hash,
            CriadoEm = agora,
            AtualizadoEm = agora,
            Versao = 1,
        });
        await db.SaveChangesAsync(Ct);
        return id;
    }

    private static SenhaClienteLocal Senha(AmbienteSync amb) =>
        new(amb.Fabrica, amb.Relogio, LoggerFactory.Create(b => b.AddProvider(amb.Log)).CreateLogger<SenhaClienteLocal>());

    [Fact]
    public async Task Cinco_erros_bloqueiam_por_30_minutos_e_o_acerto_zera()
    {
        using var amb = await AmbienteSync.CriarAsync();
        var (senha, hash) = SenhaDaApi();
        var cliente = await PessoaAsync(amb, hash);
        var servico = Senha(amb);
        var inicio = amb.Relogio.Agora;

        Assert.Equal(SituacaoSenhaCliente.Pendente, await servico.SituacaoAsync(cliente, Ct));
        for (var i = 0; i < 4; i++)
        {
            Assert.Equal(SituacaoSenhaCliente.NaoConfere, await servico.ConferirAsync(cliente, "000000", Ct));
        }

        // O quinto erro bloqueia; a senha certa, enquanto bloqueada, nem é verificada.
        Assert.Equal(SituacaoSenhaCliente.Bloqueada, await servico.ConferirAsync(cliente, "000000", Ct));
        amb.Relogio.Agora = inicio.AddMinutes(29);
        Assert.Equal(SituacaoSenhaCliente.Bloqueada, await servico.ConferirAsync(cliente, senha, Ct));
        Assert.Equal(SituacaoSenhaCliente.Bloqueada, await servico.SituacaoAsync(cliente, Ct));

        // 30 min depois, libera; um erro recomeça a contagem e o acerto zera a linha.
        amb.Relogio.Agora = inicio.AddMinutes(31);
        Assert.Equal(SituacaoSenhaCliente.Pendente, await servico.SituacaoAsync(cliente, Ct));
        Assert.Equal(SituacaoSenhaCliente.NaoConfere, await servico.ConferirAsync(cliente, "000000", Ct));
        await using (var db = amb.Fabrica.CreateDbContext())
        {
            var linha = await db.BloqueiosSenhaLocal.SingleAsync(b => b.Tipo == BloqueioSenhaLocal.TipoCliente && b.RegistroId == cliente, Ct);
            Assert.Equal((1, (DateTimeOffset?)null), (linha.Tentativas, linha.BloqueadoAte));
        }

        Assert.Equal(SituacaoSenhaCliente.Conferida, await servico.ConferirAsync(cliente, senha, Ct));
        await using (var db = amb.Fabrica.CreateDbContext())
        {
            Assert.False(await db.BloqueiosSenhaLocal.AnyAsync(b => b.RegistroId == cliente, Ct));
            Assert.Equal(0, await db.EventosSaida.CountAsync(Ct));
        }

        Assert.DoesNotContain(amb.Log.Linhas, l => l.Contains(senha, StringComparison.Ordinal) || l.Contains(hash, StringComparison.Ordinal));
    }

    [Fact]
    public async Task Erros_espacados_alem_da_janela_nao_bloqueiam()
    {
        using var amb = await AmbienteSync.CriarAsync();
        var (_, hash) = SenhaDaApi();
        var cliente = await PessoaAsync(amb, hash);
        var servico = Senha(amb);
        var inicio = amb.Relogio.Agora;
        for (var i = 0; i < 4; i++)
        {
            Assert.Equal(SituacaoSenhaCliente.NaoConfere, await servico.ConferirAsync(cliente, "000000", Ct));
        }

        // O quinto erro 31 min depois do primeiro abre uma janela nova.
        amb.Relogio.Agora = inicio.AddMinutes(31);
        Assert.Equal(SituacaoSenhaCliente.NaoConfere, await servico.ConferirAsync(cliente, "000000", Ct));
    }

    [Fact]
    public async Task Sem_hash_ou_fora_dos_limites_e_sem_hash_e_o_cadastro_rapido_tambem()
    {
        using var amb = await AmbienteSync.CriarAsync();
        var servico = Senha(amb);
        var semHash = await PessoaAsync(amb, null);
        Assert.Equal(SituacaoSenhaCliente.SemHash, await servico.SituacaoAsync(semHash, Ct));
        Assert.Equal(SituacaoSenhaCliente.SemHash, await servico.ConferirAsync(semHash, "123456", Ct));

        // m = 512 MiB: fora dos limites da SYNC 4.2 (o caixa não verifica nem conta o erro), com aviso no log sem o hash.
        const string foraDosLimites = "$argon2id$v=19$m=524288,t=3,p=1$YQcyvmqqnwU3ZOr6LnuZtQ$8mx/XGK+AyS4/bbp79sLoD9BGsF3Um4bCstFMl8Jeu0";
        var fora = await PessoaAsync(amb, foraDosLimites);
        Assert.Equal(SituacaoSenhaCliente.SemHash, await servico.SituacaoAsync(fora, Ct));
        Assert.Equal(SituacaoSenhaCliente.SemHash, await servico.ConferirAsync(fora, "123456", Ct));
        Assert.Contains(amb.Log.Linhas, l => l.Contains(fora.ToString(), StringComparison.Ordinal));
        Assert.DoesNotContain(amb.Log.Linhas, l => l.Contains(foraDosLimites, StringComparison.Ordinal) || l.Contains("123456", StringComparison.Ordinal));

        // A pessoa que o caixa não conhece (ou o cadastro rápido, que não tem senha).
        Assert.Equal(SituacaoSenhaCliente.SemHash, await servico.SituacaoAsync(Guid.CreateVersion7(), Ct));
        await using var db = amb.Fabrica.CreateDbContext();
        Assert.False(await db.BloqueiosSenhaLocal.AnyAsync(Ct));
    }
}
