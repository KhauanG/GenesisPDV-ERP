using GenesisPDV.Core.Comum;
using GenesisPDV.Core.Numeros;

namespace GenesisPDV.Core.Credito;

/// <summary>
/// Recusa de uma regra do financeiro com o código estável do shared (<c>ErroRegraFinanceira</c>): os vetores e as telas
/// comparam o <see cref="Codigo"/>; a mensagem é a do balcão.
/// </summary>
public sealed class ErroRegraFinanceira(string codigo, string mensagem) : RegraNegocioException(mensagem)
{
    public string Codigo { get; } = codigo;
}

/// <summary>Intervalo entre os vencimentos (ERP 14.2; <c>IntervaloParcelas</c> do shared).</summary>
public enum TipoIntervaloParcelas
{
    /// <summary>Mensal no mesmo dia do primeiro (o mês que não tem o dia cai no último dele).</summary>
    Mensal,

    /// <summary>De 15 em 15 dias corridos.</summary>
    Quinzenal,

    /// <summary>A cada N dias (1 a 365).</summary>
    Dias,
}

/// <param name="Dias">Só no <see cref="TipoIntervaloParcelas.Dias"/>.</param>
public sealed record IntervaloParcelas(TipoIntervaloParcelas Tipo, int Dias = 0)
{
    public static IntervaloParcelas Mensal { get; } = new(TipoIntervaloParcelas.Mensal);

    public static IntervaloParcelas Quinzenal { get; } = new(TipoIntervaloParcelas.Quinzenal);

    public static IntervaloParcelas ACada(int dias) => new(TipoIntervaloParcelas.Dias, dias);
}

/// <summary>Uma parcela gerada: número (1..n), vencimento e valor.</summary>
public sealed record ParcelaGerada(int Numero, DateOnly Vencimento, decimal Valor);

/// <summary>
/// Parcelas do financeiro no caixa (ERP 14.2; PDV 16.8 item 6; Fase 4, F4-B26): a mesma regra do <c>parcelas.ts</c> do
/// shared (README da API › decisão 308), conferida pelos vetores <c>parcelas.vetores.json</c>. Centavos iguais com a sobra
/// na <b>primeira</b>; a soma das partes é sempre o total. A caderneta do caixa vence em <c>pdv.primeiro_vencimento_dias</c>
/// e depois a cada 30 dias.
/// </summary>
public static class ParcelasCredito
{
    /// <summary>Máximo de parcelas de uma conta (<c>PARCELAS_MAXIMO_CONTA</c> do shared).</summary>
    public const int MaximoParcelasConta = 120;

    /// <summary>A quinzena é de 15 dias corridos (não o dia 1 e o 16).</summary>
    public const int DiasQuinzena = 15;

    /// <summary>A caderneta do caixa vence de 30 em 30 dias depois da primeira (PDV 16.8 item 6).</summary>
    public const int IntervaloCrediarioCaixaDias = 30;

    private static void ConferirQuantidade(int n, int maximo)
    {
        if (n < 1 || n > maximo)
        {
            throw new ErroRegraFinanceira("quantidade_invalida", $"Quantidade de parcelas inválida: de 1 a {maximo}");
        }
    }

    /// <summary>
    /// Divide <paramref name="total"/> em <paramref name="n"/> partes de centavos iguais, com a sobra na <b>primeira</b>:
    /// R$ 100,00 em 3 → 33,34 + 33,33 + 33,33. O total com mais de 2 casas é arredondado antes (meio para longe do zero); o
    /// negativo divide o valor absoluto e devolve as partes negativas (o estorno).
    /// </summary>
    public static IReadOnlyList<decimal> DividirEmParcelas(decimal total, int n)
    {
        ConferirQuantidade(n, int.MaxValue);
        var centavos = Arredondamento.Arred(total * 100m, 0);
        var sinal = centavos < 0m ? -1m : 1m;
        var absoluto = Math.Abs(centavos);
        var parte = Math.Floor(absoluto / n);
        var sobra = absoluto - (parte * n);
        var partes = new decimal[n];
        for (var i = 0; i < n; i++)
        {
            partes[i] = (i == 0 ? parte + sobra : parte) * sinal / 100m;
        }

        return partes;
    }

    /// <summary>A taxa da adquirente de um pagamento com cartão (SYNC 10.2): <c>round(valor × taxa_pct / 100, 2)</c>.</summary>
    public static decimal TaxaAdquirente(decimal valor, decimal taxaPct) => Arredondamento.Arred2(valor * taxaPct / 100m);

