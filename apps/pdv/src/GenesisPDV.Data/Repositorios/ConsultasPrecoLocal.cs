using System.Text;
using GenesisPDV.Core.Precos;
using GenesisPDV.Core.Produtos;
using GenesisPDV.Core.Vendas;
using GenesisPDV.Data.Convencoes;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;

namespace GenesisPDV.Data.Repositorios;

/// <summary>Os filtros da tabela de preços (PDV 27.2): o texto (pela FTS5 da pesquisa F2), a categoria (com as filhas) e a marca.</summary>
public sealed record FiltroTabelaPrecos(string? Texto = null, Guid? CategoriaId = null, Guid? MarcaId = null)
{
    public static FiltroTabelaPrecos Nenhum { get; } = new();
}

/// <summary>Uma opção do filtro de categoria ou de marca da tabela de preços.</summary>
/// <param name="Nome">A categoria pelo caminho ("CERVEJA &gt; LATA"); a marca pela descrição.</param>
public sealed record OpcaoFiltroPreco(Guid Id, string Nome);

/// <summary>
/// A tabela de preços do caixa (<c>Ctrl+P</c>, PDV 27.2; Fase 3, F3-B26), lida direto do espelho por SQL, porque o catálogo
/// inteiro (50 mil produtos, a medida de referência do bloco) tem de voltar em menos de 300 ms: os produtos ativos e
/// vendáveis na loja do terminal (o mesmo "ativo" da pesquisa F2, com o <c>ativo_na_loja</c>; fora a matéria-prima e o
/// insumo), por nome, com o varejo, o preço da loja, o promocional do cadastro, o atacado, as faixas que valem na loja, o
/// mix e as embalagens — só as colunas da tabela (a categoria, a marca e a localização ficam para a consulta de um produto,
/// <see cref="DetalhesAsync"/>). O texto passa pelo índice FTS5 da pesquisa (<see cref="IndiceBuscaProdutos"/>); sem ele pronto,
/// pela mesma regra em memória. A categoria é a principal do produto, com as categorias filhas (o <c>caminho</c>
/// materializado, MD 3.6.2). Só leitura.
/// </summary>
public sealed class ConsultasPrecoLocal(IDbContextFactory<PdvDbContext> fabrica, ILogger<ConsultasPrecoLocal>? log = null)
{
    private const int CasasPreco = Escalas.Preco;
    private const int CasasQuantidade = Escalas.Quantidade;

    /// <summary>A tabela sem tirar o pai "Com variações" (a chave <c>pdv.recusa_produto_com_variacoes</c> desligada).</summary>
    public Task<IReadOnlyList<PrecosProduto>> TabelaAsync(FiltroTabelaPrecos filtro, bool usaPrecoVolume, CancellationToken ct = default) =>
        TabelaAsync(filtro, usaPrecoVolume, recusaComVariacoes: false, ct);

