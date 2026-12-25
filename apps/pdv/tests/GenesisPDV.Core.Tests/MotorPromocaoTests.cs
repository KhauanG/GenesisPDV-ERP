using System.Globalization;
using System.Text.Json;
using GenesisPDV.Core.Comum;
using GenesisPDV.Core.Numeros;
using GenesisPDV.Core.Precos;
using GenesisPDV.Core.Vendas;

namespace GenesisPDV.Core.Tests;

/// <summary>
/// Motor de promoções (PDV 11.4; Fase 3, F3-B35): os vetores (<c>packages/shared/testes/precos/promocoes.vetores.json</c>,
/// cujas promoções o <c>promocoes.spec.ts</c> confere que o ERP grava), as propriedades em vendas sorteadas, a leitura dos
/// <c>parametros</c> e as linhas que nunca recebem promoção.
/// </summary>
public class MotorPromocaoTests
{
    private static readonly TimeZoneInfo Fuso = DiaOperacional.ObterFuso(DiaOperacional.FusoPadrao);
    private static readonly Guid Loja = CatalogoTeste.Loja1;
    private static readonly Guid Pix = Id(900_001);
    private static readonly Guid Bebidas = Id(800_001);

    private static readonly JsonElement Vetor = JsonDocument.Parse(
        File.ReadAllText(Path.Combine(AppContext.BaseDirectory, "fixtures", "precos", "promocoes.vetores.json"))).RootElement;

    // ---------------------------------------------------------------- vetores

    public static TheoryData<string> Casos()
    {
        var casos = new TheoryData<string>();
        foreach (var caso in Vetor.GetProperty("casos").EnumerateArray())
        {
            casos.Add(caso.GetProperty("nome").GetString()!);
        }

        return casos;
    }

    [Theory]
    [MemberData(nameof(Casos))]
    public void Vetores_do_motor(string nome)
    {
        var caso = Vetor.GetProperty("casos").EnumerateArray().Single(c => c.GetProperty("nome").GetString() == nome);
        var ids = new Apelidos();
        var linhas = caso.GetProperty("linhas").EnumerateArray().Select(l => new LinhaPromocao(
            l.GetProperty("sequencia").GetInt32(),
            ids.De(l.GetProperty("produto")),
            Valor(l.GetProperty("quantidade")),
            Valor(l.GetProperty("preco_unitario")),
            Valor(l.GetProperty("valor_bruto")),
            l.TryGetProperty("desconto_item", out var d) ? Valor(d) : 0m)
        {
            Categorias = LinhaPromocao.CategoriasDosCaminhos(
                Lista(l, "categorias").Select(c => string.Join('/', c.GetString()!.Split('/').Select(ids.De)))),
        }).ToList();
        var promocoes = caso.GetProperty("promocoes").EnumerateArray().Select((p, i) => Ler(p, Id(i + 1), ids)).ToList();
        var contexto = new ContextoPromocao(
            Instante(caso.GetProperty("agora"))!.Value,
            Fuso,
            Loja,
            caso.GetProperty("forma") is { ValueKind: JsonValueKind.String } forma ? ids.De(forma) : null);

        var r = MotorPromocao.Avaliar(linhas, promocoes, contexto);

        var esperado = caso.GetProperty("esperado").EnumerateArray().Select(e => (
            e.GetProperty("sequencia").GetInt32(), e.GetProperty("promocao").GetString()!, Valor(e.GetProperty("valor"))));
        Assert.Equal(esperado, r.Linhas.OrderBy(l => l.Key).Select(l => (l.Key, promocoes.Single(p => p.Id == l.Value.PromocaoId).Nome, l.Value.Valor)));
        Conferir(linhas, r);
    }

