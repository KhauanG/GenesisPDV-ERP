using System.Globalization;
using GenesisPDV.Core.Precos;
using GenesisPDV.Core.Produtos;
using GenesisPDV.Core.Vendas;
using GenesisPDV.Data.Entidades;
using Microsoft.Data.Sqlite;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Storage;
using Microsoft.Extensions.Logging;

namespace GenesisPDV.Data.Repositorios;

/// <summary>
/// Catálogo da venda lido dos espelhos locais do fluxo <c>catalogo</c> (MD 4.2): resolução do código (PDV 10.2),
/// pesquisa (10.3), fontes de preço da regra 11.3 (loja, promocional, atacado, faixas, mix, embalagens) e a composição
/// do combo com as alternativas vendáveis na loja (10.9.1). Linhas com <c>excluido_em</c> são ignoradas. Para a guarda
/// das variações (F2-B34), o código de uma variação leva a <c>variacao_id</c> no resultado e o pai "Com variações" com
/// variação ativa sai marcado (<see cref="ProdutoVenda.TemVariacoesAtivas"/>); quem recusa é a venda (<c>ServicoVenda</c>).
/// </summary>
public sealed class CatalogoLocal(IDbContextFactory<PdvDbContext> fabrica, ILogger<CatalogoLocal>? log = null) : ICatalogoProdutos
{
    public async Task<IReadOnlyList<ProdutoResolvido>> ResolverAsync(string codigo, CancellationToken ct = default)
    {
        var c = (codigo ?? string.Empty).Trim();
        if (c.Length == 0)
        {
            return [];
        }

        await using var db = await fabrica.CreateDbContextAsync(ct);
        var loja = await LojaAsync(db, ct);
        var barras = await db.ProdutosCodigosBarras.AsNoTracking()
            .Where(b => b.Codigo == c && b.UsaVenda && b.ExcluidoEm == null)
            .OrderBy(b => b.ProdutoId)
            .ToListAsync(ct);
        if (barras.Count > 0)
        {
            var produtos = await MontarAsync(db, barras.Select(b => b.ProdutoId).Distinct().ToList(), loja, ct);
            var siglas = await SiglasAsync(db, barras.Where(b => b.UnidadeId is not null).Select(b => b.UnidadeId!.Value), ct);
            return barras
                .Where(b => produtos.ContainsKey(b.ProdutoId))
                .Select(b => new ProdutoResolvido(
                    produtos[b.ProdutoId],
                    b.Id,
                    b.Fator,
                    b.Preco,
                    b.UnidadeId is { } u ? siglas.GetValueOrDefault(u) : null,
                    b.VariacaoId))
                .ToList();
        }

        var numero = int.TryParse(c, NumberStyles.None, CultureInfo.InvariantCulture, out var n) ? n : (int?)null;
        var minusculo = c.ToLowerInvariant();
        var ids = await db.Produtos.AsNoTracking()
            .Where(p => p.ExcluidoEm == null
                        && ((p.CodigoInterno != null && p.CodigoInterno.ToLower() == minusculo) || (numero != null && p.Codigo == numero)))
            .OrderBy(p => p.Codigo)
            .Select(p => p.Id)
            .ToListAsync(ct);
        var porId = await MontarAsync(db, ids, loja, ct);
        return ids.Where(porId.ContainsKey).Select(id => new ProdutoResolvido(porId[id])).ToList();
    }

    /// <summary>
    /// O produto da etiqueta de balança pelo PLU (PDV 10.6; F3-B21), pelo índice local <c>ix_produtos_balanca_plu</c>: o
    /// vivo (fora do excluído) com <c>balanca_plu</c> igual, qualquer que seja o <c>balanca_tipo</c> (10.10, regra 5). O
    /// PLU é único na nuvem; com mais de um no espelho (dado antigo), vale o de menor código. Nulo = nenhum.
    /// </summary>
    public async Task<ProdutoResolvido?> ResolverPluAsync(int plu, CancellationToken ct = default)
    {
        if (plu <= 0)
        {
            return null;
        }

        await using var db = await fabrica.CreateDbContextAsync(ct);
        var id = await db.Produtos.AsNoTracking()
            .Where(p => p.ExcluidoEm == null && p.BalancaPlu == plu)
            .OrderBy(p => p.Codigo)
            .Select(p => (Guid?)p.Id)
            .FirstOrDefaultAsync(ct);
        if (id is not { } produtoId)
        {
            return null;
        }

        var porId = await MontarAsync(db, [produtoId], await LojaAsync(db, ct), ct);
        return porId.TryGetValue(produtoId, out var produto) ? new ProdutoResolvido(produto) : null;
    }

    /// <summary>
    /// Pesquisa F2 por nome (PDV 10.3): pelo índice FTS5 <c>produtos_busca</c> (<see cref="IndiceBuscaProdutos"/>; F2-B36)
    /// quando ele está pronto; sem ele (banco antes da abertura que o preenche, reconstrução pendente, FTS5 ausente ou
    /// corrompida), a busca em memória da Fase 1, com as mesmas regras. A FTS5 que falha na consulta marca a reconstrução
    /// e a pesquisa segue em memória: o caixa nunca fica sem pesquisa.
    /// </summary>
    public Task<IReadOnlyList<ProdutoPesquisado>> PesquisarAsync(string texto, int limite = 50, CancellationToken ct = default) =>
        PesquisarAsync(texto, null, limite, ct);

