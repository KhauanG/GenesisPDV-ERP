using System.Buffers.Binary;
using System.IO.Compression;

namespace GenesisPDV.Hardware.Impressora;

/// <summary>
/// Imagem de 1 bit para a térmica (Fase 3, F3-B25; SYNC 6.12; README › decisão 112): o logotipo da loja no cupom. Os pontos
/// ficam como o <c>GS v 0</c> os quer — linha a linha, 8 pontos por byte com o primeiro no bit mais alto, 1 = preto — e o
/// resto do último byte da linha em branco.
/// <list type="bullet">
/// <item><see cref="LerPng"/> lê só o PNG que a API gera na variante <c>cupom_mono</c> (1 bit por ponto, cinza ou paleta,
/// sem entrelaçamento): o caixa não tem biblioteca de imagem e não precisa de uma. Qualquer outra coisa é
/// <see cref="FormatException"/>, e o cupom sai sem o logotipo. A integridade vem do sha256 conferido no cache.</item>
/// <item><see cref="Reduzir"/> cabe a imagem na largura de impressão do papel (<see cref="LarguraPontos"/>): a
/// <c>cupom_mono</c> vem com até 576 pontos (80 mm) e o papel de 58 mm imprime 384; cada ponto novo é preto quando pelo
/// menos metade da área que ele cobre era preta.</item>
/// <item><see cref="ParaEscPos"/> monta os comandos <c>GS v 0</c> (modo normal) em blocos de
/// <see cref="QrCodeEscPos.LinhasPorBloco"/> linhas, como o QR em imagem.</item>
/// </list>
/// </summary>
public sealed class ImagemMonocromatica
{
    /// <summary>A maior largura aceita: a da impressão no papel de 80 mm (48 colunas de 12 pontos).</summary>
    public const int LarguraMaxima = 576;

    /// <summary>A maior altura aceita (a <c>cupom_mono</c> tem até 288; o dobro de folga, 72 mm de papel).</summary>
    public const int AlturaMaxima = 576;

    private static ReadOnlySpan<byte> AssinaturaPng => [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A];

    private readonly byte[] _pontos;

    public ImagemMonocromatica(int largura, int altura, byte[] pontos)
    {
        ArgumentNullException.ThrowIfNull(pontos);
        if (largura is < 1 or > LarguraMaxima || altura is < 1 or > AlturaMaxima)
        {
            throw new ArgumentOutOfRangeException(nameof(largura), $"Imagem de {largura} × {altura} pontos fora do limite do cupom.");
        }

        if (pontos.Length != (largura + 7) / 8 * altura)
        {
            throw new ArgumentException("O tamanho dos pontos não confere com a largura e a altura.", nameof(pontos));
        }

        Largura = largura;
        Altura = altura;
        _pontos = pontos;
    }

    public int Largura { get; }

    public int Altura { get; }

    public int BytesPorLinha => (Largura + 7) / 8;

    /// <summary>Os pontos no formato do <c>GS v 0</c> (cópia).</summary>
    public byte[] Pontos => [.. _pontos];

    public bool Preto(int x, int y) => (_pontos[(y * BytesPorLinha) + (x >> 3)] & (0x80 >> (x & 7))) != 0;

    /// <summary>
    /// A largura de impressão, em pontos, do papel com <paramref name="colunas"/> colunas (<see cref="ConstrutorEscPos"/>):
    /// 576 no 80 mm (48), 512 na TM-T88 no 80 mm (42), 384 no 58 mm (32) e 360 na TM-T88 no 58 mm (30).
    /// </summary>
    public static int LarguraPontos(int colunas) => colunas switch
    {
        48 => 576,
        42 => 512,
        32 => 384,
        30 => 360,
        _ => throw new ArgumentOutOfRangeException(nameof(colunas), "Colunas suportadas: 48, 42, 32 ou 30."),
    };

