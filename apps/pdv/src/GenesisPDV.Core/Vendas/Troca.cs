using GenesisPDV.Core.Numeros;

namespace GenesisPDV.Core.Vendas;

/// <summary>A resolução da troca (<c>trocas.resolucao</c>, PDV 23.1; F3-Q20 = D91).</summary>
public static class ResolucaoTroca
{
    /// <summary>O crédito vira o vale que paga a venda nova aberta em seguida (o restante sai impresso).</summary>
    public const string TrocaImediata = "troca_imediata";

    public const string ValeTroca = "vale_troca";

    /// <summary>Sai da gaveta (<c>movimentos_caixa.devolucao_troca</c>), só com <c>pdv.troca.devolver_dinheiro</c>.</summary>
    public const string Dinheiro = "dinheiro";

    /// <summary>A resolução que emite o vale-troca (a imediata também: o vale é o crédito da venda nova).</summary>
    public static bool EmiteVale(string resolucao) => resolucao is TrocaImediata or ValeTroca;
}

/// <summary>Para onde vai o item devolvido (<c>itens_troca.destino</c>, F3-Q22 = D93; padrão "volta ao estoque").</summary>
public static class DestinoTroca
{
    public const string Estoque = "estoque";
    public const string Avaria = "avaria";
}

/// <summary>
/// Uma linha da venda de origem como a troca a vê (a venda deste caixa, a da projeção ou a da busca online, F3-B45).
/// </summary>
/// <param name="ItemVendaId">O <c>itens_venda.id</c> (vai em <c>itens_troca.item_venda_origem_id</c>).</param>
/// <param name="Quantidade">O vendido.</param>
/// <param name="ValorLiquido">O líquido pago pela linha inteira (com o desconto e o acréscimo rateados).</param>
/// <param name="QuantidadeDevolvida">O já devolvido em trocas anteriores (o maior entre o local e o da nuvem).</param>
/// <param name="KitGrupoId">O grupo do combo (10.9.1): com <c>pdv.troca_kit_parcial</c> desligada, devolve-se o grupo inteiro.</param>
/// <param name="CascoCobrado">Linha de casco cobrado na venda: não entra na troca (D219, "devolva pelo F11 › V").</param>
/// <param name="SoValor">Produzido, kit (a linha-mãe), serviço ou sem controle de estoque: devolve só o valor (D93, D218).</param>
public sealed record ItemOrigemTroca(
    Guid ItemVendaId,
    int Sequencia,
    Guid ProdutoId,
    Guid? VariacaoId,
    Guid? LoteId,
    string Descricao,
    decimal Quantidade,
    decimal ValorLiquido,
    decimal QuantidadeDevolvida,
    bool Cancelado,
    Guid? KitGrupoId,
    bool CascoCobrado,
    bool SoValor);

/// <summary>A venda de origem localizada (local, projeção ou online), com a data que conta para o prazo.</summary>
/// <param name="DataVenda">O dia da venda no fuso da empresa (o prazo é "data da venda + dias").</param>
/// <param name="Cancelada">Cancelada (no caixa ou no ERP, F3-B29): não se troca.</param>
/// <param name="DoCaixa">A venda é deste caixa (antes de trocar, a consulta do estado na nuvem, D222).</param>
/// <param name="BaixaInterna">
/// A venda é uma baixa interna (paga só com a forma <c>consumo_interno</c>, PDV 16.14; F3-B52): não tem troca, porque o
/// vale ou o dinheiro sairiam por um item que ninguém pagou. Para desfazer, cancela-se a baixa.
/// </param>
public sealed record VendaOrigemTroca(
    Guid VendaId,
    long Numero,
    int NumeroCaixa,
    DateOnly DataVenda,
    Guid? ClienteId,
    bool Cancelada,
    bool DoCaixa,
    IReadOnlyList<ItemOrigemTroca> Itens,
    bool BaixaInterna = false);

