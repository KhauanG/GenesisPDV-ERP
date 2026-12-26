using GenesisPDV.Hardware.Impressora;

namespace GenesisPDV.App.Tests;

/// <summary>
/// O vale impresso (PDV 16.11, 23.2; F3-B47): o Code128 do <c>VC…</c>, valor, saldo, validade, os 4 dígitos e as frases da
/// loja em 48 e em 32 colunas, e a 2ª via com a marca e os mesmos dígitos do original (D226).
/// </summary>
public class LayoutValeTests
{
    private static readonly TimeZoneInfo Fuso = Core.Comum.DiaOperacional.ObterFuso(Core.Comum.DiaOperacional.FusoPadrao);

    private static DadosVale Dados(string? conferencia = "4821") => new(
        "Loja 1 - Demonstração", LayoutVale.TituloTroca, "VC010200000080", 4.50m, 4.50m, new DateOnly(2027, 3, 20),
        new DateTimeOffset(2026, 12, 20, 15, 30, 0, TimeSpan.Zero), conferencia, "Cliente de Teste", "Operador Demonstração",
        "Vale pessoal e intransferível: não troca por dinheiro.", "Obrigado pela preferência!");

    [Theory]
    [InlineData(48)]
    [InlineData(32)]
    public void Imprime_o_codigo_valor_saldo_validade_digitos_e_frases_dentro_da_largura(int colunas)
    {
        var bytes = LayoutVale.Gerar(Dados(), Fuso, colunas);
        var linhas = RenderizadorEscPos.Renderizar(bytes, colunas);
        var texto = string.Join('\n', linhas);
        Assert.Contains("VALE-TROCA", texto, StringComparison.Ordinal);
        Assert.Contains("VC010200000080", texto, StringComparison.Ordinal);
        Assert.Contains("R$ 4,50", texto, StringComparison.Ordinal);
        Assert.Contains("20/03/2027", texto, StringComparison.Ordinal);
        Assert.Contains("4821", texto, StringComparison.Ordinal);
        Assert.Contains("intransferível", texto, StringComparison.Ordinal);
        Assert.Contains("Obrigado pela preferência!", texto, StringComparison.Ordinal);
        Assert.Contains("Cliente: Cliente de Teste", texto, StringComparison.Ordinal);
        Assert.All(linhas.Where(l => !l.StartsWith('✂')), l => Assert.True(l.Length <= colunas, $"linha de {l.Length} > {colunas}: {l}"));
    }

    [Fact]
    public void Sem_a_conferencia_ligada_o_vale_sai_sem_o_bloco_dos_digitos()
    {
        var texto = RenderizadorEscPos.RenderizarTexto(LayoutVale.Gerar(Dados(conferencia: null), Fuso));
        Assert.DoesNotContain(LayoutVale.RotuloConferencia, texto, StringComparison.Ordinal);
    }

    [Fact]
    public void Segunda_via_leva_a_marca_e_os_mesmos_digitos_do_original()
    {
        var original = LayoutVale.Gerar(Dados(), Fuso);
        var via = LayoutVale.SegundaVia(original);
        var texto = RenderizadorEscPos.RenderizarTexto(via);
        Assert.StartsWith(LayoutVale.MarcaSegundaVia, texto.TrimStart(), StringComparison.Ordinal);
        Assert.Contains("4821", texto, StringComparison.Ordinal);
        Assert.True(via.AsSpan().IndexOf(original) > 0, "o conteúdo original vai inteiro, sem montar de novo");
    }
}
