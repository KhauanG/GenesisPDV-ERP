using GenesisPDV.Hardware.Impressora;

namespace GenesisPDV.App.Tests;

/// <summary>
/// O Code128 na térmica (F3-B27, o crachá do supervisor; o F3-B49 o reusa no vale): o comando nativo <c>GS k 73</c> com o
/// conjunto B, que o <see cref="AdaptadorEscPos"/> passa inteiro em todo modelo (o tamanho abaixo de 0x20 não pode ser
/// tomado por controle solto) e o <see cref="RenderizadorEscPos"/> mostra com o texto legível.
/// </summary>
public class Code128EscPosTests
{
    private static byte[] Hex(string hex) => Convert.FromHexString(hex.Replace(" ", string.Empty, StringComparison.Ordinal));

    private static bool Contem(byte[] dados, byte[] trecho) => dados.AsSpan().IndexOf(trecho) >= 0;

    private static ConfiguracaoImpressora Config(ModeloImpressora modelo, LarguraPapel papel = LarguraPapel.Mm80) => new()
    {
        Modelo = modelo,
        Conexao = TipoConexao.Rede,
        Endereco = "127.0.0.1",
        Papel = papel,
    };

    [Fact]
    public void Monta_o_GS_k_73_com_o_conjunto_B_altura_modulo_e_texto_embaixo()
    {
        var bytes = new ConstrutorEscPos().Code128("U12").ParaBytes();
        // ESC a 1, GS h 80, GS w 2, GS H 2, GS f 0, GS k 73 5 "{BU12", LF, ESC a 0.
        Assert.True(Contem(bytes, Hex("1B6101 1D6850 1D7702 1D4802 1D6600 1D6B49 05 7B42553132 0A 1B6100")));
        Assert.Equal("a{b", EscPos.TextoCode128(new ConstrutorEscPos().Code128("a{b").ParaBytes().AsSpan()[^10..^4]));
    }

    [Fact]
    public void Recusa_o_que_o_conjunto_B_nao_tem()
    {
        Assert.Throws<ArgumentException>(() => new ConstrutorEscPos().Code128(string.Empty));
        Assert.Throws<ArgumentException>(() => new ConstrutorEscPos().Code128("Ação"));
        Assert.Throws<ArgumentException>(() => new ConstrutorEscPos().Code128("a\nb"));
        Assert.Throws<ArgumentException>(() => new ConstrutorEscPos().Code128(new string('1', 254)));
    }

    [Theory]
    [InlineData(ModeloImpressora.EpsonTmT20, LarguraPapel.Mm80)]
    [InlineData(ModeloImpressora.EpsonTmT88, LarguraPapel.Mm80)]
    [InlineData(ModeloImpressora.BematechMp4200Th, LarguraPapel.Mm58)]
    [InlineData(ModeloImpressora.GenericaEscPos, LarguraPapel.Mm80)]
    public void O_adaptador_passa_o_codigo_de_barras_inteiro(ModeloImpressora modelo, LarguraPapel papel)
    {
        var canonico = new ConstrutorEscPos().Linha("antes").Code128("U999999").Linha("depois").ParaBytes();
        var bytes = AdaptadorEscPos.Adaptar(canonico, Config(modelo, papel));
        Assert.True(Contem(bytes, Hex("1D6850 1D7702 1D4802 1D6600 1D6B49 09 7B42 55393939393939 0A")));
        Assert.Equal(["antes", "[Code128 U999999]", "depois"], RenderizadorEscPos.Renderizar(bytes).Where(l => !string.IsNullOrWhiteSpace(l)).Select(l => l.Trim()));
    }

    [Fact]
    public void O_layout_do_cracha_tem_o_nome_o_codigo_e_o_lembrete_do_PIN()
    {
        var texto = RenderizadorEscPos.RenderizarTexto(
            LayoutCracha.Gerar(Config(ModeloImpressora.EpsonTmT20), "Loja Centro", "Ana Teste", 12));
        Assert.Contains(LayoutCracha.Titulo, texto, StringComparison.Ordinal);
        Assert.Contains("ANA TESTE", texto, StringComparison.Ordinal);
        Assert.Contains("Código 12", texto, StringComparison.Ordinal);
        Assert.Contains("[Code128 U12]", texto, StringComparison.Ordinal);
        Assert.Contains("O PIN continua obrigatório", texto, StringComparison.Ordinal);
        Assert.Contains(RenderizadorEscPos.MarcaCorte, texto, StringComparison.Ordinal);
    }
}
