using GenesisPDV.Core.Comum;
using GenesisPDV.Core.Precos;
using GenesisPDV.Core.Produtos;
using GenesisPDV.Core.Vendas;
using static GenesisPDV.Core.Tests.Fixtures;

namespace GenesisPDV.Core.Tests;

/// <summary>
/// O orçamento importado no caixa (PDV 24.1; Fase 3, F3-B63; D258): o preço do orçamento até a quantidade dele, o
/// desconto do item na proporção, a parcela do orçamento no total fora do limite do operador, o desconto do operador por
/// cima, o vencido pelo cadastro e a volta ao estado anterior de uma operação recusada; as linhas do orçamento somam na
/// quantidade de referência do preço (do mix e da faixa) e o preço de volume que o orçamento inteiro tinha é o de comparação
/// (como o <c>rascunho-erp.ts</c>); o cancelamento parcial mantém o vínculo e tirar o orçamento passa pelo caminho do F4.
/// </summary>
public class OrcamentoVendaTests
{
    private static readonly Guid OrcamentoId = Guid.Parse("01a18800-0000-7000-8000-000000000001");

    private static VinculoOrcamento Vinculo(decimal desconto = 0m, decimal baseTotal = 0m, bool vencido = false) =>
        new(OrcamentoId, "ORC000042", desconto, baseTotal, vencido);

    private static readonly Guid Cliente = Guid.Parse("01a18800-0000-7000-8000-00000000c11e");

    private static DadosItemOrcamento ItemOrc(
        decimal quantidade, decimal preco, decimal desconto = 0m, bool mantem = true, decimal? doProduto = null, decimal? doGrupo = null) =>
        new(OrcamentoId, Guid.CreateVersion7(), quantidade, preco, desconto, Math.Round((quantidade * preco) - desconto, 2), mantem, doProduto, doGrupo);

    [Fact]
    public void Item_do_orcamento_entra_com_o_preco_dele_e_o_desconto_fora_do_limite()
    {
        var venda = NovaVenda();
        venda.VincularOrcamento(Vinculo());
        var item = venda.AdicionarItem(Produto(10m), 3m, null, Agora, orcamento: ItemOrc(3m, 8m, desconto: 2m));

        Assert.Equal(OrigemPreco.Orcamento, item.OrigemPreco);
        Assert.Equal((8m, 8m, 24m), (item.PrecoTabela, item.PrecoUnitario, item.ValorBruto));
        Assert.Equal((2m, 2m, 0m), (item.DescontoItem, item.DescontoItemOrcamento, item.DescontoNoLimite));
        // O preço do orçamento abaixo do cadastro não é redução: o preco_tabela é o do orçamento.
        Assert.Equal(0m, item.ReducaoPrecoManual);
        Assert.Equal(22m, venda.Total);
        Assert.Equal(OrcamentoId, venda.OrcamentoId);
    }

    [Fact]
    public void Quantidade_reduzida_encolhe_o_desconto_e_a_que_passa_entra_pelo_cadastro()
    {
        var venda = NovaVenda();
        venda.VincularOrcamento(Vinculo());
        var item = venda.AdicionarItem(Produto(10m), 4m, null, Agora, orcamento: ItemOrc(4m, 8m, desconto: 2m));

        venda.AlterarQuantidade(item.Sequencia, 2m, 0m);
        Assert.Equal((16m, 1m), (item.ValorBruto, item.DescontoItemOrcamento));

        // 6 unidades: as 4 do orçamento a 8,00 e as 2 que passam a 10,00 (cadastro); o desconto fica o inteiro.
        venda.AlterarQuantidade(item.Sequencia, 6m, 0m);
        Assert.Equal(52m, item.ValorBruto);
        Assert.Equal(8.6667m, item.PrecoUnitario);
        Assert.Equal(2m, item.DescontoItemOrcamento);
        Assert.Equal(50m, venda.Total);
    }

