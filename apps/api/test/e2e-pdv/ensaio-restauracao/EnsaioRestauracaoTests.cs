using System.Text.Json.Nodes;
using Avalonia.Headless.XUnit;
using GenesisPDV.Data;
using GenesisPDV.Sync.Cliente;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace GenesisPDV.E2E.Tests;

/// <summary>
/// Ensaio do banco da nuvem restaurado com o PDV instalado nas lojas (Fase 3, F3-B71 › Testes; F3-Q50 = D292; README da
/// API › decisão 297). Este arquivo fica em <c>apps/api/test/e2e-pdv/ensaio-restauracao</c>, fora do PDV desta árvore:
/// o <c>compatibilidade.sh</c> o copia para o projeto E2E da tag extraída (as tags de <c>tags.txt</c>, ao lado) e o roda
/// depois do roteiro da própria tag, contra a mesma API. Por isso só usa o que existe igual em todas essas tags
/// (<c>EstadoE2E</c>, <c>ErpE2E</c>, <c>RoteiroE2E</c>, <c>AmbienteUi</c>, <c>IServicoSincronizacao</c>,
/// <c>FabricaPdvDb</c> com <c>Produtos</c> e <c>EstadoSincronizacao</c>). O backup, a restauração e o
/// <c>db:pos-restauracao</c> são pedidos ao controle do servidor do e2e (<c>GENESIS_E2E_CONTROLE</c>,
/// <c>controle.ts</c>), sempre com a API parada; o caixa é o nono (<c>Caixas[8]</c>), que nenhum roteiro das tags usa.
/// <list type="number">
/// <item>O preço de antes do backup (4,11) muda no ERP, o caixa ativa e faz a carga inicial.</item>
/// <item>O backup do banco da empresa.</item>
/// <item>O ERP muda o preço (4,22) e o caixa puxa: o cursor do catálogo fica acima da <c>seq_versao</c> do backup.</item>
/// <item>A nuvem volta no tempo (o backup no lugar e o <c>migrar-empresas</c>) e a API sobe sem o comando: o caixa vê o
/// teto abaixo do cursor, grava a marca <c>ressincronizar</c> e fica com o preço de depois do backup.</item>
/// <item>O <c>db:pos-restauracao</c> de verdade com a API parada, e a API de volta: o comando chega no heartbeat, a marca
/// sai e o preço restaurado (4,11) chega ao SQLite do caixa com <c>versao</c> acima do cursor antigo.</item>
/// <item>O ERP muda o preço (4,33) e o preço novo chega ao SQLite do caixa.</item>
/// </list>
/// </summary>
public sealed class EnsaioRestauracaoTests
{
    public const string VariavelControle = "GENESIS_E2E_CONTROLE";
    private static readonly TimeSpan CicloAte = TimeSpan.FromSeconds(120);

    public static bool Habilitado => EstadoE2E.Habilitado;

