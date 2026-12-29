using GenesisPDV.Core.Comum;
using GenesisPDV.Core.Numeros;

namespace GenesisPDV.Core.Vendas;

/// <summary>
/// Uma linha de <c>itens_orcamento</c> do orçamento salvo no caixa (PDV 24.2; Fase 3, F3-B73): o produto (o combo é o
/// produto kit), a quantidade, o preço unitário (o gelado dentro dele), o desconto do item (o do operador mais o da
/// promoção) e o <c>valor_total</c> = <c>arred2(quantidade × preço)</c> − desconto, como o <c>calcularOrcamento</c> do shared.
/// </summary>
public sealed record ItemNovoOrcamento(
    Guid Id,
    int Sequencia,
    Guid ProdutoId,
    string Descricao,
    string Unidade,
    decimal Quantidade,
    decimal PrecoUnitario,
    decimal DescontoItem,
    decimal ValorTotal)
{
    /// <summary>O valor bruto da linha: <c>arred2(quantidade × preço)</c> (o <c>subtotal_bruto</c> soma este).</summary>
    public decimal ValorBruto => Arredondamento.Arred2(Quantidade * PrecoUnitario);
}

/// <summary>
/// O orçamento que o "Salvar como orçamento" do F9 grava (PDV 24.2; Fase 3, F3-B73; README do PDV › decisão 144): o
/// cabeçalho de <c>orcamentos</c> (o que o operador digitou no diálogo e o que veio da venda) e as linhas. É o payload do
/// <c>orcamento.criado_no_caixa</c> v1 e a linha local do espelho (<c>versao = 0</c>, <c>criado_localmente = 1</c>, MD 4.2),
/// com o código pendente até o resultado do evento.
/// </summary>
/// <param name="DescontoTipo"><c>valor</c>, <c>percentual</c> ou nulo sem desconto no total.</param>
/// <param name="OrigemTerminalId">O terminal que criou (o <c>origem_terminal_id</c>).</param>
public sealed record NovoOrcamento(
    Guid Id,
    Guid LojaId,
    Guid? PessoaId,
    string Nome,
    string? Email,
    string? Telefone,
    DateOnly Data,
    short DiasValidade,
    Guid? VendedorId,
    string? DescontoTipo,
    decimal DescontoValor,
    decimal? DescontoPct,
    decimal SubtotalBruto,
    decimal Total,
    string? CondicoesPagamento,
    string? Observacoes,
    Guid OrigemTerminalId,
    IReadOnlyList<ItemNovoOrcamento> Itens)
{
    /// <summary><c>data + dias_validade</c> (a coluna calculada do espelho).</summary>
    public DateOnly ValidoAte => Data.AddDays(DiasValidade);
}

/// <summary>
/// O que a venda leva para o orçamento (montado por <see cref="OrcamentoDaVenda.Montar"/>), antes do que o operador digita:
/// as linhas, o subtotal, o desconto no total em R$, o total, o cliente e o vendedor da venda, e os avisos do que se perde
/// (a marca "GELADO", o lote, os cascos).
/// </summary>
public sealed record ConteudoOrcamento(
    IReadOnlyList<ItemNovoOrcamento> Itens,
    decimal SubtotalBruto,
    decimal DescontoItens,
    decimal DescontoValor,
    decimal Total,
    Guid? PessoaId,
    Guid? VendedorId,
    IReadOnlyList<string> Avisos);

/// <summary>
/// A venda em andamento vira o conteúdo de um orçamento (PDV 24.2; Fase 3, F3-B73; D253 = F3-Q47; README do PDV › decisão
/// 144). Recusa, com o motivo e o item (o <c>itens_orcamento</c> não guarda esses dados, e importar perderia a baixa do
/// estoque): o complemento, o combo com um componente trocado, o item de balança por valor, o pagamento já lançado, a venda
/// sem item, a venda que veio de um orçamento importado (não se salva orçamento de orçamento) e o acréscimo no total (o
/// orçamento não tem acréscimo). O gelado vai dentro do preço unitário (com o aviso de que a marca se perde); o desconto da
/// promoção vai no <c>desconto_item</c>; lote e casco não vão. O combo sem troca vira uma linha do produto kit, com o preço
/// por combo, como o <c>valorBrutoComboOrcamento</c> do shared (o caixa o expande de novo ao importar). O desconto no total
/// do operador vai em R$ (<c>desconto_tipo = 'valor'</c>); o crédito dos cascos descontados não vai (os cascos ficam de fora).
/// </summary>
public static class OrcamentoDaVenda
{
    public const string MensagemVendaVazia = "A venda não tem itens para salvar como orçamento.";

