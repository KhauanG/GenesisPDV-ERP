using GenesisPDV.Core.Comum;
using GenesisPDV.Core.Credito;
using GenesisPDV.Data;
using GenesisPDV.Data.Entidades;
using GenesisPDV.Data.Repositorios;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;

namespace GenesisPDV.Sync.Acesso;

/// <summary>
/// A senha do cliente no crediário (PDV 16.8 item 5; plano da Fase 4 › Padrões, "Senha do cliente"; Fase 4, F4-B26),
/// conferida <b>neste caixa</b> com o <c>pessoas.senha_hash</c> do espelho (argon2id, <see cref="VerificadorArgon2"/>): o
/// caixa nunca manda a senha pela rede. 5 erros seguidos (dentro de 30 min) bloqueiam a senha do cliente neste terminal
/// por 30 min (<c>bloqueios_senha_local</c>, tipo <c>cliente</c>, pelo id definitivo da pessoa); o acerto zera. Sem hash
/// (não desceu, o cadastro rápido, ou fora dos limites da SYNC 4.2) = <see cref="SituacaoSenhaCliente.SemHash"/>: a venda
/// segue só com a liberação do supervisor. Nada da senha nem do hash vai ao log ou ao outbox (o log leva só o id da
/// pessoa).
/// </summary>
public sealed class SenhaClienteLocal(IDbContextFactory<PdvDbContext> fabrica, IRelogio relogio, ILogger<SenhaClienteLocal> log)
{
    public const int TentativasMaximas = 5;
    public static readonly TimeSpan JanelaTentativas = TimeSpan.FromMinutes(30);
    public static readonly TimeSpan TempoBloqueio = TimeSpan.FromMinutes(30);

    /// <summary>Contagem de erros sem corrida entre dois Enter seguidos.</summary>
    private static readonly SemaphoreSlim Gravacao = new(1, 1);

    private readonly ConsultasCreditoLocal consultas = new(fabrica);

    /// <summary>
    /// A situação antes de digitar: <see cref="SituacaoSenhaCliente.SemHash"/>, <see cref="SituacaoSenhaCliente.Bloqueada"/>
    /// ou <see cref="SituacaoSenhaCliente.Pendente"/> (o caixa pede a senha).
    /// </summary>
    public async Task<SituacaoSenhaCliente> SituacaoAsync(Guid pessoaId, CancellationToken ct = default)
    {
        var (definitivo, hash) = await consultas.SenhaDoClienteAsync(pessoaId, ct);
        if (VerificadorArgon2.Canonico(hash) is null)
        {
            return SituacaoSenhaCliente.SemHash;
        }

        return await BloqueadoAteAsync(definitivo, ct) is { } ate && ate > relogio.Agora ? SituacaoSenhaCliente.Bloqueada : SituacaoSenhaCliente.Pendente;
    }

    /// <summary>
    /// Confere a senha digitada. O bloqueio vem antes da verificação (sem força bruta pela tela); o erro conta e, no quinto,
    /// devolve <see cref="SituacaoSenhaCliente.Bloqueada"/>; o acerto zera os erros.
    /// </summary>
    public async Task<SituacaoSenhaCliente> ConferirAsync(Guid pessoaId, string senha, CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(senha);
        var (definitivo, hash) = await consultas.SenhaDoClienteAsync(pessoaId, ct);
        if (hash is null)
        {
            return SituacaoSenhaCliente.SemHash;
        }

        var agora = relogio.Agora;
        if (await BloqueadoAteAsync(definitivo, ct) is { } ate && ate > agora)
        {
            return SituacaoSenhaCliente.Bloqueada;
        }

        switch (await VerificadorArgon2.VerificarAsync(hash, senha, ct))
        {
            case ResultadoVerificacao.Confere:
                await LimparErrosAsync(definitivo, ct);
                return SituacaoSenhaCliente.Conferida;
            case ResultadoVerificacao.ForaDosLimites:
                log.LogWarning("Senha do cliente {Pessoa} com hash fora dos limites da SYNC 4.2: a venda a prazo pede a liberação", definitivo);
                return SituacaoSenhaCliente.SemHash;
            case ResultadoVerificacao.NaoConfere:
            default:
                return await RegistrarErroAsync(definitivo, agora, ct) ? SituacaoSenhaCliente.Bloqueada : SituacaoSenhaCliente.NaoConfere;
        }
    }

    private async Task<DateTimeOffset?> BloqueadoAteAsync(Guid pessoaId, CancellationToken ct)
    {
        await using var db = await fabrica.CreateDbContextAsync(ct);
        return await db.BloqueiosSenhaLocal.AsNoTracking()
            .Where(b => b.Tipo == BloqueioSenhaLocal.TipoCliente && b.RegistroId == pessoaId)
            .Select(b => b.BloqueadoAte).FirstOrDefaultAsync(ct);
    }

    /// <summary>Conta o erro (janela de 30 min desde o primeiro); no quinto, bloqueia por 30 min. Devolve se bloqueou.</summary>
    private async Task<bool> RegistrarErroAsync(Guid pessoaId, DateTimeOffset agora, CancellationToken ct)
    {
        await Gravacao.WaitAsync(ct);
        try
        {
            await using var db = await fabrica.CreateDbContextAsync(ct);
            var linha = await db.BloqueiosSenhaLocal.FirstOrDefaultAsync(b => b.Tipo == BloqueioSenhaLocal.TipoCliente && b.RegistroId == pessoaId, ct);
            if (linha is null)
            {
                linha = new BloqueioSenhaLocal { Tipo = BloqueioSenhaLocal.TipoCliente, RegistroId = pessoaId };
                db.BloqueiosSenhaLocal.Add(linha);
            }

            if (linha.PrimeiraFalhaEm is not { } primeira || agora - primeira > JanelaTentativas || linha.BloqueadoAte is not null)
            {
                linha.Tentativas = 0;
                linha.PrimeiraFalhaEm = agora;
                linha.BloqueadoAte = null;
            }

            linha.Tentativas++;
            linha.AtualizadoEm = agora;
            var bloqueou = linha.Tentativas >= TentativasMaximas;
            if (bloqueou)
            {
                linha.BloqueadoAte = agora + TempoBloqueio;
            }

            await db.SaveChangesAsync(ct);
            return bloqueou;
        }
        finally
        {
            Gravacao.Release();
        }
    }

    private async Task LimparErrosAsync(Guid pessoaId, CancellationToken ct)
    {
        await using var db = await fabrica.CreateDbContextAsync(ct);
        await db.BloqueiosSenhaLocal
            .Where(b => b.Tipo == BloqueioSenhaLocal.TipoCliente && b.RegistroId == pessoaId)
            .ExecuteDeleteAsync(ct);
    }
}
