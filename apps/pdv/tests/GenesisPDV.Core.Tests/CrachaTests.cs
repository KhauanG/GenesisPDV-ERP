using System.Text.Json;
using GenesisPDV.Core.Caixa;

namespace GenesisPDV.Core.Tests;

/// <summary>
/// O crachá do supervisor (PDV 31.3; F3-B27) pelos vetores <c>packages/shared/testes/sync/cracha.vetores.json</c>, os
/// mesmos que o Vitest de <c>packages/shared</c> (<c>cracha.spec.ts</c>) confere: o crachá impresso pelo ERP tem de ser
/// lido pelo caixa.
/// </summary>
public class CrachaTests
{
    private static readonly JsonElement Vetor = JsonDocument.Parse(
        File.ReadAllText(Path.Combine(AppContext.BaseDirectory, "fixtures", "sync", "cracha.vetores.json"))).RootElement;

    public static TheoryData<string> Leituras()
    {
        var d = new TheoryData<string>();
        foreach (var c in Vetor.GetProperty("ler").EnumerateArray())
        {
            d.Add(c.GetProperty("descricao").GetString()!);
        }

        return d;
    }

    [Theory]
    [MemberData(nameof(Leituras))]
    public void Le_o_cracha_como_o_shared(string descricao)
    {
        var caso = Vetor.GetProperty("ler").EnumerateArray().Single(c => c.GetProperty("descricao").GetString() == descricao);
        var esperado = caso.GetProperty("codigo").ValueKind == JsonValueKind.Null ? (int?)null : caso.GetProperty("codigo").GetInt32();
        var leu = Cracha.TentarLer(caso.GetProperty("texto").GetString(), out var codigo);
        Assert.Equal(esperado, leu ? codigo : null);
        Assert.Equal(esperado is not null, Cracha.EhCracha(caso.GetProperty("texto").GetString()));
    }

    [Fact]
    public void Monta_o_cracha_como_o_shared_e_recusa_o_codigo_fora_da_faixa()
    {
        foreach (var c in Vetor.GetProperty("montar").EnumerateArray())
        {
            var conteudo = Cracha.Conteudo(c.GetProperty("codigo").GetInt32());
            Assert.Equal(c.GetProperty("conteudo").GetString(), conteudo);
            Assert.True(Cracha.TentarLer(conteudo, out var lido));
            Assert.Equal(c.GetProperty("codigo").GetInt32(), lido);
        }

        Assert.Throws<ArgumentOutOfRangeException>(() => Cracha.Conteudo(0));
        Assert.Throws<ArgumentOutOfRangeException>(() => Cracha.Conteudo(Cracha.CodigoMaximo + 1));
        Assert.False(Cracha.TentarLer(null, out _));
    }
}
