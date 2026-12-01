using System.Diagnostics;
using GenesisPDV.Core.Precos;
using GenesisPDV.Data.Entidades;
using GenesisPDV.Data.Repositorios;

namespace GenesisPDV.Data.Tests;

/// <summary>
/// A tabela de preços do caixa (<c>Ctrl+P</c>, PDV 27.2; Fase 3, F3-B26), lado do banco: os produtos ativos e vendáveis na
/// loja (fora o inativo, o inativo na loja, o insumo, a matéria-prima e o excluído), por nome, com o preço da loja, as faixas
/// que valem na loja (a da loja sobre a geral; a de outra loja fora), o mix por grupo, as embalagens e o atacado; os filtros
/// de texto (pela FTS5 da pesquisa F2 e, sem ela, em memória, com o mesmo resultado), de categoria (com as filhas) e de marca;
/// e os 50 mil produtos em menos de 300 ms (a medida de referência do bloco). Massa inventada.
/// </summary>
[Collection(ColecaoVolumeSintetico.Nome)]
public class ConsultasPrecoLocalTests
{
    private static readonly Guid Loja = Guid.Parse("019a0005-0000-7000-8000-000000000001");
    private static readonly Guid OutraLoja = Guid.Parse("019a0005-0000-7000-8000-000000000002");
    private static readonly Guid Un = Guid.Parse("019a0005-0000-7000-8000-0000000000a1");
    private static readonly Guid Cx = Guid.Parse("019a0005-0000-7000-8000-0000000000a2");
    private static readonly Guid Heineken = Guid.Parse("019a0005-0000-7000-8000-0000000000b1");
    private static readonly Guid Ambev = Guid.Parse("019a0005-0000-7000-8000-0000000000b2");
    private static readonly Guid Bebidas = Guid.Parse("019a0005-0000-7000-8000-0000000000c1");
    private static readonly Guid Cervejas = Guid.Parse("019a0005-0000-7000-8000-0000000000c2");
    private static readonly Guid Limpeza = Guid.Parse("019a0005-0000-7000-8000-0000000000c3");
    private static readonly Guid Mix = Guid.Parse("019a0005-0000-7000-8000-0000000000d1");
    private static readonly Guid Long = Guid.Parse("019a0005-0000-7000-8000-000000000101");
    private static readonly Guid Refri = Guid.Parse("019a0005-0000-7000-8000-000000000102");
    private static readonly Guid Detergente = Guid.Parse("019a0005-0000-7000-8000-000000000103");

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static ProdutoRegistro Produto(Guid id, int codigo, string nome, decimal preco, Action<ProdutoRegistro>? ajustar = null)
    {
        var p = new ProdutoRegistro { Id = id, Codigo = codigo, CodigoInterno = $"{codigo:0000}", Nome = nome, UnidadeId = Un, PrecoVenda = preco };
        ajustar?.Invoke(p);
        return p;
    }