    private static Promocao Ler(JsonElement p, Guid id, Apelidos ids)
    {
        // A forma por apelido vira id antes da leitura: o motor lê o texto de `parametros` como ele desce.
        var tipo = p.GetProperty("tipo").GetString()!;
        var parametros = p.GetProperty("parametros").GetRawText();
        if (tipo == TipoPromocao.FormaPagamento)
        {
            var forma = p.GetProperty("parametros").GetProperty("forma_pagamento_id");
            parametros = parametros.Replace(forma.GetRawText(), $"\"{ids.De(forma)}\"", StringComparison.Ordinal);
        }

        var regra = RegraPromocao.Ler(tipo, parametros);
        Assert.NotNull(regra);
        var itens = p.GetProperty("itens").EnumerateArray().ToList();
        return new Promocao(id, p.GetProperty("nome").GetString()!, regra)
        {
            Inicio = p.TryGetProperty("inicio", out var inicio) ? Instante(inicio) : null,
            Fim = p.TryGetProperty("fim", out var fim) ? Instante(fim) : null,
            DiasSemana = p.TryGetProperty("diasSemana", out var dias) ? [.. dias.EnumerateArray().Select(d => d.GetInt16())] : null,
            HoraInicio = p.TryGetProperty("horaInicio", out var de) ? TimeOnly.Parse(de.GetString()!, CultureInfo.InvariantCulture) : null,
            HoraFim = p.TryGetProperty("horaFim", out var ate) ? TimeOnly.Parse(ate.GetString()!, CultureInfo.InvariantCulture) : null,
            Lojas = p.TryGetProperty("lojas", out var lojas)
                ? [.. lojas.EnumerateArray().Select(l => l.GetString() == "loja" ? Loja : CatalogoTeste.Loja2)]
                : null,
            Prioridade = p.TryGetProperty("prioridade", out var prioridade) ? prioridade.GetInt16() : (short)0,
            Ativo = !p.TryGetProperty("ativo", out var ativo) || ativo.GetBoolean(),
            Produtos = itens.Where(i => i.TryGetProperty("produto", out _)).Select(i => ids.De(i.GetProperty("produto"))).ToHashSet(),
            Categorias = itens.Where(i => i.TryGetProperty("categoria", out _)).Select(i => ids.De(i.GetProperty("categoria"))).ToHashSet(),
        };
    }

    // ---------------------------------------------------------------- propriedades

    [Fact]
    public void Propriedade_soma_exata_liquido_minimo_e_deterministico_em_vendas_sorteadas()
    {
        var sorteio = new Random(20261224);
        var comDesconto = 0;
        for (var n = 0; n < 3_000; n++)
        {
            var linhas = SortearLinhas(sorteio, sorteio.Next(1, 25), centavos: n % 3 == 0);
            var promocoes = Enumerable.Range(1, sorteio.Next(1, 12)).Select(i => SortearPromocao(sorteio, i)).ToList();
            var contexto = Contexto(sorteio.Next(2) == 0 ? Pix : null);

            var r = MotorPromocao.Avaliar(linhas, promocoes, contexto);
            Conferir(linhas, r);
            comDesconto += r.Linhas.Count > 0 ? 1 : 0;

            var embaralhado = MotorPromocao.Avaliar(
                linhas.OrderBy(_ => sorteio.Next()).ToList(), promocoes.OrderBy(_ => sorteio.Next()).ToList(), contexto);
            Assert.Equal(r.Linhas.OrderBy(l => l.Key), embaralhado.Linhas.OrderBy(l => l.Key));
            Assert.Equal(
                r.Aplicadas.Select(a => (a.Promocao.Id, a.Valor, string.Join(',', a.Sequencias))),
                embaralhado.Aplicadas.Select(a => (a.Promocao.Id, a.Valor, string.Join(',', a.Sequencias))));
        }

        Assert.True(comDesconto > 2_000, $"só {comDesconto} vendas com desconto");
    }

