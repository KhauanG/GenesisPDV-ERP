using GenesisPDV.Core.Comum;
using GenesisPDV.Core.Precos;
using GenesisPDV.Core.Produtos;
using GenesisPDV.Core.Vendas;
using static GenesisPDV.Core.Tests.CatalogoTeste;
using static GenesisPDV.Core.Tests.Fixtures;

namespace GenesisPDV.Core.Tests;

/// <summary>
/// Etiqueta de balança EAN-13 de prefixo 2 e peso digitado (PDV 10.6, 10.7; 10.10, regras 1 a 7, e os critérios da
/// etiqueta e do peso; D126; Fase 3, F3-B21): o leitor puro (layout, enchimento, DV), o item por valor e por peso, as
/// recusas, a linha que não muda de quantidade e não agrupa, o preço base da etiqueta tipo Valor com o F8, o promocional,
/// o mix, o parcelado e o gelado, e o peso digitado com e sem a liberação. Massa inventada da 10.10.
/// </summary>
public class BalancaTests
{
    private static readonly ConfiguracaoBalanca Valor = ConfiguracaoBalanca.Padrao;
    private static readonly ConfiguracaoBalanca Peso = ConfiguracaoBalanca.Padrao with { PorValor = false };

    /// <summary>QUEIJO COALHO KG (PLU 123, <c>balanca_tipo = 'peso'</c>, varejo R$ 39,90).</summary>
    private static ProdutoVenda Queijo(TabelaPreco? precos = null, decimal preco = 39.90m) =>
        Produto("QUEIJO COALHO KG", preco, precos, unidade: "KG") with { BalancaTipo = TipoBalancaProduto.Peso, BalancaPlu = 123 };

    /// <summary>PRODUTO UN DA BALANÇA (PLU 456, unidade UN).</summary>
    private static ProdutoVenda ProdutoUn() =>
        Produto("PRODUTO UN DA BALANCA", 10.00m) with { BalancaTipo = TipoBalancaProduto.Peso, BalancaPlu = 456 };

    private static EtiquetaLida Lida(string codigo, ConfiguracaoBalanca configuracao)
    {
        var leitura = LeitorEtiqueta.Ler(codigo, configuracao);
        Assert.Equal(SituacaoLeitura.Lida, leitura.Situacao);
        return leitura.Etiqueta!;
    }

    private static Liberacao Carlos(string motivo = "Balança da loja com defeito") => new(Supervisor, 0m, motivo, Agora);

    // ------------------------------------------------ leitor (10.6)

    [Fact]
    public void O_leitor_le_o_plu_e_o_valor_ou_o_peso_do_layout_em_vigor()
    {
        Assert.Equal(new EtiquetaLida("2001230015909", 123, 15.90m, true), Lida("2001230015909", Valor));
        Assert.Equal(new EtiquetaLida("2001230015909", 123, 1.590m, false), Lida("2001230015909", Peso));
        Assert.Equal((456, 123.45m), (Lida("2004560123450", Valor).Plu, Lida("2004560123450", Valor).Valor));
        Assert.Equal(12.345m, Lida("2004560123450", Peso).Valor);

        // Código 4 e valor 5: lê o PLU 0123, ignora o enchimento 99 e lê 01590.
        var curto = Valor with { TamanhoCodigo = 4, TamanhoValor = 5 };
        Assert.Equal((123, 15.90m), (Lida("2012399015907", curto).Plu, Lida("2012399015907", curto).Valor));
        Assert.Equal(1.590m, Lida("2012399015907", curto with { PorValor = false }).Valor);
        Assert.Equal("R$ 15,90", Lida("2001230015909", Valor).Texto);
        Assert.Equal("1,590 kg", Lida("2001230015909", Peso).Texto);
    }

