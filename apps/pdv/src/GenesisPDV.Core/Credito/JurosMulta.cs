using GenesisPDV.Core.Numeros;

namespace GenesisPDV.Core.Credito;

/// <summary>O que a baixa da parcela guarda e o resumo lê (MD 3.9.6; <c>BaixaResumo</c> do shared).</summary>
/// <param name="Estornada">A original já estornada.</param>
/// <param name="EstornoDeId">A baixa de estorno aponta a original: não é válida, e a original já está estornada.</param>
public sealed record BaixaResumo(
    DateOnly DataPagamento,
    decimal ValorPago,
    decimal Juros,
    decimal Multa,
    decimal Desconto,
    bool Estornada = false,
    Guid? EstornoDeId = null)
{
    /// <summary>A baixa válida: não estornada e que não é o próprio estorno.</summary>
    public bool Valida => !Estornada && EstornoDeId is null;

    /// <summary><c>valor_abatido = valor_pago − juros − multa + desconto</c> (a coluna gerada, MD 3.9.6).</summary>
    public decimal ValorAbatido => RegrasJurosMulta.ValorAbatido(ValorPago, Juros, Multa, Desconto);
}

/// <summary>O que os juros e a multa da próxima baixa precisam saber das baixas da parcela (<c>ResumoBaixas</c> do shared).</summary>
/// <param name="Saldo"><c>valor_liquido − Σ valor_abatido</c> das baixas válidas.</param>
/// <param name="ValorPago">Σ <c>valor_abatido</c> das válidas.</param>
/// <param name="BaixasValidas">Quantas baixas válidas a parcela tem (a que só pagou juros e multa também conta).</param>
/// <param name="InicioJuros">
/// A maior <c>data_pagamento</c> das válidas que abateram principal, ou nulo sem nenhuma (os juros contam do vencimento).
/// </param>
/// <param name="JurosPagosPeriodo">Σ <c>juros</c> das válidas sem principal datadas depois do <paramref name="InicioJuros"/>.</param>
/// <param name="MultaPaga">Σ <c>multa</c> das válidas.</param>
public sealed record ResumoBaixas(decimal Saldo, decimal ValorPago, int BaixasValidas, DateOnly? InicioJuros, decimal JurosPagosPeriodo, decimal MultaPaga);

/// <summary>
/// O que a sugestão dos juros e da multa lê (<c>EntradaJurosMulta</c> do shared). No caixa, o <paramref name="InicioJuros"/>,
/// os <paramref name="JurosPagosPeriodo"/> e a <paramref name="MultaJaPaga"/> vêm do espelho <c>parcelas_credito_pessoas</c>
/// (as colunas da migração <c>CreditoParcelas</c>, F4-B21, calculadas pela nuvem no F4-B22): nunca nulo e zero no lugar.
/// </summary>
/// <param name="JurosMesPct">A chave <c>financeiro.juros_mes_pct</c> (em %).</param>
/// <param name="MultaPct">A chave <c>financeiro.multa_pct</c> (em %; até 2 %, CDC).</param>
public sealed record EntradaJurosMulta(
    decimal SaldoPrincipal,
    DateOnly Vencimento,
    DateOnly? InicioJuros,
    decimal JurosPagosPeriodo,
    decimal MultaJaPaga,
    DateOnly DataPagamento,
    decimal JurosMesPct,
    decimal MultaPct);

/// <summary>Juros e multa sugeridos para pagar a parcela num dia, e os dias do período dos juros.</summary>
public sealed record ResultadoJurosMulta(decimal Juros, decimal Multa, int DiasJuros);

/// <summary>Juros e multa que a baixa grava e o quanto ela abate do saldo.</summary>
public sealed record JurosMultaLimitados(decimal Juros, decimal Multa, decimal ValorAbatido);

/// <summary>
/// Juros e multa do atraso no caixa (ERP 14.4; PDV 16.13 item 2; Fase 4, F4-B26): a mesma regra do <c>juros.ts</c> do
/// shared (README da API › decisão 308; F4-Q16 = D309, (A) decidida pelo dono), conferida pelos vetores
/// <c>packages/shared/testes/financeiro/juros-multa.vetores.json</c>:
/// <list type="bullet">
/// <item><b>juros</b> simples pró-rata dia sobre o saldo do principal, <c>saldo × juros_mes_pct × dias / 3000</c> (uma divisão
/// só, depois das multiplicações, para o <see cref="decimal"/> dar o mesmo centavo do <c>decimal.js</c>), com os dias desde a
/// maior data entre o vencimento e a última baixa válida que abateu principal, menos os juros já pagos no período;</item>
/// <item><b>multa</b> uma vez por parcela, <c>saldo × multa_pct / 100</c> quando há atraso, menos a multa já paga;</item>
/// <item>arredondamento a centavo, meio para longe do zero (<see cref="Arredondamento.Arred2"/>).</item>
/// </list>
/// </summary>
public static class RegrasJurosMulta
{
    /// <summary><c>valor_abatido = valor_pago − juros − multa + desconto</c>.</summary>
    public static decimal ValorAbatido(decimal valorPago, decimal juros, decimal multa, decimal desconto) =>
        Arredondamento.Arred2(valorPago - juros - multa + desconto);

