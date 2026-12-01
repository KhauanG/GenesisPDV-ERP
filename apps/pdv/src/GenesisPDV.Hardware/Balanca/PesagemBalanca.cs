using System.Globalization;

namespace GenesisPDV.Hardware.Balanca;

/// <summary>O fim de uma pesagem (PDV 10.7; 10.10, os critérios da balança serial).</summary>
public enum SituacaoPesagem
{
    /// <summary>Duas leituras estáveis iguais seguidas, acima do mínimo: o peso vale.</summary>
    Estavel,

    /// <summary>Sem duas leituras estáveis iguais até o tempo de espera.</summary>
    Instavel,

    /// <summary>
    /// O peso estável igual ou menor que o mínimo (o prato vazio) até o tempo de espera: antes dele, é "o produto ainda não
    /// chegou ao prato" e a leitura continua.
    /// </summary>
    AbaixoDoMinimo,

    Negativo,

    Sobrecarga,

    /// <summary>A balança não respondeu, ou respondeu fora do protocolo: o caixa cai no peso digitado (F3-B21).</summary>
    SemComunicacao,
}

/// <param name="PesoKg">O peso estável (nos outros casos, o último lido, só informativo).</param>
/// <param name="Mensagem">Para a tela; vazia no <see cref="SituacaoPesagem.Estavel"/>.</param>
public sealed record ResultadoPesagem(SituacaoPesagem Situacao, decimal PesoKg, string Mensagem)
{
    public bool Estavel => Situacao == SituacaoPesagem.Estavel;

    /// <summary>A pesagem pode ser repetida (Enter); a falha de comunicação vai para o peso digitado.</summary>
    public bool TentaDeNovo => Situacao is SituacaoPesagem.Instavel or SituacaoPesagem.AbaixoDoMinimo or SituacaoPesagem.Negativo or SituacaoPesagem.Sobrecarga;
}

/// <summary>
/// A pesagem do item no caixa (PDV 10.7; F3-B22, D129): lê a balança até duas leituras estáveis iguais seguidas acima do
/// mínimo (o peso estável), dentro do tempo de espera. O peso igual ou menor que o mínimo é o prato ainda vazio ("Coloque
/// o produto na balança…"): a leitura continua e só no fim do tempo de espera ele volta como
/// <see cref="SituacaoPesagem.AbaixoDoMinimo"/>, como o instável; o negativo e a sobrecarga voltam na hora. Todos com a
/// mensagem para uma nova tentativa (Enter) ou Esc; a falha de comunicação volta como
/// <see cref="SituacaoPesagem.SemComunicacao"/>. O relógio e a espera entre as leituras vêm de fora para os testes.
/// </summary>
public sealed class PesagemBalanca(IBalanca balanca, TimeProvider? tempo = null, Func<TimeSpan, CancellationToken, Task>? esperar = null)
{
    /// <summary>A pausa entre um pedido e o seguinte (a balança atualiza o peso algumas vezes por segundo).</summary>
    public static readonly TimeSpan Intervalo = TimeSpan.FromMilliseconds(100);

    public const string MensagemInstavel = "Peso instável: espere o prato parar e tecle Enter para ler de novo (Esc cancela).";

    public const string MensagemNegativo = "Peso negativo: tire o produto, zere (tare) a balança e tecle Enter (Esc cancela).";

    public const string MensagemSobrecarga = "Peso acima da capacidade da balança: tire o excesso e tecle Enter (Esc cancela).";

    private readonly TimeProvider _tempo = tempo ?? TimeProvider.System;

    private readonly Func<TimeSpan, CancellationToken, Task> _esperar = esperar ?? Task.Delay;

    public static string MensagemAbaixoDoMinimo(decimal minimoKg) => string.Create(CultureInfo.GetCultureInfo("pt-BR"),
        $"Peso igual ou abaixo do mínimo ({minimoKg:0.000} kg): coloque o produto na balança e tecle Enter (Esc cancela).");

    /// <param name="pesoMinimoKg">O <c>balanca.peso_minimo_kg</c>: o peso igual ou menor é recusado.</param>
    /// <param name="limite">O <c>balanca.timeout_ms</c>: o tempo de espera do peso estável.</param>
    public async Task<ResultadoPesagem> PesarAsync(decimal pesoMinimoKg, TimeSpan limite, CancellationToken ct = default)
    {
        var inicio = _tempo.GetTimestamp();
        LeituraPeso? anterior = null;
        var leituras = 0;
        while (true)
        {
            // A pesagem largada (o Esc) não pede outra leitura.
            ct.ThrowIfCancellationRequested();
            LeituraPeso leitura;
            try
            {
                leitura = await balanca.LerPesoAsync(ct).ConfigureAwait(false);
            }
            catch (FalhaBalancaException e)
            {
                return new ResultadoPesagem(SituacaoPesagem.SemComunicacao, 0m, e.Message);
            }

            if (leitura.Sobrecarga)
            {
                return new ResultadoPesagem(SituacaoPesagem.Sobrecarga, 0m, MensagemSobrecarga);
            }

            if (leitura.Negativo || leitura.PesoKg < 0m)
            {
                return new ResultadoPesagem(SituacaoPesagem.Negativo, leitura.PesoKg, MensagemNegativo);
            }

            if (leitura.Estavel && leitura.PesoKg > pesoMinimoKg && anterior is { Estavel: true } a && a.PesoKg == leitura.PesoKg)
            {
                return new ResultadoPesagem(SituacaoPesagem.Estavel, leitura.PesoKg, string.Empty);
            }

            anterior = leitura;
            // Pelo menos duas leituras, mesmo quando a primeira resposta demorou quase o tempo todo. No fim, o prato parado
            // no mínimo ou abaixo (o produto não chegou) tem a mensagem dele; o resto, a do instável.
            if (++leituras >= 2 && _tempo.GetElapsedTime(inicio) >= limite)
            {
                return leitura.Estavel && leitura.PesoKg <= pesoMinimoKg
                    ? new ResultadoPesagem(SituacaoPesagem.AbaixoDoMinimo, leitura.PesoKg, MensagemAbaixoDoMinimo(pesoMinimoKg))
                    : new ResultadoPesagem(SituacaoPesagem.Instavel, leitura.PesoKg, MensagemInstavel);
            }

            await _esperar(Intervalo, ct).ConfigureAwait(false);
        }
    }
}
