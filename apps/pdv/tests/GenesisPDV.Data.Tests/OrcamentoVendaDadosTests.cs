using GenesisPDV.Core.Comum;
using GenesisPDV.Core.Produtos;
using GenesisPDV.Core.Vendas;
using GenesisPDV.Data.Entidades;
using GenesisPDV.Data.Repositorios;
using Microsoft.EntityFrameworkCore;

namespace GenesisPDV.Data.Tests;

/// <summary>
/// O orçamento importado no banco local (F3-B63; README › decisão 140; PDV 24.1): o vínculo e as parcelas do orçamento nas
/// tabelas só locais (<c>vendas_orcamento_locais</c>, <c>itens_venda_orcamento_locais</c>) voltam iguais depois da queda
/// (o desconto do operador separado do do orçamento); remover o orçamento apaga a linha da venda e deixa as das linhas
/// canceladas (com o orçamento de onde vieram); a finalização grava o
/// <c>orcamento.convertido</c> logo depois do <c>venda.finalizada</c>, no mesmo commit, e marca o espelho como convertido.
/// </summary>
public class OrcamentoVendaDadosTests
{
    private static readonly ContextoVenda Contexto = new(Guid.CreateVersion7(), Guid.CreateVersion7(), 1, Guid.CreateVersion7(), 2, null);
    private static readonly FormaPagamentoInfo Dinheiro = new(Guid.CreateVersion7(), "Dinheiro", "01", "dinheiro", PermiteTroco: true);
    private static readonly Guid Operador = Guid.CreateVersion7();
    private static readonly Guid OrcamentoId = Guid.CreateVersion7();

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static ProdutoResolvido Produto(decimal preco, string descricao = "ÁGUA CRYSTAL 500ML") =>
        new(new ProdutoVenda(Guid.CreateVersion7(), 1, null, descricao, "UN", preco));

    private static async Task<(BancoTemporario Banco, RepositorioVendas Repo, Venda Venda)> VendaComOrcamentoAsync()
    {
        var banco = new BancoTemporario();
        await banco.InicializarAsync();
        var repo = new RepositorioVendas(banco.Fabrica, banco.Relogio);
        var agora = banco.Relogio.Agora;
        var venda = Venda.Iniciar(Guid.CreateVersion7(), await repo.ReservarNumeroVendaAsync(Ct), Contexto, Operador, agora);
        // Orçamento de 100,00 com 10,00 de desconto no total: dois itens de 5 x 10,00, o primeiro com 2,00 de desconto.
        venda.VincularOrcamento(new VinculoOrcamento(OrcamentoId, "ORC00042", 10m, 98m, Vencido: false));
        venda.AdicionarItem(Produto(12m), 5m, "1", agora, orcamento: new DadosItemOrcamento(OrcamentoId, Guid.CreateVersion7(), 5m, 10m, 2m, 48m, true, 5m));
        venda.AdicionarItem(Produto(12m, "GELO"), 5m, "2", agora, orcamento: new DadosItemOrcamento(OrcamentoId, Guid.CreateVersion7(), 5m, 10m, 0m, 50m, true));
        return (banco, repo, venda);
    }

