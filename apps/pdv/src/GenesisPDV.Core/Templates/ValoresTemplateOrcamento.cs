using System.Globalization;
using GenesisPDV.Core.Numeros;

namespace GenesisPDV.Core.Templates;

/// <summary>Um item do orçamento para o template (o item do <c>OrcamentoParaTemplate</c> do shared).</summary>
public sealed record ItemOrcamentoTemplate(
    int? ProdutoCodigo, string Descricao, decimal Quantidade, string Unidade, decimal PrecoUnitario, decimal DescontoItem, decimal ValorTotal);

/// <summary>O que o orçamento precisa para virar valores de template (o <c>OrcamentoParaTemplate</c> do shared).</summary>
public sealed record OrcamentoTemplate(
    int Codigo,
    DateOnly Data,
    DateOnly ValidoAte,
    string? VendedorNome,
    string Nome,
    string? PessoaDocumento,
    string? Telefone,
    string? Email,
    string? Observacoes,
    string? CondicoesPagamento,
    decimal SubtotalBruto,
    decimal DescontoValor,
    decimal Total,
    IReadOnlyList<ItemOrcamentoTemplate> Itens);

/// <summary>Os valores de um documento para o template: nome canônico → texto já formatado (nulo = vazio), mais os itens.</summary>
public sealed record ValoresTemplate(IReadOnlyDictionary<string, string?> Valores, IReadOnlyList<ItemTemplate> Itens);

/// <summary>
/// Os valores do orçamento para o <c>orcamento_logado</c> (o <c>valoresDoOrcamento</c> do shared, que o Imprimir/PDF do ERP
/// usa; conferido pelos vetores <c>orcamento.termico.vetores.json</c>): o cliente, as datas, o vendedor, os itens na ordem e
/// os totais (o desconto soma o dos itens e o do total; o orçamento não tem acréscimo nem frete). A empresa e a loja vêm dos
/// <paramref name="valoresBase"/> (montados do espelho como o <c>GET /templates-documentos/padrao</c> da nuvem).
/// </summary>
public static class ValoresTemplateOrcamento
{
    public static ValoresTemplate Montar(OrcamentoTemplate o, IReadOnlyDictionary<string, string?>? valoresBase = null)
    {
        ArgumentNullException.ThrowIfNull(o);
        var descontoItens = o.Itens.Sum(i => i.DescontoItem);
        var valores = new Dictionary<string, string?>(StringComparer.Ordinal);
        foreach (var (chave, valor) in valoresBase ?? new Dictionary<string, string?>())
        {
            valores[chave] = valor;
        }

        valores["cliente.nome"] = o.Nome;
        valores["cliente.documento"] = string.IsNullOrEmpty(o.PessoaDocumento) ? null : Documento(o.PessoaDocumento);
        valores["cliente.telefone"] = o.Telefone;
        valores["cliente.email"] = o.Email;
        valores["orcamento.codigo"] = o.Codigo.ToString(CultureInfo.InvariantCulture);
        valores["orcamento.data"] = Data(o.Data);
        valores["orcamento.validade"] = Data(o.ValidoAte);
        valores["orcamento.vendedor"] = o.VendedorNome;
        valores["orcamento.observacoes"] = o.Observacoes;
        valores["totais.subtotal"] = Reais(o.SubtotalBruto);
        valores["totais.desconto"] = Reais(descontoItens + o.DescontoValor);
        valores["totais.acrescimo"] = Reais(0m);
        valores["totais.frete"] = Reais(0m);
        valores["orcamento.total"] = Reais(o.Total);
        valores["condicoes_pagamento"] = o.CondicoesPagamento;
        var itens = o.Itens.Select(i => new ItemTemplate(
            i.ProdutoCodigo?.ToString(CultureInfo.InvariantCulture) ?? string.Empty, i.Descricao, Quantidade(i.Quantidade), i.Unidade,
            Reais(i.PrecoUnitario), Reais(i.DescontoItem), Reais(i.ValorTotal))).ToList();
        return new ValoresTemplate(valores, itens);
    }

    /// <summary><c>R$ 1.234,56</c> (o <c>reaisTemplate</c> do shared: duas casas, metade para cima; o negativo com o sinal antes).</summary>
    public static string Reais(decimal valor) =>
        (valor < 0m ? "-" : string.Empty) + "R$ " + Arredondamento.Arred2(Math.Abs(valor)).ToString("#,##0.00", NumeroBr.Cultura);

    /// <summary>A quantidade sem os zeros à direita, com vírgula (<c>12</c>, <c>1,5</c>, <c>0,375</c>; o <c>quantidadeTemplate</c>).</summary>
    public static string Quantidade(decimal valor) =>
        valor.ToString("0.############################", CultureInfo.InvariantCulture).Replace('.', ',');

    /// <summary><c>dd/mm/aaaa</c>.</summary>
    public static string Data(DateOnly data) => data.ToString("dd/MM/yyyy", CultureInfo.InvariantCulture);

    /// <summary>O CPF (11 dígitos) ou o CNPJ (14) com a máscara; outro formato sai como veio (o <c>formatarCpfCnpj</c>).</summary>
    public static string Documento(string? documento) => documento switch
    {
        null or "" => string.Empty,
        { Length: 11 } c => $"{c[..3]}.{c[3..6]}.{c[6..9]}-{c[9..]}",
        { Length: 14 } c => $"{c[..2]}.{c[2..5]}.{c[5..8]}/{c[8..12]}-{c[12..]}",
        _ => documento,
    };
}
