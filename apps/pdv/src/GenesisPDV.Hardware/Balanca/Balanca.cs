namespace GenesisPDV.Hardware.Balanca;

/// <summary>
/// Uma leitura da balança. O <see cref="Negativo"/> (prato com tara a mais ou a balança fora do zero) e a
/// <see cref="Sobrecarga"/> (acima da capacidade) vêm da própria balança, que não manda o peso nesses casos.
/// </summary>
/// <param name="PesoKg">Peso líquido em kg, com até 3 casas (0 quando a balança não mandou o número).</param>
/// <param name="Estavel">Falso no peso que a balança marca como instável (o prato ainda balança).</param>
public sealed record LeituraPeso(decimal PesoKg, bool Estavel)
{
    public bool Negativo { get; init; }

    public bool Sobrecarga { get; init; }
}

/// <summary>
/// Balança do caixa (PDV 6.5, 10.7): a serial (<see cref="BalancaSerial"/>, F3-B22, D129) ou a simulada dos testes. Uma
/// chamada = um pedido de peso e uma resposta; a estabilidade (2 leituras iguais) e o peso mínimo ficam na
/// <see cref="PesagemBalanca"/>.
/// </summary>
public interface IBalanca
{
    /// <exception cref="FalhaBalancaException">Sem comunicação com a balança (porta ausente, ocupada, sem resposta ou resposta fora do protocolo).</exception>
    Task<LeituraPeso> LerPesoAsync(CancellationToken ct = default);
}

public sealed class FalhaBalancaException(string mensagem, Exception? interna = null) : Exception(mensagem, interna);

/// <summary>
/// Balança simulada (os testes e o headless; nunca escolhida na Central, D129): devolve o peso configurado ou, com
/// <see cref="Leituras"/>, uma leitura de cada vez (esgotadas, volta ao peso configurado); pode simular o peso
/// instável, o negativo e a falta de comunicação.
/// </summary>
public sealed class BalancaSimulada : IBalanca
{
    public decimal PesoKg { get; set; } = 0.795m;

    public bool Instavel { get; set; }

    public bool SemComunicacao { get; set; }

    /// <summary>As leituras em sequência; vazia = o <see cref="PesoKg"/>.</summary>
    public Queue<LeituraPeso> Leituras { get; } = new();

    /// <summary>Quantos pedidos de peso a balança recebeu.</summary>
    public int Pedidos { get; private set; }

    public Task<LeituraPeso> LerPesoAsync(CancellationToken ct = default)
    {
        ct.ThrowIfCancellationRequested();
        Pedidos++;
        if (SemComunicacao)
        {
            throw new FalhaBalancaException("Balança sem comunicação.");
        }

        if (Leituras.TryDequeue(out var proxima))
        {
            return Task.FromResult(proxima);
        }

        if (PesoKg < 0m)
        {
            return Task.FromResult(new LeituraPeso(0m, false) { Negativo = true });
        }

        return Task.FromResult(new LeituraPeso(Core.Numeros.Arredondamento.Arred3(PesoKg), !Instavel));
    }
}