    /// <summary>
    /// F3-Q8 (D79), o cliente leva a melhor: com um "leve e pague" e as promoções por linha, o total do motor é o máximo entre
    /// todas as escolhas de "que linha fica em que promoção", conferido por força bruta. Entram itens de centavos junto dos
    /// caros (a parte do rateio que dá R$ 0,00) e o desconto do operador (o que não cabe nas linhas do grupo não é dado).
    /// </summary>
    [Theory]
    [InlineData(35, false, false)]
    [InlineData(36, true, false)]
    [InlineData(37, false, true)]
    [InlineData(38, true, true)]
    public void Propriedade_o_total_e_o_melhor_entre_todas_as_escolhas(int semente, bool baratos, bool descontoOperador)
    {
        var sorteio = new Random(semente);
        for (var n = 0; n < 2_000; n++)
        {
            var linhas = SortearLinhas(sorteio, sorteio.Next(1, 8), centavos: false)
                .Select(l => baratos && sorteio.Next(2) == 0 ? ComPreco(l, sorteio.Next(1, 60) / 100m) : l)
                .Select(l => descontoOperador && sorteio.Next(2) == 0
                    ? l with { DescontoItem = Arredondamento.Arred2(l.ValorBruto * sorteio.Next(0, 99) / 100m) }
                    : l)
                .ToList();
            var leve = sorteio.Next(2, 6);
            var pague = sorteio.Next(1, leve);
            var regra = new RegraPromocao.LevePague(leve, pague);
            var levePague = Todas(1, regra);
            var individuais = Enumerable.Range(2, 3)
                .Select(i => Todas(i, SortearPorLinha(sorteio)) with
                {
                    Categorias = new HashSet<Guid>(),
                    Produtos = linhas.Where(_ => sorteio.Next(2) == 0).Select(l => l.ProdutoId).Append(Id(1)).ToHashSet(),
                })
                .ToList();

            var porLinha = linhas.Select(l => MotorPromocao.Avaliar([l], individuais, Contexto()).Total).ToArray();
            var melhor = 0m;
            for (var mascara = 0; mascara < 1 << linhas.Count; mascara++)
            {
                var agrupadas = new List<LinhaPromocao>();
                var total = 0m;
                for (var i = 0; i < linhas.Count; i++)
                {
                    if ((mascara >> i & 1) == 0)
                    {
                        total += porLinha[i];
                    }
                    else if (linhas[i].Base > 0.01m)
                    {
                        agrupadas.Add(linhas[i]);
                    }
                }

                total += LevePagueUnidadePorUnidade(agrupadas, leve, pague);
                melhor = Math.Max(melhor, total);
            }

            Assert.Equal(melhor, MotorPromocao.Avaliar(linhas, [levePague, .. individuais], Contexto()).Total);
        }
    }

    /// <summary>
    /// O desconto pela definição, sem os atalhos do motor: as unidades abertas uma a uma, e cada grupo tirando, centavo a
    /// centavo do mesmo saldo, só das linhas que têm unidade nele.
    /// </summary>
    private static decimal LevePagueUnidadePorUnidade(List<LinhaPromocao> linhas, int leve, int pague)
    {
        var cabe = linhas.ToDictionary(l => l.Sequencia, l => l.Base - 0.01m);
        var unidades = linhas
            .OrderByDescending(l => l.PrecoUnitario)
            .ThenBy(l => l.Sequencia)
            .SelectMany(l => Enumerable.Repeat(l, (int)decimal.Floor(l.Quantidade)))
            .ToList();
        var total = 0m;
        foreach (var grupo in unidades.Chunk(leve).Where(g => g.Length == leve))
        {
            var falta = (leve - pague) * grupo[^1].PrecoUnitario;
            foreach (var sequencia in grupo.Select(l => l.Sequencia).Distinct())
            {
                var parte = Math.Min(falta, cabe[sequencia]);
                cabe[sequencia] -= parte;
                falta -= parte;
                total += parte;
            }
        }

        return total;
    }

