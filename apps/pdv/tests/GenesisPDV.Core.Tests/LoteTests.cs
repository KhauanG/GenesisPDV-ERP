using System.Text.Json;
using GenesisPDV.Core.Comum;
using GenesisPDV.Core.Produtos;
using GenesisPDV.Core.Vendas;
using static GenesisPDV.Core.Tests.Fixtures;

namespace GenesisPDV.Core.Tests;

/// <summary>
/// Lote no caixa (PDV 10.8, 27.3; 10.10, regras 8 a 14, e os critérios do lote; MD 3.6.9; D76, D126; Fase 3, F3-B20): a
/// lista e a ordem FEFO, o vencido e o âmbar no fuso da loja, o lote digitado (com os vetores do shared), o aviso de saldo
/// e o do produto sem "Solicita Lote PDV", e o item com o lote (agrupamento, vencido com a liberação e o cancelamento
/// parcial). Massa inventada da 10.10: hoje 30/11/2026 em <c>America/Sao_Paulo</c>, aviso de 7 dias.
/// </summary>
public class LoteTests
{
    private const int DiasAviso = 7;

    private static readonly TimeZoneInfo SaoPaulo = DiaOperacional.ObterFuso("America/Sao_Paulo");
    private static readonly DateOnly Hoje = new(2026, 11, 30);

    /// <summary>23h30 de 30/11 em São Paulo (02h30 de 01/12 em UTC).</summary>
    private static readonly DateTimeOffset NoiteDo30 = new(2026, 12, 1, 2, 30, 0, TimeSpan.Zero);

    private static readonly Guid EstoqueLoja = Guid.Parse("0190a000-0000-7000-8000-0000000000e1");
    private static readonly Guid EstoqueOutraLoja = Guid.Parse("0190a000-0000-7000-8000-0000000000e2");
    private static readonly Guid Iogurte = Guid.Parse("0190a000-0000-7000-8000-000000000100");

    private static LoteCaixa Lote(string codigo, DateOnly? validade, Guid? estoque, decimal saldo, int n) =>
        new(Guid.Parse($"0190a000-0000-7000-8000-0000000000{n:x2}"), Iogurte, codigo, validade, estoque, saldo);

    /// <summary>Os lotes do IOGURTE NATURAL da 10.10 (L-A … L-G), fora de ordem.</summary>
    private static readonly LoteCaixa[] Massa =
    [
        Lote("L-D", null, null, 6m, 0x0d),
        Lote("L-C", new DateOnly(2026, 12, 20), EstoqueLoja, 0m, 0x0c),
        Lote("L-B", new DateOnly(2026, 12, 5), null, 2m, 0x0b),
        Lote("L-E", new DateOnly(2026, 12, 1), EstoqueOutraLoja, 0m, 0x0e),
        Lote("L-G", new DateOnly(2026, 12, 2), null, 0m, 0x10),
        Lote("L-F", new DateOnly(2026, 11, 30), null, 3m, 0x0f),
        Lote("L-A", new DateOnly(2026, 11, 25), null, 4m, 0x0a),
    ];

    [Fact]
    public void A_lista_tem_os_lotes_da_regra_8_em_FEFO_com_o_destaque_da_regra_9()
    {
        var lista = RegrasLote.DaLista(Massa, EstoqueLoja);

        Assert.Equal(["L-A", "L-F", "L-B", "L-C", "L-D"], lista.Select(l => l.Codigo));
        Assert.Equal(
            [SituacaoValidade.Vencido, SituacaoValidade.AVencer, SituacaoValidade.AVencer, SituacaoValidade.Normal, SituacaoValidade.Normal],
            lista.Select(l => RegrasLote.Situacao(l.Validade, Hoje, DiasAviso)));
        Assert.Equal([-5, 0, 5, 20, null], lista.Select(l => RegrasLote.DiasParaVencer(l.Validade, Hoje)));
        // O limite do âmbar é hoje + 7 (07/12), inclusive.
        Assert.Equal(SituacaoValidade.AVencer, RegrasLote.Situacao(new DateOnly(2026, 12, 7), Hoje, DiasAviso));
        Assert.Equal(SituacaoValidade.Normal, RegrasLote.Situacao(new DateOnly(2026, 12, 8), Hoje, DiasAviso));
    }

    [Fact]
    public void Vencido_e_pela_data_do_calendario_no_fuso_da_loja()
    {
        var lf = new DateOnly(2026, 11, 30);
        Assert.Equal(Hoje, RegrasLote.Hoje(NoiteDo30, SaoPaulo));
        Assert.False(RegrasLote.Vencido(lf, RegrasLote.Hoje(NoiteDo30, SaoPaulo)));

        var madrugadaDo1 = new DateTimeOffset(2026, 12, 1, 3, 10, 0, TimeSpan.Zero); // 00h10 de 01/12 em São Paulo
        Assert.Equal(new DateOnly(2026, 12, 1), RegrasLote.Hoje(madrugadaDo1, SaoPaulo));
        Assert.True(RegrasLote.Vencido(lf, RegrasLote.Hoje(madrugadaDo1, SaoPaulo)));
        Assert.False(RegrasLote.Vencido(null, Hoje));
    }