    /// <summary>Como a <see cref="PesquisarAsync(string, int, CancellationToken)"/>, só entre <paramref name="somente"/> (o filtro "Promoção", F3-B36).</summary>
    public async Task<IReadOnlyList<ProdutoPesquisado>> PesquisarAsync(
        string texto, IReadOnlyCollection<Guid>? somente, int limite = 50, CancellationToken ct = default)
    {
        var palavras = IndiceBuscaProdutos.Palavras(texto);
        await using var db = await fabrica.CreateDbContextAsync(ct);
        var loja = await LojaAsync(db, ct);
        var ids = await PesquisarNoIndiceAsync(db, palavras, somente, limite, ct) ?? await PesquisarEmMemoriaAsync(db, palavras, somente, limite, ct);
        var porId = await MontarAsync(db, ids, loja, ct);
        var detalhes = await DetalhesAsync(db, ids, ct);
        return ids.Where(porId.ContainsKey).Select(id => porId[id]).Where(p => p.Ativo)
            .Select(p => ComDetalhes(new ProdutoPesquisado(new ProdutoResolvido(p)), detalhes))
            .ToList();
    }

    /// <summary>Os ids pelo índice; nulo = índice indisponível (a busca em memória responde).</summary>
    private async Task<List<Guid>?> PesquisarNoIndiceAsync(
        PdvDbContext db, string[] palavras, IReadOnlyCollection<Guid>? somente, int limite, CancellationToken ct)
    {
        var conexao = (SqliteConnection)db.Database.GetDbConnection();
        await db.Database.OpenConnectionAsync(ct);
        try
        {
            if (!await IndiceBuscaProdutos.ProntoAsync(conexao, null, ct))
            {
                return null;
            }

            return await IndiceBuscaProdutos.PesquisarAsync(conexao, palavras, limite, ct, somente);
        }
        catch (SqliteException e)
        {
            log?.LogWarning(e, "Pesquisa F2: índice FTS5 indisponível ({Erro}); reconstrução marcada, a pesquisa segue em memória", e.Message);
            try
            {
                // Hora da máquina: a marca é só local (quem a lê é a abertura, que reconstrói).
                await IndiceBuscaProdutos.MarcarReconstrucaoAsync(conexao, null, DateTimeOffset.UtcNow, ct);
            }
            catch (SqliteException marca)
            {
                log?.LogWarning(marca, "Pesquisa F2: não foi possível marcar a reconstrução do índice");
            }

            return null;
        }
        finally
        {
            await db.Database.CloseConnectionAsync();
        }
    }

    /// <summary>
    /// A busca da Fase 1A, sem o índice: filtro em memória sobre a projeção (todas as palavras como trechos do mesmo texto
    /// que o índice guarda), por nome.
    /// </summary>
    private static async Task<List<Guid>> PesquisarEmMemoriaAsync(
        PdvDbContext db, string[] palavras, IReadOnlyCollection<Guid>? somente, int limite, CancellationToken ct)
    {
        var candidatos = await db.Produtos.AsNoTracking()
            .Where(p => p.ExcluidoEm == null && p.Ativo)
            .Select(p => new { p.Id, p.Nome, p.CodigoInterno, p.Codigo, p.MarcaId, p.CategoriaPrincipalId })
            .ToListAsync(ct);
        var marcas = await db.Set<MarcaRegistro>().AsNoTracking().Where(m => m.ExcluidoEm == null).ToDictionaryAsync(m => m.Id, m => m.Descricao, ct);
        var categorias = await db.Set<CategoriaRegistro>().AsNoTracking().Where(c => c.ExcluidoEm == null).ToDictionaryAsync(c => c.Id, c => c.Nome, ct);
        var permitidos = somente?.ToHashSet();
        return candidatos
            .Where(p => permitidos?.Contains(p.Id) != false)
            .Where(p =>
            {
                var texto = IndiceBuscaProdutos.Texto(
                    p.Nome,
                    p.CodigoInterno,
                    p.Codigo,
                    p.MarcaId is { } m ? marcas.GetValueOrDefault(m) : null,
                    p.CategoriaPrincipalId is { } c ? categorias.GetValueOrDefault(c) : null);
                return palavras.All(w => texto.Contains(w, StringComparison.Ordinal));
            })
            .OrderBy(p => p.Nome, StringComparer.Ordinal)
            .ThenBy(p => p.Id.ToString("D"), StringComparer.Ordinal)
            .Take(limite)
            .Select(p => p.Id)
            .ToList();
    }

    /// <summary>Os produtos com o promocional do cadastro vigente e menor que o varejo da loja (o destaque da pesquisa F2).</summary>
    public async Task<IReadOnlyList<Guid>> ComPromocionalVigenteAsync(DateTimeOffset agora, CancellationToken ct = default)
    {
        await using var db = await fabrica.CreateDbContextAsync(ct);
        var loja = await LojaAsync(db, ct);
        var linhas = await (
            from p in db.Produtos.AsNoTracking().Where(p => p.ExcluidoEm == null && p.Ativo && p.PrecoPromocional != null)
            from l in db.ProdutosLojas.Where(l => l.ProdutoId == p.Id && l.LojaId == loja && l.ExcluidoEm == null).DefaultIfEmpty()
            select new { p.Id, p.PrecoVenda, p.PrecoPromocional, p.PromocaoInicio, p.PromocaoFim, DaLoja = (decimal?)l!.PrecoVenda }).ToListAsync(ct);
        return linhas
            .Where(p => p.PrecoPromocional < (p.DaLoja ?? p.PrecoVenda)
                        && new TabelaPreco(PrecoPromocional: p.PrecoPromocional, PromocaoInicio: p.PromocaoInicio, PromocaoFim: p.PromocaoFim).PromocaoVigenteEm(agora))
            .Select(p => p.Id)
            .ToList();
    }

    /// <summary>Marca e localização dos produtos, para as colunas da pesquisa (F2-B36).</summary>
    private static async Task<Dictionary<Guid, (string? Marca, string? Localizacao)>> DetalhesAsync(PdvDbContext db, IReadOnlyCollection<Guid> ids, CancellationToken ct)
    {
        if (ids.Count == 0)
        {
            return [];
        }

        var lista = ids.Distinct().ToList();
        var produtos = await db.Produtos.AsNoTracking()
            .Where(p => lista.Contains(p.Id))
            .Select(p => new { p.Id, p.MarcaId, p.Localizacao })
            .ToListAsync(ct);
        var idsMarcas = produtos.Where(p => p.MarcaId != null).Select(p => p.MarcaId!.Value).Distinct().ToList();
        var marcas = idsMarcas.Count == 0
            ? []
            : await db.Set<MarcaRegistro>().AsNoTracking()
                .Where(m => idsMarcas.Contains(m.Id) && m.ExcluidoEm == null)
                .ToDictionaryAsync(m => m.Id, m => m.Descricao, ct);
        return produtos.ToDictionary(
            p => p.Id,
            p => (p.MarcaId is { } m ? marcas.GetValueOrDefault(m) : null, string.IsNullOrWhiteSpace(p.Localizacao) ? null : p.Localizacao.Trim()));
    }