    [Fact]
    public async Task Venda_com_orcamento_volta_da_queda_com_as_parcelas_separadas()
    {
        var (banco, repo, venda) = await VendaComOrcamentoAsync();
        using var _ = banco;
        // O operador dá 1,00 por cima no total: só ele conta no limite (10%), a parcela do orçamento fica.
        Assert.True(venda.AplicarDescontoTotal(Desconto.EmReais(1m), 10m).Aplicado);
        await repo.SalvarEmAndamentoAsync(venda, ct: Ct);

        var recuperada = (await repo.ObterVendaAtualAsync(Ct))!;
        Assert.Equal(OrcamentoId, recuperada.OrcamentoId);
        Assert.Equal((10m, 11m, venda.Total), (recuperada.DescontoOrcamento, recuperada.DescontoTotal, recuperada.Total));
        Assert.Equal(Venda.OrigemDescontoOperador, recuperada.DescontoTotalOrigem);
        var primeiro = recuperada.ObterItem(1);
        Assert.Equal((OrigemPreco.Orcamento, 10m, 2m, 0m), (primeiro.OrigemPreco, primeiro.PrecoTabela, primeiro.DescontoItemOrcamento, primeiro.DescontoNoLimite));
        Assert.Equal(venda.ObterItem(2).Orcamento!.ItemOrcamentoId, recuperada.ObterItem(2).Orcamento!.ItemOrcamentoId);
        // O orçamento de onde a linha veio e as quantidades do orçamento inteiro (o preço de volume dele) voltam também.
        Assert.Equal((OrcamentoId, 5m, (decimal?)null), (primeiro.Orcamento!.OrcamentoId, primeiro.Orcamento.QuantidadeProdutoOrcamento, primeiro.Orcamento.QuantidadeGrupoOrcamento));
        // O operador ainda pode tirar o desconto dele, e só o dele: o do orçamento fica.
        recuperada.RemoverDescontoTotal();
        Assert.Equal(10m, recuperada.DescontoTotal);

        // Removido o orçamento (as linhas dele canceladas), a linha da venda sai; as das linhas canceladas ficam, para a
        // reidratação mostrar de onde vieram (o evento não leva o vínculo sem o orçamento).
        recuperada.RemoverOrcamento(Operador, banco.Relogio.Agora, 100m);
        await repo.SalvarEmAndamentoAsync(recuperada, ct: Ct);
        Assert.Equal(0L, banco.Escalar("select count(*) from vendas_orcamento_locais"));
        Assert.Equal(2L, banco.Escalar("select count(*) from itens_venda_orcamento_locais"));
        var semOrcamento = (await repo.ObterVendaAtualAsync(Ct))!;
        Assert.Null(semOrcamento.OrcamentoId);
        Assert.Equal((0m, 0m), (semOrcamento.DescontoOrcamento, semOrcamento.Total));
        Assert.All(semOrcamento.Itens, i => Assert.True(i.Cancelado));
    }

    [Fact]
    public async Task Finalizar_grava_a_conversao_logo_depois_da_venda_e_marca_o_espelho()
    {
        var (banco, repo, venda) = await VendaComOrcamentoAsync();
        using var _ = banco;
        var agora = banco.Relogio.Agora;
        await using (var db = banco.Fabrica.CreateDbContext())
        {
            db.Set<OrcamentoRegistro>().Add(new OrcamentoRegistro
            {
                Id = OrcamentoId,
                Codigo = 42,
                LojaId = Contexto.LojaId,
                Nome = "CLIENTE DE TESTE",
                Data = DateOnly.FromDateTime(agora.UtcDateTime),
                DiasValidade = 7,
                ValidoAte = DateOnly.FromDateTime(agora.UtcDateTime).AddDays(7),
                DescontoValor = 10m,
                SubtotalBruto = 100m,
                Total = 88m,
                ReservadoTerminalId = Contexto.TerminalId,
                ReservadoAte = agora.AddHours(2),
                CriadoEm = agora,
                AtualizadoEm = agora,
                Versao = 7,
            });
            await db.SaveChangesAsync(Ct);
        }

        venda.IniciarPagamento();
        venda.LancarPagamento(Dinheiro, venda.Total, agora);
        var eventoId = Guid.CreateVersion7();
        venda.Finalizar(agora, eventoId);
        var finalizada = new EventoParaOutbox(eventoId, "venda.finalizada", 3, "venda", venda.Id, agora, "{}", new string('0', 64));
        var convertido = new EventoParaOutbox(Guid.CreateVersion7(), "orcamento.convertido", 1, "orcamento", OrcamentoId, agora, "{}", new string('0', 64))
        {
            Dependencias = [new DependenciaOutbox("venda", venda.Id)],
        };
        await repo.EncerrarAsync(venda, finalizada, ct: Ct, seguintes: [convertido]);

        await using var leitura = banco.Fabrica.CreateDbContext();
        var eventos = await leitura.EventosSaida.AsNoTracking().OrderBy(e => e.SequenciaTerminal).Select(e => e.Tipo).ToListAsync(Ct);
        Assert.Equal(["venda.finalizada", "orcamento.convertido"], eventos);
        var orcamento = await leitura.Set<OrcamentoRegistro>().AsNoTracking().SingleAsync(Ct);
        Assert.Equal(("convertido", venda.Id, (DateTimeOffset?)null), (orcamento.Status, orcamento.VendaId, orcamento.ReservadoAte));
        Assert.Equal(OrcamentoId.ToString("D"), banco.Escalar("select orcamento_id from vendas"));
        Assert.Equal(2L, banco.Escalar("select count(*) from itens_venda where item_orcamento_id is not null"));
        Assert.Equal(1000L, banco.Escalar("select desconto_orcamento from vendas_orcamento_locais"));
    }
}
