using System.Globalization;
using GenesisPDV.Data.Convencoes;

namespace GenesisPDV.Sync.Tests;

/// <summary>
/// As datas dos vales das fixtures, relativas a hoje: com datas fixas, a purga da janela de 90 dias dos vales
/// (<c>PurgaJanelas.PurgarValesAsync</c>, na última página de <c>pessoas</c>, com o relógio real) passaria a apagar o vale
/// da fixture a partir de um dia do calendário, e o teste quebraria sem mudança no código.
/// </summary>
internal static class DatasVale
{
    /// <summary>Emitido (e criado) há 10 dias.</summary>
    public static string Emitido => DataHoraUtcTexto.Formatar(DateTimeOffset.UtcNow.AddDays(-10));

    /// <summary>Atualizado há 4 dias (dentro da janela).</summary>
    public static string Atualizado => DataHoraUtcTexto.Formatar(DateTimeOffset.UtcNow.AddDays(-4));

    /// <summary>Vence daqui a 8 semanas.</summary>
    public static string Validade => DateOnly.FromDateTime(DateTime.UtcNow.AddDays(56)).ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);
}