    /// <summary>
    /// As linhas da tabela pelo <paramref name="filtro"/>. <paramref name="usaPrecoVolume"/> (<c>pdv.usa_preco_volume</c>):
    /// sem ele, as faixas do produto e as do mix não entram (a venda não as usa). <paramref name="recusaComVariacoes"/>
    /// (<c>pdv.recusa_produto_com_variacoes</c>, D44): com ela, o pai "Com variações" com variação ativa fica fora (o caixa o
    /// recusa, <c>GuardaVariacoes</c>; D140 item 12).
    /// </summary>
    public async Task<IReadOnlyList<PrecosProduto>> TabelaAsync(
        FiltroTabelaPrecos filtro, bool usaPrecoVolume, bool recusaComVariacoes, CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(filtro);
        await using var db = await fabrica.CreateDbContextAsync(ct);
        var conexao = (SqliteConnection)db.Database.GetDbConnection();
        await db.Database.OpenConnectionAsync(ct);
        try
        {
            var loja = await LojaAsync(conexao, ct);
            var lojaId = loja ?? Guid.Empty;
            var palavras = IndiceBuscaProdutos.Palavras(filtro.Texto);
            // As fontes de preço por produto antes da leitura dos produtos, para montar cada linha numa passada só (o
            // catálogo inteiro: 50 mil linhas).
            var faixas = usaPrecoVolume ? await FaixasProdutosAsync(conexao, loja, ct) : [];
            var grupos = await GruposAsync(conexao, loja, usaPrecoVolume, ct);
            var embalagens = await EmbalagensAsync(conexao, ct);
            // As faixas de cada mix uma vez só (milhares de produtos dividem o mesmo grupo).
            var faixasMix = grupos.ToDictionary(
                g => g.Key,
                g => usaPrecoVolume && g.Value.Grupo.Modo == ModoPrecoGrupo.Grupo ? RegrasConsultaPreco.FaixasDaLoja(g.Value.Faixas, lojaId) : []);

            PrecosProduto Montar(Linha l)
            {
                var grupo = l.GrupoId is { } g ? grupos.GetValueOrDefault(g) : null;
                return new PrecosProduto(
                    l.Id,
                    l.Codigo,
                    l.CodigoInterno,
                    l.Nome,
                    l.Unidade ?? "UN",
                    l.Varejo,
                    l.PrecoLoja,
                    l.Promocional is > 0m ? l.Promocional : null,
                    l.PromocaoInicio,
                    l.PromocaoFim,
                    l.Atacado is > 0m ? l.Atacado : null,
                    l.Atacado is > 0m ? l.QtdMinimaAtacado : null,
                    faixas.TryGetValue(l.Id, out var doProduto)
                        ? RegrasConsultaPreco.FaixasDaLoja(doProduto, lojaId, l.UnidadeInteira && grupo?.Grupo.Modo != ModoPrecoGrupo.Produto)
                        : [],
                    grupo?.Grupo.Nome,
                    grupo?.Grupo.Modo,
                    grupo is not null ? faixasMix[grupo.Grupo.Id] : [],
                    embalagens.TryGetValue(l.Id, out var doEmbalagem) ? RegrasConsultaPreco.Embalagens(doEmbalagem, l.PrecoLoja ?? l.Varejo) : [],
                    Categoria: null,
                    Marca: null,
                    Localizacao: null);
            }

            // Sem o índice (reconstrução pendente, FTS5 ausente): a mesma regra da pesquisa F2 em memória.
            Func<Linha, bool>? emMemoria = palavras.Length == 0 ? null : l => palavras.All(w => l.Texto.Contains(w, StringComparison.Ordinal));
            if (palavras.Length == 0 || !await IndiceProntoAsync(conexao, ct))
            {
                return Produtos(conexao, loja, filtro, recusaComVariacoes, null, emMemoria, Montar, ct);
            }

            try
            {
                return Produtos(conexao, loja, filtro, recusaComVariacoes, palavras, null, Montar, ct);
            }
            catch (SqliteException e)
            {
                log?.LogWarning(e, "Tabela de preços: índice FTS5 indisponível ({Erro}); reconstrução marcada, o filtro segue em memória", e.Message);
                await MarcarReconstrucaoAsync(conexao);
                return Produtos(conexao, loja, filtro, recusaComVariacoes, null, emMemoria, Montar, ct);
            }
        }
        finally
        {
            await db.Database.CloseConnectionAsync();
        }
    }

