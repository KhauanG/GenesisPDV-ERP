using System.Text.Json;
using GenesisPDV.Core.Precos;
using GenesisPDV.Core.Produtos;
using GenesisPDV.Core.Vendas;
using GenesisPDV.Data.Entidades;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;

namespace GenesisPDV.Data.Repositorios;

/// <summary>
/// As promoções do espelho (<c>promocoes</c> e <c>promocoes_itens</c>, MD 3.6.11; Fase 3, F3-B36) para o motor da venda e
/// para as telas de preço. A lista fica em memória e só é montada de novo quando um pull muda as tabelas: cada inclusão
/// de item a consulta (meta da PDV 32.4). Só leitura.
/// </summary>
public sealed class PromocoesLocal(IDbContextFactory<PdvDbContext> fabrica)
{
    /// <summary>Quantidade, soma e maior das versões das duas tabelas: toda linha que o pull grava muda alguma delas.</summary>
    private const string SqlCarimbo = """
        select (select count(*) || ':' || coalesce(sum(versao), 0) || ':' || coalesce(max(versao), 0) from promocoes) || '/'
            || (select count(*) || ':' || coalesce(sum(versao), 0) || ':' || coalesce(max(versao), 0) from promocoes_itens) as "Value"
        """;

    private sealed record Memoria(string Carimbo, IReadOnlyList<Promocao> Lista);

    private volatile Memoria? _memoria;

    /// <summary>
    /// As promoções não excluídas e ativas que o caixa sabe aplicar (<see cref="RegraPromocao.Ler"/>), de todas as lojas e
    /// vigências: quem avalia mede a loja e a hora (<see cref="Promocao.ValeEm"/>).
    /// </summary>
    public async Task<IReadOnlyList<Promocao>> ListaAsync(CancellationToken ct = default)
    {
        await using var db = await fabrica.CreateDbContextAsync(ct);
        var carimbo = await CarimboAsync(db, ct);
        while (_memoria is not { } memoria || memoria.Carimbo != carimbo)
        {
            var lista = await MontarAsync(db, ct);
            // Um pull no meio da leitura podia juntar a promoção nova com os itens antigos: lê de novo.
            var depois = await CarimboAsync(db, ct);
            if (depois == carimbo)
            {
                _memoria = new Memoria(carimbo, lista);
                return lista;
            }

            carimbo = depois;
        }

        return _memoria.Lista;
    }

    private static Task<string> CarimboAsync(PdvDbContext db, CancellationToken ct) => db.Database.SqlQueryRaw<string>(SqlCarimbo).SingleAsync(ct);

    private static async Task<List<Promocao>> MontarAsync(PdvDbContext db, CancellationToken ct)
    {
        var linhas = await db.Set<PromocaoRegistro>().AsNoTracking().Where(p => p.ExcluidoEm == null && p.Ativo).ToListAsync(ct);
        // Só a linha excluída fica de fora; o item de um produto ou categoria excluídos depois continua limitando a promoção.
        var itens = (await db.Set<PromocaoItemRegistro>().AsNoTracking()
                .Where(i => i.ExcluidoEm == null)
                .Select(i => new { i.PromocaoId, i.ProdutoId, i.CategoriaId })
                .ToListAsync(ct))
            .ToLookup(i => i.PromocaoId);
        var lista = new List<Promocao>();
        foreach (var p in linhas)
        {
            if (RegraPromocao.Ler(p.Tipo, p.Parametros) is not { } regra)
            {
                continue;
            }

            lista.Add(new Promocao(p.Id, p.Nome, regra)
            {
                Inicio = p.Inicio,
                Fim = p.Fim,
                DiasSemana = p.DiasSemana,
                HoraInicio = p.HoraInicio,
                HoraFim = p.HoraFim,
                Lojas = p.Lojas,
                Prioridade = p.Prioridade,
                Acumulativa = p.Acumulativa,
                Produtos = itens[p.Id].Where(i => i.ProdutoId != null).Select(i => i.ProdutoId!.Value).ToHashSet(),
                Categorias = itens[p.Id].Where(i => i.CategoriaId != null).Select(i => i.CategoriaId!.Value).ToHashSet(),
            });
        }

        return lista;
    }

