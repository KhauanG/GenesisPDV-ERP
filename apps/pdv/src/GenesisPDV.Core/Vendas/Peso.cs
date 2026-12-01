using GenesisPDV.Core.Numeros;

namespace GenesisPDV.Core.Vendas;

/// <summary>
/// Como o peso digitado foi autorizado (PDV 10.7; 10.10, regra 6; Fase 3, F3-B21): o operador com
/// <c>pdv.venda.peso_manual</c> digita sem PIN (sem <see cref="Liberacao"/>, nenhuma linha em <c>liberacoes</c>); sem ela,
/// o PIN e o motivo de quem tem <c>pdv.supervisor</c> e a permissão, e a liberação vira a linha <c>peso_manual</c> do item.
/// </summary>
public sealed record AutorizacaoPeso(Liberacao? Liberacao = null);

/// <summary>As regras do peso digitado no diálogo "Peso (kg)" (PDV 10.7; 10.10, regra 6; F3-B21).</summary>
public static class RegrasPeso
{
    /// <summary>
    /// O peso aceito: maior que zero, até 3 casas e até 9.999,999 kg. Nulo = válido; senão, a mensagem do diálogo. O
    /// negativo, o zero, o de 4 casas e o acima do máximo são recusados ali (critério da 10.10).
    /// </summary>
    public static string? MotivoPesoInvalido(decimal peso)
    {
        if (peso <= 0m)
        {
            return "Informe o peso em kg, maior que zero (por exemplo 0,750).";
        }

        if (!Arredondamento.CabeEm(peso, Arredondamento.CasasQuantidade))
        {
            return "Peso com no máximo 3 casas decimais.";
        }

        return peso > Venda.QuantidadeMaxima ? "Peso de no máximo 9.999,999 kg." : null;
    }

    /// <summary>"Peso digitado — QUEIJO COALHO KG 0,750 kg": o que o supervisor vê no pedido da liberação.</summary>
    public static string TextoLiberacao(string descricao, decimal peso, string unidade = "kg") =>
        $"Peso digitado — {descricao} {NumeroBr.Quantidade(peso)} {unidade}";
}