    public const string MensagemComPagamento =
        "A venda já tem pagamento lançado: remova os pagamentos (F10 › Del) antes de salvar como orçamento.";

    public const string MensagemComAcrescimo =
        "O orçamento não leva acréscimo no total: tire o acréscimo da venda (F6) antes de salvar como orçamento.";

    public const string MensagemForaDoAndamento = "Só a venda em andamento (fora do pagamento) pode ser salva como orçamento.";

    public static string MensagemDeOrcamento(string codigo) =>
        $"A venda veio do orçamento {codigo}: tire o orçamento (F9 › Ctrl+Del) antes de salvar outro (não se salva orçamento de orçamento).";

    public const string AvisoGelado = "A marca \"GELADO\" não vai para o orçamento: o acréscimo da gelada ficou no preço unitário";

    public const string AvisoLote = "O lote dos itens não vai para o orçamento";

    public const string AvisoCascos = "Os cascos (vasilhames) da venda não vão para o orçamento";

    /// <summary>O tamanho de <c>itens_orcamento.descricao</c> e <c>unidade</c> (o contrato zod).</summary>
    private const int TamanhoDescricao = 120;

    private const int TamanhoUnidade = 6;

    /// <summary>
    /// Monta o conteúdo do orçamento da venda (ver o resumo da classe) ou lança <see cref="RegraNegocioException"/> com o motivo.
    /// </summary>
    /// <param name="unidadeDoKit">A unidade do produto kit (o cadastro); nula, "UN".</param>
    /// <param name="novoId">O id de cada linha nova (os testes fixam; o caixa usa o UUID v7).</param>
    public static ConteudoOrcamento Montar(Venda venda, Func<Guid, string?>? unidadeDoKit = null, Func<Guid>? novoId = null)
    {
        ArgumentNullException.ThrowIfNull(venda);
        novoId ??= Guid.CreateVersion7;
        if (venda.Orcamento is { } importado)
        {
            throw new RegraNegocioException(MensagemDeOrcamento(importado.Codigo));
        }

        if (venda.Status != StatusVenda.EmAndamento)
        {
            throw new RegraNegocioException(MensagemForaDoAndamento);
        }

        if (venda.PagamentosAtivos.Any())
        {
            throw new RegraNegocioException(MensagemComPagamento);
        }

        if (venda.AcrescimoTotal > 0m)
        {
            throw new RegraNegocioException(MensagemComAcrescimo);
        }

        var ativos = venda.ItensAtivos.ToList();
        var produtos = ativos.Where(i => !i.EhCasco).ToList();
        foreach (var item in produtos)
        {
            if (item.TemComplementos)
            {
                throw new RegraNegocioException(
                    $"Item {item.Sequencia} ({item.Descricao}) tem complemento: o orçamento não guarda complementos. Tire o item (F4) antes de salvar.");
            }

            if (item.OrigemPreco == OrigemPreco.Balanca)
            {
                throw new RegraNegocioException(
                    $"Item {item.Sequencia} ({item.Descricao}) é da balança pelo valor da etiqueta: o orçamento não guarda o valor da etiqueta. Tire o item (F4) antes de salvar.");
            }

            if (item.Kit is { AlternativaId: not null } kit)
            {
                throw new RegraNegocioException(
                    $"Item {item.Sequencia} ({item.Descricao}) é de um combo {kit.Descricao} com componente trocado: o orçamento só guarda o combo padrão. Tire o combo (F4) antes de salvar.");
            }
        }

        if (produtos.Count == 0)
        {
            throw new RegraNegocioException(MensagemVendaVazia);
        }

        var linhas = new List<ItemNovoOrcamento>();
        foreach (var grupo in produtos.GroupBy(i => i.Kit?.GrupoId ?? i.Id))
        {
            var primeira = grupo.First();
            // O alvo é o valor da venda depois dos descontos do item (o do operador mais o da promoção): o desconto da linha
            // é o que leva o bruto até ele (o centavo a mais do preço recalculado em 4 casas entra nele, PrecoQueCobre).
            var alvo = grupo.Sum(i => i.BaseRateio);
            ItemNovoOrcamento linha;
            if (primeira.Kit is { } kit)
            {
                // O combo vira uma linha do produto kit, com o preço por combo; a soma das linhas dele (o gelado de um
                // componente entra aqui) é o bruto.
                var brutoCombo = grupo.Sum(i => i.ValorBruto);
                var preco = Arredondamento.Arred2(kit.Quantidade * kit.PrecoUnitario) == brutoCombo
                    ? kit.PrecoUnitario
                    : PrecoQueCobre(brutoCombo, kit.Quantidade);
                linha = Linha(novoId(), linhas.Count + 1, kit.ProdutoId, kit.Descricao, unidadeDoKit?.Invoke(kit.ProdutoId) ?? "UN",
                    kit.Quantidade, preco, alvo);
            }
            else
            {
                // O preço da embalagem rateado pelo fator (o fardo) ou o gelado: o bruto da venda não é quantidade × preço.
                var preco = Arredondamento.Arred2(primeira.Quantidade * primeira.PrecoUnitario) == primeira.ValorBruto
                    ? primeira.PrecoUnitario
                    : PrecoQueCobre(primeira.ValorBruto, primeira.Quantidade);
                linha = Linha(novoId(), linhas.Count + 1, primeira.ProdutoId, primeira.Descricao, primeira.Unidade, primeira.Quantidade, preco, alvo);
            }

            linhas.Add(linha);
        }

        var subtotal = linhas.Sum(l => l.ValorBruto);
        var descontoItens = linhas.Sum(l => l.DescontoItem);
        var descontoTotal = Math.Clamp(venda.DescontoTotal - venda.DescontoCascos - venda.DescontoOrcamento, 0m, subtotal - descontoItens);
        var avisos = new List<string>();
        if (produtos.Any(i => i.Gelado))
        {
            avisos.Add($"{AvisoGelado} ({string.Join(", ", produtos.Where(i => i.Gelado).Select(i => i.Descricao).Distinct())}).");
        }

        if (produtos.Any(i => i.Lote is not null))
        {
            avisos.Add(AvisoLote + ".");
        }

        if (ativos.Any(i => i.EhCasco) || venda.DescontoCascos > 0m)
        {
            avisos.Add(AvisoCascos + ".");
        }

        return new ConteudoOrcamento(
            linhas, subtotal, descontoItens, descontoTotal, subtotal - descontoItens - descontoTotal, venda.ClienteId, venda.VendedorId, avisos);
    }

