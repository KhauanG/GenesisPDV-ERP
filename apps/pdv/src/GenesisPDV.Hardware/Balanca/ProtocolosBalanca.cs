using System.Globalization;
using System.Text;
using GenesisPDV.Core.Numeros;

namespace GenesisPDV.Hardware.Balanca;

/// <summary>
/// Uma variação do leitor comum (D129): o pedido de peso e os bytes que fecham a resposta. O conteúdo é lido sempre do
/// mesmo jeito (<see cref="ProtocolosBalanca.Interpretar"/>).
/// </summary>
/// <param name="Nome">Para a tela, a auditoria e as mensagens.</param>
/// <param name="Comando">O pedido de peso.</param>
/// <param name="Fins">Os bytes que fecham a resposta.</param>
/// <param name="MaximoDigitos">Quantos dígitos o peso sem separador pode ter (3 casas implícitas).</param>
/// <param name="MinimoDigitos">
/// Quantos dígitos o peso sem separador precisa ter: menos que isso é o pedaço de um quadro cortado (<c>34</c> do fim de
/// <c>01234</c>), fora do protocolo, e nunca um peso.
/// </param>
/// <param name="ExigeStx">
/// O quadro só vale a partir do STX (<c>02h</c>) desta resposta: o que fecha antes dele é o fim de um quadro cortado e é
/// pulado. Nas variantes sem a exigência, o STX é opcional.
/// </param>
public sealed record VarianteProtocolo(
    ProtocoloBalanca Protocolo, string Nome, byte[] Comando, byte[] Fins, int MaximoDigitos, int MinimoDigitos, bool ExigeStx);

/// <summary>
/// Os protocolos das balanças do caixa (PDV 6.5; F3-B22, D129) como variações de um leitor comum: todas recebem o ENQ
/// (<c>05h</c>) e respondem o peso em ASCII, com o STX (<c>02h</c>) antes (obrigatório na Toledo e na Filizola, que sempre o
/// mandam; opcional nas outras) e um fim de quadro depois.
/// <list type="bullet">
/// <item><b>Toledo P03</b> (linha Prix 3 e 4; o padrão, o mais comum no Brasil e o que muitas outras marcas emulam):
/// <c>STX</c> + 5 ou 6 dígitos com 3 casas implícitas + <c>ETX</c> (<c>01234</c> = 1,234 kg); <c>IIIII</c> = peso
/// instável, <c>NNNNN</c> = negativo, <c>SSSSS</c> = sobrecarga.</item>
/// <item><b>Filizola</b>: o mesmo quadro da Toledo.</item>
/// <item><b>Elgin DP</b> e <b>Urano</b>: o mesmo conteúdo, com o fim em <c>ETX</c> ou <c>CR</c>; aceitam o separador
/// decimal (<c>1,234</c>) e a unidade <c>kg</c> no fim.</item>
/// <item><b>ENQ genérico</b> (outras marcas): fim em <c>ETX</c>, <c>CR</c> ou <c>LF</c> e até 7 dígitos.</item>
/// </list>
/// A resposta que não segue o quadro (a velocidade, a paridade ou o protocolo errados) é falha de comunicação: o caixa cai
/// no peso digitado (PDV 10.7). O quadro cortado (a balança no modo de transmissão contínua, ou a resposta atrasada que
/// chega no meio da leitura) nunca vira peso: na Toledo e na Filizola o trecho antes do STX é pulado, e em todas o peso
/// sem separador pede pelo menos 5 dígitos e o com separador, um dígito antes dele (o pedaço é fora do protocolo).
/// Conferidos só com a porta simulada; a balança de verdade fica no roteiro manual
/// (<c>docs/implantacao/roteiro-balanca-serial.md</c>).
/// </summary>
public static class ProtocolosBalanca
{
    public const byte Stx = 0x02;
    public const byte Etx = 0x03;
    public const byte Enq = 0x05;
    public const byte Cr = 0x0D;
    public const byte Lf = 0x0A;

    /// <summary>A resposta maior que isto sem fim de quadro é lixo na linha (velocidade errada).</summary>
    public const int TamanhoMaximoResposta = 64;

    /// <summary>O peso sem separador tem pelo menos 5 dígitos (<c>00795</c>), como o quadro da Toledo.</summary>
    public const int MinimoDigitosPeso = 5;

    public static IReadOnlyList<VarianteProtocolo> Todas { get; } =
    [
        new(ProtocoloBalanca.ToledoP03, "Toledo P03", [Enq], [Etx], 6, MinimoDigitosPeso, ExigeStx: true),
        new(ProtocoloBalanca.Filizola, "Filizola", [Enq], [Etx], 6, MinimoDigitosPeso, ExigeStx: true),
        new(ProtocoloBalanca.Urano, "Urano", [Enq], [Etx, Cr], 6, MinimoDigitosPeso, ExigeStx: false),
        new(ProtocoloBalanca.Elgin, "Elgin DP", [Enq], [Etx, Cr], 6, MinimoDigitosPeso, ExigeStx: false),
        new(ProtocoloBalanca.Enq, "ENQ genérico", [Enq], [Etx, Cr, Lf], 7, MinimoDigitosPeso, ExigeStx: false),
    ];