/// <summary>Um item escolhido para devolver (da venda de origem ou, sem ela, informado pelo operador).</summary>
/// <param name="Origem">A linha da venda de origem; nula na troca sem venda de origem (D92).</param>
/// <param name="ValorTotal">O valor devolvido (com origem, o da <see cref="RegrasTroca.ValorDevolvido"/>).</param>
/// <param name="SoValor">Produzido, kit, serviço ou sem controle de estoque: devolve só o valor, nunca volta ao estoque (D93).</param>
public sealed record ItemTrocaEscolhido(
    ItemOrigemTroca? Origem,
    Guid ProdutoId,
    Guid? VariacaoId,
    Guid? LoteId,
    string Descricao,
    decimal Quantidade,
    decimal ValorTotal,
    string Destino,
    bool SoValor,
    string? Motivo = null)
{
    /// <summary>O <c>valor_unitario</c> do item (4 casas, como a nuvem confere: total ÷ quantidade).</summary>
    public decimal ValorUnitario => RegrasTroca.ValorUnitario(ValorTotal, Quantidade);
}

/// <summary>Por que a troca não pode seguir como está (a tela mostra <see cref="RegrasTroca.Mensagem"/>).</summary>
public enum RecusaTroca
{
    Nenhuma,
    SemItens,
    VendaCancelada,
    QuantidadeInvalida,
    AcimaDoDevolvivel,
    CascoNaTroca,
    KitIncompleto,
    ValorInvalido,
    AcimaDoPrecoAtual,
    DinheiroSemOrigem,
    MotivoObrigatorio,
    ClienteObrigatorio,
    BaixaInterna,
}

/// <summary>
/// Regras puras da troca no caixa (PDV 19.3, 23; F3-B47; D91–D93, D218–D220, D224, D228). Sem banco e sem rede: o serviço do
/// App junta a venda de origem (local, projeção ou online), o já devolvido (local + nuvem) e as permissões.
/// <para>
/// <b>Valor devolvido (regra do restante):</b> devolver <c>q</c> de uma linha que vendeu <c>V</c> com líquido <c>VL</c>,
/// quando <c>D</c> já foi devolvido, vale <c>Arred2(VL × (D + q) ÷ V) − Arred2(VL × D ÷ V)</c>. A soma das devoluções
/// parciais fecha exatamente no líquido na devolução total, e nunca passa dele (o alerta <c>TROCA_ACIMA_DO_VENDIDO</c> da
/// nuvem confere o valor acumulado contra o <c>valor_liquido</c> do item).
/// </para>
/// </summary>
public static class RegrasTroca
{
    /// <summary>Tamanho máximo do motivo (<c>trocas.motivo</c> e <c>itens_troca.motivo</c>, varchar 255).</summary>
    public const int MotivoMaximo = 255;

    /// <summary>A linha que a troca oferece (o cancelado e o casco cobrado não aparecem, D219).</summary>
    public static bool Oferecida(ItemOrigemTroca item)
    {
        ArgumentNullException.ThrowIfNull(item);
        return !item.Cancelado && !item.CascoCobrado;
    }

    /// <summary>O que ainda pode voltar da linha: vendido − já devolvido (0 na linha não oferecida).</summary>
    public static decimal Devolvivel(ItemOrigemTroca item)
    {
        ArgumentNullException.ThrowIfNull(item);
        return Oferecida(item) ? Math.Max(0m, item.Quantidade - item.QuantidadeDevolvida) : 0m;
    }

    /// <summary>O valor de devolver <paramref name="quantidade"/> da linha pela regra do restante (sem o teto do devolvível).</summary>
    public static decimal ValorDevolvido(ItemOrigemTroca item, decimal quantidade)
    {
        ArgumentNullException.ThrowIfNull(item);
        if (item.Quantidade <= 0m || quantidade <= 0m)
        {
            return 0m;
        }

        var devolvida = Math.Min(item.QuantidadeDevolvida, item.Quantidade);
        var ate = Math.Min(item.Quantidade, devolvida + quantidade);
        return Arredondamento.Arred2(item.ValorLiquido * ate / item.Quantidade)
               - Arredondamento.Arred2(item.ValorLiquido * devolvida / item.Quantidade);
    }

    /// <summary>O <c>valor_unitario</c> do item da troca: o total ÷ a quantidade, em 4 casas (0 sem quantidade).</summary>
    public static decimal ValorUnitario(decimal valorTotal, decimal quantidade) =>
        quantidade > 0m ? Arredondamento.Arred4(valorTotal / quantidade) : 0m;

    /// <summary>A venda ainda está no prazo do cupom de troca: o dia da venda + <paramref name="dias"/> (o dia da venda conta).</summary>
    public static bool DentroDoPrazo(DateOnly dataVenda, DateOnly hoje, int dias) => hoje <= dataVenda.AddDays(Math.Max(0, dias));

