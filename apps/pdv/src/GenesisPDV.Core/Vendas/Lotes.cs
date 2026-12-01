using System.Globalization;
using GenesisPDV.Core.Numeros;

namespace GenesisPDV.Core.Vendas;

/// <summary>
/// Um lote como o caixa o lista (PDV 10.8, 27.3; 10.10, regra 8; MD 3.6.9; Fase 3, F3-B20): <c>produtos_lotes</c> vivo e
/// ativo do produto (sem variação) com <c>estoque_id</c> = o estoque da loja ou nulo, e o <see cref="Saldo"/> do
/// <c>saldos_lote</c> no estoque da loja (0 sem linha).
/// </summary>
/// <param name="EstoqueId">O estoque do lote; nulo = lote sem estoque (de qualquer entrada).</param>
/// <param name="Descricao">A descrição do produto (a coluna do <c>Alt+V</c>); vazia na lista do item.</param>
public sealed record LoteCaixa(
    Guid Id,
    Guid ProdutoId,
    string Codigo,
    DateOnly? Validade,
    Guid? EstoqueId,
    decimal Saldo,
    string Descricao = "");

/// <summary>
/// O lote gravado no item (<c>itens_venda.lote_id</c> + os snapshots <c>lote</c> e <c>validade_lote</c>; PDV 10.8): o da
/// lista, com o id e a validade, ou o texto digitado que não está nela ("Lote não cadastrado", id e validade nulos; a
/// nuvem o procura pelo código, D76).
/// </summary>
public sealed record LoteItem(Guid? Id, string Codigo, DateOnly? Validade)
{
    public static LoteItem Da(LoteCaixa lote)
    {
        ArgumentNullException.ThrowIfNull(lote);
        return new(lote.Id, lote.Codigo, lote.Validade);
    }

    /// <summary>O texto fora da lista, sem os espaços das pontas (validado por <see cref="RegrasLote.MotivoTexto"/>).</summary>
    public static LoteItem NaoListado(string texto) => new(null, (texto ?? string.Empty).Trim(), null);

    public bool Listado => Id is not null;

    /// <summary>"Lote L-B (val. 05/12/2026)" ou "Lote X99 (não cadastrado)": na tela e no cupom.</summary>
    public string Texto => Listado
        ? Validade is { } v ? $"Lote {Codigo} (val. {v.ToString("dd/MM/yyyy", CultureInfo.InvariantCulture)})" : $"Lote {Codigo}"
        : $"Lote {Codigo} (não cadastrado)";
}

/// <summary>
/// Como o lote vencido foi autorizado (PDV 10.8; 10.10, regra 10): o operador com <c>pdv.venda.vender_vencido</c> só
/// informa o <see cref="Motivo"/> (sem <see cref="Liberacao"/>, nenhuma linha em <c>liberacoes</c>); sem ela, o PIN de
/// quem tem <c>pdv.supervisor</c> e a permissão, e a liberação vira a linha <c>lote_vencido</c> do item.
/// </summary>
public sealed record AutorizacaoVencido(string Motivo, Liberacao? Liberacao = null);

/// <summary>O destaque da validade na lista (PDV 10.8; 10.10, regra 9).</summary>
public enum SituacaoValidade
{
    /// <summary>Sem validade, ou vence depois do prazo do aviso.</summary>
    Normal,

    /// <summary>Vence hoje ou até hoje + <c>pdv.aviso_vencimento_dias</c> (âmbar).</summary>
    AVencer,

    /// <summary>Validade anterior a hoje no fuso da loja (vermelho): bloqueado, com a liberação.</summary>
    Vencido,
}

/// <summary>
/// Regras do lote no caixa (PDV 10.8, 27.3; 10.10, regras 8 a 14; MD 3.6.9; D76, D126; Fase 3, F3-B20). Puras: a consulta
/// dos lotes é do <c>CatalogoLocal</c> e a tela é do App.
/// </summary>
public static class RegrasLote
{
    /// <summary><c>itens_venda.lote</c> é <c>varchar(30)</c> (MD 3.11.3).</summary>
    public const int TamanhoMaximo = 30;

    public const string MensagemNaoCadastrado = "Lote não cadastrado";

