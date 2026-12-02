using System.Security.Cryptography;
using GenesisPDV.App.Servicos;
using GenesisPDV.Core.Comum;
using GenesisPDV.Sync.Cliente;
using Microsoft.Extensions.Logging.Abstractions;

namespace GenesisPDV.App.Tests;

/// <summary>
/// A leitura do logotipo do cupom no cache (Fase 3, F3-B25; README do PDV › decisão 112): a falha passageira de leitura (o
/// antivírus ou o indexador do Windows segurando o arquivo) não fica guardada e o próximo cupom lê de novo; o PNG fora do
/// formato e a imagem lida ficam guardados (não muda relendo); fora do cache, nula.
/// </summary>
public sealed class LogotiposCupomTests : IDisposable
{
    private static readonly byte[] Png = File.ReadAllBytes(Path.Combine(AppContext.BaseDirectory, "fixtures", "imagens", "logotipo.cupom_mono.png"));

    private readonly string _pasta = Path.Combine(Path.GetTempPath(), "genesis-logotipos-" + Guid.NewGuid().ToString("N"));

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    /// <summary>A API nunca é chamada aqui (o logotipo só é lido do disco).</summary>
    private sealed class SemRede : HttpMessageHandler
    {
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken) =>
            throw new InvalidOperationException("O logotipo do cupom não vai à rede.");
    }

    private CacheImagens Cache()
    {
        var relogio = new RelogioSistema();
        return new CacheImagens(
            new ClienteSyncHttp(
                new HttpClient(new SemRede()) { BaseAddress = new Uri("https://api.exemplo/") },
                new ConfiguracaoClienteSync("0.14.0", "windows_x64", "3f1c9a2e8b7d4c6f"),
                relogio,
                () => "token-de-teste"),
            _pasta,
            relogio);
    }

    /// <summary>Grava <paramref name="conteudo"/> no cache como a <c>cupom_mono</c> e devolve o sha256.</summary>
    private string NoCache(byte[] conteudo)
    {
        Directory.CreateDirectory(_pasta);
        var sha = Convert.ToHexStringLower(SHA256.HashData(conteudo));
        File.WriteAllBytes(Path.Combine(_pasta, sha + ".png"), conteudo);
        return sha;
    }

    [Fact]
    public async Task Falha_passageira_de_leitura_nao_fica_guardada_e_o_proximo_cupom_le_de_novo()
    {
        var sha = NoCache(Png);
        var leituras = 0;
        var logotipos = new LogotiposCupom(Cache(), NullLogger<LogotiposCupom>.Instance, (caminho, ct) =>
        {
            // A primeira leitura encontra o arquivo preso por outro processo; as seguintes leem normalmente.
            return ++leituras == 1
                ? throw new IOException("O arquivo está sendo usado por outro processo.")
                : File.ReadAllBytesAsync(caminho, ct);
        });

        Assert.Null(await logotipos.LerAsync(sha, Ct));
        var imagem = await logotipos.LerAsync(sha, Ct);
        Assert.NotNull(imagem);
        Assert.Equal((576, 216), (imagem.Largura, imagem.Altura));
        Assert.Equal(2, leituras);

        // Lida, fica em memória: o cupom seguinte não relê o PNG.
        Assert.Same(imagem, await logotipos.LerAsync(sha, Ct));
        Assert.Equal(2, leituras);
    }

    [Fact]
    public async Task Png_fora_do_formato_fica_guardado_como_sem_logotipo_e_fora_do_cache_e_nulo()
    {
        var sha = NoCache("não é um PNG"u8.ToArray());
        var leituras = 0;
        var logotipos = new LogotiposCupom(Cache(), NullLogger<LogotiposCupom>.Instance, (caminho, ct) =>
        {
            leituras++;
            return File.ReadAllBytesAsync(caminho, ct);
        });

        Assert.Null(await logotipos.LerAsync(sha, Ct));
        Assert.Null(await logotipos.LerAsync(sha, Ct));
        Assert.Equal(1, leituras);

        Assert.Null(await logotipos.LerAsync(new string('a', 64), Ct));
        Assert.Equal(1, leituras);
    }

    public void Dispose()
    {
        if (Directory.Exists(_pasta))
        {
            Directory.Delete(_pasta, recursive: true);
        }
    }
}
