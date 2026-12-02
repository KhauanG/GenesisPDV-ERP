using System.Net;
using System.Net.Http.Headers;
using System.Security.Cryptography;
using Avalonia.Headless.XUnit;
using Avalonia.Input;
using GenesisPDV.App.Servicos;
using GenesisPDV.App.ViewModels;
using GenesisPDV.Core.Comum;
using GenesisPDV.Data;
using GenesisPDV.Data.Entidades;
using GenesisPDV.Data.Repositorios;
using GenesisPDV.Hardware.Gaveta;
using GenesisPDV.Hardware.Impressora;
using GenesisPDV.Sync.Cliente;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace GenesisPDV.App.Tests;

/// <summary>
/// O logotipo da loja no cupom (Fase 3, F3-B25; SYNC 6.12; README do PDV › decisão 112), critério de pronto: o caixa baixa a
/// <c>cupom_mono</c> antes de liberar vendas (ao abrir a tela da venda) e o cupom sai com o logotipo no topo, também
/// offline depois do primeiro download; sem internet e sem o logotipo no cache, o cupom sai sem ele e a venda não trava; sem
/// logotipo na loja, o cupom é o de antes (também com o PNG ainda no cache). O cupom da fila leva só a marca com o sha256
/// (<see cref="LogotipoEscPos"/>), e a impressora real recebe a imagem na largura do papel; sem o recurso da onda R3, nem
/// download nem logotipo (o cupom do 0.13.0).
/// </summary>
public class LogotipoCupomTelasTests
{
    private static readonly Guid Arquivo = Guid.Parse("01a18790-0000-7000-8000-0000000005f1");
    private static readonly byte[] Png = File.ReadAllBytes(Path.Combine(AppContext.BaseDirectory, "fixtures", "imagens", "logotipo.cupom_mono.png"));
    private static readonly string Sha = Convert.ToHexStringLower(SHA256.HashData(Png));

    private static long _versao = 100;

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    /// <summary>A API das imagens: manda o PNG da <c>cupom_mono</c>, ou cai como sem internet.</summary>
    private sealed class ApiImagens : HttpMessageHandler
    {
        private int _pedidos;

        public volatile bool Offline;

        public int Pedidos => Volatile.Read(ref _pedidos);

        public string? UltimaRota { get; private set; }

        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
        {
            Interlocked.Increment(ref _pedidos);
            UltimaRota = request.RequestUri!.PathAndQuery;
            if (Offline)
            {
                throw new HttpRequestException("sem rota para o host");
            }

            var r = new HttpResponseMessage(HttpStatusCode.OK) { Content = new ByteArrayContent(Png) };
            r.Content.Headers.ContentType = new MediaTypeHeaderValue("image/png");
            r.Headers.ETag = new EntityTagHeaderValue($"\"{Sha}\"");
            return Task.FromResult(r);
        }
    }

    /// <summary>A "impressora de rede" dos testes: guarda cada envio (o documento já adaptado).</summary>
    private sealed class TransporteMemoria : ITransporteImpressora
    {
        public List<byte[]> Enviados { get; } = [];

        public Task EnviarAsync(byte[] dados, CancellationToken ct = default)
        {
            Enviados.Add(dados);
            return Task.CompletedTask;
        }
    }

    private static Task<AmbienteUi> IniciarAsync(ApiImagens api, TransporteMemoria? transporte = null) =>
        AmbienteUi.IniciarAsync(ajustar: s =>
        {
            s.AddSingleton(sp => new CacheImagens(
                new ClienteSyncHttp(
                    new HttpClient(api) { BaseAddress = new Uri("https://api.exemplo/") },
                    new ConfiguracaoClienteSync("0.14.0", "windows_x64", "3f1c9a2e8b7d4c6f"),
                    sp.GetRequiredService<IRelogio>(),
                    () => "token-de-teste"),
                sp.GetRequiredService<CaminhosPdv>().PastaCacheImagens,
                sp.GetRequiredService<IRelogio>()));
            if (transporte is not null)
            {
                s.AddSingleton<FabricaTransporteImpressora>(_ => transporte);
            }
        });

    private static async Task SemRecursoDaOndaAsync(AmbienteUi pdv)
    {
        await using var db = pdv.Servicos.GetRequiredService<FabricaPdvDb>().CreateDbContext();
        var identidade = await db.IdentidadeTerminal.SingleAsync(Ct);
        identidade.UrlApi = "https://api.exemplo/";
        await db.SaveChangesAsync(Ct);
    }

