using GenesisPDV.Hardware.Impressora;
using GenesisPDV.Sync.Cliente;
using Microsoft.Extensions.Logging;

namespace GenesisPDV.App.Servicos;

/// <summary>
/// O logotipo da loja como imagem de 1 bit (Fase 3, F3-B25; README › decisão 112): lido do cache local de imagens pelo
/// sha256 da <c>cupom_mono</c>, para o cupom saber se pode levar a marca (<see cref="ServicoVenda"/>) e para a impressora
/// trocar a marca pela imagem na hora de imprimir (<see cref="ImpressoraDoTerminal"/>). Nunca vai à rede e nunca lança
/// por disco: sem a imagem, o cupom sai sem o logotipo.
/// <para>
/// Guarda em memória só o resultado definitivo do último sha256 (o conteúdo é endereçado pelo sha256, então nunca fica
/// velho): a imagem lida, ou o PNG que não abre (fora do formato, <see cref="FormatException"/>, que não muda relendo).
/// Uma falha passageira de leitura (o antivírus ou o indexador do Windows segurando o arquivo) não fica guardada: o
/// próximo cupom tenta ler de novo.
/// </para>
/// </summary>
/// <param name="ler">Lê o arquivo (os testes simulam a falha passageira); nulo = <see cref="File.ReadAllBytesAsync(string, CancellationToken)"/>.</param>
public sealed class LogotiposCupom(CacheImagens imagens, ILogger<LogotiposCupom> log, Func<string, CancellationToken, Task<byte[]>>? ler = null)
{
    private sealed record Lido(string Sha256, ImagemMonocromatica? Imagem);

    private volatile Lido? _lido;

    /// <summary>A imagem do logotipo de <paramref name="sha256"/>, ou nula fora do cache, com o PNG fora do formato ou sem conseguir ler agora.</summary>
    public async Task<ImagemMonocromatica?> LerAsync(string sha256, CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(sha256);
        if (_lido is { } lido && lido.Sha256 == sha256)
        {
            return lido.Imagem;
        }

        if (await imagens.NoDiscoAsync(sha256, VarianteImagem.CupomMono, ct) is not { } caminho)
        {
            return null;
        }

        ImagemMonocromatica? imagem;
        try
        {
            imagem = ImagemMonocromatica.LerPng(await (ler is null ? File.ReadAllBytesAsync(caminho, ct) : ler(caminho, ct)));
        }
        catch (FormatException e)
        {
            log.LogWarning("Logotipo {Sha256} do cupom não abriu ({Motivo}): o cupom sai sem ele", sha256, e.Message);
            imagem = null;
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException)
        {
            // Passageira: não guarda, o próximo cupom lê de novo.
            log.LogWarning("Logotipo {Sha256} do cupom não foi lido agora ({Motivo}): este sai sem ele", sha256, e.Message);
            return null;
        }

        _lido = new Lido(sha256, imagem);
        return imagem;
    }
}
