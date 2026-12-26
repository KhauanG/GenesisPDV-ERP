using System.Globalization;
using System.Text.Json.Nodes;
using GenesisPDV.Core.Vales;
using GenesisPDV.Core.Vendas;
using GenesisPDV.Data.Entidades;
using GenesisPDV.Sync.Eventos;
using GenesisPDV.Sync.Protocolo;

namespace GenesisPDV.Sync.Tests;

/// <summary>
/// Os <c>vale.*</c> v1 que o caixa grava nas operações avulsas do F11 › C (F3-B48; SYNC 9.17): a
/// <see cref="FabricaEventosVale"/>, das linhas que o <c>RepositorioCaixa</c> monta, gera exatamente as fixtures
/// compartilhadas (<c>vale.emitido</c>, <c>vale.utilizado</c> e <c>vale.cancelado</c>), com o mesmo hash do JCS; o
/// agregado é o vale; as dependências, a sessão (a emissão e o resgate) e o vale (o resgate e o cancelamento). As
/// fábricas recusam a linha fora do contrato (a emissão de outra origem, o resgate com troca, o cancelamento sem o motivo).
/// </summary>
public class ContratoValeTests
{
    private static readonly Guid Sessao = Guid.Parse("01a18755-98a1-7472-96da-1dac72ff5d2a");

    private static Guid G(JsonNode? no) => Guid.Parse(no!.GetValue<string>());

    private static Guid? GN(JsonNode? no) => no is null ? null : Guid.Parse(no.GetValue<string>());

    private static decimal D(JsonNode? no) => decimal.Parse(no!.GetValue<string>(), CultureInfo.InvariantCulture);

    private static DateTimeOffset H(JsonNode? no) => DateTimeOffset.Parse(no!.GetValue<string>(), CultureInfo.InvariantCulture);

    private static string? S(JsonNode? no) => no?.GetValue<string>();

    private static JsonNode Fixture(string arquivo) => JsonNode.Parse(Fixtures.Sync(arquivo))!;

    private static MovimentoValeRegistro Movimento(JsonNode e) => new()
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

