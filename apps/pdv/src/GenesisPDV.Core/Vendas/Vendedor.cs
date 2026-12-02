using System.Globalization;
using System.Text;

namespace GenesisPDV.Core.Vendas;

/// <summary>
/// Um vendedor (atendente) que o caixa oferece no <c>F7</c> (PDV 15; Fase 3, F3-B28): usuário ativo do espelho com "É
/// Vendedor" e a loja do terminal nas lojas permitidas (o Master vale em todas).
/// </summary>
public sealed record VendedorLocal(Guid Id, int Codigo, string Nome);

/// <summary>
/// As três chaves do vendedor (PDV 15; ERP 9.9; Fase 3, F3-B28), lidas da loja do terminal. Pela D28 (F3-Q10 = (A)) todas
/// ficam desligadas por padrão: o recurso fica pronto e o balcão não muda.
/// </summary>
/// <param name="ForcaEscolha">
/// <c>pdv.forca_escolha_vendedor</c>: a venda não aceita o primeiro item sem vendedor (o item lido espera a escolha e entra
/// logo depois dela), e o vendedor não sai da venda.
/// </param>
/// <param name="SolicitaNaFinalizacao">
/// <c>pdv.solicita_vendedor_finalizacao</c>: o <c>F10</c> da venda sem vendedor pede o vendedor antes do pagamento; o
/// <c>Esc</c> segue sem ele, salvo com a <paramref name="ForcaEscolha"/> também ligada.
/// </param>
/// <param name="Atendente">
/// <c>pdv.atendente_ao_inves_vendedor</c>: os rótulos do caixa e do cupom dizem "Atendente" no lugar de "Vendedor" (só o
/// texto: a regra e o <c>vendedor_id</c> são os mesmos).
/// </param>
public sealed record ConfiguracaoVendedor(bool ForcaEscolha, bool SolicitaNaFinalizacao, bool Atendente)
{
    /// <summary>As três desligadas (o padrão do catálogo; também o caixa sem o recurso da onda R3).</summary>
    public static readonly ConfiguracaoVendedor Desligada = new(false, false, false);

    /// <summary>"Vendedor" ou "Atendente" (PDV 15: só o texto muda).</summary>
    public string Rotulo => Atendente ? "Atendente" : "Vendedor";

    /// <summary>O primeiro item da venda espera a escolha do vendedor (sem o vendedor já escolhido para ela).</summary>
    public bool ExigeAntesDoPrimeiroItem(Guid? vendedorEscolhido) => ForcaEscolha && vendedorEscolhido is null;

    /// <summary>O <c>F10</c> pede o vendedor: a venda está sem ele e uma das duas chaves está ligada.</summary>
    public bool PedeNaFinalizacao(Guid? vendedorDaVenda) => (SolicitaNaFinalizacao || ForcaEscolha) && vendedorDaVenda is null;

    /// <summary>Com a "Força escolha" ligada, o pedido do <c>F10</c> não se pula (<c>Esc</c> volta aos itens) e o vendedor não sai da venda.</summary>
    public bool Obrigatorio => ForcaEscolha;
}

/// <summary>As regras puras do vendedor no caixa (PDV 15; F3-B28): a busca da lista e o padrão da venda nova.</summary>
public static class RegrasVendedor
{
    /// <summary>Quantos vendedores a lista do <c>F7</c> mostra de uma vez.</summary>
    public const int LimiteLista = 50;

    /// <summary>
    /// A lista do <c>F7</c> com a <paramref name="busca"/>: vazia, todos (por nome); só dígitos, o código exato primeiro e
    /// depois os nomes que os contêm; texto, os nomes com todas as palavras (sem acento nem caixa).
    /// </summary>
    public static IReadOnlyList<VendedorLocal> Filtrar(IEnumerable<VendedorLocal> vendedores, string? busca)
    {
        ArgumentNullException.ThrowIfNull(vendedores);
        var ordenados = vendedores.OrderBy(v => SemAcento(v.Nome), StringComparer.Ordinal).ThenBy(v => v.Codigo).ToList();
        var filtro = (busca ?? string.Empty).Trim();
        if (filtro.Length == 0)
        {
            return ordenados.Take(LimiteLista).ToList();
        }

        var codigo = int.TryParse(filtro, NumberStyles.None, CultureInfo.InvariantCulture, out var n) ? n : (int?)null;
        var palavras = SemAcento(filtro).Split(' ', StringSplitOptions.RemoveEmptyEntries);
        return ordenados
            .Where(v => (codigo is not null && v.Codigo == codigo) || palavras.All(p => SemAcento(v.Nome).Contains(p, StringComparison.Ordinal)))
            .OrderByDescending(v => codigo is not null && v.Codigo == codigo)
            .Take(LimiteLista)
            .ToList();
    }

    /// <summary>
    /// O vendedor de uma venda nova (PDV 15, "padrão = operador se ele for É Vendedor"): o escolhido antes do primeiro item,
    /// senão o próprio operador quando ele está na lista dos vendedores; senão nenhum.
    /// </summary>
    public static Guid? DaVendaNova(Guid? escolhido, Guid operadorId, IEnumerable<VendedorLocal> vendedores)
    {
        ArgumentNullException.ThrowIfNull(vendedores);
        return escolhido ?? (vendedores.Any(v => v.Id == operadorId) ? operadorId : null);
    }

    private static string SemAcento(string texto)
    {
        var normalizado = texto.ToUpperInvariant().Normalize(NormalizationForm.FormD);
        var sb = new StringBuilder(normalizado.Length);
        foreach (var c in normalizado)
        {
            if (CharUnicodeInfo.GetUnicodeCategory(c) != UnicodeCategory.NonSpacingMark)
            {
                sb.Append(c);
            }
        }

        return sb.ToString().Normalize(NormalizationForm.FormC);
    }
}

/// <summary>
/// A venda nova com "Força escolha do vendedor" sem o vendedor escolhido (PDV 15; F3-B28): o item não entra e a tela abre a
/// escolha (o <c>F7</c>). A tela de venda pede o vendedor antes; esta é a guarda de quem inclui por outro caminho.
/// </summary>
public sealed class VendedorObrigatorioException(string rotulo)
    : Comum.RegraNegocioException($"Escolha o {rotulo.ToLowerInvariant()} antes do primeiro item.");
