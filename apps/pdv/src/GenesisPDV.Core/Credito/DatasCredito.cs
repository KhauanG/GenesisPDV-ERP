using System.Globalization;

namespace GenesisPDV.Core.Credito;

/// <summary>
/// Datas do crédito no caixa (Fase 4, F4-B26; o <c>datas.ts</c> do financeiro no shared): sempre o <b>dia</b>, já no
/// fuso da loja, em dias corridos do calendário, sem hora. O mês somado é o <see cref="DateOnly.AddMonths"/>, que faz o
/// mesmo que o <c>somarMesesVenda</c> do shared (o dia que não existe cai no último do mês: 31/01 → 28/02 → 31/03).
/// </summary>
public static class DatasCredito
{
    /// <summary>Dias corridos de <paramref name="inicial"/> até <paramref name="final"/> (negativo quando o final vem antes).</summary>
    public static int DiasEntre(DateOnly inicial, DateOnly final) => final.DayNumber - inicial.DayNumber;

    /// <summary>O maior dos dois dias.</summary>
    public static DateOnly Maior(DateOnly a, DateOnly b) => a >= b ? a : b;

    /// <summary>
    /// O dia do calendário de um instante no fuso (o <c>calculado_em</c> da linha do crédito e o "hoje" do atraso, SYNC 14.1
    /// item 5): a data local, sem a hora de corte do dia operacional, como o <c>::date</c> da nuvem.
    /// </summary>
    public static DateOnly DiaNoFuso(DateTimeOffset instante, TimeZoneInfo fuso)
    {
        ArgumentNullException.ThrowIfNull(fuso);
        return DateOnly.FromDateTime(TimeZoneInfo.ConvertTime(instante, fuso).DateTime);
    }

    /// <summary>
    /// Lê o dia <c>aaaa-mm-dd</c> (o formato dos vetores e dos contratos); falso com o dia que não existe no calendário
    /// (<c>2026-02-30</c>), como o <c>diaValido</c> do shared.
    /// </summary>
    public static bool TentarLer(string? texto, out DateOnly dia) =>
        DateOnly.TryParseExact(texto, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out dia);
}