    private static async Task<BancoTemporario> BancoAsync()
    {
        var banco = new BancoTemporario();
        await banco.InicializarAsync();
        await new RepositorioTerminal(banco.Fabrica, banco.Relogio).RegistrarAtivacaoAsync(new IdentidadeTerminal
        {
            TerminalId = Guid.CreateVersion7(),
            LojaId = Loja,
            CaixaId = Guid.CreateVersion7(),
            NumeroCaixa = 2,
            UrlApi = "demonstracao://local",
            AtivadoEm = banco.Relogio.Agora,
            NomeMaquina = "teste",
        }, Ct);
        var agora = banco.Relogio.Agora;
        var linhas = new List<LinhaEspelho>
        {
            new UnidadeMedidaRegistro { Id = Un, Sigla = "UN", Descricao = "Unidade" },
            new UnidadeMedidaRegistro { Id = Cx, Sigla = "CX", Descricao = "Caixa" },
            new MarcaRegistro { Id = Heineken, Codigo = 1, Descricao = "Heineken" },
            new MarcaRegistro { Id = Ambev, Codigo = 2, Descricao = "Ambev" },
            new CategoriaRegistro { Id = Bebidas, Nome = "BEBIDAS", Caminho = $"{Bebidas:D}", CaminhoNomes = "BEBIDAS", Nivel = 1, Ativa = true },
            new CategoriaRegistro
            {
                Id = Cervejas, Nome = "CERVEJAS", CategoriaPaiId = Bebidas, Caminho = $"{Bebidas:D}/{Cervejas:D}", CaminhoNomes = "BEBIDAS > CERVEJAS",
                Nivel = 2, Ativa = true,
            },
            new CategoriaRegistro { Id = Limpeza, Nome = "LIMPEZA", Caminho = $"{Limpeza:D}", CaminhoNomes = "LIMPEZA", Nivel = 1, Ativa = true },
            new GrupoPrecoQuantidadeRegistro { Id = Mix, Codigo = 1, Nome = "MIX LONG NECK", ModoPreco = "grupo", Ativo = true },
            new GrupoPrecoQuantidadeFaixaRegistro { Id = Guid.CreateVersion7(), GrupoId = Mix, QuantidadeInicial = 12m, Preco = 8.50m },
            Produto(Long, 101, "CERV LN 600ML", 9.90m, p =>
            {
                p.MarcaId = Heineken;
                p.CategoriaPrincipalId = Cervejas;
                p.PrecoAtacado = 8.90m;
                p.QtdMinimaAtacado = 12m;
                p.GrupoPrecoQuantidadeId = Mix;
                p.Localizacao = "A3";
            }),
            new ProdutoLojaRegistro { Id = Guid.CreateVersion7(), ProdutoId = Long, LojaId = Loja, PrecoVenda = 9.50m },
            new ProdutoPrecoQuantidadeRegistro { Id = Guid.CreateVersion7(), ProdutoId = Long, QuantidadeInicial = 6m, Preco = 9.70m },
            new ProdutoPrecoQuantidadeRegistro { Id = Guid.CreateVersion7(), ProdutoId = Long, LojaId = Loja, QuantidadeInicial = 6m, Preco = 9.60m },
            new ProdutoPrecoQuantidadeRegistro { Id = Guid.CreateVersion7(), ProdutoId = Long, LojaId = OutraLoja, QuantidadeInicial = 24m, Preco = 8.00m },
            new ProdutoCodigoBarrasRegistro { Id = Guid.CreateVersion7(), ProdutoId = Long, Codigo = "7890000001010", Principal = true },
            new ProdutoCodigoBarrasRegistro { Id = Guid.CreateVersion7(), ProdutoId = Long, Codigo = "17890000001017", Fator = 12m, UnidadeId = Cx },
            Produto(Refri, 102, "REFRI COLA 2L", 8.99m, p =>
            {
                p.MarcaId = Ambev;
                p.CategoriaPrincipalId = Bebidas;
                p.PrecoPromocional = 7.99m;
            }),
            Produto(Detergente, 103, "DETERGENTE 500ML", 2.49m, p => p.CategoriaPrincipalId = Limpeza),
            Produto(Guid.CreateVersion7(), 104, "CERV INATIVA", 5m, p => p.Ativo = false),
            Produto(Guid.CreateVersion7(), 105, "CERV INSUMO", 5m, p => p.Insumo = true),
            Produto(Guid.CreateVersion7(), 106, "CERV MATERIA PRIMA", 5m, p => p.Tipo = "materia_prima"),
            Produto(Guid.CreateVersion7(), 107, "CERV EXCLUIDA", 5m, p => p.ExcluidoEm = DateTimeOffset.UnixEpoch),
        };
        var foraDaLoja = Produto(Guid.CreateVersion7(), 108, "CERV FORA DA LOJA", 5m);
        linhas.Add(foraDaLoja);
        linhas.Add(new ProdutoLojaRegistro { Id = Guid.CreateVersion7(), ProdutoId = foraDaLoja.Id, LojaId = Loja, AtivoNaLoja = false });
        foreach (var l in linhas)
        {
            l.CriadoEm = l.AtualizadoEm = agora;
            l.Versao = 1;
        }

        await new RepositorioEspelhos(banco.Fabrica).GravarAsync(linhas, Ct);
        await IndiceBuscaProdutos.GarantirAsync(banco.Fabrica.StringConexao, agora, Ct);
        return banco;
    }

    private static async Task<bool> IndiceProntoAsync(BancoTemporario banco)
    {
        using var conexao = banco.AbrirConexao();
        return await IndiceBuscaProdutos.ProntoAsync(conexao, null, Ct);
    }

    private static async Task<IReadOnlyList<string>> NomesAsync(ConsultasPrecoLocal consultas, FiltroTabelaPrecos filtro) =>
        (await consultas.TabelaAsync(filtro, usaPrecoVolume: true, Ct)).Select(p => p.Descricao).ToList();

