using GenesisPDV.Core.Precos;
using GenesisPDV.Core.Vendas;
using GenesisPDV.Data.Entidades;
using GenesisPDV.Data.Repositorios;
using Microsoft.EntityFrameworkCore;

namespace GenesisPDV.Data.Tests;

/// <summary>
/// As promoções lidas do espelho (Fase 3, F3-B36): a lista em memória refeita quando o pull muda uma das duas tabelas, as
/// linhas excluídas, inativas ou com parâmetros de uma versão mais nova fora, os nomes do cupom, os produtos que cada
/// promoção atinge (com as categorias filhas), as categorias no produto da venda e a pesquisa restrita. Massa inventada.
/// </summary>
public class PromocoesLocalTests
{
    private static readonly Guid Un = Guid.Parse("019a000b-0000-7000-8000-0000000000a1");
    private static readonly Guid Bebidas = Guid.Parse("019a000b-0000-7000-8000-0000000000c1");
    private static readonly Guid Cervejas = Guid.Parse("019a000b-0000-7000-8000-0000000000c2");
    private static readonly Guid Limpeza = Guid.Parse("019a000b-0000-7000-8000-0000000000c3");
    private static readonly Guid Lata = Guid.Parse("019a000b-0000-7000-8000-000000000101");
    private static readonly Guid Vinho = Guid.Parse("019a000b-0000-7000-8000-000000000102");
    private static readonly Guid Sabao = Guid.Parse("019a000b-0000-7000-8000-000000000103");
    private static readonly Guid Combo = Guid.Parse("019a000b-0000-7000-8000-000000000104");
    private static readonly Guid Dez = Guid.Parse("019a000b-0000-7000-8000-000000000201");
    private static readonly Guid Leve = Guid.Parse("019a000b-0000-7000-8000-000000000202");

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static async Task GravarAsync(BancoTemporario banco, params LinhaEspelhoSemAutoria[] linhas)
    {
        await using var db = banco.Fabrica.CreateDbContext();
        foreach (var l in linhas)
        {
            l.CriadoEm = l.AtualizadoEm = banco.Relogio.Agora;
            l.Versao = l.Versao == 0 ? 1 : l.Versao;
        }

        db.AddRange(linhas);
        await db.SaveChangesAsync(Ct);
    }

    private static PromocaoItemRegistro Item(Guid promocao, Guid? produto = null, Guid? categoria = null) =>
        new() { Id = Guid.CreateVersion7(), PromocaoId = promocao, ProdutoId = produto, CategoriaId = categoria, Papel = "gatilho" };

    private static ProdutoRegistro Produto(Guid id, int codigo, string nome, string tipo = "simples") =>
        new() { Id = id, Codigo = codigo, CodigoInterno = $"{codigo:0000}", Nome = nome, UnidadeId = Un, PrecoVenda = 10m, Tipo = tipo };

    private static async Task<BancoTemporario> BancoAsync()
    {
        var banco = new BancoTemporario();
        await banco.InicializarAsync();
        var vinho = Produto(Vinho, 102, "VINHO TINTO");
        vinho.CategoriaPrincipalId = Bebidas;
        await GravarAsync(
            banco,
            new UnidadeMedidaRegistro { Id = Un, Sigla = "UN", Descricao = "Unidade" },
            new CategoriaRegistro { Id = Bebidas, Nome = "BEBIDAS", Caminho = $"{Bebidas:D}", CaminhoNomes = "BEBIDAS", Nivel = 1, Ativa = true },
            new CategoriaRegistro
            {
                Id = Cervejas,
                Nome = "CERVEJAS",
                CategoriaPaiId = Bebidas,
                Caminho = $"{Bebidas:D}/{Cervejas:D}",
                CaminhoNomes = "BEBIDAS > CERVEJAS",
                Nivel = 2,
                Ativa = true,
            },
            new CategoriaRegistro { Id = Limpeza, Nome = "LIMPEZA", Caminho = $"{Limpeza:D}", CaminhoNomes = "LIMPEZA", Nivel = 1, Ativa = true },
            Produto(Lata, 101, "CERV LATA"),
            vinho,
            Produto(Sabao, 103, "SABAO EM PO"),
            Produto(Combo, 104, "COMBO CERV", "kit"),
            new ProdutoCategoriaRegistro { Id = Guid.CreateVersion7(), ProdutoId = Lata, CategoriaId = Cervejas, Principal = true },
            new ProdutoCategoriaRegistro { Id = Guid.CreateVersion7(), ProdutoId = Combo, CategoriaId = Cervejas, Principal = true },
            new ProdutoCategoriaRegistro { Id = Guid.CreateVersion7(), ProdutoId = Sabao, CategoriaId = Limpeza, Principal = true },
            new PromocaoRegistro { Id = Dez, Nome = "Dez", Tipo = "desconto_pct_item", Parametros = """{"pct":"10"}""" },
            Item(Dez, categoria: Bebidas),
            new PromocaoRegistro { Id = Leve, Nome = "Leve 3", Tipo = "leve_pague", Parametros = """{"leve":3,"pague":2}""" },
            Item(Leve, produto: Sabao),
            new PromocaoRegistro { Id = Guid.CreateVersion7(), Nome = "Inativa", Tipo = "desconto_pct_item", Parametros = """{"pct":"10"}""", Ativo = false },
            new PromocaoRegistro { Id = Guid.CreateVersion7(), Nome = "Do futuro", Tipo = "tipo_novo", Parametros = "{}" });
        await IndiceBuscaProdutos.GarantirAsync(banco.Fabrica.StringConexao, banco.Relogio.Agora, Ct);
        return banco;
    }

