using System.Text;

namespace GenesisPDV.Hardware.Impressora;

/// <summary>
/// O logotipo da loja no documento canônico (Fase 3, F3-B25; README › decisão 112): só uma <b>referência</b> pelo sha256
/// da <c>cupom_mono</c>, nunca os pontos. O canônico fica pequeno na <c>fila_impressao</c> (que guarda cada cupom para a
/// reimpressão), como o QR (<c>GS ( k</c>, expandido só na hora de imprimir): o <see cref="AdaptadorEscPos"/> troca a
/// marca pela imagem <c>GS v 0</c> do cache local, já na largura do papel da impressora de agora; sem a imagem no cache,
/// o cupom sai sem o logotipo.
/// <para>
/// A marca é um pacote <c>GS ( k pL pH cn fn</c> com o <c>cn</c> privado <see cref="Simbolo"/> (os da norma vão de 48 a
/// 53) e o sha256 em 64 hexadecimais minúsculos: o tamanho vem no próprio comando, então quem não a conhece (o
/// <see cref="RenderizadorEscPos"/>, ou uma impressora que recebesse o canônico cru) pula o pacote inteiro.
/// </para>
/// </summary>
public static class LogotipoEscPos
{
    /// <summary>O <c>cn</c> privado da marca (fora dos símbolos da norma ESC/POS).</summary>
    public const byte Simbolo = 0xE0;

    /// <summary>O <c>fn</c> da marca ('L', logotipo).</summary>
    public const byte Funcao = (byte)'L';

    private const int TamanhoSha = 64;

    /// <summary>O tamanho do corpo do pacote (<c>pL pH</c>): <c>cn</c>, <c>fn</c> e o sha256.</summary>
    private const int TamanhoCorpo = 2 + TamanhoSha;

    /// <summary>O começo da marca no documento: <c>GS ( k</c>, o tamanho, o <c>cn</c> e o <c>fn</c>.</summary>
    private static ReadOnlySpan<byte> Prefixo => [EscPos.Gs, (byte)'(', (byte)'k', TamanhoCorpo, 0, Simbolo, Funcao];

    /// <summary>A marca do logotipo de <paramref name="sha256"/> (64 hexadecimais minúsculos; outro texto é recusado).</summary>
    public static byte[] Marca(string sha256)
    {
        ArgumentNullException.ThrowIfNull(sha256);
        if (!ShaValido(sha256))
        {
            throw new ArgumentException("O sha256 do logotipo precisa ter 64 hexadecimais minúsculos.", nameof(sha256));
        }

        return [.. Prefixo, .. Encoding.ASCII.GetBytes(sha256)];
    }

    /// <summary>
    /// O sha256 do corpo de um <c>GS ( k</c> (o que vem depois de <c>pL pH</c>) quando ele é a marca do logotipo; nulo para
    /// qualquer outro pacote (o QR).
    /// </summary>
    public static string? ShaDoCorpo(ReadOnlySpan<byte> corpo)
    {
        if (corpo.Length != TamanhoCorpo || corpo[0] != Simbolo || corpo[1] != Funcao)
        {
            return null;
        }

        var sha = Encoding.ASCII.GetString(corpo[2..]);
        return ShaValido(sha) ? sha : null;
    }

    /// <summary>Os sha256 dos logotipos que o documento referencia (sem repetição), para buscar as imagens antes de adaptar.</summary>
    public static IReadOnlySet<string> Referencias(ReadOnlySpan<byte> documento)
    {
        var shas = new HashSet<string>(StringComparer.Ordinal);
        var prefixo = Prefixo;
        for (var i = documento.IndexOf(prefixo); i >= 0;)
        {
            var inicio = i + 5;
            if (inicio + TamanhoCorpo <= documento.Length && ShaDoCorpo(documento.Slice(inicio, TamanhoCorpo)) is { } sha)
            {
                shas.Add(sha);
            }

            var proximo = documento[(i + 1)..].IndexOf(prefixo);
            i = proximo < 0 ? -1 : i + 1 + proximo;
        }

        return shas;
    }

    private static bool ShaValido(string sha) =>
        sha.Length == TamanhoSha && sha.All(c => c is (>= '0' and <= '9') or (>= 'a' and <= 'f'));
}
