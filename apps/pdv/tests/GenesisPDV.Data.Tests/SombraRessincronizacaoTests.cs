using System.Diagnostics;
using System.Text;
using GenesisPDV.Core.Comum;
using GenesisPDV.Core.Produtos;
using GenesisPDV.Core.Vendas;
using GenesisPDV.Data.Convencoes;
using GenesisPDV.Data.Entidades;
using GenesisPDV.Data.Manutencao;
using GenesisPDV.Data.Repositorios;
using Microsoft.Data.Sqlite;

namespace GenesisPDV.Data.Tests;

/// <summary>
/// A troca da ressincronização em sombra (Fase 3, F3-B68; SYNC 6.11; README › decisão 149): a troca por renomeação tira do
/// caixa o que saiu do filtro sem exclusão, os índices voltam ao nome do modelo EF depois da limpeza, a pesquisa F2 é
/// refeita, a queda em cada passo deixa o espelho de antes em uso (ou só a limpeza por fazer), a venda que o caixa grava no
/// meio da cópia e no meio da troca fica, as tabelas fora do fluxo (as só locais inclusive) não mudam e a troca com 50 mil
/// produtos leva dezenas de milissegundos. As linhas preservadas por regra (vale e orçamento locais) e o ciclo de pull ficam
/// no <c>RessincronizacaoSombraTests</c> do Sync, com o aplicador do pull de verdade.
/// </summary>
[Collection(ColecaoVolumeSintetico.Nome)]
public class SombraRessincronizacaoTests
{
    private static readonly Guid Loja = Guid.Parse("019a0068-0000-7000-8000-000000000001");
    private static readonly Guid Un = Guid.Parse("019a0068-0000-7000-8000-0000000000a1");
    private static readonly Guid MarcaFica = Guid.Parse("019a0068-0000-7000-8000-0000000000b1");
    private static readonly Guid MarcaSai = Guid.Parse("019a0068-0000-7000-8000-0000000000b2");
    private static readonly Guid ProdutoMuda = Guid.Parse("019a0068-0000-7000-8000-000000000101");
    private static readonly Guid ProdutoSai = Guid.Parse("019a0068-0000-7000-8000-000000000102");
    private static readonly Guid ProdutoNovo = Guid.Parse("019a0068-0000-7000-8000-000000000103");

    /// <summary>As tabelas que mudam em toda troca, de propósito (fora delas, nada fora do fluxo pode mudar).</summary>
    private static readonly string[] MudamNaTroca = ["log_local", "estado_sincronizacao", "configuracao_terminal", "alteracoes_adiadas", "sqlite_sequence"];

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static ProdutoRegistro Produto(Guid id, int codigo, string nome) =>
        new() { Id = id, Codigo = codigo, CodigoInterno = $"{codigo:0000}", Nome = nome, UnidadeId = Un, PrecoVenda = 9.90m, Versao = 1 };

