using System.Globalization;
using System.Text.Json;
using GenesisPDV.Core.Credito;

namespace GenesisPDV.Core.Tests.Credito;

/// <summary>
/// Paridade do financeiro do caixa com o shared (Fase 4, F4-B26): os vetores de <c>packages/shared/testes/financeiro/</c>
/// (juros e multa, parcelas, recebimento e atraso), os mesmos que o Vitest do shared confere no <c>juros.spec.ts</c>,
/// <c>parcelas.spec.ts</c>, <c>recebimento.spec.ts</c> e <c>credito.spec.ts</c> e que a API usa nas baixas e no
/// recebimento (F4-B8, F4-B25). Um centavo diferente aqui faria o caixa sugerir juros que a nuvem não aceita, ou alocar o
/// recebimento numa parcela diferente.
/// </summary>
public class VetoresFinanceiroTests
{
    private static JsonElement Ler(string arquivo) => JsonDocument.Parse(
        File.ReadAllText(Path.Combine(AppContext.BaseDirectory, "fixtures", "financeiro", arquivo))).RootElement;

    private static readonly JsonElement JurosMulta = Ler("juros-multa.vetores.json");
    private static readonly JsonElement Parcelas = Ler("parcelas.vetores.json");
    private static readonly JsonElement Recebimento = Ler("recebimento.vetores.json");
    private static readonly JsonElement Credito = Ler("credito.vetores.json");

    private static TheoryData<string> Nomes(JsonElement vetor, string lista)
    {
        var d = new TheoryData<string>();
        foreach (var c in vetor.GetProperty(lista).EnumerateArray())
        {
            d.Add(c.GetProperty("nome").GetString()!);
        }

        return d;
    }

    private static JsonElement Caso(JsonElement vetor, string lista, string nome) =>
        vetor.GetProperty(lista).EnumerateArray().Single(c => c.GetProperty("nome").GetString() == nome);

    private static decimal D(JsonElement e) => decimal.Parse(e.GetString()!, CultureInfo.InvariantCulture);

    private static decimal D(JsonElement c, string campo) => D(c.GetProperty(campo));

    private static DateOnly Dia(JsonElement e) => DateOnly.ParseExact(e.GetString()!, "yyyy-MM-dd", CultureInfo.InvariantCulture);

    private static DateOnly? DiaOuNulo(JsonElement e) => e.ValueKind == JsonValueKind.Null ? null : Dia(e);

    // Juros e multa (juros.spec.ts).

    public static TheoryData<string> CasosJuros() => Nomes(JurosMulta, "jurosMulta");

    public static TheoryData<string> CasosLimitar() => Nomes(JurosMulta, "limitar");

    public static TheoryData<string> Sequencias() => Nomes(JurosMulta, "sequencias");

    [Theory]
    [MemberData(nameof(CasosJuros))]
    public void Juros_e_multa_do_dia(string nome)
    {
        var c = Caso(JurosMulta, "jurosMulta", nome);
        var r = RegrasJurosMulta.Calcular(new EntradaJurosMulta(
            D(c, "saldoPrincipal"), Dia(c.GetProperty("vencimento")), DiaOuNulo(c.GetProperty("inicioJuros")), D(c, "jurosPagosPeriodo"),
            D(c, "multaJaPaga"), Dia(c.GetProperty("dataPagamento")), D(c, "jurosMesPct"), D(c, "multaPct")));
        var e = c.GetProperty("esperado");
        Assert.Equal((D(e, "juros"), D(e, "multa"), e.GetProperty("diasJuros").GetInt32()), (r.Juros, r.Multa, r.DiasJuros));
    }

