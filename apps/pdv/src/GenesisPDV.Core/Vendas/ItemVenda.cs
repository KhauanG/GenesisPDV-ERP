using GenesisPDV.Core.Precos;

namespace GenesisPDV.Core.Vendas;

/// <summary>Colunas do combo (kit) em <c>itens_venda</c> (modelo 3.11.3): iguais em todo o grupo, salvo a posição.</summary>
/// <param name="GrupoId"><c>kit_grupo_id</c>: as linhas de um combo vendido compartilham o id.</param>
/// <param name="ComponenteId"><c>kit_componente_id</c>: a posição (<c>produtos_componentes.id</c>) que a linha preenche.</param>
/// <param name="AlternativaId"><c>kit_alternativa_id</c>: alternativa escolhida; nulo = produto padrão.</param>
/// <param name="Acrescimo"><c>kit_acrescimo</c>: acréscimo da alternativa por combo (já somado em <paramref name="PrecoUnitario"/>).</param>
public sealed record DadosKit(
    Guid GrupoId,
    Guid ProdutoId,
    string Descricao,
    decimal Quantidade,
    decimal PrecoUnitario,
    Guid ComponenteId,
    Guid? AlternativaId,
    decimal Acrescimo);

/// <summary>
/// Linha de <c>itens_venda_complementos</c> (MD 3.11.3; PDV 10.2; Fase 3, F3-B15): um complemento escolhido para o item,
/// por unidade dele (F3-Q4 = D75: <paramref name="Quantidade"/> 1). O <paramref name="PrecoAdicional"/> já está no
/// <c>preco_unitario</c> e no <c>preco_tabela</c> do item; o vinculado e a baixa vêm do snapshot do produto pelo
/// <paramref name="ComplementoId"/> (<see cref="Venda.ComponentesEstoque(ItemVenda, ComplementoItem)"/>).
/// </summary>
public sealed record ComplementoItem(
    Guid Id,
    Guid? ComplementoId,
    string GrupoNome,
    string Descricao,
    decimal Quantidade,
    decimal PrecoAdicional)
{
    /// <summary>"+ CHEDDAR CREMOSO (+4,50)" ou "+ Rosé": na tela e no cupom, com o adicional por unidade quando há.</summary>
    public string Texto => PrecoAdicional > 0m ? $"+ {Descricao} (+{Numeros.NumeroBr.Dinheiro(PrecoAdicional)})" : $"+ {Descricao}";
}

/// <summary>
/// O item do orçamento que a linha importou (PDV 24.1; Fase 3, F3-B63): <c>itens_venda.item_orcamento_id</c> e o que o
/// orçamento dizia dele, fixos desde a importação. Com <paramref name="MantemPreco"/> (o orçamento válido), as unidades até
/// a <paramref name="Quantidade"/> do orçamento ficam com o <paramref name="PrecoUnitario"/> dele e as que passarem entram
/// pelo cadastro (o <c>valorDaLinhaMantida</c> do <c>@genesis/shared</c>, F3-B62), e o <paramref name="DescontoItem"/>
/// entra na proporção da quantidade (fora do limite do operador, D258). Sem ele (o orçamento vencido), a linha segue o
/// cadastro, sem o desconto, e fica só o vínculo. <paramref name="ValorTotal"/> é o <c>itens_orcamento.valor_total</c>, a
/// base da proporção da parcela do orçamento no total. <paramref name="OrcamentoId"/> é o orçamento de onde a linha veio: a
/// linha de um orçamento tirado da venda (cancelada) não sobe ligada ao orçamento importado depois.
/// <paramref name="QuantidadeProdutoOrcamento"/> e <paramref name="QuantidadeGrupoOrcamento"/> são as quantidades do
/// orçamento inteiro (todos os itens dele, menos o combo) do produto e do grupo de preço ativo dele, como o
/// <c>rascunho-erp.ts</c> as soma: o preço da regra com elas é o preço de volume que o orçamento tinha; nulas, a
/// <paramref name="Quantidade"/> do item.
/// </summary>
public sealed record DadosItemOrcamento(
    Guid OrcamentoId,
    Guid ItemOrcamentoId,
    decimal Quantidade,
    decimal PrecoUnitario,
    decimal DescontoItem,
    decimal ValorTotal,
    bool MantemPreco,
    decimal? QuantidadeProdutoOrcamento = null,
    decimal? QuantidadeGrupoOrcamento = null)
{
    /// <summary>A parte da linha que ficou do orçamento: <c>min(1, quantidade da venda ÷ quantidade do orçamento)</c>.</summary>
    public decimal Proporcao(decimal quantidade) => Quantidade <= 0m ? 0m : Math.Min(1m, quantidade / Quantidade);
}