    /// <summary>
    /// Até quatro "leve e pague" disputando as mesmas linhas, na melhor ordem: o motor nunca dá menos que aplicá-los um a um
    /// em qualquer ordem sorteada, cada um com as linhas que o anterior deixou sem desconto.
    /// </summary>
    [Fact]
    public void Propriedade_dois_a_quatro_leve_e_pague_dao_pelo_menos_o_de_qualquer_ordem()
    {
        var sorteio = new Random(167);
        for (var n = 0; n < 1_000; n++)
        {
            var linhas = SortearLinhas(sorteio, sorteio.Next(2, 9), centavos: false);
            var promocoes = Enumerable.Range(1, sorteio.Next(2, 5)).Select(i =>
            {
                var leve = sorteio.Next(2, 5);
                return Todas(i, new RegraPromocao.LevePague(leve, sorteio.Next(1, leve))) with
                {
                    Categorias = new HashSet<Guid>(),
                    Produtos = linhas.Where(_ => sorteio.Next(2) == 0).Select(l => l.ProdutoId).Append(Id(1)).ToHashSet(),
                };
            }).ToList();
            var r = MotorPromocao.Avaliar(linhas, promocoes, Contexto());
            Conferir(linhas, r);

            var (livres, emSequencia) = (linhas, 0m);
            foreach (var promocao in promocoes.OrderBy(_ => sorteio.Next()))
            {
                var parcial = MotorPromocao.Avaliar(livres, [promocao], Contexto());
                emSequencia += parcial.Total;
                livres = [.. livres.Where(l => !parcial.Linhas.ContainsKey(l.Sequencia))];
            }

            Assert.True(r.Total >= emSequencia, $"venda {n}: {r.Total} é menos que {emSequencia}");
        }
    }

    [Fact]
    public void Propriedade_a_linha_nunca_recebe_menos_que_a_melhor_promocao_por_linha_quando_so_ha_essas()
    {
        var sorteio = new Random(79);
        for (var n = 0; n < 1_000; n++)
        {
            var linhas = SortearLinhas(sorteio, 5, centavos: false);
            var promocoes = Enumerable.Range(1, 4).Select(i => Todas(i, SortearPorLinha(sorteio))).ToList();
            var r = MotorPromocao.Avaliar(linhas, promocoes, Contexto());
            foreach (var linha in linhas)
            {
                var melhor = promocoes.Max(p => MotorPromocao.Avaliar([linha], [p], Contexto()).Total);
                Assert.Equal(melhor, r.Linhas.TryGetValue(linha.Sequencia, out var d) ? d.Valor : 0m);
            }
        }
    }

    // ---------------------------------------------------------------- casos fora dos vetores

    [Fact]
    public void Quantidade_grande_nao_expande_unidade_por_unidade()
    {
        var r = MotorPromocao.Avaliar(
            [Linha(1, 999_999_999_999m, 1m)], [Todas(1, new RegraPromocao.LevePague(3, 2))], Contexto());
        Assert.Equal(333_333_333_333m, r.Total);
    }

    /// <summary>
    /// Acima de quatro "leve e pague" disputando linhas, só a ordem do maior ganho: o que tira pouco das outras promoções
    /// (29,00 de uma linha sem nenhuma) entra antes do de maior valor (30,00 no lugar de 24,00). O que disputava uma linha já
    /// usada é refeito com as que sobraram.
    /// </summary>
    [Fact]
    public void Com_mais_de_quatro_leve_e_pague_entra_primeiro_o_de_maior_ganho_e_nao_o_de_maior_valor()
    {
        var x = Linha(1, 1m, 30m);
        var y = Linha(2, 1m, 30m);
        var z = Linha(3, 1m, 29m);
        var w = Linha(4, 2m, 5m);
        Promocao So(int id, RegraPromocao regra, params LinhaPromocao[] linhas) =>
            Todas(id, regra) with { Categorias = new HashSet<Guid>(), Produtos = linhas.Select(l => l.ProdutoId).ToHashSet() };
        var leve2 = new RegraPromocao.LevePague(2, 1);

        var r = MotorPromocao.Avaliar(
            [x, y, z, w],
            [
                So(1, leve2, x, y), So(2, leve2, x, z), So(3, leve2, x), So(4, leve2, x), So(5, leve2, x, w),
                So(6, new RegraPromocao.DescontoPercentual([new FaixaPromocao(0m, 80m)]), y),
            ],
            Contexto());

        Assert.Equal([(Id(2), 29m), (Id(6), 24m), (Id(5), 5m)], r.Aplicadas.Select(a => (a.Promocao.Id, a.Valor)));
    }

