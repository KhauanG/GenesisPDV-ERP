using System.Globalization;
using System.Reflection;
using System.Text.Json;
using GenesisPDV.Core.Comum;
using GenesisPDV.Core.Numeros;
using GenesisPDV.Core.Precos;
using GenesisPDV.Core.Produtos;
using GenesisPDV.Core.Vendas;
using static GenesisPDV.Core.Tests.CatalogoTeste;
using static GenesisPDV.Core.Tests.Fixtures;

namespace GenesisPDV.Core.Tests;

/// <summary>
/// Vetores do cálculo da venda (F3-B54; <c>packages/shared/testes/precos/{rateio,combo,ficha,totais}.vetores.json</c>): os
/// mesmos que o <c>venda-calculo.spec.ts</c> passa pelo cálculo da venda do shared (o que a venda do ERP e a API usam). O
/// caixa confere cada arquivo pela regra dele: o <see cref="Rateio"/>, o <see cref="RateioCombo"/>, a
/// <see cref="Venda.AdicionarCombo"/>, a <see cref="Venda.ComponentesEstoque(ItemVenda)"/> e os totais de uma
/// <see cref="Venda"/> de verdade. Um caso que dá diferente aqui e lá é o caixa e o ERP calculando diferente.
/// </summary>
public class VendaCalculoVetoresTests
{
    private static JsonElement Ler(string arquivo) => JsonDocument.Parse(
        File.ReadAllText(Path.Combine(AppContext.BaseDirectory, "fixtures", "precos", arquivo))).RootElement;

    private static readonly JsonElement VetorRateio = Ler("rateio.vetores.json");
    private static readonly JsonElement VetorCombo = Ler("combo.vetores.json");
    private static readonly JsonElement VetorFicha = Ler("ficha.vetores.json");
    private static readonly JsonElement VetorTotais = Ler("totais.vetores.json");
    private static readonly JsonElement VetorLinhaMantida = Ler("linha-mantida.vetores.json");

    private static TheoryData<string> Nomes(JsonElement vetor, string lista)
    {
        var nomes = new TheoryData<string>();
        foreach (var caso in vetor.GetProperty(lista).EnumerateArray())
        {
            nomes.Add(caso.GetProperty("nome").GetString()!);
        }

        return nomes;
    }

    private static JsonElement Caso(JsonElement vetor, string lista, string nome) =>
        vetor.GetProperty(lista).EnumerateArray().Single(c => c.GetProperty("nome").GetString() == nome);

    // ------------------------------------------------------------ a linha com o preço do orçamento (D258; F3-B63)

    public static TheoryData<string> CasosLinhaMantida() => Nomes(VetorLinhaMantida, "casos");

    [Theory]
    [MemberData(nameof(CasosLinhaMantida))]
    public void Linha_do_orcamento_igual_ao_valorDaLinhaMantida_do_shared(string nome)
    {
        var caso = Caso(VetorLinhaMantida, "casos", nome);
        var orcamento = caso.GetProperty("orcamento");
        var linha = Venda.ValorDaLinhaMantida(
            Valor(orcamento.GetProperty("quantidade")), Valor(orcamento.GetProperty("precoUnitario")), Valor(caso.GetProperty("quantidade")),
            Valor(caso.GetProperty("precoCadastro")), Valor(caso.GetProperty("precoCadastroOrcamento")), Opcional(caso, "acrescimo") ?? 0m);
        var esperado = caso.GetProperty("esperado");
        Assert.Equal(
            (Valor(esperado.GetProperty("valorBruto")), Valor(esperado.GetProperty("precoUnitario")), Valor(esperado.GetProperty("precoTabela"))),
            (linha.ValorBruto, linha.PrecoUnitario, linha.PrecoTabela));
    }

    // ------------------------------------------------------------ rateio do total (12.4)

    public static TheoryData<string> CasosRateio() => Nomes(VetorRateio, "casos");