/// <summary>
/// Linha de <c>itens_venda</c>. Só a <see cref="Venda"/> altera o item; o construtor público existe para reconstituir
/// a venda gravada no banco local (recuperação após queda, PDV 32.3).
/// </summary>
public sealed class ItemVenda
{
    public ItemVenda(
        Guid id,
        int sequencia,
        Guid produtoId,
        string? codigoLido,
        Guid? codigoBarrasId,
        string descricao,
        string unidade,
        bool fracionavel,
        decimal quantidade,
        decimal precoTabela,
        decimal precoUnitario,
        string origemPreco,
        decimal valorBruto,
        decimal descontoItem,
        DateTimeOffset incluidoEm,
        decimal descontoRateado = 0m,
        decimal acrescimoRateado = 0m,
        decimal freteRateado = 0m,
        decimal? valorLiquido = null,
        bool cancelado = false,
        DateTimeOffset? canceladoEm = null,
        Guid? canceladoPorId = null,
        Guid? autorizadoPorId = null,
        string? motivoCancelamento = null,
        decimal descontoPromocao = 0m,
        Guid? promocaoId = null,
        string? origemEntrada = null,
        bool pesoDigitado = false,
        Guid? vasilhameItemOrigemId = null,
        Guid? grupoPrecoQuantidadeId = null,
        decimal? quantidadeReferenciaPreco = null,
        DadosKit? kit = null,
        IReadOnlyList<ComplementoItem>? complementos = null,
        decimal acrescimoGelada = 0m,
        LoteItem? lote = null,
        DadosItemOrcamento? orcamento = null,
        decimal descontoItemOrcamento = 0m)
    {
        Id = id;
        Sequencia = sequencia;
        ProdutoId = produtoId;
        CodigoLido = codigoLido;
        CodigoBarrasId = codigoBarrasId;
        Descricao = descricao;
        Unidade = unidade;
        Fracionavel = fracionavel;
        Quantidade = quantidade;
        PrecoTabela = precoTabela;
        PrecoUnitario = precoUnitario;
        OrigemPreco = origemPreco;
        GrupoPrecoQuantidadeId = grupoPrecoQuantidadeId;
        QuantidadeReferenciaPreco = quantidadeReferenciaPreco;
        ValorBruto = valorBruto;
        DescontoItem = descontoItem;
        DescontoPromocao = descontoPromocao;
        PromocaoId = promocaoId;
        OrigemEntrada = origemEntrada;
        PesoDigitado = pesoDigitado;
        VasilhameItemOrigemId = vasilhameItemOrigemId;
        Kit = kit;
        Complementos = complementos ?? [];
        AcrescimoGelada = acrescimoGelada;
        Lote = lote;
        Orcamento = orcamento;
        DescontoItemOrcamento = Math.Min(Math.Max(0m, descontoItemOrcamento), descontoItem);
        DescontoRateado = descontoRateado;
        AcrescimoRateado = acrescimoRateado;
        FreteRateado = freteRateado;
        ValorLiquido = valorLiquido ?? (valorBruto - descontoItem - descontoPromocao - descontoRateado + acrescimoRateado + freteRateado);
        IncluidoEm = incluidoEm;
        Cancelado = cancelado;
        CanceladoEm = canceladoEm;
        CanceladoPorId = canceladoPorId;
        AutorizadoPorId = autorizadoPorId;
        MotivoCancelamento = motivoCancelamento;
    }