    /// <summary>
    /// A linha com o preço dado e o <paramref name="alvo"/> (o valor da venda depois dos descontos do item): o desconto é o
    /// que falta do bruto ao alvo (nunca negativo).
    /// </summary>
    private static ItemNovoOrcamento Linha(
        Guid id, int sequencia, Guid produtoId, string descricao, string unidade, decimal quantidade, decimal preco, decimal alvo)
    {
        var bruto = Arredondamento.Arred2(quantidade * preco);
        var desconto = Math.Max(0m, bruto - alvo);
        return new ItemNovoOrcamento(
            id, sequencia, produtoId, Cortar(descricao, TamanhoDescricao), Cortar(string.IsNullOrWhiteSpace(unidade) ? "UN" : unidade, TamanhoUnidade),
            quantidade, preco, desconto, bruto - desconto);
    }

    /// <summary>
    /// O preço em 4 casas da linha cujo <paramref name="bruto"/> da venda não é <c>arred2(quantidade × preço)</c> (o preço
    /// da embalagem rateado pelo fator, o gelado, o combo): o <c>arred4(bruto / quantidade)</c> quando o bruto do orçamento
    /// fica igual ou acima do da venda; senão o teto em 4 casas, que sempre cobre. Arredondar para baixo deixaria a linha
    /// (e o total) 1 centavo abaixo do valor da tela, porque o desconto do item nunca é negativo: o que sobra acima vai no
    /// <c>desconto_item</c> (ex.: 25 fardos de 12 a R$ 47,95 = 300 latas, bruto 1198,75; 3,9958 dá 1198,74, então 3,9959
    /// dá 1198,77 com 0,02 de desconto).
    /// </summary>
    private static decimal PrecoQueCobre(decimal bruto, decimal quantidade)
    {
        var preco = Arredondamento.Arred4(bruto / quantidade);
        return Arredondamento.Arred2(quantidade * preco) >= bruto ? preco : Math.Ceiling(bruto / quantidade * 10_000m) / 10_000m;
    }

    private static string Cortar(string texto, int tamanho)
    {
        var limpo = texto.Trim();
        return limpo.Length <= tamanho ? limpo : limpo[..tamanho].TrimEnd();
    }
}