    [Fact]
    public void DV_invalido_e_ilegivel_e_o_que_nao_tem_o_formato_nao_e_etiqueta()
    {
        // O certo é 9 (o exemplo antigo da especificação, …5905, estava errado; F3-B19).
        Assert.Equal(SituacaoLeitura.Ilegivel, LeitorEtiqueta.Ler("2001230015905", Valor).Situacao);
        Assert.Equal(9, LeitorEtiqueta.DigitoVerificador("200123001590"));
        Assert.Equal(SituacaoLeitura.NaoEtiqueta, LeitorEtiqueta.Ler("7891149103102", Valor).Situacao);
        Assert.Equal(SituacaoLeitura.NaoEtiqueta, LeitorEtiqueta.Ler("200123001590", Valor).Situacao);
        Assert.Equal(SituacaoLeitura.NaoEtiqueta, LeitorEtiqueta.Ler("20012300159090", Valor).Situacao);
        Assert.Equal(SituacaoLeitura.NaoEtiqueta, LeitorEtiqueta.Ler("2001230O15909", Valor).Situacao);
        Assert.Equal(SituacaoLeitura.NaoEtiqueta, LeitorEtiqueta.Ler(null, Valor).Situacao);
        // Outro prefixo em vigor: o 2… não é etiqueta.
        Assert.Equal(SituacaoLeitura.NaoEtiqueta, LeitorEtiqueta.Ler("2001230015909", Valor with { Prefixo = "9" }).Situacao);
    }

    [Fact]
    public void Codigo_6_e_valor_6_nao_cabe_e_nenhum_codigo_e_etiqueta()
    {
        var naoCabe = Valor with { TamanhoCodigo = 6, TamanhoValor = 6 };
        Assert.False(naoCabe.Valida);
        Assert.Equal(SituacaoLeitura.NaoEtiqueta, LeitorEtiqueta.Ler("2001230015909", naoCabe).Situacao);
        Assert.True((Valor with { TamanhoCodigo = 6, TamanhoValor = 5 }).Valida);
        Assert.True((Valor with { TamanhoCodigo = 5, TamanhoValor = 6 }).Valida);
        Assert.False((Valor with { TamanhoCodigo = 3 }).Valida);
        Assert.False((Valor with { TamanhoValor = 7 }).Valida);
        Assert.False((Valor with { Prefixo = "22" }).Valida);
        Assert.False((Valor with { Prefixo = "A" }).Valida);
    }

    // ------------------------------------------------ item da etiqueta (10.6; regras 1 a 3)

    [Fact]
    public void Tipo_valor_inclui_o_valor_da_etiqueta_com_a_quantidade_pela_divisao()
    {
        var venda = NovaVenda();
        var item = venda.AdicionarEtiqueta(Lido(Queijo()), Lida("2001230015909", Valor), Agora);

        Assert.Equal(
            (0.398m, 39.90m, 39.90m, 15.90m, OrigemPreco.Balanca, OrigemEntradaItem.Etiqueta, "2001230015909", false, "KG"),
            (item.Quantidade, item.PrecoUnitario, item.PrecoTabela, item.ValorBruto, item.OrigemPreco, item.OrigemEntrada, item.CodigoLido,
                item.PesoDigitado, item.Unidade));
        // O valor não é refeito pela quantidade (arred2(0,398 × 39,90) = 15,88).
        Assert.Equal(15.90m, venda.Total);
        Assert.Equal(15.90m, item.ValorLiquido);
        Assert.True(item.EhEtiqueta);
        Assert.Equal(0m, item.ReducaoPrecoManual);
    }

    [Fact]
    public void Tipo_valor_arredonda_meio_para_cima()
    {
        var venda = NovaVenda();
        var item = venda.AdicionarEtiqueta(Lido(Queijo(preco: 40.00m)), Lida("2001230015701", Valor), Agora);

        // 15,70 ÷ 40,00 = 0,3925 → 0,393 (o bancário daria 0,392).
        Assert.Equal((0.393m, 15.70m), (item.Quantidade, item.ValorBruto));
    }

    [Fact]
    public void Tipo_peso_e_linha_comum_com_o_preco_da_11_3()
    {
        var venda = NovaVenda();
        var item = venda.AdicionarEtiqueta(Lido(Queijo()), Lida("2001230015909", Peso), Agora);

        Assert.Equal(
            (1.590m, 39.90m, 63.44m, OrigemPreco.Varejo, OrigemEntradaItem.Etiqueta, false),
            (item.Quantidade, item.PrecoUnitario, item.ValorBruto, item.OrigemPreco, item.OrigemEntrada, item.PesoDigitado));

        // Com o preço da loja, a origem é a da loja (11.3 passo 3).
        var daLoja = NovaVenda().AdicionarEtiqueta(Lido(Queijo(new TabelaPreco(PrecoVendaLoja: 38.00m))), Lida("2001230015909", Peso), Agora);
        Assert.Equal((38.00m, 60.42m, OrigemPreco.Loja), (daLoja.PrecoUnitario, daLoja.ValorBruto, daLoja.OrigemPreco));
    }