    private static ValeRegistro ValeEmitido(JsonNode v) => new()
    {
        Id = G(v["id"]),
        Codigo = S(v["codigo"])!,
        Tipo = S(v["tipo"])!,
        PessoaId = GN(v["pessoa_id"]),
        LojaEmissaoId = G(v["loja_emissao_id"]),
        TerminalEmissaoId = GN(v["terminal_emissao_id"]),
        ValorOriginal = D(v["valor_original"]),
        // A linha local fica com 0 até o pull (MD 4.5): o evento leva o saldo igual ao valor.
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

    private static void ConferirFixture(string arquivo, EventoParaOutbox evento)
    {
        var esperado = Fixture(arquivo);
        Assert.True(JsonNode.DeepEquals(esperado, JsonNode.Parse(evento.Payload)), $"{arquivo}: payload diferente da fixture.\nobtido: {evento.Payload}");
        Assert.Equal(Jcs.Sha256Hex(Jcs.Serializar(esperado)), evento.PayloadSha256);
    }

    [Fact]
    public void Vale_emitido_gera_a_fixture_com_a_sessao_e_a_pessoa_local()
    {
        var f = Fixture("vale.emitido.payload.json");
        var vale = ValeEmitido(f["vales"]![0]!);
        var emissao = Movimento(f["movimentos_vale"]![0]!);
        var eventoId = Guid.CreateVersion7();

        var evento = FabricaEventosVale.ValeEmitido(vale, emissao, Sessao, eventoId);

        ConferirFixture("vale.emitido.payload.json", evento);
        Assert.Equal(("vale.emitido", 1, "vale", vale.Id, eventoId, (Guid?)Sessao, (Guid?)vale.EmitidoPorId),
            (evento.Tipo, evento.VersaoSchema, evento.AgregadoTipo, evento.AgregadoId, evento.Id, evento.SessaoCaixaId, evento.UsuarioId));
        Assert.Equal([DependenciaOutbox.Sessao(Sessao)], evento.Dependencias);

        // Com o cliente do cadastro rápido deste caixa, depende também da pessoa (SYNC 8.5).
        var pessoa = Guid.CreateVersion7();
        var comCliente = FabricaEventosVale.ValeEmitido(vale.Clone(pessoa), emissao, Sessao, eventoId, clienteLocal: true);
        Assert.Equal([DependenciaOutbox.Sessao(Sessao), DependenciaOutbox.Pessoa(pessoa)], comCliente.Dependencias);
    }

    [Fact]
    public void Vale_utilizado_gera_a_fixture_e_depende_da_sessao_do_vale_e_da_troca_a_caminho()
    {
        var f = Fixture("vale.utilizado.payload.json");
        var utilizacao = Movimento(f["movimentos_vale"]![0]!);
        var m = f["movimentos_caixa"]![0]!;
        var movimento = new MovimentoCaixaRegistro
        {
            Id = G(m["id"]),
            SessaoCaixaId = G(m["sessao_caixa_id"]),
            LojaId = G(m["loja_id"]),
            CaixaId = G(m["caixa_id"]),
            NumeroCaixa = m["numero_caixa"]!.GetValue<short>(),
            TerminalId = G(m["terminal_id"]),
            Tipo = S(m["tipo"])!,
            Valor = D(m["valor"]),
            OperadorId = G(m["operador_id"]),
            Observacao = S(m["observacao"]),
            OcorridoEm = H(m["ocorrido_em"]),
            AutorizadoPorId = GN(m["autorizado_por_id"]),
        };
        var eventoId = Guid.CreateVersion7();

        var evento = FabricaEventosVale.ValeUtilizado(utilizacao, movimento, D(f["saldo_local_antes"]), eventoId);

        ConferirFixture("vale.utilizado.payload.json", evento);
        Assert.Equal(("vale.utilizado", "vale", utilizacao.ValeId, (Guid?)Sessao), (evento.Tipo, evento.AgregadoTipo, evento.AgregadoId, evento.SessaoCaixaId));
        Assert.Equal([DependenciaOutbox.Sessao(Sessao), FabricaEventosVale.Dependencia(utilizacao.ValeId)], evento.Dependencias);
        var troca = Guid.CreateVersion7();
        Assert.Contains(FabricaEventosTroca.Dependencia(troca),
            FabricaEventosVale.ValeUtilizado(utilizacao, movimento, 25m, eventoId, troca).Dependencias);

        // O resgate de valor diferente da saída da gaveta, ou ligado a uma troca, não é o deste evento.
        Assert.Throws<InvalidOperationException>(() => FabricaEventosVale.ValeUtilizado(utilizacao, movimento.Copia(valor: 24m), 25m, eventoId));
        Assert.Throws<InvalidOperationException>(() => FabricaEventosVale.ValeUtilizado(utilizacao, movimento.Copia(trocaId: troca), 25m, eventoId));
    }

    [Fact]
    public void Vale_cancelado_gera_a_fixture_e_sem_saldo_vai_sem_o_movimento()
    {
        var f = Fixture("vale.cancelado.payload.json");
        var c = f["vales"]!;
        var vale = new ValeRegistro
        {
            Id = G(c["id"]),
            Codigo = "VC010200000080",
            Status = StatusVale.Cancelado,
            CanceladoEm = H(c["cancelado_em"]),
            CanceladoPorId = G(c["cancelado_por_id"]),
            MotivoCancelamento = S(c["motivo_cancelamento"]),
        };
        var cancelamento = Movimento(f["movimentos_vale"]![0]!);
        var eventoId = Guid.CreateVersion7();

        var evento = FabricaEventosVale.ValeCancelado(vale, cancelamento, D(f["saldo_local_antes"]), Sessao, vale.CanceladoPorId!.Value, eventoId);

        ConferirFixture("vale.cancelado.payload.json", evento);
        Assert.Equal(("vale.cancelado", "vale", vale.Id, (Guid?)Sessao, (Guid?)vale.CanceladoPorId),
            (evento.Tipo, evento.AgregadoTipo, evento.AgregadoId, evento.SessaoCaixaId, evento.UsuarioId));
        Assert.Equal([FabricaEventosVale.Dependencia(vale.Id)], evento.Dependencias);

        // Com a liberação, o envelope leva o operador que executou (SYNC 7.3) e o cancelado_por_id, quem liberou.
        var operador = Guid.CreateVersion7();
        var liberado = FabricaEventosVale.ValeCancelado(vale, cancelamento, D(f["saldo_local_antes"]), Sessao, operador, eventoId);
        Assert.Equal((Guid?)operador, liberado.UsuarioId);
        Assert.Equal(vale.CanceladoPorId.ToString(), JsonNode.Parse(liberado.Payload)!["vales"]!["cancelado_por_id"]!.GetValue<string>());

        // O vale já zerado: o cancelamento vai sem o movimento (a soma = −saldo = 0, SYNC 9.17).
        var zerado = JsonNode.Parse(FabricaEventosVale.ValeCancelado(vale, null, 0m, Sessao, operador, eventoId).Payload)!;
        Assert.Empty(zerado["movimentos_vale"]!.AsArray());
        Assert.Equal("0.00", zerado["saldo_local_antes"]!.GetValue<string>());
        // O movimento que não zera o saldo, ou o cancelamento sem o motivo, não sai.
        Assert.Throws<InvalidOperationException>(() => FabricaEventosVale.ValeCancelado(vale, cancelamento, 30m, Sessao, operador, eventoId));
        vale.MotivoCancelamento = " ";
        Assert.Throws<InvalidOperationException>(() => FabricaEventosVale.ValeCancelado(vale, cancelamento, 25m, Sessao, operador, eventoId));
    }

    [Fact]
    public void Emissao_de_outra_origem_nao_vira_vale_emitido()
    {
        var f = Fixture("vale.emitido.payload.json");
        var vale = ValeEmitido(f["vales"]![0]!);
        vale.OrigemTipo = "troca";
        vale.OrigemId = Guid.CreateVersion7();
        Assert.Throws<InvalidOperationException>(() => FabricaEventosVale.ValeEmitido(vale, Movimento(f["movimentos_vale"]![0]!), Sessao, Guid.CreateVersion7()));
    }
}

/// <summary>Cópias das linhas para os casos fora do contrato.</summary>
internal static class CopiasLinhasVale
{
    public static ValeRegistro Clone(this ValeRegistro v, Guid? pessoaId) => new()
    {
        Id = v.Id,
        Codigo = v.Codigo,
        Tipo = v.Tipo,
        PessoaId = pessoaId,
        LojaEmissaoId = v.LojaEmissaoId,
        TerminalEmissaoId = v.TerminalEmissaoId,
        ValorOriginal = v.ValorOriginal,
        Validade = v.Validade,
        Status = v.Status,
        OrigemTipo = v.OrigemTipo,
        ConferenciaHash = v.ConferenciaHash,
        EmitidoEm = v.EmitidoEm,
        EmitidoPorId = v.EmitidoPorId,
        CriadoLocalmente = true,
    };

    public static MovimentoCaixaRegistro Copia(this MovimentoCaixaRegistro m, decimal? valor = null, Guid? trocaId = null) => new()
    {
        Id = m.Id,
        SessaoCaixaId = m.SessaoCaixaId,
        LojaId = m.LojaId,
        CaixaId = m.CaixaId,
        NumeroCaixa = m.NumeroCaixa,
        TerminalId = m.TerminalId,
        Tipo = m.Tipo,
        Valor = valor ?? m.Valor,
        OperadorId = m.OperadorId,
        Observacao = m.Observacao,
        OcorridoEm = m.OcorridoEm,
        AutorizadoPorId = m.AutorizadoPorId,
        TrocaId = trocaId ?? m.TrocaId,
    };
}
