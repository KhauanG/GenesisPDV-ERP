using GenesisPDV.Core.Precos;

namespace GenesisPDV.Core.Vendas;

/// <summary>
/// As promoções da loja que a venda avalia e a hora corrigida em que a vigência é medida (a da última inclusão). Lista
/// vazia = promoções desligadas (<c>pdv.promocoes</c>): o próximo recálculo tira as que os itens tinham.
/// </summary>
public sealed record PromocoesDaVenda(IReadOnlyList<Promocao> Lista, DateTimeOffset Em);

/// <summary>A oferta de pagar a venda inteira na forma com promoção (F3-Q9, D80; F3-B36).</summary>
/// <param name="Percentual">O % da promoção; nulo quando mais de uma da mesma forma se aplica com percentuais diferentes.</param>
/// <param name="Em">A hora da oferta: a vigência não é medida de novo ao lançar (o cliente pode levar um minuto no PIX).</param>
/// <param name="Falta">O que falta pagar com o desconto (o total novo menos o já pago na mesma forma).</param>
public sealed record OfertaFormaPagamento(
    Guid FormaPagamentoId, string Forma, decimal? Percentual, DateTimeOffset Em, decimal TotalAntes, decimal TotalDepois, decimal Falta)
{
    public decimal Desconto => TotalAntes - TotalDepois;
}
