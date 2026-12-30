namespace GenesisPDV.Core.Templates;

/// <summary>
/// O espaço das pontas do <c>String.prototype.trim</c> do JavaScript (F3-B76; README do PDV › decisão 148): a conversão do
/// template na térmica corta as pontas com ele, e não com o <c>Trim</c> do .NET, para o caixa imprimir o que a
/// pré-visualização do ERP (<c>packages/shared/src/templates-termico.ts</c>) mostra. Os dois conjuntos diferem em dois
/// caracteres: o JavaScript corta o U+FEFF (o "BOM", o espaço invisível que vem em texto colado) e o .NET não; o .NET
/// corta o U+0085 (NEL) e o JavaScript não. O resto (os <c>Zs</c>, o U+2028, o U+2029 e o U+0009..U+000D) é igual.
/// </summary>
public static class EspacoDasPontas
{
    /// <summary>O caractere conta como espaço no <c>trim</c> do JavaScript.</summary>
    public static bool EhEspaco(char c) => c == '\uFEFF' || (c != '\u0085' && char.IsWhiteSpace(c));

    /// <summary>Sem o espaço das duas pontas (o <c>trim</c> do JavaScript).</summary>
    public static string Aparar(string texto)
    {
        var inicio = 0;
        var fim = texto.Length;
        while (inicio < fim && EhEspaco(texto[inicio]))
        {
            inicio++;
        }

        while (fim > inicio && EhEspaco(texto[fim - 1]))
        {
            fim--;
        }

        return inicio == 0 && fim == texto.Length ? texto : texto[inicio..fim];
    }

    /// <summary>Sem o espaço do fim (o <c>trimEnd</c> do JavaScript).</summary>
    public static string ApararFim(string texto)
    {
        var fim = texto.Length;
        while (fim > 0 && EhEspaco(texto[fim - 1]))
        {
            fim--;
        }

        return fim == texto.Length ? texto : texto[..fim];
    }

    /// <summary>Nulo, vazio ou só espaço (o <c>!texto.trim()</c> do JavaScript).</summary>
    public static bool EmBranco(string? texto) => texto is null || texto.All(EhEspaco);
}
