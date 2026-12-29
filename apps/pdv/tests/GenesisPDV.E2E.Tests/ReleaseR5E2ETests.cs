using System.Globalization;
using System.Text.Json.Nodes;
using Avalonia.Headless.XUnit;
using Avalonia.Input;
using GenesisPDV.App.Tests;
using GenesisPDV.App.Servicos;
using GenesisPDV.App.ViewModels;
using GenesisPDV.Data;
using GenesisPDV.Data.Entidades;
using GenesisPDV.Data.Outbox;
using GenesisPDV.Sync.Cliente;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace GenesisPDV.E2E.Tests;

/// <summary>
/// Ensaio da release R5 (Fase 3, F3-B65; PDV 0.16.0): o PDV desta árvore, sem tela, contra a API desta árvore, que anuncia
/// o <c>orcamento.criado_no_caixa</c> e o <c>orcamento.convertido</c> na v1 (até o F3-B65, fora do <c>versoes_schema</c>).
/// Depois do handshake o recurso da onda R5 abre (<c>RecursoNuvem.OrcamentoR5</c>), e com a chave <c>pdv.orcamento_pdv</c>
/// que o servidor do e2e ligou:
/// <list type="number">
/// <item>o orçamento que o ERP cria (6 latas com R$ 1,00 de desconto no total) desce ao espelho e entra na venda pelo
/// <c>ORC</c> + código no campo do produto, com a reserva do caixa 08 na nuvem; pago em dinheiro, a venda sobe na v3 do
/// <c>venda.finalizada</c> com o <c>orcamento.convertido</c> logo depois, e o ERP mostra o orçamento convertido nela, com o
/// mesmo total do caixa;</item>
/// <item>o segundo orçamento entra pelo F9 › Importar, escolhido na lista dos abertos (as setas e o Enter, sem digitar) e,
/// cancelada a venda, a reserva sai da nuvem (o orçamento segue aberto para outro caixa).</item>
/// </list>
/// Nenhum evento em erro. O PDV instalado (0.13.0 a 0.15.0) contra a mesma API é a matriz
/// <c>apps/api/test/e2e-pdv/compatibilidade.sh</c>, que também confere o orçamento nos quatro estados que descem (aberto,
/// reservado, convertido e excluído). O "Salvar como orçamento" no caixa (o <c>orcamento.criado_no_caixa</c> gravado pelo
/// PDV) fica de fora: o F3-B63 o deixou para um bloco seguinte, e a integração da API cobre o handler
/// (<c>apps/api/test/integracao/orcamentos-eventos-online.test.ts</c>).
/// </summary>
public sealed class ReleaseR5E2ETests
{
    private static readonly TimeSpan Esvaziar = TimeSpan.FromMinutes(3);

    public static bool Habilitado => EstadoE2E.Habilitado;