    [Theory]
    [MemberData(nameof(CasosRateio))]
    public void Rateio_igual_ao_ratearVenda_do_shared(string nome)
    {
        var caso = Caso(VetorRateio, "casos", nome);
        var bases = caso.GetProperty("bases").EnumerateArray()
            .Select(b => new BaseRateio(b.GetProperty("sequencia").GetInt32(), Valor(b.GetProperty("base"))))
            .ToList();
        var tipo = caso.GetProperty("tipo").GetString() == "desconto" ? TipoRateio.Desconto : TipoRateio.Acrescimo;
        var valor = Valor(caso.GetProperty("valor"));

        if (caso.TryGetProperty("erro", out _))
        {
            // DESCONTO_ACIMA_DO_MAXIMO: o caixa recusa antes (AplicarDescontoTotal) e o rateio também não deixa passar.
            Assert.Throws<RegraNegocioException>(() => Rateio.Distribuir(bases, valor, tipo));
            return;
        }

        var partes = Rateio.Distribuir(bases, valor, tipo);
        var esperado = caso.GetProperty("esperado").EnumerateObject()
            .ToDictionary(p => int.Parse(p.Name, CultureInfo.InvariantCulture), p => Valor(p.Value));
        Assert.Equal(esperado.OrderBy(p => p.Key), partes.OrderBy(p => p.Key));
    }

    // ------------------------------------------------------------ combo (10.9.1)

    public static TheoryData<string> CasosRateioCombo() => Nomes(VetorCombo, "rateio");

    public static TheoryData<string> CasosCombo() => Nomes(VetorCombo, "combos");

    [Theory]
    [MemberData(nameof(CasosRateioCombo))]
    public void RateioCombo_igual_ao_ratearCombo_do_shared(string nome)
    {
        var caso = Caso(VetorCombo, "rateio", nome);
        var linhas = caso.GetProperty("linhas").EnumerateArray()
            .Select(l => new PesoComponente(Valor(l.GetProperty("peso")), Valor(l.GetProperty("quantidade"))))
            .ToList();
        var valor = Valor(caso.GetProperty("valor"));

        if (caso.TryGetProperty("erro", out _))
        {
            Assert.Throws<RegraNegocioException>(() => RateioCombo.Distribuir(valor, linhas));
            return;
        }

        Assert.Equal(caso.GetProperty("esperado").EnumerateArray().Select(Valor), RateioCombo.Distribuir(valor, linhas));
    }

    [Theory]
    [MemberData(nameof(CasosCombo))]
    public void AdicionarCombo_igual_ao_expandirCombo_do_shared(string nome)
    {
        var caso = Caso(VetorCombo, "combos", nome);
        var k = caso.GetProperty("kit");
        var vigente = !k.TryGetProperty("promocao_vigente", out var v) || v.GetBoolean();
        var precosKit = new TabelaPreco(
            PrecoVendaLoja: Opcional(k, "preco_loja"),
            PrecoPromocional: Opcional(k, "preco_promocional"),
            PromocaoFim: vigente ? null : Agora.AddDays(-1));
        var kit = Produto("COMBO DO VETOR", Valor(k.GetProperty("preco_venda")), precosKit, TipoProduto.Kit);
        var posicoes = caso.GetProperty("posicoes").EnumerateArray().Select((p, i) => new PosicaoCombo(
            Guid.CreateVersion7(), $"Posição {i + 1}", Valor(p.GetProperty("quantidade")), i + 1,
            p.GetProperty("opcoes").EnumerateArray().Select((o, j) => new OpcaoCombo(
                j == 0 ? null : Guid.CreateVersion7(),
                Produto($"COMPONENTE {i + 1}.{j}", Valor(o.GetProperty("preco")),
                    unidade: o.TryGetProperty("fracionavel", out var f) && f.GetBoolean() ? "KG" : "UN"),
                Opcional(o, "acrescimo") ?? 0m)).ToList())).ToList();
        var combo = new ComboResolvido(kit, posicoes);
        var escolhas = caso.GetProperty("escolhas").EnumerateArray().Select(e => e.GetInt32()).ToList();
        var quantidade = Valor(caso.GetProperty("quantidade_combos"));
        var venda = VendaPreco();

        if (caso.TryGetProperty("erro", out _))
        {
            Assert.Throws<RegraNegocioException>(() => venda.AdicionarCombo(combo, escolhas, quantidade, null, Agora));
            Assert.Empty(venda.Itens);
            return;
        }

        var esperado = caso.GetProperty("esperado");
        Assert.Equal(Valor(esperado.GetProperty("preco_kit")), Venda.PrecoKit(kit, Agora));
        var linhas = venda.AdicionarCombo(combo, escolhas, quantidade, null, Agora);
        Assert.Equal(Valor(esperado.GetProperty("valor")), linhas.Sum(l => l.ValorBruto));
        Assert.All(linhas, l => Assert.Equal(Valor(esperado.GetProperty("preco_unitario_combo")), l.Kit!.PrecoUnitario));
        Assert.All(linhas, l => Assert.Equal(OrigemPreco.KitRateio, l.OrigemPreco));
        Assert.Equal(
            esperado.GetProperty("linhas").EnumerateArray().Select(l => (Valor(l.GetProperty("quantidade")), Valor(l.GetProperty("valor_bruto")),
                Valor(l.GetProperty("preco_unitario")), Valor(l.GetProperty("kit_acrescimo")))),
            linhas.Select(l => (l.Quantidade, l.ValorBruto, l.PrecoUnitario, l.Kit!.Acrescimo)));
    }

