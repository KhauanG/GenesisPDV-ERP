using System.Text.Json.Nodes;
using Avalonia.Headless.XUnit;
using GenesisPDV.Data;
using GenesisPDV.Sync.Cliente;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace GenesisPDV.E2E.Tests;

/// <summary>
/// Ensaio da ressincronização publicada pela migração da nuvem com o PDV instalado nas lojas (Fase 3, F3-B67 › Testes;
/// SYNC 17.6; README da API › decisão 302). Como o <c>EnsaioRestauracaoTests</c>, este arquivo fica em
/// <c>apps/api/test/e2e-pdv/ensaio-restauracao</c>, o <c>compatibilidade.sh</c> o copia para o projeto E2E das tags de
/// <c>tags.txt</c> e o roda depois do ensaio do banco restaurado, contra a mesma API; só usa o que existe igual nessas
/// tags (<c>EstadoE2E</c>, <c>ErpE2E</c>, <c>RoteiroE2E</c>, <c>IServicoSincronizacao</c>, <c>FabricaPdvDb</c> com
/// <c>Produtos</c>, <c>Pessoas</c>, <c>ComandosRecebidos</c> e <c>EstadoSincronizacao</c>). As migrações de teste
/// (<c>migracao.ts</c>) são pedidas ao controle do servidor do e2e (<c>GENESIS_E2E_CONTROLE</c>), com a API parada; o
/// caixa é o décimo segundo (<c>Caixas[11]</c>), que nenhum outro roteiro usa. Confere <b>o valor no SQLite</b>, não a
/// chegada do comando.
/// <list type="number">
/// <item>Uma pessoa sem relevância (fora do fluxo <c>pessoas</c>) e o preço 5,10 no ERP; o caixa ativa e faz a carga
/// inicial: o preço chega, a pessoa não.</item>
/// <item>Caso (a): a migração marcada com <c>pessoas</c> dá à pessoa a relevância de todas as lojas, sem mudar a
/// <c>versao</c> dela (abaixo do cursor do caixa): o comando chega e a pessoa aparece no SQLite.</item>
/// <item>Caso (b) com o comando: a migração marcada com <c>catalogo</c> muda o preço sem mudar a <c>versao</c>: o caixa
/// executa o comando e puxa o catálogo de novo, mas fica com 5,10 (a linha com a mesma <c>versao</c> é ignorada).</item>
/// <item>Caso (b) do jeito certo: a migração seguinte, sem comando, toca o produto na preparação: o preço da nuvem
/// (5,20) chega ao SQLite com <c>versao</c> acima do cursor de antes.</item>
/// </list>
/// </summary>
public sealed class EnsaioMigracaoTests
{
    private const string NomePessoa = "CLIENTE MIGRACAO E2E";
    private static readonly TimeSpan CicloAte = TimeSpan.FromSeconds(120);

    public static bool Habilitado => EstadoE2E.Habilitado;

    [AvaloniaFact(SkipUnless = nameof(Habilitado), Skip = "Defina GENESIS_E2E_API, GENESIS_E2E_ESTADO e GENESIS_E2E_CONTROLE (compatibilidade.sh).")]
    public async Task Migracao_da_nuvem_marcada_e_tocada_o_dado_certo_chega_ao_caixa_da_tag()
    {
        var urlControle = Environment.GetEnvironmentVariable(EnsaioRestauracaoTests.VariavelControle) is { Length: > 0 } definida
            ? new Uri(definida.TrimEnd('/') + "/")
            : throw new InvalidOperationException($"Defina {EnsaioRestauracaoTests.VariavelControle} com o controle do servidor do e2e (E2E_PORTA_CONTROLE).");
        var estado = await EstadoE2E.CarregarAsync(TimeSpan.FromMinutes(3));
        Assert.True(estado.Caixas.Count >= 12, "o décimo segundo caixa do servidor do e2e (o do ensaio da migração)");
        using var erp = await ErpE2E.EntrarAsync(estado);
        using var controle = new HttpClient { BaseAddress = urlControle, Timeout = TimeSpan.FromMinutes(4) };
        var produtoId = estado.Produto.Id;

        // 1. A pessoa fora do fluxo, o preço, a ativação e a carga inicial.
        var pessoaId = Guid.Parse((await ControleAsync("migracao-preparar"))["pessoa_id"]!.GetValue<string>());
        await erp.AlterarPrecoAsync(produtoId, "5.10");
        using var pdv = await RoteiroE2E.IniciarAsync();
        await RoteiroE2E.AtivarECarregarAsync(pdv, estado, await erp.GerarCodigoAsync(estado.LojaId, estado.Caixas[11]));
        var sync = pdv.Servicos.GetRequiredService<IServicoSincronizacao>();
        var fabrica = pdv.Servicos.GetRequiredService<FabricaPdvDb>();
        await EsperarAsync(async () => (await ProdutoAsync()).Preco == 5.10m, "preço de antes da migração no caixa");
        Assert.Null(await PessoaAsync());
        var pessoasAntes = await CursorAsync("pessoas");

        // 2. Caso (a): linhas que passam a entrar no filtro. O comando basta.
        var a = await ControleAsync("migracao-a");
        Assert.Contains("ressincronizar_fluxo (pessoas)", string.Join('\n', a["avisos"]!.AsArray().Select(l => l!.GetValue<string>())), StringComparison.Ordinal);
        await EsperarAsync(async () => await PessoaAsync() == NomePessoa, "pessoa que passou a ser relevante no caixa");
        Assert.True(await CursorAsync("pessoas") >= pessoasAntes, "cursor das pessoas de volta ao teto depois da carga de novo");

        // 3. Caso (b) com o comando: o caixa puxa o catálogo de novo e ignora a linha com a mesma versao.
        var antesB = await ProdutoAsync();
        var catalogoAntes = await CursorAsync("catalogo");
        var executadosAntes = await ComandosExecutadosAsync();
        await ControleAsync("migracao-b1");
        await EsperarAsync(
            async () => await ComandosExecutadosAsync() > executadosAntes && await CursorAsync("catalogo") >= catalogoAntes,
            "comando do catálogo executado e o catálogo puxado de novo até o teto");
        Assert.Equal(antesB, await ProdutoAsync());

        // 4. Caso (b) do jeito certo: a preparação toca o produto, e o preço da nuvem chega sem comando.
        await ControleAsync("migracao-b2");
        await EsperarAsync(async () => (await ProdutoAsync()).Preco == 5.20m, "preço da migração no caixa depois do toque");
        var tocado = await ProdutoAsync();
        Assert.True(tocado.Versao > catalogoAntes, $"versão local {tocado.Versao} do produto acima do cursor de antes {catalogoAntes}");
        Assert.Equal(executadosAntes + 1, await ComandosExecutadosAsync());
        pdv.Captura("e2e-ensaio-migracao-preco-tocado");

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

        async Task<string?> PessoaAsync()
        {
            await using var db = fabrica.CreateDbContext();
            return await db.Pessoas.AsNoTracking().Where(x => x.Id == pessoaId).Select(x => x.Nome).SingleOrDefaultAsync();
        }

        async Task<long> CursorAsync(string fluxo)
        {
            await using var db = fabrica.CreateDbContext();
            return (await db.EstadoSincronizacao.AsNoTracking().SingleAsync(x => x.Fluxo == fluxo)).Cursor;
        }

        async Task<int> ComandosExecutadosAsync()
        {
            await using var db = fabrica.CreateDbContext();
            return await db.ComandosRecebidos.AsNoTracking().CountAsync(x => x.Tipo == "ressincronizar_fluxo" && x.Status == "executado");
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