    private static ProdutoPesquisado ComDetalhes(ProdutoPesquisado linha, Dictionary<Guid, (string? Marca, string? Localizacao)> detalhes) =>
        detalhes.TryGetValue(linha.Produto.Id, out var d) ? linha with { Marca = d.Marca, Localizacao = d.Localizacao } : linha;

    public Task<IReadOnlyList<ProdutoPesquisado>> PesquisarCodigoAsync(string digitos, int limite = 50, CancellationToken ct = default) =>
        PesquisarCodigoAsync(digitos, null, limite, ct);

    /// <summary>Como a <see cref="PesquisarCodigoAsync(string, int, CancellationToken)"/>, só entre <paramref name="somente"/>.</summary>
    public async Task<IReadOnlyList<ProdutoPesquisado>> PesquisarCodigoAsync(
        string digitos, IReadOnlyCollection<Guid>? somente, int limite = 50, CancellationToken ct = default)
    {
        var d = (digitos ?? string.Empty).Trim();
        if (d.Length == 0 || !d.All(char.IsAsciiDigit))
        {
            return [];
        }

        await using var db = await fabrica.CreateDbContextAsync(ct);
        var loja = await LojaAsync(db, ct);

        // Só dígitos (sem curinga do LIKE): o filtro "contém" vai ao SQLite; a ordem exato > começa > contém, em memória.
        var produtos = await db.Produtos.AsNoTracking()
            .Where(p => p.ExcluidoEm == null && p.Ativo
                        && ((p.CodigoInterno != null && p.CodigoInterno.Contains(d)) || p.Codigo.ToString().Contains(d)))
            .Select(p => new { p.Id, p.Nome, p.CodigoInterno, p.Codigo })
            .ToListAsync(ct);
        var barras = await db.ProdutosCodigosBarras.AsNoTracking()
            .Where(b => b.ExcluidoEm == null && b.UsaVenda && b.Codigo.Contains(d))
            .Join(db.Produtos.Where(p => p.ExcluidoEm == null && p.Ativo), b => b.ProdutoId, p => p.Id, (b, p) => new { p.Nome, Barra = b })
            .ToListAsync(ct);

        // Uma linha por produto e embalagem: o código de uma embalagem (fator ≠ 1 ou preço próprio, como no bipe) dá a linha
        // dela, que entra como a embalagem; os códigos da unidade, a da unidade. O código de uma variação (F2-B34) também
        // dá a linha dele, para a inclusão saber que é a variação (e a guarda recusar, como no bipe).
        static int Posicao(string codigo, string d) => codigo == d ? 0 : codigo.StartsWith(d, StringComparison.Ordinal) ? 1 : 2;
        static bool LinhaPropria(ProdutoCodigoBarrasRegistro b) => b.Fator != 1m || b.Preco is not null || b.VariacaoId is not null;
        var permitidos = somente?.ToHashSet();
        var achados = produtos
            .SelectMany(p => new[] { p.CodigoInterno, p.Codigo.ToString(CultureInfo.InvariantCulture) }
                .Where(c => c is not null && c.Contains(d, StringComparison.Ordinal))
                .Select(c => (Id: p.Id, p.Nome, Barra: (ProdutoCodigoBarrasRegistro?)null, Posicao: Posicao(c!, d))))
            .Concat(barras.Select(b => (Id: b.Barra.ProdutoId, b.Nome, Barra: LinhaPropria(b.Barra) ? b.Barra : null, Posicao: Posicao(b.Barra.Codigo, d))))
            .Where(a => permitidos?.Contains(a.Id) != false)
            .GroupBy(a => (a.Id, Embalagem: a.Barra?.Id))
            .Select(g => (g.Key.Id, g.First().Nome, g.First().Barra, Posicao: g.Min(a => a.Posicao)))
            .OrderBy(a => a.Posicao)
            .ThenBy(a => a.Nome, StringComparer.Ordinal)
            .ThenBy(a => a.Barra?.Fator ?? 1m)
            .Take(limite)
            .ToList();
        var idsAchados = achados.Select(a => a.Id).Distinct().ToList();
        var porId = await MontarAsync(db, idsAchados, loja, ct);
        var siglas = await SiglasAsync(db, achados.Where(a => a.Barra?.UnidadeId is not null).Select(a => a.Barra!.UnidadeId!.Value), ct);
        var detalhes = await DetalhesAsync(db, idsAchados, ct);
        return achados
            .Where(a => porId.TryGetValue(a.Id, out var p) && p.Ativo)
            .Select(a => a.Barra is { } b
                ? new ProdutoPesquisado(
                    new ProdutoResolvido(porId[a.Id], b.Id, b.Fator, b.Preco, b.UnidadeId is { } u ? siglas.GetValueOrDefault(u) : null, b.VariacaoId),
                    b.Codigo)
                : new ProdutoPesquisado(new ProdutoResolvido(porId[a.Id])))
            .Select(l => ComDetalhes(l, detalhes))
            .ToList();
    }