    public static VarianteProtocolo De(ProtocoloBalanca protocolo) => Todas.First(v => v.Protocolo == protocolo);

    /// <summary>
    /// O conteúdo do primeiro quadro completo do que chegou (entre o último STX, ou o começo, e o fim de quadro), ou falso
    /// enquanto a resposta não fechou. Um fim de quadro sem nada antes (o <c>CR LF</c> que sobra da resposta anterior) é
    /// pulado; na variante que exige o STX, também o que fecha sem um STX antes (o fim de um quadro cortado).
    /// </summary>
    public static bool TentarQuadro(ReadOnlySpan<byte> recebido, VarianteProtocolo variante, out byte[] conteudo)
    {
        ArgumentNullException.ThrowIfNull(variante);
        // -1: ainda sem o STX que a variante exige (o que fechar antes dele não conta).
        var semInicio = variante.ExigeStx ? -1 : 0;
        var inicio = semInicio;
        for (var i = 0; i < recebido.Length; i++)
        {
            var b = recebido[i];
            if (b == Stx)
            {
                inicio = i + 1;
            }
            else if (variante.Fins.Contains(b))
            {
                if (inicio >= 0 && !Vazio(recebido[inicio..i]))
                {
                    conteudo = recebido[inicio..i].ToArray();
                    return true;
                }

                inicio = variante.ExigeStx ? semInicio : i + 1;
            }
        }

        conteudo = [];
        return false;
    }

    /// <summary>
    /// A leitura do conteúdo de um quadro: o número (sem separador, 3 casas implícitas; com vírgula ou ponto, como está),
    /// o sinal de menos (negativo) ou só uma letra repetida (<c>I</c> instável, <c>N</c> negativo, <c>S</c> sobrecarga).
    /// A unidade <c>kg</c> no fim e os espaços são ignorados.
    /// </summary>
    /// <exception cref="FalhaBalancaException">O conteúdo fora do protocolo.</exception>
    public static LeituraPeso Interpretar(ReadOnlySpan<byte> conteudo, VarianteProtocolo variante)
    {
        ArgumentNullException.ThrowIfNull(variante);
        var texto = Encoding.ASCII.GetString(conteudo).Trim().Trim('\0').Trim();
        if (texto.EndsWith("kg", StringComparison.OrdinalIgnoreCase))
        {
            texto = texto[..^2].TrimEnd();
        }

        texto = texto.Replace(" ", string.Empty, StringComparison.Ordinal);
        var resto = new string([.. texto.Where(c => !char.IsAsciiDigit(c) && c is not (',' or '.' or '-' or '+'))]);
        if (resto.Length > 0)
        {
            return resto.Distinct().Count() != 1 || resto.Length != texto.Length
                ? throw Ilegivel(variante, texto)
                : resto[0] switch
                {
                    'I' => new LeituraPeso(0m, false),
                    'N' => new LeituraPeso(0m, false) { Negativo = true },
                    'S' => new LeituraPeso(0m, false) { Sobrecarga = true },
                    _ => throw Ilegivel(variante, texto),
                };
        }

        var negativo = texto.StartsWith('-');
        var numero = texto.TrimStart('-', '+');
        var digitos = numero.Count(char.IsAsciiDigit);
        var separadores = numero.Count(c => c is ',' or '.');
        if (digitos == 0 || separadores > 1 || numero.IndexOfAny(['-', '+']) >= 0)
        {
            throw Ilegivel(variante, texto);
        }

        decimal peso;
        if (separadores == 0)
        {
            // Menos dígitos que o quadro do protocolo é o pedaço de um quadro cortado, nunca um peso.
            if (digitos > variante.MaximoDigitos || digitos < variante.MinimoDigitos)
            {
                throw Ilegivel(variante, texto);
            }

            peso = decimal.Parse(numero, NumberStyles.None, CultureInfo.InvariantCulture) / 1000m;
        }
        else
        {
            // O separador entre dígitos (",234" é o pedaço de "1,234"), com até 3 casas.
            var separador = numero.IndexOfAny([',', '.']);
            if (digitos > 7 || separador == 0 || numero.Length - separador - 1 is < 1 or > 3
                || !decimal.TryParse(numero.Replace(',', '.'), NumberStyles.AllowDecimalPoint, CultureInfo.InvariantCulture, out peso))
            {
                throw Ilegivel(variante, texto);
            }
        }

        peso = Arredondamento.Arred3(peso);
        return negativo && peso > 0m
            ? new LeituraPeso(-peso, false) { Negativo = true }
            : new LeituraPeso(peso, true);
    }

    private static bool Vazio(ReadOnlySpan<byte> trecho)
    {
        foreach (var b in trecho)
        {
            if (b is not (0x20 or 0x00 or Cr or Lf or Etx))
            {
                return false;
            }
        }

        return true;
    }

    private static FalhaBalancaException Ilegivel(VarianteProtocolo variante, string texto) =>
        new($"A balança respondeu fora do protocolo {variante.Nome} (\"{Visivel(texto)}\"): confira o modelo, o protocolo, a velocidade e a paridade.");

    /// <summary>Só o que se pode mostrar na tela (até 20 caracteres imprimíveis).</summary>
    private static string Visivel(string texto) =>
        new([.. texto.Where(c => c is >= ' ' and <= '~').Take(20)]);
}
