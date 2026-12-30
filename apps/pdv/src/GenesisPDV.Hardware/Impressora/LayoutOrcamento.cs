using System.Globalization;
using GenesisPDV.Core.Numeros;

namespace GenesisPDV.Hardware.Impressora;

/// <summary>Uma linha do orçamento impresso: a quantidade, a unidade, a descrição, o preço unitário e o valor da linha.</summary>
public sealed record ItemOrcamentoImpresso(decimal Quantidade, string Unidade, string Descricao, decimal PrecoUnitario, decimal ValorTotal);

/// <summary>
/// O que o orçamento salvo no caixa leva na térmica (PDV 24.2; Fase 3, F3-B73; README do PDV › decisão 144): o número
/// <c>ORC</c> (o <c>Code128</c> que o campo da venda lê para importar), a data, a validade, o cliente, as linhas, o subtotal,
/// o desconto e o total, e as observações. Documento não fiscal.
/// </summary>
public sealed record DadosOrcamentoImpresso(
    string NomeLoja,
    string Codigo,
    DateOnly Data,
    DateOnly ValidoAte,
    string Cliente,
    string? Telefone,
    IReadOnlyList<ItemOrcamentoImpresso> Itens,
    decimal SubtotalBruto,
    decimal Desconto,
    decimal Total,
    string? Observacoes,
    string Operador);

/// <summary>
/// O layout simples do caixa para o orçamento (F3-B73), ao lado do <see cref="LayoutCupomTroca"/>: o caixa não renderiza o
/// template <c>orcamento_logado</c> da nuvem (F3-B55, em HTML para o A4 do ERP), e a térmica sai com este. Cabe em 48 e em
/// 32 colunas (o texto longo quebra na palavra).
/// </summary>
public static class LayoutOrcamento
{
    public const string TipoDocumento = "orcamento";
    public const string Titulo = "ORÇAMENTO";
    public const string NaoFiscal = "Documento não fiscal — não vale como venda";
    public const string Aviso = "Apresente este número no caixa para comprar com os preços do orçamento até a validade.";

    public static byte[] Imprimir(DadosOrcamentoImpresso o, int colunas = 48)
    {
        ArgumentNullException.ThrowIfNull(o);
        var p = new ConstrutorEscPos(colunas);
        p.Centro(o.NomeLoja.ToUpperInvariant(), negrito: true);
        p.Centro($"{Titulo} {o.Codigo}", negrito: true);
        p.Separador();
        p.Code128(o.Codigo);
        p.Avancar(1);
        p.Colunado("Data:", o.Data.ToString("dd/MM/yyyy", CultureInfo.InvariantCulture));
        p.Colunado("Válido até:", o.ValidoAte.ToString("dd/MM/yyyy", CultureInfo.InvariantCulture));
        p.Linha($"Cliente: {o.Cliente.Trim()}");
        if (!string.IsNullOrWhiteSpace(o.Telefone))
        {
            p.Linha($"Telefone: {o.Telefone.Trim()}");
        }

        p.Separador();
        foreach (var i in o.Itens)
        {
            p.Linha(i.Descricao);
            p.Colunado($"  {Quantidade(i.Quantidade, i.Unidade)} x {NumeroBr.Dinheiro(i.PrecoUnitario)}", NumeroBr.Dinheiro(i.ValorTotal));
        }

        p.Separador();
        p.Colunado("Subtotal:", $"R$ {NumeroBr.Dinheiro(o.SubtotalBruto)}");
        if (o.Desconto > 0m)
        {
            p.Colunado("Desconto:", $"- R$ {NumeroBr.Dinheiro(o.Desconto)}");
        }

        p.Colunado("Total:", $"R$ {NumeroBr.Dinheiro(o.Total)}");
        if (!string.IsNullOrWhiteSpace(o.Observacoes))
        {
            p.Separador();
            p.Linha($"Obs.: {o.Observacoes.Trim()}");
        }

        p.Linha($"Operador: {o.Operador}");
        p.Avancar(1);
        p.Centro(Aviso);
        p.Centro(NaoFiscal);
        p.Cortar();
        return p.ParaBytes();
    }

    /// <summary>"2 UN" na quantidade inteira; "1,250 KG" na fracionada.</summary>
    private static string Quantidade(decimal quantidade, string unidade) =>
        (decimal.Truncate(quantidade) == quantidade ? quantidade.ToString("0", NumeroBr.Cultura) : NumeroBr.Quantidade(quantidade)) + " " + unidade;
}