    /// <summary>
    /// Formas de pagamento que o caixa oferece (Fase 1C, C8b; PDV 16): não excluídas, ativas, de uso no PDV e com vínculo
    /// vivo em <c>formas_pagamento_lojas</c> ("todas" ou a loja do terminal: só esses vínculos descem), na ordem dos botões.
    /// A tela de pagamento (C11a) e o fechamento por forma (C10a) leem daqui.
    /// </summary>
    public async Task<IReadOnlyList<FormaPagamentoRegistro>> FormasPagamentoAsync(CancellationToken ct = default)
    {
        await using var db = await fabrica.CreateDbContextAsync(ct);
        return await db.FormasPagamento.AsNoTracking()
            .Where(f => f.ExcluidoEm == null && f.Ativa && f.UsaPdv
                        && db.FormasPagamentoLojas.Any(l => l.FormaPagamentoId == f.Id && l.ExcluidoEm == null))
            .OrderBy(f => f.Ordem)
            .ThenBy(f => f.Descricao)
            .ToListAsync(ct);
    }

    /// <summary>
    /// Uma forma do tipo Dinheiro do espelho, mesmo inativa, excluída ou sem vínculo com a loja (as vivas primeiro): o
    /// fechamento (21.2) sempre conta a gaveta, e a forma desativada no meio do turno não pode prender a sessão. A nuvem
    /// tem a linha (só desce o que já valeu na loja), então a FK de <c>fechamentos_caixa_formas</c> fecha.
    /// </summary>
    public async Task<FormaPagamentoRegistro?> FormaDinheiroDoEspelhoAsync(CancellationToken ct = default)
    {
        await using var db = await fabrica.CreateDbContextAsync(ct);
        return await db.FormasPagamento.AsNoTracking()
            .Where(f => f.TipoForma == "dinheiro")
            .OrderBy(f => f.ExcluidoEm != null)
            .ThenBy(f => !f.Ativa)
            .ThenBy(f => f.Ordem)
            .ThenBy(f => f.Descricao)
            .FirstOrDefaultAsync(ct);
    }

    /// <summary>
    /// Cascos vazios para a devolução avulsa (F11 › V, PDV 10.12; Fase 1C, C10b): produtos do tipo <c>vasilhame</c>
    /// ativos e não excluídos, por nome (O14 do dono: casco genérico por tamanho, serve para todas as marcas).
    /// </summary>
    public async Task<IReadOnlyList<ProdutoRegistro>> VasilhamesAsync(CancellationToken ct = default)
    {
        await using var db = await fabrica.CreateDbContextAsync(ct);
        return await db.Produtos.AsNoTracking()
            .Where(p => p.ExcluidoEm == null && p.Ativo && p.Tipo == "vasilhame")
            .OrderBy(p => p.Nome)
            .ToListAsync(ct);
    }

    /// <summary>
    /// Os lotes que o caixa vê (PDV 10.8, 27.3; 10.10, regra 8; MD 3.6.9; Fase 3, F3-B20): <c>produtos_lotes</c> vivos e
    /// ativos, sem variação, com <c>estoque_id</c> nulo ou igual ao estoque da loja do terminal, e o saldo de cada um
    /// no estoque da loja (soma das linhas de <c>saldos_lote</c> dos tipos vendáveis, como o saldo estimado; 0 sem
    /// linha), com a descrição do produto. Sem o produto, todos (o <c>Alt+V</c>). A regra da lista (o sem estoque zerado
    /// fica fora) e a ordem são do <see cref="RegrasLote.DaLista"/>, que recebe o <see cref="LotesDaLoja.EstoqueId"/>.
    /// Sem loja ou sem estoque (a demonstração), vazio.
    /// </summary>
    public async Task<LotesDaLoja> LotesAsync(Guid? produtoId = null, CancellationToken ct = default)
    {
        await using var db = await fabrica.CreateDbContextAsync(ct);
        var lojaId = await LojaAsync(db, ct);
        var estoqueId = await db.Lojas.AsNoTracking().Where(l => l.Id == lojaId && l.ExcluidoEm == null).Select(l => (Guid?)l.EstoqueId)
            .FirstOrDefaultAsync(ct);
        if (estoqueId is not { } estoque)
        {
            return new LotesDaLoja(null, []);
        }

        var lotes = await db.Set<ProdutoLoteRegistro>().AsNoTracking()
            .Where(l => l.ExcluidoEm == null && l.Ativo && l.VariacaoId == null && (l.EstoqueId == null || l.EstoqueId == estoque)
                        && (produtoId == null || l.ProdutoId == produtoId))
            .ToListAsync(ct);
        if (lotes.Count == 0)
        {
            return new LotesDaLoja(estoque, []);
        }

        var ids = lotes.Select(l => l.Id).ToList();
        var naoVendaveis = db.Set<TipoEstoqueRegistro>().Where(t => !t.Vendavel && t.ExcluidoEm == null).Select(t => t.Id);
        var saldos = (await db.Set<SaldoLoteRegistro>().AsNoTracking()
                .Where(s => s.EstoqueId == estoque && s.VariacaoId == null && s.ExcluidoEm == null && ids.Contains(s.LoteId)
                            && !naoVendaveis.Contains(s.TipoEstoqueId))
                .Select(s => new { s.LoteId, s.Quantidade })
                .ToListAsync(ct))
            .GroupBy(s => s.LoteId)
            .ToDictionary(g => g.Key, g => g.Sum(s => s.Quantidade));
        var produtos = lotes.Select(l => l.ProdutoId).Distinct().ToList();
        var nomes = await db.Produtos.AsNoTracking().Where(p => produtos.Contains(p.Id) && p.ExcluidoEm == null)
            .Select(p => new { p.Id, p.Nome })
            .ToDictionaryAsync(p => p.Id, p => p.Nome, ct);
        return new LotesDaLoja(
            estoque,
            lotes.Where(l => nomes.ContainsKey(l.ProdutoId))
                .Select(l => new LoteCaixa(l.Id, l.ProdutoId, l.Lote, l.Validade, l.EstoqueId, saldos.GetValueOrDefault(l.Id), nomes[l.ProdutoId]))
                .ToList());
    }