    /// <summary>
    /// A troca precisa de <c>pdv.troca.fora_prazo</c> (D92, D224): sem a venda de origem, ou fora do prazo do cupom.
    /// </summary>
    public static bool PrecisaForaPrazo(VendaOrigemTroca? venda, DateOnly hoje, int dias) =>
        venda is null || !DentroDoPrazo(venda.DataVenda, hoje, dias);

    /// <summary>As resoluções que a troca aceita: sem a venda de origem, só o vale (D92, D220).</summary>
    public static IReadOnlyList<string> ResolucoesPermitidas(bool comOrigem) =>
        comOrigem ? [ResolucaoTroca.TrocaImediata, ResolucaoTroca.ValeTroca, ResolucaoTroca.Dinheiro] : [ResolucaoTroca.TrocaImediata, ResolucaoTroca.ValeTroca];

    /// <summary>
    /// O destino gravado: o escolhido (padrão "volta ao estoque"). O "só valor" (produzido, kit, serviço) fica com o
    /// escolhido, mas nunca entra no estoque: a nuvem não lança movimento dele (D93, D218) e o estimado do caixa o ignora.
    /// </summary>
    public static string Destino(string escolhido) => escolhido == DestinoTroca.Avaria ? DestinoTroca.Avaria : DestinoTroca.Estoque;

    /// <summary>O item da venda de origem escolhido para devolver, com o valor pela regra do restante.</summary>
    public static ItemTrocaEscolhido Escolher(ItemOrigemTroca item, decimal quantidade, string destino, string? motivo = null)
    {
        ArgumentNullException.ThrowIfNull(item);
        return new ItemTrocaEscolhido(
            item, item.ProdutoId, item.VariacaoId, item.LoteId, item.Descricao, quantidade, ValorDevolvido(item, quantidade),
            Destino(destino), item.SoValor, motivo);
    }

    /// <summary>
    /// Confere a troca montada (a tela não deixa chegar aqui fora das regras, mas o serviço confere de novo antes de gravar):
    /// os itens, o devolvível, o casco, o kit inteiro com <c>pdv.troca_kit_parcial</c> desligada, o teto do preço atual sem
    /// a venda de origem, a resolução, o motivo e o cliente exigido acima de <c>pdv.vale_exige_cliente_acima</c>.
    /// </summary>
    /// <param name="precoAtual">O preço de venda atual por produto (o teto da troca sem origem, D92); sem o produto, sem teto.</param>
    /// <param name="exigeClienteAcima">O valor de <c>pdv.vale_exige_cliente_acima</c> (0 ou nulo = nunca exige).</param>
    public static RecusaTroca Validar(
        VendaOrigemTroca? venda,
        IReadOnlyList<ItemTrocaEscolhido> itens,
        string resolucao,
        string? motivo,
        bool kitParcial,
        Guid? clienteId,
        decimal? exigeClienteAcima,
        IReadOnlyDictionary<Guid, decimal>? precoAtual = null)
    {
        ArgumentNullException.ThrowIfNull(itens);
        if (itens.Count == 0)
        {
            return RecusaTroca.SemItens;
        }

        if (venda is { Cancelada: true })
        {
            return RecusaTroca.VendaCancelada;
        }

        if (venda is { BaixaInterna: true })
        {
            return RecusaTroca.BaixaInterna;
        }

        if (string.IsNullOrWhiteSpace(motivo))
        {
            return RecusaTroca.MotivoObrigatorio;
        }

        if (venda is null && resolucao == ResolucaoTroca.Dinheiro)
        {
            return RecusaTroca.DinheiroSemOrigem;
        }

        foreach (var i in itens)
        {
            if (i.Quantidade <= 0m || !Arredondamento.CabeEm(i.Quantidade, Arredondamento.CasasQuantidade))
            {
                return RecusaTroca.QuantidadeInvalida;
            }

            if (i.ValorTotal <= 0m || !Arredondamento.CabeEm(i.ValorTotal, Arredondamento.CasasDinheiro))
            {
                return RecusaTroca.ValorInvalido;
            }

            if (venda is null)
            {
                if (i.Origem is not null)
                {
                    return RecusaTroca.QuantidadeInvalida;
                }

                if (precoAtual is not null && precoAtual.TryGetValue(i.ProdutoId, out var preco)
                    && i.ValorTotal > Arredondamento.Arred2(preco * i.Quantidade))
                {
                    return RecusaTroca.AcimaDoPrecoAtual;
                }

                continue;
            }

            if (i.Origem is not { } origem || venda.Itens.All(x => x.ItemVendaId != origem.ItemVendaId))
            {
                return RecusaTroca.QuantidadeInvalida;
            }

            if (origem.CascoCobrado)
            {
                return RecusaTroca.CascoNaTroca;
            }

            if (i.Quantidade > Devolvivel(origem))
            {
                return RecusaTroca.AcimaDoDevolvivel;
            }

            if (i.ValorTotal != ValorDevolvido(origem, i.Quantidade))
            {
                return RecusaTroca.ValorInvalido;
            }
        }

        if (venda is not null && itens.GroupBy(i => i.Origem!.ItemVendaId).Any(g => g.Count() > 1))
        {
            return RecusaTroca.QuantidadeInvalida;
        }

        if (venda is not null && !kitParcial && !KitsInteiros(venda, itens))
        {
            return RecusaTroca.KitIncompleto;
        }

        var total = itens.Sum(i => i.ValorTotal);
        if (EmiteValeTroca(resolucao) && exigeClienteAcima is > 0m and var limite && total > limite && clienteId is null)
        {
            return RecusaTroca.ClienteObrigatorio;
        }

        return RecusaTroca.Nenhuma;
    }

