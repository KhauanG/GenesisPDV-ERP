using GenesisPDV.Core.Precos;
using GenesisPDV.Core.Produtos;

namespace GenesisPDV.Core.Tests;

/// <summary>
/// As regras da consulta de preço e da tabela de preços (PDV 27.1, 27.2; Fase 3, F3-B26): as faixas que valem na loja (a da
/// loja sobre a geral, como no <see cref="MotorPreco.Faixa"/>), sem faixas e sem o mix por grupo quando a loja não usa preço
/// por volume, a embalagem sem preço próprio pelo fator × o varejo da loja, o promocional vigente só quando menor e os textos
/// das colunas que a tela e a impressão usam iguais.
/// </summary>
public class ConsultaPrecosTests
{
    private static readonly Guid Loja = Guid.Parse("019a0005-0000-7000-8000-000000000001");
    private static readonly Guid OutraLoja = Guid.Parse("019a0005-0000-7000-8000-000000000002");
    private static readonly DateTimeOffset Agora = new(2026, 12, 1, 15, 0, 0, TimeSpan.Zero);
    private static readonly TimeZoneInfo Fuso = TimeZoneInfo.FindSystemTimeZoneById("America/Sao_Paulo");

    private static ProdutoVenda Produto(TabelaPreco tabela) =>
        new(Guid.Parse("019a0001-0000-7000-8000-000000000123"), 123, "0123", "CERV BRAHMA LT 350ML", "UN", 3.49m) { Precos = tabela };

    [Fact]
    public void A_faixa_da_loja_vale_sobre_a_geral_e_a_de_outra_loja_fica_fora()
    {
        var faixas = RegrasConsultaPreco.FaixasDaLoja(
            [
                new FaixaPreco(6m, 11m, 2.29m),
                new FaixaPreco(12m, null, 2.10m),
                new FaixaPreco(12m, null, 1.99m, Loja),
                new FaixaPreco(24m, null, 1.50m, OutraLoja),
            ],
            Loja);
        Assert.Equal("6 a 11: 2,29; 12+: 1,99", RegrasConsultaPreco.TextoFaixas(faixas));
    }

    /// <summary>Em cada quantidade, o trecho mostrado que a contém tem o preço que o <see cref="MotorPreco.Faixa"/> escolhe.</summary>
    private static void ConfereComOMotor(IReadOnlyList<FaixaPreco> faixas, IReadOnlyList<FaixaExibida> trechos, IEnumerable<decimal> quantidades)
    {
        foreach (var q in quantidades)
        {
            var mostrada = trechos.Where(t =>
                    (t.InicioExclusivo ? q > t.QuantidadeInicial : q >= t.QuantidadeInicial)
                    && (t.QuantidadeFinal is not { } fim || (t.FimExclusivo ? q < fim : q <= fim)))
                .ToList();
            Assert.True(mostrada.Count <= 1, $"{q}: mais de um trecho");
            Assert.Equal(MotorPreco.Faixa(faixas, q, Loja)?.Preco, mostrada.SingleOrDefault()?.Preco);
        }
    }

    [Fact]
    public void A_faixa_geral_volta_a_valer_acima_do_fim_da_faixa_da_loja_como_na_venda()
    {
        // A geral 6+ e a da loja 6 a 11: na venda de 12, nenhuma da loja cobre, e a geral 6+ cobra 4,60.
        FaixaPreco[] faixas = [new(6m, null, 4.60m), new(6m, 11m, 4.50m, Loja)];
        var inteira = RegrasConsultaPreco.FaixasDaLoja(faixas, Loja, quantidadeInteira: true);
        Assert.Equal("6 a 11: 4,50; 12+: 4,60", RegrasConsultaPreco.TextoFaixas(inteira));
        ConfereComOMotor(faixas, inteira, Enumerable.Range(1, 40).Select(q => (decimal)q));
        Assert.Equal(4.60m, MotorPreco.Faixa(faixas, 12m, Loja)!.Preco);

        // Na quantidade fracionada (o KG, a soma de um mix), o corte aparece como é.
        var fracionada = RegrasConsultaPreco.FaixasDaLoja(faixas, Loja);
        Assert.Equal("6 a 11: 4,50; acima de 11: 4,60", RegrasConsultaPreco.TextoFaixas(fracionada));
        ConfereComOMotor(faixas, fracionada, Enumerable.Range(1, 400).Select(q => q / 10m));

        // A da loja no meio da geral: a geral antes e depois dela.
        FaixaPreco[] meio = [new(1m, null, 5.00m), new(6m, 11m, 4.50m, Loja), new(24m, null, 4.00m, OutraLoja)];
        var trechos = RegrasConsultaPreco.FaixasDaLoja(meio, Loja, quantidadeInteira: true);
        Assert.Equal("1 a 5: 5,00; 6 a 11: 4,50; 12+: 5,00", RegrasConsultaPreco.TextoFaixas(trechos));
        ConfereComOMotor(meio, trechos, Enumerable.Range(1, 40).Select(q => (decimal)q));
        var cortadas = RegrasConsultaPreco.FaixasDaLoja(meio, Loja);
        Assert.Equal("1 a menos de 6: 5,00; 6 a 11: 4,50; acima de 11: 5,00", RegrasConsultaPreco.TextoFaixas(cortadas));
        ConfereComOMotor(meio, cortadas, Enumerable.Range(1, 400).Select(q => q / 10m));

        // As gerais que se tocam no limite: vale a de maior início, como no motor.
        FaixaPreco[] tocam = [new(1m, 6m, 5.00m), new(6m, null, 4.00m)];
        Assert.Equal("1 a 5: 5,00; 6+: 4,00", RegrasConsultaPreco.TextoFaixas(RegrasConsultaPreco.FaixasDaLoja(tocam, Loja, quantidadeInteira: true)));
    }

