using System.Text.Json;
using System.Text.Json.Nodes;
using GenesisPDV.Data.Convencoes;
using GenesisPDV.Sync.Protocolo;

namespace GenesisPDV.Sync.Tests;

/// <summary>
/// A linha adiada do orçamento no pull (F3-B63; MD 4.4.12; SYNC 6.10): o <c>orcamento.convertido</c> do caixa ainda a
/// subir segura a linha de <c>orcamentos</c> e as de <c>itens_orcamento</c> que descem pelo <c>operacao</c> (a nuvem ainda
/// o tem aberto): a conversão local não se desfaz, e as linhas entram depois que o evento se resolve. O mesmo vale para o
/// <c>orcamento.criado_no_caixa</c> (F3-B73): a linha local do orçamento salvo no caixa (versão 0, criada localmente, o
/// número pendente) só é trocada pela da nuvem depois da confirmação.
/// </summary>
public sealed class OrcamentosPullTests
{
    private const string Loja = "01a187c0-0000-7000-8000-0000000000a1";

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static RespostaPull Pagina(long novoCursor, params (string Tabela, long Versao, JsonObject Linha)[] linhas) =>
        new("operacao", 0, novoCursor, TemMais: false, CursorTeto: novoCursor, "2026-12-28T12:00:00.000Z",
            [.. linhas.Select(l => new AlteracaoPull(l.Tabela, l.Versao, JsonSerializer.SerializeToElement(l.Linha)))]);

    internal static JsonObject Orcamento(string id, string status, string descricaoObservacao) => new()
    {
        ["id"] = id,
        ["criado_em"] = "2026-12-27T12:00:00.000Z",
        ["atualizado_em"] = "2026-12-28T12:00:00.000Z",
        ["excluido_em"] = null,
        ["criado_por_id"] = null,
        ["atualizado_por_id"] = null,
        ["codigo"] = 321,
        ["loja_id"] = Loja,
        ["pessoa_id"] = null,
        ["nome"] = "CLIENTE DE TESTE",
        ["email"] = null,
        ["telefone"] = null,
        ["data"] = "2026-12-27",
        ["dias_validade"] = 7,
        ["valido_ate"] = "2027-01-03",
        ["ativo"] = true,
        ["status"] = status,
        ["respondido"] = "nao",
        ["respondido_em"] = null,
        ["resposta_observacao"] = null,
        ["vendedor_id"] = null,
        ["desconto_tipo"] = null,
        ["desconto_valor"] = "0.00",
        ["desconto_pct"] = null,
        ["subtotal_bruto"] = "10.00",
        ["total"] = "10.00",
        ["condicoes_pagamento"] = null,
        ["observacoes"] = descricaoObservacao,
        ["origem"] = "erp",
        ["origem_terminal_id"] = null,
        ["venda_id"] = null,
        ["convertido_em"] = null,
        ["reservado_terminal_id"] = null,
        ["reservado_ate"] = null,
    };

    internal static JsonObject Item(string id, string orcamentoId, string quantidade) => new()
    {
        ["id"] = id,
        ["criado_em"] = "2026-12-27T12:00:00.000Z",
        ["atualizado_em"] = "2026-12-28T12:00:00.000Z",
        ["excluido_em"] = null,
        ["orcamento_id"] = orcamentoId,
        ["sequencia"] = 1,
        ["produto_id"] = "01a187c0-0000-7000-8000-0000000000b1",
        ["variacao_id"] = null,
        ["descricao"] = "PRODUTO DE TESTE",
        ["unidade"] = "UN",
        ["quantidade"] = quantidade,
        ["preco_unitario"] = "5.0000",
        ["desconto_item"] = "0.00",
        ["valor_total"] = "10.00",
        ["observacao"] = null,
    };

    [Fact]
    public async Task Linhas_do_orcamento_com_a_conversao_pendente_ficam_adiadas_e_entram_depois()
    {
        using var amb = await AmbienteSync.CriarAsync();
        var orcamento = Guid.CreateVersion7().ToString("D");
        var item = Guid.CreateVersion7().ToString("D");
        await amb.Aplicador.AplicarAsync(Pagina(10, ("orcamentos", 10, Orcamento(orcamento, "aberto", "v10")), ("itens_orcamento", 10, Item(item, orcamento, "2.000"))), ct: Ct);

        // O caixa converteu o orçamento (a venda finalizada e o orcamento.convertido no mesmo commit; o espelho já marcado).
        var evento = Guid.CreateVersion7().ToString("D");
        var agora = DataHoraUtcTexto.Formatar(amb.Relogio.Agora);
        Executar(amb, "insert into eventos_saida (id, sequencia_terminal, tipo, versao_schema, agregado_tipo, agregado_id, ocorrido_em, criado_em, "
            + $"payload, payload_sha256, status, tentativas, dependencias) values ('{evento}', 1, 'orcamento.convertido', 1, 'orcamento', '{orcamento}', "
            + $"'{agora}', '{agora}', '{{}}', '{new string('0', 64)}', 'pendente', 0, '[]')");
        Executar(amb, $"update orcamentos set status = 'convertido', convertido_em = '{agora}' where id = '{orcamento}'");

        // A nuvem ainda o tem aberto (o ERP mexeu na observação e no item): as duas linhas esperam; o espelho não muda.
        await amb.Aplicador.AplicarAsync(Pagina(12, ("orcamentos", 11, Orcamento(orcamento, "aberto", "v11")), ("itens_orcamento", 12, Item(item, orcamento, "3.000"))), ct: Ct);
        Assert.Equal("convertido", amb.Escalar($"select status from orcamentos where id = '{orcamento}'"));
        Assert.Equal(2000L, amb.Escalar($"select quantidade from itens_orcamento where id = '{item}'"));
        Assert.Equal(2L, amb.Contar("alteracoes_adiadas"));

        // Outro orçamento, sem evento pendente, entra direto.
        var outro = Guid.CreateVersion7().ToString("D");
        await amb.Aplicador.AplicarAsync(Pagina(13, ("orcamentos", 13, Orcamento(outro, "aberto", "v13"))), ct: Ct);
        Assert.Equal(1L, amb.Escalar($"select count(*) from orcamentos where id = '{outro}'"));
        Assert.Equal(2L, amb.Contar("alteracoes_adiadas"));

        // A conversão confirmou: a próxima página aplica as adiadas e as apaga.
        Executar(amb, $"update eventos_saida set status = 'confirmado', versao_nuvem = 14, versao_nuvem_fim = 14 where id = '{evento}'");
        await amb.Aplicador.AplicarAsync(Pagina(14), ct: Ct);
        Assert.Equal("v11", amb.Escalar($"select observacoes from orcamentos where id = '{orcamento}'"));
        Assert.Equal(3000L, amb.Escalar($"select quantidade from itens_orcamento where id = '{item}'"));
        Assert.Equal(0L, amb.Contar("alteracoes_adiadas"));
    }