    [Fact]
    public void A_ordem_desempata_pelo_codigo_ordinal_e_pelo_id()
    {
        var mesmaData = new DateOnly(2027, 1, 1);
        var lotes = new[]
        {
            Lote("b", mesmaData, null, 1m, 3),
            Lote("B", mesmaData, null, 1m, 2),
            Lote("B", mesmaData, EstoqueLoja, 1m, 1),
            Lote("A", null, null, 1m, 4),
        };

        Assert.Equal([1, 2, 3, 4], RegrasLote.Ordenar(lotes).Select(l => (int)l.Id.ToByteArray(bigEndian: true)[15]));
    }

    public static TheoryData<string, string> CasosDosVetores()
    {
        var dados = new TheoryData<string, string>();
        foreach (var cenario in Vetores.GetProperty("cenarios").EnumerateArray())
        {
            foreach (var caso in cenario.GetProperty("casos").EnumerateArray())
            {
                dados.Add(cenario.GetProperty("nome").GetString()!, caso.GetProperty("texto").GetString()!);
            }
        }

        return dados;
    }

    private static readonly JsonElement Vetores = JsonDocument.Parse(
        File.ReadAllText(Path.Combine(AppContext.BaseDirectory, "fixtures", "sync", "lote.texto.vetores.json"))).RootElement;

    /// <summary>Os vetores de <c>packages/shared/testes/sync/lote.texto.vetores.json</c> (o <c>escolherLotePeloTexto</c> da nuvem).</summary>
    [Theory]
    [MemberData(nameof(CasosDosVetores))]
    public void O_lote_digitado_escolhe_como_a_nuvem(string cenario, string texto)
    {
        var c = Vetores.GetProperty("cenarios").EnumerateArray().Single(x => x.GetProperty("nome").GetString() == cenario);
        var estoque = c.GetProperty("estoque_id").GetString() is { } e ? Guid.Parse(e) : (Guid?)null;
        var lotes = c.GetProperty("lotes").EnumerateArray().Select(l => new LoteCaixa(
            Guid.Parse(l.GetProperty("id").GetString()!),
            Iogurte,
            l.GetProperty("lote").GetString()!,
            l.GetProperty("validade").GetString() is { } v ? DateOnly.Parse(v, System.Globalization.CultureInfo.InvariantCulture) : null,
            l.GetProperty("estoque_id").GetString() is { } le ? Guid.Parse(le) : null,
            1m)).ToList();
        var esperado = c.GetProperty("casos").EnumerateArray().First(x => x.GetProperty("texto").GetString() == texto)
            .GetProperty("esperado").GetString();

        Assert.Equal(esperado is null ? null : Guid.Parse(esperado), RegrasLote.EscolherPeloTexto(texto, lotes, estoque)?.Id);
        lotes.Reverse();
        Assert.Equal(esperado is null ? null : Guid.Parse(esperado), RegrasLote.EscolherPeloTexto(texto, lotes, estoque)?.Id);
    }

    [Fact]
    public void O_texto_digitado_tem_de_1_a_30_caracteres()
    {
        Assert.NotNull(RegrasLote.MotivoTexto("   "));
        Assert.NotNull(RegrasLote.MotivoTexto(new string('X', 31)));
        Assert.Null(RegrasLote.MotivoTexto(" " + new string('X', 30) + " "));
        Assert.Equal(new LoteItem(null, "X99", null), LoteItem.NaoListado(" X99 "));
        Assert.Equal("Lote X99 (não cadastrado)", LoteItem.NaoListado("X99").Texto);
        Assert.Equal("Lote L-B (val. 05/12/2026)", LoteItem.Da(Massa[2]).Texto);
    }

    [Fact]
    public void O_aviso_de_saldo_compara_a_soma_da_venda_com_o_saldo_do_lote()
    {
        var lb = Massa[2];
        Assert.Null(RegrasLote.AvisoSaldo(lb, 2m));
        Assert.Equal("Saldo do lote L-B: 2", RegrasLote.AvisoSaldo(lb, 3m));
    }

    [Fact]
    public void O_aviso_sem_solicita_lote_olha_o_primeiro_lote_FEFO_com_saldo()
    {
        // REQUEIJÃO 200G: L-H vencido com saldo 0 e L-I (03/12) com saldo 5 → o âmbar do L-I, não o vermelho do L-H.
        var lh = new LoteCaixa(Guid.CreateVersion7(), Iogurte, "L-H", new DateOnly(2026, 11, 20), null, 0m);
        var li = new LoteCaixa(Guid.CreateVersion7(), Iogurte, "L-I", new DateOnly(2026, 12, 3), null, 5m);

        var aviso = RegrasLote.AvisoVencimento([lh, li], Hoje, DiasAviso);

        Assert.Equal(("L-I", SituacaoValidade.AVencer), (aviso!.Value.Lote.Codigo, aviso.Value.Situacao));
        Assert.Equal("Lote L-I vence em 3 dias (03/12/2026)", RegrasLote.TextoVencimento(li, Hoje));
        Assert.Equal("Lote L-H VENCIDO desde 20/11/2026", RegrasLote.TextoVencimento(lh, Hoje));
        Assert.Null(RegrasLote.AvisoVencimento([li with { Validade = new DateOnly(2027, 3, 1) }], Hoje, DiasAviso));
        Assert.Null(RegrasLote.AvisoVencimento([lh], Hoje, DiasAviso));
    }

