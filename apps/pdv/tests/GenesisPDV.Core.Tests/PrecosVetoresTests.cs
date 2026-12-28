using System.Globalization;
using System.Text.Json;
using GenesisPDV.Core.Comum;
using GenesisPDV.Core.Numeros;
using GenesisPDV.Core.Precos;
using GenesisPDV.Core.Produtos;
using GenesisPDV.Core.Vendas;
using static GenesisPDV.Core.Tests.CatalogoTeste;

namespace GenesisPDV.Core.Tests;

/// <summary>
/// Vetores da regra de preço (<c>packages/shared/testes/precos/regra-preco.vetores.json</c>; PDV 11.2, 11.3, 11.3.1;
/// F3-B17, e o parcelado do passo 9, F3-B18): os mesmos que o <c>precos.spec.ts</c> passa pelo <c>resolverPreco</c> do shared (o espelho que o ERP usa no
/// "Simular" do mix). Um caso que dá preço ou origem diferentes aqui e lá é o caixa e o ERP calculando diferente. Desde o
/// F3-B54 os vetores trazem também a embalagem lida (o fardo) e o preço manual (o digitado e o do Ctrl+F6), que o
/// <c>venda-calculo.spec.ts</c> passa pelo <c>resolverPrecoDec</c> e pelo <c>valorDaLinha</c> do shared (o cálculo da venda
/// do ERP), e a linha inteira (<c>esperado.linha</c>), conferida aqui pela própria <see cref="Venda"/>, com o adicional dos
/// complementos (<c>acrescimo_unitario</c>) e as recusas do preço manual (<c>esperado.erro</c>, com a mensagem do caixa).
/// </summary>
public class PrecosVetoresTests
{
    private static readonly JsonElement Vetor = JsonDocument.Parse(
        File.ReadAllText(Path.Combine(AppContext.BaseDirectory, "fixtures", "precos", "regra-preco.vetores.json"))).RootElement;

    /// <summary>Os casos da regra (o manual não passa pelo <see cref="MotorPreco"/>: é a linha que deixa de ser recalculada).</summary>
    public static TheoryData<string> Casos()
    {
        var casos = new TheoryData<string>();
        foreach (var caso in Vetor.GetProperty("casos").EnumerateArray().Where(c => !c.TryGetProperty("preco_manual", out _)))
        {
            casos.Add(caso.GetProperty("nome").GetString()!);
        }

        return casos;
    }

    /// <summary>Os casos com a linha inteira esperada (F3-B54).</summary>
    public static TheoryData<string> Linhas() => ComEsperado("linha");

    /// <summary>Os preços manuais recusados pelas bordas do caixa (<see cref="RegrasPrecoManual.ValidarPreco"/>).</summary>
    public static TheoryData<string> Recusas() => ComEsperado("erro");

    private static TheoryData<string> ComEsperado(string campo)
    {
        var casos = new TheoryData<string>();
        foreach (var caso in Vetor.GetProperty("casos").EnumerateArray().Where(c => c.GetProperty("esperado").TryGetProperty(campo, out _)))
        {
            casos.Add(caso.GetProperty("nome").GetString()!);
        }

        return casos;
    }

    [Theory]
    [MemberData(nameof(Casos))]
    public void MotorPreco_igual_ao_resolverPreco_do_shared(string nome)
    {
        var caso = Caso(nome);
        var produto = ProdutoDoVetor(caso);
        var parametros = new ParametrosPreco(
            Loja1, caso.GetProperty("usa_preco_volume").GetBoolean(), caso.GetProperty("tipo_preco").GetString()!,
            Parcelado: caso.TryGetProperty("parcelado", out var parcelado) && parcelado.GetBoolean());

        var r = MotorPreco.Resolver(
            produto,
            caso.GetProperty("promocao_vigente").GetBoolean(),
            Valor(caso.GetProperty("qtd_total")),
            Opcional(caso, "qtd_grupo"),
            Embalagem(caso),
            parametros);

        var esperado = caso.GetProperty("esperado");
        // A embalagem é preço ÷ fator sem arredondar (o desempate usa o valor exato): o vetor dela fica em 4 casas.
        var preco = r.Origem == OrigemPreco.Embalagem ? Arredondamento.Arred4(r.Preco) : r.Preco;
        Assert.Equal((Valor(esperado.GetProperty("preco")), esperado.GetProperty("origem").GetString()), (preco, r.Origem));
        Assert.Contains(r.Origem, OrigemPreco.Todas);
    }

