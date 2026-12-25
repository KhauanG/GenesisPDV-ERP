using System.Globalization;
using System.Text.Json;
using GenesisPDV.Core.Numeros;
using GenesisPDV.Core.Vendas;

namespace GenesisPDV.Core.Precos;

/// <summary>Valores de <c>promocoes.tipo</c> (<c>ck_promocoes_tipo</c>, MD 3.6.11).</summary>
public static class TipoPromocao
{
    public const string LevePague = "leve_pague";
    public const string DescontoPctItem = "desconto_pct_item";
    public const string PrecoFixo = "preco_fixo";
    public const string FormaPagamento = "forma_pagamento";

    /// <summary>O combo promocional: o caixa ainda não o aplica (D78) e o ignora se ele vier.</summary>
    public const string Combo = "combo";
}

/// <summary>Uma faixa do desconto progressivo: <paramref name="Percentual"/> a partir de <paramref name="Quantidade"/>.</summary>
public sealed record FaixaPromocao(decimal Quantidade, decimal Percentual);

/// <summary>
/// A regra de cálculo: <c>promocoes.parametros</c> lido conforme o tipo, no formato que o ERP grava (F3-B34;
/// <c>PARAMETROS_PROMOCAO</c> em <c>packages/shared/src/promocoes.ts</c>).
/// </summary>
public abstract record RegraPromocao
{
    private const int MaximoLeve = 999;

    private RegraPromocao()
    {
    }

    /// <summary>A cada <paramref name="Leve"/> unidades, paga <paramref name="Pague"/>.</summary>
    public sealed record LevePague(int Leve, int Pague) : RegraPromocao;

    /// <summary>% no item, pelas faixas de quantidade em ordem crescente (o % único é uma faixa a partir de 0).</summary>
    public sealed record DescontoPercentual(IReadOnlyList<FaixaPromocao> Faixas) : RegraPromocao;

    /// <summary>O preço de cada unidade enquanto a promoção vale.</summary>
    public sealed record PrecoFixo(decimal Preco) : RegraPromocao;

    /// <summary>% nos itens quando a venda inteira é paga na forma (F3-Q9, D80).</summary>
    public sealed record FormaPagamento(Guid FormaPagamentoId, decimal Percentual) : RegraPromocao;

    /// <summary>
    /// Lê os <c>parametros</c> do espelho. Tipo que o caixa não aplica (o combo, D78, ou um futuro) ou parâmetro fora do
    /// formato devolve nulo: a promoção é ignorada e a venda segue sem ela, em vez de travar o caixa ou dar um desconto
    /// adivinhado.
    /// </summary>
    public static RegraPromocao? Ler(string tipo, string parametros)
    {
        try
        {
            using var documento = JsonDocument.Parse(parametros);
            var p = documento.RootElement;
            if (p.ValueKind != JsonValueKind.Object)
            {
                return null;
            }

            switch (tipo)
            {
                case TipoPromocao.LevePague:
                    return Inteiro(p, "leve") is { } leve and >= 2 and <= MaximoLeve && Inteiro(p, "pague") is { } pague and >= 1 && pague < leve
                        ? new LevePague(leve, pague)
                        : null;
                case TipoPromocao.DescontoPctItem:
                    return LerFaixas(p);
                case TipoPromocao.PrecoFixo:
                    return Texto(p, "preco") is { } preco && preco >= Arredondamento.Centavo ? new PrecoFixo(preco) : null;
                case TipoPromocao.FormaPagamento:
                    return p.TryGetProperty("forma_pagamento_id", out var forma) && forma.ValueKind == JsonValueKind.String
                        && forma.TryGetGuid(out var formaId) && LerPct(p) is { } pct
                        ? new FormaPagamento(formaId, pct)
                        : null;
                default:
                    return null;
            }
        }
        catch (JsonException)
        {
            return null;
        }
    }

    private static DescontoPercentual? LerFaixas(JsonElement p)
    {
        if (!p.TryGetProperty("faixas", out var lista))
        {
            return LerPct(p) is { } unico ? new DescontoPercentual([new FaixaPromocao(0m, unico)]) : null;
        }

        if (lista.ValueKind != JsonValueKind.Array || lista.GetArrayLength() == 0)
        {
            return null;
        }

        var faixas = new List<FaixaPromocao>();
        foreach (var f in lista.EnumerateArray())
        {
            if (f.ValueKind != JsonValueKind.Object || Texto(f, "qtd") is not { } qtd || qtd <= 0m || LerPct(f) is not { } pct)
            {
                return null;
            }

            faixas.Add(new FaixaPromocao(qtd, pct));
        }

        return new DescontoPercentual([.. faixas.OrderBy(f => f.Quantidade)]);
    }