    [Theory]
    [MemberData(nameof(CasosLimitar))]
    public void Juros_e_multa_gravados_na_baixa_parcial(string nome)
    {
        var c = Caso(JurosMulta, "limitar", nome);
        var s = c.GetProperty("sugerido");
        var r = RegrasJurosMulta.Limitar(D(s, "juros"), D(s, "multa"), D(c, "valorPago"), D(c, "desconto"));
        var e = c.GetProperty("esperado");
        Assert.Equal(new JurosMultaLimitados(D(e, "juros"), D(e, "multa"), D(e, "valorAbatido")), r);
    }

    /// <summary>As baixas seguidas e os estornos sobre a mesma parcela, como o <c>juros.spec.ts</c> corre a sequência.</summary>
    [Theory]
    [MemberData(nameof(Sequencias))]
    public void Sequencia_de_baixas_e_estornos(string nome)
    {
        var s = Caso(JurosMulta, "sequencias", nome);
        var liquido = D(s, "valorLiquido");
        var vencimento = Dia(s.GetProperty("vencimento"));
        var baixas = new List<BaixaResumo>();
        foreach (var passo in s.GetProperty("passos").EnumerateArray())
        {
            var e = passo.GetProperty("esperado");
            if (passo.GetProperty("tipo").GetString() == "estorno")
            {
                var i = passo.GetProperty("baixa").GetInt32();
                baixas[i] = baixas[i] with { Estornada = true };
                Assert.Equal(D(e, "saldoDepois"), RegrasJurosMulta.Resumo(liquido, baixas).Saldo);
                continue;
            }

            var resumo = RegrasJurosMulta.Resumo(liquido, baixas);
            var data = Dia(passo.GetProperty("dataPagamento"));
            var sugerido = RegrasJurosMulta.Calcular(new EntradaJurosMulta(
                resumo.Saldo, vencimento, resumo.InicioJuros, resumo.JurosPagosPeriodo, resumo.MultaPaga, data, D(s, "jurosMesPct"), D(s, "multaPct")));
            Assert.Equal((D(e, "jurosSugerido"), D(e, "multaSugerida")), (sugerido.Juros, sugerido.Multa));
            var gravado = RegrasJurosMulta.Limitar(sugerido.Juros, sugerido.Multa, D(passo, "valorPago"), D(passo, "desconto"));
            Assert.Equal(new JurosMultaLimitados(D(e, "juros"), D(e, "multa"), D(e, "valorAbatido")), gravado);
            baixas.Add(new BaixaResumo(data, D(passo, "valorPago"), gravado.Juros, gravado.Multa, D(passo, "desconto")));
            Assert.Equal(D(e, "saldoDepois"), RegrasJurosMulta.Resumo(liquido, baixas).Saldo);
        }
    }

    [Fact]
    public void Maximo_valor_pago_nunca_negativo()
    {
        Assert.Equal(103.33m, RegrasJurosMulta.MaximoValorPago(100m, 1.33m, 2m, 0m));
        Assert.Equal(0m, RegrasJurosMulta.MaximoValorPago(10m, 0m, 0m, 20m));
    }

    // Parcelas (parcelas.spec.ts).

    public static TheoryData<string> Divisoes() => Nomes(Parcelas, "divisao");

    public static TheoryData<string> Taxas() => Nomes(Parcelas, "taxa");

    public static TheoryData<string> CasosParcelas() => Nomes(Parcelas, "parcelas");

    public static TheoryData<string> ErrosParcelas() => Nomes(Parcelas, "erros");

    public static TheoryData<string> Cadernetas() => Nomes(Parcelas, "caderneta");

    public static TheoryData<string> ErrosCaderneta() => Nomes(Parcelas, "errosCaderneta");

    private static IntervaloParcelas Intervalo(JsonElement i) => i.GetProperty("tipo").GetString() switch
    {
        "mensal" => IntervaloParcelas.Mensal,
        "quinzenal" => IntervaloParcelas.Quinzenal,
        _ => IntervaloParcelas.ACada(i.GetProperty("dias").GetInt32()),
    };