    [Fact]
    public async Task A_tabela_traz_os_vendaveis_da_loja_por_nome_com_as_colunas_de_preco()
    {
        using var banco = await BancoAsync();
        var consultas = new ConsultasPrecoLocal(banco.Fabrica);

        var tabela = await consultas.TabelaAsync(FiltroTabelaPrecos.Nenhum, usaPrecoVolume: true, Ct);
        Assert.Equal(["CERV LN 600ML", "DETERGENTE 500ML", "REFRI COLA 2L"], tabela.Select(p => p.Descricao));
        var ln = tabela[0];
        Assert.Equal("0101", ln.CodigoExibido);
        Assert.Equal("UN", ln.Unidade);
        Assert.Equal(9.90m, ln.Varejo);
        Assert.Equal(9.50m, ln.PrecoLoja);
        Assert.Equal("8,90 (12+)", RegrasConsultaPreco.TextoAtacado(ln));
        // A faixa da loja vale sobre a geral na mesma quantidade; a de outra loja nem desce na consulta.
        Assert.Equal("6+: 9,60", RegrasConsultaPreco.TextoFaixas(ln.Faixas));
        Assert.Equal("MIX LONG NECK 12+: 8,50", RegrasConsultaPreco.TextoMix(ln));
        // A caixa de 12 sem preço próprio: 12 × o preço da loja.
        Assert.Equal("CX 12: 114,00", RegrasConsultaPreco.TextoEmbalagens(ln));
        // A tabela não mostra a categoria, a marca nem a localização (só a consulta de um produto, abaixo).
        Assert.Equal((null, null, null), (ln.Categoria, ln.Marca, ln.Localizacao));
        Assert.Equal(7.99m, tabela[2].Promocional);

        // Sem preço por volume, nem faixas nem as do mix (a venda não as usa).
        var semVolume = (await consultas.TabelaAsync(FiltroTabelaPrecos.Nenhum, usaPrecoVolume: false, Ct))[0];
        Assert.Empty(semVolume.Faixas);
        Assert.Equal("MIX LONG NECK", RegrasConsultaPreco.TextoMix(semVolume));

        // A consulta de um produto: a categoria, a marca e a localização.
        Assert.Equal(("BEBIDAS > CERVEJAS", "Heineken", "A3"), await consultas.DetalhesAsync(Long, Ct));
        Assert.Equal(["Ambev", "Heineken"], (await consultas.MarcasAsync(Ct)).Select(m => m.Nome));
        Assert.Equal(["BEBIDAS", "BEBIDAS > CERVEJAS", "LIMPEZA"], (await consultas.CategoriasAsync(Ct)).Select(c => c.Nome));
    }