    /// <summary>
    /// A categoria principal (pelo caminho dos nomes), a marca e a localização do produto, para a consulta de preço
    /// (<c>Ctrl+L</c>, PDV 27.1). Nulos sem o dado.
    /// </summary>
    public async Task<(string? Categoria, string? Marca, string? Localizacao)> DetalhesAsync(Guid produtoId, CancellationToken ct = default)
    {
        await using var db = await fabrica.CreateDbContextAsync(ct);
        var p = await db.Produtos.AsNoTracking()
            .Where(x => x.Id == produtoId && x.ExcluidoEm == null)
            .Select(x => new { x.CategoriaPrincipalId, x.MarcaId, x.Localizacao })
            .FirstOrDefaultAsync(ct);
        if (p is null)
        {
            return (null, null, null);
        }

        var categoria = p.CategoriaPrincipalId is { } c
            ? await db.Set<Entidades.CategoriaRegistro>().AsNoTracking().Where(x => x.Id == c && x.ExcluidoEm == null)
                .Select(x => x.CaminhoNomes == "" ? x.Nome : x.CaminhoNomes).FirstOrDefaultAsync(ct)
            : null;
        var marca = p.MarcaId is { } m
            ? await db.Set<Entidades.MarcaRegistro>().AsNoTracking().Where(x => x.Id == m && x.ExcluidoEm == null)
                .Select(x => x.Descricao).FirstOrDefaultAsync(ct)
            : null;
        return (categoria, marca, string.IsNullOrWhiteSpace(p.Localizacao) ? null : p.Localizacao.Trim());
    }

    /// <summary>As categorias vivas e ativas, pelo caminho dos nomes (o filtro da tabela).</summary>
    public async Task<IReadOnlyList<OpcaoFiltroPreco>> CategoriasAsync(CancellationToken ct = default)
    {
        await using var db = await fabrica.CreateDbContextAsync(ct);
        var linhas = await db.Set<Entidades.CategoriaRegistro>().AsNoTracking()
            .Where(c => c.ExcluidoEm == null && c.Ativa)
            .Select(c => new { c.Id, c.Nome, c.CaminhoNomes })
            .ToListAsync(ct);
        return linhas
            .Select(c => new OpcaoFiltroPreco(c.Id, string.IsNullOrWhiteSpace(c.CaminhoNomes) ? c.Nome : c.CaminhoNomes))
            .OrderBy(c => c.Nome, StringComparer.CurrentCultureIgnoreCase)
            .ToList();
    }

    /// <summary>As marcas vivas, pela descrição (o filtro da tabela).</summary>
    public async Task<IReadOnlyList<OpcaoFiltroPreco>> MarcasAsync(CancellationToken ct = default)
    {
        await using var db = await fabrica.CreateDbContextAsync(ct);
        var linhas = await db.Set<Entidades.MarcaRegistro>().AsNoTracking()
            .Where(m => m.ExcluidoEm == null)
            .Select(m => new { m.Id, m.Descricao })
            .ToListAsync(ct);
        return linhas.Select(m => new OpcaoFiltroPreco(m.Id, m.Descricao))
            .OrderBy(m => m.Nome, StringComparer.CurrentCultureIgnoreCase)
            .ToList();
    }

    /// <summary>Um grupo de preço por quantidade (mix) ativo e as faixas dele na loja.</summary>
    private sealed record GrupoMix(GrupoPrecoQuantidade Grupo, List<FaixaPreco> Faixas);

    private sealed record Linha(
        Guid Id,
        int Codigo,
        string? CodigoInterno,
        string Nome,
        string? Unidade,
        decimal Varejo,
        decimal? PrecoLoja,
        decimal? Promocional,
        DateTimeOffset? PromocaoInicio,
        DateTimeOffset? PromocaoFim,
        decimal? Atacado,
        decimal? QtdMinimaAtacado,
        Guid? GrupoId,
        bool UnidadeInteira,
        string? Categoria,
        string? Marca)
    {
        /// <summary>O texto da pesquisa F2 (nome, códigos, marca e categoria), para o filtro em memória sem o índice.</summary>
        public string Texto => IndiceBuscaProdutos.Texto(Nome, CodigoInterno, Codigo, Marca, Categoria);
    }

