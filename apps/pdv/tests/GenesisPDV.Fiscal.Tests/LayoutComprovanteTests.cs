using GenesisPDV.Core.Produtos;
using GenesisPDV.Core.Vendas;
using GenesisPDV.Hardware.Impressora;

namespace GenesisPDV.Fiscal.Tests;

/// <summary>
/// Rótulo "ATACADO 12+ (varejo 3,49)" do cupom (PDV 11.3.1), os complementos sob o item (PDV 10.2, 19.2) e o saldo
/// restante do vale sob o pagamento em vale (PDV 16.11).
/// </summary>
public class LayoutComprovanteTests
{
    [Fact]
    public void Sem_o_limiar_do_snapshot_o_rotulo_nao_usa_a_quantidade_do_cliente()
    {
        // Linha relida do banco sem snapshot: 15 latas no atacado; o limiar real (12) e o varejo da hora são desconhecidos.
        var item = new ItemVenda(
            Guid.CreateVersion7(), 1, Guid.CreateVersion7(), "0123", null, "CERV BRAHMA LT 350ML", "UN", false, 15m, 3.19m, 3.19m,
            OrigemPreco.Atacado, 47.85m, 0m, DateTimeOffset.UnixEpoch, quantidadeReferenciaPreco: 15m);
        Assert.Equal("ATACADO", LayoutComprovanteVenda.RotuloAtacado(item));
        Assert.Equal("ATAC", item.EtiquetaPreco);
        Assert.Equal(0m, item.EconomiaAtacado);
    }

    [Fact]
    public void Complementos_saem_sob_o_item_com_o_adicional_e_o_atacado_usa_o_varejo_com_eles()
    {
        // F3-B15: impressão simulada da porção com dois molhos e o cheddar (+4,50), no atacado de 3 porções.
        var molhos = Guid.CreateVersion7();
        var cheddar = Guid.CreateVersion7();
        var rose = Guid.CreateVersion7();
        var porcao = new ProdutoVenda(Guid.CreateVersion7(), 300, "0300", "PORÇÃO DE FRITAS", "UN", 25m)
        {
            Tipo = TipoProduto.ComComplementos,
            Precos = new Core.Precos.TabelaPreco(PrecoAtacado: 22m, QtdMinimaAtacado: 3m),
            GruposComplementos =
            [
                new GrupoComplementos(molhos, "Molhos", 1, 2, true, 1, [new OpcaoComplemento(rose, "Rosé", 0m, Ordem: 1), new OpcaoComplemento(cheddar, "CHEDDAR CREMOSO", 4.5m, Ordem: 2)]),
            ],
        };
        var agora = new DateTimeOffset(2026, 11, 27, 15, 0, 0, TimeSpan.Zero);
        var venda = Venda.Iniciar(Guid.CreateVersion7(), 9, new ContextoVenda(Guid.CreateVersion7(), Guid.CreateVersion7(), 1, Guid.CreateVersion7(), 2, null),
            Guid.CreateVersion7(), agora);
        venda.AdicionarItem(new ProdutoResolvido(porcao), 3m, "0300", agora, complementos: [rose, cheddar]);

        var texto = RenderizadorEscPos.RenderizarTexto(LayoutComprovanteVenda.Gerar(venda, new CabecalhoDocumento("Loja", "Razão", null, null, null, null, "Maria")));

        Assert.Contains("   + Rosé\n   + CHEDDAR CREMOSO (+4,50)\n   3,000 UN x 26,50", texto.Replace("\r", string.Empty, StringComparison.Ordinal));
        Assert.Contains("   ATACADO 3+ (varejo 29,50)", texto);
        Assert.Contains("Economia no atacado: R$ 9,00", texto);
    }

    [Fact]
    public void Pagamento_em_vale_imprime_o_saldo_restante_e_a_validade_sob_a_forma()
    {
        // F3-B46: R$ 20,00 do vale e o resto em dinheiro; o vale ficou com R$ 30,00 até 24/02/2027 (hífen, não travessão:
        // a página de código 860 da impressora não tem o travessão).
        var agora = new DateTimeOffset(2026, 12, 26, 15, 0, 0, TimeSpan.Zero);
        var venda = Venda.Iniciar(Guid.CreateVersion7(), 9, new ContextoVenda(Guid.CreateVersion7(), Guid.CreateVersion7(), 1, Guid.CreateVersion7(), 2, null),
            Guid.CreateVersion7(), agora);
        venda.AdicionarItem(new ProdutoResolvido(new ProdutoVenda(Guid.CreateVersion7(), 10, "0010", "CERV BRAHMA LT 350ML", "UN", 25m)), 2m, "0010", agora);
        venda.IniciarPagamento();
        var forma = new FormaPagamentoInfo(Guid.CreateVersion7(), "Vale-troca", "99", "vale", PermiteTroco: false, ValeLiberado: true);
        var vale = new Core.Vales.ValeParaPagamento(Guid.CreateVersion7(), "VC000100018", "ativo", 50m, new DateOnly(2027, 2, 24), null, Online: false);
        var pagamento = venda.LancarPagamento(forma, 20m, agora, vale: vale);
        venda.LancarPagamento(new FormaPagamentoInfo(Guid.CreateVersion7(), "Dinheiro", "01", "dinheiro", PermiteTroco: true), 30m, agora);
        var cabecalho = new CabecalhoDocumento("Loja", "Razão", null, null, null, null, "Maria",
            Vales: new Dictionary<Guid, ValeNoCupom> { [vale.Id] = new(30m, new DateOnly(2027, 2, 24)) });

        var texto = RenderizadorEscPos.RenderizarTexto(LayoutComprovanteVenda.Gerar(venda, cabecalho));

        // A linha passa das 48 colunas e quebra na palavra: confere o texto corrido.
        var corrido = texto.Replace("\r", string.Empty, StringComparison.Ordinal).Replace("\n", " ", StringComparison.Ordinal);
        Assert.Contains("Saldo restante do vale: R$ 30,00 - válido até 24/02/2027", corrido);
        Assert.Equal(1, texto.Split("Saldo restante do vale").Length - 1);
        Assert.Equal(vale.Id, pagamento.ValeId);
        // Sem o saldo no cabeçalho (a reimpressão sem o espelho), a linha não sai.
        Assert.DoesNotContain("Saldo restante", RenderizadorEscPos.RenderizarTexto(LayoutComprovanteVenda.Gerar(venda, cabecalho with { Vales = null })));
    }
}