    [Fact]
    public void Parcela_do_orcamento_no_total_e_proporcional_e_nao_conta_no_limite()
    {
        var venda = NovaVenda();
        venda.VincularOrcamento(Vinculo(desconto: 10m, baseTotal: 100m));
        var a = venda.AdicionarItem(Produto(10m), 5m, null, Agora, orcamento: ItemOrc(5m, 10m));
        _ = venda.AdicionarItem(Produto(10m, "OUTRO"), 5m, null, Agora, orcamento: ItemOrc(5m, 10m));

        Assert.Equal((10m, 10m), (venda.DescontoOrcamento, venda.DescontoTotal));
        Assert.Equal(Venda.OrigemDescontoOrcamento, venda.DescontoTotalOrigem);
        Assert.Null(venda.DescontoTotalPctDocumento);
        Assert.Equal(90m, venda.Total);

        // 2 das 5 unidades de um item: ficaram 70 dos 100 do orçamento, a parcela vai a 7,00.
        venda.AlterarQuantidade(a.Sequencia, 2m, 0m);
        Assert.Equal(7.00m, venda.DescontoOrcamento);

        // O operador com limite 0% não pode dar desconto no total, mas a parcela do orçamento já está lá sem passar por ele.
        var recusa = venda.AplicarDescontoTotal(Desconto.EmReais(1m), 0m);
        Assert.False(recusa.Aplicado);
        var aceito = venda.AplicarDescontoTotal(Desconto.EmReais(1m), 10m);
        Assert.True(aceito.Aplicado);
        Assert.Equal(8.00m, venda.DescontoTotal);
        Assert.Equal(Venda.OrigemDescontoOperador, venda.DescontoTotalOrigem);
    }

    [Fact]
    public void Desconto_do_operador_no_item_entra_por_cima_e_so_ele_conta_no_limite()
    {
        var venda = NovaVenda();
        venda.VincularOrcamento(Vinculo());
        var item = venda.AdicionarItem(Produto(10m), 10m, null, Agora, orcamento: ItemOrc(10m, 10m, desconto: 20m));

        // 20% do orçamento já estão no item; o operador de 5% dá 5,00 (5% do valor) por cima.
        var resultado = venda.AplicarDescontoItem(item.Sequencia, Desconto.EmReais(5m), 5m);
        Assert.True(resultado.Aplicado);
        Assert.Equal((25m, 20m, 5m), (item.DescontoItem, item.DescontoItemOrcamento, item.DescontoNoLimite));

        venda.RemoverDescontoItem(item.Sequencia);
        Assert.Equal(20m, item.DescontoItem);
        Assert.Throws<RegraNegocioException>(() => venda.RemoverDescontoItem(item.Sequencia));
        Assert.Throws<RegraNegocioException>(() => venda.AlterarPrecoItem(item.Sequencia, 9m, 100m));
    }

    [Fact]
    public void Orcamento_vencido_segue_o_cadastro_sem_descontos_mas_fica_o_vinculo()
    {
        var venda = NovaVenda();
        venda.VincularOrcamento(Vinculo(desconto: 5m, baseTotal: 30m, vencido: true));
        var item = venda.AdicionarItem(Produto(12m), 3m, null, Agora, orcamento: ItemOrc(3m, 10m, desconto: 1m, mantem: false));

        Assert.Equal(OrigemPreco.Varejo, item.OrigemPreco);
        Assert.Equal((36m, 0m), (item.ValorBruto, item.DescontoItem));
        Assert.Equal(0m, venda.DescontoOrcamento);
        Assert.NotNull(item.Orcamento);
        Assert.Equal(36m, venda.Total);
    }

    [Fact]
    public void Um_orcamento_por_venda_e_remover_cancela_as_linhas_dele()
    {
        var venda = NovaVenda();
        _ = venda.AdicionarItem(Produto(3m, "AVULSO"), 1m, null, Agora);
        venda.VincularOrcamento(Vinculo(desconto: 2m, baseTotal: 20m));
        _ = venda.AdicionarItem(Produto(10m), 2m, null, Agora, orcamento: ItemOrc(2m, 10m));
        Assert.Throws<RegraNegocioException>(() => venda.VincularOrcamento(Vinculo() with { OrcamentoId = Guid.CreateVersion7() }));

        var removido = venda.RemoverOrcamento(Operador, Agora, 0m);
        Assert.Equal(OrcamentoId, removido!.OrcamentoId);
        Assert.Null(venda.OrcamentoId);
        Assert.Equal((0m, 3m), (venda.DescontoOrcamento, venda.Total));
        Assert.Single(venda.ItensAtivos);
        var linha = Assert.Single(removido.Linhas);
        Assert.Equal((true, Venda.MotivoOrcamentoRemovido), (linha.Cancelado, linha.MotivoCancelamento));
    }

