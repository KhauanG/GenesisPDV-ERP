namespace GenesisPDV.Core.Vendas;

/// <summary>
/// Valores de <c>pagamentos_venda[].estorno</c> do <c>venda.cancelada</c> forma A (<c>ESTORNOS_PAGAMENTO</c> do contrato,
/// sincronizacao.md 9.9; PDV 13.3). Só os que o caixa escolhe: sem TEF (Fase 6) e sem PIX pela API (PDV-2); o vale-troca
/// da loja volta ao próprio vale desde o F3-B46.
/// </summary>
public static class EstornoPagamento
{
    /// <summary>Pagamento em dinheiro devolvido ao cliente: sai da gaveta (linha <c>estorno_venda</c> na forma dele).</summary>
    public const string DinheiroDevolvido = "dinheiro_devolvido";

    /// <summary>"Valor não devolvido" (cancelamento técnico, 13.3): nada sai da gaveta e nada vira movimento.</summary>
    public const string DinheiroNaoDevolvido = "dinheiro_nao_devolvido";

    /// <summary>
    /// Cartão, vale ou PIX devolvido em dinheiro (O22 do dono): sai da gaveta, na forma Dinheiro; a transação original
    /// continua valendo (a credenciadora/PSP ainda paga).
    /// </summary>
    public const string DevolvidoEmDinheiro = "devolvido_em_dinheiro";

    /// <summary>Transação cancelada pelo operador na maquininha (16.5): linha <c>estorno_venda</c> na forma do cartão.</summary>
    public const string PosCanceladoNaMaquininha = "pos_cancelado_na_maquininha";

    /// <summary>PIX devolvido pelo app do banco da loja e registrado no caixa (16.7): linha na forma PIX.</summary>
    public const string PixDevolucaoManual = "pix_devolucao_manual";

    /// <summary>Forma sem dinheiro na mão (fiado, crediário, "outros" a prazo): a nuvem cancela a conta a receber.</summary>
    public const string CreditoCancelado = "credito_cancelado";

    /// <summary>
    /// O pagamento em vale-troca da loja volta ao saldo do vale (13.3; F3-B46; D215): a única opção da forma <c>vale</c>.
    /// Nada sai da gaveta e nada vira <c>estorno_venda</c>; a nuvem grava o <c>estorno_utilizacao</c> e o caixa, o mesmo
    /// movimento local para o saldo estimado.
    /// </summary>
    public const string ValeRestituido = "vale_restituido";

    /// <summary>
    /// Estornos efetivados no caixa: cada um vira linha <c>estorno_venda</c> (<c>ESTORNOS_COM_MOVIMENTO_CAIXA</c> do
    /// contrato, só os que o caixa da 1C gera).
    /// </summary>
    public static bool GeraMovimento(string estorno) => estorno is DinheiroDevolvido or DevolvidoEmDinheiro or PosCanceladoNaMaquininha or PixDevolucaoManual;

    /// <summary>O estorno tira dinheiro da gaveta (entra no esperado do fechamento, 20.4 e 21.2).</summary>
    public static bool SaiDaGaveta(string estorno) => estorno is DinheiroDevolvido or DevolvidoEmDinheiro;

    /// <summary>
    /// O pagamento estornado deixa de contar no calculado da forma no fechamento (21.2): só o lançamento cancelado da forma
    /// a prazo (<c>credito_cancelado</c> sem quitação no caixa, <paramref name="lancaQuitada"/> falso). Ele não gera
    /// <c>estorno_venda</c> e nada dele fica no caixa para contar (a conta a receber é cancelada). Os demais continuam
    /// somando: o efetivado é descontado pela linha <c>estorno_venda</c>, e o <c>dinheiro_nao_devolvido</c> e o
    /// <c>credito_cancelado</c> da forma quitada deixam o valor (ou o documento) na gaveta. O <c>vale_restituido</c> também
    /// sai (F3-B46): o valor voltou ao vale, e a forma vale não tem nada na gaveta para contar.
    /// </summary>
    public static bool SaiDoCalculado(string estorno, bool lancaQuitada) =>
        (estorno == CreditoCancelado && !lancaQuitada) || estorno == ValeRestituido;
}

/// <summary>Uma opção de estorno para o pagamento, como a tela a mostra (a primeira é o padrão).</summary>
public sealed record OpcaoEstorno(string Estorno, string Descricao);

