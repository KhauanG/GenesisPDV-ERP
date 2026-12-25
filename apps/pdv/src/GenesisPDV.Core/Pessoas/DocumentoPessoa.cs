namespace GenesisPDV.Core.Pessoas;

/// <summary>
/// CPF (11 dígitos, 2 DVs módulo 11) e CNPJ numérico ou alfanumérico (12 posições <c>0-9A-Z</c> + 2 DVs numéricos), MD
/// 1.2: o mesmo algoritmo e a mesma tabela de casos de <c>packages/shared/src/validadores.ts</c>
/// (<c>validadores.casos.json</c>, conferida pelos testes do <c>GenesisPDV.Fiscal</c>). Fica no Core desde o cadastro rápido
/// de cliente (Fase 3, F3-B38), que valida o documento sem depender do projeto fiscal; o <c>CpfValidador</c> e o
/// <c>CnpjValidador</c> do Fiscal chamam estes.
/// </summary>
public static class DocumentoPessoa
{
    private static readonly int[] PesosDv1 = [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];
    private static readonly int[] PesosDv2 = [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2];

    /// <summary>Tira a máscara e põe em maiúsculas (o CNPJ alfanumérico aceita letras).</summary>
    public static string Normalizar(string? valor) =>
        string.Concat((valor ?? string.Empty).Where(char.IsAsciiLetterOrDigit)).ToUpperInvariant();

    public static bool CpfValido(string? valor)
    {
        var cpf = string.Concat((valor ?? string.Empty).Where(char.IsAsciiDigit));
        if (cpf.Length != 11 || cpf.All(c => c == cpf[0]))
        {
            return false;
        }

        return DvCpf(cpf[..9], 10) == cpf[9] - '0' && DvCpf(cpf[..10], 11) == cpf[10] - '0';
    }

    public static bool CnpjValido(string? valor)
    {
        var cnpj = Normalizar(valor);
        if (cnpj.Length != 14
            || !cnpj.Take(12).All(c => char.IsAsciiDigit(c) || char.IsAsciiLetterUpper(c))
            || !cnpj.Skip(12).All(char.IsAsciiDigit)
            || cnpj.All(c => c == cnpj[0]))
        {
            return false;
        }

        var dv1 = DvCnpj(cnpj[..12]);
        var dv2 = DvCnpj(cnpj[..12] + dv1);
        return cnpj[12] - '0' == dv1 && cnpj[13] - '0' == dv2;
    }

    /// <summary>
    /// O documento normalizado quando é um CPF (11 dígitos) ou um CNPJ (14 posições) com os DVs certos; nulo no resto. Só
    /// dígitos no CPF: "529.982.247-25" vale, "5299822472A" não.
    /// </summary>
    public static string? Valido(string? valor)
    {
        var doc = Normalizar(valor);
        return doc.Length switch
        {
            11 when doc.All(char.IsAsciiDigit) && CpfValido(doc) => doc,
            14 when CnpjValido(doc) => doc,
            _ => null,
        };
    }

    /// <summary>Calcula os DVs de uma base de 12 posições.</summary>
    public static string CompletarCnpj(string base12)
    {
        var b = Normalizar(base12);
        if (b.Length != 12)
        {
            throw new ArgumentException("A base do CNPJ tem 12 posições.", nameof(base12));
        }

        var dv1 = DvCnpj(b);
        return $"{b}{dv1}{DvCnpj(b + dv1)}";
    }

    private static int DvCpf(string base_, int pesoInicial)
    {
        var soma = 0;
        for (var i = 0; i < base_.Length; i++)
        {
            soma += (base_[i] - '0') * (pesoInicial - i);
        }

        var resto = soma * 10 % 11;
        return resto == 10 ? 0 : resto;
    }

    /// <summary>Valor de cada posição no módulo 11 do CNPJ alfanumérico: código ASCII − 48.</summary>
    private static int DvCnpj(string base_)
    {
        var pesos = base_.Length == 12 ? PesosDv1 : PesosDv2;
        var soma = 0;
        for (var i = 0; i < base_.Length; i++)
        {
            soma += (base_[i] - 48) * pesos[i];
        }

        var resto = soma % 11;
        return resto < 2 ? 0 : 11 - resto;
    }
}