    [Fact]
    public void Remover_o_orcamento_cancela_o_casco_cobrado_e_o_comodato_da_linha_retornavel()
    {
        var venda = CatalogoTeste.VendaPreco();
        venda.VincularOrcamento(Vinculo(baseTotal: 59.40m));
        var cerveja = venda.AdicionarItem(CatalogoTeste.Lido(CatalogoTeste.Original600()), 6m, null, Agora, orcamento: ItemOrc(6m, 9.90m));
        venda.IdentificarCliente(null, null, Cliente);
        var casco = venda.RegistrarCascosTrazidos(cerveja.Sequencia, 4m, CatalogoTeste.Garrafa, Agora, emprestados: 1)!;
        Assert.Equal((1m, 1), (casco.Quantidade, venda.TotalEmprestados));

        var removido = venda.RemoverOrcamento(Operador, Agora, 0m, "Cliente desistiu", Supervisor)!;

        Assert.Equal([cerveja.Id], removido.Linhas.Select(i => i.Id));
        Assert.True(cerveja.Cancelado);
        Assert.Equal((true, Supervisor), (casco.Cancelado, casco.AutorizadoPorId));
        Assert.Empty(venda.CascosEmprestados);
        Assert.Empty(venda.ResumoVasilhames());
        Assert.Equal(0m, venda.Total);
        Assert.Equal("Cliente desistiu", cerveja.MotivoCancelamento);
    }

    [Fact]
    public void Remover_o_orcamento_que_deixa_o_desconto_do_operador_acima_do_limite_e_recusado_e_a_venda_nao_muda()
    {
        var venda = NovaVenda();
        _ = venda.AdicionarItem(Produto(10m, "AVULSO"), 1m, null, Agora);
        venda.VincularOrcamento(Vinculo(baseTotal: 90m));
        _ = venda.AdicionarItem(Produto(10m), 9m, null, Agora, orcamento: ItemOrc(9m, 10m));
        // 5,00 no total de 100,00 (5%) cabe no limite de 5%; sem as linhas do orçamento, seriam 50% dos 10,00 do avulso.
        Assert.True(venda.AplicarDescontoTotal(Desconto.EmReais(5m), 5m).Aplicado);
        var total = venda.Total;

        Assert.StartsWith("Não é possível tirar o orçamento", Assert.Throws<RegraNegocioException>(() => venda.RemoverOrcamento(Operador, Agora, 5m)).Message);

        Assert.Equal(OrcamentoId, venda.OrcamentoId);
        Assert.Equal(2, venda.ItensAtivos.Count());
        Assert.Equal(total, venda.Total);
    }

    [Fact]
    public void Cancelamento_parcial_da_linha_do_orcamento_mantem_o_vinculo_e_a_parcela_na_proporcao()
    {
        var venda = NovaVenda();
        // Dois itens de R$ 100,00 (10 x 10,00) e R$ 20,00 de desconto no total do orçamento.
        venda.VincularOrcamento(Vinculo(desconto: 20m, baseTotal: 200m));
        var a = venda.AdicionarItem(Produto(10m), 10m, null, Agora, orcamento: ItemOrc(10m, 10m));
        _ = venda.AdicionarItem(Produto(10m, "OUTRO"), 10m, null, Agora, orcamento: ItemOrc(10m, 10m));

        var restante = venda.CancelarItem(a.Sequencia, Operador, Agora, 0m, 1m)!;

        Assert.Equal(a.Orcamento!.ItemOrcamentoId, restante.Orcamento!.ItemOrcamentoId);
        Assert.Equal((OrigemPreco.Orcamento, 9m, 90m), (restante.OrigemPreco, restante.Quantidade, restante.ValorBruto));
        // 190 dos 200 do orçamento ficaram: a parcela vai a 19,00 (antes, sem o vínculo no restante, ia a 10,00).
        Assert.Equal(19.00m, venda.DescontoOrcamento);
        Assert.Equal(171.00m, venda.Total);
    }