    /// <summary>
    /// "Hoje" para o vencimento (regra 9): a data do calendário no fuso da loja, não o dia operacional da D7. Às 23h30 de
    /// 30/11 em <c>America/Sao_Paulo</c> (02h30 de 01/12 em UTC) ainda é 30/11.
    /// </summary>
    public static DateOnly Hoje(DateTimeOffset agora, TimeZoneInfo fuso)
    {
        ArgumentNullException.ThrowIfNull(fuso);
        return DateOnly.FromDateTime(TimeZoneInfo.ConvertTime(agora, fuso).DateTime);
    }

    /// <summary>Vencido = validade anterior a hoje (o que vence hoje ainda vende, em âmbar).</summary>
    public static bool Vencido(DateOnly? validade, DateOnly hoje) => validade is { } v && v < hoje;

    /// <summary>Regra 9: vencido (vermelho), a vencer até hoje + <paramref name="diasAviso"/> (âmbar) ou normal.</summary>
    public static SituacaoValidade Situacao(DateOnly? validade, DateOnly hoje, int diasAviso)
    {
        if (validade is not { } v)
        {
            return SituacaoValidade.Normal;
        }

        if (v < hoje)
        {
            return SituacaoValidade.Vencido;
        }

        return v <= hoje.AddDays(Math.Max(0, diasAviso)) ? SituacaoValidade.AVencer : SituacaoValidade.Normal;
    }

    /// <summary>Dias até a validade (negativo = vencido há tantos dias; 0 = vence hoje); nulo sem validade.</summary>
    public static int? DiasParaVencer(DateOnly? validade, DateOnly hoje) => validade is { } v ? v.DayNumber - hoje.DayNumber : null;

    /// <summary>
    /// A ordem dos lotes no caixa (regra 8; ERP 8.2.12): validade crescente, sem validade por último, o código (ordinal,
    /// como o <c>compararLotesCaixa</c> do shared) e o id. A mesma no <c>Alt+V</c> e no desempate do lote digitado.
    /// </summary>
    public static int Comparar(LoteCaixa a, LoteCaixa b)
    {
        ArgumentNullException.ThrowIfNull(a);
        ArgumentNullException.ThrowIfNull(b);
        if (a.Validade != b.Validade)
        {
            if (a.Validade is null)
            {
                return 1;
            }

            if (b.Validade is null)
            {
                return -1;
            }

            return a.Validade.Value.CompareTo(b.Validade.Value);
        }

        var codigo = string.CompareOrdinal(a.Codigo, b.Codigo);
        return codigo != 0 ? Math.Sign(codigo) : string.CompareOrdinal(Minusculo(a.Id), Minusculo(b.Id));
    }

    public static IReadOnlyList<LoteCaixa> Ordenar(IEnumerable<LoteCaixa> lotes)
    {
        var lista = lotes.ToList();
        lista.Sort(Comparar);
        return lista;
    }

    /// <summary>
    /// Os lotes da lista (regra 8), em ordem: os do estoque da loja (a validade cadastrada para ela, mesmo sem saldo) e os
    /// sem estoque com saldo diferente de zero no estoque da loja. O lote sem estoque zerado (de outra entrada) fica fora:
    /// quem o tem na mão o digita (D76). Quem chama já tirou os inativos, os excluídos e os de variação.
    /// </summary>
    public static IReadOnlyList<LoteCaixa> DaLista(IEnumerable<LoteCaixa> lotes, Guid estoqueLoja) =>
        Ordenar(lotes.Where(l => l.EstoqueId == estoqueLoja || (l.EstoqueId is null && l.Saldo != 0m)));

    /// <summary>O texto digitado na lista (regra 11): não vazio e até 30 caracteres, sem os espaços das pontas.</summary>
    public static string? MotivoTexto(string? texto)
    {
        var t = (texto ?? string.Empty).Trim();
        if (t.Length == 0)
        {
            return "Escolha um lote da lista (↑/↓) ou digite o lote.";
        }

        return t.Length > TamanhoMaximo ? $"O lote tem até {TamanhoMaximo} caracteres." : null;
    }