    /// <summary>Entre 0 e 100, sem as pontas (a mesma regra do cadastro: nenhuma promoção zera o item).</summary>
    private static decimal? LerPct(JsonElement p) => Texto(p, "pct") is { } v && v is > 0m and < 100m ? v : null;

    /// <summary>Dinheiro, percentual e quantidade vêm em texto decimal; número do JSON não é o contrato.</summary>
    private static decimal? Texto(JsonElement p, string nome) =>
        p.TryGetProperty(nome, out var e) && e.ValueKind == JsonValueKind.String
        && decimal.TryParse(e.GetString(), NumberStyles.AllowDecimalPoint, CultureInfo.InvariantCulture, out var v)
            ? v
            : null;

    private static int? Inteiro(JsonElement p, string nome) =>
        p.TryGetProperty(nome, out var e) && e.ValueKind == JsonValueKind.Number && e.TryGetInt32(out var v) ? v : null;
}

/// <summary>
/// Uma promoção do espelho (<c>promocoes</c> + <c>promocoes_itens</c>, MD 3.6.11), com a regra já lida
/// (<see cref="RegraPromocao.Ler"/>).
/// </summary>
/// <param name="Nome">Impresso no cupom ("LEVE 3 PAGUE 2 – …").</param>
public sealed record Promocao(Guid Id, string Nome, RegraPromocao Regra)
{
    /// <summary>Início e fim da vigência, inclusive nas pontas (como o promocional do produto); nulo = sem limite.</summary>
    public DateTimeOffset? Inicio { get; init; }

    public DateTimeOffset? Fim { get; init; }

    /// <summary>0 = domingo … 6 = sábado, no fuso da loja; nulo = todos.</summary>
    public IReadOnlyCollection<short>? DiasSemana { get; init; }

    /// <summary>
    /// Faixa do dia no fuso da loja: começa no <see cref="HoraInicio"/> e acaba <b>ao chegar</b> no <see cref="HoraFim"/>
    /// (às 19:00 o happy hour das 17:00 às 19:00 já acabou). Com o fim menor que o início, atravessa a meia-noite.
    /// </summary>
    public TimeOnly? HoraInicio { get; init; }

    public TimeOnly? HoraFim { get; init; }

    /// <summary>Lojas em que vale; nulo = todas.</summary>
    public IReadOnlyCollection<Guid>? Lojas { get; init; }

    /// <summary>Desempate entre promoções de mesmo desconto: vale a maior.</summary>
    public short Prioridade { get; init; }

    /// <summary>Guardada, sem efeito: o item recebe só uma promoção (F3-Q8, D79).</summary>
    public bool Acumulativa { get; init; }

    public bool Ativo { get; init; } = true;

    /// <summary>
    /// Produtos gatilho. Quem carrega a promoção do espelho deixa de fora só a <b>linha</b> de <c>promocoes_itens</c>
    /// excluída, nunca a do produto ou da categoria excluídos depois: sem itens, a de forma de pagamento passaria a valer
    /// para a venda inteira.
    /// </summary>
    public IReadOnlySet<Guid> Produtos { get; init; } = new HashSet<Guid>();

    /// <summary>Categorias gatilho; cada uma inclui as subcategorias (<see cref="LinhaPromocao.Categorias"/>).</summary>
    public IReadOnlySet<Guid> Categorias { get; init; } = new HashSet<Guid>();

    /// <summary>Vale agora nesta loja: ativa, na vigência, no dia da semana e no horário (hora corrigida, PDV 30.5).</summary>
    public bool ValeEm(DateTimeOffset agora, TimeZoneInfo fuso, Guid lojaId)
    {
        ArgumentNullException.ThrowIfNull(fuso);
        if (!Ativo || agora < Inicio || agora > Fim || (Lojas is not null && !Lojas.Contains(lojaId)))
        {
            return false;
        }

        var local = TimeZoneInfo.ConvertTime(agora, fuso);
        var dia = local.DayOfWeek;
        if (HoraInicio is { } de && HoraFim is { } ate)
        {
            var hora = TimeOnly.FromTimeSpan(local.TimeOfDay);
            if (de < ate)
            {
                if (hora < de || hora >= ate)
                {
                    return false;
                }
            }
            else if (hora < ate)
            {
                // A madrugada pertence ao dia em que a faixa começou: sexta das 22:00 às 02:00 vale até as 02:00 de sábado.
                dia = local.AddDays(-1).DayOfWeek;
            }
            else if (hora < de)
            {
                return false;
            }
        }

        return DiasSemana is null || DiasSemana.Contains((short)dia);
    }

