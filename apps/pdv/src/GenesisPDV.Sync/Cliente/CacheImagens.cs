using System.Collections.Concurrent;
using System.Security.Cryptography;
using System.Text.RegularExpressions;
using GenesisPDV.Core.Comum;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;

namespace GenesisPDV.Sync.Cliente;

/// <summary>
/// Cache local das imagens do catálogo (Fase 2, F2-B45; SYNC 6.12; README › decisão 85): a variante <c>pdv_256</c> da foto
/// do produto, da imagem da categoria e do logotipo da marca, pelos campos calculados do pull (<c>*_url</c>,
/// <c>*_sha256</c>).
/// <list type="bullet">
/// <item><b>Nada vem da linha para o disco nem para a rede sem conferência:</b> do <c>*_url</c> só se aproveita o id do
/// arquivo, e só no formato exato <c>/sync/arquivos/{uuid}?variante=pdv_256</c> (ou <c>cupom_mono</c>, a do logotipo do
/// cupom; a variante pedida precisa ser a da URL) — a rota é montada pelo <see cref="IClienteSync"/>, o token nunca vai a
/// outro endereço; o nome local é <c>&lt;sha256&gt;.webp</c> (ou <c>.png</c>), com o sha256 conferido como 64 dígitos
/// hexadecimais (sem caminho vindo de fora, sem path traversal).</item>
/// <item><b>Integridade:</b> o download tem limite de tamanho (<see cref="LimiteBytes"/>), e o sha256 do conteúdo precisa
/// ser o da linha antes de gravar. A gravação é num temporário da mesma pasta, trocado de uma vez pelo nome final: nunca
/// fica meia imagem com o nome certo.</item>
/// <item><b>Offline-first:</b> <see cref="ObterAsync"/> nunca lança (salvo o cancelamento de quem chamou): sem rede, API
/// antiga (404), imagem trocada ou corrompida, disco cheio — devolve nulo, a tela mostra o placeholder e a venda e a
/// sincronização seguem. A falha de uma imagem espera <see cref="EsperaAposFalha"/> antes de tentar de novo.</item>
/// <item>No máximo <see cref="DownloadsSimultaneos"/> downloads ao mesmo tempo (SYNC 6.12).</item>
/// <item><b>Descarte LRU</b> (Fase 3, F3-B24; SYNC 6.12): a pasta fica em até <see cref="LimiteCacheBytes"/> (500 MB). Cada
/// uso de uma imagem que já está no disco renova a data dela; passado o limite depois de um download, saem as menos usadas
/// até 90% do limite, nunca a imagem em uso na tela (<see cref="MarcarEmUso"/>) nem a que acabou de chegar.</item>
/// <item>A imagem do disco é conferida pelo sha256 a cada uso: a corrompida (disco, cópia pela metade) é apagada e baixada de
/// novo. A que confere mas não abre como imagem fica com a tela, que mostra o placeholder.</item>
/// <item><b>Logotipo da loja no cupom</b> (Fase 3, F3-B25; README › decisão 112): a variante <c>cupom_mono</c> (PNG de 1
/// bit) pelo <c>logotipo_url</c>/<c>logotipo_sha256</c> do espelho <c>lojas</c>, na mesma pasta como
/// <c>&lt;sha256&gt;.png</c>. O cupom só o lê do disco (<see cref="NoDiscoAsync"/>, nunca espera a rede); o download é
/// antes de liberar vendas. O descarte LRU nunca apaga o logotipo em uso (<see cref="MarcarLogotipo"/>).</item>
/// </list>
/// </summary>
public sealed partial class CacheImagens(
    IClienteSync cliente, string pasta, IRelogio relogio, ILogger<CacheImagens>? log = null, long limiteCacheBytes = CacheImagens.LimiteCache)
{
    /// <summary>Teto do download (a <c>pdv_256</c> tem 10–20 KB; o mesmo limite do endpoint na API).</summary>
    public const int LimiteBytes = 512 * 1024;

    /// <summary>O tamanho máximo da pasta do cache (SYNC 6.12: 500 MB com descarte LRU).</summary>
    public const long LimiteCache = 500L * 1024 * 1024;

    public const int DownloadsSimultaneos = 2;

    public static readonly TimeSpan EsperaAposFalha = TimeSpan.FromMinutes(10);

    private readonly ILogger _log = log ?? NullLogger<CacheImagens>.Instance;
    private readonly SemaphoreSlim _vagas = new(DownloadsSimultaneos, DownloadsSimultaneos);
    private readonly ConcurrentDictionary<string, DateTimeOffset> _falhas = new(StringComparer.Ordinal);
    private readonly Lock _travaDescarte = new();

    /// <summary>O total em disco conhecido (nulo = ainda não contado, ou a conta se perdeu e é refeita no próximo descarte).</summary>
    private long? _bytesEmCache;

    /// <summary>O sha256 da imagem que a tela mostra agora (<see cref="MarcarEmUso"/>): o descarte nunca a apaga.</summary>
    private volatile string? _emUso;

    /// <summary>O sha256 do logotipo do cupom (<see cref="MarcarLogotipo"/>): o descarte nunca o apaga.</summary>
    private volatile string? _logotipo;

    public string Pasta { get; } = pasta;

    /// <summary>O limite da pasta (<see cref="LimiteCache"/>; menor nos testes).</summary>
    public long LimiteCacheBytes { get; } = limiteCacheBytes > 0 ? limiteCacheBytes : LimiteCache;

    /// <summary>
    /// A imagem que a tela passou a mostrar (o painel do item, a consulta), ou nula quando nenhuma: o descarte LRU a preserva
    /// enquanto ela estiver em uso.
    /// </summary>
    public void MarcarEmUso(string? sha256) => _emUso = sha256 is not null && FormatoSha256().IsMatch(sha256) ? sha256 : null;

    /// <summary>O logotipo que o cupom imprime (F3-B25), ou nulo sem logotipo: o descarte LRU o preserva.</summary>
    public void MarcarLogotipo(string? sha256) => _logotipo = sha256 is not null && FormatoSha256().IsMatch(sha256) ? sha256 : null;

    [GeneratedRegex("^/sync/arquivos/([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})\\?variante=(pdv_256|cupom_mono)$", RegexOptions.CultureInvariant)]
    private static partial Regex FormatoUrl();

    [GeneratedRegex("^[0-9a-f]{64}$", RegexOptions.CultureInvariant)]
    private static partial Regex FormatoSha256();

    /// <summary>
    /// O id do arquivo de um <c>*_url</c> do pull, só no formato estável da API e na variante pedida (SYNC 6.12; a
    /// <c>pdv_256</c> sem ela); outro texto = nulo.
    /// </summary>
    public static Guid? IdDaUrl(string? url, VarianteImagem? variante = null) =>
        url is not null && FormatoUrl().Match(url) is { Success: true } m
                        && m.Groups[2].Value == (variante ?? VarianteImagem.Pdv256).Nome
            ? Guid.Parse(m.Groups[1].Value)
            : null;

    /// <summary>
    /// Caminho local de um sha256 válido (64 hexadecimais em minúsculas), com a extensão da variante (a <c>.webp</c> da
    /// <c>pdv_256</c> sem ela); outro texto = nulo.
    /// </summary>
    public string? CaminhoLocal(string? sha256, VarianteImagem? variante = null) =>
        sha256 is not null && FormatoSha256().IsMatch(sha256)
            ? Path.Combine(Pasta, sha256 + (variante ?? VarianteImagem.Pdv256).Extensao)
            : null;

    /// <summary>
    /// O arquivo local da imagem do catálogo (<c>pdv_256</c>, baixando se faltar), ou nulo quando não há imagem, os campos
    /// não estão no formato, ou o download falhou. Nunca lança por rede, API ou disco.
    /// </summary>
    public Task<string?> ObterAsync(string? url, string? sha256, CancellationToken ct = default) =>
        ObterAsync(url, sha256, VarianteImagem.Pdv256, ct);

    /// <summary>
    /// O arquivo local da imagem só se ela já está no disco e confere com o sha256 (renova a data do LRU), sem rede: o
    /// cupom nunca espera um download (F3-B25). Nulo sem imagem, fora do formato ou fora do disco. Nunca lança por disco.
    /// </summary>
    public async Task<string?> NoDiscoAsync(string? url, string? sha256, VarianteImagem variante, CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(variante);
        var destino = CaminhoLocal(sha256, variante);
        if (IdDaUrl(url, variante) is null || destino is null)
        {
            return null;
        }

        return await UsarDoDiscoAsync(destino, sha256!, ct).ConfigureAwait(false) ? destino : null;
    }

    /// <summary>
    /// O mesmo <see cref="NoDiscoAsync(string?, string?, VarianteImagem, CancellationToken)"/> só pelo sha256, sem a URL:
    /// a impressão do logotipo, que tem só o sha256 da marca do cupom (F3-B25). O arquivo é conferido pelo conteúdo do mesmo
    /// jeito; nunca vai à rede.
    /// </summary>
    public async Task<string?> NoDiscoAsync(string? sha256, VarianteImagem variante, CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(variante);
        var destino = CaminhoLocal(sha256, variante);
        return destino is not null && await UsarDoDiscoAsync(destino, sha256!, ct).ConfigureAwait(false) ? destino : null;
    }

    /// <summary>
    /// O arquivo local da imagem na <paramref name="variante"/> (baixando se faltar), ou nulo quando não há imagem, os
    /// campos não estão no formato, ou o download falhou. Nunca lança por rede, API ou disco.
    /// </summary>
    public async Task<string?> ObterAsync(string? url, string? sha256, VarianteImagem variante, CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(variante);
        var id = IdDaUrl(url, variante);
        var destino = CaminhoLocal(sha256, variante);
        if (id is null || destino is null)
        {
            return null;
        }

        if (await UsarDoDiscoAsync(destino, sha256!, ct).ConfigureAwait(false))
        {
            return destino;
        }

        if (_falhas.TryGetValue(sha256!, out var falhouEm) && relogio.Agora - falhouEm < EsperaAposFalha)
        {
            return null;
        }

        await _vagas.WaitAsync(ct).ConfigureAwait(false);
        try
        {
            // Outro pedido da mesma imagem pode ter gravado enquanto este esperava a vaga.
            if (await UsarDoDiscoAsync(destino, sha256!, ct).ConfigureAwait(false))
            {
                return destino;
            }

            var baixado = await cliente.BaixarArquivoAsync(id.Value, variante, etag: null, LimiteBytes, ct).ConfigureAwait(false);
            if (baixado.Conteudo is not { Length: > 0 } conteudo)
            {
                return Falhou(sha256!, "a API não mandou o conteúdo");
            }

            var calculado = Convert.ToHexStringLower(SHA256.HashData(conteudo));
            if (!string.Equals(calculado, sha256, StringComparison.Ordinal))
            {
                return Falhou(sha256!, $"sha256 diferente do cadastro ({calculado})");
            }

            Directory.CreateDirectory(Pasta);
            var temporario = Path.Combine(Pasta, $".baixando-{Guid.NewGuid():N}.tmp");
            try
            {
                await File.WriteAllBytesAsync(temporario, conteudo, ct).ConfigureAwait(false);
                // A data do LRU é a do relógio do caixa, a mesma da renovação a cada uso.
                File.SetLastWriteTimeUtc(temporario, relogio.Agora.UtcDateTime);
                File.Move(temporario, destino, overwrite: true);
            }
            finally
            {
                if (File.Exists(temporario))
                {
                    File.Delete(temporario);
                }
            }

            _falhas.TryRemove(sha256!, out _);
            DescartarSePassou(sha256!, conteudo.Length);
            return destino;
        }
        catch (OperationCanceledException) when (ct.IsCancellationRequested)
        {
            throw;
        }
        catch (Exception e)
        {
            // Rede, prazo, API antiga (404), resposta fora do contrato, disco cheio ou sem permissão: só o placeholder.
            return Falhou(sha256!, e.Message);
        }
        finally
        {
            _vagas.Release();
        }
    }

    /// <summary>
    /// A imagem já está no disco e confere com o sha256: renova a data dela (o "usado por último" do LRU) e devolve verdadeiro.
    /// A que não confere (corrompida) é apagada, para ser baixada de novo. Nunca lança por disco (salvo o cancelamento).
    /// </summary>
    private async Task<bool> UsarDoDiscoAsync(string destino, string sha256, CancellationToken ct)
    {
        if (!File.Exists(destino))
        {
            return false;
        }

        try
        {
            var conteudo = await File.ReadAllBytesAsync(destino, ct).ConfigureAwait(false);
            if (conteudo.Length > 0 && string.Equals(Convert.ToHexStringLower(SHA256.HashData(conteudo)), sha256, StringComparison.Ordinal))
            {
                File.SetLastWriteTimeUtc(destino, relogio.Agora.UtcDateTime);
                return true;
            }

            _log.LogWarning("Imagem {Sha256} corrompida no cache: apagada para baixar de novo", sha256);
            File.Delete(destino);
            lock (_travaDescarte)
            {
                _bytesEmCache = null;
            }

            return false;
        }
        catch (OperationCanceledException) when (ct.IsCancellationRequested)
        {
            throw;
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException)
        {
            // Sem conseguir ler ou renovar a data: a imagem que existe vale como está (a tela confere se ela abre).
            return File.Exists(destino);
        }
    }

    /// <summary>
    /// Depois de um download (<paramref name="bytes"/> novos), o descarte LRU (SYNC 6.12): passado o
    /// <see cref="LimiteCacheBytes"/>, apaga as imagens de data mais antiga até 90% dele, menos a <paramref name="recemBaixada"/>
    /// e a em uso. A conta do total é feita uma vez e mantida pelos downloads; refeita a cada descarte.
    /// </summary>
    private void DescartarSePassou(string recemBaixada, long bytes)
    {
        lock (_travaDescarte)
        {
            try
            {
                if (_bytesEmCache is { } conhecido)
                {
                    _bytesEmCache = conhecido + bytes;
                }
                else
                {
                    _bytesEmCache = Imagens().Sum(f => f.Length);
                }

                if (_bytesEmCache <= LimiteCacheBytes)
                {
                    return;
                }

                var alvo = LimiteCacheBytes / 10 * 9;
                var arquivos = Imagens().OrderBy(f => f.LastWriteTimeUtc).ThenBy(f => f.Name, StringComparer.Ordinal).ToList();
                var total = arquivos.Sum(f => f.Length);
                var emUso = _emUso;
                var logotipo = _logotipo;
                var apagadas = 0;
                foreach (var arquivo in arquivos)
                {
                    if (total <= alvo)
                    {
                        break;
                    }

                    var sha = Path.GetFileNameWithoutExtension(arquivo.Name);
                    if (sha == recemBaixada || sha == emUso || sha == logotipo)
                    {
                        continue;
                    }

                    try
                    {
                        var tamanho = arquivo.Length;
                        arquivo.Delete();
                        total -= tamanho;
                        apagadas++;
                    }
                    catch (Exception e) when (e is IOException or UnauthorizedAccessException)
                    {
                        // Presa por outro processo: fica para o próximo descarte.
                    }
                }

                _bytesEmCache = total;
                _log.LogInformation("Cache de imagens passou de {Limite} bytes: {Apagadas} imagem(ns) menos usada(s) apagada(s), {Total} bytes agora",
                    LimiteCacheBytes, apagadas, total);
            }
            catch (Exception e) when (e is IOException or UnauthorizedAccessException)
            {
                _bytesEmCache = null;
                _log.LogInformation("Descarte do cache de imagens adiado ({Motivo})", e.Message);
            }
        }
    }

    /// <summary>
    /// As imagens da pasta (só os nomes <c>&lt;sha256&gt;.webp</c> e <c>&lt;sha256&gt;.png</c>: o temporário de um download em
    /// andamento fica).
    /// </summary>
    private IEnumerable<FileInfo> Imagens()
    {
        var pasta = new DirectoryInfo(Pasta);
        return pasta.Exists
            ? pasta.EnumerateFiles()
                .Where(f => VarianteImagem.Todas.Any(v => string.Equals(f.Extension, v.Extensao, StringComparison.Ordinal))
                            && FormatoSha256().IsMatch(Path.GetFileNameWithoutExtension(f.Name)))
            : [];
    }

    private string? Falhou(string sha256, string motivo)
    {
        _falhas[sha256] = relogio.Agora;
        _log.LogInformation("Imagem {Sha256} não baixada ({Motivo}); a tela segue com o placeholder", sha256, motivo);
        return null;
    }
}