    [Fact]
    public void Produto_nao_fracionavel_entra_com_KG_no_item()
    {
        var venda = NovaVenda();
        var item = venda.AdicionarEtiqueta(Lido(ProdutoUn()), Lida("2004560123450", Peso), Agora);

        Assert.Equal((12.345m, "KG", 123.45m), (item.Quantidade, item.Unidade, item.ValorBruto));
        Assert.True(item.Fracionavel);
        // O produto peso com UN não é pesável (regra 5): vende por unidade, sem pedir peso.
        Assert.False(ProdutoUn().Pesavel);
        Assert.True(Queijo().Pesavel);
    }

    [Fact]
    public void As_recusas_da_regra_3()
    {
        var venda = NovaVenda();
        var zerada = Lida("2001230000004", Valor);
        Assert.Equal("Etiqueta de balança sem valor.", Assert.Throws<RegraNegocioException>(() => venda.AdicionarEtiqueta(Lido(Queijo()), zerada, Agora)).Message);
        Assert.Equal("Etiqueta de balança sem peso.",
            Assert.Throws<RegraNegocioException>(() => venda.AdicionarEtiqueta(Lido(Queijo()), Lida("2001230000004", Peso), Agora)).Message);

        var etiqueta = Lida("2001230015909", Valor);
        foreach (var produto in new[]
                 {
                     Queijo() with { Tipo = TipoProduto.Kit },
                     Queijo() with { Tipo = TipoProduto.ComComplementos },
                     Queijo() with { Generico = true },
                     Queijo() with { SolicitaPreco = true },
                 })
        {
            var erro = Assert.Throws<RegraNegocioException>(() => venda.AdicionarEtiqueta(Lido(produto), etiqueta, Agora));
            Assert.StartsWith("Produto não vendido por etiqueta de balança", erro.Message);
        }

        Assert.StartsWith("Produto sem preço — procure o supervisor",
            Assert.Throws<RegraNegocioException>(() => venda.AdicionarEtiqueta(Lido(Queijo(preco: 0m)), etiqueta, Agora)).Message);
        Assert.StartsWith("Produto inativo",
            Assert.Throws<RegraNegocioException>(() => venda.AdicionarEtiqueta(Lido(Queijo() with { Ativo = false }), etiqueta, Agora)).Message);

        // Quantidade calculada 0,000 (R$ 0,01 de um produto de R$ 39,90) ou acima de 9.999,999.
        Assert.Contains("fora de 0,001 a 9.999,999",
            Assert.Throws<RegraNegocioException>(() => venda.AdicionarEtiqueta(Lido(Queijo()), Lida("2001230000011", Valor), Agora)).Message);
        Assert.Contains("fora de 0,001 a 9.999,999",
            Assert.Throws<RegraNegocioException>(() => venda.AdicionarEtiqueta(Lido(Queijo(preco: 0.001m)), Lida("2001230015909", Valor), Agora)).Message);
        Assert.Empty(venda.Itens);
    }

