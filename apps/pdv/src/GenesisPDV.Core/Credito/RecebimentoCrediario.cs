using GenesisPDV.Core.Numeros;

namespace GenesisPDV.Core.Credito;

/// <summary>
/// Uma parcela em aberto que o recebimento pode pagar (o espelho <c>parcelas_credito_pessoas</c>; <c>ParcelaRecebivel</c> do
/// shared). O <paramref name="InicioJuros"/>, os <paramref name="JurosPagosPeriodo"/> e a <paramref name="MultaPaga"/> são
/// obrigatórios: sem eles a parcela que já teve baixa parcial cobraria de novo os juros desde o vencimento e a multa.
/// </summary>
/// <param name="Saldo">O saldo do principal da parcela.</param>
public sealed record ParcelaRecebivel(
    Guid ParcelaFinanceiraId,
    DateOnly Vencimento,
    decimal Saldo,
    int Numero,
    DateOnly? InicioJuros,
    decimal JurosPagosPeriodo,
    decimal MultaPaga);

/// <summary>
/// O que pagar (<c>PedidoRecebimento</c> do shared): um valor (FIFO), a seleção inteira (<paramref name="Valor"/> nulo), ou
/// um valor corrido pela seleção, na ordem em que o operador marcou.
/// </summary>
public sealed record PedidoRecebimento(decimal? Valor, IReadOnlyList<Guid>? Selecionadas = null)
{
    public static PedidoRecebimento PorValor(decimal valor) => new(valor);

    public static PedidoRecebimento PorSelecao(IReadOnlyList<Guid> selecionadas, decimal? valor = null) => new(valor, selecionadas);
}

/// <summary>Uma linha do <c>parcelas</c> do recebimento (SYNC 9.25; PDV 16.13 item 6).</summary>
public sealed record ParcelaAlocada(Guid ParcelaFinanceiraId, decimal ValorPrincipal, decimal Juros, decimal Multa);

/// <summary>
/// O resultado da alocação: as linhas e os totais, ou a recusa com o código do shared (<c>valor_invalido</c>,
/// <c>valor_acima_do_devido</c>, <c>parcela_desconhecida</c>, <c>parcela_repetida</c>, <c>sem_parcelas</c>) e a mensagem do
/// caixa.
/// </summary>
/// <param name="Devido">O total devido das parcelas consideradas, com juros e multa do dia (nulo nas recusas sem ele).</param>
public sealed record ResultadoAlocacao(
    bool Ok,
    IReadOnlyList<ParcelaAlocada> Parcelas,
    decimal ValorTotal,
    decimal ValorPrincipal,
    decimal ValorJuros,
    decimal ValorMulta,
    decimal? Devido,
    string? Codigo = null,
    string? Mensagem = null)
{
    public static ResultadoAlocacao Recusa(string codigo, string mensagem, decimal? devido) => new(false, [], 0m, 0m, 0m, 0m, devido, codigo, mensagem);
}

/// <summary>
/// A alocação do recebimento de crediário (PDV 16.13 itens 2, 3 e 6; Fase 4, F4-B26): o <c>alocarRecebimento</c> do shared
/// (README da API › decisão 308), conferido pelos vetores <c>recebimento.vetores.json</c>, para o caixa e a nuvem (F4-B25)
/// alocarem igual.
/// <list type="bullet">
/// <item>Por valor: FIFO, o vencimento mais antigo primeiro (no empate, o número e o id da parcela).</item>
/// <item>Por seleção: só as parcelas marcadas, na ordem em que foram marcadas; sem valor, cada uma inteira.</item>
/// <item>Em cada parcela, os juros e a multa do dia antes do principal, os juros primeiro.</item>
/// <item>O valor acima do total devido é recusado ("Valor acima do saldo devedor R$ X").</item>
/// </list>
/// </summary>
public static class RecebimentoCrediario
{
    public const string ValorInvalido = "valor_invalido";
    public const string ValorAcimaDoDevido = "valor_acima_do_devido";
    public const string ParcelaDesconhecida = "parcela_desconhecida";
    public const string ParcelaRepetida = "parcela_repetida";
    public const string SemParcelas = "sem_parcelas";

    private sealed record Devida(ParcelaRecebivel Parcela, decimal Saldo, decimal Juros, decimal Multa);