    private static bool EmiteValeTroca(string resolucao) => ResolucaoTroca.EmiteVale(resolucao);

    /// <summary>
    /// Com <c>pdv.troca_kit_parcial</c> desligada, cada grupo de combo tocado volta inteiro: todas as linhas do grupo, na
    /// mesma proporção do vendido (devolver um kit de dois devolve metade de cada linha).
    /// </summary>
    private static bool KitsInteiros(VendaOrigemTroca venda, IReadOnlyList<ItemTrocaEscolhido> itens)
    {
        foreach (var grupo in itens.Where(i => i.Origem!.KitGrupoId is not null).GroupBy(i => i.Origem!.KitGrupoId))
        {
            var linhas = venda.Itens.Where(x => x.KitGrupoId == grupo.Key && Oferecida(x)).ToList();
            // A mesma proporção em todos os componentes, conferida em produto cruzado (quantidades de 3 casas: exato, sem
            // arredondar a divisão).
            (decimal Escolhida, decimal Vendida)? referencia = null;
            foreach (var linha in linhas)
            {
                var escolhido = grupo.FirstOrDefault(i => i.Origem!.ItemVendaId == linha.ItemVendaId);
                if (escolhido is null || linha.Quantidade <= 0m)
                {
                    return false;
                }

                if (referencia is { } r && escolhido.Quantidade * r.Vendida != r.Escolhida * linha.Quantidade)
                {
                    return false;
                }

                referencia ??= (escolhido.Quantidade, linha.Quantidade);
            }
        }

        return true;
    }

    /// <summary>A recusa da troca de uma baixa interna (F3-B52), também na busca da venda.</summary>
    public const string MensagemBaixaInterna = "Baixa interna não tem troca; para desfazer, cancele a baixa.";

    /// <summary>A mensagem da recusa para a tela (PDV 23).</summary>
    public static string Mensagem(RecusaTroca recusa) => recusa switch
    {
        RecusaTroca.SemItens => "Escolha ao menos um item para devolver.",
        RecusaTroca.VendaCancelada => "Esta venda foi cancelada: não há o que trocar.",
        RecusaTroca.QuantidadeInvalida => "Quantidade inválida.",
        RecusaTroca.AcimaDoDevolvivel => "Item já devolvido: a quantidade passa do que ainda pode voltar.",
        RecusaTroca.CascoNaTroca => "O casco cobrado não entra na troca: devolva pelo F11 › V.",
        RecusaTroca.KitIncompleto => "Combo: devolva o combo inteiro (todas as linhas, na mesma proporção).",
        RecusaTroca.ValorInvalido => "Valor inválido.",
        RecusaTroca.AcimaDoPrecoAtual => "Sem a venda de origem, o valor não passa do preço de venda atual.",
        RecusaTroca.DinheiroSemOrigem => "Sem a venda de origem, a troca é só em vale.",
        RecusaTroca.MotivoObrigatorio => "Informe o motivo da troca.",
        RecusaTroca.BaixaInterna => MensagemBaixaInterna,
        RecusaTroca.ClienteObrigatorio => "Identifique o cliente no campo Cliente da troca (CPF/CNPJ, nome ou código) para emitir este vale.",
        _ => string.Empty,
    };
}