    /// <summary>
    /// O lote da lista que o texto escolhe (regra 11; a mesma escolha da nuvem na regra 15, <c>escolherLotePeloTexto</c> do
    /// shared, com os mesmos vetores): sem os espaços das pontas e sem diferença de maiúsculas; com mais de um igual, o
    /// de texto exato; sem ele, ou com mais de um exato, o do <paramref name="estoqueId"/> antes do sem estoque e o
    /// primeiro na ordem de <see cref="Comparar"/>. Nulo = nenhum igual (o lote não listado).
    /// </summary>
    public static LoteCaixa? EscolherPeloTexto(string? texto, IReadOnlyList<LoteCaixa> lotes, Guid? estoqueId)
    {
        ArgumentNullException.ThrowIfNull(lotes);
        var digitado = (texto ?? string.Empty).Trim();
        if (digitado.Length == 0)
        {
            return null;
        }

        var minusculo = digitado.ToLowerInvariant();
        var iguais = lotes.Where(l => l.Codigo.Trim().ToLowerInvariant() == minusculo).ToList();
        if (iguais.Count == 0)
        {
            return null;
        }

        var exatos = iguais.Where(l => string.Equals(l.Codigo.Trim(), digitado, StringComparison.Ordinal)).ToList();
        if (exatos.Count == 1)
        {
            return exatos[0];
        }

        var candidatos = exatos.Count > 1 ? exatos : iguais;
        candidatos.Sort((a, b) =>
        {
            var estoque = DoEstoque(a, estoqueId).CompareTo(DoEstoque(b, estoqueId));
            return estoque != 0 ? estoque : Comparar(a, b);
        });
        return candidatos[0];
    }

    /// <summary>
    /// Regra 13: a soma das linhas ativas do mesmo lote na venda (com a que vai entrar) acima do saldo do lote no estoque
    /// da loja → o aviso "Saldo do lote L-B: 2"; nunca bloqueia.
    /// </summary>
    public static string? AvisoSaldo(LoteCaixa lote, decimal naVenda)
    {
        ArgumentNullException.ThrowIfNull(lote);
        return naVenda > lote.Saldo ? $"Saldo do lote {lote.Codigo}: {lote.Saldo.ToString("0.###", NumeroBr.Cultura)}" : null;
    }

    /// <summary>
    /// O aviso do produto sem "Solicita Lote PDV" (regra 14, com <c>pdv.aviso_vencimento</c>): o primeiro lote em ordem
    /// com saldo maior que zero no estoque da loja, se está vencido (vermelho) ou no prazo do âmbar; senão nulo. Só avisa.
    /// </summary>
    public static (LoteCaixa Lote, SituacaoValidade Situacao)? AvisoVencimento(IEnumerable<LoteCaixa> lotes, DateOnly hoje, int diasAviso)
    {
        var primeiro = Ordenar(lotes.Where(l => l.Saldo > 0m)).FirstOrDefault();
        if (primeiro is null)
        {
            return null;
        }

        var situacao = Situacao(primeiro.Validade, hoje, diasAviso);
        return situacao == SituacaoValidade.Normal ? null : (primeiro, situacao);
    }

    /// <summary>"Lote L-I vence em 3 dias (03/12/2026)", "… vence hoje" ou "… VENCIDO desde 20/11/2026".</summary>
    public static string TextoVencimento(LoteCaixa lote, DateOnly hoje)
    {
        ArgumentNullException.ThrowIfNull(lote);
        if (lote.Validade is not { } v)
        {
            return $"Lote {lote.Codigo} sem validade";
        }

        var data = v.ToString("dd/MM/yyyy", CultureInfo.InvariantCulture);
        var dias = v.DayNumber - hoje.DayNumber;
        return dias switch
        {
            < 0 => $"Lote {lote.Codigo} VENCIDO desde {data}",
            0 => $"Lote {lote.Codigo} vence hoje ({data})",
            1 => $"Lote {lote.Codigo} vence amanhã ({data})",
            _ => $"Lote {lote.Codigo} vence em {dias} dias ({data})",
        };
    }

    private static int DoEstoque(LoteCaixa l, Guid? estoqueId) => estoqueId is { } e && l.EstoqueId == e ? 0 : 1;

    private static string Minusculo(Guid id) => id.ToString().ToLowerInvariant();
}
