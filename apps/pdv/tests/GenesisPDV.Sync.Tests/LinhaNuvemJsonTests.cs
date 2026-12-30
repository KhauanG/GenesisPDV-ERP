using System.Globalization;
using System.Text.Json;
using System.Text.Json.Nodes;
using GenesisPDV.Data.Convencoes;
using GenesisPDV.Sync.Pull;
using Microsoft.Data.Sqlite;

namespace GenesisPDV.Sync.Tests;

/// <summary>
/// O caminho de volta do pull (<see cref="LinhaNuvemJson"/>, F3-B68): a linha gravada no espelho, montada de novo em JSON
/// do protocolo e passada outra vez pelo <see cref="ConversorLinha"/>, dá o mesmo valor gravado, em toda coluna de todo
/// tipo do <see cref="EsquemaNuvem"/>. É o que a troca da sombra guarda na <c>alteracoes_adiadas</c> de uma linha
/// preservada: se a volta mudasse um valor, a adiada entraria diferente da linha que a nuvem mandou.
/// </summary>
public sealed class LinhaNuvemJsonTests
{
    [Fact]
    public void Toda_coluna_do_esquema_volta_ao_protocolo_e_desce_de_novo_com_o_mesmo_valor()
    {
        var conferidas = new HashSet<string>();
        foreach (var tabela in EsquemaNuvem.Tabelas)
        {
            foreach (var nulos in new[] { false, true })
            {
                var protocolo = new JsonObject();
                foreach (var coluna in tabela.Colunas.Where(c => !c.Gerada))
                {
                    protocolo[coluna.Nome] = nulos && coluna.Nulo ? null : Exemplo(coluna);
                }

                var gravada = Gravar(tabela, protocolo);
                var volta = JsonDocument.Parse(LinhaNuvemJson.Montar(tabela, gravada)).RootElement;

                Assert.Equal(
                    tabela.Colunas.Where(c => !c.Gerada).Select(c => c.Nome).Order(StringComparer.Ordinal),
                    volta.EnumerateObject().Select(p => p.Name).Order(StringComparer.Ordinal));
                foreach (var coluna in tabela.Colunas.Where(c => !c.Gerada))
                {
                    var deNovo = ConversorLinha.Converter(coluna, volta.GetProperty(coluna.Nome));
                    Assert.True(Igual(gravada[coluna.Nome], deNovo),
                        $"{tabela.Nome}.{coluna.Nome} ({coluna.TipoNuvem}): gravado {Texto(gravada[coluna.Nome])}, de volta {Texto(deNovo)}");
                    conferidas.Add(coluna.TipoClr == typeof(string) && coluna.TipoNuvem == "jsonb" ? "jsonb" : coluna.TipoClr.Name);
                }
            }
        }

        // Todo tipo que o esquema usa passou pela ida e volta (um tipo novo no gerador cai aqui sem exemplo).
        Assert.Superset(
            new HashSet<string> { "Decimal", "Boolean", "Int16", "Int32", "Int64", "Guid", "Guid[]", "String[]", "Int16[]", "DateTimeOffset", "DateOnly", "TimeOnly", "Byte[]", "jsonb", "String" },
            conferidas);
    }