    // ------------------------------------------------------------ ficha técnica (10.9.2; D17)

    public static TheoryData<string> CasosFichaItem() => Nomes(VetorFicha, "itens");

    public static TheoryData<string> CasosFichaComplemento() => Nomes(VetorFicha, "complementos");

    private static readonly Guid[] Insumos = Enumerable.Range(1, 9).Select(i => Guid.Parse($"01a19200-0000-7000-8000-00000000000{i}")).ToArray();

    private static List<ComponenteFicha> Ficha(JsonElement caso) =>
        caso.GetProperty("ficha").EnumerateArray()
            .Select((f, i) => new ComponenteFicha(Insumos[i], null, Valor(f.GetProperty("quantidade")), Valor(f.GetProperty("perda_pct"))))
            .ToList();

    private static List<(int, decimal)> Esperado(JsonElement caso) =>
        caso.GetProperty("esperado").EnumerateArray()
            .Select(e => (e.GetProperty("indice").GetInt32(), Valor(e.GetProperty("quantidade"))))
            .ToList();

    private static List<(int, decimal)> Baixas(IEnumerable<ComponenteBaixa> baixas) =>
        baixas.Select(b => (Array.IndexOf(Insumos, b.ProdutoId), b.Quantidade)).ToList();

    [Theory]
    [MemberData(nameof(CasosFichaItem))]
    public void ComponentesEstoque_do_item_igual_ao_componentesDaFicha_do_shared(string nome)
    {
        var caso = Caso(VetorFicha, "itens", nome);
        var produto = Produto("PORÇÃO DO VETOR", 20.00m, tipo: caso.GetProperty("tipo").GetString()!) with
        {
            FichaTecnica = Ficha(caso),
            PermiteFracao = true,
        };
        var venda = VendaPreco();
        var item = venda.AdicionarItem(Lido(produto), Valor(caso.GetProperty("quantidade")), null, Agora);

        Assert.Equal(Esperado(caso), Baixas(venda.ComponentesEstoque(item)));
    }

    [Theory]
    [MemberData(nameof(CasosFichaComplemento))]
    public void ComponentesEstoque_do_complemento_igual_ao_componentesDaFichaComplemento_do_shared(string nome)
    {
        var caso = Caso(VetorFicha, "complementos", nome);
        // A quantidade do complemento é sempre 1 no caixa (uma escolha por unidade do item, F3-Q4).
        Assert.Equal(1m, Valor(caso.GetProperty("quantidade_complemento")));
        var opcaoId = Guid.Parse("01a19201-0000-7000-8000-000000000001");
        var produto = Produto("PORÇÃO COM ADICIONAL", 25.00m, tipo: TipoProduto.ComComplementos) with
        {
            GruposComplementos =
            [
                new GrupoComplementos(Guid.Parse("01a19202-0000-7000-8000-000000000001"), "Adicionais", 1, 1, true, 1,
                [
                    new OpcaoComplemento(opcaoId, "ADICIONAL DO VETOR", 4.50m, Guid.Parse("01a19203-0000-7000-8000-000000000001"),
                        BaixaEstoque: caso.GetProperty("baixa_estoque").GetBoolean(), QuantidadeBaixa: Valor(caso.GetProperty("quantidade_baixa")))
                    {
                        FichaVinculado = Ficha(caso),
                    },
                ]),
            ],
        };
        var venda = VendaPreco();
        var item = venda.AdicionarItem(Lido(produto), Valor(caso.GetProperty("quantidade_item")), null, Agora, complementos: [opcaoId]);

        Assert.Equal(Esperado(caso), Baixas(venda.ComponentesEstoque(item, Assert.Single(item.Complementos))));
    }