    public Guid Id { get; }
    public int Sequencia { get; }
    public Guid ProdutoId { get; }
    public string? CodigoLido { get; }
    public Guid? CodigoBarrasId { get; }
    public string Descricao { get; }
    public string Unidade { get; }

    /// <summary>Não é coluna: derivado da unidade (KG, L, M, M2, M3) para validar quantidade decimal.</summary>
    public bool Fracionavel { get; }

    public decimal Quantidade { get; internal set; }
    public decimal PrecoTabela { get; internal set; }
    public decimal PrecoUnitario { get; internal set; }
    public string OrigemPreco { get; internal set; }

    /// <summary>Grupo de preço por quantidade (mix) cuja soma definiu o preço (PDV 11.3.1).</summary>
    public Guid? GrupoPrecoQuantidadeId { get; internal set; }

    /// <summary>Quantidade (do produto ou do grupo) que definiu o preço de atacado/faixa/mix.</summary>
    public decimal? QuantidadeReferenciaPreco { get; internal set; }

    public decimal ValorBruto { get; internal set; }
    public decimal DescontoItem { get; internal set; }

    /// <summary>
    /// A parte do <see cref="DescontoItem"/> que veio do orçamento importado (F3-B63; D258): o desconto do item do orçamento
    /// na proporção da quantidade, refeito a cada recálculo, até o líquido mínimo da linha. Fica fora do limite do operador
    /// (<see cref="DescontoNoLimite"/>); o desconto do operador no item entra por cima dele.
    /// </summary>
    public decimal DescontoItemOrcamento { get; internal set; }

    /// <summary>O desconto do item que conta no limite do operador (PDV 12.3): o do item sem a parte do orçamento.</summary>
    public decimal DescontoNoLimite => DescontoItem - DescontoItemOrcamento;

    /// <summary>O item do orçamento importado (F3-B63); nulo na linha que não veio de orçamento.</summary>
    public DadosItemOrcamento? Orcamento { get; }

    /// <summary>
    /// A linha ficou com o preço do orçamento (o orçamento válido, F3-B63): não agrupa nem segue a regra 11.3 (a quantidade
    /// dela soma na referência das outras linhas, como no <c>rascunho-erp.ts</c>).
    /// </summary>
    public bool PrecoDoOrcamento => Orcamento is { MantemPreco: true };

    /// <summary>Desconto de promoção (PDV 11.4): vai em <c>vDesc</c> e não consome o limite do operador.</summary>
    public decimal DescontoPromocao { get; internal set; }

    public Guid? PromocaoId { get; internal set; }

    /// <summary><c>leitor</c>, <c>teclado</c>, <c>balanca</c>, <c>etiqueta</c>, <c>busca</c> ou <c>cardapio</c> (PDV 6.4, 10.7).</summary>
    public string? OrigemEntrada { get; }

    /// <summary>
    /// <c>itens_venda.peso_digitado</c> (PDV 10.7; 10.10, regra 6; Fase 3, F3-B21): a quantidade do produto pesável veio do
    /// teclado (o diálogo "Peso (kg)", o <c>&lt;qtd&gt;*&lt;código&gt;</c>, o multiplicador pendente, a pesquisa ou o <c>F3</c>
    /// que aumenta a linha), com <c>pdv.venda.peso_manual</c> ou a liberação.
    /// </summary>
    public bool PesoDigitado { get; internal set; }

    /// <summary>
    /// A linha veio da etiqueta de balança (PDV 10.6; <c>origem_entrada = 'etiqueta'</c>; F3-B21): a quantidade é a da
    /// etiqueta e não muda (<c>F3</c>, <c>+</c> e <c>-</c> recusados; cancela-se a linha inteira; 10.10, regra 7).
    /// </summary>
    public bool EhEtiqueta => OrigemEntrada == Vendas.OrigemEntradaItem.Etiqueta;

    /// <summary>Item de casco cobrado: aponta para o item do produto cheio (PDV 10.12).</summary>
    public Guid? VasilhameItemOrigemId { get; }

    /// <summary>Linha de um combo (kit); nulo para item avulso.</summary>
    public DadosKit? Kit { get; }

