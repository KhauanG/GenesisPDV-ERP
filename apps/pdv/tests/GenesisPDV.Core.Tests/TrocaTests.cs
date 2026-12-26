using GenesisPDV.Core.Vendas;

namespace GenesisPDV.Core.Tests;

/// <summary>
/// As regras da troca no caixa (PDV 23; F3-B47): o valor líquido pela regra do restante (critério 23.3), o já devolvido,
/// o prazo, o casco cobrado fora (D219), o kit inteiro, sem a venda de origem só vale (D92, D220) e o cliente exigido.
/// </summary>
public class TrocaTests
{
    private static readonly DateOnly Hoje = new(2026, 12, 20);

    private static ItemOrigemTroca Item(
        decimal quantidade = 3m, decimal liquido = 10m, decimal devolvida = 0m, bool casco = false, Guid? kit = null, bool cancelado = false, int sequencia = 1) =>
        new(Guid.CreateVersion7(), sequencia, Guid.CreateVersion7(), null, null, "Cerveja lata 350ml", quantidade, liquido, devolvida, cancelado, kit, casco, SoValor: false);

    private static VendaOrigemTroca Venda(DateOnly? data = null, bool cancelada = false, params ItemOrigemTroca[] itens) =>
        new(Guid.CreateVersion7(), 12, 1, data ?? Hoje, null, cancelada, DoCaixa: true, itens);

    [Fact]
    public void Valor_liquido_com_desconto_pela_regra_do_restante_fecha_no_liquido_da_linha()
    {
        // Critério 23.3 nº 1: 3 unidades de R$ 3,50 com R$ 0,50 de desconto rateado = líquido R$ 10,00. Devolver 1, depois
        // 1 e depois 1 soma exatamente os R$ 10,00 (3,33 + 3,34 + 3,33), nunca mais do que o pago.
        var item = Item(liquido: 10m);
        Assert.Equal(3.33m, RegrasTroca.ValorDevolvido(item, 1m));
        Assert.Equal(3.34m, RegrasTroca.ValorDevolvido(item with { QuantidadeDevolvida = 1m }, 1m));
        Assert.Equal(3.33m, RegrasTroca.ValorDevolvido(item with { QuantidadeDevolvida = 2m }, 1m));
        Assert.Equal(10m, RegrasTroca.ValorDevolvido(item, 3m));
        Assert.Equal(3.3333m, RegrasTroca.ValorUnitario(10m, 3m));
    }

    [Fact]
    public void Item_ja_devolvido_e_recusado_e_o_devolvivel_desconta_o_ja_devolvido()
    {
        var item = Item(devolvida: 2m);
        var venda = Venda(itens: item);
        Assert.Equal(1m, RegrasTroca.Devolvivel(item));
        var escolhido = RegrasTroca.Escolher(item, 2m, DestinoTroca.Estoque);
        Assert.Equal(RecusaTroca.AcimaDoDevolvivel, RegrasTroca.Validar(venda, [escolhido], ResolucaoTroca.ValeTroca, "defeito", false, null, null));
        Assert.Equal(RecusaTroca.Nenhuma,
            RegrasTroca.Validar(venda, [RegrasTroca.Escolher(item, 1m, DestinoTroca.Estoque)], ResolucaoTroca.ValeTroca, "defeito", false, null, null));
    }

    [Fact]
    public void Valor_diferente_da_regra_do_restante_e_recusado()
    {
        var item = Item();
        var venda = Venda(itens: item);
        var adulterado = RegrasTroca.Escolher(item, 1m, DestinoTroca.Estoque) with { ValorTotal = 3.50m };
        Assert.Equal(RecusaTroca.ValorInvalido, RegrasTroca.Validar(venda, [adulterado], ResolucaoTroca.Dinheiro, "defeito", false, null, null));
    }

    [Fact]
    public void Prazo_conta_o_dia_da_venda_e_fora_dele_ou_sem_a_venda_pede_a_permissao()
    {
        var venda = Venda(Hoje.AddDays(-30));
        Assert.True(RegrasTroca.DentroDoPrazo(venda.DataVenda, Hoje, 30));
        Assert.False(RegrasTroca.DentroDoPrazo(venda.DataVenda, Hoje.AddDays(1), 30));
        Assert.False(RegrasTroca.PrecisaForaPrazo(venda, Hoje, 30));
        Assert.True(RegrasTroca.PrecisaForaPrazo(venda, Hoje.AddDays(1), 30));
        Assert.True(RegrasTroca.PrecisaForaPrazo(null, Hoje, 30));
    }

