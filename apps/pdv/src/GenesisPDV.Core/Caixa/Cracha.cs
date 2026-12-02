using System.Globalization;

namespace GenesisPDV.Core.Caixa;

/// <summary>
/// Crachá do supervisor (PDV 31.3; Fase 3, F3-B27): o Code128 com o prefixo <c>U</c> e o código do usuário (<c>U12</c>),
/// o mesmo do <c>cracha.ts</c> do shared (vetores <c>cracha.vetores.json</c>). O campo Usuário do login e da liberação o
/// aceita e leva o foco ao PIN; o campo de código da venda o recusa (<see cref="MensagemNaVenda"/>). O crachá só
/// identifica: o PIN continua obrigatório, com o bloqueio de 5 erros (perder o crachá não basta). O <c>u</c> minúsculo
/// vale (o leitor que "digita" com o Caps Lock trocado); só dígitos ASCII, de 1 a 6 (<c>usuarios.codigo</c> vai até
/// 999.999).
/// </summary>
public static class Cracha
{
    public const char Prefixo = 'U';
    public const int CodigoMaximo = 999_999;
    private const int DigitosMaximos = 6;

    public const string MensagemNaVenda = "Crachá não vende: passe o crachá no login ou na liberação do supervisor.";

    /// <summary>O conteúdo do código de barras do crachá do usuário (a impressão da Central).</summary>
    public static string Conteudo(int codigoUsuario)
    {
        ArgumentOutOfRangeException.ThrowIfLessThan(codigoUsuario, 1);
        ArgumentOutOfRangeException.ThrowIfGreaterThan(codigoUsuario, CodigoMaximo);
        return Prefixo + codigoUsuario.ToString(CultureInfo.InvariantCulture);
    }

    /// <summary>O código do usuário lido do crachá; falso quando o texto não é crachá.</summary>
    public static bool TentarLer(string? texto, out int codigoUsuario)
    {
        codigoUsuario = 0;
        var t = (texto ?? string.Empty).Trim();
        if (t.Length < 2 || t.Length > DigitosMaximos + 1 || char.ToUpperInvariant(t[0]) != Prefixo || t.AsSpan(1).ContainsAnyExceptInRange('0', '9'))
        {
            return false;
        }

        codigoUsuario = int.Parse(t.AsSpan(1), NumberStyles.None, CultureInfo.InvariantCulture);
        return codigoUsuario >= 1;
    }

    /// <summary>O texto tem a forma do crachá (o comportamento da tela que leva o foco ao PIN).</summary>
    public static bool EhCracha(string? texto) => TentarLer(texto, out _);
}