    /// <summary>O desconto do operador em todas as linhas é o pior caso da escolha: o tempo continua limitado.</summary>
    [Fact]
    public void Cem_linhas_com_desconto_do_operador_e_leve_grande_terminam()
    {
        var sorteio = new Random(100);
        var linhas = SortearLinhas(sorteio, 100, centavos: false)
            .Select(l => l with { DescontoItem = Arredondamento.Arred2(l.ValorBruto * sorteio.Next(80, 99) / 100m) })
            .ToList();
        var promocoes = Enumerable.Range(1, 8).Select(i => Todas(i, new RegraPromocao.LevePague(10 + i, i))).ToList();
        Conferir(linhas, MotorPromocao.Avaliar(linhas, promocoes, Contexto()));
    }

    [Fact]
    public void As_aplicadas_saem_na_ordem_da_primeira_linha_com_o_total_de_cada_uma()
    {
        var a = Linha(1, 1m, 100m);
        var b = Linha(2, 3m, 10m);
        var c = Linha(3, 1m, 50m);
        var r = MotorPromocao.Avaliar(
            [c, b, a],
            [
                Todas(1, new RegraPromocao.LevePague(3, 2)) with { Categorias = new HashSet<Guid>(), Produtos = new HashSet<Guid> { b.ProdutoId } },
                Todas(2, new RegraPromocao.FormaPagamento(Pix, 5m)),
            ],
            Contexto(Pix));
        Assert.Equal([(Id(2), 7.50m, "1,3"), (Id(1), 10m, "2")], r.Aplicadas.Select(x => (x.Promocao.Id, x.Valor, string.Join(',', x.Sequencias))));
        Assert.Equal(17.50m, r.Total);
    }

    [Fact]
    public void Sem_itens_so_a_forma_de_pagamento_vale_para_a_venda_inteira()
    {
        Promocao SemItens(RegraPromocao regra) => Todas(1, regra) with { Categorias = new HashSet<Guid>() };
        var linha = Linha(1, 3m, 10m);
        Assert.Equal(0m, MotorPromocao.Avaliar([linha], [SemItens(new RegraPromocao.LevePague(3, 2))], Contexto()).Total);
        Assert.Equal(0m, MotorPromocao.Avaliar([linha], [SemItens(new RegraPromocao.PrecoFixo(1m))], Contexto()).Total);
        Assert.Equal(1.50m, MotorPromocao.Avaliar([linha], [SemItens(new RegraPromocao.FormaPagamento(Pix, 5m))], Contexto(Pix)).Total);
    }

    [Fact]
    public void Venda_vazia_sem_promocao_e_sequencia_repetida()
    {
        Assert.Same(ResultadoPromocoes.Nenhuma, MotorPromocao.Avaliar([], [Todas(1, new RegraPromocao.PrecoFixo(1m))], Contexto()));
        Assert.Same(ResultadoPromocoes.Nenhuma, MotorPromocao.Avaliar([Linha(1, 1m, 10m)], [], Contexto()));
        Assert.Throws<ArgumentException>(() => MotorPromocao.Avaliar([Linha(1, 1m, 10m), Linha(1, 1m, 5m)], [], Contexto()));
    }

    // ---------------------------------------------------------------- leitura dos parâmetros