    /// <summary>
    /// As recusas que não dependem do lote, sem a venda (a tela confere antes da lista dos lotes, para não pedir a liberação
    /// do vencido à toa): as mesmas da inclusão, com o preço do snapshot da venda quando o produto já entrou nela.
    /// </summary>
    [Fact]
    public void As_recusas_que_nao_dependem_do_lote_saem_antes_da_venda()
    {
        var etiqueta = Lida("2001230015909", Valor);
        Venda.ValidarEtiqueta(Queijo(), etiqueta);
        Venda.ValidarEtiqueta(Queijo(), Lida("2001230015909", Peso));
        Assert.Equal("Etiqueta de balança sem valor.",
            Assert.Throws<RegraNegocioException>(() => Venda.ValidarEtiqueta(Queijo(), Lida("2001230000004", Valor))).Message);
        Assert.StartsWith("Produto não vendido por etiqueta de balança",
            Assert.Throws<RegraNegocioException>(() => Venda.ValidarEtiqueta(Queijo() with { SolicitaPreco = true }, etiqueta)).Message);
        Assert.StartsWith("Produto sem preço — procure o supervisor",
            Assert.Throws<RegraNegocioException>(() => Venda.ValidarEtiqueta(Queijo(preco: 0m), etiqueta)).Message);
        Assert.Contains("fora de 0,001 a 9.999,999",
            Assert.Throws<RegraNegocioException>(() => Venda.ValidarEtiqueta(Queijo(preco: 0.001m), etiqueta)).Message);

        // O snapshot é o preço da venda: o de preço zero nele recusa, e a conta da quantidade é com o preço dele.
        Assert.StartsWith("Produto sem preço — procure o supervisor",
            Assert.Throws<RegraNegocioException>(() => Venda.ValidarEtiqueta(Queijo(), etiqueta, Queijo(preco: 0m))).Message);
        Assert.Contains("fora de 0,001 a 9.999,999",
            Assert.Throws<RegraNegocioException>(() => Venda.ValidarEtiqueta(Queijo(), etiqueta, Queijo(preco: 0.001m))).Message);
        Venda.ValidarEtiqueta(Queijo(preco: 0.001m), etiqueta, Queijo());
    }

    // ------------------------------------------------ a linha da etiqueta (regra 7)

    [Fact]
    public void A_linha_da_etiqueta_nao_muda_a_quantidade_e_se_cancela_inteira()
    {
        var venda = NovaVenda();
        var item = venda.AdicionarEtiqueta(Lido(Queijo()), Lida("2001230015909", Peso), Agora);

        Assert.Equal(Venda.MensagemQuantidadeEtiqueta,
            Assert.Throws<RegraNegocioException>(() => venda.AlterarQuantidade(item.Sequencia, 2m, 0m)).Message);
        Assert.Equal(Venda.MensagemQuantidadeEtiqueta, Assert.Throws<RegraNegocioException>(() => venda.IncrementarUltimoItem(1, 0m)).Message);
        Assert.Equal(Venda.MensagemQuantidadeEtiqueta, Assert.Throws<RegraNegocioException>(() => venda.IncrementarUltimoItem(-1, 0m)).Message);
        Assert.False(Venda.QuantidadeAceita(item, 1m));
        Assert.Throws<RegraNegocioException>(() => venda.CancelarItem(item.Sequencia, Operador, Agora, 0m, quantidade: 0.5m));
        Assert.Equal(1.590m, item.Quantidade);

        Assert.Null(venda.CancelarItem(item.Sequencia, Operador, Agora, 0m, quantidade: 1.590m));
        Assert.True(item.Cancelado);
    }

    [Fact]
    public void Duas_etiquetas_iguais_dao_duas_linhas_e_o_bipe_normal_nao_agrupa_na_etiqueta()
    {
        var venda = NovaVenda();
        var un = ProdutoUn();
        var primeira = venda.AdicionarEtiqueta(Lido(un), Lida("2004560123450", Peso), Agora);
        var segunda = venda.AdicionarEtiqueta(Lido(un), Lida("2004560123450", Peso), Agora);
        // "Agrupa produtos" ligado: o bipe do mesmo produto (UN) não soma na linha da etiqueta.
        var avulso = venda.AdicionarItem(Lido(un), 1m, "0456", Agora, agrupar: true);

        Assert.Equal(3, venda.ItensAtivos.Count());
        Assert.Equal([1, 2, 3], new[] { primeira, segunda, avulso }.Select(i => i.Sequencia));
        Assert.Equal((12.345m, 1m), (primeira.Quantidade, avulso.Quantidade));
    }