/// <summary>
/// Como cada pagamento volta ao cliente no cancelamento da venda finalizada (PDV 13.3; O22 do dono: no cartão e no PIX o
/// operador escolhe na hora entre o estorno no meio original e a devolução em dinheiro). As combinações são as que o
/// handler da nuvem aceita (<c>estornosInvalidos</c> do <c>cancelamento.ts</c>): <c>dinheiro_*</c> só na forma dinheiro,
/// <c>devolvido_em_dinheiro</c> fora dela, <c>pos_*</c> em cartão e vale (maquininha) e <c>pix_*</c> em PIX.
/// </summary>
public static class RegrasEstorno
{
    public static IReadOnlyList<OpcaoEstorno> Opcoes(PagamentoVenda pagamento)
    {
        ArgumentNullException.ThrowIfNull(pagamento);
        var emDinheiro = new OpcaoEstorno(EstornoPagamento.DevolvidoEmDinheiro, "Devolver em dinheiro (sai da gaveta)");
        return pagamento.TipoForma switch
        {
            // O vale-troca da loja só volta ao vale (D215): a nuvem recusa o vale da venda v3 devolvido em dinheiro.
            RegrasFormaPagamento.TipoVale => [new OpcaoEstorno(EstornoPagamento.ValeRestituido, "Devolver o saldo ao vale (nada sai da gaveta)")],
            // A baixa interna (PDV 16.14; F3-B52) não recebeu dinheiro de cliente: só cancela o lançamento. Sem este caso a forma
            // quitada cairia no "Devolver em dinheiro" padrão, e a gaveta pagaria um dinheiro que nunca entrou. A nuvem devolve a
            // mercadoria pelo ESTORNO_BAIXA_INTERNA (F3-B51).
            RegrasFormaPagamento.TipoBaixaInterna => [new OpcaoEstorno(EstornoPagamento.CreditoCancelado, "Cancelar a baixa (nada sai da gaveta)")],
            "dinheiro" =>
            [
                new OpcaoEstorno(EstornoPagamento.DinheiroDevolvido, "Devolver o dinheiro (sai da gaveta)"),
                new OpcaoEstorno(EstornoPagamento.DinheiroNaoDevolvido, "Valor não devolvido (nada sai da gaveta)"),
            ],
            "cartao_credito" or "cartao_debito" or "vale_alimentacao" or "vale_refeicao" =>
            [
                new OpcaoEstorno(EstornoPagamento.PosCanceladoNaMaquininha, "Cancelar na maquininha (nada sai da gaveta)"),
                emDinheiro,
            ],
            "pix" =>
            [
                new OpcaoEstorno(EstornoPagamento.PixDevolucaoManual, "Devolver o PIX pelo banco (nada sai da gaveta)"),
                emDinheiro,
            ],
            // "Outros" e as formas personalizadas (C8b): a prazo (sem quitação no caixa) cancela a conta; quitada, o
            // caixa devolve em dinheiro.
            _ when !pagamento.LancaQuitada =>
            [
                new OpcaoEstorno(EstornoPagamento.CreditoCancelado, "Cancelar o lançamento (conta a receber)"),
                emDinheiro,
            ],
            _ =>
            [
                emDinheiro,
                new OpcaoEstorno(EstornoPagamento.CreditoCancelado, "Cancelar o lançamento (nada sai da gaveta)"),
            ],
        };
    }

    /// <summary>A opção padrão (a primeira) do pagamento.</summary>
    public static string Padrao(PagamentoVenda pagamento) => Opcoes(pagamento)[0].Estorno;
}

/// <summary>O estorno escolhido para um pagamento (<c>pagamentos_venda[]</c> do payload da forma A).</summary>
public sealed record EstornoEscolhido(Guid PagamentoVendaId, int Sequencia, string DescricaoForma, decimal Valor, string Estorno);

/// <summary>
/// Uma linha <c>estorno_venda</c> (MD 3.12.2): o valor estornado numa forma, na sessão do cancelamento. Só as linhas da
/// forma do tipo dinheiro saem da gaveta (20.4).
/// </summary>
public sealed record EstornoPorForma(Guid FormaPagamentoId, decimal Valor);

/// <summary>
/// Resultado do cancelamento da venda finalizada (PDV 13.3): o estorno de cada pagamento e as linhas por forma que o
/// caixa grava em <c>movimentos_caixa</c>, na sessão do cancelamento, no mesmo commit da venda e do evento.
/// </summary>
public sealed record CancelamentoFinalizada(
    Guid SessaoCaixaCancelamentoId,
    IReadOnlyList<EstornoEscolhido> Estornos,
    IReadOnlyList<EstornoPorForma> Movimentos)
{
    /// <summary>Quanto sai da gaveta (as linhas na forma Dinheiro).</summary>
    public decimal SaiDaGaveta => Estornos.Where(e => EstornoPagamento.SaiDaGaveta(e.Estorno)).Sum(e => e.Valor);
}

