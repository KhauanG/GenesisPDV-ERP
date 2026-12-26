using System.Text.Json.Nodes;
using Avalonia.Headless.XUnit;
using Avalonia.Input;
using GenesisPDV.App.Servicos;
using GenesisPDV.App.ViewModels;
using GenesisPDV.Core.Atalhos;
using GenesisPDV.Core.Caixa;
using GenesisPDV.Core.Comum;
using GenesisPDV.Core.Vales;
using GenesisPDV.Core.Vendas;
using GenesisPDV.Data;
using GenesisPDV.Data.Entidades;
using GenesisPDV.Data.Repositorios;
using GenesisPDV.Hardware.Impressora;
using GenesisPDV.Sync.Protocolo;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;

namespace GenesisPDV.App.Tests;

/// <summary>
/// A troca no caixa (Ctrl+T; PDV 23; F3-B47), no terminal de demonstração (o recurso sempre disponível e sem nuvem): os
/// critérios 23.3 nº 1 a 3 — a troca por vale com o vale impresso usado na venda seguinte, a troca imediata pagando a venda
/// nova com o mesmo vale (a dependência <c>{troca}</c> e o restante impresso), a devolução em dinheiro com a saída da gaveta;
/// o cancelamento da venda trocada barrado (D228), o estoque estimado, o resumo do turno, a 2ª via com os mesmos dígitos e
/// o conteúdo apagado no fechamento (D226); sem a venda de origem, só vale e com <c>pdv.troca.fora_prazo</c> (D224: o
/// Encarregado tem, o Supervisor não). Sem o recurso (um terminal real antes do anúncio), o Ctrl+T bipa.
/// </summary>
public class TrocaCaixaTelasTests
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static ServicoVenda Servico(AmbienteUi pdv) => pdv.Servicos.GetRequiredService<ServicoVenda>();

    private static PdvDbContext Banco(AmbienteUi pdv) => pdv.Servicos.GetRequiredService<FabricaPdvDb>().CreateDbContext();

    /// <summary>Uma venda de 2 unidades de "0044" paga em dinheiro (a venda de origem da troca).</summary>
    private static async Task<ResultadoFinalizacao> VenderAsync(AmbienteUi pdv)
    {
        var servico = Servico(pdv);
        await pdv.EntrarCodigoAsync("0044");
        await pdv.EntrarCodigoAsync("0044");
        await servico.IniciarPagamentoAsync(Ct);
        var dinheiro = Assert.Single(await servico.FormasPagamentoAsync(Ct), f => f.TipoForma == "dinheiro");
        return (await servico.LancarPagamentoAsync(dinheiro, servico.Atual!.Falta, ct: Ct))!;
    }

    private static async Task<VendaParaTroca> LocalizarAsync(AmbienteUi pdv, ResultadoFinalizacao venda) =>
        Assert.Single(await Servico(pdv).LocalizarVendasTrocaAsync(venda.Venda.NumeroExibicao, Ct));

    private static PedidoTroca Pedido(VendaParaTroca origem, decimal quantidade, string resolucao, string destino = DestinoTroca.Estoque)
    {
        // A primeira linha que ainda tem a quantidade a devolver (cada leitura do "0044" é uma linha).
        var item = origem.Venda.Itens.First(i => RegrasTroca.Devolvivel(i) >= quantidade);
        return new PedidoTroca(origem, [RegrasTroca.Escolher(item, quantidade, destino)], resolucao, "Produto com defeito", null);
    }

    /// <summary>Os 4 dígitos que o vale impresso traz (só ali existem: o caixa grava só o resumo).</summary>
    private static async Task<string> DigitosImpressosAsync(AmbienteUi pdv, Guid valeId)
    {
        await using var db = Banco(pdv);
        var conteudo = await db.FilaImpressao.AsNoTracking().Where(f => f.TipoDocumento == "vale" && f.ReferenciaId == valeId).Select(f => f.Conteudo).SingleAsync(Ct);
        var linha = RenderizadorEscPos.Renderizar(conteudo).Single(l => l.StartsWith(LayoutVale.RotuloConferencia, StringComparison.Ordinal));
        return linha[LayoutVale.RotuloConferencia.Length..].Trim();
    }

    private static IEnumerable<string> Textos(JsonNode? no) => no switch
    {
        JsonObject o => o.SelectMany(p => Textos(p.Value)),
        JsonArray a => a.SelectMany(Textos),
        JsonValue v when v.TryGetValue<string>(out var s) => [s],
        _ => [],
    };

    [AvaloniaFact]
    public async Task Troca_por_vale_imprime_o_vale_que_paga_a_venda_seguinte_sem_os_digitos_no_evento()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        // O CARLOS (master) troca sem liberação; a MARIA (perfil Operador) não tem pdv.troca.realizar.
        await pdv.AtivarDemonstracaoELogarAsync("2", "4321");
        await ValeCaixaTelasTests.PrepararAsync(pdv);
        var servico = Servico(pdv);
        var venda = await VenderAsync(pdv);
        var produto = venda.Venda.Itens[0].ProdutoId;
        var consultas = pdv.Servicos.GetRequiredService<ConsultasVendaLocal>();
        var antes = (await consultas.SaldosEstimadosAsync([produto], Ct)).GetValueOrDefault(produto);

        var origem = await LocalizarAsync(pdv, venda);
        Assert.False(origem.ForaDoPrazo);
        var resultado = await servico.RegistrarTrocaAsync(Pedido(origem, 1m, ResolucaoTroca.ValeTroca), null, Ct);
        Assert.NotNull(resultado.CodigoVale);
        Assert.Null(servico.CreditoTrocaPendente);
        // Duas telas sobre a mesma venda (a origem lida antes desta troca, a linha ainda com nada devolvido): a regra passa,
        // e o banco confere o vendido − o já devolvido na gravação.
        Assert.Equal(1m, RegrasTroca.Devolvivel(origem.Venda.Itens[0]));
        Assert.Equal(RepositorioCaixa.MensagemTrocaAcimaDoDevolvivel,
            (await Assert.ThrowsAsync<RegraNegocioException>(() => servico.RegistrarTrocaAsync(Pedido(origem, 1m, ResolucaoTroca.ValeTroca), null, Ct))).Message);

        await using var db = Banco(pdv);
        var evento = await db.EventosSaida.AsNoTracking().SingleAsync(e => e.Tipo == "troca.registrada", Ct);
        var payload = JsonNode.Parse(evento.Payload)!;
        var vale = payload["vales"]![0]!;
        var valeId = Guid.Parse(vale["id"]!.GetValue<string>());
        Assert.Equal(resultado.CodigoVale, vale["codigo"]!.GetValue<string>());
        var digitos = await DigitosImpressosAsync(pdv, valeId);
        Assert.Matches("^[0-9]{4}$", digitos);
        Assert.True(ConferenciaVale.Conferir(resultado.CodigoVale!, digitos, vale["conferencia_hash"]!.GetValue<string>()));
        // Os dígitos nunca vão ao evento, à auditoria nem à linha do vale (só o resumo).
        Assert.DoesNotContain(digitos, Textos(payload));
        Assert.DoesNotContain(await db.LogAuditoriaLocal.AsNoTracking().Select(a => a.Descricao).ToListAsync(Ct), d => d != null && d.Contains(digitos, StringComparison.Ordinal));
        Assert.Equal(ResolucaoTroca.ValeTroca, payload["trocas"]!["resolucao"]!.GetValue<string>());

        // O item voltou ao estoque estimado (destino estoque); a venda trocada não se cancela no caixa (D228).
        Assert.Equal(antes + 1m, (await consultas.SaldosEstimadosAsync([produto], Ct)).GetValueOrDefault(produto));
        // A venda trocada que se cancela mesmo assim (o venda.cancelada que já estava na fila): volta só o vendido − o
        // devolvido pela troca (a troca já devolveu o resto), sem contar o item trocado duas vezes.
        await using (var cancelada = Banco(pdv))
        {
            var agora = DateTimeOffset.UtcNow;
            var falso = new EventoSaida
            {
                Id = Guid.CreateVersion7(),
                SequenciaTerminal = await cancelada.EventosSaida.MaxAsync(e => e.SequenciaTerminal, Ct) + 1000,
                Tipo = "venda.cancelada",
                AgregadoTipo = "venda",
                AgregadoId = venda.Venda.Id,
                OcorridoEm = agora,
                CriadoEm = agora,
                Payload = "{}",
                PayloadSha256 = new string('0', 64),
                Status = StatusEventoSaida.Pendente,
            };
            cancelada.EventosSaida.Add(falso);
            await cancelada.SaveChangesAsync(Ct);
            Assert.Equal(antes + 2m, (await consultas.SaldosEstimadosAsync([produto], Ct)).GetValueOrDefault(produto));
            cancelada.EventosSaida.Remove(falso);
            await cancelada.SaveChangesAsync(Ct);
        }

        Assert.Equal(RepositorioCaixa.MensagemVendaComTroca,
            (await Assert.ThrowsAsync<RegraNegocioException>(() => servico.PrepararCancelamentoAsync(venda.Venda.Id, Ct))).Message);

        // O resumo do turno conta a troca e o vale emitido.
        var repositorio = pdv.Servicos.GetRequiredService<RepositorioCaixa>();
        var sessao = pdv.Servicos.GetRequiredService<SessaoTerminal>().SessaoCaixa!;
        var resumo = (await repositorio.ApurarAsync(sessao.Id, Ct)).Resumo;
        Assert.Equal((1, resultado.Valor), (resumo.QtdTrocas, resumo.TotalValesEmitidos));

        // Critério 23.3: o vale impresso paga a venda seguinte (o vale local que a nuvem ainda não conhece, pelo espelho).
        await pdv.EntrarCodigoAsync("0044");
        await pdv.EntrarCodigoAsync("0044");
        await servico.IniciarPagamentoAsync(Ct);
        var forma = Assert.Single(await servico.FormasPagamentoAsync(Ct), f => f.Id == ValeCaixaTelasTests.FormaVale);
        var preparado = await servico.PrepararValeAsync(forma, resultado.CodigoVale!, digitos, resultado.Valor, Ct);
        Assert.Equal(resultado.Valor, preparado.Vale.Saldo);
        await servico.LancarPagamentoAsync(forma, resultado.Valor, vale: preparado, ct: Ct);
        var dinheiro = Assert.Single(await servico.FormasPagamentoAsync(Ct), f => f.TipoForma == "dinheiro");
        Assert.NotNull(await servico.LancarPagamentoAsync(dinheiro, servico.Atual!.Falta, ct: Ct));
        Assert.Equal(0m, await pdv.Servicos.GetRequiredService<RepositorioVales>().SaldoEstimadoAsync(valeId, Ct));
        // SYNC 8.5: a venda paga com o vale impresso de uma troca ainda não refletida declara a dependência {troca}.
        await using (var aposVenda = Banco(pdv))
        {
            var seguinte = await aposVenda.EventosSaida.AsNoTracking().Where(e => e.Tipo == "venda.finalizada").OrderBy(e => e.SequenciaTerminal).LastAsync(Ct);
            Assert.Contains(evento.AgregadoId.ToString(), seguinte.Dependencias, StringComparison.Ordinal);
            Assert.Contains("\"troca\"", seguinte.Dependencias, StringComparison.Ordinal);
        }

        // D226: o vale que já saiu impresso não tem 2ª via (perdido: cancela e emite outro).
        Assert.Contains("já saiu impresso",
            (await Assert.ThrowsAsync<RegraNegocioException>(() => servico.ReimprimirValeAsync(resultado.CodigoVale!, null, Ct))).Message, StringComparison.Ordinal);

        // A impressão que falhou: a 2ª via sai do conteúdo da fila, com os mesmos dígitos e a auditoria reimpressao, e
        // substitui o original (o F7 não o imprime de novo); no fechamento, o conteúdo some.
        await using (var falha = Banco(pdv))
        {
            var original = await falha.FilaImpressao.SingleAsync(f => f.TipoDocumento == "vale", Ct);
            original.Status = "falhou";
            await falha.SaveChangesAsync(Ct);
        }

        await servico.ReimprimirValeAsync(resultado.CodigoVale!, null, Ct);
        await using (var depois = Banco(pdv))
        {
            var via = await depois.FilaImpressao.AsNoTracking().SingleAsync(f => f.TipoDocumento == RepositorioCaixa.TipoDocumentoValeSegundaVia, Ct);
            Assert.Contains(digitos, RenderizadorEscPos.RenderizarTexto(via.Conteudo), StringComparison.Ordinal);
            Assert.Equal("cancelado", (await depois.FilaImpressao.AsNoTracking().SingleAsync(f => f.TipoDocumento == "vale", Ct)).Status);
            Assert.True(await depois.LogAuditoriaLocal.AnyAsync(a => a.Acao == "reimpressao" && a.RegistroId == valeId, Ct));
            foreach (var f in await depois.FilaImpressao.Where(f => f.TipoDocumento == "vale" || f.TipoDocumento == RepositorioCaixa.TipoDocumentoValeSegundaVia).ToListAsync(Ct))
            {
                f.Status = "impresso";
            }

            await depois.SaveChangesAsync(Ct);
        }

        Assert.Equal(2, await repositorio.LimparConteudoValesAsync(fechamento: true, Ct));
        Assert.Empty((await repositorio.OriginalValeAsync(valeId, Ct))!);
        Assert.Contains("não está mais neste caixa",
            (await Assert.ThrowsAsync<RegraNegocioException>(() => servico.ReimprimirValeAsync(resultado.CodigoVale!, null, Ct))).Message, StringComparison.Ordinal);
    }

    [AvaloniaFact]
    public async Task Troca_imediata_paga_a_venda_nova_com_o_mesmo_vale_e_imprime_o_restante()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        // O CARLOS (master) troca sem liberação; a MARIA (perfil Operador) não tem pdv.troca.realizar.
        await pdv.AtivarDemonstracaoELogarAsync("2", "4321");
        await ValeCaixaTelasTests.PrepararAsync(pdv);
        var servico = Servico(pdv);
        var venda = await VenderAsync(pdv);
        var origem = await LocalizarAsync(pdv, venda);

        var consultas = pdv.Servicos.GetRequiredService<ConsultasVendaLocal>();
        var produtoTrocado = venda.Venda.Itens[0].ProdutoId;
        var antes = (await consultas.SaldosEstimadosAsync([produtoTrocado], Ct)).GetValueOrDefault(produtoTrocado);
        var resultado = await servico.RegistrarTrocaAsync(Pedido(origem, 1m, ResolucaoTroca.TrocaImediata, DestinoTroca.Avaria), null, Ct);
        var credito = Assert.IsType<CreditoTroca>(servico.CreditoTrocaPendente);
        // Destino avaria (MD 4.5): o item trocado não volta ao estoque estimado.
        Assert.Equal(antes, (await consultas.SaldosEstimadosAsync([produtoTrocado], Ct)).GetValueOrDefault(produtoTrocado));
        Assert.Equal((resultado.CodigoVale, resultado.Valor), (credito.Codigo, credito.Valor));
        await using (var db = Banco(pdv))
        {
            // O vale ainda não saiu: sai depois da venda nova, com o restante.
            Assert.False(await db.FilaImpressao.AnyAsync(f => f.TipoDocumento == "vale", Ct));
        }

        // A venda nova paga parte com o mesmo vale, sem digitar os dígitos (o caixa os tem).
        await pdv.EntrarCodigoAsync("0044");
        await servico.IniciarPagamentoAsync(Ct);
        var forma = Assert.Single(await servico.FormasPagamentoAsync(Ct), f => f.Id == ValeCaixaTelasTests.FormaVale);
        var parte = decimal.Round(servico.Atual!.Total / 2m, 2);
        Assert.True(parte < credito.Valor);
        var preparado = await servico.PrepararValeAsync(forma, credito.Codigo, null, parte, Ct);
        await servico.LancarPagamentoAsync(forma, parte, vale: preparado, ct: Ct);
        var dinheiro = Assert.Single(await servico.FormasPagamentoAsync(Ct), f => f.TipoForma == "dinheiro");
        Assert.NotNull(await servico.LancarPagamentoAsync(dinheiro, servico.Atual!.Falta, ct: Ct));
        Assert.Null(servico.CreditoTrocaPendente);

        await using var depois = Banco(pdv);
        var eventos = await depois.EventosSaida.AsNoTracking().OrderBy(e => e.SequenciaTerminal).ToListAsync(Ct);
        var troca = eventos.Single(e => e.Tipo == "troca.registrada");
        var nova = eventos.Last(e => e.Tipo == "venda.finalizada");
        // A ordem do outbox: a troca antes da venda que a declara como dependência (SYNC 8.5).
        Assert.True(troca.SequenciaTerminal < nova.SequenciaTerminal);
        Assert.Contains(troca.AgregadoId.ToString(), nova.Dependencias, StringComparison.Ordinal);
        Assert.Contains("\"troca\"", nova.Dependencias, StringComparison.Ordinal);
        // Impresso uma vez, com o restante como saldo.
        var impresso = RenderizadorEscPos.RenderizarTexto(await depois.FilaImpressao.AsNoTracking().Where(f => f.TipoDocumento == "vale").Select(f => f.Conteudo).SingleAsync(Ct));
        Assert.Contains($"R$ {Core.Numeros.NumeroBr.Dinheiro(credito.Valor - parte)}", impresso, StringComparison.Ordinal);
        // Na troca imediata o vale conta uma vez, pelo restante (o usado na venda nova sai do total emitido).
        var sessao = pdv.Servicos.GetRequiredService<SessaoTerminal>().SessaoCaixa!;
        var resumo = (await pdv.Servicos.GetRequiredService<RepositorioCaixa>().ApurarAsync(sessao.Id, Ct)).Resumo;
        Assert.Equal((1, credito.Valor - parte), (resumo.QtdTrocas, resumo.TotalValesEmitidos));
        // Destino avaria: nada volta ao estoque estimado.
        var produto = venda.Venda.Itens[0].ProdutoId;
        var payload = JsonNode.Parse(troca.Payload)!;
        Assert.All(payload["itens_troca"]!.AsArray(), i => Assert.Equal("avaria", i!["destino"]!.GetValue<string>()));
        Assert.Equal(produto.ToString(), payload["itens_troca"]![0]!["produto_id"]!.GetValue<string>());

        // O resumo diário do período e o fechamento contam a troca e o vale uma vez, pelo restante: no texto impresso e no
        // caixa.fechado (qtd_trocas, total_vales_emitidos).
        var restante = Core.Numeros.NumeroBr.Dinheiro(credito.Valor - parte);
        var caixa = pdv.Servicos.GetRequiredService<ServicoCaixa>();
        var (fuso, corte, hoje) = caixa.DiaOperacionalAtual();
        var leitura = await caixa.ResumoDiarioAsync(PeriodoResumo.PorDias(hoje, hoje, fuso, corte), imprimir: false, ct: Ct);
        Assert.Equal((1, credito.Valor - parte), (leitura.Resumo.QtdTrocas, leitura.Resumo.TotalValesEmitidos));
        Assert.Contains("Trocas:", leitura.Texto, StringComparison.Ordinal);
        Assert.Contains("Vales emitidos:", leitura.Texto, StringComparison.Ordinal);
        Assert.Contains($"R$ {restante}", leitura.Texto, StringComparison.Ordinal);
        var fechamento = await caixa.PrepararFechamentoAsync(ct: Ct);
        await caixa.ContarFechamentoAsync(fechamento, fechamento.Fechamento.FormasContadas.ToDictionary(f => f.Forma.Id, f => f.Calculado), Ct);
        var fechado = await caixa.FecharAsync(fechamento, fechamento.Fechamento.Confirmar(zeraCaixa: true, null), null, ct: Ct);
        Assert.Contains("Vales emitidos:", fechado.Relatorio, StringComparison.Ordinal);
        await using var aposFechar = Banco(pdv);
        var resumoFechado = JsonNode.Parse((await aposFechar.EventosSaida.AsNoTracking().SingleAsync(e => e.Tipo == "caixa.fechado", Ct)).Payload)!["fechamentos_caixa"]!["resumo"]!;
        Assert.Equal(1, resumoFechado["qtd_trocas"]!.GetValue<int>());
        Assert.Equal(FormatoProtocolo.Dinheiro(credito.Valor - parte), resumoFechado["total_vales_emitidos"]!.GetValue<string>());
    }

    [AvaloniaFact]
    public async Task Devolucao_em_dinheiro_sai_da_gaveta_e_sem_a_venda_so_vale_com_o_encarregado()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        await pdv.AtivarDemonstracaoELogarAsync();
        var servico = Servico(pdv);
        var venda = await VenderAsync(pdv);
        var origem = await LocalizarAsync(pdv, venda);
        var sessaoTerminal = pdv.Servicos.GetRequiredService<SessaoTerminal>();
        var logado = sessaoTerminal.Operador!;
        // Um operador só com a permissão de trocar: a devolução em dinheiro pede a liberação (D91).
        sessaoTerminal.Operador = new Operador(logado.Id, logado.Codigo, logado.Login, logado.Nome, 0m,
            Permissoes: new HashSet<string>(PermissoesPdv.PerfilOperador) { PermissoesPdv.TrocaRealizar });
        var pedido = Pedido(origem, 1m, ResolucaoTroca.Dinheiro);
        Assert.Equal(PermissoesPdv.TrocaDevolverDinheiro, servico.PermissaoParaTrocar(origem, ResolucaoTroca.Dinheiro));
        await Assert.ThrowsAsync<RegraNegocioException>(() => servico.RegistrarTrocaAsync(pedido, null, Ct));
        var encarregado = new Operador(Guid.CreateVersion7(), 7, "encarregado", "ENCARREGADO", 0m,
            Permissoes: new HashSet<string> { PermissoesPdv.TrocaRealizar, PermissoesPdv.TrocaForaPrazo, PermissoesPdv.TrocaDevolverDinheiro });
        var resultado = await servico.RegistrarTrocaAsync(pedido, new LiberacaoConcedida(encarregado, "Cliente quer o dinheiro", DateTimeOffset.UtcNow), Ct);
        Assert.Null(resultado.CodigoVale);

        await using (var db = Banco(pdv))
        {
            var movimento = await db.MovimentosCaixa.AsNoTracking().SingleAsync(m => m.Tipo == TipoMovimentoCaixa.DevolucaoTroca, Ct);
            Assert.Equal((resultado.Valor, (Guid?)resultado.TrocaId, (Guid?)encarregado.Id), (movimento.Valor, movimento.TrocaId, movimento.AutorizadoPorId));
            var payload = JsonNode.Parse((await db.EventosSaida.AsNoTracking().SingleAsync(e => e.Tipo == "troca.registrada", Ct)).Payload)!;
            Assert.Empty(payload["vales"]!.AsArray());
            Assert.Equal("devolucao_troca", payload["movimentos_caixa"]![0]!["tipo"]!.GetValue<string>());
            Assert.True(await db.LogAuditoriaLocal.AnyAsync(a => a.Acao == "liberacao" && a.RegistroId == resultado.TrocaId, Ct));
        }

        // Sem a venda de origem (D92, D220, D224): só vale, e o Supervisor de caixa não libera (o Encarregado sim).
        var codigo = venda.Venda.Itens[0].CodigoLido ?? "0044";
        var produto = await servico.ProdutoSemOrigemAsync(codigo, Ct);
        var item = new ItemTrocaEscolhido(null, produto.ProdutoId, produto.VariacaoId, null, produto.Descricao, 1m, produto.PrecoAtual, DestinoTroca.Estoque, produto.SoValor);
        Assert.Equal(PermissoesPdv.TrocaForaPrazo, servico.PermissaoParaTrocar(null, ResolucaoTroca.ValeTroca));
        Assert.Equal(RegrasTroca.Mensagem(RecusaTroca.DinheiroSemOrigem),
            (await Assert.ThrowsAsync<RegraNegocioException>(() => servico.RegistrarTrocaAsync(
                new PedidoTroca(null, [item], ResolucaoTroca.Dinheiro, "Sem cupom", null), new LiberacaoConcedida(encarregado, "sem cupom", DateTimeOffset.UtcNow), Ct))).Message);
        var supervisor = new Operador(Guid.CreateVersion7(), 8, "supervisor", "SUPERVISOR", 0m,
            Permissoes: new HashSet<string> { PermissoesPdv.Supervisor, PermissoesPdv.TrocaRealizar, PermissoesPdv.TrocaDevolverDinheiro });
        Assert.StartsWith("Liberação negada",
            (await Assert.ThrowsAsync<RegraNegocioException>(() => servico.RegistrarTrocaAsync(
                new PedidoTroca(null, [item], ResolucaoTroca.ValeTroca, "Sem cupom", null), new LiberacaoConcedida(supervisor, "sem cupom", DateTimeOffset.UtcNow), Ct))).Message,
            StringComparison.Ordinal);
        var semOrigem = await servico.RegistrarTrocaAsync(
            new PedidoTroca(null, [item with { ValorTotal = produto.PrecoAtual }], ResolucaoTroca.ValeTroca, "Sem cupom", null),
            new LiberacaoConcedida(encarregado, "sem cupom", DateTimeOffset.UtcNow), Ct);
        Assert.NotNull(semOrigem.CodigoVale);
    }

    /// <summary>Os textos impressos dos vales de <paramref name="valeId"/> (o trabalho <c>vale</c> da fila).</summary>
    [AvaloniaFact]
    public async Task Vale_da_troca_cancelado_na_mesma_sessao_sai_da_soma_do_resumo_e_do_caixa_fechado()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        await pdv.AtivarDemonstracaoELogarAsync("2", "4321", "100");
        await ValeCaixaTelasTests.PrepararAsync(pdv);
        var servico = Servico(pdv);
        var venda = await VenderAsync(pdv);
        var repositorio = pdv.Servicos.GetRequiredService<RepositorioCaixa>();
        var sessao = pdv.Servicos.GetRequiredService<SessaoTerminal>().SessaoCaixa!;

        // A troca por vale-troca (impresso) e o vale cancelado pelo F11 › C › 3 na mesma sessão: a troca fica, o vale sai
        // da soma (README do PDV › decisão 134).
        var porVale = await servico.RegistrarTrocaAsync(Pedido(await LocalizarAsync(pdv, venda), 1m, ResolucaoTroca.ValeTroca), null, Ct);
        var antes = (await repositorio.ApurarAsync(sessao.Id, Ct)).Resumo;
        Assert.Equal((1, porVale.Valor), (antes.QtdTrocas, antes.TotalValesEmitidos));
        var cancelar = await servico.ConsultarValeCancelamentoAsync(porVale.CodigoVale!, Ct);
        Assert.Equal(porVale.TrocaId, cancelar.TrocaDoVale);
        await servico.CancelarValeAsync(cancelar, "Cliente desistiu do vale", null, Ct);
        var resumo = (await repositorio.ApurarAsync(sessao.Id, Ct)).Resumo;
        Assert.Equal((1, 0m), (resumo.QtdTrocas, resumo.TotalValesEmitidos));
        await using (var db = Banco(pdv))
        {
            // A troca ainda subindo é dependência do vale.cancelado (SYNC 8.5).
            var cancelado = await db.EventosSaida.AsNoTracking().SingleAsync(e => e.Tipo == "vale.cancelado", Ct);
            Assert.Contains(porVale.TrocaId.ToString(), cancelado.Dependencias, StringComparison.Ordinal);
        }

        var caixa = pdv.Servicos.GetRequiredService<ServicoCaixa>();
        var fechamento = await caixa.PrepararFechamentoAsync(ct: Ct);
        await caixa.ContarFechamentoAsync(fechamento, fechamento.Fechamento.FormasContadas.ToDictionary(f => f.Forma.Id, f => f.Calculado), Ct);
        await caixa.FecharAsync(fechamento, fechamento.Fechamento.Confirmar(zeraCaixa: true, null), null, ct: Ct);
        await using var aposFechar = Banco(pdv);
        var resumoFechado = JsonNode.Parse((await aposFechar.EventosSaida.AsNoTracking().SingleAsync(e => e.Tipo == "caixa.fechado", Ct)).Payload)!["fechamentos_caixa"]!["resumo"]!;
        Assert.Equal((1, "0.00"), (resumoFechado["qtd_trocas"]!.GetValue<int>(), resumoFechado["total_vales_emitidos"]!.GetValue<string>()));
    }

    [AvaloniaFact]
    public async Task Credito_pendente_da_troca_imediata_nao_se_resgata_em_dinheiro()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        await pdv.AtivarDemonstracaoELogarAsync("2", "4321", "100");
        await ValeCaixaTelasTests.PrepararAsync(pdv);
        var servico = Servico(pdv);
        var venda = await VenderAsync(pdv);

        // O crédito que ainda não saiu sairia impresso depois com o valor inteiro: como no cancelamento, recusado na
        // leitura e na confirmação, e o crédito continua pendente.
        var imediata = await servico.RegistrarTrocaAsync(Pedido(await LocalizarAsync(pdv, venda), 1m, ResolucaoTroca.TrocaImediata), null, Ct);
        var credito = Assert.IsType<CreditoTroca>(servico.CreditoTrocaPendente);
        var mensagem = $"O vale {credito.Codigo} é o crédito da troca imediata e ainda não saiu: use-o na venda ou cancele a venda.";
        Assert.Equal(mensagem, (await Assert.ThrowsAsync<RegraNegocioException>(() => servico.ConsultarValeResgateAsync(credito.Codigo, Ct))).Message);
        var forjado = new ValeParaResgate(
            new ValeAvulsoNoCaixa(credito.ValeId, credito.Codigo, StatusVale.Ativo, credito.Valor, DateOnly.FromDateTime(DateTime.UtcNow).AddDays(30), null, null),
            Online: false, ExigeDigitos: false, Vencido: false, TrocaDoVale: imediata.TrocaId, Aviso: null);
        Assert.Equal(mensagem, (await Assert.ThrowsAsync<RegraNegocioException>(() => servico.ResgatarValeAsync(forjado, null, 5m, null, Ct))).Message);
        Assert.Same(credito, servico.CreditoTrocaPendente);
        await using var db = Banco(pdv);
        Assert.False(await db.EventosSaida.AnyAsync(e => e.Tipo == "vale.utilizado", Ct));
    }

    private static async Task<List<string>> ValesImpressosAsync(AmbienteUi pdv, Guid valeId)
    {
        await using var db = Banco(pdv);
        var conteudos = await db.FilaImpressao.AsNoTracking().Where(f => f.TipoDocumento == "vale" && f.ReferenciaId == valeId).Select(f => f.Conteudo).ToListAsync(Ct);
        return [.. conteudos.Select(RenderizadorEscPos.RenderizarTexto)];
    }

    /// <summary>O CARLOS (master, o usuário "2" da demonstração).</summary>
    private static readonly Guid Carlos = Guid.Parse("019a0003-0000-7000-8000-000000000002");

    private static LiberacaoConcedida LiberacaoDoCarlos() =>
        new(new Operador(Carlos, 2, "carlos", "CARLOS", 100m, Master: true), "Cliente sem o cupom", DateTimeOffset.UtcNow);

    private static async Task<Guid> ValeDaTrocaAsync(AmbienteUi pdv, Guid trocaId)
    {
        await using var db = Banco(pdv);
        return await db.Trocas.AsNoTracking().Where(t => t.Id == trocaId).Select(t => t.ValeId!.Value).SingleAsync(Ct);
    }

    [AvaloniaFact]
    public async Task Credito_da_troca_imediata_sai_impresso_ao_cancelar_a_venda_e_ao_sair_e_todo_usado_barra_o_cancelamento()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        await pdv.AtivarDemonstracaoELogarAsync("2", "4321");
        await ValeCaixaTelasTests.PrepararAsync(pdv);
        var servico = Servico(pdv);
        var sessaoTerminal = pdv.Servicos.GetRequiredService<SessaoTerminal>();
        var carlos = sessaoTerminal.Operador!;
        // A venda de origem com 3 unidades: uma troca imediata para cada caso.
        for (var i = 0; i < 3; i++)
        {
            await pdv.EntrarCodigoAsync("0044");
        }

        await servico.IniciarPagamentoAsync(Ct);
        var dinheiro = Assert.Single(await servico.FormasPagamentoAsync(Ct), f => f.TipoForma == "dinheiro");
        var venda = (await servico.LancarPagamentoAsync(dinheiro, servico.Atual!.Falta, ct: Ct))!;

        // 1) Outro operador no caixa não recebe os dígitos do crédito (só quem fez a troca); a venda em andamento cancelada
        // imprime o vale com o saldo inteiro e o crédito sai da memória.
        var primeira = await servico.RegistrarTrocaAsync(Pedido(await LocalizarAsync(pdv, venda), 1m, ResolucaoTroca.TrocaImediata), null, Ct);
        sessaoTerminal.Operador = new Operador(Guid.CreateVersion7(), 9, "outro", "OUTRO", 0m, Permissoes: new HashSet<string>(PermissoesPdv.PerfilOperador));
        await pdv.EntrarCodigoAsync("0044");
        await servico.IniciarPagamentoAsync(Ct);
        var forma = Assert.Single(await servico.FormasPagamentoAsync(Ct), f => f.Id == ValeCaixaTelasTests.FormaVale);
        Assert.Equal(ServicoVenda.MensagemValeSemDigitos,
            (await Assert.ThrowsAsync<RegraNegocioException>(() => servico.PrepararValeAsync(forma, primeira.CodigoVale!, null, primeira.Valor, Ct))).Message);
        sessaoTerminal.Operador = carlos;
        Assert.NotNull(servico.CreditoTrocaPendente);
        await servico.CancelarVendaAsync("Cliente desistiu da compra nova", Ct);
        Assert.Null(servico.CreditoTrocaPendente);
        var impresso = Assert.Single(await ValesImpressosAsync(pdv, await ValeDaTrocaAsync(pdv, primeira.TrocaId)));
        Assert.Contains($"R$ {Core.Numeros.NumeroBr.Dinheiro(primeira.Valor)}", impresso, StringComparison.Ordinal);

        // 2) A saída do app com o crédito na memória: o vale sai impresso antes (os dígitos se perderiam com o processo).
        Assert.False(servico.ImprimirCreditoAoSair(out _));
        var segunda = await servico.RegistrarTrocaAsync(Pedido(await LocalizarAsync(pdv, venda), 1m, ResolucaoTroca.TrocaImediata), null, Ct);
        Assert.True(servico.ImprimirCreditoAoSair(out var aoSair));
        Assert.Equal(ServicoVenda.MensagemCreditoAoSair(segunda.Valor), await aoSair);
        Assert.Null(servico.CreditoTrocaPendente);
        Assert.Single(await ValesImpressosAsync(pdv, await ValeDaTrocaAsync(pdv, segunda.TrocaId)));

        // 3) Com pdv.vale_exige_online e sem nuvem, o crédito deste caixa paga a venda nova (a nuvem ainda não o conhece);
        // usado por inteiro, o vale não sai impresso, e a venda não se cancela no caixa (só pelo ERP, que reemite o vale).
        var agora = DateTimeOffset.UtcNow;
        await pdv.Servicos.GetRequiredService<RepositorioEspelhos>().GravarAsync(
            [
                new ConfiguracaoRegistro
                {
                    Id = Guid.CreateVersion7(), Escopo = "loja", LojaId = CatalogoDemonstracao.LojaDemonstracao, Chave = ChavesConfiguracao.ValeExigeOnline,
                    Valor = "true", CriadoEm = agora, AtualizadoEm = agora, Versao = 1,
                },
            ],
            Ct);
        var terceira = await servico.RegistrarTrocaAsync(Pedido(await LocalizarAsync(pdv, venda), 1m, ResolucaoTroca.TrocaImediata), null, Ct);
        var credito = Assert.IsType<CreditoTroca>(servico.CreditoTrocaPendente);
        await pdv.EntrarCodigoAsync("0044");
        await pdv.EntrarCodigoAsync("0044");
        await servico.IniciarPagamentoAsync(Ct);
        Assert.True(servico.Atual!.Total > credito.Valor);
        var preparado = await servico.PrepararValeAsync(forma, credito.Codigo, null, credito.Valor, Ct);
        Assert.True(preparado.Offline);
        await servico.LancarPagamentoAsync(forma, credito.Valor, vale: preparado, ct: Ct);
        var nova = (await servico.LancarPagamentoAsync(dinheiro, servico.Atual!.Falta, ct: Ct))!;
        Assert.Null(servico.CreditoTrocaPendente);
        Assert.Empty(await ValesImpressosAsync(pdv, await ValeDaTrocaAsync(pdv, terceira.TrocaId)));
        Assert.Equal(RepositorioCaixa.MensagemVendaComCreditoSemVale,
            (await Assert.ThrowsAsync<RegraNegocioException>(() => servico.PrepararCancelamentoAsync(nova.Venda.Id, Ct))).Message);
    }

    [AvaloniaFact]
    public async Task Dialogo_da_troca_identifica_o_cliente_do_vale_e_acha_a_venda_pelo_cpf_sem_a_nuvem()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        // A MARIA (perfil Operador) não tem pdv.troca.realizar: o CARLOS libera.
        var venda = await pdv.AtivarDemonstracaoELogarAsync();
        await ValeCaixaTelasTests.PrepararAsync(pdv);
        var servico = Servico(pdv);
        var cliente = Guid.CreateVersion7();
        var agora = DateTimeOffset.UtcNow;
        var espelhos = pdv.Servicos.GetRequiredService<RepositorioEspelhos>();
        await espelhos.GravarAsync(
            [new PessoaRegistro { Id = cliente, Codigo = 10, Nome = "JOAO CLIENTE", CpfCnpj = "52998224725", Ativa = true, CriadoEm = agora, AtualizadoEm = agora, Versao = 1 }],
            Ct);
        // A loja exige o cliente no vale acima de R$ 0,01 (pdv.vale_exige_cliente_acima).
        await espelhos.GravarAsync(
            [
                new ConfiguracaoRegistro
                {
                    Id = Guid.CreateVersion7(), Escopo = "loja", LojaId = CatalogoDemonstracao.LojaDemonstracao, Chave = ChavesConfiguracao.ValeExigeClienteAcima,
                    Valor = "0.01", CriadoEm = agora, AtualizadoEm = agora, Versao = 1,
                },
            ],
            Ct);
        var semCliente = await VenderAsync(pdv);

        // PDV 23.1: pelo CPF/CNPJ, as vendas deste caixa (o documento na nota) aparecem mesmo sem a nuvem.
        await pdv.EntrarCodigoAsync("0044");
        await servico.IdentificarDocumentoAsync("111.444.777-35", null, Ct);
        await servico.IniciarPagamentoAsync(Ct);
        var dinheiro = Assert.Single(await servico.FormasPagamentoAsync(Ct), f => f.TipoForma == "dinheiro");
        var comCpf = (await servico.LancarPagamentoAsync(dinheiro, servico.Atual!.Falta, ct: Ct))!;
        var porCpf = Assert.Single(await servico.LocalizarVendasTrocaAsync("111.444.777-35", LiberacaoDoCarlos(), Ct));
        Assert.Equal(comCpf.Venda.Id, porCpf.Venda.VendaId);
        Assert.Contains("Sem resposta da nuvem", porCpf.Aviso, StringComparison.Ordinal);

        // Ctrl+T: a venda pelo número, 1 unidade, Ctrl+2 (vale), o motivo e o cliente pelo CPF no campo Cliente.
        pdv.Tecla(Key.T, RawInputModifiers.Control);
        await pdv.EsperarFocoAsync("CampoBuscaTroca");
        var dialogo = Assert.IsType<DialogoTrocaViewModel>(venda.Dialogo);
        dialogo.Busca = semCliente.Venda.NumeroExibicao;
        pdv.Tecla(Key.Enter);
        // Revisão D63 do PR-26: sem pdv.troca.realizar, a liberação vem antes da busca, e a gravação usa a mesma.
        await pdv.EsperarFocoAsync("CampoSupervisor");
        var liberacao = Assert.IsType<DialogoLiberacaoViewModel>(venda.Dialogo);
        Assert.Equal(PermissoesPdv.TrocaRealizar, liberacao.Pedido.Permissao);
        Assert.Null(dialogo.Origem);
        liberacao.Pedido.Usuario = "2";
        liberacao.Pedido.Pin = "4321";
        liberacao.Pedido.Motivo = "Troca do cliente";
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => dialogo.Origem is not null, $"venda escolhida ({dialogo.Erro})");
        Assert.Same(dialogo, venda.Dialogo);
        Assert.Equal("Sem cliente identificado", dialogo.ClienteTexto);
        dialogo.Linhas[0].Quantidade = "1";
        dialogo.ResolucaoCommand.Execute(ResolucaoTroca.ValeTroca);
        Assert.True(dialogo.Vale);
        dialogo.Motivo = "Produto com defeito";
        // Sem o cliente, a regra recusa com a mensagem que manda ao campo Cliente (não a uma tecla da venda).
        Assert.Contains("campo Cliente", RegrasTroca.Mensagem(RecusaTroca.ClienteObrigatorio), StringComparison.Ordinal);
        dialogo.Cliente = "529.982.247-25";
        await dialogo.ConfirmarCommand.ExecuteAsync(null);
        // A liberação da busca cobre a gravação: sem o PIN de novo.
        await pdv.EsperarAsync(() => venda.Dialogo is null, $"troca registrada ({dialogo.Erro})");
        Assert.Equal(("Cliente: JOAO CLIENTE", (Guid?)cliente), (dialogo.ClienteTexto, dialogo.ClienteId));
        Guid valeId;
        await using (var db = Banco(pdv))
        {
            var troca = await db.Trocas.AsNoTracking().SingleAsync(Ct);
            Assert.Equal(((Guid?)cliente, (Guid?)Carlos), (troca.ClienteId, troca.AutorizadoPorId));
            valeId = troca.ValeId!.Value;
        }

        Assert.Contains("Cliente: JOAO CLIENTE", Assert.Single(await ValesImpressosAsync(pdv, valeId)), StringComparison.Ordinal);

        // Enter vazio: sem a venda de origem, só vale (Ctrl+3 recusa o dinheiro) e o Ins limita o valor ao preço atual.
        pdv.Tecla(Key.T, RawInputModifiers.Control);
        await pdv.EsperarFocoAsync("CampoBuscaTroca");
        var semOrigem = Assert.IsType<DialogoTrocaViewModel>(venda.Dialogo);
        await semOrigem.ConfirmarCommand.ExecuteAsync(null);
        Assert.True(semOrigem is { SemOrigem: true, Vale: true });
        semOrigem.ResolucaoCommand.Execute(ResolucaoTroca.Dinheiro);
        Assert.Equal(RegrasTroca.Mensagem(RecusaTroca.DinheiroSemOrigem), semOrigem.Erro);
        Assert.True(semOrigem.Vale);
        (semOrigem.CodigoProduto, semOrigem.ValorProduto) = ("0044", "9999");
        await semOrigem.IncluirProdutoCommand.ExecuteAsync(null);
        Assert.Equal(RegrasTroca.Mensagem(RecusaTroca.AcimaDoPrecoAtual), semOrigem.Erro);
        Assert.Empty(semOrigem.Linhas);
        semOrigem.ValorProduto = string.Empty;
        await semOrigem.IncluirProdutoCommand.ExecuteAsync(null);
        Assert.Single(semOrigem.Linhas);
        await semOrigem.CancelarCommand.ExecuteAsync(null);
        await pdv.EsperarAsync(() => venda.Dialogo is null, "troca fechada");

        // O vale lido na busca do Ctrl+T: a 2ª via do vale que não saiu (a impressão falhou).
        await using (var falha = Banco(pdv))
        {
            (await falha.FilaImpressao.SingleAsync(f => f.TipoDocumento == "vale", Ct)).Status = "falhou";
            await falha.SaveChangesAsync(Ct);
        }

        string codigo;
        await using (var db = Banco(pdv))
        {
            codigo = await db.Set<ValeRegistro>().AsNoTracking().Where(v => v.Id == valeId).Select(v => v.Codigo).SingleAsync(Ct);
        }

        pdv.Tecla(Key.T, RawInputModifiers.Control);
        await pdv.EsperarFocoAsync("CampoBuscaTroca");
        var segundaVia = Assert.IsType<DialogoTrocaViewModel>(venda.Dialogo);
        segundaVia.Busca = codigo;
        await segundaVia.ConfirmarCommand.ExecuteAsync(null);
        await pdv.EsperarAsync(() => venda.Dialogo is null, $"2ª via ({segundaVia.Erro})");
        await using var depois = Banco(pdv);
        Assert.True(await depois.FilaImpressao.AnyAsync(f => f.TipoDocumento == RepositorioCaixa.TipoDocumentoValeSegundaVia && f.ReferenciaId == valeId, Ct));
    }

    /// <summary>A linha "Saldo:" do vale impresso.</summary>
    private static string SaldoImpresso(string vale) =>
        vale.Split('\n').Select(l => l.Trim()).Single(l => l.StartsWith("Saldo:", StringComparison.Ordinal))["Saldo:".Length..].Trim();

    [AvaloniaFact]
    public async Task Credito_da_troca_imediata_usado_em_venda_suspensa_sai_impresso_so_com_o_saldo_livre()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        var venda = await pdv.AtivarDemonstracaoELogarAsync("2", "4321");
        await ValeCaixaTelasTests.PrepararAsync(pdv);
        await venda.RecarregarAtalhosAsync();
        var servico = Servico(pdv);
        var origem = await VenderAsync(pdv);

        // 1) Revisão D63 do PR-26: a troca imediata, a venda nova paga em parte com o crédito e suspensa. O Ctrl+T seguinte
        // imprime o vale do crédito só com o saldo livre (o que a suspensa lançou com ele não está livre).
        await servico.RegistrarTrocaAsync(Pedido(await LocalizarAsync(pdv, origem), 1m, ResolucaoTroca.TrocaImediata), null, Ct);
        var credito = Assert.IsType<CreditoTroca>(servico.CreditoTrocaPendente);
        await pdv.EntrarCodigoAsync("0044");
        await pdv.EntrarCodigoAsync("0044");
        await servico.IniciarPagamentoAsync(Ct);
        var forma = Assert.Single(await servico.FormasPagamentoAsync(Ct), f => f.Id == ValeCaixaTelasTests.FormaVale);
        var parte = decimal.Round(credito.Valor * 0.3m, 2);
        await servico.LancarPagamentoAsync(forma, parte, vale: await servico.PrepararValeAsync(forma, credito.Codigo, null, parte, Ct), ct: Ct);
        await servico.SuspenderAsync(Ct);
        Assert.NotNull(servico.CreditoTrocaPendente);
        pdv.Tecla(Key.T, RawInputModifiers.Control);
        await pdv.EsperarAsync(() => venda.Dialogo is DialogoTrocaViewModel, "diálogo da troca");
        Assert.Null(servico.CreditoTrocaPendente);
        var impresso = Assert.Single(await ValesImpressosAsync(pdv, credito.ValeId));
        Assert.Equal($"R$ {Core.Numeros.NumeroBr.Dinheiro(credito.Valor - parte)}", SaldoImpresso(impresso));
        // O operador fica sabendo do que ficou na suspensa.
        Assert.Equal(ServicoVenda.MensagemCreditoEmParteNaSuspensa(credito.Valor - parte, parte), venda.Mensagem);
        pdv.Tecla(Key.Escape);
        await pdv.EsperarAsync(() => venda.Dialogo is null, "troca fechada");

        // A suspensa recuperada: o Del do pagamento com o vale que já saiu impresso não avisa nada, e a venda se cancela.
        await servico.RecuperarSuspensaAsync(Assert.Single(await servico.SuspensasAsync(Ct)).Id, ct: Ct);
        Assert.Null(await servico.RemoverPagamentoAsync(servico.Atual!.PagamentosEmVale.Single().Sequencia, Ct));
        await servico.CancelarVendaAsync("Cliente desistiu da compra nova", Ct);

        // 2) Todo o crédito na venda suspensa: nada sai impresso (o resto 0 não sai), nem na saída do app, que diz isso.
        await servico.RegistrarTrocaAsync(Pedido(await LocalizarAsync(pdv, origem), 1m, ResolucaoTroca.TrocaImediata), null, Ct);
        var todo = Assert.IsType<CreditoTroca>(servico.CreditoTrocaPendente);
        await pdv.EntrarCodigoAsync("0044");
        await pdv.EntrarCodigoAsync("0044");
        await servico.IniciarPagamentoAsync(Ct);
        await servico.LancarPagamentoAsync(forma, todo.Valor, vale: await servico.PrepararValeAsync(forma, todo.Codigo, null, todo.Valor, Ct), ct: Ct);
        await servico.SuspenderAsync(Ct);
        Assert.True(servico.ImprimirCreditoAoSair(out var aoSair));
        Assert.Equal(ServicoVenda.MensagemCreditoTodoNaSuspensa + " Feche de novo para sair.", await aoSair);
        Assert.Null(servico.CreditoTrocaPendente);
        Assert.Empty(await ValesImpressosAsync(pdv, todo.ValeId));

        // A suspensa recuperada: o Del devolve o crédito a um vale sem papel nem dígitos, e o operador é avisado (o
        // cancelamento do vale e a emissão de outro resolvem); depois a venda se cancela e o caixa pode fechar.
        await servico.RecuperarSuspensaAsync(Assert.Single(await servico.SuspensasAsync(Ct)).Id, ct: Ct);
        Assert.Equal(ServicoVenda.MensagemCreditoSemPapelRemovido(todo.Codigo),
            await servico.RemoverPagamentoAsync(servico.Atual!.PagamentosEmVale.Single().Sequencia, Ct));
        await servico.CancelarVendaAsync("Cliente desistiu da compra nova", Ct);
        Assert.Empty(await servico.SuspensasAsync(Ct));
        Assert.Empty(await ValesImpressosAsync(pdv, todo.ValeId));
    }

    [AvaloniaFact]
    public async Task Liberacao_da_busca_vale_so_para_a_troca_da_venda_achada_e_o_resto_pede_outra_com_o_valor()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        // A MARIA (perfil Operador) não tem pdv.troca.realizar nem pdv.troca.devolver_dinheiro (revisão D63 do PR-26).
        var venda = await pdv.AtivarDemonstracaoELogarAsync();
        await ValeCaixaTelasTests.PrepararAsync(pdv);
        var origem = await VenderAsync(pdv);

        async Task<DialogoTrocaViewModel> AbrirAsync()
        {
            pdv.Tecla(Key.T, RawInputModifiers.Control);
            await pdv.EsperarFocoAsync("CampoBuscaTroca");
            return Assert.IsType<DialogoTrocaViewModel>(venda.Dialogo);
        }

        async Task LiberarAsync(DialogoTrocaViewModel dialogo, string permissao, string acao)
        {
            await pdv.EsperarFocoAsync("CampoSupervisor");
            var liberacao = Assert.IsType<DialogoLiberacaoViewModel>(venda.Dialogo);
            Assert.Equal(permissao, liberacao.Pedido.Permissao);
            Assert.Contains(acao, liberacao.Titulo, StringComparison.Ordinal);
            (liberacao.Pedido.Usuario, liberacao.Pedido.Pin, liberacao.Pedido.Motivo) = ("2", "4321", "Troca do cliente");
            pdv.Tecla(Key.Enter);
            await pdv.EsperarAsync(() => ReferenceEquals(venda.Dialogo, dialogo), "de volta à troca");
        }

        async Task<int> TrocasAsync()
        {
            await using var db = Banco(pdv);
            return await db.Trocas.CountAsync(Ct);
        }

        // 1) A busca liberada que não acha nada, depois o Enter vazio (sem a venda de origem) e o Ins: a gravação não usa a
        // liberação da busca (o supervisor não viu o valor), pede outra com "Troca de R$ …" e nada é gravado sem ela.
        var semOrigem = await AbrirAsync();
        semOrigem.Busca = "999999";
        pdv.Tecla(Key.Enter);
        await LiberarAsync(semOrigem, PermissoesPdv.TrocaRealizar, "buscar a venda");
        await pdv.EsperarAsync(() => semOrigem.Erro is not null, "busca sem resultado");
        Assert.True(semOrigem is { Origem: null, SemOrigem: false });
        semOrigem.Busca = string.Empty;
        await semOrigem.ConfirmarCommand.ExecuteAsync(null);
        Assert.True(semOrigem.SemOrigem);
        semOrigem.CodigoProduto = "0044";
        await semOrigem.IncluirProdutoCommand.ExecuteAsync(null);
        semOrigem.Motivo = "Produto com defeito";
        await semOrigem.ConfirmarCommand.ExecuteAsync(null);
        await pdv.EsperarFocoAsync("CampoSupervisor");
        var pedido = Assert.IsType<DialogoLiberacaoViewModel>(venda.Dialogo);
        Assert.Contains("Troca de R$", pedido.Titulo, StringComparison.Ordinal);
        Assert.Equal(0, await TrocasAsync());
        pdv.Tecla(Key.Escape);
        await pdv.EsperarAsync(() => ReferenceEquals(venda.Dialogo, semOrigem), "de volta à troca");
        await semOrigem.CancelarCommand.ExecuteAsync(null);
        await pdv.EsperarAsync(() => venda.Dialogo is null, "troca fechada");

        // 2) Outro texto na busca depois da busca liberada pede outra liberação; com a venda achada, a devolução em dinheiro
        // (pdv.troca.devolver_dinheiro) também pede outra, com o valor, e só ela grava.
        var emDinheiro = await AbrirAsync();
        emDinheiro.Busca = "999999";
        pdv.Tecla(Key.Enter);
        await LiberarAsync(emDinheiro, PermissoesPdv.TrocaRealizar, "buscar a venda");
        await pdv.EsperarAsync(() => emDinheiro.Erro is not null, "busca sem resultado");
        emDinheiro.Busca = origem.Venda.NumeroExibicao;
        pdv.Tecla(Key.Enter);
        await LiberarAsync(emDinheiro, PermissoesPdv.TrocaRealizar, "buscar a venda");
        await pdv.EsperarAsync(() => emDinheiro.Origem is not null, $"venda achada ({emDinheiro.Erro})");
        emDinheiro.Linhas[0].Quantidade = "1";
        emDinheiro.ResolucaoCommand.Execute(ResolucaoTroca.Dinheiro);
        emDinheiro.Motivo = "Produto com defeito";
        await emDinheiro.ConfirmarCommand.ExecuteAsync(null);
        Assert.Equal(0, await TrocasAsync());
        var valor = Core.Numeros.NumeroBr.Dinheiro(emDinheiro.Linhas[0].Valor);
        await pdv.EsperarFocoAsync("CampoSupervisor");
        var dinheiro = Assert.IsType<DialogoLiberacaoViewModel>(venda.Dialogo);
        Assert.Contains($"Troca de R$ {valor}", dinheiro.Titulo, StringComparison.Ordinal);
        (dinheiro.Pedido.Usuario, dinheiro.Pedido.Pin, dinheiro.Pedido.Motivo) = ("2", "4321", "Cliente quer o dinheiro");
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => venda.Dialogo is null, $"troca registrada ({emDinheiro.Erro})");
        await using var depois = Banco(pdv);
        var troca = await depois.Trocas.AsNoTracking().SingleAsync(Ct);
        Assert.Equal((ResolucaoTroca.Dinheiro, (Guid?)Carlos), (troca.Resolucao, troca.AutorizadoPorId));
        Assert.Contains(await depois.LogAuditoriaLocal.AsNoTracking().Where(a => a.Acao == "liberacao" && a.RegistroId == troca.Id).Select(a => a.Descricao ?? string.Empty).ToListAsync(Ct),
            d => d.StartsWith($"Troca de R$ {valor}", StringComparison.Ordinal));
    }

    [AvaloniaFact]
    public async Task Busca_pelo_cpf_pede_a_permissao_de_troca_antes_de_buscar_e_audita_o_documento_mascarado()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        // A MARIA (perfil Operador) não tem pdv.troca.realizar (revisão D63 do PR-26).
        var venda = await pdv.AtivarDemonstracaoELogarAsync();
        await ValeCaixaTelasTests.PrepararAsync(pdv);
        var servico = Servico(pdv);
        await pdv.EntrarCodigoAsync("0044");
        await servico.IdentificarDocumentoAsync("111.444.777-35", null, Ct);
        await servico.IniciarPagamentoAsync(Ct);
        var dinheiro = Assert.Single(await servico.FormasPagamentoAsync(Ct), f => f.TipoForma == "dinheiro");
        var comCpf = (await servico.LancarPagamentoAsync(dinheiro, servico.Atual!.Falta, ct: Ct))!;

        // O serviço confere de novo: sem a permissão e sem a liberação, ou com a de quem também não a tem, recusa antes de
        // buscar (nem aqui nem na nuvem).
        Assert.Equal(ServicoCaixa.MensagemSemPermissao,
            (await Assert.ThrowsAsync<RegraNegocioException>(() => servico.LocalizarVendasTrocaAsync("111.444.777-35", Ct))).Message);
        var semTroca = new Operador(Guid.CreateVersion7(), 8, "sup", "SUP", 0m, Permissoes: new HashSet<string>([PermissoesPdv.Supervisor]));
        Assert.Contains(PermissoesPdv.TrocaRealizar,
            (await Assert.ThrowsAsync<RegraNegocioException>(() =>
                servico.LocalizarVendasTrocaAsync("111.444.777-35", new LiberacaoConcedida(semTroca, "x", DateTimeOffset.UtcNow), Ct))).Message,
            StringComparison.Ordinal);

        // Ctrl+T, o CPF e Enter: a liberação vem antes da busca, e nada foi buscado.
        pdv.Tecla(Key.T, RawInputModifiers.Control);
        await pdv.EsperarFocoAsync("CampoBuscaTroca");
        var dialogo = Assert.IsType<DialogoTrocaViewModel>(venda.Dialogo);
        dialogo.Busca = "111.444.777-35";
        pdv.Tecla(Key.Enter);
        await pdv.EsperarFocoAsync("CampoSupervisor");
        var liberacao = Assert.IsType<DialogoLiberacaoViewModel>(venda.Dialogo);
        Assert.Equal(PermissoesPdv.TrocaRealizar, liberacao.Pedido.Permissao);
        Assert.True(dialogo is { Origem: null, TemVendas: false });
        liberacao.Pedido.Usuario = "2";
        liberacao.Pedido.Pin = "4321";
        liberacao.Pedido.Motivo = "Cliente sem o cupom";
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => dialogo.Origem is not null, $"venda achada pelo CPF ({dialogo.Erro})");
        Assert.Equal(comCpf.Venda.Id, dialogo.Origem!.Venda.VendaId);

        // A auditoria da liberação da busca: o documento mascarado, nunca o número inteiro.
        await using (var db = Banco(pdv))
        {
            var auditoria = await db.LogAuditoriaLocal.AsNoTracking().SingleAsync(a => a.Acao == "liberacao" && a.Entidade == "trocas", Ct);
            Assert.Equal(((Guid?)Carlos, ServicoVenda.LocalizacaoTroca), (auditoria.AutorizadoPorId, auditoria.Localizacao));
            Assert.Contains("***.444.777-**", auditoria.Descricao, StringComparison.Ordinal);
            Assert.DoesNotContain("11144477735", auditoria.Descricao, StringComparison.Ordinal);
            Assert.DoesNotContain("111.444.777-35", auditoria.Descricao, StringComparison.Ordinal);
        }

        // A gravação usa a mesma liberação (o PIN uma vez só).
        dialogo.Linhas[0].Quantidade = "1";
        dialogo.ResolucaoCommand.Execute(ResolucaoTroca.ValeTroca);
        dialogo.Motivo = "Produto com defeito";
        await dialogo.ConfirmarCommand.ExecuteAsync(null);
        await pdv.EsperarAsync(() => venda.Dialogo is null, $"troca registrada ({dialogo.Erro})");
        await using var depois = Banco(pdv);
        Assert.Equal((Guid?)Carlos, (await depois.Trocas.AsNoTracking().SingleAsync(Ct)).AutorizadoPorId);
    }

    /// <summary>O log técnico do teste: cada mensagem formatada (com a exceção), de todas as categorias.</summary>
    private sealed class LogCapturado : ILoggerProvider, ILogger
    {
        public System.Collections.Concurrent.ConcurrentQueue<string> Linhas { get; } = new();

        public ILogger CreateLogger(string categoryName) => this;

        public IDisposable? BeginScope<TState>(TState state)
            where TState : notnull => null;

        public bool IsEnabled(LogLevel logLevel) => true;

        public void Log<TState>(LogLevel logLevel, EventId eventId, TState state, Exception? exception, Func<TState, Exception?, string> formatter) =>
            Linhas.Enqueue($"{formatter(state, exception)} {exception}");

        public void Dispose()
        {
        }
    }

    [AvaloniaFact]
    public async Task Digitos_do_vale_nao_vao_ao_log_nem_ao_pacote_de_suporte()
    {
        var log = new LogCapturado();
        using var pdv = await AmbienteUi.IniciarAsync(ajustar: s => s.AddSingleton(LoggerFactory.Create(b => b.SetMinimumLevel(LogLevel.Trace).AddProvider(log))));
        await pdv.AtivarDemonstracaoELogarAsync("2", "4321");
        await ValeCaixaTelasTests.PrepararAsync(pdv);
        var servico = Servico(pdv);
        var venda = await VenderAsync(pdv);

        // Um vale-troca impresso, a 2ª via dele (a impressão falhou) e o crédito da troca imediata impresso na saída.
        var porVale = await servico.RegistrarTrocaAsync(Pedido(await LocalizarAsync(pdv, venda), 1m, ResolucaoTroca.ValeTroca), null, Ct);
        var valePorVale = await ValeDaTrocaAsync(pdv, porVale.TrocaId);
        await using (var falha = Banco(pdv))
        {
            (await falha.FilaImpressao.SingleAsync(f => f.TipoDocumento == "vale", Ct)).Status = "falhou";
            await falha.SaveChangesAsync(Ct);
        }

        await servico.ReimprimirValeAsync(porVale.CodigoVale!, null, Ct);
        var imediata = await servico.RegistrarTrocaAsync(Pedido(await LocalizarAsync(pdv, venda), 1m, ResolucaoTroca.TrocaImediata), null, Ct);
        Assert.True(servico.ImprimirCreditoAoSair(out var aoSair));
        await aoSair;
        var digitos = new[] { await DigitosImpressosAsync(pdv, valePorVale), await DigitosImpressosAsync(pdv, await ValeDaTrocaAsync(pdv, imediata.TrocaId)) };

        // O pacote de suporte (Central › P) gerado com os dois vales na fila.
        pdv.Shell.IrParaLogin();
        await pdv.EntrarNaCentralPeloLoginAsync("2", "4321");
        var pasta = Path.Combine(pdv.Raiz, "pacote-teste");
        Directory.CreateDirectory(pasta);
        var pacote = await pdv.Servicos.GetRequiredService<GenesisPDV.App.Servicos.Diagnostico.ServicoPacoteSuporte>()
            .GerarAsync(new GenesisPDV.App.Servicos.Diagnostico.DestinoPacote("Teste", pasta, false), Ct);
        var textos = new List<string>();
        using (var zip = System.IO.Compression.ZipFile.OpenRead(pacote.Arquivo))
        {
            foreach (var entrada in zip.Entries)
            {
                using var leitor = new StreamReader(entrada.Open());
                textos.Add(await leitor.ReadToEndAsync(Ct));
            }
        }

        Assert.NotEmpty(log.Linhas);
        foreach (var d in digitos)
        {
            // Os 4 dígitos isolados (fora de um número maior, de um id ou de um hash).
            var isolado = new System.Text.RegularExpressions.Regex($"(?<![0-9A-Za-z-]){d}(?![0-9A-Za-z-])");
            Assert.DoesNotContain(log.Linhas, isolado.IsMatch);
            Assert.DoesNotContain(textos, isolado.IsMatch);
        }

        Assert.DoesNotContain(textos, t => t.Contains(LayoutVale.RotuloConferencia, StringComparison.Ordinal));
    }

    [AvaloniaFact]
    public async Task Ctrl_T_abre_a_troca_com_o_recurso_e_bipa_sem_ele()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        var venda = await pdv.AtivarDemonstracaoELogarAsync();
        await venda.RecarregarAtalhosAsync();
        Assert.True(venda.TemAcao(AcoesAtalho.TrocaProdutos));
        pdv.Tecla(Key.T, RawInputModifiers.Control);
        await pdv.EsperarAsync(() => venda.Dialogo is DialogoTrocaViewModel, "diálogo da troca");
        await pdv.EsperarFocoAsync("CampoBuscaTroca");
        pdv.Tecla(Key.Escape);
        await pdv.EsperarAsync(() => venda.Dialogo is null, "troca fechada");

        // O cupom de troca lido no campo da venda vai para o Ctrl+T.
        var cupom = CodigoVale.MontarCupomTroca(1, 1, 5);
        Assert.Equal(ServicoVenda.MensagemCupomTrocaNoCampo,
            (await Assert.ThrowsAsync<RegraNegocioException>(() => Servico(pdv).ProcessarEntradaAsync(cupom, null, Ct))).Message);

        // Um terminal real sem o troca.registrada anunciado (antes do F3-B53): a tecla bipa com "Ação indisponível".
        await using (var db = Banco(pdv))
        {
            var identidade = await db.IdentidadeTerminal.SingleAsync(Ct);
            identidade.UrlApi = "https://api.exemplo/";
            await db.SaveChangesAsync(Ct);
        }

        await venda.RecarregarAtalhosAsync();
        Assert.False(venda.TemAcao(AcoesAtalho.TrocaProdutos));
        pdv.Tecla(Key.T, RawInputModifiers.Control);
        await AmbienteUi.Pausa();
        Assert.Equal("Ação indisponível (Ctrl+T Troca)", pdv.Texto("TextoMensagem"));
        Assert.Null(venda.Dialogo);
    }
}