    // ------------------------------------------------------------ totais (12.2–12.4)

    public static TheoryData<string> CasosTotais() => Nomes(VetorTotais, "casos");

    [Theory]
    [MemberData(nameof(CasosTotais))]
    public void Totais_da_Venda_iguais_ao_calcularVenda_do_shared(string nome)
    {
        var caso = Caso(VetorTotais, "casos", nome);
        if (caso.TryGetProperty("so_erp", out var soErp) && soErp.GetBoolean())
        {
            ConferirPeloRateio(caso);
            return;
        }

        var venda = VendaPreco();
        // As inclusões (e o preço manual e os cancelamentos) passam sempre: num caso recusado, quem recusa é a operação de
        // desconto do vetor, com o trecho da mensagem que o shared também dá.
        IncluirItens(venda, caso, 100m);
        if (caso.TryGetProperty("erro", out _))
        {
            var recusa = Assert.IsType<RegraNegocioException>(Record.Exception(() => AplicarDescontos(venda, caso, 100m)));
            Assert.Contains(caso.GetProperty("mensagem").GetString()!, recusa.Message, StringComparison.Ordinal);
            return;
        }

        Assert.True(AplicarDescontos(venda, caso, 100m));
        var esperado = caso.GetProperty("esperado");
        Assert.Equal(
            esperado.GetProperty("itens").EnumerateArray().Select(i => (Valor(i.GetProperty("valor_bruto")), Valor(i.GetProperty("desconto_item")),
                Opcional(i, "desconto_item_pct"), Valor(i.GetProperty("desconto_rateado")), Valor(i.GetProperty("acrescimo_rateado")),
                Valor(i.GetProperty("frete_rateado")), Valor(i.GetProperty("valor_liquido")), Valor(i.GetProperty("reducao_preco_manual")))),
            venda.Itens.Select(i => (i.ValorBruto, i.DescontoItem, i.DescontoItemPct, i.DescontoRateado, i.AcrescimoRateado, i.FreteRateado,
                i.ValorLiquido, i.ReducaoPrecoManual)));
        Assert.Equal(
            (esperado.GetProperty("qtd_itens").GetInt32(), Valor(esperado.GetProperty("subtotal_bruto")), Valor(esperado.GetProperty("desconto_itens")),
                Valor(esperado.GetProperty("desconto_total")), Opcional(esperado, "desconto_total_pct"), esperado.GetProperty("desconto_total_origem").GetString(),
                Valor(esperado.GetProperty("acrescimo_total")), Valor(esperado.GetProperty("valor_frete")), Valor(esperado.GetProperty("total"))),
            (venda.QtdItens, venda.SubtotalBruto, venda.DescontoItens, venda.DescontoTotal, venda.DescontoTotalPctDocumento, venda.DescontoTotalOrigem,
                venda.AcrescimoTotal, venda.ValorFrete, venda.Total));
        // O limite_arredondamentos do shared é a folga ao conceder; o MedidaVenda do caixa é a da reconferência (conta todo
        // desconto de item > 0): a folga é conferida aqui pelo cabe_no_limite, que passa pelo AvaliarLimite de cada operação.
        var (desconto, baseLimite) = MedidaDaVenda(venda);
        Assert.Equal((Valor(esperado.GetProperty("limite_desconto")), Valor(esperado.GetProperty("limite_base"))), (desconto, baseLimite));
        if (caso.TryGetProperty("limite_operador_pct", out var limite))
        {
            var comLimite = VendaPreco();
            var cabe = IncluirItens(comLimite, caso, Valor(limite)) & AplicarDescontos(comLimite, caso, Valor(limite));
            Assert.Equal(esperado.GetProperty("cabe_no_limite").GetBoolean(), cabe);
        }
    }

