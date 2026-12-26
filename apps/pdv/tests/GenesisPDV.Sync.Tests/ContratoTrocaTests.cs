using System.Globalization;
using System.Text.Json.Nodes;
using GenesisPDV.Core.Vendas;
using GenesisPDV.Data.Entidades;
using GenesisPDV.Sync.Eventos;
using GenesisPDV.Sync.Protocolo;

namespace GenesisPDV.Sync.Tests;

/// <summary>
/// O <c>troca.registrada</c> v1 que o caixa grava (F3-B47; SYNC 9.3): a <see cref="FabricaEventosTroca"/>, das linhas que o
/// <c>RepositorioCaixa.RegistrarTrocaAsync</c> monta, gera exatamente as três fixtures compartilhadas (vale-troca, troca
/// imediata e dinheiro), com o mesmo hash do JCS; o saldo do vale sai igual ao valor (a linha local fica com 0 até o pull);
/// a dependência é a sessão (e a pessoa local), e a venda nova da troca imediata depende da troca.
/// </summary>
public class ContratoTrocaTests
{
    private static Guid G(JsonNode? no) => Guid.Parse(no!.GetValue<string>());

    private static Guid? GN(JsonNode? no) => no is null ? null : Guid.Parse(no.GetValue<string>());

    private static decimal D(JsonNode? no) => decimal.Parse(no!.GetValue<string>(), CultureInfo.InvariantCulture);

    private static DateTimeOffset H(JsonNode? no) => DateTimeOffset.Parse(no!.GetValue<string>(), CultureInfo.InvariantCulture);

    private static string? S(JsonNode? no) => no?.GetValue<string>();