    [Fact]
    public async Task A_lista_fica_em_memoria_ate_uma_das_tabelas_mudar()
    {
        using var banco = await BancoAsync();
        var promocoes = new PromocoesLocal(banco.Fabrica);
        var lista = await promocoes.ListaAsync(Ct);
        Assert.Equal(["Dez", "Leve 3"], lista.Select(p => p.Nome).Order());
        Assert.Equal([Bebidas], lista.Single(p => p.Id == Dez).Categorias);
        Assert.Equal([Sabao], lista.Single(p => p.Id == Leve).Produtos);
        Assert.Same(lista, await promocoes.ListaAsync(Ct));

        // Um item novo (só a tabela dos itens muda).
        var item = Item(Leve, produto: Lata);
        item.Versao = 5;
        await GravarAsync(banco, item);
        Assert.Equal([Lata, Sabao], (await promocoes.ListaAsync(Ct)).Single(p => p.Id == Leve).Produtos.Order());

        // A promoção excluída no ERP sai da lista, e a segunda via ainda sabe o nome.
        await using (var db = banco.Fabrica.CreateDbContext())
        {
            var leve = await db.Set<PromocaoRegistro>().SingleAsync(p => p.Id == Leve, Ct);
            (leve.ExcluidoEm, leve.Versao) = (banco.Relogio.Agora, 6);
            await db.SaveChangesAsync(Ct);
        }

        Assert.Equal([Dez], (await promocoes.ListaAsync(Ct)).Select(p => p.Id));
        var nomes = await promocoes.NomesAsync([Leve, Leve, Guid.CreateVersion7()], Ct);
        Assert.Equal(new NomePromocao("Leve 3", "leve_pague"), Assert.Single(nomes).Value);
        Assert.Empty(await promocoes.NomesAsync([], Ct));
    }

    [Fact]
    public async Task Cada_campo_da_vigencia_vem_do_espelho()
    {
        using var banco = await BancoAsync();
        var (inicio, fim) = (banco.Relogio.Agora.AddDays(-3), banco.Relogio.Agora.AddDays(4));
        var loja = Guid.CreateVersion7();
        var happy = new PromocaoRegistro
        {
            Id = Guid.CreateVersion7(),
            Nome = "Happy hour",
            Tipo = "preco_fixo",
            Parametros = """{"preco":"3.99"}""",
            Inicio = inicio,
            Fim = fim,
            DiasSemana = [5, 6],
            HoraInicio = new TimeOnly(17, 0),
            HoraFim = new TimeOnly(19, 30),
            Lojas = [loja],
            Prioridade = 7,
            Acumulativa = true,
        };
        await GravarAsync(banco, happy);

        var lista = await new PromocoesLocal(banco.Fabrica).ListaAsync(Ct);

        var lida = lista.Single(p => p.Id == happy.Id);
        Assert.Equal(("Happy hour", new RegraPromocao.PrecoFixo(3.99m)), (lida.Nome, lida.Regra));
        Assert.Equal((inicio, fim), (lida.Inicio, lida.Fim));
        Assert.Equal([5, 6], lida.DiasSemana!.Select(d => (int)d));
        Assert.Equal((new TimeOnly(17, 0), new TimeOnly(19, 30)), (lida.HoraInicio, lida.HoraFim));
        Assert.Equal([loja], lida.Lojas!);
        Assert.Equal((7, true), ((int)lida.Prioridade, lida.Acumulativa));

        // Sem nada preenchido, sem limite nenhum.
        var dez = lista.Single(p => p.Id == Dez);
        Assert.Null(dez.Inicio);
        Assert.Null(dez.Fim);
        Assert.Null(dez.DiasSemana);
        Assert.Null(dez.HoraInicio);
        Assert.Null(dez.HoraFim);
        Assert.Null(dez.Lojas);
        Assert.Equal((0, false), ((int)dez.Prioridade, dez.Acumulativa));
    }

