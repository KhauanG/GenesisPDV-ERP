using Avalonia.Headless.XUnit;
using Avalonia.Input;
using GenesisPDV.App.Tests;
using GenesisPDV.App.Servicos;
using GenesisPDV.App.ViewModels;
using GenesisPDV.Data;
using GenesisPDV.Data.Entidades;
using GenesisPDV.Hardware.Impressora;
using GenesisPDV.Sync.Cliente;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace GenesisPDV.E2E.Tests;

/// <summary>
/// O critério nº 3 da PDV 24.3 num caixa de teste (Fase 3, F3-B73; README do PDV › decisão 144): o PDV desta árvore, sem
/// tela, contra a API desta árvore. No caixa 10, duas latas pelo F9 › Ctrl+S viram o orçamento "BAR SALVO NO CAIXA E2E": a
/// venda é encerrada sem venda (nenhum evento dela), o <c>orcamento.criado_no_caixa</c> sobe na hora, o número volta no
/// prazo e o orçamento sai impresso com ele; o ERP mostra o orçamento com a origem "pdv", o mesmo número e o mesmo total. No
/// caixa 11, o orçamento desce pelo fluxo <c>operacao</c>, entra pelo <c>ORC</c> + número com a reserva do caixa 11 e, pago
/// em dinheiro, o ERP o mostra convertido na venda. Nenhum evento em erro nos dois caixas.
/// </summary>
public sealed class OrcamentoSalvoE2ETests
{
    private const string Nome = "BAR SALVO NO CAIXA E2E";

    private static readonly TimeSpan Esvaziar = TimeSpan.FromMinutes(3);

    public static bool Habilitado => EstadoE2E.Habilitado;