    [Fact]
    public async Task Orcamento_salvo_no_caixa_com_o_evento_pendente_espera_a_confirmacao()
    {
        using var amb = await AmbienteSync.CriarAsync();
        var id = Guid.CreateVersion7();
        var orcamento = id.ToString("D");
        var item = Guid.CreateVersion7();
        var agora = amb.Relogio.Agora;
        await using (var db = amb.Fabrica.CreateDbContext())
        {
            // A linha local do "Salvar como orçamento" (MD 4.2): versão 0, criada localmente, o número pendente (0).
            db.Set<Data.Entidades.OrcamentoRegistro>().Add(new Data.Entidades.OrcamentoRegistro
            {
                Id = id,
                Codigo = 0,
                LojaId = Guid.Parse(Loja),
                Nome = "CLIENTE DE TESTE",
                Data = new DateOnly(2026, 12, 27),
                DiasValidade = 7,
                SubtotalBruto = 10m,
                Total = 10m,
                Origem = "pdv",
                CriadoEm = agora,
                AtualizadoEm = agora,
                Versao = 0,
                CriadoLocalmente = true,
            });
            db.Set<Data.Entidades.ItemOrcamentoRegistro>().Add(new Data.Entidades.ItemOrcamentoRegistro
            {
                Id = item,
                OrcamentoId = id,
                Sequencia = 1,
                ProdutoId = Guid.Parse("01a187c0-0000-7000-8000-0000000000b1"),
                Descricao = "PRODUTO DE TESTE",
                Unidade = "UN",
                Quantidade = 2m,
                PrecoUnitario = 5m,
                ValorTotal = 10m,
                CriadoEm = agora,
                AtualizadoEm = agora,
                Versao = 0,
                CriadoLocalmente = true,
            });
            await db.SaveChangesAsync(Ct);
        }

        var evento = Guid.CreateVersion7().ToString("D");
        var texto = DataHoraUtcTexto.Formatar(agora);
        Executar(amb, "insert into eventos_saida (id, sequencia_terminal, tipo, versao_schema, agregado_tipo, agregado_id, ocorrido_em, criado_em, "
            + $"payload, payload_sha256, status, tentativas, dependencias) values ('{evento}', 1, 'orcamento.criado_no_caixa', 1, 'orcamento', '{orcamento}', "
            + $"'{texto}', '{texto}', '{{}}', '{new string('0', 64)}', 'enviando', 1, '[]')");

        // A nuvem aplicou e o operacao desce o orçamento antes de o resultado do evento voltar: a linha espera.
        var daNuvem = Orcamento(orcamento, "aberto", "da nuvem");
        daNuvem["origem"] = "pdv";
        await amb.Aplicador.AplicarAsync(Pagina(10, ("orcamentos", 10, daNuvem), ("itens_orcamento", 10, Item(item.ToString("D"), orcamento, "2.000"))), ct: Ct);
        Assert.Equal((0L, 0L, 1L), ((long)amb.Escalar($"select codigo from orcamentos where id = '{orcamento}'")!,
            (long)amb.Escalar($"select versao from orcamentos where id = '{orcamento}'")!, (long)amb.Escalar($"select criado_localmente from orcamentos where id = '{orcamento}'")!));
        Assert.Equal(2L, amb.Contar("alteracoes_adiadas"));

        // Confirmado: a linha da nuvem (o número 321) troca a local.
        Executar(amb, $"update eventos_saida set status = 'confirmado', resultado = '{{\"codigo\":321}}', versao_nuvem = 10, versao_nuvem_fim = 10 where id = '{evento}'");
        await amb.Aplicador.AplicarAsync(Pagina(11), ct: Ct);
        Assert.Equal(321L, amb.Escalar($"select codigo from orcamentos where id = '{orcamento}'"));
        Assert.Equal(10L, amb.Escalar($"select versao from orcamentos where id = '{orcamento}'"));
        Assert.Equal(0L, amb.Escalar($"select criado_localmente from orcamentos where id = '{orcamento}'"));
        Assert.Equal(1L, amb.Escalar($"select count(*) from itens_orcamento where orcamento_id = '{orcamento}'"));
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