    /// <summary>
    /// Complementos escolhidos (PDV 10.2; F3-B15), fixos desde a inclusão: mudar a escolha é cancelar o item e incluir
    /// de novo. Cancelar o item cancela os complementos (a nuvem não baixa os do item cancelado).
    /// </summary>
    public IReadOnlyList<ComplementoItem> Complementos { get; }

    public bool TemComplementos => Complementos.Count > 0;

    /// <summary>
    /// O lote do item (PDV 10.8; Fase 3, F3-B20): <c>lote_id</c>, <c>lote</c> e <c>validade_lote</c>, fixos desde a
    /// inclusão (mudar é cancelar e incluir de novo). Nulo = sem lote (a nuvem baixa pelo FEFO). Linhas de lotes
    /// diferentes não se agrupam; o cancelamento parcial leva o lote à linha restante.
    /// </summary>
    public LoteItem? Lote { get; }

    /// <summary>
    /// O acréscimo "gelada" por unidade (<c>produtos_lojas.acrescimo_gelada</c> da primeira inclusão, PDV 11.4; Fase 3,
    /// F3-B18): maior que zero = o item está <b>gelado</b> (o <c>Alt+G</c>), 0 = natural. Fica dentro do <c>preco_unitario</c>
    /// e do <c>preco_tabela</c> (a nuvem não guarda a marca: nenhuma coluna nova, Padrões da Fase 3); a marca vive só no
    /// caixa (<c>itens_venda_gelados</c>, tabela local), para a venda recuperada manter o agrupamento e o <c>Alt+G</c> saber
    /// desfazer.
    /// </summary>
    public decimal AcrescimoGelada { get; internal set; }

    /// <summary>O item está gelado (<see cref="AcrescimoGelada"/> &gt; 0): gelado e natural não se agrupam (F3-B18).</summary>
    public bool Gelado => AcrescimoGelada > 0m;

    /// <summary>
    /// A "camada de acréscimos do item" (PDV 10.2, 11.3; Padrões da Fase 3: regra 11.3 → adicionais dos complementos →
    /// gelada → promoções): Σ adicionais dos complementos por unidade mais o acréscimo gelada (F3-B18), somada ao preço da
    /// regra 11.3 em todo recálculo (atacado, mix, o F8 e o parcelado).
    /// </summary>
    public decimal AcrescimoUnitario => Produtos.RegrasComplementos.Adicional(Complementos) + AcrescimoGelada;

    /// <summary>O varejo com a camada de acréscimos: a base de "varejo 3,49" e da economia no atacado do item com complementos.</summary>
    public decimal? PrecoVarejoComAcrescimos => PrecoVarejo is { } v ? v + AcrescimoUnitario : null;

    public decimal DescontoRateado { get; internal set; }
    public decimal AcrescimoRateado { get; internal set; }
    public decimal FreteRateado { get; internal set; }
    public decimal ValorLiquido { get; internal set; }
    public DateTimeOffset IncluidoEm { get; }
    public bool Cancelado { get; internal set; }
    public DateTimeOffset? CanceladoEm { get; internal set; }
    public Guid? CanceladoPorId { get; internal set; }
    public Guid? AutorizadoPorId { get; internal set; }
    public string? MotivoCancelamento { get; internal set; }

    // ------------------------------------------------ não são colunas (refeitos a partir do espelho local)

    /// <summary>Embalagem lida (fator e preço do fardo); reconhecida pelo <see cref="CodigoBarrasId"/> na recuperação.</summary>
    public EmbalagemPreco? Embalagem { get; internal set; }

    /// <summary>Varejo (loja ?? produto) para "ATACADO 12+ (varejo 3,49)"; nulo se a regra não rodou nesta sessão.</summary>
    public decimal? PrecoVarejo { get; internal set; }

    /// <summary>Limiar da faixa/atacado aplicado ("12" de "ATAC 12+").</summary>
    public decimal? LimiarPreco { get; internal set; }

    /// <summary>Nome do grupo (mix) para "MIX 12+" e o cupom.</summary>
    public string? NomeGrupoPreco { get; internal set; }