    [AvaloniaFact(SkipUnless = nameof(Habilitado), Skip = "Defina GENESIS_E2E_API e GENESIS_E2E_ESTADO (servidor de apps/api/test/e2e-pdv).")]
    public async Task Orcamento_salvo_no_caixa_volta_com_o_numero_impresso_e_outro_caixa_o_importa_e_converte()
    {
        var estado = await EstadoE2E.CarregarAsync(TimeSpan.FromMinutes(3));
        Assert.True(estado.Caixas.Count >= 11, "o décimo e o décimo primeiro caixas do servidor do e2e (F3-B73)");
        using var erp = await ErpE2E.EntrarAsync(estado);
        Guid orcamentoId;
        int codigo;
        decimal total;

        // 1. Caixa 10: a venda vira orçamento pelo F9 › Ctrl+S, e o número volta no prazo.
        using (var pdv = await RoteiroE2E.IniciarAsync(new RedeSimulada()))
        {
            var terminal = await RoteiroE2E.AtivarECarregarAsync(pdv, estado, await erp.GerarCodigoAsync(estado.LojaId, estado.Caixas[9]));
            var venda = await pdv.LogarAsync(estado.Operador.Login, estado.Operador.Pin, "100");
            var servico = pdv.Servicos.GetRequiredService<ServicoVenda>();
            var sync = pdv.Servicos.GetRequiredService<IServicoSincronizacao>();
            var fabrica = pdv.Servicos.GetRequiredService<FabricaPdvDb>();
            servico.EsperaNumeroOrcamento = TimeSpan.FromSeconds(30);
            await RoteiroE2E.EsperarOndaR3Async(pdv, venda);
            Assert.True(await servico.OrcamentoDisponivelAsync(), "o F9 com a chave ligada e o anúncio da R5");

            await RoteiroE2E.IncluirAsync(pdv, venda, estado.Produto.Ean);
            await RoteiroE2E.IncluirAsync(pdv, venda, estado.Produto.Ean);
            var vendaId = servico.Atual!.Id;
            total = servico.Atual.Total;
            pdv.Tecla(Key.F9);
            await pdv.EsperarAsync(() => venda.Dialogo is DialogoOrcamentoViewModel, $"F9 aberto ({pdv.Texto("TextoMensagem")})");
            pdv.Tecla(Key.S, RawInputModifiers.Control);
            await pdv.EsperarAsync(() => venda.Dialogo is DialogoSalvarOrcamentoViewModel, $"Ctrl+S ({(venda.Dialogo as DialogoViewModel)?.Erro})");
            await pdv.EsperarFocoAsync("CampoNomeOrcamento");
            pdv.Digitar(Nome);
            pdv.Tecla(Key.Enter);
            await pdv.EsperarAsync(() => venda.Dialogo is null && servico.Atual is null, $"venda salva como orçamento ({(venda.Dialogo as DialogoViewModel)?.Erro})", 60_000);
            Assert.StartsWith("Orçamento ORC", venda.Mensagem, StringComparison.Ordinal);
            pdv.Captura("e2e-f3b73-orcamento-salvo");

            await using (var db = fabrica.CreateDbContext())
            {
                var evento = await db.EventosSaida.AsNoTracking().SingleAsync(e => e.Tipo == "orcamento.criado_no_caixa");
                Assert.Equal((1, StatusEventoSaida.Confirmado), (evento.VersaoSchema, evento.Status));
                orcamentoId = evento.AgregadoId;
                Assert.False(await db.EventosSaida.AnyAsync(e => e.AgregadoId == vendaId), "a venda encerrada sem venda não sobe");
                var linha = await db.Set<OrcamentoRegistro>().AsNoTracking().SingleAsync(o => o.Id == orcamentoId);
                codigo = linha.Codigo;
                Assert.True(codigo > 0, "o número na linha local");
                Assert.Contains(ServicoVenda.CodigoOrcamento(codigo), venda.Mensagem, StringComparison.Ordinal);
                var impresso = RenderizadorEscPos.RenderizarTexto(await db.FilaImpressao.AsNoTracking()
                    .Where(f => f.TipoDocumento == LayoutOrcamento.TipoDocumento && f.ReferenciaId == orcamentoId).Select(f => f.Conteudo).SingleAsync());
                Assert.Contains(ServicoVenda.CodigoOrcamento(codigo), impresso, StringComparison.Ordinal);
            }

            // Na nuvem: o orçamento do caixa, com o número e o total da venda.
            var noErp = await erp.ObterAsync($"api/orcamentos/{orcamentoId:D}");
            Assert.Equal((codigo, "pdv", "aberto", Nome),
                (noErp["codigo"]!.GetValue<int>(), noErp["origem"]!.GetValue<string>(), noErp["status"]!.GetValue<string>(), noErp["nome"]!.GetValue<string>()));
            Assert.Equal(total, RoteiroE2E.Decimal(noErp["total"]));
            await RoteiroE2E.EsperarAsync(() => Task.FromResult(sync.Situacao is { Online: true, Pendentes: 0 }), "fila do caixa 10 vazia", Esvaziar);
            Assert.Equal(0, (await erp.ObterAsync($"api/terminais/{terminal:D}/eventos-erro"))["total"]!.GetValue<int>());
        }

        // 2. Caixa 11: o orçamento desce, entra pelo ORC + número com a reserva e, pago, converte na nuvem.
        using (var pdv = await RoteiroE2E.IniciarAsync(new RedeSimulada()))
        {
            var terminal = await RoteiroE2E.AtivarECarregarAsync(pdv, estado, await erp.GerarCodigoAsync(estado.LojaId, estado.Caixas[10]));
            var venda = await pdv.LogarAsync(estado.Operador.Login, estado.Operador.Pin, "100");
            var servico = pdv.Servicos.GetRequiredService<ServicoVenda>();
            var sync = pdv.Servicos.GetRequiredService<IServicoSincronizacao>();
            var fabrica = pdv.Servicos.GetRequiredService<FabricaPdvDb>();
            await RoteiroE2E.EsperarOndaR3Async(pdv, venda);
            await RoteiroE2E.EsperarAsync(async () =>
            {
                await using var db = fabrica.CreateDbContext();
                if (await db.Set<OrcamentoRegistro>().AnyAsync(o => o.Id == orcamentoId && o.Codigo == codigo)
                    && await db.Set<ItemOrcamentoRegistro>().AnyAsync(i => i.OrcamentoId == orcamentoId))
                {
                    return true;
                }

                sync.SincronizarAgora();
                return false;
            }, "o orçamento do caixa 10 no espelho do caixa 11", TimeSpan.FromMinutes(2));

            await pdv.EntrarCodigoAsync(ServicoVenda.CodigoOrcamento(codigo));
            await pdv.EsperarAsync(() => servico.Atual is { Orcamento: { } v } && v.OrcamentoId == orcamentoId && venda.Dialogo is null,
                $"orçamento importado no caixa 11 ({pdv.Texto("TextoMensagem")})");
            Assert.Equal(total, servico.Atual!.Total);
            Assert.Equal(11, (await erp.ObterAsync($"api/orcamentos/{orcamentoId:D}"))["reserva"]?["numeroCaixa"]?.GetValue<int>());
            var vendaOrcamento = servico.Atual.Id;
            await RoteiroE2E.PagarEmDinheiroAsync(pdv, venda);
            await RoteiroE2E.EsperarAsync(() => Task.FromResult(sync.Situacao is { Online: true, Pendentes: 0 }), "venda do caixa 11 enviada", Esvaziar);

            var convertido = await erp.ObterAsync($"api/orcamentos/{orcamentoId:D}");
            Assert.Equal(("convertido", vendaOrcamento.ToString("D")), (convertido["status"]!.GetValue<string>(), convertido["vendaId"]?.GetValue<string>()));
            Assert.Equal(0, (await erp.ObterAsync($"api/terminais/{terminal:D}/eventos-erro"))["total"]!.GetValue<int>());
            pdv.Captura("e2e-f3b73-fim");
        }
    }
}