    [Fact]
    public async Task A_faixa_geral_cortada_pela_da_loja_e_o_pai_com_variacoes_seguem_a_venda()
    {
        using var banco = await BancoAsync();
        var agora = banco.Relogio.Agora;
        var agua = Guid.CreateVersion7();
        var agranel = Guid.CreateVersion7();
        var camiseta = Guid.CreateVersion7();
        var legado = Guid.CreateVersion7();
        var linhas = new List<LinhaEspelho>
        {
            // A geral 6+ e a da loja 6 a 11: acima de 11, a venda cobra a geral.
            Produto(agua, 201, "AGUA 500ML", 2.50m),
            new ProdutoPrecoQuantidadeRegistro { Id = Guid.CreateVersion7(), ProdutoId = agua, QuantidadeInicial = 6m, Preco = 2.30m },
            new ProdutoPrecoQuantidadeRegistro { Id = Guid.CreateVersion7(), ProdutoId = agua, LojaId = Loja, QuantidadeInicial = 6m, QuantidadeFinal = 11m, Preco = 2.20m },
            // O mesmo no produto que fraciona: o corte como é.
            Produto(agranel, 202, "AMENDOIM A GRANEL", 30m, p => p.PermiteFracao = true),
            new ProdutoPrecoQuantidadeRegistro { Id = Guid.CreateVersion7(), ProdutoId = agranel, QuantidadeInicial = 1m, Preco = 28m },
            new ProdutoPrecoQuantidadeRegistro { Id = Guid.CreateVersion7(), ProdutoId = agranel, LojaId = Loja, QuantidadeInicial = 1m, QuantidadeFinal = 2m, Preco = 27m },
            // O pai com variação ativa (o caixa recusa, D44) e o legado só com a inativa (vende como simples).
            Produto(camiseta, 203, "CAMISETA GRADE", 49.90m, p => p.Tipo = "com_variacoes"),
            new ProdutoVariacaoRegistro { Id = Guid.CreateVersion7(), ProdutoId = camiseta, Nome = "P", Ativo = true },
            Produto(legado, 204, "CAMISETA LEGADO", 39.90m, p => p.Tipo = "com_variacoes"),
            new ProdutoVariacaoRegistro { Id = Guid.CreateVersion7(), ProdutoId = legado, Nome = "M", Ativo = false },
        };
        foreach (var l in linhas)
        {
            l.CriadoEm = l.AtualizadoEm = agora;
            l.Versao = 1;
        }

        await new RepositorioEspelhos(banco.Fabrica).GravarAsync(linhas, Ct);
        var consultas = new ConsultasPrecoLocal(banco.Fabrica);

        var tabela = await consultas.TabelaAsync(FiltroTabelaPrecos.Nenhum, usaPrecoVolume: true, recusaComVariacoes: true, Ct);
        Assert.Equal("6 a 11: 2,20; 12+: 2,30", RegrasConsultaPreco.TextoFaixas(tabela.Single(p => p.ProdutoId == agua).Faixas));
        Assert.Equal("1 a 2: 27,00; acima de 2: 28,00", RegrasConsultaPreco.TextoFaixas(tabela.Single(p => p.ProdutoId == agranel).Faixas));
        Assert.DoesNotContain(tabela, p => p.ProdutoId == camiseta);
        Assert.Contains(tabela, p => p.ProdutoId == legado);

        // Com a chave da recusa desligada, o caixa vende o pai (D44): ele volta à tabela.
        var semRecusa = await consultas.TabelaAsync(FiltroTabelaPrecos.Nenhum, usaPrecoVolume: true, recusaComVariacoes: false, Ct);
        Assert.Contains(semRecusa, p => p.ProdutoId == camiseta);
    }

    [Fact]
    public async Task Os_filtros_de_texto_categoria_com_as_filhas_e_marca_pelo_indice_e_sem_ele()
    {
        using var banco = await BancoAsync();
        var consultas = new ConsultasPrecoLocal(banco.Fabrica);
        Assert.True(await IndiceProntoAsync(banco));

        async Task ConferirAsync()
        {
            Assert.Equal(["CERV LN 600ML", "REFRI COLA 2L"], await NomesAsync(consultas, new FiltroTabelaPrecos(CategoriaId: Bebidas)));
            Assert.Equal(["CERV LN 600ML"], await NomesAsync(consultas, new FiltroTabelaPrecos(CategoriaId: Cervejas)));
            Assert.Equal(["REFRI COLA 2L"], await NomesAsync(consultas, new FiltroTabelaPrecos(MarcaId: Ambev)));
            // A marca e a categoria entram no texto (como na pesquisa F2); a palavra curta ("2L") por trecho.
            Assert.Equal(["CERV LN 600ML"], await NomesAsync(consultas, new FiltroTabelaPrecos("heineken")));
            Assert.Equal(["REFRI COLA 2L"], await NomesAsync(consultas, new FiltroTabelaPrecos("cola 2l")));
            Assert.Equal(["DETERGENTE 500ML"], await NomesAsync(consultas, new FiltroTabelaPrecos("limpeza")));
            // O texto acha pela categoria principal do produto (a da pesquisa F2): "bebidas" não acha a cerveja (CERVEJAS).
            Assert.Equal(["REFRI COLA 2L"], await NomesAsync(consultas, new FiltroTabelaPrecos("bebidas", Bebidas)));
            Assert.Empty(await NomesAsync(consultas, new FiltroTabelaPrecos("refri", Cervejas)));
            // O inativo, o insumo e a matéria-prima não aparecem nem pelo texto.
            Assert.Equal(["CERV LN 600ML"], await NomesAsync(consultas, new FiltroTabelaPrecos("cerv")));
        }

        await ConferirAsync();

        // Sem o índice (reconstrução pendente): o mesmo resultado, em memória.
        using (var conexao = banco.AbrirConexao())
        {
            await IndiceBuscaProdutos.MarcarReconstrucaoAsync(conexao, null, banco.Relogio.Agora, Ct);
        }

        Assert.False(await IndiceProntoAsync(banco));
        await ConferirAsync();
    }

