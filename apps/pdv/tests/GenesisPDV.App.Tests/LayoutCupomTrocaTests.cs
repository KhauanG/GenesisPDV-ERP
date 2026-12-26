using System.Globalization;
using GenesisPDV.Core.Vales;
using GenesisPDV.Hardware.Impressora;

namespace GenesisPDV.App.Tests;

/// <summary>
/// O cupom de troca e o comprovante da troca impressos (PDV 19.3; F3-B49): o cupom com o Code128 do <c>CT…</c> (o mesmo
/// código que o <see cref="CodigoVale.ConferirCupomTroca"/> aceita), os itens com as quantidades e sem nenhum preço e o
/// "Válido para troca até"; o comprovante com os itens devolvidos, o total, o destino e o código do vale. Os dois em 48 e
/// em 32 colunas, dentro da largura. Loja, venda e itens inventados.
/// </summary>
public class LayoutCupomTrocaTests
{
    private static readonly TimeZoneInfo Fuso = Core.Comum.DiaOperacional.ObterFuso(Core.Comum.DiaOperacional.FusoPadrao);

    private static readonly string Codigo = CodigoVale.MontarCupomTroca(1, 2, 123);

    private static DadosCupomTroca Cupom() => new(
        "Loja 1 - Demonstração", Codigo, "L01-C02-000123", new DateTimeOffset(2026, 12, 20, 15, 30, 0, TimeSpan.Zero), new DateOnly(2027, 1, 19),
        [new ItemCupomTroca(2m, "UN", "CAMISETA BÁSICA TAMANHO M COM ESTAMPA DA LOJA"), new ItemCupomTroca(1.25m, "KG", "QUEIJO MUSSARELA")]);

    [Theory]
    [InlineData(48)]
    [InlineData(32)]
    public void Cupom_de_troca_leva_o_codigo_os_itens_e_a_validade_sem_precos(int colunas)
    {
        var linhas = RenderizadorEscPos.Renderizar(LayoutCupomTroca.CupomTroca(Cupom(), Fuso, colunas), colunas);
        var texto = string.Join('\n', linhas);
        Assert.Contains(LayoutCupomTroca.TituloCupom, texto, StringComparison.Ordinal);
        Assert.Contains(string.Format(CultureInfo.InvariantCulture, RenderizadorEscPos.MarcaCodigoBarras, Codigo), texto, StringComparison.Ordinal);
        Assert.True(CodigoVale.ConferirCupomTroca(Codigo) is { Valido: true, Loja: 1, Caixa: 2, Numero: 123 });
        Assert.Contains("L01-C02-000123", texto, StringComparison.Ordinal);
        Assert.Contains("2 UN", texto, StringComparison.Ordinal);
        Assert.Contains("1,250 KG", texto, StringComparison.Ordinal);
        Assert.Contains("QUEIJO MUSSARELA", texto, StringComparison.Ordinal);
        Assert.Contains("19/01/2027", texto, StringComparison.Ordinal);
        Assert.Contains("Válido para troca até", texto, StringComparison.Ordinal);
        Assert.Contains(LayoutCupomTroca.NaoFiscal, texto, StringComparison.Ordinal);
        // Sem preço: nem "R$", nem valor com centavos.
        Assert.DoesNotContain("R$", texto, StringComparison.Ordinal);
        Assert.DoesNotMatch(@"\d+,\d{2}(?!\d)", texto.Replace("1,250", string.Empty, StringComparison.Ordinal));
        Assert.All(linhas.Where(l => !l.StartsWith('✂')), l => Assert.True(l.Length <= colunas, $"linha de {l.Length} > {colunas}: {l}"));
    }

    [Theory]
    [InlineData(48)]
    [InlineData(32)]
    public void Comprovante_da_troca_leva_os_itens_o_total_o_destino_e_o_vale(int colunas)
    {
        var dados = new DadosComprovanteTroca(
            "Loja 1 - Demonstração", "L01-C02-000123", new DateTimeOffset(2026, 12, 21, 10, 0, 0, TimeSpan.Zero),
            [new ItemComprovanteTroca(1m, "CAMISETA BÁSICA TAMANHO M COM ESTAMPA DA LOJA", 49.90m)], 49.90m, "Vale-troca", "VC010200000080",
            "Cliente de Teste", "Tamanho errado", "MARIA", "CARLOS");
        var linhas = RenderizadorEscPos.Renderizar(LayoutCupomTroca.ComprovanteTroca(dados, Fuso, colunas), colunas);
        var texto = string.Join('\n', linhas);
        Assert.Contains(LayoutCupomTroca.TituloComprovante, texto, StringComparison.Ordinal);
        Assert.Contains("L01-C02-000123", texto, StringComparison.Ordinal);
        Assert.Contains("49,90", texto, StringComparison.Ordinal);
        Assert.Contains("R$ 49,90", texto, StringComparison.Ordinal);
        Assert.Contains("Vale-troca", texto, StringComparison.Ordinal);
        Assert.Contains("VC010200000080", texto, StringComparison.Ordinal);
        Assert.Contains("Motivo: Tamanho errado", texto, StringComparison.Ordinal);
        Assert.Contains("Liberado por: CARLOS", texto, StringComparison.Ordinal);
        Assert.All(linhas.Where(l => !l.StartsWith('✂')), l => Assert.True(l.Length <= colunas, $"linha de {l.Length} > {colunas}: {l}"));

        // Sem a venda de origem (D224) e em dinheiro: sem a linha do vale.
        var semOrigem = RenderizadorEscPos.RenderizarTexto(LayoutCupomTroca.ComprovanteTroca(
            dados with { VendaOrigem = null, Destino = "Dinheiro", CodigoVale = null, AutorizadoPor = null }, Fuso, colunas), colunas);
        Assert.Contains("sem a venda", semOrigem, StringComparison.Ordinal);
        Assert.DoesNotContain("Vale:", semOrigem, StringComparison.Ordinal);
        Assert.DoesNotContain("Liberado por", semOrigem, StringComparison.Ordinal);
    }
}
