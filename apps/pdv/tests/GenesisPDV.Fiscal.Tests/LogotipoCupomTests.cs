using System.IO.Compression;
using GenesisPDV.Core.Produtos;
using GenesisPDV.Core.Vendas;
using GenesisPDV.Hardware.Impressora;

namespace GenesisPDV.Fiscal.Tests;

/// <summary>
/// Logotipo da loja no cupom (Fase 3, F3-B25; SYNC 6.12; README do PDV › decisão 112): o leitor do PNG de 1 bit da
/// <c>cupom_mono</c> (com a fixture que a API gerou, ponto a ponto), a redução ao papel de 58 mm, os blocos <c>GS v 0</c>, o
/// cupom que leva só a marca do logotipo no topo (o canônico da fila pequeno) e sem ele igual ao de antes, e o adaptador que
/// troca a marca pela imagem na largura do papel da impressora de agora (ou por nada, sem a imagem).
/// </summary>
public class LogotipoCupomTests
{
    private static readonly string PastaFixtures = Path.Combine(AppContext.BaseDirectory, "fixtures", "imagens");

    private static byte[] FixturePng => File.ReadAllBytes(Path.Combine(PastaFixtures, "logotipo.cupom_mono.png"));

    private static readonly string Sha = Convert.ToHexStringLower(System.Security.Cryptography.SHA256.HashData(FixturePng));

    private static string[] FixturePontos =>
        File.ReadAllText(Path.Combine(PastaFixtures, "logotipo.cupom_mono.pontos.txt")).TrimEnd().Split('\n');

    [Fact]
    public void Le_o_png_da_cupom_mono_gerado_pela_api_ponto_a_ponto()
    {
        var imagem = ImagemMonocromatica.LerPng(FixturePng);

        Assert.Equal(576, imagem.Largura);
        Assert.Equal(216, imagem.Altura);
        var linhas = imagem.Pontos.Chunk(imagem.BytesPorLinha).Select(Convert.ToHexStringLower).ToArray();
        Assert.Equal(FixturePontos, linhas);
        // A moldura é preta e o quadrado cinza-claro (136) ficou branco.
        Assert.True(imagem.Preto(0, 0));
        Assert.False(imagem.Preto(486, 108));
    }

    public static TheoryData<byte> Filtros => [0, 1, 2, 3, 4];

    [Theory]
    [MemberData(nameof(Filtros))]
    public void Desfaz_cada_filtro_de_linha_do_png_em_cinza_e_em_paleta(byte filtro)
    {
        // Um xadrez de 13 × 9 com uma linha toda preta: largura que não fecha o byte (o resto da linha fica branco).
        static bool Preto(int x, int y) => y == 4 || ((x / 2) + y) % 2 == 0;

        var cinza = ImagemMonocromatica.LerPng(PngTeste.Gerar(13, 9, tipoCor: 0, Preto, filtro));
        var paleta = ImagemMonocromatica.LerPng(PngTeste.Gerar(13, 9, tipoCor: 3, Preto, filtro, pretoNoIndice0: true));

        foreach (var imagem in new[] { cinza, paleta })
        {
            Assert.Equal((13, 9), (imagem.Largura, imagem.Altura));
            for (var y = 0; y < 9; y++)
            {
                for (var x = 0; x < 13; x++)
                {
                    Assert.Equal(Preto(x, y), imagem.Preto(x, y));
                }

                // Os 3 bits que sobram no último byte da linha são brancos.
                Assert.Equal(0, imagem.Pontos[(y * 2) + 1] & 0x07);
            }
        }
    }