    [Fact]
    public async Task Cinquenta_mil_produtos_voltam_em_menos_de_300_ms()
    {
        using var banco = await BancoAsync();
        // 50 mil produtos clonados do primeiro (SQL direto, como o pull grava), metade com a marca, nomes variados.
        string[] nomes = ["CERV LN 600ML", "CERV LATA 350ML", "REFRI PET 2L", "AGUA MINERAL 500ML", "ENERGETICO LATA 473ML", "VINHO TINTO 750ML"];
        using (var conexao = banco.AbrirConexao())
        {
            var colunas = new List<string>();
            using (var info = conexao.CreateCommand())
            {
                info.CommandText = "select name from pragma_table_info('produtos')";
                using var leitor = info.ExecuteReader();
                while (leitor.Read())
                {
                    colunas.Add(leitor.GetString(0));
                }
            }

            var valores = colunas.Select(c => c switch
            {
                "id" => "$id",
                "codigo" => "$codigo",
                "codigo_interno" => "$interno",
                "nome" => "$nome",
                "marca_id" => "$marca",
                _ => c,
            });
            using var tx = conexao.BeginTransaction();
            using var cmd = conexao.CreateCommand();
            cmd.Transaction = tx;
            cmd.CommandText = $"insert into produtos ({string.Join(", ", colunas)}) select {string.Join(", ", valores)} from produtos where id = '{Long:D}'";
            var id = cmd.Parameters.Add("$id", Microsoft.Data.Sqlite.SqliteType.Text);
            var codigo = cmd.Parameters.Add("$codigo", Microsoft.Data.Sqlite.SqliteType.Integer);
            var interno = cmd.Parameters.Add("$interno", Microsoft.Data.Sqlite.SqliteType.Text);
            var nome = cmd.Parameters.Add("$nome", Microsoft.Data.Sqlite.SqliteType.Text);
            var marca = cmd.Parameters.Add("$marca", Microsoft.Data.Sqlite.SqliteType.Text);
            cmd.Prepare();
            for (var i = 0; i < 50_000; i++)
            {
                id.Value = Guid.CreateVersion7().ToString("D");
                codigo.Value = 10_000 + i;
                interno.Value = $"P{10_000 + i}";
                nome.Value = $"{nomes[i % nomes.Length]} {i}";
                marca.Value = i % 2 == 0 ? Heineken.ToString("D") : DBNull.Value;
                cmd.ExecuteNonQuery();
            }

            tx.Commit();
        }

        await IndiceBuscaProdutos.GarantirAsync(banco.Fabrica.StringConexao, banco.Relogio.Agora, Ct);
        Assert.True(await IndiceProntoAsync(banco));
        var consultas = new ConsultasPrecoLocal(banco.Fabrica);
        await consultas.TabelaAsync(FiltroTabelaPrecos.Nenhum, true, Ct);

        // O catálogo inteiro (a tabela aberta sem filtro) e um filtro de texto, cada um 5 vezes; vale a mediana.
        var todos = new List<TimeSpan>();
        var filtrados = new List<TimeSpan>();
        IReadOnlyList<PrecosProduto> linhas = [];
        IReadOnlyList<PrecosProduto> filtro = [];
        for (var i = 0; i < 5; i++)
        {
            var relogio = Stopwatch.StartNew();
            linhas = await consultas.TabelaAsync(FiltroTabelaPrecos.Nenhum, true, Ct);
            todos.Add(relogio.Elapsed);
            relogio.Restart();
            filtro = await consultas.TabelaAsync(new FiltroTabelaPrecos("heineken lata"), true, Ct);
            filtrados.Add(relogio.Elapsed);
        }

        Assert.Equal(50_003, linhas.Count);
        Assert.Equal(8_333, filtro.Count);
        Assert.True(await IndiceProntoAsync(banco));
        var medianaTodos = todos.Order().ElementAt(todos.Count / 2);
        var medianaFiltro = filtrados.Order().ElementAt(filtrados.Count / 2);
        Assert.True(medianaTodos < ColecaoVolumeSintetico.TetoConsulta, $"tabela inteira: {medianaTodos.TotalMilliseconds:0} ms");
        Assert.True(medianaFiltro < ColecaoVolumeSintetico.TetoConsulta, $"tabela filtrada: {medianaFiltro.TotalMilliseconds:0} ms");
    }
}