    /// <summary>Nome e tipo das promoções pelo id, inclusive as excluídas depois da venda (a segunda via do cupom).</summary>
    public async Task<IReadOnlyDictionary<Guid, NomePromocao>> NomesAsync(IEnumerable<Guid> ids, CancellationToken ct = default)
    {
        var lista = ids.Distinct().ToList();
        if (lista.Count == 0)
        {
            return new Dictionary<Guid, NomePromocao>();
        }

        await using var db = await fabrica.CreateDbContextAsync(ct);
        return await db.Set<PromocaoRegistro>().AsNoTracking()
            .Where(p => lista.Contains(p.Id))
            .ToDictionaryAsync(p => p.Id, p => new NomePromocao(p.Nome, p.Tipo), ct);
    }

    /// <summary>
    /// Os produtos que as <paramref name="promocoes"/> de item atingem, com as categorias de cada um (as dele e as acima),
    /// para a pesquisa F2 e as consultas de preço. Fora os que nunca recebem promoção (combo, vasilhame, matéria-prima).
    /// </summary>
    public async Task<IReadOnlyDictionary<Guid, IReadOnlySet<Guid>>> ProdutosAtingidosAsync(
        IReadOnlyCollection<Promocao> promocoes, CancellationToken ct = default)
    {
        var produtos = promocoes.SelectMany(p => p.Produtos).ToHashSet();
        var categorias = promocoes.SelectMany(p => p.Categorias).ToHashSet();
        var atingidos = new Dictionary<Guid, IReadOnlySet<Guid>>();
        if (produtos.Count == 0 && categorias.Count == 0)
        {
            return atingidos;
        }

        await using var db = await fabrica.CreateDbContextAsync(ct);
        var doProduto = categorias.Count == 0 ? [] : await CatalogoLocal.CategoriasAcimaAsync(db, null, ct);
        var conexao = (SqliteConnection)db.Database.GetDbConnection();
        await db.Database.OpenConnectionAsync(ct);
        try
        {
            await using var cmd = conexao.CreateCommand();
            // As categorias que a promoção alcança, com as filhas; o produto entra pela principal ou por qualquer vínculo.
            var alcance = doProduto.Where(c => c.Value.Overlaps(categorias)).Select(c => c.Key.ToString("D"));
            cmd.CommandText = """
                with alcance(id) as (select value from json_each($categorias)),
                     vinculos(produto_id, categoria_id) as (
                       select produto_id, categoria_id from produtos_categorias
                        where excluido_em is null and categoria_id in (select id from alcance)
                       union
                       select id, categoria_principal_id from produtos where categoria_principal_id in (select id from alcance))
                select p.id, v.categoria_id from produtos p join vinculos v on v.produto_id = p.id
                 where p.excluido_em is null and p.tipo not in ($kit, $vasilhame, $materia)
                union all
                select p.id, null from produtos p
                 where p.id in (select value from json_each($produtos)) and p.excluido_em is null
                   and p.tipo not in ($kit, $vasilhame, $materia)
                """;
            cmd.Parameters.AddWithValue("$categorias", JsonSerializer.Serialize(alcance));
            cmd.Parameters.AddWithValue("$produtos", JsonSerializer.Serialize(produtos.Select(p => p.ToString("D"))));
            cmd.Parameters.AddWithValue("$kit", TipoProduto.Kit);
            cmd.Parameters.AddWithValue("$vasilhame", TipoProduto.Vasilhame);
            cmd.Parameters.AddWithValue("$materia", TipoProduto.MateriaPrima);
            await using var leitor = await cmd.ExecuteReaderAsync(ct);
            while (await leitor.ReadAsync(ct))
            {
                var produto = Guid.Parse(leitor.GetString(0));
                var suas = leitor.IsDBNull(1) ? [] : doProduto[Guid.Parse(leitor.GetString(1))];
                atingidos[produto] = atingidos.TryGetValue(produto, out var ja) && ja.Count > 0 ? ja.Concat(suas).ToHashSet() : suas;
            }
        }
        finally
        {
            await db.Database.CloseConnectionAsync();
        }

        return atingidos;
    }
}