    [Fact]
    public void Os_vetores_cobrem_o_frete_o_cliente_o_cancelado_e_a_balanca()
    {
        var casos = VetorTotais.GetProperty("casos").EnumerateArray().ToList();
        Assert.Contains(casos, c => c.TryGetProperty("valor_frete", out _));
        Assert.Contains(casos, c => c.TryGetProperty("desconto_cliente", out _));
        Assert.Contains(casos, c => c.TryGetProperty("desconto_orcamento", out _));
        Assert.Contains(casos, c => c.GetProperty("itens").EnumerateArray().Any(i => i.TryGetProperty("cancelado", out _)));
        Assert.Contains(casos, c => c.GetProperty("itens").EnumerateArray()
            .Any(i => i.TryGetProperty("origem", out var o) && o.GetString() == OrigemPreco.Balanca));
    }

    /// <summary>
    /// Na ordem do vetor: inclusões, preço manual e cancelamentos, com o limite do operador.
    /// </summary>
    /// <returns>Se o preço manual coube no limite (todas as alterações <c>Aplicado</c>, sem liberação).</returns>
    private static bool IncluirItens(Venda venda, JsonElement caso, decimal limiteOperadorPct)
    {
        var itens = caso.GetProperty("itens").EnumerateArray().ToList();
        var cabe = true;
        // F3-B63: o orçamento importado (o preço dele igual ao do cadastro, com tudo o que ele tinha: a proporção é 1, e o
        // desconto dele no item e no total entra inteiro, como o vetor dá).
        var doOrcamento = itens.Where(DoOrcamento).ToList();
        var orcamentoId = Guid.CreateVersion7();
        if (doOrcamento.Count > 0)
        {
            venda.VincularOrcamento(new VinculoOrcamento(
                orcamentoId, "ORC000001", Opcional(caso, "desconto_orcamento") ?? 0m, doOrcamento.Sum(ValorTotalOrcamento), false));
        }

        foreach (var i in itens)
        {
            var manual = i.TryGetProperty("origem", out var o) && o.GetString() == OrigemPreco.Manual;
            var tabela = manual ? Valor(i.GetProperty("preco_tabela")) : Valor(i.GetProperty("preco"));
            var quantidade = Valor(i.GetProperty("quantidade"));
            var orcamento = DoOrcamento(i)
                ? new DadosItemOrcamento(orcamentoId, Guid.CreateVersion7(), quantidade, tabela, Opcional(i, "desconto_item_orcamento") ?? 0m, ValorTotalOrcamento(i), true)
                : null;
            var item = venda.AdicionarItem(Lido(Produto("ITEM DO VETOR", tabela)), quantidade, null, Agora, orcamento: orcamento);
            if (manual)
            {
                cabe &= venda.AlterarPrecoItem(item.Sequencia, Valor(i.GetProperty("preco")), limiteOperadorPct).Aplicado;
            }
        }

        for (var s = 0; s < itens.Count; s++)
        {
            if (itens[s].TryGetProperty("cancelado", out var c) && c.GetBoolean())
            {
                venda.CancelarItem(s + 1, Operador, Agora, 100m);
            }
        }

        return cabe;
    }

    private static bool DoOrcamento(JsonElement item) => item.TryGetProperty("origem", out var o) && o.GetString() == OrigemPreco.Orcamento;

    private static decimal ValorTotalOrcamento(JsonElement item) =>
        Arredondamento.Arred2(Valor(item.GetProperty("quantidade")) * Valor(item.GetProperty("preco"))) - (Opcional(item, "desconto_item_orcamento") ?? 0m);

    /// <summary>Depois das inclusões: descontos dos itens, desconto no total e acréscimo, com o limite do operador.</summary>
    /// <returns>Se os descontos couberam no limite (todos <c>Aplicado</c>, sem liberação).</returns>
    private static bool AplicarDescontos(Venda venda, JsonElement caso, decimal limiteOperadorPct)
    {
        var itens = caso.GetProperty("itens").EnumerateArray().ToList();
        var cabe = true;
        for (var s = 0; s < itens.Count; s++)
        {
            if (Informado(itens[s], "desconto_item") is { } d)
            {
                cabe &= venda.AplicarDescontoItem(s + 1, d, limiteOperadorPct).Aplicado;
            }
        }

        if (Informado(caso, "desconto_total") is { } total)
        {
            cabe &= venda.AplicarDescontoTotal(total, limiteOperadorPct).Aplicado;
        }

        if (Informado(caso, "acrescimo_total") is { } acrescimo)
        {
            venda.AplicarAcrescimo(acrescimo);
        }

        return cabe;
    }

