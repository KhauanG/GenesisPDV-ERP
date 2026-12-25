using GenesisPDV.Core.Pessoas;

namespace GenesisPDV.Fiscal.Validadores;

/// <summary>
/// CNPJ numérico ou alfanumérico (12 posições <c>0-9A-Z</c> + 2 DVs numéricos), MD 1.2. Mesmo algoritmo e mesma tabela
/// de casos de <c>packages/shared/src/validadores.ts</c> (<c>validadores.casos.json</c>). O algoritmo fica no Core
/// (<see cref="DocumentoPessoa"/>, desde o cadastro rápido de cliente, F3-B38).
/// </summary>
public static class CnpjValidador
{
    /// <summary>Tira a máscara e põe em maiúsculas (o CNPJ alfanumérico aceita letras).</summary>
    public static string Normalizar(string? valor) => DocumentoPessoa.Normalizar(valor);

    public static bool Validar(string? valor) => DocumentoPessoa.CnpjValido(valor);

    /// <summary>Calcula os DVs de uma base de 12 posições.</summary>
    public static string Completar(string base12) => DocumentoPessoa.CompletarCnpj(base12);
}

/// <summary>Valor de um caractere no módulo 11 do CNPJ alfanumérico e da chave de acesso: código ASCII − 48.</summary>
internal static class ValorModulo11
{
    public static int De(char c) => c - 48;
}