    /// <summary>
    /// Os produtos do filtro, por nome, montados por <paramref name="montar"/> na mesma passada da leitura (síncrona: a
    /// tela chama fora da thread da interface, e o leitor assíncrono do SQLite só custaria por linha).
    /// </summary>
    private static List<PrecosProduto> Produtos(
        SqliteConnection conexao, Guid? loja, FiltroTabelaPrecos filtro, bool recusaComVariacoes, IReadOnlyList<string>? palavras,
        Func<Linha, bool>? manter,
        Func<Linha, PrecosProduto> montar, CancellationToken ct)
    {
        using var cmd = conexao.CreateCommand();
        // A categoria e a marca só entram no filtro de texto em memória (sem o índice): a tabela não as mostra, e cada
        // coluna lida custa nas 50 mil linhas.
        var comTexto = manter is not null;
        var sql = new StringBuilder("""
            select p.id, p.codigo, p.codigo_interno, p.nome, u.sigla, p.preco_venda, pl.preco_venda, p.preco_promocional,
                   p.promocao_inicio, p.promocao_fim, p.preco_atacado, p.qtd_minima_atacado, p.grupo_preco_quantidade_id,
                   p.permite_fracao = 0 and p.balanca_tipo = $nao_usa, {0}
            from produtos p
            left join produtos_lojas pl on pl.produto_id = p.id and pl.loja_id = $loja and pl.excluido_em is null
            left join unidades_medida u on u.id = p.unidade_id
            {1}
            where p.excluido_em is null and p.ativo = 1 and coalesce(pl.ativo_na_loja, 1) = 1
              and p.tipo <> $materia_prima and p.insumo = 0
            """.Replace("{0}", comTexto ? "c.nome, m.descricao" : "null, null", StringComparison.Ordinal)
            .Replace("{1}", comTexto
                ? "left join categorias c on c.id = p.categoria_principal_id and c.excluido_em is null left join marcas m on m.id = p.marca_id and m.excluido_em is null"
                : string.Empty, StringComparison.Ordinal));
        cmd.Parameters.AddWithValue("$loja", loja is { } l ? l.ToString("D") : DBNull.Value);
        cmd.Parameters.AddWithValue("$materia_prima", TipoProduto.MateriaPrima);
        // A quantidade da venda é inteira (as faixas do produto aparecem cortadas no inteiro; RegrasConsultaPreco.QuantidadeInteira).
        cmd.Parameters.AddWithValue("$nao_usa", TipoBalancaProduto.NaoUsa);
        if (recusaComVariacoes)
        {
            // O pai "Com variações" com variação ativa (a mesma regra do CatalogoLocal): o caixa o recusa (GuardaVariacoes).
            sql.Append("""
                 and not (p.tipo = $com_variacoes and exists (select 1 from produtos_variacoes v
                                                              where v.produto_id = p.id and v.ativo = 1 and v.excluido_em is null))
                """);
            cmd.Parameters.AddWithValue("$com_variacoes", TipoProduto.ComVariacoes);
        }

        if (filtro.MarcaId is { } marca)
        {
            sql.Append(" and p.marca_id = $marca");
            cmd.Parameters.AddWithValue("$marca", marca.ToString("D"));
        }

        if (filtro.CategoriaId is { } categoria)
        {
            // A categoria escolhida e as filhas dela: o caminho é "<id raiz>/<id filho>/…" (ids sem curinga do LIKE).
            sql.Append("""
                 and exists (select 1 from categorias cf, categorias ce
                             where ce.id = $categoria and cf.id = p.categoria_principal_id and cf.excluido_em is null
                               and (cf.caminho = ce.caminho or cf.caminho like ce.caminho || '/%'))
                """);
            cmd.Parameters.AddWithValue("$categoria", categoria.ToString("D"));
        }

        if (palavras is { Count: > 0 })
        {
            sql.Append(" and ").Append(IndiceBuscaProdutos.FiltroPorTexto(cmd, palavras, "p"));
        }

        sql.Append(" order by p.nome, p.id");
        cmd.CommandText = sql.ToString();
        var linhas = new List<PrecosProduto>();
        using var r = cmd.ExecuteReader();
        while (r.Read())
        {
            ct.ThrowIfCancellationRequested();
            var linha = new Linha(
                Guid.ParseExact(r.GetString(0), "D"),
                r.GetInt32(1),
                r.IsDBNull(2) ? null : r.GetString(2),
                r.GetString(3),
                r.IsDBNull(4) ? null : r.GetString(4),
                Preco(r.GetInt64(5)),
                PrecoNulo(r, 6),
                PrecoNulo(r, 7),
                Data(r, 8),
                Data(r, 9),
                PrecoNulo(r, 10),
                r.IsDBNull(11) ? null : EscalaDecimal.DeInteiro(r.GetInt64(11), CasasQuantidade),
                r.IsDBNull(12) ? null : Guid.ParseExact(r.GetString(12), "D"),
                r.GetInt64(13) != 0,
                r.IsDBNull(14) ? null : r.GetString(14),
                r.IsDBNull(15) ? null : r.GetString(15));
            if (manter is null || manter(linha))
            {
                linhas.Add(montar(linha));
            }
        }

        return linhas;
    }