    /// <summary>A loja da demonstração no espelho, com o logotipo do pull (o caminho estável da <c>cupom_mono</c> e o sha256).</summary>
    private static Task LojaComLogotipoAsync(AmbienteUi pdv, string? sha256)
    {
        var agora = DateTimeOffset.UtcNow;
        return pdv.Servicos.GetRequiredService<RepositorioEspelhos>().GravarAsync(
            [
                (LinhaEspelho)new LojaRegistro
                {
                    Id = CatalogoDemonstracao.LojaDemonstracao, Codigo = 1, Nome = "Loja Fictícia", NomeFantasia = "LOJA FICTÍCIA",
                    RazaoSocial = "Razão Fictícia Ltda", Ativa = true, UsaPdv = true, FusoHorario = "America/Sao_Paulo",
                    LogotipoUrl = sha256 is null ? null : $"/sync/arquivos/{Arquivo:D}?variante=cupom_mono", LogotipoSha256 = sha256,
                    CriadoEm = agora, AtualizadoEm = agora, Versao = Interlocked.Increment(ref _versao),
                },
            ],
            Ct);
    }

    private static async Task<byte[]> VenderAsync(AmbienteUi pdv)
    {
        var venda = (VendaViewModel)pdv.Shell.PaginaAtual!;
        await pdv.EntrarCodigoAsync("0044");
        pdv.Tecla(Key.F10);
        await pdv.EsperarFocoAsync("CampoValorRecebido");
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => venda.CaixaLivre && venda.Dialogo is null, "venda finalizada");
        await using var db = pdv.Servicos.GetRequiredService<FabricaPdvDb>().CreateDbContext();
        return (await db.FilaImpressao.Where(f => f.TipoDocumento == "cupom").OrderByDescending(f => f.CriadoEm).FirstAsync(Ct)).Conteudo;
    }

    /// <summary>O cupom da fila leva a marca do logotipo (a imagem entra só na hora de imprimir).</summary>
    private static bool TemLogotipo(byte[] cupom) => LogotipoEscPos.Referencias(cupom).Count > 0;

    private static bool TemImagem(byte[] dados) => dados.AsSpan().IndexOf([EscPos.Gs, (byte)'v', (byte)'0']) >= 0;

    [AvaloniaFact]
    public async Task Baixa_antes_de_liberar_vendas_e_o_cupom_sai_com_o_logotipo_tambem_offline()
    {
        var api = new ApiImagens();
        using var pdv = await IniciarAsync(api);
        await pdv.AtivarDemonstracaoELogarAsync();
        await LojaComLogotipoAsync(pdv, Sha);

        // A tela da venda abre (antes de liberar vendas): a cupom_mono é baixada pela rota do id e fica no cache.
        await pdv.Shell.IrParaVendaAsync();
        Assert.Equal(1, api.Pedidos);
        Assert.Equal($"/sync/arquivos/{Arquivo:D}?variante=cupom_mono", api.UltimaRota);
        Assert.True(File.Exists(Path.Combine(pdv.Caminhos.PastaCacheImagens, $"{Sha}.png")));

        // Sem internet depois do primeiro download: o cupom sai com o logotipo, antes do nome da loja, sem ir à rede. A fila
        // guarda só a marca com o sha256, nunca os pontos da imagem.
        api.Offline = true;
        var cupom = await VenderAsync(pdv);
        Assert.Equal(new[] { Sha }, LogotipoEscPos.Referencias(cupom));
        Assert.False(TemImagem(cupom));
        var linhas = RenderizadorEscPos.Renderizar(cupom);
        Assert.Equal(RenderizadorEscPos.MarcaImagem, linhas[0]);
        Assert.Equal("LOJA FICTÍCIA", linhas[1].Trim());
        Assert.Equal(1, api.Pedidos);

        // Abrir a tela de novo com o logotipo no cache não vai à rede.
        await pdv.Shell.IrParaVendaAsync();
        Assert.Equal(1, api.Pedidos);

        // O ERP tirou o logotipo da loja: o cupom é o de antes, mesmo com o PNG ainda no cache e já impresso num cupom.
        await LojaComLogotipoAsync(pdv, null);
        await pdv.Shell.IrParaVendaAsync();
        var semLogotipo = await VenderAsync(pdv);
        Assert.True(File.Exists(Path.Combine(pdv.Caminhos.PastaCacheImagens, $"{Sha}.png")));
        Assert.False(TemLogotipo(semLogotipo));
        Assert.Equal("LOJA FICTÍCIA", RenderizadorEscPos.Renderizar(semLogotipo)[0].Trim());
        Assert.Equal(1, api.Pedidos);
    }

    [AvaloniaFact]
    public async Task A_impressora_real_recebe_a_imagem_na_largura_do_papel_e_a_fila_guarda_so_a_marca()
    {
        var api = new ApiImagens();
        var transporte = new TransporteMemoria();
        using var pdv = await IniciarAsync(api, transporte);
        await pdv.AtivarDemonstracaoELogarAsync();
        await pdv.Servicos.GetRequiredService<ServicoHardware>().GravarAsync(
            new ConfiguracaoHardware(
                new ConfiguracaoImpressora { Conexao = TipoConexao.Rede, Endereco = "192.168.0.50", Papel = LarguraPapel.Mm58 },
                new ConfiguracaoGaveta()),
            null, null, Ct);
        await LojaComLogotipoAsync(pdv, Sha);
        await pdv.Shell.IrParaVendaAsync();

        var cupom = await VenderAsync(pdv);

        // A fila: a marca, pequena. O papel de 58 mm: a imagem de 384 pontos (48 bytes por linha), centralizada, no lugar dela.
        Assert.True(TemLogotipo(cupom));
        Assert.False(TemImagem(cupom));
        var enviado = Assert.Single(transporte.Enviados);
        var inicio = enviado.AsSpan().IndexOf([EscPos.Gs, (byte)'v', (byte)'0']);
        Assert.True(inicio > 0);
        Assert.Equal(48, enviado[inicio + 4] | (enviado[inicio + 5] << 8));
        Assert.Equal(new byte[] { EscPos.Esc, (byte)'a', 1 }, enviado[(inicio - 3)..inicio]);
        Assert.Empty(LogotipoEscPos.Referencias(enviado));
        Assert.True(cupom.Length < 4096, $"o cupom da fila tem {cupom.Length} bytes");
        Assert.True(enviado.Length > 48 * 144, $"o cupom impresso tem {enviado.Length} bytes");
    }

    [AvaloniaFact]
    public async Task Sem_o_recurso_da_onda_nao_baixa_e_o_cupom_sai_sem_o_logotipo_mesmo_no_cache()
    {
        var api = new ApiImagens();
        using var pdv = await IniciarAsync(api);
        await pdv.AtivarDemonstracaoELogarAsync();
        await LojaComLogotipoAsync(pdv, Sha);
        await pdv.Shell.IrParaVendaAsync();
        Assert.Equal(1, api.Pedidos);
        Assert.True(File.Exists(Path.Combine(pdv.Caminhos.PastaCacheImagens, $"{Sha}.png")));

        // A API voltou de versão (sem a onda R3): o cupom do 0.13.0, mesmo com o logotipo no cache.
        await SemRecursoDaOndaAsync(pdv);
        await pdv.Shell.IrParaVendaAsync();
        var cupom = await VenderAsync(pdv);
        Assert.False(TemLogotipo(cupom));
        Assert.Equal("LOJA FICTÍCIA", RenderizadorEscPos.Renderizar(cupom)[0].Trim());

        // Um logotipo novo no espelho também não é baixado ao abrir a tela da venda.
        var outro = Convert.ToHexStringLower(SHA256.HashData([.. Png, 0]));
        await LojaComLogotipoAsync(pdv, outro);
        await pdv.Shell.IrParaVendaAsync();
        Assert.Equal(1, api.Pedidos);
        Assert.False(TemLogotipo(await VenderAsync(pdv)));
        Assert.Equal(1, api.Pedidos);
    }

    [AvaloniaFact]
    public async Task Sem_internet_e_sem_o_logotipo_no_cache_o_cupom_sai_sem_ele_e_sem_logotipo_na_loja_igual_ao_de_antes()
    {
        var api = new ApiImagens { Offline = true };
        using var pdv = await IniciarAsync(api);
        await pdv.AtivarDemonstracaoELogarAsync();
        await LojaComLogotipoAsync(pdv, Sha);

        // A tela abre mesmo sem conseguir baixar (nunca bloqueia) e a venda sai sem o logotipo.
        await pdv.Shell.IrParaVendaAsync();
        Assert.IsType<VendaViewModel>(pdv.Shell.PaginaAtual);
        var cupom = await VenderAsync(pdv);
        Assert.False(TemLogotipo(cupom));
        Assert.Equal("LOJA FICTÍCIA", RenderizadorEscPos.Renderizar(cupom)[0].Trim());

        // Sem logotipo na loja (o ERP tirou): nada a baixar e o cupom de antes.
        await LojaComLogotipoAsync(pdv, null);
        var pedidos = api.Pedidos;
        await pdv.Shell.IrParaVendaAsync();
        Assert.Equal(pedidos, api.Pedidos);
        Assert.False(TemLogotipo(await VenderAsync(pdv)));
    }
}