    /// <summary>% digitado no desconto do item: reaplicado quando o preço muda (11.3.1). Só em memória (o MD não tem coluna).</summary>
    public decimal? DescontoItemPct { get; internal set; }

    /// <summary>
    /// Teto (%) do desconto em R$ do item: o limite do operador ou o % aceito (liberado), o que for maior. Um recálculo de
    /// preço que leve o mesmo R$ acima disso reduz o desconto (decisão 27). Só em memória; refeito na recuperação.
    /// </summary>
    public decimal? TetoDescontoPct { get; internal set; }

    /// <summary>
    /// Linha recuperada sem o snapshot da primeira inclusão (venda gravada antes de <c>produtos_venda_snapshot</c>): o
    /// preço gravado fica fixo, nunca é recalculado com o espelho atual (PDV 11.3.1).
    /// </summary>
    public bool PrecoFixado { get; internal set; }

    public bool EhKit => Kit is not null;

    public bool EhCasco => VasilhameItemOrigemId is not null;

    /// <summary>Base do rateio do total (PDV 12.4): <c>valor_bruto − desconto_item − desconto_promocao</c>.</summary>
    public decimal BaseRateio => ValorBruto - DescontoItem - DescontoPromocao;

    /// <summary>arred2(quantidade × preço de tabela): base do cálculo do % de desconto (PDV 12.3).</summary>
    public decimal ValorTabela => Numeros.Arredondamento.Arred2(Quantidade * PrecoTabela);

    /// <summary>
    /// O <c>preco_tabela</c> que a linha leva ao virar preço manual no <c>Ctrl+F6</c> (PDV 10.5, 12.3; F3-B16): no atacado,
    /// na faixa, no mix e na embalagem, o varejo/loja com a camada de acréscimos (nunca abaixo do preço que a linha tinha),
    /// porque esses preços dependem da quantidade e a linha manual não é mais recalculada (11.3.1): a redução medida contra o
    /// preço de atacado congelado faria o desconto real sumir do limite quando a quantidade diminuísse depois. Nas demais
    /// origens (varejo, loja, promocional e a linha já manual), o <c>preco_tabela</c> de agora.
    /// </summary>
    public decimal PrecoTabelaParaPrecoManual =>
        (Vendas.OrigemPreco.PorQuantidade(OrigemPreco) || OrigemPreco == Vendas.OrigemPreco.Embalagem) && PrecoVarejoComAcrescimos is { } varejo
            ? Math.Max(PrecoTabela, varejo)
            : PrecoTabela;

    /// <summary>
    /// <c>reducao_preco_manual</c> (12.3): só preço digitado reduz em relação à tabela. Atacado, mix, embalagem e o
    /// rateio do combo não são desconto (11.3) — no combo e na embalagem o valor autoritativo pode diferir 1 centavo
    /// de <c>arred2(qtd × preço)</c>. A linha com o preço do orçamento (F3-B62, F3-B63) também: o <c>preco_tabela</c> dela
    /// leva o preço de volume que o orçamento tinha e a venda perdeu, que conta no limite como a redução do manual.
    /// </summary>
    public decimal ReducaoPrecoManual => OrigemPreco is Vendas.OrigemPreco.Manual or Vendas.OrigemPreco.Orcamento
        ? Math.Max(0m, ValorTabela - ValorBruto)
        : 0m;

    /// <summary>
    /// Etiqueta da coluna de preço: "ATAC 12+" (atacado/faixa) ou "MIX 12+" (grupo), PDV 11.3.1; "PARC" no preço parcelado
    /// (11.2; F3-B18).
    /// </summary>
    public string? EtiquetaPreco => OrigemPreco switch
    {
        Vendas.OrigemPreco.Parcelado => "PARC",
        Vendas.OrigemPreco.GrupoMix => LimiarPreco is null ? "MIX" : $"MIX {Limiar()}+",
        Vendas.OrigemPreco.Atacado or Vendas.OrigemPreco.Quantidade => LimiarPreco is null ? "ATAC" : $"ATAC {Limiar()}+",
        _ => null,
    };