    private static ProdutoVenda IogurteNatural() =>
        new(Iogurte, 100, "0100", "IOGURTE NATURAL 170G", "UN", 3.50m) { SolicitaLote = true };

    private static Venda VendaEmSaoPaulo() =>
        Venda.Iniciar(Guid.CreateVersion7(), 1, Contexto with { FusoHorario = "America/Sao_Paulo" }, Operador, NoiteDo30);

    [Fact]
    public void O_item_leva_o_lote_e_so_agrupa_com_o_mesmo_lote()
    {
        var venda = VendaEmSaoPaulo();
        var produto = new ProdutoResolvido(IogurteNatural());
        var lb = LoteItem.Da(Massa[2]);
        var lc = LoteItem.Da(Massa[1]);

        var primeiro = venda.AdicionarItem(produto, 1m, "0100", NoiteDo30, agrupar: true, lote: lb);
        var outroLote = venda.AdicionarItem(produto, 1m, "0100", NoiteDo30, agrupar: true, lote: lc);
        var mesmoLote = venda.AdicionarItem(produto, 2m, "0100", NoiteDo30, agrupar: true, lote: lb);
        var naoListado = venda.AdicionarItem(produto, 1m, "0100", NoiteDo30, agrupar: true, lote: LoteItem.NaoListado("X99"));
        var semLote = venda.AdicionarItem(produto, 1m, "0100", NoiteDo30, agrupar: true);

        Assert.Same(primeiro, mesmoLote);
        Assert.Equal(4, venda.ItensAtivos.Count());
        Assert.Equal((3m, lb), (primeiro.Quantidade, primeiro.Lote));
        Assert.Equal(lc, outroLote.Lote);
        Assert.Equal(new LoteItem(null, "X99", null), naoListado.Lote);
        Assert.Null(semLote.Lote);
        Assert.Empty(venda.Liberacoes);
    }

    [Fact]
    public void O_lote_vencido_pede_o_motivo_ou_a_liberacao_que_vira_a_linha_lote_vencido()
    {
        var venda = VendaEmSaoPaulo();
        var produto = new ProdutoResolvido(IogurteNatural());
        var la = LoteItem.Da(Massa[6]);

        var e = Assert.Throws<RegraNegocioException>(() => venda.AdicionarItem(produto, 1m, "0100", NoiteDo30, lote: la));
        Assert.Contains("vencido", e.Message, StringComparison.Ordinal);
        Assert.Empty(venda.Itens);

        // O Gerente no caixa (com a permissão): só o motivo, sem linha em liberacoes.
        var proprio = venda.AdicionarItem(produto, 1m, "0100", NoiteDo30, lote: la, autorizacaoVencido: new AutorizacaoVencido("Cliente levou ciente"));
        Assert.Empty(venda.Liberacoes);

        // O operador sem a permissão: a liberação do supervisor vira a linha do item.
        var liberacao = new Liberacao(Supervisor, 10m, "Promoção da validade", NoiteDo30);
        var liberado = venda.AdicionarItem(produto, 1m, "0100", NoiteDo30, lote: la, autorizacaoVencido: new AutorizacaoVencido(liberacao.Motivo, liberacao));
        var linha = Assert.Single(venda.Liberacoes);
        Assert.Equal((AcaoLiberacao.LoteVencido, (Guid?)liberado.Id, (decimal?)null, Supervisor), (linha.Acao, linha.ItemVendaId, linha.ValorPct, linha.AutorizadoPorId));
        Assert.NotEqual(proprio.Id, liberado.Id);

        // O L-F vence hoje: ainda vende sem liberação (âmbar).
        var lf = venda.AdicionarItem(produto, 1m, "0100", NoiteDo30, lote: LoteItem.Da(Massa[5]));
        Assert.Equal("L-F", lf.Lote!.Codigo);
    }

    [Fact]
    public void O_cancelamento_parcial_leva_o_lote_a_linha_restante_e_o_texto_longo_e_recusado()
    {
        var venda = VendaEmSaoPaulo();
        var produto = new ProdutoResolvido(IogurteNatural());
        var lb = LoteItem.Da(Massa[2]);
        var item = venda.AdicionarItem(produto, 3m, "0100", NoiteDo30, lote: lb);

        var restante = venda.CancelarItem(item.Sequencia, Operador, NoiteDo30, 0m, quantidade: 1m);

        Assert.Equal((2m, lb), (restante!.Quantidade, restante.Lote));
        Assert.Throws<RegraNegocioException>(() =>
            venda.AdicionarItem(produto, 1m, "0100", NoiteDo30, lote: LoteItem.NaoListado(new string('X', 31))));
    }
}