    [Fact]
    public void Tipo_valor_usa_o_preco_base_com_o_F8_o_atacado_e_o_promocional()
    {
        // Atacado R$ 35,00 sem quantidade mínima e a venda já no Atacado (F8): 0,398 a 39,90, nunca 0,454 (15,90 ÷ 35,00).
        var comAtacado = Queijo(new TabelaPreco(PrecoAtacado: 35.00m));
        var noAtacado = NovaVenda();
        noAtacado.AlterarTipoPreco(TipoPrecoVenda.Atacado, temPermissaoAtacado: true);
        var item = noAtacado.AdicionarEtiqueta(Lido(comAtacado), Lida("2001230015909", Valor), Agora);
        Assert.Equal((0.398m, 39.90m, 15.90m, OrigemPreco.Balanca), (item.Quantidade, item.PrecoUnitario, item.ValorBruto, item.OrigemPreco));

        // Bipada antes do F8: a mesma quantidade, e o F8 não a muda.
        var antes = NovaVenda();
        var linha = antes.AdicionarEtiqueta(Lido(comAtacado), Lida("2001230015909", Valor), Agora);
        antes.AlterarTipoPreco(TipoPrecoVenda.Atacado, temPermissaoAtacado: true);
        Assert.Equal((0.398m, 39.90m, 15.90m, OrigemPreco.Balanca), (linha.Quantidade, linha.PrecoUnitario, linha.ValorBruto, linha.OrigemPreco));

        // Promocional vigente de R$ 34,90: também 0,398 a 39,90.
        var promocional = Queijo(new TabelaPreco(PrecoPromocional: 34.90m));
        var comPromocao = NovaVenda().AdicionarEtiqueta(Lido(promocional), Lida("2001230015909", Valor), Agora);
        Assert.Equal((0.398m, 39.90m, 15.90m), (comPromocao.Quantidade, comPromocao.PrecoUnitario, comPromocao.ValorBruto));
    }

    [Fact]
    public void Tipo_valor_nao_muda_com_o_mix_o_parcelado_nem_o_gelado()
    {
        var mix = Mix(ModoPrecoGrupo.Grupo, precoFaixa12: 29.90m);
        var queijo = Queijo(new TabelaPreco(Grupo: mix, PrecoParcelado: 42.00m, AcrescimoGelada: 1.00m));
        var venda = VendaPreco(usaPrecoVolume: true);
        var etiqueta = venda.AdicionarEtiqueta(Lido(queijo), Lida("2001230015909", Valor), Agora);
        // O mix completado depois (12 do grupo): a linha da etiqueta fica.
        venda.AdicionarItem(Lido(queijo), 12m, "123", Agora);
        Assert.Equal((0.398m, 39.90m, 15.90m), (etiqueta.Quantidade, etiqueta.PrecoUnitario, etiqueta.ValorBruto));

        Assert.Throws<RegraNegocioException>(() => venda.AlternarGelado(etiqueta.Sequencia));
        Assert.Throws<RegraNegocioException>(() => venda.AlterarPrecoItem(etiqueta.Sequencia, 30.00m, 100m));

        venda.IniciarPagamento();
        venda.AplicarPrecoParcelado();
        Assert.Equal((39.90m, 15.90m, OrigemPreco.Balanca), (etiqueta.PrecoUnitario, etiqueta.ValorBruto, etiqueta.OrigemPreco));
    }

    [Fact]
    public void Etiqueta_com_lote_vencido_exige_a_liberacao()
    {
        var venda = Venda.Iniciar(Guid.CreateVersion7(), 1, Contexto with { FusoHorario = "America/Sao_Paulo" }, Operador, Agora);
        var vencido = new LoteItem(Guid.CreateVersion7(), "L-A", new DateOnly(2026, 10, 1));
        var etiqueta = Lida("2001230015909", Valor);
        Assert.Throws<RegraNegocioException>(() => venda.AdicionarEtiqueta(Lido(Queijo()), etiqueta, Agora, vencido));

        var item = venda.AdicionarEtiqueta(Lido(Queijo()), etiqueta, Agora, vencido, new AutorizacaoVencido("Cliente ciente", Carlos("Cliente ciente")));
        Assert.Equal(vencido, item.Lote);
        Assert.Equal([(AcaoLiberacao.LoteVencido, (Guid?)item.Id)], venda.Liberacoes.Select(l => (l.Acao, l.ItemVendaId)));
    }

    // ------------------------------------------------ peso digitado (10.7; regras 5 e 6)