    /// <summary>
    /// As parcelas de uma conta (ERP 14.2): <paramref name="total"/> dividido em <paramref name="n"/> (1 a 120) e os
    /// vencimentos a partir do <paramref name="primeiroVencimento"/>. Recusa o total que não dá um centavo por parcela e o
    /// intervalo fora da faixa (<see cref="ErroRegraFinanceira"/>).
    /// </summary>
    public static IReadOnlyList<ParcelaGerada> DividirParcelas(decimal total, int n, DateOnly primeiroVencimento, IntervaloParcelas intervalo)
    {
        ArgumentNullException.ThrowIfNull(intervalo);
        ConferirQuantidade(n, MaximoParcelasConta);
        if (intervalo.Tipo == TipoIntervaloParcelas.Dias && intervalo.Dias is < 1 or > 365)
        {
            throw new ErroRegraFinanceira("intervalo_invalido", "O intervalo entre as parcelas vai de 1 a 365 dias");
        }

        if (Arredondamento.Arred(total * 100m, 0) < n)
        {
            throw new ErroRegraFinanceira("valor_insuficiente", $"O valor não dá R$ 0,01 para cada uma das {n} parcelas");
        }

        return DividirEmParcelas(total, n)
            .Select((valor, i) => new ParcelaGerada(i + 1, Vencimento(primeiroVencimento, i, intervalo), valor))
            .ToList();
    }

    /// <summary>
    /// O mesmo, com o primeiro vencimento em texto <c>aaaa-mm-dd</c> (os vetores): o dia que não existe é
    /// <c>data_invalida</c>, depois da quantidade, como no shared.
    /// </summary>
    public static IReadOnlyList<ParcelaGerada> DividirParcelas(decimal total, int n, string primeiroVencimento, IntervaloParcelas intervalo)
    {
        ConferirQuantidade(n, MaximoParcelasConta);
        if (!DatasCredito.TentarLer(primeiroVencimento, out var dia))
        {
            throw new ErroRegraFinanceira("data_invalida", "Primeiro vencimento inválido");
        }

        return DividirParcelas(total, n, dia, intervalo);
    }

    /// <summary>
    /// As parcelas da caderneta no caixa (PDV 16.8 item 6, com "Gera datas de parcelamento" ligado): a primeira
    /// <paramref name="primeiroVencimentoDias"/> depois do dia da venda (<c>pdv.primeiro_vencimento_dias</c>, padrão 30) e as
    /// seguintes a cada 30 dias; os valores pelo <see cref="DividirEmParcelas"/>.
    /// </summary>
    public static IReadOnlyList<ParcelaGerada> ParcelasCrediarioCaixa(DateOnly diaVenda, decimal valor, int n, int primeiroVencimentoDias)
    {
        if (primeiroVencimentoDias is < 1 or > 365)
        {
            throw new ErroRegraFinanceira("intervalo_invalido", "O primeiro vencimento vai de 1 a 365 dias");
        }

        return DividirParcelas(valor, n, diaVenda.AddDays(primeiroVencimentoDias), IntervaloParcelas.ACada(IntervaloCrediarioCaixaDias));
    }

    /// <summary>O mesmo, com o dia da venda em texto (os vetores): o dia que não existe é <c>data_invalida</c>.</summary>
    public static IReadOnlyList<ParcelaGerada> ParcelasCrediarioCaixa(string diaVenda, decimal valor, int n, int primeiroVencimentoDias)
    {
        if (!DatasCredito.TentarLer(diaVenda, out var dia))
        {
            throw new ErroRegraFinanceira("data_invalida", "Dia da venda inválido");
        }

        return ParcelasCrediarioCaixa(dia, valor, n, primeiroVencimentoDias);
    }

    /// <summary>O vencimento da parcela <paramref name="i"/> (0 é a primeira), contado sempre a partir do primeiro.</summary>
    private static DateOnly Vencimento(DateOnly primeiro, int i, IntervaloParcelas intervalo) => intervalo.Tipo switch
    {
        TipoIntervaloParcelas.Mensal => primeiro.AddMonths(i),
        TipoIntervaloParcelas.Quinzenal => primeiro.AddDays(i * DiasQuinzena),
        _ => primeiro.AddDays(i * intervalo.Dias),
    };
}
