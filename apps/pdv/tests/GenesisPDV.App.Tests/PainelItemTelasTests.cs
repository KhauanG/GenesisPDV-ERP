using System.Security.Cryptography;
using Avalonia.Headless.XUnit;
using Avalonia.Input;
using Avalonia.Input.Raw;
using GenesisPDV.App.Servicos;
using GenesisPDV.App.ViewModels;
using GenesisPDV.Core.Comum;
using GenesisPDV.Data;
using GenesisPDV.Data.Entidades;
using GenesisPDV.Data.Repositorios;
using GenesisPDV.Sync.Cliente;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace GenesisPDV.App.Tests;

/// <summary>
/// O painel do item na tela de venda (PDV 9.1, 29.1; SYNC 6.12; D101 = F3-Q31 (A); Fase 3, F3-B24): a origem do preço, o
/// lote com o destaque da validade, o estoque estimado (com <c>pdv.exibe_estoque_busca</c>; o mesmo da inclusão) e os combos
/// montáveis (com as vendas suspensas), e a foto do produto (com <c>pdv.exibe_foto_produto</c>) do cache local, com o
/// placeholder quando ela está ausente do cache sem internet ou corrompida; nada disso com a chave desligada nem sem o
/// recurso da onda R3.
/// </summary>
public class PainelItemTelasTests
{
    private static readonly Guid Brahma = CatalogoDemonstracao.Produto(123);
    private static readonly Guid Gelo = CatalogoDemonstracao.Produto(44);
    private static readonly Guid Carvao = CatalogoDemonstracao.Produto(77);
    private static readonly Guid Estoque = Guid.Parse("019a0006-0000-7000-8000-0000000000e4");
    private static readonly Guid Un = Guid.Parse("019a0006-0000-7000-8000-000000000001");
    private static readonly Guid ComFoto = Guid.Parse("019a0001-0000-7000-8000-000000000450");
    private static readonly Guid Iogurte = Guid.Parse("019a0001-0000-7000-8000-000000000451");
    private static readonly Guid LoteB = Guid.Parse("019a0008-0000-7000-8000-000000000451");
    private static readonly Guid Arquivo = Guid.Parse("01a18790-0000-7000-8000-0000000004f1");
    private static readonly Guid ConfigEstoque = Guid.Parse("019a0007-0000-7000-8000-0000000000f5");
    private static readonly Guid ConfigFoto = Guid.Parse("019a0007-0000-7000-8000-0000000000f6");

    private static long _versao;

    private sealed class RelogioAjustavel(DateTimeOffset agora) : IRelogio
    {
        public DateTimeOffset Agora { get; set; } = agora;
    }

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static PdvDbContext Banco(AmbienteUi pdv) => pdv.Servicos.GetRequiredService<FabricaPdvDb>().CreateDbContext();

    private static Task ConfigurarAsync(AmbienteUi pdv, Guid id, string chave, string valorJson)
    {
        var agora = DateTimeOffset.UtcNow;
        return pdv.Servicos.GetRequiredService<RepositorioEspelhos>().GravarAsync(
            [
                new ConfiguracaoRegistro
                {
                    Id = id, Escopo = "loja", LojaId = CatalogoDemonstracao.LojaDemonstracao, Chave = chave, Valor = valorJson,
                    CriadoEm = agora, AtualizadoEm = agora, Versao = Interlocked.Increment(ref _versao),
                },
            ],
            Ct);
    }

