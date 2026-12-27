using System.Text.Json.Nodes;
using Avalonia.Headless.XUnit;
using Avalonia.Input;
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
/// Ensaio da release R3 (Fase 3, F3-B30; PDV 0.14.0): o PDV desta árvore, sem tela, contra a API desta árvore, que anuncia
/// o <c>venda.finalizada</c> v2 em <c>versoes_schema</c>. Depois do handshake o recurso da onda abre, e uma venda só pelo
/// teclado junta o que a onda trouxe ao balcão: o vendedor (F7, antes do primeiro item), a lata gelada (<c>Alt+G</c>) no
/// atacado (F8, com a permissão do Supervisor de caixa), a porção com o molho (o diálogo dos complementos), o iogurte com o
/// lote da lista, o queijo com o peso digitado (o diálogo "Peso (kg)") e a etiqueta de balança por valor do mesmo queijo.
/// A venda sobe na v2 (desde a R4, F3-B53, na v3, o mesmo documento) e a nuvem a aplica sem erro: o tipo de preço, o vendedor, o lote, a origem e o peso digitado de
/// cada item no detalhe do ERP, a baixa do molho vinculado (a v2 e a v3 baixam o complemento; a v1, não) e as auditorias
/// novas da onda.
/// O PDV instalado (0.13.0) contra a mesma API é a matriz <c>apps/api/test/e2e-pdv/compatibilidade.sh</c>.
/// </summary>
public sealed class ReleaseR3E2ETests
{
    private static readonly TimeSpan Esvaziar = TimeSpan.FromMinutes(3);

    public static bool Habilitado => EstadoE2E.Habilitado;

    [AvaloniaFact(SkipUnless = nameof(Habilitado), Skip = "Defina GENESIS_E2E_API e GENESIS_E2E_ESTADO (servidor de apps/api/test/e2e-pdv).")]
    public async Task Venda_com_complemento_lote_etiqueta_peso_digitado_gelada_atacado_e_vendedor_sobe_na_v2_e_a_nuvem_aplica()
    {
        var estado = await EstadoE2E.CarregarAsync(TimeSpan.FromMinutes(3));
        var r3 = estado.R3 ?? throw new InvalidOperationException("O estado do servidor do e2e não tem o catálogo da R3 (servidor.ts antigo?).");
        using var erp = await ErpE2E.EntrarAsync(estado);
        using var pdv = await RoteiroE2E.IniciarAsync(new RedeSimulada());
        var terminal = await RoteiroE2E.AtivarECarregarAsync(pdv, estado, await erp.GerarCodigoAsync(estado.LojaId, estado.Caixas[5]));
        var venda = await pdv.LogarAsync(estado.Operador.Login, estado.Operador.Pin, "100");
        var servico = pdv.Servicos.GetRequiredService<ServicoVenda>();
        var sync = pdv.Servicos.GetRequiredService<IServicoSincronizacao>();
        var fabrica = pdv.Servicos.GetRequiredService<FabricaPdvDb>();
        var molhoAntes = (await RoteiroE2E.SaldosAsync(erp, estado, r3.Molho.Id, "MOLHO BARBECUE R3")).Values.Sum();

        // 1. O primeiro handshake depois da ativação grava o anúncio da v2: o recurso da onda R3 abre.
        await RoteiroE2E.EsperarOndaR3Async(pdv, venda);
        await using (var db = fabrica.CreateDbContext())
        {
            var versoes = (await db.EstadoConexao.AsNoTracking().SingleAsync()).VersoesSchemaNuvem;
            Assert.True(GravadorOutbox.RecursoDisponivel(versoes, "venda.finalizada", 2), versoes);
        }

        // 2. F7 com o caixa livre: o vendedor da próxima venda (o único vendedor da loja).
        pdv.Tecla(Key.F7);
        await pdv.EsperarAsync(() => venda.Dialogo is DialogoVendedorViewModel { Resultados.Count: > 0 }, "a lista dos vendedores");
        var vendedores = (DialogoVendedorViewModel)venda.Dialogo!;
        Assert.Equal([r3.Vendedor.Id], vendedores.Resultados.Select(v => v.Id));
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => venda.Dialogo is null, "vendedor escolhido");

