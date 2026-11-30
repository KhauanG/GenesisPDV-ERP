using GenesisPDV.Core.Produtos;
using GenesisPDV.Core.Vendas;
using GenesisPDV.Data.Entidades;
using GenesisPDV.Data.Repositorios;

namespace GenesisPDV.Data.Tests;

/// <summary>
/// Lote no caixa (PDV 10.8, 27.3; 10.10, regra 8; MD 3.6.9; Fase 3, F3-B20), lado do banco: o catálogo traz os lotes vivos
/// e ativos sem variação do estoque da loja ou sem estoque, com o saldo do <c>saldos_lote</c> no estoque da loja (só os
/// tipos vendáveis), e o "Solicita Lote PDV" do produto; a venda grava o lote no item e volta com ele depois de uma queda.
/// Massa inventada da 10.10 (IOGURTE NATURAL e REQUEIJÃO).
/// </summary>
public class LotesDadosTests
{
    private static readonly Guid Loja = Guid.Parse("019a0005-0000-7000-8000-000000000001");
    private static readonly Guid Estoque = Guid.CreateVersion7();
    private static readonly Guid OutroEstoque = Guid.CreateVersion7();
    private static readonly Guid Vendavel = Guid.CreateVersion7();
    private static readonly Guid Avaria = Guid.CreateVersion7();
    private static readonly Guid Un = Guid.CreateVersion7();
    private static readonly Guid Iogurte = Guid.CreateVersion7();
    private static readonly Guid Requeijao = Guid.CreateVersion7();

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static async Task<(BancoTemporario Banco, CatalogoLocal Catalogo, Dictionary<string, Guid> Lotes)> CriarAsync()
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
        var ids = new Dictionary<string, Guid>();
        ProdutoLoteRegistro Lote(string codigo, Guid produto, DateOnly? validade, Guid? estoque, bool ativo = true, Guid? variacao = null,
            bool excluido = false)
        {
            var id = Guid.CreateVersion7();
            ids[codigo] = id;
            return new ProdutoLoteRegistro
            {
                Id = id,
                ProdutoId = produto,
                Lote = codigo,
                Validade = validade,
                EstoqueId = estoque,
                Ativo = ativo,
                VariacaoId = variacao,
                ExcluidoEm = excluido ? DateTimeOffset.UnixEpoch : null,
            };
        }

        LinhaEspelho[] linhas =
        [
            new UnidadeMedidaRegistro { Id = Un, Sigla = "UN", Descricao = "Unidade" },
            new LojaRegistro { Id = Loja, Codigo = 1, Nome = "Loja 1", EstoqueId = Estoque },
            new TipoEstoqueRegistro { Id = Vendavel, Nome = "Disponível", Vendavel = true, Padrao = true, Ativo = true },
            new TipoEstoqueRegistro { Id = Avaria, Nome = "Avaria", Vendavel = false, Ativo = true },
            new ProdutoRegistro
            {
                Id = Iogurte, Codigo = 100, CodigoInterno = "0100", Nome = "IOGURTE NATURAL 170G", UnidadeId = Un, PrecoVenda = 3.50m,
                SolicitaLotePdv = true,
            },
            new ProdutoRegistro { Id = Requeijao, Codigo = 101, CodigoInterno = "0101", Nome = "REQUEIJÃO 200G", UnidadeId = Un, PrecoVenda = 8.90m },
            Lote("L-A", Iogurte, new DateOnly(2026, 11, 25), null),
            Lote("L-F", Iogurte, new DateOnly(2026, 11, 30), null),
            Lote("L-B", Iogurte, new DateOnly(2026, 12, 5), null),
            Lote("L-C", Iogurte, new DateOnly(2026, 12, 20), Estoque),
            Lote("L-D", Iogurte, null, null),
            Lote("L-E", Iogurte, new DateOnly(2026, 12, 1), OutroEstoque),
            Lote("L-G", Iogurte, new DateOnly(2026, 12, 2), null),
            Lote("L-INATIVO", Iogurte, new DateOnly(2026, 12, 2), Estoque, ativo: false),
            Lote("L-EXCLUIDO", Iogurte, new DateOnly(2026, 12, 2), Estoque, excluido: true),
            Lote("L-VARIACAO", Iogurte, new DateOnly(2026, 12, 2), Estoque, variacao: Guid.CreateVersion7()),
            Lote("L-H", Requeijao, new DateOnly(2026, 11, 20), null),
            Lote("L-I", Requeijao, new DateOnly(2026, 12, 3), null),
        ];
        foreach (var linha in linhas)
        {
            linha.CriadoEm = linha.AtualizadoEm = agora;
            linha.Versao = 1;
        }

