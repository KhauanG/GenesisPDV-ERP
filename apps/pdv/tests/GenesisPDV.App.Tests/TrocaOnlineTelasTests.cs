using System.Globalization;
using System.Net;
using Avalonia.Headless.XUnit;
using GenesisPDV.App.Servicos;
using GenesisPDV.Core.Comum;
using GenesisPDV.Core.Vales;
using GenesisPDV.Core.Vendas;
using GenesisPDV.Data;
using GenesisPDV.Data.Entidades;
using GenesisPDV.Data.Repositorios;
using GenesisPDV.Hardware.Impressora;
using GenesisPDV.Sync.Cliente;
using GenesisPDV.Sync.Protocolo;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace GenesisPDV.App.Tests;

/// <summary>
/// A consulta do estado da venda deste caixa antes de trocar e de cancelar (F3-B47; D222, D228), com a nuvem dublê das
/// consultas online: com resposta, o devolvido da nuvem entra na conta da troca e a venda devolvida ou cancelada fora do caixa
/// não se cancela (nem se troca, a cancelada); sem resposta (fora do ar) e na API antiga (o 404 sem <c>detalhes</c>), a troca
/// segue com o que o caixa sabe, com o aviso, e o cancelamento não é barrado.
/// </summary>
public class TrocaOnlineTelasTests
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static ServicoVenda Servico(AmbienteUi pdv) => pdv.Servicos.GetRequiredService<ServicoVenda>();

    private static RespostaEstadoVenda Estado(Venda venda, string status, string devolucao, decimal devolvidaPrimeira) => new(
        "2026-12-26T12:00:00.000Z", venda.Id, status, devolucao, status == StatusVenda.Cancelada ? "2026-12-26T11:00:00.000Z" : null,
        [.. venda.Itens.Select((i, n) => new ItemEstadoVenda(i.Id, n + 1, "1.000",
            (n == 0 ? devolvidaPrimeira : 0m).ToString("0.000", CultureInfo.InvariantCulture), false))]);

    [AvaloniaFact]
    public async Task Consulta_do_estado_antes_de_trocar_e_de_cancelar_com_e_sem_resposta()
    {
        var nuvem = new ClienteSyncVales();
        using var pdv = await AmbienteUi.IniciarAsync(ajustar: ClienteSyncVales.Registrar(nuvem));
        await pdv.AtivarDemonstracaoELogarAsync("2", "4321");
        await ValeCaixaTelasTests.PrepararAsync(pdv);
        var servico = Servico(pdv);
        await pdv.EntrarCodigoAsync("0044");
        await pdv.EntrarCodigoAsync("0044");
        await servico.IniciarPagamentoAsync(Ct);
        var dinheiro = Assert.Single(await servico.FormasPagamentoAsync(Ct), f => f.TipoForma == "dinheiro");
        var venda = (await servico.LancarPagamentoAsync(dinheiro, servico.Atual!.Falta, ct: Ct))!.Venda;
        var rotaEstado = $"sync/consultas/vendas/{venda.Id:D}/estado";
        var rotas = new List<string>();
        Func<string, object> responder(Func<object> resposta) => rota =>
        {
            rotas.Add(rota);
            return rota == rotaEstado ? resposta() : throw new HttpRequestException("Só o estado da venda neste teste.");
        };

        // A devolução que a nuvem já conhece (de outro caixa): o devolvido entra na conta, e a venda não se cancela aqui.
        nuvem.Consulta = responder(() => Estado(venda, StatusVenda.Finalizada, "parcial", 1m));
        var origem = Assert.Single(await servico.LocalizarVendasTrocaAsync(venda.NumeroExibicao, Ct));
        Assert.Contains(rotaEstado, rotas);
        Assert.Null(origem.Aviso);
        Assert.False(origem.Venda.Cancelada);
        var primeira = Assert.Single(origem.Venda.Itens, i => i.ItemVendaId == venda.Itens[0].Id);
        Assert.Equal(1m, primeira.QuantidadeDevolvida);
        Assert.Equal(0m, RegrasTroca.Devolvivel(primeira));
        Assert.Equal(RepositorioCaixa.MensagemVendaComTroca,
            (await Assert.ThrowsAsync<RegraNegocioException>(() => servico.PrepararCancelamentoAsync(venda.Id, Ct))).Message);

        // Cancelada no ERP: não se troca nem se cancela de novo.
        nuvem.Consulta = responder(() => Estado(venda, StatusVenda.Cancelada, "nenhuma", 0m));
        Assert.True(Assert.Single(await servico.LocalizarVendasTrocaAsync(venda.NumeroExibicao, Ct)).Venda.Cancelada);
        Assert.Contains("já foi cancelada",
            (await Assert.ThrowsAsync<RegraNegocioException>(() => servico.PrepararCancelamentoAsync(venda.Id, Ct))).Message, StringComparison.Ordinal);

        // Sem resposta (fora do ar) e na API antiga (404 sem detalhes): segue com o que o caixa sabe, com o aviso.
        foreach (var falha in new Action[]
                 {
                     () => nuvem.ForaDoAr = true,
                     () =>
                     {
                         nuvem.ForaDoAr = false;
                         nuvem.Consulta = _ => throw new ErroSyncException(HttpStatusCode.NotFound,
                             new ErroApi("NAO_ENCONTRADO", "Cannot GET", null, null), "Cannot GET");
                     },
                 })
        {
            falha();
            var semResposta = Assert.Single(await servico.LocalizarVendasTrocaAsync(venda.NumeroExibicao, Ct));
            Assert.NotNull(semResposta.Aviso);
            Assert.Contains("Sem resposta da nuvem", semResposta.Aviso, StringComparison.Ordinal);
            Assert.False(semResposta.Venda.Cancelada);
            Assert.All(semResposta.Venda.Itens, i => Assert.Equal(0m, i.QuantidadeDevolvida));
            Assert.NotNull(await servico.PrepararCancelamentoAsync(venda.Id, Ct));
        }
    }

    [AvaloniaFact]
    public async Task Baixa_interna_de_outro_caixa_achada_na_nuvem_e_recusada_na_escolha_e_a_API_antiga_segue_comum()
    {
        // F3-B52 (decisão 277 da API): a busca online traz `baixa_interna`; a baixa feita no caixa 9 não se troca aqui. Sem o
        // campo (a API de antes), a venda segue comum.
        var nuvem = new ClienteSyncVales();
        using var pdv = await AmbienteUi.IniciarAsync(ajustar: ClienteSyncVales.Registrar(nuvem));
        var tela = await pdv.AtivarDemonstracaoELogarAsync("2", "4321");
        await ValeCaixaTelasTests.PrepararAsync(pdv);
        var servico = Servico(pdv);
        var sessao = pdv.Servicos.GetRequiredService<SessaoTerminal>();
        var numero = Venda.FormatarNumeroExibicao(sessao.LojaCodigo, 9, 77);
        bool? baixa = true;
        VendaTroca DaNuvem() => new(
            Guid.Parse("01a18799-0000-7000-8000-0000000000a1"), sessao.Identidade!.LojaId, sessao.LojaCodigo, 9, 77, numero, StatusVenda.Finalizada,
            "nenhuma", DateTimeOffset.UtcNow.ToString("O", CultureInfo.InvariantCulture), null, "12.90", null, null,
            [
                new ItemVendaTroca(Guid.Parse("01a18799-0000-7000-8000-0000000000a2"), 1, CatalogoDemonstracao.Produto(44), null, "GELO ESCAMA 5KG",
                    "UN", "1.000", "0.000", "12.90", null, null, null, null, null, false),
            ],
            baixa);
        nuvem.Consulta = rota => rota.StartsWith("sync/consultas/vendas/busca", StringComparison.Ordinal)
            ? new RespostaBuscaVendas("2026-12-26T12:00:00.000Z", [DaNuvem()], false)
            : throw new HttpRequestException("Só a busca de vendas neste teste.");

        var achada = Assert.Single(await servico.LocalizarVendasTrocaAsync(numero, Ct));
        Assert.True(achada.Online);
        Assert.True(achada.Venda.BaixaInterna);

        // Na tela (Ctrl+T), a recusa vem já na escolha da venda.
        pdv.Tecla(Avalonia.Input.Key.T, Avalonia.Input.RawInputModifiers.Control);
        await pdv.EsperarFocoAsync("CampoBuscaTroca");
        var dialogo = Assert.IsType<GenesisPDV.App.ViewModels.DialogoTrocaViewModel>(tela.Dialogo);
        dialogo.Busca = numero;
        pdv.Tecla(Avalonia.Input.Key.Enter);
        await pdv.EsperarAsync(() => dialogo.Erro is not null, "a recusa da baixa");
        Assert.Equal(RegrasTroca.Mensagem(RecusaTroca.BaixaInterna), dialogo.Erro);
        Assert.Null(dialogo.Origem);

        // A API de antes do F3-B52 (sem o campo): a venda segue comum.
        baixa = null;
        Assert.False(Assert.Single(await servico.LocalizarVendasTrocaAsync(numero, Ct)).Venda.BaixaInterna);
    }

    private static PdvDbContext Banco(AmbienteUi pdv) => pdv.Servicos.GetRequiredService<FabricaPdvDb>().CreateDbContext();

    /// <summary>Uma venda de uma linha com 2 unidades de "0044", paga em dinheiro.</summary>
    private static async Task<Venda> VenderDuasAsync(AmbienteUi pdv)
    {
        var servico = Servico(pdv);
        await pdv.EntrarCodigoAsync("0044");
        await servico.AlterarQuantidadeAsync(1, 2m, Ct);
        await servico.IniciarPagamentoAsync(Ct);
        var dinheiro = Assert.Single(await servico.FormasPagamentoAsync(Ct), f => f.TipoForma == "dinheiro");
        return (await servico.LancarPagamentoAsync(dinheiro, servico.Atual!.Falta, ct: Ct))!.Venda;
    }

    private static async Task MarcarTrocaAsync(AmbienteUi pdv, string status)
    {
        await using var db = Banco(pdv);
        var evento = await db.EventosSaida.SingleAsync(e => e.Tipo == "troca.registrada", Ct);
        evento.Status = status;
        await db.SaveChangesAsync(Ct);
    }

    [AvaloniaFact]
    public async Task Devolvido_soma_a_nuvem_e_as_trocas_daqui_que_ela_nao_tem_e_o_vale_novo_passa_no_404_so_com_a_troca_a_caminho()
    {
        var nuvem = new ClienteSyncVales();
        using var pdv = await AmbienteUi.IniciarAsync(ajustar: ClienteSyncVales.Registrar(nuvem));
        await pdv.AtivarDemonstracaoELogarAsync("2", "4321");
        await ValeCaixaTelasTests.PrepararAsync(pdv);
        var servico = Servico(pdv);
        var venda = await VenderDuasAsync(pdv);
        var item = Assert.Single(venda.Itens);
        Assert.Equal(2m, item.Quantidade);
        var rotaEstado = $"sync/consultas/vendas/{venda.Id:D}/estado";
        var devolvidaNaNuvem = 0m;
        nuvem.Consulta = rota => rota == rotaEstado
            ? new RespostaEstadoVenda("2026-12-26T12:00:00.000Z", venda.Id, StatusVenda.Finalizada, devolvidaNaNuvem > 0m ? "parcial" : "nenhuma", null,
                [new ItemEstadoVenda(item.Id, 1, "2.000", devolvidaNaNuvem.ToString("0.000", CultureInfo.InvariantCulture), false)])
            : throw ClienteSyncVales.Recusa(HttpStatusCode.NotFound, "VALE_NAO_ENCONTRADO", "Vale não encontrado.");

        // A troca de 1 por vale aqui, ainda não enviada.
        var origem = Assert.Single(await servico.LocalizarVendasTrocaAsync(venda.NumeroExibicao, Ct));
        var escolhido = RegrasTroca.Escolher(origem.Venda.Itens.Single(), 1m, DestinoTroca.Estoque);
        var troca = await servico.RegistrarTrocaAsync(new PedidoTroca(origem, [escolhido], ResolucaoTroca.ValeTroca, "Produto com defeito", null), null, Ct);
        await MarcarTrocaAsync(pdv, StatusEventoSaida.Pendente);

        // A nuvem já tem 1 devolvido em outro caixa: o devolvido é o dela mais o daqui que ela não tem (nada mais volta).
        devolvidaNaNuvem = 1m;
        var linha = Assert.Single(await servico.LocalizarVendasTrocaAsync(venda.NumeroExibicao, Ct)).Venda.Itens.Single();
        Assert.Equal((2m, 0m), (linha.QuantidadeDevolvida, RegrasTroca.Devolvivel(linha)));

        // Com a troca confirmada, o devolvido da nuvem já a conta: 1 devolvido, 1 ainda pode voltar.
        await MarcarTrocaAsync(pdv, StatusEventoSaida.Confirmado);
        linha = Assert.Single(await servico.LocalizarVendasTrocaAsync(venda.NumeroExibicao, Ct)).Venda.Itens.Single();
        Assert.Equal((1m, 1m), (linha.QuantidadeDevolvida, RegrasTroca.Devolvivel(linha)));

        // O vale recém-emitido que a nuvem ainda não conhece (o 404 com detalhes): passa pelo espelho só enquanto o
        // troca.registrada sobe; a troca recusada pela nuvem deixa o vale "não encontrado".
        string digitos;
        await using (var db = Banco(pdv))
        {
            var valeId = await db.Trocas.AsNoTracking().Where(t => t.Id == troca.TrocaId).Select(t => t.ValeId!.Value).SingleAsync(Ct);
            var conteudo = await db.FilaImpressao.AsNoTracking().Where(f => f.TipoDocumento == "vale" && f.ReferenciaId == valeId).Select(f => f.Conteudo).SingleAsync(Ct);
            var rotulo = RenderizadorEscPos.Renderizar(conteudo).Single(l => l.StartsWith(LayoutVale.RotuloConferencia, StringComparison.Ordinal));
            digitos = rotulo[LayoutVale.RotuloConferencia.Length..].Trim();
        }

        await MarcarTrocaAsync(pdv, StatusEventoSaida.ErroTemporario);
        await pdv.EntrarCodigoAsync("0044");
        await servico.IniciarPagamentoAsync(Ct);
        var forma = Assert.Single(await servico.FormasPagamentoAsync(Ct), f => f.Id == ValeCaixaTelasTests.FormaVale);
        var preparado = await servico.PrepararValeAsync(forma, troca.CodigoVale!, digitos, 1m, Ct);
        Assert.True(preparado.Offline);
        await MarcarTrocaAsync(pdv, StatusEventoSaida.Rejeitado);
        Assert.Equal($"Vale {troca.CodigoVale} não encontrado.",
            (await Assert.ThrowsAsync<RegraNegocioException>(() => servico.PrepararValeAsync(forma, troca.CodigoVale!, digitos, 1m, Ct))).Message);
    }

    [AvaloniaFact]
    public async Task Sem_resposta_a_projecao_com_devolucao_total_zera_a_troca_e_a_parcial_avisa()
    {
        var nuvem = new ClienteSyncVales { ForaDoAr = true };
        using var pdv = await AmbienteUi.IniciarAsync(ajustar: ClienteSyncVales.Registrar(nuvem));
        await pdv.AtivarDemonstracaoELogarAsync("2", "4321");
        var servico = Servico(pdv);
        var venda = await VenderDuasAsync(pdv);
        async Task ProjecaoAsync(string devolucao)
        {
            var agora = DateTimeOffset.UtcNow;
            await using var db = Banco(pdv);
            var registro = await db.Vendas.AsNoTracking().SingleAsync(v => v.Id == venda.Id, Ct);
            var linha = await db.Set<VendaStatusPdvRegistro>().FirstOrDefaultAsync(l => l.Id == venda.Id, Ct);
            if (linha is null)
            {
                linha = new VendaStatusPdvRegistro
                {
                    Id = venda.Id,
                    CaixaId = registro.CaixaId,
                    TerminalId = registro.TerminalId ?? Guid.Empty,
                    Status = StatusVenda.Finalizada,
                    StatusFiscal = "nao_aplicavel",
                    CriadoEm = agora,
                    Versao = 9,
                };
                db.Add(linha);
            }

            linha.Devolucao = devolucao;
            linha.AtualizadoEm = agora;
            await db.SaveChangesAsync(Ct);
        }

        await ProjecaoAsync(StatusNuvemVenda.DevolucaoParcial);
        var parcial = Assert.Single(await servico.LocalizarVendasTrocaAsync(venda.NumeroExibicao, Ct));
        Assert.Contains("devolução parcial", parcial.Aviso, StringComparison.Ordinal);
        Assert.Equal(2m, RegrasTroca.Devolvivel(parcial.Venda.Itens.Single()));

        await ProjecaoAsync(StatusNuvemVenda.DevolucaoTotal);
        var total = Assert.Single(await servico.LocalizarVendasTrocaAsync(venda.NumeroExibicao, Ct));
        Assert.Contains("devolução total", total.Aviso, StringComparison.Ordinal);
        Assert.Equal(0m, RegrasTroca.Devolvivel(total.Venda.Itens.Single()));
    }
}