    /// <summary>
    /// A imagem com no máximo <paramref name="larguraMaxima"/> pontos de largura, na mesma proporção (ela mesma quando já
    /// cabe). Cada ponto novo cobre uma área da original e é preto quando pelo menos metade dela era preta.
    /// </summary>
    public ImagemMonocromatica Reduzir(int larguraMaxima)
    {
        ArgumentOutOfRangeException.ThrowIfLessThan(larguraMaxima, 1);
        if (Largura <= larguraMaxima)
        {
            return this;
        }

        var largura = larguraMaxima;
        var altura = (int)Math.Max(1, Math.Round((double)Altura * largura / Largura, MidpointRounding.AwayFromZero));
        var bytesPorLinha = (largura + 7) / 8;
        var pontos = new byte[bytesPorLinha * altura];
        for (var y = 0; y < altura; y++)
        {
            var y0 = (int)((long)y * Altura / altura);
            var y1 = Math.Max(y0 + 1, (int)((long)(y + 1) * Altura / altura));
            for (var x = 0; x < largura; x++)
            {
                var x0 = (int)((long)x * Largura / largura);
                var x1 = Math.Max(x0 + 1, (int)((long)(x + 1) * Largura / largura));
                var pretos = 0;
                for (var yy = y0; yy < y1; yy++)
                {
                    for (var xx = x0; xx < x1; xx++)
                    {
                        if (Preto(xx, yy))
                        {
                            pretos++;
                        }
                    }
                }

                if (pretos * 2 >= (y1 - y0) * (x1 - x0))
                {
                    pontos[(y * bytesPorLinha) + (x >> 3)] |= (byte)(0x80 >> (x & 7));
                }
            }
        }

        return new ImagemMonocromatica(largura, altura, pontos);
    }

    /// <summary>
    /// Os comandos <c>GS v 0</c> (modo normal) da imagem inteira, em blocos de até <paramref name="linhasPorBloco"/> linhas
    /// (imagem grande num comando só estoura o buffer de modelos simples).
    /// </summary>
    public byte[] ParaEscPos(int linhasPorBloco = QrCodeEscPos.LinhasPorBloco)
    {
        ArgumentOutOfRangeException.ThrowIfLessThan(linhasPorBloco, 1);
        var saida = new List<byte>(_pontos.Length + (8 * ((Altura / linhasPorBloco) + 1)));
        for (var inicio = 0; inicio < Altura; inicio += linhasPorBloco)
        {
            var linhas = Math.Min(linhasPorBloco, Altura - inicio);
            saida.AddRange([EscPos.Gs, (byte)'v', (byte)'0', 0,
                (byte)(BytesPorLinha & 0xFF), (byte)(BytesPorLinha >> 8), (byte)(linhas & 0xFF), (byte)(linhas >> 8)]);
            saida.AddRange(_pontos.AsSpan(inicio * BytesPorLinha, linhas * BytesPorLinha));
        }

        return [.. saida];
    }