    [Fact]
    public void Recusa_o_que_nao_e_a_cupom_mono()
    {
        static bool Preto(int x, int y) => (x + y) % 3 == 0;

        Assert.Throws<FormatException>(() => ImagemMonocromatica.LerPng("não é imagem"u8));
        Assert.Throws<FormatException>(() => ImagemMonocromatica.LerPng(FixturePng.AsSpan(0, 60)));
        Assert.Throws<FormatException>(() => ImagemMonocromatica.LerPng(PngTeste.Gerar(10, 10, 0, Preto, 0, profundidade: 8)));
        Assert.Throws<FormatException>(() => ImagemMonocromatica.LerPng(PngTeste.Gerar(10, 10, 0, Preto, 0, entrelacado: true)));
        Assert.Throws<FormatException>(() => ImagemMonocromatica.LerPng(PngTeste.Gerar(10, 10, 0, Preto, filtro: 5)));
        Assert.Throws<FormatException>(() => ImagemMonocromatica.LerPng(PngTeste.Gerar(577, 10, 0, Preto, 0)));
        Assert.Throws<FormatException>(() => ImagemMonocromatica.LerPng(PngTeste.Gerar(10, 577, 0, Preto, 0)));
        Assert.Throws<FormatException>(() => ImagemMonocromatica.LerPng(PngTeste.Gerar(10, 10, 3, Preto, 0, semPaleta: true)));
        Assert.Throws<FormatException>(() => ImagemMonocromatica.LerPng(PngTeste.Gerar(10, 10, 0, Preto, 0, dadosCortados: true)));
    }

    [Fact]
    public void Reduz_ao_papel_de_58_mm_na_proporcao_e_os_blocos_gs_v_0_tem_ate_128_linhas()
    {
        var imagem = ImagemMonocromatica.LerPng(FixturePng);

        var reduzida = imagem.Reduzir(ImagemMonocromatica.LarguraPontos(32));

        Assert.Equal((384, 144), (reduzida.Largura, reduzida.Altura));
        Assert.Same(imagem, imagem.Reduzir(576));
        // A moldura continua preta e o miolo branco continua branco.
        Assert.True(reduzida.Preto(0, 0) && reduzida.Preto(383, 143));
        Assert.False(reduzida.Preto(324, 72));

        var comandos = reduzida.ParaEscPos();
        Assert.Equal((8 * 2) + (48 * 144), comandos.Length);
        Assert.Equal(new byte[] { EscPos.Gs, (byte)'v', (byte)'0', 0, 48, 0, 128, 0 }, comandos[..8]);
        var segundo = 8 + (48 * 128);
        Assert.Equal(new byte[] { EscPos.Gs, (byte)'v', (byte)'0', 0, 48, 0, 16, 0 }, comandos[segundo..(segundo + 8)]);
    }

    [Fact]
    public void Cupom_leva_so_a_marca_do_logotipo_no_topo_e_sem_ele_igual_ao_de_antes()
    {
        var venda = VendaFinalizada();
        var sem = new CabecalhoDocumento("Loja Fictícia", "Razão Fictícia", null, null, null, null, "Maria");

        var semLogo = LayoutComprovanteVenda.Gerar(venda, sem);
        var comLogo = LayoutComprovanteVenda.Gerar(venda, sem with { LogotipoSha256 = Sha });

        // Sem o logotipo, os bytes são os de sempre (o cabeçalho começa pelo nome da loja).
        Assert.Equal(semLogo, LayoutComprovanteVenda.Gerar(venda, sem with { LogotipoSha256 = null }));
        Assert.Equal("LOJA FICTÍCIA", RenderizadorEscPos.Renderizar(semLogo)[0].Trim());
        // Com ele, o canônico da fila leva só a marca com o sha256, centralizada antes do nome: nenhum ponto da imagem
        // (o cupom cresce 77 bytes, não os ~20 KB do raster), e a visualização mostra a imagem no lugar.
        Assert.Equal(-1, IndiceDe(comLogo, [EscPos.Gs, (byte)'v', (byte)'0']));
        Assert.Equal(semLogo.Length + 77, comLogo.Length);
        Assert.Equal(new[] { Sha }, LogotipoEscPos.Referencias(comLogo));
        var inicio = IndiceDe(comLogo, LogotipoEscPos.Marca(Sha));
        Assert.Equal(new byte[] { EscPos.Esc, (byte)'a', 1 }, comLogo[(inicio - 3)..inicio]);
        var linhas = RenderizadorEscPos.Renderizar(comLogo);
        Assert.Equal(RenderizadorEscPos.MarcaImagem, linhas[0]);
        Assert.Equal(RenderizadorEscPos.Renderizar(semLogo), linhas.Skip(1));

        // Em 32 colunas, a mesma marca (a largura sai na hora de imprimir).
        var estreito = LayoutComprovanteVenda.Gerar(venda, sem with { LogotipoSha256 = Sha }, colunas: 32);
        Assert.Equal(new[] { Sha }, LogotipoEscPos.Referencias(estreito));
        Assert.Throws<ArgumentException>(() => LogotipoEscPos.Marca("ABC"));
        Assert.Throws<ArgumentException>(() => LogotipoEscPos.Marca(Sha.ToUpperInvariant()));
    }

