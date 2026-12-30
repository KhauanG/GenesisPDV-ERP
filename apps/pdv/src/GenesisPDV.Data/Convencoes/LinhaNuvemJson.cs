using System.Globalization;
using System.Text;
using System.Text.Json;

namespace GenesisPDV.Data.Convencoes;

/// <summary>
/// O caminho de volta do <c>ConversorLinha</c> do pull (F3-B68; SYNC 6.11): a linha gravada no espelho local (decimal em
/// INTEGER escalado, booleano 0/1, datas e UUID em TEXT, arrays e <c>jsonb</c> em TEXT JSON) de volta ao formato do
/// protocolo (SYNC 2.3), para a <c>alteracoes_adiadas</c> guardar a versão da sombra de uma linha preservada como se
/// tivesse descido pelo pull. Passada de novo pelo conversor do pull, dá o mesmo valor gravado (o
/// <c>LinhaNuvemJsonTests</c> confere a ida e a volta de cada tipo). Só as colunas do <see cref="EsquemaNuvem"/> que o
/// espelho tem, fora as geradas (o SQLite as calcula).
/// </summary>
public static class LinhaNuvemJson
{
    /// <summary>A linha (coluna → valor lido do SQLite) em JSON do protocolo.</summary>
    public static string Montar(TabelaEsquema tabela, IReadOnlyDictionary<string, object?> valores)
    {
        ArgumentNullException.ThrowIfNull(tabela);
        ArgumentNullException.ThrowIfNull(valores);
        using var fluxo = new MemoryStream();
        using (var escritor = new Utf8JsonWriter(fluxo))
        {
            escritor.WriteStartObject();
            foreach (var coluna in tabela.Colunas)
            {
                if (coluna.Gerada || !valores.TryGetValue(coluna.Nome, out var valor))
                {
                    continue;
                }

                escritor.WritePropertyName(coluna.Nome);
                Escrever(escritor, coluna, valor);
            }

            escritor.WriteEndObject();
        }

        return Encoding.UTF8.GetString(fluxo.ToArray());
    }

    /// <summary>Um valor do SQLite (<c>long</c>, <c>double</c>, <c>string</c>, <c>byte[]</c> ou nulo) no formato do protocolo.</summary>
    public static void Escrever(Utf8JsonWriter escritor, ColunaEsquema coluna, object? valor)
    {
        ArgumentNullException.ThrowIfNull(escritor);
        ArgumentNullException.ThrowIfNull(coluna);
        if (valor is null or DBNull)
        {
            escritor.WriteNullValue();
            return;
        }

        var tipo = coluna.TipoClr;
        if (tipo == typeof(decimal) && valor is long escalado)
        {
            // Decimal em texto, como a API manda (SYNC 2.3): a escala da coluna volta inteira.
            escritor.WriteStringValue(EscalaDecimal.DeInteiro(escalado, coluna.Escala ?? 0).ToString(CultureInfo.InvariantCulture));
            return;
        }

        if (tipo == typeof(bool) && valor is long logico)
        {
            escritor.WriteBooleanValue(logico != 0);
            return;
        }

        if ((tipo == typeof(short) || tipo == typeof(int) || tipo == typeof(long)) && valor is long inteiro)
        {
            escritor.WriteNumberValue(inteiro);
            return;
        }

        if (tipo == typeof(byte[]) && valor is byte[] bytes)
        {
            escritor.WriteStringValue(Convert.ToBase64String(bytes));
            return;
        }

        if (valor is string texto && (tipo == typeof(string[]) || tipo == typeof(short[]) || tipo == typeof(Guid[]) || coluna.TipoNuvem == "jsonb"))
        {
            // Arrays e `jsonb` ficam no espelho como o JSON que desceu: voltam crus (o conversor do pull guarda o texto bruto).
            escritor.WriteRawValue(texto, skipInputValidation: false);
            return;
        }

        switch (valor)
        {
            case string s:
                escritor.WriteStringValue(s);
                break;
            case long l:
                escritor.WriteNumberValue(l);
                break;
            case double d:
                escritor.WriteNumberValue(d);
                break;
            case byte[] b:
                escritor.WriteStringValue(Convert.ToBase64String(b));
                break;
            default:
                escritor.WriteStringValue(Convert.ToString(valor, CultureInfo.InvariantCulture));
                break;
        }
    }
}