    /// <summary>As linhas locais a partir da fixture (o mesmo que o repositório grava).</summary>
    private static EventoParaOutbox Gerar(string arquivo, Guid eventoId, bool clienteLocal = false)
    {
        var f = JsonNode.Parse(Fixtures.Sync(arquivo))!;
        var t = f["trocas"]!;
        var troca = new TrocaRegistro
        {
            Id = G(t["id"]),
            LojaId = G(t["loja_id"]),
            CaixaId = G(t["caixa_id"]),
            TerminalId = GN(t["terminal_id"]),
            SessaoCaixaId = GN(t["sessao_caixa_id"]),
            NumeroCaixa = t["numero_caixa"]!.GetValue<short>(),
            VendaOrigemId = GN(t["venda_origem_id"]),
            SemVendaOrigem = t["sem_venda_origem"]!.GetValue<bool>(),
            ClienteId = GN(t["cliente_id"]),
            OperadorId = G(t["operador_id"]),
            AutorizadoPorId = GN(t["autorizado_por_id"]),
            Motivo = S(t["motivo"])!,
            Resolucao = S(t["resolucao"])!,
            ValorTotal = D(t["valor_total"]),
            ValeId = GN(t["vale_id"]),
            MovimentoCaixaId = GN(t["movimento_caixa_id"]),
            OcorridaEm = H(t["ocorrida_em"]),
        };
        var itens = f["itens_troca"]!.AsArray().Select(i => new ItemTrocaRegistro
        {
            Id = G(i!["id"]),
            TrocaId = G(i["troca_id"]),
            Sequencia = i["sequencia"]!.GetValue<int>(),
            ItemVendaOrigemId = GN(i["item_venda_origem_id"]),
            ProdutoId = G(i["produto_id"]),
            VariacaoId = GN(i["variacao_id"]),
            LoteId = GN(i["lote_id"]),
            Quantidade = D(i["quantidade"]),
            ValorUnitario = D(i["valor_unitario"]),
            ValorTotal = D(i["valor_total"]),
            Destino = S(i["destino"])!,
            Motivo = S(i["motivo"]),
        }).Reverse().ToList();
        var v = f["vales"]!.AsArray().SingleOrDefault();
        var vale = v is null ? null : new ValeRegistro
        {
            Id = G(v["id"]),
            Codigo = S(v["codigo"])!,
            Tipo = S(v["tipo"])!,
            PessoaId = GN(v["pessoa_id"]),
            LojaEmissaoId = G(v["loja_emissao_id"]),
            TerminalEmissaoId = GN(v["terminal_emissao_id"]),
            ValorOriginal = D(v["valor_original"]),
            Saldo = 0m,
            Validade = DateOnly.Parse(S(v["validade"])!, CultureInfo.InvariantCulture),
            Status = S(v["status"])!,
            OrigemTipo = S(v["origem_tipo"])!,
            OrigemId = GN(v["origem_id"]),
            ConferenciaHash = S(v["conferencia_hash"]),
            EmitidoEm = H(v["emitido_em"]),
            EmitidoPorId = G(v["emitido_por_id"]),
            CriadoLocalmente = true,
        };
        var e = f["movimentos_vale"]!.AsArray().SingleOrDefault();
        var emissao = e is null ? null : new MovimentoValeRegistro
        {
            Id = G(e["id"]),
            ValeId = G(e["vale_id"]),
            Tipo = S(e["tipo"])!,
            Valor = D(e["valor"]),
            VendaId = GN(e["venda_id"]),
            PagamentoVendaId = GN(e["pagamento_venda_id"]),
            TrocaId = GN(e["troca_id"]),
            TerminalId = GN(e["terminal_id"]),
            UsuarioId = GN(e["usuario_id"]),
            OcorridoEm = H(e["ocorrido_em"]),
        };
        var m = f["movimentos_caixa"]!.AsArray().SingleOrDefault();
        var movimento = m is null ? null : new MovimentoCaixaRegistro
        {
            Id = G(m["id"]),
            SessaoCaixaId = G(m["sessao_caixa_id"]),
            LojaId = G(m["loja_id"]),
            CaixaId = G(m["caixa_id"]),
            NumeroCaixa = m["numero_caixa"]!.GetValue<short>(),
            TerminalId = G(m["terminal_id"]),
            Tipo = S(m["tipo"])!,
            FormaPagamentoId = GN(m["forma_pagamento_id"]),
            Valor = D(m["valor"]),
            OperadorId = G(m["operador_id"]),
            Observacao = S(m["observacao"]),
            OcorridoEm = H(m["ocorrido_em"]),
            AutorizadoPorId = GN(m["autorizado_por_id"]),
            TrocaId = GN(m["troca_id"]),
        };
        return FabricaEventosTroca.TrocaRegistrada(troca, itens, vale, emissao, movimento, eventoId, clienteLocal);
    }

    [Theory]
    [InlineData("troca.registrada.payload.json")]
    [InlineData("troca.registrada.troca_imediata.payload.json")]
    [InlineData("troca.registrada.dinheiro.payload.json")]
    public void Gera_a_fixture_compartilhada_com_o_mesmo_hash(string arquivo)
    {
        var eventoId = Guid.CreateVersion7();
        var evento = Gerar(arquivo, eventoId);
        var esperado = JsonNode.Parse(Fixtures.Sync(arquivo))!;
        Assert.True(JsonNode.DeepEquals(esperado, JsonNode.Parse(evento.Payload)), $"{arquivo}: payload diferente da fixture.\nobtido: {evento.Payload}");
        Assert.Equal(Jcs.Sha256Hex(Jcs.Serializar(esperado)), evento.PayloadSha256);
        var sessao = G(esperado["trocas"]!["sessao_caixa_id"]);
        Assert.Equal((FabricaEventosTroca.Tipo, 1, "troca", G(esperado["trocas"]!["id"]), eventoId, (Guid?)sessao),
            (evento.Tipo, evento.VersaoSchema, evento.AgregadoTipo, evento.AgregadoId, evento.Id, evento.SessaoCaixaId));
        Assert.Equal([DependenciaOutbox.Sessao(sessao)], evento.Dependencias);
    }

    [Fact]
    public void Venda_nova_da_troca_imediata_depende_da_troca()
    {
        var troca = Guid.CreateVersion7();
        Assert.Equal(new DependenciaOutbox("troca", troca), FabricaEventosTroca.Dependencia(troca));
    }
}