    private static List<ParcelaGerada> Esperadas(JsonElement lista) =>
        [.. lista.EnumerateArray().Select(p => new ParcelaGerada(p.GetProperty("numero").GetInt32(), Dia(p.GetProperty("vencimento")), D(p, "valor")))];

    [Theory]
    [MemberData(nameof(Divisoes))]
    public void Divide_com_a_sobra_na_primeira(string nome)
    {
        var c = Caso(Parcelas, "divisao", nome);
        Assert.Equal(
            c.GetProperty("esperado").EnumerateArray().Select(D).ToList(),
            ParcelasCredito.DividirEmParcelas(D(c, "total"), c.GetProperty("n").GetInt32()));
    }

    [Theory]
    [MemberData(nameof(Taxas))]
    public void Taxa_da_adquirente_dividida(string nome)
    {
        var c = Caso(Parcelas, "taxa", nome);
        var taxa = ParcelasCredito.TaxaAdquirente(D(c, "valor"), D(c, "taxaPct"));
        var e = c.GetProperty("esperado");
        Assert.Equal(D(e, "taxa"), taxa);
        Assert.Equal(e.GetProperty("partes").EnumerateArray().Select(D).ToList(), ParcelasCredito.DividirEmParcelas(taxa, c.GetProperty("n").GetInt32()));
    }

    [Theory]
    [MemberData(nameof(CasosParcelas))]
    public void Parcelas_com_os_vencimentos(string nome)
    {
        var c = Caso(Parcelas, "parcelas", nome);
        Assert.Equal(
            Esperadas(c.GetProperty("esperado")),
            ParcelasCredito.DividirParcelas(D(c, "total"), c.GetProperty("n").GetInt32(), c.GetProperty("primeiroVencimento").GetString()!,
                Intervalo(c.GetProperty("intervalo"))));
    }

    [Theory]
    [MemberData(nameof(ErrosParcelas))]
    public void Parcelas_recusadas_com_o_codigo_do_shared(string nome)
    {
        var c = Caso(Parcelas, "erros", nome);
        var erro = Assert.Throws<ErroRegraFinanceira>(() => ParcelasCredito.DividirParcelas(
            D(c, "total"), c.GetProperty("n").GetInt32(), c.GetProperty("primeiroVencimento").GetString()!, Intervalo(c.GetProperty("intervalo"))));
        Assert.Equal(c.GetProperty("codigo").GetString(), erro.Codigo);
    }

    [Theory]
    [MemberData(nameof(Cadernetas))]
    public void Parcelas_da_caderneta_no_caixa(string nome)
    {
        var c = Caso(Parcelas, "caderneta", nome);
        Assert.Equal(
            Esperadas(c.GetProperty("esperado")),
            ParcelasCredito.ParcelasCrediarioCaixa(c.GetProperty("diaVenda").GetString()!, D(c, "valor"), c.GetProperty("n").GetInt32(),
                c.GetProperty("primeiroVencimentoDias").GetInt32()));
    }

    [Theory]
    [MemberData(nameof(ErrosCaderneta))]
    public void Caderneta_recusada_com_o_codigo_do_shared(string nome)
    {
        var c = Caso(Parcelas, "errosCaderneta", nome);
        var erro = Assert.Throws<ErroRegraFinanceira>(() => ParcelasCredito.ParcelasCrediarioCaixa(
            c.GetProperty("diaVenda").GetString()!, D(c, "valor"), c.GetProperty("n").GetInt32(), c.GetProperty("primeiroVencimentoDias").GetInt32()));
        Assert.Equal(c.GetProperty("codigo").GetString(), erro.Codigo);
    }

    // Recebimento (recebimento.spec.ts).

    public static TheoryData<string> CasosRecebimento() => Nomes(Recebimento, "casos");