    [Theory]
    [InlineData("combo", """{"preco":"49.90"}""")]
    [InlineData("tipo_futuro", """{"pct":"10.0000"}""")]
    [InlineData("leve_pague", "{}")]
    [InlineData("leve_pague", """{"leve":3,"pague":3}""")]
    [InlineData("leve_pague", """{"leve":3,"pague":0}""")]
    [InlineData("leve_pague", """{"leve":1000,"pague":2}""")]
    [InlineData("leve_pague", """{"leve":"3","pague":"2"}""")]
    [InlineData("desconto_pct_item", """{"pct":10}""")]
    [InlineData("desconto_pct_item", """{"pct":"0.0000"}""")]
    [InlineData("desconto_pct_item", """{"pct":"100.0000"}""")]
    [InlineData("desconto_pct_item", """{"pct":"-5.0000"}""")]
    [InlineData("desconto_pct_item", """{"pct":"10,5"}""")]
    [InlineData("desconto_pct_item", """{"faixas":[]}""")]
    [InlineData("desconto_pct_item", """{"faixas":[{"qtd":"0.000","pct":"10.0000"}]}""")]
    [InlineData("desconto_pct_item", """{"faixas":[{"qtd":"6.000","pct":"10.0000"},{"qtd":"12.000"}]}""")]
    [InlineData("desconto_pct_item", """{"faixas":[6]}""")]
    [InlineData("preco_fixo", """{"preco":"0.00"}""")]
    [InlineData("preco_fixo", """{"preco":null}""")]
    [InlineData("forma_pagamento", """{"pct":"5.0000"}""")]
    [InlineData("forma_pagamento", """{"forma_pagamento_id":"pix","pct":"5.0000"}""")]
    [InlineData("preco_fixo", "[]")]
    [InlineData("preco_fixo", "")]
    [InlineData("preco_fixo", "{")]
    public void Parametro_fora_do_formato_ou_tipo_que_o_caixa_nao_aplica_e_ignorado(string tipo, string parametros) =>
        Assert.Null(RegraPromocao.Ler(tipo, parametros));

    [Fact]
    public void As_faixas_fora_de_ordem_sao_ordenadas()
    {
        var regra = Assert.IsType<RegraPromocao.DescontoPercentual>(RegraPromocao.Ler(
            TipoPromocao.DescontoPctItem, """{"faixas":[{"qtd":"12.000","pct":"15.0000"},{"qtd":"6.000","pct":"10.0000"}]}"""));
        Assert.Equal([new FaixaPromocao(6m, 10m), new FaixaPromocao(12m, 15m)], regra.Faixas);
    }

    // ---------------------------------------------------------------- exclusões (Padrões da Fase 3)

    [Theory]
    [InlineData(OrigemPreco.Varejo, true)]
    [InlineData(OrigemPreco.Loja, true)]
    [InlineData(OrigemPreco.Promocional, true)]
    [InlineData(OrigemPreco.Atacado, true)]
    [InlineData(OrigemPreco.Quantidade, true)]
    [InlineData(OrigemPreco.GrupoMix, true)]
    [InlineData(OrigemPreco.Embalagem, true)]
    [InlineData(OrigemPreco.Parcelado, true)]
    [InlineData(OrigemPreco.Balanca, true)]
    [InlineData(OrigemPreco.Manual, false)]
    [InlineData(OrigemPreco.Orcamento, false)]
    [InlineData(OrigemPreco.KitRateio, false)]
    public void O_preco_manual_o_orcamento_e_o_combo_nao_recebem_promocao(string origem, bool recebe) =>
        Assert.Equal(recebe, LinhaPromocao.De(Item(origem), TipoProduto.Simples, new HashSet<Guid>()) is not null);

    [Fact]
    public void O_casco_o_componente_de_combo_e_o_cancelado_nao_recebem_promocao()
    {
        var kit = new DadosKit(Guid.CreateVersion7(), Guid.CreateVersion7(), "COMBO", 1m, 10m, Guid.CreateVersion7(), null, 0m);
        Assert.Null(LinhaPromocao.De(Item(vasilhame: Guid.CreateVersion7()), TipoProduto.Simples, new HashSet<Guid>()));
        Assert.Null(LinhaPromocao.De(Item(kit: kit), TipoProduto.Simples, new HashSet<Guid>()));
        Assert.Null(LinhaPromocao.De(Item(cancelado: true), TipoProduto.Simples, new HashSet<Guid>()));
    }