    public async Task<ProdutoVenda?> ObterAsync(Guid produtoId, CancellationToken ct = default)
    {
        await using var db = await fabrica.CreateDbContextAsync(ct);
        var porId = await MontarAsync(db, [produtoId], await LojaAsync(db, ct), ct);
        return porId.GetValueOrDefault(produtoId);
    }

    /// <summary>
    /// Os campos calculados da foto do produto no espelho (<c>foto_url</c>, <c>foto_sha256</c>; SYNC 6.12; F2-B45), para o
    /// painel do item (Fase 3, F3-B24). Fora do <see cref="ProdutoVenda"/> (e do snapshot da venda): a foto é sempre a do
    /// cadastro atual. Nulos sem foto ou sem o produto.
    /// </summary>
    public async Task<FotoProduto> FotoProdutoAsync(Guid produtoId, CancellationToken ct = default)
    {
        await using var db = await fabrica.CreateDbContextAsync(ct);
        var foto = await db.Produtos.AsNoTracking()
            .Where(p => p.Id == produtoId && p.ExcluidoEm == null)
            .Select(p => new FotoProduto(p.FotoUrl, p.FotoSha256))
            .FirstOrDefaultAsync(ct);
        return foto ?? new FotoProduto(null, null);
    }

    /// <summary>Vários produtos de uma vez (venda recuperada após queda).</summary>
    public async Task<IReadOnlyList<ProdutoVenda>> ObterVariosAsync(IEnumerable<Guid> produtoIds, CancellationToken ct = default)
    {
        await using var db = await fabrica.CreateDbContextAsync(ct);
        var porId = await MontarAsync(db, produtoIds.Distinct().ToList(), await LojaAsync(db, ct), ct);
        return porId.Values.ToList();
    }

    public async Task<ComboResolvido?> ObterComboAsync(Guid kitId, CancellationToken ct = default)
    {
        await using var db = await fabrica.CreateDbContextAsync(ct);
        var loja = await LojaAsync(db, ct);
        var posicoes = await db.ProdutosComponentes.AsNoTracking()
            .Where(c => c.ProdutoId == kitId && c.Tipo == "kit" && c.ExcluidoEm == null)
            .OrderBy(c => c.Ordem)
            .ToListAsync(ct);
        var idsPosicoes = posicoes.Select(p => p.Id).ToList();
        var alternativas = await db.ProdutosComponentesAlternativas.AsNoTracking()
            .Where(a => idsPosicoes.Contains(a.ComponenteId) && a.Ativo && a.ExcluidoEm == null)
            .OrderBy(a => a.Ordem)
            .ToListAsync(ct);
        var ids = posicoes.Select(p => p.ComponenteId).Concat(alternativas.Select(a => a.ProdutoId)).Append(kitId).Distinct().ToList();
        var produtos = await MontarAsync(db, ids, loja, ct);
        if (!produtos.TryGetValue(kitId, out var kit))
        {
            return null;
        }

        var lista = new List<PosicaoCombo>();
        foreach (var posicao in posicoes.OrderBy(p => p.Ordem).ThenBy(p => p.Id))
        {
            if (!produtos.TryGetValue(posicao.ComponenteId, out var padrao))
            {
                // Componente padrão ausente do espelho: a posição não tem como ser vendida.
                padrao = new ProdutoVenda(posicao.ComponenteId, null, null, "(componente não sincronizado)", "UN", 0m, Ativo: false);
            }

            var opcoes = new List<OpcaoCombo> { Opcao(null, padrao, 0m) };
            if (posicao.PermiteSubstituicao)
            {
                foreach (var alternativa in alternativas.Where(a => a.ComponenteId == posicao.Id))
                {
                    // Alternativa inativa na loja não aparece (10.9.1).
                    if (produtos.TryGetValue(alternativa.ProdutoId, out var produto) && produto.Ativo && produto.Vendavel && !produto.EhKit)
                    {
                        opcoes.Add(Opcao(alternativa.Id, produto, alternativa.Acrescimo));
                    }
                }
            }

            lista.Add(new PosicaoCombo(posicao.Id, posicao.RotuloPosicao ?? padrao.Descricao, posicao.Quantidade, posicao.Ordem, opcoes));
        }

        return new ComboResolvido(kit, lista);
    }

    /// <summary>
    /// Opção da posição: disponível com as mesmas regras de <c>Venda.AdicionarCombo</c> (ativa, vendável, preço ≥ 0;
    /// retornável e produzido não entram em combo na Fase 1, decisão 23), para a tela nunca oferecer o que a venda recusa.
    /// </summary>
    private static OpcaoCombo Opcao(Guid? alternativaId, ProdutoVenda produto, decimal acrescimo)
    {
        var proibido = Venda.MotivoComponenteProibido(produto);
        var disponivel = produto.Ativo && produto.Vendavel && produto.PrecoBase >= 0m && proibido is null;
        var motivo = disponivel ? null : proibido is null ? "indisponível" : produto.VasilhameProdutoId is not null ? "retornável" : "produzido";
        return new OpcaoCombo(alternativaId, produto, acrescimo, disponivel, motivo);
    }