    [Theory]
    [MemberData(nameof(CasosRecebimento))]
    public void Aloca_o_recebimento_como_a_nuvem(string nome)
    {
        var c = Caso(Recebimento, "casos", nome);
        // O número ausente ou nulo (a parcela sem número) conta como zero no FIFO, como o `numero ?? 0` do shared.
        var parcelas = c.GetProperty("parcelas").EnumerateArray().Select(p => new ParcelaRecebivel(
            Guid.Parse(p.GetProperty("parcelaFinanceiraId").GetString()!), Dia(p.GetProperty("vencimento")), D(p, "saldo"),
            p.TryGetProperty("numero", out var n) && n.ValueKind == JsonValueKind.Number ? n.GetInt32() : 0, DiaOuNulo(p.GetProperty("inicioJuros")), D(p, "jurosPagosPeriodo"), D(p, "multaPaga"))).ToList();
        var pedido = c.GetProperty("pedido");
        decimal? valor = pedido.TryGetProperty("valor", out var v) ? D(v) : null;
        var selecionadas = pedido.TryGetProperty("selecionadas", out var sel)
            ? sel.EnumerateArray().Select(s => Guid.Parse(s.GetString()!)).ToList()
            : null;
        var r = RecebimentoCrediario.Alocar(parcelas, new PedidoRecebimento(valor, selecionadas), Dia(c.GetProperty("hoje")),
            D(c, "jurosMesPct"), D(c, "multaPct"));

        var e = c.GetProperty("esperado");
        Assert.Equal(e.GetProperty("ok").GetBoolean(), r.Ok);
        Assert.Equal(e.GetProperty("devido").ValueKind == JsonValueKind.Null ? null : D(e, "devido"), r.Devido);
        if (!r.Ok)
        {
            Assert.Equal(e.GetProperty("codigo").GetString(), r.Codigo);
            if (e.TryGetProperty("mensagem", out var mensagem))
            {
                Assert.Equal(mensagem.GetString(), r.Mensagem);
            }

            return;
        }

        Assert.Equal(
            e.GetProperty("parcelas").EnumerateArray().Select(l => new ParcelaAlocada(
                Guid.Parse(l.GetProperty("parcela_financeira_id").GetString()!), D(l, "valor_principal"), D(l, "juros"), D(l, "multa"))).ToList(),
            r.Parcelas);
        Assert.Equal(
            (D(e, "valorTotal"), D(e, "valorPrincipal"), D(e, "valorJuros"), D(e, "valorMulta")),
            (r.ValorTotal, r.ValorPrincipal, r.ValorJuros, r.ValorMulta));
    }

    // Atraso e bloqueio (credito.spec.ts).

    public static TheoryData<string> CasosAtraso() => Nomes(Credito, "atraso");

    public static TheoryData<string> CasosAtrasoParcela() => Nomes(Credito, "parcela");

    [Theory]
    [MemberData(nameof(CasosAtraso))]
    public void Atraso_estimado_e_o_bloqueio(string nome)
    {
        var c = Caso(Credito, "atraso", nome);
        var maior = c.GetProperty("maiorAtrasoDias");
        var atraso = AtrasoCredito.Estimado(
            maior.ValueKind == JsonValueKind.Null ? null : maior.GetInt32(), D(c, "saldoVencido"), Dia(c.GetProperty("calculadoEm")), Dia(c.GetProperty("hoje")));
        var e = c.GetProperty("esperado");
        Assert.Equal(e.GetProperty("atraso").GetInt32(), atraso);
        Assert.Equal(e.GetProperty("bloqueado").GetBoolean(), AtrasoCredito.Bloqueado(atraso, c.GetProperty("diasBloqueio").GetInt32()));
    }

    [Theory]
    [MemberData(nameof(CasosAtrasoParcela))]
    public void Atraso_da_parcela(string nome)
    {
        var c = Caso(Credito, "parcela", nome);
        Assert.Equal(c.GetProperty("esperado").GetInt32(), AtrasoCredito.DaParcela(Dia(c.GetProperty("vencimento")), Dia(c.GetProperty("hoje"))));
    }
}