    /// <summary>
    /// A linha inteira pela <see cref="Venda"/> do caixa (F3-B54): a embalagem lida (o fardo, com o valor autoritativo dele),
    /// o preço digitado do Solicita preço na inclusão e o Alterar preço do Ctrl+F6 depois dela, com o <c>preco_tabela</c>
    /// que o limite de desconto mede e o adicional do complemento escolhido. Os mesmos números que o <c>valorDaLinha</c> do
    /// shared dá.
    /// </summary>
    [Theory]
    [MemberData(nameof(Linhas))]
    public void Venda_do_caixa_igual_a_linha_do_shared(string nome)
    {
        var caso = Caso(nome);
        var linha = caso.GetProperty("esperado").GetProperty("linha");
        var item = MontarLinha(caso, out var recusa);
        Assert.Null(recusa);

        Assert.Equal(
            (Valor(linha.GetProperty("quantidade")), Valor(linha.GetProperty("preco_tabela")), Valor(linha.GetProperty("preco_unitario")),
                Valor(linha.GetProperty("valor_bruto")), caso.GetProperty("esperado").GetProperty("origem").GetString()),
            (item!.Quantidade, item.PrecoTabela, item.PrecoUnitario, item.ValorBruto, item.OrigemPreco));
    }

    /// <summary>
    /// O preço manual fora das bordas (zero, negativo, mais de 2 casas, acima do máximo): o caixa recusa na inclusão do
    /// digitado ou no Ctrl+F6, com a mesma mensagem que o <c>resolverPrecoDec</c> do shared dá (código <c>PRECO_INVALIDO</c>).
    /// </summary>
    [Theory]
    [MemberData(nameof(Recusas))]
    public void Venda_do_caixa_recusa_o_preco_manual_como_o_shared(string nome)
    {
        var caso = Caso(nome);
        var esperado = caso.GetProperty("esperado");
        Assert.Equal("PRECO_INVALIDO", esperado.GetProperty("erro").GetString());

        _ = MontarLinha(caso, out var recusa);

        Assert.Equal(esperado.GetProperty("mensagem").GetString(), Assert.IsType<RegraNegocioException>(recusa).Message);
    }

    private static readonly Guid GrupoAdicional = Guid.Parse("01a18761-0000-7000-8000-000000000001");
    private static readonly Guid OpcaoAdicional = Guid.Parse("01a18761-0000-7000-8000-000000000002");

    /// <summary>
    /// Monta a linha do vetor numa <see cref="Venda"/>: o fardo lido, o produto com o complemento do <c>acrescimo_unitario</c>,
    /// o preço digitado na inclusão ou o Ctrl+F6 depois dela. Só a operação do preço manual pode recusar (em
    /// <paramref name="recusa"/>): a inclusão de um vetor do Ctrl+F6 tem de passar.
    /// </summary>
    private static ItemVenda? MontarLinha(JsonElement caso, out Exception? recusa)
    {
        var manual = caso.TryGetProperty("preco_manual", out var m) ? m : (JsonElement?)null;
        var digitado = manual is { } d && d.TryGetProperty("digitado", out var dg) && dg.GetBoolean();
        var produto = ProdutoDoVetor(caso);
        if (digitado)
        {
            produto = produto with { SolicitaPreco = true };
        }

        IReadOnlyCollection<Guid>? complementos = null;
        if (Opcional(caso, "acrescimo_unitario") is { } adicional)
        {
            produto = produto with
            {
                Tipo = TipoProduto.ComComplementos,
                GruposComplementos =
                [
                    new GrupoComplementos(GrupoAdicional, "Adicionais", 1, 1, true, 1, [new OpcaoComplemento(OpcaoAdicional, "ADICIONAL DO VETOR", adicional)]),
                ],
            };
            complementos = [OpcaoAdicional];
        }

        var venda = VendaPreco(caso.GetProperty("usa_preco_volume").GetBoolean());
        var quantidade = Valor(caso.GetProperty("qtd_total"));
        var embalagem = Embalagem(caso);
        ItemVenda? item = null;
        if (embalagem is { } e)
        {
            item = venda.AdicionarItem(Fardo(produto, e.CodigoBarrasId, e.Fator, e.Preco), quantidade / e.Fator, "FARDO", Fixtures.Agora, complementos: complementos);
        }
        else if (digitado)
        {
            recusa = Record.Exception(() => item = venda.AdicionarItem(Lido(produto), quantidade, "LIDO", Fixtures.Agora, complementos: complementos,
                precoDigitado: new PrecoDigitado(Valor(manual!.Value.GetProperty("preco")))));
            return item;
        }
        else
        {
            item = venda.AdicionarItem(Lido(produto), quantidade, "LIDO", Fixtures.Agora, complementos: complementos);
        }

        recusa = null;
        if (manual is { } alterado)
        {
            var preco = Valor(alterado.GetProperty("preco"));
            var sequencia = item.Sequencia;
            recusa = Record.Exception(() => Assert.True(venda.AlterarPrecoItem(sequencia, preco, 100m).Aplicado));
        }

        return item;
    }