    /// <summary>Os saldos do espelho da loja e a sessão "real" (a demonstração não tem estoque), como na pesquisa.</summary>
    private static async Task EstoqueRealAsync(AmbienteUi pdv, params (Guid Produto, decimal Quantidade)[] saldos)
    {
        var agora = DateTimeOffset.UtcNow;
        await using (var db = Banco(pdv))
        {
            foreach (var (produto, quantidade) in saldos)
            {
                db.Set<SaldoEstoqueRegistro>().Add(new SaldoEstoqueRegistro
                {
                    Id = Guid.CreateVersion7(),
                    EstoqueId = Estoque,
                    ProdutoId = produto,
                    TipoEstoqueId = Guid.CreateVersion7(),
                    Quantidade = quantidade,
                    Versao = 10,
                    CriadoEm = agora,
                    AtualizadoEm = agora,
                });
            }

            await db.SaveChangesAsync(Ct);
        }

        await pdv.Servicos.GetRequiredService<RepositorioEspelhos>().GravarAsync(
            [
                new LojaRegistro
                {
                    Id = CatalogoDemonstracao.LojaDemonstracao, Codigo = 1, Nome = "Loja 1", EstoqueId = Estoque, Ativa = true, UsaPdv = true,
                    CriadoEm = agora, AtualizadoEm = agora, Versao = 2,
                },
            ],
            Ct);
        var sessao = pdv.Servicos.GetRequiredService<SessaoTerminal>();
        sessao.Identidade = new IdentidadeTerminal
        {
            Id = sessao.Identidade!.Id,
            TerminalId = sessao.Identidade.TerminalId,
            LojaId = sessao.Identidade.LojaId,
            CaixaId = sessao.Identidade.CaixaId,
            NumeroCaixa = sessao.Identidade.NumeroCaixa,
            UrlApi = "https://api.exemplo/",
            AtivadoEm = sessao.Identidade.AtivadoEm,
            NomeMaquina = sessao.Identidade.NomeMaquina,
        };
    }

    /// <summary>Uma imagem PNG de verdade (o QR do PIX), com o sha256 dela: o cache não decodifica, a tela sim.</summary>
    private static (byte[] Conteudo, string Sha256) Imagem()
    {
        using var gerador = new QRCoder.QRCodeGenerator();
        using var dados = gerador.CreateQrCode("painel do item", QRCoder.QRCodeGenerator.ECCLevel.M);
        var conteudo = new QRCoder.PngByteQRCode(dados).GetGraphic(4);
        return (conteudo, Convert.ToHexStringLower(SHA256.HashData(conteudo)));
    }

    /// <summary>O "CHOCOLATE TESTE 90G" com a foto do pull (o caminho estável da variante e o sha256 dela).</summary>
    private static Task CadastrarComFotoAsync(AmbienteUi pdv, string sha256)
    {
        var agora = DateTimeOffset.UtcNow;
        return pdv.Servicos.GetRequiredService<RepositorioEspelhos>().GravarAsync(
            [
                new ProdutoRegistro
                {
                    Id = ComFoto, Codigo = 450, CodigoInterno = "0450", Nome = "CHOCOLATE TESTE 90G", UnidadeId = Un, PrecoVenda = 7.90m,
                    FotoUrl = $"/sync/arquivos/{Arquivo:D}?variante=pdv_256", FotoSha256 = sha256,
                    CriadoEm = agora, AtualizadoEm = agora, Versao = Interlocked.Increment(ref _versao),
                },
            ],
            Ct);
    }

    [AvaloniaFact]
    public async Task Estoque_estimado_combos_montaveis_e_origem_do_preco_com_a_chave_ligada_e_nada_com_ela_desligada()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        var venda = await pdv.AtivarDemonstracaoELogarAsync();
        // O KIT CHURRASCO (0510) leva 1 carvão, 1 gelo e 6 Brahma.
        await EstoqueRealAsync(pdv, (Brahma, 30m), (Gelo, 4m), (Carvao, 10m));

        // A Brahma no varejo: 30 − 1 na venda da tela.
        await pdv.EntrarCodigoAsync("0123");
        await pdv.EsperarAsync(() => venda.PainelEstoque is not null, "estoque no painel");
        Assert.Equal("Estoque est.: 29 UN", pdv.Texto("TextoPainelEstoque"));
        Assert.Equal("Preço: VAREJO", pdv.Texto("TextoPainelOrigem"));
        Assert.Null(venda.PainelLote);