    /// <summary>
    /// Aloca o recebimento nas parcelas. <paramref name="hoje"/> é o dia do recebimento no fuso da loja; parcelas com saldo
    /// zero ou negativo ficam de fora. Devolve só as linhas que recebem algo.
    /// </summary>
    public static ResultadoAlocacao Alocar(
        IReadOnlyCollection<ParcelaRecebivel> parcelas, PedidoRecebimento pedido, DateOnly hoje, decimal jurosMesPct, decimal multaPct)
    {
        ArgumentNullException.ThrowIfNull(parcelas);
        ArgumentNullException.ThrowIfNull(pedido);
        var abertas = parcelas.Where(p => p.Saldo > 0m).ToList();
        List<ParcelaRecebivel> ordem;
        if (pedido.Selecionadas is { } selecionadas)
        {
            var porId = abertas.GroupBy(p => p.ParcelaFinanceiraId).ToDictionary(g => g.Key, g => g.First());
            var vistos = new HashSet<Guid>();
            ordem = [];
            foreach (var id in selecionadas)
            {
                if (!vistos.Add(id))
                {
                    return ResultadoAlocacao.Recusa(ParcelaRepetida, "Parcela selecionada duas vezes", null);
                }

                if (!porId.TryGetValue(id, out var p))
                {
                    return ResultadoAlocacao.Recusa(ParcelaDesconhecida, "Parcela selecionada não está em aberto", null);
                }

                ordem.Add(p);
            }
        }
        else
        {
            ordem = [.. abertas.OrderBy(p => p, OrdemFifo.Instancia)];
        }

        if (ordem.Count == 0)
        {
            return ResultadoAlocacao.Recusa(SemParcelas, "Nenhuma parcela em aberto", null);
        }

        var devidas = ordem.Select(p => DevidaDaParcela(p, hoje, jurosMesPct, multaPct)).ToList();
        var devido = devidas.Sum(d => d.Saldo + d.Juros + d.Multa);
        if (pedido.Valor is { } informado && (informado <= 0m || !Arredondamento.CabeEm(informado, Arredondamento.CasasDinheiro)))
        {
            return ResultadoAlocacao.Recusa(ValorInvalido, "Informe um valor maior que zero, com até 2 casas", devido);
        }

        if (pedido.Valor is { } acima && acima > devido)
        {
            return ResultadoAlocacao.Recusa(ValorAcimaDoDevido, $"Valor acima do saldo devedor R$ {NumeroBr.Dinheiro(devido)}", devido);
        }

        var restante = pedido.Valor ?? devido;
        var linhas = new List<ParcelaAlocada>();
        foreach (var d in devidas)
        {
            if (restante <= 0m)
            {
                break;
            }

            var juros = Math.Min(d.Juros, restante);
            restante -= juros;
            var multa = Math.Min(d.Multa, restante);
            restante -= multa;
            var principal = Math.Min(d.Saldo, restante);
            restante -= principal;
            linhas.Add(new ParcelaAlocada(d.Parcela.ParcelaFinanceiraId, principal, juros, multa));
        }

        var somaPrincipal = linhas.Sum(l => l.ValorPrincipal);
        var somaJuros = linhas.Sum(l => l.Juros);
        var somaMulta = linhas.Sum(l => l.Multa);
        return new ResultadoAlocacao(true, linhas, somaPrincipal + somaJuros + somaMulta, somaPrincipal, somaJuros, somaMulta, devido);
    }

    private static Devida DevidaDaParcela(ParcelaRecebivel p, DateOnly hoje, decimal jurosMesPct, decimal multaPct)
    {
        var jm = RegrasJurosMulta.Calcular(new EntradaJurosMulta(
            p.Saldo, p.Vencimento, p.InicioJuros, p.JurosPagosPeriodo, p.MultaPaga, hoje, jurosMesPct, multaPct));
        return new Devida(p, p.Saldo, jm.Juros, jm.Multa);
    }

    /// <summary>
    /// FIFO: vencimento, depois o número e o id — o id comparado como o texto minúsculo (o da nuvem e do shared), não pela
    /// ordem de bytes do <see cref="Guid"/>: a ordem é estável e igual no caixa e na nuvem.
    /// </summary>
    private sealed class OrdemFifo : IComparer<ParcelaRecebivel>
    {
        public static readonly OrdemFifo Instancia = new();

        public int Compare(ParcelaRecebivel? a, ParcelaRecebivel? b)
        {
            ArgumentNullException.ThrowIfNull(a);
            ArgumentNullException.ThrowIfNull(b);
            if (a.Vencimento != b.Vencimento)
            {
                return a.Vencimento.CompareTo(b.Vencimento);
            }

            return a.Numero != b.Numero
                ? a.Numero.CompareTo(b.Numero)
                : string.CompareOrdinal(a.ParcelaFinanceiraId.ToString("D"), b.ParcelaFinanceiraId.ToString("D"));
        }
    }
}