    [Fact]
    public void Cancelamento_parcial_refaz_o_desconto_do_item_do_orcamento_e_so_o_do_operador_impede()
    {
        var venda = NovaVenda();
        venda.VincularOrcamento(Vinculo());
        var item = venda.AdicionarItem(Produto(10m), 10m, null, Agora, orcamento: ItemOrc(10m, 10m, desconto: 10m));

        var restante = venda.CancelarItem(item.Sequencia, Operador, Agora, 0m, 2m)!;
        Assert.Equal((8m, 8m, 0m), (restante.DescontoItemOrcamento, restante.DescontoItem, restante.DescontoNoLimite));

        // Com o desconto do operador por cima, o parcial pede que ele saia antes (como em qualquer linha).
        Assert.True(venda.AplicarDescontoItem(restante.Sequencia, Desconto.EmReais(1m), 10m).Aplicado);
        Assert.Throws<RegraNegocioException>(() => venda.CancelarItem(restante.Sequencia, Operador, Agora, 10m, 1m));
    }

    [Fact]
    public void Linhas_do_orcamento_somam_no_mix_e_o_avulso_do_grupo_ganha_o_preco_de_volume()
    {
        var mix = CatalogoTeste.Mix(ModoPrecoGrupo.Produto);
        var venda = CatalogoTeste.VendaPreco();
        venda.VincularOrcamento(Vinculo());
        var brahma = venda.AdicionarItem(CatalogoTeste.Lido(CatalogoTeste.Brahma(mix)), 6m, null, Agora,
            orcamento: ItemOrc(6m, 3.30m, doProduto: 6m, doGrupo: 6m));

        // As 6 Skol avulsas e as 6 Brahma do orçamento fecham 12 no grupo: a Skol pelo atacado (2,79), como no ERP.
        var skol = venda.AdicionarItem(CatalogoTeste.Lido(CatalogoTeste.Skol(mix)), 6m, null, Agora);
        Assert.Equal((OrigemPreco.Atacado, 2.79m), (skol.OrigemPreco, skol.PrecoUnitario));
        // A Brahma fica com o preço do orçamento (3,30): o cadastro de volume (3,19) não desce o preço dele.
        Assert.Equal((3.30m, 3.30m, 19.80m), (brahma.PrecoTabela, brahma.PrecoUnitario, brahma.ValorBruto));
    }

    [Fact]
    public void Mix_reduzido_compara_com_o_volume_do_orcamento_inteiro_e_a_perda_conta_no_limite()
    {
        var mix = CatalogoTeste.Mix(ModoPrecoGrupo.Produto);
        var venda = CatalogoTeste.VendaPreco();
        venda.VincularOrcamento(Vinculo(baseTotal: 35.88m));
        // O orçamento: 6 Brahma a 3,19 e 6 Skol a 2,79, o atacado do mix com as 12 do grupo.
        var brahma = venda.AdicionarItem(CatalogoTeste.Lido(CatalogoTeste.Brahma(mix)), 6m, null, Agora,
            orcamento: ItemOrc(6m, 3.19m, doProduto: 6m, doGrupo: 12m));
        var skol = venda.AdicionarItem(CatalogoTeste.Lido(CatalogoTeste.Skol(mix)), 6m, null, Agora,
            orcamento: ItemOrc(6m, 2.79m, doProduto: 6m, doGrupo: 12m));
        Assert.Equal((3.19m, 0m), (brahma.PrecoTabela, brahma.ReducaoPrecoManual));

        // Sem a Skol, o grupo cai a 6 (Brahma a 3,49 pelo cadastro): os 0,30 de volume perdido por unidade ficam no
        // preco_tabela e contam no limite, então o operador de 0% não cancela sozinho.
        Assert.Contains("excede seu limite", Assert.Throws<RegraNegocioException>(() => venda.CancelarItem(skol.Sequencia, Operador, Agora, 0m)).Message);
        Assert.False(skol.Cancelado);

        venda.CancelarItem(skol.Sequencia, Operador, Agora, 100m);
        Assert.Equal((3.49m, 3.19m, 19.14m, 1.80m), (brahma.PrecoTabela, brahma.PrecoUnitario, brahma.ValorBruto, brahma.ReducaoPrecoManual));
    }

