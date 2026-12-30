using System.Net;
using System.Text.Json;
using System.Text.Json.Nodes;
using GenesisPDV.Core.Comum;
using GenesisPDV.Core.Vendas;
using GenesisPDV.Data.Backup;
using GenesisPDV.Data.Entidades;
using GenesisPDV.Sync.Cliente;
using GenesisPDV.Sync.Protocolo;
using GenesisPDV.Sync.Push;
using GenesisPDV.Sync.Recuperacao;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging.Abstractions;

namespace GenesisPDV.Sync.Tests;

/// <summary>
/// Recuperação 22.1 contra a <see cref="ApiFalsa"/> (Fase 1C, C17): o handshake com regressão reidrata pelo
/// <c>GET /sync/recuperar</c> (vendas, caixa e o placeholder da lacuna), uma transação por página e idempotente, salta a
/// numeração e só então libera; o banco restaurado com vendas offline leva os eventos do caixa para depois dos da
/// nuvem; a prova de que nada se perdeu dispensa o salto; a recuperação interrompida continua de onde parou, com o push
/// parado até ela terminar e o caixa gravando acima do que a nuvem tem; com a empresa suspensa, reidrata sem o estado.
/// </summary>
public class RecuperacaoTests
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static readonly Guid Sessao = Guid.Parse("01a18755-98a1-7472-96da-1dac72ff5d2a");

    private static async Task<AmbienteSync> AtivadoAsync()
    {
        var amb = await AmbienteSync.CriarAsync();
        Assert.True((await amb.AtivarAsync()).Ativado);
        return amb;
    }

    /// <summary>Um evento que a "nuvem" recebeu, com o envelope completo e o payload da fixture (hash pelo JCS).</summary>
    private static Guid NaNuvem(
        AmbienteSync amb, long sequencia, string tipo, string agregadoTipo, Guid agregadoId, JsonObject payload, string status = "aplicado", int versao = 1)
    {
        var id = Guid.CreateVersion7();
        var jcs = Jcs.Serializar(payload);
        amb.Api.EventosRecebidos[id] = new JsonObject
        {
            ["evento_id"] = id.ToString("D"),
            ["sequencia"] = sequencia,
            ["tipo"] = tipo,
            ["versao_schema"] = versao,
            ["agregado_tipo"] = agregadoTipo,
            ["agregado_id"] = agregadoId.ToString("D"),
            ["dependencias"] = new JsonArray(),
            ["ocorrido_em"] = "2026-10-29T15:00:00.000Z",
            ["relogio_confiavel"] = false,
            ["usuario_id"] = "01a18754-76cb-7b74-b2e7-06298fadc1a6",
            ["contexto"] = new JsonObject
            {
                ["loja_id"] = ApiFalsa.LojaId.ToString("D"),
                ["caixa_id"] = ApiFalsa.CaixaId.ToString("D"),
                ["numero_caixa"] = 2,
                ["sessao_caixa_id"] = Sessao.ToString("D"),
            },
            ["payload"] = payload,
            ["payload_sha256"] = Jcs.Sha256Hex(jcs),
        };
        amb.Api.StatusRecebido[id] = status;
        return id;
    }

    private static JsonObject Payload(string fixture) => JsonNode.Parse(Fixtures.Sync(fixture))!.AsObject();

    /// <summary>Abertura, venda finalizada, sangria com erro na nuvem e a lacuna declarada na 4.</summary>
    private static (Guid Abertura, Guid Venda, Guid Sangria, Guid VendaId) NuvemComCaixaEVenda(AmbienteSync amb)
    {
        var venda = Payload("venda.finalizada.payload.json");
        var vendaId = Guid.Parse(venda["vendas"]!["id"]!.GetValue<string>());
        var sangria = Payload("caixa.sangria.payload.json");
        var ab = NaNuvem(amb, 1, "caixa.aberto", "sessao_caixa", Sessao, Payload("caixa.aberto.payload.json"));
        var v = NaNuvem(amb, 2, "venda.finalizada", "venda", vendaId, venda);
        var s = NaNuvem(amb, 3, "caixa.sangria", "movimento_caixa", Guid.Parse(sangria["movimentos_caixa"]!["id"]!.GetValue<string>()), sangria, "erro");
        amb.Api.DeclararPlaceholders(4, 4);
        return (ab, v, s, vendaId);
    }

    private static async Task<List<EventoSaida>> EventosAsync(AmbienteSync amb)
    {
        await using var db = amb.Fabrica.CreateDbContext();
        return await db.EventosSaida.AsNoTracking().OrderBy(e => e.SequenciaTerminal).ToListAsync(Ct);
    }

    private static long Sequencia(AmbienteSync amb, string chave) =>
        (long)amb.Escalar($"select ultimo_valor from sequencias_locais where chave = '{chave}'")!;

    private static ReidratacaoLocal Reidratacao(AmbienteSync amb) =>
        new(amb.ClienteComRelogio, amb.Fabrica, amb.Relogio, NullLogger<ReidratacaoLocal>.Instance);

    [Fact]
    public async Task Regressao_reidrata_vendas_e_caixa_salta_a_numeracao_e_libera_sem_duplicar()
    {
        using var amb = await AtivadoAsync();
        var (ab, v, s, vendaId) = NuvemComCaixaEVenda(amb);
        using var ciclo = amb.CriarCiclo();

        var h = await ciclo.HandshakeAsync(Ct);
        Assert.True(h.Desfecho == DesfechoHandshake.Liberado, string.Join("\n", amb.Log.Linhas.Where(l => l.StartsWith("Error", StringComparison.Ordinal))));
        Assert.Equal(EstadoTerminalSync.Ativo, ciclo.Situacao.Terminal);
        Assert.Equal([0L], amb.Api.ConsultasRecuperar);

        // Os eventos com o mesmo id e a mesma sequência, na situação da nuvem; o placeholder só ocupa a 4.
        var eventos = await EventosAsync(amb);
        Assert.Equal(
            [(ab, 1L, StatusEventoSaida.Confirmado), (v, 2L, StatusEventoSaida.Confirmado), (s, 3L, StatusEventoSaida.Rejeitado)],
            eventos.Select(e => (e.Id, e.SequenciaTerminal, e.Status)));
        Assert.Equal(2_002L, eventos[1].VersaoNuvem);
        Assert.StartsWith("PAYLOAD_INVALIDO: ", eventos[2].UltimoErro, StringComparison.Ordinal);
        Assert.Equal(amb.Api.EventosRecebidos[v]["payload_sha256"]!.GetValue<string>(), eventos[1].PayloadSha256);
        Assert.Equal(eventos[1].PayloadSha256, Jcs.Sha256Hex(eventos[1].Payload));
        Assert.Equal(4L, Sequencia(amb, SequenciaLocal.Evento));

        // Os fatos recriados: a sessão aberta, a abertura e a sangria (o caixa fez, mesmo com erro na nuvem) e a venda inteira.
        Assert.Equal("aberta", amb.Escalar($"select status from sessoes_caixa where id = '{Sessao:D}'"));
        Assert.Equal(2L, amb.Escalar($"select count(*) from movimentos_caixa where sessao_caixa_id = '{Sessao:D}'"));
        Assert.Equal(("finalizada", 123L, 0L), (
            (string)amb.Escalar($"select status from vendas where id = '{vendaId:D}'")!,
            (long)amb.Escalar($"select numero from vendas where id = '{vendaId:D}'")!,
            (long)amb.Escalar($"select relogio_confiavel from vendas where id = '{vendaId:D}'")!));
        var payload = Payload("venda.finalizada.payload.json");
        Assert.Equal((long)payload["itens_venda"]!.AsArray().Count, amb.Escalar($"select count(*) from itens_venda where venda_id = '{vendaId:D}'"));
        Assert.Equal((long)payload["pagamentos_venda"]!.AsArray().Count, amb.Escalar($"select count(*) from pagamentos_venda where venda_id = '{vendaId:D}'"));
        Assert.Equal((long)payload["liberacoes"]!.AsArray().Count, amb.Escalar($"select count(*) from liberacoes_venda where venda_id = '{vendaId:D}'"));

        // Regressão = salto obrigatório (22.1): venda e vale +1000 sobre o maior entre o local e a nuvem.
        Assert.Equal(1126L + SaltoNumeracao.Margem, Sequencia(amb, SequenciaLocal.Venda));
        Assert.Equal(1008L + SaltoNumeracao.Margem, Sequencia(amb, SequenciaLocal.Vale));
        Assert.Equal(1L, amb.Escalar("select count(*) from log_local where mensagem like 'Recuperação 22.1 (regressao)%'"));

        // Idempotente: o handshake seguinte não reidrata nem salta de novo; a reidratação repetida não grava nada.
        Assert.Equal(DesfechoHandshake.Liberado, (await ciclo.HandshakeAsync(Ct)).Desfecho);
        Assert.Single(amb.Api.ConsultasRecuperar);
        var de_novo = await Reidratacao(amb).ExecutarAsync(0, Ct);
        Assert.Equal((4, 0, 3, 0, 4L), (de_novo.Recebidos, de_novo.Recriados, de_novo.JaExistiam, de_novo.Renumerados, de_novo.UltimaSequencia));
        Assert.Equal(3, (await EventosAsync(amb)).Count);
        Assert.Equal(1L, amb.Escalar("select count(*) from vendas"));
        Assert.Equal(1126L + SaltoNumeracao.Margem, Sequencia(amb, SequenciaLocal.Venda));
    }

    [Fact]
    public async Task Venda_v2_reidratada_recria_os_complementos_sem_duplicar()
    {
        using var amb = await AtivadoAsync();
        var venda = Payload("venda.finalizada.v2.complementos.payload.json");
        var vendaId = Guid.Parse(venda["vendas"]!["id"]!.GetValue<string>());
        NaNuvem(amb, 1, "caixa.aberto", "sessao_caixa", Sessao, Payload("caixa.aberto.payload.json"));
        var v = NaNuvem(amb, 2, "venda.finalizada", "venda", vendaId, venda, versao: 2);
        using var ciclo = amb.CriarCiclo();

        var h = await ciclo.HandshakeAsync(Ct);

        Assert.True(h.Desfecho == DesfechoHandshake.Liberado, string.Join("\n", amb.Log.Linhas.Where(l => l.StartsWith("Error", StringComparison.Ordinal))));
        Assert.Equal(2, (await EventosAsync(amb)).Single(e => e.Id == v).VersaoSchema);
        // As 4 linhas da fixture voltam com os valores dela; a `componentes_estoque` da linha (v2) não é coluna local.
        var esperadas = venda["itens_venda_complementos"]!.AsArray().OfType<JsonObject>().ToList();
        await using (var db = amb.Fabrica.CreateDbContext())
        {
            var gravadas = await db.ItensVendaComplementos.AsNoTracking().ToListAsync(Ct);
            Assert.Equal(esperadas.Count, gravadas.Count);
            foreach (var l in esperadas)
            {
                var g = gravadas.Single(x => x.Id == Guid.Parse(l["id"]!.GetValue<string>()));
                Assert.Equal(
                    (Guid.Parse(l["item_venda_id"]!.GetValue<string>()), Guid.Parse(l["complemento_id"]!.GetValue<string>()), l["grupo_nome"]!.GetValue<string>(),
                        l["descricao"]!.GetValue<string>(), decimal.Parse(l["quantidade"]!.GetValue<string>(), System.Globalization.CultureInfo.InvariantCulture),
                        decimal.Parse(l["preco_adicional"]!.GetValue<string>(), System.Globalization.CultureInfo.InvariantCulture)),
                    (g.ItemVendaId, g.ComplementoId!.Value, g.GrupoNome, g.Descricao, g.Quantidade, g.PrecoAdicional));
            }
        }

        // Reidratar de novo não duplica as linhas.
        var de_novo = await Reidratacao(amb).ExecutarAsync(0, Ct);
        Assert.Equal((0, 2), (de_novo.Recriados, de_novo.JaExistiam));
        Assert.Equal((long)esperadas.Count, amb.Escalar("select count(*) from itens_venda_complementos"));
    }

    [Fact]
    public async Task Venda_v3_reidratada_recria_os_cascos_emprestados_sem_o_item_e_sem_duplicar()
    {
        // F3-B40: o payload não diz de que item cheio veio o empréstimo; a linha volta sem o item, com o valor de referência
        // do casco no espelho (0 sem ele), para o cancelamento e o termo saberem o que o cliente levou.
        using var amb = await AtivadoAsync();
        var venda = Payload("venda.finalizada.cascos.payload.json");
        var cliente = Guid.Parse("01a187b9-0000-7000-8000-0000000000c1");
        var linha = venda["vasilhames"]!.AsArray()[0]!.AsObject();
        linha["emprestados"] = 2;
        linha["pessoa_id"] = cliente.ToString("D");
        var vendaId = Guid.Parse(venda["vendas"]!["id"]!.GetValue<string>());
        NaNuvem(amb, 1, "caixa.aberto", "sessao_caixa", Sessao, Payload("caixa.aberto.payload.json"));
        NaNuvem(amb, 2, "venda.finalizada", "venda", vendaId, venda, versao: 3);
        using var ciclo = amb.CriarCiclo();

        var h = await ciclo.HandshakeAsync(Ct);

        Assert.True(h.Desfecho == DesfechoHandshake.Liberado, string.Join("\n", amb.Log.Linhas.Where(l => l.StartsWith("Error", StringComparison.Ordinal))));
        await using (var db = amb.Fabrica.CreateDbContext())
        {
            var gravada = await db.CascosEmprestadosVenda.AsNoTracking().SingleAsync(Ct);
            Assert.Equal((vendaId, (Guid?)null, Guid.Parse(linha["produto_vasilhame_id"]!.GetValue<string>()), 2),
                (gravada.VendaId, gravada.ItemVendaId, gravada.ProdutoVasilhameId, gravada.Quantidade));
        }

        var de_novo = await Reidratacao(amb).ExecutarAsync(0, Ct);
        Assert.Equal((0, 2), (de_novo.Recriados, de_novo.JaExistiam));
        Assert.Equal(1L, amb.Escalar("select count(*) from cascos_emprestados_venda"));
    }

    [Fact]
    public async Task Venda_v3_paga_com_vale_reidratada_recria_a_utilizacao_sem_duplicar_e_o_cancelamento_a_estorna()
    {
        // F3-B46 (MD 4.5): o banco restaurado perdeu o movimento do vale; sem ele, o saldo estimado voltaria a mostrar o
        // valor já usado até a linha do vale descer. A utilização volta ligada ao evento (que a nuvem já aplicou); o
        // venda.cancelada forma A com `vale_restituido` recria o estorno dela, uma vez só.
        using var amb = await AtivadoAsync();
        var venda = Payload("venda.finalizada.cascos.payload.json");
        var vale = Guid.Parse("01a187c0-0000-7000-8000-0000000000f1");
        var pagamento = venda["pagamentos_venda"]!.AsArray()[0]!.AsObject();
        (pagamento["tipo_forma"], pagamento["descricao_forma"], pagamento["meio_pagamento_fiscal"]) = ("vale", "Vale-troca", "99");
        (pagamento["vale_id"], pagamento["valor_recebido"], pagamento["troco"]) = (vale.ToString("D"), null, "0.00");
        var vendaId = Guid.Parse(venda["vendas"]!["id"]!.GetValue<string>());
        NaNuvem(amb, 1, "caixa.aberto", "sessao_caixa", Sessao, Payload("caixa.aberto.payload.json"));
        var evento = NaNuvem(amb, 2, "venda.finalizada", "venda", vendaId, venda, versao: 3);
        using var ciclo = amb.CriarCiclo();

        var h = await ciclo.HandshakeAsync(Ct);

        Assert.True(h.Desfecho == DesfechoHandshake.Liberado, string.Join("\n", amb.Log.Linhas.Where(l => l.StartsWith("Error", StringComparison.Ordinal))));
        await using (var db = amb.Fabrica.CreateDbContext())
        {
            var movimento = await db.MovimentosVale.AsNoTracking().SingleAsync(Ct);
            Assert.Equal((vale, TipoMovimentoVale.Utilizacao, -33.24m, (Guid?)vendaId, (Guid?)evento),
                (movimento.ValeId, movimento.Tipo, movimento.Valor, movimento.VendaId, movimento.EventoId));
        }

        // O banco que perdeu só o evento (o movimento ficou): o documento volta pelo caminho que recria, e a utilização
        // que já está no banco não se repete (uq_movimentos_vale_pagamento).
        amb.Escalar("delete from eventos_saida where tipo = 'venda.finalizada'");
        var sem_o_evento = await Reidratacao(amb).ExecutarAsync(0, Ct);
        Assert.Equal((1, 1), (sem_o_evento.Recriados, sem_o_evento.JaExistiam));
        Assert.Equal(1L, amb.Escalar("select count(*) from movimentos_vale"));

        // O cancelamento da venda na sessão devolve o vale (nada sai da gaveta): o estorno da utilização, ligado ao evento.
        var cancelamento = Payload("venda.cancelada.finalizada.payload.json");
        cancelamento["vendas"]!["id"] = vendaId.ToString("D");
        cancelamento["pagamentos_venda"] = new JsonArray(new JsonObject
        {
            ["id"] = pagamento["id"]!.GetValue<string>(),
            ["status"] = "estornado",
            ["estorno"] = EstornoPagamento.ValeRestituido,
        });
        cancelamento["movimentos_caixa"] = new JsonArray();
        var cancelada = NaNuvem(amb, 3, "venda.cancelada", "venda", vendaId, cancelamento);
        var com_o_cancelamento = await Reidratacao(amb).ExecutarAsync(0, Ct);
        Assert.Equal((1, 2), (com_o_cancelamento.Recriados, com_o_cancelamento.JaExistiam));
        await using (var db = amb.Fabrica.CreateDbContext())
        {
            var estorno = await db.MovimentosVale.AsNoTracking().SingleAsync(m => m.Tipo == TipoMovimentoVale.EstornoUtilizacao, Ct);
            Assert.Equal((vale, 33.24m, (Guid?)cancelada), (estorno.ValeId, estorno.Valor, estorno.EventoId));
            Assert.Equal(0m, (await db.MovimentosVale.AsNoTracking().ToListAsync(Ct)).Sum(m => m.Valor));
        }

        amb.Escalar("delete from eventos_saida where tipo = 'venda.cancelada'");
        await Reidratacao(amb).ExecutarAsync(0, Ct);
        Assert.Equal(2L, amb.Escalar("select count(*) from movimentos_vale"));
    }

    [Fact]
    public async Task Baixa_interna_v3_reidratada_volta_com_o_motivo_e_quem_liberou()
    {
        // F3-B52 (fase3-plano › F3-B52 › Testes): o caixa reinstalado que recupera o dia pela nuvem tem a baixa com o motivo
        // (vendas.observacao: a reimpressão sai com "Motivo:"), a marca de baixa (os pagamentos consumo_interno), o
        // autorizado_por_id do pagamento (o "Liberado por:" do comprovante) e a linha consumo_interno.
        using var amb = await AtivadoAsync();
        var venda = Payload("venda.finalizada.payload.json");
        var supervisor = "01a18755-09d1-76b6-8b81-48f6b38a088c";
        venda["vendas"]!["observacao"] = "Garrafa quebrada na reposição";
        venda["vendas"]!["troco"] = "0.00";
        var pagamento = venda["pagamentos_venda"]!.AsArray()[0]!.AsObject();
        (pagamento["tipo_forma"], pagamento["descricao_forma"], pagamento["meio_pagamento_fiscal"]) = ("consumo_interno", "Avarias", "90");
        (pagamento["valor_recebido"], pagamento["troco"], pagamento["autorizado_por_id"]) = (null, "0.00", supervisor);
        venda["liberacoes"] = new JsonArray(new JsonObject
        {
            ["acao"] = AcaoLiberacao.ConsumoInterno,
            ["autorizado_por_id"] = supervisor,
            ["item_venda_id"] = null,
            ["motivo"] = "ok",
            ["ocorrido_em"] = "2026-10-29T17:33:00.000Z",
            ["valor_pct"] = null,
        });
        var vendaId = Guid.Parse(venda["vendas"]!["id"]!.GetValue<string>());
        NaNuvem(amb, 1, "caixa.aberto", "sessao_caixa", Sessao, Payload("caixa.aberto.payload.json"));
        NaNuvem(amb, 2, "venda.finalizada", "venda", vendaId, venda, versao: 3);
        using var ciclo = amb.CriarCiclo();

        var h = await ciclo.HandshakeAsync(Ct);

        Assert.True(h.Desfecho == DesfechoHandshake.Liberado, string.Join("\n", amb.Log.Linhas.Where(l => l.StartsWith("Error", StringComparison.Ordinal))));
        var reidratada = await new GenesisPDV.Data.Repositorios.RepositorioVendas(amb.Fabrica, amb.Relogio).ObterAsync(vendaId, Ct);
        Assert.NotNull(reidratada);
        Assert.Equal("Garrafa quebrada na reposição", reidratada.Observacao);
        Assert.True(reidratada.BaixaInterna);
        var pago = Assert.Single(reidratada.Pagamentos);
        Assert.Equal((RegrasFormaPagamento.TipoBaixaInterna, (Guid?)Guid.Parse(supervisor)), (pago.TipoForma, pago.Detalhe.AutorizadoPorId));
        var linha = Assert.Single(reidratada.Liberacoes);
        Assert.Equal((AcaoLiberacao.ConsumoInterno, "ok"), (linha.Acao, linha.Motivo));
    }

    [Fact]
    public async Task Troca_reidratada_recria_o_vale_local_a_emissao_e_a_saida_da_gaveta()
    {
        // F3-B47: o banco restaurado perdeu a troca. O troca.registrada traz a troca, os itens, a emissão do vale (ligada ao
        // evento) e a linha local do vale (criado_localmente, saldo 0: o estimado conta a emissão); o da devolução em
        // dinheiro traz a saída da gaveta. Rodar de novo não duplica nada.
        using var amb = await AtivadoAsync();
        var venda = Payload("venda.finalizada.payload.json");
        var vendaId = Guid.Parse(venda["vendas"]!["id"]!.GetValue<string>());
        NaNuvem(amb, 1, "caixa.aberto", "sessao_caixa", Sessao, Payload("caixa.aberto.payload.json"));
        NaNuvem(amb, 2, "venda.finalizada", "venda", vendaId, venda);
        var vale = Payload("troca.registrada.payload.json");
        var trocaVale = Guid.Parse(vale["trocas"]!["id"]!.GetValue<string>());
        var eventoVale = NaNuvem(amb, 3, "troca.registrada", "troca", trocaVale, vale);
        var dinheiro = Payload("troca.registrada.dinheiro.payload.json");
        var trocaDinheiro = Guid.Parse(dinheiro["trocas"]!["id"]!.GetValue<string>());
        NaNuvem(amb, 4, "troca.registrada", "troca", trocaDinheiro, dinheiro);
        using var ciclo = amb.CriarCiclo();

        var h = await ciclo.HandshakeAsync(Ct);

        Assert.True(h.Desfecho == DesfechoHandshake.Liberado, string.Join("\n", amb.Log.Linhas.Where(l => l.StartsWith("Error", StringComparison.Ordinal))));
        await using (var db = amb.Fabrica.CreateDbContext())
        {
            Assert.Equal(2, await db.Trocas.CountAsync(Ct));
            Assert.Equal(2, await db.ItensTroca.CountAsync(Ct));
            var linha = await db.Set<ValeRegistro>().AsNoTracking().SingleAsync(Ct);
            Assert.Equal(("VC010200000080", true, 0m, 0L, 4.50m), (linha.Codigo, linha.CriadoLocalmente, linha.Saldo, linha.Versao, linha.ValorOriginal));
            var emissao = await db.MovimentosVale.AsNoTracking().SingleAsync(Ct);
            Assert.Equal((linha.Id, TipoMovimentoVale.Emissao, 4.50m, (Guid?)eventoVale), (emissao.ValeId, emissao.Tipo, emissao.Valor, emissao.EventoId));
            var gaveta = await db.MovimentosCaixa.AsNoTracking().SingleAsync(m => m.Tipo == TipoMovimentoCaixa.DevolucaoTroca, Ct);
            Assert.Equal((2.25m, (Guid?)trocaDinheiro), (gaveta.Valor, gaveta.TrocaId));
        }

        var de_novo = await Reidratacao(amb).ExecutarAsync(0, Ct);
        Assert.Equal(0, de_novo.Recriados);
        Assert.Equal(1L, amb.Escalar("select count(*) from vales"));
        Assert.Equal(1L, amb.Escalar("select count(*) from movimentos_vale"));
    }

    [Fact]
    public async Task Credito_dos_cascos_em_vale_reidratado_recria_a_devolucao_o_vale_e_a_emissao()
    {
        // F3-B49: o banco restaurado perdeu o crédito dos cascos (F11 › V destino vale). O vasilhame.movimentado v2 traz a
        // devolução com o vale_id, a linha local do vale (criado_localmente, saldo 0) e a emissão ligada ao evento, para o
        // saldo estimado e o total de vales do resumo. Rodar de novo não duplica nada.
        using var amb = await AtivadoAsync();
        NaNuvem(amb, 1, "caixa.aberto", "sessao_caixa", Sessao, Payload("caixa.aberto.payload.json"));
        var payload = Payload("vasilhame.movimentado.vale.payload.json");
        var movimentoId = Guid.Parse(payload["movimentos_vasilhame"]!["id"]!.GetValue<string>());
        var evento = NaNuvem(amb, 2, "vasilhame.movimentado", "movimento_vasilhame", movimentoId, payload, versao: 2);
        using var ciclo = amb.CriarCiclo();

        var h = await ciclo.HandshakeAsync(Ct);

        Assert.True(h.Desfecho == DesfechoHandshake.Liberado, string.Join("\n", amb.Log.Linhas.Where(l => l.StartsWith("Error", StringComparison.Ordinal))));
        await using (var db = amb.Fabrica.CreateDbContext())
        {
            var vale = await db.Set<ValeRegistro>().AsNoTracking().SingleAsync(Ct);
            Assert.Equal(("VC010200000817", true, 0m, 0L, 9m, "manual", (Guid?)null), (vale.Codigo, vale.CriadoLocalmente, vale.Saldo, vale.Versao, vale.ValorOriginal, vale.OrigemTipo, vale.OrigemId));
            var devolucao = await db.MovimentosVasilhame.AsNoTracking().SingleAsync(Ct);
            Assert.Equal(("vale", (Guid?)vale.Id, 6m), (devolucao.Destino, devolucao.ValeId, devolucao.Quantidade));
            var emissao = await db.MovimentosVale.AsNoTracking().SingleAsync(Ct);
            Assert.Equal((vale.Id, TipoMovimentoVale.Emissao, 9m, (Guid?)evento), (emissao.ValeId, emissao.Tipo, emissao.Valor, emissao.EventoId));
        }

        var de_novo = await Reidratacao(amb).ExecutarAsync(0, Ct);
        Assert.Equal(0, de_novo.Recriados);
        Assert.Equal(1L, amb.Escalar("select count(*) from vales"));
        Assert.Equal(1L, amb.Escalar("select count(*) from movimentos_vale"));
        Assert.Equal(1L, amb.Escalar("select count(*) from movimentos_vasilhame"));
    }

    [Fact]
    public async Task Operacoes_de_vale_avulsas_reidratadas_recriam_o_vale_os_movimentos_e_a_saida_da_gaveta()
    {
        // F3-B48: o banco restaurado perdeu as operações do F11 › C. O vale.emitido traz a linha local do vale
        // (criado_localmente, saldo 0) e a emissão ligada ao evento; o vale.utilizado, a utilização ligada ao evento e a
        // saída devolucao_troca da gaveta (sem troca); o vale.cancelado, o movimento de cancelamento e a linha local
        // cancelada (o próximo uso recusa). Rodar de novo não duplica nada.
        using var amb = await AtivadoAsync();
        NaNuvem(amb, 1, "caixa.aberto", "sessao_caixa", Sessao, Payload("caixa.aberto.payload.json"));
        var emitido = Payload("vale.emitido.payload.json");
        var valeId = Guid.Parse(emitido["vales"]![0]!["id"]!.GetValue<string>());
        var eventoEmitido = NaNuvem(amb, 2, "vale.emitido", "vale", valeId, emitido);
        var eventoUtilizado = NaNuvem(amb, 3, "vale.utilizado", "vale", valeId, Payload("vale.utilizado.payload.json"));
        var eventoCancelado = NaNuvem(amb, 4, "vale.cancelado", "vale", valeId, Payload("vale.cancelado.payload.json"));
        using var ciclo = amb.CriarCiclo();

        var h = await ciclo.HandshakeAsync(Ct);

        Assert.True(h.Desfecho == DesfechoHandshake.Liberado, string.Join("\n", amb.Log.Linhas.Where(l => l.StartsWith("Error", StringComparison.Ordinal))));
        await using (var db = amb.Fabrica.CreateDbContext())
        {
            var linha = await db.Set<ValeRegistro>().AsNoTracking().SingleAsync(Ct);
            Assert.Equal(("VC010200000080", true, 0m, 0L, 25m, "manual"), (linha.Codigo, linha.CriadoLocalmente, linha.Saldo, linha.Versao, linha.ValorOriginal, linha.OrigemTipo));
            Assert.Equal(("cancelado", "Emitido com o valor errado"), (linha.Status, linha.MotivoCancelamento));
            Assert.NotNull(linha.CanceladoEm);
            var movimentos = await db.MovimentosVale.AsNoTracking().ToListAsync(Ct);
            Assert.Equal((Guid?)eventoEmitido, movimentos.Single(m => m.Tipo == TipoMovimentoVale.Emissao).EventoId);
            Assert.Equal((Guid?)eventoUtilizado, movimentos.Single(m => m.Tipo == TipoMovimentoVale.Utilizacao).EventoId);
            Assert.Equal((Guid?)eventoCancelado, movimentos.Single(m => m.Tipo == TipoMovimentoVale.Cancelamento).EventoId);
            var gaveta = await db.MovimentosCaixa.AsNoTracking().SingleAsync(m => m.Tipo == TipoMovimentoCaixa.DevolucaoTroca, Ct);
            Assert.Equal((25m, (Guid?)null, "Resgate do vale VC010200000080"), (gaveta.Valor, gaveta.TrocaId, gaveta.Observacao));
        }

        var de_novo = await Reidratacao(amb).ExecutarAsync(0, Ct);
        Assert.Equal(0, de_novo.Recriados);
        Assert.Equal(1L, amb.Escalar("select count(*) from vales"));
        Assert.Equal(3L, amb.Escalar("select count(*) from movimentos_vale"));
    }

    [Fact]
    public async Task Cadastro_rapido_reidratado_volta_incorporado_e_a_venda_do_cliente_acha_o_nome()
    {
        // F3-B38: o banco perdeu a linha de pessoas_locais; o pessoa.criada_no_caixa da nuvem a recria (pela fixture) e a
        // situação aplicada a incorpora (sem o pessoa_id_final na resposta, o próprio id: o caminho "criada").
        using var amb = await AtivadoAsync();
        var payload = Payload("pessoa.criada_no_caixa.payload.json");
        var pessoaId = Guid.Parse(payload["pessoas_locais"]!["id"]!.GetValue<string>());
        NaNuvem(amb, 1, "pessoa.criada_no_caixa", "pessoa", pessoaId, payload);
        using var ciclo = amb.CriarCiclo();

        var h = await ciclo.HandshakeAsync(Ct);

        Assert.True(h.Desfecho == DesfechoHandshake.Liberado, string.Join("\n", amb.Log.Linhas.Where(l => l.StartsWith("Error", StringComparison.Ordinal))));
        await using (var db = amb.Fabrica.CreateDbContext())
        {
            var linha = await db.PessoasLocais.AsNoTracking().SingleAsync(Ct);
            Assert.Equal((pessoaId, "JOAO DA SILVA", "52998224725", StatusPessoaLocal.Incorporada, (Guid?)pessoaId),
                (linha.Id, linha.Nome, linha.CpfCnpj, linha.Status, linha.PessoaIdFinal));
            Assert.Equal(3550308, JsonNode.Parse(linha.Endereco!)!["municipio_ibge"]!.GetValue<int>());
        }

        Assert.Equal("JOAO DA SILVA", (await new Data.Repositorios.ConsultasVendaLocal(amb.Fabrica).ClienteAsync(pessoaId, Ct))?.Nome);
        var de_novo = await Reidratacao(amb).ExecutarAsync(0, Ct);
        Assert.Equal((0, 1), (de_novo.Recriados, de_novo.JaExistiam));
        Assert.Equal(1L, amb.Escalar("select count(*) from pessoas_locais"));
    }

    [Fact]
    public async Task Cadastro_rapido_reidratado_com_o_mesmo_documento_em_outra_linha_local_nao_trava_a_reidratacao()
    {
        // F3-B38: o banco restaurado de um backup anterior ao cadastro A; offline, o operador cadastrou de novo o mesmo CPF
        // (linha B, outro id). A reidratação não recria A (o índice único recusaria e a página nunca terminaria, com o
        // push parado): B fica, e a reidratação termina.
        using var amb = await AtivadoAsync();
        var payload = Payload("pessoa.criada_no_caixa.payload.json");
        var pessoaId = Guid.Parse(payload["pessoas_locais"]!["id"]!.GetValue<string>());
        var recadastrada = Guid.CreateVersion7();
        await using (var db = amb.Fabrica.CreateDbContext())
        {
            db.PessoasLocais.Add(new PessoaLocalRegistro
            {
                Id = recadastrada,
                Tipo = "PF",
                Nome = "JOAO DA SILVA",
                CpfCnpj = payload["pessoas_locais"]!["cpf_cnpj"]!.GetValue<string>(),
                CriadoEm = amb.Relogio.Agora,
                CriadoPorId = Guid.Parse("01a18754-76cb-7b74-b2e7-06298fadc1a6"),
            });
            await db.SaveChangesAsync(Ct);
        }

        NaNuvem(amb, 1, "pessoa.criada_no_caixa", "pessoa", pessoaId, payload);
        using var ciclo = amb.CriarCiclo();

        var h = await ciclo.HandshakeAsync(Ct);

        Assert.True(h.Desfecho == DesfechoHandshake.Liberado, string.Join("\n", amb.Log.Linhas.Where(l => l.StartsWith("Error", StringComparison.Ordinal))));
        Assert.Null(await PendenteAsync(amb));
        await using (var db = amb.Fabrica.CreateDbContext())
        {
            var linha = await db.PessoasLocais.AsNoTracking().SingleAsync(Ct);
            Assert.Equal((recadastrada, StatusPessoaLocal.Pendente), (linha.Id, linha.Status));
        }

        // O evento de A ocupa a sequência (confirmado), sem linha para incorporar.
        var evento = Assert.Single(await EventosAsync(amb), e => e.AgregadoId == pessoaId);
        Assert.Equal(StatusEventoSaida.Confirmado, evento.Status);
    }

    [Fact]
    public async Task Paginas_de_50_e_a_interrompida_repete_sem_duplicar()
    {
        using var amb = await AtivadoAsync();
        for (var i = 1; i <= 120; i++)
        {
            var aud = new JsonObject { ["registros"] = new JsonArray(), ["logins"] = new JsonArray() };
            NaNuvem(amb, i, "auditoria.registros", "auditoria", Guid.CreateVersion7(), aud);
        }

        // A terceira página cai: as duas primeiras ficam gravadas (uma transação por página) e as vendas seguem bloqueadas.
        var paginas = 0;
        amb.Api.AoRecuperar = _ => ++paginas == 3 ? ApiFalsa.Erro(HttpStatusCode.ServiceUnavailable, "MANUTENCAO", "Em manutenção.") : null;
        using var ciclo = amb.CriarCiclo();
        Assert.Equal(DesfechoHandshake.Regressao, (await ciclo.HandshakeAsync(Ct)).Desfecho);
        Assert.Equal(EstadoTerminalSync.Regressao, ciclo.Situacao.Terminal);
        Assert.Equal([0L, 50L], amb.Api.ConsultasRecuperar);
        Assert.Equal(100, (await EventosAsync(amb)).Count);
        Assert.Equal(1126L, Sequencia(amb, SequenciaLocal.Venda));

        // A sequência local já subiu até a última da nuvem no passo 1 (o caixa grava acima dela); a pendência guarda a
        // regressão e o ponto de partida.
        Assert.Equal(120L, Sequencia(amb, SequenciaLocal.Evento));
        Assert.Equal((0L, true), await PendenteAsync(amb) is { } p ? (p.Desde, p.Regressao) : default);

        amb.Api.AoRecuperar = null;
        Assert.Equal(DesfechoHandshake.Liberado, (await ciclo.HandshakeAsync(Ct)).Desfecho);
        // Recomeça do mesmo ponto e pula o que já gravou.
        Assert.Equal([0L, 50L, 0L, 50L, 100L], amb.Api.ConsultasRecuperar);
        Assert.Equal(120, (await EventosAsync(amb)).Count);
        Assert.Equal(120L, Sequencia(amb, SequenciaLocal.Evento));
        Assert.All(await EventosAsync(amb), e => Assert.Equal(StatusEventoSaida.Confirmado, e.Status));
        Assert.Null(await PendenteAsync(amb));
    }

    [Fact]
    public async Task Reidratacao_interrompida_para_o_push_e_o_evento_novo_so_sobe_depois_dos_deslocados()
    {
        using var amb = await AtivadoAsync();
        // Restaurado sem regressão (nuvem em 0, caixa em 2 do modo restaurado); o recuperar cai depois do passo 1.
        await amb.Terminal.GravarConfiguracaoAsync(ChavesConfiguracaoTerminal.RestauracaoPendente,
            new RestauracaoPendente(amb.Relogio.Agora, "pdv-20261104-100000-000-periodico.db.gz", false, 0, amb.Relogio.Agora.AddHours(-2)), ct: Ct);
        var local1 = await InserirAsync(amb, 1);
        var local2 = await InserirAsync(amb, 2);
        amb.Api.AoRecuperar = _ => ApiFalsa.Erro(HttpStatusCode.ServiceUnavailable, "MANUTENCAO", "Em manutenção.");
        using (var ciclo = amb.CriarCiclo())
        {
            Assert.Equal(DesfechoHandshake.SemConexao, (await ciclo.HandshakeAsync(Ct)).Desfecho);
        }

        Assert.Equal([-2L, -1L], (await EventosAsync(amb)).Select(e => e.SequenciaTerminal));
        Assert.Equal((0L, false), await PendenteAsync(amb) is { } p ? (p.Desde, p.Regressao) : default);

        // O caixa segue (modo restaurado): a abertura grava acima dos deslocados, e nada sobe — nem com o app reaberto.
        var sessao = CaixaDaFixture.SessaoAberta();
        var abertura = CaixaDaFixture.Abertura();
        await new Data.Repositorios.RepositorioCaixa(amb.Fabrica, amb.Relogio)
            .AbrirAsync(sessao, abertura, Eventos.FabricaEventosCaixa.CaixaAberto(sessao, abertura, null, Guid.CreateVersion7()), Ct);
        Assert.Equal([-2L, -1L, 3L], (await EventosAsync(amb)).Select(e => e.SequenciaTerminal));
        Assert.Equal(DesfechoPush.ReidratacaoPendente, (await amb.Envio.EnviarAsync(Ct)).Desfecho);
        using (var reaberto = amb.CriarCiclo(new OpcoesSincronizacao { Debounce = TimeSpan.Zero }))
        {
            reaberto.Iniciar();
            await AmbienteSync.EsperarAsync(() => Task.FromResult(amb.Api.Contar("/sync/heartbeat") > 0), "heartbeat");
            await reaberto.DisposeAsync();
        }

        Assert.Equal(0, amb.Api.Contar("/sync/push"));

        // A nuvem volta: o handshake retoma a reidratação, os do caixa ficam em ordem (1, 2 e a abertura em 3) e sobem.
        amb.Api.AoRecuperar = null;
        using (var ciclo = amb.CriarCiclo())
        {
            Assert.Equal(DesfechoHandshake.Liberado, (await ciclo.HandshakeAsync(Ct)).Desfecho);
        }

        var eventos = await EventosAsync(amb);
        Assert.Equal([(local1, 1L), (local2, 2L)], eventos.Take(2).Select(e => (e.Id, e.SequenciaTerminal)));
        Assert.Equal(("caixa.aberto", 3L), (eventos[2].Tipo, eventos[2].SequenciaTerminal));
        Assert.Null(await PendenteAsync(amb));
        Assert.Equal(DesfechoPush.Enviado, (await amb.Envio.EnviarAsync(Ct)).Desfecho);
        Assert.Equal(3L, amb.Api.UltimaSequenciaRecebida);
        Assert.All(await EventosAsync(amb), e => Assert.Equal(StatusEventoSaida.Confirmado, e.Status));
    }

    [Fact]
    public async Task Evento_do_caixa_durante_a_regressao_interrompida_grava_acima_da_nuvem_e_sobe_depois()
    {
        using var amb = await AtivadoAsync();
        for (var i = 1; i <= 120; i++)
        {
            NaNuvem(amb, i, "auditoria.registros", "auditoria", Guid.CreateVersion7(), new JsonObject { ["registros"] = new JsonArray(), ["logins"] = new JsonArray() });
        }

        // A segunda página cai (503): a primeira (1..50) fica gravada e a regressão continua.
        var paginas = 0;
        amb.Api.AoRecuperar = _ => ++paginas == 2 ? ApiFalsa.Erro(HttpStatusCode.ServiceUnavailable, "MANUTENCAO", "Em manutenção.") : null;
        using var ciclo = amb.CriarCiclo();
        Assert.Equal(DesfechoHandshake.Regressao, (await ciclo.HandshakeAsync(Ct)).Desfecho);
        Assert.Equal(50, (await EventosAsync(amb)).Count);

        // A sangria, o fechamento, a auditoria: o evento do caixa no meio não bate no índice único da sequência.
        var sessao = CaixaDaFixture.SessaoAberta();
        var abertura = CaixaDaFixture.Abertura();
        await new Data.Repositorios.RepositorioCaixa(amb.Fabrica, amb.Relogio)
            .AbrirAsync(sessao, abertura, Eventos.FabricaEventosCaixa.CaixaAberto(sessao, abertura, null, Guid.CreateVersion7()), Ct);
        var doCaixa = (await EventosAsync(amb)).Single(e => e.Tipo == "caixa.aberto");
        Assert.Equal(121L, doCaixa.SequenciaTerminal);
        Assert.Equal(DesfechoPush.ReidratacaoPendente, (await amb.Envio.EnviarAsync(Ct)).Desfecho);

        amb.Api.AoRecuperar = null;
        Assert.Equal(DesfechoHandshake.Liberado, (await ciclo.HandshakeAsync(Ct)).Desfecho);
        Assert.Equal(121, (await EventosAsync(amb)).Count);
        Assert.Equal(121L, (await EventosAsync(amb)).Single(e => e.Id == doCaixa.Id).SequenciaTerminal);
        Assert.Equal(121L, Sequencia(amb, SequenciaLocal.Evento));
        Assert.Equal(DesfechoPush.Enviado, (await amb.Envio.EnviarAsync(Ct)).Desfecho);
        Assert.Equal(121L, amb.Api.UltimaSequenciaRecebida);
    }

    [Fact]
    public async Task Empresa_suspensa_reidrata_depois_da_regressao_do_push_e_o_push_volta()
    {
        using var amb = await AtivadoAsync();
        // A nuvem tem 1 e 2 (o banco perdeu); o caixa gravou a 1 de novo com outro evento. Empresa suspensa: o estado dá 403.
        var perdido1 = NaNuvem(amb, 1, "caixa.aberto", "sessao_caixa", Sessao, Payload("caixa.aberto.payload.json"));
        var perdido2 = NaNuvem(amb, 2, "auditoria.registros", "auditoria", Guid.CreateVersion7(), new JsonObject { ["registros"] = new JsonArray(), ["logins"] = new JsonArray() });
        var local = await InserirAsync(amb, 1);
        amb.Api.EmpresaBloqueada = "EMPRESA_SUSPENSA";
        using var ciclo = amb.CriarCiclo(new OpcoesSincronizacao { Debounce = TimeSpan.Zero });
        ciclo.Iniciar();

        // O push leva 409 REGRESSAO_DETECTADA; o handshake recusado com 403 reidrata pelo recuperar (aceito na suspensão) e
        // o evento do caixa sobe em 3.
        await AmbienteSync.EsperarAsync(() => Task.FromResult(amb.Api.EventosRecebidos.TryGetValue(local, out var e) && e["sequencia"]!.GetValue<long>() == 3),
            "evento do caixa aceito depois dos da nuvem");
        Assert.Equal([0L], amb.Api.ConsultasRecuperar);
        Assert.Equal(EstadoTerminalSync.Regressao, ciclo.Situacao.Terminal);
        var eventos = await EventosAsync(amb);
        Assert.Equal([perdido1, perdido2, local], eventos.Select(e => e.Id));
        Assert.Null(await PendenteAsync(amb));

        // Reativada: o handshake aplica a regra 22.1 (regressão, salto) e libera as vendas.
        amb.Api.EmpresaBloqueada = null;
        Assert.Equal(DesfechoHandshake.Liberado, (await ciclo.HandshakeAsync(Ct)).Desfecho);
        Assert.Equal(EstadoTerminalSync.Ativo, ciclo.Situacao.Terminal);
        Assert.Equal(1L, amb.Escalar("select count(*) from log_local where mensagem like 'Recuperação 22.1 (regressao)%'"));
    }

    private static async Task<ReidratacaoPendente?> PendenteAsync(AmbienteSync amb)
    {
        await using var db = amb.Fabrica.CreateDbContext();
        return await ReidratacaoLocal.PendenteAsync(db, Ct);
    }

    [Fact]
    public async Task Restaurado_com_eventos_offline_leva_os_do_caixa_para_depois_dos_da_nuvem()
    {
        using var amb = await AtivadoAsync();
        // O banco restaurado é de antes das sequências 1 e 2, que a nuvem recebeu (e o caixa perdeu); offline, o caixa
        // gravou a 1 e a 2 de novo com outros eventos (o modo restaurado não sabe o que a nuvem tem).
        var perdido1 = NaNuvem(amb, 1, "caixa.aberto", "sessao_caixa", Sessao, Payload("caixa.aberto.payload.json"));
        var perdido2 = NaNuvem(amb, 2, "auditoria.registros", "auditoria", Guid.CreateVersion7(), new JsonObject { ["registros"] = new JsonArray(), ["logins"] = new JsonArray() });
        await amb.Terminal.GravarConfiguracaoAsync(ChavesConfiguracaoTerminal.RestauracaoPendente,
            new RestauracaoPendente(amb.Relogio.Agora, "pdv-20261104-100000-000-periodico.db.gz", false, 0, amb.Relogio.Agora.AddHours(-2)), ct: Ct);
        var local1 = await InserirAsync(amb, 1);
        var local2 = await InserirAsync(amb, 2);

        // Sem regressão aparente (local 2 = nuvem 2): é a restauração pendente que manda reidratar desde a sequência do backup.
        using var ciclo = amb.CriarCiclo();
        Assert.Equal(DesfechoHandshake.Liberado, (await ciclo.HandshakeAsync(Ct)).Desfecho);
        Assert.Equal([0L], amb.Api.ConsultasRecuperar);
        var eventos = await EventosAsync(amb);
        Assert.Equal(
            [(perdido1, 1L, StatusEventoSaida.Confirmado), (perdido2, 2L, StatusEventoSaida.Confirmado),
                (local1, 3L, StatusEventoSaida.Pendente), (local2, 4L, StatusEventoSaida.Pendente)],
            eventos.Select(e => (e.Id, e.SequenciaTerminal, e.Status)));
        Assert.Equal(4L, Sequencia(amb, SequenciaLocal.Evento));
        Assert.Null(await amb.Terminal.ObterConfiguracaoAsync<RestauracaoPendente>(ChavesConfiguracaoTerminal.RestauracaoPendente, Ct));

        // O push manda os do caixa em 3 e 4: aplicados, nada duplicado.
        Assert.Equal(DesfechoPush.Enviado, (await amb.Envio.EnviarAsync(Ct)).Desfecho);
        Assert.Equal(3L, amb.Api.EventosRecebidos[local1]["sequencia"]!.GetValue<long>());
        Assert.Equal(4L, amb.Api.EventosRecebidos[local2]["sequencia"]!.GetValue<long>());
        Assert.Equal(4, amb.Api.EventosRecebidos.Count);
    }

    [Fact]
    public async Task Venda_salva_como_orcamento_continua_encerrada_e_fora_da_subida_depois_da_reidratacao()
    {
        // F3-B73 (README do PDV › decisão 144): o banco restaurado tem a venda encerrada como orçamento (o excluido_em, nenhum
        // evento dela) e o orcamento.criado_no_caixa ainda a subir. A reidratação não a traz de volta à tela nem lhe dá
        // evento; o do orçamento vai para depois dos da nuvem, ainda pendente, com o número pendente na linha local.
        using var amb = await AtivadoAsync();
        var agora = amb.Relogio.Agora;
        await using (var db = amb.Fabrica.CreateDbContext())
        {
            db.SessoesCaixa.Add(new SessaoCaixaRegistro
            {
                Id = Sessao,
                LojaId = ApiFalsa.LojaId,
                CaixaId = ApiFalsa.CaixaId,
                NumeroCaixa = 2,
                TerminalId = Guid.CreateVersion7(),
                OperadorId = Guid.CreateVersion7(),
                DiaOperacional = DateOnly.FromDateTime(agora.UtcDateTime),
                AbertaEm = agora,
                FundoTroco = 0m,
            });
            await db.SaveChangesAsync(Ct);
        }

        var repo = new Data.Repositorios.RepositorioVendas(amb.Fabrica, amb.Relogio);
        var operador = Guid.CreateVersion7();
        var contexto = new ContextoVenda(Guid.CreateVersion7(), ApiFalsa.LojaId, 1, ApiFalsa.CaixaId, 2, Sessao);
        var venda = Venda.Iniciar(Guid.CreateVersion7(), await repo.ReservarNumeroVendaAsync(Ct), contexto, operador, agora);
        venda.AdicionarItem(new Core.Produtos.ProdutoResolvido(new Core.Produtos.ProdutoVenda(Guid.CreateVersion7(), 1, null, "ÁGUA CRYSTAL 500ML", "UN", 2.50m)),
            4m, "1", agora);
        await repo.SalvarEmAndamentoAsync(venda, ct: Ct);
        var conteudo = OrcamentoDaVenda.Montar(venda);
        var orcamento = new NovoOrcamento(
            Guid.CreateVersion7(), ApiFalsa.LojaId, null, "CLIENTE DE TESTE", null, null, DateOnly.FromDateTime(agora.UtcDateTime), 15, null, null, 0m, null,
            conteudo.SubtotalBruto, conteudo.Total, null, null, contexto.TerminalId, conteudo.Itens);
        var evento = new EventoParaOutbox(IdGerador.Novo(), "orcamento.criado_no_caixa", 1, "orcamento", orcamento.Id, agora, "{}", new string('0', 64))
        {
            UsuarioId = operador,
        };
        await repo.EncerrarComoOrcamentoAsync(venda, orcamento, evento, new RegistroAuditoria("criar", operador, "orcamentos", orcamento.Id, "Venda salva como orçamento"), Ct);

        // A nuvem tem a sequência 1 (perdida com o banco); a restauração pendente manda reidratar desde o backup.
        var perdido = NaNuvem(amb, 1, "auditoria.registros", "auditoria", Guid.CreateVersion7(), new JsonObject { ["registros"] = new JsonArray(), ["logins"] = new JsonArray() });
        await amb.Terminal.GravarConfiguracaoAsync(ChavesConfiguracaoTerminal.RestauracaoPendente,
            new RestauracaoPendente(agora, "pdv-20261229-100000-000-periodico.db.gz", false, 0, agora.AddHours(-2)), ct: Ct);
        using var ciclo = amb.CriarCiclo();
        Assert.Equal(DesfechoHandshake.Liberado, (await ciclo.HandshakeAsync(Ct)).Desfecho);
        Assert.Equal([0L], amb.Api.ConsultasRecuperar);

        var eventos = await EventosAsync(amb);
        Assert.Equal([(perdido, 1L, StatusEventoSaida.Confirmado), (evento.Id, 2L, StatusEventoSaida.Pendente)],
            eventos.Select(e => (e.Id, e.SequenciaTerminal, e.Status)));
        Assert.DoesNotContain(eventos, e => e.AgregadoId == venda.Id);
        await using (var db = amb.Fabrica.CreateDbContext())
        {
            var linha = await db.Vendas.AsNoTracking().SingleAsync(v => v.Id == venda.Id, Ct);
            Assert.Equal(StatusVenda.EmAndamento, linha.Status);
            Assert.NotNull(linha.ExcluidoEm);
            Assert.Equal(Data.Repositorios.ConsultasVendaLocal.CodigoOrcamentoPendente, (await db.Set<OrcamentoRegistro>().AsNoTracking().SingleAsync(Ct)).Codigo);
        }

        Assert.Null(await new Data.Repositorios.RepositorioVendas(amb.Fabrica, amb.Relogio).ObterVendaAtualAsync(Ct));
    }

    [Fact]
    public async Task Prova_de_que_nada_se_perdeu_dispensa_o_salto_e_sem_ela_a_restauracao_salta()
    {
        using var amb = await AtivadoAsync();
        // O backup de saída conferido, sem heartbeat depois dele e com os números locais à frente da nuvem: sem salto.
        var heartbeat = DateTimeOffset.Parse("2026-10-29T17:45:00.402Z", System.Globalization.CultureInfo.InvariantCulture);
        await amb.Terminal.GravarConfiguracaoAsync(ChavesConfiguracaoTerminal.RestauracaoPendente,
            new RestauracaoPendente(amb.Relogio.Agora, "pdv-saida.db.gz", true, 0, heartbeat.AddMinutes(1)), ct: Ct);
        using var ciclo = amb.CriarCiclo();
        Assert.Equal(DesfechoHandshake.Liberado, (await ciclo.HandshakeAsync(Ct)).Desfecho);
        Assert.Equal(1126L, Sequencia(amb, SequenciaLocal.Venda));
        Assert.Equal(1L, amb.Escalar($"select count(*) from log_local where mensagem like 'Recuperação 22.1 ({RegraRestauracao.MotivoProva})%'"));
        Assert.Null(await amb.Terminal.ObterConfiguracaoAsync<RestauracaoPendente>(ChavesConfiguracaoTerminal.RestauracaoPendente, Ct));

        // Heartbeat depois do backup (o app rodou depois dele): a mesma restauração salta.
        await amb.Terminal.GravarConfiguracaoAsync(ChavesConfiguracaoTerminal.RestauracaoPendente,
            new RestauracaoPendente(amb.Relogio.Agora, "pdv-saida.db.gz", true, 0, heartbeat.AddMinutes(-1)), ct: Ct);
        Assert.Equal(DesfechoHandshake.Liberado, (await ciclo.HandshakeAsync(Ct)).Desfecho);
        Assert.Equal(1126L + SaltoNumeracao.Margem, Sequencia(amb, SequenciaLocal.Venda));

        // O modo restaurado já saltou offline e a nuvem não conhece número acima do local: não salta de novo.
        await amb.Terminal.GravarConfiguracaoAsync(ChavesConfiguracaoTerminal.RestauracaoPendente,
            new RestauracaoPendente(amb.Relogio.Agora, "pdv.db.gz", false, 0, null, amb.Relogio.Agora), ct: Ct);
        Assert.Equal(DesfechoHandshake.Liberado, (await ciclo.HandshakeAsync(Ct)).Desfecho);
        Assert.Equal(1126L + SaltoNumeracao.Margem, Sequencia(amb, SequenciaLocal.Venda));
        Assert.Equal(1L, amb.Escalar($"select count(*) from log_local where mensagem like 'Recuperação 22.1 ({RegraRestauracao.MotivoSaltoOffline})%'"));
    }

    [Fact]
    public async Task Perda_provavel_salta_e_leva_a_sequencia_ate_a_informada()
    {
        using var amb = await AtivadoAsync();
        // O terminal informou a venda 1500 e a sequência 9 por heartbeat; o banco local ficou na 1126 e na 0.
        amb.Api.AoEstado = _ =>
        {
            var estado = JsonNode.Parse(ApiFalsa.Fixture("estado.resposta.json"))!.AsObject();
            estado["terminal"]!["id"] = amb.Api.TerminalId.ToString("D");
            estado["sequencia_terminal"]!["ultima_recebida"] = 0;
            estado["informado_pelo_terminal"]!["ultima_sequencia_gerada"] = 9;
            estado["numeracoes"]!["venda"]!["ultimo_numero"] = 1500;
            estado["versoes_schema"] = JsonSerializer.SerializeToNode(amb.Api.VersoesSchema);
            return new HttpResponseMessage(HttpStatusCode.OK) { Content = new StringContent(estado.ToJsonString(), System.Text.Encoding.UTF8, "application/json") };
        };
        using var ciclo = amb.CriarCiclo();
        Assert.Equal(DesfechoHandshake.Liberado, (await ciclo.HandshakeAsync(Ct)).Desfecho);
        Assert.Empty(amb.Api.ConsultasRecuperar);
        Assert.Equal(1500L + SaltoNumeracao.Margem, Sequencia(amb, SequenciaLocal.Venda));
        // Os eventos 1..9 nunca chegaram: a próxima sequência é a 10, e a 1..9 vira a lacuna que o supervisor declara (8.6).
        Assert.Equal(9L, Sequencia(amb, SequenciaLocal.Evento));
        Assert.Equal(DesfechoHandshake.Liberado, (await ciclo.HandshakeAsync(Ct)).Desfecho);
        Assert.Equal(1500L + SaltoNumeracao.Margem, Sequencia(amb, SequenciaLocal.Venda));
    }

    private static async Task<Guid> InserirAsync(AmbienteSync amb, long sequencia)
    {
        var id = IdGerador.Novo();
        await using var db = amb.Fabrica.CreateDbContext();
        var seq = await db.SequenciasLocais.SingleAsync(s => s.Chave == SequenciaLocal.Evento, Ct);
        seq.UltimoValor = Math.Max(seq.UltimoValor, sequencia);
        var payload = Jcs.Serializar(new JsonObject { ["registros"] = new JsonArray(), ["logins"] = new JsonArray() });
        db.EventosSaida.Add(new EventoSaida
        {
            Id = id,
            SequenciaTerminal = sequencia,
            Tipo = "auditoria.registros",
            AgregadoTipo = "auditoria",
            AgregadoId = Guid.CreateVersion7(),
            OcorridoEm = amb.Relogio.Agora,
            CriadoEm = amb.Relogio.Agora,
            Payload = payload,
            PayloadSha256 = Jcs.Sha256Hex(payload),
            Status = StatusEventoSaida.Pendente,
        });
        await db.SaveChangesAsync(Ct);
        return id;
    }
}