    [Fact]
    public void Adaptador_troca_a_marca_pela_imagem_na_largura_do_papel_de_agora_e_sem_ela_o_cupom_sai_sem_logotipo()
    {
        var venda = VendaFinalizada();
        var cabecalho = new CabecalhoDocumento("Loja Fictícia", "Razão Fictícia", null, null, null, null, "Maria", LogotipoSha256: Sha);
        // Cupom gravado no papel de 80 mm e reimpresso depois de trocar para o de 58 mm: a largura vem da impressora de agora.
        var canonico = LayoutComprovanteVenda.Gerar(venda, cabecalho, colunas: 48);
        var logotipos = new Dictionary<string, ImagemMonocromatica> { [Sha] = ImagemMonocromatica.LerPng(FixturePng) };

        var no80 = AdaptadorEscPos.Adaptar(canonico, new ConfiguracaoImpressora { Papel = LarguraPapel.Mm80 }, logotipos);
        var no58 = AdaptadorEscPos.Adaptar(canonico, new ConfiguracaoImpressora { Papel = LarguraPapel.Mm58 }, logotipos);

        var blocos80 = Blocos(no80);
        Assert.All(blocos80, b => Assert.Equal(72, b.LarguraBytes));
        Assert.Equal(216, blocos80.Sum(b => b.Linhas));
        var blocos58 = Blocos(no58);
        Assert.All(blocos58, b => Assert.Equal(48, b.LarguraBytes));
        Assert.Equal(144, blocos58.Sum(b => b.Linhas));
        // A marca não chega à impressora; a imagem fica centralizada (o ESC a 1 antes dela).
        Assert.Empty(LogotipoEscPos.Referencias(no80));
        var inicio = IndiceDe(no80, [EscPos.Gs, (byte)'v', (byte)'0']);
        Assert.Equal(new byte[] { EscPos.Esc, (byte)'a', 1 }, no80[(inicio - 3)..inicio]);
        // Só a imagem muda: o texto sai igual nos dois papéis.
        Assert.Equal(RenderizadorEscPos.Renderizar(no80), RenderizadorEscPos.Renderizar(no58));
        Assert.Equal(RenderizadorEscPos.MarcaImagem, RenderizadorEscPos.Renderizar(no58)[0]);

        // Sem a imagem (fora do cache, ou outro sha256), nada sai no lugar da marca: o cupom de antes.
        var semLogo = AdaptadorEscPos.Adaptar(
            LayoutComprovanteVenda.Gerar(venda, cabecalho with { LogotipoSha256 = null }, colunas: 48),
            new ConfiguracaoImpressora { Papel = LarguraPapel.Mm80 });
        var outro = new Dictionary<string, ImagemMonocromatica> { [new string('0', 64)] = logotipos[Sha] };
        foreach (var semImagem in new[] { null, outro })
        {
            var adaptado = AdaptadorEscPos.Adaptar(canonico, new ConfiguracaoImpressora { Papel = LarguraPapel.Mm80 }, semImagem);
            Assert.Equal(-1, IndiceDe(adaptado, [EscPos.Gs, (byte)'v', (byte)'0']));
            Assert.Empty(LogotipoEscPos.Referencias(adaptado));
            Assert.Equal(RenderizadorEscPos.Renderizar(semLogo), RenderizadorEscPos.Renderizar(adaptado));
        }
    }

    private static List<(int LarguraBytes, int Linhas)> Blocos(byte[] dados)
    {
        var blocos = new List<(int, int)>();
        for (var i = IndiceDe(dados, [EscPos.Gs, (byte)'v', (byte)'0']); i >= 0 && i + 8 <= dados.Length;)
        {
            if (dados[i] != EscPos.Gs || dados[i + 1] != (byte)'v' || dados[i + 2] != (byte)'0')
            {
                break;
            }

            var largura = dados[i + 4] | (dados[i + 5] << 8);
            var linhas = dados[i + 6] | (dados[i + 7] << 8);
            blocos.Add((largura, linhas));
            i += 8 + (largura * linhas);
        }

        return blocos;
    }