    [Fact]
    public void Quantidade_reduzida_abaixo_da_faixa_e_aumentada_ate_ela_como_no_erp()
    {
        var venda = CatalogoTeste.VendaPreco();
        venda.VincularOrcamento(Vinculo());
        // 12 Brahma a 3,10 no orçamento (o atacado de 12 era 3,19).
        var brahma = venda.AdicionarItem(CatalogoTeste.Lido(CatalogoTeste.Brahma()), 12m, null, Agora,
            orcamento: ItemOrc(12m, 3.10m, doProduto: 12m));

        venda.AlterarQuantidade(brahma.Sequencia, 6m, 100m);
        Assert.Equal((3.40m, 3.10m, 18.60m), (brahma.PrecoTabela, brahma.PrecoUnitario, brahma.ValorBruto));

        // 24: as 12 do orçamento a 3,10 e as 12 a mais pelo atacado (3,19), sem perda.
        venda.AlterarQuantidade(brahma.Sequencia, 24m, 100m);
        Assert.Equal((3.145m, 3.145m, 75.48m), (brahma.PrecoTabela, brahma.PrecoUnitario, brahma.ValorBruto));
    }

    [Fact]
    public void Item_do_orcamento_sem_o_vinculo_e_recusado_e_a_venda_nao_muda()
    {
        var venda = NovaVenda();
        Assert.Throws<InvalidOperationException>(() =>
            venda.AdicionarItem(Produto(10m), 1m, null, Agora, orcamento: ItemOrc(1m, 8m)));
        Assert.Empty(venda.Itens);
    }

    [Fact]
    public void Venda_relida_separa_a_parcela_do_orcamento_da_do_operador()
    {
        var venda = NovaVenda();
        // A base é a Σ valor_total dos itens do orçamento (40 − 1 do desconto do item).
        venda.VincularOrcamento(Vinculo(desconto: 4m, baseTotal: 39m));
        var item = venda.AdicionarItem(Produto(10m), 4m, null, Agora, orcamento: ItemOrc(4m, 10m, desconto: 1m));
        Assert.True(venda.AplicarDescontoTotal(Desconto.EmReais(2m), 10m).Aplicado);
        Assert.Equal(6m, venda.DescontoTotal);

        var relido = new ItemVenda(
            item.Id, item.Sequencia, item.ProdutoId, null, null, item.Descricao, item.Unidade, false, item.Quantidade,
            item.PrecoTabela, item.PrecoUnitario, item.OrigemPreco, item.ValorBruto, item.DescontoItem, item.IncluidoEm,
            orcamento: item.Orcamento, descontoItemOrcamento: item.DescontoItemOrcamento);
        var estado = new EstadoVenda(
            venda.Id, venda.Numero, venda.NumeroExibicao, venda.LojaId, venda.CaixaId, venda.NumeroCaixa, venda.TerminalId,
            venda.SessaoCaixaId, venda.Modo, venda.Status, venda.StatusFiscal, venda.OperadorId, venda.TipoPreco,
            venda.DescontoTotal, venda.DescontoTotalPct, venda.AcrescimoTotal, venda.IniciadaEm,
            DescontoTotalOrigem: venda.DescontoTotalOrigem);
        var restaurada = Venda.Restaurar(estado, [relido], [], orcamento: venda.Orcamento, descontoOrcamento: venda.DescontoOrcamento);

        Assert.Equal((4m, 6m, venda.Total), (restaurada.DescontoOrcamento, restaurada.DescontoTotal, restaurada.Total));
        Assert.Equal(1m, restaurada.Itens[0].DescontoItemOrcamento);
        Assert.Equal(Venda.OrigemDescontoOperador, restaurada.DescontoTotalOrigem);
    }

    // ------------------------------------------------ F3-B74: os diálogos na importação (README do PDV › decisão 145)