/// <summary>
/// O estado da venda deste caixa alterado <b>fora dele</b>, como a nuvem o devolve na projeção <c>vendas_status_pdv</c>
/// (SYNC 16.3; MD 3.11.9; F3-B29): o cancelamento pelo ERP (F3-B11), a devolução registrada no ERP (F3-B59) ou em outro
/// caixa (F3-B43). O caixa nunca regrava a própria <c>vendas</c> com esses valores (a tabela de movimento continua
/// imutável localmente): a Gestão de vendas (F12), a aba Vendas da Central e o cancelamento leem a venda local junto com
/// esta linha. O que a projeção <b>acrescenta</b> prevalece (a venda paga cancelada no ERP passa a ser cancelada); o
/// cancelamento local nunca volta atrás por uma linha mais velha que ele (o <c>venda.cancelada</c> do caixa ainda não
/// chegou à nuvem e a linha ainda diz <c>finalizada</c>). O <c>status_fiscal</c> fica de fora até a fase fiscal (3F).
/// </summary>
/// <param name="Status">A cópia de <c>vendas.status</c> na nuvem (<c>finalizada</c>, <c>cancelada</c>…).</param>
/// <param name="Devolucao">A cópia de <c>vendas.devolucao</c>: <c>nenhuma</c>, <c>parcial</c> ou <c>total</c>.</param>
/// <param name="CanceladaEm">Quando a nuvem cancelou a venda (nulo sem cancelamento).</param>
/// <param name="CancelamentoOrigem"><c>erp</c> ou <c>pdv</c> (nulo sem cancelamento).</param>
public sealed record StatusNuvemVenda(string Status, string Devolucao, DateTimeOffset? CanceladaEm, string? CancelamentoOrigem)
{
    /// <summary>Os valores de <c>vendas.devolucao</c> (<c>DEVOLUCOES_VENDA</c> da API).</summary>
    public const string SemDevolucao = "nenhuma";

    public const string DevolucaoParcial = "parcial";

    public const string DevolucaoTotal = "total";

    /// <summary>A origem do cancelamento pelo ERP (<c>ORIGENS_CANCELAMENTO_VENDA</c>).</summary>
    public const string OrigemErp = "erp";

    /// <summary>A nuvem tem a venda cancelada.</summary>
    public bool Cancelada => Status == StatusVenda.Cancelada;

    /// <summary>A nuvem registrou devolução (parcial ou total) da venda.</summary>
    public bool Devolvida => Devolucao is DevolucaoParcial or DevolucaoTotal;

    /// <summary>
    /// O selo da linha no F12 e na aba Vendas ("Cancelada no ERP" ou "Devolução no ERP", como o plano pede); nulo quando a
    /// projeção não muda nada para o caixa (a linha só do status fiscal, que a 3F mostra). A devolução de outro caixa
    /// (F3-B43) usa o mesmo selo da do ERP: a projeção não guarda a origem da devolução, e para o operador o efeito é o
    /// mesmo (a venda não se cancela mais aqui).
    /// </summary>
    public string? Selo => Cancelada
        ? CancelamentoOrigem == OrigemErp ? "CANCELADA NO ERP" : "CANCELADA FORA DO CAIXA"
        : Devolucao switch
        {
            DevolucaoTotal => "DEVOLUÇÃO NO ERP",
            DevolucaoParcial => "DEVOLUÇÃO PARCIAL NO ERP",
            _ => null,
        };

    /// <summary>
    /// A mensagem da recusa do cancelamento no caixa (PDV 13.3; SYNC 16.3): a venda cancelada ou devolvida fora dele não
    /// se cancela de novo (o cliente receberia o dinheiro duas vezes). Nula quando a projeção não impede o cancelamento.
    /// </summary>
    public string? MotivoRecusaCancelamento(string numeroExibicao)
    {
        if (Cancelada)
        {
            return CancelamentoOrigem == OrigemErp
                ? $"A venda {numeroExibicao} já foi cancelada no ERP: não se cancela de novo no caixa."
                : $"A venda {numeroExibicao} já foi cancelada fora deste caixa: não se cancela de novo aqui.";
        }

        return Devolvida
            ? $"A venda {numeroExibicao} teve devolução registrada no ERP: não se cancela mais no caixa (o que falta devolver, pelo ERP)."
            : null;
    }
}