    /// <summary>
    /// O que o caixa não tem (o frete, o desconto do cliente pela pessoa, a etiqueta por valor montada à mão): as mesmas
    /// bases, o <see cref="Rateio"/> do desconto (o do cliente primeiro, o do operador por cima, até o máximo) e o frete
    /// rateado como acréscimo, e a fórmula do líquido e do total do <c>Recalcular</c>.
    /// </summary>
    private static void ConferirPeloRateio(JsonElement caso)
    {
        var itens = caso.GetProperty("itens").EnumerateArray().ToList();
        var brutos = itens.Select(i => i.TryGetProperty("valor_bruto", out var b)
            ? Valor(b)
            : Arredondamento.Arred2(Valor(i.GetProperty("quantidade")) * Valor(i.GetProperty("preco")))).ToList();
        var bases = brutos.Select((b, s) => new BaseRateio(s + 1, b)).ToList();
        var soma = bases.Sum(b => b.Base);
        var cliente = Informado(caso, "desconto_cliente")?.ValorSobre(soma) ?? 0m;
        var operador = Informado(caso, "desconto_total")?.ValorSobre(soma) ?? 0m;
        var maximo = Rateio.DescontoMaximo(bases);
        if (caso.TryGetProperty("erro", out _))
        {
            Assert.True(cliente > maximo || operador > maximo - cliente);
            // O do cliente acima do máximo: o rateio do caixa recusa com o mesmo "deixaria item com valor zero" do shared.
            var recusa = Assert.Throws<RegraNegocioException>(() => Rateio.Distribuir(bases, cliente + operador, TipoRateio.Desconto));
            Assert.Contains(caso.GetProperty("mensagem").GetString()!, recusa.Message, StringComparison.Ordinal);
            return;
        }

        var descontos = Rateio.Distribuir(bases, cliente + operador, TipoRateio.Desconto);
        var fretes = Rateio.Distribuir(bases, Opcional(caso, "valor_frete") ?? 0m, TipoRateio.Acrescimo);
        var esperado = caso.GetProperty("esperado");
        Assert.Equal(
            esperado.GetProperty("itens").EnumerateArray().Select(i => (Valor(i.GetProperty("desconto_rateado")), Valor(i.GetProperty("frete_rateado")),
                Valor(i.GetProperty("valor_liquido")))),
            bases.Select(b => (descontos[b.Sequencia], fretes[b.Sequencia], b.Base - descontos[b.Sequencia] + fretes[b.Sequencia])));
        Assert.Equal(Valor(esperado.GetProperty("total")), soma - cliente - operador + (Opcional(caso, "valor_frete") ?? 0m));
        Assert.Equal(operador > 0m ? Venda.OrigemDescontoOperador : cliente > 0m ? Venda.OrigemDescontoCliente : null,
            esperado.GetProperty("desconto_total_origem").GetString());
    }

    /// <summary>
    /// A medida do limite da venda (12.3: Σ desconto do item, a redução do manual e o desconto do operador no total, sobre
    /// Σ valor de tabela). É privada na <see cref="Venda"/>: o teste a lê por reflexão para não abrir a regra.
    /// </summary>
    private static (decimal Desconto, decimal Base) MedidaDaVenda(Venda venda)
    {
        var medida = typeof(Venda).GetMethod("MedidaVenda", BindingFlags.Instance | BindingFlags.NonPublic)!.Invoke(venda, null)!;
        var tipo = medida.GetType();
        return ((decimal)tipo.GetProperty("Desconto")!.GetValue(medida)!, (decimal)tipo.GetProperty("Base")!.GetValue(medida)!);
    }

    private static Desconto? Informado(JsonElement objeto, string nome) =>
        !objeto.TryGetProperty(nome, out var d) ? null
        : d.TryGetProperty("percentual", out var p) ? Desconto.EmPercentual(Valor(p))
        : Desconto.EmReais(Valor(d.GetProperty("valor")));

    private static decimal Valor(JsonElement e) => decimal.Parse(e.GetString()!, CultureInfo.InvariantCulture);

    private static decimal? Opcional(JsonElement objeto, string nome) =>
        objeto.TryGetProperty(nome, out var e) && e.ValueKind == JsonValueKind.String ? Valor(e) : null;
}