    /// <summary>
    /// O casco vendido avulso (bipado) não tem produto cheio de origem: só o tipo do produto o exclui, tanto da promoção da
    /// categoria dele quanto da forma de pagamento sem itens, que valeria para a venda inteira.
    /// </summary>
    [Theory]
    [InlineData(TipoProduto.Vasilhame, false)]
    [InlineData(TipoProduto.Kit, false)]
    [InlineData(TipoProduto.MateriaPrima, false)]
    [InlineData(TipoProduto.Simples, true)]
    [InlineData(TipoProduto.ComComplementos, true)]
    [InlineData(TipoProduto.ComVariacoes, true)]
    [InlineData(TipoProduto.Produzido, true)]
    [InlineData(TipoProduto.Servico, true)]
    public void O_tipo_do_produto_decide_o_casco_avulso(string tipo, bool recebe)
    {
        var item = Item();
        Assert.False(item.EhCasco);
        var linha = LinhaPromocao.De(item, tipo, new HashSet<Guid> { Bebidas });
        Assert.Equal(recebe, linha is not null);

        List<LinhaPromocao> linhas = linha is null ? [] : [linha];
        var dez = Todas(1, new RegraPromocao.DescontoPercentual([new FaixaPromocao(0m, 10m)]));
        var pix = Todas(2, new RegraPromocao.FormaPagamento(Pix, 5m)) with { Categorias = new HashSet<Guid>() };
        Assert.Equal(recebe ? 2m : 0m, MotorPromocao.Avaliar(linhas, [dez], Contexto()).Total);
        Assert.Equal(recebe ? 1m : 0m, MotorPromocao.Avaliar(linhas, [pix], Contexto(Pix)).Total);
    }

    [Fact]
    public void A_linha_leva_os_valores_do_item_e_as_categorias()
    {
        var item = Item(descontoItem: 2m);
        var linha = LinhaPromocao.De(item, TipoProduto.Simples, new HashSet<Guid> { Bebidas })!;
        Assert.Equal(
            (item.Sequencia, item.ProdutoId, 2m, 10m, 20m, 2m, 18m),
            (linha.Sequencia, linha.ProdutoId, linha.Quantidade, linha.PrecoUnitario, linha.ValorBruto, linha.DescontoItem, linha.Base));
        Assert.Equal([Bebidas], linha.Categorias);
    }

    [Fact]
    public void Os_caminhos_dao_a_categoria_e_as_de_cima() =>
        Assert.Equal(
            [Id(1), Id(2), Id(3)],
            LinhaPromocao.CategoriasDosCaminhos([$"{Id(1)}/{Id(2)}", $"{Id(1)}/{Id(3)}", "", "lixo"]).Order());

    // ---------------------------------------------------------------- auxiliares

    /// <summary>O que vale para qualquer resultado: centavos inteiros, Σ exata, líquido mínimo e só linha com desconto.</summary>
    private static void Conferir(IReadOnlyCollection<LinhaPromocao> linhas, ResultadoPromocoes r)
    {
        foreach (var (sequencia, desconto) in r.Linhas)
        {
            var linha = linhas.Single(l => l.Sequencia == sequencia);
            Assert.True(desconto.Valor >= Arredondamento.Centavo, $"linha {sequencia} com desconto {desconto.Valor}");
            Assert.True(Arredondamento.CabeEm(desconto.Valor, Arredondamento.CasasDinheiro));
            Assert.True(linha.Base - desconto.Valor >= Arredondamento.Centavo, $"linha {sequencia} ficou com {linha.Base - desconto.Valor}");
        }

        Assert.Equal(r.Total, r.Aplicadas.Sum(a => a.Valor));
        Assert.Equal(r.Linhas.Keys.Order(), r.Aplicadas.SelectMany(a => a.Sequencias).Order());
        Assert.All(r.Aplicadas, a => Assert.Equal(a.Valor, a.Sequencias.Sum(s => r.Linhas[s].Valor)));
        Assert.All(r.Aplicadas, a => Assert.All(a.Sequencias, s => Assert.Equal(a.Promocao.Id, r.Linhas[s].PromocaoId)));
    }

    private static List<LinhaPromocao> SortearLinhas(Random sorteio, int quantas, bool centavos) =>
        [.. Enumerable.Range(1, quantas).Select(i =>
        {
            var preco = sorteio.Next(1, centavos ? 6 : 5_000) / 100m + (centavos ? 0m : 1m);
            var quantidade = centavos || sorteio.Next(4) > 0 ? sorteio.Next(1, 8) : sorteio.Next(1, 5_000) / 1000m;
            var bruto = Arredondamento.Arred2(quantidade * preco);
            var desconto = centavos && sorteio.Next(3) == 0 ? sorteio.Next(0, (int)(bruto * 100m) + 1) / 100m : 0m;
            return new LinhaPromocao(i, Id(100 + i), quantidade, preco, bruto, desconto) { Categorias = new HashSet<Guid> { Bebidas } };
        })];