    /// <summary>As faixas dos produtos (sem variação) da loja e gerais, por produto.</summary>
    private static async Task<Dictionary<Guid, List<FaixaPreco>>> FaixasProdutosAsync(SqliteConnection conexao, Guid? loja, CancellationToken ct)
    {
        await using var cmd = conexao.CreateCommand();
        cmd.CommandText = """
            select produto_id, loja_id, quantidade_inicial, quantidade_final, preco from produtos_precos_quantidade
            where excluido_em is null and variacao_id is null and (loja_id is null or loja_id = $loja)
            """;
        cmd.Parameters.AddWithValue("$loja", loja is { } l ? l.ToString("D") : DBNull.Value);
        var faixas = new Dictionary<Guid, List<FaixaPreco>>();
        await using var r = await cmd.ExecuteReaderAsync(ct);
        while (await r.ReadAsync(ct))
        {
            var produto = Guid.ParseExact(r.GetString(0), "D");
            if (!faixas.TryGetValue(produto, out var lista))
            {
                faixas[produto] = lista = [];
            }

            lista.Add(Faixa(r, 1));
        }

        return faixas;
    }

    /// <summary>Os grupos (mix) ativos e, com o preço por volume, as faixas de cada um.</summary>
    private static async Task<Dictionary<Guid, GrupoMix>> GruposAsync(
        SqliteConnection conexao, Guid? loja, bool comFaixas, CancellationToken ct)
    {
        var grupos = new Dictionary<Guid, GrupoMix>();
        await using (var cmd = conexao.CreateCommand())
        {
            cmd.CommandText = "select id, nome, modo_preco from grupos_preco_quantidade where excluido_em is null and ativo = 1";
            await using var r = await cmd.ExecuteReaderAsync(ct);
            while (await r.ReadAsync(ct))
            {
                var id = Guid.ParseExact(r.GetString(0), "D");
                grupos[id] = new GrupoMix(new GrupoPrecoQuantidade(id, r.GetString(1), r.GetString(2) == "grupo" ? ModoPrecoGrupo.Grupo : ModoPrecoGrupo.Produto), []);
            }
        }

        if (!comFaixas || grupos.Count == 0)
        {
            return grupos;
        }

        await using (var cmd = conexao.CreateCommand())
        {
            cmd.CommandText = """
                select grupo_id, loja_id, quantidade_inicial, quantidade_final, preco from grupos_preco_quantidade_faixas
                where excluido_em is null and (loja_id is null or loja_id = $loja)
                """;
            cmd.Parameters.AddWithValue("$loja", loja is { } l ? l.ToString("D") : DBNull.Value);
            await using var r = await cmd.ExecuteReaderAsync(ct);
            while (await r.ReadAsync(ct))
            {
                if (grupos.TryGetValue(Guid.ParseExact(r.GetString(0), "D"), out var grupo))
                {
                    grupo.Faixas.Add(Faixa(r, 1));
                }
            }
        }

        return grupos;
    }

