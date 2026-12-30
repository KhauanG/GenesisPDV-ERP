using System.Globalization;
using System.Text.Json;
using GenesisPDV.Core.Templates;

namespace GenesisPDV.Core.Tests;

/// <summary>
/// Vetores do template de orçamento na térmica (<c>packages/shared/testes/sync/orcamento.termico.vetores.json</c>; F3-B76,
/// README do PDV › decisão 148): os mesmos que o Vitest de <c>packages/shared</c> (<c>templates-termico.spec.ts</c>)
/// confere. Um bloco que saísse diferente faria a pré-visualização do ERP mostrar um papel e o caixa imprimir outro.
/// </summary>
public class TemplateTermicoVetoresTests
{
    private static readonly JsonElement Vetor = JsonDocument.Parse(
        File.ReadAllText(Path.Combine(AppContext.BaseDirectory, "fixtures", "sync", "orcamento.termico.vetores.json"))).RootElement;

    private static TheoryData<string> Descricoes(string lista)
    {
        var d = new TheoryData<string>();
        foreach (var c in Vetor.GetProperty(lista).EnumerateArray())
        {
            d.Add(c.GetProperty("descricao").GetString()!);
        }

        return d;
    }

    private static JsonElement Caso(string lista, string descricao) =>
        Vetor.GetProperty(lista).EnumerateArray().Single(c => c.GetProperty("descricao").GetString() == descricao);

    public static TheoryData<string> CasosBlocos() => Descricoes("blocos");

    public static TheoryData<string> CasosRenderizar() => Descricoes("renderizar");

    public static TheoryData<string> CasosValores() => Descricoes("valores_orcamento");