    /// <summary>Monta os produtos com as fontes de preço da loja do terminal (MD 6.2 já filtra as linhas de outras lojas).</summary>
    private static async Task<Dictionary<Guid, ProdutoVenda>> MontarAsync(PdvDbContext db, IReadOnlyList<Guid> ids, Guid? loja, CancellationToken ct)
    {
        if (ids.Count == 0)
        {
            return [];
        }

        var produtos = await db.Produtos.AsNoTracking().Where(p => ids.Contains(p.Id) && p.ExcluidoEm == null).ToListAsync(ct);
        var porLoja = await db.ProdutosLojas.AsNoTracking()
            .Where(l => ids.Contains(l.ProdutoId) && l.LojaId == loja && l.ExcluidoEm == null)
            .ToListAsync(ct);
        var faixas = await db.ProdutosPrecosQuantidade.AsNoTracking()
            .Where(f => ids.Contains(f.ProdutoId) && f.VariacaoId == null && (f.LojaId == null || f.LojaId == loja) && f.ExcluidoEm == null)
            .ToListAsync(ct);
        var embalagens = await db.ProdutosCodigosBarras.AsNoTracking()
            .Where(b => ids.Contains(b.ProdutoId) && b.UsaVenda && b.ExcluidoEm == null)
            .ToListAsync(ct);
        var idsGrupos = produtos.Where(p => p.GrupoPrecoQuantidadeId != null).Select(p => p.GrupoPrecoQuantidadeId!.Value).Distinct().ToList();
        var grupos = await db.GruposPrecoQuantidade.AsNoTracking()
            .Where(g => idsGrupos.Contains(g.Id) && g.ExcluidoEm == null)
            .ToListAsync(ct);
        var faixasGrupo = await db.GruposPrecoQuantidadeFaixas.AsNoTracking()
            .Where(f => idsGrupos.Contains(f.GrupoId) && (f.LojaId == null || f.LojaId == loja) && f.ExcluidoEm == null)
            .ToListAsync(ct);
        var siglas = await SiglasAsync(
            db, produtos.Select(p => p.UnidadeId).Concat(embalagens.Where(b => b.UnidadeId != null).Select(b => b.UnidadeId!.Value)), ct);
        // F2-B34: os pais "Com variações" com variação ativa (o legado sem grade, ou só com inativas, vende como simples).
        var idsComVariacoes = produtos.Where(p => p.Tipo == TipoProduto.ComVariacoes).Select(p => p.Id).ToList();
        var comVariacaoAtiva = idsComVariacoes.Count == 0
            ? []
            : (await db.Set<ProdutoVariacaoRegistro>().AsNoTracking()
                .Where(v => idsComVariacoes.Contains(v.ProdutoId) && v.Ativo && v.ExcluidoEm == null)
                .Select(v => v.ProdutoId)
                .Distinct()
                .ToListAsync(ct)).ToHashSet();
        // Ficha técnica do produzido (D17 do dono; PDV 10.9.2): a venda baixa os insumos, com a perda.
        var idsProduzidos = produtos.Where(p => p.Tipo == TipoProduto.Produzido).Select(p => p.Id).ToList();
        var fichas = idsProduzidos.Count == 0
            ? []
            : await db.ProdutosComponentes.AsNoTracking()
                .Where(c => idsProduzidos.Contains(c.ProdutoId) && c.Tipo == "ficha_tecnica" && c.ExcluidoEm == null)
                .OrderBy(c => c.Ordem)
                .ToListAsync(ct);

        // PDV 11.4 (F3-B36): a principal e as demais categorias do produto, com as acima delas, para a promoção por categoria.
        var vinculos = (await db.Set<ProdutoCategoriaRegistro>().AsNoTracking()
                .Where(c => ids.Contains(c.ProdutoId) && c.ExcluidoEm == null)
                .Select(c => new { c.ProdutoId, c.CategoriaId })
                .ToListAsync(ct))
            .ToLookup(c => c.ProdutoId, c => c.CategoriaId);
        var acima = await CategoriasAcimaAsync(
            db,
            produtos.Where(p => p.CategoriaPrincipalId != null).Select(p => p.CategoriaPrincipalId!.Value).Concat(vinculos.SelectMany(v => v)).ToHashSet(),
            ct);

        var complementos = await ComplementosAsync(db, produtos.Where(p => p.Tipo == TipoProduto.ComComplementos).Select(p => p.Id).ToList(), ct);

        var gruposPorId = grupos.ToDictionary(
            g => g.Id,
            g => new GrupoPrecoQuantidade(
                g.Id,
                g.Nome,
                g.ModoPreco == "grupo" ? ModoPrecoGrupo.Grupo : ModoPrecoGrupo.Produto,
                g.Ativo,
                faixasGrupo.Where(f => f.GrupoId == g.Id).Select(f => new FaixaPreco(f.QuantidadeInicial, f.QuantidadeFinal, f.Preco, f.LojaId)).ToList()));

        var resultado = new Dictionary<Guid, ProdutoVenda>();
        foreach (var p in produtos)
        {
            var pl = porLoja.FirstOrDefault(l => l.ProdutoId == p.Id);
            var codigos = embalagens.Where(b => b.ProdutoId == p.Id).ToList();
            var tabela = new TabelaPreco(
                PrecoVendaLoja: pl?.PrecoVenda,
                PrecoPromocional: p.PrecoPromocional,
                PromocaoInicio: p.PromocaoInicio,
                PromocaoFim: p.PromocaoFim,
                PrecoAtacado: p.PrecoAtacado,
                QtdMinimaAtacado: p.QtdMinimaAtacado,
                Faixas: faixas.Where(f => f.ProdutoId == p.Id).Select(f => new FaixaPreco(f.QuantidadeInicial, f.QuantidadeFinal, f.Preco, f.LojaId)).ToList(),
                Grupo: p.GrupoPrecoQuantidadeId is { } g ? gruposPorId.GetValueOrDefault(g) : null,
                Embalagens: codigos
                    .Where(b => b.Fator != 1m || b.Preco != null)
                    .Select(b => new EmbalagemPreco(b.Id, b.Fator, b.Preco, b.UnidadeId is { } u ? siglas.GetValueOrDefault(u) : null))
                    .ToList(),
                // Gelada da loja e preço parcelado (PDV 11.1, 11.4; F3-B18): o Alt+G e o pagamento em parcelas.
                AcrescimoGelada: pl?.AcrescimoGelada,
                PrecoParcelado: p.PrecoParcelado);
            resultado[p.Id] = new ProdutoVenda(
                p.Id,
                p.Codigo,
                p.CodigoInterno,
                p.Nome,
                siglas.GetValueOrDefault(p.UnidadeId) ?? "UN",
                p.PrecoVenda,
                Ativo: p.Ativo && (pl?.AtivoNaLoja ?? true),
                Vendavel: p.Tipo != TipoProduto.MateriaPrima && !p.Insumo)
            {
                Tipo = p.Tipo,
                PermiteFracao = p.PermiteFracao,
                Precos = tabela,
                VasilhameProdutoId = p.VasilhameProdutoId,
                VasilhameQuantidade = p.VasilhameQuantidade,
                CodigoPrincipal = codigos.Where(b => b.Fator == 1m).OrderByDescending(b => b.Principal).Select(b => b.Codigo).FirstOrDefault()
                                  ?? p.CodigoInterno,
                ControlaEstoque = p.ControlaEstoque,
                IdadeMinima = p.IdadeMinima,
                TemVariacoesAtivas = comVariacaoAtiva.Contains(p.Id),
                // PDV 10.4 (F3-B16): o caixa pede o preço (e, no genérico, a descrição) na inclusão.
                SolicitaPreco = p.SolicitaPrecoPdv,
                Generico = p.Generico,
                // PDV 10.8 (F3-B20): a inclusão abre a lista dos lotes da loja (com o recurso da onda R3).
                SolicitaLote = p.SolicitaLotePdv,
                // PDV 10.6, 10.7 (F3-B21): a etiqueta pelo PLU e o peso digitado do pesável (com o recurso da onda R3).
                BalancaTipo = p.BalancaTipo,
                BalancaPlu = p.BalancaPlu,
                FichaTecnica = p.Tipo == TipoProduto.Produzido
                    ? fichas.Where(c => c.ProdutoId == p.Id)
                        .Select(c => new ComponenteFicha(c.ComponenteId, c.ComponenteVariacaoId, c.Quantidade, c.PerdaPct)).ToList()
                    : null,
                Categorias = vinculos[p.Id].Concat(p.CategoriaPrincipalId is { } principal ? [principal] : [])
                    .SelectMany(c => acima.GetValueOrDefault(c) ?? []).Distinct().Order().ToList(),
                GruposComplementos = p.Tipo == TipoProduto.ComComplementos ? complementos.GetValueOrDefault(p.Id) ?? [] : null,
            };
        }

        return resultado;
    }

