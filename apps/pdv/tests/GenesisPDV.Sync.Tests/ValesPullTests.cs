using System.Text.Json;
using System.Text.Json.Nodes;
using GenesisPDV.Core.Vales;
using GenesisPDV.Data.Convencoes;
using GenesisPDV.Sync.Protocolo;

namespace GenesisPDV.Sync.Tests;

/// <summary>
/// A linha adiada do vale no pull (F3-B46; MD 4.4.12; SYNC 6.10): a linha de <c>vales</c> que chega enquanto um evento
/// do caixa sobre o vale ainda está pendente não sobrescreve o espelho (o saldo do caixa já conta o movimento); fica em
/// <c>alteracoes_adiadas</c>, a versão mais nova vence, e entra na página seguinte depois que o evento se resolve.
/// </summary>
public sealed class ValesPullTests
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static RespostaPull Pagina(long novoCursor, params (long Versao, JsonObject Linha)[] linhas) =>
        new("pessoas", 0, novoCursor, TemMais: false, CursorTeto: novoCursor, "2026-12-26T12:00:00.000Z",
            [.. linhas.Select(l => new AlteracaoPull("vales", l.Versao, JsonSerializer.SerializeToElement(l.Linha)))]);

    private static JsonObject Vale(string id, string saldo) => new()
    {
        ["id"] = id,
        ["codigo"] = CodigoVale.MontarVale(1, 1, 41),
        ["tipo"] = "vale_troca",
        ["pessoa_id"] = null,
        ["loja_emissao_id"] = "01a187c0-0000-7000-8000-0000000000a1",
        ["terminal_emissao_id"] = null,
        ["valor_original"] = "50.00",
        ["saldo"] = saldo,
        ["validade"] = "2027-02-24",
        ["status"] = "ativo",
        ["origem_tipo"] = "manual",
        ["origem_id"] = null,
        ["conferencia_hash"] = null,
        ["emitido_em"] = "2026-12-20T12:00:00.000Z",
        ["emitido_por_id"] = "01a187c0-0000-7000-8000-0000000000a2",
        ["cancelado_em"] = null,
        ["cancelado_por_id"] = null,
        ["motivo_cancelamento"] = null,
        ["criado_em"] = "2026-12-20T12:00:00.000Z",
        ["atualizado_em"] = "2026-12-26T12:00:00.000Z",
        ["excluido_em"] = null,
    };

    [Fact]
    public async Task Linha_do_vale_com_evento_pendente_fica_adiada_e_entra_depois_que_o_evento_se_resolve()
    {
        using var amb = await AmbienteSync.CriarAsync();
        var vale = Guid.CreateVersion7().ToString("D");
        await amb.Aplicador.AplicarAsync(Pagina(10, (10, Vale(vale, "50.00"))), ct: Ct);

        // O caixa usou 20,00 do vale: o venda.finalizada v3 ainda não subiu.
        var evento = Guid.CreateVersion7().ToString("D");
        var agora = DataHoraUtcTexto.Formatar(amb.Relogio.Agora);
        Executar(amb, "insert into eventos_saida (id, sequencia_terminal, tipo, versao_schema, agregado_tipo, agregado_id, ocorrido_em, criado_em, "
            + $"payload, payload_sha256, status, tentativas, dependencias) values ('{evento}', 1, 'venda.finalizada', 3, 'venda', '{Guid.NewGuid():D}', "
            + $"'{agora}', '{agora}', '{{}}', '{new string('0', 64)}', 'pendente', 0, '[]')");
        Executar(amb, "insert into movimentos_vale (id, vale_id, tipo, valor, ocorrido_em, evento_id, criado_em, atualizado_em, versao) values "
            + $"('{Guid.CreateVersion7():D}', '{vale}', 'utilizacao', -2000, '{agora}', '{evento}', '{agora}', '{agora}', 0)");

        // Duas linhas novas do vale (outra loja mexeu nele): ficam adiadas, só a mais nova, e o espelho não muda.
        await amb.Aplicador.AplicarAsync(Pagina(12, (11, Vale(vale, "45.00")), (12, Vale(vale, "40.00"))), ct: Ct);
        Assert.Equal(5000L, amb.Escalar($"select saldo from vales where id = '{vale}'"));
        Assert.Equal(12L, amb.Escalar($"select versao from alteracoes_adiadas where tabela = 'vales' and registro_id = '{vale}'"));
        Assert.Equal(12L, amb.Escalar("select cursor from estado_sincronizacao where fluxo = 'pessoas'"));

        // Uma página qualquer com o evento ainda pendente: continua adiada.
        await amb.Aplicador.AplicarAsync(Pagina(13), ct: Ct);
        Assert.Equal(1L, amb.Contar("alteracoes_adiadas"));

        // O evento confirmou: a próxima página aplica a linha adiada e a apaga.
        Executar(amb, $"update eventos_saida set status = 'confirmado', versao_nuvem = 13, versao_nuvem_fim = 13 where id = '{evento}'");
        await amb.Aplicador.AplicarAsync(Pagina(14), ct: Ct);
        Assert.Equal((4000L, 12L), ((long)amb.Escalar($"select saldo from vales where id = '{vale}'")!, (long)amb.Escalar($"select versao from vales where id = '{vale}'")!));
        Assert.Equal(0L, amb.Contar("alteracoes_adiadas"));
    }

    [Fact]
    public async Task Evento_rejeitado_segura_a_linha_e_o_descartado_no_erp_libera()
    {
        using var amb = await AmbienteSync.CriarAsync();
        var vale = Guid.CreateVersion7().ToString("D");
        await amb.Aplicador.AplicarAsync(Pagina(10, (10, Vale(vale, "50.00"))), ct: Ct);
        var agora = DataHoraUtcTexto.Formatar(amb.Relogio.Agora);
        var evento = Guid.CreateVersion7().ToString("D");
        // Um evento do próprio vale (agregado = o vale), rejeitado: o ERP ainda pode reprocessar.
        Executar(amb, "insert into eventos_saida (id, sequencia_terminal, tipo, versao_schema, agregado_tipo, agregado_id, ocorrido_em, criado_em, "
            + $"payload, payload_sha256, status, tentativas, dependencias, resultado) values ('{evento}', 1, 'vale.utilizado', 1, 'vale', '{vale}', "
            + $"'{agora}', '{agora}', '{{}}', '{new string('0', 64)}', 'rejeitado', 0, '[]', '{{\"codigo\":\"X\"}}')");

        await amb.Aplicador.AplicarAsync(Pagina(11, (11, Vale(vale, "30.00"))), ct: Ct);
        Assert.Equal(5000L, amb.Escalar($"select saldo from vales where id = '{vale}'"));

        Executar(amb, $"update eventos_saida set resultado = '{{\"descartado\":true}}' where id = '{evento}'");
        await amb.Aplicador.AplicarAsync(Pagina(12), ct: Ct);
        Assert.Equal(3000L, amb.Escalar($"select saldo from vales where id = '{vale}'"));
        Assert.Equal(0L, amb.Contar("alteracoes_adiadas"));
    }

    private static void Executar(AmbienteSync amb, string sql)
    {
        using var conexao = new Microsoft.Data.Sqlite.SqliteConnection(amb.Fabrica.StringConexao);
        conexao.Open();
        using var cmd = conexao.CreateCommand();
        cmd.CommandText = sql;
        cmd.ExecuteNonQuery();
    }
}