        await new RepositorioEspelhos(banco.Fabrica).GravarAsync(linhas, Ct);
        await using (var db = banco.Fabrica.CreateDbContext())
        {
            SaldoLoteRegistro Saldo(string lote, Guid produto, decimal quantidade, Guid? estoque = null, Guid? tipo = null) => new()
            {
                Id = Guid.CreateVersion7(),
                EstoqueId = estoque ?? Estoque,
                ProdutoId = produto,
                LoteId = ids[lote],
                TipoEstoqueId = tipo ?? Vendavel,
                Quantidade = quantidade,
                Versao = 1,
                CriadoEm = agora,
                AtualizadoEm = agora,
            };
            db.Set<SaldoLoteRegistro>().AddRange(
                Saldo("L-A", Iogurte, 4m),
                Saldo("L-F", Iogurte, 3m),
                Saldo("L-B", Iogurte, 2m),
                Saldo("L-B", Iogurte, 7m, tipo: Avaria),
                Saldo("L-D", Iogurte, 6m),
                Saldo("L-G", Iogurte, 0m),
                Saldo("L-G", Iogurte, 9m, estoque: OutroEstoque),
                Saldo("L-H", Requeijao, 0m),
                Saldo("L-I", Requeijao, 5m));
            await db.SaveChangesAsync(Ct);
        }

        return (banco, new CatalogoLocal(banco.Fabrica), ids);
    }

    [Fact]
    public async Task Os_lotes_da_lista_sao_os_da_regra_8_com_o_saldo_vendavel_do_estoque_da_loja()
    {
        var (banco, catalogo, _) = await CriarAsync();
        using var _b = banco;

        var doIogurte = await catalogo.LotesAsync(Iogurte, Ct);

        Assert.Equal(Estoque, doIogurte.EstoqueId);
        // O inativo, o excluído e o de variação não vêm; o L-E (outro estoque) também não.
        Assert.Equal(["L-A", "L-B", "L-C", "L-D", "L-F", "L-G"], doIogurte.Lotes.Select(l => l.Codigo).Order(StringComparer.Ordinal));
        var lista = RegrasLote.DaLista(doIogurte.Lotes, Estoque);
        Assert.Equal(["L-A", "L-F", "L-B", "L-C", "L-D"], lista.Select(l => l.Codigo));
        // O saldo é só o do tipo vendável no estoque da loja (o L-B tem 7 na avaria; o L-G, 9 no outro estoque).
        Assert.Equal([4m, 3m, 2m, 0m, 6m], lista.Select(l => l.Saldo));
        Assert.All(lista, l => Assert.Equal("IOGURTE NATURAL 170G", l.Descricao));

        // Sem o produto (o Alt+V): os de todos os produtos.
        var todos = RegrasLote.DaLista((await catalogo.LotesAsync(null, Ct)).Lotes, Estoque);
        Assert.Equal(["L-A", "L-F", "L-I", "L-B", "L-C", "L-D"], todos.Select(l => l.Codigo));
    }

    [Fact]
    public async Task O_produto_traz_o_solicita_lote_e_a_venda_volta_com_o_lote_do_item()
    {
        var (banco, catalogo, ids) = await CriarAsync();
        using var _b = banco;
        // A hora da venda é fixa (30/11/2026, 12h em São Paulo), como as validades da massa: com o relógio de verdade, o
        // L-C (20/12/2026) passaria a vencido em 21/12 e a inclusão sem a liberação seria recusada (10.10, regra 10).
        var agora = new DateTimeOffset(2026, 11, 30, 15, 0, 0, TimeSpan.Zero);
        var repo = new RepositorioVendas(banco.Fabrica, banco.Relogio);
        var contexto = new ContextoVenda(Guid.CreateVersion7(), Loja, 1, Guid.CreateVersion7(), 2, null);
        var venda = Venda.Iniciar(Guid.CreateVersion7(), await repo.ReservarNumeroVendaAsync(Ct), contexto, Guid.CreateVersion7(), agora);
        var iogurte = Assert.Single(await catalogo.ResolverAsync("0100", Ct));
        Assert.True(iogurte.Produto.SolicitaLote);
        Assert.False((await catalogo.ObterAsync(Requeijao, Ct))!.SolicitaLote);

        var lc = new LoteItem(ids["L-C"], "L-C", new DateOnly(2026, 12, 20));
        var comLote = venda.AdicionarItem(iogurte, 2m, "0100", agora, lote: lc);
        var digitado = venda.AdicionarItem(iogurte, 1m, "0100", agora, lote: LoteItem.NaoListado("X99"));
        await repo.SalvarEmAndamentoAsync(venda, ct: Ct);

        Assert.Equal(ids["L-C"].ToString(), banco.Escalar($"select lote_id from itens_venda where id = '{comLote.Id}'"));
        Assert.Equal("2026-12-20", banco.Escalar($"select validade_lote from itens_venda where id = '{comLote.Id}'"));
        Assert.Equal("X99", banco.Escalar($"select lote from itens_venda where id = '{digitado.Id}'"));
        Assert.Equal(DBNull.Value, banco.Escalar($"select lote_id from itens_venda where id = '{digitado.Id}'"));

        var recuperada = (await repo.ObterVendaAtualAsync(Ct))!;
        Assert.Equal(lc, recuperada.ObterItem(comLote.Sequencia).Lote);
        Assert.Equal(new LoteItem(null, "X99", null), recuperada.ObterItem(digitado.Sequencia).Lote);
        // Depois da queda, o mesmo lote agrupa na linha recuperada.
        Assert.Same(recuperada.ObterItem(comLote.Sequencia), recuperada.AdicionarItem(iogurte, 1m, "0100", agora, agrupar: true, lote: lc));
    }
}