    /// <summary>
    /// Complementos do <c>com_complementos</c> (MD 3.6.8; PDV 10.2; F3-B15): os grupos vivos com as opções ativas, na
    /// <c>ordem</c> do cadastro; o grupo sem opção ativa fica de fora. A opção vinculada leva o nome do vinculado quando não
    /// tem descrição própria, e a ficha dele quando é <c>produzido</c> (a baixa dos insumos que o caixa calcula, D17); a
    /// vinculada a um produto que o espelho não tem (excluído) e sem descrição não aparece.
    /// </summary>
    private static async Task<Dictionary<Guid, List<GrupoComplementos>>> ComplementosAsync(PdvDbContext db, List<Guid> ids, CancellationToken ct)
    {
        if (ids.Count == 0)
        {
            return [];
        }

        var grupos = await db.Set<ProdutoGrupoComplementosRegistro>().AsNoTracking()
            .Where(g => ids.Contains(g.ProdutoId) && g.ExcluidoEm == null)
            .ToListAsync(ct);
        var idsGrupos = grupos.Select(g => g.Id).ToList();
        var opcoes = idsGrupos.Count == 0
            ? []
            : await db.Set<ProdutoComplementoRegistro>().AsNoTracking()
                .Where(o => idsGrupos.Contains(o.GrupoId) && o.Ativo && o.ExcluidoEm == null)
                .ToListAsync(ct);
        var idsVinculados = opcoes.Where(o => o.ProdutoId != null).Select(o => o.ProdutoId!.Value).Distinct().ToList();
        var vinculados = idsVinculados.Count == 0
            ? []
            : await db.Produtos.AsNoTracking()
                .Where(p => idsVinculados.Contains(p.Id) && p.ExcluidoEm == null)
                .Select(p => new { p.Id, p.Nome, p.Tipo, p.ControlaEstoque })
                .ToDictionaryAsync(p => p.Id, ct);
        var idsProduzidos = vinculados.Values.Where(v => v.Tipo == TipoProduto.Produzido).Select(v => v.Id).ToList();
        var fichas = idsProduzidos.Count == 0
            ? []
            : await db.ProdutosComponentes.AsNoTracking()
                .Where(c => idsProduzidos.Contains(c.ProdutoId) && c.Tipo == "ficha_tecnica" && c.ExcluidoEm == null)
                .OrderBy(c => c.Ordem)
                .ToListAsync(ct);

        OpcaoComplemento? Opcao(ProdutoComplementoRegistro o)
        {
            var vinculado = o.ProdutoId is { } pid ? vinculados.GetValueOrDefault(pid) : null;
            var descricao = string.IsNullOrWhiteSpace(o.Descricao) ? vinculado?.Nome : o.Descricao;
            if (string.IsNullOrWhiteSpace(descricao))
            {
                return null;
            }

            return new OpcaoComplemento(o.Id, descricao.Trim(), o.PrecoAdicional, o.ProdutoId, o.BaixaEstoque, o.QuantidadeBaixa, o.Ordem)
            {
                VinculadoComSaldo = vinculado is { ControlaEstoque: true }
                                    && vinculado.Tipo is not (TipoProduto.Kit or TipoProduto.Produzido or TipoProduto.Servico),
                FichaVinculado = vinculado?.Tipo == TipoProduto.Produzido
                    ? fichas.Where(c => c.ProdutoId == vinculado.Id)
                        .Select(c => new ComponenteFicha(c.ComponenteId, c.ComponenteVariacaoId, c.Quantidade, c.PerdaPct)).ToList()
                    : null,
            };
        }

        return grupos
            .Select(g => (g.ProdutoId, Grupo: new GrupoComplementos(
                g.Id, g.Nome, g.Minimo, g.Maximo, g.Obrigatorio, g.Ordem,
                opcoes.Where(o => o.GrupoId == g.Id).OrderBy(o => o.Ordem).ThenBy(o => o.Id)
                    .Select(Opcao).OfType<OpcaoComplemento>().ToList())))
            .Where(x => x.Grupo.Opcoes.Count > 0)
            .GroupBy(x => x.ProdutoId)
            .ToDictionary(
                x => x.Key,
                x => x.Select(y => y.Grupo).OrderBy(g => g.Ordem).ThenBy(g => g.Nome, StringComparer.Ordinal).ToList());
    }