    [Fact]
    public void Os_vetores_cobrem_a_embalagem_e_o_manual()
    {
        var casos = Vetor.GetProperty("casos").EnumerateArray().ToList();
        Assert.True(casos.Count(c => c.TryGetProperty("embalagem", out _)) > 5);
        Assert.True(casos.Count(c => c.TryGetProperty("preco_manual", out _)) > 5);
        Assert.True(Linhas().Count > 10);
        Assert.True(Recusas().Count > 4);
        Assert.Contains(casos, c => c.TryGetProperty("acrescimo_unitario", out _) && c.TryGetProperty("preco_manual", out var pm) && !pm.TryGetProperty("digitado", out _));
    }

    private static JsonElement Caso(string nome) =>
        Vetor.GetProperty("casos").EnumerateArray().Single(c => c.GetProperty("nome").GetString() == nome);

    private static readonly Guid CodigoFardo = Guid.Parse("01a18760-0000-7000-8000-000000000012");

    private static EmbalagemPreco? Embalagem(JsonElement caso) =>
        caso.TryGetProperty("embalagem", out var e)
            ? new EmbalagemPreco(CodigoFardo, Valor(e.GetProperty("fator")), Opcional(e, "preco"), "FD")
            : null;

    private static ProdutoVenda ProdutoDoVetor(JsonElement caso)
    {
        var p = caso.GetProperty("produto");
        GrupoPrecoQuantidade? grupo = p.TryGetProperty("grupo", out var g)
            ? new GrupoPrecoQuantidade(MixId, "MIX", g.GetProperty("modo").GetString() == "grupo" ? ModoPrecoGrupo.Grupo : ModoPrecoGrupo.Produto,
                Faixas: Faixas(g))
            : null;
        // A promoção fora de vigor acaba ontem: a Venda decide pela data (o MotorPreco recebe o flag do vetor).
        var tabela = new TabelaPreco(
            PrecoVendaLoja: Opcional(p, "preco_loja"),
            PrecoPromocional: Opcional(p, "preco_promocional"),
            PromocaoFim: caso.GetProperty("promocao_vigente").GetBoolean() ? null : Fixtures.Agora.AddDays(-1),
            PrecoAtacado: Opcional(p, "preco_atacado"),
            QtdMinimaAtacado: Opcional(p, "qtd_minima_atacado"),
            Faixas: Faixas(p),
            Grupo: grupo,
            PrecoParcelado: Opcional(p, "preco_parcelado"));
        return Produto("VETOR", Valor(p.GetProperty("preco_venda")), tabela);
    }

    [Fact]
    public void Os_vetores_cobrem_o_F8_e_o_parcelado()
    {
        var casos = Vetor.GetProperty("casos").EnumerateArray().ToList();
        var tipos = casos.Select(c => c.GetProperty("tipo_preco").GetString()).ToList();
        Assert.True(tipos.Count(t => t == TipoPrecoVenda.Atacado) > 5);
        // O tipo do vetor é sempre o do F8: o parcelado vem à parte (o tipo de antes dele segue nos produtos sem parcelado).
        Assert.All(tipos, t => Assert.Contains(t, TipoPrecoVenda.DoF8));
        Assert.True(casos.Count(c => c.TryGetProperty("parcelado", out var p) && p.GetBoolean()) > 3);
    }

    private static decimal Valor(JsonElement e) => decimal.Parse(e.GetString()!, CultureInfo.InvariantCulture);

    private static decimal? Opcional(JsonElement objeto, string nome) =>
        objeto.TryGetProperty(nome, out var e) && e.ValueKind == JsonValueKind.String ? Valor(e) : null;

    private static List<FaixaPreco>? Faixas(JsonElement objeto) =>
        objeto.TryGetProperty("faixas", out var lista)
            ? lista.EnumerateArray().Select(f => new FaixaPreco(
                Valor(f.GetProperty("quantidade_inicial")),
                Opcional(f, "quantidade_final"),
                Valor(f.GetProperty("preco")),
                f.GetProperty("loja").GetString() switch
                {
                    "loja" => Loja1,
                    "outra" => Loja2,
                    _ => null,
                })).ToList()
            : null;
}
