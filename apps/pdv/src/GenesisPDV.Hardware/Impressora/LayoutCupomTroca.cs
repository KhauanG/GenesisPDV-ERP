using System.Globalization;
using GenesisPDV.Core.Numeros;

namespace GenesisPDV.Hardware.Impressora;

/// <summary>Um item do cupom de troca: a quantidade e a descrição, sem preço (PDV 19.3).</summary>
public sealed record ItemCupomTroca(decimal Quantidade, string Unidade, string Descricao);

/// <summary>
/// O que o cupom de troca leva (PDV 19.3; F3-B49; D95 = F3-Q24 (A)): o código <c>CT…</c> da venda (loja, caixa, número e o
/// DV Luhn, <c>CodigoVale.MontarCupomTroca</c>), a venda, os itens com as quantidades e o prazo (a data da venda + <c>pdv.dias_validade_cupom_troca</c>).
/// Nada de preço nem de forma de pagamento: o cupom vai junto com o presente.
/// </summary>
public sealed record DadosCupomTroca(
    string NomeLoja,
    string Codigo,
    string NumeroVenda,
    DateTimeOffset VendidaEm,
    DateOnly ValidoAte,
    IReadOnlyList<ItemCupomTroca> Itens);

/// <summary>Um item devolvido no comprovante da troca: a quantidade, a descrição e o valor creditado.</summary>
public sealed record ItemComprovanteTroca(decimal Quantidade, string Descricao, decimal Valor);

/// <summary>
/// O que o comprovante da troca leva (PDV 13.4, 19.3; F3-B49): a venda de origem (ou "sem a venda de origem"), os itens
/// devolvidos com o valor, o total, o destino do crédito (o código do vale, nunca os 4 dígitos; o dinheiro; a troca
/// imediata), o motivo, o operador e quem liberou.
/// </summary>
/// <param name="VendaOrigem">O número de exibição da venda de origem; nulo na troca sem ela (D224).</param>
/// <param name="Destino">"Vale-troca", "Dinheiro" ou "Troca imediata" (o texto curto que sai na linha "Destino:").</param>
/// <param name="CodigoVale">O código do vale emitido (o papel do vale é outro); nulo no dinheiro.</param>
public sealed record DadosComprovanteTroca(
    string NomeLoja,
    string? VendaOrigem,
    DateTimeOffset OcorridaEm,
    IReadOnlyList<ItemComprovanteTroca> Itens,
    decimal Total,
    string Destino,
    string? CodigoVale,
    string? Cliente,
    string Motivo,
    string Operador,
    string? AutorizadoPor);

/// <summary>
/// O cupom de troca e o comprovante da troca na térmica (PDV 19.3; F3-B49), ao lado do <see cref="LayoutVale"/>: o cupom
/// leva o Code128 do <c>CT…</c> que o Ctrl+T lê para achar a venda; o comprovante, o que voltou e para onde foi o crédito.
/// Os dois são documentos não fiscais e cabem em 48 e em 32 colunas (o texto longo quebra na palavra).
/// </summary>
public static class LayoutCupomTroca
{
    public const string TipoDocumentoCupom = "cupom_troca";
    public const string TipoDocumentoComprovante = "troca_comprovante";
    public const string TituloCupom = "CUPOM DE TROCA";
    public const string TituloComprovante = "COMPROVANTE DE TROCA";
    public const string RotuloValidade = "Válido para troca até:";
    public const string AvisoCupom = "Apresente este cupom para trocar. Sem preços.";
    public const string NaoFiscal = "Documento não fiscal";

    public static byte[] CupomTroca(DadosCupomTroca c, TimeZoneInfo fuso, int colunas = 48)
    {
        ArgumentNullException.ThrowIfNull(c);
        ArgumentNullException.ThrowIfNull(fuso);
        var p = new ConstrutorEscPos(colunas);
        p.Centro(c.NomeLoja.ToUpperInvariant(), negrito: true);
        p.Centro(TituloCupom, negrito: true);
        p.Separador();
        p.Code128(c.Codigo);
        p.Avancar(1);
        p.Colunado("Venda:", c.NumeroVenda);
        p.Colunado("Data:", TimeZoneInfo.ConvertTime(c.VendidaEm, fuso).ToString("dd/MM/yyyy HH:mm", CultureInfo.InvariantCulture));
        p.Separador();
        foreach (var i in c.Itens)
        {
            p.Linha($"{Quantidade(i.Quantidade, i.Unidade)}  {i.Descricao}");
        }

        p.Separador();
        p.Colunado(RotuloValidade, c.ValidoAte.ToString("dd/MM/yyyy", CultureInfo.InvariantCulture));
        p.Centro(AvisoCupom);
        p.Avancar(1);
        p.Centro(NaoFiscal);
        p.Cortar();
        return p.ParaBytes();
    }

    public static byte[] ComprovanteTroca(DadosComprovanteTroca t, TimeZoneInfo fuso, int colunas = 48)
    {
        ArgumentNullException.ThrowIfNull(t);
        ArgumentNullException.ThrowIfNull(fuso);
        var p = new ConstrutorEscPos(colunas);
        p.Centro(t.NomeLoja.ToUpperInvariant(), negrito: true);
        p.Centro(TituloComprovante, negrito: true);
        p.Separador();
        p.Colunado("Venda de origem:", t.VendaOrigem ?? "sem a venda");
        p.Colunado("Data:", TimeZoneInfo.ConvertTime(t.OcorridaEm, fuso).ToString("dd/MM/yyyy HH:mm", CultureInfo.InvariantCulture));
        p.Separador();
        foreach (var i in t.Itens)
        {
            p.Colunado($"{Quantidade(i.Quantidade, "x")}  {i.Descricao}", NumeroBr.Dinheiro(i.Valor));
        }

        p.Separador();
        p.Colunado("Total devolvido:", $"R$ {NumeroBr.Dinheiro(t.Total)}");
        p.Colunado("Destino:", t.Destino);
        if (!string.IsNullOrWhiteSpace(t.CodigoVale))
        {
            p.Colunado("Vale:", t.CodigoVale);
        }

        if (!string.IsNullOrWhiteSpace(t.Cliente))
        {
            p.Linha($"Cliente: {t.Cliente.Trim()}");
        }

        p.Linha($"Motivo: {t.Motivo}");
        p.Linha($"Operador: {t.Operador}");
        if (!string.IsNullOrWhiteSpace(t.AutorizadoPor))
        {
            p.Linha($"Liberado por: {t.AutorizadoPor}");
        }

        p.Avancar(1);
        p.Centro(NaoFiscal);
        p.Cortar();
        return p.ParaBytes();
    }

    /// <summary>"2 UN" na quantidade inteira; "1,250 KG" na fracionada (no comprovante, "2 x").</summary>
    private static string Quantidade(decimal quantidade, string unidade) =>
        (decimal.Truncate(quantidade) == quantidade ? quantidade.ToString("0", NumeroBr.Cultura) : NumeroBr.Quantidade(quantidade)) + " " + unidade;
}