    /// <summary>
    /// Cada uma das categorias vivas de <paramref name="ids"/> (nulo = todas) com ela e as acima dela (o <c>caminho</c>, MD
    /// 3.6.2), sem as excluídas: a mesma regra do <c>GET /promocoes/do-produto</c> do ERP.
    /// </summary>
    internal static async Task<Dictionary<Guid, HashSet<Guid>>> CategoriasAcimaAsync(PdvDbContext db, IReadOnlyCollection<Guid>? ids, CancellationToken ct)
    {
        if (ids is { Count: 0 })
        {
            return [];
        }

        var vivas = db.Set<CategoriaRegistro>().AsNoTracking().Where(c => c.ExcluidoEm == null);
        var caminhos = (await (ids is null ? vivas : vivas.Where(c => ids.Contains(c.Id))).Select(c => new { c.Id, c.Caminho }).ToListAsync(ct))
            .ToDictionary(c => c.Id, c => LinhaPromocao.CategoriasDosCaminhos([c.Caminho]).Append(c.Id).ToHashSet());
        var citadas = caminhos.Values.SelectMany(c => c).ToHashSet();
        var idsVivos = (await vivas.Where(c => citadas.Contains(c.Id)).Select(c => c.Id).ToListAsync(ct)).ToHashSet();
        foreach (var acima in caminhos.Values)
        {
            acima.IntersectWith(idsVivos);
        }

        return caminhos;
    }

    private static async Task<Dictionary<Guid, string>> SiglasAsync(PdvDbContext db, IEnumerable<Guid> ids, CancellationToken ct)
    {
        var lista = ids.Distinct().ToList();
        return lista.Count == 0
            ? []
            : await db.UnidadesMedida.AsNoTracking().Where(u => lista.Contains(u.Id)).ToDictionaryAsync(u => u.Id, u => u.Sigla, ct);
    }

    private static async Task<Guid?> LojaAsync(PdvDbContext db, CancellationToken ct) =>
        await db.IdentidadeTerminal.AsNoTracking().Select(i => (Guid?)i.LojaId).FirstOrDefaultAsync(ct);
}

/// <summary>
/// Os lotes que o caixa vê e o estoque da loja do terminal (PDV 10.8, 27.3; F3-B20): o <see cref="EstoqueId"/> decide a
/// lista (<see cref="RegrasLote.DaLista"/>) e o desempate do lote digitado (<see cref="RegrasLote.EscolherPeloTexto"/>).
/// </summary>
public sealed record LotesDaLoja(Guid? EstoqueId, IReadOnlyList<LoteCaixa> Lotes);

/// <summary>
/// Grava linhas de espelho já tipadas (upsert por <c>id</c>, MD 4.2): carga de demonstração e testes. O pull real passa
/// pelo <c>AplicadorPull</c> (SQL em lote gerado do Esquema.g.cs), com a mesma regra de versão e o mesmo recálculo do
/// índice da pesquisa (<see cref="IndiceBuscaProdutos"/>).
/// </summary>
public sealed class RepositorioEspelhos(IDbContextFactory<PdvDbContext> fabrica)
{
    /// <summary>
    /// Upsert por id numa transação própria; só substitui quando a versão recebida é maior (ou a linha não existe). Como no
    /// <c>AplicadorPull</c>, a linha substituída deixa de ser <c>criado_localmente</c> (MD 4.2: a versão da nuvem chegou),
    /// e o texto do índice da pesquisa dos produtos, marcas e categorias gravados é recalculado no mesmo commit.
    /// </summary>
    public async Task<int> GravarAsync(IEnumerable<LinhaEspelho> linhas, CancellationToken ct = default)
    {
        ArgumentNullException.ThrowIfNull(linhas);
        await using var db = await fabrica.CreateDbContextAsync(ct);
        await using var tx = await db.Database.BeginTransactionAsync(ct);
        var gravadas = 0;
        var lista = linhas.ToList();
        foreach (var linha in lista)
        {
            var existente = (LinhaEspelho?)await db.FindAsync(linha.GetType(), [linha.Id], ct);
            if (existente is null)
            {
                db.Add(linha);
                gravadas++;
            }
            else if (linha.Versao > existente.Versao)
            {
                db.Entry(existente).CurrentValues.SetValues(linha);
                existente.CriadoLocalmente = false;
                gravadas++;
            }
        }

        await db.SaveChangesAsync(ct);
        static List<string> Ids<T>(List<LinhaEspelho> linhas) => linhas.Where(l => l is T).Select(l => l.Id.ToString("D")).ToList();
        await IndiceBuscaProdutos.AtualizarAsync(
            (SqliteConnection)db.Database.GetDbConnection(),
            (SqliteTransaction)tx.GetDbTransaction(),
            Ids<ProdutoRegistro>(lista),
            Ids<MarcaRegistro>(lista),
            Ids<CategoriaRegistro>(lista),
            DateTimeOffset.UtcNow,
            ct);
        await tx.CommitAsync(ct);
        return gravadas;
    }

    public async Task<bool> CatalogoVazioAsync(CancellationToken ct = default)
    {
        await using var db = await fabrica.CreateDbContextAsync(ct);
        return !await db.Produtos.AnyAsync(ct);
    }
}

/// <summary>A foto do produto no espelho (SYNC 6.12): o caminho estável da variante <c>pdv_256</c> e o sha256 dela.</summary>
public sealed record FotoProduto(string? Url, string? Sha256)
{
    public bool Tem => !string.IsNullOrEmpty(Url) && !string.IsNullOrEmpty(Sha256);
}