    /// <summary>O caixa ativado, com o catálogo pequeno no espelho e o catálogo marcado para ressincronizar no cursor 100.</summary>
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
        await new RepositorioEspelhos(banco.Fabrica).GravarAsync(
            [
                new MarcaRegistro { Id = MarcaFica, Codigo = 1, Descricao = "MARCA QUE FICA", Versao = 1 },
                new MarcaRegistro { Id = MarcaSai, Codigo = 2, Descricao = "MARCA QUE SAIU DO FILTRO", Versao = 1 },
                Produto(ProdutoMuda, 101, "CERV PILSEN LATA"),
                Produto(ProdutoSai, 102, "REFRI SAIU DO FILTRO"),
            ],
            Ct);
        await IndiceBuscaProdutos.GarantirAsync(banco.Fabrica.StringConexao, banco.Relogio.Agora, Ct);
        Executar(banco, "update estado_sincronizacao set cursor = 100, carga_inicial_concluida = 1, ressincronizar = 1 where fluxo = 'catalogo'");
        return banco;
    }

    /// <summary>A sombra do catálogo concluída: a marca e o produto que ficam (o produto com outro nome), um produto novo.</summary>
    private static async Task SombraDoCatalogoAsync(BancoTemporario banco, long cursor = 90)
    {
        await SombraRessincronizacao.CriarAsync(banco.Caminhos.ArquivoBanco, "catalogo", banco.Relogio.Agora, Ct);
        NaSombra(banco, "marcas", $"id = '{MarcaFica:D}'");
        NaSombra(banco, "produtos", $"id in ('{ProdutoMuda:D}', '{ProdutoSai:D}')");
        NaSombra(banco, null, $"""
            update r.produtos set nome = 'CERV PILSEN LATA NOVA', versao = 80 where id = '{ProdutoMuda:D}';
            update r.produtos set id = '{ProdutoNovo:D}', codigo = 103, codigo_interno = '0103', nome = 'AGUA COM GAS', versao = 85 where id = '{ProdutoSai:D}';
            update r.sombra_controle set cursor = {cursor}, linhas = 3, paginas = 1;
            """);
    }

    /// <summary>Com 0, toda tabela com linhas é trocada por renomeação; com o padrão, as pequenas são regravadas na transação.</summary>
    [Theory]
    [InlineData(0)]
    [InlineData(SombraRessincronizacao.LimiteRegravacao)]
    public async Task Troca_tira_o_que_saiu_do_filtro_e_a_limpeza_volta_os_indices_ao_nome_do_modelo(int limite)
    {
        var renomeia = limite == 0;
        using var banco = await BancoAsync();
        var arquivo = banco.Caminhos.ArquivoBanco;
        var indicesDoModelo = Indices(banco, "catalogo");
        Assert.Contains("ix_produtos_codigo", indicesDoModelo);
        await SombraDoCatalogoAsync(banco);

        var troca = await SombraRessincronizacao.TrocarAsync(arquivo, banco.Relogio.Agora, limiteRegravacao: limite, ct: Ct);

        Assert.Equal(("catalogo", 90L, 3L, 2L, 0L), (troca.Fluxo, troca.Cursor, troca.Linhas, troca.Removidas, troca.Preservadas));
        Assert.Equal(renomeia ? 2 : 0, troca.Renomeadas);
        Assert.Equal(
            $"{ProdutoMuda:D}|CERV PILSEN LATA NOVA|80;{ProdutoNovo:D}|AGUA COM GAS|85",
            Linhas(banco, "select id || '|' || nome || '|' || versao from produtos order by codigo"));
        Assert.Equal(MarcaFica.ToString("D"), Linhas(banco, "select id from marcas"));
        Assert.Equal((90L, 0L, (object)DBNull.Value), ((long)banco.Escalar("select cursor from estado_sincronizacao where fluxo = 'catalogo'")!,
            (long)banco.Escalar("select ressincronizar from estado_sincronizacao where fluxo = 'catalogo'")!,
            banco.Escalar("select ultimo_erro from estado_sincronizacao where fluxo = 'catalogo'")!));
        Assert.Equal(1L, banco.Escalar($"select count(*) from log_local where detalhes like '%\"{CodigoOcorrencia.Ressincronizacao.Codigo}\"%' and detalhes like '%\"removidas\":2%'"));
        Assert.False(File.Exists(SombraRessincronizacao.Caminho(arquivo)));
        // Até a limpeza, na renomeação: o espelho de antes em `__velho`, com os nomes do modelo, e o novo com os da geração 1.
        // Na regravação, nada a limpar: as `__novo` saíram depois do commit e os índices são os de sempre.
        Assert.Equal(renomeia ? 1L : 0L, banco.Escalar("select count(*) from sqlite_master where name = 'produtos__velho'"));
        Assert.Equal(renomeia, Indices(banco, "catalogo").Contains("ix_produtos_codigo_g1"));
        Assert.Equal(0L, banco.Escalar("select count(*) from sqlite_master where name like '%\\_\\_novo' escape '\\'"));
        if (renomeia)
        {
            Assert.Equal("produtos", banco.Escalar("select tbl_name from sqlite_master where name = 'ix_produtos_codigo_g1'"));
        }
        else
        {
            Assert.Equal(indicesDoModelo, Indices(banco, "catalogo"));
        }

        // A pesquisa F2 ficou marcada para refazer (até lá, em memória).
        using (var conexao = banco.AbrirConexao())
        {
            Assert.False(await IndiceBuscaProdutos.ProntoAsync(conexao, null, Ct));
        }

        var limpeza = await SombraRessincronizacao.LimparAsync(arquivo, ct: Ct);

        Assert.False(limpeza.Pendente);
        using (var conexao = banco.AbrirConexao())
        {
            Assert.Equal(troca.Renomeadas, limpeza.TabelasDescartadas);
        }

        Assert.Equal(indicesDoModelo, Indices(banco, "catalogo"));
        Assert.Equal(0L, banco.Escalar("select count(*) from sqlite_master where name like '%\\_\\_velho' escape '\\' or name like '%\\_\\_novo' escape '\\'"));
        Assert.Equal("ok", banco.Escalar("pragma integrity_check"));
        await IndiceBuscaProdutos.GarantirAsync(banco.Fabrica.StringConexao, banco.Relogio.Agora, Ct);
        var catalogo = new CatalogoLocal(banco.Fabrica);
        Assert.Equal(ProdutoMuda, Assert.Single(await catalogo.PesquisarAsync("pilsen nova", ct: Ct)).Produto.Id);
        Assert.Equal(ProdutoNovo, Assert.Single(await catalogo.PesquisarAsync("agua com gas", ct: Ct)).Produto.Id);
        Assert.Empty(await catalogo.PesquisarAsync("saiu do filtro", ct: Ct));

        // A segunda troca do mesmo fluxo antes da limpeza (o caixa vendendo desde a primeira): as `__velho` saem antes e os
        // índices pegam a geração seguinte; a limpeza volta ao nome do modelo do mesmo jeito.
        Executar(banco, "update estado_sincronizacao set ressincronizar = 1 where fluxo = 'catalogo'");
        await SombraDoCatalogoAsync(banco, cursor: 95);
        await SombraRessincronizacao.TrocarAsync(arquivo, banco.Relogio.Agora, limiteRegravacao: limite, ct: Ct);
        await SombraDoCatalogoAsync(banco, cursor: 99);
        await SombraRessincronizacao.TrocarAsync(arquivo, banco.Relogio.Agora, limiteRegravacao: limite, ct: Ct);
        Assert.Equal(renomeia, Indices(banco, "catalogo").Contains("ix_produtos_codigo_g2"));
        await SombraRessincronizacao.LimparAsync(arquivo, ct: Ct);
        Assert.Equal(indicesDoModelo, Indices(banco, "catalogo"));
        Assert.Equal(99L, banco.Escalar("select cursor from estado_sincronizacao where fluxo = 'catalogo'"));
    }

    [Theory]
    [InlineData("copia:produtos", 0)]
    [InlineData("indices:marcas", 0)]
    [InlineData("antes-da-troca", 0)]
    [InlineData("na-troca", 0)]
    [InlineData("na-troca", SombraRessincronizacao.LimiteRegravacao)]
    public async Task Queda_antes_do_commit_deixa_o_espelho_de_antes_e_a_sombra_para_a_proxima_tentativa(string passo, int limite)
    {
        using var banco = await BancoAsync();
        var arquivo = banco.Caminhos.ArquivoBanco;
        var antes = Despejo(banco, "catalogo", doFluxo: true);
        await SombraDoCatalogoAsync(banco);

        await Assert.ThrowsAsync<IOException>(() => SombraRessincronizacao.TrocarAsync(
            arquivo, banco.Relogio.Agora, p => p == passo ? throw new IOException("queda simulada") : Task.CompletedTask, limite, Ct));

        Assert.Equal(antes, Despejo(banco, "catalogo", doFluxo: true));
        Assert.Equal(0L, banco.Escalar("select count(*) from sqlite_master where name like '%\\_\\_novo' escape '\\'"));
        Assert.Equal((100L, 1L), ((long)banco.Escalar("select cursor from estado_sincronizacao where fluxo = 'catalogo'")!,
            (long)banco.Escalar("select ressincronizar from estado_sincronizacao where fluxo = 'catalogo'")!));
        Assert.Equal(90L, (await SombraRessincronizacao.LerAsync(arquivo, Ct))!.Cursor);

        // A próxima tentativa troca com a mesma sombra.
        var troca = await SombraRessincronizacao.TrocarAsync(arquivo, banco.Relogio.Agora, limiteRegravacao: limite, ct: Ct);
        Assert.Equal((90L, 2L), (troca.Cursor, troca.Removidas));
    }

    [Theory]
    [InlineData(0)]
    [InlineData(SombraRessincronizacao.LimiteRegravacao)]
    public async Task Queda_depois_do_commit_e_a_troca_interrompida_no_meio_da_copia_se_arrumam_na_abertura(int limite)
    {
        using var banco = await BancoAsync();
        var arquivo = banco.Caminhos.ArquivoBanco;
        var indicesDoModelo = Indices(banco, "catalogo");
        await SombraDoCatalogoAsync(banco);

        // Depois do commit: a troca valeu, só a limpeza (e o arquivo da sombra) ficou por fazer.
        await Assert.ThrowsAsync<IOException>(() => SombraRessincronizacao.TrocarAsync(
            arquivo, banco.Relogio.Agora, p => p == "depois-da-troca" ? throw new IOException("queda simulada") : Task.CompletedTask, limite, Ct));
        Assert.Equal(90L, banco.Escalar("select cursor from estado_sincronizacao where fluxo = 'catalogo'"));
        // Na renomeação sobram as `__velho`; na regravação, as `__novo` já copiadas.
        Assert.Equal(limite == 0 ? 1L : 0L, banco.Escalar("select count(*) from sqlite_master where name = 'produtos__velho'"));
        Assert.Equal(limite == 0 ? 0L : 1L, banco.Escalar("select count(*) from sqlite_master where name = 'produtos__novo'"));
        Assert.Equal($"{ProdutoMuda:D};{ProdutoNovo:D}", Linhas(banco, "select id from produtos order by codigo"));
        // O processo morto no meio da cópia (sem o catch): uma `__novo` pela metade.
        Executar(banco, "drop table if exists \"marcas__novo\"; create table \"marcas__novo\" (id text)");

        SqliteConnection.ClearAllPools();
        var abertura = await banco.InicializarAsync();

        Assert.Empty(abertura.MigracoesAplicadas);
        Assert.Equal(0L, banco.Escalar("select count(*) from sqlite_master where name like '%\\_\\_velho' escape '\\' or name like '%\\_\\_novo' escape '\\'"));
        Assert.Equal(indicesDoModelo, Indices(banco, "catalogo"));
        Assert.Equal($"{ProdutoMuda:D};{ProdutoNovo:D}", Linhas(banco, "select id from produtos order by codigo"));
        // Sem migração pendente a sombra fica (o ciclo a descarta como órfã: o fluxo não está mais marcado).
        Assert.True(File.Exists(SombraRessincronizacao.Caminho(arquivo)));
        Assert.True(await SombraRessincronizacao.ArrumarNaAberturaAsync(arquivo, migracaoPendente: true, Ct));
        Assert.False(File.Exists(SombraRessincronizacao.Caminho(arquivo)));
    }

    [Fact]
    public async Task Limpeza_que_nao_sabe_reescrever_um_indice_nao_impede_o_caixa_de_abrir()
    {
        using var banco = await BancoAsync();
        // Um índice de geração com o DDL fora da forma que a limpeza reescreve (o comentário entre o nome e o `on`).
        Executar(banco, "CREATE INDEX ix_marcas_fora_da_forma_g1 /* fora da forma */ ON marcas (descricao)");
        await Assert.ThrowsAsync<InvalidOperationException>(() => SombraRessincronizacao.LimparAsync(banco.Caminhos.ArquivoBanco, forcar: true, Ct));

        SqliteConnection.ClearAllPools();
        var abertura = await banco.InicializarAsync();

        Assert.Empty(abertura.MigracoesAplicadas);
        Assert.Equal(1L, banco.Escalar("select count(*) from sqlite_master where name = 'ix_marcas_fora_da_forma_g1'"));
    }

    [Fact]
    public async Task Venda_gravada_no_meio_da_copia_e_da_troca_fica_e_as_tabelas_antigas_esperam_o_caixa_livre()
    {
        using var banco = await BancoAsync();
        var arquivo = banco.Caminhos.ArquivoBanco;
        var repo = new RepositorioVendas(banco.Fabrica, banco.Relogio);
        var agora = banco.Relogio.Agora;
        var venda = Venda.Iniciar(Guid.CreateVersion7(), await repo.ReservarNumeroVendaAsync(Ct),
            new ContextoVenda(Guid.CreateVersion7(), Loja, 1, Guid.CreateVersion7(), 2, null), Guid.CreateVersion7(), agora);
        await SombraDoCatalogoAsync(banco);
        Task? concorrente = null;

        var troca = await SombraRessincronizacao.TrocarAsync(arquivo, agora, async p =>
        {
            if (p == "copia:produtos")
            {
                // No meio da cópia: a venda grava sem esperar (cada lote é uma transação curta).
                venda.AdicionarItem(new ProdutoResolvido(new ProdutoVenda(ProdutoMuda, 101, null, "CERV PILSEN LATA", "UN", 9.90m)), 1m, null, agora);
                await repo.SalvarEmAndamentoAsync(venda, ct: Ct);
            }
            else if (p == "na-troca")
            {
                // No meio da transação da troca: a venda espera a escrita (busy_timeout) e grava logo depois do commit.
                venda.AdicionarItem(new ProdutoResolvido(new ProdutoVenda(ProdutoNovo, 103, null, "AGUA COM GAS", "UN", 3.50m)), 2m, null, agora);
                concorrente = Task.Run(() => repo.SalvarEmAndamentoAsync(venda, ct: Ct), Ct);
                await Task.Delay(200, Ct);
                Assert.False(concorrente.IsCompleted);
            }
        }, limiteRegravacao: 0, Ct);

        await concorrente!;
        Assert.Equal(2L, troca.Removidas);
        var recuperada = (await repo.ObterVendaAtualAsync(Ct))!;
        Assert.Equal([ProdutoMuda, ProdutoNovo], recuperada.Itens.Select(i => i.ProdutoId));
        Assert.Equal(16.90m, recuperada.Total);

        // Com a venda em andamento, as tabelas de antes ficam (a limpeza espera o caixa livre); terminada, saem.
        var pendente = await SombraRessincronizacao.LimparAsync(arquivo, ct: Ct);
        Assert.True(pendente.Pendente);
        Assert.Equal(1L, banco.Escalar("select count(*) from sqlite_master where name = 'produtos__velho'"));
        Executar(banco, $"update vendas set status = 'cancelada', cancelada_em = '{DataHoraUtcTexto.Formatar(agora)}', motivo_cancelamento = 'teste'");
        Assert.False((await SombraRessincronizacao.LimparAsync(arquivo, ct: Ct)).Pendente);
        Assert.Equal(0L, banco.Escalar("select count(*) from sqlite_master where name like '%\\_\\_velho' escape '\\'"));
    }

    [Theory]
    [InlineData(0)]
    [InlineData(SombraRessincronizacao.LimiteRegravacao)]
    public async Task Tabelas_fora_do_fluxo_e_as_so_locais_ficam_iguais_depois_da_troca(int limite)
    {
        using var banco = await BancoAsync();
        var arquivo = banco.Caminhos.ArquivoBanco;
        await using (var db = banco.Fabrica.CreateDbContext())
        {
            db.Set<PessoaLocalRegistro>().Add(new PessoaLocalRegistro
            {
                Id = Guid.CreateVersion7(),
                Tipo = "PF",
                Nome = "CLIENTE DO CADASTRO RAPIDO",
                CriadoEm = banco.Relogio.Agora,
                CriadoPorId = Guid.CreateVersion7(),
            });
            await db.SaveChangesAsync(Ct);
        }

        var repo = new RepositorioVendas(banco.Fabrica, banco.Relogio);
        var venda = Venda.Iniciar(Guid.CreateVersion7(), await repo.ReservarNumeroVendaAsync(Ct),
            new ContextoVenda(Guid.CreateVersion7(), Loja, 1, Guid.CreateVersion7(), 2, null), Guid.CreateVersion7(), banco.Relogio.Agora);
        venda.AdicionarItem(new ProdutoResolvido(new ProdutoVenda(ProdutoSai, 102, null, "REFRI SAIU DO FILTRO", "UN", 6m)), 1m, null, banco.Relogio.Agora);
        await repo.SalvarEmAndamentoAsync(venda, ct: Ct);
        Assert.Equal(1L, banco.Escalar("select count(*) from pessoas_locais"));
        var antes = Despejo(banco, "catalogo", doFluxo: false);

        await SombraDoCatalogoAsync(banco);
        await SombraRessincronizacao.TrocarAsync(arquivo, banco.Relogio.Agora, limiteRegravacao: limite, ct: Ct);
        await SombraRessincronizacao.LimparAsync(arquivo, forcar: true, Ct);

        // Contagem e conteúdo de cada tabela fora do fluxo (as só locais, as de movimento, o outbox, a sequência).
        Assert.Equal(antes, Despejo(banco, "catalogo", doFluxo: false));
        // A venda continua com o item do produto que saiu do filtro (o item guarda o que foi vendido).
        Assert.Equal(ProdutoSai, Assert.Single((await repo.ObterVendaAtualAsync(Ct))!.Itens).ProdutoId);
    }

    [Fact]
    public async Task Espaco_estimado_da_sombra_cobre_duas_vezes_o_fluxo_e_a_folga()
    {
        using var banco = await BancoAsync();
        var arquivo = banco.Caminhos.ArquivoBanco;
        var necessario = await SombraRessincronizacao.EspacoNecessarioAsync(arquivo, "catalogo", Ct);
        var paginas = PaginasDoFluxo(banco, "catalogo");
        if (paginas is { } exato)
        {
            // O SQLite com a `dbstat`: as páginas das tabelas do fluxo e dos índices delas, exatas.
            Assert.Equal((2 * exato) + SombraRessincronizacao.FolgaBytes, necessario);
        }
        else
        {
            // Sem ela (o e_sqlite3 que o PDV leva): a estimativa pelas linhas, por cima do que as linhas do fluxo guardam.
            Assert.True(necessario - SombraRessincronizacao.FolgaBytes >= 2 * BytesDasLinhas(banco, "catalogo"), $"{necessario} bytes");
        }

        // Nunca o banco inteiro (as tabelas fora do fluxo, todas com página própria, contando o que está no `-wal`).
        Assert.True(necessario < (2 * PaginasDoBanco(banco)) + SombraRessincronizacao.FolgaBytes, $"{necessario} bytes");

        // O que cresce fora do fluxo (o log local, as vendas) não muda a estimativa; o fluxo crescendo muda.
        Executar(banco, "with recursive n(i) as (select 1 union all select i + 1 from n where i < 2000) "
            + "insert into log_local (nivel, origem, mensagem, ocorrido_em) select 'info', 'teste', printf('%0500d', i), '2026-12-30T12:00:00.000Z' from n");
        Assert.Equal(necessario, await SombraRessincronizacao.EspacoNecessarioAsync(arquivo, "catalogo", Ct));
        await new RepositorioEspelhos(banco.Fabrica).GravarAsync(
            [.. Enumerable.Range(1, 2000).Select(i => new MarcaRegistro { Id = Guid.CreateVersion7(), Codigo = 1000 + i, Descricao = $"MARCA {i:000000}", Versao = 1 })], Ct);
        var depois = await SombraRessincronizacao.EspacoNecessarioAsync(arquivo, "catalogo", Ct);
        Assert.True(depois - necessario >= 2 * 2000 * 16, $"{necessario} → {depois} bytes");
    }

    /// <summary>As páginas das tabelas do fluxo e dos índices delas pela <c>dbstat</c>, ou nulo no SQLite sem ela.</summary>
    private static long? PaginasDoFluxo(BancoTemporario banco, string fluxo)
    {
        using var conexao = banco.AbrirConexao();
        using var cmd = conexao.CreateCommand();
        cmd.CommandText = $"select sum(d.pgsize) from dbstat d join sqlite_master m on m.name = d.name where m.tbl_name in ({TabelasDoFluxo(fluxo)})";
        try
        {
            return (long)cmd.ExecuteScalar()!;
        }
        catch (SqliteException)
        {
            return null;
        }
    }

    /// <summary>Os bytes dos valores das linhas das tabelas do fluxo (sem cabeçalho, páginas nem índices).</summary>
    private static long BytesDasLinhas(BancoTemporario banco, string fluxo)
    {
        using var conexao = banco.AbrirConexao();
        long total = 0;
        foreach (var tabela in EsquemaNuvem.Tabelas.Where(t => t is { Papel: PapelTabela.Espelho } && t.Fluxo == fluxo))
        {
            using var colunas = conexao.CreateCommand();
            colunas.CommandText = $"select group_concat('coalesce(length(cast(\"' || name || '\" as blob)), 0)', ' + ') from pragma_table_xinfo('{tabela.Nome}')";
            if (colunas.ExecuteScalar() is not string soma)
            {
                continue;
            }

            using var cmd = conexao.CreateCommand();
            cmd.CommandText = $"select coalesce(sum({soma}), 0) from \"{tabela.Nome}\"";
            total += (long)cmd.ExecuteScalar()!;
        }

        return total;
    }

    private static long PaginasDoBanco(BancoTemporario banco)
    {
        using var conexao = banco.AbrirConexao();
        using var cmd = conexao.CreateCommand();
        cmd.CommandText = "select page_count * page_size from pragma_page_count(), pragma_page_size()";
        return (long)cmd.ExecuteScalar()!;
    }

    private static string TabelasDoFluxo(string fluxo) =>
        string.Join(", ", EsquemaNuvem.Tabelas.Where(t => t is { Papel: PapelTabela.Espelho } && t.Fluxo == fluxo).Select(t => $"'{t.Nome}'"));

    [Fact]
    public async Task Troca_com_50_mil_produtos_leva_dezenas_de_milissegundos()
    {
        using var banco = await BancoAsync();
        var arquivo = banco.Caminhos.ArquivoBanco;
        Clonar(banco, "main", 50_000);
        await SombraRessincronizacao.CriarAsync(arquivo, "catalogo", banco.Relogio.Agora, Ct);
        NaSombra(banco, "produtos", "1 = 1");
        NaSombra(banco, "marcas", "1 = 1");
        NaSombra(banco, null, "update r.sombra_controle set cursor = 90");

        var total = Stopwatch.StartNew();
        var troca = await SombraRessincronizacao.TrocarAsync(arquivo, banco.Relogio.Agora, ct: Ct);
        total.Stop();
        var limpeza = Stopwatch.StartNew();
        await SombraRessincronizacao.LimparAsync(arquivo, ct: Ct);
        limpeza.Stop();

        Assert.Equal(50_004L, troca.Linhas);
        // Só a tabela grande é renomeada; as pequenas são regravadas na transação.
        Assert.Equal(1, troca.Renomeadas);
        Assert.Equal(50_002L, (long)banco.Escalar("select count(*) from produtos")!);
        // A transação da troca (a única que segura a escrita por mais de um lote): a meta da SYNC 6.11 é de dezenas de ms; o
        // teto do teste é o das consultas (o CI oscila).
        Assert.True(troca.Troca < ColecaoVolumeSintetico.TetoConsulta,
            $"troca {troca.Troca.TotalMilliseconds:0} ms ({troca.Renomeadas} renomeadas); cópia {troca.Copia.TotalMilliseconds:0} ms; limpeza {limpeza.ElapsedMilliseconds} ms; total {total.ElapsedMilliseconds} ms");
    }

    /// <summary>50 mil produtos clonados do primeiro (SQL direto, como o pull grava).</summary>
    private static void Clonar(BancoTemporario banco, string esquema, int quantos)
    {
        using var conexao = banco.AbrirConexao();
        var colunas = ColunasCopia(conexao, "produtos");
        var valores = colunas.Select(c => c switch { "id" => "$id", "codigo" => "$codigo", "codigo_interno" => "$interno", "nome" => "$nome", _ => c });
        using var tx = conexao.BeginTransaction();
        using var cmd = conexao.CreateCommand();
        cmd.Transaction = tx;
        cmd.CommandText = $"insert into {esquema}.produtos ({string.Join(", ", colunas)}) select {string.Join(", ", valores)} from produtos where id = '{ProdutoMuda:D}'";
        var id = cmd.Parameters.Add("$id", SqliteType.Text);
        var codigo = cmd.Parameters.Add("$codigo", SqliteType.Integer);
        var interno = cmd.Parameters.Add("$interno", SqliteType.Text);
        var nome = cmd.Parameters.Add("$nome", SqliteType.Text);
        cmd.Prepare();
        for (var i = 0; i < quantos; i++)
        {
            id.Value = Guid.CreateVersion7().ToString("D");
            codigo.Value = 10_000 + i;
            interno.Value = $"P{10_000 + i}";
            nome.Value = $"PRODUTO SINTETICO {i}";
            cmd.ExecuteNonQuery();
        }

        tx.Commit();
    }

    /// <summary>
    /// Na sombra (anexada como <c>r</c>): com <paramref name="tabela"/>, copia as linhas do espelho que atendem
    /// <paramref name="onde"/> (as colunas não geradas); sem, executa <paramref name="onde"/> como SQL.
    /// </summary>
    private static void NaSombra(BancoTemporario banco, string? tabela, string onde)
    {
        using var conexao = new SqliteConnection(new SqliteConnectionStringBuilder { DataSource = banco.Caminhos.ArquivoBanco, Pooling = false }.ToString());
        conexao.Open();
        using (var attach = conexao.CreateCommand())
        {
            attach.CommandText = $"ATTACH DATABASE '{SombraRessincronizacao.Caminho(banco.Caminhos.ArquivoBanco)}' AS r";
            attach.ExecuteNonQuery();
        }

        using var cmd = conexao.CreateCommand();
        if (tabela is null)
        {
            cmd.CommandText = onde;
        }
        else
        {
            var colunas = string.Join(", ", ColunasCopia(conexao, tabela).Select(c => $"\"{c}\""));
            cmd.CommandText = $"insert into r.{tabela} ({colunas}) select {colunas} from main.{tabela} where {onde}";
        }

        cmd.ExecuteNonQuery();
    }

    private static List<string> ColunasCopia(SqliteConnection conexao, string tabela)
    {
        var colunas = new List<string>();
        using var cmd = conexao.CreateCommand();
        cmd.CommandText = $"select name from pragma_table_xinfo('{tabela}', 'main') where hidden = 0 order by cid";
        using var leitor = cmd.ExecuteReader();
        while (leitor.Read())
        {
            colunas.Add(leitor.GetString(0));
        }

        return colunas;
    }

    /// <summary>Os índices e gatilhos das tabelas do fluxo (os de nome do usuário, sem os automáticos), em ordem.</summary>
    private static List<string> Indices(BancoTemporario banco, string fluxo)
    {
        var tabelas = EsquemaNuvem.Tabelas.Where(t => t.Papel == PapelTabela.Espelho && t.Fluxo == fluxo).Select(t => $"'{t.Nome}'");
        return [.. Linhas(banco, $"select name from sqlite_master where type in ('index', 'trigger') and sql is not null and tbl_name in ({string.Join(", ", tabelas)}) order by name").Split(';')];
    }

    /// <summary>
    /// O conteúdo das tabelas (linha a linha, em ordem): as do fluxo (<paramref name="doFluxo"/>) ou todas as outras, fora
    /// as que mudam em toda troca de propósito e as <c>__velho</c>/<c>__novo</c>.
    /// </summary>
    private static string Despejo(BancoTemporario banco, string fluxo, bool doFluxo)
    {
        var doEsquema = EsquemaNuvem.Tabelas.Where(t => t.Papel == PapelTabela.Espelho && t.Fluxo == fluxo).Select(t => t.Nome).ToHashSet(StringComparer.Ordinal);
        var tabelas = Linhas(banco, "select name from sqlite_master where type = 'table' and name not like 'sqlite\\_%' escape '\\' order by name").Split(';')
            .Where(t => !t.EndsWith("__velho", StringComparison.Ordinal) && !t.EndsWith("__novo", StringComparison.Ordinal)
                && !t.StartsWith("produtos_busca", StringComparison.Ordinal) && !MudamNaTroca.Contains(t)
                && doEsquema.Contains(t) == doFluxo);
        var texto = new StringBuilder();
        using var conexao = banco.AbrirConexao();
        foreach (var tabela in tabelas)
        {
            using var cmd = conexao.CreateCommand();
            cmd.CommandText = $"select * from \"{tabela}\" order by 1";
            using var leitor = cmd.ExecuteReader();
            texto.Append('#').Append(tabela).Append('\n');
            while (leitor.Read())
            {
                for (var i = 0; i < leitor.FieldCount; i++)
                {
                    texto.Append(leitor.IsDBNull(i) ? "∅" : Convert.ToString(leitor.GetValue(i), System.Globalization.CultureInfo.InvariantCulture)).Append('|');
                }

                texto.Append('\n');
            }
        }

        return texto.ToString();
    }

    private static string Linhas(BancoTemporario banco, string sql)
    {
        using var conexao = banco.AbrirConexao();
        using var cmd = conexao.CreateCommand();
        cmd.CommandText = sql;
        using var leitor = cmd.ExecuteReader();
        var linhas = new List<string>();
        while (leitor.Read())
        {
            linhas.Add(Convert.ToString(leitor.GetValue(0), System.Globalization.CultureInfo.InvariantCulture)!);
        }

        return string.Join(';', linhas);
    }

    private static void Executar(BancoTemporario banco, string sql)
    {
        using var conexao = banco.AbrirConexao();
        using var cmd = conexao.CreateCommand();
        cmd.CommandText = sql;
        cmd.ExecuteNonQuery();
    }
}
