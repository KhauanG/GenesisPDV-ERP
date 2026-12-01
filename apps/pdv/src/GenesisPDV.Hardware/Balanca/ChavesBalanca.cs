using System.Text.Json;

namespace GenesisPDV.Hardware.Balanca;

/// <summary>
/// Chaves de <c>configuracao_terminal</c> da balança do caixa (PDV 6.5; F3-B22, D129), valores em JSON como as da
/// impressora (<see cref="Impressora.ChavesHardware"/>). Chave ausente ou valor desconhecido = o padrão; o número fora da
/// faixa da tela também volta ao padrão (a configuração ilegível nunca derruba a abertura do caixa). Sem a chave do
/// modelo, a balança fica desligada (D129).
/// </summary>
public static class ChavesBalanca
{
    public const string Modelo = "balanca.modelo";
    public const string Protocolo = "balanca.protocolo";
    public const string Porta = "balanca.porta";
    public const string Baud = "balanca.baud";
    public const string Paridade = "balanca.paridade";
    public const string Bits = "balanca.bits";
    public const string TimeoutMs = "balanca.timeout_ms";
    public const string PesoMinimoKg = "balanca.peso_minimo_kg";

    public static IReadOnlyList<string> Todas { get; } = [Modelo, Protocolo, Porta, Baud, Paridade, Bits, TimeoutMs, PesoMinimoKg];

    private static readonly (ModeloBalanca Valor, string Texto)[] Modelos =
    [
        (ModeloBalanca.Nenhuma, "nenhuma"),
        (ModeloBalanca.Toledo, "toledo"),
        (ModeloBalanca.Filizola, "filizola"),
        (ModeloBalanca.Urano, "urano"),
        (ModeloBalanca.Elgin, "elgin"),
        (ModeloBalanca.Generica, "generica"),
    ];

    private static readonly (ProtocoloBalanca Valor, string Texto)[] Protocolos =
    [
        (ProtocoloBalanca.ToledoP03, "toledo_p03"),
        (ProtocoloBalanca.Filizola, "filizola"),
        (ProtocoloBalanca.Urano, "urano"),
        (ProtocoloBalanca.Elgin, "elgin"),
        (ProtocoloBalanca.Enq, "enq"),
    ];

    private static readonly (ParidadeSerial Valor, string Texto)[] Paridades =
    [
        (ParidadeSerial.Nenhuma, "nenhuma"),
        (ParidadeSerial.Par, "par"),
        (ParidadeSerial.Impar, "impar"),
    ];

    /// <summary>O texto gravado do protocolo (<c>toledo_p03</c>, <c>filizola</c>, <c>urano</c>, <c>elgin</c>, <c>enq</c>).</summary>
    public static string TextoProtocolo(ProtocoloBalanca protocolo) => Protocolos.First(p => p.Valor == protocolo).Texto;

    /// <param name="valores">Chave → valor JSON (o <c>configuracao_terminal.valor</c>).</param>
    public static ConfiguracaoBalancaSerial Ler(IReadOnlyDictionary<string, string> valores)
    {
        ArgumentNullException.ThrowIfNull(valores);
        string? Texto(string chave) => Valor<string>(valores, chave);
        T Enum<T>((T Valor, string Texto)[] tabela, string chave, T padrao) =>
            Texto(chave) is { } t && tabela.FirstOrDefault(x => x.Texto == t) is { Texto: not null } achado ? achado.Valor : padrao;

        var padrao = ConfiguracaoBalancaSerial.Padrao;
        var modelo = Enum(Modelos, Modelo, ModeloBalanca.Nenhuma);
        var baud = Valor<int?>(valores, Baud);
        var bits = Valor<int?>(valores, Bits);
        var timeout = Valor<int?>(valores, TimeoutMs);
        var minimo = Valor<decimal?>(valores, PesoMinimoKg);
        return new ConfiguracaoBalancaSerial
        {
            Modelo = modelo,
            Protocolo = Enum(Protocolos, Protocolo, ConfiguracaoBalancaSerial.ProtocoloDoModelo(modelo)),
            Porta = Texto(Porta),
            Baud = baud is { } b && ConfiguracaoBalancaSerial.BaudsValidos.Contains(b) ? b : padrao.Baud,
            Paridade = Enum(Paridades, Paridade, ParidadeSerial.Nenhuma),
            Bits = bits is { } n && ConfiguracaoBalancaSerial.BitsValidos.Contains(n) ? n : padrao.Bits,
            TimeoutMs = timeout is >= ConfiguracaoBalancaSerial.TimeoutMinimoMs and <= ConfiguracaoBalancaSerial.TimeoutMaximoMs
                ? timeout.Value
                : padrao.TimeoutMs,
            PesoMinimoKg = minimo is >= ConfiguracaoBalancaSerial.PesoMinimoMenorKg and <= ConfiguracaoBalancaSerial.PesoMinimoMaiorKg
                           && Core.Numeros.Arredondamento.Arred3(minimo.Value) == minimo.Value
                ? minimo.Value
                : padrao.PesoMinimoKg,
        };
    }

    /// <summary>Todas as chaves, em JSON (a gravação regrava o conjunto inteiro num commit, com a impressora).</summary>
    public static IReadOnlyDictionary<string, string> Escrever(ConfiguracaoBalancaSerial c)
    {
        ArgumentNullException.ThrowIfNull(c);
        return new Dictionary<string, string>
        {
            [Modelo] = Json(Modelos.First(m => m.Valor == c.Modelo).Texto),
            [Protocolo] = Json(TextoProtocolo(c.Protocolo)),
            [Porta] = Json(c.Porta),
            [Baud] = Json(c.Baud),
            [Paridade] = Json(Paridades.First(p => p.Valor == c.Paridade).Texto),
            [Bits] = Json(c.Bits),
            [TimeoutMs] = Json(c.TimeoutMs),
            [PesoMinimoKg] = Json(c.PesoMinimoKg),
        };
    }

    private static string Json<T>(T valor) => JsonSerializer.Serialize(valor);

    private static T? Valor<T>(IReadOnlyDictionary<string, string> valores, string chave)
    {
        if (!valores.TryGetValue(chave, out var json))
        {
            return default;
        }

        try
        {
            return JsonSerializer.Deserialize<T>(json);
        }
        catch (JsonException)
        {
            return default;
        }
    }
}