    [Fact]
    public void Complemento_do_orcamento_soma_o_adicional_por_cima_do_preco_dele()
    {
        var venda = NovaVenda();
        venda.VincularOrcamento(Vinculo());
        var item = venda.AdicionarItem(
            new ProdutoResolvido(ComplementosTests.Porcao()), 2m, "0300", Agora,
            complementos: [ComplementosTests.Rose, ComplementosTests.Cheddar], orcamento: ItemOrc(2m, 22m, desconto: 1m));

        // 22,00 do orçamento (o cadastro é 25,00) + 4,50 do cheddar, por unidade; o desconto do item do orçamento fica.
        Assert.Equal(OrigemPreco.Orcamento, item.OrigemPreco);
        Assert.Equal((26.50m, 53.00m, 1m), (item.PrecoUnitario, item.ValorBruto, item.DescontoItemOrcamento));
        Assert.Equal(52.00m, venda.Total);
    }

    [Fact]
    public void Lote_vai_na_linha_do_orcamento_com_o_preco_dele()
    {
        var venda = NovaVenda();
        venda.VincularOrcamento(Vinculo());
        var lote = new LoteItem(Guid.CreateVersion7(), "L-B", DateOnly.FromDateTime(Agora.UtcDateTime).AddDays(5));
        var item = venda.AdicionarItem(
            new ProdutoResolvido(CatalogoTeste.Produto("IOGURTE NATURAL 170G", 3.50m) with { SolicitaLote = true }), 2m, null, Agora,
            lote: lote, orcamento: ItemOrc(2m, 3m));

        Assert.Equal((3m, 6m, lote), (item.PrecoUnitario, item.ValorBruto, item.Lote));
        Assert.NotNull(item.Orcamento);
    }

    [Fact]
    public void Pesavel_do_orcamento_leva_o_preco_por_quilo_dele_no_peso_e_o_peso_menor_encolhe_o_desconto()
    {
        var queijo = new ProdutoResolvido(
            CatalogoTeste.Produto("QUEIJO COALHO KG", 39.90m, unidade: "KG") with { BalancaTipo = TipoBalancaProduto.Peso, BalancaPlu = 123 });

        // O peso acima do orçamento (0,600 de 0,500): o serviço sobe a quantidade do orçamento na linha, e o preço por quilo
        // dele vale no peso todo.
        var acima = NovaVenda();
        acima.VincularOrcamento(Vinculo());
        var item = acima.AdicionarItem(queijo, 0.600m, null, Agora, orcamento: ItemOrc(0.500m, 36m) with { Quantidade = 0.600m });
        Assert.Equal((36m, 21.60m), (item.PrecoUnitario, item.ValorBruto));

        // O peso abaixo (0,400 de 0,500, R$ 1,00 de desconto no item): o desconto na proporção.
        var abaixo = NovaVenda();
        abaixo.VincularOrcamento(Vinculo());
        item = abaixo.AdicionarItem(queijo, 0.400m, null, Agora, orcamento: ItemOrc(0.500m, 36m, desconto: 1m));
        Assert.Equal((14.40m, 0.80m), (item.ValorBruto, item.DescontoItemOrcamento));
    }

    [Fact]
    public void Preco_digitado_do_orcamento_valido_e_o_dele_ate_a_quantidade_e_o_vencido_abre_o_dialogo()
    {
        var generico = new ProdutoResolvido(CatalogoTeste.Produto("PRODUTO GENÉRICO", 0m) with { Generico = true });
        var venda = NovaVenda();
        venda.VincularOrcamento(Vinculo());
        var item = venda.AdicionarItem(generico, 2m, null, Agora, orcamento: ItemOrc(2m, 15m));
        Assert.Equal((15m, 30m, OrigemPreco.Orcamento), (item.PrecoUnitario, item.ValorBruto, item.OrigemPreco));

        // Acima da quantidade do orçamento não há preço (o cadastro é zero): recusa e a linha fica; abaixo, encolhe.
        var recusa = Assert.Throws<RegraNegocioException>(() => venda.AlterarQuantidade(item.Sequencia, 3m, 0m));
        Assert.Contains("o preço é o do orçamento até a quantidade dele", recusa.Message, StringComparison.Ordinal);
        Assert.Equal(2m, item.Quantidade);
        venda.AlterarQuantidade(item.Sequencia, 1m, 0m);
        Assert.Equal(15m, item.ValorBruto);

        // O preço digitado junto do preço do orçamento é erro de quem chama.
        Assert.Throws<InvalidOperationException>(() =>
            venda.AdicionarItem(generico, 1m, null, Agora, precoDigitado: new PrecoDigitado(9m), orcamento: ItemOrc(1m, 15m)));

        // O vencido segue o cadastro: o preço vem do diálogo, com o vínculo.
        var vencida = NovaVenda();
        vencida.VincularOrcamento(Vinculo(vencido: true));
        var digitado = vencida.AdicionarItem(generico, 2m, null, Agora, precoDigitado: new PrecoDigitado(12m), orcamento: ItemOrc(2m, 15m, mantem: false));
        Assert.Equal((12m, 24m), (digitado.PrecoUnitario, digitado.ValorBruto));
        Assert.NotNull(digitado.Orcamento);
    }