    /// <summary>Economia em relação ao varejo nas linhas de atacado/faixa/mix ("Economia atacado").</summary>
    public decimal EconomiaAtacado =>
        !Cancelado && Vendas.OrigemPreco.PorQuantidade(OrigemPreco) && PrecoVarejoComAcrescimos is { } varejo
            ? Math.Max(0m, Numeros.Arredondamento.Arred2(Quantidade * varejo) - ValorBruto)
            : 0m;

    /// <summary>Só o limiar do snapshot: a quantidade do cliente (<c>quantidade_referencia_preco</c>) não é o "12+".</summary>
    private string Limiar() => (LimiarPreco ?? 0m).ToString("0.###", Numeros.NumeroBr.Cultura);

    internal EstadoItem Capturar() => new(
        Quantidade, PrecoTabela, PrecoUnitario, OrigemPreco, GrupoPrecoQuantidadeId, QuantidadeReferenciaPreco,
        ValorBruto, DescontoItem, DescontoPromocao, PromocaoId, DescontoRateado, AcrescimoRateado, FreteRateado,
        ValorLiquido, Cancelado, CanceladoEm, CanceladoPorId, AutorizadoPorId, MotivoCancelamento,
        Embalagem, PrecoVarejo, LimiarPreco, NomeGrupoPreco, DescontoItemPct, TetoDescontoPct, AcrescimoGelada, PesoDigitado,
        DescontoItemOrcamento);

    internal void Restaurar(EstadoItem e)
    {
        Quantidade = e.Quantidade;
        PrecoTabela = e.PrecoTabela;
        PrecoUnitario = e.PrecoUnitario;
        OrigemPreco = e.OrigemPreco;
        GrupoPrecoQuantidadeId = e.GrupoPrecoQuantidadeId;
        QuantidadeReferenciaPreco = e.QuantidadeReferenciaPreco;
        ValorBruto = e.ValorBruto;
        DescontoItem = e.DescontoItem;
        DescontoPromocao = e.DescontoPromocao;
        PromocaoId = e.PromocaoId;
        DescontoRateado = e.DescontoRateado;
        AcrescimoRateado = e.AcrescimoRateado;
        FreteRateado = e.FreteRateado;
        ValorLiquido = e.ValorLiquido;
        Cancelado = e.Cancelado;
        CanceladoEm = e.CanceladoEm;
        CanceladoPorId = e.CanceladoPorId;
        AutorizadoPorId = e.AutorizadoPorId;
        MotivoCancelamento = e.MotivoCancelamento;
        Embalagem = e.Embalagem;
        PrecoVarejo = e.PrecoVarejo;
        LimiarPreco = e.LimiarPreco;
        NomeGrupoPreco = e.NomeGrupoPreco;
        DescontoItemPct = e.DescontoItemPct;
        TetoDescontoPct = e.TetoDescontoPct;
        AcrescimoGelada = e.AcrescimoGelada;
        PesoDigitado = e.PesoDigitado;
        DescontoItemOrcamento = e.DescontoItemOrcamento;
    }

    internal readonly record struct EstadoItem(
        decimal Quantidade,
        decimal PrecoTabela,
        decimal PrecoUnitario,
        string OrigemPreco,
        Guid? GrupoPrecoQuantidadeId,
        decimal? QuantidadeReferenciaPreco,
        decimal ValorBruto,
        decimal DescontoItem,
        decimal DescontoPromocao,
        Guid? PromocaoId,
        decimal DescontoRateado,
        decimal AcrescimoRateado,
        decimal FreteRateado,
        decimal ValorLiquido,
        bool Cancelado,
        DateTimeOffset? CanceladoEm,
        Guid? CanceladoPorId,
        Guid? AutorizadoPorId,
        string? MotivoCancelamento,
        EmbalagemPreco? Embalagem,
        decimal? PrecoVarejo,
        decimal? LimiarPreco,
        string? NomeGrupoPreco,
        decimal? DescontoItemPct,
        decimal? TetoDescontoPct,
        decimal AcrescimoGelada,
        bool PesoDigitado,
        decimal DescontoItemOrcamento);
}
