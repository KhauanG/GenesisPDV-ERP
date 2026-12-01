using System.Globalization;

namespace GenesisPDV.Hardware.Balanca;

/// <summary>
/// O modelo da balança do caixa (<c>balanca.modelo</c>; PDV 6.5). Cada um vem com o protocolo dele
/// (<see cref="ConfiguracaoBalancaSerial.ProtocoloDoModelo"/>), que a tela deixa trocar para a balança de outra marca que
/// emula um deles (D129).
/// </summary>
public enum ModeloBalanca
{
    /// <summary>Sem balança no caixa (o padrão, D129): o pesável pede o peso digitado (PDV 10.7; F3-B21).</summary>
    Nenhuma,

    /// <summary>Toledo da linha Prix (3 e 4), protocolo P03: o padrão quando há balança (D129).</summary>
    Toledo,

    Filizola,

    Urano,

    /// <summary>Elgin da linha DP.</summary>
    Elgin,

    /// <summary>Outra marca: o pedido ENQ genérico.</summary>
    Generica,
}

/// <summary>
/// O protocolo da conversa com a balança (<c>balanca.protocolo</c>): todos pedem o peso com o ENQ e mudam no enquadramento
/// da resposta (<see cref="ProtocolosBalanca"/>; D129).
/// </summary>
public enum ProtocoloBalanca
{
    ToledoP03,
    Filizola,
    Urano,
    Elgin,
    Enq,
}

/// <summary>A paridade da serial (<c>balanca.paridade</c>).</summary>
public enum ParidadeSerial
{
    Nenhuma,
    Par,
    Impar,
}

/// <summary>
/// Configuração local da balança do caixa (PDV 6.5; <c>configuracao_terminal</c>, chaves <c>balanca.*</c>; F3-B22, D129).
/// Sem nenhuma chave, <see cref="ModeloBalanca.Nenhuma"/>: a balança fica desligada e o caixa segue no peso digitado e na
/// etiqueta. O nome evita a <c>ConfiguracaoBalanca</c> do Core, que é o layout da etiqueta (PDV 10.6, configurado na nuvem).
/// </summary>
public sealed record ConfiguracaoBalancaSerial
{
    public const int BaudPadrao = 9600;
    public const int BitsPadrao = 8;
    public const int TimeoutPadraoMs = 2000;
    public const int TimeoutMinimoMs = 200;
    public const int TimeoutMaximoMs = 5000;
    public const decimal PesoMinimoPadraoKg = 0.010m;
    public const decimal PesoMinimoMenorKg = 0.001m;
    public const decimal PesoMinimoMaiorKg = 1m;

    public static readonly int[] BaudsValidos = [2400, 4800, 9600, 19200, 38400, 57600, 115200];

    public static readonly int[] BitsValidos = [7, 8];

    public static ConfiguracaoBalancaSerial Padrao { get; } = new();

    public ModeloBalanca Modelo { get; init; } = ModeloBalanca.Nenhuma;

    public ProtocoloBalanca Protocolo { get; init; } = ProtocoloBalanca.ToledoP03;

    /// <summary>COMx (também a COM virtual do cabo USB-serial) ou <c>/dev/ttyUSBx</c> no Linux.</summary>
    public string? Porta { get; init; }

    public int Baud { get; init; } = BaudPadrao;

    public ParidadeSerial Paridade { get; init; } = ParidadeSerial.Nenhuma;

    public int Bits { get; init; } = BitsPadrao;

    /// <summary>
    /// O tempo de espera da resposta de cada pedido e, ao mesmo tempo, o de espera do peso estável (PDV 10.7: "aguarda peso
    /// estável até o timeout").
    /// </summary>
    public int TimeoutMs { get; init; } = TimeoutPadraoMs;

    /// <summary>O peso igual ou menor que este é recusado (o prato vazio; PDV 10.7).</summary>
    public decimal PesoMinimoKg { get; init; } = PesoMinimoPadraoKg;

    public bool Configurada => Modelo != ModeloBalanca.Nenhuma;

    /// <summary>O protocolo que o modelo usa de fábrica (o "conforme o modelo" da PDV 6.5).</summary>
    public static ProtocoloBalanca ProtocoloDoModelo(ModeloBalanca modelo) => modelo switch
    {
        ModeloBalanca.Filizola => ProtocoloBalanca.Filizola,
        ModeloBalanca.Urano => ProtocoloBalanca.Urano,
        ModeloBalanca.Elgin => ProtocoloBalanca.Elgin,
        ModeloBalanca.Generica => ProtocoloBalanca.Enq,
        _ => ProtocoloBalanca.ToledoP03,
    };

    /// <summary>O primeiro problema da configuração (para a tela), ou nulo. Sem balança, os campos não importam.</summary>
    public string? Validar()
    {
        if (!Configurada)
        {
            return null;
        }

        if (string.IsNullOrWhiteSpace(Porta))
        {
            return "Informe a porta serial da balança (ex.: COM3).";
        }

        if (Porta.Trim().Length > 64)
        {
            return "Porta serial da balança: no máximo 64 caracteres.";
        }

        if (!BaudsValidos.Contains(Baud))
        {
            return $"Velocidade da balança: {string.Join(", ", BaudsValidos.Select(b => b.ToString(CultureInfo.InvariantCulture)))}.";
        }

        if (!BitsValidos.Contains(Bits))
        {
            return "Bits de dados da balança: 7 ou 8.";
        }

        if (TimeoutMs is < TimeoutMinimoMs or > TimeoutMaximoMs)
        {
            return $"Tempo de espera da balança: de {TimeoutMinimoMs} a {TimeoutMaximoMs} ms.";
        }

        if (PesoMinimoKg is < PesoMinimoMenorKg or > PesoMinimoMaiorKg || Core.Numeros.Arredondamento.Arred3(PesoMinimoKg) != PesoMinimoKg)
        {
            return "Peso mínimo da balança: de 0,001 a 1 kg, com até 3 casas.";
        }

        return null;
    }

    /// <summary>"Toledo P03 em COM3, 9600 8N1": a auditoria e as mensagens.</summary>
    public string Descricao => !Configurada
        ? "nenhuma"
        : string.Create(CultureInfo.InvariantCulture,
            $"{ProtocolosBalanca.De(Protocolo).Nome} em {Porta}, {Baud} {Bits}{Paridade switch { ParidadeSerial.Par => 'E', ParidadeSerial.Impar => 'O', _ => 'N' }}1, " +
            $"espera {TimeoutMs} ms, mínimo {PesoMinimoKg.ToString("0.000", CultureInfo.GetCultureInfo("pt-BR"))} kg");
}