    /// <summary>As embalagens de venda (fator ≠ 1 ou preço próprio) por produto, com a sigla da unidade delas.</summary>
    private static async Task<Dictionary<Guid, List<EmbalagemPreco>>> EmbalagensAsync(SqliteConnection conexao, CancellationToken ct)
    {
        await using var cmd = conexao.CreateCommand();
        cmd.CommandText = """
            select b.produto_id, b.id, b.fator, b.preco, u.sigla from produtos_codigos_barras b
            left join unidades_medida u on u.id = b.unidade_id
            where b.excluido_em is null and b.usa_venda = 1 and b.variacao_id is null and (b.fator <> $um or b.preco is not null)
            """;
        cmd.Parameters.AddWithValue("$um", EscalaDecimal.ParaInteiro(1m, CasasQuantidade));
        var embalagens = new Dictionary<Guid, List<EmbalagemPreco>>();
        await using var r = await cmd.ExecuteReaderAsync(ct);
        while (await r.ReadAsync(ct))
        {
            var produto = Guid.ParseExact(r.GetString(0), "D");
            if (!embalagens.TryGetValue(produto, out var lista))
            {
                embalagens[produto] = lista = [];
            }

            lista.Add(new EmbalagemPreco(
                Guid.ParseExact(r.GetString(1), "D"),
                EscalaDecimal.DeInteiro(r.GetInt64(2), CasasQuantidade),
                PrecoNulo(r, 3),
                r.IsDBNull(4) ? null : r.GetString(4)));
        }

        return embalagens;
    }

    private static FaixaPreco Faixa(SqliteDataReader r, int inicio) => new(
        EscalaDecimal.DeInteiro(r.GetInt64(inicio + 1), CasasQuantidade),
        r.IsDBNull(inicio + 2) ? null : EscalaDecimal.DeInteiro(r.GetInt64(inicio + 2), CasasQuantidade),
        Preco(r.GetInt64(inicio + 3)),
        r.IsDBNull(inicio) ? null : Guid.ParseExact(r.GetString(inicio), "D"));

    private static decimal Preco(long valor) => EscalaDecimal.DeInteiro(valor, CasasPreco);

    private static decimal? PrecoNulo(SqliteDataReader r, int coluna) => r.IsDBNull(coluna) ? null : Preco(r.GetInt64(coluna));

    private static DateTimeOffset? Data(SqliteDataReader r, int coluna) => r.IsDBNull(coluna) ? null : DataHoraUtcTexto.Ler(r.GetString(coluna));

    private static async Task<Guid?> LojaAsync(SqliteConnection conexao, CancellationToken ct)
    {
        await using var cmd = conexao.CreateCommand();
        cmd.CommandText = "select loja_id from identidade_terminal limit 1";
        return await cmd.ExecuteScalarAsync(ct) is string texto ? Guid.ParseExact(texto, "D") : null;
    }

    private static async Task<bool> IndiceProntoAsync(SqliteConnection conexao, CancellationToken ct)
    {
        try
        {
            return await IndiceBuscaProdutos.ProntoAsync(conexao, null, ct);
        }
        catch (SqliteException)
        {
            return false;
        }
    }

    private async Task MarcarReconstrucaoAsync(SqliteConnection conexao)
    {
        try
        {
            // Hora da máquina: a marca é só local (quem a lê é a abertura, que reconstrói).
            await IndiceBuscaProdutos.MarcarReconstrucaoAsync(conexao, null, DateTimeOffset.UtcNow);
        }
        catch (SqliteException marca)
        {
            log?.LogWarning(marca, "Tabela de preços: não foi possível marcar a reconstrução do índice");
        }
    }
}
