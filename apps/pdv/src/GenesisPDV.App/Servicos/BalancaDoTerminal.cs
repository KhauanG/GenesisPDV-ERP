using GenesisPDV.Hardware.Balanca;
using Microsoft.Extensions.Logging;

namespace GenesisPDV.App.Servicos;

/// <summary>
/// A balança do caixa como a venda e a Central a veem (PDV 6.5, 10.7; F3-B22, D129): segue a configuração atual do
/// <see cref="ServicoHardware"/>. Cada pesagem cria a balança pela <see cref="FabricaBalanca"/> (a serial; os testes trocam
/// pela <see cref="BalancaSimulada"/>), lê até o peso estável (<see cref="PesagemBalanca"/>) e fecha a porta no fim. Sem
/// balança configurada (o padrão), nada é lido e o pesável pede o peso digitado (F3-B21). Uma pesagem de cada vez: a
/// que o Esc largou no meio de uma leitura segura a porta até a resposta ou o tempo de espera, e a seguinte espera por
/// ela (senão a porta ocupada viraria "sem comunicação" e o peso digitado à toa).
/// </summary>
public sealed class BalancaDoTerminal(ServicoHardware hardware, FabricaBalanca fabrica, ILogger<BalancaDoTerminal> log)
{
    public const string MensagemSemBalanca = "Nenhuma balança configurada neste caixa.";

    private readonly SemaphoreSlim _umaDeCadaVez = new(1, 1);

    public bool Configurada => hardware.Balanca.Configurada;

    /// <summary>A pesagem com a configuração gravada (a inclusão do pesável na venda).</summary>
    public Task<ResultadoPesagem> PesarAsync(CancellationToken ct = default) => PesarAsync(hardware.Balanca, ct);

    /// <summary>Com uma configuração ainda não gravada (o "Ler peso" da Central).</summary>
    public async Task<ResultadoPesagem> PesarAsync(ConfiguracaoBalancaSerial configuracao, CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(configuracao);
        if (!configuracao.Configurada)
        {
            return new ResultadoPesagem(SituacaoPesagem.SemComunicacao, 0m, MensagemSemBalanca);
        }

        await _umaDeCadaVez.WaitAsync(ct);
        var balanca = fabrica(configuracao);
        try
        {
            var resultado = await new PesagemBalanca(balanca)
                .PesarAsync(configuracao.PesoMinimoKg, TimeSpan.FromMilliseconds(configuracao.TimeoutMs), ct);
            if (resultado.Situacao == SituacaoPesagem.SemComunicacao)
            {
                // A falha vai ao arquivo de log do caixa; o peso digitado que vem depois tem a auditoria peso_digitado.
                log.LogWarning("Balança sem comunicação ({Balanca}): {Mensagem}", configuracao.Descricao, resultado.Mensagem);
            }

            return resultado;
        }
        finally
        {
            (balanca as IDisposable)?.Dispose();
            _umaDeCadaVez.Release();
        }
    }
}