    [Fact]
    public async Task Os_produtos_atingidos_levam_as_categorias_e_o_combo_fica_fora()
    {
        using var banco = await BancoAsync();
        var promocoes = new PromocoesLocal(banco.Fabrica);
        var atingidos = await promocoes.ProdutosAtingidosAsync(await promocoes.ListaAsync(Ct), Ct);
        Assert.Equal([Lata, Vinho, Sabao], atingidos.Keys.Order());
        // A lata está em "CERVEJAS", dentro de "BEBIDAS", que é a da promoção; o vinho, só pela principal.
        Assert.Equal([Bebidas, Cervejas], atingidos[Lata].Order());
        Assert.Equal([Bebidas], atingidos[Vinho]);

        // O produto da venda leva as mesmas categorias (o motor não consulta o banco).
        var catalogo = new CatalogoLocal(banco.Fabrica);
        var lata = (await catalogo.PesquisarAsync("lata", 10, Ct)).Single().Produto;
        Assert.Equal([Bebidas, Cervejas], lata.Categorias!.Order());
    }

    [Fact]
    public async Task A_pesquisa_restrita_so_devolve_os_produtos_pedidos()
    {
        using var banco = await BancoAsync();
        var catalogo = new CatalogoLocal(banco.Fabrica);
        async Task<IEnumerable<string>> NomesAsync(string texto, params Guid[] somente) =>
            (await catalogo.PesquisarAsync(texto, somente, 50, Ct)).Select(l => l.Descricao).Order();

        Assert.Equal(["CERV LATA", "SABAO EM PO"], await NomesAsync(string.Empty, Lata, Sabao));
        Assert.Equal(["CERV LATA"], await NomesAsync("cerv", Lata, Sabao));
        Assert.Empty(await NomesAsync("vinho", Lata));
        Assert.Empty(await NomesAsync(string.Empty));
        Assert.Equal(["CERV LATA"], (await catalogo.PesquisarCodigoAsync("0101", [Lata], 50, Ct)).Select(l => l.Descricao));
        Assert.Empty(await catalogo.PesquisarCodigoAsync("0101", [Sabao], 50, Ct));

        // Sem o índice (reconstrução pendente): o mesmo filtro, em memória.
        using (var conexao = banco.AbrirConexao())
        {
            await IndiceBuscaProdutos.MarcarReconstrucaoAsync(conexao, null, banco.Relogio.Agora, Ct);
        }

        Assert.Equal(["CERV LATA"], await NomesAsync("cerv", Lata, Sabao));
        Assert.Empty(await NomesAsync("vinho", Lata));
    }

    [Fact]
    public async Task O_promocional_do_cadastro_vigente_entra_no_filtro_da_pesquisa()
    {
        using var banco = await BancoAsync();
        await using (var db = banco.Fabrica.CreateDbContext())
        {
            var (lata, vinho) = (await db.Set<ProdutoRegistro>().SingleAsync(p => p.Id == Lata, Ct), await db.Set<ProdutoRegistro>().SingleAsync(p => p.Id == Vinho, Ct));
            lata.PrecoPromocional = 8m;
            (vinho.PrecoPromocional, vinho.PromocaoFim) = (8m, banco.Relogio.Agora.AddDays(-1));
            await db.SaveChangesAsync(Ct);
        }

        Assert.Equal([Lata], await new CatalogoLocal(banco.Fabrica).ComPromocionalVigenteAsync(banco.Relogio.Agora, Ct));
    }
}