        // Com 12 latas, o atacado do mix: a origem diz a partir de quantas.
        await pdv.EntrarCodigoAsync("11*0123");
        await pdv.EsperarAsync(() => venda.PainelEstoque == "Estoque est.: 18 UN", "estoque depois das 12");
        Assert.Contains("a partir de 12", venda.PainelOrigem, StringComparison.Ordinal);

        // O combo: menor de ⌊(10 − 1) ÷ 1⌋ = 9, ⌊(4 − 1) ÷ 1⌋ = 3 e ⌊(30 − 12 − 6) ÷ 6⌋ = 2 (só a Brahma dá o mínimo: a
        // quantidade dela por combo é a que conta); sem a origem (o preço é o do combo).
        await pdv.EntrarCodigoAsync("0510");
        await pdv.EsperarAsync(() => venda.PainelEstoque == "Combos montáveis: 2", "combos montáveis");
        Assert.True(venda.ItemSelecionado!.EhTituloCombo);
        Assert.Null(venda.PainelOrigem);
        pdv.Captura("98-painel-item-estoque");

        // Dois combos de uma vez (2*0510): a quantidade de cada componente por combo é a da linha ÷ 2. Com o saldo maior, a
        // Brahma sobra com 60 − 12 − 6 − 12 = 30 → ⌊30 ÷ 6⌋ = 5 (dividida por 12, seriam 2); gelo e carvão, 17.
        await using (var db = Banco(pdv))
        {
            foreach (var (produto, quantidade) in new[] { (Brahma, 60m), (Gelo, 20m), (Carvao, 20m) })
            {
                await db.Set<SaldoEstoqueRegistro>().Where(x => x.ProdutoId == produto)
                    .ExecuteUpdateAsync(x => x.SetProperty(r => r.Quantidade, quantidade), Ct);
            }
        }

        await pdv.EntrarCodigoAsync("2*0510");
        await pdv.EsperarAsync(() => venda.PainelEstoque == "Combos montáveis: 5", "combos montáveis de dois em dois");
        Assert.True(venda.ItemSelecionado!.EhTituloCombo);
        Assert.Equal(2m, venda.ItemSelecionado.Item.Kit!.Quantidade);