    [Fact]
    public void Produto_de_preco_zero_sem_as_marcas_do_orcamento_valido_tambem_nao_passa_da_quantidade_dele()
    {
        // O cadastro foi a zero depois do orçamento, sem Genérico nem "Solicita preço PDV": entra com o preço do orçamento,
        // mas as unidades a mais sairiam a R$ 0,00 pelo cadastro.
        var semPreco = new ProdutoResolvido(CatalogoTeste.Produto("PRODUTO SEM PRECO", 0m));
        var venda = NovaVenda();
        venda.VincularOrcamento(Vinculo());
        var item = venda.AdicionarItem(semPreco, 1m, null, Agora, orcamento: ItemOrc(1m, 50m));
        Assert.Equal((50m, 50m, OrigemPreco.Orcamento), (item.PrecoUnitario, item.ValorBruto, item.OrigemPreco));

        var recusa = Assert.Throws<RegraNegocioException>(() => venda.AlterarQuantidade(item.Sequencia, 10m, 0m));
        Assert.Contains("o preço é o do orçamento até a quantidade dele", recusa.Message, StringComparison.Ordinal);
        Assert.Throws<RegraNegocioException>(() => venda.IncrementarUltimoItem(1, 0m));
        Assert.Equal((1m, 50m), (item.Quantidade, venda.Total));

        // O com preço no cadastro passa da quantidade, e o que passa vem do cadastro (o caso normal, sem a trava).
        var comPreco = venda.AdicionarItem(Produto(10m, "COM PRECO"), 1m, null, Agora, orcamento: ItemOrc(1m, 8m));
        venda.AlterarQuantidade(comPreco.Sequencia, 2m, 0m);
        Assert.Equal(18m, comPreco.ValorBruto);
    }

    [Fact]
    public void Combo_do_orcamento_vale_o_valor_dele_mais_os_acrescimos_e_conta_uma_vez_na_parcela()
    {
        var venda = NovaVenda();
        venda.VincularOrcamento(Vinculo(desconto: 10m, baseTotal: 200m));
        var combo = CatalogoTeste.ComboWhisky();

        // A quantidade de combos é a do orçamento (a importação não muda a quantidade do combo).
        Assert.Throws<InvalidOperationException>(() =>
            venda.AdicionarCombo(combo, [0, 1, 0], 2m, "0500", Agora, orcamento: ItemOrc(1m, 120m)));

        // 120,00 do orçamento (o cadastro é 129,90) + 2,00 da troca pelo MONSTER.
        var linhas = venda.AdicionarCombo(combo, [0, 1, 0], 1m, "0500", Agora, orcamento: ItemOrc(1m, 120m));
        Assert.Equal(122.00m, linhas.Sum(l => l.ValorBruto));
        Assert.All(linhas, l => Assert.NotNull(l.Orcamento));
        var outro = venda.AdicionarItem(Produto(40m, "OUTRO"), 2m, null, Agora, orcamento: ItemOrc(2m, 40m));
        Assert.Equal(10m, venda.DescontoOrcamento);

        // Uma unidade do outro: ficaram 120 + 40 = 160 dos 200 (as três linhas do combo contam uma vez): 8,00.
        venda.AlterarQuantidade(outro.Sequencia, 1m, 0m);
        Assert.Equal(8.00m, venda.DescontoOrcamento);
        Assert.Equal(122m + 40m - 8m, venda.Total);
    }