    [AvaloniaFact(SkipUnless = nameof(Habilitado), Skip = "Defina GENESIS_E2E_API e GENESIS_E2E_ESTADO (servidor de apps/api/test/e2e-pdv).")]
    public async Task Orcamento_do_erp_importado_no_caixa_reserva_converte_na_onda_r5_e_o_cancelamento_solta_a_reserva()
    {
        var estado = await EstadoE2E.CarregarAsync(TimeSpan.FromMinutes(3));
        using var erp = await ErpE2E.EntrarAsync(estado);
        using var pdv = await RoteiroE2E.IniciarAsync(new RedeSimulada());
        var terminal = await RoteiroE2E.AtivarECarregarAsync(pdv, estado, await erp.GerarCodigoAsync(estado.LojaId, estado.Caixas[7]));
        // O operador (perfil Supervisor de caixa) tem o `pdv.orcamento.importar` e o cancelamento da venda em andamento.
        var venda = await pdv.LogarAsync(estado.Operador.Login, estado.Operador.Pin, "100");
        var servico = pdv.Servicos.GetRequiredService<ServicoVenda>();
        var sync = pdv.Servicos.GetRequiredService<IServicoSincronizacao>();
        var fabrica = pdv.Servicos.GetRequiredService<FabricaPdvDb>();

        // 1. O handshake grava o anúncio da onda R5: os dois `orcamento.*` na v1, ao lado do que a R4 trouxe.
        await RoteiroE2E.EsperarOndaR3Async(pdv, venda);
        await using (var db = fabrica.CreateDbContext())
        {
            var versoes = (await db.EstadoConexao.AsNoTracking().SingleAsync()).VersoesSchemaNuvem;
            Assert.True(GravadorOutbox.RecursoDisponivel(versoes, "orcamento.criado_no_caixa", 1), versoes);
            Assert.True(GravadorOutbox.RecursoDisponivel(versoes, "orcamento.convertido", 1), versoes);
            Assert.True(GravadorOutbox.RecursoDisponivel(versoes, "venda.finalizada", 3), versoes);
        }

        Assert.True(await servico.OrcamentoDisponivelAsync(), "o F9 e o ORC com a chave ligada e o anúncio da R5");

        // 2. O orçamento do ERP desce ao espelho e entra pelo ORC + código, com o preço e o desconto dele e a reserva.
        var primeiro = await CriarOrcamentoAsync(erp, estado, "BAR R5 E2E", "1.00");
        await EsperarNoEspelhoAsync(fabrica, sync, primeiro.Id);
        await pdv.EntrarCodigoAsync(ServicoVenda.CodigoOrcamento(primeiro.Codigo));
        await pdv.EsperarAsync(() => servico.Atual is { Orcamento: { } v } && v.OrcamentoId == primeiro.Id && venda.Dialogo is null,
            $"orçamento importado ({pdv.Texto("TextoMensagem")})");
        Assert.Equal(6m, servico.Atual!.Itens.Where(i => !i.Cancelado).Sum(i => i.Quantidade));
        Assert.Equal(1.00m, servico.Atual.DescontoTotal);
        var reserva = (await erp.ObterAsync($"api/orcamentos/{primeiro.Id:D}"))["reserva"];
        Assert.Equal(8, reserva?["numeroCaixa"]?.GetValue<int>());
        var vendaOrcamento = servico.Atual.Id;
        var totalCaixa = servico.Atual.Total;
        pdv.Captura("e2e-r5-orcamento-importado");
        await RoteiroE2E.PagarEmDinheiroAsync(pdv, venda);
        await RoteiroE2E.EsperarAsync(() => Task.FromResult(sync.Situacao is { Online: true, Pendentes: 0 }), "venda do orçamento enviada", Esvaziar);

        await using (var db = fabrica.CreateDbContext())
        {
            var finalizada = await db.EventosSaida.AsNoTracking().SingleAsync(e => e.Tipo == "venda.finalizada" && e.AgregadoId == vendaOrcamento);
            Assert.Equal((3, StatusEventoSaida.Confirmado), (finalizada.VersaoSchema, finalizada.Status));
            var convertido = await db.EventosSaida.AsNoTracking().SingleAsync(e => e.Tipo == "orcamento.convertido");
            Assert.Equal((1, StatusEventoSaida.Confirmado), (convertido.VersaoSchema, convertido.Status));
            Assert.True(convertido.SequenciaTerminal > finalizada.SequenciaTerminal, "o convertido logo depois da venda");
        }

        // Na nuvem: o orçamento convertido na venda do caixa, sem reserva, e a venda com o orçamento e o total do caixa.
        var convertidoNoErp = await erp.ObterAsync($"api/orcamentos/{primeiro.Id:D}");
        Assert.Equal(("convertido", vendaOrcamento.ToString("D")),
            (convertidoNoErp["status"]!.GetValue<string>(), convertidoNoErp["vendaId"]?.GetValue<string>()));
        Assert.Null(convertidoNoErp["reserva"]);
        var detalheVenda = await erp.ObterAsync($"api/vendas/{vendaOrcamento:D}");
        Assert.Equal((primeiro.Id.ToString("D"), primeiro.Codigo),
            (detalheVenda["orcamento"]!["id"]!.GetValue<string>(), detalheVenda["orcamento"]!["codigo"]!.GetValue<int>()));
        Assert.Equal(totalCaixa, RoteiroE2E.Decimal(detalheVenda["total"]));

        // 3. O segundo orçamento escolhido na lista do F9 › Importar (as setas no campo do número e o Enter, sem digitar);
        // cancelada a venda, a reserva sai da nuvem.
        var segundo = await CriarOrcamentoAsync(erp, estado, "BAR R5 E2E CANCELADO", null);
        await EsperarNoEspelhoAsync(fabrica, sync, segundo.Id);
        pdv.Tecla(Key.F9);
        await pdv.EsperarAsync(() => venda.Dialogo is DialogoOrcamentoViewModel, $"F9 aberto ({pdv.Texto("TextoMensagem")})");
        await pdv.EsperarFocoAsync("CampoCodigoOrcamento");
        var dialogo = (DialogoOrcamentoViewModel)venda.Dialogo!;
        var posicao = dialogo.Abertos.ToList().FindIndex(o => o.Codigo == segundo.Codigo);
        Assert.True(posicao >= 0, "o segundo orçamento na lista dos abertos");
        for (var i = 0; i <= posicao; i++)
        {
            pdv.Tecla(Key.Down);
        }

        Assert.Equal((segundo.Codigo, ServicoVenda.CodigoOrcamento(segundo.Codigo)), (dialogo.Selecionado?.Codigo, dialogo.Codigo));
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => servico.Atual is { Orcamento: { } v } && v.OrcamentoId == segundo.Id && venda.Dialogo is null,
            $"orçamento importado pelo F9 ({pdv.Texto("TextoMensagem")})");
        Assert.Equal(8, (await erp.ObterAsync($"api/orcamentos/{segundo.Id:D}"))["reserva"]?["numeroCaixa"]?.GetValue<int>());
        await servico.CancelarVendaAsync("e2e: cliente desistiu do orçamento");
        await venda.RecarregarDoBancoAsync();
        await RoteiroE2E.EsperarAsync(async () => (await erp.ObterAsync($"api/orcamentos/{segundo.Id:D}"))["reserva"] is null,
            "a reserva solta pelo cancelamento", TimeSpan.FromSeconds(30));
        Assert.Equal("aberto", (await erp.ObterAsync($"api/orcamentos/{segundo.Id:D}"))["status"]!.GetValue<string>());

