using System.Text.Json.Nodes;
using Avalonia.Headless.XUnit;
using GenesisPDV.App.Servicos;
using GenesisPDV.Data;
using GenesisPDV.Data.Entidades;
using GenesisPDV.Data.Manutencao;
using GenesisPDV.Data.Repositorios;
using GenesisPDV.Sync.Cliente;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace GenesisPDV.E2E.Tests;

/// <summary>
/// Ensaio da release R6 (Fase 3, F3-B68; PDV 0.17.0): o PDV desta árvore, sem tela, contra a API desta árvore. Com uma
/// venda em andamento no caixa 13, o ERP pede Terminais › Ressincronizar o fluxo <c>catalogo</c>; o caixa marca o fluxo,
/// baixa o catálogo de novo na sombra (<c>pdv_ressinc.db</c>) enquanto a venda continua, troca o espelho numa transação curta e
/// registra a ocorrência <c>RESSINCRONIZACAO</c>. A venda segue com os itens de antes, ganha mais um, é paga e sobe
/// confirmada; o catálogo continua com os produtos de antes, a sombra sai e nenhum evento fica em erro. O PDV instalado (0.13.0 a
/// 0.16.1) contra a mesma API é a matriz <c>apps/api/test/e2e-pdv/compatibilidade.sh</c> (o caixa antigo atende o mesmo
/// comando pelo caminho de antes: o cursor 0 por cima do espelho).
/// </summary>
public sealed class ReleaseR6E2ETests
{
    private static readonly TimeSpan Esvaziar = TimeSpan.FromMinutes(3);

    public static bool Habilitado => EstadoE2E.Habilitado;

    [AvaloniaFact(SkipUnless = nameof(Habilitado), Skip = "Defina GENESIS_E2E_API e GENESIS_E2E_ESTADO (servidor de apps/api/test/e2e-pdv).")]
    public async Task Ressincronizar_o_catalogo_com_a_venda_em_andamento_troca_o_espelho_sem_perder_a_venda()
    {
        var estado = await EstadoE2E.CarregarAsync(TimeSpan.FromMinutes(3));
        Assert.True(estado.Caixas.Count >= 13, "o décimo terceiro caixa do servidor do e2e (o do ensaio da R6)");
        using var erp = await ErpE2E.EntrarAsync(estado);
        using var pdv = await RoteiroE2E.IniciarAsync(new RedeSimulada());
        var terminal = await RoteiroE2E.AtivarECarregarAsync(pdv, estado, await erp.GerarCodigoAsync(estado.LojaId, estado.Caixas[12]));
        var venda = await pdv.LogarAsync(estado.Operador.Login, estado.Operador.Pin, "100");
        var servico = pdv.Servicos.GetRequiredService<ServicoVenda>();
        var sync = pdv.Servicos.GetRequiredService<IServicoSincronizacao>();
        var fabrica = pdv.Servicos.GetRequiredService<FabricaPdvDb>();
        await RoteiroE2E.EsperarOndaR3Async(pdv, venda);

        // Os produtos do espelho (outro roteiro pode mudar um preço no meio: conta-se só a presença).
        HashSet<Guid> Catalogo()
        {
            using var db = fabrica.CreateDbContext();
            return [.. db.Produtos.AsNoTracking().Select(p => p.Id)];
        }

        var antes = Catalogo();
        Assert.Contains(estado.Produto.Id, antes);

        // 1. A venda em andamento, e o ERP pede a ressincronização do catálogo.
        await RoteiroE2E.IncluirAsync(pdv, venda, estado.Produto.Ean);
        var vendaId = servico.Atual!.Id;
        var comando = await erp.CriarAsync($"api/terminais/{terminal:D}/ressincronizar", new { fluxo = "catalogo" });
        Assert.NotNull(comando["comandoId"]);

        // 2. O caixa baixa na sombra e troca; a venda continua na tela o tempo todo.
        await RoteiroE2E.EsperarAsync(async () =>
        {
            await using var db = fabrica.CreateDbContext();
            var trocada = await db.LogLocal.AsNoTracking().AnyAsync(l => l.Detalhes != null
                && l.Detalhes.Contains("\"" + CodigoOcorrencia.Ressincronizacao.Codigo + "\"") && l.Detalhes.Contains("\"catalogo\""));
            var marcada = await db.EstadoSincronizacao.AsNoTracking().AnyAsync(e => e.Fluxo == "catalogo" && e.Ressincronizar);
            // A marca sai na transação da troca, e o arquivo da sombra logo depois do commit.
            if (trocada && !marcada && !File.Exists(SombraRessincronizacao.Caminho(fabrica.CaminhoBanco)))
            {
                return true;
            }

            sync.SincronizarAgora();
            return false;
        }, "o catálogo baixado de novo e trocado", TimeSpan.FromMinutes(2));
        Assert.Equal(vendaId, servico.Atual?.Id);
        Assert.Superset(antes, Catalogo());
        pdv.Captura("e2e-r6-catalogo-trocado");

        // 3. A venda ganha mais um item (o catálogo novo), é paga e sobe confirmada.
        await RoteiroE2E.IncluirAsync(pdv, venda, estado.Produto.Ean);
        Assert.Equal(2m, servico.Atual!.Itens.Where(i => !i.Cancelado).Sum(i => i.Quantidade));
        await RoteiroE2E.PagarEmDinheiroAsync(pdv, venda);
        await RoteiroE2E.EsperarAsync(() => Task.FromResult(sync.Situacao is { Online: true, Pendentes: 0 }), "a venda enviada", Esvaziar);
        await using (var db = fabrica.CreateDbContext())
        {
            var finalizada = await db.EventosSaida.AsNoTracking().SingleAsync(e => e.Tipo == "venda.finalizada" && e.AgregadoId == vendaId);
            Assert.Equal(StatusEventoSaida.Confirmado, finalizada.Status);
        }

        var detalhe = await erp.ObterAsync($"api/vendas/{vendaId:D}");
        Assert.Equal("finalizada", detalhe["status"]?.GetValue<string>());
        Assert.Equal(0, (await erp.ObterAsync($"api/terminais/{terminal:D}/eventos-erro"))["total"]!.GetValue<int>());
        pdv.Captura("e2e-r6-fim");
    }
}