        // "Exibe estoque na busca" desligada: o painel não mostra o estoque.
        await ConfigurarAsync(pdv, ConfigEstoque, ChavesConfiguracao.ExibeEstoqueBusca, "false");
        venda.AtualizarTela();
        await pdv.EsperarAsync(() => venda.PainelEstoque is null, "sem o estoque");
        Assert.False(pdv.Controle<Avalonia.Controls.Control>("TextoPainelEstoque").IsVisible);
    }

    [AvaloniaFact]
    public async Task Estoque_do_painel_tira_o_que_esta_nas_vendas_suspensas()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        var venda = await pdv.AtivarDemonstracaoELogarAsync();
        await EstoqueRealAsync(pdv, (Brahma, 30m));

        // 5 Brahma numa venda suspensa (Ctrl+Espaço): o estimado do painel da venda seguinte é 30 − 5 − 1.
        await pdv.EntrarCodigoAsync("5*0123");
        await pdv.EsperarAsync(() => venda.PainelEstoque == "Estoque est.: 25 UN", "estoque com a venda da tela");
        pdv.Tecla(Key.Space, RawInputModifiers.Control);
        await pdv.EsperarAsync(() => venda.CaixaLivre && venda.Dialogo is null, "venda suspensa");

        await pdv.EntrarCodigoAsync("0123");
        await pdv.EsperarAsync(() => venda.ItemSelecionado is not null, "item da venda nova");
        await venda.AtualizarPainelAsync(venda.ItemSelecionado!);
        Assert.Equal("Estoque est.: 24 UN", venda.PainelEstoque);
    }

    [AvaloniaFact]
    public async Task Lote_do_item_no_painel_com_o_destaque_da_validade()
    {
        var relogio = new RelogioAjustavel(DateTimeOffset.UtcNow);
        using var pdv = await AmbienteUi.IniciarAsync(ajustar: s => s.AddSingleton<IRelogio>(relogio));
        var venda = await pdv.AtivarDemonstracaoELogarAsync();
        var hoje = pdv.Servicos.GetRequiredService<ServicoVenda>().Hoje;
        var agora = DateTimeOffset.UtcNow;
        LinhaEspelho[] linhas =
        [
            new LojaRegistro { Id = CatalogoDemonstracao.LojaDemonstracao, Codigo = 1, Nome = "Loja demonstração", EstoqueId = Estoque },
            new ProdutoRegistro
            {
                Id = Iogurte, Codigo = 451, CodigoInterno = "0451", Nome = "IOGURTE TESTE 170G", UnidadeId = Un, PrecoVenda = 3.50m, SolicitaLotePdv = true,
            },
            new ProdutoLoteRegistro { Id = LoteB, ProdutoId = Iogurte, Lote = "L-B", Validade = hoje.AddDays(5), Ativo = true },
        ];
        foreach (var linha in linhas)
        {
            linha.CriadoEm = linha.AtualizadoEm = agora;
            linha.Versao = 2;
        }

        await pdv.Servicos.GetRequiredService<RepositorioEspelhos>().GravarAsync(linhas, Ct);
        await using (var db = Banco(pdv))
        {
            db.Set<SaldoLoteRegistro>().Add(new SaldoLoteRegistro
            {
                Id = Guid.CreateVersion7(),
                EstoqueId = Estoque,
                ProdutoId = Iogurte,
                LoteId = LoteB,
                TipoEstoqueId = Guid.CreateVersion7(),
                Quantidade = 4m,
                Versao = 1,
                CriadoEm = agora,
                AtualizadoEm = agora,
            });
            await db.SaveChangesAsync(Ct);
        }

        await pdv.EntrarCodigoAsync("0451");
        await pdv.EsperarFocoAsync("CampoLote");
        Assert.Equal("L-B", Assert.Single(Assert.IsType<DialogoLoteViewModel>(venda.Dialogo).Linhas).Codigo);
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => venda.PainelLote is not null, "lote no painel");
        Assert.Equal($"Lote L-B (val. {hoje.AddDays(5):dd/MM/yyyy})", pdv.Texto("TextoPainelLote"));
        Assert.True(venda.PainelLoteAVencer);
        Assert.False(venda.PainelLoteVencido);

        // Seis dias depois (o lote venceu com o item já na venda): o painel o mostra vencido (vermelho), não a vencer.
        relogio.Agora = relogio.Agora.AddDays(6);
        await venda.AtualizarPainelAsync(venda.ItemSelecionado!);
        Assert.True(venda.PainelLoteVencido);
        Assert.False(venda.PainelLoteAVencer);
        Assert.Equal($"Lote L-B (val. {hoje.AddDays(5):dd/MM/yyyy})", venda.PainelLote);
    }

    [AvaloniaFact]
    public async Task Foto_do_cache_com_a_chave_ligada_nada_com_ela_desligada_e_nada_no_produto_sem_foto()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        var venda = await pdv.AtivarDemonstracaoELogarAsync();
        var (conteudo, sha) = Imagem();
        await CadastrarComFotoAsync(pdv, sha);
        var cache = pdv.Servicos.GetRequiredService<CacheImagens>();
        Directory.CreateDirectory(cache.Pasta);
        await File.WriteAllBytesAsync(Path.Combine(cache.Pasta, $"{sha}.webp"), conteudo, Ct);

        // Chave desligada (o padrão): nem a foto nem o placeholder (a consulta inteira, com a da foto, antes de conferir).
        await pdv.EntrarCodigoAsync("0450");
        await pdv.EsperarAsync(() => venda.ItemSelecionado?.Item.ProdutoId == ComFoto, "chocolate selecionado");
        await venda.AtualizarPainelAsync(venda.ItemSelecionado!);
        Assert.NotNull(venda.PainelOrigem);
        Assert.Null(venda.PainelFoto);
        Assert.False(venda.PainelFotoPlaceholder);

        // Ligada (D101): a foto do cache, sem ir à rede.
        await ConfigurarAsync(pdv, ConfigFoto, ChavesConfiguracao.ExibeFotoProduto, "true");
        venda.AtualizarTela();
        await pdv.EsperarAsync(() => venda.PainelFoto is not null, "foto no painel");
        Assert.False(venda.PainelFotoPlaceholder);
        Assert.True(pdv.Controle<Avalonia.Controls.Control>("FotoPainel").IsVisible);
        pdv.Captura("99-painel-item-foto");

        // O produto sem foto: nada (só para produto com foto).
        await pdv.EntrarCodigoAsync("0044");
        await pdv.EsperarAsync(() => venda.PainelFoto is null, "sem foto");
        Assert.False(venda.PainelFotoPlaceholder);

        // Sem o recurso da onda, o painel volta ao do 0.13.0.
        await using (var db = Banco(pdv))
        {
            var identidade = await db.IdentidadeTerminal.SingleAsync(Ct);
            identidade.UrlApi = "https://api.exemplo/";
            await db.SaveChangesAsync(Ct);
        }

        await pdv.EntrarCodigoAsync("0450");
        await pdv.EsperarAsync(() => venda.ItemSelecionado?.Item.ProdutoId == ComFoto, "chocolate selecionado");
        await venda.AtualizarPainelAsync(venda.ItemSelecionado!);
        Assert.Null(venda.PainelFoto);
        Assert.Null(venda.PainelOrigem);
    }

    [AvaloniaFact]
    public async Task Foto_ausente_sem_internet_e_foto_corrompida_viram_o_placeholder_sem_travar_a_venda()
    {
        using var pdv = await AmbienteUi.IniciarAsync();
        var venda = await pdv.AtivarDemonstracaoELogarAsync();
        await ConfigurarAsync(pdv, ConfigFoto, ChavesConfiguracao.ExibeFotoProduto, "true");
        var (conteudo, sha) = Imagem();
        await CadastrarComFotoAsync(pdv, sha);
        var cache = pdv.Servicos.GetRequiredService<CacheImagens>();

        // Fora do cache e sem internet (a demonstração não tem a API): o placeholder.
        await pdv.EntrarCodigoAsync("0450");
        await pdv.EsperarAsync(() => venda.PainelFotoPlaceholder, "placeholder offline");
        Assert.Null(venda.PainelFoto);
        Assert.True(pdv.Controle<Avalonia.Controls.Control>("FotoPainelPlaceholder").IsVisible);
        Assert.Equal("7,90", pdv.Texto("TextoTotal"));

        // No cache, mas corrompida (outro conteúdo com o nome do sha256): apagada e, sem internet, o placeholder.
        Directory.CreateDirectory(cache.Pasta);
        var caminho = Path.Combine(cache.Pasta, $"{sha}.webp");
        await File.WriteAllBytesAsync(caminho, [.. conteudo.Take(20)], Ct);
        await venda.AtualizarPainelAsync(venda.ItemSelecionado!);
        Assert.True(venda.PainelFotoPlaceholder);
        Assert.False(File.Exists(caminho));

        // O conteúdo confere com o sha256 do cadastro, mas não abre como imagem: o placeholder também.
        byte[] lixo = [.. "nao e uma imagem"u8];
        var shaLixo = Convert.ToHexStringLower(SHA256.HashData(lixo));
        await CadastrarComFotoAsync(pdv, shaLixo);
        await File.WriteAllBytesAsync(Path.Combine(cache.Pasta, $"{shaLixo}.webp"), lixo, Ct);
        await venda.AtualizarPainelAsync(venda.ItemSelecionado!);
        Assert.True(venda.PainelFotoPlaceholder);
        Assert.Null(venda.PainelFoto);

        // A venda segue normalmente.
        pdv.Tecla(Key.F10);
        await pdv.EsperarFocoAsync("CampoValorRecebido");
        pdv.Tecla(Key.Enter);
        await pdv.EsperarAsync(() => venda.CaixaLivre && venda.Dialogo is null, "venda finalizada");
        await pdv.EsperarAsync(() => !venda.PainelFotoPlaceholder, "painel limpo com o caixa livre");
    }
}
