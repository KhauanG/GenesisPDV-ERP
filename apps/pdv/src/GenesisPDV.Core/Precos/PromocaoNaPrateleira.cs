namespace GenesisPDV.Core.Precos;

/// <summary>O nome e o tipo de uma promoção (<c>promocoes.nome</c>, <c>promocoes.tipo</c>) para o cupom.</summary>
public sealed record NomePromocao(string Nome, string Tipo)
{
    public bool DaFormaDePagamento => Tipo == TipoPromocao.FormaPagamento;
}

/// <summary>
/// As promoções de item que valem agora para um produto, fora da venda (a pesquisa F2, a consulta <c>Ctrl+L</c> e a tabela
/// de preços <c>Ctrl+P</c>; F3-B36). A da forma de pagamento não entra: ela só é decidida no pagamento (F3-Q9, D80).
/// </summary>
/// <param name="Preco">
/// O preço de uma unidade com a melhor promoção; nulo quando ela só vale a partir de mais unidades (o "leve 3 pague 2", a
/// faixa por quantidade) ou não baixa o preço.
/// </param>
/// <param name="Nomes">Os nomes, em ordem alfabética.</param>
public sealed record PromocaoNaPrateleira(decimal? Preco, IReadOnlyList<string> Nomes)
{
    /// <param name="vigentes">As promoções que valem agora na loja.</param>
    /// <param name="categorias">As do produto e as acima delas.</param>
    /// <param name="preco">O preço de uma unidade sem a promoção.</param>
    /// <returns>Nulo sem nenhuma promoção para o produto.</returns>
    public static PromocaoNaPrateleira? De(
        IEnumerable<Promocao> vigentes, Guid produtoId, IReadOnlySet<Guid> categorias, decimal preco)
    {
        ArgumentNullException.ThrowIfNull(vigentes);
        var linha = new LinhaPromocao(1, produtoId, 1m, preco, Numeros.Arredondamento.Arred2(preco)) { Categorias = categorias };
        var dele = vigentes.Where(p => p.Regra is not RegraPromocao.FormaPagamento && p.Atinge(linha)).ToList();
        if (dele.Count == 0)
        {
            return null;
        }

        var desconto = MotorPromocao.AvaliarVigentes([linha], dele).Total;
        return new PromocaoNaPrateleira(
            desconto > 0m ? linha.ValorBruto - desconto : null,
            [.. dele.Select(p => p.Nome).Distinct().Order(StringComparer.CurrentCultureIgnoreCase)]);
    }
}