    [Fact]
    public void Sem_a_venda_de_origem_so_vale_com_o_preco_atual_como_teto()
    {
        Assert.DoesNotContain(ResolucaoTroca.Dinheiro, RegrasTroca.ResolucoesPermitidas(comOrigem: false));
        Assert.Contains(ResolucaoTroca.Dinheiro, RegrasTroca.ResolucoesPermitidas(comOrigem: true));
        var produto = Guid.CreateVersion7();
        var item = new ItemTrocaEscolhido(null, produto, null, null, "Cerveja", 2m, 9m, DestinoTroca.Estoque, SoValor: false);
        var precos = new Dictionary<Guid, decimal> { [produto] = 4.50m };
        Assert.Equal(RecusaTroca.DinheiroSemOrigem, RegrasTroca.Validar(null, [item], ResolucaoTroca.Dinheiro, "sem cupom", false, null, null, precos));
        Assert.Equal(RecusaTroca.Nenhuma, RegrasTroca.Validar(null, [item], ResolucaoTroca.ValeTroca, "sem cupom", false, null, null, precos));
        Assert.Equal(RecusaTroca.AcimaDoPrecoAtual,
            RegrasTroca.Validar(null, [item with { ValorTotal = 9.01m }], ResolucaoTroca.ValeTroca, "sem cupom", false, null, null, precos));
    }

    [Fact]
    public void Linha_de_casco_cobrado_nao_e_oferecida_nem_aceita()
    {
        var casco = Item(quantidade: 1m, liquido: 8m, casco: true, sequencia: 2);
        var venda = Venda(itens: [Item(), casco]);
        Assert.False(RegrasTroca.Oferecida(casco));
        Assert.Equal(0m, RegrasTroca.Devolvivel(casco));
        var escolhido = new ItemTrocaEscolhido(casco, casco.ProdutoId, null, null, casco.Descricao, 1m, 8m, DestinoTroca.Estoque, false);
        Assert.Equal(RecusaTroca.CascoNaTroca, RegrasTroca.Validar(venda, [escolhido], ResolucaoTroca.ValeTroca, "casco", false, null, null));
    }

    [Fact]
    public void Kit_volta_inteiro_com_a_chave_desligada_e_por_componente_com_ela_ligada()
    {
        var grupo = Guid.CreateVersion7();
        var a = Item(quantidade: 2m, liquido: 20m, kit: grupo);
        var b = Item(quantidade: 2m, liquido: 6m, kit: grupo, sequencia: 2);
        var venda = Venda(itens: [a, b]);
        var soA = RegrasTroca.Escolher(a, 1m, DestinoTroca.Estoque);
        Assert.Equal(RecusaTroca.KitIncompleto, RegrasTroca.Validar(venda, [soA], ResolucaoTroca.ValeTroca, "kit", kitParcial: false, null, null));
        Assert.Equal(RecusaTroca.Nenhuma, RegrasTroca.Validar(venda, [soA], ResolucaoTroca.ValeTroca, "kit", kitParcial: true, null, null));
        var metade = new[] { soA, RegrasTroca.Escolher(b, 1m, DestinoTroca.Estoque) };
        Assert.Equal(RecusaTroca.Nenhuma, RegrasTroca.Validar(venda, metade, ResolucaoTroca.ValeTroca, "kit", kitParcial: false, null, null));
        // As duas linhas, mas fora da proporção do vendido (2 de 2 de uma, 1 de 2 da outra): não é o kit inteiro.
        var torto = new[] { RegrasTroca.Escolher(a, 2m, DestinoTroca.Estoque), RegrasTroca.Escolher(b, 1m, DestinoTroca.Estoque) };
        Assert.Equal(RecusaTroca.KitIncompleto, RegrasTroca.Validar(venda, torto, ResolucaoTroca.ValeTroca, "kit", kitParcial: false, null, null));
        Assert.Equal(RecusaTroca.Nenhuma, RegrasTroca.Validar(venda, torto, ResolucaoTroca.ValeTroca, "kit", kitParcial: true, null, null));
    }

    [Fact]
    public void Venda_cancelada_motivo_e_cliente_acima_do_limite()
    {
        var item = Item();
        var escolhido = RegrasTroca.Escolher(item, 3m, DestinoTroca.Avaria);
        Assert.Equal(DestinoTroca.Avaria, escolhido.Destino);
        Assert.Equal(RecusaTroca.VendaCancelada,
            RegrasTroca.Validar(Venda(cancelada: true, itens: item), [escolhido], ResolucaoTroca.ValeTroca, "defeito", false, null, null));
        Assert.Equal(RecusaTroca.MotivoObrigatorio, RegrasTroca.Validar(Venda(itens: item), [escolhido], ResolucaoTroca.ValeTroca, " ", false, null, null));
        Assert.Equal(RecusaTroca.ClienteObrigatorio, RegrasTroca.Validar(Venda(itens: item), [escolhido], ResolucaoTroca.ValeTroca, "defeito", false, null, 5m));
        Assert.Equal(RecusaTroca.Nenhuma, RegrasTroca.Validar(Venda(itens: item), [escolhido], ResolucaoTroca.Dinheiro, "defeito", false, null, 5m));
        Assert.Equal(RecusaTroca.Nenhuma, RegrasTroca.Validar(Venda(itens: item), [escolhido], ResolucaoTroca.ValeTroca, "defeito", false, Guid.CreateVersion7(), 5m));
        Assert.Equal(RecusaTroca.SemItens, RegrasTroca.Validar(Venda(itens: item), [], ResolucaoTroca.ValeTroca, "defeito", false, null, null));
    }
}
