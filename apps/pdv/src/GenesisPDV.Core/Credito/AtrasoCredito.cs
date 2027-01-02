namespace GenesisPDV.Core.Credito;

/// <summary>
/// O atraso do crédito do cliente e o bloqueio por atraso (SYNC 14.1 item 5; PDV 16.8 item 4; Fase 4, F4-B26): o
/// <c>credito.ts</c> do shared (README da API › decisão 308), conferido pelos vetores <c>credito.vetores.json</c>. O
/// <c>saldos_credito_pessoas.maior_atraso_dias</c> vale no <c>calculado_em</c> e não é regravado todo dia; o atraso de hoje
/// é estimado a partir dele, igual na nuvem (a consulta e a reserva de crédito) e no caixa. O
/// <c>pessoas.bloqueada_credito</c> manual é outra regra, à parte.
/// </summary>
public static class AtrasoCredito
{
    /// <summary>
    /// O atraso estimado hoje (SYNC 14.1 item 5): <c>maior_atraso_dias + dias desde o calculado_em</c> quando há saldo
    /// vencido; sem saldo vencido, zero. Aqui o relógio do caixa é o que a especificação manda, em dias: o
    /// <c>calculado_em</c> no futuro (relógio do caixa atrasado) não diminui o atraso gravado.
    /// </summary>
    public static int Estimado(int? maiorAtrasoDias, decimal saldoVencido, DateOnly calculadoEm, DateOnly hoje) =>
        saldoVencido > 0m ? Math.Max(0, maiorAtrasoDias ?? 0) + Math.Max(0, DatasCredito.DiasEntre(calculadoEm, hoje)) : 0;

    /// <summary>Os dias de atraso de uma parcela em aberto hoje (PDV 16.13 item 2): zero até o vencimento.</summary>
    public static int DaParcela(DateOnly vencimento, DateOnly hoje) => Math.Max(0, DatasCredito.DiasEntre(vencimento, hoje));

    /// <summary>
    /// O bloqueio por atraso (PDV 16.8 item 4, "vencida há mais de N dias"): atraso <b>maior que</b>
    /// <c>financeiro.dias_bloqueio_atraso</c>. No limite exato ainda compra; com N = 0, qualquer dia de atraso bloqueia.
    /// </summary>
    public static bool Bloqueado(int atraso, int diasBloqueio) => atraso > diasBloqueio;
}