    /// <summary>
    /// O resumo das baixas da parcela: só as válidas contam (a estornada e o estorno saem juntos, então o pagamento depois
    /// de um estorno volta a cobrar os juros do período dela e a multa inteira).
    /// </summary>
    public static ResumoBaixas Resumo(decimal valorLiquido, IEnumerable<BaixaResumo> baixas)
    {
        ArgumentNullException.ThrowIfNull(baixas);
        var validas = baixas.Where(b => b.Valida).ToList();
        var pago = 0m;
        var multa = 0m;
        DateOnly? inicio = null;
        foreach (var b in validas)
        {
            var abatido = b.ValorAbatido;
            pago += abatido;
            multa += b.Multa;
            if (abatido > 0m)
            {
                inicio = inicio is { } atual ? DatasCredito.Maior(atual, b.DataPagamento) : b.DataPagamento;
            }
        }

        var jurosPeriodo = 0m;
        foreach (var b in validas.Where(b => b.ValorAbatido <= 0m))
        {
            if (inicio is null || b.DataPagamento > inicio.Value)
            {
                jurosPeriodo += b.Juros;
            }
        }

        return new ResumoBaixas(
            Arredondamento.Arred2(valorLiquido - pago), Arredondamento.Arred2(pago), validas.Count, inicio,
            Arredondamento.Arred2(jurosPeriodo), Arredondamento.Arred2(multa));
    }

    /// <summary>
    /// Os juros e a multa sugeridos para pagar a parcela em <see cref="EntradaJurosMulta.DataPagamento"/>: os juros do
    /// período menos o já pago nele, nunca negativos; a multa uma vez por parcela, menos a já paga. Há atraso quando o
    /// pagamento é depois do vencimento; o saldo zero ou negativo não tem juros nem multa.
    /// </summary>
    public static ResultadoJurosMulta Calcular(EntradaJurosMulta e)
    {
        ArgumentNullException.ThrowIfNull(e);
        var atrasoDias = DatasCredito.DiasEntre(e.Vencimento, e.DataPagamento);
        if (e.SaldoPrincipal <= 0m || atrasoDias <= 0)
        {
            return new ResultadoJurosMulta(0m, 0m, 0);
        }

        var desde = e.InicioJuros is { } inicio ? DatasCredito.Maior(e.Vencimento, inicio) : e.Vencimento;
        var diasJuros = Math.Max(0, DatasCredito.DiasEntre(desde, e.DataPagamento));
        var jurosPeriodo = Arredondamento.Arred2(e.SaldoPrincipal * e.JurosMesPct * diasJuros / 3000m);
        var juros = jurosPeriodo - e.JurosPagosPeriodo;
        var multa = Arredondamento.Arred2(e.SaldoPrincipal * e.MultaPct / 100m) - e.MultaJaPaga;
        return new ResultadoJurosMulta(Math.Max(0m, juros), Math.Max(0m, multa), diasJuros);
    }

    /// <summary>
    /// Os juros e a multa que a baixa <b>grava</b> (PDV 16.13 item 3): na baixa parcial, os juros e a multa são pagos antes
    /// do principal, cada um <c>min(sugerido, o que sobra de valor_pago + desconto)</c>, os juros primeiro. O que não foi
    /// pago fica devendo (a baixa sem principal não encerra o período dos juros).
    /// </summary>
    public static JurosMultaLimitados Limitar(decimal jurosSugerido, decimal multaSugerida, decimal valorPago, decimal desconto)
    {
        var disponivel = Math.Max(0m, valorPago + desconto);
        var juros = Math.Min(jurosSugerido, disponivel);
        disponivel -= juros;
        var multa = Math.Min(multaSugerida, disponivel);
        return new JurosMultaLimitados(juros, multa, ValorAbatido(valorPago, juros, multa, desconto));
    }

    /// <summary>O maior valor pago aceito numa baixa (ERP 14.4): <c>saldo + juros + multa − desconto</c>, nunca negativo.</summary>
    public static decimal MaximoValorPago(decimal saldo, decimal juros, decimal multa, decimal desconto) =>
        Math.Max(0m, Arredondamento.Arred2(saldo + juros + multa - desconto));
}