    [Fact]
    public void Peso_digitado_com_a_liberacao_grava_a_marca_a_origem_e_a_linha_peso_manual()
    {
        var venda = NovaVenda();
        var item = venda.AdicionarItem(Lido(Queijo()), 0.750m, "123", Agora, agrupar: true, pesoDigitado: new AutorizacaoPeso(Carlos()));

        // arred2(0,750 × 39,90) = 29,925 → 29,93.
        Assert.Equal((0.750m, 29.93m, true, OrigemEntradaItem.Teclado), (item.Quantidade, item.ValorBruto, item.PesoDigitado, item.OrigemEntrada));
        var liberacao = Assert.Single(venda.Liberacoes);
        Assert.Equal((AcaoLiberacao.PesoManual, (Guid?)item.Id, Supervisor, (decimal?)null), (liberacao.Acao, liberacao.ItemVendaId, liberacao.AutorizadoPorId, liberacao.ValorPct));

        // Com a permissão (o Encarregado), sem PIN: a marca sem a liberação.
        var proprio = venda.AdicionarItem(Lido(Queijo()), 0.500m, "123", Agora, pesoDigitado: new AutorizacaoPeso());
        Assert.True(proprio.PesoDigitado);
        Assert.Single(venda.Liberacoes);
        Assert.NotEqual(item.Sequencia, proprio.Sequencia);
    }

    [Fact]
    public void Peso_digitado_so_do_pesavel_e_com_o_peso_valido()
    {
        var venda = NovaVenda();
        Assert.Throws<RegraNegocioException>(() => venda.AdicionarItem(Lido(ProdutoUn()), 1m, "456", Agora, pesoDigitado: new AutorizacaoPeso()));
        Assert.Throws<RegraNegocioException>(() => venda.AdicionarItem(Lido(Queijo()), 0.750m, "123", Agora, pesoDigitado: new AutorizacaoPeso(Carlos(" "))));
        Assert.Empty(venda.Itens);
        Assert.Empty(venda.Liberacoes);

        // KG com balanca_tipo = 'nao_usa': a quantidade digitada é livre (10.1), sem a marca.
        var livre = venda.AdicionarItem(Lido(Queijo() with { BalancaTipo = TipoBalancaProduto.NaoUsa }), 0.750m, "123", Agora);
        Assert.False(livre.PesoDigitado);
        Assert.False(venda.Pesavel(livre));

        Assert.Null(RegrasPeso.MotivoPesoInvalido(0.750m));
        Assert.Null(RegrasPeso.MotivoPesoInvalido(9999.999m));
        Assert.NotNull(RegrasPeso.MotivoPesoInvalido(0m));
        Assert.NotNull(RegrasPeso.MotivoPesoInvalido(-0.5m));
        Assert.NotNull(RegrasPeso.MotivoPesoInvalido(0.7505m));
        Assert.NotNull(RegrasPeso.MotivoPesoInvalido(10000m));
        Assert.Equal("Peso digitado — QUEIJO COALHO KG 0,750 kg", RegrasPeso.TextoLiberacao("QUEIJO COALHO KG", 0.750m));
    }

    [Fact]
    public void O_F3_que_aumenta_a_linha_pesavel_e_peso_digitado_e_o_que_diminui_nao()
    {
        var venda = NovaVenda();
        var item = venda.AdicionarItem(Lido(Queijo()), 0.750m, "123", Agora, pesoDigitado: new AutorizacaoPeso());
        Assert.True(venda.Pesavel(item));

        venda.AlterarQuantidade(item.Sequencia, 1.000m, 0m, new AutorizacaoPeso(Carlos()));
        Assert.Equal((1.000m, 39.90m, true), (item.Quantidade, item.ValorBruto, item.PesoDigitado));
        Assert.Equal([AcaoLiberacao.PesoManual], venda.Liberacoes.Select(l => l.Acao));

        // Diminuir não é peso digitado (é o cancelamento parcial da 13.1).
        Assert.Throws<RegraNegocioException>(() => venda.AlterarQuantidade(item.Sequencia, 0.500m, 0m, new AutorizacaoPeso()));
        venda.AlterarQuantidade(item.Sequencia, 0.500m, 0m);
        Assert.Equal(0.500m, item.Quantidade);

        // A recusa desfaz tudo: a marca e a liberação ficam como estavam.
        var outro = venda.AdicionarItem(Lido(Queijo() with { BalancaTipo = TipoBalancaProduto.NaoUsa }), 0.750m, "123", Agora);
        Assert.Throws<RegraNegocioException>(() => venda.AlterarQuantidade(outro.Sequencia, 1.000m, 0m, new AutorizacaoPeso(Carlos())));
        Assert.False(outro.PesoDigitado);
        Assert.Single(venda.Liberacoes);
    }
}