    [Fact]
    public void A_consulta_corta_a_faixa_pela_quantidade_inteira_so_no_produto_que_nao_fraciona()
    {
        var tabela = new TabelaPreco(Faixas: [new FaixaPreco(6m, null, 3.29m), new FaixaPreco(6m, 11m, 3.19m, Loja)]);
        Assert.Equal("6 a 11: 3,19; 12+: 3,29", RegrasConsultaPreco.TextoFaixas(RegrasConsultaPreco.De(Produto(tabela), Loja, true).Faixas));

        var kg = Produto(tabela) with { Unidade = "KG" };
        Assert.Equal("6 a 11: 3,19; acima de 11: 3,29", RegrasConsultaPreco.TextoFaixas(RegrasConsultaPreco.De(kg, Loja, true).Faixas));
        var balanca = Produto(tabela) with { BalancaTipo = TipoBalancaProduto.Unidade };
        Assert.Equal("6 a 11: 3,19; acima de 11: 3,29", RegrasConsultaPreco.TextoFaixas(RegrasConsultaPreco.De(balanca, Loja, true).Faixas));
        // No mix do modo "produto" as faixas do produto valem pela soma do grupo.
        var mix = Produto(tabela with { Grupo = new GrupoPrecoQuantidade(Guid.CreateVersion7(), "MIX", ModoPrecoGrupo.Produto) });
        Assert.Equal("6 a 11: 3,19; acima de 11: 3,29", RegrasConsultaPreco.TextoFaixas(RegrasConsultaPreco.De(mix, Loja, true).Faixas));

        // As do mix do modo "grupo" (pela soma do grupo) também ficam como são.
        var grupo = new GrupoPrecoQuantidade(
            Guid.CreateVersion7(), "MIX LATAS", ModoPrecoGrupo.Grupo, Faixas: [new FaixaPreco(12m, null, 2.89m), new FaixaPreco(12m, 23m, 2.79m, Loja)]);
        Assert.Equal(
            "MIX LATAS 12 a 23: 2,79; acima de 23: 2,89",
            RegrasConsultaPreco.TextoMix(RegrasConsultaPreco.De(Produto(new TabelaPreco(Grupo: grupo)), Loja, true)));
    }

    [Fact]
    public void Sem_preco_por_volume_as_faixas_e_o_mix_por_grupo_nao_aparecem()
    {
        var grupo = new GrupoPrecoQuantidade(Guid.CreateVersion7(), "MIX LATAS", ModoPrecoGrupo.Grupo, Faixas: [new FaixaPreco(12m, null, 2.89m)]);
        var produto = Produto(new TabelaPreco(Faixas: [new FaixaPreco(6m, null, 3.29m)], Grupo: grupo));

        var sem = RegrasConsultaPreco.De(produto, Loja, usaPrecoVolume: false);
        Assert.Empty(sem.Faixas);
        Assert.Equal("MIX LATAS", RegrasConsultaPreco.TextoMix(sem));

        var com = RegrasConsultaPreco.De(produto, Loja, usaPrecoVolume: true);
        Assert.Equal("6+: 3,29", RegrasConsultaPreco.TextoFaixas(com.Faixas));
        Assert.Equal("MIX LATAS 12+: 2,89", RegrasConsultaPreco.TextoMix(com));

        // O grupo inativo não vale na venda (3.6.13): some da consulta.
        var inativo = RegrasConsultaPreco.De(Produto(new TabelaPreco(Grupo: grupo with { Ativo = false })), Loja, usaPrecoVolume: true);
        Assert.Null(inativo.Mix);
    }