    private static string? Texto(JsonElement e, string nome) =>
        e.TryGetProperty(nome, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() : null;

    private static ItemTemplate Item(JsonElement i) => new(
        Texto(i, "codigo")!, Texto(i, "descricao")!, Texto(i, "quantidade")!, Texto(i, "unidade")!, Texto(i, "precoUnitario")!,
        Texto(i, "desconto")!, Texto(i, "total")!);

    /// <summary>O bloco no formato do vetor (o JSON do shared), para comparar a lista inteira de uma vez.</summary>
    private static string Json(BlocoTermico b) => b.Tipo switch
    {
        TipoBlocoTermico.Separador => "separador",
        TipoBlocoTermico.Itens => "itens" + (b.Itens is null ? string.Empty : ":" + string.Join("|", b.Itens.Select(i => i.ToString()))),
        TipoBlocoTermico.Colunas => $"colunas:{b.Texto}⇥{b.Direita}",
        _ => $"{b.Tipo.ToString().ToLowerInvariant()}:{b.Texto}",
    };

    private static string Json(JsonElement b)
    {
        var tipo = b.GetProperty("tipo").GetString()!;
        return tipo switch
        {
            "separador" => "separador",
            "itens" => "itens" + (b.TryGetProperty("itens", out var itens)
                ? ":" + string.Join("|", itens.EnumerateArray().Select(i => Item(i).ToString()))
                : string.Empty),
            "colunas" => $"colunas:{Texto(b, "esquerda")}⇥{Texto(b, "direita")}",
            _ => $"{tipo}:{Texto(b, "texto")}",
        };
    }

    [Fact]
    public void O_padrao_de_fabrica_e_o_catalogo_sao_os_do_shared()
    {
        Assert.Equal(TemplateTermico.ConteudoPadraoFabrica, Vetor.GetProperty("conteudo_padrao_fabrica").GetString());
        Assert.True(TemplateTermico.EhPadraoDeFabrica(TemplateTermico.ConteudoPadraoFabrica));
        Assert.False(TemplateTermico.EhPadraoDeFabrica(TemplateTermico.ConteudoPadraoFabrica + "<p>Volte sempre</p>"));
        Assert.False(TemplateTermico.EhPadraoDeFabrica(null));
        var esperado = Vetor.GetProperty("catalogo").EnumerateArray()
            .Select(v => $"{v.GetProperty("nome").GetString()}[{string.Join(",", v.GetProperty("sinonimos").EnumerateArray().Select(s => s.GetString()))}]{v.GetProperty("itens").GetBoolean()}")
            .ToList();
        var atual = CatalogoTemplateOrcamento.Variaveis.Select(v => $"{v.Nome}[{string.Join(",", v.Sinonimos)}]{v.Itens}").ToList();
        Assert.Equal(esperado, atual);
    }

    [Theory]
    [MemberData(nameof(CasosBlocos))]
    public void Converte_o_html_nos_mesmos_blocos(string descricao)
    {
        var c = Caso("blocos", descricao);
        Assert.Equal(
            c.GetProperty("blocos").EnumerateArray().Select(Json).ToList(),
            TemplateTermico.Blocos(c.GetProperty("html").GetString()!).Select(Json).ToList());
    }

    [Theory]
    [MemberData(nameof(CasosRenderizar))]
    public void Renderiza_com_os_mesmos_valores(string descricao)
    {
        var c = Caso("renderizar", descricao);
        var dados = c.GetProperty("dados");
        var valores = dados.GetProperty("valores").EnumerateObject()
            .ToDictionary(p => p.Name, p => p.Value.ValueKind == JsonValueKind.String ? p.Value.GetString() : null);
        var itens = dados.GetProperty("itens").EnumerateArray().Select(Item).ToList();
        var blocos = TemplateTermico.Renderizar(TemplateTermico.Blocos(c.GetProperty("html").GetString()!), valores, itens);
        Assert.Equal(c.GetProperty("blocos").EnumerateArray().Select(Json).ToList(), blocos.Select(Json).ToList());
    }

    [Theory]
    [MemberData(nameof(CasosValores))]
    public void Monta_os_valores_do_orcamento_como_o_shared(string descricao)
    {
        var c = Caso("valores_orcamento", descricao);
        var o = c.GetProperty("orcamento");
        static decimal D(JsonElement e, string nome) => decimal.Parse(e.GetProperty(nome).GetString()!, CultureInfo.InvariantCulture);
        static DateOnly Data(JsonElement e, string nome) => DateOnly.ParseExact(e.GetProperty(nome).GetString()!, "yyyy-MM-dd", CultureInfo.InvariantCulture);
        var orcamento = new OrcamentoTemplate(
            o.GetProperty("codigo").GetInt32(), Data(o, "data"), Data(o, "validoAte"), Texto(o, "vendedorNome"), Texto(o, "nome")!,
            Texto(o, "pessoaDocumento"), Texto(o, "telefone"), Texto(o, "email"), Texto(o, "observacoes"), Texto(o, "condicoesPagamento"),
            D(o, "subtotalBruto"), D(o, "descontoValor"), D(o, "total"),
            [.. o.GetProperty("itens").EnumerateArray().Select(i => new ItemOrcamentoTemplate(
                i.GetProperty("produtoCodigo").ValueKind == JsonValueKind.Number ? i.GetProperty("produtoCodigo").GetInt32() : null,
                Texto(i, "descricao")!, D(i, "quantidade"), Texto(i, "unidade")!, D(i, "precoUnitario"), D(i, "descontoItem"), D(i, "valorTotal")))]);
        var r = ValoresTemplateOrcamento.Montar(orcamento);
        foreach (var p in c.GetProperty("valores").EnumerateObject())
        {
            Assert.True(r.Valores.ContainsKey(p.Name), p.Name);
            Assert.Equal(p.Value.ValueKind == JsonValueKind.String ? p.Value.GetString() : null, r.Valores[p.Name]);
        }

        Assert.Equal(c.GetProperty("valores").EnumerateObject().Count(), r.Valores.Count);
        Assert.Equal(c.GetProperty("itens").EnumerateArray().Select(Item).ToList(), r.Itens);
    }

    [Fact]
    public void Formata_reais_e_quantidades_como_o_shared()
    {
        foreach (var par in Vetor.GetProperty("formatos").GetProperty("reais").EnumerateArray())
        {
            var valor = decimal.Parse(par[0].GetString()!, CultureInfo.InvariantCulture);
            Assert.Equal(par[1].GetString(), ValoresTemplateOrcamento.Reais(valor));
        }

        foreach (var par in Vetor.GetProperty("formatos").GetProperty("quantidades").EnumerateArray())
        {
            var valor = decimal.Parse(par[0].GetString()!, CultureInfo.InvariantCulture);
            Assert.Equal(par[1].GetString(), ValoresTemplateOrcamento.Quantidade(valor));
        }
    }

    [Fact]
    public void O_espaco_das_pontas_e_o_do_trim_do_javascript()
    {
        // O conjunto que o `String.prototype.trim` do node corta (conferido em todo o plano básico): o do .NET sem o
        // U+0085 e com o U+FEFF. Um caractere a mais ou a menos faria o papel diferente da pré-visualização do ERP.
        int[] js = [0x9, 0xa, 0xb, 0xc, 0xd, 0x20, 0xa0, 0x1680, 0x2000, 0x2001, 0x2002, 0x2003, 0x2004, 0x2005, 0x2006,
            0x2007, 0x2008, 0x2009, 0x200a, 0x2028, 0x2029, 0x202f, 0x205f, 0x3000, 0xfeff];
        var atual = Enumerable.Range(0, 0x10000).Where(c => EspacoDasPontas.EhEspaco((char)c)).ToArray();
        Assert.Equal(js, atual);
        Assert.Equal("a\u0085", EspacoDasPontas.Aparar("\uFEFF a\u0085 \uFEFF"));
        Assert.Equal("\uFEFF a\u0085", EspacoDasPontas.ApararFim("\uFEFF a\u0085\uFEFF "));
        Assert.True(EspacoDasPontas.EmBranco("\uFEFF \u00a0"));
        Assert.False(EspacoDasPontas.EmBranco("\u0085"));
        Assert.True(EspacoDasPontas.EmBranco(null));
        Assert.Equal("cliente.nome", CatalogoTemplateOrcamento.Canonico("\uFEFF cliente.nome\uFEFF"));
        Assert.Null(CatalogoTemplateOrcamento.Canonico("\u0085cliente.nome"));
    }

    [Theory]
    [InlineData("\uFEFFR$ 0,00\uFEFF", false)]
    [InlineData("\uFEFF", false)]
    [InlineData("\u0085", true)]
    [InlineData("R$ 2,00", true)]
    public void O_desconto_do_item_corta_as_pontas_como_o_shared(string desconto, bool esperado) =>
        Assert.Equal(esperado, new ItemTemplate("1", "X", "1", "UN", "R$ 1,00", desconto, "R$ 1,00").TemDesconto);

    [Fact]
    public void Html_malformado_nao_lanca()
    {
        foreach (var html in new[] { "", "<", "<p", "<p class=\"a>texto", "<script>sem fim", "&#xFFFFFFF;&#0;&#55296;", "<table><td>a<td>b</table></td>", "</p></li></ul></table>" })
        {
            var blocos = TemplateTermico.Blocos(html);
            Assert.NotNull(blocos);
        }

        Assert.Equal("texto:&#0; &#55296;", Json(Assert.Single(TemplateTermico.Blocos("&#0; &#55296;"))));
    }
}
