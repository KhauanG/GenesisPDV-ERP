using System.Diagnostics;
using System.IO.Ports;
using GenesisPDV.Hardware.Impressora;

namespace GenesisPDV.Hardware.Balanca;

/// <summary>
/// A porta serial que também lê (a balança pergunta e espera a resposta): a <see cref="IPortaSerial"/> da impressora com a
/// leitura. A de verdade é a <see cref="PortaSerialBalancaSistema"/>; os testes simulam a balança do outro lado.
/// </summary>
public interface IPortaSerialLeitura : IPortaSerial
{
    /// <summary>Lê o que chegou (até <paramref name="quantidade"/> bytes), esperando até o tempo limite da porta.</summary>
    /// <exception cref="TimeoutException">Nada chegou no tempo limite.</exception>
    int Ler(byte[] buffer, int deslocamento, int quantidade);

    /// <summary>Joga fora o que chegou antes do pedido (a resposta atrasada do pedido anterior).</summary>
    void DescartarEntrada();
}

/// <summary>Cria a porta da balança com a configuração (os testes trocam pela porta simulada).</summary>
public delegate IPortaSerialLeitura FabricaPortaBalanca(ConfiguracaoBalancaSerial configuracao);

/// <summary>Cria a balança do caixa com a configuração (os testes trocam pela <see cref="BalancaSimulada"/>).</summary>
public delegate IBalanca FabricaBalanca(ConfiguracaoBalancaSerial configuracao);

/// <summary>
/// A balança serial do caixa (PDV 6.5, 10.7; F3-B22, D129): cada <see cref="LerPesoAsync"/> descarta o que sobrou na
/// entrada, manda o pedido do protocolo (<see cref="ProtocolosBalanca"/>) e lê até fechar o quadro ou passar o
/// <see cref="ConfiguracaoBalancaSerial.TimeoutMs"/>. A porta abre na primeira leitura e fica aberta até o
/// <see cref="Dispose"/> (uma pesagem faz várias leituras); a falha fecha a porta, e a leitura seguinte a abre de novo.
/// Porta ausente, ocupada, sem resposta ou com a resposta fora do protocolo = <see cref="FalhaBalancaException"/>, que o
/// caixa trata como falha de comunicação (o peso digitado, F3-B21).
/// </summary>
public sealed class BalancaSerial(ConfiguracaoBalancaSerial configuracao, FabricaPortaBalanca? fabrica = null) : IBalanca, IDisposable
{
    private readonly Lock _trava = new();
    private IPortaSerialLeitura? _porta;

    /// <summary>A fábrica padrão do caixa (<see cref="FabricaBalanca"/>): a serial de verdade.</summary>
    public static IBalanca Criar(ConfiguracaoBalancaSerial configuracao) => new BalancaSerial(configuracao);

    public Task<LeituraPeso> LerPesoAsync(CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(configuracao);
        return Task.Run(Ler, ct);
    }

    private LeituraPeso Ler()
    {
        var variante = ProtocolosBalanca.De(configuracao.Protocolo);
        var porta = configuracao.Porta ?? string.Empty;
        var recebido = new List<byte>(ProtocolosBalanca.TamanhoMaximoResposta);
        lock (_trava)
        {
            try
            {
                _porta ??= Abrir();
                _porta.DescartarEntrada();
                _porta.Escrever(variante.Comando);
                var buffer = new byte[ProtocolosBalanca.TamanhoMaximoResposta];
                var relogio = Stopwatch.StartNew();
                while (true)
                {
                    if (relogio.ElapsedMilliseconds > configuracao.TimeoutMs)
                    {
                        throw new TimeoutException();
                    }

                    var lidos = _porta.Ler(buffer, 0, buffer.Length);
                    recebido.AddRange(buffer.AsSpan(0, lidos));
                    if (ProtocolosBalanca.TentarQuadro(System.Runtime.InteropServices.CollectionsMarshal.AsSpan(recebido), variante, out var conteudo))
                    {
                        return ProtocolosBalanca.Interpretar(conteudo, variante);
                    }

                    if (recebido.Count > ProtocolosBalanca.TamanhoMaximoResposta)
                    {
                        throw new FalhaBalancaException(
                            $"A balança na porta {porta} mandou dados sem o fim do protocolo {variante.Nome}: confira o protocolo, a velocidade e a paridade.");
                    }
                }
            }
            catch (TimeoutException e)
            {
                Fechar();
                // A balança respondeu, mas sem um quadro do protocolo (a Toledo sem o STX, só o pedaço de um quadro).
                throw recebido.Count > 0
                    ? new FalhaBalancaException(
                        $"A balança na porta {porta} respondeu fora do protocolo {variante.Nome}: confira o modelo, o protocolo, a velocidade e a paridade.", e)
                    : new FalhaBalancaException($"A balança na porta {porta} não respondeu em {configuracao.TimeoutMs} ms.", e);
            }
            catch (FalhaBalancaException)
            {
                Fechar();
                throw;
            }
            catch (Exception e) when (e is IOException or UnauthorizedAccessException or InvalidOperationException or ArgumentException)
            {
                Fechar();
                throw new FalhaBalancaException($"Balança na porta {porta} sem comunicação ({e.Message}).", e);
            }
        }
    }

    private IPortaSerialLeitura Abrir()
    {
        var porta = (fabrica ?? (c => new PortaSerialBalancaSistema(c)))(configuracao);
        try
        {
            porta.Abrir();
            return porta;
        }
        catch
        {
            porta.Dispose();
            throw;
        }
    }

    private void Fechar()
    {
        _porta?.Dispose();
        _porta = null;
    }

    public void Dispose()
    {
        lock (_trava)
        {
            Fechar();
        }
    }
}

/// <summary>
/// <see cref="SerialPort"/> do <c>System.IO.Ports</c> para a balança: a velocidade, a paridade e os bits da configuração,
/// 1 bit de parada, sem controle de fluxo, com DTR/RTS ligados (algumas balanças só respondem com eles). O tempo limite
/// de leitura e de escrita é o <see cref="ConfiguracaoBalancaSerial.TimeoutMs"/>.
/// </summary>
public sealed class PortaSerialBalancaSistema(ConfiguracaoBalancaSerial configuracao) : IPortaSerialLeitura
{
    private readonly SerialPort _porta = new(
        configuracao.Porta?.Trim() ?? string.Empty,
        configuracao.Baud,
        configuracao.Paridade switch { ParidadeSerial.Par => Parity.Even, ParidadeSerial.Impar => Parity.Odd, _ => Parity.None },
        configuracao.Bits,
        StopBits.One)
    {
        Handshake = Handshake.None,
        DtrEnable = true,
        RtsEnable = true,
        ReadTimeout = configuracao.TimeoutMs,
        WriteTimeout = configuracao.TimeoutMs,
    };

    public void Abrir() => _porta.Open();

    public void Escrever(byte[] dados)
    {
        ArgumentNullException.ThrowIfNull(dados);
        _porta.Write(dados, 0, dados.Length);
    }

    public int Ler(byte[] buffer, int deslocamento, int quantidade) => _porta.Read(buffer, deslocamento, quantidade);

    public void DescartarEntrada() => _porta.DiscardInBuffer();

    public void Dispose() => _porta.Dispose();
}