    [Fact]
    public void A_volta_le_o_valor_como_o_sqlite_devolve()
    {
        // A troca lê a linha do espelho pelo SqliteDataReader: inteiro como long, texto como string, BLOB como byte[].
        var tabela = EsquemaNuvem.Tabelas.First(t => t.Colunas.Any(c => c.TipoClr == typeof(decimal)) && t.Colunas.Any(c => c.TipoClr == typeof(bool)));
        var protocolo = new JsonObject();
        foreach (var coluna in tabela.Colunas.Where(c => !c.Gerada))
        {
            protocolo[coluna.Nome] = Exemplo(coluna);
        }

        var gravada = Gravar(tabela, protocolo);
        using var conexao = new SqliteConnection("Data Source=:memory:");
        conexao.Open();
        var colunas = tabela.Colunas.Where(c => !c.Gerada).ToList();
        using (var criar = conexao.CreateCommand())
        {
            criar.CommandText = $"create table t ({string.Join(", ", colunas.Select(c => $"\"{c.Nome}\""))})";
            criar.ExecuteNonQuery();
        }

        using (var inserir = conexao.CreateCommand())
        {
            inserir.CommandText = $"insert into t values ({string.Join(", ", colunas.Select((_, i) => $"$p{i}"))})";
            for (var i = 0; i < colunas.Count; i++)
            {
                inserir.Parameters.AddWithValue($"$p{i}", gravada[colunas[i].Nome] ?? DBNull.Value);
            }

            inserir.ExecuteNonQuery();
        }

        var lida = new Dictionary<string, object?>();
        using (var ler = conexao.CreateCommand())
        {
            ler.CommandText = "select * from t";
            using var leitor = ler.ExecuteReader();
            Assert.True(leitor.Read());
            for (var i = 0; i < leitor.FieldCount; i++)
            {
                lida[leitor.GetName(i)] = leitor.IsDBNull(i) ? null : leitor.GetValue(i);
            }
        }

        var volta = JsonDocument.Parse(LinhaNuvemJson.Montar(tabela, lida)).RootElement;
        foreach (var coluna in colunas)
        {
            Assert.True(Igual(gravada[coluna.Nome], ConversorLinha.Converter(coluna, volta.GetProperty(coluna.Nome))), $"{tabela.Nome}.{coluna.Nome}");
        }
    }

    private static Dictionary<string, object?> Gravar(TabelaEsquema tabela, JsonObject protocolo)
    {
        var elemento = JsonSerializer.SerializeToElement(protocolo);
        return tabela.Colunas.Where(c => !c.Gerada).ToDictionary(c => c.Nome, c => ConversorLinha.Converter(c, elemento.GetProperty(c.Nome)));
    }

    /// <summary>Um valor do protocolo (SYNC 2.3) para a coluna, com as casas da escala, sinal e acento onde couber.</summary>
    private static JsonNode Exemplo(ColunaEsquema coluna)
    {
        var tipo = coluna.TipoClr;
        if (tipo == typeof(decimal))
        {
            var escala = coluna.Escala ?? 0;
            return escala == 0 ? "-12" : "-12." + new string('7', escala - 1) + "1";
        }

        if (tipo == typeof(Guid))
        {
            return Guid.CreateVersion7().ToString("D");
        }

        if (tipo == typeof(DateTimeOffset))
        {
            return "2026-12-30T12:34:56.789Z";
        }

        if (tipo == typeof(DateOnly))
        {
            return "2026-12-30";
        }

        if (tipo == typeof(TimeOnly))
        {
            return "08:30:15";
        }

        if (tipo == typeof(bool))
        {
            return true;
        }

        if (tipo == typeof(short))
        {
            return (short)-123;
        }

        if (tipo == typeof(int))
        {
            return 1_234_567;
        }

        if (tipo == typeof(long))
        {
            return 9_007_199_254_740_000L;
        }

        if (tipo == typeof(string[]))
        {
            return new JsonArray("a", "ção", "");
        }

        if (tipo == typeof(short[]))
        {
            return new JsonArray(1, -2, 300);
        }

        if (tipo == typeof(Guid[]))
        {
            return new JsonArray(Guid.CreateVersion7().ToString("D"), Guid.CreateVersion7().ToString("D"));
        }

        if (tipo == typeof(byte[]))
        {
            return Convert.ToBase64String([0, 1, 2, 250, 255]);
        }

        if (coluna.TipoNuvem == "jsonb")
        {
            return JsonNode.Parse("""{"a":1,"b":[true,null,"ção"],"c":{"d":-1.5}}""")!;
        }

        return "Texto com acentuação e \"aspas\"";
    }

    private static bool Igual(object? a, object? b) => (a, b) switch
    {
        (null, null) => true,
        (byte[] x, byte[] y) => x.SequenceEqual(y),
        _ => Equals(a, b),
    };

    private static string Texto(object? valor) => valor switch
    {
        null => "null",
        byte[] b => Convert.ToBase64String(b),
        _ => Convert.ToString(valor, CultureInfo.InvariantCulture) ?? "",
    };
}