    [AvaloniaFact(SkipUnless = nameof(Habilitado), Skip = "Defina GENESIS_E2E_API, GENESIS_E2E_ESTADO e GENESIS_E2E_CONTROLE (compatibilidade.sh).")]
    public async Task Banco_restaurado_e_pos_restauracao_o_preco_do_erp_chega_ao_caixa_da_tag()
    {
        var urlControle = Environment.GetEnvironmentVariable(VariavelControle) is { Length: > 0 } definida
            ? new Uri(definida.TrimEnd('/') + "/")
            : throw new InvalidOperationException($"Defina {VariavelControle} com o controle do servidor do e2e (E2E_PORTA_CONTROLE).");
        var estado = await EstadoE2E.CarregarAsync(TimeSpan.FromMinutes(3));
        Assert.True(estado.Caixas.Count >= 9, "o nono caixa do servidor do e2e (o do ensaio do banco restaurado)");
        using var erp = await ErpE2E.EntrarAsync(estado);
        using var controle = new HttpClient { BaseAddress = urlControle, Timeout = TimeSpan.FromMinutes(4) };
        var produtoId = estado.Produto.Id;

        // 1. O preço de antes do backup, a ativação e a carga inicial.
        await erp.AlterarPrecoAsync(produtoId, "4.11");
        using var pdv = await RoteiroE2E.IniciarAsync();
        await RoteiroE2E.AtivarECarregarAsync(pdv, estado, await erp.GerarCodigoAsync(estado.LojaId, estado.Caixas[8]));
        var sync = pdv.Servicos.GetRequiredService<IServicoSincronizacao>();
        var fabrica = pdv.Servicos.GetRequiredService<FabricaPdvDb>();
        Assert.Equal(4.11m, (await ProdutoAsync()).Preco);

        // 2. O backup.
        var seqBackup = (await ControleAsync("backup"))["seq_versao"]!.GetValue<long>();

        // 3. Depois do backup: o preço muda no ERP e o caixa puxa, com o cursor acima de tudo o que o backup tem.
        await erp.AlterarPrecoAsync(produtoId, "4.22");
        await EsperarAsync(async () => (await ProdutoAsync()).Preco == 4.22m, "preço de depois do backup no caixa");
        var cursorAntes = (await CatalogoAsync()).Cursor;
        Assert.True(cursorAntes > seqBackup, $"cursor do catálogo {cursorAntes} acima da seq_versao do backup {seqBackup}");

        // 4. A nuvem volta no tempo e a API sobe sem o comando: o caixa da tag vê o teto abaixo do cursor e espera.
        var seqRestaurada = (await ControleAsync("restaurar"))["seq_versao"]!.GetValue<long>();
        Assert.True(seqRestaurada < cursorAntes, $"seq_versao restaurada {seqRestaurada} abaixo do cursor do caixa {cursorAntes}");
        await EsperarAsync(async () => (await CatalogoAsync()).Ressincronizar, "marca ressincronizar no catálogo do caixa");
        Assert.Equal(4.22m, (await ProdutoAsync()).Preco);

        // 5. O db:pos-restauracao com a API parada, e a API de volta: o preço restaurado chega ao SQLite do caixa.
        var pos = await ControleAsync("pos-restauracao");
        var saida = string.Join('\n', pos["saida"]!.AsArray().Select(l => l!.GetValue<string>()));
        Assert.Contains("ressincronizar pedido a", saida, StringComparison.Ordinal);
        Assert.True(pos["seq_versao"]!.GetValue<long>() > cursorAntes, $"seq_versao depois do comando acima do cursor {cursorAntes}: {saida}");
        await EsperarAsync(async () => !(await CatalogoAsync()).Ressincronizar && (await ProdutoAsync()).Preco == 4.11m,
            "marca atendida e preço restaurado no caixa");
        var restaurado = await ProdutoAsync();
        Assert.True(restaurado.Versao > cursorAntes, $"versão local {restaurado.Versao} do produto acima do cursor antigo {cursorAntes}");

        // 6. O preço que o ERP muda depois da restauração chega ao caixa instalado.
        await erp.AlterarPrecoAsync(produtoId, "4.33");
        await EsperarAsync(async () => (await ProdutoAsync()).Preco == 4.33m, "preço novo do ERP no caixa depois da restauração");
        Assert.True((await CatalogoAsync()).Cursor > restaurado.Versao, "cursor do catálogo avançou depois da restauração");
        pdv.Captura("e2e-ensaio-restauracao-preco-novo");

        async Task<JsonNode> ControleAsync(string operacao)
        {
            using var r = await controle.PostAsync(new Uri(operacao, UriKind.Relative), content: null);
            var texto = await r.Content.ReadAsStringAsync();
            Assert.True(r.IsSuccessStatusCode, $"controle {operacao}: HTTP {(int)r.StatusCode} {texto}");
            return JsonNode.Parse(texto)!;
        }

        async Task<(decimal Preco, long Versao)> ProdutoAsync()
        {
            await using var db = fabrica.CreateDbContext();
            var p = await db.Produtos.AsNoTracking().SingleAsync(x => x.Id == produtoId);
            return (p.PrecoVenda, p.Versao);
        }

        async Task<(long Cursor, bool Ressincronizar)> CatalogoAsync()
        {
            await using var db = fabrica.CreateDbContext();
            var e = await db.EstadoSincronizacao.AsNoTracking().SingleAsync(x => x.Fluxo == "catalogo");
            return (e.Cursor, e.Ressincronizar);
        }

        // O ciclo de produção é de 30 s: cada tentativa que falha pede o ciclo agora (heartbeat, comandos e pull).
        Task EsperarAsync(Func<Task<bool>> condicao, string descricao) =>
            RoteiroE2E.EsperarAsync(async () =>
            {
                if (await condicao())
                {
                    return true;
                }

                sync.SincronizarAgora();
                return false;
            }, descricao, CicloAte);
    }
}