    [Fact]
    public void A_embalagem_sem_preco_proprio_e_o_fator_vezes_o_varejo_da_loja()
    {
        var produto = Produto(new TabelaPreco(
            PrecoVendaLoja: 3.29m,
            Embalagens: [new EmbalagemPreco(Guid.CreateVersion7(), 12m, 37.90m, "FD"), new EmbalagemPreco(Guid.CreateVersion7(), 6m, null, "PC")]));
        var p = RegrasConsultaPreco.De(produto, Loja, usaPrecoVolume: false);
        Assert.Equal(3.29m, p.PrecoBase);
        Assert.Equal("PC 6: 19,74; FD 12: 37,90", RegrasConsultaPreco.TextoEmbalagens(p));
        Assert.Equal([false, true], p.Embalagens.Select(e => e.PrecoProprio));
    }

    [Fact]
    public void O_atacado_mostra_a_quantidade_minima_e_o_zero_nao_conta()
    {
        Assert.Equal("3,19 (12+)", RegrasConsultaPreco.TextoAtacado(RegrasConsultaPreco.De(
            Produto(new TabelaPreco(PrecoAtacado: 3.19m, QtdMinimaAtacado: 12m)), Loja, false)));
        Assert.Equal("3,19", RegrasConsultaPreco.TextoAtacado(RegrasConsultaPreco.De(Produto(new TabelaPreco(PrecoAtacado: 3.19m)), Loja, false)));
        var zero = RegrasConsultaPreco.De(Produto(new TabelaPreco(PrecoAtacado: 0m, QtdMinimaAtacado: 12m, PrecoPromocional: 0m)), Loja, false);
        Assert.Equal(string.Empty, RegrasConsultaPreco.TextoAtacado(zero));
        Assert.Null(zero.Promocional);
    }

    [Fact]
    public void O_promocional_da_tabela_so_vigente_e_menor_e_a_consulta_mostra_a_vigencia()
    {
        var inicio = new DateTimeOffset(2026, 12, 5, 11, 0, 0, TimeSpan.Zero);
        var fim = new DateTimeOffset(2026, 12, 10, 23, 0, 0, TimeSpan.Zero);
        var futura = RegrasConsultaPreco.De(Produto(new TabelaPreco(PrecoPromocional: 2.99m, PromocaoInicio: inicio, PromocaoFim: fim)), Loja, false);
        Assert.Null(futura.PromocionalVigente(Agora));
        Assert.Equal("de 05/12/2026 08:00 a 10/12/2026 20:00 (ainda não começou)", RegrasConsultaPreco.TextoVigencia(futura, Agora, Fuso));
        Assert.Equal(string.Empty, RegrasConsultaPreco.Linha(futura, Agora).Promocional);

        var vigente = RegrasConsultaPreco.De(Produto(new TabelaPreco(PrecoPromocional: 2.99m, PromocaoFim: fim)), Loja, false);
        Assert.Equal(2.99m, vigente.PromocionalVigente(Agora));
        Assert.Equal("até 10/12/2026 20:00 (vigente)", RegrasConsultaPreco.TextoVigencia(vigente, Agora, Fuso));
        Assert.EndsWith("(encerrada)", RegrasConsultaPreco.TextoVigencia(vigente, fim.AddMinutes(1), Fuso), StringComparison.Ordinal);

        // Maior que o varejo da loja: não vale na venda, nem na tabela.
        var maior = RegrasConsultaPreco.De(Produto(new TabelaPreco(PrecoPromocional: 3.99m)), Loja, false);
        Assert.Null(maior.PromocionalVigente(Agora));
        Assert.Equal("sem prazo (vigente, mas não menor que o varejo)", RegrasConsultaPreco.TextoVigencia(maior, Agora, Fuso));
    }

    [Fact]
    public void As_colunas_da_linha_sao_as_preenchidas_na_ordem_da_tela()
    {
        var produto = Produto(new TabelaPreco(
            PrecoVendaLoja: 3.29m,
            PrecoPromocional: 2.99m,
            PrecoAtacado: 3.19m,
            QtdMinimaAtacado: 12m,
            Embalagens: [new EmbalagemPreco(Guid.CreateVersion7(), 12m, 37.90m, "FD")]));
        var linha = RegrasConsultaPreco.Linha(RegrasConsultaPreco.De(produto, Loja, false), Agora);
        Assert.Equal("0123", linha.Codigo);
        Assert.Equal(
            ["UN Varejo 3,49", "Loja 3,29", "Promo 2,99", "Atac 3,19 (12+)", "Emb FD 12: 37,90"],
            linha.Colunas());
        Assert.Equal(200, RegrasConsultaPreco.LinhasSemConfirmacao);
    }
}