    /// <summary>
    /// Lê o PNG de 1 bit da <c>cupom_mono</c>: cinza (o bit 0 é preto) ou paleta de até 2 cores (a cor de luminância abaixo
    /// da metade é preta), sem entrelaçamento, com os filtros de linha do PNG. Até <see cref="LarguraMaxima"/> ×
    /// <see cref="AlturaMaxima"/> pontos. Fora disso, <see cref="FormatException"/>.
    /// </summary>
    public static ImagemMonocromatica LerPng(ReadOnlySpan<byte> png)
    {
        if (png.Length < AssinaturaPng.Length || !png[..AssinaturaPng.Length].SequenceEqual(AssinaturaPng))
        {
            throw new FormatException("Não é um PNG.");
        }

        int largura = 0, altura = 0, tipoCor = -1;
        bool[]? pretoDaPaleta = null;
        using var comprimido = new MemoryStream();
        var pos = AssinaturaPng.Length;
        var fim = false;
        while (!fim)
        {
            if (png.Length - pos < 12)
            {
                throw new FormatException("PNG cortado.");
            }

            var tamanho = BinaryPrimitives.ReadUInt32BigEndian(png[pos..]);
            if (tamanho > (uint)(png.Length - pos - 12))
            {
                throw new FormatException("PNG cortado.");
            }

            var tipo = png.Slice(pos + 4, 4);
            var dados = png.Slice(pos + 8, (int)tamanho);
            pos += 12 + (int)tamanho;
            if (tipo.SequenceEqual("IHDR"u8))
            {
                if (dados.Length != 13 || tipoCor != -1)
                {
                    throw new FormatException("Cabeçalho do PNG inválido.");
                }

                var l = BinaryPrimitives.ReadUInt32BigEndian(dados);
                var a = BinaryPrimitives.ReadUInt32BigEndian(dados[4..]);
                if (l is < 1 or > LarguraMaxima || a is < 1 or > AlturaMaxima)
                {
                    throw new FormatException($"Logotipo de {l} × {a} pontos: o cupom aceita até {LarguraMaxima} × {AlturaMaxima}.");
                }

                // Profundidade 1; cinza (0) ou paleta (3); compressão, filtro e entrelaçamento padrão (0).
                if (dados[8] != 1 || dados[9] is not (0 or 3) || dados[10] != 0 || dados[11] != 0 || dados[12] != 0)
                {
                    throw new FormatException("O logotipo do cupom precisa ser um PNG de 1 bit sem entrelaçamento.");
                }

                (largura, altura, tipoCor) = ((int)l, (int)a, dados[9]);
            }
            else if (tipoCor == -1)
            {
                throw new FormatException("PNG sem o cabeçalho no começo.");
            }
            else if (tipo.SequenceEqual("PLTE"u8))
            {
                if (dados.Length % 3 != 0 || dados.Length / 3 is < 1 or > 2)
                {
                    throw new FormatException("Paleta do PNG inválida para 1 bit.");
                }

                pretoDaPaleta = new bool[2];
                for (var i = 0; i < dados.Length / 3; i++)
                {
                    // Luminância (BT.601) abaixo da metade = preto; a cor que falta na paleta fica branca.
                    var luminancia = (299 * dados[i * 3]) + (587 * dados[(i * 3) + 1]) + (114 * dados[(i * 3) + 2]);
                    pretoDaPaleta[i] = luminancia < 128 * 1000;
                }
            }
            else if (tipo.SequenceEqual("IDAT"u8))
            {
                comprimido.Write(dados);
            }
            else if (tipo.SequenceEqual("IEND"u8))
            {
                fim = true;
            }
        }

        if (tipoCor == 3 && pretoDaPaleta is null)
        {
            throw new FormatException("PNG de paleta sem a paleta.");
        }

        var bytesPorLinha = (largura + 7) / 8;
        var bruto = new byte[(bytesPorLinha + 1) * altura];
        comprimido.Position = 0;
        using (var zlib = new ZLibStream(comprimido, CompressionMode.Decompress))
        {
            try
            {
                zlib.ReadExactly(bruto);
            }
            catch (Exception e) when (e is EndOfStreamException or InvalidDataException)
            {
                throw new FormatException("Dados do PNG incompletos ou corrompidos.", e);
            }
        }

        var pontos = new byte[bytesPorLinha * altura];
        var anterior = new byte[bytesPorLinha];
        var linha = new byte[bytesPorLinha];
        for (var y = 0; y < altura; y++)
        {
            var inicio = y * (bytesPorLinha + 1);
            Desfiltrar(bruto[inicio], bruto.AsSpan(inicio + 1, bytesPorLinha), anterior, linha);
            for (var x = 0; x < largura; x++)
            {
                var bit = (linha[x >> 3] >> (7 - (x & 7))) & 1;
                var preto = tipoCor == 0 ? bit == 0 : pretoDaPaleta![bit];
                if (preto)
                {
                    pontos[(y * bytesPorLinha) + (x >> 3)] |= (byte)(0x80 >> (x & 7));
                }
            }

            (anterior, linha) = (linha, anterior);
        }

        return new ImagemMonocromatica(largura, altura, pontos);
    }

    /// <summary>Desfaz o filtro da linha do PNG (0 a 4; com 1 bit por ponto, o "ponto anterior" é o byte anterior).</summary>
    private static void Desfiltrar(byte filtro, ReadOnlySpan<byte> filtrada, ReadOnlySpan<byte> anterior, Span<byte> linha)
    {
        for (var i = 0; i < filtrada.Length; i++)
        {
            var esquerda = i > 0 ? linha[i - 1] : 0;
            var cima = anterior[i];
            var diagonal = i > 0 ? anterior[i - 1] : 0;
            linha[i] = filtro switch
            {
                0 => filtrada[i],
                1 => (byte)(filtrada[i] + esquerda),
                2 => (byte)(filtrada[i] + cima),
                3 => (byte)(filtrada[i] + ((esquerda + cima) >> 1)),
                4 => (byte)(filtrada[i] + Paeth(esquerda, cima, diagonal)),
                _ => throw new FormatException("Filtro de linha do PNG desconhecido."),
            };
        }
    }

    private static int Paeth(int a, int b, int c)
    {
        var p = a + b - c;
        var pa = Math.Abs(p - a);
        var pb = Math.Abs(p - b);
        var pc = Math.Abs(p - c);
        return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
    }
}
