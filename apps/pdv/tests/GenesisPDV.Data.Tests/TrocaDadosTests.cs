using GenesisPDV.Data.Entidades;
using GenesisPDV.Data.Repositorios;
using Microsoft.EntityFrameworkCore;

namespace GenesisPDV.Data.Tests;

/// <summary>
/// O banco local da troca no caixa (F3-B47): o conteúdo do vale na fila apagado no fechamento (o impresso) e em 7 dias (o
/// que não saiu, cancelado), com a 2ª via junto (D226); os outros documentos ficam.
/// </summary>
public class TrocaDadosTests
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public async Task Conteudo_do_vale_sai_da_fila_no_fechamento_e_em_7_dias()
    {
        using var banco = new BancoTemporario();
        await banco.InicializarAsync();
        var repo = new RepositorioCaixa(banco.Fabrica, banco.Relogio);
        var agora = banco.Relogio.Agora;
        FilaImpressao Trabalho(string tipo, string status, DateTimeOffset criado) => new()
        {
            Id = Guid.CreateVersion7(),
            TipoDocumento = tipo,
            ReferenciaId = Guid.CreateVersion7(),
            Conteudo = [1, 2, 3],
            Status = status,
            CriadoEm = criado,
        };
        var impresso = Trabalho(RepositorioCaixa.TipoDocumentoVale, "impresso", agora);
        var via = Trabalho(RepositorioCaixa.TipoDocumentoValeSegundaVia, "impresso", agora);
        var pendente = Trabalho(RepositorioCaixa.TipoDocumentoVale, "pendente", agora);
        var antigo = Trabalho(RepositorioCaixa.TipoDocumentoVale, "falhou", agora.AddDays(-8));
        var cupom = Trabalho("cupom", "impresso", agora.AddDays(-30));
        var falhou = Trabalho(RepositorioCaixa.TipoDocumentoVale, "falhou", agora);
        await using (var db = banco.Fabrica.CreateDbContext())
        {
            db.FilaImpressao.AddRange(impresso, via, pendente, antigo, cupom, falhou);
            await db.SaveChangesAsync(Ct);
        }

        // D226: a 2ª via é só do vale que não saiu; ela substitui o original que falhou (cancelado, o F7 não o imprime de novo).
        Assert.True(await repo.ValeJaImpressoAsync(impresso.ReferenciaId!.Value, Ct));
        Assert.True(await repo.ValeJaImpressoAsync(via.ReferenciaId!.Value, Ct));
        Assert.False(await repo.ValeJaImpressoAsync(falhou.ReferenciaId!.Value, Ct));
        Assert.Equal(1, await repo.SubstituirValeNaFilaAsync(falhou.ReferenciaId!.Value, Ct));

        // Na abertura (sem fechamento): só o de mais de 7 dias, cancelado na fila.
        Assert.Equal(1, await repo.LimparConteudoValesAsync(fechamento: false, Ct));
        // No fechamento: o impresso, a 2ª via e o substituído; o pendente de hoje fica para sair.
        Assert.Equal(3, await repo.LimparConteudoValesAsync(fechamento: true, Ct));
        await using var depois = banco.Fabrica.CreateDbContext();
        var fila = await depois.FilaImpressao.AsNoTracking().ToDictionaryAsync(f => f.Id, Ct);
        Assert.Empty(fila[impresso.Id].Conteudo);
        Assert.Empty(fila[via.Id].Conteudo);
        Assert.Equal(("cancelado", 0), (fila[antigo.Id].Status, fila[antigo.Id].Conteudo.Length));
        Assert.Equal(("cancelado", 0), (fila[falhou.Id].Status, fila[falhou.Id].Conteudo.Length));
        Assert.NotEmpty(fila[pendente.Id].Conteudo);
        Assert.NotEmpty(fila[cupom.Id].Conteudo);
    }
}