    private static int IndiceDe(byte[] dados, byte[] procurado) => dados.AsSpan().IndexOf(procurado);

    private static Venda VendaFinalizada()
    {
        var agora = new DateTimeOffset(2026, 12, 1, 15, 0, 0, TimeSpan.Zero);
        var venda = Venda.Iniciar(Guid.CreateVersion7(), 9, new ContextoVenda(Guid.CreateVersion7(), Guid.CreateVersion7(), 1, Guid.CreateVersion7(), 2, null),
            Guid.CreateVersion7(), agora);
        venda.AdicionarItem(new ProdutoResolvido(new ProdutoVenda(Guid.CreateVersion7(), 1, "0001", "AGUA FICTICIA 500", "UN", 3m)), 1m, "0001", agora);
        return venda;
    }

    /// <summary>
    /// Monta PNGs de teste de 1 bit (e os quebrados de propósito), com o filtro de linha pedido em todas as linhas. O CRC
    /// dos pedaços vai zerado: o leitor do caixa não o confere (a integridade é o sha256 do cache).
    /// </summary>
    private static class PngTeste
    {
        public static byte[] Gerar(
            int largura, int altura, byte tipoCor, Func<int, int, bool> preto, byte filtro, bool pretoNoIndice0 = false,
            byte profundidade = 1, bool entrelacado = false, bool semPaleta = false, bool dadosCortados = false)
        {
            var bytesPorLinha = profundidade == 1 ? (largura + 7) / 8 : largura;
            var bruto = new List<byte>();
            var anterior = new byte[bytesPorLinha];
            for (var y = 0; y < altura; y++)
            {
                var linha = new byte[bytesPorLinha];
                for (var x = 0; x < largura; x++)
                {
                    var p = preto(x, y);
                    if (profundidade != 1)
                    {
                        linha[x] = p ? (byte)0 : (byte)255;
                        continue;
                    }

                    // Cinza: 1 = branco. Paleta: o índice da cor (preto no 0 ou no 1).
                    var bit = tipoCor == 0 ? !p : p != pretoNoIndice0;
                    if (bit)
                    {
                        linha[x >> 3] |= (byte)(0x80 >> (x & 7));
                    }
                }

                bruto.Add(filtro);
                for (var i = 0; i < bytesPorLinha; i++)
                {
                    int esquerda = i > 0 ? linha[i - 1] : 0, cima = anterior[i], diagonal = i > 0 ? anterior[i - 1] : 0;
                    var previsto = filtro switch
                    {
                        1 => esquerda,
                        2 => cima,
                        3 => (esquerda + cima) >> 1,
                        4 => Paeth(esquerda, cima, diagonal),
                        _ => 0,
                    };
                    bruto.Add((byte)(linha[i] - previsto));
                }

                anterior = linha;
            }

            using var comprimido = new MemoryStream();
            using (var z = new ZLibStream(comprimido, CompressionLevel.Optimal, leaveOpen: true))
            {
                var dados = bruto.ToArray();
                z.Write(dados, 0, dadosCortados ? dados.Length / 2 : dados.Length);
            }

            var png = new List<byte>([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]);
            Pedaco(png, "IHDR", [.. U32(largura), .. U32(altura), profundidade, tipoCor, 0, 0, entrelacado ? (byte)1 : (byte)0]);
            if (tipoCor == 3 && !semPaleta)
            {
                Pedaco(png, "PLTE", pretoNoIndice0 ? [0, 0, 0, 255, 255, 255] : [255, 255, 255, 0, 0, 0]);
            }

            Pedaco(png, "IDAT", comprimido.ToArray());
            Pedaco(png, "IEND", []);
            return [.. png];
        }

        private static int Paeth(int a, int b, int c)
        {
            var p = a + b - c;
            int pa = Math.Abs(p - a), pb = Math.Abs(p - b), pc = Math.Abs(p - c);
            return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
        }

        private static byte[] U32(int v) => [(byte)(v >> 24), (byte)(v >> 16), (byte)(v >> 8), (byte)v];

        private static void Pedaco(List<byte> png, string tipo, byte[] dados)
        {
            png.AddRange(U32(dados.Length));
            png.AddRange(System.Text.Encoding.ASCII.GetBytes(tipo));
            png.AddRange(dados);
            png.AddRange([0, 0, 0, 0]);
        }
    }
}