        Assert.Equal(0, (await erp.ObterAsync($"api/terminais/{terminal:D}/eventos-erro"))["total"]!.GetValue<int>());
        pdv.Captura("e2e-r5-fim");
    }

    /// <summary>
    /// O orçamento pelo <c>POST /api/orcamentos</c> do ERP, na loja do roteiro: 6 latas do produto do e2e, com o desconto no
    /// total em R$ (<paramref name="desconto"/>; nulo sem desconto). Devolve o id e o código (ORC + 5 dígitos no caixa).
    /// </summary>
    private static async Task<(Guid Id, int Codigo)> CriarOrcamentoAsync(ErpE2E erp, EstadoE2E estado, string nome, string? desconto)
    {
        var hoje = DateOnly.FromDateTime(DateTime.UtcNow.AddHours(-3)).ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);
        var criado = await erp.CriarAsync("api/orcamentos", new
        {
            lojaId = estado.LojaId,
            nome,
            data = hoje,
            diasValidade = 7,
            descontoTotal = desconto is null ? null : new { valor = desconto },
            itens = new[] { new { produtoId = estado.Produto.Id, quantidade = "6" } },
        });
        return (Guid.Parse(criado["id"]!.GetValue<string>()), criado["codigo"]!.GetValue<int>());
    }

    /// <summary>Espera o orçamento no espelho do caixa (o pull do fluxo <c>operacao</c>), pedindo a sincronização a cada volta.</summary>
    private static Task EsperarNoEspelhoAsync(FabricaPdvDb fabrica, IServicoSincronizacao sync, Guid orcamentoId) =>
        RoteiroE2E.EsperarAsync(async () =>
        {
            await using var db = fabrica.CreateDbContext();
            if (await db.Set<OrcamentoRegistro>().AnyAsync(o => o.Id == orcamentoId)
                && await db.Set<ItemOrcamentoRegistro>().AnyAsync(i => i.OrcamentoId == orcamentoId))
            {
                return true;
            }

            sync.SincronizarAgora();
            return false;
        }, "o orçamento no caixa", TimeSpan.FromMinutes(2));
}
