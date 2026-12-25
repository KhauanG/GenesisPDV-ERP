using GenesisPDV.Core.Pessoas;

namespace GenesisPDV.Fiscal.Validadores;

/// <summary>
/// CPF (11 dígitos, 2 DVs módulo 11), MD 1.2; mesmos casos de <c>validadores.casos.json</c>. O algoritmo fica no Core
/// (<see cref="DocumentoPessoa"/>, desde o cadastro rápido de cliente, F3-B38).
/// </summary>
public static class CpfValidador
{
    public static bool Validar(string? valor) => DocumentoPessoa.CpfValido(valor);
}