    [Fact]
    public void Venda_esvaziada_pelo_F4_sai_do_orcamento_e_com_item_avulso_fica_com_ele()
    {
        var venda = NovaVenda();
        venda.VincularOrcamento(Vinculo(desconto: 2m, baseTotal: 20m));
        var a = venda.AdicionarItem(Produto(10m), 1m, null, Agora, orcamento: ItemOrc(1m, 10m));
        var b = venda.AdicionarItem(Produto(10m, "OUTRO"), 1m, null, Agora, orcamento: ItemOrc(1m, 10m));

        // Com item na venda, nada muda; o último cancelado esvazia a venda, que sai do orçamento (a parcela vai a zero).
        _ = venda.CancelarItem(a.Sequencia, Operador, Agora, 0m);
        Assert.Equal(OrcamentoId, venda.OrcamentoId);
        _ = venda.CancelarItem(b.Sequencia, Operador, Agora, 0m);
        Assert.Null(venda.OrcamentoId);
        Assert.Equal((0m, 0m), (venda.DescontoOrcamento, venda.Total));

        // O avulso que fica segura a venda com o vínculo (a reserva só sai quando a venda esvazia, PDV 24.1).
        var comAvulso = NovaVenda();
        _ = comAvulso.AdicionarItem(Produto(3m, "AVULSO"), 1m, null, Agora);
        comAvulso.VincularOrcamento(Vinculo(desconto: 2m, baseTotal: 10m));
        var c = comAvulso.AdicionarItem(Produto(10m), 1m, null, Agora, orcamento: ItemOrc(1m, 10m));
        _ = comAvulso.CancelarItem(c.Sequencia, Operador, Agora, 0m);
        Assert.Equal(OrcamentoId, comAvulso.OrcamentoId);
        Assert.Equal((0m, 3m), (comAvulso.DescontoOrcamento, comAvulso.Total));
    }

    [Fact]
    public void F4_no_combo_que_esvazia_a_venda_tambem_sai_do_orcamento()
    {
        var venda = NovaVenda();
        venda.VincularOrcamento(Vinculo(desconto: 10m, baseTotal: 120m));
        var linhas = venda.AdicionarCombo(CatalogoTeste.ComboWhisky(), [0, 0, 0], 1m, "0500", Agora, orcamento: ItemOrc(1m, 120m));

        // O ramo do combo do F4 cancela o grupo inteiro e, com a venda vazia, tira o vínculo (a parcela vai a zero).
        _ = venda.CancelarItem(linhas[0].Sequencia, Operador, Agora, 0m);
        Assert.Empty(venda.ItensAtivos);
        Assert.Null(venda.OrcamentoId);
        Assert.Equal((0m, 0m), (venda.DescontoOrcamento, venda.Total));
    }

    [Fact]
    public void Desvincular_a_venda_sem_item_do_orcamento_devolve_o_vinculo()
    {
        var venda = NovaVenda();
        venda.VincularOrcamento(Vinculo(desconto: 2m, baseTotal: 20m));

        var vinculo = venda.DesvincularOrcamentoSemItens();
        Assert.Equal(OrcamentoId, vinculo!.OrcamentoId);
        Assert.Null(venda.OrcamentoId);
        Assert.Null(venda.DesvincularOrcamentoSemItens());

        // Com uma linha do orçamento viva, nada sai: nulo, e o vínculo e a parcela ficam.
        var comLinha = NovaVenda();
        comLinha.VincularOrcamento(Vinculo(desconto: 2m, baseTotal: 20m));
        _ = comLinha.AdicionarItem(Produto(10m), 2m, null, Agora, orcamento: ItemOrc(2m, 10m));
        Assert.Null(comLinha.DesvincularOrcamentoSemItens());
        Assert.Equal(OrcamentoId, comLinha.OrcamentoId);
        Assert.Equal((2m, 18m), (comLinha.DescontoOrcamento, comLinha.Total));
    }
}