    private static LinhaPromocao ComPreco(LinhaPromocao linha, decimal preco) =>
        linha with { PrecoUnitario = preco, ValorBruto = Arredondamento.Arred2(linha.Quantidade * preco) };

    private static Promocao SortearPromocao(Random sorteio, int i)
    {
        var leve = sorteio.Next(2, 7);
        RegraPromocao regra = sorteio.Next(4) switch
        {
            0 or 1 => new RegraPromocao.LevePague(leve, sorteio.Next(1, leve)),
            2 => new RegraPromocao.FormaPagamento(Pix, sorteio.Next(1, 999_999) / 10_000m),
            _ => SortearPorLinha(sorteio),
        };
        var produtos = Enumerable.Range(0, sorteio.Next(1, 12)).Select(_ => Id(100 + sorteio.Next(1, 25))).ToHashSet();
        return Todas(i, regra) with
        {
            Prioridade = (short)sorteio.Next(3),
            Categorias = sorteio.Next(3) == 0 ? new HashSet<Guid> { Bebidas } : new HashSet<Guid>(),
            Produtos = produtos,
        };
    }

    private static RegraPromocao SortearPorLinha(Random sorteio) => sorteio.Next(2) == 0
        ? new RegraPromocao.DescontoPercentual([new FaixaPromocao(0m, sorteio.Next(1, 700_000) / 10_000m)])
        : new RegraPromocao.PrecoFixo(sorteio.Next(1, 4_000) / 100m);

    private static Promocao Todas(int id, RegraPromocao regra) =>
        new(Id(id), $"PROMO {id}", regra) { Categorias = new HashSet<Guid> { Bebidas } };

    private static LinhaPromocao Linha(int sequencia, decimal quantidade, decimal preco) =>
        new(sequencia, Id(100 + sequencia), quantidade, preco, Arredondamento.Arred2(quantidade * preco))
        {
            Categorias = new HashSet<Guid> { Bebidas },
        };

    private static ItemVenda Item(
        string origem = OrigemPreco.Varejo, decimal descontoItem = 0m, Guid? vasilhame = null, DadosKit? kit = null, bool cancelado = false) =>
        new(Guid.CreateVersion7(), 7, Guid.CreateVersion7(), null, null, "ITEM", "UN", false, 2m, 10m, 10m, origem, 20m, descontoItem,
            Fixtures.Agora, cancelado: cancelado, vasilhameItemOrigemId: vasilhame, kit: kit);

    private static ContextoPromocao Contexto(Guid? forma = null) => new(Fixtures.Agora, Fuso, Loja, forma);

    private static Guid Id(int n) => Guid.Parse($"01a19035-0000-7000-8000-{n:D12}");

    private static decimal Valor(JsonElement e) => decimal.Parse(e.GetString()!, CultureInfo.InvariantCulture);

    private static DateTimeOffset? Instante(JsonElement e) => DateTimeOffset.Parse(e.GetString()!, CultureInfo.InvariantCulture);

    private static IEnumerable<JsonElement> Lista(JsonElement e, string nome) =>
        e.TryGetProperty(nome, out var lista) ? lista.EnumerateArray() : [];

    /// <summary>Os apelidos do vetor ("LATA", "CERVEJAS", "pix") como ids, um por apelido.</summary>
    private sealed class Apelidos
    {
        private readonly Dictionary<string, Guid> _ids = [];

        public Guid De(JsonElement apelido) => De(apelido.GetString()!);

        public Guid De(string apelido)
        {
            if (!_ids.TryGetValue(apelido, out var id))
            {
                _ids[apelido] = id = Id(1_000 + _ids.Count);
            }

            return id;
        }
    }
}