        // 3. A lata, gelada (Alt+G) e no atacado (F8): 4,50 do atacado + 1,00 da gelada, dentro do preço.
        await RoteiroE2E.IncluirAsync(pdv, venda, r3.Lata.Ean!);
        Assert.Equal(r3.Vendedor.Id, servico.Atual!.VendedorId);
        pdv.Tecla(Key.G, RawInputModifiers.Alt);
        await pdv.EsperarAsync(() => venda.Itens[0].Unitario == "6,00", $"lata gelada ({venda.Mensagem})");
        pdv.Tecla(Key.F8);
        await pdv.EsperarAsync(() => venda.TipoPrecoAtivoTexto is not null && venda.Dialogo is null, $"atacado ({venda.Mensagem})");
        await pdv.EsperarAsync(() => venda.Itens[0].Unitario == "5,50", $"lata gelada no atacado ({venda.Itens[0].Unitario})");

        // 4. A porção com o molho: o grupo obrigatório de uma opção, a 1 marcada e Enter (25,00 + 2,00).
        await pdv.EntrarCodigoAsync(r3.Porcao.Ean!);
        await pdv.EsperarFocoAsync("DialogoComplementos");
        Assert.IsType<DialogoComplementosViewModel>(venda.Dialogo);
        pdv.Tecla(Key.D1);
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => venda.Dialogo is null && venda.Itens.Count == 2, $"porção incluída ({venda.Mensagem})");
        Assert.Equal("27,00", venda.Itens[1].Unitario);

        // 5. O iogurte: a lista com o único lote da loja, Enter escolhe.
        await pdv.EntrarCodigoAsync(r3.Iogurte.Ean);
        await pdv.EsperarFocoAsync("CampoLote");
        var lotes = Assert.IsType<DialogoLoteViewModel>(venda.Dialogo);
        Assert.Equal([r3.Iogurte.Lote], lotes.Linhas.Select(l => l.Codigo));
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => venda.Dialogo is null && venda.Itens.Count == 3, $"iogurte com o lote ({venda.Mensagem})");

        // 6. O queijo pelo EAN: o peso digitado (o Supervisor de caixa tem pdv.venda.peso_manual, sem PIN).
        await pdv.EntrarCodigoAsync(r3.Queijo.Ean);
        await pdv.EsperarFocoAsync("CampoPeso");
        var peso = Assert.IsType<DialogoPesoViewModel>(venda.Dialogo);
        peso.Peso = "0,750";
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => venda.Dialogo is null && venda.Itens.Count == 4, $"queijo pesado ({peso.Erro ?? venda.Mensagem})");

        // 7. A etiqueta de balança por valor do mesmo queijo (PLU 123, R$ 15,90): outra linha, sem pedir o peso.
        await pdv.EntrarCodigoAsync(r3.Queijo.Etiqueta);
        await pdv.EsperarAsync(() => venda.Dialogo is null && venda.Itens.Count == 5, $"etiqueta incluída ({venda.Mensagem})");
        var itensCaixa = servico.Atual!.Itens;
        Assert.Equal(
            [5.50m, 27.00m, 3.50m, 29.93m, 15.90m],
            itensCaixa.Select(i => i.ValorBruto));
        pdv.Captura("e2e-r3-venda-da-onda");

        var vendaId = servico.Atual.Id;
        await RoteiroE2E.PagarEmDinheiroAsync(pdv, venda);
        await RoteiroE2E.EsperarAsync(() => Task.FromResult(sync.Situacao is { Online: true, Pendentes: 0 }), "venda da R3 enviada", Esvaziar);

        // 8. No caixa: a venda subiu na maior versão anunciada, com o molho dentro do item e confirmada pela nuvem. Desde a
        //    R4 (F3-B53) a API desta árvore anuncia também a v3, e o PDV desta árvore (0.15.0) a grava; a v3 tem o mesmo
        //    documento da v2 (o molho, o vendedor, o lote). O 0.14.x das tags continua na v2 (a matriz de compatibilidade).
        await using (var db = fabrica.CreateDbContext())
        {
            var evento = await db.EventosSaida.AsNoTracking().SingleAsync(e => e.Tipo == "venda.finalizada" && e.AgregadoId == vendaId);
            Assert.Equal((3, StatusEventoSaida.Confirmado), (evento.VersaoSchema, evento.Status));
            var payload = JsonNode.Parse(evento.Payload)!;
            Assert.Equal(r3.Vendedor.Id.ToString(), payload["vendas"]!["vendedor_id"]!.GetValue<string>());
            var complemento = Assert.Single(payload["itens_venda_complementos"]!.AsArray())!;
            Assert.Equal(("MOLHO BARBECUE R3", "2.0000"),
                (complemento["descricao"]!.GetValue<string>(), complemento["preco_adicional"]!.GetValue<string>()));
            // O vinculado Matéria-prima a nuvem baixa pelo cadastro: a lista do caixa vai vazia (só a chave da v2).
            Assert.Empty(complemento["componentes_estoque"]!.AsArray());
        }

        // 9. Na nuvem (o detalhe do ERP): atacado, o vendedor, o lote, a etiqueta e o peso digitado; nenhum evento com erro.
        var detalhe = await erp.ObterAsync($"api/vendas/{vendaId:D}");
        Assert.Equal(("finalizada", "atacado", r3.Vendedor.Nome),
            (detalhe["status"]!.GetValue<string>(), detalhe["tipoPreco"]!.GetValue<string>(), detalhe["vendedorNome"]!.GetValue<string>()));
        var itens = detalhe["itens"]!.AsArray().Select(i => i!).OrderBy(i => i["sequencia"]!.GetValue<int>()).ToList();
        Assert.Equal(5, itens.Count);
        Assert.Equal([r3.Lata.Id, r3.Porcao.Id, r3.Iogurte.Id, r3.Queijo.Id, r3.Queijo.Id],
            itens.Select(i => Guid.Parse(i["produtoId"]!.GetValue<string>())));
        Assert.Equal([5.50m, 27.00m, 3.50m, 29.93m, 15.90m], itens.Select(i => RoteiroE2E.Decimal(i["valorBruto"])));
        Assert.Equal("atacado", itens[0]["origemPreco"]!.GetValue<string>());
        Assert.Equal(r3.Iogurte.Lote, itens[2]["lote"]!.GetValue<string>());
        Assert.Equal((true, "teclado"), (itens[3]["pesoDigitado"]!.GetValue<bool>(), itens[3]["origemEntrada"]!.GetValue<string>()));
        Assert.Equal((false, "etiqueta"), (itens[4]["pesoDigitado"]!.GetValue<bool>(), itens[4]["origemEntrada"]!.GetValue<string>()));
        Assert.Equal(0, (await erp.ObterAsync($"api/terminais/{terminal:D}/eventos-erro"))["total"]!.GetValue<int>());

        // O molho vinculado baixou 1 (a porção × o molho × a quantidade de baixa): a v2 e a v3 baixam o complemento.
        await RoteiroE2E.EsperarAsync(async () =>
                (await RoteiroE2E.SaldosAsync(erp, estado, r3.Molho.Id, "MOLHO BARBECUE R3")).Values.Sum() == molhoAntes - 1m,
            "baixa do molho na nuvem", TimeSpan.FromSeconds(30));

        // As auditorias da onda (que o caixa só grava e sobe com o recurso) chegam à nuvem no lote seguinte.
        await RoteiroE2E.EnviarAuditoriaAsync(pdv);
        Assert.True(await erp.AuditoriaAsync("tipo_preco_alterado", "pdv") >= 1, "tipo_preco_alterado na auditoria da nuvem");
        Assert.True(await erp.AuditoriaAsync("peso_digitado", "pdv") >= 1, "peso_digitado na auditoria da nuvem");
    }
}