    /// <summary>A linha é gatilho: pelo produto, pela categoria ou, só na forma de pagamento sem itens, a venda inteira.</summary>
    public bool Atinge(LinhaPromocao linha)
    {
        ArgumentNullException.ThrowIfNull(linha);
        return Produtos.Count == 0 && Categorias.Count == 0
            ? Regra is RegraPromocao.FormaPagamento
            : Produtos.Contains(linha.ProdutoId) || (Categorias.Count > 0 && linha.Categorias.Any(Categorias.Contains));
    }
}

/// <summary>Uma linha da venda como o motor de promoções a vê.</summary>
/// <param name="PrecoUnitario">O preço já resolvido, com os adicionais dos complementos e o gelado (a promoção vem depois).</param>
/// <param name="ValorBruto">O valor autoritativo da linha (na etiqueta e no fardo pode diferir de quantidade × preço).</param>
/// <param name="DescontoItem">O desconto do operador que a linha já tem: conta no líquido mínimo de R$ 0,01.</param>
public sealed record LinhaPromocao(
    int Sequencia,
    Guid ProdutoId,
    decimal Quantidade,
    decimal PrecoUnitario,
    decimal ValorBruto,
    decimal DescontoItem = 0m)
{
    /// <summary>As categorias do produto <b>e as acima delas</b> (<see cref="CategoriasDosCaminhos"/>).</summary>
    public IReadOnlySet<Guid> Categorias { get; init; } = new HashSet<Guid>();

    /// <summary><c>valor_bruto − desconto_item</c>: o que ainda pode receber desconto, menos o centavo mínimo.</summary>
    public decimal Base => ValorBruto - DescontoItem;

    /// <summary>Tipos de produto que nunca recebem promoção: os de <c>TIPOS_PRODUTO_SEM_PROMOCAO</c> do shared.</summary>
    private static readonly HashSet<string> TiposSemPromocao = [TipoProduto.Kit, TipoProduto.Vasilhame, TipoProduto.MateriaPrima];

    /// <summary>O tipo de produto que pode receber promoção.</summary>
    public static bool TipoRecebe(string tipoProduto) => !TiposSemPromocao.Contains(tipoProduto);

    /// <summary>
    /// A linha do item da venda, ou nulo se ele nunca recebe promoção (Padrões da Fase 3): cancelado, componente de combo,
    /// casco, item de orçamento e preço manual. O atacado, o mix, o fardo, o parcelado e a etiqueta de balança recebem.
    /// </summary>
    /// <param name="tipoProduto">
    /// <c>produtos.tipo</c> (<see cref="Produtos.ProdutoVenda.Tipo"/>): o casco vendido avulso só se reconhece por ele, porque
    /// <see cref="ItemVenda.EhCasco"/> marca só o cobrado junto do produto cheio.
    /// </param>
    public static LinhaPromocao? De(ItemVenda item, string tipoProduto, IReadOnlySet<Guid> categorias)
    {
        ArgumentNullException.ThrowIfNull(item);
        ArgumentNullException.ThrowIfNull(tipoProduto);
        return item.Cancelado || item.EhKit || item.EhCasco || TiposSemPromocao.Contains(tipoProduto)
               || item.OrigemPreco is OrigemPreco.Manual or OrigemPreco.Orcamento or OrigemPreco.KitRateio
            ? null
            : new LinhaPromocao(item.Sequencia, item.ProdutoId, item.Quantidade, item.PrecoUnitario, item.ValorBruto, item.DescontoItem)
            {
                Categorias = categorias,
            };
    }

    /// <summary>
    /// Os ids dos <c>categorias.caminho</c> do produto ("avó/mãe/filha"): a promoção da mãe vale para as filhas, a mesma
    /// regra do <c>GET /promocoes/do-produto/:id</c> do ERP.
    /// </summary>
    public static IReadOnlySet<Guid> CategoriasDosCaminhos(IEnumerable<string> caminhos)
    {
        ArgumentNullException.ThrowIfNull(caminhos);
        var ids = new HashSet<Guid>();
        foreach (var parte in caminhos.SelectMany(c => c.Split('/')))
        {
            if (Guid.TryParse(parte, out var id))
            {
                ids.Add(id);
            }
        }

        return ids;
    }
}
